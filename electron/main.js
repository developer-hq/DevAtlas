'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, Menu, dialog, ipcMain, screen, shell } = require('electron');
const { hydrateEnvironment } = require('./env');

// Hydrate login-shell PATH & locale before starting the backend server
hydrateEnvironment();

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

const DEFAULTS = {
  width: 1440,
  height: 920,
  minWidth: 1080,
  minHeight: 700,
  backgroundColor: '#0e1014',
};

let mainWindow = null;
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

function extractDirFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  const startIdx = app.isPackaged ? 1 : 2;
  for (let i = startIdx; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) continue;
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
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac
          ? [{ role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' }]
          : [{ role: 'delete' }, { type: 'separator' }, { role: 'selectAll' }]),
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

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function registerIpcHandlers() {
  ipcMain.on('devatlas:get-version', (event) => {
    event.returnValue = app.getVersion();
  });

  ipcMain.handle('devatlas:pick-directory', async (_event, opts = {}) => {
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const result = await dialog.showOpenDialog(win, {
      title: opts.title || 'Select Workspace Folder',
      defaultPath: opts.defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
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
}

function createMainWindow(targetUrl) {
  const state = loadWindowState();
  const icon = resolveAppIcon();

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
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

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
    registerIpcHandlers();
    buildAppMenu();

    const isDev = !app.isPackaged && process.env.DEVATLAS_ELECTRON_DEV === '1';
    const initialRoot = extractDirFromArgv(process.argv) || process.env.DEVATLAS_PROJECT || undefined;

    const { startServer } = require('../server/index');
    srv = await startServer({
      port: Number(process.env.PORT) || 5178,
      autoPort: true,
      host: '127.0.0.1',
      prod: !isDev,
      isDesktop: true,
      initialRoot,
      onFocusRequest: focusMainWindow,
    });

    const targetUrl = isDev && process.env.DEVATLAS_VITE_URL ? process.env.DEVATLAS_VITE_URL : srv.url;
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
