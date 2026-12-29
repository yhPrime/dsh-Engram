# engram-server-adapter

Engram 的宿主服务适配核心：将披露网关的检索/显式读取/反馈能力、睡眠运行时与记忆维护能力，整理成宿主可直接调用的服务与模型工具。它只负责输入校验、能力判定与委托，不访问 SQLite/GAM，也不重新实现门禁、预算或审阅规则；真正的宿主钩子、工具注册与装配由宿主适配器完成。

## Service

插件 `serverAdapterPlugin` 提供服务 `serverAdapter`，必需注入 `disclosureGate`，可选服务为 `sleepRuntime`、`autoProduction`、`graphOrganize`、`memoryPack`（启动时读取）。契约 `engram.server.adapter` 有 11 个方法：`status, propose, open, find, read, feedback, runSleep, sessionEnded, listTools, buildToolDefinitions, callTool`。`ServerAdapterError` 的代码为 `SERVER_INVALID`、`SERVER_TOOL_UNKNOWN`、`SERVER_SLEEP_UNAVAILABLE`、`SERVER_ORGANIZE_UNAVAILABLE`；披露、睡眠与维护流水线自身的错误原样透传。

此包是纯操作核心，没有 DSH imports、hooks、routes 或 slot code；不写提示词或会话记录。宿主集成由 `dsh-engram` 负责。

### 服务方法

- `status()` 每次调用 `disclosureGate.status()` 一次并返回只读快照 `{disclosure, sleep, organize}`。`sleepRuntime` 可用时调用其 `status()` 一次并原样返回；缺席时返回不带异常的暂停快照 `{status:'paused', enabled:false, code:'SERVER_SLEEP_UNAVAILABLE', reason:'sleepRuntime is unavailable'}`。只有 `autoProduction.enqueueCandidate`、`graphOrganize.organizeCandidate`、`memoryPack.assessGate` 全部可用时，`organize` 才是 `{status:'ready', enabled:true, available:true}`；否则为 `{status:'paused', enabled:false, available:false, code:'SERVER_ORGANIZE_UNAVAILABLE', reason:'autoProduction, graphOrganize and memoryPack are required'}`。`status().organize` 只表达组件可用性，不包含 `auto.production` 开关状态；开关关闭时维护工具仍列出，但调用会被 `callTool` 以 `SERVER_ORGANIZE_UNAVAILABLE` 拒绝（保守 fail-closed）。
- `propose(input)`、`find(input)`、`open(input)`、`read(input)`、`feedback(input)` 直接委托给 `disclosureGate`，不在本地复制 HMAC、预算、状态检查或 T0–T3 消息。`propose` 的 T1 用户通道来源消息由宿主决定是否/何时展示。
- `runSleep({trigger?='manual',...})` 委托 `sleepRuntime.run`；`sessionEnded(input)` 接受同类输入但强制 `trigger: 'session-end'`，供宿主的会话结束钩子调用。两者不拥有来源或定时器。`runSleep` 将非普通对象输入交给 `sleepRuntime`（由其以 `SLEEP_INVALID` 拒绝）；`sessionEnded` 在调用前以 `SERVER_INVALID` 拒绝非普通对象。没有 `sleepRuntime` 时两者均以 `SERVER_SLEEP_UNAVAILABLE` 拒绝，不会伪装执行。

## Tools

`listTools()` 返回冻结模型工具描述符的副本。`buildToolDefinitions(defineTool, lazyCapabilities?)` 为每个可用描述符调用一次宿主提供的 `defineTool`，输出 `{schema:{type:'object',additionalProperties:true},render:(_args,v)=>[{type:'text',text:JSON.stringify(v)}]}`；`execute(args, exec)` 调用可覆写的 `callTool`（调用方未提供 `exec` 时按旧的两参数形式调用）。缺少或非函数的 `defineTool` 抛 `SERVER_INVALID`。本包不导入任何 DSH 包，也不检查 `exec.agent`；宿主包装层负责先将它转换为规范化上下文。

可选第二参数 `lazyCapabilities` 形如 `{sleep?: boolean, organize?: boolean}`，仅供 `Object.create(ServerAdapter.prototype)` 形成的 prototype-only lazy shim 在同步注册时声明宿主装配能力：省略参数保留旧版五工具（四个检索工具加 `engram_sleep`），`sleep:false` 隐藏睡眠工具，`organize:true` 增加三个记忆维护工具，二者同时具备时得到全部八工具。未显式声明 `organize:true` 时维护工具保持隐藏。该参数只决定 lazy 描述符集合，不会创建或证明运行时能力；宿主仍须覆写 `callTool` 并委托给真实适配器。对具体 `ServerAdapter` 实例，工具集合始终按实际注入服务判定，`lazyCapabilities` 不会覆盖缺失能力。

具体实例的模型工具按能力出现：

- 始终提供四个检索工具：`engram_find({intent})`、`engram_open({ref})`、`engram_read({ref,full?,sections?,file?})`、`engram_feedback({ref,outcome,note?,actor?})`。
- 仅当 `sleepRuntime` 可用时增加 `engram_sleep({trigger?})`；没有 `sleepRuntime` 时 `engram_sleep` 不注册。
- 仅当 `autoProduction.enqueueCandidate`、`graphOrganize.organizeCandidate`、`memoryPack.assessGate` 全部可用时增加 `engram_remember({text,canonicalKey?})`、`engram_correct({text,canonicalKey?})`、`engram_forget({text,canonicalKey?})`；缺少该能力时三者不注册。显式挂载睡眠运行时可同时具备全部工具；不挂载时仍可单独使用记忆维护工具。

Tool descriptions: engram_find: Find candidate memory, experience or skill metadata. Does not return bodies. engram_open: Open a signed reference for tiers-2 metadata only. engram_read: Explicitly read a signed reference body, sections or a listed resource file. engram_feedback: Record usage feedback for a signed reference; experience lessons route through ExperiencePack.recordOutcome as an explicit supplement, never a growth prerequisite. engram_sleep: Run a sleep pass over completed batches; defaults to manual; only candidates and drafts are produced. engram_remember: Remember an explicit durable user preference through the graph-organize pipeline. engram_correct: Correct an existing memory preference through the graph-organize pipeline; a shared explicit canonicalKey replaces the old value. engram_forget: Forget a memory preference through the graph-organize pipeline; matching active targets are retired.

### 调用白名单

`callTool(name,args,auditContext?)` 只接受描述符中的名字，未知或原型链名字返回 `SERVER_TOOL_UNKNOWN`。`engram_sleep` 的 `trigger` 为 `session-end` 时走 `sessionEnded`，其余走 `runSleep`；没有 `sleepRuntime` 返回 `SERVER_SLEEP_UNAVAILABLE`。记忆维护工具缺少 organize 能力时返回 `SERVER_ORGANIZE_UNAVAILABLE`。可选的第三参数只传给 `engram_read`，且仅在显式提供时传递。

### 睡眠兼容

`sleepRuntime` 是可选能力。默认外壳不挂载睡眠运行时，适配器仍提供四个检索工具与（具备能力时的）三个维护工具，并报告暂停的睡眠状态。构造时传入 `sleepRuntime`，或在它之后挂载睡眠插件，会注册 `engram_sleep` 并恢复对应转发。非 null 但形状非法的 `sleepRuntime` 在构造时以 `SERVER_INVALID` 拒绝。

### 显式记忆维护

`engram_remember`、`engram_correct`、`engram_forget` 只接受 `{text, canonicalKey?}` 普通对象：`text` 为不超过 4000 个 Unicode 码点的非空字符串，`canonicalKey` 为可选的、不含控制字符且不超过 512 字符的非空字符串。适配器校验后构建 `{kind:'memory', operation:'remember'|'correct'|'forget', data:{text,kind:'preference'}, canonicalKey?}`，先 `autoProduction.enqueueCandidate(candidate)`，再 `graphOrganize.organizeCandidate(candidateId)`。

工具候选以 extractor `model-tool`、policyVersion `model-tool-v0`、合成事件 `model.tool.call` 和 `sourceRefs:[eventId]` 持久化，并经过与自动候选相同的 prepare/阈值/账本/审计流程。带 preference 数据的 `remember` 会激活并立即可检索。`correct` 使用与已记住值相同的显式 `canonicalKey` 时取代旧节点；未给 `canonicalKey` 时仍接受，但保持 dormant（不写 active、不取代）。匹配 `canonicalKey` 或文本的 `forget` 会退休目标，使其不再被检索；目标不存在时是零 GAM 写入的空操作。无效或不安全输入在入队前拒绝，零事件/候选/GAM 写入。重复整理已处理候选返回 `alreadyOrganized:true`，不产生额外写入。规范化键只有匹配 `auto:` 加恰好 64 位小写十六进制时才算派生；其他非空键都算显式，大小写或 63 位十六进制边缘形式不放宽。

## 显式读取的带外审计上下文

- `read(input, auditContext?)` 仅在显式读取的预算核算中消费可选的、已规范化的宿主审计上下文。`callTool(name, args, auditContext?)` 只在 `engram_read` 路径转发第三参数；find/open/feedback/sleep/maintenance 永不接收。省略时保持原参数个数与行为。
- `buildToolDefinitions` 在定义的 `execute(args, exec)` 收到 `exec` 时，将其转发给可覆写的 `callTool(name,args,exec)`；没有 `exec` 时保持旧的两参数调用。适配器不自行读取 `exec.agent`，宿主包装层负责将对象转换为规范化上下文后调用具体适配器。
- 模型参数绝不与宿主上下文合并。`auditContext`、`sessionId`、`turnId` 等字段仍是未知的读取输入字段，按 `DISCLOSURE_INVALID` fail-closed；它们不能用于选择会话、轮次、epoch 或预算。宿主 agent 上下文缺失或不属于当前范围时，维持旧的未审计读取，不借用其他范围。已有账本限制、规则与默认值不变；超预算的已审计读取抛 `DISCLOSURE_BUDGET_EXCEEDED`，且不增加计费。

## Boundaries

本包不动态拦截提示词，不直接访问 SQLite/GAM，不使用定时器或网络。不替换官方 skill 消费者；错误消息只包含名字，不伪造正文。宿主侧的工具注册、钩子时序、T0 零注入以及官方技能消费者的前置约束由宿主适配器与部署方验证，本包只提供受约束的操作核心。

## M7.2c3 engram_feedback routing note
- `engram_feedback` keeps the same parameters/tool list and delegates to `DisclosureGate.feedback`; its description now states that experience lessons route through `ExperiencePack.recordOutcome` as an explicit supplement, not a growth prerequisite. The adapter does not write governance directly, has no growth logic, and calls no LLM.
