const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalizePathKey, readFileStat } = require('../cli/BaseCliProvider');

const ROLLOUT_RE = /^rollout-.*\.jsonl$/i;
const HEAD_BYTES = 256 * 1024;
// Codex 注入的 XML 包装消息不是真实用户输入。
const INJECTED_USER_RE =
  /^<(?:environment_context|permissions|INSTRUCTIONS|collaboration_mode|user_instructions|turn_aborted|AGENTS\.md|local-command|command-name|system-reminder)/i;

function partText(part) {
  if (typeof part === 'string') return part;
  if (!part || typeof part !== 'object') return '';
  if (typeof part.text === 'string') return part.text;
  if (typeof part.content === 'string') return part.content;
  return '';
}

function itemKind(item) {
  return String((item && item.type) || '')
    .replace(/[_\-\s]/g, '')
    .toLowerCase();
}

function joinContent(content, { assistantOnly = false, userFallback = false } = {}) {
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (userFallback && INJECTED_USER_RE.test(trimmed)) return '';
    return content;
  }
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const part of content) {
    const type =
      part && typeof part === 'object' && typeof part.type === 'string'
        ? part.type.toLowerCase()
        : '';
    if (assistantOnly && type !== 'text' && type !== 'output_text') continue;
    const text = partText(part);
    if (!text) continue;
    if (userFallback && INJECTED_USER_RE.test(text.trim())) continue;
    parts.push(text);
  }
  return parts.join('\n');
}

function pushMessage(list, text, at) {
  const value = String(text || '').trim();
  if (!value) return;
  list.push({ text: value, at: at || null });
}

function parseRollout(raw) {
  const primaryUsers = [];
  const primaryAssistants = [];
  const fallbackUsers = [];
  const fallbackAssistants = [];

  for (const line of String(raw || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry = null;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const payload = entry.payload && typeof entry.payload === 'object' ? entry.payload : {};
    const at = entry.timestamp || payload.timestamp || null;

    if (entry.type === 'event_msg') {
      // 主通道：避免 event_msg 与 response_item 重复计数。
      if (payload.type === 'item_completed') {
        const item = payload.item && typeof payload.item === 'object' ? payload.item : {};
        const kind = itemKind(item);
        if (kind === 'usermessage') {
          pushMessage(primaryUsers, joinContent(item.content) || partText(item), at);
        } else if (kind === 'agentmessage') {
          pushMessage(
            primaryAssistants,
            joinContent(item.content, { assistantOnly: true }) || partText(item),
            at
          );
        }
      } else if (payload.type === 'user_message') {
        const text =
          typeof payload.message === 'string'
            ? payload.message
            : typeof payload.text === 'string'
              ? payload.text
              : '';
        pushMessage(primaryUsers, text, at);
      } else if (payload.type === 'agent_message') {
        const text =
          typeof payload.message === 'string'
            ? payload.message
            : typeof payload.text === 'string'
              ? payload.text
              : '';
        pushMessage(primaryAssistants, text, at);
      }
      continue;
    }

    if (entry.type !== 'response_item') continue;
    if (payload.type === 'additional_tools') continue;
    const role = payload.role;
    if (role === 'developer') continue;
    if (role === 'user') {
      pushMessage(fallbackUsers, joinContent(payload.content, { userFallback: true }), at);
    } else if (role === 'assistant') {
      pushMessage(fallbackAssistants, joinContent(payload.content, { assistantOnly: true }), at);
    }
  }

  return {
    users: primaryUsers.length ? primaryUsers : fallbackUsers,
    assistants: primaryAssistants.length ? primaryAssistants : fallbackAssistants,
  };
}

function readFirstJsonLine(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const text = buffer.toString('utf8', 0, bytes);
    const line = text.split(/\r?\n/, 1)[0];
    return line ? JSON.parse(line) : null;
  } catch {
    return null;
  } finally {
    if (fd != null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

/**
 * Codex rollout transcript（$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl）读取。
 * 同时承担从 rollout 文件反查 sessionId 与确定性会话绑定。
 */
class CodexTranscriptStore {
  constructor(detector) {
    // 兼容 new CodexTranscriptStore(detector) 与 ({ detector }) 两种写法。
    this.detector = detector && detector.detector ? detector.detector : detector || null;
    this.pathCache = new Map();
    this._parseCache = new Map();
  }

  codexHome() {
    if (this.detector && typeof this.detector.codexHome === 'function') {
      return this.detector.codexHome();
    }
    return process.env.CODEX_HOME
      ? path.resolve(process.env.CODEX_HOME)
      : path.join(os.homedir(), '.codex');
  }

  sessionsDir() {
    return path.join(this.codexHome(), 'sessions');
  }

  _subdirs(dir, pattern) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      // sessions/ 尚未创建（从未运行过 Codex）是常态。
      return [];
    }
    return entries
      .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a));
  }

  walkRolloutFilesDesc(maxDays = 60) {
    const root = this.sessionsDir();
    const files = [];
    let daysSeen = 0;
    // 按 年 -> 月 -> 日 倒序走真实目录；最多检查 maxDays 个日期目录。
    for (const year of this._subdirs(root, /^\d{4}$/)) {
      for (const month of this._subdirs(path.join(root, year), /^\d{2}$/)) {
        for (const day of this._subdirs(path.join(root, year, month), /^\d{2}$/)) {
          if (daysSeen >= maxDays) break;
          daysSeen += 1;
          const dir = path.join(root, year, month, day);
          let names = [];
          try {
            names = fs.readdirSync(dir);
          } catch {
            continue;
          }
          for (const name of names) {
            if (!ROLLOUT_RE.test(name)) continue;
            const file = path.join(dir, name);
            const stat = readFileStat(file);
            if (stat) files.push({ file, mtimeMs: stat.mtimeMs });
          }
        }
        if (daysSeen >= maxDays) break;
      }
      if (daysSeen >= maxDays) break;
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.file < b.file ? 1 : -1));
    return files.map((entry) => entry.file);
  }

  sessionFile(cwd, sessionId) {
    if (!sessionId) return null;
    const cached = this.pathCache.get(sessionId);
    if (cached) {
      if (fs.existsSync(cached)) return cached;
      this.pathCache.delete(sessionId);
    }
    const wanted = String(sessionId).toLowerCase();
    for (const file of this.walkRolloutFilesDesc()) {
      const base = path.basename(file).toLowerCase();
      if (base === `${wanted}.jsonl` || base.endsWith(`-${wanted}.jsonl`)) {
        this.pathCache.set(sessionId, file);
        return file;
      }
    }
    return null;
  }

  sessionExists(cwd, sessionId) {
    return Boolean(sessionId && this.sessionFile(cwd, sessionId));
  }

  _fileContainsMarker(file, convId) {
    const marker = `[DevAtlas-Conv:${convId}]`;
    let fd = null;
    try {
      fd = fs.openSync(file, 'r');
      const buffer = Buffer.alloc(HEAD_BYTES);
      const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
      return buffer.toString('utf8', 0, bytes).includes(marker);
    } catch {
      return false;
    } finally {
      if (fd != null) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
    }
  }

  discoverSession({ conv = {}, cwd, startedAt = 0, claimedIds = new Set() } = {}) {
    if (!conv || !conv.id || !cwd) return null;
    const since = Number(startedAt) || 0;
    const files = this.walkRolloutFilesDesc()
      .map((file) => ({ file, stat: readFileStat(file) }))
      .filter((entry) => entry.stat && entry.stat.mtimeMs >= since - 5000)
      .slice(0, 40);

    const claimed = claimedIds && typeof claimedIds.has === 'function' ? claimedIds : new Set();
    let fallback = null;

    for (const { file, stat } of files) {
      const meta = readFirstJsonLine(file);
      const payload = meta && meta.payload && typeof meta.payload === 'object' ? meta.payload : null;
      if (!payload) continue;
      // 无头 exec 的 rollout 不是 TUI 会话，不能绑定。
      if (payload.source === 'exec') continue;
      if (!payload.cwd) continue;
      if (normalizePathKey(payload.cwd) !== normalizePathKey(cwd)) continue;
      const sid = payload.id || payload.session_id;
      if (!sid || claimed.has(sid)) continue;

      // 确定性匹配：developer instructions 中带有本对话的标记。
      if (this._fileContainsMarker(file, conv.id)) {
        this.pathCache.set(sid, file);
        return sid;
      }
      // 兜底：同 cwd、最近启动且尚未被认领的 TUI rollout（列表已按 mtime 倒序）。
      if (!fallback && stat.mtimeMs >= since - 2000) fallback = sid;
    }
    return fallback;
  }

  _parsed(file, sessionId) {
    const stat = readFileStat(file);
    if (!stat) return null;
    const cached = this._parseCache.get(sessionId);
    if (
      cached &&
      cached.file === file &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size
    ) {
      return cached.parsed;
    }
    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
    const parsed = parseRollout(raw);
    this._parseCache.set(sessionId, {
      file,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      parsed,
    });
    return parsed;
  }

  readTranscript(cwd, sessionId, maxChars = 16000) {
    const file = this.sessionFile(cwd, sessionId);
    if (!file) return { user: '', assistant: '', found: false };
    const parsed = this._parsed(file, sessionId);
    if (!parsed) return { user: '', assistant: '', found: false };
    const user = parsed.users.map((item) => item.text).join('\n').trim();
    const assistant = parsed.assistants.map((item) => item.text).join('\n').trim();
    return {
      user: user.slice(0, maxChars),
      assistant: assistant.slice(0, maxChars),
      found: Boolean(user || assistant),
    };
  }

  firstUserMessage(cwd, sessionId, maxChars = 600) {
    const file = this.sessionFile(cwd, sessionId);
    if (!file) return { text: '', found: false, at: null };
    const parsed = this._parsed(file, sessionId);
    if (!parsed) return { text: '', found: false, at: null };
    for (const item of parsed.users) {
      const text = String(item.text || '')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (!text) continue;
      if (INJECTED_USER_RE.test(text)) continue;
      if (text.startsWith('/')) continue; // 斜杠命令不是真实用户消息
      return { text: text.slice(0, maxChars), found: true, at: item.at || null };
    }
    return { text: '', found: false, at: null };
  }

  latestTurn(cwd, sessionId, maxChars = 6000) {
    const empty = {
      lastUserPrompt: '',
      lastAssistantMessage: '',
      found: false,
      at: null,
    };
    const file = this.sessionFile(cwd, sessionId);
    if (!file) return empty;
    const parsed = this._parsed(file, sessionId);
    if (!parsed) return empty;

    const normalize = (text) =>
      String(text || '')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    let lastUser = null;
    for (let i = parsed.users.length - 1; i >= 0; i -= 1) {
      const item = parsed.users[i];
      const text = normalize(item.text);
      if (!text) continue;
      // 与 firstUserMessage 一致：注入的 XML 包装与斜杠命令不是真实用户消息。
      if (INJECTED_USER_RE.test(text)) continue;
      if (text.startsWith('/')) continue;
      lastUser = { text, at: item.at || null };
      break;
    }

    let lastAssistant = null;
    for (let i = parsed.assistants.length - 1; i >= 0; i -= 1) {
      const item = parsed.assistants[i];
      const text = normalize(item.text);
      if (!text) continue;
      lastAssistant = { text, at: item.at || null };
      break;
    }

    const lastUserPrompt = lastUser ? lastUser.text.slice(0, maxChars) : '';
    const lastAssistantMessage = lastAssistant
      ? lastAssistant.text.slice(0, maxChars)
      : '';
    return {
      lastUserPrompt,
      lastAssistantMessage,
      found: Boolean(lastUser || lastAssistant),
      at:
        (lastAssistant && lastAssistant.at) ||
        (lastUser && lastUser.at) ||
        null,
    };
  }

  invalidateCache(sessionId) {
    if (!sessionId) {
      this.pathCache.clear();
      this._parseCache.clear();
      return;
    }
    this.pathCache.delete(sessionId);
    this._parseCache.delete(sessionId);
  }
}

module.exports = { CodexTranscriptStore, parseRollout, INJECTED_USER_RE };
