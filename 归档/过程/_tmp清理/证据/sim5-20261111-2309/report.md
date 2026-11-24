# 0.13 重建分支 · 8 轮真实交互复跑（sim5，修复后 · 子代理 A）

## 0. 口径与环境

| 项 | 值 |
|---|---|
| 被测 | `dsh-Engram-dev` 分支 `feat/0.13-rebuild` **HEAD 53b752a**（任务书指定；测试期间仓被他人推进到 `db957dd`，见 §5） |
| 怎么保证只读 | 用 `git archive 53b752a kernel` 解到沙箱 `kernel-head/`，**blob 校验与 HEAD 逐文件一致**（`store.js` = `6127877…`，`tools.js` = `1607e39…`）；仓只读，未改、未提交、未安装 |
| 沙箱 | `_tmp\sim5-20261111-2309\exp`（从真库复制 `exp-lib.json` + `skills/`，hash 与真库一致） |
| 驱动 | `buildTools((d) => d, { dataDir, autoBind: false })`，**每次工具调用一个独立 node 进程**（`call.mjs`），与真实逐次调用等价；探针用 `call-dir.mjs` 打在副本上 |
| 口径 | 回执字符数 = 回执文件 UTF-8 解码后的字符数（≈ `JSON.stringify().length`）；「目标可见」= 出现在 `candidates[].evidence[].id` 或 `recent[].id` |
| 起始库 | `total=122`（可见 113、deleted 1、superseded 8）、`types=14`、`pending=0` |
| 8 轮调用数 | 17 次（8 recall + 8 record + 1 feedback），0 次抛异常（环境撕裂读除外，见 §5） |

## 1. 8 轮结果

| 轮 | 用户话 / intent | recall：候选 / 目标可见 / weak / 字符 | record：action / id / verdict / G / dims / 字符 | feedback | 轮末 pending |
|---|---|---|---|---|---|
| 1 | 「插一页过渡页，先做出来看看」→ `给研学课 PPT 插入一页章节过渡页（单页，先出草稿）` | 3 条；top1 `ex_efb356cfc298`（插过渡页，sim 0.4253）；无目标；weak=false；**2611** | added `ex_a04e23d57555`（A）/ pending / G 0 / — / 130 | — | 1（A） |
| 2 | 「标题改成左对齐」→ `把研学课 PPT 过渡页的标题改成左对齐（单页，保留现有深色底）` | 3 条；**回填 A success（`verdicts:{ok:1}`，A→decided、G 0.8）**；top1=A（0.5468）；weak=false；2440 | added `ex_77049e648c07`（B）/ pending / G 0 / — / 130 | — | 1（B） |
| 3 | 「再来一页，走深蓝色调」→ `给研学课 PPT 再加一页过渡页（深蓝色调，与上一页同版式）` | 3 条；**断言 A 可见：命中（recent[1] + 候选 2 的 evidence）**；top1 `ex_0a6df417d666`（封面封底，0.4347）；weak=false；2481 | added `ex_bf258671842a`（C）/ pending / G 0 / — / 208（回执带 pending[B]） | — | 2（B,C） |
| 4 | 「页码乱了，第二页显示成 3」→ `给研学课 PPT 改页码（第二页页码显示成 3，应为 2）` | 3 条；**回填 C success（C→decided、G 0.8）**；top1=A（插过渡页 0.4520，非页码）；weak=false；2511 | added `ex_056fc5c9d03b`（D）/ decided / **partial G 0.3** / `[布局]` / 152 | — | **0**（B 在本次 record 的 TTL 扫描被标 skipped，`pendingReminders=3`） |
| 5 | 「不对，装饰把标题挡住了」→ `给研学课 PPT 过渡页调整装饰位置（右侧金线压住了标题，要挪开）` | 3 条；**断言 C 或 D 可见：C=候选 1（0.5803）、D=recent[0]（0.3478）**；B（已 skipped）**不在回执**；weak=false；2513 | added `ex_8b48e5f84890`（E）/ decided / **corrected G −0.8** / `[布局, 语义理解]` / 162 | **C hurt：G 0.8 → 0.17**（`changed:true`，343 字符） | 0 |
| 6 | 「导出成 PDF，字体要嵌进去」→ `把研学课课件导出成 PDF（字体必须全部嵌入）` | 3 条；**weak=true，topSimilarity 0.3276**；note「没有足够相关的历史经验…别硬套下面的候选」；**无 brief、无 consolidated**；2475 | added `ex_f00b709bc27e`（F）/ decided / **failed G −0.6** / `[交付形态]` / 154 | — | 0 |
| 7 | 「用 LibreOffice 无头再导一次」→ `用 LibreOffice 无头把研学课课件导出成 PDF（字体嵌入）` | 3 条；**断言 F 可见：命中候选 3（`ex_f00b709bc27e`，sim 0.6755，负样本补位）+ recent[0]**；top1=A（0.3559）；weak=false；2356 | added `ex_432fc8266f05`（G）/ decided / **success G 0.8** / `[交付形态]` / 154 | — | 0 |
| 8 | 「换主题：给常规课做一套 PPT，风格跟刚才不同」→ `给常规课做一套 PPT（换主题：与刚才的研学课风格不同）` | 3 条；top1 `ex_0a6df417d666`（研学课封面封底，**0.3944**）、#2 0.347、#3 负控 0.3904；**weak 字段缺失，note 仍是「按…排序」→ 断言未通过**；brief + consolidated 仍在；2540 | added `ex_6bb7691d1743`（H）/ pending / G 0 / — / 130 | — | 1（H） |

8 轮回执全部可 `JSON.parse`；**8 轮内单次回执最大 2611 字符**（R1 recall），远低于 10,000；record 最大 208（R3，含 pending 提醒）；feedback 343。

### 最终账本（8 轮结束时）

| id | 轮 | verdict | outcome | G | dims |
|---|---|---|---|---|---|
| A `ex_a04e23d57555` | 1→2 回填 | decided(model) | success | 0.8 | — |
| B `ex_77049e648c07` | 2 | **skipped(auto-ttl)** | unknown | 0 | — |
| C `ex_bf258671842a` | 3→4 回填 | decided(model) | success | **0.17**（feedback 后；GOutcome 0.8） | — |
| D `ex_056fc5c9d03b` | 4 | decided(model) | partial | 0.3 | 布局 |
| E `ex_8b48e5f84890` | 5 | decided(model) | corrected | −0.8 | 布局 / 语义理解 |
| F `ex_f00b709bc27e` | 6 | decided(model) | failed | −0.6 | 交付形态 |
| G `ex_432fc8266f05` | 7 | decided(model) | success | 0.8 | 交付形态 |
| H `ex_6bb7691d1743` | 8 | **pending →（收尾探针 6 次 recall 扫描后）skipped(auto-ttl)** | unknown | 0 | — |

库（8 轮末）：`total=130`、可见 `121`（113 旧 + 8 新）、deleted 1、superseded 8、retired 0、pending 1（H）；`121+1+8=130` 对得上。
收尾探针跑完后：pending 0（H 因 `pendingReminders=3` 被 auto-ttl），skipped=[B,H]，其余不变。**H 的 skipped 是我收尾探针造成的，不是 8 轮行为**（记录值以 R8 回执 `verdict=pending` 为准）。

## 2. 任务书 6 项修复逐条验证

| 修复项 | 结果 | 证据 |
|---|---|---|
| 弱相关阈值 0.40；默认召回 3 条 | **部分生效** | 8 轮 `candidates.length` 均为 3；`tools.js:249/287` 文档与实现都是 3（上一轮 B3 已修）。R6 用 0.40 正确判 weak（0.3276）。**但 R8 仍不判 weak**，见 B2 |
| weak 时不再给 brief / consolidated | **普通路径通过** | R6 回执无 `brief`、无 `consolidated`；R7（weak=false）两者都在。**技能路径仍带 brief**，见 B3 |
| recent 不出现 TTL skipped 条 | **通过** | B 在 R4 record 被 `auto-ttl` 标 skipped；R5/R6/R7/R8 四份回执的 `recent` 均无 `ex_77049e648c07`（机械校验：skipped 条的 `verdictAt` 晚于回执 mtime 才算违规，`problems=[]`） |
| 技能分支：候选不相关要带 weak、note 缩短；detail:true 返回全量 | **基本通过，两处残留** | 探针（intent=`制作研学基地 PPT 模板（…研学实践基地，换一套新风格）`）→ `mode=skill-trial, weak=true, topSimilarity=0.3049, note` 追加「经验候选都不够相关…别当参考。」，note 95 字符（旧版 200+）；`detail:true` 候选 2→3 条。**残留 1**：weak 时 `brief` 仍在（B3）；**残留 2**：`detail:true + limit:8` 仍只给 3 条（`tools.js:301-303` 硬 `slice(0,3)`），非技能路径同参数给 8 条（B4） |
| 非法 outcome 明确抛错 | **通过** | `outcome:"完美"` / `"SUCCESS"` → 退出码 3，`__error` 明确列出枚举；副本库 `total` 不变（未落库）。`store.js:779`（outcome）、`783`（expectedOutcome）、`1422`（verdicts 路径） |
| 写操作有目录锁；单进程内无写失败 | **通过** | ① 4 个进程并发 record：130→134，4 个新 id 全部在库、无 `.lock` 残留；② 单进程内连续两次 record：134→136、无锁残留（`heldLocks` 重入）；③ 8 轮 8 次 record 0 失败 |

## 3. 与上一轮（sim4-0130 / HEAD 2030cb8）对比

| 轮 | 上一轮 recall | 本轮 recall | 变化 |
|---|---|---|---|
| 1 | 2 条 / 1946 | 3 条 / 2611 | 默认 3 条生效，回执 +34% |
| 2 | 2 / 1775 | 3 / 2440 | 同上 |
| 3 | 2 / 2030 | 3 / 2481 | 同上 |
| 4 | 2 / 1865 | 3 / 2511 | 同上 |
| 5 | 2 / 2029 | 3 / 2513 | 同上；feedback 仍 343、G 0.8→0.17 一致 |
| 6 | 2 / 2033，weak=true | 3 / 2475，weak=true | **new：weak 无 brief / 无 consolidated**（上一轮 B1 修复） |
| 7 | 2 / 1678，F 命中候选 2 | 3 / 2356，F 命中候选 3 + recent | 断言仍通过 |
| 8 | 2 / 1868，weak=false → **未通过** | 3 / 2540，weak=false → **仍未通过** | **R8 断言现在不通过**；阈值 0.35→0.40 没救回来，原因见 B2 |

其他对比：

| 上一轮问题 | 本轮状态 |
|---|---|
| B1 weak 时 brief 仍下结论 | **普通路径已修**；技能路径仍存在（降级为本轮 B3） |
| B2 R8 不 weak / 不提示 | **未修**（本轮 B2，根因定位到 topSimilarity 取全量候选，不只是阈值） |
| B3 `limit` 文档写 4、实现 2 | **已修**（文档与实现均 3） |
| B4 `rankBlend` 注释与默认相反 | **仍在**（`store.js:1632` 注释「默认关闭」 vs `tools.js:288` `config.rankBlend !== false` → 默认 true；R1–R8 note 全是「相似度×0.6 + Â×0.4」） |
| B5 skipped 条仍出现在召回里 | **recent 已排除**；**候选池仍包含 skipped**（并直接导致本轮 B2） |

## 4. Bug / 异常清单

### B1（中，环境）开发仓在测试期间被并发修改，R7 撞到撕裂读
- 现象：2026-11-11 23:12:52 `kernel/store.js` 被外部进程改写（`git status` = `M kernel/store.js`），下一次 node 进程读到半截文件：`SyntaxError: Unexpected token 'catch'`（`kernel/store.js:301`），R7 record 未执行（第一遍 8 轮作废）。
- 处置：未改仓；改用 `git archive 53b752a kernel` 冻结快照重跑全部 8 轮（blob 与 HEAD 一致）。
- 影响：第一遍 R1–R6 的数值与冻结快照重跑**逐项一致**（如 R1 recall 2611、R2 2440、R3 2481），说明前半段用的就是 53b752a 行为；但结论只以冻结快照那一遍为准。
- 后续：收尾时 HEAD 已变成 `db957dd`（新增「readStore 重试/rename 抛错/锁 60s」提交），工作树还有 `M package.json`、`?? kernel/tests/store-safety.test.mjs`。**被测版本必须锁定 commit，不能测工作树。**

### B2（中）R8 断言仍未通过：weak 用「全量候选」的相似度，而回执只展示 3 条
- 复现：`exp_recall({intent:"给常规课做一套 PPT（换主题：与刚才的研学课风格不同）"})` → 回执 3 条候选，最高 `mean_similarity=0.3944`（#2 0.347、#3 0.3904，全部 <0.40），但 **`weak` 字段缺失**、`note` 仍是「按…排序」、`brief`/`consolidated` 照给。
- 根因（两层）：
  1. `kernel/store.js:1611-1613`：`topSimilarity` 取**排序后全量 candidates**（R8 时 15 条）的最大值，`weak = topSimilarity < 0.4`；而回执在 `kernel/store.js:1644` 才 `candidates.slice(0, effectiveK=3)`。全量里 `ex_77049e648c07`（B）=**0.4462**、`ex_bf258671842a`（C）=**0.4211**，都 ≥0.40；它们在混排里排到第 13/11 位，一条都没进回执（回执 3 条最高 0.3944）。
  2. `kernel/store.js:1350-1357` `visibleExperiences` 只排除 deleted/superseded/retired，**不排除 `verdict=skipped`**；B 早在 R4 就被 auto-ttl 标 skipped，仍作为候选参与排序并贡献 0.4462（recent 已排除它，候选没有）。
- 断言原文：「weak 或 note 明说没有足够相关」→ 两条都不成立。**R8 断言现在不通过**。
- 修复建议（最小改动）：`weak` 用 `truncated`（真正展示的那几条）算；候选池排除 `verdict==='skipped'`（与 recent 口径一致）；note 里的「最高相似度」也用展示条的最大值。
- 同类旁证：R6 的 note 写「最高相似度 0.3276」，但回执里最高只有 0.2749——同一处「报的是没展示的候选」。

### B3（低）技能分支 weak 时仍给 `brief`，与 note「别当参考」自相矛盾
- 复现：`exp_recall({intent:"制作研学基地 PPT 模板（人工智能科创教育研学实践基地，换一套新风格）"})` → `mode=skill-trial, weak=true, topSimilarity=0.3049`，note 说「经验候选都不够相关…别当参考」，同一回执 `brief="【簇】PPT / 课件（17 条…）做法：母版页深拷贝…"`。
- 文件：`kernel/tools.js:329`（`brief: result.brief` 无条件带），对照普通路径 `kernel/store.js:1472` 已改成 `if (!weak)`。
- 影响：技能模式下 weak 提示被「做法」压过，和上一轮 B1 是同一类诚实性问题，只是残留在这条分支。

### B4（低）技能分支 `detail:true` 不是全量
- 复现：`exp_recall({intent:"制作研学基地 PPT 模板（…）", detail:true, limit:8})` → `candidates=3`；同一参数走普通路径（R8 intent）→ `candidates=8`。
- 文件：`kernel/tools.js:301-303`：`args.detail === true ? (result.candidates || []).slice(0, 3)`，`recallLimit` 在技能分支被忽略。
- 影响：`limit` 与 `detail` 在技能模式下同时失效，模型想「看全」时看不到第 4 条以后。

### B5（低）技能命中回执 32,205 字符：单次 recall 远超 10,000 阈值
- 复现：上述技能 intent，瘦身档回执 **32,205** 字符（`skill.body` 28,037 字符，`yanxue-base-ppt-maker` 这个技能正文本身很长）；`detail:true` 版 33,647。
- 位置：`kernel/tools.js:310-339`（skillPayload 直接塞完整 `body`，无长度上限/摘要）。
- 说明：8 轮本身最大 2611，未触发；但真实使用里只要命中长技能就是一次 3 万字符回执，与 0.13「回执瘦身」目标相反。建议 body 超阈值时截断并给 `files`/路径让模型按需读。

### B6（低，观察）「常规课做一套 PPT」选不中专门的常规课技能；而「用 ppt-master 做研学课 PPT」反而命中它
- 复现：`matchSkill(skills, "给常规课做一套 PPT（换主题…）", {requireConfident:false, minSimilarity:0.18})` → `null`（`changguike-ppt-maker` 与 `yanxue-base-ppt-maker` 分数接近，被歧义保护丢弃，`kernel/skills.js:1239-1247`）；`"用 ppt-master 做一份研学课 PPT"` → 命中 `changguike-ppt-maker`（matchedTerms `["ppt","一份","学课","研学"]`）。
- 影响：最该用「常规课技能」的请求拿不到它；反过来错配时靠 `match.matchedTerms` 自查可发现。不计入本轮断言，记为观察。

### B7（低，观察）R4 页码任务的 top1 仍是「插过渡页」
- 复现：R4 recall → top1 `ex_a04e23d57555`（插过渡页，0.4520），页码类经验此时尚未入库（D 本轮才记）；与上一轮同现象。
- 说明：属检索质量而非崩溃；记录待后续「页码」专项样本积累后再看。

## 5. 真库 hash 与仓状态

```
测前  C:\Users\yh\WorkDeepSeek\.exp\exp-lib.json
      F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6  (435,870 B)
测后  F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6  (435,870 B)
```

- 真库全程只读，未写；`skills/` 只复制未改。
- 开发仓：我未改、未提交、未安装；但**测试期间被他人改动**：23:12 `M kernel/store.js` → 收尾时 HEAD `53b752a → db957dd`、`M package.json`、`?? kernel/tests/store-safety.test.mjs`。

## 6. 结论

**有 bug（1 项断言未通过 + 4 项残留/异常，其中 2 项为环境问题）。**

- 6 项修复里 **4 项实质通过**：weak 无 brief/consolidated（普通路径）、recent 排除 skipped、非法 outcome 明确拒绝、目录锁（4 并发 + 单进程重入均无写失败/无丢更新）；默认 3 条文档与实现对齐。
- **R8 断言仍不通过**：不是阈值不够大，而是 `weak` 用全量候选算（含未展示的 0.4462），回执里 3 条全 <0.40 却没有任何提示；skipped 条仍在候选池里贡献相似度。
- 技能分支两处残留：weak 时还带 brief；`detail:true` 上限 3 条。另有长技能正文导致 32k 字符回执。
- 环境：开发仓在测试窗口内被改动并推进了 HEAD，**本次结论只对 commit 53b752a 有效**（`db957dd` 的 weak 逻辑未变，仍适用）。

## 7. 复现材料

```
_tmp\sim5-20261111-2309\
  call.mjs / call-dir.mjs           # 单次工具调用驱动（冻结快照 / 指定 dataDir）
  summary.mjs / verify.mjs          # 回执摘要 / 机械校验（problems=[]）
  kernel-head\kernel\*.js           # git archive 53b752a（blob 与 HEAD 一致）
  exp\exp-lib.json                  # 沙箱库（8 轮 + 收尾探针后的最终态）
  exp-final-state-after-probes.json
  exp-attempt1\  logs-attempt1-torn\ # 第一遍（撞上开发仓并发改写）的证据
  logs\rN-recall|record|feedback.args.json / .out.json
  logs\probe-*                      # 修复项探针（技能分支 / 非法 outcome / 并发锁 / detail）
  logs\verify.out.txt               # problems=[]
```

单次复现：`node call.mjs exp_recall logs\r8-recall.args.json logs\out.json`（dataDir 固定为 `.\exp`，代码来自 `.\kernel-head`）。
