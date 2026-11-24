# Engram 扩展场景测试报告（ext-a，2026-11-12）

## 0 冻结与红线

| 项 | 值 |
|---|---|
| 被测提交 | `36e991e9096347cceb9b7598b6633da3f1e202d2`（`git archive 36e991e`） |
| 解包目录（唯一 import 源） | `C:\Users\yh\WorkDeepSeek\插件\_tmp\ext-a-20261112-091857\src` |
| 沙箱根 | `...\_tmp\ext-a-20261112-091857`（`exp` 为主沙箱，另设 `exp-a1`…`exp-a4` 隔离副本） |
| 运行方式 | `node` v24.22.0，`createEngine({dataDir, config})` headless；会话用 DSH v4 JSONL 仿真文件注入 `sessionsRoot` |
| 代码改动 / 提交 / 安装 | 无（只新增测试脚本与沙箱副本） |

### 真库指纹（开始 / 结束各自测量后自比）

| 指纹 | 开始 | 结束 | 自比 |
|---|---|---|---|
| `C:\Users\yh\WorkDeepSeek\.exp\exp-lib.json` SHA256 | `9669FA142956FB53352E407B99DB4E81379725A0BFDB12FFCBCE8FB2C1E12F76`（452390 B） | 同左 | 相同 |
| `skills/` 指纹（13176 文件，路径+大小+内容 SHA256 聚合） | `A050C28172EA5B8D2E0D5F5DA7B97040CE55A1EDAFE7ED18E83CBB236B08EB0B` | 同左 | 相同 |

真库目录 mtime 未变（`exp-lib.json` 仍为 2026-11-12 09:04:43）；所有 engine 实例的 `dataDir` 均指向沙箱副本。

---

## A1 多会话交叉

构造：`sessionsRoot` 下两个工作区、`session-A` / `session-B` 各含 DSH v4 事件；用文件 mtime 控制“最近会话”顺序。

| # | 期望 | 实际 | 结论 |
|---|---|---|---|
| A1-1 | 独占 tool/call 的记录只挂自己会话的 turn | `sessionId=session-A, turn=1` | ✅ 通过 |
| A1-2 | A 的待判定挂 `session-A/turn4` | 同左，`verdict=pending` | ✅ 通过 |
| A1-3 | B 的召回看不到 A 的 pending | B 回执出现 A 的行，brief=`上一轮：A1 隔离任务：A 的待判定 → 用户：A 的后续反馈：这张图偏亮` | ❌ 失败（跨会话泄漏） |
| A1-4 | B 不能回填 A 的 pending | `ok=true`，A 的行被改成 `decided`、G=0.8 | ❌ 失败（跨会话写） |
| A1-5 | 同名 intent/action 时挂“调用方会话” | 两会话都有同参 tool/call，记录被挂到 `session-B/turn7`（只因 B 文件更新） | ❌ 失败（无法识别当前会话） |
| A1-6 | 误绑后不应引用别的会话原话 | A 的 pending brief=`上一轮：A1 同参任务 → 用户：B 同参后续：按 B 的色调` | ❌ 失败 |
| A1-7 | 同会话连记 3 条 pending 只留 2 条 | pending=2，逐条 `skipped,pending,pending` | ✅ 通过 |
| A1-8 | 两进程同会话并发写 8 条不丢 | 新增 8，两子进程各 4 条（`session-A#11–14` / `#21–24`），pending=2 | ✅ 通过（目录锁有效） |
| A1-9 | 回填后 pending 清零 | ok=2，pending=0 | ✅ 通过 |

沙箱收束：139 条记录，`exp-lib.json` 合法 JSON。

## A2 库老化

种子：真库 125 条 + 130 条人造老化数据（120 条 90/180 天旧 ts、1 条 25 事件反馈日志、2 条 pending（提醒 3 次/0 次）、1 条 skipped、6 条同族多代含 superseded 旧代），共 255 条 / 585808 B。

| # | 期望 | 实际 | 结论 |
|---|---|---|---|
| A2-1 | pending 提醒超过 TTL(3) 转 skipped 且不再出现 | `p1=skipped/auto-ttl`，回执 pending 只剩 `ex_a2_ttl0` | ✅ 通过 |
| A2-2 | feedback_log 25 条读库裁到 20、G 由日志重放 | log=20，`G=0.0115=replay`，helped=13/hurt=7 与信号条数一致 | ✅ 通过 |
| A2-2b | 满 20 条再写反馈：长度不涨、裁剪记账、G 连续 | log=20，`feedbackTrimmed.dropped=1`，G `0.0115→0.3575=replay` | ✅ 通过（注：读库迁移只在内存，落盘发生在写入时） |
| A2-4 | 新条可见、旧条不因 ts 被加权 | 新条 `recent` 可见，但 top8 里第 1–7 全是 180 天旧条，新条排第 8 | ❌ 失败（旧条压新条） |
| A2-5 | TTL skipped 不进候选/recent，note 诚实 | 候选/`recent` 均无 skipped；note 明写“无成败对照…参考证据而非排名” | ✅ 通过 |
| A2-6 | 同族多代产出 consolidated，旧一代不参与 | consolidated=`候选规则（8 条：正 6/负 2）…`；旧代 `ex_a2_con_oldgen1` 不在候选池 | ✅ 通过 |
| A2-7 | >10k 记录下连记 300 条不丢 | 10,456→10,756 条，300 条全在；总耗时 157,161 ms（首 10 均 360 ms、末 10 均 511 ms、最大 846 ms） | ✅ 通过（性能见观察） |
| A2-8 | 召回耗时与回执大小 | 10,756 条 / 10,407,564 B；召回 696–732 ms（中位 708 ms），默认回执 2895 字符、候选 8 | ✅ 可用（偏慢） |
| A2-9 | `limit=8 + detail` | detail 回执 4898 字符、候选 8 | ✅ 通过 |
| A2-3′ | 扩容后旧条仍不压新条 | top8 旧 180 天=7/8，新条第 8；10k 记录后 `recent` 也不含新条（被批量新条挤掉） | ❌ 失败 |

## A3 极端输入

| # | 期望 | 实际 | 结论 |
|---|---|---|---|
| A3-1 | note 10 万字符应明确拒绝或安全降级 | **10 万字符全量落库**，库增 301,480 B，写入 44 ms，回执 131 字符 | ❌ 失败（无写侧上限） |
| A3-2 | 召回读路径截断 note | evidence.note=300 字符 | ✅ 通过 |
| A3-3 | intent 1 万字符应明确拒绝或安全降级 | **1 万字符全量落库**，库增 31,457 B，state.tokens=12，写入 76 ms | ❌ 失败（无写侧上限） |
| A3-4 | 用 1 万字符 intent 召回不崩、回执截断 | 回执 2058 字符、intent 240 字符、79 ms | ✅ 通过 |
| A3-5 | emoji/换行/引号/孤立代理项不写坏库 | 库仍可 JSON.parse，记录存在（孤立代理项以 `\ud800` 转义保留，JSON 安全） | ✅ 通过 |
| A3-6 | brief 截断不产生孤立代理项 | `上一轮：… → 用户：aaaaaaaa…\\ud83d…`，含孤立代理项 | ❌ 失败（emoji 被切半） |
| A3-7 | dimensions 4 个/超长 → 3 个、每个 ≤24 | length=3，长度 `[24,3,3]` | ✅ 通过 |
| A3-8 | blockedByList 5 项逐项计数 | `skill.action=multi`，results=5，obstacles 5 个签名，skill.json 可解析 | ✅ 通过 |
| A3-9 | verdicts 100 条含重复 id：不写坏库/不回执爆炸/不崩 | 不崩、回执 1127 字符、`ok=100`；重复 id 不去重，按最后一条生效（p1=failed），history 撞 50 上限 | ⚠️ 部分通过（安全但静默重复应用） |
| A3-10 | limit=8 + detail 有界、不泄漏 allCandidates | slim 4195 / detail 7942 字符，候选 8，JSON 无 allCandidates，497 ms | ✅ 通过 |
| A3-11 | artifacts 10 个不存在路径安全降级 | 存 5 个，最长 76 字符，82 ms，无 git 调用/无异常 | ✅ 通过 |
| A3-12 | 待判定带不存在 artifacts 的 brief 正常 | brief=`上一轮：A3 artifacts 待判定手改摘要`，无“手改”噪声 | ✅ 通过 |

沙箱收束：134 条 / 812,290 B / 合法 JSON。

## A4 多会话 + 技能

| # | 期望 | 实际 | 结论 |
|---|---|---|---|
| A4-1 | 会话 A 用技能后账本 uses/helped +1 | `skill.action=feedback`，uses 0→1，helped 0→1 | ✅ 通过 |
| A4-2 | 会话 B 看到 A 写的技能账本（全局） | B `listSkills` 命中，`confidence={uses:1,helped:1}` | ✅ 通过 |
| A4-3 | B 同意图召回命中技能正文 | `mode=skill-trial`，`skill.id=ai-base-tools/aelos-action-mirror` | ✅ 通过 |
| A4-4 | 未判定（pending）的技能使用不该算 helped | pending 记录后 uses 2、**helped 2**（helps 增量 1） | ❌ 失败（未判定被记成功） |
| A4-5 | B 看不到 A 的 pending | B 回执带出 A 的 pending，brief=`上一轮：A4 技能待判定：镜像动作结果待定` | ❌ 失败（同 A1-3） |
| A4-6 | B 不能回填 A 的 pending | `ok=true`，A 的行被改成 `decided`、G=-0.6 | ❌ 失败（同 A1-4） |
| A4-7 | 账本文件仍可解析 | skill.json 合法，obstacles=0，revisions=0 | ✅ 通过 |

---

## Bug 清单

> 位置均指冻结源码 `_tmp\ext-a-20261112-091857\src\kernel\...`（= 36e991e）。

| ID | 严重度 | 现象 / 复现 | 位置 |
|---|---|---|---|
| B1 | **High** | 待判定队列全局共享：会话 B 的 `exp_recall` 回执带出会话 A 的 pending（含 A 的用户原话），且 B 调 `verdicts` 能直接回填 A 的行（A1-3/4、A4-5/6）。复现：A 无 outcome 记录一条且会话文件里只有 A 的 tool/call；B 换 sessionsRoot 召回/回填。 | `store.js:1409-1443`（`pendingRows`/`pendingTasks` 无 session 过滤）、`store.js:1450-1489`（`resolveVerdicts` 无归属校验）、`tools.js:141`、`tools.js:315`、`tools.js:129`、`tools.js:286` |
| B2 | Medium | 记录与会话的绑定是“扫最近 2 个会话 + 按 intent/action 文本匹配 + 取 mtime 最新”，没有当前会话身份。两会话出现同参调用时记录会挂错会话，pending brief 进而引用另一会话的原话（A1-5/6）。 | `session.js:202-229`；`tools.js:132-149` |
| B3 | Medium | 未判定（G=0）的技能使用被当成 `helped` 写进技能账本，抬高 confidence；A4-4 中 pending 后 helped 1→2。 | `tools.js:199`；`skills.js:1465-1469` |
| B4 | Medium | 写侧对 `note`/`intent` 无长度上限：10 万字符 note 全量落库（库增 301 KB）、1 万字符 intent 全量落库（31 KB），既未拒绝也未截断（A3-1/3）；对比读侧 note 截 300、`resolveVerdicts.note` 截 300，写读口径不一致。 | `store.js:813-819`（`sanitizeField` 只清洗不截断）、`store.js:1059/1071`（原样落库） |
| B5 | Medium | 老化库近重复旧条压新条：180 天旧条占 top8 的 7 席，当天新条排第 8；记录扩到 1 万条后 `recent` 也被批量新条挤掉，新条完全不可见（A2-4/A2b-3）。排序只做 0.6×相似度+0.4×Â，无时间衰减/近重复去重，`recent` 仅 2 条兜底。 | `store.js:1663-1671`；`retrieval.js:138-143`；`store.js:1712-1731` |
| B6 | Low | `pendingBrief` 按 UTF-16 下标截断，emoji 落在截断点会产生孤立代理项（输出 `\ud83d…`），回执出现乱码（A3-6）。 | `brief.js:10-14`、`brief.js:28` |
| B7 | Low | `verdicts` 不检测重复 id：100 条含重复 id 全部 `ok`，同一行被反复写 100 次（history 50 上限），只有最后一条生效；模型侧看到的 `ok:100` 与实际唯一行数不符（A3-9）。 | `store.js:1454-1487` |

### 观察（非缺陷）

- 规模：10,756 条 / 10.4 MB 时，单条 `exp_record` 360→511 ms（每次全库 parse+stringify），召回 696–732 ms，连续 300 条约 157 s；属于容量风险，A2-7/8 未丢数据、回执仍 2895 字符。
- A2b-1 初次测法错误（读库迁移只在内存，未写盘时不落盘），已用 A2b-2 纠正；不是缺陷。
- A2 生成的 consolidated 文本含噪声 token（`优先 ppt、学课、研学`），但明确标注“未经验证”，按当前启发式属可接受输出。

## 结论

- 冻结代码可跑完整 headless 闭环；真库前后指纹完全一致，红线未破。
- 38 项断言：通过 25、失败 12、部分通过 1。通过面覆盖单会话绑定（独占时）、pending 库内上限、TTL skipped、反馈重放/裁剪、skipped 不进召回、consolidated、并发写锁、维度/障碍/artifacts 的降级、技能账本全局可见、emoji/换行/引号不写坏库。
- 12 项失败收敛为 7 个 Bug：最严重的是 **B1 跨会话 pending 可见且可回填**（数据归属被别的会话改写）；其次是 B2 误绑、B3 未判定记成功、B4 写侧无上限、B5 老化旧条压新条。B6/B7 为低危；A3-9 为部分通过。
- 未发现“崩库/回执爆炸”：所有场景结束后沙箱库均可解析，最大回执（detail）为 7942 字符。
- 判定口径说明：A1-3/4、A4-5/6 按任务书“会话隔离”判定为失败；若产品设计明确 pending 为全局队列，则应改判为设计确认项——但“B 回填 A 的判定”仍建议加归属校验。
