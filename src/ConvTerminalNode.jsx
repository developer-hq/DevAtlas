import React, { useRef } from 'react';
import { Handle, NodeResizer, Position } from '@xyflow/react';
import TerminalView from './TerminalView.jsx';
import ContextExtractButton from './ContextExtractButton.jsx';
import { cliMeta } from './api.js';
import { useI18n } from './i18n.js';
import { isLive, statusMeta } from './status.js';

const NODE_W = 460;
const NODE_H = 320;

/**
 * 复杂模式画布里的单个 Claude Code 终端卡片。
 * - 四侧端口（上/下/左/右）在 ConnectionMode.Loose 下均可作为起点/落点，
 *   A→B、B→A、任意方向都能拖。
 * - 终端区域带 nodrag nowheel，滚轮滚日志、框选 Ctrl+C 不会触发画布缩放或节点拖动。
 */
export default function ConvTerminalNode({ id, data, selected }) {
  const { t, lang, isEn } = useI18n();
  const conv = data?.conv;
  const node = data?.node;
  const terminalRef = useRef(null);
  if (!conv) return null;

  const meta = statusMeta(conv.status, lang);
  const cli = cliMeta(conv.cliType);
  const isShell = conv.cliType === 'shell';
  const live = data?.live ?? isLive(conv.status);
  const inbound = data?.inboundDraftCount || 0;
  const busy = Boolean(data?.busy);
  const handoffLocked = Boolean(data?.isHandoffLocked);
  // 聊天级 A2A 流控遥测（全部来自 flow-state，不遮挡终端画面）。
  const flowActive = data?.flowActive || null;
  const flowQueueCount = Number(data?.flowQueueCount) || 0;
  const flowPaused = data?.flowPaused || null;
  const flowGuard = data?.flowGuard || null;
  const flowGuardActive = flowGuard?.mode === 'ask_human_only';
  const hasFlowBanner = Boolean(flowGuardActive || flowActive || flowPaused);
  const flowSourceTitle =
    (flowActive && typeof flowActive === 'object'
      ? flowActive.sourceTitle || flowActive.sourceConvTitle
      : null) || t('multiconv.node.upstreamDraft');
  const sessionShort = conv.sessionId
    ? String(conv.sessionId).slice(0, 8)
    : isEn
      ? 'Pending'
      : '待绑定';
  const groupTitle = node?.title || t('multiconv.node.taskGroup');
  const epoch = data?.epoch || 0;

  const stop = (event) => event.stopPropagation();

  const standbyText = isShell
    ? conv.status === 'exited'
      ? isEn
        ? `The previous Bash process exited${conv.lastExitCode !== null && conv.lastExitCode !== undefined ? ` (exit code ${conv.lastExitCode})` : ''}. Reopening starts a fresh local shell.`
        : `上一次 Bash 终端进程已退出${conv.lastExitCode !== null && conv.lastExitCode !== undefined ? `（代码 ${conv.lastExitCode}）` : ''}，重新打开会启动新的本地 Shell。`
      : conv.status === 'stopping'
        ? t('dock.stoppingShell')
        : conv.status === 'starting'
          ? t('dock.openingShell')
          : t('dock.idleHintShell')
    : conv.status === 'exited'
      ? isEn
        ? `The previous process exited unexpectedly${conv.lastExitCode !== null && conv.lastExitCode !== undefined ? ` (exit code ${conv.lastExitCode})` : ''}. Restarting resumes the same ${cli.label} session.`
        : `上一次进程异常退出${conv.lastExitCode !== null && conv.lastExitCode !== undefined ? `（代码 ${conv.lastExitCode}）` : ''}，重新启动会继续同一个 ${cli.label} 会话。`
      : conv.status === 'stopping'
        ? t('dock.stoppingCli', { cli: cli.label })
        : conv.status === 'starting'
          ? t('dock.openingCli', { cli: cli.label })
          : isEn
            ? `This conversation has not started yet. Launch to operate ${cli.label} directly inside this card.`
            : `这个对话还没有启动终端。启动后可以直接在本卡片内操作 ${cli.label}。`;

  return (
    <div
      className={`conv-node ${selected ? 'is-selected' : ''} ${live ? 'is-live' : ''} ${flowActive ? 'is-flow-active' : ''}`}
      style={{ '--conv-color': meta.color }}
    >
      <NodeResizer
        minWidth={360}
        minHeight={260}
        maxWidth={1100}
        maxHeight={820}
        isVisible={selected}
        color="#e8b45f"
        handleClassName="conv-resize-handle"
        lineClassName="conv-resize-line"
        onResizeEnd={(_, params) => {
          data?.onResize?.(Math.round(params.width), Math.round(params.height));
        }}
      />

      {/* 四侧端口全部为 type="source"：配合 ConnectionMode.Loose，
          每个端口既可作为拖出起点，也可作为拖入落点（双向任意方向）。 */}
      <Handle
        id="left"
        type="source"
        position={Position.Left}
        className="conv-port conv-port--left"
        title={isEn ? 'Context link port · Left · drag in or out (bidirectional)' : '上下文连线端口 · 左 · 可拖出也可拖入（双向）'}
      />
      <Handle
        id="right"
        type="source"
        position={Position.Right}
        className="conv-port conv-port--right"
        title={isEn ? 'Context link port · Right · drag in or out (bidirectional)' : '上下文连线端口 · 右 · 可拖出也可拖入（双向）'}
      />
      <Handle
        id="top"
        type="source"
        position={Position.Top}
        className="conv-port conv-port--top"
        title={isEn ? 'Context link port · Top · drag in or out (bidirectional)' : '上下文连线端口 · 上 · 可拖出也可拖入（双向）'}
      />
      <Handle
        id="bottom"
        type="source"
        position={Position.Bottom}
        className="conv-port conv-port--bottom"
        title={isEn ? 'Context link port · Bottom · drag in or out (bidirectional)' : '上下文连线端口 · 下 · 可拖出也可拖入（双向）'}
      />

      <header className="conv-node-head">
        <div className="conv-node-head-main">
          <span
            className={`conv-node-lamp ${live ? 'is-live' : ''}`}
            style={{ '--lamp': meta.color }}
            title={meta.label}
          />
          <span className="conv-node-title" title={conv.title}>
            {conv.title}
          </span>
          <span
            className="conv-node-session"
            title={
              isShell
                ? isEn
                  ? 'Local Bash terminal'
                  : '本地 Bash 终端'
                : isEn
                  ? `${cli.label} session short ID`
                  : `${cli.label} 会话短码`
            }
          >
            {isShell ? t('dock.localShell') : `session ${sessionShort}`}
          </span>
          <span className="conv-node-spacer" />
          <button
            type="button"
            className="conv-head-btn nodrag"
            title={
              isEn
                ? 'Remove from the multi-conv canvas (the chat itself is kept)'
                : '从复杂画布移除（不删除对话本身）'
            }
            aria-label={t('multiconv.node.remove')}
            onPointerDown={stop}
            onMouseDown={stop}
            onClick={(event) => {
              event.stopPropagation();
              data?.onRemove?.();
            }}
          >
            ⊗
          </button>
        </div>

        <div className="conv-node-tools nodrag">
          <span
            className="conv-node-group"
            title={t('multiconv.node.groupTitle', { title: groupTitle })}
          >
            {groupTitle}
          </span>

          <ContextExtractButton
            convId={conv.id}
            convTitle={conv.title}
            compact
            onNotify={data?.onNotify}
          />

          {!isShell && (
            <button
              type="button"
              className="conv-tool conv-tool--icon"
              title={
                isEn
                  ? 'Insert image (paste / drag / choose a file)'
                  : '插入图片（支持粘贴 / 拖拽 / 选择文件）'
              }
              aria-label={isEn ? 'Insert image' : '插入图片'}
              disabled={!live || handoffLocked || busy}
              onPointerDown={stop}
              onMouseDown={stop}
              onClick={(event) => {
                event.stopPropagation();
                terminalRef.current?.openImagePicker?.();
              }}
            >
              <svg viewBox="0 0 14 14" width="12" height="12" fill="none" aria-hidden="true">
                <rect
                  x="1.4"
                  y="2.1"
                  width="11.2"
                  height="9.8"
                  rx="1.8"
                  stroke="currentColor"
                  strokeWidth="1.15"
                />
                <circle cx="4.75" cy="5.35" r="1" stroke="currentColor" strokeWidth="1" />
                <path
                  d="M2.1 10.05 5.05 7.3a1 1 0 0 1 1.33.02l1.84 1.7 1.12-.98a1 1 0 0 1 1.3.01l1.32 1.16"
                  stroke="currentColor"
                  strokeWidth="1.15"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}

          <button
            type="button"
            className="conv-tool conv-tool--derive"
            title={
              isEn
                ? 'Derive a child chat in this task group and create an A → B draft link automatically'
                : '在当前任务组派生一个子对话，并自动建立 A → B 草稿连线'
            }
            disabled={busy}
            onPointerDown={stop}
            onMouseDown={stop}
            onClick={(event) => {
              event.stopPropagation();
              data?.onDerive?.();
            }}
          >
            ↳ {t('multiconv.node.derive')}
          </button>

          {inbound > 0 && live && (
            <button
              type="button"
              className="conv-tool conv-tool--sync"
              title={t('multiconv.node.pendingInbound', { count: inbound })}
              disabled={busy || handoffLocked}
              onPointerDown={stop}
              onMouseDown={stop}
              onClick={(event) => {
                event.stopPropagation();
                data?.onSync?.();
              }}
            >
              ⚡ {isEn ? 'Sync context' : '同步上下文'} ({inbound})
            </button>
          )}

          <span className="conv-tool-sep" aria-hidden="true" />

          {live ? (
            <>
              <button
                type="button"
                className="conv-tool conv-tool--icon"
                title={t('dock.stopTip', { cli: cli.label })}
                disabled={busy || conv.status === 'stopping'}
                onPointerDown={stop}
                onMouseDown={stop}
                onClick={(event) => {
                  event.stopPropagation();
                  data?.onStop?.();
                }}
              >
                ■
              </button>
              <button
                type="button"
                className="conv-tool conv-tool--icon"
                title={isEn ? `Restart ${cli.label}` : `重启 ${cli.label}`}
                disabled={busy}
                onPointerDown={stop}
                onMouseDown={stop}
                onClick={(event) => {
                  event.stopPropagation();
                  data?.onRestart?.();
                }}
              >
                ↻
              </button>
            </>
          ) : (
            <button
              type="button"
              className="conv-tool conv-tool--icon conv-tool--start"
              title={t('dock.startTip', { cli: cli.label })}
              disabled={busy || conv.status === 'starting'}
              onPointerDown={stop}
              onMouseDown={stop}
              onClick={(event) => {
                event.stopPropagation();
                data?.onStart?.();
              }}
            >
              ▶
            </button>
          )}
        </div>
      </header>

      <div className="conv-node-body nodrag nowheel">
        {/* 紧凑 A2A 状态条：绝对定位浮在终端顶部，零布局偏移、不模糊画面，
            让用户能一边看下游实时输出、一边确认流控状态。 */}
        {hasFlowBanner && (
          <div className="conv-flow-banners" role="status" aria-live="polite">
            {flowGuardActive && (
              <div
                className="conv-flow-banner conv-flow-banner--guard"
                title={t('dock.hookReadOnly')}
              >
                <span aria-hidden="true">🛡</span>{' '}
                {isEn
                  ? 'A2A Hook read-only · no usage specified, waiting to ask a human'
                  : 'A2A Hook 只读保护 · 未指定用法，等待向人类提问'}
              </div>
            )}
            {flowActive && (
              <div
                className="conv-flow-banner conv-flow-banner--active"
                title={t('dock.receivingA2a')}
              >
                <span aria-hidden="true">⏣</span>{' '}
                {isEn
                  ? `A2A from ${flowSourceTitle} · Processing 1-by-1`
                  : `A2A 接收自「${flowSourceTitle}」· 单线处理中`}
                {flowQueueCount > 0 ? t('dock.queueRemaining', { count: flowQueueCount }) : ''}
              </div>
            )}
            {flowPaused && (
              <div
                className="conv-flow-banner conv-flow-banner--paused"
                title={t('dock.queuePaused')}
              >
                <span aria-hidden="true">⏸</span>{' '}
                {isEn ? 'A2A queue paused · waiting for a human reply' : 'A2A 队列暂停 · 等待人类回复'}
                {flowQueueCount > 0 ? t('dock.queueCount', { count: flowQueueCount }) : ''}
                <button
                  type="button"
                  className="conv-flow-resume nodrag"
                  title={t('dock.resumeQueue')}
                  onPointerDown={stop}
                  onMouseDown={stop}
                  onClick={(event) => {
                    event.stopPropagation();
                    data?.onResumeFlowQueue?.();
                  }}
                >
                  {isEn ? 'Next in queue' : '继续下一条'}
                </button>
              </div>
            )}
          </div>
        )}

        <div className="conv-node-terminal">
          <TerminalView
            ref={terminalRef}
            key={`${conv.id}:${epoch || 0}`}
            convId={conv.id}
            cliType={conv.cliType}
            live={live}
            disabled={handoffLocked}
            compact
            onNotify={data?.onNotify}
          />
        </div>

        {!live && (
          <div className={`conv-node-standby ${conv.status === 'starting' || conv.status === 'stopping' ? 'is-busy' : ''}`}>
            <div className="conv-standby-card">
              <div className="conv-standby-badge" style={{ borderColor: meta.color, color: meta.color }}>
                {conv.status === 'starting'
                  ? t('dock.starting')
                  : conv.status === 'stopping'
                    ? t('dock.stopping')
                    : conv.status === 'exited'
                      ? t('dock.exited')
                      : t('multiconv.node.standby')}
              </div>
              <h3 className="conv-standby-title">{conv.title}</h3>
              <p className="conv-standby-text">{standbyText}</p>

              {inbound > 0 && (
                <p className="conv-standby-links">
                  <span aria-hidden="true">⚡</span>{' '}
                  {isEn
                    ? `${inbound} upstream link(s) pending sync — after launch the context prompt is sent automatically and the link locks on reply`
                    : `检测到 ${inbound} 条待同步上游连线，启动后将自动发送上下文提示词并在回复后固化`}
                </p>
              )}

              {conv.status === 'starting' || conv.status === 'stopping' ? (
                <span className="mcw-spinner" aria-label={isEn ? 'Processing' : '处理中'} />
              ) : (
                <div className="conv-standby-actions">
                  <button
                    type="button"
                    className="conv-standby-start"
                    disabled={busy}
                    onClick={(event) => {
                      event.stopPropagation();
                      data?.onStart?.();
                    }}
                  >
                    {isShell
                      ? conv.status === 'exited' || conv.status === 'stopped'
                        ? t('dock.reopenShell')
                        : t('dock.openShell')
                      : conv.status === 'exited' || conv.status === 'stopped'
                        ? isEn
                          ? `Resume ${cli.label}`
                          : `重新启动 ${cli.label}`
                        : isEn
                          ? `Launch ${cli.label}`
                          : `启动 ${cli.label}`}
                  </button>
                </div>
              )}

              <div className="conv-standby-foot">
                {isShell
                  ? `${t('dock.localShell')} · ${meta.label}`
                  : `${t('dock.session', { short: sessionShort })} · ${meta.label}`}
              </div>
            </div>
          </div>
        )}

        {handoffLocked && (
          <div className="conv-node-handoff-lock" role="status" aria-live="polite">
            <div className="conv-handoff-card">
              <span className="mcw-spinner" aria-hidden="true" />
              <strong>{isEn ? 'Syncing upstream context' : '正在同步上游上下文'}</strong>
              <p>
                {isEn
                  ? `Waiting for ${cli.label} to reply before unlocking and locking the links…`
                  : `等待 ${cli.label} 回复后自动解锁并固化连线…`}
              </p>
              {data?.handoffLinkIds?.length > 0 && (
                <span className="conv-handoff-token">
                  {isEn
                    ? `${data.handoffLinkIds.length} link(s) delivering`
                    : `${data.handoffLinkIds.length} 条连线投递中`}
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

ConvTerminalNode.defaultWidth = NODE_W;
ConvTerminalNode.defaultHeight = NODE_H;
