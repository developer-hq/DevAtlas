const { spawn } = require('child_process');

const MAX_OUTPUT = 2 * 1024 * 1024;
const AUTH_RE = /身份验证失败|authentication|401|invalid api key/i;

function brief(value, max = 200) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Claude Code 无头（headless）调用：`claude -p ... --output-format json`。
 * 完整保留 server/ai.js 中 runClaude 的超时、输出上限与错误信息行为。
 */
class ClaudeHeadlessRunner {
  constructor(detector) {
    this.detector = detector;
  }

  run(prompt, settings = {}, { timeoutMs = 120000 } = {}) {
    return new Promise((resolve, reject) => {
      const info = this.detector.detect(settings.claudeCli);
      if (!info.found) return reject(new Error(info.hint || '未找到 Claude Code CLI'));
      const useNode = info.cli.endsWith('.js');
      const file = useNode ? process.execPath : info.cli;
      const args = useNode ? [info.cli] : [];
      args.push('-p', prompt, '--output-format', 'json', '--tools', '', '--no-session-persistence');
      if (settings.model) args.push('--model', settings.model);

      const env = { ...process.env };
      delete env.NO_COLOR;
      delete env.CLAUDE_CODE_ENTRYPOINT;
      const child = spawn(file, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          if (process.platform === 'win32') {
            spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
          } else {
            child.kill('SIGKILL');
          }
        } catch {}
        reject(new Error(`AI 生成超时（${Math.round(timeoutMs / 1000)}s）`));
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        if (stdout.length > MAX_OUTPUT) {
          try {
            child.kill();
          } catch {}
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          const detail = brief(stderr || stdout, 500);
          const auth = AUTH_RE.test(`${stderr}\n${stdout}`);
          return reject(
            new Error(
              auth
                ? 'Claude Code 鉴权失败，请检查 ~/.claude/settings.json 里的 ANTHROPIC_AUTH_TOKEN'
                : `Claude Code 生成失败（退出码 ${code}）${detail ? `：${detail}` : ''}`
            )
          );
        }
        resolve(stdout);
      });
    });
  }

  extractResult(output) {
    const raw = String(output || '').trim();
    try {
      const envelope = JSON.parse(raw);
      if (envelope && typeof envelope === 'object' && typeof envelope.result === 'string') {
        return envelope.result;
      }
    } catch {}
    return raw;
  }
}

module.exports = { ClaudeHeadlessRunner };
