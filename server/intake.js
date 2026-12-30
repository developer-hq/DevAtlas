'use strict';

/**
 * DevAtlas Tier-1 -> Tier-2 Requirement Intake Controller (Intake -> Master).
 *
 * 三级分发体系：
 *  Tier 1（入口 Agent · 多个并发）：按 grill-me 方式逐分支向用户提问澄清需求边界，
 *    明确后通过 intake-ctl.js 提交结构化需求规格书（Handoff）。
 *  Tier 2（主控 Agent · 全局唯一）：按需接收入口递交的已确认需求，拆解并派发给图谱分控。
 *  Tier 3（DevAtlas 图谱分控 Worker · 并行/DAG）：在各自任务组目录与 Skills 下执行。
 *
 * 支持三种递交策略（mode）：
 *  - wait_master（默认）：等待主控处于空闲且无在途分控派发时顺序递交（背压排队）。
 *  - immediate：不等待后台分控，只要主控自身终端处于等待输入态即刻插队递交。
 *  - interrupt：紧急阻断——若主控正在输出，发送 ESC 礼貌中断当前轮，稍候即刻递交。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LIVE_PTY = ['waiting', 'running', 'starting'];
const TERMINAL_GONE = ['exited', 'stopped', 'stopping'];
const READY_TIMEOUT_MS = 20000;
const READY_POLL_MS = 120;
const PUMP_INTERVAL_MS = 1500;
const INTERRUPT_SETTLE_MS = 600;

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

function createIntakeController(options = {}) {
  const {
    store: storeOption,
    pty: ptyOption,
    registry: registryOption,
    dispatcher = null,
    notifications = null,
    broadcast = null,
    readyTimeoutMs = READY_TIMEOUT_MS,
    interruptSettleMs = INTERRUPT_SETTLE_MS,
    pumpIntervalMs = PUMP_INTERVAL_MS,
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
  };

  const MASTER_CONV_ID = storeRef.MASTER_CONV_ID || 'master-chat';
  let deliveringId = null;
  let pumpTimer = null;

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

  function specFilePath(handoffId) {
    return path.join(getDataDir(), 'intakes', `${asId(handoffId)}.json`);
  }

  function safeBroadcast(message) {
    if (typeof broadcast !== 'function') return;
    try {
      broadcast(message);
    } catch (error) {
      console.error('[intake] broadcast failed:', error.message);
    }
  }

  function saveStore() {
    try {
      if (typeof storeRef.saveNow === 'function') storeRef.saveNow();
      else if (typeof storeRef.saveSoon === 'function') storeRef.saveSoon();
    } catch (error) {
      console.error('[intake] save failed:', error.message);
    }
  }

  function listHandoffs() {
    try {
      return typeof storeRef.listIntakeHandoffs === 'function'
        ? storeRef.listIntakeHandoffs() || []
        : [];
    } catch {
      return [];
    }
  }

  function findHandoff(id) {
    const value = asId(id);
    if (!value) return null;
    try {
      return typeof storeRef.findIntakeHandoff === 'function'
        ? storeRef.findIntakeHandoff(value)
        : listHandoffs().find((item) => item && item.id === value) || null;
    } catch {
      return null;
    }
  }

  function broadcastHandoffs({ withState = true } = {}) {
    if (withState) {
      try {
        safeBroadcast({ type: 'state', state: storeRef.get() });
      } catch {}
    }
    safeBroadcast({
      type: 'intake-handoffs',
      handoffs: listHandoffs(),
    });
  }

  function safeStatusOf(convId) {
    try {
      return typeof ptyRef.statusOf === 'function' ? ptyRef.statusOf(convId) : 'idle';
    } catch {
      return 'idle';
    }
  }

  function providerFor(conv) {
    if (!conv || !registryRef || typeof registryRef.get !== 'function') return null;
    try {
      return registryRef.get(conv.cliType) || null;
    } catch {
      return null;
    }
  }

  function activeDispatchCount() {
    if (!dispatcher || typeof dispatcher.getSummary !== 'function') return 0;
    try {
      const summary = dispatcher.getSummary({ status: 'active' });
      return Number(summary?.counts?.active || 0);
    } catch {
      return 0;
    }
  }

  function getMasterStatus() {
    const masterChat = storeRef.getMasterChat ? storeRef.getMasterChat() : null;
    const status = safeStatusOf(MASTER_CONV_ID);
    const live = LIVE_PTY.includes(status);
    const activeDispatches = activeDispatchCount();
    const queuedHandoffs = listHandoffs().filter((h) => h && h.status === 'queued').length;
    const masterBusy = status === 'running' || status === 'starting';
    const busy = masterBusy || activeDispatches > 0 || Boolean(deliveringId);
    const busyReason = masterBusy
      ? 'master_running'
      : activeDispatches > 0
        ? 'workers_active'
        : deliveringId
          ? 'delivering_handoff'
          : 'idle';
    return {
      masterId: MASTER_CONV_ID,
      cliType: masterChat?.cliType || 'claude',
      status,
      live,
      busy,
      masterBusy,
      busyReason,
      activeDispatches,
      queuedHandoffs,
      autoDispatch: masterChat?.autoDispatch !== false,
    };
  }

  function writeSpecFile(handoff) {
    if (!handoff || !handoff.id) return '';
    const file = specFilePath(handoff.id);
    const payload = {
      protocol: 'devatlas-intake-spec/v1',
      ...handoff,
      updatedAt: nowIso(),
    };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
      return file;
    } catch (error) {
      console.error('[intake] write spec file failed:', error.message);
      return '';
    }
  }

  function buildMasterHandoffPrompt(handoff) {
    const en = isEnglish();
    const modeLabel =
      handoff.mode === 'interrupt'
        ? en
          ? 'INTERRUPT / URGENT'
          : '紧急阻断插队'
        : handoff.mode === 'immediate'
          ? en
            ? 'IMMEDIATE'
            : '主控空闲即发'
          : en
            ? 'WAIT_MASTER'
            : '顺序等待主控';

    if (en) {
      const lines = [
        `[${handoff.token}] Requirement Handoff from Intake Agent "${handoff.intakeTitle || handoff.intakeId}" (${modeLabel})`,
        `- Handoff ID: ${handoff.id}`,
        `- Title: ${handoff.title}`,
      ];
      if (handoff.summary) lines.push(`- Summary: ${handoff.summary}`);
      if (handoff.goal) lines.push(`- Goal: ${handoff.goal}`);
      if (handoff.scope) lines.push(`- Scope: ${handoff.scope}`);
      if (handoff.decisions?.length) {
        lines.push('- Confirmed Decisions:');
        for (const d of handoff.decisions) lines.push(`  - ${d}`);
      }
      if (handoff.boundaries?.length) {
        lines.push('- Boundaries & Non-Goals:');
        for (const b of handoff.boundaries) lines.push(`  - ${b}`);
      }
      if (handoff.acceptance) lines.push(`- Acceptance Criteria: ${handoff.acceptance}`);
      if (handoff.suggestedNodes?.length) {
        lines.push(`- Suggested Task Groups: ${handoff.suggestedNodes.join(', ')}`);
      }
      if (handoff.specFile) lines.push(`- Full Spec File: ${handoff.specFile}`);
      lines.push('');
      lines.push(
        'Action (FAST): The requirement above is already clarified. In ONE step, call `master-ctl.js action sync-pipeline` to automatically update/create the matching task group cards + pipeline dependency edges AND launch `dispatches` in parallel/DAG — do not stall or re-interview.'
      );
      return lines.join('\n');
    }

    const lines = [
      `[${handoff.token}] 来自入口 Agent「${handoff.intakeTitle || handoff.intakeId}」的已澄清需求（${modeLabel}）`,
      `- 需求递交 ID：${handoff.id}`,
      `- 需求标题：${handoff.title}`,
    ];
    if (handoff.summary) lines.push(`- 一句话摘要：${handoff.summary}`);
    if (handoff.goal) lines.push(`- 核心目标：${handoff.goal}`);
    if (handoff.scope) lines.push(`- 涉及范围：${handoff.scope}`);
    if (handoff.decisions?.length) {
      lines.push('- 已与用户确认的决策：');
      for (const d of handoff.decisions) lines.push(`  - ${d}`);
    }
    if (handoff.boundaries?.length) {
      lines.push('- 明确边界 / 不做什么：');
      for (const b of handoff.boundaries) lines.push(`  - ${b}`);
    }
    if (handoff.acceptance) lines.push(`- 验收标准：${handoff.acceptance}`);
    if (handoff.suggestedNodes?.length) {
      lines.push(`- 建议涉及的任务组：${handoff.suggestedNodes.join('、')}`);
    }
    if (handoff.specFile) lines.push(`- 完整需求规格文件：${handoff.specFile}`);
    lines.push('');
    lines.push(
      '请立即高效执行：该需求已澄清完毕，不要拖延或重复追问。请优先使用一次 `master-ctl.js action sync-pipeline` 原子同步画布任务组卡片、调整整体 Pipeline 依赖连线，并在同一命令的 `dispatches` 中直接派发给对应分控 Agent 并行/按 DAG 立刻执行！'
    );
    return lines.join('\n');
  }

  function waitForMasterReady(timeoutMs, { afterStart = false } = {}) {
    return new Promise((resolve) => {
      const found = storeRef.findConversation ? storeRef.findConversation(MASTER_CONV_ID) : null;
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
        const status = safeStatusOf(MASTER_CONV_ID);
        if (TERMINAL_GONE.includes(status)) return resolve(status);
        const elapsed = Date.now() - startedAt;
        if (status === 'waiting') {
          if (!afterStart) return resolve(status);
          if (elapsed >= minWarmupMs) {
            let snapshotText = '';
            let session = null;
            try {
              const snap = ptyRef.snapshot ? ptyRef.snapshot(MASTER_CONV_ID) : null;
              snapshotText = snap && typeof snap.data === 'string' ? snap.data : '';
            } catch {}
            try {
              session = ptyRef.getSession ? ptyRef.getSession(MASTER_CONV_ID) : null;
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

  function injectMasterPrompt(payload) {
    const found = storeRef.findConversation ? storeRef.findConversation(MASTER_CONV_ID) : null;
    if (!found || !found.conv) return false;
    const provider = providerFor(found.conv);
    const steps =
      (provider &&
        typeof provider.formatHandoffInput === 'function' &&
        provider.formatHandoffInput(payload)) ||
      [{ data: `${payload}\r`, delayMs: 0 }];
    const normalized =
      Array.isArray(steps) && steps.length ? steps : [{ data: `${payload}\r`, delayMs: 0 }];

    let sent = false;
    try {
      sent = ptyRef.input(MASTER_CONV_ID, normalized[0].data) !== false;
    } catch {
      sent = false;
    }
    if (!sent) return false;

    for (const step of normalized.slice(1)) {
      if (!step || typeof step.data !== 'string') continue;
      const delayMs = Math.max(0, Number(step.delayMs) || 0);
      const timer = setTimeout(() => {
        if (step.retryOnlyIfNotRunning && safeStatusOf(MASTER_CONV_ID) === 'running') return;
        try {
          ptyRef.input(MASTER_CONV_ID, step.data);
        } catch {}
      }, delayMs);
      if (typeof timer.unref === 'function') timer.unref();
    }
    return true;
  }

  // ---------------- 队列优先级与递交泵 ----------------

  function pickNextEligible() {
    const queued = listHandoffs()
      .filter((item) => item && item.status === 'queued')
      .slice()
      .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
    if (!queued.length) return null;

    const status = safeStatusOf(MASTER_CONV_ID);
    const masterBusy = status === 'running' || status === 'starting';
    const workersBusy = activeDispatchCount() > 0;

    // 1. interrupt 最高优先级：任何时刻均可立即触发（必要时中断主控当前轮）
    const interruptItem = queued.find((item) => item.mode === 'interrupt');
    if (interruptItem) return interruptItem;

    // 2. immediate 次优先级：只要主控自身不在输出中即可递交（无需等后台分控完成）
    if (!masterBusy) {
      const immediateItem = queued.find(
        (item) => item.mode === 'immediate' || item.priority === 'urgent'
      );
      if (immediateItem) return immediateItem;
    }

    // 3. wait_master（默认）：主控空闲且当前无在途分控任务时顺序递交
    if (!masterBusy && !workersBusy) {
      return queued[0] || null;
    }
    return null;
  }

  async function executeDelivery(handoff, { forceInterrupt = false } = {}) {
    if (!handoff || deliveringId) return { ok: false, busy: true };
    deliveringId = handoff.id;

    storeRef.updateIntakeHandoff(handoff.id, { status: 'delivering', error: '' });
    broadcastHandoffs({ withState: true });

    try {
      let masterStatus = safeStatusOf(MASTER_CONV_ID);
      if (!LIVE_PTY.includes(masterStatus)) {
        try {
          ptyRef.start(MASTER_CONV_ID);
        } catch (error) {
          throw new Error(
            pick(
              `Failed to auto-start Master Agent: ${error.message}`,
              `自动启动主控 Agent 失败：${error.message}`
            )
          );
        }
        const ready = await waitForMasterReady(readyTimeoutMs, { afterStart: true });
        if (TERMINAL_GONE.includes(ready) || ready === 'not-ready' || !LIVE_PTY.includes(safeStatusOf(MASTER_CONV_ID))) {
          throw new Error(
            pick('Master Agent did not become ready in time', '主控 Agent 未能及时就绪')
          );
        }
      } else if (
        (handoff.mode === 'interrupt' || forceInterrupt) &&
        masterStatus === 'running'
      ) {
        // 礼貌中断主控当前生成轮次（ESC 不会杀死 CLI 进程），稍作缓冲再注入紧急需求。
        try {
          ptyRef.input(MASTER_CONV_ID, '\x1b');
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(interruptSettleMs) || 0)));
      }

      const fresh = findHandoff(handoff.id) || handoff;
      const prompt = buildMasterHandoffPrompt(fresh);
      const sent = injectMasterPrompt(prompt);
      if (!sent) {
        throw new Error(
          pick('Master terminal is not accepting input', '主控终端当前无法写入')
        );
      }

      const delivered = storeRef.updateIntakeHandoff(handoff.id, {
        status: 'delivered',
        deliveredAt: nowIso(),
        error: '',
      });
      if (delivered) writeSpecFile(delivered);

      if (fresh.intakeId && typeof storeRef.updateIntakeChat === 'function') {
        storeRef.updateIntakeChat(fresh.intakeId, {
          stage: 'delivered',
          activeHandoffId: fresh.id,
        });
      }

      saveStore();
      broadcastHandoffs({ withState: true });

      if (notifications && typeof notifications.emitFlowNotice === 'function') {
        try {
          notifications.emitFlowNotice({
            convId: MASTER_CONV_ID,
            title: pick('Clarified requirement handed off to Master', '入口需求已递交主控'),
            snippet: fresh.title || fresh.summary,
            detail: fresh.goal || fresh.summary || fresh.title,
            event: 'intake-delivered',
          });
        } catch {}
      }

      return { ok: true, handoff: delivered || fresh };
    } catch (error) {
      const msg = error?.message || String(error);
      const failed = storeRef.updateIntakeHandoff(handoff.id, {
        status: 'failed',
        error: msg,
      });
      if (failed) writeSpecFile(failed);
      if (handoff.intakeId && typeof storeRef.updateIntakeChat === 'function') {
        storeRef.updateIntakeChat(handoff.intakeId, { stage: 'interviewing' });
      }
      saveStore();
      broadcastHandoffs({ withState: true });
      return { ok: false, error: msg, handoff: failed };
    } finally {
      deliveringId = null;
    }
  }

  function pumpQueue() {
    if (deliveringId) return false;
    const next = pickNextEligible();
    if (!next) return false;
    executeDelivery(next).catch((error) => {
      console.error('[intake] pumpQueue delivery error:', error.message);
    });
    return true;
  }

  // ---------------- 对外动作 ----------------

  function submitHandoff(payload = {}) {
    const intakeId = asId(payload.intakeId);
    const intake = intakeId && storeRef.findIntakeChat ? storeRef.findIntakeChat(intakeId) : null;
    const title = String(payload.title || payload.summary || '').trim();
    const goal = String(payload.goal || payload.summary || title).trim();
    if (!title && !goal) {
      throw badInput('title or goal is required to submit a requirement to Master', 400);
    }

    const mode = ['wait_master', 'immediate', 'interrupt'].includes(payload.mode)
      ? payload.mode
      : intake?.deliveryMode || 'immediate';
    const priority =
      payload.priority === 'urgent' || mode === 'interrupt' ? 'urgent' : 'normal';
    const id = crypto.randomUUID();
    const record = storeRef.addIntakeHandoff({
      id,
      intakeId: intake ? intake.id : intakeId,
      intakeTitle: intake ? intake.title : String(payload.intakeTitle || 'Intake Agent'),
      title: title || goal.slice(0, 80),
      summary: String(payload.summary || title || goal).trim(),
      goal,
      scope: String(payload.scope || '').trim(),
      decisions: Array.isArray(payload.decisions) ? payload.decisions : [],
      boundaries: Array.isArray(payload.boundaries) ? payload.boundaries : [],
      acceptance: String(payload.acceptance || '').trim(),
      suggestedNodes: Array.isArray(payload.suggestedNodes) ? payload.suggestedNodes : [],
      mode,
      priority,
      status: 'queued',
      specFile: specFilePath(id),
    });
    if (!record) throw badInput('Failed to store intake handoff', 500);

    const file = writeSpecFile(record);
    if (file && file !== record.specFile) {
      storeRef.updateIntakeHandoff(record.id, { specFile: file });
    }

    if (intake && typeof storeRef.updateIntakeChat === 'function') {
      const titlePatch =
        intake.titleSource === 'pending' && record.title
          ? { title: record.title.slice(0, 36), titleSource: 'auto' }
          : {};
      storeRef.updateIntakeChat(intake.id, {
        ...titlePatch,
        stage: 'queued',
        activeHandoffId: record.id,
      });
    }

    saveStore();
    broadcastHandoffs({ withState: true });

    const triggeredImmediately = pumpQueue();
    const latest = findHandoff(record.id) || record;
    const queuedList = listHandoffs().filter((item) => item && item.status === 'queued');
    const queuePosition = queuedList.findIndex((item) => item.id === latest.id) + 1;

    return {
      ok: true,
      handoff: latest,
      triggeredImmediately,
      queuePosition,
      masterStatus: getMasterStatus(),
    };
  }

  async function deliverNow(handoffId, { forceInterrupt = false } = {}) {
    const handoff = findHandoff(handoffId);
    if (!handoff) return { ok: false, status: 404, error: pick('Handoff not found', '需求递交记录不存在') };
    if (!['queued', 'failed'].includes(handoff.status)) {
      return {
        ok: false,
        status: 409,
        error: pick(
          `Handoff is already ${handoff.status}`,
          `该需求当前状态为 ${handoff.status}，无法重新递交`
        ),
      };
    }
    if (deliveringId) {
      return {
        ok: false,
        status: 409,
        error: pick('Another handoff is currently being delivered', '正在递交另一条需求，请稍候'),
      };
    }
    storeRef.updateIntakeHandoff(handoff.id, {
      status: 'queued',
      mode: forceInterrupt ? 'interrupt' : 'immediate',
      error: '',
    });
    return executeDelivery(findHandoff(handoff.id) || handoff, { forceInterrupt });
  }

  function cancelHandoff(handoffId, reason = '') {
    const handoff = findHandoff(handoffId);
    if (!handoff) return { ok: false, status: 404, error: pick('Handoff not found', '需求递交记录不存在') };
    if (!['queued', 'failed'].includes(handoff.status)) {
      return {
        ok: false,
        status: 409,
        error: pick(
          `Cannot cancel handoff in state ${handoff.status}`,
          `当前状态（${handoff.status}）不可取消`
        ),
      };
    }
    const updated = storeRef.updateIntakeHandoff(handoff.id, {
      status: 'cancelled',
      error: String(reason || '').trim() || pick('Cancelled', '已取消'),
    });
    if (updated) writeSpecFile(updated);
    if (handoff.intakeId && typeof storeRef.updateIntakeChat === 'function') {
      storeRef.updateIntakeChat(handoff.intakeId, { stage: 'interviewing', activeHandoffId: null });
    }
    saveStore();
    broadcastHandoffs({ withState: true });
    return { ok: true, handoff: updated };
  }

  function clearFinished() {
    if (typeof storeRef.clearFinishedIntakeHandoffs === 'function') {
      storeRef.clearFinishedIntakeHandoffs();
    }
    saveStore();
    broadcastHandoffs({ withState: true });
    return listHandoffs();
  }

  function onMasterIdle() {
    pumpQueue();
  }

  function onDispatchSettled() {
    pumpQueue();
  }

  function startPumpTimer() {
    if (pumpTimer) return;
    pumpTimer = setInterval(() => {
      try {
        pumpQueue();
      } catch (error) {
        console.error('[intake] periodic pump failed:', error.message);
      }
    }, Math.max(1000, Number(pumpIntervalMs) || PUMP_INTERVAL_MS));
    if (typeof pumpTimer.unref === 'function') pumpTimer.unref();
  }

  function stop() {
    if (pumpTimer) {
      clearInterval(pumpTimer);
      pumpTimer = null;
    }
    deliveringId = null;
  }

  function reset() {
    stop();
    startPumpTimer();
  }

  startPumpTimer();

  return {
    getMasterStatus,
    listHandoffs,
    findHandoff,
    submitHandoff,
    deliverNow,
    cancelHandoff,
    clearFinished,
    pumpQueue,
    onMasterIdle,
    onDispatchSettled,
    reset,
    stop,
  };
}

module.exports = {
  createIntakeController,
};
