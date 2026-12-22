# K7a 验收记录：view-api 与 ui-shell 基础（K7 前半）

- 日期：2026-12-23。起点 `75da5ca`（K6 完成，622/622）；计划 `548d855`；基线 `a8990ad`；修复 `66f8d6a`；对抗/边界 `4593f75`；本文档随后提交。
- 状态：**K7a 完成（K7 仍进行，v5-ui 未 done）**。尚未做 Canvas/DOM 实际渲染、交互面板与命令 API；K7b 继续；之后 K8 适配器。未安装、未推送、未发版。

## 1. 交付

- `packages/system/view-api`（engram-view-api 0.1.0-k7.0）：只读契约 `engram.view.api`，8 方法 `overview,starMap,knowledgeTree,inbox,skillManager,runtimeTrace,controls,getView`。仅注入 `gamGraph,governance,featureSwitches`，不接触 sqliteStore，不写 GAM/治理/表。
- DTO：星图（root/tet 主题/3 类 shape/边）、主题-类型树、待复核 inbox（4 对 pending state + action hints + excerpt）、skillManager（状态/tags/files/actions、无 body）、runtimeTrace（governance runs + GAM outbox 新到旧）、controls（全部 feature switch snapshot）、overview（类型/状态/主题计数）。形状表：memory octahedron、experience cube、skill icosahedron；主题 dodecahedron；root icosahedron。
- 只读复制：所有方法重建 DTO，actions/tags/files 等每次新数组；runtimeTrace 的 runs/outbox payload 来自 provider 新对象（真实 kernel 中修改不回写）。
- `packages/ui/ui-shell`（engram-ui-shell 0.1.0-k7.0）：契约 `engram.ui.shell`，4 方法 `bootstrap,getView,listContributions,registerContribution`；服务 `uiShell`。
- 注册 13 个 UI 开关：master `ui.shell`、6 workbench（star-map/knowledge-tree/inbox/skill-manager/runtime-trace/controls）、6 星图前端开关（labels 默认 false；layers/relations/motion/breathing/stardust 默认 true）。bootstrap 暴露完整 hub switch manifest（含他域功能，共 29 项现装）。
- 六个贡献均为元数据注册 + 对应 View API 视图。getView 先检查 master 与该 workbench 开关，disabled 时不调用 viewApi 并返回 `{enabled:false,view,data:null,reason}`；enabled 时包 `{enabled:true,view,data}`。非法 options 统一 UiShellError `UI_INVALID`（cause 保留 ViewApiError）。
- registerContribution 支持后续 Client Adapter 插件注册内存贡献（kebab-case id 唯一、view 必须是 View API 视图、switch 必须已登记；失败不污染）。注册结果 enabled 跟 master/声明开关。

## 2. 测试与覆盖率

- 全仓 **654/654 pass**（K6 622 → 654，新增 32 = K7a 初始 contracts 1、view-api 4、ui-shell 3、对抗 10、ui-shell 对抗 8、K7 包边界 6）。
- K7a 包内 31/31 连续三轮一致（基线 7 + 对抗 24）；全仓 654/654。
- 覆盖率：`view-api.js` 100% 行 / 89.51% 分支 / 100% 函数；`ui-shell.js` 100% / 98.70% / 100%；全仓 94.62% 行 / 92.48% 分支。
- 对抗覆盖：8 DTO 键/形状/顺序/limit；全 state 与原型名 typeId/state；theme 哨兵；只读+篡改不回流+全表只读；input getter 只读一次；开关逐 workbench/master 关闭零 viewApi 调用；贡献注册 16 类非法输入；真实 npm pack 两包并解包 smoke；workspace/lock/node_modules/contracts/K7_CONTRACTS。

## 3. 确认缺陷与修复

- **原型键查表**（红队+对抗确认）：`SHAPE/TYPE_LABEL/PENDING_STATES/SKILL_ACTIONS` 用普通对象下标，`constructor`/`__proto__` 可命中原型；导致 shape/label 非字符串、inbox/skillManager TypeError。已全改 `Map.get`；未知 typeId → sphere/label=typeId，未知 state → actions=[]，inbox 不抛。
- **theme 哨兵碰撞**（对抗确认）：真实 theme `__uncategorized__` 与 null 主题合并 themeId/byTheme。themeId 改 `sha256(JSON.stringify(theme))`；overview.byTheme 中 null 用 `__uncategorized__`，真实主题落在保留域时加 `theme:` 转义；null 主题 label Uncategorized。
- **ui-shell invalid options 错误码**（红队确认）：enabled view 的 VIEW_INVALID 原来直接逃逸；现映射 `UiShellError UI_INVALID`（details.cause=ViewApiError），非 VIEW_INVALID provider 错误保持原样。
- 主动加固并锁定：overview byType/byState/byTheme 用 defineProperty 支持 `__proto__` 等 own 键；inbox/skillManager actions 每次新数组（改 DTO 不污染常量）。
- 红队复验 D1/D2/theme 全过；对抗测试原 [DEFECT] 已改 [REGRESSION] 并绿。

## 4. 观察与未做（K7b 必须补）

- **未做**：真实 Canvas/SVG/HTML 渲染、颜色跟主题、形状绘制、labels 默认不 fillText、星轨环绕/3D 分层透视、motion/breathing/stardust/layers/relations 的实际开关效果、交互面板（沉淀台复核、技能 CRUD/启停、控制台设开关、运行轨迹操作）、命令 API、Client Adapter contribution 挂载与 DSH 实机 UI。当前 ui-shell 只有 manifest + view 分发，不是完整 UI。
- 观察：excerpt 最多 240 code unit + `…`；title 取 text 首行（可能空）；registerContribution id 正则宽松（a-、a--b 可过）；无参 new ViewApi()/new UiShell() 抛解构 TypeError 而非自有错误；disabled getView 先返回不校验 options；options 用可枚举 spread（非枚举/Symbol 忽略）；runtimeTrace provider 对象可能共享但真实 kernel 不回写；runs 同 startedAt 按 id 升序；bootstrap.switchManifest 内层未冻结（每次 fresh snapshot，不持久）；纯空白 theme 归 null。
- 未做成真实 UI，不把 K7a 记为 v5-ui done；下一步 K7b。
