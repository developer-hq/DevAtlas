const path = require('path');
const store = require('./store');
const { registry } = require('./cli/registry');
const ai = require('./ai');

let broadcastState = () => {};
let jobs = new Set();

function isEnglish() {
  try {
    return store.getLanguage(store.get()) === 'en';
  } catch {
    return false;
  }
}

function init(options = {}) {
  if (typeof options.broadcast === 'function') broadcastState = options.broadcast;
}

function clean(text) {
  return String(text || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function genericTitle(title) {
  return /^(新对话|未命名对话|对话\s*\d+|会话\s*\d+|task\s*\d+|new chat|untitled chat|chat\s*\d+)$/i.test(
    String(title || '').trim()
  );
}

function fallbackTitle(prompt) {
  if (isEnglish()) {
    let text = clean(prompt)
      .replace(/^(please|help me|help|i want to|i need to|can you|could you|would you)\s+/gi, '')
      .replace(/^[:;,.!\s]+/, '');
    if (!text) text = clean(prompt) || 'New Chat';
    const first = text.split(/[.!?;\n]/)[0];
    const clause = first.split(/[,;]/)[0];
    const picked = clause.length >= 12 ? clause : first;
    const title = Array.from(picked.trim()).slice(0, 60).join('').trim();
    return Array.from(title).length >= 2 ? title : 'New Chat';
  }
  let text = clean(prompt)
    .replace(/^(请|麻烦|帮我|帮忙|需要|我想|我要|能不能|可以)\s*/g, '')
    .replace(/^[：:，,。.\s]+/, '');
  if (!text) text = clean(prompt) || '新对话';
  const first = text.split(/[。；;！!？?\n]/)[0];
  const clause = first.split(/[，,]/)[0];
  const picked = clause.length >= 6 ? clause : first;
  const chars = Array.from(picked.trim());
  const title = chars.slice(0, 22).join('').trim();
  return Array.from(title).length >= 2 ? title : '新对话';
}

function resolveCwd(node) {
  const base = store.PROJECT_ROOT;
  if (!node?.cwd) return base;
  return path.isAbsolute(node.cwd) ? node.cwd : path.resolve(base, node.cwd);
}

function nameFromPrompt(convId, prompt) {
  const found = store.findConversation(convId);
  if (!found) return false;
  const { conv } = found;
  const text = clean(prompt);
  if (!text || text.startsWith('/')) return false;
  if (conv.titleSource === 'manual' || conv.titleSource === 'auto') return false;
  if (conv.firstPrompt) return false;
  conv.firstPrompt = text.slice(0, 600);
  const shouldName =
    conv.titleSource === 'pending' ||
    conv.titleSource === 'task-card' ||
    genericTitle(conv.title);
  if (shouldName) {
    conv.title = fallbackTitle(text);
    conv.titleSource = 'prompt';
  }
  store.saveSoon();
  broadcastState({ type: 'state', state: store.get() });
  return shouldName;
}

async function suggestTitle(conv, node) {
  if (conv.cliType === 'shell') return null;
  const provider = registry.get(conv.cliType);
  const transcript = provider.readTranscript(resolveCwd(node), conv.sessionId);
  if (!transcript.found || !transcript.assistant) return null;
  const prompt = isEnglish()
    ? [
        `You are naming a ${provider.label} session.`,
        'Based on the first round below, output a 2-6 word title that summarizes what this conversation will accomplish.',
        'Output the title only: no quotes, no trailing period, no explanation, no Markdown.',
        '',
        `User request: ${transcript.user.slice(0, 1200) || conv.firstPrompt || ''}`,
        `${provider.label} reply summary: ${transcript.assistant.slice(0, 1600)}`,
        '',
        'Title:',
      ].join('\n')
    : [
        `你在给一个 ${provider.label} 会话起标题。`,
        '根据下面第一轮对话，输出一个 6-16 个汉字的标题，概括这次对话要完成的事。',
        '只输出标题本身：不要引号、不要句号、不要解释、不要 Markdown。',
        '',
        `用户需求：${transcript.user.slice(0, 1200) || conv.firstPrompt || ''}`,
        `${provider.label} 回复摘要：${transcript.assistant.slice(0, 1600)}`,
        '',
        '标题：',
      ].join('\n');
  const settings = store.get().settings || {};
  const res = await ai.runCli(prompt, settings, {
    cliType: conv.cliType,
    cwd: resolveCwd(node),
    timeoutMs: 60000,
  });
  let title = clean(res.text || ai.extractResult(res.output) || res.output);
  title = title.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').replace(/[。.！!？?]+$/g, '').trim();
  title = title.split(/\r?\n/)[0].trim();
  const length = Array.from(title).length;
  const maxLength = isEnglish() ? 60 : 28;
  if (length < 2 || length > maxLength) return null;
  return title;
}

function start(convId) {
  if (jobs.has(convId)) return false;
  const found = store.findConversation(convId);
  if (!found) return false;
  const { node, conv } = found;
  // Bash 终端是纯 shell，不触发任何 AI 重命名请求。
  if (conv.cliType === 'shell') return false;
  if (!conv.firstPrompt) return false;
  if (conv.titleSource === 'manual' || conv.titleSource === 'auto') return false;
  jobs.add(convId);
  setTimeout(async () => {
    try {
      const title = await suggestTitle(conv, node);
      if (!title) return;
      const current = store.findConversation(convId);
      if (!current) return;
      if (current.conv.titleSource === 'manual' || current.conv.titleSource === 'auto') return;
      current.conv.title = title;
      current.conv.titleSource = 'auto';
      current.conv.autoTitleAt = new Date().toISOString();
      store.saveSoon();
      broadcastState({ type: 'state', state: store.get() });
    } catch (error) {
      console.error('[naming] auto title failed:', error.message);
    } finally {
      jobs.delete(convId);
    }
  }, 1600).unref();
  return true;
}

function backfill() {
  const state = store.get();
  let changed = 0;
  for (const node of state.nodes || []) {
    for (const conv of node.conversations || []) {
      if (conv.cliType === 'shell') continue;
      if (conv.titleSource === 'manual' || conv.titleSource === 'auto') continue;
      if (!genericTitle(conv.title) && conv.titleSource !== 'pending') continue;
      let transcript;
      try {
        transcript = registry
          .get(conv.cliType)
          .readTranscript(resolveCwd(node), conv.sessionId, 2000);
      } catch (error) {
        console.error('[naming] backfill read failed:', error.message);
        continue;
      }
      if (!transcript.user) continue;
      conv.firstPrompt = transcript.user.slice(0, 600);
      conv.title = fallbackTitle(transcript.user);
      conv.titleSource = 'prompt';
      changed += 1;
    }
  }
  if (changed) {
    store.saveNow();
    console.log(`[naming] backfilled ${changed} conversation title(s) from transcripts`);
  }
  return changed;
}

async function autoRenameExisting(limit = 20) {
  let changed = 0;
  const state = store.get();
  for (const node of state.nodes || []) {
    if (changed >= limit) break;
    for (const conv of node.conversations || []) {
      if (changed >= limit) break;
      if (conv.cliType === 'shell') continue;
      if (conv.titleSource === 'manual' || conv.titleSource === 'auto') continue;
      if (conv.autoTitleAt) continue;
      let provider;
      try {
        provider = registry.get(conv.cliType);
      } catch (error) {
        console.error('[naming] autoRename provider failed:', error.message);
        continue;
      }
      if (!provider.sessionExists(resolveCwd(node), conv.sessionId)) continue;
      const transcript = provider.readTranscript(resolveCwd(node), conv.sessionId, 4000);
      if (!transcript.found || !transcript.assistant) continue;
      if (!conv.firstPrompt && transcript.user) conv.firstPrompt = transcript.user.slice(0, 600);
      const title = await suggestTitle(conv, node);
      if (!title) continue;
      conv.title = title;
      conv.titleSource = 'auto';
      conv.autoTitleAt = new Date().toISOString();
      store.saveNow();
      broadcastState({ type: 'state', state: store.get() });
      changed += 1;
    }
  }
  return changed;
}

module.exports = {
  init,
  nameFromPrompt,
  start,
  backfill,
  autoRenameExisting,
  fallbackTitle,
  genericTitle,
};
