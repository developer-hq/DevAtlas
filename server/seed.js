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

function projectIntro(root) {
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
  return '把项目目标拆成可并行的任务组，让每个组在自己的上下文里独立推进。';
}

function genericSeed(root) {
  const name = path.basename(root);
  const intro = projectIntro(root);
  const card = (why, steps, next, percent) => TASK(why, '', steps, '', '', next, percent);
  const nodes = [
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

module.exports = function seed(root, options = {}) {
  if (options.demo === false) return genericSeed(root);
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
