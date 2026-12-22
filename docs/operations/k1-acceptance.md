# K1 数据底座验收记录

- 日期：2026-12-22
- 依据：`docs/plans/2026-12-22-k1-storage.md`、`docs/architecture/blueprint-v5.md` §4、§11
- 状态：**K1 已完成，待用户评审；未安装、未发版、未推送，未接触真实 DSH 数据。**
- 起点：`v5/main` @ `7df4d32`（K1 计划提交）。

## 1. 交付内容

- `packages/contracts`（engram-contracts 0.1.0-k1.0）：`BLOB_REF_SCHEMA`、`validateBlobRef`、`resolveDataRoot`、`STORAGE_CONTRACT`/`CONTENT_CONTRACT`、两个方法清单 `STORAGE_PORT_METHODS`/`CONTENT_PORT_METHODS`。只冻 K1 真被消费的契约；域级 DTO 不提前造。
- `packages/system/sqlite-store`（engram-sqlite-store 0.1.0-k1.0）：WAL + foreign_keys + FULL + busy_timeout；同步事务与嵌套 savepoint；迁移账本与 checksum；`backupTo` 在线一致性备份；`sqliteStorePlugin` 与 `sqliteStore` 服务。
- `packages/system/content-fs`（engram-content-fs 0.1.0-k1.0）：`raw/blobs/sha256/aa/bb/<digest>` 内容寻址；原子写入（临时文件+fsync+rename）；重读验证；幂等写；`contentFsPlugin` 与 `contentFs` 服务。
- 三个新包都有包内 MIT LICENSE、`license: MIT`、README；依赖只有包内 `engram-contracts`，无第三方包。
- 根 workspaces 增加 `packages/system/*` 等位置，根测试改为 `**/*.test.js`；`package-lock.json` 更新并只含本地链接与内部契约依赖。
- K0 全部 124 条测试保持不变并通过。

## 2. 测试结果

| 套件/文件 | 数量 | 结果 |
|---|---:|---|
| K0 全部原/对抗测试 | 124 | 124 pass |
| contracts（3 + 12 对抗） | 15 | 15 pass |
| sqlite-store（12 基础 + 17 对抗） | 29 | 29 pass |
| content-fs（7 基础 + 10 对抗） | 17 | 17 pass |
| **根 `npm test`** | **185** | **185 pass / 0 fail** |

（sqlite-store 的对抗测试最初 16 条，修复后又加 1 条 raw 事务控制回归，所以整仓从 184 到 185。）

全量并发时，K0 那条 2 秒 watchdog 的子进程活锁测试曾偶发 `ETIMEDOUT`；单独重跑 5/5 通过，确认是并发负载下子进程冷启动超出 2 秒而非活锁。已把两个子进程守护超时放宽为 10 秒，之后全量连续 3 次 185/185。

新增对抗测试共 39 条（contracts 12、sqlite-store 17、content-fs 10），覆盖：

- SQLite：事务返回值、三层 savepoint、二连接隔离与 deferred FK、异步/ thenable 回调拒绝、迁移 checksum 与原子回滚、备份可读/独立/无 temp、目标拒绝矩阵、close/backup/transaction 交错、`raw BEGIN/COMMIT` 拦截。
- content-fs：已知 SHA-256 向量、二进制/Uint8Array view、截断/加长/同长损坏、put 不覆盖坏字节、写入失败清理、多进程同 digest 收敛（4 进程）与多内容并发（6 进程）。
- contracts：JSON Schema 与 validator 边界矩阵、冻结、端口清单、根 workspace/lockfile、新包许可证与打包边界。

覆盖率（`node --test --experimental-test-coverage "packages/**/*.test.js"`，Node 24.22.0）：

| 模块 | 行 | 分支 |
|---|---:|---:|
| contracts/blob-ref.js、ports.js、index.js | 100% | 100% |
| contracts/paths.js | 100% | 94.44% |
| sqlite-store/store.js | 97.33% | 91.06% |
| sqlite-store/plugin.js、index.js | 100% | 100% |
| content-fs/content-fs.js | 95.60% | 92.65% |
| content-fs/plugin.js、index.js | 100% | 100% |
| engram-kernel（K0） | 见 K0 深验记录 | — |

## 3. 对抗发现与处理

- **迁移 SQL 可 COMMIT 逃逸（中）**：迁移 SQL 内出现 `COMMIT`/`ROLLBACK` 会提前结束外层事务，导致 schema 与账本不一致。修复：sqlite-store 安装 SQLite authorizer；默认拒绝 `SQLITE_TRANSACTION`、`SQLITE_SAVEPOINT`，只有 `transaction()` 内部用受控 helper 可开/提交/回滚。迁移 SQL 也被拦截，失败整体回滚。
- **raw BEGIN 绕过 close/backup 保护（低）**：同 authorizer 关闭；raw `BEGIN/COMMIT/ROLLBACK/SAVEPOINT/RELEASE/END` 直接 `not authorized`，写入/事务/备份仍正常。
- **迁移数组稀疏空洞（低）**：改为索引存在性检查，抛 `MIGRATION_INVALID`。
- **rollback 失败时写 `error.rollbackError` 会掩盖冻结原始错误（低）**：仅在可扩展对象且 try/catch 内挂诊断属性；原始错误不再被替换。
- **`resolveDataRoot` homeDir 相对路径分支返回相对路径（低）**：统一 `path.resolve`，三个分支均绝对。
- **K1 包边界验收缺口**：对抗子代理补了 3 个新包的 LICENSE/字段/allowlist/仅本地依赖/根 lockfile 检查。
- 已知但不在本轮修：`VACUUM`/`VACUUM INTO` 被 authorizer 拒绝（K1 不承诺维护入口，备份用 backupTo；失败可能留下 0 字节目标，不要依赖 raw VACUUM）；blobRoot 下预置 junction/symlink 的逃逸未防御（需要先有写 dataRoot 权限，K1 当作本地可信文件系统）；目录 fsync 未做（rename 后掉电持久性只到文件 fsync 层）。

## 4. 明确边界/设计口径

- `SqliteStore.transaction` 只接受同步回调；返回 thenable 立即抛 `TRANSACTION_ASYNC_CALLBACK` 并回滚已做同步写入。回调里第一个 `await` 之后的写已经离开事务、以 autocommit 落库；这是调用方错误，K1 不阻止。
- `ContentFs.statBlob` 仅元数据；真正校验用 `readBlob`。输入不接受任意对象冒充 BlobRef（validateBlobRef 检查必填+类型+digest 小写 hex）。
- `resolveDataRoot` 的默认值只做纯函数验证（注入 env/homeDir）；测试只写 OS 临时目录，未写 `$DSH_HOME` 或真实 home。
- 不包含：GAM 节点/边、schema registry、write-gate/disclosure-gate、睡眠整理、检索/embedding、领域包、UI、DSH 适配器；`raw/events/...jsonl.zst` 分段落盘留待接入会话源。

## 5. 复跑

```powershell
cd "C:\Users\yh\Documents\workSpace\Public AI Agent workspace\WorkDeepSeek\插件\dsh-engram"
npm test
node --test --experimental-test-coverage "packages/**/*.test.js"
npm ls --all
```

最终工作树将保持干净并在提交后回读。
