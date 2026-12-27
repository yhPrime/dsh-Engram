# Engram v5 发布硬化：已知缺口与 P2 处置台账

> **状态（2026-12-26）：开发态私有工作区，不发布。** 适用基线 `16b39148b503d15680c07dece7f1019cfaa511a1` 之上的 M6-4 文档批次。用户授权 lead 按最优解裁定：版本号不升；保持 `private:true` 全 25 包；不 tag/push/publish、不改 GitHub；契约缺口只做文档声明；文档类 P2 立即修，代码级 P2 全部登记延后。本台账不是已修复清单，也不把延后项降格为通过。

## 1. 当前裁定与边界

- **发布形态：** 根包与 25 个 workspace 包均 `private:true`；25 个 workspace manifests 均 `MIT`，根仓库随附 MIT LICENSE（根 manifest 无 `license` 字段），仍是开发态。版本不升、保持现状：根 `0.0.0`；workspace 为 22 个 `0.1.0-k*` ＋ 3 个 `0.1.0-m*`，实际各包版本保持原值。实际发布版本、产物边界（全 25 包/单包/GitHub 附件）留待用户发起发布时另行裁定。
- **证据门禁：** 最终功能门禁为全仓 **1176/1176/0**、disclosure-gate 三连 **111/111/0**、server-adapter **30/30/0**、dsh-engram **154/154/0**，均 exit 0。M6-4 只改发布文档并在隔离 scratch 复查 tarball，不改产品源码、测试、版本或 lockfile；详细结果见 [m6-4-release-hardening.md](m6-4-release-hardening.md)。
- **不宣称：** 真实 provider/model 请求接收或语义采用、真实 tokenizer/计费、真实浏览器/desktop UI 的每个交互路径、外部服务与跨平台行为。S4 仅证明隔离已安装 DSH headless 进程＋无凭据脚本化本地 adapter 的观察点。

## 2. 本次文档类 P2：已修或已明确口径

| ID | 来源 | 处置与落点 |
|---|---|---|
| DOC-1 | M6-3 review P2-1 的措辞部分 | [dsh-engram README](../../packages/adapters/dsh-engram/README.md) 的 M6-3 段删除“never poison a retry”绝对承诺：明确只有成功 append 才置 per-agent 去重；真实 gate 在 `semanticCard` 已 prepared/charged/observed 后再失败不会退款、回滚，也不保证该消息下一次再出卡。行为问题仍见 §3 DEF-1。 |
| DOC-2 | M6-2 review P2-2 | [disclosure-gate README](../../packages/system/disclosure-gate/README.md) 的 M6-2 段写清分母：实测 real 22、preflight 17，差 5；`5/17≈29.4%` 是相对 raw preflight 的上调比例（“≈29%”简称），`5/22≈22.7%` 才是相对 real 的低于比例。冻结字段名 `approxUnderestimationPercent:29.4` 为兼容不改，只注明读法、系数与未校准状态不变。 |
| DOC-3 | M6-3 review P2-3 的冻结面措辞 | 同 README M6-3 段改为：六个既有 prototype **成员名与实现**不变，但 prototype 对象自身不冻结、旧方法保持默认 writable/configurable；冻结的是契约 descriptor/method array，新增的四个 own metadata 方法才是 non-writable/non-configurable。旧 M3b/M3c 段标成历史边界，不再说 host wiring 仍被 dirty 阻塞。 |
| DOC-4 | M6-3 review P2-3 的旧 README 段落 | [dsh-engram README](../../packages/adapters/dsh-engram/README.md) 的 K8c-2 段加历史注记并把已替换的 propose 流、dirty/unfreeze 状态改为历史事实；当前 pre-step 以 M6-3 段为准。[server-adapter README](../../packages/adapters/server-adapter/README.md) 加阅读注记并同步旧 arity/default 装配描述，保留 K8a 历史契约针脚和 M6-3 段。 |
| DOC-5 | M6-2 review P2-1 的文档边界 | 同 README 的 conservative 段明确 signed-ref 识别只接受 ASCII 空白/串首尾边界，标点紧邻的任意 audited-read prose 不保证乘系数；产品正则不改，见 DEF-3。 |
| DOC-6 | M3b review P2-2/P2-3 | README 已有 charged-LRU 与 reserved per-step knob 说明，本次重新核对并保留：仅成功扣账创建/刷新 recency，读取与拒绝不刷新；`autoNewPerStepCards` 为未来多卡预留、当前每次至多一卡。 |
| DOC-7 | M3b review P2-5 | README 与源码已是配对校验＋typed 溢出检查：仅注入 `tokenizerId` 不给 `countTokens` 为 `DISCLOSURE_INVALID`；content/title 计数相加溢出为 typed `DISCLOSURE_INVALID`，不扣账。此前登记的该 P2 关闭为代码/文档已闭合，不再是遗留项。 |

根 [README](../../README.md) 与 [项目信息](../../项目信息.md) 顶部同步当前 1176/1176、25 包与默认 21 插件、M0–M6/S4 基线、dev/private 边界与“旧段是历史快照”；带日期的历史验收快照不追改数字。M3c P2-1 的“过度删符号”已由当前 `normalizeDedupePart` 只去空白/标点并保留 `+ $ #` 的代码修复覆盖，见下方“已闭合的历史项”。

## 3. 代码级 P2：接受登记，延后修复（不是已修复）

状态均为 **OPEN / DEFERRED（非本发布批次阻断）**。在用户实际发起发布前，应带着这些边界签收，不得把它们描述成已解决。

| ID | 来源 | 当前边界／未来修复方向 |
|---|---|---|
| DEF-1 | M6-3 P2-1 | 真实 gate 的 `chargeAuto` + `prepareSemanticCard` 在 host 创建/绑定 DSH message id 之前完成。消息工厂缺 id 或 bind 失败时原 decision 为 fail-closed、无非法 append，但已扣卡保持 prepared/observed/charged，无法退款；真实 gate 随后对该消息通常 `already_observed` suppressed。后续可评估显式释放/回滚语义并补真实 gate 测试；本轮只修文档承诺。 |
| DEF-2 | M6-3 P2-2 | `bindSemanticCardMessages(cardId,messageIds)` 按最后一张同 `cardId` prepared 卡解析。`cardId` 是材料身份，跨 session 可相同；直接 gate API 若先准备 A、B 都不绑定再 bind，消息会记到最后一张 B，A 仍无绑定。正常同步 host 在卡返回后立即绑定不会触发；后续可用带 ctx 的复合键/一次性句柄或歧义即拒绝。 |
| DEF-3 | M6-2 P2-1 | `SIGNED_REF_SHAPE` 只把 ASCII `\s`/首尾的独立 `v1.<payload>.<sig>` 视为 signed-ref。T1 生成卡满足；标点、引号、JSON、反引号、括号紧邻的 audited read 原文会静默按 raw×1，非校准上界。后续可放宽为非 base64url 邻接并加永久边界测试。 |
| DEF-4 | M6-2 P2-3 | 单样本 n=1、全探针 8 样本的 signed-ref 系数 13/10 保持 **uncalibrated**；其他 dense/unseen 类系数 1，没有 invented factor；raw preflight 永远不是 provider bill 或安全上界。未来需独立大样本/多语种校准及真实 tokenizer 对照。 |
| DEF-5 | M6-1a P2-1 | 纯 planner 的英文 continuation cue 与 M3a 的七词集合不齐：`continue` 在 helper 可能被 status-only 挡成 `current-work-not-search`，`go on` 被提取为 informative `go`；真实 M3a 集成通常保留旧 snapshot 而不走此纯形。后续统一 cue 集合并测试非标准 snapshot。 |
| DEF-6 | M6-1a P2-2 | lexical 提取器是历史保守范围（Latin ASCII ≥2 + CJK bigram）：`C++`、`C#`、单字母 `R`、西里尔/日文假名等可无 terms，无 focus 时 v1 abstain；`café` 可能截断；`thank you very much` 未识别为 status-only。只登记为覆盖边界，未来校准词表/Unicode 而不是强称通用。 |
| DEF-7 | M3b P2-4 | `maxSessions` 只封顶顶层 session；每 session 的 `contextEpoch` Map 与 epoch 内 `turnId` Map 不裁剪。单长寿命 session 大量 turn/epoch 会持续增长内存账本元数据；当前只承诺顶层有界。后续可限制历史 epochs/turns 并补测。 |
| DEF-8 | M3c P2-2（M4s1 P2-4 同源） | 诊断候选的 `reason` 与异常协作者的 `code` 原串未统一限长（真实通道短常量不触发）；异常/恶意 provider 可放大审计内诊断体积。后续对 reason/code 同样做有界短文本并测试。 |
| DEF-9 | M3c P2-3 | M3a 计划按 snapshotHash 缓存，节点 revision 升级但 snapshot 不变时 `materials.confidence/evidence` 仍源自升级前文本；raw revision/cardId/计费正确，T1 不含诊断，只影响审计解释的时效性。后续可标 stale/按 revision 重算诊断。 |
| DEF-10 | M3b P2-1 | 官方测试未钉住 materialKey 包含 revision：独立变异删 revision 后旧 `semantic-card.test.js` 仍绿，而探针证明实现正确（rev2 发新卡）。后续补“升级 revision 发新卡/旧 revision dedupe”永久微测。 |
| DEF-11 | M4s1 P2-1 | 已有测试缺口：`independenceKey` 去重变异可存活；探针证明实现正确折叠同 key 多旧来源且不同 key 仍承接。后续在 graph/experience 补永久回归。 |
| DEF-12 | M4s1 P2-2/P2-3 的后续复核范围 | M4 S1 的 P2 微修批次被复核为四项 closure；仍留观察：`supersedeChain` 每次全量读 ledger/历史再 slice 的读放大（大账本性能边界），以及共享 `containsControlChars` 允许 TAB/LF/CR 的 opaque nodeId 形态（NUL/DEL 等仍拒绝）。后续做局部索引/统一 control-free helper。 |
| DEF-13 | M4s1-p2 残留 P2 | provider 同时给 `reason:null` 与 `reasons:['...']` 时，adapter 以 `raw.reason !== undefined` 判定并保留 null，不拼接 reasons；真实 memory/experience 只给 reasons，故纯外部 provider 边界。后续把 null 视为 absent 或写明优先级。 |
| DEF-14 | M4s2 P2 微修后的 P2 notes | strict-ISO 日历经补齐并复核后，仍有精度/契约边界：子毫秒只保留到 JS ms（`...000000001Z` 与 `.000000009Z` 视同）；round-trip 是冗余纵深防御、单独删除等效；`schema.pattern` 对直接 `writeGate.submit` 只验证词法形状，业务 pack/graph 入口才做严格日历校验；合法 ±23:59 offset 不保证 IANA 地理时区存在。后续可注明精度或引入更高精度表示/更严格 schema。 |
| DEF-15 | M4s3 P2（历史重放一次性脚本） | ①runner 的 `excludedTerminal:0` 是真实源集事实（151 已均可重放；终态过滤仅合成验证），不得宣称实际排除25条；②官方测试未钉 CLI 默认 dry-run/两开关/run-id required（测试缺口）；③正则分类器仅适合该历史快照，否定/频次句可误判，不可当通用偏好分类器；④快照仅复制主 DB 并验哈希，未来非空 WAL/热库需校验 WAL=0 或 SQLite backup。均不影响已签收的一次性重放结果，延后复用前加固。 |
| DEF-16 | M6-1b 校准边界 | shadow-only 的 graphDecay/recallHeat 诊断只报告未应用，无校准收益/误杀证据；真实查询分布、未来接线、真实 UI import/focus trap 等不在该核签收范围。作为 S5 之外的科学/产品边界保留，不放宽默认阈值。 |

### 已闭合的历史项（不列入 OPEN）

- **M5-3a P2-1…P2-5：**独立复核报告位于未入库的 `_tmp/m5-3a-p2-review/REPORT.md`（不是发布物链接）；其结论对应的提交链为 M5-3a 之后 P2 批次：handler 主动抛 `BACKGROUND_LEASE_LOST` 不再误判租约真丢、同步 handler 重入单飞、stats 严格 JSON、ttlMs 提前校验、retry 保留 cursor 的官方 canary 均已修并由复核关闭。本 M6-4 未重开这些代码，只登记已闭合结论。
- **M4s1 P2-2/P2-3/P2-4 等四项、M4s2 P2-1…P2-4 的已修行为、M3c P2-1 的符号保留、M3b P2-5：**由后续 P2 微修/M6 系列代码与文档核对关闭；上表只保留对应后续复核报告仍登记的残余边界（DEF-8、DEF-11…DEF-14）。
- **M2c-2b 及更早 review 的 P2 观察：**属于 M2 自动生产/主机热路径的早期快照，后续 M5/M6 多轮修改已取代多数实现；例如 organize 状态与 feature switch 的区分已在 server-adapter README 明示，tokenizer 配对/溢出已关闭。M0–M2 的逐条旧 P2 不再作为当前发布物的独立缺陷计数；若实际发布前做全量合规审计，应按当时 HEAD 重新核销，而不是直接从旧 `_tmp` 复制状态。

## 4. 契约、导出与原型：接受为文档声明，不另开代码

| ID | 终审事实 | 裁定 |
|---|---|---|
| CON-1 | `packages/contracts/src/ports.js` 有 19 个 frozen contract descriptor 与 19 个 frozen method array；没有 `auto-production`、`graph-organize`、`background-jobs` 的公开契约行。 | 接受为“后续机制/任务基础设施尚未纳入公共契约版本”，登记为兼容扩展缺口，不在 M6-4 改 contracts 或版本。 |
| CON-2 | `DISCLOSURE_GATE_CONTRACT` 仍 `engram.disclosure` v`1.0.0`、六方法 `status, propose, open, find, read, feedback`。M6-3 新增的四个 lifecycle 方法是实例 own metadata API，不在 frozen method array/公开根导出中；`budgetStatus`/`semanticCard` 与可选 audit 参数亦沿原有独立里程碑兼容面。 | 接受为 additive own-instance/可选参数扩展；不提升契约版本、不把 metadata 方法混入 K5b 六方法；消费者须按各包 README 的扩展说明使用。 |
| CON-3 | 静态源码未发现 `Object.freeze(...prototype)`；M6-3 独立复核实测 `DisclosureGate.prototype` 旧方法默认 writable/configurable。真正冻结的是 contracts descriptor/method arrays、常量对象和新增 own descriptors。 | 文档改为精确表述“成员/实现不变、contract arrays frozen”；不宣称所有 prototype 已冻结，不为发布硬化改运行时对象属性。 |
| CON-4 | 25 manifests 均 `private:true`/MIT，工作树均含 README/LICENSE。静态 `files` allowlist 显式 README **25/25**、LICENSE **24/25**（唯一例外 `engram-kernel` 未列 LICENSE；其 LICENSE 在工作树并由 npm 自动打入实际 tarball，实际 25/25 含 LICENSE）。lockfile 版本/license **25/25** 与 manifest 匹配，显式 name **23/25**（`engram-kernel`、`dsh-engram` 两项省略，按 workspace 路径解析后 25/25 一致）。allowlist 无测试/日志/DB/map/tgz；实际 pack 结果另报 hardening。 | 作为开发态私有工作区边界接受；未决定或执行公开 npm 发布。 |

## 5. UNPROVEN（发布说明必须原样保留）

- **S5 真实 provider/UI（2026-12-26 已授权实测，独立复核 P0/P1=0）：** 真实 `deepseek-official/deepseek-flash`、隔离无头 Edge/CDP：R1 相关输入→1 张 disclosure 进入真实主循环请求并到达 provider，durable exact id、gate prepared/delivered/adopted=1/1/1；R2 新会话 T0=0 注入；R3 真实 50 步 50/50 同一卡 id、durable 仍 1 条、1/1/1 无退款（52 请求/输出 2534/按 provider total 计 203,725≤2,000,000 帽）。**边界**：`adopted` 仅证明请求入口含 exact id 并到达真实 provider，**不证明模型语义采纳/因果效果/真实账单**；凭据零落盘（2,829 文件 raw key 扫描 0 命中）；真实桌面 GUI、其他 provider/model、网络失败路径、实际发票仍 UNPROVEN。
- **保守 tokenizer：** n=1 signed-ref、总样本8，13/10 系数未校准；其他类系数1；预检只是 fallback estimate，绝非安全上界或账单。真实外部 tokenizer 适配器仅注入函数契约测试，未对真实计费对账。
- **平台/数据：** 本批验证在本机 Windows Node 24；未做 v4→v5 数据迁移、跨平台、所有极端并发/崩溃/长时间计时；历史真实 Web/desktop 验收的日期、DPR/视口、用户手工刷新/启用条件仍以各自记录为准。
- **发布动作：** 本批未 tag、push、publish、改 GitHub Release/远端设置，也未读取凭据或真实 profile；远端状态未以网络查询为准。

## 6. 维护规则

新增代码级 P2 必须先登记本台账（来源、影响面、是否阻断、后续动作），由复核/lead 决定关闭或延期；文档修复只在有实测证据时把状态改为 closed。开始真实发布时，用户另行裁定版本、产物边界和哪些 waiver 可随发布签收；本文件不替代授权。

## 7. 事实更正（M7 期间，2026-12-26）

- **更正-1（此前口径错误，已撤回重写）**：此前对外表述「真实库 14 条 active（6 偏好＋8 规则）」不准确。M4 S3 重放（151→14 active）**只执行于隔离副本**，真实 `~/.dsh/engram/engram.db` 从未被重放写入。重放产物实际位于 `_tmp/m4-replay/s3-exec-2026-12-25T2024/dataRoot/engram.db`（SHA dbcdabee…251f6e；14 active=8 rule＋6 preference；`source/engram.db` 只是执行前种子 SHA42c78…433 candidate）。
- **更正-1 现状（2026-12-26 S4 快照实测）**：真实库为 1152 个 `candidate` 状态节点（memory.fact 820／experience.lesson 315／skill.entry draft 17），**0 条 active、0 条 data.kind、0 条 rule.directive**，edges/reviews/evidence 为空，索引 docs 1152（三旧类型）。即桌面真实产品当前**没有任何生效记忆/规则**，召回为空是「未应用重放」而非召回故障。
- **后续动作**：真实库应用（重放 v2：偏好→active、规则→规则包认领、1152 候选分类）列为 S4-real 步骤，需 S5 分类器改造完成后、经用户授权、备份＋停写窗口＋回滚预案，方执行。迁移脚本与 8 条去向映射在隔离副本先行验证（S4-isolated，进行中）。

## 8. M7 规则拆分 P2 处置更新（2026-12-26，S6 收口）

§7 的两条事实更正与后续动作原文保留；真实库仍未迁移，当前为 1152 候选、0 active、0 rule.directive。以下是 S1–S5 已登记 P2 在本轮后的逐项状态，不把保留项改写成已修复。

| 来源 | 状态 | 说明 |
|---|---|---|
| S1 P2-1 `correct` 自动派生键形状边界 | **保留** | 仍只把精确小写 `auto:<64hex>` 当系统派生；其他非空串按显式键。词法/键语义 v1 契约不改。 |
| S1 P2-2 词法识别有界、真实语义精度/召回未测 | **保留（政策已收口）** | 两级认领确保不明确内容不自动 active；L2 条件内容统一待人工复核；裸条件祈使不自动认领。后续同类词法发现登记 P2/UNPROVEN，不再开词法迭代。 |
| S1 P2-3 K4d 为静态源码守护而非运行态沙箱 | **保留** | 仍能守导入白名单/禁止网络逃逸与导出面，不宣称完整沙箱；真实运行权限由宿主进程边界负责。 |
| S1 P2-4 语义 fixture 未保留原强标题元数据 | **保留（非阻断）** | 正式 fixture 以 id 派生中性标题跑四层；强标题不能升级弱正文由独立 extractor/gate 用例覆盖，reviewer oracle 上下文另有复核记录。 |
| S2a P2-1 文档滞后 | **关闭** | S6 余项产品化 `server-adapter`、`client-adapter` README，并对 `disclosure-gate`、`index-engine` 做轻量去日志：删旧阶段/未接线叙述，保留当前 T1–T3、语义卡/预算、索引投影与 checkpoint 技术契约；dsh-engram/根 README 已同步 22 服务、四类型。 |
| S2a P2-2 索引保留非 active 行 | **保留（设计分工）** | 索引按设计投影各状态，召回只放行 usable active；S4 迁移脚本的一次性 remove 不改变此后常规 rebuild 可重建 draft/retired 文档的事实。 |
| S2a P2-3 规则无专用相关性模型 | **保留／UNPROVEN** | 规则与其余知识共用混合检索、阈值和语义卡；真实 151 素材/真实模型的规则召回质量未测。 |
| S2a P2-4 缺 `rule-pack` 的完整总装路径 | **文档已澄清（非缺陷）** | 完整总装缺规则包时定义随插件未注册→skipped 零节点；router 的服务缺失 sentinel 分支仅源码审阅。两者皆 fail-closed。 |
| S3b P2-1 追踪器内存不裁剪 | **保留** | tracker 与 epoch 元数据为进程内有限会话设计，无跨重启持久化；长期海量会话内存上界未做。 |
| S3b P2-2 身份比字面更严格、回退计数耦合 session.id | **保留（安全边界）** | 无合法 agent.id 不生成 audit scope；回退计数需事件 session.id 与 agent.id 一致；真实 DSH 正常提供合法 ID。 |
| S3b P2-3 与 S1 workspace 闭环计数耦合 | **关闭** | S1 新包已提交；S6 继续把装配/README/测试同步到 22 服务、四领域包；无残留仅投影旧数的行为断言。 |
| S4 P2-1 真实库 0 rule、8 条来自 executed 隔离副本 | **保留为事实边界** | 真实库从未重放；影子迁移结果不等于生产已迁。执行仍待 S4-real 授权。 |
| S4 P2-2 迁移后 index remove 为一次性 | **保留** | 后续常规 rebuild 可能再次出现非 active 规则文档；disclosure 不召回它们，永久性索引策略需后续独立切片。 |
| S4 P2-3 weak 3 条审计粒度 | **保留** | weak 不产生规则候选/逐条 evidence，只留原 memory 退役修订、治理汇总与映射表；人工复核/未来 UI 承接。 |
| S4 P2-4 8 条映射的词法边界 | **保留（政策接受）** | 4 L1／1 L2／3 weak 是规则包 v1 实测结果，不宣称人工语义真值；词法新发现转入 P2/UNPROVEN。 |
| S4 P2-5 `--out` 输出路径可覆盖旧证据 | **保留（待硬化）** | `--out/--verify-out` 目前只约束在 S4 evidence root 内；建议收窄到专用输出目录并拒绝覆盖已有证据。 |
| S5 P2-1 memory README 旧 rule/procedure 与 active 文案 | **关闭** | S6 重写 `packages/packs/memory/README.md` 为事实/偏好 only，并同步根 README、规则 README 与 CHANGELOG；新写入拒绝 rule/procedure，对外文档不再称 memory 可 active rule。 |
| S5 P2-2 legacy rule memory 记录只读兼容 | **保留（非活动）** | 新 schema/gate 不接受；历史副本的旧记录不删除、可由迁移工具退役；真实在用库经 S4 快照实测无 rule。 |
| S5 P2-3 m4-replay 词法仅报告、仍为有界启发式 | **保留／UNPROVEN** | 精度未提升，不执行真实 151 重放；报告提示不得当作已生效规则。 |
| S5 P2-4 m4-replay summary 旧 policy 措辞 | **保留（待后续脚本批）** | `summary.policy.memory` 仍是历史解释文本，实际目标/落盘已不含 rule active；S6 不改 S4/S5 脚本，留待维护批次同步。 |
| S6 新增 P2 文档与依赖元数据 | **保留** | `command-api` 运行时经注入使用 `rulePack`，其 package.json 依赖/闭包计数声明本轮未纳入写域，待发布清单批次对齐。 |
| S6 范围缺口 P1 | **关闭** | 续项已完成：server-adapter、client-adapter README 整篇产品化；指定八份 system README（disclosure-gate/index-engine/graph-organize/auto-production/background-jobs/gam-graph/view-api/command-api）及 engram-kernel、contracts、ui-shell 共十一份内部 README 轻量去日志，只删进度/里程碑/测试记录/修复记录，保留技术说明。未列入本批的内部包 README 不在该 P1 范围。 |
| S6 验证发现：kernel 静态 lock 清单滞后 | **关闭（已修，141/141）** | lead 追加授权仅修 `packages/engram-kernel/test/package-boundary.test.js:317` 的 root lockfile 静态期望：`:324/:327/:335` 的期望节点/目录/本地包集合补入 `engram-rule-pack`／`packages/packs/rule`，`:360` 链接映射补入对应项，对齐 S1/S2a 已更新的实际 lockfile；未改 kernel 源码、lockfile 或其他断言。重跑 kernel 全套 **141/141 pass、0 fail、exit 0**（`_tmp/m7/impl/s6/logs/final3-kernel.log`）；S6 相关 12 组共 **783/783**。 |
| 迁移接收 P2-1 本机无真实库回读证据 | **保留（待老机对账）** | 迁移后本机无真实库回读证据；S4t 预期数字（规则 draft29/active0、偏好14 不变）待老机工作台批核时对账确认。 |

## 9. 召回链新增 DEF（2026-12-27，修复已实现并经独立复核；真实库效果待授权回读）

状态：以下两项 DEF 的修复已实现，K10/K11 的 VC 全部经独立复核第二轮通过（P0=0、P1=0；全量测试 1819/1819；见 `_tmp/k11-review/review-report.md` §7）。按代码/测试/回放层可关闭；真实库效果仍以用户授权后的回读对账为准，不宣称真实库已修复。真实库历史 24 条 active ledger 未在本批自愈（见新增 DEF-19）；断链 D（2007 legacy candidate 不入自动队列，仍在增长）转 K12（见新增 DEF-20）。

| ID | 来源 | 当前边界／未来修复方向 |
|---|---|---|
| DEF-17（k10） | 召回诊断（2026-12-27），断链 A | **已关闭（代码/测试/回放层，2026-12-27；待 lead 登记）**。修复：新增 graph-organize.organize-due 自动转正调度（graph-organize.js:592-623；plugin.js:49-71,73-127）：每 15s、每轮≤20 条、失败不写 ledger 下轮重试（:570-588）、独立开关 graph-organize.organize-due（:34-40，默认 true）、幂等（:889-896）。证据：独立复核第二轮 P0=0/P1=0，VC-K10-1..7 全通过，全量 1819/1819；隔离副本臂 B 29→0（24 draft+5 dormant+0 active+0 error，_tmp/k10/replay/ledger-report.md）。保留边界：真实库效果以授权后的回读对账为准；真实库历史 ledger 仍 24 条 active（DEF-19）；断链 D 转 K12（DEF-20）。 |
| DEF-18（k11） | 召回诊断（2026-12-27） | **已关闭（代码/测试/回放层，2026-12-27；待 lead 登记）**。修复：5 个按类别 capture.* 开关（event-journal.js:31-44；plugin.js:15-19；工具调用/命令/工具结果/任务状态默认 false、assistant 默认 true）；host-hooks 按类别采集/8KB 截断/24 条窗口/自身注入过滤，并修复 task-state 对真实 DSH payload 的字段投影（P1-1，第二轮复核闭合）。证据：独立复核第二轮 P0=0/P1=0，VC-K11-1..7 全通过，全量 1819/1819。保留边界：30 天稳态 200MB 仍只是“8KB 截断+assistant 默认开+工具类默认关”的推算，滚动清理与水位观测未立项；真实库采集效果以授权后回读为准。 |
| DEF-19（真实库历史 ledger） | 召回诊断（2026-12-27），K12 复核 | **OPEN（待授权窗口，K12b）**。真实库 engram_graph_organize_items 仍有 24 条 status=decision=active 的 rule.directive（对应节点已 retired；另有 24 个 m7-rule-demote draft 节点）。K10 调度不会自愈（已存在 ledger 的候选直接返回，`:889-896`）。建议单列授权窗口处理，K12 代码不改真实库历史台账。 |
| DEF-20（断链 D） | 召回诊断（2026-12-27），K12 修复（代码/测试/回放层） | **已实现 K12（代码/测试/回放层；真实库效果待授权回读）**。gam_nodes 中 2007 条 state=candidate 的 memory.fact/experience.lesson（持续增长；来源 sleep-runtime 直写，sleep-runtime.js:280,283,301）不入 engram_auto_candidates，K10 修复后仍不被判定。K12 以路径 A 回填+增量导入兜底（graph-organize.legacy-adopt 默认 false、legacy-retire-source 默认 false；auto-production.enqueueLegacyCandidate）；真实库尚未启用/回填，效果以授权后回读对账为准。 |
| DEF-21（organizer 去重/冲突不看 retired） | 召回诊断（2026-12-27），K12 登记 | **OPEN（后续切片）**。liveRows 仅取 ledger 中非终态（graph-organize.js:1166-1189；TERMINAL_STATES :76；语义判重 :953-992 同样只看 ledger），retired 节点对判重不可见；异常 5 中 29/29 是 rule vs retired memory.fact 的跨类型标题相等，同类型 24/29 已由历史 ledger 覆盖，不能据此定罪；K12 仅做导入侧预筛（含 retired 的正文/标题），未改判定逻辑；未来单独切片明确“终态是否参与判重”的产品语义。 |
| DEF-22（写路径根因，可选） | 召回诊断（2026-12-27），K12 登记 | **OPEN（后续立项）**。engram_sleep→sleepRuntime.run 直接 memoryPack/experiencePack.capture 写 gam_nodes candidate，绕过 auto-production 队列；K12 以周期增量导入兜底（分钟级滞后），统一写路径留后续立项。 |

