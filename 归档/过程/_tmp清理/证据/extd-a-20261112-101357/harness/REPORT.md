# dsh-Engram 0.13.0 独立复验报告（冻结 `de295a3`）

- 复验时间：2026-11-12 10:13–10:21（Asia/Shanghai）
- 被测代码：`git -C C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev archive de295a3` → `C:\Users\yh\WorkDeepSeek\插件\_tmp\extd-a-20261112-101357\repo`，**全程只从这里 import**
- 沙箱：`…\_tmp\extd-a-20261112-101357\exp`（复制 `exp-lib.json` + `skills/`，13,176 文件 / 41,298,740 字节）
- 台架：`…\_tmp\extd-a-20261112-101357\harness\verify.mjs`（40 项）、`fingerprint.mjs`；原始输出 `harness\final-run.txt`、`harness\results.json`
- 真库：`C:\Users\yh\WorkDeepSeek\.exp` 只读；未安装、未提交、未改代码
- 附录：`项目信息：已存在（C:\Users\yh\WorkDeepSeek\插件\项目信息.md）`

---

## 一、逐项表

| # | 检查项 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| 1a | A 记录后 `row.sessionId` 绑定自身 tool/call | `session-A` | `session-A` | PASS |
| 1b | A 记 pending 后，B 会话 recall 的 `pending` | 空 | `pending=0` | PASS |
| 1c | B 的 recall 回执不含 A 的用户原话 | 不含 | 不含 | PASS |
| 1d | A 自己 recall 能看到自己的 pending + 原话 brief | `pending=1` 且 brief 含原话 | `pending=1`，brief=`上一轮：给研学课 PPT 插一页过渡页 → 用户：A 的用户原话：过渡页要深蓝色调，别动版式` | PASS |
| 1e | （观察）B 的 `recent` 是否带出 A 的行 | 记录实际 | **带出** A 的 intent（不含原话） | 观察 |
| 2a | B 用 A 的 id 调 `verdicts` | `ok:0` +「不属于当前会话」 | `{"ok":0,"failed":[{"error":"不属于当前会话，不能回填"}]}`，A 行仍 pending | PASS |
| 2b | A 自己回填同一行 | `ok:1` 且 decided | `{"ok":1}`，decided | PASS |
| 3a | `sessionsRoot` 不存在：记录行不带 sessionId | `undefined` | `undefined` | PASS |
| 3b | 同上：recall 不带 pending | 空 | `pending=0` | PASS |
| 3c | 同上：verdicts 一律拒绝 | `ok:0` +「无法确定会话」 | `{"ok":0,"failed":[{"error":"无法确定会话，不能回填"}]}`，行未改 | PASS |
| 3d | `sessionsRoot` 存在但为空：verdicts | 拒绝 | `{"ok":0,"failed":[{"error":"无法确定会话，不能回填"}]}` | PASS |
| 4a | 两会话同 intent/action、mtime 差 1s：绑定 | 不绑定 | `sessionId=undefined` | PASS |
| 4b | 歧义行两侧回填 | 两侧都拒绝 | A `ok=0`、B `ok=0` | PASS |
| 4c | 仅一个匹配：绑定到 A | `session-A` | `session-A` | PASS |
| 5a | A 记 → B 记 → A recall | 只看到自己的 pending | 只有 A 的行 | PASS |
| 5b | A 回填 B 的行 | 拒绝 | `ok=0`「不属于当前会话」 | PASS |
| 5c | B recall | 只看到自己的 pending | 只有 B 的行 | PASS |
| 5d | B 回填 A 的行 | 拒绝 | `ok=0`「不属于当前会话」 | PASS |
| 5e | A 回填自己的行 | 成功 | `{"ok":1}` | PASS |
| 6a | A 记后 B 无 exp_record 匹配、B 自己最新：B recall | 以 B 为身份、不拿 A 的 pending | `pending=0` | PASS |
| 6b | A 的会话再更新后 A recall | 认自己 | 自己的 pending | PASS |
| 6c | B 自己落盘后 B recall | 仍是 B | `pending=0` | PASS |
| 6d | **严格读法**：A 文件最新、B 无新落盘时 B recall | 仍为 B | **拿到 A 的 pending（泄漏）** | **FAIL** |
| 7a | 真实命名：子会话（裸 UUID 目录）记录 | 身份为自己 | `sessionId=undefined` | **FAIL** |
| 7b | 子会话 recall | 不带父会话 pending | **带出父会话行** | **FAIL** |
| 7c | 子代理回填父会话的行 | 拒绝 | **`ok:1`，父行被改** | **FAIL** |
| 7d | 真实 `~/.dsh/sessions` 探针 | 记录实际 | `findActiveSession=session-d2161446-…`；磁盘真实最新=`55764309-…`（子代理） | 观察 |
| 8a | 另一工作区后写：本窗口 recall | 不带它的 pending | **带出另一工作区的行** | **FAIL** |
| 8b | 本窗口回填另一工作区的行 | 拒绝 | **`ok:1`，对方行被改** | **FAIL** |
| 8c | 本窗口自己的 pending 回填 | 成功 | `{"ok":1}` | PASS |
| R1a | 技能 pending（无 outcome） | uses/helped 不涨 | `uses=0 helped=0 hurt=0` | PASS |
| R1b | `validateSkill` | 无问题 | `[]` | PASS |
| R2 | 写侧上限 | intent≤500/action≤2000/note≤2000 | `500/2000/2000` | PASS |
| R3 | 老化 top1 | 新做法压过 180 天旧条 | `top1=新做法：重排版式` | PASS |
| R4a | pending brief 按码点截断 | 无孤立代理项 | 无 | PASS |
| R4b | recall `note` 按码点截断 | 无孤立代理项 | **`note` 尾部 `\ud83d`（孤立高代理项）** | **FAIL** |
| R4c | recall `action` 按码点截断 | 无孤立代理项 | 本样例未劈开（同一 `cut()` 仍可能劈开） | PASS |
| R5 | `verdicts` 重复 id | 只处理一次 | `{"ok":1}` | PASS |
| R6 | 12 轮可见性 | 12/12 可见 | 12/12 | PASS |
| R7 | 真库副本可 recall、写只落副本 | recall 成功、副本不变 | `candidates=3`，副本 `exp-lib.json` 未变 | PASS |

**合计：40 项，33 PASS / 7 FAIL。**

归档自带回归（从冻结目录运行，全绿）：
`artifact-diff 5/5`、`ooxml 7/7`、`pending-edit 2/2`（P3）；`ui/pending-api 6/6`（P4）；`session-isolation 10/10`、`session-scan 8/8`。

---

## 二、Bug 清单

### B1 · High · 子代理会话（裸 UUID 目录）不被识别 → 回退成父会话，跨会话泄漏 + 越权回填
- **根因**：`listSessionFiles` 只收 `session-` 前缀的目录。真实 DSH 里**子代理会话目录是裸 UUID**（如 `55764309-e6eb-…`，首事件 `origin:"subagent"`、`parentSession:"session-d2161446-…"`），父/顶层会话才带 `session-` 前缀。子会话文件被过滤 → 绑定/身份全落到「最新的 `session-` 会话」。
- **file:line**：`kernel/session.js:110`（前缀过滤）、`kernel/session.js:202-207`（`findActiveSession` 只取 mtime 最大）、`kernel/session.js:214`（`findRecordBinding` 只扫前 3 个被列出的会话）、`kernel/tools.js:303-310`（recall 身份）。
- **复现**（`harness/verify.mjs` case `c7-realnaming`）：`sessions/<ws>/session-parent/session.v4.jsonl`（父，含 `exp_record` 的 tool/call）+ `sessions/<ws>/55764309-…/session.v4.jsonl`（子，后写）。
  1. 子会话 `exp_record` → `row.sessionId=undefined`；
  2. 子会话 `exp_recall` → `pending` 带出父会话行；
  3. 子会话 `verdicts` 回填父行 → `{"ok":1}`，父行被判掉。
- **真机佐证**：用冻结代码对真实 `~/.dsh/sessions` 跑 `findActiveSession`，返回父会话 `session-d2161446-…`；磁盘上真实最新是本子会话 `55764309-…`（且 `session-` 前缀会话里父会话排第一）。
- **附带影响**：子代理自己记的条 `sessionId` 缺失 → 模型侧永远收不到它的 pending（不提醒、不超时），判定闭环在子代理里失效。
- **建议修法**：`listSessionFiles` 不按目录名前缀判定，改为「目录内存在会话文件即收」；身份限定 `cwd === config.cwd`；再叠加「最新 mtime」。

### B2 · High · 身份取全 `sessionsRoot` 的 mtime 最大，不按 cwd/工作区过滤 → 跨项目泄漏 + 越权
- **根因**：`listSessionFiles` 遍历**所有工作区**，`findActiveSession` 直接取全局最新；另一个 DSH 窗口（别的项目）后写就顶掉本窗口身份。
- **file:line**：`kernel/session.js:106-128`（跨工作区收集 + 按 mtime 排序）、`kernel/session.js:202-207`；`kernel/tools.js:303-310`。
- **复现**（case `c8-otherworkspace`）：`ws-mine` 记 pending → `ws-other` 记 pending（后写）→ 本窗口 `exp_recall`：`pending` 带出 `ws-other` 的行；`exp_recall` 带 `verdicts` 回填它 → `{"ok":1}`，对方行被改。
- **建议修法**：同 B1；工作区过滤后再取最新。

### B3 · Medium · 6d 严格读法：任何别的会话文件更新即夺走身份
- **现象**：A 的会话文件比 B 新、B 本轮没有新落盘时，B 的 `exp_recall` 认成 A，带出 A 的 pending。
- **file:line**：`kernel/tools.js:303-310` + `kernel/session.js:202-207`。
- **缓解**：真实宿主 `tool/call` 先落盘、`tool/result` 后落盘（真实会话事件序：首个 `tool/call` 在 `tool/result` 之前），正常单窗口时序下当前会话最新；但并行窗口/父会话同时写就漏。
- **复现**：case `c6-fallback` 的 6d。

### B4 · Low · recall `note` 码点截断只修了 brief/store，`token-budget.js` 仍按码元切
- **现象**：400 个 😀 的 note 截到 200 码元，尾部是孤立高代理项 `\ud83d`（JSON 里是 `"\ud83d…"`）；与提交信息「note 码点截断」不符。
- **file:line**：`kernel/token-budget.js:18-22`（`value.slice(0, max-1)`）；同函数也用于 intent/action/brief。
- **复现**：case `r4-emoji` 的 R4b；`harness/emoji-probe.mjs` 直接调 `slimRecall` 复现。
- **建议**：与 `brief.js:14`、`store.js:850` 一致改用 `Array.from(...).slice(...)`。

### B5 · Low · recall 的 `recent` 不按会话过滤
- **现象**：B 的 recall `recent` 里出现 A 的行（intent/action/outcome/`pending:true`，不含用户原话）。
- **file:line**：`kernel/store.js:1774-1792`。
- **说明**：题目判据（`pending` 空、brief 不含原话）已满足，属信息面残留。

### 观察（非本次复验所为）
复验期间（10:19:48–10:20:29）`dsh-Engram-dev` 工作区出现 5 个未提交改动：`kernel/skills.js`、`kernel/tests/skill-global.test.mjs`、`ui/data-source.js`、`ui/shell.js`、`ui/tests/pending-api.test.mjs`。本次只从归档 `de295a3` 解出的副本 import，未读写该工作区；若这些改动属于交付内容，归档需重打后再复验。

---

## 三、真库指纹（只读自比）

| 时点 | exp-lib.json SHA256 | 字节 | mtime | skills/ 指纹 | 文件数 |
|---|---|---|---|---|---|
| 开始（10:15，建沙箱副本） | `5a92b7ca7866d8fdfaf714b00c7781c6cac8b625a8fe47a7df86159c5f63a99e` | 455,586 | 10:13:55（未变） | `65554641beed11f6c96d56468428b44657c48883378a16597ecea9758b586815` | 13,176 |
| 台架前（10:18:58） | 同上 | 455,586 | 同上 | 同上 | 13,176 |
| 台架后（10:19:00） | 同上 | 455,586 | 同上 | 同上 | 13,176 |
| 结束（10:21:04） | 同上 | 455,586 | 同上 | 同上 | 13,176 |

- 自比：**完全一致**；`exp-lib.json` mtime 全程 `10:13:55`（早于本次台架），证明测试未写真库。
- skills 指纹口径：对 `skills/` 下全部文件按相对路径排序，`路径|字节|SHA256` 逐行拼接后再 SHA256。
- 真库现有 126 条经验（117 条可见）、14 个类型。与《项目信息》记的 `9669FA14…12F76`（125 条）不同：时点/口径差异，非本次写入。
- 台架全部写入落在 `_tmp\extd-a-20261112-101357\cases\*` 与沙箱副本；结束测量时真库 `usage.jsonl` 仍是 50516 字节 / mtime `10:13:55`（本次未调用 exp_* 活插件工具）。

---

## 四、结论

**不通过。**

1. **题目给定的夹具口径（`session-A`/`session-B`、同工作区、`session-` 前缀）下，1–5 全过、6 在宿主正常时序下过**；这正是 `session-isolation`/`session-scan` 回归全绿的原因。
2. **但夹具命名与真实宿主不一致**：真实 DSH 子代理会话目录是裸 UUID，`kernel/session.js:110` 的前缀过滤把它们全部漏掉，身份回退到父会话（B1）；多工作区并行时又回退到别的工作区（B2）。两者都实测到「pending 泄漏 + 越权回填」，与上一轮 High 同类，**换了形态仍未修**。
3. 空/不存在的 `sessionsRoot` 这条 fail-closed 分支是**真修好了**（3a–3d 全过）。
4. 回归项除 B4（note 码点截断）外全部通过；P3/P4 与归档自带会话回归全绿。

**放行建议**：先修 B1/B2（`listSessionFiles` 放开目录名限制 + 按 `config.cwd` 过滤 + 以「最新且含本次工具调用的会话」定身份），再补一条用真实目录命名（裸 UUID 子会话 + 父会话 + 第二工作区）的回归；B4 顺手把 `token-budget.js:cut` 换成码点截断。

---

交接：跳过（子代理复验，未改项目文件；产物只在 `_tmp\extd-a-20261112-101357`）
