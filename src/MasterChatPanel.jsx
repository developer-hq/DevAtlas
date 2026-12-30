import React, { useEffect, useState } from 'react';
import { api, CLI_OPTIONS, cliMeta, cliOptionLabel } from './api.js';
import { isLive, statusMeta, timeAgo } from './status.js';
import { useI18n } from './i18n.js';
import { confirmDialog } from './confirm.js';
import TerminalView from './TerminalView.jsx';

const ACTION_KEYS = {
  'sync-pipeline': 'master.action.syncPipeline',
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

const DELIVERY_MODES = ['immediate', 'wait_master', 'interrupt'];
const AI_CLI_OPTIONS = CLI_OPTIONS.filter((opt) => opt.isAiCli);

function actionLabel(action, t) {
  const key = ACTION_KEYS[action];
  return key ? t(key) : t('master.actionFallback');
}

function dispatchStatusLabel(status, t) {
  const key = `master.dispatchStatus.${status}`;
  const text = t(key);
  return text === key ? status : text;
}

function deliveryModeLabel(mode, t) {
  if (mode === 'interrupt') return t('intake.mode.interrupt');
  if (mode === 'immediate') return t('intake.mode.immediate');
  return t('intake.mode.wait_master');
}

function deliveryModeIcon(mode) {
  if (mode === 'interrupt') return '🚨';
  if (mode === 'immediate') return '⚡';
  return '⏳';
}

function intakeStageLabel(stage, t) {
  if (stage === 'queued') return t('intake.stage.queued');
  if (stage === 'delivered') return t('intake.stage.delivered');
  return t('intake.stage.interviewing');
}

/**
 * 3-Tier Orchestration Panel (inside right sidebar <aside.inspector>):
 *
 *  Left main column (.master-main):
 *   - Active agent header + trays (Master: Approvals + Incoming Intake Queue + SuperAgent Dispatches;
 *     Intake: Grill-Me delivery mode + Master live status + active handoff controls)
 *   - Multi-terminal host keeping Master and all started Intake terminals mounted simultaneously
 *     so concurrent sessions stay live across manual switching.
 *
 *  Right vertical rail (.master-rail):
 *   - Pinned top: Single Global Master Agent (Tier 2 Router)
 *   - Below divider: Multiple Concurrent Intake Agents (Tier 1 Grill-Me) with "+ New" button.
 */
export default function MasterChatPanel({
  state,
  masterChat,
  approvals,
  dispatches,
  resultQueue,
  intakeChats,
  intakeHandoffs,
  selectedAgentId,
  onSelectAgent,
  clis,
  busy,
  epoch,
  intakeEpochs,
  onStart,
  onRestart,
  onStop,
  onReset,
  onChangeCli,
  onToggleApproval,
  onToggleAutoDispatch,
  onToggleAutoReport,
  onToggleInterruptOnReport,
  onApproveAction,
  onRejectAction,
  onClearApprovals,
  onCancelDispatch,
  onRetryDispatch,
  onClearDispatches,
  onNotifyQueue,
  onDismissQueueItem,
  onClearQueue,
  onCreateIntake,
  onUpdateIntake,
  onDeleteIntake,
  onStartIntake,
  onRestartIntake,
  onStopIntake,
  onResetIntake,
  onDeliverIntakeHandoff,
  onCancelIntakeHandoff,
  onClearIntakeHandoffs,
  onOpenConv,
  onNotify,
}) {
  const { t, isEn, lang } = useI18n();
  const [submitting, setSubmitting] = useState(null);
  const [dispatchBusyId, setDispatchBusyId] = useState('');
  const [handoffBusyId, setHandoffBusyId] = useState('');
  const [detailCache, setDetailCache] = useState({});
  const [loadingDetailId, setLoadingDetailId] = useState('');
  const [editingIntakeId, setEditingIntakeId] = useState('');
  const [intakeTitleDraft, setIntakeTitleDraft] = useState('');

  const chat = masterChat || state?.masterChat || {};
  const masterId = chat.id || 'master-chat';
  const masterStatus = chat.status || 'idle';
  const masterLive = isLive(masterStatus);
  const masterStartedBefore = Boolean(chat.startedBefore) || masterLive;
  const masterMeta = statusMeta(masterStatus, lang);
  const requireApproval = chat.requireApproval !== false;
  const autoDispatch = chat.autoDispatch !== false;
  const autoReport = chat.autoReport !== false;
  const interruptOnReport = chat.interruptOnReport !== false;
  const masterCliType = chat.cliType || 'agy';

  const intakes = Array.isArray(intakeChats)
    ? intakeChats
    : Array.isArray(state?.intakeChats)
      ? state.intakeChats
      : [];

  const handoffList = Array.isArray(intakeHandoffs)
    ? intakeHandoffs
    : Array.isArray(state?.intakeHandoffs)
      ? state.intakeHandoffs
      : [];

  const activeAgentId =
    selectedAgentId &&
    (selectedAgentId === masterId || intakes.some((item) => item && item.id === selectedAgentId))
      ? selectedAgentId
      : masterId;
  const isMasterSelected = activeAgentId === masterId;
  const selectedIntake = isMasterSelected
    ? null
    : intakes.find((item) => item && item.id === activeAgentId) || null;

  useEffect(() => {
    setEditingIntakeId('');
  }, [activeAgentId]);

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
  const finishedDispatches = dispatchList.filter(
    (item) => item && !ACTIVE_DISPATCH_SET.has(item.status)
  );

  const queueList = Array.isArray(resultQueue)
    ? resultQueue
    : Array.isArray(state?.dispatchQueue)
      ? state.dispatchQueue
      : [];
  const openQueueItems = queueList.filter(
    (item) => item && (item.state === 'pending' || item.state === 'notified')
  );
  const resolvedQueueItems = queueList.filter(
    (item) => item && item.state !== 'pending' && item.state !== 'notified'
  );

  const queuedHandoffs = handoffList.filter(
    (item) => item && (item.status === 'queued' || item.status === 'delivering')
  );
  const finishedHandoffs = handoffList.filter(
    (item) => item && item.status !== 'queued' && item.status !== 'delivering'
  );

  const masterBusyNow =
    masterStatus === 'running' || masterStatus === 'starting' || activeDispatches.length > 0;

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
    if (masterLive) onNotify?.(t('master.approvalRunningNote'), 'info');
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

  const handleInterruptToggle = async () => {
    try {
      await onToggleInterruptOnReport?.(!interruptOnReport);
    } catch {}
  };

  const handleMasterCliChange = (event) => {
    const next = event.target.value;
    if (!next || next === masterCliType) return;
    onChangeCli?.(next);
    if (masterLive) onNotify?.(t('master.cliRunningNote'), 'info');
  };

  const handleApprove = async (id) => {
    if (submitting) return;
    setSubmitting({ id, kind: 'approve' });
    try {
      await onApproveAction?.(id);
    } catch {
      // App surfaces toast.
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
      // App surfaces toast.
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

  const handleDeliverHandoff = async (id, forceInterrupt = false) => {
    if (handoffBusyId) return;
    setHandoffBusyId(id);
    try {
      await onDeliverIntakeHandoff?.(id, forceInterrupt);
    } finally {
      setHandoffBusyId('');
    }
  };

  const handleCancelHandoff = async (id) => {
    if (handoffBusyId) return;
    setHandoffBusyId(id);
    try {
      await onCancelIntakeHandoff?.(id);
    } finally {
      setHandoffBusyId('');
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
      // Fallback to inline fields.
    } finally {
      setLoadingDetailId('');
    }
  };

  const beginRenameIntake = (item) => {
    setEditingIntakeId(item.id);
    setIntakeTitleDraft(item.title || '');
  };

  const commitRenameIntake = (item) => {
    setEditingIntakeId('');
    const next = intakeTitleDraft.trim();
    if (!next || next === item.title) return;
    onUpdateIntake?.(item.id, { title: next });
  };

  const handleDeleteIntake = async (item, event) => {
    event?.stopPropagation?.();
    const ok = await confirmDialog(t('intake.deleteConfirm', { title: item.title }), {
      danger: true,
    });
    if (!ok) return;
    onDeleteIntake?.(item.id);
  };

  const renderPayload = (payload) => {
    if (payload == null) return t('master.payloadEmpty');
    try {
      return JSON.stringify(payload, null, 2);
    } catch {
      return String(payload);
    }
  };

  const renderHandoffCard = (item, { showJumpToIntake = true } = {}) => {
    const isQueued = item.status === 'queued';
    const isDelivering = item.status === 'delivering';
    const isFailed = item.status === 'failed';
    const itemBusy = handoffBusyId === item.id;
    const queuePos = isQueued ? queuedHandoffs.findIndex((q) => q.id === item.id) + 1 : 0;

    const statusBadge =
      item.status === 'delivered'
        ? isEn
          ? '✓ Delivered'
          : '✓ 已送达主控'
        : item.status === 'delivering'
          ? isEn
            ? '⚡ Delivering…'
            : '⚡ 正在递交…'
          : item.status === 'cancelled'
            ? isEn
              ? '✕ Cancelled'
              : '✕ 已取消'
            : item.status === 'failed'
              ? isEn
                ? '⚠ Delivery failed'
                : '⚠ 递交失败'
              : `${deliveryModeIcon(item.mode)} ${deliveryModeLabel(item.mode, t)}${queuePos > 0 ? ` #${queuePos}` : ''}`;

    return (
      <article
        className={`master-handoff-card is-${item.status || 'queued'} mode-${item.mode || 'immediate'}`}
        key={item.id}
        data-testid={`intake-handoff-card-${item.status}`}
      >
        <div className="master-handoff-line">
          <span className={`master-handoff-pill is-${item.status || 'queued'}`}>
            {statusBadge}
          </span>
          <span className="master-handoff-source" title={item.intakeTitle || item.intakeId}>
            {item.intakeTitle || t('intake.defaultTitle')}
          </span>
          <span className="master-handoff-time">
            {timeAgo(item.deliveredAt || item.createdAt, lang)}
          </span>
        </div>
        <p className="master-handoff-title">{item.title || item.summary}</p>
        {item.summary && item.summary !== item.title && (
          <p className="master-handoff-summary">{item.summary}</p>
        )}
        {item.error && <p className="master-dispatch-error">{item.error}</p>}

        <div className="master-handoff-foot">
          <details className="master-handoff-details">
            <summary>{t('intake.handoffSpec')}</summary>
            <div className="master-handoff-spec">
              {item.goal && (
                <div>
                  <span>{isEn ? 'Goal' : '核心目标'}</span>
                  <p>{item.goal}</p>
                </div>
              )}
              {item.scope && (
                <div>
                  <span>{isEn ? 'Scope' : '涉及范围'}</span>
                  <p>{item.scope}</p>
                </div>
              )}
              {Array.isArray(item.decisions) && item.decisions.length > 0 && (
                <div>
                  <span>{isEn ? 'Decisions' : '已确认决策'}</span>
                  <ul>
                    {item.decisions.map((d, idx) => (
                      <li key={idx}>{d}</li>
                    ))}
                  </ul>
                </div>
              )}
              {Array.isArray(item.boundaries) && item.boundaries.length > 0 && (
                <div>
                  <span>{isEn ? 'Boundaries' : '边界 / 不做什么'}</span>
                  <ul>
                    {item.boundaries.map((b, idx) => (
                      <li key={idx}>{b}</li>
                    ))}
                  </ul>
                </div>
              )}
              {item.acceptance && (
                <div>
                  <span>{isEn ? 'Acceptance' : '验收标准'}</span>
                  <p>{item.acceptance}</p>
                </div>
              )}
            </div>
          </details>

          <div className="master-handoff-actions">
            {showJumpToIntake &&
              item.intakeId &&
              intakes.some((c) => c && c.id === item.intakeId) && (
                <button
                  type="button"
                  className="btn tiny"
                  title={t('intake.jumpToIntake')}
                  onClick={() => onSelectAgent?.(item.intakeId)}
                >
                  ↗
                </button>
              )}
            {(isQueued || isFailed) && (
              <>
                <button
                  type="button"
                  className="btn tiny primary"
                  disabled={itemBusy || isDelivering}
                  title={t('intake.deliverNowTip')}
                  onClick={() => handleDeliverHandoff(item.id, false)}
                >
                  {itemBusy ? '…' : `⚡ ${t('intake.deliverNow')}`}
                </button>
                <button
                  type="button"
                  className="btn tiny danger"
                  disabled={itemBusy || isDelivering}
                  title={t('intake.interruptNowTip')}
                  onClick={() => handleDeliverHandoff(item.id, true)}
                >
                  {itemBusy ? '…' : '🚨'}
                </button>
                <button
                  type="button"
                  className="btn tiny"
                  disabled={itemBusy || isDelivering}
                  title={t('intake.cancelHandoff')}
                  onClick={() => handleCancelHandoff(item.id)}
                >
                  ✕
                </button>
              </>
            )}
          </div>
        </div>
      </article>
    );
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
          <span
            className="master-dispatch-target"
            title={`${item.targetNodeTitle} / ${item.targetConvTitle}`}
          >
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

        {item.summarySnippet && <p className="master-dispatch-snippet">{item.summarySnippet}</p>}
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

  // Keep Master + any started/live/selected Intake mounted so concurrent terminals stay alive.
  const mountedIntakes = intakes.filter(
    (item) =>
      item &&
      (item.id === activeAgentId || isLive(item.status) || Boolean(item.startedBefore))
  );

  const selectedIntakeStatus = selectedIntake?.status || 'idle';
  const selectedIntakeLive = isLive(selectedIntakeStatus);
  const selectedIntakeStarted = Boolean(selectedIntake?.startedBefore) || selectedIntakeLive;
  const selectedIntakeMeta = statusMeta(selectedIntakeStatus, lang);
  const selectedIntakeHandoffs = selectedIntake
    ? handoffList.filter((item) => item && item.intakeId === selectedIntake.id)
    : [];
  const selectedIntakePending = selectedIntakeHandoffs.filter(
    (item) => item.status === 'queued' || item.status === 'delivering' || item.status === 'failed'
  );
  const selectedIntakeLatestDelivered = selectedIntakeHandoffs.find(
    (item) => item.status === 'delivered'
  );

  return (
    <div className="master-panel" data-testid="master-chat-panel">
      {/* Left main column: active agent header, queues, and persistent terminal host */}
      <div className="master-main">
        {isMasterSelected ? (
          <>
            <header className="master-head">
              <div className="master-head-row">
                <span className={`status-dot tone-${masterMeta.tone}`} />
                <div className="master-head-title">
                  <strong>★ {t('master.title')}</strong>
                  <span style={{ color: masterStatus === 'waiting' && activeDispatches.length > 0 ? '#62c6c9' : masterMeta.color }}>
                    {masterStatus === 'waiting' && activeDispatches.length > 0
                      ? isEn
                        ? `Waiting for ${activeDispatches.length} worker(s)`
                        : `等待分控完成（${activeDispatches.length} 个进行中）`
                      : masterMeta.label}
                  </span>
                </div>
                <select
                  className="cli-select cli-select--tiny master-cli-select"
                  value={masterCliType}
                  onChange={handleMasterCliChange}
                  title={isEn ? 'Master Chat CLI' : '主控 CLI'}
                  aria-label={isEn ? 'Master Chat CLI' : '主控 CLI'}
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
                    {autoDispatch
                      ? `🤖 ${t('master.autoDispatchOn')}`
                      : `✋ ${t('master.autoDispatchOff')}`}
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
                          ? 'Auto-Report is ON — worker completions/errors enter the Result Queue and notify Master'
                          : '事件驱动回报队列已开启：分控完成/失败/需确认时入队并唤醒主控'
                        : isEn
                          ? 'Auto-Report is OFF — results still queue silently without waking Master'
                          : '自动通知已关闭：分控结果仍静默入队，点击恢复自动唤醒主控'
                    }
                  >
                    {autoReport ? `📡 ${t('master.autoReportOn')}` : `🔕 ${t('master.autoReportOff')}`}
                  </button>
                  <button
                    type="button"
                    className={`master-approval-pill ${interruptOnReport ? 'is-dispatch-on' : 'is-muted'}`}
                    onClick={handleInterruptToggle}
                    disabled={busy}
                    data-testid="master-interrupt-report-toggle"
                    title={
                      interruptOnReport
                        ? isEn
                          ? 'Real-time Queue Interrupt ON — politely interrupts Master (ESC) when new worker results arrive so Master can decide whether to pull them'
                          : '队列实时打断已开启：分控有新结果入队时实时发 ESC 礼貌打断主控，由主控自主决定是否拉取'
                        : isEn
                          ? 'Real-time Queue Interrupt OFF — Master is notified only when idle'
                          : '队列实时打断已关闭：仅在主控空闲时推送队列更新通知'
                    }
                  >
                    {interruptOnReport
                      ? isEn
                        ? '⚡ Live Interrupt'
                        : '⚡ 实时打断'
                      : isEn
                        ? '⏸ Idle Notify'
                        : '⏸ 空闲通知'}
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
                    {requireApproval
                      ? `🛡️ ${t('master.approvalRequired')}`
                      : `⚡ ${t('master.autoApprove')}`}
                    {pendingCount > 0 && (
                      <span className="master-approval-pill-count">{pendingCount}</span>
                    )}
                  </button>
                </div>
                <div className="master-session-btns">
                  {masterStartedBefore ? (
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
                    disabled={busy || !masterLive}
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
                      <p className="master-approval-summary">
                        {item.summary || actionLabel(item.action, t)}
                      </p>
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
                          <div
                            className={`master-history-row is-${item.status || 'resolved'}`}
                            key={item.id}
                          >
                            <span className="master-history-action">
                              {actionLabel(item.action, t)}
                            </span>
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

            {handoffList.length > 0 && (
              <section className="master-intake-handoffs" data-testid="master-intake-handoffs">
                <div className="master-intake-handoffs-head">
                  <span className="master-intake-handoffs-title">
                    📥 {t('intake.queueTitle')}
                    {queuedHandoffs.length > 0 && <em>{queuedHandoffs.length}</em>}
                  </span>
                  {finishedHandoffs.length > 0 && (
                    <button
                      type="button"
                      className="btn tiny master-clear-btn"
                      onClick={() => onClearIntakeHandoffs?.()}
                      disabled={busy || Boolean(handoffBusyId)}
                    >
                      {t('intake.clearFinished')}
                    </button>
                  )}
                </div>

                {queuedHandoffs.map((item) => renderHandoffCard(item, { showJumpToIntake: true }))}

                {finishedHandoffs.length > 0 && (
                  <details
                    className="master-dispatch-finished"
                    open={queuedHandoffs.length === 0 && finishedHandoffs.length <= 2}
                  >
                    <summary>
                      {t('intake.finishedGroup', { count: finishedHandoffs.length })}
                    </summary>
                    <div className="master-dispatch-finished-list">
                      {finishedHandoffs
                        .slice(0, 10)
                        .map((item) => renderHandoffCard(item, { showJumpToIntake: true }))}
                    </div>
                  </details>
                )}
              </section>
            )}

            {queueList.length > 0 && (
              <section className="master-dispatches" data-testid="master-result-queue">
                <div className="master-dispatches-head">
                  <span className="master-dispatches-title">
                    📬 {isEn ? 'Worker Result Queue' : '分控回报队列'}
                    {openQueueItems.length > 0 && (
                      <em>
                        {isEn
                          ? `${openQueueItems.length} unconsumed`
                          : `${openQueueItems.length} 待主控签收`}
                      </em>
                    )}
                  </span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {openQueueItems.length > 0 && (
                      <button
                        type="button"
                        className="btn tiny primary"
                        onClick={() => onNotifyQueue?.(true)}
                        disabled={busy}
                        title={
                          isEn
                            ? 'Send queue update signal to Master immediately (interrupts if running)'
                            : '立即向主控推送队列更新信号（运行中将礼貌打断）'
                        }
                      >
                        {isEn ? '⚡ Notify' : '⚡ 通知主控'}
                      </button>
                    )}
                    {resolvedQueueItems.length > 0 && (
                      <button
                        type="button"
                        className="btn tiny master-clear-btn"
                        onClick={() => onClearQueue?.()}
                        disabled={busy}
                      >
                        {isEn ? 'Clear' : '清理已处理'}
                      </button>
                    )}
                  </div>
                </div>

                {openQueueItems.slice(0, 6).map((qItem) => {
                  const stateLabel =
                    qItem.state === 'pending'
                      ? isEn
                        ? 'Pending notify'
                        : '待通知'
                      : isEn
                        ? 'Notified · awaiting pull'
                        : '已通知·待主控取';
                  return (
                    <article
                      className={`master-dispatch-card is-${qItem.event || 'completed'}`}
                      key={qItem.id}
                      data-testid={`master-queue-item-${qItem.state}`}
                    >
                      <div className="master-dispatch-line">
                        <span className={`master-dispatch-pill is-${qItem.event || 'completed'}`}>
                          #{qItem.seq} · {stateLabel}
                        </span>
                        <span className="master-dispatch-target" title={qItem.worker}>
                          <strong>{qItem.key || String(qItem.dispatchId || '').slice(0, 8)}</strong>
                          <em> · {qItem.worker}</em>
                        </span>
                        <button
                          type="button"
                          className="btn tiny"
                          title={isEn ? 'Dismiss from queue' : '忽略并移出待消费队列'}
                          onClick={() => onDismissQueueItem?.(qItem.id)}
                        >
                          ✕
                        </button>
                      </div>
                      {(qItem.oneLineSummary || qItem.goal) && (
                        <p className="master-dispatch-snippet">
                          {qItem.oneLineSummary || qItem.goal}
                        </p>
                      )}
                    </article>
                  );
                })}

                {resolvedQueueItems.length > 0 && (
                  <details className="master-dispatch-finished">
                    <summary>
                      {isEn
                        ? `Claimed / Dismissed (${resolvedQueueItems.length})`
                        : `主控已签收 / 已忽略（${resolvedQueueItems.length}）`}
                    </summary>
                    <div className="master-dispatch-finished-list">
                      {resolvedQueueItems.slice(0, 8).map((qItem) => (
                        <div
                          className="master-history-row"
                          key={qItem.id}
                          style={{ padding: '4px 8px', fontSize: 11 }}
                        >
                          <span className="master-history-action">#{qItem.seq}</span>
                          <span className="master-history-summary">
                            {qItem.key || String(qItem.dispatchId || '').slice(0, 8)} ·{' '}
                            {qItem.oneLineSummary || qItem.goal}
                          </span>
                          <span className="master-history-status">
                            {qItem.state === 'claimed'
                              ? isEn
                                ? 'Claimed'
                                : '已签收'
                              : isEn
                                ? 'Dismissed'
                                : '已忽略'}
                          </span>
                        </div>
                      ))}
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
          </>
        ) : (
          selectedIntake && (
            <>
              <header className="master-head master-head--intake" data-testid="intake-head">
                <div className="master-head-row">
                  <span className={`status-dot tone-${selectedIntakeMeta.tone}`} />
                  <div className="master-head-title">
                    {editingIntakeId === selectedIntake.id ? (
                      <input
                        className="intake-rename-input"
                        autoFocus
                        value={intakeTitleDraft}
                        onChange={(event) => setIntakeTitleDraft(event.target.value)}
                        onBlur={() => commitRenameIntake(selectedIntake)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                          if (event.key === 'Escape') setEditingIntakeId('');
                        }}
                      />
                    ) : (
                      <strong
                        className="intake-title-editable"
                        title={t('intake.renameHint')}
                        onDoubleClick={() => beginRenameIntake(selectedIntake)}
                      >
                        💬 {selectedIntake.title}
                      </strong>
                    )}
                    <span style={{ color: selectedIntakeMeta.color }}>
                      {selectedIntakeMeta.label} · {t('intake.roleBadge')}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn small"
                    title={t('intake.rename')}
                    onClick={() => beginRenameIntake(selectedIntake)}
                  >
                    ✎
                  </button>
                  <select
                    className="cli-select cli-select--tiny master-cli-select"
                    value={selectedIntake.cliType || 'agy'}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (!next || next === selectedIntake.cliType) return;
                      onUpdateIntake?.(selectedIntake.id, { cliType: next });
                      if (selectedIntakeLive) onNotify?.(t('intake.cliRunningNote'), 'info');
                    }}
                    title={t('intake.cliSelect')}
                    aria-label={t('intake.cliSelect')}
                  >
                    {AI_CLI_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id}>
                        {cliOptionLabel(option, clis, lang)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="master-head-row master-head-row--controls">
                  <div className="intake-delivery-control">
                    <span className="intake-delivery-label">{t('intake.deliveryPolicy')}</span>
                    <select
                      className="cli-select cli-select--tiny intake-mode-select"
                      value={selectedIntake.deliveryMode || 'immediate'}
                      data-testid="intake-delivery-mode"
                      onChange={(event) =>
                        onUpdateIntake?.(selectedIntake.id, { deliveryMode: event.target.value })
                      }
                    >
                      {DELIVERY_MODES.map((mode) => (
                        <option key={mode} value={mode}>
                          {deliveryModeIcon(mode)} {deliveryModeLabel(mode, t)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="master-session-btns">
                    {selectedIntakeStarted ? (
                      <button
                        type="button"
                        className="icon-btn small"
                        title={t('intake.restart')}
                        onClick={() => onRestartIntake?.(selectedIntake.id)}
                        disabled={busy}
                      >
                        ↻
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="icon-btn small master-start-btn"
                        title={t('intake.start')}
                        onClick={() => onStartIntake?.(selectedIntake.id)}
                        disabled={busy}
                      >
                        ▶
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn small"
                      title={t('intake.stop')}
                      onClick={() => onStopIntake?.(selectedIntake.id)}
                      disabled={busy || !selectedIntakeLive}
                    >
                      ■
                    </button>
                    <button
                      type="button"
                      className="icon-btn small"
                      title={t('intake.reset')}
                      onClick={() => onResetIntake?.(selectedIntake.id)}
                      disabled={busy}
                    >
                      ⟲
                    </button>
                    <button
                      type="button"
                      className="icon-btn small"
                      title={t('intake.delete')}
                      onClick={(event) => handleDeleteIntake(selectedIntake, event)}
                      disabled={busy}
                    >
                      ×
                    </button>
                  </div>
                </div>
              </header>

              <section className="master-intake-banner" data-testid="intake-status-banner">
                <div className="master-intake-banner-row">
                  <span
                    className={`intake-master-state ${masterBusyNow ? 'is-busy' : 'is-idle'}`}
                  >
                    <i />
                    {masterBusyNow
                      ? activeDispatches.length > 0
                        ? t('intake.masterBusy', { count: activeDispatches.length })
                        : t('intake.masterBusyNoWorkers')
                      : t('intake.masterIdle')}
                  </span>
                  <button
                    type="button"
                    className="btn tiny"
                    onClick={() => onSelectAgent?.(masterId)}
                  >
                    ★ {t('intake.switchToMaster')}
                  </button>
                </div>

                {selectedIntakePending.length > 0 && (
                  <div className="master-intake-banner-cards">
                    {selectedIntakePending.map((item) =>
                      renderHandoffCard(item, { showJumpToIntake: false })
                    )}
                  </div>
                )}

                {selectedIntakePending.length === 0 && selectedIntakeLatestDelivered && (
                  <div className="intake-delivered-strip">
                    <span>
                      ✓ {t('intake.deliveredSummary', { title: selectedIntakeLatestDelivered.title })}
                    </span>
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => onSelectAgent?.(masterId)}
                    >
                      ↗ {t('intake.viewInMaster')}
                    </button>
                  </div>
                )}
              </section>
            </>
          )
        )}

        {/* Persistent Multi-Terminal Host: keeps Master + all started Intakes alive when switching */}
        <div className="master-term-body" data-testid="master-term-body">
          {/* Master terminal slot */}
          <div
            className={`master-term-slot ${isMasterSelected ? 'is-active' : ''}`}
            data-agent-id={masterId}
          >
            {masterLive || masterStartedBefore ? (
              <>
                <TerminalView
                  key={`${masterId}:${epoch || 0}`}
                  convId={masterId}
                  cliType={masterCliType}
                  live={masterLive}
                  compact
                  onNotify={onNotify}
                />
                {!masterLive && (
                  <div
                    className={`master-term-standby ${masterStatus === 'starting' ? 'is-busy' : ''}`}
                  >
                    <div className="master-term-standby-card">
                      <span className="status-dot" style={{ color: masterMeta.color }} />
                      <strong>{t('master.termStandby')}</strong>
                      <span
                        className="master-term-standby-state"
                        style={{ color: masterMeta.color }}
                      >
                        {masterMeta.label}
                      </span>
                      <button
                        type="button"
                        className="btn tiny primary"
                        onClick={() => onRestart?.()}
                        disabled={busy || masterStatus === 'starting' || masterStatus === 'stopping'}
                      >
                        ↻ {t('master.restart')}
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="master-empty-card">
                <span className="master-empty-kicker">TIER 2 · SUPERAGENT MASTER ROUTER</span>
                <h3>{t('master.emptyTitle')}</h3>
                <p className="master-empty-lead">{t('master.emptyLead')}</p>
                <ul className="master-empty-bullets">
                  <li>{t('master.emptyBullet1')}</li>
                  <li>{t('master.emptyBullet2')}</li>
                  <li>{t('intake.masterBullet3')}</li>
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

          {/* Mounted Intake terminal slots */}
          {mountedIntakes.map((item) => {
            const itemSelected = item.id === activeAgentId;
            const itemStatus = item.status || 'idle';
            const itemLive = isLive(itemStatus);
            const itemStarted = Boolean(item.startedBefore) || itemLive;
            const itemMeta = statusMeta(itemStatus, lang);
            const itemEpoch = (intakeEpochs && intakeEpochs[item.id]) || 0;
            return (
              <div
                key={item.id}
                className={`master-term-slot ${itemSelected ? 'is-active' : ''}`}
                data-agent-id={item.id}
              >
                {itemLive || itemStarted ? (
                  <>
                    <TerminalView
                      key={`${item.id}:${itemEpoch}`}
                      convId={item.id}
                      cliType={item.cliType || 'claude'}
                      live={itemLive}
                      compact
                      onNotify={onNotify}
                    />
                    {!itemLive && (
                      <div
                        className={`master-term-standby ${itemStatus === 'starting' ? 'is-busy' : ''}`}
                      >
                        <div className="master-term-standby-card">
                          <span className="status-dot" style={{ color: itemMeta.color }} />
                          <strong>{t('intake.termStandby')}</strong>
                          <span
                            className="master-term-standby-state"
                            style={{ color: itemMeta.color }}
                          >
                            {itemMeta.label}
                          </span>
                          <button
                            type="button"
                            className="btn tiny primary"
                            onClick={() => onRestartIntake?.(item.id)}
                            disabled={
                              busy || itemStatus === 'starting' || itemStatus === 'stopping'
                            }
                          >
                            ↻ {t('intake.restart')}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="master-empty-card master-empty-card--intake">
                    <span className="master-empty-kicker">TIER 1 · GRILL-ME INTAKE AGENT</span>
                    <h3>{t('intake.emptyTitle')}</h3>
                    <p className="master-empty-lead">{t('intake.emptyLead')}</p>
                    <ul className="master-empty-bullets">
                      <li>{t('intake.emptyBullet1')}</li>
                      <li>{t('intake.emptyBullet2')}</li>
                      <li>{t('intake.emptyBullet3')}</li>
                    </ul>
                    <button
                      type="button"
                      className="btn primary full master-empty-start"
                      onClick={() => onStartIntake?.(item.id)}
                      disabled={busy}
                    >
                      {busy ? '…' : t('intake.emptyStart')}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Right vertical Agent Rail: pinned single Master at top + concurrent Intake Agents below */}
      <aside className="master-rail" data-testid="master-agent-rail">
        <div className="master-rail-section master-rail-section--master">
          <div className="master-rail-head">
            <span>{t('intake.railMasterTitle')}</span>
            <em>1</em>
          </div>
          <button
            type="button"
            className={`master-rail-item is-master ${isMasterSelected ? 'is-active' : ''}`}
            data-testid="rail-master-item"
            onClick={() => onSelectAgent?.(masterId)}
            title={t('master.title')}
          >
            <div className="master-rail-item-top">
              <span className={`status-dot tone-${masterMeta.tone}`} />
              <strong className="master-rail-item-name">★ {t('intake.railMasterLabel')}</strong>
            </div>
            <div className="master-rail-item-meta">
              <span className="master-rail-cli">{cliMeta(masterCliType, lang).short}</span>
              <span className="master-rail-status" style={{ color: masterMeta.color }}>
                {masterMeta.short}
              </span>
              {queuedHandoffs.length > 0 && (
                <span
                  className="master-rail-badge is-intake"
                  title={t('intake.queueCountTip', { count: queuedHandoffs.length })}
                >
                  📥{queuedHandoffs.length}
                </span>
              )}
              {activeDispatches.length > 0 && (
                <span
                  className="master-rail-badge is-dispatch"
                  title={t('master.dispatchActiveCount', { count: activeDispatches.length })}
                >
                  🤖{activeDispatches.length}
                </span>
              )}
              {pendingCount > 0 && (
                <span className="master-rail-badge is-approval">{pendingCount}</span>
              )}
            </div>
          </button>
        </div>

        <div className="master-rail-divider" />

        <div className="master-rail-section master-rail-section--intakes">
          <div className="master-rail-head">
            <span>
              {t('intake.railIntakeTitle')}
              {intakes.length > 0 && <em>{intakes.length}</em>}
            </span>
            <button
              type="button"
              className="master-rail-add"
              data-testid="intake-create-btn"
              title={t('intake.createTip')}
              onClick={() => onCreateIntake?.()}
              disabled={busy}
            >
              + {t('intake.newBtn')}
            </button>
          </div>

          <div className="master-rail-list">
            {intakes.length === 0 ? (
              <div className="master-rail-empty">
                <p>{t('intake.railEmptyHint')}</p>
                <button
                  type="button"
                  className="btn tiny primary full"
                  onClick={() => onCreateIntake?.()}
                  disabled={busy}
                >
                  + {t('intake.createFirst')}
                </button>
              </div>
            ) : (
              intakes.map((item) => {
                const selected = item.id === activeAgentId;
                const itemMeta = statusMeta(item.status || 'idle', lang);
                const itemCli = cliMeta(item.cliType || 'claude', lang);
                const itemQueued = handoffList.some(
                  (h) => h && h.intakeId === item.id && (h.status === 'queued' || h.status === 'delivering')
                );
                const stage = itemQueued ? 'queued' : item.stage || 'interviewing';
                return (
                  <div
                    key={item.id}
                    className={`master-rail-item is-intake ${selected ? 'is-active' : ''}`}
                    data-testid={`rail-intake-item-${item.id}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelectAgent?.(item.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onSelectAgent?.(item.id);
                      }
                    }}
                    title={`${item.title} (${intakeStageLabel(stage, t)})`}
                  >
                    <div className="master-rail-item-top">
                      <span className={`status-dot tone-${itemMeta.tone}`} />
                      <strong className="master-rail-item-name">{item.title}</strong>
                      <button
                        type="button"
                        className="master-rail-del"
                        title={t('intake.delete')}
                        aria-label={t('intake.delete')}
                        onClick={(event) => handleDeleteIntake(item, event)}
                      >
                        ×
                      </button>
                    </div>
                    <div className="master-rail-item-meta">
                      <span className="master-rail-cli">{itemCli.short}</span>
                      <span className={`master-rail-stage is-${stage}`}>
                        {intakeStageLabel(stage, t)}
                      </span>
                      <span
                        className="master-rail-mode"
                        title={deliveryModeLabel(item.deliveryMode, t)}
                      >
                        {deliveryModeIcon(item.deliveryMode)}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
