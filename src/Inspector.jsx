import React, { useEffect, useRef, useState } from 'react';
import { CLI_OPTIONS, cliMeta, cliOptionLabel } from './api.js';
import { activityOf, formatActivity, isLive, statusMeta, timeAgo } from './status.js';
import { useI18n } from './i18n.js';
import { FirstMessageBubble, useFirstMessageTip } from './FirstMessageTip.jsx';
import { ProjectSkillLibraryCard, resolveMountedSkills } from './SkillLibraryPanel.jsx';
import MasterChatPanel from './MasterChatPanel.jsx';
import { confirmDialog } from './confirm.js';
import PathAutocompleteInput from './PathAutocompleteInput.jsx';

const SWATCHES = ['#e8b45f', '#6fcf97', '#e07a8b', '#6aa9f0', '#b79bf0', '#8b9bb4', '#62c6c9'];
const TASK_FIELDS = ['why', 'discussed', 'steps', 'progress', 'blocker', 'next'];

// 复杂对话（自身 + 子 CC）的聚合状态，与 NodeCard 保持一致。
const AGGREGATE_ORDER = ['waiting', 'running', 'starting', 'stopping', 'exited', 'stopped'];

function aggregateStatus(members) {
  for (const status of AGGREGATE_ORDER) {
    if (members.some((conv) => conv.status === status)) return status;
  }
  return members[0]?.status || 'idle';
}

function latestActivity(members) {
  let best = null;
  let bestAt = -Infinity;
  for (const conv of members) {
    const value = activityOf(conv);
    if (!value) continue;
    const at = new Date(value).getTime();
    if (Number.isFinite(at) && at > bestAt) {
      best = value;
      bestAt = at;
    }
  }
  return best;
}

const PROJECT_TIPS_EN = [
  'Right-click an empty area of the canvas to add a task group.',
  'Click “+ Chat” inside the task group.',
  'Click a chat to preview its first human prompt; double-click to open it and launch the selected CLI in the terminal.',
  'The process keeps running after the terminal collapses; amber means it is waiting for you.',
];
const PROJECT_TIPS_ZH = [
  '在画布空白处右键，新增一个任务组。',
  '在任务组里点击「+ 对话」。',
  '单击对话查看首条人类提示词，双击进入对话并在终端里启动所选 CLI。',
  '终端收起后进程仍在后台运行，黄色代表等你处理。',
];

export default function Inspector({
  state,
  node,
  claude,
  clis,
  selectedCli,
  onSelectCli,
  onSaveNode,
  onAddConversation,
  onOpenConv,
  onDeleteConversation,
  onRenameConversation,
  onDeleteNode,
  onDuplicateNode,
  onAIGenerate,
  onShowContext,
  onOpenWorkdoc,
  onOpenGlobalDoc,
  onOpenFolder,
  onOpenSettings,
  skillCatalog,
  skillsLoading,
  onRefreshSkills,
  onSyncLocalSkill,
  onToggleNodeSkill,
  onToggleProjectSkill,
  onUpdateNodeSkills,
  onOpenSkillPicker,
  // Right sidebar tabs + resizing + Global Master Chat
  activeTab = 'inspector',
  onChangeTab,
  width,
  onResizeWidth,
  masterChat,
  masterApprovals,
  masterDispatches,
  masterQueue,
  intakeChats,
  intakeHandoffs,
  selectedMasterAgentId,
  onSelectMasterAgent,
  masterBusy,
  masterEpoch,
  intakeEpochs,
  onStartMaster,
  onRestartMaster,
  onStopMaster,
  onResetMaster,
  onUpdateMaster,
  onApproveMaster,
  onRejectMaster,
  onClearMasterApprovals,
  onCancelMasterDispatch,
  onRetryMasterDispatch,
  onClearMasterDispatches,
  onNotifyMasterQueue,
  onDismissMasterQueueItem,
  onClearMasterQueue,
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
  onNotify,
}) {
  const { t, isEn, lang } = useI18n();
  const [draft, setDraft] = useState(null);
  const [task, setTask] = useState(null);
  const [editingConvId, setEditingConvId] = useState(null);
  const [convTitle, setConvTitle] = useState('');
  const { tip, show, keepOpen, scheduleHide } = useFirstMessageTip();
  const clickTimerRef = useRef(0);
  const suppressLeaveRef = useRef(false);
  useEffect(() => () => window.clearTimeout(clickTimerRef.current), []);
  const activeCli = selectedCli || 'claude';

  const startRename = (conv) => {
    setEditingConvId(conv.id);
    setConvTitle(conv.title || '');
  };

  const commitRename = (conv) => {
    setEditingConvId(null);
    onRenameConversation(conv, convTitle);
  };

  useEffect(() => {
    if (!node) {
      setDraft(null);
      setTask(null);
      return;
    }
    setDraft({
      title: node.title || '',
      subtitle: node.subtitle || '',
      cwd: node.cwd || '',
    });
    setTask({ ...(node.taskCard || {}) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id, node?.taskCard]);

  const totalConversations = (state.nodes || []).reduce(
    (sum, item) => sum + (item.conversations?.length || 0),
    0
  );
  const liveConversations = (state.nodes || []).reduce(
    (sum, item) => sum + (item.conversations || []).filter((conv) => isLive(conv.status)).length,
    0
  );

  const maxSidebarWidth =
    typeof window !== 'undefined' && window.innerWidth
      ? Math.max(960, Math.round(window.innerWidth - 120))
      : 1800;
  const sidebarWidth =
    Number(width) > 0 ? Math.max(380, Math.min(maxSidebarWidth, Math.round(width))) : 580;
  const masterInfo = masterChat || state.masterChat || null;
  const masterLive = isLive(masterInfo?.status);
  const masterMeta = statusMeta(masterInfo?.status || 'idle', lang);
  const pendingMasterCount = (Array.isArray(masterApprovals) ? masterApprovals : []).filter(
    (item) => item && item.status === 'pending'
  ).length;
  const activeDispatchCount = (Array.isArray(masterDispatches) ? masterDispatches : []).filter(
    (item) =>
      item &&
      ['waiting_deps', 'queued', 'starting', 'running', 'awaiting_human'].includes(item.status)
  ).length;
  const queuedIntakeCount = (Array.isArray(intakeHandoffs) ? intakeHandoffs : []).filter(
    (item) => item && (item.status === 'queued' || item.status === 'delivering')
  ).length;

  // Drag the left edge to resize the sidebar (380px – viewport-120px, persisted by App).
  const startResize = (event) => {
    if (!onResizeWidth) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    document.body.classList.add('is-resizing-inspector');
    const onMove = (moveEvent) => {
      const liveMax =
        typeof window !== 'undefined' && window.innerWidth
          ? Math.max(960, Math.round(window.innerWidth - 120))
          : 1800;
      const next = Math.max(
        380,
        Math.min(liveMax, Math.round(startWidth + (startX - moveEvent.clientX)))
      );
      onResizeWidth(next);
    };
    const onUp = () => {
      document.body.classList.remove('is-resizing-inspector');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Double-click the left edge to quickly toggle between wide mode (~72% viewport) and default (580px).
  const toggleWideSidebar = () => {
    if (!onResizeWidth) return;
    const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1440;
    const wideWidth = Math.max(820, Math.min(vw - 120, Math.round(vw * 0.72)));
    onResizeWidth(sidebarWidth >= wideWidth - 40 ? 580 : wideWidth);
  };

  // Shared shell: both the project overview and task-group views keep the
  // Master Chat panel mounted (CSS-hidden on the Inspector tab) so switching
  // tabs never disconnects the live xterm.js terminal.
  const renderShell = (inspectorContent, withBubble) => (
    <aside
      className="inspector"
      data-active-tab={activeTab}
      style={{ '--inspector-width': `${sidebarWidth}px` }}
    >
      <div
        className="inspector-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={isEn ? 'Drag to resize right sidebar (double-click to toggle wide)' : '拖拽调整右侧栏宽度（双击快速切换宽屏）'}
        title={isEn ? 'Drag to resize · Double-click to toggle wide mode' : '拖拽调宽 · 双击快速切换宽屏'}
        onPointerDown={startResize}
        onDoubleClick={toggleWideSidebar}
      />
      <div className="inspector-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'master'}
          className={`inspector-tab ${activeTab === 'master' ? 'is-active' : ''}`}
          onClick={() => onChangeTab?.('master')}
          data-testid="inspector-tab-master"
        >
          <span className="inspector-tab-icon">⚡</span>
          {t('inspector.tabMaster')}
          {masterLive && (
            <span className={`status-dot tone-${masterMeta.tone} inspector-tab-dot`} />
          )}
          {pendingMasterCount > 0 && (
            <span className="inspector-tab-badge">{pendingMasterCount}</span>
          )}
          {pendingMasterCount === 0 && activeDispatchCount > 0 && (
            <span className="inspector-tab-badge inspector-tab-badge--dispatch">
              {activeDispatchCount}
            </span>
          )}
          {pendingMasterCount === 0 && activeDispatchCount === 0 && queuedIntakeCount > 0 && (
            <span className="inspector-tab-badge inspector-tab-badge--intake">
              {queuedIntakeCount}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'inspector'}
          className={`inspector-tab ${activeTab === 'inspector' ? 'is-active' : ''}`}
          onClick={() => onChangeTab?.('inspector')}
          data-testid="inspector-tab-inspector"
        >
          <span className="inspector-tab-icon">◧</span>
          {t('inspector.tabInspector')}
        </button>
      </div>
      <div
        className={`inspector-pane inspector-pane--master ${activeTab === 'master' ? 'is-active' : ''}`}
      >
        <MasterChatPanel
          state={state}
          masterChat={masterInfo}
          approvals={masterApprovals}
          dispatches={masterDispatches}
          resultQueue={masterQueue}
          intakeChats={intakeChats}
          intakeHandoffs={intakeHandoffs}
          selectedAgentId={selectedMasterAgentId}
          onSelectAgent={onSelectMasterAgent}
          clis={clis}
          busy={masterBusy}
          epoch={masterEpoch}
          intakeEpochs={intakeEpochs}
          onStart={onStartMaster}
          onRestart={onRestartMaster}
          onStop={onStopMaster}
          onReset={onResetMaster}
          onChangeCli={(cliType) => onUpdateMaster?.({ cliType })}
          onToggleApproval={(next) => onUpdateMaster?.({ requireApproval: next })}
          onToggleAutoDispatch={(next) => onUpdateMaster?.({ autoDispatch: next })}
          onToggleAutoReport={(next) => onUpdateMaster?.({ autoReport: next })}
          onToggleInterruptOnReport={(next) => onUpdateMaster?.({ interruptOnReport: next })}
          onApproveAction={onApproveMaster}
          onRejectAction={onRejectMaster}
          onClearApprovals={onClearMasterApprovals}
          onCancelDispatch={onCancelMasterDispatch}
          onRetryDispatch={onRetryMasterDispatch}
          onClearDispatches={onClearMasterDispatches}
          onNotifyQueue={onNotifyMasterQueue}
          onDismissQueueItem={onDismissMasterQueueItem}
          onClearQueue={onClearMasterQueue}
          onCreateIntake={onCreateIntake}
          onUpdateIntake={onUpdateIntake}
          onDeleteIntake={onDeleteIntake}
          onStartIntake={onStartIntake}
          onRestartIntake={onRestartIntake}
          onStopIntake={onStopIntake}
          onResetIntake={onResetIntake}
          onDeliverIntakeHandoff={onDeliverIntakeHandoff}
          onCancelIntakeHandoff={onCancelIntakeHandoff}
          onClearIntakeHandoffs={onClearIntakeHandoffs}
          onOpenConv={onOpenConv}
          onNotify={onNotify}
        />
      </div>
      <div
        className={`inspector-pane inspector-pane--inspector ${activeTab === 'inspector' ? 'is-active' : ''}`}
      >
        {inspectorContent}
      </div>
      {withBubble && <FirstMessageBubble tip={tip} onKeepOpen={keepOpen} onScheduleHide={scheduleHide} />}
    </aside>
  );

  if (!node || !draft || !task) {
    const tips = isEn ? PROJECT_TIPS_EN : PROJECT_TIPS_ZH;
    return renderShell(
      <>
        <div className="inspector-head">
          <span className="kicker">{t('inspector.project')}</span>
          <h2>{state.project?.name || 'DevAtlas'}</h2>
        </div>
        <div className="project-summary">
          <div className="summary-grid">
            <div>
              <strong>{(state.nodes || []).length}</strong>
              <span>{isEn ? 'Groups' : '任务组'}</span>
            </div>
            <div>
              <strong>{totalConversations}</strong>
              <span>{isEn ? 'Chats' : '对话'}</span>
            </div>
            <div>
              <strong>{liveConversations}</strong>
              <span>{isEn ? 'Running' : '运行中'}</span>
            </div>
          </div>
          <div className="root-card">
            <span>{t('settings.projectRoot')}</span>
            <code>{state.project?.root}</code>
            <button className="btn tiny" onClick={() => onOpenFolder(null)}>
              {isEn ? t('inspector.openFolder') : '打开目录'}
            </button>
          </div>
          <ProjectSkillLibraryCard
            state={state}
            catalog={skillCatalog}
            loading={skillsLoading}
            onRefresh={onRefreshSkills}
            onSyncLocal={onSyncLocalSkill}
            onToggleNodeSkill={onToggleNodeSkill}
            onToggleProjectSkill={onToggleProjectSkill}
            onOpenModal={onOpenSkillPicker}
          />
          <div className={`claude-card ${claude?.found ? 'ok' : 'bad'}`}>
            <div className="claude-line">
              <i />
              <strong>
                {claude?.found
                  ? t('inspector.cliReady', { cli: 'Claude Code' })
                  : t('inspector.cliMissing', { cli: 'Claude Code' })}
              </strong>
            </div>
            {claude?.found ? (
              <code title={claude.cli}>{claude.version || 'version unknown'}</code>
            ) : (
              <p>{claude?.hint || t('inspector.cliMissingHint')}</p>
            )}
          </div>
          <div className="tips">
            <h3>{isEn ? 'Getting Started' : '怎么开始'}</h3>
            <ol>
              {tips.map((tipText) => (
                <li key={tipText}>{tipText}</li>
              ))}
            </ol>
          </div>
        </div>
      </>,
      false
    );
  }

  const commitDraft = () => {
    const patch = {};
    if (draft.title !== node.title) patch.title = draft.title;
    if (draft.subtitle !== node.subtitle) patch.subtitle = draft.subtitle;
    if (draft.cwd !== node.cwd) patch.cwd = draft.cwd;
    if (Object.keys(patch).length) onSaveNode(node.id, patch);
  };

  const commitTask = () => {
    onSaveNode(node.id, {
      taskCard: {
        ...task,
        percent: Math.max(0, Math.min(100, Number(task.percent) || 0)),
      },
    });
  };

  const percent = Math.max(0, Math.min(100, Number(task.percent) || 0));

  // 外层只展示顶层对话；子 CC 封装在顶层对话内部，用 ◈ 标记聚合展示。
  const allConversations = node.conversations || [];
  const childrenByParent = new Map();
  for (const conv of allConversations) {
    if (!conv.parentConvId) continue;
    const list = childrenByParent.get(conv.parentConvId) || [];
    list.push(conv);
    childrenByParent.set(conv.parentConvId, list);
  }
  const topConversations = allConversations.filter((conv) => !conv.parentConvId);
  const mountedSkills = resolveMountedSkills(node.skills, skillCatalog);
  const pinnedCandidates = resolveMountedSkills(state.project?.pinnedSkills, skillCatalog).filter(
    (pin) =>
      !mountedSkills.some(
        (m) =>
          String(m.id).toLowerCase() === String(pin.id).toLowerCase() ||
          String(m.name).toLowerCase() === String(pin.name).toLowerCase()
      )
  );

  return renderShell(
    <>
      <div className="inspector-head">
        <span className="kicker" style={{ color: node.color }}>
          {t('inspector.taskGroup')}
        </span>
        <h2>{node.title}</h2>
        <div className="inspector-meta">
          {t('inspector.conversationsSubtitle', { count: topConversations.length })}
          {allConversations.length > topConversations.length
            ? t('inspector.moreChats', { count: allConversations.length - topConversations.length })
            : ''}{' '}
          {isEn
            ? ` · created ${timeAgo(node.createdAt, lang)}`
            : ` · ${timeAgo(node.createdAt, lang)}创建`}
        </div>
      </div>

      <div className="inspector-body">
        <section className="block">
          <label className="field">
            <span>{t('inspector.groupName')}</span>
            <input
              value={draft.title}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              onBlur={commitDraft}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
          </label>
          <label className="field">
            <span>{isEn ? 'Subtitle / Code' : '副标题 / 英文代号'}</span>
            <input
              value={draft.subtitle}
              onChange={(event) => setDraft({ ...draft, subtitle: event.target.value })}
              onBlur={commitDraft}
              placeholder={t('inspector.subtitlePlaceholder')}
            />
          </label>
          <label className="field">
            <span>
              {isEn ? 'Working Directory (relative to project root)' : '工作目录（相对项目根目录）'}
            </span>
            <PathAutocompleteInput
              mode="workspace"
              value={draft.cwd}
              onChange={(next) => setDraft({ ...draft, cwd: next })}
              onBlur={commitDraft}
              onSubmit={(next) => {
                setDraft({ ...draft, cwd: next });
                if (next !== node.cwd) onSaveNode(node.id, { cwd: next });
              }}
              placeholder={t('inspector.workingDirPlaceholder')}
              testId="inspector-cwd-input"
            />
          </label>
          <div className="field">
            <span>{isEn ? t('inspector.groupColor') : '组颜色'}</span>
            <div className="swatches">
              {SWATCHES.map((color) => (
                <button
                  key={color}
                  className={`swatch ${node.color === color ? 'is-active' : ''}`}
                  style={{ background: color }}
                  onClick={() => onSaveNode(node.id, { color })}
                  title={color}
                />
              ))}
            </div>
          </div>
        </section>

        <section className="block" data-testid="inspector-node-skills">
          <div className="block-title">
            <span>{isEn ? 'Task Card Skills' : '本卡专属加载 Skills'}</span>
            <span className="block-tools">
              <span className="block-percent">{mountedSkills.length}</span>
              <button
                type="button"
                className="btn tiny ai-chip"
                onClick={() => onOpenSkillPicker?.(node.id)}
              >
                + {isEn ? 'Select Skills' : '选择 Skill'}
              </button>
            </span>
          </div>
          <div className="inspector-skills-box">
            {mountedSkills.length === 0 ? (
              <p className="muted" style={{ margin: '2px 0 6px' }}>
                {isEn
                  ? 'No dedicated skills loaded yet. Different task cards can mount distinct skills to isolate agent context.'
                  : '暂未挂载专属 Skill。不同职责的任务卡可按需加载各自专属的本地或全局 CLI Skill，避免无关上下文干扰。'}
              </p>
            ) : (
              <div className="inspector-skill-tags">
                {mountedSkills.map((item) => (
                  <span
                    key={item.selector}
                    className="inspector-skill-tag"
                    style={{ '--skill-color': item.color }}
                    title={`${item.name} [${item.sourceShort}]\n${item.description || ''}\n${item.skillFile || ''}`}
                  >
                    <i>{item.sourceShort}</i>
                    <strong>{item.name}</strong>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateNodeSkills?.(
                          node.id,
                          (node.skills || []).filter((s) => s !== item.selector)
                        )
                      }
                      title={isEn ? 'Unload skill' : '卸载该 Skill'}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            {pinnedCandidates.length > 0 && (
              <div className="inspector-pinned-quick">
                <span className="ipq-label">
                  {isEn ? 'Quick mount from Project Pinned:' : '从项目收藏一键挂载：'}
                </span>
                <div className="ipq-list">
                  {pinnedCandidates.map((pin) => (
                    <button
                      key={pin.id}
                      type="button"
                      className="ipq-chip"
                      onClick={() =>
                        onUpdateNodeSkills?.(node.id, [...(node.skills || []), pin.id])
                      }
                    >
                      + {pin.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="block">
          <div className="block-title">
            <span>{t('inspector.taskCard')}</span>
            <span className="block-tools">
              <button
                className="btn tiny"
                onClick={() => onOpenWorkdoc?.(node.id, 'task')}
                title={t('inspector.workdocTip')}
              >
                ▤ {t('inspector.workdoc')}
              </button>
              <button
                className="btn tiny ai-chip"
                onClick={() => onAIGenerate?.('task', node)}
                title={
                  isEn
                    ? t('inspector.aiCompleteTip')
                    : '用 Claude Code 根据全局上下文补全任务卡'
                }
              >
                ✦ {t('inspector.aiComplete')}
              </button>
              <span className="block-percent">{percent}%</span>
            </span>
          </div>
          <div className="progress-editor">
            <input
              type="range"
              min="0"
              max="100"
              value={percent}
              onChange={(event) => setTask({ ...task, percent: Number(event.target.value) })}
              onMouseUp={commitTask}
              style={{ '--progress': `${percent}%` }}
            />
            <input
              type="number"
              min="0"
              max="100"
              value={percent}
              onChange={(event) => setTask({ ...task, percent: Number(event.target.value) })}
              onBlur={commitTask}
            />
          </div>
          {TASK_FIELDS.map((key) => (
            <label className="field" key={key}>
              <span>{t(`inspector.field.${key}`)}</span>
              <textarea
                rows={key === 'why' || key === 'steps' ? 3 : 2}
                value={task[key] || ''}
                placeholder={t(`inspector.field.${key}Placeholder`)}
                onChange={(event) => setTask({ ...task, [key]: event.target.value })}
              />
            </label>
          ))}
          <button className="btn primary full" onClick={commitTask}>
            {t('inspector.saveTaskCard')}
          </button>
        </section>

        <section className="block">
          <div className="block-title">
            <span>{t('inspector.conversations')}</span>
            <span className="block-tools">
              <select
                className="cli-select cli-select--tiny"
                value={activeCli}
                title={t('inspector.cliSelectTip')}
                aria-label={t('inspector.cliSelectLabel')}
                onChange={(event) => onSelectCli?.(event.target.value)}
              >
                {CLI_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>
                    {cliOptionLabel(option, clis, lang)}
                  </option>
                ))}
              </select>
              <button className="btn tiny" onClick={() => onAddConversation(node.id, activeCli)}>
                {t('node.addChat')}
              </button>
            </span>
          </div>
          <div className="inspector-convs">
            {topConversations.length === 0 && (
              <p className="muted">
                {isEn
                  ? 'No chats yet. Each chat gets its own CLI terminal.'
                  : '还没有对话。每个对话对应一个独立的 CLI 终端。'}
              </p>
            )}
            {topConversations.map((conv) => {
              const children = childrenByParent.get(conv.id) || [];
              const members = [conv, ...children];
              const memberCount = members.length;
              const isComplex = conv.windowMode === 'multi' || children.length > 0;
              const meta = statusMeta(isComplex ? aggregateStatus(members) : conv.status, lang);
              const lastActive = isComplex ? latestActivity(members) : activityOf(conv);
              const convCli = cliMeta(conv.cliType, lang);
              return (
                <div
                  className={`inspector-conv ${isComplex ? 'is-complex' : ''}`}
                  key={conv.id}
                  onMouseLeave={() => {
                    window.clearTimeout(clickTimerRef.current);
                    if (suppressLeaveRef.current) {
                      suppressLeaveRef.current = false;
                      return;
                    }
                    scheduleHide(200);
                  }}
                >
                  {editingConvId === conv.id ? (
                    <input
                      className="conv-rename"
                      autoFocus
                      value={convTitle}
                      onChange={(event) => setConvTitle(event.target.value)}
                      onBlur={() => commitRename(conv)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur();
                        if (event.key === 'Escape') {
                          setEditingConvId(null);
                        }
                      }}
                    />
                  ) : (
                    <>
                      <button
                        className="conv-main"
                        onClick={(event) => {
                          if (event.detail > 1) {
                            window.clearTimeout(clickTimerRef.current);
                            return;
                          }
                          const target = event.currentTarget.closest('.inspector-conv') || event.currentTarget;
                          const isMouseClick = event.detail === 1;
                          window.clearTimeout(clickTimerRef.current);
                          clickTimerRef.current = window.setTimeout(() => {
                            if (!target.isConnected) return;
                            if (isMouseClick && !target.matches(':hover')) return;
                            suppressLeaveRef.current = false;
                            show(conv.id, target);
                          }, 180);
                        }}
                        onDoubleClick={(event) => {
                          window.clearTimeout(clickTimerRef.current);
                          event.stopPropagation();
                          suppressLeaveRef.current = true;
                          scheduleHide(0);
                          onOpenConv(node.id, conv.id);
                        }}
                      >
                        <span className={`status-dot tone-${meta.tone}`} />
                        <span className="conv-info">
                          <span className="conv-name">{conv.title}</span>
                          <span className="conv-time">{formatActivity(lastActive)}</span>
                        </span>
                        {isComplex && (
                          <span
                            className="conv-complex-badge"
                            title={t('inspector.multiConvTip', { count: memberCount })}
                          >
                            ◈ {memberCount > 1 ? memberCount : t('node.multiConvBadge')}
                          </span>
                        )}
                        <span className={`conv-cli-badge cli-${convCli.id}`} title={convCli.label}>
                          {convCli.short}
                        </span>
                        <span className="conv-state" style={{ color: meta.color }}>
                          {meta.short}
                        </span>
                      </button>
                      <button
                        className="icon-btn small conv-edit"
                        title={t('inspector.renameChat')}
                        onClick={() => startRename(conv)}
                      >
                        ✎
                      </button>
                    </>
                  )}
                  <button
                    className="icon-btn small"
                    title={t('inspector.previewContextTip')}
                    onClick={() => onShowContext?.(node.id, conv.id)}
                  >
                    ⌘
                  </button>
                  <button
                    className="icon-btn small"
                    title={t('inspector.deleteChat')}
                    onClick={async () => {
                      if (await confirmDialog(t('inspector.deleteChatConfirm', { title: conv.title }))) {
                        onDeleteConversation(conv);
                      }
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        <section className="block actions-block">
          <button className="btn full" onClick={() => onOpenFolder(node.cwd || '')}>
            {isEn ? 'Open Working Directory' : '打开工作目录'}
          </button>
          <button className="btn full" onClick={() => onOpenGlobalDoc?.()}>
            {isEn ? 'Global Workdoc (shared by all groups)' : '全局工作文档（所有任务组共享）'}
          </button>
          <button className="btn full" onClick={() => onDuplicateNode?.(node.id)}>
            {isEn ? 'Duplicate Group (task card / chats)' : '复制任务组（含任务卡 / 对话）'}
          </button>
          <button className="btn full" onClick={onOpenSettings}>
            {isEn ? 'Project & Claude Settings' : '项目与 Claude 设置'}
          </button>
          <button
            className="btn danger full"
            onClick={async () => {
              if (await confirmDialog(t('inspector.deleteGroupConfirm', { title: node.title }))) {
                onDeleteNode(node.id);
              }
            }}
          >
            {t('node.deleteGroup')}
          </button>
        </section>
      </div>
    </>,
    true
  );
}
