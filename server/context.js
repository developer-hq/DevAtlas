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

const MASTER_ACTION_REFERENCE = [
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
  const nodes = Array.isArray(state.nodes) ? state.nodes : [];
  const edges = Array.isArray(state.edges) ? state.edges : [];
  const links = (Array.isArray(state.convLinks) ? state.convLinks : []).filter(
    (link) => (link.kind || 'context') === 'flow'
  );
  const dispatches = Array.isArray(state.dispatches) ? state.dispatches : [];
  const activeDispatches = dispatches.filter((item) =>
    item && ['waiting_deps', 'queued', 'starting', 'running', 'awaiting_human'].includes(item.status)
  );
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
      `- Master chat: ${conv?.id || 'master-chat'} (cli: ${conv?.cliType || 'claude'}, approval: ${requireApproval ? 'required' : 'auto'}, autoDispatch: ${autoDispatch ? 'on' : 'off'}, autoReport: ${autoReport ? 'on' : 'off'})`,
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
      `- List worker dispatches: \`${cmd} dispatches --status active|completed|failed|all\``,
      `- Read full spilled result (Chain of Recall): \`${cmd} dispatch-detail <dispatchId>\``,
      `- Read a worker's latest output: \`${cmd} worker-output <convId>\``,
      `- Execute an action: \`${cmd} action <action> --summary "short human summary" --json '<payloadJson>'\``,
      '  Payload may also come from `--json-file <path>` or stdin with `--stdin`.',
      'Supported actions (exact payload keys):',
      ...MASTER_ACTION_REFERENCE.map((item) => `- ${item}`),
      '## SuperAgent Auto-Dispatch Rules (Router -> Worker)',
      '- When the user asks to implement features, fix bugs, investigate modules, or run parallel work across task groups, decompose the work and automatically dispatch it to the matching task groups using `dispatch-task` or `dispatch-batch`.',
      '- Use `dispatch-batch` for parallel tasks or multi-step DAG pipelines (`key` + `dependsOn`): independent tasks launch immediately in parallel on separate Workers, and dependent tasks auto-start with upstream summaries as soon as their dependencies finish.',
      '- Omit `convId` and pass `nodeId` (or `nodeTitle`) to automatically pick an idle AI Worker in that task group — or automatically spawn a new disposable Worker if all are busy or `freshWorker: true` is set.',
      '- After dispatching, report the dispatch plan briefly and STOP waiting — do NOT busy-poll in a loop. When `autoReport` is ON, DevAtlas automatically delivers a compact `[DevAtlas-Dispatch-Report]` back into your terminal when workers finish, fail, time out, or need clarification.',
      '- Context stays clean via Inline + Spill: reports carry concise inline summaries plus `detail_file`. Call `dispatch-detail <id>` only when you need the full worker output.',
      '- Use `steer-worker` (Thread Pass-through) to send follow-up instructions or answer a worker that paused in `awaiting_human`.',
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
    `- 主 Chat：${conv?.id || 'master-chat'}（cli：${conv?.cliType || 'claude'}，结构审批：${requireApproval ? 'required' : 'auto'}，自动派发：${autoDispatch ? 'on' : 'off'}，自动回传：${autoReport ? 'on' : 'off'}）`,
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
    `- 查看分控派发状态：\`${cmd} dispatches --status active|completed|failed|all\``,
    `- 按需回溯完整分控产出（Spill Chain of Recall）：\`${cmd} dispatch-detail <dispatchId>\``,
    `- 查看指定分控最新回复：\`${cmd} worker-output <convId>\``,
    `- 执行动作：\`${cmd} action <action> --summary "简短的人类可读说明" --json '<payloadJson>'\``,
    '  载荷也可用 `--json-file <path>` 读取文件，或用 `--stdin` 从标准输入读取。',
    '支持的动作（payload 键名必须精确匹配）：',
    ...MASTER_ACTION_REFERENCE.map((item) => `- ${item}`),
    '## SuperAgent 自动派发规范（主控 -> 分控）',
    '- 当用户提出需要编写代码、排查问题、调研或跨任务组协作的需求时，不要自己埋头陷入所有细节，也不要让用户手动去各窗口发消息——请拆解为清晰子任务，直接用 `dispatch-task` 或 `dispatch-batch` 自动派发给对应任务组的分控 Worker。',
    '- 多个可并行子任务或有先后依赖的流水线，优先用一次 `dispatch-batch`（通过 `key` 与 `dependsOn` 声明 DAG）：无依赖任务立即跨分控并行拉起，下游任务会在前置依赖全部完成后自动携带上游摘要启动。',
    '- 派发时只传 `nodeId`（或 `nodeTitle`）且省略 `convId`，系统会自动挑选该任务组空闲的 AI 分控；若全忙、无对话或指定 `freshWorker: true`，会自动派生一个干净隔离的新一次性分控并自动启动其终端。',
    '- 派发完成后向用户简明汇报已派发的任务清单即可结束本轮，**切勿循环 sleep 轮询**。开启 `autoReport` 时，分控一旦完成、失败、超时或需要人工确认，DevAtlas 会自动把精简 `[DevAtlas-Dispatch-Report]` 推回你的终端唤醒你继续决策。',
    '- 遵循内联摘要 + 落盘回溯原则：自动回传仅包含精简摘要和 `detail_file` 路径，需要查看某分控完整代码/报告时再调用 `dispatch-detail <id>`，保持你的上下文轻盈。',
    '- 当分控进入 `awaiting_human` 提问或需要补充要求时，使用 `steer-worker`（线程直通）直接把指示发给该分控，无需新建会话。',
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
  writeSnapshot,
  buildExtractPrompt,
  buildBatchExtractPrompt,
  dedupeDocRefs,
  hasTranscript,
};
