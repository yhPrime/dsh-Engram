# K8c-17 实施计划：技能管理完整化

- 日期：2026-12-24。状态：**计划稿，待 lead / 用户批准；尚未授权改代码、迁移、开关、重启或提交。本文件是当前唯一新增产物。**
- 基线：HEAD `26678adb9c0d945a762610aab9c1d802989b1182`（`feat(engram): redesign skill manager around draft review`，下称 K8c-16 第一批）。该提交已含 SkillStudio 的正文读取、完整修订预填、来源/历史/评审、脏编辑守卫与 `sleepRuntime.skillProvenance`。工作树另有 **other-ui 的未提交四页重做**（client/host/view 及相配测试）；它们不是本计划基线，不评价、不覆盖、不修改。下文的文件位置以函数名/HEAD 为准，实施前重读最新工作树并先等 other-ui 收口或由 lead 串行分派。
- 依据：[蓝图 §5.1/§6/§7/§10/§11](../architecture/blueprint-v5.md)、[k8c15 审计](../operations/k8c15-v5-ui-blueprint-audit.md)、[k8c16 四页计划](2026-12-24-k8c16-workbench-redesign.md)。本计划只收技能管理及其直接契约；旧版七导航、四页面改版、经验生命周期、星图均不重开。
- 只读取证：已读 HEAD 的 `skill-pack.js`、`skill-content.js`、`external-skills.js`、`external-skill-manager.js`、`host-plugin-core.js`、`host-hooks.js`、`host-skill-provider.js`、`sleep-runtime.js`、`view-api.js`、`command-api.js`、`contracts/ports.js`、client SkillStudio 及相配测试；未执行测试、未写库、未做 live UI。

## 1. 目标、边界与排序原则

**目标**：在唯一编辑入口 SkillStudio 内，把“手工新建/模板”之外的完整技能管理补齐：能把一份 SKILL.md 导入为草案；能安全看脚本/参考文件并在受控范围编辑；能读懂外部技能为什么不可用、谁遮蔽谁；能明确区分弃用与回收并恢复；来源、actor、reason 不再把导入/fork/睡后说成“手工新建”；睡后引用只在能被验证的最小范围提供。

**不变的红线**

- 只有 `skill.entry@1` 的 `draft→active→deprecated→retired→draft` 状态机；导入只到 **draft**，不自动激活、不自动纳入检索/注入。模板仍是前端文字预填，不产生后端对象。
- 浏览器只提交数据，不执行脚本、不读服务端本地路径、不自动访问正文里的链接/路径。脚本永不自动执行；所有 HTML/Markdown/脚本内容只作文本/受控展示。
- 后端是校验/大小/路径/重复/开关的权威；UI 不乐观改状态，不自行复算业务门槛；错误可定位，未知不冒充本地/成功/无来源。
- K8c-16 四页与源码不属于本计划写区。任何实现必须先得到 lead 的任务分派；需要新增持久字段/迁移的部分见 §7 审批门。

**优先级速览**

| 级别 | 切片 | 是否需新 SQLite schema/迁移 | 说明 |
|---|---|---|---|
| P0 | 修订不丢脚本（契约保护） | 否 | 当前第一批编辑器不发送 `scripts`，`SkillPack.#buildVersion` 把它当空数组；带脚本技能只要在 UI 编辑正文就会在新 revision 中丢掉全部脚本。先止血。 |
| P0 | SKILL.md 导入→draft（粘贴+单文件） | 否 | 新 CommandApi 动作 `skill.import` + SkillPack 方法；保留现有 64KiB HTTP 请求上限，P0 限 40KiB 原始字节；大小不截断，超限明确报错。 |
| P0 | 文件只读查看 | 否 | SKILL.md 已有；加按需只读文本查看（脚本/未来 manifest 内参考），后端校验 manifest/hash/大小/UTF-8。 |
| P0 | 外部诊断/优先级/遮蔽 DTO→UI + 专属开关 | 否 | 只读投影+展示；新开关登记并强制；不改外部源文件。 |
| P0 | 显式回收区、弃用分列、模板措辞 | 否 | 复用 retired/restore；无硬删除。 |
| P0 | 真实 actor/reason、来源称谓、复核人措辞 | 否 | 只写事实：渠道/领域 actor 与服务端 reason；自由文本 reviewer 不称已验证身份。 |
| P1 | 脚本文本编辑；参考文件写入需另批 | 否（仅现有 scripts 写入）；参考写入另批 | 完整 revision 语义、保留旧版本；二进制/执行不支持。 |
| P1 | 睡眠原文引用/证据最小链 | **是**，新表+迁移+提取契约/提示变更 | 独立批准后才做；无回填、不存全文、不证明因果。 |
| P1 | 大文件导入/大脚本编辑（升请求上限）；外部动作审计；可写 roots | 路由/状态文件契约另批 | 均不是 P0 前置，不随 P0 顺便做。 |

## 2. P0 设计与验收口径

### 2.1 先止血：编辑绝不偷偷丢文件

现状：HEAD 编辑器 `openReviseNow`/提交只含 name、description、whenToUse、tags、body、两 flags；`revise` 的 `scripts ?? []` 重建 manifest 只剩 SKILL.md。后端已有不可变内容目录和脚本写入，不应重写存储；修的是提交契约与 UI 完整性。

- `skill.revise` 采用**可选字段语义**：`scripts === undefined` = 保留当前 revision 的脚本集合原字节不变；`scripts: []` = 明确清空；`scripts:[{path,content}]` = 用这个**完整集合**替换。`draft` 省略仍为空集合。后端从当前节点/内容仓验证并复用旧脚本 bytes，再和新的 SKILL.md 一起生成新 revHash；不能靠 UI 只传“未改”。这改变“省略等于清空”的旧行为，归入需 lead 批准的契约变更；旧测试若依赖省略清空须改为 `scripts:[]`，新增保留测试。
- 回归硬用例：带 `scripts/check.mjs` 的 draft/active/deprecated，只改 body 或不传 scripts 的 revise，新 revision 的 files 中脚本路径/sha256/size 与旧一致，旧 revision 内容完整；`scripts:[]` 才无脚本；有 scripts 时仍传旧路径新内容就正常替换。脚本校验失败不得留下新内容目录或新节点。
- 之后才允许 UI 在 Files 页编辑。若不能完整读取全部脚本，只能做“不提交 scripts”的正文/元数据编辑；任何脚本改动禁用并解释，不能把部分脚本数组当完整集合提交。

### 2.2 SKILL.md 导入：粘贴与浏览器文件都经 CommandApi 到 draft

**流程**：浏览器选择单个 `.md`/粘贴 → 在浏览器内读成 UTF-8 字节、严格解码校验 → 仅提交承诺的 JSON 数据（不提交本机绝对路径）→ authenticated `POST engram-api/command` `{action:'skill.import', input:{filename, contentBase64}}` → CommandApi 门禁 → SkillPack 校验并创建普通 draft → 响应；UI 重读 View，切换“草案”并选中新 id。后端不接收 `path`、`filePath`、`sourcePath`、`url`、`apply`、`actor`、`reason` 等字段。

**契约（P0，新增，无状态版本升级）**

- `CommandApi` 的 `ACTIONS` 登记表增 `skill.import`，group `skill-manager`，uiSwitch `ui.skill-manager`，required `filename`、`contentBase64`，其余未知字段一律 `COMMAND_INVALID`。`CommandApi` 仍只委派：`this.#skill.importDraft(input, context)`；`SkillPack.importDraft` 负责全部校验/去重/落 draft，写本身仍走既有 content store + write gate，绝不绕过状态机。
- `filename` 仅显示/诊断用：字符串、去首尾后 1..120 字符、basename（拒绝 `/`、`\`、盘符、`..`、NUL 等），须以 `.md` 结尾；不用于读写文件。粘贴默认 `SKILL.md`。`contentBase64` 必须是规范 Base64，解码后 **原始字节 ≤40 KiB（40960）**；不静默截断，超限 `SKILL_IMPORT_TOO_LARGE`。40 KiB 经 4/3 Base64 与默认 JSON 包装后仍低于现 host `BODY_LIMIT=64 KiB`；客户端同时检查最终请求字节数，超限在对话框内报本地提示，不发送半截。
- 后端用 `TextDecoder('utf-8',{fatal:true})` 严格解码；拒绝 NUL、除 `\n\r\t` 外的控制字符/未配对代理项（`SKILL_IMPORT_NOT_TEXT`）。空文件/空 body、BOM、非 `---` 起始均给诊断。不做 YAML 通用解析、不 eval、不展开锚点/别名/外部 include、不跟随 Markdown 链接，防 YAML/模板注入只是严格字面量语法子集。
- **校验复用一套**：从 `external-skills.js` 提取纯的 Markdown frontmatter 解析/验证为 `skill-markdown.js`；`parseExternalSkill` 保留原导出与行为，导入调用同一规则（name、description、whenToUse、tags JSON 字符串数组、disable-model-invocation/user-invocable 布尔），避免两套定义漂移。导入只支持该严格子集：普通多行 YAML、注释/未知自由结构不做猜测；可把 frontmatter 解析诊断做成**收集所有可收集错误**，至少缺 frontmatter/缺 name 或 description/重复 key/非法行/非法值/超长/非法 tags/BOM 都要有 `code+message+line(可确定时)`。
- **metadata/未知键**：外部解析兼容的 `metadata` 不可被自管 `skill.entry@1` 保存，P0 返回 error `SKILL_IMPORT_UNSUPPORTED_FIELD`（field=metadata），不静默丢；其余未知 frontmatter 键给 warning `SKILL_IMPORT_IGNORED_FIELD`（字段名），导入可继续但 UI 成功态明确列出“已忽略”。这是诊断，不是假装支持 metadata。
- **规范落盘**：通过后把解析后的字段交给同一规范渲染（`renderSkillMarkdown`），revision 1，state draft，`actor='skill-import'`，`reason='import:sha256:<原始输入bytes的sha256>'`（可选后缀 `:filename=<安全basename>`；不要放绝对路径/正文）。只在全部通过后写；任何失败不可创建 node、修订、文件或 outbox。成功响应 `{ok:true,result:{node,warnings:[...]}}`，node 为现有 draft 节点形；UI 以 node.id 选中。
- **诊断/错误信封**：`SkillPackError` 新增 `SKILL_IMPORT_INVALID`（HTTP 422）与 `SKILL_IMPORT_DUPLICATE`（409）、`SKILL_IMPORT_TOO_LARGE`（413），错误 `details.diagnostics` 仅含服务端构造的 `{severity:'error'|'warning',code,field?,line?,message}`，不得回显整段正文/自由堆栈。host `createCommandHandler` 对白名单导入码返回 `{ok:false,error,details:{diagnostics, existing?}}`，不把任意异常 details 全量外泄；client 用专用 typed result/错误对象保留该信封，不能沿用现在只留 `error` 字符串的丢失式提示。
- **重名/重复**：节点身份是 UUID，name 不是唯一键。`draft` 算出的规范化 revHash 若与已有任意状态 skill（含草案/回收）相同，不新建、不覆盖：`SKILL_IMPORT_DUPLICATE` 返回 `existing:{id,name,state,revision}`，UI 给“打开已有技能”（按 state 切到对应分段并聚焦）。同名但内容/规范化 revHash 不同不阻断（允许不同版本并存），返回 warning `SKILL_IMPORT_NAME_CONFLICT` + 同名 id 列表，UI 明确显示“同名 N 项，未覆盖”，列表行可标同名；不自动改名/不隐式覆盖。重复判断在同步写前做，不新增数据库唯一约束。
- **恶意/边界**：JSON 类型/额外键/原型污染形状、异常 base64、非法 UTF-8、超限、嵌套对象一律拒绝；错误回显用 React 文本节点；不把文件名/错误信息拼 HTML。文件 dialog 只接受单文件；多文件/拖拽目录、二进制资源、zip/tar/整技能包、服务端本地路径读取/递归目录扫描、URL 自动抓取均不在 P0（明确提示仅导入单个 SKILL.md）。P1 若要把导入扩到 512KiB 必须升请求上限或另设计分块上传，单独立项批准。

### 2.3 脚本/参考文件：P0 只读、权威校验、无执行；P1 才允许有限文本编辑

现状：`SkillPack` 的 `read/listFiles/history` 存在；`data.files` 可含 SKILL.md 与 scripts；`#buildVersion` 只接受 `scripts/` 下的 `{path,content}`。`skill-content.readFile` 只对路径做 `validateSkillFile`，`read` 无大小/UTF-8 门限，host route 只读默认 SKILL.md，UI 仅把文件路径 join 成一行。没有 references 写入能力，第三方外部技能扫描也只索引单 SKILL.md；不能声称 reference 编辑已存在。

**P0 DTO / route / UI（不写）**

- View `skillManager(nodeId).detail.files[]` 保留 `path,sha256,size`，增 `role:'document'|'script'|'reference'|'other'`（由安全路径词法计算）；detail 的默认 SKILL.md 正文继续只按需返回。不要一次把全部文件塞进列表响应。
- 同页只读资源：`GET engram-api/view?name=skill-manager&nodeId=<id>&file=<manifest path>`。host 只允许 `skill-manager` 同时带合法 `nodeId` 与 `file`；查询串 URL 解码后只作为**精确 manifest 路径**交 `SkillPack.read` 一类的领域方法。新增公开只读方法（建议 `readText({nodeId,path,maxBytes})`，如落地则同步 `contracts/ports.js SKILL_PACK_METHODS`、README、边界测试）；返回 `{path,content,sha256,size,revHash,encoding:'utf-8',role}`，不在 `read` 默认路径偷加不同语义。
- 文件访问安全：先 `validateSkillFile`（拒绝反斜杠、NUL、绝对路径/盘符、空段、`.`/`..`、非法字符）再要求它是当前 revision manifest 的精确条目且字节 sha256/size 对得上；不按用户传入路径任意 fs 读取。领域层用有界读取（先 stat/限长，或打开后 fstat/最多读 limit+1 防 TOCTOU），对内容仓现有目录/文件拒绝符号链接或至少核对 realpath 在 content/skills 根内；损坏、缺失、越界全部给稳定错误，不返回半截/解码后乱码。
- 响应大小与类型：P0 文本查看上限建议 **256 KiB/文件**（与写入配额同源常量），超限只返回元数据+`SKILL_FILE_TOO_LARGE`，正文不返回；先按 UTF-8 fatal 解码，再检查 NUL/二进制可打印比例或已知文本后缀，二进制返回 `SKILL_FILE_NOT_TEXT`（只显示大小/hash，无乱码预览）。不能预览不妨碍查看别的文件和正文，除非违反技能完整性。
- host 不再把可恢复的读错误一律 500 `ENGRAM_VIEW_FAILED`：对白名单文件错误保留 `SKILL_FILE_NOT_FOUND/NOT_TEXT/TOO_LARGE/CONTENT_CORRUPT` 应答，其他仍笼统 500；错误信息不反射绝对存储路径。客户端把 code 转本地化说明+重试，未知码保留原码。
- UI：仅文本节点渲染，不用 `dangerouslySetInnerHTML`、不 eval/动态 import/执行、不提供“运行脚本”按钮；不对内容中的可执行链接自动导航。只读文件区域标“只读 · 不会执行”。可给复制/选择文本，无下载二进制需求。
- **参考文件边界**：P0 viewer 可显示 manifest 内任意合法文本资源；当前 writer 只能产 scripts，所以不提供“添加参考文件/编辑参考”。新增 `references/` 或二进制附件属于放开写模型（配额/类型/哈希/清理/披露资源列表都要同步），须另获批准，不在 P1 脚本编辑中顺手扩。

**P1 文本脚本编辑边界（在 P0 修复后）**

- 仅自管技能的 **`scripts/` 下 UTF-8 文本**可在编辑器 Files/脚本页添加、改写、移除；路径同 `validateSkillFile` 且必须以 `scripts/` 起；每文件 ≤64 KiB，整个提交完整 scripts 总量 ≤256 KiB（含 SKILL.md 的总字节/请求必须在现 64 KiB 路由内；装不下就禁用并解释，不截断不自动丢脚本）。文件数继续受 manifest max 64 约束。
- Files 页只展示计算文件集合（不含 SKILL.md 的正文重复编辑）；已有脚本按需 GET `file` 内容，全部成功才允许脚本编辑；失败（损坏/超限/二进制）时只允许提交 `scripts===undefined` 的正文/信息编辑。添加路径需新条目；移除需确认；未保存改动纳入现有 `editorDirty` guard。提交 `skill.revise` 完整 scripts 数组，成功回 draft、旧 revision 不改；不原地覆盖。改变路径等于删旧加新；脚本清空用明确 `[]`。
- 执行隔离：content store 写 0600 非可执行；无 chmod/execute API；服务端不因读取或激活进行语法执行、包安装、hooks、Shell 展开。扫描/渲染/披露只读字节；任何“脚本沙箱运行”是未批准的未来功能，不属本计划。
- P1 可保留 `references` 只读查看但不新增写入；若用户要求新增参考附件，另案定义纯文本 extension allowlist/limits 和 DTO，不在本计划范围承诺完成。

### 2.4 外部技能：把已有诊断讲清楚，并给动作真正的专属开关

**已有后端字段**（无需迁移）：classify 输出条目含 id,rootIndex,kind,sourcePath,displayPath,digest,name,description,whenToUse,tags,flags,alias,status,effective,shadowedBy,error 等；state 含 entries,diagnostics,missingIds 及各 count，actions 已列 7 个动作。当前 UI 只画 name/alias/status/displayPath + 按钮；missing 不在 entries，因此完全看不到；read 路径 `externalStateFor` 可能为初始化 digest baseline 写 stateFile（既有行为，见边界）。

**P0 只读 DTO 投影**（在 host view enrichment 增加纯函数，不把 UI 逻辑塞进 ViewApi；保持现有字段兼容）

```js
external: {
  // 保留现有 entries/diagnostics/missingIds/counts/actions 等
  roots: [{ index: 0, path: "<configured root>", priority: "highest" }], // 顺序即优先级，只读
  entries: [/* 原字段 + 可解析的展示信息 */],
  missing: [{ id, displayPath, status: "missing" }], // 由 missingIds 生成；无旧名称就只给 id，不伪造
  shadow: [{ id, shadowedBy, shadowedByName }], // shadowedBy 解析不到则只留 id/unknown
  /* entries[].disabledBy?: ['config'|'overlay'] */
}
```

- UI 外部段显示每个活动/被排除技能的：显示名/description/whenToUse/flags、alias、本地化 status、来源根编号+路径与“根序越前优先级越高”、kind/displayPath、短 digest（可展开完整）、`effective`、`shadowedBy → 同名 X`、changed 摘要、invalid 的 error code/message。只展示必要的来源路径，不额外泄露其它本机信息；路径属于本地用户自己的配置，可截断长路径并提供 title/展开。
- 外部页顶部“需要处理”区明确列三类，不用一张总卡骗过：① diagnostics（不可读根/非目录/符号链接跳过等，code+path/rootIndex）；② invalid entries（源文件错误 code/message）；③ missing（先前索引有、本次扫描没有；只基于 missingIds）。missing 是合成只读行，不可被选作可操作 entry；不要给它 ignore/fork 等无效按钮。空诊断不显示红色警报。
- 状态动作保持现有映射，但 disabled 不应看起来可执行：invalid/missing 无修复按钮；shadowed 只允许 prefer/ignore 等后端接受项；changed 只在 acceptChanges 后更新 baseline。所有状态文字不只靠颜色，中英文案齐。冲突含义是“同名、按 roots 顺序先者胜；被遮蔽者不可用”，不把它说成数据损毁。
- 只读不改 baseline 的边界：本节新增投影**不得再额外写 stateFile**。既有 `externalStateFor` 首次读初始化 digest 的行为 P0 保留（有测试依赖）；若要把 View 读取彻底无副作用，单独 P1 审批并改 provider/扫描初始化契约，不能夹带破坏 digest 测试。

**P0 专属 feature switches（`SKILL_SWITCHES` 登记、controls 通用页自动渲染）**

| id | 默认 | dependsOn | 生效点/后端强制 |
|---|---|---|---|
| `skill.external` | true | `skill.pack` | 外部总开关：off 时 `skill-manager` 外部列表不返回可操作项/显停用、host provider 不列外部技能、disclosure external port 不认任何外部技能（新 T1 无外部、旧 ref 拒）；`external.*` 全部拒绝。自管技能/Draft 等不受影响。 |
| `skill.external.overlay` | true | `skill.external` | ignore/restore/disable/enable/prefer/acceptChanges 六动作；off 时视图仍可只读看诊断/技能，但按钮不渲染且直接 POST 回 `COMMAND_FEATURE_DISABLED`，无 stateFile 变化。 |
| `skill.external.fork` | true | `skill.external`、`skill.draft` | 只控制 external.fork；off 时无“复制为草稿”按钮/直接命令拒且不创建 draft。 |
| `skill.import` | true | `skill.draft` | 只控制导入到草案；`SkillPack.importDraft` 首行要求开关，关闭时即使伪造 POST 也不能解析写库；UI 导入按钮禁用/隐藏并说明。普通空白新建/模板仍由 skill.draft 管。 |

- 后端错误统一已有 `COMMAND_FEATURE_DISABLED`（409）由 host external 分支和 CommandApi 共同给；依赖由 feature hub `isEnabled` 级联，不自己发明规则。manifests 的 `effect:{frontend,backend}` 名称用既有 controls 约定。controls 页面（other-ui k8c16）读 snapshot 自动显示这四行，本计划不另造按钮。
- 技能 View data 增 `capabilities:{import,external,externalOverlay,externalFork}`（host 从 featureSwitches 计算），外部 DTO 可沿用同值；UI 仅用于禁用/隐藏外观。后端永远独立强制，不能信客户端。总开关 off 时 actions 为空、missing/diagnostics 不作为可操作列表；controls 页仍能重新打开。
- 仍不做：roots 配置写入/根级启用开关（config 只读展示）；autoSleep 专属开关（host/sleep owner 范围，留给原审计清单）；外部审计见 P1。不得说 external.* 全功能开关已在无这些范围下完美完成。

### 2.5 显式回收区、弃用分列、模板不再冒充导入

- 分段从 `drafts/active/inactive/external` 改为 `drafts/active/deprecated/retired/external`，局部化名称：草案 / 生效中 / 已弃用 / 回收站 / 外部技能。计数分别 draft、active、deprecated、retired、extEntries.length；搜索仅作用当前段。外部 segment 数量可附“需处理 N”，但不要把 external invalid/missing 混进回收站。
- 回收站只显示 state=retired 的自管技能；deprecated 只进已弃用。说明条：已弃用不参与检索/注入，可修订重审或移入回收站；回收站不删除内容/历史，不参与检索/注入；恢复回到待审草案，需重新 activate 且要复核人，不自动回到 active。后端无硬删除 API，也不新增；`skill.restore` 是唯一主操作（仍要 expectedRevision，后端 retired→draft 校验），不在 retired 行提供 revise/activate 按钮。恢复后跟随后端实际 state 切到草案并选中，之后仍需复核人激活。
- 已弃用行：revise、retire。active：revise、deprecate、retire。draft：activate、revise、retire。确认框/guard仍用于 retire/deprecate；确认后发最新 revision，不从旧本地克隆。回收区空态给解释，不留空白。
- 模板保留在前端新建编辑器，明确小字“填入本地示例模板（只在当前编辑器，不是导入、不访问网络）”；按钮不再叫或排成导入。模板仍只填 name/description/whenToUse/tags/body 文本，只有用户提交 `skill.draft` 才创建草案。导入只走 §2.2 对话框与 `skill.import`，两者入口/标识/文案/网络行为分离，不能用一个示例预填冒充文件导入。

### 2.6 复核人、actor/reason 与来源措辞

**现状事实**：`reviewer` 是用户在输入框写的字符串，`SkillPack.activate` 记录 governance review（decision approve、reviewer/note），但没有已验证登录身份；所有 UI skill.* 命令默认落在领域 actor `skill-pack`/reason null，history 只记录这些默认值；外部 fork 已有真实 actor `external-fork`、reason `fork:<externalId>`；睡眠 provenance 可告诉首次来源，但列表仅 sleep/local/unknown，first batch UI 的“本地/手工”措辞会覆盖 import/fork 的实际来源。不能把 typed reviewer 或频道名字包装成“已验证用户”。

**P0 归属/文案（不改 schema）**

1. 给 `CommandApi.execute(action,input,context?)` 增**仅可信 adapter 可传**的可选上下文；HTTP host 从服务端调用点传入，不读取 body 的 actor/reason，且对 skill.* 写命令剥除客户端 actor/reason（未知字段校验仍严；其它领域保持原契约）。context 不来自浏览器即可证明的是频道来源：自管 UI 写使用 `actor='ui:skill-manager'`，每次领域调用生成稳定 reason 码（如 `ui:skill.draft`/`ui:skill.revise`/`ui:skill.activate`/`ui:skill.deprecate`/`ui:skill.retire`/`ui:skill.restore`），不再让 UI 自报“alice 的 actor”。直接 domain/CLI 调用保留原可选 actor/reason 兼容，但文档明确它们由调用域负责，不表示认证。
2. `skill.import`: 服务端固定 `actor='skill-import'`、reason `import:sha256:<sourceHash>`（源码由 domain 生成）；import context 只影响频道可以不覆盖真实创建 actor。`sleepRuntime.#storeItem` 调用 `skill.draft` 时显式 `actor='sleep-runtime'`、`reason='sleep:'+sourceId+'/'+batchId+'#'+itemIndex`（不信任提取器填 actor）；外部 fork 维持 `external-fork`/`fork:<id>`。这样创建类 history 可直接看出是 UI/导入/外部复制/睡眠，而非一律 skill-pack。
3. `reviewer` 保持必填并真正写入 governance_reviews 供显示；在激活表单和评审时间线标“复核人（署名，非登录身份验证）”。P0 仅说来源是用户署名；若未来 DSH 宿主 adapter 能提供认证 principal，应另案映射为 `verifiedActor`，不能从用户输入冒充。可选 note 可加但只能作复核备注，不当作认证。
4. DTO/来源措辞：host 的 skill 列表 origin 从“sleep else local”改为优先 service provenance，其次首 revision 的真实 actor/reason 派生 `sleep|fork|import|local|unknown`；旧 manual actor=skill-pack/reason null 仍 local（历史迁移无法知道是谁）；detail.provenance 原字段保真并增派生 `origin` 和有限 refs（sleep source/batch/item/status/time；fork reason 的 externalId；import reason sourceHash/安全 filename）。保留 unknown 不伪装本地/手工；详情首来源显示“睡后整理/从外部技能复制/从文件导入/手工新建或历史本地草案/未知”，后续编辑只显示“后续修订 #n · 时间 · actor/reason”，不把首次来源改写成后来操作。最新修订以 revision>首版 的实际后续条目为准，不单以 revHash 不同推断（同内容再保存也有新 revision）。禁止把自动 sleep/import 说成“手工新建”。
5. 自由 reason 里的不可信文件名只作为文本安全显示，不当作链接；错误或未知 actor 显示原码，不猜身份。

### 2.7 P0 睡眠字段呈现（不建 schema）

当前 `sleepRuntime.skillProvenance(nodeId)` 返回 origin,nodeId,sourceId,batchId,itemIndex,kind,status,dedupeKey,createdAt；host 只透传，但 UI 摘要尚未把 itemIndex/status/dedupe 说明清楚。P0 详情“来源”显示 `sourceId · batchId · item #itemIndex · 时间`，status=created 可称“本条创建”，duplicate 必须称“重复命中指向已有草案”，不都说“创建”。字段缺失显示未知；不显示 dedupeKey 的原始长哈希（可作技术折叠），不把它当证据。按 §2.6 的 origin 派生同时修 fork/import 的“首次来源”。无原文引用时只说“未记录原文引用”，不造引文、不把 assistant 自述当证据。证据级见 §3.2。

## 3. P1：编辑与证据级，先批准后做

### 3.1 有限脚本编辑（无 schema，additive contract）

见 §2.3 的编辑边界。实现增：技能编辑器在现有表单内添加“脚本（N）”可折叠/子页；进入时按需读取所有脚本全文（每个≤64KiB、总计≤256KiB且完整请求≤现有64KiB），只有全部可读才允许改；修改集合有 dirty，取消/切条/关编辑器走现有 guard，成功用一个新 revision 写完整集合，旧 revision 不改。新增/删除/改名 scripts 均是这个集合的差，不单独发模糊补丁。后端仍用 `#buildVersion` + writeGate；仅在 P0 omission-preserves 保护存在后开放。未达配额则只读/只改正文，不做“自动删掉放不下的脚本”。references 写入不在此切片。

### 3.2 睡眠证据级引用：最小可落地范围、schema 与不做项

**先划清语义**：“模型提取到了什么”和“它有没有真实原文依据”不是同一回事。当前 extractor 输入是 turn/end 后最多24条 user/assistant 的文本拼接，最后12000字符，只要求输出 kind/data；不保存原始提取项、引用 seq/quote 或理由。`engram_sleep_items` 是来源/状态账本，不能从它恢复原文证据。仅加 UI 动画或把 node 自身正文再显示一遍不叫证据级引用。

**P1 建议（必须新批准，不属 P0 完工）——最小可信“原文摘录”，不是因果证明**

- 新表 `engram_sleep_citations(source_id,batch_id,item_index,citation_index,message_seq,role,quote,quote_sha256,created_at,PRIMARY KEY(...))`；只存**已验证**的短引用，外键逻辑对应 `engram_sleep_items` 的复合主键（沿用该项目实际外键/约束风格）。不存整段 transcript、不存隐藏推理、不存原始 system/developer/注入 reference。旧行无引用→空，绝不回填猜测。P1 仅接 skill kind 的引用与 UI；memory/experience 表可留通用键但不宣称支持。
- 迁移：当前 sqlite migrations 实际为全局 version 1..4；新增 `version:5`（实施前重查最新并取下一个空号）、`name:'sleep-citations-v1'`，SQL 只 `CREATE TABLE IF NOT EXISTS engram_sleep_citations(...)`。由 sleep-runtime plugin 在构造前 `store.migrate([...])` 一次；旧库新增空表不改/不重写 engram_sleep_items；新库同样通过迁移建表，不在 ensureTables 重复无条件建。测试旧库打开→表在/原行字节不变/重复启动幂等；失败事务不半迁；新代码关闭开关不写引用。备份仍按现有 sqlite backup。回滚旧代码忽略新表，不 DROP；不删旧数据。
- 提取契约 P1：`buildSleepExtractionPrompt` 给可用消息稳定 `seq`（从 turn/end batch events 过滤后的 user/assistant 消息，不把被排除的注入/reference纳入），每项可带 `evidence:[{seq,quote}]`，至多3条、每条 quote 约8..300字符（具体常量评审冻结）。`parseSleepExtractionResponse` 不信任 raw：只保留结构正确候选；`createDshLlmSleepExtractor`（或同层验证纯函数）按 batch 实际文本做空白归一后的子串核对 seq/role，仅验证通过的引用随 item 返回；自定义 extractor 必须遵守同 contract，否则按“无已验证引用”处理，不把它标 verified。伪造 seq、越界、找不到子串、超长、重复引用丢弃并可从 usage/诊断计数（不存伪造文本）。一条坏引用不自动丢合格候选，但该项无 verified quote 就不展示引文。
- SleepRuntime 存节点成功同事务写已验证 citations（与 items/dedupe 原子；失败回滚无孤儿）。`skillProvenance` 增只读 citations[{messageSeq,role,quote,createdAt}]；不暴露完整事件或系统提示。UI 详情来源区仅列有引用的短 blockquote + “消息 #seq · 用户/助手”，文案“由睡眠提取器选出，已校验为对应消息中的原文子串”，不写“已证实此技能正确/因果”。无引用明确不提供依据。现 transcript 只保留内存最后批次：引用只保证本次提取时对切片文本通过，不提供跨重启回放全文，不把引用当原始会话归档。
- 开关：新增 `sleep.citations`（建议 default=false 实验，dependsOn ['sleep.runtime','skill.pack']）经 manifest/controls 渲染；off 时提示不索要 citations、跳过写入/验证路径整段不执行，现有提取照常。是否转默认 on 等有独立 eval 和批准。模型提示/输出变化与 usage 成本风险须记录。
- 明确不做：原文全文归档（属 §4 raw 存储另案）、经验/记忆引用 UI、跨会话回放、模型自评置信度/事实正确性认证、因果证明、旧 skills 回填、自动依据引用改写正文。

### 3.3 其他 P1（可拆，不与 P0 捆绑）

- 导入上限从40KiB提升到接近外部512KiB或大脚本完整编辑：需 host JSON 请求上限提升/流式分块上传/独立授权，当前64KiB不满足；未批准前保持明确拒绝。不得先暗中抬升全局无界。
- 外部动作审计：现 stateFile 只存 digests/ignored/disabled/preferred，无“谁何时忽略/禁用”。若要操作归属完整，需批准 additive stateFile 字段（如 audit 最近200条 {action,id,actor:'ui:skill-manager',reason,at}，从可信 context 写，不接 body actor），read/写保留旧状态并显示在外部详情；不改外部源文件。P0 仅对自管 history/governance review 负责，不谎称外部操作已有审计。
- roots 写入/源级启停：涉及配置/安全边界，另立批准与设计；本计划只读展示 rootIndex 优先级与全局开关。

## 4. 前端设计标准（简约不简单）与界面结构

沿用 K8c-16 第一批 `ew-*` 视觉语法（DSW alias tokens、24–25px 页题、低噪声卡片、明确状态文字、aria）。不把更多按钮堆进现有头部；不重做四页或其他导航。信息层次：**对象是谁 → 目前是什么状态 → 能看什么 → 下一步做什么**。

1. **页头**：左 eyebrow `Skill studio`/“技能工作室”、h2“技能管理”、一句 lead“草案经人工复核才生效；外部技能只读，来源与诊断可查。”右侧仅两个动作：primary“＋ 新建草案”和 secondary“导入 SKILL.md”。导入不是模板：打开独立模态/抽屉，模板仍只在新建编辑器里“填入本地示例模板”。
2. **导入对话框（`ImportSkillDialog`）**：标题“导入 SKILL.md 为草案”。分段“选择文件 / 粘贴内容”；文件区单文件 drop/选择，显示仅文件名+字节数，说明只读取所选文件的字节、本机路径不发送、不执行其中命令；粘贴区 monospace textarea，不自动格式化。底部常驻边界说明：只导这一个 Markdown，不抓正文链接/目录/脚本，服务端严格校验并规范化 frontmatter；导入后是 draft。主按钮“导入为草案”，busy 禁提交/禁改来源。错误在对话框顶部用 `role=alert` 诊断列表（severity/code/field 或 line/message），保留输入可改；重复卡只给“打开已有技能”；成功后关闭、切 drafts、选 node、aria-live 提示；有 ignored warnings 时在详情顶部持久可关提示，不能只 toast 一闪。
3. **主分段/左列表**：五段（草案/生效中/已弃用/回收站/外部技能）各自数量，搜索只筛当前段；左列表行统一三行以内：标题 + 1–2 行描述、meta（本地化 state、来源 chip、文件数或同名冲突、updatedAt）。回收行视觉降级但文字“回收站”而非仅灰色。外部段行显示显示名、本地化状态、alias、来源根优先级 chip；需处理项统一在顶部诊断区与 missing/invalid 行，不用可怕颜色堆叠，状态都有文字/图标。
4. **自管详情右栏**：头部 title/status/revision/origin 一行摘要（“首次来源：…”与“最近修订 #n · 时间”分开）。正文下将元数据压成 compact facts（两个 flags、文件数、更新时间），历史/评审不整页永久铺开，改为右栏子页 **正文 / 文件（N）/ 记录**；默认正文。文件子页左列文件树（SKILL.md、scripts/…、只读 references/…）+ 右列 monospace 等宽只读预览，顶部 path · size · 短sha256 · “只读·不会执行”，错误有原码+重试，长行只在 pre 内横滚不撑页。记录子页分“版本与来源”“评审”两个小节，origin 不混入 actor；折叠长 reason/dedupe。P1 编辑器在 Files 页才提供添加脚本/文本编辑/移除，有 dirty guard；非编辑态不显示输入框。
5. **操作条（右栏底部/窄屏跟随全文）**：按服务端 actions 和状态只放必要动作；一个视觉 primary（draft→activate；retired→restore；active→revise或deprecate以实际为准），危险 deprecate/retire 用确认行，不弹浏览器 alert。activate 旁仅显示 reviewer 署名输入（标签写“复核人署名（未验证登录身份）”，不预填假名）和可选备注；按 K8c16 已定口径，复核人为明示的会话级状态：Inbox 与 SkillStudio 共用同一值，手动切行、切换对象、筛选与自动推进均不清空，busy 全禁。正文不可用/空沿用已有门禁禁写（后端仍强制）。命令失败就地保留确认状态/原字段，失败不清编辑；成功后重读 View 跟随真实 state/rev，不乐观猜。
6. **外部详情右栏**：显示名 + status pill + alias mono；description/whenToUse；Facts 网格：来源根（#0 · 优先）与 displayPath、kind、短digest/可展开、effective、flags；遮蔽冲突 callout“同名 X 优先，被遮蔽 → 打开 X”可选中竞争项；changed 说明“内容较上次索引已变，当前不可生效”，accept 为需确认动作。invalid/missing 只显示错误/缺失原因，不给无效动作；诊断区可按根展开 code/path。按钮仍由后端 actions 驱动；被开关关时隐藏/禁用并说明“由 controls 中 skill.external.* 停用”。
7. **状态/响应式/可访问**：载入 skeleton 保留页头；无数据、搜索无结果、禁用/缺权限、错误、刷新失败保留旧值+错误条各自文案。对话框 role=dialog aria-modal、焦点进入并在关闭还原、Esc 不丢未提交内容（脏导入询问）。文件内容可选中/复制；不使用 unsanitized HTML。≤980px 右详情到列表下；≤640px 表单单列、导入框全宽、facts wrap、dialog 满宽内滚，页面不横向溢出；长路径/哈希/引用 `overflow-wrap:anywhere`，pre 自身滚动。中英文案同步；焦点可见；busy 时禁选禁提交；不使用颜色单独编码状态。正式实施视觉验收仍要亮/暗1440与390截图目检，不得以 DOM 测试代替。

## 5. 分步实施、预计改动文件与每步提交边界

每步先补会失败的聚焦测试→最小实现→相配测试→全量回归/响应式；不把 P0 与 P1 schema 混在同一提交。源码同一时间只给一个 owner；other-ui 仍改 client 时不得动 client。预计 git 提交仅由 lead 授权后做，本文不提交。

| 步骤 | 内容 | 预计改动（实现时；新增文件名为建议） | 交付门 |
|---|---|---|---|
| S0 | 冻结基线、批准契约；重读最新 files | 无源码；lead 记录批准范围 | other-ui 收口/合并或分派串行；P1 未批不做 |
| S1 P0 止血/归属 | omission-preserves scripts；Command context actor/reason；import/fork/sleep 真 actor；origin 派生、复核人措辞 | `packages/packs/skill/src/skill-pack.js`、README、测试；`command-api.js` + tests；`host-plugin-core.js`、client来源/SkillStudio文案；`sleep-runtime.js` 存 draft actor/reason、`host-hooks.js`/sleep 测试；`contracts/ports.js` 若公开方法变更 | 有带 scripts 的技能 UI 只改正文后 scripts 原字节仍在；客户端无法伪造 history actor；旧 domain 直接调用测试更新说明 |
| S2 P0 导入 | shared parser + SkillPack.importDraft + Command action + host 错误 details + Import dialog | 新增 `packages/packs/skill/src/skill-markdown.js`、`test/skill-import.test.js`；`external-skills.js` 抽取保持行为、skill-pack.js/src/index.js/plugin.js；`command-api.js`+tests；`contracts/ports.js`+test；`host-plugin-core.js`；`client.js` locale/Import dialog/runCommand typed error；`client-shell.test.js`、`host-wiring.test.js` | 有效粘贴/文件都只创建 draft；非法/过大/重复无副作用且诊断可见；模板不会 POST skill.import |
| S3 P0 只读文件 | detail.files role；readText有界/UTF8；file query route；详情 Files viewer | `skill-content.js`、`skill-pack.js`、`src/index.js`、`contracts/ports.js`+tests、`host-plugin-core.js`、`client.js`（Files 子页/locale/CSS）、`client-shell.test.js`、`host-wiring.test.js`、新增 `packages/packs/skill/test/skill-files.test.js`；可能 view-api detail role/测试（纯投影） | manifest-only；无穿越/半截/未授权读；只渲染文本无执行；P0 编辑 UI 不出现 |
| S4 P0 外部体验 | additive DTO roots/shadow/missing；localized UI；四项 switches 注册与 enforcement | `external-skill-manager.js`（只读 projection helper/若新增读辅助）、`host-plugin-core.js`、`host-skill-provider.js`、`skill-pack.js SKILL_SWITCHES`/`plugin.js`、`client.js` SkillStudio external、locale/CSS；`external-skill-manager.test.js`、`host-skill-provider.test.js`、`host-wiring.test.js`、`client-shell.test.js`、可能 `dsh-engram-adversarial.test.js` | 每个外部状态/诊断/missing 可见且无无效按钮；关总/子开关无执行副作用；controls 自动出四行 |
| S5 P0 回收/模板/来源显示收尾 | 五分段、措辞/空态、模板与导入分离；详情 provenance itemIndex/status | `client.js` SkillStudio/locale/CSS；`client-shell.test.js`；必要时 host/ sleep tests | 弃用与回收互斥；retire→restore draft需重新复核；导入/模板不混 |
| S6 P1 脚本编辑（另批） | 编辑器 Files 动态读取/添加/移除 scripts/new revision | `client.js`、`skill-pack.js` 若边界微调、`skill-content.js`、测试 | 完整集合原子新 revision；不可读则禁改；删除/取消 guard；不越 scripts/UTF8/配额 |
| S7 P1 睡眠引用（强审批） | migration5、citations 表、prompt/parse/extract 验证、DTO/UI、switch | `sleep-runtime.js`/`plugin.js`、新 `sleep-citations.js` 若拆、`host-hooks.js`、`host-plugin-core.js`、`client.js` 详情来源、`contracts/ports.js` 若新增方法、相应新 `sleep-citations.test.js`/host-hooks/client/host-wiring 测试 | 旧库无损；伪造引用不入库；off整段不执行；无回填无全文无因果宣称 |

`SKILL_PACK_METHODS` 或 Sleep DTO 的 additive 方法要同步 contracts 测试/包 README；若 ViewApi 增加纯字段更新 `view-api.test.js` 与 adversarial，host route 新增 query 测试 `host-wiring.test.js`。不新增独立 UI 状态库/第三方依赖；不编辑旧 v0.61.1。实施完成后才写 operations 验收记录，不能拿本计划当验收。

## 6. 分步骤验收用例（先红后绿；DOM 合同与隔离真实 Web 分开）

**通用**：测试用临时 dataRoot、临时 stateFile，不碰用户真实 Engram/配置；每个成功用例同时断言副作用账本（nodes/revisions/files/switch/stateFile/runs 的变化与预期相符），每个拒绝用例断言节点/修订/文件/digest/audit 均未变。HTTP 用例走真实 route（mock getRuntime 仅替换环境注入，不跳过认证边界）；live Web 用隔离 DSH_HOME/随机端口，真刷新捕获请求/响应和目视截图。隐藏测试细节不是验收。

| ID | 场景与操作 | 必过断言 / 负控 |
|---|---|---|
| A1 导入成功（粘贴+文件） | 临时 runtime 新 draft 前：POST `skill.import` 有效 name/description/body/tags/flags；另用 File 走 ui 合同 | 200 `node.state='draft'`；GET list/detail 可见规范化正文与 tags/flags；origin=import；首 revision actor=skill-import，reason 有原始源 sha256；无 active/无 provider 命中；文件流 POST 的 JSON 无本地绝对路径且使用解码后的完全相同字节。 |
| A2 诊断/防守 | 依次 miss frontmatter、坏行、缺 description、重复 key、BOM、非 UTF8、非法 base64、NUL、40KiB+1、未知键、metadata；恶意额外字段/path/proto | 各返回对应稳定 code/诊断 line/field；UI 保存在对话框内输入并 `role=alert`；无 node/revision/file/outbox 变化；未知键成功时 warning 可见；metadata 不被静默丢；40KiB内成功、超限不截断。 |
| A3 重复/同名 | 同规范化内容二次导入（跨 draft/retired）；另同名不同正文 | 二次 409 DUPLICATE+existing id/state，无新节点/文件/revision；UI 打开已有并选对分段。同名不同内容创建成功且 warning 列同名，不覆盖任何已有节点。 |
| A4 文件只读 | 造含 SKILL.md+scripts/a.js（marker、hash）技能；Browser/view 点文件；测试不存在/损坏/非manifest/穿越`..`/`%2e%2e`/反斜杠/盘符/NUL/超256KiB/无效UTF8/二进制；脚本 marker 含 `<script>`/可疑命令 | 正确文件返回原文、size、同 sha256、role script；所有恶意路径 4xx code 且不泄露 root 绝对路径/内容；超限/二进制只元数据不返回截断文本；DOM 把 `<script>` 当字面文本、无执行痕迹、无运行按钮；读取前后 graph/files/state 不变。 |
| A5 修订保值 | 带脚本 draft/active/deprecated 先 UI 只改 body 提交，再 domain `scripts:[]`；再 P1 编辑一脚本/新增/删除 | P0：不传 scripts 新 rev 的脚本 sha/size 原样，旧 rev 仍可读；空数组才清除。P1：完整数组新 rev 原子成功，旧内容未改，失败无孤儿目录，重名/非法路径/超配额/不可读脚本被拒；正文编辑不自动执行任何内容。 |
| A6 外部全状态 | 临时 roots：正常、同名后者被遮蔽、disabled config、malformed、指向不存在/删除 prior baseline、changed；GET skill-manager | DTO 有 roots priority/shadow shadower name/error diagnostics/missing；UI 显示中文状态、描述、flags、短digest、来源根/路径、`被 X 遮蔽`可点；invalid/missing 无操作按钮；missing 仅为合成行不伪装 active；invalid error 可见；无诊断时不造警报。 |
| A7 外部动作开关 | 分别置 `skill.external`、`.overlay`、`.fork` false；通过 UI 点与直接 POST 调对应动作；再查 provider/find/open旧ref；控制台快照 | 总关：外部条目不生效、不列 provider、旧 external ref 拒、external.*拒；子关：UI无对应按钮且直接 POST 409 COMMAND_FEATURE_DISABLED，stateFile/digest/节点无变化；skill.import off 同样无 draft。controls 快照包含四项 manifest/default/dependsOn/effect；重新打开恢复（不把开关关闭当删除数据）。 |
| A8 回收/弃用/模板 | 造 draft/active/deprecated/retired；点 deprecate 确认再查看；retire 确认→回收→restore | deprecated 只出现在已弃用，retired 只回收站；retired 不在检索/注入，内容/历史仍在；回收无修订/激活按钮，只有 restore；restore→draft 被选中，仍需 reviewer 激活且 reviewer 进入治理评审；模板点击只填前端字段不发请求、不调 skill.import；文案无“导入模板”。 |
| A9 归属与来源 | 分别 UI 新建/修订/激活、import、external.fork、sleep draft；尝试在 HTTP body 自填 actor/reason；打开详情来源/记录 | history actor 分别来自可信 ui:skill-manager/skill-import/external-fork/sleep-runtime，reason 为相应真实码；body 伪造被拒/被忽略不能改 history；governance reviewer 是用户署名且 UI 明示未验证身份；来源首条显示 sleep（含 itemIndex/status）或 fork/import 真称谓，后续修订只显 latest，不误称手工新建/不把 unknown 当 local。 |
| A10 状态/可访问/窄屏 | 模拟导入/文件/详情加载失败、busy、无权限、长中英文、无匹配、390/1020px；键盘走对话框 | loading skeleton、错误可重试且不丢输入、busy 禁写、aria-live 通知；dialog 焦点圈定/Esc脏确认/恢复焦点；键盘可完成导入；无横向页面滚动，pre 内滚，亮/暗颜色变量通过；中英文键同全。真实浏览器截图目检才称视觉验收。 |
| B1 P1 睡眠引用 | mock extractor返回一条正确 seq+原文相邻子串、一条伪造/越界 quote、一条无引用；存 draft 后读 provenance；开关 off；重建旧库再开 | 仅真实子串引用入库并在详情以带标注引文显示；伪造/无效不入库不展示为已验证；off 不提示/不写 citations且普通 draft仍成；旧库迁移空表、原行不变、重复迁移幂等；无全文/隐藏思考落盘、无回填；不宣称因果。 |

## 7. 审批门、回滚与明确不做

**只有本文件获授权写入。** 以下每一项另需明确批准，不由本计划或口头上“继续”推定：

1. **任何实施写码/测试/提交**：需 lead 分派 owner 与时机；先等其他 owner 释放 `client.js`/`host-plugin-core.js` 等共享文件。P0 的实施也要批准，不是已授权。
2. **契约/语义变更（P0 必须点名批准）**：`skill.import` 新 Command/Pack 方法及 ports/README；`skill.revise` 省略 scripts=保留（旧省略=清空行为被替换）；`CommandApi.execute` 可信 context 与 host 剥离客户端 actor/reason（影响现有 HTTP 调用归属）；host error `details` 白名单；外部 DTO additive 字段；本计划建议的四个 switch ID/default/dependsOn/effect。若批准时倾向“新增显式 preserveScripts 标志而非改 omission”，需重写对应验收；默认建议 omission-preserve，避免旧客户端风险。
3. **安全边界审批**：新只读脚本 HTTP 能力（文件内容进出 host route、大小/类型/错误白名单）、是否接受扩大请求上限（P1）、任何 roots 写入/本地路径导入/沙箱执行。未批准则不做；禁止以读取脚本为借口开放任意路径访问。
4. **schema/迁移/模型合约 P1**：`engram_sleep_citations` 新表、migration version 5、SQLite 备份/升级验证、提取 prompt/output 新 evidence 协议、`sleep.citations` 开关/默认 false、成本/模型行为评估。未单独批准：P0/P1 脚本编辑等不创建该表、不改 prompt、不写引用。
5. **外部审计/可写 roots/引用附件**：stateFile additive audit、roots 写接口/源级开关、references 或二进制写入、512KiB大文件上传，均另案；P0 只读展示不等于这些完成。
6. **真正认证身份**：若需把“署名”升级为已验证用户，要查/改 DSH 宿主身份/授权接口，不能在后端从自由文本 reviewer/actor 猜；本计划不声称提供认证。
7. **发布动作**：装包/改 profile/重启宿主/push/改凭据等按工作准则另批；本计划不会执行。

**回滚与不破坏**：P0 全为代码/可逆开关/常规追加写，无 schema 改动；可按切片 revert 或先置新开关 false（默认 true 的原功能保持）；已导入的 drafts 是正常节点，回滚代码不删数据；状态文件没有 P0 schema。P1 migration 只加表，旧代码忽略，未经明确批准不 DROP；`sleep.citations` off 停写但仍可读已录引用（或按批准策略显示历史）。不在回滚中删外部源文件、技能历史、回收区或审计。

**明确非目标/不能冒充完成**：不硬删除、不自动审批/激活、不自动执行脚本、不把模板当导入、不把外部 invalid/missing 变可操作、不把署名当认证、不把模型引用当因果证明、不存全文、不回填旧睡眠证据、不扩四页面/经验生命周期/自动睡眠开关。交付时每项按 P0/P1 分别报“已实现并验到哪层 / 未获批准未做 / 未验证”，不把本计划存在或 843/843 当功能完成。