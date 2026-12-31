const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { fileURLToPath } = require('url');
const { spawn } = require('child_process');
const express = require('express');
const WebSocketLib = require('ws');
const { WebSocketServer } = WebSocketLib;
const WebSocketClient = WebSocketLib.WebSocket || WebSocketLib;
const store = require('./store');
const workspaces = require('./workspaces');
const images = require('./images');
const files = require('./files');
const { createSshManager } = require('./ssh');
const { createPortWatcher } = require('./port-watcher');
const { applySystemEnv, clearSystemEnvCache, redactProxyUrl } = require('./remote-env');
const claude = require('./claude');
const { registry, normalizeCliType, isValidCliType } = require('./cli/registry');
const { createCliInstaller } = require('./cli/installer');
const ai = require('./ai');
const workdoc = require('./workdoc');
const { buildContext, buildExtractPrompt, hasTranscript } = require('./context');
const { createManager } = require('./pty');
const { createNotificationManager } = require('./notifications');
const { createHandoffManager } = require('./handoff');
const { createFlowController } = require('./flow');
const { createTimelineTracker, makeTimelineSnippet } = require('./timeline');
const { createDispatcher } = require('./dispatcher');
const { createMasterController } = require('./master');
const { createIntakeController } = require('./intake');
const naming = require('./naming');
const summary = require('./summary');
const skills = require('./skills');

const DEFAULT_PORT =
  process.env.PORT !== undefined &&
  process.env.PORT !== '' &&
  Number.isFinite(Number(process.env.PORT))
    ? Number(process.env.PORT)
    : 5178;
const DEFAULT_HOST = process.env.HOST || '127.0.0.1';
const DEFAULT_PROD = process.argv.includes('--prod') || process.env.NODE_ENV === 'production';
const DIST = path.join(store.ROOT, 'dist');

function isPortAvailable(port, host) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => tester.close(() => resolve(true)));
    tester.listen(port, host);
  });
}

async function resolveListenPort(requestedPort, host, autoPort) {
  if (requestedPort === 0) return 0;
  const startPort = Number(requestedPort) || 5178;
  if (!autoPort) return startPort;
  for (let candidate = startPort; candidate < startPort + 40; candidate += 1) {
    if (await isPortAvailable(candidate, host)) return candidate;
  }
  return 0;
}

function revealFolderInOs(dir) {
  let stat = null;
  try {
    stat = fs.statSync(dir);
  } catch {}
  if (!stat || !stat.isDirectory()) {
    throw new Error(`目录不存在：${dir}`);
  }
  const cmd =
    process.platform === 'win32'
      ? 'explorer.exe'
      : process.platform === 'darwin'
        ? 'open'
        : 'xdg-open';
  spawn(cmd, [dir], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

function revealPathInOs(targetPath, { isDir = false } = {}) {
  const value = String(targetPath || '').trim();
  if (!value) throw new Error('目标路径为空');
  if (process.platform === 'win32') {
    if (isDir) {
      spawn('explorer.exe', [value], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else {
      spawn('explorer.exe', [`/select,${value}`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    }
    return;
  }
  if (process.platform === 'darwin') {
    spawn('open', isDir ? [value] : ['-R', value], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
    return;
  }
  const dir = isDir ? value : path.dirname(value);
  spawn('xdg-open', [dir], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

function openWithOsDefault(target, { isUrl = false } = {}) {
  const value = String(target || '').trim();
  if (!value) throw new Error('目标路径为空');
  if (process.platform === 'win32') {
    // PowerShell Start-Process 原生支持 Unicode（含中文文件名与空格），不会受 cmd 代码页乱码影响。
    const escaped = value.replace(/'/g, "''");
    spawn(
      'powershell.exe',
      ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', `Start-Process -FilePath '${escaped}'`],
      { detached: true, stdio: 'ignore', windowsHide: true }
    ).unref();
    return;
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(cmd, [value], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

const SKIP_LOOKUP_DIRS = new Set([
  'node_modules',
  '.git',
  '.devatlas',
  'dist',
  'release',
  '.next',
  '__pycache__',
  '.venv',
  'venv',
]);

function findBareFileInDir(rootDir, basename, maxDepth = 4, maxEntries = 1500) {
  if (!rootDir || !basename) return null;
  const targetLower = process.platform === 'win32' ? basename.toLowerCase() : basename;
  const queue = [{ dir: rootDir, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < maxEntries) {
    const { dir, depth } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (visited > maxEntries) break;
      const name = entry.name;
      const matchName = process.platform === 'win32' ? name.toLowerCase() : name;
      const full = path.join(dir, name);
      if (matchName === targetLower) return full;
      if (entry.isDirectory() && depth < maxDepth && !SKIP_LOOKUP_DIRS.has(name)) {
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  return null;
}

/**
 * 把 file:// / vscode://file/ / cursor://file/ URI 稳健转换为本地文件系统路径：
 *  - 支持 Codex CLI 在 Linux/macOS 常见的 RFC 8089 带主机名格式：`file://<hostname>/home/...`
 *  - 支持 `file://localhost/...`、`file:///home/...`、`file:///C:/...`、`file://C:/...`
 *  - 支持 Windows UNC、中文 percent-encoding、未编码中文/空格、?query 与 #L... 锚点
 *  - 保留尾部 `:line[:col]` 交由上层 variant 剥离逻辑统一处理
 */
function parseFileUriToPath(rawUri) {
  let uri = String(rawUri || '').trim();
  if (!uri) return '';

  // 兼容 vscode://file/...、vscode-insiders://file/...、cursor://file/...
  const editorMatch = uri.match(/^(?:vscode(?:-insiders)?|cursor):\/\/file\/(.*)$/i);
  if (editorMatch) {
    let rest = editorMatch[1].split('#')[0].split('?')[0];
    try {
      rest = decodeURIComponent(rest);
    } catch {}
    if (/^[A-Za-z]:[\\/]/.test(rest)) return rest;
    return rest.startsWith('/') ? rest : `/${rest}`;
  }

  if (!/^file:\/\//i.test(uri)) return uri;

  // 先去掉 #hash 和 ?query（保留路径和 :line:col）
  const clean = uri.split('#')[0].split('?')[0];
  const rest = clean.replace(/^file:\/\//i, '');
  let decoded = rest;
  try {
    decoded = decodeURIComponent(rest);
  } catch {}

  // Case 1: file:///C:/... 或 file://C:/...（含 %3A 编码盘符）
  const winDriveDirect = decoded.match(/^\/?([A-Za-z]:[\\/].*)$/);
  if (winDriveDirect) {
    return winDriveDirect[1].replace(/\//g, process.platform === 'win32' ? '\\' : '/');
  }

  // Case 2: file://<hostname>/C:/... (带主机名的 Windows 路径，避免 Node fileURLToPath 误转成 \\host\C:\...)
  const winDriveHost = decoded.match(/^[^\\/]+\/([A-Za-z]:[\\/].*)$/);
  if (winDriveHost) {
    return winDriveHost[1].replace(/\//g, process.platform === 'win32' ? '\\' : '/');
  }

  // Case 3: file:///home/... (标准 POSIX 绝对路径，保留单个前导 /)
  if (decoded.startsWith('/')) {
    return decoded.replace(/^\/+/, '/');
  }

  // Case 4: file://<hostname>/home/... 或 file://localhost/home/... (Codex OSC 8 常见格式)
  const slashIdx = decoded.indexOf('/');
  if (slashIdx > 0) {
    const host = decoded.slice(0, slashIdx);
    const posixPath = decoded.slice(slashIdx);
    if (
      process.platform === 'win32' &&
      host.toLowerCase() !== 'localhost' &&
      host.toLowerCase() !== String(os.hostname() || '').toLowerCase() &&
      !/^\/[A-Za-z]:/.test(posixPath)
    ) {
      return `\\\\${host}${posixPath.replace(/\//g, '\\')}`;
    }
    return posixPath;
  }

  try {
    return fileURLToPath(clean);
  } catch {
    return decoded;
  }
}

/**
 * 解析终端里 Ctrl+Click 的链接或文件路径：
 *  - 支持 http(s):// 外部链接
 *  - 支持 file:// URI（含 Codex RFC 8089 主机名、中文 percent-encoding 与 Windows 盘符）
 *  - 支持 vscode://file/ / cursor://file/ URI
 *  - 支持绝对路径（Windows / POSIX / ~）与相对路径（先按会话 cwd 解析，再回退项目根目录）
 *  - 自动剥离常见行号/列号后缀（:42、:42:10、#L42-L50）与外层引号/括号
 */
function resolveTerminalTarget(rawTarget, { convCwd = '', projectRoot = '' } = {}) {
  let text = String(rawTarget || '').trim();
  if (!text) return null;

  // 去掉首尾包裹的引号/尖括号/反引号
  text = text.replace(/^['"`<（(]+/, '').replace(/['"`>）),;，。；]+$/, '').trim();
  if (!text) return null;

  if (/^https?:\/\//i.test(text)) {
    return { kind: 'url', target: text };
  }

  // file:// / vscode://file/ / cursor://file/ URI 转为本地路径
  if (/^(?:file|vscode(?:-insiders)?|cursor):\/\//i.test(text)) {
    text = parseFileUriToPath(text);
  }

  // 构造候选路径（原样 + 剥离 :line[:col] / #L... 后缀）
  const variants = [];
  const pushVariant = (v) => {
    const s = String(v || '').trim();
    if (s && !variants.includes(s)) variants.push(s);
  };
  pushVariant(text);
  const noHash = text.replace(/#L?\d+(?:[-–]L?\d+)?$/i, '');
  pushVariant(noHash);
  // 剥离尾部 :line 或 :line:col（保留 Windows 盘符的 C:）
  const noLine = noHash.replace(/(?<=.{2}):\d+(?::\d+)?$/, '');
  pushVariant(noLine);
  // 兼容行尾可能粘连的中文/英文标点
  pushVariant(noLine.replace(/[.,;:!?。，；：！？）】\]]+$/, ''));

  const baseDirs = [];
  if (convCwd) baseDirs.push(convCwd);
  if (projectRoot && !baseDirs.includes(projectRoot)) baseDirs.push(projectRoot);

  const expandHome = (p) =>
    /^~[\\/]/.test(p) ? path.join(os.homedir(), p.slice(2)) : p === '~' ? os.homedir() : p;

  const isWinAbs = (p) => /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p);

  for (const variant of variants) {
    const expanded = expandHome(variant);
    const candidates = [];
    if (path.isAbsolute(expanded) || isWinAbs(expanded)) {
      candidates.push(path.normalize(expanded));
    } else {
      for (const dir of baseDirs) {
        candidates.push(path.resolve(dir, expanded));
      }
    }
    for (const candidate of candidates) {
      try {
        const stat = fs.statSync(candidate);
        return {
          kind: stat.isDirectory() ? 'dir' : 'file',
          target: candidate,
          name: path.basename(candidate) || candidate,
        };
      } catch {
        // try next candidate
      }
    }
  }

  // 独立文件名（如 master.css）或带尾斜杠的独立目录名（如 05_delivery/）若不在根目录，在工作目录/项目内浅层查找。
  const bareDirCandidate = variants.find((v) => v && /^[^\\/]+[\\/]$/.test(v));
  const bareFileCandidate = variants.find((v) => v && !/[\\/]/.test(v) && /\.[A-Za-z0-9]{1,10}$/.test(v));
  const bareTarget = bareDirCandidate ? bareDirCandidate.replace(/[\\/]+$/, '') : bareFileCandidate;
  if (bareTarget) {
    for (const dir of baseDirs) {
      const found = findBareFileInDir(dir, bareTarget);
      if (found) {
        let isDir = false;
        try {
          isDir = fs.statSync(found).isDirectory();
        } catch {}
        return {
          kind: isDir ? 'dir' : 'file',
          target: found,
          name: path.basename(found) || bareTarget,
        };
      }
    }
  }
  return null;
}

function log(...args) {
  console.log('[devatlas]', ...args);
}

// Child CLIs inherit process.env, so keep DEVATLAS_LANG aligned with the
// active project language (flow-guard-hook.js reads it for block messages).
function syncLanguageEnv() {
  try {
    process.env.DEVATLAS_LANG = store.getLanguage(store.get());
  } catch {}
}

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function asString(value, max = 2000) {
  if (typeof value !== 'string') return '';
  return value.slice(0, max);
}

function validColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined;
}

// x-image-name 头部可能经过 encodeURIComponent，解码失败时按原样使用。
function decodeImageName(value) {
  if (value == null) return '';
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return '';
  try {
    return decodeURIComponent(String(raw));
  } catch {
    return String(raw);
  }
}

function taskCardInput(value) {
  if (!value || typeof value !== 'object') return undefined;
  const card = {};
  for (const key of ['why', 'discussed', 'steps', 'progress', 'blocker', 'next']) {
    if (value[key] !== undefined) card[key] = asString(value[key], 2000);
  }
  if (value.percent !== undefined) {
    const percent = Number(value.percent);
    card.percent = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : 0;
  }
  return card;
}

function readArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) return String(process.argv[idx + 1]);
  const prefix = `${flag}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

function isLocalGatewayOnlyRoute(pathname) {
  if (!pathname || !pathname.startsWith('/api/')) return true;
  if (pathname === '/api/health') return true;
  if (pathname === '/api/open-vscode') return true;
  if (pathname === '/api/open-link') return true;
  if (pathname === '/api/windows/new') return true;
  if (pathname === '/api/workspaces' || pathname.startsWith('/api/workspaces/')) return true;
  if (pathname === '/api/ssh' || pathname.startsWith('/api/ssh/')) return true;
  if (pathname === '/api/fs' || pathname.startsWith('/api/fs/')) return true;
  return false;
}

async function startServer(options = {}) {
  const requestedPort =
    options.port !== undefined && options.port !== null ? Number(options.port) : DEFAULT_PORT;
  const HOST = options.host || DEFAULT_HOST;
  const PROD = options.prod !== undefined ? Boolean(options.prod) : DEFAULT_PROD;
  const autoPort = Boolean(options.autoPort);
  const isDesktop = Boolean(options.isDesktop);
  const remoteMode = Boolean(options.remoteMode || process.env.DEVATLAS_REMOTE_MODE === '1');
  try {
    const inherited = applySystemEnv(process.env, { force: true, includePath: true });
    if (inherited.proxyKeys.length > 0) {
      const preview = inherited.proxyKeys
        .slice(0, 6)
        .map((k) => `${k}=${redactProxyUrl(process.env[k] || process.env[k.toUpperCase()] || '')}`)
        .join(', ');
      log(`system env & proxy inherited (${inherited.source}, ${inherited.appliedKeys.length} vars): ${preview}`);
    }
  } catch {}
  const remoteToken = String(options.remoteToken || process.env.DEVATLAS_REMOTE_TOKEN || '').trim();
  const readyFile = String(options.readyFile || process.env.DEVATLAS_READY_FILE || '').trim();
  const remoteRootArg = readArgValue('--remote-root');
  const onFocusRequest =
    typeof options.onFocusRequest === 'function' ? options.onFocusRequest : null;
  const onOpenPath =
    typeof options.onOpenPath === 'function' ? options.onOpenPath : null;
  const onRevealPath =
    typeof options.onRevealPath === 'function' ? options.onRevealPath : null;
  const onOpenExternal =
    typeof options.onOpenExternal === 'function' ? options.onOpenExternal : null;
  const onNewWindow =
    typeof options.onNewWindow === 'function' ? options.onNewWindow : null;

  const initialWorkspace = workspaces.resolveStartupWorkspace({
    initialRoot: options.initialRoot || remoteRootArg || null,
    isDesktop,
  });
  store.configureWorkspace({
    projectRoot: initialWorkspace.root,
    dataDir: initialWorkspace.dataDir,
    isDemo: false,
  });
  store.init();
  syncLanguageEnv();

  function sweepWorkspaceImages() {
    try {
      const activeIds = new Set();
      const st = store.get();
      if (st.masterChat?.id) activeIds.add(String(st.masterChat.id));
      for (const intake of st.intakeChats || []) {
        if (intake && intake.id) activeIds.add(String(intake.id));
      }
      for (const node of st.nodes || []) {
        for (const conv of node.conversations || []) {
          if (conv && conv.id) activeIds.add(String(conv.id));
        }
      }
      images.sweepExpired(activeIds);
    } catch (error) {
      console.error('[images] sweep failed:', error.message);
    }
  }

  // 启动时清理不再活跃会话的上传目录与过期文件（尽力而为，绝不阻断启动）。
  sweepWorkspaceImages();
  workdoc.ensureAll();
  naming.backfill();

  if (process.argv.includes('--check')) {
    const state = store.get();
    const all = registry.detectAll(state.settings, { projectRoot: state.project.root });
    console.log(
      JSON.stringify(
        {
          ok: all.list.some((cli) => cli.found),
          hasAnyAiCli: all.hasAnyAiCli,
          claude: all.byId.claude,
          agy: all.byId.agy,
          codex: all.byId.codex,
          shell: all.byId.shell,
          clis: all.list,
          port: requestedPort,
          root: state.project.root,
          state: store.STATE_FILE,
          workspace: workspaces.getActiveWorkspace(),
        },
        null,
        2
      )
    );
    return null;
  }

  let boundPort = requestedPort;
  let boundUrl = `http://${HOST}:${requestedPort}`;

  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  app.disable('x-powered-by');

  // Remote-mode ephemeral bearer auth (loopback-only remote DevAtlas Server)
  if (remoteToken) {
    app.use('/api', (req, res, next) => {
      const provided = String(req.get('x-devatlas-token') || req.query?.token || '').trim();
      if (provided !== remoteToken) {
        return res.status(401).json({ ok: false, error: 'Unauthorized remote token' });
      }
      next();
    });
  }

  let ssh = null;

  // Local gateway reverse-proxy: when connected to an SSH Remote workspace, transparently
  // forward all workspace business APIs (including raw uploads & streaming file previews)
  // through the active SSH tunnel while keeping /api/workspaces, /api/ssh, /api/fs local.
  app.use((req, res, next) => {
    if (remoteMode || !ssh) return next();
    const target = ssh.getActiveProxyTarget();
    if (!target || isLocalGatewayOnlyRoute(req.path)) return next();

    const headers = { ...req.headers };
    headers.host = `${target.host}:${target.port}`;
    if (target.token) headers['x-devatlas-token'] = target.token;

    const proxyReq = http.request(
      {
        host: target.host,
        port: target.port,
        path: req.originalUrl,
        method: req.method,
        headers,
      },
      (proxyRes) => {
        res.status(proxyRes.statusCode || 502);
        for (const [k, v] of Object.entries(proxyRes.headers || {})) {
          if (v !== undefined) res.setHeader(k, v);
        }
        proxyRes.pipe(res);
      }
    );
    proxyReq.on('error', (error) => {
      if (res.headersSent) return;
      res.status(502).json({
        ok: false,
        sshProxyError: true,
        error: `SSH 远端连接中断：${error.message}`,
      });
    });
    req.pipe(proxyReq);
  });

  app.use(express.json({ limit: '512kb' }));

  function broadcast(message) {
    const payload = JSON.stringify(message);
    for (const client of wss.clients) {
      if (client.readyState === 1) client.send(payload);
    }
  }

  function bounceClientsForModeSwitch() {
    for (const client of wss.clients) {
      try {
        if (client._remoteWs) {
          client._remoteWs.close();
          client._remoteWs = null;
        }
        client.close(4001, 'workspace_mode_switched');
      } catch {}
    }
  }

  if (!remoteMode) {
    ssh = createSshManager({
      broadcast,
      onReconnected: () => bounceClientsForModeSwitch(),
    });
  }

  function broadcastTerminal(convId, message) {
    const payload = JSON.stringify(message);
    for (const client of wss.clients) {
      if (client.readyState === 1 && client.attached && client.attached.has(convId)) {
        client.send(payload);
      }
    }
  }

  let handoff = null;
  let notifications = null;
  let flow = null;
  let timeline = null;
  let dispatcher = null;
  let master = null;
  let intake = null;
  let portWatcher = null;
  const cliInstaller = createCliInstaller({ registry, store, broadcast });
  const isMasterConv = (convId) => convId === store.MASTER_CONV_ID;
  const isIntakeConv = (convId) => {
    const found = store.findConversation(convId);
    return Boolean(found && found.isIntake);
  };
  const isVirtualConv = (convId) => isMasterConv(convId) || isIntakeConv(convId);
  const pty = createManager({
    broadcast,
    broadcastTerminal,
    onFirstPrompt: (convId, prompt) => {
      if (isMasterConv(convId)) return;
      naming.nameFromPrompt(convId, prompt);
    },
    onUserPrompt: (convId, line) => {
      // 全局主 Chat 与入口澄清 Agent 独立于任务组画布、A2A 流控与 Roadmap 时间线，避免打字/提交触发画布全量广播。
      if (isVirtualConv(convId)) return;
      flow?.onUserPrompt(convId, line);
      timeline?.beginRun({ convId, trigger: 'user', prompt: line });
    },
    onExit: (convId, exitCode) => {
      if (!isVirtualConv(convId)) timeline?.onPtyExit(convId, exitCode);
      dispatcher?.onPtyExit(convId, exitCode);
      intake?.onDispatchSettled();
    },
    onIdle: (convId) => {
      if (isMasterConv(convId)) {
        intake?.onMasterIdle();
      } else if (isIntakeConv(convId)) {
        naming.start(convId);
      } else {
        naming.start(convId);
        handoff?.onConvIdle(convId);
      }
      dispatcher?.onConvIdle(convId);
    },
    onStart: (convId, meta) => {
      if (isVirtualConv(convId)) return;
      handoff
        ?.deliverPendingLinks(convId, { afterStart: true, resume: meta?.resume })
        .catch((err) => {
          console.error('[handoff] auto-deliver failed:', err.message);
        });
    },
    onRunning: (convId) => {
      if (isVirtualConv(convId)) return;
      handoff?.onConvRunning(convId);
      flow?.onConvRunning(convId);
    },
    onReset: (convId) => {
      if (isVirtualConv(convId)) return;
      handoff?.onSessionReset(convId);
      flow?.onSessionReset(convId);
      dispatcher?.onConvReset(convId);
    },
    onAgentIdle: (convId) => notifications?.handleAgentIdle(convId),
    onDataChunk: (_convId, chunk) => portWatcher?.notifyTerminalOutput(chunk),
  });
  notifications = createNotificationManager({
    store,
    registry,
    pty,
    broadcast,
    hasActiveDispatch: (convId) => Boolean(dispatcher && dispatcher.hasActiveDispatch(convId)),
    onTurnComplete: (payload) => {
      const convId = payload?.convId;
      if (isMasterConv(convId)) {
        dispatcher?.onConvTurnComplete(convId, payload);
        intake?.onMasterIdle();
        return;
      }
      if (isIntakeConv(convId)) return;
      flow?.onConvTurnComplete(convId, payload);
      dispatcher?.onConvTurnComplete(convId, payload);
      intake?.onDispatchSettled();
      timeline?.finishRun(convId, {
        status: 'done',
        prompt: payload?.lastUserPrompt,
        result: payload?.assistantResult,
        summary: payload?.snippet,
      });
    },
  });
  handoff = createHandoffManager({ pty, broadcast });
  handoff.startPeriodicVerify(60000);
  flow = createFlowController({
    pty,
    store,
    registry,
    handoff,
    notifications,
    broadcast,
    onA2aDispatch: ({ convId, sourceTitle, instruction }) => {
      timeline?.beginRun({
        convId,
        trigger: 'a2a',
        prompt:
          instruction ||
          (store.getLanguage(store.get()) === 'en'
            ? 'Receive the upstream A2A report (Hook read-only; think, then ask a human)'
            : 'A2A 接收上游报告（Hook 只读思考后向人类提问）'),
        a2aSourceTitle: sourceTitle,
      });
    },
  });
  timeline = createTimelineTracker({ store, pty, registry, broadcast });
  timeline.backfillExisting();
  dispatcher = createDispatcher({
    store,
    pty,
    registry,
    flow,
    handoff,
    workdoc,
    notifications,
    timeline,
    broadcast,
    onSettled: () => intake?.onDispatchSettled(),
  });
  master = createMasterController({ store, workdoc, flow, dispatcher, broadcast });
  intake = createIntakeController({
    store,
    pty,
    registry,
    dispatcher,
    notifications,
    broadcast,
  });
  naming.init({ broadcast });

  // 每个任务组的文档初始化任务去重
  const workdocJobs = new Map();

  function syncNodeDoc(node) {
    try {
      workdoc.ensureSync(node);
      workdoc.ensureGlobalSync();
      workdoc
        .appendGlobalIndex(node)
        .catch((error) => console.error('[workdoc] global index failed:', error.message));
    } catch (error) {
      console.error('[workdoc] ensure failed:', error.message);
    }
  }

  function scheduleWorkdocInit(nodeId, force = false) {
    const node = store.findNode(nodeId);
    if (!node) return;
    syncNodeDoc(node);
    if (workdocJobs.has(nodeId)) return;
    if (!force && node.workdoc) {
      const content = workdoc.read(node).content;
      if (content.length > 320 && !content.includes('_待补充') && !content.includes('_TBD')) {
        return;
      }
    }
    const job = (async () => {
      broadcast({ type: 'workdoc', nodeId, status: 'initializing' });
      try {
        const result = await workdoc.initializeWithAgent(node);
        if (result && result.ok) {
          broadcast({ type: 'workdoc', nodeId, status: 'ready' });
        } else {
          broadcast({
            type: 'workdoc',
            nodeId,
            status: 'fallback',
            error:
              result?.error ||
              (store.getLanguage(store.get()) === 'en' ? 'AI initialisation failed' : 'AI 初始化失败'),
          });
        }
      } catch (error) {
        console.error('[workdoc] agent init failed:', error.message);
        broadcast({ type: 'workdoc', nodeId, status: 'fallback', error: error.message });
      } finally {
        workdocJobs.delete(nodeId);
      }
    })();
    workdocJobs.set(nodeId, job);
  }

  async function appendToDoc(node, section, text) {
    const key = String(section || 'done').trim();
    if (/^(todo|待办)/i.test(key)) return workdoc.addTodo(node, text);
    if (/^(done|completed|changes|完成|已完成)/i.test(key)) return workdoc.appendDone(node, text);
    if (/^(rule|rules|mandatory|规则|决策)/i.test(key)) return workdoc.addRule(node, text);
    return workdoc.writeSection(node, key, text);
  }

  // 补齐前端所需的缩略图 URL 与 CLI 专属粘贴块。
  function imagePayload(convId, node, provider, item) {
    const cwd = pty.resolveCwd(node);
    let pasteChunks = [];
    try {
      pasteChunks = provider.formatImageInput([item.path], {
        cwd,
        platform: process.platform,
      });
    } catch {
      pasteChunks = [];
    }
    return {
      id: item.id,
      filename: item.filename,
      originalName: item.originalName,
      mime: item.mime,
      size: item.size,
      createdAt: item.createdAt,
      path: item.path,
      url: `/api/conversations/${encodeURIComponent(convId)}/images/${encodeURIComponent(item.id)}`,
      pasteChunks,
    };
  }

  // ---------------- 工作区热切换 ----------------
  async function openWorkspace(input = {}) {
    const opts = typeof input === 'string' ? { root: input } : input || {};
    const {
      id = null,
      root = null,
      name = '',
      description = '',
      color = '',
      createDir = false,
      createIfMissing = false,
      initTemplate = 'starter',
      activate = true,
      stopRunning = false,
    } = opts;
    const shouldCreate = Boolean(createDir || createIfMissing);

    // Register-only mode (activate === false) does not switch the active workspace.
    if (activate === false && root) {
      try {
        const registered = workspaces.openOrRegisterWorkspace({
          root,
          name,
          description,
          color,
          createDir: shouldCreate,
          initTemplate,
          activate: false,
        });
        const created = Boolean(registered._created);
        const migratedFrom = registered._migratedFrom || null;
        delete registered._created;
        delete registered._migratedFrom;
        return {
          ok: true,
          switched: false,
          created,
          migratedFrom,
          workspace: registered,
          workspaces: workspaces.listWorkspaces(),
        };
      } catch (error) {
        return { ok: false, status: 400, error: error.message || '注册工作区失败' };
      }
    }

    const currentActive = workspaces.getActiveWorkspace();
    let targetExisting = null;
    if (id) {
      targetExisting = workspaces.getWorkspace(id);
      if (!targetExisting) {
        return { ok: false, status: 404, error: '工作区不存在' };
      }
      if (targetExisting.kind === 'ssh' && ssh) {
        const runningCount = pty.runningCount();
        if (runningCount > 0 && !stopRunning) {
          return {
            ok: false,
            status: 409,
            requiresConfirm: true,
            runningCount,
            error: `当前工作区有 ${runningCount} 个运行中的终端，切换到 SSH 工作区将停止本地终端`,
          };
        }
        if (runningCount > 0) pty.shutdown();
        try {
          const connected = await ssh.connectHost(targetExisting.ssh);
          const activated = workspaces.activateWorkspace(targetExisting.id);
          broadcast({
            type: 'workspace-switched',
            workspace: activated,
            remote: ssh.getStatus(),
          });
          bounceClientsForModeSwitch();
          return {
            ok: true,
            switched: true,
            workspace: activated,
            workspaces: workspaces.listWorkspaces(),
            remote: connected.session,
          };
        } catch (error) {
          return { ok: false, status: 502, error: error.message || 'SSH 工作区连接失败' };
        }
      }
      if (!targetExisting.exists) {
        return { ok: false, status: 400, error: `工作区目录不存在：${targetExisting.root}` };
      }
    } else if (root) {
      const resolvedRoot = path.resolve(String(root).trim());
      if (!shouldCreate && (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory())) {
        return { ok: false, status: 400, error: `工作区目录不存在：${resolvedRoot}` };
      }
      const key = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot;
      targetExisting =
        workspaces
          .listWorkspaces()
          .find(
            (item) =>
              item.kind !== 'ssh' &&
              (process.platform === 'win32' ? item.root.toLowerCase() : item.root) === key
          ) || null;
    } else {
      return { ok: false, status: 400, error: '缺少工作区 id 或目录路径 root' };
    }

    const hasSshSession = Boolean(ssh && ssh.getStatus()?.session);
    if (hasSshSession) {
      ssh.disconnect();
    }

    const sameAsCurrent = Boolean(
      !wasRemote &&
        currentActive &&
        targetExisting &&
        currentActive.id === targetExisting.id &&
        store.DATA_DIR === targetExisting.dataDir
    );

    if (sameAsCurrent) {
      const refreshed = workspaces.activateWorkspace(currentActive.id);
      return {
        ok: true,
        switched: false,
        created: false,
        migratedFrom: null,
        workspace: refreshed,
        workspaces: workspaces.listWorkspaces(),
        state: store.get(),
      };
    }

    const runningCount = pty.runningCount();
    if (runningCount > 0 && !stopRunning) {
      return {
        ok: false,
        status: 409,
        requiresConfirm: true,
        runningCount,
        error: `当前工作区有 ${runningCount} 个运行中的终端，切换工作区将停止这些终端`,
      };
    }

    if (runningCount > 0) {
      pty.shutdown();
    }

    handoff?.reset?.();
    flow?.reset?.();
    dispatcher?.reset?.();
    master?.resetAll?.('workspace_switched');
    intake?.reset?.();
    notifications?.clear?.();
    timeline?.reset?.();
    workdocJobs.clear();

    store.flushSave();

    let nextWorkspace;
    let created = false;
    let migratedFrom = null;
    try {
      nextWorkspace = id
        ? workspaces.activateWorkspace(id)
        : workspaces.openOrRegisterWorkspace({
            root,
            name,
            description,
            color,
            createDir: shouldCreate,
            initTemplate,
            activate: true,
          });
      if (nextWorkspace) {
        created = Boolean(nextWorkspace._created);
        migratedFrom = nextWorkspace._migratedFrom || null;
        delete nextWorkspace._created;
        delete nextWorkspace._migratedFrom;
      }
    } catch (error) {
      return { ok: false, status: 400, error: error.message || '打开工作区失败' };
    }

    store.configureWorkspace({
      projectRoot: nextWorkspace.root,
      dataDir: nextWorkspace.dataDir,
      isDemo: false,
    });
    store.init();
    syncLanguageEnv();
    sweepWorkspaceImages();
    workdoc.ensureAll();
    naming.backfill();
    timeline.backfillExisting();

    const activeWorkspace = workspaces.getActiveWorkspace();
    const nextState = store.get();
    broadcast({ type: 'workspace-switched', workspace: activeWorkspace, state: nextState });
    broadcast({ type: 'state', state: nextState });
    broadcast({ type: 'timeline-runs', runs: timeline.listRuns() });
    broadcast({ type: 'cli-notifications', list: notifications.list() });
    broadcast({ type: 'flow-state', flowState: flow.getFlowSnapshot() });
    broadcast({ type: 'handoff-locks', locks: handoff.getLockedState() });
    broadcast({ type: 'master-dispatches', dispatches: dispatcher.listDispatches() });
    broadcast({ type: 'intake-handoffs', handoffs: intake.listHandoffs() });
    if (wasRemote) bounceClientsForModeSwitch();

    log(`已切换工作区：${activeWorkspace?.name || nextWorkspace.name} (${nextWorkspace.root})`);

    return {
      ok: true,
      switched: true,
      created,
      migratedFrom,
      workspace: activeWorkspace,
      workspaces: workspaces.listWorkspaces(),
      state: nextState,
    };
  }

  // ---------------- REST ----------------
  app.get('/api/health', (req, res) => {
    const all = registry.detectAll(store.get().settings, {
      projectRoot: store.get().project.root,
    });
    res.json({
      ok: true,
      app: 'devatlas',
      version: 1,
      pid: process.pid,
      port: boundPort,
      host: HOST,
      url: boundUrl,
      isDesktop,
      remoteMode,
      remote: ssh ? ssh.getStatus() : null,
      prod: PROD,
      lang: store.getLanguage(store.get()),
      root: store.get().project.root,
      workspace: workspaces.getActiveWorkspace(),
      running: pty.runningCount(),
      claude: claude.detect(),
      clis: all.list,
      hasAnyAiCli: all.hasAnyAiCli,
    });
  });

  app.post('/api/focus', (req, res) => {
    try {
      onFocusRequest?.();
    } catch (error) {
      console.error('[focus] callback failed:', error.message);
    }
    res.json({ ok: true, isDesktop, url: boundUrl });
  });

  // ---------------- 多工作区管理与迁移 ----------------
  app.get('/api/workspaces', (req, res) => {
    const list = workspaces.listWorkspaces();
    const activeWorkspace = workspaces.getActiveWorkspace();
    res.json({
      ok: true,
      activeId: activeWorkspace?.id || null,
      activeRoot: activeWorkspace?.root || store.PROJECT_ROOT,
      activeWorkspaceId: activeWorkspace?.id || null,
      activeWorkspace,
      workspaces: list,
      runningCount: pty.runningCount(),
      homeDir: workspaces.getHomeDir(),
    });
  });

  app.post(
    '/api/workspaces/open',
    asyncRoute(async (req, res) => {
      const root = asString(req.body?.root, 1000).trim();
      if (!root) return res.status(400).json({ ok: false, error: '缺少工作区目录路径 root' });
      const result = await openWorkspace({
        root,
        name: asString(req.body?.name, 80).trim(),
        description: asString(req.body?.description, 400),
        color: validColor(req.body?.color) || '',
        createDir: Boolean(req.body?.createDir),
        createIfMissing: Boolean(req.body?.createIfMissing),
        initTemplate: req.body?.initTemplate === 'empty' ? 'empty' : 'starter',
        activate: req.body?.activate !== false,
        stopRunning: Boolean(req.body?.stopRunning),
      });
      if (!result.ok) {
        return res.status(result.status || 400).json(result);
      }
      res.json(result);
    })
  );

  app.post(
    '/api/workspaces/:id/activate',
    asyncRoute(async (req, res) => {
      const result = await openWorkspace({
        id: asString(req.params.id, 120).trim(),
        stopRunning: Boolean(req.body?.stopRunning),
      });
      if (!result.ok) {
        return res.status(result.status || 400).json(result);
      }
      res.json(result);
    })
  );

  app.patch('/api/workspaces/:id', (req, res) => {
    const updated = workspaces.updateWorkspace(asString(req.params.id, 120).trim(), {
      name: req.body?.name !== undefined ? asString(req.body.name, 80) : undefined,
      description:
        req.body?.description !== undefined ? asString(req.body.description, 400) : undefined,
      color: validColor(req.body?.color),
      pinned: req.body?.pinned !== undefined ? Boolean(req.body.pinned) : undefined,
    });
    if (!updated) return res.status(404).json({ ok: false, error: '工作区不存在' });
    res.json({ ok: true, workspace: updated, workspaces: workspaces.listWorkspaces() });
  });

  app.delete('/api/workspaces/:id', (req, res) => {
    const deleteData =
      req.query?.deleteData === '1' ||
      req.query?.deleteData === 'true' ||
      Boolean(req.body?.deleteData);
    const result = workspaces.removeWorkspace(asString(req.params.id, 120).trim(), { deleteData });
    if (!result.ok) {
      return res.status(result.status || 400).json(result);
    }
    res.json({
      ok: true,
      deletedData: result.deletedData,
      activeWorkspaceId: result.activeWorkspaceId,
      workspaces: workspaces.listWorkspaces(),
    });
  });

  app.post(
    '/api/workspaces/migrate',
    asyncRoute(async (req, res) => {
      const targetRoot = asString(req.body?.targetRoot, 1000).trim();
      if (!targetRoot) {
        return res.status(400).json({ ok: false, error: '缺少目标工作区目录 targetRoot' });
      }
      const switchAfter = req.body?.switchAfter !== false;
      const stopRunning = Boolean(req.body?.stopRunning);
      const runningCount = pty.runningCount();
      if (switchAfter && runningCount > 0 && !stopRunning) {
        return res.status(409).json({
          ok: false,
          requiresConfirm: true,
          runningCount,
          error: `当前工作区有 ${runningCount} 个运行中的终端，迁移并切换将停止这些终端`,
        });
      }

      store.flushSave();

      let migrated;
      try {
        migrated = workspaces.migrateWorkspace({
          sourceRoot: asString(req.body?.sourceRoot, 1000).trim() || null,
          targetRoot,
          name: asString(req.body?.name, 80).trim(),
          description: asString(req.body?.description, 400),
          color: validColor(req.body?.color) || '',
          mode: req.body?.mode === 'full' ? 'full' : 'template',
          includeWorkdocs: req.body?.includeWorkdocs !== false,
          createDir: req.body?.createDir !== false,
        });
      } catch (error) {
        return res.status(400).json({ ok: false, error: error.message || '工作区迁移失败' });
      }

      if (switchAfter) {
        const switched = await openWorkspace({
          id: migrated.workspace.id,
          stopRunning: true,
        });
        if (!switched.ok) {
          return res.status(switched.status || 400).json(switched);
        }
        return res.status(201).json({
          ...migrated,
          switched: true,
          workspace: switched.workspace,
          workspaces: switched.workspaces,
          state: switched.state,
        });
      }

      res.status(201).json({
        ...migrated,
        switched: false,
        workspaces: workspaces.listWorkspaces(),
      });
    })
  );

  app.post('/api/workspaces/reveal', (req, res) => {
    const id = asString(req.body?.id, 120).trim();
    let dir = asString(req.body?.root || req.body?.path, 1000).trim();
    if (id) {
      const ws = workspaces.getWorkspace(id);
      if (!ws) return res.status(404).json({ ok: false, error: '工作区不存在' });
      dir = ws.root;
    }
    if (!dir) dir = store.get().project.root;
    try {
      revealFolderInOs(dir);
    } catch (error) {
      return res.status(400).json({ ok: false, error: error.message });
    }
    res.json({ ok: true, dir });
  });

  // ---------------- 本地目录浏览 ----------------
  app.get('/api/fs/list', (req, res) => {
    try {
      const listing = workspaces.listDirectory(asString(req.query?.path, 1000));
      res.json({ ok: true, ...listing });
    } catch (error) {
      res.status(400).json({ ok: false, error: error.message || '读取目录失败' });
    }
  });

  app.post('/api/fs/mkdir', (req, res) => {
    try {
      const created = workspaces.createDirectory(
        asString(req.body?.parent, 1000),
        asString(req.body?.name, 160)
      );
      res.status(201).json(created);
    } catch (error) {
      res.status(400).json({ ok: false, error: error.message || '创建目录失败' });
    }
  });

  app.get('/api/state', (req, res) => {
    res.json(store.get());
  });

  app.get('/api/claude', (req, res) => {
    if (req.query.recheck === '1') {
      clearSystemEnvCache();
      claude.clearCache();
    }
    const info = claude.detect();
    const project = store.get().project;
    const trust = claude.isTrusted(project.root);
    res.json({ ...info, trusted: trust, projectRoot: project.root });
  });

  app.get('/api/clis', (req, res) => {
    const state = store.get();
    const recheck = req.query.recheck === '1';
    if (recheck) {
      clearSystemEnvCache();
      registry.clearAllCaches();
    }
    const result = registry.detectAll(state.settings, {
      recheck,
      projectRoot: state.project.root,
    });
    res.json({
      ...result,
      hasAnyAiCli: result.hasAnyAiCli,
      defaultCli: state.settings?.defaultCli || 'agy',
    });
  });

  // ---------------- 一键安装伴随 AI CLI（CC / AGY / Codex） ----------------
  app.get('/api/clis/install-status', (req, res) => {
    res.json({ ok: true, job: cliInstaller.getStatus() });
  });

  app.post('/api/clis/install', (req, res) => {
    const requested = Array.isArray(req.body?.clis) ? req.body.clis : [];
    let result;
    try {
      result = cliInstaller.startInstall(requested);
    } catch (error) {
      return res.status(400).json({ ok: false, error: error.message || 'No valid CLI selected' });
    }
    if (!result.ok) return res.status(409).json(result);
    res.json(result);
  });

  // ---------------- 多源 Skill 库（本地 + Claude Code / AGY / Codex / DSH 全局） ----------------
  app.get('/api/skills', (req, res) => {
    const state = store.get();
    const root = state.project?.root || '';
    const catalog = skills.listSkills({
      projectRoot: root,
      query: asString(req.query.q, 160),
      force: req.query.refresh === '1',
    });
    res.json({
      ...catalog,
      projectRoot: root,
      pinnedSkills: state.project?.pinnedSkills || [],
    });
  });

  app.post('/api/skills/sync-local', (req, res) => {
    const skillId = asString(req.body?.skillId, 160).trim();
    if (!skillId) return res.status(400).json({ error: '缺少 skillId' });
    const root = store.get().project?.root || '';
    try {
      const synced = skills.syncSkillToProjectLocal(skillId, root);
      const catalog = skills.listSkills({ projectRoot: root, force: true });
      res.json({
        ...synced,
        catalog: {
          ...catalog,
          projectRoot: root,
          pinnedSkills: store.get().project?.pinnedSkills || [],
        },
      });
    } catch (error) {
      res.status(400).json({ error: error.message || '同步本地 Skill 失败' });
    }
  });

  app.patch('/api/project/skills', (req, res) => {
    if (!Array.isArray(req.body?.skills)) {
      return res.status(400).json({ error: 'skills 必须为数组' });
    }
    const pinnedSkills = store.setProjectSkills(req.body.skills);
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true, pinnedSkills });
  });

  app.post(
    '/api/nodes',
    asyncRoute(async (req, res) => {
      const conversations = Array.isArray(req.body?.conversations)
        ? req.body.conversations
            .map((item) => {
              if (item && typeof item === 'object') {
                const title = asString(item.title, 60).trim();
                return title
                  ? {
                      title,
                      cliType: isValidCliType(item.cliType)
                        ? normalizeCliType(item.cliType)
                        : undefined,
                    }
                  : null;
              }
              const title = asString(item, 60).trim();
              return title || null;
            })
            .filter(Boolean)
            .slice(0, 6)
        : [];
      const node = store.addNode({
        title:
          asString(req.body?.title, 80).trim() ||
          (store.getLanguage(store.get()) === 'en' ? 'New Task Group' : '新任务组'),
        subtitle: asString(req.body?.subtitle, 40),
        color: validColor(req.body?.color),
        cwd: asString(req.body?.cwd, 400),
        skills: Array.isArray(req.body?.skills) ? skills.normalizeSkillIds(req.body.skills) : [],
        taskCard: taskCardInput(req.body?.taskCard),
        conversations,
        x: Number(req.body?.x) || 0,
        y: Number(req.body?.y) || 0,
      });
      broadcast({ type: 'state', state: store.get() });
      syncNodeDoc(node);
      res.status(201).json(node);
      setImmediate(() => scheduleWorkdocInit(node.id));
    })
  );

  app.post('/api/nodes/:id/duplicate', (req, res) => {
    const node = store.duplicateNode(req.params.id);
    if (!node) return res.status(404).json({ error: '任务组不存在' });
    broadcast({ type: 'state', state: store.get() });
    syncNodeDoc(node);
    res.status(201).json(node);
    setImmediate(() => scheduleWorkdocInit(node.id));
  });

  app.get('/api/nodes/:id/context', (req, res) => {
    const found = store.findNode(req.params.id);
    if (!found) return res.status(404).json({ error: '任务组不存在' });
    const conv =
      (req.query.convId && found.conversations.find((item) => item.id === req.query.convId)) ||
      found.conversations[0] ||
      {
        title: store.getLanguage(store.get()) === 'en' ? '(New Chat)' : '（新对话）',
        sessionId: '',
      };
    res.json({ context: buildContext(found, conv) });
  });

  app.get('/api/nodes/:id/workdoc', (req, res) => {
    const node = store.findNode(req.params.id);
    if (!node) return res.status(404).json({ error: '任务组不存在' });
    res.json(workdoc.read(node));
  });

  app.put(
    '/api/nodes/:id/workdoc',
    asyncRoute(async (req, res) => {
      const node = store.findNode(req.params.id);
      if (!node) return res.status(404).json({ error: '任务组不存在' });
      const content = asString(req.body?.content, 200000);
      if (!content.trim()) return res.status(400).json({ error: '文档内容不能为空' });
      res.json(await workdoc.replaceContent(node, content));
    })
  );

  app.post(
    '/api/nodes/:id/workdoc/append',
    asyncRoute(async (req, res) => {
      const node = store.findNode(req.params.id);
      if (!node) return res.status(404).json({ error: '任务组不存在' });
      const text = asString(req.body?.text, 4000).trim();
      if (!text) return res.status(400).json({ error: '内容不能为空' });
      res.json(await appendToDoc(node, req.body?.section, text));
    })
  );

  app.post(
    '/api/nodes/:id/workdoc/done',
    asyncRoute(async (req, res) => {
      const node = store.findNode(req.params.id);
      if (!node) return res.status(404).json({ error: '任务组不存在' });
      const text = asString(req.body?.text, 4000).trim();
      if (!text) return res.status(400).json({ error: '内容不能为空' });
      res.json(await workdoc.markDone(node, text));
    })
  );

  app.post('/api/nodes/:id/workdoc/init', (req, res) => {
    const node = store.findNode(req.params.id);
    if (!node) return res.status(404).json({ error: '任务组不存在' });
    scheduleWorkdocInit(node.id, true);
    res.status(202).json({ ok: true, status: 'initializing' });
  });

  app.get('/api/workdoc/global', (req, res) => {
    res.json(workdoc.readGlobal());
  });

  app.put(
    '/api/workdoc/global',
    asyncRoute(async (req, res) => {
      const content = asString(req.body?.content, 200000);
      if (!content.trim()) return res.status(400).json({ error: '文档内容不能为空' });
      res.json(await workdoc.replaceGlobal(content));
    })
  );

  app.post(
    '/api/workdoc/global/append',
    asyncRoute(async (req, res) => {
      const text = asString(req.body?.text, 4000).trim();
      if (!text) return res.status(400).json({ error: '内容不能为空' });
      res.json(await workdoc.appendGlobal(req.body?.section, text));
    })
  );

  app.post(
    '/api/ai/generate',
    asyncRoute(async (req, res) => {
      const prompt = asString(req.body?.prompt, 4000).trim();
      if (!prompt) return res.status(400).json({ error: '请先描述要生成的任务' });
      const nodeId = asString(req.body?.nodeId, 80);
      const found = nodeId ? store.findNode(nodeId) : null;
      if (nodeId && !found) return res.status(404).json({ error: '任务组不存在' });
      const result = await ai.generate({
        kind: req.body?.kind === 'task' ? 'task' : 'group',
        userPrompt: prompt,
        node: found || null,
      });
      res.json(result);
    })
  );

  app.post(
    '/api/naming/backfill',
    asyncRoute(async (req, res) => {
      const limit = Math.max(1, Math.min(20, Number(req.body?.limit) || 10));
      const changed = await naming.autoRenameExisting(limit);
      res.json({ changed });
    })
  );

  app.patch(
    '/api/nodes/:id',
    asyncRoute(async (req, res) => {
      const patch = {};
      for (const key of ['title', 'subtitle', 'cwd']) {
        if (req.body?.[key] !== undefined) patch[key] = asString(req.body[key], 400);
      }
      for (const key of ['x', 'y']) {
        if (req.body?.[key] !== undefined) {
          const value = Number(req.body[key]);
          if (Number.isFinite(value)) patch[key] = Math.round(value);
        }
      }
      const color = validColor(req.body?.color);
      if (color) patch.color = color;
      if (Array.isArray(req.body?.skills)) {
        patch.skills = skills.normalizeSkillIds(req.body.skills);
      }
      if (req.body?.taskCard && typeof req.body.taskCard === 'object') {
        patch.taskCard = {};
        for (const key of ['why', 'discussed', 'steps', 'progress', 'blocker', 'next']) {
          if (req.body.taskCard[key] !== undefined) {
            patch.taskCard[key] = asString(req.body.taskCard[key], 2000);
          }
        }
        if (req.body.taskCard.percent !== undefined) {
          patch.taskCard.percent = Number(req.body.taskCard.percent) || 0;
        }
      }
      const node = store.updateNode(req.params.id, patch);
      if (!node) return res.status(404).json({ error: '任务组不存在' });
      store.saveNow();
      broadcast({ type: 'state', state: store.get() });
      res.json(node);
    })
  );

  app.delete('/api/nodes/:id', (req, res) => {
    const removed = store.deleteNode(req.params.id);
    if (!removed) return res.status(404).json({ error: '任务组不存在' });
    for (const conv of removed.conversations) {
      pty.remove(conv.id);
      notifications.dismissForConv(conv.id);
      flow?.onConvDeleted(conv.id);
      dispatcher?.onConvDeleted(conv.id);
    }
    workdoc.removeGlobalIndex(removed.node.id).catch((error) => console.error('[workdoc] global index remove failed:', error.message));
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true });
  });

  app.post('/api/todos', (req, res) => {
    const text = asString(req.body?.text, 300).replace(/\s+/g, ' ').trim();
    if (!text) return res.status(400).json({ error: '待办内容不能为空' });
    const todo = store.addTodo(text, asString(req.body?.groupId, 80) || undefined);
    if (!todo) return res.status(400).json({ error: '待办分组不存在' });
    broadcast({ type: 'state', state: store.get() });
    res.status(201).json(todo);
  });

  app.post('/api/todo-groups', (req, res) => {
    const title = asString(req.body?.title, 40).replace(/\s+/g, ' ').trim();
    if (!title) return res.status(400).json({ error: '分组名称不能为空' });
    const group = store.addTodoGroup(title);
    if (!group) return res.status(400).json({ error: '分组名称不能为空' });
    broadcast({ type: 'state', state: store.get() });
    res.status(201).json(group);
  });

  app.patch('/api/todo-groups/:id', (req, res) => {
    const group = store.updateTodoGroup(req.params.id, {
      title: req.body?.title !== undefined ? asString(req.body.title, 40) : undefined,
    });
    if (!group) return res.status(404).json({ error: '分组不存在' });
    broadcast({ type: 'state', state: store.get() });
    res.json(group);
  });

  app.delete('/api/todo-groups/:id', (req, res) => {
    const result = store.deleteTodoGroup(req.params.id);
    if (!result) return res.status(404).json({ error: '分组不存在' });
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true, fallback: result.fallback });
  });

  app.post('/api/todos/:id/move', (req, res) => {
    const groupId = asString(req.body?.groupId, 80);
    if (!groupId) return res.status(400).json({ error: '缺少目标分组' });
    const todo = store.moveTodo(
      req.params.id,
      groupId,
      asString(req.body?.beforeId, 80) || null
    );
    if (!todo) return res.status(404).json({ error: '待办或分组不存在' });
    broadcast({ type: 'state', state: store.get() });
    res.json(todo);
  });

  app.patch('/api/todos/order', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((id) => String(id)) : null;
    if (!ids) return res.status(400).json({ error: '缺少排序 ids' });
    const groupId = asString(req.body?.groupId, 80) || undefined;
    const todos = store.reorderTodos(ids, groupId);
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    res.json(todos);
  });

  app.delete('/api/todos/done', (req, res) => {
    const groupId = asString(req.query?.groupId, 80) || undefined;
    const todos = store.clearDoneTodos(groupId);
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    res.json(todos);
  });

  app.patch('/api/todos/:id', (req, res) => {
    const patch = {};
    if (req.body?.text !== undefined) patch.text = asString(req.body.text, 300);
    if (req.body?.done !== undefined) patch.done = Boolean(req.body.done);
    if (req.body?.groupId !== undefined) patch.groupId = asString(req.body.groupId, 80);
    const todo = store.updateTodo(req.params.id, patch);
    if (!todo) return res.status(404).json({ error: '待办不存在' });
    broadcast({ type: 'state', state: store.get() });
    res.json(todo);
  });

  app.delete('/api/todos/:id', (req, res) => {
    const todo = store.deleteTodo(req.params.id);
    if (!todo) return res.status(404).json({ error: '待办不存在' });
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true });
  });

  app.post('/api/conversations', (req, res) => {
    const nodeId = asString(req.body?.nodeId, 80);
    const title = asString(req.body?.title, 80).trim();
    const parentConvId = asString(req.body?.parentConvId, 80).trim() || null;
    const windowMode = req.body?.windowMode === 'multi' ? 'multi' : 'single';
    const requestedCli = req.body?.cliType;
    const cliType = isValidCliType(requestedCli)
      ? normalizeCliType(requestedCli)
      : normalizeCliType(store.get().settings?.defaultCli || 'agy');
    const conv = store.addConversation(nodeId, title || undefined, {
      parentConvId,
      windowMode,
      cliType,
    });
    if (!conv) return res.status(404).json({ error: '任务组不存在' });
    broadcast({ type: 'state', state: store.get() });
    res.status(201).json(conv);
  });

  app.get('/api/conversations/:id/first-message', (req, res) => {
    const found = store.findConversation(req.params.id);
    if (!found) return res.status(404).json({ error: '对话不存在' });
    const refresh = req.query.refresh === '1';
    if (!refresh && found.conv.firstMessage) {
      return res.json({
        text: found.conv.firstMessage,
        source: found.conv.firstMessageSource || 'transcript',
        at: found.conv.firstMessageAt || null,
        cached: true,
      });
    }
    const provider = registry.get(found.conv.cliType);
    if (!found.conv.sessionId) pty.tryBindSession(found.conv.id);
    const cwd = pty.resolveCwd(found.node);
    const first = provider.firstUserMessage(cwd, found.conv.sessionId);
    const fallback = found.conv.firstPrompt || '';
    const text = first.found ? first.text : fallback;
    const source = first.found ? 'transcript' : fallback ? 'prompt' : 'none';
    if (text) {
      store.updateConversation(found.conv.id, {
        firstMessage: text,
        firstMessageSource: source,
        firstMessageAt: first.at || null,
      });
      store.saveNow();
    }
    res.json({
      text,
      source,
      at: first.at || null,
      cached: false,
    });
  });

  app.patch('/api/conversations/:id', (req, res) => {
    const patch = {};
    if (req.body?.title !== undefined) {
      patch.title =
        asString(req.body.title, 80).trim() ||
        (store.getLanguage(store.get()) === 'en' ? 'Untitled Chat' : '未命名对话');
      patch.titleSource = 'manual';
    }
    if (req.body?.windowMode !== undefined) {
      patch.windowMode = req.body.windowMode === 'multi' ? 'multi' : 'single';
    }
    if (req.body?.cliType !== undefined) {
      if (!isValidCliType(req.body.cliType)) {
        return res.status(400).json({ error: '不支持的 CLI 类型' });
      }
      const found = store.findConversation(req.params.id);
      if (!found) return res.status(404).json({ error: '对话不存在' });
      const nextCli = normalizeCliType(req.body.cliType);
      // 已启动的对话不允许切换 CLI（会话 id / 记录文件均与新 CLI 不兼容）。
      if (found.conv.startedBefore && normalizeCliType(found.conv.cliType) !== nextCli) {
        return res.status(409).json({ error: '对话已启动，不能切换 CLI 类型' });
      }
      patch.cliType = nextCli;
    }
    const conv = store.updateConversation(req.params.id, patch);
    if (!conv) return res.status(404).json({ error: '对话不存在' });
    broadcast({ type: 'state', state: store.get() });
    res.json(conv);
  });

  app.delete('/api/conversations/:id', (req, res) => {
    const removed = store.deleteConversation(req.params.id);
    if (!removed) return res.status(404).json({ error: '对话不存在' });
    const removedIds =
      Array.isArray(removed.removedIds) && removed.removedIds.length
        ? removed.removedIds
        : [req.params.id];
    for (const convId of removedIds) {
      pty.remove(convId);
      notifications.dismissForConv(convId);
      flow?.onConvDeleted(convId);
      dispatcher?.onConvDeleted(convId);
    }
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true, removedIds });
  });

  // ---------------- 图片上传 / 预览 ----------------

  app.get('/api/conversations/:id/images', (req, res) => {
    const found = store.findConversation(req.params.id);
    if (!found) return res.status(404).json({ error: '对话不存在' });
    const provider = registry.get(found.conv.cliType);
    if (!provider.supportsImages()) {
      return res.status(400).json({ error: 'Bash 终端不支持图片上传' });
    }
    const convId = found.conv.id;
    const list = images
      .listImages(convId)
      .map((item) => imagePayload(convId, found.node, provider, item));
    res.json({ ok: true, images: list });
  });

  // 路由级 raw 解析：只影响本接口，保持全局 express.json({ limit: '512kb' }) 不变。
  app.post(
    '/api/conversations/:id/images',
    express.raw({ type: () => true, limit: '20mb' }),
    (req, res) => {
      const found = store.findConversation(req.params.id);
      if (!found) return res.status(404).json({ error: '对话不存在' });
      const provider = registry.get(found.conv.cliType);
      if (!provider.supportsImages()) {
        return res.status(400).json({ error: 'Bash 终端不支持图片上传' });
      }
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        return res.status(400).json({ error: '图片内容为空' });
      }
      if (body.length > images.MAX_IMAGE_BYTES) {
        return res.status(413).json({ error: '图片超过 20MB 大小限制' });
      }
      const originalName = decodeImageName(req.get('x-image-name'));
      let saved;
      try {
        saved = images.saveImage(found.conv.id, body, { originalName });
      } catch (error) {
        const tooLarge = /20MB/.test(String(error.message || ''));
        return res
          .status(tooLarge ? 413 : 400)
          .json({ error: error.message || '图片保存失败' });
      }
      res.status(201).json({
        ok: true,
        image: imagePayload(found.conv.id, found.node, provider, saved),
      });
    }
  );

  app.get('/api/conversations/:id/images/:imageId', (req, res) => {
    const found = store.findConversation(req.params.id);
    if (!found) return res.status(404).json({ error: '对话不存在' });
    const provider = registry.get(found.conv.cliType);
    if (!provider.supportsImages()) {
      return res.status(400).json({ error: 'Bash 终端不支持图片上传' });
    }
    const file = images.getImageFile(found.conv.id, req.params.imageId);
    if (!file) return res.status(404).json({ error: '图片不存在' });
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(file.filePath);
  });

  app.delete('/api/conversations/:id/images/:imageId', (req, res) => {
    const found = store.findConversation(req.params.id);
    if (!found) return res.status(404).json({ error: '对话不存在' });
    const provider = registry.get(found.conv.cliType);
    if (!provider.supportsImages()) {
      return res.status(400).json({ error: 'Bash 终端不支持图片上传' });
    }
    const removed = images.deleteImage(found.conv.id, req.params.imageId);
    if (!removed) return res.status(404).json({ error: '图片不存在' });
    res.json({ ok: true, id: req.params.imageId });
  });

  app.delete('/api/conversations/:id/images', (req, res) => {
    const found = store.findConversation(req.params.id);
    if (!found) return res.status(404).json({ error: '对话不存在' });
    const provider = registry.get(found.conv.cliType);
    if (!provider.supportsImages()) {
      return res.status(400).json({ error: 'Bash 终端不支持图片上传' });
    }
    images.cleanupConversation(found.conv.id);
    res.json({ ok: true });
  });

  app.post(
    '/api/conversations/:id/start',
    asyncRoute(async (req, res) => {
      const result = pty.start(req.params.id, {
        cols: req.body?.cols,
        rows: req.body?.rows,
      });
      res.json(result);
    })
  );

  app.post(
    '/api/conversations/:id/restart',
    asyncRoute(async (req, res) => {
      const result = await pty.restart(req.params.id, {
        cols: req.body?.cols,
        rows: req.body?.rows,
      });
      res.json(result);
    })
  );

  app.post(
    '/api/conversations/:id/summarize',
    asyncRoute(async (req, res) => {
      const result = await summary.run(req.params.id, { broadcast });
      res.json(result);
    })
  );

  app.post('/api/conversations/:id/extract-context', (req, res) => {
    const found = store.findConversation(req.params.id);
    if (!found) return res.status(404).json({ error: '对话不存在' });
    const direction = req.body?.direction === 'return' ? 'return' : 'forward';
    const token =
      asString(req.body?.token, 120).trim() ||
      `DevAtlas-Ctx:E-${crypto.randomBytes(4).toString('hex')}`;
    const provider = registry.get(found.conv.cliType);
    if (!found.conv.sessionId) pty.tryBindSession(found.conv.id);
    let transcriptFile = null;
    try {
      transcriptFile = provider.sessionFile(pty.resolveCwd(found.node), found.conv.sessionId);
    } catch {
      transcriptFile = null;
    }
    const customPrompt = asString(req.body?.prompt, 4000);
    // 没有真实记录且用户没写补充要求时，直接拒绝，避免粘贴一个空的 session 链接。
    if (!hasTranscript(transcriptFile) && !customPrompt.trim()) {
      return res.status(400).json({
        ok: false,
        empty: true,
        error: '该对话尚无对话记录，无法提取上下文',
      });
    }
    const text = buildExtractPrompt({
      sourceNode: found.node,
      sourceConv: found.conv,
      transcriptFile,
      customPrompt,
      token,
      direction,
    });
    res.json({
      ok: true,
      token,
      sessionId: found.conv.sessionId,
      transcriptFile,
      text,
    });
  });

  app.post('/api/conversations/:id/stop', (req, res) => {
    const stopped = pty.stop(req.params.id);
    if (!stopped) return res.status(409).json({ error: '该对话当前没有运行中的终端' });
    const found = store.findConversation(req.params.id);
    // Bash 终端停止时不做 AI 总结，避免无意义的 LLM 请求与错误提示。
    if (found && found.conv.cliType === 'shell') {
      return res.json({ ok: true, summarizing: false });
    }
    const summarizing = summary.schedule(req.params.id, { broadcast });
    res.json({ ok: true, summarizing });
  });

  app.post(
    '/api/conversations/:id/reset',
    asyncRoute(async (req, res) => {
      const sessionId = await pty.resetSession(req.params.id);
      res.json({ ok: true, sessionId });
    })
  );

  app.post('/api/conversations/:id/input', (req, res) => {
    const data = typeof req.body?.data === 'string' ? req.body.data : '';
    if (!data) return res.status(400).json({ error: '输入为空' });
    if (data.length > 128 * 1024) return res.status(413).json({ error: '单次输入过大' });
    const ok = pty.input(req.params.id, data);
    if (!ok) return res.status(409).json({ error: '终端未运行' });
    res.json({ ok: true });
  });

  app.post('/api/conversations/:id/resize', (req, res) => {
    const ok = pty.resize(req.params.id, req.body?.cols, req.body?.rows);
    res.json({ ok });
  });

  app.post('/api/edges', (req, res) => {
    const source = asString(req.body?.source, 80);
    const target = asString(req.body?.target, 80);
    if (!source || !target) return res.status(400).json({ error: '缺少节点 id' });
    const edges = store.setEdges([...store.get().edges, { source, target }]);
    const created = edges.find((edge) => edge.source === source && edge.target === target);
    broadcast({ type: 'state', state: store.get() });
    res.status(201).json(created || { source, target });
  });

  app.patch('/api/edges/:id', (req, res) => {
    const source = asString(req.body?.source, 80);
    const target = asString(req.body?.target, 80);
    if (!source || !target) return res.status(400).json({ error: '缺少节点 id' });
    if (source === target) return res.status(400).json({ error: '不能连接到自身' });
    const nodeIds = new Set(store.get().nodes.map((node) => node.id));
    if (!nodeIds.has(source) || !nodeIds.has(target)) {
      return res.status(404).json({ error: '节点不存在' });
    }
    const current = store.get().edges.find((edge) => edge.id === req.params.id);
    if (!current) return res.status(404).json({ error: '连线不存在' });
    const duplicate = store
      .get()
      .edges.some((edge) => edge.id !== req.params.id && edge.source === source && edge.target === target);
    if (duplicate) return res.status(409).json({ error: '这两个任务组之间已经有连线了' });
    const edges = store.setEdges(
      store.get().edges.map((edge) => (edge.id === req.params.id ? { ...edge, source, target } : edge))
    );
    broadcast({ type: 'state', state: store.get() });
    res.json(edges.find((edge) => edge.id === req.params.id) || { id: req.params.id, source, target });
  });

  app.delete('/api/edges/:id', (req, res) => {
    store.setEdges(store.get().edges.filter((edge) => edge.id !== req.params.id));
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true });
  });

  // ---------------- 对话连线 / 多对话画布 ----------------
  app.get('/api/conv-links', (req, res) => {
    res.json({ links: store.listConvLinks() });
  });

  function isShellConvId(convId) {
    const found = store.findConversation(convId);
    return Boolean(
      found && String(found.conv.cliType || '').trim().toLowerCase() === 'shell'
    );
  }

  function rejectFlowLink(sourceConvId, targetConvId, excludeLinkId = null) {
    if (isShellConvId(sourceConvId) || isShellConvId(targetConvId)) {
      return { status: 400, error: 'Bash 终端不能参与 A2A 流控' };
    }
    const cycle = flow.wouldCreateCycle(sourceConvId, targetConvId, excludeLinkId);
    if (cycle.cycle) {
      return {
        status: 409,
        error: '检测到流控环路（A → … → A），已拦截以防死循环与无限递归',
      };
    }
    return null;
  }

  app.post('/api/conv-links', (req, res) => {
    const sourceConvId = asString(req.body?.sourceConvId, 80);
    const targetConvId = asString(req.body?.targetConvId, 80);
    if (!sourceConvId || !targetConvId) {
      return res.status(400).json({ error: '缺少对话 id' });
    }
    if (sourceConvId === targetConvId) {
      return res.status(400).json({ error: '不能连接同一个对话' });
    }
    if (!store.findConversation(sourceConvId) || !store.findConversation(targetConvId)) {
      return res.status(404).json({ error: '对话不存在' });
    }
    const kind = req.body?.kind === 'flow' ? 'flow' : 'context';
    if (kind === 'flow') {
      const rejected = rejectFlowLink(sourceConvId, targetConvId);
      if (rejected) return res.status(rejected.status).json({ error: rejected.error });
    }
    const requested = req.body?.direction;
    const workspaceId = asString(req.body?.workspaceId, 80).trim() || null;
    const link = store.addConvLink({
      sourceConvId,
      targetConvId,
      prompt: asString(req.body?.prompt, 4000),
      direction: ['forward', 'return'].includes(requested) ? requested : undefined,
      workspaceId,
      kind,
    });
    if (!link) return res.status(400).json({ error: '无法创建连线' });
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    if ((link.kind || 'context') === 'flow') {
      broadcast({ type: 'flow-state', flowState: flow.getFlowSnapshot() });
    }
    res.status(201).json(link);
  });

  app.patch('/api/conv-links/:id', (req, res) => {
    const link = store.findConvLink(req.params.id);
    if (!link) return res.status(404).json({ error: '连线不存在' });
    const currentKind = link.kind || 'context';
    // 流控连线一旦激活（armed）或进入队列/传输/完成，内容与类型均不可再改。
    if (currentKind === 'flow' && link.flowState !== 'idle') {
      return res
        .status(409)
        .json({ error: '流控连线已激活或已完成，不可修改；请先停用或新建一条连线' });
    }
    const requestedKind =
      req.body?.kind !== undefined
        ? req.body.kind === 'flow'
          ? 'flow'
          : 'context'
        : currentKind;
    if (requestedKind === 'flow' && currentKind !== 'flow') {
      const rejected = rejectFlowLink(link.sourceConvId, link.targetConvId, link.id);
      if (rejected) return res.status(rejected.status).json({ error: rejected.error });
    }
    if (
      currentKind === 'context' &&
      (link.status === 'locked' || link.status === 'delivering')
    ) {
      return res.status(409).json({ error: '连线已固化或正在同步，不可修改' });
    }
    const patch = {};
    if (req.body?.kind !== undefined) patch.kind = requestedKind;
    if (req.body?.prompt !== undefined) patch.prompt = asString(req.body.prompt, 4000);
    const updated = store.updateConvLink(req.params.id, patch);
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    if ((updated?.kind || 'context') === 'flow' || currentKind === 'flow') {
      broadcast({ type: 'flow-state', flowState: flow.getFlowSnapshot() });
    }
    res.json(updated);
  });

  app.delete('/api/conv-links/:id', (req, res) => {
    const link = store.findConvLink(req.params.id);
    if (!link) return res.status(404).json({ error: '连线不存在' });
    if ((link.kind || 'context') === 'flow') {
      if (link.flowState === 'queued' || link.flowState === 'transmitting') {
        return res.status(409).json({ error: '流控连线正在队列或传输中，不可删除' });
      }
      if (link.flowState === 'armed') {
        return res.status(409).json({ error: '流控连线已激活，请先停用后再删除' });
      }
    } else if (link.status === 'locked' || link.status === 'delivering') {
      return res.status(409).json({ error: '连线已固化或正在同步，不可删除' });
    }
    store.deleteConvLink(req.params.id);
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    if ((link.kind || 'context') === 'flow') {
      broadcast({ type: 'flow-state', flowState: flow.getFlowSnapshot() });
    }
    res.json({ ok: true });
  });

  // ---------------- A2A 流控引擎 ----------------
  app.get('/api/flow/state', (req, res) => {
    res.json({ ok: true, flowState: flow.getFlowSnapshot() });
  });

  app.get('/api/flow/guard/:convId', (req, res) => {
    const convId = asString(req.params.convId, 80);
    if (!store.findConversation(convId)) {
      return res.status(404).json({ error: '对话不存在' });
    }
    res.json({ guard: flow.getGuard(convId) });
  });

  app.post('/api/flow/links/:id/activate', (req, res) => {
    const result = flow.activateLink(req.params.id);
    if (!result.ok) {
      return res.status(result.status || 409).json({ error: result.error });
    }
    res.json(result);
  });

  app.post('/api/flow/links/:id/deactivate', (req, res) => {
    const result = flow.deactivateLink(req.params.id);
    if (!result.ok) {
      return res.status(result.status || 409).json({ error: result.error });
    }
    res.json(result);
  });

  app.post('/api/flow/targets/:convId/resume', (req, res) => {
    const convId = asString(req.params.convId, 80);
    if (!store.findConversation(convId)) {
      return res.status(404).json({ error: '对话不存在' });
    }
    const result = flow.resumeTarget(convId);
    if (!result.ok) {
      return res.status(result.status || 400).json({ error: result.error });
    }
    res.json(result);
  });

  app.post('/api/flow/conv/:convId/complete', (req, res) => {
    const convId = asString(req.params.convId, 80);
    if (!store.findConversation(convId)) {
      return res.status(404).json({ error: '对话不存在' });
    }
    const result = flow.onConvTurnComplete(convId, req.body || {});
    res.json({ ok: true, ...result, flowState: flow.getFlowSnapshot() });
  });

  // ---------------- 全局主 Chat（Global Master Chat / SuperAgent Router） ----------------
  app.get('/api/master', (req, res) => {
    res.json({
      ok: true,
      masterChat: store.getMasterChat(),
      approvals: master.listApprovals(),
      dispatches: dispatcher.listDispatches(),
      queue: dispatcher.listQueue({ state: 'all' }),
    });
  });

  app.patch('/api/master', (req, res) => {
    const patch = {};
    if (req.body?.cliType !== undefined) {
      if (!isValidCliType(req.body.cliType)) {
        return res.status(400).json({ ok: false, error: '不支持的 CLI 类型' });
      }
      patch.cliType = normalizeCliType(req.body.cliType);
    }
    if (req.body?.requireApproval !== undefined) {
      patch.requireApproval = req.body.requireApproval !== false;
    }
    if (req.body?.autoDispatch !== undefined) {
      patch.autoDispatch = req.body.autoDispatch !== false;
    }
    if (req.body?.autoReport !== undefined) {
      patch.autoReport = req.body.autoReport !== false;
    }
    if (req.body?.interruptOnReport !== undefined) {
      patch.interruptOnReport = req.body.interruptOnReport !== false;
    }
    if (req.body?.title !== undefined) {
      const title = asString(req.body.title, 80).trim();
      if (title) patch.title = title;
    }
    const masterChat = store.updateMasterChat(patch);
    if (!masterChat) {
      return res.status(500).json({ ok: false, error: '主 Chat 更新失败' });
    }
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true, masterChat });
  });

  app.get('/api/master/overview', (req, res) => {
    res.json({ ok: true, overview: master.getOverview() });
  });

  // SuperAgent 分控派发查询与管理（Spill-to-Storage / Chain of Recall）
  app.get('/api/master/dispatches', (req, res) => {
    const status = asString(req.query?.status, 32).trim() || 'all';
    const summary = dispatcher.getSummary({ status });
    res.json({ ok: true, ...summary });
  });

  app.post('/api/master/dispatches/clear', (req, res) => {
    const dispatches = dispatcher.clearFinished();
    res.json({ ok: true, dispatches });
  });

  app.get('/api/master/dispatches/:id', (req, res) => {
    const detail = dispatcher.getDispatchDetail(req.params.id);
    if (!detail) return res.status(404).json({ ok: false, error: '派发任务不存在' });
    res.json({ ok: true, dispatch: detail });
  });

  app.post('/api/master/dispatches/:id/cancel', (req, res) => {
    const result = dispatcher.cancelDispatch(req.params.id, asString(req.body?.reason, 300));
    if (!result.ok) return res.status(result.status || 409).json(result);
    intake?.onDispatchSettled();
    res.json(result);
  });

  app.post('/api/master/dispatches/:id/retry', (req, res) => {
    const result = dispatcher.retryDispatch(req.params.id);
    if (!result.ok) return res.status(result.status || 409).json(result);
    res.json(result);
  });

  app.get('/api/master/workers/:convId/output', (req, res) => {
    const output = dispatcher.getWorkerOutput(req.params.convId);
    if (!output) return res.status(404).json({ ok: false, error: '分控对话不存在' });
    res.json({ ok: true, worker: output });
  });

  // SuperAgent 主控持久化回报队列（Control-Plane Hook 传参 + Data-Plane Selective Pull）
  app.post('/api/master/queue/hook-poll', (req, res) => {
    const result = dispatcher.pollQueueForHook({
      event: asString(req.body?.event, 40).trim() || 'PostToolUse',
      command: asString(req.body?.command, 800),
      stopHookActive: Boolean(req.body?.stopHookActive),
    });
    res.json(result);
  });

  app.get('/api/master/queue', (req, res) => {
    const state = asString(req.query?.state, 32).trim() || 'unconsumed';
    res.json({ ok: true, ...dispatcher.listQueue({ state }) });
  });

  app.post('/api/master/queue/notify', async (req, res) => {
    const forceInterrupt = req.body?.forceInterrupt !== false;
    const result = await dispatcher.notifyMasterQueueNow({ forceInterrupt });
    res.json(result);
  });

  app.post('/api/master/queue/take-all', (req, res) => {
    res.json(dispatcher.takeAllQueueItems());
  });

  app.post('/api/master/queue/clear', (req, res) => {
    const items = dispatcher.clearResolvedQueue();
    res.json({ ok: true, items, ...dispatcher.listQueue({ state: 'all' }) });
  });

  app.get('/api/master/queue/:ref', (req, res) => {
    const found = dispatcher.peekQueueItem(req.params.ref);
    if (!found) return res.status(404).json({ ok: false, error: '回报队列项不存在' });
    res.json({ ok: true, ...found });
  });

  app.post('/api/master/queue/:ref/take', (req, res) => {
    const result = dispatcher.takeQueueItem(req.params.ref);
    if (!result) return res.status(404).json({ ok: false, error: '回报队列项不存在' });
    res.json(result);
  });

  app.post('/api/master/queue/:ref/dismiss', (req, res) => {
    const result = dispatcher.dismissQueueItem(req.params.ref, asString(req.body?.reason, 240));
    if (!result) return res.status(404).json({ ok: false, error: '回报队列项不存在' });
    res.json(result);
  });

  app.post('/api/master/actions', async (req, res) => {
    try {
      const result = await master.submitAction(req.body || {});
      if (result && result.timedOut) return res.status(408).json(result);
      if (result && result.rejected) return res.status(403).json(result);
      if (result && result.ok === false && !result.pending) {
        return res.status(500).json(result);
      }
      res.json(result);
    } catch (error) {
      res
        .status(error && error.status ? error.status : 500)
        .json({ ok: false, error: error.message || String(error) });
    }
  });

  app.get('/api/master/approvals', (req, res) => {
    res.json({ ok: true, approvals: master.listApprovals() });
  });

  app.post('/api/master/approvals/clear', (req, res) => {
    master.clearResolved();
    res.json({ ok: true, approvals: master.listApprovals() });
  });

  app.post('/api/master/approvals/:id/approve', async (req, res) => {
    const result = await master.approve(req.params.id);
    if (!result.ok && result.status) return res.status(result.status).json(result);
    if (!result.ok) return res.status(500).json(result);
    res.json(result);
  });

  app.post('/api/master/approvals/:id/reject', (req, res) => {
    const result = master.reject(req.params.id, req.body?.reason);
    if (!result.ok && result.status) return res.status(result.status).json(result);
    res.json(result);
  });

  // ---------------- Tier-1 入口需求澄清 Agent（Grill-Me Intake -> Master） ----------------
  app.get('/api/intake/chats', (req, res) => {
    res.json({
      ok: true,
      intakeChats: store.listIntakeChats(),
      handoffs: intake.listHandoffs(),
      masterStatus: intake.getMasterStatus(),
    });
  });

  app.post('/api/intake/chats', (req, res) => {
    const body = req.body || {};
    let cliType;
    if (body.cliType !== undefined) {
      if (!isValidCliType(body.cliType)) {
        return res.status(400).json({ ok: false, error: '不支持的 CLI 类型' });
      }
      cliType = normalizeCliType(body.cliType);
    }
    const deliveryMode = store.INTAKE_DELIVERY_MODES.includes(body.deliveryMode)
      ? body.deliveryMode
      : 'wait_master';
    const title = asString(body.title, 80).trim();
    const created = store.addIntakeChat({
      title,
      titleSource: title ? 'user' : 'pending',
      cliType,
      deliveryMode,
    });
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    res.status(201).json({ ok: true, intake: created });
  });

  app.patch('/api/intake/chats/:id', (req, res) => {
    const id = asString(req.params.id, 80).trim();
    const existing = store.findIntakeChat(id);
    if (!existing) return res.status(404).json({ ok: false, error: '入口 Agent 不存在' });
    const body = req.body || {};
    const patch = {};
    if (body.title !== undefined) {
      const title = asString(body.title, 80).trim();
      if (title) {
        patch.title = title;
        patch.titleSource = 'user';
      }
    }
    if (body.cliType !== undefined) {
      if (!isValidCliType(body.cliType)) {
        return res.status(400).json({ ok: false, error: '不支持的 CLI 类型' });
      }
      patch.cliType = normalizeCliType(body.cliType);
    }
    if (body.deliveryMode !== undefined) {
      if (!store.INTAKE_DELIVERY_MODES.includes(body.deliveryMode)) {
        return res.status(400).json({ ok: false, error: '不支持的递交模式' });
      }
      patch.deliveryMode = body.deliveryMode;
    }
    if (body.stage !== undefined && store.INTAKE_STAGES.includes(body.stage)) {
      patch.stage = body.stage;
    }
    const updated = store.updateIntakeChat(id, patch);
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true, intake: updated });
  });

  app.delete('/api/intake/chats/:id', (req, res) => {
    const id = asString(req.params.id, 80).trim();
    const existing = store.findIntakeChat(id);
    if (!existing) return res.status(404).json({ ok: false, error: '入口 Agent 不存在' });
    try {
      pty.remove(id);
    } catch {}
    try {
      notifications.dismissForConv(id);
    } catch {}
    store.deleteIntakeChat(id);
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true, id });
  });

  app.get('/api/intake/master-status', (req, res) => {
    res.json({ ok: true, ...intake.getMasterStatus() });
  });

  app.get('/api/intake/overview', (req, res) => {
    res.json({ ok: true, overview: master.getOverview() });
  });

  app.get('/api/intake/handoffs', (req, res) => {
    const intakeId = asString(req.query?.intakeId, 80).trim();
    let handoffs = intake.listHandoffs();
    if (intakeId) {
      handoffs = handoffs.filter((item) => item && item.intakeId === intakeId);
    }
    res.json({
      ok: true,
      handoffs,
      masterStatus: intake.getMasterStatus(),
    });
  });

  app.post('/api/intake/handoffs', (req, res) => {
    try {
      const result = intake.submitHandoff(req.body || {});
      res.status(201).json(result);
    } catch (error) {
      res
        .status(error && error.status ? error.status : 500)
        .json({ ok: false, error: error.message || String(error) });
    }
  });

  app.post('/api/intake/handoffs/clear', (req, res) => {
    const handoffs = intake.clearFinished();
    res.json({ ok: true, handoffs });
  });

  app.post(
    '/api/intake/handoffs/:id/deliver',
    asyncRoute(async (req, res) => {
      const result = await intake.deliverNow(req.params.id, {
        forceInterrupt: Boolean(req.body?.forceInterrupt),
      });
      if (!result.ok) return res.status(result.status || 409).json(result);
      res.json(result);
    })
  );

  app.post('/api/intake/handoffs/:id/cancel', (req, res) => {
    const result = intake.cancelHandoff(req.params.id, asString(req.body?.reason, 300));
    if (!result.ok) return res.status(result.status || 409).json(result);
    res.json(result);
  });

  // ---------------- Agent 运行时间线（Gantt Roadmap） ----------------
  app.get('/api/timeline', (req, res) => {
    res.json({ ok: true, runs: timeline.listRuns() });
  });

  app.post('/api/timeline/runs', (req, res) => {
    const convId = asString(req.body?.convId, 80).trim();
    const found = convId ? store.findConversation(convId) : null;
    if (!found) return res.status(400).json({ error: '缺少 convId 或对话不存在' });
    const now = new Date().toISOString();
    const status = ['running', 'done', 'stopped', 'exited'].includes(req.body?.status)
      ? req.body.status
      : 'done';
    const trigger = ['user', 'a2a', 'master', 'session'].includes(req.body?.trigger)
      ? req.body.trigger
      : 'user';
    const prompt = asString(req.body?.prompt, 2000);
    const result = asString(req.body?.result, 6000);
    const run = store.addTimelineRun({
      convId,
      nodeId: found.node.id,
      cliType: found.conv.cliType,
      startedAt: asString(req.body?.startedAt, 40) || now,
      endedAt: status === 'running' ? null : asString(req.body?.endedAt, 40) || now,
      status,
      trigger,
      prompt,
      summary:
        asString(req.body?.summary, 160) ||
        makeTimelineSnippet(prompt || result, 72) ||
        found.conv.title ||
        '',
      result,
      a2aSourceTitle: asString(req.body?.a2aSourceTitle, 160) || null,
    });
    if (!run) return res.status(400).json({ error: '无法创建运行记录' });
    store.saveNow?.();
    broadcast({ type: 'timeline-run', run });
    broadcast({ type: 'state', state: store.get() });
    res.status(201).json({ ok: true, run });
  });

  // ---------------- 交接投递 / 锁定状态 ----------------
  app.get('/api/handoff/locks', (req, res) => {
    res.json({ locks: handoff.getLockedState() });
  });

  app.post(
    '/api/conv-links/deliver/:targetConvId',
    asyncRoute(async (req, res) => {
      const targetConvId = asString(req.params.targetConvId, 80);
      if (!store.findConversation(targetConvId)) {
        return res.status(404).json({ error: '对话不存在' });
      }
      const result = await handoff.deliverPendingLinks(targetConvId, { afterStart: false });
      if (!result.ok) {
        return res.status(409).json({ error: result.error || '目标终端未运行，无法投递', ...result });
      }
      res.json(result);
    })
  );

  app.post('/api/conv-links/verify', (req, res) => {
    res.json(handoff.verifyAllLockedLinks({ force: true }));
  });

  app.patch('/api/multi-canvas', (req, res) => {
    const nodes =
      req.body?.nodes && typeof req.body.nodes === 'object' && !Array.isArray(req.body.nodes)
        ? req.body.nodes
        : {};
    const workspaceId = asString(req.body?.workspaceId, 80).trim() || 'default';
    store.patchMultiCanvas(nodes, workspaceId);
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true, workspaceId, multiCanvas: store.getMultiCanvas(workspaceId) });
  });

  app.patch('/api/viewport', (req, res) => {
    store.setViewport(req.body);
    store.saveNow();
    res.json({ ok: true });
  });

  app.patch('/api/settings', (req, res) => {
    store.setSettings(req.body || {});
    syncLanguageEnv();
    broadcast({ type: 'state', state: store.get() });
    res.json({
      ...store.get().settings,
      lang: store.getLanguage(store.get()),
    });
  });

  app.post('/api/open-folder', (req, res) => {
    const found = req.body?.convId ? store.findConversation(req.body.convId) : null;
    const dir = found ? pty.resolveCwd(found.node) : store.get().project.root;
    let stat = null;
    try {
      stat = fs.statSync(dir);
    } catch {}
    if (!stat || !stat.isDirectory()) return res.status(400).json({ error: `目录不存在：${dir}` });
    try {
      const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
      spawn(cmd, [dir], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
    res.json({ ok: true, dir });
  });

  // 终端 Ctrl+Click 打开链接或本地文件（系统默认方式打开 PDF / HTML / 图片 / 代码 / 网页）
  // SSH 远端模式下：http(s):// 链接在本地默认浏览器打开（回环端口自动建立 SSH 转发），
  // 远端文件路径交由远端解析后在 DevAtlas 内置预览器中打开。
  app.post(
    '/api/open-link',
    asyncRoute(async (req, res) => {
      const rawTarget = asString(req.body?.target, 4000).trim();
      if (!rawTarget) return res.status(400).json({ ok: false, error: '缺少链接或路径' });
      const convId = asString(req.body?.convId, 80).trim();
      const openExternalFn = async (urlStr) => {
        if (onOpenExternal) await onOpenExternal(urlStr);
        else openWithOsDefault(urlStr, { isUrl: true });
      };

      const proxyTarget = !remoteMode && ssh ? ssh.getActiveProxyTarget() : null;
      if (proxyTarget) {
        const cleaned = rawTarget
          .replace(/^['"`<（(]+/, '')
          .replace(/['"`>）),;，。；]+$/, '')
          .trim();
        if (/^https?:\/\//i.test(cleaned)) {
          try {
            const result = await ssh.resolveAndOpenRemoteUrl(cleaned, {
              openExternal: openExternalFn,
            });
            return res.json(result);
          } catch (error) {
            return res.status(500).json({ ok: false, error: error?.message || String(error) });
          }
        }
        // Non-URL file path while connected to SSH remote -> forward to remote server so it
        // resolves remote relative paths and returns `{ openInPreview: true, relPath }`.
        try {
          const remoteRes = await new Promise((resolve, reject) => {
            const payload = Buffer.from(JSON.stringify({ target: rawTarget, convId }), 'utf8');
            const rReq = http.request(
              {
                host: proxyTarget.host,
                port: proxyTarget.port,
                path: '/api/open-link',
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  'content-length': payload.length,
                  ...(proxyTarget.token ? { 'x-devatlas-token': proxyTarget.token } : {}),
                },
              },
              (rRes) => {
                const chunks = [];
                rRes.on('data', (c) => chunks.push(c));
                rRes.on('end', () => {
                  let json = null;
                  try {
                    json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                  } catch {}
                  resolve({ status: rRes.statusCode || 500, json });
                });
              }
            );
            rReq.on('error', reject);
            rReq.write(payload);
            rReq.end();
          });
          return res.status(remoteRes.status).json(remoteRes.json || { ok: false, error: '远端路径解析失败' });
        } catch (error) {
          return res.status(502).json({ ok: false, error: error?.message || String(error) });
        }
      }

      const found = convId ? store.findConversation(convId) : null;
      const projectRoot = store.get().project?.root || '';
      const convCwd = found ? pty.resolveCwd(found.node) : projectRoot;
      const resolved = resolveTerminalTarget(rawTarget, { convCwd, projectRoot });
      if (!resolved) {
        const en = store.getLanguage(store.get()) === 'en';
        return res.status(404).json({
          ok: false,
          error: en
            ? `File or URL not found: ${rawTarget}`
            : `未找到对应文件或链接：${rawTarget}`,
        });
      }
      try {
        if (resolved.kind === 'url') {
          await openExternalFn(resolved.target);
        } else if (remoteMode) {
          // On SSH remote hosts, return workspace-relative path so the local UI opens it
          // directly inside DevAtlas's built-in File Previewer (PDF / MD / HTML / Code).
          // 同时兼容 symlink 场景（比较原路径与 realpath）。
          let relPath = path.relative(projectRoot, resolved.target).replace(/\\/g, '/');
          if (relPath.startsWith('..') || path.isAbsolute(relPath)) {
            try {
              const realRoot = fs.realpathSync(projectRoot);
              const realTarget = fs.realpathSync(resolved.target);
              const realRel = path.relative(realRoot, realTarget).replace(/\\/g, '/');
              if (!realRel.startsWith('..') && !path.isAbsolute(realRel)) {
                relPath = realRel;
              }
            } catch {}
          }
          const insideWorkspace = Boolean(relPath) && !relPath.startsWith('..') && !path.isAbsolute(relPath);
          return res.json({
            ok: true,
            kind: resolved.kind,
            target: resolved.target,
            name: resolved.name || resolved.target,
            openInPreview: insideWorkspace && resolved.kind === 'file',
            relPath: insideWorkspace ? relPath : '',
          });
        } else if (onOpenPath) {
          await onOpenPath(resolved.target);
        } else {
          openWithOsDefault(resolved.target, { isUrl: false });
        }
      } catch (error) {
        return res.status(500).json({
          ok: false,
          error: error?.message || String(error),
        });
      }
      res.json({
        ok: true,
        kind: resolved.kind,
        target: resolved.target,
        name: resolved.name || resolved.target,
      });
    })
  );

  // Remote $BROWSER shim callback: broadcasts URL back through SSH tunnel to open in local browser
  if (remoteMode) {
    app.post('/api/remote-open-url', (req, res) => {
      const url = asString(req.body?.url, 4000).trim();
      if (!url) return res.status(400).json({ ok: false, error: 'Missing url' });
      broadcast({ type: 'remote-open-url', url });
      res.json({ ok: true });
    });
  }

  // 终端右键「在资源管理器中显示」：高亮选中目标文件或打开目标目录
  app.post(
    '/api/reveal-link',
    asyncRoute(async (req, res) => {
      const rawTarget = asString(req.body?.target, 4000).trim();
      if (!rawTarget) return res.status(400).json({ ok: false, error: '缺少路径' });
      const convId = asString(req.body?.convId, 80).trim();
      const found = convId ? store.findConversation(convId) : null;
      const projectRoot = store.get().project?.root || '';
      const convCwd = found ? pty.resolveCwd(found.node) : projectRoot;
      const resolved = resolveTerminalTarget(rawTarget, { convCwd, projectRoot });
      const en = store.getLanguage(store.get()) === 'en';
      if (!resolved) {
        return res.status(404).json({
          ok: false,
          error: en ? `File or folder not found: ${rawTarget}` : `未找到对应文件或目录：${rawTarget}`,
        });
      }
      if (resolved.kind === 'url') {
        return res.status(400).json({
          ok: false,
          error: en ? 'Web URLs cannot be revealed in file manager' : '网页链接无法在资源管理器中显示',
        });
      }
      try {
        if (onRevealPath) {
          await onRevealPath(resolved.target);
        } else {
          revealPathInOs(resolved.target, { isDir: resolved.kind === 'dir' });
        }
      } catch (error) {
        return res.status(500).json({
          ok: false,
          error: error?.message || String(error),
        });
      }
      res.json({
        ok: true,
        kind: resolved.kind,
        target: resolved.target,
        name: resolved.name || resolved.target,
      });
    })
  );

  // ---------------- 文件浏览器与安全预览（本地 + SSH 远端统一接口） ----------------
  function getFilePreviewLimits() {
    return files.normalizeLimits(store.get().settings?.filePreview || {});
  }

  app.get('/api/files/limits', (req, res) => {
    res.json({
      ok: true,
      limits: getFilePreviewLimits(),
      defaults: files.DEFAULT_LIMITS,
      hardCaps: files.HARD_CAPS,
    });
  });

  app.patch('/api/files/limits', (req, res) => {
    const nextLimits = files.normalizeLimits({
      ...getFilePreviewLimits(),
      ...(req.body || {}),
    });
    store.setSettings({ filePreview: nextLimits });
    store.saveNow();
    broadcast({ type: 'state', state: store.get() });
    res.json({ ok: true, limits: nextLimits });
  });

  app.get('/api/files/tree', (req, res) => {
    try {
      const root = store.get().project?.root || '';
      const relPath = asString(req.query?.path, 2000);
      const showHidden = req.query?.hidden === '1' || req.query?.hidden === 'true';
      const showIgnored = req.query?.ignored === '1' || req.query?.ignored === 'true';
      const result = files.listTree(root, relPath, {
        limits: getFilePreviewLimits(),
        showHidden,
        showIgnored,
      });
      res.json(result);
    } catch (error) {
      res.status(error?.status || 500).json({ ok: false, error: error.message || String(error) });
    }
  });

  app.get('/api/files/search', (req, res) => {
    try {
      const root = store.get().project?.root || '';
      const q = asString(req.query?.q, 300);
      const showHidden = req.query?.hidden === '1' || req.query?.hidden === 'true';
      res.json(files.searchFiles(root, q, { limits: getFilePreviewLimits(), showHidden }));
    } catch (error) {
      res.status(error?.status || 500).json({ ok: false, error: error.message || String(error) });
    }
  });

  app.get('/api/files/read', (req, res) => {
    try {
      const root = store.get().project?.root || '';
      const relPath = asString(req.query?.path, 2000);
      const headOnly = req.query?.headOnly === '1' || req.query?.headOnly === 'true';
      res.json(files.readTextFile(root, relPath, { limits: getFilePreviewLimits(), headOnly }));
    } catch (error) {
      res.status(error?.status || 500).json({ ok: false, error: error.message || String(error) });
    }
  });

  function streamRawWorkspaceFile(req, res, relPath) {
    try {
      const root = store.get().project?.root || '';
      const download = req.query?.download === '1' || req.query?.download === 'true';
      const info = files.statRawFile(root, relPath, { limits: getFilePreviewLimits(), download });
      res.setHeader('Content-Type', info.mime);
      res.setHeader('Content-Length', String(info.size));
      res.setHeader('Cache-Control', 'no-store');
      const encodedName = encodeURIComponent(info.name);
      res.setHeader(
        'Content-Disposition',
        `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodedName}`
      );
      const stream = fs.createReadStream(info.full);
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      stream.pipe(res);
    } catch (error) {
      res.status(error?.status || 500).json({
        ok: false,
        tooLarge: Boolean(error?.tooLarge),
        size: error?.size,
        maxBytes: error?.maxBytes,
        error: error.message || String(error),
      });
    }
  }

  app.get('/api/files/raw', (req, res) => {
    streamRawWorkspaceFile(req, res, asString(req.query?.path, 2000));
  });

  // Sub-path static serve for HTML/MD previews so relative CSS/JS/images resolve natively!
  app.get('/api/files/serve/*', (req, res) => {
    const rawWildcard = req.params[0] || '';
    let decoded = rawWildcard;
    try {
      decoded = decodeURIComponent(rawWildcard);
    } catch {}
    streamRawWorkspaceFile(req, res, decoded);
  });

  app.put('/api/files/write', (req, res) => {
    try {
      const root = store.get().project?.root || '';
      const relPath = asString(req.body?.path, 2000);
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      res.json(files.writeTextFile(root, relPath, content, { limits: getFilePreviewLimits() }));
    } catch (error) {
      res.status(error?.status || 500).json({ ok: false, error: error.message || String(error) });
    }
  });

  app.post('/api/files/create', (req, res) => {
    try {
      const root = store.get().project?.root || '';
      const parentRel = asString(req.body?.parentPath, 2000);
      const name = asString(req.body?.name, 200);
      const isDir = Boolean(req.body?.isDir);
      res.status(201).json(files.createEntry(root, parentRel, name, isDir));
    } catch (error) {
      res.status(error?.status || 500).json({ ok: false, error: error.message || String(error) });
    }
  });

  app.post('/api/files/rename', (req, res) => {
    try {
      const root = store.get().project?.root || '';
      const oldRel = asString(req.body?.path, 2000);
      const newName = asString(req.body?.newName, 200);
      res.json(files.renameEntry(root, oldRel, newName));
    } catch (error) {
      res.status(error?.status || 500).json({ ok: false, error: error.message || String(error) });
    }
  });

  app.delete('/api/files/delete', (req, res) => {
    try {
      const root = store.get().project?.root || '';
      const relPath = asString(req.query?.path || req.body?.path, 2000);
      res.json(files.deleteEntry(root, relPath));
    } catch (error) {
      res.status(error?.status || 500).json({ ok: false, error: error.message || String(error) });
    }
  });

  app.post(
    '/api/files/upload',
    express.raw({ type: () => true, limit: '50mb' }),
    (req, res) => {
      try {
        const root = store.get().project?.root || '';
        const dirRel = decodeImageName(req.get('x-file-dir'));
        const filename = decodeImageName(req.get('x-file-name')) || 'upload.bin';
        if (!Buffer.isBuffer(req.body)) {
          return res.status(400).json({ ok: false, error: '上传内容为空' });
        }
        res.status(201).json(files.saveUploadedFile(root, dirRel, filename, req.body));
      } catch (error) {
        res.status(error?.status || 500).json({ ok: false, error: error.message || String(error) });
      }
    }
  );

  // ---------------- 原生 SSH Remote 工作区 & 端口转发 & VS Code 联动（仅本地控制面） ----------------
  if (ssh) {
    app.get('/api/ssh/status', (req, res) => {
      res.json({
        ok: true,
        configFile: ssh.SSH_CONFIG_FILE,
        hosts: ssh.listHosts(),
        ...ssh.getStatus(),
      });
    });

    app.get('/api/ssh/hosts', (req, res) => {
      res.json({ ok: true, configFile: ssh.SSH_CONFIG_FILE, hosts: ssh.listHosts() });
    });

    app.post('/api/ssh/hosts', (req, res) => {
      try {
        const host = ssh.upsertHost(req.body || {});
        res.status(201).json({ ok: true, host, hosts: ssh.listHosts() });
      } catch (error) {
        res.status(400).json({ ok: false, error: error.message || String(error) });
      }
    });

    app.delete('/api/ssh/hosts/:alias', (req, res) => {
      const removed = ssh.deleteHost(req.params.alias);
      if (!removed) return res.status(404).json({ ok: false, error: 'SSH Host 不存在' });
      res.json({ ok: true, hosts: ssh.listHosts() });
    });

    app.post(
      '/api/ssh/test',
      asyncRoute(async (req, res) => {
        try {
          const info = await ssh.testConnection(req.body || {});
          res.json(info);
        } catch (error) {
          res.status(400).json({ ok: false, error: error.message || String(error) });
        }
      })
    );

    app.post(
      '/api/ssh/ls',
      asyncRoute(async (req, res) => {
        try {
          const result = await ssh.listRemoteDirectory(req.body || {}, req.body?.path || '');
          res.json({ ok: true, ...result });
        } catch (error) {
          res.status(400).json({ ok: false, error: error.message || String(error) });
        }
      })
    );

    app.post(
      '/api/ssh/mkdir',
      asyncRoute(async (req, res) => {
        try {
          const result = await ssh.createRemoteDirectory(
            req.body || {},
            req.body?.parent || '',
            req.body?.name || ''
          );
          res.json(result);
        } catch (error) {
          res.status(400).json({ ok: false, error: error.message || String(error) });
        }
      })
    );

    app.post(
      '/api/ssh/connect',
      asyncRoute(async (req, res) => {
        const body = req.body || {};
        const runningCount = pty.runningCount();
        if (runningCount > 0 && !body.stopRunning) {
          return res.status(409).json({
            ok: false,
            requiresConfirm: true,
            runningCount,
            error: `当前本地工作区有 ${runningCount} 个运行中的终端，切换到 SSH 远端将停止本地终端`,
          });
        }
        if (runningCount > 0) pty.shutdown();
        try {
          const connected = await ssh.connectHost(body);
          const session = connected.session;
          const workspace = workspaces.openOrRegisterSshWorkspace({
            host: session.host,
            hostName: session.hostName,
            user: session.user,
            port: session.port,
            identityFile: session.identityFile,
            proxyJump: session.proxyJump,
            remoteRoot: session.remoteRoot,
            name: body.name || '',
            color: body.color || '',
            activate: true,
          });
          broadcast({
            type: 'workspace-switched',
            workspace,
            remote: ssh.getStatus(),
          });
          bounceClientsForModeSwitch();
          res.json({
            ok: true,
            session,
            workspace,
            workspaces: workspaces.listWorkspaces(),
          });
        } catch (error) {
          res.status(502).json({ ok: false, error: error.message || String(error) });
        }
      })
    );

    app.post('/api/ssh/disconnect', (req, res) => {
      ssh.disconnect();
      // Activate most recent local workspace cleanly
      const localWs = workspaces.listWorkspaces().find((w) => w && w.kind !== 'ssh' && w.exists);
      let activeWs = null;
      if (localWs) {
        activeWs = workspaces.activateWorkspace(localWs.id);
        store.configureWorkspace({
          projectRoot: activeWs.root,
          dataDir: activeWs.dataDir,
          isDemo: false,
        });
        store.init();
        syncLanguageEnv();
      }
      broadcast({
        type: 'workspace-switched',
        workspace: activeWs || workspaces.getActiveWorkspace(),
        state: store.get(),
        remote: ssh.getStatus(),
      });
      bounceClientsForModeSwitch();
      res.json({ ok: true, workspace: activeWs, workspaces: workspaces.listWorkspaces() });
    });

    app.post(
      '/api/ssh/reconnect',
      asyncRoute(async (req, res) => {
        try {
          const result = await ssh.reconnect();
          bounceClientsForModeSwitch();
          res.json(result);
        } catch (error) {
          res.status(502).json({ ok: false, error: error.message || String(error) });
        }
      })
    );

    app.patch('/api/ssh/auto-forward', (req, res) => {
      const enabled = ssh.setAutoForwardEnabled(req.body?.enabled !== false);
      res.json({ ok: true, autoForwardEnabled: enabled });
    });

    app.post(
      '/api/ssh/open-local-file',
      asyncRoute(async (req, res) => {
        const proxy = ssh.getActiveProxyTarget();
        if (!proxy) return res.status(400).json({ ok: false, error: '当前未连接 SSH 远端' });
        const relPath = asString(req.body?.path, 2000).trim();
        if (!relPath) return res.status(400).json({ ok: false, error: '缺少文件路径' });
        const safeName =
          path.basename(relPath).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'remote-file';
        const tempDir = path.join(os.tmpdir(), 'devatlas-remote-open', crypto.randomBytes(4).toString('hex'));
        const dest = path.join(tempDir, safeName);
        fs.mkdirSync(tempDir, { recursive: true });
        try {
          await new Promise((resolve, reject) => {
            const rReq = http.request(
              {
                host: proxy.host,
                port: proxy.port,
                path: `/api/files/raw?path=${encodeURIComponent(relPath)}&download=1`,
                method: 'GET',
                headers: proxy.token ? { 'x-devatlas-token': proxy.token } : {},
              },
              (rRes) => {
                if (rRes.statusCode !== 200) {
                  rRes.resume();
                  reject(new Error(`拉取远端文件失败 (HTTP ${rRes.statusCode})`));
                  return;
                }
                const out = fs.createWriteStream(dest);
                out.on('error', reject);
                rRes.on('error', reject);
                rRes.pipe(out);
                out.on('finish', resolve);
              }
            );
            rReq.on('error', reject);
            rReq.end();
          });
          if (onOpenPath) await onOpenPath(dest);
          else openWithOsDefault(dest, { isUrl: false });
          res.json({ ok: true, localPath: dest, name: safeName });
        } catch (error) {
          try {
            fs.rmSync(tempDir, { recursive: true, force: true });
          } catch {}
          res.status(500).json({ ok: false, error: error?.message || String(error) });
        }
      })
    );

    app.get('/api/ssh/forwards', (req, res) => {
      res.json({ ok: true, forwards: ssh.listForwards() });
    });

    app.post(
      '/api/ssh/forwards',
      asyncRoute(async (req, res) => {
        try {
          const forward = await ssh.addForward(req.body || {});
          res.status(201).json({ ok: true, forward, forwards: ssh.listForwards() });
        } catch (error) {
          res.status(400).json({ ok: false, error: error.message || String(error) });
        }
      })
    );

    app.delete('/api/ssh/forwards/:id', (req, res) => {
      const ok = ssh.removeForward(req.params.id);
      if (!ok) return res.status(404).json({ ok: false, error: '端口转发不存在' });
      res.json({ ok: true, forwards: ssh.listForwards() });
    });

    app.post(
      '/api/ssh/scan-ports',
      asyncRoute(async (req, res) => {
        try {
          const ports = await ssh.scanRemotePorts(req.body || {});
          res.json({ ok: true, ports });
        } catch (error) {
          res.status(400).json({ ok: false, error: error.message || String(error) });
        }
      })
    );

    app.post(
      '/api/windows/new',
      asyncRoute(async (req, res) => {
        if (!onNewWindow) {
          return res.status(400).json({
            ok: false,
            error: '当前运行在浏览器模式，请直接在浏览器新建标签页或在桌面端使用多窗口',
          });
        }
        try {
          const result = await onNewWindow(req.body || {});
          res.json(result || { ok: true });
        } catch (error) {
          res.status(500).json({ ok: false, error: error.message || String(error) });
        }
      })
    );

    app.post(
      '/api/open-vscode',
      asyncRoute(async (req, res) => {
        try {
          const proxy = ssh.getActiveProxyTarget();
          const result = await ssh.openInVsCode(
            proxy
              ? { isRemote: true, host: proxy.remoteHost, root: req.body?.root || proxy.remoteRoot }
              : { isRemote: false, root: req.body?.root || store.get().project?.root || '' }
          );
          res.json(result);
        } catch (error) {
          res.status(500).json({ ok: false, error: error.message || String(error) });
        }
      })
    );
  }

  app.get('/api/export', (req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="devatlas-state.json"');
    res.json(store.get());
  });

  // ---------------- CLI 通知 ----------------
  // 各 CLI 的 Stop / idle hook 把本轮结果 POST 到这里，由 notifications 去重后广播。
  app.post(
    '/api/notifications/hook',
    asyncRoute(async (req, res) => {
      const result = await notifications.handleHook(req.body || {});
      if (!result || result.ok === false) {
        return res.status(404).json({ ok: false, error: result?.error || '对话不存在' });
      }
      res.json(result);
    })
  );

  app.get('/api/notifications', (req, res) => {
    res.json({ list: notifications.list() });
  });

  app.post('/api/notifications/:id/read', (req, res) => {
    const notification = notifications.markRead(req.params.id);
    if (!notification) return res.status(404).json({ error: '通知不存在' });
    res.json({ ok: true, notification });
  });

  app.delete('/api/notifications/:id', (req, res) => {
    const ok = notifications.dismiss(req.params.id);
    if (!ok) return res.status(404).json({ error: '通知不存在' });
    res.json({ ok: true });
  });

  app.delete('/api/notifications', (req, res) => {
    notifications.clear();
    res.json({ ok: true });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: `未知接口：${req.method} ${req.path}` });
  });

  // ---------------- WebSocket ----------------
  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    let parsedUrl = null;
    try {
      parsedUrl = new URL(req.url, 'http://localhost');
      pathname = parsedUrl.pathname;
    } catch {}
    if (pathname !== '/ws') {
      // 开发模式下把 HMR 等其它 WebSocket 交给 Vite 自己的 upgrade 监听器
      if (!PROD) return;
      socket.destroy();
      return;
    }
    if (remoteToken) {
      const provided = String(
        req.headers['x-devatlas-token'] || parsedUrl?.searchParams?.get('token') || ''
      ).trim();
      if (provided !== remoteToken) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    ws.attached = new Set();
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    // If local gateway is currently connected to an SSH remote workspace, relay this
    // client's WebSocket transparently to the remote DevAtlas server through the SSH tunnel.
    const proxyTarget = !remoteMode && ssh ? ssh.getActiveProxyTarget() : null;
    if (proxyTarget) {
      ws.send(JSON.stringify({ type: 'ssh-status', status: ssh.getStatus() }));
      const remoteWs = new WebSocketClient(`ws://${proxyTarget.host}:${proxyTarget.port}/ws`, {
        headers: proxyTarget.token ? { 'x-devatlas-token': proxyTarget.token } : {},
      });
      ws._remoteWs = remoteWs;
      const pendingFromClient = [];

      remoteWs.on('open', () => {
        while (pendingFromClient.length) {
          const msg = pendingFromClient.shift();
          try {
            remoteWs.send(msg);
          } catch {}
        }
      });
      remoteWs.on('message', (data, isBinary) => {
        if (!isBinary) {
          const text = data.toString();
          try {
            const msg = JSON.parse(text);
            if (msg && msg.type === 'remote-open-url' && msg.url) {
              // Deduplicate across multiple client WS sockets (App + TerminalViews)
              const now = Date.now();
              const dedupeKey = `${msg.url}`;
              if (
                !ssh._lastRemoteUrl ||
                ssh._lastRemoteUrl.key !== dedupeKey ||
                now - ssh._lastRemoteUrl.at > 1500
              ) {
                ssh._lastRemoteUrl = { key: dedupeKey, at: now };
                ssh
                  .resolveAndOpenRemoteUrl(msg.url, {
                    openExternal: async (u) => {
                      if (onOpenExternal) await onOpenExternal(u);
                      else openWithOsDefault(u, { isUrl: true });
                    },
                  })
                  .then((opened) => {
                    broadcast({
                      type: 'notice',
                      level: 'info',
                      message: opened.forwarded
                        ? `已自动转发远端 :${opened.forwarded.remotePort} 并在本地浏览器打开 ${opened.openedUrl}`
                        : `已在本地浏览器打开 ${opened.openedUrl}`,
                    });
                  })
                  .catch(() => {});
              }
              return;
            }
            if (msg && msg.type === 'remote-ports-delta') {
              const now = Date.now();
              const sig = JSON.stringify({ a: msg.added || [], r: msg.removed || [] });
              if (
                !ssh._lastPortDelta ||
                ssh._lastPortDelta.sig !== sig ||
                now - ssh._lastPortDelta.at > 1500
              ) {
                ssh._lastPortDelta = { sig, at: now };
                ssh.handleRemotePortsEvent(msg).catch(() => {});
              }
              return;
            }
          } catch {}
        }
        if (ws.readyState === 1) {
          try {
            ws.send(isBinary ? data : data.toString());
          } catch {}
        }
      });
      remoteWs.on('close', () => {
        if (ws._remoteWs === remoteWs) ws._remoteWs = null;
        if (ws.readyState === 1) {
          try {
            ws.send(JSON.stringify({ type: 'ssh-status', status: ssh.getStatus() }));
          } catch {}
        }
      });
      remoteWs.on('error', () => {});

      ws.on('message', (raw) => {
        const text = raw.toString();
        if (remoteWs.readyState === 1) {
          try {
            remoteWs.send(text);
          } catch {}
        } else if (remoteWs.readyState === 0) {
          pendingFromClient.push(text);
        }
      });
      ws.on('close', () => {
        try {
          remoteWs.close();
        } catch {}
        ws._remoteWs = null;
      });
      ws.on('error', () => {});
      return;
    }

    if (ssh) {
      try {
        ws.send(JSON.stringify({ type: 'ssh-status', status: ssh.getStatus() }));
      } catch {}
    }
    ws.send(
      JSON.stringify({
        type: 'welcome',
        running: pty.runningCount(),
        workspace: workspaces.getActiveWorkspace(),
      })
    );
    // 连接建立即同步通知快照，避免刷新后未读通知丢失。
    try {
      ws.send(JSON.stringify({ type: 'cli-notifications', list: notifications.list() }));
    } catch (error) {
      console.error('[notifications] initial push failed:', error.message);
    }
    // 刷新/新连接时立刻恢复交接锁定态，避免前端在同步期间误输入。
    try {
      ws.send(JSON.stringify({ type: 'handoff-locks', locks: handoff.getLockedState() }));
    } catch (error) {
      console.error('[handoff] initial lock push failed:', error.message);
    }
    // 同步 A2A 流控状态（活跃传输 / 队列 / 暂停 / Hook 守卫）。
    try {
      ws.send(JSON.stringify({ type: 'flow-state', flowState: flow.getFlowSnapshot() }));
    } catch (error) {
      console.error('[flow] initial state push failed:', error.message);
    }
    // 同步 Gantt Roadmap 所需的完整运行时间线。
    try {
      ws.send(JSON.stringify({ type: 'timeline-runs', runs: timeline.listRuns() }));
    } catch (error) {
      console.error('[timeline] initial push failed:', error.message);
    }
    // 恢复主 Chat 的待审批卡片、SuperAgent 派发队列与入口需求递交队列，避免刷新后丢失。
    try {
      ws.send(JSON.stringify({ type: 'master-approvals', approvals: master.listApprovals() }));
      ws.send(JSON.stringify({ type: 'master-dispatches', dispatches: dispatcher.listDispatches() }));
      ws.send(JSON.stringify({ type: 'intake-handoffs', handoffs: intake.listHandoffs() }));
    } catch (error) {
      console.error('[master] initial approvals/dispatches push failed:', error.message);
    }
    // 同步进行中的 AI CLI 安装任务（刷新 / 重连后仍能看到实时进度）。
    try {
      const installJob = cliInstaller.getStatus();
      if (installJob.running) {
        ws.send(JSON.stringify({ type: 'cli-install', job: installJob }));
      }
    } catch (error) {
      console.error('[cli-installer] initial status push failed:', error.message);
    }

    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!message || typeof message.type !== 'string') return;

      if (message.type === 'attach') {
        const convId = asString(message.convId, 80);
        const found = store.findConversation(convId);
        if (!found) {
          ws.send(JSON.stringify({ type: 'terminal-error', convId, error: '对话不存在' }));
          return;
        }
        ws.attached.add(convId);
        if (message.cols && message.rows) pty.resize(convId, message.cols, message.rows);
        const snap = pty.snapshot(convId);
        ws.send(
          JSON.stringify({
            type: 'snapshot',
            convId,
            data: snap.data,
            status: snap.status,
            live: snap.live,
          })
        );
        return;
      }

      if (message.type === 'detach') {
        ws.attached.delete(asString(message.convId, 80));
        return;
      }

      if (message.type === 'input') {
        if (typeof message.data !== 'string' || !message.data) return;
        pty.input(asString(message.convId, 80), message.data);
        return;
      }

      if (message.type === 'resize') {
        pty.resize(asString(message.convId, 80), message.cols, message.rows);
        return;
      }

      if (message.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    });

    ws.on('close', () => {
      ws.attached.clear();
    });
    ws.on('error', () => {});
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {}
    }
  }, 30000);
  heartbeat.unref();

  // ---------------- Frontend ----------------
  let viteServer = null;
  if (remoteMode) {
    app.get('/', (req, res) => {
      res.json({ ok: true, app: 'devatlas-remote', root: store.get().project?.root || '' });
    });
  } else if (PROD) {
    if (!fs.existsSync(path.join(DIST, 'index.html'))) {
      const msg = '未找到 dist/index.html，请先运行 npm run build';
      console.error(msg);
      throw new Error(msg);
    }
    app.use(express.static(DIST, { index: false, maxAge: '1h' }));
    app.get('*', (req, res) => {
      res.sendFile(path.join(DIST, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    viteServer = await createViteServer({
      root: store.ROOT,
      appType: 'spa',
      server: {
        middlewareMode: true,
        hmr: { server },
      },
    });
    app.use(viteServer.middlewares);
  }

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    console.error('[api]', error);
    if (res.headersSent) return;
    // 图片上传超过路由级 raw 限制时，返回明确的 413 而不是 500。
    if (error && error.type === 'entity.too.large') {
      return res.status(413).json({ error: '图片超过 20MB 大小限制' });
    }
    res.status(500).json({
      error:
        error.message ||
        (store.getLanguage(store.get()) === 'en' ? 'Server error' : '服务器错误'),
    });
  });

  const targetPort = await resolveListenPort(requestedPort, HOST, autoPort);

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      if (error.code === 'EADDRINUSE') {
        reject(
          new Error(
            `端口 ${targetPort} 已被占用。请关闭占用进程，或设置 PORT 环境变量后重试。`
          )
        );
        return;
      }
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(targetPort, HOST);
  });

  const addr = server.address();
  boundPort = addr && typeof addr === 'object' ? addr.port : targetPort;
  boundUrl = `http://${HOST}:${boundPort}`;
  process.env.DEVATLAS_SERVER = boundUrl;

  if (remoteMode) {
    portWatcher = createPortWatcher({
      excludePort: boundPort,
      onChange: (delta) => {
        broadcast({ type: 'remote-ports-delta', ...delta });
      },
    });
    portWatcher.start();
  }

  if (readyFile) {
    try {
      const payload = JSON.stringify({
        port: boundPort,
        host: HOST,
        pid: process.pid,
        root: store.get().project.root,
      });
      fs.writeFileSync(`${readyFile}.tmp`, payload, 'utf8');
      fs.renameSync(`${readyFile}.tmp`, readyFile);
    } catch (error) {
      console.error('[devatlas] write readyFile failed:', error.message);
    }
  }

  if (!remoteMode) {
    workspaces.writeDaemonInfo({
      pid: process.pid,
      port: boundPort,
      host: HOST,
      url: boundUrl,
      isDesktop,
      startedAt: new Date().toISOString(),
    });
  }

  const state = store.get();
  const all = registry.detectAll(state.settings, { projectRoot: state.project.root });
  log(`DevAtlas 已启动：${boundUrl}`);
  log(`项目目录：${state.project.root}`);
  for (const cli of all.list) {
    log(
      cli.found
        ? `${cli.label}：${cli.version || 'unknown'} (${cli.cli})`
        : `${cli.label}：未找到 — ${cli.hint || ''}`
    );
  }
  log(`运行中的终端：${pty.runningCount()} · 模式：${PROD ? 'production' : 'development'}`);

  let closing = false;
  async function shutdown(signal = 'SHUTDOWN', { exitProcess = false } = {}) {
    if (closing) return;
    closing = true;
    log(`收到 ${signal}，正在关闭终端…`);
    clearInterval(heartbeat);
    handoff?.stop();
    flow?.stop();
    dispatcher?.stop();
    intake?.stop();
    portWatcher?.stop();
    ssh?.stopAll();
    pty.shutdown();
    store.flushSave();
    workspaces.clearDaemonInfo(process.pid);
    for (const ws of wss.clients) {
      try {
        ws.terminate();
      } catch {}
    }
    if (viteServer) {
      try {
        await viteServer.close();
      } catch {}
    }
    await new Promise((resolve) => {
      const fallback = setTimeout(resolve, 1500);
      fallback.unref?.();
      try {
        server.close(() => {
          clearTimeout(fallback);
          resolve();
        });
      } catch {
        clearTimeout(fallback);
        resolve();
      }
    });
    if (exitProcess) process.exit(0);
  }

  return {
    app,
    server,
    port: boundPort,
    host: HOST,
    url: boundUrl,
    openWorkspace,
    getRunningCount: () => pty.runningCount(),
    shutdown,
  };
}

module.exports = { startServer };

if (require.main === module) {
  startServer({ autoPort: !process.env.PORT })
    .then((handle) => {
      if (!handle) return;
      process.on('SIGINT', () => handle.shutdown('SIGINT', { exitProcess: true }));
      process.on('SIGTERM', () => handle.shutdown('SIGTERM', { exitProcess: true }));
    })
    .catch((error) => {
      console.error('[devatlas] 启动失败：', error.message || error);
      process.exit(1);
    });
}
