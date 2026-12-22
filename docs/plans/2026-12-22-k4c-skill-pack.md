# K4c 实施计划：Skill Pack（默认领域包之三，自管技能核心）

- 日期：2026-12-22；状态：已执行（K4c Skill Pack 自管技能核心完成；验收见 `docs/operations/k4c-skill-acceptance.md`）。起点 v5/main `ab00c1e`，404/404。
- 本步骤：自管技能 draft→active→deprecated→retired，不可变 revision 与内容文件、回收/恢复、激活 review 门；外部技能扫描、T2/T3披露留给后续（K5/K8）。

## 1. 内容与类型

- 新包 `packages/packs/skill`（engram-skill-pack 0.1.0-k4.0），提供 `skillPack` 服务与 `engram.skill` 契约。inject writeGate,schemaRegistry,featureSwitches,gamGraph,governance,sqliteStore,contentFs。
- 内容路径：`<dataRoot>/content/skills/<skillId>/<revHash>/SKILL.md` + `scripts/...`。skillId=节点 UUID，revHash=文件清单 sha256（路径+sha256+size 排序后 hash）。正文不进 GAM data；data 只存 name/description/whenToUse/tags/disableModelInvocation/userInvocable/revHash/files[]{path,sha256,size}。
- `skill.entry@1`：name 1..80、description 1..500 必填；whenToUse? 1..1000；tags? ≤16×1..40；布尔标志；revHash 64hex；files 1..64 项 {path,sha256,size}。initialState=draft。
- 生命周期 draft→active→deprecated→retired；所有非 retired 可 retire；retired→draft 为恢复（回收区）；编辑任何非 retired 节点写新 revision 并回到 draft（需 active/deprecated→draft 的编辑迁移）；draft 永不自动 active。
- SKILL.md 由包生成：frontmatter name/description/whenToUse/disable-model-invocation/user-invocable/tags + body。scripts 为 [{path:'scripts/...', content:string}]，只允许安全相对路径/无 .. /无重复。

## 2. API 与开关

- `draft({name,description,whenToUse?,tags?,disableModelInvocation?,userInvocable?,body,scripts?,actor?,reason?})` → 产生 skillId、写内容文件、node.create（需 writeGate 支持可选 id）。回滚：新建内容目录在 gate 失败时清理。
- `revise({nodeId,expectedRevision, ...content...})`：同 skillId、新 revHash 目录；节点 data 更新为同结构；新 revision state=draft（若原 active/deprecated 再同事务 transition 到 draft）；retired 不可编辑。文件失败/gate 失败要清理新目录。
- `activate({nodeId,expectedRevision,reviewer,note?})`：仅 draft→active；reviewer 必填，governance.recordReview approve + transition 同事务。
- `deprecate` active→deprecated；`retire` 非 retired→retired；`restore` retired→draft。
- `read({nodeId,path?='SKILL.md'})` → {path,content,sha256,size,revHash}，只读 manifest 内文件并重算校验；`listFiles(nodeId)` → manifest 副本；`history(nodeId)` → revision 摘要（rev,state,revHash）。`get(nodeId)`；`list({state?,tag?,limit?})` 只返回 skill.entry@1。
- 开关 6 个：`skill.pack` 主；`skill.draft`（draft/revise）、`skill.activate`（activate）、`skill.lifecycle`（deprecate/retire/restore）、`skill.read`（read/listFiles/history 可选）、`skill.list`? 为减少，读不拦。用 4 子：draft,activate,lifecycle + maybe `skill.content`? 需要自管内容读取随时可用。拟定 5 个：pack, draft, activate, lifecycle；另 `skill.recovery` 合并到 lifecycle。先写 4 个开关：pack + draft + activate + lifecycle（覆盖 restore/retire/deprecate）。
- 所有写入口一次 `{...input}` 快照；errors：`SKILL_FEATURE_DISABLED`, `SKILL_INVALID`, `SKILL_NODE_NOT_FOUND`, `SKILL_WRONG_TYPE`, `SKILL_STATE_INVALID`, `SKILL_REVIEW_REQUIRED`, `SKILL_CONTENT_CORRUPT`, `SKILL_FILE_NOT_FOUND`, `SKILL_SCHEMA_CONFLICT`。
- writeGate additive: `node.create` 支持可选 `id`（skill 需要预知 skillId 先写内容再建节点）；保留旧字段/行为与随机 UUID 默认；补测试/README。

## 3. 验收

- 类型/内容生成：SKILL.md frontmatter+body 文本准确，frontmatter 转义；script 路径安全、重复拒绝、内容正确落盘。
- 生命周期/编辑：draft、revise(draft→draft)、activate(需 reviewer)、deprecate、retire、restore、revise(active→draft)、revise(deprecated→draft)；所有非法 source 拒绝。
- 不可变 revision：旧 revHash 文件、旧 node revision 的 data 均保留；同一 skillId 多次 revise 有新目录。
- 文件校验：改坏 SKILL.md → SKILL_CONTENT_CORRUPT；读 manifest 外路径 → SKILL_FILE_NOT_FOUND/INVALID；read 不越路径；gate 失败清理新建 rev 目录；源文件/历史可读。
- 开关矩阵、重挂/幂等注册/冲突 schema、list 版本过滤、状态 getter 快照、expectedRevision、原子 rollback；包边界 real npm pack 解包 smoke；独立对抗+红队；全量 404→新计数。
