# Engram 扩展场景测试报告（ext-b，独立测试员）

> 被测代码冻结：`git -C C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev archive 36e991e`
> 解压到 `_tmp\ext-b-20261112-091858\frozen`，全部 import 只指向该目录（脚本用 `FROZEN` 环境变量拼 file URL）。
> 未改代码、未提交、未安装。

## 0. 隔离与真库指纹

| 项 | 值 |
| --- | --- |
| 沙箱 | `C:\Users\yh\WorkDeepSeek\插件\_tmp\ext-b-20261112-091858\exp`（复制 exp-lib.json + skills/，13 176 个附件文件、28 个技能、125 条经验、14 个类型） |
| DSH_HOME | `…\ext-b-20261112-091858\dsh-home`（全局注册一律落到这里，真 `~/.dsh` 未参与） |
| 冻结提交 | `36e991e9096347cceb9b7598b6633da3f1e202d2`（archive 大小 501 695 B） |
| 环境 | Node v24.22.0 / Windows / git 2.56.0 |

| 真库指纹 | 开始 | 结束 | 自比 |
| --- | --- | --- | --- |
| `exp-lib.json` SHA256 | `9669FA142956FB53352E407B99DB4E81379725A0BFDB12FFCBCE8FB2C1E12F76` | 同左 | ✅ 一致 |
| `skills/` 树指纹（递归 全路径+大小+文件 SHA256 再 SHA256） | `acfbd6065b4c8d89d2a79a99841f45750cd6b9ef193b4a72d5bd4149fd1c9a72` | 同左 | ✅ 一致 |
| `skills/` 文件数 | 13 176 | 13 176 | ✅ |
| `exp-lib.json` mtime | 2026-11-12 09:04:43 | 未变 | ✅ |

真 `~/.dsh/skills` 事后检查：只有原有 4 项（ai-base-tools / ponytail / ponytail-review / workbench-constitution），**没有**测试技能的 `叶丙`、`global-demo` → 无外溢。

---

## B1 技能套件层级

| # | 期望 | 实际 | 结论 |
| --- | --- | --- | --- |
| 01 | 3 层套件（`套件甲/层乙/叶丙`）落盘，id 是中文相对路径 | listSkills 命中 3 个套件 id | ✅ |
| 02 | 树按目录聚合：套件 depth0 / 层乙 depth1 / 叶丙 depth2 | group depth=0 skillCount=2；层乙 depth=1 skillCount=2；叶丙 kind=skill depth=2 | ✅ |
| 03 | 裸 slug 唯一补全 | `叶丙` → `套件甲/层乙/叶丙` | ✅ |
| 04 | 裸 slug 大小写不敏感（英文叶子） | `PPTX-PAGE-NUMBER` → `ai-base-tools/pptx-page-number` | ✅ |
| 05 | 精确相对路径 id 原样返回 | 一致 | ✅ |
| 06 | `skill:` 前缀 | 一致 | ✅ |
| 07 | 同名 leaf（`套件甲/层乙/同名叶`、`套件丁/同名叶`）歧义必须报错并列候选 | `技能 id 有歧义：同名叶；候选：套件丁/同名叶、套件甲/层乙/同名叶` | ✅ |
| 08 | 不存在的 id 报错并给可用 id | `没有这个技能：…；可用 id：ai-base-tools、…` | ✅ |
| 09 | 歧义候选恰好 2 个 | 2 个 | ✅ |
| 10 | attach 前 40 个附件登记 40 | 40 | ✅ |
| 11 | 第 41 个附件经 `exp_skill_attach` 工具挂上不截断 | 工具返回 files 长度 41 | ✅ |
| 12 | meta.files 41 条且与磁盘 sha256/bytes 一致 | 41/41 全部一致 | ✅ |
| 13 | `scripts/` 里 41 个文件 | 41 | ✅ |
| 14 | SKILL.md「## 脚本」清单 41 条（不是 40） | 41 | ✅ |
| 15 | 嵌套技能全局注册后 files 仍是 41 | 41 | ✅ |
| 16 | 第 1 轮 register：1 个 junction、meta 有 path、pendingCommit=false | entries=`["叶丙"]`、isLink=true、mode=junction、meta 有、pendingCommit=false | ✅ |
| 17 | 第 1 轮 unregister：removed=true、entries=[]、meta 清空 | **removed=false、entries 仍是 `["叶丙"]`**、meta 却已被删 | ❌ |
| 18 | 残留链接下再 register 幂等 | **抛 `目标已被占用：…（不是经验库的链接，删掉或改名后再试）`** | ❌ |
| 19 | 循环 3 次后不残留链接/副本 | 每轮都残留；测试手工 `rmdir` 清残后才为空 | ❌ |
| 20 | 循环后 meta 干净 | `globalRegistered=undefined`，但这是“链接还在、账本先删”的假干净 | ⚠️ |
| 21 | 注册的是链接不是副本 | mode=junction，无 copy 残留 | ✅ |
| 22 | 单技能同内容导入两次幂等 | `created` → `updated`，技能数 32→33→33 | ✅ |
| 23 | 批量（suiteRoot/relPath）导入两次幂等 | ids 两轮一致；33→36→36 | ✅ |
| 24 | 导入后 meta 干净（pendingCommit=false、meta.id=路径） | 全部干净 | ✅ |
| 25 | 36 技能（含 13k 附件）共存时 buildSkills 不崩、树深度正确 | total=36、`导入套件/子/乙` depth=2 | ✅ |

**B1 计数：25 项里 22 项通过；register/unregister 循环 3 项失败 + 1 项假干净。**
（同一段逻辑在冻结代码自带的 `kernel/tests/skill-global.test.mjs` 上复现：**4 passed, 4 failed**。）

## B2 崩溃一致性

| # | 期望 | 实际 | 结论 |
| --- | --- | --- | --- |
| 01 | 残留半截 `.tmp` + 陈旧 `.lock` 下 readStore 仍返回完整库 | 125 条 / 14 类型（不返回空库） | ✅ |
| 02 | 陈旧锁（120s）被判残留并清掉，随后正常写入 | 7 ms 写成功，锁目录消失 | ✅ |
| 03 | 崩溃残留 `.tmp` 应被清理 | **写入成功后 `.tmp` 仍在**（无清扫器） | ❌ |
| 04 | 半截 `exp-lib.json`：readStore 绝不静默返回空库 | 抛 `经验库读取失败（文件可能正被写入）：Unterminated string in JSON at position 178885` | ✅ |
| 05 | snapshot 如实报 corrupt + parseError | corrupt=true、parseError 非空 | ✅ |
| 06 | 界面层拿到稳定对象（totals 全数字） | totals 全数字 | ✅ |
| 07 | 换回完整文件后恢复 | 125 条 | ✅ |
| 08 | 只读文件（`chmod 444`，OS 层 EPERM）下 writeStore 失败且原文件一字不动 | 607 ms 后抛 `经验库写入被占用（rename 重试 20 次仍失败）：EPERM`；sha/大小 452390 不变；无 `.tmp`；无锁 | ✅ |
| 09 | 失败错误可读 | 含“写入被占用”“rename 重试 20 次” | ✅ |
| 10 | 去掉只读位后恢复 | 写成功、125 条 | ✅ |
| 11 | （探针）目录只读位是否阻止写入 | 不阻止（Windows 语义），所以“只读目录”改用文件只读 + 独占 rename 路径覆盖 | ✅（口径说明） |
| 12 | 回调抛错时锁必须释放 | 锁目录消失，随后可立即再取锁 | ✅ |
| 13 | 锁内调 writeStore 不死锁（同进程重入） | 写成功 | ✅ |
| 14 | 新鲜锁：约 10 s 后抛可读错误、库不受影响 | 10 018 ms 抛 `经验库正被另一个进程写入（锁 …），稍后重试`；库仍 125 条可读 | ✅ |
| 15 | 清掉占用锁后恢复写入 | 写成功、锁释放 | ✅ |
| 16 | 技能目录半截（SKILL.md 在、skill.json 坏/null/缺）listSkills 不崩 | 4 个全部列出，meta 走默认值 | ✅ |
| 17 | 坏 skill.json 应给出可读错误 | **validateAllSkills 报告 0 条**，listSkills/validate 都无任何提示 | ❌ |
| 18 | 同场景 exp_recall 不崩 | 返回对象（skill 段空），无异常 | ✅ |
| 19 | 同场景 buildSkills 不崩 | total=4，summary 正常 | ✅ |
| 20 | 半截 SKILL.md（frontmatter 未闭合）name 有兜底 | name=`半截正文`（回退目录名）、bodyLen=0 | ✅ |

**B2 计数：20 项里 18 项通过；2 项失败（`.tmp` 不清扫、坏账本无诊断）。**

## B3 接口契约（畸形数据）

对 `buildPending / buildVerdicts / buildUsageSummary / buildRecall / buildRecord / buildSkills` 共 37 个探针（源为 null、方法返回 null/undefined/错误类型、null 行、缺字段、body=null、非法枚举；mock 与 live 都覆盖）。

| 分组 | 期望 | 实际 | 结论 |
| --- | --- | --- | --- |
| source=null（6 个 build\* 全覆盖） | 不崩或可读错误 | 6/6 `TypeError: Cannot read properties of null (reading 'pending'/'verdicts'/'usageSummary'/'recall'/'record'/'read')` | ❌ |
| `pending()` 返回 null | 兜底 `[]` | 原样返回 `null` | ❌ |
| `usageSummary()` 返回 null | 兜底 `{calls,chars,avgChars,byTool}` | 原样返回 `null` | ❌ |
| `skills()` 返回 null / 抛错 | 空列表 + total 0 | 均返回 `total:0` 的稳定对象 | ✅ |
| `skills()` 返回 `[null,{id:5},"x",{id:"ok"}]` | 过滤坏行不崩 | `TypeError: Cannot read properties of null (reading 'status')`（skillSummaryOf） | ❌ |
| `read()` 返回 null（走 recallOf 兜底） | 空库兜底 | `TypeError: Cannot read properties of null (reading 'store')` | ❌ |
| `recall()` 返回 null | 稳定召回形状 | 原样返回 `null` | ❌ |
| `buildRecall(mock, null)` / `buildRecord(mock, null)` | 可读错误 | `TypeError … reading 'intent' / 'outcome'` | ❌ |
| `buildRecall(mock, {})` / `{intent:""}` / live `{intent:"   "}` | 可读错误“缺少 intent” | 一致抛出 `Error: 缺少 intent` | ✅ |
| `buildRecall(mock, {intent:12345})` | 按字符串处理 | `query:"12345"`，稳定形状 | ✅ |
| `buildRecord(live, {})` / `{intent}` / `{intent,action:null}` | 可读错误 | `Error: intent 与 action 必填` | ✅ |
| `buildRecord(live, outcome:"完美")` | 枚举可读错误 | `outcome 只能是 accepted / success / …，收到：完美` | ✅ |
| `buildRecord(mock, {})` 空意图/空做法 | 与 live 同口径拒绝 | **mock 静默 `{action:"added", G:1}`** | ❌ |
| `buildVerdicts(live, [null,{},{id:"nope",outcome:"bogus"}])` | 逐条 ok=false + 原因 | `id 必填…`、`id 必填…`、`没有这条经验`（3 条全 ok=false，无写入）；`null`/`{}` → `[]` | ✅ |
| `buildVerdicts(mock, [null,{}, {id:"p1",outcome:"bogus"}])` | 逐条 ok=false + 原因 | **全判 `ok:true`（含空 id、非法 outcome）** | ❌ |
| `buildUsageSummary(mock/live)` | `{calls,chars,avgChars,byTool}` | 通过（mock 10 次 / live 21 次） | ✅ |
| `buildPending(mock/live)` | 数组 | 通过 | ✅ |
| `buildSkills(mock/live)` | `{total,summary,skills,tree}` | 通过（mock 5 / sandbox 36） | ✅ |
| `buildRecall(live, {intent:"PPT 页码", limit:"abc"})` | limit 归一 + 可渲染 | 返回 `mode:"skill-trial"` 形状（技能说明书模式，键集与 advantage 模式不同：`skill/candidates/recent/…`，无 `rows`） | ⚠️（形状随 mode 变，需调用方按 mode 分支） |
| `dataSource.rowOf(null)` | 不崩 / 可读错误 | `TypeError … reading 'feedback'` | ❌ |
| `buildExperiences(store.experiences=[null,'x',{id:5},…])` | 过滤坏行 | `TypeError … reading 'deleted_at'`（visibleOf 不过滤） | ❌ |

**B3 计数：37 项里 20 项通过、17 项失败**（其中 6 项同源=null、2 项同源=缺兜底、2 项是“mock 假成功”）。

## B4 长跑（200 recall + 50 record 交替）

同一沙箱（`_tmp\…\b4\exp`，只复制库文件以避免 13k 附件扫描主导趋势），按 R,R,R,R,C × 50 跑满 250 次操作，12.0 s。

| 指标 | 结果 | 判定 |
| --- | --- | --- |
| 操作数 | recall 200 / record 50，全部成功 | ✅ |
| 召回耗时 | avg 36.36 ms、p50 35.80、p95 61.49、max 90.74；前 20% 21.72 → 后 20% 54.85（2.53×） | ⚠️ 见对照 |
| 记录耗时 | avg 38.75 ms、p50 36.76、p95 65.61；趋势 2.38× | ⚠️ |
| **负对照**（库大小固定、200 次纯 recall） | avg 35.93、前 30.79 → 后 38.27，趋势 **1.24×** | ✅ 说明 2.5× 主要是库增长（125→175 条、+19% 字节），不是泄漏 |
| shell 侧 `buildRecall` 10 次 | avg 54.98 ms、趋势 1.05× | ✅ |
| 带 13k 文件真实技能目录的召回 | avg 185.09 ms、p95 235.70、趋势 1.13× | ✅（技能扫描占大头，无随时间退化） |
| 堆内存（每次 force gc 后） | 7.45 → 8.57 MB（+1.12 MB，与库增长同量级） | ✅ 无泄漏 |
| RSS | 61.4 → 188.3 MB；负对照同样 59.0 → 141.4 MB（堆平） | ⚠️ 大 JSON 反复解析的分配器高水位，非句柄/对象泄漏 |
| 活动句柄 | 全程 `_getActiveHandles()=0`、`getActiveResourcesInfo()={}` | ✅ 无句柄泄漏 |
| 锁泄漏 | 250 次操作后 `.lock` 出现次数 = 0；结束时不存在 | ✅ |
| 残留 `.tmp` | 0 | ✅ |
| 库完整性 | JSON 可解析；125 → 175（正好 +50）；类型仍 14（未爆炸）；loop-probe 无重复条目；最后一条落库 | ✅ |
| 库文件 | 452 390 → 538 524 B（+86 KB，+19%） | ✅ |

**B4 结论：无锁/句柄/内存泄漏证据；耗时增长由数据量增长解释（1.24× 对照趋势），库完整性保持。**

---

## Bug 清单

| # | 严重度 | 问题 | 复现 | 位置 |
| --- | --- | --- | --- | --- |
| 1 | **High** | Windows junction 取消注册静默失败：链接删不掉却把 `meta.globalRegistered` 删了 → 残留链接 + 账本失忆 + 再注册报“目标已被占用” + DSH 与经验库双加载同一技能 | `registerSkillGlobally` → `unregisterSkillFromDsh` 返回 `removed:false` 且 `dsh-home/skills/叶丙` 仍在；紧接再 register → `目标已被占用（不是经验库的链接）`；`listSkills({onlyLocal:true})` 又把该技能放回召回池 | `kernel/skills.js:591`（`isSymbolicLink() \|\| readlinkSync()` 组合），`:616`（无条件删 meta），`:550`/`:558`（注册判重同因），`:84-91`（`pathIsLink` 同一假设） |
| 2 | **Medium** | 六个 `build*` 接口拿到 `null` source 直接 `TypeError`，不是可读错误（无 code/message） | `buildPending(null)`、`buildVerdicts(null,[])`、`buildUsageSummary(null)`、`buildRecall(null,{intent})`、`buildRecord(null,{})`、`buildSkills(null)` | `ui/shell.js:300,305,311,380,390,361` |
| 3 | **Medium** | `buildSkills` 被坏行打崩：`safeSkills` 只兜 `skills()` 抛异常，不校验行本身；`null` 行在 `skillSummaryOf`/`decorateSkillRows` 上炸 | 源返回 `[null,{id:5},"x",{id:"ok"}]` → `TypeError … reading 'status'`（`/skills` 页 500） | `ui/shell.js:213-229`、`:357` |
| 4 | **Medium** | mock 源“假成功”：`record` 不校验必填、`verdicts` 对 null/空 id/非法 outcome 一律 `ok:true` → 与 live 契约漂移，界面演示与契约测试都被误导 | `buildRecord(mock,{})` → `{action:"added"}`；`buildVerdicts(mock,[null,{}, {id:"p1",outcome:"bogus"}])` → 3 条全 `ok:true` | `ui/mock.js:584-604`、`:559-561` |
| 5 | **Low-Medium** | 损坏/缺失 `skill.json` 被静默当默认账本，`validateAllSkills` 报 0 条问题 → confidence/obstacles/files 丢光且无人知晓 | 造 `skill.json` 为半截 JSON / `null` / 缺失，`listSkills` 正常、`validateAllSkills()` 返回 `[]` | `kernel/skills.js:152-158`（`readJsonFile` 吞异常返回 null）、`:240-258`（normalizeMeta 补默认）、`:1130-1180`（校验只看归一化结果） |
| 6 | **Low** | `buildPending` / `buildUsageSummary` / `buildRecall` 对源返回的 `null` 原样透传，形状不稳定（界面需自己判空） | `buildPending({pending:()=>null})` → `null`；`buildUsageSummary({usageSummary:()=>null})` → `null`；`buildRecall({recall:()=>null},{intent})` → `null` | `ui/shell.js:300-315`、`:385` |
| 7 | **Low** | `buildRecall/buildRecord(source, null)`：默认参数只对 `undefined` 生效，`null` 直接炸 TypeError | `buildRecall(mock, null)` → `… reading 'intent'`；`buildRecord(mock, null)` → `… reading 'outcome'` | `ui/shell.js:380`、`:390` |
| 8 | **Low** | 崩溃残留的 `<file>.<pid>.<ts>.tmp` 永不清扫，长期堆积（每次约库大小） | 手工放 `exp-lib.json.99999.*.tmp` → 一次成功写入后仍未清理 | `kernel/store.js:392`、`:419-425` |
| 9 | **Low** | 附件字节预算在“同名附件覆盖”时重复累加：实际 4.5 MB 就撞 8 MB 上限 | 3×1.5 MB 连续 attach 同一批 → 第二次抛 `附件总量不能超过 8MB（当前 7.5 MB）`，而磁盘只有 4.5 MB | `kernel/skills.js:477`（初始 total）、`:507`（覆盖后仍 `total += size`） |
| 10 | **Low** | shell/data-source 对畸形 store 行不做防御（`rowOf(null)`、`visibleOf` 遇 null 行、`buildExperiences`） | `rowOf(null)` → `TypeError … reading 'feedback'`；`buildExperiences` 喂 `[null,'x']` → `… reading 'deleted_at'` | `ui/data-source.js:69-112`、`:110-113`；`ui/shell.js:268-285` |

> 说明：Bug 1 与本机 Node v24 的 junction 语义绑定（`fs.readlinkSync` 对 junction 抛 `EINVAL`、`fs.unlinkSync` 抛 `EPERM`、只有 `fs.rmdirSync` 能删），代码里“读 readlink 判链接”的注释假设在此环境不成立；但**删除失败后仍然清 meta、且不报错**属于代码侧缺陷，换环境也只是概率问题。

---

## 结论

1. **套件层级本身是稳的**：3 层目录、同名 leaf 歧义、精确/裸 slug 解析、第 41 个附件登记与磁盘 sha256 全一致、单/批量导入幂等——B1 的 22 项结构能力全部通过。
2. **最大的真 bug 在“全局注册/取消注册”这一对动作上**（Bug 1，High）：取消注册静默半成功，直接后果是残留链接 + 账本丢失 + 重复注册报错 + 同一技能被 DSH 与经验库双加载。冻结代码自带的 `skill-global.test.mjs` 在本机 8 项里挂 4 项，属可复现回归面。
3. **崩溃一致性基本达标**（18/20）：不静默清空、只读/占用失败不破坏原文件、锁必释放、10s 超时信息可读、半截库有可读错误；缺口是残留 `.tmp` 不清理与坏账本无诊断。
4. **接口契约最薄**（20/37）：`null` 源、坏行、"假成功"的 mock 都会把界面层的错误变成 `TypeError` 或静默成功——这是最容易被真实数据触发的一类问题（Bug 2/3/4）。
5. **长跑无泄漏**：250 次操作后锁/句柄/临时文件全 0，堆与库增长同量级，耗时增长被负对照归因于数据量；带 13k 附件目录的召回 ~185 ms 主要在技能扫描，未随时间退化。
6. 真库全程只读，首尾 SHA256 与 `skills/` 树指纹完全一致，未外溢到真 `~/.dsh`。
