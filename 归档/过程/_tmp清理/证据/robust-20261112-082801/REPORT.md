# dsh-Engram 0.13.0 代码健壮性 + 对抗测试报告

- 被测代码：`git -C C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev archive 9e5e15d`（commit `9e5e15d`，package version 0.13.0）
- 冻结副本：`C:\Users\yh\WorkDeepSeek\插件\_tmp\robust-20261112-082801\code`（**全程只从这里 import**）
- 沙箱库：`C:\Users\yh\WorkDeepSeek\插件\_tmp\robust-20261112-082801\exp`（真库 exp-lib.json + skills/ 的副本，13,176 个文件）
- 脚本：`_tmp\robust-20261112-082801\_lib\t1.mjs … t9.mjs`；日志：`_tmp\robust-20261112-082801\logs\*.log`；原始结果：`_tmp\robust-20261112-082801\out\*.json`
- 执行方式：`node tN.mjs`，`createEngine({ dataDir })` / `kernel/*.js` 直连；未改代码、未提交、未安装
- 沙箱限制备注：本沙箱禁止管道 stdio（`spawn … stdio: pipe` → EPERM），worker 一律 `stdio: inherit` + 结果写文件；真实多进程并发不受影响

## 0 冻结副本出处校验

zip 解开后与 git blob 逐字节比对（10 个关键文件），**行尾差异（LF↔CRLF）之外完全一致**：

| 文件 | blob 字节 | 副本字节 | 归一后一致 |
|---|---|---|---|
| kernel/store.js | 102,447 | 104,496 | ✅ |
| kernel/skills.js | 64,755 | 66,219 | ✅ |
| kernel/tools.js | 39,888 | 40,540 | ✅ |
| kernel/engine.js | 4,015 | 4,117 | ✅ |
| kernel/cluster.js | 13,432 | 13,698 | ✅ |
| kernel/session.js / retrieval.js / plugin.js / index.js / package.json | — | — | ✅ |

## 1 真库只读凭证（开始 / 结束各自量，自己比对）

| 指标 | 开始（08:30:01） | 结束（08:37:24） | 结论 |
|---|---|---|---|
| `C:\Users\yh\WorkDeepSeek\.exp\exp-lib.json` SHA256 | `2499858ABF60EA3072A7D778389874B5477C2D1D097CDB4518E2F4DB2B6C2ACA` | 同值 | **未变** |
| exp-lib.json 大小 / mtime | 443,540 B / 2026-11-11 23:26:15 | 443,540 B / 同 | 未变 |
| skills/ 文件数 | 13,176 | 13,176 | 未变 |
| skills/ 指纹（相对路径+大小+SHA256 清单的 SHA256） | `F4181D442C396699DA36C4633C855FBE58C3B47A1DF31871705E11815CE1C37B` | 同值 | **未变** |

注：`.exp` 自己的 git 工作树在测试**之前**就是 `M exp-lib.json / M plugin-apply.log / M usage.jsonl`（HEAD `791b0e2`，文件 mtime 2026-11-11 23:26），不是本次测试造成的；本次前后哈希/指纹一致可证。

## 2 用例表

| 编号 | 操作 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| T1 | 并发写：4 个独立 node 进程 × 8 条不同记录 | 新增 32、id 唯一、无 JSON 损坏、无 .tmp/.lock 残留 | 32/32 成功；123→155 行；类型 14→18；id 唯一 32/32；无残留；耗时 2.5s | PASS |
| T2 | 高频读（1 进程）+ 并发写 40 条 | 0 失败、无空库快照、无 .tmp 残留 | 235 次读（5s，47 次/秒）0 失败；读到行数 123→163，min=123、空库 0；另 24 次原始文件解析 0 错；写 40/40；无 .tmp | PASS（速率未达 200/s，见 O1） |
| T3 | 非法入参 31 项（缺 intent/action、1 万字符 intent、outcome 非法、verdicts 非法/不存在 id、limit 0/-1/99/字符串、cluster 不存在、dimensions 4 个/超长、artifacts 10 个/不存在路径、feedback/consolidate/type 非法） | 明确拒绝或明确降级；不崩、不写坏 | 31/31；抛错类 12 项全部明确抛错；其余静默夹取（limit→3/1/8/3/2/3、dimensions→3 个、artifacts→5 个、context→5 个）但回执形状正常；每步后库完整 | PASS |
| T4 | 损坏输入：库文件半截 JSON / 会话 JSONL 截断+非 JSON / sessionsRoot 不存在 / 库不存在 | 半截库抛错而非返空库；坏会话不崩；缺目录降级 | 9/9；半截库 readStore 抛错（301ms，10 次重试）；recall/record 也抛错且**坏文件逐字节未被改写**；snapshot() 标 corrupt=true；坏 JSONL 4/4 好行可用、1 条坏行跳过且仍绑上 turn；sessionsRoot 不存在 → 绑定 null、写入正常；库不存在 → 空库 | PASS |
| T5 | 幂等：同做法连记 3 次；verdicts 同 id 回填 2 次 | hits 递增不重复建条；回填覆盖或明确报错、不写坏 | 3 次同 id `ex_8c93…`、hits 1→2→3、行数只 +1、action added/updated/updated；回填 success→failed 覆盖成功（G 0.8→-0.6）、再回填幂等、history 3 条、仍 1 行 | PASS |
| T6 | 规模压力：真库 + 连续 200 条（不同意图）+ 60 次召回 | 完整、P50/P95、无超长回执、无明显变慢 | 200/200，行数 123→323，库 982,194 B；record P50 **55ms** / P95 65ms / max 100ms，总 11.1s；recall P50 **144ms** / P95 157ms / max 208ms；回执 max 6,048 字符、avg 2,268、**>10k 的 0 条**；完整性通过、无残留 | PASS |
| T7 | 技能 git：5 分钟前 / 刚刚 / 11 分钟前的 index.lock | 5 分钟前应清锁并提交成功；刚刚不得误删、提交失败但不破数据 | 5 分钟前：**未清锁、提交返回 false、锁仍在**；刚刚：未误删、返回 false、SKILL.md/skill.json 完好、提交数不变；11 分钟前：清锁并提交成功 | **FAIL（1 项）** → B1 |
| T7b | 写盘锁：新鲜锁 / 90 秒残留锁 | 新鲜锁明确拒绝、不删别人的锁；残留锁清除 | 新鲜锁 10,016ms 后抛「经验库正被另一个进程写入」，锁保留、库不变、无 .tmp；90s 残留锁被清并写入成功 | PASS |
| T8 | 数据完整性：10 个沙箱库（每步后） | JSON 可解析、id 唯一、G∈[-1,1]、指针不悬空、usage.jsonl 每行合法 | 10/10 通过；t6 的 usage.jsonl 261 行全部合法 JSON；召回 evidence id 无悬空；t4a 故意损坏夹具确认未被插件改写 | PASS |
| T9 | 结构漂移（JSON 合法但类型不对）：experiences 是对象 / types 含 null / types 缺失 / experiences 混脏 | 报错或明确告警，不能静默吞数据 | 用例 1、2 FAIL（B2、B3）；用例 3 能读能写但旧行 typeId 悬空（B4）；用例 4 过滤脏行正确 | **FAIL（2 项）** |

### T3 关键子用例（节选）

| 子用例 | 期望 | 实际 |
|---|---|---|
| record({}) / 缺 intent / 缺 action / 全空白 | 拒绝 | 均抛 `intent 与 action 必填` |
| intent 9,995 字符 | 拒绝或截断 | 接受，原样落库 9,995 字符（无上限，见 O3） |
| outcome「完美」/「SUCCESS」 | 拒绝 | 抛枚举提示，不落库 |
| verdicts 非法 outcome / 不存在 id / 空 id / [null,42,"x"] | 逐条明确失败 | 不抛错，回执 `{ok:0, failed:[{id,error}]}`，库不变 |
| verdicts 传字符串 "abc" | 忽略 | 忽略，回执无 verdicts 字段 |
| limit 0 / -1 / 99 / "abc" / 2.7 / null | 夹取或拒绝 | 3 / 1 / 8 / 3 / 2 / 3，均 ≤8，不抛错 |
| cluster 不存在 | 明确拒绝 | 抛 `没有这个簇：…（用 exp_type list 看现有类型）` |
| dimensions 5 个（含 80 字符） | 夹取 | 存 3 个、每个 ≤24 |
| artifacts 10 个（路径都不存在，cwd 不存在） | 夹取、不崩 | 存 5 个，无异常 |
| feedback 不存在 id / result 非法 | 拒绝 | 均明确抛错 |
| consolidate 缺 intent / 无同族样本 | 拒绝 / 跳过 | 抛 `intent 必填` / 返回 `{action:'skipped'}` |
| exp_type 建空名 | 拒绝 | 抛 `类型名无效（2–16 个字符）` |

### T7 明细

| 步骤 | 期望 | 实际 |
|---|---|---|
| 0 基线提交 | 成功 | true，commits=1 |
| 1 5 分钟前 index.lock | 清锁并提交成功 | **false（未清锁）、锁仍在、commits 仍 1** |
| 1b 手动清锁后补提交 | 成功 | true（证明数据没坏，只是没清锁） |
| 2 刚刚创建的 index.lock | 不误删、提交失败、数据不坏 | false、锁仍在、SKILL.md/skill.json 完好、commits 不变 |
| 2b 清锁后补提交 | 成功 | true |
| 3 11 分钟前 index.lock（对照） | 清锁成功 | true、锁已删、commits=4；`git fsck` 干净 |

### T9 明细

| 用例 | 期望 | 实际 |
|---|---|---|
| 1 `experiences` 是对象 `{0:…,1:…}`（2 条） | 报错或告警 | readStore **静默返回 0 行**；再 record 一次后文件被重写为 **1 行**，原 2 条丢失 |
| 2 `types` 含 `null` | 干净报错 | 抛裸 `TypeError: Cannot read properties of null (reading 'id')` |
| 3 `types` 整个缺失 | 能读，旧行 typeId 需明确处理 | 能读能写；但 6 行里 **5 行 typeId 悬空**（ty_ops/ty_code…），无告警 |
| 4 `experiences` 混入 null/'x'/42 | 过滤脏行 | 过滤后保留 1 条 |

## 3 Bug 清单

### B1（中）技能 git 的 index.lock 残留阈值写成 10 分钟，5 分钟前的锁不清 → 技能提交在 10 分钟窗口内持续失败
- 复现：`_lib\t7.mjs` 步骤 1（`cases\t7`）；`commitSkills` 返回 `false`、`.git\index.lock` 仍在、commit 数不增
- 位置：`kernel/skills.js:970`（注释「超过 60s 的视为残留」）vs `kernel/skills.js:974`（实际 `> 600000`）
- 旁证：同仓 `kernel/store.js:323` 的写盘锁 `STALE_LOCK_MS = 60000`，两者本应对齐
- 影响：`createSkill / exp_consolidate / exp_skill_attach / forgetSkill` 的提交返回 false → `skill.json` 的 `pendingCommit=true`（召回回执 `pendingSkills` 可见），最长 10 分钟；数据本身不丢
- 判定：锁残留/死锁（10 分钟窗口），与规范「5 分钟前的锁应清掉」不符

### B2（高）`experiences` 结构漂移时 readStore 静默返回空库，下一次写入把原文件覆盖 → 可恢复数据被抹掉
- 复现：`_lib\t9.mjs` 用例 1（`cases\t9-experiences-object`）：文件里 `experiences` 是对象（2 条），`readStore` 返回 0 行且不报错；再 `record` 后文件只剩 1 行
- 位置：`kernel/store.js:280`（`Array.isArray(raw.experiences) ? raw.experiences.filter(...) : []`）；违背 `kernel/store.js:258-259` 的自我约定「绝不静默返回空库——空快照被未加锁的读改写路径写回，会把整库清空」
- 判定：静默错误 + 数据写坏（唯一能造成数据丢失的 bug，需外部/旧版本先把结构写坏）

### B3（低）`types` 含 null 时抛裸 TypeError，错误信息不指向「库结构损坏」
- 复现：`_lib\t9.mjs` 用例 2（`cases\t9-types-null`）
- 位置：`kernel/store.js:279`（types 映射原样保留 null）→ `kernel/cluster.js:149`（`String(type.id)`），由 `kernel/store.js:313` 的 `ensureClusters` 触发
- 判定：崩溃式报错 + 误导性输出（可捕获，无数据破坏）

### B4（低）`types` 缺失/被清空时旧经验的 typeId 悬空，无修复无告警
- 复现：`_lib\t9.mjs` 用例 3（`cases\t9-types-missing`）：6 行里 5 行 typeId 指向不存在类型
- 位置：`kernel/store.js:279`（types 回退为单个系统类型，不校验 `experiences[].typeId`）；`kernel/cluster.js:150` 只把未知 typeId 归入 `ty_other` 统计，行上字段原样保留
- 判定：数据完整性（悬空指针）静默；T8 的「指针不悬空」在该场景不成立

## 4 观察（不计入 bug）

- **O1 读路径成本**：`readStore` 19ms@123 行、24.7ms@323 行（同文件裸 `JSON.parse` 仅 7.7ms），因为它每次读都重算簇签名（`kernel/store.js:313` → `kernel/cluster.js:144` / `:50`）。所以 T2 的「~200 次/秒读」在这台机器上物理达不到：单进程读上限 ~47 次/秒（235 次读 / 5s，0 失败，结论仍成立）。record 55–66ms/条、recall P50 144ms 都受这一层拖累。
- **O2 技能扫描**：recall 的 144ms 里有 74–81ms 是 `listSkills` 扫 13,176 个文件（28 个技能，`kernel/skills.js:376`），库增大时技能树比经验条数更影响召回。
- **O3 无长度上限**：9,995 字符的 intent 原样落库（不截断），单条可把库撑大约 10KB；召回回执仍只有 1.9k 字符（note 300 字截断生效），未出现超长回执。
- **O4 corrupt 快照**：`engine.snapshot()` 遇坏库返回空 store，但 `corrupt=true`/`parseError` 都有，不会当正常空库用（可接受）。
- **O5 写盘锁语义正确**：新鲜锁 10,016ms 后明确抛错、不删别人的锁；60s 以上残留锁被清（`kernel/store.js:323/341`）。与 B1 的 600s 形成不对称，佐证 B1 是阈值笔误。
- **O6 损坏文件延迟**：半截库上 `readStore` 要 301ms 才抛错（10 次×20ms 重试），真损坏也吃满 300ms；属「区分瞬时占用 vs 真损坏」的代价。
- **O7 并发 append**：4 进程并发写 + 并发写 usage.jsonl（t6 261 行）全部是合法 JSON，无交错坏行。
- **O8 spawn 降级未用到**：沙箱禁管道但允许 `stdio: inherit`，真 4 进程并发跑通，不需要「两进程交替」最小复现。

## 5 结论

- 核心写路径（目录锁 + 同目录 rename + 读失败重试 + 坏文件不覆盖）在真并发与真规模下**稳健**：32/32、40/40、200/200 全部落库不丢，0 空快照、0 .tmp/.lock 残留，10 个沙箱库全量完整性通过，真库前后哈希/指纹完全一致。
- 4 个 bug 全在边界：**B2 是唯一能造成数据丢失的**（需外部先把 `experiences` 写成非数组），**B1 是阈值笔误**导致的 10 分钟提交死锁窗口，**B3/B4** 是损坏数据的报错质量与悬空指针。
- 建议修复优先级：**B2 > B1 > B4 > B3**。
  - B2：`raw.experiences` 存在但非数组时抛错（或标记 corrupt 并禁止回写），参照 ENOENT/解析失败的处理。
  - B1：`600000` → `60000`，或若 10 分钟是有意（对齐 `gitRun` 的 300s 超时）就把注释与规范一起改，去掉「60s」表述。
  - B3：`types` 过滤非对象项并给明确错误。
  - B4：读库时校验 `experiences[].typeId`，悬空时回填系统类型（或至少 audit 告警）。
