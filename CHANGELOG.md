# Changelog · Engram v5（开发线）

本文件只记录当前 `v5/main` 开发树的选择性变更，不表示已经发布。旧 `main`/`dev`、旧标签与 `.release/` 属于归档历史，不在本文件追记。

## 2026-12-27 — 迁移适配

- **迁移适配**：测试硬编码旧机临时目录改为 `os.tmpdir()`（commit `5b950ec`，全量 1228/1228）。

## [Unreleased] — 开发态，未指定发布版本/日期

> M6-4 发布硬化裁定：保持 dev／私有工作区，版本号不升，不 tag/push/publish。以下为已签收提交的变更摘要；逐项验证边界、延后的代码级 P2 与接受为文档声明的契约缺口，见 [release-known-gaps.md](docs/operations/release-known-gaps.md) 与 [M6-4 发布硬化记录](docs/operations/m6-4-release-hardening.md)。

### Added

- 自持内核 `engram-kernel`、公共契约、SQLite 内容仓、GAM 图谱、write-gate、治理与功能开关底座。
- Memory/Experience/Skill 三个领域包；本地 embedding、索引、渐进披露、睡后整理、View API/UI Shell、Command API、Server/Client 适配器与 `dsh-engram` 宿主壳。
- 自动生产与治理：捕获→候选→阈值路由/冷整理→持久后台任务（M2–M5）；索引自动同步与默认 21 插件装配（`sleep-runtime` 只保留显式 opt-in）。
- 请求级语义卡与 token 账本：语义观察/规划、跨会话检索过滤、shadow 校准与 gap 元数据；显式 opt-in 的 `preflight-conservative-v1` 对 signed-ref 形文本按 `ceil(raw×13/10)` 估算（未校准，并非安全上界或 provider 账单）。
- M6-3 宿主集成：生产 `agent/pre-step` 用真实用户观察后调用 `semanticCard`，仅 `ok + injected` 且绑定稳定消息 ID 后追加；`engram_read` 消费 out-of-band `exec.agent → WeakMap` 审计上下文；新增 `bindSemanticCardMessages`、`recordSemanticCardDelivered`、`recordSemanticCardAdopted`、`semanticLifecycleStatus` 内存元数据。
- 发布文档：根 [CHANGELOG](CHANGELOG.md)、[已知缺口与 P2 台账](docs/operations/release-known-gaps.md)、[M6-4 发布硬化记录](docs/operations/m6-4-release-hardening.md)。

### Changed

- 宿主自动披露由 legacy `serverAdapter.propose(query)` pre-step 切换为 semantic-card-only；显式 `propose/read` 服务 API 保留，但自动注入不再双路或绕过账本。
- 默认工具面随能力装配：默认 21-plugin runtime 暴露召回/反馈与维护工具，无 `sleepRuntime` 时不伪造 sleep；M2c 的显式记忆/纠正/遗忘走 graph-organize 证据/审计管线。
- 对外集成说明同步当前 25 个 workspace 包、默认 21 插件、已提交里程碑与私有开发态边界；带日期的历史验收数字保持为历史快照。

### Fixed

- M2–M5 各批次已签收修复：索引/图一致性、幂等与游标、证据/去重、自动生产的阈值/持久化/后台任务租约与重试、consumers 收尾、外部技能只读披露/生命周期；其中 M5-3a 的五个 P2 经后续独立复核关闭。
- M6 后续修复与澄清：query-planner 保守边界；保守 tokenizer 仅显式 profile 生效、默认 raw 与注入真实 counter 不变；M6-3 真实 fail-closed 观察/计费/元数据；文档修正 retry、≈29% 分母、prototype 冻结与旧 README 的矛盾。

### Security / Privacy

- 私有数据默认留在显式 `dataRoot`；账本/生命周期元数据只保存标识、计数与阶段标志，不存 prompt 正文或签名 refs，不写 SQLite/GAM/content，不跨重启。
- 模型/工具参数不能选择审计上下文 scope；未知 audit 字段 fail closed。`adopted` 只是 `llm/stream` 主循环请求入口观察，不是模型采用、provider 回执或账单。
- 不打包 license 未声明的 tokenizer 资产；kernel 的第三方内嵌 provenance/许可见包内说明。

### Documentation / Release hardening（M6-4）

- 当前面 README/项目信息对齐实测基线；M6-3 旧 README 段标历史并同步旧 arity/default 描述；三处措辞精确化（retry 不可恢复边界、相对 preflight 的 ≈29% 分母、prototype 不是冻结对象）。
- 缺 `auto-production`/`graph-organize`/`background-jobs` 的公开 contracts 行、disclosure contract 仍 1.0.0/六方法、以及旧 prototype 未 `Object.freeze`：均接受为文档声明，不新增代码/版本变更。
- 代码级 P2 完整登记为延后项（见台账）；版本/发布物边界保持现状。S4 只是隔离脚本化 adapter 的实宿主证据；真实 provider/model/UI（S5）及若干科学的/跨平台边界继续 **UNPROVEN**。

### Compatibility notes

- 根 `version: 0.0.0`（private）；版本不升、保持现状：25 个 workspace 包为 22 个 `0.1.0-k*` ＋ 3 个 `0.1.0-m*`；`package.json` 与 lockfile 未改（lockfile 版本/license 25/25、显式 name 23/25，另两项由 workspace 路径隐含）。默认预算常量、已有导出门面、K8a 11 原型成员名、K5b 六原型成员名不变。
- 这是私有工作区开发线，不提供旧 0.x 数据/存储布局迁移；当前不承诺 npm 可安装发布物、GitHub Release 或跨平台二进制。

### M7 — 规则包拆分、记忆瘦身与按需规则召回

#### Added

- **S1 规则包本体**（`2cf6d78`、`67d7848`）：新增私有 workspace 包 `engram-rule-pack`、类型 `rule.directive@1`（`draft/active/superseded/retired`，归属 `rule-pack`）、`rule-gate-v1`、纯认领提取器 `rule-claim-extractor` 与来源/去重证据；识别采用两级制：无争议的明确规则自动 active，先有明确归属与强义务、后出现条件内容的规则只产生带 `data.conditional:true` 的候选并落 `draft/conditional-review`，否认/报道/猜测/问句与外框条件不产出候选。`engram-contracts` 新增 `RULE_PACK_CONTRACT`、`RULE_PACK_METHODS` 并追加到 `K4_CONTRACTS` 末尾；根 lockfile 链接新包。
- **S2a 后端召回应答**（`cc64ece`、`a4189bf`）：默认运行时挂载 `rule-pack`，服务/装配清单 21→22，`kind=rule` 路由到 live `rulePack.assessGate`；disclosure 支持 `rule.directive` 的 T1 摘要／T2 元数据／T3 原文，T2 只计 active 且可用规则；index 将规则纳入 FTS 与向量投影，不索引 `conditional` 旗标。缺规则包或 provider 失败保持 fail-closed，无 T0 常驻注入。
- **S4 隔离迁移工具**（`4aad5e6`）：新增 `scripts/m7-rule-migration.mjs`（`--run`／dry-run），从 memory `kind=rule` 素材经 `rulePack.claim`、gate、organizer 创建新规则户口并退役旧 memory（`migrated-to-rule-pack`），保留来源证据、审计与幂等复跑；在真实库一次性原始快照上实测零目标 no-op，在隔离的 S3 重放 executed 副本上验证 8 条规则去向（4 L1 active、1 L2 draft 待复核、3 weak 无候选）并做合成副本验证。真实库未被写入。

#### Changed

- **S5 记忆包瘦身**（`465d5fc`）：`memory.fact@1` 只存事实与偏好，`data.kind` 枚举/校验收窄为 `fact|preference`，移除 rule/procedure 及 rule 激活分支；记忆 gate 仅对明确偏好给 `explicit-remember-preference` active，rule/procedure 写入被 schema/gate 拒绝并保持零写入。旧记忆记录仍可只读追溯。
- **m4-replay 仅产出素材**：规则词法识别保留在分类与报告的 `ruleMaterials` 提示中，不再把 `data.kind='rule'` 写入候选数据；带规则特征的旧素材不会获得新规则资格，记忆门按新 schema 拒绝 rule/procedure 写入，相应候选保持 dormant。真实 151 素材的重新重放尚未执行。
- **S3b 上下文丢失感知召回**（`07c46ab`）：宿主 `compaction/end` 成功后按 `session.id` 推进上下文 epoch；同一 epoch 内同一用户消息不重复注入，压缩后允许新 epoch 重新按预算收费注入，重复失败事件不推进。
- **S6 功能最小接入与本批文档**：`rule.directive` 在 DSH 客户端的星图图例、知识树筛选和待复核列表显示「规则」标签与独立天平字形；规则草稿在沉淀台以 `rule.activate`／`rule.retire` 复核，启用必须提供审核人，命令 API 目录 18→20，view-api DTO 给出规则标签、形状与详情字段；不引入新几何／层色设计。根 README、memory/rule/experience/skill、dsh-engram、server-adapter、client-adapter 共八份 README 改为产品介绍（历史/证据归 `docs/operations/` 与本 CHANGELOG）；`disclosure-gate`、`index-engine`、`graph-organize`、`auto-production`、`background-jobs`、`gam-graph`、`view-api`、`command-api`、`engram-kernel`、`engram-contracts`、`ui-shell` 共十一份内部 README 完成轻量去日志：删除阶段/进度/测试分母/修复记录与未跟进事项，保留技术契约、方法签名、配置与边界，不重写不加图。`view-api` README 同步规则类型/状态。视觉改版仍未做；真实库迁移、真实 151 重放、发布与 GitHub 远端不变。

#### Fixed

- 规则认领误收与误杀收敛：以句级否认优先、同句主谓判定和 L1/L2 分级替代宽松关键词与整句否决；新增规则包语义回归语料（回放的已审 43 条与独立普通语言 49 条，覆盖分类、候选、直接 gate 与真实 organizer 持久四层），修复显式条件内容被错误丢弃、弱句被误激活及门禁过宽问题。
- 规则包新增静态包边界守护：manifest/本地依赖/README、相对与内建导入白名单、禁止动态 import/require/网络逃逸，并固定导出的契约面。

#### Verification notes

- S2a 的受影响包组、S3b 的宿主/适配器组、S4 的隔离迁移两遍幂等与验证清单、S5 的 memory/replay/index/graph 回归及其变异臂，以及 S6 UI/文档断言的具体分母与边界见 `docs/operations/` 与 `docs/plans/2026-12-26-m7-package-responsibility.md`。未在真实 profile 执行生产迁移或发布。

### 召回链缺口修复（k10、k11，2026-12-27）

- **k10 自动转正调度缺失**（修复计划批准，实施中）：候选入表后无任何自动 organize 调度，真实库 `memory.fact` 判定记录 0 条（断链 A）；修复计划已批准并进入实施，完成与签收证据另记，完成前不记为已修复。登记见 [release-known-gaps.md](docs/operations/release-known-gaps.md) §9（DEF-17）。
- **k11 L0 采集范围不全**（修复计划批准，实施中）：`agent/pre-step` 只采最后一条用户消息，会话完成源只留 `user`/`assistant` 两类（截断 24 条），工具调用/结果/命令/任务状态无采集入口；修复计划已批准并进入实施，完成与签收证据另记，完成前不记为已修复。登记见 [release-known-gaps.md](docs/operations/release-known-gaps.md) §9（DEF-18）。

### 断链 D 修复（k12，2026-12-27）

- **k12 legacy 候选导入**：新增 auto-production enqueueLegacyCandidate 幂等导入器与 graph-organize legacy-adopt 后台任务（60s、每轮 200 条），把 gam_nodes 中 2007 条历史候选回填进自动判定队列；两新开关 graph-organize.legacy-adopt / graph-organize.legacy-retire-source（默认关）；legacy 文本 canonicalKey 去重、provenance 从 engram_sleep_items 恢复（2007/2007 可回溯）；判定核心零改动，规则候选仍 draft-only；retire 阶段每轮上限 500。独立复核 P0=0/P1=0，根测试 1831/1831，副本回放 2007 全量消化（2005 dormant+2 duplicate）。

