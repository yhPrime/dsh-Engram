# dsh-Engram 独立复验报告（冻结 `66109c4`）

- 复验时间：2026-11-12 10:40–10:56（Asia/Shanghai）
- 被测代码：`git -C C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev archive 66109c4` → `…\_tmp\exte-a-20261112-104003\src`（HEAD = `66109c40130abae363f59ce07067fa45880df928`），**全程只从这里 import**；`kernel/` 下每个文件逐一与 `git cat-file` 的 blob 哈希比对一致。
- 沙箱：`…\_tmp\exte-a-20261112-104003\exp`（复制真库 `exp-lib.json` + `skills/`，13,176 文件 / 41,298,740 字节）
- 台架：`…\_tmp\exte-a-20261112-104003\harness\verify.mjs`（34 项）；辅助 `census.mjs`（真实会话形状普查）、`probe-real.mjs`；原始输出 `out\final.txt`、`out\results.json`、`out\census.txt`
- 真库 `C:\Users\yh\WorkDeepSeek\.exp` 只读；未安装、未提交、未修改被测代码
- `项目信息：已存在（C:\Users\yh\WorkDeepSeek\插件\项目信息.md）`

---

## 一、逐项表

| # | 检查项 | 期望 | 实际 | 结论 |
|---|---|---|---|---|
| 1a | 子会话 record → row.sessionId = 子会话裸 UUID | 55764309-… | `55764309-e6eb-4934-87f3-cf515d1f1cdb` | PASS |
| 1a2 | 父会话 record → row.sessionId = 父会话 id（对照） | session-parent | `session-parent` | PASS |
| 1b | 子会话 recall 不带父会话 pending | 不含父行 id | pending 只有子行 `ex_6e9bd804c43c`，父行 `ex_cdc5a78244a6` 不在 | PASS |
| 1c | 子会话 recall 的 brief 不含父会话原话 | 不含父原话 | brief=`上一轮：子会话待判定：校验流程图配色 → 用户：子会话用户原话：配色再深一点` | PASS |
| 1d | 子会话回填父行 → ok:false | ok=0 且父行仍 pending | `{"ok":0,"failed":[{"error":"不属于当前会话，不能回填"}]}`，父行仍 pending | PASS |
| 1e | 父会话 recall 不带子的 pending | 不含子行 id | pending 只有父行，子行 `ex_6e9bd804c43c` 不在 | PASS |
| 1e2 | 父会话 recall 的 brief 不含子会话原话 | 不含「配色再深一点」 | 不含 | PASS |
| 1f | 真实 `~/.dsh/sessions` 探针：findActiveSession（cwd=当前工作区） | 记录实际 | **两次都返回 `null`**；本工作区最新 5 个会话解析出的 `cwd` 全是空串 | **FAIL** |
| 2a | cwd=A 的 recall 只看到 A 的 pending | 仅 A 行 | 仅 `ex_144081d994ce`（A） | PASS |
| 2b | cwd=A 回填 B 的行 | 拒绝 | `ok=0`「不属于当前会话」，B 行仍 pending | PASS |
| 2c | cwd=B 的 recall 只看到 B 的 pending | 仅 B 行 | 仅 `ex_3b6650130e13`（B） | PASS |
| 2d | cwd=B 回填 A 的行 | 拒绝 | `ok=0`「不属于当前会话」，A 行仍 pending | PASS |
| 2e | 另一工作区后写不夺身份：A 记录仍属 A | session-A | `session-A` | PASS |
| 2f | （附加）两工作区同 intent/action、B 后写：A 的记录身份 | session-A | **`session-B`** | **FAIL** |
| 2g | （附加）上述错绑是否让 B 读到 A 的记录 pending | 不应读到 | **B 的 pending 里出现 A 刚记的行 `ex_bbb1fe2bcba1`** | **FAIL** |
| 3a | 带 tool/intent：findActiveSession 选 B（即便 A 文件更新） | session-B | `session-B` | PASS |
| 3b | （报告实际）不带 tool/intent：findActiveSession 选谁 | 记录实际（允许退化） | `session-A`（A 文件最新→退化） | PASS（已说明） |
| 3c | B 的 recall（自带 tool/intent）不拿 A 的 pending | pending 为空 | `[]` | PASS |
| 3d | （报告实际）B 的 recall intent 未落盘时 | 记录实际（允许退化） | 回退同 cwd 最新 A，pending 含 A 的行 `ex_29ccf8325ffa` | PASS（已说明退化） |
| 3e | （残余风险）同 cwd 两会话都含同一 intent 的 exp_recall：选谁 | 记录实际 | **`session-A`**（当前调用在较旧的 B 文件里；A 更新且有同名 intent 的旧调用） | 观察 |
| 4a | recall note（400 个 😀）无孤立代理项 | 无 | `note len=398`，值/JSON 均无孤立代理项 | PASS |
| 4a2 | recall action（80 个 🎉）无孤立代理项 | 无 | 无 | PASS |
| 4b | recall 的 recent 不泄漏别的会话 | 不含 A | `recent=["B 的任务：给月报配图"]` | PASS |
| 4b2 | （观察）认不出会话时 recent 的行为 | 记录实际 | 单会话用例不泄漏（见 F4：多会话时泄漏） | PASS |
| 4c | 12 轮可见性 | 12/12 | 12/12 | PASS |
| 4d | 技能 pending（无 outcome）记 neutral | uses/helped/hurt=0 | `0/0/0` | PASS |
| 4e | 沙箱副本可 recall，副本 exp-lib.json 不被写 | 成功且未变 | `candidates=3`，副本未变 | PASS |
| 5a | 真实首事件形状（cwd 在顶层）：findActiveSession 应认出会话 | session-prod | **`null`，`sessionCwd=""`** | **FAIL** |
| 5b | 同形状：record 的 row.sessionId 应绑定会话 | session-prod | `session-prod`（走 findRecordBinding，写侧正常） | PASS |
| 5b2 | 同形状：写侧闭环（第二条回执能看到第一条 pending） | 含第一条 id | 含 `ex_fb596bad28b8` | PASS |
| 5c | 同形状：recall 应带出自己的 pending | pending=1 | **`[]`** | **FAIL** |
| 5d | 同形状：回填自己的 pending 应成功 | ok=1 | **`{"ok":0,"failed":[{"error":"无法确定会话，不能回填"}]}`** | **FAIL** |
| 5e | 真实会话文件副本（父 + 裸 UUID 子）：findActiveSession(cwd=真实工作区) | 非 null | **`null`**，两个会话解析 `cwd` 都是 `""` | **FAIL** |
| 5f | 真实会话文件副本：record 是否绑定到某会话 | sessionId 有值 | **`undefined`** | **FAIL** |

**合计：34 项，26 PASS / 8 FAIL。** FAIL 全部落在 F1（6 项）与 F2（2 项）。

补充证据（`out\census.txt`）：真实 `~/.dsh/sessions` 共 **349 个会话文件，349 个首事件 `cwd` 在顶层、0 个 `data.cwd`**；`sessionCwd()` 对 349 个全部解析为 `""`。

---

## 二、Bug 清单

### F1 · High · 真实会话首事件 `cwd` 在顶层，`sessionCwd` 只认 `data.cwd` → 新加的 cwd 过滤把真实会话全部滤掉，召回侧身份/待判定/回填在生产环境整体失效

- **根因**：`sessionCwd()` 只读 `event.data.cwd`（`kernel/session.js:73-79`，判定在 75 行）。真实 DSH v4 会话首事件形状是
  `{"type":"session","version":4,"id":"…","cwd":"C:\\Users\\yh\\WorkDeepSeek\\插件", …}`（`cwd` 顶层，无 `data`）。
  本轮修复在 `findActiveSession` 新增 `candidates.filter(item => cachedCwd(item.file) === target)`（`kernel/session.js:210`），而 `cachedCwd` 走 `sessionCwd` → 所有真实会话 `cwd=""` → 过滤后候选为空 → `findActiveSession` 返回 `null`。
- **后果（生产）**：`exp_recall` 拿不到 `sessionId` → `pendingTasks(strict)` 返回空（**永远看不到自己的 pending**）；`resolveVerdicts(requireSession)` 一律回 `无法确定会话，不能回填`；`recent` 因 `sessionId=''` 不再按会话过滤（见 F4）。写侧 `exp_record` 仍能通过 `findRecordBinding` 绑上 `sessionId`（所以回执里能看到 pending），**写侧看着正常、读侧悄悄死掉**——比直接崩溃更难发现。
- **file:line**：`kernel/session.js:73-79`（`sessionCwd`）、`kernel/session.js:210`（cwd 过滤）、`kernel/session.js:227-230`（返回 null/回退）；对照 `kernel/tools.js:305`。
- **复现**（`harness\verify.mjs`）：
  1. `5a`：合成首事件 `{type:'session', version:4, cwd: W}` → `findActiveSession({sessionsRoot, cwd:W})` = `null`，`sessionCwd` = `""`；
  2. `5c/5d`：同夹具下 record 出的 pending 在 recall 里 `[]`，回填被拒「无法确定会话」；
  3. `5e/5f`：把真实父会话 + 裸 UUID 子代理会话文件（`.zstd`）**只读复制**到沙箱 → `findActiveSession` = `null`，record 的 `sessionId=undefined`；
  4. `1f`：直接用冻结代码读真实 `~/.dsh/sessions`（cwd=`C:\Users\yh\WorkDeepSeek\插件`）= `null`。
  5. `out\census.txt`：349/349 真实会话首事件顶层 `cwd`，0 个 `data.cwd`。
- **为什么归档回归全绿**：`kernel/tests/session-isolation.test.mjs:140/155/165`、`session-scan.test.mjs:45/61` 的夹具都写成 `{type:'session', data:{cwd}}`，与真实宿主形状不一致——测的是实现自己的假设。
- **建议修法**：`sessionCwd` 改为 `event.cwd || (event.data && event.data.cwd)`；补一条“真实首事件形状”回归（顶层 `cwd`），最好直接复制一份真实会话文件做夹具。

### F2 · High · `findRecordBinding` 不按 cwd 过滤，跨工作区同 intent/action 时把记录绑到别的会话 → 对方窗口把这条当自己的 pending（可回填）

- **根因**：`findRecordBinding` 用 `listSessionFiles(options).slice(0, limit)` 扫**所有工作区**的最近 3 个会话，只比 `intent/action`，不看 `cwd`（`kernel/session.js:233-265`，扫描在 238 行）；调用处也没传 `cwd`（`kernel/tools.js:131`）。`record` 的 `sessionId` 优先取 binding（`kernel/tools.js:146`）。
- **后果**：两个工作区各有一个含同 `intent/action` 的 `exp_record` tool/call、mtime 相差 ≥5s（<5s 有歧义保护会不绑）时，A 窗口的记录被绑到 **B** 的会话；随后 B 窗口的 `exp_recall` 把 A 的这条列为**自己的 pending**（`pending` 回执里出现 A 的行）。A 自己反而看不到自己的待判定。属于跨工作区 pending 泄漏 + 越权回填面。
- **file:line**：`kernel/session.js:233-265`（238 行 `slice(0,3)` 与 intent/action 匹配）、`kernel/tools.js:131`。
- **复现**（case `c2-crossws`）：`2f` 两工作区同 `intent/action`、B 后写 ≥5s → `row.sessionId=session-B`（期望 `session-A`）；`2g` B 的 recall `pending` 里出现 A 刚记的行 `ex_bbb1fe2bcba1`。
- **建议修法**：给 `findRecordBinding` 传 `config.cwd` 并在 `slice` **之前**按 cwd 过滤；或要求 `cachedCwd(file) === path.resolve(config.cwd)` 才允许绑定。

### F3 · Medium · 6d 残余退化：同 cwd 多会话时身份只按「文件最新 + 文件里是否有该 intent 的调用」判定，不按「最近一次该 intent 调用」

- **现象**：`3b` 不带 tool/intent 时取同 cwd 最新文件（A），符合本题“允许退化”，但需文档明说；`3d` 当前轮 tool/call 尚未落盘（或 intent 对不上）时回退到 A，**带出 A 的 pending**。
- **更隐蔽的一种**：`3e` 中 A 文件最新且含一条**旧的** `exp_recall(intent=X)`，B 较旧但含**当前这一轮**的同 intent 调用 → `findActiveSession` 返回 **A**（错误归属）。父/子会话跑同一任务名时就会踩到（父子 cwd 相同，cwd 过滤帮不上）。
- **file:line**：`kernel/session.js:215-227`（`candidates.find`：按 mtime 顺序找“文件里存在匹配调用”，不是找“匹配调用最新的会话”）、`session.js:229-230`（无匹配回退最新）。
- **复现**：case `c3-parallel` 的 `3b/3d/3e`。
- **建议**：匹配时比较“匹配调用在文件中的位置/事件时间”取全局最近一次；无 tool/intent 时明确文档化为“按 mtime 退化”；回退时若不唯一，宁可 fail-closed（返回 null）也不猜。

### F4 · Medium · 认不出会话时 `recent` 不按会话过滤，跨会话/跨工作区泄漏 intent/action

- **根因**：`store.js:1781` 过滤条件是 `sessionId === '' || item.row.sessionId === sessionId`；`tools.js` 传 `sessionId || ''`，认不出会话时等于全放行。
- **后果**：F1 使生产环境 `sessionId` **恒为 `''`**，`recent` 会带出别的会话（甚至别的项目）最近两条的 intent/action/outcome（不含用户原话）。实测：`c3` 数据 + 缺失 sessionsRoot → `recent=[B 的任务…, A 的任务…]`（`harness\probe-recent-unknown.mjs`）。
- **file:line**：`kernel/store.js:1774-1793`（1781 行）。
- **复现**：`probe-recent-unknown.mjs` 输出两条不同会话的行。
- **建议**：`sessionId === ''` 时 `recent` 返回空（fail-closed），与 pending 同口径。

---

## 三、真库指纹（只读自比）

| 时点 | exp-lib.json SHA256 | 字节 | mtime | skills/ 指纹 | 文件数 |
|---|---|---|---|---|---|
| 开始快照（10:40:03，建沙箱副本那份） | `445614977CD60CF8DDF7478F0400A9454502D0C5AE1BEB347D2E5A32BB14271C` | 459,338 | `2026-11-12 10:40:03.117` | `D3D7A977082259312A6D6D1D3E8A537B09AC99712F657DD3E11B064EA31475C0` | 13,176 |
| 台架后（10:52） | 同上 | 459,338 | 同上 | 同上 | 13,176 |
| 结束（10:56） | 同上 | 459,338 | 同上 | 同上 | 13,176 |

- **自比：完全一致**；`exp-lib.json` mtime 全程停在 `10:40:03.117`，`skills/` 聚合指纹（相对路径排序后 `路径|字节|SHA256` 逐行拼接再 SHA256）全程一致。
- 口径说明：开始时终端打印的哈希被输出截断成 43 个十六进制字符（显示问题），故“开始”值以**建沙箱时复制的那份 byte-identical 副本**为准；该副本与结束时真库逐字节一致（上表同一哈希）。
- 环境噪声（非本台架）：`10:40:03.117` 有一次**外部** live `exp_record` 写入真库（`usage.jsonl` 记 `at=02:40:03.121Z`，intent「插件测试夹具要与真实宿主一致（避免假绿）」），发生在我取快照的同时/之前；`usage.jsonl` 于 `10:42:08` 又被外部 live `exp_recall` 追加（51,367→52,197 字节）。本台架全部写入只落 `_tmp\…\cases\*` 与沙箱副本，未写 `exp-lib.json`。
- 真库数据本身：`exp-lib.json` 459,338 字节；未统计条数（不属于本轮判据）。

---

## 四、结论

**不通过。**

1. **题目给的裸 UUID / 跨工作区 / 并行窗口三组夹具下，核心隔离语义都修好了**：子会话记录绑定自身、父子 pending 互不可见、子回填父行被拒、另一工作区后写不夺身份、带 tool/intent 时正确选中 B——1a–1e2、2a–2e、3a、3c 全过。
2. **但修复在真实宿主数据上整体失效**（F1）：真实会话首事件 `cwd` 在顶层，`sessionCwd` 只认 `data.cwd`；新加的 cwd 过滤因此把 349/349 个真实会话全部滤掉，`findActiveSession` 恒 `null`。表现是召回侧永远没有 pending、回填一律「无法确定会话」——0.13 的整个待判定闭环在生产环境被静默关掉。归档自带的会话回归全绿，是因为夹具也写成 `data.cwd`（假绿）。
3. **F2 是同类 High 的新出口**：绑定路径 `findRecordBinding` 仍未按 cwd 过滤，两工作区同 intent/action 时记录被绑到对方会话，对方窗口把这条当自己的 pending（实测 `2f/2g`）。
4. 本轮声称修的四项低危回归**确实修好了**：`note` 码点截断（4a/4a2）、`recent` 已知会话下按会话过滤（4b）、12 轮可见性（4c）、技能 pending 记 neutral（4d）；归档自带的 session-isolation 14/14、session-scan 8/8、pending 9/9、recall-budget 8/8、verdicts 5/5 也全绿——但覆盖不到真实事件形状。

**放行建议（按优先级）**：
1. 先修 F1：`sessionCwd` 兼容顶层 `cwd`；补一条用**真实宿主事件形状**（顶层 cwd）的回归，最好直接复制一份真实 `session.v4.jsonl.zstd` 做夹具。
2. 修 F2：`findRecordBinding` 按 `config.cwd` 过滤（在 `slice(0,3)` 之前）。
3. F3/F4 顺手：匹配“最近一次调用”而非“最新文件”；未知会话时 `recent` 也 fail-closed。
4. 这三项不修，0.13 的“会话身份 fail-closed”在真实使用里等于没生效；修完建议再跑一次本报告的 `verify.mjs`（尤其 `1f/5a/5c/5d/5e/5f/2f/2g`）。

---

## 附录：材料与自检

- 冻结校验：`git archive 66109c4` 解出后，`kernel/` 下全部文件用 `git hash-object` 与 `git cat-file -p 66109c4:<path>` 逐个比对，全部一致；`docs/独立化-计划书.md` 因 bsdtar 的 UTF-8 文件名问题未解出（非 import 范围，不影响结论）。
- 归档自带回归（从冻结目录运行）：`session-isolation` 14/14、`session-scan` 8/8、`pending` 9/9、`recall-budget` 8/8、`verdicts` 5/5，全绿。
- 台架产物：`harness\verify.mjs`、`harness\census.mjs`、`harness\probe-real.mjs`、`harness\probe-recent-unknown.mjs`；输出 `out\final.txt`、`out\results.json`、`out\census.txt`；用例目录 `cases\c1-subagent`、`c2-crossws`、`c3-parallel`、`c4-*`、`c5-prodshape`。
- 只读探针只做 `readFileSync`/`stat`，未写真实 `~/.dsh/sessions`。

交接：跳过（子代理复验，未改项目文件；产物只在 `_tmp\exte-a-20261112-104003`）
