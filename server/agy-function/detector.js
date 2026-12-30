const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  normalizePathKey,
  atomicWriteFile,
  readFileStat,
} = require('../cli/BaseCliProvider');
const { getLiveSystemPath } = require('../remote-env');
const { resolveUnpackedPath, resolveNodeExecutable } = require('../runtime-paths');

const INSTALL_HINT_WIN =
  '未找到 Antigravity CLI (agy)。请先安装：irm https://antigravity.google/cli/install.ps1 | iex';
const INSTALL_HINT_POSIX =
  '未找到 Antigravity CLI (agy)。请先安装：curl -fsSL https://antigravity.google/cli/install.sh | bash';

function agyHome() {
  return path.join(os.homedir(), '.gemini', 'antigravity-cli');
}

function settingsPath() {
  return path.join(agyHome(), 'settings.json');
}

// Antigravity CLI 官方的全局 hooks 文件：agy 不会从 settings.json / --add-dir 读取 hooks。
function hooksPath() {
  return path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
}

const NOTIFY_HOOK_KEY = 'devatlas-notify';

function collectStopCommands(entry) {
  const commands = [];
  const groups = entry && Array.isArray(entry.Stop) ? entry.Stop : [];
  for (const group of groups) {
    const list = group && Array.isArray(group.hooks) ? group.hooks : [];
    for (const hook of list) {
      if (hook && typeof hook.command === 'string') commands.push(hook.command);
    }
  }
  return commands;
}

function installHint() {
  return process.platform === 'win32' ? INSTALL_HINT_WIN : INSTALL_HINT_POSIX;
}

function isUsableBinary(file) {
  if (!file) return false;
  const ext = path.extname(file).toLowerCase();
  // `where agy` 在 Windows 上常见 .ps1/.cmd shim，这些不是原生二进制，不能直接交给 PTY。
  if (ext === '.ps1' || ext === '.cmd' || ext === '.bat') return false;
  if (process.platform === 'win32' && ext && ext !== '.exe') return false;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

class AgyDetector {
  constructor() {
    this._cache = { key: '', value: null };
  }

  agyHome() {
    return agyHome();
  }

  settingsPath() {
    return settingsPath();
  }

  candidates() {
    const list = [];
    for (const key of ['AGY_CLI_PATH', 'ANTIGRAVITY_CLI_PATH', 'AGY_CLI']) {
      const value = process.env[key];
      if (typeof value === 'string' && value.trim()) {
        list.push(path.resolve(value.trim()));
      }
    }
    const home = os.homedir();
    if (process.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      list.push(path.join(localAppData, 'agy', 'bin', 'agy.exe'));
      list.push(path.join(home, 'AppData', 'Local', 'agy', 'bin', 'agy.exe'));
      list.push(path.join(home, '.local', 'bin', 'agy.exe'));
    } else {
      list.push(path.join(home, '.local', 'bin', 'agy'));
      list.push('/opt/homebrew/bin/agy');
      list.push('/usr/local/bin/agy');
    }
    return [...new Set(list)];
  }

  fromPathLookup() {
    const env = { ...process.env };
    const livePath = getLiveSystemPath();
    if (livePath) {
      env.PATH = livePath;
      if (process.platform === 'win32') env.Path = livePath;
    }
    if (process.platform !== 'win32') {
      const extras = [
        path.join(os.homedir(), '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
      ];
      const parts = env.PATH ? env.PATH.split(path.delimiter) : [];
      for (const dir of extras) {
        if (!parts.includes(dir)) parts.push(dir);
      }
      env.PATH = parts.join(path.delimiter);
    }
    const command = process.platform === 'win32' ? 'where' : 'which';
    const result = spawnSync(command, ['agy'], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
      env,
    });
    if (result.error || result.status !== 0 || !result.stdout) return '';
    for (const line of String(result.stdout).split(/\r?\n/)) {
      const candidate = line.trim();
      if (!candidate) continue;
      if (isUsableBinary(candidate)) return candidate;
    }
    return '';
  }

  resolveCli(override) {
    const raw = String(override || '').trim();
    if (raw) {
      return path.isAbsolute(raw) || /[\\/]/.test(raw) ? path.resolve(raw) : raw;
    }
    for (const envKey of ['AGY_CLI_PATH', 'ANTIGRAVITY_CLI_PATH', 'AGY_CLI']) {
      const val = process.env[envKey];
      if (val && isUsableBinary(path.resolve(val.trim()))) return path.resolve(val.trim());
    }
    // 系统实时 PATH 优先，确保使用系统最新安装的 AGY CLI。
    const fromPath = this.fromPathLookup();
    if (fromPath) return fromPath;
    for (const candidate of this.candidates()) {
      if (isUsableBinary(candidate)) return candidate;
    }
    return '';
  }

  detect(override) {
    const cli = this.resolveCli(override);
    if (!cli) {
      return {
        found: false,
        cli: null,
        version: null,
        node: process.execPath,
        hint: installHint(),
      };
    }
    const stat = readFileStat(cli);
    const cacheKey = `${cli}:${stat ? stat.mtimeMs : 0}`;
    if (this._cache.key === cacheKey && this._cache.value) {
      return { ...this._cache.value };
    }
    const result = spawnSync(cli, ['--version'], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
    let value;
    if (result.error || result.status !== 0) {
      value = {
        found: false,
        cli,
        version: null,
        node: process.execPath,
        hint: installHint(),
      };
    } else {
      const firstLine =
        String(result.stdout || '')
          .split(/\r?\n/)
          .find((line) => line.trim()) || '';
      const match = firstLine.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.]+)?)/);
      value = {
        found: true,
        cli,
        version: match ? match[1] : firstLine.trim() || null,
        node: process.execPath,
        hint: '',
      };
    }
    this._cache = { key: cacheKey, value };
    return { ...value };
  }

  clearCache() {
    this._cache = { key: '', value: null };
  }

  isTrusted(cwd) {
    try {
      const config = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
      const workspaces = Array.isArray(config?.trustedWorkspaces)
        ? config.trustedWorkspaces
        : [];
      const key = normalizePathKey(cwd || '.');
      return workspaces.some((entry) => {
        try {
          return normalizePathKey(entry) === key;
        } catch {
          return false;
        }
      });
    } catch {
      return false;
    }
  }

  /**
   * 在 ~/.gemini/config/hooks.json 注册/更新唯一的 `devatlas-notify` 项。
   * 包含：
   *  - Stop: notify-hook.js（分控完成上报）+ master-queue-hook.js（主控收尾有新队列项时续行）
   *  - PostToolUse: master-queue-hook.js（主控工具调用间隙实时无痛注入分控队列参数）
   *  - UserPromptSubmit: master-queue-hook.js（唤醒或新提问时注入待消费队列参数）
   * 所有脚本均自带安全门，非 DevAtlas 或非主控会话立即 exit 0、零副作用。
   */
  ensureNotifyHook() {
    const file = hooksPath();
    const notifyScript = resolveUnpackedPath('server', 'cli', 'notify-hook.js').replace(/\\/g, '/');
    const queueHookScript = resolveUnpackedPath('server', 'cli', 'master-queue-hook.js').replace(
      /\\/g,
      '/'
    );
    const nodePath = String(resolveNodeExecutable() || process.execPath || 'node').replace(
      /\\/g,
      '/'
    );
    const notifyCmd = `"${nodePath}" "${notifyScript}" --cli agy`;
    const stopQueueCmd = `"${nodePath}" "${queueHookScript}" --cli agy --event Stop`;
    const postToolCmd = `"${nodePath}" "${queueHookScript}" --cli agy --event PostToolUse`;
    const promptQueueCmd = `"${nodePath}" "${queueHookScript}" --cli agy --event UserPromptSubmit`;
    const entry = {
      enabled: true,
      Stop: [
        {
          hooks: [
            { type: 'command', command: notifyCmd, timeout: 10 },
            { type: 'command', command: stopQueueCmd, timeout: 6 },
          ],
        },
      ],
      PostToolUse: [
        {
          hooks: [{ type: 'command', command: postToolCmd, timeout: 6 }],
        },
      ],
      UserPromptSubmit: [
        {
          hooks: [{ type: 'command', command: promptQueueCmd, timeout: 6 }],
        },
      ],
    };

    if (!fs.existsSync(file)) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        atomicWriteFile(
          file,
          JSON.stringify({ [NOTIFY_HOOK_KEY]: entry }, null, 2),
          { backup: true, mode: 0o600 }
        );
        return { changed: true, reason: 'created' };
      } catch (error) {
        return { changed: false, reason: error.message };
      }
    }

    let config;
    try {
      config = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return { changed: false, reason: 'invalid-json' };
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      return { changed: false, reason: 'invalid-json' };
    }

    const existing = config[NOTIFY_HOOK_KEY];
    if (existing && JSON.stringify(existing) === JSON.stringify(entry)) {
      return { changed: false, reason: 'already-configured' };
    }

    config[NOTIFY_HOOK_KEY] = entry;
    try {
      atomicWriteFile(file, JSON.stringify(config, null, 2), {
        backup: true,
        mode: 0o600,
      });
      return { changed: true, reason: existing ? 'updated' : 'added' };
    } catch (error) {
      return { changed: false, reason: error.message };
    }
  }

  ensureTrust(cwd) {
    const target = path.resolve(cwd || '.');
    const home = agyHome();
    const file = settingsPath();
    if (!fs.existsSync(file)) {
      try {
        fs.mkdirSync(home, { recursive: true });
        const config = { trustedWorkspaces: [target] };
        atomicWriteFile(file, JSON.stringify(config, null, 2), {
          backup: true,
          mode: 0o600,
        });
        return { changed: true, reason: 'created' };
      } catch (error) {
        return { changed: false, reason: error.message };
      }
    }
    let config;
    try {
      config = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return { changed: false, reason: 'invalid-json' };
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      return { changed: false, reason: 'invalid-json' };
    }
    const workspaces = Array.isArray(config.trustedWorkspaces)
      ? config.trustedWorkspaces
      : [];
    const key = normalizePathKey(target);
    const trusted = workspaces.some((entry) => {
      try {
        return normalizePathKey(entry) === key;
      } catch {
        return false;
      }
    });
    if (trusted) return { changed: false, reason: 'already-trusted' };
    config.trustedWorkspaces = [...workspaces, target];
    try {
      atomicWriteFile(file, JSON.stringify(config, null, 2), {
        backup: true,
        mode: 0o600,
      });
      return { changed: true, reason: 'added' };
    } catch (error) {
      return { changed: false, reason: error.message };
    }
  }
}

module.exports = {
  AgyDetector,
  agyHome,
  settingsPath,
  hooksPath,
  installHint,
};
