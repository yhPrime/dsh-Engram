# M0 SQLite 可行性探针（storage）

这是 **M0 的隔离探针与基准草案**，不是生产存储模块，不接现有 `.exp`，不改变任何插件行为。对应结论文档：[docs/过程/M0-SQLite可行性-2026-12-18.md](../../../docs/过程/M0-SQLite可行性-2026-12-18.md)。

## 约定

- 探针只使用 `node:sqlite` 内置模块；无第三方依赖，无安装步骤。
- 每次运行用 `fs.mkdtemp(path.join(os.tmpdir(), "dsh-engram-m0-storage-"))` 建隔离目录，结束（包括失败）在 `finally` 删除；`--keep-temp` 仅用于排障，会保留目录并打印路径。
- 探针不读取、不写入真实 `C:\Users\yh\WorkDeepSeek\.exp`；真实数据只由另外的只读盘点读取，并只把汇总数字写进报告。
- Windows 平台：`crash-worker.mjs` 用 `process.kill(pid, "SIGKILL")` 强制终止自己；不是断电/fsync 故障注入。
- `WriteQueue` 是**单进程内**的异步串行队列原型，不是跨进程锁。

## 运行

系统 Node：

```powershell
node tools/continuity/storage/probe.mjs --skip-benchmark --tag system-quick
node tools/continuity/storage/probe.mjs --tag system-node-v24.22.0 --out tools/continuity/storage/evidence/system-node-v24.22.0.json | Out-Null
```

本机 DSH 捆绑的 Node（PowerShell）：

```powershell
& 'C:\Users\yh\AppData\Local\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe' `
  tools/continuity/storage/probe.mjs --tag dsh-bundled-node-v24.22.3 `
  --out tools/continuity/storage/evidence/dsh-node-v24.22.3.json | Out-Null
```

完整探针（核心功能 + 崩溃/备份 + 并发 + 1x/10x/100x 基准）在本机约 1 分钟/运行时。`--skip-benchmark` 走快速核心路径。完整结果 JSON 写到 stdout；`--out` 同时落盘。退出码非 0 表示至少一个检查失败，报告仍会尽量写出。

## 文件

| 文件 | 用途 |
| --- | --- |
| `probe.mjs` | 主入口；核心/备份/崩溃/锁/队列/并发读/基准；构造报告并断言 |
| `write-queue.mjs` | 进程内 FIFO 写队列原型；失败任务不阻断后续；`close()` 拒绝新任务 |
| `read-worker.mjs` | `worker_threads` 只读连接并发读者（共享内存 gate 同步起跑） |
| `crash-worker.mjs` | 子进程提交 40 行→写 25 行未提交→自我强杀 |
| `benchmark.mjs` | 纯合成 1x/10x/100x 图基准草案（固定种子；数据不是真实快照） |
| `evidence/system-node-v24.22.0.json` | 系统 Node v24.22.0 / SQLite 3.53.4 原始结果 |
| `evidence/dsh-node-v24.22.3.json` | DSH 捆绑 Node v24.22.3 / SQLite 3.54.1 原始结果 |

## 检查项

- `core`：无 flag 导入、`DatabaseSync`、PRAGMA（WAL/busy_timeout/synchronous/foreign_keys/page_size/auto-checkpoint）、`compile_options`、事务回滚/错误后回滚/提交重开、真实 FTS5 建表/查询/触发器分词探针。
- `backupRestore`：`VACUUM INTO` 与 `node:sqlite` 的 `backup()`；关闭删除原库后从 `VACUUM INTO` 快照恢复并校验。
- `crash`：子进程 `SIGKILL` 后新连接 `integrity_check`/`quick_check`/`foreign_key_check` 与只见到已提交行。
- `busyTimeout`：另一连接 `BEGIN IMMEDIATE` 持锁时，`busy_timeout=250` 的写者实测等到 `database is locked`；释放后重试成功。
- `writeQueue`：乱序延迟任务仍 FIFO；第 4 个任务失败并回滚，不阻塞后续 5–8；关闭后拒绝入队。
- `concurrentReaders`：4 个 worker 只读连接 + 1 个写队列（120 个短事务 × 8 行），统计读取量/错误/不一致/观察到的提交序列。
- `benchmark`：固定种子合成图；每规模测批量装载、点查、出边、pinned 最近、FTS top10、单行增改（含 FTS 触发器）、ANALYZE/checkpoint、体积与最终计数。**仅草案，不是 M1 门槛，不是生产 SLO。**

## 解读限制

- 本机只验证 Windows x64；没有验证其他 OS、Node 22.x、其他 Electron/DSH 版本、断电或磁盘满。
- 基准是合成数据，1x=1000 节点/3000 边，不是真实 GAM 快照（3176 节点行/9578 边行）；不能把本报告数字当真实负载承诺。
- `100x` 基准跳过 `PRAGMA integrity_check`（1x/10x 与独立核心/备份/崩溃探针已验证）；最终计数/FTS 同步仍检查。
- 写放大在本草案只记录单行事务的 WAL 文件字节增量，不是页级写放大；无后台索引积压测量。
- 中文分词是 M1 风险：unicode61 对连续无空格中文子串 `自主迁移` 返回 0，trigram 返回 1；详见报告。
- 未新增 `kernel/tests/continuity-sqlite-probe.test.mjs`：仓库规则要求新增 `*.test.mjs` 先登记 `tools/test-suites.json`，超出本任务写域；主探针本身可作为自包含可执行检查，由 lead 决定后续如何接入测试清单。
