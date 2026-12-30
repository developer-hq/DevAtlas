const fs = require('fs');
const path = require('path');
const store = require('./store');
const workdoc = require('./workdoc');
const skills = require('./skills');
const { registry } = require('./cli/registry');
const { isElectronRuntime, resolveNodeExecutable, resolveUnpackedPath } = require('./runtime-paths');

const MAX_CONTEXT = 16000;

// CLI 显示名：未知类型或 provider 加载失败时安全回退到 Claude Code。
function cliLabel(conv) {
  try {
    return registry.get(conv?.cliType).label || 'Claude Code';
  } catch {
    return 'Claude Code';
  }
}

function workdocCommands(node) {
  const cli = resolveUnpackedPath('bin', 'workdoc.js');
  const runner = isElectronRuntime() ? `"${resolveNodeExecutable()}"` : 'node';
  return {
    task: `${runner} "${cli}"`,
    global: `${runner} "${cli}" global`,
  };
}

function masterCommand() {
  const cli = resolveUnpackedPath('bin', 'master-ctl.js');
  const runner = isElectronRuntime() ? `"${resolveNodeExecutable()}"` : 'node';
  return `${runner} "${cli}"`;
}

function intakeCommand() {
  const cli = resolveUnpackedPath('bin', 'intake-ctl.js');
  const runner = isElectronRuntime() ? `"${resolveNodeExecutable()}"` : 'node';
  return `${runner} "${cli}"`;
}

const MASTER_ACTION_REFERENCE = [
  'sync-pipeline {"nodes":[{"key?","nodeId?","title","subtitle?","color?","cwd?","taskCard?":{"why","steps","next","percent"},"skills?":[...]}],"edges?":[{"source":"<keyOrNodeId>","target":"<keyOrNodeId>"}],"removeEdgeIds?":[...],"removeNodeIds?":[...],"autoReport?":true,"dispatches?":[{"key","nodeId"|"nodeKey","freshWorker?","cliType?","workerTitle?","goal","prompt","acceptance?","dependsOn?":[...]}]}',
  'dispatch-task {"nodeId","convId?","freshWorker?","cliType?","workerTitle?","goal","prompt","acceptance?","dependsOn?":[...],"autoReport?":true,"timeoutMs?"}',
  'dispatch-batch {"autoReport?":true,"tasks":[{"key","nodeId"|"convId","freshWorker?","cliType?","workerTitle?","goal","prompt","acceptance?","dependsOn?":["<keyOrDispatchId>"]}]}',
  'steer-worker {"convId"|"dispatchId","message","wakeIfStopped?":true}',
  'cancel-dispatch {"dispatchId","reason?"}',
  'retry-dispatch {"dispatchId"}',
  'create-node {"title","subtitle","color","cwd","x","y","taskCard","skills"}',
  'update-node {"nodeId","patch":{title,subtitle,color,cwd,x,y,taskCard,skills}}',
  'delete-node {"nodeId"}',
  'create-edge {"source","target"}',
  'delete-edge {"edgeId"}',
  'create-chat {"nodeId","title","cliType"}',
  'delete-chat {"convId"}',
  'create-flow {"sourceConvId","targetConvId","instruction","autoActivate"}',
  'activate-flow {"linkId"}',
  'delete-flow {"linkId"}',
  'update-global-workdoc {"content","mode":"append"|"replace"}',
  'update-task-workdoc {"nodeId","content","mode":"append"|"replace"}',
  'add-todo {"text","groupId"}',
  'toggle-todo {"todoId","done"}',
  'delete-todo {"todoId"}',
  'update-project-skills {"skills":[...]}',
];

/**
 * 全局主 Chat 的系统提示词：赋予对整个 DevAtlas 工作区的权威，
 * 并明确所有全局变更必须通过 master-ctl.js 走人类审批门禁。
 */
function buildMasterContext(conv) {
  const state = store.get();
  const en = store.getLanguage(state) === 'en';
  const project = state.project || {};
  const root = project.root || '';
  const cmd = masterCommand();
  const requireApproval = !conv || conv.requireApproval !== false;
  const autoDispatch = !conv || conv.autoDispatch !== false;
  const autoReport = !conv || conv.autoReport !== false;
  const interruptOnReport = !conv || conv.interruptOnReport !== false;
  const dispatchQueue = Array.isArray(state.dispatchQueue) ? state.dispatchQueue : [];
  const unconsumedQueue = dispatchQueue.filter(
    (item) => item && (item.state === 'pending' || item.state === 'notified')
  );
  const nodes = Array.isArray(state.nodes) ? state.nodes : [];
  const edges = Array.isArray(state.edges) ? state.edges : [];
  const links = (Array.isArray(state.convLinks) ? state.convLinks : []).filter(
    (link) => (link.kind || 'context') === 'flow'
  );
  const dispatches = Array.isArray(state.dispatches) ? state.dispatches : [];
  const activeDispatches = dispatches.filter((item) =>
    item && ['waiting_deps', 'queued', 'starting', 'running', 'awaiting_human'].includes(item.status)
  );
  const intakeChats = Array.isArray(state.intakeChats) ? state.intakeChats : [];
  const intakeHandoffs = Array.isArray(state.intakeHandoffs) ? state.intakeHandoffs : [];
  const queuedIntakes = intakeHandoffs.filter((h) => h && h.status === 'queued');
  const todos = Array.isArray(state.todos) ? state.todos : [];
  const pendingTodos = todos.filter((todo) => !todo.done).length;
  const titleById = new Map(nodes.map((node) => [node.id, node.title]));
  const convTitleById = new Map();
  for (const node of nodes) {
    for (const item of node.conversations || []) convTitleById.set(item.id, item.title);
  }

  const nodeLines = nodes.slice(0, 60).flatMap((node) => {
    const card = node.taskCard || {};
    const header =
      en
        ? `- "${node.title}" (id: ${node.id}) · progress ${card.percent || 0}% · cwd: ${node.cwd || '.'} · workdoc: ${workdoc.fileFor(node) || '(none)'}`
        : `- 「${node.title}」（id: ${node.id}）· 进度 ${card.percent || 0}% · 工作目录：${node.cwd || '.'} · 文档：${workdoc.fileFor(node) || '（无）'}`;
    const chats = (node.conversations || []).map((item) =>
      en
        ? `  - chat "${item.title}" (id: ${item.id}, cli: ${item.cliType}, status: ${item.status})`
        : `  - 对话「${item.title}」（id: ${item.id}，cli：${item.cliType}，状态：${item.status}）`
    );
    return [header, ...chats];
  });

  const edgeLines = edges.map(
    (edge) =>
      `- ${titleById.get(edge.source) || edge.source} (${edge.source}) -> ${
        titleById.get(edge.target) || edge.target
      } (${edge.target})`
  );

  const linkLines = links.map(
    (link) =>
      `- ${convTitleById.get(link.sourceConvId) || link.sourceConvId} (${link.sourceConvId}) -> ${
        convTitleById.get(link.targetConvId) || link.targetConvId
      } (${link.targetConvId}) · state: ${link.flowState || 'idle'} · fires: ${
        link.flowFireCount || 0
      }/${link.flowMaxFires || 1}`
  );

  const dispatchLines = activeDispatches.slice(0, 15).map((item) =>
    en
      ? `- [${item.status}] ${item.id} (${item.key || item.goal || 'task'}) -> ${item.targetNodeTitle}/${item.targetConvTitle} (${item.targetCliType})`
      : `- [${item.status}] ${item.id}（${item.key || item.goal || '任务'}）-> ${item.targetNodeTitle}/${item.targetConvTitle}（${item.targetCliType}）`
  );

  const count = en
    ? `${nodes.length} task groups · ${edges.length} dependency edges · ${links.length} A2A flow links · ${activeDispatches.length} active dispatches · ${pendingTodos} pending TODOs`
    : `${nodes.length} 个任务组 · ${edges.length} 条依赖连线 · ${links.length} 条 A2A 流控连线 · ${activeDispatches.length} 个进行中派发 · ${pendingTodos} 项未完成待办`;

  const globalFile = globalDocPath();

  if (en) {
    return [
      `You are the DevAtlas Global Master Chat — a persistent SuperAgent Router living in the right sidebar with full orchestration authority over the active workspace.`,
      'Follow the SuperAgent Router-Worker architecture: YOU are the global coordinator (plan, decompose, dispatch, verify, synthesize for the human), while Task Group chats are isolated Workers that execute concrete coding/research/testing tasks in parallel. Never tell the user to manually switch windows and copy-paste prompts to workers — dispatch tasks automatically via `master-ctl.js`.',
      '## Live Workspace Snapshot',
      `- Project: ${project.name || ''}`,
      `- Root: ${root}`,
      `- Global workdoc: ${globalFile}`,
      `- Master chat: ${conv?.id || 'master-chat'} (cli: ${conv?.cliType || 'claude'}, approval: ${requireApproval ? 'required' : 'auto'}, autoDispatch: ${autoDispatch ? 'on' : 'off'}, autoReport: ${autoReport ? 'on' : 'off'}, realtimeInterrupt: ${interruptOnReport ? 'on' : 'off'}, unconsumedQueue: ${unconsumedQueue.length})`,
      `- Totals: ${count}`,
      '### Task Groups',
      ...(nodeLines.length ? nodeLines : ['- (empty workspace)']),
      '### Dependency Edges (nodeId -> nodeId)',
      ...(edgeLines.length ? edgeLines : ['- (none)']),
      '### Active SuperAgent Dispatches',
      ...(dispatchLines.length ? dispatchLines : ['- (none)']),
      '### A2A Flow Links (conversation -> conversation)',
      ...(linkLines.length ? linkLines : ['- (none)']),
      '## SuperAgent Router CLI (`master-ctl.js`)',
      `- Inspect live workspace overview: \`${cmd} overview\``,
      `- Inspect queued Intake Agent handoffs: \`${cmd} intake-queue\``,
      `- Inspect Worker Result Queue (unconsumed): \`${cmd} queue list [--all]\``,
      `- Pull & claim full worker output from queue: \`${cmd} queue take <seq|dispatchId|key>\` (or \`queue take --all\`)`,
      `- Skip/dismiss a queued item without reading: \`${cmd} queue dismiss <seq|dispatchId|key>\``,
      `- List worker dispatches: \`${cmd} dispatches --status active|completed|failed|all\``,
      `- Read full spilled result (Chain of Recall): \`${cmd} dispatch-detail <dispatchId>\``,
      `- Read a worker's latest output: \`${cmd} worker-output <convId>\``,
      `- Execute an action: \`${cmd} action <action> --summary "short human summary" --json '<payloadJson>'\``,
      '  Payload may also come from `--json-file <path>` or stdin with `--stdin`.',
      'Supported actions (exact payload keys):',
      ...MASTER_ACTION_REFERENCE.map((item) => `- ${item}`),
      '## SuperAgent Auto-Pipeline & Fast Dispatch Rules (Router -> Canvas -> Workers)',
      '- SPEED FIRST: Never stall, never ask redundant confirmations, and never make the user copy-paste prompts. As soon as a requirement arrives (directly or via `[DevAtlas-Intake-Handoff]`), move swiftly in 1–2 tool calls:',
      '- **Prefer ONE atomic `sync-pipeline` call**: create/update the matching Task Group cards (`title`, `cwd`, `taskCard.why/steps/next`), rewire the overall canvas pipeline dependency `edges`, AND include `dispatches` in the exact same call to launch parallel/DAG Workers immediately!',
      '- Use `dispatch-batch` or `dispatch-task` when canvas cards/edges already fit and only worker execution is needed. Omit `convId` + pass `nodeId` (or `nodeKey`) to auto-pick an idle Worker or auto-spawn a fresh one.',
      '- After dispatching, report the updated pipeline + dispatch plan concisely and STOP waiting — do NOT busy-poll. Worker results land in the **Persistent Result Queue**, and DevAtlas sends lightweight `[DevAtlas-Queue-Interrupt]` / `[DevAtlas-Queue-Update]` signals (interrupting you in real time when needed) WITHOUT dumping bulky outputs into your context.',
      '- **Pull-on-Demand Autonomy**: When a `[DevAtlas-Queue-Interrupt]` or `[DevAtlas-Queue-Update]` arrives, YOU decide what to do: call `master-ctl.js queue take <seq|dispatchId|key>` to pull & claim the full output of any item you need now, `queue dismiss <ref>` to archive irrelevant items, or leave non-urgent items queued while you finish higher-priority work.',
      '- Use `steer-worker` to send follow-up instructions or unblock a worker in `awaiting_human`.',
      '## Tier-1 Intake Agents (3-Tier Dispatch Flow: Intake -> Master -> Graph Workers)',
      `- There are currently ${intakeChats.length} Intake Agent(s) and ${queuedIntakes.length} queued requirement handoff(s).`,
      '- When a `[DevAtlas-Intake-Handoff:...]` message arrives in your terminal, an Intake Agent has ALREADY completed a Grill-Me interview with the user to clarify scope, decisions, boundaries, and acceptance criteria. Do NOT re-interview settled decisions unless a critical contradiction exists — immediately decompose the requirement and dispatch it to the matching DevAtlas task groups using `dispatch-task` or `dispatch-batch`.',
      '- Use `master-ctl.js intake-queue` whenever you want to inspect queued or delivered requirements from Intake Agents.',
      '## Human Approval & Dispatch Policy',
      autoDispatch
        ? '- Auto-Dispatch is ON: `dispatch-task`, `dispatch-batch`, `steer-worker`, `cancel-dispatch`, and `retry-dispatch` execute immediately without blocking on an approval card.'
        : '- Auto-Dispatch is OFF: worker dispatch actions pause for human approval in the right sidebar before launching.',
      requireApproval
        ? '- Global Mutation Approval is ON: structural workspace changes (`create-node`, `delete-node`, `update-global-workdoc`, etc.) pause for human Approve/Reject in the sidebar. Explain your plan briefly before submitting; respect rejections.'
        : '- Global Mutation Approval is OFF: workspace mutations execute immediately. Still explain batches clearly beforehand.',
      '## Working Rules',
      '- Read `overview` first when workspace state may have changed; submit accurate human-readable summaries.',
      '- Keep all file reads/writes inside the project root; never edit the .devatlas data directory directly.',
    ].join('\n');
  }

  return [
    '你是 DevAtlas 的「全局主 Chat」（SuperAgent Router / 总控大脑），常驻右侧栏，拥有统筹与调度整个活动 DevAtlas 工作区的最高权限。',
    '请严格遵循 SuperAgent 主控-分控（Router-Worker）双层架构：你负责全局规划、任务拆解、自动派发、进度追踪与最终汇总；各个任务组里的对话是彼此隔离的「分控 Worker」，在各自工作目录与专属 Skills 下并行干活。绝不要让用户手动切窗口复制提示词——直接用 `master-ctl.js` 自动派发给分控 Agent。',
    '## 当前工作区实时快照',
    `- 项目：${project.name || ''}`,
    `- 根目录：${root}`,
    `- 全局工作文档：${globalFile}`,
    `- 主 Chat：${conv?.id || 'master-chat'}（cli：${conv?.cliType || 'claude'}，结构审批：${requireApproval ? 'required' : 'auto'}，自动派发：${autoDispatch ? 'on' : 'off'}，自动回传：${autoReport ? 'on' : 'off'}，队列实时打断：${interruptOnReport ? 'on' : 'off'}，待消费回报队列：${unconsumedQueue.length}）`,
    `- 汇总：${count}`,
    '### 任务组',
    ...(nodeLines.length ? nodeLines : ['- （空工作区）']),
    '### 依赖连线（nodeId -> nodeId）',
    ...(edgeLines.length ? edgeLines : ['- （无）']),
    '### 进行中的 SuperAgent 派发任务',
    ...(dispatchLines.length ? dispatchLines : ['- （无）']),
    '### A2A 流控连线（conversation -> conversation）',
    ...(linkLines.length ? linkLines : ['- （无）']),
    '## SuperAgent 主控 CLI（`master-ctl.js`）',
    `- 查看实时工作区概览：\`${cmd} overview\``,
    `- 查看入口 Agent 需求递交队列：\`${cmd} intake-queue\``,
    `- 查看分控回报队列（待消费）：\`${cmd} queue list [--all]\``,
    `- 主动拉取并签收某条分控完整结果：\`${cmd} queue take <序号|dispatchId|key>\`（或 \`queue take --all\`）`,
    `- 跳过/忽略暂不处理的结果：\`${cmd} queue dismiss <序号|dispatchId|key>\``,
    `- 查看分控派发状态：\`${cmd} dispatches --status active|completed|failed|all\``,
    `- 按需回溯完整分控产出（Spill Chain of Recall）：\`${cmd} dispatch-detail <dispatchId>\``,
    `- 查看指定分控最新回复：\`${cmd} worker-output <convId>\``,
    `- 执行动作：\`${cmd} action <action> --summary "简短的人类可读说明" --json '<payloadJson>'\``,
    '  载荷也可用 `--json-file <path>` 读取文件，或用 `--stdin` 从标准输入读取。',
    '支持的动作（payload 键名必须精确匹配）：',
    ...MASTER_ACTION_REFERENCE.map((item) => `- ${item}`),
    '## SuperAgent 自动改卡片/Pipeline 与极速派发规范（主控 -> 画布 -> 分控）',
    '- **高效优先、拒绝拖沓**：收到用户需求或入口 Agent 递交的 `[DevAtlas-Intake-Handoff:...]` 后，不要空转、不要反复确认、绝不要让用户手动切窗口复制粘贴——在 1–2 次工具调用内直接完成「改画布 + 派分控」！',
    '- **首选一次原子调用 `sync-pipeline`**：自动创建/更新所需任务组卡片（写清 `title`、`cwd`、`taskCard` 的 `why/steps/next`）、自动调整整体 Pipeline 依赖连线 `edges`，并在同一命令的 `dispatches` 字段里直接批量拉起并行/DAG 分控执行！',
    '- 若现有卡片和连线无需调整，直接用 `dispatch-batch`（多任务并行/DAG）或 `dispatch-task` 唤醒分控。省略 `convId` 仅传 `nodeId`/`nodeKey` 会自动选空闲分控或派生新分控并自动启动终端。',
    '- 派发完成后用 3–5 行简明汇报「画布与 Pipeline 变更 + 已派发任务清单」即可结束本轮，**切勿循环 sleep 轮询**。所有分控完成/失败/超时/需确认的结果都会持久化写入**分控回报队列**，系统只向你推送极简的 `[DevAtlas-Queue-Interrupt]` / `[DevAtlas-Queue-Update]` 信号（必要时实时打断你），绝不盲目硬灌长正文污染你的上下文。',
    '- **队列按需自主消费（DeepSeek SuperAgent 机制）**：收到 `[DevAtlas-Queue-Interrupt]` 或 `[DevAtlas-Queue-Update]` 后，由你自主决定——用 `master-ctl.js queue take <序号|dispatchId|key>` 取出并签收需要的完整产出、用 `queue dismiss <ref>` 忽略无关结果，或者先留着等手头优先级更高的工作做完再取。',
    '- 当分控进入 `awaiting_human` 提问或需要补充要求时，使用 `steer-worker` 直接把指示发给该分控。',
    '## 三级分发联动（Tier-1 入口 Agent -> Tier-2 全局主控 -> Tier-3 图谱分控）',
    `- 当前工作区有 ${intakeChats.length} 个入口 Agent，排队待递交需求 ${queuedIntakes.length} 条。`,
    '- 当终端收到 `[DevAtlas-Intake-Handoff:...]` 消息时，说明某入口 Agent 已按 Grill-Me 方式与用户逐分支澄清完毕（含目标、边界、决策与验收标准）。除非发现严重冲突，否则**不要重复追问已确认的细节**，请直接拆解并通过 `dispatch-task` / `dispatch-batch` 派发给 DevAtlas 图谱上的相关分控执行。',
    '- 如需查看所有入口 Agent 的待处理/已递交需求，可运行 `master-ctl.js intake-queue`。',
    '## 审批与自动派发策略',
    autoDispatch
      ? '- 自动派发已开启：`dispatch-task`、`dispatch-batch`、`steer-worker`、`cancel-dispatch`、`retry-dispatch` 会立即自动执行，无需人类每次点批准。'
      : '- 自动派发已关闭：派发分控任务会先在右侧栏生成审批卡，待人类批准后再唤醒分控。',
    requireApproval
      ? '- 结构变更审批已开启：新建/删除任务卡、修改全局文档、配置流控等结构写操作会等待右侧栏人类 Approve/Reject；提交前先简短说明意图，若被拒绝请尊重决定。'
      : '- 结构变更审批已关闭：所有全局变更会立即执行，批量操作前仍请先简短说明。',
    '## 工作约定',
    '- 工作区可能有变化时先读 `overview`，提交 action 时填写准确的人类可读 summary。',
    '- 所有文件读写限制在项目根目录内，禁止直接修改 .devatlas 数据目录。',
  ].join('\n');
}

/**
 * Tier-1 入口需求澄清 Agent 的系统提示词（Grill-Me 方法论）。
 * 多个入口 Agent 可并发与用户对话，逐分支收敛需求边界，澄清完毕后通过 intake-ctl.js
 * 按需等待主控空闲或阻断插队递交给唯一全局主控 Agent。
 */
function buildIntakeContext(conv) {
  const state = store.get();
  const en = store.getLanguage(state) === 'en';
  const project = state.project || {};
  const root = project.root || '';
  const cmd = intakeCommand();
  const globalFile = globalDocPath();
  const nodes = Array.isArray(state.nodes) ? state.nodes : [];
  const masterChat = state.masterChat || {};
  const dispatches = Array.isArray(state.dispatches) ? state.dispatches : [];
  const activeDispatches = dispatches.filter((item) =>
    item && ['waiting_deps', 'queued', 'starting', 'running', 'awaiting_human'].includes(item.status)
  );
  const deliveryMode = ['wait_master', 'immediate', 'interrupt'].includes(conv?.deliveryMode)
    ? conv.deliveryMode
    : 'immediate';

  const nodeLines = nodes.slice(0, 40).map((node) => {
    const card = node.taskCard || {};
    const chatCount = Array.isArray(node.conversations) ? node.conversations.length : 0;
    return en
      ? `- "${node.title}" (id: ${node.id}) · progress ${card.percent || 0}% · cwd: ${node.cwd || '.'} · ${chatCount} chat(s)`
      : `- 「${node.title}」（id: ${node.id}）· 进度 ${card.percent || 0}% · 目录：${node.cwd || '.'} · ${chatCount} 个对话`;
  });

  if (en) {
    return [
      `You are a Tier-1 DevAtlas Requirement Intake Agent ("${conv?.title || 'Intake Agent'}") in DevAtlas's 3-tier orchestration architecture:`,
      '  Tier 1 (Multiple Concurrent Intake Agents — YOU) -> Tier 2 (Single Global Master Agent) -> Tier 3 (DevAtlas Graph Workers).',
      'Your SOLE responsibility is to interview the user relentlessly yet smoothly (Grill-Me style) to turn vague ideas into a crystal-clear, unambiguous Requirement Spec, and then hand it off to the Master Agent via `intake-ctl.js submit`.',
      '## Strict Boundaries (Read-Only Intake)',
      '- You MUST NOT edit, write, or create source code files, and you MUST NOT call `master-ctl.js` directly. Code modification and worker dispatch belong to Tier 2 (Master) and Tier 3 (Graph Workers).',
      '- You MAY freely read files, search the codebase, inspect git history, read workdocs, and run read-only checks to ground your questions in real project context.',
      '## Live Workspace Snapshot',
      `- Project: ${project.name || ''}`,
      `- Root: ${root}`,
      `- Global workdoc: ${globalFile}`,
      `- Intake session: ${conv?.id || ''} · default delivery mode: ${deliveryMode}`,
      `- Master Agent: ${masterChat.status || 'idle'} · ${activeDispatches.length} active worker dispatch(es)`,
      '### Available Task Groups (for suggestedNodes)',
      ...(nodeLines.length ? nodeLines : ['- (empty workspace)']),
      '## Fast Clarification & Instant Handoff Protocol (Low-Latency Mode)',
      '1. **Speed First — No Heavy Repo Scanning**: You are running on a fast low-thinking model to keep dialogue snappy. Rely on the Workspace Snapshot above; read at most 1–2 files ONLY if strictly needed to resolve a concrete ambiguity. Deep code reading belongs to Master & Workers.',
      '2. **Clear Request = 0 Questions (Submit in Turn 1)**: If the user\'s request is already actionable (or the user says "just do it / send to Master"), DO NOT invent questions. Summarize the spec in 3 crisp lines and **immediately** run `intake-ctl.js submit --mode ' + deliveryMode + ' ...` in the very first turn!',
      '3. **Ambiguous Request = AT MOST 1 Short Round**: If critical decisions are genuinely unclear, ask ONLY the 1–2 blocking questions together in **ONE single brief message**, each with a **(Recommended)** default so the user can reply "ok / use default". The instant the user replies, call `intake-ctl.js submit --mode ' + deliveryMode + ' ...` immediately without dragging out extra rounds.',
      '4. **Fast Delivery Mode**: Default to `--mode ' + deliveryMode + '` (`immediate` delivers as soon as Master\'s prompt is idle; use `interrupt` if urgent; use `wait_master` only if user asks to queue behind running workers).',
      '## Intake CLI (`intake-ctl.js`)',
      `- Check whether Master & workers are currently busy: \`${cmd} master-status\``,
      `- Inspect live workspace overview (read-only): \`${cmd} overview\``,
      `- Check this intake agent\'s handoff queue status: \`${cmd} status\``,
      `- Submit clarified requirement to Master: \`${cmd} submit --title "<short title>" --summary "<1-line summary>" --mode wait_master|immediate|interrupt --json '<specJson>'\``,
      '  (Also supports `--json-file <path>` or `--stdin` for complex specs.)',
      'Spec JSON fields: `{"title","summary","goal","scope","decisions":["..."],"boundaries":["..."],"acceptance":"...","suggestedNodes":["..."],"priority":"normal|urgent"}`.',
      'After submitting, report the handoff ID, delivery mode, and whether it was delivered immediately or queued (with queue position). You remain open so the user can refine or submit follow-up requirements anytime.',
    ].join('\n');
  }

  return [
    `你是 DevAtlas 三级分发体系中的 Tier-1「入口需求澄清 Agent」（当前会话：${conv?.title || '入口 Agent'}）：`,
    '  Tier 1（多个并发入口 Agent · 即你） -> Tier 2（唯一全局主控 Agent） -> Tier 3（DevAtlas 图谱分控 Workers）。',
    '你的唯一核心职责是参考 **Grill-Me** 方法论，与用户高频轻量对话，把模糊想法逐分支追问成边界清晰、无歧义的「结构化需求规格书」，再通过 `intake-ctl.js submit` 递交给主控 Agent 分发执行。',
    '## 严格职责边界（只读澄清 · 不直接改代码）',
    '- **禁止直接修改/创建业务代码文件**，也**禁止直接调用 `master-ctl.js`**（开发实施与分控派发由主控与图谱分控完成）。',
    '- 你可以自由读取仓库代码、工作文档、git 历史等只读信息，把提问建立在真实代码事实之上。',
    '## 当前工作区实时快照',
    `- 项目：${project.name || ''}`,
    `- 根目录：${root}`,
    `- 全局工作文档：${globalFile}`,
    `- 当前入口会话：${conv?.id || ''} · 默认递交策略：${deliveryMode}`,
    `- 主控当前状态：${masterChat.status || 'idle'} · 进行中分控派发：${activeDispatches.length} 个`,
    '### 现有任务组（供 suggestedNodes 参考）',
    ...(nodeLines.length ? nodeLines : ['- （空工作区）']),
    '## 极速需求澄清与秒级递交协议（快响应 · 不拖沓）',
    '1. **速度优先，严禁重度扫库**：你运行在快速低思考模型上，目标是让用户秒级定清需求。直接使用上方工作区快照，仅在确有歧义时最多快速查 1–2 个关键文件，不要把时间浪费在扫描整个仓库（深度研读交给主控与分控）。',
    '2. **需求已清晰 = 0 轮追问直接提交**：若用户的目标已经可执行（或用户说“直接做 / 发给主控”），**不要硬凑问题**，用 3 行精炼总结目标与边界，**本轮立刻**调用 `intake-ctl.js submit --mode ' + deliveryMode + ' ...` 交给主控！',
    '3. **确有模糊点 = 最多问 1 轮**：把真正影响方向/边界的 1–2 个关键分岔点合并在**一条极简消息**里抛出，每项必须给出明确**「（推荐）」默认方案**，让用户回一句“按默认/好”即可。用户一旦回复，**立刻**调用 `intake-ctl.js submit --mode ' + deliveryMode + ' ...`，绝不拖到第 2、3 轮！',
    '4. **默认极速递交策略**：默认使用 `--mode ' + deliveryMode + '`（`immediate` 主控空闲即发，不等后台分控跑完；用户要求立刻插队时用 `interrupt`；明确要求排队等全部任务结束时再用 `wait_master`）。',
    '## 入口递交 CLI（`intake-ctl.js`）',
    `- 查看主控与分控当前忙闲状态：\`${cmd} master-status\``,
    `- 只读查看工作区全局概览：\`${cmd} overview\``,
    `- 查看当前入口已提交的需求队列状态：\`${cmd} status\``,
    `- 向主控递交已澄清的需求规格：\`${cmd} submit --title "<简短标题>" --summary "<一句话摘要>" --mode wait_master|immediate|interrupt --json '<specJson>'\``,
    '  （复杂规格也支持 `--json-file <path>` 或 `--stdin` 传入。）',
    'Spec JSON 字段：`{"title","summary","goal","scope","decisions":["已确认决策1"],"boundaries":["明确不做的边界"],"acceptance":"验收标准","suggestedNodes":["建议涉及的任务组"],"priority":"normal|urgent"}`。',
    '递交成功后，简明告知用户递交 ID、递交模式以及是“已立即送达主控”还是“正在排队等待主控空闲（第 N 位）”。递交后本会话保持开启，用户随时可继续补充或发起下一个关联需求。',
  ].join('\n');
}

function line(label, value, separator = '：') {
  const text = String(value ?? '').trim();
  return text ? `- ${label}${separator}${text}` : null;
}

function short(value, max = 220) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * 共享文档路径去重：同一份文档（path.resolve 后忽略大小写）在任意提示词中最多出现一次。
 * 空路径直接丢弃，避免输出占位符或重复的「（启动时创建）」。
 */
function dedupeDocRefs(refs) {
  const seen = new Set();
  const result = [];
  for (const ref of Array.isArray(refs) ? refs : []) {
    const file = String(ref?.file ?? '').trim();
    if (!file) continue;
    let key = file.toLowerCase();
    try {
      key = path.resolve(file).toLowerCase();
    } catch {
      key = file.toLowerCase();
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const label = String(ref?.label ?? '').trim() || path.basename(file);
    result.push({ label, file });
  }
  return result;
}

function taskDocPath(node) {
  try {
    return workdoc.ensureSync(node);
  } catch {
    return workdoc.fileFor(node) || '';
  }
}

function globalDocPath() {
  try {
    return workdoc.ensureGlobalSync();
  } catch {
    return workdoc.GLOBAL_FILE;
  }
}

// 上游任务组按 node.id 去重，且只列真实存在的共享文档。
function upstreamNodes(state, node) {
  const seen = new Set();
  const result = [];
  for (const edge of state.edges || []) {
    if (edge.target !== node.id || seen.has(edge.source)) continue;
    seen.add(edge.source);
    const source = (state.nodes || []).find((item) => item.id === edge.source);
    if (source) result.push(source);
  }
  return result;
}

function buildSkillsLines(node, root, en = false) {
  const selectors = Array.isArray(node?.skills) ? node.skills : [];
  if (!selectors.length) return [];
  const mounted = skills.resolveNodeSkills(selectors, { projectRoot: root });
  if (!mounted.length) return [];
  if (en) {
    return [
      '## Mounted Skills for This Task Card (Mandatory — Scope-Isolated)',
      'This task card explicitly loads ONLY the specialized skills below. Before executing, you MUST read each `SKILL.md` file and follow its rules strictly (ignore unrelated unmounted skills):',
      ...mounted.map((item) => {
        const loc = item.skillFile
          ? ` (path: \`${item.skillFile}\`)`
          : ' (SKILL.md not found locally — check name)';
        const desc = item.description ? ` — ${short(item.description, 160)}` : '';
        return `- **${item.name}** [${item.sourceShort || item.source}]${loc}${desc}`;
      }),
    ];
  }
  return [
    '## 本任务卡专属挂载 Skills（强制加载 · 仅聚焦本卡职责）',
    '当前任务卡已精确绑定以下专属 Skill。开始工作前**必须先用文件读取工具完整阅读对应 `SKILL.md`**，严格按其规范执行（未挂载到本卡的其他无关 Skill 无需加载）：',
    ...mounted.map((item) => {
      const loc = item.skillFile
        ? `（路径：\`${item.skillFile}\`）`
        : '（未在本地找到 SKILL.md，请按名称核对）';
      const desc = item.description ? ` — ${short(item.description, 160)}` : '';
      return `- **${item.name}** [${item.sourceShort || item.source}]${loc}${desc}`;
    }),
  ];
}

function buildContext(node, conv) {
  const state = store.get();
  const en = store.getLanguage(state) === 'en';
  const root = state.project.root;
  const card = node.taskCard || {};
  const docs = workdocCommands(node);
  const cwd = node.cwd ? path.resolve(root, node.cwd) : root;
  const upstreams = upstreamNodes(state, node);
  const sep = en ? ': ' : '：';

  // 共享文档只列路径（去重），正文交给 CC 按需 Read，避免每个会话重复携带几千字。
  const docRefs = dedupeDocRefs([
    { label: en ? 'Global workdoc' : '全局工作文档', file: globalDocPath() },
    { label: en ? 'Current task group workdoc' : '当前任务组工作文档', file: taskDocPath(node) },
    ...upstreams.map((source) => {
      const file = workdoc.fileFor(source);
      let exists = false;
      try {
        exists = Boolean(file) && fs.existsSync(file);
      } catch {
        exists = false;
      }
      return {
        label: en ? `Upstream “${source.title}” workdoc` : `上游「${source.title}」工作文档`,
        file: exists ? file : '',
      };
    }),
  ]);

  const taskLines = en
    ? [
        line('Why', card.why, sep),
        line('Discussed', card.discussed, sep),
        line('Steps', card.steps, sep),
        line('Progress', card.progress, sep),
        line('Current blocker', card.blocker, sep),
        line('Next', card.next, sep),
      ].filter(Boolean)
    : [
        line('为什么做', card.why),
        line('讨论过什么', card.discussed),
        line('怎么做', card.steps),
        line('进度记录', card.progress),
        line('当前阻塞', card.blocker),
        line('下一步', card.next),
      ].filter(Boolean);

  const parts = en
    ? [
        `You are a ${cliLabel(conv)} session orchestrated by DevAtlas Agent Atlas, responsible only for the current task group.`,
        '## Project',
        `- Project: ${state.project.name}`,
        `- Working directory: ${cwd}`,
        `- Current chat: ${conv.title}${conv.sessionId ? ` (session: ${conv.sessionId})` : ''}`,
        '## Current Task Group',
        `- Title: ${node.title}${node.subtitle ? ` (${node.subtitle})` : ''}`,
        `- Progress: ${card.percent || 0}%`,
        ...taskLines,
        ...buildSkillsLines(node, root, true),
        ...(upstreams.length
          ? [
              '## Upstream Task Groups (Reference Only — Do Not Modify Outside Scope)',
              ...upstreams.map((source) => {
                const sourceCard = source.taskCard || {};
                const tail = sourceCard.next ? ` · Next: ${short(sourceCard.next, 100)}` : '';
                return `- “${source.title}” · ${sourceCard.percent || 0}%${tail}`;
              }),
            ]
          : []),
        '## Shared Workdocs (Read on demand; do not ask for their full text in the prompt)',
        ...docRefs.map((ref) => `- ${ref.label}: ${ref.file}`),
        '## Writing to Workdocs (must use the command, never Edit/Write directly)',
        `- This group: \`${docs.task} append "what changed / how verified"\`; also supports todo, done, and rule subcommands`,
        `- Global: \`${docs.global} append "cross-group changes / decisions"\``,
        '## Collaboration Rules',
        '- Keep all reads and writes inside the project root; do not modify the .devatlas data directory.',
        '- Read the relevant shared workdocs and existing code first; only touch files within this task group; when done, state the changes, how you verified them, and any remaining risks.',
      ]
    : [
        `你是由 DevAtlas 开发图谱调度的 ${cliLabel(conv)} 会话，只负责当前任务组。`,
        '## 项目',
        `- 项目：${state.project.name}`,
        `- 工作目录：${cwd}`,
        `- 当前对话：${conv.title}${conv.sessionId ? `（session: ${conv.sessionId}）` : ''}`,
        '## 当前任务组',
        `- 标题：${node.title}${node.subtitle ? `（${node.subtitle}）` : ''}`,
        `- 进度：${card.percent || 0}%`,
        ...taskLines,
        ...buildSkillsLines(node, root, false),
        ...(upstreams.length
          ? [
              '## 上游任务组（连线参考，勿越权修改）',
              ...upstreams.map((source) => {
                const sourceCard = source.taskCard || {};
                const tail = sourceCard.next ? ` · 下一步：${short(sourceCard.next, 100)}` : '';
                return `- 「${source.title}」· 进度 ${sourceCard.percent || 0}%${tail}`;
              }),
            ]
          : []),
        '## 共享文档（按需 Read，勿在提示词中重复索取正文）',
        ...docRefs.map((ref) => `- ${ref.label}：${ref.file}`),
        '## 工作文档写入（必须用命令，勿直接 Edit/Write）',
        `- 本组：\`${docs.task} append "改了什么/怎么验证"\`；另有 todo、done、rule 子命令`,
        `- 全局：\`${docs.global} append "跨组改动/决策"\``,
        '## 协作约定',
        '- 所有读写限制在项目根目录内，不要修改 .devatlas 数据目录。',
        '- 先读相关共享文档与现有代码，只改当前任务组范围内的文件；完成后说明改动、验证方式与剩余风险。',
      ];
  const text = parts.filter((item) => item !== null).join('\n');
  const truncated = en ? '\n… (context truncated)' : '\n…（上下文已截断）';
  return text.length > MAX_CONTEXT ? `${text.slice(0, MAX_CONTEXT)}${truncated}` : text;
}

// 多对话画布中的子会话（连线/派生新建）只注入极简系统提示词，
// 避免把全局工作文档、任务卡、协作规则等冗余上下文全部塞进 --append-system-prompt。
function buildMinimalContext(node, conv) {
  const state = store.get();
  const en = store.getLanguage(state) === 'en';
  const cwd = node.cwd ? path.resolve(state.project.root, node.cwd) : state.project.root;
  const skillLines = buildSkillsLines(node, state.project.root, en);
  if (en) {
    return [
      `You are a ${cliLabel(conv)} child session in the DevAtlas multi-conv canvas.`,
      `- Project: ${state.project.name} (${cwd})`,
      `- Chat: ${conv.title}${conv.sessionId ? ` (session: ${conv.sessionId})` : ''}`,
      '- Focus on the link handoff or the task directly assigned by the user; keep all changes inside the project root.',
      ...skillLines,
    ].join('\n');
  }
  return [
    `你是 DevAtlas 多对话画布中的 ${cliLabel(conv)} 子会话。`,
    `- 项目：${state.project.name}（${cwd}）`,
    `- 对话：${conv.title}${conv.sessionId ? `（session: ${conv.sessionId}）` : ''}`,
    '- 聚焦处理连线交接或用户直接指派的问题，所有改动限制在项目根目录内。',
    ...skillLines,
  ].join('\n');
}

function writeSnapshot(convId, text) {
  try {
    fs.mkdirSync(store.CONTEXT_DIR, { recursive: true });
    const file = path.join(store.CONTEXT_DIR, `${convId}.md`);
    fs.writeFileSync(file, text, 'utf8');
    return file;
  } catch (error) {
    console.error('[context] snapshot failed:', error.message);
    return null;
  }
}

// 中途补充：同一上游会话已同步过时，提示只关注 sinceAt 之后的增量。
function midSessionNote(sinceAt, en = false) {
  const ts = String(sinceAt || '').trim();
  if (!ts) return '';
  return en
    ? ` (Focus only on progress after ${ts}; there is no need to repeat what has already been synced.)`
    : `（仅关注 ${ts} 之后的新增进展，无需重复此前已同步内容）`;
}

// 多对话复杂窗口：极简上下文提取提示词；midSession=true 时为中途增量补充。
function buildExtractPrompt({
  sourceNode,
  sourceConv,
  transcriptFile,
  customPrompt = '',
  token,
  direction = 'forward',
  midSession = false,
  sinceAt = '',
}) {
  const conv = sourceConv || {};
  const en = store.getLanguage(store.get()) === 'en';
  const sessionId = conv.sessionId || '';
  const file = transcriptFile || (en ? 'not generated yet' : '尚未生成');
  let head;
  if (midSession) {
    head = en
      ? `[${token}] (Mid-session context supplement) Read only the newly related session transcript file ${file} (session id: ${sessionId}). Extract the incremental points relevant to the current task in 3-5 sentences, then wait for my question. Do not repeat what this chat has already discussed; do not scan the codebase or modify files.${midSessionNote(sinceAt, en)}`
      : `[${token}] （中途补充上下文）请仅读取新增关联会话记录文件 ${file}（session id: ${sessionId}），用 3-5 句话提炼与当前任务相关的增量要点后等待我的问题；不要重复当前对话已讨论的内容，不要扫描代码库或修改文件。${midSessionNote(sinceAt)}`;
  } else if (en) {
    head =
      direction === 'return'
        ? `[${token}] Read only the child-chat transcript file ${file} (session id: ${sessionId}). Briefly summarize its conclusions and changes in 3-5 sentences, then wait for my question. Do not scan the codebase or modify files.`
        : `[${token}] Read only the session transcript file ${file} (session id: ${sessionId}). Briefly summarize the core context in 3-5 sentences, then wait for my question. Do not scan the codebase or modify files.`;
  } else {
    head =
      direction === 'return'
        ? `[${token}] 请仅读取子对话记录文件 ${file}（session id: ${sessionId}），用 3-5 句话简要总结其结论与改动后等待我的问题；不要扫描代码库或修改文件。`
        : `[${token}] 请仅读取会话记录文件 ${file}（session id: ${sessionId}），用 3-5 句话简要总结核心上下文后等待我的问题；不要扫描代码库或修改文件。`;
  }
  const parts = [head];
  if (typeof customPrompt === 'string' && customPrompt.trim()) {
    parts.push(en ? `Additional requirement: ${customPrompt.trim()}` : `补充要求：${customPrompt.trim()}`);
  }
  return parts.join('\n');
}

// 把一条连线条目整理成批量提取所需的紧凑结构（token / 补充要求均可合并多条）。
function normalizeBatchItem(item, options = {}) {
  if (!item) return null;
  const conv = item.sourceConv || {};
  const sessionId = String(conv.sessionId || '').trim();
  const transcriptFile = String(item.transcriptFile || '').trim();
  const token = String(item.token || '').trim();
  const customPrompt = typeof item.customPrompt === 'string' ? item.customPrompt.trim() : '';
  const midSession =
    item.midSession === undefined ? Boolean(options.midSession) : Boolean(item.midSession);
  const sinceAt = String(item.sinceAt ?? options.sinceAt ?? '').trim();
  return {
    sourceConv: conv,
    sessionId,
    transcriptFile,
    tokens: token ? [token] : [],
    prompts: customPrompt ? [customPrompt] : [],
    direction: item.direction === 'return' ? 'return' : 'forward',
    midSession,
    sinceAt,
  };
}

// 同一上游会话只保留一条引用：优先 sessionId，其次记录文件路径。
function batchItemKey(item) {
  if (item.sessionId) return `s:${item.sessionId.toLowerCase()}`;
  if (item.transcriptFile) {
    try {
      return `f:${path.resolve(item.transcriptFile).toLowerCase()}`;
    } catch {
      return `f:${item.transcriptFile.toLowerCase()}`;
    }
  }
  return '';
}

/**
 * 多条连线合并投递：共享指令头只输出一次，同一上游会话/记录文件只引用一次，
 * 相同补充要求也只保留一次；每条连线的 token 全部保留，保证 verifyConvTokens 命中。
 */
function buildBatchExtractPrompt(items, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const list = (Array.isArray(items) ? items : [])
    .map((item) => normalizeBatchItem(item, opts))
    .filter(Boolean);
  if (!list.length) return '';
  if (list.length === 1) {
    const [item] = list;
    return buildExtractPrompt({
      sourceConv: item.sourceConv,
      transcriptFile: item.transcriptFile,
      customPrompt: item.prompts[0] || '',
      token: item.tokens[0] || '',
      direction: item.direction,
      midSession: item.midSession,
      sinceAt: item.sinceAt,
    });
  }

  const seen = new Map();
  const unique = [];
  for (const item of list) {
    const key = batchItemKey(item);
    if (!key) {
      unique.push(item);
      continue;
    }
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, item);
      unique.push(item);
      continue;
    }
    // 同一会话的重复连线合并到同一条引用，但 token 全部保留。
    for (const token of item.tokens) {
      if (!prev.tokens.includes(token)) prev.tokens.push(token);
    }
    for (const prompt of item.prompts) {
      if (!prev.prompts.includes(prompt)) prev.prompts.push(prompt);
    }
    if (!prev.sinceAt && item.sinceAt) prev.sinceAt = item.sinceAt;
    if (item.midSession) prev.midSession = true;
  }

  const prompts = [];
  for (const item of unique) {
    for (const prompt of item.prompts) {
      if (!prompts.includes(prompt)) prompts.push(prompt);
    }
  }

  const midSession = unique.some((item) => item.midSession);
  const en = store.getLanguage(store.get()) === 'en';
  const header = en
    ? midSession
      ? '(Mid-session context supplement) Read the transcript files below one by one and extract only incremental context: for each file, use 3-5 sentences to capture new points relevant to the current task. Do not repeat what this chat has already discussed; do not scan the codebase or modify files. Wait for my question after the summary.'
      : 'Read the transcript files below one by one and extract context only: for each file, summarize conclusions and changes in 3-5 sentences. Do not scan the codebase or modify files. Wait for my question after the summary.'
    : midSession
      ? '（中途补充上下文）请按下列记录文件逐个只读提取增量上下文：每个文件仅用 3-5 句话提炼与当前任务相关的新增要点，不要重复当前对话已讨论的内容，不要扫描代码库或修改文件，提炼后等待我的问题。'
      : '请按下列记录文件逐个只读提取上下文：每个文件仅用 3-5 句话总结结论与改动，不要扫描代码库或修改文件，总结后等待我的问题。';
  const parts = [
    header,
    ...unique.map((item) => {
      const tokens = item.tokens.map((token) => `[${token}]`).join(' ');
      if (en) {
        const kind = item.direction === 'return' ? 'child return' : 'upstream chat';
        const sessionId = item.sessionId || '(no session id)';
        const file = item.transcriptFile || 'not generated yet';
        const note = item.midSession ? midSessionNote(item.sinceAt, true) : '';
        return `- ${tokens} ${kind} session ${sessionId} (transcript: ${file})${note}`;
      }
      const kind = item.direction === 'return' ? '子对话回传' : '上游对话';
      const sessionId = item.sessionId || '（无 session id）';
      const file = item.transcriptFile || '尚未生成';
      const note = item.midSession ? midSessionNote(item.sinceAt) : '';
      return `- ${tokens} ${kind} session ${sessionId}（记录文件：${file}）${note}`;
    }),
  ];
  if (prompts.length) {
    parts.push(en ? `Additional requirements: ${prompts.join('; ')}` : `补充要求：${prompts.join('；')}`);
  }
  return parts.join('\n');
}

// 判断记录文件是否真实存在且已有内容（空文件不能用于上下文提取）。
function hasTranscript(file) {
  if (!file) return false;
  try {
    return fs.statSync(file).size > 20;
  } catch {
    return false;
  }
}

module.exports = {
  buildContext,
  buildMinimalContext,
  buildMasterContext,
  buildIntakeContext,
  writeSnapshot,
  buildExtractPrompt,
  buildBatchExtractPrompt,
  dedupeDocRefs,
  hasTranscript,
};
