import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { useI18n } from './i18n.js';
import { confirmDialog } from './confirm.js';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function fileIconFor(entry) {
  if (entry.isDir) return '📁';
  const kind = entry.previewKind;
  if (kind === 'pdf') return '📕';
  if (kind === 'markdown') return '📝';
  if (kind === 'html') return '🌐';
  if (kind === 'image') return '🖼️';
  const ext = (entry.ext || '').toLowerCase();
  if (['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'].includes(ext)) return '📜';
  if (['.py'].includes(ext)) return '🐍';
  if (['.json', '.yaml', '.yml', '.toml'].includes(ext)) return '⚙️';
  if (['.css', '.scss', '.less'].includes(ext)) return '🎨';
  if (['.sh', '.bash', '.ps1'].includes(ext)) return '💻';
  return '📄';
}

/**
 * VS Code-style Explorer Sidebar (works identically for Local and SSH Remote workspaces).
 * Lazy-loads folder children, supports quick search, create/rename/delete, upload/download,
 * Git status badges, and 1-click handoff to local VS Code (`code --remote ssh-remote+...`).
 */
export default function FileExplorer({
  open,
  width = 256,
  onResizeWidth,
  projectName,
  projectRoot,
  sshSession,
  activeFilePath,
  onOpenFile,
  onOpenSshModal,
  onClose,
  onNotify,
}) {
  const { isEn } = useI18n();
  const [treeCache, setTreeCache] = useState({}); // relPath -> { entries, truncated, total }
  const [expanded, setExpanded] = useState(() => new Set(['']));
  const [loadingDirs, setLoadingDirs] = useState(() => new Set());
  const [showHidden, setShowHidden] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [creating, setCreating] = useState(null); // { parentPath, isDir }
  const [createName, setCreateName] = useState('');
  const [renamingPath, setRenamingPath] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [ctxMenu, setCtxMenu] = useState(null); // { x, y, entry }
  const [selectedDir, setSelectedDir] = useState('');
  const [dropTargetDir, setDropTargetDir] = useState(null); // null = not dragging external files, '' = root, 'sub/dir' = folder
  const [uploadingDrop, setUploadingDrop] = useState(false);
  const uploadInputRef = useRef(null);
  const searchTimerRef = useRef(null);
  const isDesktop = Boolean(typeof window !== 'undefined' && window.devatlasDesktop?.isDesktop);

  const loadDir = useCallback(
    async (relPath = '', opts = {}) => {
      const key = relPath || '';
      setLoadingDirs((prev) => new Set(prev).add(key));
      try {
        const res = await api.listFileTree(key, {
          hidden: opts.hidden ?? showHidden,
          ignored: opts.ignored ?? showIgnored,
        });
        setTreeCache((prev) => ({
          ...prev,
          [key]: {
            entries: Array.isArray(res?.entries) ? res.entries : [],
            truncated: Boolean(res?.truncated),
            total: Number(res?.total) || 0,
          },
        }));
      } catch (err) {
        if (key === '') onNotify?.(err.message || '加载目录失败', 'error');
      } finally {
        setLoadingDirs((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [onNotify, showHidden, showIgnored]
  );

  const refreshAll = useCallback(() => {
    setTreeCache({});
    loadDir('');
    for (const dir of expanded) {
      if (dir) loadDir(dir);
    }
  }, [expanded, loadDir]);

  // Reload root whenever explorer opens, workspace changes, SSH connects, or filter toggles
  useEffect(() => {
    if (!open) return;
    setTreeCache({});
    setExpanded(new Set(['']));
    setSelectedDir('');
    loadDir('', { hidden: showHidden, ignored: showIgnored });
  }, [
    open,
    projectRoot,
    sshSession?.id,
    sshSession?.status,
    sshSession?.remoteRoot,
    showHidden,
    showIgnored,
    loadDir,
  ]);

  // Debounced filename search
  useEffect(() => {
    window.clearTimeout(searchTimerRef.current);
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    searchTimerRef.current = window.setTimeout(async () => {
      try {
        const res = await api.searchFiles(trimmed, showHidden);
        setSearchResults(res);
      } catch {
        setSearchResults({ results: [], truncated: false });
      } finally {
        setSearching(false);
      }
    }, 220);
    return () => window.clearTimeout(searchTimerRef.current);
  }, [query, showHidden]);

  // Close context menu on outside click / Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  if (!open) return null;

  const panelWidth = Math.max(200, Math.min(520, Math.round(Number(width) || 260)));

  const startResize = (event) => {
    if (!onResizeWidth) return;
    event.preventDefault();
    const startX = event.clientX;
    const startW = panelWidth;
    document.body.classList.add('is-resizing-inspector');
    const onMove = (ev) => {
      const next = Math.max(200, Math.min(520, Math.round(startW + (ev.clientX - startX))));
      onResizeWidth(next);
    };
    const onUp = () => {
      document.body.classList.remove('is-resizing-inspector');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const toggleDir = (relPath) => {
    setSelectedDir(relPath);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) {
        next.delete(relPath);
      } else {
        next.add(relPath);
        if (!treeCache[relPath]) loadDir(relPath);
      }
      return next;
    });
  };

  const submitCreate = async () => {
    if (!creating) return;
    const name = createName.trim();
    if (!name) {
      setCreating(null);
      return;
    }
    try {
      const res = await api.createFileEntry(creating.parentPath, name, creating.isDir);
      const parentKey = creating.parentPath || '';
      setCreating(null);
      setCreateName('');
      await loadDir(parentKey);
      if (!creating.isDir && res?.relPath) {
        onOpenFile?.(res.relPath);
      }
    } catch (err) {
      onNotify?.(err.message || '创建失败', 'error');
    }
  };

  const submitRename = async (entry) => {
    const nextName = renameDraft.trim();
    setRenamingPath('');
    if (!nextName || nextName === entry.name) return;
    try {
      await api.renameFileEntry(entry.relPath, nextName);
      const parentKey = entry.relPath.includes('/')
        ? entry.relPath.slice(0, entry.relPath.lastIndexOf('/'))
        : '';
      await loadDir(parentKey);
      onNotify?.(isEn ? `Renamed to ${nextName}` : `已重命名为 ${nextName}`, 'ok');
    } catch (err) {
      onNotify?.(err.message || '重命名失败', 'error');
    }
  };

  const handleDelete = async (entry) => {
    const ok = await confirmDialog(
      isEn
        ? `Delete ${entry.isDir ? 'folder' : 'file'} “${entry.relPath}”? This cannot be undone.`
        : `确定删除${entry.isDir ? '文件夹' : '文件'}「${entry.relPath}」？此操作不可撤销。`,
      { danger: true }
    );
    if (!ok) return;
    try {
      await api.deleteFileEntry(entry.relPath);
      const parentKey = entry.relPath.includes('/')
        ? entry.relPath.slice(0, entry.relPath.lastIndexOf('/'))
        : '';
      await loadDir(parentKey);
      onNotify?.(isEn ? 'Deleted' : '已删除', 'ok');
    } catch (err) {
      onNotify?.(err.message || '删除失败', 'error');
    }
  };

  const uploadFilesToDir = async (targetDir, fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    setUploadingDrop(true);
    try {
      for (const file of files) {
        await api.uploadWorkspaceFile(targetDir || '', file);
      }
      await loadDir(targetDir || '');
      if (targetDir) setExpanded((prev) => new Set(prev).add(targetDir));
      onNotify?.(
        isEn
          ? `Uploaded ${files.length} file(s) to ${targetDir || 'root'}`
          : `已上传 ${files.length} 个文件到「${targetDir || '根目录'}」`,
        'ok'
      );
    } catch (err) {
      onNotify?.(err.message || '上传失败', 'error');
    } finally {
      setUploadingDrop(false);
    }
  };

  const handleUploadChange = async (event) => {
    const fileList = Array.from(event.target.files || []);
    event.target.value = '';
    if (!fileList.length) return;
    await uploadFilesToDir(selectedDir || '', fileList);
  };

  const isExternalFileDrag = (dataTransfer) => {
    if (!dataTransfer) return false;
    const types = Array.from(dataTransfer.types || []);
    if (types.includes('application/x-devatlas-path')) return false;
    return types.includes('Files');
  };

  const triggerNativeDragOut = (entry, event) => {
    if (!entry || entry.isDir) return;
    const absUrl = `${window.location.origin}${api.rawFileUrl(entry.relPath, { download: true })}`;
    if (isDesktop && typeof window.devatlasDesktop?.startFileDrag === 'function') {
      event.preventDefault();
      event.stopPropagation();
      window.devatlasDesktop
        .startFileDrag({ url: absUrl, filename: entry.name })
        .then((res) => {
          if (res && res.ok === false && res.error) {
            onNotify?.(res.error, 'error');
          }
        })
        .catch(() => {});
      return;
    }
    try {
      event.dataTransfer.setData('DownloadURL', `application/octet-stream:${entry.name}:${absUrl}`);
    } catch {}
  };

  const handleCopyPath = async (relPath) => {
    try {
      await navigator.clipboard.writeText(relPath);
      onNotify?.(isEn ? `Copied: ${relPath}` : `已复制路径：${relPath}`, 'ok');
    } catch {
      onNotify?.('复制失败', 'error');
    }
  };

  const handleOpenVsCode = async () => {
    try {
      await api.openInVsCode();
      onNotify?.(
        isEn ? 'Launching VS Code…' : '正在调用本机 VS Code 打开当前工作目录…',
        'ok'
      );
    } catch (err) {
      onNotify?.(err.message || '启动 VS Code 失败', 'error');
    }
  };

  const renderDirEntries = (dirRelPath, depth = 0) => {
    const bucket = treeCache[dirRelPath];
    const isLoading = loadingDirs.has(dirRelPath);
    if (!bucket && isLoading) {
      return (
        <div className="fe-loading" style={{ paddingLeft: 12 + depth * 14 }}>
          {isEn ? 'Loading…' : '加载中…'}
        </div>
      );
    }
    if (!bucket) return null;

    return (
      <>
        {creating && creating.parentPath === dirRelPath && (
          <div className="fe-create-row" style={{ paddingLeft: 10 + depth * 14 }}>
            <span>{creating.isDir ? '📁' : '📄'}</span>
            <input
              autoFocus
              value={createName}
              placeholder={creating.isDir ? (isEn ? 'Folder name' : '新建文件夹名') : (isEn ? 'File name' : '新建文件名')}
              onChange={(e) => setCreateName(e.target.value)}
              onBlur={submitCreate}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitCreate();
                if (e.key === 'Escape') setCreating(null);
              }}
            />
          </div>
        )}
        {bucket.entries.length === 0 && (
          <div className="fe-empty-dir" style={{ paddingLeft: 14 + depth * 14 }}>
            {isEn ? '(empty)' : '（空目录）'}
          </div>
        )}
        {bucket.entries.map((entry) => {
          const isExp = entry.isDir && expanded.has(entry.relPath);
          const isActive = !entry.isDir && activeFilePath === entry.relPath;
          const isRenaming = renamingPath === entry.relPath;
          const isDropTarget = entry.isDir && dropTargetDir === entry.relPath;
          const downloadHref = !entry.isDir
            ? api.rawFileUrl(entry.relPath, { download: true })
            : '';
          return (
            <React.Fragment key={entry.relPath}>
              <div
                className={`fe-row ${entry.isDir ? 'is-dir' : 'is-file'} ${isActive ? 'is-active' : ''} ${isDropTarget ? 'is-drop-target' : ''}`}
                style={{ paddingLeft: 8 + depth * 14 }}
                data-testid={`fe-entry-${entry.relPath}`}
                draggable={!isRenaming}
                onDragStart={(e) => {
                  if (!entry.isDir && e.altKey && isDesktop) {
                    triggerNativeDragOut(entry, e);
                    return;
                  }
                  e.dataTransfer.effectAllowed = 'copy';
                  e.dataTransfer.setData('application/x-devatlas-path', entry.relPath);
                  e.dataTransfer.setData('text/plain', entry.relPath);
                  if (!entry.isDir) {
                    const absUrl = `${window.location.origin}${downloadHref}`;
                    try {
                      e.dataTransfer.setData(
                        'DownloadURL',
                        `application/octet-stream:${entry.name}:${absUrl}`
                      );
                    } catch {}
                  }
                }}
                onDragOver={(e) => {
                  if (!isExternalFileDrag(e.dataTransfer)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'copy';
                  const target = entry.isDir
                    ? entry.relPath
                    : entry.relPath.includes('/')
                      ? entry.relPath.slice(0, entry.relPath.lastIndexOf('/'))
                      : '';
                  if (dropTargetDir !== target) setDropTargetDir(target);
                }}
                onDrop={(e) => {
                  if (!isExternalFileDrag(e.dataTransfer)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const target = entry.isDir
                    ? entry.relPath
                    : entry.relPath.includes('/')
                      ? entry.relPath.slice(0, entry.relPath.lastIndexOf('/'))
                      : '';
                  setDropTargetDir(null);
                  uploadFilesToDir(target, e.dataTransfer.files);
                }}
                onClick={() => {
                  if (entry.isDir) {
                    toggleDir(entry.relPath);
                  } else {
                    const parentDir = entry.relPath.includes('/')
                      ? entry.relPath.slice(0, entry.relPath.lastIndexOf('/'))
                      : '';
                    setSelectedDir(parentDir);
                    onOpenFile?.(entry.relPath);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setCtxMenu({ x: e.clientX, y: e.clientY, entry });
                }}
                title={`${entry.relPath}${entry.isDir ? '' : ` · ${formatBytes(entry.size)}`}${!entry.isDir ? (isEn ? ' · Drag into chat to insert path, or drag ⤓ to desktop to download' : ' · 拖入对话插路径；拖右侧 ⤓ 到桌面下载') : ''}`}
              >
                <span className="fe-caret">{entry.isDir ? (isExp ? '▾' : '▸') : ''}</span>
                <span className="fe-icon">{fileIconFor(entry)}</span>
                {isRenaming ? (
                  <input
                    className="fe-rename-input"
                    autoFocus
                    value={renameDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => submitRename(entry)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') submitRename(entry);
                      if (e.key === 'Escape') setRenamingPath('');
                    }}
                  />
                ) : (
                  <span className="fe-name">{entry.name}</span>
                )}
                {entry.gitStatus && (
                  <span className={`fe-git is-${entry.gitStatus === '?' ? 'U' : entry.gitStatus}`}>
                    {entry.gitStatus === '?' ? 'U' : entry.gitStatus}
                  </span>
                )}
                {!entry.isDir && !isRenaming && (
                  <a
                    className="fe-drag-out"
                    href={downloadHref}
                    download={entry.name}
                    draggable
                    title={
                      isEn
                        ? 'Drag out to desktop/folder to download (or click to download)'
                        : '拖出到桌面/文件夹下载（点击直接下载）'
                    }
                    onClick={(e) => e.stopPropagation()}
                    onDragStart={(e) => triggerNativeDragOut(entry, e)}
                  >
                    ⤓
                  </a>
                )}
              </div>
              {isExp && renderDirEntries(entry.relPath, depth + 1)}
            </React.Fragment>
          );
        })}
        {bucket.truncated && (
          <div className="fe-truncated" style={{ paddingLeft: 14 + depth * 14 }}>
            {isEn
              ? `Showing first ${bucket.entries.length} of ${bucket.total} items`
              : `已截断显示前 ${bucket.entries.length} / ${bucket.total} 项（防卡死保护）`}
          </div>
        )}
      </>
    );
  };

  return (
    <aside
      className="file-explorer"
      data-testid="file-explorer"
      style={{ width: `${panelWidth}px`, flexBasis: `${panelWidth}px` }}
    >
      <header className="fe-head">
        <div className="fe-head-top">
          <div className="fe-title-group">
            <span className="fe-kicker">EXPLORER</span>
            <strong title={projectRoot}>{projectName || 'Workspace'}</strong>
          </div>
          <div className="fe-head-actions">
            <button
              type="button"
              className="icon-btn small"
              title={isEn ? 'New file' : '新建文件'}
              onClick={() => {
                setCreating({ parentPath: selectedDir || '', isDir: false });
                setCreateName('');
              }}
            >
              +📄
            </button>
            <button
              type="button"
              className="icon-btn small"
              title={isEn ? 'New folder' : '新建文件夹'}
              onClick={() => {
                setCreating({ parentPath: selectedDir || '', isDir: true });
                setCreateName('');
              }}
            >
              +📁
            </button>
            <button
              type="button"
              className="icon-btn small"
              title={isEn ? 'Upload file(s)' : '上传文件到当前目录'}
              onClick={() => uploadInputRef.current?.click()}
            >
              ⬆
            </button>
            <button
              type="button"
              className="icon-btn small"
              title={isEn ? 'Refresh tree' : '刷新文件树'}
              onClick={refreshAll}
            >
              ↻
            </button>
            <button
              type="button"
              className="icon-btn small"
              title={isEn ? 'Close Explorer' : '收起文件浏览器'}
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>

        <input
          ref={uploadInputRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          onChange={handleUploadChange}
        />

        {sshSession && (
          <div
            className={`fe-ssh-strip ${sshSession.status !== 'connected' ? 'is-offline' : ''}`}
            onClick={onOpenSshModal}
            title={
              sshSession.status !== 'connected'
                ? `${sshSession.error || 'SSH 未连接'}（点击打开 SSH 重连）`
                : sshSession.remoteRoot
            }
          >
            <span className={`fe-ssh-dot is-${sshSession.status || 'connected'}`} />
            <strong>
              {sshSession.status !== 'connected'
                ? isEn
                  ? `SSH Offline: ${sshSession.host}`
                  : `SSH 未连接: ${sshSession.host}`
                : `SSH: ${sshSession.host}`}
            </strong>
            <code>{sshSession.remoteRoot}</code>
          </div>
        )}

        <div className="fe-search-row">
          <input
            type="search"
            className="fe-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isEn ? 'Search files…' : '搜索文件名 / 路径…'}
          />
          <button
            type="button"
            className={`fe-filter-btn ${showHidden ? 'is-on' : ''}`}
            title={isEn ? 'Toggle hidden dotfiles' : '显示隐藏文件 (.dotfiles)'}
            onClick={() => setShowHidden((v) => !v)}
          >
            .*
          </button>
          <button
            type="button"
            className={`fe-filter-btn ${showIgnored ? 'is-on' : ''}`}
            title={isEn ? 'Show node_modules / dist' : '显示忽略目录 (node_modules 等)'}
            onClick={() => setShowIgnored((v) => !v)}
          >
            ⚙
          </button>
        </div>
      </header>

      <div
        className={`fe-tree ${dropTargetDir !== null ? 'is-drop-over' : ''}`}
        data-testid="fe-tree"
        onDragOver={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          if (dropTargetDir === null) setDropTargetDir('');
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) {
            setDropTargetDir(null);
          }
        }}
        onDrop={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          const target = dropTargetDir || '';
          setDropTargetDir(null);
          uploadFilesToDir(target, e.dataTransfer.files);
        }}
      >
        {(dropTargetDir !== null || uploadingDrop) && (
          <div className="fe-drop-banner">
            {uploadingDrop
              ? isEn
                ? '⬆ Uploading files…'
                : '⬆ 正在上传文件…'
              : isEn
                ? `⬇ Drop to upload into /${dropTargetDir || ''}`
                : `⬇ 松开上传到「${dropTargetDir || '根目录'}」`}
          </div>
        )}
        {query.trim() ? (
          searching ? (
            <div className="fe-loading">{isEn ? 'Searching…' : '搜索中…'}</div>
          ) : (searchResults?.results || []).length === 0 ? (
            <div className="fe-empty-dir">{isEn ? 'No matching files' : '未找到匹配文件'}</div>
          ) : (
            <>
              {searchResults.results.map((entry) => (
                <div
                  key={entry.relPath}
                  className={`fe-row is-search ${activeFilePath === entry.relPath ? 'is-active' : ''}`}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'copy';
                    e.dataTransfer.setData('application/x-devatlas-path', entry.relPath);
                    e.dataTransfer.setData('text/plain', entry.relPath);
                  }}
                  onClick={() => {
                    if (!entry.isDir) onOpenFile?.(entry.relPath);
                  }}
                  title={entry.relPath}
                >
                  <span className="fe-icon">{fileIconFor(entry)}</span>
                  <div className="fe-search-meta">
                    <span className="fe-name">{entry.name}</span>
                    <span className="fe-subpath">{entry.relPath}</span>
                  </div>
                </div>
              ))}
              {searchResults.truncated && (
                <div className="fe-truncated">
                  {isEn ? 'Results capped to prevent lag' : '搜索结果已达上限（防卡死保护）'}
                </div>
              )}
            </>
          )
        ) : (
          renderDirEntries('', 0)
        )}
      </div>

      <footer className="fe-foot">
        <button
          type="button"
          className="btn tiny full"
          onClick={handleOpenVsCode}
          title={
            sshSession
              ? `code --remote ssh-remote+${sshSession.host} ${sshSession.remoteRoot}`
              : projectRoot
          }
        >
          ⚡ {isEn ? 'Open in VS Code' : '在 VS Code 中打开'}
        </button>
      </footer>

      <div
        className="fe-resizer"
        role="separator"
        aria-orientation="vertical"
        onPointerDown={startResize}
      />

      {ctxMenu && (
        <div
          className="terminal-ctx-menu fe-ctx-menu"
          style={{ left: Math.min(ctxMenu.x, window.innerWidth - 236), top: Math.min(ctxMenu.y, window.innerHeight - 240) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="terminal-ctx-head">{ctxMenu.entry.relPath}</div>
          {!ctxMenu.entry.isDir && (
            <button
              type="button"
              className="terminal-ctx-item is-accent"
              onClick={() => {
                const target = ctxMenu.entry.relPath;
                setCtxMenu(null);
                onOpenFile?.(target);
              }}
            >
              👁 {isEn ? 'Preview / Edit' : '预览 / 编辑'}
            </button>
          )}
          {ctxMenu.entry.isDir && (
            <>
              <button
                type="button"
                className="terminal-ctx-item"
                onClick={() => {
                  const p = ctxMenu.entry.relPath;
                  setCtxMenu(null);
                  setExpanded((prev) => new Set(prev).add(p));
                  if (!treeCache[p]) loadDir(p);
                  setCreating({ parentPath: p, isDir: false });
                  setCreateName('');
                }}
              >
                +📄 {isEn ? 'New File Here' : '在此新建文件'}
              </button>
              <button
                type="button"
                className="terminal-ctx-item"
                onClick={() => {
                  const p = ctxMenu.entry.relPath;
                  setCtxMenu(null);
                  setExpanded((prev) => new Set(prev).add(p));
                  if (!treeCache[p]) loadDir(p);
                  setCreating({ parentPath: p, isDir: true });
                  setCreateName('');
                }}
              >
                +📁 {isEn ? 'New Folder Here' : '在此新建文件夹'}
              </button>
            </>
          )}
          <button
            type="button"
            className="terminal-ctx-item"
            onClick={() => {
              const p = ctxMenu.entry.relPath;
              setCtxMenu(null);
              handleCopyPath(p);
            }}
          >
            ⧉ {isEn ? 'Copy Relative Path' : '复制相对路径'}
          </button>
          {!ctxMenu.entry.isDir && (
            <a
              className="terminal-ctx-item"
              href={api.rawFileUrl(ctxMenu.entry.relPath, { download: true })}
              download={ctxMenu.entry.name}
              onClick={() => setCtxMenu(null)}
            >
              ⬇ {isEn ? 'Download File' : '下载到本地'}
            </a>
          )}
          {!ctxMenu.entry.isDir && sshSession && (
            <button
              type="button"
              className="terminal-ctx-item"
              onClick={async () => {
                const target = ctxMenu.entry.relPath;
                const name = ctxMenu.entry.name;
                setCtxMenu(null);
                try {
                  await api.openRemoteFileLocally(target);
                  onNotify?.(
                    isEn ? `Opened ${name} with local default app` : `已用本机默认应用打开：${name}`,
                    'ok'
                  );
                } catch (err) {
                  onNotify?.(err?.message || '本机打开失败', 'error');
                }
              }}
            >
              🖥️ {isEn ? 'Open with Local Default App' : '用本机默认应用打开'}
            </button>
          )}
          <div className="terminal-ctx-sep" />
          <button
            type="button"
            className="terminal-ctx-item"
            onClick={() => {
              const e = ctxMenu.entry;
              setCtxMenu(null);
              setRenamingPath(e.relPath);
              setRenameDraft(e.name);
            }}
          >
            ✎ {isEn ? 'Rename' : '重命名'}
          </button>
          <button
            type="button"
            className="terminal-ctx-item"
            style={{ color: '#f2a2af' }}
            onClick={() => {
              const e = ctxMenu.entry;
              setCtxMenu(null);
              handleDelete(e);
            }}
          >
            🗑 {isEn ? 'Delete' : '删除'}
          </button>
        </div>
      )}
    </aside>
  );
}
