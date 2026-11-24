# Engram 扩展点复验报告 — extd-b（独立复验）

- 时间：2026-11-12 10:14–10:19（Asia/Shanghai）
- 复验员：独立复验测试员（不参与实现）
- 被测代码（冻结）：`git -C C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev archive de295a3`
  - HEAD = `de295a3b5a9728a8ecaa3c4e4174ee41aecf2be9`，`git status --porcelain` 空（未改代码、未提交）
  - 解包：`_tmp\extd-b-20261112-101423\code\src`（127 文件），`src.zip SHA256 = 0BDC26C30BEB6AC694FA719B92ECA2BBB3005A1C29DE5722C68C843B6F36AAB6`
  - 所有 import 均指向该解包目录（`import(pathToFileURL(code/src/...))`），未从工作树或已安装插件取代码
- 沙箱：`_tmp\extd-b-20261112-101423\`（`exp\` = exp-lib.json 副本 + skills/ 副本 13176 文件；`work\` = 各用例独立数据目录）
- `DSH_HOME` 全程指向沙箱；实测真实 `~/.dsh/skills` 无今日写入（4 项 mtime 仍为 10-26 / 11-10）
- 检查总数 140，失败 4（全部集中在第 4 项接口契约）

## 一、逐项结论总表

| # | 必验项 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| 1 | junction 失败路径 | 抛「目标已不是链接」/登记保留/文件不删/恢复后可取消 | 16/16 全部符合 | **PASS** |
| 2 | register 幂等与崩溃认领 | 3 轮全成功；删 globalRegistered 后 register 成功不报占用 | 23/23 全部符合 | **PASS** |
| 3 | 同名附件 | 同批同名明确报错；跨调用替换允许、预算不双计 | 20/20 符合；同批失败会留一个未登记残留文件（L-1） | **PASS（附 L-1）** |
| 4 | 接口契约 | 9 个 build*/visibleOf/detailOf 对 null 源、null 行、缺字段不抛 TypeError | 36/40；`buildState`(null 行) 抛 TypeError，另 3 个非必验 build* 也抛 | **FAIL** |
| 5 | 崩溃收尾 | 旧 tmp 清 / 新 tmp 留 / 坏账本打标 / 半截库抛错不覆盖 | 24/24 全部符合 | **PASS** |
| 6 | 并发 | 4×10 写不丢、无锁与 tmp 残留；只读目标写失败不破坏原文件 | 17/17 全部符合 | **PASS** |

## 二、逐项明细

### 1. junction 失败路径（t1-junction，16/16 PASS）

路径：`_tmp\extd-b-20261112-101423\work\t1`，`DSH_HOME=work\t1\home`

| 期望 | 实际 | 结论 |
|---|---|---|
| register 成功、目标为链接 | `registered=true, mode=junction`，`pathIsLink(target)=true` | PASS |
| `fs.rmdirSync(target)` 删 junction 后目标消失 | `existsSync=false` | PASS |
| 同路径写普通文件后 unregister 抛错 | `Error: 目标已不是链接：…（登记已保留，确认后手动处理再重试）` | PASS |
| 登记保留 | `globalRegistrationOf(skill) !== null`，磁盘 `skill.json` 仍含 `globalRegistered` | PASS |
| 用户文件不被删 | 内容仍为 `USER-OWNED-FILE`，仍是普通文件 | PASS |
| 恢复链接后可再取消 | `removed=true`，链接已删除，登记清空，源目录 `SKILL.md` 完好（未被递归删） | PASS |

### 2. register 幂等 / 崩溃认领（t2-register，23/23 PASS）

| 期望 | 实际 | 结论 |
|---|---|---|
| 3 轮 register→unregister→register 全成功 | 3 轮 × 3 调用均 `ok`，每轮末 `pathIsLink=true` | PASS |
| 手工删 `globalRegistered`（模拟崩溃）后 register 不报占用 | 无异常，`registered=true, mode=junction`，账本重新登记 | PASS |
| 认领而非复制 | `home\skills` 下仍只有 1 项，无副本 | PASS |
| 目标被外部删掉后 register 重建 | 重建成功，`pathIsLink=true` | PASS |

### 3. 同名附件（t3-attach，20/20 PASS，附 L-1）

| 期望 | 实际 | 结论 |
|---|---|---|
| 一次 attach 两个不同目录同名 `run.mjs` → 明确报错 | `Error: 同一次 attach 里有同名附件：scripts/run.mjs（改名或分两次调用）` | PASS |
| 不静默覆盖 | 磁盘残留为第一份 `AAA-FROM-A`，第二份被拒；登记表 0 条、`skill.json` 无 `run.mjs`、SKILL.md 无脚本清单 | PASS（残留见 L-1） |
| 跨调用同名替换允许 | `files.length=1`，内容换成 `BBBBB-FROM-B`，`bytes=12`、`sha256` 同步更新 | PASS |
| 预算不双计 | 4×1.9MiB（`total=7969176`）后同名替换 1.9MiB：不报 8MB 超限，`total` 仍 7969176，仍 4 条登记，内容已换 | PASS |

### 4. 接口契约（t4-contract，36/40，4 FAIL）

覆盖 9 个必验入口：`buildState / buildExperiences / buildSkills / buildPending / buildVerdicts / buildUsageSummary / buildRecall / buildRecord / buildValidate`，外加 `buildSettings / buildGraph / buildTypeOp / buildConsolidate` 与 `visibleOf / detailOf / sortRows`。

| 期望 | 实际 | 结论 |
|---|---|---|
| `buildState(null)` / read 抛错 / read 返回 null / store={} / 缺字段行 | 均返回可渲染结构，`totals.all` 为数字 | PASS |
| **`buildState`（store.experiences 含 null 行）** | **`TypeError: Cannot read properties of null (reading 'deleted_at')`** | **FAIL（B-1）** |
| `buildExperiences(null/null params/null 行/缺字段)` | 均不抛 | PASS |
| `buildSkills(null / read 抛错 / skills() 抛错 / 垃圾行)` | 均返回 `{skills:[],tree:[]}` | PASS |
| `buildPending(null)` → `[]` | `[]` | PASS |
| `buildUsageSummary(null)` → `calls=0` | `{calls:0,…}` | PASS |
| `buildValidate(null)` → `problems=[]` | `[]` | PASS |
| `buildVerdicts/buildRecall/buildRecord` (null) 抛显式 Error 而非 TypeError | `当前数据源不支持判定回填 / 检索 / 写入经验` | PASS |
| **`buildSettings(null)`** | **TypeError（`reading 'settings'`）** | **FAIL（B-2，非必验项）** |
| **`buildGraph(null)`** | **TypeError（`reading 'skills'`）** | **FAIL（B-3，非必验项）** |
| **`buildTypeOp(null)`** | **TypeError（`reading 'typeOp'`）** | **FAIL（B-4，非必验项）** |
| `visibleOf(null/undefined/{}/null 行)` | 全部安全，null 行被过滤 | PASS |
| `detailOf(null,x)` / `{experiences:[null]}` / 缺字段行 / id=null | 全部安全（null 或命中行） | PASS |

### 5. 崩溃收尾（t5-crash，24/24 PASS）

| 期望 | 实际 | 结论 |
|---|---|---|
| 11 分钟旧 `exp-lib.json.*.tmp` 写入后被清 | 写后 `existsSync=false` | PASS |
| 新 tmp（30 秒）不被误删 | 仍在，内容 `fresh` 未被动 | PASS |
| 坏 `skill.json` → `meta.corrupt` + 正文可用 | `corrupt=true`，`metaError` 含「技能账本损坏」；name/description/body 均来自 SKILL.md | PASS |
| `validateAllSkills` 报账本损坏 | 该 slug 出现在 problems 里，问题文本含「账本损坏」 | PASS |
| 半截库读取抛错、不返回空库 | `Error: 经验库读取失败（文件可能正被写入）：Unexpected end of JSON input`（非 TypeError） | PASS |
| 抛错不覆盖原文件 | SHA256 前后一致，内容仍为半截原文；读失败使读改写路径被阻断（`blocked`） | PASS |
| 结构损坏（experiences 非数组）与 0 字节库 | 均抛显式 Error，原文件字节未变 | PASS |

### 6. 并发（t6-concurrency，17/17 PASS）

| 期望 | 实际 | 结论 |
|---|---|---|
| 4 进程 × 10 写 | 4 进程 exit=0，自报 40 条 | PASS |
| 不丢 | 落库 40 条，intent 唯一 40、id 唯一 40 | PASS |
| 无锁 / tmp 残留 | 数据目录仅 `exp-lib.json`（无 `*.lock`、无 `*.tmp`），可解析 | PASS |
| 只读目标写入失败 | `Error: 经验库写入被占用（rename 重试 20 次仍失败）：EPERM …（606ms）` | PASS |
| 不破坏原文件 | SHA256 与大小前后一致，无 tmp/锁残留，原 1 条内容仍可读 | PASS |
| 恢复可写后正常写入 | 写入成功，条数 2 | PASS |

> 注：首版并发用例用 `spawn(..., {stdio:'pipe'})` 捕获子进程输出，命中沙箱 EPERM（命名管道限制），改为 `stdio:'ignore'` + 子进程写回报文件后通过。此为**测试环境限制，非被测代码缺陷**。

## 三、Bug 清单

| ID | severity | 问题 | 复现 | file:line |
|---|---|---|---|---|
| B-1 | **Low（必验项不达标）** | `buildState` 在 `store.experiences` 含 `null` 行时抛 TypeError（统计阶段先炸） | `shell.buildState({read:()=>({store:{experiences:[null]}})})` → `TypeError: Cannot read properties of null (reading 'deleted_at')` | 抛出点 `ui/data-source.js:315`（`statsOf` 内 `all.filter((item) => item.deleted_at)`），调用链 `ui/shell.js:254`；同类隐患 `ui/shell.js:271-273`（`experiences.filter((item) => item.deleted_at)` 未做对象判空） |
| B-2 | Low（非必验项） | `buildSettings(null)` 直接读 `source.settings` | `shell.buildSettings(null)` → `TypeError: Cannot read properties of null (reading 'settings')` | `ui/shell.js:479` |
| B-3 | Low（非必验项） | `buildGraph(null)` 直接读 `source.skills` | `shell.buildGraph(null)` → `TypeError: Cannot read properties of null (reading 'skills')` | `ui/shell.js:498` |
| B-4 | Low（非必验项） | `buildTypeOp(null)` 直接读 `source.typeOp` | `shell.buildTypeOp(null)` → `TypeError: Cannot read properties of null (reading 'typeOp')` | `ui/shell.js:468` |
| L-1 | Low（观察项，非需求违背） | 一次 attach 因同名被拒时，**先前项已落盘**，留下 `scripts/<name>` 未登记孤儿文件（登记表/SKILL.md 均无记录） | `attachSkillFiles(dd,'s',[A/run.mjs,B/run.mjs])` 抛错后 `scripts/run.mjs` 存在且内容为 A 版，`meta.files.length=0`；后续 attach 不会自动清它 | `kernel/skills.js:503`（同名拒绝）与 `kernel/skills.js:509-511`（循环内逐项 copy，先拷后校验下一项）；建议先整体校验 sources 再落盘 |

补充说明（不构成 Bug，供参考）：
- B-1..B-4 在真实 UI 数据路径上**不可达**——`readStore`（`kernel/store.js:291-293`）与 `buildSkills` 的 `safeSkills` 都已过滤非对象行，`createSource` 不会返回 null 源。故均为契约健壮性缺口，非现网故障。
- `buildVerdicts / buildRecall / buildRecord / buildConsolidate` 对 null 源抛的是显式业务 Error（含中文提示），符合「不抛 TypeError」的契约要求。

## 四、真库指纹自比（只读红线）

| 项 | 开始（10:14 首条命令） | 结束（10:19 收尾） | 自比 |
|---|---|---|---|
| `exp-lib.json` SHA256 | `5A92B7CA7866D8FDFAF714B00C7781C6CAC8B625A8FE47A7DF86159C5F63A99E` | `5A92B7CA7866D8FDFAF714B00C7781C6CAC8B625A8FE47A7DF86159C5F63A99E` | 一致 |
| `exp-lib.json` 大小 / mtime | 455586 / `2026-11-12T10:13:55.0217582+08:00` | 455586 / `2026-11-12T10:13:55.0217582+08:00` | 一致 |
| `skills/` 文件数 / 总字节 | 13176 / 41298740 | 13176 / 41298740 | 一致 |
| `skills/` 聚合指纹 aggSHA256 | `7e6d3c9c779f9c4d7359433597363e12d857d6db50fc49dbd4c1e58986752d5f` | `7e6d3c9c779f9c4d7359433597363e12d857d6db50fc49dbd4c1e58986752d5f` | 一致 |
| `.exp` 目录内其它文件 | 备份 2 个、plugin-apply.log、usage.jsonl 均未变；`.locks` 为空 | 同左 | 一致 |

- `exp-lib.json` mtime 停留在 10:13:55（早于复验开始），可确认全程零写入。
- 未调用任何写库工具（`exp_record` 等一个都没用），未向真实 `~/.dsh/skills` 写任何链接。

## 五、结论

1. 上一轮 ext-b 的 6 个未关闭项中，**5 项完全关闭**：junction 失败路径、register 幂等/崩溃认领、同名附件（含预算不双计）、崩溃收尾（tmp 清理 / 坏账本 / 半截库）、并发与只读目标保护。
2. **第 4 项接口契约未完全关闭**：必验清单里的 `buildState` 对「null 行」仍抛 TypeError；另有 3 个不在必验清单内的 `build*`（`buildSettings`/`buildGraph`/`buildTypeOp`）同样抛 TypeError。四者均为**契约级健壮性缺口，实际数据路径不可达**，severity 全为 Low。
3. 冻结代码 `de295a3` 与测试期间表现一致，未修改、未提交、未安装；真实经验库与全局技能目录零改动（指纹前后自比一致）。
