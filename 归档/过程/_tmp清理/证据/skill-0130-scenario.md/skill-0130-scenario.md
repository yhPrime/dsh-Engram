# 0.13 重建分支 · 技能参与的真实测试（子代理 E）

> 前面的测试只走了「经验」路径（沙箱没复制 skills → pendingSkills=0）。这一轮必须让技能真正参与：召回、试用、反馈、沉淀、附件。

## 环境与红线
- 开发仓只读：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`，分支 `feat/0.13-rebuild`，HEAD `53b752a`
- 真库只读：`C:\Users\yh\WorkDeepSeek\.exp`，测前测后：
  - `exp-lib.json` SHA256 必须仍是 `F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6`
  - `skills/` 目录指纹（路径+大小+mtime）前后一致
- **本次新建独立沙箱**：`C:\Users\yh\WorkDeepSeek\插件\_tmp\skill-<时间戳>\exp`
  - 复制 `exp-lib.json` **和整个 `skills/` 目录**进去（技能账本读它）
  - 所有读写只在沙箱
- 脚本/日志放 `_tmp\skill-<时间戳>\`
- 用 `buildTools((d)=>d,{dataDir:沙箱, autoBind:false})`

## 用例（每项真调用，记录回执关键字段与字符数）

### S1 技能召回（高确定路径）
1. 先 `exp_feedback({id:'skill:pptx-page-number', result:'helped'})` 连做 3 次（沙箱内养熟）。
2. `exp_recall({intent:'PPT 页码乱了，帮我理顺页码（第 2 页显示成 3）'})`。
3. 断言：返回里 `skill.id` 为 `pptx-page-number`、`skill.body` 非空、`match.matchedTerms` 是数组、`note` ≤201 字符；同时应带 `candidates`（同类经验参考）而不是空。
4. 记录回执字符数；`skill.confidence` 的 helped/uses 变化。

### S2 试用通道（未养熟技能）
1. `exp_recall({intent:'给常规课课件改一下这页文案'})`（期望命中 `changguike-ppt-maker` 或 `pptx-existing-deck-edit`）。
2. 断言：`mode` 是 `skill` 或 `skill-trial`；若是试用，note 里有「试用」字样；`skill.match.matchedTerms` 能看出命中依据。
3. 再 `exp_feedback({id:'skill:<命中的 slug>', result:'hurt'})`，再召回同一 intent，记录前后差异（是否降级、是否回到经验路径）。

### S3 技能 + 经验并列
1. 先 `exp_record` 记一条与技能主题相关的经验（带 dimensions）。
2. 再召回同一 intent，断言：技能命中时 `candidates` 非空（经验不被吞），且候选里能看到刚记的那条。

### S4 弱相关技能
1. `exp_recall({intent:'给页面加一个 HTML 动画'})`（历史已知会命中 `pptx-existing-deck-edit`）。
2. 断言：若经验候选最高相似度 <0.4，回执应有 `weak:true` 且 note 不再说「可参考」；技能 body 仍返回（这是错配自查的依据）。

### S5 技能沉淀（exp_consolidate）
1. 在沙箱记 3 条同族经验（2 正 1 负），`exp_consolidate({intent:'...', context:[...]})`。
2. 断言：沙箱 `skills/<slug>/SKILL.md` 与 `skill.json` 生成；`skill.json` 有 `derivedFrom`/`order`（应为 90）/`files` 字段；回执给出 slug 与路径。
3. 注意：沙箱 `.exp` 可能没有 git，提交失败应被记录为 `pendingCommit` 而不是崩溃。

### S6 脚本附件（exp_skill_attach）
1. 自己造一个 `mirror.py`（10 行以内），`exp_skill_attach({slug:'aelos-action-mirror', files:['<绝对路径>'], body:'...'})`。
2. 断言：沙箱 `skills/aelos-action-mirror/scripts/mirror.py` 存在、字节数与源一致；SKILL.md 出现「## 脚本」清单；回执给出附件数。
3. 真库 `skills/` 不得变化（指纹核对）。

## Bug 监测
- 任何异常/崩溃、回执非 JSON、`skill.body` 为空、`skill.id` 与 slug 不一致。
- note 超长（>201）、`candidates` 被技能模式吞掉、`weak` 该有却没有。
- 技能反馈没有写进沙箱账本（confidence 不变）、或误写真库。
- consolidate 生成的技能目录不完整、order 不是 90、`derivedFrom` 缺失。
- attach 后脚本缺失/字节不一致。

## 输出
Markdown：S1–S6 表格（操作/断言/实际/字符数）+ Bug 清单（severity/复现/file:line）+ 真库 `exp-lib.json` hash 与 `skills/` 指纹前后 + 结论。别把正常拒绝当 bug。