# dsh-Engram 6e2cfc5 独立复验报告（只验上一轮 5 个 bug）

- 被测快照（冻结）：`dsh-Engram-dev` **6e2cfc5** —— `git archive 6e2cfc5` → `_tmp/rev-20261112-090037/frozen.zip` → 解压 `…/src`，**所有 import 指向 `…/src`**（未 import 工作树）
- 冻结校验：`kernel/{store,tools,skills,engine,retrieval,token-budget}.js`、`ui/{shell,live,mock}.js` 共 9 个文件的 `git hash-object` 与 `6e2cfc5:<path>` blob **全部一致**（`frozen-blobs.txt`）
- 沙箱：`_tmp/rev-20261112-090037/`，库副本 4 份（`exp` A 用 / `expR` R 系列 / `expB` 技能 / `expD` P4），均由真库 `exp-lib.json` + `skills/` + `.git` 复制；另有 `c-exp`、`c-work`、`mini-*`
- 环境：Node v24.22.0 · Windows · 沙箱内 `git ... pipe` 仍 EPERM（诊断项，`gitCapture` 已改临时文件，不受影响）
- 时间窗：2026-11-12 09:00:39 → 09:12（Asia/Shanghai）；真库指纹前后各取一次，见 F
- 说明：测试期间 ① 另一个会话往**真库**追加了 2 条经验（09:04:43，见 F）；② `dsh-Engram-dev` 工作树在 6e2cfc5 之后另有未提交改动（附件数量上限 200，与本轮 5 项无关）。本报告结论只对冻结的 6e2cfc5 成立，全部写入只落在 `_tmp/rev-*`。

**总计：247 条断言，245 通过，2 失败**（2 条失败都指向同一个可见性残留）。

| 套件 | 断言 | 通过 | 失败 |
|---|---|---|---|
| A 12 轮真实交互（含相邻轮可见性） | 113 | 111 | 2 |
| R 系列关键回归（R3/R5/R7/R8/R9） | 30 | 30 | 0 |
| B 技能路径（bug 2/3/5 + 回归） | 34（另有 3 条信息记录） | 34 | 0 |
| C P3 手改学习 | 11 | 11 | 0 |
| D P4 接口（live/mock/兜底） | 23 | 23 | 0 |
| E 数据完整性终检（4 个沙箱库） | 36 | 36 | 0 |

---

## 1. 上一轮 5 个 bug 的复验（逐项）

| # | 项 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| 1 | 相邻轮可见性（12 轮真实交互，11 对） | 上一轮条（含已判定）在下一轮 recall 的 `candidates` 或 `recent` 可见，接近全可见 | **10/11 可见**；已判定 **7/7**、待判定 **3/4**。唯一不可见：R10→R11（`ex_0956fba8c864` 只出现在 `pending[].brief`） | ⚠️ 基本修复，残留 1 处（技能命中路径，见 Bug 1） |
| 2 | `exp_record` 裸 slug `skill:pptx-page-number` | 解析到 `ai-base-tools/pptx-page-number` 并落账（uses +1、回执 `skill.action=feedback`），不再是 missing | 回执 `{"action":"feedback","slug":"ai-base-tools/pptx-page-number","result":"helped","confident":false,"commit":true}`；盘上 `uses 0→1`、`helped 0→1`；A 第 11 轮同样落账（`recordSkill.action=feedback, commit=true`） | ✅ 已修复 |
| 3 | 同内容（同附件 / 同正文）再 attach | `commit:true`；磁盘与 HEAD `pendingCommit:false`；`skills/` 工作树干净 | 同一附件再 attach：`commit=true`、磁盘 `false`、HEAD `false`；同一正文再 attach：同左；之后 `git status --porcelain -- skills` 为空 | ✅ 已修复（`gitCapture` 走临时文件，pipe EPERM 不再打断） |
| 4 | 无关任务（花店文案 / 请假邮件） | `weak=true` 且 `candidates=[]`（<0.2 噪声候选被清空） | A 第 10 轮：`candidates=0`、`weak=true`、`topSimilarity=0.1454`（原 1 条噪声被清空）；R9 花店促销 `top=0`、请假邮件 `top=0`，均 `candidates=[]`、`weak=true` | ✅ 已修复 |
| 5 | 技能误报警 | 正确 id + 同主题 intent → 不出现「确认没有写错技能」 | 裸 slug / 完整 id 两条同主题记录：全回执均不含该句，`skillWarning` 与 `skill.warning` 均 undefined；负控（零重叠「写一首关于秋天的短诗」，相似度 0.005）仍提示 → 守卫没有关死 | ✅ 已修复（灵敏度见观察 2） |

### 1.1 相邻轮可见性明细（A 的 11 对）

口径：`候选`=candidates[].evidence[].id，`recent`=recent[].id（上限 2）；「上一轮条状态」= 上一轮记录在下一轮 recall 时的状态（有 outcome 即已判定）。

| 对 | 条 id | 上一轮状态 | 可见通道 | 结论 |
|---|---|---|---|---|
| R1→R2 | `ex_8f98fe2a34f2` | 待判定 | recent | ✅ |
| R2→R3 | `ex_7fea1e4c6592` | 已判定 | recent | ✅ |
| R3→R4 | `ex_6ec3dab4d838` | 待判定 | recent | ✅ |
| R4→R5 | `ex_7021563a4eaf` | 已判定 | recent | ✅ |
| R5→R6 | `ex_005c0a982030` | 已判定（failed，G=-0.6） | recent | ✅ |
| R6→R7 | `ex_3e7a7050dd65` | 已判定（hurt 后 G=-0.155） | recent | ✅ |
| R7→R8 | `ex_97b2a254cce9` | 已判定（failed，G=-0.6） | 候选+recent | ✅ |
| R8→R9 | `ex_8ebf1bce9cdb` | 已判定 | recent | ✅ |
| R9→R10 | `ex_b28c9ca444e6` | 已判定 | recent | ✅ |
| R10→R11 | `ex_0956fba8c864` | 待判定 | **不可见**（仅 `pending[].brief`） | ❌ |
| R11→R12 | `ex_ee88d355a8f1` | 待判定 | recent | ✅ |

补充事实：

- 12 轮里有 9 轮 `weak=true`（第 2/3/4/5/6/7/9/10/12 轮），第 1/8/11 轮 false；第 11 轮 `mode=skill-trial`、`candidates=2`、`recent=0`、回执 6317 字符、命中 `ai-base-tools/pptx-page-number`（matchedTerms=`ppt,乱了,理顺,码乱,页码`）。
- 第 6 轮 `feedback(hurt)`：`0.3 → -0.155`（EMA η=0.35），盘上 G 与回执一致；`feedback.hurt 0→1`。
- 第 12 轮一次回填 2 条：`{"ok":2}`，收尾 pending=0。
- 「候选被清空」不只发生在无关轮次：第 2 轮（`top=0.1681`）、第 6 轮（`top=0.176`）、第 10 轮（`top=0.1454`）都因「weak 且 top<0.2」被清成 0 条，这 3 轮只剩 recent 2 条兜底（见观察 3）。

### 1.2 R10→R11 的定位（补充探针）

`probe-skill-visible.mjs`（沙箱 `expD`）：先记一条已判定经验，再用「PPT 页码乱了，帮我把页码理顺」召回：

```
normal: mode=advantage  candidates=5  recent=2  hasRecentField=true   visible=true
skill : mode=skill-trial candidates=2  recent=0  hasRecentField=false  visible=false  pending=[]
```

即：**技能命中分支构造 `skillPayload` 时根本没有 `recent` 字段**（`kernel/tools.js:337-376`），只有普通返回路径经 `slimRecall` 保留 recent（`kernel/token-budget.js:177`）。A 里这一对能靠 `pending.brief` 看到，是因为那条还没判定；若上一轮条已判定，技能轮的 candidates+recent 里就是 0 可见。

---

## 2. 其余回归

| 项 | 期望 | 实际 | 结论 |
|---|---|---|---|
| R3 上轮条可见 | A 出现在候选或 recent | `visible=ex_0a6df417d666,ex_b0af9d9a0bde,ex_66f1ae952789,ex_c8a6eac44071,ex_66f1ae952789`（候选与 recent 均在） | ✅ |
| R5 hurt 打对 | 打中当轮条且 G 下降、计数 +1 | 打中 C=`ex_49f399332004`，G **0.8 → 0.17**，`feedback.hurt 0→1`，G∈[-1,1] | ✅ |
| R7 失败条可见 | F 出现在候选或 recent | F=`ex_f50346465ab4` 可见 | ✅ |
| R8 weak / 相关度一般 | `weak=true` 或 note 明说「相关度一般/没有足够相关」 | `weak=undefined`，note 含「**相关度一般 0.4516，参考而非照抄**」 | ✅ |
| R9 无关意图无候选 | `candidates=[]` 且 `weak=true` | 花店促销：0 条/weak、top=0；请假邮件：0 条/weak、top=0；空库：0 条/weak | ✅ |
| 回执体积 | 各关键轮 <10000 字符 | R1 2667 / R3 2203 / R7 1935 / R8 2096；A 轮最大 6317（技能正文） | ✅ |
| pending 回填 | 回填全部成功、无残留 | A 第 2/4/12 轮 `ok=1/1/2`；C `ok=1`；D `G=1`；回填后 pending 均 0 | ✅ |
| 技能 long body 截断 | `bodyTruncated`、前 6000 字 + 说明、`bodyChars`=原文 | `body.length=6040`、`bodyChars=41690`、前缀一致、含「正文过长已截断」 | ✅ |
| 技能命中 + 经验候选为空 | mode=skill*、`candidates=[]`、`weak=true`、note 明说 | `mode=skill`、0 条、`weak=true`、note 含「经验候选为空，别当参考。」 | ✅ |
| 不存在 / 歧义技能 id | 明确报错并列出候选 | `没有这个技能：definitely-not-a-skill-9f3a；可用 id：…`；`技能 id 有歧义：dup；候选：suiteA/dup、suiteB/dup` | ✅ |
| P3 手改 brief | 含「手改：」、≤80 字、提到产物名；用户手改不被自动提交 | 60 字：`上一轮：制作 A4 课堂任务卡（md 说明 + 评分表） → 手改：任务说明.md：改动 2 行，新增 1 行；评分表…`；HEAD 未变 | ✅ |
| P4 live/mock/兜底 | buildPending/buildVerdicts/buildUsageSummary 正常 + 兜底 | live：1 行 pending（brief 非空）、回填 `ok=true,G=1`、不存在 id 逐条报错、`calls=10,chars=1267,withChars=5,avgChars=253,byTool={exp_record:6,exp_feedback:2,exp_skill_attach:3,exp_recall:1}`；mock：2 行、`calls=10,chars=8760,withChars=10,avgChars=876`；三处兜底全对 | ✅ |

---

## 3. 数据完整性

每轮（A 12 轮）记录后重读沙箱库：`JSON.parse`、id 唯一、`G∈[-1,1]`、`superseded_by` 无悬空、pending≤2 —— **60/60 通过**；终检 4 个库 **36/36 通过**：

| 库 | 条数 | 类型 | pending | JSON | id 唯一 | G 范围 | 指针悬空 |
|---|---|---|---|---|---|---|---|
| `exp`（A） | 135（123 + 12） | 14 | 0 | ✅ | ✅ | ✅ | 0 |
| `expR`（R 系列） | 131（123 + 8） | 14 | 1（R8 的 H） | ✅ | ✅ | ✅ | 0 |
| `expB`（技能） | 130 | 14 | 0 | ✅ | ✅ | ✅ | 0 |
| `expD`（P4） | 127 | 14 | 0 | ✅ | ✅ | ✅ | 0 |

说明：沙箱库的历史条（真库原有 123 条）没有 `verdict` 字段（老结构，只有 `outcome`，读时按 outcome 处理）；本轮新写的条才带 `verdict/verdictAt/decidedBy`。这不是数据损坏。

---

## 4. 真库指纹（自比，不用固定值）

| 指纹 | 开始 09:00:39 | 结束 09:12 | 一致 |
|---|---|---|---|
| `C:\Users\yh\WorkDeepSeek\.exp\exp-lib.json` SHA256 | `2499858ABF60EA3072A7D778389874B5477C2D1D097CDB4518E2F4DB2B6C2ACA`（443,540 B，mtime 2026-11-11T23:26:15） | `9669FA142956FB53352E407B99DB4E81379725A0BFDB12FFCBCE8FB2C1E12F76`（452,390 B，mtime 2026-11-12T09:04:43） | ❌ **变了** |
| `skills/` 指纹（相对路径\|大小\|mtime 的 SHA256） | `D716502698F231229CD70875890F323C7443FDB3CA5593294B7A5C807BEF5A8F`（13,176 文件 / 41,298,740 B） | 同左 | ✅ |

**谁改了真库（不是本测试）**：

- 真库 `usage.jsonl` 在窗口内有 3 条外部调用：`2026-11-12T01:04:35.791Z exp_recall`（intent=「dsh-Engram 0.13 迭代测试：冻结快照、沙箱隔离、扩展场景找 bug」）、`01:04:43.342Z exp_record`（`ex_5310f7d1c947`）、`01:04:43.440Z exp_record`（`ex_7edcb7c9722f`，即本次 5 个修复的经验）；真库条数 123→125。
- 这 2 个 id **不在**任何沙箱副本里（`real=True sandbox=False`），沙箱库复制于 09:00:39 之后（快照 123 条），A 的初始日志即「初始库：123 条」。
- 本会话所有 engine 的 `dataDir` 都在 `_tmp/rev-20261112-090037/` 下；对真库只有读（`Get-FileHash`、复制、`git status/log`）。
- 结论：真库 `exp-lib.json` 的变化来自**外部会话的合法写入**（时间戳 + usage 行 + 沙箱缺该 2 条可证），本次测试未写真库；`skills/` 指纹前后一致，说明没有技能文件被写。

---

## 5. Bug 清单

### 1.［中低］技能命中那一轮不回 `recent`：上一轮**已判定**条完全不可见
- **复现**：`probe-skill-visible.mjs`（沙箱 `expD`）：先记一条已判定经验 `ex_8fdaa6058a0e`，再 `recall('PPT 页码乱了，帮我把页码理顺')` → `mode=skill-trial, candidates=2, recent=0, hasRecentField=false`，该条不可见；同一意图的普通召回（`mode=advantage`）则 `recent=2, visible=true`。
- **A 中表现**：R10→R11 是 11 对里唯一不可见的一对（那条恰好还是 pending，靠 `pending.brief` 才被看到）。
- **根因**：`rankExperiences` 的 recent 修复只作用于普通返回路径（`result` → `slimRecall` 保留 `recent`，`kernel/token-budget.js:177`）；技能命中分支手工拼 `skillPayload`（`kernel/tools.js:337-376`），字段清单里没有 `recent`。
- **影响**：上一轮刚记的教训，如果下一轮正好命中技能（如「PPT 页码」「常规课 PPT」），在 candidates/recent 里都看不到；已判定条连 `pending.brief` 这条兜底也没有。
- **建议**：`skillPayload` 增加 `...(Array.isArray(result.recent) && result.recent.length > 0 ? { recent: result.recent.slice(0, 2) } : {})`，并补一条「技能路径可见上一轮条」的回归。

### 2.［低］技能误报守卫阈值降到 0.01 后，灵敏度接近失效（要求已满足，仅记录取舍）
- **实测相似度**（`probe-warning.mjs`，阈值 `<0.01` 才提示）：同主题 0.0514 / 0.0352 / 0.0443 → 不提示（正确）；「给花店写三句母亲节朋友圈文案」0.0152 → 不提示；「整理 Excel 销售报表并做透视表」0.0154 → 不提示；「修一下打印机驱动装不上」0.0103 → 不提示；「写一首关于秋天的短诗」0.005、「请假邮件」0.0053 → 提示。
- **结论**：用户要求的「正确 id 不误报」已达成；代价是「技能明明写错、但意图与技能描述有 1% 词面重叠」时不再提醒。若要两头都稳，建议改用技能名/触发词命中判定，而不是整体词面相似度。

### 3.（非缺陷，观察）`weak && top<0.2` 会清空同族候选
- A 第 2/6/10 轮 `candidates` 被清成 0（top 0.1681 / 0.176 / 0.1454），这 3 轮只剩 recent 2 条兜底。符合「无关任务不返回噪声候选」的口径，但「相邻轮相似度天然低」时也会一起清空，模型看到的候选会比之前少。若希望保留同族候选，可把清空条件限定在「路由回退 + 低相似度」而非只看 top。

---

## 6. 结论

- **5 项指定 bug：4 项完全修复、1 项基本修复但残留 1 处（技能命中路径无 recent）**。裸 slug 落账、同内容 attach 的无变更提交、无关任务清空噪声候选、技能误报警 4 项按期望通过；可见性从上一轮的「11 对 9 对不可见」提升到「10/11 可见」，已判定条 **7/7 全可见**。
- **其余回归全绿**：R5 hurt 打对（0.8→0.17）、R8「相关度一般」、pending 回填、技能长正文 6000 截断、P3 手改 brief、P4 三接口 + 兜底、A 每轮数据完整性 60/60、四库终检 36/36。
- **真库红线**：`skills/` 指纹前后一致；`exp-lib.json` 在窗口内被**外部会话**写入 2 条（09:04:43，usage.jsonl 与沙箱缺该 2 条可证），非本次测试写入 —— 按红线如实报告为「真库被外部改动」，不是本测试的写操作。
- 复验未改代码、未提交、未安装：全部产物在 `_tmp/rev-20261112-090037/`（`runA.mjs`、`runR.mjs`、`runB.mjs`、`runC.mjs`、`runD.mjs`、`runE.mjs`、`probe-*.mjs`、`*-results.json`、`A-rounds.json`、`summary.json`、`real-fp.{before,after}.json`、各套件 `.log`）。
