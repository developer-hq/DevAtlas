const { BaseCliProvider } = require('../cli/BaseCliProvider');
const { AgyDetector } = require('./detector');
const { AgySessionStrategy } = require('./session');
const { AgyTranscriptStore } = require('./transcript');
const { AgyHeadlessRunner } = require('./headless');

class AgyProvider extends BaseCliProvider {
  constructor() {
    super({ id: 'agy', label: 'Antigravity CLI', shortLabel: 'AGY' });
    this.detector = new AgyDetector();
    this.transcript = new AgyTranscriptStore();
    this.session = new AgySessionStrategy({
      detector: this.detector,
      transcript: this.transcript,
    });
    this.headless = new AgyHeadlessRunner({ detector: this.detector });
  }

  getCliOverride(settings = {}) {
    return settings?.agyCli || '';
  }

  getModel(settings = {}) {
    return settings?.agyModel || '';
  }

  resolveCli(override) {
    return this.detector.resolveCli(override);
  }

  detect(override) {
    return this.detector.detect(override);
  }

  clearCache() {
    super.clearCache();
    this.detector.clearCache();
  }

  isTrusted(cwd) {
    return this.detector.isTrusted(cwd);
  }

  ensureTrust(cwd) {
    return this.detector.ensureTrust(cwd);
  }

  ensureNotifyHook() {
    return this.detector.ensureNotifyHook();
  }

  createInitialSessionId() {
    return '';
  }

  buildStartSpec(params) {
    return this.session.buildStartSpec(params);
  }

  onPtyData(ctx) {
    return this.session.onPtyData(ctx);
  }

  discoverSession(ctx) {
    return this.session.discoverSession(ctx);
  }

  cleanupConversation(convId) {
    this.session.cleanupConversation(convId);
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
    super.invalidateSessionCache(sessionId);
    this.transcript.invalidate(sessionId);
  }

  async runHeadless(prompt, settings, options = {}) {
    return this.headless.run(prompt, settings, options);
  }

  extractResult(raw) {
    return this.headless.extractResult(raw);
  }
}

module.exports = { AgyProvider, provider: new AgyProvider() };
