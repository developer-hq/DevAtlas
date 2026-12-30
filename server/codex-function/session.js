const os = require('os');
const path = require('path');
const store = require('../store');
const workdoc = require('../workdoc');
const { stripAnsi } = require('../cli/BaseCliProvider');
const {
  resolveUnpackedPath,
  resolveNodeExecutable,
  usesElectronAsNode,
} = require('../runtime-paths');

const PROMPT_RE = /← for agents|Ask Codex to do anything|\? for shortcuts|›\s/i;
const LOADING_RE = /\bloading\b/i;
// v0.173.0 已移除 full-auto 模式；`-a` 只接受 on-request / never。
const AUTH_RE =
  /401\s+Unauthorized|incorrect api key|invalid_api_key|authentication failed|not logged in|no codex credentials|sign in with chatgpt|please run [`'"]?codex login/i;

/**
 * OpenAI Codex CLI 0.173.0+ 交互式会话策略。
 * 负责权限映射、启动参数 / 环境变量构造、就绪探测、粘贴投递与鉴权错误识别。
 */
class CodexSessionStrategy {
  mapPermissions(settings = {}) {
    const mode = settings.permissionMode || 'auto';
    if (settings.skipPermissions || mode === 'bypassPermissions') {
      return ['--dangerously-bypass-approvals-and-sandbox'];
    }
    if (mode === 'acceptEdits') {
      return ['-a', 'never', '-s', 'workspace-write'];
    }
    if (mode === 'auto') {
      return ['--approve-for-me'];
    }
    if (mode === 'plan') {
      return ['-a', 'on-request', '-s', 'read-only'];
    }
    if (mode === 'dontAsk') {
      return ['-a', 'never', '-s', 'read-only'];
    }
    return ['-a', 'on-request', '-s', 'workspace-write'];
  }

  resolveRoleProfile(settings = {}, agentRole = 'worker') {
    const role = agentRole === 'intake' || agentRole === 'master' ? agentRole : 'worker';
    const validEfforts = new Set(['low', 'medium', 'high']);
    const pickEffort = (val, fallback) => {
      const s = String(val || '').trim().toLowerCase();
      return validEfforts.has(s) ? s : fallback;
    };
    const sharedModel = String(settings.codexModel || '').trim();
    if (role === 'intake') {
      return {
        model: String(settings.codexIntakeModel || '').trim() || sharedModel,
        effort: pickEffort(settings.intakeEffort, 'low'),
      };
    }
    if (role === 'master') {
      return {
        model: String(settings.codexMasterModel || '').trim() || sharedModel,
        effort: pickEffort(settings.masterEffort, 'high'),
      };
    }
    return {
      model: String(settings.codexWorkerModel || '').trim() || sharedModel,
      effort: pickEffort(settings.workerEffort, 'medium'),
    };
  }

  buildDeveloperInstructions(conv = {}, contextText = '', snapshotFile = null) {
    const marker = `[DevAtlas-Conv:${conv.id}]\n`;
    const body = String(contextText || '');
    const full = `${marker}${body}`;
    // Windows CreateProcess 命令行上限约 32KB；JSON 转义后还会膨胀，因此提前截断。
    if (JSON.stringify(full).length > 10000) {
      return `${marker}${body.slice(0, 7500)}\n完整上下文快照见：${snapshotFile || ''}（按需读取）`;
    }
    return full;
  }

  buildStartSpec({
    conv = {},
    node = {},
    cwd,
    settings = {},
    contextText = '',
    snapshotFile = null,
    resume = false,
    info,
    agentRole = 'worker',
  } = {}) {
    if (!info || !info.found || !info.cli) {
      throw new Error((info && info.hint) || '未找到 Codex CLI');
    }

    const rest = [];
    // `codex resume <sessionId> [OPTIONS]` 是子命令，不是 `--resume`。
    if (resume && conv.sessionId) rest.push('resume', conv.sessionId);
    rest.push('--no-alt-screen', '-C', cwd, '-c', 'check_for_update_on_startup=false');
    const projectRoot = store.get()?.project?.root ? path.resolve(store.get().project.root) : '';
    if (projectRoot && path.resolve(cwd || '.').toLowerCase() !== projectRoot.toLowerCase()) {
      rest.push('--add-dir', projectRoot);
    }

    const devInstructions = this.buildDeveloperInstructions(conv, contextText, snapshotFile);
    // APPEND 到 developer prompt，同时保留 Codex 基础系统提示；绝不使用 model_instructions_file。
    rest.push('-c', `developer_instructions=${JSON.stringify(devInstructions)}`);

    // 会话级 notify hook（agent-turn-complete）。显式传 --server / --token 避免远端环境过滤丢参。
    const nodeExec = resolveNodeExecutable();
    const notifyScript = resolveUnpackedPath('server', 'cli', 'notify-hook.js')
      .replace(/\\/g, '/');
    const serverUrl =
      process.env.DEVATLAS_SERVER || `http://127.0.0.1:${process.env.PORT || 5178}`;
    const remoteToken = String(process.env.DEVATLAS_REMOTE_TOKEN || '').trim();
    const notifyList = [
      String(nodeExec || 'node').replace(/\\/g, '/'),
      notifyScript,
      '--cli',
      'codex',
      '--conv',
      String(conv?.id || ''),
      '--server',
      serverUrl,
      ...(remoteToken ? ['--token', remoteToken] : []),
    ];
    rest.push('-c', `notify=${JSON.stringify(notifyList)}`);

    const profile = this.resolveRoleProfile(settings, agentRole);
    if (profile.model) rest.push('-m', profile.model);
    if (profile.effort) rest.push('-c', `model_reasoning_effort=${JSON.stringify(profile.effort)}`);
    rest.push(...this.mapPermissions(settings));

    const useNode = /\.js$/i.test(info.cli);
    const file = useNode ? nodeExec : info.cli;
    const args = useNode ? [info.cli, ...rest] : rest;

    const env = { ...process.env };
    if (usesElectronAsNode(nodeExec)) {
      env.ELECTRON_RUN_AS_NODE = '1';
    }
    delete env.NO_COLOR;
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.FORCE_COLOR = '1';
    env.DEVATLAS_SERVER = process.env.DEVATLAS_SERVER || `http://127.0.0.1:${process.env.PORT || 5178}`;
    env.DEVATLAS_CONV_ID = String(conv?.id || '');
    env.DEVATLAS_CLI_TYPE = 'codex';
    env.DEVATLAS_NODE_ID = node.id || '';
    env.DEVATLAS_WORKDOC_FILE = path.join(store.DATA_DIR, node.workdoc || '');
    env.DEVATLAS_GLOBAL_WORKDOC_FILE = workdoc.GLOBAL_FILE;
    // 保留用户既有 CODEX_HOME / OPENAI_API_KEY（spread 已继承），
    // 非 Windows 下补充 GUI 启动时可能缺失的 PATH。
    if (process.platform !== 'win32') {
      const extras = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin')];
      const parts = env.PATH ? env.PATH.split(path.delimiter) : [];
      for (const dir of extras) {
        if (!parts.includes(dir)) parts.push(dir);
      }
      env.PATH = parts.join(path.delimiter);
      if (process.platform === 'darwin') env.LANG = env.LANG || 'en_US.UTF-8';
    }

    return {
      file,
      args,
      env,
      cwd,
      meta: {
        snapshotFile: snapshotFile || null,
        resume,
        permissionMode: settings.permissionMode || 'default',
      },
    };
  }

  getReadyConfig() {
    return {
      minWarmupMs: 900,
      isReady: (snapshot) => {
        const text = stripAnsi(String(snapshot || ''));
        const tail = text.slice(-600);
        // Phase 1 的 Ratatui 在启动时也会渲染 “Loading”，必须排除，避免过早判定就绪。
        if (LOADING_RE.test(tail)) return false;
        return PROMPT_RE.test(text.slice(-1500));
      },
    };
  }

  formatHandoffInput(payload) {
    const text = String(payload == null ? '' : payload);
    const firstDelay = text.length > 400 ? 300 : 200;
    // 括号粘贴可避免多行内容被 TUI 逐行提交，并在解析后独立发送回车确保执行。
    return [
      { data: `\x1b[200~${text}\x1b[201~`, delayMs: 0 },
      { data: '\r', delayMs: firstDelay, retryOnlyIfNotRunning: false },
      { data: '\r', delayMs: firstDelay + 420, retryOnlyIfNotRunning: false },
    ];
  }

  /**
   * Codex CLI 同样识别绝对路径的图片；括号粘贴后原生渲染为 [Image #1]。
   * 多张图分步粘贴（后续步骤延迟 120ms），不追加回车。
   */
  formatImageInput(filePaths, ctx) {
    const list = Array.isArray(filePaths) ? filePaths : [filePaths];
    return list
      .filter((filePath) => filePath != null && String(filePath).trim())
      .map((filePath, idx) => {
        const resolved = path.resolve(String(filePath));
        const quoted = /\s/.test(resolved) ? `"${resolved}"` : resolved;
        return {
          data: `\x1b[200~${quoted}\x1b[201~`,
          delayMs: idx === 0 ? 0 : 120,
        };
      });
  }

  matchesAuthError(data) {
    return AUTH_RE.test(stripAnsi(data));
  }

  getAuthNotice() {
    return 'Codex 鉴权失败：请运行 codex login 重新登录，或检查 OPENAI_API_KEY / ~/.codex/auth.json 配置。';
  }
}

module.exports = { CodexSessionStrategy };
