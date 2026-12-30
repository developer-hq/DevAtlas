'use strict';

/**
 * Lightweight Remote Listening-Port Watcher (VS Code Auto-Forward style).
 *
 * Reads Linux `/proc/net/tcp` & `/proc/net/tcp6` directly (zero subprocesses,
 * zero privilege requirements) every 3 seconds and diffs against the baseline
 * ports present at server startup so only newly-launched dev servers / OAuth
 * callbacks are reported for automatic SSH port forwarding.
 */

const fs = require('fs');

const POLL_INTERVAL_MS = 3000;
const MIN_AUTO_PORT = 1024;
const MAX_AUTO_PORT = 65535;
const IGNORED_PORTS = new Set([22, 53, 111, 631]);

function parseProcNetTcp(filePath) {
  const ports = new Set();
  let raw = '';
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return ports;
  }
  const lines = raw.split('\n');
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].trim().split(/\s+/);
    if (cols.length < 4) continue;
    // Column 3 (st) == '0A' means TCP_LISTEN
    if (cols[3] !== '0A') continue;
    const localAddr = cols[1] || '';
    const colon = localAddr.lastIndexOf(':');
    if (colon < 0) continue;
    const port = parseInt(localAddr.slice(colon + 1), 16);
    if (Number.isFinite(port) && port >= MIN_AUTO_PORT && port <= MAX_AUTO_PORT) {
      ports.add(port);
    }
  }
  return ports;
}

function readListeningPortsSync() {
  const ports = new Set();
  if (process.platform === 'linux') {
    for (const p of parseProcNetTcp('/proc/net/tcp')) ports.add(p);
    for (const p of parseProcNetTcp('/proc/net/tcp6')) ports.add(p);
  }
  return ports;
}

const LOOPBACK_URL_RE =
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d{2,5})\b/gi;

function extractLoopbackPortsFromText(text) {
  const found = [];
  if (!text || typeof text !== 'string') return found;
  // Strip ANSI escape codes first
  const clean = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  LOOPBACK_URL_RE.lastIndex = 0;
  let m;
  while ((m = LOOPBACK_URL_RE.exec(clean)) !== null) {
    const p = Number(m[1]);
    if (p >= MIN_AUTO_PORT && p <= MAX_AUTO_PORT && !IGNORED_PORTS.has(p)) {
      found.push(p);
    }
  }
  return found;
}

function createPortWatcher({ excludePort = 0, onChange } = {}) {
  const excluded = new Set(IGNORED_PORTS);
  if (excludePort) excluded.add(Number(excludePort));

  // Snapshot pre-existing system ports at startup so we never auto-forward old background daemons
  const baseline = readListeningPortsSync();
  const discovered = new Set();
  let timer = null;

  function emitDelta(added, removed) {
    if ((!added.length && !removed.length) || typeof onChange !== 'function') return;
    try {
      onChange({ added, removed });
    } catch {}
  }

  function poll() {
    if (process.platform !== 'linux') return;
    const current = readListeningPortsSync();
    const added = [];
    const removed = [];

    for (const p of current) {
      if (excluded.has(p) || baseline.has(p)) continue;
      if (!discovered.has(p)) {
        discovered.add(p);
        added.push(p);
      }
    }
    for (const p of Array.from(discovered)) {
      if (!current.has(p)) {
        discovered.delete(p);
        removed.push(p);
      }
    }
    emitDelta(added, removed);
  }

  // Fast path: when a terminal prints `http://localhost:5173`, verify/trigger immediately
  function notifyTerminalOutput(chunk) {
    const hinted = extractLoopbackPortsFromText(chunk);
    if (!hinted.length) return;
    const current = process.platform === 'linux' ? readListeningPortsSync() : null;
    const added = [];
    for (const p of hinted) {
      if (excluded.has(p) || discovered.has(p)) continue;
      if (current && !current.has(p)) continue;
      baseline.delete(p);
      discovered.add(p);
      added.push(p);
    }
    emitDelta(added, []);
  }

  function start() {
    if (timer || process.platform !== 'linux') return;
    timer = setInterval(poll, POLL_INTERVAL_MS);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    start,
    stop,
    poll,
    notifyTerminalOutput,
    getDiscovered: () => Array.from(discovered),
  };
}

module.exports = {
  createPortWatcher,
  parseProcNetTcp,
  extractLoopbackPortsFromText,
};
