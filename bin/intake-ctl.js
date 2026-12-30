#!/usr/bin/env node
'use strict';

/**
 * DevAtlas Requirement Intake Agent CLI（零外部依赖）。
 *
 * 供 Tier-1「入口需求澄清 Agent（Grill-Me）」使用：
 *   intake-ctl.js master-status
 *   intake-ctl.js overview
 *   intake-ctl.js status
 *   intake-ctl.js submit --title "..." --summary "..." --mode wait_master|immediate|interrupt --json '{...}'
 *   intake-ctl.js submit --title "..." --mode wait_master --json-file spec.json
 *   cat spec.json | intake-ctl.js submit --title "..." --mode wait_master --stdin
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const SERVER = String(process.env.DEVATLAS_SERVER || 'http://127.0.0.1:5178').replace(/\/+$/, '');
const REMOTE_TOKEN = String(process.env.DEVATLAS_REMOTE_TOKEN || '').trim();
const DEFAULT_INTAKE_ID = String(process.env.DEVATLAS_INTAKE_ID || process.env.DEVATLAS_CONV_ID || '').trim();

const HELP = `DevAtlas Requirement Intake CLI (Tier 1: Grill-Me -> Master Router)

Usage:
  intake-ctl.js master-status
  intake-ctl.js overview
  intake-ctl.js status
  intake-ctl.js submit --title "<title>" --summary "<1-line summary>" --mode wait_master|immediate|interrupt --json '<specJson>'
  intake-ctl.js submit --title "<title>" --mode wait_master --json-file <path>
  intake-ctl.js submit --title "<title>" --mode wait_master --stdin
  intake-ctl.js --help

Delivery modes:
  wait_master   (default) Wait until Master is idle and current worker dispatches settle, then deliver
  immediate     Deliver as soon as Master's own terminal is waiting at prompt (even while workers run)
  interrupt     Urgent: politely interrupt Master's current turn and deliver immediately

Spec JSON fields:
  {
    "title": "Short requirement title",
    "summary": "One-sentence goal",
    "goal": "Detailed clarified requirement goal",
    "scope": "Affected modules / files / pages",
    "decisions": ["Decision 1 confirmed with user", "Decision 2"],
    "boundaries": ["Out of scope / constraints"],
    "acceptance": "How to verify completion",
    "suggestedNodes": ["Task group title or id"],
    "priority": "normal|urgent"
  }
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

function parseSubmitArgs(args) {
  const opts = {
    intakeId: DEFAULT_INTAKE_ID,
    title: '',
    summary: '',
    mode: '',
    priority: '',
    json: '',
    jsonFile: '',
    stdin: false,
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const next = () => (args[i + 1] == null ? '' : String(args[i + 1]));
    if (arg === '--intake') {
      opts.intakeId = next();
      i += 1;
    } else if (arg.startsWith('--intake=')) {
      opts.intakeId = arg.slice('--intake='.length);
    } else if (arg === '--title') {
      opts.title = next();
      i += 1;
    } else if (arg.startsWith('--title=')) {
      opts.title = arg.slice('--title='.length);
    } else if (arg === '--summary') {
      opts.summary = next();
      i += 1;
    } else if (arg.startsWith('--summary=')) {
      opts.summary = arg.slice('--summary='.length);
    } else if (arg === '--mode') {
      opts.mode = next();
      i += 1;
    } else if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length);
    } else if (arg === '--priority') {
      opts.priority = next();
      i += 1;
    } else if (arg.startsWith('--priority=')) {
      opts.priority = arg.slice('--priority='.length);
    } else if (arg === '--json') {
      opts.json = next();
      i += 1;
    } else if (arg.startsWith('--json=')) {
      opts.json = arg.slice('--json='.length);
    } else if (arg === '--json-file') {
      opts.jsonFile = next();
      i += 1;
    } else if (arg.startsWith('--json-file=')) {
      opts.jsonFile = arg.slice('--json-file='.length);
    } else if (arg === '--stdin') {
      opts.stdin = true;
    }
  }
  return opts;
}

function parseJsonPayload(opts) {
  let raw = '';
  if (opts.jsonFile) {
    const file = path.resolve(String(opts.jsonFile));
    raw = fs.readFileSync(file, 'utf8');
  } else if (opts.json) {
    raw = opts.json;
  } else if (opts.stdin) {
    raw = readStdin();
  }
  const text = String(raw || '').trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Spec JSON must be an object');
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

  if (command === 'master-status') {
    const res = await request('GET', '/api/intake/master-status');
    process.stdout.write(`${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`);
    return res.ok ? 0 : 1;
  }

  if (command === 'overview') {
    const res = await request('GET', '/api/intake/overview');
    process.stdout.write(`${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`);
    return res.ok ? 0 : 1;
  }

  if (command === 'status') {
    const qs = DEFAULT_INTAKE_ID ? `?intakeId=${encodeURIComponent(DEFAULT_INTAKE_ID)}` : '';
    const res = await request('GET', `/api/intake/handoffs${qs}`);
    process.stdout.write(`${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`);
    return res.ok ? 0 : 1;
  }

  if (command === 'submit') {
    const opts = parseSubmitArgs(argv.slice(1));
    const jsonSpec = parseJsonPayload(opts);
    const body = {
      ...jsonSpec,
      intakeId: opts.intakeId || jsonSpec.intakeId || DEFAULT_INTAKE_ID,
      ...(opts.title ? { title: opts.title } : {}),
      ...(opts.summary ? { summary: opts.summary } : {}),
      ...(opts.mode ? { mode: opts.mode } : {}),
      ...(opts.priority ? { priority: opts.priority } : {}),
    };
    const res = await request('POST', '/api/intake/handoffs', body);
    process.stdout.write(`${res.body != null ? JSON.stringify(res.body, null, 2) : res.text || ''}\n`);
    return res.ok ? 0 : 1;
  }

  throw new Error(`Unknown command "${command}". Run intake-ctl.js --help.`);
}

main()
  .then((code) => process.exit(code || 0))
  .catch((error) => fail(error && error.message ? error.message : String(error)));
