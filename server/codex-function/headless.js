const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const MAX_OUTPUT = 4 * 1024 * 1024;
const AUTH_RE =
  /401\s+Unauthorized|incorrect api key|invalid_api_key|authentication failed|not logged in|no codex credentials|sign in with chatgpt|please run [`'"]?codex login/i;

function brief(value, max = 500) {
  const text = String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function eventText(item) {
  if (!item || typeof item !== 'object') return '';
  if (typeof item.text === 'string') return item.text;
  if (!Array.isArray(item.content)) return '';
  const parts = [];
  for (const part of item.content) {
    if (typeof part === 'string') parts.push(part);
    else if (part && typeof part.text === 'string') parts.push(part.text);
  }
  return parts.join('\n');
}

function parseEvents(stdout) {
  const events = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    try {
      events.push(JSON.parse(text));
    } catch {}
  }
  return events;
}

/**
 * Codex CLI 0.173.0+ 无头调用：`codex exec --ephemeral --json ... -`。
 * prompt 走 stdin，绕过 Windows 32KB 命令行限制。
 */
class CodexHeadlessRunner {
  constructor(detector) {
    // 兼容 new CodexHeadlessRunner(detector) 与 ({ detector }) 两种写法。
    this.detector = detector && detector.detector ? detector.detector : detector || null;
  }

  _killTree(child) {
    if (!child || !child.pid) return;
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } else {
        child.kill('SIGKILL');
      }
    } catch {}
  }

  run(prompt, settings = {}, { cwd, timeoutMs = 120000 } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.detector) return reject(new Error('Codex 探测器未初始化'));
      const info = this.detector.detect(settings && settings.codexCli);
      if (!info.found) return reject(new Error(info.hint || '未找到 Codex CLI'));

      const tmpOut = path.join(os.tmpdir(), `devatlas-codex-${crypto.randomUUID()}.txt`);
      const rest = [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
        '--json',
        '--color',
        'never',
        '-s',
        'read-only',
        '-o',
        tmpOut,
        '-c',
        'check_for_update_on_startup=false',
        '-c',
        'developer_instructions="You are a pure text/JSON generator. Do NOT call any tools, shell commands, or read files. Answer directly from the prompt."',
      ];
      if (cwd) rest.push('-C', cwd);
      if (settings && settings.codexModel) rest.push('-m', settings.codexModel);
      // `-` 让 codex 从 stdin 读取 prompt。
      rest.push('-');

      const useNode = /\.js$/i.test(info.cli);
      const file = useNode ? process.execPath : info.cli;
      const args = useNode ? [info.cli, ...rest] : rest;

      let child = null;
      try {
        child = spawn(file, args, {
          env: { ...process.env },
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (error) {
        try {
          fs.unlinkSync(tmpOut);
        } catch {}
        return reject(error);
      }

      let stdout = '';
      let stderr = '';
      let settled = false;
      let timer = null;

      const cleanup = () => {
        try {
          fs.unlinkSync(tmpOut);
        } catch {}
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        cleanup();
        reject(error);
      };

      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this._killTree(child);
        cleanup();
        reject(new Error(`Codex 生成超时（${Math.round(timeoutMs / 1000)}s）`));
      }, timeoutMs);

      child.on('error', (error) => fail(error));

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        if (stdout.length > MAX_OUTPUT) stdout = stdout.slice(-MAX_OUTPUT);
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
        if (stderr.length > MAX_OUTPUT) stderr = stderr.slice(-MAX_OUTPUT);
      });

      try {
        child.stdin.on('error', () => {});
        child.stdin.write(String(prompt == null ? '' : prompt));
        child.stdin.end();
      } catch {}

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);

        if (code !== 0) {
          const events = parseEvents(stdout);
          let detail = '';
          for (const event of events) {
            if (!event || typeof event !== 'object') continue;
            if (event.type === 'turn.failed') {
              detail =
                (event.error && (event.error.message || event.error.type)) ||
                event.message ||
                detail;
            } else if (event.type === 'error') {
              detail = event.message || detail;
            }
          }
          if (!detail) detail = stderr;
          cleanup();
          if (AUTH_RE.test(`${stdout}\n${stderr}`)) {
            return reject(
              new Error(
                'Codex 鉴权失败：请运行 codex login 重新登录，或检查 OPENAI_API_KEY / ~/.codex/auth.json 配置。'
              )
            );
          }
          const briefDetail = brief(detail, 500);
          return reject(
            new Error(
              `Codex 生成失败（退出码 ${code}）${briefDetail ? `：${briefDetail}` : ''}`
            )
          );
        }

        let output = '';
        try {
          const stat = fs.statSync(tmpOut);
          if (stat.size > 0) output = fs.readFileSync(tmpOut, 'utf8');
        } catch {}
        if (!output.trim()) output = stdout;
        cleanup();
        try {
          resolve(this.extractResult(output));
        } catch (error) {
          reject(error);
        }
      });
    });
  }

  extractResult(output) {
    const raw = String(output == null ? '' : output).trim();
    if (!raw) return '';
    if (raw.includes('{')) {
      let last = '';
      for (const event of parseEvents(raw)) {
        if (
          event &&
          event.type === 'item.completed' &&
          event.item &&
          String(event.item.type || '').toLowerCase() === 'agent_message'
        ) {
          const text = eventText(event.item);
          if (text) last = text;
        }
      }
      if (last) return last.trim();
    }
    return raw;
  }
}

module.exports = { CodexHeadlessRunner };
