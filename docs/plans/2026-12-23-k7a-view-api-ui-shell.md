# K7a 实施计划：view-api 与 ui-shell 基础（K7 前半）

- 日期：2026-12-23；状态：K7a 已执行（view-api/ui-shell 基础完成；验收见 `docs/operations/k7a-view-api-ui-shell-acceptance.md`）。起点 v5/main `75da5ca`，622/622；最终 654/654。K7b 渲染/命令仍待办。
- 范围：只读 View API + UI 贡献注册表/开关 Manifest/视图分发；实际画布渲染、DOM/交互面板与 Client Adapter 接入留 K7b/K8。

## 1. view-api

- 新包 `packages/system/view-api`（engram-view-api 0.1.0-k7.0），契约 `engram.view.api`，8 方法：`overview,starMap,knowledgeTree,inbox,skillManager,runtimeTrace,controls,getView`。
- 只读：只注入 `gamGraph, governance, featureSwitches`（不注入 sqliteStore；不写图/治理/表）；返回的 view model 为构造 DTO。
- starMap: root(正二十面体) + themes(正十二面体，按 theme 非空/未分类) + nodes(记忆 octahedron/经验 cube/技能 icosahedron) + edges + counts；不携带正文。knowledgeTree: theme→type 的节点计数/标题树。
- inbox: 待复核 candidate/verified 经验/draft 技能等可行动待办（含 id/type/state/title/theme/可选摘要/actions）；skillManager: skill.entry 列表（name/description/state/tags/revHash/files）；runtimeTrace: governance runs 最近 N + outbox 最近 N（只读）；controls: featureSwitches.snapshot() + enabled/disabled 摘要；overview: 类型/状态/主题计数。
- DTO 标题来源：memory/experience.title or text prefix; skill.name; theme fallback '未分类' 仅用于展示。所有方法接受 plain options (limit等) 校验；无 mutate。

## 2. ui-shell 基础

- 新包 `packages/ui/ui-shell`（engram-ui-shell 0.1.0-k7.0），契约 `engram.ui.shell`，方法 `bootstrap,getView,listContributions,registerContribution`（4）。服务 uiShell；注入 viewApi,featureSwitches。
- 注册 master `ui.shell` + 6 workbench 开关 `ui.star-map,ui.knowledge-tree,ui.inbox,ui.skill-manager,ui.runtime-trace,ui.controls`（依赖 ui.shell）。star-map 额外前端开关 `ui.star-map.labels`(default false) / layers/relations/motion/breathing/stardust(default true)，依赖 ui.star-map。
- bootstrap() -> {enabled,version,contributions,switchManifest}；getView(name,options) 先检查 ui.shell + 对应 switch，disabled -> {enabled:false,view,data:null}；enabled -> {enabled:true,view,data}（data 来自 viewApi.getView）。listContributions 返回六个内置贡献描述（id,title,view,switchId）带 enabled；registerContribution 供后续 Client Adapter 注册（id 唯一、字段验证；不能越过 switch）。
- 本步不含 DOM/Canvas/真实客户端；贡献只是声明+已过滤的元数据，渲染函数/开关真实绘制留 K7b。前端开关通过 switchManifest 暴露（含其他域功能的完整 hub snapshot）；后端 shell 在调用 viewApi 前执行开关关闭。

## 3. 验收

- view-api 只读（调用前后图/治理计数一致）、8 视图形状/排序/limit/状态过滤/无正文泄漏（starMap/knowledgeTree/inbox 摘要限制按需）、空库、非法选项。
- ui-shell：master/6 workbench/6 star switch 注册个数/依赖/默认；off 时不调 viewApi 返回 disabled；bootstrap 可见完整 manifest；贡献注册唯一/开关过滤/未知视图错误；getter 首读快照；重挂/幂等注册；真实 npm pack/包边界/contracts/K7_CONTRACTS。
- 无新迁移；全量 622→新计数；独立对抗+红队+文档。
