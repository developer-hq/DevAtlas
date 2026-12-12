<div align="center">

# DevAtlas

**The flow-control surface for one human commanding 10–20+ parallel native AI coding agents.**

<p>
  <b>English</b> ·
  <a href="README.zh-CN.md">简体中文</a>
  &nbsp;·&nbsp;
  <a href="#video-demos">📺 Video Demos (P1 & P2)</a>
  &nbsp;·&nbsp;
  <a href="#license">MIT License</a>
</p>

<p>
  A <b>100% local, native-CLI</b> control surface for <b>Claude Code</b>, <b>Antigravity CLI (<code>agy</code>)</b>, <b>Codex CLI (<code>codex</code>)</b>, and local <b>Bash</b> — infinite-canvas task cards, structured context links, chat-level A2A flow control, and one unified completion inbox. Built to keep <b>one engineer in unbroken flow</b>.
</p>

</div>

![DevAtlas infinite-canvas flow control surface](docs/images/en/01-overview-canvas.png)

---

<a id="video-demos"></a>
## 📺 Video Demos

Play both narrated walkthroughs directly below — **Part 1** covers the five engineering problems solved end to end, and **Part 2** shows four parallel native CLIs patching `markedjs/marked`.

<a id="video-demo-p1"></a>
### Part 1 · Core Value Overview (3:15)

Infinite-canvas native-CLI engine, dashed structured context bus, main-canvas colored 90° circuit A2A flow control with Hook guardrails, bottom-up Gantt Roadmap drawer, and unified completion notifications + TODO capture.

https://github.com/user-attachments/assets/077f26e2-5c09-48c2-a126-1e240d0164e8

<a id="video-demo-p2"></a>
### Part 2 · Real-World Case Study: `markedjs/marked` (1:55)

Single-human 3-track parallel patching (`1 → 3 → 1` DAG): four live native Claude Code terminals, notification + Gantt Roadmap review, and an all-green release gate (**40 min → 12 min**).

https://github.com/user-attachments/assets/870da941-7c4b-4311-8283-b88682c7fbcb

---

## The Core Insight

When AI coding agents can run in parallel cheaply, **model speed stops being the bottleneck**. The bottleneck becomes **human cognitive bandwidth**: remembering what 20 terminals are doing, keeping context clean, handing work off safely, and knowing when to zoom out.

DevAtlas is a **100% local, native-CLI flow control surface**. It does not wrap agents in a toy chat box — it launches the real `claude.exe` / `agy.exe` / `codex.exe` / `bash` inside real ConPTY/PTY terminals, then adds the missing layer around them: **spatial memory, structured context, deterministic handoff, execution history, and a single calm inbox**.

**Who it is for:** engineers already running 5–20 CLI agents in parallel; indie hackers, full-stack/backend engineers, maintainers, and tech leads who want to conduct the whole orchestra at single-person cognitive bandwidth instead of `Alt+Tab`-polling black boxes.

---

## The 5 Engineering Problems We Solve

| # | The visceral pain | DevAtlas mechanism | The value |
| --- | --- | --- | --- |
| **01** | **High-concurrency working-memory overflow** — terminal #20 is open; terminals #1–#19 are a blur | **Infinite Canvas Atlas + spatially anchored Task Cards + native floating terminals** | Working memory is externalized onto a map, with 100% genuine native CLI ergonomics |
| **02** | **Context rot & copy-paste tax** — long chats turn dirty; every new window needs the same background pasted again | **Two-level structured context bus** — dashed card-level hyperlinks + chat-level focused handoffs, direct-upstream-only injection | Every `new chat` starts clean with exactly the briefing it needs |
| **03** | **Easy to parallelize, dangerous to chain** — A finishing cannot safely trigger B; full-auto feels like a runaway loop | **Main-canvas chat-to-chat A2A flow control** — M7120 control-circuit wiring with strict hook guardrails | Automated handoff speed with deterministic, hardware-like safety |
| **04** | **Call-stack drift & roadmap amnesia** — deep in implementation details, you lose the global plan | **Bottom-up expandable Gantt execution history / Roadmap Drawer** | Dive deep and return to the full timeline at any instant without losing where you came from |
| **05** | **Polling breaks flow & fleeting ideas vanish** — switching 20 windows to ask "done yet?"; good ideas die in seconds | **Cross-CLI unified completion inbox + built-in manual TODO capture** | Agents report to one calm command desk; ideas are caught in 3 seconds |

---

## Feature Lookup Manual ("How Do I…?")

New here? Find the exact operation in one click — every answer includes the concrete steps and its screenshot.

| I want to… | Jump to |
| --- | --- |
| **📺 Watch Video Demos (P1 Overview & P2 Case Study)** | [Open video demos](#video-demos) |
| **Create a task group, pick a CLI, and maintain the task card** | [Create a task group & choose a CLI](#task-groups) |
| **Preview a chat's first prompt, open it, and recall a minimized terminal** | [Preview, open, and recall terminals](#terminals) |
| **Pass context to another task without copy-pasting** | [Dashed context bus & prompt preview](#context-bus) |
| **View or edit a group Workdoc (or the global Workdoc)** | [Shared Workdocs](#workdocs) |
| **Open the Multi-Conv Workspace for side-by-side terminals** | [Multi-Conv Workspace](#multi-conv) |
| **Wire Chat-to-Chat A2A flow control and activate it** | [A2A flow control](#a2a-flow) |
| **Read the Gantt Roadmap, inspect a run, or resize the drawer** | [Execution History / Roadmap](#roadmap) |
| **Review completion notifications and capture a TODO** | [Unified inbox & TODO capture](#inbox) |
| **Scaffold a task group with `✦ AI Generate` or complete a task card** | [AI Generate & AI Complete](#ai-workdocs) |
| **Look up every keyboard shortcut** | [Keyboard Shortcuts](#shortcuts) |
| **Install and launch DevAtlas** | [Quick Start](#quick-start) |

---

<a id="task-groups"></a>
## Problem 01 · High-Concurrency Working-Memory Overflow

**The pain.** You open the 20th terminal and realize you have forgotten what the first 19 are doing, which ones finished, and which ones are blocked. Compute is abundant; your working memory is not.

**The mechanism.**

- **Infinite Canvas Atlas.** Every parallel stream is a spatially anchored **Task Card** showing progress, blocker, next step, CLI badge (`CC` / `AGY` / `CDX` / `SH`), and last activity. Positions and viewport persist automatically. The **Minimap** highlights active (`green`) and waiting-for-human (`amber`) agents at a glance.
- **100% native ConPTY/PTY terminals.** No chat wrapper. Each conversation launches your machine's real CLI binary, preserving native TUI shortcuts, tool calls, `--resume` sessions, and finish hooks.
- **Single-click preview, double-click step-in.** Single-click a conversation row for a frosted bubble with its first human prompt; double-click to pop open a draggable, resizable, maximizable floating terminal (default `880×540`).
- **Close without killing.** Closing the floating terminal never kills the process. Agents keep running in the background and appear in the bottom tray for instant recall.

### Create a task group & choose a CLI

1. **Right-click any empty canvas space → `New Task Group`** (or click **`+ Group`** in the top bar).
2. Click the card header to open the **right-side Task Group Inspector**. Set the group title, English subtitle, working directory, and color.
3. Drag the **task-card progress slider** (for example `86%`) and fill the six fields: *Why / Discussed / Steps / Progress / Blocker / Next*.
4. Use **`▤ Workdoc`** to open the shared group document, or **`✦ AI Complete`** to synthesize the card from the current project state.
5. At the bottom of the card, choose the CLI for the next conversation — **`Claude Code` / `Antigravity` / `Codex` / `Bash`** — then click **`+ Chat`**.

![Selecting a task card: filled fields, 86% progress slider, workdoc and AI-complete buttons in the Inspector, plus the CLI selector on the card](docs/images/en/09-task-card-inspector.png)

<a id="terminals"></a>
### Preview, open, run, and recall native terminals

1. **Single-click a conversation row** — a frosted bubble shows the exact **first human prompt** for that session, without opening the terminal.
2. **Double-click the row** — a draggable, resizable, maximizable floating terminal opens over the canvas.
3. Each row can launch a different CLI, so you can run **four or more native CLIs concurrently** on the same canvas.
4. **Close the dock with `✕`** — the PTY keeps running. A bottom-center tray pill appears: *“N terminals running in the background · click to expand”*.
5. Reopen the dock from the tray at any time, or press `Ctrl/Cmd + \``.

![Single-click a chat row to peek at its first prompt while the CLI badge and + Chat button stay visible](docs/images/en/10-chat-interactions-bubble-menu.png)

![Floating native terminal over the canvas with the Inspector open](docs/images/en/04-floating-terminal.png)

![Four task cards running four native CLI conversations concurrently](docs/images/en/06-quad-native-cli.png)

![A minimized background terminal represented by the bottom tray pill, with converging context edges above](docs/images/en/05-release-gate-tray.png)

**The value.** Your working memory becomes a map you can see — while the terminals remain real native terminals, not a degraded reimplementation.

---

<a id="context-bus"></a>
## Problem 02 · Context Rot & Copy-Paste Tax

**The pain.** A long chat gets polluted. Opening a fresh one means re-pasting specs, constraints, and upstream decisions. Doing that for 20 parallel agents is a full-time copy-paste job.

**The mechanism — a two-level structured context bus.**

1. **Card-level dashed context links (`A → B`).**
   - Each task group carries a structured **Task Card** (*Why / Discussed / Steps / Progress / Blocker / Next*) plus a concurrency-locked shared **Workdoc** (`workdocs/…`, serialized safely through `bin/workdoc.js`).
   - Drawing `A → B` auto-injects **A's task card + key workdoc excerpts** (completed changes, mandatory rules, TODOs, known issues; capped at **1,200 chars per upstream / 4,000 chars total**) into every CLI launch inside **B**: `--append-system-prompt` for Claude Code, an isolated `AGENTS.md` + `--add-dir` for Antigravity, and `-c developer_instructions=…` for Codex.
   - **Direct upstream only** — never recursive explosion. Click the `⌘` affordance beside any conversation to preview the exact injected payload before launch.
2. **Chat-level focused handoffs.** Complex task groups expand into a multi-conversation canvas where separate `CC` / `AGY` / `CDX` chats stay laser-focused on distinct subproblems and hand off clean context along chat-level edges on demand.

### Wire a dashed context link and verify the exact payload

1. **Drag from a Task Card edge handle (`A`) onto another card (`B`).** A dashed link labelled **`Context`** appears.
2. Point **B's** new conversation at the link; every CLI launch inside B receives A's task card + Workdoc excerpts.
3. Click the **`⌘`** button beside a conversation to inspect the **exact injected system prompt** before launching — no guessing.
4. Only direct upstream is injected, and the size caps prevent prompt bloat.

![Transparent preview of the structured context injected by an upstream dashed link](docs/images/en/02-context-preview.png)

<a id="workdocs"></a>
### Share a Workdoc across every chat in a group

1. In the Inspector, click **`▤ Workdoc`**; for the project-wide document, click **`▤ Global Workdoc`** in the top bar.
2. Edit structured Markdown with standard sections: **Completed Changes / Mandatory Rules / TODO / Known Issues**.
3. Click **Save**. Writes acquire a file lock, so parallel agents cannot overwrite each other.
4. Inside any terminal, append safely through the CLI:
   ```bash
   node bin/workdoc.js append "what changed and how it was verified"
   node bin/workdoc.js rule "mandatory rule for every downstream agent"
   node bin/workdoc.js todo "follow-up task"
   node bin/workdoc.js global append "cross-group architectural decision"
   ```

![The Workdoc editor with structured Markdown and the bin/workdoc.js usage hint](docs/images/en/11-workdoc-editor.png)

<a id="multi-conv"></a>
### Open the Multi-Conv Workspace for a complex task

1. **Double-click a conversation** to open its floating terminal dock.
2. Click **`Multi-Conv Canvas`** in the dock header — the dock switches from a single terminal to a multi-conversation canvas.
3. The top HUD shows live **flow-control stats** (`Armed / Queued / A2A done / Synced`). Each card exposes **`Extract Context`**, **`↳ Derive`**, and start/stop controls.
4. **Right-click the canvas** to create a chat, derive a child chat, or introduce an existing chat; **drag between card ports** to wire context or flow-control edges.
5. Use the frame/controls at the bottom-left to fit or zoom the whole workspace.

![Multi-conversation workspace with three Chat cards, a bold dashed context link and an activated 90° A2A flow pipe](docs/images/en/13-multi-conv-workspace.png)

**The value.** Zero copy-pasting, zero context pollution. Each new chat receives the exact upstream briefing it needs — and nothing else.

---

<a id="a2a-flow"></a>
## Problem 03 · Parallelize Is Easy, Chaining Is Dangerous

**The pain.** Running many agents at once is fine. But when Agent A finishes, there is no safe protocol to trigger Agent B. Babysitting breaks flow; naive full-auto chaining explodes context, edits code unchecked, and loops forever.

**The mechanism — main-canvas chat-to-chat A2A flow control (M7120 control-circuit routing).**

- **Drag directly from any Chat pin onto any target Chat row** — same-card or cross-card — to wire a **colored solid 90° orthogonal circuit trace with a crisp directional arrowhead**. It is visually distinct from **dashed** task-card context links.
- **A PCB-like visual state machine.** Pure flat wire color when idle; a glowing hollow conduit with traveling photons when `armed` / `queued` / `transmitting`; a locked emerald trace after single-shot completion (`1/1`).
- **Parallel-safe `queued` delivery.** A and B run in parallel without blocking each other. If A finishes first, the edge waits until B is idle before delivering; if B finishes first, A's completion is delivered immediately.
- **Strict 1-by-1 FIFO fan-in.** When `A → B` and `C → B` both exist, B processes exactly one upstream per turn — never dumping all contexts into one prompt.
- **Hard safety guardrails.** Each wire fires **at most once** (`1/1`) and then locks. Three layers prevent loops and recursion: DFS cycle rejection at link creation/activation, a runtime **8-hop cap + visited-set circuit breaker**, and a `PreToolUse` hook that blocks agents from calling `/api/flow`, `/api/conv-links`, or `/api/conversations/*/input` themselves.
- **Hook-enforced read-only fallback (`ask_human_only`).** If a wire has no usage instruction, `server/cli/flow-guard-hook.js` physically blocks `Write` / `Edit` / `Bash`. The downstream agent can inspect shared files (`Read` / `Glob` / `Grep`) and must ask the human before changing anything.
- **Shared working directory.** B reads A's generated files directly, so large artifacts never need to be stuffed into prompts.

### Wire a Chat-to-Chat A2A link

1. **Drag from a Chat row's circular pin** onto any target Chat row — same card or across cards.
2. A colored **90° solid circuit trace with a directional arrowhead** appears; the pin stays lit to show it is wired.
3. Idle wires show a compact capsule with **`▶ Arm`**, **`✎`**, and **`×`**.
4. Drag from the left pin or right pin depending on routing; the orthogonal autorouter keeps the trace clean.

![Main canvas with colored solid 90° A2A circuit wires and dashed task-card context links](docs/images/en/07-chat-a2a-flow-control.png)

### Configure auto-exec vs. the Hook read-only fallback

1. Click **`✎`** on an idle wire to open the **A2A Flow Link Editor**.
2. **Write a downstream instruction** to create an `auto_exec` wire: the downstream agent executes the instruction when the upstream completes.
3. **Leave it blank** to create an `ask_human_only` wire: the Hook blocks writes and the downstream agent must ask the human before changing anything.
4. Click **`Save Flow Instruction`**, then **`▶ Arm`** to arm it. Traveling photons show the active conduit; after the single delivery the wire locks at **`✓ A2A 1/1`**.

![A2A Flow Link Editor showing upstream → downstream, the instruction textarea, and the Hook fallback explanation](docs/images/en/12-a2a-flow-editor.png)

**The value.** Automated handoff speed with hardware-like determinism. Humans make decisions instead of copy-pasting, babysitting, or chasing runaway loops.

---

<a id="roadmap"></a>
## Problem 04 · Call-Stack Drift & Roadmap Amnesia

**The pain.** Real engineering is a call stack. You dive into implementation details, and twenty minutes later you cannot say which task is ahead, what ran for how long, or where you came from.

**The mechanism — a bottom-up expandable Gantt execution history / Roadmap Drawer.**

- **Opens from the bottom upward**, defaulting to **1/3 viewport height** when you enter a workspace. Drag the top splitter up to **fullscreen**, or collapse it completely and reopen anytime from the bottom-left **`Execution History · Roadmap`** button.
- **Color-tagged swimlanes per Task Card**, with one track per Chat. Every agent run is a **duration-scaled execution rectangle**; multiple runs from the same Chat sit on one timeline.
- **2D wheel scroll and zoom**, plus a consistent interaction model: **hover** for a preview, **single-click** to inspect the exact operation details and summary, **double-click** to jump straight into that Chat terminal.

**How to use it**

1. Enter a workspace: the drawer opens automatically at **1/3 height**.
2. Use the **mouse wheel** to scroll and zoom the timeline; click **`Fit All`** to fit the whole time range.
3. **Hover** any duration block for a quick preview.
4. **Single-click** a block to open the right-side **Operation Detail Inspector** (operation/prompt + result summary).
5. **Double-click** the block to jump straight into that Chat terminal.
6. Drag the top splitter up for **fullscreen**, or click **`▾ Hide`** to collapse. Reopen from the bottom-left **`Execution History · Roadmap`** button at any time.

![Bottom-up Roadmap Drawer with Gantt swimlanes and the operation detail inspector](docs/images/en/08-roadmap-gantt-drawer.png)

**The value.** It solves the call-stack problem of engineering: dive into implementation details, then return to the global timeline and full roadmap at any instant without losing track of where you came from.

---

<a id="inbox"></a>
## Problem 05 · Polling Breaks Flow & Fleeting Ideas Disappear

**The pain.** Twenty agents run asynchronously, so you keep switching windows to ask "are you done? are you waiting on me?" Meanwhile, reviewing outputs sparks edge-case ideas that vanish seconds later.

**The mechanism — one calm inbox, plus a 3-second idea trap.**

- **Cross-CLI unified completion notification center.** A zero-dependency hook layer (`server/cli/notify-hook.js`) captures the `Stop` hook from Claude Code and `agent-turn-complete` from Codex, plus Antigravity's idle fallback, and feeds one left-rail **NOTIFICATIONS** inbox.
- **3-part instant review + keyboard jump.** Click any item for **First Prompt / Last Input / AI Result** (toggle with `1` / `2` / `3`, copy in one click). Press `Enter` / `Ctrl(⌘)+O` or global `Alt+1..9` / `Alt+N` to jump directly into that terminal.
- **Grouped manual TODO capture.** A checklist sits right beneath Notifications: custom groups, per-group and overall progress bars, inline editing, and cross-group drag-and-drop. It is persisted locally and **intentionally excluded from AI context injection**.

### Review completions and capture a TODO in one place

1. Unread finishes from **`CC` / `AGY` / `CDX`** appear in the left **NOTIFICATIONS** rail with badges and preview snippets.
2. Click any notification for the **three-part review modal**; use **`1` / `2` / `3`** to expand sections and **`Enter`** to jump into the terminal.
3. Click **`+`** on a TODO group to open an inline input, type the idea, press **Enter** — it is saved instantly.
4. Check items off, drag them across groups, and watch the per-group and overall progress bars update.
5. Turn on the bottom background tray: a running terminal stays alive even when its floating dock is closed.

![Left rail with three unread completion notifications, a grouped TODO checklist with an active inline input, and the bottom background-terminal tray](docs/images/en/15-notifications-todo-rail.png)

![Three-part completion notification preview modal](docs/images/en/03-notification-modal.png)

**The value.** The workflow flips from "human polling 20 terminals" to "agents reporting to one calm command desk" — preserving unbroken deep flow and catching ideas before they disappear.

---

<a id="ai-workdocs"></a>
## Power Features · AI Generate, AI Complete & Workdocs

- **`✦ AI Generate` — scaffold a whole task group from one sentence.** Click the top-bar button, describe the work in plain language, and DevAtlas creates a ready-to-run task group + task card. No conversation is started automatically; you add chats when ready.
- **`✦ AI Complete` — fill a task card from project state.** Inside the Inspector, synthesize *why / steps / blocker / next* from the project's global context and the card's current content. Everything remains editable afterwards.
- **Instant `中 / EN` language toggle.** A single click on the top-bar switch flips the entire interface between English and 简体中文; you can also choose **`Settings → Interface Language`**, or force a language with `?lang=en` / `DEVATLAS_LANG=en` for demos and screenshots.
- **Auto-naming & stop summarization.** The first prompt creates a temporary title; after turn 1 it is refined into a concise title. Stopping an active session asynchronously reads its transcript and summarizes progress back into the task card.
- **Concurrency-safe Workdoc CLI.** Terminals receive `DEVATLAS_SERVER` and `DEVATLAS_NODE_ID` automatically so agents can append through server-side file locking:
  ```bash
  node bin/workdoc.js append "What changed and how it was verified"
  node bin/workdoc.js rule "Mandatory rule for all downstream agents"
  node bin/workdoc.js todo "Follow-up task"
  node bin/workdoc.js global append "Cross-group architectural decision"
  ```
- **Transparent prompts.** Inspect full system prompts and rendered samples in [`docs/PROMPTS-REVIEW.md`](docs/PROMPTS-REVIEW.md).

### Generate a task group from one sentence

1. Click **`✦ AI Generate`** in the top bar.
2. Describe the work in one sentence, e.g. *“Add idempotency checks, timeout retries, and webhook signature-verification regression tests to the payment callback module”*.
3. Click **Generate**. DevAtlas calls a headless one-shot CLI (no idle terminal consumed) and creates the task group + task card.
4. Review the generated card in the Inspector, then add conversations manually with **`+ Chat`**.

![The AI Generate modal with a one-sentence engineering prompt and example chips](docs/images/en/14-ai-generate-modal.png)

---

<a id="shortcuts"></a>
## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Alt + 1..9` / `Alt + N` | Jump directly to the terminal of notification #1–9 or the latest notification |
| `1` / `2` / `3` (in notification modal) | Expand or collapse First Prompt / Last Input / AI Result |
| `Enter` / `Ctrl(⌘) + O` (in notification modal) | Jump straight to that notification's terminal |
| `Ctrl/Cmd + \`` | Toggle the floating terminal dock |
| `Ctrl/Cmd + C` / `V` | Duplicate / paste the selected task group (yields automatically inside inputs & terminals) |
| `Delete` / `Backspace` | Delete the selected task group or context edge |
| `Esc` | Close the active floating dock, modal, or fullscreen Roadmap |

---

## Before DevAtlas vs. With DevAtlas

| Dimension | Before DevAtlas | With DevAtlas |
| --- | --- | --- |
| **Memory load** | Remember 20 terminal states in your head; lose track by terminal #20 | Spatially anchored cards, blockers, next steps, and a live Minimap |
| **Context hygiene** | Copy-paste the same background into every new chat; long chats rot | Direct-upstream-only structured injection; every chat starts clean |
| **Multi-agent handoff** | Manual babysitting or risky full-auto chains that loop and edit unchecked | One-fire 90° A2A wires, FIFO fan-in, 8-hop breaker, read-only human fallback |
| **Global vs. detail navigation** | Lose the plan while deep in implementation; history lives in scrollback | Bottom-up Gantt Roadmap; hover, single-click inspect, double-click step in |
| **Interruption cost** | `Alt+Tab` polling across 20 windows; ideas lost in the switch | One unified inbox, `Alt+1..9` jump, 3-second TODO capture |

---

## Real-World Case Study: 3-Track High-Concurrency Open-Source Patching

See the whole system working on a real repository in the illustrated walkthrough:

👉 **[`docs/USECASE.md` · Single-Human, 3-Track High-Concurrency Patching on `markedjs/marked`](docs/USECASE.md)** · **[📺 Watch Part 2 inline above](#video-demo-p2)**

It covers the 5-node `1 → 3 → 1` concurrent DAG, zero-conflict function slicing, upstream context injection (`⌘` preview), parallel execution across Claude Code + Antigravity + Codex, notification-driven review, TODO capture, and full regression verification.

---

<a id="quick-start"></a>
## Quick Start

### Desktop App & Single-Service `.devatlas/` Workspaces

DevAtlas ships as a native **macOS (`arm64` / `x64` `.dmg` & `.zip`)** and **Windows (`x64` NSIS `.exe` & `.zip`)** Electron desktop application via GitHub Releases (tagged `v*`).

- **Single-service workspace management:** One local backend serves all your projects. Click the top-bar workspace switcher (or press `Ctrl/Cmd + Shift + O`) to **open**, **create**, **pin**, **switch**, or **migrate** (`template` or `full`) workspaces. Every workspace keeps all its data self-contained in `<project>/.devatlas/` (`state.json`, `board.json`, `workdocs/`, `context/`, `logs/`).
- **macOS unsigned release note:** If Gatekeeper blocks an unsigned build after moving `DevAtlas.app` to `/Applications`, run `xattr -cr /Applications/DevAtlas.app` once.
- **Run or package the Desktop App locally:**
  ```bash
  npm install
  npm run electron:dev      # Launch Electron against live Vite + Express dev server
  npm run electron:start    # Build frontend and launch Electron in production mode
  npm run dist:mac          # Package macOS .dmg / .zip into release/
  npm run dist:win          # Package Windows NSIS .exe / .zip into release/
  npm run dist:dir          # Unpacked directory build for local verification
  ```

### Option 1: Local Dev / Production Server

```bash
npm install
npm run dev
# Open http://127.0.0.1:5178
```

Production mode (builds the frontend and serves static assets from the same Node server):

```bash
npm run build
npm start
```

> Defaults to port `5178` (automatically increments to `5179–5199` when busy, or override with `PORT=5190`). Binds to `127.0.0.1` only.

### Option 2: Register the Global `devatlas` CLI for Any Project

Install once, then launch an isolated flow board inside any codebase:

```bash
# One-time global install (Windows)
install.cmd
# Or macOS / Linux
./install.sh

# Inside any project directory
devatlas init                         # Create <project>/.devatlas/ and board.json
devatlas                              # Initialize (if needed) and launch the board
devatlas start                        # Launch without re-initializing
devatlas start /path/to/your-project  # Target a specific repository
```

- Application code always runs from the DevAtlas install directory; target repos only get a clean `<project>/.devatlas/` folder (`state.json`, `logs/`, `context/`, `workdocs/`, automatically gitignored).
- When migrating across OSes (e.g., Windows → macOS), **reinstall `node_modules`** (`npm install && ./install.sh`) because `node-pty` is a native module; `<project>/.devatlas/` data migrates cleanly as-is.

---

<a id="cli-matrix"></a>
## Multi-CLI Support Matrix

Every conversation independently selects **Claude Code (`CC`)**, **Antigravity CLI (`AGY`)**, **Codex CLI (`CDX`)**, or local **Bash (`SH`)** while sharing the same canvas, workdocs, and notification inbox:

| Capability | Claude Code (`CC`) | Antigravity (`AGY`) | Codex (`CDX`) |
| --- | --- | --- | --- |
| Binary discovery & override | Auto-detect `claude`; `CLAUDE_CODE_PATH` | Auto-detect `agy`; `AGY_CLI_PATH` | Native `codex.exe` preferred; `CODEX_CLI_PATH` |
| Context injection | `--append-system-prompt` | `--add-dir data/context/<convId>` + `AGENTS.md` | `-c developer_instructions=…` |
| Session bind & resume | `--session-id` / `--resume` | `title-bridge.js` OSC bind / `--conversation` | `[DevAtlas-Conv:<id>]` / `codex resume` |
| Completion notification hook | Per-session `--settings` `Stop` hook (non-invasive) | `~/.gemini/config/hooks.json` entry + idle fallback | `-c notify=[…]` `agent-turn-complete` |
| A2A flow guard hook | Per-session `--settings` `PreToolUse` → `server/cli/flow-guard-hook.js` (global `~/.claude/settings.json` untouched) | — | — |
| Native scrollback | `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1` | `altScreenMode: "never"` | `--no-alt-screen` |
| Headless one-shot calls | `claude -p` | `agy -p --output-format json` | `codex exec --ephemeral --json -s read-only` |

> **Local Bash (`SH`)** runs a pure interactive shell without AI context injection or summarization — ideal for builds, tests, Git operations, or installing CLIs.
>
> The `PreToolUse` read-only guard is currently a Claude Code session-level hook; for `AGY` / `CDX`, A2A safety is enforced by the server-side serial queue, single-fire lock, and cycle detection.

---

<a id="architecture"></a>
## Architecture, Privacy & Diagnostics

- **Stack:** React 18 · `@xyflow/react` (React Flow 12) · `@xterm/xterm` · `node-pty` (ConPTY on Windows) · Express 4 · `ws` · Vite 5.
- **100% local & private:** all board state, terminal logs, injected context snapshots, and workdocs stay on your machine (`127.0.0.1` only, no cloud accounts). Completion notifications live purely in memory.
- **Environment self-check** (probes all four CLIs without binding a port):
  ```bash
  node server/index.js --check
  ```

---

<a id="license"></a>
## License

Released under the [MIT License](LICENSE). © 2026 developer-hq
