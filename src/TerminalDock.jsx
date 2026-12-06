import React, { useCallback, useEffect, useRef, useState } from 'react';
import TerminalView from './TerminalView.jsx';
import ContextExtractButton from './ContextExtractButton.jsx';
import MultiConvWorkspace from './MultiConvWorkspace.jsx';
import { resolveLinkFlowState } from './ContextLinkEdge.jsx';
import { cliMeta } from './api.js';
import { useI18n } from './i18n.js';
import { activityOf, formatActivity, isLive, statusMeta } from './status.js';

const RECT_KEY = 'devatlas.dock.rect';
const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';
const MIN_W = 520;
const MIN_H = 300;
const MARGIN = 8;
// 切到复杂画布时的舒适尺寸阈值。
const MULTI_COMFORT_W = 1020;
const MULTI_COMFORT_H = 640;

function clampRect(rect) {
  const maxW = Math.max(MIN_W, window.innerWidth - MARGIN * 2);
  const maxH = Math.max(MIN_H, window.innerHeight - MARGIN * 2);
  const w = Math.min(Math.max(rect.w, MIN_W), maxW);
  const h = Math.min(Math.max(rect.h, MIN_H), maxH);
  const x = Math.min(Math.max(rect.x, MARGIN), Math.max(MARGIN, window.innerWidth - w - MARGIN));
  const y = Math.min(Math.max(rect.y, MARGIN), Math.max(MARGIN, window.innerHeight - h - MARGIN));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

function defaultRect() {
  const w = Math.min(880, window.innerWidth - 48);
  const h = Math.min(540, window.innerHeight - 132);
  return clampRect({
    x: Math.round((window.innerWidth - w) / 2),
    y: 76,
    w,
    h,
  });
}

function loadRect() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(RECT_KEY) || 'null');
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.w)) return clampRect(saved);
  } catch {}
  return defaultRect();
}

export default function TerminalDock({
  state,
  conv,
  node,
  clis,
  selectedCli,
  onSelectCli,
  onClose,
  onSwitchConv,
  onStart,
  onStop,
  onRestart,
  onReset,
  onOpenFolder,
  onNotify,
  onStartConv,
  onStopConv,
  onRestartConv,
  onCreateConv,
  onSetConvMode,
  handoffLocks,
  flowState,
  busy,
  epoch,
}) {
  const { t, lang, isEn } = useI18n();
  const [rect, setRect] = useState(loadRect);
  const [interacting, setInteracting] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const rectRef = useRef(rect);
  const dragRef = useRef(null);
  const restoreRef = useRef(null);
  const terminalRef = useRef(null);

  rectRef.current = rect;

  const persist = useCallback((value) => {
    try {
      window.localStorage.setItem(RECT_KEY, JSON.stringify(value));
    } catch {}
  }, []);

  const endInteraction = useCallback(() => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setInteracting(false);
    persist(rectRef.current);
  }, [persist]);

  // 单对话 / 复杂画布 平滑切换：每个顶层对话独立记录自己的 windowMode。
  const switchMode = useCallback(
    (next) => {
      if (next !== 'single' && next !== 'multi') return;
      if (!conv?.id) return;
      const current = conv.windowMode === 'multi' ? 'multi' : 'single';
      if (current !== next) onSetConvMode?.(conv.id, next);
      if (next === 'multi' && !maximized) {
        const box = rectRef.current;
        if (box.w < MULTI_COMFORT_W || box.h < MULTI_COMFORT_H) {
          const w = Math.min(1260, window.innerWidth - 36);
          const h = Math.min(760, window.innerHeight - 80);
          const nextRect = clampRect({
            x: Math.round((window.innerWidth - w) / 2),
            y: Math.max(MARGIN, Math.round((window.innerHeight - h) / 2)),
            w,
            h,
          });
          setRect(nextRect);
          persist(nextRect);
        }
      }
    },
    [conv, maximized, onSetConvMode, persist]
  );

  useEffect(() => {
    const move = (event) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      const base = drag.rect;
      let next;
      if (drag.mode === 'move') {
        next = { ...base, x: base.x + dx, y: base.y + dy };
      } else {
        const dir = drag.dir;
        const west = dir.includes('w');
        const east = dir.includes('e');
        const north = dir.includes('n');
        const south = dir.includes('s');
        next = {
          x: west ? base.x + dx : base.x,
          y: north ? base.y + dy : base.y,
          w: east ? base.w + dx : west ? base.w - dx : base.w,
          h: south ? base.h + dy : north ? base.h - dy : base.h,
        };
      }
      setRect(clampRect(next));
    };
    const up = () => endInteraction();
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [endInteraction]);

  useEffect(() => {
    const onResize = () => {
      if (maximized) {
        setRect(clampRect({ x: MARGIN, y: MARGIN, w: window.innerWidth - MARGIN * 2, h: window.innerHeight - MARGIN * 2 }));
      } else {
        setRect((current) => clampRect(current));
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [maximized]);

  if (!conv || !node) return null;

  const startDrag = (event) => {
    if (event.button !== 0 || maximized) return;
    if (event.target.closest('button, select, a, input, textarea')) return;
    event.preventDefault();
    dragRef.current = {
      mode: 'move',
      startX: event.clientX,
      startY: event.clientY,
      rect: rectRef.current,
    };
    setInteracting(true);
  };

  const startResize = (dir) => (event) => {
    if (event.button !== 0 || maximized) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = {
      mode: 'resize',
      dir,
      startX: event.clientX,
      startY: event.clientY,
      rect: rectRef.current,
    };
    setInteracting(true);
  };

  const toggleMaximize = () => {
    if (maximized) {
      setRect(clampRect(restoreRef.current || defaultRect()));
      setMaximized(false);
      persist(restoreRef.current || defaultRect());
      return;
    }
    restoreRef.current = rectRef.current;
    setRect(clampRect({ x: MARGIN, y: MARGIN, w: window.innerWidth - MARGIN * 2, h: window.innerHeight - MARGIN * 2 }));
    setMaximized(true);
  };

  const meta = statusMeta(conv.status, lang);
  const cli = cliMeta(conv.cliType);
  const isShell = conv.cliType === 'shell';
  const live = isLive(conv.status);
  const cwd = node.cwd?.trim() || state.project?.root || '.';
  const isMulti = conv.windowMode === 'multi';
  // 每个顶层对话拥有自己的画布空间：用当前对话 id 作为 workspaceId。
  const workspaceId = conv.id;

  const convById = new Map();
  const childrenByParent = new Map();
  for (const item of state.nodes || []) {
    for (const c of item.conversations || []) {
      convById.set(c.id, { conv: c, node: item });
      if (c.parentConvId) {
        const list = childrenByParent.get(c.parentConvId) || [];
        list.push(c);
        childrenByParent.set(c.parentConvId, list);
      }
    }
  }

  // 顶栏下拉只列顶层对话；复杂对话（多画布 / 含子 CC）带 ◈ 标记。
  const conversationOptions = [];
  for (const entry of convById.values()) {
    const c = entry.conv;
    if (c.parentConvId) continue;
    const childCount = (childrenByParent.get(c.id) || []).length;
    conversationOptions.push({
      node: entry.node,
      conv: c,
      complex: c.windowMode === 'multi' || childCount > 0,
      memberCount: 1 + childCount,
    });
  }

  const handoffLock = handoffLocks?.[conv.id] || null;
  const handoffLocked = Boolean(handoffLock?.locked);

  // 复杂画布内的对话数：本 workspace 的画布登记 + 直属子 CC + 本 workspace 的连线端点。
  const workspaceBoxes = state.multiCanvas?.workspaces?.[workspaceId]?.nodes || {};
  const workspaceConvIds = new Set([workspaceId]);
  for (const c of childrenByParent.get(workspaceId) || []) workspaceConvIds.add(c.id);
  for (const id of Object.keys(workspaceBoxes)) {
    if (convById.has(id)) workspaceConvIds.add(id);
  }
  const workspaceLinks = (state.convLinks || []).filter((link) => {
    if (link.workspaceId === workspaceId) return true;
    return (
      (link.workspaceId == null || link.workspaceId === undefined) &&
      workspaceConvIds.has(link.sourceConvId) &&
      workspaceConvIds.has(link.targetConvId)
    );
  });
  for (const link of workspaceLinks) {
    if (convById.has(link.sourceConvId)) workspaceConvIds.add(link.sourceConvId);
    if (convById.has(link.targetConvId)) workspaceConvIds.add(link.targetConvId);
  }
  const canvasConvCount = workspaceConvIds.size;
  const linkTotal = workspaceLinks.length;
  const lockTotal = Object.keys(handoffLocks || {}).filter((id) => workspaceConvIds.has(id)).length;
  // 已激活（armed / queued / transmitting）的集成电路流控连线数。
  const flowActiveCount = workspaceLinks.filter((link) => {
    if (link.kind !== 'flow') return false;
    const flowLinkState = resolveLinkFlowState(link, flowState);
    return flowLinkState === 'armed' || flowLinkState === 'queued' || flowLinkState === 'transmitting';
  }).length;

  // 单对话按钮与复杂画布共用按 convId 操作的回调。
  const handleStart = () => (onStartConv ? onStartConv(conv.id) : onStart?.());
  const handleStop = () => (onStopConv ? onStopConv(conv.id) : onStop?.());
  const handleRestart = () => (onRestartConv ? onRestartConv(conv.id) : onRestart?.());

  return (
    <section
      className={`terminal-dock ${interacting ? 'is-interacting' : ''} ${maximized ? 'is-maximized' : ''} ${isMulti ? 'is-multi' : 'is-single'}`}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
    >
      <header
        className="dock-head"
        onPointerDown={startDrag}
        onDoubleClick={(event) => {
          if (event.target.closest('button, select, a, input, textarea')) return;
          toggleMaximize();
        }}
        title={t('dock.dragTitle')}
      >
        <div className="dock-traffic">
          <button className="traffic-dot close" onClick={onClose} title={t('dock.minimizeKeep')} />
          <span className="traffic-dot min" />
          <span
            className="traffic-dot max"
            onClick={toggleMaximize}
            title={maximized ? t('dock.restore') : t('dock.maximize')}
          />
        </div>

        <div className="dock-mode-switch" role="tablist" aria-label={t('dock.windowMode')}>
          <button
            type="button"
            role="tab"
            aria-selected={!isMulti}
            className={`mode-seg ${!isMulti ? 'is-active' : ''}`}
            title={t('dock.singleTip', { cli: cli.label })}
            onClick={() => switchMode('single')}
          >
            {t('dock.single')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isMulti}
            className={`mode-seg ${isMulti ? 'is-active' : ''}`}
            title={t('dock.multiTip')}
            onClick={() => switchMode('multi')}
          >
            <span className="mode-seg-glyph" aria-hidden="true">◈</span>
            {t('multiconv.title')}
            {canvasConvCount > 0 && <span className="mode-seg-badge">{canvasConvCount}</span>}
          </button>
        </div>

        <div className="dock-title">
          {isMulti ? (
            <>
              <span className="dock-kicker">MULTI CANVAS</span>
              <strong>{t('multiconv.title')}</strong>
              <span className="dock-activity">
                {isEn ? `${canvasConvCount} CC terminals` : `${canvasConvCount} 个 CC 终端`}
              </span>
            </>
          ) : (
            <>
              <span className="dock-kicker">{cli.kicker}</span>
              <span className="dock-node">{node.title}</span>
              <span className="dock-slash">/</span>
              <strong>{conv.title}</strong>
              <span className="dock-activity" title={t('dock.lastActive')}>
                {formatActivity(activityOf(conv))}
              </span>
              <span className={`status-pill tone-${meta.tone}`}>
                <i />
                {meta.label}
              </span>
            </>
          )}
        </div>

        {!isMulti && (
          <div className="dock-switch">
            <select
              value={conv.id}
              onChange={(event) => {
                const next = conversationOptions.find((item) => item.conv.id === event.target.value);
                if (next) onSwitchConv(next.node.id, next.conv.id);
              }}
            >
              {conversationOptions.map((item) => (
                <option key={item.conv.id} value={item.conv.id}>
                  {item.complex
                    ? `◈ ${item.memberCount > 1 ? item.memberCount : isEn ? 'Multi' : '多对话'} · `
                    : ''}
                  {item.node.title} / {item.conv.title} · {formatActivity(activityOf(item.conv))} ·{' '}
                  {statusMeta(item.conv.status, lang).short}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="dock-actions">
          {!isMulti && (
            <ContextExtractButton convId={conv.id} convTitle={conv.title} onNotify={onNotify} />
          )}
          {!isMulti && !isShell && (
            <button
              type="button"
              className="icon-btn"
              title={t('dock.insertImage')}
              aria-label={isEn ? 'Insert image' : '插入图片'}
              disabled={!live || handoffLocked || busy}
              onClick={() => terminalRef.current?.openImagePicker?.()}
            >
              <svg viewBox="0 0 14 14" width="14" height="14" fill="none" aria-hidden="true">
                <rect
                  x="1.4"
                  y="2.1"
                  width="11.2"
                  height="9.8"
                  rx="1.8"
                  stroke="currentColor"
                  strokeWidth="1.1"
                />
                <circle cx="4.75" cy="5.35" r="1" stroke="currentColor" strokeWidth="0.95" />
                <path
                  d="M2.1 10.05 5.05 7.3a1 1 0 0 1 1.33.02l1.84 1.7 1.12-.98a1 1 0 0 1 1.3.01l1.32 1.16"
                  stroke="currentColor"
                  strokeWidth="1.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          {!isMulti && live ? (
            <>
              <button className="btn tiny" onClick={handleRestart} disabled={busy}>
                {isEn ? 'Restart' : '重启'}
              </button>
              <button className="btn tiny danger" onClick={handleStop} disabled={busy || conv.status === 'stopping'}>
                {t('dock.stop')}
              </button>
            </>
          ) : (
            !isMulti && (
              <button className="btn tiny primary" onClick={handleStart} disabled={busy || conv.status === 'starting'}>
                {conv.status === 'exited'
                  ? isEn
                    ? 'Restart'
                    : '重新启动'
                  : conv.status === 'stopped'
                    ? isEn
                      ? 'Resume'
                      : '再次启动'
                    : t('dock.start')}
              </button>
            )
          )}
          {!isMulti && (
            <>
              <button
                className="icon-btn"
                title={isShell ? t('dock.resetLog') : t('dock.newSessionTip', { cli: cli.label })}
                onClick={onReset}
                disabled={busy}
              >
                ⟳
              </button>
              <button
                className="icon-btn"
                title={IS_MAC ? t('dock.openFolderFinder') : t('dock.openFolderExplorer')}
                onClick={onOpenFolder}
              >
                ⌂
              </button>
            </>
          )}
          <button
            className="icon-btn"
            title={maximized ? t('dock.restoreSize') : isEn ? 'Fill window' : '铺满窗口'}
            onClick={toggleMaximize}
          >
            {maximized ? '⤡' : '⤢'}
          </button>
          <button className="icon-btn" title={t('dock.minimize')} onClick={onClose}>
            ✕
          </button>
        </div>
      </header>

      <div className={`dock-body ${isMulti ? 'is-multi' : ''}`}>
        {isMulti ? (
          <MultiConvWorkspace
            key={workspaceId}
            state={state}
            workspaceId={workspaceId}
            activeNode={node}
            activeConv={conv}
            clis={clis}
            selectedCli={selectedCli}
            onSelectCli={onSelectCli}
            handoffLocks={handoffLocks}
            flowState={flowState}
            epoch={epoch}
            onNotify={onNotify}
            onStartConv={onStartConv}
            onStopConv={onStopConv}
            onRestartConv={onRestartConv}
            onCreateConv={onCreateConv}
          />
        ) : (
          <>
            <TerminalView
              ref={terminalRef}
              key={`${conv.id}:${epoch || 0}`}
              convId={conv.id}
              cliType={conv.cliType}
              live={live}
              disabled={handoffLocked}
              onNotify={onNotify}
            />

            {!live && (
              <div className={`dock-overlay ${conv.status === 'starting' ? 'is-busy' : ''}`}>
                <div className="dock-overlay-card">
                  <div className="overlay-badge" style={{ borderColor: meta.color, color: meta.color }}>
                    {conv.status === 'starting'
                      ? t('dock.starting')
                      : conv.status === 'stopping'
                        ? t('dock.stopping')
                        : t('dock.terminalIdle')}
                  </div>
                  <h2>{conv.title}</h2>
                  <p>
                    {isShell
                      ? conv.status === 'exited'
                        ? isEn
                          ? `The previous Bash process exited${conv.lastExitCode !== null ? ` (exit code ${conv.lastExitCode})` : ''}. Reopening starts a fresh local shell.`
                          : `上一次 Bash 终端进程已退出${conv.lastExitCode !== null ? `（代码 ${conv.lastExitCode}）` : ''}。重新打开会启动一个新的本地 Shell。`
                        : conv.status === 'stopping'
                          ? t('dock.stoppingShell')
                          : conv.status === 'starting'
                            ? t('dock.openingShell')
                            : t('dock.idleHintShell')
                      : conv.status === 'exited'
                        ? isEn
                          ? `The previous process exited unexpectedly${conv.lastExitCode !== null ? ` (exit code ${conv.lastExitCode})` : ''}. Restarting resumes the same ${cli.label} session.`
                          : `上一次进程异常退出${conv.lastExitCode !== null ? `（代码 ${conv.lastExitCode}）` : ''}。重新启动会带着同一个 ${cli.label} 会话继续。`
                        : conv.status === 'stopping'
                          ? t('dock.stoppingCli', { cli: cli.label })
                          : conv.status === 'starting'
                            ? t('dock.openingCli', { cli: cli.label })
                            : t('dock.idleHintCli', { cli: cli.label })}
                  </p>
                  {conv.status === 'starting' || conv.status === 'stopping' ? (
                    <div className="spinner" />
                  ) : (
                    <div className="overlay-actions">
                      <button className="btn primary" onClick={handleStart} disabled={busy}>
                        {isShell
                          ? conv.status === 'exited' || conv.status === 'stopped'
                            ? t('dock.reopenShell')
                            : t('dock.openShell')
                          : conv.status === 'exited' || conv.status === 'stopped'
                            ? isEn
                              ? `Resume ${cli.label}`
                              : `重新启动 ${cli.label}`
                            : t('dock.startTip', { cli: cli.label })}
                      </button>
                      <button className="btn" onClick={onClose}>
                        {isEn ? 'Hide for now' : '先收起'}
                      </button>
                    </div>
                  )}
                  <div className="overlay-foot">
                    {isShell
                      ? t('dock.localShell')
                      : t('dock.session', {
                          short: conv.sessionId
                            ? String(conv.sessionId).slice(0, 8)
                            : t('dock.unbound'),
                        })}{' '}
                    · {isEn ? 'Working dir' : '工作目录'} {cwd}
                  </div>
                </div>
              </div>
            )}

            {handoffLocked && (
              <div className="dock-handoff-lock" role="status" aria-live="polite">
                <div className="dock-handoff-card">
                  <span className="spinner" aria-hidden="true" />
                  <strong>{isEn ? 'Syncing upstream context' : '正在同步上游上下文'}</strong>
                  <p>
                    {isEn
                      ? `Context has been delivered to this chat; waiting for ${cli.label} to reply before unlocking and locking the links…`
                      : `已向此对话投递上下文，等待 ${cli.label} 回复后自动解锁并固化连线…`}
                  </p>
                  <span className="dock-handoff-token">
                    {isEn
                      ? `${handoffLock?.linkIds?.length || 0} link(s) delivering`
                      : `${handoffLock?.linkIds?.length || 0} 条连线投递中`}
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {isMulti ? (
        <footer className="dock-foot">
          <span className="foot-dot" style={{ background: 'var(--gold)' }} />
          <span>{isEn ? 'Multi mode · Multi-CC canvas' : '复杂模式 · 多 CC 画布'}</span>
          <span className="foot-sep">·</span>
          <span>{isEn ? `Links ${linkTotal}` : `连线数 ${linkTotal}`}</span>
          <span className="foot-sep">·</span>
          <span>{isEn ? `Locked ${lockTotal}` : `锁定 ${lockTotal}`}</span>
          <span className="foot-sep">·</span>
          <span className={flowActiveCount > 0 ? 'foot-flow-active' : ''}>
            {isEn ? `Flow armed ${flowActiveCount}` : `流控激活 ${flowActiveCount}`}
          </span>
          <span className="foot-spacer" />
          <span className="foot-hint">
            {isEn
              ? 'Right-click canvas: New CC · Derive B · Bidirectional link'
              : '右键画布：新建 CC · 派生 B · 双向连线'}
          </span>
          <span className="foot-sep">·</span>
          <span>{isEn ? `${canvasConvCount} chats` : `${canvasConvCount} 个对话`}</span>
        </footer>
      ) : (
        <footer className="dock-foot">
          <span className="foot-dot" style={{ background: meta.color }} />
          <span>{meta.label}</span>
          <span className="foot-sep">·</span>
          <span className="mono">{conv.id.slice(0, 8)}</span>
          <span className="foot-sep">·</span>
          <span className="mono">
            {isShell
              ? t('dock.localShell')
              : `session ${conv.sessionId ? String(conv.sessionId).slice(0, 8) : t('dock.unbound')}`}
          </span>
          <span className="foot-sep">·</span>
          <span className="mono ellipsis" title={cwd}>
            {cwd}
          </span>
          <span className="foot-spacer" />
          <span className="foot-hint">
            {IS_MAC
              ? t('dock.copyPaste', { key: MOD_KEY })
              : t('dock.copyPasteNoBreak', { key: MOD_KEY })}
            {!isShell && t('dock.pasteImageHint')}
          </span>
          <span className="foot-sep">·</span>
          <span>
            {isEn
              ? `Last active ${formatActivity(activityOf(conv))}`
              : `最后活动 ${formatActivity(activityOf(conv))}`}
          </span>
          <span className="foot-sep">·</span>
          <span>{isEn ? 'PTY stays running in background' : 'PTY 在后台运行'}</span>
        </footer>
      )}

      {!maximized &&
        ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((dir) => (
          <span key={dir} className={`resize-handle ${dir}`} onPointerDown={startResize(dir)} />
        ))}
    </section>
  );
}
