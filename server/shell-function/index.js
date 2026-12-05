const { BaseCliProvider } = require('../cli/BaseCliProvider');
const { ShellDetector } = require('./detector');
const { ShellSessionStrategy } = require('./session');

class ShellProvider extends BaseCliProvider {
  constructor() {
    super({ id: 'shell', label: 'Bash 终端', shortLabel: 'SH', isAiCli: false });
    this.detector = new ShellDetector();
    this.session = new ShellSessionStrategy();
  }

  getCliOverride(settings = {}) {
    const env = String(process.env.DEVATLAS_SHELL_PATH || '').trim();
    if (env) return env;
    return String(settings?.shellCli || '').trim();
  }

  getModel() {
    return '';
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

  isTrusted() {
    return this.detector.isTrusted();
  }

  ensureTrust() {
    return this.detector.ensureTrust();
  }

  createInitialSessionId() {
    return '';
  }

  buildStartSpec(params) {
    return this.session.buildStartSpec(params);
  }

  getReadyConfig() {
    return this.session.getReadyConfig();
  }

  // Bash 终端不支持图片上传（继承自 isAiCli: false，此处显式声明以便阅读）。
  supportsImages() {
    return false;
  }

  formatImageInput() {
    return [];
  }

  matchesAuthError() {
    return this.session.matchesAuthError();
  }

  async runHeadless() {
    throw new Error(
      'Bash 终端不支持 AI 生成，请先安装 Claude Code、Antigravity 或 Codex CLI 之一。'
    );
  }
}

module.exports = { ShellProvider, provider: new ShellProvider() };
