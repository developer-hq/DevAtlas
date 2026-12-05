import React, { useEffect, useRef, useState } from 'react';
import { formatActivity } from './status.js';
import { notifCli } from './NotificationPanel.jsx';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';

const SECTIONS = [
  { key: 'first', title: '第一轮人类提示词', hint: '1' },
  { key: 'last', title: '上一轮人类输入提示词', hint: '2' },
  { key: 'result', title: 'AI 处理结果', hint: '3' },
];

function contentOf(notification, key) {
  if (!notification) return '（暂无记录）';
  const value =
    key === 'first'
      ? notification.firstUserPrompt
      : key === 'last'
        ? notification.lastUserPrompt
        : notification.assistantResult;
  return value && String(value).trim() ? String(value) : '（暂无记录）';
}

function previewOf(value) {
  const flat = String(value || '').replace(/\s+/g, ' ').trim();
  if (!flat) return '（暂无记录）';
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
  const [expanded, setExpanded] = useState({ first: false, last: false, result: false });
  const [copied, setCopied] = useState(null);
  const copyTimer = useRef(null);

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
        const key = SECTIONS[Number(event.key) - 1].key;
        setExpanded((previous) => ({ ...previous, [key]: !previous[key] }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [notification, onClose, onOpen]);

  if (!notification) return null;

  const cli = notifCli(notification);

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
        aria-label="完成通知预览"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head notif-modal-head">
          <div className="notif-modal-title">
            <div className="notif-modal-badges">
              <span className={`conv-cli-badge cli-${cli.id}`} title={cli.label}>
                {cli.short}
              </span>
              <span className="notif-modal-path">
                {notification.nodeTitle || '任务组'} / {notification.convTitle || '对话'}
              </span>
            </div>
            <span className="notif-modal-time">{formatActivity(notification.createdAt)}</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="关闭通知预览">
            ✕
          </button>
        </header>

        <div className="modal-body notif-modal-body">
          {SECTIONS.map((section) => {
            const content = contentOf(notification, section.key);
            const isOpen = !!expanded[section.key];
            return (
              <div key={section.key} className={`notif-acc ${isOpen ? 'is-open' : ''}`}>
                <button
                  type="button"
                  className="notif-acc-head"
                  onClick={() => toggleSection(section.key)}
                  aria-expanded={isOpen}
                  title={isOpen ? '收起这一段' : '展开这一段'}
                >
                  <span className="notif-acc-plus" aria-hidden="true">
                    {isOpen ? '−' : '+'}
                  </span>
                  <span className="notif-acc-title">{section.title}</span>
                  {!isOpen && <span className="notif-acc-preview">{previewOf(content)}</span>}
                  <span className="notif-acc-key">{section.hint}</span>
                </button>
                {isOpen && (
                  <div className="notif-acc-body">
                    <button
                      type="button"
                      className={`notif-acc-copy ${copied === section.key ? 'is-copied' : ''}`}
                      onClick={() => copySection(section.key, content)}
                      title="复制这一段内容"
                    >
                      {copied === section.key ? '已复制' : '复制'}
                    </button>
                    <pre className="notif-acc-pre">{content}</pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <footer className="modal-foot notif-modal-foot">
          <button
            type="button"
            className="notif-open-link"
            onClick={() => onOpen?.(notification)}
            title={`直接打开 ${cli.label} 窗口`}
          >
            <span className="notif-open-label">↗ 打开对应 {cli.label} 窗口</span>
            <kbd>Enter</kbd>
            <kbd>{`${MOD_KEY}O`}</kbd>
          </button>
        </footer>
      </div>
    </div>
  );
}
