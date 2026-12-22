# K6a 实施计划：sleep-runtime 核心（K6）

- 日期：2026-12-23；状态：已执行（K6 sleep-runtime 核心完成；验收见 `docs/operations/k6-sleep-acceptance.md`）。起点 v5/main `c753327`，574/574；K5 已完成。
- 范围：可注入会话源 + 提取器的 sleep-runtime 核心；接真实 DSH 完成事件/定时器的接线留给 K8 适配器。

## 1. 包与契约

- 新包 `packages/system/sleep-runtime`（engram-sleep-runtime 0.1.0-k6.0），服务 `sleepRuntime`，契约 `engram.sleep.runtime`；方法 `status,getCursor,run`（3）。开关 `sleep.runtime`（master, default true）；新增 `K6_CONTRACTS=[SLEEP_RUNTIME_CONTRACT]`。
- 注入 `sqliteStore, governance, featureSwitches, memoryPack, experiencePack, skillPack` 及可选 `indexEngine`；source/extractor 由配置或构造传入（缺则 run 显式失败，不猜）。
- 触发器：manual / silence / session-end / scheduled（也接受 timer 别名）；run 输入 `{trigger, sourceId?='session', limit?=20}`。caller 决定何时触发，K6 不启动定时器。

## 2. 源与提取器端口

- source：`listCompleted({after,limit}) -> Promise|Array`；batch `{id, cursor(非空字符串), completed:true, ...}` 升序、after 排他；运行时再次检查 completed===true，非 completed 不送 extractor。source/完成事件由 K8 适配器接线。
- extractor：`extract({batch,cursor,sourceId}) -> {items:[{kind:'memory'|'experience'|'skill', data:object, dedupeKey?}], model?, usage?}`；可 async；usage 累计 inputTokens/outputTokens/totalTokens/cost（数值校验）。
- 写入只调 `memoryPack.capture` / `experiencePack.capture` / `skillPack.draft`：只产生 candidate 或 skill draft，绝不自动 promote/activate/verify。item 可在 data 内携带提取必要的字段。
- 去重：item.dedupeKey（否则稳定 hash(kind+canonical data)）；同 key 已成功写入则本次标 duplicate，不再创建节点；pack 冲突规则仍由各包负责（sleep 不覆盖旧条）。

## 3. 持久化与运行语义

- 自有派生运行表（CREATE IF NOT EXISTS，无迁移）：`engram_sleep_cursors(source_id PK,cursor,updated_at)`；`engram_sleep_batches(source_id,batch_idPK,cursor,items_total,items_created,items_duplicate,items_failed,processed_at)`；`engram_sleep_items(...item_indexPK,status,node_id,error_code,error_message,dedupe_key,created_at)`；`engram_sleep_dedupe(dedupe_key PK,kind,node_id,...)`；`engram_sleep_locks(lock_name PK,owner,acquired_at,expires_at)`。
- 单飞：run 先获取全局 sleep 锁（owner=runId）；未过期锁存在 -> `SLEEP_BUSY`；过期锁可接管；finally 只释放自己的锁。run 为 async（extractor 可 await）。
- 游标：每处理完一个 batch 才更新到 batch.cursor，和该 batch 的 items/计数同一事务；batch 内每条 write 用嵌套 savepoint 隔离失败并记录 sleep_items failed，不中断其它 item。extractor 抛错/不可用 -> 停止，保持此前已提交游标，run 记 failed 并返回/抛出规定形状。
- 幂等：游标 + sleep_batches ledger（同 source+batch 已处理则跳过）+ dedupe key；重复触发不应重复写。
- 审计：governance.startRun(kind 'sleep', cursorBefore) / finishRun(status,cursorAfter,stats)。stats 含 trigger/sourceId/batchesCounts/itemsCounts/models/usage；失败也尽力 finishRun failed。
- 成功批次后如 indexEngine 可用则 rebuild 派生索引（K6 尚无 outbox 增量消费者，使用重建；不写 GAM 以外新 schema? index rebuild derives from GAM）。

## 4. 结果/错误/边界

- run 成功返回 `{runId,status:'succeeded',trigger,sourceId,cursorBefore,cursorAfter,batches,items,usage,models}`；source/extractor 失败可抛 `SLEEP_SOURCE_FAILED`/`SLEEP_EXTRACTOR_FAILED`（并 finishRun failed），持锁 finally 释放。其余错误码：`SLEEP_FEATURE_DISABLED`, `SLEEP_INVALID`, `SLEEP_BUSY`, `SLEEP_SOURCE_UNAVAILABLE`, `SLEEP_EXTRACTOR_UNAVAILABLE`, `SLEEP_ITEM_FAILED`（仅记录在 item row，不抛）。
- status: enabled, sourceConfigured, extractorConfigured, leaseMs, triggers；getCursor(sourceId) 持久值或 null。
- 无真实定时器、真实会话源/模型客户端、无 UI；source/extractor 是受信注入 provider；不安装、不发版。

## 5. 验收

- 测试：新包基础（游标后已完成批次、非 completed 跳过、游标持久、重跑幂等、dedupe、逐条隔离失败、batch事务回滚/游标不丢、extractor失败保游标、单飞busy与finally释放、过期锁接管、usage/model统计进governance、skills只draft、三domain候选、index rebuild、开关/缺源、getter/参数校验）。
- contracts/workspace/lock 快照、包边界真实 npm pack、独立对抗 + 只读红队 + 三轮全仓；文档/项目信息/提交/清理。
