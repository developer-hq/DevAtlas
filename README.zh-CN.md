<div align="center">

# DevAtlas · 开发图谱

**一个人，指挥 10–20+ 个并行原生 AI Coding Agent 的心流控制台。**

<p>
  <a href="README.md">English</a> ·
  <b>简体中文</b>
  &nbsp;·&nbsp;
  <a href="#video-demos-zh">📺 视频演示（P1 & P2）</a>
  &nbsp;·&nbsp;
  <a href="#license-zh">MIT License</a>
</p>

<p>
  一个 <b>100% 本地、直驱原生 CLI</b> 的流程控制面：支持 <b>Claude Code</b>、<b>Antigravity CLI（<code>agy</code>）</b>、<b>Codex CLI（<code>codex</code>）</b> 与本机 <b>Bash</b>。用无限画布任务卡、结构化上下文连线、Chat 级 A2A 流控与统一完成通知，让<b>一个工程师始终保持不被打断的工程心流</b>。
</p>

</div>

![DevAtlas 无限画布心流控制台总览](docs/images/01-overview-canvas.png)

---

<a id="video-demos-zh"></a>
## 📺 视频演示

两支配音演示短片均可直接在下方播放——**P1** 完整拆解五大核心工程难题的解法，**P2** 实机展示单人四路原生 CLI 并行修补真实开源项目 `markedjs/marked`。

<a id="video-demo-p1-zh"></a>
### P1 · 核心价值总览（3:24）

无限画布原生 CLI 引擎、虚线两级结构化上下文总线、主画布彩色 90° 电路 A2A 流控 + Hook 强制只读护栏、自下而上的甘特图执行历史 / Roadmap 抽屉，以及跨 CLI 统一完成通知 + TODO 备忘。

https://github.com/user-attachments/assets/3ad708ba-2ac6-4125-bbf8-ef85ed33bdfe

<a id="video-demo-p2-zh"></a>
### P2 · 真实项目实战：`markedjs/marked` 四路并发修补（1:59）

单人三线并行修补（`1 → 3 → 1` 并发拓扑）：四屏真实原生 Claude Code 并发执行、通知 + 底部甘特图 Roadmap 全局复盘，以及全绿发版验收（**40 分钟 → 12 分钟**）。

https://github.com/user-attachments/assets/f7fcf462-c5b4-486f-aec0-8f3e0dfb8420

---

## 核心判断

当 AI Coding Agent 可以廉价并行时，**模型速度就不再是瓶颈**。真正的瓶颈变成了**人类的认知带宽**：记住 20 个终端在干嘛、让上下文保持干净、把接力做得安全、以及在细节与全局之间随时切换。

DevAtlas 是一个 **100% 本地、直驱原生 CLI 的流程控制面**。它不做套壳聊天框——每个对话底层拉起的都是你本机真实的 `claude.exe` / `agy.exe` / `codex.exe` / `bash`（ConPTY/PTY），然后在这些真实终端之外补齐缺失的那一层：**空间记忆、结构化上下文、确定性接力、执行历史，和一个安静的统一收件箱**。

**适合谁：** 已经在并行跑 5–20 个 CLI Agent 的工程师；想以一个人的认知带宽指挥整支 Agent 流水线的独立开发者、全栈/后端工程师、开源维护者与 Tech Lead——而不是在几十个黑框里反复 `Alt+Tab` 救火。

---

## 我们正面解决的 5 个工程问题

| # | 真实痛点 | DevAtlas 的机制 | 带来的价值 |
| --- | --- | --- | --- |
| **01** | **高并发失忆**：开到第 20 个终端，前 19 个在干嘛已经全忘了 | **无限画布图谱 + 空间锚定任务卡 + 原生浮窗终端** | 把工作记忆外化到一张可看的地图上，同时保留 100% 原生 CLI 手感 |
| **02** | **上下文腐化与复制地狱**：长对话越聊越脏，每个新窗口都要重贴一遍背景 | **两级结构化上下文总线**——卡片级虚线超链接 + Chat 级专注交接，仅注入直接上游 | 每个 `new chat` 都干净开局，只拿到它真正需要的简报 |
| **03** | **并行易、接力难、全自动失控**：A 跑完无法安全触发 B；粗暴串联又怕死循环 | **主画布 Chat → Chat A2A 流控**——M7120 控制电路布线 + 严格 Hook 护栏 | 自动接力的速度，加上硬件电路般的确定性安全 |
| **04** | **调用栈漂移与路线图失忆**：深入实现细节，就忘了全局计划走到哪 | **自下而上可展开的甘特执行历史 / Roadmap 抽屉** | 随时深入细节，也随时回到全局时间线，不丢失来路 |
| **05** | **切窗轮询毁心流 + 灵感转瞬即逝**：反复问"跑完了吗"；好点子几秒就忘 | **跨 CLI 统一完成通知 + 内置手动 TODO 捕获** | Agent 向一个安静的命令台汇报；想法 3 秒内被接住 |

---

## 功能速查手册（不会用直接点这里查）

第一次上手？按你此刻想做的事点进去，每个回答都配了具体步骤与对应截图。

| 我想…… | 直接跳转 |
| --- | --- |
| **📺 观看视频演示（P1 功能总览 & P2 marked 实战）** | [打开视频演示](#video-demos-zh) |
| **创建任务组、选择 CLI、维护任务卡** | [创建任务组与选择 CLI](#task-groups-zh) |
| **单击预览首轮需求、双击打开终端、召回后台终端** | [预览 / 打开 / 召回终端](#terminals-zh) |
| **把上下文传给下游，不再复制粘贴** | [虚线上下文总线与注入预览](#context-bus-zh) |
| **查看 / 编辑单组工作文档或全局工作文档** | [共享工作文档](#workdocs-zh) |
| **打开「多对话画布」，多终端并排推进复杂任务** | [多对话画布](#multi-conv-zh) |
| **拉 Chat → Chat A2A 流控线并激活** | [A2A 电路流控](#a2a-flow-zh) |
| **查看甘特 Roadmap、检查某次运行、调整抽屉高度** | [执行历史 / Roadmap](#roadmap-zh) |
| **审阅完成通知、随手捕获 TODO** | [统一收件箱与 TODO](#inbox-zh) |
| **用 `✦ AI 生成` 建任务组，或 `✦ AI 补全` 补任务卡** | [AI 生成与 AI 补全](#ai-workdocs-zh) |
| **查全部快捷键** | [快捷键](#shortcuts-zh) |
| **安装并启动 DevAtlas** | [快速开始](#quick-start-zh) |

---

<a id="task-groups-zh"></a>
## 问题 01 · 高并发失忆：开到第 20 个终端，忘了前 19 个在干嘛

**痛点。** 你打开第 20 个终端，突然发现前 19 个分别在做什么、谁跑完了、谁卡住了，已经全忘了。算力是够的，人脑的工作记忆不够。

**机制。**

- **无限画布图谱。** 每条并行工作流都是一张空间锚定的**任务卡**：进度、阻塞、下一步、CLI 徽标（`CC` / `AGY` / `CDX` / `SH`）与最近活动一眼看清。卡片坐标与视口自动持久化；右下角 **Minimap** 用绿色标出执行中、黄色标出待人类处理的 Agent。
- **100% 原生 ConPTY/PTY 终端。** 不做聊天套壳——每个对话直接拉起本机真实 CLI，完整保留原生 TUI 快捷键、工具调用、`--resume` 会话恢复与完成 Hook。
- **单击预览，双击直达。** **单击**对话行，浮出雾化气泡查看该会话的「第一条人类提示词」；**双击**弹出可拖拽、可缩放、可最大化的置顶终端浮窗（默认 `880×540`）。
- **关窗不杀进程。** 关闭浮窗绝不会杀掉 PTY；Agent 继续在后台运行，并常驻底部托盘，随时一键召回。

### 创建任务组与选择 CLI

1. 在画布空白处**右键 → `新增任务组`**（或点顶栏 **`+ 任务组`**）。
2. 点击卡片标题，打开**右侧 Task Group Inspector**；填写任务组名称、英文副标题、工作目录与组颜色。
3. 拖动**任务卡进度滑杆**（例如 `86%`），并填写六个字段：*为什么做 / 讨论过什么 / 怎么做 / 进度记录 / 阻塞 / 下一步*。
4. 需要时点 **`▤ 工作文档`** 打开本组共享文档，或点 **`✦ AI 补全`** 根据项目现状自动补全任务卡。
5. 在卡片底部选择下一个对话要用的 CLI——**`Claude Code` / `Antigravity` / `Codex` / `Bash`**——再点 **`+ 对话`** 启动。

![选中任务卡：Inspector 中展示完整字段、86% 进度滑杆、工作文档与 AI 补全按钮，卡片底部可见 CLI 选择器](docs/images/09-task-card-inspector.png)

<a id="terminals-zh"></a>
### 预览、打开、并召回原生终端

1. **单击任意对话行**——雾化气泡立即展示该会话的**第一条人类提示词**，无需打开终端。
2. **双击该对话行**——弹出可拖拽、可缩放、可最大化的浮窗终端。
3. 每一行都可以单独选择 CLI，因此可以在同一张画布上**并行运行 4 个以上原生 CLI**。
4. **点 `✕` 收起浮窗**——PTY 不会被杀掉；底部中央出现托盘：*“N 个终端在后台运行 · 点此展开”*。
5. 随时从托盘重新展开，或按 `Ctrl/Cmd + \`` 唤回。

![单击对话行即可预览首轮需求，同时保留 CLI 徽标与「+ 对话」按钮](docs/images/10-chat-interactions-bubble-menu.png)

![浮窗原生终端叠在画布上，右侧 Inspector 同步展示任务卡](docs/images/04-floating-terminal.png)

![四张任务卡同时运行四个原生 CLI 对话](docs/images/06-quad-native-cli.png)

![收起后的后台终端以底部托盘呈现，上方是多条汇合的上下文连线](docs/images/05-release-gate-tray.png)

**价值。** 工作记忆变成一张看得见的地图——同时终端仍然是真正的原生终端，而不是被削弱的复刻品。

---

<a id="context-bus-zh"></a>
## 问题 02 · 上下文腐化与复制地狱：长对话越聊越脏，开新窗反复贴背景

**痛点。** 长对话会被无关信息污染；开新对话又要把规格、约束、上游决策重新贴一遍。20 个并行 Agent 意味着 20 份复制粘贴。

**机制——两级结构化上下文总线。**

1. **卡片级虚线上下文连线（`A → B`）。**
   - 每个任务组维护结构化**任务卡**（为什么做 / 讨论过什么 / 怎么做 / 进度 / 阻塞 / 下一步）与并发安全共享的**工作文档**（`workdocs/…`，经 `bin/workdoc.js` 服务端文件锁串行写入）。
   - 拉出 `A → B` 后，**A 的任务卡 + 工作文档关键摘录**（已完成修改、必须遵守的规则、TODO、已知问题；单份上限 **1,200 字**、总量 **4,000 字**）会自动注入 B 内每一次 CLI 启动参数：Claude Code 用 `--append-system-prompt`，Antigravity 用隔离的 `AGENTS.md` + `--add-dir`，Codex 用 `-c developer_instructions=…`。
   - **只注入直接上游**，绝不递归展开。点击对话行旁的 `⌘`，可在启动前查看本次实际注入的完整提示词。
2. **Chat 级专注交接。** 复杂任务组可展开多对话画布，让不同 `CC` / `AGY` / `CDX` 对话各自聚焦一个子问题，并按需沿 Chat 级连线精准交接干净上下文。

### 拉一条虚线上下文连线，并核对实际注入内容

1. **从任务卡边缘的圆点（A）拖到另一张卡（B）**，出现一条标注 **`上下文`** 的虚线连线。
2. 之后在 B 内启动的每个对话，都会拿到 A 的任务卡与工作文档关键摘录。
3. 点击对话行旁的 **`⌘`**，在启动前查看**完整注入的系统提示词**——不用猜。
4. 仅直接上游生效，并有长度上限，避免提示词膨胀。

![上游虚线连线自动注入的结构化上下文透明预览](docs/images/02-context-preview.png)

<a id="workdocs-zh"></a>
### 查看与编辑共享工作文档

1. 在 Inspector 点 **`▤ 工作文档`**；项目级文档则点顶栏 **`▤ 全局文档`**。
2. 按标准 Markdown 结构编辑：**已完成修改 / 必须记住的规则 / TODO / 已知问题**。
3. 点 **保存**。写入会自动加锁，多个 Agent 并行追加也不会互相覆盖。
4. 终端内也可通过命令行安全追加：
   ```bash
   node bin/workdoc.js append "本次改了什么、怎么验证"
   node bin/workdoc.js rule "所有下游必须遵守的规则"
   node bin/workdoc.js todo "后续待办"
   node bin/workdoc.js global append "跨任务组的全局决策"
   ```

![工作文档编辑器：结构化 Markdown 与 bin/workdoc.js 用法提示清晰可见](docs/images/11-workdoc-editor.png)

<a id="multi-conv-zh"></a>
### 打开「多对话画布」处理复杂任务

1. **双击一个对话**，打开浮窗终端。
2. 点击浮窗标题栏的 **`◈ 多对话画布`**，从单终端切换为多对话画布。
3. 顶部 HUD 实时显示**流控统计**（`流控激活 / 队列 / A2A 完成 / 已同步`）；每张卡片都带 **`提取上下文`**、**`↳ 派生`** 与启停按钮。
4. **右键画布**可新建对话、派生子对话或引入已有对话；**在卡片端口之间拖拽**即可建立上下文或流控连线。
5. 用左下角控件适应 / 缩放整个画布。

![多对话画布：三张 Chat 卡并排，粗虚线上下文超链接与已激活的 90° A2A 电路流控管同时可见](docs/images/13-multi-conv-workspace.png)

**价值。** 零复制粘贴、零上下文污染。每个新对话只拿到它需要的上游简报——不多也不少。

---

<a id="a2a-flow-zh"></a>
## 问题 03 · 并行易、接力难与失控风险：A 跑完没法安全触发 B，全自动又怕死循环

**痛点。** 同时跑很多 Agent 并不难；难的是 A 完成后如何**安全触发** B。人工盯守会打断心流；简单粗暴的全自动串联则会让上下文爆炸、代码被乱改，甚至无限循环。

**机制——主画布 Chat → Chat A2A 流控（M7120 控制电路布线）。**

- **从任意 Chat 引脚直接拖到任意目标 Chat 行**（同卡或跨卡），即可拉出一条**带清晰方向箭头的彩色 90° 正交实线电路走线**。它与**虚线**的任务卡上下文连线在视觉上明确区分。
- **PCB 式状态机。** 空闲时是纯实色走线；`armed` / `queued` / `transmitting` 时点亮为中空导管，并有光子沿 90° 走线流动；单发完成后锁定为实心翠绿（`1/1`）。
- **并行安全的 `queued` 投递。** A 与 B 可同时运行、互不阻塞。A 先完成时，连线等待 B 空闲后再投递；B 先完成时，A 的完成信号立即送达。
- **严格 1 对 1 FIFO 汇入。** 当 `A → B` 与 `C → B` 同时存在，B 每轮只处理一条上游，绝不会把所有上下文一次性倒进同一个提示词。
- **硬性安全护栏。** 每条连线**最多触发 1 次**（`1/1`）后永久锁定。三层防环：建链/激活时 DFS 环拒收、运行时 **8 跳上限 + visited 集合熔断**、`PreToolUse` Hook 阻止 Agent 自行调用 `/api/flow`、`/api/conv-links`、`/api/conversations/*/input`。
- **Hook 强制只读兜底（`ask_human_only`）。** 连线上未写明用途时，`server/cli/flow-guard-hook.js` 会从物理层面拦截下游的 `Write` / `Edit` / `Bash`；它只能用 `Read` / `Glob` / `Grep` 检查共享文件，然后先向人类提问。
- **共享工作目录。** B 直接读取 A 生成的文件，大段产物无需塞进提示词。

### 拉一条 Chat 级 A2A 电路流控线

1. **从任意 Chat 行的圆形引脚拖出**，落到任意目标 Chat 行——同卡或跨卡均可。
2. 出现一条**带方向箭头的彩色 90° 正交实线电路走线**；引脚常亮表示已接线。
3. 空闲连线中央有胶囊：**`▶ 激活`**、**`✎`**、**`×`**。
4. 根据上下游相对位置从左侧或右侧引脚拉出，正交自动布线会保持 90° 走线整洁。

![主画布：彩色实心 90° A2A 电路流控走线与虚线上下文连线清晰区分](docs/images/07-chat-a2a-flow-control.png)

### 配置自动执行 vs. Hook 只读兜底

1. 点击空闲连线上的 **`✎`**，打开 **A2A 流控指令编辑器**。
2. **填写下游指令** → `auto_exec`：上游完成后，下游自动执行该指令。
3. **留空** → `ask_human_only`：Hook 从物理层拦截写入，下游思考后必须先向人类提问。
4. 点 **`保存流控指令`**，再点 **`▶ 激活`**。激活后导管中有流动光子；单次投递完成后锁定为 **`✓ A2A 1/1`**。

![A2A 流控指令编辑器：上游 → 下游、指令文本框与 Hook 只读兜底说明](docs/images/12-a2a-flow-editor.png)

**价值。** 自动接力的速度，加上硬件电路般的确定性。人类负责做决策，而不是复制粘贴、盯守或追着失控循环跑。

---

<a id="roadmap-zh"></a>
## 问题 04 · 调用栈漂移与路线图失忆：深入细节就忘了全局

**痛点。** 真实工程就是一座调用栈。你一头扎进实现细节，二十分钟后已经说不清哪个任务在前、每个 Agent 跑了多久、自己是从哪里进来的。

**机制——自下而上可展开的甘特执行历史 / Roadmap 抽屉。**

- **从底部向上展开**，进入工作区时默认占据 **1/3 视口高度**。拖动顶部隔条可拉到**全屏**；也可以完全收起，之后随时点左下角 **`执行历史 Roadmap`** 按钮重新打开。
- **按任务组着色的横向泳道**，每个 Chat 一条轨道。每次 Agent 运行都是一块**按耗时缩放**的执行矩形；同一 Chat 的多次运行会落在同一条时间线上。
- **2D 滚轮平移/缩放**，交互一致：**悬停**查看预览，**单击**查看该次操作的精确详情与摘要，**双击**直接跳进对应 Chat 终端。

**怎么用**

1. 进入工作区，抽屉自动以 **1/3 高度**展开。
2. 用**鼠标滚轮**平移 / 缩放时间线；点 **`适应全览`** 一次看全整段时间。
3. **悬停**任意时长块，快速预览这次操作。
4. **单击**时长块，右侧打开**操作详情检查器**（本次操作 / 提示词 + 结果摘要）。
5. **双击**时长块，直接跳进该 Chat 终端。
6. 向上拖动顶部隔条可**全屏**；点 **`▾ 隐藏`** 完全收起，之后用左下角 **`执行历史 Roadmap`** 重新打开。

![自下而上的 Roadmap 甘特泳道与右侧操作详情检查器](docs/images/08-roadmap-gantt-drawer.png)

**价值。** 它解决的是工程里的「调用栈问题」：随时深入实现细节，也随时回到全局时间线与完整路线图，而不会忘记自己从哪里来。

---

<a id="inbox-zh"></a>
## 问题 05 · 切窗轮询毁心流 + 巡检灵感转瞬即逝

**痛点。** 20 个 Agent 异步运行，你被迫不停切窗口问「跑完了吗？是不是在等我？」；同时，审阅多个 Agent 输出时冒出的边界用例想法，几秒后就忘了。

**机制——一个安静收件箱，加一个 3 秒灵感捕手。**

- **跨 CLI 统一完成通知中心。** 零依赖 Hook 层（`server/cli/notify-hook.js`）统一承接 Claude Code 的 `Stop`、Codex 的 `agent-turn-complete`，以及 Antigravity 的空闲兜底，全部汇入左侧 **NOTIFICATIONS** 收件箱。
- **三段式即时预览 + 快捷键直达。** 单击任意通知查看 **首轮提示词 / 上轮输入 / AI 结果**（按 `1` / `2` / `3` 展开，一键复制）。按 `Enter` / `Ctrl(⌘)+O` 或全局 `Alt+1..9` / `Alt+N`，直接跳进对应终端。
- **分组手动 TODO。** 通知面板正下方就是清单：自定义分组、分组与总体进度条、双击编辑、跨组拖拽。数据本地持久化，且**刻意不注入 AI 上下文**。

### 审阅完成通知，并顺手捕获 TODO

1. 左栏 **NOTIFICATIONS** 会出现来自 **`CC` / `AGY` / `CDX`** 的未读完成通知，带 CLI 徽标、未读数与结果摘要。
2. 单击任意通知打开**三段式预览弹窗**；用 **`1` / `2` / `3`** 展开分区，按 **`Enter`** 直接跳进终端。
3. 点 TODO 分组标题右侧的 **`+`**，出现内联输入框；输入想法后按 **Enter** 立即保存。
4. 勾选完成、跨组拖拽，分组与总体进度条会同步更新。
5. 底部中央的后台托盘会列出仍在运行的终端——即使浮窗已收起，进程也不会被杀掉。

![左栏三条未读完成通知、带内联输入的分组 TODO，以及底部后台终端托盘](docs/images/15-notifications-todo-rail.png)

![完成通知三段式预览弹窗](docs/images/03-notification-modal.png)

**价值。** 工作流从「人类轮询 20 个终端」变成「Agent 向一个安静的命令台汇报」——深度心流不被打断，好想法也不会转瞬即逝。

---

<a id="ai-workdocs-zh"></a>
## 常用能力 · AI 生成、AI 补全与工作文档

- **`✦ AI 生成`——一句话生成整个任务组。** 点顶栏按钮，用自然语言描述工作，DevAtlas 会生成一个可直接推进的任务组 + 任务卡；不会自动创建对话，对话由你手动添加。
- **`✦ AI 补全`——根据项目状态补全任务卡。** 在 Inspector 内结合项目全局上下文与现有任务卡，生成 *为什么做 / 步骤 / 阻塞 / 下一步*；生成后仍可随意修改。
- **顶栏 `中 / EN` 一键中英文切换。** 点顶栏语言开关即可整站切换「简体中文 / English」；也可在 **`设置 → 界面语言`** 中设置，或用 `?lang=en` / `DEVATLAS_LANG=en` 强制指定界面语言（演示与截图常用）。
- **自动命名与停止总结。** 首条需求生成临时标题，首轮回复后提炼为正式标题；主动停止运行中会话时，后台读取真实 transcript 并总结回写任务卡。
- **并发安全工作文档。** 终端自动注入 `DEVATLAS_SERVER` 与 `DEVATLAS_NODE_ID`，Agent 可通过服务端文件锁安全追加：
  ```bash
  node bin/workdoc.js append "本次改了什么、怎么验证"
  node bin/workdoc.js rule "所有下游必须遵守的规则"
  node bin/workdoc.js todo "后续待办"
  node bin/workdoc.js global append "跨任务组的全局决策"
  ```
- **提示词完全透明。** 完整系统提示词与真实渲染样例见 [`docs/PROMPTS-REVIEW.md`](docs/PROMPTS-REVIEW.md)。

### 一句话 `✦ AI 生成` 任务组

1. 点顶栏 **`✦ AI 生成`**。
2. 用一句话描述要生成的内容，例如：*“给支付回调模块补齐幂等校验、超时重试和 Webhook 验签回归测试”*。
3. 点 **开始生成**。DevAtlas 会调用一次性无头 CLI（不占常驻终端），生成任务组与任务卡。
4. 在 Inspector 里检查生成结果，之后用 **`+ 对话`** 手动添加对话。

![AI 生成任务组弹窗：一句话工程需求与示例输入胶囊](docs/images/14-ai-generate-modal.png)

---

<a id="shortcuts-zh"></a>
## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Alt + 1..9` / `Alt + N` | 直接打开第 1–9 条 / 最新一条完成通知对应的终端 |
| `1` / `2` / `3`（通知弹窗内） | 展开或折叠「首轮提示词 / 上轮输入 / AI 结果」 |
| `Enter` / `Ctrl(⌘) + O`（通知弹窗内） | 直达该通知对应的终端浮窗 |
| `Ctrl/Cmd + \`` | 打开或收起终端浮窗 |
| `Ctrl/Cmd + C` / `V` | 复制 / 粘贴选中的任务组（输入框与终端聚焦时自动让位） |
| `Delete` / `Backspace` | 删除选中的任务组或上下文连线 |
| `Esc` | 关闭浮窗、弹窗或全屏 Roadmap |

---

## 有 DevAtlas 之前 vs. 之后

| 维度 | 有 DevAtlas 之前 | 有 DevAtlas 之后 |
| --- | --- | --- |
| **记忆负担** | 靠脑子记住 20 个终端的状态；开到第 20 个就乱 | 空间锚定卡片、阻塞、下一步与实时 Minimap |
| **上下文卫生** | 每个新对话重贴背景；长对话持续腐化 | 仅直接上游的结构化注入；每个 Chat 干净开局 |
| **多 Agent 接力** | 人工盯守，或冒着失控风险的暴力全自动串联 | 单发 90° A2A 走线、FIFO 汇入、8 跳熔断、只读问人兜底 |
| **全局 vs. 细节导航** | 深入实现就丢全局；历史只存在于滚动缓冲里 | 自下而上的甘特 Roadmap；悬停、单击检查、双击进入 |
| **打断成本** | 在 20 个窗口间 `Alt+Tab` 轮询；灵感死在切换里 | 统一收件箱、`Alt+1..9` 直达、3 秒 TODO 捕获 |

---

## 实战案例：单人 3 线高并发修补开源项目

想看这些机制在真实仓库里如何联动？请阅读完整图文实战：

👉 **[`docs/USECASE.md` · 高并发实战案例：单人 3 线并行修补 `markedjs/marked`](docs/USECASE.md)** · **[📺 回到上方直接播放 P2 实战视频](#video-demo-p2-zh)**

包含 5 节点 `1 → 3 → 1` 并发 DAG、零冲突函数切片、上游上下文注入（`⌘` 预览）、Claude Code + Antigravity + Codex 并行执行、通知驱动审阅、TODO 捕获与全量回归验收。

---

<a id="quick-start-zh"></a>
## 快速开始

### 桌面端应用与单服务 `.devatlas/` 工作区管理

DevAtlas 提供原生 **macOS（`arm64` / `x64` `.dmg` 与 `.zip`）** 和 **Windows（`x64` NSIS `.exe` 与 `.zip`）** Electron 桌面客户端，推送 `v*` 标签即可通过 GitHub Actions 自动构建并发布 Release。

- **单服务多工作区管理：** 单个本地服务统一管理所有项目。点击顶栏工作区切换器（或按 `Ctrl/Cmd + Shift + O`）即可**打开文件夹、新建工作区、置顶切换**，或将现有工作区按 **`template`（仅拓扑与文档）/ `full`（完整迁移）** 模式迁移到其他项目。每个工作区的全部数据独立存放在 `<项目>/.devatlas/` 中（`state.json`、`board.json`、`workdocs/`、`context/`、`logs/`）。
- **macOS 未签名包提示：** 若下载的是未配置公证签名的版本，将 `DevAtlas.app` 拖入 `/Applications` 后执行一次 `xattr -cr /Applications/DevAtlas.app` 即可打开。
- **本地开发与打包桌面端：**
  ```bash
  npm install
  npm run electron:dev      # 以开发模式启动 Electron（直连 Vite + Express）
  npm run electron:start    # 构建前端并以生产模式启动 Electron
  npm run dist:mac          # 打包 macOS .dmg / .zip 到 release/
  npm run dist:win          # 打包 Windows NSIS .exe / .zip 到 release/
  npm run dist:dir          # 生成未封装目录版用于本地联调验证
  ```

### 方式一：本地开发 / 生产运行

```bash
npm install
npm run dev
# 打开 http://127.0.0.1:5178
```

生产模式（构建前端后由同一个 Node 服务托管静态文件）：

```bash
npm run build
npm start
```

> 默认端口 `5178`；被占用时自动顺延到 `5179–5199`，也可用 `PORT=5190` 显式指定。服务仅监听 `127.0.0.1`。

### 方式二：注册全局 `devatlas` 命令，在任意项目一键拉起画板

整个应用只需安装一次，之后在任意代码仓库里一行命令启动：

```bash
# 第一次（Windows）
install.cmd
# 或 macOS / Linux
./install.sh

# 以后在任意项目目录里
devatlas init                         # 只初始化：创建 <项目>/.devatlas/ 和 board.json
devatlas                              # 初始化并启动画板
devatlas start                        # 启动（不重复初始化）
devatlas start /path/to/your-project  # 显式指定目标项目目录
```

- 应用本体始终从安装目录加载，目标项目只增加一个 `<项目>/.devatlas/` 目录（内含 `state.json`、`logs/`、`context/`、`workdocs/`，并自动 gitignore 运行时文件）。
- 跨平台迁移时**不要直接复制 Windows 的 `node_modules`**（`node-pty` 是原生模块，需在目标系统重新 `npm install && ./install.sh`）；`<项目>/.devatlas/` 数据目录可直接整体迁移。

---

<a id="cli-matrix-zh"></a>
## 多 CLI 支持与适配机制

每个对话均可独立选择 **Claude Code (`CC`)**、**Antigravity CLI (`AGY`)**、**Codex CLI (`CDX`)** 或本机 **Bash 终端 (`SH`)**，共用同一套画布、工作文档与通知收件箱：

| 适配点 | Claude Code (`CC`) | Antigravity (`AGY`) | Codex (`CDX`) |
| --- | --- | --- | --- |
| 自动定位与覆盖 | 自动探测 `claude`；`CLAUDE_CODE_PATH` | 自动探测 `agy`；`AGY_CLI_PATH` | 优先原生 `codex.exe`；`CODEX_CLI_PATH` |
| 上下文注入 | `--append-system-prompt` | `--add-dir data/context/<convId>` + `AGENTS.md` | `-c developer_instructions=…` |
| 会话绑定与恢复 | `--session-id` / `--resume` | `title-bridge.js` OSC 绑定 / `--conversation` | `[DevAtlas-Conv:<id>]` / `codex resume` |
| 完成通知 Hook | 会话级 `--settings` 注入 `Stop` hook（不改全局） | `~/.gemini/config/hooks.json` 唯一项 + 空闲兜底 | `-c notify=[…]` `agent-turn-complete` |
| A2A 流控护栏 Hook | 会话级 `--settings` 注入 `PreToolUse` → `server/cli/flow-guard-hook.js`（**不改全局 `~/.claude/settings.json`**） | — | — |
| 原生滚动条 | `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1` | `altScreenMode: "never"` | `--no-alt-screen` |
| 无头一次性调用 | `claude -p` | `agy -p --output-format json` | `codex exec --ephemeral --json -s read-only` |

> **Bash 终端（`SH`）** 是纯本地交互 Shell，不做 AI 上下文注入与自动总结，适合跑构建、单测、Git 操作或安装 CLI。
>
> 当前的 `PreToolUse` 只读护栏为 Claude Code 会话级 Hook；`AGY` / `CDX` 的 A2A 安全性由服务端串行队列、单发锁定与环检测兜底。

---

<a id="architecture-zh"></a>
## 技术栈、数据隐私与环境自检

- **技术选型：** React 18 · `@xyflow/react`（React Flow 12）· `@xterm/xterm` · `node-pty`（Windows 走 ConPTY）· Express 4 · `ws` · Vite 5。
- **全本地数据：** 所有画布状态、终端日志、注入上下文与工作文档都保存在本机 `data/`（或 `<项目>/.devatlas/`），服务仅监听 `127.0.0.1`，无云账号；完成通知仅驻留内存。
- **一键环境自检**（探测四个 CLI，不占端口）：
  ```bash
  node server/index.js --check
  ```

---

<a id="license-zh"></a>
## 开源协议

本项目基于 [MIT License](LICENSE) 开源。© 2026 developer-hq
