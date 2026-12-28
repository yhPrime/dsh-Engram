# dsh-engram · DeepSeek Harness 的本地知识与记忆插件

Engram 是 DSH 的本地记忆与知识工作台：把你在会话中长期有效的**事实、偏好、规则、经验和技能**留在一个可追溯的本地图谱里，在后续任务中按需想起，而不是把一切塞进提示词。它提供原生侧栏入口、七个工作台、模型工具与 `/engram` 命令。

![Engram 星图](../../../docs/operations/assets/v5-ui-rework/star-sea-orbit-dark.png)

## 它带来什么

- **记得住**：事实与偏好成为长期记忆，可以在之后的会话中按需召回；改错、遗忘、到期都保留历史。
- **守规矩**：明确的用户规则由规则包单独管理，自动生效的只有无歧义的强约束；有条件的规则先作为草稿，等待你在复核台确认。规则不会常驻提示词，只在需要时逐步展开摘要、元数据与原文。
- **越用越会**：经验从多个独立来源与真实结果中沉淀；技能把稳定做法写成可审阅的说明书与附带文件，供 Agent 按需发现。
- **看得见**：概览、星图、知识地图、沉淀台、技能管理、运行轨迹、控制台七个页面，随时查看系统记住了什么、来源是什么、处于什么状态、哪些能力已开启。默认落地是只读「概览」页签：待处理事项、四类知识域计数、关键能力开关是否关闭与最近失败的任务/运行一屏汇总，可一键跳到对应工作台处理。
- **留在本机**：数据默认写入 `$DSH_HOME/engram` 的本地 SQLite、索引与内容目录；不需要外部向量数据库，不下载或上传你的知识。

## 安装

**从打包产物或工作区包安装**（由 DSH 插件管理器管理）：

```powershell
dsh plugin --profile desktop add <dsh-engram 包目录或打包产物>
```

安装后打开 DSH 的 Engram 侧栏入口。首次使用由插件在本地创建空仓库；要启用哪些能力和是否修改你的 profile 配置，由你决定。也可以在兼容的 DSH 插件市场构建中按插件名安装构建产物。卸载使用插件管理器的移除命令，不会自动删除你的本地知识数据，除非你自行备份并清理。

## 配置

默认通过 `cordis.patch.yml` 注入 `dsh-engram-v5` 行，`dataRoot` 为 `dshHomePath('engram')`。可在 DSH 插件配置覆盖：

| 项 | 作用 | 默认 |
|---|---|---|
| `dataRoot` | 本地数据目录 | `$DSH_HOME/engram` |
| `autoSleep` | 会话完成后是否用宿主模型做候选整理；`false` 关闭 | 开启 |
| `embeddingConfig` | 自定义本地嵌入提供方 | 确定性本地向量 |
| `disclosureConfig` | 按需召回的预算、去重与注入设置 | 保守默认 |
| `externalSkillRoots` | 只读发现外部技能的根目录 | 不扫描 |
| `replaceOfficialSkills` | 是否用 Engram 技能提供方替换默认技能目录（高级） | `false` |

数据和调度开关也可在「控制台」按功能组调整：`memory.*`、`rule.*`、`experience.*`、`skill.*`、`index.*`、`ui.*`。关闭一个写开关后相应操作会被明确拒绝，不会半写入。细粒度配置以包内 schema 与 DSH 宿主配置为准。

## 使用

- **自动记忆**：正常对话即可。会话完成后，后台整理器会提取候选，再按所属领域审核：普通事实与偏好进入记忆草案，经验需有独立来源与真实结果，规则只在明确归属与义务下认领。
- **显式工具**：`engram_find` 搜索相关内容并返回标题与摘要；`engram_open` 打开某条内容的元数据；`engram_read` 按需读取完整正文或技能文件。`engram_remember`、`engram_correct`、`engram_forget` 维护个人记忆偏好。`/engram` 可查看已启用技能或按意图搜索。
- **规则**：明确的用户要求进入 `rule.directive`，无条件的强约束自动生效；带条件内容的规则成为草稿，在沉淀台的「规则」筛选中由审核人启用或退役。生效规则与记忆、经验共用星图与知识地图，按需渐进披露。
- **技能**：在技能管理页新建、修订、启用、停用、恢复或导入自管技能；外部技能只读列出，状态另行标注，不修改源文件。
- **人工复核**：沉淀台列出待处理项；记忆与规则启用、经验验证与启用、技能启用都要求审核人，动作结果会重新读取工作台状态，失败会显示原因而不是假装成功。

## 界面与显示

Engram 使用 DSH 原生主题令牌，支持浅色／深色与中英文。星图默认是深空星海视图，可切换上下分层；每类知识有自己的颜色与可辨认字形（记忆、经验、技能、规则）。默认星海布局里，主题沿环带分布，知识节点按当前密度保持间距：少量节点逐个显示；高密度在适应窗口/中距视野先按主题或分层聚合；继续放大进入近景（缩放比 ≤ 0.95）就解除聚合、重新显示个体，选中或展开聚合也可查看个体；关闭星图聚合开关时始终显示个体。工作台是只读视图，写动作统一经受鉴权的命令接口进入领域包，不直接操作数据库。

- **外壳与头部**：头部把徽标、Engram 标题和副标题压成一行单行置顶，刷新按钮留在头部右侧；容器较窄时自然换行，不横向溢出。界面使用 DSH 原生主题令牌、`--eng-*` 语义间距与圆角，数字使用等宽字形。
- **导航两形态与位置**：顶部横栏与左侧窄栏是同一组工作台模块的两种形态；不再提供右侧布局。位置（顶部/左侧）由「导航位置」分段控件切换，窄栏另有展开/收起钮。整段导航形态由开关 `ui.nav.mode`（界面与星图/导航，默认开）门控：关闭时只显示顶部横栏基线，不读写偏好。
- **入口与布局控制跟随菜单**：顶部模式下，星图入口、工作台菜单和布局切换位于同一条工具带；左侧模式下，星图入口在侧栏顶部、布局切换在侧栏底部，随整个侧栏伸缩。星图入口是独立按钮，不属于 `tablist`，继续受 `ui.star-map` 开关门控并保留禁用原因与焦点恢复。刷新始终留在头部右侧，不随菜单移动。
- **模块由可插拔包决定**：内置的概览、知识地图、沉淀台、技能管理、运行轨迹、控制台六类工作面之上，宿主视图响应里的 `contributions`（每个可插拔包注册的工作台）会实时增减导航模块，不需要改客户端代码；星图是独立浮层入口，不占页签序号。每个视图响应附带只读 `uiSwitches`（`ui.*` 的 `{id,enabled}` 清单）供客户端门控，不新增请求。
- **偏好保存与旧值**：位置与展开是客户端外壳偏好，存于宿主 localStorage 键 `engram:ui.nav`（`{v:1,position:'top'|'left',expanded:boolean}`，默认 `{top,false}`），不是 hub 开关。旧版本保存的 `right` 会安全回退到顶部横栏并保留 `expanded`，界面显示明确提示，原始存储值不会被静默覆写，直到用户做出一次有效写入。读写失败或值非法时同样回退顶部横栏并显示状态提示。
- **星图在控制台内展开**：星图弹层渲染在忆痕控制台 `.engram-shell` 内、只铺满控制台，不再注册为覆盖整个 DSH 的全局层；画布、相机适配、命中、提示与禁用原因都使用控制台局部坐标，控制台尺寸变化时一起适配。打开时只把背景工作面设为 `inert`，弹层本身保持可交互；可用 Esc 或 HUD 中唯一的「关闭星图」按钮关闭，关闭后焦点回到星图入口。打开与关闭只做透明度与位移过渡，不拉伸位图；离屏精灵与暗角缓存按 DPR 失效重建，主画布按设备像素比设置物理像素。
- **星图 HUD 分组**：布局（星海/分层）、缩放（缩小/百分比复位/放大）与显示选项（文字、层环、关系、运动、呼吸、星尘）各成一组；按钮按下有真实状态变化。保存显示选项时按钮暂禁用并显示当前保存项，命令失败保留旧状态并显示可读原因。

![Engram 分层视图](../../../docs/operations/assets/v5-ui-rework/star-sea-layers-dark.png)

## 运行时结构

`createEngramRuntime({dataRoot,...})` 启动自持内核并装配全部默认系统、领域、界面与适配器插件。`dataRoot` 必须是非空字符串；无效配置在创建内核或写入文件前抛出 `SHELL_INVALID_CONFIG`。开发与自动化应使用独立的临时数据目录；真实 profile 使用你的 `$DSH_HOME/engram`。

Boot order: sqliteStore → contentFs → schemaRegistry → gamGraph → writeGate → governance → featureSwitches → memoryPack → experiencePack → skillPack → rulePack → embeddingLocal → indexEngine → disclosureGate → autoProduction → graphOrganize → backgroundJobs → viewApi → uiShell → commandApi → serverAdapter → clientAdapter.

每个插件通过 `whenReady()` 等待就绪；组合启动失败会尽力释放内核并抛出原始错误。返回 `{kernel, services, dispose}`，`services` 是冻结的 22 个服务名映射；`dispose()` 幂等且不删除调用者的数据目录。

可选 `embeddingConfig`、`disclosureConfig`、`autoProductionConfig`、`legacy sleepConfig` 原样传入对应插件，不被 shell 修改。缺少非关键插件时，依赖方在有限等待后进入 unavailable，能力报告给出原因而非伪造成功；关键存储缺失在启动前拒绝。`runtime.assembly` 提供默认清单、分组、可用性与依赖诊断，供健康检查与控制台使用。

**规则路由**：候选 `kind` 为 `memory`／`memory.fact`／`memory.fact@1` 交给记忆包；`experience.*` 交给经验包；`rule`／`rule.directive`／`rule.directive@1` 交给规则包。其他 kind 或不可用的 domain pack 返回保守的 dormant 结果（`no gate provider for candidate kind` 或明确的提供方错误），永不 fail-open。

**按需披露**：`index-engine` 为四类知识维护本地 FTS 与向量投影；`disclosure-gate` 公开 T1 摘要、T2 元数据、T3 原文三级渐进披露并执行预算、去重与撤销；没有常驻 T0 知识注入。后台整理默认由自动生产与持久后台任务完成，可选的 `sleepConfig` 保留给兼容的显式调用方。

**宿主能力**：Host 入口通过 `ctx.tools.register` 注册工具与技能提供方，在 `agent/pre-step` 的自动披露流程中只注入审核通过且按需检索到的材料，并排除注入消息被再次捕获。读取请求可消耗宿主审计上下文；每轮生成的披露消息带有稳定绑定，只有真实请求进入主循环才计数。上下文压缩后会允许同一材料在新上下文重新出现，不影响旧上下文账本。

**客户端与命令**：`client.js` 通过 DSH slots 提供侧栏入口与六个内置工作台（默认「概览」页签），并按可插拔包返回的 `contributions` 动态增减工作面模块；星图作为控制台内的独立弹层入口，不属于页签。`POST engram-api/command` 受鉴权并委托命令 API，浏览器输入不能自行提升权限或冒充审核人。技能导入与服务端工具共享披露预算。真实的模型是否理解并遵守一条规则，最终取决于模型与你的人工审核，而不是本地状态标记。

## 将 Engram 用作工作台

界面完全在 DSH 内工作；也可以把 `dsh-engram` 引入自己的隔离开发环境，通过 `./core` 的运行时 API、`./client` 的界面构建与已认证的 HTTP 路由进行端到端集成。所有数据目录都应指向你授权的本地路径；不要把个人知识或本地数据库提交到公开仓库。

## 许可

MIT。第三方组件与来源见 [engram-kernel THIRD_PARTY_NOTICES](../../engram-kernel/THIRD_PARTY_NOTICES.md)。


## M7.2a2 rule capture UI/host

`createCommandHandler` maps `rule.capture` to trusted actor `ui:inbox` with reason `ui:rule.capture`, and accepts optional `getTrustedSessionId(req)` for a server-derived sessionId only (browser body is never trusted). Rule capture errors map 400 (`RULE_RECALL_*`, `COMMAND_CAPTURE_CONTEXT_REQUIRED`, `WRITE_VALIDATION_FAILED`) or 409 (`RULE_DUPLICATE_TOPIC`, `RULE_CONFLICT_UNRESOLVED`, confirmation codes) and preserve codes. The real InboxPanel rules view offers the minimal create/edit recall form, suggests proposedRecall read-only without prefilling, sends only `rule.capture` for drafts and uses existing `rule.activate`/`rule.retire` for user confirmation. No visual redesign.

## M7.2b2 skill batch review host/client

- `createCommandHandler` injects trusted context `{actor:'ui:skill-manager', reason:'ui:skill.reviewBatch'}` for `action:'skill.reviewBatch'`; browser input `actor` is never trusted and the browser `reason` is only the business reason. `SKILL_GATE_FAILED` maps to HTTP 422 keeping the error code (no details dump); `COMMAND_REVIEW_BATCH_CONTEXT_REQUIRED` maps to 400; unknown failures remain 500 `ENGRAM_COMMAND_FAILED`.
- Actual `client.js` SkillStudioPanel drafts mode adds the pending-review batch queue: pending/stale counts, per-draft checkbox and select-all, one shared reviewer input, retirement reason, comma-separated tags, "Approve selected" / "Retire selected" / "Rewrite tags" actions with an inline per-item confirmation summary (title, revision, revHash) and Cancel that never posts. Confirmed requests call `runCommand('skill.reviewBatch', ..., {detailed:true})` once under a local lock, show per-item succeeded/failed/partial codes, remove only items that really succeeded, never show optimistic success and refetch the view after the response. Age/staleAdvice are hints only: no automatic retire, tag rewrite or activation is performed by the UI, and single-item skill flows are unchanged.

## M7.2a3 rule recall host pre-step

- The existing `createPreStepHandler` is the only real host hook. After the existing T1 semantic card path it calls the same runtime gate's additive non-enumerable `resolveRuleRecall(audit,{position,snapshot,visible})` for `topic-hit` then `this-session`, using `input.messages` as the current visible surface and `latestUserIntent` as the query. It is not a second T1 card: returned rule blocks are wrapped by the host's `createUserMessage` with `source.kind='engram-rule-recall'` and `source.ruleWitness`, appended to the returned decision, and never enter `semanticCard` refs/card ids.
- Only `topic-hit` and `this-session` have a real DSH lifecycle hook here. `session-assembly` and `task-before` are available by direct `gate.resolveRuleRecall` API/unit tests only; no fake host hook is registered and this round does not claim real-machine coverage for them. Visible facts come only from `input.messages`, never `session.events`, event logs or historical databases. A missing/non-available visible surface is `visibility:'unknown'`: already committed legal rules may be conservatively re-sent at most once per context epoch with `degraded:true`; fresh unknown rules are not sent.
- The rule recall fast path is not swallowed by the old semantic `previouslySeen` message/epoch shortcut: rule witnesses are reconciled on every eligible pre-step. The in-memory ledger keeps pending separate from committed until the host-generated witness is actually visible on the next surface; a lost witness after compaction or trimming re-injects the same confirmed revision only. Retired/superseded/version-changed entries are dropped and never revived. Optional `createEngramRuntime({ruleRecall:{maxRulesPerCall,maxCharsPerRule,maxTokensPerTurn,maxTokensPerEpoch,maxAudit}})` / `disclosureConfig.ruleRecall` threads only the new rule-specific limits to the existing gate; it adds no switch, service, DDL or persistence. Rule recall messages are excluded from sleep transcript capture by structured source kind.

## M7.2c1-fix/M7.2c2 host experience observer consumption
- The existing host `session/event` feed (no duplicate wiring) extracts only real `tool/result` envelopes through pure `experienceToolResultEnvelope` and session-end envelopes through pure `experienceSessionEndEnvelope` in `host-hooks.js`; envelopes carry session/epoch/tool/call/sourceRef/lessonIds/enums only and never include prompt, answer, tool body or raw reference tokens.
- Real tool results from recalled lessons become `used`; a real non-Engram execution result after use becomes `helped`/`hurt` through `observer.observeOutcome` (public `ExperiencePack.recordOutcome` semantics); `turn/end` and `session/disposed` send session-end envelopes. Caller-supplied model text/claims are never used to invent outcomes, no LLM is called, and telemetry switch off stops before any write and reads back the disabled shape.
- c2 trial candidates are consumed through the same existing recall card/material tracker: trial-labeled messages are exposed only when `experience.trial` is on, observer stage is derived from the real node state (candidate -> trial), and node state never becomes active through host observation.

## M7.2c3 supervision and feedback wiring reuse
- c3 adds no new host tools or duplicate host wiring: the existing commandApi service delegates the additive supervision actions (`experience.weaken`/`experience.supersede`/`experience.retire`), the existing viewApi service exposes read-only `experienceMetrics`/`experienceObservations`, and the existing `engram_feedback` tool routes lesson outcomes through ExperiencePack via the disclosure gate. Host tests confirm zero-click closed loop, supervision audit, observation view readability and feedback routing without touching live databases or calling LLMs.
