import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Handle, Position, useUpdateNodeInternals } from '@xyflow/react';
import { CLI_OPTIONS, cliMeta, cliOptionLabel } from './api.js';
import { activityOf, formatActivity, isLive, statusMeta } from './status.js';
import { FirstMessageBubble, useFirstMessageTip } from './FirstMessageTip.jsx';
import { resolveMountedSkills } from './SkillLibraryPanel.jsx';
import { useI18n } from './i18n.js';
import { confirmDialog } from './confirm.js';

// 复杂对话（自身 + 子 CC）的聚合状态：优先展示最需要用户注意的状态。
const AGGREGATE_ORDER = ['waiting', 'running', 'starting', 'stopping', 'exited', 'stopped'];

function aggregateStatus(members) {
  for (const status of AGGREGATE_ORDER) {
    if (members.some((conv) => conv.status === status)) return status;
  }
  return members[0]?.status || 'idle';
}

function latestActivity(members) {
  let best = null;
  let bestAt = -Infinity;
  for (const conv of members) {
    const value = activityOf(conv);
    if (!value) continue;
    const at = new Date(value).getTime();
    if (Number.isFinite(at) && at > bestAt) {
      best = value;
      bestAt = at;
    }
  }
  return best;
}

export default function NodeCard({ data }) {
  const { node, activeConvId, onDeleteNode, clis, selectedCli, onSelectCli } = data;
  const { t, isEn, lang } = useI18n();
  const activeCli = selectedCli || 'claude';
  const { tip, show, keepOpen, scheduleHide } = useFirstMessageTip();
  const clickTimerRef = useRef(0);
  const suppressLeaveRef = useRef(false);
  useEffect(() => () => window.clearTimeout(clickTimerRef.current), []);

  /* ---------------------------------------------------------------------- */
  /* Chat 电路引脚：把每行对话的精确垂直中心换算成卡片内坐标，               */
  /* 让 React Flow 的 <Handle> 永远贴合 .conv-row 的视觉中心。                */
  /* ---------------------------------------------------------------------- */
  const cardRef = useRef(null);
  const listRef = useRef(null);
  const rowRefs = useRef(new Map());
  const pinTopsRef = useRef({});
  const [pinTops, setPinTops] = useState({});
  const [hoveredConvId, setHoveredConvId] = useState(null);
  const updateNodeInternals = useUpdateNodeInternals();

  const allConversations = node.conversations || [];
  // 外层任务组只展示顶层对话；子 CC 全部封装在顶层对话按钮内部。
  const conversations = useMemo(
    () => allConversations.filter((conv) => !conv.parentConvId),
    [allConversations]
  );
  // Bash 终端不参与 A2A 流控，也就不需要电路引脚。
  const pinConvs = useMemo(
    () => conversations.filter((conv) => conv.cliType !== 'shell'),
    [conversations]
  );
  const connectedConvIds = data.connectedConvIds;
  const mountedSkills = useMemo(
    () => resolveMountedSkills(node.skills, data.skillCatalog),
    [node.skills, data.skillCatalog]
  );

  const measurePins = useCallback(() => {
    const card = cardRef.current;
    if (!card) return;
    const cardRect = card.getBoundingClientRect();
    const scale = card.offsetWidth > 0 ? cardRect.width / card.offsetWidth : 0;
    if (!scale) return;
    const list = listRef.current;
    const listRect = list ? list.getBoundingClientRect() : null;
    const listTop = listRect ? (listRect.top - cardRect.top) / scale : 0;
    const listBottom = listRect
      ? (listRect.bottom - cardRect.top) / scale
      : cardRect.height / scale;
    const next = {};
    for (const conv of pinConvs) {
      const row = rowRefs.current.get(conv.id);
      if (!row) continue;
      const rect = row.getBoundingClientRect();
      // 卡片内未缩放的垂直中心（自动包含 .conv-list 的滚动偏移）。
      let top = (rect.top - cardRect.top + rect.height / 2) / scale;
      top = Math.min(Math.max(top, listTop + 10), Math.max(listTop + 10, listBottom - 10));
      next[conv.id] = Math.round(top * 10) / 10;
    }
    if (JSON.stringify(next) === JSON.stringify(pinTopsRef.current)) return;
    pinTopsRef.current = next;
    setPinTops(next);
    // 引脚坐标变化后必须通知 React Flow 重新测量 handle 位置。
    updateNodeInternals(node.id);
  }, [node.id, pinConvs, updateNodeInternals]);

  useLayoutEffect(() => {
    measurePins();
  }, [measurePins, conversations.length, mountedSkills.length]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => measurePins());
    observer.observe(card);
    return () => observer.disconnect();
  }, [measurePins]);

  const setRowRef = useCallback((convId, element) => {
    if (element) rowRefs.current.set(convId, element);
    else rowRefs.current.delete(convId);
  }, []);

  const childrenByParent = new Map();
  for (const conv of allConversations) {
    if (!conv.parentConvId) continue;
    const list = childrenByParent.get(conv.parentConvId) || [];
    list.push(conv);
    childrenByParent.set(conv.parentConvId, list);
  }
  const liveCount = allConversations.filter((conv) => isLive(conv.status)).length;
  const waitingCount = allConversations.filter((conv) => conv.status === 'waiting').length;
  const percent = Math.max(0, Math.min(100, Number(node.taskCard?.percent) || 0));

  const requestDelete = async () => {
    if (await confirmDialog(t('node.deleteGroupConfirm', { title: node.title }))) {
      onDeleteNode?.(node.id);
    }
  };

  return (
    <div
      ref={cardRef}
      className={`node-card ${data.selected ? 'is-selected' : ''}`}
      style={{ '--node-color': node.color }}
    >
      <Handle type="target" position={Position.Left} id="tl" className="node-handle node-handle--side" style={{ top: 26 }} />
      <Handle type="target" position={Position.Right} id="tr" className="node-handle node-handle--side" style={{ top: 26 }} />
      <Handle type="target" position={Position.Top} id="tt" className="node-handle" />
      <Handle type="target" position={Position.Bottom} id="tb" className="node-handle" />
      <Handle type="source" position={Position.Left} id="sl" className="node-handle node-handle--side node-handle--side-source" style={{ top: 26 }} />
      <Handle type="source" position={Position.Right} id="sr" className="node-handle node-handle--side node-handle--side-source" style={{ top: 26 }} />
      <Handle type="source" position={Position.Top} id="st" className="node-handle" />
      <Handle type="source" position={Position.Bottom} id="sb" className="node-handle" />
      <div className="node-colorbar" />

      <div
        className="node-head"
        role="button"
        tabIndex={0}
        title={t('node.dragHint')}
        onClick={() => data.onSelectNode(node.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') data.onSelectNode(node.id);
        }}
      >
        <span className="node-dot" />
        <span className="node-title" title={node.title}>
          {node.title}
        </span>
        <span className="node-count">
          {liveCount > 0 ? t('node.runningCount', { count: liveCount }) : `${conversations.length}`}
        </span>
        <button
          className="node-delete nodrag"
          title={t('node.deleteGroup')}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            requestDelete();
          }}
        >
          ×
        </button>
      </div>

      <div className="node-meta">
        <span className="node-subtitle">{node.subtitle || t('node.subtitleFallback')}</span>
        {data.masterDispatchCount > 0 && (
          <span className="node-dispatch-badge" title={t('master.dispatchBoardTitle')}>
            ⚡ {t('node.masterDispatching', { count: data.masterDispatchCount })}
          </span>
        )}
        {waitingCount > 0 && (
          <span className="node-alert">● {t('node.waitingCount', { count: waitingCount })}</span>
        )}
      </div>

      <div className="task-card">
        <div className="task-top">
          <span className="task-label">{t('node.taskCard')}</span>
          <span className="task-percent">{percent}%</span>
        </div>
        <div className="task-bar">
          <i style={{ width: `${percent}%` }} />
        </div>
        <div className="task-next" title={node.taskCard?.next || ''}>
          {t('node.nextPrefix', { title: node.taskCard?.next || t('node.nextPlaceholder') })}
        </div>
      </div>

      <div className="node-skills-bar nodrag" data-testid="node-skills-bar">
        <div className="node-skills-list">
          {mountedSkills.length === 0 ? (
            <span className="node-skills-empty">
              {isEn ? 'No custom skills' : '未挂载专属 Skill'}
            </span>
          ) : (
            mountedSkills.map((item) => (
              <span
                key={item.selector}
                className="node-skill-pill"
                style={{ '--skill-color': item.color }}
                title={`${item.name} [${item.sourceShort}]${item.description ? `\n${item.description}` : ''}${item.skillFile ? `\n${item.skillFile}` : ''}`}
              >
                <i className="node-skill-dot" />
                <span className="node-skill-name">{item.name}</span>
                <button
                  type="button"
                  className="node-skill-remove nodrag"
                  title={isEn ? `Unload ${item.name}` : `卸载 ${item.name}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    data.onRemoveNodeSkill?.(node.id, item.selector);
                  }}
                >
                  ×
                </button>
              </span>
            ))
          )}
        </div>
        <button
          type="button"
          className="node-skill-add nodrag"
          title={isEn ? 'Select skills for this task card' : '为当前任务卡选择加载的专属 Skill'}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            data.onOpenSkillPicker?.(node.id);
          }}
        >
          + Skill
        </button>
      </div>

      <div className="conv-list nowheel" ref={listRef} onScroll={measurePins}>
        {conversations.length === 0 && <div className="conv-empty">{t('node.emptyChats')}</div>}
        {conversations.map((conv) => {
          const children = childrenByParent.get(conv.id) || [];
          const members = [conv, ...children];
          const memberCount = members.length;
          const isComplex = conv.windowMode === 'multi' || children.length > 0;
          const meta = statusMeta(isComplex ? aggregateStatus(members) : conv.status);
          const lastActive = isComplex ? latestActivity(members) : activityOf(conv);
          const convCli = cliMeta(conv.cliType, lang);
          return (
            <div
              key={conv.id}
              ref={(element) => setRowRef(conv.id, element)}
              data-conv-id={conv.id}
              data-conv-cli={conv.cliType || 'claude'}
              onMouseEnter={() => setHoveredConvId(conv.id)}
              className={`conv-row ${conv.id === activeConvId ? 'is-active' : ''} ${isComplex ? 'is-complex' : ''}`}
              onClick={(event) => {
                if (event.detail > 1) {
                  window.clearTimeout(clickTimerRef.current);
                  return;
                }
                const target = event.currentTarget;
                const isMouseClick = event.detail === 1;
                window.clearTimeout(clickTimerRef.current);
                clickTimerRef.current = window.setTimeout(() => {
                  if (!target.isConnected) return;
                  if (isMouseClick && !target.matches(':hover')) return;
                  suppressLeaveRef.current = false;
                  show(conv.id, target);
                }, 180);
              }}
              onDoubleClick={(event) => {
                window.clearTimeout(clickTimerRef.current);
                event.stopPropagation();
                suppressLeaveRef.current = true;
                scheduleHide(0);
                data.onOpenConv(node.id, conv.id);
              }}
              onMouseLeave={(event) => {
                setHoveredConvId((current) => (current === conv.id ? null : current));
                if (suppressLeaveRef.current) {
                  suppressLeaveRef.current = false;
                  return;
                }
                // Hovering a row re-renders the circuit pins, which can fire a
                // spurious leave/enter pair on the same row. Only treat this as
                // a real leave when the pointer has actually left the row.
                const rowEl = event.currentTarget;
                window.setTimeout(() => {
                  if (rowEl && rowEl.isConnected && rowEl.matches(':hover')) return;
                  window.clearTimeout(clickTimerRef.current);
                  scheduleHide(200);
                }, 0);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                window.clearTimeout(clickTimerRef.current);
                suppressLeaveRef.current = true;
                // 右键立即收起「第一条人类消息」浮层，避免它盖住右键菜单。
                scheduleHide(0);
                data.onConvContextMenu?.(event, node, conv);
              }}
            >
              <span className={`status-dot tone-${meta.tone}`} title={meta.label} />
              <span className="conv-info">
                <span
                  className="conv-title"
                  title={`${conv.title}${
                    memberCount > 1
                      ? ` · ${t('node.childCount', { count: memberCount - 1 })}`
                      : ''
                  } · ${formatActivity(lastActive)}`}
                >
                  {conv.title}
                </span>
                <span className="conv-time">{formatActivity(lastActive)}</span>
              </span>
              {isComplex && (
                <span
                  className="conv-complex-badge"
                  title={t('node.multiCanvasTitle', { count: memberCount })}
                >
                  ◈ {memberCount > 1 ? memberCount : t('node.multiConvBadge')}
                </span>
              )}
              <span className={`conv-cli-badge cli-${convCli.id}`} title={convCli.label}>
                {convCli.short}
              </span>
              <span className="conv-status" style={{ color: meta.color }}>
                {meta.short}
              </span>
              <button
                className="conv-delete nodrag"
                title={t('node.deleteChat')}
                onClick={(event) => {
                  event.stopPropagation();
                  data.onDeleteConversation(conv);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>

      {/* Chat 电路引脚：渲染在 .conv-list 之外，避免被滚动容器裁切。 */}
      {pinConvs.map((conv) => {
        const pinTop = pinTops[conv.id] ?? 0;
        const hasFlow = Boolean(connectedConvIds?.has?.(conv.id));
        const rowClass = hasFlow ? ' is-connected' : '';
        const hoverClass = hoveredConvId === conv.id ? ' is-row-hovered' : '';
        return (
          <React.Fragment key={`pin-${conv.id}`}>
            <Handle
              id={`conv-l:${conv.id}`}
              type="source"
              position={Position.Left}
              className={`conv-pin conv-pin--left${rowClass}${hoverClass}`}
              data-conv-id={conv.id}
              style={{ top: pinTop }}
              title={t('node.pinLeft', { title: conv.title })}
            />
            <Handle
              id={`conv-r:${conv.id}`}
              type="source"
              position={Position.Right}
              className={`conv-pin conv-pin--right${rowClass}${hoverClass}`}
              data-conv-id={conv.id}
              style={{ top: pinTop }}
              title={t('node.pinRight', { title: conv.title })}
            />
          </React.Fragment>
        );
      })}

      <div className="add-conv-bar nodrag">
        <select
          className="cli-select nodrag"
          value={activeCli}
          title={t('node.cliSelectLabel')}
          aria-label={t('node.cliSelectLabel')}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => onSelectCli?.(event.target.value)}
        >
          {CLI_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {cliOptionLabel(option, clis, lang)}
            </option>
          ))}
        </select>
        <button
          className="add-conv nodrag"
          onClick={(event) => {
            event.stopPropagation();
            data.onAddConversation(node.id, activeCli);
          }}
        >
          <span>+</span> {isEn ? 'Chat' : '对话'}
        </button>
      </div>

      <FirstMessageBubble tip={tip} onKeepOpen={keepOpen} onScheduleHide={scheduleHide} />
    </div>
  );
}
