import React, { useEffect, useRef, useState } from 'react';
import { formatActivity } from './status.js';
import { useI18n } from './i18n.js';
import { notifCli } from './NotificationPanel.jsx';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';

const SECTION_KEYS = ['first', 'last', 'result'];

function contentOf(notification, key, noRecord) {
  if (!notification) return noRecord;
  const value =
    key === 'first'
      ? notification.firstUserPrompt
      : key === 'last'
        ? notification.lastUserPrompt
        : notification.assistantResult;
  return value && String(value).trim() ? String(value) : noRecord;
}

function previewOf(value, noRecord) {
  const flat = String(value || '').replace(/\s+/g, ' ').trim();
  if (!flat) return noRecord;
  return flat.length > 46 ? `${flat.slice(0, 46)}…` : flat;
}

// 优先 Clipboard API，非安全上下文时降级到 textarea + execCommand。
async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 权限被拒，继续降级。
    }
  }
  let area = null;
  try {
    area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    area.setSelectionRange(0, area.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    if (area && area.parentNode) area.parentNode.removeChild(area);
  }
}

export default function NotificationModal({ notification, onClose, onOpen }) {
  const { t, lang } = useI18n();
  const [expanded, setExpanded] = useState({ first: false, last: false, result: false });
  const [copied, setCopied] = useState(null);
  const copyTimer = useRef(null);

  const sections = [
    { key: 'first', title: t('notif.modal.firstPrompt'), hint: '1' },
    { key: 'last', title: t('notif.modal.lastInput'), hint: '2' },
    { key: 'result', title: t('notif.modal.result'), hint: '3' },
  ];
  const noRecord = t('notif.modal.noRecord');

  // 切换通知时全部折叠，避免上一个通知的展开状态串到新通知上。
  useEffect(() => {
    setExpanded({ first: false, last: false, result: false });
    setCopied(null);
    window.clearTimeout(copyTimer.current);
  }, [notification?.id]);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  useEffect(() => {
    if (!notification) return undefined;
    const onKey = (event) => {
      const target = event.target;
      if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose?.();
        return;
      }
      if (
        event.key === 'Enter' ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o')
      ) {
        event.preventDefault();
        onOpen?.(notification);
        return;
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey && /^[1-3]$/.test(event.key)) {
        event.preventDefault();
        const key = SECTION_KEYS[Number(event.key) - 1];
        setExpanded((previous) => ({ ...previous, [key]: !previous[key] }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [notification, onClose, onOpen]);

  if (!notification) return null;

  const cli = notifCli(notification, lang);

  const toggleSection = (key) => {
    setExpanded((previous) => ({ ...previous, [key]: !previous[key] }));
  };

  const copySection = async (key, text) => {
    const ok = await copyText(text);
    if (!ok) return;
    setCopied(key);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(null), 1600);
  };

  return (
    <div className="modal-backdrop notif-backdrop" onMouseDown={onClose}>
      <div
        className="modal notif-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('notif.modal.title')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head notif-modal-head">
          <div className="notif-modal-title">
            <div className="notif-modal-badges">
              <span className={`conv-cli-badge cli-${cli.id}`} title={cli.label}>
                {cli.short}
              </span>
              <span className="notif-modal-path">
                {notification.nodeTitle || t('notif.group')} / {notification.convTitle || t('notif.chat')}
              </span>
            </div>
            <span className="notif-modal-time">{formatActivity(notification.createdAt)}</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title={t('notif.modal.close')}>
            ✕
          </button>
        </header>

        <div className="modal-body notif-modal-body">
          {sections.map((section) => {
            const content = contentOf(notification, section.key, noRecord);
            const isOpen = !!expanded[section.key];
            return (
              <div key={section.key} className={`notif-acc ${isOpen ? 'is-open' : ''}`}>
                <button
                  type="button"
                  className="notif-acc-head"
                  onClick={() => toggleSection(section.key)}
                  aria-expanded={isOpen}
                  title={isOpen ? t('notif.modal.collapse') : t('notif.modal.expand')}
                >
                  <span className="notif-acc-plus" aria-hidden="true">
                    {isOpen ? '−' : '+'}
                  </span>
                  <span className="notif-acc-title">{section.title}</span>
                  {!isOpen && <span className="notif-acc-preview">{previewOf(content, noRecord)}</span>}
                  <span className="notif-acc-key">{section.hint}</span>
                </button>
                {isOpen && (
                  <div className="notif-acc-body">
                    <button
                      type="button"
                      className={`notif-acc-copy ${copied === section.key ? 'is-copied' : ''}`}
                      onClick={() => copySection(section.key, content)}
                      title={t('notif.modal.copySection')}
                    >
                      {copied === section.key ? t('notif.modal.copied') : t('notif.modal.copy')}
                    </button>
                    <pre className="notif-acc-pre">{content}</pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <footer className="modal-foot notif-modal-foot">
          <span className="notif-modal-hint">{t('notif.modal.kbdHint')}</span>
          <button
            type="button"
            className="notif-open-link"
            onClick={() => onOpen?.(notification)}
            title={t('notif.modal.jump', { cli: cli.label })}
          >
            <span className="notif-open-label">
              {lang === 'en'
                ? `↗ ${t('notif.modal.jump', { cli: cli.label })}`
                : `↗ 打开对应 ${cli.label} 窗口`}
            </span>
            <kbd>Enter</kbd>
            <kbd>{`${MOD_KEY}O`}</kbd>
          </button>
        </footer>
      </div>
    </div>
  );
}
