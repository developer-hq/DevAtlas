'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeImage, nativeTheme, screen, shell } = require('electron');
const { hydrateEnvironment } = require('./env');

// Hydrate login-shell PATH & locale before starting the backend server
hydrateEnvironment();

// Guard against transient non-fatal stream/socket errors (e.g. EPERM on rotated log
// files or EPIPE/ECONNRESET on SSH tunnels) crashing the Electron main process.
process.on('uncaughtException', (err) => {
  const code = err && err.code;
  if (['EPERM', 'ENOENT', 'EBUSY', 'EPIPE', 'ECONNRESET', 'ECONNABORTED'].includes(code)) {
    console.error('[DevAtlas] Non-fatal main process I/O error:', err.message);
    return;
  }
  console.error('[DevAtlas] Uncaught exception:', err);
});

// Multi-window support (VS Code style): each DevAtlas window runs its own isolated
// backend server on an auto-assigned port so users can keep multiple local projects
// and SSH remote servers open side-by-side simultaneously.

const DEFAULTS = {
  width: 1440,
  height: 920,
  minWidth: 1080,
  minHeight: 700,
  backgroundColor: '#090c12',
};

let mainWindow = null;
let appMenu = null;
let srv = null;
let isQuitting = false;
let quitConfirmed = false;
let serverShutDown = false;
let saveBoundsTimer = null;

function getDevAtlasHome() {
  return process.env.DEVATLAS_HOME || path.join(os.homedir(), '.devatlas');
}

function getWindowStatePath() {
  return path.join(getDevAtlasHome(), 'window-state.json');
}

function extractFlagValue(argv, flag) {
  if (!Array.isArray(argv)) return '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] || '');
    if (arg === flag && argv[i + 1]) return String(argv[i + 1]);
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
  }
  return '';
}

function extractDirFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  const flagged = extractFlagValue(argv, '--project');
  if (flagged) {
    try {
      const resolved = path.resolve(flagged);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) return resolved;
    } catch {}
  }
  const startIdx = app.isPackaged ? 1 : 2;
  for (let i = startIdx; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) {
      if (['--project', '--ssh-json', '--offset-x', '--offset-y'].includes(arg)) i += 1;
      continue;
    }
    try {
      const resolved = path.resolve(arg);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        return resolved;
      }
    } catch {
      // ignore invalid path args
    }
  }
  return null;
}

function spawnNewWindow(opts = {}) {
  const args = app.isPackaged ? [] : [app.getAppPath()];
  args.push('--new-window');
  if (opts.projectRoot && typeof opts.projectRoot === 'string') {
    args.push('--project', opts.projectRoot);
  }
  if (opts.ssh && typeof opts.ssh === 'object') {
    try {
      const encoded = Buffer.from(JSON.stringify(opts.ssh), 'utf8').toString('base64url');
      args.push('--ssh-json', encoded);
    } catch {}
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      const bounds = mainWindow.getNormalBounds();
      args.push('--offset-x', String(bounds.x + 36), '--offset-y', String(bounds.y + 36));
    } catch {}
  }
  const env = { ...process.env };
  // Clear fixed PORT & DEVATLAS_PROJECT so the new window auto-picks a free port & target workspace.
  delete env.PORT;
  delete env.DEVATLAS_PROJECT;
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    env,
  });
  child.unref();
  return { ok: true, pid: child.pid };
}

function resolveAppIcon() {
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidates = [
    path.join(__dirname, '..', 'build', iconFile),
    path.join(process.resourcesPath || '', iconFile),
  ];
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }
  return undefined;
}

function isRectVisibleOnAnyDisplay(bounds) {
  if (typeof bounds.x !== 'number' || typeof bounds.y !== 'number') return false;
  const displays = screen.getAllDisplays();
  return displays.some((display) => {
    const area = display.workArea;
    return (
      bounds.x < area.x + area.width - 80 &&
      bounds.x + bounds.width > area.x + 80 &&
      bounds.y < area.y + area.height - 80 &&
      bounds.y + bounds.height > area.y + 40
    );
  });
}

function loadWindowState() {
  const fallback = {
    width: DEFAULTS.width,
    height: DEFAULTS.height,
    isMaximized: false,
  };
  try {
    const raw = fs.readFileSync(getWindowStatePath(), 'utf8');
    const parsed = JSON.parse(raw);
    const width = Math.max(DEFAULTS.minWidth, Number(parsed.width) || DEFAULTS.width);
    const height = Math.max(DEFAULTS.minHeight, Number(parsed.height) || DEFAULTS.height);
    const state = {
      width,
      height,
      isMaximized: Boolean(parsed.isMaximized),
    };
    if (
      typeof parsed.x === 'number' &&
      typeof parsed.y === 'number' &&
      isRectVisibleOnAnyDisplay({ x: parsed.x, y: parsed.y, width, height })
    ) {
      state.x = parsed.x;
      state.y = parsed.y;
    }
    return state;
  } catch {
    return fallback;
  }
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const isMaximized = win.isMaximized();
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    const statePath = getWindowStatePath();
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(
      statePath,
      JSON.stringify(
        {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          isMaximized,
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // Non-fatal if window state cannot be persisted
  }
}

function scheduleSaveWindowState(win) {
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    saveBoundsTimer = null;
    saveWindowState(win);
  }, 250);
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function sendMenuAction(action) {
  focusMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('devatlas:menu-action', action);
  }
}

function confirmQuitIfRunning() {
  if (quitConfirmed || !srv || typeof srv.getRunningCount !== 'function') {
    return true;
  }
  const runningCount = Number(srv.getRunningCount() || 0);
  if (runningCount <= 0) {
    quitConfirmed = true;
    return true;
  }
  const choice = dialog.showMessageBoxSync(mainWindow || undefined, {
    type: 'warning',
    buttons: ['Cancel', 'Stop Terminals & Quit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'DevAtlas',
    message: `${runningCount} terminal${runningCount === 1 ? ' is' : 's are'} still running.`,
    detail: 'Quitting DevAtlas will stop all running CLI terminals in the current workspace.',
  });
  if (choice === 1) {
    quitConfirmed = true;
    return true;
  }
  return false;
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin';

  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'Workspace',
      submenu: [
        {
          label: 'New Window',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => spawnNewWindow({}),
        },
        { type: 'separator' },
        {
          label: 'Open Workspace Folder…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuAction('open-workspace'),
        },
        {
          label: 'Workspace Manager…',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => sendMenuAction('manage-workspaces'),
        },
        {
          label: 'Migrate Workspace…',
          click: () => sendMenuAction('migrate-workspace'),
        },
        {
          label: 'Install AI CLIs (CC / AGY / Codex)…',
          click: () => sendMenuAction('install-clis'),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo', registerAccelerator: isMac },
        { role: 'redo', registerAccelerator: isMac },
        { type: 'separator' },
        { role: 'cut', registerAccelerator: isMac },
        { role: 'copy', registerAccelerator: isMac },
        { role: 'paste', registerAccelerator: isMac },
        ...(isMac
          ? [{ role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' }]
          : [
              { role: 'delete', registerAccelerator: false },
              { type: 'separator' },
              { role: 'selectAll', registerAccelerator: false },
            ]),
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        ...(isMac
          ? [{ role: 'zoom' }, { type: 'separator' }, { role: 'front' }]
          : [{ role: 'close' }]),
      ],
    },
  ];

  appMenu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(appMenu);
}

function registerIpcHandlers() {
  ipcMain.on('devatlas:get-version', (event) => {
    event.returnValue = app.getVersion();
  });

  ipcMain.handle('devatlas:read-clipboard', () => {
    try {
      const text = clipboard.readText() || '';
      let imagePngBase64 = '';
      try {
        const img = clipboard.readImage();
        if (img && !img.isEmpty()) {
          const buf = img.toPNG();
          if (buf && buf.length > 0 && buf.length <= 20 * 1024 * 1024) {
            imagePngBase64 = buf.toString('base64');
          }
        }
      } catch {}
      return { ok: true, text, imagePngBase64 };
    } catch (err) {
      return { ok: false, text: '', imagePngBase64: '', error: err?.message || String(err) };
    }
  });

  ipcMain.handle('devatlas:write-clipboard', (_event, text) => {
    try {
      clipboard.writeText(String(text ?? ''));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('devatlas:pick-directory', async (_event, opts = {}) => {
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const result = await dialog.showOpenDialog(win, {
      title: opts.title || 'Select Workspace Folder',
      defaultPath: opts.defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    // Windows occasionally leaves the renderer without keyboard focus after a
    // native OS dialog closes, which makes inputs inside modals untypable.
    if (win && !win.isDestroyed()) {
      win.focus();
      if (win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.focus();
      }
    }
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('devatlas:open-new-window', async (_event, opts = {}) => {
    try {
      return spawnNewWindow(opts || {});
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  // Native OS drag-out download (works for both local AND SSH remote files via local gateway)
  ipcMain.handle('devatlas:start-file-drag', async (event, opts = {}) => {
    const rawUrl = String(opts?.url || '').trim();
    const rawName = path.basename(String(opts?.filename || 'download.bin').trim()) || 'download.bin';
    const safeName = rawName.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
    if (!rawUrl || !/^http:\/\/127\.0\.0\.1:\d+\/api\/files\/raw\?/i.test(rawUrl)) {
      return { ok: false, error: '无效的拖出文件地址' };
    }
    const MAX_DRAG_BYTES = 50 * 1024 * 1024; // 50 MB safety cap
    const dragDir = path.join(os.tmpdir(), 'devatlas-drag', crypto.randomBytes(4).toString('hex'));
    const destPath = path.join(dragDir, safeName);
    try {
      fs.mkdirSync(dragDir, { recursive: true });
      await new Promise((resolve, reject) => {
        const req = http.get(rawUrl, (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            reject(new Error(`拉取文件失败 (HTTP ${res.statusCode})`));
            return;
          }
          const len = Number(res.headers['content-length'] || 0);
          if (len > MAX_DRAG_BYTES) {
            res.destroy();
            reject(new Error('文件超过 50 MB 拖出上限，请使用直接下载'));
            return;
          }
          let total = 0;
          const out = fs.createWriteStream(destPath);
          out.on('error', reject);
          res.on('data', (chunk) => {
            total += chunk.length;
            if (total > MAX_DRAG_BYTES) {
              req.destroy();
              out.destroy();
              reject(new Error('文件超过 50 MB 拖出上限，请使用直接下载'));
            }
          });
          res.on('error', reject);
          res.pipe(out);
          out.on('finish', resolve);
        });
        req.on('error', reject);
      });

      let icon = nativeImage.createEmpty();
      const iconPath = resolveAppIcon();
      if (iconPath) {
        try {
          const loaded = nativeImage.createFromPath(iconPath);
          if (!loaded.isEmpty()) icon = loaded.resize({ width: 32, height: 32 });
        } catch {}
      }
      event.sender.startDrag({ file: destPath, icon });
      // Clean up temporary drag file after 5 minutes
      const timer = setTimeout(() => {
        try {
          fs.rmSync(dragDir, { recursive: true, force: true });
        } catch {}
      }, 5 * 60 * 1000);
      if (typeof timer.unref === 'function') timer.unref();
      return { ok: true, file: destPath };
    } catch (err) {
      try {
        fs.rmSync(dragDir, { recursive: true, force: true });
      } catch {}
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('devatlas:open-path', async (_event, dirPath) => {
    if (!dirPath) return { ok: false, error: 'Path is required' };
    try {
      const err = await shell.openPath(String(dirPath));
      return err ? { ok: false, error: err } : { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.on('devatlas:set-title', (_event, title) => {
    if (mainWindow && !mainWindow.isDestroyed() && typeof title === 'string' && title.trim()) {
      mainWindow.setTitle(title.trim());
    }
  });

  // Pop up the application menu at the requested screen position (custom titlebar).
  ipcMain.handle('devatlas:popup-menu', (_event, pos = {}) => {
    if (appMenu && mainWindow && !mainWindow.isDestroyed()) {
      try {
        appMenu.popup({
          window: mainWindow,
          x: typeof pos?.x === 'number' ? Math.round(pos.x) : undefined,
          y: typeof pos?.y === 'number' ? Math.round(pos.y) : undefined,
        });
      } catch (err) {
        console.error('[DevAtlas] Failed to popup application menu:', err);
      }
    }
    return { ok: true };
  });
}

function createMainWindow(targetUrl) {
  const state = loadWindowState();
  const offX = Number(extractFlagValue(process.argv, '--offset-x'));
  const offY = Number(extractFlagValue(process.argv, '--offset-y'));
  if (
    Number.isFinite(offX) &&
    Number.isFinite(offY) &&
    isRectVisibleOnAnyDisplay({ x: offX, y: offY, width: state.width, height: state.height })
  ) {
    state.x = offX;
    state.y = offY;
    state.isMaximized = false;
  }
  const icon = resolveAppIcon();
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  // Integrated titlebar palette — must match `.topbar` in src/styles.css exactly.
  const TITLEBAR_BG = '#090c12';
  const SYMBOL_FOCUSED = '#9fb0cc';
  const SYMBOL_BLURRED = '#58677e';
  // `.topbar` is 52px tall including its 1px bottom border; letting the native
  // overlay stop 1px short keeps that divider crisp under the Min/Max/Close buttons.
  const TITLEBAR_HEIGHT = 51;

  const win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: DEFAULTS.minWidth,
    minHeight: DEFAULTS.minHeight,
    backgroundColor: DEFAULTS.backgroundColor,
    title: 'DevAtlas',
    icon,
    show: false,
    autoHideMenuBar: !isMac,
    ...(isWin
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: TITLEBAR_BG,
            symbolColor: SYMBOL_FOCUSED,
            height: TITLEBAR_HEIGHT,
          },
        }
      : {}),
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 14, y: 19 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Hide the stark native Win32 menu bar; accelerators still work via the
  // application menu that is popped up from the in-app hamburger button.
  if (!isMac) {
    win.setAutoHideMenuBar(true);
    win.setMenuBarVisibility(false);
  }

  // Dim the native caption buttons when the window loses focus.
  if (isWin && typeof win.setTitleBarOverlay === 'function') {
    win.on('focus', () => {
      try {
        win.setTitleBarOverlay({
          color: TITLEBAR_BG,
          symbolColor: SYMBOL_FOCUSED,
          height: TITLEBAR_HEIGHT,
        });
      } catch {
        // Overlay may be unavailable on older Windows builds
      }
      // Returning from an OS dialog / other window must re-arm renderer
      // keyboard focus, otherwise modal inputs can silently stop accepting keys.
      if (win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.focus();
      }
    });
    win.on('blur', () => {
      try {
        win.setTitleBarOverlay({
          color: TITLEBAR_BG,
          symbolColor: SYMBOL_BLURRED,
          height: TITLEBAR_HEIGHT,
        });
      } catch {
        // Overlay may be unavailable on older Windows builds
      }
    });
  }

  win.once('ready-to-show', () => {
    if (state.isMaximized) {
      win.maximize();
    }
    win.show();
    win.focus();
  });

  win.on('resize', () => scheduleSaveWindowState(win));
  win.on('move', () => scheduleSaveWindowState(win));
  win.on('maximize', () => scheduleSaveWindowState(win));
  win.on('unmaximize', () => scheduleSaveWindowState(win));

  win.on('close', (event) => {
    saveWindowState(win);
    const shouldPromptOnClose = process.platform !== 'darwin' || isQuitting;
    if (shouldPromptOnClose && !confirmQuitIfRunning()) {
      event.preventDefault();
      isQuitting = false;
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  // Open external links in the user's default browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  // Native right-click context menu fallback (enables right-click Copy / Paste / Select All
  // inside PDF viewers, HTML preview iframes, images, and any selectable content).
  win.webContents.on('context-menu', (_event, params) => {
    const items = [];
    const hasSelection = Boolean(params.selectionText && params.selectionText.trim());
    if (params.isEditable) {
      items.push(
        { label: '剪切 (Cut)', role: 'cut', enabled: params.editFlags.canCut },
        { label: '复制 (Copy)', role: 'copy', enabled: params.editFlags.canCopy },
        { label: '粘贴 (Paste)', role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { label: '全选 (Select All)', role: 'selectAll', enabled: params.editFlags.canSelectAll }
      );
    } else {
      if (hasSelection || params.editFlags.canCopy) {
        items.push({ label: '复制 (Copy)', role: 'copy' });
      }
      if (params.mediaType === 'image' && params.srcURL) {
        items.push({
          label: '复制图片 (Copy Image)',
          click: () => {
            try {
              win.webContents.copyImageAt(params.x, params.y);
            } catch {}
          },
        });
      }
      if (params.linkURL) {
        items.push({
          label: '复制链接 (Copy Link)',
          click: () => {
            try {
              clipboard.writeText(params.linkURL);
            } catch {}
          },
        });
      }
      if (items.length > 0) items.push({ type: 'separator' });
      items.push({ label: '全选 (Select All)', role: 'selectAll' });
    }
    if (items.length > 0) {
      Menu.buildFromTemplate(items).popup({ window: win });
    }
  });

  let allowedOrigin = '';
  try {
    allowedOrigin = new URL(targetUrl).origin;
  } catch {
    allowedOrigin = '';
  }

  win.webContents.on('will-navigate', (event, navUrl) => {
    if (!allowedOrigin) return;
    try {
      const parsed = new URL(navUrl);
      if (parsed.origin !== allowedOrigin && /^https?:$/i.test(parsed.protocol)) {
        event.preventDefault();
        shell.openExternal(navUrl).catch(() => {});
      }
    } catch {
      // ignore malformed URL
    }
  });

  win.loadURL(targetUrl);
  mainWindow = win;
  return win;
}

app.on('second-instance', async (_event, argv) => {
  focusMainWindow();
  const dir = extractDirFromArgv(argv);
  if (dir && srv && typeof srv.openWorkspace === 'function') {
    try {
      await srv.openWorkspace(dir);
    } catch (err) {
      console.error('[DevAtlas] Failed to open workspace from second instance:', err);
    }
  }
});

app.on('before-quit', async (event) => {
  if (serverShutDown) return;
  isQuitting = true;

  if (!confirmQuitIfRunning()) {
    event.preventDefault();
    isQuitting = false;
    return;
  }

  event.preventDefault();
  serverShutDown = true;
  try {
    if (srv && typeof srv.shutdown === 'function') {
      await srv.shutdown();
    }
  } catch (err) {
    console.error('[DevAtlas] Error during server shutdown:', err);
  }
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && srv) {
    const isDev = !app.isPackaged && process.env.DEVATLAS_ELECTRON_DEV === '1';
    const targetUrl = isDev && process.env.DEVATLAS_VITE_URL ? process.env.DEVATLAS_VITE_URL : srv.url;
    createMainWindow(targetUrl);
  } else {
    focusMainWindow();
  }
});

app.whenReady().then(async () => {
  try {
    // Re-assert dark chrome once the app is ready (harmless if already set).
    nativeTheme.themeSource = 'dark';
    registerIpcHandlers();
    buildAppMenu();

    const isDev = !app.isPackaged && process.env.DEVATLAS_ELECTRON_DEV === '1';
    const initialRoot = extractDirFromArgv(process.argv) || process.env.DEVATLAS_PROJECT || undefined;
    const sshBootB64 = extractFlagValue(process.argv, '--ssh-json');

    const { startServer } = require('../server/index');
    srv = await startServer({
      port: Number(process.env.PORT) || 5178,
      autoPort: true,
      host: '127.0.0.1',
      prod: !isDev,
      isDesktop: true,
      initialRoot,
      onFocusRequest: focusMainWindow,
      onNewWindow: (opts) => spawnNewWindow(opts || {}),
      onOpenPath: async (filePath) => {
        const err = await shell.openPath(String(filePath));
        if (err) throw new Error(err);
      },
      onRevealPath: (filePath) => {
        shell.showItemInFolder(String(filePath));
      },
      onOpenExternal: async (url) => {
        await shell.openExternal(String(url));
      },
    });

    const baseUrl = isDev && process.env.DEVATLAS_VITE_URL ? process.env.DEVATLAS_VITE_URL : srv.url;
    const targetUrl = sshBootB64 ? `${baseUrl}/?autoSsh=${encodeURIComponent(sshBootB64)}` : baseUrl;
    createMainWindow(targetUrl);
  } catch (err) {
    console.error('[DevAtlas] Failed to start desktop app:', err);
    dialog.showErrorBox(
      'DevAtlas Startup Error',
      `Failed to start the local DevAtlas backend:\n\n${err && err.stack ? err.stack : String(err)}`
    );
    app.quit();
  }
});
