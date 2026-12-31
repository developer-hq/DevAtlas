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

// 终端内可 Ctrl+Click（macOS 为 ⌘+Click）直接用系统默认方式打开的链接、文件路径与相对目录：
// 1. http(s):// / file:// URL
// 2. Windows 绝对路径（含盘符、中文路径、:line:col）
// 3. POSIX 绝对路径 / ~/ 路径
// 4. 相对文件路径（含中文名如 lessons/G1U1L1/05_delivery/G1U1L1_人工智能到底是什么_16K.pdf）
// 5. 相对目录路径（如 lessons/G1U1L1/05_delivery、templates/grade1_master、./scripts、05_delivery/）
// 6. 带常见扩展名的独立文件名（如 master.css / build_lesson_html.py）
const STANDALONE_EXT =
  'pdf|html?|md|txt|json|ya?ml|css|scss|less|jsx?|tsx?|mjs|cjs|py|sh|ps1|cmd|bat|svg|png|jpe?g|webp|gif|bmp|mp4|mp3|wav|docx?|xlsx?|pptx?|csv|sql|xml|toml|ini|log';
const PATH_SEG_CHAR = '[A-Za-z0-9_.\\-+@\\u4e00-\\u9fff\\u3400-\\u4dbf]';
const LINE_SUFFIX = '(?::\\d+(?::\\d+)?|#L?\\d+(?:[-–]L?\\d+)?)?';
const TERMINAL_LINK_RE = new RegExp(
  [
    // 1. URL (http / https / file / vscode / cursor；允许文件名内含成对括号如 fig1-5(5).svg)
    `(?:https?|HTTPS?|file|FILE|vscode(?:-insiders)?|cursor):\\/\\/[^\\s"'<>\\\`\\[\\]{}，。；：！？（）【】「」]+`,
    // 2. Windows 绝对路径 C:\... 或 C:/...
    `[A-Za-z]:[\\\\/][^\\s"'<>\\\`|*?\\u0000-\\u001f，。；！？（）【】「」]+`,
    // 3. ~/ 或常见 POSIX 绝对路径
    `(?:~\\/|\\/(?:Users|home|tmp|var|opt|etc|mnt|Volumes|Applications|Library)\\/)[^\\s"'<>\\\`|*?\\u0000-\\u001f，。；！？（）【】「」]+`,
    // 4. 带目录分隔符的相对文件路径（含扩展名）
    `(?:\\.{1,2}[\\\\/]|${PATH_SEG_CHAR}+[\\\\/])(?:${PATH_SEG_CHAR}+[\\\\/])*${PATH_SEG_CHAR}+\\.[A-Za-z0-9]{1,10}${LINE_SUFFIX}`,
    // 5a. ./ 或 ../ 开头的相对目录（如 ./scripts、../1年级接力、./lessons/G1U1L1/）
    `\\.{1,2}[\\\\/](?:${PATH_SEG_CHAR}+(?:[\\\\/]${PATH_SEG_CHAR}+)*)?[\\\\/]?`,
    // 5b. 含 2 级及以上路径或尾随斜杠的相对目录（如 lessons/G1U1L1/05_delivery、scripts/、05_delivery/）
    `(?<![A-Za-z0-9_./\\\\:-])${PATH_SEG_CHAR}+[\\\\/](?:${PATH_SEG_CHAR}+[\\\\/])+${PATH_SEG_CHAR}*[\\\\/]?`,
    `(?<![A-Za-z0-9_./\\\\:-])${PATH_SEG_CHAR}+[\\\\/](?![A-Za-z0-9_.\\-+@\\u4e00-\\u9fff])`,
    // 5c. 单级相对目录（如 server/cli、templates/grade1_master、lessons/G1U1L1）
    `(?<![A-Za-z0-9_./\\\\:-])[a-z0-9_][a-z0-9_.\\-]*[\\\\/]${PATH_SEG_CHAR}{2,}[\\\\/]?`,
    // 6. 独立文件名（限定常见文档/媒体/代码扩展名，避免误匹配版本号如 v1.2.3）
    `(?<![A-Za-z0-9_./\\\\:-])${PATH_SEG_CHAR}+\\.(?:${STANDALONE_EXT}|${STANDALONE_EXT.toUpperCase()})(?![A-Za-z0-9_])${LINE_SUFFIX}`,
  ].join('|'),
  'g',
);

// 过滤容易误匹配为相对目录的日期/比例/缩写（如 2026/12/29、8/8、PDF/HTML）
const NON_PATH_SLASH_RE = /^(?:\d{1,4}\/\d{1,2}(?:\/\d{1,4})?|\d+\/\d+|[A-Z]{1,6}\/[A-Z]{1,6})$/;

function isLikelyFalsePositiveLink(text) {
  if (!text || text.length < 2) return true;
  if (NON_PATH_SLASH_RE.test(text)) return true;
  // 纯数字加斜杠（如 8/、12/）不是目录
  if (/^\d+[\\/]$/.test(text)) return true;
  return false;
}

function isOpenLinkModifier(event) {
  if (!event) return false;
  return IS_MAC ? Boolean(event.metaKey) : Boolean(event.ctrlKey || event.metaKey);
}

function trimLinkPunctuation(raw) {
  let text = String(raw || '');
  while (text.length > 1 && /[.,;:!?。，；：！？）】\]}>'"]$/.test(text)) {
    const last = text[text.length - 1];
    // 保留成对括号（例如 URL 里的 wiki_(foo)）
    if (last === ')' && (text.match(/\(/g) || []).length >= (text.match(/\)/g) || []).length) break;
    if (last === ']' && (text.match(/\[/g) || []).length >= (text.match(/\]/g) || []).length) break;
    text = text.slice(0, -1);
  }
  return text;
}

/**
 * 把 xterm 软换行（isWrapped）的多行拼成一条逻辑行，并精确映射每个字符的 1-based 单元格坐标，
 * 完美兼容中文双宽字符与窄右侧栏主 Chat 换行长路径。
 */
function readWrappedLogicalLine(buffer, lineNumber1Based) {
  const targetIdx = lineNumber1Based - 1;
  if (!buffer || targetIdx < 0 || targetIdx >= buffer.length) return null;

  let startIdx = targetIdx;
  let back = 0;
  while (startIdx > 0 && back < 5 && buffer.getLine(startIdx)?.isWrapped) {
    startIdx -= 1;
    back += 1;
  }

  let endIdx = targetIdx;
  let forward = 0;
  while (endIdx + 1 < buffer.length && forward < 6 && buffer.getLine(endIdx + 1)?.isWrapped) {
    endIdx += 1;
    forward += 1;
  }

  let text = '';
  const charMap = [];
  const reusableCell = buffer.getNullCell();

  for (let rowIdx = startIdx; rowIdx <= endIdx; rowIdx += 1) {
    const line = buffer.getLine(rowIdx);
    if (!line) continue;
    const row1 = rowIdx + 1;
    const isLastRow = rowIdx === endIdx;
    // 末行截去尾部填充空白；中间行保留完整宽度避免软换行衔接错位。
    let colLimit = line.length;
    if (isLastRow) {
      while (colLimit > 0) {
        const cell = line.getCell(colLimit - 1, reusableCell);
        const chars = cell?.getChars() || '';
        const width = cell?.getWidth() ?? 1;
        if (width === 0 || (chars && chars !== ' ')) break;
        colLimit -= 1;
      }
    }
    for (let col = 0; col < colLimit; col += 1) {
      const cell = line.getCell(col, reusableCell);
      if (!cell) continue;
      const width = cell.getWidth();
      if (width === 0) continue; // 跳过宽字符（中文等）的第二占位格
      const ch = cell.getChars() || ' ';
      const startCol1 = col + 1;
      const endCol1 = col + Math.max(1, width);
      for (let k = 0; k < ch.length; k += 1) {
        charMap.push({ y: row1, x: startCol1, endX: endCol1 });
      }
      text += ch;
    }
  }
  return { text, charMap, startRow: startIdx + 1, endRow: endIdx + 1 };
}

function formatLinkPreview(target, max = 72) {
  let clean = String(target || '').trim();
  if (/^(?:file|vscode(?:-insiders)?|cursor):\/\//i.test(clean)) {
    const body = clean
      .replace(/^(?:vscode(?:-insiders)?|cursor):\/\/file\//i, '')
      .replace(/^file:\/\//i, '');
    let decoded = body;
    try {
      decoded = decodeURIComponent(body);
    } catch {}
    if (/^\/?[A-Za-z]:[\\/]/.test(decoded)) {
      clean = decoded.replace(/^\/+/, '');
    } else if (/^[^\\/]+\/[A-Za-z]:[\\/]/.test(decoded)) {
      clean = decoded.replace(/^[^\\/]+\//, '');
    } else if (decoded.startsWith('/')) {
      clean = decoded.replace(/^\/+/, '/');
    } else if (decoded.includes('/')) {
      clean = decoded.slice(decoded.indexOf('/'));
    } else {
      clean = decoded;
    }
  }
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.floor(max * 0.45))}…${clean.slice(-Math.floor(max * 0.48))}`;
}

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

async function readClipboard() {
  if (typeof window !== 'undefined' && window.devatlasDesktop?.readClipboard) {
    try {
      const res = await window.devatlasDesktop.readClipboard();
      if (res && typeof res.text === 'string' && res.text.length > 0) return res.text;
    } catch {}
  }
  if (navigator.clipboard?.readText) {
    return navigator.clipboard.readText().catch(() => '');
  }
  return '';
}

function base64PngToFile(base64) {
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], `clipboard-${Date.now()}.png`, { type: 'image/png' });
  } catch {
    return null;
  }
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
  const [linkTooltip, setLinkTooltip] = useState(null);
  const [linkModHeld, setLinkModHeld] = useState(false);
  const [ctxMenu, setCtxMenu] = useState(null);
  const stageRef = useRef(null);
  const hoveredLinkRef = useRef('');
  const openLinkRef = useRef(null);
  const revealLinkRef = useRef(null);
  const pasteFromClipboardRef = useRef(null);

  const allowImages = cliType !== 'shell';
  const canInsertImages = allowImages && live && !disabled;

  // 事件监听器在 useEffect([convId]) 内长期存活：用 ref 读取最新 props，
  // 避免为了同步 cliType / live / disabled 而重建 WebSocket 与 PTY。
  const convIdRef = useRef(convId);
  const liveRef = useRef(live);
  const allowImagesRef = useRef(allowImages);
  const canInsertImagesRef = useRef(canInsertImages);
  const disabledRef = useRef(disabled);
  const onNotifyRef = useRef(onNotify);
  // Keep translations available inside long-lived effects without rebuilding
  // the xterm instance / PTY socket whenever the language changes.
  const tRef = useRef(t);
  convIdRef.current = convId;
  liveRef.current = live;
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

    const showLinkTooltip = (event, target) => {
      hoveredLinkRef.current = String(target || '').trim();
      const stage = stageRef.current;
      if (!stage || !target) return;
      const rect = stage.getBoundingClientRect();
      const rawX = (event?.clientX ?? rect.left + 16) - rect.left;
      const rawY = (event?.clientY ?? rect.top + 16) - rect.top;
      const x = Math.max(8, Math.min(rect.width - 12, rawX));
      const y = Math.max(8, rawY - 34);
      setLinkTooltip({ x, y, target: formatLinkPreview(target) });
    };

    const hideLinkTooltip = () => {
      hoveredLinkRef.current = '';
      setLinkTooltip(null);
    };

    const openTerminalLink = (target) => {
      const value = String(target || '').trim();
      if (!value) return;
      api
        .openLink(value, convIdRef.current)
        .then((res) => {
          if (res?.openInPreview && res?.relPath) {
            window.dispatchEvent(
              new CustomEvent('devatlas:open-file', { detail: { relPath: res.relPath } })
            );
            return;
          }
          if (res?.forwarded) {
            const msg =
              getLang() === 'en'
                ? `Auto-forwarded remote :${res.forwarded.remotePort} → opened ${res.openedUrl}`
                : `已自动转发远端 :${res.forwarded.remotePort} 并在本地浏览器打开 ${res.openedUrl}`;
            onNotifyRef.current?.(msg, 'ok');
            return;
          }
          const label = res?.name || formatLinkPreview(value, 48);
          onNotifyRef.current?.(tRef.current('terminal.linkOpened', { target: label }), 'ok');
        })
        .catch((error) => {
          onNotifyRef.current?.(
            error?.message || tRef.current('terminal.linkOpenFailed', { target: formatLinkPreview(value, 48) }),
            'error',
          );
        });
    };

    const revealTerminalLink = (target) => {
      const value = String(target || '').trim();
      if (!value) return;
      api
        .revealLink(value, convIdRef.current)
        .then((res) => {
          const label = res?.name || formatLinkPreview(value, 48);
          onNotifyRef.current?.(tRef.current('terminal.linkRevealed', { target: label }), 'ok');
        })
        .catch((error) => {
          onNotifyRef.current?.(
            error?.message || tRef.current('terminal.linkOpenFailed', { target: formatLinkPreview(value, 48) }),
            'error',
          );
        });
    };

    openLinkRef.current = openTerminalLink;
    revealLinkRef.current = revealTerminalLink;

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
      linkHandler: {
        allowNonHttpProtocols: true,
        activate(event, text) {
          if (!isOpenLinkModifier(event)) return;
          event.preventDefault();
          hideLinkTooltip();
          openTerminalLink(text);
        },
        hover(event, text) {
          showLinkTooltip(event, text);
        },
        leave() {
          hideLinkTooltip();
        },
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(host);
    termRef.current = term;

    const linkProviderDisposable = term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        const logical = readWrappedLogicalLine(term.buffer.active, bufferLineNumber);
        if (!logical || !logical.text) {
          callback(undefined);
          return;
        }
        const { text, charMap } = logical;
        const links = [];
        TERMINAL_LINK_RE.lastIndex = 0;
        let match;
        while ((match = TERMINAL_LINK_RE.exec(text)) !== null) {
          const raw = match[0];
          const cleaned = trimLinkPunctuation(raw);
          if (!cleaned || isLikelyFalsePositiveLink(cleaned)) continue;
          const startIdx = match.index;
          const endIdx = startIdx + cleaned.length - 1;
          const startPos = charMap[startIdx];
          const endPos = charMap[endIdx];
          if (!startPos || !endPos) continue;
          // 仅返回覆盖当前请求行的链接，避免多行软换行被重复注册。
          if (bufferLineNumber < startPos.y || bufferLineNumber > endPos.y) continue;
          links.push({
            text: cleaned,
            range: {
              start: { x: startPos.x, y: startPos.y },
              end: { x: endPos.endX, y: endPos.y },
            },
            activate(event, linkText) {
              if (!isOpenLinkModifier(event)) return;
              event.preventDefault();
              hideLinkTooltip();
              openTerminalLink(linkText);
            },
            hover(event, linkText) {
              showLinkTooltip(event, linkText);
            },
            leave() {
              hideLinkTooltip();
            },
          });
        }
        callback(links.length ? links : undefined);
      },
    });

    const syncLinkMod = (event) => {
      setLinkModHeld(isOpenLinkModifier(event));
    };
    const clearLinkMod = () => {
      setLinkModHeld(false);
      hideLinkTooltip();
    };
    window.addEventListener('keydown', syncLinkMod);
    window.addEventListener('keyup', syncLinkMod);
    window.addEventListener('blur', clearLinkMod);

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
    let lastPasteAt = 0;
    let hasDraftInput = false;
    let draftLines = 1;
    let ctrlCClearedAt = 0;
    const markDraftFromText = (text) => {
      if (!text) return;
      hasDraftInput = true;
      const addedLines = (String(text).match(/\r?\n/g) || []).length;
      draftLines = Math.min(12, Math.max(draftLines, 1) + addedLines);
    };
    const markPasted = () => {
      const now = Date.now();
      if (now - lastPasteAt < 180) return false;
      lastPasteAt = now;
      return true;
    };

    // 统一剪贴板粘贴：优先使用 Electron 原生 clipboard（绕过 HTTP 权限与手势过期问题），
    // 再退回浏览器 Clipboard API；有截图/图片时优先按图片插入，否则按纯文本粘贴。
    const pasteFromClipboard = async () => {
      if (typeof window !== 'undefined' && window.devatlasDesktop?.readClipboard) {
        try {
          const res = await window.devatlasDesktop.readClipboard();
          if (res?.ok) {
            if (allowImagesRef.current && res.imagePngBase64 && !res.text) {
              const file = base64PngToFile(res.imagePngBase64);
              if (file && markPasted()) {
                const handled = await handleImageFilesRef.current?.([file]);
                if (handled) return true;
              }
            }
            if (res.text) {
              if (!markPasted()) return true;
              markDraftFromText(res.text);
              term.focus();
              term.paste(res.text);
              return true;
            }
            if (allowImagesRef.current && res.imagePngBase64) {
              const file = base64PngToFile(res.imagePngBase64);
              if (file && markPasted()) {
                const handled = await handleImageFilesRef.current?.([file]);
                if (handled) return true;
              }
            }
            return false;
          }
        } catch {}
      }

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
            if (!markPasted()) return true;
            const handled = await handleImageFilesRef.current?.([file]);
            if (handled) return true;
          } catch {
            continue;
          }
        }
        return false;
      };

      const foundImage = await tryImages();
      if (foundImage) return true;
      const text = await readClipboard();
      if (text && markPasted()) {
        markDraftFromText(text);
        term.focus();
        term.paste(text);
        return true;
      }
      return false;
    };
    pasteFromClipboardRef.current = pasteFromClipboard;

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
      // AI CLI 两段式 Ctrl+C 保护（非 Bash 终端且无选中复制时）：
      //  1) 屏蔽长按 repeat，防止按久一点连发多个 \x03 直接杀死 CLI；
      //  2) 输入框内有已键入/粘贴内容时，第一次 Ctrl+C 先清空输入框而不发退出信号；
      //  3) 清空后 380ms 内的快速连击（Ctrl+C Ctrl+C）吸收防误退，再来一次才真正发 \x03 中断/退出。
      const isCtrlC =
        event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'c' && !term.hasSelection();
      if (isCtrlC && allowImagesRef.current) {
        if (event.repeat) {
          event.preventDefault();
          return false;
        }
        const now = Date.now();
        if (hasDraftInput) {
          event.preventDefault();
          event.stopPropagation();
          const clearSeq =
            draftLines > 1
              ? `${'\x05\x15\x7f'.repeat(Math.min(draftLines - 1, 8))}\x05\x15`
              : '\x05\x15';
          send({ type: 'input', convId: convIdRef.current, data: clearSeq });
          hasDraftInput = false;
          draftLines = 1;
          ctrlCClearedAt = now;
          flashStatus(
            getLang() === 'en'
              ? 'Input cleared · Press Ctrl+C again to exit'
              : '已清空输入框 · 再按一次 Ctrl+C 退出',
          );
          return false;
        }
        if (ctrlCClearedAt && now - ctrlCClearedAt < 380) {
          event.preventDefault();
          event.stopPropagation();
          return false;
        }
      }
      const pasteShortcut =
        (mod && key === 'v') || (!IS_MAC && event.ctrlKey && event.shiftKey && key === 'v');
      if (pasteShortcut) {
        // Electron 桌面版直接同步调用主进程 clipboard，100% 不受权限/菜单吞键/手势过期影响。
        if (typeof window !== 'undefined' && window.devatlasDesktop?.readClipboard) {
          pasteHandled = true;
          event.preventDefault();
          event.stopPropagation();
          pasteFromClipboard();
          return false;
        }
        // 浏览器模式：放行原生 paste 事件，120ms 未触发时走 Clipboard API 兜底。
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
          if (!markPasted()) return;
          handleImageFilesRef.current?.(imageFiles);
          return;
        }
      }

      const text = event.clipboardData?.getData('text');
      if (!text) return;
      pasteHandled = true;
      event.preventDefault();
      event.stopPropagation();
      if (!markPasted()) return;
      markDraftFromText(text);
      term.focus();
      term.paste(text);
    };
    host.addEventListener('paste', onPaste, true);
    const stageEl = stageRef.current;
    if (stageEl && stageEl !== host) stageEl.addEventListener('paste', onPaste, true);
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
      if (allowImagesRef.current && typeof data === 'string' && data.length > 0) {
        if (data.startsWith('\x1b[200~')) {
          markDraftFromText(data.replace(/\x1b\[20[01]~/g, ''));
        } else if (data === '\r' || data === '\n' || data === '\x03' || data === '\x15') {
          hasDraftInput = false;
          draftLines = 1;
        } else if (!data.startsWith('\x1b') && /[^\x00-\x1f\x7f]/.test(data)) {
          markDraftFromText(data);
        }
      }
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
      linkProviderDisposable.dispose();
      dataDisposable.dispose();
      scrollDisposables.forEach((item) => item.dispose());
      host.removeEventListener('paste', onPaste, true);
      if (stageEl && stageEl !== host) stageEl.removeEventListener('paste', onPaste, true);
      pasteFromClipboardRef.current = null;
      window.removeEventListener('keydown', syncLinkMod);
      window.removeEventListener('keyup', syncLinkMod);
      window.removeEventListener('blur', clearLinkMod);
      resizeObserver.disconnect();
      window.removeEventListener('resize', scheduleFit);
      window.clearTimeout(reconnectTimer);
      window.clearTimeout(fitTimer);
      window.clearTimeout(focusTimer);
      setLinkTooltip(null);
      setLinkModHeld(false);
      setCtxMenu(null);
      hoveredLinkRef.current = '';
      openLinkRef.current = null;
      revealLinkRef.current = null;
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

  const hasDroppable = (dt) => {
    if (!dt) return false;
    const types = Array.from(dt.types || []);
    return hasFiles(dt) || types.includes('application/x-devatlas-path');
  };

  const quotePathForTerminal = (rawPath) => {
    const p = String(rawPath || '').trim();
    if (!p) return '';
    return /[\s"'()&;|<>]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p;
  };

  const insertDroppedPaths = useCallback((paths) => {
    const list = (Array.isArray(paths) ? paths : [paths])
      .map(quotePathForTerminal)
      .filter(Boolean);
    if (!list.length) return;
    const send = sendRef.current;
    if (!send || !liveRef.current || disabledRef.current) {
      notifyCannotInsert();
      return;
    }
    const text = `${list.join(' ')} `;
    send({ type: 'input', convId: convIdRef.current, data: text });
    termRef.current?.focus();
    flashStatus(
      list.length === 1
        ? getLang() === 'en'
          ? 'Inserted 1 file path'
          : '已插入 1 个文件路径'
        : getLang() === 'en'
          ? `Inserted ${list.length} file paths`
          : `已插入 ${list.length} 个文件路径`,
    );
  }, [flashStatus, notifyCannotInsert]);

  const handleDroppedGenericFiles = useCallback(
    async (fileList) => {
      if (!fileList || !fileList.length) return;
      if (!liveRef.current || disabledRef.current) {
        notifyCannotInsert();
        return;
      }
      const isRemote =
        typeof document !== 'undefined' &&
        document.documentElement.dataset.devatlasRemote === '1';
      const paths = [];
      for (const file of fileList) {
        const localPath =
          !isRemote && typeof window !== 'undefined'
            ? window.devatlasDesktop?.getPathForFile?.(file) || file.path || ''
            : '';
        if (localPath) {
          paths.push(localPath);
          continue;
        }
        // SSH remote mode or browser mode: upload file into workspace `.devatlas/dropped/`
        try {
          const uploaded = await api.uploadWorkspaceFile('.devatlas/dropped', file);
          if (uploaded?.relPath) paths.push(uploaded.relPath);
        } catch (err) {
          onNotifyRef.current?.(err?.message || `上传文件 ${file.name} 失败`, 'error');
        }
      }
      if (paths.length) insertDroppedPaths(paths);
    },
    [insertDroppedPaths, notifyCannotInsert],
  );

  const onStageDragEnter = (event) => {
    if (!hasDroppable(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    setDragOver(true);
  };

  const onStageDragOver = (event) => {
    if (!hasDroppable(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = liveRef.current && !disabledRef.current ? 'copy' : 'none';
  };

  const onStageDragLeave = (event) => {
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  };

  const onStageDrop = (event) => {
    if (!hasDroppable(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setDragOver(false);

    // 1. Internal drag from DevAtlas File Explorer -> insert workspace relative path
    const devatlasPath = event.dataTransfer?.getData('application/x-devatlas-path');
    if (devatlasPath) {
      insertDroppedPaths([devatlasPath]);
      return;
    }

    // 2. External OS files/folders -> images use image bubble (when AI CLI supports it),
    //    all other files (PDF / MD / code / folders / etc.) insert local path or upload to SSH remote!
    const dropped = Array.from(event.dataTransfer?.files || []);
    if (!dropped.length) return;
    const imageFiles = allowImagesRef.current ? dropped.filter(isImageFile) : [];
    const otherFiles = allowImagesRef.current ? dropped.filter((f) => !isImageFile(f)) : dropped;
    if (imageFiles.length > 0) {
      handleImageFiles(imageFiles);
    }
    if (otherFiles.length > 0) {
      handleDroppedGenericFiles(otherFiles);
    }
  };

  // 右键菜单关闭监听（点击空白处或按 Escape 自动收起）
  useEffect(() => {
    if (!ctxMenu) return undefined;
    const close = () => setCtxMenu(null);
    const onKey = (event) => {
      if (event.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const onHostContextMenu = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const hovered = hoveredLinkRef.current || '';
    const selection = (termRef.current?.getSelection?.() || '').trim();
    // 优先使用悬停命中的链接/路径；若未悬停链接但选中了单行短路径，也可直接作为目标。
    let target = hovered;
    if (!target && selection && !/[\r\n]/.test(selection) && selection.length <= 400) {
      TERMINAL_LINK_RE.lastIndex = 0;
      const m = TERMINAL_LINK_RE.exec(selection);
      if (m && !isLikelyFalsePositiveLink(trimLinkPunctuation(m[0]))) {
        target = trimLinkPunctuation(m[0]);
      }
    }
    const menuW = 228;
    const menuH = target ? 176 : 108;
    const x = Math.max(6, Math.min(rect.width - menuW - 6, event.clientX - rect.left));
    const y = Math.max(6, Math.min(rect.height - menuH - 6, event.clientY - rect.top));
    setLinkTooltip(null);
    setCtxMenu({
      x,
      y,
      target,
      isUrl: /^https?:\/\//i.test(target),
      selection,
    });
  };

  return (
    <div
      ref={stageRef}
      className={`terminal-stage${linkModHeld ? ' is-link-mod' : ''}`}
      onDragEnter={onStageDragEnter}
      onDragOver={onStageDragOver}
      onDragLeave={onStageDragLeave}
      onDrop={onStageDrop}
    >
      <div
        ref={hostRef}
        className="terminal-host"
        onMouseDown={(event) => {
          setCtxMenu(null);
          if (!isOpenLinkModifier(event)) termRef.current?.focus();
        }}
        onContextMenu={onHostContextMenu}
      />
      {linkTooltip && !ctxMenu && (
        <div
          className="terminal-link-tooltip"
          style={{ left: linkTooltip.x, top: linkTooltip.y }}
          aria-hidden="true"
        >
          <strong>{IS_MAC ? t('terminal.linkHintMac') : t('terminal.linkHintWin')}</strong>
          <span>{linkTooltip.target}</span>
        </div>
      )}
      {ctxMenu && (
        <div
          className="terminal-ctx-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {ctxMenu.target && (
            <>
              <div className="terminal-ctx-head" title={ctxMenu.target}>
                {formatLinkPreview(ctxMenu.target, 34)}
              </div>
              <button
                type="button"
                className="terminal-ctx-item is-accent"
                onClick={() => {
                  const target = ctxMenu.target;
                  setCtxMenu(null);
                  openLinkRef.current?.(target);
                }}
              >
                <span>↗ {ctxMenu.isUrl ? t('terminal.ctx.openUrl') : t('terminal.ctx.openDefault')}</span>
              </button>
              {!ctxMenu.isUrl && (
                <button
                  type="button"
                  className="terminal-ctx-item"
                  onClick={() => {
                    const target = ctxMenu.target;
                    setCtxMenu(null);
                    revealLinkRef.current?.(target);
                  }}
                >
                  <span>📂 {IS_MAC ? t('terminal.ctx.revealMac') : t('terminal.ctx.revealWin')}</span>
                </button>
              )}
              {ctxMenu.target && !/^https?:\/\//i.test(ctxMenu.target) && (
                <button
                  type="button"
                  className="terminal-ctx-item"
                  onClick={() => {
                    const raw = String(ctxMenu.target || '')
                      .replace(/#L?\d+(?:[-–]L?\d+)?$/i, '')
                      .replace(/(?<=.{2}):\d+(?::\d+)?$/, '')
                      .replace(/^\.\/+/, '');
                    setCtxMenu(null);
                    window.dispatchEvent(
                      new CustomEvent('devatlas:open-file', { detail: { relPath: raw } })
                    );
                  }}
                >
                  <span>👁 {isEn ? 'Preview / Edit in DevAtlas' : '在内置预览器中打开'}</span>
                </button>
              )}
              <button
                type="button"
                className="terminal-ctx-item"
                onClick={() => {
                  const target = ctxMenu.target;
                  setCtxMenu(null);
                  copyText(target).then((ok) => {
                    if (ok) onNotifyRef.current?.(t('terminal.ctx.copied'), 'ok');
                  });
                }}
              >
                <span>⎘ {t('terminal.ctx.copyPath')}</span>
              </button>
              <div className="terminal-ctx-sep" />
            </>
          )}
          {ctxMenu.selection && (
            <button
              type="button"
              className="terminal-ctx-item"
              onClick={() => {
                const text = ctxMenu.selection;
                setCtxMenu(null);
                copyText(text).then((ok) => {
                  if (ok) termRef.current?.clearSelection();
                });
              }}
            >
              <span>⎘ {t('terminal.ctx.copySelection')}</span>
            </button>
          )}
          <button
            type="button"
            className="terminal-ctx-item"
            onClick={() => {
              setCtxMenu(null);
              if (pasteFromClipboardRef.current) {
                pasteFromClipboardRef.current();
              } else {
                readClipboard().then((text) => {
                  if (text) {
                    termRef.current?.focus();
                    termRef.current?.paste(text);
                  }
                });
              }
            }}
          >
            <span>📋 {t('terminal.ctx.paste')}</span>
          </button>
          <button
            type="button"
            className="terminal-ctx-item"
            onClick={() => {
              setCtxMenu(null);
              api
                .openFolder(convIdRef.current)
                .then((res) => {
                  onNotifyRef.current?.(
                    t('terminal.linkRevealed', { target: res?.dir || '' }),
                    'ok',
                  );
                })
                .catch((error) => {
                  onNotifyRef.current?.(error?.message || '', 'error');
                });
            }}
          >
            <span>📁 {t('terminal.ctx.openWorkdir')}</span>
          </button>
        </div>
      )}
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
      {dragOver && (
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
              {live && !disabled
                ? isEn
                  ? 'Drop files or images to insert into chat'
                  : '松开插入文件 / 图片到当前对话'
                : disabled
                  ? t('imageBubble.terminalLocked')
                  : t('imageBubble.startTerminalFirst')}
            </strong>
            <span className="terminal-drop-sub">
              {isEn
                ? 'Any local file, folder, or Explorer item · pastes path without auto-sending'
                : '支持任意本地文件、文件夹、图片或左侧文件树拖入 · 仅粘贴路径不自动发送'}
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
