const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const store = require('../store');
const { atomicWriteFile } = require('../cli/BaseCliProvider');
const { AgyDetector } = require('./detector');
const { resolveNodeExecutable, withNodeSpawnEnv } = require('../runtime-paths');

const HEADLESS_SETTINGS = {
  permissions: {
    deny: [
      'command(*)',
      'write_file(*)',
      'read_file(*)',
      'read_url(*)',
      'execute_url(*)',
      'mcp(*)',
    ],
  },
};

class AgyHeadlessRunner {
  constructor({ detector } = {}) {
    this.detector = detector || new AgyDetector();
  }

  get _settingsPath() {
    return path.join(store.CONTEXT_DIR, '.agy-headless-settings.json');
  }

  get _cwdPath() {
    return path.join(store.DATA_DIR, '.agy-headless-cwd');
  }

  headlessSettingsPath() {
    return this._settingsPath;
  }

  neutralCwd() {
    return this._cwdPath;
  }

  ensureSettings() {
    const desired = JSON.stringify(HEADLESS_SETTINGS, null, 2);
    let current = '';
    try {
      current = fs.readFileSync(this._settingsPath, 'utf8');
    } catch {}
    if (current !== desired) {
      atomicWriteFile(this._settingsPath, desired, { backup: false, mode: 0o600 });
    }
    return this._settingsPath;
  }

  ensureCwd() {
    // 中性空目录：避免拾取目标仓库的 AGENTS.md，也避免污染 last_conversations.json[projectRoot]。
    fs.mkdirSync(this._cwdPath, { recursive: true });
    return this._cwdPath;
  }

  buildArgs(prompt, settings, timeoutMs) {
    const args = [
      '-p',
      prompt,
      '--output-format',
      'json',
      '--disable-slash-commands',
      '--print-timeout',
      `${Math.max(10, Math.ceil(timeoutMs / 1000))}s`,
      '--settings',
      this.ensureSettings(),
    ];
    const model = String(settings?.agyModel || '').trim();
    if (model) args.push('--model', model);
    return args;
  }

  cleanupConversation(cli, conversationId) {
    if (!conversationId) return;
    try {
      const useNode = /\.js$/i.test(String(cli || ''));
      const nodeExec = useNode ? resolveNodeExecutable() : null;
      const command = useNode ? nodeExec : cli;
      const cmdArgs = useNode
        ? [cli, 'conversations', 'clean', '--yes', String(conversationId)]
        : ['conversations', 'clean', '--yes', String(conversationId)];
      const child = spawn(command, cmdArgs, {
        windowsHide: true,
        stdio: 'ignore',
        env: useNode ? withNodeSpawnEnv(process.env, nodeExec) : process.env,
      });
      if (child && typeof child.on === 'function') child.on('error', () => {});
      if (child && typeof child.unref === 'function') child.unref();
    } catch {}
  }

  run(prompt, settings, { timeoutMs = 120000 } = {}) {
    return new Promise((resolve, reject) => {
      const info = this.detector.detect(settings?.agyCli);
      if (!info.found || !info.cli) {
        reject(new Error(info.hint || '未找到 Antigravity CLI (agy)。'));
        return;
      }
      const cwd = this.ensureCwd();
      const args = this.buildArgs(String(prompt ?? ''), settings, timeoutMs);
      const useNode = /\.js$/i.test(String(info.cli || ''));
      const nodeExec = useNode ? resolveNodeExecutable() : null;
      const command = useNode ? nodeExec : info.cli;
      const cmdArgs = useNode ? [info.cli, ...args] : args;
      let child;
      try {
        child = spawn(command, cmdArgs, {
          cwd,
          env: useNode ? withNodeSpawnEnv(process.env, nodeExec) : process.env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        reject(error);
        return;
      }
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {}
        finish(reject, new Error(`Antigravity CLI 执行超时（${timeoutMs}ms）`));
      }, Math.max(1000, timeoutMs));
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('error', (error) => finish(reject, error));
      child.on('close', (code) => {
        if (code !== 0) {
          finish(
            reject,
            new Error(
              String(stderr || '').trim() ||
                `Antigravity CLI 退出码 ${code == null ? 'null' : code}`
            )
          );
          return;
        }
        let envelope = null;
        try {
          envelope = JSON.parse(String(stdout || '').trim());
        } catch {}
        if (envelope && typeof envelope === 'object') {
          if (envelope.status && envelope.status !== 'SUCCESS') {
            finish(
              reject,
              new Error(envelope.error || 'Antigravity CLI 执行失败')
            );
            return;
          }
          this.cleanupConversation(info.cli, envelope.conversation_id);
        }
        finish(resolve, stdout);
      });
    });
  }

  extractResult(output) {
    const raw = String(output ?? '').trim();
    if (!raw) return '';
    let envelope;
    try {
      envelope = JSON.parse(raw);
    } catch {
      return raw;
    }
    if (!envelope || typeof envelope !== 'object') return raw;
    if (envelope.response != null) return String(envelope.response);
    if (envelope.structured_output && typeof envelope.structured_output === 'object') {
      return JSON.stringify(envelope.structured_output);
    }
    if (envelope.result != null) {
      return typeof envelope.result === 'string'
        ? envelope.result
        : JSON.stringify(envelope.result);
    }
    return raw;
  }
}

module.exports = { AgyHeadlessRunner };
