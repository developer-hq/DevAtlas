const fs = require('fs');
const path = require('path');

// ---------------- 共享工具函数 ----------------

function stripAnsi(text) {
  return String(text || '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') // CSI
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // OSC
    .replace(/\x1b[@-_]/g, ''); // 其他单字符转义序列
}

function normalizePathKey(value) {
  const resolved = path.resolve(String(value || '.'));
  let normalized = resolved.replace(/\\/g, '/');
  // 根路径（`/` 或 `C:/`）保留尾部斜杠，其余路径去重。
  if (!/^([A-Za-z]:)?\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, '');
  }
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function cleanText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function readFileStat(file) {
  try {
    const stat = fs.statSync(file);
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return null;
  }
}

function atomicWriteFile(file, content, { backup = false, mode = null } = {}) {
  const target = path.resolve(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (backup && fs.existsSync(target)) {
    const backupFile = `${target}.devatlas-backup`;
    if (!fs.existsSync(backupFile)) {
      try {
        fs.copyFileSync(target, backupFile);
      } catch {}
    }
  }
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, mode == null ? 'utf8' : { encoding: 'utf8', mode });
  if (mode != null && process.platform !== 'win32') {
    try {
      fs.chmodSync(tmp, mode);
    } catch {}
  }
  try {
    fs.renameSync(tmp, target);
  } catch {
    // Windows 上文件被占用时 rename 可能失败，降级为覆盖写并清理临时文件。
    fs.writeFileSync(target, content, 'utf8');
    try {
      fs.unlinkSync(tmp);
    } catch {}
  }
}

// ---------------- 抽象基类 ----------------

class BaseCliProvider {
  constructor({ id = '', label = '', shortLabel = '', isAiCli = true } = {}) {
    this.id = id;
    this.label = label;
    this.shortLabel = shortLabel;
    // 非 AI 的 provider（如 Bash 终端）标记为 false，用于跳过命名/总结/上下文注入等 AI 流程。
    this.isAiCli = isAiCli !== false;
    this._detectCache = { key: '', value: null };
    this._transcriptCache = new Map();
  }

  getCliOverride(settings = {}) {
    return '';
  }

  getModel(settings = {}) {
    return '';
  }

  resolveCli(override) {
    throw new Error(`${this.id}: resolveCli not implemented`);
  }

  detect(override) {
    throw new Error(`${this.id}: detect not implemented`);
  }

  clearCache() {
    this._detectCache = { key: '', value: null };
  }

  isTrusted(cwd) {
    return true;
  }

  ensureTrust(cwd) {
    return { changed: false, reason: 'not-required' };
  }

  // 可选：注册 CLI 级通知 hook。默认由各 CLI 自行决定，基类不做任何事。
  ensureNotifyHook() {
    return { changed: false, reason: 'session-scoped' };
  }

  createInitialSessionId() {
    return '';
  }

  // 返回 { file, args, env, meta }。
  buildStartSpec(params) {
    throw new Error(`${this.id}: buildStartSpec not implemented`);
  }

  onPtyData(ctx) {
    return undefined;
  }

  discoverSession(ctx) {
    return null;
  }

  cleanupConversation(convId) {}

  getReadyConfig() {
    return { minWarmupMs: 2200, isReady: () => true };
  }

  formatHandoffInput(payload) {
    const steps = [{ data: `${payload}\r`, delayMs: 0 }];
    if (process.platform === 'win32') {
      steps.push({ data: '\r', delayMs: 80, retryOnlyIfNotRunning: true });
    }
    return steps;
  }

  // AI CLI 支持把图片作为原生附件注入；Bash 终端不支持。
  supportsImages() {
    return this.isAiCli !== false;
  }

  // AI CLI 只识别绝对路径；含空格的路径必须用双引号包裹。
  quoteImagePath(filePath) {
    const resolved = path.resolve(String(filePath == null ? '' : filePath));
    return /\s/.test(resolved) ? `"${resolved}"` : resolved;
  }

  /**
   * 把图片路径格式化为括号粘贴（Bracketed Paste）输入块。
   * 每张图单独一步，第一步不延迟，后续步骤延迟 120ms，让 CLI 依次识别
   * 为 [Image #1]、[Image #2]…；绝不追加回车，避免误发送。
   */
  formatImageInput(filePaths, options = {}) {
    if (!this.supportsImages()) return [];
    const list = Array.isArray(filePaths) ? filePaths : [filePaths];
    return list
      .filter((filePath) => filePath != null && String(filePath).trim())
      .map((filePath, idx) => ({
        data: `\x1b[200~${this.quoteImagePath(filePath)}\x1b[201~`,
        delayMs: idx === 0 ? 0 : 120,
      }));
  }

  matchesAuthError(data) {
    return false;
  }

  getAuthNotice() {
    return `${this.label} 鉴权失败，请检查登录状态或 API 配置。`;
  }

  sessionExists(cwd, sessionId) {
    return false;
  }

  sessionFile(cwd, sessionId) {
    return null;
  }

  readTranscript(cwd, sessionId, maxChars = 16000) {
    return { user: '', assistant: '', found: false };
  }

  firstUserMessage(cwd, sessionId, maxChars = 600) {
    return { text: '', found: false, at: null };
  }

  // 最近一轮真实用户输入与助手回复，供通知/hook 使用。
  latestTurn(cwd, sessionId, maxChars = 6000) {
    return { lastUserPrompt: '', lastAssistantMessage: '', found: false, at: null };
  }

  invalidateSessionCache(sessionId) {
    if (sessionId) this._transcriptCache.delete(sessionId);
    else this._transcriptCache.clear();
  }

  async runHeadless(prompt, settings, options = {}) {
    throw new Error(`${this.id}: runHeadless not implemented`);
  }

  extractResult(raw) {
    return String(raw || '').trim();
  }
}

module.exports = {
  BaseCliProvider,
  stripAnsi,
  normalizePathKey,
  cleanText,
  readFileStat,
  atomicWriteFile,
};
