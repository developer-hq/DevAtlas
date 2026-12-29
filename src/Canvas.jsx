import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionLineType,
  ConnectionMode,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
} from '@xyflow/react';
import NodeCard from './NodeCard.jsx';
import NotificationPanel from './NotificationPanel.jsx';
import { confirmDialog } from './confirm.js';
import TodoList from './TodoList.jsx';
import SchematicFlowEdge, {
  schematicCoreColor,
  schematicWireColor,
} from './SchematicFlowEdge.jsx';
import { resolveLinkFlowState } from './ContextLinkEdge.jsx';
import { isLive } from './status.js';
import { useI18n } from './i18n.js';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';

// React Flow 要求 nodeTypes 的对象身份稳定。Vite HMR 重新执行本模块时，
// 普通 const 会变成新对象并触发 error #002；挂到 globalThis 上复用同一对象，
// 只替换 task 组件引用，热更新后节点不会整体消失。
const nodeTypes = (globalThis.__DEVATLAS_NODE_TYPES__ ||= {});
nodeTypes.task = NodeCard;

// 主画布自定义连线类型同样挂在 globalThis 上复用，避免 HMR 触发 error #002。
const edgeTypes = (globalThis.__DEVATLAS_MAIN_EDGE_TYPES__ ||= {});
edgeTypes.schematicFlow = SchematicFlowEdge;

function ZoomBadge({ onFit }) {
  const { zoom } = useViewport();
  const { t } = useI18n();
  return (
    <div className="zoom-badge">
      <span>{Math.round((zoom || 1) * 100)}%</span>
      <button onClick={onFit} title={t('canvas.fitViewTip')}>
        {t('canvas.fitView')}
      </button>
    </div>
  );
}

export default function Canvas({
  state,
  selectedNodeId,
  activeConvId,
  clis,
  selectedCli,
  onSelectCli,
  onSelectNode,
  onOpenConv,
  onAddConversation,
  onDeleteConversation,
  onExtractContext,
  onSetConvMode,
  busy,
  onRestartConv,
  onStopConv,
  onCreateNode,
  onDeleteNode,
  onDuplicateNode,
  onMoveNode,
  onConnect,
  onDeleteEdge,
  onUpdateEdge,
  flowState,
  masterDispatches,
  onNotify,
  onCreateFlowLink,
  onActivateFlow,
  onDeactivateFlow,
  onUpdateFlowLink,
  onDeleteFlowLink,
  onOpenWorkdoc,
  onOpenGlobalWorkdoc,
  onAIGenerate,
  skillCatalog,
  onOpenSkillPicker,
  onRemoveNodeSkill,
  notifications,
  notifOpen,
  onToggleNotifOpen,
  onOpenNotification,
  onJumpNotification,
  onDismissNotification,
  onClearNotifications,
  todos,
  todoGroups,
  todoOpen,
  onToggleTodoOpen,
  onAddTodo,
  onMoveTodo,
  onToggleTodo,
  onUpdateTodo,
  onDeleteTodo,
  onReorderTodo,
  onClearDoneTodos,
  onAddTodoGroup,
  onRenameTodoGroup,
  onDeleteTodoGroup,
}) {
  const { t, isEn } = useI18n();
  const { screenToFlowPosition, setCenter, setViewport, fitView, getNodes, getViewport } = useReactFlow();
  const [menu, setMenu] = useState(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState(null);
  const [railOpen, setRailOpen] = useState(() => {
    try {
      return localStorage.getItem('devatlas.rail.open') !== '0';
    } catch {
      return true;
    }
  });
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const didRestore = useRef(false);
  // 当前拖拽起点：用于动态切换连线预览（Chat 电路引脚 vs 任务卡上下文）。
  const [connectStart, setConnectStart] = useState(null);
  const connectStartRef = useRef(null);
  const connectHandledRef = useRef(false);
  // 主画布 A2A 流控指令编辑弹窗。
  const [flowEditor, setFlowEditor] = useState(null);
  const [flowPrompt, setFlowPrompt] = useState('');
  const [savingFlow, setSavingFlow] = useState(false);

  const projectName = state.project?.name || 'DevAtlas';

  // 主画布上的顶层对话索引：只有它们拥有 Chat 电路引脚。
  const convIndex = useMemo(() => {
    const map = new Map();
    for (const node of state.nodes || []) {
      for (const conv of node.conversations || []) {
        if (conv.parentConvId) continue;
        map.set(conv.id, { node, conv });
      }
    }
    return map;
  }, [state.nodes]);

  // 已经参与 A2A 流控的对话：引脚会常亮，提示已接线。
  const connectedConvIds = useMemo(() => {
    const set = new Set();
    for (const link of state.convLinks || []) {
      if ((link.kind || 'context') !== 'flow') continue;
      set.add(link.sourceConvId);
      set.add(link.targetConvId);
    }
    return set;
  }, [state.convLinks]);

  const openFlowEditor = useCallback((link) => {
    if (!link) return;
    setFlowEditor(link);
    setFlowPrompt(typeof link.prompt === 'string' ? link.prompt : '');
  }, []);

  const saveFlowPrompt = async () => {
    if (!flowEditor) return;
    setSavingFlow(true);
    const ok = await onUpdateFlowLink?.(flowEditor.id, { prompt: flowPrompt });
    setSavingFlow(false);
    if (ok !== false) setFlowEditor(null);
  };

  const saveViewport = useCallback((viewport) => {
    if (!viewport) return;
    fetch('/api/viewport', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        x: Number(viewport.x) || 0,
        y: Number(viewport.y) || 0,
        zoom: Number(viewport.zoom) || 1,
      }),
      keepalive: true,
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const onHide = () => saveViewport(getViewport());
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [getViewport, saveViewport]);

  const openConvMenu = useCallback((event, node, conv) => {
    event.preventDefault();
    event.stopPropagation();
    onSelectNode(node.id);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      type: 'conv',
      nodeId: node.id,
      convId: conv.id,
    });
  }, [onSelectNode]);

  const activeDispatchCountByNode = useMemo(() => {
    const map = new Map();
    const list = Array.isArray(masterDispatches) ? masterDispatches : state?.dispatches || [];
    for (const item of list) {
      if (!item || !item.targetNodeId) continue;
      if (!['waiting_deps', 'queued', 'starting', 'running', 'awaiting_human'].includes(item.status)) {
        continue;
      }
      map.set(item.targetNodeId, (map.get(item.targetNodeId) || 0) + 1);
    }
    return map;
  }, [masterDispatches, state?.dispatches]);

  const buildNode = useCallback(
    (node) => ({
      id: node.id,
      type: 'task',
      position: { x: node.x || 0, y: node.y || 0 },
      selected: node.id === selectedNodeId,
      data: {
        node,
        activeConvId,
        clis,
        selectedCli,
        onSelectCli,
        onSelectNode,
        onOpenConv,
        onAddConversation,
        onDeleteConversation,
        onDeleteNode,
        onDuplicateNode,
        onOpenWorkdoc,
        onOpenSkillPicker,
        onRemoveNodeSkill,
        skillCatalog,
        onConvContextMenu: openConvMenu,
        connectedConvIds,
        masterDispatchCount: activeDispatchCountByNode.get(node.id) || 0,
      },
      draggable: true,
    }),
    [activeConvId, activeDispatchCountByNode, clis, connectedConvIds, onAddConversation, onDeleteConversation, onDeleteNode, onDuplicateNode, onOpenConv, onOpenSkillPicker, onOpenWorkdoc, onRemoveNodeSkill, onSelectCli, onSelectNode, openConvMenu, selectedCli, selectedNodeId, skillCatalog]
  );

  useEffect(() => {
    setNodes((previous) => {
      const prevMap = new Map(previous.map((node) => [node.id, node]));
      return (state.nodes || []).map((node) => {
        const prev = prevMap.get(node.id);
        const built = buildNode(node);
        if (!prev) return built;
        const prevNode = prev.data?.node;
        const serverMoved =
          prevNode &&
          (Number(prevNode.x) !== Number(node.x) || Number(prevNode.y) !== Number(node.y));
        const position = prev.dragging || !serverMoved ? prev.position : built.position;
        // @xyflow/react v12 resets node visibility to `hidden` and wipes handleBounds / MiniMap
        // whenever `measured` is dropped on a controlled `setNodes` update, and rapid state
        // broadcasts can prevent ResizeObserver from re-firing. Always preserve `prev.measured`.
        return {
          ...prev,
          ...built,
          position,
          ...(prev.measured ? { measured: prev.measured } : {}),
        };
      });
    });
  }, [buildNode, setNodes, state.nodes]);

  // 恢复上次的相机位置；没有保存过才自动适应画布
  useEffect(() => {
    if (didRestore.current || !state.nodes?.length) return undefined;
    const saved = state.viewport;
    if (saved && Number.isFinite(Number(saved.zoom)) && Number(saved.zoom) > 0) {
      didRestore.current = true;
      const raf = requestAnimationFrame(() => {
        setViewport(
          { x: Number(saved.x) || 0, y: Number(saved.y) || 0, zoom: Number(saved.zoom) },
          { duration: 0 }
        );
      });
      return () => cancelAnimationFrame(raf);
    }
    let raf = 0;
    let tries = 0;
    const settle = () => {
      const measured = getNodes();
      const ready =
        measured.length >= state.nodes.length &&
        measured.every((node) => (node.measured?.width || 0) > 0);
      if (!ready && tries < 40) {
        tries += 1;
        raf = requestAnimationFrame(settle);
        return;
      }
      didRestore.current = true;
      fitView({ padding: 0.18, maxZoom: 1, duration: 0 });
    };
    raf = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(raf);
  }, [fitView, getNodes, setViewport, state.nodes, state.viewport]);

  useEffect(() => {
    const live = new Set();
    for (const node of state.nodes || []) {
      if ((node.conversations || []).some((conv) => isLive(conv.status))) live.add(node.id);
    }

    // 任务组上下文连线：永远是虚线 + 闭合箭头，激活/选中只改变颜色与粗细。
    const contextEdges = (state.edges || []).map((edge) => {
      const active = live.has(edge.source) || live.has(edge.target);
      const source = (state.nodes || []).find((node) => node.id === edge.source);
      const target = (state.nodes || []).find((node) => node.id === edge.target);
      let sourceHandle = 'sr';
      let targetHandle = 'tl';
      if (source && target) {
        const dx = target.x - source.x;
        const dy = target.y - source.y;
        if (Math.abs(dy) > Math.abs(dx) * 1.15) {
          sourceHandle = dy >= 0 ? 'sb' : 'st';
          targetHandle = dy >= 0 ? 'tt' : 'tb';
        } else if (dx >= 0) {
          sourceHandle = 'sr';
          targetHandle = 'tl';
        } else {
          sourceHandle = 'sl';
          targetHandle = 'tr';
        }
      }
      const isSelected = edge.id === selectedEdgeId;
      const accent = active || isSelected;
      return {
        ...edge,
        type: 'default',
        sourceHandle,
        targetHandle,
        selected: isSelected,
        reconnectable: true,
        animated: active,
        label: t('canvas.contextLabel'),
        labelStyle: {
          fill: accent ? '#f3d59b' : '#8ea0b5',
          fontSize: 9,
          letterSpacing: '0.08em',
        },
        labelBgStyle: { fill: '#0b1018', fillOpacity: 0.86 },
        labelBgPadding: [5, 2],
        labelBgBorderRadius: 4,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          // 任务组上下文虚线使用更粗大的箭头，保证一眼可见。
          width: 19,
          height: 19,
          color: accent ? '#e8b45f' : '#647896',
        },
        style: {
          stroke: accent ? '#e8b45f' : '#647896',
          strokeWidth: accent ? 2.8 : 2.2,
          // 上下文连线永远是虚线：不能随激活状态变成实线。
          strokeDasharray: '10 6',
        },
      };
    });

    // 主画布 Chat → Chat A2A 流控连线：纯 90° 电路图实线。
    const flowLinks = [];
    for (const link of state.convLinks || []) {
      if ((link.kind || 'context') !== 'flow') continue;
      const sourceEntry = convIndex.get(link.sourceConvId);
      const targetEntry = convIndex.get(link.targetConvId);
      if (!sourceEntry || !targetEntry) continue;
      if (sourceEntry.conv.cliType === 'shell' || targetEntry.conv.cliType === 'shell') continue;
      flowLinks.push({
        link,
        sourceNodeId: sourceEntry.node.id,
        targetNodeId: targetEntry.node.id,
        sourceNode: sourceEntry.node,
        targetNode: targetEntry.node,
        laneIndex: flowLinks.length,
      });
    }

    const flowEdges = flowLinks.map(({ link, sourceNodeId, targetNodeId, sourceNode, targetNode, laneIndex }) => {
      const sameNode = sourceNodeId === targetNodeId;
      let sourceHandle;
      let targetHandle;
      if (sameNode) {
        sourceHandle = `conv-r:${link.sourceConvId}`;
        targetHandle = `conv-r:${link.targetConvId}`;
      } else {
        const sx = Number(sourceNode?.x) || 0;
        const tx = Number(targetNode?.x) || 0;
        if (tx >= sx + 120) {
          sourceHandle = `conv-r:${link.sourceConvId}`;
          targetHandle = `conv-l:${link.targetConvId}`;
        } else if (sx >= tx + 120) {
          sourceHandle = `conv-l:${link.sourceConvId}`;
          targetHandle = `conv-r:${link.targetConvId}`;
        } else {
          sourceHandle = `conv-r:${link.sourceConvId}`;
          targetHandle = `conv-r:${link.targetConvId}`;
        }
      }
      const flowStatus = resolveLinkFlowState(link, flowState);
      const wireColor = schematicWireColor(link, laneIndex);
      return {
        id: `flow-${link.id}`,
        type: 'schematicFlow',
        source: sourceNodeId,
        target: targetNodeId,
        sourceHandle,
        targetHandle,
        deletable: false,
        reconnectable: false,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 17,
          height: 17,
          color: schematicCoreColor(flowStatus, wireColor),
        },
        data: {
          link,
          flowState: flowStatus,
          laneIndex,
          sameNode,
          wireColor,
          onActivateFlow,
          onDeactivateFlow,
          onEditFlowLink: openFlowEditor,
          onDeleteFlowLink,
        },
      };
    });

    setEdges([...contextEdges, ...flowEdges]);
  }, [
    convIndex,
    flowState,
    onActivateFlow,
    onDeactivateFlow,
    onDeleteFlowLink,
    openFlowEditor,
    selectedEdgeId,
    setEdges,
    state.convLinks,
    state.edges,
    state.nodes,
    t,
  ]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menu]);

  useEffect(() => {
    if (!flowEditor) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !savingFlow) setFlowEditor(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [flowEditor, savingFlow]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) {
        return;
      }
      if (selectedEdgeId) {
        event.preventDefault();
        onDeleteEdge(selectedEdgeId);
        setSelectedEdgeId(null);
        return;
      }
      if (selectedNodeId) {
        const node = (state.nodes || []).find((item) => item.id === selectedNodeId);
        if (!node) return;
        event.preventDefault();
        confirmDialog(t('node.deleteGroupConfirm', { title: node.title })).then((confirmed) => {
          if (confirmed) onDeleteNode(node.id);
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onDeleteEdge, onDeleteNode, selectedEdgeId, selectedNodeId, state.nodes, t]);

  const openPaneMenu = (event) => {
    event.preventDefault();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      flow: screenToFlowPosition({ x: event.clientX, y: event.clientY }),
    });
  };

  const openNodeMenu = (event, node) => {
    event.preventDefault();
    event.stopPropagation();
    // 对话条目的右键菜单优先，避免同样的右键事件再弹出任务组菜单。
    if (event.target?.closest?.('.conv-row')) return;
    onSelectNode(node.id);
    setMenu({ x: event.clientX, y: event.clientY, nodeId: node.id });
  };

  const handleCreate = (flow) => {
    setMenu(null);
    onCreateNode(flow || { x: 120, y: 120 });
  };

  const findNode = (id) => (state.nodes || []).find((node) => node.id === id);
  const findConv = (connId) => {
    for (const node of state.nodes || []) {
      const conv = (node.conversations || []).find((item) => item.id === connId);
      if (conv) return { node, conv };
    }
    return null;
  };

  const menuConvEntry =
    menu?.type === 'conv' && menu.convId ? findConv(menu.convId) : null;
  const menuConvLive = menuConvEntry ? isLive(menuConvEntry.conv.status) : false;
  const menuHeight = menu?.convLinkMode
    ? 560
    : menu?.connectMode
      ? 340
      : menuConvEntry
        ? 390
        : 250;
  const menuNode = menu?.nodeId && !menuConvEntry ? findNode(menu.nodeId) : null;
  const menuEdge = menu?.edgeId ? (state.edges || []).find((edge) => edge.id === menu.edgeId) : null;
  const connectTargets = menuNode
    ? (state.nodes || []).filter(
        (item) =>
          item.id !== menuNode.id &&
          !(state.edges || []).some((edge) => edge.source === menuNode.id && edge.target === item.id)
      )
    : [];
  // 「最近对话」优先取顶层对话，子 CC 已封装在顶层对话内部。
  const menuTopConvs = menuNode
    ? (menuNode.conversations || []).filter((conv) => !conv.parentConvId)
    : [];
  const menuLatestConv = menuTopConvs.length
    ? menuTopConvs[menuTopConvs.length - 1]
    : menuNode
      ? (menuNode.conversations || [])[menuNode.conversations.length - 1] || null
      : null;

  // 右键「拉出 A2A 电路流控连线」的目标对话（按任务卡分组，带颜色圆点）。
  const flowTargetGroups =
    menuConvEntry && menu?.convLinkMode && menuConvEntry.conv.cliType !== 'shell'
      ? (state.nodes || [])
          .map((node) => ({
            node,
            convs: (node.conversations || []).filter(
              (conv) =>
                !conv.parentConvId &&
                conv.cliType !== 'shell' &&
                conv.id !== menuConvEntry.conv.id
            ),
          }))
          .filter((group) => group.convs.length > 0)
      : [];

  const handleConnect = (connection) => {
    // React Flow 已经成功对接任意两个手柄：本次拖拽不再走手动兜底。
    connectHandledRef.current = true;
    if (!connection?.source || !connection?.target) return;
    const readConvId = (handleId) => {
      if (typeof handleId !== 'string' || !handleId.startsWith('conv-')) return null;
      const index = handleId.indexOf(':');
      return index >= 0 ? handleId.slice(index + 1) : null;
    };
    const sourceConvId = readConvId(connection.sourceHandle);
    const targetConvId = readConvId(connection.targetHandle);
    if (sourceConvId && targetConvId) {
      if (sourceConvId === targetConvId) {
        onNotify?.(t('canvas.toast.flowSelf'), 'error');
        return;
      }
      onCreateFlowLink?.(sourceConvId, targetConvId);
      return;
    }
    if (sourceConvId || targetConvId) {
      onNotify?.(t('canvas.toast.flowDropHint'), 'error');
      return;
    }
    // 两端都是任务卡手柄：走原有的任务组上下文虚线连线。
    onConnect(connection.source, connection.target);
  };

  // Chat 电路线只能落在 Chat 引脚上，任务卡上下文线只能落在任务卡手柄上。
  // 否则 React Flow 的「最近手柄 36px 吸附」会把 Chat 线误接到 tl/tr 上。
  const isFlowConnectionAllowed = (connection) => {
    const sourceIsConv = String(connection?.sourceHandle || '').startsWith('conv-');
    const targetIsConv = String(connection?.targetHandle || '').startsWith('conv-');
    return sourceIsConv === targetIsConv;
  };

  const handleConnectStart = (_, params) => {
    connectStartRef.current = params || null;
    connectHandledRef.current = false;
    setConnectStart(params || null);
  };

  /**
   * 手动兜底对接：React Flow 的 36px 手柄吸附半径很挑剔，用户把 Chat 线
   * 拖到目标对话行（而不是 11px 引脚正中）时会直接落空。这里在 onConnectEnd
   * 里按指针坐标继续找：优先 elementsFromPoint 下的 .conv-pin / .conv-row，
   * 找不到再吸附 44px 内最近的 Chat 电路引脚，保证跨卡与同卡 Chat→Chat
   * 拖拽都能 100% 接上。
   */
  const handleConnectEnd = (event) => {
    const start = connectStartRef.current;
    const startHandleId = typeof start?.handleId === 'string' ? start.handleId : '';
    if (!connectHandledRef.current && startHandleId.startsWith('conv-')) {
      const sourceConvId = startHandleId.slice(startHandleId.indexOf(':') + 1);
      const point = event?.changedTouches?.[0] || event || {};
      const clientX = Number(point.clientX);
      const clientY = Number(point.clientY);
      let targetConvId = null;
      if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
        const stack =
          typeof document.elementsFromPoint === 'function'
            ? document.elementsFromPoint(clientX, clientY)
            : [];
        for (const element of stack) {
          const pin = element?.closest?.('.conv-pin[data-conv-id]');
          if (pin) {
            targetConvId = pin.getAttribute('data-conv-id');
            break;
          }
          const row = element?.closest?.('.conv-row[data-conv-id]');
          if (row && row.getAttribute('data-conv-cli') !== 'shell') {
            targetConvId = row.getAttribute('data-conv-id');
            break;
          }
        }
        if (!targetConvId) {
          // 指针不在任何对话行上：吸附 44px 内最近的 Chat 电路引脚。
          let bestDistance = 44;
          document.querySelectorAll('.conv-pin[data-conv-id]').forEach((pin) => {
            const rect = pin.getBoundingClientRect();
            const distance = Math.hypot(
              rect.left + rect.width / 2 - clientX,
              rect.top + rect.height / 2 - clientY
            );
            if (distance <= bestDistance) {
              bestDistance = distance;
              targetConvId = pin.getAttribute('data-conv-id');
            }
          });
        }
      }
      if (targetConvId && targetConvId !== sourceConvId) {
        onCreateFlowLink?.(sourceConvId, targetConvId);
      }
    }
    connectStartRef.current = null;
    connectHandledRef.current = false;
    setConnectStart(null);
  };

  const draggingConvPin =
    typeof connectStart?.handleId === 'string' && connectStart.handleId.startsWith('conv-');

  return (
    <div className="canvas-shell">
      <div className={`canvas-stage${draggingConvPin ? ' is-wiring-conv' : ''}`}>
        <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        connectionMode={ConnectionMode.Loose}
        connectionLineType={draggingConvPin ? ConnectionLineType.Step : ConnectionLineType.Bezier}
        connectionLineStyle={
          draggingConvPin
            ? { stroke: '#22d3ee', strokeWidth: 2.6, strokeLinejoin: 'miter' }
            : { stroke: '#e8b45f', strokeWidth: 2.6, strokeDasharray: '10 6' }
        }
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={(_, node) => {
          setSelectedEdgeId(null);
          onSelectNode(node.id);
        }}
        onPaneClick={() => {
          onSelectNode(null);
          setSelectedEdgeId(null);
          setMenu(null);
        }}
        onEdgeClick={(_, edge) => {
          // 电路流控连线由胶囊上的按钮管理，不参与任务组虚线的选中/删除逻辑。
          setSelectedEdgeId(edge.type === 'schematicFlow' ? null : edge.id);
          setMenu(null);
        }}
        onPaneContextMenu={openPaneMenu}
        onNodeContextMenu={openNodeMenu}
        onEdgeContextMenu={(event, edge) => {
          event.preventDefault();
          if (edge.type === 'schematicFlow') return;
          setMenu({ x: event.clientX, y: event.clientY, edgeId: edge.id });
        }}
        onNodeDragStop={(_, node) => onMoveNode(node.id, node.position)}
        onConnect={handleConnect}
        onConnectStart={handleConnectStart}
        onConnectEnd={handleConnectEnd}
        isValidConnection={isFlowConnectionAllowed}
        onReconnect={(oldEdge, connection) => {
          if (!connection?.source || !connection?.target) return;
          if (connection.source === connection.target) return;
          onUpdateEdge(oldEdge.id, connection.source, connection.target);
        }}
        edgesReconnectable
        connectionRadius={36}
        minZoom={0.2}
        maxZoom={2}
        deleteKeyCode={null}
        onMoveEnd={(_, viewport) => saveViewport(viewport)}
      >
        <Background variant={BackgroundVariant.Dots} gap={28} size={1.2} color="#263041" />
        <Controls showInteractive={false} position="bottom-left" />
        <MiniMap
          pannable
          zoomable
          position="bottom-right"
          maskColor="rgba(7, 10, 15, 0.82)"
          nodeColor={(node) => `${node.data?.node?.color || '#8b9bb4'}d9`}
          nodeStrokeColor="#0a0c10"
          nodeStrokeWidth={2}
          nodeBorderRadius={2}
          style={{ width: 210, height: 132 }}
        />
        <Panel position="bottom-left" className="canvas-zoom-panel">
          <ZoomBadge onFit={() => fitView({ padding: 0.25, duration: 500 })} />
        </Panel>
        </ReactFlow>
      </div>

      <aside className="group-rail">
        <section className={`rail-card rail-map ${railOpen ? '' : 'is-collapsed'}`}>
          <button
            className="rail-head rail-toggle"
            onClick={() => {
              setRailOpen((value) => {
                const next = !value;
                try {
                  localStorage.setItem('devatlas.rail.open', next ? '1' : '0');
                } catch {}
                return next;
              });
            }}
            title={railOpen ? t('sidebar.collapseRail') : t('sidebar.expandRail')}
          >
            <span className="rail-head-text">
              <span className="rail-kicker">{t('sidebar.projectMap')}</span>
              <strong>{projectName}</strong>
            </span>
            <span className="rail-chevron">{railOpen ? '▾' : '▸'}</span>
          </button>
          {railOpen && (
            <>
              <div className="rail-list">
                {(state.nodes || []).map((node) => {
                  const conversations = node.conversations || [];
                  const live = conversations.filter((conv) => isLive(conv.status)).length;
                  const waiting = conversations.filter((conv) => conv.status === 'waiting').length;
                  return (
                    <button
                      key={node.id}
                      className={`rail-item ${node.id === selectedNodeId ? 'is-active' : ''}`}
                      onClick={() => {
                        onSelectNode(node.id);
                        setCenter(node.x + 140, node.y + 130, { zoom: 1.05, duration: 520 });
                      }}
                    >
                      <span className="rail-dot" style={{ background: node.color }} />
                      <span className="rail-title">{node.title}</span>
                      <span className={`rail-count ${live ? 'is-live' : ''}`}>
                        {live ? `${live}▶` : conversations.length}
                      </span>
                      {waiting > 0 && (
                        <span className="rail-wait" title={t('sidebar.waitingCount', { count: waiting })}>
                          !
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="rail-legend">
                <span>
                  <i className="legend-dot running" /> {t('sidebar.legendRunning')}
                </span>
                <span>
                  <i className="legend-dot waiting" /> {t('sidebar.legendWaiting')}
                </span>
                <span>
                  <i className="legend-dot idle" /> {t('sidebar.legendIdle')}
                </span>
              </div>
              <div className="rail-hint">{t('sidebar.rightClickHint')}</div>
            </>
          )}
        </section>
        <NotificationPanel
          notifications={notifications}
          open={notifOpen}
          onToggleOpen={onToggleNotifOpen}
          onOpen={onOpenNotification}
          onJump={onJumpNotification}
          onDismiss={onDismissNotification}
          onClear={onClearNotifications}
        />
        <TodoList
          todos={todos}
          groups={todoGroups}
          open={todoOpen}
          onToggleOpen={onToggleTodoOpen}
          onAdd={onAddTodo}
          onMoveTodo={onMoveTodo}
          onToggle={onToggleTodo}
          onUpdate={onUpdateTodo}
          onDelete={onDeleteTodo}
          onReorder={onReorderTodo}
          onClearDone={onClearDoneTodos}
          onAddGroup={onAddTodoGroup}
          onRenameGroup={onRenameTodoGroup}
          onDeleteGroup={onDeleteTodoGroup}
        />
      </aside>

      {(state.nodes || []).length === 0 && (
        <div className="canvas-empty">
          <p>{t('sidebar.canvasEmpty')}</p>
          <button onClick={() => handleCreate({ x: 200, y: 160 })}>{t('sidebar.createFirstGroup')}</button>
        </div>
      )}

      {menu && (
        <div
          className="context-menu"
          style={{
            left: Math.min(menu.x, window.innerWidth - 226),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - menuHeight)),
          }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {menuConvEntry ? (
            menu.convLinkMode ? (
              <>
                <div className="context-head context-conv-head">
                  <strong>{isEn ? '⏣ A2A Flow Control' : '⏣ A2A 电路流控'}</strong>
                  <span>{t('canvas.menu.connectTo', { title: menuConvEntry.conv.title })}</span>
                </div>
                <div className="context-hint">{t('canvas.menu.selectTarget')}</div>
                {flowTargetGroups.length === 0 && (
                  <div className="context-empty">{t('sidebar.noTarget')}</div>
                )}
                {flowTargetGroups.map((group) => (
                  <div key={group.node.id} className="context-conv-group">
                    <div className="context-conv-group-head">
                      <span className="context-dot" style={{ background: group.node.color }} />
                      {group.node.title}
                    </div>
                    {group.convs.map((conv) => (
                      <button
                        key={conv.id}
                        onClick={() => {
                          setMenu(null);
                          onCreateFlowLink?.(menuConvEntry.conv.id, conv.id);
                        }}
                      >
                        <span className="context-dot" style={{ background: group.node.color }} />
                        {conv.title}
                      </button>
                    ))}
                  </div>
                ))}
                <div className="context-sep" />
                <button onClick={() => setMenu({ ...menu, convLinkMode: false })}>{t('canvas.menu.back')}</button>
              </>
            ) : (
            <>
              <div className="context-head context-conv-head">
                <strong title={menuConvEntry.conv.title}>{menuConvEntry.conv.title}</strong>
                <span>
                  session {menuConvEntry.conv.sessionId?.slice(0, 8) || '—'}
                </span>
              </div>
              <button
                className="accent"
                onClick={() => {
                  setMenu(null);
                  onExtractContext?.(menuConvEntry.conv.id);
                }}
              >
                {t('node.menu.extractContext')}
              </button>
              <button
                onClick={() => {
                  setMenu(null);
                  onOpenConv(menuConvEntry.node.id, menuConvEntry.conv.id);
                }}
              >
                {t('node.menu.openTerminal')}
              </button>
              <button
                onClick={async () => {
                  setMenu(null);
                  await onSetConvMode?.(menuConvEntry.conv.id, 'multi');
                  onOpenConv(menuConvEntry.node.id, menuConvEntry.conv.id);
                }}
              >
                {t('node.menu.openMultiCanvas')}
              </button>
              {menuConvEntry.conv.cliType !== 'shell' && (
                <button
                  className="accent"
                  title={t('node.menu.flowLinkTip')}
                  onClick={() => setMenu({ ...menu, convLinkMode: true })}
                >
                  {t('node.menu.flowLink')}
                </button>
              )}
              <div className="context-sep" />
              <button
                disabled={busy}
                title={
                  menuConvLive
                    ? t('node.menu.restartChatTip')
                    : t('node.menu.startOrRestartChatTip')
                }
                onClick={() => {
                  setMenu(null);
                  onRestartConv?.(menuConvEntry.conv.id);
                }}
              >
                {t('node.menu.restartChat')}
              </button>
              <button
                disabled={busy || !menuConvLive || menuConvEntry.conv.status === 'stopping'}
                title={
                  menuConvLive
                    ? t('node.menu.stopChatTip')
                    : t('node.menu.stopChatDisabledTip')
                }
                onClick={() => {
                  setMenu(null);
                  onStopConv?.(menuConvEntry.conv.id);
                }}
              >
                {t('node.menu.stopChat')}
              </button>
              <div className="context-sep" />
              <button
                className="danger"
                onClick={async () => {
                  setMenu(null);
                  const conv = menuConvEntry.conv;
                  const childCount = (state.nodes || []).reduce(
                    (sum, node) =>
                      sum +
                      (node.conversations || []).filter(
                        (item) => item.parentConvId === conv.id
                      ).length,
                    0
                  );
                  const extra =
                    childCount > 0 ? t('node.deleteChatConfirmExtra', { count: childCount }) : '';
                  if (await confirmDialog(t('node.deleteChatConfirm', { title: conv.title, extra }))) {
                    onDeleteConversation(conv);
                  }
                }}
              >
                {t('node.deleteChat')}
              </button>
              <div className="context-hint">
                {t('node.menu.extractHint', { key: MOD_KEY })}
              </div>
            </>
            )
          ) : menuNode ? (
            menu.connectMode ? (
              <>
                <div className="context-head" style={{ color: menuNode.color }}>
                  {t('canvas.menu.connectTo', { title: menuNode.title })}
                </div>
                {connectTargets.length === 0 && (
                  <div className="context-empty">{t('canvas.menu.noConnectTargets')}</div>
                )}
                {connectTargets.map((target) => (
                  <button
                    key={target.id}
                    onClick={() => {
                      setMenu(null);
                      onConnect(menuNode.id, target.id);
                    }}
                  >
                    <span className="context-dot" style={{ background: target.color }} />
                    {target.title}
                  </button>
                ))}
                <div className="context-sep" />
                <button onClick={() => setMenu({ ...menu, connectMode: false })}>{t('canvas.menu.back')}</button>
              </>
            ) : (
              <>
                <div className="context-head" style={{ color: menuNode.color }}>
                  {menuNode.title}
                </div>
                <button
                  onClick={() => {
                    setMenu(null);
                    onAddConversation(menuNode.id, selectedCli);
                  }}
                >
                  {t('node.menu.newChat')}
                </button>
                {menuLatestConv && (
                  <>
                    <button
                      onClick={() => {
                        setMenu(null);
                        onOpenConv(menuNode.id, menuLatestConv.id);
                      }}
                    >
                      {t('node.menu.openLatest')}
                    </button>
                    <button
                      className="accent"
                      onClick={() => {
                        setMenu(null);
                        onExtractContext?.(menuLatestConv.id);
                      }}
                    >
                      {t('node.menu.extractLatest')}
                    </button>
                  </>
                )}
                <button onClick={() => setMenu({ ...menu, connectMode: true })}>
                  {t('node.menu.linkToGroup')}
                </button>
                <button
                  onClick={() => {
                    setMenu(null);
                    onSelectNode(menuNode.id);
                  }}
                >
                  {t('node.menu.viewGroup')}
                </button>
                <button
                  onClick={() => {
                    setMenu(null);
                    onOpenWorkdoc?.(menuNode.id);
                  }}
                >
                  {t('node.menu.openWorkdoc')}
                </button>
                <button
                  className="accent"
                  onClick={() => {
                    setMenu(null);
                    onOpenSkillPicker?.(menuNode.id);
                  }}
                >
                  {isEn ? '🧩 Configure Card Skills' : '🧩 配置本卡加载 Skills'}
                </button>
                <button
                  onClick={() => {
                    setMenu(null);
                    onDuplicateNode?.(menuNode.id);
                  }}
                >
                  {t('node.menu.copyGroup')} <kbd>{`${MOD_KEY}C`}</kbd>
                </button>
                <div className="context-sep" />
                <button
                  className="danger"
                  onClick={async () => {
                    setMenu(null);
                    if (await confirmDialog(t('node.deleteGroupConfirmShort', { title: menuNode.title }))) {
                      onDeleteNode(menuNode.id);
                    }
                  }}
                >
                  {t('node.deleteGroup')}
                </button>
                <div className="context-hint">{t('node.menu.dragHint')}</div>
              </>
            )
          ) : menuEdge ? (
            <>
              <div className="context-head">{t('canvas.menu.edgeTitle')}</div>
              <div className="context-sub">
                {findNode(menuEdge.source)?.title || '?'} → {findNode(menuEdge.target)?.title || '?'}
              </div>
              <div className="context-hint">{t('canvas.menu.edgeHint')}</div>
              <button
                onClick={() => {
                  setMenu(null);
                  onUpdateEdge(menuEdge.id, menuEdge.target, menuEdge.source);
                }}
              >
                {t('canvas.menu.reverseEdge')}
              </button>
              <button
                className="danger"
                onClick={() => {
                  setMenu(null);
                  onDeleteEdge(menuEdge.id);
                }}
              >
                {t('canvas.menu.deleteEdge')}
              </button>
              <div className="context-hint">{t('canvas.menu.edgeDragHint')}</div>
            </>
          ) : (
            <>
              <div className="context-head">{t('canvas.menu.title')}</div>
              <button onClick={() => handleCreate(menu.flow)}>+ {t('canvas.menu.newGroup')}</button>
              <button
                className="accent"
                onClick={() => {
                  setMenu(null);
                  onAIGenerate?.();
                }}
              >
                ✦ {t('canvas.menu.aiGenerate')}
              </button>
              <button onClick={() => fitView({ padding: 0.25, duration: 500 })}>
                {t('canvas.menu.fitView')}
              </button>
              <button
                onClick={() => {
                  setMenu(null);
                  onOpenGlobalWorkdoc?.();
                }}
              >
                ▤ {t('canvas.menu.openGlobalWorkdoc')}
              </button>
              <div className="context-hint">{t('canvas.menu.hint')}</div>
            </>
          )}
        </div>
      )}

      {flowEditor && (
        <div
          className="mcw-modal-backdrop"
          onMouseDown={() => {
            if (!savingFlow) setFlowEditor(null);
          }}
        >
          <div
            className="mcw-modal"
            role="dialog"
            aria-label={t('canvas.flow.title')}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="mcw-modal-head">
              <div>
                <span className="mcw-modal-kicker mcw-modal-kicker--flow">
                  {t('canvas.flow.kicker')}
                </span>
                <h3>{t('canvas.flow.title')}</h3>
              </div>
              <button
                type="button"
                className="mcw-modal-close"
                aria-label={t('common.close')}
                disabled={savingFlow}
                onClick={() => setFlowEditor(null)}
              >
                ✕
              </button>
            </header>
            <div className="mcw-modal-body">
              <div className="mcw-modal-route">
                <span>
                  {convIndex.get(flowEditor.sourceConvId)?.conv.title || t('canvas.flow.upstream')}
                </span>
                <i>→</i>
                <span>
                  {convIndex.get(flowEditor.targetConvId)?.conv.title || t('canvas.flow.downstream')}
                </span>
              </div>
              <p className="mcw-modal-note">{t('canvas.flow.note')}</p>
              <textarea
                className="mcw-modal-textarea"
                value={flowPrompt}
                rows={6}
                spellCheck={false}
                placeholder={t('canvas.flow.placeholder')}
                onChange={(event) => setFlowPrompt(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    saveFlowPrompt();
                  }
                }}
              />
            </div>
            <footer className="mcw-modal-foot">
              <span className="mcw-modal-token" />
              <span className="mcw-modal-spacer" />
              <button
                type="button"
                className="mcw-btn"
                disabled={savingFlow}
                onClick={() => setFlowEditor(null)}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="mcw-btn primary mcw-btn--flow"
                disabled={savingFlow}
                onClick={saveFlowPrompt}
              >
                {savingFlow ? t('canvas.flow.saving') : t('canvas.flow.save')}
              </button>
            </footer>
          </div>
        </div>
      )}

      <div className="canvas-legend">
        {t('canvas.footerStats', {
          groups: (state.nodes || []).length,
          chats: (state.nodes || []).reduce(
            (sum, node) => sum + (node.conversations?.length || 0),
            0
          ),
          running: [...(state.nodes || [])].reduce(
            (sum, node) =>
              sum + (node.conversations || []).filter((conv) => isLive(conv.status)).length,
            0
          ),
        })}
      </div>
    </div>
  );
}

