# K8c-16 计划：四工作面改版（沉淀台 / 知识地图 / 运行轨迹 / 控制台）

- 日期：2026-12-24。状态：**设计已收**（lead 同意范围与架构）；待技能管理修复落地后由 other-ui 按本计划实施。**本文件是当前唯一新增产物，尚未开始改代码。**
- 依据：[`blueprint-v5.md` §10/§11](../architecture/blueprint-v5.md)、[`k8c15-v5-ui-blueprint-audit.md`](../operations/k8c15-v5-ui-blueprint-audit.md)、当前 `client.js` / ViewApi DTO / CommandApi / governance / switch hub / 相关测试。
- 只读快照：2026-12-24 11:47 +08，HEAD `1cf3715`，工作树 9 条未提交/未跟踪；`client.js` SHA-256 `e042a820…bde23f`，`view-api.js` `cb7f8937…a21d5`。实施前重新读取当前文件，文内行号只做近似定位。技能管理正在复核的改动属于其他 owner，本计划不重写 SkillStudio 内容区。
- 范围：只改设计中的四页；保留现有六页签与外壳，不新增导航、不重做星图、不引入旧版七导航或自动审批。全部后端扩展为**只读 DTO 投影**，无迁移、无新写命令。

## 1. 共用设计语法与状态

- 版式：沿用 SkillStudio `ew-*` 已验证的头/层级作为参照；四页新增独立 `wb-*` CSS 放现有 `WORKBENCH_CSS`。统一页头：eyebrow 10px/650 → h2 25px/660 → lead 13px（max-width 680）；右侧只放本页计数/只读标记。区块间距 18–24px、卡片内 18–22px；列表用分隔线，不卡中卡；每屏一个主操作，其余 quiet。
- 颜色/形状：只用 `--dsw-alias-*`；只有知识地图的主题色点用现有 `engramThemeColor(themeId)`（与星图同主题同色）。类型用形状 SVG + 文字，不靠颜色：记忆正八面体、经验立方体、技能正二十面体、主题十二面体。
- 可访问性：可选行用 `<button>` + `aria-pressed/aria-current`；折叠 `aria-expanded`；开关 `role=switch` + `aria-checked`；可见焦点；命令反馈保持 `aria-live`；新增过渡在 `prefers-reduced-motion` 下关闭；中英文文案同步补 `messages.en/zh`。
- **统一状态**（替换当前只显示一行 Loading View data 的 `EmptyState`）：首次载入显示对应面板骨架（页头仍在）；已有数据刷新不清空，只加 `aria-busy`；首次错误显示错误卡（标题、原始 error 文本、重试）；刷新失败保留旧内容并在顶部显示错误条；`view.enabled===false` 显示禁用态（页面标题、原因、被哪个开关停用；非控制台页可给“去控制台”，控制台自身不给）；数据为空与筛选无结果用不同文案；命令失败不乐观改状态。

## 2. 沉淀台 Inbox

### 2.1 主任务与现状病灶

主任务是**基于原文与证据完成人工复核**，并补充经验证据/结果；不是阅读列表后盲点按钮。

- `InboxSummary` 只在 `items` 上算类型数；`item.excerpt/theme/updatedAt` 由 View 生成却全未渲染；行内只有 `title · state + 按钮`，reviewer 是页面顶部全局输入，切换到下一条不会清空。
- 经验目录是 `data-engram-experience-manager` 内平铺的 `div` 和常驻原始表单；只有计数与 lastOutcome，无 evidence/feedback 明细，无法判断“两条独立支持”和真实结果。
- Inbox 仍包含 skill draft 的旧入口 `skill.revise.open` → `data-engram-revise-form`（只 name/description/tags/body，body 为空），必须从 Inbox 移除，交回 SkillStudio。外层 `controls`、`externalUI`、`newSkillUI` 及旧 `edit/draft` 相关状态是死路径，一并删。

### 2.2 新版版式与交互

1. 页头 `沉淀台` + lead（基于原文与证据完成复核）；右侧精简计数，不放四张统计卡。页内二级分段：**待复核 {total} / 经验库 {experience.total}**，默认待复核。待复核内放类型筛选片 全部/记忆/经验/技能（计数从 items 算）。
2. **待复核：左列队列 + 右列复核台**（参照 SkillStudio 的成功结构）。
   - 左行：类型形状+类型名、标题、更新时间；选中左侧细条。右详情：类型 eyebrow、标题、本地化 state pill、主题色点 + `theme || 未分类`、`updatedAt`、`#revision`，然后是 `excerpt` 引用块（240 字符截断如实呈现，不假装全文）。
   - 经验候选项详情复用 `EvidencePanel`：按 id 从同一响应 `experience.items` 取，直接显示现有证据/结果与核验门槛提示，再在底部做 verify/activate。
   - 技能草案详情只读：说明“完整正文与修订在技能管理处理”，唯一主按钮 **“在技能管理中审阅 →”**；Inbox 内不渲染 skill.activate/revise/retire 命令和旧表单。
   - 操作条按 `item.actions` 放右栏底部。reviewer 输入移入本条操作条，**复核人为明示的会话级状态**：Inbox 与 SkillStudio 共用同一值（标签“复核人（本会话沿用）”）；手动切行、筛选与自动推进均不清空，仍按“是否填写”控制必填动作；`memory.promote/reject` 无 reviewer 时禁用并提示“请先输入复核人”，`memory.retire` 与 experience 动作不额外要 reviewer。按钮只在 busy 或 reviewer 字段门槛不满足时禁用；**不用客户端复算 experience 门槛拦按钮**，只显示提示（2 个不同 independenceKey 的 supports、至少 1 个 helped/hurt；由后端强制）。成功后刷新；若该项离开队列，自动选下一条并 aria-live 报成功；失败在操作条上方就地显示后端 error，保留原选择与数据。
3. **经验库：同样左列 + 右详情**。
   - 左行：标题、state pill、`证据 N · 结果 M`、updatedAt。
   - 右详情：标题 / state / 主题 / 时间 / revision / `excerpt`；**判断依据**分两段。证据行 = stance 中文标签（支持/反驳/背景）+ 来源标题（用 `sources` 按 sourceId 解析，副显 kind/uri）+ 摘录（缺失明确“未提供摘录”）+ `independenceKey` + `actor` + 时间；结果行 = helped/hurt/neutral + note + actor + 时间。空段各有说明，不显示裸计数。
   - “添加证据”“记录结果”“添加来源”都是**按需展开的次级面板**，不常驻。添加证据：已有来源下拉、stance、excerpt、independenceKey、actor；无来源时禁用并提示“先添加来源”，可就地展开来源表单。记录结果说明 helped/hurt 计入真实结果、neutral 不计验证；active+hurt 自动 weakened 以刷新后的真实 state 呈现。来源列表放“证据来源 (N)”折叠区，展示 title / kind / uri / createdAt。
4. 本拍只读增强现有 `experience.*` 命令，**不新增** weaken/stale/reactivate/supersede 等生命周期命令；它们在交付说明中列未闭合缺口，不能声称 §6 完成。

### 2.3 字段与最小后端扩展

已可用：`items[].{id,typeId,state,revision,title,theme,excerpt,updatedAt,actions}`、`total`；`experience.items[].{id,state,revision,title,theme,updatedAt,evidenceCount,feedbackCount,lastOutcome}`、`experience.total`、`sources[].{id,kind,uri,title,createdAt}`。

`view-api.js` `inbox()` 给 `experience.items[]` 增：

```js
excerpt: excerptOf(data.text),          // 与 pending excerpt 同一上限
evidence: [{ id, sourceId, stance, excerpt, independenceKey, actor, createdAt }],
feedback: [{ id, outcome, note, actor, createdAt }]
```

全部来自现有 `governance.listEvidence/listFeedback`，只读、无迁移；`sources` 保持原形，client 按 sourceId 解析标题。`view-api.test.js:112` 现断言“directory does not leak evidence excerpts”，改为断言投影正确；补空数组、节点隔离、读后不变测试。若后续要 >240 字全文，另加 `text` 或 detail 请求，本拍不把 excerpt 冒充全文。

### 2.4 状态

- 载入：页头 + 队列骨架。空待复核：“待复核队列已清空”，若经验库有数据给“去经验库”。筛选无结果：行内说明 + 清除筛选。经验库空：说明经验来源，不展示空表单。
- 错误/禁用：页面错误卡 + 重试；禁用显示 `view.enabled=false` 原因；busy 全按钮禁用，点击项标“处理中…”。
- 窄屏：≤980px 单列，左列 `max-height:240px` 独立滚动后接详情；≤640px reviewer 全宽、actionbar 换行、详情内边距 18px；无页面横向滚动。

### 2.5 端到端验收脚本（隔离真实 Web + 临时库，真实 fetch）

- **I1 记忆转正**：造 memory candidate（唯一 excerpt、theme、updatedAt）。打开默认沉淀台→断言行有类型/标题/时间；详情显示 excerpt、主题、本地化时间；reviewer 空时 promote 禁用；填 reviewer 点转正→抓 POST `memory.promote {nodeId,expectedRevision,reviewer}`→随后 GET inbox→该项消失、计数减一、成功提示可见。reject/retire 同法覆盖。
- **I2 技能交回**：造 skill draft（唯一正文 marker）。Inbox 选它→无 `data-engram-command=skill.revise/skill.activate`、无 `data-engram-revise-form`；点“在技能管理中审阅”→`skill-manager` tab 选中、SkillStudio 选中该草案、详情请求带 `nodeId`、完整正文可见、点修订时全部字段预填。**与技能 owner 的接口**：SkillStudioPanel 接收 `focusRequest={id,token}`（或等价），effect 清空搜索、切 drafts、设 chosenId。
- **I3 证据到结果**：造 active lesson + 2 个不同 independenceKey 的 supports + 1 个 helped 结果/反馈。进经验库选它→断言 stance、来源标题、excerpt、key、actor、时间、note 全显示；添加证据提交→断言 POST payload（trim 后）且出现新行与计数+1；记录 hurt→刷新后 state 为 weakened（后端自动弱化）。另测无摘录明确文案、空目录/无来源禁用。
- **I4 状态与窄屏**：延迟首载只现骨架；强制 500 显示错误+重试可恢复；刷新失败保留旧数据；置 `ui.inbox=false` 显示禁用态；390px 断言 `scrollWidth<=clientWidth`、详情在列表之后、操作按钮不被裁。

### 2.6 预计改动/测试

`client.js`：替换 `InboxSummary`/legacy `actionUI`/`experienceUI` 为 `InboxPanel` 及子组件，删除死 `controls/externalUI/newSkillUI` 与不再需要的外层 `edit/draft/expEdit/sourceDraft` 状态；EngramPage 增 `focusRequest` 传技能工作室。新增 `wb-*` CSS 与中英文案。更新 `client-shell.test.js`：`inbox candidate renders…`、`inbox experience forms…`、`experience evidence form disables…`、`inbox landing stays lazy…`，新增 I1–I4 合同；更新 `view-api.test.js` 94–118 附近。**不编辑 SkillStudio 内容区。**

## 3. 知识地图（非星图 tab）

### 3.1 主任务与现状病灶

主任务是**只读探索知识**：按主题→类型→节点找到一条知识，读出说明与关系，再知道去哪里处理。现状 `KnowledgeTreePanel`：`themes` 为空时提前 return，连页头都消失；其余就是单列长卡（主题→类型文本 glyph→节点标题+state badge）。`revision/shape` 未用；无搜索、筛选、折叠、选中、详情、边；像审计清单不像地图。

### 3.2 新版版式与交互

1. 页头始终渲染：标题、lead（只读）、右侧 `{totalThemes} 主题 · {totalNodes} 节点 · {totalEdges} 关系` + “只读”。
2. 工具栏：类型筛选片 全部/记忆/经验/技能（形状 + label + 数量）与搜索框（节点标题/主题名/类型名）。客户端即时，基于当前完整 DTO；无后端分面依赖。
3. **双栏探索器**：
   - 左 `目录`（约 300–330px，自滚动）：主题 accordion，同时只开一个，首屏开第一个有节点的主题。主题头 = 主题色色点/小十二面体 + label + count + 展开箭头；内部按记忆→经验→技能分组，type 行 = 形状 SVG（八面体/立方体/二十面体）+ 中文类型 + count；节点行 = 标题 + 选中强调条，可加“有 N 条关系”小标记（edges 度数）。搜索/筛选时显示匹配结果并按主题分组，清除后恢复；无匹配与空数据区分。
   - 右 `详情`：无选择提示“从左侧选择一个节点”；默认选第一个可见节点。选中后仅发 `GET engram-api/view?name=knowledge-tree&nodeId=<id>`（列表不重载，仅详情骨架）。成功显示：大形状+类型 eyebrow、标题、state pill、主题色 + `theme`、`#revision`、`updatedAt`；正文 `data.text` 可换行。字段按类型：memory→tags/scope/kind/confidence；experience→conditions/tags/scope/confidence；skill→description/whenToUse/tags/两个 flags（不返回 SKILL.md 正文，给“在技能管理中查看完整技能”提示）。
   - **关系区**：`superseded-by` outgoing 显示“已被取代 →「peer 标题」”；incoming 显示“← 取代了「peer 标题」”，小字保留关系码；peer 是按钮可切到该节点；未知 relation 原样显示；无关系说“未记录与其他节点的关系”。全程无写命令按钮。
4. `view-api.knowledgeTree({nodeId?})` 必须新增（纯前端无法补）：

```js
{ generatedAt, totalThemes, totalNodes, totalEdges, themes, // themes 原形
  edges: [{ id, fromId, toId, relation }],                 // 与 starMap 同形
  detail?: { id, typeId, schemaVersion, state, revision, title, theme, themeId,
             shape, updatedAt, data,                      // 白名单拷贝，不含 skill body
             relations: [{ id, relation, direction: outgoing|incoming,
                           peer: { id, title, typeId, state } }] } }
```

`nodeId` 空串/非字符串→`VIEW_INVALID`；不存在→`VIEW_NOT_FOUND`；读取不改库。无 `nodeId` 不返回 `detail`。`edges` 用现有 `graph.listEdges({})`；relations 由全量 edges 在 from/to 两侧过滤，peer 标题从当前 node 找。**host 改动**：`host-plugin-core.js` view route 第 33 行目前只允许 `skill-manager` 带 nodeId，需放行 `knowledge-tree`（其它 view 继续 400）。缺口：只有现有 superseded-by 关系；证据/审阅留在沉淀台；不做编辑或新图形渲染。

### 3.3 状态

- 载入：目录 + 详情骨架；空数据 `themes=[]` 仍保留页头和“还没有沉淀知识”；搜索/筛选无结果另文案 + 清除；选中节点刷新后不存在则选第一个可见节点并就地提示。
- 详情请求失败：列表保留，右栏错误 + 重试；页面级错误同统一状态；禁用显示受 `ui.knowledge-tree` 开关停用及原因。
- 窄屏：≤1020/980px 单列，目录最大高约 300px 自滚动，详情在下；≤640px 工具栏换行、搜索全宽、关系行换行；长文本 `overflow-wrap:anywhere`，无横向滚动。

### 3.4 端到端验收脚本

- **K1 目录→详情**：造 2 主题（含空主题/未分类）与 3 类型节点（memory 正文 marker、experience conditions、skill 摘要）。打开知识地图→断言 header 计数、形状与类型文字；展开另一主题；点 memory 节点→请求带 `nodeId`；详情显示完整 text、theme、state、revision、updatedAt 与 tags/kind 等；无原始 JSON、无命令按钮。
- **K2 关系跳转**：造 old→new `superseded-by` 边。选 old→关系区有“已被取代 →「new 标题」”；点 peer→详情切 new 且变 incoming“取代了 old”；回选 old 无旧详情残余。读前后 graph 节点/边/runs 数量不变。
- **K3 搜索/筛选/空态**：输入唯一标题只剩匹配节点/主题且结果数正确；叠类型筛选缩到 0 时出现“无匹配”+清除；清空恢复层级；服务端空 themes 仍见页头与空态。
- **K4 移动与异常**：390px 目录/详情单列、无横向溢出、形状与文字标签仍在；延迟详情显示骨架；detail 请求 500 时列表保留并可重试；置 `ui.knowledge-tree=false` 显示禁用态。

### 3.5 预计改动/测试

`view-api.js knowledgeTree`、`host-plugin-core.js` 的 nodeId 白名单；`client.js` 重写 `KnowledgeTreePanel`，新增 `ShapeIcon`/共享状态组件与 `wb-*` CSS、locale。`view-api.test.js:52-72` 更新顶层字段并新增 detail/edges/不存在/无副作用/不泄漏 skill body；`view-api-adversarial.test.js` 补非法 nodeId/未知节点/原型键；`host-wiring.test.js:137` 附近新增 `knowledge-tree&nodeId=` 200 且 `controls&nodeId=` 仍 400；`client-shell.test.js:427/434` 对应旧结构断言重写并新增 K1–K4。

## 4. 运行轨迹 Runtime trace

### 4.1 主任务与现状病灶

主任务是**对一次运行/事件做诊断**：哪次失败、处理到哪、完整指标、错误是什么、outbox 是否处理及 payload。现状 `TracePanel`：runs 平表只显示前 8 个 number/string stats，丢 `cursorBefore/After`；error 仅 truthy 单行；outbox 取末尾 12 条且仅 eventType/subjectId/revision/createdAt；无 payload/processedAt、无筛选/详情/总数；两列表没有“还有多少未显示”。

### 4.2 新版版式与交互

1. 页头 + lead + 右侧：`最近 N / 共 totalRuns 运行 · 最近 N / 共 totalOutbox 事件 · 待处理 pendingOutbox`。值未知只显示已确认的数组长度，不伪造总数。`generatedAt` 标“数据截至”。
2. 主分段：**运行 / 事件**（带数量），各自“筛选条 + 左列表 + 右详情”。
   - **运行**：状态片 全部/成功/失败/运行中；类型下拉（loaded runs 的 kind 去重）；时间范围 全部/近24h/近7天；run id 搜索。左行：状态图标+文字（不只颜色）、kind、开始时间、耗时；选中高亮。筛选只作用于已载入窗口，界面明写“在最近 N 条中筛选”；无结果显示“没有符合这些条件的运行”+清除。
   - **事件**：事件类型下拉（去重 eventType）、处理状态片 全部/待处理/已处理、subjectId 搜索、相同时间范围。“待处理”= `processedAt == null`，不得用 `—`；已处理显示 processedAt。左行：eventType 人类可读名+原码、subjectId、revision、状态 pill、createdAt。空/筛选空各自文案。
3. **运行详情**：
   - 头：kind 标题、状态 pill、完整 run id；起止时间与安全耗时（无效时间不显示 NaN；未完成为“进行中”）。
   - **游标**：cursorBefore → cursorAfter 两块结构化展示（对象用 key/value 小表，null 明示 null/首次）；JSON 相等显“未推进”，变化显“已推进”。
   - **错误**：有 error 则强调警报框完整显示，不截断、不 muted；无则不出现。
   - **完整 stats**：绝不 slice/key 过滤；递归渲染所有类型。sleep 可读增强：`items.{total,created,duplicates,failed}` 四指标、`batches[]` 每批 batchId/cursor/items/model、`models[]` 全列、`usage` 所有键值、`index` 完整、`trigger/sourceId` 等字符串/布尔也显示；未知键走递归 fallback。附 `<details>` 原始 stats JSON（可展开全量）。
4. **事件详情**：eventType + event id；元数据 subjectId、revision、createdAt、processedAt（null→“尚未处理”）；payload 递归结构化全量展示，附原始 JSON `<details>`；payload 为空说“无 payload”。**不做伪造的 run↔outbox 因果连线**（表中无 runId 关联）；subject 节点跳转非本拍 MVP。
5. 不设自动轮询，沿用全局刷新。`runtimeTrace` 已读全量再切片，只补 totals：

```js
totals: { runs, outbox, pendingOutbox }
```

无迁移。未含：服务端筛选/分页（当前仅最近窗口客户端筛并明确标示）；sleep item 级错误明细未 expose，不把 run.error 当完整条目错误列表。

### 4.3 状态

- 载入：双栏骨架；空 runs/outbox 各自说明；筛选无结果独立；错误/重试与刷新失败保留旧内容；禁用显示 `ui.runtime-trace` 原因。
- 窄屏：≤980px 上下布局（列表 `max-height` 自滚后详情）；≤640px 筛选片换行、时间/类型下拉占满一行、游标前后堆叠；`pre`/JSON 块自身 `overflow:auto`，页面无横向滚动；长 error/payload `overflow-wrap:anywhere`。

### 4.4 端到端验收脚本

- **T1 失败睡眠 run**：临时 governance 造 failed sleep run：`cursorBefore={sourceId,cursor}`、cursorAfter 相同、error 含长文本、stats 含 sleep 全套且 usage/models >8 键/多批。打开运行选它→完整 error、前后游标可见且“未推进”、4 个 item 指标、全部 batches/models/usage 键及布尔/数组可见（不是前 8 个）；展开 raw JSON 与 stats 一致。
- **T2 outbox payload/processedAt**：造/更新一条 processedAt=null 的 `node.created`（payload 含嵌套 data 文本 marker）与一条已处理 ISO 事件。切事件→待处理行显示“尚未处理”、已处理显示具体时间；选事件→payload 嵌套 marker/text、subjectId、revision 可见且 raw JSON 全量；待处理/已处理筛选正确。
- **T3 总数、窗口与筛选**：临时库造 >50 runs（如 55，含 succeeded/failed/多 kind）与 >50 outbox。页头显示 `最近 50 / 共 55`（不把窗口当全量）；点失败片只余 failed；清筛选恢复；选 kind 与时间范围组合；造无匹配显示空筛选态且清除恢复；outbox 类型/待处理筛选同验。
- **T4 状态与移动**：延迟首载骨架；500 错误+重试恢复；置 `ui.runtime-trace=false` 禁用态；390px 下长 payload/游标不撑宽页面（`scrollWidth<=innerWidth`），详情在列表之后。

### 4.5 预计改动/测试

`view-api.js runtimeTrace` 加 totals；`client.js` 重写 `TracePanel` + 递归 `DetailValue/JsonDetails` + 筛选/详情状态 + `wb-*` CSS/locale。`view-api.test.js:121-140` 补 totals 准确性（切片前计数、pending 数、只读）；`client-shell.test.js:427/434` 附近重写并新增 T1–T4；补 null/空 stats/非对象 payload 不崩。host route 不变（totals 在 data 内）。

## 5. 控制台 Controls

### 5.1 主任务与现状病灶

主任务是**看懂真实开关状态、生效点和依赖，再安全覆盖/恢复**。现状 `ControlsPanel` 按 owner 分组显示 title/id/override/状态点/按钮；不显示 default、dependsOn、effect；override null 显示 “N/A” 含糊；当前按钮用 `!sw.enabled`（有效值）发 `setEnabled`，当“期望开启但被依赖阻塞”时重复发 enable 永远不变；页面不说明为何不可用。

### 5.2 新版版式与交互

1. 页头 + lead：“开关决定哪些路径会被执行；修改立即生效，清除覆盖回到默认。”右侧 `生效中 N · 已停用 D · 已覆盖 O`（O 由 override!=null 客户端算）。
2. 工具条：搜索框（title/id/owner/effect.frontend/effect.backend/dependsOn）；状态片 全部/生效中/已停用/被依赖阻塞/已覆盖（带计数）；无匹配文案+清除。按 owner 分节，节头 owner + 数量；行间用分隔线，不每行一张卡。
3. 每行（状态不只靠颜色）：
   - 标题（manifest title，回退 id）+ id mono；右侧开关 `role=switch aria-checked={requested}`，`requested = override !== null ? override : default`。**点击发 `controls.setEnabled {id, enabled: !requested}`**，不是 `!enabled`。busy 时全行禁用；不做乐观更新，成功重读 View 后以服务端为准。
   - 状态 badge：`requested && enabled` → 生效中；`requested && !enabled` → **被依赖阻塞**；`!requested && override===null` → 已停用（默认）；`!requested && 已覆盖` → 已手动停用。`blockedBy = dependsOn.filter(dep => switchesById[dep]?.enabled === false)`；缺失未知依赖标“依赖未登记”。`requested=true` 且阻塞时明写“期望开启，被依赖阻塞：{blockedBy ids}”；仍允许切换 requested（可先设回关闭，后端照常持久 override）。
   - 明示元数据：`默认：开/关 · 覆盖：未覆盖 / 已覆盖为 开/关`；`依赖：ui.shell（生效中）…`，无则“无依赖”，未满足用文字“未启用”+“需先启用 X”；`生效点：前端 <effect.frontend> · 后端 <effect.backend>`（长串可换行，缺字段降级“未提供”不崩）。
   - override !== null 时显示 quiet 按钮**“恢复默认”** → POST `controls.clearOverride {id}`，成功后重读。
4. `view-api.controls()` 只补 `effect`：hub snapshot 已经返回 `effect:{frontend,backend}`（`hub.js` #describe），ViewApi 的 map 漏了；只加投影，不改 hub/manifest。依赖是否满足客户端用全量 switches 推导，无需后端。**缺口**：审计确认 external.* 动作与 autoSleep 无专属 manifest 开关，UI 不凭空造行，需另立后端开关/策略任务。

### 5.3 状态

- 载入：分组骨架；空 switches：“没有登记任何功能开关”；筛选无结果独立；错误/重试/刷新失败保留旧数据；禁用显示 `ui.controls` 原因且不给去控制台按钮；busy 全开关禁用 + 顶部/命令区 aria-live “正在应用…”，失败显示原始 error 并保持上次确认状态。
- 窄屏：≤760px 行改竖向堆叠，开关右上，依赖 chips 换行；≤640px 搜索与筛选全宽；effect/id 长串 `overflow-wrap:anywhere`，无横向滚动。

### 5.4 端到端验收脚本

- **C1 default/override/effect**：用真实 manifest，先经命令设 `ui.star-map.labels=true`（default=false）再打开控制台：该行显示 `默认 关`、`已覆盖：开`、`生效中`、effect 前后端两串、id/title；点“恢复默认”→抓 POST `controls.clearOverride {id}`→重读后未覆盖；另测 override=false 的 default=true 行显示“已手动停用/已覆盖为关”。
- **C2 依赖阻塞**：经命令置 `memory.pack=false`，打开控制台。断言 `memory.review`（default true，无 override）显示“被依赖阻塞”、原因包含 `memory.pack 未启用`，switch 仍 requested=true，所有 memory.* 子项都不显示生效中；切回开启 memory.pack 后重读→子项恢复生效中。阻塞下点击子开关发的是 `enabled:false`（按 requested 取反，不是无效发 true）。
- **C3 搜索/筛选/动作失败**：搜索 `sleep` 仅剩 `sleep.runtime`（或标题/effect 匹配项）；点“被依赖阻塞”只列 C2 子项；无匹配文案；让 `controls.setEnabled` 返回 500→行内/页顶可见错误、开关保持原确认值；重试成功→刷新并 aria-live 成功。
- **C4 状态与窄屏**：延迟首载骨架；初次 500→重试恢复；置 `ui.controls=false` 显示禁用态；390px 长 effect/多依赖不溢出不重叠、按钮可点且状态不只在颜色里。

### 5.5 预计改动/测试

`view-api.js controls` map 增 `effect`（防御性拷贝）；`client.js` 重写 `ControlsPanel`（requested 逻辑、blockedBy、搜索/筛选、行布局）+ `wb-*` CSS/locale；删旧未用的 `controls` const。`client-shell.test.js:60` 更新并新增 C1–C4；`view-api.test.js:136` 加 effect 全量存在/纯读断言；对抗测试补 malformed effect 投影（不崩溃）与只读。无需改 hub 或 host route。

## 6. 最小后端小扩总表（均只读投影、无迁移、无新写命令）

| # | 文件/方法 | 最小改动 | 用于 |
|---|---|---|---|
| 1 | `packages/system/view-api/src/view-api.js` `inbox()` | `experience.items[]` 增 `excerpt`、`evidence[]`、`feedback[]`；来源沿用 `sources` | 沉淀台经验依据 |
| 2 | `view-api.js` `knowledgeTree()` + `packages/adapters/dsh-engram/host-plugin-core.js` route | `nodeId` option、`VIEW_NOT_FOUND/VIEW_INVALID`、`detail`（白名单 data+relations）、`edges`、`totalThemes/totalNodes/totalEdges`；host 放行 `knowledge-tree?nodeId=` | 知识地图详情/关系 |
| 3 | `view-api.js` `runtimeTrace()` | 增 `totals:{runs,outbox,pendingOutbox}`（切片前全量计数） | 轨迹总数/截断诚实 |
| 4 | `view-api.js` `controls()` | 投影已有 `effect:{frontend,backend}` | 控制台生效点 |

## 7. 实施顺序、文件与验证

1. 先冻结现有技能管理未提交改动并取得 lead 放行；重读 `client.js`/`view-api.js` 当前版本，避免覆盖其他 owner 的修改。
2. 后端小扩 + 测试（一次只读提交）：`view-api.js` 四项投影 → `view-api.test.js`/`view-api-adversarial.test.js`；host 只放宽 knowledge-tree nodeId → `host-wiring.test.js`。
3. client 共用件：`wb-*` CSS、共享页头/状态/骨架/DetailValue/ShapeIcon；新 locale 文案；不动 SkillStudio 内容区，只加 `focusRequest` 入口。
4. 按 **控制台 → 知识地图 → 运行轨迹 → 沉淀台** 改页面；每页先补会失败的 DOM 合同再实现，页面独立提交。
5. 四页完成后统一过：隔离真实 Web E2E（I1–I4、K1–K4、T1–T4、C1–C4）、亮/暗 1440 与 390 截图目检、全仓测试、`git diff --check`。真桌面由用户刷新只读签收；单元/视觉/真机证据分开报，不用单测冒充签收。

**预计文件**：`packages/adapters/dsh-engram/client.js`、`packages/system/view-api/src/view-api.js`、`packages/adapters/dsh-engram/host-plugin-core.js`、`packages/system/view-api/test/view-api.test.js`、`packages/system/view-api/test/view-api-adversarial.test.js`、`packages/adapters/dsh-engram/test/client-shell.test.js`、`packages/adapters/dsh-engram/test/host-wiring.test.js`；实施完成后另补对应 `docs/operations` 验收。

**明确不做/不能冒充完成**：经验 weaken/stale/reactivate/supersede 等主动生命周期 Command API；external.* 与 autoSleep 的 manifest/策略开关；轨迹服务端分页/全局筛选与 run→outbox 持久关联；技能脚本/导入（技能 owner 范围）；知识地图证据明细；旧版七导航/自动审批。以上不阻塞四页最小闭环，但须在交付说明列为未闭合缺口。
