'use strict';

/**
 * DevAtlas Native SSH Remote Manager + Port Forwarding Controller.
 *
 * Implements the VS Code Remote-SSH architecture for DevAtlas:
 *  1. Parses & edits `~/.ssh/config` directly (100% shared with VS Code Remote-SSH).
 *  2. Bootstraps a lightweight DevAtlas Remote Server onto `~/.devatlas-server/<version>/`
 *     via system OpenSSH (zero C++ compile required on remote thanks to Python3 PTY fallback).
 *  3. Opens a local-only SSH tunnel (`ssh -N -L 127.0.0.1:<local>:127.0.0.1:<remote>`)
 *     authenticated with an ephemeral 256-bit token so DevAtlas's local gateway can proxy
 *     all workspace APIs & WebSockets transparently.
 *  4. Manages dynamic SSH Local Port Forwards + live remote listening port discovery.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { APP_ROOT, resolveUnpackedPath } = require('./runtime-paths');

const SSH_DIR = path.join(os.homedir(), '.ssh');
const SSH_CONFIG_FILE = path.join(SSH_DIR, 'config');
const SERVER_REMOTE_DIR = '.devatlas-server';
const CONNECT_TIMEOUT_SEC = 15;
const SERVER_READY_TIMEOUT_MS = 35000;

let pkgVersion = '1.4.0';
try {
  pkgVersion = require(path.join(APP_ROOT, 'package.json')).version || pkgVersion;
} catch {}

function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function shellQuote(value) {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`;
}

function sanitizeHostAlias(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (/[\s\r\n"'`$;&|<>]/.test(s)) return '';
  return s;
}

function validatePort(value, fallback = 22) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1 || n > 65535) return fallback;
  return Math.round(n);
}

// ---------------- ~/.ssh/config Parser & Editor ----------------

function parseSshConfig(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const hosts = [];
  let current = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    // Match `Key Value` or `Key=Value`
    const match = trimmed.match(/^([A-Za-z][A-Za-z0-9]*)\s*(?:=|\s+)\s*(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    let val = match[2].trim();
    // Strip inline comments not inside quotes
    if (!val.startsWith('"') && !val.startsWith("'")) {
      const hashIdx = val.indexOf(' #');
      if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
    }
    val = val.replace(/^["']|["']$/g, '');

    if (key === 'host') {
      const patterns = val.split(/\s+/).filter(Boolean);
      const concrete = patterns.filter((p) => !/[*?!]/.test(p));
      if (!concrete.length) {
        current = null;
        continue;
      }
      current = {
        alias: concrete[0],
        aliases: concrete,
        hostName: '',
        user: '',
        port: 22,
        identityFile: '',
        proxyJump: '',
        forwardAgent: false,
      };
      hosts.push(current);
      continue;
    }

    if (!current) continue;
    if (key === 'hostname') current.hostName = val;
    else if (key === 'user') current.user = val;
    else if (key === 'port') current.port = validatePort(val, 22);
    else if (key === 'identityfile' && !current.identityFile) current.identityFile = val;
    else if (key === 'proxyjump') current.proxyJump = val;
    else if (key === 'forwardagent') current.forwardAgent = /^yes|true|1$/i.test(val);
  }

  // Deduplicate by alias (first match wins, matching OpenSSH semantics)
  const seen = new Set();
  const result = [];
  for (const h of hosts) {
    const k = h.alias.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    result.push({
      alias: h.alias,
      hostName: h.hostName || h.alias,
      user: h.user || '',
      port: h.port || 22,
      identityFile: h.identityFile || '',
      proxyJump: h.proxyJump || '',
      forwardAgent: Boolean(h.forwardAgent),
      source: 'ssh_config',
    });
  }
  return result;
}

function readSshConfigFile() {
  try {
    if (fs.existsSync(SSH_CONFIG_FILE)) {
      return fs.readFileSync(SSH_CONFIG_FILE, 'utf8');
    }
  } catch {}
  return '';
}

function listSshConfigHosts() {
  return parseSshConfig(readSshConfigFile());
}

function buildHostBlock(entry) {
  const lines = [`Host ${entry.alias}`];
  if (entry.hostName) lines.push(`  HostName ${entry.hostName}`);
  if (entry.user) lines.push(`  User ${entry.user}`);
  if (entry.port && Number(entry.port) !== 22) lines.push(`  Port ${validatePort(entry.port, 22)}`);
  if (entry.identityFile) lines.push(`  IdentityFile ${entry.identityFile}`);
  if (entry.proxyJump) lines.push(`  ProxyJump ${entry.proxyJump}`);
  if (entry.forwardAgent) lines.push(`  ForwardAgent yes`);
  return lines.join('\n');
}

function upsertSshConfigHost(input = {}) {
  const alias = sanitizeHostAlias(input.alias || input.host);
  if (!alias) throw new Error('无效的 SSH Host 别名（不能包含空格或特殊字符）');
  const hostName = sanitizeHostAlias(input.hostName || input.hostname || alias);
  if (!hostName) throw new Error('无效的主机地址（HostName）');
  const entry = {
    alias,
    hostName,
    user: sanitizeHostAlias(input.user || ''),
    port: validatePort(input.port, 22),
    identityFile: String(input.identityFile || '').trim(),
    proxyJump: String(input.proxyJump || '').trim().replace(/[\r\n]/g, ''),
    forwardAgent: Boolean(input.forwardAgent),
  };

  fs.mkdirSync(SSH_DIR, { recursive: true });
  const raw = readSshConfigFile();
  const lines = raw ? raw.split(/\r?\n/) : [];
  const nextLines = [];
  let skipping = false;
  let replaced = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    const hostMatch = trimmed.match(/^Host\s+(.+)$/i);
    if (hostMatch) {
      const patterns = hostMatch[1].trim().split(/\s+/);
      if (patterns.length === 1 && patterns[0].toLowerCase() === alias.toLowerCase()) {
        skipping = true;
        if (!replaced) {
          nextLines.push(buildHostBlock(entry));
          replaced = true;
        }
        continue;
      }
      skipping = false;
    }
    if (!skipping) nextLines.push(lines[i]);
  }

  if (!replaced) {
    if (nextLines.length && nextLines[nextLines.length - 1].trim() !== '') {
      nextLines.push('');
    }
    nextLines.push(buildHostBlock(entry));
  }

  const output = `${nextLines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
  fs.writeFileSync(SSH_CONFIG_FILE, output, 'utf8');
  return entry;
}

function deleteSshConfigHost(aliasRaw) {
  const alias = sanitizeHostAlias(aliasRaw);
  if (!alias || !fs.existsSync(SSH_CONFIG_FILE)) return false;
  const lines = readSshConfigFile().split(/\r?\n/);
  const nextLines = [];
  let skipping = false;
  let removed = false;
  for (const line of lines) {
    const trimmed = line.trim();
    const hostMatch = trimmed.match(/^Host\s+(.+)$/i);
    if (hostMatch) {
      const patterns = hostMatch[1].trim().split(/\s+/);
      if (patterns.length === 1 && patterns[0].toLowerCase() === alias.toLowerCase()) {
        skipping = true;
        removed = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) nextLines.push(line);
  }
  if (removed) {
    const output = `${nextLines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
    fs.writeFileSync(SSH_CONFIG_FILE, output, 'utf8');
  }
  return removed;
}

// ---------------- OpenSSH Execution & Askpass Helper ----------------

function createAskpassHelper(password) {
  if (!password) return { env: {}, cleanup: () => {} };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devatlas-askpass-'));
  const tokenEnv = 'DEVATLAS_SSH_PASS';
  let scriptPath;
  if (process.platform === 'win32') {
    scriptPath = path.join(dir, 'askpass.cmd');
    fs.writeFileSync(scriptPath, `@echo off\r\necho %${tokenEnv}%\r\n`, 'utf8');
  } else {
    scriptPath = path.join(dir, 'askpass.sh');
    fs.writeFileSync(scriptPath, `#!/bin/sh\nprintf '%s\\n' "$${tokenEnv}"\n`, {
      encoding: 'utf8',
      mode: 0o700,
    });
  }
  return {
    env: {
      SSH_ASKPASS: scriptPath,
      SSH_ASKPASS_REQUIRE: 'force',
      DISPLAY: process.env.DISPLAY || ':0',
      [tokenEnv]: String(password),
    },
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    },
  };
}

function buildSshBaseArgs(target = {}, extra = {}) {
  const args = [
    '-o',
    `ConnectTimeout=${CONNECT_TIMEOUT_SEC}`,
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'StrictHostKeyChecking=accept-new',
  ];
  if (!target.password) {
    args.push('-o', 'BatchMode=yes');
  }
  if (target.port && Number(target.port) !== 22) {
    args.push('-p', String(validatePort(target.port, 22)));
  }
  if (target.identityFile) {
    args.push('-i', String(target.identityFile).trim());
  }
  if (target.proxyJump) {
    args.push('-J', String(target.proxyJump).trim());
  }
  if (extra.noCommand) args.push('-N');
  if (extra.exitOnForwardFailure) args.push('-o', 'ExitOnForwardFailure=yes');
  if (Array.isArray(extra.forwards)) {
    for (const f of extra.forwards) {
      args.push('-L', f);
    }
  }
  const hostSpec = target.alias
    ? target.alias
    : target.user
      ? `${target.user}@${target.hostName || target.host}`
      : target.hostName || target.host;
  if (!hostSpec) throw new Error('缺少 SSH 主机名');
  return { args, hostSpec };
}

function runSshCommand(target, remoteCmd, { stdinBuffer = null, timeoutMs = 25000 } = {}) {
  return new Promise((resolve, reject) => {
    const { args, hostSpec } = buildSshBaseArgs(target);
    const askpass = createAskpassHelper(target.password);
    const child = spawn('ssh', [...args, hostSpec, remoteCmd], {
      env: { ...process.env, ...askpass.env },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const outChunks = [];
    const errChunks = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {}
      askpass.cleanup();
      reject(new Error(`SSH 命令超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);

    child.stdout.on('data', (c) => outChunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      askpass.cleanup();
      reject(new Error(`无法启动系统 ssh 命令：${err.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      askpass.cleanup();
      const stdout = Buffer.concat(outChunks).toString('utf8');
      const stderr = Buffer.concat(errChunks).toString('utf8');
      resolve({ code: code ?? -1, stdout, stderr });
    });

    if (stdinBuffer) {
      child.stdin.write(stdinBuffer);
    }
    child.stdin.end();
  });
}

// ---------------- Remote Bundle Builder (Zero-compile offline-capable tarball) ----------------

/**
 * Collect pure-JS runtime dependencies for express + ws from local node_modules
 * by walking package.json dependency trees. Excludes native node-pty (remote uses
 * Python3 PTY fallback or remote node-pty if installed).
 */
function collectRuntimeDepNames(rootNodeModules, roots = ['express', 'ws']) {
  const visited = new Set();
  const queue = [...roots];

  function enqueueDepsFromPkgDir(pkgDir) {
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (fs.existsSync(pkgJsonPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
        for (const map of [pkg.dependencies, pkg.optionalDependencies]) {
          if (!map || typeof map !== 'object') continue;
          for (const dep of Object.keys(map)) {
            if (!visited.has(dep) && dep !== 'node-pty') queue.push(dep);
          }
        }
      } catch {}
    }
    // Also walk any nested `node_modules/` inside this package (e.g. side-channel/node_modules/side-channel-map)
    // so hoisted dependencies required by nested packages are never missed!
    const nestedNm = path.join(pkgDir, 'node_modules');
    if (fs.existsSync(nestedNm)) {
      try {
        for (const entry of fs.readdirSync(nestedNm)) {
          if (entry.startsWith('.')) continue;
          const entryPath = path.join(nestedNm, entry);
          if (entry.startsWith('@')) {
            for (const sub of fs.readdirSync(entryPath)) {
              enqueueDepsFromPkgDir(path.join(entryPath, sub));
            }
          } else {
            enqueueDepsFromPkgDir(entryPath);
          }
        }
      } catch {}
    }
  }

  while (queue.length) {
    const pkgName = queue.shift();
    if (!pkgName || visited.has(pkgName) || pkgName === 'node-pty') continue;
    const pkgDir = path.join(rootNodeModules, pkgName);
    if (!fs.existsSync(path.join(pkgDir, 'package.json'))) continue;
    visited.add(pkgName);
    enqueueDepsFromPkgDir(pkgDir);
  }
  return Array.from(visited);
}

function copyRecursiveForStage(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry === '.git' || entry === 'tests' || entry === 'test') continue;
      copyRecursiveForStage(path.join(src, entry), path.join(dst, entry));
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, fs.readFileSync(src));
  }
}

function createRemoteServerTarball() {
  return new Promise((resolve, reject) => {
    const baseDir = APP_ROOT;
    const nmDir = path.join(baseDir, 'node_modules');
    const depNames = fs.existsSync(nmDir) ? collectRuntimeDepNames(nmDir, ['express', 'ws']) : [];
    const relPaths = ['server', 'bin', 'package.json'];
    for (const dep of depNames) {
      relPaths.push(path.join('node_modules', dep).replace(/\\/g, '/'));
    }

    // External `tar` cannot read inside Electron's `app.asar` archive directly, whereas
    // Node's `fs` inside Electron reads `app.asar` transparently. Stage to a real temp dir when packed.
    let tarCwd = baseDir;
    let stageDir = '';
    if (baseDir.includes('.asar')) {
      try {
        stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devatlas-remote-stage-'));
        for (const rel of relPaths) {
          const src = path.join(baseDir, rel);
          if (fs.existsSync(src)) {
            copyRecursiveForStage(src, path.join(stageDir, rel));
          }
        }
        tarCwd = stageDir;
      } catch (err) {
        if (stageDir) {
          try {
            fs.rmSync(stageDir, { recursive: true, force: true });
          } catch {}
        }
        reject(new Error(`准备远端运行包失败：${err.message}`));
        return;
      }
    }

    const cleanupStage = () => {
      if (!stageDir) return;
      try {
        fs.rmSync(stageDir, { recursive: true, force: true });
      } catch {}
    };

    const child = spawn('tar', ['-czf', '-', ...relPaths], {
      cwd: tarCwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', (error) => {
      cleanupStage();
      reject(new Error(`打包远端运行包失败（tar）：${error.message}`));
    });
    child.on('close', (code) => {
      cleanupStage();
      if (code !== 0) {
        reject(new Error(`tar 打包失败（code ${code}）：${Buffer.concat(err).toString('utf8')}`));
        return;
      }
      resolve(Buffer.concat(out));
    });
  });
}

function pingTunnelHealth(localPort, token) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: localPort,
        path: '/api/health',
        method: 'GET',
        timeout: 2000,
        headers: token ? { 'x-devatlas-token': token } : {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve({ ok: res.statusCode === 200 && Boolean(body?.ok), body });
          } catch {
            resolve({ ok: false });
          }
        });
      }
    );
    req.on('error', () => resolve({ ok: false }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false });
    });
    req.end();
  });
}

// ---------------- Main SSH Manager Factory ----------------

function createSshManager({ broadcast, onReconnected } = {}) {
  let active = null; // { id, host, hostName, user, port, identityFile, proxyJump, remoteRoot, localPort, remotePort, token, status, error, tunnelProc, connectedAt, remoteInfo }
  let savedPasswordByHost = new Map(); // RAM-only session password cache
  let autoForwardEnabled = true;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let manualDisconnect = false;
  const forwards = new Map(); // id -> { id, host, localPort, remoteHost, remotePort, label, auto, status, error, proc, createdAt }
  const pendingForwardsByPort = new Map(); // `${host}:${remotePort}` -> Promise

  function emitStatus() {
    if (typeof broadcast !== 'function') return;
    try {
      broadcast({
        type: 'ssh-status',
        status: getStatus(),
      });
    } catch {}
  }

  function getStatus() {
    return {
      connected: Boolean(active && active.status === 'connected'),
      autoForwardEnabled,
      session: active
        ? {
            id: active.id,
            host: active.host,
            hostName: active.hostName,
            user: active.user,
            port: active.port,
            identityFile: active.identityFile,
            proxyJump: active.proxyJump,
            remoteRoot: active.remoteRoot,
            localPort: active.localPort,
            remotePort: active.remotePort,
            status: active.status,
            error: active.error || '',
            connectedAt: active.connectedAt,
            remoteInfo: active.remoteInfo || null,
          }
        : null,
      forwards: listForwards(),
    };
  }

  function setAutoForwardEnabled(enabled) {
    autoForwardEnabled = Boolean(enabled);
    emitStatus();
    return autoForwardEnabled;
  }

  function getActiveProxyTarget() {
    if (!active || active.status !== 'connected' || !active.localPort) return null;
    return {
      host: '127.0.0.1',
      port: active.localPort,
      token: active.token,
      remoteHost: active.host,
      remoteRoot: active.remoteRoot,
    };
  }

  function resolveTargetWithConfig(input = {}) {
    const alias = sanitizeHostAlias(input.alias || input.host || '');
    const configHosts = listSshConfigHosts();
    const matched = alias
      ? configHosts.find((h) => h.alias.toLowerCase() === alias.toLowerCase())
      : null;

    const hostKey = (alias || input.hostName || '').toLowerCase();
    const password =
      input.password !== undefined && input.password !== ''
        ? String(input.password)
        : savedPasswordByHost.get(hostKey) || '';
    if (input.password) savedPasswordByHost.set(hostKey, String(input.password));

    if (matched) {
      return {
        alias: matched.alias,
        host: matched.alias,
        hostName: input.hostName || matched.hostName,
        user: input.user || matched.user,
        port: input.port ? validatePort(input.port, matched.port) : matched.port,
        identityFile: input.identityFile || matched.identityFile,
        proxyJump: input.proxyJump || matched.proxyJump,
        password,
      };
    }

    const hostName = sanitizeHostAlias(input.hostName || input.host || '');
    return {
      alias: '',
      host: hostName,
      hostName,
      user: sanitizeHostAlias(input.user || ''),
      port: validatePort(input.port, 22),
      identityFile: String(input.identityFile || '').trim(),
      proxyJump: String(input.proxyJump || '').trim(),
      password,
    };
  }

  const REMOTE_PATH_PREAMBLE =
    'export PATH="$HOME/.local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:/usr/local/bin:$PATH"; ' +
    'if [ -d "$HOME/.nvm/versions/node" ]; then _nv=$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1); [ -n "$_nv" ] && export PATH="$HOME/.nvm/versions/node/$_nv/bin:$PATH"; fi';

  async function testConnection(input = {}) {
    const target = resolveTargetWithConfig(input);
    const probe = [
      REMOTE_PATH_PREAMBLE,
      'echo "HOME=$(printf %s "$HOME")"',
      'echo "UNAME=$(uname -sm 2>/dev/null || echo unknown)"',
      'echo "NODE=$(command -v node 2>/dev/null || true)"',
      'echo "NODEVER=$(node -v 2>/dev/null || true)"',
      'echo "PY3=$(command -v python3 2>/dev/null || true)"',
    ].join('\n');
    const res = await runSshCommand(target, 'sh -s', {
      stdinBuffer: Buffer.from(`${probe}\n`, 'utf8'),
      timeoutMs: 18000,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `SSH 连接失败（exit ${res.code}）`);
    }
    const info = {};
    for (const line of res.stdout.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) info[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    return {
      ok: true,
      host: target.host,
      home: info.HOME || '/',
      uname: info.UNAME || '',
      nodePath: info.NODE || '',
      nodeVersion: info.NODEVER || '',
      python3Path: info.PY3 || '',
    };
  }

  async function listRemoteDirectory(input = {}, dirPath = '') {
    const target = resolveTargetWithConfig(input);
    const reqDir = String(dirPath || '').trim();
    const pyScript = `
import json, os, sys
req = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else os.path.expanduser("~")
if req.startswith("~"):
    req = os.path.expanduser(req)
cur = os.path.realpath(req)
if not os.path.isdir(cur):
    print(json.dumps({"error": "目录不存在: " + cur}))
    sys.exit(0)
parent = os.path.dirname(cur)
if parent == cur:
    parent = None
entries = []
try:
    for name in sorted(os.listdir(cur), key=lambda s: s.lower()):
        full = os.path.join(cur, name)
        if os.path.isdir(full):
            entries.append({
                "name": name,
                "path": full,
                "isDir": True,
                "hasDotDevatlas": os.path.isdir(os.path.join(full, ".devatlas")),
                "isGitRepo": os.path.exists(os.path.join(full, ".git")),
            })
except Exception as e:
    print(json.dumps({"error": str(e)}))
    sys.exit(0)
home = os.path.expanduser("~")
roots = [{"label": "~", "path": home}, {"label": "/", "path": "/"}]
print(json.dumps({"current": cur, "parent": parent, "roots": roots, "entries": entries[:500]}))
`.trim();
    const cmd = `python3 - ${shellQuote(reqDir)}`;
    const res = await runSshCommand(target, cmd, {
      stdinBuffer: Buffer.from(`${pyScript}\n`, 'utf8'),
      timeoutMs: 20000,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `读取远端目录失败（exit ${res.code}）`);
    }
    const parsed = JSON.parse(res.stdout.trim() || '{}');
    if (parsed.error) throw new Error(parsed.error);
    return parsed;
  }

  async function createRemoteDirectory(input = {}, parentDir = '', name = '') {
    const target = resolveTargetWithConfig(input);
    const cleanName = String(name || '').trim();
    if (!cleanName || /[\\/:*?"<>|\x00-\x1f]/.test(cleanName) || cleanName === '.' || cleanName === '..') {
      throw new Error('目录名称包含非法字符');
    }
    const targetPath = `${String(parentDir || '').replace(/\/+$/, '')}/${cleanName}`;
    const res = await runSshCommand(target, `mkdir -p ${shellQuote(targetPath)}`, { timeoutMs: 15000 });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || '创建远端目录失败');
    }
    return { ok: true, path: targetPath, name: cleanName };
  }

  function disconnect() {
    manualDisconnect = true;
    reconnectAttempts = 0;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (active) {
      if (active.tunnelProc) {
        try {
          active.tunnelProc.kill();
        } catch {}
      }
      active = null;
      emitStatus();
    }
    return { ok: true };
  }

  function scheduleAutoReconnect(droppedSession) {
    if (manualDisconnect || !droppedSession || reconnectTimer) return;
    if (reconnectAttempts >= 3) return;
    reconnectAttempts += 1;
    const delayMs = reconnectAttempts === 1 ? 1500 : reconnectAttempts === 2 ? 3500 : 7000;
    if (active && active.id === droppedSession.id) {
      active.status = 'reconnecting';
      active.error = `SSH 隧道波动，正在第 ${reconnectAttempts}/3 次自动重连…`;
      emitStatus();
    }
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      if (manualDisconnect || !active || active.id !== droppedSession.id) return;
      try {
        await connectHost({
          alias: droppedSession.host,
          host: droppedSession.host,
          hostName: droppedSession.hostName,
          user: droppedSession.user,
          port: droppedSession.port,
          identityFile: droppedSession.identityFile,
          proxyJump: droppedSession.proxyJump,
          remoteRoot: droppedSession.remoteRoot,
        });
        reconnectAttempts = 0;
        try {
          onReconnected?.();
        } catch {}
      } catch {
        if (!manualDisconnect && active && active.host === droppedSession.host && reconnectAttempts < 3) {
          scheduleAutoReconnect(active);
        }
      }
    }, delayMs);
    if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
  }

  async function connectHost(input = {}) {
    manualDisconnect = false;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const target = resolveTargetWithConfig(input);
    const remoteRoot = String(input.remoteRoot || '~').trim() || '~';

    // Close previous active tunnel if any
    if (active && active.tunnelProc) {
      try {
        active.tunnelProc.kill();
      } catch {}
    }

    const sessionId = crypto.randomUUID();
    active = {
      id: sessionId,
      host: target.host,
      hostName: target.hostName,
      user: target.user,
      port: target.port,
      identityFile: target.identityFile,
      proxyJump: target.proxyJump,
      remoteRoot,
      localPort: 0,
      remotePort: 0,
      token: '',
      status: 'connecting',
      error: '',
      tunnelProc: null,
      connectedAt: null,
      remoteInfo: null,
    };
    emitStatus();

    try {
      // 1. Probe remote host environment
      const probe = await testConnection(target);
      if (!probe.nodePath) {
        throw new Error(
          `远端服务器 (${target.host}) 未检测到 Node.js（需要 Node >= 18）。请在远端安装 Node.js 后重试。`
        );
      }
      const majorMatch = String(probe.nodeVersion || '').match(/^v(\d+)/);
      if (majorMatch && Number(majorMatch[1]) < 18) {
        throw new Error(`远端 Node.js 版本过低（${probe.nodeVersion}），DevAtlas 需要 Node >= 18。`);
      }

      const resolvedRoot =
        remoteRoot === '~'
          ? probe.home
          : remoteRoot.startsWith('~/')
            ? `${probe.home.replace(/\/+$/, '')}/${remoteRoot.slice(2)}`
            : remoteRoot;

      // 2. Single install under ~/.devatlas-server/current (VS Code style: install once in ~,
      //    auto-update in place on version bump, and clean up legacy versioned folders).
      const remoteBase = `${probe.home.replace(/\/+$/, '')}/${SERVER_REMOTE_DIR}`;
      const remoteDir = `${remoteBase}/current`;
      const versionFile = `${remoteDir}/.version`;
      const markerCheck = await runSshCommand(
        target,
        `if [ -f ${shellQuote(versionFile)} ] && [ "$(cat ${shellQuote(versionFile)} 2>/dev/null)" = ${shellQuote(pkgVersion)} ] && [ -f ${shellQuote(`${remoteDir}/server/index.js`)} ] && [ -d ${shellQuote(`${remoteDir}/node_modules/express`)} ]; then echo OK; else echo NEED; fi`,
        { timeoutMs: 15000 }
      );
      if (!markerCheck.stdout.includes('OK')) {
        const tarball = await createRemoteServerTarball();
        const deployCmd = [
          `mkdir -p ${shellQuote(remoteBase)}`,
          `rm -rf ${shellQuote(`${remoteDir}.next`)}`,
          `mkdir -p ${shellQuote(`${remoteDir}.next`)}`,
          `tar -xzf - -C ${shellQuote(`${remoteDir}.next`)}`,
          `printf '%s' ${shellQuote(pkgVersion)} > ${shellQuote(`${remoteDir}.next/.version`)}`,
          `rm -rf ${shellQuote(remoteDir)}`,
          `mv ${shellQuote(`${remoteDir}.next`)} ${shellQuote(remoteDir)}`,
          // Clean up any legacy ~/.devatlas-server/1.x.x version directories so ~ stays clean.
          // NOTE: use `if ... then ... fi` (never `[ -d "$d" ] && ...`), otherwise an empty glob
          // makes the loop exit with code 1!
          `(for d in ${shellQuote(remoteBase)}/[0-9]*; do if [ -d "$d" ]; then rm -rf "$d"; fi; done; true)`,
        ].join(' && ');
        const deployRes = await runSshCommand(target, deployCmd, {
          stdinBuffer: tarball,
          timeoutMs: 60000,
        });
        if (deployRes.code !== 0) {
          throw new Error(deployRes.stderr.trim() || `部署远端 DevAtlas Server 失败（code ${deployRes.code}）`);
        }
      }

      // 3. Reuse existing healthy remote daemon for this project root (preserves live remote
      //    AI terminals across disconnects/reconnects) or launch a singleton daemon cleanly.
      const rootHash = crypto.createHash('sha1').update(resolvedRoot).digest('hex').slice(0, 12);
      const daemonDir = `${remoteBase}/daemons`;
      const daemonFile = `${daemonDir}/${rootHash}.json`;
      const logFile = `${daemonDir}/${rootHash}.log`;
      const newToken = crypto.randomBytes(24).toString('hex');
      const readyFile = `${daemonDir}/${rootHash}.ready.json`;
      const nodeBin = probe.nodePath || 'node';

      const reuseCheckPy = `
import json, os, signal, socket, sys
f = sys.argv[1]
want_ver = sys.argv[2]
if not os.path.isfile(f):
    sys.exit(1)
try:
    d = json.load(open(f, 'r', encoding='utf-8'))
except Exception:
    sys.exit(1)
pid = int(d.get('pid') or 0)
port = int(d.get('port') or 0)
token = str(d.get('token') or '')
ver = str(d.get('version') or '')
if pid <= 0 or port <= 0 or not token:
    sys.exit(1)
try:
    os.kill(pid, 0)
except Exception:
    sys.exit(1)
if ver != want_ver:
    try:
        os.kill(pid, signal.SIGTERM)
    except Exception:
        pass
    sys.exit(1)
try:
    s = socket.create_connection(('127.0.0.1', port), timeout=1.5)
    s.close()
except Exception:
    sys.exit(1)
print(json.dumps({'reused': True, 'port': port, 'pid': pid, 'token': token}))
`.trim();

      let remoteMeta = null;
      let token = newToken;
      const reuseRes = await runSshCommand(
        target,
        `python3 - ${shellQuote(daemonFile)} ${shellQuote(pkgVersion)}`,
        { stdinBuffer: Buffer.from(`${reuseCheckPy}\n`, 'utf8'), timeoutMs: 12000 }
      );
      if (reuseRes.code === 0 && reuseRes.stdout.trim()) {
        try {
          const reused = JSON.parse(reuseRes.stdout.trim());
          if (reused && reused.reused && reused.port && reused.token) {
            remoteMeta = reused;
            token = reused.token;
          }
        } catch {}
      }

      if (!remoteMeta) {
        const launchCmd = [
          REMOTE_PATH_PREAMBLE,
          `mkdir -p ${shellQuote(resolvedRoot)} ${shellQuote(daemonDir)}`,
          `rm -f ${shellQuote(readyFile)}`,
          `nohup env DEVATLAS_REMOTE_MODE=1 DEVATLAS_REMOTE_TOKEN=${shellQuote(token)} DEVATLAS_READY_FILE=${shellQuote(readyFile)} PORT=0 HOST=127.0.0.1 ${shellQuote(nodeBin)} ${shellQuote(`${remoteDir}/server/index.js`)} --prod --remote-root ${shellQuote(resolvedRoot)} > ${shellQuote(logFile)} 2>&1 < /dev/null &`,
          `i=0`,
          `while [ ! -s ${shellQuote(readyFile)} ] && [ $i -lt 100 ]; do sleep 0.2 2>/dev/null || sleep 1; i=$((i+1)); done`,
          `if [ -s ${shellQuote(readyFile)} ]; then cat ${shellQuote(readyFile)}; else echo "ERR:$(tail -n 30 ${shellQuote(logFile)} 2>/dev/null)"; exit 1; fi`,
        ].join('\n');

        const launchRes = await runSshCommand(target, 'sh -s', {
          stdinBuffer: Buffer.from(`${launchCmd}\n`, 'utf8'),
          timeoutMs: 30000,
        });
        if (launchRes.code !== 0) {
          throw new Error(
            launchRes.stdout.trim() || launchRes.stderr.trim() || '启动远端 DevAtlas Server 失败'
          );
        }

        try {
          remoteMeta = JSON.parse(launchRes.stdout.trim());
        } catch {
          throw new Error(`解析远端服务启动信息失败：${launchRes.stdout.slice(0, 300)}`);
        }

        // Persist singleton daemon record for future fast reuse
        const daemonRecord = JSON.stringify({
          pid: remoteMeta.pid,
          port: remoteMeta.port,
          token,
          version: pkgVersion,
          root: resolvedRoot,
          startedAt: new Date().toISOString(),
        });
        await runSshCommand(
          target,
          `mkdir -p ${shellQuote(daemonDir)} && cat > ${shellQuote(daemonFile)} && chmod 600 ${shellQuote(daemonFile)}`,
          { stdinBuffer: Buffer.from(`${daemonRecord}\n`, 'utf8'), timeoutMs: 10000 }
        ).catch(() => {});
      }

      const remotePort = Number(remoteMeta.port);
      if (!remotePort) throw new Error('远端服务未返回有效监听端口');

      // 4. Establish local SSH port-forward tunnel
      const localPort = await findFreePort('127.0.0.1');
      const { args, hostSpec } = buildSshBaseArgs(target, {
        noCommand: true,
        exitOnForwardFailure: true,
        forwards: [`127.0.0.1:${localPort}:127.0.0.1:${remotePort}`],
      });
      const askpass = createAskpassHelper(target.password);
      const tunnelProc = spawn('ssh', [...args, hostSpec], {
        env: { ...process.env, ...askpass.env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let tunnelErr = '';
      tunnelProc.stderr.on('data', (c) => {
        tunnelErr = `${tunnelErr}${c.toString('utf8')}`.slice(-1000);
      });
      tunnelProc.on('close', (code) => {
        askpass.cleanup();
        if (active && active.id === sessionId) {
          const wasConnected = active.status === 'connected';
          active.status = 'disconnected';
          active.error = tunnelErr.trim() || `SSH 隧道已断开（code ${code ?? 0}）`;
          active.tunnelProc = null;
          emitStatus();
          if (wasConnected && !manualDisconnect) {
            scheduleAutoReconnect(active);
          }
        }
      });

      // Wait until health endpoint responds through the tunnel
      const deadline = Date.now() + SERVER_READY_TIMEOUT_MS;
      let healthy = null;
      while (Date.now() < deadline) {
        if (tunnelProc.exitCode !== null) {
          throw new Error(tunnelErr.trim() || `SSH 隧道建立失败（exit ${tunnelProc.exitCode}）`);
        }
        const ping = await pingTunnelHealth(localPort, token);
        if (ping.ok) {
          healthy = ping.body;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }

      if (!healthy) {
        try {
          tunnelProc.kill();
        } catch {}
        throw new Error(tunnelErr.trim() || 'SSH 隧道健康检查超时');
      }

      active = {
        ...active,
        remoteRoot: resolvedRoot,
        localPort,
        remotePort,
        token,
        status: 'connected',
        error: '',
        tunnelProc,
        connectedAt: new Date().toISOString(),
        remoteInfo: {
          uname: probe.uname,
          nodeVersion: probe.nodeVersion,
          python3: Boolean(probe.python3Path),
          pid: remoteMeta.pid || null,
          root: healthy.root || resolvedRoot,
        },
      };
      reconnectAttempts = 0;
      emitStatus();
      return { ok: true, session: getStatus().session };
    } catch (error) {
      if (active && active.id === sessionId) {
        active.status = 'error';
        active.error = error.message || String(error);
        emitStatus();
      }
      throw error;
    }
  }

  async function reconnect() {
    if (!active) throw new Error('当前没有可重连的 SSH 会话');
    return connectHost({
      alias: active.host,
      host: active.host,
      hostName: active.hostName,
      user: active.user,
      port: active.port,
      identityFile: active.identityFile,
      proxyJump: active.proxyJump,
      remoteRoot: active.remoteRoot,
    });
  }

  // ---------------- Dynamic SSH Port Forwarding ----------------

  function listForwards() {
    return Array.from(forwards.values()).map((f) => ({
      id: f.id,
      host: f.host,
      localPort: f.localPort,
      remoteHost: f.remoteHost,
      remotePort: f.remotePort,
      label: f.label,
      auto: Boolean(f.auto),
      status: f.status,
      error: f.error || '',
      url: `http://127.0.0.1:${f.localPort}`,
      createdAt: f.createdAt,
    }));
  }

  async function addForward(input = {}) {
    const hostInput = input.host || active?.host;
    if (!hostInput) throw new Error('请先选择或连接 SSH 主机');
    const target = resolveTargetWithConfig({ host: hostInput, ...input });
    const remotePort = validatePort(input.remotePort, 0);
    if (!remotePort) throw new Error('请填写有效的远端端口（1–65535）');
    const localPort = input.localPort
      ? validatePort(input.localPort, 0)
      : remotePort;
    if (!localPort) throw new Error('请填写有效的本地端口（1–65535）');
    const remoteHost = sanitizeHostAlias(input.remoteHost || '127.0.0.1') || '127.0.0.1';
    const label = String(input.label || '').trim().slice(0, 80);

    // Prevent duplicate localPort collisions
    for (const existing of forwards.values()) {
      if (existing.localPort === localPort && existing.status === 'active') {
        throw new Error(`本地端口 ${localPort} 已被另一条转发占用`);
      }
    }

    const id = crypto.randomUUID();
    const { args, hostSpec } = buildSshBaseArgs(target, {
      noCommand: true,
      exitOnForwardFailure: true,
      forwards: [`127.0.0.1:${localPort}:${remoteHost}:${remotePort}`],
    });
    const askpass = createAskpassHelper(target.password);
    const proc = spawn('ssh', [...args, hostSpec], {
      env: { ...process.env, ...askpass.env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const entry = {
      id,
      host: target.host,
      localPort,
      remoteHost,
      remotePort,
      label: label || `${remoteHost}:${remotePort}`,
      auto: Boolean(input.auto),
      status: 'starting',
      error: '',
      proc,
      createdAt: new Date().toISOString(),
    };
    forwards.set(id, entry);

    let errBuf = '';
    proc.stderr.on('data', (c) => {
      errBuf = `${errBuf}${c.toString('utf8')}`.slice(-600);
    });
    proc.on('close', (code) => {
      askpass.cleanup();
      const item = forwards.get(id);
      if (item) {
        item.status = 'stopped';
        item.error = errBuf.trim() || (code ? `隧道退出（code ${code}）` : '');
        item.proc = null;
        emitStatus();
      }
    });

    // Wait briefly to confirm local port actually bound without ExitOnForwardFailure
    const ok = await new Promise((resolve) => {
      const startedAt = Date.now();
      const check = () => {
        if (proc.exitCode !== null) return resolve(false);
        const sock = net.createConnection({ host: '127.0.0.1', port: localPort });
        sock.once('connect', () => {
          sock.destroy();
          resolve(true);
        });
        sock.once('error', () => {
          sock.destroy();
          if (Date.now() - startedAt > 6000) return resolve(false);
          setTimeout(check, 200);
        });
      };
      setTimeout(check, 300);
    });

    if (!ok) {
      try {
        proc.kill();
      } catch {}
      forwards.delete(id);
      throw new Error(errBuf.trim() || `无法建立端口转发 127.0.0.1:${localPort} → ${remoteHost}:${remotePort}`);
    }

    entry.status = 'active';
    emitStatus();
    return listForwards().find((f) => f.id === id);
  }

  function removeForward(id) {
    const entry = forwards.get(id);
    if (!entry) return false;
    if (entry.proc) {
      try {
        entry.proc.kill();
      } catch {}
    }
    forwards.delete(id);
    emitStatus();
    return true;
  }

  function isLoopbackHost(hostname) {
    const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '::1' || h === '::';
  }

  function isPortFree(port, host = '127.0.0.1') {
    return new Promise((resolve) => {
      const tester = net.createServer();
      tester.unref();
      tester.once('error', () => resolve(false));
      tester.once('listening', () => tester.close(() => resolve(true)));
      tester.listen(port, host);
    });
  }

  async function ensureForwardForPort({ host = '', remotePort, label = '', auto = true } = {}) {
    const targetHost = host || active?.host;
    const rPort = validatePort(remotePort, 0);
    if (!targetHost || !rPort) throw new Error('无效的远端端口或 SSH 主机');

    // Reuse existing active forward for the same (host, remotePort)
    for (const existing of forwards.values()) {
      if (
        existing.status === 'active' &&
        existing.host === targetHost &&
        existing.remotePort === rPort
      ) {
        return { forward: listForwards().find((f) => f.id === existing.id), reused: true };
      }
    }

    // Deduplicate concurrent forward requests for the same port
    const key = `${targetHost}:${rPort}`;
    if (pendingForwardsByPort.has(key)) {
      return pendingForwardsByPort.get(key);
    }

    const job = (async () => {
      // Prefer same local port (essential for OAuth redirect_uri), fall back to free port if busy
      let localPort = rPort;
      const free = await isPortFree(rPort, '127.0.0.1');
      if (!free) {
        localPort = await findFreePort('127.0.0.1');
      }
      const fwd = await addForward({
        host: targetHost,
        localPort,
        remoteHost: '127.0.0.1',
        remotePort: rPort,
        label: label || `Auto :${rPort}`,
        auto,
      });
      return { forward: fwd, reused: false };
    })();

    pendingForwardsByPort.set(key, job);
    try {
      return await job;
    } finally {
      pendingForwardsByPort.delete(key);
    }
  }

  /**
   * VS Code Remote-SSH style URL opener:
   *  - External URLs open directly in the user's local default browser (also auto-forwarding
   *    any localhost OAuth `redirect_uri` / `callback` port in query parameters!).
   *  - Loopback URLs (localhost / 127.0.0.1 / 0.0.0.0 / [::1]) automatically create or reuse
   *    an SSH local port forward, rewrite host:port to 127.0.0.1:<localPort>, and open locally.
   */
  async function resolveAndOpenRemoteUrl(rawUrl, { openExternal } = {}) {
    const value = String(rawUrl || '').trim();
    if (!/^https?:\/\//i.test(value)) {
      throw new Error('仅支持 http(s):// 链接');
    }
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error(`无效链接：${value}`);
    }

    let finalUrl = value;
    let forwarded = null;

    if (active && active.status === 'connected') {
      if (isLoopbackHost(parsed.hostname)) {
        const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
        const rPort = parsed.port ? validatePort(parsed.port, defaultPort) : defaultPort;
        if (rPort && rPort !== active.remotePort) {
          const ensured = await ensureForwardForPort({
            host: active.host,
            remotePort: rPort,
            label: `Auto :${rPort}`,
            auto: true,
          });
          forwarded = ensured.forward;
          const rewritten = new URL(value);
          rewritten.hostname = '127.0.0.1';
          rewritten.port = String(forwarded.localPort);
          finalUrl = rewritten.toString();
        }
      } else {
        // Check OAuth query params (`redirect_uri`, `callback`, etc.) for loopback callback ports!
        for (const [, paramVal] of parsed.searchParams.entries()) {
          if (!/^https?:\/\//i.test(paramVal)) continue;
          try {
            const cbUrl = new URL(paramVal);
            if (isLoopbackHost(cbUrl.hostname) && cbUrl.port) {
              const cbPort = validatePort(cbUrl.port, 0);
              if (cbPort) {
                const ensured = await ensureForwardForPort({
                  host: active.host,
                  remotePort: cbPort,
                  label: `OAuth :${cbPort}`,
                  auto: true,
                });
                forwarded = ensured.forward;
              }
            }
          } catch {}
        }
      }
    }

    if (typeof openExternal === 'function') {
      await openExternal(finalUrl);
    }
    return {
      ok: true,
      kind: 'url',
      originalUrl: value,
      openedUrl: finalUrl,
      target: finalUrl,
      name: finalUrl,
      forwarded,
    };
  }

  async function handleRemotePortsEvent({ added = [], removed = [] } = {}) {
    if (!active || active.status !== 'connected') return;
    const host = active.host;

    // Auto-clean auto-forwarded ports whose remote listener stopped
    if (Array.isArray(removed) && removed.length) {
      const removedSet = new Set(removed.map(Number));
      for (const entry of Array.from(forwards.values())) {
        if (entry.auto && entry.host === host && removedSet.has(entry.remotePort)) {
          removeForward(entry.id);
        }
      }
    }

    if (!autoForwardEnabled || !Array.isArray(added) || !added.length) return;
    for (const rawPort of added) {
      const port = validatePort(rawPort, 0);
      if (!port || port === active.remotePort) continue;
      try {
        const { forward, reused } = await ensureForwardForPort({
          host,
          remotePort: port,
          label: `Auto :${port}`,
          auto: true,
        });
        if (!reused && forward && typeof broadcast === 'function') {
          broadcast({
            type: 'ssh-port-auto-forwarded',
            forward,
          });
        }
      } catch (err) {
        console.error('[ssh] auto-forward failed for port', port, err.message);
      }
    }
  }

  async function scanRemotePorts(input = {}) {
    const hostInput = input.host || active?.host;
    if (!hostInput) throw new Error('请先选择或连接 SSH 主机');
    const target = resolveTargetWithConfig({ host: hostInput, ...input });
    const pyScript = `
import json, re, subprocess
out = ""
for cmd in [["ss", "-tlnpH"], ["ss", "-tlnH"], ["netstat", "-tln"]]:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=5)
        if r.returncode == 0 and r.stdout.strip():
            out = r.stdout
            break
    except Exception:
        pass
ports = {}
for line in out.splitlines():
    m = re.search(r'(?:127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\]|\\[::\\]|\\*):(\\d+)', line)
    if not m:
        continue
    p = int(m.group(1))
    if p == 22 or p <= 0:
        continue
    proc = ""
    pm = re.search(r'"([^"]+)"', line)
    if pm:
        proc = pm.group(1)
    if p not in ports or (proc and not ports[p]["process"]):
        ports[p] = {"port": p, "process": proc}
print(json.dumps(sorted(ports.values(), key=lambda x: x["port"])))
`.trim();
    const res = await runSshCommand(target, 'python3 -', {
      stdinBuffer: Buffer.from(`${pyScript}\n`, 'utf8'),
      timeoutMs: 12000,
    });
    if (res.code !== 0) return [];
    try {
      const list = JSON.parse(res.stdout.trim() || '[]');
      // Filter out DevAtlas's own remote server port
      return list.filter((item) => item && item.port !== active?.remotePort);
    } catch {
      return [];
    }
  }

  function openInVsCode({ isRemote = false, host = '', root = '' } = {}) {
    return new Promise((resolve, reject) => {
      const codeBin = process.platform === 'win32' ? 'code.cmd' : 'code';
      const args =
        isRemote && host
          ? ['--remote', `ssh-remote+${host}`, root || '/']
          : [root || '.'];
      const child = spawn(codeBin, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: process.platform === 'win32',
      });
      child.once('error', (err) => reject(new Error(`未检测到 VS Code CLI (code)：${err.message}`)));
      child.unref();
      resolve({ ok: true, command: `${codeBin} ${args.join(' ')}` });
    });
  }

  function stopAll() {
    disconnect();
    for (const id of Array.from(forwards.keys())) {
      removeForward(id);
    }
    savedPasswordByHost.clear();
  }

  return {
    SSH_CONFIG_FILE,
    listHosts: listSshConfigHosts,
    upsertHost: upsertSshConfigHost,
    deleteHost: deleteSshConfigHost,
    testConnection,
    listRemoteDirectory,
    createRemoteDirectory,
    connectHost,
    disconnect,
    reconnect,
    getStatus,
    getActiveProxyTarget,
    setAutoForwardEnabled,
    listForwards,
    addForward,
    removeForward,
    ensureForwardForPort,
    resolveAndOpenRemoteUrl,
    handleRemotePortsEvent,
    scanRemotePorts,
    openInVsCode,
    stopAll,
  };
}

module.exports = {
  createSshManager,
  createRemoteServerTarball,
  parseSshConfig,
  listSshConfigHosts,
  upsertSshConfigHost,
  deleteSshConfigHost,
};
