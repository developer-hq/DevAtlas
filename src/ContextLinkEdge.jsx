import React from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  Position,
} from '@xyflow/react';
import { useI18n } from './i18n.js';
import { formatActivity } from './status.js';

/* ==========================================================================
   两种连线视觉语言
   - kind === 'context'（默认）：上下文超链接 —— 粗虚线 + 大箭头（贝塞尔）。
   - kind === 'flow'：集成电路流控 —— 90° 直角实线 + PCB 焊盘；
     激活后在管道内跑发光光点，未激活则是纯色实线。
   ========================================================================== */

const STATUS_STYLE = {
  draft: {
    color: '#e8b45f',
    className: 'ctx-edge--draft',
  },
  delivering: {
    color: '#6aa9f0',
    className: 'ctx-edge--delivering',
  },
  locked: {
    color: '#6fcf97',
    className: 'ctx-edge--locked',
  },
};

const FLOW_STATES = new Set(['idle', 'armed', 'queued', 'transmitting', 'completed', 'blocked']);

// 集成电路配色：core = 内芯亮色，casing = 管道金属外壳，glow = 环境光晕。
const FLOW_PIPE = {
  idle: {
    core: '#5a6f88',
    casing: '#1b2532',
    glow: '#5a6f88',
    photons: [],
  },
  armed: {
    core: '#22d3ee',
    casing: '#0a2736',
    glow: '#22d3ee',
    photons: [
      { begin: '0s', key: 'a' },
      // 负偏移：光子开局即在线上，不会先停在 SVG 原点。
      { begin: '-1.2s', key: 'b' },
    ],
    dur: '2.4s',
  },
  queued: {
    core: '#f5b841',
    casing: '#2e210b',
    glow: '#f5b841',
    photons: [
      { begin: '0s', key: 'a' },
      { begin: '-0.85s', key: 'b' },
    ],
    dur: '1.7s',
  },
  transmitting: {
    core: '#38f2ff',
    casing: '#083244',
    glow: '#38f2ff',
    photons: [
      { begin: '0s', key: 'a' },
      { begin: '-0.36s', key: 'b' },
      { begin: '-0.73s', key: 'c' },
    ],
    dur: '1.1s',
  },
  completed: {
    core: '#34d399',
    casing: '#0f2d22',
    glow: '#34d399',
    photons: [],
  },
  blocked: {
    core: '#f87171',
    casing: '#331619',
    glow: '#f87171',
    photons: [],
  },
};

const FLOW_ACTIVE = new Set(['armed', 'queued', 'transmitting']);

/**
 * 从连线自身字段 + 全局 flow-state 遥测里推导流控状态。
 * 优先信任后端显式下发的 link.flowState / flowMeta.state，缺失时再按
 * activeByTarget / queues / 完成时间 / 拦截原因降级推断。
 */
export function resolveLinkFlowState(link, flowState) {
  if (!link) return 'idle';
  if (FLOW_STATES.has(link.flowState)) return link.flowState;
  const meta = link.flowMeta || {};
  if (FLOW_STATES.has(meta.state)) return meta.state;
  if (meta.messageId || meta.completedAt || meta.deliveredAt || link.flowCompletedAt) {
    return 'completed';
  }
  if (meta.blockReason || meta.blockedReason || meta.blockedAt || link.flowBlockedAt) {
    return 'blocked';
  }
  if (link.flowActive || meta.active) return 'transmitting';

  // 兼容 activeByTarget（约定字段）与 active（后端快照实际字段）。
  const active =
    flowState?.activeByTarget?.[link.targetConvId] || flowState?.active?.[link.targetConvId];
  if (active) {
    const activeId = typeof active === 'string' ? active : active.linkId || active.id;
    if (!activeId || activeId === link.id) return 'transmitting';
  }

  const queue = flowState?.queues?.[link.targetConvId];
  if (Array.isArray(queue)) {
    const inQueue = queue.some((item) => {
      const queuedId = typeof item === 'string' ? item : item?.linkId || item?.id;
      return queuedId === link.id;
    });
    if (inQueue) return 'queued';
  }

  if (link.flowArmed || link.flowEnabled || meta.armed || meta.activatedAt || meta.enabled) {
    return 'armed';
  }
  return 'idle';
}

/**
 * 双向连线需要分道：用起点→终点方向求左法线，把整条曲线推离直线 56px。
 * A→B 与 B→A 的行进方向相反，左法线也相反对称，两条弧自然分开、绝不重叠。
 */
function buildSplitQuadratic(sourceX, sourceY, targetX, targetY, offset = 56) {
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const length = Math.hypot(dx, dy) || 1;
  const normalX = -dy / length;
  const normalY = dx / length;
  const controlX = (sourceX + targetX) / 2 + normalX * offset;
  const controlY = (sourceY + targetY) / 2 + normalY * offset;
  return {
    path: `M ${sourceX} ${sourceY} Q ${controlX} ${controlY} ${targetX} ${targetY}`,
    labelX: 0.25 * sourceX + 0.5 * controlX + 0.25 * targetX,
    labelY: 0.25 * sourceY + 0.5 * controlY + 0.25 * targetY,
  };
}

function truncate(text, max = 12) {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

function modeLabel(mode, isEn) {
  const auto = isEn ? 'Auto-execute' : '自动执行';
  const ask = isEn ? 'Ask a human' : '向人类提问';
  if (!mode) return auto;
  const value = String(mode).toLowerCase();
  if (value.includes('ask') || value.includes('human')) return ask;
  if (value.includes('auto') || value.includes('exec') || value.includes('report')) {
    return auto;
  }
  return String(mode);
}

function stopEvent(event) {
  event.preventDefault();
  event.stopPropagation();
}

export default function ContextLinkEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  selected,
  data,
}) {
  const { t, isEn } = useI18n();
  const link = data?.link || {};
  const hasReverse = Boolean(data?.hasReverse);
  const isFlow = link.kind === 'flow';

  /* ---------------------------------------------------------------------- */
  /* 上下文超链接：粗虚线 + 大箭头                                          */
  /* ---------------------------------------------------------------------- */
  const contextStatus = STATUS_STYLE[data?.status || link.status]
    ? data?.status || link.status
    : 'draft';
  const theme = STATUS_STYLE[contextStatus];

  // 流控状态：走接口下发的显式状态，或按全局遥测推断。
  const flowState = isFlow ? resolveLinkFlowState(link, data?.flowState) : 'idle';
  const pipe = FLOW_PIPE[flowState] || FLOW_PIPE.idle;

  let path;
  let labelX;
  let labelY;
  if (isFlow) {
    // 集成电路：getSmoothStepPath 走 90° 直角（borderRadius 0 = 锐利 PCB 拐角）。
    [path, labelX, labelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition: sourcePosition || Position.Right,
      targetX,
      targetY,
      targetPosition: targetPosition || Position.Left,
      borderRadius: 0,
      offset: hasReverse ? 44 : 28,
    });
  } else if (hasReverse) {
    const split = buildSplitQuadratic(sourceX, sourceY, targetX, targetY, 56);
    path = split.path;
    labelX = split.labelX;
    labelY = split.labelY;
  } else {
    [path, labelX, labelY] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition: sourcePosition || Position.Right,
      targetX,
      targetY,
      targetPosition: targetPosition || Position.Left,
    });
  }

  // 所有连线都携带闭合大箭头：颜色由 MultiConvWorkspace 的 edges builder
  // 按状态生成，保证 draft / delivering / locked 与流控六态都有箭头。
  const resolvedMarker = markerEnd;

  // 已固化 / 投递中的上下文连线在前端就拒绝删除与修改，后端另有一道同规则的校验。
  const immutable =
    !isFlow && (contextStatus === 'locked' || contextStatus === 'delivering');
  // 流控报告一经送达即不可再编辑或删除；被拦截的连线仍允许删除。
  const flowImmutable = isFlow && flowState === 'completed';

  const editLink = (event) => {
    stopEvent(event);
    if (immutable || flowImmutable) return;
    data?.onEditLink?.(link);
  };

  const deleteLink = (event) => {
    stopEvent(event);
    if (immutable || flowImmutable) return;
    data?.onDeleteLink?.(link.id);
  };

  const activateFlow = (event) => {
    stopEvent(event);
    data?.onActivateFlow?.(link.id);
  };

  const deactivateFlow = (event) => {
    stopEvent(event);
    data?.onDeactivateFlow?.(link.id);
  };

  const toggleKind = (event, nextKind) => {
    stopEvent(event);
    data?.onToggleKind?.(link, nextKind);
  };

  // 双向连线时靠方向箭头 + 提示词摘要一眼区分「正向拉取」与「回传」。
  const isReturn = link.direction === 'return';
  const directionGlyph = isReturn ? '↩' : '→';
  const directionLabel = isReturn ? t('schematic.return') : t('schematic.forward');
  const promptText = typeof link.prompt === 'string' ? link.prompt.trim() : '';
  const promptPreview = promptText.length > 0 ? truncate(promptText) : t('schematic.editPrompt');

  const editTip = promptText
    ? t('schematic.promptEditHint', { direction: directionLabel, prompt: promptText })
    : t('schematic.promptEditTip');

  const lockedAt = link.verifiedAt || link.deliveredAt;
  const directionValue = isReturn
    ? isEn
      ? 'Return (B → A)'
      : '回传（B → A）'
    : isEn
      ? 'Forward (A → B)'
      : '正向（A → B）';
  const lockedTip = [
    t('schematic.tooltipLocked'),
    t('schematic.tooltipDirection', { direction: directionValue }),
    link.promptToken ? `${isEn ? 'Token: ' : 'Token：'}${link.promptToken}` : '',
    lockedAt ? t('schematic.tooltipSyncAt', { time: formatActivity(lockedAt) }) : '',
    link.prompt
      ? t('schematic.tooltipPrompt', { prompt: link.prompt })
      : t('schematic.tooltipDefaultPrompt'),
  ]
    .filter(Boolean)
    .join('\n');

  /* --------------------------- 流控胶囊内容 ----------------------------- */
  const flowMeta = link.flowMeta || {};
  // 胶囊只显示极短摘要（7 字），完整指令与执行模式放进 title 提示。
  const flowPromptPreview = promptText ? truncate(promptText, 7) : '';
  const flowMessageId = flowMeta.messageId || flowMeta.a2aMessageId || null;
  const flowDoneAt = flowMeta.completedAt || flowMeta.deliveredAt || link.flowCompletedAt;
  const flowDoneTip = [
    t('schematic.doneLocked'),
    t('schematic.modeLabel', { mode: modeLabel(flowMeta.mode, isEn) }),
    flowMessageId ? `${isEn ? 'messageId: ' : 'messageId：'}${flowMessageId}` : '',
    flowDoneAt ? t('schematic.deliveredAt', { time: formatActivity(flowDoneAt) }) : '',
    promptText
      ? t('schematic.promptLabel', { prompt: promptText })
      : t('schematic.promptNone'),
  ]
    .filter(Boolean)
    .join('\n');

  const blockedReason =
    flowMeta.blockReason ||
    flowMeta.blockedReason ||
    (isEn ? 'Upstream triggered the circuit breaker' : '上游触发熔断保护');
  const blockedTip = t('schematic.statusBlocked', { reason: blockedReason });

  const idleLabel = promptText ? (
    <>
      <span className="ic-glyph" aria-hidden="true">⏣</span> {flowPromptPreview}
    </>
  ) : (
    <>
      <span className="ic-glyph" aria-hidden="true">⏣</span> {t('schematic.flow')}
    </>
  );

  const renderFlowCapsule = () => {
    if (flowState === 'idle') {
      return (
        <div
          className="ic-edge-capsule ic-edge-capsule--idle"
          title={
            promptText
              ? t('schematic.modeAuto', { prompt: promptText })
              : t('schematic.modeAsk')
          }
        >
          <span className="ic-chip ic-chip--idle">{idleLabel}</span>
          <button
            type="button"
            className="ic-btn-activate"
            title={t('schematic.activateTip')}
            onClick={activateFlow}
          >
            ▶ {t('schematic.arm')}
          </button>
          <button
            type="button"
            className="ic-btn-edit"
            title={t('schematic.editTip')}
            aria-label={t('schematic.editTip')}
            onClick={editLink}
          >
            ✎
          </button>
          <button
            type="button"
            className="ic-btn-switch"
            title={t('schematic.switchToContext')}
            aria-label={t('schematic.switchToContext')}
            onClick={(event) => toggleKind(event, 'context')}
          >
            🔗
          </button>
          <button
            type="button"
            className="ctx-edge-pill ctx-edge-pill--delete"
            title={t('schematic.deleteTip')}
            aria-label={t('schematic.deleteLabel')}
            onClick={deleteLink}
          >
            ×
          </button>
        </div>
      );
    }

    if (flowState === 'armed') {
      return (
        <div
          className="ic-edge-capsule ic-edge-capsule--armed"
          title={t('schematic.statusActive')}
        >
          <span className="ic-chip ic-chip--armed">
            <i className="ic-led" aria-hidden="true" />⏣{' '}
            {isEn ? 'Armed · Waiting' : '流控激活 · 等上游'}
          </span>
          <button
            type="button"
            className="ic-btn-deactivate"
            title={t('schematic.statusDeactivateTip')}
            onClick={deactivateFlow}
          >
            {t('schematic.deactivate')}
          </button>
        </div>
      );
    }

    if (flowState === 'queued') {
      return (
        <div
          className="ic-edge-capsule ic-edge-capsule--queued"
          title={t('schematic.statusUpstreamDone')}
        >
          <span className="ic-chip ic-chip--queued">
            <i className="ic-led" aria-hidden="true" />⏣{' '}
            {isEn ? 'Queued · waiting' : '上游完成 · 等下游空闲'}
          </span>
        </div>
      );
    }

    if (flowState === 'transmitting') {
      return (
        <div
          className="ic-edge-capsule ic-edge-capsule--transmitting"
          title={t('schematic.statusTransmitting')}
        >
          <span className="ic-chip ic-chip--transmitting">
            <i className="ic-led" aria-hidden="true" />⏣{' '}
            {isEn ? 'Transmitting…' : 'A2A 传输中…'}
          </span>
        </div>
      );
    }

    if (flowState === 'completed') {
      return (
        <div className="ic-edge-capsule ic-edge-capsule--completed" title={flowDoneTip}>
          <span className="ic-chip ic-chip--completed">
            {isEn ? '✓ A2A 1/1' : '✓ A2A 已送达 (1/1)'}
          </span>
        </div>
      );
    }

    return (
      <div className="ic-edge-capsule ic-edge-capsule--blocked" title={blockedTip}>
        <span className="ic-chip ic-chip--blocked">
          {isEn ? '⛔ Blocked' : '⛔ 已拦截'}
        </span>
        {!flowImmutable && (
          <button
            type="button"
            className="ctx-edge-pill ctx-edge-pill--delete"
            title={t('schematic.deleteBlockedTip')}
            aria-label={t('schematic.deleteLabel')}
            onClick={deleteLink}
          >
            ×
          </button>
        )}
      </div>
    );
  };

  /* --------------------------- 流控 SVG 绘制 ---------------------------- */
  const renderFlowEdge = () => {
    const active = FLOW_ACTIVE.has(flowState);

    if (!active) {
      // 未激活 / 已送达 / 已拦截：纯色实线，无光晕、无光点。
      return (
        <BaseEdge
          id={id}
          path={path}
          markerEnd={resolvedMarker}
          interactionWidth={28}
          className={`ic-edge ic-edge--${flowState} ${selected ? 'is-selected' : ''}`}
          style={{
            stroke: pipe.core,
            strokeWidth: selected ? 3.8 : 3.2,
            fill: 'none',
            strokeLinejoin: 'miter',
            transition: 'stroke 0.2s ease, stroke-width 0.15s ease',
          }}
        />
      );
    }

    return (
      <>
        {/* Layer 1 · 环境光晕 */}
        <path
          d={path}
          fill="none"
          stroke={pipe.glow}
          strokeWidth="10"
          strokeOpacity="0.18"
          strokeLinejoin="miter"
          className="ic-pipe-aura"
          pointerEvents="none"
        />
        {/* Layer 2 · 金属管道外壳 */}
        <path
          d={path}
          fill="none"
          stroke={pipe.casing}
          strokeWidth="6"
          strokeLinejoin="miter"
          pointerEvents="none"
        />
        {/* Layer 3 · 实心亮色内芯 */}
        <BaseEdge
          id={id}
          path={path}
          markerEnd={resolvedMarker}
          interactionWidth={28}
          className={`ic-edge ic-edge--${flowState} is-active`}
          style={{
            stroke: pipe.core,
            strokeWidth: 2.6,
            fill: 'none',
            strokeLinejoin: 'miter',
          }}
        />
        {/* Layer 4 · 管道内飞行光点（沿同一 90° 路径绕拐角） */}
        <g className="ic-photons" pointerEvents="none" aria-hidden="true">
          {pipe.photons.map((photon) => (
            <g key={photon.key} className="ic-photon">
              <circle r="7" fill={pipe.core} opacity="0.52" />
              <circle r="3.2" fill="#ffffff" />
              <animateMotion
                dur={pipe.dur}
                begin={photon.begin}
                repeatCount="indefinite"
                path={path}
                rotate="auto"
              />
            </g>
          ))}
        </g>
        {/* PCB 焊盘 / 过孔：贴合 90° 走线的端点细节 */}
        <g className="ic-pads" pointerEvents="none" aria-hidden="true">
          <circle
            cx={sourceX}
            cy={sourceY}
            r="4"
            fill={pipe.casing}
            stroke={pipe.core}
            strokeWidth="1.6"
          />
          <circle cx={sourceX} cy={sourceY} r="1.5" fill={pipe.core} />
          <circle
            cx={targetX}
            cy={targetY}
            r="4"
            fill={pipe.casing}
            stroke={pipe.core}
            strokeWidth="1.6"
          />
          <circle cx={targetX} cy={targetY} r="1.5" fill={pipe.core} />
        </g>
      </>
    );
  };

  // 未激活的流控也保留端点焊盘，强化集成电路质感。
  const renderIdlePads = () => (
    <g className="ic-pads" pointerEvents="none" aria-hidden="true">
      <circle cx={sourceX} cy={sourceY} r="4" fill="#101823" stroke={pipe.core} strokeWidth="1.4" />
      <circle cx={sourceX} cy={sourceY} r="1.4" fill={pipe.core} />
      <circle cx={targetX} cy={targetY} r="4" fill="#101823" stroke={pipe.core} strokeWidth="1.4" />
      <circle cx={targetX} cy={targetY} r="1.4" fill={pipe.core} />
    </g>
  );

  return (
    <>
      {isFlow ? (
        <>
          {renderFlowEdge()}
          {!FLOW_ACTIVE.has(flowState) && renderIdlePads()}
        </>
      ) : (
        <BaseEdge
          id={id}
          path={path}
          markerEnd={resolvedMarker}
          interactionWidth={26}
          className={`ctx-edge ctx-edge--hyperlink ${theme.className} ${selected ? 'is-selected' : ''}`}
          style={{
            stroke: theme.color,
            strokeWidth: selected ? 3.8 : 3.2,
            strokeDasharray: '11 7',
            strokeLinecap: 'round',
          }}
        />
      )}

      <EdgeLabelRenderer>
        <div
          className={`ctx-edge-label ${isFlow ? `ctx-edge-label--ic ctx-edge-label--${flowState}` : `ctx-edge-label--${contextStatus}`}`}
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {isFlow ? (
            renderFlowCapsule()
          ) : (
            <>
              {contextStatus === 'draft' && (
                <div className="ctx-edge-capsule ctx-edge-capsule--draft">
                  <button
                    type="button"
                    className="ctx-edge-pill ctx-edge-pill--edit"
                    data-direction={isReturn ? 'return' : 'forward'}
                    title={editTip}
                    onClick={editLink}
                  >
                    <span className="ctx-edge-dir" aria-hidden="true">
                      {directionGlyph}
                    </span>
                    🔗 {isEn ? 'Context' : '上下文'} · {promptPreview}
                  </button>
                  <button
                    type="button"
                    className="ctx-edge-pill ctx-edge-pill--switch"
                    title={t('schematic.switchToFlow')}
                    aria-label={t('schematic.switchToFlowTip')}
                    onClick={(event) => toggleKind(event, 'flow')}
                  >
                    ⏣
                  </button>
                  <button
                    type="button"
                    className="ctx-edge-pill ctx-edge-pill--delete"
                    title={t('schematic.deleteDraftTip')}
                    onClick={deleteLink}
                    aria-label={t('schematic.deleteDraft')}
                  >
                    ×
                  </button>
                </div>
              )}

              {contextStatus === 'delivering' && (
                <div
                  className="ctx-edge-capsule ctx-edge-capsule--delivering"
                  title={t('schematic.delivering')}
                >
                  <span className="ctx-edge-pulse" aria-hidden="true" />
                  {isEn ? 'Syncing context…' : '同步上下文中…'}
                </div>
              )}

              {contextStatus === 'locked' && (
                <div className="ctx-edge-capsule ctx-edge-capsule--locked" title={lockedTip}>
                  <span aria-hidden="true">🔗</span>{' '}
                  {isReturn ? t('schematic.returnDone') : t('schematic.locked')}
                </div>
              )}
            </>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
