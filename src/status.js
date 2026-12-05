export const STATUS_META = {
  idle: { label: '未启动', short: '空闲', color: '#7b879b', tone: 'idle' },
  starting: { label: '启动中', short: '启动中', color: '#e8b45f', tone: 'starting' },
  running: { label: '执行中', short: '运行中', color: '#6fcf97', tone: 'running' },
  waiting: { label: '等待输入', short: '待处理', color: '#f0b95f', tone: 'waiting' },
  stopping: { label: '停止中', short: '停止中', color: '#b79bf0', tone: 'stopping' },
  stopped: { label: '已停止', short: '已停止', color: '#8b9bb4', tone: 'stopped' },
  exited: { label: '异常退出', short: '异常', color: '#e07a8b', tone: 'exited' },
};

export function statusMeta(status) {
  return STATUS_META[status] || STATUS_META.idle;
}

export const ACTIVE_STATUSES = new Set(['starting', 'running', 'waiting', 'stopping']);

export function isLive(status) {
  return ACTIVE_STATUSES.has(status);
}

export function timeAgo(iso) {
  if (!iso) return '—';
  const value = new Date(iso).getTime();
  if (!Number.isFinite(value)) return '—';
  const diff = Math.max(0, Date.now() - value);
  if (diff < 45_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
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

export function convLabel(conv) {
  const time = formatActivity(activityOf(conv));
  return `${conv?.title || '新对话'}${time === '—' ? '' : ` · ${time}`}`;
}
