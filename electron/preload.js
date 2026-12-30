'use strict';

const { contextBridge, ipcRenderer } = require('electron');

let appVersion = '1.0.0';
try {
  const ver = ipcRenderer.sendSync('devatlas:get-version');
  if (typeof ver === 'string' && ver.trim()) {
    appVersion = ver.trim();
  }
} catch {
  // Fallback to default version string if main handler unavailable
}

contextBridge.exposeInMainWorld('devatlasDesktop', {
  isDesktop: true,
  platform: process.platform,
  appVersion,
  hasCustomTitlebar: process.platform === 'win32' || process.platform === 'darwin',
  popupMenu: (pos = {}) => ipcRenderer.invoke('devatlas:popup-menu', pos || {}),
  pickDirectory: (opts = {}) => ipcRenderer.invoke('devatlas:pick-directory', opts || {}),
  openNewWindow: (opts = {}) => ipcRenderer.invoke('devatlas:open-new-window', opts || {}),
  openPath: (dirPath) => ipcRenderer.invoke('devatlas:open-path', dirPath),
  setTitle: (title) => {
    if (typeof title === 'string' && title.trim()) {
      ipcRenderer.send('devatlas:set-title', title.trim());
    }
  },
  onMenuAction: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_event, action) => {
      try {
        cb(action);
      } catch (err) {
        console.error('[devatlasDesktop] menu action callback error:', err);
      }
    };
    ipcRenderer.on('devatlas:menu-action', listener);
    return () => {
      ipcRenderer.removeListener('devatlas:menu-action', listener);
    };
  },
});
