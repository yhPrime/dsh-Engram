# M7：包职责边界定稿与规则包拆分（定稿）

- 状态：**核心实现完成，S6 文档全量收口已完成，待独立复核与 lead 分笔提交**（2026-12-26）。规则包、后端召回接线、上下文丢失感知去重、隔离迁移工具、记忆包瘦身与 UI 功能最小接入已交付；根/四个领域包/dsh-engram、server-adapter、client-adapter 共八份 README 已产品化，指定十一份内部 README 已轻量去日志并保留技术说明，CHANGELOG、台账、计划、项目信息已同步；完成记录与证据见 §6。本批待在批次独立复核后的 lead 分笔提交；生产库迁移不在实施范围，继续等待用户另行授权。
- 日期：2026-12-26
- 裁定来源：用户 2026-12-26 明确「规则类记忆不该由记忆包管理，应该由规则包管理；这是我之前的设计失误；记忆包只负责存储、和召回配合；经验包负责把记忆包里蒸馏出来的东西组合成可复用经验」；同日补充「记忆包只负责记，管理具体内容那是其他包的事」；同日拍板「8 条规则降级、等规则包做好重新审一遍；规则包的召回=用到的时候才召回、渐进式披露」。

## 0. 根因

v5 只定义了「有哪些包、各有一道闸口」，没有定稿「哪类内容归哪个包」。结果：用户规矩（kind=rule）混在记忆包里，由记忆包审核激活；151 条重放后真实库 14 条生效里有 8 条规则。本定稿把每个包的「管什么 / 不管什么 / 准入判据 / 披露方式」写成一张定死的分工表，并按拍板结论拆分实现。

## 1. 职责分工表（定稿）

| 包 | 管什么 | 不管什么 | 准入判据 | 披露方式 |
|---|---|---|---|---|
| 记忆包 memory-pack | 事实＋偏好画像的存储与召回（写入/去重/改删/到期/索引） | 不判断内容类别；不再收「规矩」 | 有明确用户归属的事实/偏好 | 按相关度召回（T1+） |
| 规则包 rule-pack（**新建**） | 用户规矩：从记忆素材**认领**→审核→激活→召回 | 不收事实/偏好；不做 T0 常驻 | 明确用户归属的约束句（rule-gate-v1，fail-closed） | **按需召回＋渐进披露**（T1 摘要/T2 元数据/T3 原文） |
| 经验包 experience-pack | 从记忆素材蒸馏可复用经验 | 不直接收原始对话 | ≥2 独立证据＋真实结果（现门槛保留） | 按相关度召回 |
| 技能包 skill-pack | 技能说明书，只检查不运行 | 不变 | 结构/资源/安全三关（现门槛保留） | 按需加载 |

## 2. 已拍板（2026-12-26）

1. 偏好 → 记忆包（画像事实，只存＋取）。已定。
2. 现存 8 条 kind=rule → **降级**（不再作为记忆召回），等规则包建成后由认领器**重新审核**进规则库；迁移用「新户口＋旧户口退休＋索引重建」，不改历史 type_id。
3. 规则召回 → **按需召回＋渐进式披露**，无 T0 常驻通道（省掉 T0 新建设计）。
4. **认领两级制（精度优先，2026-12-26 复核轮裁定）**：L1 唯一自动 active——同句用户主语＋强义务谓语＋无否认/报道/揣测/条件框架词；L2＝先有明确用户归属＋强义务谓语、再出现条件框架的条件内容规则（如「用户要求：当回答较长时先给结论」）→ 落 **dormant(reason=conditional-review)** 不自动生效，进 S4 迁移人工复核队列；裸条件祈使（无用户归属/义务词）不产出候选；否认/报道/揣测/问句 → 不产出候选。词法分类器 v1 为有界能力，后续同类新发现登记 P2/UNPROVEN，不再迭代词法。

## 3. 实施顺序（对齐 F-09 影响面盘点）

1. **规则包本体**：新 `packages/packs/rule`（engram-rule-pack）：TYPE_ID `rule.directive@1`、schema、状态机 **draft/active/superseded/retired 四态**（draft→active|retired；active→superseded|retired；superseded 终态，与 memory.fact 一致，correct 走通用 supersede 管线）、rule-gate-v1、**认领提取器**（输入=已提交记忆素材＋pre-gate 候选流，产 rule 候选；认领幂等＋来源证据）。
2. **接线**：contracts 端口、dsh-engram 装配（service 21→22、manifest 21→22、routeThreshold rule→rulePack）、disclosure（SUPPORTED_TYPES/TYPE_KIND/PACK_SWITCH/#metadata 分支）、index（INDEXABLE/#nodeDocument）、server-adapter/command-api 工具、UI/view-api/star-map 标签。
3. **迁移（隔离先行）**：备份真实库 → 隔离副本执行「8 条 rule 降级（memory 侧退休）＋规则包认领重审」→ 幂等重放×2 → 校验 edges/revisions/index 无残留 → 再动真实库。
4. **记忆包瘦身**：迁移完成后移除 gate 的 rule 激活分支与内容分类职责；m4-replay 分类器改为只产记忆素材、不再预写 data.kind=rule。
5. **文档**：计划书附录、README、CHANGELOG、台账 release-known-gaps、GitHub 呈现。

## 4. 只读影响面盘点结论（2026-12-26，_tmp/m7/survey/，F-01…F-09）

- rule 现只在 memory.fact@1（memory-pack.js:22-69,157,209-225）；contracts 无具体 schema（ports.js）。
- 自动生产链只产 memory+preference（hot-rules.js:81-83、capture-runtime.js:356-385）；**认领提取器现不存在，需新造**；m4-replay.mjs 是唯一写 data.kind=rule 的生产者（:173-236）。
- disclosure/recall 按 typeId 不按 data.kind（disclosure-gate.js:32-34,504-518,650-658）；现 rule 混在 T1 与 fact/preference 同召回。
- INDEXABLE 硬编码三类型（index-engine.js:25）；改 type 不产 outbox，直接 SQL 改 type_id 会致 revisions 断层＋索引残留 → 采用「新户口＋旧户口正常退休＋重建索引」。
- UI/工作台只认三 typeId（client.js:410-412、view-api.js:14-27、star-map.js:12、command-api.js:8-23）；新类型需补 label/shape/pending/detail。
- 受影响测试 9 个文件（memory-pack/m2b2/m2c1/m4-replay/m4s2/index-adversarial/client-shell/k4a…）＋装配精确计数测试。
- 迁移顺序铁律：认领器接好前**不删** memory 的 rule 激活分支，否则规则既不被记忆管也不被规则包管。

## 5. 边界

- 真实库迁移属高风险写：备份＋隔离验证＋写后回读三证齐全才执行；已发布 0.1.0-k8.0 在 M7 完成前不变，M7 变更另行发布。
- 发布边界 25→26 包；不做 T0 常驻（已拍板按需召回）。

## 6. 实施完成记录与提交（只追加）

- **S1 规则包本体与契约**：`2cf6d78`（engram-rule-pack、rule.directive@1 四态、两级 rule-gate-v1、纯认领提取器、contracts）、`67d7848`（lockfile links）。规则包本体/契约独立复核签字后分笔提交；四态比定稿三态多 `superseded` 是通用 correct 取代路径所需，已由 lead 裁定并同步本文状态机。
- **S2a 后端接线**：`cc64ece`（service/manifest 21→22、rulePack 路由、disclosure T1–T3、index rule.directive）、`a4189bf`（lockfile links adapter）。仅后端召回路径；UI/工具面不在该批。
- **S3b 上下文丢失感知召回**：`07c46ab`。host-hooks tracker＋host-plugin 自包含监听按 session.id 推进 epoch；既有 M6-3 注入/交付观察未改。真实 desktop 重启签收与长期运行统计仍为 UNPROVEN。
- **S4 隔离迁移**：`4aad5e6`。唯一一次原始文件快照只读实测真实库 1152 候选、0 active、0 rule；规则去向在 S3 executed 隔离副本验证（4 L1 active／1 L2 conditional-review draft／3 weak 无候选），另做合成写入/幂等副本；生产迁移未执行，计划见 S4 报告。此前 `63c0a89`、`09dbad1` 为事实更正记录：M4 重放只在隔离副本执行，真实库从未被重放。
- **S5 记忆包瘦身**：`465d5fc`。memory.fact@1 仅 fact/preference；rule/procedure 写入与 gate 拒收；m4-replay 只输出 ruleMaterials 报告，不写规则 kind；召回管理行为在受影响包组内回归通过。
- **S6 UI 功能最小接入与本批文档**：本批未提交。规则标签「规则」＋独立天平字形，规则草稿 activate/retire（启用必带 reviewer）贯通 view/command/client/panels；视觉改版（新几何、层色、四层重排）按用户裁定未做，现有星图几何保持。根 README、memory/rule/experience/skill/dsh-engram README 产品化与 CHANGELOG/台账/项目信息更新同批；S6 续项已完成（仍为未提交工作树）：server-adapter、client-adapter README 整篇产品化；指定八份 system README 与 engram-kernel、contracts、ui-shell 共十一份内部 README 轻量去日志，仅删进度/里程碑/测试数字/修复记录，保留技术契约；受影响的 README-only 断言逐条更新，详见 `_tmp/m7/impl/s6/REPORT.md` 追加节。真实库、GitHub 远端未动。
- **验证与未证边界**：S6 相关包组测试及边界测试结果见 `_tmp/m7/impl/s6/REPORT.md`（该目录仅内部交付证据，不是公开文档引用）；真实库迁移、真实 151 重放、真实模型召回质量、S3b 真机压缩观测与发布均未在本计划宣称完成。
