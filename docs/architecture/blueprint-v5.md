# 忆痕重构总图 v5（已定稿）

> 2026-12-22 用户确认：“好定了，就按忆痕重构总图 v5 来做，先搞内核。” 本文件是 v5 的文字唯一源；同目录的 `assets/blueprint-v5.html` 是确认时的 HTML 总图快照。
> 2026-12-24 修订（引擎讨论确认）：界面合并为单一「界面」插件；睡后整理改为按各包门槛自动生效，不设人工审核关卡。
> 2026-12-24 同步计划书 v3（§2.1/§4/§6）：系统插件改为引擎 12 插件（8 底座＋4 机制）；§5 改为四机制口径（新增图整理、后台任务执行，召回引擎合并 index-engine＋disclosure-gate＋持续联想）。
>
> 当前实现状态以 `项目信息.md` 为准，不能把本文件的设计当成已交付代码。

## 1. 产品主线

原始线索与证据 → 记忆 → 经验 → 技能 → 使用结果反馈。

- 记忆、经验、技能都在同一张逻辑 GAM 图里：theme、typed node、edge、证据、版本。
- 分层沉淀不得越级：睡后整理按各包门槛自动生效；经验需要多条独立证据和真实成败；技能草案按技能包门槛自动转正。
- 这是按 v5 重新建立的内核与插件体系，不是旧插件翻新，也不把旧实现当兼容底座。

## 2. 自持内核与两个薄适配器

- **engram-kernel 内置自持**：以 `@deepseek-ai/cordis` 4.2.1 的最小核心为蓝本，复制、改名、裁剪并自己维护，保留 MIT 归属；不依赖宿主那份 Cordis，也不引入 DSH 的 Agent/Session/Preset/Client host 层。
- **Server Adapter**：唯一接触宿主 hooks、tools、routes、ctx 等 API 的薄层。
- **Client Adapter**：唯一接触 DSH slots、locale、theme 的薄层，界面插件经它挂载。
- 宿主升级的改动收敛在两个适配器；内部插件、契约、数据模型不跟着宿主变。影响面可以隔离，但不声称宿主变化绝对零影响。
- 外层 `dsh-engram` 是薄壳，只负责启动、卸载 `engram-kernel`，不把宿主结构透传进内层。

## 3. 内核边界与插件

内核只保留元能力：Context/DI、插件与 Fiber 生命周期、dispose/取消、独占能力槽、契约与版本、Feature Switch Manifest schema、配置与健康隔离。它不认识 memory、experience、skill。

- **系统插件（引擎 12 插件＝8 底座＋4 机制）**：
  - **8 底座**：sqlite-store、content-fs、schema-registry、gam-graph、write-gate、governance、feature-switch-hub、embedding-local。
  - **4 机制**：后台任务执行（新）、自动生产（`sleep-runtime` 改写）、图整理（新）、召回引擎（合并 `index-engine`＋`disclosure-gate`＋持续联想召回）。
- **默认领域包**：Memory Pack、Experience Pack、Skill Pack。默认安装，同契约可替换。
- **界面插件**：单一「界面」插件，内部五个工作面（知识地图/星图、沉淀台、技能管理、运行轨迹、控制台）。浏览器不跑 Cordis，通过 Client Adapter 的 contribution registry 挂载，共享 manifest。
- **未来包只设计、封存、不实现**：Persona、Image、Video、Emotion、Social、第三方。
- **独占能力槽**：engram.memory、engram.experience、engram.skill、engram.skill.host；同槽只能一个提供者生效，新包占槽则旧包 shadowed，可显式切回。未来类型使用开放命名空间。
- **数据归属**：按 typeId + schemaVersion 定义，不归包私有。停包后数据保留为 dormant；替换包必须兼容或带迁移器。
- **失败隔离**：每个插件独立 Fiber；启动/运行失败只隔离或 quarantine 该插件，不无限重启；关键网关缺失时 fail-closed，不写不注入。插件是进程内可信代码，不是安全沙箱；不可信第三方以后进 worker/子进程。

## 4. 存储

- 默认数据根 `$DSH_HOME/engram/`（本机 `C:\Users\yh\.dsh\engram\`，可配置）。
- **SQLite 是唯一结构化主库**：`engram.db` 用 WAL，存 nodes、node_revisions、edges、sources 元数据、runs、reviews、feedback、outbox、audit。单写者、事务。
- **文件内容仓**：
  - `raw/events/YYYY/MM/<session>/<seqFrom>-<seqTo>.jsonl.zst`：已完成会话原文/事件段，先完整落盘再登记。
  - `raw/blobs/sha256/...`：附件、导入文档原字节，内容寻址。
  - `content/skills/<skillId>/<revHash>/SKILL.md + scripts`：Engram 自管技能版本；外部技能源只读，不搬迁。
- **派生索引可重建**：`index/` 向量快照（模型命名空间）、SQLite FTS5、UI 读模型。向量和正文不进 GAM 追加图。
- 本机 Node v24.22.0 实测 `node:sqlite` 可用，SQLite 3.53.4，FTS5=yes。
- 备份用 SQLite 在线备份或一致性快照，包含 engram.db、raw、content；不含 index/cache，恢复后重建。旧 `.exp` 和旧 GAM 日志不动，新根独立建库；迁移只读旧数据、写新库、验收后才切默认，可切回。

## 5. 四个机制

四者共享图、索引和披露契约，不是四套独立系统。主线：睡后整理（自动生产）→ 图整理 → 检索/注入披露（召回引擎），全程由后台任务执行调度。

### 5.1 睡后整理（自动生产）

- 在会话静默/结束、定时或手动时触发；只取游标之后的已完成批次，不碰当前回合。
- 本机制只负责触发与抽取：原始会话原料（原话/事件段）→ candidate/draft；Event Journal 持久化事件与批次，extractor 只产候选、无激活权限。
- 去重/冲突、各包判门槛、写 GAM 归图整理（§5.2）；索引增量归召回引擎（§5.3）。睡后整理按各包门槛自动生效，技能草案按技能包门槛自动转正，不设人工审核关卡。

### 5.2 图整理

- 新插件：原始条目 → GAM。归主题、判重判冲突、建边、挂来源证据、按各类型门槛定状态，并维护时效 TTL 与范围/环境元数据。
- 所有写入方式（自动提取、模型工具写入、界面录入）共用同一条整理管线；新节点激活、旧节点 superseded、edge、review、outbox 同一事务，失败整体回滚。
- 通用状态机与通用操作（生效/拒绝/替代/过期/退休）在此；各类型的门槛与生命周期规则留在各自类型包内，经版本化端口调用。经验需多条独立证据与真实成败；技能须过结构、资源、安全静态检查与隔离测试才激活，生成脚本不自动执行。
- 不确定结果进 dormant/retry，后续自动处理；不设人工前置步骤。reviewer 记录为 `auto-governor:<policyVersion>`，附规则与证据，不伪装人类审核。

### 5.3 召回引擎（检索、注入与披露）

合并 `index-engine`＋`disclosure-gate`＋持续联想召回：建索引、检索、联想、排序、控制注入量、按引用读取正文（T0–T3）为一条链路。

- 索引一致性：outbox 事件按序增量消费（消费者＋确认），索引写与 checkpoint 同 SQLite 事务；激活、替代、过期、退休后下一次检索立即反映，不等下一次 sleep；索引可重建，索引缺席不影响领域写入。
- 持续联想：用户输入、模型可观察步骤、工具调用/结果、文件与任务状态变化均可触发；同一用户回合可多次触发也可不触发，下一模型请求发出前只给增量，忆痕自己的注入不参与触发。

#### 检索

- 输入是本轮输入加有界工作上下文；按范围、状态、时效、环境过滤。
- 本地多语言语义为主，精确词法辅助；沿 GAM 走一层；阈值校准。
- 只返回 CandidateRef（nodeId/score/reason）。语义不可用时暂停自动匹配并说明原因，不退回词面猜；已知 slug 可显式打开。
- 自动预取不调用主模型。

#### 注入与披露 T0–T3（记忆/经验/技能共用）

- **T0**：无命中完全零注入，不改 system prompt，无目录、数量或摘要。
- **T1**：命中后只发固定预算的普通来源消息加短期引用；没有名称、slug、摘要、正文；不是系统提示。
- **T2**：模型显式 open(ref) / find(intent) 后才看索引：记忆只给主题/条数；经验给条件标签；技能给名称、一句话、章节标题、资源路径。仍然没有正文。
- **T3**：显式 read(ref, sections/full) 才给正文；硬约束整节必须给，预算不足整次拒绝，不静默截断；脚本与参考只列路径，显式读取才给内容。
- 使用结果反馈进入治理。不保留会话目录、复用回执或累积清单。

### 5.4 后台任务执行

- 新插件；其余三机制（自动生产、图整理、召回引擎）共用底座：定时调度（会话静默/结束、定时、手动）、单飞锁、持久游标、租约、幂等、指数退避、失败不丢游标、启动自动恢复。
- 自动生产、索引同步、时效（TTL）清扫、ContextProjector 常驻投影都跑在它上面；单条隔离、审计模型与花费在此统一实现。
- 缺席时：自动生产仅保留事件驱动的热路径（pre-step 触发）；冷整理、定时清扫、常驻投影降级为 `paused/scheduler-unavailable`。

## 6. 生命周期

- **记忆**：candidate → active → contested / superseded / expired → retired，另有 rejected。候选不等于生效。一次性偏好不进长期人格；规则可自动或复核转正。
- **经验**：candidate → verified → active → weakened / stale / superseded → retired。必须有独立证据和真实成败，使用反馈可弱化或退休。
- **自管技能**：draft → active → deprecated → retired。编辑就是新 revision，不原地覆盖；删除就是 retire 到回收区，可恢复。
- **外部技能**：indexed → active / shadowed / disabled / missing / invalid / changed；不改源文件。
- 每次状态变化追加事件并写 outbox 更新索引；冲突不覆盖旧条，历史不抹。门槛由各包定义，内核只记录通用状态、版本和审计。

## 7. 技能管理与外部技能

- 可移植 `@michengai/dsh-skills-manager` 的多来源扫描、自定义 roots、disabledSkills overlay、trash/回收；不照搬旧 UI、旧数据模型或旧管理台。许可证 Apache-2.0，保留归属与 provenance。
- 查：自管/外部都完整可读，标来源、优先级、冲突和遮蔽。
- 增：新建/模板/导入/睡后草案；外部自动发现，可“复制为我的技能”。
- 改：自管新建 revision；外部不直接改源，fork 成自管覆盖版，需要时迁移。
- 删：自管 retire 到回收站可恢复；外部只是移出索引或忽略，不删源文件。
- 启/禁：存在 overlay，不改 SKILL.md。生效条件 = 来源启用 ∧ 技能启用 ∧ 当前生效副本 ∧ 上游访问策略允许；覆盖层只能进一步收紧，不能放开上游禁止。禁用立即从检索和 loader 生效，已发 T1 引用打开也拒绝。
- 管理 UI 属单一「界面」插件的“技能管理”工作面；技能域规则与数据由 Skill Pack 提供。知识地图/星图只读。整体是“只读地图 + 技能管理 CRUD/启停工作台”。
- 外部技能解析：支持官方目录 `<name>/SKILL.md`、平铺 `<name>.md` 与扩展的嵌套套件来源。严格解析 frontmatter 的 name、description、whenToUse、metadata、disable-model-invocation、user-invocable；非法条目诊断后排除。
- 原源只读：中文名或非法 slug 不改文件，内部生成 ASCII alias 映射并保留显示名。分节索引稳定；第三方未显式标注硬约束时保守默认 T3 整篇；章节可选必须显式标注或由 Engram 只读批注，不能靠标题词猜。每次加载核对摘要，T2/T3 间文件变了返回 changed 重建索引；脚本永不自动执行。

## 8. 替换 DSH 官方技能加载

当前 DSH 0.3.0-rc.4 的官方技能子系统：`@deepseek-ai/dsh-skill` 是注册表/provider 合并，`@deepseek-ai/dsh-skill-filesystem` 是本地 provider，`@deepseek-ai/dsh-tool-skill` 是模型侧消费者，会每会话注入 `<available_skills>` 全目录并加载全文、处理 `/name`。

- 只注册 provider 不够：只要官方 dsh-tool-skill 还挂在当前组合，T0 零注入就不成立。
- “代替，不删除”：官方包留在磁盘不改不删；在活跃 profile/组合中停挂官方模型消费者和重复 fs provider，由 Engram provider 与自己的披露消费者接管。
- 保留 ctx.skills 注册表作为兼容端口，通过 registerProvider 暴露 Engram 来源解析结果。
- /name 若只能由官方消费者提供，则需要 Engram 自己的显式入口，不能为了它保留全目录注入。
- **P0 硬前置**：验证当前宿主是否允许通过公开组合配置停挂官方消费者；若不能，T0 不成立，不能用拦截 prompt 假装替换。

## 9. 人格与未来记忆类型

这些现在用不到，只做设计封存，不实现。人格是未来包，核心不建 persona 表或状态机；内核只预留通用、受控的常驻投影端口 ContextProjector（固定预算、来源、开关、政策）。明确规则（例如始终用中文）是用户配置/指令，不是人格推断。

- 人格包以后：候选/复核；分 subject/domain；stable/semi/situational；scoped 冲突；敏感条目不自动注入；稳定条目每会话一次快照（最多一次，不每轮），其余走 T1–T3。
- 图片：asset 节点 + 原图 sha256；OCR/caption/embedding 派生可重建；T3 返回原生图像内容块或文本/路径。
- 视频：asset + time-indexed segment 节点；T3 给片段、时间戳、帧或文本，不整段进上下文。
- 情感：带 TTL、主体、来源的观察节点，可挂 persona，默认不常驻。
- 社交：person/group/relation/norm/obligation 类型化节点与边，重隐私/scope，实体合并要复核。
- 都通过 extension manifest / ports 接入，不改核心。

## 10. UI 与星图

五个工作面：知识地图/星图（只读）、沉淀台（复核）、技能管理（CRUD/启停）、运行轨迹、控制台，全部由单一「界面」插件承载。

- **颜色跟主题走**：同主题的记忆、经验、技能节点、连线和光晕同色；类型不能靠颜色区分。
- **形状表类型**：记忆正十二面体（12 面），经验正八面体（8 面），技能立方体（6 面），规则正四面体（4 面），主题球体 + 光晕（无多面体线框），根正二十面体（20 面）；未知 typeId 使用 `flat` 哨兵并显示类型线性图标。真相表唯一来源为 `engram-contracts` 的 `type-visual`（`GEOMETRIES` / `TYPE_VISUAL` / `TYPE_LEVELS` / `ICONS` / `resolveTypeVisual`），由 `scripts/sync-type-visual.mjs` 生成内联镜像到 `dsh-engram/client.js` 与 `engram-ui-shell/src/star-map.js`，漂移测试防分叉。小尺寸/预算不足时退化为平面级别标记或 1.5px 线性图标，文字标签始终保留。
- **画布文字默认不绘制**：labels 关闭时节点、主题、层级、核心和底部注释都不调用 fillText；选中信息放画布外详情。打开时才绘。
- **两种布局**：星轨环绕（主题为中心、三层轨道）；3D 上下分层（真实透视：三层玻璃板、各主题色竖脊/轨道、节点 3D 投影、镜头 yaw/pitch 轻摆 + 多面体自转，关闭运动开关冻结）。
- 层、关系、运动、呼吸、星尘、文字都是前端真实开关。UI 不直接读数据库。

## 11. 工程与功能开关

- **所有功能都要有前端开关**。Feature Switch Manifest 登记每个功能的名称、默认值、依赖、生效点；前端渲染，后端执行；关闭就是整段路径不执行，不是调小参数。未登记或只能后端关闭都算未完成。
- 契约优先：对象与状态信封、View API、Command API、Agent Hook/Tool API、DTO、错误码、版本、fixtures、pack ports、能力槽、Switch Manifest。
- 前端和 Agent 都是客户端，后端业务内核唯一。前后端与 Agent 解耦；契约冻结后双轨并行，垂直切片合流。完成 = 契约 + 实现 + 前端开关 + 后端强制策略 + 测试/迁移说明。
- 内部/实验常数不伪装成开关；只暴露真实功能。V1 是本地单用户、一张 GAM 图、一条闭环；不做多人、云同步、通用知识库、旧四联管理台。

## 12. 当前实现顺序（启动决定）

先完成工作空间清场，再实现 `engram-kernel` K0。K0 只覆盖自持内核元能力与测试，不提前做存储、领域包或 UI；K0 通过并评审后再进入下一里程碑。
