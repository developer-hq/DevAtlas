const crypto = require('crypto');

const MAX_ITEMS = 60;
const DEDUPE_WINDOW_MS = 6000;
const AGENT_IDLE_DELAY_MS = 500;
const AGENT_IDLE_DEDUPE_MS = 4000;
const FLUSH_RETRY_DELAY_MS = 350;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 把一份 markdown / 终端文本压成单行预览：去掉代码围栏、标题井号、强调符号，
// 折叠所有空白，超长截断并补省略号。
function makeSnippet(text, max = 96) {
  const clean = String(text || '')
    .replace(/```[a-zA-Z0-9_+-]*/g, ' ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[`*~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/**
 * 通知中心：CLI Hook / Agent 空闲回调统一进入这里，落成一条通知并广播给前端。
 * 所有依赖以参数注入，便于单测；缺省时回落到真实模块。
 */
function createNotificationManager({
  store,
  registry,
  pty,
  broadcast,
  onTurnComplete,
  hasActiveDispatch,
} = {}) {
  const storeRef = store || require('./store');
  const registryRef = registry || require('./cli/registry').registry;
  const ptyRef = pty || null;
  const send = typeof broadcast === 'function' ? broadcast : () => {};

  const items = [];
  const recentKeys = new Map();
  const lastEmittedAt = new Map();

  function callHook(hook, ...args) {
    if (typeof hook !== 'function') return;
    try {
      hook(...args);
    } catch (error) {
      console.error('[notifications] turn-complete hook failed:', error.message);
    }
  }

  function resolveCwd(node) {
    if (ptyRef && typeof ptyRef.resolveCwd === 'function') {
      try {
        return ptyRef.resolveCwd(node);
      } catch (error) {
        console.error('[notifications] resolveCwd failed:', error.message);
      }
    }
    try {
      const root = storeRef.get().project.root;
      return root;
    } catch {
      return '';
    }
  }

  function getProvider(cliType) {
    try {
      return registryRef.get(cliType);
    } catch (error) {
      return null;
    }
  }

  function resolveTurnData(conv, node, provider, payload = {}) {
    const cwd = resolveCwd(node);

    // Hook 携带的 sessionId 优先绑定：AGY / Codex 的会话 id 由 CLI 侧决定。
    if (payload.sessionId && !conv.sessionId) {
      storeRef.updateConversation(conv.id, { sessionId: payload.sessionId });
      if (typeof storeRef.saveNow === 'function') storeRef.saveNow();
      send({ type: 'state', state: storeRef.get() });
    }

    if (!conv.sessionId && ptyRef && typeof ptyRef.tryBindSession === 'function') {
      try {
        ptyRef.tryBindSession(conv.id);
      } catch (error) {
        console.error('[notifications] tryBindSession failed:', error.message);
      }
    }

    // 绑定后 store 里的 conv 对象会被原地更新，重新取一次保证读到最新 id。
    const fresh = storeRef.findConversation(conv.id);
    if (fresh) conv = fresh.conv;

    let firstUserPrompt = String(conv.firstMessage || '').trim();
    let discovered = null;
    if (!firstUserPrompt && provider && typeof provider.firstUserMessage === 'function') {
      try {
        const first = provider.firstUserMessage(cwd, conv.sessionId, 2000);
        if (first && first.found && first.text) {
          firstUserPrompt = String(first.text).trim();
          discovered = first;
        }
      } catch (error) {
        console.error('[notifications] firstUserMessage failed:', error.message);
      }
    }
    if (!firstUserPrompt) firstUserPrompt = String(conv.firstPrompt || '').trim();
    if (!firstUserPrompt) firstUserPrompt = String(payload.lastUserPrompt || '').trim();

    if (discovered && firstUserPrompt && !conv.firstMessage) {
      const at = discovered.at || new Date().toISOString();
      storeRef.updateConversation(conv.id, {
        firstMessage: firstUserPrompt,
        firstMessageSource: 'transcript',
        firstMessageAt: at,
      });
      if (typeof storeRef.saveSoon === 'function') storeRef.saveSoon();
    }

    let latest = { found: false };
    if (provider && typeof provider.latestTurn === 'function') {
      try {
        latest = provider.latestTurn(cwd, conv.sessionId, 8000) || { found: false };
      } catch (error) {
        console.error('[notifications] latestTurn failed:', error.message);
        latest = { found: false };
      }
    }

    const lastUserPrompt =
      String(payload.lastUserPrompt || '').trim() ||
      String(latest.lastUserPrompt || '').trim() ||
      firstUserPrompt ||
      '';
    const assistantResult =
      String(payload.assistantResult || '').trim() ||
      String(latest.lastAssistantMessage || '').trim() ||
      '';
    const sessionId = conv.sessionId || payload.sessionId || '';

    return { firstUserPrompt, lastUserPrompt, assistantResult, sessionId };
  }

  function pruneDedupe(now) {
    for (const [key, at] of recentKeys) {
      if (now - at > DEDUPE_WINDOW_MS) recentKeys.delete(key);
    }
  }

  function hasRecentNotification(convId, withinMs) {
    const at = lastEmittedAt.get(convId) || 0;
    return Boolean(at) && Date.now() - at < withinMs;
  }

  async function handleHook(payload = {}) {
    const convId = String(payload.convId || '').trim();
    if (!convId) return { ok: false, error: '对话不存在' };
    const found = storeRef.findConversation(convId);
    if (!found) return { ok: false, error: '对话不存在' };

    const { node, conv } = found;
    const cliType = conv.cliType || payload.cliType || 'claude';
    const provider = getProvider(cliType);
    if (!provider) return { ok: false, error: `不支持的 CLI 类型：${cliType}` };

    let turn = resolveTurnData(conv, node, provider, payload);
    // Stop hook 可能在 transcript 尚未落盘的瞬间触发：稍等一拍、清缓存后重读一次。
    if (!turn.assistantResult) {
      await delay(FLUSH_RETRY_DELAY_MS);
      try {
        if (typeof provider.invalidateSessionCache === 'function') {
          provider.invalidateSessionCache(conv.sessionId);
        }
      } catch {}
      turn = resolveTurnData(conv, node, provider, payload);
    }

    if (!turn.assistantResult && !turn.lastUserPrompt) {
      // 如果该会话有正在执行的 SuperAgent 分控派发任务，绝不因为 transcript 延迟落盘而静默吞掉 Stop Hook！
      let activeDispatch = false;
      try {
        activeDispatch = typeof hasActiveDispatch === 'function' && Boolean(hasActiveDispatch(convId));
      } catch {}
      if (!activeDispatch) {
        return { ok: true, skipped: true };
      }
      // 尝试从 PTY 尾部抢救简短摘要
      try {
        const snap = ptyRef && typeof ptyRef.snapshot === 'function' ? ptyRef.snapshot(convId) : null;
        const raw = snap && typeof snap.data === 'string' ? snap.data : '';
        if (raw) {
          turn.assistantResult = raw
            .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
            .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
            .replace(/[\r]+/g, '\n')
            .trim()
            .slice(-1600);
        }
      } catch {}
    }

    const now = Date.now();
    pruneDedupe(now);

    const keys = [
      `${convId}|${payload.turnId || ''}|${makeSnippet(turn.assistantResult || turn.lastUserPrompt, 80)}`,
    ];
    const resultKey = makeSnippet(turn.assistantResult, 80);
    // 同一轮结果的第二种指纹：AGY 的 Stop hook 与 title-bridge 的 idle 兜底
    // 没有共同的 turnId，但 assistant 结果相同，必须视为同一条通知。
    if (resultKey) keys.push(`${convId}|${resultKey}`);

    if (keys.some((key) => recentKeys.has(key))) {
      return { ok: true, deduped: true };
    }
    for (const key of keys) recentKeys.set(key, now);

    const notification = {
      id: crypto.randomUUID(),
      convId: conv.id,
      parentConvId: conv.parentConvId || null,
      nodeId: node.id,
      nodeTitle: node.title || '任务组',
      nodeColor: node.color || '#e8b45f',
      convTitle: conv.title || '新对话',
      cliType: provider.id || cliType,
      sessionId: turn.sessionId || '',
      event: String(payload.event || 'Stop'),
      firstUserPrompt: turn.firstUserPrompt.slice(0, 6000),
      lastUserPrompt: turn.lastUserPrompt.slice(0, 6000),
      assistantResult: turn.assistantResult.slice(0, 12000),
      snippet: makeSnippet(
        turn.assistantResult || turn.lastUserPrompt || '已完成本轮处理',
        96
      ),
      read: false,
      createdAt: new Date().toISOString(),
    };

    items.unshift(notification);
    if (items.length > MAX_ITEMS) items.length = MAX_ITEMS;
    lastEmittedAt.set(convId, now);

    send({ type: 'cli-notification', notification });
    // 非去重的真实回合完成后通知流控引擎（A2A 单条串行推进的关键入口）。
    callHook(onTurnComplete, {
      convId: conv.id,
      cliType: notification.cliType,
      turnId: payload.turnId || '',
      lastUserPrompt: turn.lastUserPrompt,
      assistantResult: turn.assistantResult,
      snippet: notification.snippet,
      event: notification.event,
    });
    return { ok: true, notification };
  }

  /**
   * 流控专用通知：把 A2A 的「等待人类确认 / 熔断」等事件直接推入通知面板，
   * 让用户在通知中心一眼看到需要人工介入的目标会话。
   */
  function emitFlowNotice({ convId, title, snippet, detail, event } = {}) {
    const id = String(convId || '').trim();
    const found = id ? storeRef.findConversation(id) : null;
    const conv = found ? found.conv : null;
    const node = found ? found.node : null;
    const text = String(detail || snippet || title || '').trim();
    const notification = {
      id: crypto.randomUUID(),
      convId: id,
      parentConvId: conv ? conv.parentConvId || null : null,
      nodeId: node ? node.id : null,
      nodeTitle: node ? node.title || '任务组' : '',
      nodeColor: node ? node.color || '#e8b45f' : '#e8b45f',
      convTitle: conv ? conv.title || '新对话' : '',
      cliType: conv ? conv.cliType || '' : '',
      sessionId: conv ? conv.sessionId || '' : '',
      event: String(event || 'a2a-flow'),
      flow: true,
      title: String(title || '').slice(0, 120),
      firstUserPrompt: '',
      lastUserPrompt: '',
      assistantResult: text.slice(0, 12000),
      snippet: makeSnippet(snippet || title || text || 'A2A 流控事件', 96),
      read: false,
      createdAt: new Date().toISOString(),
    };
    items.unshift(notification);
    if (items.length > MAX_ITEMS) items.length = MAX_ITEMS;
    send({ type: 'cli-notification', notification });
    return notification;
  }

  // AGY 的 agent_state → idle 兜底：延迟 500ms，把优先级让给主 Stop hook，
  // 若它已经产出通知则直接跳过，避免重复。
  function handleAgentIdle(convId) {
    const id = String(convId || '').trim();
    if (!id) return;
    const timer = setTimeout(() => {
      if (hasRecentNotification(id, AGENT_IDLE_DEDUPE_MS)) return;
      Promise.resolve(handleHook({ convId: id, event: 'agent-idle' })).catch((error) => {
        console.error('[notifications] agent-idle hook failed:', error.message);
      });
    }, AGENT_IDLE_DELAY_MS);
    timer.unref?.();
  }

  function list() {
    return items.slice();
  }

  function broadcastList() {
    send({ type: 'cli-notifications', list: items.slice() });
  }

  function markRead(id) {
    const value = String(id || '').trim();
    if (!value) return null;
    const item = items.find((entry) => entry.id === value);
    if (!item) return null;
    item.read = true;
    broadcastList();
    return item;
  }

  function dismiss(id) {
    const value = String(id || '').trim();
    if (!value) return false;
    const index = items.findIndex((entry) => entry.id === value);
    if (index < 0) return false;
    items.splice(index, 1);
    broadcastList();
    return true;
  }

  function dismissForConv(convId) {
    const value = String(convId || '').trim();
    if (!value) return;
    lastEmittedAt.delete(value);
    const before = items.length;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (item.convId === value || item.parentConvId === value) items.splice(i, 1);
    }
    if (items.length !== before) broadcastList();
  }

  function clear() {
    items.length = 0;
    send({ type: 'cli-notifications', list: [] });
  }

  return {
    handleHook,
    handleAgentIdle,
    emitFlowNotice,
    list,
    markRead,
    dismiss,
    dismissForConv,
    clear,
    // 暴露给测试与调试
    _items: items,
    _recentKeys: recentKeys,
    makeSnippet,
    resolveTurnData,
    MAX_ITEMS,
    DEDUPE_WINDOW_MS,
  };
}

module.exports = {
  createNotificationManager,
  makeSnippet,
  MAX_ITEMS,
  DEDUPE_WINDOW_MS,
};
