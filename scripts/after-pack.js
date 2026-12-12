'use strict';

const fs = require('fs');
const path = require('path');

function findFilesByName(rootDir, targetName, results = []) {
  if (!fs.existsSync(rootDir)) return results;
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      findFilesByName(fullPath, targetName, results);
    } else if (entry.isFile() && entry.name === targetName) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * electron-builder afterPack hook:
 * On macOS, ensure every node-pty `spawn-helper` binary inside app.asar.unpacked
 * retains executable permissions (0o755) so PTY spawns never fail with EACCES.
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  const appOutDir = context.appOutDir;
  const helpers = findFilesByName(appOutDir, 'spawn-helper').filter((filePath) =>
    filePath.includes(path.join('app.asar.unpacked', 'node_modules', 'node-pty'))
  );

  for (const helperPath of helpers) {
    try {
      fs.chmodSync(helperPath, 0o755);
      console.log(`[after-pack] chmod 0755 ${helperPath}`);
    } catch (err) {
      console.warn(`[after-pack] Failed to chmod ${helperPath}: ${err.message}`);
    }
  }

  if (helpers.length === 0) {
    console.log('[after-pack] No node-pty spawn-helper binaries found under app.asar.unpacked');
  }
};
