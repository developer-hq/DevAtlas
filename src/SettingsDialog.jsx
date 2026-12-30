import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { useI18n } from './i18n.js';
import PathAutocompleteInput from './PathAutocompleteInput.jsx';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

const CLI_PLACEHOLDER = IS_MAC
  ? '/opt/homebrew/bin/claude 或 ~/.local/bin/claude'
  : '%APPDATA%\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js';
const PROJECT_PLACEHOLDER = IS_MAC ? '/Users/you/Projects/my-app' : 'C:\\path\\to\\project';

const MODE_KEYS = ['auto', 'acceptEdits', 'default', 'plan', 'dontAsk', 'bypassPermissions'];
const EFFORT_KEYS = ['low', 'medium', 'high', 'xhigh'];

export default function SettingsDialog({
  open,
  state,
  claude,
  onClose,
  onSaved,
  onClaudeChange,
  onOpenWorkspaces,
}) {
  const { t, lang, setLang } = useI18n();
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!open) return;
    const settings = state.settings || {};
    setForm({
      model: settings.model || '',
      permissionMode: settings.permissionMode || 'auto',
      skipPermissions: Boolean(settings.skipPermissions),
      autoTrust: settings.autoTrust !== false,
      claudeCli: settings.claudeCli || '',
      agyIntakeModel: settings.agyIntakeModel || '',
      agyMasterModel: settings.agyMasterModel || '',
      agyWorkerModel: settings.agyWorkerModel || '',
      intakeEffort: settings.intakeEffort || 'low',
      masterEffort: settings.masterEffort || 'high',
      workerEffort: settings.workerEffort || 'medium',
      projectRoot: state.project?.root || '',
      language: settings.language === 'en' || settings.language === 'zh' ? settings.language : lang,
    });
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, state.settings, state.project]);

  if (!open || !form) return null;

  const update = (patch) => setForm((current) => ({ ...current, ...patch }));
  const cliPlaceholder =
    lang === 'en' && IS_MAC
      ? '/opt/homebrew/bin/claude or ~/.local/bin/claude'
      : CLI_PLACEHOLDER;

  const changeLanguage = (value) => {
    update({ language: value });
    setLang(value);
  };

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
        agyIntakeModel: form.agyIntakeModel.trim(),
        agyMasterModel: form.agyMasterModel.trim(),
        agyWorkerModel: form.agyWorkerModel.trim(),
        intakeEffort: form.intakeEffort,
        masterEffort: form.masterEffort,
        workerEffort: form.workerEffort,
        projectRoot: form.projectRoot.trim(),
        language: form.language,
      });
      setLang(form.language);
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
            <span className="kicker">{t('settings.title')}</span>
            <h2>{lang === 'en' ? 'Project & Claude Code' : '项目与 Claude Code'}</h2>
          </div>
          <button className="icon-btn" onClick={onClose} title={t('settings.close')}>
            ✕
          </button>
        </header>

        <div className="modal-body">
          <section className="form-section">
            <h3>{t('settings.interfaceLanguage')}</h3>
            <label className="field">
              <span>
                {lang === 'en' ? 'Interface Language' : '界面语言 / Interface Language'}
              </span>
              <select value={form.language} onChange={(event) => changeLanguage(event.target.value)}>
                <option value="zh">
                  {lang === 'en' ? 'Chinese (Simplified)' : '简体中文 (Chinese)'}
                </option>
                <option value="en">English</option>
              </select>
              <small>{t('settings.languageHint')}</small>
            </label>
          </section>

          <section className="form-section">
            <h3>Claude Code</h3>
            <div className={`claude-card ${claude?.found ? 'ok' : 'bad'}`}>
              <div className="claude-line">
                <i />
                <strong>{claude?.found ? t('settings.cliFound') : t('settings.cliNotFound')}</strong>
                <button className="btn tiny" onClick={recheck} disabled={checking}>
                  {checking ? t('settings.checking') : t('settings.recheck')}
                </button>
              </div>
              {claude?.found ? (
                <>
                  <code>{claude.cli}</code>
                  <span className="muted">
                    {t('settings.version', { version: claude.version || t('common.unknown') })} · Node{' '}
                    {claude.node}
                  </span>
                </>
              ) : (
                <p>{claude?.hint}</p>
              )}
            </div>

            <label className="field">
              <span>
                {lang === 'en' ? 'Claude CLI path (leave blank to auto-detect)' : 'Claude CLI 路径（留空自动查找）'}
              </span>
              <input
                value={form.claudeCli}
                onChange={(event) => update({ claudeCli: event.target.value })}
                placeholder={cliPlaceholder}
              />
            </label>

            <label className="field">
              <span>{t('settings.model')}</span>
              <input
                value={form.model}
                onChange={(event) => update({ model: event.target.value })}
                placeholder={t('settings.modelPlaceholder')}
              />
              <small>
                {lang === 'en'
                  ? 'Passed to each terminal via --model when it starts.'
                  : '每个终端启动时通过 --model 传入。'}
              </small>
            </label>

            <label className="field">
              <span>{t('settings.permissionMode')}</span>
              <select
                value={form.permissionMode}
                onChange={(event) => update({ permissionMode: event.target.value })}
                disabled={form.skipPermissions}
              >
                {MODE_KEYS.map((mode) => (
                  <option key={mode} value={mode}>
                    {t(`settings.permission.${mode}`)}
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
                {lang === 'en' ? t('settings.skipPermissions') : '使用 --dangerously-skip-permissions'}
                <small>
                  {lang === 'en'
                    ? 'All tool calls run without asking. Only enable this in trusted local projects.'
                    : '所有工具调用不再询问。只建议在可信的本地项目里开启。'}
                </small>
              </span>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={form.autoTrust}
                onChange={(event) => update({ autoTrust: event.target.checked })}
              />
              <span>
                {lang === 'en' ? t('settings.autoTrust') : '自动信任工作目录'}
                <small>
                  {lang === 'en'
                    ? 'Writes hasTrustDialogAccepted to ~/.claude.json to skip the first-launch trust prompt (the config is backed up first).'
                    : '写入 ~/.claude.json 的 hasTrustDialogAccepted，跳过首次启动的信任弹窗（会先备份配置）。'}
                </small>
              </span>
            </label>
          </section>

          <section className="form-section">
            <h3>
              {lang === 'en'
                ? '3-Tier Agent Models & Thinking Effort'
                : '三级 Agent 模型与思考强度（默认极速分层）'}
            </h3>
            <div className="role-profile-grid">
              <label className="field">
                <span>{lang === 'en' ? 'Intake (AGY Model)' : '交互入口 Agent（AGY 模型）'}</span>
                <input
                  value={form.agyIntakeModel}
                  onChange={(e) => update({ agyIntakeModel: e.target.value })}
                  placeholder="gemini-helium-low (默认)"
                />
              </label>
              <label className="field">
                <span>{lang === 'en' ? 'Intake Effort' : '入口思考强度'}</span>
                <select
                  value={form.intakeEffort}
                  onChange={(e) => update({ intakeEffort: e.target.value })}
                >
                  {EFFORT_KEYS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{lang === 'en' ? 'Master (AGY Model)' : '全局主控 Agent（AGY 模型）'}</span>
                <input
                  value={form.agyMasterModel}
                  onChange={(e) => update({ agyMasterModel: e.target.value })}
                  placeholder="gemini-4-neon-high (默认)"
                />
              </label>
              <label className="field">
                <span>{lang === 'en' ? 'Master Effort' : '主控思考强度'}</span>
                <select
                  value={form.masterEffort}
                  onChange={(e) => update({ masterEffort: e.target.value })}
                >
                  {EFFORT_KEYS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{lang === 'en' ? 'Worker (AGY Model)' : '画布执行 Agent（AGY 模型）'}</span>
                <input
                  value={form.agyWorkerModel}
                  onChange={(e) => update({ agyWorkerModel: e.target.value })}
                  placeholder="gemini-4-neon-medium (默认)"
                />
              </label>
              <label className="field">
                <span>{lang === 'en' ? 'Worker Effort' : '执行思考强度'}</span>
                <select
                  value={form.workerEffort}
                  onChange={(e) => update({ workerEffort: e.target.value })}
                >
                  {EFFORT_KEYS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <small className="muted" style={{ display: 'block', marginTop: 4 }}>
              {lang === 'en'
                ? 'Effort levels also apply to Claude Code (--effort) and Codex (-c model_reasoning_effort). Leave model blank to use the fast tier defaults.'
                : '思考强度同时作用于 AGY、Claude Code（--effort）与 Codex（model_reasoning_effort）；模型留空即使用默认分层预设。'}
            </small>
          </section>

          <section className="form-section">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <h3 style={{ margin: 0 }}>{lang === 'en' ? 'Project' : '项目'}</h3>
              {onOpenWorkspaces && (
                <button
                  type="button"
                  className="btn tiny"
                  onClick={() => {
                    onClose();
                    onOpenWorkspaces();
                  }}
                >
                  ▦ {t('settings.manageWorkspaces')}
                </button>
              )}
            </div>
            <label className="field">
              <span>{t('settings.projectRoot')}</span>
              <PathAutocompleteInput
                mode="local"
                value={form.projectRoot}
                onChange={(next) => update({ projectRoot: next })}
                placeholder={PROJECT_PLACEHOLDER}
                testId="settings-project-root-input"
              />
              <small>
                {lang === 'en'
                  ? 'Relative working directories for every task group are based here. Restart running terminals after changing it.'
                  : '所有任务组的相对工作目录都基于这里。修改后建议重启正在运行的终端。'}
              </small>
            </label>
            <div className="info-grid">
              <div>
                <span>state.json</span>
                <code>
                  {state.project?.dataDir
                    ? `${state.project.dataDir}/state.json`
                    : '.devatlas/state.json'}
                </code>
              </div>
              <div>
                <span>{lang === 'en' ? 'Terminal logs' : '终端日志'}</span>
                <code>
                  {state.project?.dataDir
                    ? `${state.project.dataDir}/logs/*.log`
                    : '.devatlas/logs/*.log'}
                </code>
              </div>
            </div>
          </section>

          {error && <div className="form-error">{error}</div>}
        </div>

        <footer className="modal-foot">
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving ? t('settings.saving') : t('settings.save')}
          </button>
        </footer>
      </div>
    </div>
  );
}
