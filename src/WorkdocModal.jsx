import React, { useEffect, useState } from 'react';
import { useI18n } from './i18n.js';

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
  const { t, isEn } = useI18n();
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
  const title = global
    ? t('workdoc.globalTitle')
    : node?.title || t('workdoc.groupTitle');

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="doc-modal" onMouseDown={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <span className="modal-mark">▤</span>
          <div>
            <h2>{title}</h2>
            <p>{global ? t('workdoc.globalSubtitle') : t('workdoc.groupSubtitle')}</p>
          </div>
          <button className="icon-btn modal-close" onClick={onClose} title={t('workdoc.close')}>
            ✕
          </button>
        </header>

        <div className="doc-toolbar">
          <span className={`doc-path mono ${doc?.error ? 'is-error' : ''}`}>
            {doc?.path || t('workdoc.reading')}
          </span>
          <div className="doc-actions">
            <button className="btn tiny" onClick={onReload} disabled={busy}>
              {isEn ? t('workdoc.reload') : '重新载入'}
            </button>
            {!global && onInit && (
              <button className="btn tiny" onClick={onInit} disabled={busy}>
                {busy ? t('workdoc.agentInitializing') : t('workdoc.aiReinit')}
              </button>
            )}
            <button
              className="btn tiny primary"
              onClick={() => onSave(draft)}
              disabled={busy || !dirty}
            >
              {t('workdoc.save')}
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
          placeholder={t('workdoc.placeholder')}
        />

        <footer className="doc-foot">
          <span>
            {isEn
              ? 'Markdown · Writes acquire a file lock to prevent concurrent agent overwrites'
              : 'Markdown · 写入会获取文件锁，避免多个 Agent 互相覆盖'}
          </span>
          <span className="foot-spacer" />
          <span>{dirty ? t('workdoc.unsaved') : t('workdoc.saved')}</span>
          {doc?.error && <span className="doc-error">{doc.error}</span>}
        </footer>
      </div>
    </div>
  );
}
