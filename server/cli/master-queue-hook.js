#!/usr/bin/env node
'use strict';

/**
 * DevAtlas SuperAgent 主控回报队列原生 Hook 传参脚本（零外部依赖）。
 *
 * 挂载在主控会话（Master Chat）的生命周期 Hook 上（Claude Code / Antigravity CLI）：
 *  - PostToolUse：主控每完成一个工具调用后，实时把新入队的分控结果参数通过
 *    `hookSpecificOutput.additionalContext` 无痛注入主控上下文（无需 ESC 打断、无需 PTY 粘贴）。
 *  - UserPromptSubmit：用户或单行唤醒词提交给主控时，自动通过 `additionalContext`
 *    把当前回报队列完整元信息与拉取指令结构化传给主控。
 *  - Stop：主控准备结束本轮时，若回报队列仍有未通知（pending）的新分控结果，
 *    通过 `{ decision: "block", reason: "..." }` 让主控在当前上下文中无缝继续处理。
 *
 * 安全门：
 *  - 仅在主控会话（`--role master` 或 `DEVATLAS_MASTER_CHAT === '1'`）且绑定了
 *    `DEVATLAS_SERVER` 时生效；其他任何会话或 DevAtlas 外部调用立即 exit 0、零输出。
 *  - 任何网络错误或超时全部静默 exit 0，绝不阻塞宿主 CLI。
 */

const STDIN_TIMEOUT_MS = 450;
const REQUEST_TIMEOUT_MS = 1800;

function parseFlags(argv) {
  const flags = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = String(argv[i] == null ? '' : argv[i]);
    for (const name of ['event', 'cli', 'conv', 'server', 'token', 'role']) {
      if (arg === `--${name}`) {
        flags[name] = argv[i + 1] == null ? '' : String(argv[i + 1]);
        i += 1;
        break;
      }
      if (arg.startsWith(`--${name}=`)) {
        flags[name] = arg.slice(name.length + 3);
        break;
      }
    }
  }
  return flags;
}

function exitQuietly() {
  process.exit(0);
}

function readStdinJson(timeoutMs) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve(null);
      return;
    }
    let data = '';
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        process.stdin.removeAllListeners('data');
        process.stdin.removeAllListeners('end');
        process.stdin.removeAllListeners('error');
        process.stdin.pause();
      } catch {}
      const trimmed = data.trim();
      if (!trimmed) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(trimmed));
      } catch {
        resolve(null);
      }
    };
    timer = setTimeout(finish, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      process.stdin.setEncoding('utf8');
    } catch {}
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    try {
      process.stdin.resume();
    } catch {}
  });
}

async function pollMasterQueue(serverUrl, remoteToken, payload) {
  if (typeof fetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, REQUEST_TIMEOUT_MS);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const res = await fetch(`${serverUrl}/api/master/queue/hook-poll`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(remoteToken ? { 'x-devatlas-token': remoteToken } : {}),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res || !res.ok) return null;
    const json = await res.json();
    return json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const flags = parseFlags(process.argv);
  const isMaster =
    String(flags.role || '').trim().toLowerCase() === 'master' ||
    process.env.DEVATLAS_MASTER_CHAT === '1' ||
    String(flags.conv || process.env.DEVATLAS_CONV_ID || '').trim() === 'master-chat';

  const serverUrl = String(flags.server || process.env.DEVATLAS_SERVER || '').replace(/\/+$/, '');
  const remoteToken = String(flags.token || process.env.DEVATLAS_REMOTE_TOKEN || '').trim();
  const convId = String(flags.conv || process.env.DEVATLAS_CONV_ID || 'master-chat').trim();
  const cliType = String(flags.cli || process.env.DEVATLAS_CLI_TYPE || '').trim();

  if (!isMaster || !serverUrl) exitQuietly();

  const stdinPayload = await readStdinJson(STDIN_TIMEOUT_MS);
  const data = stdinPayload && typeof stdinPayload === 'object' ? stdinPayload : {};
  const hookEvent = String(flags.event || data.hook_event_name || 'PostToolUse').trim();
  const toolName = String(data.tool_name || data.toolName || '').trim();
  const toolInput =
    data.tool_input && typeof data.tool_input === 'object'
      ? data.tool_input
      : data.toolInput && typeof data.toolInput === 'object'
        ? data.toolInput
        : {};
  const command = typeof toolInput.command === 'string' ? toolInput.command : '';

  const result = await pollMasterQueue(serverUrl, remoteToken, {
    event: hookEvent,
    convId,
    cliType,
    toolName,
    command,
    stopHookActive: Boolean(data.stop_hook_active),
  });

  if (!result || !result.hasUpdate || !result.hookContext) {
    exitQuietly();
  }

  if (hookEvent === 'Stop') {
    const out = {
      decision: 'block',
      reason: String(result.hookContext),
    };
    process.stdout.write(JSON.stringify(out));
    exitQuietly();
  }

  const out = {
    hookSpecificOutput: {
      hookEventName: hookEvent,
      additionalContext: String(result.hookContext),
    },
  };
  process.stdout.write(JSON.stringify(out));
  exitQuietly();
}

main().catch(() => exitQuietly());
