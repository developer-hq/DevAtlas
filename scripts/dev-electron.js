'use strict';

const path = require('path');
const { spawn } = require('child_process');

let electronBinary;
try {
  electronBinary = require('electron');
} catch {
  console.error('[electron:dev] "electron" is not installed. Run `npm install` first.');
  process.exit(1);
}

const projectRoot = path.resolve(__dirname, '..');
const args = ['.', ...process.argv.slice(2)];

const child = spawn(electronBinary, args, {
  cwd: projectRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    DEVATLAS_ELECTRON_DEV: '1',
  },
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
