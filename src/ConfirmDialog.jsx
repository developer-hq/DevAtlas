import React, { useCallback, useEffect, useRef, useState } from 'react';
import { registerConfirmHandler } from './confirm.js';
import { useI18n } from './i18n.js';

/**
 * Single global confirm dialog. Mount once at the App root.
 *
 * `confirmDialog(message, options)` pushes a request into a FIFO queue; the
 * first pending request renders as an obsidian modal (z-index 460) above every
 * other surface. Supports Escape (cancel), Enter (confirm), backdrop click
 * (cancel) and auto-focuses the confirm button on open.
 *
 * The keydown listener is registered in the capture phase and stops
 * propagation, so the global app-level Escape handler does not also fire while
 * a confirm is open.
 */
export default function ConfirmDialog() {
  const { t } = useI18n();
  const [queue, setQueue] = useState([]);
  const okRef = useRef(null);
  const currentRef = useRef(null);
  const queueRef = useRef([]);
  const current = queue[0] || null;
  currentRef.current = current;
  queueRef.current = queue;

  // Queue every confirmDialog() call; the promise resolves when its turn ends.
  useEffect(() => {
    const unregister = registerConfirmHandler(
      (request) =>
        new Promise((resolve) => {
          setQueue((previous) => [
            ...previous,
            {
              key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              message: request.message,
              title: request.title,
              confirmText: request.confirmText,
              cancelText: request.cancelText,
              danger: Boolean(request.danger),
              resolve,
            },
          ]);
        })
    );
    return () => {
      unregister();
      // Never leave callers awaiting a dialog that can no longer be rendered.
      for (const request of queueRef.current) {
        try {
          request.resolve(false);
        } catch {}
      }
      queueRef.current = [];
    };
  }, []);

  const settle = useCallback((value) => {
    const request = currentRef.current;
    if (!request) return;
    currentRef.current = null;
    setQueue((previous) => previous.slice(1));
    try {
      request.resolve(value);
    } catch {}
  }, []);

  useEffect(() => {
    if (!current) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        settle(false);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        settle(true);
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [current, settle]);

  // Focus the confirm button whenever a new request reaches the front.
  useEffect(() => {
    if (!current) return undefined;
    const id = window.requestAnimationFrame(() => okRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [current?.key]);

  if (!current) return null;

  const title = current.title || t('confirm.title');
  const cancelText = current.cancelText || t('common.cancel');
  const confirmText = current.confirmText || t('confirm.ok');

  return (
    <div
      className="modal-backdrop confirm-backdrop"
      onMouseDown={() => settle(false)}
    >
      <div
        className={`modal confirm-modal ${current.danger ? 'is-danger' : ''}`}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <span className="modal-kicker">
              {current.danger ? 'DEVATLAS · DANGER' : 'DEVATLAS · CONFIRM'}
            </span>
            <h2>{title}</h2>
          </div>
          <button className="icon-btn" type="button" onClick={() => settle(false)} title={cancelText}>
            ✕
          </button>
        </header>
        <div className="modal-body confirm-body">
          <p>{current.message}</p>
        </div>
        <footer className="modal-foot">
          <button className="btn" type="button" onClick={() => settle(false)}>
            {cancelText}
          </button>
          <button
            ref={okRef}
            className={`btn ${current.danger ? 'danger' : 'primary'}`}
            type="button"
            onClick={() => settle(true)}
          >
            {confirmText}
          </button>
        </footer>
      </div>
    </div>
  );
}
