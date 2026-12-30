const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../store');
const workdoc = require('../workdoc');
const {
  resolveUnpackedPath,
  resolveNodeExecutable,
  usesElectronAsNode,
} = require('../runtime-paths');

const PROMPT_RE = /[❯>›]|Try "|bypass permissions|Claude Code/i;

/**
 * Claude Code 交互式 PTY 会话策略。
 * 负责启动参数 / 环境变量构造、就绪探测、粘贴投递与鉴权错误识别。
 */
class ClaudeSessionStrategy {
  sanitizeName(value) {
    return String(value || '')
      .replace(/[\r\n\t"]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
  }

  resolveRoleProfile(settings = {}, agentRole = 'worker') {
    const role = agentRole === 'intake' || agentRole === 'master' ? agentRole : 'worker';
    const validEfforts = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
    const pickEffort = (val, fallback) => {
      const s = String(val || '').trim().toLowerCase();
      return validEfforts.has(s) ? s : fallback;
    };
    const sharedModel = String(settings.model || '').trim();
    if (role === 'intake') {
      return {
        model: String(settings.claudeIntakeModel || '').trim() || 'sonnet',
        effort: pickEffort(settings.intakeEffort, 'low'),
      };
    }
    if (role === 'master') {
      return {
        model: String(settings.claudeMasterModel || '').trim() || sharedModel,
        effort: pickEffort(settings.masterEffort, 'high'),
      };
    }
    return {
      model: String(settings.claudeWorkerModel || '').trim() || sharedModel,
      effort: pickEffort(settings.workerEffort, 'medium'),
    };
  }

  buildStartSpec({
    conv = {},
    node = {},
    cwd,
    settings = {},
    contextText = '',
    snapshotFile = null,
    resume = false,
    info,
    agentRole = 'worker',
  } = {}) {
    if (!info || !info.found || !info.cli) {
      throw new Error((info && info.hint) || '未找到 Claude Code CLI');
    }

    const rest = [];
    if (conv.sessionId) {
      if (resume) rest.push('--resume', conv.sessionId);
      else rest.push('--session-id', conv.sessionId);
    }
    const name = this.sanitizeName(conv.title);
    if (name) rest.push('--name', name);
    const profile = this.resolveRoleProfile(settings, agentRole);
    if (profile.model) rest.push('--model', profile.model);
    if (profile.effort) rest.push('--effort', profile.effort);
    if (contextText) rest.push('--append-system-prompt', contextText);
    const projectRoot = store.get()?.project?.root ? path.resolve(store.get().project.root) : '';
    if (projectRoot && path.resolve(cwd || '.').toLowerCase() !== projectRoot.toLowerCase()) {
      rest.push('--add-dir', projectRoot);
    }
    const permMode = settings.permissionMode || 'auto';
    if (settings.skipPermissions) {
      rest.push('--dangerously-skip-permissions');
    } else if (permMode && permMode !== 'default') {
      rest.push('--permission-mode', permMode);
    }

    // 会话级 settings：通过 Stop / PostToolUse / UserPromptSubmit hook 原生传参。绝不改写 ~/.claude/settings.json。
    const serverUrl =
      process.env.DEVATLAS_SERVER || `http://127.0.0.1:${process.env.PORT || 5178}`;
    const remoteToken = String(process.env.DEVATLAS_REMOTE_TOKEN || '').trim();
    if (conv.id) {
      const settingsFile = this.hookSettingsFile(conv.id);
      try {
        fs.mkdirSync(store.CONTEXT_DIR, { recursive: true });
        fs.writeFileSync(
          settingsFile,
          JSON.stringify(
            this.buildHookSettings(conv.id, {
              isMaster: agentRole === 'master',
              serverUrl,
              remoteToken,
            }),
            null,
            2
          ),
          'utf8'
        );
        rest.push('--settings', settingsFile);
      } catch {
        // 无法写入 settings 时仍继续启动，只是没有通知 hook。
      }
    }

    const nodeExec = resolveNodeExecutable();
    const useNode = info.cli.endsWith('.js');
    const file = useNode ? nodeExec : info.cli;
    const args = useNode ? [info.cli, ...rest] : rest;

    const env = { ...process.env };
    if (usesElectronAsNode(nodeExec)) {
      env.ELECTRON_RUN_AS_NODE = '1';
    }
    delete env.NO_COLOR;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.FORCE_COLOR = '1';
    // 经典渲染器会把完整对话留在终端原生 scrollback 里，滚动条可拖动；
    // fullscreen/alternate screen 没有 scrollback，原生滚动条无法使用。
    env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN = '1';
    env.DEVATLAS_SERVER = process.env.DEVATLAS_SERVER || `http://127.0.0.1:${process.env.PORT || 5178}`;
    env.DEVATLAS_CONV_ID = String(conv?.id || '');
    env.DEVATLAS_CLI_TYPE = 'claude';
    env.DEVATLAS_NODE_ID = node.id;
    env.DEVATLAS_NODE_SKILLS = JSON.stringify(Array.isArray(node?.skills) ? node.skills : []);
    env.DEVATLAS_WORKDOC_FILE = path.join(store.DATA_DIR, node.workdoc || '');
    env.DEVATLAS_GLOBAL_WORKDOC_FILE = workdoc.GLOBAL_FILE;
    if (process.platform === 'darwin') {
      // GUI 启动时 PATH 可能不含 Homebrew / 本地安装目录。
      const extras = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin')];
      const parts = env.PATH ? env.PATH.split(path.delimiter) : [];
      for (const dir of extras) {
        if (!parts.includes(dir)) parts.push(dir);
      }
      env.PATH = parts.join(path.delimiter);
      env.LANG = env.LANG || 'en_US.UTF-8';
    }

    return {
      file,
      args,
      env,
      cwd,
      meta: {
        snapshotFile: snapshotFile || null,
        resume,
        name,
      },
    };
  }

  hookSettingsFile(convId) {
    return path.join(store.CONTEXT_DIR, `${String(convId)}.claude-settings.json`);
  }

  buildHookSettings(convId, { isMaster = false, serverUrl = '', remoteToken = '' } = {}) {
    const notifyScript = resolveUnpackedPath('server', 'cli', 'notify-hook.js')
      .replace(/\\/g, '/');
    const guardScript = resolveUnpackedPath('server', 'cli', 'flow-guard-hook.js')
      .replace(/\\/g, '/');
    const queueHookScript = resolveUnpackedPath('server', 'cli', 'master-queue-hook.js')
      .replace(/\\/g, '/');
    const nodePath = String(resolveNodeExecutable() || 'node').replace(/\\/g, '/');
    const extraArgs = [
      serverUrl ? `--server "${String(serverUrl).replace(/"/g, '')}"` : '',
      remoteToken ? `--token "${String(remoteToken).replace(/"/g, '')}"` : '',
    ]
      .filter(Boolean)
      .join(' ');
    const command = `"${nodePath}" "${notifyScript}" --cli claude --conv "${String(convId)}"${extraArgs ? ` ${extraArgs}` : ''}`;
    const guardCommand = `"${nodePath}" "${guardScript}" --cli claude --conv "${String(convId)}"`;
    const stopHooks = [{ type: 'command', command, timeout: 10 }];
    const hooks = {
      Stop: [{ hooks: stopHooks }],
      // 会话级 PreToolUse 护栏：A2A 流控 ask_human_only / 自我递归拦截。
      PreToolUse: [
        {
          matcher: 'Write|Edit|MultiEdit|NotebookEdit|Bash',
          hooks: [
            {
              type: 'command',
              command: guardCommand,
              timeout: 8,
            },
          ],
        },
      ],
    };
    if (isMaster) {
      const qBase = `"${nodePath}" "${queueHookScript}" --role master --cli claude --conv "${String(convId)}"${extraArgs ? ` ${extraArgs}` : ''}`;
      stopHooks.push({ type: 'command', command: `${qBase} --event Stop`, timeout: 6 });
      hooks.PostToolUse = [
        {
          hooks: [{ type: 'command', command: `${qBase} --event PostToolUse`, timeout: 6 }],
        },
      ];
      hooks.UserPromptSubmit = [
        {
          hooks: [{ type: 'command', command: `${qBase} --event UserPromptSubmit`, timeout: 6 }],
        },
      ];
    }
    return { hooks };
  }

  cleanupConversation(convId) {
    if (!convId) return;
    try {
      fs.rmSync(this.hookSettingsFile(convId), { force: true });
    } catch {}
  }

  getReadyConfig() {
    return {
      minWarmupMs: 800,
      isReady: (snapshot) => PROMPT_RE.test(snapshot || ''),
    };
  }

  formatHandoffInput(payload) {
    const text = String(payload == null ? '' : payload);
    // 多行指令必须走 bracketed paste，并在粘贴块解析完成后独立发送 \r（Linux SSH 与 Windows 通用），
    // 避免 Claude Code 把尾随 \r 吞进 [Pasted text #1 +N lines] 导致发过去后卡在输入框不运行。
    if (text.includes('\n')) {
      const firstDelay = text.length > 400 ? 320 : 220;
      return [
        { data: `\x1b[200~${text}\x1b[201~`, delayMs: 0 },
        { data: '\r', delayMs: firstDelay, retryOnlyIfNotRunning: false },
        { data: '\r', delayMs: firstDelay + 450, retryOnlyIfNotRunning: false },
      ];
    }
    return [
      { data: `${text}\r`, delayMs: 0 },
      { data: '\r', delayMs: 180, retryOnlyIfNotRunning: false },
    ];
  }

  /**
   * Claude Code 只识别绝对路径的图片；括号粘贴后原生渲染为 [Image #1]。
   * 多张图必须分步粘贴（后续步骤延迟 120ms），且不能追加回车。
   */
  formatImageInput(filePaths, ctx) {
    const list = Array.isArray(filePaths) ? filePaths : [filePaths];
    return list
      .filter((filePath) => filePath != null && String(filePath).trim())
      .map((filePath, idx) => {
        const resolved = path.resolve(String(filePath));
        const quoted = /\s/.test(resolved) ? `"${resolved}"` : resolved;
        return {
          data: `\x1b[200~${quoted}\x1b[201~`,
          delayMs: idx === 0 ? 0 : 120,
        };
      });
  }

  matchesAuthError(data) {
    return /身份验证失败|authentication_error|invalid api key|401/i.test(String(data || ''));
  }

  getAuthNotice() {
    return 'Claude Code 鉴权失败：请检查 ~/.claude/settings.json 里的 ANTHROPIC_AUTH_TOKEN 是否过期。';
  }
}

module.exports = { ClaudeSessionStrategy };
