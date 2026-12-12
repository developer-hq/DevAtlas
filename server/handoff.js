const fs = require('fs');
const store = require('./store');
const claude = require('./claude');
const { registry, normalizeCliType } = require('./cli/registry');
const { buildBatchExtractPrompt, hasTranscript } = require('./context');

// 上下文连线 token：`DevAtlas-Ctx:L-xxxxxxxx`，由 store.addConvLink 生成。
const TOKEN_RE = /DevAtlas-Ctx:L-[0-9a-f]{8}/g;
const LOCK_TIMEOUT_MS = 120 * 1000; // 安全兜底：120 秒仍未完成本轮回复则强制解锁
const TRANSCRIPT_RETRY_MS = 800; // transcript 刚写入可能尚未落盘，允许短暂重查一次
const READY_TIMEOUT_MS = 15000; // 新启动终端最多等待 15 秒进入空闲态
const BUSY_WAIT_MS = 15000; // 目标正在生成回复时最多等待 15 秒回到空闲态
const READY_POLL_MS = 150;
const TERMINAL_GONE = ['exited', 'stopped', 'stopping'];

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (timer.unref) timer.unref();
  });
}

/**
 * 对话上下文连线状态机：
 *   发送投递 -> 前端交互锁定 -> 回复完成校验 -> 连线固化 -> 低开销周期自检
 *
 * @param {object}   options
 * @param {object}   options.pty       server/pty.js 的 manager
 * @param {function} options.broadcast WebSocket 广播函数
 * @param {object}   [options.store]   可注入的 store（测试用）
 * @param {object}   [options.claude]  可注入的 claude 模块（测试用）
 */
function createHandoffManager(options = {}) {
  const {
    pty,
    broadcast = null,
    store: storeModule = store,
    claude: claudeModule = claude,
    registry: registryModule = registry,
  } = options;
  // 历史测试只注入 claude 模块：此时 claude 对话优先用它，其余 CLI 仍走 registry。
  // 显式注入 registry（或使用默认）时，一律按 conv.cliType 路由到对应 provider。
  const customClaudeOnly = claudeModule !== claude && registryModule === registry;

  function providerForConv(conv) {
    const cliType = normalizeCliType(conv?.cliType);
    if (cliType === 'claude' && customClaudeOnly) return claudeModule;
    return registryModule.get(cliType);
  }

  // targetConvId -> { linkIds, startedAt, promptSent, sawRunningAfterSend, finalizing, timer }
  const activeLocks = new Map();
  // convId -> { file, mtimeMs, size, tokens: Set<string> }
  const transcriptCache = new Map();
  let verifyTimer = null;

  // ---------------- 广播 ----------------

  function send(message) {
    if (typeof broadcast !== 'function') return;
    try {
      broadcast(message);
    } catch (error) {
      console.error('[handoff] broadcast failed:', error.message);
    }
  }

  function broadcastState() {
    try {
      send({ type: 'state', state: storeModule.get() });
    } catch (error) {
      console.error('[handoff] state broadcast failed:', error.message);
    }
  }

  function broadcastHandoff(convId, locked, linkIds, finalized, extra = {}) {
    send({
      ...extra,
      type: 'conv-handoff',
      convId,
      locked,
      linkIds: [...linkIds],
      finalized,
    });
  }

  // ---------------- 内部工具 ----------------

  function findLink(id) {
    if (typeof storeModule.findConvLink === 'function') return storeModule.findConvLink(id);
    return storeModule.listConvLinks().find((link) => link.id === id) || null;
  }

  function cwdOf(node) {
    try {
      return pty.resolveCwd(node);
    } catch {
      return '';
    }
  }

  function transcriptFileInfo(convId) {
    const found = storeModule.findConversation(convId);
    if (!found) return { found: null, file: null, exists: false };
    // AGY / Codex 启动时没有预生成 sessionId：读记录前先尝试懒绑定。
    if (!found.conv.sessionId && pty && typeof pty.tryBindSession === 'function') {
      try {
        pty.tryBindSession(convId);
      } catch (error) {
        console.error('[handoff] tryBindSession failed:', error.message);
      }
    }
    let file = null;
    try {
      file = providerForConv(found.conv).sessionFile(cwdOf(found.node), found.conv.sessionId);
    } catch {
      file = null;
    }
    return { found, file, exists: Boolean(file) };
  }

  function snapshotText(convId) {
    if (!pty || typeof pty.snapshot !== 'function') return '';
    try {
      const snap = pty.snapshot(convId);
      return snap && typeof snap.data === 'string' ? snap.data : '';
    } catch {
      return '';
    }
  }

  function statusOf(convId) {
    try {
      return pty.statusOf ? pty.statusOf(convId) : '';
    } catch {
      return '';
    }
  }

  /**
   * 等待 PTY 就绪。
   * - 普通场景：进入 waiting 即返回。
   * - afterStart（终端刚 spawn）：仅 waiting 还不够 —— CLI 启动后在渲染出输入框
   *   之前也会短暂静默并被 pty.js 误判为 waiting。因此必须同时满足 provider 配置的
   *   minWarmupMs 与 isReady(snapshot, session) 才返回 waiting；超时返回 'not-ready'，
   *   由调用方放弃本次投递、保持 draft。
   */
  function waitForPtyReady(convId, timeoutMs, { afterStart = false } = {}) {
    return new Promise((resolve) => {
      const found = storeModule.findConversation(convId);
      let ready = { minWarmupMs: 2200, isReady: () => true };
      try {
        if (found) ready = providerForConv(found.conv).getReadyConfig() || ready;
      } catch (error) {
        console.error('[handoff] getReadyConfig failed:', error.message);
      }
      const minWarmupMs = Number(ready.minWarmupMs) || 0;
      const isReady =
        typeof ready.isReady === 'function' ? ready.isReady : () => true;
      const startedAt = Date.now();
      const tick = () => {
        const status = statusOf(convId);
        if (TERMINAL_GONE.includes(status)) return resolve(status);
        const elapsed = Date.now() - startedAt;
        if (status === 'waiting') {
          if (!afterStart) return resolve(status);
          if (elapsed >= minWarmupMs && isReady(snapshotText(convId), pty?.getSession?.(convId))) {
            return resolve(status);
          }
        }
        if (elapsed >= timeoutMs) return resolve(afterStart ? 'not-ready' : status);
        const timer = setTimeout(tick, READY_POLL_MS);
        if (timer.unref) timer.unref();
      };
      tick();
    });
  }

  function clearLock(convId, lock) {
    const current = activeLocks.get(convId);
    if (!current) return false;
    if (lock && current !== lock) return false;
    if (current.timer) clearTimeout(current.timer);
    activeLocks.delete(convId);
    return true;
  }

  // ---------------- 低开销 transcript token 校验 ----------------

  /**
   * 读取目标会话 transcript 中出现过的全部 promptToken。
   * 文件 mtime/size 未变化时直接返回缓存，零文件读取。
   */
  function verifyConvTokens(convId, { force = false } = {}) {
    // 统一走 transcriptFileInfo：按对话自己的 CLI 解析记录文件，并触发懒绑定。
    const info = transcriptFileInfo(convId);
    if (!info.found) return new Set();
    const file = info.file;
    if (!file) {
      transcriptCache.delete(convId);
      return new Set();
    }
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch {
      transcriptCache.delete(convId);
      return new Set();
    }
    const cached = transcriptCache.get(convId);
    if (
      !force &&
      cached &&
      cached.file === file &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size
    ) {
      return cached.tokens;
    }
    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return cached ? cached.tokens : new Set();
    }
    const tokens = new Set(String(raw).match(TOKEN_RE) || []);
    transcriptCache.set(convId, {
      file,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      tokens,
    });
    return tokens;
  }

  // ---------------- 投递 ----------------

  function abortDelivery(convId, lock, linkIds, reason) {
    if (lock && lock.timer) clearTimeout(lock.timer);
    if (activeLocks.get(convId) === lock) activeLocks.delete(convId);
    for (const id of linkIds) {
      const link = findLink(id);
      if (link && link.status === 'delivering') {
        storeModule.updateConvLink(id, { status: 'draft' });
      }
    }
    try {
      storeModule.saveNow?.();
    } catch {}
    broadcastState();
    broadcastHandoff(convId, false, linkIds, false, reason ? { error: reason } : {});
    if (reason) send({ type: 'notice', convId, level: 'error', message: reason });
    return false;
  }

  /**
   * 把目标对话上的所有 draft 连线合并成一条极简提示词投递到 PTY。
   * options.afterStart: 目标终端刚启动，先等它渲染出输入提示符再写入（最多 15 秒）。
   */
  async function deliverPendingLinks(targetConvId, options = {}) {
    const convId = String(targetConvId || '');
    if (!convId) return { ok: false, count: 0, linkIds: [], error: '缺少目标对话' };
    if (activeLocks.has(convId)) {
      return { ok: true, count: 0, linkIds: [], busy: true };
    }

    const allLinks = storeModule.listConvLinks();
    // 上下文交接只处理 context 连线，A2A 流控连线由 flow 引擎独立管理。
    const drafts = allLinks.filter(
      (link) =>
        link.targetConvId === convId &&
        link.status === 'draft' &&
        (link.kind || 'context') !== 'flow'
    );
    if (!drafts.length) return { ok: true, count: 0, linkIds: [] };

    // 目标对话已有历史（或已有固化连线）时，本次属于「中途增量补充」。
    const targetFound = storeModule.findConversation(convId);
    const targetProvider = providerForConv(targetFound ? targetFound.conv : { cliType: 'claude' });
    const lockedForTarget = allLinks.filter(
      (link) =>
        link.targetConvId === convId &&
        link.status === 'locked' &&
        (link.kind || 'context') !== 'flow'
    );
    const midSession =
      Boolean(targetFound && targetFound.conv && targetFound.conv.startedBefore) ||
      lockedForTarget.length > 0;
    // 同一上游会话可能固化过多次，取 deliveredAt 最新的一条作为增量基准。
    const prevBySource = new Map();
    for (const link of lockedForTarget) {
      const prev = prevBySource.get(link.sourceConvId);
      if (!prev) {
        prevBySource.set(link.sourceConvId, link);
        continue;
      }
      const prevAt = Date.parse(prev.deliveredAt || '');
      const nextAt = Date.parse(link.deliveredAt || '');
      if (Number.isFinite(nextAt) && (!Number.isFinite(prevAt) || nextAt > prevAt)) {
        prevBySource.set(link.sourceConvId, link);
      }
    }

    const validItems = [];
    const linkIds = [];
    const skippedSources = new Set();
    const redundantSources = new Set();
    for (const link of drafts) {
      const source = storeModule.findConversation(link.sourceConvId);
      if (!source) continue;
      // AGY / Codex 上游还没有 sessionId 时先懒绑定，再按自己的 CLI 解析记录文件。
      if (!source.conv.sessionId && typeof pty?.tryBindSession === 'function') {
        try {
          pty.tryBindSession(source.conv.id);
        } catch (error) {
          console.error('[handoff] source tryBindSession failed:', error.message);
        }
      }
      let transcriptFile = null;
      try {
        transcriptFile = providerForConv(source.conv).sessionFile(cwdOf(source.node), source.conv.sessionId);
      } catch {
        transcriptFile = null;
      }
      // 上游对话尚无真实记录时跳过：不发送空 session 提示词、不锁定目标终端，
      // 保持连线为 draft，等上游产生对话后用户再点同步。
      if (!hasTranscript(transcriptFile)) {
        if (!skippedSources.has(source.conv.id)) {
          skippedSources.add(source.conv.id);
          send({
            type: 'notice',
            convId,
            level: 'info',
            message: `上游对话「${source.conv.title}」尚无对话记录，已跳过空上下文同步（待其产生对话后再点同步）`,
          });
        }
        continue;
      }

      // 同一上游会话此前已同步给本目标：记录文件没有更新就跳过重复注入，
      // 有更新则只让目标 CC 关注 sinceAt 之后的增量。
      let sinceAt = '';
      const prevLink = midSession ? prevBySource.get(link.sourceConvId) : null;
      if (prevLink) {
        const prevAt = Date.parse(prevLink.deliveredAt || '');
        let mtimeMs = NaN;
        try {
          mtimeMs = fs.statSync(transcriptFile).mtimeMs;
        } catch {
          mtimeMs = NaN;
        }
        if (Number.isFinite(prevAt) && Number.isFinite(mtimeMs) && mtimeMs <= prevAt) {
          if (!redundantSources.has(source.conv.id)) {
            redundantSources.add(source.conv.id);
            send({
              type: 'notice',
              convId,
              level: 'info',
              message: `上游对话「${source.conv.title}」自上次同步后暂无新增内容，已跳过重复注入`,
            });
          }
          continue;
        }
        if (Number.isFinite(prevAt)) sinceAt = prevLink.deliveredAt;
      }

      validItems.push({
        sourceConv: source.conv,
        transcriptFile,
        customPrompt: link.prompt,
        token: link.promptToken,
        direction: link.direction,
        midSession,
        sinceAt,
      });
      linkIds.push(link.id);
    }
    if (!linkIds.length) return { ok: true, count: 0, linkIds: [] };

    // 合并投递：共享指令头只出现一次、同一上游会话只引用一次，
    // 每条连线的 [DevAtlas-Ctx:L-xxx] token 全部保留在提示词中。
    const payload = String(buildBatchExtractPrompt(validItems) || '').trim();
    if (!payload) return { ok: true, count: 0, linkIds: [] };

    for (const id of linkIds) storeModule.updateConvLink(id, { status: 'delivering' });
    const lock = {
      linkIds: linkIds.slice(),
      startedAt: Date.now(),
      promptSent: false,
      sawRunningAfterSend: false,
      finalizing: false,
      timer: null,
    };
    activeLocks.set(convId, lock);

    try {
      storeModule.saveNow?.();
    } catch {}
    broadcastState();
    broadcastHandoff(convId, true, linkIds, false);

    if (options.afterStart) {
      const status = await waitForPtyReady(convId, READY_TIMEOUT_MS, { afterStart: true });
      if (activeLocks.get(convId) !== lock) {
        return { ok: false, count: linkIds.length, linkIds: [...linkIds], aborted: true };
      }
      if (TERMINAL_GONE.includes(status)) {
        const reason = '目标终端未运行，上下文没有投递';
        abortDelivery(convId, lock, linkIds, reason);
        return { ok: false, count: 0, linkIds: [...linkIds], error: reason };
      }
      // Claude Code 尚未渲染出输入提示符：放弃本次投递，连线回退 draft 可稍后重试，
      // 避免提示词写进未就绪的终端后丢失、导致固化校验失败。
      if (status !== 'waiting' && status !== 'running') {
        const reason = `${targetProvider.label || 'Claude Code'} 尚未渲染出输入提示符，上下文暂未投递，请稍后重试`;
        abortDelivery(convId, lock, linkIds, reason);
        return { ok: false, count: 0, linkIds: [...linkIds], error: reason };
      }
    }

    // 目标 CC 正在生成回复时先等它回到空闲态（最多 15 秒），避免中途补充
    // 提示词撞上进行中的生成；超时仍忙碌则本次不投递，连线保持 draft 可重试。
    if (statusOf(convId) === 'running') {
      const status = await waitForPtyReady(convId, BUSY_WAIT_MS);
      if (activeLocks.get(convId) !== lock) {
        return { ok: false, count: linkIds.length, linkIds: [...linkIds], aborted: true };
      }
      if (TERMINAL_GONE.includes(status)) {
        const reason = '目标终端未运行，上下文没有投递';
        abortDelivery(convId, lock, linkIds, reason);
        return { ok: false, count: 0, linkIds: [...linkIds], error: reason };
      }
      if (status === 'running') {
        const reason = '目标对话仍在生成回复，上下文暂未投递，请稍后重试';
        abortDelivery(convId, lock, linkIds, reason);
        return { ok: false, count: 0, linkIds: [...linkIds], error: reason };
      }
    }

    // 由目标 CLI 决定投递格式（Claude 直接写入+回车；AGY / Codex 使用括号粘贴、
    // 分段延时回车），跨 CLI 交接时不需要在这里区分平台或终端类型。
    const steps =
      typeof targetProvider.formatHandoffInput === 'function'
        ? targetProvider.formatHandoffInput(payload) || []
        : [{ data: `${payload}\r`, delayMs: 0 }];
    const syncStep = steps[0] || { data: `${payload}\r`, delayMs: 0 };

    // promptSent 必须在 input 之前置位：pty.input 同步触发 capturePrompt ->
    // status=running -> onConvRunning，这样才能记录 sawRunningAfterSend。
    lock.promptSent = true;
    let sent = false;
    try {
      sent = pty.input(convId, syncStep.data);
    } catch {
      sent = false;
    }
    if (!sent) {
      lock.promptSent = false;
      const reason = '目标终端未运行，上下文没有投递';
      abortDelivery(convId, lock, linkIds, reason);
      return { ok: false, count: 0, linkIds: [...linkIds], error: reason };
    }

    for (const step of steps.slice(1)) {
      if (!step || typeof step.data !== 'string') continue;
      const delayMs = Math.max(0, Number(step.delayMs) || 0);
      if (!delayMs) {
        try {
          pty.input(convId, step.data);
        } catch {}
        continue;
      }
      const timer = setTimeout(() => {
        if (activeLocks.get(convId) !== lock || !lock.promptSent) return;
        if (step.retryOnlyIfNotRunning && lock.sawRunningAfterSend) return;
        try {
          pty.input(convId, step.data);
        } catch {}
      }, delayMs);
      if (timer.unref) timer.unref();
    }

    // 安全兜底：120 秒后仍未检测到完成，强制解锁（通过的固化，未通过的回退 draft）。
    lock.timer = setTimeout(() => {
      finalizeLock(convId, { timeout: true }).catch((error) =>
        console.error('[handoff] lock timeout finalize failed:', error.message)
      );
    }, LOCK_TIMEOUT_MS);
    if (lock.timer.unref) lock.timer.unref();

    return { ok: true, count: linkIds.length, linkIds: [...linkIds], delivered: true };
  }

  // ---------------- 回复完成检测与固化 ----------------

  function onConvRunning(convId) {
    const lock = activeLocks.get(convId);
    if (lock && lock.promptSent) lock.sawRunningAfterSend = true;
  }

  function onConvIdle(convId) {
    const lock = activeLocks.get(convId);
    if (!lock || !lock.promptSent) return;
    // 只看到 running 说明本轮已经开始；否则给 2.5 秒容差（TUI 静默启动等）。
    if (!lock.sawRunningAfterSend && Date.now() - lock.startedAt <= 2500) return;
    finalizeLock(convId).catch((error) =>
      console.error('[handoff] finalize failed:', error.message)
    );
  }

  async function finalizeLock(convId, { timeout = false } = {}) {
    const lock = activeLocks.get(convId);
    if (!lock || lock.finalizing) return null;
    lock.finalizing = true;

    const pairs = [];
    for (const id of lock.linkIds) {
      const link = findLink(id);
      if (link && link.promptToken) pairs.push({ id, token: link.promptToken });
    }
    const missingFrom = (set) => pairs.filter((pair) => !(set && set.has(pair.token)));

    let tokens = null;
    let source = 'transcript';
    try {
      // 1) 优先使用 transcript：只要文件存在，就必须核查包含 promptToken。
      let info = transcriptFileInfo(convId);
      if (info.exists) {
        tokens = verifyConvTokens(convId, { force: true });
      } else if (!timeout) {
        // transcript 可能刚写入尚未落盘：最多等 800ms 重查一次。
        await delay(TRANSCRIPT_RETRY_MS);
        if (activeLocks.get(convId) !== lock) return null;
        info = transcriptFileInfo(convId);
        if (info.exists) tokens = verifyConvTokens(convId, { force: true });
      }
      if (info.exists && tokens && missingFrom(tokens).length && !timeout) {
        await delay(TRANSCRIPT_RETRY_MS);
        if (activeLocks.get(convId) !== lock) return null;
        if (transcriptFileInfo(convId).exists) {
          tokens = verifyConvTokens(convId, { force: true });
        }
      }

      // 2) transcript 尚不存在：退回校验 PTY 缓冲日志。
      if (!tokens) {
        source = 'buffer';
        const buffered = snapshotText(convId);
        tokens = new Set(String(buffered).match(TOKEN_RE) || []);
        // 缓冲日志也拿不到（终端已关闭），但本轮明确已发送且运行过：从宽放行，
        // 避免前端因为无法读取 transcript 而永久锁死。
        if (!tokens.size && !buffered && lock.promptSent && lock.sawRunningAfterSend) {
          tokens = new Set(pairs.map((pair) => pair.token));
          source = 'pty';
        }
      }

      if (activeLocks.get(convId) !== lock) return null;

      const now = new Date().toISOString();
      let locked = 0;
      let reverted = 0;
      for (const pair of pairs) {
        const link = findLink(pair.id);
        if (!link) continue;
        if (tokens.has(pair.token)) {
          storeModule.updateConvLink(pair.id, {
            status: 'locked',
            deliveredAt: now,
            verifiedAt: now,
          });
          locked += 1;
        } else if (link.status === 'delivering') {
          storeModule.updateConvLink(pair.id, { status: 'draft' });
          reverted += 1;
        }
      }

      clearLock(convId, lock);
      try {
        storeModule.saveNow?.();
      } catch {}
      broadcastState();
      broadcastHandoff(convId, false, lock.linkIds, true, {
        lockedCount: locked,
        revertedCount: reverted,
        source,
      });
      return { locked, reverted, source };
    } finally {
      const current = activeLocks.get(convId);
      if (current && current === lock) lock.finalizing = false;
    }
  }

  // ---------------- 周期自检 ----------------

  /**
   * 收集所有 locked 连线，按 targetConvId 分组分块校验；
   * transcript 存在但缺少 token（用户回退/切换/清空会话）时删除该连线。
   */
  function verifyAllLockedLinks({ force = false } = {}) {
    const locked = storeModule
      .listConvLinks()
      .filter((link) => link.status === 'locked' && (link.kind || 'context') !== 'flow');
    if (!locked.length) return { cleaned: 0, checked: 0, removedIds: [] };

    const groups = new Map();
    for (const link of locked) {
      const key = link.targetConvId;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(link);
    }

    const removedIds = [];
    for (const [convId, group] of groups) {
      const found = storeModule.findConversation(convId);
      // 对话已不存在时，store.deleteConversation 负责清理连线。
      if (!found) continue;
      const info = transcriptFileInfo(convId);

      if (!info.exists) {
        // 对话刚被 resetSession（startedBefore === false）时，transcript 不存在
        // 说明旧会话内容已作废：清理指向它的 locked 连线；否则跳过（可能是延迟生成）。
        if (found.conv.startedBefore === false) {
          for (const link of group) {
            const removed = storeModule.deleteConvLink(link.id);
            if (removed) removedIds.push(link.id);
          }
        }
        transcriptCache.delete(convId);
        continue;
      }

      const tokens = verifyConvTokens(convId, { force });
      for (const link of group) {
        if (tokens.has(link.promptToken)) continue;
        const removed = storeModule.deleteConvLink(link.id);
        if (removed) removedIds.push(link.id);
      }
    }

    if (removedIds.length) {
      try {
        storeModule.saveNow?.();
      } catch {}
      broadcastState();
      send({
        type: 'notice',
        level: 'info',
        message: `自动清理了 ${removedIds.length} 条失效的对话上下文连线（目标会话内容已变更）。`,
      });
    }
    return { cleaned: removedIds.length, checked: locked.length, removedIds };
  }

  function startPeriodicVerify(intervalMs = 60000) {
    const ms = Math.max(5000, Number(intervalMs) || 60000);
    if (verifyTimer) return { stop, running: true };
    verifyTimer = setInterval(() => {
      try {
        verifyAllLockedLinks();
      } catch (error) {
        console.error('[handoff] periodic verify failed:', error.message);
      }
    }, ms);
    if (verifyTimer.unref) verifyTimer.unref();
    return { stop, running: true };
  }

  function stop() {
    if (verifyTimer) {
      clearInterval(verifyTimer);
      verifyTimer = null;
    }
  }

  /** 会话重置：清空 transcript 缓存、解除进行中的锁定、移除指向该对话的已固化连线。 */
  function onSessionReset(convId) {
    const id = String(convId || '');
    if (!id) return { removed: 0, released: false };
    transcriptCache.delete(id);

    const lock = activeLocks.get(id);
    if (lock) {
      if (lock.timer) clearTimeout(lock.timer);
      activeLocks.delete(id);
      for (const linkId of lock.linkIds) {
        const link = findLink(linkId);
        if (link && link.status === 'delivering') {
          storeModule.updateConvLink(linkId, { status: 'draft' });
        }
      }
    }

    const removed = [];
    for (const link of storeModule.listConvLinks().slice()) {
      if (link.targetConvId !== id || link.status !== 'locked') continue;
      if ((link.kind || 'context') === 'flow') continue;
      if (storeModule.deleteConvLink(link.id)) removed.push(link.id);
    }

    if (lock || removed.length) {
      try {
        storeModule.saveNow?.();
      } catch {}
      broadcastState();
      broadcastHandoff(id, false, removed, true, { reset: true });
      if (removed.length) {
        send({
          type: 'notice',
          convId: id,
          level: 'info',
          message: `会话已重置，自动清理了 ${removed.length} 条已固化的上下文连线。`,
        });
      }
    }
    return { removed: removed.length, released: Boolean(lock) };
  }

  /** 前端初始化同步：当前仍被锁定（等待回复校验）的对话。 */
  function getLockedState() {
    const result = {};
    for (const [convId, lock] of activeLocks) {
      result[convId] = {
        locked: true,
        linkIds: [...lock.linkIds],
        startedAt: lock.startedAt,
      };
    }
    return result;
  }

  function reset() {
    for (const lock of activeLocks.values()) {
      if (lock && lock.timer) clearTimeout(lock.timer);
    }
    activeLocks.clear();
    transcriptCache.clear();
  }

  return {
    deliverPendingLinks,
    onConvRunning,
    onConvIdle,
    getLockedState,
    verifyConvTokens,
    verifyAllLockedLinks,
    startPeriodicVerify,
    onSessionReset,
    reset,
    stop,
    // 仅供调试/测试观察内部状态。
    _activeLocks: activeLocks,
    _transcriptCache: transcriptCache,
  };
}

module.exports = { createHandoffManager, TOKEN_RE };
