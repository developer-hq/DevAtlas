import React, { useState } from 'react';
import { CLI_OPTIONS, cliOptionLabel } from './api.js';
import { isLive, statusMeta, timeAgo } from './status.js';
import { useI18n } from './i18n.js';
import { confirmDialog } from './confirm.js';
import TerminalView from './TerminalView.jsx';

const ACTION_KEYS = {
  'create-node': 'master.action.createNode',
  'update-node': 'master.action.updateNode',
  'delete-node': 'master.action.deleteNode',
  'create-edge': 'master.action.createEdge',
  'delete-edge': 'master.action.deleteEdge',
  'create-chat': 'master.action.createChat',
  'delete-chat': 'master.action.deleteChat',
  'create-flow': 'master.action.createFlow',
  'activate-flow': 'master.action.activateFlow',
  'delete-flow': 'master.action.deleteFlow',
  'update-global-workdoc': 'master.action.updateGlobalWorkdoc',
  'update-task-workdoc': 'master.action.updateTaskWorkdoc',
  'add-todo': 'master.action.addTodo',
  'toggle-todo': 'master.action.toggleTodo',
  'delete-todo': 'master.action.deleteTodo',
  'update-project-skills': 'master.action.updateProjectSkills',
};

const RESOLVED_LABEL_KEYS = {
  approved: 'master.statusApproved',
  auto_approved: 'master.statusAutoApproved',
  rejected: 'master.statusRejected',
  failed: 'master.statusFailed',
  timed_out: 'master.statusTimedOut',
};

function actionLabel(action, t) {
  const key = ACTION_KEYS[action];
  return key ? t(key) : t('master.actionFallback');
}

/**
 * Global Master Chat panel — lives inside the right sidebar <aside.inspector>.
 *
 * Header: live status + CLI selector + human-approval gate pill + session
 * controls. Below: pending approval cards, then the embedded xterm.js terminal
 * (or an onboarding card before the first start). The terminal is kept mounted
 * while the panel is hidden behind the Inspector tab so the CLI stays connected.
 */
export default function MasterChatPanel({
  state,
  masterChat,
  approvals,
  clis,
  busy,
  epoch,
  onStart,
  onRestart,
  onStop,
  onReset,
  onChangeCli,
  onToggleApproval,
  onApproveAction,
  onRejectAction,
  onClearApprovals,
  onNotify,
}) {
  const { t, isEn, lang } = useI18n();
  const [submitting, setSubmitting] = useState(null);
  const chat = masterChat || state?.masterChat || {};
  const status = chat.status || 'idle';
  const live = isLive(status);
  const startedBefore = Boolean(chat.startedBefore) || live;
  const meta = statusMeta(status, lang);
  const requireApproval = chat.requireApproval !== false;
  const cliType = chat.cliType || 'claude';
  const list = Array.isArray(approvals) ? approvals : [];
  const pending = list.filter((item) => item && item.status === 'pending');
  const resolved = list.filter((item) => item && item.status !== 'pending');
  const pendingCount = pending.length;

  const handleApprovalToggle = async () => {
    const next = !requireApproval;
    if (!next) {
      const ok = await confirmDialog(t('master.approvalOffConfirm'), {
        title: t('master.approvalOffTitle'),
        confirmText: t('master.approvalOffConfirmBtn'),
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await onToggleApproval?.(next);
    } catch {}
    if (live) onNotify?.(t('master.approvalRunningNote'), 'info');
  };

  const handleCliChange = (event) => {
    const next = event.target.value;
    if (!next || next === cliType) return;
    onChangeCli?.(next);
    if (live) onNotify?.(t('master.cliRunningNote'), 'info');
  };

  const handleApprove = async (id) => {
    if (submitting) return;
    setSubmitting({ id, kind: 'approve' });
    try {
      await onApproveAction?.(id);
    } catch {
      // App surfaces the error toast; keep the card actionable.
    } finally {
      setSubmitting(null);
    }
  };

  const handleReject = async (id) => {
    if (submitting) return;
    setSubmitting({ id, kind: 'reject' });
    try {
      await onRejectAction?.(id, '');
    } catch {
      // App surfaces the error toast; keep the card actionable.
    } finally {
      setSubmitting(null);
    }
  };

  const renderPayload = (payload) => {
    if (payload == null) return t('master.payloadEmpty');
    try {
      return JSON.stringify(payload, null, 2);
    } catch {
      return String(payload);
    }
  };

  return (
    <div className="master-panel" data-testid="master-chat-panel">
      <header className="master-head">
        <div className="master-head-row">
          <span className={`status-dot tone-${meta.tone}`} />
          <div className="master-head-title">
            <strong>{t('master.title')}</strong>
            <span style={{ color: meta.color }}>{meta.label}</span>
          </div>
          <select
            className="cli-select cli-select--tiny master-cli-select"
            value={cliType}
            onChange={handleCliChange}
            title={isEn ? 'Master Chat CLI' : '主 Chat CLI'}
            aria-label={isEn ? 'Master Chat CLI' : '主 Chat CLI'}
          >
            {CLI_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {cliOptionLabel(option, clis, lang)}
              </option>
            ))}
          </select>
        </div>
        <p className="master-subtitle">{t('master.subtitle')}</p>
        <div className="master-head-row master-head-row--controls">
          <button
            type="button"
            className={`master-approval-pill ${requireApproval ? 'is-on' : 'is-off'}`}
            onClick={handleApprovalToggle}
            disabled={busy}
            title={
              requireApproval
                ? isEn
                  ? 'Human approval gate is ON — click to switch to auto-approve'
                  : '人类批准门禁已开启，点击切换为自动放行'
                : isEn
                  ? 'Auto-approve — click to require human approval again'
                  : '自动放行中，点击恢复人类批准'
            }
          >
            {requireApproval ? `🛡️ ${t('master.approvalRequired')}` : `⚡ ${t('master.autoApprove')}`}
            {pendingCount > 0 && <span className="master-approval-pill-count">{pendingCount}</span>}
          </button>
          <div className="master-session-btns">
            {startedBefore ? (
              <button
                type="button"
                className="icon-btn small"
                title={t('master.restart')}
                aria-label={t('master.restart')}
                onClick={() => onRestart?.()}
                disabled={busy}
              >
                ↻
              </button>
            ) : (
              <button
                type="button"
                className="icon-btn small master-start-btn"
                title={t('master.start')}
                aria-label={t('master.start')}
                onClick={() => onStart?.()}
                disabled={busy}
              >
                ▶
              </button>
            )}
            <button
              type="button"
              className="icon-btn small"
              title={t('master.stop')}
              aria-label={t('master.stop')}
              onClick={() => onStop?.()}
              disabled={busy || !live}
            >
              ■
            </button>
            <button
              type="button"
              className="icon-btn small"
              title={t('master.reset')}
              aria-label={t('master.reset')}
              onClick={() => onReset?.()}
              disabled={busy}
            >
              ⟲
            </button>
          </div>
        </div>
      </header>

      {(pendingCount > 0 || resolved.length > 0) && (
        <section className="master-approvals" data-testid="master-approvals">
          <div className="master-approvals-head">
            <span className="master-approvals-title">
              {requireApproval ? '🛡️' : '⚡'} {t('master.pendingTitle')}
              {pendingCount > 0 && <em>{pendingCount}</em>}
            </span>
            {resolved.length > 0 && (
              <button
                type="button"
                className="btn tiny master-clear-btn"
                onClick={() => onClearApprovals?.()}
                disabled={busy || Boolean(submitting)}
              >
                {t('master.clearHistory')}
              </button>
            )}
          </div>

          {pending.map((item) => {
            const itemBusy = submitting?.id === item.id;
            return (
              <article className="master-approval-card is-pending" key={item.id}>
                <div className="master-approval-line">
                  <span className={`master-action-pill action-${item.action || 'other'}`}>
                    {actionLabel(item.action, t)}
                  </span>
                  <span className="master-approval-time">{timeAgo(item.createdAt, lang)}</span>
                </div>
                <p className="master-approval-summary">{item.summary || actionLabel(item.action, t)}</p>
                <details className="master-approval-payload">
                  <summary>{t('master.viewPayload')}</summary>
                  <pre>{renderPayload(item.payload)}</pre>
                </details>
                <div className="master-approval-actions">
                  <button
                    type="button"
                    className="btn tiny primary master-approve-btn"
                    onClick={() => handleApprove(item.id)}
                    disabled={itemBusy || Boolean(submitting)}
                  >
                    {itemBusy && submitting?.kind === 'approve' ? '…' : `✓ ${t('master.approve')}`}
                  </button>
                  <button
                    type="button"
                    className="btn tiny danger master-reject-btn"
                    onClick={() => handleReject(item.id)}
                    disabled={itemBusy || Boolean(submitting)}
                  >
                    {itemBusy && submitting?.kind === 'reject' ? '…' : `✕ ${t('master.reject')}`}
                  </button>
                </div>
              </article>
            );
          })}

          {resolved.length > 0 && (
            <details className="master-history">
              <summary>{t('master.history', { count: resolved.length })}</summary>
              <div className="master-history-list">
                {resolved.slice(0, 8).map((item) => {
                  const labelKey = RESOLVED_LABEL_KEYS[item.status];
                  return (
                    <div className={`master-history-row is-${item.status || 'resolved'}`} key={item.id}>
                      <span className="master-history-action">{actionLabel(item.action, t)}</span>
                      <span className="master-history-summary">
                        {item.summary || actionLabel(item.action, t)}
                      </span>
                      <span className="master-history-status">
                        {labelKey ? t(labelKey) : item.status}
                      </span>
                    </div>
                  );
                })}
              </div>
            </details>
          )}
        </section>
      )}

      <div className="master-term-body" data-testid="master-term-body">
        {live || startedBefore ? (
          <>
            <TerminalView
              key={`${chat.id || 'master-chat'}:${epoch || 0}`}
              convId={chat.id || 'master-chat'}
              cliType={cliType}
              live={live}
              compact
              onNotify={onNotify}
            />
            {!live && (
              <div className={`master-term-standby ${status === 'starting' ? 'is-busy' : ''}`}>
                <div className="master-term-standby-card">
                  <span className="status-dot" style={{ color: meta.color }} />
                  <strong>{t('master.termStandby')}</strong>
                  <span className="master-term-standby-state" style={{ color: meta.color }}>
                    {meta.label}
                  </span>
                  <button
                    type="button"
                    className="btn tiny primary"
                    onClick={() => onRestart?.()}
                    disabled={busy || status === 'starting' || status === 'stopping'}
                  >
                    ↻ {t('master.restart')}
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="master-empty-card">
            <span className="master-empty-kicker">DEVATLAS · MASTER</span>
            <h3>{t('master.emptyTitle')}</h3>
            <p className="master-empty-lead">{t('master.emptyLead')}</p>
            <ul className="master-empty-bullets">
              <li>{t('master.emptyBullet1')}</li>
              <li>{t('master.emptyBullet2')}</li>
            </ul>
            <button
              type="button"
              className="btn primary full master-empty-start"
              onClick={() => onStart?.()}
              disabled={busy}
            >
              {busy ? '…' : t('master.emptyStart')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
