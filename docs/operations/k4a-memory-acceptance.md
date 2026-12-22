# K4a Memory Pack 验收记录

- 日期：2026-12-22。
- 起点：v5/main `7970987`（K3 完成，296/296）；计划 `ff230a0`；基线 `8a29cdb`；修复/对抗测试 `692b84c`；文档提交见 git log。
- 状态：**Memory Pack（K4a）完成，整个 v5 目标仍 active。** Experience / Skill 域名包尚未开始。未安装、未推送、未发版。

## 1. 交付

- `packages/packs/memory`（engram-memory-pack 0.1.0-k4.0）：`memory.fact@1` 类型、7 状态机、review 驱动生命周期、supersede 边、evidence/feedback 衔接、6 个功能开关。
- `engram.memory` 契约（`MEMORY_PACK_CONTRACT` + 12 个方法清单 + `K4_CONTRACTS`），更新导出快照、workspace/lockfile 清单与 K0 根锁断言。
- 无新迁移（复用 v1–v4）；memory.fact 定义在 schema-registry 运行时登记，写路径都经 writeGate/governance/sqliteStore 事务。
- 包内 MIT LICENSE、README（字段上限/错误码/transitions/边界）、真实 `npm pack` 测试。

## 2. 测试与覆盖率

- 起始 296；新增 50：Memory Pack 基础 8、独立对抗 35、K4a 包边界 6、contracts 描述符 1。
- **全量 346/346 pass**（`npm test`，Node 24.22.0；三连跑与最终复跑一致）。
- 覆盖：记忆核心 `memory-pack.js` 100% 行 / 87.10% 分支 / 100% 函数；全仓 92.82% 行 / 91.01% 分支。
- 对抗覆盖：schema 全边界与非法字段、7 状态×7 操作矩阵（49 个组合）、expectedRevision、reviewer 必填、review+transition 与 supersede 边失败回滚、开关矩阵、6 个依赖逐重挂+插件自重挂、状态 getter 首读快照、list @1 过滤、已有冲突 schema 拒绝、真实 npm pack 解包后全生命周期。

## 3. 审查发现与修复

- **C1（高）状态访问器重读**：`promote` 等原在事务里重读 `input.nodeId`/`reviewer`，能让 review 记给 A、状态迁移 B，或让 evidence 绕过 memory 类型校验写到别的节点。修复：所有 MemoryPack 写入口先 `input = { ...input }` 一次快照（capture 同样）；校验、review、transition、edge、evidence、feedback 全用同一快照；补首读快照回归。
- **S2（低）list 未按 schemaVersion 过滤**：注册 v2 后 list 混入 v2，且 theme 过滤会读取 null。修复：list 只留 `schemaVersion===1`；get 仍对非 v1 抛 MEMORY_WRONG_TYPE。
- **S3（中低）已有定义被无条件信任**：其他插件先注册不同定义时，capture 可能直接 active。修复：`registerMemoryDefinition` 用 `isDeepStrictEqual` 对比 canonical 定义；不一致抛 `MEMORY_SCHEMA_CONFLICT` 并使插件失败、不提供 service。
- **文档/错误码**：plan 移除未实现的 `MEMORY_REVIEW_DENIED`，README 补字段上限、`relation=superseded-by`、byNodeId 仅 memory.fact@1、`MEMORY_SCHEMA_CONFLICT`。
- **S1（设计边界）**：直接 `writeGate.submit` 仍能绕过 reviewer/feature switch/supersede 边；它是 trusted lower-level，产品代码须用 `memoryPack` 方法。已在 README 明示，接受为边界而非本次修复；后续接口/策略层若需要可再收紧。
- 红队复验 C1/S2/S3 已修且合法输入无误伤，S1 接受为该边界；确认无新回归，346/346。

## 4. 边界与限制

- 本包无自动抽取、睡眠候选、检索、披露、冲突解决阈值、自动过期调度或 UI；不影响 K1/K2/K3 的既有边界。
- `reviewer` 是调用方提供的字符串，不认证身份（进程内可信插件架构，不是安全沙箱）。
- 共享字段集合允许某些迁移方法携带并忽略 `byNodeId`/`reviewer` 等无关字段（未列违规）；`list({state:'bogus'})` 返回空而不报错；纯空白 text 按 minLength 1 接受。均在现有契约内。
- 记忆 `text` 上限 4000，title/theme 120，tag 40，scope 160，tags ≤16，confidence 0..1；kind 枚举 fact/preference/rule/procedure。
- 下一块：Experience Pack，再 Skill Pack；之后 K5 检索/披露等按 v5-delivery-roadmap。
