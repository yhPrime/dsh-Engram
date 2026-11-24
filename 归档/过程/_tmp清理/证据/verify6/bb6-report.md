# 0.36.1 四轮测试第 6 轮 · 黑盒复验报告

- 被测树：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（git worktree，分支 release/0.36.1，HEAD `9a858b4`，版本 0.36.1），全程只读，前后 `git status` 均干净。
- 真实库：`C:\Users\yh\WorkDeepSeek\.exp`，只读；前/后快照（sha256）13235 个文件完全一致。
- 方法：直接从 worktree import `ui/shell.js` + `ui/live.js`（未经 git archive，autocrlf 不参与）；`DSH_HOME` 隔离到临时目录；fixture 全落系统临时目录。
- 脚本：`bb6.mjs`（21 项）、`snap6.mjs` / `cmp6.mjs`（真实库前后快照）、`probe6*.mjs`（计数与附加不变量）、`freeze6.mjs`（构造第 5 轮等价冻结副本）。

## 结论速览

| 项 | 结果 |
| --- | --- |
| 真实库 /graph | 408 节点 / 48 族 / 423 边 / 330 经验，无 type、重复边 0、悬空边 0 |
| 第 5 轮口径（406/47/421/329） | 在冻结副本上精确命中：406 / 47 / 421 / 329，root 出边 51 |
| 真实库 vs 第 5 轮差 | 恰好 1 族 1 条经验（+2 节点 +2 边），新增族 `导出提交副本` |
| /state storage 6 分族字段 | layout/typeDirs/familyFiles/familyBytes/indexFiles/indexBytes 全在，值自洽 |
| /families | 48 族 = 图族节点，count 合计 330，未分族口径与图一致；冻结副本 47 族 |
| /objects | 真实库 available=true total=0；空库不建文件；fixture 链/分支可读且 GET 不改文件；坏文件 200+available=false+error |
| 族名含 `:` / `%` / `/` | id 转义互不撞车，只看此族过滤后经验数 = 族 count；/families 原样返回 |
| 真实库读写 | 13235 文件前后 sha256 全等；worktree 无改动 |

## 口径漂移（非缺陷）

第 5 轮快照（`verify5/snap-final.json`，2026-11-19T16:49:16Z，13234 文件）没有
`library/导出提交副本~e06db02d.jsonl`；该文件于 2026-11-19T17:19:35Z（本机 01:19:35 +08）
由活宿主会话 `1b59750f-…` 写入，同时新建类型 `ty_b75e7b97`「验证环境」。
因此今天真实库的图是 406+2 / 47+1 / 421+2 / 329+1；冻结副本摘掉这一条后
（manifest.buckets/types/clusters/taskIndex/recent/stats 与 library/_index.json 同步减一），
`/graph` 精确回到 406 / 47 / 421 / 329、root 出边 51，`/state` 回到 47 族文件 / visible 329。
