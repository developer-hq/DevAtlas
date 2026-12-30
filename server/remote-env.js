'use strict';

/**
 * Unified Live System Environment & Proxy Inheritance Helper
 * (Works for SSH Remote Linux, Local macOS/Linux, AND Local Windows).
 *
 * Solves two root causes:
 *  1. SSH Remote Linux: non-interactive `sh -s` does not load `/etc/environment`,
 *     `/etc/profile`, `~/.bash_profile`, `~/.profile`, `~/.bashrc`, or Linux
 *     `XDG_RUNTIME_DIR` / `DBUS_SESSION_BUS_ADDRESS` keyring sockets — so remote
 *     AI CLIs (AGY, Claude Code, Codex) missed system bash proxy & auth env vars.
 *  2. Local Desktop (Windows / macOS / Linux): Electron's `process.env` is a
 *     frozen snapshot from app launch. Updating Windows Registry env vars,
 *     toggling Windows system proxy (Clash/v2rayN), or updating `~/.bashrc` /
 *     `~/.zshrc` previously required restarting DevAtlas. Now every PTY start
 *     refreshes live system env (10s TTL cache; force-refreshed on chat restart)
 *     so AGY, Claude Code, and Codex inherit the exact same login & proxy state
 *     as a fresh system terminal without restarting DevAtlas.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const SENTINEL_BEGIN = '__DEVATLAS_ENV_BEGIN__';
const SENTINEL_END = '__DEVATLAS_ENV_END__';
const CACHE_TTL_MS = 10000;

const PROXY_ENV_KEYS = [
  'http_proxy',
  'https_proxy',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'all_proxy',
  'ALL_PROXY',
  'no_proxy',
  'NO_PROXY',
  'ftp_proxy',
  'FTP_PROXY',
  'rsync_proxy',
  'RSYNC_PROXY',
  'socks_proxy',
  'SOCKS_PROXY',
  'NPM_CONFIG_PROXY',
  'NPM_CONFIG_HTTPS_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
];

const PROXY_KEY_SET = new Set(PROXY_ENV_KEYS);

const ACTIVE_PROXY_KEYS = [
  'http_proxy',
  'https_proxy',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'all_proxy',
  'ALL_PROXY',
  'socks_proxy',
  'SOCKS_PROXY',
];

// Auth / CLI / keyring variable prefixes for static rc-file fallback parsing
const AUTH_AND_PROXY_KEY_RE =
  /^(?:(?:https?|all|no|ftp|rsync|socks)_proxy|NPM_CONFIG_(?:HTTPS?_)?PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|ANTHROPIC_[A-Z0-9_]+|CLAUDE_[A-Z0-9_]+|OPENAI_[A-Z0-9_]+|CODEX_[A-Z0-9_]+|GEMINI_[A-Z0-9_]+|GOOGLE_[A-Z0-9_]+|AGY_[A-Z0-9_]+|ANTIGRAVITY_[A-Z0-9_]+|AWS_[A-Z0-9_]+|CLOUD_ML_REGION|VERTEX_[A-Z0-9_]+|XDG_[A-Z0-9_]+|DBUS_SESSION_BUS_ADDRESS|GNOME_KEYRING_[A-Z0-9_]+|SSH_AUTH_SOCK|GH_TOKEN|GITHUB_TOKEN)$/i;

// Volatile or DevAtlas-managed keys that must NEVER be overwritten by a shell probe
const IGNORED_SHELL_KEYS = new Set([
  '_',
  'SHLVL',
  'PWD',
  'OLDPWD',
  'PS1',
  'PS2',
  'PS3',
  'PS4',
  'PROMPT_COMMAND',
  'BASH',
  'BASHOPTS',
  'BASHPID',
  'BASH_VERSINFO',
  'BASH_VERSION',
  'BASH_EXECUTION_STRING',
  'COMP_WORDBREAKS',
  'DIRSTACK',
  'EUID',
  'FUNCNAME',
  'GROUPS',
  'HISTCMD',
  'HISTFILE',
  'HISTSIZE',
  'HOSTNAME',
  'HOSTTYPE',
  'IFS',
  'LINENO',
  'LINES',
  'COLUMNS',
  'MACHTYPE',
  'MAILCHECK',
  'OPTERR',
  'OPTIND',
  'OSTYPE',
  'PIPESTATUS',
  'PPID',
  'RANDOM',
  'SECONDS',
  'SHELLOPTS',
  'UID',
  'TERM',
  'COLORTERM',
  'FORCE_COLOR',
  'NO_COLOR',
  'PORT',
  'HOST',
  'BROWSER',
  'ELECTRON_RUN_AS_NODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN',
  'NODE_ENV',
]);

let cachedProbe = null;

function shouldSkipInheritedKey(key) {
  if (!key || typeof key !== 'string') return true;
  if (key.startsWith('DEVATLAS_')) return true;
  if (key.startsWith('BASH_FUNC_')) return true;
  if (IGNORED_SHELL_KEYS.has(key)) return true;
  return false;
}

function parseSentinelEnvOutput(raw) {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || '');
  const beginMarker = `${SENTINEL_BEGIN}\0`;
  const endMarker = `\0${SENTINEL_END}`;
  const start = text.indexOf(beginMarker);
  if (start < 0) return null;
  const bodyStart = start + beginMarker.length;
  const end = text.indexOf(endMarker, bodyStart);
  if (end < 0) return null;
  const body = text.slice(bodyStart, end);
  const env = {};
  for (const entry of body.split('\0')) {
    if (!entry) continue;
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const key = entry.slice(0, eq);
    const val = entry.slice(eq + 1);
    env[key] = val;
  }
  return env;
}

function unquoteShellValue(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  const hash = s.indexOf(' #');
  return (hash >= 0 ? s.slice(0, hash) : s).trim();
}

function parseProxyExportsFromText(content) {
  const found = {};
  const lines = String(content || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.+)$/);
    if (!match) continue;
    const key = match[1];
    if (!AUTH_AND_PROXY_KEY_RE.test(key)) continue;
    const val = unquoteShellValue(match[2]);
    if (!val || /\$[({`]/.test(val)) continue;
    found[key] = val;
  }
  return found;
}

function parseProxyExportsFromFiles(filePaths = null) {
  const home = os.homedir();
  const defaults = [
    '/etc/environment',
    '/etc/profile',
    path.join(home, '.profile'),
    path.join(home, '.bash_profile'),
    path.join(home, '.bashrc'),
    path.join(home, '.zprofile'),
    path.join(home, '.zshrc'),
  ];

  if (!filePaths) {
    try {
      if (fs.existsSync('/etc/profile.d')) {
        const entries = fs
          .readdirSync('/etc/profile.d')
          .filter((name) => name.endsWith('.sh'))
          .sort();
        for (const name of entries) {
          defaults.splice(2, 0, path.join('/etc/profile.d', name));
        }
      }
    } catch {}
  }

  const targets = Array.isArray(filePaths) ? filePaths : defaults;
  const merged = {};
  for (const file of targets) {
    try {
      if (!fs.existsSync(file)) continue;
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      const text = fs.readFileSync(file, 'utf8');
      Object.assign(merged, parseProxyExportsFromText(text));
    } catch {}
  }
  return merged;
}

function hasAnyActiveProxy(env) {
  if (!env || typeof env !== 'object') return false;
  for (const [k, v] of Object.entries(env)) {
    if (ACTIVE_PROXY_KEYS.includes(k) || ACTIVE_PROXY_KEYS.includes(k.toLowerCase())) {
      if (String(v || '').trim()) return true;
    }
  }
  return false;
}

function setEnvCaseAware(env, key, value, isWin = process.platform === 'win32') {
  if (!isWin) {
    env[key] = value;
    return;
  }
  const lower = key.toLowerCase();
  for (const existingKey of Object.keys(env)) {
    if (existingKey.toLowerCase() === lower && existingKey !== key) {
      env[existingKey] = value;
      return;
    }
  }
  env[key] = value;
}

function getEnvCaseAware(env, key, isWin = process.platform === 'win32') {
  if (env[key] !== undefined) return env[key];
  if (!isWin) return undefined;
  const lower = key.toLowerCase();
  for (const existingKey of Object.keys(env)) {
    if (existingKey.toLowerCase() === lower) return env[existingKey];
  }
  return undefined;
}

function ensureLoopbackNoProxy(env, isWin = process.platform === 'win32') {
  if (!env || typeof env !== 'object') return env;
  if (!hasAnyActiveProxy(env)) return env;
  const required = ['127.0.0.1', 'localhost', '::1'];
  const rawExisting =
    getEnvCaseAware(env, 'no_proxy', isWin) || getEnvCaseAware(env, 'NO_PROXY', isWin) || '';
  const existing = String(rawExisting)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const lowerSet = new Set(existing.map((s) => s.toLowerCase()));
  for (const item of required) {
    if (!lowerSet.has(item)) {
      existing.push(item);
      lowerSet.add(item);
    }
  }
  const value = existing.join(',');
  if (isWin) {
    setEnvCaseAware(env, 'NO_PROXY', value, true);
  } else {
    env.no_proxy = value;
    env.NO_PROXY = value;
  }
  return env;
}

function mergePathStrings(currentPath, extraPath, delimiter = path.delimiter) {
  const curParts = String(currentPath || '').split(delimiter).filter(Boolean);
  const extraParts = String(extraPath || '').split(delimiter).filter(Boolean);
  const seen = new Set(
    delimiter === ';' ? curParts.map((p) => p.toLowerCase()) : curParts
  );
  const result = [...curParts];
  for (const dir of extraParts) {
    const key = delimiter === ';' ? dir.toLowerCase() : dir;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(dir);
    }
  }
  return result.join(delimiter);
}

function redactProxyUrl(raw) {
  return String(raw || '').replace(/([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/gi, '$1***@');
}

// ---------------- POSIX (Remote Linux & Local macOS/Linux) ----------------

function findLoginShellBinary() {
  if (process.platform === 'darwin' && process.env.SHELL && fs.existsSync(process.env.SHELL)) {
    return process.env.SHELL;
  }
  const candidates = ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash', process.env.SHELL, 'bash'];
  for (const bin of candidates) {
    if (!bin) continue;
    if (bin === 'bash') return bin;
    try {
      if (fs.existsSync(bin)) return bin;
    } catch {}
  }
  return 'bash';
}

function detectLinuxKeyringEnv(existingEnv) {
  const extra = {};
  if (process.platform !== 'linux' || typeof process.getuid !== 'function') return extra;
  try {
    const uid = process.getuid();
    const runtimeDir = existingEnv.XDG_RUNTIME_DIR || `/run/user/${uid}`;
    if (!existingEnv.XDG_RUNTIME_DIR && fs.existsSync(runtimeDir)) {
      extra.XDG_RUNTIME_DIR = runtimeDir;
    }
    if (!existingEnv.DBUS_SESSION_BUS_ADDRESS) {
      const busPath = path.join(runtimeDir, 'bus');
      if (fs.existsSync(busPath)) {
        extra.DBUS_SESSION_BUS_ADDRESS = `unix:path=${busPath}`;
      }
    }
  } catch {}
  return extra;
}

function probeSystemBashEnv({ force = false, timeoutMs = 3000 } = {}) {
  if (process.platform === 'win32') {
    return { envVars: {}, proxyEnv: {}, bashPath: '', source: 'win32-skip' };
  }
  if (!force && cachedProbe && Date.now() - cachedProbe.at < CACHE_TTL_MS) {
    return cachedProbe.result;
  }

  const fileFallback = parseProxyExportsFromFiles();
  const envVars = { ...fileFallback };
  const proxyEnv = {};
  for (const [k, v] of Object.entries(fileFallback)) {
    if (PROXY_KEY_SET.has(k)) proxyEnv[k] = v;
  }
  let bashPath = '';
  let source = Object.keys(fileFallback).length ? 'rc-files' : 'none';

  const shellBin = findLoginShellBinary();
  const isBash = path.basename(shellBin).toLowerCase().includes('bash');
  const probeParts = [
    '[ -r /etc/environment ] && set -a && . /etc/environment >/dev/null 2>&1 && set +a || true',
  ];
  if (isBash) {
    probeParts.push('[ -r "$HOME/.bashrc" ] && . "$HOME/.bashrc" >/dev/null 2>&1 || true');
  }
  probeParts.push(
    `printf '${SENTINEL_BEGIN}\\0'`,
    'env -0',
    `printf '\\0${SENTINEL_END}'`
  );
  const probeScript = probeParts.join('; ');

  try {
    const out = execFileSync(shellBin, ['-i', '-l', '-c', probeScript], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        ...process.env,
        PAGER: 'cat',
        TERM: process.env.TERM || 'xterm-256color',
      },
    });
    const parsed = parseSentinelEnvOutput(out);
    if (parsed) {
      source = isBash ? 'bash-ilc' : 'shell-ilc';
      for (const [key, value] of Object.entries(parsed)) {
        if (key === 'PATH') {
          bashPath = value;
          continue;
        }
        if (shouldSkipInheritedKey(key)) continue;
        if (String(value || '').trim() !== '') {
          envVars[key] = value;
          if (PROXY_KEY_SET.has(key)) proxyEnv[key] = value;
        } else if (key in envVars) {
          delete envVars[key];
          delete proxyEnv[key];
        }
      }
    }
  } catch {
    // Keep fileFallback results if interactive login shell failed or timed out
  }

  Object.assign(envVars, detectLinuxKeyringEnv({ ...process.env, ...envVars }));

  const result = { envVars, proxyEnv, bashPath, source };
  cachedProbe = { at: Date.now(), result };
  return result;
}

// ---------------- Windows Live Registry & System Proxy ----------------

function parseWindowsRegOutput(rawText) {
  const entries = {};
  const lines = String(rawText || '').split(/\r?\n/);
  for (const line of lines) {
    // `    Name    REG_SZ    Value` (or REG_EXPAND_SZ / REG_DWORD)
    const match = line.match(/^\s{2,}(.+?)\s{2,}(REG_(?:EXPAND_)?SZ|REG_DWORD)\s{2,}(.*)$/);
    if (!match) continue;
    const name = match[1].trim();
    const type = match[2].trim();
    const value = match[3];
    if (!name || name === '(Default)') continue;
    entries[name] = { type, value };
  }
  return entries;
}

function expandWindowsEnvVars(value, lookup) {
  return String(value || '').replace(/%([^%]+)%/g, (full, varName) => {
    const lower = varName.toLowerCase();
    for (const [k, v] of Object.entries(lookup)) {
      if (k.toLowerCase() === lower && v !== undefined) return String(v);
    }
    return full;
  });
}

function parseWinInetProxy(regEntries) {
  const enableRaw = regEntries?.ProxyEnable?.value || '';
  const enabled = enableRaw === '0x1' || enableRaw === '1';
  if (!enabled) return {};
  const serverRaw = String(regEntries?.ProxyServer?.value || '').trim();
  if (!serverRaw) return {};

  let httpProxy = '';
  let httpsProxy = '';
  let socksProxy = '';

  if (serverRaw.includes('=')) {
    for (const part of serverRaw.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const proto = part.slice(0, idx).trim().toLowerCase();
      const addr = part.slice(idx + 1).trim();
      if (!addr) continue;
      const withScheme = /^[a-z]+:\/\//i.test(addr) ? addr : `${proto === 'socks' ? 'socks5' : 'http'}://${addr}`;
      if (proto === 'http') httpProxy = withScheme;
      else if (proto === 'https') httpsProxy = withScheme;
      else if (proto === 'socks') socksProxy = withScheme;
    }
  } else {
    const withScheme = /^[a-z]+:\/\//i.test(serverRaw) ? serverRaw : `http://${serverRaw}`;
    httpProxy = withScheme;
    httpsProxy = withScheme;
  }

  const out = {};
  if (httpProxy) out.HTTP_PROXY = httpProxy;
  if (httpsProxy || httpProxy) out.HTTPS_PROXY = httpsProxy || httpProxy;
  if (socksProxy && !httpProxy) out.ALL_PROXY = socksProxy;

  const overrideRaw = String(regEntries?.ProxyOverride?.value || '').trim();
  if (overrideRaw) {
    const cleaned = overrideRaw
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s && s.toLowerCase() !== '<local>')
      .map((s) => s.replace(/^\*/, ''));
    if (cleaned.length) out.NO_PROXY = cleaned.join(',');
  }
  return out;
}

function queryWinRegKey(regKey, timeoutMs = 1500) {
  try {
    const out = execFileSync('reg.exe', ['query', regKey], {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseWindowsRegOutput(out);
  } catch {
    return {};
  }
}

function probeWindowsSystemEnv({ force = false, timeoutMs = 1500 } = {}) {
  if (process.platform !== 'win32') {
    return { envVars: {}, proxyEnv: {}, winPath: '', source: 'non-win32-skip' };
  }
  if (!force && cachedProbe && Date.now() - cachedProbe.at < CACHE_TTL_MS) {
    return cachedProbe.result;
  }

  const machineRaw = queryWinRegKey(
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
    timeoutMs
  );
  const userRaw = queryWinRegKey('HKCU\\Environment', timeoutMs);
  const inetRaw = queryWinRegKey(
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    timeoutMs
  );

  // Merge Machine -> User (User overrides Machine except Path which concatenates)
  const combinedLookup = { ...process.env };
  const envVars = {};
  const proxyEnv = {};
  let machinePath = '';
  let userPath = '';

  const ingest = (rawMap, isUser) => {
    for (const [key, entry] of Object.entries(rawMap)) {
      if (shouldSkipInheritedKey(key)) continue;
      if (entry.type !== 'REG_SZ' && entry.type !== 'REG_EXPAND_SZ') continue;
      const expanded =
        entry.type === 'REG_EXPAND_SZ'
          ? expandWindowsEnvVars(entry.value, combinedLookup)
          : entry.value;
      if (key.toLowerCase() === 'path') {
        if (isUser) userPath = expanded;
        else machinePath = expanded;
        continue;
      }
      if (String(expanded || '').trim() === '') continue;
      envVars[key] = expanded;
      combinedLookup[key] = expanded;
      if (PROXY_KEY_SET.has(key) || PROXY_KEY_SET.has(key.toLowerCase())) {
        proxyEnv[key] = expanded;
      }
    }
  };

  ingest(machineRaw, false);
  ingest(userRaw, true);

  // If WinINet System Proxy is ON and user didn't explicitly set HTTP_PROXY/HTTPS_PROXY in Registry
  const winInetProxy = parseWinInetProxy(inetRaw);
  const hasExplicitRegProxy = hasAnyActiveProxy(envVars);
  if (!hasExplicitRegProxy && hasAnyActiveProxy(winInetProxy)) {
    for (const [k, v] of Object.entries(winInetProxy)) {
      envVars[k] = v;
      proxyEnv[k] = v;
    }
  }

  const winPath = mergePathStrings(machinePath, userPath, ';');
  const result = { envVars, proxyEnv, winPath, source: 'win32-registry' };
  cachedProbe = { at: Date.now(), result };
  return result;
}

// ---------------- Unified Public API ----------------

function probeSystemEnv(options = {}) {
  if (process.platform === 'win32') return probeWindowsSystemEnv(options);
  return probeSystemBashEnv(options);
}

function applySystemEnv(targetEnv, { force = false, includePath = true } = {}) {
  const env = targetEnv && typeof targetEnv === 'object' ? targetEnv : {};
  const isWin = process.platform === 'win32';
  const probed = probeSystemEnv({ force });
  const appliedKeys = [];

  for (const [key, value] of Object.entries(probed.envVars || {})) {
    if (shouldSkipInheritedKey(key)) continue;
    if (String(value || '').trim() === '') continue;
    setEnvCaseAware(env, key, value, isWin);
    appliedKeys.push(key);
  }

  if (includePath) {
    const extraPath = isWin ? probed.winPath : probed.bashPath;
    if (extraPath) {
      const curPath = getEnvCaseAware(env, 'PATH', isWin) || getEnvCaseAware(process.env, 'PATH', isWin) || '';
      // 系统实时登录 shell / 注册表 PATH 优先于长驻进程的陈旧 PATH，保证命中用户最新更新的 CLI 版本。
      const merged = mergePathStrings(extraPath, curPath, isWin ? ';' : ':');
      setEnvCaseAware(env, isWin ? 'Path' : 'PATH', merged, isWin);
    }
  }

  ensureLoopbackNoProxy(env, isWin);
  return {
    env,
    appliedKeys,
    proxyKeys: Object.keys(probed.proxyEnv || {}),
    source: probed.source,
  };
}

function applyRemoteBashEnv(targetEnv, options = {}) {
  return applySystemEnv(targetEnv, options);
}

function getLiveSystemPath({ force = false } = {}) {
  const isWin = process.platform === 'win32';
  const sep = isWin ? ';' : ':';
  const curPath = getEnvCaseAware(process.env, 'PATH', isWin) || '';
  try {
    const probed = probeSystemEnv({ force });
    const livePath = isWin ? probed.winPath : probed.bashPath;
    if (livePath) return mergePathStrings(livePath, curPath, sep);
  } catch {}
  return curPath;
}

function clearSystemEnvCache() {
  cachedProbe = null;
}

module.exports = {
  PROXY_ENV_KEYS,
  parseSentinelEnvOutput,
  parseProxyExportsFromText,
  parseProxyExportsFromFiles,
  parseWindowsRegOutput,
  parseWinInetProxy,
  ensureLoopbackNoProxy,
  mergePathStrings,
  redactProxyUrl,
  probeSystemBashEnv,
  probeWindowsSystemEnv,
  probeSystemEnv,
  applySystemEnv,
  applyRemoteBashEnv,
  getLiveSystemPath,
  clearSystemEnvCache,
  clearRemoteEnvCache: clearSystemEnvCache,
};
