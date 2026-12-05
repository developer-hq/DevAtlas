const fs = require('fs');
const path = require('path');
const { readFileStat } = require('../cli/BaseCliProvider');
const { agyHome } = require('./detector');

const USER_REQUEST_RE = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/;
const USER_NOISE_RES = [
  /<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g,
  /<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g,
  /<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/g,
];

function collapse(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function cleanUserContent(content) {
  let text = String(content || '');
  const wrapped = text.match(USER_REQUEST_RE);
  if (wrapped) {
    text = wrapped[1];
  } else {
    for (const re of USER_NOISE_RES) text = text.replace(re, '');
  }
  return text.trim();
}

class AgyTranscriptStore {
  constructor({ home } = {}) {
    this.home = home || agyHome();
    this._cache = new Map();
  }

  setHome(home) {
    this.home = home || agyHome();
    this._cache.clear();
  }

  dbFile(sessionId) {
    return path.join(this.home, 'conversations', `${sessionId}.db`);
  }

  transcriptPath(sessionId) {
    return path.join(
      this.home,
      'brain',
      String(sessionId),
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
  }

  sessionExists(cwd, sessionId) {
    if (!sessionId) return false;
    return Boolean(
      fs.existsSync(this.dbFile(sessionId)) ||
        fs.existsSync(this.transcriptPath(sessionId))
    );
  }

  sessionFile(cwd, sessionId) {
    if (!sessionId) return null;
    const file = this.transcriptPath(sessionId);
    return fs.existsSync(file) ? file : null;
  }

  invalidate(sessionId) {
    if (sessionId) this._cache.delete(sessionId);
    else this._cache.clear();
  }

  _entries(sessionId) {
    const file = this.transcriptPath(sessionId);
    const stat = readFileStat(file);
    if (!stat) return null;
    const cached = this._cache.get(sessionId);
    if (
      cached &&
      cached.file === file &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size
    ) {
      return cached.entries;
    }
    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
    const entries = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line));
      } catch {
        // 跳过损坏或非 JSON 行。
      }
    }
    this._cache.set(sessionId, {
      file,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      entries,
    });
    return entries;
  }

  readTranscript(cwd, sessionId, maxChars = 16000) {
    const entries = this._entries(sessionId);
    if (!entries) return { user: '', assistant: '', found: false };
    const users = [];
    const assistants = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      if (
        entry.type === 'USER_INPUT' &&
        entry.source === 'USER_EXPLICIT' &&
        typeof entry.content === 'string'
      ) {
        const text = cleanUserContent(entry.content);
        if (text) users.push(text);
      } else if (
        entry.type === 'PLANNER_RESPONSE' &&
        entry.source === 'MODEL' &&
        typeof entry.content === 'string' &&
        entry.content.trim()
      ) {
        assistants.push(entry.content);
      }
    }
    return {
      user: collapse(users.join('\n')).slice(0, maxChars),
      assistant: collapse(assistants.join('\n')).slice(0, maxChars),
      found: true,
    };
  }

  firstUserMessage(cwd, sessionId, maxChars = 600) {
    const entries = this._entries(sessionId);
    if (!entries) return { text: '', found: false, at: null };
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      if (
        entry.type !== 'USER_INPUT' ||
        entry.source !== 'USER_EXPLICIT' ||
        typeof entry.content !== 'string'
      ) {
        continue;
      }
      const text = cleanUserContent(entry.content);
      if (!text) continue;
      // slash 命令及其展开内容不是真实用户输入。
      if (/^\/\S+/.test(text)) continue;
      const normalized = text
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (!normalized) continue;
      return {
        text: normalized.slice(0, maxChars),
        found: true,
        at: entry.created_at || null,
      };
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
    const entries = this._entries(sessionId);
    if (!entries) return empty;

    const normalize = (text) =>
      String(text || '')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    let lastUserPrompt = '';
    let lastUserAt = null;
    let lastAssistantMessage = '';
    let lastAssistantAt = null;

    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      if (
        entry.type === 'USER_INPUT' &&
        entry.source === 'USER_EXPLICIT' &&
        typeof entry.content === 'string'
      ) {
        const text = normalize(cleanUserContent(entry.content));
        if (!text) continue;
        lastUserPrompt = text.slice(0, maxChars);
        lastUserAt = entry.created_at || null;
      } else if (
        entry.type === 'PLANNER_RESPONSE' &&
        entry.source === 'MODEL' &&
        typeof entry.content === 'string' &&
        entry.content.trim()
      ) {
        const text = normalize(entry.content);
        if (!text) continue;
        lastAssistantMessage = text.slice(0, maxChars);
        lastAssistantAt = entry.created_at || null;
      }
    }

    return {
      lastUserPrompt,
      lastAssistantMessage,
      found: Boolean(lastUserPrompt || lastAssistantMessage),
      at: lastAssistantAt || lastUserAt,
    };
  }
}

module.exports = { AgyTranscriptStore };
