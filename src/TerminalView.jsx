import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { api } from './api.js';
import { getLang, useI18n } from './i18n.js';
import TerminalImageBubble from './TerminalImageBubble.jsx';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

// macOS 优先原生等宽字体，Windows/Linux 退回 Cascadia / Consolas。
const TERMINAL_FONT =
  '"SF Mono", Menlo, Monaco, "Cascadia Mono", "Cascadia Code", "JetBrains Mono", Consolas, "PingFang SC", "Microsoft YaHei", monospace';

const THEME = {  background: '#080b11',
  foreground: '#d7dfec',
  cursor: '#e8b45f',
  cursorAccent: '#080b11',
  selectionBackground: 'rgba(232, 180, 95, 0.22)',
  black: '#0b0e14',
  red: '#e07a8b',
  green: '#6fcf97',
  yellow: '#e8b45f',
  blue: '#6aa9f0',
  magenta: '#b79bf0',
  cyan: '#62c6c9',
  white: '#d7dfec',
  brightBlack: '#5b687c',
  brightRed: '#f08a9b',
  brightGreen: '#8fe3b3',
  brightYellow: '#f3c97c',
  brightBlue: '#8cc0ff',
  brightMagenta: '#cfb8ff',
  brightCyan: '#8fe0e3',
  brightWhite: '#ffffff',
};

const IMAGE_FILE_RE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const IMAGE_MIME_RE = /^image\//i;
const IMAGE_BATCH_GAP_MS = 120;
const ACCEPTED_IMAGE_TYPES = 'image/png,image/jpeg,image/gif,image/webp,image/bmp,image/*';

function isImageFile(file) {
  if (!file) return false;
  if (IMAGE_MIME_RE.test(file.type || '')) return true;
  return IMAGE_FILE_RE.test(file.name || '');
}

function hasFiles(dataTransfer) {
  const types = dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes('Files');
}

function extensionForImageMime(mime) {
  switch (String(mime || '').toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    case 'image/bmp':
      return 'bmp';
    default: {
      const sub = String(mime || '').split('/')[1] || 'png';
      return sub.replace(/[^a-z0-9]/gi, '') || 'png';
    }
  }
}

function fallbackCopy(text) {
  try {
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', 'readonly');
    helper.style.position = 'fixed';
    helper.style.left = '-9999px';
    document.body.appendChild(helper);
    helper.select();
    document.execCommand('copy');
    document.body.removeChild(helper);
    return true;
  } catch {
    return false;
  }
}

function copyText(text) {
  if (!text) return Promise.resolve(false);
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function readClipboard() {
  if (navigator.clipboard?.readText) {
    return navigator.clipboard.readText().catch(() => '');
  }
  return Promise.resolve('');
}

const TerminalView = React.forwardRef(function TerminalView(
  { convId, cliType = 'claude', live = true, disabled = false, compact = false, onNotify },
  ref,
) {
  const { t, isEn } = useI18n();
  const hostRef = useRef(null);
  const termRef = useRef(null);
  const trackRef = useRef(null);
  const dragRef = useRef(null);
  const fileInputRef = useRef(null);
  const sendRef = useRef(null);
  const dragDepthRef = useRef(0);
  const uploadingRef = useRef(false);
  const statusTimerRef = useRef(null);
  const handleImageFilesRef = useRef(null);
  const [connection, setConnection] = useState('connecting');
  const [scrollbar, setScrollbar] = useState({ visible: false, top: 0, height: 1 });
  const [images, setImages] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [dragOver, setDragOver] = useState(false);

  const allowImages = cliType !== 'shell';
  const canInsertImages = allowImages && live && !disabled;

  // 事件监听器在 useEffect([convId]) 内长期存活：用 ref 读取最新 props，
  // 避免为了同步 cliType / live / disabled 而重建 WebSocket 与 PTY。
  const convIdRef = useRef(convId);
  const allowImagesRef = useRef(allowImages);
  const canInsertImagesRef = useRef(canInsertImages);
  const disabledRef = useRef(disabled);
  const onNotifyRef = useRef(onNotify);
  // Keep translations available inside long-lived effects without rebuilding
  // the xterm instance / PTY socket whenever the language changes.
  const tRef = useRef(t);
  convIdRef.current = convId;
  allowImagesRef.current = allowImages;
  canInsertImagesRef.current = canInsertImages;
  disabledRef.current = disabled;
  onNotifyRef.current = onNotify;
  tRef.current = t;

  const clearStatus = useCallback(() => {
    window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = null;
    setStatusText('');
  }, []);

  const flashStatus = useCallback((text) => {
    window.clearTimeout(statusTimerRef.current);
    setStatusText(text);
    statusTimerRef.current = window.setTimeout(() => {
      statusTimerRef.current = null;
      setStatusText('');
    }, 2400);
  }, []);

  const notifyCannotInsert = useCallback(() => {
    onNotifyRef.current?.(
      disabledRef.current
        ? tRef.current('imageBubble.terminalLocked')
        : tRef.current('imageBubble.startTerminalFirst'),
      'error',
    );
  }, []);

  /**
   * 把图片的 bracketed-paste 块按顺序写入 PTY。
   * - 绝不追加 \r / \n，图片只是贴进输入框，由用户自己决定何时发送。
   * - 多张图片之间保留 ~120ms 间隔，让 CLI 依次识别为 [Image #1]、[Image #2]。
   */
  const injectPasteChunks = useCallback((chunks, options = {}) => {
    const list = (Array.isArray(chunks) ? chunks : [chunks])
      .filter((chunk) => chunk && typeof chunk.data === 'string' && chunk.data.length > 0)
      .map((chunk) => ({
        data: chunk.data.replace(/[\r\n]+/g, ''),
        delayMs: Math.max(0, Number(chunk.delayMs) || 0),
      }));
    if (!list.length) return Promise.resolve(0);

    const gapMs = Math.max(0, Number(options.gapMs) || IMAGE_BATCH_GAP_MS);

    return new Promise((resolve) => {
      let index = 0;
      const step = () => {
        if (index >= list.length) {
          termRef.current?.focus();
          resolve(list.length);
          return;
        }
        const chunk = list[index];
        const delay = index === 0 ? 0 : Math.max(gapMs, chunk.delayMs);
        index += 1;
        const run = () => {
          const send = sendRef.current;
          if (send) send({ type: 'input', convId: convIdRef.current, data: chunk.data });
          step();
        };
        if (delay > 0) window.setTimeout(run, delay);
        else run();
      };
      step();
    });
  }, []);

  const loadImages = useCallback((id) => {
    if (!id || !allowImagesRef.current) {
      setImages([]);
      return () => {};
    }
    let cancelled = false;
    api
      .listImages(id)
      .then((data) => {
        if (cancelled) return;
        setImages(Array.isArray(data?.images) ? data.images : []);
      })
      .catch(() => {
        if (!cancelled) setImages([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * 统一入口：工具栏选择、拖拽、剪贴板粘贴三条路径最终都走这里。
   * 返回 false 表示没有可处理的图片；返回 true 表示已处理（含被拒绝并提示）。
   */
  const handleImageFiles = useCallback(
    async (fileList) => {
      const candidates = Array.from(fileList || []).filter(isImageFile);
      if (!candidates.length) return false;
      if (!allowImagesRef.current) return false;

      if (!canInsertImagesRef.current) {
        notifyCannotInsert();
        return true;
      }
      if (uploadingRef.current) return true;

      const id = convIdRef.current;
      if (!id) return true;

      uploadingRef.current = true;
      setUploading(true);
      clearStatus();

      const uploaded = [];
      try {
        // 逐张串行上传，保证图片顺序与用户选择顺序一致。
        for (const file of candidates) {
          const data = await api.uploadImage(id, file);
          const image = data?.image;
          if (!image) continue;
          uploaded.push(image);
          setImages((previous) => [...previous, image]);
        }

        if (uploaded.length > 0) {
          // 把每张图片的粘贴块拼成一个序列；每张图片的首块（除第一张）额外间隔 120ms。
          const chunks = [];
          uploaded.forEach((image, imageIndex) => {
            const list = Array.isArray(image?.pasteChunks) ? image.pasteChunks : [];
            list.forEach((chunk, chunkIndex) => {
              const baseDelay = Math.max(0, Number(chunk?.delayMs) || 0);
              const delayMs =
                chunkIndex === 0 && imageIndex > 0
                  ? Math.max(IMAGE_BATCH_GAP_MS, baseDelay)
                  : baseDelay;
              chunks.push({ data: chunk?.data || '', delayMs });
            });
          });
          if (chunks.length > 0) await injectPasteChunks(chunks);
          flashStatus(
            uploaded.length === 1
              ? tRef.current('imageBubble.insertedOne')
              : tRef.current('imageBubble.insertedMany', { count: uploaded.length }),
          );
        }
      } catch (error) {
        onNotifyRef.current?.(error?.message || tRef.current('imageBubble.uploadFailed'), 'error');
      } finally {
        uploadingRef.current = false;
        setUploading(false);
      }
      return true;
    },
    [clearStatus, flashStatus, injectPasteChunks, notifyCannotInsert],
  );

  // 供 useEffect 内部的 paste / keydown 监听器调用最新实现。
  handleImageFilesRef.current = handleImageFiles;

  const openImagePicker = useCallback(() => {
    if (!allowImagesRef.current) return;
    if (!canInsertImagesRef.current) {
      notifyCannotInsert();
      return;
    }
    fileInputRef.current?.click();
  }, [notifyCannotInsert]);

  useImperativeHandle(
    ref,
    () => ({
      openImagePicker,
      uploadImages: (files) => handleImageFiles(files),
    }),
    [handleImageFiles, openImagePicker],
  );

  // 对话切换 / CLI 类型切换时重新拉取历史图片；allowImages 为 false 时清空。
  useEffect(() => {
    setDragOver(false);
    dragDepthRef.current = 0;
    return loadImages(convId);
  }, [convId, allowImages, loadImages]);

  // 卸载时清掉临时状态提示计时器。
  useEffect(
    () => () => {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    },
    [],
  );

  // 全局兜底：把图片拖到终端边缘之外时也阻止浏览器直接打开图片 / 离开 DevAtlas。
  useEffect(() => {
    if (!allowImages) return undefined;
    const guard = (event) => {
      if (!hasFiles(event.dataTransfer)) return;
      event.preventDefault();
    };
    const onDrop = (event) => {
      if (!hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragOver(false);
    };
    window.addEventListener('dragover', guard);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', guard);
      window.removeEventListener('drop', onDrop);
    };
  }, [allowImages]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    const term = new Terminal({
      fontFamily: TERMINAL_FONT,
      fontSize: 13,
      lineHeight: 1.22,
      letterSpacing: 0,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 6000,
      allowProposedApi: true,
      theme: THEME,
      macOptionIsMeta: true,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(host);
    termRef.current = term;

    const updateScrollbar = () => {
      const buffer = term.buffer.active;
      const rows = term.rows || 1;
      const total = Math.max(rows, buffer.length || rows);
      const scrollable = Math.max(1, total - rows);
      const ratio = Math.min(1, Math.max(0, buffer.viewportY / scrollable));
      const height = Math.min(1, rows / total);
      setScrollbar({
        visible: total > rows + 1,
        top: ratio * (1 - height),
        height,
      });
    };

    const scrollToRatio = (ratio) => {
      const buffer = term.buffer.active;
      const max = Math.max(0, buffer.length - (term.rows || 1));
      term.scrollToLine(Math.round(Math.min(1, Math.max(0, ratio)) * max));
    };

    const scrollDisposables = [
      term.onScroll(updateScrollbar),
      term.onWriteParsed(updateScrollbar),
      term.onResize(updateScrollbar),
    ];
    let pasteHandled = false;

    // 键盘触发粘贴时（原生 paste 未到达的兜底）：优先从系统剪贴板读取图片，
    // 没有图片再退回纯文本粘贴。Windows / macOS / Linux 均可工作。
    const pasteFromClipboard = () => {
      const tryImages = async () => {
        if (!allowImagesRef.current || !navigator.clipboard?.read) return false;
        let items = [];
        try {
          items = await navigator.clipboard.read();
        } catch {
          return false;
        }
        for (const item of items || []) {
          const imageType = (item?.types || []).find(
            (type) => typeof type === 'string' && IMAGE_MIME_RE.test(type),
          );
          if (!imageType) continue;
          try {
            const blob = await item.getType(imageType);
            if (!blob) continue;
            const ext = extensionForImageMime(imageType);
            const file = new File([blob], `clipboard-${Date.now()}.${ext}`, {
              type: imageType || blob.type || 'image/png',
            });
            const handled = await handleImageFilesRef.current?.([file]);
            if (handled) return true;
          } catch {
            continue;
          }
        }
        return false;
      };

      tryImages().then((foundImage) => {
        if (foundImage) return;
        readClipboard().then((text) => {
          if (text) term.paste(text);
        });
      });
    };

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || event.altKey) return true;
      // macOS：只接管 ⌘C / ⌘V；Ctrl+C 必须原样交给 PTY 发 SIGINT——
      // 哪怕终端里恰好有选中文本，也不抢占中断信号。
      // Windows/Linux：沿用 Ctrl+C（有选中才复制）/ Ctrl+V 与 Linux 惯例 Ctrl+Shift+V。
      const mod = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey || event.metaKey;
      const key = String(event.key || '').toLowerCase();
      if (mod && key === 'c' && term.hasSelection()) {
        event.preventDefault();
        copyText(term.getSelection()).then((ok) => {
          if (ok) term.clearSelection();
        });
        return false;
      }
      const pasteShortcut =
        (mod && key === 'v') || (!IS_MAC && event.ctrlKey && event.shiftKey && key === 'v');
      if (pasteShortcut) {
        // Let the browser produce its native paste event; xterm must not turn
        // Ctrl+V into a literal ^V. If no paste event arrives, read the
        // clipboard ourselves as a fallback (images first, then text).
        pasteHandled = false;
        window.setTimeout(() => {
          if (pasteHandled) return;
          pasteFromClipboard();
        }, 120);
        return false;
      }
      return true;
    });

    const onPaste = (event) => {
      // 剪贴板里带图片文件时（Explorer/Finder 复制的图片文件、浏览器「复制图像」，
      // 往往同时带有 text/plain 的文件名或 URL），图片优先，避免把路径当文本再次粘贴。
      if (allowImagesRef.current) {
        const clipboard = event.clipboardData;
        const imageFiles = [];
        const items = clipboard?.items;
        if (items) {
          for (const item of items) {
            if (item.kind !== 'file' || !IMAGE_MIME_RE.test(item.type || '')) continue;
            const file = item.getAsFile?.();
            if (file) imageFiles.push(file);
          }
        }
        if (imageFiles.length === 0 && clipboard?.files) {
          for (const file of clipboard.files) {
            if (isImageFile(file)) imageFiles.push(file);
          }
        }
        if (imageFiles.length > 0) {
          pasteHandled = true;
          event.preventDefault();
          event.stopPropagation();
          handleImageFilesRef.current?.(imageFiles);
          return;
        }
      }

      const text = event.clipboardData?.getData('text');
      if (!text) return;
      pasteHandled = true;
      event.preventDefault();
      event.stopPropagation();
      term.focus();
      term.paste(text);
    };
    host.addEventListener('paste', onPaste, true);
    term.write(
      `\x1b[38;5;244m${getLang() === 'en' ? 'Connecting to terminal…' : '正在连接终端…'}\x1b[0m`,
    );

    let socket = null;
    let disposed = false;
    let reconnectTimer = null;
    let fitTimer = null;
    let hasSnapshot = false;

    const send = (payload) => {
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(payload));
        return true;
      }
      return false;
    };
    // 图片注入等渲染层逻辑通过 ref 复用当前连接，避免在 effect 外持有 socket。
    sendRef.current = send;

    const doFit = () => {
      try {
        fitAddon.fit();
      } catch {}
      updateScrollbar();
      if (term.cols && term.rows) {
        send({ type: 'resize', convId, cols: term.cols, rows: term.rows });
      }
    };

    const scheduleFit = () => {
      window.clearTimeout(fitTimer);
      fitTimer = window.setTimeout(doFit, 90);
    };

    const connect = () => {
      if (disposed) return;
      setConnection('connecting');
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${protocol}//${window.location.host}/ws`);

      socket.onopen = () => {
        if (disposed) return;
        setConnection('open');
        hasSnapshot = false;
        doFit();
        send({ type: 'attach', convId, cols: term.cols, rows: term.rows });
        term.focus();
      };

      socket.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (message.convId && message.convId !== convId) return;
        if (message.type === 'snapshot') {
          term.reset();
          if (message.data) term.write(message.data);
          hasSnapshot = true;
          return;
        }
        if (message.type === 'data' && message.data) {
          term.write(message.data);
          return;
        }
        if (message.type === 'terminal-error') {
          term.write(
            `\r\n\x1b[31m${
              message.error || (getLang() === 'en' ? 'Terminal connection failed' : '终端连接失败')
            }\x1b[0m\r\n`,
          );
        }
      };

      socket.onclose = () => {
        if (disposed) return;
        setConnection('closed');
        if (!hasSnapshot) {
          term.write(
            `\r\n\x1b[38;5;244m${
              getLang() === 'en'
                ? 'Terminal disconnected — reconnecting…'
                : '终端连接已断开，正在重连…'
            }\x1b[0m\r\n`,
          );
        }
        window.clearTimeout(reconnectTimer);
        reconnectTimer = window.setTimeout(connect, 1600);
      };

      socket.onerror = () => {
        if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
      };
    };

    const dataDisposable = term.onData((data) => {
      send({ type: 'input', convId, data });
    });

    const resizeObserver = new ResizeObserver(() => scheduleFit());
    resizeObserver.observe(host);
    window.addEventListener('resize', scheduleFit);

    connect();
    const focusTimer = window.setTimeout(() => {
      doFit();
      term.focus();
    }, 120);

    return () => {
      disposed = true;
      termRef.current = null;
      sendRef.current = null;
      dataDisposable.dispose();
      scrollDisposables.forEach((item) => item.dispose());
      host.removeEventListener('paste', onPaste, true);
      resizeObserver.disconnect();
      window.removeEventListener('resize', scheduleFit);
      window.clearTimeout(reconnectTimer);
      window.clearTimeout(fitTimer);
      window.clearTimeout(focusTimer);
      if (socket && socket.readyState <= WebSocket.OPEN) {
        try {
          socket.close();
        } catch {}
      }
      term.dispose();
    };
  }, [convId]);

  const scrollToRatio = (ratio) => {
    const term = termRef.current;
    if (!term) return;
    const max = Math.max(0, term.buffer.active.length - (term.rows || 1));
    term.scrollToLine(Math.round(Math.min(1, Math.max(0, ratio)) * max));
  };

  const onThumbPointerDown = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const track = trackRef.current;
    if (!track) return;
    const travel = track.getBoundingClientRect().height * (1 - scrollbar.height);
    dragRef.current = {
      startY: event.clientY,
      startRatio: scrollbar.height < 1 ? scrollbar.top / (1 - scrollbar.height) : 0,
      travel: Math.max(1, travel),
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onThumbPointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    const ratio = Math.min(
      1,
      Math.max(0, drag.startRatio + (event.clientY - drag.startY) / drag.travel)
    );
    setScrollbar((previous) => ({
      ...previous,
      top: ratio * (1 - previous.height),
    }));
    scrollToRatio(ratio);
  };

  const endThumbDrag = (event) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const onTrackPointerDown = (event) => {
    if (event.target !== trackRef.current || !trackRef.current) return;
    const rect = trackRef.current.getBoundingClientRect();
    const thumbHeight = rect.height * scrollbar.height;
    const travel = Math.max(1, rect.height - thumbHeight);
    const ratio = (event.clientY - rect.top - thumbHeight / 2) / travel;
    scrollToRatio(ratio);
  };

  // ---------- 图片交互 ----------

  const handleReinsertImage = useCallback(
    (image) => {
      if (!canInsertImagesRef.current) {
        notifyCannotInsert();
        return;
      }
      const chunks = Array.isArray(image?.pasteChunks) ? image.pasteChunks : [];
      if (!chunks.length) {
        onNotifyRef.current?.(tRef.current('imageBubble.missingPath'), 'error');
        return;
      }
      injectPasteChunks(chunks);
    },
    [injectPasteChunks, notifyCannotInsert],
  );

  const handleDeleteImage = useCallback(async (image) => {
    const id = image?.id;
    if (!id) return;
    const convIdNow = convIdRef.current;
    if (!convIdNow) return;
    try {
      await api.deleteImage(convIdNow, id);
      setImages((previous) => previous.filter((item) => item.id !== id));
    } catch (error) {
      onNotifyRef.current?.(error?.message || tRef.current('imageBubble.deleteFailed'), 'error');
    }
  }, []);

  const handleClearImages = useCallback(async () => {
    const convIdNow = convIdRef.current;
    if (!convIdNow) return;
    try {
      await api.clearImages(convIdNow);
      setImages([]);
      clearStatus();
    } catch (error) {
      onNotifyRef.current?.(error?.message || tRef.current('imageBubble.clearFailed'), 'error');
    }
  }, [clearStatus]);

  const onFileInputChange = (event) => {
    const input = event.target;
    const files = input.files ? Array.from(input.files) : [];
    // 重置 value：再次选择同一个文件也会触发 change。
    input.value = '';
    handleImageFiles(files);
  };

  const onStageDragEnter = (event) => {
    if (!allowImagesRef.current || !hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    setDragOver(true);
  };

  const onStageDragOver = (event) => {
    if (!allowImagesRef.current || !hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = canInsertImagesRef.current ? 'copy' : 'none';
  };

  const onStageDragLeave = (event) => {
    if (!allowImagesRef.current) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  };

  const onStageDrop = (event) => {
    if (!allowImagesRef.current || !hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setDragOver(false);
    const dropped = Array.from(event.dataTransfer?.files || []);
    const imageFiles = dropped.filter(isImageFile);
    if (imageFiles.length === 0) {
      if (dropped.length > 0) {
        onNotifyRef.current?.(tRef.current('imageBubble.dragOnlyImages'), 'info');
      }
      return;
    }
    handleImageFiles(imageFiles);
  };

  return (
    <div
      className="terminal-stage"
      onDragEnter={onStageDragEnter}
      onDragOver={onStageDragOver}
      onDragLeave={onStageDragLeave}
      onDrop={onStageDrop}
    >
      <div
        ref={hostRef}
        className="terminal-host"
        onMouseDown={() => termRef.current?.focus()}
      />
      {scrollbar.visible && (
        <div
          ref={trackRef}
          className="terminal-scroll"
          onPointerDown={onTrackPointerDown}
          title={isEn ? 'Drag to scroll through history' : '拖动滚动查看历史输出'}
        >
          <div
            className="terminal-scroll-thumb"
            style={{
              top: `${scrollbar.top * 100}%`,
              height: `${Math.max(0.04, scrollbar.height) * 100}%`,
            }}
            onPointerDown={onThumbPointerDown}
            onPointerMove={onThumbPointerMove}
            onPointerUp={endThumbDrag}
            onPointerCancel={endThumbDrag}
          />
        </div>
      )}
      {allowImages && (
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_IMAGE_TYPES}
          multiple
          style={{ display: 'none' }}
          onChange={onFileInputChange}
        />
      )}
      {allowImages && dragOver && (
        <div className="terminal-drop-overlay" aria-hidden="true">
          <div className="terminal-drop-card">
            <span className="terminal-drop-icon" aria-hidden="true">
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
                <rect
                  x="1.6"
                  y="2.4"
                  width="12.8"
                  height="11.2"
                  rx="2.1"
                  stroke="currentColor"
                  strokeWidth="1.15"
                />
                <circle cx="5.5" cy="6.1" r="1.15" stroke="currentColor" strokeWidth="1.05" />
                <path
                  d="M2.4 11.4 5.9 8.3a1.15 1.15 0 0 1 1.52.02l2.1 1.94 1.28-1.13a1.15 1.15 0 0 1 1.5.02l1.5 1.33"
                  stroke="currentColor"
                  strokeWidth="1.15"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <strong className="terminal-drop-title">
              {canInsertImages
                ? t('imageBubble.dropToInsert')
                : t('imageBubble.startTerminalFirst')}
            </strong>
            <span className="terminal-drop-sub">
              {isEn
                ? 'PNG / JPG / GIF / WebP · pastes the path, never sends it'
                : '支持 PNG / JPG / GIF / WebP · 粘贴路径且不自动发送'}
            </span>
          </div>
        </div>
      )}
      {connection === 'closed' && (
        <div className="terminal-reconnect">
          {isEn ? 'Connection lost — reconnecting to the server…' : '连接中断，正在重连服务器…'}
        </div>
      )}
      {allowImages && (
        <TerminalImageBubble
          images={images}
          uploading={uploading}
          statusText={statusText}
          disabled={!canInsertImages}
          compact={compact}
          onInsert={handleReinsertImage}
          onDelete={handleDeleteImage}
          onClear={handleClearImages}
          onPickFiles={openImagePicker}
        />
      )}
    </div>
  );
});

export default TerminalView;
