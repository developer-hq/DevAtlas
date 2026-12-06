import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from './i18n.js';
import './TerminalImageBubble.css';

function formatBytes(size) {
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function imageLabel(image, fallback = '') {
  return image?.originalName || image?.filename || fallback;
}

function stopPropagation(event) {
  event.stopPropagation();
}

const EMPTY_IMAGES = [];

export default function TerminalImageBubble({
  images = [],
  uploading = false,
  statusText = '',
  disabled = false,
  compact = false,
  onInsert,
  onDelete,
  onClear,
  onPickFiles,
}) {
  const { t, isEn } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [previewImage, setPreviewImage] = useState(null);
  const rootRef = useRef(null);
  const imageList = Array.isArray(images) ? images : EMPTY_IMAGES;

  // 点击气泡之外收起面板；灯箱走 portal，由灯箱自己处理关闭。
  useEffect(() => {
    if (!expanded) return undefined;

    const handlePointerDown = (event) => {
      const root = rootRef.current;
      if (!root) return;
      const target = event.target;
      if (target instanceof Node && root.contains(target)) return;
      if (target instanceof Element && target.closest('.terminal-img-lightbox-backdrop')) return;
      setExpanded(false);
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [expanded]);

  // Esc 优先关闭灯箱，其次收起面板；两个监听都在卸载时清理。
  useEffect(() => {
    if (!expanded && !previewImage) return undefined;

    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      // 捕获阶段拦截：避免 Escape 继续冒泡到 App 的全局处理而关闭整个 TerminalDock。
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (previewImage) {
        setPreviewImage(null);
      } else {
        setExpanded(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [expanded, previewImage]);

  // 图片被删除/清空后，正在预览的灯箱随之关闭，避免展示失效图片。
  useEffect(() => {
    if (!previewImage) return;
    if (!imageList.some((image) => image && image.id === previewImage.id)) {
      setPreviewImage(null);
    }
  }, [imageList, previewImage]);

  // 气泡整体隐藏时重置展开态，下一次上传不会意外弹出空面板。
  useEffect(() => {
    if (!uploading && !statusText && imageList.length === 0) setExpanded(false);
  }, [uploading, statusText, imageList.length]);

  const latest = imageList.length > 0 ? imageList[imageList.length - 1] : null;
  const canAdd = !disabled && !uploading;
  const previewName = imageLabel(previewImage, t('imageBubble.untitled'));

  if (!uploading && !statusText && imageList.length === 0) return null;

  const lightbox = previewImage
    ? createPortal(
        <div
          className="terminal-img-lightbox-backdrop"
          role="presentation"
          onMouseDown={stopPropagation}
          onPointerDown={stopPropagation}
          onWheel={stopPropagation}
          onClick={(event) => {
            if (event.target === event.currentTarget) setPreviewImage(null);
          }}
        >
          <div
            className="terminal-img-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={t('imageBubble.preview')}
            onClick={stopPropagation}
          >
            <div className="terminal-img-lightbox-head">
              <div className="terminal-img-lightbox-file">
                <span className="terminal-img-lightbox-name" title={previewName}>
                  {previewName}
                </span>
                <span className="terminal-img-lightbox-size">{formatBytes(previewImage.size)}</span>
              </div>
              <button
                type="button"
                className="terminal-img-lightbox-close"
                onClick={() => setPreviewImage(null)}
                title={t('imageBubble.closePreview')}
                aria-label={t('imageBubble.closePreview')}
              >
                ✕
              </button>
            </div>

            <div className="terminal-img-lightbox-stage">
              {previewImage.url ? (
                <img src={previewImage.url} alt={previewName} />
              ) : (
                <div className="terminal-img-lightbox-missing">
                  {isEn ? 'Image URL unavailable' : '图片地址不可用'}
                </div>
              )}
            </div>

            <div className="terminal-img-lightbox-actions">
              <button
                type="button"
                className="terminal-img-lb-insert"
                onClick={() => {
                  onInsert?.(previewImage);
                  setPreviewImage(null);
                }}
                disabled={disabled}
                title={t('imageBubble.reinsert')}
              >
                {isEn ? 'Insert into terminal again' : '再次插入到终端'}
              </button>
              <button
                type="button"
                className="terminal-img-lb-delete"
                onClick={() => {
                  onDelete?.(previewImage);
                  setPreviewImage(null);
                }}
                title={t('imageBubble.delete')}
              >
                {t('imageBubble.delete')}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )
    : null;

  return (
    <>
      <div
        ref={rootRef}
        className={`terminal-img-bubble nodrag nowheel${compact ? ' is-compact' : ''}`}
        onMouseDown={stopPropagation}
        onPointerDown={stopPropagation}
        onWheel={stopPropagation}
        onClick={stopPropagation}
        onDoubleClick={stopPropagation}
        onContextMenu={stopPropagation}
      >
        {expanded && (
          <div
            className="terminal-img-popover"
            role="dialog"
            aria-label={t('imageBubble.uploaded')}
          >
            <div className="terminal-img-pop-head">
              <span className="terminal-img-pop-title">{t('imageBubble.uploaded')}</span>
              <span className="terminal-img-count">{imageList.length}</span>
              <div className="terminal-img-pop-actions">
                <button
                  type="button"
                  className="terminal-img-add"
                  onClick={onPickFiles}
                  disabled={!canAdd}
                  title={uploading ? t('imageBubble.uploading') : t('imageBubble.add')}
                >
                  {isEn ? '+ Add' : '+ 添加'}
                </button>
                {imageList.length > 0 && (
                  <button
                    type="button"
                    className="terminal-img-clear"
                    onClick={onClear}
                    title={t('imageBubble.clearAll')}
                  >
                    {isEn ? 'Clear' : '清空'}
                  </button>
                )}
                <button
                  type="button"
                  className="terminal-img-close"
                  onClick={() => setExpanded(false)}
                  title={t('imageBubble.collapse')}
                  aria-label={t('imageBubble.collapse')}
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="terminal-img-list">
              {imageList.length === 0 && (
                <div className="terminal-img-empty">
                  {uploading
                    ? isEn
                      ? 'Uploading image…'
                      : '正在上传图片…'
                    : t('imageBubble.empty')}
                </div>
              )}

              {imageList.map((image) => {
                const name = imageLabel(image, t('imageBubble.untitled'));
                return (
                  <div className="terminal-img-item" key={image.id}>
                    <button
                      type="button"
                      className="terminal-img-thumb"
                      onClick={() => setPreviewImage(image)}
                      title={t('imageBubble.viewLarge')}
                      aria-label={t('imageBubble.viewLargeNamed', { name })}
                    >
                      {image.url ? (
                        <img src={image.url} alt={name} loading="lazy" />
                      ) : (
                        <span className="terminal-img-thumb-empty">▧</span>
                      )}
                    </button>

                    <div className="terminal-img-meta">
                      <span className="terminal-img-name" title={name}>
                        {name}
                      </span>
                      <span className="terminal-img-size">{formatBytes(image.size)}</span>
                    </div>

                    <div className="terminal-img-item-actions">
                      <button
                        type="button"
                        className="terminal-img-act"
                        onClick={(event) => {
                          event.stopPropagation();
                          onInsert?.(image);
                        }}
                        disabled={disabled}
                        title={t('imageBubble.reinsertShort')}
                        aria-label={t('imageBubble.reinsertNamed', { name })}
                      >
                        ↵
                      </button>
                      <button
                        type="button"
                        className="terminal-img-act is-danger"
                        onClick={(event) => {
                          event.stopPropagation();
                          onDelete?.(image);
                        }}
                        title={t('imageBubble.delete')}
                        aria-label={t('imageBubble.deleteNamed', { name })}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {!compact && (
              <div className="terminal-img-foot">
                {isEn
                  ? 'Click a thumbnail to enlarge · ↵ inserts the path again (not sent automatically)'
                  : '点击缩略图放大 · ↵ 再次插入路径（不自动发送）'}
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          className={`terminal-img-pill${expanded ? ' is-open' : ''}${uploading ? ' is-uploading' : ''}`}
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          title={t('imageBubble.viewUploaded')}
        >
          {uploading ? (
            <span className="terminal-img-spinner" aria-hidden="true" />
          ) : latest?.url ? (
            <img className="terminal-img-pill-thumb" src={latest.url} alt="" />
          ) : (
            <span className="terminal-img-pill-icon" aria-hidden="true">▧</span>
          )}

          <span className="terminal-img-pill-text">
            {uploading
              ? isEn
                ? 'Uploading image…'
                : '正在上传图片…'
              : latest
                ? t('imageBubble.count', { count: imageList.length })
                : t('imageBubble.image')}
          </span>

          {statusText && <span className="terminal-img-status">{statusText}</span>}

          {latest && !uploading && (
            <span className="terminal-img-chevron" aria-hidden="true">
              {expanded ? '▾' : '▴'}
            </span>
          )}
        </button>
      </div>

      {lightbox}
    </>
  );
}
