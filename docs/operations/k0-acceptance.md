# engram-kernel K0 验收记录

- 日期：2026-12-22（Asia/Shanghai）
- 依据：`docs/architecture/blueprint-v5.md`、`docs/plans/2026-12-22-kernel-k0.md`
- 状态：**K0 初验完成，待用户评审；未安装到 DSH，未做运行态验收。**
- 后续：多代理对抗复验后测试已增至 **124/124**，详见 `docs/operations/k0-deep-acceptance.md`；本文件保留最初 24 条初验的记录。
- 清场基线：`v5/main` @ `6cded0b`。K0 代码提交见紧随其后的 Git 记录。

## 1. 交付清单

- `packages/engram-kernel/src/kernel.js`：Kernel/PluginHandle；实例隔离、依赖就绪、超时、AbortSignal、故障隔离、健康快照、幂等 dispose。
- `packages/engram-kernel/src/capability.js`：独占能力槽；active/shadowed、显式切换、active 移除回退、版本与 contract id 拒绝、插件 Fiber 卸载自动释放（传入 owner ctx 时）。
- `packages/engram-kernel/src/contract.js`：通用 ContractRegistry 与 `major.minor.patch` 兼容判断。
- `packages/engram-kernel/src/switch-manifest.js`：Feature Switch Manifest 校验、依赖存在性、JSON Schema 镜像。
- `packages/engram-kernel/src/audit.js`：K0 内存审计日志。
- `packages/engram-kernel/src/vendor/cordis-core.js`：Cordis 4.2.1 核心的包内自有副本，三个辅助函数来自 cosmokit 1.10.1 并内联；来源与哈希见 `PROVENANCE.md`，完整 MIT 文本见 `THIRD_PARTY_NOTICES.md`。
- 根 `package.json` + `package-lock.json`：npm workspace；锁文件只含本地 `engram-kernel` 链接。
- 测试：`packages/engram-kernel/test/` 五套（contract、capability、switch-manifest、kernel-lifecycle、import-boundary）。

## 2. 初验结果（本机，24 条；后续见深度验收记录）

环境：Node v24.22.0，npm 11.19.1，Windows。

```text
$ npm test
ℹ tests 24
ℹ suites 0
ℹ pass 24
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0

$ (cd packages/engram-kernel; npm test)
同样 24/24 通过。

$ npm ls --all
dsh-engram@0.0.0 ...
`-- engram-kernel@0.1.0-k0.0 -> .\packages\engram-kernel
(exit 0，无第三方包)
```

静态导入检查的断言：`src/**/*.js` 的每个 import/export specifier 都必须是相对路径；包没有 dependencies/peerDependencies/optionalDependencies。`npm ls --all` 证明实际安装树只有本地 workspace。

## 3. 关键行为证据

- **实例隔离**：两个 Kernel 的 Context 服务互不可见；未满足 inject 的插件保持 pending。
- **依赖生命周期**：依赖消失时插件回 pending 并 abort 旧信号；同一依赖重新提供时用新信号重新 active。
- **卸载顺序**：effects 逆序清理；dispose 幂等；pending 插件被 dispose 后不会因依赖出现而启动。
- **失败隔离**：抛错插件进入 failed + quarantined，不自动重试；兄弟插件 active；超时同样进入 failed，错误码 `PLUGIN_TIMEOUT`，信号被 abort。
- **取消**：运行中插件 dispose 时能观察到 signal abort；不把正常取消记作失败。
- **配置**：`normalizeConfig` 在 apply 前执行；校验抛错被隔离为 failed 并可查询错误。
- **能力槽**：第一提供者 active，后续 shadowed；显式切换；active 释放后回退到最近 offer 的兼容 shadowed；版本不匹配/重复/未知切换明确拒绝并写审计；传入插件 ctx 时随 Fiber 卸载或失败自动释放。
- **契约**：版本格式与 major/minor/patch 兼容规则接受/拒绝如预期；重复注册明确报错。
- **开关清单**：缺 id/title/owner/default/effect 点会被拒绝；依赖须先登记；重复 id、未知依赖、自依赖拒绝；schema 镜像的 required 字段与运行时一致。
- **隔离边界**：kernel 源码没有 `@deepseek-ai/*`、宿主、sqlite、GAM、检索、领域包 import；运行时依赖为零。

## 4. 验证中发现并修正的问题

- 第一次跑测试，2 条断言本身有误（lease 没有 value；审计尾部预期切片多算一项），修正的是测试断言，业务规则未放宽。
- `ctx.plugin()` 返回的是 `Object.create(fiber)` 的 thenable 包装，而 `internal/status` 事件携带底层 Fiber 身份；只映射返回对象会漏掉依赖卸载/重载的状态更新。已同时映射两种身份，并加依赖重载回归测试。
- 每次激活都重新创建 AbortController，避免依赖重载时复用已经 abort 的旧信号。
- 超时计时器不能 unref 后仍承诺超时；已移除 unref 保证超时可达。
- 不再在 dispose 后强制把健康状态写成 stopped；所有测试都验证 vendored Fiber 的真实状态为 DISPOSED。

## 5. 未做与限制

- K0 只有内核：没有 SQLite/文件仓/GAM、检索、写入门、披露门、睡后整理、领域包、UI 或 DSH 适配器。
- 没有持久化审计、进程隔离、安全沙箱、热加载或自动恢复 API；失败后由上层重新挂载。插件仍是进程内可信代码，进程级崩溃不由内核隔离。
- ContractRegistry 每个 id 在 K0 只允许一个版本；版本兼容不接受预发布标识或缺少补丁位。
- `timeoutMs` 默认 30 秒；0/null 禁用。信号只有在插件使用并响应它时才产生实际取消效果。
- 没有安装、发布、推送或接触真实 DSH profile/数据；因此这是本地单元/边界验收，不是宿主运行态验收。

## 6. 下一步

停在这里等评审。是否进入下一里程碑（契约/适配器/系统插件等）由用户决定；本轮不自行开始。
