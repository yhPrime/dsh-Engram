# Engram f6f0f4a 收口复验报告（独立验收）

- 复验时间：2026-11-12 00:43 ~ 00:52（Asia/Shanghai）
- 被测快照：`git -C ...\dsh-Engram-dev archive f6f0f4a`，解到 `_tmp\final2-20261112-004321\frozen`，从该目录 import
- 冻结文件：125 个；8 个关键文件 `git hash-object` 与 `f6f0f4a:<path>` blob 全部一致
- 沙箱：`_tmp\final2-20261112-004321\exp`（复制真库 `exp-lib.json` 443540B + `skills/` 13176 个文件）；另有 `exp-empty`、`exp-p3`、`p3repo`、`probe-skillonly` 均在本临时目录
- 断言：**61 条（主验收 42 + 技能 19），失败 0**
- 仓库状态：HEAD 仍为 `f6f0f4a92b10f22f662a9437d6110d6ce5863f7c`，`git status --porcelain` 为空（未改代码、未提交、未安装）

## 1. 逐项结果

### 1.1 R9 空候选 weak（上轮唯一 FAIL）

| 项 | 期望 | 实际 | 结论 |
|---|---|---|---|
| 无关意图「给花店写周末促销文案（朋友圈）」 | candidates=[] 且 weak=true | 0 条，weak=true，topSimilarity=0 | 通过 |
| 无关意图「请假邮件」 | candidates=[] 且 weak=true | 0 条，weak=true，topSimilarity=0 | 通过 |
| 空经验库 recall | weak=true 且 candidates=[] | weak=true，0 条 | 通过 |

说明：空库路径来自 `kernel/store.js:1504-1507`；普通召回空候选来自 `kernel/store.js:1666-1668`，且 `slimRecall` 保留 weak（`kernel/token-budget.js:156-159`）。

### 1.2 8 轮关键回归（跑 R1/R3/R5/R7/R8，R2/R4/R6 作为链路前置）

| 项 | 期望 | 实际 | 结论 |
|---|---|---|---|
| R1 首轮召回 + 记录 A | candidates 数组、未标 weak、A=pending | 3 条、weak=undefined、A=`ex_6ec941450f47` pending、回执 2628/202 字符 | 通过 |
| R3 上轮条可见 | A 出现在候选或 recent | A 在候选与 recent 均出现（visible=`ex_0a6df417d666,ex_b0af9d9a0bde,ex_6ec941450f47,…`） | 通过 |
| R5 hurt 打对 | 打中当轮条且 G 下降 | 打中 C=`ex_d39773aab3c0`，G 0.8→0.17，feedback.hurt 0→1 | 通过 |
| R7 失败条可见 | F 出现在候选或 recent | F=`ex_23d7f07a3526` 可见（候选+recent 均出现） | 通过 |
| R8 weak 或 note 明说 | weak=true 或 note 含「相关度一般/没有足够相关」 | weak=undefined，note 含「相关度一般 0.4516」 | 通过 |
| 回执体积 | R1/R3/R5/R7/R8 均 <10000 字符 | 2628 / 2203 / 1894 / 1948 / 2110 | 通过 |

### 1.3 P4 live brief + usageSummary

| 项 | 期望 | 实际 | 结论 |
|---|---|---|---|
| engine.pending | 行数>0，每行 brief 非空 | 1 行，brief=`上一轮：给常规课做一套 PPT（换主题：…` | 通过 |
| live.pending | 行数>0，每行 brief 非空 | 同上（`ui/live.js:278-280` 透传 engine.pending） | 通过 |
| buildUsageSummary 汇总 | 与原始 usage 行逐字段一致 | calls=22，chars=27610，withChars=20，avgChars=1381，byTool={exp_recall:10,exp_record:8,exp_feedback:1,__test__:3}；与按行重算完全一致 | 通过 |
| withChars 字段 | 存在且 >0 | 20（number） | 通过 |
| 新增已知 chars 行 | chars 汇总增加 3000 | 追加 1000+2000+0 后汇总正确 | 通过 |
| mock.usageSummary | chars>0 且 withChars>0 | chars=8760，withChars=10 | 通过 |

### 1.4 P3 手改摘要

| 项 | 期望 | 实际 | 结论 |
|---|---|---|---|
| git 基线 + 手改 + record(artifacts) | record 落账 | id=`ex_9e82b3e0b3bf` | 通过 |
| 下一次 recall pending 含本条 | pending 命中 | 命中 | 通过 |
| brief 含「手改：」 | 含 | `上一轮：给测试页加一页 → 手改：page.md：改动 1 行` | 通过 |
| brief 长度 | ≤80 | 31 字 | 通过 |

说明：cwd 经 engine config 传入（与上一轮验收脚本一致），P3 通过；若按字面把 cwd 作为 record 参数传入，brief 不含「手改：」（见 O2）。

### 1.5 技能关键回归

| 项 | 期望 | 实际 | 结论 |
|---|---|---|---|
| attach：返回 | action=attached，commit=true | attached，commit=true（首次提交 13k 技能，107.4s） | 通过 |
| attach：磁盘 | skill.json pendingCommit=false | false | 通过 |
| attach：HEAD | HEAD 快照 pendingCommit=false 且含附件 | false，files 含 `scripts/attach-fixture.mjs` | 通过 |
| attach：SKILL.md | 有「## 脚本」清单 | 含清单与 fixture | 通过 |
| 裸 slug 落账 | `skill:pptx-page-number` → `ai-base-tools/pptx-page-number`，uses/helped 各 +1 | 解析正确，0→1，commit=true，HEAD helped=1 | 通过 |
| 长正文截断 | body≈6000、bodyTruncated、bodyChars=原文、保留前 6000 字 | 6040 字符（6000+提示），bodyTruncated=true，bodyChars=28037=原文，前缀一致 | 通过 |

### 1.6 数据安全（真库只读）

| 项 | 开始 | 结束 | 结论 |
|---|---|---|---|
| `exp-lib.json` SHA256 | `2499858ABF60EA3072A7D778389874B5477C2D1D097CDB4518E2F4DB2B6C2ACA` | 同左 | 一致 |
| `skills/` 指纹（排序后 相对路径+大小+SHA256 再 SHA256） | `6850055F2129E97F40579D463F06233FF1ED34F26B981A327AD810BD01131F62` | 同左 | 一致 |
| `skills/` 文件数 / 清单差异 | 13176 | 13176 / diff=0 | 一致 |
| 真库 usage.jsonl | mtime 2026-11-11 23:57:28 | 未变 | 未写 |

## 2. Bug 清单

**阻塞 Bug：0。**

边界观察（不作为本轮指定项判据）：

- **O1（low，非阻塞）**：技能 trial 命中且经验候选为空时，回执没有 `weak`。复现：空 `exp-lib` + 仅放 `skills/动画/ask-sonner`，`intent=「Sonner toast 通知组件样式定制」` → `skill=动画/ask-sonner, candidates=0, weak=undefined`。位置 `kernel/tools.js:322`：`weakCandidates = candidates.length > 0 && maxSimilarity < 0.4`。指定场景（普通召回空库/空候选）全部 weak=true；仅技能路径与「candidates=[] → weak」的字面口径不一致，因已返回技能正文且无候选可误导，判低危。
- **O2（low，API 口径）**：`exp_record` 参数表没有 `cwd`，`args.cwd` 被忽略。`upsertExperience` 其实支持 `input.cwd`（`kernel/store.js:1058`），但 `kernel/tools.js:148` 只转发 `binding.cwd`。复现：`engine.record({ intent:'给测试页加一页', action:'…', artifacts:['page.md'], cwd:p3repo })` → 下一次 recall 的 brief=`上一轮：给测试页加一页`，不含「手改：」。影响：headless 调用方若既不设 `config.cwd` 也没有 session binding，P3 静默失效。本轮按既有 `config.cwd` 口径判定 P3 通过。
- **O3（info）**：首次写技能会 `git init` 并对 13k 文件全量 `git add/commit`，attach 实测 107.4s（<300s 超时）。属既有性能取舍，非正确性缺陷。

## 3. 最终结论

**通过**（本轮 6 项指定验收全部满足；61/61 断言通过；真库指纹前后一致）。P3 按既有 `config.cwd` 口径通过；O1（技能路径空候选无 weak）与 O2（record 不接受 cwd 参数）为低危口径边界，不影响本轮指定场景判定，若验收口径更严需下轮单独修。
