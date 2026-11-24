# 0.13.0 行为模拟（第 3 轮）：7 轮真实交互验收报告

- 跑的时间：2026-11-11 22:10 前后（Asia/Shanghai）
- 开发仓：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`（`feat/token-budget-0.13.0`，HEAD=`7fdc7e8`），**我没改一行**（跑完后出现的外部 WIP 见 §7）
- 沙箱库：`_tmp\sim3-0130\exp\exp-lib.json`（真库副本，所有写入只落这里）
- 调用方式：`buildTools((d)=>d, { dataDir: 沙箱, autoBind:false })` + `tool.execute(args)`，真读库、真写库
- 脚本：`_tmp\sim3-0130\run-7.mjs`；原始回执 `logs\r*.json`；每轮快照 `logs\store-r*.json`；汇总 `logs\summary.json`

## 0. 结论先说

- 6 条断言 **全部 PASS**（0 失败）：R2 回填 R1、R3 召回 A、R4 回填 C、R5 召回到当轮那条、R5 hurt 打在它上面且 G 下降、R7 召回到 F。
- 但「能用」只到「看得见」这一层：**最相关的那条被排到最后一位**（相似度预留保住了名额，没保住位置），这是本轮最值得记的问题（见 §5 问题 1）。
- 真库 hash 前后一致，未被碰。
- **一个必须知道的旁证**：我的模拟跑完（22:09:29）之后，开发仓工作树在 22:11 起被外部改脏（`M kernel/store.js`，不是我的操作），改的正是我标的问题 1（删掉相似度预留、改 0.6×相似度+0.4×Â 混排）。本报告量的是 HEAD `7fdc7e8`；若那份 WIP 是最终实现，需在提交后重跑。详见 §7。

## 1. 逐轮意图补全（每轮 recall 前都补成「对象+任务+约束」）

| 轮 | 用户原话（省略句） | 实际传的 intent |
|---|---|---|
| R1 | 给研学课 PPT 插一页过渡页，先做出来看看。 | 给研学课 PPT 插一页过渡页（插在既有课件中间，先出成品看效果） |
| R2 | 嗯，可以。接着把这一页标题改成左对齐。 | 给研学课 PPT 把过渡页标题改成左对齐（上一版已确认可用，只动对齐不动版式） |
| R3 | 再来一页，这次走深蓝色调。 | 给研学课 PPT 再插一页过渡页（这次走深蓝色调） |
| R4 | 页码乱了，第二页显示成 3。 | 给研学课 PPT 改页码（第二页页码显示成 3，要按实际页序重排） |
| R5 | 不对，我要的不是这样的，这个装饰把标题挡住了。 | 给研学课 PPT 过渡页装饰位置（顶部装饰挡住标题，需要挪开） |
| R6 | 算了，把这份课件导出成 PDF，字体要嵌进去。 | 把研学课 PPT 导出成 PDF（字体要嵌进去） |
| R7 | 用 LibreOffice 无头模式再导一次，检查字体嵌入。 | 把研学课 PPT 用 LibreOffice 无头模式导出成 PDF（并检查字体是否嵌入） |

limit 口径：仅 R5 传 `limit:5`，其余 6 轮不传。

## 2. 逐轮结果

### 2.1 召回侧

| 轮 | recall 条数（候选/证据） | 目标 id | 目标是否命中 | 命中位置 | recall 字符 | 轮末可见条数 |
|---|---|---|---|---|---|---|
| R1 | 4 / 4 | 无（本轮之前还没记） | — | — | 2812 | 114 |
| R2 | 4 / 4 | 无（回填轮） | — | — | 2588 | 115 |
| R3 | 4 / 4 | A=`ex_5bde1d0315da` | **命中** | 第 4/4 条候选 | 2156 | 116 |
| R4 | 4 / 4 | 无（回填轮） | — | — | 2663 | 117 |
| R5 | **5** / 5 | C=`ex_82db2830ac9a`（D 未召回） | **命中** | 第 4/5 条候选 | 2740 | 118 |
| R6 | 4 / 4 | 无（失败轮之前） | — | — | 2045 | 119 |
| R7 | 4 / 4 | F=`ex_3fd51fadce92` | **命中** | 第 4/4 条候选 | 2370 | 120 |

补充事实（不是断言，是实读值）：
- R5 evidence 顺序：`ex_efb356cfc298`、`ex_0a6df417d666`、`ex_b0af9d9a0bde`、**`ex_82db2830ac9a`(C)**、`ex_5bde1d0315da`(A)。D=`ex_52c74db47822` 既不在候选也不在证据里。
- R3 evidence 顺序：`ex_efb356cfc298`、`ex_0a6df417d666`、`ex_f9520cc6c875`(B)、**`ex_5bde1d0315da`(A)** —— 顺带也把 R2 的 B 捞上来了。
- R7 evidence 顺序：`ex_b0af9d9a0bde`、`ex_f9520cc6c875`(B)、`ex_16fd20606dae`、**`ex_3fd51fadce92`(F, G=-0.6)**。
- 每轮 `mode` 都是 `advantage`，`route.name` 都是 `PPT / 课件`。

### 2.2 记录侧

| 轮 | record id | action | verdict → outcome | dimensions | record 字符 | superseded / retired |
|---|---|---|---|---|---|---|
| R1 | A=`ex_5bde1d0315da` | 克隆相邻页底子新建过渡页：居中大标题＋副标题，顶部加装饰横条，页码沿用原锚点 | `pending` → `unknown`（未传 outcome） | — | 202 | null / — |
| R2 | B=`ex_f9520cc6c875` | 标题文本框左对齐并留 0.5 英寸左内边距，缩字号一档避免换行 | `decided` → `success` | — | 204 | null / — |
| R3 | C=`ex_82db2830ac9a` | 新建深蓝底过渡页：居中标题＋右侧装饰圆＋顶部装饰条 | `pending` → `unknown`（未传 outcome） | — | 202 | null / — |
| R4 | D=`ex_52c74db47822` | 按实际页序重算页码：修正第二页页脚域偏移 +1，并同步母版页码占位 | `decided` → `partial` | `["布局","编号"]` | 249 | null / — |
| R5 | E=`ex_04bed9ec859e` | 把顶部装饰条移到标题下方、装饰圆缩到 20% 并右移，标题上方留 0.3 英寸空白 | `decided` → `corrected` | `["布局","语义理解"]` | 234 | null / — |
| R6 | F=`ex_3fd51fadce92` | 老法：用 WPS/PowerPoint COM 直接另存为 PDF（不挂字体目录、不查嵌入） | `decided` → `failed` | — | 204 | null / — |
| R7 | G=`ex_fd8eadb8f4d8` | soffice --headless --convert-to pdf 转 PDF，把字体目录挂进 fontconfig，再用 pdffonts 复检每条字体 emb=yes | `decided` → `success` | — | 204 | null / — |

回填（pending → decided）两条，两条都成功：

| 回填轮 | 被回填 | 走的通道 | 回执 | 库里字段 |
|---|---|---|---|---|
| R2 | A | `exp_recall({..., verdicts:[{id:A,outcome:'success'}]})` | `verdicts:{ok:1}` | `verdict=decided`, `outcome=success`, `G=0.8` |
| R4 | C | `exp_record({..., verdicts:[{id:C,outcome:'success'}]})` | `verdicts:{ok:1}` | `verdict=decided`, `outcome=success`，随后 R5 hurt 到 `G=0.17` |

### 2.3 feedback（仅 R5）

| 轮 | id | result | G 前 | G 后 | 回执字符 |
|---|---|---|---|---|---|
| R5 | C=`ex_82db2830ac9a` | hurt | 0.8 | **0.17** | 343 |

回执原文：`G 0.8 → 0.17（EMA η=0.35）：下次召回按新回报排序；outcome 仍记的是首次结果。`

### 2.4 每轮轮末库状态（快照见 `logs\store-r{1..7}.json`）

| 轮末 | 总条数 | 可见 | pending 数 | pending id | 带 dimensions 的条数 |
|---|---|---|---|---|---|
| R1 | 123 | 114 | 1 | `ex_5bde1d0315da` | 0 |
| R2 | 124 | 115 | 0 | — | 0 |
| R3 | 125 | 116 | 1 | `ex_82db2830ac9a` | 0 |
| R4 | 126 | 117 | 0 | — | 1 |
| R5 | 127 | 118 | 0 | — | 2 |
| R6 | 128 | 119 | 0 | — | 2 |
| R7 | 129 | 120 | 0 | — | 2 |

## 3. 断言结果（脚本里硬断言，未改动）

| # | 断言 | 结果 | 证据 |
|---|---|---|---|
| 1 | R2 回填 R1：A 转 decided/success 且回执 `verdicts.ok=1` | **PASS** | `receipt.verdicts={"ok":1}`；`row.verdict=decided row.outcome=success` |
| 2 | R3 召回到 R1 的 A | **PASS** | `A=ex_5bde1d0315da` ∈ evidence（第 4 条），chars=2156 |
| 3 | R4 回填 R3：C 转 decided/success | **PASS** | `receipt.verdicts={"ok":1}`；`row.verdict=decided` |
| 4 | R5 召回到当轮那条（C 或 D） | **PASS** | `C=ex_82db2830ac9a hit=true`；`D=ex_52c74db47822 hit=false`；5 候选，chars=2740 |
| 5 | R5 hurt 打在当轮那条且 G 下降 | **PASS** | `target=ex_82db2830ac9a`，`G_before=0.8 → G_after=0.17`（回执与库内一致） |
| 6 | R7 召回到 R6 的失败条 F | **PASS** | `F=ex_3fd51fadce92` ∈ evidence（第 4 条），chars=2370 |

`checks: 6 pass / 0 fail`（退出码 0）。

## 4. 六个问题

**1）R2 是否回填了 R1？R3 是否召回了 R1（A）？R7 是否召回了 R6（F）？**
三条都是「是」。
- R2 回填 R1：A=`ex_5bde1d0315da` 回填后 `verdict=decided`、`outcome=success`、`G=0.8`；回执 `verdicts={ok:1}`。
- R3 召回 R1：A 在 R3 evidence 第 4 条（R3 同时召回了 B=`ex_f9520cc6c875`）。
- R7 召回 R6：F=`ex_3fd51fadce92` 在 R7 evidence 第 4 条，带着 `G=-0.6 / outcome=failed` 当反例出现。

**2）R5 的 hurt 是否打在当轮那条（C 或 D）？G 从多少到多少？**
打在 C=`ex_82db2830ac9a`（深蓝过渡页那条，正是「装饰挡住标题」的产物），G `0.8 → 0.17`（η=0.35，`0.8 + 0.35×(-1-0.8)`）。回执自报值与库内读回值一致（都是 0.17）。
注意：D=`ex_52c74db47822` 在这轮既没进候选也没进证据，所以「C 或 D」是靠 C 命中的；按 prompt 规则「对本轮召回里与当轮产物对应的那条 hurt」，打的是 C，没有退而求其次。

**3）dimensions 在召回/回执里能看到吗？结束时有几条带 dimensions？**
都能看到，但**只有被召回时才看得到**：
- 回执侧：R4 的 record 回执带 `dimensions:["布局","编号"]`，R5 的 record 回执带 `dimensions:["布局","语义理解"]`。
- 召回侧：R6 的 evidence 里两条都在，`ex_04bed9ec859e` → `dims=["布局","语义理解"]`、`ex_52c74db47822` → `dims=["布局","编号"]`（该轮问的是导出 PDF，属于「被不相关意图捞到」才看见）。
- 场景结束时：129 条里 **2 条**带 dimensions，就是本轮新记的 D、E；开跑前的真库 0 条（R1 快照 `withDimensions=0`）。

**4）7 轮里有没有「记了但取不到」的情况？**
没有。逐条核对：A→R3 命中；B→R3/R7 命中；C→R5 命中；D、E→R6 命中；F→R7 命中；G 是最后一轮才记的，之后没有召回，**天然没有取的机会**（不算取不到）。
唯一要说明的细节：D、E 只在 R6（意图「导出 PDF」）里被捞到，R5 问「装饰位置」时 D 没进 5 条候选——不是取不到，是那一轮没被排进来。

**5）新旧交替：第 7 轮成功后，第 6 轮失败条是取代、退休还是并存？**
**并存**。字段实读（`logs\store-r7.json`）：

| 字段 | F=`ex_3fd51fadce92`（老法失败） | G=`ex_fd8eadb8f4d8`（新法成功） |
|---|---|---|
| `outcome` / `G` | `failed` / `-0.6` | `success` / `0.8` |
| `verdict` / `hits` | `decided` / 1 | `decided` / 1 |
| `superseded_by` | `null` | — |
| `supersedes` | — | 无该字段 |
| `retired_at` / `retired_reason` | 无该字段 | 无该字段 |
| `deleted_at` | `null` | `null` |
| `history` | `[]`（空） | 无 |

原因在代码里是两条硬条件，两条都不满足：
- 取代（`store.js:906-911`）要求**两边都是正回报**：`reward >= 0`（G 为 success，满足）**且** `(Number(item.G)||0) >= 0`（F 的 G=-0.6，**不满足**）→ 不取代。
- 退休（`store.js:805-821`）要求 `actionKeyOf(item.action) === actionKeyOf(action)`（`store.js:493` 是整串小写全等）：F 的 action 是「老法：WPS COM 另存…」，G 的是「soffice --headless…」→ 不相等 → F 不退休。
- 结果：同一 intent 下「老法失败」与「新法成功」并列可见。这是刻意的负样本保留（注释在 `store.js:901-903`），但和「换做法成功要产生新旧交替」的验收口径不一致，见 §5 问题 3。

**6）字符总量与单次 >2,000 的轮次（只记录，不作为通过条件）**

| 轮 | recall | record | feedback | 轮合计 |
|---|---|---|---|---|
| R1 | 2812 | 202 | — | **3014** |
| R2 | 2588 | 204 | — | **2792** |
| R3 | 2156 | 202 | — | **2358** |
| R4 | 2663 | 249 | — | **2912** |
| R5 | 2740 | 234 | 343 | **3317** |
| R6 | 2045 | 204 | — | **2249** |
| R7 | 2370 | 204 | — | **2574** |
| 合计 | 17374 | 1499 | 343 | **19216** |

- 单次 >2,000 的：**全部 7 轮**（2249–3317），记录项。
- 结构：recall 占 90.4%（17374/19216）；单轮 recall 里候选表占大头（R7：候选 1845 / 总 2370，brief 122 + note 46 + consolidated 73 + induction 69 = 310）。record 回执稳定在 202–249 字符，feedback 343。

## 5. 残余问题（file:line）

> 仓：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`，HEAD=`7fdc7e8`。

1. **相似度预留保住了名额，没保住位置——最相关的那条被排到最后一位。**
   `kernel/store.js:1524`（`truncated = candidates.slice(0, effectiveK)`）把顺序定死在排序结果上，`kernel/store.js:1528-1543` 的 `mustHave` 只是从末尾往前找可替换的槽位塞进去，**不把被塞进去的候选往前挪**。
   实测：R7 里最像当前任务的 F（sim 0.5995）排在 4/4，top1 是 sim 0.2335 的「日期数字改生动」；R3 里 A（sim 0.503，全场最高）排 4/4；R5 里 C（sim 0.6076，全场最高）排 4/5。
   影响：断言「在 evidence 里」通过了，但模型从上往下读，先读到的是 3 条不相干的，反例在最后一条。第 2 轮修复的「新条被饿死」变成了「新条能上桌但坐末席」。

2. **召回永远给满 4 条，没有「库里没有相近经验」的判据。**
   `kernel/retrieval.js:48`（`RECALL_MIN_SIMILARITY = 0.12`）阈值极低，`kernel/store.js:1400-1403` 对 pool 全量排名后按 `effectiveK` 截断，只有 `neighbors.length === 0` 才会出「没有相似度 ≥ … 的历史经验」（`kernel/store.js:1511`）。
   实测：R6「导出 PDF（嵌入字体）」4 条候选相似度 0.2532 / 0.3140 / 0.2579 / 0.3212，**没有一条与导出 PDF 有关**（封面封底、插过渡页、装饰位置、改页码），`note` 仍是「按 JitRL 优势排序（极差 1.8）」。R7 的 top1 sim 只有 0.2335。
   影响：模型会把不相关的 top1 当「上次的做法」照做；「库里没这条」这件事只能靠人看 similarity 自己判断。

3. **失败条不会被同任务的成功做法取代或退休，新旧只能并存。**
   `kernel/store.js:909-911`（取代要求 `reward >= 0 && item.G >= 0`，失败条 G<0 直接出局）、`kernel/store.js:813`（退休要求 `actionKeyOf` 全等，换做法必然不等）。
   实测：F=`ex_3fd51fadce92` 在 R7 成功后仍 `superseded_by=null`、无 `retired_at`，G=`ex_fd8eadb8f4d8` 也无 `supersedes`。
   影响：同一 intent 下老法失败与新法成功长期并列；`kernel/store.js:901-903` 的注释明确说这是为了保住负样本，但和「换做法成功→新旧交替」的验收口径没对齐，行为模拟里无法用字段区分「哪条是当前做法」。

4. **pending 回执把 outcome 写成 `"unknown"`，读起来像「记成失败了」。**
   `kernel/store.js:697`（`const outcome = hasOutcome ? rawOutcome : 'unknown'`）+ `kernel/tools.js:189-195`（回执原样带 `outcome`）。
   实测：R1/R3 的 record 回执是 `{"action":"added","verdict":"pending","outcome":"unknown"}`。verdict 已说明是 pending，但 `outcome:"unknown"` 与「失败/未知」同词根，容易误导模型（尤其它还同时带 `G` 之外的排序语义）。

5. **瘦身档丢了 `advantage_spread` / `degenerate:false`，但 `mode` 仍显示 `advantage`。**
   `kernel/token-budget.js:155`（只在 `degenerate === true` 时带 `degenerate`）、`kernel/token-budget.js:148-179`（从不带 `advantage_spread`）。
   实测：7 轮 payload 里 `degenerate` 与 `advantage_spread` **全部缺失**，`mode` 全是 `advantage`；极差 1.8 只能从 `note` 的中文里读。要看结构化字段必须传 `detail:true`。

6. **记录项（不是失败）：单轮字符全部 >2,000。** 7 轮 2249–3317，recall 占 90.4%。候选表是主因（R7 一条 1845/2370）。

7. **本次脚本自身的措辞瑕疵（如实记）**：G 的 note 我写了「同一 intent 下这条取代了 COM 另存的老法」，但字段实读是**并存**（见问题 3 / 第 5 问）。note 是自由文本，可以写与生命周期字段相反的话，报告以字段为准。

## 6. 真库 hash 前后

| 时点 | 文件 | SHA256 | LastWriteTime |
|---|---|---|---|
| 测前 | `C:\Users\yh\WorkDeepSeek\.exp\exp-lib.json` | `F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6` | 2026-11-11 17:32:51 |
| 测后 | 同上 | `F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6` | 2026-11-11 17:32:51 |

一致，且 mtime 未变（跑测在 22:10 之后），真库零写入。

## 7. 开发仓状态异常（不是本次模拟造成的，但必须披露）

我**没有**改开发仓：全程只有 `git branch/log/status/diff/show` 与 `node` 的 import，沙箱写入只落在 `_tmp\sim3-0130\exp\`（`exp-lib.json` + `usage.jsonl`）。但跑完后复查发现工作树变脏了：

| 时点 | 事实 |
|---|---|
| 22:07–22:09:29 | 我的 7 轮模拟跑完（沙箱 `exp-lib.json` mtime = 22:09:29） |
| 22:11:07 | `kernel/store.js` mtime 变更 —— **在我跑完之后**，`git status` 出现 `M kernel/store.js` |
| 22:11:41 | 同一文件再次被改（mtime 又变），diff 内容与 22:11:07 时已不同 |

diff 内容是一段我从未写过的 WIP：22:11:07 时是给 `mustHave` 加「最近一条 / 负样本」第三、第四预留（`picks`）；22:11:41 时改成**直接删掉 `mustHave` 预留、改用 `0.6×相似度 + 0.4×rank_score` 混排**（`kernel/store.js`，`rankExperiences` 内），并把 `note` 文案改成「按「相似度×0.6 + Â×0.4」排序」。当前工作副本 SHA256=`77ABA87B9158A839AC3FF1A6A46870052CB22608DD7EDF3FDCDA441BB7F15D2B`。

这直接决定本报告的口径：
- 我的 7 轮数字量的是 **HEAD `7fdc7e8` 的代码**（`git show HEAD:kernel/store.js` 里该处仍是 `return bySimilarity.slice(0, 2)`，与我运行时读到的磁盘内容一致）。
- 工作树里那份 WIP 恰好就是冲着我标的「问题 1（最相关的排最后）」去的。**若那份 WIP 才是本轮要验的实现，本报告数字需在它提交后重跑**（`node run-7.mjs`，先把沙箱恢复成真库副本）。
- 我没有 commit、没有安装、没有重启、没有 stash/checkout，工作树的脏改动不是我的操作。

## 8. 产物清单

| 文件 | 内容 |
|---|---|
| `_tmp\sim3-0130\run-7.mjs` | 7 轮脚本（含 6 条断言） |
| `_tmp\sim3-0130\logs\r{1..7}-recall.json` | 每轮召回原始回执 |
| `_tmp\sim3-0130\logs\r{1..7}-record.json` | 每轮记录原始回执（R5 另有 `r5-feedback.json`） |
| `_tmp\sim3-0130\logs\store-r{1..7}.json` | 每轮轮末库快照 |
| `_tmp\sim3-0130\logs\summary.json` | 汇总（含 checks 与 final 盘点） |
| `_tmp\sim3-0130\exp\exp-lib.json` | 沙箱库（129 条，被写过；真库不含这些） |
