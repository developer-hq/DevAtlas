import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { useI18n } from './i18n.js';

const DEFAULT_LIMITS = {
  maxFileSizeKB: 2048,
  maxPreviewHeadKB: 200,
  maxPdfSizeMB: 25,
  maxImageSizeMB: 15,
  maxOpenTabs: 8,
  maxMemoryMB: 32,
};

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveRelativeUrl(baseRelPath, href) {
  const raw = String(href || '').trim();
  if (!raw || /^(https?:|mailto:|data:|#|\/api\/)/i.test(raw)) return raw;
  const dir = baseRelPath.includes('/') ? baseRelPath.slice(0, baseRelPath.lastIndexOf('/')) : '';
  const parts = (dir ? `${dir}/${raw}` : raw).split('/');
  const resolved = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return api.serveFileUrl(resolved.join('/'));
}

/**
 * Clean, zero-dependency Markdown -> HTML renderer (GFM headings, fenced code,
 * tables, checklists, blockquotes, lists, inline code/bold/italic/links/images).
 */
function renderMarkdownHtml(md, baseRelPath = '') {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inCode = false;
  let codeLang = '';
  let codeLines = [];
  let listType = ''; // 'ul' | 'ol'

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = '';
    }
  };

  const inline = (text) => {
    let s = escapeHtml(text);
    // Images ![alt](src)
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, alt, src) => {
      const url = resolveRelativeUrl(baseRelPath, src);
      return `<img src="${escapeHtml(url)}" alt="${alt}" loading="lazy" />`;
    });
    // Links [text](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
      const safe = /^javascript:/i.test(href) ? '#' : href;
      return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });
    // Inline code
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    // Bold / italic / strike
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    return s;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = line.match(/^```([\w+-]*)\s*$/);
    if (fence) {
      closeList();
      if (!inCode) {
        inCode = true;
        codeLang = fence[1] || '';
        codeLines = [];
      } else {
        out.push(
          `<pre class="md-code"><code class="lang-${escapeHtml(codeLang)}">${escapeHtml(
            codeLines.join('\n')
          )}</code></pre>`
        );
        inCode = false;
        codeLang = '';
        codeLines = [];
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    // GFM Table detection (header | sep | rows)
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      closeList();
      const splitCells = (row) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => inline(c.trim()));
      const headers = splitCells(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        bodyRows.push(splitCells(lines[i]));
        i += 1;
      }
      i -= 1;
      out.push(
        `<div class="md-table-wrap"><table><thead><tr>${headers
          .map((h) => `<th>${h}</th>`)
          .join('')}</tr></thead><tbody>${bodyRows
          .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
          .join('')}</tbody></table></div>`
      );
      continue;
    }

    if (/^\s*$/.test(line)) {
      closeList();
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      closeList();
      out.push('<hr />');
      continue;
    }
    const hMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (hMatch) {
      closeList();
      const lvl = hMatch[1].length;
      out.push(`<h${lvl}>${inline(hMatch[2])}</h${lvl}>`);
      continue;
    }
    const bqMatch = line.match(/^>\s?(.*)$/);
    if (bqMatch) {
      closeList();
      out.push(`<blockquote>${inline(bqMatch[1])}</blockquote>`);
      continue;
    }
    const taskMatch = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
    if (taskMatch) {
      if (listType !== 'ul') {
        closeList();
        listType = 'ul';
        out.push('<ul class="md-checklist">');
      }
      const checked = taskMatch[1].toLowerCase() === 'x';
      out.push(
        `<li class="md-task"><input type="checkbox" disabled ${checked ? 'checked' : ''} /> <span>${inline(
          taskMatch[2]
        )}</span></li>`
      );
      continue;
    }
    const ulMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList();
        listType = 'ul';
        out.push('<ul>');
      }
      out.push(`<li>${inline(ulMatch[1])}</li>`);
      continue;
    }
    const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listType !== 'ol') {
        closeList();
        listType = 'ol';
        out.push('<ol>');
      }
      out.push(`<li>${inline(olMatch[1])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  if (inCode) {
    out.push(`<pre class="md-code"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  }
  return out.join('\n');
}

function estimateTabBytes(tab) {
  if (!tab) return 0;
  // UTF-16 JS string memory (~2 bytes per char) + draft copy
  let bytes = 0;
  if (typeof tab.content === 'string') bytes += tab.content.length * 2;
  if (typeof tab.draft === 'string' && tab.draft !== tab.content) bytes += tab.draft.length * 2;
  return bytes;
}

/**
 * Multi-tab File Viewer & Editor Overlay Drawer (VS Code-style) with strict
 * size, open-tab-count, and memory-budget guardrails to prevent freezing.
 *
 * Supports:
 *  - Code / Text (line numbers, find Ctrl+F, edit & save Ctrl+S, head-only partial preview for huge files)
 *  - Markdown (.md): Source / Split / Rendered GFM Preview
 *  - HTML (.html/.htm): Source / Split / Live Sandboxed iframe Preview (with relative asset serving!)
 *  - PDF (.pdf): Native Chromium streaming PDF renderer (zero JS heap overhead)
 *  - Images: Zoomable preview
 */
export default function FilePreviewDrawer({
  tabs,
  activePath,
  limits: limitsProp,
  onSelectTab,
  onCloseTab,
  onCloseAll,
  onUpdateTab,
  onEvictMemory,
  onSaveLimits,
  onNotify,
}) {
  const { isEn } = useI18n();
  const [viewMode, setViewMode] = useState('split'); // 'source' | 'split' | 'preview' (for md / html)
  const [saving, setSaving] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [limitsDraft, setLimitsDraft] = useState(DEFAULT_LIMITS);
  const [iframeBust, setIframeBust] = useState(1);
  const [maximized, setMaximized] = useState(false);
  const [ctxMenu, setCtxMenu] = useState(null);
  const editorRef = useRef(null);
  const mdPreviewRef = useRef(null);

  const copyPreviewText = useCallback(
    async (text, okMsg) => {
      const value = String(text ?? '');
      if (!value) return;
      let copied = false;
      if (typeof window !== 'undefined' && window.devatlasDesktop?.writeClipboard) {
        try {
          const res = await window.devatlasDesktop.writeClipboard(value);
          copied = Boolean(res?.ok);
        } catch {}
      }
      if (!copied && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(value);
          copied = true;
        } catch {}
      }
      if (!copied) {
        try {
          const ta = document.createElement('textarea');
          ta.value = value;
          ta.style.position = 'fixed';
          ta.style.left = '-9999px';
          document.body.appendChild(ta);
          ta.select();
          copied = document.execCommand('copy');
          document.body.removeChild(ta);
        } catch {}
      }
      if (copied) {
        onNotify?.(okMsg || (isEn ? 'Copied to clipboard' : '已复制到剪贴板'), 'ok');
      } else {
        onNotify?.(isEn ? 'Copy failed' : '复制失败', 'error');
      }
    },
    [isEn, onNotify]
  );

  useEffect(() => {
    if (!ctxMenu) return undefined;
    const close = () => setCtxMenu(null);
    const onKey = (e) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
    };
  }, [ctxMenu]);

  const openPreviewContextMenu = useCallback((event, source) => {
    event.preventDefault();
    event.stopPropagation();
    let selection = '';
    if (source === 'editor' && editorRef.current) {
      const el = editorRef.current;
      if (el.selectionEnd > el.selectionStart) {
        selection = el.value.slice(el.selectionStart, el.selectionEnd);
      }
    } else {
      selection = window.getSelection?.()?.toString?.() || '';
    }
    const x = Math.min(window.innerWidth - 200, Math.max(8, event.clientX));
    const y = Math.min(window.innerHeight - 190, Math.max(8, event.clientY));
    setCtxMenu({ x, y, source, selection });
  }, []);

  const limits = useMemo(
    () => ({ ...DEFAULT_LIMITS, ...(limitsProp || {}) }),
    [limitsProp]
  );

  useEffect(() => {
    setLimitsDraft(limits);
  }, [limits]);

  const activeTab = useMemo(
    () => (Array.isArray(tabs) ? tabs.find((t) => t.relPath === activePath) : null) || null,
    [tabs, activePath]
  );

  // Switch sensible default mode per file kind
  useEffect(() => {
    if (!activeTab) return;
    if (activeTab.previewKind === 'markdown' || activeTab.previewKind === 'html') {
      setViewMode((prev) => (prev === 'source' || prev === 'split' || prev === 'preview' ? prev : 'split'));
    }
  }, [activeTab?.relPath, activeTab?.previewKind]);

  // Estimate live memory across all open tabs
  const memoryStats = useMemo(() => {
    const list = Array.isArray(tabs) ? tabs : [];
    const usedBytes = list.reduce((sum, item) => sum + estimateTabBytes(item), 0);
    const capBytes = (Number(limits.maxMemoryMB) || 32) * 1024 * 1024;
    return {
      usedBytes,
      capBytes,
      percent: Math.min(100, Math.round((usedBytes / Math.max(1, capBytes)) * 100)),
    };
  }, [tabs, limits.maxMemoryMB]);

  const handleSave = useCallback(async () => {
    if (!activeTab || saving) return;
    if (activeTab.previewKind === 'pdf' || activeTab.previewKind === 'image' || activeTab.binary || activeTab.truncated) {
      return;
    }
    setSaving(true);
    try {
      const contentToSave = activeTab.draft ?? activeTab.content ?? '';
      const res = await api.writeFileText(activeTab.relPath, contentToSave);
      onUpdateTab?.(activeTab.relPath, {
        content: contentToSave,
        draft: contentToSave,
        dirty: false,
        size: res?.size ?? activeTab.size,
        mtimeMs: res?.mtimeMs ?? Date.now(),
      });
      setIframeBust((n) => n + 1);
      onNotify?.(isEn ? `Saved ${activeTab.name}` : `已保存 ${activeTab.name}`, 'ok');
    } catch (err) {
      onNotify?.(err.message || '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  }, [activeTab, isEn, onNotify, onUpdateTab, saving]);

  // Ctrl+S save & Ctrl+F find inside drawer
  useEffect(() => {
    if (!activeTab) return;
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (activeTab.dirty) {
          e.preventDefault();
          handleSave();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        if (['code', 'markdown', 'html'].includes(activeTab.previewKind)) {
          e.preventDefault();
          setFindOpen((v) => !v);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTab, handleSave]);

  const handleLoadHeadOnly = async (tab) => {
    onUpdateTab?.(tab.relPath, { loading: true, error: '' });
    try {
      const res = await api.readFileText(tab.relPath, { headOnly: true });
      onUpdateTab?.(tab.relPath, {
        ...res,
        draft: res.content || '',
        dirty: false,
        loading: false,
      });
    } catch (err) {
      onUpdateTab?.(tab.relPath, { loading: false, error: err.message });
    }
  };

  const handleReloadTab = async (tab) => {
    if (!tab) return;
    if (tab.previewKind === 'pdf' || tab.previewKind === 'image') {
      setIframeBust((n) => n + 1);
      return;
    }
    onUpdateTab?.(tab.relPath, { loading: true, error: '' });
    try {
      const res = await api.readFileText(tab.relPath);
      onUpdateTab?.(tab.relPath, {
        ...res,
        draft: res.content || '',
        dirty: false,
        loading: false,
        evicted: false,
      });
      setIframeBust((n) => n + 1);
    } catch (err) {
      onUpdateTab?.(tab.relPath, { loading: false, error: err.message });
    }
  };

  const markdownHtml = useMemo(() => {
    if (!activeTab || activeTab.previewKind !== 'markdown') return '';
    return renderMarkdownHtml(activeTab.draft ?? activeTab.content ?? '', activeTab.relPath);
  }, [activeTab]);

  const matchCount = useMemo(() => {
    if (!findOpen || !findQuery || !activeTab) return 0;
    const text = String(activeTab.draft ?? activeTab.content ?? '').toLowerCase();
    const q = findQuery.toLowerCase();
    let count = 0;
    let idx = 0;
    while ((idx = text.indexOf(q, idx)) >= 0) {
      count += 1;
      idx += q.length;
      if (count > 999) break;
    }
    return count;
  }, [activeTab, findOpen, findQuery]);

  if (!tabs || tabs.length === 0 || !activeTab) return null;

  const isTextEditable =
    !activeTab.tooLarge &&
    !activeTab.binary &&
    !activeTab.truncated &&
    ['code', 'markdown', 'html'].includes(activeTab.previewKind);

  const lineCount = String(activeTab.draft ?? activeTab.content ?? '').split('\n').length;

  const pdfCapBytes = (limits.maxPdfSizeMB || 25) * 1024 * 1024;
  const imgCapBytes = (limits.maxImageSizeMB || 15) * 1024 * 1024;
  const pdfTooLarge = activeTab.previewKind === 'pdf' && Number(activeTab.size) > pdfCapBytes;
  const imgTooLarge = activeTab.previewKind === 'image' && Number(activeTab.size) > imgCapBytes;

  return (
    <section
      className={`file-preview-drawer ${maximized ? 'is-maximized' : ''}`}
      data-testid="file-preview-drawer"
    >
      {/* Multi-tab strip */}
      <div className="fp-tabs">
        <div className="fp-tab-list" role="tablist">
          {tabs.map((tab) => {
            const active = tab.relPath === activeTab.relPath;
            return (
              <div
                key={tab.relPath}
                role="tab"
                aria-selected={active}
                className={`fp-tab ${active ? 'is-active' : ''} ${tab.evicted ? 'is-evicted' : ''}`}
                title={`${tab.relPath}${tab.evicted ? (isEn ? ' (cached text released to save memory)' : '（缓存已释放以省内存，点击重新载入）') : ''}`}
                onClick={() => onSelectTab?.(tab.relPath)}
              >
                <span className="fp-tab-name">{tab.name}</span>
                {tab.dirty && <i className="fp-tab-dirty" title={isEn ? 'Unsaved' : '未保存'} />}
                <button
                  type="button"
                  className="fp-tab-close"
                  aria-label="Close"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab?.(tab.relPath);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
        <div className="fp-window-btns">
          <button
            type="button"
            className="icon-btn small"
            title={maximized ? (isEn ? 'Restore' : '还原大小') : (isEn ? 'Maximize' : '全屏预览')}
            onClick={() => setMaximized((v) => !v)}
          >
            {maximized ? '⤡' : '⤢'}
          </button>
          <button
            type="button"
            className="icon-btn small"
            title={isEn ? 'Close previewer' : '关闭所有预览标签'}
            onClick={onCloseAll}
          >
            ✕
          </button>
        </div>
      </div>

      {/* Toolbar */}
      <div className="fp-toolbar">
        <span className="fp-path" title={activeTab.relPath}>
          {activeTab.relPath}
        </span>
        <span className="fp-meta-pill">{formatBytes(activeTab.size)}</span>
        <span className="fp-meta-pill is-kind">{activeTab.language || activeTab.previewKind}</span>

        {(activeTab.previewKind === 'markdown' || activeTab.previewKind === 'html') && (
          <div className="fp-mode-seg" data-testid="fp-mode-seg">
            <button
              type="button"
              className={viewMode === 'source' ? 'is-active' : ''}
              onClick={() => setViewMode('source')}
            >
              {isEn ? 'Source' : '源码'}
            </button>
            <button
              type="button"
              className={viewMode === 'split' ? 'is-active' : ''}
              onClick={() => setViewMode('split')}
            >
              {isEn ? 'Split' : '分屏'}
            </button>
            <button
              type="button"
              className={viewMode === 'preview' ? 'is-active' : ''}
              onClick={() => setViewMode('preview')}
            >
              {isEn ? 'Preview' : '预览'}
            </button>
          </div>
        )}

        <div className="fp-toolbar-actions">
          {['code', 'markdown', 'html'].includes(activeTab.previewKind) && (
            <>
              <button
                type="button"
                className={`btn tiny ${findOpen ? 'primary' : ''}`}
                title="Ctrl+F"
                onClick={() => setFindOpen((v) => !v)}
              >
                🔍
              </button>
              <button
                type="button"
                className={`btn tiny ${wordWrap ? 'primary' : ''}`}
                title={isEn ? 'Toggle word wrap' : '切换自动换行'}
                onClick={() => setWordWrap((v) => !v)}
              >
                ↩
              </button>
            </>
          )}
          {isTextEditable && (
            <button
              type="button"
              className={`btn tiny ${activeTab.dirty ? 'primary' : ''}`}
              disabled={!activeTab.dirty || saving}
              onClick={handleSave}
              title="Ctrl+S"
            >
              {saving ? '…' : isEn ? 'Save' : '保存'}
            </button>
          )}
          <button
            type="button"
            className="btn tiny"
            title={isEn ? 'Reload' : '重新加载'}
            onClick={() => handleReloadTab(activeTab)}
          >
            ↻
          </button>
          <a
            className="btn tiny"
            href={api.rawFileUrl(activeTab.relPath, { download: true })}
            download={activeTab.name}
            title={isEn ? 'Download' : '下载到本地'}
          >
            ⬇
          </a>
        </div>
      </div>

      {findOpen && (
        <div className="fp-find-bar">
          <input
            autoFocus
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            placeholder={isEn ? 'Find in file…' : '在当前文件中查找…'}
          />
          <span>
            {findQuery ? `${matchCount}${matchCount > 999 ? '+' : ''} 处匹配` : ''}
          </span>
          <button type="button" className="icon-btn small" onClick={() => setFindOpen(false)}>
            ✕
          </button>
        </div>
      )}

      {/* Main Preview / Editor Surface */}
      <div className="fp-body">
        {activeTab.loading ? (
          <div className="fp-center-card">
            <div className="spinner" />
            <p>{isEn ? 'Loading file…' : '正在加载文件…'}</p>
          </div>
        ) : activeTab.error ? (
          <div className="fp-center-card is-error">
            <strong>{isEn ? 'Could not preview file' : '无法预览该文件'}</strong>
            <p>{activeTab.error}</p>
            <a
              className="btn tiny primary"
              href={api.rawFileUrl(activeTab.relPath, { download: true })}
              download={activeTab.name}
            >
              ⬇ {isEn ? 'Download instead' : '下载到本地查看'}
            </a>
          </div>
        ) : activeTab.tooLarge || pdfTooLarge || imgTooLarge ? (
          <div className="fp-center-card is-guard" data-testid="fp-size-guard">
            <strong>⚠️ {isEn ? 'File exceeds preview size limit' : '文件体积超过安全预览上限（防卡死保护）'}</strong>
            <p>
              {isEn
                ? `Current size ${formatBytes(activeTab.size)} exceeds configured limit.`
                : `当前文件体积 ${formatBytes(activeTab.size)}，超过了设定的预览上限，已拦截全量加载以防界面卡死。`}
            </p>
            <div className="fp-guard-actions">
              {['code', 'markdown', 'html'].includes(activeTab.previewKind) && (
                <button
                  type="button"
                  className="btn tiny primary"
                  data-testid="fp-load-head-btn"
                  onClick={() => handleLoadHeadOnly(activeTab)}
                >
                  {isEn
                    ? `Preview first ${limits.maxPreviewHeadKB || 200} KB`
                    : `仅安全预览前 ${limits.maxPreviewHeadKB || 200} KB`}
                </button>
              )}
              <a
                className="btn tiny"
                href={api.rawFileUrl(activeTab.relPath, { download: true })}
                download={activeTab.name}
              >
                ⬇ {isEn ? 'Download File' : '下载到本地'}
              </a>
              <button
                type="button"
                className="btn tiny"
                onClick={() => setLimitsOpen(true)}
              >
                ⚙ {isEn ? 'Adjust Limits' : '调整上限'}
              </button>
            </div>
          </div>
        ) : activeTab.binary ? (
          <div className="fp-center-card">
            <strong>{isEn ? 'Binary file' : '二进制文件（不支持文本预览）'}</strong>
            <p>{formatBytes(activeTab.size)}</p>
            <a
              className="btn tiny primary"
              href={api.rawFileUrl(activeTab.relPath, { download: true })}
              download={activeTab.name}
            >
              ⬇ {isEn ? 'Download File' : '下载到本地'}
            </a>
          </div>
        ) : activeTab.previewKind === 'pdf' ? (
          <div className="fp-pdf-wrap" data-testid="fp-pdf-viewer">
            <iframe
              key={`${activeTab.relPath}:${iframeBust}`}
              title={activeTab.name}
              className="fp-pdf-frame"
              src={`${api.rawFileUrl(activeTab.relPath, { cacheBust: iframeBust })}#view=FitH`}
            />
          </div>
        ) : activeTab.previewKind === 'image' ? (
          <div className="fp-image-wrap" data-testid="fp-image-viewer">
            <img
              src={api.rawFileUrl(activeTab.relPath, { cacheBust: iframeBust })}
              alt={activeTab.name}
            />
          </div>
        ) : (
          <div
            className={`fp-split-stage mode-${
              activeTab.previewKind === 'code' ? 'source' : viewMode
            }`}
          >
            {(activeTab.previewKind === 'code' || viewMode !== 'preview') && (
              <div className="fp-editor-pane">
                {activeTab.truncated && (
                  <div className="fp-truncated-banner">
                    ⚠️{' '}
                    {isEn
                      ? `Showing first ${limits.maxPreviewHeadKB || 200} KB (read-only)`
                      : `当前仅展示前 ${limits.maxPreviewHeadKB || 200} KB 节选（只读防卡死模式）`}
                  </div>
                )}
                <div className="fp-editor-grid">
                  <pre className="fp-gutter" aria-hidden="true">
                    {Array.from({ length: Math.min(lineCount, 15000) }, (_, idx) => idx + 1).join('\n')}
                  </pre>
                  <textarea
                    ref={editorRef}
                    className={`fp-textarea ${wordWrap ? 'is-wrap' : ''}`}
                    spellCheck={false}
                    readOnly={!isTextEditable}
                    value={activeTab.draft ?? activeTab.content ?? ''}
                    onContextMenu={(e) => openPreviewContextMenu(e, 'editor')}
                    onChange={(e) => {
                      const val = e.target.value;
                      onUpdateTab?.(activeTab.relPath, {
                        draft: val,
                        dirty: val !== (activeTab.content ?? ''),
                      });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Tab' && isTextEditable) {
                        e.preventDefault();
                        const el = e.currentTarget;
                        const start = el.selectionStart;
                        const end = el.selectionEnd;
                        const val = el.value;
                        const next = `${val.slice(0, start)}  ${val.slice(end)}`;
                        onUpdateTab?.(activeTab.relPath, {
                          draft: next,
                          dirty: next !== (activeTab.content ?? ''),
                        });
                        window.requestAnimationFrame(() => {
                          el.selectionStart = el.selectionEnd = start + 2;
                        });
                      }
                    }}
                  />
                </div>
              </div>
            )}

            {activeTab.previewKind === 'markdown' && viewMode !== 'source' && (
              <article
                ref={mdPreviewRef}
                className="fp-md-preview"
                data-testid="fp-md-preview"
                onContextMenu={(e) => openPreviewContextMenu(e, 'markdown')}
                dangerouslySetInnerHTML={{ __html: markdownHtml }}
              />
            )}

            {activeTab.previewKind === 'html' && viewMode !== 'source' && (
              <div className="fp-html-preview" data-testid="fp-html-preview">
                <iframe
                  key={`${activeTab.relPath}:${iframeBust}:${activeTab.dirty ? 'draft' : 'saved'}`}
                  title={activeTab.name}
                  className="fp-html-frame"
                  sandbox="allow-scripts allow-forms allow-modals allow-popups"
                  src={activeTab.dirty ? undefined : api.serveFileUrl(activeTab.relPath, iframeBust)}
                  srcDoc={activeTab.dirty ? activeTab.draft : undefined}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Guardrails & Memory Budget Footer */}
      <footer className="fp-foot" data-testid="fp-memory-footer">
        <div className="fp-foot-meters">
          <span className={`fp-meter ${memoryStats.percent >= 80 ? 'is-warn' : ''}`}>
            {isEn ? 'Memory' : '预览内存'}: {formatBytes(memoryStats.usedBytes)} / {limits.maxMemoryMB} MB
          </span>
          <span className="fp-meter">
            {isEn ? 'Tabs' : '标签页'}: {tabs.length} / {limits.maxOpenTabs}
          </span>
          <span className="fp-meter">
            {isEn ? 'Max Text / PDF' : '单文件上限'}: {(limits.maxFileSizeKB / 1024).toFixed(1)} MB · PDF {limits.maxPdfSizeMB} MB
          </span>
        </div>
        <div className="fp-foot-actions">
          {memoryStats.usedBytes > 0 && (
            <button
              type="button"
              className="btn tiny"
              title={isEn ? 'Release inactive tab text buffers' : '释放非当前标签的内存缓存'}
              onClick={onEvictMemory}
            >
              🧹 {isEn ? 'Free Cache' : '释放缓存'}
            </button>
          )}
          <button
            type="button"
            className={`btn tiny ${limitsOpen ? 'primary' : ''}`}
            data-testid="fp-limits-btn"
            onClick={() => setLimitsOpen((v) => !v)}
          >
            ⚙ {isEn ? 'Limits' : '上限设置'}
          </button>
        </div>

        {limitsOpen && (
          <div className="fp-limits-popover" data-testid="fp-limits-popover">
            <h4>{isEn ? 'Preview & Memory Guardrails' : '文件预览与内存上限设置'}</h4>
            <div className="fp-limits-grid">
              <label>
                <span>{isEn ? 'Max Text/Code/MD/HTML (KB)' : '文本/代码/MD/HTML 上限 (KB)'}</span>
                <input
                  type="number"
                  min={64}
                  max={10240}
                  value={limitsDraft.maxFileSizeKB}
                  onChange={(e) =>
                    setLimitsDraft((p) => ({ ...p, maxFileSizeKB: Number(e.target.value) || 2048 }))
                  }
                />
              </label>
              <label>
                <span>{isEn ? 'Max PDF Size (MB)' : 'PDF 预览上限 (MB)'}</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={limitsDraft.maxPdfSizeMB}
                  onChange={(e) =>
                    setLimitsDraft((p) => ({ ...p, maxPdfSizeMB: Number(e.target.value) || 25 }))
                  }
                />
              </label>
              <label>
                <span>{isEn ? 'Max Image Size (MB)' : '图片预览上限 (MB)'}</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={limitsDraft.maxImageSizeMB}
                  onChange={(e) =>
                    setLimitsDraft((p) => ({ ...p, maxImageSizeMB: Number(e.target.value) || 15 }))
                  }
                />
              </label>
              <label>
                <span>{isEn ? 'Max Open Tabs (LRU)' : '最大同时打开标签数 (LRU)'}</span>
                <input
                  type="number"
                  min={2}
                  max={20}
                  value={limitsDraft.maxOpenTabs}
                  onChange={(e) =>
                    setLimitsDraft((p) => ({ ...p, maxOpenTabs: Number(e.target.value) || 8 }))
                  }
                />
              </label>
              <label>
                <span>{isEn ? 'Preview Memory Cap (MB)' : '预览缓存总内存上限 (MB)'}</span>
                <input
                  type="number"
                  min={4}
                  max={128}
                  value={limitsDraft.maxMemoryMB}
                  onChange={(e) =>
                    setLimitsDraft((p) => ({ ...p, maxMemoryMB: Number(e.target.value) || 32 }))
                  }
                />
              </label>
            </div>
            <div className="fp-limits-foot">
              <button type="button" className="btn tiny" onClick={() => setLimitsOpen(false)}>
                {isEn ? 'Cancel' : '取消'}
              </button>
              <button
                type="button"
                className="btn tiny primary"
                onClick={async () => {
                  await onSaveLimits?.(limitsDraft);
                  setLimitsOpen(false);
                }}
              >
                {isEn ? 'Save Limits' : '保存上限'}
              </button>
            </div>
          </div>
        )}
      </footer>

      {ctxMenu && (
        <div
          className="terminal-ctx-menu"
          style={{ position: 'fixed', left: ctxMenu.x, top: ctxMenu.y, zIndex: 1200 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {ctxMenu.selection && (
            <button
              type="button"
              className="terminal-ctx-item"
              onClick={() => {
                const text = ctxMenu.selection;
                setCtxMenu(null);
                copyPreviewText(text, isEn ? 'Copied selection' : '已复制选中内容');
              }}
            >
              <span>⎘ {isEn ? 'Copy Selection' : '复制选中内容'}</span>
            </button>
          )}
          {typeof (activeTab.draft ?? activeTab.content) === 'string' &&
            (activeTab.draft ?? activeTab.content).length > 0 && (
              <button
                type="button"
                className="terminal-ctx-item"
                onClick={() => {
                  const full = activeTab.draft ?? activeTab.content ?? '';
                  setCtxMenu(null);
                  copyPreviewText(full, isEn ? 'Copied full file content' : '已复制文件全文');
                }}
              >
                <span>📄 {isEn ? 'Copy All Content' : '复制文件全文'}</span>
              </button>
            )}
          <button
            type="button"
            className="terminal-ctx-item"
            onClick={() => {
              const p = activeTab.relPath || activeTab.name || '';
              setCtxMenu(null);
              copyPreviewText(p, isEn ? 'Copied file path' : '已复制文件路径');
            }}
          >
            <span>📁 {isEn ? 'Copy File Path' : '复制文件路径'}</span>
          </button>
          <div className="terminal-ctx-sep" />
          <button
            type="button"
            className="terminal-ctx-item"
            onClick={() => {
              const source = ctxMenu.source;
              setCtxMenu(null);
              if (source === 'editor' && editorRef.current) {
                editorRef.current.focus();
                editorRef.current.select();
              } else if (source === 'markdown' && mdPreviewRef.current) {
                const range = document.createRange();
                range.selectNodeContents(mdPreviewRef.current);
                const sel = window.getSelection();
                sel?.removeAllRanges();
                sel?.addRange(range);
              }
            }}
          >
            <span>☑ {isEn ? 'Select All' : '全选'}</span>
          </button>
        </div>
      )}
    </section>
  );
}
