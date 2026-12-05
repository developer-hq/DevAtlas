const fs = require('fs');
const os = require('os');
const path = require('path');

const CACHE_KEY_SEPARATOR = '::';

/**
 * Claude Code transcript（~/.claude/projects/<project>/<sessionId>.jsonl）读取。
 * 在保留原解析逻辑的基础上，按 mtimeMs + size 做轻量内存缓存，避免重复读取大文件。
 */
class ClaudeTranscriptStore {
  constructor() {
    this._cache = new Map();
  }

  _projectsDir() {
    return path.join(os.homedir(), '.claude', 'projects');
  }

  _cacheEntry(file) {
    let stat = null;
    try {
      const value = fs.statSync(file);
      stat = { mtimeMs: value.mtimeMs, size: value.size };
    } catch {
      return null;
    }
    const key = `${file}${CACHE_KEY_SEPARATOR}${stat.mtimeMs}${CACHE_KEY_SEPARATOR}${stat.size}`;
    let entry = this._cache.get(file);
    if (!entry || entry.key !== key) {
      entry = { key, transcript: new Map(), firstMessage: new Map() };
      this._cache.set(file, entry);
    }
    return entry;
  }

  sessionExists(cwd, sessionId) {
    if (!sessionId) return false;
    const projectsDir = this._projectsDir();
    try {
      const dirs = fs.readdirSync(projectsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
      for (const dir of dirs) {
        if (fs.existsSync(path.join(projectsDir, dir.name, `${sessionId}.jsonl`))) return true;
      }
    } catch {}
    return false;
  }

  sessionFile(cwd, sessionId) {
    if (!sessionId) return null;
    const projectsDir = this._projectsDir();
    const encoded = String(cwd || '').replace(/[\\/:]/g, '-');
    const direct = path.join(projectsDir, encoded, `${sessionId}.jsonl`);
    if (fs.existsSync(direct)) return direct;
    try {
      const dirs = fs.readdirSync(projectsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
      for (const dir of dirs) {
        const file = path.join(projectsDir, dir.name, `${sessionId}.jsonl`);
        if (fs.existsSync(file)) return file;
      }
    } catch {}
    return null;
  }

  readTranscript(cwd, sessionId, maxChars = 16000) {
    const file = this.sessionFile(cwd, sessionId);
    if (!file) return { user: '', assistant: '', found: false };
    const entry = this._cacheEntry(file);
    if (!entry) return { user: '', assistant: '', found: false };
    const cached = entry.transcript.get(maxChars);
    if (cached) return cached;

    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return { user: '', assistant: '', found: false };
    }
    const users = [];
    const assistants = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const content = parsed?.message?.content;
      if (parsed.type === 'user') {
        if (typeof content === 'string') users.push(content);
        else if (Array.isArray(content)) {
          for (const part of content) {
            if (part?.type === 'text' && part.text) users.push(part.text);
          }
        }
      } else if (parsed.type === 'assistant' && Array.isArray(content)) {
        for (const part of content) {
          if (part?.type === 'text' && part.text) assistants.push(part.text);
        }
      }
    }
    const clean = (text) => text.replace(/\s+/g, ' ').trim();
    const result = {
      user: clean(users.join('\n')).slice(0, maxChars),
      assistant: clean(assistants.join('\n')).slice(0, maxChars),
      found: true,
    };
    entry.transcript.set(maxChars, result);
    return result;
  }

  firstUserMessage(cwd, sessionId, maxChars = 600) {
    const file = this.sessionFile(cwd, sessionId);
    if (!file) return { text: '', found: false, at: null };
    const entry = this._cacheEntry(file);
    if (!entry) return { text: '', found: false, at: null };
    const cached = entry.firstMessage.get(maxChars);
    if (cached) return cached;

    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return { text: '', found: false, at: null };
    }
    const injected =
      /^(?:<local-command|<command-name|<command-message|Caveat: The messages below|This session is being continued|<system-reminder)/i;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (parsed.type !== 'user') continue;
      if (parsed.isMeta || parsed.toolUseResult) continue;
      const content = parsed?.message?.content;
      const parts = [];
      let hasToolResult = false;
      if (typeof content === 'string') parts.push(content);
      else if (Array.isArray(content)) {
        for (const part of content) {
          if (part?.type === 'tool_result') hasToolResult = true;
          if (part?.type === 'text' && part.text) parts.push(part.text);
        }
      }
      if (hasToolResult && !parts.length) continue;
      const text = parts.join('\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
      if (!text || injected.test(text)) continue;
      const result = { text: text.slice(0, maxChars), found: true, at: parsed.timestamp || null };
      entry.firstMessage.set(maxChars, result);
      return result;
    }
    const result = { text: '', found: false, at: null };
    entry.firstMessage.set(maxChars, result);
    return result;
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
    const entry = this._cacheEntry(file);
    if (!entry) return empty;
    if (!entry.latestTurn) entry.latestTurn = new Map();
    const cached = entry.latestTurn.get(maxChars);
    if (cached) return cached;

    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return empty;
    }

    // 与 firstUserMessage 相同的注入包装过滤。
    const injected =
      /^(?:<local-command|<command-name|<command-message|Caveat: The messages below|This session is being continued|<system-reminder)/i;
    const normalize = (text) =>
      String(text || '')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    let lastUserPrompt = '';
    let lastUserAt = null;
    let turnParts = [];
    let turnText = '';
    let assistantFallback = '';
    let assistantAt = null;

    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const content = parsed?.message?.content;
      if (parsed.type === 'user') {
        if (parsed.isMeta || parsed.toolUseResult) continue;
        const parts = [];
        let hasToolResult = false;
        if (typeof content === 'string') parts.push(content);
        else if (Array.isArray(content)) {
          for (const part of content) {
            if (part?.type === 'tool_result') hasToolResult = true;
            if (part?.type === 'text' && part.text) parts.push(part.text);
          }
        }
        // 纯 tool_result 的 user 条目不是真实用户输入。
        if (hasToolResult && !parts.length) continue;
        const text = normalize(parts.join('\n'));
        if (!text || injected.test(text)) continue;
        // 新的真实用户输入关闭上一轮助手文本。
        if (turnParts.length) turnText = normalize(turnParts.join('\n'));
        turnParts = [];
        lastUserPrompt = text.slice(0, maxChars);
        lastUserAt = parsed.timestamp || null;
        continue;
      }
      if (parsed.type === 'assistant' && Array.isArray(content)) {
        const parts = [];
        for (const part of content) {
          if (part?.type === 'text' && part.text) parts.push(part.text);
        }
        const text = normalize(parts.join('\n'));
        if (!text) continue;
        // 同一条助手消息可能被拆成多行（text / tool_use 交替），统一合并。
        turnParts.push(text);
        assistantFallback = text;
        assistantAt = parsed.timestamp || assistantAt;
      }
    }
    if (turnParts.length) turnText = normalize(turnParts.join('\n'));

    const lastAssistantMessage = (turnText || assistantFallback).slice(0, maxChars);
    const result = {
      lastUserPrompt,
      lastAssistantMessage,
      found: Boolean(lastUserPrompt || lastAssistantMessage),
      at: assistantAt || lastUserAt,
    };
    entry.latestTurn.set(maxChars, result);
    return result;
  }

  invalidateCache(sessionId) {
    if (!sessionId) {
      this._cache.clear();
      return;
    }
    for (const [file, entry] of this._cache.entries()) {
      if (path.basename(file) === `${sessionId}.jsonl`) this._cache.delete(file);
    }
  }
}

module.exports = { ClaudeTranscriptStore };
