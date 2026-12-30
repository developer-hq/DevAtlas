const fs = require('fs');
const path = require('path');
const store = require('../store');
const skills = require('../skills');
const {
  stripAnsi,
  cleanText,
  readFileStat,
  normalizePathKey,
} = require('../cli/BaseCliProvider');
const { AgyDetector, agyHome } = require('./detector');
const { AgyTranscriptStore } = require('./transcript');
const {
  resolveUnpackedPath,
  resolveNodeExecutable,
  usesElectronAsNode,
} = require('../runtime-paths');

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

  stageMountedSkills(ctxDir, node, cwd) {
    const skillsStageRoot = path.join(ctxDir, '.agents', 'skills');
    try {
      fs.rmSync(skillsStageRoot, { recursive: true, force: true });
    } catch {}
    const selectors = Array.isArray(node?.skills) ? node.skills : [];
    if (!selectors.length) return [];
    const resolved = skills.resolveNodeSkills(selectors, { projectRoot: cwd });
    const valid = resolved.filter((s) => !s.missing && s.skillDir && fs.existsSync(s.skillDir));
    if (!valid.length) return [];
    fs.mkdirSync(skillsStageRoot, { recursive: true });
    const staged = [];
    for (const item of valid) {
      const folder = String(item.folderName || item.name || '').replace(/[\\/:*?"<>|]/g, '_');
      if (!folder) continue;
      const dst = path.join(skillsStageRoot, folder);
      if (fs.existsSync(dst)) continue;
      try {
        fs.symlinkSync(
          path.resolve(item.skillDir),
          dst,
          process.platform === 'win32' ? 'junction' : 'dir'
        );
        staged.push(item.id);
      } catch {
        try {
          fs.cpSync(path.resolve(item.skillDir), dst, { recursive: true });
          staged.push(item.id);
        } catch {}
      }
    }
    return staged;
  }

  buildSessionSettings({ conv, cwd, settings = {} }) {
    const ctxDir = this.contextDir(conv);
    const bridgeFile = resolveUnpackedPath('server', 'agy-function', 'title-bridge.js');
    const nodeExec = resolveNodeExecutable();
    const projectRoot = store.get()?.project?.root ? path.resolve(store.get().project.root) : '';
    const resolvedCwd = path.resolve(cwd || '.');
    const sessionSettings = {
      altScreenMode: 'never',
      clearScrollbackOnResize: false,
      showTips: false,
      showFeedbackSurvey: false,
      title: {
        type: 'command',
        enabled: true,
        command: `"${nodeExec}" "${bridgeFile}" "${conv?.id || ''}"`,
      },
      permissions: {
        deny: [
          `write_file(${slashPath(ctxDir)}/**)`,
          `write_file(${slashPath(ctxDir)}/*)`,
        ],
      },
    };
    if (settings.autoTrust !== false) {
      sessionSettings.trustedWorkspaces = [
        ...new Set([projectRoot, resolvedCwd, ctxDir].filter(Boolean)),
      ];
    }
    const permMode = settings.permissionMode || 'auto';
    if (settings.skipPermissions || permMode === 'bypassPermissions') {
      sessionSettings.artifactReviewPolicy = 'always-proceed';
      sessionSettings.toolPermission = 'always-proceed';
      sessionSettings.allowNonWorkspaceAccess = true;
    } else if (permMode === 'default') {
      sessionSettings.agentMode = '';
      sessionSettings.toolPermission = 'request-review';
    } else if (permMode === 'auto' || permMode === 'acceptEdits' || permMode === 'dontAsk') {
      // 默认允许各子目录 Agent 自主执行命令与跨目录协作，不再每次手动点确认。
      sessionSettings.artifactReviewPolicy = 'always-proceed';
      sessionSettings.toolPermission = 'always-proceed';
      sessionSettings.allowNonWorkspaceAccess = true;
    }
    return sessionSettings;
  }

  resolveRoleProfile(settings = {}, agentRole = 'worker') {
    const role = agentRole === 'intake' || agentRole === 'master' ? agentRole : 'worker';
    const validEfforts = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
    const pickEffort = (val, fallback) => {
      const s = String(val || '').trim().toLowerCase();
      return validEfforts.has(s) ? s : fallback;
    };
    const sharedModel = String(settings.agyModel || '').trim();
    if (role === 'intake') {
      return {
        model: String(settings.agyIntakeModel || '').trim() || 'gemini-helium-low',
        effort: pickEffort(settings.intakeEffort, 'low'),
      };
    }
    if (role === 'master') {
      return {
        model: String(settings.agyMasterModel || '').trim() || sharedModel || 'gemini-4-neon-high',
        effort: pickEffort(settings.masterEffort, 'high'),
      };
    }
    return {
      model: String(settings.agyWorkerModel || '').trim() || sharedModel || 'gemini-4-neon-medium',
      effort: pickEffort(settings.workerEffort, 'medium'),
    };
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
    agentRole = 'worker',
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
    const stagedSkills = this.stageMountedSkills(ctxDir, node, cwd);

    const args = [];
    if (resume && conv?.sessionId) {
      args.push('--conversation', conv.sessionId);
    }
    args.push('--add-dir', ctxDir);
    const projectRoot = store.get()?.project?.root ? path.resolve(store.get().project.root) : '';
    if (projectRoot && normalizePathKey(projectRoot) !== normalizePathKey(cwd || '.')) {
      args.push('--add-dir', projectRoot);
    }
    args.push('--settings', settingsFile);
    const profile = this.resolveRoleProfile(settings, agentRole);
    if (profile.model) args.push('--model', profile.model);
    if (profile.effort) args.push('--effort', profile.effort);
    const permMode = settings.permissionMode || 'auto';
    if (settings.skipPermissions || permMode === 'bypassPermissions') {
      args.push('--dangerously-skip-permissions');
    } else if (permMode === 'acceptEdits') {
      args.push('--mode', 'accept-edits');
    } else if (permMode === 'auto' || permMode === 'dontAsk') {
      args.push('--mode', 'auto');
    } else if (permMode === 'plan') {
      args.push('--mode', 'plan');
    }

    const env = {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      FORCE_COLOR: '1',
    };
    if (usesElectronAsNode(resolveNodeExecutable())) {
      env.ELECTRON_RUN_AS_NODE = '1';
    }
    delete env.NO_COLOR;
    env.DEVATLAS_SERVER =
      process.env.DEVATLAS_SERVER ||
      `http://127.0.0.1:${process.env.PORT || 5178}`;
    env.DEVATLAS_CONV_ID = String(conv?.id || '');
    env.DEVATLAS_CLI_TYPE = 'agy';
    env.DEVATLAS_NODE_ID = node?.id ? String(node.id) : '';
    env.DEVATLAS_NODE_SKILLS = JSON.stringify(Array.isArray(node?.skills) ? node.skills : []);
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
        stagedSkills,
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
      minWarmupMs: 900,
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
    const text = String(payload == null ? '' : payload);
    if (text.includes('\n')) {
      const firstDelay = text.length > 400 ? 300 : 200;
      return [
        { data: `\x1b[200~${text}\x1b[201~`, delayMs: 0 },
        { data: '\r', delayMs: firstDelay, retryOnlyIfNotRunning: false },
        { data: '\r', delayMs: firstDelay + 420, retryOnlyIfNotRunning: false },
      ];
    }
    return [
      { data: `${text}\r`, delayMs: 0 },
      { data: '\r', delayMs: 180, retryOnlyIfNotRunning: false },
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
