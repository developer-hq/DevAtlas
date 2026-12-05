import React from 'react';
import { cliMeta } from './api.js';

// 通知可能携带完整 cli 元数据，也可能只有 cliType；两处 UI（面板 / 弹窗）共用这份解析。
export function notifCli(item) {
  if (item?.cli && item.cli.id) return item.cli;
  return cliMeta(item?.cliType);
}

// AI 处理结果缩略：压平换行，避免单行栏被撑开。
export function notifSnippet(item) {
  const raw = item?.snippet || item?.assistantResult || '';
  const flat = String(raw).replace(/\s+/g, ' ').trim();
  return flat || '（暂无输出摘要）';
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
  const list = Array.isArray(notifications) ? notifications : [];
  const unread = list.filter((item) => !item.read).length;

  return (
    <section className={`rail-notif notif-card ${open ? '' : 'is-collapsed'}`}>
      <div className="notif-head">
        <button
          type="button"
          className="notif-head-toggle"
          onClick={onToggleOpen}
          title={open ? '收起完成通知' : '展开完成通知'}
          aria-expanded={open}
        >
          <span className="rail-kicker">NOTIFICATIONS</span>
          <strong>完成通知</strong>
        </button>
        <span className="notif-head-right">
          {unread > 0 && (
            <span className="notif-count" title={`${unread} 条未读`}>
              {unread}
            </span>
          )}
          {list.length > 0 && (
            <button type="button" className="notif-clear" onClick={onClear} title="清空所有通知">
              清空
            </button>
          )}
          <button
            type="button"
            className="notif-chevron"
            onClick={onToggleOpen}
            title={open ? '收起完成通知' : '展开完成通知'}
            aria-label={open ? '收起完成通知' : '展开完成通知'}
          >
            {open ? '▾' : '▸'}
          </button>
        </span>
      </div>

      {open && (
        <div className="notif-list">
          {list.length === 0 ? (
            <p className="notif-empty">CLI 执行完成后会在此通知</p>
          ) : (
            list.map((item, index) => {
              const cli = notifCli(item);
              const snippet = notifSnippet(item);
              const shortcut = index < 9 ? ` (Alt+${index + 1})` : '';
              return (
                <div
                  key={item.id}
                  className={`notif-row ${item.read ? '' : 'is-unread'}`}
                  role="button"
                  tabIndex={0}
                  title={`${item.nodeTitle || '任务组'} / ${item.convTitle || '对话'} · ${snippet}`}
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
                    title={`直接打开 ${cli.label} 窗口${shortcut}`}
                    aria-label={`直接打开 ${cli.label} 窗口`}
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
                    title="移除这条通知"
                    aria-label="移除通知"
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
