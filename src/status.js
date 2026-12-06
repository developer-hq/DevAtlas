import { getLang } from './i18n.js';

export const STATUS_META = {
  idle: { label: '未启动', short: '空闲', color: '#7b879b', tone: 'idle' },
  starting: { label: '启动中', short: '启动中', color: '#e8b45f', tone: 'starting' },
  running: { label: '执行中', short: '运行中', color: '#6fcf97', tone: 'running' },
  waiting: { label: '等待输入', short: '待处理', color: '#f0b95f', tone: 'waiting' },
  stopping: { label: '停止中', short: '停止中', color: '#b79bf0', tone: 'stopping' },
  stopped: { label: '已停止', short: '已停止', color: '#8b9bb4', tone: 'stopped' },
  exited: { label: '异常退出', short: '异常', color: '#e07a8b', tone: 'exited' },
};

// English labels share the same colors / tones as the Chinese table.
export const STATUS_META_EN = {
  idle: { label: 'Idle', short: 'Idle', color: '#7b879b', tone: 'idle' },
  starting: { label: 'Starting', short: 'Starting', color: '#e8b45f', tone: 'starting' },
  running: { label: 'Running', short: 'Running', color: '#6fcf97', tone: 'running' },
  waiting: { label: 'Waiting', short: 'Waiting', color: '#f0b95f', tone: 'waiting' },
  stopping: { label: 'Stopping', short: 'Stopping', color: '#b79bf0', tone: 'stopping' },
  stopped: { label: 'Stopped', short: 'Stopped', color: '#8b9bb4', tone: 'stopped' },
  exited: { label: 'Exited', short: 'Exited', color: '#e07a8b', tone: 'exited' },
};

/**
 * Localized status metadata. Backward compatible: `statusMeta(status)` still
 * returns the Chinese shape when the active language is zh.
 */
export function statusMeta(status, lang = getLang()) {
  const table = lang === 'en' ? STATUS_META_EN : STATUS_META;
  return table[status] || table.idle;
}

export const ACTIVE_STATUSES = new Set(['starting', 'running', 'waiting', 'stopping']);

export function isLive(status) {
  return ACTIVE_STATUSES.has(status);
}

export function timeAgo(iso, lang = getLang()) {
  if (!iso) return '—';
  const value = new Date(iso).getTime();
  if (!Number.isFinite(value)) return '—';
  const diff = Math.max(0, Date.now() - value);
  const en = lang === 'en';
  if (diff < 45_000) return en ? 'just now' : '刚刚';
  if (diff < 3_600_000) {
    const minutes = Math.floor(diff / 60_000);
    return en ? `${minutes}m ago` : `${minutes} 分钟前`;
  }
  if (diff < 86_400_000) {
    const hours = Math.floor(diff / 3_600_000);
    return en ? `${hours}h ago` : `${hours} 小时前`;
  }
  const days = Math.floor(diff / 86_400_000);
  return en ? `${days}d ago` : `${days} 天前`;
}

export function activityOf(conv) {
  return conv?.lastActiveAt || conv?.startedAt || conv?.createdAt || null;
}

export function formatActivity(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getFullYear() % 100)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function convLabel(conv, lang = getLang()) {
  const time = formatActivity(activityOf(conv));
  const fallback = lang === 'en' ? 'New Chat' : '新对话';
  return `${conv?.title || fallback}${time === '—' ? '' : ` · ${time}`}`;
}
