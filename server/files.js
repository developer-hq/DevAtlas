'use strict';

/**
 * DevAtlas File Explorer & Safe Preview Engine (Local + SSH Remote unified).
 *
 * Enforces strict size / entry-count / path-jail guardrails so opening large
 * repositories, huge logs, or big PDFs never freezes DevAtlas or blows up memory.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DEFAULT_LIMITS = {
  maxFileSizeKB: 2048,     // 2 MB default text/code/md/html read limit
  maxPreviewHeadKB: 200,   // 200 KB safe partial preview when exceeding maxFileSizeKB
  maxPdfSizeMB: 25,        // 25 MB default streaming PDF limit
  maxImageSizeMB: 15,      // 15 MB default image preview limit
  maxOpenTabs: 8,          // 8 concurrent open preview tabs (frontend LRU)
  maxMemoryMB: 32,         // 32 MB frontend text/cache budget
  maxTreeEntries: 400,     // 400 items per expanded folder
  maxSearchResults: 80,    // 80 search matches max
};

const HARD_CAPS = {
  maxFileSizeKB: 10240,
  maxPreviewHeadKB: 512,
  maxPdfSizeMB: 100,
  maxImageSizeMB: 50,
  maxOpenTabs: 20,
  maxMemoryMB: 128,
  maxTreeEntries: 1500,
  maxSearchResults: 200,
};

const DEFAULT_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.devatlas',
  '.next',
  '.nuxt',
  'dist',
  'build',
  'release',
  '__pycache__',
  '.venv',
  'venv',
  '.cache',
  'target',
]);

const MIME_BY_EXT = {
  '.pdf': 'application/pdf',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

const LANG_BY_EXT = {
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'jsx',
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.py': 'python',
  '.json': 'json',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.ps1': 'powershell',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.ini': 'ini',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.rb': 'ruby',
  '.php': 'php',
  '.sql': 'sql',
  '.xml': 'xml',
  '.svg': 'xml',
  '.vue': 'html',
  '.svelte': 'html',
  '.dockerfile': 'dockerfile',
  '.env': 'ini',
};

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg']);
const PDF_EXTS = new Set(['.pdf']);
const HTML_EXTS = new Set(['.html', '.htm']);
const MD_EXTS = new Set(['.md', '.markdown', '.mdx']);

function normalizeLimits(raw = {}) {
  const clamp = (val, def, min, max) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return def;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  return {
    maxFileSizeKB: clamp(raw.maxFileSizeKB, DEFAULT_LIMITS.maxFileSizeKB, 64, HARD_CAPS.maxFileSizeKB),
    maxPreviewHeadKB: clamp(raw.maxPreviewHeadKB, DEFAULT_LIMITS.maxPreviewHeadKB, 32, HARD_CAPS.maxPreviewHeadKB),
    maxPdfSizeMB: clamp(raw.maxPdfSizeMB, DEFAULT_LIMITS.maxPdfSizeMB, 1, HARD_CAPS.maxPdfSizeMB),
    maxImageSizeMB: clamp(raw.maxImageSizeMB, DEFAULT_LIMITS.maxImageSizeMB, 1, HARD_CAPS.maxImageSizeMB),
    maxOpenTabs: clamp(raw.maxOpenTabs, DEFAULT_LIMITS.maxOpenTabs, 2, HARD_CAPS.maxOpenTabs),
    maxMemoryMB: clamp(raw.maxMemoryMB, DEFAULT_LIMITS.maxMemoryMB, 4, HARD_CAPS.maxMemoryMB),
    maxTreeEntries: clamp(raw.maxTreeEntries, DEFAULT_LIMITS.maxTreeEntries, 50, HARD_CAPS.maxTreeEntries),
    maxSearchResults: clamp(raw.maxSearchResults, DEFAULT_LIMITS.maxSearchResults, 10, HARD_CAPS.maxSearchResults),
  };
}

function classifyFile(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  const base = path.basename(String(filePath || '')).toLowerCase();
  if (PDF_EXTS.has(ext)) return { ext, previewKind: 'pdf', language: 'pdf' };
  if (HTML_EXTS.has(ext)) return { ext, previewKind: 'html', language: 'html' };
  if (MD_EXTS.has(ext)) return { ext, previewKind: 'markdown', language: 'markdown' };
  if (IMAGE_EXTS.has(ext)) return { ext, previewKind: 'image', language: 'image' };
  if (base === 'dockerfile') return { ext, previewKind: 'code', language: 'dockerfile' };
  if (base === 'makefile') return { ext, previewKind: 'code', language: 'makefile' };
  return { ext, previewKind: 'code', language: LANG_BY_EXT[ext] || 'plaintext' };
}

function mimeForFile(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

/**
 * Resolve a relative (or root-contained absolute) path strictly inside `projectRoot`.
 * Rejects directory traversal (`..`) outside the workspace.
 */
function resolveSafePath(projectRoot, relOrAbs = '') {
  const root = path.resolve(String(projectRoot || ''));
  if (!root) throw Object.assign(new Error('工作区根目录未配置'), { status: 400 });
  const raw = String(relOrAbs || '').trim().replace(/^[\\/]+/, '');
  const full = raw ? path.resolve(root, raw) : root;
  const rel = path.relative(root, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw Object.assign(new Error('禁止访问工作区根目录以外的路径'), { status: 403 });
  }
  return {
    root,
    full,
    rel: rel.replace(/\\/g, '/'),
  };
}

function readGitStatusMap(projectRoot) {
  const map = new Map();
  try {
    if (!fs.existsSync(path.join(projectRoot, '.git'))) return map;
    const out = execFileSync('git', ['status', '--porcelain', '-uall'], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 2000,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    for (const line of out.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const code = line.slice(0, 2).trim() || 'M';
      let file = line.slice(3).trim();
      const arrow = file.indexOf(' -> ');
      if (arrow >= 0) file = file.slice(arrow + 4);
      file = file.replace(/^"|"$/g, '').replace(/\\/g, '/');
      const short = code.includes('?') ? '?' : code.includes('A') ? 'A' : code.includes('D') ? 'D' : 'M';
      map.set(file, short);
    }
  } catch {}
  return map;
}

function listTree(projectRoot, relPath = '', options = {}) {
  const limits = normalizeLimits(options.limits);
  const showHidden = Boolean(options.showHidden);
  const showIgnored = Boolean(options.showIgnored);
  const { root, full, rel } = resolveSafePath(projectRoot, relPath);

  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    throw Object.assign(new Error(`目录不存在：${rel || '.'}`), { status: 404 });
  }
  if (!stat.isDirectory()) {
    throw Object.assign(new Error(`路径不是目录：${rel}`), { status: 400 });
  }

  let dirents;
  try {
    dirents = fs.readdirSync(full, { withFileTypes: true });
  } catch (error) {
    throw Object.assign(new Error(`无法读取目录：${error.message}`), { status: 403 });
  }

  const gitMap = rel === '' ? readGitStatusMap(root) : new Map();
  const entries = [];
  let hiddenCount = 0;

  for (const dirent of dirents) {
    const name = dirent.name;
    if (!showHidden && name.startsWith('.') && name !== '.env' && name !== '.gitignore') {
      hiddenCount += 1;
      continue;
    }
    const childFull = path.join(full, name);
    let isDir = dirent.isDirectory();
    let size = 0;
    let mtimeMs = 0;
    try {
      const st = fs.statSync(childFull);
      isDir = st.isDirectory();
      size = isDir ? 0 : st.size;
      mtimeMs = st.mtimeMs;
    } catch {
      continue;
    }
    if (isDir && !showIgnored && DEFAULT_IGNORED_DIRS.has(name)) {
      hiddenCount += 1;
      continue;
    }
    const childRel = rel ? `${rel}/${name}` : name;
    const meta = isDir ? { ext: '', previewKind: 'dir', language: '' } : classifyFile(name);
    entries.push({
      name,
      relPath: childRel,
      isDir,
      size,
      mtimeMs,
      ext: meta.ext,
      previewKind: meta.previewKind,
      language: meta.language,
      gitStatus: gitMap.get(childRel) || '',
    });
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  const total = entries.length;
  const truncated = total > limits.maxTreeEntries;
  return {
    ok: true,
    relPath: rel,
    total,
    truncated,
    hiddenCount,
    maxEntries: limits.maxTreeEntries,
    entries: truncated ? entries.slice(0, limits.maxTreeEntries) : entries,
  };
}

function searchFiles(projectRoot, query = '', options = {}) {
  const limits = normalizeLimits(options.limits);
  const q = String(query || '').trim().toLowerCase();
  if (!q) return { ok: true, query: '', results: [], truncated: false };
  const root = path.resolve(String(projectRoot || ''));
  const showHidden = Boolean(options.showHidden);
  const results = [];
  const queue = [{ dir: root, rel: '', depth: 0 }];
  let visited = 0;
  const MAX_VISIT = 12000;
  const MAX_DEPTH = 8;
  let truncated = false;

  while (queue.length && visited < MAX_VISIT && results.length < limits.maxSearchResults) {
    const { dir, rel, depth } = queue.shift();
    let dirents;
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      visited += 1;
      if (visited >= MAX_VISIT) {
        truncated = true;
        break;
      }
      const name = dirent.name;
      if (!showHidden && name.startsWith('.')) continue;
      if (dirent.isDirectory() && DEFAULT_IGNORED_DIRS.has(name)) continue;
      const childRel = rel ? `${rel}/${name}` : name;
      if (childRel.toLowerCase().includes(q)) {
        const full = path.join(dir, name);
        let size = 0;
        let isDir = dirent.isDirectory();
        try {
          const st = fs.statSync(full);
          isDir = st.isDirectory();
          size = isDir ? 0 : st.size;
        } catch {}
        const meta = isDir ? { ext: '', previewKind: 'dir', language: '' } : classifyFile(name);
        results.push({
          name,
          relPath: childRel,
          isDir,
          size,
          ext: meta.ext,
          previewKind: meta.previewKind,
          language: meta.language,
        });
        if (results.length >= limits.maxSearchResults) {
          truncated = true;
          break;
        }
      }
      if (dirent.isDirectory() && depth < MAX_DEPTH) {
        queue.push({ dir: path.join(dir, name), rel: childRel, depth: depth + 1 });
      }
    }
  }

  return { ok: true, query: q, results, truncated };
}

function isLikelyBinary(buf) {
  const len = Math.min(buf.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < len; i += 1) {
    const b = buf[i];
    if (b === 0) return true;
    if (b < 7 || (b > 14 && b < 32)) suspicious += 1;
  }
  return len > 0 && suspicious / len > 0.3;
}

function readTextFile(projectRoot, relPath, options = {}) {
  const limits = normalizeLimits(options.limits);
  const headOnly = Boolean(options.headOnly);
  const { full, rel } = resolveSafePath(projectRoot, relPath);
  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    throw Object.assign(new Error(`文件不存在：${rel}`), { status: 404 });
  }
  if (!stat.isFile()) {
    throw Object.assign(new Error(`目标不是文件：${rel}`), { status: 400 });
  }

  const meta = classifyFile(full);
  if (meta.previewKind === 'pdf' || meta.previewKind === 'image') {
    const capBytes =
      meta.previewKind === 'pdf'
        ? limits.maxPdfSizeMB * 1024 * 1024
        : limits.maxImageSizeMB * 1024 * 1024;
    return {
      ok: true,
      relPath: rel,
      name: path.basename(full),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ext: meta.ext,
      previewKind: meta.previewKind,
      language: meta.language,
      tooLarge: stat.size > capBytes,
      truncated: false,
      binary: false,
      maxBytes: capBytes,
      content: '',
    };
  }

  const maxBytes = limits.maxFileSizeKB * 1024;
  const headBytes = limits.maxPreviewHeadKB * 1024;
  const tooLarge = stat.size > maxBytes;

  if (tooLarge && !headOnly) {
    return {
      ok: true,
      relPath: rel,
      name: path.basename(full),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ext: meta.ext,
      previewKind: meta.previewKind,
      language: meta.language,
      tooLarge: true,
      truncated: false,
      binary: false,
      maxBytes,
      headBytes,
      content: '',
    };
  }

  const readLen = tooLarge ? Math.min(stat.size, headBytes) : stat.size;
  const buffer = Buffer.alloc(readLen);
  const fd = fs.openSync(full, 'r');
  try {
    if (readLen > 0) fs.readSync(fd, buffer, 0, readLen, 0);
  } finally {
    fs.closeSync(fd);
  }

  if (meta.previewKind !== 'pdf' && meta.previewKind !== 'image' && isLikelyBinary(buffer)) {
    return {
      ok: true,
      relPath: rel,
      name: path.basename(full),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ext: meta.ext,
      previewKind: 'binary',
      language: 'binary',
      tooLarge: false,
      truncated: false,
      binary: true,
      maxBytes,
      content: '',
    };
  }

  return {
    ok: true,
    relPath: rel,
    name: path.basename(full),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ext: meta.ext,
    previewKind: meta.previewKind,
    language: meta.language,
    tooLarge: false,
    truncated: readLen < stat.size,
    binary: false,
    maxBytes,
    content: buffer.toString('utf8'),
  };
}

function statRawFile(projectRoot, relPath, options = {}) {
  const limits = normalizeLimits(options.limits);
  const download = Boolean(options.download);
  const { full, rel } = resolveSafePath(projectRoot, relPath);
  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    throw Object.assign(new Error(`文件不存在：${rel}`), { status: 404 });
  }
  if (!stat.isFile()) {
    throw Object.assign(new Error(`目标不是文件：${rel}`), { status: 400 });
  }
  const meta = classifyFile(full);
  const mime = mimeForFile(full);

  if (!download) {
    let capBytes = limits.maxFileSizeKB * 1024;
    if (meta.previewKind === 'pdf') capBytes = limits.maxPdfSizeMB * 1024 * 1024;
    else if (meta.previewKind === 'image') capBytes = limits.maxImageSizeMB * 1024 * 1024;
    if (stat.size > capBytes) {
      const capLabel = `${Math.round((capBytes / (1024 * 1024)) * 10) / 10} MB`;
      const sizeLabel = `${Math.round((stat.size / (1024 * 1024)) * 10) / 10} MB`;
      throw Object.assign(
        new Error(`文件体积（${sizeLabel}）超过预览上限（${capLabel}），请下载到本地查看或调高预览上限`),
        { status: 413, tooLarge: true, size: stat.size, maxBytes: capBytes }
      );
    }
  }

  return {
    full,
    rel,
    name: path.basename(full),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    mime,
    previewKind: meta.previewKind,
  };
}

function writeTextFile(projectRoot, relPath, content, options = {}) {
  const limits = normalizeLimits(options.limits);
  const { full, rel } = resolveSafePath(projectRoot, relPath);
  const text = typeof content === 'string' ? content : String(content ?? '');
  const buf = Buffer.from(text, 'utf8');
  if (buf.length > limits.maxFileSizeKB * 1024) {
    throw Object.assign(new Error(`保存内容超过大小上限（${limits.maxFileSizeKB} KB）`), { status: 413 });
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buf);
  const stat = fs.statSync(full);
  return { ok: true, relPath: rel, size: stat.size, mtimeMs: stat.mtimeMs };
}

function createEntry(projectRoot, parentRel = '', name = '', isDir = false) {
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName === '.' || cleanName === '..' || /[\\/:*?"<>|\x00-\x1f]/.test(cleanName)) {
    throw Object.assign(new Error('名称包含非法字符'), { status: 400 });
  }
  const relTarget = parentRel ? `${String(parentRel).replace(/\/+$/, '')}/${cleanName}` : cleanName;
  const { full, rel } = resolveSafePath(projectRoot, relTarget);
  if (fs.existsSync(full)) {
    throw Object.assign(new Error(`目标已存在：${cleanName}`), { status: 409 });
  }
  if (isDir) {
    fs.mkdirSync(full, { recursive: true });
  } else {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, '', 'utf8');
  }
  return { ok: true, relPath: rel, name: cleanName, isDir: Boolean(isDir) };
}

function renameEntry(projectRoot, oldRel, newName) {
  const cleanName = String(newName || '').trim();
  if (!cleanName || cleanName === '.' || cleanName === '..' || /[\\/:*?"<>|\x00-\x1f]/.test(cleanName)) {
    throw Object.assign(new Error('新名称包含非法字符'), { status: 400 });
  }
  const oldResolved = resolveSafePath(projectRoot, oldRel);
  if (!oldResolved.rel) throw Object.assign(new Error('不能重命名工作区根目录'), { status: 400 });
  if (!fs.existsSync(oldResolved.full)) throw Object.assign(new Error('源文件或目录不存在'), { status: 404 });
  const parentRel = path.posix.dirname(oldResolved.rel);
  const nextRel = parentRel === '.' ? cleanName : `${parentRel}/${cleanName}`;
  const nextResolved = resolveSafePath(projectRoot, nextRel);
  if (fs.existsSync(nextResolved.full)) throw Object.assign(new Error(`目标已存在：${cleanName}`), { status: 409 });
  fs.renameSync(oldResolved.full, nextResolved.full);
  return { ok: true, oldRelPath: oldResolved.rel, relPath: nextResolved.rel, name: cleanName };
}

function deleteEntry(projectRoot, relPath) {
  const { full, rel } = resolveSafePath(projectRoot, relPath);
  if (!rel) throw Object.assign(new Error('禁止删除工作区根目录'), { status: 400 });
  if (!fs.existsSync(full)) throw Object.assign(new Error('文件或目录不存在'), { status: 404 });
  fs.rmSync(full, { recursive: true, force: true });
  return { ok: true, relPath: rel };
}

function saveUploadedFile(projectRoot, dirRel = '', filename = '', buffer) {
  const cleanName = path.basename(String(filename || 'upload.bin').trim()).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  if (!cleanName) throw Object.assign(new Error('无效的文件名'), { status: 400 });
  const targetRel = dirRel ? `${String(dirRel).replace(/\/+$/, '')}/${cleanName}` : cleanName;
  const { full, rel } = resolveSafePath(projectRoot, targetRel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buffer);
  const stat = fs.statSync(full);
  return { ok: true, relPath: rel, name: cleanName, size: stat.size, mtimeMs: stat.mtimeMs };
}

module.exports = {
  DEFAULT_LIMITS,
  HARD_CAPS,
  normalizeLimits,
  classifyFile,
  mimeForFile,
  resolveSafePath,
  listTree,
  searchFiles,
  readTextFile,
  statRawFile,
  writeTextFile,
  createEntry,
  renameEntry,
  deleteEntry,
  saveUploadedFile,
};
