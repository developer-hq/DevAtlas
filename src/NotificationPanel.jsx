import React from 'react';
import { cliMeta } from './api.js';
import { getLang, useI18n } from './i18n.js';

// 通知可能携带完整 cli 元数据，也可能只有 cliType；两处 UI（面板 / 弹窗）共用这份解析。
export function notifCli(item, lang = getLang()) {
  if (item?.cli && item.cli.id) {
    const localized = cliMeta(item.cli.id, lang);
    return localized.id === item.cli.id
      ? { ...item.cli, label: localized.label, short: localized.short }
      : item.cli;
  }
  return cliMeta(item?.cliType, lang);
}

// AI 处理结果缩略：压平换行，避免单行栏被撑开。
export function notifSnippet(item, lang = getLang()) {
  const raw = item?.snippet || item?.assistantResult || '';
  const flat = String(raw).replace(/\s+/g, ' ').trim();
  if (flat) return flat;
  return lang === 'en' ? '(no output summary)' : '（暂无输出摘要）';
}

export default function NotificationPanel({
  notifications = [],
  open = true,
  onToggleOpen,
  onOpen,
  onJump,
  onDismiss,
  onClear,
}) {
  const { t, isEn, lang } = useI18n();
  const list = Array.isArray(notifications) ? notifications : [];
  const unread = list.filter((item) => !item.read).length;
  const toggleTitle = open ? t('notif.collapse') : t('notif.expand');

  return (
    <section className={`rail-notif notif-card ${open ? '' : 'is-collapsed'}`}>
      <div className="notif-head">
        <button
          type="button"
          className="notif-head-toggle"
          onClick={onToggleOpen}
          title={toggleTitle}
          aria-expanded={open}
        >
          <span className="rail-kicker">{t('notif.panelHeader')}</span>
          <strong>{isEn ? 'Completion Alerts' : '完成通知'}</strong>
        </button>
        <span className="notif-head-right">
          {unread > 0 && (
            <span className="notif-count" title={t('notif.unread', { count: unread })}>
              {unread}
            </span>
          )}
          {list.length > 0 && (
            <button type="button" className="notif-clear" onClick={onClear} title={t('notif.clearAll')}>
              {t('notif.clear')}
            </button>
          )}
          <button
            type="button"
            className="notif-chevron"
            onClick={onToggleOpen}
            title={toggleTitle}
            aria-label={toggleTitle}
          >
            {open ? '▾' : '▸'}
          </button>
        </span>
      </div>

      {open && (
        <div className="notif-list">
          {list.length === 0 ? (
            <p className="notif-empty">
              {isEn ? 'CLI completion alerts will appear here' : 'CLI 执行完成后会在此通知'}
            </p>
          ) : (
            list.map((item, index) => {
              const cli = notifCli(item, lang);
              const snippet = notifSnippet(item, lang);
              const shortcut = index < 9 ? ` (Alt+${index + 1})` : '';
              return (
                <div
                  key={item.id}
                  className={`notif-row ${item.read ? '' : 'is-unread'}`}
                  role="button"
                  tabIndex={0}
                  title={`${item.nodeTitle || t('notif.group')} / ${item.convTitle || t('notif.chat')} · ${snippet}`}
                  onClick={() => onOpen?.(item)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onOpen?.(item);
                    }
                  }}
                >
                  <span className="notif-dot" aria-hidden="true" />
                  <span className={`conv-cli-badge cli-${cli.id}`} title={cli.label}>
                    {cli.short}
                  </span>
                  <span className="notif-snippet">{snippet}</span>
                  <button
                    type="button"
                    className="notif-jump"
                    title={t('notif.openCliShortcut', { cli: cli.label, shortcut })}
                    aria-label={t('notif.openCli', { cli: cli.label })}
                    onClick={(event) => {
                      event.stopPropagation();
                      onJump?.(item, index);
                    }}
                  >
                    ↗
                  </button>
                  <button
                    type="button"
                    className="notif-dismiss"
                    title={t('notif.remove')}
                    aria-label={t('notif.removeShort')}
                    onClick={(event) => {
                      event.stopPropagation();
                      onDismiss?.(item.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
