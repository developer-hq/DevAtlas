import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { useI18n } from './i18n.js';
import './ContextExtractButton.css';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';

/**
 * 把文本写入剪贴板：优先异步 Clipboard API，失败时降级到 textarea + execCommand。
 * 返回是否写入成功。
 */
async function writeClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 权限被拒或非安全上下文，继续走降级方案。
    }
  }

  let area = null;
  try {
    area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-9999px';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    area.setSelectionRange(0, area.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    if (area && area.parentNode) area.parentNode.removeChild(area);
  }
}

export default function ContextExtractButton({
  convId,
  convTitle = '',
  compact = false,
  onNotify,
  onExtracted,
}) {
  const { t, isEn } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [value, setValue] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const hideTimer = useRef(null);
  const copyTimer = useRef(null);
  const busyRef = useRef(false);
  const inputRef = useRef(null);

  // 悬浮、聚焦或已有输入内容时保持展开；否则收起。
  const open = hovered || focused || value.trim().length > 0;

  const clearHideTimer = useCallback(() => {
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    []
  );

  const handlePointerEnter = () => {
    clearHideTimer();
    setHovered(true);
  };

  // 移出时延迟 180ms 再收起，避免指针微移造成闪烁。
  const handlePointerLeave = () => {
    clearHideTimer();
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      setHovered(false);
    }, 180);
  };

  const runExtract = useCallback(
    async (rawPrompt = '') => {
      if (busyRef.current) return;
      if (!convId) {
        onNotify?.(
          isEn ? 'Select a chat before extracting context' : '请先选择一个对话再提取上下文',
          'error'
        );
        return;
      }

      const prompt = rawPrompt.trim();
      busyRef.current = true;
      setLoading(true);
      setCopied(false);
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
        copyTimer.current = null;
      }

      try {
        if (typeof api.extractContext !== 'function') {
          throw new Error(
            isEn
              ? 'The context extraction API is not ready — update the backend and retry'
              : '上下文提取接口尚未就绪，请更新后端后重试'
          );
        }

        const result = await api.extractContext(convId, prompt);
        const text = typeof result === 'string' ? result : result?.text;
        if (!text || !String(text).trim()) {
          throw new Error(isEn ? 'No context available to copy' : '没有可复制的上下文');
        }

        const ok = await writeClipboard(String(text));
        if (!ok) {
          throw new Error(
            isEn
              ? 'Failed to write to the clipboard — check browser permissions'
              : '写入剪贴板失败，请检查浏览器剪贴板权限'
          );
        }

        onExtracted?.({ text: String(text), token: result?.token });
        setCopied(true);
        copyTimer.current = window.setTimeout(() => {
          copyTimer.current = null;
          setCopied(false);
        }, 1800);
        onNotify?.(
          prompt
            ? t('multiconv.extract.doneWithPrompt', { key: MOD_KEY })
            : t('multiconv.extract.done', { key: MOD_KEY }),
          'ok'
        );
      } catch (error) {
        onNotify?.(error?.message || t('multiconv.extract.failed'), 'error');
      } finally {
        busyRef.current = false;
        setLoading(false);
      }
    },
    [convId, isEn, onExtracted, onNotify, t]
  );

  const handleKeyDown = (event) => {
    // 输入时的按键不冒泡到全局快捷键（例如 App 的 Esc 会收起 TerminalDock）。
    event.stopPropagation();
    if (event.key === 'Enter') {
      // 中文输入法组词过程中的 Enter 不触发提取。
      if (event.isComposing || event.nativeEvent?.isComposing) return;
      event.preventDefault();
      runExtract(value);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      clearHideTimer();
      setValue('');
      setHovered(false);
      inputRef.current?.blur();
    }
  };

  const handleClear = (event) => {
    event.stopPropagation();
    setValue('');
    inputRef.current?.focus();
  };

  const stateClass = copied ? 'state-copied' : loading ? 'state-loading' : '';
  const label = copied
    ? t('common.copied')
    : loading
      ? t('multiconv.extract.extracting')
      : t('multiconv.extract.title');
  const tooltip = !convId
    ? t('multiconv.extract.empty')
    : convTitle
      ? t('multiconv.extract.tip', { title: convTitle })
      : isEn
        ? 'Extract context to the clipboard'
        : '提取上下文到剪贴板';

  return (
    <div
      className={`ctx-extract-shell nodrag ${compact ? 'is-compact' : ''} ${
        open ? 'is-open' : ''
      } ${stateClass}`}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      // 阻止冒泡到 React Flow 节点 / TerminalDock 标题栏，避免拖动或双击最大化。
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="ctx-extract-btn"
        disabled={loading || !convId}
        title={tooltip}
        aria-label={tooltip}
        onClick={(event) => {
          event.stopPropagation();
          runExtract(value);
        }}
      >
        <span className="ctx-extract-icon" aria-hidden="true">
          {copied ? (
            <span className="ctx-extract-check">✓</span>
          ) : loading ? (
            <span className="ctx-spin" />
          ) : (
            <svg
              className="ctx-extract-glyph"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.25"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="5.4" y="1.7" width="9" height="9" rx="1.9" opacity="0.55" />
              <rect x="1.7" y="5.4" width="9" height="9" rx="1.9" />
            </svg>
          )}
        </span>
        <span className="ctx-extract-label" aria-live="polite">
          {label}
        </span>
      </button>

      <div className="ctx-extract-reveal">
        <div className="ctx-extract-field">
          <input
            ref={inputRef}
            className="ctx-extract-input"
            type="text"
            value={value}
            placeholder={t('multiconv.extract.placeholder')}
            title={t('multiconv.extract.hint')}
            spellCheck={false}
            aria-label={t('multiconv.extract.hintTip')}
            onChange={(event) => setValue(event.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={handleKeyDown}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
          />
          {value.length > 0 && (
            <button
              type="button"
              className="ctx-extract-clear"
              title={t('multiconv.extract.clear')}
              aria-label={t('multiconv.extract.clear')}
              onClick={handleClear}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
            >
              ×
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
