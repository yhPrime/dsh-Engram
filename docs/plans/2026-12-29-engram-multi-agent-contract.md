# Engram 多 Agent 会话与事件接入契约

> 版本：v0.1（调查草案）　日期：2026-12-29
> 状态：等待 DSH Go 蜂群只读审计回报；本文中的“拟定”均为待确认的接入设计，不代表现行实现。
> 范围：DSH 标准模式、创造模式、子 Agent、DSH Go 蜂群 worker 与 Engram 的统一接入。当前只调查与定契约，不修改产品源码、profile、数据库或安装产物。

## 1. 目标与证据边界

### 1.1 目标

1. 让不同宿主和 worker 复用同一 Engram 业务服务，避免按创造模式或蜂群另写业务分叉。
2. 统一可信身份、消息来源、事件归属、幂等和物理写入权，防止串会话、重复写入与自采集循环。
3. 默认只开放最小采集面：真实人类可热采集；其他 Agent 正文默认只进入受控冷整理；Engram 自注入永不回收。
4. 先完成只读观察与契约验收，再按授权逐步开放蜂群候选写入。

### 1.2 证据等级

- **Engram 源码事实**：可由当前工作树路径和符号直接定位。
- **官方源码事实**：DSH 官方仓库 `deepseek-ai/deepseek-harness` 快照 `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`；不等于用户机器现行运行时。
- **运行时实测**：只读 `cordis_inspect`、真实会话事件或蜂群消息所得，须记录环境和时间。
- **对方自述**：蜂群 Agent 回报但尚未由本侧复验，不能提升为运行时实测。
- **未验证**：没有足够证据时保留空白，不猜测 DSH Go 私有协议。

## 2. 已确认的现状

### 2.1 Engram 接入事实

| 项目 | 当前事实 | 证据 |
|---|---|---|
| 工具定义 | `ServerAdapter` 声明 8 个能力名；具体实例按 sleep／整理能力过滤 | `packages/adapters/server-adapter/src/server-adapter.js:16-27,93-114` |
| 真实宿主注册 | prototype-only lazy shim 只生成前 5 个描述符，宿主测试也固定为 5 个 | `packages/adapters/dsh-engram/host-plugin-core.js:384-393`；`packages/adapters/dsh-engram/test/host-wiring.test.js:25` |
| 工具审计身份 | lazy 调用从 `exec.agent` 对应的 WeakMap 读取 pre-step 审计上下文 | `packages/adapters/dsh-engram/host-plugin-core.js:385-391` |
| pre-step 会话 | 优先 `agent.session.id`，回退 `agent.id`；turn 来自宿主 `input.turn` | `packages/adapters/dsh-engram/host-hooks.js:52-59,89-97` |
| 热采集会话 | 优先 `input.sessionId`，再回退 `agent.id` 或固定 `dsh-engram` | `packages/adapters/dsh-engram/host-hooks.js:121-138` |
| UI 可信会话 | handler 支持 `getTrustedSessionId(req)`，但 webServer 注册没有传入 | `packages/adapters/dsh-engram/host-plugin-core.js:272-302,592-600` |
| 热采集来源 | `lastUserMessage` 只接受 `role=user` 且 `source.kind=user` 的非空正文 | `packages/adapters/dsh-engram/host-hooks.js:28-35` |
| 自注入过滤 | 排除 `engram-disclosure`、`engram-rule-recall`、`system`、`developer` 及自身工具／命令 | `packages/adapters/dsh-engram/host-hooks.js:687-695,717-745` |
| 事件账本字段 | 当前 canonical event 只有 session／project／task／turn 等上下文，没有 rootSession／agent／parentAgent／route 字段 | `packages/system/auto-production/src/event-journal.js:56-60,106-119` |
| 默认采集开关 | assistant 默认开；工具调用、工具结果、命令、任务状态默认关 | `packages/adapters/dsh-engram/host-hooks.js:490-499` |
| 配置透传 | core 接受 `embeddingConfig`、`autoProductionConfig`、`ruleRecall`；真实宿主只显式传 dataRoot、sleep、disclosure | `packages/adapters/dsh-engram/src/index.js:198-222`；`packages/adapters/dsh-engram/host-plugin-core.js:369-375` |
| 存储与写入 | runtime 组合 SQLite、内容仓、auto-production 与 graph-organize；候选经统一整理进入知识包 | `packages/adapters/dsh-engram/src/index.js:252-270` |

### 2.2 DSH 创造模式官方源码事实

- 创造模式是宿主 preset 与 persona 的组合，不应成为 Engram 的独立产品分叉。
- 当前默认只暴露统一只读 `cordis_inspect`；旧动态 Cordis 工具不能成为默认依赖。
- `cordis_inspect` 与 `plugin_manager` 并非创造模式独享，市场工具是否出现仍取决于实际条件。
- 模型可见工具由其 name、description 和输入 schema 决定；工具越多，固定提示成本越高。
- 上述结论来自指定官方快照，实际安装版本和运行时工具面仍以只读审计为准。

## 3. 蜂群只读审计矩阵

> 待 DSH Go／蜂群 Agent 回报后填写。每格必须给证据等级与来源；无法确认的保留“未验证”。

| # | 调查项 | 当前结论 | 证据等级／来源 |
|---|---|---|---|
| 1 | 主 Agent、子 Agent、Go worker 工具目录与 preset 继承 | 待回报 | 未验证 |
| 2 | Native／PTC 根工具模式及 per-Agent 工具限制 | 待回报 | 未验证 |
| 3 | pre-step、turn/end、session/disposed、tool/call、tool/result、compaction/end 的实际触发范围 | 待回报 | 未验证 |
| 4 | 人类、其他 Agent、系统消息的 source.kind、消息 ID、路由 ID | 待回报 | 未验证 |
| 5 | 可信 sessionId、rootSessionId、actor 及父子会话关联 | 待回报 | 未验证 |
| 6 | dataRoot 共享／隔离、物理写入 owner、并发与幂等 | 待回报 | 未验证 |
| 7 | 热采集、冷整理与防自采集循环的现有机制 | 待回报 | 未验证 |
| 8 | DSH Go 本地／远程运行时数据所在设备 | 待回报 | 未验证 |
| 9 | 移动端／桌面端 UI slots、技能入口、审批授权差异 | 待回报 | 未验证 |
| 10 | DSH、DSH Go、蜂群插件、Engram 的版本与协议兼容基线 | 待回报 | 未验证 |

## 4. 拟定统一接入模型

```text
标准模式／创造模式／子 Agent／DSH Go worker
                    │
          统一 DSH Host Plugin 适配层
                    │
        身份、来源、权限、幂等与路由归一化
                    │
            Engram 唯一业务服务面
          ┌─────────┼─────────┐
        UI Command  Agent Tool  Session Observer
          └─────────┼─────────┘
                    │
          唯一 runtime / dataRoot 写入 owner
                    │
       auto-production → graph-organize → 领域包
                    │
          SQLite＋内容仓＋派生索引
```

拟定约束：

1. Host service 是唯一业务实现；UI 和 Agent 工具只传参并调用同一服务，不复制审核、状态迁移或写库逻辑。
2. 一个 `dataRoot` 只能有一个物理写入 owner。其他 worker 即使运行在同一机器，也通过 owner 提交命令或候选，不各自打开同一 SQLite／内容目录写入。
3. 远程 worker 默认没有本地写权限；命令路由、身份认证和回执由宿主可信通道提供。
4. 观察、诊断、冷整理失败不得改变主 Agent 决策，不得伪造成功回执。
5. 授权、审批、策略放宽与生产迁移保持用户专属，普通 Agent 消息不能提升权限。

## 5. 拟定身份与路由契约

### 5.1 字段

| 字段 | 必需性 | 语义与信任规则 |
|---|---|---|
| `contractVersion` | 必需 | 接入信封版本，初版建议 `engram.agent.v1`；未知主版本 fail-closed |
| `eventId` | 必需 | 全局幂等身份；建议由 runtime／instance／session／agent／seq 组成，禁止不同 worker 只用局部 seq 碰撞 |
| `occurredAt` | 必需 | 事件发生时间；接收时间另记，不以接收时间冒充发生时间 |
| `runtimeId` | 必需 | DSH／DSH Go 实例身份 |
| `runtimeKind` | 必需 | `dsh`、`dsh-go` 等经注册的运行时类型 |
| `runtimeVersion` | 必需 | 实际运行时版本；未知时明确 `unknown`，不能伪造 |
| `deviceId` | 必需 | 数据与事件来源设备；用于路由，不作为单独授权凭证 |
| `sessionId` | 必需 | 当前真实会话 ID，只能来自宿主上下文 |
| `rootSessionId` | 必需 | 蜂群根会话；主会话可等于 sessionId |
| `parentSessionId` | 条件 | 子会话存在时由宿主提供 |
| `agentId` | 必需 | 当前执行 Agent，不能从正文或浏览器 body 信任 |
| `parentAgentId` | 条件 | 存在父 Agent 时由宿主提供 |
| `actorId` | 必需 | 可信行为主体；人类、Agent、UI、系统的身份命名空间须区分 |
| `actorKind` | 必需 | `human`／`agent`／`ui`／`system`／`tool` |
| `turnId` | 条件 | pre-step、工具与注入审计需要；由宿主产生 |
| `messageId` | 条件 | 消息级投递、去重与审计 |
| `routeId` | 条件 | 跨 worker 消息路由；无路由时不可捏造 |
| `callId` | 条件 | 工具调用与结果配对 |
| `contextEpoch` | 条件 | 压缩或上下文重建后的召回代数；成功 compaction 才推进 |
| `sourceKind` | 必需 | 标准化消息来源，映射前保留 `rawSourceKind` 供兼容审计 |

### 5.2 信任与兼容

- `sessionId`、`rootSessionId`、`agentId`、`actorId`、`parentAgentId` 必须来自宿主可信执行上下文。浏览器 body、普通消息正文和模型参数均不是可信来源。
- `engram_feedback` 的模型 `actor` 只能作为自报元数据，不得覆盖宿主 actor。
- 旧单 Agent 路径可在迁移期由宿主适配器生成 `rootSessionId=sessionId`、`agentId=宿主当前 agent`；不得使用固定 `dsh-engram` 作为多 Agent 会话身份。
- ID 必须有长度和控制字符上限；缺少必需字段时拒绝写入并返回有界 `status/code`，不能静默降级为共享会话。

## 6. 拟定消息来源与采集策略

| 来源 | 热采集正文 | 冷整理正文 | 规则召回 | 默认策略 |
|---|---|---|---|---|
| 真实人类 `human/user` | 允许 | 允许 | 允许 | 沿用显式用户知识与召回链 |
| 当前 Agent 可见回答 `agent/assistant` | 不新增热注入 | 受 `capture.assistant` 控制 | 不作为人类问题 | 只采集可见正文，不读隐藏推理 |
| 其他 Agent 协作消息 `agent/peer` | 禁止 | 默认仅协作元数据；正文须独立授权 | 禁止 | 防相互触发和跨任务污染 |
| Engram 自注入 `engram/*` | 禁止 | 禁止 | 禁止 | 永不进入采集输入 |
| system／developer | 禁止 | 禁止 | 禁止 | 不当作普通用户素材 |
| 工具调用／结果 | 禁止默认 | 按既有独立开关 | 禁止 | 默认关，正文有界，配对 callId |
| 命令／任务状态 | 禁止默认 | 按既有独立开关 | 禁止 | 默认关，仅白名单字段 |
| compaction／session end | 无正文热采集 | 仅触发游标或冷整理 | 不直接触发 | 成功事件才推进 epoch／完成批次 |

补充约束：

1. 原始 `source.kind` 必须先映射到注册来源，再进入业务服务；未知来源 fail-closed。
2. 任何带有 Engram 注入 messageId、routeId 或来源标记的派生消息都必须继承禁采标记，不能只靠正文识别。
3. 其他 Agent 的“请帮我记住”默认只是协作请求，不等于真实人类长期授权。
4. 冷整理输出只能是 candidate／draft；是否激活继续由现有领域门槛和用户审核决定。
5. 详细抽取流程放 skill 或后台任务说明，不膨胀固定系统提示词。

## 7. 拟定事件与工具契约

### 7.1 事件归一化

| 宿主事件 | 统一动作 | 必须保留的关联 |
|---|---|---|
| `agent/pre-step` | 人类热观察、语义卡、规则召回 | root/session/agent/turn/epoch/message |
| `user/message` | 来源分类、投递审计、冷整理输入 | root/session/agent/message/route/source |
| `assistant/message` | 当前 Agent 可见输出观察 | root/session/agent/turn/message |
| `tool/call` + `tool/result` | 工具体验结果与受控采集 | session/agent/turn/call/message |
| `turn/end` | 完成当前 Agent 批次 | root/session/agent/turn/lastSeq |
| `session/disposed` | 清理短期追踪状态 | root/session/agent |
| `compaction/end` | 成功推进 contextEpoch | session/agent/compactionId |

不同 worker 的事件 seq 必须按 `runtimeId + sessionId + agentId` 分区，不能共享一个未命名空间的递增至游标。父子会话不得只用 rootSessionId 合并冷整理游标。

### 7.2 工具面

- 概念能力保持 `engram_find/open/read/feedback/sleep/remember/correct/forget` 八项；实际是否注册必须由 runtime 能力和宿主真实工具目录共同决定。
- `find/open/read` 只返回有界结果和签名 ref；输出建议统一 `{status, code, items/results, nextCursor}`，禁止无界 `additionalProperties:true` 长期作为最终契约。
- `remember/correct/forget` 是显式维护命令，必须带可信 actor 和幂等 commandId；蜂群 worker 默认只能提交候选，不能自动激活。
- `sleep` 仅写入 owner 可执行，远程 worker 不直接触发物理整理。
- UI command 与 Agent tool 调用同一业务服务；任何模式差异只存在于适配器权限与可见性。
- 修改工具或 preset 后必须新建会话验收，旧会话工具目录不能作为验收证据。

## 8. 拟定写入、幂等与错误契约

1. **单写入者**：每个 dataRoot 由唯一 runtime owner 串行化处理物理写入；worker 不共享 SQLite 写连接。
2. **幂等**：事件以 eventId 去重；业务候选以 candidateId／operation／canonicalKey／sourceRefs 按现有语义去重；维护命令新增 commandId，重试返回首次结果或明确 `already_processed`。
3. **冲突**：correct／forget 必须绑定明确目标或 canonicalKey；不能仅凭相似正文跨 Agent 退休知识。
4. **失败关闭**：身份不全、来源未知、owner 不可达、版本不兼容、凭据不可信均不写入；返回 `{status:'error', code, retryable}`。
5. **有界结果**：游标、页大小、正文长度、诊断字段和错误详情均有上限；日志不记录用户正文。
6. **可查询**：错误带 runtimeId、rootSessionId、sessionId、agentId、turnId、eventId/commandId 和阶段，便于跨 worker 定位。
7. **离线**：远程 owner 不可达时不得假装已保存；是否持久排队由后续授权设计决定，不隐式写另一份本地库。

## 9. 分阶段实施顺序（契约确认后另立开发计划）

1. **P0 真实宿主基线**：修复 5／8 工具注册不一致；统一 pre-step、热采集、UI command 的可信身份；补齐公开配置透传与宿主组合测试。
2. **P0 来源归一化**：建立人类／当前 Agent／其他 Agent／系统／Engram 自注入映射及未知来源拒绝；补跨 Agent 防循环测试。
3. **P1 只读蜂群观察**：先接事件与元数据，不写真实库；验证父子会话、游标、compaction、工具配对和设备归属。
4. **P1 owner 候选通道**：在隔离临时库验证单写入者、幂等、重试、离线和冲突；默认仅 candidate／draft。
5. **P2 受控开放**：用户审批后按最小来源与 worker 范围开放；保留独立开关、完整状态、回滚与对账。
6. **持续验收**：标准／创造／蜂群、新建会话、移动／桌面分别记录工具、事件、权限和版本证据。

## 10. 验证合约

- [ ] 十个审计问题均有“实测／源码／自述／未验证”结论及来源。
- [ ] 真实宿主工具目录与产品声明一致；新增工具经新会话实测，缺失能力不会伪装出现。
- [ ] 同一人类会话经过主 Agent、子 Agent、Go worker 后，root/session/agent/parent/turn 均可正确追溯。
- [ ] 浏览器 body、模型 actor、普通 Agent 正文无法伪造可信身份或提升权限。
- [ ] 人类消息可热采集；其他 Agent 正文默认不热采集；Engram 自注入永不回收；未知来源拒绝。
- [ ] 同一事件重复投递只产生一个逻辑候选；不同 worker 的相同局部 seq 不冲突。
- [ ] 一个 dataRoot 只有一个物理写入 owner；远程 worker 无绕过 owner 的写路径。
- [ ] owner 不可用、事件缺字段、版本不兼容均返回有界错误且不伪造成功。
- [ ] UI 与 Agent 工具在同一输入上调用同一业务服务并得到同语义结果。
- [ ] 全文仅使用隔离夹具或只读事实；未触碰真实数据库、profile、安装产物和冻结文件。

## 11. 待用户／各方拍板

1. 其他 Agent 协作正文是否永久默认不采，还是允许按房间／任务显式授权冷整理。
2. Go worker 是否只允许提交 candidate，是否允许调用 `remember/correct/forget` 的受限候选形态。
3. 远程运行时与 owner 的传输、认证和离线排队机制由哪一侧提供。
4. rootSessionId、parentSessionId、parentAgentId 的真实宿主字段与生命周期。
5. 移动端是否只给只读视图，审批与策略修改是否限定桌面可信 UI。
6. 契约首版兼容的 DSH／DSH Go／蜂群最低版本及未知版本处理策略。
