# K6 验收记录：sleep-runtime 核心（K6 完成）

- 日期：2026-12-23。
- 起点：`c753327`（K5 完成，574/574）；计划 `1d0c42e`；基线 `d3801c0`；修复/加固 `c571742`；对抗/包边界 `839349e`。
- 状态：**K6 sleep-runtime 核心完成；整个 v5 仍 active。** 下一步 K7 View API 与 UI。未安装、未推送、未发版。

## 1. 交付

- 新包 `packages/system/sleep-runtime`（engram-sleep-runtime 0.1.0-k6.0）：服务 `sleepRuntime`，契约 `engram.sleep.runtime`（3 方法 `status,getCursor,run`），开关 `sleep.runtime`，`K6_CONTRACTS` 已导出。
- 触发器：manual / silence / session-end / scheduled / timer(alias)；caller 决定触发，本包不启动定时器。先传入可注入会话源/extractor，真实 DSH 完成后事件接线留给 K8。
- 源端口 `listCompleted({after,limit})` 只取游标后已完成批次；运行时再次要求 completed===true（incomplete 在 id/cursor 校验前跳过），已完成批必须有 id/cursor 字符串。extractor 可 async，返回 items/model/usage。
- 写入只调用 memoryPack.capture / experiencePack.capture / skillPack.draft；不自动 promote/approve/verify/activate。candidate/self-managed skill draft 只能由领域包后续审核转正。
- 幂等与去重：游标 + sleep_batches ledger 防重复批；item.dedupeKey 或缺省 stable sha256(kind+canonical data) 的全局 dedupe ledger 防重复节点（duplicate.node_id 指向原节点）；失败不占用 dedupe key。
- 游标/隔离：每批 items 逐条使用内部 savepoint；单条失败写入 engram_sleep_items failed 并继续兄弟项，批次和游标仍提交；extractor/source 级失败则游标停在上个已提交批、governance run failed，错误可重试。
- 单飞锁：SQLite 行锁（owner=runId；默认租期 30min）；未过期锁→SLEEP_BUSY，过期锁可接管，await 后 renew/owner check → SLEEP_LOCK_LOST 不写；finally 释放自己的锁；startRun/finishRun 等异常也保证释放。
- 审计：governance.startRun(kind dry sleep) / finishRun；stats 含 trigger、sourceId、per-batch item 计数、总计、models 数组、累计 inputTokens/outputTokens/totalTokens/cost、index 结果或错误。成功 run 末尾 indexEngine.rebuild（0 批也 rebuild）；index失败只记 stats.index.error，不回滚已提交数据。
- 自有运行表：engram_sleep_cursors、engram_sleep_batches、engram_sleep_items、engram_sleep_dedupe、engram_sleep_locks；CREATE IF NOT EXISTS，非迁移、非 GAM 知识；无新迁移。

## 2. 测试与覆盖率

- 起始 574；最终 **622/622 pass**；新增 48：contracts 1、sleep 基础 12、对抗 29、K6 包边界 6。
- 覆盖率：`sleep-runtime.js` 100% 行 / 96.61% 分支 / 100% 函数；全仓 94.39% 行 / 92.47% 分支。
- 对抗覆盖：after/limit、completed 过滤、游标持久/重开、批 ledger/去重、逐条 savepoint 与外部写入回滚、单飞并发/过期/锁丢失、extractor/source失败保游标、审计 stats/usage、getter首读、三领域候选/草案、index、重挂、真实 npm pack 解包。
- 三轮：sleep 包 47/47 三轮一致；全仓 622/622。

## 3. 确认缺陷与修复/加固

- **审计 stats 缺 trigger/sourceId**（红队确认）：成功与失败 governance stats 现在都有这两个字段；补回归。
- **锁泄漏**（红队确认）：`#cursorOf` 在 try/finally 之前抛错会让锁永久持有；移入受保护区，游标读失败 → SLEEP_RUN_FAILED 且 finally 释放锁。
- **per-item getter 快照移出 try 导致批量回滚**：把 item spread 放回内层 try；item getter 抛错只记该条 failed、兄弟继续；source batch getter 抛错归 SLEEP_SOURCE_FAILED；cursor 读取失败归 SLEEP_RUN_FAILED。
- **limit 在过滤前截断**：先跳过 incomplete/already processed，limit 只计真正处理的 completed 新批；source 忽略 after 重放头也不会饿死后续批。
- **model 校验/usage getter**：extractor.model 提供时必须非空字符串；usage 字段 getter 只读一次（未知字段按 README 忽略）；不完整批在 id/cursor 前跳过。
- 另有 getter 快照加固（run 输入/批次/extraction/items/item）与逐批 renew。红队复验 A1/A2/A3/B1 关闭、无误伤。

## 4. 边界与未做

- 本包不启动定时器、不读真实会话、不调用模型网络；source/extractor 是受信注入 provider，真正的静默/完成事件与模型接线留 K8。无 UI。
- 失败 item 推进游标且记 failed ledger（单条隔离）；一次 run 的 source/extractor 级失败停在该批之前。source 必须按游标升序返回（trusted）；乱序会导致游标回退。
- 观察：失败 item 记 failure 时可能再读 raw 的 kind/dedupeKey getter（状态 getter 下失败行标签可能漂移，写入仍用快照）；content-fs 写入不在 SQLite 事务内，事务回滚时 skill 内容文件可能成为无节点孤件；index 只在成功 run rebuilding，失败 run 不重建、下次成功会补；dedupe key 全局（跨 source）；indexEngine 插件注入为硬依赖而 constructor 视其可选；SLEEP_DEFAULTS.maxLimit=100 已写明。
- K7 起：view-api、ui-shell、星图/知识树/沉淀台/技能管理/运行轨迹/控制台与前端开关。
