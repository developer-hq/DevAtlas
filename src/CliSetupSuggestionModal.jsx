import React, { useEffect, useRef, useState } from 'react';

const PLATFORM =
  typeof navigator !== 'undefined' ? `${navigator.platform || ''} ${navigator.userAgent || ''}` : '';
const IS_WIN = /Win/i.test(PLATFORM);
const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(PLATFORM);

// 按当前操作系统给出可直接粘贴执行的安装命令。
function installCommand(id) {
  if (id === 'claude') {
    return IS_WIN
      ? 'npm i -g @anthropic-ai/claude-code'
      : 'curl -fsSL https://claude.ai/install.sh | bash';
  }
  if (id === 'agy') {
    return IS_WIN
      ? 'irm https://antigravity.google/cli/install.ps1 | iex'
      : 'curl -fsSL https://antigravity.google/cli/install.sh | bash';
  }
  return IS_MAC
    ? 'npm i -g @openai/codex  # 或 brew install --cask codex'
    : 'npm i -g @openai/codex';
}

const CLI_CARDS = [
  {
    id: 'claude',
    badge: 'CC',
    name: 'Claude Code',
    sub: 'Anthropic 官方 CLI',
    hint: '安装后在终端运行 claude 完成登录或配置 ~/.claude/settings.json',
  },
  {
    id: 'agy',
    badge: 'AGY',
    name: 'Antigravity CLI (agy)',
    sub: 'Google Antigravity',
    hint: '安装后运行 agy 完成 Google 账号登录（或配置 GEMINI_API_KEY）',
  },
  {
    id: 'codex',
    badge: 'CDX',
    name: 'OpenAI Codex CLI (codex)',
    sub: 'OpenAI 官方 CLI',
    hint: '安装后运行 codex login 完成登录（或配置 OPENAI_API_KEY）',
  },
];

function cliEntry(clis, id) {
  if (!clis) return null;
  if (Array.isArray(clis)) return clis.find((item) => item && item.id === id) || null;
  if (clis.byId && typeof clis.byId === 'object') return clis.byId[id] || null;
  if (Array.isArray(clis.list)) return clis.list.find((item) => item && item.id === id) || null;
  return clis[id] || null;
}

// 优先 Clipboard API，非安全上下文时降级到 textarea + execCommand。
async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 权限被拒，继续走降级方案。
    }
  }
  let area = null;
  try {
    area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-9999px';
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

/**
 * 未检测到 AI CLI 时的安装引导弹窗。
 * - 自动弹出只由 App 控制；这里只负责展示、复制命令、重新检测。
 * - `clis` 可能是 { list, byId, hasAnyAiCli }，也可能是历史数组格式。
 */
export default function CliSetupSuggestionModal({
  open,
  clis,
  rechecking = false,
  onRecheck,
  onUseBash,
  onClose,
}) {
  const [copied, setCopied] = useState(null);
  const copyTimer = useRef(null);

  useEffect(() => {
    if (!open) {
      setCopied(null);
      window.clearTimeout(copyTimer.current);
    }
  }, [open]);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  if (!open) return null;

  const noneInstalled = clis
    ? clis.hasAnyAiCli !== undefined
      ? clis.hasAnyAiCli === false
      : CLI_CARDS.every((item) => {
          const entry = cliEntry(clis, item.id);
          return Boolean(entry) && entry.found === false;
        })
    : false;

  const title = noneInstalled ? '未检测到可用的 AI CLI 工具' : '配置 AI CLI 工具';

  const copyCommand = async (id, command) => {
    const ok = await copyText(command);
    if (!ok) return;
    setCopied(id);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(null), 1500);
  };

  return (
    <div className="modal-backdrop cli-setup-backdrop" onMouseDown={onClose}>
      <div
        className="modal cli-setup-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <span className="modal-kicker">CLI SETUP</span>
            <h2>{title}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="关闭安装引导">
            ✕
          </button>
        </header>

        <div className="modal-body cli-setup-body">
          {noneInstalled ? (
            <p className="cli-setup-lead">
              {'当前系统未检测到 Claude Code、Antigravity ('}
              <code>agy</code>
              {') 或 Codex CLI。建议至少安装并完成其中一个 CLI 的登录配置后再开启 AI 对话；在此之前，你仍可以直接打开 '}
              <strong>Bash 终端</strong>
              {' 使用（甚至直接在 Bash 终端里完成安装）。'}
            </p>
          ) : (
            <p className="cli-setup-lead">
              {'这个对话需要的 AI CLI 尚未就绪。下面是各工具的安装与登录方式，完成后点击「重新检测 CLI」即可继续；也可以先改用 '}
              <strong>Bash 终端</strong>
              {'。'}
            </p>
          )}

          <div className="cli-setup-list">
            {CLI_CARDS.map((item) => {
              const entry = cliEntry(clis, item.id);
              const found = noneInstalled ? false : entry ? entry.found !== false : true;
              const command = installCommand(item.id);
              return (
                <section className="cli-setup-card" key={item.id}>
                  <div className="cli-setup-card-head">
                    <span className={`conv-cli-badge cli-${item.id}`} title={item.name}>
                      {item.badge}
                    </span>
                    <div className="cli-setup-card-title">
                      <strong className="cli-setup-card-name">{item.name}</strong>
                      <span className="cli-setup-card-sub">{item.sub}</span>
                    </div>
                    <span className={`cli-setup-status ${found ? 'ok' : 'missing'}`}>
                      {found ? '已安装' : '未安装'}
                    </span>
                  </div>

                  <div className="cli-setup-cmd-row">
                    <code className="cli-setup-cmd">{command}</code>
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => copyCommand(item.id, command)}
                      title="复制安装命令"
                    >
                      {copied === item.id ? '已复制' : '复制命令'}
                    </button>
                  </div>

                  <p className="cli-setup-hint">{item.hint}</p>
                </section>
              );
            })}
          </div>
        </div>

        <footer className="modal-foot cli-setup-foot">
          <button type="button" className="btn" onClick={onRecheck} disabled={rechecking}>
            {rechecking ? '检测中…' : '重新检测 CLI'}
          </button>
          <span className="cli-setup-foot-spacer" />
          <button type="button" className="btn" onClick={onUseBash}>
            先使用 Bash 终端
          </button>
          <button type="button" className="btn primary" onClick={onClose}>
            稍后再说
          </button>
        </footer>
      </div>
    </div>
  );
}
