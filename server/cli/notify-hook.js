#!/usr/bin/env node
'use strict';

/**
 * DevAtlas 通知 hook（独立脚本，零外部依赖）。
 *
 * 被以下 CLI 调用：
 *  - Claude Code `Stop` hook：stdin 传入 JSON
 *  - Antigravity CLI `Stop` hook：stdin 传入 JSON（全局 hooks.json）
 *  - Codex CLI `notify`（agent-turn-complete）：JSON 作为最后一个 argv 参数
 *
 * 安全约束：
 *  - 未配置 DEVATLAS_SERVER / DEVATLAS_CONV_ID 时立即 exit 0，
 *    因此 AGY 的全局 hooks.json 在 DevAtlas 之外不会产生任何副作用。
 *  - 任何网络错误都被吞掉，永远 exit 0，绝不阻塞或报错给宿主 CLI。
 */

const STDIN_TIMEOUT_MS = 600;
const REQUEST_TIMEOUT_MS = 2500;
const HOOK_ENDPOINT = '/api/notifications/hook';

/**
 * 解析 `--cli` / `--conv`（支持 `--key value` 与 `--key=value`），
 * 同时找出 argv 中最靠后的非 flag JSON 参数（Codex notify）。
 */
function parseInvocation(argv) {
  const flags = {};
  // 跳过 node 可执行文件与脚本路径。
  const consumed = new Set([0, 1]);
  for (let i = 2; i < argv.length; i += 1) {
    const arg = String(argv[i] == null ? '' : argv[i]);
    if (arg === '--cli' || arg === '--conv') {
      const key = arg.slice(2);
      flags[key] = argv[i + 1] == null ? '' : String(argv[i + 1]);
      consumed.add(i);
      if (i + 1 < argv.length) consumed.add(i + 1);
      i += 1;
      continue;
    }
    if (arg.startsWith('--cli=')) {
      flags.cli = arg.slice('--cli='.length);
      consumed.add(i);
      continue;
    }
    if (arg.startsWith('--conv=')) {
      flags.conv = arg.slice('--conv='.length);
      consumed.add(i);
      continue;
    }
    if (arg.startsWith('--')) {
      consumed.add(i);
    }
  }

  let payload = null;
  for (let i = argv.length - 1; i >= 2; i -= 1) {
    if (consumed.has(i)) continue;
    const arg = String(argv[i] == null ? '' : argv[i]).trim();
    // 只看最后一个非 flag 参数；它不是 JSON 就不再向前回溯。
    if (arg.startsWith('{')) {
      try {
        payload = JSON.parse(arg);
      } catch {
        payload = null;
      }
    }
    break;
  }

  return { flags, payload };
}

function exitQuietly() {
  process.exit(0);
}

/** 非 TTY 时读取 stdin JSON；带短超时，避免宿主未关闭 stdin 时挂起。 */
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

/** Codex 的 `input-messages` 数组取最后一条字符串（或带 content 的对象）。 */
function lastInputMessage(messages) {
  if (!Array.isArray(messages) || !messages.length) return '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const item = messages[i];
    if (typeof item === 'string') return item;
    if (item && typeof item === 'object') {
      if (typeof item.content === 'string') return item.content;
      if (typeof item.text === 'string') return item.text;
    }
  }
  return '';
}

function normalizeBody(data, { convId, cliType }) {
  const source = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const inputMessages = source['input-messages'];
  const lastUserPrompt =
    Array.isArray(inputMessages) && inputMessages.length
      ? lastInputMessage(inputMessages)
      : source.last_user_message || source.user_prompt || '';

  return {
    convId,
    cliType,
    event: source.hook_event_name || source.type || 'Stop',
    sessionId:
      source.session_id ||
      source.conversation_id ||
      source['thread-id'] ||
      source.thread_id ||
      '',
    transcriptPath: source.transcript_path || '',
    lastUserPrompt: typeof lastUserPrompt === 'string' ? lastUserPrompt : '',
    assistantResult:
      source.last_assistant_message ||
      source['last-assistant-message'] ||
      source.response ||
      source.assistant_message ||
      '',
    turnId: source['turn-id'] || source.turn_id || '',
    at: new Date().toISOString(),
  };
}

async function postNotification(serverUrl, body) {
  if (typeof fetch !== 'function') return;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, REQUEST_TIMEOUT_MS);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const remoteToken = String(process.env.DEVATLAS_REMOTE_TOKEN || '').trim();
    await fetch(`${serverUrl}${HOOK_ENDPOINT}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(remoteToken ? { 'x-devatlas-token': remoteToken } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    // 网络失败/超时不影响宿主 CLI。
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const { flags, payload: argvPayload } = parseInvocation(process.argv);

  const serverUrl = String(process.env.DEVATLAS_SERVER || '').replace(/\/$/, '');
  const convId = flags.conv || process.env.DEVATLAS_CONV_ID || '';
  const cliType = flags.cli || process.env.DEVATLAS_CLI_TYPE || '';

  // 严格安全门：未绑定 DevAtlas 会话时直接退出（AGY 全局 hook 亦安全）。
  if (!serverUrl || !convId) exitQuietly();

  const stdinPayload = await readStdinJson(STDIN_TIMEOUT_MS);
  const data = {
    ...(stdinPayload && typeof stdinPayload === 'object' ? stdinPayload : {}),
    ...(argvPayload && typeof argvPayload === 'object' ? argvPayload : {}),
  };

  // Stop hook 自触发循环保护。
  if (data && data.stop_hook_active === true) exitQuietly();

  const body = normalizeBody(data, { convId, cliType });
  await postNotification(serverUrl, body);
  exitQuietly();
}

main().catch(() => exitQuietly());
