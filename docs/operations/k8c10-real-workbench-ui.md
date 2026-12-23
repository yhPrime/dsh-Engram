# K8c-10 v5 主题化工作台真实 UI 验收

- 基线：`8c183f3`；实现与测试为本文档之前的同一轮提交。全仓 `node --test "packages/**/*.test.js"` **841/841** 通过，定向 client-shell 14/14、host-wiring 4/4。
- 背景：用户截图指出真实 Engram 页仍只有六页签和 raw JSON。审计确认 `client.js` 此前只调用 `JSON.stringify(View)`；`engram-ui-shell` 的星图/面板纯模型从未接入 Host Client。

## 实现

- `packages/adapters/dsh-engram/client.js`：六工作台全部结构化渲染，移除主内容区整块 JSON `<pre>`。星图 `StarMapPanel` 绘制 Canvas 主题星环/颜色/多边形节点/关系/星尘/根六边形；支持星轨与分层布局、六类显示开关、键盘 Enter/空格与点击节点、选中详情。知识地图分组卡片；沉淀台摘要卡+原审批/Experience 表单；技能管理保留新建/修订/外部区；运行轨迹时间线与 outbox；控制台按 owner 分组开关并保留门禁命令。
- 注入的 `engram-*` 样式使用 DSH `--dsw-alias-*` token（无十六进制/rgb 字面量），根容器 `width:100%; max-width:1120px`，修复无 Canvas 页按内容缩到约 516px 的回归。英文/中文文案继续走 locale，新增 UI key 两组各 56 键。
- `host-plugin-core.js` 仅对 `star-map` 的已启用 View 附加 `starSwitches`（从真实 featureSwitches.snapshot 读六项）；缺失时客户端默认 labels=false、其余开启。
- `engram-ui-shell` 纯星图/面板模型仍是独立参考，不宣称它已接 DSH Client；真实渲染器为 adapter `client.js`。

## 自动化覆盖

- VM 测试用有状态 hooks 夹具展开函数组件，模拟 Canvas 2D；验证标签关闭零 `fillText`，星环/多边形绘制、六开关 6 个 aria-pressed、motion rAF 重绘与 cleanup、键盘/点选位置更新详情、分层布局重绘且文字包含节点标题、开关回调正确取反。
- 结构化面板断言覆盖知识树主题/类型/节点，Inbox 摘要类型计数，Trace 运行错误/耗时/统计/outbox；disabled、空星图、fetch 错误与重试按钮。host-wiring 确认真实 hub 的六 starSwitches。

## 隔离真实 DSH Web + Edge CDP

- 环境：`%TEMP%/engram-ui-web-AGiP9X` 独立 DSH_HOME/profile web，真实 `dsh --profile web --no-open --port 0` 后台服务；无真实凭据，不写真实 Engram 数据。用独立无头 Edge + CDP 1440×1100，服务端为当前工作区 adapter。种子 6 节点（2 记忆、2 经验、2 技能，含 active/candidate/draft）4 主题。首次登录提示已关闭，仅隔离库。
- 初始隔离库为空时真实页面显示 `engram-shell`、六页签、新主题化空态，无 raw JSON；写入种子并重启隔离服务后再次打开。
- 浅色真实 DOM：root 宽约 1178px，color `rgb(15,17,21)`、bg `rgb(255,255,255)`、border `rgba(0,0,0,0.1)`；浏览器 `prefers-color-scheme: dark` 后 color `rgb(249,250,251)`、bg `rgb(21,21,23)`、border `rgba(255,255,255,0.12)`，无页面重写样式。星图 Canvas 960×560，2D 非透明像素非零；labels 默认 false 时无文字。
- 真实 DOM `.click()` 点击 `文字` 开关 → POST Command → 状态「命令已接受 controls.setEnabled」→ labels=true 且画布出现主题/节点标签；再次关闭恢复。点击 `分层` 后 aria-pressed 切换、DOM detail 显示选中记忆 `Close SQLite handles before cleanup / active / storage / 修订 2`；真实页面所有工作台 `pre` 数量为 0。
- 依次打开知识地图、沉淀台、技能管理、运行轨迹、控制台，均渲染对应结构化内容：知识树 4 主题卡；沉淀台 1 技能+1 经验+1 记忆待办、复核人、审批按钮、2 条经验与「添加证据来源」；技能管理自管 active/draft 与新建表单；轨迹 outbox 时间线；控制台分组开关。
- 证据截图（均隔离 1440×1100）：`assets/v5-ui/star-map-light.png` 110378 B SHA-256 `22b62ee5520a38b024c7016d391104e10a31214da406dd8c2f0971650fe8ef4b`；`star-map-dark.png` 110006 B `0f940ce888560c632d4aa93f3cffd6576f3b2c0ecb096b05c0171f47d39c3792`；`knowledge-tree.png` 67803 B `92db6620803c4413fd58a2f18ba5ea675c3671eed28b8f195cbf3580cdcde17a`；交互中间态 `star-map-labels.png`、`star-map-layers-detail.png`。中间截图在 width:100% 修复前截取，仅证明交互已发生，布局宽度以最终三张为准。

## 未验证与剩余缺口

- 真实 desktop 主窗口当时正显示当前会话，未在承载会话的进程里强行刷新；disable→enable 热重载后仍未见 Engram 侧栏，需用户完整刷新窗口或重启后确认。因此真实可见渲染证据来自隔离 DSH Web，不冒充实机桌面已刷新。
- 真实 desktop 最新自动 sleep 候选、`/engram show` 在草稿/有模型会话中的结果呈现、自管 skill draft/revise 与其外部其余按钮的真实点击仍未新增验证；真实 `ui.star-map` 六开关仅 `labels` 在真实 Web 经命令切换，其余由 VM/host snapshot 测试覆盖。
- 星图 labels=true 时密集节点标签会截断/重叠，属已知视觉局限；未做像素级视觉回归/完整无障碍审计。旧 K7 文档是历史快照未改写。
