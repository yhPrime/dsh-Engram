# dsh-Engram 0.13 第一轮独立审计报告（task-2）

- 冻结 commit：`66109c4`（feat/0.13-rebuild），`git archive` 解到 `_tmp/archive-66109c4`，**所有 import 只来自该目录**
- 审计脚本：`_tmp/audit-20261112-105509/audit.mjs`；结果：`results.json`（42 项）
- 环境：Windows / Node v24.22.0 / python-pptx 1.0.2 / python-docx 1.2.0
- 真库只读；写入落在 `_tmp/audit-20261112-105509/{lab,exp-lab,dsh-home}`；沙箱副本 `_tmp/audit-20261112-105509/exp`（含 exp-lib.json + skills/ 13176 文件）

## 指纹（开始/结束自比）

| 对象 | 开始 | 结束 | 一致 |
|---|---|---|---|
| 真库 exp-lib.json SHA256 | 445614977CD60CF8DDF7478F0400A9454502D0C5AE1BEB347D2E5A32BB14271C | 同左 | ✅ |
| 真库 skills/ 指纹 | 13176 文件 / b2113951FF47E0130B92B832D1F9234813BB1841DD8B9DE35296F8EDF1904B41 | 同左 | ✅ |
| 沙箱 exp 副本 | lib 同真库；skills 13176 / b21139… | 同左 | ✅ |

真库 `C:\Users\yh\WorkDeepSeek\.exp` 与 `C:\Users\yh\.dsh\sessions`（352 个会话、205.8MB）全程只读，未改一个字节。

## 真实 DSH v4 会话形状（真库探针）

| 形状 | 实测 |
|---|---|
| 首事件顶层 `cwd` | **352/352** |
| 首事件 `data.cwd` | **0/352** |
| `origin:"subagent"` | 269 |
| `parentSession`（裸 UUID 子代理目录） | 200 |
| `user/message` 的 `data.content` | 4906 |
| `user/message` 的 `data.message.content` | **0** |
| `tool/call` 总数 / `exp_record` | 34882 / 140 |

## 逐项表（42 项，PASS 22 / FAIL 20）

| 项 | 用例 | 结果 | 说明 |
|---|---|---|---|
| ① | A1 真实会话 sessionCwd | FAIL | 0/40 解析出 cwd |
| ① | A2 全量 352 会话 cwd | FAIL | 0/352 非空；顶层 352、data.cwd 0 |
| ① | A3 用户原话 | FAIL | 4906 条 data.content，读出 "" |
| ① | A4 真实文件绑定+cwd+原话 | FAIL | binding 有 sessionId/turn，cwd=""、userText="" |
| ① | B1 父/子/第二工作区：newestSessionForCwd | FAIL | null |
| ① | B2 findActiveSession(cwd=A) | FAIL | null（不是夺身份，是认不出） |
| ① | B3 父会话（子被排除） | FAIL | null |
| ① | B4 intent 优先（父子同参） | FAIL | null |
| ① | B5 父子同参歧义不绑（<5s） | PASS | null，符合设计 |
| ① | B6 原话来自 data.content | FAIL | userText="" |
| ② | C1 pending strict 无会话不显示 | PASS | rows=[] |
| ② | C2 pending 本会话且 ≤2 | PASS | 2 条全属 sess-A |
| ② | C3 回填 requireSession 全拒 | PASS | 无法确定会话 |
| ② | C4 回填跨会话拒绝且不改行 | PASS | verdict 仍 pending |
| ②③ | D1 flush 窗口回退最近会话 | FAIL | 行的 sessionId 缺失（应为子代理会话） |
| ②③ | D2 已落盘：绑定 sessionId+turn+cwd | FAIL | sessionId/turn 对，cwd 丢失 |
| ②③ | D3 cwd=A 跨工作区 | FAIL | sessionId 缺失（非 B，但也不是 A） |
| ②③ | D4 B7 宿主 cwd/sessionsRoot 注入 | FAIL | plugin 未注入；tools 回退 process.cwd() |
| ②③ | D5 flush + 另一工作区更新 | FAIL | sessionId 缺失 |
| ② | D6 认不出：pending 不泄漏、回填拒绝 | PASS | ok=0 全拒、行仍 pending |
| ③ | E1 recent 只含本会话 | PASS | sess-B 不出现 |
| ③ | E2 sessionId 空时 recent 不泄漏 | FAIL | 泄漏 sess-A 原始意图 |
| ③ | E3 工具面同 E2 | FAIL | 真机默认路径（身份认不出）即泄漏 |
| ③ | E4 recent 截断不劈 emoji | FAIL | 2 个孤立代理项（intent 尾 `\ud83d`） |
| ④ | F1 slimRecall 码点截断 | PASS | intent240/brief120/note200/action100，无孤立代理项 |
| ④ | F2 slimReceipt 去空保 false/0 | PASS | ✅ |
| ④ | F3 measure | PASS | ✅ |
| ⑤ | G1 技能 neutral 不抬 uses | PASS | uses=helped=hurt=0，lastUsedAt 更新 |
| ⑤ | G2 附件 41 个不截断 | PASS | 41/41 登记 |
| ⑤ | G3 附件 200 边界 | PASS | 200 允许；201 拒绝；脚本目录与登记仍 200（无孤儿） |
| ⑤ | G4 同名替换不重复计数 | PASS | 41→41 |
| ⑤ | G5 同次同名拒绝 | PASS | 明确报错 |
| ⑤ | G6 junction 注册/取消注册 | PASS | 删链接、源目录完好 |
| ⑤ | G7 目标被换普通目录 | PASS | 报「目标已不是链接」、登记保留、用户文件在 |
| ⑤ | G8 链接删不掉失败路径 | 未覆盖 | 沙箱无法制造 rmdir/unlink 双失败（见 ENV-1） |
| ⑥ | H1 真实 pptx/docx 手改 | PASS | 两个文件都识别为有改动 |
| ⑥ | H2 无基线产物 | PASS | 空摘要不炸 |
| ⑥ | H3 ooxml 读回 | PASS | ✅ |
| ⑥ | H4 P4 三工作区 API | FAIL | 三行 sessionId 全缺失（同 BUG-1） |
| ⑥ | H5 3 进程×10 条并发写 | PASS | 30/30 无丢更新 |
| ⑥ | H6a 5MB 长会话解码 | PASS | 6.09MB / 802 事件全解 / 67ms |
| ⑥ | H6b 长会话身份 | FAIL | cwd=""、findActiveSession null（同 BUG-1） |

## Bug 清单

### BUG-1（P0，功能不可用）真实会话 cwd 读错字段
- 文件行：`kernel/session.js:75`（只读 `event.data.cwd`；真实在首事件顶层 `cwd`）
- 复现：`node _tmp/audit-20261112-105509/audit.mjs` → A1/A2；全量 0/352。
- 影响链：`newestSessionForCwd`→null；`findActiveSession` 的 cwd 过滤把候选全滤掉→null；于是 pending 永不显示、回填永远「无法确定会话」、flush 窗口无兜底；A4 的 binding 有 turn 但 cwd/userText 空；H4 三工作区全丢 sessionId。
- 说明：fail-closed 本身是对的（不泄漏），但真实数据下等于身份功能整体失效。

### BUG-2（P1）用户原话读错字段
- 文件行：`kernel/session.js:175`（`event.data.message.content`；真实是 `event.data.content`）
- 证据：真库 4906 个 `data.content` vs 0 个 `data.message.content`。
- 复现：A3、A4（userText=""）、B6。
- 影响：pending brief 的 `quote` 永远为空，手改学习/回填提示缺用户原话。

### BUG-3（P1）B7 宿主 cwd 注入缺失
- 文件行：`kernel/plugin.js:30-45`（apply 只转发 config，无 cwd/sessionsRoot）；`kernel/tools.js:141,305`（`config.cwd || process.cwd()`）
- 复现：D4（静态证据）+ D1/D3/D5（工具面身份缺失）。
- 影响：插件自动注册路径下 `config.cwd` 通常为空，退回宿主进程 cwd；多工作区/第三方窗口下身份错或认不出。

### BUG-4（P1，跨会话泄漏）recent 在身份认不出时不过滤
- 文件行：`kernel/tools.js:337`（`sessionId: sessionId || ''`）+ `kernel/store.js:1778,1781`（`sessionId === ''` 时放行全部）
- 复现：E2（store 层）、E3（工具面，真机默认路径）。
- 影响：pending/回填已 fail-closed，但 recent 把别的会话原始意图带出来——恰好是 BUG-1 让身份永远认不出，等于默认泄漏。

### BUG-5（P2）recent 回执用 UTF-16 slice 劈 emoji
- 文件行：`kernel/store.js:1786-1787`（`slice(0,60)` / `slice(0,80)`）
- 复现：E4 → intent 尾 `\ud83d`，2 个孤立代理项进入回执。
- 同类低危：`kernel/artifact-diff.js:112`（`summary.slice(0,79)`）、`:63`（`slice(0,40)`）。

### OBS-1（P3）findRecordBinding 默认只看最近 3 个会话
- 文件行：`kernel/session.js:236,238`（默认 scan=3）
- 证据：A4 用默认 scan=3 时 null；scan=20 时能绑到（但 cwd/userText 空）。
- 影响：当前会话不在前 3（多窗口/子代理并发）时绑定失败，只能靠 findActiveSession 兜底，而兜底被 BUG-1 打穿。

### OBS-2（P3）newestSessionForCwd 扫 12 个且当前无调用方
- 文件行：`kernel/session.js:135-143`
- 说明：即使 cwd 修好，>12 个更新的跨工作区会话会漏；当前无调用方（死代码），不单独计缺陷。

### ENV-1（未覆盖，不计缺陷）junction 删除失败分支
- 沙箱内 `process.chdir` 到 junction、read-only 属性、open handle、icacls deny 均未能让 `rmdir`/`unlink` 失败，G8 未命中「无法删除全局链接」分支。
- 已用 G6（成功删除、源目录完好）与 G7（目标被换成普通目录→报错+保留登记+不动用户文件）覆盖相邻危险路径；代码走查 `kernel/skills.js:641-644` 逻辑符合预期。

## 结论

**本轮不通过（存在 1 个 P0、3 个 P1）**。fail-closed 语义、技能账本（neutral/41/200/junction 两条安全路径）、token-budget 码点截断、P3 真实 Office 手改、P4 并发写、5MB 多帧解码均通过；核心问题在**真实会话形状解析**：顶层 cwd 与 `data.content` 读错字段，加上 host cwd 未注入，使身份在所有真实会话上失效。修好后必须同时补 recent 的 fail-closed 与码点截断（BUG-4/5），否则身份失效时仍会跨会话泄漏。第二轮（task-4）需用真实形状夹具复验 B1–B7，并重跑本报告 A/B/D/E/H 用例。
