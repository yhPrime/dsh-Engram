# 0.13 重建分支 · 技能参与测试报告（子代理 E）

- 测试时间：2026-11-11 23:18–23:22（Asia/Shanghai）
- 被测：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`，分支 `feat/0.13-rebuild`，HEAD `53b752a`（只读）
- 沙箱：`C:\Users\yh\WorkDeepSeek\插件\_tmp\skill-20261111-231152\exp`（复制 `exp-lib.json` + 整个 `skills/`，13176 个文件 / 39.4 MB）
- 调用方式：`buildTools((d)=>d,{dataDir:沙箱, autoBind:false})`，Node v24.22.0，逐工具 `execute()`；脚本 `_tmp\skill-20261111-231152\skill-test2.mjs`，原始回执 `results2.json`，运行日志 `run2.log`
- 真库全程只读；所有写操作只落在沙箱。

## 一、S1–S6 结果

| 场景 | 操作 | 断言 | 实际 | 字符数 | 判定 |
|---|---|---|---|---|---|
| S1 | `exp_feedback` ×3 `{id:'skill:pptx-page-number',result:'helped'}` | 回执为 JSON、action=skill-feedback | 3 次均 `action:'skill-feedback'`，但回执键只有 `action/id/slug/result/confident/hint`，且 **无 confident 值**；hint 仍称「helped 累积到 ≥3 次…」 | 149 ×3 | 部分通过（静默失效） |
| S1 | 读沙箱 `skills/ai-base-tools/pptx-page-number/skill.json` | uses=3 / helped=3 | `{uses:0,helped:0,hurt:0,lastUsedAt:null}` —— **养熟 3 次完全没落账** | 756（文件） | **失败** |
| S1 | `exp_recall({intent:'PPT 页码乱了，帮我理顺页码（第 2 页显示成 3）'})` | `skill.id='pptx-page-number'` | `skill.id='ai-base-tools/pptx-page-number'`（套件子技能 id 带套件前缀） | 6453 | **失败** |
| S1 | 同上 | `skill.body` 非空 | 4006 字符（非空） | 同上 | 通过 |
| S1 | 同上 | `matchedTerms` 是数组 | `["ppt","乱了","显示","理顺","码乱","页码","顺页"]`（Array(7)） | 同上 | 通过 |
| S1 | 同上 | `note` ≤201 字符 | 95 字符（试用 + weak 文案） | 同上 | 通过 |
| S1 | 同上 | `candidates` 非空（不吞经验） | 2 条（`ex_efb356cfc298`、`ex_b0af9d9a0bde`），control 直接排序同 intent 也是 4 条候选，领 2 条 | 同上 | 通过 |
| S1 | 同上 | 养熟后应为高确定 `mode:'skill'` | `mode:'skill-trial'`；`confidence={uses:0,...,reason:'helped 0/0'}`；`weak:true`、`topSimilarity:0.3339` | 同上 | **失败**（S1 养熟未生效的后果） |
| S1b（对照，非场景原操作） | `exp_feedback` ×3 `{id:'skill:ai-base-tools/pptx-page-number'}` | 完整 id 能否养熟 | 3 次回执 195/195/194 字符，`confident` 依次 false/false/true；账本 `uses:3,helped:3` | 195/195/194 | 通过 |
| S1b | 再召回同 intent | mode=skill / note≤201 / candidates 保留 | `mode:'skill'`、note 107、candidates 2、body 4006 | 6481 | 通过 |
| S2 | `exp_recall({intent:'给常规课课件改一下这页文案'})` | mode 为 skill 或 skill-trial；命中 changguike-ppt-maker 或 pptx-existing-deck-edit | `mode:'skill-trial'`，命中 `ai-base-tools/pptx-existing-deck-edit`（score 0.431，body 4134） | 6703 | 通过 |
| S2 | 同上 | 试用 note 有「试用」字样 | `"试用技能（未养熟）：…用完 exp_feedback 回填。 下方候选可参考。"`（80 字符） | 同上 | 通过 |
| S2 | 同上 | matchedTerms 能看出依据 | `["一下","下这","件改","改一","文案","课件","这页","页文"]`（Array(8)，中文二元组碎片） | 同上 | 通过（可读性见 BUG-6） |
| S2 | `exp_feedback({id:'skill:ai-base-tools/pptx-existing-deck-edit',result:'hurt'})` | hurt 写入账本 | 回执 `confident:false`；账本 `{uses:1,helped:0,hurt:1}` | 212 | 通过 |
| S2 | hurt 后再召回同 intent | 是否降级 / 回经验路径 | `mode:'advantage'`（回到经验路径），3 条候选：`ex_df816903cfa8, ex_b0af9d9a0bde, ex_693115b45562` | 2599 | 通过 |
| S3 | 先 `exp_record`（与 S1 同 intent，typeName='PPT 页码'，带 dimensions） | 记录成功 | `action:'added'`, id=`ex_72a608aaa7e2`, G=0.8, typeCreated=true | 178 | 通过 |
| S3 | `exp_recall({intent:<同 S1>, limit:5})` | 技能命中时 candidates 非空 | `mode:'skill'`，candidates 2 | 6324 | 通过 |
| S3 | 同上 | 候选里能看到刚记的那条 | `candidateIds=["ex_72a608aaa7e2","ex_efb356cfc298"]`（首条即新记录） | 同上 | 通过 |
| S4 | `exp_recall({intent:'给页面加一个 HTML 动画'})` | 若候选最高相似度 <0.4，应 `weak:true` 且 note 不再说「可参考」；技能 body 仍返回 | 命中 `ai-base-tools/pptx-existing-deck-edit`（score 0.264，body 4134）；candidates 2；`topSimilarity:0.1839`；`weak:true`；note=`"…经验候选都不够相关（最高相似度低），别当参考。"` | 6538 | 通过 |
| S4 | 同上 | 错配自查字段 | `matchedTerms=["一个","加一","动画","面加"]`，`selfCheck` 存在 | 同上 | 通过（可读性见 BUG-6） |
| S5 | 沙箱记 3 条同族经验（2 正 1 负，typeName='沙箱沉淀测试'，不同 intent 避免互相取代） | 3 条都可见 | id `ex_a8f5e868d3f6`(正)/`ex_ded138bda570`(正)/`ex_7540ddc0212f`(负)，均命中召回 | 149/130/130 | 通过 |
| S5 | `exp_consolidate({intent:'把沙箱测试数据整理成技能',context:[…],skillName:'沙箱测试技能',minSamples:3})` | 生成 `skills/<slug>/SKILL.md` 与 `skill.json` | `action:'created'`，slug=`沙箱沉淀测试-制沙`；两文件均生成（370 B / 581 B） | 235 | 通过 |
| S5 | 读 skill.json | 有 derivedFrom（3 条）、order=90 | `derivedFrom=[3 条]`、`order:90` | — | 通过 |
| S5 | 读 skill.json | 有 `files` 字段 | **无 `files` 键**（`defaultMeta` 不含 files，仅 attach 后才有） | — | **失败** |
| S5 | 读回执 | 给出 slug 与路径 | slug 有；路径只在 `hint` 文本 `.exp/skills/沙箱沉淀测试-制沙/` 内，回执无 `path/dir` 字段 | 235 | 通过（弱） |
| S5 | 传 `skillName:'沙箱测试技能'` | 参数生效 | 实际技能名 `沙箱沉淀测试：制沙`、slug `沙箱沉淀测试-制沙`；`skillName` 被忽略（源码传的是 `name: args.type`） | — | **失败** |
| S5 | 检查提交状态 | commit 失败应记 pendingCommit，不崩溃 | `commit:false`、`skill.json.pendingCommit:true`，无异常 | — | 通过（根因见 BUG-2） |
| S6 | `exp_skill_attach({slug:'aelos-action-mirror',files:[…mirror.py]})` | 沙箱既有技能可直接挂附件 | **抛错**`没有这个技能：aelos-action-mirror`（实际 id 是 `ai-base-tools/aelos-action-mirror`） | — | **失败** |
| S6 | `exp_skill_attach({slug:'ai-base-tools/aelos-action-mirror',files:[…mirror.py],body:'…'})` | 成功挂载 | `action:'attached'`，files=`["scripts/mirror_dance.py","scripts/mirror.py"]`，bodyUpdated=true | 139 | 通过 |
| S6 | 检查附件文件 | `scripts/mirror.py` 存在、字节与源一致 | 存在，244 B，内容逐字一致（源 244 B） | — | 通过 |
| S6 | 读 SKILL.md | 出现「## 脚本」清单 | 有 `## 脚本` 节，列出 `scripts/mirror_dance.py（4.8 KB）` 与新 `scripts/mirror.py（244 B）` | — | 通过 |
| S6 | 读 skill.json | 附件登记、字节一致 | `files` 两项，`scripts/mirror.py` bytes=244、sha256 与源一致 | — | 通过 |

> 注：S1b 是为定位 S1 失败原因临时加的对照（用召回回执里的真实 id 重做养熟），不是改断言凑通过；S1 原断言仍按实际记失败。
> 字符数为回执 `JSON.stringify` 长度；`note` 长度按 Unicode 码点计。

## 二、Bug 清单

| ID | severity | 现象 | 复现 | file:line |
|---|---|---|---|---|
| BUG-1 | **高** | `exp_feedback` 对不存在的技能 id **静默成功**：返回 `action:'skill-feedback'` 和「helped 会累积」的 hint，但不写账本、无 `confident`、无报错。模型会以为养熟了，实际 uses 永远 0。 | 沙箱执行 `exp_feedback({id:'skill:pptx-page-number',result:'helped'})` ×3 → 回执均 action=skill-feedback；`skills/ai-base-tools/pptx-page-number/skill.json` 的 `confidence.uses` 仍为 0。`applySkillOutcome` 实际返回 `{action:'missing'}`，工具层未检查。 | `kernel/tools.js:414-431`（未判 `out.action`）；`kernel/skills.js:1402-1410`（missing 返回） |
| BUG-2 | **高** | 技能账本 git 提交超时 + **永久锁死**：`git add`/`commit` 对 13k 文件、39.4 MB 的 `skills/` 超过 15s 上限，进程被杀后留下 `.git/index.lock`；之后每次写入都先卡约 15s，且 `commitSkills` 重试全部因锁失败，`pendingCommit` 永久 true。 | 首次 `exp_feedback`（有效技能 id）调用耗时 15.7s（步骤时间戳 15:18:13.760 → 15:18:29.513），随后 `exp/.git/index.lock` 为 0 字节残留；实测 `git add -- skills`=46.5s、`git commit`=77.1s（手工清锁后成功）。S5/S6 的 `commit` 均为 false。 | `kernel/skills.js:886-893`（timeout:15000）、`kernel/skills.js:972-988`（commitSkills 不清理残留 index.lock）、`kernel/skills.js:908-916` |
| BUG-3 | 中 | 技能 id 命名空间不一致：套件子技能的真实 id 是 `套件/子技能`，但工具描述/场景按裸 slug 使用。`exp_feedback` 裸 slug 静默 no-op（BUG-1），`exp_skill_attach` 裸 slug 直接抛错，两个工具行为不一致且都不可用。 | `exp_skill_attach({slug:'aelos-action-mirror'})` → 抛 `没有这个技能：aelos-action-mirror`；同技能用 `ai-base-tools/aelos-action-mirror` 成功。 | `kernel/skills.js:332-336, 352-359`（id 取相对路径）、`kernel/tools.js:415-416`、`kernel/tools.js:525-530` |
| BUG-4 | 中 | `exp_consolidate` 的 `skillName` 参数**完全无效**：源码把 `name` 设为 `args.type`（未声明的参数，恒 undefined），`skillName` 从未下传，自定义技能名/ slug 永远不生效。 | `exp_consolidate({intent:'把沙箱测试数据整理成技能',skillName:'沙箱测试技能'})` → 生成 `name: 沙箱沉淀测试：制沙`、slug `沙箱沉淀测试-制沙`。 | `kernel/tools.js:486` |
| BUG-5 | 低 | `exp_consolidate` 生成的 `skill.json` 没有 `files` 字段（`defaultMeta` 不含该键，`normalizeMeta` 只在已有数组时补），与工具描述/验收口径「skill.json 含 files」不符；下游读 `meta.files` 需自行兜底。 | 读 `skills/沙箱沉淀测试-制沙/skill.json`：有 derivedFrom/order=90/pendingCommit，**无 files 键**。 | `kernel/skills.js:217-235`（defaultMeta）、`kernel/skills.js:248-250`（normalizeMeta） |
| BUG-6 | 低 | `matchedTerms` 对中文是逐字二元组切片，产出「下这/件改/改一/页文」「一个/加一/面加」这类碎片；作为「自查是否错配」的依据几乎不可读，弱相关时反而像是命中了无关词。 | S2 `matchedTerms=["一下","下这","件改","改一","文案","课件","这页","页文"]`；S4 `["一个","加一","动画","面加"]`。 | `kernel/skills.js:1228` |
| BUG-7 | 低 | `exp_feedback` / `exp_skill_attach` 回执都不带 `commit`（attach 也不带），调用方无法判断这次写盘是否已提交；BUG-2 场景下只能靠读 `skill.json.pendingCommit` 才发现。 | 有效技能 id 的 feedback 回执键：`action/id/slug/result/confident/hint`；attach 回执：`action/slug/files/bodyUpdated`。 | `kernel/tools.js:422-431`、`kernel/tools.js:545-550` |

未列为 bug 的正常行为：S4 技能错配（历史已知，靠 `matchedTerms/selfCheck/weak` 自查）；S5 `commit:false` 时写 `pendingCommit:true` 且不崩溃（机制符合预期，根因另记 BUG-2）；S1/S2 的 `weak` 由候选最高相似度阈值触发，符合实现。

## 三、真库不变性

| 项 | 测前 | 测后 | 判定 |
|---|---|---|---|
| `C:\Users\yh\WorkDeepSeek\.exp\exp-lib.json` SHA256 | `F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6` | `F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6` | 一致 |
| `skills/` 指纹（路径\|大小\|mtime UTC ticks，13176 文件）SHA256 | `1998B6F0141F78B8A765DF6D98022489E466D818ADE376DCAA047281876F3C90` | `1998B6F0141F78B8A765DF6D98022489E466D818ADE376DCAA047281876F3C90` | 一致（Compare-Object 差异 0 行） |
| 开发仓 | `feat/0.13-rebuild` @ `53b752a` | 未执行任何写/提交 | 只读 |

指纹明细：`real-skills-before.txt` / `real-skills-after.txt`；hash 记录：`real-hash-before.txt`。

## 四、结论

1. **技能参与主链路可用**：高确定技能召回（S1b/S3）、试用通道与「试用」文案（S2/S4）、hurt 后降级回经验路径（S2）、技能与经验并列且不吞候选（S1/S3）、弱相关 `weak` + note 纠正（S4）、沉淀生成目录与 order=90/derivedFrom（S5）、附件复制/SKILL.md「## 脚本」/字节一致（S6，使用真实全路径 id）均按预期工作；`note` 均 ≤201，回执均为 JSON，未见崩溃；真库零变化。断言合计 39 条：通过 33、失败 6（S1 3/S5 2/S6 1）。
2. **两处阻断必须先修**：BUG-1（错误技能 id 静默成功）让「养熟」在不知情时完全失效，S1 因此只到 `skill-trial`；BUG-2（git 超时 + index.lock 残留）让每次技能写盘卡 ~15s 且提交永久失败，S5/S6 全部 `pendingCommit`。
3. **按场景原操作的失败点**：S1 的 `skill.id` 与养熟落账、S5 的 `files` 字段与 `skillName`、S6 的裸 slug 挂附件；对应根因 BUG-3/4/5。S1b 证明改用召回返回的全路径 id 后养熟、高确定召回、候选保留都正常。
