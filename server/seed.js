const fs = require('fs');
const path = require('path');

const TASK = (why, discussed, steps, progress, blocker, next, percent) => ({
  why,
  discussed,
  steps,
  progress,
  blocker,
  next,
  percent,
});

function wantsEnglish(options = {}) {
  const value = options.lang || process.env.DEVATLAS_LANG || '';
  return String(value).trim().toLowerCase().startsWith('en');
}

function projectIntro(root, en = false) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (pkg.description) return String(pkg.description).slice(0, 320);
  } catch {}
  try {
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    const lines = readme
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && !line.startsWith('![') && !line.startsWith('```'));
    if (lines.length) return lines.slice(0, 3).join(' ').slice(0, 320);
  } catch {}
  return en
    ? 'Split the project goal into parallel task groups so each can move forward in its own context.'
    : '把项目目标拆成可并行的任务组，让每个组在自己的上下文里独立推进。';
}

function genericSeed(root, en = false) {
  const name = path.basename(root);
  const intro = projectIntro(root, en);
  const card = (why, steps, next, percent) => TASK(why, '', steps, '', '', next, percent);
  const nodes = en
    ? [
        {
          id: 'main',
          title: 'Project Mainline',
          subtitle: 'ROADMAP',
          color: '#e8b45f',
          x: 0,
          y: 0,
          cwd: '',
          taskCard: card(
            intro,
            '1. Read README / AGENTS.md / directory layout\n2. Break out the first executable task groups\n3. Assign chats to each group and launch an AI CLI',
            'Right-click to add a task group, or use “AI Generate” in the top bar; record blockers in the task card.',
            10
          ),
          createdAt: new Date().toISOString(),
          conversations: [],
        },
        {
          id: 'build',
          title: 'Implementation',
          subtitle: 'IMPLEMENTATION',
          color: '#6fcf97',
          x: 340,
          y: 20,
          cwd: '',
          taskCard: card(
            'Implement, wire up, and self-test the features split from the mainline.',
            '',
            'Start with the smallest end-to-end loop, get it running, then refine.',
            0
          ),
          createdAt: new Date().toISOString(),
          conversations: [],
        },
        {
          id: 'bugs',
          title: 'Bug Fixing',
          subtitle: 'BUG FIXING',
          color: '#e07a8b',
          x: 340,
          y: 330,
          cwd: '',
          taskCard: card(
            'Collect issues found while running the product and fix them by impact.',
            '',
            'Reproduce → locate → fix → regression test.',
            0
          ),
          createdAt: new Date().toISOString(),
          conversations: [],
        },
        {
          id: 'release',
          title: 'Release',
          subtitle: 'RELEASE',
          color: '#6aa9f0',
          x: 680,
          y: 20,
          cwd: '',
          taskCard: card(
            'Verify, document, and ship the completed changes.',
            '',
            'Write the acceptance steps and the rollback plan.',
            0
          ),
          createdAt: new Date().toISOString(),
          conversations: [],
        },
      ]
    : [
        {
          id: 'main',
          title: '项目主线',
          subtitle: 'ROADMAP',
          color: '#e8b45f',
          x: 0,
          y: 0,
          cwd: '',
          taskCard: card(
            intro,
            '1. 读 README / AGENTS.md / 目录结构\n2. 拆出第一批可执行任务组\n3. 给每组分配对话并启动 Claude Code',
            '右键新增任务组，或点顶栏「AI 生成」；把阻塞写进任务卡。',
            10
          ),
          createdAt: new Date().toISOString(),
          conversations: [],
        },
        {
          id: 'build',
          title: '开发实现',
          subtitle: 'IMPLEMENTATION',
          color: '#6fcf97',
          x: 340,
          y: 20,
          cwd: '',
          taskCard: card('把主线拆下来的功能实现、跑通并自测。', '', '从一个最小闭环开始，先跑通再补细节。', 0),
          createdAt: new Date().toISOString(),
          conversations: [],
        },
        {
          id: 'bugs',
          title: 'Bug 修复',
          subtitle: 'BUG FIXING',
          color: '#e07a8b',
          x: 340,
          y: 330,
          cwd: '',
          taskCard: card('收拢运行中发现的问题，按影响面排序处理。', '', '复现 → 定位 → 修复 → 回归。', 0),
          createdAt: new Date().toISOString(),
          conversations: [],
        },
        {
          id: 'release',
          title: '验收发布',
          subtitle: 'RELEASE',
          color: '#6aa9f0',
          x: 680,
          y: 20,
          cwd: '',
          taskCard: card('把做完的改动验证、记录并交付。', '', '写清验收步骤和回滚方式。', 0),
          createdAt: new Date().toISOString(),
          conversations: [],
        },
      ];

  return {
    version: 1,
    project: {
      name,
      root,
      createdAt: new Date().toISOString(),
    },
    settings: {
      language: en ? 'en' : '',
      defaultCli: 'claude',
      claudeCli: '',
      model: '',
      agyCli: '',
      agyModel: '',
      codexCli: '',
      codexModel: '',
      permissionMode: 'default',
      skipPermissions: false,
      autoTrust: true,
    },
    viewport: null,
    nodes,
    edges: [
      { id: 'e-main-build', source: 'main', target: 'build' },
      { id: 'e-build-release', source: 'build', target: 'release' },
      { id: 'e-bugs-release', source: 'bugs', target: 'release' },
    ],
  };
}

// Authentic English starter board (used when lang = en).
function englishDemoSeed(root) {
  const nodes = [
    {
      id: 'planning',
      title: 'Product Planning',
      subtitle: 'PRODUCT STRATEGY',
      color: '#e8b45f',
      x: 0,
      y: 0,
      cwd: '',
      taskCard: TASK(
        'Turn scattered user requests into an executable release roadmap so low-frequency asks do not dilute engineering capacity.',
        'V1.2 scope is aligned: fix session recovery first, then add terminal pinning and task cards.',
        '1. Consolidate the feedback pool\n2. Evaluate value and cost\n3. Rank priorities\n4. Break the work into engineering tasks',
        'V1.2 scope is locked; waiting on engineering scheduling.',
        'The data team’s weekly retention report is not out yet, so the growth conclusion is pending.',
        'Confirm the schedule by Thursday and split “session recovery” into the Bug Fixing group.',
        62
      ),
      createdAt: new Date(Date.now() - 6 * 86400000).toISOString(),
      conversations: [],
    },
    {
      id: 'engineering',
      title: 'Product Engineering',
      subtitle: 'PRODUCT ENGINEERING',
      color: '#6fcf97',
      x: 340,
      y: 20,
      cwd: '',
      taskCard: TASK(
        'Make the agent atlas a genuinely usable control surface: canvas, task groups, background terminals, and pinned sessions.',
        'Technical direction is set: React Flow renders the infinite canvas; node-pty + xterm.js power real Claude Code sessions.',
        '1. Scaffold the frontend and backend\n2. Wire up PTY and session recovery\n3. Build task groups and task cards\n4. Polish the pinned-terminal experience',
        'Canvas, nodes, task cards, and terminal sessions are working; now polishing interactions and visuals.',
        'None.',
        'Run one real Claude Code regression pass to confirm concurrent sessions are stable.',
        78
      ),
      createdAt: new Date(Date.now() - 5 * 86400000).toISOString(),
      conversations: [],
    },
    {
      id: 'bugs',
      title: 'Bug Fixing',
      subtitle: 'BUG FIXING',
      color: '#e07a8b',
      x: 340,
      y: 330,
      cwd: '',
      taskCard: TASK(
        'Fix high-priority defects that block development and keep the main flow usable.',
        'Session-recovery failures cluster into two causes: “session not found after restart” and “terminal size collapses to zero”.',
        '1. Reproduce and record\n2. Find the root cause\n3. Fix and regression test\n4. Write the result back to the task card',
        'Root cause located in the session-file detection logic; fix in progress.',
        'Need one real multi-turn conversation to verify --resume.',
        'After regression testing, sync the result to the User Feedback group.',
        40
      ),
      createdAt: new Date(Date.now() - 3 * 86400000).toISOString(),
      conversations: [],
    },
    {
      id: 'feedback',
      title: 'User Feedback',
      subtitle: 'USER FEEDBACK',
      color: '#6aa9f0',
      x: 680,
      y: 0,
      cwd: '',
      taskCard: TASK(
        'Turn user feedback into traceable tasks and make sure every report gets a reply.',
        '12 reports this week: 3 real bugs, 6 feature requests, and 3 how-to questions.',
        '1. Collect and archive\n2. De-duplicate and classify\n3. Route real bugs to the Bug group\n4. Reply to users',
        'Initial triage complete; waiting for the Bug group to confirm fixes.',
        '2 reports are missing reproduction steps.',
        'Draft the email after fixes land and reply to every registered user.',
        55
      ),
      createdAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      conversations: [],
    },
    {
      id: 'data',
      title: 'Data & Metrics',
      subtitle: 'DATA & METRICS',
      color: '#b79bf0',
      x: 0,
      y: 360,
      cwd: '',
      taskCard: TASK(
        'Use data to decide whether the bottleneck is product capability or distribution, then direct the next phase of resources.',
        '30-day retention is stable but new-user growth has stalled; we need to separate channel issues from product issues.',
        '1. Pull weekly data\n2. Compare channels\n3. Form a conclusion\n4. Sync with the Planning group',
        'This week’s data is pulled; channel comparison is in progress.',
        'Missing attribution parameters for the Reddit channel.',
        'Add attribution, produce a one-page conclusion, and sync it on Friday.',
        30
      ),
      createdAt: new Date(Date.now() - 1 * 86400000).toISOString(),
      conversations: [],
    },
  ];

  return {
    version: 1,
    project: {
      name: path.basename(root),
      root,
      createdAt: new Date().toISOString(),
    },
    settings: {
      language: 'en',
      defaultCli: 'claude',
      claudeCli: '',
      model: '',
      agyCli: '',
      agyModel: '',
      codexCli: '',
      codexModel: '',
      permissionMode: 'default',
      skipPermissions: false,
      autoTrust: true,
    },
    viewport: null,
    nodes,
    edges: [
      { id: 'e-plan-eng', source: 'planning', target: 'engineering' },
      { id: 'e-feedback-bugs', source: 'feedback', target: 'bugs' },
      { id: 'e-data-plan', source: 'data', target: 'planning' },
    ],
  };
}

module.exports = function seed(root, options = {}) {
  const en = wantsEnglish(options);
  if (options.demo === false) return genericSeed(root, en);
  if (en) return englishDemoSeed(root);

  const nodes = [
    {
      id: 'planning',
      title: '产品规划',
      subtitle: 'PRODUCT STRATEGY',
      color: '#e8b45f',
      x: 0,
      y: 0,
      cwd: '',
      taskCard: TASK(
        '把散落的用户诉求收敛成可执行的版本路线图，避免开发资源被低频需求稀释。',
        'V1.2 的范围已经对齐：优先修复会话恢复问题，其次补齐终端置顶与任务卡。',
        '1. 汇总反馈池\n2. 评估价值与成本\n3. 排出优先级\n4. 拆成开发任务',
        'V1.2 范围已锁定，等待开发排期确认。',
        '数据组本周留存数据未出，增长结论待补。',
        '周四前确认排期，并把「会话恢复」拆到 Bug 修复组。',
        62
      ),
      createdAt: new Date(Date.now() - 6 * 86400000).toISOString(),
      conversations: [],
    },
    {
      id: 'engineering',
      title: '产品开发',
      subtitle: 'PRODUCT ENGINEERING',
      color: '#6fcf97',
      x: 340,
      y: 20,
      cwd: '',
      taskCard: TASK(
        '把开发图谱做成真正可用的控制面：画布、任务组、后台终端和置顶会话。',
        '已确定技术路线：React Flow 负责无限画布，node-pty + xterm.js 承载真实 Claude Code 会话。',
        '1. 搭建前后端骨架\n2. 接通 PTY 与会话恢复\n3. 完成任务组与任务卡\n4. 打磨终端置顶体验',
        '画布、节点、任务卡、终端会话已打通，正在做交互细节与视觉打磨。',
        '无。',
        '补一轮真实 Claude Code 回归，确认多会话并发稳定。',
        78
      ),
      createdAt: new Date(Date.now() - 5 * 86400000).toISOString(),
      conversations: [],
    },
    {
      id: 'bugs',
      title: 'Bug 修复',
      subtitle: 'BUG FIXING',
      color: '#e07a8b',
      x: 340,
      y: 330,
      cwd: '',
      taskCard: TASK(
        '修复会阻塞开发进度的高优先级缺陷，保持主流程可用。',
        '会话恢复失败集中在「重启后找不到 session」与「终端尺寸归零」两类。',
        '1. 复现并记录\n2. 定位根因\n3. 修复并回归\n4. 写回任务卡',
        '已定位到 session 文件判断逻辑，修复中。',
        '需要一次真实的多轮对话来验证 --resume。',
        '完成回归后同步给用户反馈组。',
        40
      ),
      createdAt: new Date(Date.now() - 3 * 86400000).toISOString(),
      conversations: [],
    },
    {
      id: 'feedback',
      title: '用户反馈',
      subtitle: 'USER FEEDBACK',
      color: '#6aa9f0',
      x: 680,
      y: 0,
      cwd: '',
      taskCard: TASK(
        '把用户反馈变成可追踪的任务，并保证每个问题都有回音。',
        '本周收到 12 条反馈：3 条真实 Bug，6 条功能诉求，3 条使用咨询。',
        '1. 收集并归档\n2. 去重与分类\n3. 真实 Bug 转 Bug 组\n4. 回复用户',
        '已完成初步分类，等待 Bug 组确认修复结果。',
        '有 2 条反馈缺少复现步骤。',
        '修复完成后起草邮件，逐条回复已登记用户。',
        55
      ),
      createdAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      conversations: [],
    },
    {
      id: 'data',
      title: '数据看板',
      subtitle: 'DATA & METRICS',
      color: '#b79bf0',
      x: 0,
      y: 360,
      cwd: '',
      taskCard: TASK(
        '用数据判断当前瓶颈在产品能力还是推广，决定下一阶段资源投向。',
        '近 30 天留存稳定，但新增增长停滞；需要区分渠道问题与产品问题。',
        '1. 拉取周数据\n2. 对比渠道\n3. 形成结论\n4. 同步规划组',
        '本周数据已拉取，渠道对比进行中。',
        '缺少 Reddit 渠道的归因参数。',
        '补齐归因后输出一页结论，周五同步。',
        30
      ),
      createdAt: new Date(Date.now() - 1 * 86400000).toISOString(),
      conversations: [],
    },
  ];

  const edges = [
    { id: 'e-plan-eng', source: 'planning', target: 'engineering' },
    { id: 'e-feedback-bugs', source: 'feedback', target: 'bugs' },
    { id: 'e-data-plan', source: 'data', target: 'planning' },
  ];

  return {
    version: 1,
    project: {
      name: path.basename(root),
      root,
      createdAt: new Date().toISOString(),
    },
    settings: {
      language: '',
      defaultCli: 'claude',
      claudeCli: '',
      model: '',
      agyCli: '',
      agyModel: '',
      codexCli: '',
      codexModel: '',
      permissionMode: 'default',
      skipPermissions: false,
      autoTrust: true,
    },
    viewport: null,
    nodes,
    edges,
  };
};
