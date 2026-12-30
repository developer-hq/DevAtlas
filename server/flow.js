'use strict';

/**
 * DevAtlas Chat-level A2A Flow Control Engine.
 *
 * 把「上下文交接」升级为严格受控的聊天级 A2A 流向：
 *  - 每条流控连线最多触发 1 次（硬性单发上限，防止无限递归）
 *  - 目标会话严格 1-by-1 串行处理，绝不批量合并
 *  - 建链、激活、运行时三层环路熔断
 *  - ask_human_only 模式下由 CLI Hook 强制只读，必须向人类提问
 *
 * 所有依赖通过 options 注入，方便单测；缺省时回落到真实模块。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { hasTranscript } = require('./context');

const A2A_TOKEN_RE = /DevAtlas-A2A:F-[0-9a-f]{8}/g;
const MAX_A2A_HOPS = 8;
const FLOW_MAX_FIRES = 1;

const TURN_DEDUPE_MS = 1500;
const A2A_TIMEOUT_MS = 5 * 60 * 1000;
const READY_TIMEOUT_MS = 18000;
const READY_POLL_MS = 80;
const TERMINAL_GONE = ['exited', 'stopped', 'stopping'];
const LIVE_PTY = ['waiting', 'running', 'starting'];

const NEED_HUMAN_RE =
  /请.*确认|请.*指示|需要.*确认|向人类提问|A2A_NEED_HUMAN|请问您|你希望我|please confirm|need (?:your )?confirmation|should i|would you like|let me know how|waiting for your (?:input|confirmation)/i;

const GUARD_REASON_ASK_HUMAN =
  '上游流控连线未指定如何使用结果，Hook 强制只读保护：仅允许读取工作目录资源并向人类提问，禁止擅自修改代码或执行命令。';
const GUARD_REASON_AUTO_EXEC =
  'A2A 自动执行模式：禁止调用 DevAtlas 流控 API 递归触发其他会话。';
const GUARD_REASON_ASK_HUMAN_EN =
  'The upstream flow link did not specify how to use the result. Hook read-only protection is active: you may only read resources in the working directory and ask a human; do not modify code or run commands.';
const GUARD_REASON_AUTO_EXEC_EN =
  'A2A auto-execute mode: do not call the DevAtlas flow API to recursively trigger other sessions.';

function asId(value) {
  return String(value == null ? '' : value).trim();
}

function nowIso() {
  return new Date().toISOString();
}

function metaShape(value) {
  const meta = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    a2aMessageId:
      typeof meta.a2aMessageId === 'string' && meta.a2aMessageId ? meta.a2aMessageId : null,
    mode: meta.mode === 'auto_exec' || meta.mode === 'ask_human_only' ? meta.mode : null,
    blockReason:
      typeof meta.blockReason === 'string' && meta.blockReason ? meta.blockReason : null,
    awaitingHuman: Boolean(meta.awaitingHuman),
    sourceSummarySnippet:
      typeof meta.sourceSummarySnippet === 'string' && meta.sourceSummarySnippet
        ? meta.sourceSummarySnippet
        : null,
  };
}

function isShellConv(conv) {
  return String((conv && conv.cliType) || '').trim().toLowerCase() === 'shell';
}

function createFlowController(options = {}) {
  const {
    pty: ptyOption,
    store: storeOption,
    registry: registryOption,
    handoff = null,
    notifications = null,
    broadcast = null,
    onA2aDispatch = null,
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
  const ptyRef =
    ptyOption ||
    {
      statusOf: () => 'idle',
      start: () => {
        throw new Error('PTY 未注入');
      },
      input: () => false,
      snapshot: () => ({ data: '' }),
      resolveCwd: () => {
        try {
          return storeRef.get().project.root;
        } catch {
          return '';
        }
      },
    };

  function getDataDir() {
    if (storeRef.DATA_DIR) return storeRef.DATA_DIR;
    try {
      return path.join(storeRef.ROOT || process.cwd(), 'data');
    } catch {
      return path.join(process.cwd(), 'data');
    }
  }

  function isEnglish() {
    try {
      return typeof storeRef.getLanguage === 'function' && storeRef.getLanguage(storeRef.get()) === 'en';
    } catch {
      return false;
    }
  }

  /** Pick the English or Chinese variant for human-visible flow text. */
  function pick(en, zh) {
    return isEnglish() ? en : zh;
  }

  // ---------------- 内存状态 ----------------

  const busyConvs = new Map(); // convId -> { since, reason }
  const completedTurns = new Map(); // convId -> { at, turnId, snippet, assistantResult }
  const activeByTarget = new Map(); // targetConvId -> active
  const queues = new Map(); // targetConvId -> [{ linkId, a2aMessageId, turnInfo, chain }]
  const pausedTargets = new Map(); // targetConvId -> { reason, linkId, messageId, since, humanReplied }
  const guards = new Map(); // convId -> { mode, linkId, messageId, reason }
  const recentTurnFingerprints = new Map(); // convId -> { key, at }

  // ---------------- 基础工具 ----------------

  function send(message) {
    if (typeof broadcast !== 'function') return;
    try {
      broadcast(message);
    } catch (error) {
      console.error('[flow] broadcast failed:', error.message);
    }
  }

  function broadcastState() {
    try {
      send({ type: 'state', state: storeRef.get() });
    } catch (error) {
      console.error('[flow] state broadcast failed:', error.message);
    }
  }

  function broadcastFlow() {
    send({ type: 'flow-state', flowState: getFlowSnapshot() });
  }

  function saveStore() {
    try {
      if (typeof storeRef.saveNow === 'function') storeRef.saveNow();
      else if (typeof storeRef.saveSoon === 'function') storeRef.saveSoon();
    } catch (error) {
      console.error('[flow] save failed:', error.message);
    }
  }

  function findLink(linkId) {
    const id = asId(linkId);
    if (!id) return null;
    try {
      if (typeof storeRef.findConvLink === 'function') return storeRef.findConvLink(id);
      const links = storeRef.listConvLinks ? storeRef.listConvLinks() : [];
      return links.find((link) => link.id === id) || null;
    } catch {
      return null;
    }
  }

  function listLinks() {
    try {
      return typeof storeRef.listConvLinks === 'function' ? storeRef.listConvLinks() || [] : [];
    } catch {
      return [];
    }
  }

  function findConv(convId) {
    const id = asId(convId);
    if (!id) return null;
    try {
      return typeof storeRef.findConversation === 'function'
        ? storeRef.findConversation(id)
        : null;
    } catch {
      return null;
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

  function transcriptFileFor(convId) {
    const found = findConv(convId);
    if (!found) return null;
    // 尚未启动过的全新会话：绝不做 session 发现，否则可能把同一 cwd 下
    // 无关的历史会话误绑定进来，导致刚建好的连线被错误触发。
    if (!found.conv.startedBefore) {
      if (!found.conv.sessionId) return null;
    }
    const provider = providerFor(found.conv);
    if (!provider) return null;
    if (
      !found.conv.sessionId &&
      found.conv.startedBefore &&
      typeof ptyRef.tryBindSession === 'function'
    ) {
      try {
        ptyRef.tryBindSession(found.conv.id);
      } catch (error) {
        console.error('[flow] tryBindSession failed:', error.message);
      }
    }
    const fresh = findConv(convId) || found;
    try {
      if (typeof provider.sessionFile !== 'function') return null;
      return provider.sessionFile(resolveCwd(fresh.node), fresh.conv.sessionId) || null;
    } catch {
      return null;
    }
  }

  function hasSourceTranscript(convId) {
    return hasTranscript(transcriptFileFor(convId));
  }

  function isConvBusy(convId) {
    const id = asId(convId);
    if (!id) return false;
    if (busyConvs.has(id)) return true;
    const status = safeStatusOf(id);
    return status === 'running' || status === 'starting';
  }

  function handoffLocked(convId) {
    if (!handoff || typeof handoff.getLockedState !== 'function') return false;
    try {
      const state = handoff.getLockedState() || {};
      return Boolean(state[convId] && state[convId].locked);
    } catch {
      return false;
    }
  }

  function emitFlowNotice(payload) {
    if (!notifications || typeof notifications.emitFlowNotice !== 'function') return;
    try {
      notifications.emitFlowNotice(payload);
    } catch (error) {
      console.error('[flow] emitFlowNotice failed:', error.message);
    }
  }

  function schedulePump(targetConvId, delayMs) {
    const timer = setTimeout(() => {
      try {
        pumpTargetQueue(targetConvId);
      } catch (error) {
        console.error('[flow] scheduled pump failed:', error.message);
      }
    }, Math.max(0, Number(delayMs) || 0));
    if (typeof timer.unref === 'function') timer.unref();
  }

  // ---------------- 环路检测 ----------------

  /**
   * 在「源 -> 目标」新增/激活一条流控边之前，检查加入后是否形成环。
   * 图由所有未 blocked 的流控连线构成；返回从 target 能否走回 source。
   */
  function wouldCreateCycle(sourceConvId, targetConvId, excludeLinkId = null) {
    const source = asId(sourceConvId);
    const target = asId(targetConvId);
    if (!source || !target) return { cycle: false, path: [] };
    if (source === target) return { cycle: true, path: [source, target] };

    const adjacency = new Map();
    for (const link of listLinks()) {
      if (!link) continue;
      if (excludeLinkId && link.id === excludeLinkId) continue;
      if ((link.kind || 'context') !== 'flow') continue;
      if (link.flowState === 'blocked') continue;
      const from = asId(link.sourceConvId);
      const to = asId(link.targetConvId);
      if (!from || !to) continue;
      if (!adjacency.has(from)) adjacency.set(from, []);
      adjacency.get(from).push(to);
    }

    const parents = new Map([[target, null]]);
    const queue = [target];
    while (queue.length) {
      const node = queue.shift();
      if (node === source) {
        const pathNodes = [];
        let cursor = node;
        while (cursor !== null && cursor !== undefined) {
          pathNodes.unshift(cursor);
          cursor = parents.get(cursor);
        }
        return { cycle: true, path: pathNodes };
      }
      const nexts = adjacency.get(node) || [];
      for (const next of nexts) {
        if (parents.has(next)) continue;
        parents.set(next, node);
        queue.push(next);
      }
    }
    return { cycle: false, path: [] };
  }

  // ---------------- A2A prompt / 协议信封 ----------------

  function readLatestAssistant(conv, cwd, provider) {
    if (!conv || !provider || typeof provider.latestTurn !== 'function') return '';
    try {
      const latest = provider.latestTurn(cwd, conv.sessionId, 6000);
      return String((latest && latest.lastAssistantMessage) || '').trim();
    } catch {
      return '';
    }
  }

  function buildA2aPrompt({
    link,
    sourceConv,
    targetConv,
    turnInfo,
    provider,
    a2aMessageId,
    mode,
    sourceCwd,
    transcriptFile,
  }) {
    const en = isEnglish();
    const cliLabel = (provider && provider.label) || sourceConv.cliType || 'CLI';
    const sourceSummary =
      String((turnInfo && turnInfo.assistantResult) || '').trim() ||
      readLatestAssistant(sourceConv, sourceCwd, provider) ||
      String((link.flowMeta && link.flowMeta.sourceSummarySnippet) || '').trim() ||
      (en
        ? '(The upstream produced no visible text summary this round; read the transcript file yourself.)'
        : '（上游本轮没有可见文本总结，请自行阅读记录文件）');
    const sharedDir = sourceCwd || resolveCwd(targetConv.node) || '';
    const transcript = transcriptFile || (en ? '(no transcript file yet)' : '（暂无记录文件）');

    if (en) {
      const parts = [
        `[${link.promptToken}] DevAtlas A2A Flow Message`,
        mode === 'auto_exec'
          ? 'Execution mode: auto-execute · handle only this link'
          : 'Execution mode: ask-human mode · Hook is strictly read-only',
        `- A2A message ID: ${a2aMessageId}`,
        `- Upstream chat: ${sourceConv.title || 'Untitled chat'} (${cliLabel})`,
        `- Shared working directory: ${sharedDir || '(unknown)'} (the directory is shared, so you can inspect upstream code/file artifacts directly)`,
        `- Upstream transcript: ${transcript}`,
        'Upstream summary:',
        sourceSummary.slice(0, 4000),
        'Handle only this link. If you need to accumulate results from multiple links, write them to a document first and summarize later; never blindly merge them in one pass.',
      ];
      if (mode === 'auto_exec') {
        parts.push('Task requirement:');
        parts.push(
          String(link.prompt || '').trim() ||
            'Continue the current task from the upstream result, and explain the changes and how you verified them when done.'
        );
      } else {
        parts.push(
          'Missing human instruction: inspect the upstream artifacts in the shared working directory read-only, understand them, then pause and ask the human how to use these results (for example the integration approach or next action). Do not modify files, run commands, or recursively trigger other agents.'
        );
      }
      parts.push(
        'Safety fallback: whenever something is unclear or uncertain, stop and ask the human; never improvise or recursively trigger other agents.'
      );
      return parts.join('\n');
    }

    const parts = [
      `[${link.promptToken}] DevAtlas A2A 流控消息`,
      mode === 'auto_exec'
        ? '执行模式：自动执行模式 · 仅处理本条连线'
        : '执行模式：需向人类提问模式 · Hook 严格只读保护',
      `- A2A 消息 ID：${a2aMessageId}`,
      `- 上游会话：${sourceConv.title || '未命名对话'}（${cliLabel}）`,
      `- 共享工作目录：${sharedDir || '（未知）'}（由于工作目录是公用，可直接查看上游产出的代码/文件资源）`,
      `- 上游记录文件：${transcript}`,
      '上游摘要：',
      sourceSummary.slice(0, 4000),
      '本次仅处理这一条连线，如需积累多条连线结果可先写入文档再汇总，切勿一次盲目合并。',
    ];
    if (mode === 'auto_exec') {
      parts.push('任务要求：');
      parts.push(
        String(link.prompt || '').trim() ||
          '请根据上游结果继续推进当前任务，并在完成后说明改动与验证方式。'
      );
    } else {
      parts.push(
        '人类指令缺失：请只读查看共享工作目录中的上游资源，理解后暂停，必须向人类提问该如何使用这些结果（例如整合方式或下一步动作）；禁止擅自修改文件、执行命令或递归触发其他 Agent。'
      );
    }
    parts.push(
      '安全兜底：所有搞不懂或不确定的地方立即停止并向人类提问兜底，严禁乱走或递归触发其他 Agent。'
    );
    return parts.join('\n');
  }

  function writeEnvelope({
    a2aMessageId,
    link,
    sourceConv,
    targetConv,
    cwd,
    transcriptFile,
    summary,
    mode,
    hops,
    visited,
  }) {
    const payload = {
      protocol: 'devatlas-a2a/v1',
      messageId: a2aMessageId,
      linkId: link.id,
      sourceConvId: link.sourceConvId,
      targetConvId: link.targetConvId,
      sourceTitle: sourceConv ? sourceConv.title || '' : '',
      sourceCli: sourceConv ? sourceConv.cliType || '' : '',
      targetTitle: targetConv ? targetConv.title || '' : '',
      cwd: cwd || '',
      transcriptFile: transcriptFile || null,
      summary: String(summary || '').slice(0, 6000),
      instruction: typeof link.prompt === 'string' ? link.prompt : '',
      mode,
      hops,
      visited,
      createdAt: nowIso(),
    };
    try {
      const dir = path.join(getDataDir(), 'a2a');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `${a2aMessageId}.json`),
        JSON.stringify(payload, null, 2),
        'utf8'
      );
    } catch (error) {
      console.error('[flow] a2a envelope write failed:', error.message);
    }
    return payload;
  }

  // ---------------- 入队 / 串行泵 ----------------

  /**
   * 把一条 armed 流控连线入队。同步完成单发计数与状态占用，
   * 保证并发/重复事件下也绝不会触发第二次。
   */
  function enqueueFlowLink(link, turnInfo = null, chain = {}) {
    if (!link || !link.id) return false;
    const fresh = findLink(link.id);
    if (!fresh || (fresh.kind || 'context') !== 'flow') return false;
    if (
      Number(fresh.flowFireCount || 0) >= FLOW_MAX_FIRES ||
      ['queued', 'transmitting', 'completed', 'blocked'].includes(fresh.flowState)
    ) {
      return false;
    }

    const targetConvId = asId(fresh.targetConvId);
    const sourceFound = findConv(fresh.sourceConvId);
    const targetFound = findConv(targetConvId);
    if (!sourceFound || !targetFound) return false;

    // 默认开启 auto_exec 让各目录 Agent 之间可直接自主交互推进，不再因未写自定义指令而锁成只读等待人工。
    const explicitAskHuman = metaShape(fresh.flowMeta).mode === 'ask_human_only';
    const mode = explicitAskHuman ? 'ask_human_only' : 'auto_exec';
    const a2aMessageId = crypto.randomUUID();
    const summary = String((turnInfo && turnInfo.assistantResult) || '').slice(0, 6000);
    const snippet = String(
      (turnInfo && turnInfo.snippet) ||
        summary.replace(/\s+/g, ' ').slice(0, 240) ||
        ''
    ).slice(0, 240);
    const sourceCwd = resolveCwd(sourceFound.node) || resolveCwd(targetFound.node);
    const transcriptFile = transcriptFileFor(fresh.sourceConvId);
    const hops = Number(chain && chain.hops) || 0;
    const visited =
      Array.isArray(chain && chain.visited) && chain.visited.length
        ? chain.visited.slice()
        : [fresh.sourceConvId, targetConvId];

    storeRef.updateConvLink(fresh.id, {
      flowState: 'queued',
      status: 'delivering',
      flowFireCount: FLOW_MAX_FIRES,
      flowTriggeredAt: nowIso(),
      flowMeta: {
        ...metaShape(fresh.flowMeta),
        a2aMessageId,
        mode,
        blockReason: null,
        awaitingHuman: false,
        sourceSummarySnippet: snippet || null,
      },
    });

    writeEnvelope({
      a2aMessageId,
      link: fresh,
      sourceConv: sourceFound.conv,
      targetConv: targetFound.conv,
      cwd: sourceCwd,
      transcriptFile,
      summary,
      mode,
      hops,
      visited,
    });

    const queue = queues.get(targetConvId) || [];
    if (!queue.some((item) => item.linkId === fresh.id)) {
      queue.push({
        linkId: fresh.id,
        a2aMessageId,
        turnInfo: turnInfo || null,
        chain: { hops, visited },
        createdAt: Date.now(),
      });
      queues.set(targetConvId, queue);
    }

    saveStore();
    broadcastState();
    broadcastFlow();
    pumpTargetQueue(targetConvId);
    return true;
  }

  function pumpTargetQueue(targetConvId) {
    const id = asId(targetConvId);
    if (!id) return false;
    // 严格 1-by-1 串行：目标正在处理、被人类暂停、上下文交接锁定或仍在生成时都不出队。
    // 出队后 runPump 会同步写入 activeByTarget，之后所有重入都会在这里被挡住。
    if (activeByTarget.has(id)) return false;
    if (pausedTargets.has(id)) return false;
    if (handoffLocked(id)) return false;
    if (isConvBusy(id)) return false;

    const queue = queues.get(id);
    if (!Array.isArray(queue) || !queue.length) return false;
    const item = queue.shift();
    if (!queue.length) queues.delete(id);
    else queues.set(id, queue);
    if (!item) return false;

    runPump(id, item).catch((error) => {
      console.error('[flow] pump failed:', error.message);
      const link = findLink(item.linkId);
      if (link && activeByTarget.has(id)) {
        failLink(link, pick(`A2A flow error: ${error.message}`, `A2A 流控异常：${error.message}`));
      }
    });
    return true;
  }

  async function runPump(targetConvId, item) {
    const link = findLink(item.linkId);
    const targetFound = findConv(targetConvId);
    if (!link || (link.kind || 'context') !== 'flow') {
      // 失效条目直接丢弃，并继续消费目标队列里的下一条。
      broadcastFlow();
      schedulePump(targetConvId, 300);
      return;
    }
    if (!targetFound) {
      failLink(link, pick('The target chat no longer exists; the A2A message was not delivered', '目标对话已不存在，A2A 消息未投递'));
      return;
    }
    if (isShellConv(targetFound.conv)) {
      failLink(link, pick('Bash terminals cannot participate in A2A flow control', 'Bash 终端不能参与 A2A 流控'));
      return;
    }
    const sourceFound = findConv(link.sourceConvId);
    if (!sourceFound) {
      failLink(link, pick('The upstream chat no longer exists; the A2A message was blocked', '上游对话已不存在，A2A 消息被拦截'));
      return;
    }
    if (isShellConv(sourceFound.conv)) {
      failLink(link, pick('Bash terminals cannot participate in A2A flow control', 'Bash 终端不能参与 A2A 流控'));
      return;
    }

    const meta = metaShape(link.flowMeta);
    const mode = meta.mode === 'ask_human_only' ? 'ask_human_only' : 'auto_exec';
    const active = {
      linkId: link.id,
      sourceConvId: link.sourceConvId,
      sourceTitle: sourceFound.conv.title || '',
      messageId: item.a2aMessageId || meta.a2aMessageId || '',
      mode,
      startedAt: Date.now(),
      hopCount: Number(item.chain && item.chain.hops) || 0,
      visited:
        Array.isArray(item.chain && item.chain.visited) && item.chain.visited.length
          ? item.chain.visited.slice()
          : [link.sourceConvId, targetConvId],
      timer: null,
    };
    activeByTarget.set(targetConvId, active);
    busyConvs.set(targetConvId, { since: Date.now(), reason: 'a2a_exec' });
    guards.set(
      targetConvId,
      mode === 'ask_human_only'
        ? {
            mode: 'ask_human_only',
            linkId: link.id,
            messageId: active.messageId,
            reason: isEnglish() ? GUARD_REASON_ASK_HUMAN_EN : GUARD_REASON_ASK_HUMAN,
          }
        : {
            mode: 'auto_exec',
            linkId: link.id,
            messageId: active.messageId,
            reason: isEnglish() ? GUARD_REASON_AUTO_EXEC_EN : GUARD_REASON_AUTO_EXEC,
          }
    );
    // 安全兜底：从占用目标的那一刻开始计时，任何崩溃 / 卡死都不会永久锁住目标。
    active.timer = setTimeout(() => onA2aTimeout(targetConvId, active), A2A_TIMEOUT_MS);
    if (typeof active.timer.unref === 'function') active.timer.unref();
    broadcastFlow();

    try {
      const status = safeStatusOf(targetConvId);
      if (!LIVE_PTY.includes(status)) {
        try {
          ptyRef.start(targetConvId);
        } catch (error) {
          failLink(link, pick(`Failed to start the target terminal: ${error.message}`, `目标终端启动失败：${error.message}`));
          return;
        }
        const ready = await waitForReady(targetConvId, READY_TIMEOUT_MS, { afterStart: true });
        if (activeByTarget.get(targetConvId) !== active) return;
        if (TERMINAL_GONE.includes(ready) || ready === 'not-ready') {
          failLink(link, pick('The target terminal did not become ready; the A2A message was not delivered', '目标终端未能就绪，A2A 消息未投递'));
          return;
        }
        if (!LIVE_PTY.includes(safeStatusOf(targetConvId))) {
          failLink(link, pick('The target terminal did not become ready; the A2A message was not delivered', '目标终端未能就绪，A2A 消息未投递'));
          return;
        }
      }

      const sourceProvider = providerFor(sourceFound.conv);
      const targetProvider = providerFor(targetFound.conv) || sourceProvider;
      const sourceCwd = resolveCwd(sourceFound.node) || resolveCwd(targetFound.node);
      const transcriptFile = transcriptFileFor(link.sourceConvId);
      const turnInfo =
        item.turnInfo || completedTurns.get(link.sourceConvId) || null;
      const payload = buildA2aPrompt({
        link,
        sourceConv: sourceFound.conv,
        targetConv: targetFound.conv,
        turnInfo,
        provider: sourceProvider,
        a2aMessageId: active.messageId,
        mode,
        sourceCwd,
        transcriptFile,
      });
      const steps =
        (targetProvider &&
          typeof targetProvider.formatHandoffInput === 'function' &&
          targetProvider.formatHandoffInput(payload)) ||
        [{ data: `${payload}\r`, delayMs: 0 }];
      const normalizedSteps = Array.isArray(steps) && steps.length
        ? steps
        : [{ data: `${payload}\r`, delayMs: 0 }];

      storeRef.updateConvLink(link.id, {
        flowState: 'transmitting',
        status: 'delivering',
        flowDeliveredAt: nowIso(),
      });

      const first = normalizedSteps[0];
      let sent = false;
      try {
        sent = ptyRef.input(targetConvId, first.data) !== false;
      } catch {
        sent = false;
      }
      if (!sent) {
        failLink(link, pick('The target terminal is not running; the A2A message was not delivered', '目标终端未运行，A2A 消息未投递'));
        return;
      }

      // 时间线：A2A 指令已经注入目标 PTY，为这一次工作爆发开启运行记录。
      if (typeof onA2aDispatch === 'function') {
        try {
          onA2aDispatch({
            convId: targetConvId,
            sourceConvId: link.sourceConvId,
            sourceTitle: sourceFound.conv.title || '',
            instruction: link.prompt || '',
            messageId: active.messageId,
            mode,
          });
        } catch (error) {
          console.error('[flow] onA2aDispatch hook failed:', error.message);
        }
      }

      for (const step of normalizedSteps.slice(1)) {
        if (!step || typeof step.data !== 'string') continue;
        const delayMs = Math.max(0, Number(step.delayMs) || 0);
        if (!delayMs) {
          try {
            ptyRef.input(targetConvId, step.data);
          } catch {}
          continue;
        }
        const timer = setTimeout(() => {
          if (activeByTarget.get(targetConvId) !== active) return;
          // 与 handoff 一致：补充回车仅在目标尚未开始运行时才发送，避免重复提交。
          if (step.retryOnlyIfNotRunning && safeStatusOf(targetConvId) === 'running') return;
          try {
            ptyRef.input(targetConvId, step.data);
          } catch {}
        }, delayMs);
        if (typeof timer.unref === 'function') timer.unref();
      }

      saveStore();
      broadcastState();
      broadcastFlow();
    } catch (error) {
      console.error('[flow] delivery failed:', error.message);
      failLink(link, pick(`A2A delivery failed: ${error.message}`, `A2A 投递失败：${error.message}`));
    }
  }

  function waitForReady(convId, timeoutMs, { afterStart = false } = {}) {
    return new Promise((resolve) => {
      const found = findConv(convId);
      let ready = { minWarmupMs: 2200, isReady: () => true };
      try {
        if (found) {
          const provider = providerFor(found.conv);
          if (provider && typeof provider.getReadyConfig === 'function') {
            ready = provider.getReadyConfig() || ready;
          }
        }
      } catch (error) {
        console.error('[flow] getReadyConfig failed:', error.message);
      }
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

  // ---------------- 失败 / 超时熔断 ----------------

  function failLink(link, reason) {
    const fresh = link && link.id ? findLink(link.id) : null;
    const targetConvId = asId(
      (fresh && fresh.targetConvId) || (link && link.targetConvId) || ''
    );
    if (fresh && fresh.flowState !== 'completed') {
      storeRef.updateConvLink(fresh.id, {
        flowState: 'blocked',
        status: 'draft',
        flowMeta: { ...metaShape(fresh.flowMeta), blockReason: reason },
      });
    }
    const active = targetConvId ? activeByTarget.get(targetConvId) : null;
    if (active && active.linkId === (fresh && fresh.id ? fresh.id : link && link.id)) {
      if (active.timer) clearTimeout(active.timer);
      activeByTarget.delete(targetConvId);
    }
    if (targetConvId) {
      guards.delete(targetConvId);
      const busy = busyConvs.get(targetConvId);
      if (busy && busy.reason === 'a2a_exec') busyConvs.delete(targetConvId);
    }
    saveStore();
    broadcastState();
    broadcastFlow();
    emitFlowNotice({
      convId: targetConvId,
      title: pick('A2A flow circuit breaker tripped', 'A2A 流控已熔断'),
      snippet: reason,
      detail: reason,
      event: 'a2a-blocked',
    });
    // 让当前 runPump 的 pumping 锁释放后再尝试下一条。
    if (targetConvId) schedulePump(targetConvId, 600);
  }

  function markBlocked(link, reason) {
    if (!link || !link.id) return;
    const fresh = findLink(link.id);
    if (!fresh) return;
    storeRef.updateConvLink(fresh.id, {
      flowState: 'blocked',
      status: 'draft',
      flowMeta: { ...metaShape(fresh.flowMeta), blockReason: reason },
    });
    saveStore();
    broadcastState();
    emitFlowNotice({
      convId: fresh.targetConvId,
      title: pick('A2A flow circuit breaker tripped', 'A2A 流控已熔断'),
      snippet: reason,
      detail: reason,
      event: 'a2a-blocked',
    });
  }

  function onA2aTimeout(targetConvId, active) {
    if (activeByTarget.get(targetConvId) !== active) return;
    if (active.timer) clearTimeout(active.timer);
    activeByTarget.delete(targetConvId);
    guards.delete(targetConvId);
    const busy = busyConvs.get(targetConvId);
    if (busy && busy.reason === 'a2a_exec') busyConvs.delete(targetConvId);

    const link = findLink(active.linkId);
    if (link && link.flowState !== 'completed') {
      const reason = pick(
        'The target session did not finish this round within 5 minutes; the flow lock was released to avoid a permanent stall.',
        '目标会话超过 5 分钟未完成本轮，已释放流控锁防止永久卡死'
      );
      storeRef.updateConvLink(link.id, {
        flowState: 'blocked',
        status: 'draft',
        flowMeta: { ...metaShape(link.flowMeta), blockReason: reason },
      });
      emitFlowNotice({
        convId: targetConvId,
        title: pick('A2A flow timed out', 'A2A 流控超时熔断'),
        snippet: reason,
        detail: reason,
        event: 'a2a-timeout',
      });
    }
    saveStore();
    broadcastState();
    broadcastFlow();
    schedulePump(targetConvId, 600);
  }

  // ---------------- 连线激活 / 停用 ----------------

  function activateLink(linkId) {
    const link = findLink(linkId);
    if (!link) return { ok: false, status: 404, error: pick('Link not found', '连线不存在') };
    if ((link.kind || 'context') !== 'flow') {
      return {
        ok: false,
        status: 400,
        error: pick('Only flow links can be activated', '只有流控连线可以激活'),
      };
    }
    const sourceFound = findConv(link.sourceConvId);
    const targetFound = findConv(link.targetConvId);
    if (!sourceFound || !targetFound) {
      return {
        ok: false,
        status: 404,
        error: pick('A chat on either end of the link does not exist', '连线两端的对话不存在'),
      };
    }
    if (isShellConv(sourceFound.conv) || isShellConv(targetFound.conv)) {
      return {
        ok: false,
        status: 400,
        error: pick('Bash terminals cannot participate in A2A flow control', 'Bash 终端不能参与 A2A 流控'),
      };
    }
    if (Number(link.flowFireCount || 0) >= FLOW_MAX_FIRES || link.flowState === 'completed') {
      return {
        ok: false,
        status: 409,
        error: pick(
          'Each link can communicate over A2A only once, and this link is already complete',
          '每条连线最多只能 A2A 通信 1 次，该连线已完成'
        ),
      };
    }
    if (link.flowState === 'queued' || link.flowState === 'transmitting') {
      return {
        ok: false,
        status: 409,
        error: pick('This flow link is queued or transmitting', '该流控连线正在队列或传输中'),
      };
    }
    const cycle = wouldCreateCycle(link.sourceConvId, link.targetConvId, link.id);
    if (cycle.cycle) {
      return {
        ok: false,
        status: 409,
        error: pick(
          'A flow cycle was detected (A → … → A) and blocked to prevent infinite loops and recursion',
          '检测到流控环路（A → … → A），已拦截以防死循环与无限递归'
        ),
      };
    }

    const updated = storeRef.updateConvLink(link.id, {
      flowState: 'armed',
      status: 'delivering',
      flowMeta: { ...metaShape(link.flowMeta), blockReason: null },
    });
    saveStore();
    broadcastState();
    broadcastFlow();

    // 上游已经完成过一轮：立即入队；目标若仍在忙，会保留在队列里等它结束。
    // 只有真正启动过的会话（或本轮引擎已记录过完成回合）才允许立即触发，
    // 避免全新未启动会话被误判为「已有产出」而空跑一次。
    if (
      !isConvBusy(link.sourceConvId) &&
      (completedTurns.has(link.sourceConvId) ||
        (sourceFound.conv.startedBefore && hasSourceTranscript(link.sourceConvId)))
    ) {
      enqueueFlowLink(
        updated || link,
        completedTurns.get(link.sourceConvId) || null,
        {}
      );
    }

    return {
      ok: true,
      link: findLink(link.id),
      flowState: getFlowSnapshot(),
    };
  }

  function deactivateLink(linkId) {
    const link = findLink(linkId);
    if (!link) return { ok: false, status: 404, error: pick('Link not found', '连线不存在') };
    if ((link.kind || 'context') !== 'flow') {
      return {
        ok: false,
        status: 400,
        error: pick('Only flow links can be deactivated', '只有流控连线可以停用'),
      };
    }
    if (link.flowState !== 'armed') {
      return {
        ok: false,
        status: 409,
        error: pick(
          'Only armed flow links can be deactivated',
          '只有已激活（armed）状态的流控连线可以停用'
        ),
      };
    }
    const updated = storeRef.updateConvLink(link.id, {
      flowState: 'idle',
      status: 'draft',
      flowMeta: { ...metaShape(link.flowMeta), blockReason: null },
    });
    saveStore();
    broadcastState();
    broadcastFlow();
    return { ok: true, link: updated, flowState: getFlowSnapshot() };
  }

  // ---------------- 回合生命周期 ----------------

  function onUserPrompt(convId, line) {
    const id = asId(convId);
    if (!id) return;
    busyConvs.set(id, { since: Date.now(), reason: 'user_prompt' });
    const paused = pausedTargets.get(id);
    if (paused) {
      // 人类回复了目标会话的提问：解除只读保护，让它继续执行人类的答复。
      paused.humanReplied = true;
      pausedTargets.set(id, paused);
      guards.delete(id);
    }
    broadcastFlow();
  }

  function onConvRunning(convId) {
    const id = asId(convId);
    if (!id) return;
    if (!busyConvs.has(id)) busyConvs.set(id, { since: Date.now(), reason: 'running' });
    broadcastFlow();
  }

  function onConvTurnComplete(convId, turnData = {}) {
    const id = asId(convId);
    if (!id) return { ok: false };
    const data = turnData && typeof turnData === 'object' ? turnData : {};
    const turnId = data.turnId == null ? '' : String(data.turnId);
    const snippet = String(data.snippet || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240);
    const fingerprint = `${turnId}|${snippet}`;
    const now = Date.now();
    const prevFingerprint = recentTurnFingerprints.get(id);
    if (
      prevFingerprint &&
      prevFingerprint.key === fingerprint &&
      now - prevFingerprint.at < TURN_DEDUPE_MS
    ) {
      return { ok: true, deduped: true };
    }
    recentTurnFingerprints.set(id, { key: fingerprint, at: now });

    const assistantResult = String(data.assistantResult || '').slice(0, 6000);
    completedTurns.set(id, {
      at: now,
      turnId,
      assistantResult,
      snippet,
    });
    busyConvs.delete(id);

    const active = activeByTarget.get(id) || null;
    let askedHuman = false;
    let paused = false;

    if (active) {
      // Case A：该对话刚完成一条由 A2A 投递的回合。
      if (active.timer) clearTimeout(active.timer);
      activeByTarget.delete(id);
      guards.delete(id);
      askedHuman =
        active.mode === 'ask_human_only' || NEED_HUMAN_RE.test(assistantResult);
      const link = findLink(active.linkId);
      if (link) {
        storeRef.updateConvLink(link.id, {
          flowState: 'completed',
          status: 'locked',
          flowCompletedAt: nowIso(),
          flowMeta: { ...metaShape(link.flowMeta), awaitingHuman: askedHuman },
        });
      }
      saveStore();
      broadcastState();
      if (askedHuman) {
        emitFlowNotice({
          convId: id,
          title: pick('A2A upstream is waiting for human confirmation', 'A2A 上游等待人类确认'),
          snippet:
            snippet ||
            assistantResult.slice(0, 120) ||
            pick('The target chat is asking the human a question', '目标会话正在向人类提问'),
          detail: assistantResult.slice(0, 4000),
          event: 'a2a-ask-human',
        });
      }
      const waiting = queues.get(id) || [];
      if (askedHuman && waiting.length > 0) {
        pausedTargets.set(id, {
          reason: 'awaiting_human',
          linkId: active.linkId,
          messageId: active.messageId,
          since: now,
          humanReplied: false,
        });
        paused = true;
      } else {
        schedulePump(id, 600);
      }
    } else if (pausedTargets.has(id) && pausedTargets.get(id).humanReplied === true) {
      // Case B：人类已回复暂停中的目标，继续消费下一条排队连线。
      pausedTargets.delete(id);
      guards.delete(id);
      schedulePump(id, 600);
    } else if (!pausedTargets.has(id) && ((queues.get(id) || []).length > 0)) {
      // Case C：目标自己刚跑完一轮用户提示，队列里有等待中的 A2A 连线。
      schedulePump(id, 500);
    }

    // Case D：从本次完成的对话向外触发所有 armed 流控连线。
    const outgoing = listLinks().filter(
      (link) =>
        (link.kind || 'context') === 'flow' &&
        link.sourceConvId === id &&
        link.flowState === 'armed'
    );
    if (outgoing.length) {
      const visited = active
        ? [...(Array.isArray(active.visited) && active.visited.length ? active.visited : [id])]
        : [id];
      const hops = (active && Number(active.hopCount) ? Number(active.hopCount) : 0) + 1;
      for (const link of outgoing) {
        if (Number(link.flowFireCount || 0) >= FLOW_MAX_FIRES) continue;
        if (visited.includes(link.targetConvId)) {
          markBlocked(
            link,
            pick(
              'A runtime loop was detected; the Hook circuit breaker stopped it to prevent an infinite loop',
              '运行时检测到循环链路，已由 Hook 熔断阻止死循环'
            )
          );
          continue;
        }
        if (hops > MAX_A2A_HOPS) {
          markBlocked(
            link,
            pick(
              'The A2A chain depth exceeded the limit and was blocked to prevent infinite recursion',
              'A2A 链路深度超过上限，已熔断防止无限递归'
            )
          );
          continue;
        }
        enqueueFlowLink(link, completedTurns.get(id) || null, {
          hops,
          visited: [...visited, link.targetConvId],
        });
      }
    }

    broadcastFlow();
    return { ok: true, askedHuman, paused };
  }

  function resumeTarget(targetConvId) {
    const id = asId(targetConvId);
    if (!id) return { ok: false, status: 400, error: pick('Missing target chat', '缺少目标对话') };
    pausedTargets.delete(id);
    guards.delete(id);
    broadcastFlow();
    pumpTargetQueue(id);
    return { ok: true, flowState: getFlowSnapshot() };
  }

  // ---------------- 清理 ----------------

  function cleanupConv(convId, { markActiveBlocked = false } = {}) {
    const id = asId(convId);
    if (!id) return { ok: false };
    const active = activeByTarget.get(id) || null;
    if (active) {
      if (active.timer) clearTimeout(active.timer);
      if (markActiveBlocked) {
        const link = findLink(active.linkId);
        if (link && link.flowState !== 'completed') {
          storeRef.updateConvLink(link.id, {
            flowState: 'blocked',
            status: 'draft',
            flowMeta: {
              ...metaShape(link.flowMeta),
              blockReason: pick(
                'The target chat was reset or deleted; the A2A transfer was interrupted',
                '目标会话已重置或删除，A2A 传输已中断'
              ),
            },
          });
          saveStore();
        }
      }
    }
    activeByTarget.delete(id);
    busyConvs.delete(id);
    queues.delete(id);
    pausedTargets.delete(id);
    guards.delete(id);
    completedTurns.delete(id);
    recentTurnFingerprints.delete(id);
    broadcastFlow();
    return { ok: true };
  }

  function onSessionReset(convId) {
    return cleanupConv(convId, { markActiveBlocked: true });
  }

  function onConvDeleted(convId) {
    return cleanupConv(convId, { markActiveBlocked: true });
  }

  function reset() {
    for (const active of activeByTarget.values()) {
      if (active && active.timer) clearTimeout(active.timer);
    }
    busyConvs.clear();
    completedTurns.clear();
    activeByTarget.clear();
    queues.clear();
    pausedTargets.clear();
    guards.clear();
    recentTurnFingerprints.clear();
  }

  function stop() {
    for (const active of activeByTarget.values()) {
      if (active && active.timer) clearTimeout(active.timer);
    }
  }

  // ---------------- 对外快照 ----------------

  function getFlowSnapshot() {
    const busy = {};
    for (const [convId, entry] of busyConvs) {
      busy[convId] = { since: entry.since, reason: entry.reason };
    }
    const active = {};
    for (const [convId, entry] of activeByTarget) {
      active[convId] = {
        linkId: entry.linkId,
        sourceConvId: entry.sourceConvId,
        sourceTitle: entry.sourceTitle,
        messageId: entry.messageId,
        mode: entry.mode,
        startedAt: entry.startedAt,
        hopCount: entry.hopCount,
        visited: [...entry.visited],
      };
    }
    const queuesSnapshot = {};
    for (const [convId, list] of queues) {
      queuesSnapshot[convId] = list.map((item) => item.linkId);
    }
    const paused = {};
    for (const [convId, entry] of pausedTargets) {
      paused[convId] = {
        reason: entry.reason,
        linkId: entry.linkId,
        messageId: entry.messageId,
        since: entry.since,
        humanReplied: Boolean(entry.humanReplied),
      };
    }
    const guardSnapshot = {};
    for (const [convId, entry] of guards) {
      guardSnapshot[convId] = { ...entry };
    }
    const turns = {};
    for (const [convId, entry] of completedTurns) {
      turns[convId] = {
        at: entry.at,
        turnId: entry.turnId,
        snippet: entry.snippet,
      };
    }
    return {
      busy,
      active,
      queues: queuesSnapshot,
      paused,
      guards: guardSnapshot,
      completedTurns: turns,
      maxHops: MAX_A2A_HOPS,
      updatedAt: nowIso(),
    };
  }

  function getGuard(convId) {
    const id = asId(convId);
    const guard = id ? guards.get(id) : null;
    if (guard) return { ...guard };
    return { mode: 'normal', linkId: null, messageId: null, reason: null };
  }

  return {
    // 连线生命周期
    activateLink,
    deactivateLink,
    wouldCreateCycle,
    // 回合生命周期
    onUserPrompt,
    onConvRunning,
    onConvTurnComplete,
    // 队列
    enqueueFlowLink,
    pumpTargetQueue,
    resumeTarget,
    // 清理
    onSessionReset,
    onConvDeleted,
    reset,
    stop,
    // 查询
    getFlowSnapshot,
    getGuard,
    isConvBusy,
    // 仅供测试/调试观察内部状态
    _busyConvs: busyConvs,
    _completedTurns: completedTurns,
    _activeByTarget: activeByTarget,
    _queues: queues,
    _pausedTargets: pausedTargets,
    _guards: guards,
    _recentTurnFingerprints: recentTurnFingerprints,
  };
}

module.exports = {
  createFlowController,
  A2A_TOKEN_RE,
  MAX_A2A_HOPS,
};
