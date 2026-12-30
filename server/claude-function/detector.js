const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { getLiveSystemPath } = require('../remote-env');

/**
 * Claude Code CLI 探测与信任管理。
 * 完整保留 server/claude.js 原有的安装路径探测、版本缓存与 ~/.claude.json 信任写入行为。
 */
class ClaudeDetector {
  constructor() {
    this._cache = { key: '', value: null };
  }

  candidates() {
    const home = os.homedir();
    const list = [];
    if (process.env.CLAUDE_CODE_PATH) list.push(process.env.CLAUDE_CODE_PATH);
    if (process.env.CLAUDE_CLI) list.push(process.env.CLAUDE_CLI);
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
      const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      list.push(
        path.join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'),
        path.join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
        path.join(home, 'AppData', 'Roaming', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'),
        path.join(home, 'AppData', 'Roaming', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
        path.join(localAppData, 'Programs', 'claude-code', 'claude.exe'),
        path.join(home, '.local', 'bin', 'claude.exe')
      );
    } else {
      list.push(
        // macOS 官方原生安装器 / Homebrew / 本地安装（优先检查）
        path.join(home, '.local', 'bin', 'claude'),
        path.join(home, '.claude', 'local', 'claude'),
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
        '/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js',
        // Linux / 全局 npm 安装
        path.join(home, '.npm-global', 'lib', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'),
        '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js',
        '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js',
        path.join(home, '.local', 'share', 'npm', 'lib', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
      );
    }
    return list;
  }

  shimTarget(file) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      const patterns = [
        /((?:[A-Za-z]:[\\/]|%[~]?dp0%[\\/]|\/)[^"\r\n]*?(?:claude\.exe|@anthropic-ai[\\/]claude-code[\\/]cli\.js))/i,
      ];
      for (const pattern of patterns) {
        const match = text.match(pattern);
        if (!match) continue;
        let target = match[1];
        if (/^%[~]?dp0%/i.test(target)) {
          target = path.join(path.dirname(file), target.replace(/^%[~]?dp0%[\\/]*/i, ''));
        } else if (!path.isAbsolute(target)) {
          target = path.resolve(path.dirname(file), target);
        }
        if (fs.existsSync(target)) return path.resolve(target);
      }
      return null;
    } catch {
      return null;
    }
  }

  fromPathLookup() {
    try {
      const command = process.platform === 'win32' ? 'where' : 'which';
      const env = { ...process.env };
      const livePath = getLiveSystemPath();
      if (livePath) {
        env.PATH = livePath;
        if (process.platform === 'win32') env.Path = livePath;
      }
      if (process.platform !== 'win32') {
        const home = os.homedir();
        const extra = [
          '/opt/homebrew/bin',
          '/usr/local/bin',
          path.join(home, '.local', 'bin'),
          path.join(home, '.claude', 'local'),
        ];
        const parts = env.PATH ? env.PATH.split(path.delimiter) : [];
        for (const dir of extra) {
          if (!parts.includes(dir)) parts.push(dir);
        }
        env.PATH = parts.join(path.delimiter);
      }
      const result = spawnSync(command, ['claude'], {
        encoding: 'utf8',
        timeout: 8000,
        windowsHide: true,
        env,
      });
      if (result.status !== 0 || !result.stdout) return null;
      const lines = result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      for (const first of lines) {
        if (first.endsWith('.js')) return first;
        if (/\.(exe|cmd|bat)$/i.test(first)) {
          if (first.endsWith('.exe')) return first;
          const target = this.shimTarget(first);
          if (target && fs.existsSync(target)) return target;
          return first;
        }
        if (process.platform !== 'win32') {
          // macOS/Linux 下 which 命中的通常是原生二进制或符号链接（而非 .js），
          // 只要它是真实文件就直接返回，避免落空到 .cmd 分支后返回 null。
          if (fs.existsSync(first)) {
            let real = first;
            try {
              real = fs.realpathSync(first);
            } catch {}
            try {
              if (fs.statSync(real).isFile()) return real;
            } catch {}
          }
        }
        const cmd = `${first}.cmd`;
        if (fs.existsSync(cmd)) {
          const target = this.shimTarget(cmd);
          if (target && fs.existsSync(target)) return target;
        }
      }
    } catch {}
    return null;
  }

  resolveCli(override) {
    const custom = (override || '').trim();
    if (custom) {
      if (fs.existsSync(custom) && fs.statSync(custom).isFile()) return path.resolve(custom);
      return null;
    }
    for (const envPath of [process.env.CLAUDE_CODE_PATH, process.env.CLAUDE_CLI]) {
      if (envPath && fs.existsSync(envPath)) return path.resolve(envPath);
    }
    // 系统实时 PATH 优先，避免命中遗留的旧版本二进制。
    const found = this.fromPathLookup();
    if (found && fs.existsSync(found)) return path.resolve(found);
    for (const candidate of this.candidates()) {
      if (candidate && fs.existsSync(candidate)) return path.resolve(candidate);
    }
    return null;
  }

  detect(override) {
    const cli = this.resolveCli(override);
    if (!cli) {
      return {
        found: false,
        cli: null,
        version: null,
        node: process.execPath,
        hint:
          process.platform === 'darwin'
            ? '未找到 Claude Code CLI。请先安装：curl -fsSL https://claude.ai/install.sh | bash 或 npm i -g @anthropic-ai/claude-code'
            : '未找到 Claude Code CLI。请先安装：npm i -g @anthropic-ai/claude-code',
      };
    }
    const key = `${cli}:${fs.statSync(cli).mtimeMs}`;
    if (this._cache.key === key && this._cache.value) return this._cache.value;
    let version = null;
    try {
      const useNode = cli.endsWith('.js');
      const result = spawnSync(useNode ? process.execPath : cli, useNode ? [cli, '--version'] : ['--version'], {
        encoding: 'utf8',
        timeout: 20000,
        windowsHide: true,
      });
      version = (result.stdout || '').split(/\r?\n/)[0].trim() || null;
    } catch {}
    const value = { found: true, cli, version, node: process.execPath };
    this._cache = { key, value };
    return value;
  }

  projectKey(cwd) {
    return String(cwd || '').replace(/\\/g, '/');
  }

  ensureTrust(cwd) {
    const configPath = path.join(os.homedir(), '.claude.json');
    if (!fs.existsSync(configPath)) return { changed: false, reason: 'no-config' };
    let raw;
    try {
      raw = fs.readFileSync(configPath, 'utf8');
    } catch {
      return { changed: false, reason: 'unreadable' };
    }
    let config;
    try {
      config = JSON.parse(raw);
    } catch {
      return { changed: false, reason: 'invalid-json' };
    }
    if (!config.projects || typeof config.projects !== 'object') config.projects = {};
    const key = this.projectKey(cwd);
    const entry = config.projects[key] || {};
    if (entry.hasTrustDialogAccepted === true) return { changed: false, reason: 'already-trusted' };
    config.projects[key] = { ...entry, hasTrustDialogAccepted: true };
    const backup = `${configPath}.devatlas-backup`;
    try {
      if (!fs.existsSync(backup)) fs.copyFileSync(configPath, backup);
      const tmp = `${configPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8');
      fs.renameSync(tmp, configPath);
      return { changed: true, reason: 'trusted' };
    } catch (error) {
      return { changed: false, reason: error.message };
    }
  }

  isTrusted(cwd) {
    try {
      const configPath = path.join(os.homedir(), '.claude.json');
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const entry = config.projects && config.projects[this.projectKey(cwd)];
      return Boolean(entry && entry.hasTrustDialogAccepted === true);
    } catch {
      return false;
    }
  }

  clearCache() {
    this._cache = { key: '', value: null };
  }
}

module.exports = { ClaudeDetector };
