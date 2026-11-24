# dsh-Engram 0.13 扩展测试报告（exte-b，新场景）

- 日期：2026-11-12
- 被测：`dsh-Engram-dev` commit `66109c4`（tree `105c9ebf7266…`），`git archive` 冻结到 `_tmp/exte-b-20261112-104020/src`，只从该目录 import
- 沙箱库：`_tmp/exte-b-20261112-104020/exp`（真库 `exp-lib.json` + `skills/` 复制）
- 未改代码、未提交、未安装；真库零写入
- 结果：**55/74 项通过**；S1 12/17、S2 6/10、S3 7/16、S4 22/22、S5 8/9

## 1. 真库指纹（开始 = 结束）

| 项 | 开始（10:40） | 结束（11:06） | 一致 |
|---|---|---|---|
| `exp-lib.json` SHA256 | `445614977CD60CF8DDF7478F0400A9454502D0C5AE1BEB347D2E5A32BB14271C` | 同左 | ✅ |
| 大小 / mtime(UTC) | 459338 B / `02:40:03.117Z` | 同左 | ✅ |
| `skills/` 文件数 | 13176 | 13176 | ✅ |
| `skills/` 指纹（相对路径+大小+文件 SHA256 汇总） | `6AAE101905CD12BB215ADCF61E9B621C3D16F95BEA82D9BFD4682DCC3048658F` | 同左 | ✅ |

说明：`项目信息.md` 记的旧指纹 `5A92B7CA…5F63A99E`（126 条）已被外部活动推进到 127 条、0 pending、0 条带 `sessionId`；本报告以本次开始值为基准，测后自比一致。

## 2. 冻结校验

- 归档来源：`git -C …\dsh-Engram-dev archive 66109c4`，解出 128 个文件，`package.json` 版本 `0.13.0`
- 抽样（session.js / tools.js / store.js / plugin.js / cordis.patch.yml）：与 `git cat-file blob 66109c4:<file>` **逐字节一致**（仅 Windows `core.autocrlf=true` 导致的 CRLF ↔ LF 差异，归一化后 `equal=True`）
- 仓库 `git status --short` 测前测后均为空

## 3. 关键前置事实（真实宿主，只读实测）

真实会话文件（`~/.dsh/sessions/…/session.v4.jsonl.zstd`，逐帧解压后）的事件形状：

- `session` 事件：`{"type":"session","version":4,"id":"<uuid>","createdAt":…,"cwd":"C:\\…","parentSession":"…","origin":"subagent"}` → **cwd 在顶层**
- `user/message`：`data.content[]`（**没有** `data.message`）
- `tool/call`：`data.callId / name / arguments / turn / step`
- 子代理目录：裸 UUID；父目录：`session-<uuid>`

宿主写盘时序（flush-probe，读本会话真实文件）：工具执行中 **+0.5s / +1.2s / +2.5s 时当前 `tool/call` 尚未落盘**（文件 mtime 停在本次调用前），**+6s 时已落盘**。即会话日志约 5s 一批落盘；工具执行（<300ms）读不到“本次调用”。

## 4. 逐项结果

### S1 子代理生命周期（真实宿主事件形状 + 实现假设形状）

| 项 | 期望 | 实际 | 结论 | 耗时 |
|---|---|---|---|---|
| S1.1 `sessionCwd` 读出子会话 cwd | `…\ws-a` | `""` | ❌ 形状不匹配 | 1.0ms |
| S1.2 `findActiveSession({cwd})` 认出会话 | 子/父会话 id | `null` | ❌ 恒 null | 3.5ms |
| S1.3 `findRecordBinding`（不依赖 cwd） | 子会话 + turn 1 | 子会话 + turn 1 | ✅ | 2.7ms |
| S1.4 子 `exp_record` 落裸 UUID 子会话 | `sessionId=子, pending` | 同左 | ✅（工具调用已在盘上时） | 102.8ms |
| S1.5 绑定带出 pending 用户原话 | “把这一页做成深蓝色调” | `""` | ❌ 形状不匹配 | 2.4ms |
| S1.6 子 recall 看到自己的 pending | 含 P1 | `[]` | ❌ 身份 null | 151.8ms |
| S1.7 子能结自己的 pending（record 回填） | ok=1 / decided | ok=1 / decided | ✅ | 49.7ms |
| S1.8 子第二条 pending 归属 | 子会话 | 子会话 | ✅ | 40.0ms |
| S1.9 父 recall 不看子 pending | 不含子行 | `[]` | ⚠️ 通过但原因是身份 null，不是隔离生效 | 125.4ms |
| S1.10 父回填子 pending 被拒 | failed 含 P1 | “无法确定会话，不能回填” | ✅（fail-closed） | 104.5ms |
| S1.11 子文件改名 `.session.bak` 后父 recall | 不崩、不泄漏、列表无子 | 不崩、`[]`、列表无子 | ✅ | 110.1ms |
| S1.12 子会话恢复+追加后记账身份 | 仍是子会话 | 仍是子会话（`findActiveSession` 仍 null） | ✅ | 48.6ms |
| S1.13 impl 形状：按 cwd 认出子会话 | 子会话 | 子会话 | ✅ | 38.3ms |
| S1.14 impl：父 recall 身份=父、不显示子 pending | identity=父、pending 不含子 | 同左 | ✅ | 126.3ms |
| S1.15 impl：父回填子 pending 被拒 | “不属于当前会话” | 同左 | ✅ | 122.5ms |
| S1.16 impl：子 recall 结自己的 pending | ok=1 | ok=1 | ✅ | 143.8ms |
| S1.17 impl + 宿主未 flush：父 recall 不显示子 pending | identity=父 | identity=**子**，pending=子行 | ❌ 子顶替父身份 | 145.3ms |

### S2 长会话 / 大量事件

单个会话 **5,090,956 B / 500 个有效事件 + 6 条坏行**（每事件一个 zstd 帧，含大量 tool/result 噪声）。

| 项 | 期望 | 实际 | 结论 | 耗时 |
|---|---|---|---|---|
| S2-real.1 解 5MB/多帧、坏行跳过 | 500 事件、不崩 | 500、首事件 session | ✅ | 72.1ms |
| S2-real.2 cwd 正确 | ws-big | `""` | ❌ 形状 bug | 0.1ms |
| S2-real.3 `findRecordBinding` 定位 + userText | 会话/turn42/用户原话 | 会话/turn42/**`""`** | ❌ userText（其余正确） | 68.3ms |
| S2-real.4 `findActiveSession` 身份 + <3s | 会话 | `null` | ❌（耗时达标） | 11.6ms |
| S2-impl.1 解 5MB/多帧 | 500、不崩 | 500 | ✅ | 66.1ms |
| S2-impl.2 cwd | ws-big | ws-big | ✅ | 0.0ms |
| S2-impl.3 `findRecordBinding` | 会话/turn42/原话 | 同左 | ✅ | 75.6ms |
| S2-impl.4 `findActiveSession`（无 intent） | 会话 | 会话 | ✅ | 4.8ms |
| S2-impl.5 `findActiveSession`（带 tool+intent） | 会话 | 会话 | ✅ | 60.3ms |
| S2-impl.6 `exp_record` 全链路（5MB + 写库） | `row.sessionId=会话` | **`undefined`** | ❌ Bug 3 | 250.9ms |

结论：**性能全部远低于 3s**（最慢 251ms）；解压/坏行健壮性通过；cwd 身份、userText、兜底身份落库三项失败。

### S3 多工作区同时活跃（3 个窗口）

| 项 | 期望 | 实际 | 结论 | 耗时 |
|---|---|---|---|---|
| S3-real.1~3 三窗口记账归属 | 各自 sessionId | 各自 sessionId（WS1 的 pending 已被全局上限转 skipped） | ✅ | 0ms |
| S3-real.4~6 各窗口 recall 只看自己的 pending | 各自 pending | 全 `[]` | ❌ 身份 null（Bug 1） | 136–162ms |
| S3-real.7 交叉回填被拒 | failed 含目标 | 同左（“无法确定会话”） | ✅（fail-closed） | 139.4ms |
| S3-impl.1 三窗口各留一条 pending | 3 条 pending | 2 条，WS1 被转 `skipped` | ❌ Bug 4（全局上限 2） | 0ms |
| S3-impl.2 WS1 recall 自己的 pending | 含 WS1 行 | `[]`（已被顶成 skipped） | ❌ 与 Bug 4 同因 | 152.8ms |
| S3-impl.3/4 WS2/WS3 recall | 各自 1 条 | 各自 1 条 | ✅ | 165–189ms |
| S3-impl.5 窗口间交叉回填 | 全部拒绝且原行不变 | 3/3 拒绝 | ✅ | 0ms |
| S3-C.1 `findRecordBinding`（A/B 同 intent+action，mtime 差 6s） | 应绑 A | **绑 B** | ❌ Bug 2 | 2.7ms |
| S3-C.2 A 窗口记账归属 | A | **B** | ❌ Bug 2 | 43.5ms |
| S3-C.3 B 窗口 recall 看到 A 的 pending | 空 | `["ex_…"]`（归属 B） | ❌ 泄漏 | 134.3ms |
| S3-C.4 B 窗口能结 A 的账 | 被拒 | **`{ok:1}`** | ❌ 越权回填 | 0ms |

### S4 会话文件损坏（每例：同 cwd 一个旧好会话 + 一个新坏文件；预置两条 pending）

| 项 | 坏文件内容 | 身份结果 | 结论 | 耗时 |
|---|---|---|---|---|
| badlines | 首帧完好 + 5 条坏 JSONL 行 | 坏会话（可读部分） | ✅ 不崩、6 事件、无泄漏 | ≤277ms |
| halfzstd | 有效多帧截掉尾部 40% | 坏会话（前段可读） | ✅ 不崩、14 事件、无泄漏 | ≤213ms |
| empty | 0 字节 | 退回旧好会话 | ✅ 不崩、0 事件 | ≤256ms |
| garbage | 4096 随机字节（.zstd 扩展名） | 退回旧好会话 | ✅ 不崩、0 事件 | ≤273ms |
| truncated-first | 仅 zstd 魔数 + 12 字节 | 退回旧好会话 | ✅ 不崩、0 事件 | ≤283ms |
| onlybad | 只有坏文件 | `null` | ✅ pending=[]、回填 fail-closed | 228ms |

结论：**22/22 通过**；所有损坏形态不抛异常、不泄漏别的会话 pending；认不出会话时 fail-closed。

### S5 长跑

| 项 | 期望 | 实际 | 结论 | 耗时 |
|---|---|---|---|---|
| S5-real.1 200 轮记账身份不漂移 | 200 条同一 sessionId | 错归属 0，唯一 sessionId | ✅ | 总 12.46s / 最大 83ms 每轮 |
| S5-real.2 200 轮回填上一轮 pending | 0 失败 | 0 失败 | ✅ | — |
| S5-real.3 长跑中 `findActiveSession` 身份 | 0 次 null/漂移 | **10/10 次 null** | ❌ Bug 1（真实形状） | — |
| S5-real.4 长跑后文件可解析 | 1004 事件（4+5×200） | 1004、首 session（112,621 B） | ✅ | — |
| S5-impl.1 40 轮记账身份不漂移 | 全部同一 sessionId | 0 漂移 | ✅ | 2.30s / 最大 122ms |
| S5-impl.2 40 轮回填 | 0 失败 | 0 | ✅ | — |
| S5-impl.3 40 轮 `findActiveSession` | 0 null/漂移 | 0/2 | ✅ | — |
| S5-impl.4 文件可解析 | 204 事件 | 204（23,633 B） | ✅ | — |
| S5-impl.5 收尾 recall 身份 | 同一会话 | 同一会话 | ✅ | — |

## 5. Bug 清单

### B1（High）真实会话事件 `cwd` 在顶层，`sessionCwd` 只认 `data.cwd` → 真实数据上身份恒 null
- 位置：`kernel/session.js:75`
- 复现：`node harness/s1-subagent.mjs` → S1.1/S1.2；`node harness/s2-longsession.mjs` → S2-real.2/4；S3-real.4~6；S5-real.3
- 证据：真实会话首事件 `{"type":"session",…,"cwd":"C:\\…"}`（`harness/probe-real.mjs` 只读探针）；真实库 127 条经验中 0 条带 `sessionId`
- 后果：`findActiveSession` 对所有真实会话返回 `null` → recall 永远不带 pending、recall/record 的会话回填一律“无法确定会话，不能回填”；0.13 的“判定闭环”在真实宿主上整体失效（且是 fail-closed，不是泄漏）

### B2（High）`findRecordBinding` 不按 cwd 过滤：同 intent+action 的另一个工作区夺走绑定
- 位置：`kernel/session.js:233-256`（函数无 cwd 参数；仅当两会话 mtime 差 <5s 才放弃绑定）
- 复现：`node harness/s3-multiwindow.mjs` → S3-C.1~C.4
- 场景：A/B 两个窗口做同一任务（同 intent+action），B 的会话文件晚 6s → A 的 `exp_record` 记到 B；B 的 recall 看到 A 的 pending，并能以 `{ok:1}` 结掉 A 的账
- 后果：跨工作区 pending 泄漏 + 越权回填；与 extd 修的 `findActiveSession` cwd 过滤不是同一条路径

### B3（High）兜底会话身份没有落库：`sessionId` 变量含 fallback，但写行时只用 `binding.sessionId`
- 位置：`kernel/tools.js:159`（对照同文件 146 行算出的 `sessionId`）
- 复现：`node harness/s2-longsession.mjs` → S2-impl.6（`findActiveSession` 正确返回会话，`row.sessionId` 仍是 `undefined`）
- 后果：binding 为 null 时（宿主 5s 批落盘，工具 <300ms，实测当前 `tool/call` 在 +2.5s 仍未落盘 → binding 经常为 null），新行没有 `sessionId`；pending 过滤/回填用的是含 fallback 的 `sessionId`，两边不一致 → 该 pending 永远不显示、永远回填被拒、TTL 也不会推进（孤儿行）

### B4（Medium）全局 pending 上限 2：第三个窗口记账会把第一个窗口的 pending 顶成 `skipped`
- 位置：`kernel/store.js:1131-1140`
- 复现：`node harness/s3-multiwindow.mjs` → S3-impl.1/2（3 窗口各记 1 条 → 只剩 2 条 pending，WS1 被转 skipped 且 recall 看不到）
- 后果：多窗口同时活跃时互相踩账；“每个窗口各留自己的 pending”不成立

### B5（Medium）父会话身份可被子会话顶替（依赖宿主 flush 时序）
- 位置：`kernel/session.js:204-231`（身份 = cwd 内 mtime 最新会话；intent 匹配依赖“本次 tool/call 已落盘”）
- 复现：`node harness/s1-subagent.mjs` → S1.17（impl 形状：父文件较旧、子文件较新、父本次 `exp_recall` 调用尚未落盘 → 父身份=子，看到子 pending）
- 证据：`harness/flush-probe.log` / `flush-probe2.log`（+0.5/1.2/2.5s 当前 call 不在盘上，+6s 在）
- 后果：子代理生命周期内父 recall 可能拿到子身份 → 泄漏/越权；真实形状目前被 B1 掩盖（先恒 null）

### B6（Medium）pending 的用户原话恒为空：`textOf` 取 `data.message.content`，真实是 `data.content`
- 位置：`kernel/session.js:175`（helper 145-152）
- 复现：S1.5、S2-real.3（同一 `findRecordBinding`，`userText` 恒 `""`）
- 后果：pending brief 里的“用户原话”/引用永远缺失（静默降级）

### B7（Medium，架构层，运行时未验）`config.cwd` 从未注入，工具退回 `process.cwd()`（进程级）
- 位置：`kernel/tools.js:141` 与 `:305`（`config.cwd || process.cwd()`）；`kernel/plugin.js:32-48` 的 config 只来自插件行/设置；`cordis.patch.yml:7-13` 只配 `hint/source`
- 后果：单个宿主进程只有一个 `process.cwd()`，无法按“窗口/工作区”区分；除恰好等于宿主进程 cwd 的工作区外，`findActiveSession` 一律 null（多工作区只能 fail-closed）。宿主进程 cwd 未能读取，标为待确认；但代码路径上没有 per-session cwd 来源

## 6. 结论

- **容错/性能**：◯ 通过。5MB/500 事件 + 坏行、半截 zstd、空文件、垃圾字节、首帧截断、只有坏文件全部不崩；最慢单次 283ms，远低于 3s；200 轮长跑记账身份稳定（错归属 0）。
- **子代理生命周期**：△ 部分通过。文件归档/改名后父 recall 不崩不泄漏；但“子自己的账只能子结”和“父不看子 pending”在真实形状下是靠 fail-closed 假通过；实现形状下父身份在 flush 窗口内会被子顶替（B5）。
- **多工作区隔离**：✗ 不成立。真实形状下所有窗口都拿不到身份（B1）；实现形状下同任务跨窗口会夺绑定并互相结账（B2）、全局上限让窗口互踩（B4）。
- **关键判断**：0.13 新增的会话归属链路在**真实宿主数据形状**上基本不可用（B1+B3+B6），现有回归全绿是因为夹具用了 `data.cwd` / `data.message.content`，与宿主实际事件不一致；修 B1/B3/B6 后还需修 B2/B4/B5 才能满足多窗口。
- 未覆盖：真实 DSH 安装后工具面/控制台联调（本测试只 import 冻结内核）；宿主进程 cwd；真实 pending 生成（真库只读）。
