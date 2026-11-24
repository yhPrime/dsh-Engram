# 独立复验报告：44020cc 技能复验 B1/B2/B3 + 相关修复

- 复验人：独立复核测试员（只读真库、冻结归档导入、沙箱复验）
- 时间：2026-11-11 23:57 – 2026-11-12 00:11（Asia/Shanghai）
- 被测代码：`git archive 44020cc` 解到 `_tmp/skillverify3-20261111-235801/src`，Node 从该目录 import；**未 import 工作树**（工作树 `kernel/store.js` 等 10 个文件有未提交改动，与冻结副本哈希不同）
- 数据沙箱：`_tmp/skillverify3-20261111-235801/exp`（复制 `exp-lib.json` + 整个 `skills/`，13,176 文件 / 41,298,740 B；起点无 `.git`）
- 环境：Node v24.22.0，git 2.56.0.windows.3，Windows
- 未改代码、未提交、未安装；真库只做读操作（见文末「只读声明」）

## 结论（先说）

**本轮必验项全部通过：B1 / B2 / B3 与 S1–S6 回归 50/51 通过；唯一 1 条失败是额外加的「同类路径」对照（X1，Low，超出本轮断言范围）。**

- **B1 残留 index.lock：已修且修对**——清理路径确为 `<exp>/.git/index.lock`；5 分钟前残留锁被清后提交成功；反向对照证明 <60s 的**活锁不会被静默删除**（提交失败、锁原样保留、mtime 不变）。
- **B2 attach 复位 pendingCommit：已修**——手工置 `pendingCommit=true` → attach 成功 → 磁盘复位 false、回执 `commit:true`、`exp_recall.pendingSkills` 1→0。
- **B3 body-only attach 回执：已修**——只传 body 时回执 `commit:true`，与实际新增提交一致。
- **git 超时：够用**——13,176 文件首次真实提交（init+add+commit）**132,041 ms**，远低于 300 s（上一轮 124 s；代码 `timeout: 300000` 两处静态确认）。
- **S1–S6：全过**——裸 slug 落账、歧义/不存在报错、skillName、defaultMeta.files、weak/detail、正文 >6000 截断（含负控）、0.40–0.50「相关度一般」提示（含双向负控）。
- 附带发现 2 个 **Low** 级同类残留（B2 根因未清干净）：① attach 的复位写在提交之后，**提交里的快照仍是 pending=true**；② `updateSkillMeta` / `register` / `unregister` 成功后仍不复位。均不阻塞本轮验收。

## 用例表（51 条：50 通过 / 1 失败）

### A. 冻结起点 / 首次提交计时 / S1 裸 slug

| # | 用例 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| T0a | 沙箱起点无 `.git` | false | false | ✅ |
| T0b | 沙箱 skills 文件数 = 真库 | 13,176 | 13,176 | ✅ |
| T0c | 起点技能账本 pendingCommit | false | false（uses=0） | ✅ |
| T1a | `exp_feedback({id:'skill:pptx-page-number'})` 解析落账 | `ai-base-tools/pptx-page-number` | 同 | ✅ |
| T1b | 解析后账本 uses/helped 各 +1 | 1/1 | 1/1 | ✅ |
| T1c | 首次提交 commit=true、pending=false、无锁、commits=1 | 全满足 | commit=true, pending=false, lock=false, commits=1 | ✅ |
| T4 | 13k 文件真实提交 <300 s | <300,000 ms | **132,041 ms** | ✅ |

### B. S2 不存在 / 歧义

| # | 用例 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| T2 | 不存在裸 slug 明确报错并列可用 id | 含「没有这个技能」且列目标 id | 报错并列出 8 个 id（含目标） | ✅ |
| T5a | 人为造重名子技能后裸 slug 报歧义 | 含「有歧义」+ 两候选 | `有歧义：pptx-page-number；候选：ai-base-tools/…、zz-dup-check/…` | ✅ |
| T5b | 歧义存在时精确 id 仍可用并写账本 | slug 精确、uses +1 | 精确，uses=2 | ✅ |
| T5c | 清理歧义探针 | 目录消失 | 消失 | ✅ |

### C. S5 weak / detail / 「相关度一般」

| # | 用例 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| T12a | 技能命中但候选都不相关 → weak | weak=true, topSimilarity<0.4 | skill=`ai-base-tools/pptx-page-number`, weak=true, 0.3565 | ✅ |
| T12b | weak 时不带 brief | undefined | undefined | ✅ |
| T12c | weak 时 note 不提「可参考」、明确别当参考 | 满足 | 满足 | ✅ |
| T12d | detail:true 时 weak 保留、evidence 完整 | 含 action/intent | 含 action/intent，候选 5 | ✅ |
| T13a | detail 恢复 evidence.action 与度量字段 | detail 有、slim 无；候选含 rank_score | 满足 | ✅ |
| T13b | detail 回执显著更长 | detail > slim | 3,189 → 5,550 字符 | ✅ |
| T13c | 默认候选 ≤limit，detail ≥ 默认 | 均满足 | 5 / 5 | ✅ |
| T15a | 0.40–0.50 地带 note 追加「相关度一般，参考而非照抄」 | 含该句且不判 weak | weak=undefined，note 含该句 | ✅ |
| T15b | 该用例相似度确在 [0.40,0.50) | 0.4≤max<0.5 | 0.4824 | ✅ |
| T15c | 负控：≥0.5 不追加该句 | 不含 | maxSim=0.712，不含 | ✅ |
| T15d | 负控：<0.4 判 weak 且不提该句 | weak=true 且不含 | weak=true，0.2167，不含 | ✅ |

### D. S6 正文截断（>6000）

| # | 用例 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| T14a | 命中正文 >6000 的技能 | `动画/write-swift` | 同（skill-trial） | ✅ |
| T14b | 正文截到 6000 并标 bodyTruncated/bodyChars | true、6000<body<6100、含截断提示 | bodyTruncated=true, bodyChars=41,690, 回执 body=6,040 | ✅ |
| T14c | 负控：正文 <6000 不标截断 | 无 bodyTruncated | body=4,006，无该字段 | ✅ |

### E. S3 skillName / S4 defaultMeta.files

| # | 用例 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| T6a | `exp_consolidate({skillName:'复核用技能名'})` 生效 | slug 与 frontmatter name 一致 | slug=复核用技能名，name=复核用技能名 | ✅ |
| T6b | 新技能 skill.json 含 `files: []` | 空数组 | `[]` | ✅ |
| T6c | consolidate 回执 commit=true、无残留锁 | 满足 | commit=true，lock=false（1,872 ms） | ✅ |
| T6d | `defaultMeta(id).files` 为 `[]` | `[]` | `[]` | ✅ |

### F. B1 残留 index.lock 清理路径

| # | 用例 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| B1a | 真实仓库根 = `<exp>/.git`，`skills/.git` 不存在 | 满足 | repo 存在、skills/.git 不存在、锁路径 `<exp>\.git\index.lock` | ✅ |
| B1b | 5 分钟前残留锁 → 清锁并提交成功 | commit=true, lock 不存在 | commit=true, lock=false, commits 5→6 | ✅ |
| B1c | 成功后 pendingCommit=false 且 uses +1 | false / +1 | false，uses=3 | ✅ |
| B1d | **反向对照**：<60s 活锁不得被当残留删 | 锁仍在、mtime 不变、commit=false（或报错） | 锁仍在、mtime 未变、commit=false、commits 未增 | ✅ |
| B1e | 提交失败不丢写入：uses +1、pendingCommit=true | 满足 | uses=1，pending=true | ✅ |
| B1f | 手工清锁后恢复提交 | commit=true, pending=false, 无锁 | 满足 | ✅ |
| B1g | 边界：90 s（>60 s）锁按残留清理 | commit=true, 无锁 | 满足 | ✅ |

### G. B2 attach 成功复位 pendingCommit

| # | 用例 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| B2a | 基线 pendingSkills=0 | 0 | 0 | ✅ |
| B2b | 人为置 pending=true 后 pendingSkills=1 | 1 | 1 | ✅ |
| B2c | attach（裸 slug）回执 commit=true、slug 精确 | 满足 | commit=true, slug=`ai-base-tools/task-card-builder` | ✅ |
| B2d | attach 成功后磁盘 pendingCommit=false | false | false | ✅ |
| B2e | 附件登记落盘、SKILL.md 有「## 脚本」 | 满足 | `scripts/attach-probe.sh` 存在，含节 | ✅ |
| B2f | 复位后 pendingSkills 不再报它 | 0 | 0（1→0） | ✅ |
| B2g | attach 不改 uses | 不变 | 2→2 | ✅ |

### H. B3 body-only attach 回执

| # | 用例 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| B3a | 只传 body → 回执 commit=true、bodyUpdated=true | 满足 | commit=true, bodyUpdated=true | ✅ |
| B3b | 正文写入 SKILL.md 且 git 新增 1 次提交 | 满足 | marker 在文件里，commits 9→10 | ✅ |
| B3c | 之后 pendingCommit=false | false | false | ✅ |
| B3d | 不误报 files | 原数组长度 | 0 项 | ✅ |
| B3e | attach 不存在技能报错 | 含「没有这个技能」 | 同 | ✅ |
| B3f | feedback 不存在技能报错 | 含「没有这个技能」 | 同 | ✅ |

### I. 附加：B2 同类路径对照（范围外）

| # | 用例 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| X1 | 先 pending=true，再 `updateSkillMeta` 成功提交后应复位 | pending=false | **commit=true，pending=true（未复位）** | ❌ |
| X2 | 清理探针技能 | 无报错 | 无报错 | ✅ |

## 计时（沙箱，13,176 文件）

| 操作 | 实测 |
|---|---|
| 首次提交（工具路径：init + `git add skills` + commit） | **132,041 ms**（上一轮 124 s） |
| 残留锁清理后的增量提交（1 文件） | 1,728 ms |
| 活锁导致失败路径（3 次重试后返回） | 524 ms |
| consolidate 提交 | 1,872 ms |

静态确认：`kernel/skills.js:898`（gitRun）与 `:908`（gitCapture）均为 `timeout: 300000`。

## Bug 清单

### 本轮**未发现** B1/B2/B3 契约内缺陷

B1 的清理路径、残留锁清理、活锁保护；B2 的 `pendingCommit` 复位与 `pendingSkills` 计数；B3 的 body-only 回执 `commit`——按任务断言全部成立。

### B2-1 [Low] attach 的 `pendingCommit` 复位没有进入提交

- 文件：`kernel/skills.js:509-515`（`attachSkillFiles` 成功路径先 `commitSkills`，再改 `meta.pendingCommit=false` 并写盘，但不再次提交）
- 复现（本次实测）：
  1. 手工把 `skills/ai-base-tools/task-card-builder/skill.json` 的 `pendingCommit` 置 `true`；
  2. `exp_skill_attach({slug:'task-card-builder', files:[...]})` → 回执 `commit:true`、磁盘 `pendingCommit:false`、`pendingSkills` 1→0（断言通过）；
  3. 但 `git status --porcelain` 显示 `M skills/ai-base-tools/task-card-builder/skill.json`，`git show HEAD:…skill.json` 仍是 `"pendingCommit": true`。
- 影响：回执说「已提交」，但**提交快照仍标记未提交**；从该提交 clone/回滚后 `pendingSkills` 会复现误报，直到下一次提交把工作区改动带上。属 Low（下一次任意 commit/push 自愈）。
- 佐证：随后的 body-only attach 提交后 `git status` 变干净，HEAD 中该字段才变 false。
- 建议：先复位 `pendingCommit=false` 再 `commitSkills`（或提交后二次写盘并追加一次 `--amend`/二次提交），并补一条「提交快照字段」断言。

### B2-2 [Low] 同一「只置 true、不复位」写法仍留在 meta/register/unregister

- 文件：`kernel/skills.js:658-662`（`updateSkillMeta`）、`:576-580`（`registerSkillGlobally`）、`:630-634`（`unregisterSkillFromDsh`）
- 复现：新建探针技能 → 置 `pendingCommit=true` → `updateSkillMeta(...,{notes:['probe']})` → 回执 `commit:true`，但读回 `pendingCommit` 仍为 `true`（X1 失败）。UI 控制台通过 `ui/shell.js:728` 走这条路径。
- 影响：控制台改分类/便签（或注册/取消注册）成功提交后，`pendingSkills` 仍长期显示「待补提交」。需「之前恰好失败过」才触发，Low。
- 建议：与 B2-1 一起统一为「提交成功即复位（且复位随提交落盘）」；972ef32 只补了 attach 一处。

### 风险（非 bug，建议关注）

- **60 s mtime 阈值无法区分「活着的长提交」**：`kernel/skills.js:983-988` 仅按锁文件 mtime >60 s 判残留。本环境首次提交持锁 **132 s**（`git add`/`commit` 都在这段时间内），若另一进程在 >60 s 时并发提交，会把**仍在使用的锁**删掉，可能让第一次提交失败甚至损坏 index。本轮反向对照只覆盖 <60 s，未触发该场景。
- 建议：锁内写 `pid + 启动时间`（或 `git` 自身的 lockfile 探测）后再决定是否删；至少把阈值抬到「大于最长提交时间」或改为「进程不存在才删」。

### 测试覆盖缺口（建议）

- 972ef32 新增的 `kernel/tests/skill-git-lock.test.mjs` 只覆盖「5 分钟残留锁」与「attach 后磁盘 pending=false」，**没有**：<60 s 活锁不得删、`git show HEAD` 中 pending 字段、meta/register/unregister 同类路径。本轮的 B1d、B2-1、X1 都是它抓不到的。

## 冻结代码与来源核验

- `git archive 44020cc -- . ':!docs'` 解出 117 个文件；对每个文件做 `git hash-object` 与 `44020cc:<path>` 比对：**117/117 一致，0 不符**。
- 排除 `docs/` 的原因：完整 archive 解压时 Windows tar 对 `docs/独立化-计划书.md` 报 `Invalid empty pathname`（中文文件名编码问题），只影响文档，不影响任何代码文件；代码文件已逐文件哈希核验。
- 工作树当前有未提交改动（`kernel/store.js`、`kernel/tools.js`、`package.json` 等 5 改 5 新），冻结副本 `kernel/store.js` SHA256 `A02E5BC0…` ≠ 工作树 `761E3D3A…`，进一步证明本次测试**不是**在 import 工作树。

## 真库 hash 与 skills 指纹（前后一致）

| 指标 | 开始（23:57） | 结束（00:11） | 一致 |
|---|---|---|---|
| `.exp/exp-lib.json` SHA256 | `2499858ABF60EA3072A7D778389874B5477C2D1D097CDB4518E2F4DB2B6C2ACA` | 同 | ✅ |
| 大小 | 443,540 B | 443,540 B | ✅ |
| mtime | `2026-11-11T23:26:15.5804589+08:00`（早于测试开始） | 同 | ✅ |
| `skills/` 文件数 | 13,176 | 13,176 | ✅ |
| `skills/` 总字节 | 41,298,740 | 41,298,740 | ✅ |
| `skills/` 指纹 SHA256（全路径去公共前缀 + 大小，排序拼接） | `23E720F8CB21B141EC83397734F14B65325D38ABB7AF4A7AE3DC35E0CB98AEB6` | 同 | ✅ |
| `skills/` 补充指纹（相对路径+大小+mtimeUtc，仅结束时计算） | — | `2A1375325BDC6D8B0B0AFEBDF1481A009B6843F03B0FC3AC2C3FE466520CA5FB` | — |
| `skills/` 最大 mtime | — | `2026-11-11T17:30:49+08:00`（09:30:49Z，早于测试开始 23:58） | ✅ 无文件在测试期间被写 |

指纹不是固定 hash：开始/结束都用本次自己的公式各算一次再比对；补充指纹只用于加一道 mtime 维度的钉子。测试期间真库 `skills/` 没有任何文件 mtime 变化。

**只读声明（如实披露）**：数据文件 `exp-lib.json` 与 `skills/` 完全未变（上表）。测试开始前我按经验库流程调用过一次真实 `exp_recall`（intent=本任务），插件读路径自带操作日志，向 `.exp/usage.jsonl` **追加了 1 行**（`2026-11-11T15:57:28Z`，exp_recall，非数据写入；该文件在真库 git 里本来也是未提交状态）。除此之外真库无任何写操作。

## 复现材料

- 沙箱：`_tmp/skillverify3-20261111-235801/{src,exp,scripts,logs}`
- 脚本：`scripts/stage1.mjs`（S1–S6 + 首次提交计时）、`stage2.mjs`（B1 锁）、`stage3a.mjs`（B2 复位）、`stage3b.mjs`（B3 body-only）、`stage4.mjs`（同类路径对照 X1）、`probe*.mjs`
- 结果：`logs/stage1-results.json`、`stage2-results.json`、`stage3a-results.json`、`stage3b-results.json`、`stage4-results.json` 及对应 `*-console.txt`
- 沙箱终态：`git rev-list --count HEAD` = 13；`pendingCommit:true` 计数 0；`.git/index.lock` 与 `.locks/` 均无残留。

## 判定

| 项目 | 结论 |
|---|---|
| B1 残留 index.lock 清理路径 + 活锁保护 | ✅ 通过 |
| B2 attach 成功复位 pendingCommit | ✅ 通过（磁盘/回执/pendingSkills 均符合；提交快照见 B2-1 Low） |
| B3 body-only attach 回执 commit | ✅ 通过 |
| git 超时 300 s（13k 文件真实提交 132 s） | ✅ 通过 |
| S1–S6 关键断言 | ✅ 全部通过（29/29） |
| 额外同类路径 X1 | ❌ 未修复（Low，范围外） |

**总判定：通过（必验项）。** 44020cc 的 B1/B2/B3 修复成立；建议下一轮把 B2 的复位语义补完整（复位随提交落盘；meta/register/unregister 统一），并补上 <60 s 活锁、HEAD 快照字段、同类路径三条回归用例。
