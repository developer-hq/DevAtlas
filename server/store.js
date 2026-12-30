const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const seed = require('./seed');
const { normalizeCliType, isValidCliType } = require('./cli/registry');
const { normalizeSkillIds } = require('./skills');

const ROOT = path.resolve(__dirname, '..');
let activeProjectRoot = process.env.DEVATLAS_PROJECT
  ? path.resolve(process.env.DEVATLAS_PROJECT)
  : ROOT;
let activeDataDir = process.env.DEVATLAS_DATA
  ? path.resolve(process.env.DEVATLAS_DATA)
  : path.join(ROOT, 'data');
let activeIsDemo = activeProjectRoot === ROOT;
let workspaceConfigured = Boolean(process.env.DEVATLAS_PROJECT);

function getProjectRoot() {
  return activeProjectRoot;
}

function getDataDir() {
  return activeDataDir;
}

function getLogDir() {
  return path.join(activeDataDir, 'logs');
}

function getContextDir() {
  return path.join(activeDataDir, 'context');
}

function getStateFile() {
  return path.join(activeDataDir, 'state.json');
}

let state = null;
let saveTimer = null;

const TASK_DEFAULT = {
  why: '',
  discussed: '',
  steps: '',
  progress: '',
  blocker: '',
  next: '',
  percent: 0,
};

// ---------------- Agent 运行时间线（Gantt Roadmap） ----------------

const MAX_TIMELINE_RUNS = 800;
const TIMELINE_STATUSES = ['running', 'done', 'stopped', 'exited'];
const TIMELINE_TRIGGERS = ['user', 'a2a', 'master', 'session'];

// ---------------- SuperAgent 主控自动派发任务（Router -> Worker） ----------------

const MAX_DISPATCHES = 120;
const MAX_DISPATCH_QUEUE = 120;
const DISPATCH_QUEUE_STATES = ['pending', 'notified', 'claimed', 'dismissed'];
const DISPATCH_STATUSES = [
  'waiting_deps',
  'queued',
  'starting',
  'running',
  'awaiting_human',
  'completed',
  'failed',
  'timed_out',
  'cancelled',
  'blocked',
  'interrupted',
];
const ACTIVE_DISPATCH_STATUSES = new Set(['waiting_deps', 'queued', 'starting', 'running']);

// ---------------- 对话连线：上下文 / A2A 流控 ----------------

// 每条流控连线最多只能触发 1 次，属于硬性产品约束，不可被配置覆盖。
const FLOW_MAX_FIRES = 1;
const FLOW_STATES = ['idle', 'armed', 'queued', 'transmitting', 'completed', 'blocked'];
const FLOW_MODES = ['auto_exec', 'ask_human_only'];
const LINK_STATUSES = ['draft', 'delivering', 'locked'];

// ---------------- 语言（zh / en） ----------------

/** 归一化设置里的语言值：'' | 'zh' | 'en'。 */
function normalizeLanguageSetting(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  if (text.startsWith('en')) return 'en';
  if (text.startsWith('zh')) return 'zh';
  return '';
}

/**
 * 当前语言：显式 settings.language 优先，其次 DEVATLAS_LANG，默认中文。
 * 兼容历史中文看板：没有 language 字段时保持 'zh'。
 */
function getLanguage(state) {
  const settingsLang = state && state.settings ? state.settings.language : '';
  const source = settingsLang || process.env.DEVATLAS_LANG || '';
  return String(source).trim().toLowerCase().startsWith('en') ? 'en' : 'zh';
}

function isEnglish() {
  return getLanguage(state) === 'en';
}

// ---------------- 全局主 Chat（Global Master Chat） ----------------

const MASTER_CONV_ID = 'master-chat';
const MASTER_NODE_ID = '__master__';
const INTAKE_NODE_ID = '__intake__';
const LIVE_CONV_STATUSES = ['running', 'starting', 'waiting', 'stopping'];

// ---------------- 入口 Agent（Tier 1: Grill-Me 需求澄清 -> 主控） ----------------

const MAX_INTAKE_CHATS = 30;
const MAX_INTAKE_HANDOFFS = 80;
const INTAKE_STAGES = ['interviewing', 'queued', 'delivered', 'completed'];
const INTAKE_DELIVERY_MODES = ['wait_master', 'immediate', 'interrupt'];
const INTAKE_HANDOFF_STATUSES = ['queued', 'delivering', 'delivered', 'cancelled', 'failed'];

/**
 * 归一化 state.masterChat：主 Chat 是挂在工作区右侧栏的虚拟会话，
 * 不属于任何真实任务组，必须独立于 nodes 持久化。
 * 冷启动时仍在运行的临时状态统一回收为 stopped。
 */
function defaultMasterChat(existing = null, settingsOverride = null) {
  const source = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : null;
  const settings =
    settingsOverride && typeof settingsOverride === 'object'
      ? settingsOverride
      : (state && state.settings) || {};
  const langSource = settingsOverride ? { settings } : state;
  const en = getLanguage(langSource) === 'en';
  const cliType = normalizeCliType(source?.cliType || settings.defaultCli || 'agy');
  let status =
    source && typeof source.status === 'string' && source.status ? source.status : 'idle';
  if (LIVE_CONV_STATUSES.includes(status)) status = 'stopped';
  const existingSession =
    typeof source?.sessionId === 'string' ? source.sessionId.trim() : '';
  return {
    id: MASTER_CONV_ID,
    isMaster: true,
    title:
      source && typeof source.title === 'string' && source.title.trim()
        ? source.title
        : en
          ? 'Global Master Chat'
          : '全局主 Chat',
    // 主 Chat 标题固定，不允许被自动命名器覆盖成普通会话标题。
    titleSource: 'manual',
    cliType,
    sessionId: existingSession || (cliType === 'claude' ? crypto.randomUUID() : ''),
    status,
    startedBefore: Boolean(source?.startedBefore),
    lastExitCode: source?.lastExitCode ?? null,
    // 默认关闭结构变更人工卡点（auto 自动放行）：主控可直接修改任务卡、调整整体 pipeline 并派发执行；
    // 用户仍可随时在右侧栏一键开启「需人类批准」。
    requireApproval: source?.requireApproval === true ? true : false,
    // SuperAgent 自动派发默认开启：主控可直接向分控 Worker 派发任务，无需每次手动点确认。
    autoDispatch: source?.autoDispatch === false ? false : true,
    // SuperAgent 事件驱动自动回传：分控 Worker 完成/异常/需确认时写入回报队列并唤醒主控。
    autoReport: source?.autoReport === false ? false : true,
    // SuperAgent 队列更新实时打断：主控忙碌时发送 ESC 礼貌中断并注入极简队列信号，由主控自主决定是否拉取。
    interruptOnReport: source?.interruptOnReport === false ? false : true,
    createdAt: source?.createdAt || new Date().toISOString(),
    lastActiveAt: source?.lastActiveAt || null,
    startedAt: source?.startedAt || null,
    firstPrompt: typeof source?.firstPrompt === 'string' ? source.firstPrompt : '',
  };
}

function buildVirtualMasterNode(st) {
  return {
    id: MASTER_NODE_ID,
    title: isEnglish() ? 'Global Workspace Master' : '全局工作区主控',
    subtitle: 'MASTER',
    cwd: '',
    workdoc: '',
    skills: Array.isArray(st.project?.pinnedSkills) ? st.project.pinnedSkills : [],
    conversations: [st.masterChat],
    isMaster: true,
  };
}

function getMasterChat() {
  const st = get();
  if (!st.masterChat || typeof st.masterChat !== 'object' || Array.isArray(st.masterChat)) {
    st.masterChat = defaultMasterChat(st.masterChat, st.settings);
  }
  return st.masterChat;
}

function updateMasterChat(patch = {}) {
  return updateConversation(MASTER_CONV_ID, patch);
}

function buildVirtualIntakeNode(st, intake) {
  return {
    id: INTAKE_NODE_ID,
    title: isEnglish() ? 'Requirement Intake Agent' : '入口需求澄清 Agent',
    subtitle: 'INTAKE · GRILL-ME',
    cwd: '',
    workdoc: '',
    skills: Array.isArray(st.project?.pinnedSkills) ? st.project.pinnedSkills : [],
    conversations: intake ? [intake] : [],
    isIntake: true,
  };
}

function normalizeIntakeChat(raw, index = 1, settingsOverride = null) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const settings =
    settingsOverride && typeof settingsOverride === 'object'
      ? settingsOverride
      : (state && state.settings) || {};
  const langSource = settingsOverride ? { settings } : state;
  const en = getLanguage(langSource) === 'en';
  const cliType = normalizeCliType(source.cliType || settings.defaultCli || 'agy');
  let status =
    typeof source.status === 'string' && source.status ? source.status : 'idle';
  if (LIVE_CONV_STATUSES.includes(status)) status = 'stopped';
  const existingSession =
    typeof source.sessionId === 'string' ? source.sessionId.trim() : '';
  const explicitTitle = typeof source.title === 'string' ? source.title.trim() : '';
  const fallbackTitle = en ? `Intake ${index}` : `入口需求 ${index}`;
  const title = explicitTitle || fallbackTitle;
  const titleSource = ['manual', 'pending', 'prompt', 'auto'].includes(source.titleSource)
    ? source.titleSource
    : explicitTitle && !/^(入口需求|intake)\s*\d+$/i.test(explicitTitle)
      ? 'manual'
      : 'pending';
  return {
    id:
      typeof source.id === 'string' && source.id.trim()
        ? source.id.trim()
        : `intake-${crypto.randomBytes(4).toString('hex')}`,
    isIntake: true,
    title: title.slice(0, 80),
    titleSource,
    cliType,
    sessionId: existingSession || (cliType === 'claude' ? crypto.randomUUID() : ''),
    status,
    startedBefore: Boolean(source.startedBefore),
    lastExitCode: source.lastExitCode ?? null,
    stage: INTAKE_STAGES.includes(source.stage) ? source.stage : 'interviewing',
    deliveryMode: INTAKE_DELIVERY_MODES.includes(source.deliveryMode)
      ? source.deliveryMode
      : 'immediate',
    activeHandoffId:
      typeof source.activeHandoffId === 'string' && source.activeHandoffId.trim()
        ? source.activeHandoffId.trim()
        : null,
    createdAt: normalizeIsoOrNull(source.createdAt) || new Date().toISOString(),
    lastActiveAt: normalizeIsoOrNull(source.lastActiveAt),
    startedAt: normalizeIsoOrNull(source.startedAt),
    firstPrompt: typeof source.firstPrompt === 'string' ? source.firstPrompt : '',
    firstMessage: typeof source.firstMessage === 'string' ? source.firstMessage : '',
    firstMessageSource: ['transcript', 'prompt'].includes(source.firstMessageSource)
      ? source.firstMessageSource
      : '',
    firstMessageAt: normalizeIsoOrNull(source.firstMessageAt),
  };
}

function normalizeIntakeHandoff(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : crypto.randomUUID();
  let status = INTAKE_HANDOFF_STATUSES.includes(raw.status) ? raw.status : 'queued';
  if (status === 'delivering') status = 'queued';
  return {
    id,
    token:
      typeof raw.token === 'string' && raw.token.trim()
        ? raw.token.trim()
        : `DevAtlas-Intake:I-${crypto.randomBytes(4).toString('hex')}`,
    intakeId: typeof raw.intakeId === 'string' ? raw.intakeId.trim() : '',
    intakeTitle: clampText(raw.intakeTitle, 100),
    title: clampText(raw.title, 140),
    summary: clampText(raw.summary, 400),
    goal: clampText(raw.goal, 2000),
    scope: clampText(raw.scope, 2000),
    decisions: Array.isArray(raw.decisions)
      ? raw.decisions.map((item) => clampText(item, 400)).filter(Boolean).slice(0, 20)
      : [],
    boundaries: Array.isArray(raw.boundaries)
      ? raw.boundaries.map((item) => clampText(item, 400)).filter(Boolean).slice(0, 20)
      : [],
    acceptance: clampText(raw.acceptance, 2000),
    suggestedNodes: Array.isArray(raw.suggestedNodes)
      ? raw.suggestedNodes.map((item) => clampText(item, 120)).filter(Boolean).slice(0, 12)
      : [],
    mode: INTAKE_DELIVERY_MODES.includes(raw.mode) ? raw.mode : 'immediate',
    priority: raw.priority === 'urgent' ? 'urgent' : 'normal',
    status,
    specFile: typeof raw.specFile === 'string' ? raw.specFile : '',
    error: clampText(raw.error, 400),
    createdAt: normalizeIsoOrNull(raw.createdAt) || new Date().toISOString(),
    deliveredAt: normalizeIsoOrNull(raw.deliveredAt),
  };
}

function capIntakeHandoffs(list) {
  if (!Array.isArray(list)) return [];
  const sorted = list
    .slice()
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  return sorted.length > MAX_INTAKE_HANDOFFS ? sorted.slice(0, MAX_INTAKE_HANDOFFS) : sorted;
}


function defaultGroupTitle() {
  return isEnglish() ? 'New Task Group' : '新任务组';
}

function defaultChatTitle() {
  return isEnglish() ? 'New Chat' : '新对话';
}

function inboxTitle() {
  return isEnglish() ? 'Inbox' : '收件箱';
}

function normalizeIsoOrNull(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

function normalizeFlowMeta(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return {
    a2aMessageId:
      typeof value.a2aMessageId === 'string' && value.a2aMessageId ? value.a2aMessageId : null,
    mode: FLOW_MODES.includes(value.mode) ? value.mode : null,
    blockReason:
      typeof value.blockReason === 'string' && value.blockReason ? value.blockReason : null,
    awaitingHuman: Boolean(value.awaitingHuman),
    sourceSummarySnippet:
      typeof value.sourceSummarySnippet === 'string' && value.sourceSummarySnippet
        ? value.sourceSummarySnippet
        : null,
  };
}

function normalizeFlowFireCount(value) {
  const count = Number(value);
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(FLOW_MAX_FIRES, Math.floor(count));
}

function makePromptToken(kind) {
  const prefix = kind === 'flow' ? 'DevAtlas-A2A:F-' : 'DevAtlas-Ctx:L-';
  return `${prefix}${crypto.randomBytes(4).toString('hex')}`;
}

// ---------------- Agent 运行时间线条目 ----------------

function clampText(value, max) {
  if (value == null) return '';
  const text = typeof value === 'string' ? value : String(value);
  return text.slice(0, max);
}

function normalizeTimelineRun(raw, fallback = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const convId = raw.convId != null ? String(raw.convId) : fallback.convId;
  if (!convId) return null;
  const startedAt =
    normalizeIsoOrNull(raw.startedAt) ||
    normalizeIsoOrNull(raw.createdAt) ||
    new Date().toISOString();
  const status = TIMELINE_STATUSES.includes(raw.status)
    ? raw.status
    : raw.endedAt
      ? 'done'
      : 'running';
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : crypto.randomUUID(),
    convId,
    nodeId: raw.nodeId != null ? String(raw.nodeId) : String(fallback.nodeId || ''),
    cliType: normalizeCliType(raw.cliType || fallback.cliType || 'claude'),
    startedAt,
    endedAt: normalizeIsoOrNull(raw.endedAt),
    status,
    trigger: TIMELINE_TRIGGERS.includes(raw.trigger) ? raw.trigger : 'user',
    prompt: clampText(raw.prompt, 2000),
    summary: clampText(raw.summary, 160),
    result: clampText(raw.result, 6000),
    a2aSourceTitle:
      typeof raw.a2aSourceTitle === 'string' && raw.a2aSourceTitle.trim()
        ? raw.a2aSourceTitle.trim().slice(0, 160)
        : null,
  };
}

// 时间线按 startedAt 升序存储（Gantt 自左向右），超限时保留最新的 800 条。
function capTimelineRuns(runs) {
  if (!Array.isArray(runs)) return [];
  const sorted = runs
    .slice()
    .sort((a, b) => (Date.parse(a.startedAt) || 0) - (Date.parse(b.startedAt) || 0));
  return sorted.length > MAX_TIMELINE_RUNS ? sorted.slice(-MAX_TIMELINE_RUNS) : sorted;
}

/**
 * 载入 state 时修复时间线：
 *  - 服务重启后不存在真正运行中的 PTY，所有 running / 未结束的记录安全收尾；
 *  - 丢弃所属对话已被删除的孤儿记录；
 *  - 上限 800 条，保留最新的。
 */
function normalizeTimelineRuns(rawList, convIndex) {
  const source = Array.isArray(rawList) ? rawList : [];
  const runs = [];
  for (const raw of source) {
    const run = normalizeTimelineRun(raw);
    if (!run) continue;
    const owner = convIndex.get(run.convId);
    if (!owner) continue;
    if (run.status === 'running' || !run.endedAt) {
      run.status = 'stopped';
      run.endedAt = run.endedAt || owner.conv.lastActiveAt || run.startedAt;
    }
    runs.push(run);
  }
  return capTimelineRuns(runs);
}

// ---------------- SuperAgent 派发任务持久化 ----------------

function normalizeDispatch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : crypto.randomUUID();
  const status = DISPATCH_STATUSES.includes(raw.status) ? raw.status : 'queued';
  const dependsOn = Array.isArray(raw.dependsOn)
    ? [...new Set(raw.dependsOn.map((item) => String(item || '').trim()).filter(Boolean))]
    : [];
  const timeoutMs = Number(raw.timeoutMs);
  return {
    id,
    batchId: typeof raw.batchId === 'string' && raw.batchId.trim() ? raw.batchId.trim() : null,
    key: typeof raw.key === 'string' && raw.key.trim() ? raw.key.trim().slice(0, 64) : null,
    token:
      typeof raw.token === 'string' && raw.token.trim()
        ? raw.token.trim()
        : `DevAtlas-Dispatch:D-${crypto.randomBytes(4).toString('hex')}`,
    targetNodeId: typeof raw.targetNodeId === 'string' ? raw.targetNodeId.trim() : '',
    targetNodeTitle: clampText(raw.targetNodeTitle, 120),
    targetNodeColor: typeof raw.targetNodeColor === 'string' ? raw.targetNodeColor.trim() : '',
    targetConvId: typeof raw.targetConvId === 'string' ? raw.targetConvId.trim() : '',
    targetConvTitle: clampText(raw.targetConvTitle, 120),
    targetCliType: normalizeCliType(raw.targetCliType || 'claude'),
    freshWorker: Boolean(raw.freshWorker),
    spawnedWorker: Boolean(raw.spawnedWorker),
    workerTitle: clampText(raw.workerTitle, 120),
    goal: clampText(raw.goal, 240),
    prompt: clampText(raw.prompt, 8000),
    acceptance: clampText(raw.acceptance, 2000),
    dependsOn,
    autoReport: raw.autoReport !== false,
    timeoutMs:
      Number.isFinite(timeoutMs) && timeoutMs >= 30000
        ? Math.min(30 * 60 * 1000, Math.round(timeoutMs))
        : 10 * 60 * 1000,
    status,
    createdAt: normalizeIsoOrNull(raw.createdAt) || new Date().toISOString(),
    dispatchedAt: normalizeIsoOrNull(raw.dispatchedAt),
    completedAt: normalizeIsoOrNull(raw.completedAt),
    reportedAt: normalizeIsoOrNull(raw.reportedAt),
    summarySnippet: clampText(raw.summarySnippet, 320),
    error: clampText(raw.error, 600),
    resultFile: typeof raw.resultFile === 'string' ? raw.resultFile : '',
    transcriptFile: typeof raw.transcriptFile === 'string' ? raw.transcriptFile : '',
    awaitingHuman: Boolean(raw.awaitingHuman),
    retryCount: Number.isFinite(Number(raw.retryCount)) ? Math.max(0, Math.floor(Number(raw.retryCount))) : 0,
  };
}

function capDispatches(list) {
  if (!Array.isArray(list)) return [];
  const sorted = list
    .slice()
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  return sorted.length > MAX_DISPATCHES ? sorted.slice(0, MAX_DISPATCHES) : sorted;
}

/**
 * 冷启动恢复：服务重启后任何正在运行或排队的派发都不可能继续存活，
 * 统一回收为 interrupted（可一键重试），保留历史记录不丢失。
 */
function normalizeDispatches(rawList) {
  const source = Array.isArray(rawList) ? rawList : [];
  const result = [];
  for (const raw of source) {
    const item = normalizeDispatch(raw);
    if (!item) continue;
    if (ACTIVE_DISPATCH_STATUSES.has(item.status)) {
      item.status = 'interrupted';
      item.completedAt = item.completedAt || new Date().toISOString();
      if (!item.error) {
        item.error = 'DevAtlas restarted while this dispatch was in flight';
      }
    }
    result.push(item);
  }
  return capDispatches(result);
}

function normalizeDispatchQueueItem(raw, fallbackSeq = 1) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const dispatchId = typeof raw.dispatchId === 'string' ? raw.dispatchId.trim() : '';
  if (!dispatchId) return null;
  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `q-${crypto.randomBytes(4).toString('hex')}`;
  const rawSeq = Number(raw.seq);
  const seq = Number.isFinite(rawSeq) && rawSeq > 0 ? Math.floor(rawSeq) : fallbackSeq;
  const state = DISPATCH_QUEUE_STATES.includes(raw.state) ? raw.state : 'pending';
  const priority = raw.priority === 'urgent' ? 'urgent' : 'normal';
  return {
    id,
    seq,
    dispatchId,
    batchId: typeof raw.batchId === 'string' && raw.batchId.trim() ? raw.batchId.trim() : null,
    key: typeof raw.key === 'string' && raw.key.trim() ? raw.key.trim().slice(0, 64) : null,
    worker: clampText(raw.worker, 160),
    targetNodeId: typeof raw.targetNodeId === 'string' ? raw.targetNodeId.trim() : '',
    targetConvId: typeof raw.targetConvId === 'string' ? raw.targetConvId.trim() : '',
    event: clampText(raw.event || 'completed', 40),
    priority,
    goal: clampText(raw.goal, 240),
    oneLineSummary: clampText(raw.oneLineSummary, 280),
    error: clampText(raw.error, 400),
    resultFile: typeof raw.resultFile === 'string' ? raw.resultFile : '',
    transcriptFile: typeof raw.transcriptFile === 'string' ? raw.transcriptFile : '',
    state,
    createdAt: normalizeIsoOrNull(raw.createdAt) || new Date().toISOString(),
    updatedAt: normalizeIsoOrNull(raw.updatedAt) || normalizeIsoOrNull(raw.createdAt) || new Date().toISOString(),
    notifiedAt: normalizeIsoOrNull(raw.notifiedAt),
    claimedAt: normalizeIsoOrNull(raw.claimedAt),
    dismissedAt: normalizeIsoOrNull(raw.dismissedAt),
    dismissReason: clampText(raw.dismissReason, 240),
  };
}

function capDispatchQueue(list) {
  if (!Array.isArray(list)) return [];
  const sorted = list
    .slice()
    .sort((a, b) => (Number(b.seq) || 0) - (Number(a.seq) || 0));
  return sorted.length > MAX_DISPATCH_QUEUE ? sorted.slice(0, MAX_DISPATCH_QUEUE) : sorted;
}

function normalizeDispatchQueue(rawList) {
  const source = Array.isArray(rawList) ? rawList : [];
  const result = [];
  let maxSeq = 0;
  for (const raw of source) {
    const candidate = Number(raw?.seq);
    if (Number.isFinite(candidate) && candidate > maxSeq) maxSeq = Math.floor(candidate);
  }
  let nextSeq = maxSeq;
  for (const raw of source) {
    const fallback = ++nextSeq;
    const item = normalizeDispatchQueueItem(raw, fallback);
    if (!item) continue;
    if (item.seq > nextSeq) nextSeq = item.seq;
    result.push(item);
  }
  return capDispatchQueue(result);
}

function normalize(raw) {
  const rawObj = raw && typeof raw === 'object' ? raw : null;
  const projectRoot = getProjectRoot();
  // New boards seed in the active language; existing boards keep their nodes.
  const base = seed(projectRoot, { demo: activeIsDemo, lang: getLanguage(rawObj) });
  const next = rawObj || base;
  next.version = 1;
  next.project = {
    ...base.project,
    ...(next.project || {}),
  };
  const rootStale = !next.project.root || !fs.existsSync(next.project.root);
  if ((workspaceConfigured || process.env.DEVATLAS_PROJECT || rootStale) && fs.existsSync(projectRoot)) {
    next.project.root = projectRoot;
  }
  next.project.dataDir = getDataDir();
  next.project.name = next.project.name || path.basename(next.project.root);
  next.project.pinnedSkills = normalizeSkillIds(next.project?.pinnedSkills);
  next.settings = { ...base.settings, ...(next.settings || {}) };
  next.settings.language = normalizeLanguageSetting(next.settings.language);
  next.settings.defaultCli = normalizeCliType(next.settings.defaultCli);
  // 一次性默认迁移：确保既有工作区的所有 CLI 默认进入 auto 模式、主控默认自动改卡片与派发（之后若用户手动改回则永久尊重）。
  if (!next.settings.autoModeDefaulted) {
    if (!next.settings.permissionMode || next.settings.permissionMode === 'default') {
      next.settings.permissionMode = 'auto';
    }
    if (next.masterChat && typeof next.masterChat === 'object') {
      next.masterChat = { ...next.masterChat, requireApproval: false };
    }
    next.settings.autoModeDefaulted = true;
  }
  // 一次性默认迁移：默认首选 Antigravity CLI (agy)。
  if (!next.settings.agyDefaulted) {
    if (!next.settings.defaultCli || next.settings.defaultCli === 'claude') {
      next.settings.defaultCli = 'agy';
    }
    next.settings.agyDefaulted = true;
  }
  for (const key of [
    'agyCli',
    'agyModel',
    'agyIntakeModel',
    'agyMasterModel',
    'agyWorkerModel',
    'claudeIntakeModel',
    'claudeMasterModel',
    'claudeWorkerModel',
    'codexCli',
    'codexModel',
    'codexIntakeModel',
    'codexMasterModel',
    'codexWorkerModel',
    'intakeEffort',
    'masterEffort',
    'workerEffort',
    'shellCli',
  ]) {
    next.settings[key] = typeof next.settings[key] === 'string' ? next.settings[key] : '';
  }
  next.viewport = next.viewport && typeof next.viewport === 'object' ? next.viewport : null;
  next.edges = Array.isArray(next.edges) ? next.edges : [];
  next.todoGroups = Array.isArray(next.todoGroups)
    ? next.todoGroups
        .filter((group) => group && typeof group.title === 'string' && group.title.trim())
        .map((group) => ({
          id: group.id || crypto.randomUUID(),
          title: String(group.title).replace(/\s+/g, ' ').trim().slice(0, 40),
          createdAt: group.createdAt || new Date().toISOString(),
        }))
    : [];
  if (!next.todoGroups.length) {
    next.todoGroups.push({
      id: crypto.randomUUID(),
      title: getLanguage(next) === 'en' ? 'Inbox' : '收件箱',
      createdAt: new Date().toISOString(),
    });
  }
  const groupIds = new Set(next.todoGroups.map((group) => group.id));
  const fallbackGroup = next.todoGroups[0].id;
  next.todos = Array.isArray(next.todos)
    ? next.todos
        .filter((todo) => todo && typeof todo.text === 'string' && todo.text.trim())
        .map((todo) => ({
          id: todo.id || crypto.randomUUID(),
          text: String(todo.text).slice(0, 300),
          done: Boolean(todo.done),
          groupId: groupIds.has(todo.groupId) ? todo.groupId : fallbackGroup,
          createdAt: todo.createdAt || new Date().toISOString(),
        }))
    : [];
  next.nodes = Array.isArray(next.nodes) ? next.nodes : [];
  next.nodes = next.nodes.map((node) => ({
    ...node,
    cwd: typeof node.cwd === 'string' ? node.cwd : '',
    // 统一 workdoc 分隔符为 `/`：Windows 写入的反斜杠在 macOS 上会被当成文件名字符。
    workdoc: typeof node.workdoc === 'string' ? node.workdoc.replace(/\\/g, '/') : '',
    color: node.color || '#e8b45f',
    skills: normalizeSkillIds(node.skills),
    taskCard: { ...TASK_DEFAULT, ...(node.taskCard || {}) },
    conversations: Array.isArray(node.conversations) ? node.conversations : [],
  }));
  for (const node of next.nodes) {
    for (const conv of node.conversations) {
      if (!conv.id) conv.id = crypto.randomUUID();
      conv.cliType = normalizeCliType(conv.cliType);
      if (conv.cliType === 'claude') {
        if (!conv.sessionId) conv.sessionId = crypto.randomUUID();
      } else {
        conv.sessionId = typeof conv.sessionId === 'string' ? conv.sessionId.trim() : '';
      }
      conv.startedBefore = Boolean(conv.startedBefore);
      conv.firstPrompt = typeof conv.firstPrompt === 'string' ? conv.firstPrompt : '';
      const generic = /^(新对话|未命名对话|对话\s*\d+|会话\s*\d+|new chat|untitled chat|chat\s*\d+)$/i.test(
        String(conv.title || '').trim()
      );
      if (!['manual', 'pending', 'prompt', 'auto', 'task-card'].includes(conv.titleSource)) {
        conv.titleSource = generic ? 'pending' : 'manual';
      }
      if (generic && conv.titleSource === 'manual') conv.titleSource = 'pending';
      if (!conv.lastActiveAt) conv.lastActiveAt = conv.startedAt || null;
      conv.summary = typeof conv.summary === 'string' ? conv.summary : '';
      conv.summaryAt = conv.summaryAt || null;
      conv.summaryState = ['summarizing', 'done', 'error'].includes(conv.summaryState)
        ? conv.summaryState
        : '';
      conv.summaryError = typeof conv.summaryError === 'string' ? conv.summaryError : '';
      conv.firstMessage = typeof conv.firstMessage === 'string' ? conv.firstMessage : '';
      conv.firstMessageSource = ['transcript', 'prompt'].includes(conv.firstMessageSource)
        ? conv.firstMessageSource
        : '';
      conv.firstMessageAt = conv.firstMessageAt || null;
      conv.parentConvId =
        typeof conv.parentConvId === 'string' && conv.parentConvId.trim()
          ? conv.parentConvId.trim()
          : null;
      conv.windowMode = conv.windowMode === 'multi' ? 'multi' : 'single';
      // No terminal survives a server restart.
      if (['running', 'waiting', 'starting', 'stopping'].includes(conv.status)) {
        conv.status = 'idle';
      }
      conv.status = conv.status || 'idle';
      conv.startedAt = null;
    }
  }
  const convIndex = new Map();
  for (const node of next.nodes) {
    for (const conv of node.conversations) convIndex.set(conv.id, { node, conv });
  }
  next.timelineRuns = normalizeTimelineRuns(next.timelineRuns, convIndex);
  next.dispatches = normalizeDispatches(next.dispatches);
  next.dispatchQueue = normalizeDispatchQueue(next.dispatchQueue);
  next.convLinks = Array.isArray(next.convLinks)
    ? next.convLinks
        .filter(
          (item) =>
            item &&
            typeof item === 'object' &&
            item.sourceConvId !== undefined &&
            item.sourceConvId !== null &&
            item.targetConvId !== undefined &&
            item.targetConvId !== null &&
            String(item.sourceConvId) !== String(item.targetConvId)
        )
        .map((item) => {
          const kind = item.kind === 'flow' ? 'flow' : 'context';
          const flowMeta = normalizeFlowMeta(item.flowMeta);
          let flowState = FLOW_STATES.includes(item.flowState) ? item.flowState : 'idle';
          const flowFireCount = normalizeFlowFireCount(item.flowFireCount);
          // 服务重启后没有投递中的会话存活：流控连线安全回收，
          // 上下文连线仍保持原有「delivering -> draft」恢复语义。
          if (kind === 'flow' && (flowState === 'transmitting' || flowState === 'queued')) {
            flowState = flowFireCount < FLOW_MAX_FIRES ? 'armed' : 'completed';
          }
          let status = LINK_STATUSES.includes(item.status) ? item.status : 'draft';
          if (kind === 'context' && status === 'delivering') status = 'draft';
          if (kind === 'flow') {
            if (flowState === 'completed') status = 'locked';
            else if (flowState === 'armed') status = 'delivering';
            else if (flowState === 'idle' && status === 'delivering') status = 'draft';
          }
          return {
            id: item.id || crypto.randomUUID(),
            kind,
            sourceConvId: String(item.sourceConvId),
            targetConvId: String(item.targetConvId),
            direction: item.direction === 'return' ? 'return' : 'forward', // 'forward' | 'return'
            prompt: typeof item.prompt === 'string' ? item.prompt : '',
            workspaceId:
              typeof item.workspaceId === 'string' && item.workspaceId ? item.workspaceId : null,
            promptToken: item.promptToken || makePromptToken(kind),
            status,
            createdAt: item.createdAt || new Date().toISOString(),
            deliveredAt: item.deliveredAt || null,
            verifiedAt: item.verifiedAt || null,
            flowState,
            flowFireCount,
            flowMaxFires: FLOW_MAX_FIRES,
            flowTriggeredAt: normalizeIsoOrNull(item.flowTriggeredAt),
            flowDeliveredAt: normalizeIsoOrNull(item.flowDeliveredAt),
            flowCompletedAt: normalizeIsoOrNull(item.flowCompletedAt),
            flowMeta,
          };
        })
    : [];
  const rawCanvas =
    next.multiCanvas && typeof next.multiCanvas === 'object' && !Array.isArray(next.multiCanvas)
      ? next.multiCanvas
      : {};
  const sanitizeCanvasNodes = (source) => {
    const nodes = {};
    if (!source || typeof source !== 'object' || Array.isArray(source)) return nodes;
    for (const [convId, box] of Object.entries(source)) {
      if (!convId || !box || typeof box !== 'object' || Array.isArray(box)) continue;
      const entry = {};
      for (const key of ['x', 'y', 'width', 'height']) {
        const value = Number(box[key]);
        if (Number.isFinite(value)) entry[key] = value;
      }
      nodes[convId] = entry;
    }
    return nodes;
  };
  const rawWorkspaces =
    rawCanvas.workspaces &&
    typeof rawCanvas.workspaces === 'object' &&
    !Array.isArray(rawCanvas.workspaces)
      ? rawCanvas.workspaces
      : {};
  const workspaces = {};
  for (const [workspaceId, workspace] of Object.entries(rawWorkspaces)) {
    const id = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    if (!id) continue;
    workspaces[id] = {
      nodes: sanitizeCanvasNodes(workspace && workspace.nodes),
    };
  }
  // 旧格式的全局 nodes 仅保留原值，不归属到任何具体对话。
  next.multiCanvas = {
    ...rawCanvas,
    workspaces,
    nodes: sanitizeCanvasNodes(rawCanvas.nodes),
  };
  next.masterChat = defaultMasterChat(next.masterChat, next.settings);
  const rawIntakes = Array.isArray(next.intakeChats) ? next.intakeChats : [];
  next.intakeChats = rawIntakes
    .slice(0, MAX_INTAKE_CHATS)
    .map((item, idx) => normalizeIntakeChat(item, idx + 1, next.settings));
  const rawHandoffs = Array.isArray(next.intakeHandoffs) ? next.intakeHandoffs : [];
  next.intakeHandoffs = capIntakeHandoffs(
    rawHandoffs.map((item) => normalizeIntakeHandoff(item)).filter(Boolean)
  );
  return next;
}

function init() {
  const logDir = getLogDir();
  const stateFile = getStateFile();
  const projectRoot = getProjectRoot();
  fs.mkdirSync(logDir, { recursive: true });
  if (fs.existsSync(stateFile)) {
    try {
      state = normalize(JSON.parse(fs.readFileSync(stateFile, 'utf8')));
    } catch (error) {
      const broken = `${stateFile}.broken-${Date.now()}`;
      try {
        fs.copyFileSync(stateFile, broken);
      } catch {}
      console.error('[store] state.json 解析失败，已备份并重新生成:', broken, error.message);
      state = normalize(seed(projectRoot, { demo: activeIsDemo }));
    }
  } else {
    state = normalize(seed(projectRoot, { demo: activeIsDemo }));
  }
  saveNow();
  return state;
}

function flushSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (state) {
    try {
      saveNow();
    } catch (error) {
      console.error('[store] flushSave failed:', error.message);
    }
  }
}

function configureWorkspace({ projectRoot, dataDir, isDemo } = {}) {
  flushSave();
  if (projectRoot) {
    activeProjectRoot = path.resolve(String(projectRoot));
    workspaceConfigured = true;
  }
  if (dataDir) {
    activeDataDir = path.resolve(String(dataDir));
  } else if (projectRoot) {
    activeDataDir = path.join(activeProjectRoot, '.devatlas');
  }
  if (typeof isDemo === 'boolean') {
    activeIsDemo = isDemo;
  } else {
    activeIsDemo = activeProjectRoot === ROOT && activeDataDir === path.join(ROOT, 'data');
  }
  state = null;
  return {
    projectRoot: activeProjectRoot,
    dataDir: activeDataDir,
    logDir: getLogDir(),
    contextDir: getContextDir(),
    stateFile: getStateFile(),
    isDemo: activeIsDemo,
  };
}

function reload() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  state = null;
  return init();
}

function get() {
  if (!state) init();
  return state;
}

function saveNow() {
  if (!state) return;
  const dataDir = getDataDir();
  const stateFile = getStateFile();
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${stateFile}.${process.pid}.tmp`;
  const payload = JSON.stringify(state, null, 2);
  fs.writeFileSync(tmp, payload, 'utf8');
  try {
    fs.renameSync(tmp, stateFile);
  } catch (error) {
    fs.writeFileSync(stateFile, payload, 'utf8');
    try {
      fs.unlinkSync(tmp);
    } catch {}
  }
}

function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      saveNow();
    } catch (error) {
      console.error('[store] save failed:', error.message);
    }
  }, 300);
}

function findNode(nodeId) {
  return get().nodes.find((node) => node.id === nodeId) || null;
}

function findConversation(convId) {
  const st = get();
  if (!st.masterChat || typeof st.masterChat !== 'object') {
    st.masterChat = defaultMasterChat(st.masterChat, st.settings);
  }
  if (st.masterChat && convId === st.masterChat.id) {
    return { node: buildVirtualMasterNode(st), conv: st.masterChat, isMaster: true };
  }
  if (Array.isArray(st.intakeChats)) {
    const intake = st.intakeChats.find((item) => item && item.id === convId);
    if (intake) {
      return { node: buildVirtualIntakeNode(st, intake), conv: intake, isIntake: true };
    }
  }
  for (const node of st.nodes) {
    const conv = node.conversations.find((item) => item.id === convId);
    if (conv) return { node, conv };
  }
  return null;
}

function makeConversation(title, index = 1, extra = {}) {
  const explicit = String(title || '').trim();
  const cliType = normalizeCliType(
    extra.cliType || (state && state.settings && state.settings.defaultCli) || 'agy'
  );
  const parentConvId =
    typeof extra.parentConvId === 'string' && extra.parentConvId.trim()
      ? extra.parentConvId.trim()
      : null;
  return {
    id: crypto.randomUUID(),
    title: explicit || defaultChatTitle(),
    titleSource: explicit ? 'manual' : 'pending',
    parentConvId,
    windowMode: extra.windowMode === 'multi' ? 'multi' : 'single',
    cliType,
    firstPrompt: '',
    autoTitleAt: null,
    sessionId: cliType === 'claude' ? crypto.randomUUID() : '',
    status: 'idle',
    startedBefore: false,
    lastExitCode: null,
    createdAt: new Date().toISOString(),
    lastActiveAt: null,
    startedAt: null,
    summary: '',
    summaryAt: null,
    summaryState: '',
    summaryError: '',
    firstMessage: '',
    firstMessageSource: '',
    firstMessageAt: null,
  };
}

function conversationTitle(node, index = 1) {
  const card = node.taskCard || {};
  const clean = (value) =>
    String(value || '')
      .replace(/^(下一步|当前下一步|next step|next)[:：\s-]*/i, '')
      .replace(/\s+/g, ' ')
      .replace(/[。；;，,、\s]+$/g, '')
      .trim();
  const base = clean(card.next) || clean(card.why) || clean(card.discussed);
  const clause = base.split(/[，,。；;]/)[0].trim();
  const chosen = clause.length >= 6 ? clause : base;
  const fallback = isEnglish()
    ? `${node.title || 'Task Group'} · Chat ${index}`
    : `${node.title || '任务组'} · 会话 ${index}`;
  let title = chosen ? Array.from(chosen).slice(0, 22).join('') : fallback;
  const used = new Set((node.conversations || []).map((conv) => conv.title));
  if (used.has(title)) {
    let n = 2;
    while (used.has(`${title} · ${n}`)) n += 1;
    title = `${title} · ${n}`;
  }
  return title;
}

function addNode({
  x = 0,
  y = 0,
  title = '',
  subtitle,
  color,
  cwd = '',
  skills = [],
  taskCard = null,
  conversations = [],
} = {}) {
  const palette = ['#e8b45f', '#6fcf97', '#e07a8b', '#6aa9f0', '#b79bf0', '#8b9bb4'];
  const node = {
    id: crypto.randomUUID(),
    title: String(title || '').trim() || defaultGroupTitle(),
    subtitle: subtitle || 'NEW GROUP',
    color: color || palette[get().nodes.length % palette.length],
    x: Math.round(x),
    y: Math.round(y),
    cwd: cwd || '',
    workdoc: '',
    skills: normalizeSkillIds(skills),
    taskCard: { ...TASK_DEFAULT, ...(taskCard || {}) },
    createdAt: new Date().toISOString(),
    conversations: [],
  };
  const percent = Number(node.taskCard.percent);
  node.taskCard.percent = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  for (const item of conversations) {
    node.conversations.push(
      makeConversation(typeof item === 'string' ? item : item?.title, node.conversations.length + 1, {
        cliType: item && typeof item === 'object' ? item.cliType : undefined,
      })
    );
  }
  get().nodes.push(node);
  saveSoon();
  return node;
}

function duplicateNode(nodeId, { dx = 44, dy = 44 } = {}) {
  const source = findNode(nodeId);
  if (!source) return null;
  return addNode({
    x: Number(source.x || 0) + dx,
    y: Number(source.y || 0) + dy,
    title: `${source.title}${isEnglish() ? ' copy' : ' 副本'}`,
    subtitle: source.subtitle,
    color: source.color,
    cwd: source.cwd,
    skills: [...(source.skills || [])],
    taskCard: { ...source.taskCard },
    conversations: source.conversations.map((conv) => ({ title: conv.title, cliType: conv.cliType })),
  });
}

function updateNode(nodeId, patch) {
  const node = findNode(nodeId);
  if (!node) return null;
  const allowed = ['title', 'subtitle', 'color', 'cwd', 'x', 'y'];
  for (const key of allowed) {
    if (patch[key] !== undefined) node[key] = patch[key];
  }
  if (patch.skills !== undefined) {
    node.skills = normalizeSkillIds(patch.skills);
  }
  if (patch.taskCard && typeof patch.taskCard === 'object') {
    node.taskCard = { ...node.taskCard, ...patch.taskCard };
    const percent = Number(node.taskCard.percent);
    node.taskCard.percent = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  }
  saveSoon();
  return node;
}

function deleteNode(nodeId) {
  const current = get();
  const node = findNode(nodeId);
  if (!node) return null;
  const conversations = [...node.conversations];
  current.nodes = current.nodes.filter((item) => item.id !== nodeId);
  current.edges = current.edges.filter(
    (edge) => edge.source !== nodeId && edge.target !== nodeId
  );
  const removedConvIds = new Set(conversations.map((conv) => conv.id));
  current.timelineRuns = (current.timelineRuns || []).filter(
    (run) => run.nodeId !== nodeId && !removedConvIds.has(run.convId)
  );
  for (const conv of conversations) removeConvLinksForConv(conv.id);
  if (current.multiCanvas && current.multiCanvas.workspaces) {
    for (const conv of conversations) delete current.multiCanvas.workspaces[conv.id];
  }
  saveSoon();
  return { node, conversations };
}

function addConversation(nodeId, title, extra = {}) {
  const node = findNode(nodeId);
  if (!node) return null;
  const index = node.conversations.length + 1;
  const conv = makeConversation(title, index, extra);
  node.conversations.push(conv);
  saveSoon();
  return conv;
}

function updateConversation(convId, patch) {
  const found = findConversation(convId);
  if (!found) return null;
  const { conv } = found;
  const allowed = [
    'title',
    'titleSource',
    'firstPrompt',
    'autoTitleAt',
    'status',
    'startedBefore',
    'lastExitCode',
    'lastActiveAt',
    'startedAt',
    'summary',
    'summaryAt',
    'summaryState',
    'summaryError',
    'firstMessage',
    'firstMessageSource',
    'firstMessageAt',
    'windowMode',
    'sessionId',
    'requireApproval',
    'autoDispatch',
    'autoReport',
    'interruptOnReport',
    'stage',
    'deliveryMode',
    'activeHandoffId',
  ];
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      if (key === 'sessionId') {
        conv.sessionId = typeof patch.sessionId === 'string' ? patch.sessionId.trim() : '';
      } else if (
        key === 'requireApproval' ||
        key === 'autoDispatch' ||
        key === 'autoReport' ||
        key === 'interruptOnReport'
      ) {
        conv[key] = patch[key] !== false;
      } else if (key === 'stage') {
        if (INTAKE_STAGES.includes(patch[key])) conv.stage = patch[key];
      } else if (key === 'deliveryMode') {
        if (INTAKE_DELIVERY_MODES.includes(patch[key])) conv.deliveryMode = patch[key];
      } else if (key === 'activeHandoffId') {
        conv.activeHandoffId =
          typeof patch[key] === 'string' && patch[key].trim() ? patch[key].trim() : null;
      } else {
        conv[key] = key === 'windowMode' && patch[key] !== 'multi' ? 'single' : patch[key];
      }
    }
  }
  if (patch.cliType !== undefined && isValidCliType(patch.cliType)) {
    const nextCli = normalizeCliType(patch.cliType);
    // 全局主 Chat 与入口 Agent 允许随时切换 CLI（切换后旧 sessionId 立即失效）。
    const canSwitch = !conv.startedBefore || conv.id === MASTER_CONV_ID || Boolean(conv.isIntake);
    if (canSwitch) {
      const changed = conv.cliType !== nextCli;
      conv.cliType = nextCli;
      if (changed) conv.sessionId = nextCli === 'claude' ? crypto.randomUUID() : '';
    }
  }
  saveSoon();
  return conv;
}

function deleteConversation(convId) {
  const current = get();
  const found = findConversation(convId);
  if (!found) return null;
  const { node, conv } = found;
  const removedIds = [];
  const queue = [conv];
  const seen = new Set();
  while (queue.length) {
    const item = queue.shift();
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    removedIds.push(item.id);
    for (const scan of current.nodes) {
      for (const other of scan.conversations) {
        if (other && other.parentConvId === item.id) queue.push(other);
      }
    }
  }
  const idSet = new Set(removedIds);
  for (const scan of current.nodes) {
    scan.conversations = scan.conversations.filter((item) => !idSet.has(item.id));
  }
  current.timelineRuns = (current.timelineRuns || []).filter((run) => !idSet.has(run.convId));
  for (const id of removedIds) removeConvLinksForConv(id);
  if (current.multiCanvas && current.multiCanvas.workspaces) {
    for (const id of removedIds) delete current.multiCanvas.workspaces[id];
  }
  saveSoon();
  return { node, conv, removedIds };
}

function todoGroup(groupId) {
  return get().todoGroups.find((group) => group.id === groupId) || null;
}

function addTodoGroup(title) {
  const value = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!value) return null;
  const group = {
    id: crypto.randomUUID(),
    title: value,
    createdAt: new Date().toISOString(),
  };
  get().todoGroups.push(group);
  saveSoon();
  return group;
}

function updateTodoGroup(groupId, patch = {}) {
  const group = todoGroup(groupId);
  if (!group) return null;
  if (patch.title !== undefined) {
    const value = String(patch.title).replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!value) return null;
    group.title = value;
  }
  saveSoon();
  return group;
}

function deleteTodoGroup(groupId) {
  const group = todoGroup(groupId);
  if (!group) return null;
  get().todoGroups = get().todoGroups.filter((item) => item.id !== groupId);
  get().todos = get().todos.filter((todo) => todo.groupId !== groupId);
  let fallback = get().todoGroups[0];
  if (!fallback) {
    fallback = {
      id: crypto.randomUUID(),
      title: inboxTitle(),
      createdAt: new Date().toISOString(),
    };
    get().todoGroups.push(fallback);
  }
  for (const todo of get().todos) {
    if (!todoGroup(todo.groupId)) todo.groupId = fallback.id;
  }
  saveSoon();
  return { group, fallback };
}

function addTodo(text, groupId) {
  const value = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!value) return null;
  const fallback = get().todoGroups[0];
  const target = todoGroup(groupId) || fallback;
  if (!target) return null;
  const todo = {
    id: crypto.randomUUID(),
    text: value,
    done: false,
    groupId: target.id,
    createdAt: new Date().toISOString(),
  };
  get().todos.push(todo);
  saveSoon();
  return todo;
}

function updateTodo(todoId, patch = {}) {
  const todo = get().todos.find((item) => item.id === todoId);
  if (!todo) return null;
  if (patch.text !== undefined) {
    const value = String(patch.text).replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!value) return null;
    todo.text = value;
  }
  if (patch.done !== undefined) todo.done = Boolean(patch.done);
  if (patch.groupId !== undefined) {
    const target = todoGroup(patch.groupId);
    if (target) todo.groupId = target.id;
  }
  saveSoon();
  return todo;
}

function deleteTodo(todoId) {
  const list = get().todos;
  const index = list.findIndex((item) => item.id === todoId);
  if (index < 0) return null;
  const [todo] = list.splice(index, 1);
  saveSoon();
  return todo;
}

function setGroupOrder(groupId, ordered) {
  const current = get().todos;
  const positions = [];
  current.forEach((todo, index) => {
    if (todo.groupId === groupId) positions.push(index);
  });
  if (!positions.length) return;
  const rest = new Set(ordered.map((todo) => todo.id));
  const remaining = current.filter(
    (todo) => todo.groupId === groupId && !rest.has(todo.id)
  );
  const finalList = [...ordered, ...remaining];
  positions.forEach((position, idx) => {
    if (finalList[idx]) current[position] = finalList[idx];
  });
}

function reorderTodos(ids, groupId) {
  if (!Array.isArray(ids)) return get().todos;
  const current = get().todos;
  const byId = new Map(current.map((todo) => [todo.id, todo]));
  const ordered = [];
  for (const id of ids) {
    const todo = byId.get(id);
    if (todo && (!groupId || todo.groupId === groupId)) ordered.push(todo);
  }
  if (!ordered.length) return current;
  if (groupId) {
    setGroupOrder(groupId, ordered);
  } else {
    const rest = new Set(ordered.map((todo) => todo.id));
    get().todos = [...ordered, ...current.filter((todo) => !rest.has(todo.id))];
  }
  saveSoon();
  return get().todos;
}

function moveTodo(todoId, groupId, beforeId) {
  const todo = get().todos.find((item) => item.id === todoId);
  const target = todoGroup(groupId);
  if (!todo || !target) return null;
  todo.groupId = target.id;
  const groupTodos = get().todos.filter(
    (item) => item.groupId === target.id && item.id !== todo.id
  );
  let index = groupTodos.length;
  if (beforeId) {
    const found = groupTodos.findIndex((item) => item.id === beforeId);
    if (found >= 0) index = found;
  }
  groupTodos.splice(index, 0, todo);
  setGroupOrder(target.id, groupTodos);
  saveSoon();
  return todo;
}

function clearDoneTodos(groupId) {
  get().todos = get().todos.filter(
    (todo) => !todo.done || (groupId && todo.groupId !== groupId)
  );
  saveSoon();
  return get().todos;
}

function setEdges(edges) {  if (!Array.isArray(edges)) return get().edges;
  const nodeIds = new Set(get().nodes.map((node) => node.id));
  const seen = new Set();
  get().edges = edges
    .filter((edge) => edge && nodeIds.has(edge.source) && nodeIds.has(edge.target))
    .filter((edge) => edge.source !== edge.target)
    .filter((edge) => {
      const key = `${edge.source}->${edge.target}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((edge) => ({
      id: edge.id || `e-${crypto.randomUUID()}`,
      source: edge.source,
      target: edge.target,
    }));
  saveSoon();
  return get().edges;
}

function setViewport(viewport) {
  if (!viewport) return;
  const x = Number(viewport.x);
  const y = Number(viewport.y);
  const zoom = Number(viewport.zoom);
  if (![x, y, zoom].every(Number.isFinite)) return;
  get().viewport = { x, y, zoom };
  saveSoon();
}

function setSettings(patch) {
  if (!patch || typeof patch !== 'object') return get().settings;
  const settings = get().settings;
  if (patch.language !== undefined) settings.language = normalizeLanguageSetting(patch.language);
  if (typeof patch.model === 'string') settings.model = patch.model.trim();
  if (typeof patch.claudeCli === 'string') settings.claudeCli = patch.claudeCli.trim();
  if (isValidCliType(patch.defaultCli)) settings.defaultCli = normalizeCliType(patch.defaultCli);
  for (const key of [
    'agyCli',
    'agyModel',
    'agyIntakeModel',
    'agyMasterModel',
    'agyWorkerModel',
    'claudeIntakeModel',
    'claudeMasterModel',
    'claudeWorkerModel',
    'codexCli',
    'codexModel',
    'codexIntakeModel',
    'codexMasterModel',
    'codexWorkerModel',
    'intakeEffort',
    'masterEffort',
    'workerEffort',
    'shellCli',
  ]) {
    if (typeof patch[key] === 'string') settings[key] = patch[key].trim();
  }
  if (typeof patch.autoTrust === 'boolean') settings.autoTrust = patch.autoTrust;
  if (typeof patch.skipPermissions === 'boolean') settings.skipPermissions = patch.skipPermissions;
  if (
    typeof patch.permissionMode === 'string' &&
    ['default', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions'].includes(
      patch.permissionMode
    )
  ) {
    settings.permissionMode = patch.permissionMode;
  }
  if (patch.filePreview && typeof patch.filePreview === 'object' && !Array.isArray(patch.filePreview)) {
    const { normalizeLimits } = require('./files');
    settings.filePreview = normalizeLimits({
      ...(settings.filePreview || {}),
      ...patch.filePreview,
    });
  }
  if (patch.projectRoot && typeof patch.projectRoot === 'string') {
    const nextRoot = path.resolve(patch.projectRoot);
    get().project.root = nextRoot;
    get().project.name = path.basename(nextRoot);
  }
  saveSoon();
  return settings;
}

function setProjectSkills(skills) {
  get().project.pinnedSkills = normalizeSkillIds(skills);
  saveSoon();
  return get().project.pinnedSkills;
}

function claimedSessionIds(cliType, excludeConvId = '') {
  const target = normalizeCliType(cliType);
  const claimed = new Set();
  for (const node of get().nodes) {
    for (const conv of node.conversations || []) {
      if (!conv) continue;
      const sessionId = typeof conv.sessionId === 'string' ? conv.sessionId.trim() : '';
      if (!sessionId) continue;
      if (excludeConvId && conv.id === excludeConvId) continue;
      if (normalizeCliType(conv.cliType) === target) claimed.add(sessionId);
    }
  }
  const master = get().masterChat;
  if (master && (!excludeConvId || master.id !== excludeConvId)) {
    const masterSession =
      typeof master.sessionId === 'string' ? master.sessionId.trim() : '';
    if (masterSession && normalizeCliType(master.cliType) === target) {
      claimed.add(masterSession);
    }
  }
  for (const intake of get().intakeChats || []) {
    if (!intake || (excludeConvId && intake.id === excludeConvId)) continue;
    const intakeSession =
      typeof intake.sessionId === 'string' ? intake.sessionId.trim() : '';
    if (intakeSession && normalizeCliType(intake.cliType) === target) {
      claimed.add(intakeSession);
    }
  }
  return claimed;
}

// ---------------- 对话连线（多对话复杂窗口） ----------------

function listConvLinks() {
  return get().convLinks || [];
}

function findConvLink(id) {
  return listConvLinks().find((link) => link.id === id) || null;
}

function addConvLink({
  sourceConvId,
  targetConvId,
  prompt = '',
  direction,
  workspaceId,
  kind = 'context',
} = {}) {
  const source = String(sourceConvId || '');
  const target = String(targetConvId || '');
  if (!source || !target || source === target) return null;
  const linkKind = kind === 'flow' ? 'flow' : 'context';
  const links = listConvLinks();
  const workspace =
    typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null;
  let resolved = ['forward', 'return'].includes(direction) ? direction : '';
  if (!resolved) {
    const reverse = links.find(
      (link) => link.sourceConvId === target && link.targetConvId === source
    );
    resolved = reverse ? 'return' : 'forward';
  }
  const existing = links.find(
    (link) =>
      link.sourceConvId === source &&
      link.targetConvId === target &&
      (link.kind || 'context') === linkKind &&
      (linkKind === 'flow' ? link.flowState === 'idle' : link.status === 'draft')
  );
  if (existing) {
    if (typeof prompt === 'string' && prompt) existing.prompt = prompt;
    if (workspace) existing.workspaceId = workspace;
    saveSoon();
    return existing;
  }
  const link = {
    id: crypto.randomUUID(),
    kind: linkKind,
    sourceConvId: source,
    targetConvId: target,
    direction: resolved,
    prompt: typeof prompt === 'string' ? prompt : '',
    workspaceId: workspace,
    promptToken: makePromptToken(linkKind),
    status: 'draft',
    createdAt: new Date().toISOString(),
    deliveredAt: null,
    verifiedAt: null,
    flowState: 'idle',
    flowFireCount: 0,
    flowMaxFires: FLOW_MAX_FIRES,
    flowTriggeredAt: null,
    flowDeliveredAt: null,
    flowCompletedAt: null,
    flowMeta: null,
  };
  get().convLinks.push(link);
  saveSoon();
  return link;
}

function updateConvLink(id, patch = {}) {
  const link = findConvLink(id);
  if (!link) return null;
  if (patch.kind !== undefined) {
    const nextKind = patch.kind === 'flow' ? 'flow' : 'context';
    if (nextKind !== (link.kind || 'context')) {
      link.kind = nextKind;
      link.promptToken = makePromptToken(nextKind);
      if (nextKind === 'flow') {
        link.flowState = 'idle';
        link.flowFireCount = 0;
        link.flowMaxFires = FLOW_MAX_FIRES;
        link.flowTriggeredAt = null;
        link.flowDeliveredAt = null;
        link.flowCompletedAt = null;
        link.flowMeta = null;
        link.status = 'draft';
        link.deliveredAt = null;
        link.verifiedAt = null;
      }
    }
  }
  if (patch.prompt !== undefined) {
    link.prompt = typeof patch.prompt === 'string' ? patch.prompt : '';
  }
  if (patch.promptToken !== undefined) {
    const token = typeof patch.promptToken === 'string' ? patch.promptToken.trim() : '';
    if (token) link.promptToken = token;
  }
  if (patch.status !== undefined && LINK_STATUSES.includes(patch.status)) {
    link.status = patch.status;
  }
  if (patch.deliveredAt !== undefined) link.deliveredAt = patch.deliveredAt || null;
  if (patch.verifiedAt !== undefined) link.verifiedAt = patch.verifiedAt || null;
  if (patch.flowState !== undefined && FLOW_STATES.includes(patch.flowState)) {
    link.flowState = patch.flowState;
  }
  if (patch.flowFireCount !== undefined) {
    const max = Number(link.flowMaxFires) || FLOW_MAX_FIRES;
    const count = Number(patch.flowFireCount);
    link.flowFireCount = Number.isFinite(count)
      ? Math.max(0, Math.min(max, Math.floor(count)))
      : 0;
  }
  link.flowMaxFires = FLOW_MAX_FIRES;
  if (patch.flowTriggeredAt !== undefined) {
    link.flowTriggeredAt = normalizeIsoOrNull(patch.flowTriggeredAt);
  }
  if (patch.flowDeliveredAt !== undefined) {
    link.flowDeliveredAt = normalizeIsoOrNull(patch.flowDeliveredAt);
  }
  if (patch.flowCompletedAt !== undefined) {
    link.flowCompletedAt = normalizeIsoOrNull(patch.flowCompletedAt);
  }
  if (patch.flowMeta !== undefined) {
    link.flowMeta = normalizeFlowMeta(patch.flowMeta);
  }
  saveSoon();
  return link;
}

function deleteConvLink(id) {
  const links = get().convLinks;
  const index = links.findIndex((link) => link.id === id);
  if (index < 0) return null;
  const [link] = links.splice(index, 1);
  saveSoon();
  return link;
}

function removeConvLinksForConv(convId) {
  const current = get();
  const id = String(convId || '');
  if (!id) return 0;
  const before = current.convLinks || [];
  const after = before.filter(
    (link) => link.sourceConvId !== id && link.targetConvId !== id
  );
  current.convLinks = after;
  if (
    current.multiCanvas &&
    current.multiCanvas.nodes &&
    Object.prototype.hasOwnProperty.call(current.multiCanvas.nodes, id)
  ) {
    delete current.multiCanvas.nodes[id];
  }
  if (current.multiCanvas && current.multiCanvas.workspaces) {
    for (const workspace of Object.values(current.multiCanvas.workspaces)) {
      if (
        workspace &&
        workspace.nodes &&
        typeof workspace.nodes === 'object' &&
        Object.prototype.hasOwnProperty.call(workspace.nodes, id)
      ) {
        delete workspace.nodes[id];
      }
    }
  }
  saveSoon();
  return before.length - after.length;
}

function getMultiCanvas(workspaceId) {
  const canvas = get().multiCanvas;
  if (!workspaceId) return canvas;
  const id = String(workspaceId);
  const workspaces =
    canvas && canvas.workspaces && typeof canvas.workspaces === 'object'
      ? canvas.workspaces
      : null;
  return (workspaces && workspaces[id]) || { nodes: {} };
}

function patchMultiCanvas(nodesPatch, workspaceId) {
  const current = get();
  const id =
    typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : 'default';
  if (
    !current.multiCanvas ||
    typeof current.multiCanvas !== 'object' ||
    Array.isArray(current.multiCanvas)
  ) {
    current.multiCanvas = { nodes: {}, workspaces: {} };
  }
  if (
    !current.multiCanvas.workspaces ||
    typeof current.multiCanvas.workspaces !== 'object' ||
    Array.isArray(current.multiCanvas.workspaces)
  ) {
    current.multiCanvas.workspaces = {};
  }
  const existing = current.multiCanvas.workspaces[id];
  const workspace =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? existing
      : { nodes: {} };
  if (
    !workspace.nodes ||
    typeof workspace.nodes !== 'object' ||
    Array.isArray(workspace.nodes)
  ) {
    workspace.nodes = {};
  }
  current.multiCanvas.workspaces[id] = workspace;
  if (!nodesPatch || typeof nodesPatch !== 'object' || Array.isArray(nodesPatch)) {
    saveSoon();
    return workspace;
  }
  for (const [convId, box] of Object.entries(nodesPatch)) {
    if (!convId) continue;
    if (box === null) {
      delete workspace.nodes[convId];
      continue;
    }
    if (typeof box !== 'object' || Array.isArray(box)) continue;
    const merged = { ...(workspace.nodes[convId] || {}) };
    for (const key of ['x', 'y', 'width', 'height']) {
      if (box[key] === undefined) continue;
      const value = Number(box[key]);
      if (Number.isFinite(value)) merged[key] = value;
    }
    workspace.nodes[convId] = merged;
  }
  saveSoon();
  return workspace;
}

// ---------------- Agent 运行时间线 CRUD ----------------

function listTimelineRuns() {
  return get().timelineRuns || [];
}

function findTimelineRun(id) {
  const value = String(id == null ? '' : id);
  if (!value) return null;
  return listTimelineRuns().find((run) => run.id === value) || null;
}

function addTimelineRun(runData = {}) {
  const current = get();
  if (!Array.isArray(current.timelineRuns)) current.timelineRuns = [];
  const run = normalizeTimelineRun(runData);
  if (!run) return null;
  current.timelineRuns.push(run);
  current.timelineRuns = capTimelineRuns(current.timelineRuns);
  saveSoon();
  return findTimelineRun(run.id);
}

function updateTimelineRun(id, patch = {}) {
  const run = findTimelineRun(id);
  if (!run) return null;
  if (patch.endedAt !== undefined) run.endedAt = normalizeIsoOrNull(patch.endedAt);
  if (patch.status !== undefined && TIMELINE_STATUSES.includes(patch.status)) {
    run.status = patch.status;
  }
  if (patch.prompt !== undefined) run.prompt = clampText(patch.prompt, 2000);
  if (patch.summary !== undefined) run.summary = clampText(patch.summary, 160);
  if (patch.result !== undefined) run.result = clampText(patch.result, 6000);
  if (patch.trigger !== undefined && TIMELINE_TRIGGERS.includes(patch.trigger)) {
    run.trigger = patch.trigger;
  }
  if (patch.a2aSourceTitle !== undefined) {
    run.a2aSourceTitle =
      typeof patch.a2aSourceTitle === 'string' && patch.a2aSourceTitle.trim()
        ? patch.a2aSourceTitle.trim().slice(0, 160)
        : null;
  }
  saveSoon();
  return run;
}

function removeTimelineRunsForConv(convId) {
  const value = String(convId == null ? '' : convId);
  if (!value) return 0;
  const current = get();
  const before = Array.isArray(current.timelineRuns) ? current.timelineRuns : [];
  const after = before.filter((run) => run.convId !== value);
  current.timelineRuns = after;
  saveSoon();
  return before.length - after.length;
}

// ---------------- SuperAgent 派发任务 CRUD ----------------

function listDispatches() {
  const current = get();
  if (!Array.isArray(current.dispatches)) current.dispatches = [];
  return current.dispatches;
}

function findDispatch(id) {
  const value = String(id == null ? '' : id).trim();
  if (!value) return null;
  return listDispatches().find((item) => item.id === value) || null;
}

function addDispatch(data = {}) {
  const current = get();
  if (!Array.isArray(current.dispatches)) current.dispatches = [];
  const item = normalizeDispatch(data);
  if (!item) return null;
  current.dispatches.unshift(item);
  current.dispatches = capDispatches(current.dispatches);
  saveSoon();
  return findDispatch(item.id);
}

function updateDispatch(id, patch = {}) {
  const item = findDispatch(id);
  if (!item || !patch || typeof patch !== 'object') return null;
  if (patch.targetNodeId !== undefined) item.targetNodeId = String(patch.targetNodeId || '').trim();
  if (patch.targetNodeTitle !== undefined) item.targetNodeTitle = clampText(patch.targetNodeTitle, 120);
  if (patch.targetNodeColor !== undefined) item.targetNodeColor = String(patch.targetNodeColor || '').trim();
  if (patch.targetConvId !== undefined) item.targetConvId = String(patch.targetConvId || '').trim();
  if (patch.targetConvTitle !== undefined) item.targetConvTitle = clampText(patch.targetConvTitle, 120);
  if (patch.targetCliType !== undefined && isValidCliType(patch.targetCliType)) {
    item.targetCliType = normalizeCliType(patch.targetCliType);
  }
  if (patch.spawnedWorker !== undefined) item.spawnedWorker = Boolean(patch.spawnedWorker);
  if (patch.status !== undefined && DISPATCH_STATUSES.includes(patch.status)) {
    item.status = patch.status;
  }
  if (patch.dispatchedAt !== undefined) item.dispatchedAt = normalizeIsoOrNull(patch.dispatchedAt);
  if (patch.completedAt !== undefined) item.completedAt = normalizeIsoOrNull(patch.completedAt);
  if (patch.reportedAt !== undefined) item.reportedAt = normalizeIsoOrNull(patch.reportedAt);
  if (patch.summarySnippet !== undefined) item.summarySnippet = clampText(patch.summarySnippet, 320);
  if (patch.error !== undefined) item.error = clampText(patch.error, 600);
  if (patch.resultFile !== undefined) item.resultFile = String(patch.resultFile || '');
  if (patch.transcriptFile !== undefined) item.transcriptFile = String(patch.transcriptFile || '');
  if (patch.awaitingHuman !== undefined) item.awaitingHuman = Boolean(patch.awaitingHuman);
  if (patch.retryCount !== undefined) {
    const count = Number(patch.retryCount);
    if (Number.isFinite(count) && count >= 0) item.retryCount = Math.floor(count);
  }
  saveSoon();
  return item;
}

function clearFinishedDispatches() {
  const current = get();
  const list = Array.isArray(current.dispatches) ? current.dispatches : [];
  current.dispatches = list.filter(
    (item) => item && (ACTIVE_DISPATCH_STATUSES.has(item.status) || item.status === 'awaiting_human')
  );
  saveSoon();
  return current.dispatches;
}

// ---------------- SuperAgent 主控回报队列 CRUD（持久化邮箱） ----------------

function listDispatchQueue() {
  const current = get();
  if (!Array.isArray(current.dispatchQueue)) current.dispatchQueue = [];
  return current.dispatchQueue;
}

function nextDispatchQueueSeq() {
  const list = listDispatchQueue();
  let max = 0;
  for (const item of list) {
    const seq = Number(item?.seq);
    if (Number.isFinite(seq) && seq > max) max = Math.floor(seq);
  }
  return max + 1;
}

function findDispatchQueueItem(ref) {
  const raw = String(ref == null ? '' : ref).trim();
  if (!raw) return null;
  const list = listDispatchQueue();
  const isUnconsumed = (item) => item && (item.state === 'pending' || item.state === 'notified');

  // 1. 精确 id 匹配
  const byId = list.find((item) => item && item.id === raw);
  if (byId) return byId;

  // 2. 序号匹配（支持 "#12" 或 "12"）
  const seqMatch = raw.match(/^#?(\d+)$/);
  if (seqMatch) {
    const seqNum = Number(seqMatch[1]);
    const bySeq = list.find((item) => item && Number(item.seq) === seqNum);
    if (bySeq) return bySeq;
  }

  // 3. dispatchId 精确匹配（优先未消费项）
  const byDispatchUnconsumed = list.find((item) => isUnconsumed(item) && item.dispatchId === raw);
  if (byDispatchUnconsumed) return byDispatchUnconsumed;
  const byDispatch = list.find((item) => item && item.dispatchId === raw);
  if (byDispatch) return byDispatch;

  // 4. key 或 dispatchId 前缀匹配（优先未消费项）
  const lower = raw.toLowerCase();
  const byKeyUnconsumed = list.find(
    (item) =>
      isUnconsumed(item) &&
      ((item.key && item.key.toLowerCase() === lower) ||
        (item.dispatchId && item.dispatchId.toLowerCase().startsWith(lower)))
  );
  if (byKeyUnconsumed) return byKeyUnconsumed;
  return (
    list.find(
      (item) =>
        item &&
        ((item.key && item.key.toLowerCase() === lower) ||
          (item.dispatchId && item.dispatchId.toLowerCase().startsWith(lower)))
    ) || null
  );
}

function enqueueDispatchQueueItem(data = {}) {
  const current = get();
  if (!Array.isArray(current.dispatchQueue)) current.dispatchQueue = [];
  const dispatchId = String(data.dispatchId || '').trim();
  if (!dispatchId) return null;

  // 若同一 dispatchId 仍有未消费条目，则原地刷新并重新标为 pending，避免重复堆叠。
  const existing = current.dispatchQueue.find(
    (item) =>
      item &&
      item.dispatchId === dispatchId &&
      (item.state === 'pending' || item.state === 'notified')
  );
  const now = new Date().toISOString();
  if (existing) {
    existing.event = clampText(data.event || existing.event, 40);
    existing.priority = data.priority === 'urgent' ? 'urgent' : existing.priority || 'normal';
    if (data.worker !== undefined) existing.worker = clampText(data.worker, 160);
    if (data.goal !== undefined) existing.goal = clampText(data.goal, 240);
    if (data.oneLineSummary !== undefined) existing.oneLineSummary = clampText(data.oneLineSummary, 280);
    if (data.error !== undefined) existing.error = clampText(data.error, 400);
    if (data.resultFile !== undefined) existing.resultFile = String(data.resultFile || '');
    if (data.transcriptFile !== undefined) existing.transcriptFile = String(data.transcriptFile || '');
    existing.state = 'pending';
    existing.updatedAt = now;
    saveSoon();
    return existing;
  }

  const seq = nextDispatchQueueSeq();
  const item = normalizeDispatchQueueItem(
    {
      ...data,
      seq,
      state: 'pending',
      createdAt: now,
      updatedAt: now,
    },
    seq
  );
  if (!item) return null;
  current.dispatchQueue.unshift(item);
  current.dispatchQueue = capDispatchQueue(current.dispatchQueue);
  saveSoon();
  return findDispatchQueueItem(item.id);
}

function updateDispatchQueueItem(id, patch = {}) {
  const item = findDispatchQueueItem(id);
  if (!item || !patch || typeof patch !== 'object') return null;
  if (patch.state !== undefined && DISPATCH_QUEUE_STATES.includes(patch.state)) {
    item.state = patch.state;
  }
  if (patch.notifiedAt !== undefined) item.notifiedAt = normalizeIsoOrNull(patch.notifiedAt);
  if (patch.claimedAt !== undefined) item.claimedAt = normalizeIsoOrNull(patch.claimedAt);
  if (patch.dismissedAt !== undefined) item.dismissedAt = normalizeIsoOrNull(patch.dismissedAt);
  if (patch.dismissReason !== undefined) item.dismissReason = clampText(patch.dismissReason, 240);
  if (patch.oneLineSummary !== undefined) item.oneLineSummary = clampText(patch.oneLineSummary, 280);
  if (patch.error !== undefined) item.error = clampText(patch.error, 400);
  item.updatedAt = new Date().toISOString();
  saveSoon();
  return item;
}

function clearResolvedDispatchQueue() {
  const current = get();
  const list = Array.isArray(current.dispatchQueue) ? current.dispatchQueue : [];
  current.dispatchQueue = list.filter(
    (item) => item && (item.state === 'pending' || item.state === 'notified')
  );
  saveSoon();
  return current.dispatchQueue;
}

// ---------------- 入口 Agent（Intake）与需求递交队列 CRUD ----------------

function listIntakeChats() {
  const current = get();
  if (!Array.isArray(current.intakeChats)) current.intakeChats = [];
  return current.intakeChats;
}

function findIntakeChat(id) {
  const value = String(id == null ? '' : id).trim();
  if (!value) return null;
  return listIntakeChats().find((item) => item && item.id === value) || null;
}

function addIntakeChat(options = {}) {
  const current = get();
  if (!Array.isArray(current.intakeChats)) current.intakeChats = [];
  if (current.intakeChats.length >= MAX_INTAKE_CHATS) return null;
  const index = current.intakeChats.length + 1;
  const defaultCli =
    options.cliType || current.masterChat?.cliType || current.settings?.defaultCli || 'agy';
  const intake = normalizeIntakeChat(
    {
      title: options.title,
      cliType: defaultCli,
      deliveryMode: options.deliveryMode || 'immediate',
    },
    index,
    current.settings
  );
  current.intakeChats.push(intake);
  saveSoon();
  return intake;
}

function updateIntakeChat(id, patch = {}) {
  const found = findIntakeChat(id);
  if (!found) return null;
  return updateConversation(found.id, patch);
}

function deleteIntakeChat(id) {
  const current = get();
  const value = String(id == null ? '' : id).trim();
  if (!value || !Array.isArray(current.intakeChats)) return null;
  const index = current.intakeChats.findIndex((item) => item && item.id === value);
  if (index < 0) return null;
  const [removed] = current.intakeChats.splice(index, 1);
  saveSoon();
  return removed;
}

function listIntakeHandoffs() {
  const current = get();
  if (!Array.isArray(current.intakeHandoffs)) current.intakeHandoffs = [];
  return current.intakeHandoffs;
}

function findIntakeHandoff(id) {
  const value = String(id == null ? '' : id).trim();
  if (!value) return null;
  return listIntakeHandoffs().find((item) => item && item.id === value) || null;
}

function addIntakeHandoff(data = {}) {
  const current = get();
  if (!Array.isArray(current.intakeHandoffs)) current.intakeHandoffs = [];
  const item = normalizeIntakeHandoff(data);
  if (!item) return null;
  current.intakeHandoffs.unshift(item);
  current.intakeHandoffs = capIntakeHandoffs(current.intakeHandoffs);
  saveSoon();
  return findIntakeHandoff(item.id);
}

function updateIntakeHandoff(id, patch = {}) {
  const item = findIntakeHandoff(id);
  if (!item || !patch || typeof patch !== 'object') return null;
  if (patch.status !== undefined && INTAKE_HANDOFF_STATUSES.includes(patch.status)) {
    item.status = patch.status;
  }
  if (patch.mode !== undefined && INTAKE_DELIVERY_MODES.includes(patch.mode)) {
    item.mode = patch.mode;
  }
  if (patch.priority !== undefined) {
    item.priority = patch.priority === 'urgent' ? 'urgent' : 'normal';
  }
  if (patch.specFile !== undefined) item.specFile = String(patch.specFile || '');
  if (patch.error !== undefined) item.error = clampText(patch.error, 400);
  if (patch.deliveredAt !== undefined) item.deliveredAt = normalizeIsoOrNull(patch.deliveredAt);
  saveSoon();
  return item;
}

function clearFinishedIntakeHandoffs() {
  const current = get();
  const list = Array.isArray(current.intakeHandoffs) ? current.intakeHandoffs : [];
  current.intakeHandoffs = list.filter(
    (item) => item && (item.status === 'queued' || item.status === 'delivering')
  );
  saveSoon();
  return current.intakeHandoffs;
}

module.exports = {
  MAX_TIMELINE_RUNS,
  MASTER_CONV_ID,
  MASTER_NODE_ID,
  INTAKE_NODE_ID,
  INTAKE_STAGES,
  INTAKE_DELIVERY_MODES,
  INTAKE_HANDOFF_STATUSES,
  defaultMasterChat,
  getMasterChat,
  updateMasterChat,
  listIntakeChats,
  findIntakeChat,
  addIntakeChat,
  updateIntakeChat,
  deleteIntakeChat,
  listIntakeHandoffs,
  findIntakeHandoff,
  addIntakeHandoff,
  updateIntakeHandoff,
  clearFinishedIntakeHandoffs,
  getLanguage,
  normalizeLanguageSetting,
  ROOT,
  configureWorkspace,
  flushSave,
  reload,
  init,
  get,
  saveNow,
  saveSoon,
  findNode,
  findConversation,
  addNode,
  duplicateNode,
  updateNode,
  deleteNode,
  addConversation,
  updateConversation,
  deleteConversation,
  addTodo,
  addTodoGroup,
  updateTodoGroup,
  deleteTodoGroup,
  updateTodo,
  deleteTodo,
  moveTodo,
  reorderTodos,
  clearDoneTodos,
  setEdges,
  setViewport,
  setSettings,
  setProjectSkills,
  claimedSessionIds,
  listConvLinks,
  findConvLink,
  addConvLink,
  updateConvLink,
  deleteConvLink,
  removeConvLinksForConv,
  getMultiCanvas,
  patchMultiCanvas,
  listTimelineRuns,
  findTimelineRun,
  addTimelineRun,
  updateTimelineRun,
  removeTimelineRunsForConv,
  MAX_DISPATCHES,
  MAX_DISPATCH_QUEUE,
  DISPATCH_QUEUE_STATES,
  DISPATCH_STATUSES,
  listDispatches,
  findDispatch,
  addDispatch,
  updateDispatch,
  clearFinishedDispatches,
  listDispatchQueue,
  findDispatchQueueItem,
  enqueueDispatchQueueItem,
  updateDispatchQueueItem,
  clearResolvedDispatchQueue,
};

Object.defineProperties(module.exports, {
  PROJECT_ROOT: { enumerable: true, get: getProjectRoot },
  DATA_DIR: { enumerable: true, get: getDataDir },
  LOG_DIR: { enumerable: true, get: getLogDir },
  CONTEXT_DIR: { enumerable: true, get: getContextDir },
  STATE_FILE: { enumerable: true, get: getStateFile },
});
