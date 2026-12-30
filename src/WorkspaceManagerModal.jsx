import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { useI18n } from './i18n.js';
import { confirmDialog } from './confirm.js';
import PathAutocompleteInput from './PathAutocompleteInput.jsx';
import './WorkspaceManagerModal.css';

const ACCENT_COLORS = [
  '#e8b45f',
  '#6fcf97',
  '#6aa9f0',
  '#b79bf0',
  '#e07a8b',
  '#56ccf2',
  '#f2994a',
];

function basenameOf(dirPath) {
  if (!dirPath) return '';
  const cleaned = String(dirPath).replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

function formatRelativeTime(iso, t) {
  if (!iso) return t('common.dash');
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return t('common.dash');
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return t('common.justNow');
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return t('common.minutesAgo', { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('common.hoursAgo', { n: hours });
  const days = Math.floor(hours / 24);
  return t('common.daysAgo', { n: days });
}

function FolderBrowserOverlay({ initialPath, onSelect, onClose }) {
  const { t, isEn } = useI18n();
  const [current, setCurrent] = useState(initialPath || '');
  const [parent, setParent] = useState('');
  const [roots, setRoots] = useState([]);
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState('');
  const [mkdirBusy, setMkdirBusy] = useState(false);

  const loadDir = useCallback(async (targetPath) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.listFs(targetPath || '');
      setCurrent(res.current || '');
      setParent(res.parent || '');
      setRoots(Array.isArray(res.roots) ? res.roots : []);
      const dirs = (Array.isArray(res.entries) ? res.entries : []).filter((e) => e.isDir !== false);
      setEntries(dirs);
    } catch (err) {
      setError(err.message || t('common.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadDir(initialPath || '');
  }, [initialPath, loadDir]);

  const handleMkdir = async () => {
    const trimmed = mkdirName.trim();
    if (!trimmed || !current) return;
    setMkdirBusy(true);
    setError('');
    try {
      const res = await api.mkdirFs(current, trimmed);
      setMkdirName('');
      setMkdirOpen(false);
      await loadDir(res.path || current);
    } catch (err) {
      setError(err.message || t('common.operationFailed'));
    } finally {
      setMkdirBusy(false);
    }
  };

  return (
    <div className="ws-overlay" onMouseDown={onClose}>
      <div className="ws-fs-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <header className="ws-fs-head">
          <h3>{t('workspace.fs.title')}</h3>
          <button className="icon-btn small" onClick={onClose} title={t('common.close')}>
            ✕
          </button>
        </header>

        {roots.length > 0 && (
          <div className="ws-fs-roots">
            {roots.map((r) => (
              <button
                key={r.path}
                type="button"
                className="ws-fs-root-btn"
                onClick={() => loadDir(r.path)}
                title={r.path}
              >
                {r.label || r.path}
              </button>
            ))}
          </div>
        )}

        <div className="ws-fs-nav">
          <button
            type="button"
            className="btn tiny"
            disabled={!parent || parent === current || loading}
            onClick={() => loadDir(parent)}
          >
            ↑ {t('workspace.fs.up')}
          </button>
          <div className="ws-fs-current" title={current}>
            {current || t('common.loading')}
          </div>
          <button
            type="button"
            className="btn tiny"
            disabled={!current || loading}
            onClick={() => setMkdirOpen((v) => !v)}
          >
            {t('workspace.fs.newFolder')}
          </button>
        </div>

        {mkdirOpen && (
          <div className="ws-fs-mkdir">
            <input
              autoFocus
              value={mkdirName}
              onChange={(e) => setMkdirName(e.target.value)}
              placeholder={t('workspace.fs.newFolderPlaceholder')}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleMkdir();
                if (e.key === 'Escape') setMkdirOpen(false);
              }}
            />
            <button
              type="button"
              className="btn tiny primary"
              disabled={!mkdirName.trim() || mkdirBusy}
              onClick={handleMkdir}
            >
              {t('common.create')}
            </button>
            <button type="button" className="btn tiny" onClick={() => setMkdirOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        )}

        {error && <div className="form-error" style={{ margin: '8px 15px 0' }}>{error}</div>}

        <div className="ws-fs-list">
          {loading ? (
            <div className="ws-fs-empty">{t('common.loading')}</div>
          ) : entries.length === 0 ? (
            <div className="ws-fs-empty">{t('workspace.fs.empty')}</div>
          ) : (
            entries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                className="ws-fs-item"
                onClick={() => loadDir(entry.path)}
                title={entry.path}
              >
                <span>📁</span>
                <span className="ws-fs-item-name">{entry.name}</span>
                {entry.hasDotDevatlas && (
                  <span className="ws-badge dot-devatlas">{t('workspace.fs.devatlasBadge')}</span>
                )}
                {entry.isGitRepo && (
                  <span className="ws-badge git">{t('workspace.fs.gitBadge')}</span>
                )}
              </button>
            ))
          )}
        </div>

        <footer className="ws-fs-foot">
          <span className="ws-fs-foot-path" title={current}>
            {current}
          </span>
          <div className="ws-fs-foot-btns">
            <button type="button" className="btn tiny" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn tiny primary"
              disabled={!current}
              onClick={() => onSelect(current)}
            >
              {t('workspace.fs.selectCurrent')}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

export default function WorkspaceManagerModal({
  open,
  initialTab = 'list',
  workspaces = [],
  activeId = '',
  activeRoot = '',
  loading = false,
  onRefresh,
  onWorkspaceSwitched,
  onOpenInNewWindow,
  onNotify,
  onClose,
}) {
  const { t, isEn } = useI18n();
  const isDesktop = Boolean(typeof window !== 'undefined' && window.devatlasDesktop?.isDesktop);

  const [tab, setTab] = useState(initialTab);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all'); // 'all' | 'pinned'
  const [busyId, setBusyId] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editForm, setEditForm] = useState({ name: '', description: '', color: ACCENT_COLORS[0] });
  const [editSaving, setEditSaving] = useState(false);

  // Open / Create tab state
  const [openForm, setOpenForm] = useState({
    root: '',
    name: '',
    description: '',
    color: ACCENT_COLORS[0],
    createIfMissing: false,
    initTemplate: 'starter',
  });
  const [openBusy, setOpenBusy] = useState(false);
  const [openError, setOpenError] = useState('');

  // Migrate tab state
  const [migrateForm, setMigrateForm] = useState({
    sourceRoot: '',
    targetRoot: '',
    name: '',
    description: '',
    color: ACCENT_COLORS[1],
    mode: 'template',
    includeWorkdocs: true,
    createDir: true,
    switchAfter: true,
  });
  const [migrateBusy, setMigrateBusy] = useState(false);
  const [migrateError, setMigrateError] = useState('');
  const [migrateSuccess, setMigrateSuccess] = useState('');

  // Visual folder browser overlay state: null | { mode: 'quick-open' | 'open-field' | 'migrate-target', initialPath }
  const [browserState, setBrowserState] = useState(null);

  // Running terminals confirmation overlay state: null | { runningCount, retry: () => Promise<void> }
  const [confirmStop, setConfirmStop] = useState(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab || 'list');
    setOpenError('');
    setMigrateError('');
    setMigrateSuccess('');
    setEditingId('');
    setBrowserState(null);
    setConfirmStop(null);
    setMigrateForm((prev) => ({
      ...prev,
      sourceRoot: activeRoot || workspaces.find((w) => w.active || w.id === activeId)?.root || prev.sourceRoot,
    }));
    onRefresh?.();
  }, [open, initialTab, activeId, activeRoot]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredWorkspaces = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (workspaces || []).filter((ws) => {
      if (filter === 'pinned' && !ws.pinned) return false;
      if (!q) return true;
      return (
        String(ws.name || '').toLowerCase().includes(q) ||
        String(ws.root || '').toLowerCase().includes(q) ||
        String(ws.description || '').toLowerCase().includes(q) ||
        String(ws.gitBranch || '').toLowerCase().includes(q)
      );
    });
  }, [workspaces, search, filter]);

  if (!open) return null;

  const isConfirmRequired = (err) =>
    Boolean(err && (err.status === 409 || err.data?.requiresConfirm));

  const runWithStopConfirm = async (fn, onSuccess, onError) => {
    try {
      const result = await fn(false);
      await onSuccess?.(result);
    } catch (err) {
      if (isConfirmRequired(err)) {
        const count = Number(err.data?.runningCount) || 1;
        setConfirmStop({
          runningCount: count,
          retry: async () => {
            const result = await fn(true);
            await onSuccess?.(result);
          },
        });
      } else {
        onError?.(err);
      }
    }
  };

  const handleConfirmStop = async () => {
    if (!confirmStop?.retry) return;
    setConfirmBusy(true);
    try {
      await confirmStop.retry();
      setConfirmStop(null);
    } catch (err) {
      setConfirmStop(null);
      onNotify?.(err.message || t('common.operationFailed'), 'error');
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleActivate = async (ws) => {
    if (!ws || ws.active || ws.id === activeId) return;
    setBusyId(ws.id);
    await runWithStopConfirm(
      (stopRunning) => api.activateWorkspace(ws.id, { stopRunning }),
      (res) => {
        onWorkspaceSwitched?.(res);
        onClose?.();
      },
      (err) => onNotify?.(err.message || t('common.operationFailed'), 'error')
    );
    setBusyId('');
  };

  const handleTogglePin = async (ws) => {
    try {
      await api.updateWorkspace(ws.id, { pinned: !ws.pinned });
      await onRefresh?.();
    } catch (err) {
      onNotify?.(err.message || t('common.saveFailed'), 'error');
    }
  };

  const startInlineEdit = (ws) => {
    setEditingId(ws.id);
    setEditForm({
      name: ws.name || '',
      description: ws.description || '',
      color: ws.color || ACCENT_COLORS[0],
    });
  };

  const saveInlineEdit = async (ws) => {
    setEditSaving(true);
    try {
      await api.updateWorkspace(ws.id, {
        name: editForm.name.trim() || ws.name,
        description: editForm.description.trim(),
        color: editForm.color,
      });
      setEditingId('');
      await onRefresh?.();
      onNotify?.(t('workspace.toast.updated'), 'ok');
    } catch (err) {
      onNotify?.(err.message || t('common.saveFailed'), 'error');
    } finally {
      setEditSaving(false);
    }
  };

  const handleReveal = async (ws) => {
    try {
      if (isDesktop && typeof window.devatlasDesktop?.openPath === 'function') {
        await window.devatlasDesktop.openPath(ws.root);
      } else {
        await api.revealWorkspace(ws.root);
      }
      onNotify?.(t('workspace.toast.revealed'), 'ok');
    } catch (err) {
      onNotify?.(err.message || t('common.operationFailed'), 'error');
    }
  };

  const handleRemove = async (ws) => {
    if (ws.active || ws.id === activeId) return;
    if (!(await confirmDialog(t('workspace.removeConfirm', { name: ws.name || ws.root })))) return;
    try {
      await api.deleteWorkspace(ws.id, { deleteData: false });
      await onRefresh?.();
      onNotify?.(t('workspace.toast.removed'), 'ok');
    } catch (err) {
      onNotify?.(err.message || t('common.deleteFailed'), 'error');
    }
  };

  const quickOpenDir = async (dirPath) => {
    if (!dirPath) return;
    setOpenBusy(true);
    await runWithStopConfirm(
      (stopRunning) =>
        api.openWorkspace({
          root: dirPath,
          activate: true,
          stopRunning,
        }),
      (res) => {
        onWorkspaceSwitched?.(res);
        onClose?.();
      },
      (err) => onNotify?.(err.message || t('common.operationFailed'), 'error')
    );
    setOpenBusy(false);
  };

  const handleQuickOpenFolderBtn = async () => {
    if (isDesktop && typeof window.devatlasDesktop?.pickDirectory === 'function') {
      const picked = await window.devatlasDesktop.pickDirectory({
        title: t('workspace.fs.title'),
        defaultPath: activeRoot || undefined,
      });
      if (picked) await quickOpenDir(picked);
      return;
    }
    setBrowserState({ mode: 'quick-open', initialPath: activeRoot || '' });
  };

  const pickNativeInto = async (target) => {
    if (!isDesktop || typeof window.devatlasDesktop?.pickDirectory !== 'function') return;
    const defaultPath =
      target === 'open-field'
        ? openForm.root || activeRoot || undefined
        : migrateForm.targetRoot || activeRoot || undefined;
    const picked = await window.devatlasDesktop.pickDirectory({
      title: t('workspace.fs.title'),
      defaultPath,
    });
    if (!picked) return;
    if (target === 'open-field') {
      setOpenForm((prev) => ({
        ...prev,
        root: picked,
        name: prev.name || basenameOf(picked),
      }));
    } else {
      setMigrateForm((prev) => ({
        ...prev,
        targetRoot: picked,
        name: prev.name || basenameOf(picked),
      }));
    }
  };

  const handleOpenSubmit = async (e) => {
    e.preventDefault();
    const root = openForm.root.trim();
    if (!root) {
      setOpenError(t('workspace.open.pathRequired'));
      return;
    }
    setOpenBusy(true);
    setOpenError('');
    await runWithStopConfirm(
      (stopRunning) =>
        api.openWorkspace({
          root,
          name: openForm.name.trim() || undefined,
          description: openForm.description.trim() || undefined,
          color: openForm.color,
          createIfMissing: openForm.createIfMissing,
          initTemplate: openForm.initTemplate,
          activate: true,
          stopRunning,
        }),
      (res) => {
        onWorkspaceSwitched?.(res);
        onClose?.();
      },
      (err) => setOpenError(err.message || t('common.operationFailed'))
    );
    setOpenBusy(false);
  };

  const handleMigrateSubmit = async (e) => {
    e.preventDefault();
    const targetRoot = migrateForm.targetRoot.trim();
    if (!targetRoot) {
      setMigrateError(t('workspace.migrate.targetRequired'));
      return;
    }
    if (
      migrateForm.sourceRoot &&
      targetRoot.replace(/[\\/]+$/, '').toLowerCase() ===
        migrateForm.sourceRoot.replace(/[\\/]+$/, '').toLowerCase()
    ) {
      setMigrateError(t('workspace.migrate.samePath'));
      return;
    }
    setMigrateBusy(true);
    setMigrateError('');
    setMigrateSuccess('');
    await runWithStopConfirm(
      (stopRunning) =>
        api.migrateWorkspace({
          sourceRoot: migrateForm.sourceRoot || undefined,
          targetRoot,
          name: migrateForm.name.trim() || undefined,
          description: migrateForm.description.trim() || undefined,
          color: migrateForm.color,
          mode: migrateForm.mode,
          includeWorkdocs: migrateForm.mode === 'full' ? true : migrateForm.includeWorkdocs,
          createDir: migrateForm.createDir,
          switchAfter: migrateForm.switchAfter,
          stopRunning,
        }),
      async (res) => {
        const count = Array.isArray(res.migratedFiles)
          ? res.migratedFiles.length
          : Number(res.migratedFiles) || 0;
        const name = res.workspace?.name || basenameOf(targetRoot);
        const msg = t('workspace.migrate.success', { count, name });
        setMigrateSuccess(msg);
        onNotify?.(msg, 'ok');
        await onRefresh?.();
        if (migrateForm.switchAfter && res.state) {
          onWorkspaceSwitched?.(res);
          onClose?.();
        }
      },
      (err) => setMigrateError(err.message || t('common.operationFailed'))
    );
    setMigrateBusy(false);
  };

  return (
    <div className="modal-backdrop ws-modal-backdrop" onMouseDown={onClose}>
      <div className="ws-modal" onMouseDown={(e) => e.stopPropagation()}>
        <header className="ws-modal-head">
          <div>
            <span className="kicker">{t('workspace.kicker')}</span>
            <h2>{t('workspace.title')}</h2>
          </div>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            ✕
          </button>
        </header>

        <nav className="ws-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'list'}
            className={`ws-tab ${tab === 'list' ? 'is-active' : ''}`}
            onClick={() => setTab('list')}
          >
            {t('workspace.tab.list')}
            <span className="ws-tab-count">{workspaces.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'open'}
            className={`ws-tab ${tab === 'open' ? 'is-active' : ''}`}
            onClick={() => setTab('open')}
          >
            {t('workspace.tab.open')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'migrate'}
            className={`ws-tab ${tab === 'migrate' ? 'is-active' : ''}`}
            onClick={() => setTab('migrate')}
          >
            {t('workspace.tab.migrate')}
          </button>
        </nav>

        <div className="ws-modal-body">
          {tab === 'list' && (
            <>
              <div className="ws-toolbar">
                <input
                  className="ws-search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('workspace.searchPlaceholder')}
                />
                <div className="ws-filters">
                  <button
                    type="button"
                    className={`ws-filter-chip ${filter === 'all' ? 'is-active' : ''}`}
                    onClick={() => setFilter('all')}
                  >
                    {t('workspace.filterAll')}
                  </button>
                  <button
                    type="button"
                    className={`ws-filter-chip ${filter === 'pinned' ? 'is-active' : ''}`}
                    onClick={() => setFilter('pinned')}
                  >
                    ★ {t('workspace.filterPinned')}
                  </button>
                </div>
                <div className="ws-quick-btns">
                  <button
                    type="button"
                    className="btn tiny"
                    disabled={openBusy}
                    onClick={handleQuickOpenFolderBtn}
                  >
                    📂 {t('workspace.openFolderBtn')}
                  </button>
                  <button
                    type="button"
                    className="btn tiny primary"
                    onClick={() => {
                      setOpenForm((prev) => ({ ...prev, createIfMissing: true }));
                      setTab('open');
                    }}
                  >
                    {t('workspace.newBtn')}
                  </button>
                </div>
              </div>

              {loading && workspaces.length === 0 ? (
                <div className="ws-empty">
                  <strong>{t('common.loading')}</strong>
                </div>
              ) : filteredWorkspaces.length === 0 ? (
                <div className="ws-empty">
                  <strong>{t('workspace.emptyList')}</strong>
                  <p>{t('workspace.emptyListHint')}</p>
                </div>
              ) : (
                <div className="ws-list">
                  {filteredWorkspaces.map((ws) => {
                    const isActive = Boolean(ws.active || ws.id === activeId);
                    const isEditing = editingId === ws.id;
                    const percent = Math.max(0, Math.min(100, Math.round(Number(ws.avgPercent) || 0)));
                    return (
                      <div
                        key={ws.id}
                        className={`ws-card ${isActive ? 'is-active' : ''}`}
                        style={{ '--ws-accent': ws.color || ACCENT_COLORS[0] }}
                      >
                        <div className="ws-card-top">
                          <div className="ws-card-main">
                            <div className="ws-card-title-row">
                              <span className="ws-dot" />
                              <span className="ws-name" title={ws.name}>
                                {ws.name || basenameOf(ws.root)}
                              </span>
                              {isActive && (
                                <span className="ws-badge active">{t('workspace.activeBadge')}</span>
                              )}
                              {ws.hasDotDevatlas && (
                                <span className="ws-badge dot-devatlas">
                                  {t('workspace.hasDotDevatlas')}
                                </span>
                              )}
                              {ws.gitBranch && (
                                <span className="ws-badge git">⎇ {ws.gitBranch}</span>
                              )}
                              {ws.exists === false && (
                                <span className="ws-badge missing">{t('workspace.missingPath')}</span>
                              )}
                            </div>
                            <div className="ws-path" title={ws.root}>
                              {ws.root}
                            </div>
                            {ws.description && <div className="ws-desc">{ws.description}</div>}
                          </div>

                          <div className="ws-card-actions">
                            {!isActive && (
                              <button
                                type="button"
                                className="btn tiny primary"
                                disabled={busyId === ws.id || ws.exists === false}
                                onClick={() => handleActivate(ws)}
                              >
                                {busyId === ws.id ? t('workspace.switching') : t('workspace.switch')}
                              </button>
                            )}
                            {onOpenInNewWindow && (
                              <button
                                type="button"
                                className="btn tiny"
                                disabled={ws.exists === false}
                                title={isEn ? 'Open in New Window' : '在新窗口打开'}
                                onClick={() => {
                                  onOpenInNewWindow(
                                    ws.kind === 'ssh' ? { ssh: ws.ssh } : { projectRoot: ws.root }
                                  );
                                  onClose?.();
                                }}
                              >
                                ⧉ {isEn ? 'New Win' : '新窗口'}
                              </button>
                            )}
                            <button
                              type="button"
                              className={`icon-btn small ws-pin-btn ${ws.pinned ? 'is-pinned' : ''}`}
                              title={ws.pinned ? t('workspace.unpin') : t('workspace.pin')}
                              onClick={() => handleTogglePin(ws)}
                            >
                              {ws.pinned ? '★' : '☆'}
                            </button>
                            <button
                              type="button"
                              className={`icon-btn small ${isEditing ? 'active' : ''}`}
                              title={t('workspace.edit')}
                              onClick={() => (isEditing ? setEditingId('') : startInlineEdit(ws))}
                            >
                              ✎
                            </button>
                            <button
                              type="button"
                              className="icon-btn small"
                              title={t('workspace.reveal')}
                              disabled={ws.exists === false}
                              onClick={() => handleReveal(ws)}
                            >
                              ↗
                            </button>
                            {!isActive && (
                              <button
                                type="button"
                                className="icon-btn small"
                                title={t('workspace.remove')}
                                onClick={() => handleRemove(ws)}
                              >
                                ✕
                              </button>
                            )}
                          </div>
                        </div>

                        {isEditing && (
                          <div className="ws-inline-edit">
                            <div className="ws-inline-grid">
                              <label className="field">
                                <span>{t('workspace.editName')}</span>
                                <input
                                  value={editForm.name}
                                  onChange={(e) =>
                                    setEditForm((prev) => ({ ...prev, name: e.target.value }))
                                  }
                                />
                              </label>
                              <label className="field">
                                <span>{t('workspace.editDesc')}</span>
                                <input
                                  value={editForm.description}
                                  onChange={(e) =>
                                    setEditForm((prev) => ({ ...prev, description: e.target.value }))
                                  }
                                />
                              </label>
                            </div>
                            <div className="ws-inline-foot">
                              <div className="swatches">
                                {ACCENT_COLORS.map((color) => (
                                  <button
                                    key={color}
                                    type="button"
                                    className={`swatch ${editForm.color === color ? 'is-active' : ''}`}
                                    style={{ background: color }}
                                    onClick={() => setEditForm((prev) => ({ ...prev, color }))}
                                    title={color}
                                  />
                                ))}
                              </div>
                              <div className="ws-inline-btns">
                                <button
                                  type="button"
                                  className="btn tiny"
                                  onClick={() => setEditingId('')}
                                >
                                  {t('common.cancel')}
                                </button>
                                <button
                                  type="button"
                                  className="btn tiny primary"
                                  disabled={editSaving}
                                  onClick={() => saveInlineEdit(ws)}
                                >
                                  {editSaving ? t('common.saving') : t('common.save')}
                                </button>
                              </div>
                            </div>
                          </div>
                        )}

                        <div className="ws-card-foot">
                          <div className="ws-stats">
                            <span>{t('workspace.statsGroups', { count: ws.nodeCount ?? 0 })}</span>
                            <span>·</span>
                            <span>{t('workspace.statsChats', { count: ws.convCount ?? 0 })}</span>
                            <span>·</span>
                            <span className="ws-progress-wrap">
                              <span className="ws-progress-bar">
                                <i style={{ width: `${percent}%` }} />
                              </span>
                              <span>{t('workspace.avgProgress', { percent })}</span>
                            </span>
                          </div>
                          <span className="ws-last-opened">
                            {t('workspace.lastOpened', {
                              time: formatRelativeTime(ws.lastOpenedAt || ws.createdAt, t),
                            })}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {tab === 'open' && (
            <form className="ws-form-wrap" onSubmit={handleOpenSubmit}>
              <div className="ws-info-banner">
                <span>✦</span>
                <span>{t('workspace.open.note')}</span>
              </div>

              <label className="field" style={{ margin: 0 }}>
                <span>{t('workspace.open.pathLabel')}</span>
                <div className="ws-path-row">
                  <PathAutocompleteInput
                    mode="local"
                    value={openForm.root}
                    onChange={(next) =>
                      setOpenForm((prev) => ({
                        ...prev,
                        root: next,
                      }))
                    }
                    placeholder={t('workspace.open.pathPlaceholder')}
                    testId="ws-open-root-input"
                  />
                  {isDesktop && (
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => pickNativeInto('open-field')}
                    >
                      📂 {t('workspace.open.browseNative')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn tiny"
                    onClick={() =>
                      setBrowserState({
                        mode: 'open-field',
                        initialPath: openForm.root || activeRoot || '',
                      })
                    }
                  >
                    🗂 {t('workspace.open.browseVisual')}
                  </button>
                </div>
              </label>

              <label className="check-row" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={openForm.createIfMissing}
                  onChange={(e) =>
                    setOpenForm((prev) => ({ ...prev, createIfMissing: e.target.checked }))
                  }
                />
                <span>{t('workspace.open.createIfMissing')}</span>
              </label>

              <div className="ws-two-col">
                <label className="field" style={{ margin: 0 }}>
                  <span>{t('workspace.open.nameLabel')}</span>
                  <input
                    value={openForm.name}
                    onChange={(e) => setOpenForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder={t('workspace.open.namePlaceholder')}
                  />
                </label>

                <label className="field" style={{ margin: 0 }}>
                  <span>{t('workspace.open.descLabel')}</span>
                  <input
                    value={openForm.description}
                    onChange={(e) =>
                      setOpenForm((prev) => ({ ...prev, description: e.target.value }))
                    }
                    placeholder={t('workspace.open.descPlaceholder')}
                  />
                </label>
              </div>

              <div className="field" style={{ margin: 0 }}>
                <span>{t('workspace.editColor')}</span>
                <div className="swatches">
                  {ACCENT_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`swatch ${openForm.color === color ? 'is-active' : ''}`}
                      style={{ background: color }}
                      onClick={() => setOpenForm((prev) => ({ ...prev, color }))}
                      title={color}
                    />
                  ))}
                </div>
              </div>

              <div className="field" style={{ margin: 0 }}>
                <span>{t('workspace.open.templateLabel')}</span>
                <div className="ws-choice-grid">
                  <button
                    type="button"
                    className={`ws-choice-card ${openForm.initTemplate === 'starter' ? 'is-selected' : ''}`}
                    onClick={() => setOpenForm((prev) => ({ ...prev, initTemplate: 'starter' }))}
                  >
                    <strong>{t('workspace.open.templateStarter')}</strong>
                    <span>{t('workspace.open.templateStarterDesc')}</span>
                  </button>
                  <button
                    type="button"
                    className={`ws-choice-card ${openForm.initTemplate === 'empty' ? 'is-selected' : ''}`}
                    onClick={() => setOpenForm((prev) => ({ ...prev, initTemplate: 'empty' }))}
                  >
                    <strong>{t('workspace.open.templateEmpty')}</strong>
                    <span>{t('workspace.open.templateEmptyDesc')}</span>
                  </button>
                </div>
              </div>

              {openError && <div className="form-error">{openError}</div>}

              <div className="ws-form-actions">
                <button type="button" className="btn" onClick={onClose}>
                  {t('common.cancel')}
                </button>
                <button type="submit" className="btn primary" disabled={openBusy}>
                  {openBusy ? t('workspace.open.submitting') : t('workspace.open.submit')}
                </button>
              </div>
            </form>
          )}

          {tab === 'migrate' && (
            <form className="ws-form-wrap" onSubmit={handleMigrateSubmit}>
              <label className="field" style={{ margin: 0 }}>
                <span>{t('workspace.migrate.sourceLabel')}</span>
                <select
                  value={migrateForm.sourceRoot}
                  onChange={(e) =>
                    setMigrateForm((prev) => ({ ...prev, sourceRoot: e.target.value }))
                  }
                >
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.root}>
                      {ws.name} ({ws.root})
                    </option>
                  ))}
                </select>
              </label>

              <label className="field" style={{ margin: 0 }}>
                <span>{t('workspace.migrate.targetLabel')}</span>
                <div className="ws-path-row">
                  <PathAutocompleteInput
                    mode="local"
                    value={migrateForm.targetRoot}
                    onChange={(next) =>
                      setMigrateForm((prev) => ({ ...prev, targetRoot: next }))
                    }
                    placeholder={t('workspace.migrate.targetPlaceholder')}
                    testId="ws-migrate-target-input"
                  />
                  {isDesktop && (
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => pickNativeInto('migrate-target')}
                    >
                      📂 {t('workspace.open.browseNative')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn tiny"
                    onClick={() =>
                      setBrowserState({
                        mode: 'migrate-target',
                        initialPath: migrateForm.targetRoot || activeRoot || '',
                      })
                    }
                  >
                    🗂 {t('workspace.open.browseVisual')}
                  </button>
                </div>
              </label>

              <div className="ws-two-col">
                <label className="field" style={{ margin: 0 }}>
                  <span>{t('workspace.open.nameLabel')}</span>
                  <input
                    value={migrateForm.name}
                    onChange={(e) => setMigrateForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder={t('workspace.open.namePlaceholder')}
                  />
                </label>

                <label className="field" style={{ margin: 0 }}>
                  <span>{t('workspace.open.descLabel')}</span>
                  <input
                    value={migrateForm.description}
                    onChange={(e) =>
                      setMigrateForm((prev) => ({ ...prev, description: e.target.value }))
                    }
                    placeholder={t('workspace.open.descPlaceholder')}
                  />
                </label>
              </div>

              <div className="field" style={{ margin: 0 }}>
                <span>{t('workspace.migrate.modeLabel')}</span>
                <div className="ws-choice-grid">
                  <button
                    type="button"
                    className={`ws-choice-card ${migrateForm.mode === 'template' ? 'is-selected' : ''}`}
                    onClick={() => setMigrateForm((prev) => ({ ...prev, mode: 'template' }))}
                  >
                    <strong>{t('workspace.migrate.modeTemplate')}</strong>
                    <span>{t('workspace.migrate.modeTemplateDesc')}</span>
                  </button>
                  <button
                    type="button"
                    className={`ws-choice-card ${migrateForm.mode === 'full' ? 'is-selected' : ''}`}
                    onClick={() => setMigrateForm((prev) => ({ ...prev, mode: 'full' }))}
                  >
                    <strong>{t('workspace.migrate.modeFull')}</strong>
                    <span>{t('workspace.migrate.modeFullDesc')}</span>
                  </button>
                </div>
              </div>

              {migrateForm.mode === 'template' && (
                <label className="check-row" style={{ margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={migrateForm.includeWorkdocs}
                    onChange={(e) =>
                      setMigrateForm((prev) => ({ ...prev, includeWorkdocs: e.target.checked }))
                    }
                  />
                  <span>{t('workspace.migrate.includeWorkdocs')}</span>
                </label>
              )}

              <label className="check-row" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={migrateForm.createDir}
                  onChange={(e) =>
                    setMigrateForm((prev) => ({ ...prev, createDir: e.target.checked }))
                  }
                />
                <span>{t('workspace.migrate.createDir')}</span>
              </label>

              <label className="check-row" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={migrateForm.switchAfter}
                  onChange={(e) =>
                    setMigrateForm((prev) => ({ ...prev, switchAfter: e.target.checked }))
                  }
                />
                <span>{t('workspace.migrate.switchAfter')}</span>
              </label>

              {migrateError && <div className="form-error">{migrateError}</div>}
              {migrateSuccess && <div className="ws-success-banner">{migrateSuccess}</div>}

              <div className="ws-form-actions">
                <button type="button" className="btn" onClick={onClose}>
                  {t('common.cancel')}
                </button>
                <button type="submit" className="btn primary" disabled={migrateBusy}>
                  {migrateBusy ? t('workspace.migrate.submitting') : t('workspace.migrate.submit')}
                </button>
              </div>
            </form>
          )}
        </div>

        {browserState && (
          <FolderBrowserOverlay
            initialPath={browserState.initialPath}
            onClose={() => setBrowserState(null)}
            onSelect={async (pickedPath) => {
              const mode = browserState.mode;
              setBrowserState(null);
              if (mode === 'quick-open') {
                await quickOpenDir(pickedPath);
              } else if (mode === 'open-field') {
                setOpenForm((prev) => ({
                  ...prev,
                  root: pickedPath,
                  name: prev.name || basenameOf(pickedPath),
                }));
              } else if (mode === 'migrate-target') {
                setMigrateForm((prev) => ({
                  ...prev,
                  targetRoot: pickedPath,
                  name: prev.name || basenameOf(pickedPath),
                }));
              }
            }}
          />
        )}

        {confirmStop && (
          <div className="ws-overlay" onMouseDown={() => !confirmBusy && setConfirmStop(null)}>
            <div className="ws-confirm-dialog" onMouseDown={(e) => e.stopPropagation()}>
              <h3>{t('workspace.confirmStop.title')}</h3>
              <p>{t('workspace.confirmStop.desc', { count: confirmStop.runningCount })}</p>
              <div className="ws-confirm-btns">
                <button
                  type="button"
                  className="btn"
                  disabled={confirmBusy}
                  onClick={() => setConfirmStop(null)}
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={confirmBusy}
                  onClick={handleConfirmStop}
                >
                  {confirmBusy ? t('workspace.switching') : t('workspace.confirmStop.confirm')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
