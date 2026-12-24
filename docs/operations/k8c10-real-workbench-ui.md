# K8c-10 v5 主题化工作台真实 UI 验收

- 基线：`8c183f3`；实现与测试为同一轮提交。后续真实 desktop 补验发现并修复根容器盒模型（修复 `8c1903c`、回归测试 `8824bbf`，代码/测试 HEAD `8824bbf`）：全仓 `node --test "packages/**/*.test.js"` **841/841** 通过，定向 client-shell 14/14、host-wiring 4/4。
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

## 真实 desktop 窗口补验（2026-12-23 约 22:20–22:28 CST）

- 在真实 DeepSeek Harness 窗口（1763×1021，渲染进程 device-scale-factor=1.25）先只读辅助树确认加载的是旧页面；输入框为空时用桌面 CUA 对已聚焦窗口按 Ctrl+R，随后 Engram 侧栏入口实际出现。经原生 Invoke 打开后，真实页面显示主题化 hero/tabs、六页签、Canvas 星图、主题计数 `节点 15 · 主题 1 · 关系 0` 与图例；不再是 raw JSON。
- **实机发现并修复布局缺陷**：修复前在宿主窄主栏中右上“刷新”和知识地图状态徽标被窗口右缘裁切。根因是 `box-sizing` 规则只作用于后代，未作用于带 `data-engram-client` 的 `.engram-shell` 自身，根仍按 content-box 把 56px padding + 2px border 加到 `width:100%` 外。先补失败断言，再给根自身加 `box-sizing:border-box`。再次刷新后，刷新按钮、星轨/分层切换及知识地图最右 `candidate` 徽标全部落在窗口内；真实截图与辅助树均确认。
- 星图：原生 Toggle 点“文字”后出现 `命令已接受：controls.setEnabled`、按钮 false→true，Canvas 实际绘出标题；已知局限是原真实数据 15 个节点挤在单主题环时标签严重重叠。切“分层”后星轨 false/分层 true，画布重排为三层轨道；聚焦 Canvas 后按 Enter，辅助树出现 `选中节点`、状态 `candidate`、`修订 1 · 更新于 12月23日 20:21`，详情在画布下方。
- 知识地图：真实 `Uncategorized` 卡显示 `15 节点`，分为 `经验 · 5 个节点` 与 `记忆 · 10 个节点`，各行有完整 `candidate` 徽标。
- 沉淀台：真实显示记忆 10、经验 5 摘要卡，初审列表有 candidate 项，复核人输入为空时转正/拒绝按钮为 disabled，退役/验证按钮存在。
- 技能管理：自管列表为空并显示“还没有技能，可在下方新建草案”；新建表单五字段均可见且 Create 初始 disabled。点击“填充模板”后五字段实际填入工作流模板，Create 变为可用；未提交创建，随后用 CUA setValue 将五字段清空并确认 Create 再次 disabled。自管修订/外部按钮本轮未在真实桌面点击。
- 运行轨迹：真实治理运行列表（不透明，不是 JSON）显示 sleep、状态徽标、时间、耗时、`trigger: session-end`、`sourceId: dsh-session` 与 run id；可见旧失败 `host model extraction failed`，同时有多批 succeeded（最新 22:21→22:22 CST，5627 ms）。
- 控制台：按 owner 分组显示 33 个开关。测试文字开关时仅 `ui.star-map.labels` 暂为 override=true；随后点击该行“清除覆盖”，收到 `命令已接受：controls.clearOverride`，真实状态恢复“开 32 / 关 1”、所有覆盖值为 `—`、文字=false、星轨=true。其余开关没有改动。
- 收尾：技能草稿字段已清空且未创建；最终真实窗口停在 Engram 星图默认星轨、文字关闭。辅助树与截图含个人侧栏/会话信息，因此未把真实桌面截图复制到公开仓库；公开截图仍是隔离环境 assets/v5-ui。
- **真实 desktop 自动 sleep 缺口关闭**：对真实 `C:\Users\yh\.dsh\engram\engram.db` 只读查询：sleep 运行成功 24、失败 1；最新 `sleep-f7af90d3-7715-47a9-82eb-fd8fca6df93f` 于 14:21:58.531Z→14:22:04.158Z succeeded，`trigger=session-end`、模型 `deepseek-flash`、items total6/created6/failed0。`engram_sleep_items` 共 15 条 created（memory 10、experience 5），`gam_nodes` 对应 10 条 memory.fact candidate 与 5 条 experience.lesson candidate；`engram_sleep_locks` 0 行，`feature_switch_overrides` 0 行。这是真实 desktop 的自动产物，无测试数据注入；候选尚未审批。
- 同一只读查询也印证控制台覆盖值为空，UI 操作没有遗留开关修改。真实数据候选由会话自动 sleep 产生；测试未提交创建技能、审批或改写正文。

## 视觉层后续迭代

- 用户指出界面仍显草率后，已按旧版 `archive/pre-v5-0.61.1` 设计系统做第二轮视觉补强（`604e78d` / 测试 `13a4e6a`）。本文的 `assets/v5-ui` 截图记录的是该轮补强前的外观与真实交互，宽度以最终修复为准但颜色/密度不是当前最新外观；见 [K8c-11 视觉层补强](k8c11-visual-language-refinement.md)。K8c-12（`785b6a7`）进一步把默认页改为沉淀台并添加滚动区，本篇截图与旧默认星图口径仅保留为历史行为证据。K8c-12 的星图已被证实是平面装饰；K8c-13 的真三维重写后来也被用户判定不是旧版渲染风格，当前默认星图（直接移植旧版星海）与证据以 [K8c-14](k8c14-legacy-star-sea-port.md) 为准（K8c-13 上下分层保留备选/历史）；默认页/滚动仍见 K8c-12。

## 未验证与剩余缺口

- 隔离验收初次完成时真实 desktop 尚未载入新 bundle；后续已按上节完成实机 Ctrl+R 与六页签补验，并修复实机发现的右缘溢出。真实 desktop 的暗色 token 与修订/外部按钮仍未逐个实点；暗色证据来自隔离 Web。
- `/engram show` 在草稿/有模型会话中的结果呈现仍未解决；自管 skill 创建提交/修订与其外部其余按钮的真实点击仍未新增验证（本轮 real desktop 仅填模板并清空，未提交）；真实 `ui.star-map` 六开关仅 `labels` 在真实 Web/desktop 经命令切换，其余由 VM/host snapshot 测试覆盖。
- 星图 labels=true 时密集节点标签会截断/重叠，属已知视觉局限；未做像素级视觉回归/完整无障碍审计。旧 K7 文档是历史快照未改写。
