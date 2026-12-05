# 提示词与参数审查（DevAtlas → Claude Code）

这份文档只做一件事：把 **启动 Claude Code 时注入的系统提示词**、**AI 生成任务时的提示词模板**、以及 **实际传给 CC 的所有参数/信息** 原样摊开，方便你逐项审查。

对应代码：

- `server/context.js:25` — 启动终端时的上下文拼装
- `server/ai.js:25` — AI 生成任务组 / 任务卡的提示词
- `server/pty.js:132` — 真正 spawn Claude Code 的参数
- `server/claude.js:124` — 自动写 trust 配置

渲染出来的真实样例：

- [`docs/context-example.md`](context-example.md) — 当前 5 个任务组、产品规划/V1.2 会话的完整上下文（1063 字符）
- [`docs/ai-group-prompt.txt`](ai-group-prompt.txt) — 新建任务组的完整 prompt（1042 字符）
- [`docs/ai-task-prompt.txt`](ai-task-prompt.txt) — 补全任务卡的完整 prompt（1152 字符）

---

## 0. 先看结论

1. **启动终端时**：通过 `--append-system-prompt` 追加一段约 1KB 的中文上下文。它**追加**在 Claude Code 自带的系统提示词后面，不是替换。
2. 这段上下文包含：项目名/根目录、所有任务组的标题+进度+下一步、当前任务组信息、当前任务卡、**直接上游任务组的任务卡摘要 + 工作文档摘录（来自画布连线）**、两份工作文档全文、4 条协作约定。
3. **不包含**：对话历史、终端输出、非直接上游的完整任务卡、README/AGENTS 内容、代码文件、git 状态。连线只展开**一层**，不递归。
4. **AI 生成任务时**：另起一个一次性的 `claude -p` 进程，`--tools ""` 关闭所有工具，所以它**不能读代码/README**，只能看 prompt 里的项目摘要、当前任务卡、你输入的一句话。
5. 上下文是**每次启动时生成一次**，会话进行中不会自动刷新；想让它看到画板的新变化，需要重启（`重启` 会带新上下文）。
6. 上下文上限 16000 字符，超出会从尾部截断；协作约定在最后，上游文档很多时可能先被截掉。每份上游文档摘录上限 1200 字，全部上游合计 4000 字。

---

## 1. 启动 Claude Code 时到底传了什么

### 1.1 命令形态

新会话：

```text
<claude.exe 或 node cli.js>
  --session-id <会话 UUID>
  --name <对话标题，去换行/引号，最多 60 字符>
  [--model <设置里的 model>]
  --append-system-prompt <第 1.2 节的上下文全文>
  --permission-mode <default | acceptEdits | auto | plan | dontAsk | bypassPermissions>
```

恢复会话（`startedBefore=true` 且 `~/.claude/projects/*/<sessionId>.jsonl` 存在）：

```text
<claude.exe>
  --resume <会话 UUID>
  --name <对话标题>
  [--model <model>]
  --append-system-prompt <重新生成的上下文全文>
  --permission-mode <...>
```

如果开启「跳过权限」：

```text
  --dangerously-skip-permissions
```

参数顺序就是：session → name → model → append-system-prompt → permission。`--model` 为空时**不传**，由 Claude Code 自己的设置决定（你现在是 `deepseek-flash`）。

### 1.2 注入的系统提示词全文（模板）

来源 `server/context.js:25-65`，实际渲染结果见 [`docs/context-example.md`](context-example.md)。

```text
你是由 DevAtlas 开发图谱调度的 Claude Code 会话。画板把项目拆成多个任务组，当前会话只负责其中一个任务组。

## 全局上下文
- 项目名称：<project.name>
- 项目根目录：<project.root>
- 画板任务组（<N>）：
- 「<组名>」(<SUBTITLE>) · 进度 <percent>% · 对话 <活跃数>/<总数> 活跃 · 下一步：<next，截断 90 字>
- 「<组名>」...

## 当前任务组
- 标题：<node.title>
- 副标题：<node.subtitle>            ← 为空则整行省略
- 工作目录：<node.cwd 解析后的绝对路径，缺省为项目根目录>
- 当前对话：<conv.title>
- 会话 ID：<conv.sessionId>          ← 为空则整行省略

## 任务卡
- 为什么做：<why>                    ← 空字符串则整行省略
- 讨论过什么：<discussed>            ← 空则省略
- 怎么做：<steps>                    ← 空则省略
- 进度记录：<progress>               ← 空则省略
- 当前阻塞：<blocker>                ← 空则省略
- 下一步：<next>                     ← 空则省略
- 进度：<percent>%

## 协作约定
- 所有读写限制在项目根目录内；不要修改 .devatlas 数据目录。
- 动手前先读 README.md、AGENTS.md 和与任务相关的现有代码，沿用项目已有风格。
- 只改当前任务组范围内的文件，不要顺手重构无关模块；需要跨组改动时先在回复里说明。
- 完成后说明：改了什么、怎么验证、还剩什么风险或阻塞。
```

具体规则：

- 「全局上下文」里每个任务组只有：标题、英文副标题、进度、活跃对话数、下一步。**没有**该组的 why/blocker/steps。
- 「相关任务组上下文」来自画布连线：只列**直接上游**（`上游 → 当前组`），包含上游的进度、为什么做、下一步、阻塞，以及上游工作文档中「已完成修改 / 必须记住的规则 / TODO / 已知问题」的摘录。
- 「当前任务组」比全局多：解析后的工作目录、当前对话标题、会话 ID。
- 「任务卡」是当前组的完整卡片，空字段整行不出现，`percent` 始终出现。
- 上下文总长超过 **16000 字符**时，从尾部截断并追加 `…（上下文已截断）`；因为协作约定在最后，组特别多时可能先丢掉约定。上游文档单份截到 1200 字，合计 4000 字。
- 上下文同时写入 `data/context/<convId>.md`，界面上的 `⌘` 按钮预览的就是这份。

### 1.3 启动终端的其他参数

| 项目 | 实际值 | 说明 |
| --- | --- | --- |
| CLI | 设置里 `claudeCli`，否则自动探测 | 当前是 `%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`（2.1.332） |
| cwd | `node.cwd` 相对项目根目录解析；为空用项目根 | 启动前检查目录存在，否则报错 |
| 终端尺寸 | 前端传 `cols=112, rows=32` 左右；服务端 clamp 到 20–400 列、6–200 行 | xterm 再按浮窗大小 resize |
| 环境变量 | 继承父进程；删除 `NO_COLOR`、`CLAUDE_CODE_ENTRYPOINT`；设置 `TERM=xterm-256color`、`COLORTERM=truecolor`、`FORCE_COLOR=1` | `ANTHROPIC_*` 由 Claude Code 自己读 `~/.claude/settings.json` |
| 自动信任 | 默认开。启动前把 `<cwd>` 的 `hasTrustDialogAccepted=true` 写进 `~/.claude.json`，首次改动备份为 `.devatlas-backup` | 避免首次目录信任弹窗；可在设置里关 |
| 权限模式 | 默认 `default`；可选 `acceptEdits/auto/plan/dontAsk/bypassPermissions` | 由设置弹窗控制 |
| 会话恢复 | 仅当 `startedBefore` 且能在 `~/.claude/projects/*/` 找到 `<sessionId>.jsonl` 时用 `--resume`；否则用 `--session-id` | 旧 npm 版本创建的 session 可能无法被原生 CLI resume，需要 `⟳` 新会话 |

### 1.4 明确“没有传”的东西

- 对话历史 / 消息记录（属于 Claude Code 自己的 session，不在 prompt 里）
- 终端输出 / 日志
- 其他任务组的完整任务卡（非直接上游只有进度和下一步）
- 上游的完整工作文档（只摘要「已完成/规则/TODO/已知问题」，且只展开一层）
- 依赖顺序之外的执行约束（连线不会被自动转成阻塞）
- README、AGENTS.md、代码文件内容、文件树、git diff
- 画板设置、模型参数、权限设置
- 用户在其他对话里的输入

需要 CC 读 README/代码时，靠它自己在项目目录里读（协作约定第 2 条就是在要求它读）。

---

## 2. AI 生成任务组 / 任务卡的提示词

### 2.1 调用方式

```text
claude.exe -p <下面第 2.2/2.3 节的完整 prompt>
  --output-format json
  --tools ""                 ← 关闭所有工具，不能读文件/跑命令
  --no-session-persistence   ← 不落 session
  [--model <settings.model>]
```

- 超时 120 秒，超时杀进程树。
- stdout 上限 2MB。
- 这是**一次性**调用，不创建终端、不占会话。
- 生成的 JSON 会被解析、裁剪、校验后再落库。

### 2.2 新建任务组的 Prompt 模板

```text
你是 DevAtlas 开发图谱的规划助手。根据项目上下文和用户描述，新建一个可独立推进的任务组。

项目：<project.name>
根目录：<project.root>
现有任务组：
- <组名> (<SUBTITLE>)：进度 <percent>%，下一步「<next，截断 80 字>」
- ...

## 当前任务组
（新建一个任务组）

## 用户描述
<用户在弹窗里输入的内容，最多 4000 字>

## 输出要求
只输出一个 JSON 对象，不要 markdown 代码块，不要解释。
字段结构：
{
  "title": "任务组中文名，不超过 10 个字",
  "subtitle": "2-4 个英文单词，全大写",
  "color": "从 #e8b45f #6fcf97 #e07a8b #6aa9f0 #b79bf0 #8b9bb4 里选一个",
  "why": "为什么要做，1-3 句",
  "discussed": "已经讨论/确认的结论，可为空",
  "steps": "怎么做，用 1. 2. 3. 分行的可执行步骤",
  "progress": "当前进度记录，可为空",
  "blocker": "当前阻塞，没有就空字符串",
  "next": "下一步具体动作，一句话",
  "percent": 0,
  "conversations": ["建议开 1-3 个对话标题"]
}

规则：
1. 全部用中文（subtitle 除外）；具体、可执行，不要空话。
2. steps 必须是多行编号步骤；next 必须是一句话能立刻做的动作。
3. percent 是 0-100 的整数；新建任务组的 conversations 给 1-3 个短标题。
4. 不要输出除 JSON 之外的任何字符。
```

### 2.3 补全任务卡的 Prompt 模板

```text
你是 DevAtlas 开发图谱的规划助手。根据项目上下文和用户描述，补全当前任务组的任务卡。

项目：<project.name>
根目录：<project.root>
现有任务组：
- <组名> (<SUBTITLE>)：进度 <percent>%，下一步「<next，截断 80 字>」
- ...

## 当前任务组
- 标题：<node.title>
- 副标题：<node.subtitle>
- 已有任务卡：<node.taskCard 的 JSON 字符串>

## 用户描述
<用户输入，最多 4000 字>

## 输出要求
只输出一个 JSON 对象，不要 markdown 代码块，不要解释。
字段结构：
{
  "why": "为什么要做，1-3 句",
  "discussed": "已经讨论/确认的结论，可为空",
  "steps": "怎么做，用 1. 2. 3. 分行的可执行步骤",
  "progress": "当前进度记录，可为空",
  "blocker": "当前阻塞，没有就空字符串",
  "next": "下一步具体动作，一句话",
  "percent": 0
}

规则：
1. 全部用中文（subtitle 除外）；具体、可执行，不要空话。
2. steps 必须是多行编号步骤；next 必须是一句话能立刻做的动作。
3. percent 是 0-100 的整数；新建任务组的 conversations 给 1-3 个短标题。
4. 不要输出除 JSON 之外的任何字符。
```

> 注意：任务卡模式下第 3 条规则还在说 `conversations`，但任务卡 schema 里没有这个字段。这是模板文案的小瑕疵，不影响解析，但审查时可以决定要不要改。

### 2.4 AI 能看到 / 不能看到的信息

能看到：

- 项目名、项目根目录
- 所有任务组的标题、副标题、进度、下一步（每个 next 截断 80 字）
- 当前组的标题、副标题、**完整已有任务卡**
- 你输入的那句描述

不能看到：

- README/AGENTS/代码（`--tools ""` 禁止读文件）
- 对话历史、终端输出
- 其他组的完整任务卡、blocker、steps
- 任务组连线/依赖
- git 状态、文件树

### 2.5 输出如何被处理

- 优先解析 `--output-format json` 的外层 `{ result: "..." }`；再剥离 ```json 围栏；再取第一个 `{` 到最后一个 `}`。
- 六个文本字段各自截断到 2000 字符。
- `percent` 转数字并 clamp 到 0–100，非数字按 0。
- 任务组标题最多 40 字符；副标题最多 32 字符，空则 `NEW GROUP`；颜色必须在 6 个预设色里，否则用默认色；对话标题最多 3 条、每条 60 字符。
- 任务组落在锚点 `(x+40, y+330)`，任务卡直接 PATCH 到当前组；生成结果仍可手动编辑。

---

## 3. 参数/信息清单（一页表）

| 信息 | 来源 | 传给谁 | 可配置 |
| --- | --- | --- | --- |
| 项目名 / 根目录 | `state.project` | 终端上下文、AI | 启动器 / 环境变量 |
| 所有任务组标题/进度/下一步 | `state.nodes[].taskCard` | 终端上下文、AI | 画板编辑 |
| 当前组标题/副标题/cwd | 节点 | 终端上下文 | Inspector |
| 当前对话标题/sessionId | 对话 | 终端上下文 | 自动 |
| 完整任务卡 | `node.taskCard` | 终端上下文、AI 任务卡模式 | Inspector / AI |
| 协作约定（4 条） | 代码常量 | 终端上下文 | 改代码 |
| 用户描述 | AI 弹窗 | AI | 每次输入 |
| 模型 | `settings.model` | 终端、AI | 设置弹窗 |
| 权限模式 | `settings.permissionMode` | 终端 | 设置弹窗 |
| 跳过权限 | `settings.skipPermissions` | 终端 | 设置弹窗 |
| CLI 路径 | `settings.claudeCli` / 自动探测 | 终端、AI | 设置弹窗 / env |
| 自动信任 | `settings.autoTrust` | 写 `~/.claude.json` | 设置弹窗 |
| 终端尺寸 | 前端 attach | PTY | 浮窗大小 |

---

## 4. 我发现的风险 / 需要你拍板的点

1. **对话历史不进上下文**：任务卡是“摘要”，但真正的讨论过程只在 Claude 自己的 session 里；`⟳` 新会话后 AI 就不知道之前聊过什么。要不要在上下文里加“最近 N 条对话摘要”？
2. **协作约定要求读 README/AGENTS，但没有把内容注入**：CC 有能力自己读，但首次回复前不一定读。要不要自动把 README 前 100 行 / AGENTS.md 摘进上下文？
3. **9000 字符截断会先丢协作约定**：组多的时候风险更大。建议把「协作约定」移到全局上下文之前，或给约定预留固定预算。
4. **AI 生成是“闭卷”的**：`--tools ""` 让它看不到代码，生成的步骤可能偏泛。要不要允许只读工具（会变慢、费 token），或把 README 摘要拼进 AI prompt？
5. **AI 生成直接落库**：目前没有“预览/确认”步骤，不满意只能手改或删除。要不要加确认弹窗？
6. **全局上下文包含所有组**：项目大时 prompt 变长，也可能让当前会话分心。要不要只传“当前组 + 相邻/依赖组”？
7. **权限默认 `default`**：每条命令都会在 TUI 里问，安全但打断节奏。要不要默认 `acceptEdits`（仅自动接受文件编辑）？
8. **模板小瑕疵**：任务卡模式仍提示 `conversations`；建议删掉这一句。
9. **模型提示**：`deepseek-flash` 不在 Claude Code 的已知模型表里，会显示 warning；是否要在 README/设置里说明忽略即可。

---

## 5. 请你逐项确认

- [ ] 角色句「你是由 DevAtlas 开发图谱调度的 Claude Code 会话…」是否合适
- [ ] 全局上下文是否只保留「标题 + 进度 + 下一步」，还是要加 blocker / 依赖
- [ ] 当前任务卡 6 个字段是否够用，是否要加“验收标准 / 相关文件”
- [ ] 协作约定 4 条是否要增加：禁止 `git push`、禁止安装依赖、禁止删除文件、禁止联网
- [ ] 是否要把 README / AGENTS 摘要自动注入
- [ ] AI 生成是否允许读代码（改 `--tools ""`）
- [ ] AI 生成后是否要人工确认再落库
- [ ] 权限模式默认值用 `default` 还是 `acceptEdits`
- [ ] 9000 字符上限和截断策略是否接受

你可以在任意一条后面直接写“改成……”，我按你的审查结果改代码和模板。
