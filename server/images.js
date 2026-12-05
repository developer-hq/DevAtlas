const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

// 单张图片上限 20MB；上传文件默认保留 7 天，供会话重开后继续引用。
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

// convId / imageId 只允许 ASCII 安全字符，显式拒绝 `..` 与路径分隔符。
const SAFE_ID_RE = /^[A-Za-z0-9._-]+$/;
const FORMAT_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
};
const IMAGE_EXTS = new Set(Object.keys(FORMAT_BY_EXT));

function uploadsRoot() {
  return path.join(store.DATA_DIR, 'uploads');
}

function isSafeId(value) {
  const str = String(value == null ? '' : value);
  if (!str || str.length > 200) return false;
  if (str.includes('..')) return false;
  if (str.includes('/') || str.includes('\\')) return false;
  // `.` / `...` 会被解析成目录本身，视为非法。
  if (/^\.+$/.test(str)) return false;
  return SAFE_ID_RE.test(str);
}

function assertSafeId(value, label) {
  if (!isSafeId(value)) {
    throw new Error(`非法的${label || '标识'}`);
  }
  return String(value);
}

function bytesMatch(buffer, offset, bytes) {
  if (buffer.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) {
    if (buffer[offset + i] !== bytes[i]) return false;
  }
  return true;
}

/**
 * 通过 magic bytes 判断真实图片格式，返回 { ext, mime }；无法识别时返回 null。
 * 不信任文件名/Content-Type，避免伪装成 .png 的文本文件被写入磁盘。
 */
function detectImageFormat(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (bytesMatch(buffer, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (bytesMatch(buffer, 0, [0xff, 0xd8, 0xff])) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (
    bytesMatch(buffer, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    bytesMatch(buffer, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (
    buffer.length >= 12 &&
    bytesMatch(buffer, 0, [0x52, 0x49, 0x46, 0x46]) &&
    bytesMatch(buffer, 8, [0x57, 0x45, 0x42, 0x50])
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  if (bytesMatch(buffer, 0, [0x42, 0x4d])) {
    return { ext: 'bmp', mime: 'image/bmp' };
  }
  return null;
}

const UNSUPPORTED_ERROR = '不支持的图片格式，仅支持 PNG / JPG / GIF / WebP / BMP';

function mimeForFile(filename) {
  const ext = path.extname(String(filename || '')).slice(1).toLowerCase();
  return FORMAT_BY_EXT[ext] || 'application/octet-stream';
}

function sanitizeOriginalName(value) {
  const raw = String(value == null ? '' : value);
  const base = raw.split(/[\\/]/).pop() || '';
  // 去掉控制字符与首尾空白，限制长度；保留中文原名，仅用于展示。
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return cleaned;
}

function timestampForName(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function convDir(convId) {
  return path.join(uploadsRoot(), String(convId));
}

function toMetadata(convId, filename, stat, originalName) {
  return {
    id: filename,
    filename,
    originalName: originalName || filename,
    mime: mimeForFile(filename),
    size: stat ? stat.size : 0,
    createdAt: stat ? new Date(stat.mtimeMs).toISOString() : new Date().toISOString(),
    path: path.join(convDir(convId), filename),
  };
}

/**
 * 保存一张图片：校验大小与 magic bytes，写入 <DATA_DIR>/uploads/<convId>/。
 * 文件名使用纯 ASCII（img-YYYYMMDD-HHMMSS-xxxx.<ext>），imageId 即文件名，
 * 因此无需额外数据库记录，服务重启后仍可枚举。
 */
function saveImage(convId, buffer, { originalName } = {}) {
  const id = assertSafeId(convId, '对话 ID');
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('图片内容为空');
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('图片超过 20MB 大小限制');
  }
  const format = detectImageFormat(buffer);
  if (!format) {
    throw new Error(UNSUPPORTED_ERROR);
  }
  const dir = convDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const filename = `img-${timestampForName()}-${crypto.randomBytes(2).toString('hex')}.${format.ext}`;
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, buffer);
  const stat = fs.statSync(filePath);
  const safeOriginal = sanitizeOriginalName(originalName);
  return {
    id: filename,
    filename,
    originalName: safeOriginal || filename,
    path: filePath,
    mime: format.mime,
    size: stat.size,
    createdAt: new Date(stat.mtimeMs).toISOString(),
  };
}

/** 列出会话下所有可识别的图片，按 mtime 升序（旧 → 新）。 */
function listImages(convId) {
  if (!isSafeId(convId)) return [];
  const dir = convDir(convId);
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).slice(1).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) continue;
    if (!isSafeId(entry.name)) continue;
    const filePath = path.join(dir, entry.name);
    let stat = null;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    files.push({ name: entry.name, stat });
  }
  // 按 mtime 升序（旧 → 新），与粘贴顺序一致。
  files.sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs);
  return files.map((file) => toMetadata(convId, file.name, file.stat));
}

/** 安全解析单张图片路径；不存在或越界时返回 null。 */
function getImageFile(convId, imageId) {
  if (!isSafeId(convId) || !isSafeId(imageId)) return null;
  const dir = convDir(convId);
  const filePath = path.join(dir, imageId);
  const resolved = path.resolve(filePath);
  const resolvedDir = path.resolve(dir);
  // 双重保证：解析后的父目录必须正好是会话上传目录。
  if (path.dirname(resolved) !== resolvedDir) return null;
  let stat = null;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  return { filePath: resolved, mime: mimeForFile(imageId), size: stat.size };
}

/** 删除单张图片；目录清空后一并移除，返回是否真的删除成功。 */
function deleteImage(convId, imageId) {
  if (!isSafeId(convId) || !isSafeId(imageId)) return false;
  const dir = convDir(convId);
  const filePath = path.join(dir, imageId);
  let removed = false;
  try {
    fs.unlinkSync(filePath);
    removed = true;
  } catch {
    return false;
  }
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {}
  return removed;
}

/** 清理会话的全部上传文件（重置/删除对话时调用），永不抛错。 */
function cleanupConversation(convId) {
  if (!isSafeId(convId)) return false;
  try {
    fs.rmSync(convDir(convId), { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * 服务启动时的尽力清理：移除不再活跃会话的上传目录，以及超过 TTL 的旧文件。
 * 任何异常都会被吞掉，不影响启动流程。
 */
function sweepExpired(activeConvIds = new Set()) {
  const active = activeConvIds instanceof Set ? activeConvIds : new Set(activeConvIds || []);
  const root = uploadsRoot();
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const convId = entry.name;
    const dir = path.join(root, convId);
    if (!isSafeId(convId) || !active.has(convId)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
      continue;
    }
    // 活跃会话：仅清理超过 TTL 的旧上传文件。
    let files = [];
    try {
      files = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.isFile()) continue;
      const filePath = path.join(dir, file.name);
      try {
        const stat = fs.statSync(filePath);
        if (now - stat.mtimeMs > TTL_MS) fs.unlinkSync(filePath);
      } catch {}
    }
  }
}

module.exports = {
  MAX_IMAGE_BYTES,
  TTL_MS,
  detectImageFormat,
  saveImage,
  listImages,
  getImageFile,
  deleteImage,
  cleanupConversation,
  sweepExpired,
};
