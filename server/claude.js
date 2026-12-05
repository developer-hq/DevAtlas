// 兼容层：claude 相关实现已迁移到 ./claude-function。
// 旧调用方（pty.js / ai.js / handoff.js / naming.js / summary.js / index.js）继续使用同名函数。
const { provider } = require('./claude-function');

module.exports = {
  resolveCli: (override) => provider.resolveCli(override),
  detect: (override) => provider.detect(override),
  ensureTrust: (cwd) => provider.ensureTrust(cwd),
  isTrusted: (cwd) => provider.isTrusted(cwd),
  clearCache: () => provider.clearCache(),
  sessionExists: (cwd, sessionId) => provider.sessionExists(cwd, sessionId),
  sessionFile: (cwd, sessionId) => provider.sessionFile(cwd, sessionId),
  readTranscript: (cwd, sessionId, maxChars) => provider.readTranscript(cwd, sessionId, maxChars),
  firstUserMessage: (cwd, sessionId, maxChars) => provider.firstUserMessage(cwd, sessionId, maxChars),
  projectKey: (cwd) => provider.projectKey(cwd),
};
