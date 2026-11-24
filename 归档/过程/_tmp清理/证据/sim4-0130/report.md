# 0.13 重建分支 · 8 轮真实交互验收报告（子代理 A）

- 被测：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`，分支 `feat/0.13-rebuild`，HEAD `2030cb8`（只读，全程未改、未提交；收尾 `git status --porcelain` 为 0 行）
- 真库（只读）：`C:\Users\yh\WorkDeepSeek\.exp`，测前/测后 SHA256 均为 `F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6`，`Length=435870`
- 沙箱：`C:\Users\yh\WorkDeepSeek\插件\_tmp\sim4-0130\exp\exp-lib.json`（另复制了 `skills/`，让技能账本可读），所有读写只在这份
- 驱动：`buildTools((d) => d, { dataDir: 沙箱, autoBind: false })`，每次工具调用单独一个 node 进程（`call.mjs`），与真实助手逐次调用等价；脚本与日志同目录，快照 `state-after-1..8.json`
- 口径：回执字符数 = `JSON.stringify(receipt).length`；目标 id「可见」= 出现在 `candidates[].evidence[].id` 或 `recent[].id`；断言一条未改
- 起始库：`experiences=122`（可见 113；1 删除、8 取代）、`types=14`、`pending=0`

## 一、8 轮结果

| 轮 | 用户话 / 补全后的 intent | recall（候选/目标可见/weak/字符） | record（action/id/verdict/G/dims/字符） | feedback | 轮末 total / pending |
|---|---|---|---|---|---|
| 1 | 「插一页过渡页，先做出来看看」→ `给研学课 PPT 插入一页章节过渡页（单页，先出草稿）` | 2 条；top1 `ex_efb356cfc298`（整页克隆底子插过渡页，sim 0.4253）；无目标；weak=false；1946 | added `ex_02b14bc31214`（=A）pending / G 0 / — / 130 | — | 123 / 1（A） |
| 2 | 「标题改成左对齐」→ `把研学课 PPT 过渡页的标题改成左对齐（单页，保留现有深色底）` | 2 条；**回填 A success（`verdicts:{ok:1}`，A 变 decided、G 0.8）**；top1 = A（sim 0.5468）；1775 | added `ex_3a75ec4d5494`（=B）pending / G 0 / — / 130 | — | 124 / 1（B） |
| 3 | 「再来一页，走深蓝色调」→ `给研学课 PPT 再加一页过渡页（深蓝色调，与上一页同版式）` | 2 条；**断言 A 可见：命中（recent[1]，sim 0.5068）**；top1 `ex_0a6df417d666`（封面封底，sim 0.4347）；weak=false；2030 | added `ex_6a576a5949db`（=C）pending / G 0 / — / 208（回执带 pending[B]） | — | 125 / 2（B,C） |
| 4 | 「页码乱了，第二页显示成 3」→ `给研学课 PPT 改页码（第二页页码显示成 3，应为 2）` | 2 条；**回填 C success（`verdicts:{ok:1}`，C 变 decided、G 0.8）**；top1 仍是 `ex_02b14bc31214`（插过渡页，sim 0.4520，非页码）；weak=false；1865 | added `ex_161dba171021`（=D）decided / **partial G 0.3** / `[布局]` / 152 | — | 126 / **0**（B 被 TTL 标 skipped，见观察 5） |
| 5 | 「不对，装饰把标题挡住了」→ `给研学课 PPT 过渡页调整装饰位置（右侧金线压住了标题，要挪开）` | 2 条；**断言 C 或 D 可见：C 命中（recent[1]，sim 0.4907）、D 亦在 recent（0.3478）**；top1 `ex_efb356cfc298`（sim 0.4245）；weak=false；2029 | added `ex_046fb281d1e4`（=E）decided / **corrected G −0.8** / `[布局, 语义理解]` / 162 | **C hurt：G 0.8 → 0.17**（`changed:true`，343 字符） | 127 / 0 |
| 6 | 「导出成 PDF，字体要嵌进去」→ `把研学课课件导出成 PDF（字体必须全部嵌入）` | 2 条；**weak=true，topSimilarity 0.3276，note 明说「没有足够相关的历史经验…别硬套下面的候选」**；top1 `ex_b0af9d9a0bde`（sim 0.2749）；2033 | added `ex_266f249d4781`（=F）decided / **failed G −0.6** / `[交付形态]` / 154 | — | 128 / 0 |
| 7 | 「用 LibreOffice 无头再导一次」→ `用 LibreOffice 无头把研学课课件导出成 PDF（字体嵌入）` | 2 条；**断言 F 可见：命中候选 #2**（`ex_266f249d4781`，sim 0.6755，G −0.6，负样本补位）；top1 A（0.3559）；weak=false；1678 | added `ex_68976926203f`（=G）decided / **success G 0.8** / `[交付形态]` / 154 | — | 129 / 0 |
| 8 | 「换主题：给常规课做一套 PPT，风格跟刚才不同」→ `给常规课做一套 PPT（换主题：与刚才的研学课风格不同）` | 2 条；top1 `ex_0a6df417d666`（研学课封面封底，sim 0.3944）、#2 负控 `ex_046fb281d1e4`（0.3904）；**weak=false，note 未提示不相关 → 断言未通过**；1868 | added `ex_572c8a85606b`（=H）pending / G 0 / — / 130 | — | 130 / 1（H） |

8 轮共 17 次工具调用（8 recall + 8 record + 1 feedback），0 次抛异常，回执全部可 `JSON.parse`。

### 最终账本

| id | 轮 | verdict | outcome | G | dimensions |
|---|---|---|---|---|---|
| A `ex_02b14bc31214` | 1→2 回填 | decided | success | 0.8 | — |
| B `ex_3a75ec4d5494` | 2 | **skipped**（auto-TTL） | unknown | 0 | — |
| C `ex_6a576a5949db` | 3→4 回填 | decided | success | **0.17**（feedback 后） | — |
| D `ex_161dba171021` | 4 | decided | partial | 0.3 | 布局 |
| E `ex_046fb281d1e4` | 5 | decided | corrected | −0.8 | 布局 / 语义理解 |
| F `ex_266f249d4781` | 6 | decided | failed | −0.6 | 交付形态 |
| G `ex_68976926203f` | 7 | decided | success | 0.8 | 交付形态 |
| H `ex_572c8a85606b` | 8 | pending | unknown | 0 | — |

最终库：`total=130`、`visible=121`（113 旧 + 8 新）、`deleted=1`、`superseded=8`、`retired=0`、`pending=1`、`types=14`、`bytes=461468`；`121+1+8=130` 对得上。

## 二、Bug 监测清单逐项核对

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 异常 / 非 JSON / 字段缺失或类型不对 | **通过** | 17 份回执全 JSON；`record.id` 均非空字符串、`G` 均有限数字、`recall.candidates` 均数组、`evidence[].id` 均字符串；`verify.mjs:problems=[]` |
| 2 | pending 泄漏 / TTL / 超 2 | **通过**（附观察 5） | A、C 回填当次即 decided（回执 `verdicts.ok=1`，库里 `pendingReminders` 停止）；pending 峰值 2（R3）；B 在第 4 次扫描时 `reminders=4>ttl 3` 被标 skipped，非泄漏 |
| 3 | id 一致性 / 悬空 id | **通过** | 回填/反馈 id 全部命中库内条目；`duplicateIds=[]`；`superseded_by/supersedes` 指针无悬空；回执里的每个 id 当轮均可见 |
| 4 | G 计算 | **通过** | outcome 表逐一对上：success 0.8 / partial 0.3 / failed −0.6 / corrected −0.8；hurt EMA 0.8→0.17 = 0.8+0.35×(−1−0.8)；8 份快照 `gOutOfRange=[]`；反馈回执 `G_after` 与库里一致 |
| 5 | 数据完整性 | **通过** | 8 份快照均能 parse；无重复 id；无 deleted/superseded/retired 条被当可见；`visible+deleted+superseded=total` |
| 6 | 回执膨胀 >10,000 字符 | **通过** | 最大 2033（R6 recall），其次 2030（R3）、2029（R5）；record 最大 208、feedback 343 |
| 7 | 与真实使用相悖 | **不通过** | R8 未 weak 也未提示（见 B2）；R4 页码任务 top1 是"插过渡页"；R6 weak 时 `brief` 仍以"做法：…"下结论（见 B1）。"当轮那条不可见"未发生（R3/R5/R7 全命中）；"hurt 打不中当轮条"未发生（C 被正确打中） |

## 三、Bug 清单

### B1（中低）weak 回执自相矛盾：`brief` 仍以「做法：…」给结论，`note` 却说别硬套
- 复现：R6 `exp_recall({intent:"把研学课课件导出成 PDF（字体必须全部嵌入）"})`。回执 `weak:true, topSimilarity:0.3276, note:"没有足够相关的历史经验…别硬套下面的候选"`，但同一份回执 `brief` 是 `【簇】PPT / 课件（14 条｜成功 11｜失败 2） 做法：诊断出「只有日期数字、没有人和现场」后…`，还附了 `consolidated:"候选规则（8 条：正 6/负 1）…"`。模型若读 summary 会照"做法"执行，与 weak 契约相反。
- 文件：`kernel/store.js:1369-1373`（`attach()` 无条件 `buildBrief`）、`kernel/cluster.js:238-250`（brief 直接取 `candidates[0].action` 作"做法"，不看 weak/note）、`kernel/store.js:1590-1593`（consolidated 用全部候选，同样不看 weak）。
- 影响：弱相关时"简报"比"提示"更抢眼，正是本轮要求验证的诚实性问题。

### B2（低）R8 断言未通过：同域意图没触发 weak，也没在 note 里提示
- 复现：R8 `exp_recall({intent:"给常规课做一套 PPT（换主题：与刚才的研学课风格不同）"})` → `candidates=2`，top1 为研学课封面封底（mean_similarity **0.3944**），#2 是研学课过渡页装饰的负控条（0.3904）；`weak` 字段缺失，`note` 仍写"按「相似度×0.6 + Â×0.4」排序"。库内另有更贴题的常规课条目 `ex_16fd20606dae`（sim 0.3604），limit=2 下没进回执。
- 断言：按任务书应 `weak:true` 或 note 明说没有足够相关 → **两条都不成立**。
- 文件：`kernel/store.js:1512`（`const weak = … topSimilarity < 0.35`），阈值被"研学课/PPT/课件/课"这类同域词面顶穿。
- 对照（附加验证，在库副本上跑，未污染 8 轮状态）：真·零重叠意图「把一段英文合同翻译成中文并整理术语表」→ `weak:true, topSimilarity 0.148`，note 正常；说明机制本身诚实，缺陷只在"同域词面重叠 + 0.35 硬门槛"这一带。
- 影响：换课型/换风格这类"同域但结论不同"的请求，会拿到上一套课型的做法且没有任何提示。

### B3（低）召回接口文档写「默认 4」，实现默认 2
- 复现：8 轮全部不传 `limit`，实际每次 `candidates.length=2`。
- 文件：`kernel/tools.js:246` 的 `limit` 参数描述「返回几条候选做法，默认 4」；`kernel/tools.js:283` 实际 `… || Number(config.recallLimitDefault) || 2`。
- 影响：模型按文档理解回执规模，和 0.13「默认瘦身 limit=2」的现状不符；文档需跟实现对齐。

### B4（低）注释与默认值相反：混排默认是开着的
- 文件：`kernel/store.js:1531` 注释「0.13 重建：排序混排默认关闭（先保持 0.12 的 Â 排序手感），按需打开」；`kernel/tools.js:284` 传 `rankBlend: config.rankBlend !== false` → 默认 `true`（R1–R8 的 note 也都是"相似度×0.6 + Â×0.4"）。
- 影响：不改变本轮结果，但会让维护者按注释误判排序路径。

### B5（观察，低）被 auto-TTL 标 `skipped` 的 pending 仍以 `outcome=unknown / G=0` 出现在召回里
- 复现：B（`ex_3a75ec4d5494`，R2 记录时用户已说"可以"，但 R4 只按剧本回填了 C）在第 4 次扫描时 `reminders=4>ttl 3` → `verdict=skipped, decidedBy=auto-ttl`；R6 recall 的 `recent` 里仍能看到它（outcome unknown、G 0），与"中性未验证"条无法从回执区分。
- 文件：`kernel/store.js:1275-1295`（TTL 标 skipped）、`kernel/store.js:1252-1258`（`visibleExperiences` 只看 deleted/superseded/retired，不看 `verdict=skipped`）。
- 定性：插件行为符合设计（TTL 生效），但"已放弃判定"的条与"从没判过"的条在回执里同形；且本例暴露真实使用中的漏回填（用户已认可的 B 20 分钟后变成 skipped）。**不计为本轮功能 bug，记为观察。**

## 四、未覆盖项（如实说明）

- 「同一条重记后 G 与 outcome 表是否一致」：8 轮触发 8 次 `exp_record`，全为 `added`，没有走到 `updated`/`superseded` 路径（actionKey 都不同），该项本轮未测到；`superseded` 计数全程恒为 8（全为历史条）。
- `pending` 真正超过 2 条的排队（第 3 条是否永不提醒）本轮未触发，pending 峰值为 2。

## 五、结论

**有 bug。**

- 核心链路（pending 回填与 TTL、id 一致性、G 计算与反馈 EMA、库完整性与可见性、回执瘦身）**8 轮全部正常**，回执最大 2033 字符，pending 从未超 2，真库 SHA256 前后一致。
- 1 项任务书断言未通过：R8 应 `weak` 或 note 提示"没有足够相关"，实际两者皆无（B2）。
- 3 项实现/文档不一致需修：weak 时 brief 仍下结论（B1，优先级最高）、limit 默认值文档错（B3）、rankBlend 注释与默认相反（B4）；B5 记为观察。

## 六、复现材料

```
_tmp\sim4-0130\
  call.mjs / check.mjs / verify.mjs / probe-unrelated.mjs / probe-sim.mjs
  exp\exp-lib.json            # 沙箱库（最终态）
  state-after-1..8.json       # 每轮末快照
  logs\rN-recall|record|feedback.args.json / .out.json
  logs\verify.out.json        # 机械校验结果（problems=[]）
  logs\probe-unrelated.out.txt# 弱相关诚实性附加验证
```

单次复现：`node call.mjs exp_recall logs\r8-recall.args.json logs\out.json`（`dataDir` 固定为 `.\exp`）。
