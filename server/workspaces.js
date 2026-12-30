'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { APP_ROOT, isElectronRuntime } = require('./runtime-paths');

const WORKSPACE_COLORS = ['#e8b45f', '#6fcf97', '#6aa9f0', '#b79bf0', '#e07a8b', '#56ccf2'];
const GITIGNORE_CONTENT = 'state.json\nlogs/\ncontext/\nworkdocs/\nuploads/\na2a/\nboard.json\n';

function getHomeDir() {
  return process.env.DEVATLAS_HOME
    ? path.resolve(process.env.DEVATLAS_HOME)
    : path.join(os.homedir(), '.devatlas');
}

function getRegistryFile() {
  return path.join(getHomeDir(), 'workspaces.json');
}

function getDaemonFile() {
  return path.join(getHomeDir(), 'daemon.json');
}

function getDefaultWorkspaceRoot() {
  return path.join(getHomeDir(), 'default-workspace');
}

function pathKey(target) {
  const resolved = path.resolve(String(target || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isDir(target) {
  try {
    return Boolean(target) && fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target) {
  try {
    return Boolean(target) && fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, payload, 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.writeFileSync(filePath, payload, 'utf8');
    try {
      fs.unlinkSync(tmp);
    } catch {}
  }
}

function copyDirRecursive(src, dst) {
  if (!isDir(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  if (typeof fs.cpSync === 'function') {
    fs.cpSync(src, dst, { recursive: true, force: true });
    return;
  }
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

function readGitBranch(rootDir) {
  if (!isDir(rootDir)) return '';
  const dotGit = path.join(rootDir, '.git');
  let headFile = '';
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) {
      headFile = path.join(dotGit, 'HEAD');
    } else if (stat.isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8').trim();
      const match = content.match(/^gitdir:\s*(.+)$/i);
      if (match && match[1]) {
        headFile = path.resolve(rootDir, match[1].trim(), 'HEAD');
      }
    }
  } catch {
    return '';
  }
  if (!headFile || !isFile(headFile)) return '';
  try {
    const head = fs.readFileSync(headFile, 'utf8').trim();
    if (!head) return '';
    if (head.startsWith('ref:')) {
      return head.replace(/^ref:\s*/, '').replace(/^refs\/heads\//, '').trim();
    }
    return head.slice(0, 7);
  } catch {
    return '';
  }
}

function readStateStats(dataDir) {
  const stateFile = path.join(dataDir, 'state.json');
  if (!isFile(stateFile)) {
    return { nodeCount: 0, convCount: 0, avgPercent: 0 };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const nodes = Array.isArray(raw?.nodes) ? raw.nodes : [];
    let convCount = 0;
    let percentSum = 0;
    for (const node of nodes) {
      const convs = Array.isArray(node?.conversations) ? node.conversations : [];
      convCount += convs.length;
      const pct = Number(node?.taskCard?.percent);
      if (Number.isFinite(pct)) percentSum += Math.max(0, Math.min(100, pct));
    }
    const avgPercent = nodes.length ? Math.round(percentSum / nodes.length) : 0;
    return { nodeCount: nodes.length, convCount, avgPercent };
  } catch {
    return { nodeCount: 0, convCount: 0, avgPercent: 0 };
  }
}

/**
 * Ensure `<root>/.devatlas/` exists and handle seamless legacy migrations:
 *  1) `<root>/.hq-sde` -> `<root>/.devatlas`
 *  2) DevAtlas app repo `<root>/data/{state.json,workdocs,context,uploads}` -> `<root>/.devatlas/`
 */
function ensureWorkspaceStorage(rootDir, { dataDir = null, name = '' } = {}) {
  const root = path.resolve(String(rootDir));
  if (!isDir(root)) {
    throw new Error(`工作区目录不存在：${root}`);
  }
  const targetDataDir = dataDir ? path.resolve(String(dataDir)) : path.join(root, '.devatlas');
  const isDefaultDotDir = pathKey(targetDataDir) === pathKey(path.join(root, '.devatlas'));

  let migratedFrom = null;
  const existedBefore = isDir(targetDataDir);

  // 1) Legacy `.hq-sde` -> `.devatlas`
  if (isDefaultDotDir) {
    const legacyDir = path.join(root, '.hq-sde');
    if (isDir(legacyDir) && !fs.existsSync(targetDataDir)) {
      try {
        fs.renameSync(legacyDir, targetDataDir);
        migratedFrom = legacyDir;
        console.log(`[workspaces] migrated legacy ${legacyDir} -> ${targetDataDir}`);
      } catch (error) {
        try {
          copyDirRecursive(legacyDir, targetDataDir);
          migratedFrom = legacyDir;
          console.log(`[workspaces] copied legacy ${legacyDir} -> ${targetDataDir}`);
        } catch (copyErr) {
          console.warn('[workspaces] legacy .hq-sde migration failed:', copyErr.message);
        }
      }
    }
  }

  fs.mkdirSync(targetDataDir, { recursive: true });

  // 2) Legacy DevAtlas repo `data/` -> `.devatlas/`
  const isAppRepo =
    !APP_ROOT.includes('app.asar') && pathKey(root) === pathKey(APP_ROOT);
  const targetStateFile = path.join(targetDataDir, 'state.json');
  if (isAppRepo && isDefaultDotDir && !isFile(targetStateFile)) {
    const legacyRepoData = path.join(root, 'data');
    const legacyStateFile = path.join(legacyRepoData, 'state.json');
    if (isFile(legacyStateFile)) {
      try {
        fs.copyFileSync(legacyStateFile, targetStateFile);
        for (const sub of ['workdocs', 'context', 'uploads']) {
          const srcSub = path.join(legacyRepoData, sub);
          const dstSub = path.join(targetDataDir, sub);
          if (isDir(srcSub) && !fs.existsSync(dstSub)) {
            copyDirRecursive(srcSub, dstSub);
          }
        }
        migratedFrom = legacyRepoData;
        console.log(`[workspaces] migrated legacy repo data/ -> ${targetDataDir}`);
      } catch (error) {
        console.warn('[workspaces] legacy repo data/ migration failed:', error.message);
      }
    }
  }

  // Ensure standard metadata files
  const boardFile = path.join(targetDataDir, 'board.json');
  if (!isFile(boardFile)) {
    const board = {
      name: String(name || '').trim() || path.basename(root),
      root,
      createdAt: new Date().toISOString(),
      version: 1,
    };
    try {
      atomicWriteJson(boardFile, board);
    } catch {}
  }

  const gitignoreFile = path.join(targetDataDir, '.gitignore');
  if (!isFile(gitignoreFile)) {
    try {
      fs.writeFileSync(gitignoreFile, GITIGNORE_CONTENT, 'utf8');
    } catch {}
  }

  return { dataDir: targetDataDir, created: !existedBefore, migratedFrom };
}

// ---------------- Registry Persistence ----------------

function sshWorkspaceKey(ssh = {}) {
  const host = String(ssh.host || ssh.hostName || '').trim().toLowerCase();
  const remoteRoot = String(ssh.remoteRoot || '/').trim().replace(/\/+$/, '') || '/';
  return `ssh://${host}${remoteRoot.startsWith('/') ? '' : '/'}${remoteRoot}`;
}

function normalizeSshMeta(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const host = String(raw.host || raw.alias || raw.hostName || '').trim();
  if (!host) return null;
  const remoteRoot = String(raw.remoteRoot || raw.root || '~').trim() || '~';
  return {
    host,
    hostName: String(raw.hostName || host).trim(),
    user: String(raw.user || '').trim(),
    port: Number(raw.port) > 0 && Number(raw.port) <= 65535 ? Math.round(Number(raw.port)) : 22,
    identityFile: String(raw.identityFile || '').trim(),
    proxyJump: String(raw.proxyJump || '').trim(),
    remoteRoot,
  };
}

function normalizeWorkspaceEntry(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const now = new Date().toISOString();
  const isSsh = raw.kind === 'ssh' || Boolean(raw.ssh && typeof raw.ssh === 'object');
  if (isSsh) {
    const ssh = normalizeSshMeta(raw.ssh || { host: raw.host, remoteRoot: raw.remoteRoot });
    if (!ssh) return null;
    const displayRoot = `ssh://${ssh.host}:${ssh.remoteRoot}`;
    const baseName = ssh.remoteRoot.split('/').filter(Boolean).pop() || ssh.host;
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : crypto.randomUUID(),
      kind: 'ssh',
      name: String(raw.name || '').trim() || `${baseName} (${ssh.host})`,
      root: displayRoot,
      dataDir: '',
      ssh,
      description: typeof raw.description === 'string' ? raw.description.slice(0, 400) : '',
      color:
        typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color)
          ? raw.color
          : WORKSPACE_COLORS[index % WORKSPACE_COLORS.length],
      pinned: Boolean(raw.pinned),
      createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : now,
      lastOpenedAt: typeof raw.lastOpenedAt === 'string' && raw.lastOpenedAt ? raw.lastOpenedAt : now,
    };
  }
  if (!raw.root) return null;
  const root = path.resolve(String(raw.root));
  const dataDir = raw.dataDir ? path.resolve(String(raw.dataDir)) : path.join(root, '.devatlas');
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : crypto.randomUUID(),
    kind: 'local',
    name: String(raw.name || '').trim() || path.basename(root) || root,
    root,
    dataDir,
    description: typeof raw.description === 'string' ? raw.description.slice(0, 400) : '',
    color:
      typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color)
        ? raw.color
        : WORKSPACE_COLORS[index % WORKSPACE_COLORS.length],
    pinned: Boolean(raw.pinned),
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : now,
    lastOpenedAt: typeof raw.lastOpenedAt === 'string' && raw.lastOpenedAt ? raw.lastOpenedAt : now,
  };
}

function readRegistry() {
  const file = getRegistryFile();
  if (!isFile(file)) {
    return { version: 1, activeWorkspaceId: null, workspaces: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rawList = Array.isArray(parsed?.workspaces) ? parsed.workspaces : [];
    const seenRoots = new Set();
    const workspaces = [];
    for (let i = 0; i < rawList.length; i += 1) {
      const entry = normalizeWorkspaceEntry(rawList[i], i);
      if (!entry) continue;
      // Auto-prune temporary test directories from OS Temp/tmp so they never pollute the user's switcher
      const isIsolatedTestHome = /[\\/](?:temp|tmp)[\\/]devatlas-/i.test(getHomeDir());
      if (
        !isIsolatedTestHome &&
        entry.kind !== 'ssh' &&
        /[\\/](?:temp|tmp)[\\/]devatlas-/i.test(entry.root)
      ) {
        continue;
      }
      const key = entry.kind === 'ssh' ? sshWorkspaceKey(entry.ssh) : pathKey(entry.root);
      if (seenRoots.has(key)) continue;
      seenRoots.add(key);
      workspaces.push(entry);
    }
    let activeWorkspaceId =
      typeof parsed?.activeWorkspaceId === 'string' && parsed.activeWorkspaceId.trim()
        ? parsed.activeWorkspaceId.trim()
        : null;
    if (activeWorkspaceId && !workspaces.some((w) => w.id === activeWorkspaceId)) {
      activeWorkspaceId = workspaces[0]?.id || null;
    }
    return { version: 1, activeWorkspaceId, workspaces };
  } catch {
    return { version: 1, activeWorkspaceId: null, workspaces: [] };
  }
}

function writeRegistry(registry) {
  const file = getRegistryFile();
  atomicWriteJson(file, {
    version: 1,
    activeWorkspaceId: registry.activeWorkspaceId || null,
    workspaces: Array.isArray(registry.workspaces) ? registry.workspaces : [],
  });
}

function summarizeWorkspace(entry, activeId) {
  if (entry.kind === 'ssh') {
    return {
      ...entry,
      exists: true,
      hasDotDevatlas: true,
      nodeCount: 0,
      convCount: 0,
      avgPercent: 0,
      gitBranch: '',
      active: entry.id === activeId,
    };
  }
  const exists = isDir(entry.root);
  const hasDotDevatlas = isDir(entry.dataDir);
  const stats = hasDotDevatlas
    ? readStateStats(entry.dataDir)
    : { nodeCount: 0, convCount: 0, avgPercent: 0 };
  const gitBranch = exists ? readGitBranch(entry.root) : '';
  return {
    ...entry,
    exists,
    hasDotDevatlas,
    nodeCount: stats.nodeCount,
    convCount: stats.convCount,
    avgPercent: stats.avgPercent,
    gitBranch,
    active: entry.id === activeId,
  };
}

function listWorkspaces() {
  const reg = readRegistry();
  const list = reg.workspaces.map((entry) => summarizeWorkspace(entry, reg.activeWorkspaceId));
  list.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const at = Date.parse(a.lastOpenedAt || a.createdAt || '') || 0;
    const bt = Date.parse(b.lastOpenedAt || b.createdAt || '') || 0;
    return bt - at;
  });
  return list;
}

function getWorkspace(id) {
  const reg = readRegistry();
  const found = reg.workspaces.find((w) => w.id === id) || null;
  return found ? summarizeWorkspace(found, reg.activeWorkspaceId) : null;
}

function getActiveWorkspace() {
  const reg = readRegistry();
  if (!reg.activeWorkspaceId) return null;
  const found = reg.workspaces.find((w) => w.id === reg.activeWorkspaceId) || null;
  return found ? summarizeWorkspace(found, reg.activeWorkspaceId) : null;
}

function openOrRegisterWorkspace({
  root,
  dataDir = null,
  name = '',
  description = '',
  color = '',
  activate = true,
  createDir = false,
  createIfMissing = false,
  initTemplate = 'starter',
} = {}) {
  if (!root || typeof root !== 'string') {
    throw new Error('缺少工作区目录路径');
  }
  const resolvedRoot = path.resolve(root.trim());
  const dirExisted = isDir(resolvedRoot);
  if ((createDir || createIfMissing) && !fs.existsSync(resolvedRoot)) {
    fs.mkdirSync(resolvedRoot, { recursive: true });
  }
  if (!isDir(resolvedRoot)) {
    throw new Error(`工作区目录不存在：${resolvedRoot}`);
  }

  const ensured = ensureWorkspaceStorage(resolvedRoot, { dataDir, name });
  const resolvedDataDir = ensured.dataDir;

  // If user requested an 'empty' template and state.json doesn't exist yet,
  // initialize an empty board state so store.init() won't populate starter cards.
  const stateFile = path.join(resolvedDataDir, 'state.json');
  if (initTemplate === 'empty' && !isFile(stateFile)) {
    atomicWriteJson(stateFile, {
      version: 1,
      project: {
        name: String(name || '').trim() || path.basename(resolvedRoot) || resolvedRoot,
        root: resolvedRoot,
        dataDir: resolvedDataDir,
        pinnedSkills: [],
      },
      nodes: [],
      edges: [],
      convLinks: [],
      todos: [],
      todoGroups: [],
      timelineRuns: [],
    });
  }

  const reg = readRegistry();
  const key = pathKey(resolvedRoot);
  const now = new Date().toISOString();
  let entry = reg.workspaces.find((w) => pathKey(w.root) === key);

  if (entry) {
    entry.dataDir = resolvedDataDir;
    if (name && String(name).trim()) entry.name = String(name).trim().slice(0, 80);
    if (description) entry.description = String(description).slice(0, 400);
    if (color && /^#[0-9a-f]{6}$/i.test(color)) entry.color = color;
    entry.lastOpenedAt = now;
  } else {
    entry = normalizeWorkspaceEntry(
      {
        id: crypto.randomUUID(),
        name: String(name || '').trim() || path.basename(resolvedRoot) || resolvedRoot,
        root: resolvedRoot,
        dataDir: resolvedDataDir,
        description: String(description || '').slice(0, 400),
        color:
          color && /^#[0-9a-f]{6}$/i.test(color)
            ? color
            : WORKSPACE_COLORS[reg.workspaces.length % WORKSPACE_COLORS.length],
        pinned: false,
        createdAt: now,
        lastOpenedAt: now,
      },
      reg.workspaces.length
    );
    reg.workspaces.push(entry);
  }

  if (activate) {
    reg.activeWorkspaceId = entry.id;
  }
  writeRegistry(reg);
  const summary = summarizeWorkspace(entry, reg.activeWorkspaceId);
  summary._created = !dirExisted || ensured.created;
  summary._migratedFrom = ensured.migratedFrom;
  return summary;
}

function openOrRegisterSshWorkspace({
  host,
  hostName = '',
  user = '',
  port = 22,
  identityFile = '',
  proxyJump = '',
  remoteRoot = '~',
  name = '',
  description = '',
  color = '',
  activate = true,
} = {}) {
  const ssh = normalizeSshMeta({ host, hostName, user, port, identityFile, proxyJump, remoteRoot });
  if (!ssh) throw new Error('缺少有效的 SSH 主机信息');
  const reg = readRegistry();
  const key = sshWorkspaceKey(ssh);
  const now = new Date().toISOString();
  let entry = reg.workspaces.find((w) => w.kind === 'ssh' && sshWorkspaceKey(w.ssh) === key);

  if (entry) {
    entry.ssh = ssh;
    entry.root = `ssh://${ssh.host}:${ssh.remoteRoot}`;
    if (name && String(name).trim()) entry.name = String(name).trim().slice(0, 80);
    if (description) entry.description = String(description).slice(0, 400);
    if (color && /^#[0-9a-f]{6}$/i.test(color)) entry.color = color;
    entry.lastOpenedAt = now;
  } else {
    entry = normalizeWorkspaceEntry(
      {
        id: crypto.randomUUID(),
        kind: 'ssh',
        name,
        ssh,
        description,
        color: color || '#56ccf2',
        pinned: false,
        createdAt: now,
        lastOpenedAt: now,
      },
      reg.workspaces.length
    );
    reg.workspaces.push(entry);
  }
  if (activate) reg.activeWorkspaceId = entry.id;
  writeRegistry(reg);
  return summarizeWorkspace(entry, reg.activeWorkspaceId);
}

function activateWorkspace(id) {
  const reg = readRegistry();
  const entry = reg.workspaces.find((w) => w.id === id);
  if (!entry) return null;
  if (entry.kind === 'ssh') {
    entry.lastOpenedAt = new Date().toISOString();
    reg.activeWorkspaceId = entry.id;
    writeRegistry(reg);
    return summarizeWorkspace(entry, reg.activeWorkspaceId);
  }
  if (!isDir(entry.root)) {
    throw new Error(`工作区目录不存在：${entry.root}`);
  }
  const ensured = ensureWorkspaceStorage(entry.root, {
    dataDir: entry.dataDir,
    name: entry.name,
  });
  entry.dataDir = ensured.dataDir;
  entry.lastOpenedAt = new Date().toISOString();
  reg.activeWorkspaceId = entry.id;
  writeRegistry(reg);
  return summarizeWorkspace(entry, reg.activeWorkspaceId);
}

function updateWorkspace(id, patch = {}) {
  const reg = readRegistry();
  const entry = reg.workspaces.find((w) => w.id === id);
  if (!entry) return null;
  if (patch.name !== undefined) {
    const trimmed = String(patch.name || '').trim().slice(0, 80);
    if (trimmed) entry.name = trimmed;
  }
  if (patch.description !== undefined) {
    entry.description = String(patch.description || '').slice(0, 400);
  }
  if (patch.color !== undefined && /^#[0-9a-f]{6}$/i.test(String(patch.color))) {
    entry.color = String(patch.color);
  }
  if (patch.pinned !== undefined) {
    entry.pinned = Boolean(patch.pinned);
  }
  writeRegistry(reg);
  return summarizeWorkspace(entry, reg.activeWorkspaceId);
}

function removeWorkspace(id, { deleteData = false } = {}) {
  const reg = readRegistry();
  const idx = reg.workspaces.findIndex((w) => w.id === id);
  if (idx < 0) return { ok: false, status: 404, error: '工作区不存在' };
  const entry = reg.workspaces[idx];
  const isActive = reg.activeWorkspaceId === entry.id;

  if (deleteData && isActive) {
    return {
      ok: false,
      status: 409,
      error: '无法删除当前活跃工作区的 .devatlas 数据目录，请先切换到其他工作区',
    };
  }

  let deletedData = false;
  if (deleteData && entry.dataDir && isDir(entry.dataDir)) {
    try {
      fs.rmSync(entry.dataDir, { recursive: true, force: true });
      deletedData = true;
    } catch (error) {
      return {
        ok: false,
        status: 500,
        error: `删除工作区数据失败：${error.message}`,
      };
    }
  }

  reg.workspaces.splice(idx, 1);
  if (isActive) {
    reg.activeWorkspaceId = reg.workspaces[0]?.id || null;
  }
  writeRegistry(reg);
  return {
    ok: true,
    removed: entry,
    deletedData,
    activeWorkspaceId: reg.activeWorkspaceId,
  };
}

/**
 * Resolve which workspace DevAtlas should open on startup.
 */
function resolveStartupWorkspace({ initialRoot = null, isDesktop = false } = {}) {
  const explicitRoot = initialRoot || process.env.DEVATLAS_PROJECT || '';
  if (explicitRoot) {
    const resolved = path.resolve(String(explicitRoot));
    if (isDir(resolved)) {
      const explicitData = process.env.DEVATLAS_DATA
        ? path.resolve(process.env.DEVATLAS_DATA)
        : null;
      return openOrRegisterWorkspace({
        root: resolved,
        dataDir: explicitData,
        activate: true,
      });
    }
  }

  // 1) Active workspace from registry if its local directory exists
  const reg = readRegistry();
  if (reg.activeWorkspaceId) {
    const active = reg.workspaces.find((w) => w.id === reg.activeWorkspaceId);
    if (active && active.kind !== 'ssh' && isDir(active.root)) {
      return activateWorkspace(active.id);
    }
  }
  const defaultRootKey = pathKey(getDefaultWorkspaceRoot());
  const localCandidates = reg.workspaces
    .filter((w) => w && w.kind !== 'ssh' && isDir(w.root))
    .sort((a, b) => {
      const aIsDefault = pathKey(a.root) === defaultRootKey ? 1 : 0;
      const bIsDefault = pathKey(b.root) === defaultRootKey ? 1 : 0;
      if (aIsDefault !== bIsDefault) return aIsDefault - bIsDefault;
      const at = Date.parse(a.lastOpenedAt || a.createdAt || '') || 0;
      const bt = Date.parse(b.lastOpenedAt || b.createdAt || '') || 0;
      return bt - at;
    });
  if (localCandidates.length > 0) {
    return activateWorkspace(localCandidates[0].id);
  }

  // 2) Non-desktop dev mode from repo root if repo has .devatlas or data/state.json
  const runningInDesktop = Boolean(isDesktop) || isElectronRuntime();
  const repoNotAsar = !APP_ROOT.includes('app.asar') && isDir(APP_ROOT);
  if (
    !runningInDesktop &&
    repoNotAsar &&
    (isDir(path.join(APP_ROOT, '.devatlas')) || isFile(path.join(APP_ROOT, 'data', 'state.json')))
  ) {
    return openOrRegisterWorkspace({
      root: APP_ROOT,
      activate: true,
    });
  }

  // 3) Fallback: create & open ~/.devatlas/default-workspace
  const defaultRoot = getDefaultWorkspaceRoot();
  return openOrRegisterWorkspace({
    root: defaultRoot,
    name: 'Default Workspace',
    activate: true,
    createDir: true,
  });
}

// ---------------- Migration / Template Copy ----------------

function buildTemplateState(sourceState, targetRoot, targetName) {
  const cloned = JSON.parse(JSON.stringify(sourceState || {}));
  cloned.version = 1;
  cloned.project = {
    ...(cloned.project || {}),
    root: targetRoot,
    name: targetName,
    pinnedSkills: Array.isArray(cloned.project?.pinnedSkills) ? cloned.project.pinnedSkills : [],
  };

  if (Array.isArray(cloned.nodes)) {
    cloned.nodes = cloned.nodes.map((node) => ({
      ...node,
      conversations: Array.isArray(node.conversations)
        ? node.conversations.map((conv) => ({
            ...conv,
            sessionId: conv.cliType === 'claude' || !conv.cliType ? crypto.randomUUID() : '',
            status: 'idle',
            startedBefore: false,
            lastExitCode: null,
            lastActiveAt: null,
            startedAt: null,
            firstPrompt: '',
            autoTitleAt: null,
            summary: '',
            summaryAt: null,
            summaryState: '',
            summaryError: '',
            firstMessage: '',
            firstMessageSource: '',
            firstMessageAt: null,
          }))
        : [],
    }));
  }

  if (Array.isArray(cloned.convLinks)) {
    cloned.convLinks = cloned.convLinks.map((link) => ({
      ...link,
      status: 'draft',
      deliveredAt: null,
      verifiedAt: null,
      flowState: 'idle',
      flowFireCount: 0,
      flowMaxFires: 1,
      flowTriggeredAt: null,
      flowDeliveredAt: null,
      flowCompletedAt: null,
      flowMeta: null,
    }));
  }

  cloned.timelineRuns = [];
  return cloned;
}

function migrateWorkspace({
  sourceRoot = null,
  targetRoot,
  name = '',
  description = '',
  color = '',
  mode = 'template',
  includeWorkdocs = true,
  createDir = true,
} = {}) {
  if (!targetRoot || typeof targetRoot !== 'string') {
    throw new Error('缺少目标工作区目录 targetRoot');
  }
  const activeWs = getActiveWorkspace();
  const resolvedSourceRoot = sourceRoot
    ? path.resolve(String(sourceRoot).trim())
    : activeWs?.root || '';
  if (!resolvedSourceRoot || !isDir(resolvedSourceRoot)) {
    throw new Error('源工作区目录不存在');
  }

  const resolvedTargetRoot = path.resolve(targetRoot.trim());
  if (pathKey(resolvedSourceRoot) === pathKey(resolvedTargetRoot)) {
    throw new Error('目标目录不能与源工作区目录相同');
  }

  if (createDir && !fs.existsSync(resolvedTargetRoot)) {
    fs.mkdirSync(resolvedTargetRoot, { recursive: true });
  }
  if (!isDir(resolvedTargetRoot)) {
    throw new Error(`目标目录不存在：${resolvedTargetRoot}`);
  }

  // Locate source data dir
  const reg = readRegistry();
  const regSource = reg.workspaces.find((w) => pathKey(w.root) === pathKey(resolvedSourceRoot));
  let sourceDataDir = regSource?.dataDir || path.join(resolvedSourceRoot, '.devatlas');
  if (!isFile(path.join(sourceDataDir, 'state.json'))) {
    const legacyRepoData = path.join(resolvedSourceRoot, 'data');
    if (isFile(path.join(legacyRepoData, 'state.json'))) {
      sourceDataDir = legacyRepoData;
    }
  }

  const targetName = String(name || '').trim() || path.basename(resolvedTargetRoot);
  const ensuredTarget = ensureWorkspaceStorage(resolvedTargetRoot, { name: targetName });
  const targetDataDir = ensuredTarget.dataDir;
  const normalizedMode = mode === 'full' ? 'full' : 'template';
  const migratedFiles = [];

  const sourceStateFile = path.join(sourceDataDir, 'state.json');
  const targetStateFile = path.join(targetDataDir, 'state.json');

  if (isFile(sourceStateFile)) {
    const rawState = JSON.parse(fs.readFileSync(sourceStateFile, 'utf8'));
    if (normalizedMode === 'template') {
      const nextState = buildTemplateState(rawState, resolvedTargetRoot, targetName);
      atomicWriteJson(targetStateFile, nextState);
    } else {
      const nextState = {
        ...rawState,
        project: {
          ...(rawState.project || {}),
          root: resolvedTargetRoot,
          name: targetName,
        },
      };
      atomicWriteJson(targetStateFile, nextState);
    }
    migratedFiles.push('state.json');
  }

  if (normalizedMode === 'full') {
    for (const sub of ['workdocs', 'context', 'uploads', 'a2a']) {
      const srcSub = path.join(sourceDataDir, sub);
      if (isDir(srcSub)) {
        copyDirRecursive(srcSub, path.join(targetDataDir, sub));
        migratedFiles.push(`${sub}/`);
      }
    }
  } else if (includeWorkdocs !== false) {
    const srcWorkdocs = path.join(sourceDataDir, 'workdocs');
    if (isDir(srcWorkdocs)) {
      copyDirRecursive(srcWorkdocs, path.join(targetDataDir, 'workdocs'));
      migratedFiles.push('workdocs/');
    }
  }

  // Refresh board.json
  atomicWriteJson(path.join(targetDataDir, 'board.json'), {
    name: targetName,
    root: resolvedTargetRoot,
    createdAt: new Date().toISOString(),
    migratedFrom: resolvedSourceRoot,
    mode: normalizedMode,
    version: 1,
  });
  migratedFiles.push('board.json');

  const workspace = openOrRegisterWorkspace({
    root: resolvedTargetRoot,
    dataDir: targetDataDir,
    name: targetName,
    description,
    color,
    activate: false,
  });

  return {
    ok: true,
    mode: normalizedMode,
    includeWorkdocs: normalizedMode === 'full' ? true : includeWorkdocs !== false,
    migratedFiles,
    sourceRoot: resolvedSourceRoot,
    targetRoot: resolvedTargetRoot,
    workspace,
  };
}

// ---------------- Daemon Info ----------------

function readDaemonInfo() {
  const file = getDaemonFile();
  if (!isFile(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeDaemonInfo(info = {}) {
  const payload = {
    pid: Number(info.pid) || process.pid,
    port: Number(info.port) || 5178,
    host: String(info.host || '127.0.0.1'),
    url: String(info.url || `http://${info.host || '127.0.0.1'}:${info.port || 5178}`),
    isDesktop: Boolean(info.isDesktop),
    startedAt: info.startedAt || new Date().toISOString(),
  };
  atomicWriteJson(getDaemonFile(), payload);
  return payload;
}

function clearDaemonInfo(expectedPid = process.pid) {
  const file = getDaemonFile();
  if (!isFile(file)) return;
  try {
    if (expectedPid != null) {
      const current = readDaemonInfo();
      if (current && current.pid && Number(current.pid) !== Number(expectedPid)) {
        return;
      }
    }
    fs.unlinkSync(file);
  } catch {}
}

// ---------------- Local Directory Browser ----------------

function getFilesystemRoots() {
  const home = os.homedir();
  const roots = [];
  if (home && isDir(home)) {
    roots.push({ label: '~', path: home });
  }
  const desktop = home ? path.join(home, 'Desktop') : '';
  if (desktop && isDir(desktop)) {
    roots.push({ label: 'Desktop', path: desktop });
  }
  if (process.platform === 'win32') {
    for (let code = 65; code <= 90; code += 1) {
      const letter = String.fromCharCode(code);
      const drive = `${letter}:\\`;
      try {
        if (fs.existsSync(drive)) roots.push({ label: `${letter}:`, path: drive });
      } catch {}
    }
  } else {
    roots.push({ label: '/', path: '/' });
  }
  const seen = new Set();
  return roots.filter((item) => {
    const key = pathKey(item.path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function listDirectory(dirPath) {
  const requested = dirPath && String(dirPath).trim() ? String(dirPath).trim() : os.homedir();
  const current = path.resolve(requested);
  if (!isDir(current)) {
    throw new Error(`目录不存在：${current}`);
  }
  const parsedParent = path.dirname(current);
  const parent = parsedParent && parsedParent !== current ? parsedParent : null;

  let dirents = [];
  try {
    dirents = fs.readdirSync(current, { withFileTypes: true });
  } catch (error) {
    throw new Error(`无法读取目录：${error.message}`);
  }

  const entries = [];
  for (const dirent of dirents) {
    let isDirectory = dirent.isDirectory();
    const fullPath = path.join(current, dirent.name);
    if (!isDirectory && dirent.isSymbolicLink()) {
      isDirectory = isDir(fullPath);
    }
    if (!isDirectory) continue;
    entries.push({
      name: dirent.name,
      path: fullPath,
      isDir: true,
      hasDotDevatlas: isDir(path.join(fullPath, '.devatlas')),
      isGitRepo: fs.existsSync(path.join(fullPath, '.git')),
    });
  }

  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  return {
    current,
    parent,
    roots: getFilesystemRoots(),
    entries,
  };
}

function createDirectory(parent, name) {
  if (!parent || typeof parent !== 'string') {
    throw new Error('缺少父目录路径');
  }
  const resolvedParent = path.resolve(parent.trim());
  if (!isDir(resolvedParent)) {
    throw new Error(`父目录不存在：${resolvedParent}`);
  }
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('目录名称不能为空');
  }
  if (
    cleanName === '.' ||
    cleanName === '..' ||
    /[\\/:*?"<>|\x00-\x1f]/.test(cleanName)
  ) {
    throw new Error('目录名称包含非法字符');
  }
  const target = path.join(resolvedParent, cleanName);
  if (fs.existsSync(target)) {
    throw new Error(`目录已存在：${cleanName}`);
  }
  fs.mkdirSync(target, { recursive: false });
  return {
    ok: true,
    name: cleanName,
    parent: resolvedParent,
    path: target,
  };
}

module.exports = {
  WORKSPACE_COLORS,
  getHomeDir,
  getRegistryFile,
  getDaemonFile,
  getDefaultWorkspaceRoot,
  ensureWorkspaceStorage,
  readRegistry,
  writeRegistry,
  listWorkspaces,
  getWorkspace,
  getActiveWorkspace,
  openOrRegisterWorkspace,
  openOrRegisterSshWorkspace,
  activateWorkspace,
  updateWorkspace,
  removeWorkspace,
  resolveStartupWorkspace,
  migrateWorkspace,
  readDaemonInfo,
  writeDaemonInfo,
  clearDaemonInfo,
  listDirectory,
  createDirectory,
};
