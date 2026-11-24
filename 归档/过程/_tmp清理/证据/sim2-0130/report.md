# 0.13.0 行为复核（修复后）：取用 / 更新 / 否定落点

> 真实执行：`buildTools((d)=>d,{dataDir:沙箱, autoBind:false})`，4 轮会话全部真调 `exp_recall` / `exp_record` / `exp_feedback`，真读真写沙箱库。
> 断言 22 条：**17 PASS / 5 FAIL**（失败如实保留，未改断言）。失败 2 条来自同一根因：**新记的条排不进候选**。

## 0. 一句话结论

- **修好了**：显式 `limit` 不再被簇内截到 4（`R3 limit:6` → 真返回 6 条）；`dimensions` 进了召回 evidence；未分类条进了簇内池（`store.js:1384`）。
- **没修好**：**「刚才那条」还是召不回**。不是相似度不够（A 0.5464、B 0.7603、C 0.5865，全过 0.12 门槛），也不是 limit 被截（4/6/8 都按显式值返回），而是**排序**——`rank_score = advantage × confidence` 让 G=1 的成熟条永远压住 G=0 的新条：A 在 limit:4 排第 5、B 在 limit:6 排第 7、C 在 limit:2 排第 9/12。
- **新发现**：`exp_record` 回执**不回显 `dimensions`**（库里写进去了，回执 `dimensions=undefined`）。

## 1. 环境与「代码被钉住」的说明（必须读）

| 项 | 值 |
|---|---|
| 被测代码 | `git archive 05fa571` 导出到 `_tmp/sim2-0130/repo-05fa571`（HEAD 全量快照，与工作树解耦） |
| 分支 / HEAD | `feat/token-budget-0.13.0` / `05fa571` |
| 沙箱库 | `_tmp/sim2-0130/exp/exp-lib.json`（从真库复制，sha256 与真库逐字节相同） |
| 真库 | `C:\Users\yh\WorkDeepSeek\.exp\exp-lib.json` 435,870 B / 122 条 / 14 类型，只读 |

**期间发生的环境事件**：第一遍跑到 R3 时（21:56:53），开发仓工作树被**另一个并发进程/会话**改脏（HEAD 未变）：

```
 M kernel/tools.js        recall 默认 limit 2→4；工具描述「默认 2」→「默认 4」「改稿给 5~6」
 M kernel/token-budget.js CUT_NOTE 80→200；额外 evidence 由 1 条补到最多 4 条
 M kernel/store.js        hint 瘦身软上限 118→360
 M ui/shell.js / package.json / kernel/tests/recall-budget.test.mjs
 ?? kernel/tests/usability.test.mjs（新增）
```

所以第一遍 R1/R2 跑在 HEAD 代码上、R3/R4 跑在脏树上，**不能混着报**。处理：
1. 第一遍产物封存进 `mixed-runtime/`（仅留证，不用于结论）；
2. 用 `git archive 05fa571` 把 HEAD 钉住，**4 轮从头重跑** → 本文所有数字都来自这一遍（`repo-05fa571` + 全新沙箱）；
3. 另把当时脏树复制成 `repo-dirty`（117 文件）**同样跑 4 轮做对照**：**5 条 FAIL 的位置与结论完全一致**，唯一差别是「默认 limit 4」让 R4 默认回执变 4 条（仍不含 C）。对照日志在 `dirty/`。

## 2. 四轮表（全部为真实回执）

### 2.1 recall

| 轮 | intent（按规则补全后的） | limit | 候选条数 | 目标 id 在候选里 | 回执字符数 |
|---|---|---|---|---|---|
| R1 | `给研学课 PPT 插一页过渡页（先做出来看看）` | 未传（默认 2） | 2 | —（本条尚未记录） | 1,341 |
| R2 | `给研学课 PPT 再插一页（深蓝色调）` | **4** | 4 | **A `ex_44afa7b1a725` 不在**（第 5 位被截掉） | 2,383 |
| R3 | `给研学课 PPT 过渡页装饰位置（挡住标题）` | **6** | 6 | **B `ex_73bf97d73619` 不在**（第 7 位被截掉） | 3,217 |
| R3-b（复核） | 同 R3 | 6 | 6 | A 在（第 5 位）、D 在（第 6 位，带 dimensions） | 3,095 |
| R4 | `给研学课 PPT 插页` | 未传（默认 2） | 2 | **C `ex_2986978d8c0b` 不在** | 1,368 |
| R4-b（复核） | 同 R4 | **8** | 8 | **C 在（第 6 位）** | 4,029 |

路由：6 次召回全部 `route=PPT / 课件, routeFallback=false`（score 0.4729 / 0.4557 / 0.3888 / 0.3917 / 0.6482 / 0.6482），全部 `mode=advantage`。

### 2.2 record / feedback

| 轮 | 调用 | 回执关键字段 | 字符数 |
|---|---|---|---|
| R1 | `exp_record`（不传 outcome） | `action=added id=ex_44afa7b1a725 verdict=pending outcome=unknown G=0 typeName=PPT / 课件 count=114` | 202 |
| R2 | `exp_record`（回填 A + 记 B） | `id=ex_73bf97d73619 verdict=pending G=0 typeName=PPT / 课件 count=115 verdicts={"ok":1}`；回填后 `A.verdict=decided A.outcome=success A.G=0.8` | 222 |
| R3 | `exp_feedback(id=B, hurt)` | `id=ex_73bf97d73619 result=hurt G_before=0 G_after=-0.35 changed=true`（`feedback.hurt=1`，`feedbackCovered=5`） | 341 |
| R3 | `exp_record`（corrected + 回填 B） | `id=ex_aa1ca8c9bd0a verdict=decided outcome=corrected G=-0.8 typeName=PPT / 课件 verdicts={"ok":1}`；**`dimensions=undefined`（回执缺字段）** | 227 |
| R4 | `exp_record` C0（自然路由） | `id=ex_37d36d3e8a59 verdict=pending G=0 **typeName=未分类**`（自然 fallback 就落了未分类） | 125 |
| R4 | `exp_record` C（强制未分类） | `id=ex_2986978d8c0b verdict=pending G=0 typeName=未分类 count=118` | 196 |

B 最终状态（R3 回填 + hurt 叠加）：`B.G=-0.87 B.outcome=corrected B.GSource=feedback B.dimensions=["布局","语义理解"] B.feedback={"helped":0,"hurt":1,"neutral":0,...}`。

### 2.3 轮末库快照

| 轮末 | 总条数 | 可见 | pending | 未分类 | 类型数 |
|---|---|---|---|---|---|
| 测前 | 122 | 114 | 0 | 0 | 14 |
| R1 后 | 123 | 115 | 1 | 0 | 14 |
| R2 后 | 124 | 116 | 1 | 0 | 14 |
| R3 后 | 125 | 117 | 0 | 0 | 14 |
| R4 后 | 127 | 119 | 2 | 2 | 14 |

## 3. 六个问题的答案（贴真实输出）

**Q1：R2 的 A 被召回了吗？R3 的 B 被召回了吗？**

- **R2 当次：没有。** `limit:4` 实际返回的是这 4 条（回执原值）：

  | 位次 | id | sim | G | advantage |
  |---|---|---|---|---|
  | 1 | `ex_0a6df417d666` | 0.4914 | 1 | 0.4 |
  | 2 | `ex_efb356cfc298` | 0.4019 | 1 | 0.4 |
  | 3 | `ex_b0af9d9a0bde` | 0.3686 | 1 | 0.4 |
  | 4 | `ex_693115b45562` | **0.3003** | -0.8 | -1.4 ← 负样本补位，抢掉最后一格 |

  A `ex_44afa7b1a725` 不在。诊断（同一钉住代码，模块级）：
  - A 与查询相似度 **0.5464**（门槛 0.12），`retrieveV2(k=8)` 里**第 2 位**（仅次于 B 的 0.7603）；
  - R2 当次 A 的 G=0（pending）→ Â 为负，排在全部 G=1 的条之后；
  - 即便事后把 A 回填成 success（G=0.8）再重算：`rankExperiences(limit=4)` 仍只排到**第 5**（前 3 条 `score=0.4226`，A `score=0.2892`），第 4 格又被负样本补位占掉 → 仍被截。
- **R3 当次：没有。** `limit:6` 返回 6 条（见 2.1），B `ex_73bf97d73619` 不在；B 与查询相似度 **0.7603，是全场最高**，但 G=0（pending）→ 排第 7。
- 补一句：A 在**下一轮** R3 的 `limit:6` 里出现了（第 5 位）——因为 R2 已把 A 回填成 success（G=0.8）。也就是说「回填后能看见一点，但仍被 G=1 的条压住」。

**Q2：R3 的 hurt 打在 B 上了吗？G 从多少到多少？**

- **打上了，id 完全一致**：`receipt.id=ex_73bf97d73619`（= R2 记录的 B），`result=hurt`，**G 0 → -0.35**（`changed=true`，EMA η=0.35，`outcome` 仍保留首次的 unknown，`GSource=feedback`）。
- 随后 B 被回填 `corrected`（同时写 `dimensions:["布局","语义理解"]`），叠加 hurt 后 `B.G=-0.87`。

**Q3：dimensions 在召回回执里能看到吗？**

- **能看到（修好了）**：R3-b 的 evidence 里 D `ex_aa1ca8c9bd0a` 带 `"dimensions":["布局","语义理解"]`；R4-b 里 B `ex_73bf97d73619` 的 evidence 也带同样字段（`G=-0.87, feedback={"helped":0,"hurt":1,"neutral":0,"window":1}`）。
- 两个限定：①只对**被召回到的条**生效——B 在 R3 自己的 recall 里没进候选，所以那一轮看不到它的 dimensions；②`exp_record` 回执**不回显** dimensions（见残余问题 3）。

**Q4：R4 的未分类条 C 在 PPT 意图召回里能看到吗？**

- **默认 2 条：看不到**（候选 `ex_0a6df417d666 | ex_aa1ca8c9bd0a`，C 不在）。
- **limit:8：能看到，第 6 位**（`...| ex_2986978d8c0b | ex_aa1ca8c9bd0a | ex_73bf97d73619`）。
- 诊断：C `typeName=未分类 typeId=ty_other`，与查询相似度 **0.5865**、`retrieveV2` **第 4/21**，说明**池子那层已修好**（未分类确实进了簇内池）；但候选排序里它是 **第 9/12**（`score=-0.2628`，同批 G=1 的是 0.4039），所以默认条数下仍然看不见。
- 附带事实：不指定类型的 C0「记一下今天的工作思路：先删装饰再压字号」**自然路由就落到了「未分类」**（fallback），没人给它归簇。

**Q5：四轮字符总数；有没有单次 >2,000？**

- 12 次工具调用合计 **16,746 字符**；其中四轮主调用 10 次合计 **9,622**，复核调用 2 次合计 7,124。
- **有 4 次 > 2,000**：R2 recall 2,383、R3 recall 3,217、R3-b recall 3,095、R4-b recall 4,029。record 230 上下、feedback 341，都远低于 2,000。

**Q6：与上一轮相比，取用与否定落点修好了吗？还有什么残余？**

- 取用：**部分修好**。上一轮的两个失败点（intent 省略句相似度 0.101、显式 limit 被截 4）都不再是原因：本轮 intent 全部按「对象+任务+关键约束」补全，相似度 0.5464/0.7603/0.5865；`limit:4/6/8` 都按显式值返回。**新暴露的真正瓶颈在排序**：`rank_score = advantage × confidence`，相似度只是第三级 tiebreak，于是 G=0 的新条 / 被否定的条永远排在 G=1 的成熟条后面——B 相似度全场最高（0.7603）却排第 7，D 0.7764 排第 6（末位）。
- 否定落点：**修好了**。hurt 准确打在 B 上（id 一致）、G 0→-0.35，同一轮再记 corrected + dimensions，pending 也回填正确（`verdicts.ok=1`）。
- 残余详见第 5 节（6 条，均带 file:line 与复现）。

## 4. 真库 SHA256（测前 / 测后）

```
测前: F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6  435870 B  mtime 2026-11-11T09:32:51.475Z
期望: F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6
测后: F65D9D2F4C95BEBB465E01DF5C7EBB83082873098E7030CBDF3B9FD6B99527A6  435870 B  mtime 2026-11-11T09:32:51.475Z
=> 未变（unchanged=true, equalsExpected=true）
```
沙箱副本复制后 sha256 与真库逐字节相同；对真库只做了 `Get-FileHash` / `fs.readFileSync`。开发仓 HEAD 仍是 `05fa571`、工作树仍是那 6 改 + 1 新增（不是我改的，我全程只读它；被钉住的副本在 `repo-05fa571`）。

## 5. 残余问题（file:line + 复现）

1. **排序让「刚记的那条」永远垫底（核心）** — `kernel/kernel.js:391` `item.rank_score = round4(item.advantage * item.confidence)`，`kernel/kernel.js:394-399` 排序只按 `rank_score`，相似度是第三级 tiebreak，`kernel/store.js:1523` 再按它截到 `effectiveK`。
   复现：R2 A（sim 0.5464，`retrieveV2` 第 2/21）在 `limit:4` 排第 5；R3 B（sim 0.7603，全场最高）在 `limit:6` 排第 7；R3-b D（sim 0.7764）排第 6/6。只要 G 不到 1，相似度再高也进不了候选。
2. **负样本补位抢走最后一格** — `kernel/store.js:1527-1530`：截断后的候选里没有负回报时，用 `candidates.find(G<0)` 顶掉最后一条。R2 `limit:4` 的第 4 格给了 `ex_693115b45562`（sim 0.3003、G=-0.8），A 因此被挤出——4 条里只有 3 条是「与本次任务正相关」的。
3. **`exp_record` 回执不回显 `dimensions`** — `kernel/tools.js:189-215` 的回执字段表里没有 `dimensions`（`slimReceipt` 只是 compact，不背锅）。复现：R3 记 D 时传了 `dimensions:['布局','语义理解']`、库里确实写入了（R3-b/R4-b evidence 可见），但回执是 `dimensions=undefined`。模型无法自证「维度写进去了」。
4. **工具描述的引导值偏低** — `kernel/tools.js:245`「改稿/纠错要看上次那条给 4~6」。实测 `limit:4` 看不到 A，`limit:6` 看不到 B，B 要在 `limit:8` 才出现（第 8）。按描述给 4~6 仍会漏。
5. **未分类入池只修了「池」，没修「序」** — `kernel/store.js:1384-1391` 已把 `SYSTEM_TYPE` 并入 primary 池（C 确实进池、`retrieveV2` 第 4/21），但同样被第 1 条的排序压到第 9/12；默认 2 条时依然不可见。
6. **同一查询、不同 `limit` 排名会漂** — `kernel/store.js:1398` `computeK = Math.max(effectiveK, 8)`：`limit:8` 时 C 第 6，同样的库、同样查询用 `limit:40` 算出来 C 第 9（邻居数变了 → Â 变了）。同一次会话里「多要几条」会改变排序，不只是多显示几条。

## 6. 未验项

- 没做真实 PPT 产物（本轮只验经验库读写，未挂 `artifacts`；上一轮的真产物在 `_tmp/sim-0130/artifacts/`）。
- 技能路径未覆盖：沙箱只有 `exp-lib.json`、没有 `skills/`，`exp_recall` 全部走经验分支（`mode=advantage`），没有测 `skill` / `skill-trial` 分支。
- 真实插件运行时未测：只 `buildTools` 直调，未经 DSH 进程、会话绑定（`autoBind:false` 也就跳过了 `findRecordBinding`）。
- 未测 `helped` / `neutral` 反馈、`superseded` / `retired` 生命周期、其它簇（文档 / 表格）的未分类可见性。
- 并发脏树只做了「当时的快照」对照，没有跟踪它后续提交；如果这轮修复（默认 4 条等）已经落成 commit，需要在新 HEAD 上再跑一遍本文的 4 轮。

## 7. 复现方式

```
# 1) 钉住被测代码（只读开发仓）
git -C dsh-Engram-dev archive --format=tar 05fa571 -o head.tar
tar -xf head.tar -C _tmp/sim2-0130/repo-05fa571

# 2) 建沙箱（核对真库 hash 后复制）
node _tmp/sim2-0130/setup.mjs      # 写 state-before.json

# 3) 四轮（每轮真读上一轮快照）
node _tmp/sim2-0130/round1.mjs
node _tmp/sim2-0130/round2.mjs
node _tmp/sim2-0130/round3.mjs
node _tmp/sim2-0130/round4.mjs

# 4) 收尾（真库 hash 前后 + 字符汇总）
node _tmp/sim2-0130/finalize.mjs

# 5) 排序诊断
node _tmp/sim2-0130/probe-r2-A.mjs

# 对照跑（当时脏树快照，默认 limit 4）
$env:SIM_REPO='...\repo-dirty'; $env:SIM_OUT='...\dirty'; node setup.mjs; node round1..4.mjs
```

产物：`state-before.json`、`state-after-1..4.json`、`round1..4.log`、`probe-r2-A.log`、`finalize.log`、`summary.json`；旧一遍的混合运行封存在 `mixed-runtime/`，脏树对照在 `dirty/` 与 `repo-dirty/`。
