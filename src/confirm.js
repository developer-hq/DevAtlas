/**
 * Imperative promise bridge for the in-app ConfirmDialog.
 *
 * Why not the native synchronous confirm / alert dialogs?
 * On Windows Electron, those modal dialogs corrupt
 * Chromium's Win32 focus routing (electron/electron#31917): after one is shown,
 * <input> / <textarea> elements can silently stop accepting keyboard input.
 * Everything in DevAtlas therefore goes through this async, DOM-rendered modal.
 *
 * Usage:
 *   if (await confirmDialog(t('...'))) { ... }
 */

let handler = null;

/**
 * Register the mounted ConfirmDialog renderer. Returns an unregister function
 * so a remounting dialog only clears its own handler.
 */
export function registerConfirmHandler(fn) {
  handler = fn;
  return () => {
    if (handler === fn) handler = null;
  };
}

/**
 * Ask the user to confirm an action.
 * Resolves `true` when confirmed, `false` when cancelled (or nobody is
 * listening yet). Safe fallback only if the dialog is not mounted.
 */
export function confirmDialog(message, options = {}) {
  if (typeof handler === 'function') {
    return handler({ message: String(message || ''), ...options });
  }
  // Safe fallback only if dialog not mounted yet.
  return Promise.resolve(false);
}
