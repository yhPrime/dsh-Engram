# engram-kernel · K0

Engram v5 的自持内核。它用一份包内 vendored 的 Cordis 4.2.1 核心管理 Context/DI 与 Fiber，再提供自有的健康状态、取消信号、独占能力槽、通用契约版本与 Feature Switch Manifest 校验。

> 状态：K0。Node >=24，ESM JavaScript + JSDoc，无构建步骤，运行时零外部依赖。接口是本阶段的内部基线，不是已发布 API。

## 快速使用

```js
import { createKernel } from 'engram-kernel'

const kernel = createKernel({ name: 'engram' })

const handle = kernel.plugin({
  name: 'example',
  async apply(ctx, config, signal) {
    ctx.provide('exampleService', { value: config.value })
    ctx.effect(() => () => { /* release resources */ })
  },
}, { value: 1 })

await handle.whenReady()          // 等价于 await handle
await handle.dispose()            // 也可 await kernel.dispose()
```

插件定义的形状：

- `name?: string`：诊断名；缺省为函数名或 `anonymous`。实例 id 为 `名称#序号`。
- `inject?: string[] | Record<string, unknown>`：声明必需服务。依赖未满足时实例保持 `pending`；等待超过内核的 `dependencyTimeoutMs`（默认 30,000ms，可用 `createKernel({ dependencyTimeoutMs })` 配置，`0`/`null` 关闭上限）后进入 `unavailable`（`reason: 'missing-dependency'`）。依赖满足后才启动；依赖消失后回到 `pending` 并重新计时，再次出现会以新的信号重新激活并清掉旧 error。`whenReady()`/`await handle` 会等 pending 到 active；只想看状态时用 `handle.state`。
- `optional?: string[]`：声明可选服务（如 `['sleep-runtime', 'index-engine']`），与 `inject` 并列且互不重名。可选服务缺席**不阻断**启动：实例照常 `active`，同时 `handle.missingOptional` 列出缺失项、`handle.optionalDependencies` 给出 `{ [name]: 'available' | 'unavailable' }` 快照；用 `handle.onOptionalChange(listener)` 或 `kernel.onOptionalChange(listener)` 订阅提供者的到来/离开。声明不合法（非数组、空名、重名、与必需依赖重名）在挂载时以 `INVALID_PLUGIN` 拒绝。只传函数时读取函数上的 `optional` 属性。
- `apply(ctx, config, signal)`：启动入口。`ctx` 是该插件的作用域上下文，有 `ctx.provide()`、`ctx.effect()` 等 Cordis 核心能力；`ctx.kernel` 需要声明 `inject: ['kernel']`。可返回一个清理函数。
- `normalizeConfig?(rawConfig)`：`apply` 前**同步**运行，返回生效配置；抛错会按插件失败隔离。返回 thenable 会被明确拒绝为 `PLUGIN_CONFIG_INVALID`，不会执行 apply；该 thenable 的拒绝也会被观察，避免 unhandled rejection。
- `timeoutMs?: number`：启动超时，默认 30,000ms；合法范围 `0..2147483647`，传 `0` 或 `null` 禁用，超出范围在挂载时以 `INVALID_PLUGIN` 拒绝。超时是 `KernelError`，代码 `PLUGIN_TIMEOUT`。

只传函数也支持，字段读取规则相同。

## 生命周期与健康

`PluginHandle.state` 取值为 `pending`、`starting`、`active`、`failed`、`stopped`、`stopping`，以及内核自有的 `unavailable`（见下节）。启动抛错或超时后：

- 该实例进入 `failed`，`quarantined === true`，`handle.error` 是只保留 `name`、`message`、可选 `code`/`issues` 的健康错误摘要。
- 兄弟插件不受影响；没有自动重试。K0 不提供恢复入口，由上层决定是否重新挂载。
- 启动期间依赖被撤走时，那次激活被 Cordis 视为 superseded：实例回 `pending`，旧错误被清掉；依赖重新出现会开始新激活。它不是“失败后自动重试”。
- `signal` 在实例销毁、失败或启动超时时 abort，每个激活周期使用新的 `AbortController`。`kernel.dispose()` 会先 abort 所有仍未结束的信号（包括 pending），并阻止尚未启动的 apply 在销毁开始后运行。
- `handle.dispose()` 走 Cordis 的卸载路径；并发/重复调用会等待同一次异步清理完成，`kernel.dispose()` 与 `handle.dispose()` 也会等待共同的卸载。`kernel.dispose()` 幂等，立即拒绝新插件。
- `whenReady()` / `await handle`：`active` 才 resolve；`pending`/`starting` 时等真实状态变化，`failed` 时按原错误拒绝，`unavailable` 时按记录的 `DEPENDENCY_TIMEOUT` 错误拒绝，`stopped` 时以 `PLUGIN_NOT_ACTIVE` 拒绝。
- `kernel.health.snapshot()` 返回所有实例的状态、隔离标记、错误摘要和时间，且与内部错误结构深隔离。`startedAt` 是最新一次激活开始时间；`readyAt` 只在当前 active 时非空，`pending`/`starting`/`failed`/`unavailable` 为 null，`stopped` 保留最后一次的值。健康状态来自 vendored Fiber 的真实状态，不在 dispose 时伪造。
- `handle.fiber` 保留原始 Fiber 供诊断和后续系统层接入；正常路径请用 `PluginHandle`。

一次失败错误示例：

```js
const bad = kernel.plugin({ name: 'bad', apply() { throw new Error('boom') } })
try { await bad.whenReady() } catch (error) { /* boom */ }
// bad.state === 'failed'; bad.quarantined === true
```

## 可选依赖与依赖等待上限

`createKernel({ dependencyTimeoutMs })` 控制必需依赖的等待上限：默认 30,000ms；`0` 或 `null` 关闭上限（保持旧的无界 pending 语义）；合法范围 `0..2147483647`，非法值在创建时以 `INVALID_KERNEL_OPTIONS` 拒绝。它只约束「等待必需依赖」的 `pending`；进入 `starting` 后的启动耗时仍由插件 `timeoutMs` 约束。

- **超时点**：仍缺必需依赖的 `pending` 实例变为 `state: 'unavailable'`、`reason: 'missing-dependency'`，`error` 记录 `KernelError`（代码 `DEPENDENCY_TIMEOUT`，消息含实例 id、当时缺失的服务名与等待时长），`missingDependencies` 列出缺失项，`quarantined` 保持 `false`。`whenReady()`/`await handle` 以这份 `DEPENDENCY_TIMEOUT` 错误拒绝，不再无限等待；超时后再调 `whenReady()` 立即同样拒绝。`fiber.state` 仍是 vendored Cordis 的原始 `pending`；对外请读 `handle.state`/健康快照。
- **定时器清理**：等待定时器在实例激活、实例销毁或 kernel 销毁时清除；依赖在截止前到达不会留下迟到的 `unavailable`。依赖从 `active` 消失时（包括只释放 `ctx.provide()` 返回的 dispose、provider fiber 仍 `active` 的路径），回到 `pending` 的那次状态迁移本身就重新武装截止，不依赖后续读取触发。超时后只部分缺失项到达时，实例保持 `unavailable`，错误中的缺失清单更新为仍缺的服务。
- **信号与恢复**：超时时那一次 pending 的 `signal` 以该 `KernelError` abort。依赖恢复后按 Cordis superseded 口径自动重新激活：清掉旧 error 与 `reason`，拿到新的 `AbortSignal`，刷新 `startedAt`/`readyAt`。超时不是 `failed`，不隔离实例、不自动重试 apply；从 active 掉依赖后同样重新进入有界 `pending` 并在再超时后变 `unavailable`。
- **可选依赖**：`optional` 声明的服务从不参与 Cordis `inject` 解析，所以缺席、后到、离开都不阻断或重启实例；内核只更新激活记录上的快照并通知订阅者。快照值只在提供者 fiber 处于 active 时是 `'available'`，否则 `'unavailable'`；查询当前服务值用 `ctx.get(name)` / `kernel.ctx.get(name)`。
- **快照与订阅**：`handle.optionalDependencies` 返回 `{ [name]: 'available' | 'unavailable' }` 的独立拷贝，`handle.missingOptional` 返回缺失名数组（声明顺序）。`handle.onOptionalChange(listener)` 订阅该实例；`kernel.onOptionalChange(listener)` 订阅所有实例；`ctx.get('kernel').onOptionalChange(listener)` 可在插件 apply 内订阅（用 `ctx.effect(() => off)` 随卸载退订）。监听器收到冻结事件 `{ id, name, optionalDependencies, missingOptional }`，只在快照真实变化时触发（挂载基线与静止查询不触发）；订阅函数返回 `off()`，重复调用返回 `false`。监听器抛错被隔离并记入 `kernel.audit`（类型 `optional.listener_error`），不影响其他订阅者或生命周期。实例 `stopped` 后其句柄订阅结束；`kernel.dispose()` 清空全部订阅。`kernel.onOptionalChange` 在已销毁内核上以 `KERNEL_DISPOSED` 拒绝，非函数监听器以 `INVALID_OPTIONAL_LISTENER` 拒绝。
- **健康快照新增字段**：`reason`（`null` 或 `'missing-dependency'`）、`missingDependencies`、`optionalDependencies`、`missingOptional`，均为独立拷贝。句柄侧对应 `handle.reason`、`handle.missingDependencies`、`handle.optionalDependencies`、`handle.missingOptional`。

## 独占能力槽

```js
const slot = kernel.capabilities.defineSlot({
  id: 'engram.example',
  contract: { id: 'example.contract', version: '1.0.0' },
})

const lease = slot.offer({
  id: 'provider-a',
  contract: { id: 'example.contract', version: '1.0.0' },
  value: implementation,
}, ctx) // 可选第二个参数：该插件上下文；Fiber 卸载或失败时自动释放

slot.active          // 当前唯一生效的提供者 { id, contract, value, metadata? }
slot.shadowed        // 其余兼容且未被禁用的提供者（按 offer 顺序）
slot.switchTo('provider-b')
lease.release()      // 幂等；不传 owner 时由调用方负责释放
```

- 第一个兼容提供者自动 active；之后都进 shadowed。只能显式 `switchTo()`。
- 当前 active 被释放时，回退到最近 offer 的 shadowed 兼容提供者。
- 同 id 重复 offer、未知 switch（包含空槽的 `null` 或函数/Symbol target）、错误 contract id 或不兼容版本都用 `KernelError` 拒绝。已进入槽的拒绝会写 `capability.rejected` 审计；重名 slot 与显式切换也写审计。形状不合法的入参在状态/审计变更前拒绝。
- lease 绑定某一次 offer 的具体条目：`clear()` 后即使同 id 再次 offer，旧 lease 的 `release()` 也只会返回 false，不能删除新提供者。
- 传入合法 owner ctx 时，Fiber 卸载/失败会自动释放 provider。owner 形状非法在状态和审计变更前拒绝；`owner.effect()` 自身抛错会回滚 provider 状态，但审计会留下 attempted offer → release 的轨迹。
- `value` 按引用传入；`metadata` 只做浅拷贝和浅冻结，嵌套元数据如需隔离请调用方自行深拷贝。
- 版本格式只接受三段 `major.minor.patch`，每段必须是安全整数（超过 `Number.MAX_SAFE_INTEGER` 判无效）。兼容规则：major 相同、提供者版本不低；预发布后缀和缺失补丁位不接受。
- `kernel.audit.list()` 是内存日志，K0 不持久化；SQLite audit 是后续系统插件。

## 通用契约与版本

`kernel.contracts.define({ id, version, description? })` 登记通用描述符，`get(id)` 读取。K0 每个 id 只允许一个版本，重复定义一个 id 会被拒绝。版本兼容判断可单独使用 `isVersionCompatible(required, offered)` 与 `parseVersion(version)`。这里没有任何记忆、经验或技能契约。

## Feature Switch Manifest

```js
kernel.switches.register({
  id: 'memory.inject',
  title: 'Memory injection',
  owner: 'memory-pack',
  default: false,
  effect: { frontend: 'controls.memory.inject', backend: 'disclosure-gate.memory' },
  dependsOn: [], // 可选；依赖必须已登记
})
```

- 必需字段：`id`、`title`、`owner`、`default`（必须是布尔值）、`effect.frontend`、`effect.backend`。缺一项都拒绝登记。
- 重复 id、未知依赖、自依赖都拒绝；`dependsOn` 不能有重复项；依赖必须先于使用者登记。
- `validateSwitchEntry(entry)` 给出纯字段问题；空字符串、纯空白（含 NBSP/全角空格/BOM）、`dependsOn` 的稀疏空洞都拒绝；依赖存在性由 `FeatureSwitchManifest.register()` 检查。
- `FEATURE_SWITCH_SCHEMA` 是同一形状的 JSON Schema 镜像，并与运行时一样用 `\S` 拒绝纯空白；schema 对象树递归冻结。JSON Schema 本身仍不表达“依赖必须已登记”。
- 内核只校验和登记清单，不渲染前端、不执行任何业务开关。对应实现仍须由将来的开关 hub 与各功能拥有者完成。

## 明确不做（K0）

没有 SQLite、文件内容仓、GAM、索引、检索引擎、写入网关、披露网关、睡后整理、领域包、UI、DSH 适配器；没有持久化、进程隔离、安全沙箱或热加载。这里不是宿主 Cordis 的替代实例，也不加载宿主上的任何插件。

## 来源、测试与目录

- `src/vendor/cordis-core.js`：vendored `@deepseek-ai/cordis@4.2.1` 核心；来源与修改见 `PROVENANCE.md`、`THIRD_PARTY_NOTICES.md`。
- 包内自带 MIT `LICENSE`（yhPrime）与 `license` 字段，npm pack 产物包含许可与 provenance；本地 pack 解包后无 node_modules 也能 import。
- 源码：`src/{kernel,capability,contract,switch-manifest,audit}.js`；测试：`test/*.test.js`。
- 在仓库根 `npm test` 运行全部 K0 测试；在 `packages/engram-kernel` 可运行 `npm test`。
