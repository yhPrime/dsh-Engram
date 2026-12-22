# K2 GAM 图核心验收记录

- 日期：2026-12-22
- 依据：`docs/plans/2026-12-22-k2-gam-core.md`、`docs/architecture/blueprint-v5.md` §1、§3、§6、§11。
- 状态：**K2 已完成，待用户评审；未安装、未发版、未推送，未接触真实 DSH 数据。**
- 起点：`v5/main` @ `0e29523`（K1 验收）。计划 `d602f76`；实现 `451463f`；红队修复与 42 条对抗测试 `9131f52`；文档提交见 `git log`。

## 1. 交付

- `packages/contracts`：新增 `SCHEMA_REGISTRY_CONTRACT`、`GAM_GRAPH_CONTRACT`、`WRITE_GATE_CONTRACT`、三个方法清单与 `K2_CONTRACTS`；K1 的值不变。
- `packages/system/schema-registry`：运行时的类型注册表，按 `(typeId, schemaVersion)` 存不可变定义，含 JSON Schema 子集校验、states / initialState / transitions。
- `packages/system/gam-graph`：SQLite 表 `gam_nodes`、`gam_node_revisions`、`gam_edges`、`gam_outbox`；节点 head = 最新 revision；只追加 revision；边按 `(from,relation,to)` 去重；写与 outbox 同事务。
- `packages/system/write-gate`：唯一受支持写入口；4 种命令（`node.create`、`node.revise`、`node.transition`、`edge.create`），schema/初始态/迁移/expectedRevision 校验，`commandId` 请求哈希幂等与冲突检测，原子回滚。
- `docs/architecture/migration-ledger.md`：全局迁移 v1 `gam-core-v0`（gam-graph）、v2 `write-gate-v0`（write-gate）已应用。
- 三个新包均 0.1.0-k2.0、包内 MIT LICENSE、README、allowlist files；仅本地 workspace 依赖（三者均依赖 `engram-contracts`，graph 另依赖 `engram-sqlite-store`，write-gate 另依赖两个 K2 包）；无第三方包。

## 2. 测试与覆盖率

- 基线：K0 124 + K1 61 = 185/185。
- K2 由 23 条基础用例（schema 5、graph 9、gate 9）+ 42 条独立对抗用例（schema 12、graph 12、gate 12、包边界 6）+ 1 条 contracts 的 K2 描述符断言组成。
- **全量 `npm test`：251 tests / 251 pass / 0 fail**（Node 24.22.0；最后在全部文档/测试落盘后重跑确认）。
- 覆盖率（`node --test --experimental-test-coverage "packages/**/*.test.js"`，全仓 91.53% 行 / 91.45% 分支）：
  - gam-graph `graph.js` 100% 行 / 98.83% 分支；plugin、index 100%。
  - schema-registry `registry.js`、`validate.js` 100% 行 / 100% 分支；plugin、index 100%。
  - write-gate `gate.js` 100% 行 / 98.48% 分支；plugin、index 100%。

红队探针还实际用 Worker Threads + 两个 SQLite 连接验证：同 commandId 同请求双提交只产生 1 个 node / 1 条 write_commands / 1 条 outbox；同 id 不同 data 一成功一 `WRITE_COMMAND_ID_CONFLICT`；两个并发 revise 读到的 expectedRevision=1 一个成功一个冲突、无丢更新。
独立包边界测试用真实 `npm pack --json --ignore-scripts` 逐文件比对字节/shasum/integrity/unpackedSize，解包后导入三个包并跑通写入闭环；无第三方或 node_modules 混入。

## 3. 对抗发现与处理

- **F1（低）原型名 state**：`transitions` 用普通对象赋值会让 `__proto__` 丢键，write-gate 直接点取会把 `constructor` 等读成原型成员并抛 TypeError。修复：registry 用 `Object.fromEntries` 建自有键，write-gate 用 `hasOwnProperty` 取迁移表；未声明迁移抛 `WRITE_TRANSITION_DENIED`，已声明 `constructor`/`__proto__` 迁移可正常执行。
- **F2/F4（低）schema 畸形输入泄漏内部错误**：循环 schema、6000 层 schema、Date/Map/typed array/function/uint8 等非 JSON 值曾抛 RangeError/DataCloneError/TypeError 或冻结后仍可改内部槽。修复：`assertJsonOnly` 递归检查纯 JSON、循环、稀疏数组、深度（JSON 值树 100 层），再 JSON clone + deepFreeze；全部改为 `SCHEMA_INVALID`，无部分注册。共享非循环子 schema（DAG）仍可注册。
- **F3（低）commandId + 4000 层数据裸 RangeError**：写入 gate 前加 JSON 深度上限 256（容器层级），超过一律 `WRITE_DATA_INVALID`，有无 commandId 同结果；拒绝后 nodes/revisions/outbox/write_commands 零增长，失败 commandId 不占用。
- **validator 的对象约束被非 plain 对象绕过**：Date/Map/类实例曾跳过 required/properties/additionalProperties。修复：对所有非数组对象执行对象关键字；加循环数据检测；稀疏数组 hole 按项校验；`minLength`/`maxLength` 按 Unicode code point 计数（`😀` 算 1）。
- **无缺陷区（复验）**：graph SQL 全参数绑定、外键、revision 不可变、迁移幂等、outbox 顺序/去重、跨插件 dispose/reopen、rollback trigger、包边界。红队二次只读复验 F1–F4 全部已修且无新回归，全量 251/251 通过。

## 4. 边界与已知限制

- `writeGate.submit` 是唯一受支持写入口；`gamGraph` 仍暴露低层 mutator 供系统内部使用（README 明示 trusted internal API），可信进程内插件可以直接绕过——不是安全边界。
- schema-registry 是运行时内存注册表，不落 SQLite：重启/pack 卸载后需由 pack 重新注册定义；已有节点仍可按原始数据读回，但未注册 schema 的 revise/transition 会 `SCHEMA_NOT_FOUND`。
- commandId 的规范化只排序对象键；省略可选字段不等于显式默认值（省略 `state` vs `state:initialState` 会冲突），`actor`/`reason` 也进入请求哈希。`actor`/`reason` 允许空串；`commandId` 必须非空。
- schema 深度上限 100 个 JSON 值层级（`properties` 对象也算一层），数据深度上限 256 个容器层级。
- `pattern` 使用 JS RegExp，无回溯/超时护栏；仅注册受信 pack 的 pattern，ReDoS 是残留风险。
- 尚未实现来源/证据、review、feedback、run、索引消费/检索、睡眠整理、领域包、披露/注入、UI、DSH 适配器。Outbox 只写不消费（`processed_at` 由未来索引器标）；无节点/边删除或 GC。迁移版本仍是全局整数，ledger 供后续追加。
- `registry.validate(data,...)` 直接在原生 JS 值上校验时，required 以自有属性存在计数：`{text: undefined}` 会视为存在；写 gate 先做 JSON 往返，因此真实写入路径不可达。
- K1 的已知限制继续有效（raw VACUUM 被 authorizer 拒绝、blob 符号链接未防、目录 fsync 未做等）。

## 5. 复跑

```powershell
cd "C:\Users\yh\Documents\workSpace\Public AI Agent workspace\WorkDeepSeek\插件\dsh-engram"
npm test
node --test --experimental-test-coverage "packages/**/*.test.js"
npm ls --all
```
