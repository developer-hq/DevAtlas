import React, { useRef } from 'react';
import { Handle, NodeResizer, Position } from '@xyflow/react';
import TerminalView from './TerminalView.jsx';
import ContextExtractButton from './ContextExtractButton.jsx';
import { cliMeta } from './api.js';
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
  const conv = data?.conv;
  const node = data?.node;
  const terminalRef = useRef(null);
  if (!conv) return null;

  const meta = statusMeta(conv.status);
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
      : null) || '上游对话';
  const sessionShort = conv.sessionId ? String(conv.sessionId).slice(0, 8) : '待绑定';
  const groupTitle = node?.title || '任务组';
  const epoch = data?.epoch || 0;

  const stop = (event) => event.stopPropagation();

  const standbyText = isShell
    ? conv.status === 'exited'
      ? `上一次 Bash 终端进程已退出${conv.lastExitCode !== null && conv.lastExitCode !== undefined ? `（代码 ${conv.lastExitCode}）` : ''}，重新打开会启动新的本地 Shell。`
      : conv.status === 'stopping'
        ? '正在结束 Bash 终端进程…'
        : conv.status === 'starting'
          ? '正在打开本地 Bash 终端，稍候…'
          : '这个对话还没有启动终端。启动后会在这里打开本地 Bash 终端。'
    : conv.status === 'exited'
      ? `上一次进程异常退出${conv.lastExitCode !== null && conv.lastExitCode !== undefined ? `（代码 ${conv.lastExitCode}）` : ''}，重新启动会继续同一个 ${cli.label} 会话。`
      : conv.status === 'stopping'
        ? `正在结束 ${cli.label} 进程…`
        : conv.status === 'starting'
          ? `正在启动 ${cli.label}，稍候…`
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
        title="上下文连线端口 · 左 · 可拖出也可拖入（双向）"
      />
      <Handle
        id="right"
        type="source"
        position={Position.Right}
        className="conv-port conv-port--right"
        title="上下文连线端口 · 右 · 可拖出也可拖入（双向）"
      />
      <Handle
        id="top"
        type="source"
        position={Position.Top}
        className="conv-port conv-port--top"
        title="上下文连线端口 · 上 · 可拖出也可拖入（双向）"
      />
      <Handle
        id="bottom"
        type="source"
        position={Position.Bottom}
        className="conv-port conv-port--bottom"
        title="上下文连线端口 · 下 · 可拖出也可拖入（双向）"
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
          <span className="conv-node-session" title={isShell ? '本地 Bash 终端' : `${cli.label} 会话短码`}>
            {isShell ? '本地 Shell' : `session ${sessionShort}`}
          </span>
          <span className="conv-node-spacer" />
          <button
            type="button"
            className="conv-head-btn nodrag"
            title="从复杂画布移除（不删除对话本身）"
            aria-label="从画布移除"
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
          <span className="conv-node-group" title={`所属任务组：${groupTitle}`}>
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
              title="插入图片（支持粘贴 / 拖拽 / 选择文件）"
              aria-label="插入图片"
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
            title="在当前任务组派生一个子对话，并自动建立 A → B 草稿连线"
            disabled={busy}
            onPointerDown={stop}
            onMouseDown={stop}
            onClick={(event) => {
              event.stopPropagation();
              data?.onDerive?.();
            }}
          >
            ↳ 派生
          </button>

          {inbound > 0 && live && (
            <button
              type="button"
              className="conv-tool conv-tool--sync"
              title={`${inbound} 条上游草稿连线待同步，点击立即投递上下文`}
              disabled={busy || handoffLocked}
              onPointerDown={stop}
              onMouseDown={stop}
              onClick={(event) => {
                event.stopPropagation();
                data?.onSync?.();
              }}
            >
              ⚡ 同步上下文 ({inbound})
            </button>
          )}

          <span className="conv-tool-sep" aria-hidden="true" />

          {live ? (
            <>
              <button
                type="button"
                className="conv-tool conv-tool--icon"
                title={`停止 ${cli.label}`}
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
                title={`重启 ${cli.label}`}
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
              title={`启动 ${cli.label}`}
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
                title="Hook 只读保护：这条流控连线未指定用法，下游完成思考后必须向人类提问"
              >
                <span aria-hidden="true">🛡</span> A2A Hook 只读保护 · 未指定用法，等待向人类提问
              </div>
            )}
            {flowActive && (
              <div
                className="conv-flow-banner conv-flow-banner--active"
                title="正在接收上游 A2A 报告，单线串行处理"
              >
                <span aria-hidden="true">⏣</span> A2A 接收自「{flowSourceTitle}」· 单线处理中
                {flowQueueCount > 0 ? `（队列剩余 ${flowQueueCount} 条）` : ''}
              </div>
            )}
            {flowPaused && (
              <div
                className="conv-flow-banner conv-flow-banner--paused"
                title="A2A 队列已暂停，等待人类回复后继续下一条"
              >
                <span aria-hidden="true">⏸</span> A2A 队列暂停 · 等待人类回复
                {flowQueueCount > 0 ? `（队列 ${flowQueueCount} 条）` : ''}
                <button
                  type="button"
                  className="conv-flow-resume nodrag"
                  title="继续处理队列中的下一条 A2A 连线"
                  onPointerDown={stop}
                  onMouseDown={stop}
                  onClick={(event) => {
                    event.stopPropagation();
                    data?.onResumeFlowQueue?.();
                  }}
                >
                  继续下一条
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
                  ? '正在启动'
                  : conv.status === 'stopping'
                    ? '正在停止'
                    : conv.status === 'exited'
                      ? '异常退出'
                      : '终端待命'}
              </div>
              <h3 className="conv-standby-title">{conv.title}</h3>
              <p className="conv-standby-text">{standbyText}</p>

              {inbound > 0 && (
                <p className="conv-standby-links">
                  <span aria-hidden="true">⚡</span> 检测到 {inbound} 条待同步上游连线，启动后将自动发送上下文提示词并在回复后固化
                </p>
              )}

              {conv.status === 'starting' || conv.status === 'stopping' ? (
                <span className="mcw-spinner" aria-label="处理中" />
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
                        ? '重新打开 Bash 终端'
                        : '打开 Bash 终端'
                      : conv.status === 'exited' || conv.status === 'stopped'
                        ? `重新启动 ${cli.label}`
                        : `启动 ${cli.label}`}
                  </button>
                </div>
              )}

              <div className="conv-standby-foot">
                {isShell ? `本地 Shell · ${meta.label}` : `会话 ${sessionShort} · ${meta.label}`}
              </div>
            </div>
          </div>
        )}

        {handoffLocked && (
          <div className="conv-node-handoff-lock" role="status" aria-live="polite">
            <div className="conv-handoff-card">
              <span className="mcw-spinner" aria-hidden="true" />
              <strong>正在同步上游上下文</strong>
              <p>等待 {cli.label} 回复后自动解锁并固化连线…</p>
              {data?.handoffLinkIds?.length > 0 && (
                <span className="conv-handoff-token">{data.handoffLinkIds.length} 条连线投递中</span>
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
