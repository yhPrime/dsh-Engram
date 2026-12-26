# Changelog · Engram v5（开发线）

本文件只记录当前 `v5/main` 开发树的选择性变更，不表示已经发布。旧 `main`/`dev`、旧标签与 `.release/` 属于归档历史，不在本文件追记。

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
