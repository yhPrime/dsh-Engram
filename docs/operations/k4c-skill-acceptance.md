# K4c Skill Pack 验收记录

- 日期：2026-12-22 / 23。
- 起点：`ab00c1e`（K4b Experience 完成，404/404）；计划 `87d4560`；基线 `101fdee`；C-1/C-2 修复 `656eac2`；对抗/边界测试 `7149af4`。
- 状态：**K4c Skill Pack（自管技能核心）完成；整个 v5 仍 active。** 下一步 K5 检索/披露。未安装、未推送、未发版。

## 1. 交付

- 新包 `packages/packs/skill`（engram-skill-pack 0.1.0-k4.0）：`skill.entry@1`、4 开关、`engram.skill` 契约 11 方法。
- 内容文件：`<dataRoot>/content/skills/<skillId>/<revHash>/SKILL.md` + `scripts/...`；`revHash` 是排序文件 manifest（path/sha256/size）的 sha256；SKILL.md 从元数据+body 生成 YAML frontmatter。正文/脚本不进 GAM，GAM 只存元数据+file manifest。
- 生命周期：draft→active→deprecated→retired；active/deprecated 编辑产生新 revision 并回 draft（node.revise 再 transition，revision +2）；retired 可 restore→draft；旧 revision 文件与旧 GAM revision 均保留。retired 即回收区。
- activate 需要 reviewer，同事务写 governance approve review；activate 前逐文件重算 hash；read 只允许 manifest 内文件并重算 hash；缺失→SKILL_FILE_NOT_FOUND，改坏→SKILL_CONTENT_CORRUPT。
- `writeGate.node.create` 新增可选 `id`（不传仍 UUID；commandId replay/hash 兼容）；使 Skill 可先写预分配目录再建节点。无新 SQLite 迁移；只读复用 v1–v4。

## 2. 测试与覆盖率

- 起始 404；最终 **453/453 pass**，新增 49 条：Skill 基础 10、writeGate 可选 id 1、独立对抗 31、K4c 包边界 7。
- 覆盖率：`skill-pack.js` 100% 行 / 93.19% 分支 / 100% 函数；`skill-content.js` 91.94% 行 / 79.25% 分支；全仓 93.45% 行 / 91.02% 分支。
- 对抗覆盖：schema 边界与转义、manifest/revHash 独立重算、盘上字节、路径攻击/重复、read/listFiles/history、篡改/缺失、4 状态×操作矩阵、activate reviewer 与 review 同事务回滚、getter 首读快照、expectedRevision、4 开关级联、7 依赖重挂、幂等注册/冲突 schema、list @1、真实 npm pack 解包生命周期。
- 真实 npm pack 解包 smoke 也在 `k4c-package-boundary.test.js` 中。

## 3. 红队确认缺陷与修复

- **C-1（中，已修）已有 revision 内容复用失败**：`SkillContentStore.writeVersion` 的 normalized entries 只有 `{path,bytes}`，`#verifiedExisting` 却读 `sha256/size`（undefined），所以重复提交相同内容、或修订回旧内容（相同 revHash 命中已有目录）必抛 `SKILL_CONTENT_CORRUPT`。修复：entries 计算并携带 sha256/size 后再验证；`created:false` 复用路径生效。补同内容 revise、回旧 revision、store 层三条回归。
- **C-2（低，Windows，已修）大小写重复脚本路径**：`scripts/A.js` 与 `scripts/a.js` 在大小写不敏感 FS 上通过查重后以裸 EEXIST 失败，且留下空 skill 目录。修复：manifest/entries 用 path 小写查重→SKILL_INVALID；writeVersion/removeVersion 失败后尝试删空 `<skillId>` 父目录；补回归。
- 红队独立复核无其他 confirmed defect；C-1/C-2 修复经复验/全量测试确认。

## 4. 边界、观察与未做

- **外部技能未做**：indexed→active/shadowed/disabled/missing/invalid/changed、外部文件只读、扫描、解析 frontmatter 与选择/调用留给后续（K8 适配器/后续收口）。本 slice 只做自管技能核心。
- trusted lower-level：直接 writeGate/governance/fs 可绕过 pack 开关、审核门槛或 revision 登记（按既有口径文档化）。read/activate 只按 data.files 的 per-file hash检查，不重算 data.revHash；只有 direct gate/graph 可造不一致。
- 观察：嵌套 script getter 可被读多次（结果仍逐次验证/最终 manifest 重验，不绕过路径校验）；read 的 path=null 回落 SKILL.md；read 忽略未知字段；冲突 schema 时 4 个 skill 开关可能留在 hub（与 Memory/Experience 同构）；无 symlink/junction containment（与本机文件写权限同级，trusted）；无自动清理/GC。
- SKILL.md frontmatter 为标准 YAML 双引号 JSON 标量；tags/名称不做唯一 slug，用 node UUID 作 skillId。
- 未做：技能执行/调用、检索/披露、UI、外部技能索引。
