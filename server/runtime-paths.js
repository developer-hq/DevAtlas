'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_ROOT = path.resolve(__dirname, '..');

let cachedNodeExecutable = null;

function isElectronRuntime() {
  return Boolean(process.versions && process.versions.electron);
}

/**
 * Resolve a path relative to the DevAtlas repo root (or an already-absolute path),
 * automatically swapping `app.asar` -> `app.asar.unpacked` when that unpacked file exists.
 */
function resolveUnpackedPath(...segments) {
  const target =
    segments.length && path.isAbsolute(String(segments[0] || ''))
      ? path.resolve(...segments)
      : path.resolve(APP_ROOT, ...segments);

  if (target.includes('app.asar') && !target.includes('app.asar.unpacked')) {
    const unpacked = target.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
    try {
      if (fs.existsSync(unpacked)) return unpacked;
    } catch {}
  }
  return target;
}

function isExecutableFile(filePath) {
  if (!filePath) return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Find a real `node` executable when running inside Electron (`process.versions.electron`).
 * Outside Electron, simply returns `process.execPath`.
 * Falls back to `process.execPath` if no system `node` binary is found.
 */
function resolveNodeExecutable({ force = false } = {}) {
  if (!isElectronRuntime()) return process.execPath;
  if (!force && cachedNodeExecutable) return cachedNodeExecutable;

  const candidates = [];
  if (process.env.DEVATLAS_NODE_PATH) {
    candidates.push(process.env.DEVATLAS_NODE_PATH);
  }

  const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim().replace(/^"|"$/g, '');
    if (trimmed) candidates.push(path.join(trimmed, exeName));
  }

  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      path.join(programFiles, 'nodejs', 'node.exe'),
      path.join(programFilesX86, 'nodejs', 'node.exe'),
      path.join(localAppData, 'Programs', 'nodejs', 'node.exe'),
      path.join(os.homedir(), 'scoop', 'shims', 'node.exe'),
      path.join(os.homedir(), '.volta', 'bin', 'node.exe')
    );
    if (process.env.NVM_SYMLINK) {
      candidates.push(path.join(process.env.NVM_SYMLINK, 'node.exe'));
    }
  } else {
    candidates.push(
      '/opt/homebrew/bin/node',
      '/usr/local/bin/node',
      '/usr/bin/node',
      path.join(os.homedir(), '.volta', 'bin', 'node'),
      path.join(os.homedir(), '.local', 'bin', 'node'),
      path.join(os.homedir(), '.nvm', 'current', 'bin', 'node')
    );
  }

  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const resolved = path.resolve(candidate);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    if (isExecutableFile(resolved)) {
      cachedNodeExecutable = resolved;
      return resolved;
    }
  }

  cachedNodeExecutable = process.execPath;
  return process.execPath;
}

function usesElectronAsNode(executablePath) {
  if (!isElectronRuntime()) return false;
  const target = executablePath || process.execPath;
  try {
    const a = path.resolve(target);
    const b = path.resolve(process.execPath);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return target === process.execPath;
  }
}

function withNodeSpawnEnv(baseEnv = process.env, executablePath = null) {
  const env = { ...baseEnv };
  if (usesElectronAsNode(executablePath || resolveNodeExecutable())) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }
  return env;
}

module.exports = {
  APP_ROOT,
  isElectronRuntime,
  resolveUnpackedPath,
  resolveNodeExecutable,
  usesElectronAsNode,
  withNodeSpawnEnv,
};
