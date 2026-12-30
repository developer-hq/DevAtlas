#!/usr/bin/env node
'use strict';

/**
 * DevAtlas Remote $BROWSER Shim (VS Code Remote-SSH style).
 *
 * Injected as `BROWSER` into remote PTY terminals so that `vite --open`,
 * `claude`/`agy`/`codex` OAuth browser logins, or `xdg-open` calls route
 * back to the user's LOCAL desktop browser (with automatic SSH port forwarding
 * for localhost/127.0.0.1 URLs and OAuth redirect_uri callbacks).
 */

const http = require('http');

const urlArg = String(process.argv[2] || '').trim();
const serverBase = String(process.env.DEVATLAS_SERVER || '').replace(/\/+$/, '');
const token = String(process.env.DEVATLAS_REMOTE_TOKEN || '').trim();

if (!urlArg || !serverBase) {
  process.exit(0);
}

let target;
try {
  target = new URL(`${serverBase}/api/remote-open-url`);
} catch {
  process.exit(0);
}

const body = Buffer.from(JSON.stringify({ url: urlArg }), 'utf8');
const req = http.request(
  target,
  {
    method: 'POST',
    timeout: 4000,
    headers: {
      'content-type': 'application/json',
      'content-length': body.length,
      ...(token ? { 'x-devatlas-token': token } : {}),
    },
  },
  (res) => {
    res.resume();
    res.on('end', () => process.exit(0));
  }
);
req.on('error', () => process.exit(0));
req.on('timeout', () => {
  req.destroy();
  process.exit(0);
});
req.write(body);
req.end();
