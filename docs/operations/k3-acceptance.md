# K3 治理底座验收记录

- 日期：2026-12-22。
- 依据：`docs/plans/2026-12-22-k3-governance.md`、`docs/plans/2026-12-22-v5-delivery-roadmap.md`。
- 状态：**K3 已完成，待用户评审；未安装、未发版、未推送、未碰真实数据。整个 v5 目标仍 active，继续下一阶段。**
- 起点：K2 @ `4b3f2b4`（251 条）；计划 `c167f65`；K3 基线 `94663c8`；最终修复与文档见后续提交。

## 1. 交付

- `packages/system/feature-switch-hub`（engram-feature-switch-hub 0.1.0-k3.0）：持久化 `feature_switch_overrides`（迁移 v3）、默认/覆盖/依赖级联有效值、`snapshot()`、`onChange()`、`SWITCH_CONFLICT` 冲突与同定义幂等注册。
- `packages/system/governance`（engram-governance 0.1.0-k3.0）：迁移 v4，5 张表 `governance_sources` / `evidence` / `reviews` / `feedback` / `runs`；来源、证据（独立键/立场）、复核、反馈、运行生命周期 API。
- `contracts` 加 `FEATURE_SWITCH_HUB_CONTRACT`、`GOVERNANCE_CONTRACT`、方法清单与 `K3_CONTRACTS`；K1/K2 原值保持。
- 迁移账本已登记 v3 `feature-switch-v0` / v4 `governance-v0`；K3 新包只有本地内部依赖、MIT/LICENSE/README、无第三方包。
- 全局序列：1 gam-core、2 write-gate、3 feature-switch、4 governance；`schema_migrations` 一致。

## 2. 测试与覆盖率

- 起始 251。新增：hub 基础 6 + governance 基础 8 = 14；contracts 的 K3 描述符断言 1；独立对抗 30（hub 9、governance 13、K3 包边界 8）；共 45。
- **全量 296/296 pass**（npm test，最后在文档与修复落盘后重跑）。
- 新模块行覆盖：`feature-switch-hub/src/hub.js` 97.5%、`governance/src/governance.js` 99.45%，其余 index/plugin 100%；全仓 92.38% 行 / 91.10% 分支。
- 对抗覆盖：hub 幂等/冲突/依赖菱形+深链/持久化+未知 override/原型键/事件隔离/依赖重挂后 owner 重注册；governance BlobRef 原型与状态 getter/toJSON、外键、重复 ID、触发器回滚、过滤枚举、运行只能完成一次、重开、跨连接并发、真实 `npm pack` 与根 lock。

## 3. 审查发现与修复

- **S1 依赖重挂后 owner 重复 register 失败**：K0 manifest 留在 kernel，sqliteStore/hub 重挂后 owner 再 apply 调 `hub.register` 会得到 FEATURE_SWITCH_DUPLICATE。修复：hub.register 先调用 manifest 校验；若是重复且定义完全一致则幂等返回既有条目、不发事件，定义不同抛 `FeatureSwitchError('SWITCH_CONFLICT')`；无效定义仍走 K0 错误。已加依赖重挂回归。
- **C1 BlobRef 校验值与存值可以不一致**：`contentRef` 若有原型 getter、非枚举 toJSON 或状态 getter，原 `validateBlobRef(raw)` 与 `JSON.stringify(raw)` 可能看到不同字段。修复：先拒绝额外自有字段，再把 algorithm/digest/size 各读一次形成 snapshot，用同一个 snapshot 校验并序列化；缺省/原型/状态 getter/toJSON 的回归均转绿。
- **S2 listEvidence 非法 stance 静默返回空**：now `GOVERNANCE_INVALID`，与 review/feedback/runs 一致。`stance:null` 不再默认 supports。
- **S3 构造器 duck-typing 漏检**：hub 构造校验 manifest.has；hub store 校验 all；governance 构造校验 get/run；缺方法抛相应类型错误。
- **稀疏 dependsOn 可能绕过校验**：幂等路径已先经 manifest，`new Array(1)` 等无效 dependsOn 仍 `FEATURE_SWITCH_INVALID`。
- **文档缺口**：K3 迁移 ledger 与根 README 已补；K3 包边界测试由 `[DEFECT]` 转 `[REGRESSION]`。
- **R1 状态 getter 重读**：governance 各写入方法改为先把使用字段读一次入局部（contentRef 先读一次 rawRef 再快照），校验/查询/插入读同一份值，状态 getter 不再改落库值或泄漏裸错误；补回归。
- **R2 dependsOn.every 可被数组自有 every 遮蔽**：sameSwitchDefinition 改为索引循环，并保证先经 manifest 校验；`new Array(1)` 稀疏依赖等仍 `FEATURE_SWITCH_INVALID`；补回归。
- 红队复验：C1/C2/S1/S2/S3 与 R1/R2 均已修，复跑 296/296 通过。

## 4. 明确边界

- Hub 不负责定义功能清单、不渲染 UI、不执行具体功能；功能拥有者必须登记 switch，并在入口用 `isEnabled` 做整条路径开关。`register` 的幂等语义旨在让依赖重挂不炸，不是热升级不同定义；改定义应新 id 或走迁移。
- 覆盖缓存按 hub 实例；多个 hub/连接同库时不会互相推送，需重建或重新 `snapshot()`。`onChange` 只发发生自身变更的 id；依赖导致下游 effective 改变不单独发事件，UI 应重取 snapshot。
- `governance` 的“append-only”是 API 层（无 update/delete 方法），SQLite 未使用触发器禁止直接 SQL 改写；它也不执行证据门槛/提升状态，留给 K4 领域包。
- metadata/cursor 做 JSON 序列化；JSON.stringify 会静默丢弃对象里的 symbol/function/undefined 属性，未额外报错。`finishRun` 允许 succeeded 带 error 字段，契约未要求禁止。
- 未做领域包、检索、索引、披露、睡后整理、UI、适配器（后续里程碑）。

## 5. 复跑

```powershell
npm test
node --test --experimental-test-coverage "packages/**/*.test.js"
npm ls --all
```
