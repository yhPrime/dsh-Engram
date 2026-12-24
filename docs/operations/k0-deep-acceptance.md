# engram-kernel K0 深度验收回合

- 日期：2026-12-22
- 起点：`v5/main` @ `ffb428b`（初验 24/24 通过）
- 范围：仅 K0 自持内核的非 UI 验收；不覆盖存储、适配器、领域包、UI 或 DSH 运行态。
- 方法：四路子代理分工做对抗测试与只读红队；lead 归因修源码、让原代理复验并补边界；共两轮修复与三轮回跑。

## 1. 结果

| 阶段 | 测试 | 结果 |
|---|---:|---|
| 初验基线 | 24 | 24 pass / 0 fail |
| 第一轮对抗后（未修） | 102 | 89 pass / 13 fail |
| 第一轮修复后 | 102 | 102 pass / 0 fail |
| 复验补充边界后（最终，含 v3 optional 依赖/等待上限，2026-12-24） | **141** | **141 pass / 0 fail** |

最终测试文件：

| 文件 | 数量 | 作用 |
|---|---:|---|
| 原 5 套 `capability/contracts/switch-manifest/import-boundary/kernel-lifecycle` | 25 | 原基线（新增默认 30 秒超时 1 条） |
| `test/kernel-adversarial.test.js` | 45 | 生命周期/DI/并发/超时/取消/错误/时间戳 |
| `test/governance-adversarial.test.js` | 35 | 固定种子状态机、能力槽、契约、开关清单、审计 |
| `test/package-boundary.test.js` | 19 | 导出、导入边界、npm pack、许可/来源、可移植性 |
| `test/kernel-dependencies.test.js` | 17 | 内核自建 optional 依赖、依赖等待上限、`unavailable/missing-dependency` 与 superseded 恢复（v3 新增） |

## 2. 对抗验收发现了什么、怎么收口

### 高风险：生命周期与销毁

- `kernel.dispose()` 在 `starting` 插件上不会立即 abort：响应 abort 的插件会挂到超时甚至永不返回；pending 插件的 signal 也不 abort。修复：dispose 先给所有记录发 `PLUGIN_DISPOSED` abort，再等 Cordis 根卸载。
- `kernel.dispose()` 紧跟 `plugin()` 时，排队中的 `apply` 仍会启动。修复：dispose 置 `stopping`，wrapper 入口在调用 `apply` 前检查。
- 并发 `handle.dispose()` 第二次提前 resolve；`kernel.dispose()` 进行中再 `handle.dispose()` 也提前返回。修复：每个 Fiber 的卸载 Promise 记忆化，与 kernel dispose 共用同一等待。
- dispose 与慢启动 apply 竞态时，apply 返回的清理函数会因 `INACTIVE_EFFECT` 被丢弃。修复：捕获这个特定错误并显式 await returned disposer。

### 中风险：等待语义、超时与健康

- `whenReady()` 对 pending 插件立刻抛 `PLUGIN_NOT_ACTIVE`，与“等就绪”命名冲突。修复：waiters 等待真实状态变化；failed 保留原抛错身份；stopped 才报 `PLUGIN_NOT_ACTIVE`。
- 第一版 waiter 修复在多个等待者并发时形成 microtask 活锁。红队复验抓获；修复为只在状态真正变化时唤醒 waiters。并发 waiter 用子进程守护测试。
- 启动中依赖被撤: 旧 activation 的错误（超时/迟到抛错）会遗留在 health，出现 pending/active+error。修复：按 Cordis superseded epoch 语义清错，pending 的 `readyAt=null`；依赖恢复是新 activation。
- 依赖在超时后恢复可能自动再次启动；这不属于 Cordis failed 自动重试，按 superseded 口径记录（见第 5 节，需要你点头）。
- `timeoutMs > 2^31-1` 会被 Node 定时器静默钳成 1ms。修复：合法范围 `0..2147483647`，范围外挂载即 `INVALID_PLUGIN`；默认 30 秒用 mock timer 验证。
- 健康错误里的 `issues` 数组被快照/`handle.error` 共享，可反向污染内核记录。修复：错误摘要进入和退出都深拷贝。
- `startedAt/readyAt` 跨激活不刷新。修复：每次新激活更新 startedAt、清 readyAt；pending 清 readyAt，active 写当前 readyAt，stopped 保留末次值。

### 能力槽、契约、开关、审计

- 旧 lease 在 `clear()` 后同 id 重新 offer 时还能删掉新 provider。修复：lease 绑定具体 offer 条目身份。
- 空槽 `switchTo(null)` 把 null 当内部 sentinel；`switchTo(Symbol())` 的审计/错误文案转换抛 TypeError。修复：空 sentinel 只内部使用，未知 target 一律 `CAPABILITY_UNKNOWN_PROVIDER`，审计与错误文案安全字符串化。
- `capability.rejected` 保存调用方 contract 活引用；`AuditLog.append` 与 `list` 浅拷贝 expose 嵌套别名。修复：contract 快照化，AuditLog 深层结构化克隆与递归冻结，list 返回深拷贝。
- 版 `validateSwitchEntry` 放过稀疏 `dependsOn` 空洞。修复：索引存在性检查，使它归为 `FEATURE_SWITCH_INVALID` 而不是后续 unknown dependency。
- 非法 owner 会先写 offered/activated/released 再抛错。修复：owner 字段校验前置，失败不写审计/不改状态。`owner.effect()` 本身抛错仍回滚状态，但会留下 attempted offer 的审计轨迹（见限制）。
- 未知 switch / 重名 slot 无拒绝审计。修复：写 `capability.rejected`（`unknown-provider` / `duplicate-slot`），状态不动。
- 超大版本号经 Number 取整误判兼容；400 位可成 Infinity。修复：每段必须安全整数。
- `FEATURE_SWITCH_SCHEMA` 的空白字符串口径与运行时不一致，且只冻结顶层。修复：schema 对 title/owner/effect 点及 dependsOn 项加 `\\S` pattern，递归冻结；测试逐项对比 runtime/schema。
- 上一版 `normalizeConfig` 返回 Promise 时被当普通配置；rejecting 的 Promise 还产生 unhandled rejection。修复：thenable 明确 `PLUGIN_CONFIG_INVALID`，apply 不运行，并在拒绝前观察该 thenable。

### 交付/许可

- `engram-kernel` 没有自己的 LICENSE，`package.json` 没有 `license`，根 LICENSE 不在 npm pack。修复：补包内 MIT LICENSE 与 `license: MIT`；npm pack 实测 12 文件，包含 LICENSE；解包到无 node_modules 的目录仍可 import 与运行。

## 3. 自动化与覆盖

- 最终根 `npm test`：141/141，0 fail，0 skip。
- 包内 `npm test`：141/141。
- `node --test --experimental-test-coverage "packages/engram-kernel/test/*.test.js"`（自有源码，不含 vendor）：

| 模块 | 行覆盖 | 分支覆盖 |
|---|---:|---:|
| audit.js | 100% | 100% |
| capability.js | 100% | 100% |
| contract.js | 100% | 97.73% |
| kernel.js | 97.89% | 91.21% |
| switch-manifest.js | 100% | 100% |
| index.js | 100% | 100% |
| vendor/cordis-core.js（未用 API 不追 100%） | 82.66% | 76.55% |

覆盖率实测时点：2026-12-24，124→141 测试后

全仓测试还覆盖：固定种子（3 seeds × 400 步）状态机、多槽/多 owner、随机 offer/switch/release/owner unload、真实 `npm pack` 内容与解包 import、provenance/许可哈希自洽、静态导入与 API token 边界。

## 4. 可复跑命令

```powershell
cd "C:\Users\yh\Documents\workSpace\Public AI Agent workspace\WorkDeepSeek\插件\dsh-engram"
npm test
node --test --experimental-test-coverage "packages/engram-kernel/test/*.test.js"
npm ls --all
```

## 5. 已定或仍需你点头的口径

1. **启动中依赖被撤 → superseded**：实例回 `pending`、旧 error 清空、旧 signal abort；依赖重新出现会新激活。它会比“一次超时即 failed/quarantined”多启动一次，这是刻意按 Cordis superseded 口径处理。若你要“超时一律隔离”，这条需要改。
2. `whenReady()` 对缺必需依赖的实例不再无限等待：等待超过 `dependencyTimeoutMs`（默认 30,000ms，可配；`0`/`null` 关闭上限）后实例进入 `unavailable/missing-dependency`，`whenReady()`/`await handle` 会以记录的 `KernelError`（`DEPENDENCY_TIMEOUT`）拒绝；依赖恢复后按 superseded 口径自动重激活。不想等就看 `handle.state`、`handle.reason` 或 dispose。
3. `kernel.dispose()`/`handle.dispose()` 只能取消**响应 signal** 的插件；忽略 abort 且永不 settle 的 apply 会一直等（有 timeout 时最多等到超时）。
4. `value` 按引用；`metadata` 浅拷贝浅冻结，嵌套不隔离。
5. `owner.effect()` 自身抛错会回滚 provider 状态，但审计保留 attempted offer→release 轨迹；`clear()` 逐个 release 会产生过渡 fallback 的 audit。
6. 已新增内核层 optional API（v3 §3-①，2026-12-24）：插件可用 `optional: ['name']` 声明可选依赖，与必需的 `inject` 并列；可选服务缺席不阻断激活（实例照常 `active`），`handle.missingOptional` / `handle.optionalDependencies` 可查询缺失项，`handle.onOptionalChange(listener)` / `kernel.onOptionalChange(listener)` 可订阅提供者到来/离开。实现只在 `packages/engram-kernel/src/kernel.js` 的内核自有 wrapper/激活记录，vendored Cordis 仍只处理必需 `inject`；契约详见 `packages/engram-kernel/README.md`。

## 6. 状态

经此轮，原 13 条确认失败与复验新发现的 3 条问题已全部关闭，测试全绿。**仍待用户验收。** 未安装、未发布、未推送；未开始下一里程碑。
