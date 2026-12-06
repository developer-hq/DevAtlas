import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from './i18n.js';

const PLATFORM =
  typeof navigator !== 'undefined' ? `${navigator.platform || ''} ${navigator.userAgent || ''}` : '';
const IS_WIN = /Win/i.test(PLATFORM);
const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(PLATFORM);

// 按当前操作系统给出可直接粘贴执行的安装命令。
function installCommand(id, isEn = false) {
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
    ? `npm i -g @openai/codex  # ${isEn ? 'or' : '或'} brew install --cask codex`
    : 'npm i -g @openai/codex';
}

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
  const { t, isEn } = useI18n();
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

  const cards = [
    {
      id: 'claude',
      badge: 'CC',
      name: 'Claude Code',
      sub: isEn ? t('cliSetup.officialClaude') : 'Anthropic 官方 CLI',
      hint: t('cliSetup.installHintClaude'),
    },
    {
      id: 'agy',
      badge: 'AGY',
      name: 'Antigravity CLI (agy)',
      sub: isEn ? t('cliSetup.officialAgy') : 'Google Antigravity',
      hint: t('cliSetup.installHintAgy'),
    },
    {
      id: 'codex',
      badge: 'CDX',
      name: 'OpenAI Codex CLI (codex)',
      sub: isEn ? t('cliSetup.officialCodex') : 'OpenAI 官方 CLI',
      hint: t('cliSetup.installHintCodex'),
    },
  ];

  const noneInstalled = clis
    ? clis.hasAnyAiCli !== undefined
      ? clis.hasAnyAiCli === false
      : cards.every((item) => {
          const entry = cliEntry(clis, item.id);
          return Boolean(entry) && entry.found === false;
        })
    : false;

  const title = noneInstalled ? t('cliSetup.title') : t('cliSetup.subtitle');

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
          <button type="button" className="icon-btn" onClick={onClose} title={t('cliSetup.close')}>
            ✕
          </button>
        </header>

        <div className="modal-body cli-setup-body">
          {noneInstalled ? (
            <p className="cli-setup-lead">
              {isEn
                ? 'No Claude Code, Antigravity ('
                : '当前系统未检测到 Claude Code、Antigravity ('}
              <code>agy</code>
              {isEn
                ? ') or Codex CLI was detected on this system. Install and sign in to at least one of them before using AI chats; until then you can still open the '
                : ') 或 Codex CLI。建议至少安装并完成其中一个 CLI 的登录配置后再开启 AI 对话；在此之前，你仍可以直接打开 '}
              <strong>{isEn ? 'Bash terminal' : 'Bash 终端'}</strong>
              {isEn
                ? ' (you can even install the CLI from inside it).'
                : ' 使用（甚至直接在 Bash 终端里完成安装）。'}
            </p>
          ) : (
            <p className="cli-setup-lead">
              {isEn
                ? 'The AI CLI required by this chat is not ready. Below are the install and login steps for each tool; when finished, click “Recheck CLI” to continue. You can also use a '
                : '这个对话需要的 AI CLI 尚未就绪。下面是各工具的安装与登录方式，完成后点击「重新检测 CLI」即可继续；也可以先改用 '}
              <strong>{isEn ? 'Bash terminal' : 'Bash 终端'}</strong>
              {isEn ? ' for now.' : '。'}
            </p>
          )}

          <div className="cli-setup-list">
            {cards.map((item) => {
              const entry = cliEntry(clis, item.id);
              const found = noneInstalled ? false : entry ? entry.found !== false : true;
              const command = installCommand(item.id, isEn);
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
                      {found ? t('cliSetup.installed') : t('cliSetup.notInstalled')}
                    </span>
                  </div>

                  <div className="cli-setup-cmd-row">
                    <code className="cli-setup-cmd">{command}</code>
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => copyCommand(item.id, command)}
                      title={t('cliSetup.copyCommand')}
                    >
                      {copied === item.id ? t('cliSetup.copied') : t('cliSetup.copy')}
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
            {rechecking ? t('cliSetup.checking') : t('cliSetup.recheck')}
          </button>
          <span className="cli-setup-foot-spacer" />
          <button type="button" className="btn" onClick={onUseBash}>
            {isEn ? 'Use Bash Terminal' : '先使用 Bash 终端'}
          </button>
          <button type="button" className="btn primary" onClick={onClose}>
            {isEn ? 'Maybe Later' : '稍后再说'}
          </button>
        </footer>
      </div>
    </div>
  );
}
