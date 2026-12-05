# 灵感与参考

DevAtlas 不是凭空长出来的。做这个项目之前和过程中，看过一些"无限画布 + 常驻 AI 会话"的做法，记在这里备查。只是参考来源，不代表功能对等，也没有任何隶属或背书关系。

## 无限画布

- **B 站 @mhw11：「我用无限画布管理一群 AI Agent｜我的项目地图工作流」** —— 最初的原型动机：把项目摊在一张画布上，每个节点是一个能自己跑起来的 agent。[文字版转载](https://qingyuntop.ai/article/wo-yong-wu-xian-hua-bu-guan-li-yi-qun-ai-agent-wo-de-xiang-mu-di-tu-gong-zuo-liu)
- **Archify** — [tt-a1i/archify](https://github.com/tt-a1i/archify)：把想法、方案或代码库变成可交互的图（架构图、流程图等），"先有图再补文档"的思路影响了节点卡片的排版。

## 多会话与编排

- **Orca** — [stablyai/orca](https://github.com/stablyai/orca)：用自己的订阅跑一整队 bot，桌面 / 移动 / 远端运行时共用一套状态。一个项目里分任务组挂多组对话，参考了它的分组方式。
- **Golutra** — [golutra/golutra](https://github.com/golutra/golutra)：多 agent 编排平台，并行执行、任务编排、长任务工作流。节点之间连线传递上下文这一层，对应它的 task orchestration 思路。
- **DSH workflow canvas** — DeepSeek Harness 的 workflow 视图：一次任务拆成多个 agent 步骤，在画布上看各步骤进度。节点状态（进行中 / 待处理 / 已完成）的语义来自这里。

## 交互细节

- 终端浮窗：tmux 里"随时呼出一个 pane"、macOS Quick Look 的"用完就让开"，共同给了浮窗的形态。
- 右键新建节点、拖拽连线、滚轮缩放平移：画布类工具的通用手势，没有特定出处。
