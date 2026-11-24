# dsh-Engram 0.36.0 第 3 轮 · 黑盒复验（HEAD `abedff8`）

- 仓库：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`（只读，HEAD `abedff8`）
- 真实库：`C:\Users\yh\WorkDeepSeek\.exp`（只读，前后快照）
- 脚本/结果：`_tmp/verify3/bb3-blackbox.mjs` / `bb3-blackbox.log` / `bb3-blackbox-result.json`
- 结论：**54/54 通过，0 失败；四项复验全部通过；零新增缺陷。**

## ① 复验项与关键输出

| # | 复验项 | 关键输出 | 结论 |
|---|---|---|---|
| 1 | `/graph` 无同向重复边；edges=421、root 出边=51 | edges=421；`(source,target)` 唯一对=421，重复对=0；root 出边=51、唯一目标=51（47 族 + 4 技能树根：`skill:插件市场收录申请`、`suite:动画`、`skill:ai-base-tools`、`skill:ppt-master`，kind 均 root）；边分布 `{root:51, family:329, label:16, suite:25}`；summary 模式 83 边 / 83 唯一对 | 通过 |
| 2 | `/state.storage` 6 个分族字段 + `layout=family-flat` | 16 键齐全；`layout="family-flat"`、`typeDirs=0`、`familyFiles=47`、`familyBytes=281297`、`indexFiles=1`、`indexBytes=11239`；`bucketFiles=47`、`fileCount=50`、`totalBytes=773252` | 通过 |
| 3 | `/graph` 406 节点 / 47 族 / 无 type / degree 一致 | nodes=406，byKind `{root:1, family:47, experience:329, skill:28, suite:1}`；kind=type 节点 0；节点 id 唯一 406；329 条 family 边且族名与经验节点 `family` 全一致；degree 与边表 0 不一致，Σdegree=842=2×421；无悬空边 | 通过 |
| 4 | `/objects` 空库与 fixture | 真实库：`available=true, total=0, objects=[], 无 error`，不创建 `objects.jsonl`；真空白目录：同形态且 0 文件写入；fixture（2 对象/3 链/失败步+分支/别名族）：族名解析、`aliasOf`、`hints(count=3, window=5)`、坏行第 2 行报错全对，GET 0 写入 | 通过 |

补充证据：

- 目标测试 5 个文件全绿（`graph-api` 10、`graph` 30、`iter-035-r5-objects-api` 5、`live` 10、`manifest-state` 10，共 65 项 0 失败）。
- 全部 9 次 GET 均 200 + `ok:true` + `data`，无 5xx。
- 真实库快照：静置 400ms 基线 0 增/0 删/0 改；全部 GET 前后 0 增/0 删/0 改。
- 仓库未被我改动；HEAD 不变。工作树开始前已有 1 个并发会话的文档改动（`docs/计划书/计划书-0.36-UI外壳与关系图连线-2026-11-19.md`，mtime 23:31:38，早于本脚本），本脚本未触碰。
- 口径备注（非缺陷）：`totalBytes=773252` 按 `kernel/shard-store.js:2568` 注释口径 = manifest+bucket+cold+legacy，不含 `indexBytes`；`fileCount=50` 含索引文件。前两轮记录同为 773252，本轮不记为缺陷。

## ② 新增缺陷

**零新增缺陷。**

## ③ 结论

四项黑盒复验全部通过；本轮未发现新增缺陷。真实库全程只读（前后快照 0 变化）。
