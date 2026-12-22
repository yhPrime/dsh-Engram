# K7d 实施计划：其余工作面的 HTML 面板与本地 UI 外壳（K7 收口）

- 日期：2026-12-23；状态：已执行（K7d 面板/本地 UI 完成，K7 收口；验收见 `docs/operations/k7d-ui-panels-acceptance.md`）。起点 v5/main `fec87e4`，703/703；最终 732/732。
- 范围：补齐 knowledge-tree / inbox / skill-manager / runtime-trace / controls 的纯本地可测 HTML 面板，以及把 UI 壳、View API、command-api 串起来的本地页面（不接 DSH，不安装，不启动服务器）。K7d 完成后 v5-ui 可 done；K8 做适配器。

## 1. HTML 面板（ui-shell/src/panels.js）

- 纯字符串渲染，无 DOM、无外部依赖；全部 DTO 文本经 HTML escape（&<>"'）进 HTML 与属性；id 用 encodeURIComponent/数据属性。
- `renderKnowledgeTree(dto)`：按 theme→type 的嵌套 section/details 列表（含计数、状态、空态）。
- `renderInbox(dto)`：每个待复核条目有标题/状态/摘要/动作提示；每个 action 输出 `data-command`（如 memory.promote）、`data-node-id`、`data-revision`、`data-requires-reviewer`（true 时加 reviewer input/aria-label）；无 action 则说明。
- `renderSkillManager(dto)`：每技能名称/描述/状态/tags/revHash/文件数，动作 buttons（同 data 属性）；revise 提示需展开表单，不自动提交；不显示 body。
- `renderRuntimeTrace(dto)`：最近 runs 与 outbox 的语义化表格/列表（id/kind/status/时间/条目数；outbox event/subject/revision/processed），超大 payload 不展开。
- `renderControls(dto)`：每个 switch 一行：checkbox `data-switch-id` checked when enabled、id/title/owner/default/override/enabled、disabled state 的可见提示；不直接改 hub（提交由 command-api controls.setEnabled 触达）。
- `renderWorkbench(name,dto)`：按 contribution id 分发；未知→UiShellError UI_UNKNOWN_VIEW；star-map→renderStarMapPanel。`renderStarMapPanel(dto)` 给 canvas 占位（data-engram-star-map, width/height, aria-label）+ 主题图例，不执行 draw（由客户端绑定 Canvas 渲染器）。
- 统一有 `data-workbench` 属性、语义化 heading；交互元素用原生 button/input/checkbox，键盘可操作；无 jQuery/外部资源。

## 2. 本地 UI 外壳（ui-shell/src/local-app.js）

- `renderLocalPage({uiShell, active='star-map', options?})`：读 `uiShell.bootstrap()` 得全部贡献与 switchManifest，再 `uiShell.getView(active, options)` 得 DTO；返回完整 HTML 文档（内联 CSS，无脚本注入）含 nav tabs（每个 enabled contribution 链接 `?view=<id>`），当前面标题，开关状态概览，panel 内容；disabled view 显示明确关闭提示并非空壳。
- 请求参数读取辅助 `normalizeLocalRequest(url?)` 解析 `?view=`、只允许 enabled contribution id，默认 star-map；未知/disabled -> fallback? safer: keep requested and show message；不读文件系统/环境。
- 页面含 `<meta charset>`, viewport, `<title>`, 可读对比色、响应式；不内联用户数据为 script。
- 不启动 HTTP server，不创建 DSH slot。K8 Server/Client Adapter 可调用本函数或把渲染结果交给宿主；命令按钮的 data-command 留给 K8 事件桥。

## 3. 验收

- 各面板 HTML：正常/空态/恶意标题/描述/标签/URL XSS escape；data-command/属性与 inbox actions 对应；checkbox checked/override；runs/outbox 条目；skillManager 不泄 body；星图 canvas shell 与 legend；所有 action 按钮不必有真实监听。
- local page：enabled/disabled、view=未知、title/nav/CSS、无注入、参数 getter 快照、同 uiShell 服务只读。
- 独立对抗/红队；无 DOM/Node 依赖检查；真实 npm pack（ui-shell 文件清单更新）；全量、覆盖率。
