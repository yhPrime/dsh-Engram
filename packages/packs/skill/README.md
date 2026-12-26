# engram-skill-pack · 技能包

技能是给 Agent 的操作说明书：什么时候用、按什么步骤做、要用到哪些脚本或参考资料。技能包负责保存、审核和管理**自管技能**，并可只读发现外部的 `SKILL.md` 资料；它从不执行技能里的任何代码。

## 一个技能长什么样

每个技能有名称、描述、适用时机（`whenToUse`）、标签、正文 `SKILL.md` 以及可选脚本与参考资料。正文和脚本存为不可变内容 `content/skills/<skillId>/<revHash>/SKILL.md` 及同目录文件，不写进图谱节点数据；节点的 `revHash` 指向对应版本。同一修订内容被多节点引用时复用原目录，旧目录不物理删除，相当于保留可回收的历史副本。

技能数据字段包含 `name`、`description`、`whenToUse`、`tags`、`disableModelInvocation`、`userInvocable`、`revHash` 与 `files` 等，结构封闭（additionalProperties false）；节点自动得到修订号与作者信息。

## 生命周期

```text
draft ──activate（需审核人）──▶ active ──deprecate──▶ deprecated ──retire──▶ retired
  ▲      │                          │                     │                   │
  └──────retire                     └──────────retire─────┴──────restore──────┘
  └──────────────── revise（草稿或修订中的可编辑状态，经内容审核）─────────────▶ draft
```

- `draft`：新技能或待修订版本；`revise` 生成新的不可变内容版本。
- `active`：可被技能提供方与披露层按需发现；启停与修订受功能开关和审核保护。
- `deprecated`／`retired`：不再作为生效技能；可在允许时 `restore`。重新启用或重大修订需要审核人，并记录治理评审。
- 每次修改都要带 `expectedRevision`；并发修改由写入闸门以 `WRITE_REVISION_CONFLICT` 拒绝，旧版本不被覆盖。

## 静态质量检查

技能启用前检查结构（frontmatter、名称描述等）、资源（引用的文件存在且摘要匹配）与安全（危险路径、控制字符、禁止内容）。文件缺失或损坏会在读取及激活时被发现并明确报错，不返回半截正文；审核通过后产生的评审记录进入 `governance.recordReview`。正文不可执行，脚本只作为随包文件供用户审阅或按策略使用。

## 使用接口

服务名 `skillPack`，插件 `skillPackPlugin`；类型 `skill.entry@1`。接口包括 `draft`、`importDraft`、`get`、`list`、`read`、`readText`、`activate`、`deprecate`、`retire`、`restore`、`revise`、`listFiles`、`history`、`scanExternal` 等。

```js
const skill = kernel.ctx.get('skillPack');
const draft = skill.draft({ name: 'Release checklist', description: '发布前核对清单', body: '## Steps\n1. 确认回滚负责人\n' });
const active = skill.activate({ nodeId: draft.id, expectedRevision: draft.revision, reviewer: 'alice' });
```

`skill.draft` 创建草稿；`skill.activate`、`skill.deprecate`、`skill.retire`、`skill.restore` 与 `skill.revise` 遵循上表。底层写入支持可选 `id` 便于调用方预分配 UUID，也允许系统生成稳定 id；`governance.recordReview` 只记录人的审核动作，不替代内容检查。

**外部技能**：`scanExternal` 只读扫描配置根目录下的 `SKILL.md`，识别有效、被遮蔽、损坏或同名冲突的条目，供界面显示与偏好选择；不会修改源文件，不自动安装或执行，也不持久化外部覆盖状态。需要持久状态时由外层管理器保存。

## 开关、错误与边界

主开关 `skill.pack`，另有 `skill.capture`、`skill.activate`、`skill.lifecycle` 等依赖开关。错误码包括：`SKILL_FEATURE_DISABLED`、`SKILL_INVALID`、`SKILL_NODE_NOT_FOUND`、`SKILL_WRONG_TYPE`、`SKILL_STATE_INVALID`、`SKILL_REVIEW_REQUIRED`、`SKILL_CONTENT_CORRUPT`、`SKILL_FILE_NOT_FOUND`、`SKILL_SCHEMA_CONFLICT`。任何缺失文件、摘要不符、状态非法或并发修订冲突都显式失败，不静默写入。

**技术契约（开发者）**：Direct `writeGate`, `governance` and filesystem calls are trusted lower-level APIs; 它们 bypass pack switches, review checks and revision bookkeeping，因此 product code must use `skillPack`。技能包只负责自管技能的内容、审核与生命周期：`does not implement persistent external status/overlay`；只读外部扫描是可选辅助。它不负责模型调用、invocation, retrieval/disclosure, or UI；技能如何进入提示词由披露层与宿主按策略决定。技能内容目录是 immutable 的 recycle bin 语义：`an existing revision dir is reused, never removed`；`Missing/corrupt content is detected by read and activate`；`The body and scripts never enter GAM node data`。底层写入支持 an optional `id` with a pre-allocated UUID。`revise` 产生新 `revHash`，`history` 保留修订轨迹，`listFiles` 列出允许的随包文件。Depends on local workspace packages only，运行时无第三方依赖。

## 安全提示

只启用你信任来源的技能。外部技能为只读输入；启用前阅读其正文和脚本，不要通过技能传递密钥或不必要的个人资料。存储与读取默认仅在本机 `dataRoot`。
