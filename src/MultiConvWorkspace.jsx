import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionLineType,
  ConnectionMode,
  Controls,
  MarkerType,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import { api, CLI_OPTIONS, cliMeta, cliOptionLabel, isValidCliType } from './api.js';
import { useI18n } from './i18n.js';
import { isLive } from './status.js';
import ConvTerminalNode from './ConvTerminalNode.jsx';
import ContextLinkEdge, { resolveLinkFlowState } from './ContextLinkEdge.jsx';
import './MultiConvWorkspace.css';

const NODE_W = 460;
const NODE_H = 320;
// 列间距 = 卡片宽 460 + 200 空档：连线中点的胶囊（约 115px）落在空档里，
// 绝不会压住两侧节点的端口、抢走拖拽指针。
const GRID_GAP_X = 660;
const GRID_GAP_Y = 400;
const DERIVE_GAP_X = 200; // 派生节点与源节点之间的水平空档（默认宽节点即 660 偏移）
const DERIVE_STACK_Y = 360; // 派生落点被占用时向下顺延的步长
const DERIVE_STACK_MARGIN = 40; // 判定纵向「占用」时预留的最小空隙
const DERIVE_MAX_STACK = 40; // 极端情况下的顺延上限，避免死循环
const EMPTY_BOXES = {};
const EMPTY_LINKS = [];
const EMPTY_LOCKS = {};

// 箭头颜色必须与连线状态严格一致（上下文三态 + 流控六态）。
const CONTEXT_MARKER_COLORS = {
  draft: '#e8b45f',
  delivering: '#6aa9f0',
  locked: '#6fcf97',
};
const FLOW_MARKER_COLORS = {
  idle: '#5a6f88',
  armed: '#22d3ee',
  queued: '#f5b841',
  transmitting: '#38f2ff',
  completed: '#34d399',
  blocked: '#f87171',
};

const CONNECTION_LINE_BY_MODE = {
  flow: { stroke: '#22d3ee', strokeWidth: 3 },
  context: { stroke: '#e8b45f', strokeWidth: 3, strokeDasharray: '10 6' },
};

// Vite HMR 会重新执行本模块；nodeTypes / edgeTypes 必须是稳定对象，
// 否则 React Flow 抛 error #002 并清空画布。沿用 Canvas.jsx 的 globalThis 约定。
const nodeTypes = (globalThis.__DEVATLAS_MULTI_NODE_TYPES__ ||= {});
nodeTypes.convTerminal = ConvTerminalNode;
const edgeTypes = (globalThis.__DEVATLAS_MULTI_EDGE_TYPES__ ||= {});
edgeTypes.contextLink = ContextLinkEdge;

function positiveNumber(...values) {
  for (const value of values) {
    const number = Number(value);
    if (Number.isFinite(number) && number > 0) return number;
  }
  return undefined;
}

function defaultBox(index) {
  return {
    x: 80 + (index % 2) * GRID_GAP_X,
    y: 80 + Math.floor(index / 2) * GRID_GAP_Y,
  };
}

/**
 * 按源节点与目标节点的相对坐标挑选最顺眼的端口：
 * 目标在右侧 → 源用右端口、目标用左端口；目标在左侧（例如 B 拉回 A）
 * → 源用左端口、目标用右端口。所有端口都是 type="source"，
 * 在 ConnectionMode.Loose 下任意一侧都能作为落点。
 */
function pickEdgeHandles(sourcePos, targetPos) {
  if (!sourcePos || !targetPos) {
    return { sourceHandle: 'right', targetHandle: 'left' };
  }
  if (Number(sourcePos.x) <= Number(targetPos.x)) {
    return { sourceHandle: 'right', targetHandle: 'left' };
  }
  return { sourceHandle: 'left', targetHandle: 'right' };
}

function MultiConvWorkspaceInner({
  state,
  workspaceId: workspaceIdProp,
  activeNode,
  activeConv,
  clis,
  selectedCli,
  onSelectCli,
  handoffLocks,
  flowState,
  epoch,
  onNotify,
  onStartConv,
  onStopConv,
  onRestartConv,
  onCreateConv,
  onDeliverLinks,
}) {
  const { t, isEn } = useI18n();
  const { screenToFlowPosition, fitView, getNodes } = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [hidden, setHidden] = useState(() => new Set());
  const [pending, setPending] = useState(() => new Set());
  const [menu, setMenu] = useState(null);
  const [editingLink, setEditingLink] = useState(null);
  const [editText, setEditText] = useState('');
  const [savingLink, setSavingLink] = useState(false);
  // 新建连线的默认语义：集成电路流控（90° 实线），可一键切换为上下文超链接。
  const [linkMode, setLinkMode] = useState('flow');
  // 父组件传入的全局选择优先；未接入时用本画布内的本地状态兜底。
  const [localCli, setLocalCli] = useState(() => {
    const convType = typeof activeConv === 'object' ? activeConv?.cliType : null;
    if (isValidCliType(convType)) return convType;
    return isValidCliType(selectedCli) ? selectedCli : 'claude';
  });
  const activeCli = isValidCliType(selectedCli) ? selectedCli : localCli;
  const pickCli = useCallback(
    (value) => {
      if (!isValidCliType(value)) return;
      if (typeof onSelectCli === 'function') onSelectCli(value);
      else setLocalCli(value);
    },
    [onSelectCli]
  );
  const overridesRef = useRef(new Map());
  const didFitRef = useRef(false);
  // 派生锁：同一源对话在派生完成前只接受一次点击，避免连点创建多个子对话。
  const derivingRef = useRef(new Set());

  const lockMap = handoffLocks || EMPTY_LOCKS;
  const linkList = state?.convLinks || EMPTY_LINKS;
  // 兼容调用方传对象（{ id, ... }）或直接传 id 两种写法。
  const activeConvId = typeof activeConv === 'string' ? activeConv : activeConv?.id || null;
  const activeNodeId = typeof activeNode === 'string' ? activeNode : activeNode?.id || null;
  // 每个顶层对话拥有独立的画布空间：workspaceId 即当前打开的顶层对话 id。
  const workspaceId = workspaceIdProp || activeConvId || null;
  const workspaceBoxes =
    (workspaceId && state?.multiCanvas?.workspaces?.[workspaceId]?.nodes) || EMPTY_BOXES;

  const convIndex = useMemo(() => {
    const map = new Map();
    for (const node of state?.nodes || []) {
      for (const conv of node.conversations || []) {
        map.set(conv.id, { conv, node });
      }
    }
    return map;
  }, [state?.nodes]);

  // 本画布归属的连线：显式标记 workspaceId 的连线 + 兼容旧数据的无归属连线。
  const workspaceLinks = useMemo(() => {
    const baseIds = new Set();
    if (workspaceId) baseIds.add(workspaceId);
    for (const entry of convIndex.values()) {
      if (entry.conv.parentConvId === workspaceId) baseIds.add(entry.conv.id);
    }
    for (const convId of Object.keys(workspaceBoxes)) baseIds.add(convId);
    return linkList.filter((link) => {
      if (link.workspaceId === workspaceId) return true;
      return (
        (link.workspaceId == null || link.workspaceId === undefined) &&
        baseIds.has(link.sourceConvId) &&
        baseIds.has(link.targetConvId)
      );
    });
  }, [convIndex, linkList, workspaceBoxes, workspaceId]);

  // 画布上的对话：主对话 A + 归属 A 的子 CC + 显式引入 A 画布的对话 + 本画布连线端点。
  const visibleConvs = useMemo(() => {
    const seen = new Set();
    const result = [];
    const add = (convId, force = false) => {
      if (!convId || seen.has(convId)) return;
      if (!force && hidden.has(convId)) return;
      const entry = convIndex.get(convId);
      if (!entry) return;
      seen.add(convId);
      result.push(entry);
    };

    // 主对话 A 始终存在，不能被“移除”。
    if (workspaceId) add(workspaceId, true);
    for (const entry of convIndex.values()) {
      if (entry.conv.parentConvId === workspaceId) add(entry.conv.id);
    }
    for (const convId of Object.keys(workspaceBoxes)) add(convId);
    for (const link of workspaceLinks) {
      add(link.sourceConvId);
      add(link.targetConvId);
    }
    return result;
  }, [convIndex, hidden, workspaceBoxes, workspaceId, workspaceLinks]);

  const visibleIds = useMemo(
    () => new Set(visibleConvs.map((entry) => entry.conv.id)),
    [visibleConvs]
  );

  // 实时节点坐标：用于按源/目标相对位置为每条连线挑选最顺眼的端口。
  const nodePositionMap = useMemo(() => {
    const map = new Map();
    for (const node of nodes) map.set(node.id, node.position);
    return map;
  }, [nodes]);

  const targetNodeId =
    activeNodeId ||
    (activeConvId ? convIndex.get(activeConvId)?.node?.id : null) ||
    (state?.nodes || [])[0]?.id ||
    null;

  const patchCanvas = useCallback(
    async (patch) => {
      if (!workspaceId) return;
      try {
        if (typeof api.saveMultiCanvas !== 'function') return;
        await api.saveMultiCanvas(workspaceId, patch);
      } catch (error) {
        onNotify?.(error?.message || t('multiconv.layoutFailed'), 'error');
      }
    },
    [onNotify, t, workspaceId]
  );

  const boxOf = useCallback(
    (convId) => {
      const liveNode = getNodes().find((item) => item.id === convId);
      const saved = workspaceBoxes[convId] || {};
      return {
        x: liveNode ? liveNode.position.x : Number.isFinite(Number(saved.x)) ? Number(saved.x) : 80,
        y: liveNode ? liveNode.position.y : Number.isFinite(Number(saved.y)) ? Number(saved.y) : 80,
        width:
          positiveNumber(liveNode?.width, liveNode?.measured?.width, saved.width) || NODE_W,
        height:
          positiveNumber(liveNode?.height, liveNode?.measured?.height, saved.height) || NODE_H,
      };
    },
    [getNodes, workspaceBoxes]
  );

  const createConvAt = useCallback(
    async (nodeId, flow, title = t('multiconv.newChat'), cliType = activeCli) => {
      if (!nodeId) {
        onNotify?.(t('multiconv.noConv'), 'error');
        return null;
      }
      if (typeof onCreateConv !== 'function') {
        onNotify?.(t('multiconv.createApiMissing'), 'error');
        return null;
      }
      try {
        const chosenCli = isValidCliType(cliType) ? cliType : activeCli;
        // 带 parentConvId 归属当前顶层对话，新建的子 CC 只出现在本画布。
        const conv = await onCreateConv(nodeId, title, {
          cliType: chosenCli,
          ...(workspaceId ? { parentConvId: workspaceId } : {}),
        });
        if (!conv?.id) throw new Error(t('multiconv.createFailed'));
        const box = {
          x: Math.round(flow?.x ?? 80),
          y: Math.round(flow?.y ?? 80),
          width: NODE_W,
          height: NODE_H,
        };
        overridesRef.current.set(conv.id, box);
        setHidden((previous) => {
          if (!previous.has(conv.id)) return previous;
          const next = new Set(previous);
          next.delete(conv.id);
          return next;
        });
        await patchCanvas({ [conv.id]: box });
        return conv;
      } catch (error) {
        onNotify?.(error?.message || t('multiconv.createFailed'), 'error');
        return null;
      }
    },
    [activeCli, onCreateConv, onNotify, patchCanvas, t, workspaceId]
  );

  // 计算派生落点：放在源节点右侧；若已被其他节点占用则自动向下顺延，
  // 避免连续派生时多个子对话叠在一起、把自动连线遮住。
  const findFreeDerivePosition = useCallback(
    (anchor) => {
      const anchorX = Number.isFinite(Number(anchor?.x)) ? Number(anchor.x) : 80;
      const anchorY = Number.isFinite(Number(anchor?.y)) ? Number(anchor.y) : 80;
      const anchorWidth = positiveNumber(anchor?.width) || NODE_W;
      const baseX = Math.round(anchorX + anchorWidth + DERIVE_GAP_X);
      const baseY = Math.round(anchorY);
      const occupied = getNodes().map((node) => ({
        x: Number(node.position?.x) || 0,
        y: Number(node.position?.y) || 0,
        width: positiveNumber(node.width, node.measured?.width, node.style?.width) || NODE_W,
        height: positiveNumber(node.height, node.measured?.height, node.style?.height) || NODE_H,
      }));
      const collides = (x, y) =>
        occupied.some(
          (box) =>
            x < box.x + box.width + DERIVE_GAP_X &&
            x + NODE_W > box.x &&
            y < box.y + box.height + DERIVE_STACK_MARGIN &&
            y + NODE_H > box.y
        );
      let x = baseX;
      let y = baseY;
      let steps = 0;
      while (collides(x, y) && steps < DERIVE_MAX_STACK) {
        y += DERIVE_STACK_Y;
        steps += 1;
      }
      return { x, y };
    },
    [getNodes]
  );

  const deriveFrom = useCallback(
    async (sourceConvId, nodeId, anchorBox) => {
      if (!sourceConvId) return;
      if (derivingRef.current.has(sourceConvId)) {
        onNotify?.(t('multiconv.deriveWorking'), 'info');
        return;
      }
      derivingRef.current.add(sourceConvId);
      setPending((previous) => new Set(previous).add(sourceConvId));
      try {
        const anchor = anchorBox || boxOf(sourceConvId);
        const targetBox = findFreeDerivePosition(anchor);
        // 子对话默认沿用源对话的 CLI，源未知时回退到当前下拉选择。
        const sourceCli = convIndex.get(sourceConvId)?.conv?.cliType;
        const conv = await createConvAt(
          nodeId,
          targetBox,
          isEn ? 'Derived Chat' : '衍生对话',
          isValidCliType(sourceCli) ? sourceCli : activeCli
        );
        if (!conv) return;
        try {
          if (typeof api.addConvLink !== 'function') throw new Error(t('multiconv.linkApiMissing'));
          // 立即落盘连线，让新节点与 A → B 草稿连线同帧渲染出来。
          await api.addConvLink({
            sourceConvId,
            targetConvId: conv.id,
            direction: 'forward',
            workspaceId,
          });
          onNotify?.(t('multiconv.deriveDone'), 'ok');
        } catch (error) {
          onNotify?.(
            t('multiconv.linkFailedAfterCreate', {
              error: error?.message || (isEn ? 'Unknown error' : '未知错误'),
            }),
            'error'
          );
        }
      } finally {
        derivingRef.current.delete(sourceConvId);
        setPending((previous) => {
          if (!previous.has(sourceConvId)) return previous;
          const next = new Set(previous);
          next.delete(sourceConvId);
          return next;
        });
      }
    },
    [activeCli, boxOf, convIndex, createConvAt, findFreeDerivePosition, isEn, onNotify, t, workspaceId]
  );

  const runAction = useCallback(
    async (convId, action) => {
      if (typeof action !== 'function') {
        onNotify?.(t('multiconv.terminalApiMissing'), 'error');
        return;
      }
      setPending((previous) => new Set(previous).add(convId));
      try {
        await action(convId);
      } catch (error) {
        onNotify?.(error?.message || t('multiconv.terminalFailed'), 'error');
      } finally {
        setPending((previous) => {
          const next = new Set(previous);
          next.delete(convId);
          return next;
        });
      }
    },
    [onNotify, t]
  );

  const handleSync = useCallback(
    (convId) => {
      if (typeof onDeliverLinks === 'function') {
        return runAction(convId, onDeliverLinks);
      }
      if (typeof api.deliverConvLinks === 'function') {
        return runAction(convId, async (id) => {
          await api.deliverConvLinks(id);
          onNotify?.(t('multiconv.delivered'), 'ok');
        });
      }
      return runAction(convId, null);
    },
    [onDeliverLinks, onNotify, runAction, t]
  );

  const handleRemove = useCallback(
    async (convId) => {
      setHidden((previous) => {
        const next = new Set(previous);
        next.add(convId);
        return next;
      });
      overridesRef.current.delete(convId);
      await patchCanvas({ [convId]: null });
      onNotify?.(t('multiconv.removedFromCanvas'), 'ok');
    },
    [onNotify, patchCanvas, t]
  );

  const handleResize = useCallback(
    async (convId, width, height) => {
      const box = { width: Math.round(width), height: Math.round(height) };
      setNodes((previous) =>
        previous.map((item) =>
          item.id === convId
            ? { ...item, width: box.width, height: box.height, style: { ...item.style, width: box.width, height: box.height } }
            : item
        )
      );
      await patchCanvas({ [convId]: box });
    },
    [patchCanvas, setNodes]
  );

  const handleDeleteLink = useCallback(
    async (linkId) => {
      // 前端防御：已固化（locked）或投递中的连线任何情况下都不允许删除。
      const current = (state?.convLinks || EMPTY_LINKS).find((link) => link.id === linkId);
      if (current && (current.status === 'locked' || current.status === 'delivering')) {
        onNotify?.(
          current.status === 'locked'
            ? t('multiconv.linkLockedDelete')
            : t('multiconv.linkSyncingDelete'),
          'error'
        );
        return;
      }
      try {
        if (typeof api.deleteConvLink !== 'function') throw new Error(t('multiconv.linkApiMissing'));
        await api.deleteConvLink(linkId);
        onNotify?.(t('multiconv.linkDraftDeleted'), 'ok');
      } catch (error) {
        onNotify?.(error?.message || t('multiconv.linkDeleteFailed'), 'error');
      }
    },
    [onNotify, state?.convLinks, t]
  );

  const openLinkEditor = useCallback(
    (link) => {
      if (!link || link.status === 'locked' || link.status === 'delivering') return;
      if (link.kind === 'flow') {
        const state = resolveLinkFlowState(link, flowState);
        // 已送达的 A2A 报告与熔断连线都不可再改。
        if (state === 'completed' || state === 'blocked') return;
      }
      setEditingLink(link);
      setEditText(link.prompt || '');
    },
    [flowState]
  );

  const handleActivateFlow = useCallback(
    async (linkId) => {
      try {
        if (typeof api.activateFlowLink !== 'function') throw new Error(t('multiconv.flowApiMissing'));
        await api.activateFlowLink(linkId);
        onNotify?.(t('multiconv.flowActivated'), 'ok');
      } catch (error) {
        onNotify?.(error?.message || t('multiconv.flowActivateFailed'), 'error');
      }
    },
    [onNotify, t]
  );

  const handleDeactivateFlow = useCallback(
    async (linkId) => {
      try {
        if (typeof api.deactivateFlowLink !== 'function') throw new Error(t('multiconv.flowApiMissing'));
        await api.deactivateFlowLink(linkId);
        onNotify?.(t('multiconv.flowDeactivated'), 'ok');
      } catch (error) {
        onNotify?.(error?.message || t('multiconv.flowDeactivateFailed'), 'error');
      }
    },
    [onNotify, t]
  );

  const handleToggleLinkKind = useCallback(
    async (link, nextKind) => {
      if (!link || !link.id || (nextKind !== 'flow' && nextKind !== 'context')) return;
      if (link.kind === nextKind) return;
      if (link.status === 'locked' || link.status === 'delivering') {
        onNotify?.(
          link.status === 'locked'
            ? t('multiconv.linkLockedSwitch')
            : t('multiconv.linkSyncingSwitch'),
          'error'
        );
        return;
      }
      if (link.kind === 'flow') {
        const state = resolveLinkFlowState(link, flowState);
        if (state !== 'idle') {
          onNotify?.(
            state === 'completed' || state === 'blocked'
              ? t('multiconv.linkTerminalSwitch')
              : t('multiconv.flowBusySwitch'),
            'error'
          );
          return;
        }
      }
      try {
        if (typeof api.updateConvLink !== 'function') throw new Error(t('multiconv.linkApiMissing'));
        await api.updateConvLink(link.id, { kind: nextKind });
        // 弹窗若正编辑同一条连线，同步切换弹窗内的类型文案。
        setEditingLink((previous) =>
          previous && previous.id === link.id ? { ...previous, kind: nextKind } : previous
        );
        onNotify?.(
          nextKind === 'flow'
            ? t('multiconv.switchedToFlow')
            : t('multiconv.switchedToContext'),
          'ok'
        );
      } catch (error) {
        onNotify?.(error?.message || t('multiconv.switchFailed'), 'error');
      }
    },
    [flowState, onNotify, t]
  );

  const handleResumeFlowQueue = useCallback(
    async (convId) => {
      if (!convId) return;
      try {
        if (typeof api.resumeFlowTarget !== 'function') throw new Error(t('multiconv.flowApiMissing'));
        await api.resumeFlowTarget(convId);
        onNotify?.(t('multiconv.queueResumed'), 'ok');
      } catch (error) {
        onNotify?.(error?.message || t('multiconv.queueResumeFailed'), 'error');
      }
    },
    [onNotify, t]
  );

  const saveLinkPrompt = useCallback(async () => {
    if (!editingLink) return;
    setSavingLink(true);
    try {
      if (typeof api.updateConvLink !== 'function') throw new Error(t('multiconv.linkApiMissing'));
      await api.updateConvLink(editingLink.id, { prompt: editText });
      const isFlow = editingLink.kind === 'flow';
      setEditingLink(null);
      setEditText('');
      onNotify?.(isFlow ? t('multiconv.flowSaved') : t('multiconv.handoffSaved'), 'ok');
    } catch (error) {
      onNotify?.(
        error?.message ||
          (editingLink.kind === 'flow'
            ? t('multiconv.flowSaveFailed')
            : t('multiconv.handoffSaveFailed')),
        'error'
      );
    } finally {
      setSavingLink(false);
    }
  }, [editText, editingLink, onNotify, t]);

  const buildNodeData = useCallback(
    (conv, node) => {
      // 只有上下文超链接才显示「同步上下文」按钮；流控连线由 A2A 自动传输。
      const inboundDraftCount = workspaceLinks.filter(
        (link) =>
          link.targetConvId === conv.id &&
          link.status === 'draft' &&
          link.kind !== 'flow'
      ).length;
      const lock = lockMap[conv.id];
      return {
        conv,
        node,
        epoch: epoch || 0,
        live: isLive(conv.status),
        inboundDraftCount,
        // 聊天级 A2A 流控遥测：正在接收 / 队列长度 / 暂停原因 / Hook 只读保护。
        // 兼容两种快照字段：activeByTarget/pausedTargets 与后端实际的 active/paused。
        flowActive: flowState?.activeByTarget?.[conv.id] || flowState?.active?.[conv.id] || null,
        flowQueueCount: flowState?.queues?.[conv.id]?.length || 0,
        flowPaused: flowState?.pausedTargets?.[conv.id] || flowState?.paused?.[conv.id] || null,
        flowGuard: flowState?.guards?.[conv.id] || null,
        onResumeFlowQueue: () => handleResumeFlowQueue(conv.id),
        isHandoffLocked: Boolean(lock?.locked),
        handoffLinkIds: Array.isArray(lock?.linkIds) ? lock.linkIds : [],
        busy: pending.has(conv.id),
        onNotify,
        onStart: () => runAction(conv.id, onStartConv),
        onStop: () => runAction(conv.id, onStopConv),
        onRestart: () => runAction(conv.id, onRestartConv),
        onDerive: () => deriveFrom(conv.id, node.id, boxOf(conv.id)),
        onSync: () => handleSync(conv.id),
        onRemove: () => handleRemove(conv.id),
        onResize: (width, height) => handleResize(conv.id, width, height),
      };
    },
    [
      boxOf,
      deriveFrom,
      epoch,
      flowState,
      handleRemove,
      handleResize,
      handleResumeFlowQueue,
      handleSync,
      lockMap,
      onNotify,
      onRestartConv,
      onStartConv,
      onStopConv,
      pending,
      runAction,
      workspaceLinks,
    ]
  );

  useEffect(() => {
    setNodes((previous) => {
      const previousMap = new Map(previous.map((item) => [item.id, item]));
      return visibleConvs.map(({ conv, node }, index) => {
        const existing = previousMap.get(conv.id);
        const saved = workspaceBoxes[conv.id] || {};
        const fallback = defaultBox(index);
        const override = overridesRef.current.get(conv.id);

        let position;
        if (override) {
          position = { x: override.x, y: override.y };
          if (
            Number.isFinite(Number(saved.x)) &&
            Number.isFinite(Number(saved.y)) &&
            Number(saved.x) === override.x &&
            Number(saved.y) === override.y
          ) {
            // 服务端已经回显这次落点，本地覆盖完成使命。
            overridesRef.current.delete(conv.id);
          }
        } else if (existing) {
          position = existing.position;
        } else if (Number.isFinite(Number(saved.x)) && Number.isFinite(Number(saved.y))) {
          position = { x: Number(saved.x), y: Number(saved.y) };
        } else {
          position = fallback;
        }

        const width =
          positiveNumber(
            existing?.width,
            existing?.style?.width,
            saved.width,
            override?.width
          ) || NODE_W;
        const height =
          positiveNumber(
            existing?.height,
            existing?.style?.height,
            saved.height,
            override?.height
          ) || NODE_H;

        return {
          ...(existing || {}),
          id: conv.id,
          type: 'convTerminal',
          position,
          width,
          height,
          style: { width, height },
          selected: existing?.selected ?? false,
          dragHandle: '.conv-node-head',
          data: buildNodeData(conv, node),
          ...(existing?.measured ? { measured: existing.measured } : {}),
        };
      });
    });
  }, [buildNodeData, setNodes, visibleConvs, workspaceBoxes]);

  useEffect(() => {
    const links = workspaceLinks.filter(
      (link) => visibleIds.has(link.sourceConvId) && visibleIds.has(link.targetConvId)
    );
    const pairs = new Set(links.map((link) => `${link.sourceConvId}→${link.targetConvId}`));
    setEdges(
      links.map((link) => {
        const isFlow = link.kind === 'flow';
        // 箭头在 BOTH 两种连线、所有状态下都必须存在，颜色严格跟随状态。
        const markerColor = isFlow
          ? FLOW_MARKER_COLORS[resolveLinkFlowState(link, flowState)] || FLOW_MARKER_COLORS.idle
          : CONTEXT_MARKER_COLORS[link.status] || CONTEXT_MARKER_COLORS.draft;
        const { sourceHandle, targetHandle } = pickEdgeHandles(
          nodePositionMap.get(link.sourceConvId),
          nodePositionMap.get(link.targetConvId)
        );
        return {
          id: link.id,
          source: link.sourceConvId,
          target: link.targetConvId,
          sourceHandle,
          targetHandle,
          type: 'contextLink',
          deletable: false,
          reconnectable: false,
          data: {
            link,
            status: link.status,
            flowState,
            hasReverse: pairs.has(`${link.targetConvId}→${link.sourceConvId}`),
            onEditLink: openLinkEditor,
            onDeleteLink: handleDeleteLink,
            onActivateFlow: handleActivateFlow,
            onDeactivateFlow: handleDeactivateFlow,
            onToggleKind: handleToggleLinkKind,
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: markerColor,
            width: isFlow ? 18 : 20,
            height: isFlow ? 18 : 20,
          },
        };
      })
    );
  }, [
    flowState,
    handleActivateFlow,
    handleDeactivateFlow,
    handleDeleteLink,
    handleToggleLinkKind,
    nodePositionMap,
    openLinkEditor,
    setEdges,
    visibleIds,
    workspaceLinks,
  ]);

  useEffect(() => {
    if (didFitRef.current || visibleConvs.length === 0) return undefined;
    didFitRef.current = true;
    const raf = requestAnimationFrame(() => {
      fitView({ padding: 0.18, maxZoom: 1, duration: 0 });
    });
    return () => cancelAnimationFrame(raf);
  }, [fitView, visibleConvs.length]);

  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setMenu(null);
    };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  const openPaneMenu = (event) => {
    event.preventDefault();
    const flow = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    setMenu({ x: event.clientX, y: event.clientY, flow, mode: 'root' });
  };

  const handleConnect = useCallback(
    async (connection) => {
      if (!connection?.source || !connection?.target) return;
      if (connection.source === connection.target) {
        onNotify?.(t('multiconv.linkSelf'), 'error');
        return;
      }
      try {
        if (typeof api.addConvLink !== 'function') throw new Error(t('multiconv.linkApiMissing'));
        await api.addConvLink({
          sourceConvId: connection.source,
          targetConvId: connection.target,
          workspaceId,
          kind: linkMode,
        });
        onNotify?.(
          linkMode === 'flow' ? t('multiconv.flowCreated') : t('multiconv.linkCreated'),
          'ok'
        );
      } catch (error) {
        onNotify?.(error?.message || t('multiconv.linkCreateFailed'), 'error');
      }
    },
    [linkMode, onNotify, t, workspaceId]
  );

  const handleNodeDragStop = useCallback(
    (_, node) => {
      patchCanvas({
        [node.id]: {
          x: Math.round(node.position.x),
          y: Math.round(node.position.y),
        },
      });
    },
    [patchCanvas]
  );

  const handleIntroduce = async (conv, flow) => {
    setMenu(null);
    const count = visibleConvs.length;
    const box = {
      x: Math.round((flow?.x ?? 80) + (count % 5) * 44),
      y: Math.round((flow?.y ?? 80) + (count % 4) * 44),
      width: NODE_W,
      height: NODE_H,
    };
    overridesRef.current.set(conv.id, box);
    setHidden((previous) => {
      if (!previous.has(conv.id)) return previous;
      const next = new Set(previous);
      next.delete(conv.id);
      return next;
    });
    await patchCanvas({ [conv.id]: box });
    onNotify?.(t('multiconv.attached', { title: conv.title }), 'ok');
  };

  const handleArrange = () => {
    setMenu(null);
    const patch = {};
    const positions = new Map();
    visibleConvs.forEach((entry, index) => {
      const box = {
        x: 80 + (index % 2) * GRID_GAP_X,
        y: 80 + Math.floor(index / 2) * GRID_GAP_Y,
      };
      patch[entry.conv.id] = box;
      positions.set(entry.conv.id, box);
    });
    positions.forEach((box, convId) => overridesRef.current.set(convId, box));
    setNodes((previous) =>
      previous.map((item) => {
        const box = positions.get(item.id);
        return box ? { ...item, position: { x: box.x, y: box.y } } : item;
      })
    );
    patchCanvas(patch);
    requestAnimationFrame(() => {
      fitView({ padding: 0.18, duration: 420, maxZoom: 1 });
    });
  };

  const handleCreateMenu = () => {
    const flow = menu?.flow || { x: 120, y: 120 };
    setMenu(null);
    createConvAt(targetNodeId, flow, t('multiconv.newChat'), activeCli);
  };

  const handleDeriveMenu = () => {
    setMenu(null);
    if (!activeConvId) {
      onNotify?.(t('multiconv.noActiveConv'), 'error');
      return;
    }
    deriveFrom(activeConvId, targetNodeId, boxOf(activeConvId));
  };

  const introduceGroups = useMemo(() => {
    return (state?.nodes || [])
      .map((node) => ({
        node,
        // 只引入尚未在本画布显示的顶层对话；子 CC 自动跟随所属顶层对话。
        conversations: (node.conversations || []).filter(
          (conv) => !conv.parentConvId && !visibleIds.has(conv.id)
        ),
      }))
      .filter((group) => group.conversations.length > 0);
  }, [state?.nodes, visibleIds]);

  const linkStats = useMemo(() => {
    const stats = {
      draft: 0,
      delivering: 0,
      locked: 0,
      flowIdle: 0,
      flowActive: 0,
      flowQueued: 0,
      flowCompleted: 0,
      flowBlocked: 0,
    };
    for (const link of workspaceLinks) {
      if (!visibleIds.has(link.sourceConvId) || !visibleIds.has(link.targetConvId)) continue;
      if (link.kind === 'flow') {
        const state = resolveLinkFlowState(link, flowState);
        if (state === 'idle') stats.flowIdle += 1;
        else if (state === 'completed') stats.flowCompleted += 1;
        else if (state === 'blocked') stats.flowBlocked += 1;
        else {
          stats.flowActive += 1;
          if (state === 'queued') stats.flowQueued += 1;
        }
      } else if (stats[link.status] !== undefined) {
        stats[link.status] += 1;
      }
    }
    return stats;
  }, [flowState, visibleIds, workspaceLinks]);

  const liveCount = visibleConvs.filter((entry) => isLive(entry.conv.status)).length;
  const editingSource = editingLink ? convIndex.get(editingLink.sourceConvId)?.conv?.title : '';
  const editingTarget = editingLink ? convIndex.get(editingLink.targetConvId)?.conv?.title : '';
  const editingIsFlow = editingLink?.kind === 'flow';

  return (
    <div className="mcw-shell">
      <div className="mcw-flow">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={handleNodeDragStop}
          onPaneContextMenu={openPaneMenu}
          onPaneClick={() => setMenu(null)}
          onConnect={handleConnect}
          connectionMode={ConnectionMode.Loose}
          connectionRadius={44}
          connectionLineType={
            linkMode === 'flow' ? ConnectionLineType.SmoothStep : ConnectionLineType.Bezier
          }
          connectionLineStyle={CONNECTION_LINE_BY_MODE[linkMode] || CONNECTION_LINE_BY_MODE.flow}
          minZoom={0.15}
          maxZoom={2.2}
          deleteKeyCode={null}
          fitView={false}
        >
          <Background variant={BackgroundVariant.Dots} gap={26} size={1.15} color="#263041" />
          <Controls showInteractive={false} position="bottom-left" />
          <Panel position="top-left" className="mcw-hud">
            <span className="mcw-hud-kicker">MULTI CONVERSATION</span>
            <strong className="mcw-hud-title">
              {isEn ? 'Multi-Conv Workspace' : '复杂模式画布'}
            </strong>
            {/* 新连线语义切换：默认集成电路流控，一键切为上下文超链接。 */}
            <div className="mcw-mode-switch" role="tablist" aria-label={t('multiconv.menu.newLinkType')}>
              <button
                type="button"
                role="tab"
                aria-selected={linkMode === 'flow'}
                className={`mcw-mode-btn mcw-mode-btn--flow ${linkMode === 'flow' ? 'is-active' : ''}`}
                title={t('multiconv.cursor.flow')}
                onClick={() => setLinkMode('flow')}
              >
                {isEn ? '⏣ IC Flow Control' : '⏣ 集成电路流控'}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={linkMode === 'context'}
                className={`mcw-mode-btn mcw-mode-btn--context ${linkMode === 'context' ? 'is-active' : ''}`}
                title={t('multiconv.cursor.context')}
                onClick={() => setLinkMode('context')}
              >
                {isEn ? '🔗 Context Hyperlink' : '🔗 上下文超链接'}
              </button>
            </div>
            <span className="mcw-hud-stats">
              <span className="mcw-chip">
                <i style={{ background: '#6fcf97' }} />
                {isEn ? `${liveCount} running` : `${liveCount} 运行`}
              </span>
              <span className="mcw-chip mcw-chip--flow">
                <i style={{ background: '#22d3ee' }} />
                {isEn ? `${linkStats.flowActive} flow armed` : `${linkStats.flowActive} 流控激活`}
              </span>
              <span className="mcw-chip mcw-chip--flow">
                <i style={{ background: '#f5b841' }} />
                {isEn ? `${linkStats.flowQueued} queued` : `${linkStats.flowQueued} 队列`}
              </span>
              <span className="mcw-chip mcw-chip--flow">
                <i style={{ background: '#34d399' }} />
                {isEn ? `${linkStats.flowCompleted} A2A done` : `${linkStats.flowCompleted} A2A 完成`}
              </span>
              <span className="mcw-chip">
                <i style={{ background: '#e8b45f' }} />
                {isEn ? `${linkStats.draft} draft` : `${linkStats.draft} 草稿`}
              </span>
              <span className="mcw-chip">
                <i style={{ background: '#6fcf97' }} />
                {isEn ? `${linkStats.locked} synced` : `${linkStats.locked} 已同步`}
              </span>
            </span>
          </Panel>
          <Panel position="bottom-center" className="mcw-hint-panel">
            {isEn
              ? 'Right-click canvas: New Chat · Derive · Attach · Auto Layout'
              : '右键画布：新建 CC · 派生连线 · 引入已有 · 自动排列'}
          </Panel>
        </ReactFlow>
      </div>

      {visibleConvs.length === 0 && (
        <div className="mcw-empty" aria-hidden="true">
          <div className="mcw-empty-card">
            <span className="mcw-empty-glyph">◈</span>
            <h3>{isEn ? 'Multi-Conv Workspace' : '复杂模式画布'}</h3>
            <p>
              {isEn
                ? 'Right-click the empty canvas to create a new chat, derive from the current chat, or attach an existing chat.'
                : '右键画布空白处，新建 CC 对话、从当前对话派生，或把已有对话引入画布。'}
            </p>
          </div>
        </div>
      )}

      {menu && (
        <div
          className="mcw-menu"
          style={{
            left: Math.min(menu.x, window.innerWidth - 268),
            top: Math.max(10, Math.min(menu.y, window.innerHeight - 300)),
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          {menu.mode === 'introduce' ? (
            <>
              <div className="mcw-menu-head">
                {isEn ? 'Attach Existing Chat to Canvas' : '引入已有对话到画布'}
              </div>
              <div className="mcw-menu-scroll">
                {introduceGroups.length === 0 && (
                  <div className="mcw-menu-empty">
                    {isEn ? 'All chats are already on the canvas' : '所有对话都已经在画布上了'}
                  </div>
                )}
                {introduceGroups.map((group) => (
                  <div key={group.node.id} className="mcw-menu-group">
                    <div className="mcw-menu-group-title">
                      <i style={{ background: group.node.color || '#e8b45f' }} />
                      {group.node.title}
                    </div>
                    {group.conversations.map((conv) => (
                      <button
                        key={conv.id}
                        type="button"
                        className="mcw-menu-item"
                        onClick={() => handleIntroduce(conv, menu.flow)}
                      >
                        <span className={`mcw-menu-dot tone-${isLive(conv.status) ? 'live' : 'idle'}`} />
                        <span className="mcw-menu-item-text">{conv.title}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
              <div className="mcw-menu-sep" />
              <button
                type="button"
                className="mcw-menu-item"
                onClick={() => setMenu({ ...menu, mode: 'root' })}
              >
                {isEn ? '← Back' : '← 返回'}
              </button>
            </>
          ) : (
            <>
              <div className="mcw-menu-head">
                {isEn ? 'Multi-Conv Workspace' : '复杂模式画布'}
              </div>
              <div className="mcw-menu-cli">
                <span className="mcw-menu-cli-label">CLI</span>
                <select
                  className="mcw-cli-select"
                  value={activeCli}
                  title={t('multiconv.cliSelect')}
                  aria-label={t('multiconv.cliSelect')}
                  onMouseDown={(event) => event.stopPropagation()}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => pickCli(event.target.value)}
                >
                  {CLI_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {cliOptionLabel(option, clis)}
                    </option>
                  ))}
                </select>
              </div>
              <button type="button" className="mcw-menu-item" onClick={handleCreateMenu}>
                <span className="mcw-menu-icon">＋</span>{' '}
                {isEn
                  ? `New ${cliMeta(activeCli).short} chat here`
                  : `在此处新建 ${cliMeta(activeCli).short} 对话`}
              </button>
              <button
                type="button"
                className="mcw-menu-item"
                onClick={handleDeriveMenu}
                disabled={!activeConvId}
                title={
                  activeConvId
                    ? t('multiconv.menu.deriveTip')
                    : t('multiconv.noActiveConvShort')
                }
              >
                <span className="mcw-menu-icon">↳</span>{' '}
                {isEn ? 'Derive a child chat and link it' : '从当前对话派生子对话并连线'}
              </button>
              <button
                type="button"
                className="mcw-menu-item"
                onClick={() => setMenu({ ...menu, mode: 'introduce' })}
              >
                <span className="mcw-menu-icon">◈</span>{' '}
                {isEn ? 'Attach Existing Chat' : '引入已有对话到画布'}
              </button>
              <div className="mcw-menu-sep" />
              <button
                type="button"
                className="mcw-menu-item"
                onClick={handleArrange}
                disabled={visibleConvs.length === 0}
              >
                <span className="mcw-menu-icon">⊞</span>{' '}
                {isEn ? 'Auto Layout' : '自动整齐排列'}
              </button>
              <div className="mcw-menu-hint">
                {isEn
                  ? 'Drag from any edge dot of a card to another card to link (bidirectional) · Press ✦ on a draft link to edit its prompt'
                  : '从卡片任意一侧圆点拖到另一个卡片即可连线（双向） · 草稿连线可按 ✦ 编辑提示词'}
              </div>
            </>
          )}
        </div>
      )}

      {editingLink && (
        <div
          className="mcw-modal-backdrop"
          onMouseDown={() => {
            if (!savingLink) setEditingLink(null);
          }}
        >
          <div
            className="mcw-modal"
            onMouseDown={(event) => event.stopPropagation()}
            role="dialog"
            aria-label={
              editingIsFlow ? t('multiconv.edge.flowTitle') : t('multiconv.edge.linkTitle')
            }
          >
            <header className="mcw-modal-head">
              <div>
                <span
                  className={`mcw-modal-kicker ${editingIsFlow ? 'mcw-modal-kicker--flow' : ''}`}
                >
                  {editingIsFlow ? t('multiconv.edge.flow') : t('multiconv.edge.context')}
                </span>
                <h3>
                  {editingIsFlow ? t('multiconv.edge.flowTitle') : t('multiconv.edge.linkTitle')}
                </h3>
              </div>
              <button
                type="button"
                className="mcw-modal-close"
                aria-label={t('common.close')}
                disabled={savingLink}
                onClick={() => setEditingLink(null)}
              >
                ✕
              </button>
            </header>

            <div className="mcw-modal-body">
              <div className="mcw-modal-route">
                <span>{editingSource || t('multiconv.edge.upstream')}</span>
                <i>→</i>
                <span>{editingTarget || t('multiconv.edge.downstream')}</span>
              </div>

              {/* 连线类型切换（仅在可编辑时展示）。 */}
              <div className="mcw-modal-kinds" role="tablist" aria-label={t('multiconv.edge.type')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editingIsFlow}
                  className={`mcw-modal-kind ${editingIsFlow ? 'is-active' : ''}`}
                  disabled={savingLink}
                  title={t('multiconv.edge.switchFlow')}
                  onClick={() => handleToggleLinkKind(editingLink, 'flow')}
                >
                  {isEn ? '⏣ Flow' : '⏣ 流控'}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={!editingIsFlow}
                  className={`mcw-modal-kind mcw-modal-kind--context ${!editingIsFlow ? 'is-active' : ''}`}
                  disabled={savingLink}
                  title={t('multiconv.edge.switchContext')}
                  onClick={() => handleToggleLinkKind(editingLink, 'context')}
                >
                  {isEn ? '🔗 Context' : '🔗 上下文'}
                </button>
              </div>

              <p className="mcw-modal-note">
                {editingIsFlow
                  ? t('multiconv.edge.flowNote')
                  : t('multiconv.edge.contextNote')}
              </p>
              <textarea
                className="mcw-modal-textarea"
                value={editText}
                rows={6}
                spellCheck={false}
                placeholder={
                  editingIsFlow
                    ? t('multiconv.edge.flowPlaceholder')
                    : t('multiconv.edge.contextPlaceholder')
                }
                onChange={(event) => setEditText(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    saveLinkPrompt();
                  }
                }}
              />
            </div>

            <footer className="mcw-modal-foot">
              <span className="mcw-modal-token">
                {editingLink.promptToken ? `Token ${editingLink.promptToken}` : ''}
              </span>
              <span className="mcw-modal-spacer" />
              <button
                type="button"
                className="mcw-btn"
                disabled={savingLink}
                onClick={() => setEditingLink(null)}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className={`mcw-btn primary ${editingIsFlow ? 'mcw-btn--flow' : ''}`}
                disabled={savingLink}
                onClick={saveLinkPrompt}
              >
                {savingLink
                  ? t('multiconv.edge.saving')
                  : editingIsFlow
                    ? t('multiconv.edge.saveFlow')
                    : t('multiconv.edge.savePrompt')}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}

export default function MultiConvWorkspace(props) {
  // 独立实例：避免与外层主图谱 Canvas.jsx 的 React Flow store 冲突。
  return (
    <ReactFlowProvider>
      <MultiConvWorkspaceInner {...props} />
    </ReactFlowProvider>
  );
}
