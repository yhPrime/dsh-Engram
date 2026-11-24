# 独立复验报告：813718b 技能路径 6 个 bug

- 复验人：独立复核测试员（只读真库、冻结归档导入）
- 时间：2026-11-11 23:30 – 23:44（Asia/Shanghai）
- 被测代码：`git archive 813718b` 解到 `_tmp/skillverify2-20261111-233043/repo`（118 文件），Node 从该目录 import；**未 import 工作树**
- 数据沙箱：`_tmp/skillverify2-20261111-233043/exp`（复制 `exp-lib.json` + 整个 `skills/`，13,176 文件）
- 环境：Node v24.22.0，git 2.56.0.windows.3，Windows
- 未改代码、未提交、未安装；真库只做读操作

## 结论（先说）

**复验不通过（需要再修 1 处硬伤）。**

- 上报 6 个 bug：**4 个完全修复（1/3/4/5）**，**2 个部分修复（2、6）**；附加项 7（weak/detail/正文截断）**全部通过**。
- 硬伤：**残留 `index.lock` 清理检查的是错误路径**，真实仓库锁仍会永久卡死提交（bug 2 的后半段），且 813718b 新增的清理逻辑本身写错了路径，没有测试覆盖。
- 另有 2 处与 bug 6 的 `pendingCommit` 契约相关的边界问题（中/低）。

## 用例表（40 条：35 通过 / 5 失败）

首跑 34/40；其中 T1d 是**沙箱限制造成的假阴性**（Node 用管道抓 git 输出被拒 EPERM），改用 `.git/logs/HEAD` 复核后通过，故纠正后 35/40。5 条失败对应 3 个根因。下表 39 行 = 40 条用例（T9b 与 T11a 合并一行）。

| # | 用例 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| T0 | 沙箱起点：exp-lib 哈希与真库一致、skills 13,176 文件、无 .git | 一致 / 13,176 / 无 | 一致 / 13,176 / 无 | ✅ |
| T1a | `exp_feedback({id:'skill:pptx-page-number'})` 解析 id | `ai-base-tools/pptx-page-number` | 同 | ✅ |
| T1b | 解析后账本 uses/helped 各 +1 | 1/1 | 1/1 | ✅ |
| T1c | feedback 回执带 `commit` 且为 true | `commit:true` | `commit:true` | ✅ |
| T2 | 不存在的裸 slug 明确报错并列可用 id | 含「没有这个技能」+ 可用 id | 报错并列出 8 个 id（含目标） | ✅ |
| T1d | 首次提交 13,176 文件成功、无残留锁、pending=false | 提交含 13,176 文件 / 无锁 / false | 首提交 67eed6e 含 13,176 文件 / 无锁 / false | ✅（脚本首跑假阴性，reflog 复核） |
| T1e | 首次提交耗时 | < 180,000ms | **124,337ms**（纯 git 复测 add 42.92s + commit 82.91s = 126.02s） | ✅（> 旧 15s，实锤会超时） |
| T9a | 真实 `.git/index.lock`（301s 前）应被清理后提交 | commit=true、锁清、pending=false | **commit=false、锁仍在、pending=true、提交数 4→4** | ❌ |
| T9d | 清理路径 == git 实际锁路径 | 同一路径 | 代码 `<exp>/skills/.git/index.lock` ≠ 实际 `<exp>/.git/index.lock`（前者父目录不存在） | ❌ |
| T10 | 手工清锁后重试恢复 | commit=true、pending=false、无锁 | 同 | ✅ |
| T3e | attach 后无残留锁 | 无 | 无 | ✅ |
| T6c | consolidate 提交成功、无锁 | commit=true、无锁 | 同 | ✅ |
| T3a | attach 裸 slug 解析到真实 id | `ai-base-tools/pptx-page-number` | 同 | ✅ |
| T4 | attach 不存在的 slug 明确报错 | 含「没有这个技能」 | 同 | ✅ |
| T5a | 有歧义（人为造重名子技能）时报错并列候选 | 含「有歧义」+ 两个候选 | `技能 id 有歧义：pptx-page-number；候选：ai-base-tools/pptx-page-number、zz-dup-check/pptx-page-number` | ✅ |
| T5b | 歧义存在时精确 id 仍可用并写账本 | slug 精确、uses 递增 | 精确，uses 2 | ✅ |
| T6a | `exp_consolidate({skillName:'复核用技能名'})` 技能名生效 | slug=复核用技能名、frontmatter name 一致 | slug=复核用技能名、name=复核用技能名 | ✅ |
| T6b | 新生成 skill.json 含 `files: []` | 空数组 | `[]` | ✅ |
| T3b | attach 后 skill.json.files 有内容且脚本落盘 | `scripts/sample-attach-tool.mjs` | files=`["scripts/fix_pagenum.py","scripts/sample-attach-tool.mjs"]`，文件存在 | ✅ |
| T3c | attach 在 SKILL.md 生成「## 脚本」 | 含 | 含 | ✅ |
| T3d | attach 回执带 `commit:true` | true | true，pending=false | ✅ |
| T9b/T11a | 提交失败时回执 `commit:false` 且账本 `pendingCommit:true` | false/true | false/true（锁仍在，未提交），提交数不变 | ✅ |
| T9c | 提交失败不丢写入（uses 仍 +1） | +1 | +1 | ✅ |
| T11b | 清锁后恢复提交 | commit=true、pending=false | 同 | ✅ |
| T17a | attach 提交失败回执 | commit=false、pending=true | false/true | ✅ |
| T17b | 清锁后 attach 提交成功 | commit=true | true | ✅ |
| T17c | attach 成功后 `pendingCommit` 应复位 | false | **仍为 true**（git 工作区干净、提交已落地） | ❌ |
| T18 | 复位后 `exp_recall.pendingSkills` 应为 0 | 0 | **仍为 1**（被 T17c 的陈旧标记带偏） | ❌ |
| T16 | body-only `exp_skill_attach`（无 files）回执 commit | 与实际提交一致（true） | **commit=false**；磁盘 pendingCommit=false；reflog 有新提交「skill: 复核用技能名 — 更新定义」 | ❌ |
| T12a | 技能命中但候选全不相关 → `weak:true` | weak=true、topSimilarity<0.4、候选>0 | 技能 `ai-base-tools/pptx-page-number`，weak=true，topSimilarity=0.3565，候选 2 | ✅ |
| T12b | weak 时不带 brief | brief 缺省 | 缺省 | ✅ |
| T12c | weak 时 note 不提「可参考」 | 不含「可参考」且说明别当参考 | 「…经验候选都不够相关（最高相似度低），别当参考。」 | ✅ |
| T12d | `detail:true` 时 weak 保留、候选完整 | weak=true、evidence 带 action/intent | weak=true、候选 5、evidence 含 action/intent | ✅ |
| T13a | `detail:true` 返回完整候选 | 恢复 evidence.action、candidate.advantage_norm/rank_score | 默认 evidence 无 action；detail 有 action/advantage_norm/rank_score | ✅ |
| T13b | detail 回执显著更长 | > 默认 | 3,189 → 5,550 字符 | ✅ |
| T13c | 候选数：默认 ≤ limit，detail 完整 | 5 / 5 | 5 / 5 | ✅ |
| T14a | 命中 15,022 字符正文技能 | 命中 | 命中「超长正文验证」 | ✅ |
| T14b | 正文 >12,000 截断并标 `bodyTruncated` | true、bodyChars=事实值、回执 12,000+ | bodyTruncated=true、bodyChars=15,022、回执 body=12,040 字符、磁盘=15,073 | ✅ |
| T15 | 负控：正文 <12,000 不标截断 | 无 bodyTruncated | 无（body 4,123 字符） | ✅ |

### 计时（13,176 技能文件）

| 操作 | 实测 |
|---|---|
| 首次提交（工具路径 exp_feedback，含 init+add+commit） | 124.3s |
| 纯 git：init / add / commit（同规模副本） | 0.19s / 42.92s / 82.91s，合计 126.0s |
| 增量提交（1 个文件变更） | add 0.20s + commit 1.78s ≈ 2.0s |
| 提交失败路径（3 次重试后返回） | 0.58–0.63s |

## Bug 清单（当前 813718b 仍存在）

### B1 [High] 残留 index.lock 清理检查错误路径 → 锁死仍会发生

- 文件：`kernel/skills.js:977`
  ```js
  const lock = path.join(skillsRootOf(dataDir), '.git', 'index.lock')
  ```
- 事实：`ensureSkillsRepo()` 在 `dataDir/.git` 初始化仓库（`kernel/skills.js:915-916`），提交命令也是 `-C dataDir`；真实库 `C:\Users\yh\WorkDeepSeek\.exp\.git` 存在，`.exp\skills\.git` 不存在。所以 git 的锁在 `<dataDir>/.git/index.lock`，代码却查 `<dataDir>/skills/.git/index.lock`（该父目录根本不存在）。
- 复现：把 `<exp>/.git/index.lock` 写成 5 分钟前的残留锁 → 调 `exp_feedback({id:'skill:pptx-page-number', result:'helped'})`：
  - 实际：`commit:false`、`pendingCommit:true`、锁仍在（age 301s）、提交数 4→4。
  - 期望（bug 2 承诺）：清理残留锁并提交成功。
- 影响：180s 超时/进程被杀后留下的锁**仍然永久卡死**后续提交，正是原 bug 的后半段；现有 `kernel/tests/` 无任何 `index.lock` 用例（grep 0 命中），所以没被发现。
- 佐证：该清理逻辑正是 813718b 新增（`git show 813718b -- kernel/skills.js` 可见 `+ const lock = path.join(skillsRootOf(dataDir), '.git', 'index.lock')`）。
- 建议：改为 `path.join(String(dataDir), '.git', 'index.lock')`（与 `ensureSkillsRepo` 一致），并补一条“真实仓库路径残留锁”回归测试。

### B2 [Medium] attach 成功后不复位 pendingCommit（粘滞），召回 pendingSkills 误报

- 文件：`kernel/skills.js:507-513`（`attachSkillFiles` 成功路径只 commit，未 `meta.pendingCommit = false`）；对照 `persistSkill` 在 `kernel/skills.js:1037` 有复位。读取侧计数在 `kernel/tools.js:269`。同类写法还出现在 register/unregister/meta 的提交路径（只置 true、不复位），建议统一处理；813718b 之前即为该写法（已用 `813718b^:kernel/skills.js` 对照）。
- 复现：
  1. 放新鲜 `<exp>/.git/index.lock` → `exp_skill_attach({slug:'pptx-page-number', files:[...]})` → `commit:false, pending:true`（正确）；
  2. 删锁 → 再 attach → `commit:true`，git 工作区干净、提交已落地，但 `skill.json` 的 `pendingCommit` **仍是 true**；
  3. 随后 `exp_recall({intent:'页码 理顺 幻灯片 右下角'})` 返回 `pendingSkills:1`（应为 0）。
- 影响：`pendingCommit` 永久显示“未提交”，与 bug 6 要的“回执能看出是否已提交”自相矛盾；召回侧 pending 计数长期脏。属 813718b 之前的遗留写法，但与本轮契约冲突。

### B3 [Low] body-only attach 回执 commit:false，与实际提交相反

- 文件：`kernel/tools.js:556`：`commit: attached !== null && attached.commit === true`；只补正文（`files` 为空）时 `attached===null` → 恒 false。
- 复现：`exp_skill_attach({slug:'复核用技能名', body:'# 何时用\n补充正文…'})` → 回执 `{bodyUpdated:true, commit:false}`；实际磁盘 `pendingCommit:false`、reflog 新增提交「skill: 复核用技能名 — 更新定义」、`git status` 干净。
- 影响：调用方/模型会误判“没提交”，可能重复操作；正常 files 路径不受影响。

### 非 bug 风险（建议）

- 首次提交 126s 已逼近 180s 上限（余量约 54s / 30%）。慢机、杀软全盘扫描或更大的技能库（>13k 文件）可能再次触发超时；建议 300s 或按文件数自适应，并在超时后主动探测/清理锁。
- `exp_feedback` 的 `neutral` 分支（`kernel/tools.js:423-425`）不写账本因而不带 `commit` 字段，语义上可接受，但与其它回执字段不一致，可按需统一。

## 真库 hash 与 skills 指纹（前后一致）

| 指标 | 开始（23:30:39） | 结束（23:43:40） | 一致 |
|---|---|---|---|
| `.exp/exp-lib.json` SHA256 | `2499858ABF60EA3072A7D778389874B5477C2D1D097CDB4518E2F4DB2B6C2ACA` | 同 | ✅ |
| 大小 | 443,540 B | 443,540 B | ✅ |
| mtime | `2026-11-11T23:26:15.5804589+08:00` | 同 | ✅ |
| `skills/` 文件数 | 13,176 | 13,176 | ✅ |
| `skills/` 指纹 SHA256（路径+大小+mtimeUtc） | `0C256FF09DD72A3383162FE5049083E799ACE0365600EDD1C702C6089D87F6B4` | 同 | ✅ |

（指纹不是固定 hash，是本次开始时自己记录的；沙箱 `exp-lib.json` 副本哈希与真库一致。真库仅有读取操作。）

## 判定

| 上报 bug | 结论 |
|---|---|
| 1 裸 slug 静默无 op | ✅ 已修（解析/报错/账本写入均验证） |
| 2 git 提交超时 + index.lock 锁死 | ⚠️ 部分修复：180s 超时已生效（首次提交 124–126s 可过），但**残留锁清理路径错误 → 锁死仍会发生** |
| 3 id 命名空间 | ✅ 已修（唯一后缀/歧义/不存在/套件路径全通过） |
| 4 consolidate skillName | ✅ 已修 |
| 5 默认 meta files | ✅ 已修 |
| 6 回执 commit 字段 | ⚠️ 基本修复：主路径可见、失败可见 pendingCommit；但 body-only attach 误报、attach 成功不复位 pending 标记 |
| 7 weak/detail/正文截断（附加） | ✅ 全部通过 |

**总判定：不通过。** 修 B1（必须，一行路径 + 回归测试）后可复验；B2/B3 建议一并修掉，否则 bug 6 的 `pendingCommit` 仍是脏状态。

## 复现材料

- 归档/沙箱：`_tmp/skillverify2-20261111-233043/{repo,exp,scripts,logs}`
- 脚本：`scripts/stage1.mjs`（bug1/3/4/5/6 主路径）、`stage2.mjs`（锁/回执）、`stage3.mjs`（weak/detail/截断）、`stage4.mjs`（body-only attach）、`stage5.mjs`/`stage6.mjs`（pending 粘滞）
- 日志：`logs/stage*-console.txt`、`logs/stage2-results.json`、`logs/stage3-results.json`、`logs/probe-recall.txt`、`logs/baseline-fp.txt`
