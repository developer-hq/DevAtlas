#!/usr/bin/env node
/**
 * DevAtlas board launcher.
 *
 *   devatlas                 初始化当前目录并启动画板
 *   devatlas init [dir]      只在目标项目里创建 .devatlas 数据目录
 *   devatlas start [dir]     启动目标项目的画板（不重复初始化）
 *
 * 画板代码始终从本文件所在目录加载；项目数据写到 <目标项目>/.devatlas。
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const APP_ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);

if (['-h', '--help', 'help'].includes(args[0])) {
  console.log(`
DevAtlas · 开发图谱

用法：
  devatlas                 初始化当前目录并启动画板
  devatlas init [dir]      只创建 <项目>/.devatlas 数据目录，不启动
  devatlas start [dir]     启动指定项目的画板（默认当前目录）
  devatlas help            显示这段帮助

可用环境变量：
  PORT=5190                指定端口（默认 5178–5199 自动顺延）
  DEVATLAS_PROJECT=<dir>   不传目录时使用的项目路径
  DEVATLAS_DATA=<dir>      覆盖数据目录（默认 <项目>/.devatlas）
  CLAUDE_CODE_PATH=<file>  指定 Claude Code 可执行文件
`);
  process.exit(0);
}

const command = ['init', 'start'].includes(args[0]) ? args.shift() : 'start';
const targetArg = args[0];
const target = path.resolve(targetArg || process.env.DEVATLAS_PROJECT || process.cwd());
const isAppRoot = target === APP_ROOT;
const dataDir = isAppRoot && !process.env.DEVATLAS_DATA
  ? null
  : path.join(target, '.devatlas');

// 旧画板的数据目录叫 .hq-sde；第一次用新版本打开时就地改名，画板内容原样保留。
function migrateLegacyDataDir(dir) {
  const legacy = path.join(path.dirname(dir), '.hq-sde');
  if (!fs.existsSync(legacy) || fs.existsSync(dir)) return;
  try {
    fs.renameSync(legacy, dir);
    console.log(`[devatlas] 已迁移旧数据目录：${legacy} → ${dir}`);
  } catch (error) {
    console.warn(`[devatlas] 旧数据目录迁移失败（${error.message}），将继续使用 ${legacy}`);
  }
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, '127.0.0.1');
  });
}

async function choosePort() {
  if (process.env.PORT) return Number(process.env.PORT);
  for (let port = 5178; port < 5200; port += 1) {
    if (await portFree(port)) return port;
  }
  return 5178;
}

function fail(message) {
  console.error(`\n[devatlas] ${message}\n`);
  process.exit(1);
}

if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
  fail(`项目目录不存在：${target}`);
}

function ensureBoard() {
  if (!dataDir) return;
  migrateLegacyDataDir(dataDir);
  const configFile = path.join(dataDir, 'board.json');
  if (!fs.existsSync(configFile)) {
    fs.mkdirSync(dataDir, { recursive: true });
    const config = {
      name: path.basename(target),
      root: target,
      createdAt: new Date().toISOString(),
      app: APP_ROOT,
      version: 1,
    };
    fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  }
  const gitignore = path.join(dataDir, '.gitignore');
  if (!fs.existsSync(gitignore)) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      gitignore,
      'state.json\nlogs/\ncontext/\nworkdocs/\nboard.json\n',
      'utf8',
    );
  }
  console.log(`[devatlas] 画板数据目录：${dataDir}`);
}

async function start() {
  ensureBoard();
  const port = await choosePort();
  const env = { ...process.env, DEVATLAS_PROJECT: target, PORT: String(port) };
  if (dataDir) env.DEVATLAS_DATA = dataDir;
  console.log('');
  console.log('  DevAtlas · 开发图谱');
  console.log(`  项目：${target}`);
  console.log(`  地址：http://127.0.0.1:${port}${process.env.PORT ? '' : '（5178 被占用时自动顺延）'}`);
  console.log('  Ctrl+C 停止服务（Claude Code 终端会被一并关闭）');
  console.log('');
  const child = spawn(process.execPath, [path.join(APP_ROOT, 'server', 'index.js')], {
    cwd: APP_ROOT,
    env,
    stdio: 'inherit',
    windowsHide: false,
  });
  child.on('exit', (code) => process.exit(code ?? 0));
  child.on('error', (error) => fail(error.message));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      try {
        child.kill(signal);
      } catch {}
    });
  }
}

if (command === 'init') {
  ensureBoard();
  console.log(`[devatlas] 已初始化。启动：devatlas start "${target}"`);
} else {
  start().catch((error) => fail(error.message));
}
