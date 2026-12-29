import React, { useState } from 'react';
import { api, CLI_OPTIONS, cliMeta, cliOptionLabel } from './api.js';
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
  'dispatch-task': 'master.action.dispatchTask',
  'dispatch-batch': 'master.action.dispatchBatch',
  'steer-worker': 'master.action.steerWorker',
  'cancel-dispatch': 'master.action.cancelDispatch',
  'retry-dispatch': 'master.action.retryDispatch',
};

const RESOLVED_LABEL_KEYS = {
  approved: 'master.statusApproved',
  auto_approved: 'master.statusAutoApproved',
  rejected: 'master.statusRejected',
  failed: 'master.statusFailed',
  timed_out: 'master.statusTimedOut',
};

const ACTIVE_DISPATCH_SET = new Set([
  'waiting_deps',
  'queued',
  'starting',
  'running',
  'awaiting_human',
]);

const RETRYABLE_DISPATCH_SET = new Set([
  'failed',
  'timed_out',
  'cancelled',
  'blocked',
  'interrupted',
]);

function actionLabel(action, t) {
  const key = ACTION_KEYS[action];
  return key ? t(key) : t('master.actionFallback');
}

function dispatchStatusLabel(status, t) {
  const key = `master.dispatchStatus.${status}`;
  const text = t(key);
  return text === key ? status : text;
}

/**
 * Global Master Chat panel — lives inside the right sidebar <aside.inspector>.
 *
 * SuperAgent Router layout:
 *  1. Header: live status + CLI selector + Approval / Auto-Dispatch / Auto-Report pills + session controls.
 *  2. Pending human approvals tray (when structural mutations await confirmation).
 *  3. SuperAgent Worker Dispatch Board (live parallel/DAG worker dispatches + Chain-of-Recall detail).
 *  4. Embedded live xterm.js terminal (kept mounted while hidden behind Inspector tab).
 */
export default function MasterChatPanel({
  state,
  masterChat,
  approvals,
  dispatches,
  clis,
  busy,
  epoch,
  onStart,
  onRestart,
  onStop,
  onReset,
  onChangeCli,
  onToggleApproval,
  onToggleAutoDispatch,
  onToggleAutoReport,
  onApproveAction,
  onRejectAction,
  onClearApprovals,
  onCancelDispatch,
  onRetryDispatch,
  onClearDispatches,
  onOpenConv,
  onNotify,
}) {
  const { t, isEn, lang } = useI18n();
  const [submitting, setSubmitting] = useState(null);
  const [dispatchBusyId, setDispatchBusyId] = useState('');
  const [detailCache, setDetailCache] = useState({});
  const [loadingDetailId, setLoadingDetailId] = useState('');

  const chat = masterChat || state?.masterChat || {};
  const status = chat.status || 'idle';
  const live = isLive(status);
  const startedBefore = Boolean(chat.startedBefore) || live;
  const meta = statusMeta(status, lang);
  const requireApproval = chat.requireApproval !== false;
  const autoDispatch = chat.autoDispatch !== false;
  const autoReport = chat.autoReport !== false;
  const cliType = chat.cliType || 'claude';

  const list = Array.isArray(approvals) ? approvals : [];
  const pending = list.filter((item) => item && item.status === 'pending');
  const resolved = list.filter((item) => item && item.status !== 'pending');
  const pendingCount = pending.length;

  const dispatchList = Array.isArray(dispatches)
    ? dispatches
    : Array.isArray(state?.dispatches)
      ? state.dispatches
      : [];
  const activeDispatches = dispatchList.filter((item) => item && ACTIVE_DISPATCH_SET.has(item.status));
  const finishedDispatches = dispatchList.filter((item) => item && !ACTIVE_DISPATCH_SET.has(item.status));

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

  const handleAutoDispatchToggle = async () => {
    try {
      await onToggleAutoDispatch?.(!autoDispatch);
    } catch {}
  };

  const handleAutoReportToggle = async () => {
    try {
      await onToggleAutoReport?.(!autoReport);
    } catch {}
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

  const handleCancelDispatch = async (id) => {
    if (dispatchBusyId) return;
    setDispatchBusyId(id);
    try {
      await onCancelDispatch?.(id);
    } finally {
      setDispatchBusyId('');
    }
  };

  const handleRetryDispatch = async (id) => {
    if (dispatchBusyId) return;
    setDispatchBusyId(id);
    try {
      await onRetryDispatch?.(id);
    } finally {
      setDispatchBusyId('');
    }
  };

  const handleToggleDetail = async (item, event) => {
    if (!event?.currentTarget?.open) return;
    if (loadingDetailId === item.id) return;
    setLoadingDetailId(item.id);
    try {
      const res = await api.getMasterDispatchDetail(item.id);
      if (res?.dispatch) {
        setDetailCache((prev) => ({ ...prev, [item.id]: res.dispatch }));
      }
    } catch {
      // Fallback to inline fields already on item.
    } finally {
      setLoadingDetailId('');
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

  const renderDispatchCard = (item) => {
    const cli = cliMeta(item.targetCliType, lang);
    const isActive = ACTIVE_DISPATCH_SET.has(item.status);
    const canRetry = RETRYABLE_DISPATCH_SET.has(item.status);
    const itemBusy = dispatchBusyId === item.id;
    const detail = detailCache[item.id] || null;
    const depCount = Array.isArray(item.dependsOn) ? item.dependsOn.length : 0;

    return (
      <article
        className={`master-dispatch-card is-${item.status || 'queued'}`}
        key={item.id}
        data-testid={`master-dispatch-card-${item.status}`}
      >
        <div className="master-dispatch-line">
          <span className={`master-dispatch-pill is-${item.status || 'queued'}`}>
            {dispatchStatusLabel(item.status, t)}
          </span>
          <span className="master-dispatch-target" title={`${item.targetNodeTitle} / ${item.targetConvTitle}`}>
            <i
              className="master-dispatch-dot"
              style={{ background: item.targetNodeColor || '#e8b45f' }}
            />
            <strong>{item.targetNodeTitle || item.targetNodeId}</strong>
            <em>/{item.targetConvTitle || item.targetConvId}</em>
            <span className="master-dispatch-cli">{cli.short}</span>
          </span>
          <span className="master-dispatch-time">
            {timeAgo(item.completedAt || item.dispatchedAt || item.createdAt, lang)}
          </span>
        </div>

        <p className="master-dispatch-goal">{item.goal || item.prompt}</p>

        <div className="master-dispatch-meta">
          {item.key && <span className="master-dispatch-chip">#{item.key}</span>}
          {depCount > 0 && (
            <span className="master-dispatch-chip">
              ⛓ {t('master.dispatchDeps', { count: depCount })}
            </span>
          )}
          {item.spawnedWorker && (
            <span className="master-dispatch-chip">{t('master.dispatchSpawned')}</span>
          )}
          {item.reportedAt && (
            <span className="master-dispatch-chip is-reported">
              📡 {t('master.dispatchReported')}
            </span>
          )}
        </div>

        {item.summarySnippet && (
          <p className="master-dispatch-snippet">{item.summarySnippet}</p>
        )}
        {item.error && <p className="master-dispatch-error">{item.error}</p>}

        <div className="master-dispatch-foot">
          <details
            className="master-dispatch-details"
            onToggle={(event) => handleToggleDetail(item, event)}
          >
            <summary>{t('master.dispatchDetail')}</summary>
            <div className="master-dispatch-detail-body">
              {loadingDetailId === item.id && !detail ? (
                <span className="master-dispatch-loading">{t('master.dispatchLoadingDetail')}</span>
              ) : (
                <>
                  <div className="master-dispatch-detail-block">
                    <span>Prompt</span>
                    <pre>{detail?.prompt || item.prompt || ''}</pre>
                  </div>
                  {(detail?.acceptance || item.acceptance) && (
                    <div className="master-dispatch-detail-block">
                      <span>Acceptance</span>
                      <pre>{detail?.acceptance || item.acceptance}</pre>
                    </div>
                  )}
                  {detail?.assistantResult && (
                    <div className="master-dispatch-detail-block">
                      <span>Worker Output</span>
                      <pre>{detail.assistantResult}</pre>
                    </div>
                  )}
                </>
              )}
            </div>
          </details>

          <div className="master-dispatch-actions">
            {item.targetNodeId && item.targetConvId && (
              <button
                type="button"
                className="btn tiny"
                title={t('master.dispatchOpenWorker')}
                onClick={() => onOpenConv?.(item.targetNodeId, item.targetConvId)}
              >
                ↗
              </button>
            )}
            {isActive && (
              <button
                type="button"
                className="btn tiny danger"
                title={t('master.dispatchCancel')}
                disabled={itemBusy}
                onClick={() => handleCancelDispatch(item.id)}
              >
                {itemBusy ? '…' : '✕'}
              </button>
            )}
            {canRetry && (
              <button
                type="button"
                className="btn tiny primary"
                title={t('master.dispatchRetry')}
                disabled={itemBusy}
                onClick={() => handleRetryDispatch(item.id)}
              >
                {itemBusy ? '…' : '↻'}
              </button>
            )}
          </div>
        </div>
      </article>
    );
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
          <div className="master-policy-pills">
            <button
              type="button"
              className={`master-approval-pill ${autoDispatch ? 'is-dispatch-on' : 'is-on'}`}
              onClick={handleAutoDispatchToggle}
              disabled={busy}
              data-testid="master-auto-dispatch-toggle"
              title={
                autoDispatch
                  ? isEn
                    ? 'SuperAgent Auto-Dispatch is ON — Master dispatches tasks to Workers automatically without approval cards'
                    : 'SuperAgent 自动派发已开启：主控可直接自动派发任务给分控 Agent，无需每次手动批准'
                  : isEn
                    ? 'Worker dispatches require human approval — click to enable Auto-Dispatch'
                    : '分控派发需人类审批：点击切换为主控自动派发'
              }
            >
              {autoDispatch ? `🤖 ${t('master.autoDispatchOn')}` : `✋ ${t('master.autoDispatchOff')}`}
            </button>
            <button
              type="button"
              className={`master-approval-pill master-report-pill ${autoReport ? 'is-dispatch-on' : 'is-muted'}`}
              onClick={handleAutoReportToggle}
              disabled={busy}
              data-testid="master-auto-report-toggle"
              title={
                autoReport
                  ? isEn
                    ? 'Auto-Report is ON — worker completions/errors are automatically reported back to Master Router'
                    : '事件驱动自动回传已开启：分控完成/失败/需确认时自动向主控汇报摘要'
                  : isEn
                    ? 'Auto-Report is OFF — click to automatically report worker results back to Master'
                    : '自动回传已关闭：点击开启分控完成自动回传主控'
              }
            >
              {autoReport ? `📡 ${t('master.autoReportOn')}` : `🔕 ${t('master.autoReportOff')}`}
            </button>
            <button
              type="button"
              className={`master-approval-pill ${requireApproval ? 'is-on' : 'is-off'}`}
              onClick={handleApprovalToggle}
              disabled={busy}
              title={
                requireApproval
                  ? isEn
                    ? 'Human approval gate is ON for workspace structure mutations — click to switch to auto-approve'
                    : '结构变更人类批准门禁已开启，点击切换为全部自动放行'
                  : isEn
                    ? 'Auto-approve — click to require human approval again'
                    : '全部自动放行中，点击恢复人类批准'
              }
            >
              {requireApproval ? `🛡️ ${t('master.approvalRequired')}` : `⚡ ${t('master.autoApprove')}`}
              {pendingCount > 0 && <span className="master-approval-pill-count">{pendingCount}</span>}
            </button>
          </div>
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

      {dispatchList.length > 0 && (
        <section className="master-dispatches" data-testid="master-dispatches">
          <div className="master-dispatches-head">
            <span className="master-dispatches-title">
              🤖 {t('master.dispatchBoardTitle')}
              {activeDispatches.length > 0 && (
                <em>{t('master.dispatchActiveCount', { count: activeDispatches.length })}</em>
              )}
            </span>
            {finishedDispatches.length > 0 && (
              <button
                type="button"
                className="btn tiny master-clear-btn"
                onClick={() => onClearDispatches?.()}
                disabled={busy || Boolean(dispatchBusyId)}
              >
                {t('master.dispatchClearFinished')}
              </button>
            )}
          </div>

          {activeDispatches.map(renderDispatchCard)}

          {finishedDispatches.length > 0 && (
            <details
              className="master-dispatch-finished"
              open={activeDispatches.length === 0 && finishedDispatches.length <= 3}
            >
              <summary>
                {t('master.dispatchFinishedGroup', { count: finishedDispatches.length })}
              </summary>
              <div className="master-dispatch-finished-list">
                {finishedDispatches.slice(0, 12).map(renderDispatchCard)}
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
            <span className="master-empty-kicker">DEVATLAS · SUPERAGENT ROUTER</span>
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
