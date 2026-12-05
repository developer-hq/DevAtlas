const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { readFileStat } = require('../cli/BaseCliProvider');

const INSTALL_HINT_WIN =
  '未找到可用的 Shell。建议安装 Git for Windows（自带 Git Bash），或使用系统 PowerShell / cmd。';
const INSTALL_HINT_POSIX =
  '未找到可用的 Shell（bash / zsh / sh）。请检查系统环境或设置 DEVATLAS_SHELL_PATH。';

function installHint() {
  return process.platform === 'win32' ? INSTALL_HINT_WIN : INSTALL_HINT_POSIX;
}

function isUsableFile(file) {
  if (!file) return false;
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// WSL 的 System32\bash.exe 会把终端悄悄切进 Linux 发行版，除非用户显式指定，否则跳过。
function isWslBash(file) {
  const normalized = path.resolve(String(file || '')).toLowerCase().replace(/\\/g, '/');
  return /\/windows\/system32\/bash\.exe$/.test(normalized);
}

function lookup(command) {
  const tool = process.platform === 'win32' ? 'where' : 'which';
  try {
    const result = spawnSync(tool, [command], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
    if (result.error || result.status !== 0 || !result.stdout) return '';
    for (const line of String(result.stdout).split(/\r?\n/)) {
      const candidate = line.trim();
      if (candidate && isUsableFile(candidate)) return candidate;
    }
  } catch {}
  return '';
}

function baseName(file) {
  return path.basename(String(file || '')).toLowerCase();
}

function shellName(cli) {
  const base = baseName(cli);
  if (base === 'bash.exe' || base === 'bash') {
    return process.platform === 'win32' && /git/i.test(String(cli || '')) ? 'Git Bash' : 'bash';
  }
  if (base === 'zsh' || base === 'zsh.exe') return 'zsh';
  if (base === 'pwsh.exe' || base === 'pwsh' || base === 'powershell.exe' || base === 'powershell') {
    return 'PowerShell';
  }
  if (base === 'cmd.exe' || base === 'cmd') return 'cmd';
  if (base === 'fish') return 'fish';
  return base.replace(/\.exe$/i, '') || 'shell';
}

class ShellDetector {
  constructor() {
    this._cache = { key: '', value: null };
  }

  windowsCandidates() {
    const list = [];
    const home = os.homedir();
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    list.push(path.join(programFiles, 'Git', 'bin', 'bash.exe'));
    list.push(path.join(programFiles, 'Git', 'usr', 'bin', 'bash.exe'));
    list.push(path.join(programFilesX86, 'Git', 'bin', 'bash.exe'));
    list.push(path.join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe'));
    return list;
  }

  resolveWindows(override) {
    const raw = String(override || '').trim();
    if (raw) return path.isAbsolute(raw) || /[\\/]/.test(raw) ? path.resolve(raw) : raw;
    // 1. 优先 Git Bash（Windows 上最接近真实 bash 的体验）。
    for (const candidate of this.windowsCandidates()) {
      if (isUsableFile(candidate)) return candidate;
    }
    const whereBash = lookup('bash');
    if (whereBash && !isWslBash(whereBash)) return whereBash;
    // 2. PowerShell Core。
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const pwshCandidates = [
      lookup('pwsh'),
      path.join(programFiles, 'PowerShell', '7', 'pwsh.exe'),
    ];
    for (const candidate of pwshCandidates) {
      if (candidate && isUsableFile(candidate)) return candidate;
    }
    // 3. Windows PowerShell。
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const powershellCandidates = [
      path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      lookup('powershell'),
    ];
    for (const candidate of powershellCandidates) {
      if (candidate && isUsableFile(candidate)) return candidate;
    }
    // 4. cmd.exe。
    const comspec = process.env.COMSPEC || path.join(systemRoot, 'System32', 'cmd.exe');
    return comspec || 'cmd.exe';
  }

  resolvePosix(override) {
    const raw = String(override || '').trim();
    if (raw) return path.isAbsolute(raw) || /[\\/]/.test(raw) ? path.resolve(raw) : raw;
    const envShell = String(process.env.SHELL || '').trim();
    if (envShell && isUsableFile(envShell)) return envShell;
    for (const candidate of ['/bin/bash', '/bin/zsh', '/usr/bin/bash', '/bin/sh']) {
      if (isUsableFile(candidate)) return candidate;
    }
    return lookup('bash') || lookup('sh');
  }

  resolveCli(override) {
    return process.platform === 'win32'
      ? this.resolveWindows(override)
      : this.resolvePosix(override);
  }

  _probeVersion(cli) {
    let args;
    let pattern;
    const base = baseName(cli);
    if (base === 'bash' || base === 'bash.exe') {
      args = ['--version'];
      pattern = /version\s+(\d+(?:\.\d+)+)/i;
    } else if (base === 'zsh' || base === 'zsh.exe') {
      args = ['--version'];
      pattern = /zsh\s+(\d+(?:\.\d+)+)/i;
    } else if (
      base === 'pwsh.exe' ||
      base === 'pwsh' ||
      base === 'powershell.exe' ||
      base === 'powershell'
    ) {
      args = ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'];
      pattern = /(\d+(?:\.\d+)+)/;
    } else if (base === 'cmd.exe' || base === 'cmd') {
      args = ['/c', 'ver'];
      pattern = /version\s+([\d.]+)/i;
    } else {
      args = ['--version'];
      pattern = /(\d+(?:\.\d+)+)/;
    }
    try {
      const result = spawnSync(cli, args, {
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
      });
      if (result.error) return '';
      const output = String(result.stdout || '') + '\n' + String(result.stderr || '');
      const match = output.match(pattern);
      return match ? match[1] : '';
    } catch {
      return '';
    }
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
    const name = shellName(cli);
    const versionNumber = this._probeVersion(cli);
    const value = {
      found: true,
      cli,
      version: versionNumber ? `${name} ${versionNumber}` : name,
      node: process.execPath,
      hint: '',
    };
    this._cache = { key: cacheKey, value };
    return { ...value };
  }

  clearCache() {
    this._cache = { key: '', value: null };
  }

  isTrusted() {
    return true;
  }

  ensureTrust() {
    return { changed: false, reason: 'not-required' };
  }
}

module.exports = {
  ShellDetector,
  installHint,
  shellName,
};
