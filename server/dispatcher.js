'use strict';

/**
 * DevAtlas SuperAgent Auto-Dispatch Engine (Router -> Worker).
 *
 * 借鉴 DeepSeek Super-agent 架构设计（Router-Worker 双层解耦 + 事件驱动异步闭环
 * + 内联摘要/落盘回溯 + 独立 Watchdog 看门狗）：
 *
 *  1. 主控（Master Chat / Router）：只负责全局规划、拆解与汇总，通过 dispatch-task /
 *     dispatch-batch / steer-worker 自动把具体任务派发给分控 Worker，无需人工切窗口贴提示词。
 *  2. 分控（Task Group Worker PTY）：在各自任务组的 cwd、挂载 Skills 与工作文档中隔离执行；
 *     支持复用空闲分控或按需派生全新一次性分控（freshWorker），跨分控真并行、同分控严格串行。
 *  3. DAG 依赖编排：支持 batch 内局部 key 或已有 dispatchId 声明 dependsOn；上游全部完成后
 *     自动携带上游结果摘要与落盘路径唤醒下游分控；上游失败则自动级联熔断下游为 blocked。
 *  4. 事件驱动异步回传（Fast/Slow Path）：分控完成 / 提问 / 失败 / 超时时，先以零 LLM 成本
 *     的 Fast Path 落盘完整结果（Spill-to-Storage）并更新任务状态，再把精简内联摘要投入主控
 *     收件箱（Coalesced Inbox），等主控处于空闲等待态时一次性回传唤醒主控。
 *  5. 外部 Watchdog 看门狗：独立定时器持续巡检卡死超时、意外退出进程与待投递主控收件箱。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const MIN_TIMEOUT_MS = 30 * 1000;
const MAX_TIMEOUT_MS = 30 * 60 * 1000;
const READY_TIMEOUT_MS = 20000;
const READY_POLL_MS = 80;
const WATCHDOG_INTERVAL_MS = 3000;
const MASTER_COALESCE_MS = 500;
const INTERRUPT_SETTLE_MS = 450;
const INTERRUPT_COOLDOWN_MS = 3000;
const HOOK_GRACE_MS = 1400;
const TAKE_GRACE_MS = 2000;
const MIN_TURN_AGE_MS = 250;
const MAX_BATCH_SIZE = 20;
const HOOK_CAPABLE_CLIS = new Set(['claude', 'agy']);

const LIVE_PTY = ['waiting', 'running', 'starting'];
const TERMINAL_GONE = ['exited', 'stopped', 'stopping'];
const ACTIVE_STATUSES = new Set(['waiting_deps', 'queued', 'starting', 'running']);
const TERMINAL_FAILURE_STATUSES = new Set(['failed', 'timed_out', 'cancelled', 'blocked', 'interrupted']);
const RETRYABLE_STATUSES = new Set(['failed', 'timed_out', 'cancelled', 'blocked', 'interrupted']);

const NEED_HUMAN_RE =
  /请.*确认|请.*指示|需要.*确认|向人类提问|请问您|你希望我|需要人工|please confirm|need (?:your )?confirmation|should i|would you like|let me know how|waiting for your (?:input|confirmation)/i;

function asId(value) {
  return String(value == null ? '' : value).trim();
}

function nowIso() {
  return new Date().toISOString();
}

function badInput(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function makeSnippet(text, max = 260) {
  const clean = String(text || '')
    .replace(/```[a-zA-Z0-9_+.-]*/g, ' ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[`*~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function isShellConv(conv) {
  return String((conv && conv.cliType) || '').trim().toLowerCase() === 'shell';
}

function clampTimeout(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(num)));
}

function createDispatcher(options = {}) {
  const {
    store: storeOption,
    pty: ptyOption,
    registry: registryOption,
    flow = null,
    handoff = null,
    workdoc = null,
    notifications = null,
    timeline = null,
    broadcast = null,
    onSettled = null,
    watchdogIntervalMs = WATCHDOG_INTERVAL_MS,
    readyTimeoutMs = READY_TIMEOUT_MS,
    masterFlushDelayMs = MASTER_COALESCE_MS,
    interruptSettleMs = INTERRUPT_SETTLE_MS,
    interruptCooldownMs = INTERRUPT_COOLDOWN_MS,
    hookGraceMs = HOOK_GRACE_MS,
    takeGraceMs = TAKE_GRACE_MS,
    minTurnAgeMs = MIN_TURN_AGE_MS,
  } = options || {};

  const storeRef = storeOption || require('./store');
  let registryRef = registryOption;
  if (!registryRef) {
    try {
      registryRef = require('./cli/registry').registry;
    } catch {
      registryRef = null;
    }
  }
  const ptyRef = ptyOption || {
    statusOf: () => 'idle',
    start: () => {
      throw new Error('PTY 未注入');
    },
    input: () => false,
    snapshot: () => ({ data: '' }),
    getSession: () => null,
    resolveCwd: () => {
      try {
        return storeRef.get().project.root || '';
      } catch {
        return '';
      }
    },
  };

  const MASTER_CONV_ID = storeRef.MASTER_CONV_ID || 'master-chat';

  // 运行态内存表（持久化真源在 store.dispatches / store.dispatchQueue 与 data/dispatches/*.json）
  const activeByConv = new Map(); // convId -> { dispatchId, startedAt, injectedAt, timer, idleCheckTimer }
  const queuesByConv = new Map(); // convId -> dispatchId[]
  const fallbackQueue = []; // 仅供不带 storeRef.listDispatchQueue 的轻量单元测试兜底
  let fallbackSeq = 0;
  let masterFlushTimer = null;
  let watchdogTimer = null;
  let notifyingMaster = false;
  let lastInterruptAt = 0;
  let lastTakeAt = 0;
  let firstPendingAt = 0;

  function hasActiveDispatch(convId) {
    const id = asId(convId);
    if (!id) return false;
    if (activeByConv.has(id)) return true;
    return listDispatches().some(
      (d) => d && d.targetConvId === id && (d.status === 'running' || d.status === 'starting')
    );
  }

  function notifySettled() {
    if (typeof onSettled !== 'function') return;
    try {
      onSettled();
    } catch {}
  }

  // ---------------- 工具函数 ----------------

  function isEnglish() {
    try {
      return typeof storeRef.getLanguage === 'function' && storeRef.getLanguage(storeRef.get()) === 'en';
    } catch {
      return false;
    }
  }

  function pick(en, zh) {
    return isEnglish() ? en : zh;
  }

  function getDataDir() {
    if (storeRef.DATA_DIR) return storeRef.DATA_DIR;
    try {
      return path.join(storeRef.ROOT || process.cwd(), 'data');
    } catch {
      return path.join(process.cwd(), 'data');
    }
  }

  function dispatchDir() {
    return path.join(getDataDir(), 'dispatches');
  }

  function dispatchFilePath(dispatchId) {
    return path.join(dispatchDir(), `${asId(dispatchId)}.json`);
  }

  function safeBroadcast(message) {
    if (typeof broadcast !== 'function') return;
    try {
      broadcast(message);
    } catch (error) {
      console.error('[dispatcher] broadcast failed:', error.message);
    }
  }

  function saveStore() {
    try {
      if (typeof storeRef.saveNow === 'function') storeRef.saveNow();
      else if (typeof storeRef.saveSoon === 'function') storeRef.saveSoon();
    } catch (error) {
      console.error('[dispatcher] save failed:', error.message);
    }
  }

  function listDispatches() {
    try {
      return typeof storeRef.listDispatches === 'function' ? storeRef.listDispatches() || [] : [];
    } catch {
      return [];
    }
  }

  function findDispatch(id) {
    const value = asId(id);
    if (!value) return null;
    try {
      return typeof storeRef.findDispatch === 'function'
        ? storeRef.findDispatch(value)
        : listDispatches().find((item) => item.id === value) || null;
    } catch {
      return null;
    }
  }

  function broadcastDispatches({ withState = false } = {}) {
    if (withState) {
      try {
        safeBroadcast({ type: 'state', state: storeRef.get() });
      } catch {}
    }
    safeBroadcast({
      type: 'master-dispatches',
      dispatches: listDispatches(),
    });
  }

  function providerFor(conv) {
    if (!conv || !registryRef || typeof registryRef.get !== 'function') return null;
    try {
      return registryRef.get(conv.cliType) || null;
    } catch {
      return null;
    }
  }

  function resolveCwd(node) {
    if (!node) return '';
    try {
      if (typeof ptyRef.resolveCwd === 'function') return ptyRef.resolveCwd(node) || '';
    } catch {}
    try {
      return storeRef.get().project.root || '';
    } catch {
      return '';
    }
  }

  function safeStatusOf(convId) {
    try {
      return typeof ptyRef.statusOf === 'function' ? ptyRef.statusOf(convId) : 'idle';
    } catch {
      return 'idle';
    }
  }

  function isPtyBusy(convId) {
    const status = safeStatusOf(convId);
    return status === 'running' || status === 'starting';
  }

  function isHandoffLocked(convId) {
    if (!handoff || typeof handoff.getLockedState !== 'function') return false;
    try {
      const locks = handoff.getLockedState() || {};
      return Boolean(locks[convId] && locks[convId].locked);
    } catch {
      return false;
    }
  }

  function isFlowBusy(convId) {
    if (!flow || typeof flow.isConvBusy !== 'function') return false;
    try {
      return Boolean(flow.isConvBusy(convId));
    } catch {
      return false;
    }
  }

  function transcriptFileFor(convId) {
    const found = storeRef.findConversation ? storeRef.findConversation(convId) : null;
    if (!found || !found.conv) return '';
    const provider = providerFor(found.conv);
    if (!provider || typeof provider.sessionFile !== 'function') return '';
    if (!found.conv.sessionId && typeof ptyRef.tryBindSession === 'function') {
      try {
        ptyRef.tryBindSession(convId);
      } catch {}
    }
    const fresh = storeRef.findConversation ? storeRef.findConversation(convId) : found;
    try {
      return provider.sessionFile(resolveCwd(fresh.node), fresh.conv.sessionId) || '';
    } catch {
      return '';
    }
  }

  function readLatestTurn(convId, maxChars = 10000) {
    const found = storeRef.findConversation ? storeRef.findConversation(convId) : null;
    if (!found || !found.conv) return { found: false, lastUserPrompt: '', lastAssistantMessage: '' };
    const provider = providerFor(found.conv);
    if (!provider || typeof provider.latestTurn !== 'function') {
      return { found: false, lastUserPrompt: '', lastAssistantMessage: '' };
    }
    if (!found.conv.sessionId && typeof ptyRef.tryBindSession === 'function') {
      try {
        ptyRef.tryBindSession(convId);
      } catch {}
    }
    const fresh = storeRef.findConversation ? storeRef.findConversation(convId) : found;
    try {
      if (typeof provider.invalidateSessionCache === 'function') {
        provider.invalidateSessionCache(fresh.conv.sessionId);
      }
      return provider.latestTurn(resolveCwd(fresh.node), fresh.conv.sessionId, maxChars) || {
        found: false,
        lastUserPrompt: '',
        lastAssistantMessage: '',
      };
    } catch {
      return { found: false, lastUserPrompt: '', lastAssistantMessage: '' };
    }
  }

  // ---------------- Spill-to-Storage（落盘完整记录） ----------------

  function writeSpillRecord(dispatch, extra = {}) {
    if (!dispatch || !dispatch.id) return '';
    const file = dispatchFilePath(dispatch.id);
    let existing = {};
    try {
      if (fs.existsSync(file)) {
        existing = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
      }
    } catch {
      existing = {};
    }
    const merged = {
      protocol: 'devatlas-superagent-dispatch/v1',
      ...existing,
      id: dispatch.id,
      batchId: dispatch.batchId || null,
      key: dispatch.key || null,
      token: dispatch.token,
      targetNodeId: dispatch.targetNodeId,
      targetNodeTitle: dispatch.targetNodeTitle,
      targetConvId: dispatch.targetConvId,
      targetConvTitle: dispatch.targetConvTitle,
      targetCliType: dispatch.targetCliType,
      goal: dispatch.goal,
      prompt: dispatch.prompt,
      acceptance: dispatch.acceptance,
      dependsOn: dispatch.dependsOn || [],
      status: dispatch.status,
      createdAt: dispatch.createdAt,
      dispatchedAt: dispatch.dispatchedAt,
      completedAt: dispatch.completedAt,
      reportedAt: dispatch.reportedAt,
      summarySnippet: dispatch.summarySnippet,
      error: dispatch.error,
      transcriptFile: dispatch.transcriptFile || existing.transcriptFile || '',
      awaitingHuman: Boolean(dispatch.awaitingHuman),
      retryCount: dispatch.retryCount || 0,
      ...extra,
      updatedAt: nowIso(),
    };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(merged, null, 2), 'utf8');
      return file;
    } catch (error) {
      console.error('[dispatcher] spill write failed:', error.message);
      return '';
    }
  }

  function readSpillRecord(dispatchId) {
    const file = dispatchFilePath(dispatchId);
    try {
      if (!fs.existsSync(file)) return null;
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }

  // ---------------- 分控 Worker 选择与按需派生 ----------------

  function findNodeBySpec(spec = {}) {
    const nodeId = asId(spec.nodeId || spec.targetNodeId);
    if (nodeId) {
      const found = storeRef.findNode ? storeRef.findNode(nodeId) : null;
      if (!found) throw badInput(`Task group not found: ${nodeId}`, 404);
      return found;
    }
    const nodeTitle = asId(spec.nodeTitle || spec.targetNodeTitle);
    if (nodeTitle) {
      const lower = nodeTitle.toLowerCase();
      const nodes = storeRef.get().nodes || [];
      const exact = nodes.find((node) => String(node.title || '').trim().toLowerCase() === lower);
      if (exact) return exact;
      const partial = nodes.find((node) =>
        String(node.title || '').trim().toLowerCase().includes(lower)
      );
      if (partial) return partial;
      throw badInput(`Task group not found by title: ${nodeTitle}`, 404);
    }
    return null;
  }

  function isWorkerBusyForAssignment(convId, reservedConvIds) {
    if (reservedConvIds && reservedConvIds.has(convId)) return true;
    if (activeByConv.has(convId)) return true;
    const queued = queuesByConv.get(convId);
    if (Array.isArray(queued) && queued.length > 0) return true;
    if (isPtyBusy(convId)) return true;
    if (isFlowBusy(convId)) return true;
    if (isHandoffLocked(convId)) return true;
    return false;
  }

  /**
   * 解析或创建目标分控 Worker：
   *  - 显式指定 convId：复用该对话（禁止 shell / master-chat）
   *  - 指定 nodeId / nodeTitle：
   *      * freshWorker=true -> 立即在该任务组下派生一个隔离的新一次性 Worker
   *      * freshWorker=false -> 优先挑选同任务组内空闲的 AI 对话；若全忙或为空则自动新建 Worker
   */
  function resolveTargetWorker(spec = {}, reservedConvIds = null) {
    const explicitConvId = asId(spec.convId || spec.targetConvId);
    if (explicitConvId) {
      if (explicitConvId === MASTER_CONV_ID) {
        throw badInput('Cannot dispatch a worker task to Master Chat itself', 400);
      }
      const found = storeRef.findConversation ? storeRef.findConversation(explicitConvId) : null;
      if (!found || found.isMaster) {
        throw badInput(`Worker conversation not found: ${explicitConvId}`, 404);
      }
      if (isShellConv(found.conv)) {
        throw badInput('Bash shell terminals cannot be dispatched as AI Workers', 400);
      }
      return {
        node: found.node,
        conv: found.conv,
        spawned: false,
      };
    }

    const node = findNodeBySpec(spec);
    if (!node) {
      throw badInput('Either convId, nodeId, or nodeTitle is required to dispatch a task', 400);
    }

    const requestedCli = asId(spec.cliType).toLowerCase();
    if (requestedCli === 'shell') {
      throw badInput('Bash shell terminals cannot be dispatched as AI Workers', 400);
    }
    const freshWorker = Boolean(spec.freshWorker);
    const candidates = (node.conversations || []).filter((conv) => {
      if (!conv || isShellConv(conv)) return false;
      if (requestedCli && String(conv.cliType || '').toLowerCase() !== requestedCli) return false;
      return true;
    });

    if (!freshWorker) {
      // 优先顶层且完全空闲的已有 Worker
      const idleCandidate =
        candidates.find((conv) => !conv.parentConvId && !isWorkerBusyForAssignment(conv.id, reservedConvIds)) ||
        candidates.find((conv) => !isWorkerBusyForAssignment(conv.id, reservedConvIds));
      if (idleCandidate) {
        return { node, conv: idleCandidate, spawned: false };
      }
    }

    // 按需派生新的隔离分控 Worker（DeepSeek SuperAgent Disposable Worker 模式）：
    // 若未指定 cliType，默认沿用主控当前使用的 AI CLI（如 AGY），保证同生态免配置直接跑。
    const masterCli = String(storeRef.getMasterChat?.()?.cliType || '').trim().toLowerCase();
    const fallbackCli =
      requestedCli || (masterCli && masterCli !== 'shell' ? masterCli : undefined);
    const titleSeed =
      asId(spec.workerTitle) ||
      makeSnippet(spec.goal || spec.prompt, 24) ||
      pick(`${node.title} Worker`, `${node.title} · 分控`);
    const conv = storeRef.addConversation(node.id, titleSeed, {
      cliType: fallbackCli,
    });
    if (!conv) {
      throw badInput(`Failed to spawn worker chat in node: ${node.id}`, 500);
    }
    return { node, conv, spawned: true };
  }

  // ---------------- 任务信封构造 ----------------

  function buildDispatchPrompt(dispatch, node, conv) {
    const en = isEnglish();
    const cwd = resolveCwd(node);
    let taskWorkdocFile = '';
    try {
      if (workdoc && typeof workdoc.fileFor === 'function') {
        taskWorkdocFile = workdoc.fileFor(node) || '';
      }
    } catch {}

    const depRecords = (dispatch.dependsOn || [])
      .map((depId) => findDispatch(depId))
      .filter(Boolean);

    if (en) {
      const lines = [
        `[${dispatch.token}] DevAtlas SuperAgent Task Dispatch`,
        `- Dispatch ID: ${dispatch.id}`,
        `- Task Group: ${node.title} (cwd: ${cwd || '.'})`,
      ];
      if (dispatch.goal) lines.push(`- Goal: ${dispatch.goal}`);
      if (taskWorkdocFile) lines.push(`- Task Workdoc: ${taskWorkdocFile}`);
      if (depRecords.length) {
        lines.push('Upstream completed dependencies (reference only):');
        for (const dep of depRecords) {
          const ref = dep.resultFile ? ` [detail: ${dep.resultFile}]` : '';
          lines.push(
            `  - ${dep.key || dep.id.slice(0, 8)} (${dep.targetNodeTitle}/${dep.targetConvTitle}): ${
              dep.summarySnippet || '(completed)'
            }${ref}`
          );
        }
      }
      lines.push('');
      lines.push('Task Instruction:');
      lines.push(dispatch.prompt);
      if (dispatch.acceptance) {
        lines.push('');
        lines.push('Acceptance Criteria:');
        lines.push(dispatch.acceptance);
      }
      lines.push('');
      lines.push(
        'Execution Rules: Execute autonomously end-to-end within this task group (auto mode is active; do not stop for minor confirmations). Do NOT call master-ctl or /api/master. When finished, output a crisp final summary: (1) files changed, (2) verification result, (3) any hard blockers.'
      );
      return lines.join('\n');
    }

    const lines = [
      `[${dispatch.token}] DevAtlas SuperAgent 主控任务派发`,
      `- 派发 ID：${dispatch.id}`,
      `- 任务组：${node.title}（工作目录：${cwd || '.'}）`,
    ];
    if (dispatch.goal) lines.push(`- 任务目标：${dispatch.goal}`);
    if (taskWorkdocFile) lines.push(`- 任务工作文档：${taskWorkdocFile}`);
    if (depRecords.length) {
      lines.push('已完成的前置依赖（可供参考，如需完整细节可读取对应 detail 文件）：');
      for (const dep of depRecords) {
        const ref = dep.resultFile ? ` [详情文件: ${dep.resultFile}]` : '';
        lines.push(
          `  - ${dep.key || dep.id.slice(0, 8)}（${dep.targetNodeTitle}/${dep.targetConvTitle}）：${
            dep.summarySnippet || '（已完成）'
          }${ref}`
        );
      }
    }
    lines.push('');
    lines.push('具体任务指令：');
    lines.push(dispatch.prompt);
    if (dispatch.acceptance) {
      lines.push('');
      lines.push('验收标准：');
      lines.push(dispatch.acceptance);
    }
    lines.push('');
    lines.push(
      '执行约定：已为你开启全自动执行与目录互信，请直接自主完成编码、运行命令与验证，不要因常规细节停下来问人类；禁止调用 master-ctl 或 /api/master（完成后系统会自动回传主控）。完成后用 3 点简明汇报：① 改动文件；② 验证结果；③ 若有无法绕过的硬阻塞再明确说明。'
    );
    return lines.join('\n');
  }

  // ---------------- 依赖解析与 DAG 调度 ----------------

  function areDepsSatisfied(dispatch) {
    const deps = Array.isArray(dispatch.dependsOn) ? dispatch.dependsOn : [];
    if (!deps.length) return { ready: true, failedDep: null };
    for (const depId of deps) {
      const dep = findDispatch(depId);
      if (!dep) return { ready: false, failedDep: { id: depId, status: 'missing' } };
      if (TERMINAL_FAILURE_STATUSES.has(dep.status)) {
        return { ready: false, failedDep: dep };
      }
      if (dep.status !== 'completed') {
        return { ready: false, failedDep: null };
      }
    }
    return { ready: true, failedDep: null };
  }

  function enqueueForWorker(dispatchId) {
    const dispatch = findDispatch(dispatchId);
    if (!dispatch || !dispatch.targetConvId) return false;
    const convId = dispatch.targetConvId;
    const queue = queuesByConv.get(convId) || [];
    if (!queue.includes(dispatch.id)) {
      queue.push(dispatch.id);
      queuesByConv.set(convId, queue);
    }
    pumpWorkerQueue(convId);
    return true;
  }

  function unlockDependents(completedDispatchId) {
    const id = asId(completedDispatchId);
    if (!id) return;
    const waiting = listDispatches().filter(
      (item) =>
        item &&
        item.status === 'waiting_deps' &&
        Array.isArray(item.dependsOn) &&
        item.dependsOn.includes(id)
    );
    for (const item of waiting) {
      const check = areDepsSatisfied(item);
      if (check.ready) {
        storeRef.updateDispatch(item.id, { status: 'queued', error: '' });
        writeSpillRecord(findDispatch(item.id));
        saveStore();
        broadcastDispatches({ withState: true });
        enqueueForWorker(item.id);
      }
    }
  }

  function cascadeBlockDependents(failedDispatchId, reason) {
    const rootId = asId(failedDispatchId);
    if (!rootId) return;
    const queue = [rootId];
    const seen = new Set(queue);
    let changed = false;

    while (queue.length) {
      const currentId = queue.shift();
      const dependents = listDispatches().filter(
        (item) =>
          item &&
          item.status === 'waiting_deps' &&
          Array.isArray(item.dependsOn) &&
          item.dependsOn.includes(currentId)
      );
      for (const dep of dependents) {
        if (seen.has(dep.id)) continue;
        seen.add(dep.id);
        const msg =
          reason ||
          pick(
            `Blocked because upstream dispatch ${currentId.slice(0, 8)} did not complete`,
            `因前置派发 ${currentId.slice(0, 8)} 未完成而被级联阻塞`
          );
        const updated = storeRef.updateDispatch(dep.id, {
          status: 'blocked',
          completedAt: nowIso(),
          error: msg,
        });
        if (updated) {
          writeSpillRecord(updated);
          changed = true;
          queue.push(dep.id);
        }
      }
    }
    if (changed) {
      saveStore();
      broadcastDispatches({ withState: true });
    }
  }

  // ---------------- 单个与批量派发入口 ----------------

  function dispatchTask(spec = {}) {
    const prompt = String(spec.prompt || '').trim();
    if (!prompt) throw badInput('prompt is required', 400);
    const goal = String(spec.goal || '').trim() || makeSnippet(prompt, 120);
    const acceptance = String(spec.acceptance || '').trim();
    const dependsOn = Array.isArray(spec.dependsOn)
      ? [...new Set(spec.dependsOn.map((id) => asId(id)).filter(Boolean))]
      : [];

    for (const depId of dependsOn) {
      const dep = findDispatch(depId);
      if (!dep) throw badInput(`Upstream dispatch not found: ${depId}`, 404);
      if (TERMINAL_FAILURE_STATUSES.has(dep.status)) {
        throw badInput(`Upstream dispatch ${depId} is in terminal failure state (${dep.status})`, 409);
      }
    }

    const resolved = resolveTargetWorker(spec, spec._reservedConvIds || null);
    const { node, conv, spawned } = resolved;
    const id = asId(spec._preId) || crypto.randomUUID();
    const depsReady = dependsOn.every((depId) => {
      const dep = findDispatch(depId);
      return dep && dep.status === 'completed';
    });

    const record = storeRef.addDispatch({
      id,
      batchId: asId(spec.batchId) || null,
      key: asId(spec.key) || null,
      targetNodeId: node.id,
      targetNodeTitle: node.title || '',
      targetNodeColor: node.color || '#e8b45f',
      targetConvId: conv.id,
      targetConvTitle: conv.title || '',
      targetCliType: conv.cliType || 'claude',
      freshWorker: Boolean(spec.freshWorker),
      spawnedWorker: spawned,
      workerTitle: asId(spec.workerTitle) || conv.title || '',
      goal,
      prompt,
      acceptance,
      dependsOn,
      autoReport: spec.autoReport !== false,
      timeoutMs: clampTimeout(spec.timeoutMs),
      status: depsReady ? 'queued' : 'waiting_deps',
      resultFile: dispatchFilePath(id),
    });

    if (!record) throw badInput('Failed to persist dispatch task', 500);
    const file = writeSpillRecord(record);
    if (file && file !== record.resultFile) {
      storeRef.updateDispatch(record.id, { resultFile: file });
    }
    saveStore();
    broadcastDispatches({ withState: true });

    if (record.status === 'queued') {
      enqueueForWorker(record.id);
    }

    return {
      dispatch: findDispatch(record.id) || record,
      worker: {
        nodeId: node.id,
        nodeTitle: node.title,
        convId: conv.id,
        convTitle: conv.title,
        cliType: conv.cliType,
        spawned,
      },
    };
  }

  /**
   * 批量并行 / DAG 派发：一次调用即可把多个分控任务与依赖关系全部落盘并并行触发。
   */
  function dispatchBatch(payload = {}) {
    const rawTasks = Array.isArray(payload.tasks) ? payload.tasks : [];
    if (!rawTasks.length) throw badInput('tasks array is required and must not be empty', 400);
    if (rawTasks.length > MAX_BATCH_SIZE) {
      throw badInput(`Batch size exceeds limit (${MAX_BATCH_SIZE})`, 400);
    }

    const batchId = `batch-${crypto.randomBytes(4).toString('hex')}`;
    const keyToId = new Map();
    const prepared = rawTasks.map((task, idx) => {
      if (!task || typeof task !== 'object') {
        throw badInput(`Task at index ${idx} must be an object`, 400);
      }
      const prompt = String(task.prompt || '').trim();
      if (!prompt) throw badInput(`Task at index ${idx} is missing prompt`, 400);
      const key = asId(task.key) || `task_${idx + 1}`;
      if (keyToId.has(key)) throw badInput(`Duplicate batch task key: ${key}`, 400);
      const id = crypto.randomUUID();
      keyToId.set(key, id);
      return { ...task, key, _preId: id };
    });

    // 把局部 key 依赖解析为真实 dispatchId，并检测 DAG 环路。
    const adjacency = new Map();
    const inDegree = new Map();
    for (const item of prepared) {
      adjacency.set(item._preId, []);
      inDegree.set(item._preId, 0);
    }
    for (const item of prepared) {
      const rawDeps = Array.isArray(item.dependsOn) ? item.dependsOn : [];
      const resolvedDeps = [];
      for (const depRef of rawDeps) {
        const ref = asId(depRef);
        if (!ref) continue;
        if (keyToId.has(ref)) {
          const depId = keyToId.get(ref);
          if (depId === item._preId) {
            throw badInput(`Task "${item.key}" cannot depend on itself`, 409);
          }
          resolvedDeps.push(depId);
          adjacency.get(depId).push(item._preId);
          inDegree.set(item._preId, inDegree.get(item._preId) + 1);
        } else {
          const existing = findDispatch(ref);
          if (!existing) throw badInput(`Unknown dependency "${ref}" in task "${item.key}"`, 404);
          if (TERMINAL_FAILURE_STATUSES.has(existing.status)) {
            throw badInput(`Dependency "${ref}" is already in failure state (${existing.status})`, 409);
          }
          resolvedDeps.push(existing.id);
        }
      }
      item._resolvedDeps = [...new Set(resolvedDeps)];
    }

    // Kahn 拓扑排序检测环路，同时保证上游先于下游落盘。
    const topo = [];
    const zeroQueue = prepared.filter((item) => inDegree.get(item._preId) === 0);
    while (zeroQueue.length) {
      const current = zeroQueue.shift();
      topo.push(current);
      for (const nextId of adjacency.get(current._preId) || []) {
        const deg = inDegree.get(nextId) - 1;
        inDegree.set(nextId, deg);
        if (deg === 0) {
          const found = prepared.find((p) => p._preId === nextId);
          if (found) zeroQueue.push(found);
        }
      }
    }
    if (topo.length !== prepared.length) {
      throw badInput('Cycle detected in dispatch-batch dependsOn graph', 409);
    }

    // 预留同批次内未显式指定 convId 的并行任务目标，避免并行兄弟误复用同一 Worker。
    const reservedConvIds = new Set();
    const results = [];
    for (const item of topo) {
      const autoReport =
        item.autoReport !== undefined ? item.autoReport !== false : payload.autoReport !== false;
      const created = dispatchTask({
        ...item,
        batchId,
        dependsOn: item._resolvedDeps,
        autoReport,
        _reservedConvIds: reservedConvIds,
      });
      if (!asId(item.convId || item.targetConvId) && created.worker?.convId) {
        reservedConvIds.add(created.worker.convId);
      }
      results.push(created);
    }

    return {
      batchId,
      count: results.length,
      dispatches: results.map((r) => r.dispatch),
      workers: results.map((r) => r.worker),
    };
  }

  // ---------------- 分控串行泵与自动唤醒 ----------------

  function schedulePump(convId, delayMs = 120) {
    const id = asId(convId);
    if (!id) return;
    const timer = setTimeout(() => {
      try {
        pumpWorkerQueue(id);
      } catch (error) {
        console.error('[dispatcher] scheduled pump failed:', error.message);
      }
    }, Math.max(0, Number(delayMs) || 0));
    if (typeof timer.unref === 'function') timer.unref();
  }

  function pumpWorkerQueue(convId) {
    const id = asId(convId);
    if (!id) return false;
    if (activeByConv.has(id)) return false;
    if (isHandoffLocked(id)) return false;
    if (isFlowBusy(id)) return false;
    if (isPtyBusy(id)) return false;

    const queue = queuesByConv.get(id);
    if (!Array.isArray(queue) || !queue.length) return false;

    while (queue.length) {
      const nextDispatchId = queue.shift();
      if (!queue.length) queuesByConv.delete(id);
      else queuesByConv.set(id, queue);

      const dispatch = findDispatch(nextDispatchId);
      if (!dispatch || dispatch.status !== 'queued') continue;

      runDispatch(id, dispatch).catch((error) => {
        console.error('[dispatcher] runDispatch failed:', error.message);
        failDispatch(
          dispatch.id,
          pick(`Dispatch execution error: ${error.message}`, `派发执行异常：${error.message}`)
        );
      });
      return true;
    }
    return false;
  }

  function waitForReady(convId, timeoutMs, { afterStart = false } = {}) {
    return new Promise((resolve) => {
      const found = storeRef.findConversation ? storeRef.findConversation(convId) : null;
      let ready = { minWarmupMs: 2200, isReady: () => true };
      try {
        if (found && found.conv) {
          const provider = providerFor(found.conv);
          if (provider && typeof provider.getReadyConfig === 'function') {
            ready = provider.getReadyConfig() || ready;
          }
        }
      } catch {}
      const minWarmupMs = Number(ready.minWarmupMs) || 0;
      const isReady = typeof ready.isReady === 'function' ? ready.isReady : () => true;
      const startedAt = Date.now();

      const tick = () => {
        const status = safeStatusOf(convId);
        if (TERMINAL_GONE.includes(status)) return resolve(status);
        const elapsed = Date.now() - startedAt;
        if (status === 'waiting') {
          if (!afterStart) return resolve(status);
          if (elapsed >= minWarmupMs) {
            let snapshotText = '';
            let session = null;
            try {
              const snap = ptyRef.snapshot ? ptyRef.snapshot(convId) : null;
              snapshotText = snap && typeof snap.data === 'string' ? snap.data : '';
            } catch {}
            try {
              session = ptyRef.getSession ? ptyRef.getSession(convId) : null;
            } catch {}
            if (isReady(snapshotText, session)) return resolve(status);
          }
        }
        if (elapsed >= timeoutMs) return resolve(afterStart ? 'not-ready' : status);
        const timer = setTimeout(tick, READY_POLL_MS);
        if (typeof timer.unref === 'function') timer.unref();
      };
      tick();
    });
  }

  function injectInputSteps(convId, provider, payload, isStillValid) {
    const steps =
      (provider &&
        typeof provider.formatHandoffInput === 'function' &&
        provider.formatHandoffInput(payload)) ||
      [{ data: `${payload}\r`, delayMs: 0 }];
    const normalized =
      Array.isArray(steps) && steps.length ? steps : [{ data: `${payload}\r`, delayMs: 0 }];

    const first = normalized[0];
    let sent = false;
    try {
      sent = ptyRef.input(convId, first.data) !== false;
    } catch {
      sent = false;
    }
    if (!sent) return false;

    for (const step of normalized.slice(1)) {
      if (!step || typeof step.data !== 'string') continue;
      const delayMs = Math.max(0, Number(step.delayMs) || 0);
      if (!delayMs) {
        try {
          ptyRef.input(convId, step.data);
        } catch {}
        continue;
      }
      const timer = setTimeout(() => {
        if (typeof isStillValid === 'function' && !isStillValid()) return;
        if (step.retryOnlyIfNotRunning && safeStatusOf(convId) === 'running') return;
        try {
          ptyRef.input(convId, step.data);
        } catch {}
      }, delayMs);
      if (typeof timer.unref === 'function') timer.unref();
    }
    return true;
  }

  async function runDispatch(convId, dispatch) {
    const found = storeRef.findConversation ? storeRef.findConversation(convId) : null;
    if (!found || !found.conv || found.isMaster) {
      failDispatch(
        dispatch.id,
        pick('Target worker conversation no longer exists', '目标分控对话已不存在')
      );
      return;
    }
    if (isShellConv(found.conv)) {
      failDispatch(
        dispatch.id,
        pick('Bash terminals cannot run SuperAgent dispatches', 'Bash 终端不能执行主控派发任务')
      );
      return;
    }

    const active = {
      dispatchId: dispatch.id,
      convId,
      startedAt: Date.now(),
      injectedAt: 0,
      timer: null,
    };
    activeByConv.set(convId, active);

    storeRef.updateDispatch(dispatch.id, {
      status: 'starting',
      error: '',
    });
    saveStore();
    broadcastDispatches({ withState: true });

    // 超时看门狗定时器
    const timeoutMs = clampTimeout(dispatch.timeoutMs);
    active.timer = setTimeout(() => onDispatchTimeout(convId, active), timeoutMs);
    if (typeof active.timer.unref === 'function') active.timer.unref();

    // 若分控未启动，自动拉起 PTY 并等待 CLI 就绪
    const currentStatus = safeStatusOf(convId);
    if (!LIVE_PTY.includes(currentStatus)) {
      try {
        ptyRef.start(convId);
      } catch (error) {
        failDispatch(
          dispatch.id,
          pick(`Failed to start worker terminal: ${error.message}`, `分控终端启动失败：${error.message}`)
        );
        return;
      }
      const ready = await waitForReady(convId, readyTimeoutMs, { afterStart: true });
      if (activeByConv.get(convId) !== active) return;
      if (TERMINAL_GONE.includes(ready) || ready === 'not-ready' || !LIVE_PTY.includes(safeStatusOf(convId))) {
        failDispatch(
          dispatch.id,
          pick('Worker terminal did not become ready in time', '分控终端未能及时就绪，任务未投递')
        );
        return;
      }
    }

    const freshFound = storeRef.findConversation ? storeRef.findConversation(convId) : found;
    if (!freshFound || activeByConv.get(convId) !== active) return;

    const provider = providerFor(freshFound.conv);
    const promptText = buildDispatchPrompt(dispatch, freshFound.node, freshFound.conv);
    writeSpillRecord(findDispatch(dispatch.id) || dispatch, {
      deliveredPrompt: promptText,
    });

    active.injectedAt = Date.now();
    const sent = injectInputSteps(
      convId,
      provider,
      promptText,
      () => activeByConv.get(convId) === active
    );
    if (!sent) {
      failDispatch(
        dispatch.id,
        pick('Worker terminal is not accepting input', '分控终端未在运行，任务未能投递')
      );
      return;
    }

    const updated = storeRef.updateDispatch(dispatch.id, {
      status: 'running',
      dispatchedAt: nowIso(),
      error: '',
    });
    if (updated) writeSpillRecord(updated);

    if (timeline && typeof timeline.beginRun === 'function') {
      try {
        timeline.beginRun({
          convId,
          trigger: 'master',
          prompt: dispatch.goal || dispatch.prompt,
          a2aSourceTitle: pick('Master Router', '全局主控'),
        });
      } catch (error) {
        console.error('[dispatcher] timeline.beginRun failed:', error.message);
      }
    }

    saveStore();
    broadcastDispatches({ withState: true });
  }

  // ---------------- 失败 / 超时 / 完成状态迁移 ----------------

  function clearActiveFor(convId, dispatchId) {
    const active = activeByConv.get(convId);
    if (!active) return false;
    if (dispatchId && active.dispatchId !== dispatchId) return false;
    if (active.timer) clearTimeout(active.timer);
    if (active.idleCheckTimer) clearTimeout(active.idleCheckTimer);
    activeByConv.delete(convId);
    return true;
  }

  function emitNotice(dispatch, title, snippet, detail, event) {
    if (!notifications || typeof notifications.emitFlowNotice !== 'function') return;
    try {
      notifications.emitFlowNotice({
        convId: dispatch.targetConvId,
        title,
        snippet,
        detail,
        event,
      });
    } catch (error) {
      console.error('[dispatcher] emitFlowNotice failed:', error.message);
    }
  }

  function failDispatch(dispatchId, reason, status = 'failed') {
    const dispatch = findDispatch(dispatchId);
    if (!dispatch) return;
    const convId = dispatch.targetConvId;
    clearActiveFor(convId, dispatch.id);

    if (!ACTIVE_STATUSES.has(dispatch.status) && dispatch.status !== 'awaiting_human') {
      return;
    }

    const updated = storeRef.updateDispatch(dispatch.id, {
      status,
      completedAt: nowIso(),
      error: reason,
    });
    if (updated) writeSpillRecord(updated, { error: reason });
    saveStore();
    broadcastDispatches({ withState: true });

    cascadeBlockDependents(dispatch.id);
    emitNotice(
      updated || dispatch,
      status === 'timed_out'
        ? pick('SuperAgent dispatch timed out', '主控派发任务超时')
        : pick('SuperAgent dispatch failed', '主控派发任务失败'),
      reason,
      reason,
      status === 'timed_out' ? 'dispatch-timeout' : 'dispatch-failed'
    );
    enqueueMasterReport(updated || dispatch, status);
    notifySettled();
    if (convId) schedulePump(convId, 500);
  }

  function onDispatchTimeout(convId, active) {
    if (activeByConv.get(convId) !== active) return;
    const dispatch = findDispatch(active.dispatchId);
    if (!dispatch) {
      clearActiveFor(convId, active.dispatchId);
      return;
    }
    const mins = Math.round(clampTimeout(dispatch.timeoutMs) / 60000);
    failDispatch(
      dispatch.id,
      pick(
        `Worker did not complete within ${mins} minute(s); watchdog released the worker lock`,
        `分控超过 ${mins} 分钟未完成本轮，Watchdog 看门狗已超时熔断并释放锁`
      ),
      'timed_out'
    );
  }

  function completeDispatch(dispatch, { assistantResult = '', snippet = '', transcriptFile = '' } = {}) {
    if (!dispatch) return null;
    const convId = dispatch.targetConvId;
    clearActiveFor(convId, dispatch.id);

    const text = String(assistantResult || '').trim();
    const awaitingHuman = Boolean(text && NEED_HUMAN_RE.test(text));
    const nextStatus = awaitingHuman ? 'awaiting_human' : 'completed';
    const summarySnippet =
      makeSnippet(snippet || text, 260) ||
      (awaitingHuman
        ? pick('Worker is asking for clarification', '分控正在请求确认')
        : pick('Worker completed the task', '分控已完成本轮任务'));
    const resolvedTranscript = transcriptFile || transcriptFileFor(convId) || '';

    const updated = storeRef.updateDispatch(dispatch.id, {
      status: nextStatus,
      completedAt: nowIso(),
      summarySnippet,
      transcriptFile: resolvedTranscript,
      awaitingHuman,
      error: '',
    });
    if (updated) {
      writeSpillRecord(updated, {
        assistantResult: text.slice(0, 24000),
        transcriptFile: resolvedTranscript,
      });
    }
    saveStore();
    broadcastDispatches({ withState: true });

    if (nextStatus === 'completed') {
      unlockDependents(dispatch.id);
    } else if (awaitingHuman) {
      emitNotice(
        updated || dispatch,
        pick('Dispatched worker needs confirmation', '分控任务需要确认'),
        summarySnippet,
        text.slice(0, 4000),
        'dispatch-awaiting-human'
      );
    }

    enqueueMasterReport(updated || dispatch, nextStatus);
    notifySettled();
    if (convId) schedulePump(convId, 500);
    return updated;
  }

  // ---------------- 主控持久化回报队列（DeepSeek SuperAgent：控制面实时打断 + 数据面按需拉取） ----------------

  function readQueueAll() {
    try {
      if (typeof storeRef.listDispatchQueue === 'function') {
        return storeRef.listDispatchQueue() || [];
      }
    } catch {}
    return fallbackQueue;
  }

  function findQueueEntry(ref) {
    const raw = asId(ref);
    if (!raw) return null;
    try {
      if (typeof storeRef.findDispatchQueueItem === 'function') {
        return storeRef.findDispatchQueueItem(raw);
      }
    } catch {}
    const isUnconsumed = (item) => item && (item.state === 'pending' || item.state === 'notified');
    const byId = fallbackQueue.find((item) => item && item.id === raw);
    if (byId) return byId;
    const seqMatch = raw.match(/^#?(\d+)$/);
    if (seqMatch) {
      const seqNum = Number(seqMatch[1]);
      const bySeq = fallbackQueue.find((item) => item && Number(item.seq) === seqNum);
      if (bySeq) return bySeq;
    }
    const lower = raw.toLowerCase();
    return (
      fallbackQueue.find((item) => isUnconsumed(item) && item.dispatchId === raw) ||
      fallbackQueue.find((item) => item && item.dispatchId === raw) ||
      fallbackQueue.find(
        (item) =>
          isUnconsumed(item) &&
          ((item.key && item.key.toLowerCase() === lower) ||
            (item.dispatchId && item.dispatchId.toLowerCase().startsWith(lower)))
      ) ||
      fallbackQueue.find(
        (item) =>
          item &&
          ((item.key && item.key.toLowerCase() === lower) ||
            (item.dispatchId && item.dispatchId.toLowerCase().startsWith(lower)))
      ) ||
      null
    );
  }

  function upsertQueueEntry(data) {
    try {
      if (typeof storeRef.enqueueDispatchQueueItem === 'function') {
        return storeRef.enqueueDispatchQueueItem(data);
      }
    } catch {}
    const existing = fallbackQueue.find(
      (item) =>
        item &&
        item.dispatchId === data.dispatchId &&
        (item.state === 'pending' || item.state === 'notified')
    );
    const now = nowIso();
    if (existing) {
      Object.assign(existing, data, { state: 'pending', updatedAt: now });
      return existing;
    }
    const item = {
      id: `q-${crypto.randomBytes(4).toString('hex')}`,
      seq: ++fallbackSeq,
      ...data,
      state: 'pending',
      createdAt: now,
      updatedAt: now,
      notifiedAt: null,
      claimedAt: null,
      dismissedAt: null,
      dismissReason: '',
    };
    fallbackQueue.unshift(item);
    return item;
  }

  function patchQueueEntry(id, patch) {
    try {
      if (typeof storeRef.updateDispatchQueueItem === 'function') {
        return storeRef.updateDispatchQueueItem(id, patch);
      }
    } catch {}
    const item = findQueueEntry(id);
    if (!item) return null;
    Object.assign(item, patch, { updatedAt: nowIso() });
    return item;
  }

  function broadcastQueue({ withState = false } = {}) {
    if (withState) {
      try {
        safeBroadcast({ type: 'state', state: storeRef.get() });
      } catch {}
    }
    safeBroadcast({
      type: 'master-queue',
      queue: readQueueAll(),
    });
  }

  function pendingQueueItems() {
    return readQueueAll()
      .filter((item) => item && item.state === 'pending')
      .slice()
      .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
  }

  function unconsumedQueueItems() {
    return readQueueAll()
      .filter((item) => item && (item.state === 'pending' || item.state === 'notified'))
      .slice()
      .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
  }

  function shouldAutoReport(dispatch) {
    if (!dispatch || dispatch.autoReport === false) return false;
    try {
      const masterChat = storeRef.getMasterChat ? storeRef.getMasterChat() : null;
      if (masterChat && masterChat.autoReport === false) return false;
    } catch {}
    return true;
  }

  function shouldInterruptOnReport() {
    try {
      const masterChat = storeRef.getMasterChat ? storeRef.getMasterChat() : null;
      if (masterChat && masterChat.interruptOnReport === false) return false;
    } catch {}
    return true;
  }

  function formatQueueSignalLine(entry, { isNew = true } = {}) {
    const en = isEnglish();
    const label = entry.key || String(entry.dispatchId || '').slice(0, 8);
    const shortId = String(entry.dispatchId || '').slice(0, 8);
    const oneLine = makeSnippet(entry.oneLineSummary || entry.error || entry.goal || '', 110);
    if (en) {
      const tag = String(entry.event || 'completed').toUpperCase();
      const suffix = isNew ? '' : ' (previously queued)';
      return `- #${entry.seq} [${tag}] dispatch=${shortId} (${label}) · ${entry.worker}${oneLine ? ` — ${oneLine}` : ''}${suffix}`;
    }
    const statusZh =
      {
        completed: '已完成',
        awaiting_human: '需确认',
        failed: '失败',
        timed_out: '超时',
        blocked: '已阻塞',
        interrupted: '已中断',
      }[entry.event] || entry.event;
    const suffix = isNew ? '' : '（此前未消费）';
    return `- #${entry.seq} [${statusZh}] dispatch=${shortId}（${label}）· ${entry.worker}${oneLine ? ` — ${oneLine}` : ''}${suffix}`;
  }

  function buildQueueNotificationMessage(newItems, allUnconsumed, { interrupted = false } = {}) {
    const en = isEnglish();
    const newIds = new Set(newItems.map((i) => i.id));
    const displayItems = [
      ...newItems,
      ...allUnconsumed.filter((i) => !newIds.has(i.id)),
    ].slice(0, 10);
    const extra = Math.max(0, allUnconsumed.length - displayItems.length);

    if (en) {
      const tag = interrupted ? '[DevAtlas-Queue-Interrupt]' : '[DevAtlas-Queue-Update]';
      const lines = [
        `${tag} Worker result queue updated (+${newItems.length} new · ${allUnconsumed.length} unconsumed total):`,
        ...displayItems.map((item) => formatQueueSignalLine(item, { isNew: newIds.has(item.id) })),
      ];
      if (extra > 0) lines.push(`- ... and ${extra} more item(s) in queue.`);
      lines.push(
        'Queue is Pull-on-Demand — YOU decide whether to fetch a result now, ignore it, or continue your current work:'
      );
      lines.push('- Pull & claim full result: `master-ctl.js queue take <seq|dispatchId|key>` (or `queue take --all`)');
      lines.push('- Skip/archive without reading: `master-ctl.js queue dismiss <seq|dispatchId|key>`');
      lines.push('- Inspect queue anytime: `master-ctl.js queue list`');
      return lines.join('\n');
    }

    const tag = interrupted ? '[DevAtlas-Queue-Interrupt]' : '[DevAtlas-Queue-Update]';
    const lines = [
      `${tag} 分控回报队列已更新（新增 ${newItems.length} 条 · 当前共 ${allUnconsumed.length} 条待消费）：`,
      ...displayItems.map((item) => formatQueueSignalLine(item, { isNew: newIds.has(item.id) })),
    ];
    if (extra > 0) lines.push(`- …… 队列中还有 ${extra} 条待消费项。`);
    lines.push(
      '队列采用「按需拉取」机制，由你自主决定现在是否消费某条结果、忽略无关项，或继续刚才的工作：'
    );
    lines.push('- 拉取并签收单条完整产出：`master-ctl.js queue take <序号|dispatchId|key>`（或 `queue take --all`）');
    lines.push('- 暂不需要/跳过某条：`master-ctl.js queue dismiss <序号|dispatchId|key>`');
    lines.push('- 随时查看队列：`master-ctl.js queue list`');
    return lines.join('\n');
  }

  function buildCompactWakeLine(batch, allUnconsumed, { hookCapable = false } = {}) {
    const en = isEnglish();
    const preview = batch
      .slice(0, 3)
      .map((item) => {
        const label = item.key || String(item.dispatchId || '').slice(0, 8);
        return `#${item.seq} ${label}[${item.event}]`;
      })
      .join(', ');
    const more = batch.length > 3 ? ` +${batch.length - 3}` : '';
    if (en) {
      return hookCapable
        ? `[DevAtlas-Queue-Wake] ${batch.length} worker update(s) queued (${preview}${more}; ${allUnconsumed.length} unconsumed). Review the Hook-injected queue parameters or run \`master-ctl.js queue list\` and decide what to pull.`
        : `[DevAtlas-Queue-Wake] ${batch.length} worker update(s) queued (${preview}${more}; ${allUnconsumed.length} unconsumed). Run \`master-ctl.js queue list\` and \`queue take <seq>\` to pull needed outputs.`;
    }
    return hookCapable
      ? `[DevAtlas-Queue-Wake] 分控回报队列新增 ${batch.length} 条结果（${preview}${more}，共 ${allUnconsumed.length} 条待消费）。请结合 Hook 传入的队列参数或运行 master-ctl.js queue list，自主决定是否拉取处理。`
      : `[DevAtlas-Queue-Wake] 分控回报队列新增 ${batch.length} 条结果（${preview}${more}，共 ${allUnconsumed.length} 条待消费）。请运行 master-ctl.js queue list 与 queue take <序号> 按需拉取。`;
  }

  /**
   * 供主控原生 Hook（PostToolUse / UserPromptSubmit / Stop）实时拉取队列参数：
   *  - 直接通过 Hook `additionalContext` 或 `Stop decision: block` 传参，零 PTY 粘贴风险！
   *  - PostToolUse / Stop 仅在存在 `pending` 新条目时触发，避免死循环。
   *  - UserPromptSubmit 在存在任意待消费条目时注入最新队列索引，保证唤醒或新提问瞬间主控立即可见全部参数。
   */
  function pollQueueForHook({ event = 'PostToolUse', command = '', stopHookActive = false } = {}) {
    const evt = String(event || 'PostToolUse').trim();
    // 正在执行 queue take / queue dismiss 时不重复回显
    if (command && /master-ctl(?:\.js)?\s+queue\s+(?:take|dismiss|clear)/i.test(command)) {
      return { ok: true, hasUpdate: false, unconsumedCount: unconsumedQueueItems().length };
    }

    const pending = pendingQueueItems();
    const allUnconsumed = unconsumedQueueItems();

    if (evt === 'Stop' && stopHookActive && !pending.length) {
      return { ok: true, hasUpdate: false, unconsumedCount: allUnconsumed.length };
    }

    let targets = [];
    if (evt === 'UserPromptSubmit') {
      targets = pending.length ? pending : allUnconsumed;
    } else {
      targets = pending;
    }

    if (!targets.length) {
      return { ok: true, hasUpdate: false, unconsumedCount: allUnconsumed.length };
    }

    const now = nowIso();
    const newlyNotified = [];
    for (const item of targets) {
      if (item.state === 'pending') {
        patchQueueEntry(item.id, { state: 'notified', notifiedAt: now });
        newlyNotified.push(item);
      }
      storeRef.updateDispatch(item.dispatchId, { reportedAt: now });
      const fresh = findDispatch(item.dispatchId);
      if (fresh) writeSpillRecord(fresh);
    }
    if (newlyNotified.length) {
      firstPendingAt = 0;
      saveStore();
      broadcastQueue({ withState: true });
      broadcastDispatches({ withState: false });
    }

    const hookContext = buildQueueNotificationMessage(targets, unconsumedQueueItems(), {
      interrupted: evt === 'PostToolUse',
    });

    return {
      ok: true,
      hasUpdate: true,
      event: evt,
      deliveredCount: targets.length,
      unconsumedCount: unconsumedQueueItems().length,
      items: targets,
      hookContext,
    };
  }

  function enqueueMasterReport(dispatch, event) {
    if (!dispatch || !dispatch.id) return false;
    const evt = String(event || dispatch.status || 'completed');
    const workerRef = `${dispatch.targetNodeTitle || dispatch.targetNodeId}/${
      dispatch.targetConvTitle || dispatch.targetConvId
    } (${dispatch.targetCliType || 'agy'})`;
    const priority = ['failed', 'timed_out', 'awaiting_human', 'interrupted'].includes(evt)
      ? 'urgent'
      : 'normal';

    const entry = upsertQueueEntry({
      dispatchId: dispatch.id,
      batchId: dispatch.batchId || null,
      key: dispatch.key || null,
      worker: workerRef,
      targetNodeId: dispatch.targetNodeId || '',
      targetConvId: dispatch.targetConvId || '',
      event: evt,
      priority,
      goal: dispatch.goal || '',
      oneLineSummary: dispatch.summarySnippet || dispatch.error || dispatch.goal || '',
      error: dispatch.error || '',
      resultFile: dispatch.resultFile || '',
      transcriptFile: dispatch.transcriptFile || '',
    });
    if (!entry) return false;
    if (!firstPendingAt) firstPendingAt = Date.now();

    saveStore();
    broadcastQueue({ withState: true });

    if (shouldAutoReport(dispatch)) {
      scheduleMasterFlush(masterFlushDelayMs);
    }
    return true;
  }

  function scheduleMasterFlush(delayMs = masterFlushDelayMs) {
    if (masterFlushTimer) clearTimeout(masterFlushTimer);
    masterFlushTimer = setTimeout(() => {
      masterFlushTimer = null;
      flushMasterInbox().catch((error) => {
        console.error('[dispatcher] flushMasterInbox failed:', error.message);
      });
    }, Math.max(0, Number(delayMs) || 0));
    if (typeof masterFlushTimer.unref === 'function') masterFlushTimer.unref();
  }

  async function waitForInterruptSettle(ms) {
    const budget = Math.max(0, Number(ms) || 0);
    if (budget <= 0) return;
    const deadline = Date.now() + budget;
    while (Date.now() < deadline) {
      if (safeStatusOf(MASTER_CONV_ID) === 'waiting') return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }

  async function flushMasterInbox({ force = false, allowInterrupt = null } = {}) {
    if (notifyingMaster) return false;
    const pending = pendingQueueItems();
    const allUnconsumed = unconsumedQueueItems();
    const targets = force ? (pending.length ? pending : allUnconsumed) : pending;
    if (!targets.length) return false;

    const foundMaster = storeRef.findConversation ? storeRef.findConversation(MASTER_CONV_ID) : null;
    if (!foundMaster || !foundMaster.conv || isShellConv(foundMaster.conv)) return false;

    const masterCli = String(foundMaster.conv.cliType || '').trim().toLowerCase();
    const hookCapable = HOOK_CAPABLE_CLIS.has(masterCli);

    notifyingMaster = true;
    try {
      let masterStatus = safeStatusOf(MASTER_CONV_ID);
      let didInterrupt = false;

      if (!LIVE_PTY.includes(masterStatus)) {
        try {
          ptyRef.start(MASTER_CONV_ID);
          const ready = await waitForReady(MASTER_CONV_ID, readyTimeoutMs, { afterStart: true });
          masterStatus = safeStatusOf(MASTER_CONV_ID);
          if (TERMINAL_GONE.includes(ready) || ready === 'not-ready' || !LIVE_PTY.includes(masterStatus)) {
            return false;
          }
        } catch {
          return false;
        }
      }

      if (masterStatus === 'running' || masterStatus === 'starting') {
        const canInterrupt =
          allowInterrupt !== null ? Boolean(allowInterrupt) : shouldInterruptOnReport();
        if (!canInterrupt) return false;

        const now = Date.now();
        // 对支持原生 Hook 传参的 CLI（Claude/AGY），先给短暂 Hook 自然窗口让 PostToolUse/Stop 无痛接管，
        // 若超过窗口仍未消费（如纯长推理未调工具）再兜底 ESC 礼貌打断。
        if (!force && hookCapable && hookGraceMs > 0 && firstPendingAt) {
          const hookWait = Math.max(0, hookGraceMs - (now - firstPendingAt));
          if (hookWait > 0) {
            scheduleMasterFlush(hookWait + 60);
            return false;
          }
        }

        const takeWait = lastTakeAt ? Math.max(0, takeGraceMs - (now - lastTakeAt)) : 0;
        const coolWait =
          !force && lastInterruptAt
            ? Math.max(0, interruptCooldownMs - (now - lastInterruptAt))
            : 0;
        const deferMs = Math.max(takeWait, coolWait);
        if (deferMs > 0) {
          scheduleMasterFlush(deferMs + 60);
          return false;
        }

        try {
          ptyRef.input(MASTER_CONV_ID, '\x1b');
          didInterrupt = true;
          lastInterruptAt = Date.now();
        } catch {
          return false;
        }
        await waitForInterruptSettle(interruptSettleMs);
      }

      const latestPending = pendingQueueItems();
      const latestUnconsumed = unconsumedQueueItems();
      const batch = force
        ? latestPending.length
          ? latestPending
          : latestUnconsumed
        : latestPending;
      if (!batch.length) return false;

      // 始终使用单行唤醒指令（绝不发多行粘贴块，彻底杜绝 [Pasted text #1 +N lines] 卡死），
      // 详细队列参数由主控的 UserPromptSubmit / PostToolUse / Stop Hook 原生注入！
      const wakeMessage = buildCompactWakeLine(batch, latestUnconsumed, { hookCapable });
      const provider = providerFor(foundMaster.conv);
      const sent = injectInputSteps(MASTER_CONV_ID, provider, wakeMessage, () => true);
      if (!sent) return false;

      const now = nowIso();
      for (const item of batch) {
        if (item.state === 'pending') {
          patchQueueEntry(item.id, { state: 'notified', notifiedAt: now });
        } else {
          patchQueueEntry(item.id, { notifiedAt: now });
        }
        storeRef.updateDispatch(item.dispatchId, { reportedAt: now });
        const fresh = findDispatch(item.dispatchId);
        if (fresh) writeSpillRecord(fresh);
      }
      firstPendingAt = 0;
      saveStore();
      broadcastQueue({ withState: true });
      broadcastDispatches({ withState: false });
      return true;
    } finally {
      notifyingMaster = false;
    }
  }

  function listQueue({ state = 'unconsumed' } = {}) {
    const all = readQueueAll();
    const filter = String(state || 'unconsumed').trim().toLowerCase();
    let items = all;
    if (filter === 'unconsumed' || filter === 'open' || filter === 'active') {
      items = all.filter((i) => i && (i.state === 'pending' || i.state === 'notified'));
    } else if (['pending', 'notified', 'claimed', 'dismissed'].includes(filter)) {
      items = all.filter((i) => i && i.state === filter);
    }
    const ordered = items.slice().sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
    const pendingCount = all.filter((i) => i && i.state === 'pending').length;
    const notifiedCount = all.filter((i) => i && i.state === 'notified').length;
    return {
      counts: {
        total: all.length,
        pending: pendingCount,
        notified: notifiedCount,
        unconsumed: pendingCount + notifiedCount,
        claimed: all.filter((i) => i && i.state === 'claimed').length,
        dismissed: all.filter((i) => i && i.state === 'dismissed').length,
      },
      items: ordered,
    };
  }

  function peekQueueItem(ref) {
    const item = findQueueEntry(ref);
    if (!item) return null;
    const dispatch = findDispatch(item.dispatchId);
    return {
      item,
      dispatch: dispatch || null,
    };
  }

  function takeQueueItem(ref) {
    const item = findQueueEntry(ref);
    if (!item) return null;
    lastTakeAt = Date.now();
    const now = nowIso();
    const updated =
      item.state === 'claimed'
        ? item
        : patchQueueEntry(item.id, { state: 'claimed', claimedAt: now });
    const detail = getDispatchDetail(item.dispatchId);
    saveStore();
    broadcastQueue({ withState: true });
    return {
      ok: true,
      item: updated || item,
      detail: detail || null,
    };
  }

  function takeAllQueueItems() {
    const open = unconsumedQueueItems();
    lastTakeAt = Date.now();
    const now = nowIso();
    const results = [];
    for (const item of open) {
      const updated = patchQueueEntry(item.id, { state: 'claimed', claimedAt: now });
      results.push({
        item: updated || item,
        detail: getDispatchDetail(item.dispatchId) || null,
      });
    }
    if (results.length) {
      saveStore();
      broadcastQueue({ withState: true });
    }
    return {
      ok: true,
      count: results.length,
      results,
    };
  }

  function dismissQueueItem(ref, reason = '') {
    const item = findQueueEntry(ref);
    if (!item) return null;
    const updated = patchQueueEntry(item.id, {
      state: 'dismissed',
      dismissedAt: nowIso(),
      dismissReason: String(reason || '').trim(),
    });
    saveStore();
    broadcastQueue({ withState: true });
    return {
      ok: true,
      item: updated || item,
    };
  }

  function clearResolvedQueue() {
    try {
      if (typeof storeRef.clearResolvedDispatchQueue === 'function') {
        storeRef.clearResolvedDispatchQueue();
      } else {
        for (let i = fallbackQueue.length - 1; i >= 0; i -= 1) {
          if (fallbackQueue[i].state === 'claimed' || fallbackQueue[i].state === 'dismissed') {
            fallbackQueue.splice(i, 1);
          }
        }
      }
    } catch {}
    saveStore();
    broadcastQueue({ withState: true });
    return readQueueAll();
  }

  async function notifyMasterQueueNow({ forceInterrupt = true } = {}) {
    const sent = await flushMasterInbox({ force: true, allowInterrupt: Boolean(forceInterrupt) });
    return { ok: sent, queue: listQueue({ state: 'all' }) };
  }

  // ---------------- 线程直通（Steer Worker） ----------------

  async function steerWorker(payload = {}) {
    const message = String(payload.message || payload.prompt || '').trim();
    if (!message) throw badInput('message is required', 400);

    let convId = asId(payload.convId || payload.targetConvId);
    let linkedDispatch = null;
    if (payload.dispatchId) {
      linkedDispatch = findDispatch(payload.dispatchId);
      if (!linkedDispatch) throw badInput(`Dispatch not found: ${payload.dispatchId}`, 404);
      if (!convId) convId = linkedDispatch.targetConvId;
    }
    if (!convId) throw badInput('convId or dispatchId is required', 400);
    if (convId === MASTER_CONV_ID) throw badInput('Cannot steer Master Chat', 400);

    const found = storeRef.findConversation ? storeRef.findConversation(convId) : null;
    if (!found || !found.conv || found.isMaster) {
      throw badInput(`Worker conversation not found: ${convId}`, 404);
    }
    if (isShellConv(found.conv)) {
      throw badInput('Cannot steer a Bash shell terminal', 400);
    }

    const wakeIfStopped = payload.wakeIfStopped !== false;
    const status = safeStatusOf(convId);
    if (!LIVE_PTY.includes(status)) {
      if (!wakeIfStopped) {
        throw badInput('Worker terminal is not running (set wakeIfStopped: true to start it)', 409);
      }
      ptyRef.start(convId);
      const ready = await waitForReady(convId, readyTimeoutMs, { afterStart: true });
      if (TERMINAL_GONE.includes(ready) || ready === 'not-ready') {
        throw badInput('Worker terminal did not become ready for steer message', 503);
      }
    }

    // 如果该分控此前因 awaiting_human 挂起，重新激活该派发跟踪以捕获下一轮完成回传。
    if (!linkedDispatch) {
      linkedDispatch =
        listDispatches().find(
          (item) => item && item.targetConvId === convId && item.status === 'awaiting_human'
        ) || null;
    }
    if (linkedDispatch && linkedDispatch.status === 'awaiting_human' && !activeByConv.has(convId)) {
      const active = {
        dispatchId: linkedDispatch.id,
        convId,
        startedAt: Date.now(),
        injectedAt: Date.now(),
        timer: null,
      };
      active.timer = setTimeout(
        () => onDispatchTimeout(convId, active),
        clampTimeout(linkedDispatch.timeoutMs)
      );
      if (typeof active.timer.unref === 'function') active.timer.unref();
      activeByConv.set(convId, active);
      storeRef.updateDispatch(linkedDispatch.id, {
        status: 'running',
        awaitingHuman: false,
        error: '',
      });
      saveStore();
      broadcastDispatches({ withState: true });
    }

    const en = isEnglish();
    const wrapped = en
      ? `[DevAtlas-Master-Steer] Follow-up from Master Router:\n${message}`
      : `[DevAtlas-Master-Steer] 来自全局主控的补充指令：\n${message}`;
    const provider = providerFor(found.conv);
    const sent = injectInputSteps(convId, provider, wrapped, () => true);
    if (!sent) throw badInput('Failed to send steer message to worker terminal', 500);

    return {
      ok: true,
      convId,
      convTitle: found.conv.title,
      nodeId: found.node.id,
      nodeTitle: found.node.title,
      dispatchId: linkedDispatch ? linkedDispatch.id : null,
    };
  }

  // ---------------- 取消 / 重试 / 清理 ----------------

  function cancelDispatch(dispatchId, reason = '') {
    const dispatch = findDispatch(dispatchId);
    if (!dispatch) return { ok: false, status: 404, error: pick('Dispatch not found', '派发任务不存在') };
    if (!ACTIVE_STATUSES.has(dispatch.status) && dispatch.status !== 'awaiting_human') {
      return {
        ok: false,
        status: 409,
        error: pick(
          `Dispatch is already ${dispatch.status}`,
          `该派发任务当前为 ${dispatch.status}，无法取消`
        ),
      };
    }

    const convId = dispatch.targetConvId;
    if (convId) {
      clearActiveFor(convId, dispatch.id);
      const q = queuesByConv.get(convId);
      if (Array.isArray(q)) {
        const filtered = q.filter((id) => id !== dispatch.id);
        if (filtered.length) queuesByConv.set(convId, filtered);
        else queuesByConv.delete(convId);
      }
    }

    const cancelMsg =
      String(reason || '').trim() || pick('Cancelled', '已取消');
    const updated = storeRef.updateDispatch(dispatch.id, {
      status: 'cancelled',
      completedAt: nowIso(),
      error: cancelMsg,
      awaitingHuman: false,
    });
    if (updated) writeSpillRecord(updated, { error: cancelMsg });
    saveStore();
    broadcastDispatches({ withState: true });

    cascadeBlockDependents(dispatch.id);
    notifySettled();
    if (convId) schedulePump(convId, 400);
    return { ok: true, dispatch: updated };
  }

  function retryDispatch(dispatchId) {
    const dispatch = findDispatch(dispatchId);
    if (!dispatch) return { ok: false, status: 404, error: pick('Dispatch not found', '派发任务不存在') };
    if (!RETRYABLE_STATUSES.has(dispatch.status)) {
      return {
        ok: false,
        status: 409,
        error: pick(
          `Only failed/timed-out/cancelled/interrupted dispatches can be retried (current: ${dispatch.status})`,
          `仅失败/超时/取消/中断/阻塞的任务可重试（当前状态：${dispatch.status}）`
        ),
      };
    }

    const check = areDepsSatisfied(dispatch);
    if (check.failedDep) {
      return {
        ok: false,
        status: 409,
        error: pick(
          `Upstream dependency ${check.failedDep.id.slice(0, 8)} is ${check.failedDep.status}; retry it first`,
          `前置依赖 ${check.failedDep.id.slice(0, 8)} 状态为 ${check.failedDep.status}，请先重试上游任务`
        ),
      };
    }

    // 检查目标对话是否还在；如果原对话已删除，尝试在原任务组内自动重新分配一个 Worker。
    let targetConvId = dispatch.targetConvId;
    const existingConv = targetConvId && storeRef.findConversation
      ? storeRef.findConversation(targetConvId)
      : null;
    if (!existingConv || existingConv.isMaster || isShellConv(existingConv.conv)) {
      if (!dispatch.targetNodeId) {
        return {
          ok: false,
          status: 404,
          error: pick('Original worker and task group no longer exist', '原分控对话和任务组已不存在'),
        };
      }
      const reassigned = resolveTargetWorker({
        nodeId: dispatch.targetNodeId,
        cliType: dispatch.targetCliType,
        freshWorker: dispatch.freshWorker,
        workerTitle: dispatch.workerTitle,
      });
      targetConvId = reassigned.conv.id;
      storeRef.updateDispatch(dispatch.id, {
        targetConvId: reassigned.conv.id,
        targetConvTitle: reassigned.conv.title,
        targetCliType: reassigned.conv.cliType,
        spawnedWorker: reassigned.spawned,
      });
    }

    const nextStatus = check.ready ? 'queued' : 'waiting_deps';
    const updated = storeRef.updateDispatch(dispatch.id, {
      status: nextStatus,
      dispatchedAt: null,
      completedAt: null,
      reportedAt: null,
      error: '',
      awaitingHuman: false,
      retryCount: (dispatch.retryCount || 0) + 1,
    });
    if (updated) writeSpillRecord(updated);
    saveStore();
    broadcastDispatches({ withState: true });

    if (nextStatus === 'queued') enqueueForWorker(dispatch.id);
    return { ok: true, dispatch: findDispatch(dispatch.id) || updated };
  }

  function clearFinished() {
    if (typeof storeRef.clearFinishedDispatches === 'function') {
      storeRef.clearFinishedDispatches();
    }
    saveStore();
    broadcastDispatches({ withState: true });
    return listDispatches();
  }

  // ---------------- 回合与 PTY 生命周期钩子 ----------------

  function onConvTurnComplete(convId, turnData = {}) {
    const id = asId(convId);
    if (!id) return { handled: false };

    // 主控自身回合结束 -> 检查是否有待通知的新入队分控回报
    if (id === MASTER_CONV_ID) {
      if (pendingQueueItems().length) scheduleMasterFlush(masterFlushDelayMs);
      return { handled: true, role: 'master' };
    }

    const active = activeByConv.get(id);
    if (!active) {
      // 该分控刚完成一轮非派发对话，顺手推进它队列里可能排队的派发任务
      if ((queuesByConv.get(id) || []).length > 0) schedulePump(id, 450);
      return { handled: false };
    }

    // 忽略投递刚写入 PTY 瞬间产生的陈旧 idle 事件
    if (active.injectedAt && Date.now() - active.injectedAt < minTurnAgeMs) {
      return { handled: false, ignored: 'too_early' };
    }

    const dispatch = findDispatch(active.dispatchId);
    if (!dispatch) {
      clearActiveFor(id, active.dispatchId);
      return { handled: false };
    }

    const updated = completeDispatch(dispatch, {
      assistantResult: turnData.assistantResult || '',
      snippet: turnData.snippet || '',
      transcriptFile: transcriptFileFor(id),
    });
    return { handled: true, dispatch: updated };
  }

  function readPtyFallbackSnippet(convId) {
    try {
      const snap = ptyRef.snapshot ? ptyRef.snapshot(convId) : null;
      const raw = snap && typeof snap.data === 'string' ? snap.data : '';
      if (!raw) return '';
      const clean = raw
        .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
        .replace(/[\r]+/g, '\n')
        .trim();
      return clean.slice(-1600);
    } catch {
      return '';
    }
  }

  /**
   * Stop hook 漏触发兜底（例如远端 AGY/Claude/Codex 回到 waiting 提示符但未触发 Stop hook）：
   * 留出 1200ms 宽限期让 Stop hook 优先上报；若仍未收尾且 PTY 确认已空闲，
   * 自动读取最新会话记录（或终端尾部）完成派发、解锁下游 DAG 并唤醒主控！
   */
  function scheduleIdleCompletionCheck(convId, graceMs = 1200) {
    const id = asId(convId);
    const active = activeByConv.get(id);
    if (!active || active.idleCheckTimer) return;
    if (!active.injectedAt || Date.now() - active.injectedAt < 3000) return;

    const capturedActive = active;
    active.idleCheckTimer = setTimeout(() => {
      capturedActive.idleCheckTimer = null;
      if (activeByConv.get(id) !== capturedActive) return;
      const ptyStatus = safeStatusOf(id);
      if (ptyStatus !== 'waiting') return;
      const dispatch = findDispatch(capturedActive.dispatchId);
      if (!dispatch || dispatch.status !== 'running') return;

      const turn = readLatestTurn(id, 10000);
      const assistantResult =
        (turn && turn.found && turn.lastAssistantMessage) || readPtyFallbackSnippet(id);
      completeDispatch(dispatch, {
        assistantResult,
        snippet: makeSnippet(assistantResult, 240),
        transcriptFile: transcriptFileFor(id),
      });
    }, Math.max(200, Number(graceMs) || 1200));
    if (typeof active.idleCheckTimer.unref === 'function') active.idleCheckTimer.unref();
  }

  function onConvIdle(convId) {
    const id = asId(convId);
    if (!id) return;
    if (id === MASTER_CONV_ID) {
      if (pendingQueueItems().length) scheduleMasterFlush(masterFlushDelayMs);
      return;
    }
    if (activeByConv.has(id)) {
      scheduleIdleCompletionCheck(id, 1200);
      return;
    }
    if ((queuesByConv.get(id) || []).length > 0) {
      schedulePump(id, 200);
    }
  }

  function onPtyExit(convId, exitCode) {
    const id = asId(convId);
    if (!id || id === MASTER_CONV_ID) return;
    const active = activeByConv.get(id);
    if (!active) return;

    // 给 Stop hook 留出短暂落盘窗口，若仍处于活跃态则尝试抢救 transcript 或判失败。
    const capturedActive = active;
    const timer = setTimeout(() => {
      if (activeByConv.get(id) !== capturedActive) return;
      const dispatch = findDispatch(capturedActive.dispatchId);
      if (!dispatch) {
        clearActiveFor(id, capturedActive.dispatchId);
        return;
      }
      const turn = readLatestTurn(id, 8000);
      if (exitCode === 0 && turn.found && turn.lastAssistantMessage) {
        completeDispatch(dispatch, {
          assistantResult: turn.lastAssistantMessage,
          snippet: makeSnippet(turn.lastAssistantMessage, 240),
          transcriptFile: transcriptFileFor(id),
        });
        return;
      }
      failDispatch(
        dispatch.id,
        pick(
          `Worker process exited unexpectedly (code ${exitCode ?? 'unknown'})`,
          `分控进程意外退出（退出码 ${exitCode ?? '未知'}）`
        ),
        'failed'
      );
    }, 450);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function onConvReset(convId) {
    const id = asId(convId);
    if (!id || id === MASTER_CONV_ID) return;
    const active = activeByConv.get(id);
    if (active) {
      failDispatch(
        active.dispatchId,
        pick('Worker session was reset while executing dispatch', '分控会话在执行期间被重置'),
        'interrupted'
      );
    }
  }

  function onConvDeleted(convId) {
    const id = asId(convId);
    if (!id) return;
    const active = activeByConv.get(id);
    if (active) {
      failDispatch(
        active.dispatchId,
        pick('Worker conversation was deleted', '分控对话已被删除'),
        'cancelled'
      );
    }
    const queued = queuesByConv.get(id);
    if (Array.isArray(queued) && queued.length) {
      queuesByConv.delete(id);
      for (const dispatchId of queued) {
        cancelDispatch(dispatchId, pick('Worker conversation was deleted', '分控对话已被删除'));
      }
    }
  }

  // ---------------- Watchdog 独立看门狗（含孤儿状态自动自愈） ----------------

  function reconcileOrphanDispatches() {
    const all = listDispatches();
    let reconciled = false;
    for (const d of all) {
      if (!d || !d.id) continue;
      if (d.status === 'running' || d.status === 'starting') {
        const active = d.targetConvId ? activeByConv.get(d.targetConvId) : null;
        if (active && active.dispatchId === d.id) continue;
        // 内存中已无跟踪记录（如服务重启/异常中断遗留的孤儿状态）-> 立即自愈回收
        const ptyStatus = d.targetConvId ? safeStatusOf(d.targetConvId) : 'idle';
        if (ptyStatus === 'running' || ptyStatus === 'starting') continue;
        const turn = d.targetConvId ? readLatestTurn(d.targetConvId, 8000) : { found: false };
        if (turn.found && turn.lastAssistantMessage && d.dispatchedAt) {
          completeDispatch(d, {
            assistantResult: turn.lastAssistantMessage,
            snippet: makeSnippet(turn.lastAssistantMessage, 240),
            transcriptFile: transcriptFileFor(d.targetConvId),
          });
        } else {
          storeRef.updateDispatch(d.id, {
            status: 'interrupted',
            completedAt: nowIso(),
            error: pick(
              'Recovered stale running dispatch (worker not active)',
              '看门狗已回收陈旧的挂起分控状态（分控进程未在运行）'
            ),
          });
          writeSpillRecord(findDispatch(d.id));
          cascadeBlockDependents(d.id);
        }
        reconciled = true;
      } else if (d.status === 'waiting_deps') {
        const check = areDepsSatisfied(d);
        if (check.ready) {
          storeRef.updateDispatch(d.id, { status: 'queued', error: '' });
          writeSpillRecord(findDispatch(d.id));
          enqueueForWorker(d.id);
          reconciled = true;
        } else if (check.failedDep) {
          storeRef.updateDispatch(d.id, {
            status: 'blocked',
            completedAt: nowIso(),
            error: pick(
              `Blocked because upstream dispatch ${String(check.failedDep.id || '').slice(0, 8)} is ${check.failedDep.status}`,
              `前置依赖 ${String(check.failedDep.id || '').slice(0, 8)} 状态为 ${check.failedDep.status}`
            ),
          });
          writeSpillRecord(findDispatch(d.id));
          reconciled = true;
        }
      } else if (d.status === 'queued' && d.targetConvId) {
        const active = activeByConv.get(d.targetConvId);
        const q = queuesByConv.get(d.targetConvId) || [];
        if ((!active || active.dispatchId !== d.id) && !q.includes(d.id)) {
          enqueueForWorker(d.id);
          reconciled = true;
        }
      }
    }
    if (reconciled) {
      saveStore();
      broadcastDispatches({ withState: true });
      notifySettled();
    }
  }

  function runWatchdogTick() {
    const now = Date.now();
    for (const [convId, active] of activeByConv.entries()) {
      const dispatch = findDispatch(active.dispatchId);
      if (!dispatch) {
        clearActiveFor(convId, active.dispatchId);
        continue;
      }
      const timeoutMs = clampTimeout(dispatch.timeoutMs);
      if (now - active.startedAt > timeoutMs) {
        onDispatchTimeout(convId, active);
        continue;
      }
      if (
        dispatch.status === 'running' &&
        active.injectedAt &&
        now - active.injectedAt > 5000
      ) {
        const ptyStatus = safeStatusOf(convId);
        if (TERMINAL_GONE.includes(ptyStatus) || ptyStatus === 'idle') {
          onPtyExit(convId, -1);
        } else if (ptyStatus === 'waiting') {
          // Worker 已回到空闲提示符但 Stop hook 未触发 -> 自动兜底收尾并唤醒主控
          scheduleIdleCompletionCheck(convId, 800);
        }
      }
    }
    reconcileOrphanDispatches();
    // 有未通知队列项时按当前策略尝试唤醒/打断主控
    if (pendingQueueItems().length && shouldAutoReport({ autoReport: true })) {
      const masterStatus = safeStatusOf(MASTER_CONV_ID);
      if (masterStatus === 'waiting' || (shouldInterruptOnReport() && masterStatus === 'running')) {
        flushMasterInbox().catch(() => {});
      }
    }
  }

  function startWatchdog() {
    if (watchdogTimer) return;
    watchdogTimer = setInterval(() => {
      try {
        runWatchdogTick();
      } catch (error) {
        console.error('[dispatcher] watchdog tick failed:', error.message);
      }
    }, Math.max(1000, Number(watchdogIntervalMs) || WATCHDOG_INTERVAL_MS));
    if (typeof watchdogTimer.unref === 'function') watchdogTimer.unref();
  }

  function stop() {
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    if (masterFlushTimer) {
      clearTimeout(masterFlushTimer);
      masterFlushTimer = null;
    }
    for (const active of activeByConv.values()) {
      if (active && active.timer) clearTimeout(active.timer);
    }
  }

  function reset() {
    stop();
    activeByConv.clear();
    queuesByConv.clear();
    fallbackQueue.length = 0;
    lastInterruptAt = 0;
    lastTakeAt = 0;
    notifyingMaster = false;
    startWatchdog();
  }

  // ---------------- 查询 / Chain of Recall ----------------

  function getDispatchDetail(dispatchId) {
    const dispatch = findDispatch(dispatchId);
    if (!dispatch) return null;
    const spilled = readSpillRecord(dispatch.id);
    return {
      ...dispatch,
      deliveredPrompt: spilled?.deliveredPrompt || '',
      assistantResult: spilled?.assistantResult || '',
      spilled: Boolean(spilled),
    };
  }

  function getWorkerOutput(convId) {
    const id = asId(convId);
    const found = storeRef.findConversation ? storeRef.findConversation(id) : null;
    if (!found || !found.conv) return null;
    const turn = readLatestTurn(id, 12000);
    return {
      convId: found.conv.id,
      convTitle: found.conv.title,
      nodeId: found.node.id,
      nodeTitle: found.node.title,
      cliType: found.conv.cliType,
      status: safeStatusOf(id),
      transcriptFile: transcriptFileFor(id),
      activeDispatchId: activeByConv.get(id)?.dispatchId || null,
      queuedCount: (queuesByConv.get(id) || []).length,
      lastUserPrompt: turn.lastUserPrompt || '',
      lastAssistantMessage: turn.lastAssistantMessage || '',
      found: Boolean(turn.found),
    };
  }

  function getSummary({ status = 'all' } = {}) {
    const all = listDispatches();
    const filter = String(status || 'all').trim().toLowerCase();
    let filtered = all;
    if (filter === 'active') {
      filtered = all.filter((item) => ACTIVE_STATUSES.has(item.status) || item.status === 'awaiting_human');
    } else if (filter === 'completed') {
      filtered = all.filter((item) => item.status === 'completed');
    } else if (filter === 'failed') {
      filtered = all.filter((item) => TERMINAL_FAILURE_STATUSES.has(item.status));
    }
    const queueSummary = listQueue({ state: 'all' }).counts;
    return {
      counts: {
        total: all.length,
        active: all.filter((item) => ACTIVE_STATUSES.has(item.status)).length,
        awaitingHuman: all.filter((item) => item.status === 'awaiting_human').length,
        completed: all.filter((item) => item.status === 'completed').length,
        failed: all.filter((item) => TERMINAL_FAILURE_STATUSES.has(item.status)).length,
        pendingMasterReports: queueSummary.unconsumed,
        queuePending: queueSummary.pending,
        queueUnconsumed: queueSummary.unconsumed,
      },
      dispatches: filtered,
    };
  }

  startWatchdog();

  return {
    dispatchTask,
    dispatchBatch,
    steerWorker,
    cancelDispatch,
    retryDispatch,
    clearFinished,
    listDispatches,
    findDispatch,
    hasActiveDispatch,
    getDispatchDetail,
    getWorkerOutput,
    getSummary,
    listQueue,
    peekQueueItem,
    takeQueueItem,
    takeAllQueueItems,
    dismissQueueItem,
    clearResolvedQueue,
    notifyMasterQueueNow,
    pollQueueForHook,
    onConvTurnComplete,
    onConvIdle,
    onPtyExit,
    onConvReset,
    onConvDeleted,
    flushMasterInbox,
    runWatchdogTick,
    reset,
    stop,
    // 仅供测试与调试
    _activeByConv: activeByConv,
    _queuesByConv: queuesByConv,
  };
}

module.exports = {
  createDispatcher,
  ACTIVE_STATUSES,
  TERMINAL_FAILURE_STATUSES,
  RETRYABLE_STATUSES,
  DEFAULT_TIMEOUT_MS,
};
