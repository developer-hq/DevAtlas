import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from './i18n.js';

const EXAMPLE_KEYS = {
  group: ['aiModal.example1Group', 'aiModal.example2Group', 'aiModal.example3Group'],
  task: ['aiModal.example1Task', 'aiModal.example2Task', 'aiModal.example3Task'],
};

export default function AIGenerateModal({ mode = 'group', node, busy, onClose, onGenerate }) {
  const { t, isEn } = useI18n();
  const [prompt, setPrompt] = useState('');
  const textareaRef = useRef(null);
  const isTask = mode === 'task';
  const examples = EXAMPLE_KEYS[isTask ? 'task' : 'group'].map((key) => t(key));

  // Focus on the next frame: Electron/Chromium on Windows can drop an
  // autoFocus performed while the modal is still being inserted, which used to
  // leave the textarea unable to receive keystrokes.
  useEffect(() => {
    const id = requestAnimationFrame(() => textareaRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, []);

  // Escape closes cleanly while idle (never while a generation is in flight).
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !busy) {
        event.stopPropagation();
        onClose?.();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [busy, onClose]);

  // Keep the caret in the textarea when an example chip is clicked.
  const keepTextareaFocus = (event) => {
    event.preventDefault();
    setPrompt(event.currentTarget.textContent || '');
    textareaRef.current?.focus();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal ai-modal"
        onMouseDown={(event) => {
          event.stopPropagation();
          // Clicking the modal surface (not a control) should never blur typing.
          const target = event.target;
          if (target instanceof Element && !target.closest('button, input, textarea, select, a')) {
            event.preventDefault();
          }
        }}
      >
        <header className="modal-head">
          <div>
            <span className="modal-kicker">{isTask ? 'AI · TASK CARD' : 'AI · TASK GROUP'}</span>
            <h2>
              {isTask
                ? t('aiModal.taskTitleWithGroup', {
                    title: node?.title || (isEn ? 'Untitled Group' : '任务组'),
                  })
                : t('aiModal.groupTitle')}
            </h2>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={busy} title={t('aiModal.close')}>
            ✕
          </button>
        </header>
        <div className="modal-body">
          <p className="modal-note">{isTask ? t('aiModal.taskDesc') : t('aiModal.groupDesc')}</p>
          <label className="field">
            <span>{isEn ? t('aiModal.inputLabel') : '描述你要生成的内容'}</span>
            <textarea
              ref={textareaRef}
              rows={4}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={
                isTask ? t('aiModal.placeholderTask') : t('aiModal.placeholderGroup')
              }
            />
          </label>
          <div className="ai-examples">
            {examples.map((example) => (
              <button
                key={example}
                type="button"
                className="chip"
                onMouseDown={keepTextareaFocus}
                onClick={keepTextareaFocus}
                disabled={busy}
              >
                {example}
              </button>
            ))}
          </div>
          {busy && (
            <div className="ai-progress">
              <span className="spinner" />{' '}
              {isEn
                ? 'Calling Claude Code to generate — usually 10–40s…'
                : '正在调用 Claude Code 生成，通常 10–40 秒…'}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <button className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" onClick={() => onGenerate(prompt.trim())} disabled={busy || !prompt.trim()}>
            {busy ? t('aiModal.generating') : t('aiModal.generate')}
          </button>
        </footer>
      </div>
    </div>
  );
}
