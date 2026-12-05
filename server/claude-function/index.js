const crypto = require('crypto');
const { BaseCliProvider } = require('../cli/BaseCliProvider');
const { ClaudeDetector } = require('./detector');
const { ClaudeSessionStrategy } = require('./session');
const { ClaudeTranscriptStore } = require('./transcript');
const { ClaudeHeadlessRunner } = require('./headless');

/**
 * Claude Code provider：组合探测、会话策略、transcript 读取与无头调用四个模块，
 * 对外暴露与 BaseCliProvider 一致的标准接口。
 */
class ClaudeProvider extends BaseCliProvider {
  constructor() {
    super({ id: 'claude', label: 'Claude Code', shortLabel: 'CC' });
    this.detector = new ClaudeDetector();
    this.session = new ClaudeSessionStrategy();
    this.transcript = new ClaudeTranscriptStore();
    this.headless = new ClaudeHeadlessRunner(this.detector);
  }

  getCliOverride(settings = {}) {
    return settings?.claudeCli || '';
  }

  getModel(settings = {}) {
    return settings?.model || '';
  }

  createInitialSessionId() {
    return crypto.randomUUID();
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

  projectKey(cwd) {
    return this.detector.projectKey(cwd);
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
    this.transcript.invalidateCache(sessionId);
  }

  cleanupConversation(convId) {
    this.session.cleanupConversation(convId);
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

module.exports = { ClaudeProvider, provider: new ClaudeProvider() };
