import { getLang } from './i18n.js';

async function request(url, options = {}) {
  const init = {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  };
  if (init.body !== undefined && typeof init.body !== 'string') {
    init.body = JSON.stringify(init.body);
  }
  const response = await fetch(url, init);
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!response.ok) {
    const fallback =
      getLang() === 'en' ? `Request failed (${response.status})` : `请求失败 (${response.status})`;
    const message = (data && data.error) || (typeof data === 'string' ? data : '') || fallback;
    const err = new Error(message);
    err.status = response.status;
    err.data = data;
    throw err;
  }
  return data;
}

// 固定的 CLI 顺序；下拉框与徽标共用这份元数据，保证全站文案一致。
// `shell` 是本机 Bash 终端，不参与 AI 生成/命名/总结。
function shellLabel() {
  return getLang() === 'en' ? 'Bash Terminal' : 'Bash 终端';
}

export const CLI_OPTIONS = [
  { id: 'agy', label: 'Antigravity (agy)', short: 'AGY', kicker: 'ANTIGRAVITY CLI', isAiCli: true },
  { id: 'claude', label: 'Claude Code', short: 'CC', kicker: 'CLAUDE CODE', isAiCli: true },
  { id: 'codex', label: 'Codex', short: 'CDX', kicker: 'CODEX CLI', isAiCli: true },
  {
    id: 'shell',
    // Getter keeps existing callers correct even before Phase 2 wires useI18n().
    get label() {
      return shellLabel();
    },
    short: 'SH',
    kicker: 'BASH SHELL',
    isAiCli: false,
  },
];

const CLI_META = {
  claude: { id: 'claude', label: 'Claude Code', short: 'CC', kicker: 'CLAUDE CODE', isAiCli: true },
  agy: { id: 'agy', label: 'Antigravity CLI', short: 'AGY', kicker: 'ANTIGRAVITY CLI', isAiCli: true },
  codex: { id: 'codex', label: 'Codex CLI', short: 'CDX', kicker: 'CODEX CLI', isAiCli: true },
  shell: {
    id: 'shell',
    get label() {
      return shellLabel();
    },
    short: 'SH',
    kicker: 'BASH SHELL',
    isAiCli: false,
  },
};

/** Localized CLI option list (use this in React with the active language). */
export function cliOptions(lang = getLang()) {
  return CLI_OPTIONS.map((option) =>
    option.id === 'shell'
      ? { ...option, label: lang === 'en' ? 'Bash Terminal' : 'Bash 终端' }
      : option
  );
}

export function isValidCliType(value) {
  return CLI_OPTIONS.some((option) => option.id === value);
}

export function cliMeta(cliType, lang = getLang()) {
  const id = CLI_META[cliType] ? cliType : 'claude';
  const base = CLI_META[id];
  if (id === 'shell') {
    return { ...base, label: lang === 'en' ? 'Bash Terminal' : 'Bash 终端' };
  }
  return base;
}

function cliEntry(clis, id) {
  if (!clis) return null;
  if (Array.isArray(clis)) return clis.find((item) => item && item.id === id) || null;
  // /api/clis 的新格式是 { list, byId, hasAnyAiCli }，优先读取 byId。
  if (clis.byId && typeof clis.byId === 'object') return clis.byId[id] || null;
  return clis[id] || null;
}

// 端点缺失或未上报时按「已安装」处理，只在明确 found === false 时提示未安装。
export function cliFound(clis, id) {
  const entry = cliEntry(clis, id);
  return !entry || entry.found !== false;
}

export function cliOptionLabel(option, clis, lang = getLang()) {
  const notInstalled = lang === 'en' ? ' (not installed)' : '（未安装）';
  // Bash 终端是本机能力，只有后端明确上报 shell 未安装时才标注。
  if (option.id === 'shell') {
    return clis?.byId?.shell?.found === false ? `${option.label}${notInstalled}` : option.label;
  }
  return cliFound(clis, option.id) ? option.label : `${option.label}${notInstalled}`;
}

export const api = {
  getState: () => request('/api/state'),
  getClaude: (recheck = false) => request(`/api/claude${recheck ? '?recheck=1' : ''}`),
  getClis: (recheck = false) => request(`/api/clis${recheck ? '?recheck=1' : ''}`),
  // 一键安装 CC / AGY / Codex：启动安装任务并读取实时进度。
  installClis: (clis) => request('/api/clis/install', { method: 'POST', body: { clis } }),
  getCliInstallStatus: () => request('/api/clis/install-status'),
  getSkills: (q = '', refresh = false) => {
    const params = new URLSearchParams();
    if (q && String(q).trim()) params.set('q', String(q).trim());
    if (refresh) params.set('refresh', '1');
    const qs = params.toString();
    return request(`/api/skills${qs ? `?${qs}` : ''}`);
  },
  syncSkillToLocal: (skillId) =>
    request('/api/skills/sync-local', { method: 'POST', body: { skillId } }),
  updateProjectSkills: (skills) =>
    request('/api/project/skills', { method: 'PATCH', body: { skills } }),
  createNode: (payload) => request('/api/nodes', { method: 'POST', body: payload }),
  updateNode: (id, payload) => request(`/api/nodes/${id}`, { method: 'PATCH', body: payload }),
  deleteNode: (id) => request(`/api/nodes/${id}`, { method: 'DELETE' }),
  duplicateNode: (id) => request(`/api/nodes/${id}/duplicate`, { method: 'POST' }),
  getContext: (nodeId, convId) =>
    request(`/api/nodes/${nodeId}/context${convId ? `?convId=${encodeURIComponent(convId)}` : ''}`),
  generateAI: (payload) => request('/api/ai/generate', { method: 'POST', body: payload }),
  getWorkdoc: (nodeId) => request(`/api/nodes/${nodeId}/workdoc`),
  saveWorkdoc: (nodeId, content) =>
    request(`/api/nodes/${nodeId}/workdoc`, { method: 'PUT', body: { content } }),
  initWorkdoc: (nodeId) =>
    request(`/api/nodes/${nodeId}/workdoc/init`, { method: 'POST', body: { force: true } }),
  getGlobalWorkdoc: () => request('/api/workdoc/global'),
  saveGlobalWorkdoc: (content) =>
    request('/api/workdoc/global', { method: 'PUT', body: { content } }),
  addConversation: (nodeId, title, extra = {}) =>
    request('/api/conversations', { method: 'POST', body: { nodeId, title, ...extra } }),
  updateConversation: (id, payload) =>
    request(`/api/conversations/${id}`, { method: 'PATCH', body: payload }),
  deleteConversation: (id) => request(`/api/conversations/${id}`, { method: 'DELETE' }),
  firstMessage: (id) => request(`/api/conversations/${id}/first-message`),
  startConversation: (id, cols, rows) =>
    request(`/api/conversations/${id}/start`, { method: 'POST', body: { cols, rows } }),
  restartConversation: (id, cols, rows) =>
    request(`/api/conversations/${id}/restart`, { method: 'POST', body: { cols, rows } }),
  stopConversation: (id) => request(`/api/conversations/${id}/stop`, { method: 'POST' }),
  resetConversation: (id) => request(`/api/conversations/${id}/reset`, { method: 'POST' }),
  listImages: (convId) => request(`/api/conversations/${encodeURIComponent(convId)}/images`),
  uploadImage: async (convId, file) => {
    // 图片以原始二进制上传：不能走 request()，否则 body 会被 JSON.stringify。
    const response = await fetch(`/api/conversations/${encodeURIComponent(convId)}/images`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Image-Name': encodeURIComponent(file.name || 'clipboard.png'),
      },
      body: file,
    });
    let data = null;
    const text = await response.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!response.ok) {
      const fallback =
        getLang() === 'en'
          ? `Image upload failed (${response.status})`
          : `图片上传失败 (${response.status})`;
      throw new Error(data?.error || fallback);
    }
    return data;
  },
  deleteImage: (convId, imageId) =>
    request(
      `/api/conversations/${encodeURIComponent(convId)}/images/${encodeURIComponent(imageId)}`,
      { method: 'DELETE' },
    ),
  clearImages: (convId) =>
    request(`/api/conversations/${encodeURIComponent(convId)}/images`, { method: 'DELETE' }),
  extractContext: (convId, prompt = '', options = {}) =>
    request(`/api/conversations/${convId}/extract-context`, {
      method: 'POST',
      body: { prompt, ...options },
    }),
  listConvLinks: () => request('/api/conv-links'),
  addConvLink: (payload) => request('/api/conv-links', { method: 'POST', body: payload }),
  updateConvLink: (id, payload) =>
    request(`/api/conv-links/${id}`, { method: 'PATCH', body: payload }),
  deleteConvLink: (id) => request(`/api/conv-links/${id}`, { method: 'DELETE' }),
  deliverConvLinks: (targetConvId) =>
    request(`/api/conv-links/deliver/${targetConvId}`, { method: 'POST' }),
  verifyConvLinks: () => request('/api/conv-links/verify', { method: 'POST' }),
  // 聊天级 A2A 流控（集成电路连线）：全局遥测 + 单条连线激活/停用 + 恢复队列。
  getFlowState: () => request('/api/flow/state'),
  activateFlowLink: (id) => request(`/api/flow/links/${id}/activate`, { method: 'POST' }),
  deactivateFlowLink: (id) => request(`/api/flow/links/${id}/deactivate`, { method: 'POST' }),
  resumeFlowTarget: (convId) =>
    request(`/api/flow/targets/${convId}/resume`, { method: 'POST' }),
  saveMultiCanvas: (workspaceId, nodes) => {
    // 兼容旧调用：saveMultiCanvas(nodes)
    if (nodes === undefined && workspaceId && typeof workspaceId === 'object') {
      return request('/api/multi-canvas', { method: 'PATCH', body: { nodes: workspaceId } });
    }
    return request('/api/multi-canvas', { method: 'PATCH', body: { workspaceId, nodes } });
  },
  addTodo: (text, groupId) => request('/api/todos', { method: 'POST', body: { text, groupId } }),
  updateTodo: (id, payload) => request(`/api/todos/${id}`, { method: 'PATCH', body: payload }),
  moveTodo: (id, groupId, beforeId) =>
    request(`/api/todos/${id}/move`, { method: 'POST', body: { groupId, beforeId } }),
  deleteTodo: (id) => request(`/api/todos/${id}`, { method: 'DELETE' }),
  reorderTodos: (ids, groupId) =>
    request('/api/todos/order', { method: 'PATCH', body: { ids, groupId } }),
  clearDoneTodos: (groupId) =>
    request(`/api/todos/done${groupId ? `?groupId=${encodeURIComponent(groupId)}` : ''}`, {
      method: 'DELETE',
    }),
  addTodoGroup: (title) => request('/api/todo-groups', { method: 'POST', body: { title } }),
  updateTodoGroup: (id, payload) =>
    request(`/api/todo-groups/${id}`, { method: 'PATCH', body: payload }),
  deleteTodoGroup: (id) => request(`/api/todo-groups/${id}`, { method: 'DELETE' }),
  addEdge: (source, target) => request('/api/edges', { method: 'POST', body: { source, target } }),  updateEdge: (id, source, target) =>
    request(`/api/edges/${id}`, { method: 'PATCH', body: { source, target } }),
  deleteEdge: (id) => request(`/api/edges/${id}`, { method: 'DELETE' }),
  saveViewport: (viewport) => request('/api/viewport', { method: 'PATCH', body: viewport }),
  saveSettings: (payload) => request('/api/settings', { method: 'PATCH', body: payload }),
  openFolder: (convId) => request('/api/open-folder', { method: 'POST', body: { convId } }),
  openLink: (target, convId) =>
    request('/api/open-link', { method: 'POST', body: { target, convId } }),
  revealLink: (target, convId) =>
    request('/api/reveal-link', { method: 'POST', body: { target, convId } }),
  // 执行历史时间轴（底部 Roadmap 甘特图）：全量拉取与手动补记一次操作。
  getTimeline: () => request('/api/timeline'),
  addTimelineRun: (payload) => request('/api/timeline/runs', { method: 'POST', body: payload }),
  getNotifications: () => request('/api/notifications'),
  markNotificationRead: (id) => request(`/api/notifications/${id}/read`, { method: 'POST' }),
  dismissNotification: (id) => request(`/api/notifications/${id}`, { method: 'DELETE' }),
  clearNotifications: () => request('/api/notifications', { method: 'DELETE' }),
  // 项目 / 工作区管理与文件系统浏览
  listWorkspaces: () => request('/api/workspaces'),
  openWorkspace: (payload) => request('/api/workspaces/open', { method: 'POST', body: payload }),
  activateWorkspace: (id, payload = {}) =>
    request(`/api/workspaces/${encodeURIComponent(id)}/activate`, { method: 'POST', body: payload }),
  updateWorkspace: (id, payload) =>
    request(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),
  deleteWorkspace: (id, payload = {}) =>
    request(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE', body: payload }),
  migrateWorkspace: (payload) => request('/api/workspaces/migrate', { method: 'POST', body: payload }),
  revealWorkspace: (root) => request('/api/workspaces/reveal', { method: 'POST', body: { root } }),
  listFs: (dirPath = '') =>
    request(`/api/fs/list${dirPath ? `?path=${encodeURIComponent(dirPath)}` : ''}`),
  mkdirFs: (parent, name) => request('/api/fs/mkdir', { method: 'POST', body: { parent, name } }),
  // 全局主 Chat：右侧栏常驻总控会话 + 人类审批门禁 + SuperAgent 自动派发。
  getMaster: () => request('/api/master'),
  updateMaster: (payload) => request('/api/master', { method: 'PATCH', body: payload }),
  getMasterApprovals: () => request('/api/master/approvals'),
  approveMasterAction: (id) =>
    request(`/api/master/approvals/${encodeURIComponent(id)}/approve`, { method: 'POST' }),
  rejectMasterAction: (id, reason = '') =>
    request(`/api/master/approvals/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: { reason },
    }),
  clearMasterApprovals: () =>
    request('/api/master/approvals/clear', { method: 'POST' }),
  getMasterDispatches: (status = 'all') =>
    request(`/api/master/dispatches${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  getMasterDispatchDetail: (id) =>
    request(`/api/master/dispatches/${encodeURIComponent(id)}`),
  cancelMasterDispatch: (id, reason = '') =>
    request(`/api/master/dispatches/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: { reason },
    }),
  retryMasterDispatch: (id) =>
    request(`/api/master/dispatches/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
  clearMasterDispatches: () =>
    request('/api/master/dispatches/clear', { method: 'POST' }),
  // SuperAgent 主控持久化回报队列（按需拉取 + 实时打断通知）
  getMasterQueue: (state = 'all') =>
    request(`/api/master/queue?state=${encodeURIComponent(state)}`),
  notifyMasterQueue: (forceInterrupt = true) =>
    request('/api/master/queue/notify', {
      method: 'POST',
      body: { forceInterrupt },
    }),
  dismissMasterQueueItem: (ref, reason = '') =>
    request(`/api/master/queue/${encodeURIComponent(ref)}/dismiss`, {
      method: 'POST',
      body: { reason },
    }),
  clearMasterQueue: () =>
    request('/api/master/queue/clear', { method: 'POST' }),
  // Tier-1 入口需求澄清 Agent（Grill-Me Intake -> Master）
  listIntakeChats: () => request('/api/intake/chats'),
  createIntakeChat: (payload = {}) =>
    request('/api/intake/chats', { method: 'POST', body: payload }),
  updateIntakeChat: (id, payload) =>
    request(`/api/intake/chats/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),
  deleteIntakeChat: (id) =>
    request(`/api/intake/chats/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getIntakeHandoffs: (intakeId = '') =>
    request(`/api/intake/handoffs${intakeId ? `?intakeId=${encodeURIComponent(intakeId)}` : ''}`),
  deliverIntakeHandoff: (id, forceInterrupt = false) =>
    request(`/api/intake/handoffs/${encodeURIComponent(id)}/deliver`, {
      method: 'POST',
      body: { forceInterrupt },
    }),
  cancelIntakeHandoff: (id, reason = '') =>
    request(`/api/intake/handoffs/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: { reason },
    }),
  clearIntakeHandoffs: () => request('/api/intake/handoffs/clear', { method: 'POST' }),
  // 文件浏览器与安全预览（本地 + SSH 远端统一接口）
  getFileLimits: () => request('/api/files/limits'),
  updateFileLimits: (patch) => request('/api/files/limits', { method: 'PATCH', body: patch }),
  listFileTree: (relPath = '', { hidden = false, ignored = false } = {}) => {
    const params = new URLSearchParams();
    if (relPath) params.set('path', relPath);
    if (hidden) params.set('hidden', '1');
    if (ignored) params.set('ignored', '1');
    const qs = params.toString();
    return request(`/api/files/tree${qs ? `?${qs}` : ''}`);
  },
  searchFiles: (q, hidden = false) => {
    const params = new URLSearchParams({ q: String(q || '') });
    if (hidden) params.set('hidden', '1');
    return request(`/api/files/search?${params.toString()}`);
  },
  readFileText: (relPath, { headOnly = false } = {}) => {
    const params = new URLSearchParams({ path: relPath });
    if (headOnly) params.set('headOnly', '1');
    return request(`/api/files/read?${params.toString()}`);
  },
  writeFileText: (relPath, content) =>
    request('/api/files/write', { method: 'PUT', body: { path: relPath, content } }),
  createFileEntry: (parentPath, name, isDir = false) =>
    request('/api/files/create', { method: 'POST', body: { parentPath, name, isDir } }),
  renameFileEntry: (relPath, newName) =>
    request('/api/files/rename', { method: 'POST', body: { path: relPath, newName } }),
  deleteFileEntry: (relPath) =>
    request(`/api/files/delete?path=${encodeURIComponent(relPath)}`, { method: 'DELETE' }),
  uploadWorkspaceFile: async (dirRel, file) => {
    const response = await fetch('/api/files/upload', {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-File-Dir': encodeURIComponent(dirRel || ''),
        'X-File-Name': encodeURIComponent(file.name || 'upload.bin'),
      },
      body: file,
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {}
    if (!response.ok) {
      throw new Error(data?.error || `上传失败 (${response.status})`);
    }
    return data;
  },
  rawFileUrl: (relPath, { download = false, cacheBust = '' } = {}) => {
    const params = new URLSearchParams({ path: relPath });
    if (download) params.set('download', '1');
    if (cacheBust) params.set('t', String(cacheBust));
    return `/api/files/raw?${params.toString()}`;
  },
  serveFileUrl: (relPath, cacheBust = '') => {
    const encoded = String(relPath || '')
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `/api/files/serve/${encoded}${cacheBust ? `?t=${encodeURIComponent(cacheBust)}` : ''}`;
  },
  // 原生 SSH Remote 工作区 & 端口转发 & VS Code 联动
  getSshStatus: () => request('/api/ssh/status'),
  listSshHosts: () => request('/api/ssh/hosts'),
  saveSshHost: (payload) => request('/api/ssh/hosts', { method: 'POST', body: payload }),
  deleteSshHost: (alias) =>
    request(`/api/ssh/hosts/${encodeURIComponent(alias)}`, { method: 'DELETE' }),
  testSshHost: (payload) => request('/api/ssh/test', { method: 'POST', body: payload }),
  listRemoteDir: (payload) => request('/api/ssh/ls', { method: 'POST', body: payload }),
  mkdirRemoteDir: (payload) => request('/api/ssh/mkdir', { method: 'POST', body: payload }),
  connectSsh: (payload) => request('/api/ssh/connect', { method: 'POST', body: payload }),
  disconnectSsh: () => request('/api/ssh/disconnect', { method: 'POST' }),
  reconnectSsh: () => request('/api/ssh/reconnect', { method: 'POST' }),
  listSshForwards: () => request('/api/ssh/forwards'),
  setSshAutoForward: (enabled) =>
    request('/api/ssh/auto-forward', { method: 'PATCH', body: { enabled: Boolean(enabled) } }),
  openRemoteFileLocally: (relPath) =>
    request('/api/ssh/open-local-file', { method: 'POST', body: { path: relPath } }),
  addSshForward: (payload) => request('/api/ssh/forwards', { method: 'POST', body: payload }),
  removeSshForward: (id) =>
    request(`/api/ssh/forwards/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  scanRemotePorts: (payload = {}) =>
    request('/api/ssh/scan-ports', { method: 'POST', body: payload }),
  openInVsCode: (root = '') => request('/api/open-vscode', { method: 'POST', body: { root } }),
  openNewWindow: (payload = {}) => request('/api/windows/new', { method: 'POST', body: payload }),
};
