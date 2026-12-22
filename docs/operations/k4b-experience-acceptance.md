# K4b Experience Pack 验收记录

- 日期：2026-12-22。
- 起点：`e382909`（K4a Memory 完成，346/346）；计划 `9ff5493`；基线 `d064954`；最终验收文档见 git log。
- 状态：**Experience Pack（K4b）完成；整个 v5 目标仍 active。** Skill Pack 未开始。未安装、未推送、未发版。

## 1. 交付

- `packages/packs/experience`（engram-experience-pack 0.1.0-k4.0）：`experience.lesson@1` 类型、7 状态生命周期、独立 supports≥2 与真实 helped/hurt≥1 门槛、feedback 弱化、supersede 边、6 个功能开关。
- `engram.experience` 契约（`EXPERIENCE_PACK_CONTRACT` + 12 方法清单）；`K4_CONTRACTS` 更新为 [memory, experience]。
- README 明示字段上限、门槛、条件化弱化、直接 writeGate/governance 的 trusted lower-level 边界。
- 无新迁移；所有写入复用 writeGate/governance/sqliteStore 事务。包边界：MIT/LICENSE、allowlist、真实 npm pack、根 lockfile。

## 2. 测试与覆盖率

- 起始 346；新增 58：Experience 基础 8、独立对抗 44、K4b 包边界 6；K4 契约既有测试更新（未新增数量）。
- **全量 404/404 pass**（`npm test`，三连跑与最终复跑一致）。
- `experience-pack.js` 100% 行 / 90.08% 分支 / 100% 函数；全仓 93.12% 行 / 90.99% 分支。
- 对抗覆盖：schema 边界、7 状态×7 操作、7 状态×3 outcome、verify 门槛矩阵（中性不计）、触发回滚、supersede 全失败路径、expectedRevision、状态 getter 首读快照、开关级联、6 个依赖重挂、版本列表、真实 npm pack 解包生命周期。
- 红队独立探针 52+63+88+27+12+1 项；无 confirmed defect。

## 3. 审查结论与边界

- **无确认产品缺陷**：红队与对抗子代理均未在基线 d064954 找到违反契约的缺陷。
- 既定语义：`recordOutcome` 对 active+hurt 自动 weakens 只有在 `experience.lifecycle` 开启时发生；lifecycle 关闭时仍记 feedback、不迁移（README 与 plan 已对齐）。
- `experience.lifecycle` 关闭时 `recordOutcome` 仍可用（feedback 属 experience.feedback 开关）；重开不追溯弱化。
- 独立证据由调用方声明 `independenceKey`，同 source 两条不同 key 可满足门槛（按计划口径）；candidate 阶段记录的非 neutral feedback 也计入 outcome 门槛。信任进程内 pack 的声明。
- 直接 `writeGate.submit` 或 `governance` 写接口是 trusted lower-level，可绕过 pack 的开关注入与门槛/自动弱化；产品代码须走 `experiencePack` 方法。
- 部分读/反馈方法（`recordOutcome`、`attachEvidence`、`list`）不拒绝未知字段，未列入契约；`recordOutcome` 会忽略传入的 expectedRevision（它按当前 head 写 feedback，不迁移除非 active+hurt）。
- 冲突 schema 时插件失败、无 service、不改既有定义；六开关可能已留在 kernel manifest（重挂可复用，无安全问题）。
- 暂未实现：自动抽取/候选生成、检索披露、UI、Skill。

## 4. 复跑

```powershell
npm test
node --test --experimental-test-coverage "packages/**/*.test.js"
```
