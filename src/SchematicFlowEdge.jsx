import React from 'react';
import { BaseEdge, EdgeLabelRenderer, Position } from '@xyflow/react';
import { formatActivity } from './status.js';
import { resolveLinkFlowState } from './ContextLinkEdge.jsx';
import { useI18n } from './i18n.js';

/* ==========================================================================
   M7120 电气控制原理图风格的主画布 Chat → Chat A2A 流控连线
   - 只用 M / H / V 命令绘制纯 90° 直角实线（无圆角、无曲线）；
   - laneIndex 为每条连线分配并行的垂直母线路，互不重叠；
   - 激活后在 90° 管道里跑发光光子（animateMotion）。
   ========================================================================== */

// 工程图配色：青 / 天蓝 / 紫 / 粉 / 橙 / 绿。
export const SCHEMATIC_WIRE_PALETTE = [
  '#22d3ee',
  '#38bdf8',
  '#a78bfa',
  '#f472b6',
  '#fb923c',
  '#34d399',
];

export const SCHEMATIC_STATE_COLORS = {
  idle: '#5a6f88',
  armed: '#22d3ee',
  queued: '#f5b841',
  transmitting: '#38f2ff',
  completed: '#34d399',
  blocked: '#f87171',
};

export function schematicWireColor(link, laneIndex = 0) {
  if (link && typeof link.wireColor === 'string' && link.wireColor) return link.wireColor;
  const lane = Math.abs(Number(laneIndex) || 0);
  return SCHEMATIC_WIRE_PALETTE[lane % SCHEMATIC_WIRE_PALETTE.length];
}

// 已激活状态的亮芯颜色：armed 沿用连线自身的工程色，其余按状态固定。
export function schematicCoreColor(flowState, wireColor) {
  if (flowState === 'idle') return wireColor || SCHEMATIC_STATE_COLORS.idle;
  if (flowState === 'armed') return wireColor || SCHEMATIC_STATE_COLORS.armed;
  return SCHEMATIC_STATE_COLORS[flowState] || wireColor || SCHEMATIC_STATE_COLORS.idle;
}

const CASING = {
  idle: '#101823',
  armed: '#0a2736',
  queued: '#2e210b',
  transmitting: '#083244',
  completed: '#0f2d22',
  blocked: '#331619',
};

const ACTIVE_STATES = new Set(['armed', 'queued', 'transmitting']);

function truncate(text, max = 12) {
  const chars = Array.from(String(text || ''));
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : String(text || '');
}

function modeLabel(mode, t) {
  if (!mode) return t('schematic.autoExec');
  const value = String(mode).toLowerCase();
  if (value.includes('ask') || value.includes('human')) return t('schematic.askHuman');
  if (value.includes('auto') || value.includes('exec') || value.includes('report')) {
    return t('schematic.autoExec');
  }
  return String(mode);
}

function stopEvent(event) {
  event.preventDefault();
  event.stopPropagation();
}

const round = (value) => Math.round((Number(value) || 0) * 10) / 10;
const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

/**
 * 纯 90° 曼哈顿路径生成器：输出只包含 M / H / V 的路径，
 * 配合 strokeLinejoin="miter" 得到锐利如电路图的直角拐点。
 */
export function buildSchematicPath({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  laneIndex = 0,
  sameNode = false,
}) {
  const sx = round(sourceX);
  const sy = round(sourceY);
  const tx = round(targetX);
  const ty = round(targetY);
  const lane = Math.abs(Math.round(Number(laneIndex) || 0));
  const sourceRight = sourcePosition !== Position.Left;
  const targetRight = targetPosition === Position.Right;
  const midY = round((sy + ty) / 2);

  // 箭头方向：目标引脚在左侧 → 箭头朝右（+1）；在右侧 → 箭头朝左（-1）。
  const dirX = targetPosition === Position.Left ? 1 : -1;
  // 线/管道提前 10px 收尾，让箭头底座干净地盖在走线端头上。
  const shaftEndX = round(tx - dirX * 10);

  const finish = (segments, labelX, labelY) => ({
    path: `M ${sx} ${sy} ${segments}`,
    labelX,
    labelY,
    // 箭头几何：尖端距引脚 4px，底座距 15px，半高 5.5px。
    arrow: {
      tipX: round(tx - dirX * 4),
      baseX: round(tx - dirX * 15),
      y: ty,
      dirX,
    },
  });

  // 1. 同一张任务卡内部：
  //    两侧都在右侧 → 右侧母线上引一条 90° 环线；
  //    两侧都在左侧 → 左侧镜像；跨侧走卡片上方的 5 段绕行。
  if (sameNode) {
    if (sourceRight && targetRight) {
      const railX = round(Math.max(sx, tx) + 34 + (lane % 8) * 18);
      return finish(`H ${railX} V ${ty} H ${shaftEndX}`, railX, midY);
    }
    if (!sourceRight && !targetRight) {
      const railX = round(Math.min(sx, tx) - 34 - (lane % 8) * 18);
      return finish(`H ${railX} V ${ty} H ${shaftEndX}`, railX, midY);
    }
    const exitX = round(sourceRight ? sx + 26 + (lane % 6) * 16 : sx - 26 - (lane % 6) * 16);
    const entryX = round(targetRight ? tx + 26 + (lane % 6) * 16 : tx - 26 - (lane % 6) * 16);
    const bypassY = round(Math.min(sy, ty) - 85 - (lane % 4) * 20);
    return finish(
      `H ${exitX} V ${bypassY} H ${entryX} V ${ty} H ${shaftEndX}`,
      round((exitX + entryX) / 2),
      bypassY
    );
  }

  // 2. 左 → 右跨卡：目标明显在右侧时走中间竖向总线；
  //    否则用 5 段正交绕行，从卡片外侧上下翻越。
  if (sourceRight && !targetRight) {
    if (tx > sx + 52) {
      const midX = clamp(
        Math.round((sx + tx) / 2 + ((lane % 7) - 3) * 16),
        sx + 24,
        tx - 24
      );
      return finish(`H ${midX} V ${ty} H ${shaftEndX}`, midX, midY);
    }
    const exitX = round(sx + 26 + (lane % 6) * 16);
    const entryX = round(tx - 26 - (lane % 6) * 16);
    const midX2 = Math.abs(sy - ty) < 40
      ? round((sy + ty) / 2 - 85 - (lane % 4) * 20)
      : round((sy + ty) / 2 + ((lane % 3) - 1) * 18);
    return finish(
      `H ${exitX} V ${midX2} H ${entryX} V ${ty} H ${shaftEndX}`,
      round((exitX + entryX) / 2),
      midX2
    );
  }

  // 3. 右 → 左跨卡：第 2 种情况的精确镜像。
  if (!sourceRight && targetRight) {
    if (tx < sx - 52) {
      const midX = clamp(
        Math.round((sx + tx) / 2 - ((lane % 7) - 3) * 16),
        tx + 24,
        sx - 24
      );
      return finish(`H ${midX} V ${ty} H ${shaftEndX}`, midX, midY);
    }
    const exitX = round(sx - 26 - (lane % 6) * 16);
    const entryX = round(tx + 26 + (lane % 6) * 16);
    const midX2 = Math.abs(sy - ty) < 40
      ? round((sy + ty) / 2 - 85 - (lane % 4) * 20)
      : round((sy + ty) / 2 + ((lane % 3) - 1) * 18);
    return finish(
      `H ${exitX} V ${midX2} H ${entryX} V ${ty} H ${shaftEndX}`,
      round((exitX + entryX) / 2),
      midX2
    );
  }

  // 4. 同侧跨卡：统一引到卡片外侧的并行垂直母线。
  const railX = sourceRight
    ? round(Math.max(sx, tx) + 36 + (lane % 8) * 18)
    : round(Math.min(sx, tx) - 36 - (lane % 8) * 18);
  return finish(`H ${railX} V ${ty} H ${shaftEndX}`, railX, midY);
}

export default function SchematicFlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data,
}) {
  const { t, isEn } = useI18n();
  const link = data?.link || {};
  const flowState = data?.flowState || resolveLinkFlowState(link, data?.globalFlowState);
  const laneIndex = Number(data?.laneIndex) || 0;
  const wireColor = data?.wireColor || schematicWireColor(link, laneIndex);
  const core = schematicCoreColor(flowState, wireColor);
  const casing = CASING[flowState] || CASING.idle;
  const active = ACTIVE_STATES.has(flowState);

  const { path, labelX, labelY, arrow } = buildSchematicPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    laneIndex,
    sameNode: Boolean(data?.sameNode),
  });

  const promptText = typeof link.prompt === 'string' ? link.prompt.trim() : '';
  const flowMeta = link.flowMeta || {};
  const messageId = flowMeta.messageId || flowMeta.a2aMessageId || null;
  const doneAt = flowMeta.completedAt || flowMeta.deliveredAt || link.flowCompletedAt;
  const blockedReason =
    flowMeta.blockReason ||
    flowMeta.blockedReason ||
    (isEn ? 'upstream triggered the circuit breaker' : '上游触发熔断保护');

  const idleTip = promptText
    ? t('schematic.modeAuto', { prompt: promptText })
    : t('schematic.modeAsk');
  const completedTip = [
    t('schematic.doneLocked'),
    t('schematic.modeLabel', { mode: modeLabel(flowMeta.mode, t) }),
    messageId ? `messageId: ${messageId}` : '',
    doneAt ? t('schematic.deliveredAt', { time: formatActivity(doneAt) }) : '',
    promptText ? t('schematic.promptLabel', { prompt: promptText }) : t('schematic.promptNone'),
  ]
    .filter(Boolean)
    .join('\n');

  const activate = (event) => {
    stopEvent(event);
    data?.onActivateFlow?.(link.id);
  };
  const deactivate = (event) => {
    stopEvent(event);
    data?.onDeactivateFlow?.(link.id);
  };
  const edit = (event) => {
    stopEvent(event);
    data?.onEditFlowLink?.(link);
  };
  const remove = (event) => {
    stopEvent(event);
    data?.onDeleteFlowLink?.(link.id);
  };

  const renderCapsule = () => {
    if (flowState === 'idle') {
      return (
        <div className="schematic-capsule schematic-capsule--idle" title={idleTip}>
          <span className="schematic-chip">
            <span className="schematic-glyph" aria-hidden="true">⏣</span>
            {promptText ? truncate(promptText, isEn ? 14 : 6) : t('schematic.flow')}
          </span>
          <button
            type="button"
            className="schematic-btn-activate"
            title={t('schematic.activateTip')}
            onClick={activate}
          >
            ▶ {t('schematic.arm')}
          </button>
          <button
            type="button"
            className="schematic-btn-icon"
            title={t('schematic.editTip')}
            aria-label={t('schematic.edit')}
            onClick={edit}
          >
            ✎
          </button>
          <button
            type="button"
            className="schematic-btn-icon schematic-btn-del"
            title={t('schematic.deleteTip')}
            aria-label={t('schematic.deleteLabel')}
            onClick={remove}
          >
            ×
          </button>
        </div>
      );
    }

    if (flowState === 'armed') {
      return (
        <div
          className="schematic-capsule schematic-capsule--armed"
          title={t('schematic.statusActive')}
        >
          <span className="schematic-chip">
            <i className="schematic-led" aria-hidden="true" />⏣ {t('schematic.armedWaiting')}
          </span>
          <button
            type="button"
            className="schematic-btn-deactivate"
            title={t('schematic.statusDeactivateTip')}
            onClick={deactivate}
          >
            {t('schematic.deactivate')}
          </button>
        </div>
      );
    }

    if (flowState === 'queued') {
      return (
        <div
          className="schematic-capsule schematic-capsule--queued"
          title={t('schematic.statusUpstreamDone')}
        >
          <span className="schematic-chip">
            <i className="schematic-led" aria-hidden="true" />⏣ {t('schematic.queued')}
          </span>
        </div>
      );
    }

    if (flowState === 'transmitting') {
      return (
        <div
          className="schematic-capsule schematic-capsule--transmitting"
          title={t('schematic.statusTransmitting')}
        >
          <span className="schematic-chip">
            <i className="schematic-led" aria-hidden="true" />⏣ {t('schematic.transmitting')}…
          </span>
        </div>
      );
    }

    if (flowState === 'completed') {
      return (
        <div className="schematic-capsule schematic-capsule--completed" title={completedTip}>
          <span className="schematic-chip">{t('schematic.done')}</span>
        </div>
      );
    }

    return (
      <div
        className="schematic-capsule schematic-capsule--blocked"
        title={t('schematic.statusBlocked', { reason: blockedReason })}
      >
        <span className="schematic-chip">⛔ {t('schematic.blocked')}</span>
        <button
          type="button"
          className="schematic-btn-icon schematic-btn-del"
          title={t('schematic.deleteBlockedTip')}
          aria-label={t('schematic.deleteLabel')}
          onClick={remove}
        >
          ×
        </button>
      </div>
    );
  };

  // 端点焊盘：未激活是深色焊盘，激活时跟随管道亮色。
  const renderPads = () => (
    <g className="schematic-pads" pointerEvents="none" aria-hidden="true">
      <circle cx={sourceX} cy={sourceY} r="4" fill={active ? casing : '#101823'} stroke={core} strokeWidth="1.5" />
      <circle cx={sourceX} cy={sourceY} r="1.4" fill={core} />
      <circle cx={targetX} cy={targetY} r="4" fill={active ? casing : '#101823'} stroke={core} strokeWidth="1.5" />
      <circle cx={targetX} cy={targetY} r="1.4" fill={core} />
    </g>
  );

  const photons = (() => {
    if (flowState === 'armed' || flowState === 'queued') {
      return [
        { begin: '0s', key: 'a' },
        // 负偏移让光子从第 0 帧就落在 90° 走线上，避免停在 SVG 原点 (0,0)。
        { begin: flowState === 'armed' ? '-1.2s' : '-0.85s', key: 'b' },
      ];
    }
    if (flowState === 'transmitting') {
      return [
        { begin: '0s', key: 'a' },
        { begin: '-0.36s', key: 'b' },
        { begin: '-0.73s', key: 'c' },
      ];
    }
    return [];
  })();
  const photonDur =
    flowState === 'armed' ? '2.4s' : flowState === 'queued' ? '1.7s' : '1.1s';

  // 内联实心三角箭头：不再依赖 React Flow 的 markerEnd（会被目标焊盘/卡片
  // 圆角裁切遮挡），直接在 90° 走线末端画一个醒目、锐利的箭头。
  const renderArrowhead = () => (
    <polygon
      className="schematic-arrowhead"
      points={`${arrow.tipX},${arrow.y} ${arrow.baseX},${round(arrow.y - 5.5)} ${arrow.baseX},${round(arrow.y + 5.5)}`}
      fill={core}
      stroke="#070b12"
      strokeWidth="1.2"
      strokeLinejoin="miter"
      pointerEvents="none"
    />
  );

  return (
    <>
      {!active && (
        <BaseEdge
          id={id}
          path={path}
          interactionWidth={28}
          className={`schematic-edge schematic-edge--${flowState} ${selected ? 'is-selected' : ''}`}
          style={{
            stroke: core,
            strokeWidth: selected ? 3.4 : 2.6,
            fill: 'none',
            strokeLinejoin: 'miter',
            strokeLinecap: 'butt',
            transition: 'stroke 0.2s ease, stroke-width 0.15s ease',
          }}
        />
      )}

      {active && (
        <>
          {/* 1 · 环境光晕 */}
          <path
            d={path}
            fill="none"
            stroke={core}
            strokeWidth="9"
            strokeOpacity="0.2"
            strokeLinejoin="miter"
            pointerEvents="none"
            className="schematic-aura"
          />
          {/* 2 · 金属管道外壳 */}
          <path
            d={path}
            fill="none"
            stroke={casing}
            strokeWidth="5.5"
            strokeLinejoin="miter"
            strokeLinecap="butt"
            pointerEvents="none"
          />
          {/* 3 · 亮色实心内芯 */}
          <BaseEdge
            id={id}
            path={path}
            interactionWidth={28}
            className={`schematic-edge schematic-edge--${flowState} is-active ${selected ? 'is-selected' : ''}`}
            style={{
              stroke: core,
              strokeWidth: 2.6,
              fill: 'none',
              strokeLinejoin: 'miter',
              strokeLinecap: 'butt',
            }}
          />
          {/* 4 · 管道内沿 90° 路径飞行的发光光子 */}
          <g className="schematic-photons" pointerEvents="none" aria-hidden="true">
            {photons.map((photon) => (
              <g key={photon.key} className="schematic-photon">
                <circle r="6.5" fill={core} opacity="0.5" />
                <circle r="3" fill="#ffffff" />
                <animateMotion
                  dur={photonDur}
                  begin={photon.begin}
                  repeatCount="indefinite"
                  path={path}
                  rotate="auto"
                />
              </g>
            ))}
          </g>
        </>
      )}

      {renderArrowhead()}

      {renderPads()}

      <EdgeLabelRenderer>
        <div
          className={`schematic-label schematic-label--${flowState}`}
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          {renderCapsule()}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
