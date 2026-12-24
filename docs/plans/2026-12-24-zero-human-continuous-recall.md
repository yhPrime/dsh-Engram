# 忆痕：零人工、持续联想、写读一致、受控上下文改造实施计划

> 日期：2026-12-24
> 版本：v3（按 2026-12-24 引擎讨论定案重写；v2 基线见 git `548d13f`）
> 状态：**定稿**——2026-12-24 用户确认定稿；按 §7 顺序实施。
> 范围：`dsh-engram` v5 内核、引擎插件、记忆类型包、DSH 宿主适配器及相关 UI。
> 参考：`docs/plans/2026-12-24-session-context-pack.md`（讨论定案源）、`docs/architecture/blueprint-v5.md`（2026-12-24 已改两处）、`docs/architecture/assets/overhaul-vision.html`（愿景总图）、旧版 `.release/kernel/` 排序与预算策略、`docs/operations/k0-deep-acceptance.md`（内核实测口径）。
> 纪律：旧版只迁移纯策略与测试，不在运行时依赖 `.release`；不改旧数据根；不批量人工审核；不用提示词假装完成宿主替换；引擎不得写死记忆类型清单；文档不引入旧版 L0–L3 词汇。

## 0. 定案摘要（v3 与 v2 的差异）

本版按用户逐条确认的讨论结果重写，关键定案：

1. **内核＝组合插件们**：只留组合元能力（装配清单、依赖、生命周期/Fiber、能力槽、契约、开关清单、健康、取消/超时），不承载「做事」功能；内核改造 8 项议程见 §3。
2. **引擎 12 插件＝8 底座＋4 机制**：自动生产、图整理、召回引擎、后台任务执行（第 4 机制为新增）。「图整理」从 v2 的 memory-autopilot 治理模块与三个领域包中抽出独立成插件；「召回引擎」合并 index-engine＋disclosure-gate＋待新增的持续联想召回。
3. **L0＝原始记忆**＝未加工的会话原料（原话/事件段，对应 `raw/events` 落盘件），不是候选记忆；v5 不引入 L0–L3 词汇（只作讨论翻译）；抽取产物落为 candidate/draft 节点。
4. **8 个依赖包保持 8 个独立插件、不合并**，装配清单编为一组「引擎底座」。
5. **五条待确认项定案**（用户确认 2026-12-24）：①议程②口径＝「超时显式标记功能不可用 ＋ 依赖恢复 superseded 重激活」组合；②议程①方式＝内核层自建 optional 机制，不改 vendored Cordis；③模型侧主动维护工具（记住/更新/删除）排入 M2、作为图整理的第二写入入口，T2 元数据补标题/摘要一行，不做独立「合并冲突」工具；④M0 宿主实测只做两个断言（一轮内多次触发、跨轮不累积）；⑤蓝图剩余包清单随本计划定稿一并同步。
6. **界面**＝view-api＋ui-shell＋client-adapter 合并为一个插件（五个工作面为其内部面板）；**模型工具入口**与**宿主接入**为两个独立功能插件。
7. **排除声明**（已收回提案，本计划不采纳）：候选必须人工审核/批量 promote；引擎＝记忆＋经验＋技能＋自动生产＋召回（5 插件）；新记忆类型算进引擎；8 个依赖包合成一个「依赖插件」；引擎只含 2 机制、8 底座在外；界面外壳＋六个独立 UI 插件。
8. **运行效率四轴纳入设计**：每轮延迟、后台 CPU、启动速度、上下文计算（§4.5）；基线 M0 实测后冻结。
9. **两项拍板定案（用户 2026-12-24「按你推荐来」）**：①K8c17 处置＝A1 止血先行＋其余原样冻结给 v3 重做（不整包过渡、不 reset）；②注入方向＝受限持久注入（同卡 ID＋revision 只注一次＋每会话累计硬上限＋T0 零注入，超限停注入；宿主将来提供 loop request-only 端口时切换回请求级临时）。

## 1. 目标与验收口径

### 1.1 三条主链（闭合即完成）

| 主链 | 内容 | 对应断链（现状） |
|---|---|---|
| **自动治理** | 抽取 → 去重/冲突 → 各包判门槛 → 自动生效/拒绝/替代旧记忆 → 写入。零人工；不设人工审核关卡 | 断链 A：只产候选、无人转正，真实库 151 条全部未生效 |
| **写读一致** | 每次状态变化 → outbox 事件 → 索引增量同步（消费者＋确认）→ 晋升即召回；替代/退场即时，旧引用立即失效 | 断链 B：outbox 无生产消费者，晋升后索引仍旧，等下次 sleep 全量重建 |
| **受限披露** | 持续联想命中 → 校准/弃权/去重 → T0–T3 分级＋六道限制 → 只给增量，永不塞满上下文 | 断链 C：按轮搜最后一条消息，大版本修改后不及时，注入无硬预算 |

### 1.2 产品目标（六条）

1. **零人工参与**：自动采集、验证、去重、冲突处理、激活、替代、过期、退休、重试和恢复；不点 UI、不审核、不手动 sleep/rebuild。经验仍需多条独立证据与真实成败（自动判定）；技能草案按技能包门槛自动转正。
2. **持续语义联想**：用户输入、模型可观察步骤、工具调用、工具结果、文件与任务状态变化均可触发；同一用户回合可触发多次，也可不触发；用户说话与模型思考是平级触发来源。
3. **写入即可见**：激活、替代、过期、退休后，下一次检索立即反映新状态，不等下一次 sleep。
4. **可靠而非全收**：不确定内容自动 dormant、隔离或重试；不让 extractor 批准自己的输出。
5. **上下文硬预算**：高频联想≠高频注入；只给新的、有用的、可辨识的少量材料；请求级临时注入，不永久累积。
6. **大版本后及时更新**：项目状态依据完整事件、实际文件变化和真实测试结果更新，不只从聊天末尾猜。

### 1.3 两个工程边界

- 不读取模型隐藏推理链。「模型思考时」落实为：模型步骤之间、助手已输出文本、工具调用、工具结果及任务状态变化等**可观察语义**。
- 已发给模型的请求不能中途改写。后台可随时计算联想，但只有**下一次模型请求发出前**可以注入。

### 1.4 六道上下文限制

1. **命中≠注入**：联想命中只是候选，须过校准与预算。
2. **只给增量**：按「记忆 ID＋版本」只注入新东西，已出现的不重复。
3. **请求级临时（受限持久，M0 实测后修订）**：宿主公开扩展点无 loop request-only 临时入口，注入材料会持久入史；按定案改为——同卡（记忆 ID＋版本）只注一次、每会话累计注入硬上限、T0 无命中零注入、超限停注入；宿主将来提供临时端口时切回请求级临时。
4. **全过程硬预算**：T0–T3 共享累计 token 预算，超了整次拒绝，不截断。
5. **极简记忆卡**：默认只浮现极短记忆卡；正文显式读（T3）才给。
6. **防联想自放大**：忆痕自己注入的内容不得再作触发语义；限图遍历层数、激活次数、候选数。

### 1.5 完成定义

只有以下链路在真实 Host 成立，才能称为目标记忆插件：

```text
完整事件已持久化
→ 热事实及时处理，冷事实自动整理（图整理按各包门槛自动定状态）
→ outbox 事件 → 索引增量同步（消费者＋确认）
→ 用户或模型任一新语义均可触发联想，下一请求前完成注入
→ 低相关和不确定结果保持沉默（校准弃权）
→ 只有增量、可辨识、预算内的材料进入下一真实请求
→ 反馈、替代、退休和重启恢复自动运行
→ 任一插件缺席，核心和其他插件仍健康运行（缺失即降级，不得假成功）
```

工具注册成功、sleep 能产候选、测试里手工 rebuild 后能搜到，都不算完成。

## 2. 已定架构总览

### 2.1 引擎 12 插件（8 底座＋4 机制）

| 分组 | 插件 | 职责 | 现状来源 |
|---|---|---|---|
| 底座 | `sqlite-store` | SQLite 事务、迁移、单写者、在线备份 | 保留 |
| 底座 | `content-fs` | 原文/事件段、blob、技能版本内容仓（SHA-256） | 保留 |
| 底座 | `schema-registry` | 类型 schema 与版本验证 | 保留 |
| 底座 | `gam-graph` | GAM 节点、revision、edge、outbox；不知道谁消费 | 保留 |
| 底座 | `write-gate` | 通用写入校验、幂等、事务；提供可选 mutation hook | 保留 |
| 底座 | `governance` | 来源、证据、反馈、review、run、audit 通用持久记录 | 保留；清理未用的 `gamGraph` 声明 |
| 底座 | `feature-switch-hub` | 功能开关登记与依赖感知生效值（前端渲染、后端执行） | 保留 |
| 底座 | `embedding-local` | 本地确定性多语言向量、可注入 provider | 保留 |
| 机制 | **后台任务执行**（新） | 定时调度、单飞锁、游标、租期、幂等、退避、失败不丢、启动恢复 | 从 `sleep-runtime` 私有机器外提 |
| 机制 | **自动生产** | 触发与抽取：L0 原料→candidate/draft；Event Journal 持久化 | `sleep-runtime` 改写 |
| 机制 | **图整理**（新） | 原始条目→GAM：归主题、判重判冲突、建边、挂来源证据、按类型门槛定状态、时效 TTL、范围/环境元数据；所有写入方式共用 | 散在 sleep-runtime 治理与三个领域包，抽出新建 |
| 机制 | **召回引擎** | 建索引、检索、联想、排序、控制注入量、按引用读取正文（T0–T3） | 合并 `index-engine`＋`disclosure-gate`＋新增持续联想召回 |

引擎不写死记忆类型清单，通过能力槽与 manifest 自动发现（§3-⑤）。

### 2.2 内核边界（组合插件们）

内核只保留：装配清单、依赖解析、插件与 Fiber 生命周期、dispose/取消、独占能力槽、契约与版本、Feature Switch Manifest schema、配置与健康隔离。**不承载「做事」功能**；不认识 memory、experience、skill。改造议程见 §3。

### 2.3 引擎外插件

| 插件 | 职责 |
|---|---|
| 记忆类型插件 | 记忆/经验/技能——只留各自 schema、门槛与生命周期规则；未来：Persona · Image · Video · Emotion · Social · 第三方（蓝图 §9，extension manifest / ports 接入，不改核心） |
| 界面（合并） | view-api＋ui-shell＋client-adapter 合并；五个工作面＝知识地图/星图、沉淀台、技能管理、运行轨迹、控制台 |
| 模型工具入口 | 独立功能插件：find/open/read/feedback/sleep＋维护工具（M2 起：记住/更新/删除） |
| 宿主接入 | 独立功能插件：Server Adapter 薄层（DSH hooks/tools/routes/ctx） |
| 第三方 | 围绕引擎工作，缺席无碍 |

### 2.4 L0 定义与数据流

- **L0＝原始记忆**＝未加工的会话原料（原话/事件段），v5 落点为 `raw/events/YYYY/MM/<session>/<seqFrom>-<seqTo>.jsonl.zst`（先完整落盘再登记）。不是候选记忆。
- 抽取产物落为 GAM `candidate`/`draft` 节点；图整理按各类型门槛定状态。
- 主数据流：

```text
L0 原料（会话事件段）
→ 自动生产：抽取 → candidate/draft
→ 图整理：归主题 · 判重判冲突 · 建边 · 挂来源证据 · 按类型门槛定状态 · TTL
→ GAM（write-gate 唯一入口，写 outbox 事件）
→ 召回引擎：索引增量同步（消费＋确认）→ 联想检索 → 校准弃权 → 去重反馈 → 预算
→ T0–T3 披露（下一模型请求发出前注入）
```

### 2.5 缺席降级总原则

- 缺失即降级、不得假成功：缺少哪个能力，就只关闭对应能力，其他能力继续。
- 状态明确为 `active / paused / unavailable / degraded`，不用空结果掩盖故障。
- 任一插件缺席不得拖垮核心与其他插件；组合壳只对关键网关（存储）fail-closed（不写不注入）。
- 关键网关＝存储（sqlite-store/content-fs）；其余全部允许缺席。

## 3. 内核改造 8 项议程

| # | 议题 | 现状实测 | 目标行为（含定案） | 验收判据 |
|---|---|---|---|---|
| ① | 依赖必需/可选 | `inject` 只有必需；拔任一领域包 → sleep/command/server-adapter/client-adapter 全 pending | **内核层自建 optional 机制（定案），不改 vendored Cordis**：manifest 声明 `optional:[...]`；缺席→插件照常 active、对应能力标记 unavailable；提供者到来/离开有订阅；与 activation/superseded/health 记录同层实现 | `without-<plugin>` 夹具：可选依赖缺席插件仍 active 且状态准确；无永久 pending、无未处理拒绝 |
| ② | 等待超时＋显式状态 | 等依赖不受 `timeoutMs` 约束（900ms 仍无声 pending） | **定案组合**：等待有上限（沿用默认 30s，可配）；超时→显式标记「功能不可用」（`unavailable/missing-dependency`），不再无声等待；依赖恢复→**superseded 自动重激活**（保持 k0-deep-acceptance §5-1 口径，124/124 已测；不做「超时一律隔离」）；`whenReady` 语义与超时状态对齐 | 200ms 超时探针在超时点报出明确状态与 error；依赖恢复后自动重激活；拔插件矩阵全绿 |
| ③ | 组合壳按清单装配 | `createEngramRuntime` 写死 19 插件、任一失败整体关闭 | 按装配清单装载（分组：引擎底座/机制、记忆类型、普通插件）；允许省略；仅关键网关（存储）缺席/失败整体拒绝（fail-closed：不写不注入） | 拔任一非存储插件其余启动正常；存储失败整体拒绝且错误明确 |
| ④ | 拆三个捆绑点 | command-api/sleep/server-adapter 硬依赖全下游 | `command-api` 按领域拆开注册；`server-adapter` 检索/读取工具不再依赖 sleep；`sleep-runtime`（自动生产）把三个领域包＋索引改为可选依赖 | 拔任一领域包后 command/server/自动生产仍 active（对应能力降级） |
| ⑤ | 自动发现记忆类型 | 自动生产写死「记忆、经验、技能」，少一个都不启动 | 引擎通过能力槽（`engram.memory` 等）＋extension manifest/ports 自动发现已装类型；全缺席→`paused/no-domain-pack` 不拖住系统 | 新增/拔掉一个类型包无需改引擎代码 |
| ⑥ | 能力槽/契约登记启用 | `capabilities`/`contracts` 生产登记数为 0 | 生产代码实际登记能力槽与契约版本；与 ⑤ 共用 | 登记数>0；契约冲突/重复按既有审计语义拒绝 |
| ⑦ | 两个落点 | 无 | **定案**：后台任务执行→引擎第 4 机制插件（§4.1）；ContextProjector→内核只登记端口（能力槽/契约），投影实现并入召回引擎（§4.4，保持蓝图 §9「内核只预留」口径） | 端口登记可通过能力槽发现；投影实现缺席不影响其余召回 |
| ⑧ | 蓝图两处同步修改 | 蓝图与讨论冲突 | **已完成**（commit `b50925e`）：§1/§5.1 改为按各包门槛自动生效、技能草案自动转正；§3/§10 界面合并为单一插件（HTML 快照同改） | 剩余包清单同步见 §6 |

实现约束：内核自建 optional 机制不得动 `vendor/cordis-core.js` 的 DI 解析核心；业务事件不进内核。

## 4. 引擎四机制设计

### 4.1 后台任务执行（新插件，三机制共用底座）

- **职责**：定时调度（会话静默/结束、定时、手动）、单飞锁、持久游标、租约、幂等、指数退避、失败不丢游标、启动自动恢复。蓝图 §5.1 的「单飞锁、幂等、失败不丢游标、单条隔离、审计模型与花费」在此统一实现。
- **来源**：`sleep-runtime` 现有的锁/游标/审计机器外提为通用服务；自动生产、索引同步、时效（TTL）清扫、ContextProjector 常驻投影都跑在它上面。
- **对外**：`schedule(job)`、`lease(id)`、`cursor`、`jobs/status`。
- **缺席时**：自动生产仅保留事件驱动的热路径（pre-step 触发），冷整理、定时清扫、常驻投影降级为 `paused/scheduler-unavailable`。

### 4.2 自动生产（`sleep-runtime` 改写）

**完整功能：从事件进入，到可靠候选产出，全部无人值守。治理不在此插件（归图整理）。**

包内模块（v2 保留）：`event-journal.js`（持久事件、批次、游标、租约、重试）、`capture-runtime.js`（热/冷路径抽取）、`plugin.js`。

- **Event Journal**：CanonicalEvent 含 `eventId=sessionId:seq`、时间、kind、actorRole、payloadRef、projectId/taskId/turnId、sourceKind；完整原文先写 `raw/events` 并登记 hash，再登记 SQLite 批次；状态 `pending → leased → done | retry_wait | dead_letter`；eventId 唯一、租约过期自动接管、临时错误退避不推进游标、启动自动恢复。`engram-disclosure` 来源永不进入（防自我放大）。
- **Capture Runtime**：热路径处理明确 remember/correct/forget 与有真实证据的 task-state，不调主模型也能完成明确偏好；冷路径处理隐含偏好、经验、技能，完整事件按 token/语义边界分段（不再 `.slice(-24)`/`.slice(-12000)`）；每段输出 CandidateItem（`candidateId/kind/data/operation/canonicalKey/sourceRefs/independenceKey/observedOutcome/extractor/policyVersion`）与不可伪造 sourceRefs；extractor 只产候选、无激活权限；伪造引用、秘密、系统/开发者指令和注入内容直接拒绝。
- **触发**：会话静默/结束、定时、手动（经后台任务执行调度）；热路径下一模型请求前 `flushHot()` 等待。
- **对外**：`observe(canonicalEvent)`、`enqueueHot({sessionId,throughSeq})`、`flushHot(...)`、`runCold({trigger,limit})`、`status()`。
- **缺席时**：旧记忆仍可读可召回，只是不再自动产生新记忆。

### 4.3 图整理（新插件）

**完整功能：把抽取产物整理进 GAM——归主题、判重判冲突、建边、挂来源证据、按各类型门槛定状态，并维护时效与范围元数据。所有写入方式（自动提取、模型工具写入、界面录入）共用同一条整理管线。**

- **Auto Governance 规则**（v2 §2.5 迁入）：
  1. schema、来源、scope、敏感信息验证。
  2. 规范化文本＋kind＋canonicalKey＋scope 精确去重；重复只补证据。
  3. 向量只找疑似重复；高把握等价才合并，不把相似当相同。
  4. 同 canonicalKey、不同值、有效期重叠才处理替代；不同 scope/环境不互覆。
  5. 用户明确持久偏好可直接激活；助手弱推测保持 dormant。
  6. 经验沿用至少两条独立支持证据＋至少一个真实 helped/hurt outcome。
  7. 技能必须通过结构、资源、安全静态检查和隔离测试才激活；生成脚本不自动执行。
  8. reviewer 记录为 `auto-governor:<policyVersion>`，附规则与证据，不伪装人类审核。
  9. 新节点激活、旧节点 superseded、edge、review、outbox 与索引投影在同一事务，失败整体回滚。
  10. 不确定结果进 dormant/retry，后续自动处理；UI 只读展示，不设人工前置步骤。
- **时效与元数据**：expired/TTL 定状态（蓝图 §5.2/§6/§9）；标注范围/环境/时效元数据，供检索过滤（检索按「范围、状态、时效、环境」过滤）。
- **类型门槛端口**：图整理只提供通用状态机与通用操作（生效/拒绝/替代/过期/退休），**各记忆类型的门槛与生命周期规则留在各自包内**（§5），经版本化端口调用；类型包缺席则跳过该类型。
- **模型维护工具为第二写入入口（M2 定案）**：记住/更新/删除走同一条图整理管线；不做独立「合并冲突」工具——判重判冲突由图整理自动处理，真歧义走 governance 反馈。
- **151 条积压**：从隔离副本逐条自动重放，能从 raw 补证据则补，仍不足则 dormant/rejected；不一键 promote，不删除历史。

### 4.4 召回引擎（合并 index-engine＋disclosure-gate＋持续联想召回）

**完整功能：从建索引、检索、联想、排序、注入预算到按引用读取正文，一条完整链路。**

包内模块（均为内部模块，不是独立插件）：

```text
src/index-engine.js        查询、upsert/remove/rebuild、单节点同步
src/index-projector.js     outbox 消费、checkpoint、启动补消费
src/index-schema.js        派生表与迁移
src/semantic-field.js      有界当前语义场与 snapshotHash
src/query-planner.js       旧版无意义触发抑制＋当前任务回退
src/relevance-calibration.js 旧版校准、弃权、margin、更正否决
src/graph-activation.js    一层关联、关系与深度衰减
src/context-budget.js      统一 token 预算、整卡接纳、增量去重
src/card-renderer.js       可辨识的极简语义卡
src/disclosure.js          T0–T3 分级、签名引用、active 再校验、预算整拒、资源校验
src/projector-port.js      ContextProjector 投影实现（内核只登记端口）
```

- **索引一致性**（M1）：`syncPending()/syncNode(nodeId)/status()/rebuildAndVerify()`；`engram_projection_checkpoints(consumer,last_outbox_id,updated_at)`，索引写与 checkpoint 同 SQLite 事务；write-gate 提供通用可选 mutation hook（索引缺席不影响领域写入）；outbox 按 id 顺序消费、同批同节点只投影当前最终版本；启动/后台恢复/召回前均可 `syncPending()`，sleep 收尾 rebuild 退出正确性链路、失败显式 degraded；向量暂不可用记 vector pending/degraded、恢复自动补建，不退回词面乱猜。
- **持续触发**：用户、助手可见输出、工具调用/结果、文件/任务/环境事件均 `observe()`；pre-step 每次生成 stepId 与有界 SemanticSnapshot（含 project/task/activeFiles/entities、latestUserIntent、visibleAssistantFocus、latestToolFocus、currentTaskState、queryText、sourceSeqRange、snapshotHash）；hash 未变复用结果；「继续/接着做」沿用当前项目/任务/工具焦点；完全无语义才弃权；忆痕自己的注入内容不进 Semantic Field。
- **召回顺序**：SemanticSnapshot → Query Planner → 多通道候选证据 → GAM 一层图关联与衰减 → Relevance Calibration（校准/弃权/冲突否决）→ nodeId+revision/canonicalKey/近重复去重 → 负反馈与多样性控制 → Context Budget → 极简语义卡 proposal。
- **排序纪律**（旧版继承）：RRF 只融合候选不是相关概率；优先受信 reranker，否则独立校准 profile，未校准非结构锚点弃权；初始护栏沿用旧版 `p<0.5 reject`、`0.5..2/3 abstain`、首条≥2/3、margin≥0.1、第二条≥0.8，须独立标注集验证后冻结；图激活＝`seedConfidence × relationWeight × depthDecay` 只走一层，superseded-by 不得复活旧事实；热度只在已接受候选中排序，模型自反馈降权；每个排除项记录排除原因（`below_threshold/uncertain/ambiguous_margin/already_observed/negative_feedback/duplicate_cluster/budget_exhausted`）。
- **预算第一版护栏**（配置初值，需真实 tokenizer 校准）：`autoNewPerStep=300 tokens/最多 2 张新卡`、`autoNewPerTurn=800/最多 6 张`、`requestTotalEngram=900（含保留旧卡）`、`explicitReadPerTurn=1600`、`graphDepth=1`、`candidatePool=30`。
- **材料与披露**（disclosure 契约整体并入）：memory 短事实给一句、长 memory 给 title＋短摘要＋ref（**T2 补 title/摘要一行**）；experience 给 title＋适用条件＋核心规则；skill 给 name/description/whenToUse＋ref 不自动给全文；T0 无命中零注入；T1 固定预算短引用；T2 显式 open/find 才看索引（正文不给）；T3 显式 read 才给正文、整节必给、预算不足整次拒绝不截断；脚本只列路径显式读取才给内容且永不自动执行；使用结果反馈进 governance；去重键 `sessionId+contextEpoch+nodeId+revision+materialKind`；prepared/delivered/adopted 分开，只有宿主观察到真实模型请求包含材料才记 adopted；请求级 working memory 当前宿主只能持久入史（M0 实测）→ 按受限持久口径：同卡只注一次＋每会话累计注入硬上限（初值 M3 实测后冻结）＋T0 零注入＋超限停注入；宿主将来提供 loop request-only 端口时切回请求级临时。；无命中 T0、预算耗尽停止注入不追加「目录」。
- **ContextProjector**：常驻投影实现放本插件（内核只登记端口）；固定预算、来源、开关、政策。
- **缺席时**：检索、联想、披露整体关闭（`paused/disclosure-unavailable`）；存储、写入、自动生产、图整理继续。

### 4.5 运行效率设计

原则：**热路径限期、后台预算、启动即用、上下文有界；宁可本轮 T0，不可拖慢用户请求。** 四轴均配验收。

**轴 1 · 每轮对话延迟（热路径）**
- `observe()` 只做有界语义场维护＋snapshotHash（微秒级），不触发检索；hash 未变复用上次结果。
- 下一请求前只消费后台预计算结果：deadline 内命中最新结果→注入；未就绪/超时→T0；绝不阻塞请求、绝不把错误抛进请求。
- 热路径三个调用（flushHot / syncPending 有界批 / consumeRecall）各有软时间预算；超预算跳过并记 degraded。
- 不调主模型：自动预取、校准弃权（蓝图 §5.2）；嵌入结果按 snapshot 缓存。
- 检索量级护栏：查询文本长度上限、`candidatePool=30`、`graphDepth=1`。

**轴 2 · 后台 CPU 占用**
- 后台任务执行统一调度：单飞、批量、退避；仅在会话静默/结束/空闲时跑，活跃对话中暂停或降频；重启续跑不空转。
- 冷抽取/治理/批量嵌入/全量重建全在后台；模型与花费进 governance 审计。
- 前台让路：热 flushHot 到来时后台索引同步可检查点中断，不抢 CPU。
- sleep 收尾**全量 rebuild**（现状最大浪费）改增量：outbox 按 id 批量消费＋checkpoint＋单节点同步（M1）。

**轴 3 · 启动速度**
- 内核 8 项（①②③）先消灭「等依赖最长 30s 无声 pending」——启动变慢的最大已知项。
- 启动不重建索引：只按 checkpoint 有界补消费；插件 ready 不等索引追平，索引状态 `indexing → ready`，未追平前查询明确 paused。
- 向量等派生结构懒加载/后台预热；启动路径只做装配＋存储打开（WAL，无全表扫描）。

**轴 4 · 上下文计算开销**
- 语义场严格有界：事件数＋字符数窗口上限（初值 M0 实测后冻结）；超窗只留最新与高激活节点，不扫全史。
- 查询文本长度上限（旧版 query-planner 口径）；token 估算用保守估算器，不每步调 tokenizer，仅最终材料精算。
- 事件按 seq 区间读取（游标），不做 `.slice(-24)/.slice(-12000)` 式全量扫描。
- 注入去重按「记忆 ID＋版本」增量；50 步无永久累积（§1.4）。

**验收口径（四轴共用）**：M0 实测四轴基线——每请求前处理 P50/P95、后台 CPU（活跃/静默两态）、启动 ready P50/P95（含缺插件场景）、上下文扫描开销；数字不预设。M3 冻结延迟预算并加断言（超预算自动降级 T0、不阻塞）。M6 全链路性能回归（50 步、数百步长会话、冷启动、索引损坏恢复）。

**实现语言选型（2026-12-22 已定，本轮重申）**：内核/引擎保持 JavaScript（Node ≥24）——引擎须与 DSH 宿主同进程共享 ctx、Cordis Fiber/DI 与工具生态；`node:sqlite` 底层即 C 实现，本地向量为确定性 hash n-gram（微秒级），请求链路主延迟在模型生成与网络，不在纯计算。Rust/Python 仅可作**可选 native 加速模块或子进程**：须先经 M0/M3 实测证明热点是纯 CPU 计算（如大批量向量重建）再评估；native addon 须无状态纯函数、worker 隔离（崩溃不连坐内核）、可插拔（缺席系统照常）。不上 Rust 主线。Java 排除：JVM 与 Node 集成须独立进程或 GraalVM 桥，交付与内存成本高、本链路上无收益。Python 保留一席：仅在需要真实语义嵌入模型（质量需求压过确定性需求）时，以持久 worker/子进程 provider 形态引入——`embedding-local` 已有可注入 provider 口子，缺省回退确定性 hash n-gram，缺席不影响系统。TypeScript 不迁源码、不引构建步骤：仅可在 contracts 包试点 noEmit 类型核对（`.d.ts` 契约声明、CI 一步），时机在 M1 之后视契约漂移是否反复出现再定；运行时保持纯 JS（宿主 Node 版本不可控，不发 `.ts` 源码）。

## 5. 记忆类型插件

- 记忆/经验/技能三个包保留为引擎外独立插件，只留：schema 与数据格式、生效门槛、生命周期规则、类型专属资源（如技能内容仓与外部技能解析）。
- 通用状态机与通用操作（生效/拒绝/替代/过期/退休、事务性、outbox 写入）在图整理，各包经门槛端口接入；插件缺席→该类型不生产/不召回，其余类型不受影响。
- 未来类型（Persona/Image/Video/Emotion/Social/第三方）按蓝图 §9 只设计封存；接入方式＝extension manifest / ports＋开放命名空间能力槽，不改核心、引擎不写死清单。
- 外部技能：只读扫描、alias、overlay、严格 frontmatter 解析、T2/T3 变化即 changed 重建（现有 K8c 实现口径保留，属 skill 包职责）。

## 6. 文档同步

- **已完成**（`b50925e`，蓝图文字版＋HTML 快照）：§1/§5.1 自动生效语义；§3/§10 界面合并为单一插件。
- **随本计划定稿一并同步**（定案⑤，避免改两遍）：蓝图 §3 系统插件清单按引擎 12 插件更名；§5 三机制描述按四机制＋图整理更新；§7 技能管理与工作台归属措辞；HTML 快照同改。
- 纪律：文档随代码同一提交批次；断言与 UI 措辞变化同步常量与测试。

## 7. 里程碑（沿用 v2 顺序，更新包划分）

### M0 前置：核心方案已定 ＋ DSH 能力实证

1. 核心契约以本计划 §3 为准（已定案），不再留议题。
2. 实测 pre-step payload、`decision.messages` 是否持久化、工具结果事件、真实模型请求观察点、tokenizer、官方技能消费者停挂方式。
3. **宿主注入两断言（定案④）**：①「一轮内多次触发」——用户说完话后、工具结果后能否再次注入；②「跨轮不累积」——临时注入不进会话历史、T0 无命中仍零注入。K8c2 已验证「每轮开始前注入 decision.messages」可行，M0 只补这两条。
4. 实测运行效率四轴基线：每请求前处理 P50/P95、后台 CPU（活跃/静默两态）、启动 ready P50/P95（含缺插件场景）、上下文扫描开销（§4.5，数字实测后冻结）。
5. 验收：核心缺席测试夹具与真实 Host 证据就绪；临时注入或停挂官方目录做不到时，先补宿主端口，不绕过。

### M1：召回引擎内索引一致性切片

1. projector/checkpoint/syncNode/syncPending；write-gate 通用可选 mutation hook；索引缺席不影响领域写入。
2. sleep 收尾 rebuild 退出正确性链路；失败显式 stale/degraded。
3. 验收：不手工 rebuild，三类领域所有生命周期写后立即可见/消失；重启补消费；故障回滚；拔掉索引后其他插件正常且召回 paused。

### M2：自动生产热路径＋图整理第一版＋模型维护工具

1. 持久 Event Journal、幂等、租约、重试、启动恢复（后台任务执行底座）。
2. remember/correct/forget 与真实 task-state；图整理自动激活/替代（类型门槛经端口调用）。
3. **模型维护工具（记住/更新/删除）作为图整理第二写入入口**；**T2 元数据补 title/摘要一行**。
4. pre-step flush 热任务，不等待冷整理。
5. 验收：无需任何人工动作，「茶 → 咖啡 → 忘记」在真实下一请求中立即可用/替代/消失；模型工具写入与自动生产走同一整理管线（重放可证明）；崩溃不丢不重；拔掉本插件后旧记忆仍可读可召回。

### M3：持续联想最小闭环

1. Semantic Field、快照 hash、任务/工具焦点和「继续」回退。
2. 接入多通道证据、保守校准、基础去重、请求级语义卡。
3. 接真实 tokenizer、预算、adopted 观察；排除自身注入。
4. 验收：用户沉默时工具结果也可触发；同语义不重复；无关输入 T0；50 步同卡不重复注入、每会话累计注入在硬上限内；每请求前处理在冻结的延迟预算内、超预算自动 T0 不阻塞；拔掉本插件不影响其他功能。

### M4：自动治理完整化与真实库存量重放

1. 精确/语义去重、canonicalKey、scope、冲突、策略版本、原子替代；时效 TTL 与范围/环境元数据。
2. 经验沿用独立证据与真实 outcome；技能接确定性验证。
3. 对现有 151 条候选/草案从隔离副本自动重放：能从 raw 补证据则补，仍不足 dormant/rejected。
4. 验收：重复不无限增长；不同 scope 不互覆；所有决策可解释可重放；无一键全收、不删除历史。

### M5：冷路径与大版本项目状态

1. 完整事件分段、跨段归并、来源引用。
2. 自动生产单飞持久 worker 自动 drain（后台任务执行调度），重启续跑。
3. 大版本 TaskState 使用真实 diff/test/tool 结果，原子替代旧项目状态。
4. 验收：早期约束不丢；测试失败不写成完成；冷记忆一旦生效立即索引，不等下一轮 sleep。

### M6：召回质量、官方消费者替换与发布硬化

1. 迁移旧 Query Planner、Calibration、图衰减、热度、Budget 纯策略和测试。
2. 独立中英文标注集校准并冻结 profile（相关/无关/冲突/旧事实/工具错误/继续）。
3. 停挂官方全目录消费者（P0 硬前置，做不到不宣称 T0）；技能禁用/退休立即生效。
4. 全插件缺席矩阵、并发、崩溃、模型不可用、索引损坏、长会话测试。
5. 真实 dataRoot 复制到隔离根演练，备份 DB/raw/content；派生 index 可重建，不删旧库。

### M0 实测记录（2026-12-24 收口）

- **内核①②**（议程①②）：已实现并签收提交（git `48f50d7`＋`ad06607`；两轮独立复核，P1-1 发现→修复→复验闭合，141/141×3、必败臂验证）。成果：`optional:[...]` 声明、`dependencyTimeoutMs`（默认 30000，0/null 关闭）、超时→`unavailable/missing-dependency`＋`DEPENDENCY_TIMEOUT`、依赖恢复 superseded 重激活、handle/kernel/插件内三入口订阅。
- **宿主实测**（隔离 DSH 0.3.0-rc.5）：①宿主能一轮内多次触发，当前插件不能（`lastUserMessage` 对空 batch 返回 undefined＋seen 去重）；②**注入持久化、跨步跨轮累积，公开扩展点无 loop request-only 临时入口——「请求级临时注入」当前宿主做不到（硬阻塞）**；T0 新会话零注入成立；`tools/result` 等工具事件可得；`llm/stream` 可作 adopted 观察点；tokenizer 仅固定启发式（4 字符/token）；官方技能消费者停挂在隔离环境经 `--patch` overlay 有效，真实 profile 待授权另验。
- **四轴现状基线**（HEAD `9c9fe26`，全部实测，证据 `_tmp/m0-baseline/`）：pre-step 自身 0.28ms 空/1.44ms 命中（P50；宿主瀑布 45–49ms 为主）；1k/10k 节点全量 rebuild ≈0.38s/16–20s（单核满载，M1 增量索引的最大动机）；冷启动 ready ≈52ms；缺必需依赖仍等满 ~30s（已显式 unavailable，组合壳应配短超时）；上下文扫描微秒~毫秒级非热点。
- **两项已定案（用户 2026-12-24「按你推荐来」）**：①K8c17 处置＝A1 先行＋冻结给 v3；②注入方向＝受限持久注入（见 §0-9）。

### 必测用例摘要

- 功能：remember/correct/forget；同义重复、不同 scope、冲突替代、证据不足；同回合工具错误 A 召回经验 A、随后文件 B 召回项目记忆 B；「继续」沿用任务焦点；更正后旧 ref 失效、新事实立即可见；注入内容不触发二次联想。
- 一致性：激活/替代/过期/退休后 read-after-write；outbox 多事件、崩溃点、checkpoint、故障整体回滚；热任务慢时下一 pre-step 正确等待；重启不静默丢批次、不假 succeeded。
- 插件独立性：每个插件缺席/禁用/启动失败/运行中卸载/重装；对应 hook/tool/UI 完整撤销；无永久 pending、未处理拒绝、孤儿 timer、旧 provider 复活；缺索引/披露返回明确 paused 而非空结果或陈旧结果。
- 上下文与真实 Host：禁止测试启动前手工 rebuild 绕开生产路径；只有真实模型请求观察到材料才记 adopted；自动卡与显式 read 统一 token 审计；50 步后持久历史无自动卡累积；无关输入自动注入为 0。

### 第一刀（推荐顺序）

```text
内核 optional＋超时状态＋清单装配（§3-①②③ 夹具先行）
→ 召回引擎索引一致性切片（M1）
→ 自动生产热路径＋图整理第一版＋维护工具（M2）
→ 持续联想最小闭环＋请求级临时语义卡＋硬预算（M3）
→ 真实 Host「茶 → 咖啡 → 忘记」验收
→ 拔插件缺席矩阵验收
```

## 8. 风险、待实测与未决项

| # | 项 | 性质 |
|---|---|---|
| 1 | 宿主临时注入可行性（M0 两断言） | 已实测：公开入口不可行；方向已定＝受限持久注入（§0-9），M3 落实 |
| 2 | tokenizer 与预算初值需真实校准 | 护栏初值，M3 校准 |
| 3 | 内核自建 optional 机制的设计复杂度（与 activation/superseded/health 交互） | 实现风险，夹具先行 |
| 4 | superseded 重激活会多启动一次 | 已定口径，按 k0-deep-acceptance §5-1 执行 |
| 5 | 151 条重放规则细节（隔离副本、补证据口径） | M4 内定 |
| 6 | 官方技能消费者停挂 P0 硬前置未验证 | 蓝图 §8；做不到 T0 不成立 |
| 7 | 蓝图剩余包清单同步 | 随本计划定稿一并改（§6） |
| 8 | K8c17 未提交改动与本计划的取舍 | 新计划批准实施时，先只读评估未提交 K8c17 改动如何处置，不擅自 reset（见 `docs/operations/k8c17-pause-handoff.md` §5） |
| 9 | 真桌面签收与隔离真实 Web 验收 | 收尾门禁 |
| 10 | 运行效率四轴基线 | 已实测（见 M0 实测记录）；M3 冻结预算与断言 |

本计划已定稿（2026-12-24 用户确认）。开发解冻按 `docs/operations/k8c17-pause-handoff.md` 约定：用户明确「继续」后按 §7 顺序实施；实施前不启动服务、不写生产数据。
