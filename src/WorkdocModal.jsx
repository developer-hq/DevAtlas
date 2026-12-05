import React, { useEffect, useState } from 'react';

export default function WorkdocModal({
  open,
  mode = 'task',
  node,
  doc,
  busy,
  onClose,
  onReload,
  onSave,
  onInit,
}) {
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setDraft(doc?.content || '');
    setDirty(false);
  }, [doc?.content, doc?.path]);

  useEffect(() => {
    if (!open) {
      setDraft('');
      setDirty(false);
    }
  }, [open]);

  if (!open) return null;
  const global = mode === 'global';
  const title = global ? '全局工作文档' : node?.title || '任务组工作文档';

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="doc-modal" onMouseDown={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <span className="modal-mark">▤</span>
          <div>
            <h2>{title}</h2>
            <p>
              {global
                ? '所有任务组共享的项目级记忆；新建任务组时会自动调用它。'
                : '这个任务卡的所有 Claude Code 会话共享此文档，写入自动加锁。'}
            </p>
          </div>
          <button className="icon-btn modal-close" onClick={onClose} title="关闭">
            ✕
          </button>
        </header>

        <div className="doc-toolbar">
          <span className={`doc-path mono ${doc?.error ? 'is-error' : ''}`}>
            {doc?.path || '读取中…'}
          </span>
          <div className="doc-actions">
            <button className="btn tiny" onClick={onReload} disabled={busy}>
              重新载入
            </button>
            {!global && onInit && (
              <button className="btn tiny" onClick={onInit} disabled={busy}>
                {busy ? 'Agent 初始化中…' : 'AI 重新初始化'}
              </button>
            )}
            <button
              className="btn tiny primary"
              onClick={() => onSave(draft)}
              disabled={busy || !dirty}
            >
              保存
            </button>
          </div>
        </div>

        <textarea
          className="doc-editor"
          value={draft}
          spellCheck={false}
          onChange={(event) => {
            setDraft(event.target.value);
            setDirty(true);
          }}
          placeholder="# 工作文档…"
        />

        <footer className="doc-foot">
          <span>Markdown · 写入会获取文件锁，避免多个 Agent 互相覆盖</span>
          <span className="foot-spacer" />
          <span>{dirty ? '有未保存的修改' : '已同步'}</span>
          {doc?.error && <span className="doc-error">{doc.error}</span>}
        </footer>
      </div>
    </div>
  );
}
