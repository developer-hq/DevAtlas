const crypto = require('crypto');

/**
 * DevAtlas Global Master Chat 控制器。
 *
 * 负责两件事：
 *  1. 汇总整个活动工作区的结构化快照（getOverview），供全局主 Chat 规划。
 *  2. 执行全局变更动作（executeAction），并在「人类审批模式」下把每次变更
 *     交给右侧栏的审批卡由人类 Approve / Reject（submitAction）。
 *
 * 该模块不直接依赖 PTY / HTTP，所有持久化与广播都通过注入的 store / broadcast。
 */

const MAX_APPROVALS = 60;
const DEFAULT_TIMEOUT_MS = 120000;
const MIN_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 300000;

const SUPPORTED_ACTIONS = new Set([
  'sync-pipeline',
  'create-node',
  'update-node',
  'delete-node',
  'create-edge',
  'delete-edge',
  'create-chat',
  'delete-chat',
  'create-flow',
  'activate-flow',
  'delete-flow',
  'update-global-workdoc',
  'update-task-workdoc',
  'add-todo',
  'toggle-todo',
  'delete-todo',
  'update-project-skills',
  // SuperAgent 主控 -> 分控自动派发动作
  'dispatch-task',
  'dispatch-batch',
  'steer-worker',
  'cancel-dispatch',
  'retry-dispatch',
]);

const DISPATCH_ACTIONS = new Set([
  'sync-pipeline',
  'dispatch-task',
  'dispatch-batch',
  'steer-worker',
  'cancel-dispatch',
  'retry-dispatch',
]);

const LIST_ACTIONS = [
  'sync-pipeline',
  'create-node',
  'update-node',
  'delete-node',
  'create-edge',
  'delete-edge',
  'create-chat',
  'delete-chat',
  'create-flow',
  'activate-flow',
  'delete-flow',
  'update-global-workdoc',
  'update-task-workdoc',
  'add-todo',
  'toggle-todo',
  'delete-todo',
  'update-project-skills',
  'dispatch-task',
  'dispatch-batch',
  'steer-worker',
  'cancel-dispatch',
  'retry-dispatch',
];

function badInput(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function requireValue(value, message) {
  const text = value == null ? '' : String(value).trim();
  if (!text) throw badInput(message);
  return text;
}

function bytesOf(text) {
  return Buffer.byteLength(String(text == null ? '' : text), 'utf8');
}

function createMasterController({ store, workdoc, flow, dispatcher, broadcast, onStateChange } = {}) {
  // 最新在前，最多保留 60 条；waiters 仅保存等待人类决定的 Promise。
  const approvals = [];
  const waiters = new Map();

  function safeBroadcast(message) {
    try {
      if (typeof broadcast === 'function') broadcast(message);
    } catch (error) {
      console.error('[master] broadcast failed:', error.message);
    }
  }

  function broadcastApprovals() {
    safeBroadcast({ type: 'master-approvals', approvals: listApprovals() });
  }

  function sanitizeApproval(item) {
    if (!item) return null;
    return {
      id: item.id,
      action: item.action,
      summary: item.summary,
      payload: item.payload,
      status: item.status,
      createdAt: item.createdAt,
      resolvedAt: item.resolvedAt,
      result: item.result,
      error: item.error,
      reason: item.reason,
    };
  }

  function listApprovals() {
    const copies = approvals.map(sanitizeApproval);
    copies.sort(
      (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
    );
    // 稳定排序：pending 永远排在最前面。
    copies.sort(
      (a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1)
    );
    return copies;
  }

  function remember(item) {
    approvals.push(item);
    while (approvals.length > MAX_APPROVALS) approvals.shift();
  }

  function findApproval(id) {
    const value = String(id == null ? '' : id);
    return approvals.find((item) => item.id === value) || null;
  }

  // ---------------- 工作区概览 ----------------

  function workdocFileFor(node) {
    try {
      return workdoc.fileFor(node) || '';
    } catch {
      return '';
    }
  }

  function getOverview() {
    const state = store.get();
    const project = state.project || {};
    const masterChat = store.getMasterChat();
    let globalWorkdocFile = '';
    try {
      globalWorkdocFile = workdoc.ensureGlobalSync();
    } catch {
      globalWorkdocFile = '';
    }
    return {
      project: {
        name: project.name || '',
        root: project.root || '',
        pinnedSkills: Array.isArray(project.pinnedSkills) ? project.pinnedSkills : [],
      },
      globalWorkdocFile,
      masterChat: masterChat
        ? {
            id: masterChat.id,
            cliType: masterChat.cliType,
            requireApproval: masterChat.requireApproval !== false,
            autoDispatch: masterChat.autoDispatch !== false,
            autoReport: masterChat.autoReport !== false,
            interruptOnReport: masterChat.interruptOnReport !== false,
            status: masterChat.status,
          }
        : null,
      resultQueue:
        dispatcher && typeof dispatcher.listQueue === 'function'
          ? dispatcher.listQueue({ state: 'unconsumed' })
          : {
              counts: { total: 0, pending: 0, notified: 0, unconsumed: 0, claimed: 0, dismissed: 0 },
              items: [],
            },
      dispatches: dispatcher
        ? dispatcher.getSummary({ status: 'all' })
        : {
            counts: {
              total: (state.dispatches || []).length,
              active: 0,
              awaitingHuman: 0,
              completed: 0,
              failed: 0,
              pendingMasterReports: 0,
            },
            dispatches: (state.dispatches || []).slice(0, 20),
          },
      nodes: (state.nodes || []).map((node) => ({
        id: node.id,
        title: node.title,
        subtitle: node.subtitle || '',
        color: node.color || '',
        cwd: node.cwd || '',
        x: node.x,
        y: node.y,
        skills: Array.isArray(node.skills) ? node.skills : [],
        taskCard: node.taskCard || {},
        workdocFile: workdocFileFor(node),
        conversations: (node.conversations || []).map((conv) => ({
          id: conv.id,
          title: conv.title,
          cliType: conv.cliType,
          status: conv.status,
          parentConvId: conv.parentConvId || null,
        })),
      })),
      edges: state.edges || [],
      convLinks: state.convLinks || [],
      todos: state.todos || [],
      todoGroups: state.todoGroups || [],
    };
  }

  // ---------------- 全局动作执行 ----------------

  async function executeAction(action, payload = {}) {
    const name = String(action || '').trim();
    if (!SUPPORTED_ACTIONS.has(name)) {
      throw badInput(`Unsupported action: ${name || '(empty)'}`);
    }
    const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    let result;

    switch (name) {
      case 'sync-pipeline': {
        // 一步原子更新画布任务组卡片 + 重连整体 Pipeline 依赖边 +（可选）立即批量派发分控执行。
        const nodeSpecs = Array.isArray(p.nodes) ? p.nodes : [];
        const edgeSpecs = Array.isArray(p.edges) ? p.edges : [];
        const removeNodeIds = Array.isArray(p.removeNodeIds) ? p.removeNodeIds : [];
        const removeEdgeIds = Array.isArray(p.removeEdgeIds) ? p.removeEdgeIds : [];
        const dispatchSpecs = Array.isArray(p.dispatches) ? p.dispatches : [];

        const nodeIdByKey = {};
        const createdNodes = [];
        const updatedNodes = [];
        const removedNodes = [];

        for (const rawId of removeNodeIds) {
          const nid = String(rawId || '').trim();
          if (!nid) continue;
          if (store.deleteNode(nid)) removedNodes.push(nid);
        }

        const existingNodes = () => store.get().nodes || [];
        let maxX = existingNodes().reduce((m, n) => Math.max(m, Number(n.x) || 0), -340);

        for (let i = 0; i < nodeSpecs.length; i += 1) {
          const spec = nodeSpecs[i];
          if (!spec || typeof spec !== 'object') continue;
          const byId = spec.nodeId
            ? existingNodes().find((n) => n.id === String(spec.nodeId).trim())
            : null;
          const byTitle =
            !byId && spec.title
              ? existingNodes().find(
                  (n) => String(n.title || '').trim().toLowerCase() === String(spec.title).trim().toLowerCase()
                )
              : null;
          const target = byId || byTitle;
          let saved = null;
          if (target) {
            const patch = {};
            if (typeof spec.title === 'string' && spec.title.trim()) patch.title = spec.title.trim();
            if (typeof spec.subtitle === 'string') patch.subtitle = spec.subtitle;
            if (typeof spec.color === 'string' && spec.color.trim()) patch.color = spec.color.trim();
            if (typeof spec.cwd === 'string') patch.cwd = spec.cwd;
            if (Number.isFinite(Number(spec.x))) patch.x = Number(spec.x);
            if (Number.isFinite(Number(spec.y))) patch.y = Number(spec.y);
            if (Array.isArray(spec.skills)) patch.skills = spec.skills;
            if (spec.taskCard && typeof spec.taskCard === 'object') {
              patch.taskCard = { ...(target.taskCard || {}), ...spec.taskCard };
            }
            saved = store.updateNode(target.id, patch) || target;
            updatedNodes.push({ id: saved.id, title: saved.title });
          } else {
            maxX += 340;
            const node = store.addNode({
              title: String(spec.title || spec.key || `Stage ${i + 1}`).trim(),
              subtitle: typeof spec.subtitle === 'string' ? spec.subtitle : '',
              color: typeof spec.color === 'string' ? spec.color : undefined,
              cwd: typeof spec.cwd === 'string' ? spec.cwd : '',
              x: Number.isFinite(Number(spec.x)) ? Number(spec.x) : maxX,
              y: Number.isFinite(Number(spec.y)) ? Number(spec.y) : (i % 2) * 30,
              taskCard: spec.taskCard && typeof spec.taskCard === 'object' ? spec.taskCard : null,
              skills: Array.isArray(spec.skills) ? spec.skills : [],
            });
            if (!node) continue;
            saved = node;
            if (spec.taskCard && typeof spec.taskCard === 'object') {
              saved = store.updateNode(node.id, { taskCard: spec.taskCard }) || saved;
            }
            if (Array.isArray(spec.skills) && spec.skills.length) {
              saved = store.updateNode(node.id, { skills: spec.skills }) || saved;
            }
            createdNodes.push({ id: saved.id, title: saved.title });
          }
          if (saved) {
            if (spec.key) nodeIdByKey[String(spec.key).trim()] = saved.id;
            if (spec.title) nodeIdByKey[String(spec.title).trim().toLowerCase()] = saved.id;
            nodeIdByKey[saved.id] = saved.id;
          }
        }

        const resolveNodeRef = (ref) => {
          const s = String(ref || '').trim();
          if (!s) return '';
          if (nodeIdByKey[s]) return nodeIdByKey[s];
          if (nodeIdByKey[s.toLowerCase()]) return nodeIdByKey[s.toLowerCase()];
          const hit = existingNodes().find(
            (n) => n.id === s || String(n.title || '').trim().toLowerCase() === s.toLowerCase()
          );
          return hit ? hit.id : '';
        };

        let nextEdges = (store.get().edges || []).filter(
          (e) => !removeEdgeIds.includes(e.id)
        );
        const createdEdges = [];
        for (const edge of edgeSpecs) {
          if (!edge || typeof edge !== 'object') continue;
          const src = resolveNodeRef(edge.source);
          const dst = resolveNodeRef(edge.target);
          if (!src || !dst || src === dst) continue;
          if (!nextEdges.some((e) => e.source === src && e.target === dst)) {
            nextEdges.push({ source: src, target: dst });
            createdEdges.push({ source: src, target: dst });
          }
        }
        if (edgeSpecs.length || removeEdgeIds.length) {
          store.setEdges(nextEdges);
        }

        store.saveNow();
        safeBroadcast({ type: 'state', state: store.get() });

        let batchResult = null;
        if (dispatchSpecs.length && dispatcher && typeof dispatcher.dispatchBatch === 'function') {
          const normalizedTasks = dispatchSpecs.map((t) => {
            const resolvedNodeId = resolveNodeRef(t.nodeId || t.nodeKey || t.nodeTitle || '');
            return {
              ...t,
              ...(resolvedNodeId ? { nodeId: resolvedNodeId } : {}),
            };
          });
          batchResult = await dispatcher.dispatchBatch({
            autoReport: p.autoReport !== false,
            tasks: normalizedTasks,
          });
        }

        result = {
          createdNodes,
          updatedNodes,
          removedNodes,
          createdEdges,
          nodeIdByKey,
          dispatches: batchResult,
        };
        break;
      }
      case 'create-node': {
        const node = store.addNode({
          title: p.title,
          subtitle: p.subtitle,
          color: p.color,
          cwd: p.cwd,
          x: p.x,
          y: p.y,
          taskCard: p.taskCard && typeof p.taskCard === 'object' ? p.taskCard : null,
          skills: Array.isArray(p.skills) ? p.skills : [],
        });
        if (!node) throw badInput('Failed to create node');
        let saved = node;
        if (p.taskCard && typeof p.taskCard === 'object') {
          saved = store.updateNode(node.id, { taskCard: p.taskCard }) || node;
        }
        if (Array.isArray(p.skills) && p.skills.length) {
          saved = store.updateNode(node.id, { skills: p.skills }) || saved;
        }
        result = { node: saved };
        break;
      }
      case 'update-node': {
        const nodeId = requireValue(p.nodeId, 'nodeId is required');
        const patch = p.patch && typeof p.patch === 'object' ? p.patch : {};
        const node = store.updateNode(nodeId, patch);
        if (!node) throw badInput(`Node not found: ${nodeId}`);
        result = { node };
        break;
      }
      case 'delete-node': {
        const nodeId = requireValue(p.nodeId, 'nodeId is required');
        const removed = store.deleteNode(nodeId);
        if (!removed) throw badInput(`Node not found: ${nodeId}`);
        result = { deleted: nodeId };
        break;
      }
      case 'create-edge': {
        const source = requireValue(p.source, 'source is required');
        const target = requireValue(p.target, 'target is required');
        if (source === target) throw badInput('An edge cannot connect a node to itself');
        const nodeIds = new Set((store.get().nodes || []).map((node) => node.id));
        if (!nodeIds.has(source) || !nodeIds.has(target)) {
          throw badInput('Source or target node does not exist');
        }
        const edges = store.setEdges([...(store.get().edges || []), { source, target }]);
        const created = edges.find((edge) => edge.source === source && edge.target === target);
        if (!created) throw badInput('Failed to create edge');
        result = { edge: created };
        break;
      }
      case 'delete-edge': {
        const edgeId = requireValue(p.edgeId, 'edgeId is required');
        store.setEdges((store.get().edges || []).filter((edge) => edge.id !== edgeId));
        result = { deleted: edgeId };
        break;
      }
      case 'create-chat': {
        const nodeId = requireValue(p.nodeId, 'nodeId is required');
        const conv = store.addConversation(nodeId, p.title, {
          cliType: p.cliType || undefined,
        });
        if (!conv) throw badInput(`Node not found: ${nodeId}`);
        result = { conv };
        break;
      }
      case 'delete-chat': {
        const convId = requireValue(p.convId, 'convId is required');
        const removed = store.deleteConversation(convId);
        if (!removed) throw badInput(`Conversation not found: ${convId}`);
        result = { deleted: convId };
        break;
      }
      case 'create-flow': {
        const sourceConvId = requireValue(p.sourceConvId, 'sourceConvId is required');
        const targetConvId = requireValue(p.targetConvId, 'targetConvId is required');
        const link = store.addConvLink({
          sourceConvId,
          targetConvId,
          prompt: typeof p.instruction === 'string' ? p.instruction : '',
          kind: 'flow',
        });
        if (!link) throw badInput('Failed to create flow link');
        let activated = false;
        if (p.autoActivate) {
          const activation = flow.activateLink(link.id);
          if (!activation.ok) {
            const error = badInput(activation.error || 'Failed to activate flow link');
            error.status = activation.status || 400;
            throw error;
          }
          activated = true;
        }
        result = { link: store.findConvLink(link.id) || link, activated };
        break;
      }
      case 'activate-flow': {
        const linkId = requireValue(p.linkId, 'linkId is required');
        const activation = flow.activateLink(linkId);
        if (!activation.ok) {
          const error = badInput(activation.error || 'Failed to activate flow link');
          error.status = activation.status || 409;
          throw error;
        }
        result = { link: activation.link || store.findConvLink(linkId) };
        break;
      }
      case 'delete-flow': {
        const linkId = requireValue(p.linkId, 'linkId is required');
        const removed = store.deleteConvLink(linkId);
        if (!removed) throw badInput(`Flow link not found: ${linkId}`);
        result = { deleted: linkId };
        break;
      }
      case 'update-global-workdoc': {
        const mode = p.mode === 'append' ? 'append' : 'replace';
        let content = typeof p.content === 'string' ? p.content : String(p.content ?? '');
        if (mode === 'append') {
          const existing = workdoc.readGlobal().content || '';
          content = `${existing.replace(/\s+$/, '')}\n\n${content.trim()}`;
        }
        const written = await workdoc.replaceGlobal(content);
        result = { file: written.path, bytes: bytesOf(written.content) };
        break;
      }
      case 'update-task-workdoc': {
        const nodeId = requireValue(p.nodeId, 'nodeId is required');
        const node = store.findNode(nodeId);
        if (!node) throw badInput(`Node not found: ${nodeId}`);
        const mode = p.mode === 'append' ? 'append' : 'replace';
        let content = typeof p.content === 'string' ? p.content : String(p.content ?? '');
        if (mode === 'append') {
          const existing = workdoc.read(node).content || '';
          content = `${existing.replace(/\s+$/, '')}\n\n${content.trim()}`;
        }
        const written = await workdoc.replaceContent(node, content);
        result = {
          nodeId,
          file: written.path,
          bytes: bytesOf(written.content),
        };
        break;
      }
      case 'add-todo': {
        const todo = store.addTodo(p.text, p.groupId);
        if (!todo) throw badInput('Failed to add todo (empty text or missing group)');
        result = { todo };
        break;
      }
      case 'toggle-todo': {
        const todoId = requireValue(p.todoId, 'todoId is required');
        const todo = store.updateTodo(todoId, { done: Boolean(p.done) });
        if (!todo) throw badInput(`Todo not found: ${todoId}`);
        result = { todo };
        break;
      }
      case 'delete-todo': {
        const todoId = requireValue(p.todoId, 'todoId is required');
        const removed = store.deleteTodo(todoId);
        if (!removed) throw badInput(`Todo not found: ${todoId}`);
        result = { deleted: todoId };
        break;
      }
      case 'update-project-skills': {
        const pinnedSkills = store.setProjectSkills(
          Array.isArray(p.skills) ? p.skills : []
        );
        result = { pinnedSkills };
        break;
      }
      case 'dispatch-task': {
        if (!dispatcher) throw badInput('SuperAgent dispatcher is not available');
        result = dispatcher.dispatchTask(p);
        break;
      }
      case 'dispatch-batch': {
        if (!dispatcher) throw badInput('SuperAgent dispatcher is not available');
        result = dispatcher.dispatchBatch(p);
        break;
      }
      case 'steer-worker': {
        if (!dispatcher) throw badInput('SuperAgent dispatcher is not available');
        result = await dispatcher.steerWorker(p);
        break;
      }
      case 'cancel-dispatch': {
        if (!dispatcher) throw badInput('SuperAgent dispatcher is not available');
        const dispatchId = requireValue(p.dispatchId || p.id, 'dispatchId is required');
        const cancelled = dispatcher.cancelDispatch(dispatchId, p.reason);
        if (!cancelled.ok) {
          const error = badInput(cancelled.error || 'Failed to cancel dispatch');
          error.status = cancelled.status || 409;
          throw error;
        }
        result = { dispatch: cancelled.dispatch };
        break;
      }
      case 'retry-dispatch': {
        if (!dispatcher) throw badInput('SuperAgent dispatcher is not available');
        const dispatchId = requireValue(p.dispatchId || p.id, 'dispatchId is required');
        const retried = dispatcher.retryDispatch(dispatchId);
        if (!retried.ok) {
          const error = badInput(retried.error || 'Failed to retry dispatch');
          error.status = retried.status || 409;
          throw error;
        }
        result = { dispatch: retried.dispatch };
        break;
      }
      default:
        throw badInput(`Unsupported action: ${name}`);
    }

    store.saveNow();
    safeBroadcast({ type: 'state', state: store.get() });
    if (typeof onStateChange === 'function') {
      try {
        onStateChange(store.get());
      } catch {}
    }
    return result;
  }

  // ---------------- 人类审批门禁 ----------------

  function resolveWaiter(id, value) {
    const waiter = waiters.get(id);
    if (!waiter) return;
    waiters.delete(id);
    if (waiter.timer) clearTimeout(waiter.timer);
    try {
      waiter.resolve(value);
    } catch {}
  }

  async function submitAction(options = {}) {
    const action = String(options.action || '').trim();
    if (!SUPPORTED_ACTIONS.has(action)) {
      throw badInput(
        `Unsupported action: ${action || '(empty)'}. Supported: ${LIST_ACTIONS.join(', ')}`
      );
    }
    const payload =
      options.payload && typeof options.payload === 'object' && !Array.isArray(options.payload)
        ? options.payload
        : {};
    const summary = String(options.summary || action);
    const wait = options.wait !== false;
    const masterChat = store.getMasterChat();
    const requireApproval = masterChat?.requireApproval !== false;
    const autoDispatch = masterChat?.autoDispatch !== false;
    // SuperAgent 自动派发开启时，派发/直通/取消/重试分控任务自动放行，
    // 而删除节点/修改结构等全局写操作仍严格遵守人类审批门禁。
    const shouldAutoApprove = !requireApproval || (DISPATCH_ACTIONS.has(action) && autoDispatch);

    if (shouldAutoApprove) {
      const createdAt = new Date().toISOString();
      const item = {
        id: crypto.randomUUID(),
        action,
        summary,
        payload,
        status: 'auto_approved',
        createdAt,
        resolvedAt: createdAt,
        result: null,
        error: null,
        reason: null,
      };
      try {
        item.result = await executeAction(action, payload);
      } catch (error) {
        item.status = 'failed';
        item.error = error.message || String(error);
      }
      remember(item);
      broadcastApprovals();
      return {
        ok: item.status === 'auto_approved',
        approved: true,
        autoApproved: true,
        approval: sanitizeApproval(item),
        result: item.result,
        error: item.error,
      };
    }

    const item = {
      id: crypto.randomUUID(),
      action,
      summary,
      payload,
      status: 'pending',
      createdAt: new Date().toISOString(),
      resolvedAt: null,
      result: null,
      error: null,
      reason: null,
    };
    remember(item);
    broadcastApprovals();

    if (!wait) {
      return { ok: true, pending: true, approval: sanitizeApproval(item) };
    }

    const timeoutMs = Math.min(
      Math.max(Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS),
      MAX_TIMEOUT_MS
    );
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (item.status !== 'pending') return;
        item.status = 'timed_out';
        item.resolvedAt = new Date().toISOString();
        waiters.delete(item.id);
        broadcastApprovals();
        resolve({
          ok: false,
          approved: false,
          timedOut: true,
          approval: sanitizeApproval(item),
        });
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      waiters.set(item.id, { resolve, timer });
    });
  }

  async function approve(id) {
    const item = findApproval(id);
    if (!item) return { ok: false, status: 404, error: 'Approval not found' };
    if (item.status !== 'pending') {
      return { ok: false, status: 409, error: `Approval is already ${item.status}` };
    }
    if (item.resolving) {
      return { ok: false, status: 409, error: 'Approval is already being processed' };
    }
    item.resolving = true;

    let result = null;
    let error = null;
    try {
      result = await executeAction(item.action, item.payload);
      item.status = 'approved';
    } catch (caught) {
      item.status = 'failed';
      error = caught.message || String(caught);
    }
    item.resolving = false;
    item.resolvedAt = new Date().toISOString();
    item.result = result;
    item.error = error;

    resolveWaiter(item.id, {
      ok: !error,
      approved: !error,
      rejected: false,
      approval: sanitizeApproval(item),
      result,
      error,
    });
    broadcastApprovals();
    safeBroadcast({ type: 'state', state: store.get() });
    if (/flow/.test(item.action)) {
      try {
        safeBroadcast({ type: 'flow-state', flowState: flow.getFlowSnapshot() });
      } catch {}
    }
    return { ok: !error, approval: sanitizeApproval(item), result, error };
  }

  function reject(id, reason = '') {
    const item = findApproval(id);
    if (!item) return { ok: false, status: 404, error: 'Approval not found' };
    if (item.status !== 'pending') {
      return { ok: false, status: 409, error: `Approval is already ${item.status}` };
    }
    item.status = 'rejected';
    item.resolvedAt = new Date().toISOString();
    item.reason = String(reason || '');
    resolveWaiter(item.id, {
      ok: false,
      approved: false,
      rejected: true,
      approval: sanitizeApproval(item),
      reason: item.reason,
    });
    broadcastApprovals();
    return { ok: true, approval: sanitizeApproval(item) };
  }

  function clearResolved() {
    for (let i = approvals.length - 1; i >= 0; i -= 1) {
      if (approvals[i].status !== 'pending') approvals.splice(i, 1);
    }
    broadcastApprovals();
  }

  function resetAll(reason = 'workspace_switched') {
    for (const item of approvals) {
      if (item.status !== 'pending') continue;
      item.status = 'rejected';
      item.resolvedAt = new Date().toISOString();
      item.reason = String(reason || '');
      resolveWaiter(item.id, {
        ok: false,
        approved: false,
        rejected: true,
        approval: sanitizeApproval(item),
        reason: item.reason,
      });
    }
    approvals.length = 0;
    broadcastApprovals();
  }

  return {
    listApprovals,
    broadcastApprovals,
    getOverview,
    executeAction,
    submitAction,
    approve,
    reject,
    clearResolved,
    resetAll,
    supportedActions: LIST_ACTIONS,
  };
}

module.exports = {
  createMasterController,
  SUPPORTED_ACTIONS,
  DISPATCH_ACTIONS,
  LIST_ACTIONS,
};
