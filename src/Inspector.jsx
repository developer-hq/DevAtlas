import React, { useEffect, useRef, useState } from 'react';
import { CLI_OPTIONS, cliMeta, cliOptionLabel } from './api.js';
import { activityOf, formatActivity, isLive, statusMeta, timeAgo } from './status.js';
import { FirstMessageBubble, useFirstMessageTip } from './FirstMessageTip.jsx';

const SWATCHES = ['#e8b45f', '#6fcf97', '#e07a8b', '#6aa9f0', '#b79bf0', '#8b9bb4', '#62c6c9'];
const TASK_FIELDS = [
  ['why', '为什么做', '背景、目标、价值'],
  ['discussed', '讨论过什么', '已经确认的方案与结论'],
  ['steps', '怎么做', '拆解后的步骤'],
  ['progress', '进度记录', '完成了什么、卡在哪里'],
  ['blocker', '阻塞', '等待谁、等待什么'],
  ['next', '下一步', '接下来最先做的一件事'],
];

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
}) {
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

  if (!node || !draft || !task) {
    return (
      <aside className="inspector">
        <div className="inspector-head">
          <span className="kicker">PROJECT</span>
          <h2>{state.project?.name || 'DevAtlas'}</h2>
        </div>
        <div className="project-summary">
          <div className="summary-grid">
            <div>
              <strong>{(state.nodes || []).length}</strong>
              <span>任务组</span>
            </div>
            <div>
              <strong>{totalConversations}</strong>
              <span>对话</span>
            </div>
            <div>
              <strong>{liveConversations}</strong>
              <span>运行中</span>
            </div>
          </div>
          <div className="root-card">
            <span>项目根目录</span>
            <code>{state.project?.root}</code>
            <button className="btn tiny" onClick={() => onOpenFolder(null)}>
              打开目录
            </button>
          </div>
          <div className={`claude-card ${claude?.found ? 'ok' : 'bad'}`}>
            <div className="claude-line">
              <i />
              <strong>{claude?.found ? 'Claude Code 已就绪' : '未找到 Claude Code'}</strong>
            </div>
            {claude?.found ? (
              <code title={claude.cli}>{claude.version || 'version unknown'}</code>
            ) : (
              <p>{claude?.hint || '请检查 CLI 路径'}</p>
            )}
          </div>
          <div className="tips">
            <h3>怎么开始</h3>
            <ol>
              <li>在画布空白处右键，新增一个任务组。</li>
              <li>在任务组里点击「+ 对话」。</li>
              <li>单击对话查看首条人类提示词，双击进入对话并在终端里启动所选 CLI。</li>
              <li>终端收起后进程仍在后台运行，黄色代表等你处理。</li>
            </ol>
          </div>
        </div>
      </aside>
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

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <span className="kicker" style={{ color: node.color }}>
          TASK GROUP
        </span>
        <h2>{node.title}</h2>
        <div className="inspector-meta">
          {topConversations.length} 个对话
          {allConversations.length > topConversations.length
            ? ` · 含 ${allConversations.length - topConversations.length} 个子 CC`
            : ''}{' '}
          · {timeAgo(node.createdAt)}创建
        </div>
      </div>

      <div className="inspector-body">
        <section className="block">
          <label className="field">
            <span>任务组名称</span>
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
            <span>副标题 / 英文代号</span>
            <input
              value={draft.subtitle}
              onChange={(event) => setDraft({ ...draft, subtitle: event.target.value })}
              onBlur={commitDraft}
              placeholder="例如 PRODUCT / BUGFIX"
            />
          </label>
          <label className="field">
            <span>工作目录（相对项目根目录）</span>
            <input
              value={draft.cwd}
              onChange={(event) => setDraft({ ...draft, cwd: event.target.value })}
              onBlur={commitDraft}
              placeholder="留空 = 项目根目录"
            />
          </label>
          <div className="field">
            <span>组颜色</span>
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

        <section className="block">
          <div className="block-title">
            <span>任务卡</span>
            <span className="block-tools">
              <button
                className="btn tiny"
                onClick={() => onOpenWorkdoc?.(node.id, 'task')}
                title="查看所有会话共享的工作文档"
              >
                ▤ 工作文档
              </button>
              <button
                className="btn tiny ai-chip"
                onClick={() => onAIGenerate?.('task', node)}
                title="用 Claude Code 根据全局上下文补全任务卡"
              >
                ✦ AI 补全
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
          {TASK_FIELDS.map(([key, label, placeholder]) => (
            <label className="field" key={key}>
              <span>{label}</span>
              <textarea
                rows={key === 'why' || key === 'steps' ? 3 : 2}
                value={task[key] || ''}
                placeholder={placeholder}
                onChange={(event) => setTask({ ...task, [key]: event.target.value })}
              />
            </label>
          ))}
          <button className="btn primary full" onClick={commitTask}>
            保存任务卡
          </button>
        </section>

        <section className="block">
          <div className="block-title">
            <span>对话与终端</span>
            <span className="block-tools">
              <select
                className="cli-select cli-select--tiny"
                value={activeCli}
                title="选择新建对话使用的 CLI"
                aria-label="选择新建对话使用的 CLI"
                onChange={(event) => onSelectCli?.(event.target.value)}
              >
                {CLI_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>
                    {cliOptionLabel(option, clis)}
                  </option>
                ))}
              </select>
              <button className="btn tiny" onClick={() => onAddConversation(node.id, activeCli)}>
                + 对话
              </button>
            </span>
          </div>
          <div className="inspector-convs">
            {topConversations.length === 0 && (
              <p className="muted">还没有对话。每个对话对应一个独立的 CLI 终端。</p>
            )}
            {topConversations.map((conv) => {
              const children = childrenByParent.get(conv.id) || [];
              const members = [conv, ...children];
              const memberCount = members.length;
              const isComplex = conv.windowMode === 'multi' || children.length > 0;
              const meta = statusMeta(isComplex ? aggregateStatus(members) : conv.status);
              const lastActive = isComplex ? latestActivity(members) : activityOf(conv);
              const convCli = cliMeta(conv.cliType);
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
                            title={`复杂多对话画布 · 内含 ${memberCount} 个 CC 终端`}
                          >
                            ◈ {memberCount > 1 ? memberCount : '多对话'}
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
                        title="重命名对话"
                        onClick={() => startRename(conv)}
                      >
                        ✎
                      </button>
                    </>
                  )}
                  <button
                    className="icon-btn small"
                    title="查看启动时注入的全局 / 任务上下文"
                    onClick={() => onShowContext?.(node.id, conv.id)}
                  >
                    ⌘
                  </button>
                  <button
                    className="icon-btn small"
                    title="删除对话"
                    onClick={() => {
                      if (window.confirm(`删除对话「${conv.title}」？终端会被结束。`)) {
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
            打开工作目录
          </button>
          <button className="btn full" onClick={() => onOpenGlobalDoc?.()}>
            全局工作文档（所有任务组共享）
          </button>
          <button className="btn full" onClick={() => onDuplicateNode?.(node.id)}>
            复制任务组（含任务卡 / 对话）
          </button>
          <button className="btn full" onClick={onOpenSettings}>
            项目与 Claude 设置
          </button>
          <button
            className="btn danger full"
            onClick={() => {
              if (window.confirm(`删除任务组「${node.title}」及其所有对话？此操作不可撤销。`)) {
                onDeleteNode(node.id);
              }
            }}
          >
            删除任务组
          </button>
        </section>
      </div>
      <FirstMessageBubble tip={tip} onKeepOpen={keepOpen} onScheduleHide={scheduleHide} />
    </aside>
  );
}
