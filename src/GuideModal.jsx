import React, { useEffect, useState } from 'react';
import { useI18n } from './i18n.js';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const MOD = IS_MAC ? '⌘' : 'Ctrl';

const CARDS_ZH = [
  {
    id: 'canvas',
    icon: '🗺️',
    badge: '01 · 核心工作台',
    title: '画布与任务组：把复杂项目拆成并行工位',
    lead: '不用在十几个黑框终端之间来回切。画布上每一张卡片就是一个独立任务组，负责项目里的一个模块或阶段。',
    visual: {
      type: 'flow',
      steps: [
        { icon: '🖱️', title: '空白处右键', sub: '新建任务组卡片' },
        { icon: '📂', title: '绑定子目录与 Skill', sub: '支持 Tab 自动补全' },
        { icon: '💬', title: '点 + 对话 / 双击进终端', sub: '自动启动 CC / AGY / Codex' },
        { icon: '⚡', title: '卡片间拖线协作', sub: '上下游 Agent 自动交接' },
      ],
    },
    tips: [
      '双击对话直接打开并自动启动 AI CLI，收起终端后后台继续运行；琥珀色圆点表示正在等你确认。',
      '每个任务组可挂载各自专属的 Skill（顶栏「Skill 库」或右侧「详情」），避免无关上下文干扰。',
    ],
  },
  {
    id: 'agents',
    icon: '⚡',
    badge: '02 · 三级 Agent 协同',
    title: '入口澄清 → 全局主控 → 画布分控',
    lead: '右侧栏就是你的 AI 指挥中心：可以同时聊多个新想法，理清后再交给主控自动派发到画布各个任务组。',
    visual: {
      type: 'tiers',
      tiers: [
        {
          tag: 'Tier 1 · 入口澄清 Agents（右下列表可并发新建多个）',
          desc: '当你只有模糊想法时，先跟入口 Agent 对话；它会像需求顾问一样帮你追问边界，确认后再递交给主控（可排队等待或立即插队）。',
          tone: 'cyan',
        },
        {
          tag: 'Tier 2 · 全局主控 Agent（右上角唯一主控）',
          desc: '统筹整个项目进度，自动把明确后的需求拆解、派发给画布上对应的分控任务组，并回收执行结果。',
          tone: 'gold',
        },
        {
          tag: 'Tier 3 · 画布分控 Agents（各个任务组里的具体对话）',
          desc: '在各自绑定的子目录里专心写代码、跑测试、修 Bug，互不踩踏。',
          tone: 'green',
        },
      ],
    },
    tips: [
      '拖动右侧栏左边缘可自由拉宽（最宽几乎全屏），双击左边缘可一键在「宽屏 / 标准」间切换。',
      '默认开启「需人类批准」护栏，关键操作会先弹窗/卡片请你点批准，放心可控。',
    ],
  },
  {
    id: 'files',
    icon: '📁',
    badge: '03 · 文件、预览与双向拖拽',
    title: '像 VS Code 一样看文件，拖进拖出零阻力',
    lead: '顶栏点「📁 文件」或按 Ctrl+B 展开左侧文件浏览器，本地项目与 SSH 远端服务器体验完全一致。',
    visual: {
      type: 'grid',
      items: [
        { icon: '👁️', title: '多格式安全预览', sub: '支持 PDF / Markdown 分栏 / HTML 沙箱 / 图片 / 代码，自带防卡死大小与内存上限。' },
        { icon: '📥', title: '拖进对话 / 拖进目录', sub: '把本机任意文件或文件夹直接拖到终端即可插路径；拖进左侧文件树直接上传到对应目录。' },
        { icon: '⤓', title: '远端文件拖出下载', sub: '鼠标悬停在文件上，按住右侧 ⤓ 直接拖到本机桌面或文件夹即可下载。' },
        { icon: '🔗', title: '终端直开与定位', sub: `终端里 ${MOD}+点击 链接或相对路径直接用系统默认应用打开；右键可「在资源管理器中显示」。` },
      ],
    },
    tips: [
      '在 SSH 远端模式下，文件树右键还支持「用本机默认应用打开」（自动拉取到本地临时打开）。',
    ],
  },
  {
    id: 'ssh',
    icon: '🌐',
    badge: '04 · 原生 SSH 远端与多窗口',
    title: '直连远程 Linux 服务器，代理与端口全自动',
    lead: '顶栏点「🌐 SSH 远程」直接读取本机 ~/.ssh/config（与 VS Code Remote-SSH 互通），远端仅在 ~ 安装一份轻量服务。',
    visual: {
      type: 'grid',
      items: [
        { icon: '🔀', title: '自动端口转发 + 本地浏览器直开', sub: '远端启动 Vite/Next/FastAPI/Jupyter 时自动转发到 127.0.0.1；终端 Ctrl+点击或远端 $BROWSER 直接开本机浏览器。' },
        { icon: '🔑', title: '继承系统代理与 CLI 登录态', sub: '远端自动继承系统 bash 代理与登录环境；本地实时同步 Windows/macOS 系统环境变量，改配置无需重启软件。' },
        { icon: '🪟', title: 'VS Code 式独立多窗口', sub: `按 ${MOD}+Shift+N 或点工作区旁的 ⧉，同时开多个独立窗口并行操作本地与多台服务器。` },
        { icon: '⌨️', title: '工作目录自动补全', sub: '选本地目录、SSH 远端目录或任务组子目录时，输入路径即可弹出补全菜单，按 Tab 逐级钻取。' },
      ],
    },
    tips: [
      '如果网络波动导致 SSH 隧道断开，DevAtlas 会自动重连，并在顶部给出明确状态条与一键重连按钮。',
    ],
  },
  {
    id: 'shortcuts',
    icon: '⌨️',
    badge: '05 · 常用快捷键与小技巧',
    title: '记住这 6 个操作，立刻顺手如飞',
    lead: '平时不需要记复杂菜单，下面是最常用的高频入口（底部「执行历史」已默认收起，需要时点左下角小按钮即可展开）。',
    visual: {
      type: 'shortcuts',
      rows: [
        { keys: `${MOD} + B`, desc: '展开 / 收起左侧文件浏览器' },
        { keys: `${MOD} + Shift + N`, desc: '新建独立 DevAtlas 窗口（并行多项目 / 多 SSH）' },
        { keys: `${MOD} + Shift + O`, desc: '打开工作区管理（切换 / 新建 / 迁移）' },
        { keys: `${MOD} + \``, desc: '展开 / 收起底部对话终端抽屉' },
        { keys: `${MOD} + 点击`, desc: '在终端中直接打开链接、本地/远端文件与相对目录' },
        { keys: 'Tab / ↑↓', desc: '任意工作目录输入框实时自动补全并逐级进入子目录' },
      ],
    },
    tips: [
      '随时点击顶栏右上角「? 教程」按钮，即可再次打开这份功能速查卡片。',
    ],
  },
];

const CARDS_EN = [
  {
    id: 'canvas',
    icon: '🗺️',
    badge: '01 · Core Canvas',
    title: 'Infinite Canvas & Task Groups',
    lead: 'Each card on the canvas is an isolated task group bound to a subdirectory, dedicated skills, and parallel CLI chats.',
    visual: {
      type: 'flow',
      steps: [
        { icon: '🖱️', title: 'Right-click Canvas', sub: 'Create a task group' },
        { icon: '📂', title: 'Bind Folder & Skills', sub: 'Tab path autocomplete' },
        { icon: '💬', title: '+ Chat / Double-click', sub: 'Auto-starts CC / AGY / Codex' },
        { icon: '⚡', title: 'Connect Cards', sub: 'A2A handoff between agents' },
      ],
    },
    tips: [
      'Double-click any chat to launch its CLI automatically; collapsing the drawer keeps it running in the background.',
      'Mount per-card skills from the topbar Skill Library to keep every agent focused.',
    ],
  },
  {
    id: 'agents',
    icon: '⚡',
    badge: '02 · 3-Tier Agent Orchestration',
    title: 'Intake Agents → Global Master → Canvas Workers',
    lead: 'Use the right sidebar as your command center: refine ideas concurrently with Intake Agents, then let the Master dispatch tasks to canvas groups.',
    visual: {
      type: 'tiers',
      tiers: [
        {
          tag: 'Tier 1 · Intake Agents (multiple concurrent chats)',
          desc: 'Clarify fuzzy requirements via structured Q&A, then queue or immediately hand off finalized specs to the Master.',
          tone: 'cyan',
        },
        {
          tag: 'Tier 2 · Global Master Agent (single router)',
          desc: 'Coordinates the entire workspace, dispatches scoped tasks to canvas task groups, and collects results.',
          tone: 'gold',
        },
        {
          tag: 'Tier 3 · Canvas Worker Agents',
          desc: 'Execute focused coding, debugging, and verification inside their assigned subdirectories.',
          tone: 'green',
        },
      ],
    },
    tips: [
      'Drag the left edge of the right sidebar to widen it, or double-click the edge to toggle wide mode.',
    ],
  },
  {
    id: 'files',
    icon: '📁',
    badge: '03 · Explorer, Previews & Drag-and-Drop',
    title: 'VS Code-Style File Tree & Safe Previews',
    lead: `Press ${MOD}+B to toggle the Explorer (works identically for Local and SSH Remote workspaces).`,
    visual: {
      type: 'grid',
      items: [
        { icon: '👁️', title: 'Multi-Format Preview', sub: 'PDF, split Markdown, sandboxed HTML, images, and code with built-in size & memory limits.' },
        { icon: '📥', title: 'Drag In to Chat / Tree', sub: 'Drop local files into any terminal to insert paths, or onto the file tree to upload.' },
        { icon: '⤓', title: 'Drag Out to Download', sub: 'Drag the ⤓ handle on any remote file straight to your desktop or folder.' },
        { icon: '🔗', title: 'Ctrl+Click Open & Reveal', sub: `${MOD}+Click links or relative paths in terminals to open natively; right-click to reveal in Explorer.` },
      ],
    },
    tips: [
      'In SSH Remote mode, right-click any file in the Explorer to open it with your local OS default app.',
    ],
  },
  {
    id: 'ssh',
    icon: '🌐',
    badge: '04 · Native SSH Remote & Auto-Forward',
    title: 'Seamless Remote Linux Servers & Multi-Window',
    lead: 'Click "SSH Remote" in the top bar to reuse ~/.ssh/config (shared with VS Code) with a single install in ~/.devatlas-server/current.',
    visual: {
      type: 'grid',
      items: [
        { icon: '🔀', title: 'Auto Port-Forward + Local Browser', sub: 'New remote dev ports forward automatically to 127.0.0.1; Ctrl+Click and $BROWSER always open your local browser.' },
        { icon: '🔑', title: 'Live Proxy & CLI Auth Inheritance', sub: 'Inherits remote bash proxy/env and live local Windows/macOS env vars without restarting DevAtlas.' },
        { icon: '🪟', title: 'Independent Multi-Window', sub: `Press ${MOD}+Shift+N or click ⧉ beside any workspace to run local & remote projects side-by-side.` },
        { icon: '⌨️', title: 'Directory Autocomplete', sub: 'Real-time Tab directory completion in SSH browser, task group cwd, workspace open, and settings.' },
      ],
    },
    tips: [
      'If an SSH tunnel drops briefly, DevAtlas automatically reconnects and shows a clear status banner.',
    ],
  },
  {
    id: 'shortcuts',
    icon: '⌨️',
    badge: '05 · Essential Shortcuts',
    title: '6 Shortcuts to Master DevAtlas',
    lead: 'The bottom Execution Timeline is hidden by default to keep the canvas spacious—reopen it anytime from the bottom-left pill.',
    visual: {
      type: 'shortcuts',
      rows: [
        { keys: `${MOD} + B`, desc: 'Toggle File Explorer sidebar' },
        { keys: `${MOD} + Shift + N`, desc: 'Open a new independent DevAtlas window' },
        { keys: `${MOD} + Shift + O`, desc: 'Open Workspace Manager' },
        { keys: `${MOD} + \``, desc: 'Toggle bottom Terminal Dock' },
        { keys: `${MOD} + Click`, desc: 'Open links, files, or relative paths from terminal' },
        { keys: 'Tab / ↑↓', desc: 'Autocomplete and drill into directories' },
      ],
    },
    tips: [
      'Click the "? Guide" button in the top bar anytime to reopen these cards.',
    ],
  },
];

export default function GuideModal({ open, onClose }) {
  const { isEn } = useI18n();
  const cards = isEn ? CARDS_EN : CARDS_ZH;
  const [step, setStep] = useState(0);
  const [dontShowAgain, setDontShowAgain] = useState(true);

  useEffect(() => {
    if (open) setStep(0);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'ArrowRight') setStep((s) => Math.min(cards.length - 1, s + 1));
      if (e.key === 'ArrowLeft') setStep((s) => Math.max(0, s - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, cards.length]);

  if (!open) return null;

  const current = cards[step] || cards[0];
  const isLast = step === cards.length - 1;

  const handleClose = () => {
    onClose?.({ dontShowAgain });
  };

  return (
    <div className="modal-backdrop guide-backdrop" onMouseDown={handleClose}>
      <div
        className="modal guide-modal"
        data-testid="guide-modal"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="guide-head">
          <div className="guide-head-left">
            <span className="modal-kicker">
              {isEn ? 'QUICK START GUIDE · INTERACTIVE CARDS' : '快速上手指南 · 功能教学卡片'}
            </span>
            <div className="guide-step-pills" role="tablist">
              {cards.map((c, idx) => (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === step}
                  className={`guide-step-pill ${idx === step ? 'is-active' : ''}`}
                  data-testid={`guide-step-${idx}`}
                  onClick={() => setStep(idx)}
                >
                  <span>{c.icon}</span>
                  <em>{idx + 1}</em>
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={handleClose}
            title={isEn ? 'Close' : '关闭'}
          >
            ✕
          </button>
        </header>

        <div className="guide-body">
          <div className="guide-card-hero">
            <div className="guide-hero-icon">{current.icon}</div>
            <div className="guide-hero-copy">
              <span className="guide-badge">{current.badge}</span>
              <h2>{current.title}</h2>
              <p>{current.lead}</p>
            </div>
          </div>

          {current.visual?.type === 'flow' && (
            <div className="guide-flow">
              {current.visual.steps.map((s, idx) => (
                <React.Fragment key={s.title}>
                  <div className="guide-flow-node">
                    <span className="guide-flow-icon">{s.icon}</span>
                    <strong>{s.title}</strong>
                    <small>{s.sub}</small>
                  </div>
                  {idx < current.visual.steps.length - 1 && (
                    <span className="guide-flow-arrow">→</span>
                  )}
                </React.Fragment>
              ))}
            </div>
          )}

          {current.visual?.type === 'tiers' && (
            <div className="guide-tiers">
              {current.visual.tiers.map((tier, idx) => (
                <div key={tier.tag} className={`guide-tier is-${tier.tone}`}>
                  <div className="guide-tier-tag">{tier.tag}</div>
                  <p>{tier.desc}</p>
                  {idx < current.visual.tiers.length - 1 && (
                    <span className="guide-tier-down">↓</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {current.visual?.type === 'grid' && (
            <div className="guide-grid">
              {current.visual.items.map((item) => (
                <div key={item.title} className="guide-grid-item">
                  <div className="guide-grid-head">
                    <span>{item.icon}</span>
                    <strong>{item.title}</strong>
                  </div>
                  <p>{item.sub}</p>
                </div>
              ))}
            </div>
          )}

          {current.visual?.type === 'shortcuts' && (
            <div className="guide-shortcuts">
              {current.visual.rows.map((row) => (
                <div key={row.keys} className="guide-shortcut-row">
                  <kbd>{row.keys}</kbd>
                  <span>{row.desc}</span>
                </div>
              ))}
            </div>
          )}

          {Array.isArray(current.tips) && current.tips.length > 0 && (
            <div className="guide-tips">
              {current.tips.map((tip) => (
                <div key={tip} className="guide-tip-line">
                  <span>✦</span>
                  <span>{tip}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <footer className="guide-foot">
          <label className="guide-dont-show">
            <input
              type="checkbox"
              checked={dontShowAgain}
              onChange={(e) => setDontShowAgain(e.target.checked)}
            />
            <span>{isEn ? "Don't show automatically next time" : '下次启动不再自动弹出'}</span>
          </label>

          <div className="guide-foot-actions">
            <span className="guide-counter">
              {step + 1} / {cards.length}
            </span>
            {step > 0 && (
              <button
                type="button"
                className="btn"
                onClick={() => setStep((s) => Math.max(0, s - 1))}
              >
                ← {isEn ? 'Prev' : '上一张'}
              </button>
            )}
            {!isLast ? (
              <button
                type="button"
                className="btn primary"
                data-testid="guide-next-btn"
                onClick={() => setStep((s) => Math.min(cards.length - 1, s + 1))}
              >
                {isEn ? 'Next' : '下一张'} →
              </button>
            ) : (
              <button
                type="button"
                className="btn primary"
                data-testid="guide-done-btn"
                onClick={handleClose}
              >
                ✓ {isEn ? 'Start Using DevAtlas' : '开始使用 DevAtlas'}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
