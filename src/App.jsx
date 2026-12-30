import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import Canvas from './Canvas.jsx';
import Inspector from './Inspector.jsx';
import TerminalDock from './TerminalDock.jsx';
import SettingsDialog from './SettingsDialog.jsx';
import AIGenerateModal from './AIGenerateModal.jsx';
import WorkdocModal from './WorkdocModal.jsx';
import NotificationModal from './NotificationModal.jsx';
import CliSetupSuggestionModal from './CliSetupSuggestionModal.jsx';
import RoadmapDrawer, { isRunLive } from './RoadmapDrawer.jsx';
import { SkillLibraryModal, toggleSkillSelector } from './SkillLibraryPanel.jsx';
import WorkspaceManagerModal from './WorkspaceManagerModal.jsx';
import FileExplorer from './FileExplorer.jsx';
import FilePreviewDrawer from './FilePreviewDrawer.jsx';
import SshRemoteModal from './SshRemoteModal.jsx';
import GuideModal from './GuideModal.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import { confirmDialog } from './confirm.js';
import { api, cliMeta, isValidCliType } from './api.js';
import { isLive } from './status.js';
import { getLang, normalizeLang, t as tGlobal, useI18n } from './i18n.js';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';

// Desktop shell detection, resolved once at module load (preload runs first).
const desktopApi = typeof window !== 'undefined' ? window.devatlasDesktop : null;
const isDesktop = Boolean(desktopApi?.isDesktop);
const desktopPlatform = isDesktop ? desktopApi?.platform || '' : '';
const hasCustomTitlebar = Boolean(isDesktop && desktopApi?.hasCustomTitlebar);
const desktopClasses = [
  isDesktop ? 'is-desktop' : '',
  hasCustomTitlebar ? 'has-custom-titlebar' : '',
  desktopPlatform === 'win32' ? 'is-desktop-win' : '',
  desktopPlatform === 'darwin' ? 'is-desktop-mac' : '',
]
  .filter(Boolean)
  .join(' ');

const CLI_STORAGE_KEY = 'devatlas.cliType';
const ROADMAP_OPEN_KEY = 'devatlas.roadmap.open.v2';
const ROADMAP_HEIGHT_KEY = 'devatlas.roadmap.height';
const GUIDE_DISMISSED_KEY = 'devatlas.guide.dismissed.v1';
const INSPECTOR_TAB_KEY = 'devatlas.inspector.tab';
const INSPECTOR_WIDTH_KEY = 'devatlas.inspector.width';
const INSPECTOR_MIN_WIDTH = 380;
const INSPECTOR_DEFAULT_WIDTH = 580;

function getInspectorMaxWidth() {
  if (typeof window === 'undefined' || !window.innerWidth) return 1800;
  return Math.max(960, Math.round(window.innerWidth - 120));
}

function clampInspectorWidth(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return INSPECTOR_DEFAULT_WIDTH;
  return Math.max(INSPECTOR_MIN_WIDTH, Math.min(getInspectorMaxWidth(), Math.round(number)));
}

function readInspectorTab() {
  try {
    const value = localStorage.getItem(INSPECTOR_TAB_KEY);
    return value === 'inspector' ? 'inspector' : 'master';
  } catch {
    return 'master';
  }
}

function readInspectorWidth() {
  try {
    const value = localStorage.getItem(INSPECTOR_WIDTH_KEY);
    return value == null ? INSPECTOR_DEFAULT_WIDTH : clampInspectorWidth(value);
  } catch {
    return INSPECTOR_DEFAULT_WIDTH;
  }
}

function readStoredCli() {
  try {
    const value = localStorage.getItem(CLI_STORAGE_KEY);
    return isValidCliType(value) ? value : null;
  } catch {
    return null;
  }
}

// 底部「执行历史时间轴 / Roadmap」默认隐藏，减少视觉干扰；用户可随时点击左下角按钮展开。
function readRoadmapOpen() {
  try {
    return localStorage.getItem(ROADMAP_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function readGuideInitialOpen() {
  try {
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search || '').has('autoSsh')) {
      return false;
    }
    return localStorage.getItem(GUIDE_DISMISSED_KEY) !== '1';
  } catch {
    return false;
  }
}

// 默认高度是工作区（视口减去 58px 顶栏）的 1/3。
function defaultRoadmapHeight() {
  return Math.max(200, Math.round((window.innerHeight - 58) / 3));
}

function readRoadmapHeight() {
  try {
    const value = Number(localStorage.getItem(ROADMAP_HEIGHT_KEY));
    if (Number.isFinite(value) && value >= 170) return Math.round(value);
  } catch {}
  return defaultRoadmapHeight();
}

function findConversation(state, convId) {
  if (!state || !convId) return null;
  for (const node of state.nodes || []) {
    const conv = (node.conversations || []).find((item) => item.id === convId);
    if (conv) return { node, conv };
  }
  return null;
}

const AI_CLI_IDS = ['claude', 'agy', 'codex'];

// Read the live module language: safe inside callbacks that run after a toggle.
function isEnglishNow() {
  return getLang() === 'en';
}

function buildCliIndex(list) {
  const byId = {};
  for (const item of list || []) {
    if (item && item.id) byId[item.id] = item;
  }
  return byId;
}

/**
 * /api/clis 返回 { list, byId, hasAnyAiCli }；旧格式可能只有数组。
 * 统一成带 byId / hasAnyAiCli 的对象，供安装引导弹窗与未安装标记共用。
 */
function normalizeClis(info) {
  if (!info) return null;
  if (Array.isArray(info)) {
    const list = info;
    const byId = buildCliIndex(list);
    return { list, byId, hasAnyAiCli: AI_CLI_IDS.some((id) => byId[id]?.found === true) };
  }
  if (!Array.isArray(info.list) && !Array.isArray(info.clis)) return info;
  const list = Array.isArray(info.list) ? info.list : info.clis;
  const byId = info.byId && typeof info.byId === 'object' ? info.byId : buildCliIndex(list);
  const hasAnyAiCli =
    info.hasAnyAiCli !== undefined
      ? Boolean(info.hasAnyAiCli)
      : AI_CLI_IDS.some((id) => byId[id]?.found === true);
  return { ...info, list, byId, hasAnyAiCli };
}

function anyAiCliFound(clis) {
  if (!clis) return true;
  if (clis.hasAnyAiCli !== undefined) return Boolean(clis.hasAnyAiCli);
  const byId = clis.byId || (Array.isArray(clis) ? buildCliIndex(clis) : null);
  if (byId) return AI_CLI_IDS.some((id) => byId[id]?.found === true);
  return AI_CLI_IDS.some((id) => clis[id]?.found === true);
}

/**
 * 把文本写入系统剪贴板：优先 Clipboard API，失败时降级到 textarea + execCommand。
 * 返回是否写入成功。
 */
async function writeClipboardText(text) {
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

function applyStatus(previous, message) {
  if (!previous) return previous;
  let changed = false;
  const nodes = (previous.nodes || []).map((node) => {
    let nodeChanged = false;
    const conversations = (node.conversations || []).map((conv) => {
      if (conv.id !== message.convId) return conv;
      changed = true;
      nodeChanged = true;
      return {
        ...conv,
        status: message.status,
        lastExitCode: message.exitCode ?? conv.lastExitCode,
        startedAt: message.startedAt ?? conv.startedAt,
        lastActiveAt: message.lastActiveAt ?? conv.lastActiveAt,
      };
    });
    return nodeChanged ? { ...node, conversations } : node;
  });
  return changed ? { ...previous, nodes } : previous;
}

export default function App() {
  const { t, lang, isEn, setLang } = useI18n();
  const [state, setState] = useState(null);
  const [claude, setClaude] = useState(null);
  const [clis, setClis] = useState(null);
  const [selectedCli, setSelectedCli] = useState(() => readStoredCli() || 'agy');
  const [connected, setConnected] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [activeConvId, setActiveConvId] = useState(null);
  const [dockOpen, setDockOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  // 右侧栏：主 Chat / 详情 双标签 + 可拖拽宽度（localStorage 持久化）。
  const [rightTab, setRightTab] = useState(readInspectorTab);
  const [inspectorWidth, setInspectorWidth] = useState(readInspectorWidth);
  // 全局主 Chat & Tier-1 入口澄清 Agent：人类审批队列、SuperAgent 派发队列、入口递交队列与选中项。
  const [masterApprovals, setMasterApprovals] = useState([]);
  const [masterDispatches, setMasterDispatches] = useState([]);
  const [masterQueue, setMasterQueue] = useState([]);
  const [intakeHandoffs, setIntakeHandoffs] = useState([]);
  const [selectedMasterAgentId, setSelectedMasterAgentId] = useState('master-chat');
  const [masterBusy, setMasterBusy] = useState(false);
  const [masterEpoch, setMasterEpoch] = useState(0);
  const [intakeEpochs, setIntakeEpochs] = useState({});
  const [todoOpen, setTodoOpen] = useState(() => {
    try {
      return localStorage.getItem('devatlas.todo.open') !== '0';
    } catch {
      return true;
    }
  });
  const [notifications, setNotifications] = useState([]);
  const [previewNotif, setPreviewNotif] = useState(null);
  const [notifOpen, setNotifOpen] = useState(() => {
    try {
      return localStorage.getItem('devatlas.notif.open') !== '0';
    } catch {
      return true;
    }
  });
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const [epoch, setEpoch] = useState(0);
  const [cliSetupOpen, setCliSetupOpen] = useState(false);
  const [cliRechecking, setCliRechecking] = useState(false);
  // 一键安装 CC / AGY / Codex 的实时任务状态（来自 REST 与 WebSocket 推送）。
  const [cliInstallJob, setCliInstallJob] = useState(null);
  const setupAutoShownRef = useRef(false);
  const companionAutoShownRef = useRef(false);
  const cliInstallWasRunningRef = useRef(false);
  const cliRecheckInFlightRef = useRef(null);
  const [handoffLocks, setHandoffLocks] = useState({});
  // 聊天级 A2A 流控遥测：{ activeByTarget, queues, pausedTargets, guards }。
  // 后端未上线时保持 null，画布按 idle 纯色集成电路渲染。
  const [flowState, setFlowState] = useState(null);
  // 底部执行历史甘特图：操作记录 + 展开状态 / 高度 / 全屏。
  const [timelineRuns, setTimelineRuns] = useState([]);
  const [roadmapOpen, setRoadmapOpen] = useState(readRoadmapOpen);
  const [roadmapHeight, setRoadmapHeight] = useState(readRoadmapHeight);
  const [roadmapFullscreen, setRoadmapFullscreen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiMode, setAiMode] = useState('group');
  const [aiTarget, setAiTarget] = useState(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [contextText, setContextText] = useState('');
  const [docOpen, setDocOpen] = useState(false);
  const [docMode, setDocMode] = useState('task');
  const [docNodeId, setDocNodeId] = useState(null);
  const [docData, setDocData] = useState(null);
  const [docBusy, setDocBusy] = useState(false);
  const [skillCatalog, setSkillCatalog] = useState(null);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillModal, setSkillModal] = useState({ open: false, targetNodeId: null, query: '' });
  const [workspaceData, setWorkspaceData] = useState({
    activeId: '',
    activeRoot: '',
    workspaces: [],
    runningCount: 0,
  });
  const [workspacesLoading, setWorkspacesLoading] = useState(false);
  const [wsModal, setWsModal] = useState({ open: false, tab: 'list' });
  const [wsPopoverOpen, setWsPopoverOpen] = useState(false);
  const [wsConfirmStop, setWsConfirmStop] = useState(null);
  const [wsConfirmBusy, setWsConfirmBusy] = useState(false);
  // 类 VS Code 文件浏览器 + 多格式安全预览（带大小/标签数/内存上限） + 原生 SSH / 端口转发
  const [explorerOpen, setExplorerOpen] = useState(() => {
    try {
      return localStorage.getItem('devatlas.explorer.open') === '1';
    } catch {
      return false;
    }
  });
  const [explorerWidth, setExplorerWidth] = useState(() => {
    try {
      const n = Number(localStorage.getItem('devatlas.explorer.width'));
      return Number.isFinite(n) && n >= 200 && n <= 520 ? n : 258;
    } catch {
      return 258;
    }
  });
  const [previewTabs, setPreviewTabs] = useState([]);
  const [activePreviewPath, setActivePreviewPath] = useState('');
  const [fileLimits, setFileLimits] = useState({
    maxFileSizeKB: 2048,
    maxPreviewHeadKB: 200,
    maxPdfSizeMB: 25,
    maxImageSizeMB: 15,
    maxOpenTabs: 8,
    maxMemoryMB: 32,
  });
  const [sshStatus, setSshStatus] = useState({
    connected: false,
    autoForwardEnabled: true,
    session: null,
    forwards: [],
  });
  const [sshModal, setSshModal] = useState({ open: false, tab: 'hosts' });
  const [guideOpen, setGuideOpen] = useState(readGuideInitialOpen);
  const [sshReconnecting, setSshReconnecting] = useState(false);

  const closeGuide = useCallback(({ dontShowAgain = true } = {}) => {
    setGuideOpen(false);
    if (dontShowAgain) {
      try {
        localStorage.setItem(GUIDE_DISMISSED_KEY, '1');
      } catch {}
    }
  }, []);

  useEffect(() => {
    try {
      document.documentElement.dataset.devatlasRemote = sshStatus?.connected ? '1' : '0';
    } catch {}
  }, [sshStatus?.connected]);
  const wsPopoverRef = useRef(null);
  const lastWsToastRef = useRef({ key: '', at: 0 });
  const toastTimer = useRef(null);
  const clipboardRef = useRef(null);
  // 进入对话默认自动启动终端：防重入集合 + 手动停止记录（避免点停止后被立刻拉起）。
  const startingIdsRef = useRef(new Set());
  const manualStoppedRef = useRef(new Set());
  const autoStartedMasterRef = useRef(new Set());
  const bootingAutoSshRef = useRef(
    typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search || '').has('autoSsh')
  );
  // 语言同步：URL ?lang= 永远优先；用户手动切换过就不再被项目设置覆盖。
  const langTouchedRef = useRef(false);
  const settingsLangSyncedRef = useRef(false);

  // 至少有一个可用 AI CLI 才允许 AI 生成；shell 不计入。
  const hasAnyAiCli = clis ? anyAiCliFound(clis) : true;

  // 尚未安装的 AI CLI（只统计后端明确上报 found === false 的项）。
  const missingCliIds = useMemo(() => {
    if (!clis) return [];
    const byId = clis.byId || (Array.isArray(clis) ? buildCliIndex(clis) : null);
    return AI_CLI_IDS.filter((id) => {
      const entry = byId ? byId[id] : clis[id];
      return Boolean(entry) && entry.found === false;
    });
  }, [clis]);

  const notify = useCallback((message, tone = 'error', action = null) => {
    window.clearTimeout(toastTimer.current);
    setToast({ message, tone, action });
    toastTimer.current = window.setTimeout(() => setToast(null), action ? 7500 : 4200);
  }, []);

  const refreshWorkspaces = useCallback(async () => {
    setWorkspacesLoading(true);
    try {
      const wsInfo = await api.listWorkspaces();
      if (wsInfo && Array.isArray(wsInfo.workspaces)) {
        setWorkspaceData(wsInfo);
      }
    } catch {
      // 工作区接口尚未就绪时静默忽略，不阻塞主画布。
    } finally {
      setWorkspacesLoading(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [
        next,
        info,
        cliInfo,
        notifInfo,
        flowInfo,
        timelineInfo,
        skillsInfo,
        wsInfo,
        masterInfo,
        dispatchInfo,
        queueInfo,
        intakeHandoffInfo,
        sshInfo,
        fileLimitsInfo,
      ] = await Promise.all([
          api.getState(),
          api.getClaude(),
          // CLI 探测端点可能尚未上线，不应阻塞主状态加载。
          api.getClis().catch(() => null),
          // 通知接口同样可能尚未上线，缺失时按空列表处理。
          api.getNotifications().catch(() => ({ list: [] })),
          // 流控遥测接口同样可能尚未上线，缺失时保持 null（全部按未激活渲染）。
          api.getFlowState().catch(() => null),
          // 时间轴接口可能先于后端上线：失败时保留当前记录，不影响主界面。
          api.getTimeline().catch(() => null),
          // 多源 Skill 库（本地 + Claude Code / AGY / Codex / DSH 全局）。
          api.getSkills().catch(() => null),
          // 项目 / 工作区列表。
          api.listWorkspaces().catch(() => null),
          // 全局主 Chat 的人类审批队列（后端未上线时按空列表处理）。
          api.getMasterApprovals().catch(() => null),
          // SuperAgent 主控 -> 分控自动派发任务列表。
          api.getMasterDispatches().catch(() => null),
          // SuperAgent 主控持久化回报队列。
          api.getMasterQueue('all').catch(() => null),
          // Tier-1 入口需求澄清 Agent 递交队列。
          api.getIntakeHandoffs().catch(() => null),
          // 原生 SSH 远端状态与端口转发。
          api.getSshStatus().catch(() => null),
          // 文件预览与内存上限配置。
          api.getFileLimits().catch(() => null),
        ]);
      setState(next);
      setClaude(info);
      if (sshInfo && sshInfo.ok) {
        setSshStatus({
          connected: Boolean(sshInfo.connected),
          autoForwardEnabled: sshInfo.autoForwardEnabled !== false,
          session: sshInfo.session || null,
          forwards: Array.isArray(sshInfo.forwards) ? sshInfo.forwards : [],
        });
      }
      if (fileLimitsInfo?.limits) {
        setFileLimits((prev) => ({ ...prev, ...fileLimitsInfo.limits }));
      } else if (next?.settings?.filePreview) {
        setFileLimits((prev) => ({ ...prev, ...next.settings.filePreview }));
      }
      if (masterInfo && Array.isArray(masterInfo.approvals)) {
        setMasterApprovals(masterInfo.approvals);
      } else if (Array.isArray(masterInfo)) {
        setMasterApprovals(masterInfo);
      }
      if (dispatchInfo && Array.isArray(dispatchInfo.dispatches)) {
        setMasterDispatches(dispatchInfo.dispatches);
      } else if (Array.isArray(next?.dispatches)) {
        setMasterDispatches(next.dispatches);
      }
      if (queueInfo && Array.isArray(queueInfo.items)) {
        setMasterQueue(queueInfo.items);
      } else if (Array.isArray(next?.dispatchQueue)) {
        setMasterQueue(next.dispatchQueue);
      }
      if (intakeHandoffInfo && Array.isArray(intakeHandoffInfo.handoffs)) {
        setIntakeHandoffs(intakeHandoffInfo.handoffs);
      } else if (Array.isArray(next?.intakeHandoffs)) {
        setIntakeHandoffs(next.intakeHandoffs);
      }
      if (skillsInfo && skillsInfo.ok) setSkillCatalog(skillsInfo);
      if (wsInfo && Array.isArray(wsInfo.workspaces)) setWorkspaceData(wsInfo);
      const nextClis = normalizeClis(cliInfo);
      if (nextClis) setClis(nextClis);
      if (Array.isArray(notifInfo)) setNotifications(notifInfo);
      else if (Array.isArray(notifInfo?.list)) setNotifications(notifInfo.list);
      // /api/flow/state 返回 { ok, flowState }；兼容直接返回快照的实现。
      const nextFlowState = flowInfo?.flowState || flowInfo;
      if (nextFlowState && typeof nextFlowState === 'object') setFlowState(nextFlowState);
      const nextRuns = Array.isArray(timelineInfo)
        ? timelineInfo
        : Array.isArray(timelineInfo?.runs)
          ? timelineInfo.runs
          : Array.isArray(next?.timelineRuns)
            ? next.timelineRuns
            : null;
      if (nextRuns) setTimelineRuns(nextRuns);
      setLoadError('');
    } catch (error) {
      setLoadError(error.message);
    }
  }, []);

  const pickedCliRef = useRef(false);
  const selectCli = useCallback((value) => {
    if (!isValidCliType(value)) return;
    pickedCliRef.current = true;
    setSelectedCli(value);
    try {
      localStorage.setItem(CLI_STORAGE_KEY, value);
    } catch {}
  }, []);

  // 只有用户显式展开/隐藏时才写入 localStorage；首次进入仍按默认展开。
  const showRoadmap = useCallback(() => {
    setRoadmapOpen(true);
    try {
      localStorage.setItem(ROADMAP_OPEN_KEY, '1');
    } catch {}
  }, []);

  const hideRoadmap = useCallback(() => {
    setRoadmapOpen(false);
    setRoadmapFullscreen(false);
    try {
      localStorage.setItem(ROADMAP_OPEN_KEY, '0');
    } catch {}
  }, []);

  const commitRoadmapHeight = useCallback((value) => {
    const next = Math.max(170, Math.round(Number(value) || 0));
    setRoadmapHeight(next);
    try {
      localStorage.setItem(ROADMAP_HEIGHT_KEY, String(next));
    } catch {}
  }, []);

  const changeRightTab = useCallback((tab) => {
    const next = tab === 'inspector' ? 'inspector' : 'master';
    setRightTab(next);
    try {
      localStorage.setItem(INSPECTOR_TAB_KEY, next);
    } catch {}
  }, []);

  const resizeInspector = useCallback((value) => {
    const next = clampInspectorWidth(value);
    setInspectorWidth(next);
    try {
      localStorage.setItem(INSPECTOR_WIDTH_KEY, String(next));
    } catch {}
  }, []);

  const timelineActiveCount = useMemo(
    () => timelineRuns.reduce((sum, run) => sum + (isRunLive(run) ? 1 : 0), 0),
    [timelineRuns]
  );

  // 没有本地记忆时，跟随设置里的默认 CLI；用户手动选过就以用户选择为准。
  useEffect(() => {
    if (pickedCliRef.current || readStoredCli()) return;
    const fallback = state?.settings?.defaultCli;
    if (isValidCliType(fallback)) setSelectedCli(fallback);
  }, [state?.settings?.defaultCli]);

  useEffect(() => {
    refresh();
    return () => window.clearTimeout(toastTimer.current);
  }, [refresh]);

  // 项目设置里的语言在状态首次加载后同步一次；URL ?lang= 明确指定时不覆盖。
  useEffect(() => {
    if (settingsLangSyncedRef.current || !state) return;
    settingsLangSyncedRef.current = true;
    let hasUrlLang = false;
    try {
      hasUrlLang = Boolean(new URLSearchParams(window.location.search || '').get('lang'));
    } catch {}
    if (hasUrlLang || langTouchedRef.current) return;
    const preferred = normalizeLang(state.settings?.language);
    if (preferred && preferred !== lang) setLang(preferred);
  }, [state, lang, setLang]);

  // 顶栏「中 / EN」：立即切换、写入 localStorage，并在后台持久化到项目设置。
  const toggleLang = useCallback(() => {
    const next = isEn ? 'zh' : 'en';
    langTouchedRef.current = true;
    setLang(next);
    try {
      localStorage.setItem('devatlas.lang', next);
    } catch {}
    api.saveSettings({ language: next }).catch(() => {});
  }, [isEn, setLang]);

  // 首次检测到没有任何 AI CLI 时自动弹出一次安装引导；之后不再打扰。
  useEffect(() => {
    if (!clis || hasAnyAiCli || setupAutoShownRef.current) return;
    setupAutoShownRef.current = true;
    setCliSetupOpen(true);
  }, [clis, hasAnyAiCli]);

  // 首次启动时只要还有未安装的 AI CLI，就顺道提示「一键全装」。
  // 用户关闭后写入 devatlas.cliCompanion.dismissed，后续启动不再打扰。
  useEffect(() => {
    if (!clis || setupAutoShownRef.current || companionAutoShownRef.current) return;
    if (missingCliIds.length === 0) return;
    let dismissed = false;
    try {
      dismissed = localStorage.getItem('devatlas.cliCompanion.dismissed') === '1';
    } catch {}
    if (dismissed) return;
    companionAutoShownRef.current = true;
    setCliSetupOpen(true);
  }, [clis, missingCliIds.length]);

  const recheckClis = useCallback(() => {
    // 合并并发重新检测（弹窗自动触发与 App 安装完成回调可能同时发生）。
    if (cliRecheckInFlightRef.current) return cliRecheckInFlightRef.current;
    const task = (async () => {
      setCliRechecking(true);
      try {
        const info = await api.getClis(true);
        const next = normalizeClis(info);
        if (next) setClis(next);
        if (next && anyAiCliFound(next)) notify(tGlobal('topbar.cliDetectedOk'), 'ok');
        else notify(tGlobal('topbar.cliDetectedNone'), 'info');
      } catch (error) {
        notify(error.message);
      } finally {
        setCliRechecking(false);
        cliRecheckInFlightRef.current = null;
      }
    })();
    cliRecheckInFlightRef.current = task;
    return task;
  }, [notify]);

  // 启动一键安装；HTTP 返回后由 WebSocket 持续推送实时进度。
  const installClis = useCallback(
    async (ids) => {
      const list = Array.isArray(ids) ? ids : [];
      if (list.length === 0) return;
      try {
        const result = await api.installClis(list);
        if (result?.job) setCliInstallJob(result.job);
      } catch (error) {
        notify(error.message);
        // 可能已在安装中（409）：拉取一次最新状态。
        try {
          const status = await api.getCliInstallStatus();
          if (status?.job) setCliInstallJob(status.job);
        } catch {}
      }
    },
    [notify]
  );

  // 关闭安装引导后记录「已看过」，避免每次启动重复弹出 companion 提示。
  const closeCliSetup = useCallback(() => {
    setCliSetupOpen(false);
    try {
      localStorage.setItem('devatlas.cliCompanion.dismissed', '1');
    } catch {}
  }, []);

  // 挂载时同步一次安装任务（安装过程中刷新 / 重连仍能看到进度）。
  useEffect(() => {
    let cancelled = false;
    api
      .getCliInstallStatus()
      .then((result) => {
        if (!cancelled && result?.job) setCliInstallJob(result.job);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // 安装任务 running -> 结束后自动重新检测，并提示完成。
  useEffect(() => {
    const running = Boolean(cliInstallJob?.running);
    if (cliInstallWasRunningRef.current && !running) {
      recheckClis().finally(() => notify(tGlobal('cliSetup.installDoneToast'), 'ok'));
    }
    cliInstallWasRunningRef.current = running;
  }, [cliInstallJob?.running, recheckClis, notify]);

  const applyWorkspaceSwitch = useCallback(
    ({ workspace, state: nextState } = {}) => {
      if (nextState) {
        setState(nextState);
        if (Array.isArray(nextState.timelineRuns)) setTimelineRuns(nextState.timelineRuns);
        if (Array.isArray(nextState.intakeHandoffs)) setIntakeHandoffs(nextState.intakeHandoffs);
      }
      setSelectedMasterAgentId('master-chat');
      manualStoppedRef.current.clear();
      autoStartedMasterRef.current.clear();
      setMasterEpoch((v) => v + 1);
      setPreviewTabs([]);
      setActivePreviewPath('');
      setSelectedNodeId(null);
      setActiveConvId(null);
      setDockOpen(false);
      setDocOpen(false);
      setContextText('');
      setPreviewNotif(null);
      setWsPopoverOpen(false);
      refresh();
      const wsName = workspace?.name || nextState?.project?.name || workspace?.root || '';
      if (wsName) {
        const now = Date.now();
        const key = `${workspace?.id || wsName}`;
        if (lastWsToastRef.current.key !== key || now - lastWsToastRef.current.at > 1500) {
          lastWsToastRef.current = { key, at: now };
          notify(tGlobal('workspace.toast.switched', { name: wsName }), 'ok');
        }
      }
    },
    [notify, refresh]
  );

  const quickSwitchWorkspace = useCallback(
    async (ws) => {
      if (!ws) {
        setWsPopoverOpen(false);
        return;
      }
      const isCurrentId = Boolean(ws.active || ws.id === workspaceData.activeId);
      const alreadyThere =
        ws.kind === 'ssh'
          ? isCurrentId && Boolean(sshStatus?.connected)
          : isCurrentId && !sshStatus?.session;
      if (alreadyThere) {
        setWsPopoverOpen(false);
        return;
      }
      setWsPopoverOpen(false);
      if (ws.kind === 'ssh') {
        notify(
          isEnglishNow()
            ? `Connecting to SSH ${ws.ssh?.host || ws.name}…`
            : `正在连接 SSH 远端 ${ws.ssh?.host || ws.name}…`,
          'info'
        );
      }
      try {
        const res = await api.activateWorkspace(ws.id, { stopRunning: false });
        if (ws.kind === 'ssh' && res?.remote) {
          setSshStatus((prev) => ({ ...prev, connected: true, session: res.remote }));
          setExplorerOpen(true);
        } else if (ws.kind !== 'ssh') {
          setSshStatus((prev) => ({ ...prev, connected: false, session: null }));
        }
        applyWorkspaceSwitch(res);
      } catch (err) {
        if (err && (err.status === 409 || err.data?.requiresConfirm)) {
          setWsConfirmStop({
            runningCount: Number(err.data?.runningCount) || 1,
            retry: async () => {
              const res = await api.activateWorkspace(ws.id, { stopRunning: true });
              if (ws.kind === 'ssh' && res?.remote) {
                setSshStatus((prev) => ({ ...prev, connected: true, session: res.remote }));
                setExplorerOpen(true);
              } else if (ws.kind !== 'ssh') {
                setSshStatus((prev) => ({ ...prev, connected: false, session: null }));
              }
              applyWorkspaceSwitch(res);
            },
          });
        } else {
          notify(err?.message || tGlobal('common.operationFailed'), 'error');
          if (ws.kind === 'ssh') {
            setSshModal({ open: true, tab: 'hosts' });
          }
        }
      }
    },
    [applyWorkspaceSwitch, notify, sshStatus?.connected, sshStatus?.session, workspaceData.activeId]
  );

  const quickOpenFolder = useCallback(async () => {
    setWsPopoverOpen(false);
    if (
      typeof window !== 'undefined' &&
      window.devatlasDesktop?.isDesktop &&
      typeof window.devatlasDesktop?.pickDirectory === 'function'
    ) {
      const picked = await window.devatlasDesktop.pickDirectory({
        title: tGlobal('workspace.fs.title'),
        defaultPath: state?.project?.root || undefined,
      });
      if (!picked) return;
      try {
        const res = await api.openWorkspace({ root: picked, activate: true, stopRunning: false });
        applyWorkspaceSwitch(res);
      } catch (err) {
        if (err && (err.status === 409 || err.data?.requiresConfirm)) {
          setWsConfirmStop({
            runningCount: Number(err.data?.runningCount) || 1,
            retry: async () => {
              const res = await api.openWorkspace({
                root: picked,
                activate: true,
                stopRunning: true,
              });
              applyWorkspaceSwitch(res);
            },
          });
        } else {
          notify(err?.message || tGlobal('common.operationFailed'), 'error');
          if (ws.kind === 'ssh') {
            setSshModal({ open: true, tab: 'hosts' });
          }
        }
      }
      return;
    }
    setWsModal({ open: true, tab: 'open' });
  }, [applyWorkspaceSwitch, notify, state?.project?.root]);

  const openInNewWindow = useCallback(
    async (opts = {}) => {
      setWsPopoverOpen(false);
      try {
        if (typeof window !== 'undefined' && typeof window.devatlasDesktop?.openNewWindow === 'function') {
          const res = await window.devatlasDesktop.openNewWindow(opts);
          if (res && res.ok === false) throw new Error(res.error || '打开新窗口失败');
          notify(isEnglishNow() ? 'Opening new DevAtlas window…' : '正在打开新的 DevAtlas 窗口…', 'ok');
          return;
        }
        try {
          await api.openNewWindow(opts);
          notify(isEnglishNow() ? 'Opening new DevAtlas window…' : '正在打开新的 DevAtlas 窗口…', 'ok');
        } catch {
          window.open(window.location.origin, '_blank', 'noopener');
        }
      } catch (err) {
        notify(err?.message || '打开新窗口失败', 'error');
      }
    },
    [notify]
  );

  // 若本窗口是通过「在新窗口打开 SSH 远端」拉起的（URL 带 ?autoSsh=...），启动后自动连接远端工作区。
  const autoSshRanRef = useRef(false);
  useEffect(() => {
    if (autoSshRanRef.current) return;
    let encoded = '';
    try {
      const params = new URLSearchParams(window.location.search || '');
      encoded = params.get('autoSsh') || '';
    } catch {}
    if (!encoded) return;
    autoSshRanRef.current = true;
    try {
      const cleanUrl = window.location.pathname;
      window.history.replaceState({}, '', cleanUrl);
    } catch {}
    let sshPayload = null;
    try {
      const std = encoded.replace(/-/g, '+').replace(/_/g, '/');
      const bin = atob(std);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      sshPayload = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return;
    }
    if (!sshPayload || (!sshPayload.host && !sshPayload.alias && !sshPayload.hostName)) return;
    notify(
      isEnglishNow()
        ? `Connecting to SSH ${sshPayload.host || sshPayload.hostName}:${sshPayload.remoteRoot || '~'}…`
        : `正在连接 SSH 远端 ${sshPayload.host || sshPayload.hostName}:${sshPayload.remoteRoot || '~'}…`,
      'info'
    );
    api
      .connectSsh({ ...sshPayload, stopRunning: true })
      .then((res) => {
        bootingAutoSshRef.current = false;
        if (res?.session) {
          setSshStatus((prev) => ({ ...prev, connected: true, session: res.session }));
        }
        setExplorerOpen(true);
        applyWorkspaceSwitchRef.current?.({ workspace: res?.workspace });
      })
      .catch((err) => {
        bootingAutoSshRef.current = false;
        notify(err?.message || '新窗口连接 SSH 失败', 'error');
      });
  }, [notify]);

  const applyWorkspaceSwitchRef = useRef(applyWorkspaceSwitch);
  applyWorkspaceSwitchRef.current = applyWorkspaceSwitch;

  useEffect(() => {
    if (!wsPopoverOpen) return;
    const onDown = (event) => {
      if (wsPopoverRef.current && !wsPopoverRef.current.contains(event.target)) {
        setWsPopoverOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [wsPopoverOpen]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.devatlasDesktop?.onMenuAction !== 'function') {
      return;
    }
    const unsub = window.devatlasDesktop.onMenuAction((action) => {
      if (action === 'open-workspace') setWsModal({ open: true, tab: 'open' });
      else if (action === 'manage-workspaces') setWsModal({ open: true, tab: 'list' });
      else if (action === 'migrate-workspace') setWsModal({ open: true, tab: 'migrate' });
      else if (action === 'install-clis') setCliSetupOpen(true);
    });
    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let socket = null;
    let retry = null;
    let attempts = 0;

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
      socket.onopen = () => {
        attempts = 0;
        setConnected(true);
      };
      socket.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (message.type === 'state' && message.state) {
          setState((previous) => {
            if (!previous) return message.state;
            const sameNodes =
              Array.isArray(previous.nodes) &&
              Array.isArray(message.state.nodes) &&
              JSON.stringify(previous.nodes) === JSON.stringify(message.state.nodes);
            return sameNodes ? { ...message.state, nodes: previous.nodes } : message.state;
          });
          if (Array.isArray(message.state.timelineRuns)) setTimelineRuns(message.state.timelineRuns);
          if (Array.isArray(message.state.dispatches)) setMasterDispatches(message.state.dispatches);
          if (Array.isArray(message.state.dispatchQueue)) setMasterQueue(message.state.dispatchQueue);
          if (Array.isArray(message.state.intakeHandoffs)) {
            setIntakeHandoffs(message.state.intakeHandoffs);
          }
        }
        if (message.type === 'workspace-switched') {
          applyWorkspaceSwitchRef.current({
            workspace: message.workspace,
            state: message.state,
          });
        }
        if (message.type === 'timeline-runs' && Array.isArray(message.runs)) {
          setTimelineRuns(message.runs);
        }
        if (message.type === 'timeline-run' && message.run?.id) {
          const incoming = message.run;
          setTimelineRuns((previous) => {
            const index = previous.findIndex((item) => item?.id === incoming.id);
            if (index < 0) return [...previous, incoming];
            const next = previous.slice();
            next[index] = { ...next[index], ...incoming };
            return next;
          });
        }
        if (message.type === 'status') {
          setState((previous) => {
            if (!previous) return previous;
            // 主 Chat 是虚拟会话，不在 nodes[] 内，需要单独同步状态（保持 previous.nodes 引用不变）。
            if (previous.masterChat && previous.masterChat.id === message.convId) {
              return {
                ...previous,
                masterChat: {
                  ...previous.masterChat,
                  status: message.status,
                  lastExitCode: message.exitCode ?? previous.masterChat.lastExitCode,
                  startedAt: message.startedAt ?? previous.masterChat.startedAt,
                  lastActiveAt: message.lastActiveAt ?? previous.masterChat.lastActiveAt,
                  startedBefore:
                    message.startedAt || isLive(message.status)
                      ? true
                      : previous.masterChat.startedBefore,
                },
              };
            }
            // Tier-1 入口 Agent 同为虚拟会话，同步状态时不触碰 previous.nodes。
            if (
              Array.isArray(previous.intakeChats) &&
              previous.intakeChats.some((c) => c && c.id === message.convId)
            ) {
              return {
                ...previous,
                intakeChats: previous.intakeChats.map((c) =>
                  c && c.id === message.convId
                    ? {
                        ...c,
                        status: message.status,
                        lastExitCode: message.exitCode ?? c.lastExitCode,
                        startedAt: message.startedAt ?? c.startedAt,
                        lastActiveAt: message.lastActiveAt ?? c.lastActiveAt,
                        startedBefore:
                          message.startedAt || isLive(message.status) ? true : c.startedBefore,
                      }
                    : c
                ),
              };
            }
            return applyStatus(previous, message);
          });
        }
        if (message.type === 'master-approvals' && Array.isArray(message.approvals)) {
          setMasterApprovals(message.approvals);
        }
        if (message.type === 'master-dispatches' && Array.isArray(message.dispatches)) {
          setMasterDispatches(message.dispatches);
        }
        if (message.type === 'master-queue' && Array.isArray(message.queue)) {
          setMasterQueue(message.queue);
        }
        if (message.type === 'intake-handoffs' && Array.isArray(message.handoffs)) {
          setIntakeHandoffs(message.handoffs);
        }
        if (message.type === 'ssh-status' && message.status) {
          setSshStatus(message.status);
        }
        if (message.type === 'ssh-port-auto-forwarded' && message.forward) {
          const fwd = message.forward;
          const url = fwd.url || `http://127.0.0.1:${fwd.localPort}`;
          notify(
            isEnglishNow()
              ? `Auto-forwarded remote :${fwd.remotePort} → ${url}`
              : `⚡ 已自动转发远端 :${fwd.remotePort} → ${url}`,
            'ok',
            {
              label: isEnglishNow() ? '↗ Open in Browser' : '↗ 本地浏览器打开',
              onClick: () => {
                api.openLink(url).catch(() => {
                  window.open(url, '_blank', 'noopener');
                });
              },
            }
          );
        }
        if (message.type === 'notice') notify(message.message, message.level === 'info' ? 'info' : 'error');
        if (message.type === 'conv-handoff' && message.convId) {
          setHandoffLocks((previous) => {
            const next = { ...previous };
            if (message.locked) {
              next[message.convId] = {
                locked: true,
                linkIds: Array.isArray(message.linkIds) ? message.linkIds : [],
              };
            } else {
              delete next[message.convId];
            }
            return next;
          });
        }
        if (message.type === 'handoff-locks') {
          const locks = message.locks && typeof message.locks === 'object' ? message.locks : {};
          const next = {};
          for (const [convId, lock] of Object.entries(locks)) {
            if (lock?.locked) {
              next[convId] = {
                locked: true,
                linkIds: Array.isArray(lock.linkIds) ? lock.linkIds : [],
              };
            }
          }
          setHandoffLocks(next);
        }
        if (message.type === 'flow-state' && message.flowState) {
          setFlowState(message.flowState);
        }
        if (message.type === 'cli-notifications') {
          setNotifications(Array.isArray(message.list) ? message.list : []);
        }
        if (message.type === 'cli-install' && message.job) {
          setCliInstallJob(message.job);
        }
        if (message.type === 'cli-notification' && message.notification?.id) {
          const incoming = message.notification;
          // 新通知置顶并按 id 去重；自动展开面板，避免用户错过。
          setNotifications((previous) => [
            incoming,
            ...previous.filter((item) => item.id !== incoming.id),
          ]);
          setNotifOpen(true);
          try {
            localStorage.setItem('devatlas.notif.open', '1');
          } catch {}
        }
      };
      socket.onclose = (ev) => {
        if (disposed) return;
        setConnected(false);
        const fastSwitch = ev && ev.code === 4001;
        attempts = fastSwitch ? 0 : attempts + 1;
        retry = window.setTimeout(connect, fastSwitch ? 80 : Math.min(6000, 500 * attempts));
      };
      socket.onerror = () => {
        try {
          socket.close();
        } catch {}
      };
    };

    connect();
    return () => {
      disposed = true;
      window.clearTimeout(retry);
      if (socket) socket.close();
    };
  }, [notify]);

  const active = useMemo(() => findConversation(state, activeConvId), [state, activeConvId]);
  const activeNodeId = active?.node?.id || null;
  const selectedNode = useMemo(
    () => state?.nodes?.find((node) => node.id === selectedNodeId) || active?.node || null,
    [active?.node, selectedNodeId, state?.nodes]
  );

  useEffect(() => {
    if (activeConvId && state && !active) {
      setActiveConvId(null);
      setDockOpen(false);
    }
  }, [active, activeConvId, state]);

  useEffect(() => {
    if (selectedNodeId && state && !selectedNode) setSelectedNodeId(null);
  }, [selectedNode, selectedNodeId, state]);

  const runningCount = useMemo(
    () =>
      (state?.nodes || []).reduce(
        (sum, node) => sum + (node.conversations || []).filter((conv) => isLive(conv.status)).length,
        0
      ),
    [state]
  );

  useEffect(() => {
    const projectName = state?.project?.name;
    const base = isEn ? 'DevAtlas · Agent Atlas' : 'DevAtlas · 开发图谱';
    const titled = projectName ? `${projectName} — ${base}` : base;
    const fullTitle = runningCount > 0 ? `(${runningCount}) ${titled}` : titled;
    document.title = fullTitle;
    if (typeof window !== 'undefined' && typeof window.devatlasDesktop?.setTitle === 'function') {
      window.devatlasDesktop.setTitle(fullTitle);
    }
  }, [isEn, runningCount, state?.project?.name]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') {
        // 安装引导层级最高（z-index 390），先关它，再处理工作区 / Skill / 通知 / 设置 / 终端。
        if (cliSetupOpen) closeCliSetup();
        else if (guideOpen) closeGuide({ dontShowAgain: true });
        else if (sshModal.open) setSshModal((prev) => ({ ...prev, open: false }));
        else if (wsConfirmStop) setWsConfirmStop(null);
        else if (wsModal.open) setWsModal((prev) => ({ ...prev, open: false }));
        else if (wsPopoverOpen) setWsPopoverOpen(false);
        else if (skillModal.open) setSkillModal((prev) => ({ ...prev, open: false }));
        else if (previewNotif) setPreviewNotif(null);
        else if (settingsOpen) setSettingsOpen(false);
        else if (roadmapFullscreen) setRoadmapFullscreen(false);
        else if (dockOpen) setDockOpen(false);
      }
      if (event.key === '`' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        setDockOpen((value) => !value);
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        String(event.key).toLowerCase() === 'b'
      ) {
        const el = document.activeElement;
        if (!el?.closest?.('input, textarea, select, .xterm-helper-textarea')) {
          event.preventDefault();
          setExplorerOpen((prev) => {
            const next = !prev;
            try {
              localStorage.setItem('devatlas.explorer.open', next ? '1' : '0');
            } catch {}
            return next;
          });
        }
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        String(event.key).toLowerCase() === 'n'
      ) {
        event.preventDefault();
        openInNewWindow({});
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        String(event.key).toLowerCase() === 'o'
      ) {
        event.preventDefault();
        setWsPopoverOpen(false);
        setWsModal({ open: true, tab: 'list' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    cliSetupOpen,
    closeCliSetup,
    closeGuide,
    dockOpen,
    guideOpen,
    openInNewWindow,
    previewNotif,
    roadmapFullscreen,
    settingsOpen,
    skillModal.open,
    sshModal.open,
    wsConfirmStop,
    wsModal.open,
    wsPopoverOpen,
  ]);

  const ensureAgentStarted = useCallback(
    async (convId, { kind = 'conv', cliType = 'claude' } = {}) => {
      if (!convId) return;
      if (cliType !== 'shell' && clis && !anyAiCliFound(clis)) return;
      if (startingIdsRef.current.has(convId)) return;
      startingIdsRef.current.add(convId);
      try {
        await api.startConversation(convId, 112, 32);
        if (kind === 'master') {
          setMasterEpoch((value) => value + 1);
        } else if (kind === 'intake') {
          setIntakeEpochs((prev) => ({ ...prev, [convId]: (prev[convId] || 0) + 1 }));
        } else {
          setEpoch((value) => value + 1);
        }
      } catch (error) {
        if (/未找到.*CLI|not found.*CLI/i.test(error?.message || '')) setCliSetupOpen(true);
      } finally {
        startingIdsRef.current.delete(convId);
      }
    },
    [clis]
  );

  const openConv = useCallback(
    (nodeId, convId) => {
      setSelectedNodeId(nodeId);
      setActiveConvId(convId);
      setDockOpen(true);
      setInspectorOpen(true);
      if (!convId) return;
      manualStoppedRef.current.delete(convId);
      const found = findConversation(state, convId);
      if (!found || (found.conv.windowMode !== 'multi' && !isLive(found.conv.status) && found.conv.status !== 'stopping')) {
        ensureAgentStarted(convId, {
          kind: 'conv',
          cliType: found?.conv?.cliType || selectedCli,
        });
      }
    },
    [ensureAgentStarted, selectedCli, state]
  );

  const openFolder = useCallback(
    async (convId) => {
      try {
        const result = await api.openFolder(convId || activeConvId || undefined);
        notify(isEnglishNow() ? `Opened ${result.dir}` : `已打开 ${result.dir}`, 'ok');
      } catch (error) {
        notify(error.message);
      }
    },
    [activeConvId, notify]
  );

  const start = useCallback(async () => {
    if (!activeConvId) return;
    setBusy(true);
    try {
      await api.startConversation(activeConvId, 112, 32);
      setEpoch((value) => value + 1);
    } catch (error) {
      notify(error.message);
      // CLI 未安装：直接给出可复制的安装指引，而不是只丢一条报错。
      if (/未找到.*CLI|not found.*CLI/i.test(error?.message || '')) setCliSetupOpen(true);
    } finally {
      setBusy(false);
    }
  }, [activeConvId, notify]);

  const stop = useCallback(async () => {
    if (!activeConvId) return;
    setBusy(true);
    try {
      await api.stopConversation(activeConvId);
      const en = isEnglishNow();
      if (active?.conv?.cliType === 'shell') notify(en ? 'Bash terminal stopped' : 'Bash 终端已停止');
      else notify(en ? 'Stopped — summarizing and updating the task card…' : '已停止，正在总结并更新任务卡…');
    } catch (error) {
      notify(error.message);
    } finally {
      setBusy(false);
    }
  }, [active?.conv?.cliType, activeConvId, notify]);

  const restart = useCallback(async () => {
    if (!activeConvId) return;
    setBusy(true);
    try {
      await api.restartConversation(activeConvId, 112, 32);
      setEpoch((value) => value + 1);
    } catch (error) {
      notify(error.message);
    } finally {
      setBusy(false);
    }
  }, [activeConvId, notify]);

  const reset = useCallback(async () => {
    if (!activeConvId) return;
    const cli = cliMeta(active?.conv?.cliType, getLang());
    if (!(await confirmDialog(tGlobal('dock.newSessionConfirm', { cli: cli.label })))) return;
    setBusy(true);
    try {
      await api.resetConversation(activeConvId);
      setEpoch((value) => value + 1);
      notify(
        isEnglishNow()
          ? `New ${cli.label} session ready — click Start`
          : `已准备新的 ${cli.label} 会话，点击启动即可`,
        'ok'
      );
    } catch (error) {
      notify(error.message);
    } finally {
      setBusy(false);
    }
  }, [active?.conv?.cliType, activeConvId, notify]);

  // ---------------- Global Master Chat ----------------
  const masterId = state?.masterChat?.id || 'master-chat';

  const startMaster = useCallback(async () => {
    if (masterBusy) return;
    manualStoppedRef.current.delete(masterId);
    setInspectorOpen(true);
    changeRightTab('master');
    setMasterBusy(true);
    try {
      await api.startConversation(masterId, 112, 32);
      setMasterEpoch((value) => value + 1);
    } catch (error) {
      notify(error.message);
      if (/未找到.*CLI|not found.*CLI/i.test(error?.message || '')) setCliSetupOpen(true);
    } finally {
      setMasterBusy(false);
    }
  }, [changeRightTab, masterBusy, masterId, notify]);

  const restartMaster = useCallback(async () => {
    if (masterBusy) return;
    setMasterBusy(true);
    try {
      await api.restartConversation(masterId, 112, 32);
      setMasterEpoch((value) => value + 1);
    } catch (error) {
      notify(error.message);
    } finally {
      setMasterBusy(false);
    }
  }, [masterBusy, masterId, notify]);

  const stopMaster = useCallback(async () => {
    if (masterBusy) return;
    manualStoppedRef.current.add(masterId);
    setMasterBusy(true);
    try {
      await api.stopConversation(masterId);
      notify(
        isEnglishNow()
          ? 'Master Chat stopping — global actions are paused until it exits'
          : '主 Chat 正在停止，全局操作在进程退出前暂停',
        'info'
      );
    } catch (error) {
      notify(error.message);
    } finally {
      setMasterBusy(false);
    }
  }, [masterBusy, masterId, notify]);

  const resetMaster = useCallback(async () => {
    if (masterBusy) return;
    if (!(await confirmDialog(tGlobal('master.resetConfirm')))) return;
    setMasterBusy(true);
    try {
      await api.resetConversation(masterId);
      setMasterEpoch((value) => value + 1);
      notify(tGlobal('master.resetDone'), 'ok');
    } catch (error) {
      notify(error.message);
    } finally {
      setMasterBusy(false);
    }
  }, [masterBusy, masterId, notify]);

  const updateMaster = useCallback(
    async (patch) => {
      setMasterBusy(true);
      try {
        const result = await api.updateMaster(patch);
        if (result?.masterChat) {
          setState((previous) =>
            previous ? { ...previous, masterChat: result.masterChat } : previous
          );
        }
        if (patch?.requireApproval !== undefined) {
          notify(
            patch.requireApproval
              ? tGlobal('master.approvalOnToast')
              : tGlobal('master.approvalOffToast'),
            'ok'
          );
        } else if (patch?.autoDispatch !== undefined) {
          notify(
            patch.autoDispatch
              ? tGlobal('master.autoDispatchOnToast')
              : tGlobal('master.autoDispatchOffToast'),
            'ok'
          );
        } else if (patch?.autoReport !== undefined) {
          notify(
            patch.autoReport
              ? tGlobal('master.autoReportOnToast')
              : tGlobal('master.autoReportOffToast'),
            'ok'
          );
        } else if (patch?.interruptOnReport !== undefined) {
          notify(
            patch.interruptOnReport
              ? isEnglishNow()
                ? 'Queue real-time interrupt enabled — Master is interrupted on new worker results'
                : '已开启队列实时打断：分控有新回报时将实时通知并打断主控'
              : isEnglishNow()
                ? 'Queue real-time interrupt paused — Master will be notified when idle'
                : '已切换为仅空闲通知：分控回报将静默入队，待主控空闲时通知',
            'ok'
          );
        } else if (patch?.cliType) {
          notify(tGlobal('master.cliUpdatedToast'), 'ok');
        }
        return result;
      } catch (error) {
        notify(error.message);
        throw error;
      } finally {
        setMasterBusy(false);
      }
    },
    [notify]
  );

  const approveMaster = useCallback(
    async (id) => {
      try {
        const result = await api.approveMasterAction(id);
        if (result?.approval) {
          setMasterApprovals((previous) =>
            previous.map((item) =>
              item && item.id === id ? { ...item, ...result.approval } : item
            )
          );
        }
        if (result?.ok) notify(tGlobal('master.approvedToast'), 'ok');
        else notify(result?.error || tGlobal('common.operationFailed'), 'error');
        return result;
      } catch (error) {
        notify(error.message);
        throw error;
      }
    },
    [notify]
  );

  const rejectMaster = useCallback(
    async (id, reason = '') => {
      try {
        const result = await api.rejectMasterAction(id, reason);
        if (result?.approval) {
          setMasterApprovals((previous) =>
            previous.map((item) =>
              item && item.id === id ? { ...item, ...result.approval } : item
            )
          );
        }
        notify(tGlobal('master.rejectedToast'), 'ok');
        return result;
      } catch (error) {
        notify(error.message);
        throw error;
      }
    },
    [notify]
  );

  const clearMasterApprovals = useCallback(async () => {
    try {
      const result = await api.clearMasterApprovals();
      if (Array.isArray(result?.approvals)) setMasterApprovals(result.approvals);
      notify(tGlobal('master.clearedToast'), 'ok');
    } catch (error) {
      notify(error.message);
    }
  }, [notify]);

  const cancelMasterDispatch = useCallback(
    async (id) => {
      try {
        const result = await api.cancelMasterDispatch(id);
        if (result?.dispatch) {
          setMasterDispatches((previous) =>
            previous.map((item) => (item && item.id === id ? { ...item, ...result.dispatch } : item))
          );
        }
        notify(tGlobal('master.dispatchCancelledToast'), 'ok');
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const retryMasterDispatch = useCallback(
    async (id) => {
      try {
        const result = await api.retryMasterDispatch(id);
        if (result?.dispatch) {
          setMasterDispatches((previous) =>
            previous.map((item) => (item && item.id === id ? { ...item, ...result.dispatch } : item))
          );
        }
        notify(tGlobal('master.dispatchRetriedToast'), 'ok');
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const clearMasterDispatches = useCallback(async () => {
    try {
      const result = await api.clearMasterDispatches();
      if (Array.isArray(result?.dispatches)) setMasterDispatches(result.dispatches);
      notify(tGlobal('master.dispatchClearedToast'), 'ok');
    } catch (error) {
      notify(error.message);
    }
  }, [notify]);

  const notifyMasterQueue = useCallback(
    async (forceInterrupt = true) => {
      try {
        const result = await api.notifyMasterQueue(forceInterrupt);
        if (Array.isArray(result?.queue?.items)) setMasterQueue(result.queue.items);
        notify(
          result?.ok
            ? isEnglishNow()
              ? 'Queue update signal sent to Master'
              : '已向主控发送回报队列更新通知'
            : isEnglishNow()
              ? 'No unconsumed queue items to notify'
              : '当前没有待通知的回报队列项',
          result?.ok ? 'ok' : 'info'
        );
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const dismissMasterQueueItem = useCallback(
    async (ref) => {
      try {
        const result = await api.dismissMasterQueueItem(ref, 'dismissed by user');
        if (result?.item) {
          setMasterQueue((prev) =>
            prev.map((item) => (item && item.id === result.item.id ? { ...item, ...result.item } : item))
          );
        }
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const clearMasterQueue = useCallback(async () => {
    try {
      const result = await api.clearMasterQueue();
      if (Array.isArray(result?.items)) setMasterQueue(result.items);
      notify(
        isEnglishNow() ? 'Cleared resolved queue items' : '已清理已签收/已忽略的队列记录',
        'ok'
      );
    } catch (error) {
      notify(error.message);
    }
  }, [notify]);

  // ---------------- Tier-1 Intake Agents (Grill-Me -> Master) ----------------
  const createIntake = useCallback(
    async (opts = {}) => {
      if (masterBusy) return null;
      setInspectorOpen(true);
      changeRightTab('master');
      setMasterBusy(true);
      try {
        const defaultAiCli =
          selectedCli && selectedCli !== 'shell'
            ? selectedCli
            : state?.masterChat?.cliType && state.masterChat.cliType !== 'shell'
              ? state.masterChat.cliType
              : 'claude';
        const res = await api.createIntakeChat({
          cliType: opts.cliType || defaultAiCli,
          deliveryMode: opts.deliveryMode || 'wait_master',
          ...(opts.title ? { title: opts.title } : {}),
        });
        const created = res?.intake;
        if (created?.id) {
          setSelectedMasterAgentId(created.id);
          if (opts.autoStart !== false) {
            try {
              await api.startConversation(created.id, 112, 32);
              setIntakeEpochs((prev) => ({ ...prev, [created.id]: (prev[created.id] || 0) + 1 }));
            } catch (startErr) {
              if (/未找到.*CLI|not found.*CLI/i.test(startErr?.message || '')) {
                setCliSetupOpen(true);
              }
            }
          }
        }
        return created || null;
      } catch (error) {
        notify(error.message);
        return null;
      } finally {
        setMasterBusy(false);
      }
    },
    [changeRightTab, masterBusy, notify, selectedCli, state?.masterChat?.cliType]
  );

  const updateIntake = useCallback(
    async (id, patch) => {
      if (!id) return null;
      try {
        const res = await api.updateIntakeChat(id, patch);
        if (patch?.deliveryMode) {
          notify(tGlobal('intake.modeUpdatedToast'), 'ok');
        } else if (patch?.cliType) {
          notify(tGlobal('intake.cliUpdatedToast'), 'ok');
        }
        return res?.intake || null;
      } catch (error) {
        notify(error.message);
        return null;
      }
    },
    [notify]
  );

  const deleteIntake = useCallback(
    async (id) => {
      if (!id) return;
      try {
        await api.deleteIntakeChat(id);
        setSelectedMasterAgentId((prev) => (prev === id ? masterId : prev));
        notify(tGlobal('intake.deletedToast'), 'ok');
      } catch (error) {
        notify(error.message);
      }
    },
    [masterId, notify]
  );

  const startIntake = useCallback(
    async (id) => {
      if (!id || masterBusy) return;
      manualStoppedRef.current.delete(id);
      setMasterBusy(true);
      try {
        await api.startConversation(id, 112, 32);
        setIntakeEpochs((prev) => ({ ...prev, [id]: (prev[id] || 0) + 1 }));
      } catch (error) {
        notify(error.message);
        if (/未找到.*CLI|not found.*CLI/i.test(error?.message || '')) setCliSetupOpen(true);
      } finally {
        setMasterBusy(false);
      }
    },
    [masterBusy, notify]
  );

  const restartIntake = useCallback(
    async (id) => {
      if (!id || masterBusy) return;
      setMasterBusy(true);
      try {
        await api.restartConversation(id, 112, 32);
        setIntakeEpochs((prev) => ({ ...prev, [id]: (prev[id] || 0) + 1 }));
      } catch (error) {
        notify(error.message);
      } finally {
        setMasterBusy(false);
      }
    },
    [masterBusy, notify]
  );

  const stopIntake = useCallback(
    async (id) => {
      if (!id || masterBusy) return;
      manualStoppedRef.current.add(id);
      setMasterBusy(true);
      try {
        await api.stopConversation(id);
        notify(tGlobal('intake.stoppedToast'), 'info');
      } catch (error) {
        notify(error.message);
      } finally {
        setMasterBusy(false);
      }
    },
    [masterBusy, notify]
  );

  const resetIntake = useCallback(
    async (id) => {
      if (!id || masterBusy) return;
      if (!(await confirmDialog(tGlobal('intake.resetConfirm')))) return;
      setMasterBusy(true);
      try {
        await api.resetConversation(id);
        setIntakeEpochs((prev) => ({ ...prev, [id]: (prev[id] || 0) + 1 }));
        notify(tGlobal('intake.resetDone'), 'ok');
      } catch (error) {
        notify(error.message);
      } finally {
        setMasterBusy(false);
      }
    },
    [masterBusy, notify]
  );

  const deliverIntakeHandoff = useCallback(
    async (id, forceInterrupt = false) => {
      try {
        const res = await api.deliverIntakeHandoff(id, forceInterrupt);
        if (res?.ok) {
          notify(
            forceInterrupt
              ? tGlobal('intake.interruptedDeliveredToast')
              : tGlobal('intake.deliveredToast'),
            'ok'
          );
        }
        return res;
      } catch (error) {
        notify(error.message);
        return null;
      }
    },
    [notify]
  );

  const cancelIntakeHandoff = useCallback(
    async (id, reason = '') => {
      try {
        await api.cancelIntakeHandoff(id, reason);
        notify(tGlobal('intake.cancelledToast'), 'ok');
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const clearIntakeHandoffs = useCallback(async () => {
    try {
      const res = await api.clearIntakeHandoffs();
      if (Array.isArray(res?.handoffs)) setIntakeHandoffs(res.handoffs);
      notify(tGlobal('intake.clearedToast'), 'ok');
    } catch (error) {
      notify(error.message);
    }
  }, [notify]);

  // ---------------- 文件浏览器 + 多格式安全预览（严格大小/标签数/内存上限） ----------------
  const toggleExplorer = useCallback(() => {
    setExplorerOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('devatlas.explorer.open', next ? '1' : '0');
      } catch {}
      return next;
    });
  }, []);

  const resizeExplorer = useCallback((nextWidth) => {
    const clamped = Math.max(200, Math.min(520, Math.round(Number(nextWidth) || 258)));
    setExplorerWidth(clamped);
    try {
      localStorage.setItem('devatlas.explorer.width', String(clamped));
    } catch {}
  }, []);

  const enforcePreviewMemoryBudget = useCallback((list, keepPath, maxMemoryMB) => {
    const capBytes = (Number(maxMemoryMB) || 32) * 1024 * 1024;
    const calcBytes = (items) =>
      items.reduce((sum, item) => {
        let b = 0;
        if (typeof item?.content === 'string') b += item.content.length * 2;
        if (typeof item?.draft === 'string' && item.draft !== item.content) b += item.draft.length * 2;
        return sum + b;
      }, 0);
    if (calcBytes(list) <= capBytes) return list;
    const next = list.map((t) => ({ ...t }));
    // 按 LRU 从最久未访问的干净非当前标签释放文本缓存，防止内存无限增长
    const candidates = next
      .filter((t) => t.relPath !== keepPath && !t.dirty && (t.content || t.draft))
      .sort((a, b) => (a.lastAccess || 0) - (b.lastAccess || 0));
    for (const target of candidates) {
      if (calcBytes(next) <= capBytes) break;
      target.content = '';
      target.draft = '';
      target.evicted = true;
    }
    return next;
  }, []);

  const openFileInPreview = useCallback(
    async (relPathRaw) => {
      const relPath = String(relPathRaw || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
      if (!relPath) return;
      const name = relPath.split('/').pop() || relPath;
      const now = Date.now();
      const maxTabs = Math.max(2, Number(fileLimits.maxOpenTabs) || 8);

      let needsLoad = true;
      setPreviewTabs((prev) => {
        const exists = prev.find((t) => t.relPath === relPath);
        if (exists) {
          needsLoad = Boolean(exists.evicted || exists.error);
          return prev.map((t) =>
            t.relPath === relPath
              ? { ...t, lastAccess: now, loading: needsLoad ? true : t.loading, error: '' }
              : t
          );
        }
        let next = prev.slice();
        if (next.length >= maxTabs) {
          const cleanOldest = next
            .filter((t) => !t.dirty)
            .sort((a, b) => (a.lastAccess || 0) - (b.lastAccess || 0))[0];
          const victim = cleanOldest || next[0];
          if (victim) next = next.filter((t) => t.relPath !== victim.relPath);
        }
        next.push({
          relPath,
          name,
          size: 0,
          previewKind: 'code',
          language: 'plaintext',
          content: '',
          draft: '',
          dirty: false,
          loading: true,
          error: '',
          evicted: false,
          lastAccess: now,
        });
        return next;
      });
      setActivePreviewPath(relPath);

      if (!needsLoad) return;
      try {
        const res = await api.readFileText(relPath);
        setPreviewTabs((prev) => {
          const updated = prev.map((t) =>
            t.relPath === relPath
              ? {
                  ...t,
                  ...res,
                  draft: res.content || '',
                  dirty: false,
                  loading: false,
                  error: '',
                  evicted: false,
                  lastAccess: Date.now(),
                }
              : t
          );
          return enforcePreviewMemoryBudget(updated, relPath, fileLimits.maxMemoryMB);
        });
      } catch (err) {
        setPreviewTabs((prev) =>
          prev.map((t) =>
            t.relPath === relPath
              ? { ...t, loading: false, error: err?.message || '读取文件失败' }
              : t
          )
        );
      }
    },
    [enforcePreviewMemoryBudget, fileLimits.maxMemoryMB, fileLimits.maxOpenTabs]
  );

  const selectPreviewTab = useCallback(
    (relPath) => {
      const hit = previewTabs.find((t) => t.relPath === relPath);
      if (hit?.evicted) {
        openFileInPreview(relPath);
        return;
      }
      setActivePreviewPath(relPath);
      setPreviewTabs((prev) =>
        prev.map((t) => (t.relPath === relPath ? { ...t, lastAccess: Date.now() } : t))
      );
    },
    [openFileInPreview, previewTabs]
  );

  const closePreviewTab = useCallback((relPath) => {
    setPreviewTabs((prev) => {
      const next = prev.filter((t) => t.relPath !== relPath);
      setActivePreviewPath((cur) => {
        if (cur !== relPath) return cur;
        return next[next.length - 1]?.relPath || '';
      });
      return next;
    });
  }, []);

  const closeAllPreviewTabs = useCallback(() => {
    setPreviewTabs([]);
    setActivePreviewPath('');
  }, []);

  const updatePreviewTab = useCallback(
    (relPath, patch) => {
      setPreviewTabs((prev) => {
        const updated = prev.map((t) => (t.relPath === relPath ? { ...t, ...patch } : t));
        return enforcePreviewMemoryBudget(updated, relPath, fileLimits.maxMemoryMB);
      });
    },
    [enforcePreviewMemoryBudget, fileLimits.maxMemoryMB]
  );

  const evictPreviewMemory = useCallback(() => {
    setPreviewTabs((prev) =>
      prev.map((t) =>
        t.relPath === activePreviewPath || t.dirty
          ? t
          : { ...t, content: '', draft: '', evicted: true }
      )
    );
    notify(isEnglishNow() ? 'Released inactive preview buffers' : '已释放非当前标签的内存缓存', 'ok');
  }, [activePreviewPath, notify]);

  const saveFileLimits = useCallback(
    async (nextLimits) => {
      try {
        const res = await api.updateFileLimits(nextLimits);
        if (res?.limits) {
          setFileLimits(res.limits);
          setPreviewTabs((prev) =>
            enforcePreviewMemoryBudget(prev, activePreviewPath, res.limits.maxMemoryMB)
          );
        }
        notify(isEnglishNow() ? 'Preview & memory limits saved' : '已保存文件预览与内存上限设置', 'ok');
      } catch (err) {
        notify(err.message || '保存上限失败', 'error');
      }
    },
    [activePreviewPath, enforcePreviewMemoryBudget, notify]
  );

  // 终端 Ctrl+Click（SSH 远端模式）或右键「在内置预览器中打开」直达文件预览器
  useEffect(() => {
    const onOpenFileEvent = (event) => {
      const relPath = event?.detail?.relPath;
      if (!relPath) return;
      openFileInPreview(relPath);
    };
    window.addEventListener('devatlas:open-file', onOpenFileEvent);
    return () => window.removeEventListener('devatlas:open-file', onOpenFileEvent);
  }, [openFileInPreview]);

  // 切入主控或某个入口 Agent 时，若尚未运行则自动启动，无需再手动点一次启动按钮。
  const selectMasterAgent = useCallback(
    (agentId) => {
      if (!agentId) return;
      setSelectedMasterAgentId(agentId);
      manualStoppedRef.current.delete(agentId);
      if (agentId === masterId) {
        const mc = state?.masterChat;
        if (!mc || (!isLive(mc.status) && mc.status !== 'stopping')) {
          autoStartedMasterRef.current.add(agentId);
          ensureAgentStarted(agentId, { kind: 'master', cliType: mc?.cliType || 'claude' });
        }
        return;
      }
      const intake = (state?.intakeChats || []).find((c) => c && c.id === agentId);
      if (intake && !isLive(intake.status) && intake.status !== 'stopping') {
        autoStartedMasterRef.current.add(agentId);
        ensureAgentStarted(agentId, { kind: 'intake', cliType: intake.cliType || 'claude' });
      }
    },
    [ensureAgentStarted, masterId, state?.intakeChats, state?.masterChat]
  );

  // 首次打开或切回右侧「主 Chat」面板时，自动激活当前选中的主控 / 入口对话。
  useEffect(() => {
    if (!state || !inspectorOpen || rightTab !== 'master') return;
    if (bootingAutoSshRef.current) return;
    const targetId = selectedMasterAgentId || masterId;
    if (manualStoppedRef.current.has(targetId) || autoStartedMasterRef.current.has(targetId)) {
      return;
    }
    if (targetId === masterId) {
      const mc = state.masterChat;
      if (mc && !isLive(mc.status) && mc.status !== 'stopping') {
        autoStartedMasterRef.current.add(targetId);
        ensureAgentStarted(targetId, { kind: 'master', cliType: mc.cliType || 'claude' });
      }
      return;
    }
    const intake = (state.intakeChats || []).find((c) => c && c.id === targetId);
    if (intake && !isLive(intake.status) && intake.status !== 'stopping') {
      autoStartedMasterRef.current.add(targetId);
      ensureAgentStarted(targetId, { kind: 'intake', cliType: intake.cliType || 'claude' });
    }
  }, [ensureAgentStarted, inspectorOpen, masterId, rightTab, selectedMasterAgentId, state]);

  // 侧边栏关闭时收到新的待批准动作：用 toast 提醒，避免主 Chat 阻塞无人知晓。
  const pendingMasterCount = useMemo(
    () =>
      (Array.isArray(masterApprovals) ? masterApprovals : []).filter(
        (item) => item && item.status === 'pending'
      ).length,
    [masterApprovals]
  );
  const pendingMasterCountRef = useRef(0);
  useEffect(() => {
    const previous = pendingMasterCountRef.current;
    pendingMasterCountRef.current = pendingMasterCount;
    if (pendingMasterCount > previous && !inspectorOpen) {
      notify(tGlobal('master.newPendingToast', { count: pendingMasterCount }), 'info');
    }
  }, [inspectorOpen, notify, pendingMasterCount]);

  // 复杂画布会同时操作多个对话，需要按任意 convId 启停/重启（不局限于 activeConvId）。
  const startConv = useCallback(
    async (convId) => {
      if (!convId) return;
      setBusy(true);
      try {
        await api.startConversation(convId, 112, 32);
        setEpoch((value) => value + 1);
      } catch (error) {
        notify(error.message);
        if (/未找到.*CLI|not found.*CLI/i.test(error?.message || '')) setCliSetupOpen(true);
      } finally {
        setBusy(false);
      }
    },
    [notify]
  );

  const stopConv = useCallback(
    async (convId) => {
      if (!convId) return;
      setBusy(true);
      try {
        await api.stopConversation(convId);
        const target = findConversation(state, convId)?.conv;
        const en = isEnglishNow();
        if (target?.cliType === 'shell') notify(en ? 'Bash terminal stopped' : 'Bash 终端已停止', 'info');
        else
          notify(
            en ? 'Stopped — summarizing and updating the task card…' : '已停止，正在总结并更新任务卡…',
            'info'
          );
      } catch (error) {
        notify(error.message);
      } finally {
        setBusy(false);
      }
    },
    [notify, state]
  );

  const restartConv = useCallback(
    async (convId) => {
      if (!convId) return;
      setBusy(true);
      try {
        await api.restartConversation(convId, 112, 32);
        setEpoch((value) => value + 1);
        notify(isEnglishNow() ? 'Chat terminal restarted' : '已重启对话终端', 'ok');
      } catch (error) {
        notify(error.message);
      } finally {
        setBusy(false);
      }
    },
    [notify]
  );

  // extra 透传给后端，例如 { parentConvId: workspaceId }，让画布内新建的 CC 封装到当前顶层对话。
  const createConv = useCallback(async (nodeId, title, extra) => {
    const conv = await api.addConversation(nodeId, title, extra);
    return conv;
  }, []);

  // 每个顶层对话独立记住自己的窗口模式（单对话 / 多对话画布）。
  const setConvMode = useCallback(
    async (convId, nextMode) => {
      if (!convId) return null;
      try {
        return await api.updateConversation(convId, {
          windowMode: nextMode === 'multi' ? 'multi' : 'single',
        });
      } catch (error) {
        notify(error.message);
        return null;
      }
    },
    [notify]
  );

  const toggleNotifOpen = useCallback(() => {
    setNotifOpen((value) => {
      const next = !value;
      try {
        localStorage.setItem('devatlas.notif.open', next ? '1' : '0');
      } catch {}
      return next;
    });
  }, []);

  const markNotifRead = useCallback((id) => {
    setNotifications((previous) =>
      previous.map((item) => (item.id === id ? { ...item, read: true } : item))
    );
    api.markNotificationRead(id).catch(() => {});
  }, []);

  // 单击通知行：标记已读并打开三段式预览弹窗。
  const openNotification = useCallback(
    (item) => {
      if (!item) return;
      setPreviewNotif(item);
      if (!item.read) markNotifRead(item.id);
    },
    [markNotifRead]
  );

  // 直接跳转：子 CC 通知先打开父对话的多对话画布，让子 CLI 卡片立刻可见；主 Chat 通知切到右侧栏主 Chat。
  const openConvFromNotification = useCallback(
    async (item) => {
      if (!item) return;
      if (item.convId === masterId || item.nodeId === '__master__') {
        setInspectorOpen(true);
        changeRightTab('master');
        selectMasterAgent(masterId);
        if (!item.read) markNotifRead(item.id);
        setPreviewNotif(null);
        return;
      }
      if (
        item.nodeId === '__intake__' ||
        (Array.isArray(state?.intakeChats) &&
          state.intakeChats.some((c) => c && c.id === item.convId))
      ) {
        setInspectorOpen(true);
        changeRightTab('master');
        selectMasterAgent(item.convId);
        if (!item.read) markNotifRead(item.id);
        setPreviewNotif(null);
        return;
      }
      const found = findConversation(state, item.convId);
      const parentId = item.parentConvId || found?.conv?.parentConvId || null;
      if (parentId) {
        const parent = findConversation(state, parentId);
        if (parent?.conv?.windowMode !== 'multi') await setConvMode(parentId, 'multi');
        const nodeId = parent?.node?.id || item.nodeId || found?.node?.id;
        if (nodeId) openConv(nodeId, parentId);
      } else {
        const nodeId = item.nodeId || found?.node?.id;
        if (nodeId) openConv(nodeId, item.convId);
      }
      if (!item.read) markNotifRead(item.id);
      setPreviewNotif(null);
    },
    [changeRightTab, markNotifRead, masterId, openConv, selectMasterAgent, setConvMode, state]
  );

  // 通知全局快捷键：Alt+1..9 打开第 n 条通知，Alt+N 打开最新一条。
  // 必须放在 openConvFromNotification 声明之后：依赖数组在渲染期求值，
  // 提前引用会触发 TDZ ReferenceError。
  useEffect(() => {
    const onKey = (event) => {
      const el = document.activeElement;
      const tag = el?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        el?.isContentEditable ||
        el?.closest?.('.xterm-helper-textarea')
      ) {
        return;
      }
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      const isN = event.code === 'KeyN' || String(event.key).toLowerCase() === 'n';
      if (isN) {
        if (notifications[0]) {
          event.preventDefault();
          openConvFromNotification(notifications[0]);
        }
        return;
      }
      let digit = /^[1-9]$/.test(event.key) ? Number(event.key) : 0;
      if (!digit && /^Digit[1-9]$/.test(event.code || '')) digit = Number(event.code.slice(5));
      if (digit) {
        const item = notifications[digit - 1];
        if (item) {
          event.preventDefault();
          openConvFromNotification(item);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [notifications, openConvFromNotification]);

  const dismissNotification = useCallback(
    async (id) => {
      setNotifications((previous) => previous.filter((item) => item.id !== id));
      setPreviewNotif((previous) => (previous?.id === id ? null : previous));
      try {
        await api.dismissNotification(id);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const clearNotifications = useCallback(async () => {
    setNotifications([]);
    setPreviewNotif(null);
    try {
      await api.clearNotifications();
    } catch (error) {
      notify(error.message);
    }
  }, [notify]);

  // 右键菜单「⧉ 提取上下文」：提取后直接写入系统剪贴板，用户可立即粘贴。
  const extractContextToClipboard = useCallback(
    async (convId, customPrompt = '') => {
      if (!convId) {
        notify(isEnglishNow() ? 'Select a chat before extracting context' : '请先选择一个对话再提取上下文');
        return false;
      }
      try {
        const result = await api.extractContext(convId, customPrompt);
        const text = typeof result === 'string' ? result : result?.text;
        if (!text || !String(text).trim()) {
          throw new Error(isEnglishNow() ? 'No context to copy' : '没有可复制的上下文');
        }
        const ok = await writeClipboardText(String(text));
        if (!ok) {
          throw new Error(
            isEnglishNow()
              ? 'Failed to write to the clipboard — check browser clipboard permission'
              : '写入剪贴板失败，请检查浏览器剪贴板权限'
          );
        }
        notify(
          isEnglishNow()
            ? `Context copied — paste with ${MOD_KEY}V`
            : `已复制上下文，可直接 ${MOD_KEY}V`,
          'ok'
        );
        return true;
      } catch (error) {
        notify(error?.message || tGlobal('multiconv.extract.failed'));
        return false;
      }
    },
    [notify]
  );

  const addNode = useCallback(
    async (position) => {
      try {
        const node = await api.createNode({
          title: isEnglishNow() ? 'New Task Group' : '新任务组',
          x: Math.round(position?.x ?? 160),
          y: Math.round(position?.y ?? 140),
        });
        setSelectedNodeId(node.id);
        setInspectorOpen(true);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const addConversation = useCallback(
    async (nodeId, cliType) => {
      try {
        const conv = await api.addConversation(nodeId, undefined, {
          cliType: cliType || selectedCli,
        });
        openConv(nodeId, conv.id);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify, openConv, selectedCli]
  );

  const deleteConversation = useCallback(
    async (conv) => {
      try {
        await api.deleteConversation(conv.id);
        if (conv.id === activeConvId) {
          setActiveConvId(null);
          setDockOpen(false);
        }
        notify(
          isEnglishNow() ? `Chat “${conv.title}” deleted` : `已删除对话「${conv.title}」`,
          'ok'
        );
      } catch (error) {
        notify(error.message);
      }
    },
    [activeConvId, notify]
  );

  const renameConversation = useCallback(
    async (conv, title) => {
      const next = (title || '').trim();
      if (!next || next === conv.title) return;
      try {
        await api.updateConversation(conv.id, { title: next });
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const toggleTodoOpen = useCallback(() => {
    setTodoOpen((value) => {
      const next = !value;
      try {
        localStorage.setItem('devatlas.todo.open', next ? '1' : '0');
      } catch {}
      return next;
    });
  }, []);

  const addTodo = useCallback(
    async (text, groupId) => {
      try {
        await api.addTodo(text, groupId);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const moveTodo = useCallback(
    async (id, groupId, beforeId) => {
      try {
        await api.moveTodo(id, groupId, beforeId);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const addTodoGroup = useCallback(
    async (title) => {
      try {
        await api.addTodoGroup(title);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const renameTodoGroup = useCallback(
    async (id, title) => {
      try {
        await api.updateTodoGroup(id, { title });
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const deleteTodoGroup = useCallback(
    async (id) => {
      try {
        await api.deleteTodoGroup(id);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const toggleTodo = useCallback(
    async (id, done) => {
      try {
        await api.updateTodo(id, { done });
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const updateTodo = useCallback(
    async (id, patch) => {
      try {
        await api.updateTodo(id, patch);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const deleteTodo = useCallback(
    async (id) => {
      try {
        await api.deleteTodo(id);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const reorderTodo = useCallback(
    async (ids, groupId) => {
      try {
        await api.reorderTodos(ids, groupId);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const clearDoneTodos = useCallback(
    async (groupId) => {
      try {
        await api.clearDoneTodos(groupId);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const deleteNode = useCallback(
    async (nodeId) => {
      try {
        await api.deleteNode(nodeId);
        if (selectedNodeId === nodeId) setSelectedNodeId(null);
        if (activeNodeId === nodeId) {
          setActiveConvId(null);
          setDockOpen(false);
        }
        notify(isEnglishNow() ? 'Task group deleted' : '已删除任务组', 'ok');
      } catch (error) {
        notify(error.message);
      }
    },
    [activeNodeId, notify, selectedNodeId]
  );

  const saveNode = useCallback(
    async (nodeId, patch) => {
      try {
        await api.updateNode(nodeId, patch);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const refreshSkills = useCallback(
    async (force = false) => {
      setSkillsLoading(true);
      try {
        const res = await api.getSkills('', force);
        if (res && res.ok) setSkillCatalog(res);
        if (force) {
          notify(
            isEnglishNow()
              ? `Scanned ${res?.total || 0} local & global skills`
              : `已刷新扫描 ${res?.total || 0} 个本地与全局 CLI Skill`,
            'ok'
          );
        }
      } catch (error) {
        notify(error.message);
      } finally {
        setSkillsLoading(false);
      }
    },
    [notify]
  );

  const syncLocalSkill = useCallback(
    async (skillId) => {
      try {
        const res = await api.syncSkillToLocal(skillId);
        if (res?.catalog) setSkillCatalog(res.catalog);
        else await refreshSkills(true);
        notify(
          isEnglishNow()
            ? `Synced to project local: ${res?.localDir || ''}`
            : `已同步到项目本地 Skill 目录：${res?.localDir || ''}`,
          'ok'
        );
      } catch (error) {
        notify(error.message);
      }
    },
    [notify, refreshSkills]
  );

  const updateNodeSkills = useCallback(
    async (nodeId, skillsList) => {
      if (!nodeId) return;
      try {
        await api.updateNode(nodeId, { skills: skillsList });
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const removeNodeSkill = useCallback(
    async (nodeId, selector) => {
      const target = (state?.nodes || []).find((n) => n.id === nodeId);
      if (!target) return;
      const next = (target.skills || []).filter((s) => s !== selector);
      await updateNodeSkills(nodeId, next);
    },
    [state?.nodes, updateNodeSkills]
  );

  const toggleNodeSkill = useCallback(
    async (nodeId, cellSkill) => {
      const target = (state?.nodes || []).find((n) => n.id === nodeId);
      if (!target || !cellSkill) return;
      const next = toggleSkillSelector(target.skills || [], cellSkill, skillCatalog);
      await updateNodeSkills(nodeId, next);
    },
    [skillCatalog, state?.nodes, updateNodeSkills]
  );

  const updateProjectSkills = useCallback(
    async (skillsList) => {
      try {
        await api.updateProjectSkills(skillsList);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const toggleProjectSkill = useCallback(
    async (cellSkill) => {
      if (!cellSkill) return;
      const current = state?.project?.pinnedSkills || [];
      const next = toggleSkillSelector(current, cellSkill, skillCatalog);
      await updateProjectSkills(next);
    },
    [skillCatalog, state?.project?.pinnedSkills, updateProjectSkills]
  );

  const openSkillPicker = useCallback((targetNodeId = null, query = '') => {
    setSkillModal({ open: true, targetNodeId, query: query || '' });
  }, []);

  const duplicateNode = useCallback(
    async (nodeId) => {
      try {
        const node = await api.duplicateNode(nodeId);
        setSelectedNodeId(node.id);
        setInspectorOpen(true);
        notify(
          isEnglishNow() ? `Task group “${node.title}” copied` : `已复制任务组「${node.title}」`,
          'ok'
        );
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const copyNode = useCallback(async () => {
    const node = state?.nodes?.find((item) => item.id === selectedNodeId);
    if (!node) {
      notify(
        isEnglishNow()
          ? `Select a task group first, then press ${MOD_KEY}C`
          : `先点选一个任务组，再按 ${MOD_KEY}C`
      );
      return;
    }
    const payload = {
      title: node.title,
      subtitle: node.subtitle,
      color: node.color,
      cwd: node.cwd || '',
      skills: [...(node.skills || [])],
      taskCard: node.taskCard,
      conversations: (node.conversations || []).map((conv) => conv.title),
      x: node.x,
      y: node.y,
    };
    clipboardRef.current = payload;
    try {
      await navigator.clipboard.writeText(`DEVATLAS-NODE/1:${JSON.stringify(payload)}`);
      notify(
        isEnglishNow() ? `Task group “${node.title}” copied` : `已复制任务组「${node.title}」`,
        'ok'
      );
    } catch {
      notify(
        isEnglishNow()
          ? 'Copied to the app clipboard (browser denied system clipboard access)'
          : '已复制到应用剪贴板（浏览器未授权系统剪贴板）',
        'ok'
      );
    }
  }, [notify, selectedNodeId, state]);

  const pasteNode = useCallback(async () => {
    let payload = clipboardRef.current;
    if (!payload) {
      try {
        const text = await navigator.clipboard.readText();
        const prefix = text.startsWith('DEVATLAS-NODE/1:')
          ? 'DEVATLAS-NODE/1:'
          : text.startsWith('HQ-SDE-NODE/1:')
            ? 'HQ-SDE-NODE/1:'
            : null;
        if (prefix) payload = JSON.parse(text.slice(prefix.length));
      } catch {}
    }
    if (!payload || !payload.title) {
      notify(isEnglishNow() ? 'No task group to paste in the clipboard' : '剪贴板里没有可粘贴的任务组');
      return;
    }
    try {
      const node = await api.createNode({
        ...payload,
        title: isEnglishNow() ? `${payload.title} Copy` : `${payload.title} 副本`,
        x: (Number(payload.x) || 0) + 52,
        y: (Number(payload.y) || 0) + 52,
      });
      setSelectedNodeId(node.id);
      setInspectorOpen(true);
      notify(
        isEnglishNow() ? `Task group “${node.title}” pasted` : `已粘贴任务组「${node.title}」`,
        'ok'
      );
    } catch (error) {
      notify(error.message);
    }
  }, [notify]);

  const openAI = useCallback(
    (mode, target = null) => {
      if (!hasAnyAiCli) {
        setCliSetupOpen(true);
        notify(tGlobal('topbar.aiCliRequired'), 'info');
        return;
      }
      setAiMode(mode);
      setAiTarget(target);
      setAiOpen(true);
    },
    [hasAnyAiCli, notify]
  );

  const generateAI = useCallback(
    async (prompt) => {
      setAiBusy(true);
      try {
        const result = await api.generateAI({
          kind: aiMode,
          prompt,
          nodeId: aiTarget?.id,
        });
        if (aiMode === 'task' && aiTarget) {
          await api.updateNode(aiTarget.id, { taskCard: result.taskCard });
          notify(isEnglishNow() ? 'Task card completed by AI' : '任务卡已由 AI 补全', 'ok');
          setInspectorOpen(true);
        } else {
          const anchor = aiTarget || (state?.nodes || []).find((node) => node.id === selectedNodeId);
          const node = await api.createNode({
            title: result.title,
            subtitle: result.subtitle,
            color: result.color,
            taskCard: result.taskCard,
            conversations: [],
            x: (anchor?.x || 0) + 40,
            y: (anchor?.y || 0) + 330,
          });
          setSelectedNodeId(node.id);
          setInspectorOpen(true);
          notify(
            isEnglishNow()
              ? `AI generated task group “${node.title}”`
              : `AI 已生成任务组「${node.title}」`,
            'ok'
          );
        }
        setAiOpen(false);
      } catch (error) {
        notify(error.message);
      } finally {
        setAiBusy(false);
      }
    },
    [aiMode, aiTarget, notify, selectedNodeId, state]
  );

  const showContext = useCallback(
    async (nodeId, convId) => {
      try {
        const result = await api.getContext(nodeId, convId);
        setContextText(result.context);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const fetchWorkdoc = useCallback(async (mode, nodeId) => {
    const data = mode === 'global' ? await api.getGlobalWorkdoc() : await api.getWorkdoc(nodeId);
    setDocData(data);
    return data;
  }, []);

  const openWorkdoc = useCallback(
    async (nodeId, mode = 'task') => {
      setDocMode(mode);
      setDocNodeId(nodeId);
      setDocOpen(true);
      setDocData(null);
      try {
        await fetchWorkdoc(mode, nodeId);
      } catch (error) {
        setDocData({ content: '', error: error.message });
      }
    },
    [fetchWorkdoc]
  );

  // 传给 <Canvas> 的稳定回调：避免 App 每次重渲染（如主 Chat 状态变化、Toast 提示）
  // 都生成新函数引用，进而穿透到 Canvas.buildNode 触发整张画布 setNodes 重建。
  const openTaskWorkdoc = useCallback((nodeId) => openWorkdoc(nodeId, 'task'), [openWorkdoc]);
  const openGlobalWorkdoc = useCallback(() => openWorkdoc(null, 'global'), [openWorkdoc]);
  const openGroupAI = useCallback(() => openAI('group'), [openAI]);

  const reloadWorkdoc = useCallback(async () => {
    try {
      await fetchWorkdoc(docMode, docNodeId);
    } catch (error) {
      notify(error.message);
    }
  }, [docMode, docNodeId, fetchWorkdoc, notify]);

  const saveWorkdoc = useCallback(
    async (content) => {
      try {
        setDocBusy(true);
        const result =
          docMode === 'global'
            ? await api.saveGlobalWorkdoc(content)
            : await api.saveWorkdoc(docNodeId, content);
        setDocData(result);
        notify(tGlobal('workdoc.savedToast'), 'ok');
      } catch (error) {
        notify(error.message);
      } finally {
        setDocBusy(false);
      }
    },
    [docMode, docNodeId, notify]
  );

  const initWorkdoc = useCallback(async () => {
    if (!docNodeId) return;
    try {
      setDocBusy(true);
      const baseline = docData?.content || '';
      await api.initWorkdoc(docNodeId);
      let latest = null;
      for (let attempt = 0; attempt < 12; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        latest = await api.getWorkdoc(docNodeId);
        setDocData(latest);
        const text = latest.content || '';
        if (text !== baseline && text.trim().startsWith('#') && !/DSML|invoke name/.test(text)) break;
      }
      notify(tGlobal('workdoc.reinitDone'), 'ok');
    } catch (error) {
      notify(error.message);
    } finally {
      setDocBusy(false);
    }
  }, [docData?.content, docNodeId, notify]);

  useEffect(() => {
    const onKey = (event) => {
      const target = event.target;
      // 绝不抢占输入框、终端、右侧主控栏、文件浏览器或任何弹窗里的 Ctrl+C / Ctrl+V！
      if (
        target?.closest?.(
          'input, textarea, select, [contenteditable="true"], .xterm, .terminal-stage, .terminal-wrap, .terminal-card, .terminal-modal, .master-panel, .inspector, .explorer-panel, .file-preview-modal, .modal-backdrop, .modal'
        )
      ) {
        return;
      }
      // 仅在画布区域（ReactFlow）内触发任务组复制/粘贴，且不覆盖页面文字选中复制。
      if (!target?.closest?.('.react-flow')) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === 'c') {
        const sel = window.getSelection?.()?.toString?.() || '';
        if (sel) return;
        event.preventDefault();
        copyNode();
      }
      if (key === 'v') {
        event.preventDefault();
        pasteNode();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [copyNode, pasteNode]);

  const moveNode = useCallback((nodeId, position) => {
    api
      .updateNode(nodeId, { x: Math.round(position.x), y: Math.round(position.y) })
      .catch(() => {});
  }, []);

  const connectNodes = useCallback(
    async (source, target) => {
      if (!source || !target || source === target) return;
      try {
        await api.addEdge(source, target);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const deleteEdge = useCallback(
    async (edgeId) => {
      try {
        await api.deleteEdge(edgeId);
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  const updateEdge = useCallback(
    async (edgeId, source, target) => {
      if (!source || !target || source === target) return;
      try {
        await api.updateEdge(edgeId, source, target);
        notify(tGlobal('canvas.toast.edgeUpdated'), 'ok');
      } catch (error) {
        notify(error.message);
      }
    },
    [notify]
  );

  /* ---------------- 主画布 Chat → Chat A2A 电路流控 ---------------- */
  const createFlowLink = useCallback(
    async (sourceConvId, targetConvId) => {
      if (!sourceConvId || !targetConvId) return false;
      if (sourceConvId === targetConvId) {
        notify(tGlobal('canvas.toast.flowSelf'), 'error');
        return false;
      }
      try {
        await api.addConvLink({ sourceConvId, targetConvId, kind: 'flow' });
        notify(tGlobal('canvas.toast.flowCreated'), 'ok');
        return true;
      } catch (error) {
        notify(error?.message || tGlobal('canvas.toast.flowCreateFailed'), 'error');
        return false;
      }
    },
    [notify]
  );

  const activateFlowLink = useCallback(
    async (linkId) => {
      if (!linkId) return false;
      try {
        await api.activateFlowLink(linkId);
        notify(tGlobal('canvas.toast.flowActivated'), 'ok');
        return true;
      } catch (error) {
        notify(error?.message || tGlobal('canvas.toast.flowActivateFailed'), 'error');
        return false;
      }
    },
    [notify]
  );

  const deactivateFlowLink = useCallback(
    async (linkId) => {
      if (!linkId) return false;
      try {
        await api.deactivateFlowLink(linkId);
        notify(tGlobal('canvas.toast.flowDeactivated'), 'ok');
        return true;
      } catch (error) {
        notify(error?.message || tGlobal('canvas.toast.flowDeactivateFailed'), 'error');
        return false;
      }
    },
    [notify]
  );

  const updateFlowLink = useCallback(
    async (linkId, patch) => {
      if (!linkId) return false;
      try {
        await api.updateConvLink(linkId, patch);
        notify(tGlobal('canvas.toast.flowSaved'), 'ok');
        return true;
      } catch (error) {
        notify(error?.message || tGlobal('canvas.toast.flowSaveFailed'), 'error');
        return false;
      }
    },
    [notify]
  );

  const deleteFlowLink = useCallback(
    async (linkId) => {
      if (!linkId) return false;
      try {
        await api.deleteConvLink(linkId);
        notify(tGlobal('canvas.toast.flowDeleted'), 'ok');
        return true;
      } catch (error) {
        notify(error?.message || tGlobal('canvas.toast.flowDeleteFailed'), 'error');
        return false;
      }
    },
    [notify]
  );

  const toggleDock = useCallback(() => {
    if (dockOpen) {
      setDockOpen(false);
      return;
    }
    if (activeConvId) {
      setDockOpen(true);
      return;
    }
    const firstLive = (state?.nodes || [])
      .flatMap((node) => (node.conversations || []).map((conv) => ({ node, conv })))
      .find((item) => isLive(item.conv.status));
    if (firstLive) {
      openConv(firstLive.node.id, firstLive.conv.id);
    } else {
      notify(tGlobal('canvas.toast.openTerminalFirst'));
    }
  }, [activeConvId, dockOpen, notify, openConv, state]);

  if (!state) {
    return (
      <div className={`boot-screen ${desktopClasses}`.trim()}>
        <div className="boot-logo">DA</div>
        {loadError ? (
          <>
            <h1>{t('topbar.connectingTitle')}</h1>
            <p>{loadError}</p>
            <button className="btn primary" onClick={refresh}>
              {t('topbar.retry')}
            </button>
            <code>npm run dev</code>
          </>
        ) : (
          <>
            <h1>{t('topbar.loadingTitle')}</h1>
            <div className="spinner" />
          </>
        )}
      </div>
    );
  }

  const root = state.project?.root || '';
  const rootShort = root.split(/[\\/]/).filter(Boolean).slice(-2).join('/');
  // 全屏时画布被整块遮住，后台终端托盘不应再按 1/3 高度上浮。
  const roadmapOffset = roadmapOpen && !roadmapFullscreen ? `${Math.max(170, roadmapHeight)}px` : '0px';
  const roadmapDefaultHeight = defaultRoadmapHeight();

  return (
    <div className={`app ${desktopClasses}`.trim()} style={{ '--roadmap-offset': roadmapOffset }}>
      <header className="topbar">
        {isDesktop && desktopPlatform !== 'darwin' && typeof desktopApi?.popupMenu === 'function' && (
          <button
            type="button"
            className="desktop-menu-btn"
            data-testid="desktop-menu-btn"
            title={
              isEn
                ? 'App Menu (Workspace / Edit / View / Window)'
                : '应用菜单（Workspace / Edit / View / Window）'
            }
            aria-label={isEn ? 'App Menu' : '应用菜单'}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              desktopApi.popupMenu({
                x: Math.round(rect.left),
                y: Math.round(rect.bottom + 4),
              });
            }}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path
                d="M2 3.5H12M2 7H12M2 10.5H12"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
        <div className="brand">
          <div className="brand-mark">
            <i />
            <i />
            <i />
            <i />
          </div>
          <div className="brand-text">
            <strong>DevAtlas</strong>
            <span>{t('topbar.brandSubtitle')}</span>
          </div>
        </div>

        <div className="ws-switcher-wrap" ref={wsPopoverRef}>
          {(() => {
            const activeWs =
              workspaceData.workspaces.find((w) => w.active || w.id === workspaceData.activeId) ||
              null;
            const accentColor = activeWs?.color || 'var(--gold)';
            const pinnedWs = workspaceData.workspaces.filter((w) => w.pinned);
            const recentWs = workspaceData.workspaces.filter((w) => !w.pinned).slice(0, 6);
            return (
              <>
                <button
                  type="button"
                  className={`project-chip is-switcher ${wsPopoverOpen ? 'is-open' : ''}`}
                  title={t('workspace.switcherTip', { shortcut: `${MOD_KEY}Shift+O` })}
                  onClick={() => {
                    const next = !wsPopoverOpen;
                    setWsPopoverOpen(next);
                    if (next) refreshWorkspaces();
                  }}
                >
                  <span
                    className="chip-dot"
                    style={{
                      background: accentColor,
                      boxShadow: `0 0 8px ${accentColor}`,
                    }}
                  />
                  <strong>{state.project?.name || 'DevAtlas'}</strong>
                  <code>{rootShort}</code>
                  <span className="chip-chevron" aria-hidden="true">
                    ▾
                  </span>
                </button>

                {wsPopoverOpen && (
                  <div className="ws-popover">
                    <div className="ws-popover-scroll">
                      {pinnedWs.length > 0 && (
                        <div>
                          <div className="ws-popover-group-label">
                            ★ {t('workspace.popover.pinned')}
                          </div>
                          {pinnedWs.map((ws) => {
                            const isCurrent = Boolean(ws.active || ws.id === workspaceData.activeId);
                            return (
                              <div
                                key={ws.id}
                                className={`ws-popover-row ${isCurrent ? 'is-active' : ''}`}
                              >
                                <button
                                  type="button"
                                  className={`ws-popover-item ${isCurrent ? 'is-active' : ''}`}
                                  onClick={() => quickSwitchWorkspace(ws)}
                                  title={ws.root}
                                >
                                  <span
                                    className="ws-popover-dot"
                                    style={{ background: ws.color || '#e8b45f' }}
                                  />
                                  <span className="ws-popover-info">
                                    <span className="ws-popover-name-row">
                                      <span className="ws-popover-name">{ws.name}</span>
                                      {ws.kind === 'ssh' && (
                                        <span className="ws-popover-ssh-pill">SSH</span>
                                      )}
                                      {isCurrent && (
                                        <span className="ws-popover-active-pill">
                                          {t('workspace.activeBadge')}
                                        </span>
                                      )}
                                    </span>
                                    <span className="ws-popover-path">{ws.root}</span>
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  className="ws-popover-newwin"
                                  title={isEn ? 'Open in New Window' : '在新窗口打开'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openInNewWindow(
                                      ws.kind === 'ssh' ? { ssh: ws.ssh } : { projectRoot: ws.root }
                                    );
                                  }}
                                >
                                  ⧉
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      <div>
                        <div className="ws-popover-group-label">{t('workspace.popover.recent')}</div>
                        {recentWs.length === 0 && pinnedWs.length === 0 ? (
                          <div className="ws-popover-empty">{t('workspace.popover.empty')}</div>
                        ) : (
                          recentWs.map((ws) => {
                            const isCurrent = Boolean(ws.active || ws.id === workspaceData.activeId);
                            return (
                              <div
                                key={ws.id}
                                className={`ws-popover-row ${isCurrent ? 'is-active' : ''}`}
                              >
                                <button
                                  type="button"
                                  className={`ws-popover-item ${isCurrent ? 'is-active' : ''}`}
                                  onClick={() => quickSwitchWorkspace(ws)}
                                  title={ws.root}
                                >
                                  <span
                                    className="ws-popover-dot"
                                    style={{ background: ws.color || '#e8b45f' }}
                                  />
                                  <span className="ws-popover-info">
                                    <span className="ws-popover-name-row">
                                      <span className="ws-popover-name">{ws.name}</span>
                                      {ws.kind === 'ssh' && (
                                        <span className="ws-popover-ssh-pill">SSH</span>
                                      )}
                                      {isCurrent && (
                                        <span className="ws-popover-active-pill">
                                          {t('workspace.activeBadge')}
                                        </span>
                                      )}
                                    </span>
                                    <span className="ws-popover-path">{ws.root}</span>
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  className="ws-popover-newwin"
                                  title={isEn ? 'Open in New Window' : '在新窗口打开'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openInNewWindow(
                                      ws.kind === 'ssh' ? { ssh: ws.ssh } : { projectRoot: ws.root }
                                    );
                                  }}
                                >
                                  ⧉
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>

                    <div className="ws-popover-actions">
                      <button
                        type="button"
                        className="ws-popover-action"
                        data-testid="ws-new-window-btn"
                        onClick={() => openInNewWindow({})}
                      >
                        <span>🪟 {isEn ? 'New Window' : '新建独立窗口'}</span>
                        <span className="ws-popover-kbd">{MOD_KEY}Shift+N</span>
                      </button>
                      <button
                        type="button"
                        className="ws-popover-action"
                        onClick={quickOpenFolder}
                      >
                        <span>📂 {t('workspace.popover.openFolder')}</span>
                      </button>
                      <button
                        type="button"
                        className="ws-popover-action"
                        onClick={() => {
                          setWsPopoverOpen(false);
                          setSshModal({ open: true, tab: 'hosts' });
                        }}
                      >
                        <span>🌐 {isEn ? 'Connect SSH Remote…' : '连接 SSH 远端服务器…'}</span>
                      </button>
                      <button
                        type="button"
                        className="ws-popover-action"
                        onClick={() => {
                          setWsPopoverOpen(false);
                          setSshModal({ open: true, tab: 'ports' });
                        }}
                      >
                        <span>🔀 {isEn ? 'SSH Port Forwarding…' : 'SSH 端口转发管理…'}</span>
                      </button>
                      <button
                        type="button"
                        className="ws-popover-action"
                        onClick={() => {
                          setWsPopoverOpen(false);
                          setWsModal({ open: true, tab: 'migrate' });
                        }}
                      >
                        <span>⇄ {t('workspace.popover.migrate')}</span>
                      </button>
                      <button
                        type="button"
                        className="ws-popover-action"
                        onClick={() => {
                          setWsPopoverOpen(false);
                          setWsModal({ open: true, tab: 'list' });
                        }}
                      >
                        <span>▦ {t('workspace.popover.manageAll')}</span>
                        <span className="ws-popover-kbd">{MOD_KEY}Shift+O</span>
                      </button>
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </div>

        <div className="top-spacer" />

        <div className={`conn ${connected ? 'on' : 'off'}`}>
          <i />
          {connected ? t('topbar.connected') : t('topbar.disconnected')}
        </div>

        <button
          type="button"
          className={`claude-chip ${claude?.found ? 'ok' : 'bad'}`}
          title={t('cliSetup.openTip')}
          onClick={() => setCliSetupOpen(true)}
        >
          <span>Claude Code</span>
          <strong>{claude?.found ? claude.version?.replace('Claude Code ', '') || 'ready' : 'not found'}</strong>
        </button>

        <div className="top-actions">
          <button
            type="button"
            className={`btn tiny fe-top-btn ${explorerOpen ? 'active' : ''}`}
            data-testid="topbar-explorer-btn"
            onClick={toggleExplorer}
            title={isEn ? 'Toggle File Explorer (Ctrl+B)' : '展开/收起文件浏览器 (Ctrl+B)'}
          >
            📁 {isEn ? 'Files' : '文件'}
          </button>
          <button
            type="button"
            className={`btn tiny ssh-top-btn ${
              sshStatus?.session?.status === 'connected'
                ? 'is-connected'
                : sshStatus?.session
                  ? 'is-disconnected'
                  : ''
            }`}
            data-testid="topbar-ssh-btn"
            onClick={() => setSshModal({ open: true, tab: 'hosts' })}
            title={
              sshStatus?.session
                ? `SSH: ${sshStatus.session.host}:${sshStatus.session.remoteRoot}`
                : isEn
                  ? 'Connect to SSH Remote Server & Port Forwarding'
                  : '原生 SSH 远端工作区与端口转发'
            }
          >
            🌐{' '}
            {sshStatus?.session?.host
              ? `SSH: ${sshStatus.session.host}`
              : isEn
                ? 'SSH Remote'
                : 'SSH 远程'}
            {(sshStatus?.forwards || []).filter((f) => f.status === 'active').length > 0 && (
              <span className="ssh-top-fwd-badge">
                🔀{(sshStatus.forwards || []).filter((f) => f.status === 'active').length}
              </span>
            )}
          </button>
          <button
            className="btn tiny skill-top-btn"
            data-testid="topbar-skill-btn"
            onClick={() => openSkillPicker(selectedNode?.id || null)}
            title={
              isEn
                ? 'Browse Local & Global CLI Skill Library and configure per-card skills'
                : '打开多 CLI 全局与本地 Skill 库，按任务卡精准挂载专属 Skill'
            }
          >
            🧩 {isEn ? 'Skills' : 'Skill 库'}
            {skillCatalog?.total > 0 && (
              <span className="skill-top-count">{skillCatalog.total}</span>
            )}
          </button>
          <button className="btn tiny" onClick={() => openWorkdoc(null, 'global')} title={t('topbar.globalWorkdocTip')}>
            {t('topbar.globalWorkdoc')}
          </button>
          <button className="btn tiny" onClick={() => addNode({ x: 180, y: 160 })}>
            {t('topbar.addGroup')}
          </button>
          <button className={`btn tiny terminal-toggle ${dockOpen ? 'active' : ''}`} onClick={toggleDock}>
            {t('topbar.terminal')}
            {runningCount > 0 && <span className="run-badge">{runningCount}</span>}
          </button>
          <button
            className={`icon-btn ${inspectorOpen ? 'active' : ''}`}
            title={t('topbar.inspector')}
            onClick={() => setInspectorOpen((value) => !value)}
          >
            ◧
          </button>
          <button
            type="button"
            className={`btn tiny guide-top-btn ${guideOpen ? 'active' : ''}`}
            data-testid="topbar-guide-btn"
            onClick={() => setGuideOpen(true)}
            title={isEn ? 'Open Quick-Start Guide Cards' : '打开功能教学卡片（快速上手指南）'}
          >
            ? {isEn ? 'Guide' : '教程'}
          </button>
          <button
            type="button"
            className={`lang-toggle ${isEn ? 'is-en' : 'is-zh'}`}
            data-testid="lang-toggle"
            aria-label={t('topbar.languageToggle')}
            title={t('topbar.languageToggle')}
            onClick={toggleLang}
          >
            <span className={`lang-opt ${isEn ? '' : 'is-active'}`}>中</span>
            <span className="lang-divider" aria-hidden="true">/</span>
            <span className={`lang-opt ${isEn ? 'is-active' : ''}`}>EN</span>
          </button>
          <button className="icon-btn" title={t('topbar.settings')} onClick={() => setSettingsOpen(true)}>
            ⚙
          </button>
        </div>
      </header>

      {sshStatus?.session && sshStatus.session.status !== 'connected' && (
        <div
          className={`ssh-status-banner is-${sshStatus.session.status}`}
          data-testid="ssh-status-banner"
        >
          <div className="ssh-status-banner-msg">
            <span className={`fe-ssh-dot is-${sshStatus.session.status}`} />
            <strong>
              {sshStatus.session.status === 'connecting' || sshStatus.session.status === 'reconnecting'
                ? isEn
                  ? `Connecting to SSH ${sshStatus.session.host}:${sshStatus.session.remoteRoot}…`
                  : `正在连接 SSH 远端 ${sshStatus.session.host}:${sshStatus.session.remoteRoot}…`
                : isEn
                  ? `SSH Disconnected (${sshStatus.session.host}:${sshStatus.session.remoteRoot}) — Currently showing local fallback workspace`
                  : `SSH 远端未连接 (${sshStatus.session.host}:${sshStatus.session.remoteRoot}) — 当前画面为本地兜底工作区`}
            </strong>
            {sshStatus.session.error && (
              <span className="ssh-status-banner-err" title={sshStatus.session.error}>
                {sshStatus.session.error}
              </span>
            )}
          </div>
          <div className="ssh-status-banner-actions">
            {sshStatus.session.status !== 'connecting' && (
              <button
                type="button"
                className="btn tiny primary"
                disabled={sshReconnecting}
                onClick={async () => {
                  setSshReconnecting(true);
                  try {
                    const res = await api.reconnectSsh();
                    if (res?.session) {
                      setSshStatus((prev) => ({ ...prev, connected: true, session: res.session }));
                    }
                    applyWorkspaceSwitch({});
                    notify(isEn ? 'Reconnected to SSH remote' : 'SSH 远端已重连', 'ok');
                  } catch (err) {
                    notify(err?.message || '重连失败，请检查 SSH 配置或密码', 'error');
                    setSshModal({ open: true, tab: 'hosts' });
                  } finally {
                    setSshReconnecting(false);
                  }
                }}
              >
                {sshReconnecting ? '…' : isEn ? '↻ Reconnect' : '↻ 立即重连'}
              </button>
            )}
            <button
              type="button"
              className="btn tiny"
              onClick={() => setSshModal({ open: true, tab: 'hosts' })}
            >
              🔑 {isEn ? 'SSH Config' : 'SSH 配置 / 输密码'}
            </button>
            <button
              type="button"
              className="btn tiny danger"
              onClick={async () => {
                try {
                  const res = await api.disconnectSsh();
                  setSshStatus((prev) => ({ ...prev, connected: false, session: null }));
                  applyWorkspaceSwitch(res || {});
                } catch (err) {
                  notify(err?.message || '切换失败', 'error');
                }
              }}
            >
              ✕ {isEn ? 'Use Local' : '退出 SSH 切回本地'}
            </button>
          </div>
        </div>
      )}

      <div
        className={`app-body ${roadmapOpen ? '' : 'roadmap-hidden'}`}
        style={{ '--roadmap-offset': roadmapOffset }}
      >
        <main className="workspace">
        <FileExplorer
          open={explorerOpen}
          width={explorerWidth}
          onResizeWidth={resizeExplorer}
          projectName={state.project?.name}
          projectRoot={state.project?.root}
          sshSession={sshStatus?.session || null}
          activeFilePath={activePreviewPath}
          onOpenFile={openFileInPreview}
          onOpenSshModal={() => setSshModal({ open: true, tab: 'hosts' })}
          onClose={toggleExplorer}
          onNotify={notify}
        />
        <ReactFlowProvider>
          <div className="canvas-wrap">
            <Canvas
              state={state}
              selectedNodeId={selectedNodeId}
              activeConvId={activeConvId}
              clis={clis}
              selectedCli={selectedCli}
              onSelectCli={selectCli}
              onSelectNode={setSelectedNodeId}
              onOpenConv={openConv}
              onAddConversation={addConversation}
              onDeleteConversation={deleteConversation}
              onExtractContext={extractContextToClipboard}
              onSetConvMode={setConvMode}
              busy={busy}
              onRestartConv={restartConv}
              onStopConv={stopConv}
              onCreateNode={addNode}
              onDeleteNode={deleteNode}
              onDuplicateNode={duplicateNode}
              onMoveNode={moveNode}
              onConnect={connectNodes}
              onDeleteEdge={deleteEdge}
              onUpdateEdge={updateEdge}
              flowState={flowState}
              masterDispatches={masterDispatches}
              onNotify={notify}
              onCreateFlowLink={createFlowLink}
              onActivateFlow={activateFlowLink}
              onDeactivateFlow={deactivateFlowLink}
              onUpdateFlowLink={updateFlowLink}
              onDeleteFlowLink={deleteFlowLink}
              onOpenWorkdoc={openTaskWorkdoc}
              onOpenGlobalWorkdoc={openGlobalWorkdoc}
              onAIGenerate={openGroupAI}
              skillCatalog={skillCatalog}
              onOpenSkillPicker={openSkillPicker}
              onRemoveNodeSkill={removeNodeSkill}
              notifications={notifications}
              notifOpen={notifOpen}
              onToggleNotifOpen={toggleNotifOpen}
              onOpenNotification={openNotification}
              onJumpNotification={openConvFromNotification}
              onDismissNotification={dismissNotification}
              onClearNotifications={clearNotifications}
              todos={state.todos || []}
              todoGroups={state.todoGroups || []}
              todoOpen={todoOpen}
              onToggleTodoOpen={toggleTodoOpen}
              onAddTodo={addTodo}
              onMoveTodo={moveTodo}
              onToggleTodo={toggleTodo}
              onUpdateTodo={updateTodo}
              onDeleteTodo={deleteTodo}
              onReorderTodo={reorderTodo}
              onClearDoneTodos={clearDoneTodos}
              onAddTodoGroup={addTodoGroup}
              onRenameTodoGroup={renameTodoGroup}
              onDeleteTodoGroup={deleteTodoGroup}
            />
            <FilePreviewDrawer
              tabs={previewTabs}
              activePath={activePreviewPath}
              limits={fileLimits}
              onSelectTab={selectPreviewTab}
              onCloseTab={closePreviewTab}
              onCloseAll={closeAllPreviewTabs}
              onUpdateTab={updatePreviewTab}
              onEvictMemory={evictPreviewMemory}
              onSaveLimits={saveFileLimits}
              onNotify={notify}
            />
          </div>
        </ReactFlowProvider>
        {inspectorOpen && (
          <Inspector
            state={state}
            node={selectedNode}
            claude={claude}
            clis={clis}
            selectedCli={selectedCli}
            onSelectCli={selectCli}
            onSaveNode={saveNode}
            onAddConversation={addConversation}
            onOpenConv={openConv}
            onDeleteConversation={deleteConversation}
            onRenameConversation={renameConversation}
            onDeleteNode={deleteNode}
            onDuplicateNode={duplicateNode}
            onAIGenerate={openAI}
            onShowContext={showContext}
            onOpenWorkdoc={openWorkdoc}
            onOpenGlobalDoc={() => openWorkdoc(null, 'global')}
            onOpenFolder={openFolder}
            onOpenSettings={() => setSettingsOpen(true)}
            skillCatalog={skillCatalog}
            skillsLoading={skillsLoading}
            onRefreshSkills={refreshSkills}
            onSyncLocalSkill={syncLocalSkill}
            onToggleNodeSkill={toggleNodeSkill}
            onToggleProjectSkill={toggleProjectSkill}
            onUpdateNodeSkills={updateNodeSkills}
            onOpenSkillPicker={openSkillPicker}
            activeTab={rightTab}
            onChangeTab={changeRightTab}
            width={inspectorWidth}
            onResizeWidth={resizeInspector}
            masterChat={state.masterChat}
            masterApprovals={masterApprovals}
            masterDispatches={masterDispatches}
            masterQueue={masterQueue}
            intakeChats={state.intakeChats || []}
            intakeHandoffs={intakeHandoffs}
            selectedMasterAgentId={selectedMasterAgentId}
            onSelectMasterAgent={selectMasterAgent}
            masterBusy={masterBusy}
            masterEpoch={masterEpoch}
            intakeEpochs={intakeEpochs}
            onStartMaster={startMaster}
            onRestartMaster={restartMaster}
            onStopMaster={stopMaster}
            onResetMaster={resetMaster}
            onUpdateMaster={updateMaster}
            onApproveMaster={approveMaster}
            onRejectMaster={rejectMaster}
            onClearMasterApprovals={clearMasterApprovals}
            onCancelMasterDispatch={cancelMasterDispatch}
            onRetryMasterDispatch={retryMasterDispatch}
            onClearMasterDispatches={clearMasterDispatches}
            onNotifyMasterQueue={notifyMasterQueue}
            onDismissMasterQueueItem={dismissMasterQueueItem}
            onClearMasterQueue={clearMasterQueue}
            onCreateIntake={createIntake}
            onUpdateIntake={updateIntake}
            onDeleteIntake={deleteIntake}
            onStartIntake={startIntake}
            onRestartIntake={restartIntake}
            onStopIntake={stopIntake}
            onResetIntake={resetIntake}
            onDeliverIntakeHandoff={deliverIntakeHandoff}
            onCancelIntakeHandoff={cancelIntakeHandoff}
            onClearIntakeHandoffs={clearIntakeHandoffs}
            onNotify={notify}
          />
        )}
        </main>

        {roadmapOpen ? (
          <RoadmapDrawer
            runs={timelineRuns}
            nodes={state.nodes || []}
            height={roadmapHeight}
            defaultHeight={roadmapDefaultHeight}
            fullscreen={roadmapFullscreen}
            onHeightChange={setRoadmapHeight}
            onHeightCommit={commitRoadmapHeight}
            onToggleFullscreen={setRoadmapFullscreen}
            onClose={hideRoadmap}
            onOpenConv={openConv}
            onSelectNode={setSelectedNodeId}
          />
        ) : (
          <button
            className="roadmap-launcher"
            title={t('roadmap.launcherTip')}
            onClick={showRoadmap}
          >
            <span className="roadmap-launcher-mark">▤</span>
            <span>{t('roadmap.launcher')}</span>
            {timelineActiveCount > 0 && <i className="roadmap-launcher-dot" />}
            {timelineRuns.length > 0 && (
              <span className="roadmap-launcher-count">{timelineRuns.length}</span>
            )}
          </button>
        )}
      </div>

      {dockOpen && active && (
        <TerminalDock
          state={state}
          node={active.node}
          conv={active.conv}
          clis={clis}
          selectedCli={selectedCli}
          onSelectCli={selectCli}
          epoch={epoch}
          busy={busy}
          handoffLocks={handoffLocks}
          flowState={flowState}
          onNotify={notify}
          onClose={() => setDockOpen(false)}
          onSwitchConv={openConv}
          onStart={start}
          onStop={stop}
          onRestart={restart}
          onReset={reset}
          onStartConv={startConv}
          onStopConv={stopConv}
          onRestartConv={restartConv}
          onCreateConv={createConv}
          onSetConvMode={setConvMode}
          onOpenFolder={() => openFolder(active.conv.id)}
        />
      )}

      {!dockOpen && runningCount > 0 && (
        <button className="terminal-tray" onClick={toggleDock}>
          <span className="pulse" />
          {t('topbar.trayRunning', { count: runningCount })}
          <span>{t('topbar.trayExpand')}</span>
        </button>
      )}

      <SettingsDialog
        open={settingsOpen}
        state={state}
        claude={claude}
        onClose={() => setSettingsOpen(false)}
        onClaudeChange={setClaude}
        onSaved={refresh}
        onOpenWorkspaces={() => setWsModal({ open: true, tab: 'list' })}
      />

      <WorkspaceManagerModal
        open={wsModal.open}
        initialTab={wsModal.tab}
        workspaces={workspaceData.workspaces}
        activeId={workspaceData.activeId}
        activeRoot={workspaceData.activeRoot || state.project?.root || ''}
        loading={workspacesLoading}
        onRefresh={refreshWorkspaces}
        onWorkspaceSwitched={applyWorkspaceSwitch}
        onOpenInNewWindow={openInNewWindow}
        onNotify={notify}
        onClose={() => setWsModal((prev) => ({ ...prev, open: false }))}
      />

      <SshRemoteModal
        open={sshModal.open}
        initialTab={sshModal.tab}
        sshStatus={sshStatus}
        onStatusChange={(next) => {
          if (next) {
            setSshStatus({
              connected: Boolean(next.connected),
              autoForwardEnabled: next.autoForwardEnabled !== false,
              session: next.session || null,
              forwards: Array.isArray(next.forwards) ? next.forwards : [],
            });
          }
        }}
        onConnected={(res) => {
          if (res?.session) {
            setSshStatus((prev) => ({ ...prev, connected: true, session: res.session }));
          }
          setExplorerOpen(true);
          applyWorkspaceSwitch({ workspace: res?.workspace });
        }}
        onDisconnected={(res) => {
          setSshStatus((prev) => ({ ...prev, connected: false, session: null }));
          applyWorkspaceSwitch({ workspace: res?.workspace });
        }}
        onOpenInNewWindow={openInNewWindow}
        onNotify={notify}
        onClose={() => setSshModal((prev) => ({ ...prev, open: false }))}
      />

      {wsConfirmStop && (
        <div
          className="modal-backdrop ws-modal-backdrop"
          onMouseDown={() => !wsConfirmBusy && setWsConfirmStop(null)}
        >
          <div className="ws-confirm-dialog" onMouseDown={(e) => e.stopPropagation()}>
            <h3>{t('workspace.confirmStop.title')}</h3>
            <p>{t('workspace.confirmStop.desc', { count: wsConfirmStop.runningCount })}</p>
            <div className="ws-confirm-btns">
              <button
                type="button"
                className="btn"
                disabled={wsConfirmBusy}
                onClick={() => setWsConfirmStop(null)}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={wsConfirmBusy}
                onClick={async () => {
                  setWsConfirmBusy(true);
                  try {
                    await wsConfirmStop.retry();
                    setWsConfirmStop(null);
                  } catch (err) {
                    setWsConfirmStop(null);
                    notify(err?.message || tGlobal('common.operationFailed'), 'error');
                  } finally {
                    setWsConfirmBusy(false);
                  }
                }}
              >
                {wsConfirmBusy ? t('workspace.switching') : t('workspace.confirmStop.confirm')}
              </button>
            </div>
          </div>
        </div>
      )}

      <CliSetupSuggestionModal
        open={cliSetupOpen}
        clis={clis}
        rechecking={cliRechecking}
        installJob={cliInstallJob}
        onInstallClis={installClis}
        onRecheck={recheckClis}
        onUseBash={() => {
          selectCli('shell');
          closeCliSetup();
          notify(
            isEnglishNow()
              ? 'Switched to the Bash terminal — open it to use or install a CLI'
              : '已切换为 Bash 终端，可直接开终端使用或安装 CLI',
            'ok'
          );
        }}
        onClose={closeCliSetup}
      />

      {aiOpen && (
        <AIGenerateModal
          mode={aiMode}
          node={aiTarget}
          busy={aiBusy}
          onClose={() => {
            if (!aiBusy) setAiOpen(false);
          }}
          onGenerate={generateAI}
        />
      )}

      <WorkdocModal
        open={docOpen}
        mode={docMode}
        node={(state?.nodes || []).find((node) => node.id === docNodeId) || null}
        doc={docData}
        busy={docBusy}
        onClose={() => {
          if (!docBusy) setDocOpen(false);
        }}
        onReload={reloadWorkdoc}
        onSave={saveWorkdoc}
        onInit={initWorkdoc}
      />

      <SkillLibraryModal
        open={skillModal.open}
        initialTargetNodeId={skillModal.targetNodeId}
        initialQuery={skillModal.query}
        state={state}
        catalog={skillCatalog}
        loading={skillsLoading}
        onClose={() => setSkillModal((prev) => ({ ...prev, open: false }))}
        onRefresh={refreshSkills}
        onSyncLocal={syncLocalSkill}
        onUpdateNodeSkills={updateNodeSkills}
        onUpdateProjectSkills={updateProjectSkills}
      />

      {contextText && (
        <div className="modal-backdrop" onMouseDown={() => setContextText('')}>
          <div className="modal context-modal" onMouseDown={(event) => event.stopPropagation()}>
            <header className="modal-head">
              <div>
                <span className="modal-kicker">
                  {isEn ? 'CONTEXT · injected into Claude Code' : 'CONTEXT · 注入到 Claude Code'}
                </span>
                <h2>{t('inspector.previewTitle')}</h2>
              </div>
              <button className="icon-btn" onClick={() => setContextText('')}>
                ✕
              </button>
            </header>
            <div className="modal-body">
              <p className="modal-note">
                {isEn ? (
                  <>
                    Every terminal launch injects this content via <code>--append-system-prompt</code> and
                    also saves it to <code>data/context/&lt;chat id&gt;.md</code>.
                  </>
                ) : (
                  <>
                    每次启动终端都会通过 <code>--append-system-prompt</code> 注入这份内容，同时保存到
                    <code>data/context/&lt;对话 id&gt;.md</code>。
                  </>
                )}
              </p>
              <pre className="context-pre">{contextText}</pre>
            </div>
            <footer className="modal-foot">
              <button
                className="btn"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(contextText);
                    notify(isEnglishNow() ? 'Context copied' : '上下文已复制', 'ok');
                  } catch {
                    notify(isEnglishNow() ? 'Clipboard permission denied by the browser' : '浏览器未授权剪贴板');
                  }
                }}
              >
                {t('common.copy')}
              </button>
              <button className="btn primary" onClick={() => setContextText('')}>
                {t('common.close')}
              </button>
            </footer>
          </div>
        </div>
      )}

      <NotificationModal
        notification={previewNotif}
        onClose={() => setPreviewNotif(null)}
        onOpen={openConvFromNotification}
      />

      <GuideModal open={guideOpen} onClose={closeGuide} />

      <ConfirmDialog />

      {toast && (
        <div className={`toast ${toast.tone}`} onMouseDown={() => setToast(null)}>
          <span>{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              className="toast-action"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                const fn = toast.action.onClick;
                setToast(null);
                fn?.();
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
