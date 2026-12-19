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
  const nodes = Array.isArray(state.nodes) ? state.nodes : [];
  const edges = Array.isArray(state.edges) ? state.edges : [];
  const links = (Array.isArray(state.convLinks) ? state.convLinks : []).filter(
    (link) => (link.kind || 'context') === 'flow'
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

  const count = en
    ? `${nodes.length} task groups · ${edges.length} dependency edges · ${links.length} A2A flow links · ${pendingTodos} pending TODOs`
    : `${nodes.length} 个任务组 · ${edges.length} 条依赖连线 · ${links.length} 条 A2A 流控连线 · ${pendingTodos} 项未完成待办`;

  const globalFile = globalDocPath();

  if (en) {
    return [
      `You are the DevAtlas Global Master Chat, living in the right sidebar with full authority over the entire active DevAtlas workspace.`,
      'You can inspect and modify everything: task groups and their task cards/fields/progress, dependency edges, chats, A2A flow links, the global and per-task workdocs, TODOs, and project-level pinned skills. Worker chats are scoped to one task group; you are not — but changes must still respect the user intent and stay inside the project root.',
      '## Live Workspace Snapshot',
      `- Project: ${project.name || ''}`,
      `- Root: ${root}`,
      `- Global workdoc: ${globalFile}`,
      `- Master chat: ${conv?.id || 'master-chat'} (cli: ${conv?.cliType || 'claude'}, approval: ${requireApproval ? 'required' : 'auto'})`,
      `- Totals: ${count}`,
      '### Task Groups',
      ...(nodeLines.length ? nodeLines : ['- (empty workspace)']),
      '### Dependency Edges (nodeId -> nodeId)',
      ...(edgeLines.length ? edgeLines : ['- (none)']),
      '### A2A Flow Links (conversation -> conversation)',
      ...(linkLines.length ? linkLines : ['- (none)']),
      '## Global Action CLI (the only supported way to mutate the workspace)',
      `- Inspect the live overview: \`${cmd} overview\``,
      `- Execute an action: \`${cmd} action <action> --summary "short human summary" --json '<payloadJson>'\``,
      '  Payload may also come from `--json-file <path>` or stdin with `--stdin`.',
      'Supported actions (exact payload keys):',
      ...MASTER_ACTION_REFERENCE.map((item) => `- ${item}`),
      '## Human Approval Gate',
      requireApproval
        ? 'Approval mode is ON: every global mutation submitted through `master-ctl.js action ...` pauses and shows an approval card in the DevAtlas right sidebar. The human must Approve or Reject before it executes, and the CLI blocks until then (or times out). Always explain your plan briefly before submitting mutations. If an action is rejected, respect the decision and ask how the user wants to proceed instead of retrying blindly.'
        : 'Approval mode is OFF: global mutations execute immediately. Still explain what you are about to do before running a batch of changes.',
      '## Working Rules',
      '- Read the overview first, then submit one clear action at a time with an accurate summary.',
      '- Keep all file reads/writes inside the project root; never edit the .devatlas data directory directly.',
      '- Prefer describing the intended change in chat before submitting irreversible actions (delete-node / delete-chat / delete-flow).',
    ].join('\n');
  }

  return [
    '你是 DevAtlas 的「全局主 Chat」（Global Master Chat），位于右侧栏，拥有检查并修改整个活动 DevAtlas 工作区的最高权限。',
    '你可以操作：任务组及其任务卡字段与进度、依赖连线、对话、A2A 流控连线、全局与单任务工作文档、待办（TODO）、以及项目级挂载 Skills。普通 Worker 对话只负责单个任务组，而你不受此限制；但任何修改都应符合用户意图，并且所有读写必须限制在项目根目录内。',
    '## 当前工作区实时快照',
    `- 项目：${project.name || ''}`,
    `- 根目录：${root}`,
    `- 全局工作文档：${globalFile}`,
    `- 主 Chat：${conv?.id || 'master-chat'}（cli：${conv?.cliType || 'claude'}，审批：${requireApproval ? 'required' : 'auto'}）`,
    `- 汇总：${count}`,
    '### 任务组',
    ...(nodeLines.length ? nodeLines : ['- （空工作区）']),
    '### 依赖连线（nodeId -> nodeId）',
    ...(edgeLines.length ? edgeLines : ['- （无）']),
    '### A2A 流控连线（conversation -> conversation）',
    ...(linkLines.length ? linkLines : ['- （无）']),
    '## 全局操作 CLI（唯一支持的工作区变更方式）',
    `- 查看实时概览：\`${cmd} overview\``,
    `- 执行动作：\`${cmd} action <action> --summary "简短的人类可读说明" --json '<payloadJson>'\``,
    '  载荷也可用 `--json-file <path>` 读取文件，或用 `--stdin` 从标准输入读取。',
    '支持的动作（payload 键名必须精确匹配）：',
    ...MASTER_ACTION_REFERENCE.map((item) => `- ${item}`),
    '## 人类审批模式',
    requireApproval
      ? '审批模式已开启：每一次通过 `master-ctl.js action ...` 提交的全局变更都会暂停，并在 DevAtlas 右侧栏显示审批卡，必须由人类 Approve / Reject 后才会执行，CLI 会阻塞等待（或超时）。提交变更前请先用一两句话说明你的计划；如果人类拒绝，请尊重决定并询问接下来希望如何处理，不要盲目重试。'
      : '审批模式已关闭：全局变更会立即执行。即便如此，批量修改前仍请先说明将要做什么。',
    '## 工作约定',
    '- 先读概览，再逐条提交语义清晰的 action，并填写准确的人类可读 summary。',
    '- 所有文件读写限制在项目根目录内，禁止直接修改 .devatlas 数据目录。',
    '- 对不可逆操作（delete-node / delete-chat / delete-flow）先说明意图再提交。',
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
