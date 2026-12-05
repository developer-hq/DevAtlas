const { BaseCliProvider } = require('../cli/BaseCliProvider');
const { CodexDetector } = require('./detector');
const { CodexSessionStrategy } = require('./session');
const { CodexTranscriptStore } = require('./transcript');
const { CodexHeadlessRunner } = require('./headless');

/**
 * OpenAI Codex CLI (0.173.0+) provider：组合探测、会话策略、transcript 读取与无头调用，
 * 对外暴露与 BaseCliProvider 一致的标准接口。
 */
class CodexProvider extends BaseCliProvider {
  constructor() {
    super({ id: 'codex', label: 'Codex CLI', shortLabel: 'CDX' });
    this.detector = new CodexDetector();
    this.session = new CodexSessionStrategy();
    this.transcript = new CodexTranscriptStore(this.detector);
    this.headless = new CodexHeadlessRunner(this.detector);
  }

  getCliOverride(settings = {}) {
    return settings?.codexCli || '';
  }

  getModel(settings = {}) {
    return settings?.codexModel || '';
  }

  createInitialSessionId() {
    return '';
  }

  // ---------------- 探测 / 信任 ----------------

  resolveCli(override) {
    return this.detector.resolveCli(override);
  }

  detect(override) {
    return this.detector.detect(override);
  }

  clearCache() {
    super.clearCache();
    this.detector.clearCache();
    this.transcript.invalidateCache();
  }

  ensureTrust(cwd) {
    return this.detector.ensureTrust(cwd);
  }

  isTrusted(cwd) {
    return this.detector.isTrusted(cwd);
  }

  // ---------------- Transcript ----------------

  sessionExists(cwd, sessionId) {
    return this.transcript.sessionExists(cwd, sessionId);
  }

  sessionFile(cwd, sessionId) {
    return this.transcript.sessionFile(cwd, sessionId);
  }

  discoverSession(ctx) {
    return this.transcript.discoverSession(ctx);
  }

  readTranscript(cwd, sessionId, maxChars = 16000) {
    return this.transcript.readTranscript(cwd, sessionId, maxChars);
  }

  firstUserMessage(cwd, sessionId, maxChars = 600) {
    return this.transcript.firstUserMessage(cwd, sessionId, maxChars);
  }

  latestTurn(cwd, sessionId, maxChars = 6000) {
    return this.transcript.latestTurn(cwd, sessionId, maxChars);
  }

  invalidateSessionCache(sessionId) {
    super.invalidateSessionCache(sessionId);
    this.transcript.invalidateCache(sessionId);
  }

  // ---------------- 会话策略 ----------------

  buildStartSpec(params = {}) {
    return this.session.buildStartSpec(params);
  }

  getReadyConfig() {
    return this.session.getReadyConfig();
  }

  formatHandoffInput(payload) {
    return this.session.formatHandoffInput(payload);
  }

  formatImageInput(filePaths, ctx) {
    return this.session.formatImageInput(filePaths, ctx);
  }

  matchesAuthError(data) {
    return this.session.matchesAuthError(data);
  }

  getAuthNotice() {
    return this.session.getAuthNotice();
  }

  // ---------------- 无头调用 ----------------

  runHeadless(prompt, settings, options = {}) {
    return this.headless.run(prompt, settings, options);
  }

  extractResult(raw) {
    return this.headless.extractResult(raw);
  }
}

module.exports = { CodexProvider, provider: new CodexProvider() };
