# 忆痕：零人工、持续联想、即时一致、受控上下文改造实施计划

> 日期：2026-12-24  
> 版本：v2（按“一个完整功能 = 一个插件；插件可独立缺席”重排）  
> 状态：实施计划草案，尚未批准实施；本文不是已完成能力声明。  
> 范围：`dsh-engram` v5 内核、系统插件、领域包、DSH 宿主适配器及相关 UI。  
> 参考：当前生产源码、`docs/architecture/blueprint-v5.md`、隐藏旧版 `.release/kernel/` 的排序与预算策略。  
> 纪律：旧版只迁移纯策略与测试，不在运行时依赖 `.release`；不改旧数据根，不批量人工审核，不用提示词假装完成宿主替换。

## 0. 宗旨：完整功能插件化，任何插件都可缺席

### 0.1 功能与插件的划分原则

1. **一个完整功能，一个插件。** 插件内部可以有多个模块、类、表和纯算法文件，但不能把同一功能拆成几个离开彼此就不能工作的“半成品插件”。
2. **插件相互独立。** 安装、卸载、禁用或启动失败某个插件，不能拖垮核心和其他插件，不能造成组合壳永久等待或未处理拒绝。
3. **独立不等于没有功能前提。** 例如拔掉索引插件后，记忆存储仍可用，持续联想应明确返回 `paused/index-unavailable`，而不是假装还能语义检索；拔掉自动记忆生产插件后，旧记忆仍可读取和召回，只是不再自动产生新记忆。
4. **缺失即降级，不得假成功。** 缺少哪个能力，就只关闭对应能力；其他能力继续。状态必须明确为 `active / paused / unavailable / degraded`，不能用空结果掩盖故障。
5. **核心不认识业务。** 核心只提供插件生命周期、可选能力发现、能力协商、健康与通用事件机制，不出现 memory、semantic、recall、token、sleep 等业务概念。
6. **组合壳只登记插件，不承载业务。** `createEngramRuntime` 不再写死“所有插件都必须 ready”，宿主适配器也不再成为排序、治理和索引逻辑的存放地。

### 0.2 产品目标

1. **零人工参与**：自动采集、验证、去重、冲突处理、激活、替代、过期、退休、重试和恢复；不点 UI、不审核、不手动 sleep/rebuild。
2. **持续语义联想**：用户输入、模型可观察步骤、工具调用、工具结果、文件与任务状态变化均可触发；同一用户回合可触发多次，也可不触发。
3. **写入即可见**：激活、替代、过期、退休后，下一次检索立即反映新状态，不等下一次 sleep。
4. **可靠而非全收**：不确定内容自动 dormant、隔离或重试，不为了全自动而全部批准，不让 extractor 批准自己的输出。
5. **上下文硬预算**：高频联想不等于高频注入；只给新的、有用的、可辨识的少量材料，请求级临时注入，不永久累积。
6. **大版本后及时更新**：项目状态依据完整事件、实际文件变化和真实测试结果更新，不只从聊天末尾猜。

### 0.3 两个工程边界

- 不读取模型隐藏推理链。“模型思考时”落实为：模型步骤之间、助手已输出文本、工具调用、工具结果及任务状态变化等**可观察语义**。
- 已发给模型的请求不能中途改写。后台可随时计算联想，但只有**下一次模型请求发出前**可以注入；正在生成的回答不能 retroactive 注入。

## 1. 当前实现的关键断点

| 断点 | 源码位置 | 改造方向 |
|---|---|---|
| pre-step 只看最后一条真实用户消息，同一用户消息后续步骤被跳过 | `packages/adapters/dsh-engram/host-hooks.js:17-37` | 持续联想插件按语义快照触发，不以用户回合为边界 |
| T1 只有不透明引用，memory 的 T2 只有 theme/count | `system/disclosure-gate/src/disclosure-gate.js` | 自动浮现极简语义卡；显式 open/read 保留给深层内容 |
| GAM 已写 outbox，但没有生产索引消费者 | `system/gam-graph/src/graph.js` | 索引插件内部增加事务投影，不另建半功能 projector 插件 |
| sleep 收尾才 rebuild，异常仍返回 succeeded | `system/sleep-runtime/src/sleep-runtime.js:237-239` | 一致性归索引插件；失败显式 degraded |
| sleep 直接 capture/draft，没有自动治理 | 同上 `:129-149` | 自动记忆生产插件内部完成抽取与治理 |
| 完成批次只在内存，重启可丢 | `adapters/dsh-engram/host-hooks.js:45-65` | 自动记忆生产插件内部持久 Event Journal |
| 只取最近 24 条消息和最后 12000 字符，无工具结果/差异 | `host-hooks.js:54-56,89-100` | 完整事件落盘，分段提取，真实结果生成项目状态 |
| 单次字符上限，不是统一 token 预算 | `disclosure-gate.js` | 持续联想插件内部统一预算；披露插件继续执行 T3 硬限制 |
| 语义/词法/RRF 后只剩一个分数 | `index-engine.js:280-303` | 索引返回原始证据，联想插件负责校准与最终裁决 |
| 必需 inject 缺席会 pending，组合壳逐个等待 ready | `engram-kernel`、`adapters/dsh-engram/src/index.js` | 需要核心/组合壳支持可选能力和缺席降级，下一轮先定核心方案 |

## 2. 最终插件地图：每个插件都是一个完整功能

### 2.1 内核与契约

| 包 | 完整职责 | 不包含 |
|---|---|---|
| `packages/engram-kernel` | 插件生命周期、可选能力发现/订阅、健康隔离、能力槽、通用契约、功能开关元能力 | 不认识记忆、联想、索引、预算、事件批次 |
| `packages/contracts` | 跨插件 DTO、错误码、事件/材料/状态信封及版本 | 不放业务算法，不形成第三个“功能插件” |

### 2.2 平台基础插件

这些也是独立插件。其缺席只使需要它们的功能进入明确 `unavailable`，核心与其余无状态能力仍可运行。

| 插件 | 完整功能 |
|---|---|
| `system/sqlite-store` | SQLite 连接、事务、迁移、单写者与在线备份基础 |
| `system/content-fs` | 原文、blob、技能版本内容仓 |
| `system/schema-registry` | 类型 schema 与版本验证 |
| `system/gam-graph` | 通用 GAM、revision、edge、outbox；不知道谁消费 outbox |
| `system/write-gate` | 通用写入校验、幂等和事务；提供可选 mutation hook，不知道索引 |
| `system/governance` | 证据、反馈、review、run、audit 的通用持久记录 |
| `system/feature-switch-hub` | 功能开关登记与执行状态 |
| `system/embedding-local` | 本地向量能力与模型状态 |

### 2.3 领域插件

| 插件 | 完整功能 | 缺席时 |
|---|---|---|
| `packs/memory` | memory schema、生命周期、证据、替代、退休 | 经验/技能及其他记忆类型继续；自动生产跳过 memory |
| `packs/experience` | 经验证据门槛、真实 outcome、验证、激活、弱化、退休 | memory/skill 不受影响 |
| `packs/skill` | 技能草案、版本、验证、激活、资源读取、退休 | memory/experience 不受影响 |

自动生产插件不得硬性 inject 三个领域包；通过能力槽发现当前存在的领域提供者。三个包全部缺席时，自动生产插件自身可启动但处于 `paused/no-domain-pack`，不拖住系统。

### 2.4 一致检索索引：扩展现有 `system/index-engine`，不新增 projector 插件

**完整功能定义：维护可重建、与 GAM 当前状态一致的派生检索索引，并提供多通道候选证据。**

内部模块可以拆为：

```text
src/index-engine.js       查询、upsert/remove/rebuild、单节点同步
src/index-projector.js    outbox 消费、checkpoint、启动补消费
src/index-schema.js       派生表与迁移
src/plugin.js             插件挂载、可选 mutation hook 注册
```

它同时负责原 Index Engine 和新增 Index Projector，因为二者共同完成“索引一致且可检索”这一件事，不应拆成两个必须同时安装的插件。

具体修改：

1. 增加 `syncPending()`、`syncNode(nodeId)`、`status()`、`rebuildAndVerify()`。
2. 新建 `engram_projection_checkpoints(consumer,last_outbox_id,updated_at)`；索引写和 checkpoint 在同一 SQLite 事务。
3. Write Gate 提供通用可选 mutation hook。索引插件存在时注册；不存在时 Write Gate 和其他领域写入不受影响。
4. 索引插件已注册且启用时，领域 mutation 与索引投影在同一外层事务，失败整体回滚；拔掉索引插件后，存储/领域包继续工作，持续联想明确暂停，绝不返回陈旧结果。
5. outbox 按 id 顺序消费，同批同节点只投影当前最终版本，防止旧 revision 复活。
6. 启动、后台恢复和召回前均可 `syncPending()`；sleep 不再承担正确性 rebuild。
7. `searchEvidence()` 返回 denseCosine、lexicalRank、RRF、channel、graphDepth 等原始证据，不把余弦或 RRF 当相关概率。
8. 向量暂不可用时记录 vector pending/degraded，恢复后自动补建；自动联想此时暂停，不退回词面乱猜。

### 2.5 自动记忆生产：以 `system/memory-autopilot` 取代 `sleep-runtime` 的单一职责外壳

**完整功能定义：从事件进入，到可靠记忆自动生效、替代或隔离，再到失败重试与重启恢复，整个生产过程无人值守。**

建议新包：

```text
packages/system/memory-autopilot/
  src/plugin.js
  src/memory-autopilot.js       对外的完整服务与热/冷调度
  src/event-journal.js          持久事件、批次、游标、租约、重试
  src/capture-runtime.js        热路径解析、冷路径分段抽取、来源验证
  src/auto-governance.js        去重、冲突、激活、替代、隔离
  src/task-state.js             真实文件/测试/工具结果生成项目状态
  src/index.js
  test/*.test.js
```

这些是实现模块，**不是独立插件**。原 `sleep-runtime` 的锁、游标、审计与触发逻辑迁入本插件；迁移期可由同一插件提供兼容 `sleepRuntime` 端口，旧包从组合中退役，不能新旧两套同时写库。

对外服务：

```js
observe(canonicalEvent)               // 幂等持久化并更新调度
enqueueHot({ sessionId, throughSeq })
flushHot({ sessionId, throughSeq })   // 下一模型请求前等待热事实
runCold({ trigger, limit })
replay(candidateId)                  // 按新策略自动重判
status()
```

内部 Event Journal：

- CanonicalEvent 含 `eventId=sessionId:seq`、时间、kind、actorRole、payloadRef、projectId/taskId/turnId、sourceKind。
- 完整原文先写 `raw/events` 并登记 hash，再登记 SQLite 批次；状态为 `pending → leased → done | retry_wait | dead_letter`。
- eventId 唯一；租约过期自动接管；临时错误退避且不推进游标；启动自动恢复，无需新事件“踢一下”。
- `engram-disclosure` 来源永不进入，防止记忆自我放大。

内部 Capture Runtime：

- 热路径处理明确 `remember/correct/forget` 和有真实证据的 `task-state`；不调用主模型也可完成明确偏好。
- 冷路径处理隐含偏好、经验和技能；完整事件按 token/语义边界分段，不再 `.slice(-24)`、`.slice(-12000)`。
- 每段输出 CandidateItem 与不可伪造 sourceRefs；跨段归并保留全部证据。
- CandidateItem 含 `candidateId/kind/data/operation/canonicalKey/sourceRefs/independenceKey/observedOutcome/extractor/policyVersion`。
- extractor 只产候选，无激活权限；伪造引用、秘密、系统/开发者指令和注入内容直接拒绝。

内部 Auto Governance：

1. schema、来源、scope、敏感信息验证。
2. 规范化文本 + kind + canonicalKey + scope 精确去重；重复只补证据。
3. 向量只找疑似重复；高把握等价才合并，不把相似当相同。
4. 同 canonicalKey、不同值、有效期重叠才处理替代；不同 scope/环境不互覆。
5. 用户明确持久偏好可直接激活；助手弱推测保持 dormant。
6. 经验沿用至少两条独立支持证据 + 至少一个真实 helped/hurt outcome。
7. 技能必须通过结构、资源、安全静态检查和隔离测试才激活；生成脚本不自动执行。
8. reviewer 记录为 `auto-governor:<policyVersion>`，附规则与证据，不伪装人类审核。
9. 新节点激活、旧节点 superseded、edge、review、outbox 和索引投影在同一事务；失败整体回滚。
10. 不确定结果进入 dormant/retry，后续自动处理；UI 只读展示，不设人工前置步骤。

真实库 151 条候选/草案：从隔离副本逐条自动重放，能从 raw 补证据则补，仍不足则 dormant/rejected；不一键 promote，不删除历史。

### 2.6 持续联想召回：新增一个完整的 `system/association-recall` 插件

**完整功能定义：从当前语义进入，到候选检索、图关联、可信裁决、去重、预算和语义卡输出，形成一次完整的联想。**

包内模块：

```text
packages/system/association-recall/
  src/plugin.js
  src/association-recall.js    对外完整服务与调度
  src/semantic-field.js        有界当前语义场与 snapshotHash
  src/query-planner.js         旧版无意义触发抑制 + 当前任务回退
  src/relevance-calibration.js 旧版校准、弃权、margin、更正否决
  src/graph-activation.js      一层关联、关系与深度衰减
  src/context-budget.js        统一 token 预算、整卡接纳、增量去重
  src/card-renderer.js         可辨识的极简语义卡
  src/index.js
  test/*.test.js
```

这些仍是一个插件的内部模块，不另建 Semantic Field、Context Budget 等相互离不开的插件。

对外服务：

```js
observe(canonicalEvent)                    // 任意新语义更新 semantic field
beforeModelRequest(requestContext)         // 下一请求前同步完成一次裁决
recall(snapshot, options)                  // 后台可高频计算，不代表注入
status()
```

持续触发：

1. 用户、助手可见输出、工具调用/结果、文件/任务/环境事件均调用 `observe()`。
2. pre-step 不再用最后用户消息去重；每次都生成 stepId 和有界 SemanticSnapshot。
3. snapshot 含 project/task/activeFiles/entities、latestUserIntent、visibleAssistantFocus、latestToolFocus、currentTaskState、queryText、sourceSeqRange、snapshotHash。
4. hash 未变则复用结果；时间戳和单纯 seq 增长不触发重检。
5. “继续/接着做”沿用当前项目/任务/工具焦点；完全无语义才弃权。
6. 忆痕自己的注入内容不进入 Semantic Field。

召回顺序：

```text
SemanticSnapshot
→ Query Planner
→ Index Engine 多通道候选证据
→ GAM 一层图关联与衰减
→ Relevance Calibration 校准、弃权、冲突否决
→ nodeId+revision / canonicalKey / 近重复去重
→ 负反馈与多样性控制
→ Context Budget
→ 极简语义卡 proposal
```

排序纪律：

- RRF 只融合候选，不是相关概率。
- 优先受信 reranker；否则使用与当前 embedding model 匹配的独立校准 profile。未校准时非结构锚点弃权。
- 初始护栏沿用旧版：`p<0.5 reject`、`0.5..2/3 abstain`、首条至少 `2/3`、margin 至少 `0.1`、第二条至少 `0.8`；须用独立标注集验证后冻结。
- 图激活为 `seedConfidence × relationWeight × depthDecay`，只走一层；superseded-by 不得复活旧事实。
- 热度只在已接受候选中排序，不得把低相关项推过阈值；模型自反馈降权。
- 每个排除项记录 `below_threshold/uncertain/ambiguous_margin/already_observed/negative_feedback/duplicate_cluster/budget_exhausted`。

上下文预算第一版护栏（配置初值，需真实 tokenizer 校准）：

```text
autoNewPerStep      = 300 tokens，最多 2 张新卡
autoNewPerTurn      = 800 tokens，最多 6 张新卡
requestTotalEngram  = 900 tokens（含本次保留旧卡）
explicitReadPerTurn = 1600 tokens，统一审计
graphDepth          = 1
candidatePool       = 30
```

材料规则：

- memory 短事实可直接给一句事实；长 memory 给 title + 短摘要 + ref。
- experience 给 title + 适用条件 + 核心规则；skill 给 name + description/whenToUse + ref，不自动给全文。
- 所有材料整张接纳或拒绝，不静默截断。
- 去重键为 `sessionId + contextEpoch + nodeId + revision + materialKind`。
- prepared/delivered/adopted 分开；只有宿主观察到真实模型请求包含材料，才记 adopted。
- 请求级 working memory 不永久追加到会话事件；若 DSH 当前只能持久追加，必须先改宿主请求构造，不能直接开启持续注入。
- 无命中 T0；预算耗尽停止注入，不再追加“目录”或“还有更多”。

### 2.7 安全披露：保留现有 `system/disclosure-gate` 为独立完整插件

它负责签名引用、active 再校验、open/find/read、T3 整节预算、技能资源与外部技能变更校验，不负责持续联想排序。

- Association Recall 存在时，可将已排序语义卡交给它做安全校验和 ref 签发。
- Association Recall 缺席时，Disclosure Gate 仍可服务显式 find/open/read。
- Disclosure Gate 缺席时，Association Recall 可后台计算但不得注入正文，状态为 `paused/disclosure-unavailable`。
- memory metadata 增加 `title/summary/kind/tags/updatedAt`，使显式 find 也可辨识。
- 两个插件通过版本化端口合作，互不硬启动对方。

### 2.8 DSH 集成：保留 `adapters/dsh-engram` 作为薄宿主插件

它只负责：

1. DSH 事件 ↔ CanonicalEvent 映射；具体 DSH event 名先实测，不凭空假定。
2. 每个 pre-step 调用 `memoryAutopilot.flushHot()`（若存在）、`indexEngine.syncPending()`（若存在）、`associationRecall.beforeModelRequest()`（若存在）。
3. 把返回 proposal 转为当前请求临时材料；观察真实请求以确认 adopted 和 token。
4. 接宿主 extractor/tokenizer；无精确 tokenizer 时使用保守高估估算器并记录 tokenizerId。
5. 持久 worker 由 Memory Autopilot 自己拥有，适配器只转发事件，不维护另一份队列。
6. 停挂官方技能全目录消费者；未完成时不能宣称 T0。
7. 任一业务插件缺席时跳过对应调用，其余宿主功能照常。

`server-adapter` 也改为按可用能力注册工具：没有 Memory Autopilot 就不注册 `engram_sleep`；没有 Disclosure Gate 就不注册 find/open/read，不能构造时因可选服务缺失而失败。

## 3. 插件缺席验收矩阵

| 拔掉的插件 | 必须继续工作的能力 | 只允许降级的能力 |
|---|---|---|
| association-recall | 核心、存储、自动生产、显式披露、UI | 不再自动联想注入 |
| memory-autopilot | 旧记忆读取、索引、持续联想、显式工具 | 不再自动产生新记忆 |
| index-engine | GAM、领域写入、自动生产状态保存 | 自动语义召回 paused，不能给旧结果 |
| disclosure-gate | 存储、自动生产、后台联想计算 | open/read 与正文注入关闭 |
| memory pack | experience/skill、其余索引与召回 | memory 类型不生产/不召回 |
| experience pack | memory/skill | experience 类型关闭 |
| skill pack | memory/experience | skill 类型关闭 |
| 任意 UI 插件 | 全部后台运行与模型调用 | 对应界面消失 |
| 任一基础插件 | 核心健康、无依赖插件运行 | 依赖它的功能明确 unavailable，不得崩溃/永久 pending |

每个插件都要有一个 `without-<plugin>.test.js` 或共享参数化缺席测试，验证：核心可启动、兄弟插件可 ready、无未处理拒绝、无永久等待、状态说明准确。

## 4. 核心为什么需要改：仅列下一轮讨论议题，不在本计划擅自定稿

### 4.1 当前不支持点

1. `inject` 目前表达必需服务；缺席会 pending，出现后再激活。
2. `whenReady()` 会一直等 pending；组合壳顺序 await 所有插件，导致一个缺席阻塞整体。
3. `sleep-runtime` 等现有插件硬依赖全部下游包，无法“少哪个都没关系”。
4. 目前缺少通用的可选服务发现、到来/离开订阅，以及“功能不可用但插件本身健康”的统一语义。

### 4.2 下一轮需要共同决定的核心能力

- 插件 manifest 如何区分 `required` 与 `optional` 能力。
- 可选能力的 `get/watch/status` 契约，以及提供者到来、替换、离开时的生命周期。
- `inactive/missing-dependency` 与 `pending/failed` 的状态区分，避免 `whenReady()` 永久等待。
- 组合壳如何按配置安装/省略插件，并只对关键启动错误 fail-closed。
- 通用 mutation hook / event hook 是否放 Write Gate、Event Bus 或核心；业务事件不得进入核心。
- 插件禁用/卸载后，工具、UI contribution、hook、定时器和能力 lease 如何完整释放。
- 健康与降级错误码如何统一，防止“插件 active 但功能假成功”。

核心方案未定前，可以写纯算法和宿主实证，但不开始重构组合壳，不用全局 singleton/no-op 假服务绕过核心。

## 5. 实施顺序与每步验收

### M0：核心独立性方案 + DSH 能力实证

1. 下一轮先确认 §4 的核心契约。
2. 实测 pre-step payload、`decision.messages` 是否持久化、工具结果事件、真实模型请求观察点、tokenizer、官方技能消费者停挂方式。
3. 修订蓝图：完整功能插件边界、自动治理、持续召回、语义卡和可选能力降级。
4. 验收：核心缺席测试夹具与真实 Host 证据就绪；若临时注入或停挂官方目录做不到，先补宿主端口。

### M1：Index Engine 自包含一致性切片

1. 在索引插件内部实现 projector/checkpoint/syncNode/syncPending。
2. Write Gate 增加通用可选 mutation hook；索引缺席不影响领域写入。
3. sleep 收尾 rebuild 退出正确性链路；失败显式 stale/degraded。
4. 验收：不手工 rebuild，三类领域所有生命周期写后立即可见/消失；重启补消费；故障回滚；拔掉索引后其他插件正常且召回 paused。

### M2：Memory Autopilot 热路径垂直切片

1. 持久 Event Journal、幂等、租约、重试、启动恢复。
2. 实现 remember/correct/forget 和真实 task-state；内部 Auto Governance 自动激活/替代。
3. pre-step flush 热任务，不等待冷整理。
4. 验收：无需任何人工动作，“茶 → 咖啡 → 忘记”在真实下一请求中立即可用/替代/消失；崩溃不丢不重；拔掉本插件后旧记忆仍可读可召回。

### M3：Association Recall 持续联想最小闭环

1. Semantic Field、快照 hash、任务/工具焦点和“继续”回退。
2. 接入多通道证据、保守校准、基础去重和请求级语义卡。
3. 接真实 tokenizer、预算和 adopted 观察；排除自身注入。
4. 验收：用户沉默时工具结果也可触发；同语义不重复；无关 T0；50 步无永久累积；拔掉本插件不影响其他功能。

### M4：自动治理完整化与真实库存量重放

1. 精确/语义去重、canonicalKey、scope、冲突、策略版本和原子替代。
2. 经验沿用独立证据与真实 outcome；技能接确定性验证。
3. 对现有候选自动重放，证据不足自动 dormant/rejected。
4. 验收：重复不无限增长，不同 scope 不互覆，所有决策可解释可重放，无一键全收。

### M5：冷路径与大版本项目状态

1. 完整事件分段、跨段归并和来源引用。
2. Memory Autopilot 单飞持久 worker 自动 drain，重启续跑。
3. 大版本 TaskState 使用真实 diff/test/tool 结果，原子替代旧项目状态。
4. 验收：早期约束不丢；测试失败不写成完成；冷记忆一旦生效立即索引，不等下一轮 sleep。

### M6：召回质量、官方消费者与发布硬化

1. 迁移旧 Query Planner、Calibration、图衰减、热度、Budget 纯策略和测试。
2. 用独立中英文标注集校准并冻结 profile，覆盖相关/无关/冲突/旧事实/工具错误/继续。
3. 停挂官方全目录消费者；技能禁用/退休立即生效。
4. 跑全插件缺席矩阵、并发、崩溃、模型不可用、索引损坏、长会话测试。
5. 真实 dataRoot 复制到隔离根演练，备份 DB/raw/content；派生 index 可重建，不删旧库。

## 6. 必测用例

### 6.1 功能测试

- remember/correct/forget；同义重复、不同 scope、冲突替代、证据不足。
- 同一用户回合中，工具错误 A 召回经验 A，随后文件 B 召回项目记忆 B。
- “继续”沿用任务焦点；完全无关输入零注入。
- 更正后旧 ref 失效、旧事实消失、新事实立即可见。
- 长回合早期约束保留；TaskState 不错报成功。
- 注入内容不再触发二次联想。

### 6.2 一致性测试

- 激活、替代、过期、退休后的 read-after-write。
- outbox 多事件、崩溃点、checkpoint、当前版本投影、故障整体回滚。
- 热任务慢时下一 pre-step 正确等待；冷 sleep 慢不阻塞热事实。
- 重启、worker 忙、extractor 失败、索引失败均不静默丢批次或假 succeeded。

### 6.3 插件独立性测试

- 对每个插件执行缺席、禁用、启动失败、运行中卸载和重新安装。
- 核心与其余插件始终可启动；对应 hook/tool/UI 完整撤销或恢复。
- 无永久 pending、未处理拒绝、孤儿 timer、旧 provider 复活。
- 缺少索引/披露时返回明确 paused，而不是空结果或陈旧结果。

### 6.4 上下文与真实 Host 测试

- 禁止测试启动前手工 rebuild 来绕开生产路径。
- 只有真实模型请求观察到材料才记 adopted。
- 自动卡与显式 read 统一 token 审计，整卡接纳，不混用 tokenizer。
- 50 个模型步骤后，持久历史无 Engram 自动卡累积，单请求/回合不超预算。
- 无关输入自动注入为 0；自动卡可辨识，短 memory 不再要求盲开。

## 7. 最终完成定义

只有以下链路在真实 Host 成立，才能称为目标记忆插件：

```text
完整事件已持久化
→ 热事实及时处理，冷事实自动整理
→ 自动治理只让可靠内容生效
→ 领域状态与索引一致提交
→ 用户或模型任一新语义均可触发联想
→ 低相关和不确定结果保持沉默
→ 只有增量、可辨识、预算内的材料进入下一真实请求
→ 反馈、替代、退休和重启恢复自动运行
→ 任一插件缺席，核心和其他插件仍健康运行
```

工具注册成功、sleep 能产候选、测试里手工 rebuild 后能搜到，都不算完成。

## 8. 推荐的第一刀

```text
先讨论并确认核心可选能力/缺席降级
→ Index Engine 内部投影
→ Memory Autopilot 的持久事件 + 明确 remember/correct 热路径
→ Association Recall 最小语义快照 + 请求级临时语义卡 + 硬预算
→ 真实 Host“茶 → 咖啡 → 忘记”验收
→ 拔掉三个插件分别做缺席验收
```

第一刀通过后，再扩展图关联、经验、技能和长回合冷整理。不要同时铺多个互相依赖的空壳，也不要为了赶持续召回而牺牲“一功能一插件”的边界。
