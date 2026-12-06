import React, { useState } from 'react';
import { useI18n } from './i18n.js';

const EXAMPLE_KEYS = {
  group: ['aiModal.example1Group', 'aiModal.example2Group', 'aiModal.example3Group'],
  task: ['aiModal.example1Task', 'aiModal.example2Task', 'aiModal.example3Task'],
};

export default function AIGenerateModal({ mode = 'group', node, busy, onClose, onGenerate }) {
  const { t, isEn } = useI18n();
  const [prompt, setPrompt] = useState('');
  const isTask = mode === 'task';
  const examples = EXAMPLE_KEYS[isTask ? 'task' : 'group'].map((key) => t(key));

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal ai-modal" onMouseDown={(event) => event.stopPropagation()}>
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
              autoFocus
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
              <button key={example} className="chip" onClick={() => setPrompt(example)} disabled={busy}>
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
