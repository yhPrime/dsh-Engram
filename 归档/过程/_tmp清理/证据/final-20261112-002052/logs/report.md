# 独立验收报告 · dsh-Engram 0.13 冻结快照 `bbb9695`

- 被测代码：`git -C C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev archive bbb9695` → 解到 `_tmp/final-20261112-002052/frozen/`，所有 import 只来自该目录。
- 真库只读：`C:\Users\yh\WorkDeepSeek\.exp`（未使用固定 hash，开始/结束各自实测）。
- 沙箱：`_tmp/final-20261112-002052/exp`（exp-lib.json + skills/ 全量复制，13176 个文件）；A 另在 `exp2` 独立复跑一次，结果一致。
- 脚本/日志同目录：`call.mjs`、`rounds.mjs`、`b.mjs`、`c.mjs`、`d.mjs`、`sup.mjs`、`logs/`、`logs2/`。
- 未改源码、未提交、未安装。

## A. 8 轮真实交互（日志：`logs2/rounds-result.json`，主沙箱 `logs/rounds-result.json` 结果一致）

| 轮 | 期望 | 实际 | 结论 |
|---|---|---|---|
| R1 | recall→做→record 不传 outcome 得 pending 条 A | recall 3 候选（top1「整页克隆相邻页底子…」）2628 字符；A=`ex_cf6a04b59c21`，verdict=pending，G=0 | 通过 |
| R2 | 回填 A success→recall→record 得 B | recall 回执带 pending A（2693 字符）；`verdicts.ok=1`，库中 A verdict=decided/success；B=`ex_e63ad6594e2b`（success，G=0.8） | 通过 |
| R3 | intent 补全后 recall，断言 A 可见→record 得 C | recall 2203 字符，A 同时出现在候选（第 3 条）与 recent；C=`ex_98cde4fe1205` pending | 通过 |
| R4 | recall「改页码」→回填 C success→record partial+dimensions[布局] 得 D | recall 5957 字符（技能试用 `ai-base-tools/pptx-page-number`），C 在 pending；回填 ok=1；D=`ex_0fb36e5d0bb3` partial，G=0.3，dimensions=["布局"] | 通过 |
| R5 | 断言 C 或 D 可见→对命中的那条 hurt（记 G 前后）→record corrected+dimensions 得 E | recall 1894 字符，C、D 均可见；`feedback(C,hurt)` G 0.8→0.17；E=`ex_b92b603b671e` corrected，G=-0.8，dimensions=["布局","语义理解"] | 通过 |
| R6 | recall→老法做失败→record failed+dimensions[交付形态] 得 F | recall 2466 字符，weak=true（topSimilarity 0.3225）；F=`ex_34b3bc975a71` failed，G=-0.6，dimensions=["交付形态"] | 通过 |
| R7 | recall，断言 F 可见→record success 得 G | recall 1948 字符，F 在候选与 recent；G=`ex_3ed1efc06cd9` success，G=0.8 | 通过 |
| R8 | weak=true 或 note 明说相关度不够 | recall 2110 字符，3 候选，topSimilarity 0.4516，note=「…（相关度一般 0.4516，参考而非照抄。）」符合口径 | 通过 |
| R9 补充 | 完全无关意图必须 weak=true | recall「给花店写一份周末促销文案（朋友圈）」：候选 0 条，`weak` 缺省（undefined），note=「没有相似度 ≥ 0.12 的历史经验；…」 | **失败** |

- pending 回填：R2（A）、R4（C）各 `ok=1`，库中 verdict 均转 decided；每轮 pending 条数依次 1/0/1/0/0/0/0/1，未超 2。
- dimensions 可见：R4 的 D 在 R5 recall 中以 `dimensions=["布局"]` 可见；补充 recall 中 E（`["布局","语义理解"]`）与 F（`["交付形态"]`）均以 evidence.dimensions 可见。
- hurt 打对：R5 用户针对「过渡页装饰挡住标题」，命中并反馈的是当轮过渡页 C（`ex_98cde4fe1205`），G 0.8→0.17（η=0.35 公式核对一致）。
- 规模：单次 recall 最大 5957 字符、单次 record 最大 244 字符，均 <10,000；每轮 exp-lib.json 可 JSON.parse、无重复 id、无 deleted/superseded 条混入可见集合。

## B. 技能路径（日志：`logs/b-result.json`、`logs/b-console.txt`）

| 项 | 期望 | 实际 | 结论 |
|---|---|---|---|
| B1 裸 slug feedback | 落账到真实技能 | `exp_feedback("skill:pptx-page-number","helped")` → action=skill-feedback，slug=`ai-base-tools/pptx-page-number`，磁盘 skill.json uses 0→1、helped 0→1，commit=true（1.7s） | 通过 |
| B2 不存在 id | 明确报错 | `skill:no-such-skill` → `没有这个技能：no-such-skill；可用 id：…`；attach 同 slug 同样报错 | 通过 |
| B3 13k 文件 attach 提交 | 300s 内成功；skill.json `pendingCommit=false`（磁盘+HEAD） | 首次技能写入（git init + 13176 个文件 add/commit）**86.3s**；回执 action=attached/commit=true；磁盘与 `git show HEAD:skills/ai-base-tools/pptx-page-number/skill.json` 均为 `pendingCommit=false`，HEAD 已含 `scripts/attach-fixture.mjs`，`skills/` 工作树干净 | 通过 |
| B4 技能命中但候选不相关 | weak=true、无 brief、note 不提「可参考」 | recall「Sonner toast 通知组件样式定制」→ skill=`动画/ask-sonner`，weak=true（topSimilarity 0.132），brief=undefined，note=「…经验候选都不够相关…别当参考。」 | 通过 |
| B5 长正文截断 | 正文截到 6000 并标 `bodyTruncated` | 命中 `ai-base-tools/yanxue-base-ppt-maker`：body 6040 字符（6000 + 40 字截断提示），bodyTruncated=true，bodyChars=28037，尾部含「正文过长已截断…readSkill」 | 通过 |

## C. P3 手改学习（日志：`logs/c-result.json`）

| 项 | 期望 | 实际 | 结论 |
|---|---|---|---|
| 建仓与手改 | 新 git 仓库，基线 commit，改 md+pptx | `p3-repo`：`deck.md` + 手写最小 `deck.pptx`（zip，含 slide1.xml）commit 基线；随后改 md 2 行、pptx 标题文字/字号/位置 | 通过 |
| 手改摘要 | artifacts 需被 diff | `summarizeUserEdits` 识别 2 个产物，摘要 64 字：「deck.md：改动 2 行；deck.pptx：标题 文本改；标题 字号 40→32；标题 左 1000000→1200000」 | 通过 |
| 下一次 recall 的 pending brief | 出现「手改：」且 ≤80 字 | `exp_record`（artifacts、config.cwd）得 pending `ex_8a9dc950de4b`；下一次 recall pending brief=「上一轮：给研学课做一页课程安排过渡页（对照用户手改稿） → 手改：deck.md：改动 2 行；deck.pptx：…」共 59 字 | 通过 |

## D. P4 控制台接口（日志：`logs/d-result.json`）

| 项 | 期望 | 实际 | 结论 |
|---|---|---|---|
| live buildPending | 返回待判定列表 | 1 条：`{id:"ex_bfc97858601e", verdict:"pending", intent:"D 控制台待判定接口验收（制造一条待判定）"}`（brief 缺省，UI 可降级） | 通过 |
| live buildVerdicts | 回填逐条 ok | 真实 id → `ok:true`；未知 id → `ok:false, error:"没有这条经验"`；回填后该条移出待判定 | 通过 |
| live buildUsageSummary | 有 calls/chars/avgChars | calls=31，chars=48643，avgChars=1871，byTool={exp_recall:16, exp_record:10, exp_feedback:3, exp_skill_attach:2} | 通过 |
| mock 源 | 也能返回 | buildPending 2 条；buildVerdicts 2 条均 ok；usage 三个键齐全（calls=10，chars=0，avgChars=0，mock 行本就没有 chars 字段） | 通过（附观察） |

## Bug 清单

| severity | 问题 | 复现 | file:line |
|---|---|---|---|
| low | 完全无关意图（零候选）不返回 `weak:true`，与「完全无关意图必须 weak」口径不符 | `exp_recall({intent:"给花店写一份周末促销文案（朋友圈）"})` → `candidates=[]`、`weak=undefined`、note=「没有相似度 ≥ 0.12 的历史经验…」；换「帮我写一封请假邮件给班主任」同样。注意：只要有 ≥1 条候选（哪怕 0.12~0.16）就会正确置 weak=true | `kernel/store.js:1666`（`weak = truncated.length > 0 && …`）；空候选分支 note 在 `kernel/store.js:1669` |
| low（观察，非验收失败） | live 的待判定行没有 `brief`，mock 有；控制台 live 模式待判定行副标题为空 | `buildPending(live)` 返回项无 brief；`buildPending(mock)` 返回项有 brief。来源：`engine.pending`→`pendingRows` 返回原始行 | `kernel/engine.js:50` → `kernel/store.js:1388`；对照 `ui/mock.js:554`、`client.js:1623` |
| low（观察，非验收失败） | mock 的 usage 行无 `chars` 字段，`buildUsageSummary(mock)` 的 chars/avgChars 恒为 0 | `buildUsageSummary(createMockSource())` → `{calls:10, chars:0, avgChars:0}` | `ui/mock.js:351-362`（行缺失）、`ui/mock.js:563`（汇总） |

其余监测项（异常/非 JSON/字段类型、pending 泄漏与 TTL、id 一致性、G 越界、JSON 完整性、回执膨胀、明显不相关候选不标 weak）均未发现。

## 真库指纹（E. 数据安全）

| 指标 | 开始时 | 结束时 | 一致 |
|---|---|---|---|
| `.exp\exp-lib.json` SHA256 | `2499858ABF60EA3072A7D778389874B5477C2D1D097CDB4518E2F4DB2B6C2ACA` | 同左 | 是 |
| skills/ 文件数 | 13176 | 13176 | 是 |
| skills/ 路径+大小+mtime SHA256 | `83606A6F46E753C6854483CDF0890CD60A512621490ED756B911AFAB829FAD06` | 同左 | 是 |
| skills/ SKILL.md+skill.json 内容 SHA256 | `33BB40AA31641F64A91282987505E6FF363B06AA9554205B5DB7938814A5FAB2` | 同左 | 是 |
| skills/ 总字节 | 41298740 | 41298740 | 是 |

- `exp-lib.json` 修改时间仍为 2026-11-11 23:26:15（测试前），全程未写真库；`.exp\.git` 目录 mtime 仍为 2026-11-11 22:38:01（测试前）。
- 场景文件里写的固定 hash `F65D…27A6` 是旧快照值；按本次要求不采用固定值，实测开始/结束自洽（库在 23:26 有过一次正常更新，早于本次验收）。
- 被测仓库 `dsh-Engram-dev`：HEAD 仍为 `bbb9695`，`git status --porcelain` 为空（未改代码、未提交）。

## 最终结论

**不通过（1 条低危断言失败）**：A–D 的功能链路、技能路径、手改学习、控制台接口全部通过，真库零改动；唯一失败项是「完全无关意图（零候选）未置 `weak:true`」——没有误导性候选、note 已明说没有历史，实际风险低，但与给定验收口径不符，需按 bug 记录/裁决。
