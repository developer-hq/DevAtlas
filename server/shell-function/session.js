const os = require('os');
const path = require('path');
const store = require('../store');

// 按 shell 类型挑选最自然的交互参数：Bash 登录交互、zsh 登录交互、
// PowerShell 仅关闭 banner；其它 shell 不强行加参数。
function shellArgs(cli) {
  const base = path.basename(String(cli || '')).toLowerCase();
  if (base === 'bash.exe' || base === 'bash') return ['--login', '-i'];
  if (base === 'zsh' || base === 'zsh.exe') return ['-l', '-i'];
  if (
    base === 'pwsh.exe' ||
    base === 'pwsh' ||
    base === 'powershell.exe' ||
    base === 'powershell'
  ) {
    return ['-NoLogo'];
  }
  return [];
}

class ShellSessionStrategy {
  buildStartSpec({ conv, node, cwd, settings = {}, info = {} } = {}) {
    const env = { ...process.env };
    delete env.NO_COLOR;
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.FORCE_COLOR = '1';
    env.DEVATLAS_SERVER =
      process.env.DEVATLAS_SERVER || `http://127.0.0.1:${process.env.PORT || 5178}`;
    env.DEVATLAS_NODE_ID = node?.id ? String(node.id) : '';
    env.DEVATLAS_CONV_ID = String(conv?.id || '');
    env.DEVATLAS_CLI_TYPE = 'shell';
    env.DEVATLAS_WORKDOC_FILE = path.join(store.DATA_DIR, node?.workdoc || '');
    try {
      env.DEVATLAS_GLOBAL_WORKDOC_FILE = require('../workdoc').GLOBAL_FILE;
    } catch {
      env.DEVATLAS_GLOBAL_WORKDOC_FILE = process.env.DEVATLAS_GLOBAL_WORKDOC_FILE || '';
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
      env.LANG = env.LANG || 'en_US.UTF-8';
    }

    return {
      file: info.cli,
      args: shellArgs(info.cli),
      env,
      meta: { cwd },
    };
  }

  getReadyConfig() {
    return { minWarmupMs: 500, isReady: () => true };
  }

  matchesAuthError() {
    return false;
  }
}

module.exports = { ShellSessionStrategy, shellArgs };
