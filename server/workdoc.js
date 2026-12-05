const fs = require('fs');
const path = require('path');
const store = require('./store');

const WORKDOC_DIR = path.join(store.DATA_DIR, 'workdocs');
const GLOBAL_FILE = path.join(WORKDOC_DIR, '全局-工作文档.md');
const LOCK_SUFFIX = '.lock';
const LOCK_STALE_MS = 45 * 1000;
const LOCK_WAIT_MS = 15 * 1000;
const MAX_PROMPT_DOC = 6000;
const MAX_GLOBAL_DOC = 4000;

const SECTIONS = {
  goal: '目标与范围',
  done: '已完成修改',
  rules: '必须记住的规则 / 决策',
  todo: 'TODO',
  issues: '已知问题 / 阻塞',
  files: '相关文件',
  log: '变更记录',
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeTitle(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

function relativeFor(title, nodeId) {
  const base = safeTitle(title) || String(nodeId).slice(0, 8);
  // 跨平台统一使用 `/`，与 store.normalize 的归一化保持一致。
  return path.join('workdocs', `任务卡-${base}-工作文档.md`).replace(/\\/g, '/');
}

function fileFor(node) {
  if (!node) return null;
  // 兼容历史数据中可能存在的反斜杠分隔符。
  const rel = (node.workdoc || relativeFor(node.title, node.id)).replace(/\\/g, '/');
  return path.isAbsolute(rel) ? rel : path.join(store.DATA_DIR, rel);
}

function uniqueRelative(node) {
  const wanted = relativeFor(node.title, node.id);
  const full = path.join(store.DATA_DIR, wanted);
  const taken = (store.get().nodes || []).some(
    (item) => item.id !== node.id && item.workdoc && path.resolve(fileFor(item)) === path.resolve(full)
  );
  if (!taken && !fs.existsSync(full)) return wanted;
  const ext = path.extname(wanted);
  const stem = wanted.slice(0, -ext.length);
  return `${stem}-${String(node.id).slice(0, 4)}${ext}`;
}

function ensureRegistered(node) {
  if (!node.workdoc) {
    node.workdoc = uniqueRelative(node);
    store.saveSoon();
  }
  fs.mkdirSync(WORKDOC_DIR, { recursive: true });
  return fileFor(node);
}

function template(node) {
  const card = node.taskCard || {};
  const now = new Date().toISOString();
  return `# 任务卡：${node.title} · 工作文档

> 任务组 ID：${node.id}
> 文件用途：本任务组所有 Claude Code 会话共享的工作记忆。
> 写入规则：必须通过 workdoc 命令（自动加锁），不要直接用 Edit/Write 覆盖本文件。
> 最后更新：${now}

## 1. 目标与范围

${card.why || '_待补充：这个任务组为什么存在、边界是什么。_'}

## 2. 已完成修改

_暂无。完成后用 workdoc 命令追加。_

## 3. 必须记住的规则 / 决策

${card.discussed ? `- ${card.discussed}` : '- _待补充：跨会话需要记住的约定、技术决策、坑。_'}

## 4. TODO

${card.steps ? String(card.steps).split(/\r?\n/).filter(Boolean).map((line) => `- [ ] ${line.replace(/^\d+[.、)]\s*/, '')}`).join('\n') : '- [ ] _待补充。_'}

## 5. 已知问题 / 阻塞

${card.blocker ? `- ${card.blocker}` : '_暂无。_'}

## 6. 相关文件

_待补充。_

## 7. 变更记录

- ${now} [init] 由 DevAtlas 创建初始工作文档。
`;
}

function globalTemplate() {
  const state = store.get();
  const now = new Date().toISOString();
  const index = (state.nodes || [])
    .map((node) => `- ${node.title}${node.subtitle ? ` (${node.subtitle})` : ''} · 进度 ${node.taskCard?.percent || 0}% · 工作文档：${node.workdoc || '待创建'} · ID ${String(node.id).slice(0, 8)}`)
    .join('\n');
  return `# 全局工作文档 · ${state.project.name}

> 项目根目录：${state.project.root}
> 文件用途：项目级工作记忆，所有任务组、所有 Claude Code 会话共享。
> 写入规则：必须通过 workdoc 命令（自动加锁），不要直接用 Edit/Write 覆盖本文件。
> 最后更新：${now}

## 1. 项目概况

${state.project.name}。当前 ${state.nodes.length} 个任务组。这里只记录跨任务组的项目级信息，单个任务组的细节写各自的「任务卡-xx-工作文档.md」。

## 2. 任务组索引

${index || '_暂无任务组。_'}

## 3. 全局已完成修改

_暂无。跨任务组的改动完成后用 workdoc 命令追加。_

## 4. 全局规则 / 决策

- 所有任务组共享本文件；写入必须走 workdoc 命令，禁止直接编辑。
- 单个任务组内部细节写在各自的「任务卡-xx-工作文档.md」。

## 5. 全局 TODO

- [ ] _待补充。_

## 6. 已知风险 / 阻塞

_暂无。_

## 7. 变更记录

- ${now} [init] 由 DevAtlas 创建全局工作文档。
`;
}

function readFileIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function atomicWrite(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

async function acquire(file) {
  const lock = `${file}${LOCK_SUFFIX}`;
  const started = Date.now();
  for (;;) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      return lock;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        const stat = fs.statSync(lock);
        stale = Date.now() - stat.mtimeMs > LOCK_STALE_MS;
      } catch {
        stale = true;
      }
      if (stale) {
        try {
          fs.rmSync(lock, { recursive: true, force: true });
        } catch {}
        continue;
      }
      if (Date.now() - started > LOCK_WAIT_MS) {
        throw new Error('工作文档被其他会话锁定，等待超时（15s），请稍后重试');
      }
      await sleep(120);
    }
  }
}

function release(lock) {
  try {
    fs.rmSync(lock, { recursive: true, force: true });
  } catch {}
}

async function withLock(file, fn) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = await acquire(file);
  try {
    return await fn();
  } finally {
    release(lock);
  }
}

function ensureGlobalSync() {
  fs.mkdirSync(WORKDOC_DIR, { recursive: true });
  if (!fs.existsSync(GLOBAL_FILE)) {
    fs.writeFileSync(GLOBAL_FILE, globalTemplate(), 'utf8');
  }
  return GLOBAL_FILE;
}

function readGlobal() {
  const file = ensureGlobalSync();
  return { path: file, content: readFileIfExists(file) || '', updatedAt: fs.statSync(file).mtime.toISOString() };
}

function globalIndexLine(node) {
  return `- ${node.title}${node.subtitle ? ` (${node.subtitle})` : ''} · 进度 ${node.taskCard?.percent || 0}% · 工作文档：${node.workdoc || '待创建'} · ID ${String(node.id).slice(0, 8)}`;
}

async function appendGlobalIndex(node) {
  const file = ensureGlobalSync();
  return withLock(file, async () => {
    const current = readFileIfExists(file) || globalTemplate();
    if (current.includes(String(node.id).slice(0, 8))) return { path: file, content: current };
    const line = globalIndexLine(node);
    let next = insertIntoSection(current, '任务组索引', line);
    next = insertIntoSection(
      next,
      SECTIONS.log,
      `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} [card] 新建任务组：${node.title}（${node.id.slice(0, 8)}）`
    );
    next = touchHeader(next);
    atomicWrite(file, next);
    return { path: file, content: next };
  });
}

async function removeGlobalIndex(nodeId) {
  const file = ensureGlobalSync();
  return withLock(file, async () => {
    const current = readFileIfExists(file) || globalTemplate();
    const key = String(nodeId).slice(0, 8);
    const index = current
      .split('\n')
      .filter((line) => !(line.trim().startsWith('- ') && line.includes(`ID ${key}`)))
      .join('\n');
    if (index === current) return { path: file, content: current };
    const next = touchHeader(
      insertIntoSection(
        index,
        SECTIONS.log,
        `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} [card] 删除任务组（${key}）`
      )
    );
    atomicWrite(file, next);
    return { path: file, content: next };
  });
}

function normalizeGlobalSection(name) {
  const key = String(name || 'done').trim();
  if (/^(done|完成|已完成|修改)/i.test(key)) return '已完成修改';
  if (/^(todo|待办)/i.test(key)) return 'TODO';
  if (/^(rule|rules|规则|决策)/i.test(key)) return '规则 / 决策';
  if (/^(issue|issues|blocker|阻塞|风险|问题)/i.test(key)) return '已知风险 / 阻塞';
  if (/^(goal|目标|概况)/i.test(key)) return '项目概况';
  if (/^(files|file|文件)/i.test(key)) return '相关文件';
  return key;
}

async function appendGlobal(section, content, tag = 'global') {
  const file = ensureGlobalSync();
  const target = normalizeGlobalSection(section);
  const line = String(content || '').trim();
  if (!line) throw new Error('内容不能为空');
  return withLock(file, async () => {
    const current = readFileIfExists(file) || globalTemplate();
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const clean = line.replace(/\r?\n/g, ' ').replace(/^[-*]\s*/, '');
    const isTodo = /todo|待办/i.test(target);
    const rendered = isTodo ? `- [ ] ${clean}` : `- ${stamp} [${tag}] ${clean}`;
    let next = insertIntoSection(current, target, rendered);
    next = insertIntoSection(next, SECTIONS.log, `- ${stamp} [${tag}] ${target}：${clean}`);
    next = touchHeader(next);
    atomicWrite(file, next);
    return { path: file, content: next };
  });
}

async function replaceGlobal(content) {
  const file = ensureGlobalSync();
  const text = String(content || '').trim();
  if (!text) throw new Error('内容不能为空');
  return withLock(file, async () => {
    atomicWrite(file, `${text}\n`);
    return { path: file, content: `${text}\n` };
  });
}

function readGlobalForPrompt() {
  try {
    const { content } = readGlobal();
    return content.length > MAX_GLOBAL_DOC ? `${content.slice(0, MAX_GLOBAL_DOC)}\n…（全局工作文档已截断）` : content;
  } catch {
    return '';
  }
}

function ensureSync(node) {
  const file = ensureRegistered(node);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, template(node), 'utf8');
  }
  return file;
}

function ensureAll() {
  for (const node of store.get().nodes || []) {
    try {
      ensureSync(node);
    } catch (error) {
      console.error('[workdoc] ensure failed:', node.title, error.message);
    }
  }
  try {
    ensureGlobalSync();
  } catch (error) {
    console.error('[workdoc] global ensure failed:', error.message);
  }
}

function read(node) {
  const file = ensureSync(node);
  return { path: file, content: readFileIfExists(file) || '', updatedAt: fs.statSync(file).mtime.toISOString() };
}

function touchHeader(text) {
  return text.replace(/> 最后更新：.*$/m, `> 最后更新：${new Date().toISOString()}`);
}

function sectionBounds(text, title) {
  const lines = text.split(/\r?\n/);
  const heading = new RegExp(`^##\\s+\\d*\\.?\\s*${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (heading.test(lines[i].trim())) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { lines, start, end };
}

function insertIntoSection(text, title, bullet) {
  const found = sectionBounds(text, title);
  if (!found) return `${text.trimEnd()}\n\n## ${title}\n\n${bullet}\n`;
  const { lines, start, end } = found;
  const body = lines.slice(start + 1, end);
  while (body.length && !body[body.length - 1].trim()) body.pop();
  const cleaned = body.filter((line) => !/^_?(暂无|待补充)[。.]?_?$/.test(line.trim()));
  cleaned.push(bullet);
  cleaned.push('');
  return [...lines.slice(0, start + 1), ...cleaned, ...lines.slice(end)].join('\n');
}

function normalizeSection(name) {
  const key = String(name || '').trim();
  return (
    {
      done: SECTIONS.done,
      完成: SECTIONS.done,
      修改: SECTIONS.done,
      todo: SECTIONS.todo,
      待办: SECTIONS.todo,
      rule: SECTIONS.rules,
      规则: SECTIONS.rules,
      决策: SECTIONS.rules,
      issue: SECTIONS.issues,
      阻塞: SECTIONS.issues,
      file: SECTIONS.files,
      文件: SECTIONS.files,
      goal: SECTIONS.goal,
      目标: SECTIONS.goal,
    }[key] || SECTIONS.done
  );
}

async function writeSection(node, section, content, tag = 'update') {
  const file = ensureSync(node);
  const line = String(content || '').trim();
  if (!line) throw new Error('内容不能为空');
  return withLock(file, async () => {
    const current = readFileIfExists(file) || template(node);
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const clean = line.replace(/\r?\n/g, ' ').replace(/^[-*]\s*/, '');
    const bullet = `- ${stamp} [${tag}] ${clean}`;
    let next = touchHeader(insertIntoSection(current, section, bullet));
    next = insertIntoSection(next, SECTIONS.log, `- ${stamp} [${tag}] ${section}：${clean}`);
    next = touchHeader(next);
    atomicWrite(file, next);
    return { path: file, content: next };
  });
}

async function appendDone(node, content, tag) {
  return writeSection(node, SECTIONS.done, content, tag || 'done');
}

async function addTodo(node, content) {
  const file = ensureSync(node);
  return withLock(file, async () => {
    const current = readFileIfExists(file) || template(node);
    const text = String(content || '').trim();
    if (!text) throw new Error('TODO 不能为空');
    const next = touchHeader(insertIntoSection(current, SECTIONS.todo, `- [ ] ${text.replace(/^[-*]\s*\[.\]\s*/, '')}`));
    atomicWrite(file, next);
    return { path: file, content: next };
  });
}

async function addRule(node, content) {
  return writeSection(node, SECTIONS.rules, content, 'rule');
}

async function markDone(node, needle) {
  const file = ensureSync(node);
  return withLock(file, async () => {
    const current = readFileIfExists(file) || template(node);
    const text = String(needle || '').trim();
    if (!text) throw new Error('请提供要完成的 TODO 文本');
    let changed = false;
    const next = current.replace(/^- \[ \] (.*)$/gm, (line, body) => {
      if (!changed && body.includes(text)) {
        changed = true;
        return `- [x] ${body}`;
      }
      return line;
    });
    if (!changed) throw new Error(`没有找到包含「${text}」的未完成 TODO`);
    const stamped = touchHeader(
      insertIntoSection(next, SECTIONS.log, `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} [todo] 完成：${text}`)
    );
    atomicWrite(file, stamped);
    return { path: file, content: stamped };
  });
}

async function replaceContent(node, content) {
  const file = ensureSync(node);
  const text = String(content || '').trim();
  if (!text) throw new Error('内容不能为空');
  return withLock(file, async () => {
    atomicWrite(file, `${text}\n`);
    return { path: file, content: `${text}\n` };
  });
}

function promptForPrompt(node) {
  const card = node.taskCard || {};
  return `你是 DevAtlas 任务组工作文档的初始化 agent。请为一个任务组生成一份供多个 Claude Code 会话共享的工作文档。

## 任务组
- 标题：${node.title}
- 副标题：${node.subtitle || ''}
- 工作目录：${node.cwd || store.get().project.root}
- 本任务组工作文档：${relativeFor(node.title, node.id)}
- 全局工作文档（只读参考，写入用 workdoc global）：${GLOBAL_FILE}

## 任务卡
- 为什么做：${card.why || '（空）'}
- 讨论过什么：${card.discussed || '（空）'}
- 怎么做：${card.steps || '（空）'}
- 进度记录：${card.progress || '（空）'}
- 当前阻塞：${card.blocker || '（空）'}
- 下一步：${card.next || '（空）'}
- 进度：${card.percent || 0}%

## 全局工作文档（必须对齐，不要重复它已有的全局决策）
${readGlobalForPrompt() || '（暂无）'}

## 输出要求
只输出一份 Markdown 文档，不要代码围栏，不要解释。必须严格使用下面的章节：

# 任务卡：${node.title} · 工作文档

> 任务组 ID：${node.id}
> 文件用途：本任务组所有 Claude Code 会话共享的工作记忆。
> 写入规则：必须通过 workdoc 命令（自动加锁），不要直接用 Edit/Write 覆盖本文件。

## 1. 目标与范围
（2-4 句，明确边界和不做什么）

## 2. 已完成修改
_暂无。完成后用 workdoc 命令追加。_

## 3. 必须记住的规则 / 决策
（从任务卡和项目约束中提炼 2-5 条，跨会话必须遵守）

## 4. TODO
（把任务卡的步骤拆成 3-8 个可勾选条目，格式 - [ ] ...）

## 5. 已知问题 / 阻塞
（没有就写 _暂无。_）

## 6. 相关文件
（根据任务描述推测最可能相关的目录/文件，2-6 条；不确定就写“待确认”）

## 7. 变更记录
- <当前时间> [init] 由 DevAtlas 初始化工作文档

规则：
1. 不要编造已经完成的修改；初始化时「已完成修改」只能是暂无。
2. TODO 必须具体、可执行。
3. 全部中文，除文件名/技术名词。
4. 不要输出 JSON，不要输出 Markdown 代码围栏。`;
}

async function initializeWithAgent(node) {
  const ai = require('./ai');
  const file = ensureSync(node);
  if (!fs.existsSync(file)) fs.writeFileSync(file, template(node), 'utf8');
  const settings = store.get().settings;
  const prompt = promptForPrompt(node);
  let text = '';
  try {
    const res = await ai.runCli(prompt, settings, {
      cliType: settings.defaultCli,
      cwd: node.cwd || store.get().project.root,
      timeoutMs: 120000,
    });
    text = res.text || ai.extractResult(res.output);
  } catch (error) {
    console.error('[workdoc] agent init failed:', error.message);
    return { ok: false, error: error.message, path: file };
  }
  const clean = String(text || '')
    .replace(/^```(?:markdown|md)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const start = clean.indexOf('# 任务卡');
  const body = start >= 0 ? clean.slice(start) : clean;
  const broken = (value) =>
    !value ||
    value.length < 80 ||
    !/^#\s/m.test(value) ||
    /DSML|invoke name=|<\/?antml|function_calls/i.test(value);
  if (!body || body.length < 40) {
    if (broken(readFileIfExists(file) || '')) atomicWrite(file, template(node));
    return { ok: false, error: 'AI 返回内容过短', path: file };
  }
  if (broken(body) || !/^##\s/m.test(body)) {
    if (broken(readFileIfExists(file) || '')) atomicWrite(file, template(node));
    return { ok: false, error: 'AI 返回了工具调用而不是文档内容', path: file };
  }
  await withLock(file, async () => {
    atomicWrite(file, `${touchHeader(body)}\n`);
  });
  return { ok: true, path: file, content: body };
}

function readForPrompt(node) {
  try {
    const { content } = read(node);
    return content.length > MAX_PROMPT_DOC ? `${content.slice(0, MAX_PROMPT_DOC)}\n…（工作文档已截断）` : content;
  } catch {
    return '';
  }
}

module.exports = {
  WORKDOC_DIR,
  GLOBAL_FILE,
  SECTIONS,
  fileFor,
  ensureSync,
  ensureAll,
  ensureGlobalSync,
  read,
  readForPrompt,
  readGlobal,
  readGlobalForPrompt,
  appendDone,
  appendGlobal,
  appendGlobalIndex,
  removeGlobalIndex,
  writeSection,
  addTodo,
  addRule,
  markDone,
  replaceContent,
  replaceGlobal,
  initializeWithAgent,
  promptForPrompt,
  normalizeSection,
};
