#!/usr/bin/env node
'use strict';

/**
 * DevAtlas Global Master Chat 控制 CLI（零外部依赖）。
 *
 * 用法：
 *   master-ctl.js overview
 *   master-ctl.js action <actionName> --summary "..." --json '{"...": "..."}'
 *   master-ctl.js action <actionName> --summary "..." --json-file payload.json
 *   cat payload.json | master-ctl.js action <actionName> --summary "..." --stdin
 *
 * 所有写操作都会经过 DevAtlas 的人类审批门禁：
 *  - requireApproval = true（默认）：命令会阻塞等待右侧栏审批卡，人类 Approve 后才执行。
 *  - requireApproval = false：立即执行。
 *
 * 退出码：0 = 成功；1 = 被拒绝 / 失败 / 超时 / 网络或参数错误。
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const SERVER = String(process.env.DEVATLAS_SERVER || 'http://127.0.0.1:5178').replace(
  /\/+$/,
  ''
);
const REMOTE_TOKEN = String(process.env.DEVATLAS_REMOTE_TOKEN || '').trim();

const ACTIONS = [
  'sync-pipeline',
  'create-node',
  'update-node',
  'delete-node',
  'create-edge',
  'delete-edge',
  'create-chat',
  'delete-chat',
  'create-flow',
  'activate-flow',
  'delete-flow',
  'update-global-workdoc',
  'update-task-workdoc',
  'add-todo',
  'toggle-todo',
  'delete-todo',
  'update-project-skills',
  'dispatch-task',
  'dispatch-batch',
  'steer-worker',
  'cancel-dispatch',
  'retry-dispatch',
];

const HELP = `DevAtlas Global Master Chat CLI (SuperAgent Router)

Usage:
  master-ctl.js overview
  master-ctl.js intake-queue
  master-ctl.js queue [list] [--all | --state unconsumed|pending|notified|claimed|dismissed|all]
  master-ctl.js queue peek <seq|dispatchId|key>
  master-ctl.js queue take <seq|dispatchId|key>
  master-ctl.js queue take --all
  master-ctl.js queue dismiss <seq|dispatchId|key> [--reason "..."]
  master-ctl.js queue clear
  master-ctl.js dispatches [--status active|completed|failed|all]
  master-ctl.js dispatch-detail <dispatchId>
  master-ctl.js worker-output <convId>
  master-ctl.js action <actionName> --summary "<human summary>" --json '<payloadJson>'
  master-ctl.js action <actionName> --summary "<human summary>" --json-file <path>
  master-ctl.js action <actionName> --summary "<human summary>" --stdin
  master-ctl.js --help

Environment:
  DEVATLAS_SERVER   Backend base URL (default: http://127.0.0.1:5178)
  DEVATLAS_MASTER_APPROVAL  "required" while the human approval gate is active

SuperAgent Dispatch actions (auto-dispatched when autoDispatch is ON):
  sync-pipeline           {"nodes":[{"key":"design","title":"...","cwd":"","taskCard":{"why":"...","steps":"...","next":"..."}}],"edges":[{"source":"design","target":"impl"}],"dispatches":[{"key":"...","nodeKey":"design","goal":"...","prompt":"..."}]}
  dispatch-task           {"nodeId":"<id>","convId":"<optional>","freshWorker":false,"cliType":"claude","workerTitle":"Worker","goal":"Short goal","prompt":"Detailed instruction","acceptance":"How to verify","dependsOn":["<dispatchId>"],"autoReport":true,"timeoutMs":600000}
  dispatch-batch          {"autoReport":true,"tasks":[{"key":"api","nodeId":"<id>","goal":"...","prompt":"..."},{"key":"ui","nodeId":"<id>","dependsOn":["api"],"freshWorker":true,"prompt":"..."}]}
  steer-worker            {"convId":"<convId>","dispatchId":"<optional>","message":"Follow-up instruction or answer","wakeIfStopped":true}
  cancel-dispatch         {"dispatchId":"<id>","reason":"No longer needed"}
  retry-dispatch          {"dispatchId":"<id>"}

Workspace mutation actions:
  create-node             {"title":"Design","subtitle":"NEW GROUP","color":"#6aa9f0","cwd":"","x":120,"y":80,"taskCard":{"why":"..."},"skills":[]}
  update-node             {"nodeId":"<id>","patch":{"title":"Renamed","taskCard":{"percent":60}}}
  delete-node             {"nodeId":"<id>"}
  create-edge             {"source":"<nodeId>","target":"<nodeId>"}
  delete-edge             {"edgeId":"<edgeId>"}
  create-chat             {"nodeId":"<nodeId>","title":"New Chat","cliType":"claude"}
  delete-chat             {"convId":"<convId>"}
  create-flow             {"sourceConvId":"<id>","targetConvId":"<id>","instruction":"Hand off the result","autoActivate":true}
  activate-flow           {"linkId":"<linkId>"}
  delete-flow             {"linkId":"<linkId>"}
  update-global-workdoc   {"content":"## Decisions\\n- ...","mode":"append"}
  update-task-workdoc     {"nodeId":"<id>","content":"...","mode":"replace"}
  add-todo                {"text":"Review the plan","groupId":"<groupId>"}
  toggle-todo             {"todoId":"<todoId>","done":true}
  delete-todo             {"todoId":"<todoId>"}
  update-project-skills   {"skills":["skill-id-1","skill-id-2"]}
`;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function request(method, pathname, body) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(`${SERVER}${pathname}`);
    } catch (error) {
      reject(error);
      return;
    }
    const lib = url.protocol === 'https:' ? https : http;
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = lib.request(
      url,
      {
        method,
        headers: {
          'content-type': 'application/json',
          ...(REMOTE_TOKEN ? { 'x-devatlas-token': REMOTE_TOKEN } : {}),
          ...(data ? { 'content-length': data.length } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = null;
          }
          resolve({
            status: res.statusCode || 0,
            ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
            body: parsed,
            text,
          });
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function parseActionArgs(args) {
  let action = '';
  const opts = { summary: '', json: '', jsonFile: '', stdin: false, timeout: 0 };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--summary') {
      opts.summary = args[i + 1] == null ? '' : String(args[i + 1]);
      i += 1;
    } else if (arg.startsWith('--summary=')) {
      opts.summary = arg.slice('--summary='.length);
    } else if (arg === '--json') {
      opts.json = args[i + 1] == null ? '' : String(args[i + 1]);
      i += 1;
    } else if (arg.startsWith('--json=')) {
      opts.json = arg.slice('--json='.length);
    } else if (arg === '--json-file') {
      opts.jsonFile = args[i + 1] == null ? '' : String(args[i + 1]);
      i += 1;
    } else if (arg.startsWith('--json-file=')) {
      opts.jsonFile = arg.slice('--json-file='.length);
    } else if (arg === '--stdin') {
      opts.stdin = true;
    } else if (arg === '--timeout') {
      opts.timeout = Number(args[i + 1]) || 0;
      i += 1;
    } else if (arg.startsWith('--timeout=')) {
      opts.timeout = Number(arg.slice('--timeout='.length)) || 0;
    } else if (!action && !arg.startsWith('-')) {
      action = arg;
    }
  }
  return { action, opts };
}

function parsePayload(opts) {
  let raw = '';
  if (opts.jsonFile) {
    const file = path.resolve(String(opts.jsonFile));
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (error) {
      throw new Error(`Cannot read --json-file ${file}: ${error.message}`);
    }
  } else if (opts.json) {
    raw = opts.json;
  } else if (opts.stdin) {
    raw = readStdin();
  }
  const text = String(raw || '').trim();
  if (!text) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid payload JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Payload JSON must be an object');
  }
  return parsed;
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length) {
    process.stdout.write(HELP);
    return 0;
  }
  const command = String(argv[0] || '').trim().toLowerCase();

  if (command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(HELP);
    return 0;
  }

  if (command === 'overview') {
    const res = await request('GET', '/api/master/overview');
    if (res.body != null) {
      process.stdout.write(`${JSON.stringify(res.body, null, 2)}\n`);
    } else {
      process.stdout.write(`${res.text || ''}\n`);
    }
    return res.ok ? 0 : 1;
  }

  if (command === 'intake-queue') {
    const res = await request('GET', '/api/intake/handoffs');
    process.stdout.write(
      `${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`
    );
    return res.ok ? 0 : 1;
  }

  if (command === 'queue') {
    const rest = argv.slice(1);
    const sub = String(rest[0] || 'list').trim().toLowerCase();
    if (!rest.length || sub === 'list' || sub.startsWith('-')) {
      const listArgs = sub === 'list' ? rest.slice(1) : rest;
      let state = 'unconsumed';
      for (let i = 0; i < listArgs.length; i += 1) {
        const arg = listArgs[i];
        if (arg === '--all') state = 'all';
        else if (arg === '--state' && listArgs[i + 1]) {
          state = String(listArgs[i + 1]).trim();
          i += 1;
        } else if (arg.startsWith('--state=')) {
          state = arg.slice('--state='.length).trim();
        }
      }
      const res = await request('GET', `/api/master/queue?state=${encodeURIComponent(state)}`);
      process.stdout.write(
        `${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`
      );
      return res.ok ? 0 : 1;
    }

    if (sub === 'peek') {
      const ref = String(rest[1] || '').trim();
      if (!ref) throw new Error('Missing queue ref. Usage: master-ctl.js queue peek <seq|dispatchId|key>');
      const res = await request('GET', `/api/master/queue/${encodeURIComponent(ref)}`);
      process.stdout.write(
        `${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`
      );
      return res.ok ? 0 : 1;
    }

    if (sub === 'take') {
      const target = String(rest[1] || '').trim();
      if (!target) {
        throw new Error('Missing queue ref or --all. Usage: master-ctl.js queue take <seq|dispatchId|key|--all>');
      }
      const res =
        target === '--all' || target === 'all'
          ? await request('POST', '/api/master/queue/take-all', {})
          : await request('POST', `/api/master/queue/${encodeURIComponent(target)}/take`, {});
      process.stdout.write(
        `${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`
      );
      return res.ok ? 0 : 1;
    }

    if (sub === 'dismiss' || sub === 'ack' || sub === 'skip') {
      const ref = String(rest[1] || '').trim();
      if (!ref) {
        throw new Error('Missing queue ref. Usage: master-ctl.js queue dismiss <seq|dispatchId|key> [--reason "..."]');
      }
      let reason = '';
      for (let i = 2; i < rest.length; i += 1) {
        const arg = rest[i];
        if (arg === '--reason' && rest[i + 1]) {
          reason = String(rest[i + 1]);
          i += 1;
        } else if (arg.startsWith('--reason=')) {
          reason = arg.slice('--reason='.length);
        }
      }
      const res = await request('POST', `/api/master/queue/${encodeURIComponent(ref)}/dismiss`, {
        reason,
      });
      process.stdout.write(
        `${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`
      );
      return res.ok ? 0 : 1;
    }

    if (sub === 'clear') {
      const res = await request('POST', '/api/master/queue/clear', {});
      process.stdout.write(
        `${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`
      );
      return res.ok ? 0 : 1;
    }

    throw new Error(`Unknown queue subcommand "${sub}". Use list, peek, take, dismiss, or clear.`);
  }

  if (command === 'dispatches') {
    let status = 'all';
    const rest = argv.slice(1);
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--status' && rest[i + 1]) {
        status = String(rest[i + 1]).trim();
        i += 1;
      } else if (arg.startsWith('--status=')) {
        status = arg.slice('--status='.length).trim();
      }
    }
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const res = await request('GET', `/api/master/dispatches${qs}`);
    process.stdout.write(
      `${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`
    );
    return res.ok ? 0 : 1;
  }

  if (command === 'dispatch-detail') {
    const id = String(argv[1] || '').trim();
    if (!id) throw new Error('Missing dispatchId. Usage: master-ctl.js dispatch-detail <dispatchId>');
    const res = await request('GET', `/api/master/dispatches/${encodeURIComponent(id)}`);
    process.stdout.write(
      `${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`
    );
    return res.ok ? 0 : 1;
  }

  if (command === 'worker-output') {
    const convId = String(argv[1] || '').trim();
    if (!convId) throw new Error('Missing convId. Usage: master-ctl.js worker-output <convId>');
    const res = await request('GET', `/api/master/workers/${encodeURIComponent(convId)}/output`);
    process.stdout.write(
      `${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`
    );
    return res.ok ? 0 : 1;
  }

  if (command === 'action') {
    const { action, opts } = parseActionArgs(argv.slice(1));
    if (!action) throw new Error(`Missing action name. Supported: ${ACTIONS.join(', ')}`);
    if (!ACTIONS.includes(action)) {
      throw new Error(`Unknown action "${action}". Supported: ${ACTIONS.join(', ')}`);
    }
    const payload = parsePayload(opts);
    const body = {
      action,
      summary: opts.summary || action,
      payload,
      wait: true,
      timeoutMs: opts.timeout || 120000,
    };
    const res = await request('POST', '/api/master/actions', body);
    if (res.body != null) {
      process.stdout.write(`${JSON.stringify(res.body, null, 2)}\n`);
    } else {
      process.stdout.write(`${res.text || ''}\n`);
    }
    return res.ok ? 0 : 1;
  }

  throw new Error(`Unknown command "${command}". Run master-ctl.js --help.`);
}

main()
  .then((code) => {
    process.exit(code || 0);
  })
  .catch((error) => {
    fail(error && error.message ? error.message : String(error));
  });
