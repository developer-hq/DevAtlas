'use strict';

const { spawn } = require('child_process');

// 只允许安装这三个 AI CLI；任何其它输入都会被静默丢弃，避免任意命令执行。
const ALLOWED_CLIS = ['claude', 'agy', 'codex'];
const MAX_LOG_BYTES = 64 * 1024;
const LOG_THROTTLE_MS = 200;

function getInstallSpec(id) {
  const isWin = process.platform === 'win32';

  if (id === 'claude') {
    return isWin
      ? {
          command: 'npm',
          args: ['install', '-g', '@anthropic-ai/claude-code'],
          shell: true,
          display: 'npm i -g @anthropic-ai/claude-code',
        }
      : {
          command: 'bash',
          args: ['-lc', 'curl -fsSL https://claude.ai/install.sh | bash'],
          shell: false,
          display: 'curl -fsSL https://claude.ai/install.sh | bash',
        };
  }

  if (id === 'agy') {
    return isWin
      ? {
          command: 'powershell.exe',
          args: [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            'irm https://antigravity.google/cli/install.ps1 | iex',
          ],
          shell: false,
          display: 'irm https://antigravity.google/cli/install.ps1 | iex',
        }
      : {
          command: 'bash',
          args: ['-lc', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'],
          shell: false,
          display: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
        };
  }

  // codex
  return {
    command: 'npm',
    args: ['install', '-g', '@openai/codex'],
    shell: isWin,
    display: 'npm i -g @openai/codex',
  };
}

function createCliInstaller({ registry, store, broadcast } = {}) {
  const job = {
    running: false,
    clis: [],
    current: null,
    results: {},
    logs: '',
    startedAt: null,
    finishedAt: null,
  };

  let throttleTimer = null;
  let lastEmitAt = 0;

  function getStatus() {
    return {
      running: job.running,
      clis: job.clis.slice(),
      current: job.current,
      results: Object.fromEntries(
        Object.entries(job.results).map(([id, value]) => [id, { ...value }])
      ),
      logs: job.logs,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
    };
  }

  function safeBroadcast() {
    if (typeof broadcast !== 'function') return;
    try {
      broadcast({ type: 'cli-install', job: getStatus() });
    } catch {
      // 广播失败不应影响安装流程本身。
    }
  }

  // 状态切换立即广播；日志增量按 ~200ms 节流，避免刷屏。
  function emit(force = false) {
    if (force) {
      if (throttleTimer) {
        clearTimeout(throttleTimer);
        throttleTimer = null;
      }
      lastEmitAt = Date.now();
      safeBroadcast();
      return;
    }
    const now = Date.now();
    const elapsed = now - lastEmitAt;
    if (elapsed >= LOG_THROTTLE_MS) {
      lastEmitAt = now;
      safeBroadcast();
      return;
    }
    if (throttleTimer) return;
    throttleTimer = setTimeout(() => {
      throttleTimer = null;
      lastEmitAt = Date.now();
      safeBroadcast();
    }, LOG_THROTTLE_MS - elapsed);
    if (typeof throttleTimer.unref === 'function') throttleTimer.unref();
  }

  function appendLog(text) {
    if (!text) return;
    job.logs += text;
    if (job.logs.length > MAX_LOG_BYTES) {
      job.logs = job.logs.slice(job.logs.length - MAX_LOG_BYTES);
    }
    emit(false);
  }

  function runOne(id) {
    const spec = getInstallSpec(id);
    job.current = id;
    job.results[id] = { status: 'running', code: null, error: null };
    appendLog(`\n=== Installing ${id} ===\n$ ${spec.display}\n`);
    emit(true);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        job.results[id] = result;
        job.current = null;
        emit(true);
        resolve(result);
      };

      let child;
      try {
        child = spawn(spec.command, spec.args, {
          shell: spec.shell,
          windowsHide: true,
        });
      } catch (error) {
        appendLog(`\n[${id}] failed to start: ${error.message}\n`);
        finish({ status: 'error', code: null, error: error.message });
        return;
      }

      child.stdout?.on('data', (chunk) => appendLog(chunk.toString()));
      child.stderr?.on('data', (chunk) => appendLog(chunk.toString()));

      child.on('error', (error) => {
        appendLog(`\n[${id}] error: ${error.message}\n`);
        finish({ status: 'error', code: null, error: error.message });
      });

      child.on('close', (code) => {
        const ok = code === 0;
        appendLog(`\n[${id}] ${ok ? 'completed successfully' : `exited with code ${code}`}\n`);
        finish({
          status: ok ? 'ok' : 'error',
          code: typeof code === 'number' ? code : null,
          error: ok ? null : `exit code ${code}`,
        });
      });
    });
  }

  function refreshDetectedClis() {
    try {
      if (!registry || typeof registry.detectAll !== 'function') return;
      const state = store && typeof store.get === 'function' ? store.get() : {};
      registry.detectAll(state.settings || {}, {
        recheck: true,
        projectRoot: state.project?.root || '',
      });
    } catch (error) {
      console.error('[cli-installer] refresh detection failed:', error.message);
    }
  }

  function finalize() {
    job.running = false;
    job.current = null;
    job.finishedAt = new Date().toISOString();
    refreshDetectedClis();
    emit(true);
  }

  function startInstall(requestedIds) {
    const requested = Array.isArray(requestedIds) ? requestedIds : [];
    const clis = [];
    for (const raw of requested) {
      const id = String(raw == null ? '' : raw)
        .trim()
        .toLowerCase();
      if (ALLOWED_CLIS.includes(id) && !clis.includes(id)) clis.push(id);
    }

    if (clis.length === 0) {
      throw new Error('No valid CLI selected');
    }
    if (job.running) {
      return { ok: false, error: 'Installation already in progress', job: getStatus() };
    }

    job.running = true;
    job.clis = clis;
    job.current = null;
    job.results = {};
    job.logs = '';
    job.startedAt = new Date().toISOString();
    job.finishedAt = null;
    emit(true);

    // 顺序安装；HTTP 响应立即返回，进度通过 WebSocket 推送。
    const run = (async () => {
      for (const id of clis) {
        await runOne(id);
      }
    })();

    run
      .then(() => finalize())
      .catch((error) => {
        appendLog(`\n[installer] aborted: ${error.message}\n`);
        finalize();
      });

    return { ok: true, job: getStatus() };
  }

  return { startInstall, getStatus, ALLOWED_CLIS };
}

module.exports = { createCliInstaller, ALLOWED_CLIS };
