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

const fs = require('fs');

const STDIN_TIMEOUT_MS = 600;
const REQUEST_TIMEOUT_MS = 2500;
const HOOK_ENDPOINT = '/api/notifications/hook';

/**
 * 解析 `--cli` / `--conv` / `--server` / `--token`（支持 `--key value` 与 `--key=value`），
 * 同时找出 argv 中最靠后的非 flag JSON 参数（Codex notify）。
 */
function parseInvocation(argv) {
  const flags = {};
  const flagNames = new Set(['cli', 'conv', 'server', 'token', 'role']);
  // 跳过 node 可执行文件与脚本路径。
  const consumed = new Set([0, 1]);
  for (let i = 2; i < argv.length; i += 1) {
    const arg = String(argv[i] == null ? '' : argv[i]);
    const matchedLong = arg.startsWith('--') ? arg.slice(2) : '';
    if (matchedLong && flagNames.has(matchedLong)) {
      flags[matchedLong] = argv[i + 1] == null ? '' : String(argv[i + 1]);
      consumed.add(i);
      if (i + 1 < argv.length) consumed.add(i + 1);
      i += 1;
      continue;
    }
    const eqIdx = matchedLong.indexOf('=');
    if (eqIdx > 0) {
      const k = matchedLong.slice(0, eqIdx);
      if (flagNames.has(k)) {
        flags[k] = matchedLong.slice(eqIdx + 1);
        consumed.add(i);
        continue;
      }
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

function extractTextFromContent(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === 'string') parts.push(block);
      else if (block && typeof block === 'object') {
        if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
        else if (typeof block.content === 'string') parts.push(block.content);
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

/**
 * 直接在 Hook 进程内读取 CLI 传入的 transcript_path（JSONL / JSON），
 * 把最后一条 assistant 回复与 user 提问直接随 Hook 参数传给 DevAtlas，
 * 避免新派生 Worker 尚未绑定 sessionId 时服务端找不到 transcript 导致漏回传。
 */
function readTailTurnFromTranscript(transcriptPath) {
  const file = String(transcriptPath || '').trim();
  if (!file) return { assistantResult: '', lastUserPrompt: '' };
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size === 0) return { assistantResult: '', lastUserPrompt: '' };
    const maxBytes = 256 * 1024;
    const start = Math.max(0, stat.size - maxBytes);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(stat.size - start);
    try {
      fs.readSync(fd, buf, 0, buf.length, start);
    } finally {
      fs.closeSync(fd);
    }
    const raw = buf.toString('utf8');
    let assistantResult = '';
    let lastUserPrompt = '';
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      let obj;
      try {
        obj = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      const role = String(obj.role || obj.type || obj.message?.role || '').toLowerCase();
      const text =
        extractTextFromContent(obj.message?.content) ||
        extractTextFromContent(obj.content) ||
        (typeof obj.text === 'string' ? obj.text.trim() : '');
      if (!text) continue;
      if (!assistantResult && (role === 'assistant' || role === 'model')) {
        assistantResult = text.slice(0, 16000);
      } else if (!lastUserPrompt && (role === 'user' || role === 'human')) {
        lastUserPrompt = text.slice(0, 4000);
      }
      if (assistantResult && lastUserPrompt) break;
    }
    return { assistantResult, lastUserPrompt };
  } catch {
    return { assistantResult: '', lastUserPrompt: '' };
  }
}

function normalizeBody(data, { convId, cliType }) {
  const source = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const inputMessages = source['input-messages'];
  let lastUserPrompt =
    Array.isArray(inputMessages) && inputMessages.length
      ? lastInputMessage(inputMessages)
      : source.last_user_message || source.user_prompt || '';
  let assistantResult =
    source.last_assistant_message ||
    source['last-assistant-message'] ||
    source.response ||
    source.assistant_message ||
    '';
  const transcriptPath = source.transcript_path || source.transcriptPath || '';
  if (!assistantResult && transcriptPath) {
    const parsed = readTailTurnFromTranscript(transcriptPath);
    if (parsed.assistantResult) assistantResult = parsed.assistantResult;
    if (!lastUserPrompt && parsed.lastUserPrompt) lastUserPrompt = parsed.lastUserPrompt;
  }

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
    transcriptPath,
    lastUserPrompt: typeof lastUserPrompt === 'string' ? lastUserPrompt : '',
    assistantResult: typeof assistantResult === 'string' ? assistantResult : '',
    turnId: source['turn-id'] || source.turn_id || '',
    at: new Date().toISOString(),
  };
}

async function postNotification(serverUrl, remoteToken, body) {
  if (typeof fetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, REQUEST_TIMEOUT_MS);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const res = await fetch(`${serverUrl}${HOOK_ENDPOINT}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(remoteToken ? { 'x-devatlas-token': remoteToken } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res || !res.ok) return null;
    try {
      return await res.json();
    } catch {
      return null;
    }
  } catch {
    // 网络失败/超时不影响宿主 CLI。
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const { flags, payload: argvPayload } = parseInvocation(process.argv);

  const serverUrl = String(flags.server || process.env.DEVATLAS_SERVER || '').replace(/\/+$/, '');
  const remoteToken = String(flags.token || process.env.DEVATLAS_REMOTE_TOKEN || '').trim();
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
  await postNotification(serverUrl, remoteToken, body);
  exitQuietly();
}

main().catch(() => exitQuietly());
