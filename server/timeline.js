'use strict';

/**
 * DevAtlas Agent 运行时间线追踪器。
 *
 * 每个 Chat 的一轮「工作爆发」都会落成一条 timelineRun：
 *  - 用户输入 / A2A 投递时 beginRun 开启一条 running 记录；
 *  - Stop hook 回传本轮结果时 finishRun 收尾（endedAt / status / 结果摘要）；
 *  - PTY 退出时 onPtyExit 兜底收尾，避免出现永远 running 的僵尸区间；
 *  - 启动时 backfillExisting 为历史会话补一条可展示的只读区间。
 *
 * 所有依赖通过 options 注入，方便单测；缺省时回落到真实模块。
 */

const MERGE_WINDOW_MS = 3000;
const MAX_PROMPT = 2000;
const MAX_RESULT = 6000;
const MAX_SUMMARY = 160;
const HISTORY_WINDOW_MS = 4 * 3600 * 1000;
const HISTORY_TAIL_MS = 45 * 60 * 1000;
const SYNTHETIC_SPAN_MS = 12000;
const BACKFILL_FALLBACK_SPAN_MS = 90 * 1000;

const STATUSES = ['running', 'done', 'stopped', 'exited'];
const TRIGGERS = ['user', 'a2a', 'master', 'session'];

function asId(value) {
  return String(value == null ? '' : value).trim();
}

function nowIso() {
  return new Date().toISOString();
}

function asIso(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function toMs(value, fallback = null) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// 把 markdown / 终端文本压成单行预览：去掉代码围栏、标题井号、强调符号，
// 折叠所有空白，超长截断并补省略号。
function makeTimelineSnippet(text, max = 72) {
  const clean = String(text || '')
    .replace(/```[a-zA-Z0-9_+.-]*/g, ' ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[`*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function createTimelineTracker(options = {}) {
  const storeRef = options.store || require('./store');
  // pty / registry 目前不直接使用，但保留注入位以便后续扩展（例如读取 CLI 标签）。
  const send = typeof options.broadcast === 'function' ? options.broadcast : () => {};

  const activeRunByConv = new Map(); // convId -> runId

  function broadcast(message) {
    try {
      send(message);
    } catch (error) {
      console.error('[timeline] broadcast failed:', error.message);
    }
  }

  function broadcastRun(run, { withState = true } = {}) {
    if (!run) return;
    broadcast({ type: 'timeline-run', run });
    if (withState) {
      try {
        broadcast({ type: 'state', state: storeRef.get() });
      } catch (error) {
        console.error('[timeline] state broadcast failed:', error.message);
      }
    }
  }

  function saveNow() {
    try {
      if (typeof storeRef.saveNow === 'function') storeRef.saveNow();
      else if (typeof storeRef.saveSoon === 'function') storeRef.saveSoon();
    } catch (error) {
      console.error('[timeline] save failed:', error.message);
    }
  }

  function findRun(runId) {
    if (!runId) return null;
    try {
      return typeof storeRef.findTimelineRun === 'function'
        ? storeRef.findTimelineRun(runId)
        : null;
    } catch {
      return null;
    }
  }

  /**
   * 开启一轮新的运行记录。
   * 同一 Chat 在 3 秒内的重复信号（例如 Hook 与用户输入双触发）会合并到同一条，
   * 而不是生成两条几乎重合的 Gantt 区间。
   */
  function beginRun({
    convId,
    trigger = 'user',
    prompt = '',
    a2aSourceTitle = null,
    startedAt = null,
  } = {}) {
    const id = asId(convId);
    if (!id) return null;
    const found = storeRef.findConversation(id);
    if (!found || found.isMaster || found.isIntake) {
      activeRunByConv.delete(id);
      return null;
    }
    const { node, conv } = found;
    const runTrigger = TRIGGERS.includes(trigger) ? trigger : 'user';
    const promptText = String(prompt || '').slice(0, MAX_PROMPT);
    const sourceTitle =
      typeof a2aSourceTitle === 'string' && a2aSourceTitle.trim()
        ? a2aSourceTitle.trim().slice(0, MAX_SUMMARY)
        : null;

    const activeId = activeRunByConv.get(id);
    if (activeId) {
      const existing = findRun(activeId);
      if (existing && existing.status === 'running') {
        const startedMs = toMs(existing.startedAt, 0);
        const age = Date.now() - startedMs;
        const fresh = age >= 0 && age <= MERGE_WINDOW_MS;
        if (fresh && (!existing.prompt || existing.trigger === runTrigger)) {
          const merged = storeRef.updateTimelineRun(existing.id, {
            prompt: promptText || existing.prompt,
            summary: makeTimelineSnippet(promptText, 72) || existing.summary,
            a2aSourceTitle: sourceTitle || existing.a2aSourceTitle,
            trigger: runTrigger,
          });
          broadcastRun(merged, { withState: false });
          return merged;
        }
        // 漏了 Stop hook 的旧区间：先安全收尾，再开启新的一轮。
        const closed = storeRef.updateTimelineRun(existing.id, {
          endedAt: nowIso(),
          status: 'done',
        });
        broadcastRun(closed, { withState: false });
      }
      activeRunByConv.delete(id);
    }

    const run = storeRef.addTimelineRun({
      convId: id,
      nodeId: node.id,
      cliType: conv.cliType,
      startedAt: asIso(startedAt) || nowIso(),
      endedAt: null,
      status: 'running',
      trigger: runTrigger,
      prompt: promptText,
      summary:
        makeTimelineSnippet(promptText, 72) ||
        (runTrigger === 'a2a'
          ? `A2A 来自 ${sourceTitle || '上游'}`
          : conv.title || ''),
      result: '',
      a2aSourceTitle: sourceTitle,
    });
    if (!run) return null;
    activeRunByConv.set(id, run.id);
    broadcastRun(run);
    return run;
  }

  /**
   * 收尾当前运行记录。若没有对应的 beginRun（例如恢复历史会话后直接完成一轮），
   * 在 status === 'done' 且有内容时补一条合理时长的已完成记录。
   */
  function finishRun(
    convId,
    { status = 'done', prompt = '', result = '', summary = '', endedAt = null } = {}
  ) {
    const id = asId(convId);
    if (!id) return null;
    const found = storeRef.findConversation(id);
    if (!found || found.isMaster || found.isIntake) {
      activeRunByConv.delete(id);
      return null;
    }
    const { node, conv } = found;
    const runStatus = STATUSES.includes(status) ? status : 'done';
    const promptText = String(prompt || '').slice(0, MAX_PROMPT);
    const resultText = String(result || '').slice(0, MAX_RESULT);
    const summaryText = String(summary || '').slice(0, MAX_SUMMARY);
    const endIso = asIso(endedAt) || nowIso();

    const runId = activeRunByConv.get(id);
    const existing = findRun(runId);
    if (existing && existing.status === 'running') {
      // 保证区间时长恒为正：同一毫秒内开始时至少补足 1 秒。
      let finalEndIso = endIso;
      const startMs = toMs(existing.startedAt, 0);
      const endMs = toMs(endIso, Date.now());
      if (endMs <= startMs) finalEndIso = new Date(startMs + 1000).toISOString();

      const updated = storeRef.updateTimelineRun(existing.id, {
        endedAt: finalEndIso,
        status: runStatus,
        prompt: promptText || existing.prompt,
        result: resultText || existing.result,
        summary:
          summaryText ||
          makeTimelineSnippet(resultText || promptText || existing.prompt, 72) ||
          existing.summary,
      });
      activeRunByConv.delete(id);
      saveNow();
      broadcastRun(updated);
      return updated;
    }

    if (runStatus === 'done' && (promptText || resultText)) {
      // 没有 beginRun 的完成事件（粘贴输入 / 历史会话）：补一条可见的短区间。
      const endMs = toMs(endIso, Date.now());
      const run = storeRef.addTimelineRun({
        convId: id,
        nodeId: node.id,
        cliType: conv.cliType,
        startedAt: new Date(endMs - SYNTHETIC_SPAN_MS).toISOString(),
        endedAt: new Date(endMs).toISOString(),
        status: 'done',
        trigger: 'user',
        prompt: promptText,
        summary:
          summaryText || makeTimelineSnippet(promptText || resultText, 72) || conv.title || '',
        result: resultText,
        a2aSourceTitle: null,
      });
      if (!run) return null;
      saveNow();
      broadcastRun(run);
      return run;
    }
    return null;
  }

  /** PTY 退出兜底：normal stop 记为 stopped，异常退出记为 exited。 */
  function onPtyExit(convId, exitCode) {
    const id = asId(convId);
    if (!id || !activeRunByConv.has(id)) return null;
    return finishRun(id, { status: exitCode === 0 ? 'stopped' : 'exited' });
  }

  /**
   * 启动时幂等补齐历史会话：只对「一条时间线都没有」的会话补 1 条只读记录。
   * 返回新增条数，方便测试断言。
   */
  function backfillExisting() {
    let added = 0;
    let nodes = [];
    try {
      nodes = storeRef.get().nodes || [];
    } catch {
      return 0;
    }
    let existing = [];
    try {
      existing = typeof storeRef.listTimelineRuns === 'function'
        ? storeRef.listTimelineRuns() || []
        : [];
    } catch {
      existing = [];
    }
    const convIdsWithRuns = new Set(existing.map((run) => run.convId));

    for (const node of nodes) {
      for (const conv of node.conversations || []) {
        if (!conv || !conv.id) continue;
        if (convIdsWithRuns.has(conv.id)) continue;
        const evidence =
          conv.startedBefore ||
          conv.lastActiveAt ||
          conv.firstMessage ||
          conv.firstPrompt ||
          conv.summary;
        if (!evidence) continue;

        const endMs =
          toMs(conv.lastActiveAt) ??
          toMs(conv.summaryAt) ??
          toMs(conv.firstMessageAt) ??
          toMs(conv.createdAt) ??
          Date.now();
        const createdMs = toMs(conv.createdAt, null);
        let startMs;
        if (Number.isFinite(createdMs) && createdMs < endMs && endMs - createdMs <= HISTORY_WINDOW_MS) {
          startMs = createdMs;
        } else if (Number.isFinite(createdMs) && createdMs < endMs) {
          // 创建时间过久远（可能是长期挂着的会话）：只保留收尾前 45 分钟的区间。
          startMs = Math.max(createdMs, endMs - HISTORY_TAIL_MS);
        } else {
          startMs = endMs - BACKFILL_FALLBACK_SPAN_MS;
        }
        if (startMs >= endMs) startMs = endMs - BACKFILL_FALLBACK_SPAN_MS;

        const firstText = conv.firstMessage || conv.firstPrompt || '';
        const run = storeRef.addTimelineRun({
          convId: conv.id,
          nodeId: node.id,
          cliType: conv.cliType,
          startedAt: new Date(startMs).toISOString(),
          endedAt: new Date(endMs).toISOString(),
          status: 'done',
          trigger: 'session',
          prompt: String(firstText || '').slice(0, MAX_PROMPT),
          summary:
            makeTimelineSnippet(
              conv.firstMessage || conv.firstPrompt || conv.summary || conv.title,
              72
            ) || conv.title || '',
          result: String(conv.summary || '').slice(0, MAX_RESULT),
          a2aSourceTitle: null,
        });
        if (run) {
          convIdsWithRuns.add(conv.id);
          added += 1;
        }
      }
    }
    if (added > 0) saveNow();
    return added;
  }

  /** 供 REST / WS 使用的全量时间线（按 startedAt 升序）。 */
  function listRuns() {
    let runs = [];
    try {
      runs = typeof storeRef.listTimelineRuns === 'function'
        ? storeRef.listTimelineRuns() || []
        : [];
    } catch {
      runs = [];
    }
    return runs
      .slice()
      .sort((a, b) => (toMs(a.startedAt, 0) || 0) - (toMs(b.startedAt, 0) || 0));
  }

  function reset() {
    activeRunByConv.clear();
  }

  return {
    beginRun,
    finishRun,
    onPtyExit,
    backfillExisting,
    listRuns,
    reset,
    // 调试/测试观察内部状态
    _activeRunByConv: activeRunByConv,
  };
}

module.exports = {
  createTimelineTracker,
  makeTimelineSnippet,
  MERGE_WINDOW_MS,
};
