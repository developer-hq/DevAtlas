#!/usr/bin/env node
'use strict';

/**
 * DevAtlas A2A 流控 Hook 安全护栏（Claude Code `PreToolUse`，零外部依赖）。
 *
 * 规则 1（DevAtlas 内始终生效）：禁止 Agent 通过 Bash 直接调用
 *   DevAtlas 的流控 / 连线 / 终端输入 API，防止自我递归触发。
 * 规则 2（动态流控守卫）：当目标会话处于 ask_human_only 状态时，
 *   禁止写文件 / 执行命令，只允许只读查看共享工作目录并向人类提问。
 *
 * 安全约束：
 *  - 未配置 DEVATLAS_SERVER / DEVATLAS_CONV_ID 时立即 exit 0（DevAtlas 之外零影响）。
 *  - 任何网络错误 / 超时都被吞掉，永远不阻塞宿主 CLI。
 */

const STDIN_TIMEOUT_MS = 500;
const REQUEST_TIMEOUT_MS = 1200;

const MUTATING_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'notebookedit',
  'bash',
  'todowrite',
]);

// 各宿主里代表「执行 shell 命令」的工具名（Claude Code 固定为 Bash）。
const SHELL_TOOL_NAMES = new Set(['bash', 'shell', 'exec', 'runcommand', 'runshell']);

const ASK_HUMAN_DENY_REASON_ZH =
  'DevAtlas A2A Hook 严格限制：上游流控连线未告诉如何使用上游结果。当前处于只读思考模式，你可以用 Read/Glob/Grep 查看共享工作目录中的上游资源，思考后必须向人类提问，禁止擅自修改文件或执行命令。';

const ASK_HUMAN_DENY_REASON_EN =
  'DevAtlas A2A Hook restriction: the upstream flow link did not say how to use the upstream result. You are in read-only thinking mode — use Read/Glob/Grep to inspect upstream resources in the shared working directory, then you must ask a human. Do not modify files or run commands.';

const SELF_TRIGGER_DENY_REASON_ZH =
  'DevAtlas A2A Hook 安全拦截：禁止 Agent 直接调用 DevAtlas 流控或终端输入接口，防止死循环与无限递归。';

const SELF_TRIGGER_DENY_REASON_EN =
  'DevAtlas A2A Hook safety block: agents must not call DevAtlas flow or terminal-input APIs directly, to prevent infinite loops and recursion.';

function wantsEnglish() {
  return String(process.env.DEVATLAS_LANG || '')
    .trim()
    .toLowerCase()
    .startsWith('en');
}

// 匹配 DevAtlas 流控 / 连线 / 终端输入接口，以及 `devatlas ... flow ...` 命令。
const SELF_TRIGGER_RE =
  /\/api\/flow|\/api\/conv-links|\/api\/conversations\/[^/\s"'`]+\/input|devatlas.*flow/i;

// 全局主 Chat 的合法出口：master-ctl 与 /api/master/ 仅允许主控使用，
// 普通分控 Worker 禁止调用以维持 Router-Worker 隔离（防止子 Agent 反向劫持主控）。
const MASTER_CTL_RE = /master-ctl(?:\.js)?|\/api\/master(?:\/|["'`\s]|$)/i;

const WORKER_MASTER_DENY_REASON_ZH =
  'DevAtlas SuperAgent 隔离护栏：分控/入口 Agent 禁止直接调用主控 master-ctl / /api/master 接口。入口 Agent 请通过 intake-ctl.js 向主控提交已澄清需求；分控 Worker 请专注完成当前任务。';

const WORKER_MASTER_DENY_REASON_EN =
  'DevAtlas SuperAgent isolation guard: Worker/Intake agents must not call master-ctl or /api/master directly. Intake agents should submit clarified requirements via intake-ctl.js; Workers should focus on their assigned task.';

const INTAKE_WRITE_DENY_REASON_ZH =
  'DevAtlas 入口需求澄清护栏：入口 Agent 仅负责只读调研代码库与向用户澄清需求，禁止直接修改项目代码文件。需求明确后请通过 intake-ctl.js submit 递交给主控 Agent 分发执行。';

const INTAKE_WRITE_DENY_REASON_EN =
  'DevAtlas Intake guard: Requirement Intake agents are read-only interviewers and must not directly edit project code. Once clarified, submit the spec via intake-ctl.js submit to the Master Agent.';

const INTAKE_MUTATING_TOOLS = new Set(['write', 'edit', 'multiedit', 'notebookedit']);

function parseFlags(argv) {
  const flags = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = String(argv[i] == null ? '' : argv[i]);
    if (arg === '--cli' || arg === '--conv') {
      const key = arg.slice(2);
      flags[key] = argv[i + 1] == null ? '' : String(argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith('--cli=')) {
      flags.cli = arg.slice('--cli='.length);
      continue;
    }
    if (arg.startsWith('--conv=')) {
      flags.conv = arg.slice('--conv='.length);
    }
  }
  return flags;
}

function exitQuietly() {
  process.exit(0);
}

/** 读取 stdin JSON；带短超时，宿主未关闭 stdin 时也不会挂起。 */
function readStdinJson(timeoutMs) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve(null);
      return;
    }
    let data = '';
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        process.stdin.removeAllListeners('data');
        process.stdin.removeAllListeners('end');
        process.stdin.removeAllListeners('error');
        process.stdin.pause();
      } catch {}
      const trimmed = data.trim();
      if (!trimmed) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(trimmed));
      } catch {
        resolve(null);
      }
    };
    timer = setTimeout(finish, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      process.stdin.setEncoding('utf8');
    } catch {}
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    try {
      process.stdin.resume();
    } catch {}
  });
}

function deny(reason) {
  const payload = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
  try {
    process.stdout.write(JSON.stringify(payload));
  } catch {}
  exitQuietly();
}

async function fetchGuard(serverUrl, convId) {
  if (typeof fetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, REQUEST_TIMEOUT_MS);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const remoteToken = String(process.env.DEVATLAS_REMOTE_TOKEN || '').trim();
    const response = await fetch(
      `${serverUrl}/api/flow/guard/${encodeURIComponent(convId)}`,
      {
        headers: remoteToken ? { 'x-devatlas-token': remoteToken } : undefined,
        signal: controller.signal,
      }
    );
    if (!response || !response.ok) return null;
    const data = await response.json();
    if (!data || typeof data !== 'object') return null;
    const guard = data.guard && typeof data.guard === 'object' ? data.guard : data;
    return guard && typeof guard === 'object' ? guard : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const flags = parseFlags(process.argv);
  const serverUrl = String(process.env.DEVATLAS_SERVER || '').replace(/\/$/, '');
  const convId = String(flags.conv || process.env.DEVATLAS_CONV_ID || '').trim();

  // 严格安全门：未绑定 DevAtlas 会话时零影响退出。
  if (!serverUrl || !convId) exitQuietly();

  const payload = await readStdinJson(STDIN_TIMEOUT_MS);
  const data = payload && typeof payload === 'object' ? payload : {};
  const toolName = String(data.tool_name || data.toolName || '');
  const toolInput =
    data.tool_input && typeof data.tool_input === 'object'
      ? data.tool_input
      : data.toolInput && typeof data.toolInput === 'object'
        ? data.toolInput
        : {};

  // ---------------- 规则 1：禁止自我触发 DevAtlas 流控 / 入口越权 ----------------
  const normalizedToolName = toolName.trim().toLowerCase();
  const isMasterChat = process.env.DEVATLAS_MASTER_CHAT === '1';
  const isIntakeChat = process.env.DEVATLAS_INTAKE_CHAT === '1';

  // 入口 Agent 只做只读调研与需求澄清，禁止直接 Write / Edit 项目代码文件。
  if (isIntakeChat && INTAKE_MUTATING_TOOLS.has(normalizedToolName)) {
    deny(wantsEnglish() ? INTAKE_WRITE_DENY_REASON_EN : INTAKE_WRITE_DENY_REASON_ZH);
  }

  if (SHELL_TOOL_NAMES.has(normalizedToolName)) {
    const command = typeof toolInput.command === 'string' ? toolInput.command : '';
    // 全局主 Chat 允许调用 master-ctl / /api/master/；分控 Worker 与入口 Agent 严禁反向调用主控写接口。
    const hitsMaster = command && MASTER_CTL_RE.test(command);
    if (!isMasterChat && hitsMaster) {
      deny(wantsEnglish() ? WORKER_MASTER_DENY_REASON_EN : WORKER_MASTER_DENY_REASON_ZH);
    }
    const masterAllowed = isMasterChat && hitsMaster;
    if (command && !masterAllowed && SELF_TRIGGER_RE.test(command)) {
      deny(wantsEnglish() ? SELF_TRIGGER_DENY_REASON_EN : SELF_TRIGGER_DENY_REASON_ZH);
    }
  }

  // ---------------- 规则 2：动态流控守卫 ----------------
  const guard = await fetchGuard(serverUrl, convId);
  if (!guard || guard.mode !== 'ask_human_only') exitQuietly();

  const normalizedTool = toolName.trim().toLowerCase();
  if (MUTATING_TOOLS.has(normalizedTool)) {
    deny(wantsEnglish() ? ASK_HUMAN_DENY_REASON_EN : ASK_HUMAN_DENY_REASON_ZH);
  }

  // Read / Glob / Grep / LS / View / WebFetch / AskUserQuestion 等只读工具放行。
  exitQuietly();
}

main().catch(() => exitQuietly());
