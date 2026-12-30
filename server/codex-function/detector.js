const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { normalizePathKey, atomicWriteFile } = require('../cli/BaseCliProvider');
const { getLiveSystemPath } = require('../remote-env');

// Codex CLI 0.173.0 的原生二进制按平台/架构拆分为独立 npm 包。
// 直接 spawn 原生二进制可以跳过 `.cmd` -> node -> codex.js -> codex.exe 的进程跳转。
const TARGETS = {
  'win32/x64': { pkg: 'codex-win32-x64', triple: 'x86_64-pc-windows-msvc', bin: 'codex.exe' },
  'win32/arm64': { pkg: 'codex-win32-arm64', triple: 'aarch64-pc-windows-msvc', bin: 'codex.exe' },
  'darwin/arm64': { pkg: 'codex-darwin-arm64', triple: 'aarch64-apple-darwin', bin: 'codex' },
  'darwin/x64': { pkg: 'codex-darwin-x64', triple: 'x86_64-apple-darwin', bin: 'codex' },
  'linux/x64': { pkg: 'codex-linux-x64', triple: 'x86_64-unknown-linux-musl', bin: 'codex' },
  'linux/arm64': { pkg: 'codex-linux-arm64', triple: 'aarch64-unknown-linux-musl', bin: 'codex' },
};

function targetInfo() {
  return TARGETS[`${process.platform}/${process.arch}`] || null;
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function stripExtendedPrefix(value) {
  return String(value || '')
    .replace(/^\\\\\?\\/, '')
    .replace(/^\/\/\?\//, '');
}

// 双引号 TOML key 需要反转义；单引号字面量不需要。
function unescapeBasicKey(value) {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch !== '\\' || i + 1 >= value.length) {
      out += ch;
      continue;
    }
    const next = value[i + 1];
    i += 1;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === '"') out += '"';
    else if (next === '\\') out += '\\';
    else out += next;
  }
  return out;
}

function parseTomlString(raw) {
  const text = String(raw || '').trim();
  const match = text.match(/^(['"])([\s\S]*?)\1\s*(?:#.*)?$/);
  if (!match) return null;
  return match[1] === "'" ? match[2] : unescapeBasicKey(match[2]);
}

const PROJECT_HEADER_RE =
  /^\s*\[\s*projects\s*\.\s*(?:'([^']*)'|"((?:\\.|[^"\\])*)")\s*\]\s*(?:#.*)?$/;

function parseProjectHeader(line) {
  const match = String(line || '').match(PROJECT_HEADER_RE);
  if (!match) return null;
  const raw = match[1] !== undefined ? match[1] : unescapeBasicKey(match[2] || '');
  return { key: normalizePathKey(stripExtendedPrefix(raw)), raw };
}

// 只做行级最小解析：保留注释、空行与其它表原样不动。
function parseConfig(text) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = String(text || '').split(/\r?\n/);
  const sections = [];
  let current = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const header = parseProjectHeader(line);
    if (header) {
      current = {
        key: header.key,
        headerIndex: index,
        endIndex: lines.length,
        hasTrustLevel: false,
        trustLevel: null,
      };
      sections.push(current);
      continue;
    }
    if (/^\s*\[\[?/.test(line)) {
      if (current) current.endIndex = index;
      current = null;
      continue;
    }
    if (!current) continue;
    const trust = line.match(/^\s*trust_level\s*=\s*(.+?)\s*$/);
    if (trust) {
      current.hasTrustLevel = true;
      current.trustLevel = parseTomlString(trust[1]);
    }
  }
  return { eol, lines, sections };
}

class CodexDetector {
  constructor() {
    this._cache = { key: '', value: null };
  }

  codexHome() {
    return process.env.CODEX_HOME
      ? path.resolve(process.env.CODEX_HOME)
      : path.join(os.homedir(), '.codex');
  }

  // 把 `.../@openai/codex/bin/codex.js` 提升为同包内的原生二进制。
  promoteToNative(jsOrBinPath) {
    if (!jsOrBinPath) return jsOrBinPath;
    const original = String(jsOrBinPath);
    const target = targetInfo();
    const resolved = path.resolve(original);
    if (!target || !/codex\.js$/i.test(resolved)) return original;
    const binDir = path.dirname(resolved);
    const pkgRoot = path.dirname(binDir);
    const candidates = [
      path.join(pkgRoot, 'node_modules', '@openai', target.pkg, 'vendor', target.triple, 'bin', target.bin),
      path.join(pkgRoot, 'vendor', target.triple, 'bin', target.bin),
      path.join(binDir, '..', 'node_modules', '@openai', target.pkg, 'vendor', target.triple, 'bin', target.bin),
      path.join(binDir, '..', 'vendor', target.triple, 'bin', target.bin),
    ];
    for (const candidate of candidates) {
      if (isFile(candidate)) return path.resolve(candidate);
    }
    return original;
  }

  candidates() {
    const home = os.homedir();
    const list = [];
    if (process.env.CODEX_CLI_PATH) list.push(process.env.CODEX_CLI_PATH);
    if (process.env.CODEX_CLI) list.push(process.env.CODEX_CLI);
    const target = targetInfo();
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
      const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      const pkgRoot = path.join(appData, 'npm', 'node_modules', '@openai', 'codex');
      if (target) {
        list.push(
          path.join(pkgRoot, 'node_modules', '@openai', target.pkg, 'vendor', target.triple, 'bin', target.bin)
        );
      }
      list.push(
        path.join(pkgRoot, 'bin', 'codex.js'),
        path.join(localAppData, 'Programs', 'codex', 'codex.exe'),
        path.join(home, '.local', 'bin', 'codex.exe')
      );
    } else {
      list.push(
        '/opt/homebrew/bin/codex',
        '/usr/local/bin/codex',
        path.join(home, '.local', 'bin', 'codex'),
        path.join(home, '.bun', 'bin', 'codex')
      );
      const jsRoots = [
        path.join(home, '.npm-global', 'lib', 'node_modules'),
        '/usr/local/lib/node_modules',
        '/usr/lib/node_modules',
        '/opt/homebrew/lib/node_modules',
        path.join(home, '.bun', 'install', 'global', 'node_modules'),
        path.join(home, '.local', 'share', 'npm', 'lib', 'node_modules'),
      ];
      for (const root of jsRoots) {
        list.push(this.promoteToNative(path.join(root, '@openai', 'codex', 'bin', 'codex.js')));
      }
    }
    return list;
  }

  _shimTarget(file) {
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
    const patterns = [
      /((?:[A-Za-z]:[\\/]|%[~]?dp0%[\\/]|\/)[^"\r\n]*?@openai[\\/]codex[\\/]bin[\\/]codex\.js)/i,
      /((?:[A-Za-z]:[\\/]|%[~]?dp0%[\\/]|\/)[^"\r\n]*?codex\.exe)/i,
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
      if (!isFile(target)) continue;
      return /\.js$/i.test(target) ? this.promoteToNative(target) : path.resolve(target);
    }
    return null;
  }

  _fromLookupLine(line) {
    if (!line) return null;
    // npm 在 Windows 上还会生成一个无扩展名的 POSIX shell shim，
    // 它不能直接交给 ConPTY；优先解析同目录的 .cmd 启动器。
    if (process.platform === 'win32' && !path.extname(line)) {
      const cmd = `${line}.cmd`;
      return isFile(cmd) ? this._shimTarget(cmd) : null;
    }
    if (/\.(cmd|bat)$/i.test(line)) {
      return this._shimTarget(line);
    }
    if (/\.(ps1)$/i.test(line)) return null;
    if (isFile(line)) {
      let real = line;
      try {
        real = fs.realpathSync(line);
      } catch {}
      if (/\.js$/i.test(real)) return this.promoteToNative(real);
      if (isFile(real)) return path.resolve(real);
    }
    if (process.platform === 'win32') {
      const cmd = `${line}.cmd`;
      if (isFile(cmd)) return this._shimTarget(cmd);
    }
    return null;
  }

  fromPathLookup() {
    const command = process.platform === 'win32' ? 'where' : 'which';
    const env = { ...process.env };
    const livePath = getLiveSystemPath();
    if (livePath) {
      env.PATH = livePath;
      if (process.platform === 'win32') env.Path = livePath;
    }
    if (process.platform !== 'win32') {
      // 仅补充缺失的兜底目录到末尾，绝不覆盖用户系统 PATH（如 nvm/conda/pnpm）里的最新版本。
      const home = os.homedir();
      const extras = ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local', 'bin')];
      const parts = env.PATH ? env.PATH.split(path.delimiter) : [];
      for (const dir of extras) {
        if (!parts.includes(dir)) parts.push(dir);
      }
      env.PATH = parts.join(path.delimiter);
    }
    let result = null;
    try {
      result = spawnSync(command, ['codex'], {
        encoding: 'utf8',
        timeout: 8000,
        windowsHide: true,
        env,
      });
    } catch {
      return null;
    }
    if (!result || result.status !== 0 || !result.stdout) return null;
    const lines = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of lines) {
      const found = this._fromLookupLine(line);
      if (found && isFile(found)) return found;
    }
    return null;
  }

  resolveCli(override) {
    const custom = String(override || '').trim();
    if (custom) {
      const resolved = path.resolve(custom);
      if (/\.(cmd|bat)$/i.test(resolved)) {
        const shim = this._shimTarget(resolved);
        if (shim) return shim;
        return isFile(resolved) ? resolved : null;
      }
      const promoted = this.promoteToNative(resolved);
      return isFile(promoted) ? promoted : null;
    }
    // 1. 显式环境变量优先
    for (const envPath of [process.env.CODEX_CLI_PATH, process.env.CODEX_CLI]) {
      if (!envPath) continue;
      const promoted = this.promoteToNative(path.resolve(envPath));
      if (isFile(promoted)) return path.resolve(promoted);
    }
    // 2. 系统实时 PATH (`which`/`where`) 优先，确保命中与系统终端一致的最新更新版本！
    const found = this.fromPathLookup();
    if (found && isFile(found)) return path.resolve(found);
    // 3. 找不到时才回退到常见固定安装路径扫描
    for (const candidate of this.candidates()) {
      if (!candidate) continue;
      const promoted = this.promoteToNative(candidate);
      if (isFile(promoted)) return path.resolve(promoted);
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
            ? '未找到 Codex CLI。请先安装：npm i -g @openai/codex 或 brew install --cask codex'
            : '未找到 Codex CLI。请先安装：npm i -g @openai/codex',
      };
    }
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(cli).mtimeMs;
    } catch {}
    const key = `${cli}:${mtimeMs}`;
    if (this._cache.key === key && this._cache.value) return this._cache.value;

    let version = null;
    try {
      const useNode = /\.js$/i.test(cli);
      const result = spawnSync(
        useNode ? process.execPath : cli,
        useNode ? [cli, '--version'] : ['--version'],
        { encoding: 'utf8', timeout: 20000, windowsHide: true }
      );
      version = (result.stdout || '').split(/\r?\n/)[0].trim() || null;
    } catch {}

    const value = { found: true, cli, version, node: process.execPath };
    this._cache = { key, value };
    return value;
  }

  clearCache() {
    this._cache = { key: '', value: null };
  }

  _configPath() {
    return path.join(this.codexHome(), 'config.toml');
  }

  _readConfig() {
    try {
      return fs.readFileSync(this._configPath(), 'utf8');
    } catch {
      return null;
    }
  }

  isTrusted(cwd) {
    const text = this._readConfig();
    if (text == null) return false;
    const key = normalizePathKey(path.resolve(String(cwd || '.')));
    const { sections } = parseConfig(text);
    return sections.some((section) => section.key === key && section.trustLevel === 'trusted');
  }

  _tomlKey(resolved) {
    // Windows 路径含反斜杠，单引号字面量最省心；含单引号时退回 JSON 双引号转义。
    if (process.platform === 'win32' && !resolved.includes("'")) return `'${resolved}'`;
    return JSON.stringify(resolved);
  }

  ensureTrust(cwd) {
    const resolved = path.resolve(String(cwd || '.'));
    const key = normalizePathKey(resolved);
    const configPath = this._configPath();
    let text = this._readConfig();
    const tomlKey = this._tomlKey(resolved);

    if (text == null && fs.existsSync(configPath)) {
      // 文件存在但读不出来时绝不能覆盖用户配置。
      return { changed: false, reason: 'unreadable' };
    }

    if (text == null) {
      try {
        fs.mkdirSync(this.codexHome(), { recursive: true });
        atomicWriteFile(configPath, `[projects.${tomlKey}]\ntrust_level = "trusted"\n`, {
          backup: true,
        });
        return { changed: true, reason: 'created' };
      } catch (error) {
        return { changed: false, reason: error.message };
      }
    }

    const { eol, lines, sections } = parseConfig(text);
    const matching = sections.filter((section) => section.key === key);
    if (matching.some((section) => section.trustLevel === 'trusted')) {
      return { changed: false, reason: 'already-trusted' };
    }
    if (matching.some((section) => section.hasTrustLevel && section.trustLevel !== 'trusted')) {
      // 尊重用户明确设置的 untrusted / 非 trusted 值。
      return {
        changed: false,
        reason: matching.some((section) => section.trustLevel === 'untrusted')
          ? 'explicit-untrusted'
          : 'explicit-non-trusted',
      };
    }

    try {
      const target = matching[0];
      if (target) {
        lines.splice(target.headerIndex + 1, 0, 'trust_level = "trusted"');
        atomicWriteFile(configPath, lines.join(eol), { backup: true });
        return { changed: true, reason: 'trusted' };
      }
      const block = `[projects.${tomlKey}]${eol}trust_level = "trusted"${eol}`;
      const content = text.endsWith('\n') ? `${text}${eol}${block}` : `${text}${eol}${eol}${block}`;
      atomicWriteFile(configPath, content, { backup: true });
      return { changed: true, reason: 'trusted' };
    } catch (error) {
      return { changed: false, reason: error.message };
    }
  }
}

module.exports = { CodexDetector, TARGETS, targetInfo };
