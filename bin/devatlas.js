#!/usr/bin/env node
/**
 * DevAtlas board launcher.
 *
 *   devatlas                 初始化当前目录并启动/复用画板
 *   devatlas init [dir]      只在目标项目里创建 .devatlas 数据目录
 *   devatlas start [dir]     启动目标项目的画板（若已有运行中服务则直接切换工作区并聚焦）
 *
 * 画板代码始终从本文件所在目录加载；项目数据统一写到 <目标项目>/.devatlas。
 */
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const workspaces = require('../server/workspaces');

const APP_ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);

if (['-h', '--help', 'help'].includes(args[0])) {
  console.log(`
DevAtlas · 开发图谱

用法：
  devatlas                 初始化当前目录并启动/复用画板
  devatlas init [dir]      只创建 <项目>/.devatlas 数据目录，不启动
  devatlas start [dir]     启动指定项目的画板（默认当前目录）
  devatlas help            显示这段帮助

可用环境变量：
  PORT=5190                指定端口（默认 5178–5199 自动顺延）
  DEVATLAS_PROJECT=<dir>   不传目录时使用的项目路径
  DEVATLAS_DATA=<dir>      覆盖数据目录（默认 <项目>/.devatlas）
  DEVATLAS_HOME=<dir>      覆盖全局配置目录（默认 ~/.devatlas）
  CLAUDE_CODE_PATH=<file>  指定 Claude Code 可执行文件
`);
  process.exit(0);
}

const command = ['init', 'start'].includes(args[0]) ? args.shift() : 'start';
const targetArg = args[0];
const target = path.resolve(targetArg || process.env.DEVATLAS_PROJECT || process.cwd());
const explicitDataDir = process.env.DEVATLAS_DATA ? path.resolve(process.env.DEVATLAS_DATA) : null;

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

function requestJson(baseUrl, pathname, { method = 'GET', body = null, timeoutMs = 2500 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(pathname, baseUrl);
    } catch (error) {
      reject(error);
      return;
    }
    const payload = body == null ? null : JSON.stringify(body);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        timeout: timeoutMs,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {}
          resolve({ status: res.statusCode || 0, data: json, raw });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function tryReuseRunningDaemon() {
  const daemon = workspaces.readDaemonInfo();
  if (!daemon || !daemon.url) return false;

  try {
    const health = await requestJson(daemon.url, '/api/health', { timeoutMs: 1800 });
    if (health.status !== 200 || !health.data || health.data.app !== 'devatlas') {
      return false;
    }

    const openRes = await requestJson(daemon.url, '/api/workspaces/open', {
      method: 'POST',
      body: { root: target },
      timeoutMs: 5000,
    });
    await requestJson(daemon.url, '/api/focus', { method: 'POST', body: {}, timeoutMs: 1500 }).catch(
      () => {}
    );

    console.log('');
    console.log('  DevAtlas · 开发图谱（已复用运行中的单实例服务）');
    console.log(`  地址：${daemon.url}`);
    if (openRes.status === 409 && openRes.data?.requiresConfirm) {
      console.log(`  提示：当前工作区有 ${openRes.data.runningCount} 个运行中的终端，未自动强制切换。`);
      console.log(`  请在界面中确认切换到：${target}`);
    } else if (openRes.status >= 200 && openRes.status < 300) {
      console.log(`  当前工作区：${target}`);
    } else {
      console.log(`  提示：切换工作区返回状态 ${openRes.status}（${openRes.data?.error || '未知错误'}）`);
    }
    console.log('');
    return true;
  } catch {
    return false;
  }
}

if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
  fail(`项目目录不存在：${target}`);
}

function ensureBoard() {
  const { dataDir: dir } = workspaces.ensureWorkspaceStorage(target, { dataDir: explicitDataDir });
  console.log(`[devatlas] 画板数据目录：${dir}`);
  return dir;
}

async function start() {
  const dataDir = ensureBoard();
  if (!process.env.PORT && (await tryReuseRunningDaemon())) {
    process.exit(0);
  }
  const port = await choosePort();
  const env = { ...process.env, DEVATLAS_PROJECT: target, PORT: String(port) };
  if (explicitDataDir) env.DEVATLAS_DATA = dataDir;
  console.log('');
  console.log('  DevAtlas · 开发图谱');
  console.log(`  项目：${target}`);
  console.log(`  地址：http://127.0.0.1:${port}${process.env.PORT ? '' : '（5178 被占用时自动顺延）'}`);
  console.log('  Ctrl+C 停止服务（终端会被一并关闭）');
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
