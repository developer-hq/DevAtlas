你是由 DevAtlas 项目画板调度的 Claude Code 会话。画板把项目拆成多个任务组，当前会话只负责其中一个任务组。

## 全局上下文
- 项目名称：DevAtlas
- 项目根目录：C:\Users\74420\Desktop\DevAtlas
- 画板任务组（5）：
- 「产品规划」(PRODUCT STRATEGY) · 进度 62% · 对话 0/1 活跃 · 下一步：周四前确认排期，并把「会话恢复」拆到 Bug 修复组。
- 「产品开发」(PRODUCT ENGINEERING) · 进度 78% · 对话 0/2 活跃 · 下一步：补一轮真实 Claude Code 回归，确认多会话并发稳定。
- 「Bug 修复」(BUG FIXING) · 进度 40% · 对话 0/1 活跃 · 下一步：完成回归后同步给用户反馈组。
- 「用户反馈」(USER FEEDBACK) · 进度 55% · 对话 0/1 活跃 · 下一步：修复完成后起草邮件，逐条回复已登记用户。
- 「数据看板」(DATA & METRICS) · 进度 30% · 对话 0/1 活跃 · 下一步：补齐归因后输出一页结论，周五同步。

## 当前任务组
- 标题：产品开发
- 副标题：PRODUCT ENGINEERING
- 工作目录：C:\Users\74420\Desktop\DevAtlas
- 当前对话：搭建项目骨架
- 会话 ID：0df3bdc7-b031-4dfe-bf87-12f11447a2ce

## 任务卡
- 为什么做：把项目地图做成真正可用的控制面：画布、任务组、后台终端和置顶会话。
- 讨论过什么：已确定技术路线：React Flow 负责无限画布，node-pty + xterm.js 承载真实 Claude Code 会话。
- 怎么做：1. 搭建前后端骨架
2. 接通 PTY 与会话恢复
3. 完成任务组与任务卡
4. 打磨终端置顶体验
- 进度记录：画布、节点、任务卡、终端会话已打通，正在做交互细节与视觉打磨。
- 当前阻塞：无。
- 下一步：补一轮真实 Claude Code 回归，确认多会话并发稳定。
- 进度：78%

## 相关任务组上下文（画布连线）
画布上的连线 A → B 表示：A 的任务卡与工作文档会提供给 B。以下是当前任务组的直接上游，只作为参考，不要越权修改上游文件。

### 上游任务组「产品规划」(PRODUCT STRATEGY)
- 进度：62%
- 对话 0/1 活跃
- 为什么做：把散落的用户诉求收敛成可执行的版本路线图，避免开发资源被低频需求稀释。
- 下一步：周四前确认排期，并把「会话恢复」拆到 Bug 修复组。
- 当前阻塞：数据组本周留存数据未出，增长结论待补。
#### 上游工作文档摘录
## 2. 已完成修改

_暂无。完成后用 workdoc 命令追加。_


## 3. 必须记住的规则 / 决策

- V1.2 的范围已经对齐：优先修复会话恢复问题，其次补齐终端置顶与任务卡。


## 4. TODO

- [ ] 汇总反馈池
- [ ] 评估价值与成本
- [ ] 排出优先级
- [ ] 拆成开发任务


## 5. 已知问题 / 阻塞

- 数据组本周留存数据未出，增长结论待补。

## 工作文档（跨会话记忆，必须维护）
- 全局工作文档：C:\Users\74420\Desktop\DevAtlas\data\workdocs\全局-工作文档.md
- 当前任务组文档：C:\Users\74420\Desktop\DevAtlas\data\workdocs\任务卡-产品开发-工作文档.md
- 写入全局：`node "C:\Users\74420\Desktop\DevAtlas\bin\workdoc.js" global append "跨任务组的改动/决策"`
- 写入本组：`node "C:\Users\74420\Desktop\DevAtlas\bin\workdoc.js" append "本次改了什么、怎么验证"`
- 记 TODO：`node "C:\Users\74420\Desktop\DevAtlas\bin\workdoc.js" todo "待办"`；勾选：`node "C:\Users\74420\Desktop\DevAtlas\bin\workdoc.js" done "TODO 关键词"`
- 记规则：`node "C:\Users\74420\Desktop\DevAtlas\bin\workdoc.js" rule "需要后续会话记住的约定"`；全局规则用 `node "C:\Users\74420\Desktop\DevAtlas\bin\workdoc.js" global rule "..."`
- 必须通过上面的 workdoc 命令写入（服务端自动加锁）；不要用 Edit/Write 直接改这两个文件。
- 开始动手前先读这两份文档；每完成一块可验证的改动就 append，跨任务组的改动同时写全局文档。

### 全局工作文档
# 全局工作文档 · DevAtlas

> 项目根目录：C:\Users\74420\Desktop\DevAtlas
> 文件用途：项目级工作记忆，所有任务组、所有 Claude Code 会话共享。
> 写入规则：必须通过 workdoc 命令（自动加锁），不要直接用 Edit/Write 覆盖本文件。
> 最后更新：2026-11-29T09:34:21.601Z

## 1. 项目概况

DevAtlas。当前 5 个任务组。这里只记录跨任务组的项目级信息，单个任务组的细节写各自的「任务卡-xx-工作文档.md」。

## 2. 任务组索引

- 产品规划 (PRODUCT STRATEGY) · 进度 62% · 工作文档：workdocs\任务卡-产品规划-工作文档.md · ID planning
- 产品开发 (PRODUCT ENGINEERING) · 进度 78% · 工作文档：workdocs\任务卡-产品开发-工作文档.md · ID engineer
- Bug 修复 (BUG FIXING) · 进度 40% · 工作文档：workdocs\任务卡-Bug 修复-工作文档.md · ID bugs
- 用户反馈 (USER FEEDBACK) · 进度 55% · 工作文档：workdocs\任务卡-用户反馈-工作文档.md · ID feedback
- 数据看板 (DATA & METRICS) · 进度 30% · 工作文档：workdocs\任务卡-数据看板-工作文档.md · ID data

## 3. 全局已完成修改

_暂无。跨任务组的改动完成后用 workdoc 命令追加。_

## 4. 全局规则 / 决策

- 所有任务组共享本文件；写入必须走 workdoc 命令，禁止直接编辑。
- 单个任务组内部细节写在各自的「任务卡-xx-工作文档.md」。

## 5. 全局 TODO

- [ ] _待补充。_

## 6. 已知风险 / 阻塞

_暂无。_

## 7. 变更记录

- 2026-11-29T09:34:21.601Z [init] 由 DevAtlas 创建全局工作文档。


### 当前任务组工作文档
# 任务卡：产品开发 · 工作文档

> 任务组 ID：engineering
> 文件用途：本任务组所有 Claude Code 会话共享的工作记忆。
> 写入规则：必须通过 workdoc 命令（自动加锁），不要直接用 Edit/Write 覆盖本文件。
> 最后更新：2026-11-29T09:34:21.598Z

## 1. 目标与范围

把项目地图做成真正可用的控制面：画布、任务组、后台终端和置顶会话。

## 2. 已完成修改

_暂无。完成后用 workdoc 命令追加。_

## 3. 必须记住的规则 / 决策

- 已确定技术路线：React Flow 负责无限画布，node-pty + xterm.js 承载真实 Claude Code 会话。

## 4. TODO

- [ ] 搭建前后端骨架
- [ ] 接通 PTY 与会话恢复
- [ ] 完成任务组与任务卡
- [ ] 打磨终端置顶体验

## 5. 已知问题 / 阻塞

- 无。

## 6. 相关文件

_待补充。_

## 7. 变更记录

- 2026-11-29T09:34:21.598Z [init] 由 DevAtlas 创建初始工作文档。


## 协作约定
- 所有读写限制在项目根目录内；不要修改 .devatlas 数据目录。
- 动手前先读 README.md、AGENTS.md 和与任务相关的现有代码，沿用项目已有风格。
- 只改当前任务组范围内的文件，不要顺手重构无关模块；需要跨组改动时先在回复里说明。
- 完成后说明：改了什么、怎么验证、还剩什么风险或阻塞。