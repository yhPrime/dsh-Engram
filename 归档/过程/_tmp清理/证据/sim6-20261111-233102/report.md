# 0.13 重建分支 · 8 轮真实交互复验（sim6 · commit `813718b`）

## 0. 口径与环境

| 项 | 值 |
|---|---|
| 被测 | `dsh-Engram-dev` commit **813718b**（`fix(0.13): 技能路径修复…；weak 改用展示条、skipped 不入召回、技能 brief/detail/正文上限`） |
| 冻结方式 | `git -C dsh-Engram-dev archive 813718b` → `_tmp\sim6-20261111-233102\frozenB\`，`import './frozenB/kernel/tools.js'`；**blob 逐文件校验**：`store.js 2ba971051c / tools.js 2b65b992e9 / skills.js 5b5513c76d / retrieval.js 3e300e8764 / token-budget.js 7bdf9d3e37 / kernel.js 26c3ce68f3 / package.json 3471ba93b7` 与 `813718b:<path>` **全 same=True**；工作树 clean、HEAD `813718b`，未改、未提交、未安装 |
| 沙箱 | `exp2`（8 轮，从真库复制 `exp-lib.json` + 整个 `skills/`）、`exp3`（干净库隔离探针）；起始 `exp2` 库 SHA256 与真库一致 |
| 驱动 | `sim8b.mjs`：`buildTools((d)=>d,{dataDir,autoBind:false})`，逐调用 `execute()`（每次调用都 readStore→writeStore，与逐次调用等价）；中文参数走 JSON 文件，不进 shell 命令行 |
| 口径 | 回执字符数 = `JSON.stringify(receipt).length`；「目标可见」= `candidates[].evidence[].id` ∪ `recent[].id` |
| 起始库 | `total=123`、`types=14`、`deleted 1 / superseded 8`、`pending 0`；`skills/` 13176 文件 / 41,298,740 B |
| 8 轮调用 | 17 次（8 recall + 8 record + 1 feedback），**0 次抛异常、0 次非 JSON**；轮末 8 份快照全部 `JSON.parse` 通过、`dupIds=0` |

> 披露 1（我的操作失误）：第一次跑时我用 `node --input-type=module -e "import('./sim8.mjs')"` 做「语法预检」，它真的执行了整轮，随后又正式跑了一遍 —— 第一遍的 `exp` 库被写两遍（记录被「就地更新」）。**全部结论改用干净副本 `exp2` 重跑一遍**，`exp` 的数据不用于结论。
> 披露 2：任务书写的真库固定 hash 是 `F65D9D2F…27A6`，但**本会话开始实测就是 `2499858A…C2CA`（123 条）**，说明场景书写完之后真库已被推进。我按任务要求改为「自记测前值、测后对比」（见 §5）。

## 1. 8 轮结果

| 轮 | 用户话 → 实际 intent | recall：候选 / 目标可见 / weak / brief·cons / 字符 | record：action / id / verdict / G / dims / 字符 | feedback | 轮末 pending（总条数） |
|---|---|---|---|---|---|
| 1 | 「给研学课 PPT 插一页过渡页，先做出来看看」 | 3 条；无目标（A 尚无）；weak=false；brief+cons 有；**2571**；top1 sim 0.5051 | added `ex_b8d6858a19fc`（A）/ **pending** / G 0 / `[布局]` / 150 | — | **1（A）**，124 |
| 2 | 「接着把标题改成左对齐」（回填 A） | 3 条；**A 可见**；`verdicts:{ok:1}`，A→decided/success/G 0.8；weak=false；brief+cons；2371 | added `ex_cf010af500c5`（B）/ decided / 0.8 / — / 132 | — | 0，125 |
| 3 | 「再来一页，走深蓝色调」（intent 补全） | 3 条；**断言 A 可见：命中候选**；recent=[B,A]；weak=false；brief 有 / cons 无；2194 | added `ex_048c4214895e`（C）/ **pending** / G 0 / `[布局]` / 150 | — | **1（C）**，126 |
| 4 | 「页码乱了，第二页显示成 3」（回填 C） | **mode=skill-trial**（`ai-base-tools/pptx-page-number`，body 4006 未截断）；2 条；C→decided/success/0.8；weak=false；brief 有 / note「下方候选可参考」；**6176** | added `ex_6aa3387c6d06`（D）/ decided / **0.3 partial** / `[布局]` / 152 | — | 0，127 |
| 5 | 「不对，装饰把标题挡住了」 | 3 条；**断言 C、D 均可见**（C 候选、D recent[0]）；weak=false；brief 有；1764 | added `ex_86a86b7f7fd1`（E）/ decided / **−0.8 corrected** / `[布局, 语义理解]` / 162 | **hurt D：G 0.3 → −0.155**（`changed:true`，347 字符） | 0，128 |
| 6 | 「导出成 PDF，字体要嵌进去」 | 3 条；**weak=true，topSim 0.3001**；note「没有足够相关的历史经验（最高相似度 0.3001）…别硬套下面的候选」；**无 brief、无 cons**；2182 | added `ex_6d2a40485340`（F）/ decided / **−0.6 failed** / `[交付形态]` / 154 | — | 0，129 |
| 7 | 「用 LibreOffice 无头再导一次」 | 3 条；**断言 F 可见**（候选 3，负样本补位）+ recent；weak=false（展示集含 0.5688）；brief+cons；1812 | added `ex_b4a32cd476b5`（G）/ decided / **0.8 success** / `[交付形态]` / 154 | — | 0，130 |
| 8 | 「换主题：给常规课做一套 PPT，风格跟刚才不同」 | 3 条，sims `[0.3942, **0.4488**, 0.3814]`；**weak=false（断言 FAIL）**；brief+cons **仍给**；2136 | added `ex_74a5be4dc30a`（H）/ **pending** / G 0 / — / 130 | — | **1（H）**，131 |

补充：R5 按任务书「与当轮产物对应的那条」口径另跑一次 hurt 打在 **C**：`G 0.8 → 0.17`（`logs2/r5-feedback-C.json`）；两条路径都证明 `hurt` 能精确打中当轮条、G 在 `[-1,1]` 内且确实改变。

断言台账（`logs2/rounds.json`）：**9 PASS / 1 FAIL**。

| 断言 | 结果 | 证据 |
|---|---|---|
| R3 断言 A 可见 | PASS | A 在候选 evidence 里 |
| R5 断言 C 或 D 可见 | PASS | C=true、D=true |
| R5 hurt 打中当轮条 | PASS | 目标 id = 当轮命中 id |
| R5 G ∈ [-1,1] 且改变 | PASS | 0.3 → −0.155 |
| R7 断言 F 可见 | PASS | 候选 3 + recent |
| R8 weak 或 note 明说不够相关 | **FAIL** | weak=false、note 是「按…排序」，见 §4 A1 |
| R8 weak 时无 brief / 无 cons | 空转 PASS | weak=false，这两条断言不成立（如实标注） |
| R8 默认 ≤3 条 | PASS | 3 条 |

## 2. 5 项修复逐条核验

| # | 修复点 | 结论 | 证据 |
|---|---|---|---|
| 1 | weak 按**实际展示的候选**算（0.40） | **机制 PASS；R8 场景断言 FAIL** | ①同一意图 `给常规课做一套 PPT…换主题`：`limit=1` → 展示 1 条 sim 0.3942 → **weak=true / topSim 0.3942 / 无 brief·cons**；`limit=3` → 展示含 0.8371 → weak=false。同一意图两种极限，只有「按展示集算」才会这样。②**干净库 `exp3` 上原样跑 R8 intent**：3 条 sims `[0.3942, 0.347, 0.324]` → **weak=true（0.3942）**、note 明说、无 brief/cons；`limit=5` 也 weak=true（0.3942）。③8 轮流内 R8 → weak=false，因为**本轮 R3 自己记的「过渡页深蓝主色」把展示最高相似度顶到 0.4488**。代码位置 `kernel/store.js:1664-1666`（`shownSimilarity` 取自 `truncated`） |
| 2 | TTL 标 skipped 的条不再进候选（也不进 recent） | **PASS** | H（`ex_74a5be4dc30a`）在后续第 4 次提醒时被 `auto-ttl` 标 skipped（`pendingReminders=3`，`history: verdict-skipped/ttl`）；之后 recall 的 `candidates[].evidence[].id` 与 `recent[].id` **均无该 id**，但行仍在库、`verdict=skipped`。`kernel/store.js:1483`（候选池过滤）、`1690`（recent 过滤） |
| 3 | 默认 3 条；weak 时 brief / consolidated 消失 | **PASS** | 8 轮 `candidates.length` 均 ≤3（R4 只 2 条：簇内池不足，非截断错误）；R6 weak=true → 回执无 `brief`、无 `consolidated`；不相关意图（Excel 透视 sim 0.3778、天气 sim 0.1425）同样 weak=true 且无 brief/cons；`limit=1` 亦同。`kernel/store.js:1501`（`if (!weak)`）、`1720`（`!weak` 才算 consolidated）、`kernel/token-budget.js:157` |
| 4 | 技能分支：weak 不给 brief；`detail:true` 按 limit；正文 >12000 截断 | **PASS** | ①**流内真命中**：R4 `mode=skill-trial`、`pptx-page-number`、body 4006 未截断、展示 sim 0.5326 → weak=false → brief 有、note「下方候选可参考」（方向正确）。②弱候选命中：`理顺 PPT 页码，第二页页码错了` → `skill-trial, weak=true, brief=false, cons=false`，note 追加「经验候选都不够相关（最高相似度低），别当参考」。③养熟后 `mode=skill`：body 28037 → 回执正文 **12040** 字符 + `bodyTruncated:true, bodyChars:28037`。④`detail:true` 候选数 = limit：default 2 / detail 3 / detail+limit5 5 / detail+limit1 1。`kernel/tools.js:302-304, 310, 321-323, 335-345` |
| 5 | 每轮记录 recall/record/feedback/轮末 | **PASS** | §1 表 + `logs2/rounds.json`（逐轮候选、sim、id、字符数、verdict、dims、pending、库总条数与可解析性） |

附加健康检查：8 轮 `record` 全部 `action=added`（8 条新 id，无一条被误合并）；库末 `total=131`（123+8）、`pending 0`（探针后）、`skipped [H]`、`deleted 1 / superseded 8 / visible 122`、`dupIds=0`；`pending` 全程 ≤1（上限 2 未触碰）；`record` 回执最大 162 字符。

## 3. 与上一轮（sim5 · commit `53b752a`）的差异

| 项 | sim5（53b752a） | 本轮 sim6（813718b） |
|---|---|---|
| 起始库 | 122 条（可见 113） | **123 条**（可见 114，deleted 1 / superseded 8）——库被前序会话推进，故场景书里的固定 hash 已不适用 |
| weak 口径 | 用**全量候选**（未展示的 0.4462 也算）→ 干净库上 R8 也会 false | 用**展示集**；干净库 R8 → **weak=true（0.3942）**、无 brief/cons |
| skipped 与候选 | skipped 条仍在候选池并贡献相似度 | 候选池 + recent 均排除 skipped（H 验证） |
| R4 | 3 条 / 2511 字符，未命中技能 | **首次在流内命中技能分支**（`pptx-page-number`）/ **6176** 字符（含 body 4006） |
| R5 feedback | C hurt 0.8→0.17 | 流内打 D 0.3→−0.155；对 C 补录仍 0.8→0.17 |
| R6 weak 回执 | 2475 | 2182（弱候选、无 brief/cons） |
| R7 F 可见 | 候选 3 + recent | 候选 3 + recent（一致） |
| R8 流内 | weak=false（全量池 0.4462 未展示所致） | weak=false（**展示集自身含 0.4488** 所致）→ 仍 FAIL，但**根因已不是同一个**，见 A1 |
| 技能分支 weak 带 brief | 有（sim5 B3） | **已修**（weak=true → brief=false） |
| 技能 `detail:true` 上限 | 硬 3 条（sim5 B4） | 按 limit（1/3/5 验证） |
| 技能回执膨胀 | 32,205 字符 | **15,276** 字符（正文 12k 上限）；8 轮内最大 6,176 |

## 4. Bug / 异常清单

### A1（中，场景断言未通过 · 阈值临界，非代码回归）R8 流内未标 weak
- 复现：`exp2` 跑完 R1–R8 后，`exp_recall({intent:"给常规课做一套 PPT，风格和刚才研学课那套不同（换主题）"})` → 3 条候选 `mean_similarity=[0.3942, 0.4488, 0.3814]`，`weak` 字段缺失、`note` 仍「按「相似度×0.6 + Â×0.4」排序…」、`brief` 与 `consolidated` 照给。
- 关键归因：**同一条意图在干净库（exp3）上是 PASS**（`weak=true, topSim 0.3942`）。流内失败是因为本轮 R3 记的「过渡页深蓝主色：#1F3A93 标题条 + #0B1F3A 深底」与「换主题/风格不同」词面重叠到 **0.4488**，只比阈值高 0.0488。该条就主题/配色而言**算部分相关**，代码判「不弱」可以自圆其说。
- 代码：`kernel/store.js:1666`（`weak = truncated.length > 0 && shownSimilarity < 0.4`）。
- 待决策（二选一，不是改代码凑通过）：①阈值提到 ~0.46 并重建标定集；②承认「主题/配色类」0.45 算相关，把 R8 场景断言改为「若给了候选，候选须与主题相关」。
- 影响：只影响「换主题」这类同域换皮任务的相关性提示强度，不影响候选排序与 id 可见性。

### A2（低）技能分支默认档回执 15,276 字符，超任务书 10,000 阈值
- 复现：`exp_recall({intent:"给研学课 PPT 插一页过渡页（研学基地）"})`，技能 `ai-base-tools/yanxue-base-ppt-maker` 养熟后 → `chars=15276`（`detail` 版 16,397，`detail+limit5` 18,009）。8 轮内未触发（最大 R4 6,176）。
- 位置：`kernel/tools.js:321-323`（body 截到 12k）＋ `kernel/tools.js:326-345`（`skillPayload` 原样带 12k 正文）。
- 建议：12k→4–6k，或默认只给「摘要 + files 路径」，要全文再 `readSkill`。

### A3（低，观感，非回归）技能命中词含无意义片段
- 复现：R4 回执 `skill.match.matchedTerms = ["ppt","改页","码错","页码"]`——「码错」是从「页码错」切出来的碎片，会干扰模型自查相关性。
- 位置：`kernel/skills.js:1241-1244`（`units.filter(unit => text.includes(unit))`，无最小长度/停用片段过滤）。
- 影响：自查提示略吵，不影响命中与排序。

### A4（低，观察）R4 页码任务的 top1 仍不是页码
- 复现：R4 recall top1 =「过渡页标题左对齐（sim 0.5326）」，#2「母版页深拷贝（0.4122）」；页码经验当时尚未入库（D 本轮才记），与 sim5 的 B7 同现象。
- 说明：检索质量/样本量问题，不计入断言。

### A5（信息，非 bug）`record` 回执里的 `pending` 不含刚记的这条
- 现象：R1/R3/R8 的 record 回执 `pending` 为空，但库内确有一条新 pending；新条 id 在回执 `id` + `verdict:"pending"` 里，回填（R2/R4）全部成功。
- 位置：`kernel/tools.js:127-128` 有注释「待判定队列在写入本条之前取：刚记的这条不算「提醒过一次」，下一轮才出现」——**设计如此**，不算 bug，仅提示读回执时别只看 `pending`。

### 环境异常（与被测代码无关）
- `git archive` 的 tar 用 Windows `bsdtar` 解包在中文文件名上失败（`docs/独立化-计划书.md: Invalid empty pathname`），改用 Python `tarfile` 逐条写文件解决。
- `_tmp` 目录被沙箱挂 `Everyone:(CI)(DENY)(DC)` ACL，**不能删子项**：沙箱只能新建目录、不能原地清理（因此每次重跑用新目录 `exp2/exp3`）。

## 5. 真库 hash 与 skills 指纹（前后对比，均为我自记）

```
                        测前                                              测后
exp-lib.json SHA256     2499858ABF60EA3072A7D778389874B5477C2D1D097CDB4518E2F4DB2B6C2ACA   同前（未变）
exp-lib.json 大小        443,540 B                                         443,540 B
skills/ 指纹 (SHA256)    7E6D3C9C779F9C4D7359433597363E12D857D6DB50FC49DBD4C1E58986752D5F   同前（未变）
skills/ 文件数           13,176                                           13,176
skills/ 总字节           41,298,740 B                                     41,298,740 B
```

- 指纹算法：`子路径|字节数|文件SHA256` 逐文件按路径排序拼接后再 SHA256（清单 `skills-fp-pre.txt`）。
- 真库全程只读（`Copy-Item` 复制到沙箱），**测前=测后**；`skills/` 只复制未改。
- 注意：任务书给的固定值 `F65D9D2F…27A6` 是上一轮（sim5）时的库；本次开始实测即为 `2499858A…`（123 条），故按「自记前后值」判定，未采用固定值。

## 6. 结论

**有 1 项场景断言未通过；5 项修复中 4 项实质通过，1 项「干净库通过、流内因库内容不通过」。**

- 修复 2/3/4 **确定通过**：TTL skipped 不再进候选与 recent；默认 3 条 + weak 时 brief/consolidated 消失（普通路径与技能路径都验到）；技能分支 weak 无 brief、`detail` 按 limit、正文 >12000 截断（28037→12040）。
- 修复 1 **机制通过**：weak 现在确实按「实际展示的候选」算（同一意图 limit=1/3 得到 true/false；干净库 R8 正确 weak=true + note 明说 + 无 brief/cons）。**但 8 轮流内 R8 断言 FAIL**——本轮 R3 自记的「过渡页深蓝主色」把展示最高相似度顶到 0.4488，只比 0.40 高 0.0488。这是阈值标定 vs 库内容的问题，需你拍板（提阈值 or 接受 0.45 算相关），我没有改任何代码或断言去凑通过。
- 数据健康：8 轮回执全部可解析、无字段缺失/类型错误、无重复 id、无悬空 id、pending 全程 ≤1、G 全部在 `[-1,1]`、库文件 8 个快照均可 `JSON.parse`。
- 仅一处回执超预算：技能分支默认档 15,276 字符（A2），8 轮本身未超。

## 7. 复现材料

```
_tmp\sim6-20261111-233102\
  frozenB\                     git archive 813718b 解包（blob 已逐文件校验）
  exp2\                        8 轮沙箱（最终态：total 131、pending 0、skipped [H]）
  exp3\                        干净库（R8 隔离探针）
  sim8b.mjs                    8 轮驱动（每轮 recall→回填→record，落 rounds.json）
  probe3.mjs                   weak-by-displayed / 不相关意图 / 技能分支 / TTL skipped
  probe-clean-r8.mjs           干净库 R8（weak=true 0.3942）
  probe-r5-c.mjs               R5 按 C 口径 hurt（0.8→0.17）
  probe-skills.mjs             技能清单与 body 长度
  logs2\rounds.json            §1 全部数值 + 断言
  logs2\r1..r8-*.json          逐轮回执原文
  logs2\probes.json            补充探针原始结果
  logs2\state-after-1..8.json  每轮末库快照
  hash-pre.txt / hash-post.txt 真库与 skills 指纹
```

单次复现：把 `frozenB` 换成 `git archive 813718b` 的解包目录，`node sim8b.mjs exp2`。
