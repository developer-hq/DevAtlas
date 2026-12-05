import React, { useEffect, useState } from 'react';
import { api } from './api.js';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

const CLI_PLACEHOLDER = IS_MAC
  ? '/opt/homebrew/bin/claude 或 ~/.local/bin/claude'
  : '%APPDATA%\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js';
const PROJECT_PLACEHOLDER = IS_MAC ? '/Users/you/Projects/my-app' : 'C:\\path\\to\\project';

const MODES = [
  ['default', 'default · 每次询问'],
  ['acceptEdits', 'acceptEdits · 自动接受文件修改'],
  ['plan', 'plan · 只读规划'],
  ['dontAsk', "dontAsk · 不询问（可能失败）"],
  ['bypassPermissions', 'bypassPermissions · 跳过全部权限'],
];

export default function SettingsDialog({ open, state, claude, onClose, onSaved, onClaudeChange }) {
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!open) return;
    const settings = state.settings || {};
    setForm({
      model: settings.model || '',
      permissionMode: settings.permissionMode || 'default',
      skipPermissions: Boolean(settings.skipPermissions),
      autoTrust: settings.autoTrust !== false,
      claudeCli: settings.claudeCli || '',
      projectRoot: state.project?.root || '',
    });
    setError('');
  }, [open, state.settings, state.project]);

  if (!open || !form) return null;

  const update = (patch) => setForm((current) => ({ ...current, ...patch }));

  const recheck = async () => {
    setChecking(true);
    try {
      const info = await api.getClaude(true);
      onClaudeChange?.(info);
    } catch (err) {
      setError(err.message);
    } finally {
      setChecking(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await api.saveSettings({
        model: form.model.trim(),
        permissionMode: form.permissionMode,
        skipPermissions: form.skipPermissions,
        autoTrust: form.autoTrust,
        claudeCli: form.claudeCli.trim(),
        projectRoot: form.projectRoot.trim(),
      });
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <div>
            <span className="kicker">SETTINGS</span>
            <h2>项目与 Claude Code</h2>
          </div>
          <button className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </header>

        <div className="modal-body">
          <section className="form-section">
            <h3>Claude Code</h3>
            <div className={`claude-card ${claude?.found ? 'ok' : 'bad'}`}>
              <div className="claude-line">
                <i />
                <strong>{claude?.found ? 'CLI 已找到' : '未找到 CLI'}</strong>
                <button className="btn tiny" onClick={recheck} disabled={checking}>
                  {checking ? '检测中…' : '重新检测'}
                </button>
              </div>
              {claude?.found ? (
                <>
                  <code>{claude.cli}</code>
                  <span className="muted">版本 {claude.version || 'unknown'} · Node {claude.node}</span>
                </>
              ) : (
                <p>{claude?.hint}</p>
              )}
            </div>

            <label className="field">
              <span>Claude CLI 路径（留空自动查找）</span>
              <input
                value={form.claudeCli}
                onChange={(event) => update({ claudeCli: event.target.value })}
                placeholder={CLI_PLACEHOLDER}
              />
            </label>

            <label className="field">
              <span>模型</span>
              <input
                value={form.model}
                onChange={(event) => update({ model: event.target.value })}
                placeholder="留空使用 Claude Code 配置；例如 glm-5.2 / opus / sonnet"
              />
              <small>每个终端启动时通过 --model 传入。</small>
            </label>

            <label className="field">
              <span>权限模式</span>
              <select
                value={form.permissionMode}
                onChange={(event) => update({ permissionMode: event.target.value })}
                disabled={form.skipPermissions}
              >
                {MODES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={form.skipPermissions}
                onChange={(event) => update({ skipPermissions: event.target.checked })}
              />
              <span>
                使用 --dangerously-skip-permissions
                <small>所有工具调用不再询问。只建议在可信的本地项目里开启。</small>
              </span>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={form.autoTrust}
                onChange={(event) => update({ autoTrust: event.target.checked })}
              />
              <span>
                自动信任工作目录
                <small>写入 ~/.claude.json 的 hasTrustDialogAccepted，跳过首次启动的信任弹窗（会先备份配置）。</small>
              </span>
            </label>
          </section>

          <section className="form-section">
            <h3>项目</h3>
            <label className="field">
              <span>项目根目录</span>
              <input
                value={form.projectRoot}
                onChange={(event) => update({ projectRoot: event.target.value })}
                placeholder={PROJECT_PLACEHOLDER}
              />
              <small>所有任务组的相对工作目录都基于这里。修改后建议重启正在运行的终端。</small>
            </label>
            <div className="info-grid">
              <div>
                <span>state.json</span>
                <code>data/state.json</code>
              </div>
              <div>
                <span>终端日志</span>
                <code>data/logs/*.log</code>
              </div>
            </div>
          </section>

          {error && <div className="form-error">{error}</div>}
        </div>

        <footer className="modal-foot">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving ? '保存中…' : '保存设置'}
          </button>
        </footer>
      </div>
    </div>
  );
}
