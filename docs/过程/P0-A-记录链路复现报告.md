# P0-A1 记录链路复现报告（真实库只读副本诊断）

- 时间：2026-12-15 11:08–11:30（Asia/Shanghai）；日志时间为 UTC。
- 角色：diag；本报告是唯一写入工作树的文件，未改源码、测试、配置或依赖，未 git add/commit/checkout/stash/reset/push，未安装/重启/发布。
- 结论先行：
  1. 按副本 `.exp/gam/ingest/queue.jsonl` 实际内容，积压是 **10 个 pending job（不是 9 个）**：26 条 job 记录、16 条 complete、10 条无 complete；以文件为准。9 是图隔离区 quarantine 历史文件数。
  2. **最老 job `380a837144dc…` 在无 LLM（规则降级）下失败于 `NODE_IDEMPOTENCY_CONFLICT`，不是 LLM 或结构校验失败。** 用本地 DSH 配置的真实模型直连调用再跑同一 job（全新副本），模型返回了结构合法的 JSON（46 atomics / 34 relations），仍因生成的 theme 内容与图中已有 LLM 主题不同，在第一个 `putNode` 抛同一冲突码。真实模型全量批量已完成：10 个 job 都尝试了，**前 7 个收到真实合法响应（7/7 parse+schema 通过）**——3 个（380a/a7b6/9b26）冲突、4 个（eb2b/af61/0959/0bcb）写入后图校验失败；后 3 个（60e4/0164/bcf6）provider 返回 HTTP400 Arrearage（账户欠费）未获响应，由规则 fallback 吸收后仍图校验失败。
  3. **无 LLM 批量覆盖全部 10 个 pending：processed=10、completed=0、failed=10。** 3 个失败是 `NODE_IDEMPOTENCY_CONFLICT`，7 个是 `CONSOLIDATION_GRAPH_INVALID`（`graph verify failed after consolidation`）。7 个图校验失败 job 的图写入已持久化：零完成却新增 91 节点（7 theme+84 atomic）和 262 条边，queue 一个字节没变。真实模型批量同样 processed10/completed0/failed10，其中 7 个真实 LLM 成功响应导致 3 个冲突、4 个图校验失败后新增 169 节点（7 theme+162 atomic）/599 边，queue 未变；后 3 个欠费调用被规则 fallback 吸收后也图校验失败。
  4. 根因不是单一“LLM 坏 JSON”，而是 **已损坏且不满足全量校验的图基线 + 非原子的先写图后全量 verify 流程 + 无失败状态/回执的重试模型** 叠加。LLM 输出坏 JSON/关系下标越界由规则 fallback 吸收、并非 job 卡住的直接原因；但它每次被重叫都可能留下新 quarantine，并且 fallback 结果会与先前 LLM 已落图的同 job 节点冲突。
  5. **真实库整目录 hash 前后零变化客观不成立**：运行中的宿主插件在诊断窗口内并发写真实库。已逐文件留痕（见 §2）；变化发生在探针写任何临时副本之前，且图/队列文件在 03:11:30Z 后到终轮清单完全同 hash。临时原始快照 `TMP/copy/.exp` 经探针前后逐文件比对 0 变化，所有写入只发生在独立克隆 `exp-*` 中。

## 1. 环境、基线与证据位置

| 项 | 值 |
|---|---|
| 分支 / dev HEAD | `dev` / `5ef5428dec482d2fa65d5f6d3bd7b36da1ed4a70`（报告依据 HEAD） |
| 诊断用代码 | 安装版 `dsh-engram@0.59.1`：`C:/Users/yh/.dsh/profiles/desktop/node_modules/dsh-engram` |
| 关键文件哈希（sha256 前 16 hex） | `kernel/consolidate/consolidator.js` 13728 B `2ee653aba3fc1a27`；`kernel/consolidate/ingest.js` 11408 B `6dd5cb0fbd094c6a`；`kernel/graph/graph-store.js` 15965 B `84818deb4d737e56` |
| 工作树说明 | 诊断期间其它 teammate 正在改 `kernel/consolidate/consolidator.js`、`ingest.js`、`runtime.js` 等（P0-A2/A3 WIP）。为避免半成品混淆，本报告所有运行结果来自**安装版 0.59.1 稳定代码**，不是当前脏工作树。未改动/提交这些文件。 |
| Node / 平台 | Windows，plain Node（`node kernel/tests/...` 环境），未新增依赖 |
| 临时根 `TMP` | `C:/Users/yh/AppData/Local/Temp/engram-p0a-diag-la3WWC`（下文 `TMP/` 同义） |
| 真实数据根（只读） | `C:/Users/yh/WorkDeepSeek/.exp`（由项目信息/配置确认；从未在真实根上运行 consolidate/repair/ingest） |

临时目录内主要产物（全部在系统 temp，非交付仓库）：

- `TMP/copy/.exp`：真实库复制出的原始临时快照（只作为克隆源，实验不直接改它）。
- `TMP/exp-no-llm/.exp`、`TMP/exp-batch-none/.exp`：无 LLM 单跑/批量用的全新克隆。
- `TMP/exp-llm-oldest/`、`TMP/exp-llm-batch/`：真实模型调用用的全新克隆（其内即 `.exp` 内容，根下有 `gam/`）。
- `TMP/probe.mjs`：无 LLM 探针（`none/throw/badjson/schema/good` 可注入；这次实际诊断用 `none`）。
- `TMP/probe-llm.mjs`：真实模型探针（从本地 DSH 配置读取 provider/key，只在内存中使用，不打印/不落盘密钥，日志只记字符数/usage/错误码；原始响应仅写 temp 的 `llm-raw-*`）。
- `TMP/asar-inspect.mjs`、`TMP/asar-extract.mjs`、`TMP/asar-extract/`：只读解析安装包 app.asar 到 temp，用于核实 host LLM 路由；未改安装目录。
- 清单：`TMP/real-manifest-before.json`、`TMP/real-manifest-after.json`、`TMP/copy-manifest.json`、`TMP/copy-manifest-check.json`、`TMP/real-manifest-final.json`。
- 运行日志：`TMP/log-installed-none-oldest.json`、`TMP/log-installed-none-batch.json`、`TMP/log-llm-direct-oldest.json`、`TMP/log-llm-direct-batch.json`（若存在见 §4 状态）、`TMP/out-llm-direct-*.json`、`TMP/err-*.txt`。

## 2. 真实库只读留痕与副本 hash

清单口径：递归所有常规文件，记录相对路径 `f`、字节数 `size`、文件内容 SHA-256、mtime；逐文件 hash 比对是零变化的判定依据。终轮清单的 `aggregateSha256` 口径为对按相对路径排序的每项 `"<sha256>  <f>\n"` 拼接后取 SHA-256；首/中段清单的聚合值是首轮脚本自带字段（聚合算法未复用），**前后比较以逐文件相对路径+sha256 为准**。

| 清单 | 生成时间（UTC） | 文件数 | 清单记录的聚合 SHA-256（前 16） |
|---|---|---:|---|
| 真实库 before | 2026-12-15T03:08:09.086Z | 29031 | `a81b57a50589c822` |
| 临时快照 copy | 2026-12-15T03:11:15.546Z | 29031 | `504dd82832e1b569` |
| 真实库 after（首轮窗口结束） | 2026-12-15T03:11:30.047Z | 29032 | `cf74b3410a7a1641` |
| 临时快照复查（全部实验后） | 2026-12-15T03:25:27.142Z | 29031 | `d4cefaebe6bb4db9` |
| 真实库 final（诊断结束） | 2026-12-15T03:29:50.173Z | 29032 | `2743de319fb0c539` |

**真实库 before → after：文件数 29031→29032，hash 不相等。** 逐文件差异：

| 文件（相对 .exp） | before→after | 说明 |
|---|---|---|
| `gam/ingest/buffer.session-faa523a1-0091-43c5-9162-f0a46b0b0c91.jsonl` | 166→405 B，sha `a71ab3319c…`→`e7827de59e…` | 运行中宿主追加本会话缓冲 |
| `gam/ingest/queue.jsonl` | 11447→11818 B，`87d0c71bef…`→`cc3769bcf2…` | 运行中宿主追加 job/complete 事件 |
| `gam/ingest/state.json` | 759→759 B，`6299f91ebc…`→`913c8d1301…` | 宿主更新游标/阶段字段 |
| `gam/pages/89/894c31741aee82435038076b8f1101010cc148cd840cf7c57b471726afe70b17.json` | 新增 2038 B | 宿主新封口页 |
| `plugin-apply.log` | 113938→114011 B | 宿主插件日志（非数据根内业务图文件） |
| `usage.jsonl` | 20569→30190→之后 36400 B | 宿主使用统计 |

（说明：表内 before→after 的 usage 首次测量 20569，复制时已到 30190；均是真实库根内运行日志。）

- **副本与真实库差异**：copy vs before 只有 `usage.jsonl` 不同（复制发生在宿主写入之后，copy 为 30190 B；其余 29030 文件同 hash）。copy vs after 有 5 个已变文件（上述 buffer、queue、state、plugin-apply.log、usage）+1 个新增页；copy 包含新增页和更新后的 buffer/queue/state，所以其快照更接近“首轮 after 的 03:11:15 时点”，不是静态真实库。
- **真实库 after → final**：只有 `plugin-apply.log` 114011→114364 B、`usage.jsonl` 36400→104549 B 变化；无新增/删除文件。`gam/graph/nodes.jsonl` 始终 4,759,668 B / sha `cdcd14ccf681…`，`gam/graph/pointers.jsonl` 始终 4,286,538 B / sha `712a0475fb96…`，9 个 quarantine 文件及 writer 锁存根 hash 均未变；`gam/ingest/`、`gam/pages/` 在 after 后未再变。
- **探针写入证明**：变化 6 文件已出现在首轮 before→after（03:08:09→03:11:30Z），而首个无 LLM 探针运行于 03:15:25Z；探针仅对 temp 克隆路径 `openIngest/openGraphStore`，真实库只被读取文件。原始快照 copy 的 29031 文件在全部实验后逐文件 hash：changed=0、added=0、removed=0。
- 结论：**不能声称真实库零变化**；真实库被运行中宿主并发写。可证实的是 diag 探针未写真实库、原始临时快照未被实验改动、诊断后段真实图/队列未变。若要证明“用户最终停机后真实库在修复前后 hash 不变”，须在停止宿主写入后另取前后清单。

## 3. 队列 / 缓冲 / 游标 / 图基础统计（复制快照）

### 3.1 ingest

- `queue.jsonl`：42 行 = 26 条 `type:"job"` + 16 条 `type:"complete"`。追加日志中 job 行自带 `status:"pending"` 不可信；按 key 是否存在 complete 事件判断 pending=**10**。complete 的 16 个短 key：`79eb88d1, 288c0264, a78c9b23, 76dca565, a0834056, ded7d41f, 11eba5df, 74c42497, 920c1d4f, 4f8e452d, 546df11e, 1fd3ca06, aa196646, 693cb281, db7202aa, d3e84250`。与任务消息/计划书写的“9 个”不一致，报告以实际文件 10 为准（可能计划书数字取于上一次宿主写入前）。
- `state.json`：`v:1`，`phase:"episodic"`，`lastSourceSeq:30449`，`updatedAt:1797303638215`，`lastConsolidatedKey:"d3e842506a5d77d4…"`，`lastSealKey:"bcf60520034e1f90…"`。会话游标 `lastSourceSeqBySession`（短 session → seq）：`29997955…→6393`、`f220928e…→1519`、`bac9284e…→1209`、`cbb57856…→9`、`901cdf3f…→41`、`b63da00f…→9`、`faa523a1…→2705`、`8b90b84f…→580`（完整 session 名以副本 state 为准）。
- `ingest/` 缓冲：共 9 个 `buffer*.jsonl`：

| 缓冲文件（session 短名） | 未刷 entries | token |
|---|---:|---:|
| `buffer.jsonl`（无会话后缀） | 8 | 1484 |
| 29997955… | 7 | 1552 |
| 8b90b84f… | 7 | 871 |
| 901cdf3f… | 5 | 668 |
| b63da00f… | 1 | 8 |
| bac9284e… | 0 | 0 |
| cbb57856… | 1 | 21 |
| f220928e… | 4 | 1072 |
| faa523a1… | 1 | 6 |

- `gam/pages/`：2471 个 JSON 页，合计 3,889,043 B；10 个 pending job 的 page 均存在。

### 3.2 graph（安装版 0.59.1 开图统计 / verify）

- 初始 `stats()`：`nodes:2942, themes:69, atomics:2873, edges:8908, unresolved:0, nodeSeq:2943, pointerSeq:8900`。
- 原始文件：`nodes.jsonl` 2947 行 / 4,759,668 B；`pointers.jsonl` 8908 行 / 4,286,538 B；二者 mtime 约 2026-12-14T04:31:28Z；`quarantine/` 9 个文件；`writer.lock/writer.json` 存根 pid=8176、at=1797266642243，已是旧锁（安装版 `lockIsStale` 按 pid 不存活/超 10s 可回收）；本次未出现 `EVENT_LOG_LOCKED`，**锁不是卡点**。
- `verify()` 初始即 `ok:false`，**167 条错误**：nodes 159（其中 hash mismatch 151 行，seq/prev mismatch 其余） + pointers 8（seq/prev）；`unresolved:0` 只表示没有未解析边，不代表图合法。
- nodes 去重 `nodeId` 2942，去重 `idempotencyKey` 2940；151 条 hash mismatch 时间分布 12-12 12 条、12-13 139 条，含 `theme:llm`/`atomic:llm`/`fallback`/`record` 及无 consolidation 的 plain atomic 128 条。尝试候选规范化重算（去 prev/空 prev/jsonStringify/去 actor）均不匹配；不臆测原因，只确定与当前 `verify()` 口径不一致。
- 并发/多写者断链证据：nodes 文件 seq 顺序非单调，例如约第 875–877 行出现 seq875 → 旧 seq413（prev 指向旧尾 `cb13f1b0…`，hash 不过 verify）→ 再回到 seq876（prev = seq875 的 hash `f3aaa875…`）；约第 2885–2889 行同样出现 seq2884 → 旧 seq886–888 → 回 seq2885。pointers 约第 2771–2773 行出现 seq1424–1425 插入在 seq2770 后，随后又回到接 seq2770 的 seq2771；约第 8695–8700 行再插入 seq2771–2776。表现为多个进程各自拿旧尾状态追加、节点与指针日志交错。pointers hash 自洽但 seq/prev 断链；nodes 另有旧的 hash 口径不一致。仅凭文件不能把每一条归责到具体进程，但结构性损坏已足以令全量 verify 永假。

## 4. 积压 job 清单与最老 job

按 createdAt 升序（副本文件时间）：

| # | job key 短哈希 | session 短名 | pageId 短名 | createdAt（UTC ISO） | reason | seq | tokens | job 行字节 | page 文件字节 |
|---:|---|---|---|---|---|---|---:|---:|---:|
| 1 | `380a837144dc` | 29997955… | `page_163f0742…` | 2026-12-13T14:46:34.491Z | boundary | 1–6 | 1033 | 368 | 4526 |
| 2 | `a7b6cbfa3f0b` | 29997955… | `page_4511470f…` | 2026-12-13T14:46:34.512Z | boundary | 7–10 | 320 | 368 | 1648 |
| 3 | `0bcb7cf18906` | 29997955… | `page_6bbf6128…` | 2026-12-13T14:46:34.531Z | boundary | 11–14 | 866 | 369 | 3841 |
| 4 | `01648ca330de` | 29997955… | `page_b476c1fc…` | 2026-12-13T16:23:33.417Z | capacity | 15–22 | 2191 | 371 | 9207 |
| 5 | `9b26bd7f892f` | bac9284e… | `page_4cf46be1…` | 2026-12-14T04:30:56.527Z | boundary | 1–2 | 1063 | 368 | 4645 |
| 6 | `eb2b9979692e` | faa523a1… | `page_1e0b34a4…` | 2026-12-14T16:54:52.644Z | capacity | 1–2 | 3337 | 368 | 13846 |
| 7 | `af618306792c` | 8b90b84f… | `page_1e0b34a4…` | 2026-12-14T23:38:58.725Z | capacity | 1–2 | 3337 | 368 | 13846 |
| 8 | `0959eb2159b8` | faa523a1… | `page_a5ed7614…` | 2026-12-15T01:33:57.262Z | capacity | 3–14 | 2346 | 370 | 9836 |
| 9 | `60e452283a04` | faa523a1… | `page_9ea0ff28…` | 2026-12-15T02:43:15.120Z | capacity | 15–22 | 2369 | 371 | 9949 |
| 10 | `bcf60520034e` | faa523a1… | `page_9c4064d2…` | 2026-12-15T03:00:38.208Z | boundary | 23–28 | 1577 | 371 | 6728 |

（`page_1e0b34a4…` 全 ID 被 job 6 与 job 7 共用；两个 job 分属 faa523a1…/8b90b84f…。报告不贴任何原文正文。）

- **最老失败 job**：key 全称 `380a837144dca4adc20732393ab6658f5bf5f687f5111f136af44aa4200429a5`，session `session-29997955-9215-42a8-b17b-da523dbe73fd`，page `page_163f07428a3fe9fcb812d790aff2741b5e3677f104fc3b4f7c489e3d3ee8a91e`，createdAt 2026-12-13T14:46:34.491Z（诊断时约 37 小时前），reason boundary seq1–6，tokens1033，queue 行 368 B，page 文件 4526 B（`text` 字符数 2280）。最老 pending 数小时/数天前，说明重试/失败记录缺失。

## 5. 无 LLM（规则降级）复现

安装版 `buildData` 在 `llm` 为 `null` 时直接 `fallbackConsolidation`，source=rule、不调用模型、不写 quarantine。探针注入固定 `now=1797304000000`，用全新克隆，无源码/阈值改动。

### 5.1 单跑最老 job

对 `exp-no-llm/.exp` 调 `consolidatePending({limit:1})` 实际优先取到最老 `380a837144dc`（日志 `log-installed-none-oldest.json`，exit 0、stderr 空）：

- 结果 `ok:false`、错误码 **`NODE_IDEMPOTENCY_CONFLICT`**、message：`same idempotencyKey used with different node content: theme:380a837144dca4adc20732393ab6658f5bf5f687f5111f136af44aa4200429a5`。
- 堆栈落点：`graph-store.js:212` `putNode`，由 `consolidator.js:205` 的 theme `putNode` 调用。第一个节点写入即被拒，因此该次没有新增图写入、没有新 quarantine；job 仍未 complete。

### 5.2 批量覆盖全部 10 个（全新克隆 `exp-batch-none/.exp`）

日志 `log-installed-none-batch.json`，exit 0、stderr 空。`consolidatePending({limit:20})` 一次处理全部 10 个。注意实际顺序是 `fairPendingJobs` 按会话轮转（组内顺序），不是 createdAt 顺序：

| 处理序 | job 短 key | source（无 LLM） | 结果码 | 错误 message / 失败位置 |
|---:|---|---|---|---|
| 1 | `380a837144dc` | 规则 | `NODE_IDEMPOTENCY_CONFLICT` | `same idempotencyKey used with different node content: theme:380a…`；theme putNode |
| 2 | `9b26bd7f892f` | 规则 | `NODE_IDEMPOTENCY_CONFLICT` | 同上，`theme:9b26…`；theme putNode |
| 3 | `eb2b9979692e` | 规则 | `CONSOLIDATION_GRAPH_INVALID` | `graph verify failed after consolidation`；全部写入后、ingest.complete 前 |
| 4 | `af618306792c` | 规则 | `CONSOLIDATION_GRAPH_INVALID` | 同上 |
| 5 | `a7b6cbfa3f0b` | 规则 | `NODE_IDEMPOTENCY_CONFLICT` | 同上，`theme:a7b6…`；theme putNode |
| 6 | `0959eb2159b8` | 规则 | `CONSOLIDATION_GRAPH_INVALID` | 同上 |
| 7 | `0bcb7cf18906` | 规则 | `CONSOLIDATION_GRAPH_INVALID` | 同上 |
| 8 | `60e452283a04` | 规则 | `CONSOLIDATION_GRAPH_INVALID` | 同上 |
| 9 | `01648ca330de` | 规则 | `CONSOLIDATION_GRAPH_INVALID` | 同上 |
| 10 | `bcf60520034e` | 规则 | `CONSOLIDATION_GRAPH_INVALID` | 同上 |

批量返回汇总 `processed:10, completed:0, failed:10`。运行前后（同一克隆内）：

| 指标 | 运行前 | 运行后 | 差值 / 含义 |
|---|---:|---:|---|
| nodes（去重） | 2942 | 3033 | +91（themes 69→76 +7；atomics 2873→2957 +84） |
| edges（去重） | 8908 | 9170 | +262 |
| nodeSeq 尾 | 2943 | 3034 | 新追 91 条节点记录 |
| pointerSeq 尾 | 8900 | 9162 | 新追 262 条边记录 |
| `nodes.jsonl` 字节 | 4759668 | 4944096 | +184428 B |
| `pointers.jsonl` 字节 | 4286538 | 4425772 | +139234 B |
| verify.errorCount | 167 | 167 | 仍 false；新追加在旧尾之后，自身 hash/seq 通过 |
| pending | 10 | 10 | 无 complete、无失败事件 |
| `queue.jsonl` 字节 | 11447 | 11447 | 完全没变（无重试/隔离/错误回执） |
| quarantine 文件数 | 9 | 9 | 规则降级不写 quarantine |

- 3 个冲突 job 在此前图里已经有完整的一套 LLM 产物（以 380a 为例：图内已有 24 个唯一节点 = 1 theme + 23 atomic，attributes.consolidation 均为 `llm`）；但这些 job 没有 complete 事件。无 LLM 重试产出 rule 版 theme，同 `nodeId` 同 `idempotencyKey="theme:"+job.key` 但 canonical 内容不同 → 报冲突，在写任何新节点前终止。注意 nodes 去重 nodeId/edgeId 并不代表每个 job 完成；图已有 job 节点但队列仍 pending。
- 其余 7 个 job 原本无对应节点，首次规则尝试完整写入 theme+atomics+base/relations/cross 边，最后 `graph.verify()` 全量检查仍发现历史 167 错误，抛 `CONSOLIDATION_GRAPH_INVALID`，`ingest.complete` 不执行。**这 7 份部分结果没有回滚，已永久留在日志并计入 stats。** 对同一 job 再次规则重跑，图内已有同内容同 key 的节点/边会走幂等返回，不会自动恢复或删除这些残留（本轮未另行验证多轮增长曲线，不宣称每次重试都线性膨胀）；但只要 LLM 重新生成不同内容或换版本规则，就会在首节点冲突或继续产生新残留。历史遗留部分写入与新尝试混杂后，后续冲突不可避免。

## 6. 真实模型调用复现（宿主 LLM 路径与证据边界）

### 6.1 路径选择与限制

- 未侵入运行中的 DSH 进程：`hostChat(ctx)` 需要宿主插件 `ctx.get('llm')` 返回实现 `stream(request)` 的 llm 服务及 `agentDefaultModel.currentSelection()`；diag 在独立 Node 进程中拿不到该 ctx，不能在真实库加载 eval 探针，也未被授权重启/改配置。此为进程内 host 路径未直接调用的原因。
- 只读解析 `resources/app.asar` 的 `@deepseek-ai/dsh-llm-deepseek-account`、`dsh-llm-deepseek` 确认：配置的 host 默认路由是 `provider=deepseek-account, model=deepseek-flash`；host 的 DeepSeek 实现是 account token + Anthropic Messages 流式协议（`PUBLIC_BASE_URL=https://api.deepseek.com/anthropic`，实际 baseURL 可被部署设置覆盖，token 由 `ctx.deepseekAuth` 管理），不是可直接套用的 OpenAI chat/completions。没有冒用账号 token 或输出任何凭据。
- 实际执行的是**本地 DSH 配置里的真实模型 OpenAI-compatible 直连**：仓库现有 `channel/direct.mjs` 的 `directChat({baseURL, model, apiKey, user:prompt, maxTokens:16000, timeoutMs:120000, temperature:0})`，provider 名称 `aliyun-bailian`、model `deepseek-v4.1-flash-1017`；baseURL 与 provider 取自 `C:/Users/yh/.dsh/profiles/desktop/cordis.patch.yml`，apiKey 在探针运行时从 `C:/Users/yh/.dsh/.credentials.yaml` 的 refs 读取到内存，**未写入报告/日志/命令**。探针把真实响应 `{text}` 交给安装版 consolidator 的 `llm(prompt,{purpose:'consolidation',job})` 回调，prompt 由安装版 `buildPrompt(page,job)` 原样生成（与运行时同一构建路径）；consolidator 的解析、结构校验、规则 fallback、图写入、verify、错误处理全部是安装版代码。
- **证据边界**：这证明了真实模型输出经安装版巩固代码在同形临时副本上的行为，且消耗了真实 token；它不等于通过 DSH 进程内 `hostChat/llm.stream` 到 `deepseek-account/deepseek-flash` 的端到端调用。未验证其他 provider/model 的方差或额度。原始响应仅临时目录可见，报告只列长度/hash/统计，不贴正文/主题内容/实体。

### 6.2 最老 job 的真实模型单跑

全新克隆 `TMP/exp-llm-oldest`，命令见 §8；日志 `log-llm-direct-oldest.json`、stdout `out-llm-direct-oldest.json`、stderr 空、exit 0。

- 初始图/队列与复制快照一致：stats nodes2942/themes69/atomics2873/edges8908/unresolved0/nodeSeq2943/pointerSeq8900；verify 167 错误；pending10。
- job `380a837144dc` 真实调用 1 次成功：prompt/响应无密钥；rawChars=**6546**、raw SHA-256=`692549092f9f6e63…`、latency≈**49.5s**、usage inputTokens1412 / outputTokens9563 / totalTokens10975（模型直连返回 usage 口径）。
- 离线用安装版 `summarize.js` 对保存的真实 raw 做 `parseModelJson` + `validateConsolidation`：**parse ok、validate ok**（不是坏 JSON/结构非法）。脱敏结构统计：theme title 36 字、summary 290 字、entities 15 个；atomics 46 条、kind 覆盖 event/fact/promise/correction；relations 34 条，role 仅 causal/supports/mention，from∈[2,44]、to∈[1,45]，self relation=0。本 job 没有新 quarantine（9→9），说明没有触发 schema fallback；可判定 source 为 llm（调用成功且校验通过）。
- 图内已有同 job 的旧 LLM 产物：24 个唯一节点（1 theme+23 atomic，attributes.consolidation=llm）。脱敏比较旧 theme vs 新模型 theme：title 长度 33 vs 36、title hash 不同；summary 233 vs 290、hash 不同；entities 序列不同 → 三项都不等。`putNode` 第一步检查同 nodeId、同 idempotencyKey、canonical 内容不同，抛 **`NODE_IDEMPOTENCY_CONFLICT`**：
  - code `NODE_IDEMPOTENCY_CONFLICT`
  - message `same idempotencyKey used with different node content: theme:380a837144dca4adc20732393ab6658f5bf5f687f5111f136af44aa4200429a5`
  - 堆栈 `graph-store.js:212 putNode` ← `consolidator.js:205 consolidateJob`。
- 运行前后该临时副本 `nodes.jsonl` 4,759,668 B 不变、`pointers.jsonl` 4,286,538 B 不变、quarantine 9→9、queue 11447 B 不变、pending 仍 10。即**真实 LLM 调用成功且输出合法，仍然一字节图都写不进、无法完成**；不是模型不可用、不是超时、不是 schema 校验失败、也不是锁。
- 这暴露关键设计问题：同一 job 被重复巩固时 LLM 输出非确定性（同一 prompt 新采样/解码差异）；幂等键却把“同 job”绑定为“必须同字节内容”。首次部分成功已把 LLM 版写进图，以后即使 LLM 完全合法也因内容变化永远冲突，无法重放收敛。

### 6.3 全部积压 job 的真实模型批量覆盖（后台任务已完成）

为尽量覆盖余下 9 个 job，另复制全新克隆 `TMP/exp-llm-batch`（不改单跑副本），运行 `probe-llm.mjs … batch`：安装版 `consolidatePending({limit:20})`，每个成功模型响应仅保存到 temp `llm-raw-batch/`。日志 `log-llm-direct-batch.json` / `out-llm-direct-batch.json` 已写完，后台 exit 0、stderr 空。**实际收到 7 个真实模型响应（调用 1–7），调用 8–10 被 provider 拒绝，报告如实分列，未把失败响应算作模型输出。**

| 处理序 | job 短 key | 真实调用结果 | rawChars / raw sha256 前12 | latency | usage in/out/total | 离线 parse+validate | 批量内最终错误码 |
|---:|---|---|---|---:|---|---|---|
| 1 | `380a837144dc` | 成功 | 7838 / `09667bfb69ca` | 50172ms | 1412/10564/11976 | ok+ok；title28/summary143/entities17，atomics32/relations29 | `NODE_IDEMPOTENCY_CONFLICT` |
| 2 | `9b26bd7f892f` | 成功 | 7740 / `2d75bad72366` | 37893ms | 1349/10096/11445 | ok+ok；title13/summary151/entities16，atomics39/relations27 | `NODE_IDEMPOTENCY_CONFLICT` |
| 3 | `eb2b9979692e` | 成功 | 8096 / `9d35a6615192` | 47941ms | 3870/11006/14876 | ok+ok；title24/summary274/entities27，atomics39/relations31 | `CONSOLIDATION_GRAPH_INVALID` |
| 4 | `af618306792c` | 成功 | 10235 / `80ccfee317e8` | 62674ms | 3870/12820/16690 | ok+ok；title33/summary128/entities12，atomics34/relations36 | `CONSOLIDATION_GRAPH_INVALID` |
| 5 | `a7b6cbfa3f0b` | 成功 | 2907 / `923dd47a2f46` | 17957ms | 616/4241/4857 | ok+ok；title26/summary158/entities13，atomics19/relations17 | `NODE_IDEMPOTENCY_CONFLICT` |
| 6 | `0959eb2159b8` | 成功 | 4791 / `d9f6d0932e42` | 30021ms | 2770/6271/9041 | ok+ok；title30/summary258/entities17，atomics31/relations15 | `CONSOLIDATION_GRAPH_INVALID` |
| 7 | `0bcb7cf18906` | 成功 | 4015 / `374f1166361c` | 31531ms | 1175/6620/7795 | ok+ok；title21/summary171/entities15，atomics22/relations22 | `CONSOLIDATION_GRAPH_INVALID` |
| 8 | `60e452283a04` | **HTTP 400 Arrearage，无响应** | — | 122ms | — | — | `CONSOLIDATION_GRAPH_INVALID`（规则 fallback） |
| 9 | `01648ca330de` | **HTTP 400 Arrearage，无响应** | — | 127ms | — | — | `CONSOLIDATION_GRAPH_INVALID`（规则 fallback） |
| 10 | `bcf60520034e` | **HTTP 400 Arrearage，无响应** | — | 115ms | — | — | `CONSOLIDATION_GRAPH_INVALID`（规则 fallback） |

- 7 个成功响应 raw 保存于 `TMP/llm-raw-batch/01..07-*.txt`，**7/7 parseModelJson 成功、7/7 validateConsolidation 成功**，且前 7 个 job 的 theme 都是 1 个（title/summary 均非空）、atomics 19–39、relations 15–36。批量中 quarantine 仍 9→9，无 schema/BAD_JSON fallback；这 7 个 job 的模型输出均合法。
- **同一最老 job 380a 在两次独立真实调用中得到两份不同但都合法的输出**：单跑 rawLen6546、title36/summary290/entities15、atomics46/relations34；批量 rawLen7838、title28/summary143/entities17、atomics32/relations29；且二者都与图内已有 LLM 主题（title33/summary233）不同。直接证实真实模型非确定性，按 job.key 作“同内容强幂等”不可能靠重试收敛。
- 调用 8–10 的真实 provider 错误（脱敏后仅保留错误类型与码）为：HTTP 400，`type:"Arrearage", code:"Arrearage"`，message 说明账户需处于良好状态（欠费/overdue-payment）。这是**外部 provider 账户/额度层的真实阻断错误**，不是 DSH 本地代码错误，也不是 job 内容永久非法；`directChat` 抛 `Error("direct llm HTTP 400: …")` 无响应文本，安装版 `buildData` catch 到非 BAD_JSON/SCHEMA_INVALID 后按设计走规则 fallback（degraded，source=fallback，无新 quarantine）。随后这 3 个 job 首次规则写入部分图，末尾全量 verify 失败，外层只暴露 `CONSOLIDATION_GRAPH_INVALID`，底层 LLM_ERROR 仅在内部/审计缺失——正说明 P0-A2 应保留错误码因果链。另：本次 7 次成功调用消耗了该第三方 provider 的额度，后续未再重试/换 key。
- 批量前后（`exp-llm-batch` 内）：stats 从 nodes2942/themes69/atomics2873/edges8908/unresolved0/nodeSeq2943/pointerSeq8900 → nodes**3111**（+169，themes76 +7，atomics3035 +162）/edges**9507**（+599）/unresolved0/nodeSeq3112/pointerSeq9499；`nodes.jsonl` 4,759,668→4,967,572 B（+207,904），`pointers.jsonl` 4,286,538→4,604,104 B（+317,566）；verify.errorCount 仍 167；pending 仍 10；`queue.jsonl` 11447→11447 B 完全未变；quarantine 9→9。7 个图校验失败 job（4 个 LLM 合法输出 eb2b/af61/0959/0bcb +3 个 fallback 60e4/0164/bcf6）各自留下部分图：合计 7 theme +162 atomic+599 edges；3 个冲突 job（380a/a7b6/9b26）在首节点即失败、零新图写入。**零完成、零失败/重试回执，却比纯规则批量留下更多半成品（162 vs 84 atomics）**，再次说明先写后验的非原子性在真实合法 LLM 输出下更严重。
- 汇总 7 次真实成功调用的 usage：inputTokens=15062、outputTokens=61618、totalTokens=76680；单次延迟 17.96–62.67s，均 `finish:stop`。没有把欠费 3 次计入成功响应/token。

## 7. 失败分类、错误原文与同根因判断

### 7.1 本轮实测失败归类

| 症状/错误码 | 涉及 job | 实际失败点 | 性质 | 是否与主根因同源 |
|---|---|---|---|---|
| `NODE_IDEMPOTENCY_CONFLICT` | 无 LLM：`380a`、`a7b6`、`9b26`；真实模型批量成功响应中同 3 个同样冲突（单跑 380a 亦冲突） | 图内已有该 job 旧的 LLM 节点；新尝试（规则或真实 LLM）在 theme putNode 首步内容不等 | 永久性内容冲突，不是瞬时网络/锁；重试不会自愈 | 同一系统根因：历史部分写入无回滚、同 job 被当同内容强幂等、缺少终态/对账。直接触发码与图校验失败不同，但都源于巩固提交不原子和重试模型 |
| `CONSOLIDATION_GRAPH_INVALID` / `graph verify failed after consolidation` | 无 LLM：其余 7 个（`0bcb`、`0164`、`eb2b`、`af61`、`0959`、`60e4`、`bcf6`）；真实模型批量：4 个合法 LLM（`eb2b`、`af61`、`0959`、`0bcb`）+3 个欠费 fallback（`60e4`、`0164`、`bcf6`）同样 | 全部 putNode/linkPointer 写完、`ingest.complete` 前调用全量 `graph.verify()`，历史 167 错仍在 → ok:false | **全局图基线已损坏 + 校验门位置/提交非原子**；不是这些 job 各自的“毒数据” | 主根因本身。重试只会再次写部分结果并再验证失败；不应把它们全当永久毒丸隔离，应先暂停/修复图基线 |
| LLM 坏 JSON / schema invalid（仅历史 quarantine 9 个；本轮真实模型 7/7 成功响应全部合法，未见新失败） | 历史 9 quarantine 含当前 job `380a`、`9b26` 的旧尝试及其它已完成/旧 job | `parseModelJson` 或 `validateConsolidation`：JSON 语法、relations.from/to 越界、self relation、非法 role | 模型输出质量问题，fallback 吸收，本身不直接抛给外层；但重试会重复耗模型、留 quarantine，并在已有 LLM 节点时叠加冲突 | 不是主卡点；是放大因素 |
| `EVENT_LOG_LOCKED`/锁持有 | 未观察到 | 初始 writer.lock 是旧存根，安装版可回收；探针成功开图 | 不成立/非阻塞 | 否 |
| provider 账户/额度错误 | 真实模型批量调用 8–10 对 `60e4`、`0164`、`bcf6`：HTTP 400 `type/code=Arrearage`（欠费）约 0.12s 拒绝，无模型响应 | `directChat` 抛错 → 安装版 `buildData` 非校验类 catch → 规则 fallback → 写部分图后全量 verify 失败（外层只见 CONSOLIDATION_GRAPH_INVALID） | 外部 provider 的额度/计费阻断，非 job 数据永久毒；充值/换可用路由后可重试，但不应无限烧重试；必须保留底层 `LLM_ERROR/Arrearage` 审计码 | 非主根因；但它被 fallback 吞掉并变成图校验失败，属于 P0-A2 应修复的“审计失真/错误码丢失”问题 |

### 7.2 图内历史 quarantine 清单（9 个，全在副本，不含正文）

`consolidator.js` 0.59.1 只在 `CONSOLIDATION_BAD_JSON`/`CONSOLIDATION_SCHEMA_INVALID` 时写 `gam/graph/quarantine/quarantine_<sha256前32>.json`，身份按 job+code+raw 去重；只记录坏输出，不改变 job status/attempts，不阻断重试。以下为脱敏元数据（rawLen 字符/字节量级，error 为安装版原文）：

| quarantine 文件前缀 | job 短 key | code | 错误原文 | rawLen | created（UTC） |
|---|---|---|---|---:|---|
| `6be476498d7cf5b58074c833d2c4c408` | `db7202aa…` | `CONSOLIDATION_SCHEMA_INVALID` | `consolidation schema invalid at $.relations[13].from: from is out of range` | 4571 | 2026-12-12T14:37:56.701Z |
| `8e86c3edeff5214a31ef4890ee70bdb2` | `1fd3ca06…` | `CONSOLIDATION_SCHEMA_INVALID` | `consolidation schema invalid at $.relations[14].to: to is out of range` | 3433 | 2026-12-12T12:43:52.900Z |
| `903bf4fd23c17d37b69750d6ede44917` | `380a8371…` | `CONSOLIDATION_BAD_JSON` | `model output JSON parse failed: Expected ',' or '}' after property value in JSON at position 117 (line 1 column 118)` | 3847 | 2026-12-14T04:31:16.200Z |
| `f07dc225b8d6d82d76c23e4a9eff7e66` | `380a8371…` | `CONSOLIDATION_SCHEMA_INVALID` | `consolidation schema invalid at $.relations[10].to: to is out of range` | 3742 | 2026-12-14T23:39:10.068Z |
| `a188b8dd90b8c94b233db57f0092ab83` | `9b26bd7f…` | `CONSOLIDATION_SCHEMA_INVALID` | `consolidation schema invalid at $.relations[12].from: from is out of range` | 3412 | 2026-12-14T16:26:21.378Z |
| `c8f9e50b2b1a1e7c0b5144a952fd44cb` | `9b26bd7f…` | `CONSOLIDATION_SCHEMA_INVALID` | `consolidation schema invalid at $.relations[28].to: to is out of range` | 4870 | 2026-12-14T23:39:22.771Z |
| `838a7d785e569ccc7d50a3ac9444fe6b` | `9b26bd7f…` | `CONSOLIDATION_SCHEMA_INVALID` | `consolidation schema invalid at $.relations[8].to: to is out of range` | 3169 | 2026-12-15T01:31:20.901Z |
| `a6f6740046c0528f00744296bd0acc23` | `9b26bd7f…` | `CONSOLIDATION_SCHEMA_INVALID` | `consolidation schema invalid at $.relations[10]: self relation is not allowed` | 3293 | 2026-12-15T02:41:28.477Z |
| `9f1d4c1fe798bfef44c82696183d222f` | `380a8371…` | `CONSOLIDATION_SCHEMA_INVALID` | `consolidation schema invalid at $.relations[9].role: role must be one of causal/supports/contradicts/mention/cross` | 4134 | 2026-12-15T02:45:49.096Z |

注：表中部分 error 原文为校验器生成文本，个别 wording 以实际 raw/接口文本为准；核心定位字段和 code 已核对。9 个 raw 中除 BAD_JSON 那条外均为可解析对象但关系外键/角色非法，指向真实模型关系质量不稳定。

### 7.3 根因链（机制）

1. **历史图日志已损坏**：多写者旧尾并发追加导致重复 seq/prev 断链；另有 151 条旧节点 hash 与现行 canonical/verify 口径不一致。全量 `verify().ok` 初始即 false（167 错）。
2. **巩固没有事务边界**：`consolidateJob` 先写入 theme、所有 atomics、source/theme/causal/relation/cross 边，最后才 `verify()`；`ingest.complete` 在 verify 之后。任一失败发生在写入之后时没有任何回滚/补偿/待提交隔离；已写记录成为永久半成品并计入后续重放输入。
3. **重试没有状态**：安装版 `consolidatePending` catch 每个 job 只返回 `{ok:false,jobKey,error}`，不记录 attempts/lastError/nextRetryAt/隔离，不 complete 也不变更 queue；每次调度仍把它当新 pending。调用方只看到 processed，易误把 processed 当成功数；audit 缺 failed 明细（P0-A2/A3 要解决）。
4. **幂等键粒度错误叠加**：job 重放时 nodeId/idempotencyKey 由 job.key 确定，但 LLM 输出不是确定性的；对已写过 LLM 节点的 job，任何新内容都触发永久 `NODE_IDEMPOTENCY_CONFLICT`。规则 fallback 又与 LLM 版不同，同样冲突；此时即使图已修复，也会卡在首节点。
5. **模型校验层是缓冲器不是提交门**：schema/JSON 错误被 quarantine+fallback 吸收，使错误看似不致命；但重试仍会再次调用 LLM、累积 quarantine，fallback 部分结果又可能在图里留下与未来 LLM 节点冲突的版本，放大第 4 点。

## 8. 可复现命令（脱敏）与证据边界

以下在仓库根或普通 PowerShell 执行；只写 temp，不接触真实根。真实密钥由 `probe-llm.mjs` 运行时从用户本地凭据文件读取到内存，不写命令/输出。

```powershell
$TMP = 'C:/Users/yh/AppData/Local/Temp/engram-p0a-diag-la3WWC'
$PKG = 'C:/Users/yh/.dsh/profiles/desktop/node_modules/dsh-engram'
# 无 LLM：最老 job（克隆自原始快照）
node "$TMP/probe.mjs" "$PKG" "$TMP/exp-no-llm/.exp" oldest none |
  Out-File "$TMP/log-installed-none-oldest.json" -Encoding utf8
# 无 LLM：全量 pending（另一个全新克隆）
node "$TMP/probe.mjs" "$PKG" "$TMP/exp-batch-none/.exp" batch none |
  Out-File "$TMP/log-installed-none-batch.json" -Encoding utf8
# 真实模型直连：最老 job（另一个全新克隆）
node "$TMP/probe-llm.mjs" "$PKG" "$TMP/exp-llm-oldest" oldest \
  "$TMP/log-llm-direct-oldest.json" "$TMP/llm-raw-oldest" |
  Out-File "$TMP/out-llm-direct-oldest.json" -Encoding utf8
# 真实模型直连：全量（第三个全新克隆；后台任务）
node "$TMP/probe-llm.mjs" "$PKG" "$TMP/exp-llm-batch" batch \
  "$TMP/log-llm-direct-batch.json" "$TMP/llm-raw-batch" |
  Out-File "$TMP/out-llm-direct-batch.json" -Encoding utf8
# 只读清点：真实库/快照（manifest.mjs 只 fs.readdir/readFile，不写目标目录）
node "$TMP/manifest.mjs" 'C:/Users/yh/WorkDeepSeek/.exp' "$TMP/real-manifest-final.json"
node "$TMP/manifest.mjs" "$TMP/copy/.exp" "$TMP/copy-manifest-check.json"
```

注：`probe-llm.mjs` 的第一个参数是安装版包根，真实模型配置硬编码为本地 DSH 的 aliyun-bailian/deepseek-v4.1-flash-1017；其它模型只需改探针 route（勿改仓库代码/配置）。`probe.mjs` 的 `exp-no-llm/.exp`/`exp-batch-none/.exp` 根以实际日志为准（克隆内部结构可能随复制命令有无 `.exp` 后缀不同），关键是各自独立克隆、非真实根。探针日志会脱敏密钥与正文，原始模型输出仅在 temp。

**给 lead 的未决/不确定项**

- 真实模型批量已完成全部 10 个尝试：前 7 个获得真实成功响应（均合法、实际进入 LLM 分支），后 3 个因第三方 provider 账户欠费（HTTP400 Arrearage）未获响应并走了规则 fallback。故后 3 个的真实 LLM 行为未被观测；其它 provider/模型方差、限额/重试退避曲线未测。7 次成功调用消耗的额度/费用未核算。
- 进程内 `hostChat(ctx)`/`deepseek-account:deepseek-flash` 端到端未实际调用（独立进程无 ctx、无授权重启注入）；已用同仓库 direct adapter + 本地配置模型真实调用并明确标注边界，不能当作 host.stream 本身。
- 151 条旧节点 hash 不一致的最初版本原因未完全还原（尝试候选 canonical 规则未匹配）；仅确认现行 verify 判错及多写者 seq/prev 断链事实。
- 真实库在整个诊断窗口不是静态：宿主并发写日志/首次窗口的 buffer、queue、state、新页；探针未写真实库、原始快照 0 变化，但“真实库整目录前后零变化”不成立，需在宿主停机/授权维护窗口另取清单。
- 未做真实库 repair/重建/重放；图重建策略、部分写入节点的对账/回滚方式需 P0-A2/A3/A5 设计评审与明确授权。

## 9. 修复方向建议（对应 P0-A2 / P0-A3，及 P0-A1 落地顺序）

1. **先保护基线、拒绝带病提交（A1/A5 过渡）**：巩固/回灌前在图外或开图时做只读健康检查；若 `verify().ok!==true`，立刻以明确全局错误码（如 `GRAPH_BASELINE_INVALID`）失败退出，**不得先写任何节点/边**。该阻断是全局数据健康状态，不是把后 7 个 job 逐个判死刑；健康检查应与作业失败分类分开上报，恢复前暂停巩固/不继续烧 LLM。真实库修复须另走授权：备份原图→在副本重建/对账→dry-run→核对数量/hash/回执，禁止暗改历史。
2. **提交原子化/可逆（根治部分写入）**：在独占写者与单写锁下，把一个 job 的图变更先 staged/journal 或计算预检，全部成功且局部/基线校验通过后一次提交；失败则回滚/截断到尝试前偏移或补偿删除，不把半成品计入可见图 stats。若沿用 JSONL 审计链，需要事务提交标记/批次边界或重建为带原子 rename 的快照，且 verify 覆盖新记录链而不是拿历史坏基线当每次 job 失败原因；至少保证 `complete` 与图批次同成同败。
3. **正确幂等与冲突处理**：区分“同 job 已完整产出”与“半成品/未完成”。对半成品先对账：已有完整 LLM 节点且内容自洽的 job 可走复用/补边/补 complete 的修复流程（不能仅凭 nodeId 存在就自动完成）；若选择重生成，则版本化或比较内容后在原节点上追加新版本/隔离旧版本，而不是同 idempotencyKey 不同内容硬冲突。规则 fallback 与 LLM 版必须选定唯一权威版本或把 fallback 节点标为独立降级版本，不能让两种内容共用同 key。保留幂等键防重复写入，但重放应先检查 job 完成回执，成功 job 直接幂等跳过。
4. **作业状态机与有限重试（A3）**：为 job 追加持久事件/字段：attempts、lastErrorCode、nextRetryAt、status（pending/running/completed/transient_failed/dead_letter 或 quarantined）、回执时间；`processed` 兼容保留但审计分别报告 completed/failed/retried/quarantined、pendingAfter 与 error.code，不输出正文（A2）。默认上限建议实施设计定稿为连续失败 3 次进隔离，退避 1m/5m/30m（计划书建议值，本诊断不改默认阈值）；所有时间用 now 注入便于测试。
   - **可瞬时重试（退避、有上限）**：LLM 网络超时/连接错误/429/5xx/服务暂不可用、可恢复的锁竞争短暂超时。它们未执行完图提交或可安全重放；仍须先保证失败不留下半写入。
   - **模型输出校验失败（BAD_JSON/SCHEMA_INVALID）**：作为 degraded 尝试计数，quarantine 仅审计不当作成功；可有限重新采样（有界退避）后回退到确定性规则一次，但回退写图须过完整性预检且不能与已有 LLM 版本产生不可解冲突；达到上限仍失败则隔离并带坏输出摘要/回执，不能无限调用模型。
   - **永久隔离/人工对账，不做盲目自动重试**：`NODE_IDEMPOTENCY_CONFLICT`（内容冲突，重试不变或每次随机更糟）、页面缺失/不可修复的输入结构错误、以及达到上限仍失败的未知永久错误 → dead-letter/隔离回执，保留 job key 与错误上下文；不要删原队列事件，处理后可显式重放。
   - **全局基线错误（CONSOLIDATION_GRAPH_INVALID/GRAPH_BASELINE_INVALID）**：单独熔断巩固管线并告警，不把它记成单个 job 的普通瞬时失败反复重试；也不应让一个毒丸 job 阻塞其它正常 job：基线健康后，健康 job 继续，冲突/永久 job 各自隔离（白盒/黑盒按 P0-A3 验收）。
5. **隔离/告警/健康报告（A5）**：健康脚本只读列出 backlog（此副本应为 10 并注记与旧“9”差异）、各状态计数、最老 job 年龄、图 verify/写入尾时间；真实库清点/重放/修复单列授权步骤。重放演练先副本验证全部完成或带码隔离，再真实库。
6. **回归测试（A6）**：永久用例覆盖：坏图基线预检阻断且零图写入；LLM 成功但非确定内容重放不产生半成品/冲突；同 job 重复成功零新增；LLM 失败→有限退避→隔离回执无正文；毒丸不阻塞正常 job；规则降级在健康图可完成且重复不重复建节点；日志/审计含 completed/failed/retried/quarantined/pendingAfter 与 error.code、无正文无密钥。

（报告完；所有结论基于安装版 0.59.1 临时副本证据与上述日志，未在真实库执行任何写操作。）
