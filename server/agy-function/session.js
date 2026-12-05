const fs = require('fs');
const path = require('path');
const store = require('../store');
const {
  stripAnsi,
  cleanText,
  readFileStat,
  normalizePathKey,
} = require('../cli/BaseCliProvider');
const { AgyDetector, agyHome } = require('./detector');
const { AgyTranscriptStore } = require('./transcript');

const TITLE_MARKER_RE =
  /\x1b\][02];DEVATLAS_AGY\|([^|\x07\x1b]*)\|([^|\x07\x1b]*)\|([^|\x07\x1b]*)(?:\x07|\x1b\\)/g;
const VALID_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,}$/;
const UUID_DIR_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READY_NEGATIVE_RE =
  /Choose your color scheme|Terms of Service & Data Use|You are currently not signed in|Signing in\.\.\.|Choose your sign-in method|Settings Error|Exit and fix manually|Trust this folder|Do you trust/i;
const READY_POSITIVE_RE =
  /Describe your next engineering task|Auto mode:.*shift\+tab|accept-edits|shift\+tab to cycle|─{10,}[\s\S]{0,120}>\s/i;
const AUTH_ERROR_RE =
  /You are currently not signed in|authentication required|GEMINI_API_KEY[^\n]*not set|keyring|invalid[_ ]?api[_ ]?key|unauthenticated|status\s*401|\b401\b/i;

function slashPath(value) {
  return String(value || '').replace(/\\/g, '/');
}

function toIdSet(claimedIds) {
  if (!claimedIds) return new Set();
  if (claimedIds instanceof Set) return claimedIds;
  if (Array.isArray(claimedIds)) return new Set(claimedIds);
  return new Set();
}

function fileMtime(file) {
  const stat = readFileStat(file);
  return stat ? stat.mtimeMs : 0;
}

class AgySessionStrategy {
  constructor({ detector, transcript, home } = {}) {
    this.detector = detector || new AgyDetector();
    this.home = home || agyHome();
    this.transcript =
      transcript || new AgyTranscriptStore({ home: this.home });
  }

  contextDir(conv) {
    return path.join(store.CONTEXT_DIR, String(conv?.id || ''));
  }

  buildSessionSettings({ conv, cwd, settings = {} }) {
    const ctxDir = this.contextDir(conv);
    const bridgeFile = path.join(__dirname, 'title-bridge.js');
    const sessionSettings = {
      altScreenMode: 'never',
      clearScrollbackOnResize: false,
      showTips: false,
      showFeedbackSurvey: false,
      title: {
        type: 'command',
        enabled: true,
        command: `"${process.execPath}" "${bridgeFile}" "${conv?.id || ''}"`,
      },
      permissions: {
        deny: [
          `write_file(${slashPath(ctxDir)}/**)`,
          `write_file(${slashPath(ctxDir)}/*)`,
        ],
      },
    };
    if (settings.autoTrust !== false) {
      sessionSettings.trustedWorkspaces = [path.resolve(cwd || '.'), ctxDir];
    }
    if (settings.skipPermissions || settings.permissionMode === 'bypassPermissions') {
      sessionSettings.artifactReviewPolicy = 'always-proceed';
    } else if (settings.permissionMode === 'default') {
      sessionSettings.agentMode = '';
      sessionSettings.toolPermission = 'request-review';
    } else if (settings.permissionMode === 'dontAsk') {
      sessionSettings.artifactReviewPolicy = 'always-proceed';
    }
    return sessionSettings;
  }

  buildStartSpec({
    conv,
    node,
    cwd,
    settings = {},
    contextText = '',
    snapshotFile = '',
    resume = false,
    info = {},
  }) {
    // 注册全局 Stop hook（非致命）。
    try {
      this.detector.ensureNotifyHook();
    } catch {}

    const ctxDir = this.contextDir(conv);
    fs.mkdirSync(ctxDir, { recursive: true });
    const agentsFile = path.join(ctxDir, 'AGENTS.md');
    fs.writeFileSync(agentsFile, String(contextText || ''), 'utf8');
    const settingsFile = path.join(ctxDir, 'session-settings.json');
    const sessionSettings = this.buildSessionSettings({ conv, cwd, settings });
    fs.writeFileSync(settingsFile, JSON.stringify(sessionSettings, null, 2), 'utf8');

    const args = [];
    if (resume && conv?.sessionId) {
      args.push('--conversation', conv.sessionId);
    }
    args.push('--add-dir', ctxDir, '--settings', settingsFile);
    const model = String(settings.agyModel || '').trim();
    if (model) args.push('--model', model);
    if (settings.skipPermissions || settings.permissionMode === 'bypassPermissions') {
      args.push('--dangerously-skip-permissions');
    } else if (settings.permissionMode === 'acceptEdits') {
      args.push('--mode', 'accept-edits');
    } else if (
      settings.permissionMode === 'auto' ||
      settings.permissionMode === 'dontAsk'
    ) {
      args.push('--mode', 'auto');
    } else if (settings.permissionMode === 'plan') {
      args.push('--mode', 'plan');
    }

    const env = {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      FORCE_COLOR: '1',
    };
    delete env.NO_COLOR;
    env.DEVATLAS_SERVER =
      process.env.DEVATLAS_SERVER ||
      `http://127.0.0.1:${process.env.PORT || 5178}`;
    env.DEVATLAS_CONV_ID = String(conv?.id || '');
    env.DEVATLAS_CLI_TYPE = 'agy';
    env.DEVATLAS_NODE_ID = node?.id ? String(node.id) : '';
    env.DEVATLAS_WORKDOC_FILE = path.join(store.DATA_DIR, node?.workdoc || '');
    try {
      env.DEVATLAS_GLOBAL_WORKDOC_FILE = require('../workdoc').GLOBAL_FILE;
    } catch {
      env.DEVATLAS_GLOBAL_WORKDOC_FILE =
        process.env.DEVATLAS_GLOBAL_WORKDOC_FILE || '';
    }
    if (process.platform !== 'win32') {
      const extras = [
        path.join(require('os').homedir(), '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
      ];
      const parts = env.PATH ? env.PATH.split(path.delimiter) : [];
      for (const dir of extras) {
        if (!parts.includes(dir)) parts.push(dir);
      }
      env.PATH = parts.join(path.delimiter);
    }

    return {
      file: info.cli || this.detector.resolveCli(settings.agyCli),
      args,
      env,
      meta: {
        cwd,
        ctxDir,
        settingsFile,
        agentsFile,
        snapshotFile,
        sessionSettings,
      },
    };
  }

  onPtyData({ conv, session, data, onSessionBound, onAgentState }) {
    const text = String(data || '');
    if (!text.includes('DEVATLAS_AGY|')) return null;
    const re = new RegExp(TITLE_MARKER_RE.source, 'g');
    let result = null;
    let match;
    while ((match = re.exec(text)) !== null) {
      const cid = String(match[2] || '').trim();
      const agentState = String(match[3] || '').trim();
      if (cid && VALID_SESSION_ID_RE.test(cid) && cid !== conv?.sessionId) {
        onSessionBound?.(cid);
      }
      if (agentState) {
        if (session) session.agyAgentState = agentState;
        onAgentState?.(agentState);
      }
      result = { convId: match[1], cid, agentState };
    }
    return result;
  }

  _lastConversationId(cwd) {
    const cacheFile = path.join(
      this.home,
      'cache',
      'last_conversations.json'
    );
    try {
      const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (!cache || typeof cache !== 'object') return '';
      const key = normalizePathKey(cwd);
      for (const [entryCwd, id] of Object.entries(cache)) {
        try {
          if (normalizePathKey(entryCwd) === key && id) {
            return String(id);
          }
        } catch {}
      }
    } catch {}
    return '';
  }

  discoverSession({ conv, cwd, startedAt, claimedIds }) {
    const claimed = toIdSet(claimedIds);
    const threshold = (Number(startedAt) || 0) - 5000;

    const lastId = this._lastConversationId(cwd);
    if (lastId && !claimed.has(lastId)) {
      const mtime = Math.max(
        fileMtime(this.transcript.transcriptPath(lastId)),
        fileMtime(this.transcript.dbFile(lastId))
      );
      if (mtime >= threshold) return lastId;
    }

    const brainDir = path.join(this.home, 'brain');
    const candidates = [];
    let dirs = [];
    try {
      dirs = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const dir of dirs) {
      if (!dir.isDirectory() || !UUID_DIR_RE.test(dir.name)) continue;
      if (claimed.has(dir.name)) continue;
      const mtime = fileMtime(this.transcript.transcriptPath(dir.name));
      if (mtime >= threshold) candidates.push({ id: dir.name, mtime });
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    if (!candidates.length) return null;

    const firstPrompt = cleanText(conv?.firstPrompt || '').toLowerCase();
    if (firstPrompt) {
      for (const candidate of candidates) {
        const first = this.transcript.firstUserMessage(
          cwd,
          candidate.id,
          600
        );
        const text = cleanText(first.text).toLowerCase();
        if (!text) continue;
        if (
          text === firstPrompt ||
          text.startsWith(firstPrompt) ||
          firstPrompt.startsWith(text)
        ) {
          return candidate.id;
        }
      }
    }
    if (candidates.length === 1) return candidates[0].id;
    return null;
  }

  cleanupConversation(convId) {
    if (!convId) return;
    try {
      fs.rmSync(path.join(store.CONTEXT_DIR, String(convId)), {
        recursive: true,
        force: true,
      });
    } catch {}
  }

  getReadyConfig() {
    return {
      minWarmupMs: 2800,
      isReady: (snapshot, session) => {
        if (session && session.agyAgentState === 'idle') return true;
        const tail = stripAnsi(snapshot || '').slice(-2000);
        if (!tail) return false;
        if (READY_NEGATIVE_RE.test(tail)) return false;
        return READY_POSITIVE_RE.test(tail);
      },
    };
  }

  formatHandoffInput(payload) {
    if (String(payload || '').includes('\n')) {
      return [
        { data: `\x1b[200~${payload}\x1b[201~`, delayMs: 0 },
        { data: '\r', delayMs: 60 },
        ...(process.platform === 'win32'
          ? [{ data: '\r', delayMs: 120, retryOnlyIfNotRunning: true }]
          : []),
      ];
    }
    return [
      { data: `${payload}\r`, delayMs: 0 },
      ...(process.platform === 'win32'
        ? [{ data: '\r', delayMs: 100, retryOnlyIfNotRunning: true }]
        : []),
    ];
  }

  /**
   * Antigravity CLI 不识别 @ 前缀（会打开文件搜索并吞掉回车），只接受绝对路径。
   * 粘贴块末尾保留一个空格，方便用户紧接着输入提示词；多张图分步粘贴（延迟 80ms）。
   */
  formatImageInput(filePaths, ctx) {
    const list = Array.isArray(filePaths) ? filePaths : [filePaths];
    return list
      .filter((filePath) => filePath != null && String(filePath).trim())
      .map((filePath, idx) => {
        const resolved = path.resolve(String(filePath));
        const quoted = /\s/.test(resolved) ? `"${resolved}"` : resolved;
        return {
          data: `\x1b[200~${quoted} \x1b[201~`,
          delayMs: idx === 0 ? 0 : 80,
        };
      });
  }

  matchesAuthError(data) {
    return AUTH_ERROR_RE.test(stripAnsi(data || ''));
  }

  getAuthNotice() {
    return 'Antigravity CLI 鉴权失败或未登录：请在终端内完成 Google 登录，或在 ~/.gemini/antigravity-cli/settings.json 检查认证配置。';
  }
}

module.exports = { AgySessionStrategy };
