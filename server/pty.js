const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
let pty = null;
try {
  pty = require('node-pty');
} catch {
  pty = null;
}

/**
 * Zero-dependency Python3 PTY fallback for remote Linux/macOS hosts where
 * native `node-pty` prebuilds are unavailable. Implements the exact subset of
 * the node-pty child API used by DevAtlas (`pid`, `onData`, `onExit`, `write`, `resize`, `kill`).
 */
function spawnPythonPty(file, args, options = {}) {
  const bridge = path.join(__dirname, 'cli', 'py-pty-bridge.py');
  const cols = Number(options.cols) || 108;
  const rows = Number(options.rows) || 30;
  const cwd = options.cwd || process.cwd();
  const proc = spawn('python3', [bridge, String(cols), String(rows), cwd, '--', file, ...(args || [])], {
    cwd,
    env: options.env || process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const dataListeners = [];
  const exitListeners = [];
  let lineBuf = '';
  let closed = false;
  const wrapper = {
    pid: proc.pid,
    onData(cb) {
      if (typeof cb === 'function') dataListeners.push(cb);
    },
    onExit(cb) {
      if (typeof cb === 'function') exitListeners.push(cb);
    },
    write(chunk) {
      if (closed || !proc.stdin.writable) return;
      try {
        const b64 = Buffer.from(String(chunk), 'utf8').toString('base64');
        proc.stdin.write(`${JSON.stringify({ t: 'i', d: b64 })}\n`);
      } catch {}
    },
    resize(c, r) {
      if (closed || !proc.stdin.writable) return;
      try {
        proc.stdin.write(`${JSON.stringify({ t: 'r', c: Number(c) || cols, r: Number(r) || rows })}\n`);
      } catch {}
    },
    kill() {
      if (closed) return;
      try {
        if (proc.stdin.writable) proc.stdin.write(`${JSON.stringify({ t: 'k' })}\n`);
      } catch {}
      try {
        proc.kill('SIGKILL');
      } catch {}
    },
  };

  function emitExit(code, signal) {
    if (closed) return;
    closed = true;
    for (const cb of exitListeners) {
      try {
        cb({ exitCode: code ?? 0, signal: signal ?? 0 });
      } catch {}
    }
  }

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    lineBuf += chunk;
    let idx;
    while ((idx = lineBuf.indexOf('\n')) >= 0) {
      const line = lineBuf.slice(0, idx).trim();
      lineBuf = lineBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.t === 'p' && msg.pid) {
        wrapper.pid = msg.pid;
      } else if (msg.t === 'o' && msg.d) {
        const text = Buffer.from(msg.d, 'base64').toString('utf8');
        for (const cb of dataListeners) {
          try {
            cb(text);
          } catch {}
        }
      } else if (msg.t === 'e') {
        emitExit(msg.code, msg.sig);
      }
    }
  });
  proc.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    for (const cb of dataListeners) {
      try {
        cb(text);
      } catch {}
    }
  });
  proc.on('close', (code) => emitExit(code, 0));
  proc.on('error', () => emitExit(-1, 0));
  return wrapper;
}
const store = require('./store');
const workdoc = require('./workdoc');
const images = require('./images');
const { registry } = require('./cli/registry');
const { applySystemEnv, clearSystemEnvCache } = require('./remote-env');
const {
  buildContext,
  buildMinimalContext,
  buildMasterContext,
  buildIntakeContext,
  writeSnapshot,
} = require('./context');

const MAX_BUFFER = 900 * 1024;
const MAX_LOG_BYTES = 24 * 1024 * 1024;
const IDLE_AFTER_MS = 1600;

let macSpawnHelperChecked = false;

// macOS 上 node-pty 的 spawn-helper 偶尔丢失执行权限，导致经典报错
// `posix_spawnp failed`。启动前自动补上 0o755，只需执行一次。
function ensureMacSpawnHelperExec() {
  if (process.platform !== 'darwin' || macSpawnHelperChecked) return;
  macSpawnHelperChecked = true;
  let base = '';
  try {
    base = path.dirname(require.resolve('node-pty/package.json'));
  } catch {
    return;
  }
  const files = [
    path.join(base, 'prebuilds', 'darwin-arm64', 'spawn-helper'),
    path.join(base, 'prebuilds', 'darwin-x64', 'spawn-helper'),
    path.join(base, 'build', 'Release', 'spawn-helper'),
  ];
  for (const file of files) {
    try {
      if (!fs.existsSync(file)) continue;
      const mode = fs.statSync(file).mode;
      if ((mode & 0o111) === 0o111) continue;
      fs.chmodSync(file, 0o755);
      console.log(`[pty] fixed spawn-helper exec permission: ${file}`);
    } catch {}
  }
}

ensureMacSpawnHelperExec();

function createManager({
  broadcast,
  broadcastTerminal,
  onFirstPrompt,
  onUserPrompt,
  onIdle,
  onStart,
  onRunning,
  onReset,
  onAgentIdle,
  onExit,
  onDataChunk,
} = {}) {
  const sessions = new Map();
  let idleTimer = null;

  // 轻量可选回调钩子（handoff 等模块使用），任何异常都不能影响原有 PTY 行为。
  function callHook(hook, ...args) {
    if (typeof hook !== 'function') return;
    try {
      hook(...args);
    } catch (error) {
      console.error('[pty] hook failed:', error.message);
    }
  }

  function resolveCwd(node) {
    const root = store.get().project.root;
    const value = (node.cwd || '').trim();
    const cwd = value ? path.resolve(root, value) : root;
    return cwd;
  }

  // 按对话绑定的 CLI 类型取 provider；cliType 缺失时 registry 归一化到 claude。
  function providerFor(conv) {
    return registry.get(conv?.cliType);
  }

  /**
   * 懒绑定会话 id：Claude 由启动参数预生成；AGY / Codex 需要从磁盘上的会话记录中
   * 发现当前对话对应的真实 id。发现新 id 时立即写回 store 并广播状态。
   */
  function tryBindSession(convId) {
    const found = store.findConversation(convId);
    if (!found) return null;
    const { conv, node } = found;
    const provider = providerFor(conv);
    const cwd = resolveCwd(node);
    if (conv.sessionId && provider.sessionExists(cwd, conv.sessionId)) {
      return conv.sessionId;
    }
    const session = sessions.get(convId);
    let discoveredId = null;
    try {
      discoveredId = provider.discoverSession({
        conv,
        cwd,
        startedAt:
          (session && session.startedAt) || Date.parse(conv.startedAt || '') || 0,
        claimedIds: store.claimedSessionIds(conv.cliType, convId),
      });
    } catch (error) {
      console.error('[pty] discoverSession failed:', error.message);
      discoveredId = null;
    }
    if (discoveredId && discoveredId !== conv.sessionId) {
      store.updateConversation(convId, { sessionId: discoveredId });
      store.saveSoon();
      broadcast({ type: 'state', state: store.get() });
      return discoveredId;
    }
    return conv.sessionId || null;
  }

  function statusOf(convId) {
    const session = sessions.get(convId);
    if (session) return session.status;
    const found = store.findConversation(convId);
    return found ? found.conv.status : 'idle';
  }

  function emitStatus(convId, status, extra = {}) {
    const found = store.findConversation(convId);
    if (!found) return;
    const { conv } = found;
    conv.status = status;
    if (extra.exitCode !== undefined) conv.lastExitCode = extra.exitCode;
    if (extra.startedAt !== undefined) conv.startedAt = extra.startedAt;
    if (extra.lastActiveAt !== undefined) conv.lastActiveAt = extra.lastActiveAt;
    store.saveSoon();
    broadcast({
      type: 'status',
      convId,
      status,
      exitCode: conv.lastExitCode === undefined ? null : conv.lastExitCode,
      startedAt: conv.startedAt,
      lastActiveAt: conv.lastActiveAt,
    });
  }

  function logPath(convId) {
    return path.join(store.LOG_DIR, `${convId}.log`);
  }

  function readLogTail(convId, maxBytes = 400 * 1024) {
    const file = logPath(convId);
    try {
      const stat = fs.statSync(file);
      if (!stat.size) return '';
      const start = Math.max(0, stat.size - maxBytes);
      const length = stat.size - start;
      const buffer = Buffer.alloc(length);
      const fd = fs.openSync(file, 'r');
      try {
        fs.readSync(fd, buffer, 0, length, start);
      } finally {
        fs.closeSync(fd);
      }
      let text = buffer.toString('utf8');
      if (start > 0) {
        const newline = text.indexOf('\n');
        if (newline >= 0 && newline < 4096) text = text.slice(newline + 1);
      }
      return text;
    } catch {
      return '';
    }
  }

  function appendChunk(session, data) {
    session.buffer.push(data);
    session.size += data.length;
    while (session.size > MAX_BUFFER && session.buffer.length > 1) {
      const removed = session.buffer.shift();
      session.size -= removed.length;
    }
    if (session.size > MAX_BUFFER) {
      const joined = session.buffer.join('');
      session.buffer = [joined.slice(-MAX_BUFFER)];
      session.size = session.buffer[0].length;
    }
  }

  function openLog(convId) {
    try {
      fs.mkdirSync(store.LOG_DIR, { recursive: true });
      const file = logPath(convId);
      try {
        if (fs.statSync(file).size > MAX_LOG_BYTES) {
          fs.renameSync(file, `${file}.1`);
        }
      } catch {}
      const stream = fs.createWriteStream(file, { flags: 'a' });
      stream.on('error', (err) => {
        console.error('[pty] log stream error:', err.message);
        try {
          stream.destroy();
        } catch {}
      });
      return stream;
    } catch (error) {
      console.error('[pty] log open failed:', error.message);
      return null;
    }
  }

  function killTree(pid) {
    if (!pid) return;
    if (process.platform === 'win32') {
      try {
        spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch {}
      return;
    }
    // POSIX：PTY 子进程在独立进程组中，优先按进程组杀掉以清理孤儿进程。
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {}
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }

  function start(convId, options = {}) {
    const found = store.findConversation(convId);
    if (!found) throw new Error('对话不存在');
    if (sessions.has(convId)) return { status: sessions.get(convId).status, reused: true };

    const { node, conv, isMaster, isIntake } = found;
    const agentRole = isIntake ? 'intake' : isMaster ? 'master' : 'worker';
    const settings = store.get().settings;
    // 默认所有 CLI 进入 auto 模式（除非用户在设置里显式改为其他权限模式）；
    // 主控的「需人类批准」由 master.js 的结构变更审批卡精准控制，不强行降级 CLI 自身的 auto 模式。
    const effectiveSettings = {
      ...settings,
      permissionMode: settings.permissionMode || 'auto',
    };
    const provider = providerFor(conv);
    // 每次启动前先同步一次实时系统 PATH（10s TTL 缓存），确保 detect() 命中用户刚刚更新的新版 CLI！
    try {
      applySystemEnv(process.env, { includePath: true });
    } catch {}
    const info = provider.detect(provider.getCliOverride(settings));
    if (!info.found) throw new Error(info.hint || `未找到 ${provider.label}`);

    const projectRoot = path.resolve(store.get().project.root || '.');
    const cwd = resolveCwd(node);
    let stat = null;
    try {
      stat = fs.statSync(cwd);
    } catch {}
    // 若任务卡绑定了项目内的子目录且尚未创建，自动创建，避免主控新建子目录卡片后派发失败。
    if (!stat) {
      const rel = path.relative(projectRoot, cwd);
      const insideProject = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
      if (insideProject) {
        try {
          fs.mkdirSync(cwd, { recursive: true });
          stat = fs.statSync(cwd);
        } catch {}
      }
    }
    if (!stat || !stat.isDirectory()) {
      throw new Error(`工作目录不存在：${cwd}`);
    }

    let trust = { changed: false };
    if (settings.autoTrust !== false) {
      try {
        provider.ensureTrust(projectRoot);
      } catch {}
      trust = provider.ensureTrust(cwd);
    }

    const resume = Boolean(
      conv.startedBefore && conv.sessionId && provider.sessionExists(cwd, conv.sessionId)
    );
    // 非 AI provider（Bash 终端）不注入任何 AI 上下文，也不写 context 快照文件。
    let contextText = '';
    let snapshotFile = '';
    if (isMaster) {
      // 全局主 Chat：注入权威的全局主控提示词，不写任务组工作文档。
      if (provider.isAiCli !== false) {
        contextText = buildMasterContext(conv);
        snapshotFile = writeSnapshot(convId, contextText);
      }
    } else if (isIntake) {
      // 入口需求澄清 Agent（Tier 1 · Grill-Me）：注入需求澄清与递交主控的系统提示词。
      if (provider.isAiCli !== false) {
        contextText = buildIntakeContext(conv);
        snapshotFile = writeSnapshot(convId, contextText);
      }
    } else if (provider.isAiCli !== false) {
      // 多对话画布的子会话（派生新建或带入站连线）：只注入极简系统提示词，
      // 不再同步/塞入全局工作文档、任务卡与协作规则等冗余上下文。
      const isMinimalContext =
        Boolean(conv.parentConvId) ||
        (typeof store.listConvLinks === 'function' &&
          store.listConvLinks().some((link) => link.targetConvId === conv.id));
      if (isMinimalContext) {
        contextText = buildMinimalContext(node, conv);
      } else {
        workdoc.ensureSync(node);
        workdoc.ensureGlobalSync();
        contextText = buildContext(node, conv);
      }
      snapshotFile = writeSnapshot(convId, contextText);
    }

    const spec = provider.buildStartSpec({
      conv,
      node,
      cwd,
      settings: effectiveSettings,
      contextText,
      snapshotFile,
      resume,
      info,
      agentRole,
    });

    if (isMaster) {
      if (!spec.env || typeof spec.env !== 'object') spec.env = { ...process.env };
      spec.env.DEVATLAS_MASTER_CHAT = '1';
      spec.env.DEVATLAS_MASTER_APPROVAL =
        conv.requireApproval !== false ? 'required' : 'auto';
      spec.env.DEVATLAS_MASTER_AUTO_DISPATCH =
        conv.autoDispatch !== false ? '1' : '0';
      spec.env.DEVATLAS_MASTER_AUTO_REPORT =
        conv.autoReport !== false ? '1' : '0';
    } else if (isIntake) {
      if (!spec.env || typeof spec.env !== 'object') spec.env = { ...process.env };
      spec.env.DEVATLAS_INTAKE_CHAT = '1';
      spec.env.DEVATLAS_INTAKE_ID = conv.id;
    }

    if (!spec.env || typeof spec.env !== 'object') spec.env = { ...process.env };
    // 无论是本地桌面还是 SSH 远端，每次启动终端都同步系统最新环境变量（含代理与 AGY/Claude/Codex 登录态），
    // 避免 DevAtlas 长驻后读到旧快照而必须重启软件。
    try {
      applySystemEnv(spec.env, { includePath: true });
    } catch {}
    if (process.env.DEVATLAS_REMOTE_TOKEN) {
      spec.env.DEVATLAS_REMOTE_TOKEN = process.env.DEVATLAS_REMOTE_TOKEN;
    }
    if (process.env.DEVATLAS_SERVER) {
      spec.env.DEVATLAS_SERVER = process.env.DEVATLAS_SERVER;
    }
    if (process.env.DEVATLAS_REMOTE_MODE === '1') {
      const browserShim = path.join(__dirname, '..', 'bin', 'remote-open-browser.js');
      try {
        if (fs.existsSync(browserShim)) {
          try {
            fs.chmodSync(browserShim, 0o755);
          } catch {}
          spec.env.BROWSER = browserShim;
        }
      } catch {}
    }
    const cols = Math.max(20, Math.min(400, Number(options.cols) || 108));
    const rows = Math.max(6, Math.min(200, Number(options.rows) || 30));

    const spawnOptions = {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: spec.env || process.env,
    };
    // ConPTY 是 Windows 专有选项；macOS/Linux 传入会干扰原生 Unix PTY。
    if (process.platform === 'win32') spawnOptions.useConpty = true;

    let child;
    try {
      if (pty && typeof pty.spawn === 'function') {
        child = pty.spawn(spec.file, spec.args, spawnOptions);
      } else if (process.platform !== 'win32') {
        child = spawnPythonPty(spec.file, spec.args, spawnOptions);
      } else {
        throw new Error('node-pty 未加载');
      }
    } catch (error) {
      emitStatus(convId, 'exited', { exitCode: -1 });
      throw new Error(`启动 ${provider.label} 失败：${error.message}`);
    }

    const session = {
      convId,
      cliType: provider.id,
      agentState: null,
      child,
      pid: child.pid,
      buffer: [],
      size: 0,
      status: 'starting',
      startedAt: Date.now(),
      lastData: Date.now(),
      inputLine: '',
      stopping: false,
      log: openLog(convId),
    };
    sessions.set(convId, session);

    conv.startedBefore = true;
    conv.lastExitCode = null;
    const startedAt = new Date().toISOString();
    emitStatus(convId, 'starting', { startedAt, lastActiveAt: startedAt });

    child.onData((data) => {
      if (sessions.get(convId) !== session) return;
      session.lastData = Date.now();
      appendChunk(session, data);
      if (session.log) {
        try {
          session.log.write(data);
        } catch {}
      }
      try {
        provider.onPtyData({
          conv,
          session,
          data,
          onSessionBound: (sid) => {
            const value = String(sid || '').trim();
            if (!value) return;
            const current = store.findConversation(convId);
            if (!current || current.conv.sessionId === value) return;
            store.updateConversation(convId, { sessionId: value });
            store.saveNow();
            broadcast({ type: 'state', state: store.get() });
          },
          onAgentState: (state) => {
            const prev = session.agentState;
            session.agentState = state;
            // AGY 输出里的 agent_state 从工作中转为 idle，意味着这一轮结束。
            // 作为 Stop hook 的兜底通道通知出去（notifications 侧会自行去重）。
            if (
              ['working', 'tool_use', 'thinking', 'running'].includes(prev) &&
              state === 'idle'
            ) {
              callHook(onAgentIdle, convId);
            }
          },
        });
      } catch (error) {
        console.error('[pty] provider.onPtyData failed:', error.message);
      }
      if (!session.authWarned && provider.matchesAuthError(data)) {
        session.authWarned = true;
        broadcast({
          type: 'notice',
          convId,
          level: 'error',
          message: provider.getAuthNotice(),
        });
      }
      if (!session.stopping && session.status !== 'running') {
        session.status = 'running';
        emitStatus(convId, 'running', { lastActiveAt: new Date().toISOString() });
        callHook(onRunning, convId);
      }
      broadcastTerminal(convId, { type: 'data', convId, data });
      callHook(onDataChunk, convId, data);
    });

    child.onExit(({ exitCode }) => {
      // A late exit from a previous process must never touch the new session
      // that replaced it (restart race: old taskkill arrives after start()).
      if (sessions.get(convId) !== session) return;
      const wasStopping = session.stopping;
      session.status = wasStopping ? 'stopped' : exitCode === 0 ? 'stopped' : 'exited';
      sessions.delete(convId);
      if (session.log) {
        try {
          session.log.end();
        } catch {}
      }
      emitStatus(convId, session.status, { exitCode });
      callHook(onExit, convId, exitCode);
    });

    console.log(`[pty] started ${convId} (${node.title} / ${conv.title}) pid=${child.pid} resume=${resume} trust=${trust.changed}`);

    if (!idleTimer) {
      idleTimer = setInterval(() => {
        const now = Date.now();
        for (const session of sessions.values()) {
          if (session.status === 'running' && now - session.lastData > IDLE_AFTER_MS) {
            session.status = 'waiting';
            const found = store.findConversation(session.convId);
            if (found) found.conv.lastActiveAt = new Date(session.lastData).toISOString();
            emitStatus(session.convId, 'waiting', {
              lastActiveAt: new Date(session.lastData).toISOString(),
            });
            // 转入空闲时先把 AGY / Codex 的真实会话 id 绑定好，后续命名与交接
            // 才能直接读到本轮对话记录。
            try {
              tryBindSession(session.convId);
            } catch (error) {
              console.error('[pty] tryBindSession on idle failed:', error.message);
            }
            if (typeof onIdle === 'function') {
              try {
                onIdle(session.convId);
              } catch {}
            }
          }
        }
      }, 700);
      idleTimer.unref();
    }

    callHook(onStart, convId, { resume });

    return { status: session.status, reused: false, pid: child.pid, resume };
  }

  function stop(convId) {
    const session = sessions.get(convId);
    if (!session) return false;
    session.stopping = true;
    emitStatus(convId, 'stopping');
    try {
      session.child.kill();
    } catch {}
    const pid = session.pid;
    setTimeout(() => {
      if (sessions.get(convId) === session) killTree(pid);
    }, 1200).unref();
    setTimeout(() => {
      if (sessions.get(convId) !== session) return;
      sessions.delete(convId);
      try {
        session.child.kill();
      } catch {}
      if (session.log) {
        try {
          session.log.end();
        } catch {}
      }
      const forcedExitCode = session.status === 'exited' ? 1 : 0;
      emitStatus(convId, 'stopped', { exitCode: forcedExitCode });
      callHook(onExit, convId, forcedExitCode);
    }, 5000).unref();
    return true;
  }

  function waitForExit(convId, timeout = 5000) {
    return new Promise((resolve) => {
      const started = Date.now();
      const check = () => {
        if (!sessions.has(convId) || Date.now() - started > timeout) return resolve();
        setTimeout(check, 120);
      };
      check();
    });
  }

  async function restart(convId, options = {}) {
    const found = store.findConversation(convId);
    if (!found) throw new Error('对话不存在');
    if (sessions.has(convId)) {
      stop(convId);
      await waitForExit(convId, 4500);
    }
    // If the process refused to die, make sure the session slot is clear.
    const leftover = sessions.get(convId);
    if (leftover) {
      leftover.stopping = true;
      killTree(leftover.pid);
      sessions.delete(convId);
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    // 重启单个对话时强制失效缓存，立刻读取最新系统环境变量 / 代理 / 登录凭据 / 新装 CLI 版本。
    clearSystemEnvCache();
    try {
      const foundRestart = store.findConversation(convId);
      if (foundRestart?.conv) {
        const prov = providerFor(foundRestart.conv);
        if (prov && typeof prov.clearCache === 'function') prov.clearCache();
      }
    } catch {}
    return start(convId, options);
  }

  async function resetSession(convId) {
    const found = store.findConversation(convId);
    if (!found) throw new Error('对话不存在');
    const provider = providerFor(found.conv);
    if (sessions.has(convId)) {
      stop(convId);
      await waitForExit(convId, 4500);
    }
    const leftover = sessions.get(convId);
    if (leftover) {
      killTree(leftover.pid);
      sessions.delete(convId);
    }
    found.conv.sessionId = provider.createInitialSessionId();
    found.conv.startedBefore = false;
    found.conv.lastExitCode = null;
    found.conv.lastActiveAt = null;
    found.conv.firstMessage = '';
    found.conv.firstMessageSource = '';
    found.conv.firstMessageAt = null;
    try {
      fs.unlinkSync(logPath(convId));
    } catch {}
    try {
      provider.invalidateSessionCache();
      provider.cleanupConversation(convId);
    } catch (error) {
      console.error('[pty] provider cleanup on reset failed:', error.message);
    }
    // 重置会话后旧图片不再有意义，一并清理上传目录。
    try {
      images.cleanupConversation(convId);
    } catch (error) {
      console.error('[pty] uploads cleanup on reset failed:', error.message);
    }
    emitStatus(convId, 'idle');
    store.saveNow();
    callHook(onReset, convId);
    return found.conv.sessionId;
  }

  // 删除对话时清理 provider 自有数据（如 AGY 的 context/<convId>、
  // Claude 的会话级 hook 配置文件）。对话可能已被 store.deleteConversation
  // 移除，此时对所有 provider 安全地尝试一遍（cleanupConversation 必须幂等）。
  function cleanupConversationData(convId) {
    const found = store.findConversation(convId);
    const ids = [];
    if (found) {
      try {
        ids.push(providerFor(found.conv).id);
      } catch {
        if (found.conv.cliType) ids.push(found.conv.cliType);
      }
    } else {
      const session = sessions.get(convId);
      if (session && session.cliType) ids.push(session.cliType);
    }
    for (const id of ['claude', 'agy', 'codex']) {
      if (!ids.includes(id)) ids.push(id);
    }
    for (const id of ids) {
      try {
        registry.get(id).cleanupConversation(convId);
      } catch (error) {
        console.error('[pty] provider cleanup on remove failed:', error.message);
      }
    }
  }

  function remove(convId) {
    cleanupConversationData(convId);
    try {
      images.cleanupConversation(convId);
    } catch (error) {
      console.error('[pty] uploads cleanup on remove failed:', error.message);
    }
    if (sessions.has(convId)) {
      stop(convId);
      setTimeout(() => {
        const session = sessions.get(convId);
        if (session) {
          killTree(session.pid);
          sessions.delete(convId);
        }
        try {
          fs.unlinkSync(logPath(convId));
          fs.unlinkSync(`${logPath(convId)}.1`);
        } catch {}
      }, 900).unref();
    } else {
      try {
        fs.unlinkSync(logPath(convId));
        fs.unlinkSync(`${logPath(convId)}.1`);
      } catch {}
    }
  }

  function input(convId, data) {
    const session = sessions.get(convId);
    if (!session) return false;
    try {
      session.child.write(data);
      capturePrompt(session, data);
      return true;
    } catch {
      return false;
    }
  }

  function capturePrompt(session, data) {
    if (!session.inputLine) session.inputLine = '';
    // 去掉括号粘贴的起止标记，避免 `[200~` / `[201~` 残留进 inputLine。
    const text = String(data || '').replace(/\x1b\[20[01]~/g, '');
    for (const ch of text) {
      if (ch === '\r' || ch === '\n') {
        const line = session.inputLine.replace(/^\[[A-Z~]/g, '').trim();
        session.inputLine = '';
        if (!line || line.startsWith('/')) continue;
        if (line.length < 2) continue;
        const found = store.findConversation(session.convId);
        if (!found) continue;
        if (!found.conv.firstPrompt && typeof onFirstPrompt === 'function') {
          try {
            onFirstPrompt(session.convId, line);
          } catch {}
        }
        // 每次真实用户提交（含后续多轮，不限于 firstPrompt）都通知流控引擎，
        // 用于识别「人类已回复暂停中的 A2A 提问」等状态迁移。
        callHook(onUserPrompt, session.convId, line);
        const now = new Date().toISOString();
        found.conv.lastActiveAt = now;
        store.saveSoon();
        if (session.status !== 'running') {
          session.status = 'running';
          emitStatus(session.convId, 'running', { lastActiveAt: now });
          callHook(onRunning, session.convId);
        }
      } else if (ch === '\x7f' || ch === '\b') {
        session.inputLine = session.inputLine.slice(0, -1);
      } else if (ch >= ' ' && ch !== '\x1b') {
        session.inputLine = (session.inputLine + ch).slice(-600);
      }
    }
  }

  function resize(convId, cols, rows) {
    const session = sessions.get(convId);
    if (!session) return false;
    const c = Math.max(20, Math.min(400, Number(cols) || 0));
    const r = Math.max(6, Math.min(200, Number(rows) || 0));
    if (!c || !r) return false;
    try {
      session.child.resize(c, r);
      return true;
    } catch {
      return false;
    }
  }

  function snapshot(convId) {
    const session = sessions.get(convId);
    if (session) return { data: session.buffer.join(''), status: session.status, live: true };
    const found = store.findConversation(convId);
    return {
      data: readLogTail(convId),
      status: found ? found.conv.status : 'idle',
      live: false,
    };
  }

  function runningCount() {
    return sessions.size;
  }

  function list() {
    return [...sessions.keys()].map((convId) => ({
      convId,
      status: sessions.get(convId).status,
      pid: sessions.get(convId).pid,
      startedAt: sessions.get(convId).startedAt,
    }));
  }

  function shutdown() {
    for (const session of sessions.values()) {
      session.stopping = true;
      try {
        session.child.kill();
      } catch {}
      killTree(session.pid);
    }
    sessions.clear();
  }

  return {
    start,
    stop,
    restart,
    resetSession,
    waitForExit,
    remove,
    input,
    resize,
    snapshot,
    statusOf,
    runningCount,
    list,
    shutdown,
    resolveCwd,
    providerFor,
    tryBindSession,
    getSession: (convId) => sessions.get(convId) || null,
    _sessions: sessions,
  };
}

module.exports = { createManager };
