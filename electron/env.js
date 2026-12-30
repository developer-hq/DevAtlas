'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const PATH_START = '__DEVATLAS_PATH_START__';
const PATH_END = '__DEVATLAS_PATH_END__';

function getNvmNodeBins(homeDir) {
  const nvmDir = path.join(homeDir, '.nvm', 'versions', 'node');
  try {
    if (!fs.existsSync(nvmDir)) return [];
    const entries = fs
      .readdirSync(nvmDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }));
    return entries
      .map((ver) => path.join(nvmDir, ver, 'bin'))
      .filter((binDir) => fs.existsSync(binDir));
  } catch {
    return [];
  }
}

function readLoginShellPath() {
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  try {
    const output = execFileSync(
      shell,
      ['-ilc', `printf '${PATH_START}%s${PATH_END}' "$PATH"`],
      {
        timeout: 3000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env: {
          ...process.env,
          // Prevent interactive prompts or pagers inside shell rc files
          PAGER: 'cat',
          TERM: process.env.TERM || 'xterm-256color',
        },
      }
    );
    if (!output) return '';
    const startIdx = output.indexOf(PATH_START);
    const endIdx = output.indexOf(PATH_END);
    if (startIdx !== -1 && endIdx > startIdx) {
      return output.slice(startIdx + PATH_START.length, endIdx).trim();
    }
    const lines = output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return lines[lines.length - 1] || '';
  } catch {
    return '';
  }
}

function mergePaths(parts, delimiter) {
  const seen = new Set();
  const result = [];
  for (const part of parts) {
    if (!part) continue;
    for (const entry of String(part).split(delimiter)) {
      const trimmed = entry.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result.join(delimiter);
}

/**
 * Hydrate PATH, proxy, CLI auth env vars, and locale when DevAtlas runs as a
 * packaged GUI app (macOS Finder/Dock, Linux desktop, or Windows).
 */
function hydrateEnvironment() {
  if (process.platform === 'darwin' && !process.env.LANG) {
    process.env.LANG = 'en_US.UTF-8';
  }

  try {
    const { applySystemEnv } = require('../server/remote-env');
    applySystemEnv(process.env, { force: true, includePath: true });
  } catch {}

  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return;
  }

  const homeDir = os.homedir();
  const loginPath = readLoginShellPath();
  const extraDirs = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    path.join(homeDir, '.local', 'bin'),
    path.join(homeDir, '.bun', 'bin'),
    path.join(homeDir, '.cargo', 'bin'),
    path.join(homeDir, '.volta', 'bin'),
    path.join(homeDir, '.npm-global', 'bin'),
    ...getNvmNodeBins(homeDir),
  ].filter((dir) => {
    try {
      return fs.existsSync(dir);
    } catch {
      return false;
    }
  });

  process.env.PATH = mergePaths([loginPath, process.env.PATH || '', ...extraDirs], ':');
}

module.exports = { hydrateEnvironment };
