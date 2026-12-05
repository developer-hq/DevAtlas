import React, { useState } from 'react';

const EXAMPLES = {
  group: ['把项目拆成「后端 API」「前端页面」「数据迁移」三个任务组', '基于 README 规划第一版 MVP', '把最近的 bug 按模块拆成修复任务组'],
  task: ['根据当前对话补全任务卡', '把阻塞和下一步写清楚', '梳理这个任务组的验收标准'],
};

export default function AIGenerateModal({ mode = 'group', node, busy, onClose, onGenerate }) {
  const [prompt, setPrompt] = useState('');
  const isTask = mode === 'task';

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal ai-modal" onMouseDown={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <div>
            <span className="modal-kicker">{isTask ? 'AI · TASK CARD' : 'AI · TASK GROUP'}</span>
            <h2>{isTask ? `补全「${node?.title || '任务组'}」的任务卡` : 'AI 生成任务组'}</h2>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={busy}>
            ✕
          </button>
        </header>
        <div className="modal-body">
          <p className="modal-note">
            {isTask
              ? '会用当前项目全局上下文 + 这个任务组已有的任务卡，生成 why / 步骤 / 阻塞 / 下一步。生成后仍然可以手动改。'
              : '会用项目全局上下文（项目名、根目录、现有任务组）生成一个可独立推进的任务组和任务卡；不会自动创建对话，对话由你手动 + 对话 添加。'}
          </p>
          <label className="field">
            <span>描述你要生成的内容</span>
            <textarea
              autoFocus
              rows={4}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={isTask ? '例如：根据当前对话，把任务卡补全，重点是下一步和阻塞' : '例如：这是一个 React + Node 的小项目，帮我拆出第一版任务组'}
            />
          </label>
          <div className="ai-examples">
            {EXAMPLES[isTask ? 'task' : 'group'].map((example) => (
              <button key={example} className="chip" onClick={() => setPrompt(example)} disabled={busy}>
                {example}
              </button>
            ))}
          </div>
          {busy && <div className="ai-progress"><span className="spinner" /> 正在调用 Claude Code 生成，通常 10–40 秒…</div>}
        </div>
        <footer className="modal-foot">
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={() => onGenerate(prompt.trim())} disabled={busy || !prompt.trim()}>
            {busy ? '生成中…' : '开始生成'}
          </button>
        </footer>
      </div>
    </div>
  );
}
