import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { useI18n } from './i18n.js';

const CACHE_TTL_MS = 15000;
const REMOTE_CACHE_TTL_MS = 30000;
const MAX_CACHE_ENTRIES = 48;

function detectWinPath(str) {
  return /^[A-Za-z]:/.test(str) || str.includes('\\');
}

function splitLocalPath(raw) {
  const val = String(raw || '');
  const trimmed = val.trim();
  const isWin = detectWinPath(trimmed);
  const sep = isWin ? '\\' : '/';
  if (!trimmed) return { parentDir: '', prefix: '', sep };
  if (trimmed === '~' || trimmed === '~/' || trimmed === '~\\') {
    return { parentDir: '~', prefix: '', sep };
  }
  if (/^[A-Za-z]:$/.test(trimmed)) {
    return { parentDir: `${trimmed}\\`, prefix: '', sep: '\\' };
  }
  if (trimmed.endsWith('/') || trimmed.endsWith('\\')) {
    return { parentDir: trimmed, prefix: '', sep };
  }
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (lastSlash < 0) {
    return { parentDir: '', prefix: trimmed, sep };
  }
  if (lastSlash === 0) {
    return { parentDir: '/', prefix: trimmed.slice(1), sep: '/' };
  }
  if (isWin && lastSlash === 2 && /^[A-Za-z]:[\\/]$/.test(trimmed.slice(0, 3))) {
    return { parentDir: trimmed.slice(0, 3), prefix: trimmed.slice(3), sep: '\\' };
  }
  return {
    parentDir: trimmed.slice(0, lastSlash),
    prefix: trimmed.slice(lastSlash + 1),
    sep,
  };
}

function splitRemotePath(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed === '~' || trimmed === '~/') {
    return { parentDir: '~', prefix: '', sep: '/' };
  }
  if (trimmed.endsWith('/')) {
    return { parentDir: trimmed, prefix: '', sep: '/' };
  }
  const lastSlash = trimmed.lastIndexOf('/');
  if (lastSlash < 0) {
    return { parentDir: '~', prefix: trimmed, sep: '/' };
  }
  if (lastSlash === 0) {
    return { parentDir: '/', prefix: trimmed.slice(1), sep: '/' };
  }
  return {
    parentDir: trimmed.slice(0, lastSlash),
    prefix: trimmed.slice(lastSlash + 1),
    sep: '/',
  };
}

function splitWorkspacePath(raw) {
  const norm = String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
  if (!norm) return { parentDir: '', prefix: '', sep: '/' };
  if (norm.endsWith('/')) {
    return { parentDir: norm.replace(/\/+$/, ''), prefix: '', sep: '/' };
  }
  const lastSlash = norm.lastIndexOf('/');
  if (lastSlash < 0) {
    return { parentDir: '', prefix: norm, sep: '/' };
  }
  return {
    parentDir: norm.slice(0, lastSlash),
    prefix: norm.slice(lastSlash + 1),
    sep: '/',
  };
}

function appendTrailingSep(p, sep) {
  if (!p) return '';
  if (p.endsWith('/') || p.endsWith('\\')) return p;
  return `${p}${sep}`;
}

function filterAndRankEntries(entries, prefix) {
  const list = Array.isArray(entries) ? entries : [];
  const q = String(prefix || '').trim().toLowerCase();
  if (!q) return list.slice(0, 40);
  const starts = [];
  const contains = [];
  for (const item of list) {
    const name = String(item.name || '').toLowerCase();
    if (name.startsWith(q)) starts.push(item);
    else if (name.includes(q)) contains.push(item);
  }
  return [...starts, ...contains].slice(0, 40);
}

/**
 * Universal working-directory input with real-time folder autocomplete.
 * Supports 3 modes:
 *  - "local"     : Local OS absolute directories via /api/fs/list
 *  - "remote"    : SSH remote POSIX directories via /api/ssh/ls
 *  - "workspace" : Project-relative subdirectories via /api/files/tree (works for both Local & SSH)
 */
export default function PathAutocompleteInput({
  value = '',
  onChange,
  onSubmit,
  onBlur,
  placeholder = '',
  className = '',
  mode = 'local',
  sshHost = null,
  disabled = false,
  submitOnSelect = false,
  testId = '',
  ariaLabel = '',
}) {
  const { isEn } = useI18n();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const [resolvedParent, setResolvedParent] = useState('');

  const wrapRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const cacheRef = useRef(new Map());
  const reqIdRef = useRef(0);
  const debounceRef = useRef(null);
  const focusedRef = useRef(false);

  const parsed = useMemo(() => {
    if (mode === 'remote') return splitRemotePath(value);
    if (mode === 'workspace') return splitWorkspacePath(value);
    return splitLocalPath(value);
  }, [mode, value]);

  const sshHostKey = sshHost
    ? `${sshHost.alias || sshHost.host || sshHost.hostName || ''}@${sshHost.user || ''}:${sshHost.port || 22}`
    : '';

  const putCache = useCallback((key, data) => {
    const map = cacheRef.current;
    if (map.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
    map.set(key, { at: Date.now(), data });
  }, []);

  const fetchParentEntries = useCallback(
    async (parentDir) => {
      const ttl = mode === 'remote' ? REMOTE_CACHE_TTL_MS : CACHE_TTL_MS;
      const cacheKey = `${mode}|${sshHostKey}|${parentDir}`;
      const cached = cacheRef.current.get(cacheKey);
      if (cached && Date.now() - cached.at < ttl) {
        return cached.data;
      }

      if (mode === 'remote') {
        if (!sshHost) return { current: parentDir, entries: [] };
        const res = await api.listRemoteDir({
          alias: sshHost.alias,
          host: sshHost.alias || sshHost.host || sshHost.hostName,
          hostName: sshHost.hostName,
          user: sshHost.user,
          port: sshHost.port,
          identityFile: sshHost.identityFile,
          proxyJump: sshHost.proxyJump,
          password: sshHost.password || '',
          path: parentDir || '~',
        });
        const entries = (Array.isArray(res?.entries) ? res.entries : [])
          .filter((e) => e.isDir !== false)
          .map((e) => ({
            name: e.name,
            path: e.path,
            isGitRepo: Boolean(e.isGitRepo),
            hasDotDevatlas: Boolean(e.hasDotDevatlas),
          }));
        const data = { current: res?.current || parentDir, entries };
        putCache(cacheKey, data);
        return data;
      }

      if (mode === 'workspace') {
        const res = await api.listFileTree(parentDir || '', {
          hidden: false,
          ignored: false,
        });
        const entries = (Array.isArray(res?.entries) ? res.entries : [])
          .filter((e) => e.isDir)
          .map((e) => ({
            name: e.name,
            path: e.relPath,
            isGitRepo: false,
            hasDotDevatlas: false,
          }));
        const data = { current: parentDir || '', entries };
        putCache(cacheKey, data);
        return data;
      }

      // mode === 'local'
      const res = await api.listFs(parentDir || '');
      const entries = (Array.isArray(res?.entries) ? res.entries : [])
        .filter((e) => e.isDir !== false)
        .map((e) => ({
          name: e.name,
          path: e.path,
          isGitRepo: Boolean(e.isGitRepo),
          hasDotDevatlas: Boolean(e.hasDotDevatlas),
        }));
      const data = { current: res?.current || parentDir, entries };
      putCache(cacheKey, data);
      return data;
    },
    [mode, putCache, sshHost, sshHostKey]
  );

  // Trigger fetch whenever input is focused & open and parentDir/prefix changes
  useEffect(() => {
    window.clearTimeout(debounceRef.current);
    if (!open || disabled) return undefined;
    if (mode === 'remote' && !sshHost) return undefined;

    const { parentDir, prefix } = parsed;
    const cacheKey = `${mode}|${sshHostKey}|${parentDir}`;
    const cached = cacheRef.current.get(cacheKey);
    const ttl = mode === 'remote' ? REMOTE_CACHE_TTL_MS : CACHE_TTL_MS;

    if (cached && Date.now() - cached.at < ttl) {
      const matched = filterAndRankEntries(cached.data.entries, prefix);
      setResolvedParent(cached.data.current || parentDir);
      setItems(matched);
      setHighlightIdx((prev) => (matched.length === 0 ? -1 : Math.min(Math.max(prev, 0), matched.length - 1)));
      setLoading(false);
      return undefined;
    }

    const delay = mode === 'remote' ? 220 : 80;
    setLoading(true);
    const myReq = ++reqIdRef.current;
    debounceRef.current = window.setTimeout(async () => {
      try {
        const data = await fetchParentEntries(parentDir);
        if (reqIdRef.current !== myReq || !focusedRef.current) return;
        const matched = filterAndRankEntries(data.entries, prefix);
        setResolvedParent(data.current || parentDir);
        setItems(matched);
        setHighlightIdx(matched.length > 0 ? 0 : -1);
      } catch {
        if (reqIdRef.current !== myReq) return;
        setItems([]);
        setHighlightIdx(-1);
      } finally {
        if (reqIdRef.current === myReq) setLoading(false);
      }
    }, delay);

    return () => window.clearTimeout(debounceRef.current);
  }, [disabled, fetchParentEntries, mode, open, parsed, sshHost, sshHostKey]);

  // Keep highlighted option visible inside scrollable list
  useEffect(() => {
    if (!open || highlightIdx < 0 || !listRef.current) return;
    const el = listRef.current.children[highlightIdx];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightIdx, open]);

  // Close on outside click
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) {
        focusedRef.current = false;
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const applySelection = (item, { drill = false } = {}) => {
    if (!item) return;
    const sep =
      mode === 'local'
        ? detectWinPath(item.path)
          ? '\\'
          : '/'
        : '/';
    const nextValue = drill ? appendTrailingSep(item.path, sep) : item.path;
    onChange?.(nextValue);
    if (drill) {
      setOpen(true);
      setHighlightIdx(0);
      window.requestAnimationFrame(() => inputRef.current?.focus());
    } else {
      setOpen(false);
      if (submitOnSelect) {
        onSubmit?.(nextValue);
      }
    }
  };

  const handleKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      if (!open) {
        setOpen(true);
        return;
      }
      if (items.length > 0) {
        event.preventDefault();
        setHighlightIdx((prev) => (prev + 1) % items.length);
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      if (open && items.length > 0) {
        event.preventDefault();
        setHighlightIdx((prev) => (prev <= 0 ? items.length - 1 : prev - 1));
      }
      return;
    }

    if (event.key === 'Tab') {
      if (open && items.length > 0) {
        event.preventDefault();
        const chosen = items[highlightIdx >= 0 ? highlightIdx : 0];
        if (chosen) applySelection(chosen, { drill: true });
      }
      return;
    }

    if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
      return;
    }

    if (event.key === 'Enter') {
      if (open && highlightIdx >= 0 && items[highlightIdx] && parsed.prefix) {
        event.preventDefault();
        applySelection(items[highlightIdx], { drill: false });
        return;
      }
      setOpen(false);
      if (onSubmit) {
        event.preventDefault();
        onSubmit(value);
      }
    }
  };

  return (
    <div className={`path-ac-wrap ${className}`.trim()} ref={wrapRef}>
      <input
        ref={inputRef}
        type="text"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel || placeholder || 'Working directory'}
        aria-autocomplete="list"
        aria-expanded={open}
        data-testid={testId || undefined}
        onFocus={() => {
          focusedRef.current = true;
          setOpen(true);
        }}
        onChange={(e) => {
          onChange?.(e.target.value);
          if (!open) setOpen(true);
        }}
        onKeyDown={handleKeyDown}
        onBlur={(e) => {
          // Delay slightly so mousedown on dropdown item completes first
          window.setTimeout(() => {
            if (wrapRef.current && wrapRef.current.contains(document.activeElement)) return;
            focusedRef.current = false;
            setOpen(false);
            onBlur?.(e);
          }, 120);
        }}
      />

      {open && (loading || items.length > 0) && (
        <div
          className="path-ac-menu"
          role="listbox"
          data-testid={testId ? `${testId}-menu` : 'path-ac-menu'}
        >
          <div className="path-ac-list" ref={listRef}>
            {loading && items.length === 0 ? (
              <div className="path-ac-empty">
                {isEn ? 'Loading directories…' : '正在检索目录…'}
              </div>
            ) : (
              items.map((item, idx) => (
                <div
                  key={item.path}
                  role="option"
                  aria-selected={idx === highlightIdx}
                  className={`path-ac-item ${idx === highlightIdx ? 'is-active' : ''}`}
                  onMouseEnter={() => setHighlightIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applySelection(item, { drill: false });
                  }}
                >
                  <span className="path-ac-icon">📁</span>
                  <span className="path-ac-name" title={item.path}>
                    {item.name}
                  </span>
                  <span className="path-ac-tags">
                    {item.isGitRepo && <em className="path-ac-badge">git</em>}
                    {item.hasDotDevatlas && <em className="path-ac-badge is-gold">.devatlas</em>}
                    <button
                      type="button"
                      className="path-ac-drill"
                      title={isEn ? 'Enter folder (Tab)' : '进入子目录 (Tab)'}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        applySelection(item, { drill: true });
                      }}
                    >
                      /
                    </button>
                  </span>
                </div>
              ))
            )}
          </div>
          <div className="path-ac-foot">
            <span className="path-ac-parent" title={resolvedParent}>
              {resolvedParent || (mode === 'workspace' ? './' : '')}
            </span>
            <span className="path-ac-hint">
              {isEn ? 'Tab drill · ↑↓ · Enter' : 'Tab 进入子目录 · ↑↓ 选择 · Enter'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
