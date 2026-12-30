#!/usr/bin/env node
/**
 * DevAtlas 工作文档 CLI
 *
 * 供 Claude Code 会话在项目里调用，所有写入都走本地服务端的加锁 API，
 * 避免多个会话同时改同一份 Markdown。
 *
 * 用法：
 *   node bin/workdoc.js read
 *   node bin/workdoc.js append "改了什么、怎么验证"
 *   node bin/workdoc.js todo "下一步要做什么"
 *   node bin/workdoc.js done "要勾掉的 TODO 片段"
 *   node bin/workdoc.js rule "需要跨会话记住的规则/决策"
 *   node bin/workdoc.js section "相关文件" "src/foo.js"
 *   node bin/workdoc.js global append "跨任务组的改动"
 *   node bin/workdoc.js global rule "项目级规则"
 *   node bin/workdoc.js global todo "项目级待办"
 *
 * 服务端地址、任务组 ID 由 PTY 环境变量自动注入：
 *   DEVATLAS_SERVER、DEVATLAS_NODE_ID
 */

const args = process.argv.slice(2);
const SERVER = (process.env.DEVATLAS_SERVER || 'http://127.0.0.1:5178').replace(/\/$/, '');
const REMOTE_TOKEN = String(process.env.DEVATLAS_REMOTE_TOKEN || '').trim();
const NODE_ID = process.env.DEVATLAS_NODE_ID || '';

let global = false;
if (args[0] === 'global' || args[0] === '--global' || args[0] === '-g') {
  global = true;
  args.shift();
}

const command = (args.shift() || 'read').toLowerCase();

function usage(message) {
  if (message) console.error(`错误：${message}`);
  console.error(
    [
      '用法：',
      '  workdoc read',
      '  workdoc append "本次完成/修改的内容"',
      '  workdoc todo "待办事项"',
      '  workdoc done "TODO 的一段文字"',
      '  workdoc rule "需要记住的规则/决策"',
      '  workdoc section "相关文件" "src/foo.js"',
      '  workdoc global append "跨任务组的改动"',
      '',
      '环境变量：DEVATLAS_SERVER、DEVATLAS_NODE_ID（由 DevAtlas 终端自动注入）',
    ].join('\n')
  );
  process.exit(message ? 1 : 0);
}

async function request(method, path, body) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (REMOTE_TOKEN) headers['x-devatlas-token'] = REMOTE_TOKEN;
  const response = await fetch(`${SERVER}${path}`, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!response.ok) {
    throw new Error(data?.error || `HTTP ${response.status}`);
  }
  return data;
}

async function main() {
  if (!NODE_ID && !global) usage('缺少 DEVATLAS_NODE_ID，且不是 global 模式');

  const prefix = global ? '/api/workdoc/global' : `/api/nodes/${encodeURIComponent(NODE_ID)}/workdoc`;

  if (command === 'read' || command === 'cat') {
    const data = await request('GET', prefix);
    process.stdout.write(data.content || '');
    return;
  }

  if (command === 'append' || command === 'log' || command === 'done') {
    const text = args.join(' ').trim();
    if (!text) usage('append 需要内容');
    if (command === 'done') {
      const data = await request('POST', `${prefix}/done`, { text });
      console.log(`已勾选 TODO：${text}`);
      return data;
    }
    const data = await request('POST', `${prefix}/append`, { section: 'done', text });
    console.log(`已追加到「已完成修改」：${text}`);
    return data;
  }

  if (command === 'todo') {
    const text = args.join(' ').trim();
    if (!text) usage('todo 需要内容');
    const data = await request('POST', `${prefix}/append`, { section: 'todo', text });
    console.log(`已追加 TODO：${text}`);
    return data;
  }

  if (command === 'rule') {
    const text = args.join(' ').trim();
    if (!text) usage('rule 需要内容');
    const data = await request('POST', `${prefix}/append`, { section: 'rules', text });
    console.log(`已追加规则/决策：${text}`);
    return data;
  }

  if (command === 'section') {
    const section = (args.shift() || '').trim();
    const text = args.join(' ').trim();
    if (!section || !text) usage('section 需要「章节名 内容」');
    const data = await request('POST', `${prefix}/append`, { section, text });
    console.log(`已追加到「${section}」：${text}`);
    return data;
  }

  usage(`未知命令：${command}`);
}

main().catch((error) => {
  console.error(`workdoc 失败：${error.message}`);
  process.exit(1);
});
