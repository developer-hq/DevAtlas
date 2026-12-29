import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { cliMeta } from './api.js';
import { statusMeta } from './status.js';
import { translate, useI18n } from './i18n.js';
import { FirstMessageBubble, useFirstMessageTip } from './FirstMessageTip.jsx';
import './RoadmapDrawer.css';

const LEFT_COL = 256;
const AXIS_H = 30;
const CONV_ROW_H = 34;
const MIN_HEIGHT = 170;
const MIN_PX_PER_SEC = 0.02;
const MAX_PX_PER_SEC = 24;
const CLICK_DELAY = 180;
const PAD_RATIO = 0.08;
const LIVE_STATUSES = new Set(['running', 'starting', 'live', 'waiting', 'busy']);
const FINAL_STATUSES = new Set([
  'exited',
  'stopped',
  'done',
  'completed',
  'finished',
  'failed',
  'error',
  'cancelled',
  'canceled',
]);
const TICK_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600,
  43200, 86400, 172800, 604800,
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function numberish(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const text = value.trim();
  if (!text) return NaN;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return NaN;
}

function toMs(value) {
  if (value === null || value === undefined || value === '') return NaN;
  const numeric = numberish(value);
  if (Number.isFinite(numeric)) {
    // 兼容秒级时间戳（10 位）与毫秒级时间戳（13 位）。
    return Math.abs(numeric) < 1e11 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : NaN;
}

function runStartMs(run) {
  return toMs(
    run.startedAt ??
      run.startAt ??
      run.startMs ??
      run.startTime ??
      run.start ??
      run.createdAt ??
      run.timestamp ??
      run.ts
  );
}

function runExplicitEndMs(run) {
  const explicit = toMs(
    run.endedAt ??
      run.finishedAt ??
      run.endAt ??
      run.endMs ??
      run.endTime ??
      run.completedAt ??
      run.stoppedAt ??
      run.exitedAt ??
      run.end
  );
  if (Number.isFinite(explicit)) return explicit;
  const duration = numberish(run.durationMs ?? run.duration);
  const start = runStartMs(run);
  if (Number.isFinite(duration) && duration >= 0 && Number.isFinite(start)) {
    return start + duration;
  }
  return NaN;
}

export function isRunLive(run) {
  if (!run) return false;
  const status = String(run.status || '').toLowerCase();
  if (LIVE_STATUSES.has(status)) return true;
  if (FINAL_STATUSES.has(status)) return false;
  return !Number.isFinite(runExplicitEndMs(run));
}

function runEndMs(run, now) {
  const start = runStartMs(run);
  const explicit = runExplicitEndMs(run);
  if (Number.isFinite(explicit)) return Math.max(Number.isFinite(start) ? start : explicit, explicit);
  if (isRunLive(run)) return Math.max(Number.isFinite(start) ? start : now, now);
  return Number.isFinite(start) ? start : now;
}

function asText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join('\n');
  if (typeof value === 'object') {
    return asText(value.text ?? value.content ?? value.summary ?? value.message ?? value.output ?? '');
  }
  return '';
}

function firstText(...values) {
  for (const value of values) {
    const text = asText(value).trim();
    if (text) return text;
  }
  return '';
}

function runPromptOf(run, conv) {
  return firstText(
    run.prompt,
    run.input,
    run.message,
    run.command,
    run.text,
    conv?.firstMessage,
    conv?.firstUserMessage
  );
}

function runResultOf(run, conv) {
  return firstText(
    run.result,
    run.summary,
    run.output,
    run.response,
    run.assistantSummary,
    conv?.summary,
    conv?.lastSummary
  );
}

function runTrigger(run) {
  return String(run.trigger ?? run.source ?? run.origin ?? '').toLowerCase();
}

function runStatusMeta(run, lang = 'zh') {
  const status = String(run.status || '').toLowerCase();
  if (status === 'running' || status === 'starting' || status === 'live' || status === 'busy') {
    return statusMeta('running', lang);
  }
  if (status === 'waiting') return statusMeta('waiting', lang);
  if (status === 'exited' || status === 'failed' || status === 'error') {
    return statusMeta('exited', lang);
  }
  if (status === 'stopped' || status === 'cancelled' || status === 'canceled') {
    return statusMeta('stopped', lang);
  }
  return { label: translate(lang, 'roadmap.detail.done'), tone: 'done' };
}

function triggerLabel(run, compact = false, lang = 'zh') {
  const trigger = runTrigger(run);
  if (trigger === 'a2a') {
    const from = firstText(
      run.a2aSourceTitle,
      run.fromConvTitle,
      run.sourceConvTitle,
      run.parentConvTitle,
      run.triggerLabel,
      run.reason
    );
    if (compact) return translate(lang, 'roadmap.a2aBadge');
    return from
      ? translate(lang, 'roadmap.a2aFrom', { from })
      : translate(lang, 'roadmap.a2aBadge');
  }
  if (trigger === 'master') {
    return translate(lang, 'roadmap.masterBadge');
  }
  if (trigger === 'human' || trigger === 'prompt' || trigger === 'user' || trigger === 'manual') {
    return translate(lang, 'roadmap.humanPrompt');
  }
  if (
    trigger === 'resume' ||
    trigger === 'history' ||
    trigger === 'session' ||
    trigger === 'snapshot'
  ) {
    return translate(lang, 'roadmap.history');
  }
  if (trigger === 'system') return lang === 'en' ? 'System' : '系统';
  if (trigger && trigger !== 'auto') {
    return firstText(run.triggerLabel, run.trigger) || translate(lang, 'roadmap.sessionRecord');
  }
  return translate(lang, 'roadmap.sessionRecord');
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function formatClock(ms, spanMs) {
  if (!Number.isFinite(ms)) return '—';
  const date = new Date(ms);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  if (spanMs < 6 * 3_600_000) return time;
  if (spanMs < 2 * 86_400_000) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

function formatDateTime(ms) {
  if (!Number.isFinite(ms)) return '—';
  const date = new Date(ms);
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}:${pad(date.getSeconds())}`;
}

function formatDuration(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs < 0) return '—';
  const total = Math.max(0, Math.round(durationMs / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds ? `${minutes}m${pad(seconds)}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h${pad(rest)}m` : `${hours}h`;
}

function snippet(text, limit = 48) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

function buildTicks(startMs, endMs, pxPerMs) {
  const spanMs = Math.max(1000, endMs - startMs);
  const pxPerSec = pxPerMs * 1000;
  const targetGap = 92;
  const targetSec = targetGap / Math.max(pxPerSec, 0.0001);
  let stepSec = TICK_STEPS[TICK_STEPS.length - 1];
  for (const candidate of TICK_STEPS) {
    if (candidate >= targetSec) {
      stepSec = candidate;
      break;
    }
  }
  const stepMs = stepSec * 1000;
  const first = Math.ceil(startMs / stepMs) * stepMs;
  const ticks = [];
  for (let value = first; value <= endMs && ticks.length < 480; value += stepMs) {
    ticks.push(value);
  }
  return { ticks, stepMs };
}

function groupColor(node) {
  return node?.color || '#8b9bb4';
}

function runKey(run, conv, index) {
  return run.id || `${conv?.id || 'conv'}-${runStartMs(run)}-${index}`;
}

/**
 * 构建「任务组 → 对话泳道 → 操作」三层数据。
 * 后端时间轴按 convId 记录；这里用 state.nodes 里的任务组/对话补全标题与颜色，
 * 并兼容已删除对话、缺失 nodeId 的历史操作。
 */
function buildGroups(nodes, runs, lang = 'zh') {
  const runsByConv = new Map();
  const unknownNodeRuns = [];
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run) continue;
    if (!run.convId) {
      unknownNodeRuns.push(run);
      continue;
    }
    const list = runsByConv.get(run.convId) || [];
    list.push(run);
    runsByConv.set(run.convId, list);
  }

  const groups = [];
  const knownConvIds = new Set();

  for (const node of Array.isArray(nodes) ? nodes : []) {
    const conversations = node.conversations || [];
    const ids = new Set(conversations.map((conv) => conv.id));
    const childrenByParent = new Map();
    for (const conv of conversations) {
      if (!conv.parentConvId || !ids.has(conv.parentConvId)) continue;
      const list = childrenByParent.get(conv.parentConvId) || [];
      list.push(conv);
      childrenByParent.set(conv.parentConvId, list);
    }

    const rows = [];
    const visited = new Set();
    const walk = (conv, depth) => {
      if (!conv || visited.has(conv.id)) return;
      visited.add(conv.id);
      knownConvIds.add(conv.id);
      rows.push({
        conv,
        depth: Math.min(depth, 3),
        runs: runsByConv.get(conv.id) || [],
      });
      for (const child of childrenByParent.get(conv.id) || []) walk(child, depth + 1);
    };

    for (const conv of conversations) {
      if (!conv.parentConvId || !ids.has(conv.parentConvId)) walk(conv, 0);
    }
    for (const conv of conversations) {
      if (!visited.has(conv.id)) walk(conv, 0);
    }

    // 对话已被删除但时间轴仍留有操作：用 run 上的标题补一条泳道，避免数据丢失。
    const orphanRuns = [...runsByConv.entries()].filter(
      ([convId, list]) => !knownConvIds.has(convId) && list.some((run) => run.nodeId === node.id)
    );
    for (const [convId, list] of orphanRuns) {
      const sample = list[0] || {};
      knownConvIds.add(convId);
      rows.push({
        conv: {
          id: convId,
          title: firstText(sample.convTitle, sample.title, translate(lang, 'roadmap.deletedConv')),
          status: sample.status || 'idle',
          cliType: sample.cliType,
        },
        depth: 0,
        runs: list,
        orphan: true,
      });
    }

    groups.push({
      node,
      rows,
      runs: rows.flatMap((row) => row.runs),
    });
  }

  // 尚未匹配到任务组的操作（例如 state 尚未加载完）聚合到一个占位组。
  const leftover = [];
  for (const [convId, list] of runsByConv.entries()) {
    if (!knownConvIds.has(convId)) leftover.push(...list);
  }
  leftover.push(...unknownNodeRuns);
  if (leftover.length > 0) {
    const byNode = new Map();
    for (const run of leftover) {
      const key = run.nodeId || run.convId || '__unknown__';
      const list = byNode.get(key) || [];
      list.push(run);
      byNode.set(key, list);
    }
    for (const [key, list] of byNode.entries()) {
      const sample = list[0] || {};
      const node = {
        id: key,
        title: firstText(sample.nodeTitle, sample.groupTitle, translate(lang, 'roadmap.ungrouped')),
        color: sample.nodeColor || '#7b879b',
        taskCard: {},
        synthetic: true,
      };
      const rowsByConv = new Map();
      for (const run of list) {
        const convId = run.convId || `${key}-unknown`;
        const rowList = rowsByConv.get(convId) || [];
        rowList.push(run);
        rowsByConv.set(convId, rowList);
      }
      const rows = [...rowsByConv.entries()].map(([convId, rowList]) => ({
        conv: {
          id: convId,
          title: firstText(rowList[0]?.convTitle, rowList[0]?.title, translate(lang, 'roadmap.unknownConv')),
          status: rowList[0]?.status || 'idle',
          cliType: rowList[0]?.cliType,
        },
        depth: 0,
        runs: rowList,
        orphan: true,
      }));
      groups.push({ node, rows, runs: list, synthetic: true });
    }
  }

  return groups;
}

export default function RoadmapDrawer({
  runs,
  nodes,
  height,
  defaultHeight,
  fullscreen,
  onHeightChange,
  onHeightCommit,
  onToggleFullscreen,
  onClose,
  onOpenConv,
  onSelectNode,
}) {
  const { t, isEn, lang } = useI18n();
  const drawerRef = useRef(null);
  const viewportRef = useRef(null);
  const clickTimerRef = useRef(0);
  const hoverHideTimerRef = useRef(0);
  const dragRef = useRef(null);
  const heightRef = useRef(height);
  const fullscreenRef = useRef(fullscreen);
  const pxPerSecRef = useRef(0.4);
  const pxPerMsRef = useRef(0.0004);
  const domainRef = useRef(null);
  const pendingAnchorRef = useRef(null);
  const userZoomRef = useRef(false);
  const suppressClickUntilRef = useRef(0);
  const panRef = useRef(null);
  const emptyAnchorRef = useRef(0);

  const [pxPerSec, setPxPerSec] = useState(0.4);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [filter, setFilter] = useState('all');
  const [groupFilter, setGroupFilter] = useState('all');
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [hoverInfo, setHoverInfo] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [panning, setPanning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [fitNonce, setFitNonce] = useState(0);

  const { tip, show, keepOpen, scheduleHide } = useFirstMessageTip();

  heightRef.current = height;
  fullscreenRef.current = fullscreen;
  pxPerSecRef.current = pxPerSec;
  pxPerMsRef.current = pxPerSec / 1000;

  const groups = useMemo(() => buildGroups(nodes, runs, lang), [nodes, runs, lang]);

  const visibleGroups = useMemo(() => {
    const liveOnly = filter === 'live';
    const result = [];
    for (const group of groups) {
      if (groupFilter !== 'all' && group.node.id !== groupFilter) continue;
      const rows = [];
      let groupRuns = [];
      for (const row of group.rows) {
        const rowRuns = liveOnly ? row.runs.filter(isRunLive) : row.runs;
        if (liveOnly && rowRuns.length === 0) continue;
        rows.push({ ...row, visibleRuns: rowRuns });
        groupRuns = groupRuns.concat(rowRuns);
      }
      if (liveOnly && groupRuns.length === 0) continue;
      result.push({ ...group, rows, runs: groupRuns });
    }

    // 1/3 高度只露出前几行：有操作的组优先，运行中的组最前，其次按最近操作倒序，
    // 没有任何操作的组沉底，避免用户先滚过一串空泳道才能看到甘特条。
    const decorated = result.map((group, index) => {
      const live = group.runs.some(isRunLive);
      let latest = -Infinity;
      for (const run of group.runs) {
        const start = runStartMs(run);
        if (Number.isFinite(start) && start > latest) latest = start;
        const end = runExplicitEndMs(run);
        if (Number.isFinite(end) && end > latest) latest = end;
      }
      return {
        group,
        index,
        rank: live ? 2 : group.runs.length > 0 ? 1 : 0,
        latest: Number.isFinite(latest) ? latest : 0,
      };
    });
    decorated.sort(
      (a, b) => b.rank - a.rank || b.latest - a.latest || a.index - b.index
    );
    return decorated.map((item) => item.group);
  }, [groups, filter, groupFilter]);

  const visibleRunCount = useMemo(
    () => visibleGroups.reduce((sum, group) => sum + group.runs.length, 0),
    [visibleGroups]
  );
  const activeRunCount = useMemo(
    () => visibleGroups.reduce((sum, group) => sum + group.runs.filter(isRunLive).length, 0),
    [visibleGroups]
  );
  const hasLive = activeRunCount > 0;

  useEffect(() => {
    if (!hasLive) return undefined;
    setNowTick(Date.now());
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasLive]);

  const domain = useMemo(() => {
    if (!emptyAnchorRef.current) emptyAnchorRef.current = Date.now();
    let min = Infinity;
    let baseMax = -Infinity;
    for (const group of visibleGroups) {
      for (const row of group.rows) {
        for (const run of row.visibleRuns) {
          const start = runStartMs(run);
          if (!Number.isFinite(start)) continue;
          if (start < min) min = start;
          const explicitEnd = runExplicitEndMs(run);
          const anchorEnd = Number.isFinite(explicitEnd) ? Math.max(start, explicitEnd) : start;
          if (anchorEnd > baseMax) baseMax = anchorEnd;
        }
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(baseMax)) {
      const anchor = emptyAnchorRef.current;
      return {
        startMs: anchor - 10 * 60_000,
        endMs: anchor + 2 * 60_000,
        empty: true,
        spanMs: 12 * 60_000,
      };
    }
    const baseSpan = Math.max(30_000, baseMax - min);
    const padMs = Math.max(2_000, baseSpan * PAD_RATIO);
    // 起始时间只由已落盘的结果决定，运行中的 NOW 只向右扩展，避免每一秒整条时间轴抖动。
    const startMs = min - padMs;
    const endMs = Math.max(baseMax + padMs, hasLive ? nowTick + padMs : baseMax + padMs);
    return { startMs, endMs, empty: false, spanMs: endMs - startMs };
  }, [visibleGroups, nowTick, hasLive]);

  domainRef.current = domain;
  const pxPerMs = pxPerSec / 1000;
  const timelineWidth = Math.max(420, domain.spanMs * pxPerMs);
  const contentWidth = LEFT_COL + timelineWidth;
  const nowX = (nowTick - domain.startMs) * pxPerMs;
  const nowVisible = nowX >= 0 && nowX <= timelineWidth;

  const tickInfo = useMemo(
    () => buildTicks(domain.startMs, domain.endMs, pxPerMs),
    [domain.startMs, domain.endMs, pxPerMs]
  );
  const { ticks, stepMs } = tickInfo;

  const applyFit = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const usable = Math.max(160, el.clientWidth - LEFT_COL - 18);
    const spanSec = Math.max(1, (domainRef.current.endMs - domainRef.current.startMs) / 1000);
    const next = clamp(usable / spanSec, MIN_PX_PER_SEC, MAX_PX_PER_SEC);
    pendingAnchorRef.current = null;
    userZoomRef.current = false;
    setPxPerSec(next);
    el.scrollLeft = 0;
  }, []);

  // 初次渲染 / 筛选变化 / 宽度变化时自动适应全览；用户手动缩放后不再自动跳动。
  useEffect(() => {
    if (!viewportWidth) return;
    if (userZoomRef.current) return;
    applyFit();
  }, [applyFit, viewportWidth, filter, groupFilter, visibleGroups.length, visibleRunCount, fitNonce]);

  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    if (!anchor) return;
    pendingAnchorRef.current = null;
    const el = viewportRef.current;
    if (!el) return;
    const nextPxPerMs = pxPerSec / 1000;
    const target = LEFT_COL + (anchor.ms - domainRef.current.startMs) * nextPxPerMs - anchor.screenX;
    el.scrollLeft = Math.max(0, target);
  }, [pxPerSec]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;
    const update = () => {
      setViewportWidth(el.clientWidth);
      setViewportHeight(el.clientHeight);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const zoomAt = useCallback((clientX, factor) => {
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxScreenX = Math.max(LEFT_COL, el.clientWidth - 1);
    const screenX = clamp(clientX - rect.left, LEFT_COL, maxScreenX);
    const ms = domainRef.current.startMs + (el.scrollLeft + screenX - LEFT_COL) / pxPerMsRef.current;
    const next = clamp(pxPerSecRef.current * factor, MIN_PX_PER_SEC, MAX_PX_PER_SEC);
    if (next === pxPerSecRef.current) return;
    userZoomRef.current = true;
    pendingAnchorRef.current = { ms, screenX, pxPerSec: next };
    setPxPerSec(next);
  }, []);

  const zoomBy = useCallback(
    (factor) => {
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      zoomAt(rect.left + LEFT_COL + (el.clientWidth - LEFT_COL) / 2, factor);
    },
    [zoomAt]
  );

  const jumpToNow = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const now = Date.now();
    setNowTick(now);
    const x = LEFT_COL + (now - domainRef.current.startMs) * pxPerMsRef.current;
    el.scrollLeft = Math.max(0, x - (el.clientWidth - LEFT_COL) / 2);
  }, []);

  // 非被动滚轮：Ctrl/Cmd 缩放、Shift 横滚、无纵向溢出时滚轮横滚。
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;
    const onWheel = (event) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        zoomAt(event.clientX, event.deltaY < 0 ? 1.18 : 1 / 1.18);
        return;
      }
      if (event.shiftKey) {
        event.preventDefault();
        el.scrollLeft += event.deltaY || event.deltaX;
        return;
      }
      if (Math.abs(event.deltaX) > 0) return;
      if (event.deltaY !== 0 && el.scrollHeight <= el.clientHeight + 2) {
        event.preventDefault();
        el.scrollLeft += event.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  // 点击空白时间轴可 2D 拖拽平移。
  const startPan = useCallback((event) => {
    if (event.button !== 0) return;
    if (event.target.closest('.gantt-bar, button, select, .roadmap-detail')) return;
    const el = viewportRef.current;
    if (!el) return;
    const state = {
      startX: event.clientX,
      startY: event.clientY,
      left: el.scrollLeft,
      top: el.scrollTop,
      moved: false,
    };
    panRef.current = state;
    const onMove = (moveEvent) => {
      if (!panRef.current) return;
      const dx = moveEvent.clientX - state.startX;
      const dy = moveEvent.clientY - state.startY;
      if (!state.moved && Math.abs(dx) + Math.abs(dy) > 4) {
        state.moved = true;
        setPanning(true);
      }
      if (!state.moved) return;
      el.scrollLeft = Math.max(0, state.left - dx);
      el.scrollTop = Math.max(0, state.top - dy);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      panRef.current = null;
      setPanning(false);
      if (state.moved) suppressClickUntilRef.current = Date.now() + 140;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, []);

  useEffect(
    () => () => {
      window.clearTimeout(clickTimerRef.current);
      window.clearTimeout(hoverHideTimerRef.current);
      const drag = dragRef.current;
      if (drag) {
        window.removeEventListener('pointermove', drag.onMove);
        window.removeEventListener('pointerup', drag.onUp);
        window.removeEventListener('pointercancel', drag.onUp);
      }
    },
    []
  );

  // 悬浮提示跟随视口变化会错位，滚动/缩放时直接收起。
  useEffect(() => {
    if (!hoverInfo) return undefined;
    const close = () => setHoverInfo(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [hoverInfo]);

  useEffect(() => {
    if (!selectedRunId) return;
    const exists = visibleGroups.some((group) => group.runs.some((run) => run.id === selectedRunId));
    if (!exists) setSelectedRunId(null);
  }, [selectedRunId, visibleGroups]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const startResize = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const host = drawerRef.current?.parentElement;
    const hostHeight = host
      ? host.getBoundingClientRect().height
      : Math.max(320, window.innerHeight - 58);
    const startHeight = fullscreenRef.current ? hostHeight : heightRef.current;
    const state = {
      startY: event.clientY,
      startHeight,
      hostHeight,
      lastHeight: startHeight,
      isFullscreen: fullscreenRef.current,
    };

    const onMove = (moveEvent) => {
      const delta = state.startY - moveEvent.clientY;
      const raw = state.startHeight + delta;
      const threshold = state.hostHeight * 0.88;
      if (raw >= threshold) {
        if (!state.isFullscreen) {
          state.isFullscreen = true;
          onToggleFullscreen?.(true);
        }
        return;
      }
      if (state.isFullscreen) {
        state.isFullscreen = false;
        onToggleFullscreen?.(false);
      }
      const next = clamp(raw, MIN_HEIGHT, state.hostHeight);
      state.lastHeight = next;
      onHeightChange?.(next);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dragRef.current = null;
      setDragging(false);
      if (!state.isFullscreen && Number.isFinite(state.lastHeight)) {
        onHeightCommit?.(Math.round(state.lastHeight));
      }
    };

    dragRef.current = { onMove, onUp };
    setDragging(true);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const restoreDefault = () => {
    onToggleFullscreen?.(false);
    onHeightChange?.(defaultHeight);
    onHeightCommit?.(defaultHeight);
  };

  const handleResizeDoubleClick = (event) => {
    event.preventDefault();
    if (fullscreenRef.current) restoreDefault();
    else onToggleFullscreen?.(true);
  };

  const toggleGroup = (nodeId) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const selectRunAfterDelay = (runId) => {
    window.clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => {
      setSelectedRunId(runId);
      setHoverInfo(null);
    }, CLICK_DELAY);
  };

  const cancelPendingClick = () => {
    window.clearTimeout(clickTimerRef.current);
  };

  const scheduleHoverHide = () => {
    window.clearTimeout(hoverHideTimerRef.current);
    hoverHideTimerRef.current = window.setTimeout(() => setHoverInfo(null), 90);
  };

  const cancelHoverHide = () => {
    window.clearTimeout(hoverHideTimerRef.current);
  };

  const showChatTip = (event, convId) => {
    if (event.detail > 1) {
      cancelPendingClick();
      return;
    }
    const target = event.currentTarget;
    cancelPendingClick();
    clickTimerRef.current = window.setTimeout(() => {
      if (!target.isConnected) return;
      if (!target.matches(':hover')) return;
      show(convId, target);
    }, CLICK_DELAY);
  };

  const openConv = (nodeId, convId) => {
    cancelPendingClick();
    scheduleHide(0);
    setHoverInfo(null);
    onOpenConv?.(nodeId, convId);
  };

  const selectRun = (runId) => {
    setSelectedRunId(runId);
    setHoverInfo(null);
  };

  const selectedInfo = useMemo(() => {
    if (!selectedRunId) return null;
    for (const group of visibleGroups) {
      for (const row of group.rows) {
        for (const run of row.visibleRuns) {
          if (run.id === selectedRunId) {
            return { run, row, node: group.node };
          }
        }
      }
    }
    return null;
  }, [selectedRunId, visibleGroups]);

  const detailPrompt = selectedInfo ? runPromptOf(selectedInfo.run, selectedInfo.row.conv) : '';
  const detailResult = selectedInfo ? runResultOf(selectedInfo.run, selectedInfo.row.conv) : '';

  const copySelected = async () => {
    if (!selectedInfo) return;
    const prompt =
      runPromptOf(selectedInfo.run, selectedInfo.row.conv) ||
      t('roadmap.detail.noPromptRecord');
    const result =
      runResultOf(selectedInfo.run, selectedInfo.row.conv) || t('roadmap.detail.noResultRecord');
    const text = [
      `【${selectedInfo.node.title} / ${selectedInfo.row.conv.title}】`,
      `${formatDateTime(runStartMs(selectedInfo.run))} → ${formatDateTime(
        runEndMs(selectedInfo.run, Date.now())
      )}`,
      '',
      prompt,
      '',
      result,
    ].join('\n');
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const hoverPayload = hoverInfo;
  let hoverStyle = null;
  let hoverTrigger = '';
  let hoverTime = '';
  let hoverPreview = '';
  if (hoverPayload) {
    const { rect, run, row } = hoverPayload;
    const width = Math.min(316, window.innerWidth - 24);
    const left = clamp(rect.left + rect.width / 2 - width / 2, 12, window.innerWidth - width - 12);
    const estimated = 150;
    const top =
      rect.top - estimated - 10 < 8 ? Math.min(rect.bottom + 10, window.innerHeight - 40) : rect.top - estimated - 10;
    hoverStyle = { left, top, width };
    const start = runStartMs(run);
    const end = runEndMs(run, nowTick);
    const endLabel = isRunLive(run) ? t('roadmap.detail.running') : formatClock(end, domain.spanMs);
    hoverTime = isEn
      ? `${formatClock(start, domain.spanMs)} → ${endLabel} (${formatDuration(end - start)})`
      : `${formatClock(start, domain.spanMs)} → ${endLabel}（${formatDuration(end - start)}）`;
    hoverTrigger = triggerLabel(run, false, lang);
    hoverPreview =
      snippet(runPromptOf(run, row.conv), 150) ||
      snippet(runResultOf(run, row.conv), 150) ||
      (isEn ? 'No prompt was recorded for this operation' : '这次操作没有记录提示词');
  }

  const selectedCli = selectedInfo ? cliMeta(selectedInfo.row.conv?.cliType, lang) : null;
  const selectedStatus = selectedInfo ? runStatusMeta(selectedInfo.run, lang) : null;
  const selectedColor = selectedInfo ? groupColor(selectedInfo.node) : '#8b9bb4';
  const selectedStart = selectedInfo ? runStartMs(selectedInfo.run) : NaN;
  const selectedEnd = selectedInfo ? runEndMs(selectedInfo.run, nowTick) : NaN;

  return (
    <section
      ref={drawerRef}
      className={`roadmap-drawer ${fullscreen ? 'is-fullscreen' : ''} ${
        dragging ? 'is-dragging' : ''
      } ${panning ? 'is-panning' : ''}`}
      style={
        fullscreen
          ? undefined
          : { height: `${Math.max(MIN_HEIGHT, height)}px`, flex: '0 0 auto' }
      }
      aria-label={isEn ? t('roadmap.title') : '执行历史时间轴 Roadmap'}
    >
      <div
        className="roadmap-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t('roadmap.dragTip')}
        title={t('roadmap.dragShortTip')}
        onPointerDown={startResize}
        onDoubleClick={handleResizeDoubleClick}
      >
        <span className="roadmap-grab" />
      </div>

      <header className="roadmap-head">
        <div className="roadmap-head-left">
          <span className="roadmap-kicker">ROADMAP</span>
          <strong className="roadmap-title">
            {isEn ? 'Execution History Timeline' : '执行历史时间轴'}
          </strong>
          <div className="roadmap-stats">
            <span>
              {isEn
                ? t('roadmap.groupCount', { count: visibleGroups.length })
                : `${visibleGroups.length} 任务组`}
            </span>
            <span>
              {isEn
                ? t('roadmap.opCount', { count: visibleRunCount })
                : `${visibleRunCount} 次操作`}
            </span>
            <span className={activeRunCount > 0 ? 'is-live' : ''}>
              {activeRunCount > 0 && <i className="roadmap-live-dot" />}
              {isEn
                ? t('roadmap.runningCount', { count: activeRunCount })
                : `${activeRunCount} 运行中`}
            </span>
          </div>
        </div>

        <div className="roadmap-tools">
          <div
            className="roadmap-seg"
            role="group"
            aria-label={isEn ? 'Operation filter' : '操作筛选'}
          >
            <button
              type="button"
              className={filter === 'all' ? 'is-active' : ''}
              onClick={() => setFilter('all')}
            >
              {t('roadmap.filterAll')}
            </button>
            <button
              type="button"
              className={filter === 'live' ? 'is-active' : ''}
              onClick={() => setFilter('live')}
              title={t('roadmap.filterRunningTip')}
            >
              {isEn ? t('roadmap.filterRunning') : '仅运行中'}
            </button>
          </div>

          {groups.length > 1 && (
            <select
              className="roadmap-group-select"
              value={groupFilter}
              title={t('roadmap.groupFilter')}
              aria-label={t('roadmap.groupFilter')}
              onChange={(event) => setGroupFilter(event.target.value)}
            >
              <option value="all">{t('roadmap.allGroups')}</option>
              {groups.map((group) => (
                <option key={group.node.id} value={group.node.id}>
                  {group.node.title}
                </option>
              ))}
            </select>
          )}

          <div className="roadmap-zoom" role="group" aria-label={t('roadmap.zoom')}>
            <button type="button" title={t('roadmap.zoomOut')} onClick={() => zoomBy(1 / 1.5)}>
              −
            </button>
            <button
              type="button"
              className="is-wide"
              title={t('roadmap.fitAllTip')}
              onClick={() => {
                applyFit();
                setFitNonce((value) => value + 1);
              }}
            >
              {t('roadmap.fitAll')}
            </button>
            <button type="button" title={t('roadmap.zoomIn')} onClick={() => zoomBy(1.5)}>
              +
            </button>
            <button type="button" title={t('roadmap.jumpNowTip')} onClick={jumpToNow}>
              {isEn ? t('roadmap.jumpNow') : '跳到现在'}
            </button>
          </div>

          <span className="roadmap-head-hint">
            {isEn ? t('roadmap.hint') : '单击看操作 · 双击进对话 · 滚轮上下左右'}
          </span>

          <div className="roadmap-window">
            <button
              type="button"
              className={fullscreen ? 'is-active' : ''}
              title={fullscreen ? t('roadmap.restoreDefault') : t('roadmap.fullscreenTip')}
              onClick={() => {
                if (fullscreen) restoreDefault();
                else onToggleFullscreen?.(true);
              }}
            >
              {fullscreen
                ? isEn
                  ? t('roadmap.exitFullscreen')
                  : '⤡ 还原 1/3'
                : isEn
                  ? t('roadmap.fullscreen')
                  : '⤢ 全屏'}
            </button>
            <button type="button" title={t('roadmap.hideTip')} onClick={onClose}>
              ▾ {t('roadmap.hide')}
            </button>
          </div>
        </div>
      </header>

      <div className="roadmap-main">
        <div className="roadmap-viewport" ref={viewportRef}>
          <div className="roadmap-canvas" style={{ width: `${contentWidth}px` }}>
            <div className="roadmap-axis" style={{ height: AXIS_H }}>
              <div className="roadmap-corner">
                <span>{t('roadmap.headerGroup')}</span>
                <span className="roadmap-corner-meta">{formatClock(domain.startMs, domain.spanMs)}</span>
              </div>
              <div className="roadmap-ruler" style={{ width: `${timelineWidth}px` }}>
                {ticks.map((tick) => (
                  <div
                    key={tick}
                    className="roadmap-tick"
                    style={{ left: `${(tick - domain.startMs) * pxPerMs}px` }}
                  >
                    <span>{formatClock(tick, domain.spanMs)}</span>
                  </div>
                ))}
                {nowVisible && (
                  <div className="roadmap-now-flag" style={{ left: `${nowX}px` }}>
                    <i />
                    <span>NOW</span>
                  </div>
                )}
              </div>
            </div>

            <div
              className="roadmap-body"
              style={{ minHeight: `${Math.max(150, viewportHeight - AXIS_H)}px` }}
            >
              <div
                className="roadmap-grid"
                style={{
                  left: `${LEFT_COL}px`,
                  width: `${timelineWidth}px`,
                  backgroundImage:
                    'linear-gradient(to right, rgba(122, 145, 178, 0.11) 1px, transparent 1px)',
                  backgroundSize: `${Math.max(1, stepMs * pxPerMs)}px 100%`,
                  backgroundPosition: `${
                    ((ticks[0] ?? domain.startMs) - domain.startMs) * pxPerMs
                  }px 0`,
                }}
              />
              {nowVisible && (
                <div className="roadmap-now" style={{ left: `${LEFT_COL + nowX}px` }} aria-hidden="true" />
              )}

              {visibleGroups.length === 0 && (
                <div className="roadmap-empty-state">
                  <strong>
                    {filter === 'live' ? t('roadmap.empty.noRunning') : t('roadmap.empty.none')}
                  </strong>
                  <span>
                    {filter === 'live'
                      ? t('roadmap.empty.filteredHint')
                      : t('roadmap.empty.startHint')}
                  </span>
                </div>
              )}

              {visibleGroups.map((group) => {
                const color = groupColor(group.node);
                const isCollapsed = collapsed.has(group.node.id);
                const percent = clamp(Number(group.node.taskCard?.percent) || 0, 0, 100);
                let summaryLeft = null;
                let summaryWidth = 0;
                if (group.runs.length > 0) {
                  let first = Infinity;
                  let last = -Infinity;
                  for (const run of group.runs) {
                    const start = runStartMs(run);
                    const end = runEndMs(run, nowTick);
                    if (!Number.isFinite(start)) continue;
                    first = Math.min(first, start);
                    last = Math.max(last, Number.isFinite(end) ? end : start);
                  }
                  if (Number.isFinite(first)) {
                    summaryLeft = (first - domain.startMs) * pxPerMs;
                    summaryWidth = Math.max(6, (last - first) * pxPerMs);
                  }
                }
                return (
                  <div key={group.node.id} className="roadmap-group" style={{ '--group-color': color }}>
                    <div className="roadmap-group-row">
                      <div className="roadmap-group-cell">
                        <span className="roadmap-accent" />
                        <button
                          type="button"
                          className="roadmap-chevron"
                          title={isCollapsed ? t('roadmap.expandGroup') : t('roadmap.collapseGroup')}
                          onClick={() => toggleGroup(group.node.id)}
                        >
                          {isCollapsed ? '▸' : '▾'}
                        </button>
                        <span className="roadmap-group-dot" />
                        <button
                          type="button"
                          className="roadmap-group-title"
                          title={t('roadmap.locateGroup', { title: group.node.title })}
                          onClick={() => onSelectNode?.(group.node.id)}
                        >
                          {group.node.title}
                        </button>
                        <span className="roadmap-progress">{Math.round(percent)}%</span>
                        <span className="roadmap-group-runs" title={t('roadmap.runCount', { count: group.runs.length })}>
                          {group.runs.length}
                        </span>
                      </div>
                      <div
                        className="roadmap-group-band"
                        style={{ width: `${timelineWidth}px` }}
                        onDoubleClick={() => toggleGroup(group.node.id)}
                      >
                        {summaryLeft !== null && (
                          <span
                            className="roadmap-group-summary"
                            style={{ left: `${summaryLeft}px`, width: `${summaryWidth}px` }}
                          />
                        )}
                      </div>
                    </div>

                    {!isCollapsed &&
                      group.rows.map((row) => {
                        const conv = row.conv;
                        const meta = statusMeta(conv.status, lang);
                        const cli = cliMeta(conv.cliType, lang);
                        const visibleRuns = [...row.visibleRuns].sort(
                          (a, b) => runStartMs(a) - runStartMs(b)
                        );
                        return (
                          <div key={conv.id} className="roadmap-conv-row">
                            <div
                              className="roadmap-conv-cell"
                              style={{ paddingLeft: `${16 + (row.depth || 0) * 14}px` }}
                              title={t('roadmap.convRowTip', { title: conv.title })}
                              onClick={(event) => showChatTip(event, conv.id)}
                              onDoubleClick={(event) => {
                                event.stopPropagation();
                                openConv(group.node.id, conv.id);
                              }}
                              onMouseLeave={() => {
                                cancelPendingClick();
                                scheduleHide(200);
                              }}
                            >
                              <span className="roadmap-rail" />
                              {row.depth > 0 && <span className="roadmap-indent">↳</span>}
                              <span className={`status-dot tone-${meta.tone}`} title={meta.label} />
                              <span className="roadmap-conv-title" title={conv.title}>
                                {conv.title}
                              </span>
                              <span className={`conv-cli-badge cli-${cli.id}`} title={cli.label}>
                                {cli.short}
                              </span>
                              <span className="roadmap-run-count" title={t('roadmap.runCount', { count: row.runs.length })}>
                                ×{row.runs.length}
                              </span>
                            </div>

                            <div
                              className="roadmap-lane"
                              style={{ width: `${timelineWidth}px`, height: CONV_ROW_H }}
                              onPointerDown={startPan}
                              onClick={(event) => {
                                if (Date.now() < suppressClickUntilRef.current) return;
                                showChatTip(event, conv.id);
                              }}
                              onDoubleClick={(event) => {
                                if (Date.now() < suppressClickUntilRef.current) return;
                                event.stopPropagation();
                                openConv(group.node.id, conv.id);
                              }}
                              onMouseLeave={() => {
                                cancelPendingClick();
                                scheduleHide(200);
                              }}
                            >
                              {row.runs.length === 0 && (
                                <span className="roadmap-lane-empty">
                                  {isEn ? 'No operations yet' : '暂无操作记录'}
                                </span>
                              )}
                              {visibleRuns.map((run, index) => {
                                const start = runStartMs(run);
                                const end = runEndMs(run, nowTick);
                                const safeStart = Number.isFinite(start) ? start : domain.startMs;
                                const safeEnd = Number.isFinite(end) ? Math.max(safeStart, end) : safeStart;
                                const left = (safeStart - domain.startMs) * pxPerMs;
                                const width = Math.max(20, (safeEnd - safeStart) * pxPerMs);
                                const live = isRunLive(run);
                                const a2a = runTrigger(run) === 'a2a';
                                const exited = String(run.status || '').toLowerCase() === 'exited';
                                const label = snippet(
                                  runPromptOf(run, conv) || runResultOf(run, conv) || conv.title,
                                  34
                                );
                                return (
                                  <div
                                    key={runKey(run, conv, index)}
                                    className={`gantt-bar ${live ? 'is-running' : ''} ${
                                      exited ? 'is-exited' : ''
                                    } ${run.id === selectedRunId ? 'is-selected' : ''}`}
                                    style={{ left: `${left}px`, width: `${width}px` }}
                                    title=""
                                    onPointerDown={(event) => event.stopPropagation()}
                                    onPointerEnter={(event) =>
                                      setHoverInfo({
                                        run,
                                        row,
                                        node: group.node,
                                        rect: event.currentTarget.getBoundingClientRect(),
                                      })
                                    }
                                    onPointerLeave={scheduleHoverHide}
                                    onClick={(event) => {
                                      if (event.detail > 1) return;
                                      event.stopPropagation();
                                      selectRunAfterDelay(run.id);
                                    }}
                                    onDoubleClick={(event) => {
                                      event.stopPropagation();
                                      openConv(group.node.id, conv.id);
                                    }}
                                  >
                                    {exited && <span className="gantt-exit-stripe" />}
                                    {a2a && (
                                      <span className="gantt-bar-a2a" title={t('roadmap.detail.a2aSource')}>
                                        ⏣
                                      </span>
                                    )}
                                    {width >= 54 && (
                                      <span className="gantt-bar-label">{label}</span>
                                    )}
                                    {width >= 54 && (
                                      <span className="gantt-bar-duration">
                                        {formatDuration(safeEnd - safeStart)}
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {selectedInfo && (
          <aside
            className={`roadmap-detail ${!fullscreen && height < 420 ? 'is-compact' : ''}`}
            onPointerDown={(event) => event.stopPropagation()}
            aria-label={t('roadmap.detail.title')}
          >
            <header className="roadmap-detail-head" style={{ '--group-color': selectedColor }}>
              <span className="roadmap-detail-group">
                <i />
                <span>{selectedInfo.node.title}</span>
              </span>
              <button
                type="button"
                className="roadmap-detail-close"
                title={t('roadmap.detail.close')}
                onClick={() => setSelectedRunId(null)}
              >
                ✕
              </button>
              <div className="roadmap-detail-title">
                <strong title={selectedInfo.row.conv.title}>{selectedInfo.row.conv.title}</strong>
                <span className={`conv-cli-badge cli-${selectedCli?.id || 'claude'}`}>
                  {selectedCli?.short || 'CC'}
                </span>
                <span className={`roadmap-run-pill tone-${selectedStatus?.tone || 'done'}`}>
                  {selectedStatus?.label || t('roadmap.detail.done')}
                </span>
              </div>
              <div className="roadmap-detail-meta">
                <span>{formatDateTime(selectedStart)}</span>
                <span className="arrow">→</span>
                <span>
                  {isRunLive(selectedInfo.run) ? t('roadmap.detail.running') : formatDateTime(selectedEnd)}
                </span>
                <span className="dot">·</span>
                <span className="duration">{formatDuration(selectedEnd - selectedStart)}</span>
                <span className="dot">·</span>
                <span className="trigger">{triggerLabel(selectedInfo.run, false, lang)}</span>
              </div>
            </header>

            <div className="roadmap-detail-body">
              <section className="roadmap-detail-section">
                <h4>{isEn ? 'Prompt / Action' : '本次操作 / 提示词'}</h4>
                <pre className="roadmap-detail-pre">
                  {detailPrompt || t('roadmap.detail.noPrompt')}
                </pre>
              </section>

              <section className="roadmap-detail-section">
                <h4>{isEn ? 'Result / Summary' : '操作结果 / 摘要'}</h4>
                <pre className="roadmap-detail-pre">{detailResult || t('roadmap.detail.empty')}</pre>
              </section>
            </div>

            <footer className="roadmap-detail-foot">
              <button
                type="button"
                className="btn primary"
                onClick={() => openConv(selectedInfo.node.id, selectedInfo.row.conv.id)}
              >
                {isEn ? t('roadmap.detail.openChat') : '进入该对话 ↵'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onSelectNode?.(selectedInfo.node.id)}
              >
                {t('roadmap.detail.locateGroup')}
              </button>
              <button type="button" className="btn" onClick={copySelected}>
                {copied ? t('roadmap.detail.copied') : t('roadmap.detail.copy')}
              </button>
            </footer>
          </aside>
        )}
      </div>

      <FirstMessageBubble tip={tip} onKeepOpen={keepOpen} onScheduleHide={scheduleHide} />

      {hoverPayload &&
        hoverStyle &&
        createPortal(
          <div
            className="roadmap-hover"
            style={hoverStyle}
            role="tooltip"
            onMouseEnter={cancelHoverHide}
            onMouseLeave={scheduleHoverHide}
          >
            <div className="roadmap-hover-head">
              <i style={{ background: groupColor(hoverPayload.node) }} />
              <strong>{hoverPayload.row.conv.title}</strong>
              <span className={`conv-cli-badge cli-${cliMeta(hoverPayload.row.conv.cliType, lang).id}`}>
                {cliMeta(hoverPayload.row.conv.cliType, lang).short}
              </span>
            </div>
            <div className="roadmap-hover-time">{hoverTime}</div>
            <div className="roadmap-hover-trigger">⏱ {hoverTrigger}</div>
            <div className="roadmap-hover-preview">{hoverPreview}</div>
            <div className="roadmap-hover-hint">
              {isEn ? 'Click for details · Double-click to open' : '单击查看操作详情 · 双击进入对话'}
            </div>
          </div>,
          document.body
        )}
    </section>
  );
}
