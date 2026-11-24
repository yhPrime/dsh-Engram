# dsh-Engram 0.36.0 第 4 轮 · 黑盒复验（基线 HEAD `86c46f0`）

- 仓库：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`（只读）
- HEAD：开始时 `86c46f0`；验证期间并发会话已推进到 `3777e22`（0.37 P6），工作树另有改动。本轮所有目标用例与完整检查在**干净 86c46f0 快照** `_tmp/verify4/head17` 上执行（`git -c core.autocrlf=false archive` 导出，client.js 440783 字节，`build-client --check` 一致）。
- 真实库：`C:\Users\yh\WorkDeepSeek\.exp`（只读，前后递归 sha256 快照）
- 脚本/结果：`_tmp/verify4/{probe-family-fix,graph-ui-family,objects-ui-fix,blackbox4}.mjs`、`v4-*.log`、`*-result.json`
- 结论：**缺陷 A 已修；完整检查除 1 个并发负载下的性能阈值抖动外全绿；零新增缺陷。**

## ① 复验项与关键输出

| # | 复验项 | 关键输出 | 结论 |
|---|---|---|---|
| A1 | 族名含 `:` / `/` / `%` 时 `/graph` 族 id 与客户端同口径 | 临时 store 写入 `改代码:前端`、`a/b`、`覆盖率100%`；`/graph` 族 id 分别为 `family:改代码%3A前端`、`family:a%2Fb`、`family:覆盖率100%25`；从 client.js 原文取出的 `graphFamilyIdOf` 计算值与服务端逐一相等 | 通过 |
| A2 | 客户端「只看此族」过滤不丢经验 | 按 client.js:4370-4371 同口径过滤：三族各应显示 1 条、实显示 1 条，过滤后边 1 条、无悬空；旧口径 `family:${name}` 对三族命中 0（证明测的是修复后代码） | 通过 |
| A3 | 详情卡显示解码后的族名 | 真实 client.js 渲染 Graph：打开设置 → 点族图例「只看此族」→ 可访问节点为 `["改代码:前端（族）","族名 改代码:前端 的经验（经验）"]`；点族节点后详情卡 `id` 行为 `改代码:前端`，无 `family:` 前缀；`graphFamilyNameOf` 对三个转义 id 解码均还原原名 | 通过 |
| A4 | 第 3 轮对象页残留（aborted / 别名 / 时间 / 族名可点） | 真渲染对象页：`放弃收工` 徽标 `data-tone=bad`；别名步骤显示 `由旧族合并而来（已并入「跑 npm 测试」）`；左列时间 `2026-11-19 17:00`；族名 `eng-subnav-item` 按钮 2 处 | 通过 |
| A5 | 第 3 轮重复边断言口径 | `graph-api` 11/11（含新增「顶层独立技能只挂一条根边」用例）；断言改为非 label 边按端点唯一、label 边按含标签唯一（`ui/tests/graph-api.test.mjs:122-134`），能抓住 root/derived 重复 | 通过 |
| B1 | `/graph` 406 节点 / 47 族 / 重复边 0 | nodes=406、families=47、experiences=329、byKind `{root:1,family:47,experience:329,skill:28,suite:1}`、type=0、id 唯一；edges=421，端点重复=0、label 重复=0、含 kind 重复=0；边分布 `{root:51,family:329,label:16,suite:25}`，root 出边 51 | 通过 |
| B2 | degree / 悬空 / family 边一致 | degree 不一致=0、悬空=0、Σdegree=842=2×421；329 条 family 边与经验 `family` 全一致；summary 模式 edges=394，端点对唯一 | 通过 |
| B3 | `/state.storage` 6 个分族字段 | `layout="family-flat"`、`typeDirs=0`、`familyFiles=47`、`familyBytes=281297`、`indexFiles=1`、`indexBytes=11239`；`totalBytes=773252`、`fileCount=50` 与前两轮同口径 | 通过 |
| B4 | `/objects` 空库 | 空白目录：200、`available=true`、`total=0`、`objects=[]`、无 `error`、不创建 `objects.jsonl` | 通过 |
| B5 | `/objects` fixture（2 对象 / 3 链 / 失败步+分支 / 别名族 / 已删族 / hints） | total=2、chains=3；别名 `family="跑 npm 测试"`、`aliasOf="fm_2222cccc"`；已删族 `"(族已删除)"`；分支结果 `["aborted","recovered","recovered"]`；hints `reason=steps,count=3,window=5`；GET 前后 `objects.jsonl` 字节不变，目录仍只有 `families.json,objects.jsonl` | 通过 |
| B6 | 坏对象库 | 第 2 行半截：200、`available=false`、`total=0`、`error="对象库损坏：objects.jsonl 第 2 行不是合法对象"` | 通过 |
| B7 | 真实库只读 | 13232 个文件递归 sha256 前后：0 增 / 0 删 / 0 改 | 通过 |
| C1 | `npm run test:ui` | 24 个文件、**283 项断言 0 失败**（graph-api 11、graph 30、family-api 5、objects-api 5、client-build 7 等） | 通过 |
| C2 | `npm run test:tools` | **48 项 0 失败**（含 refine-families 13 项） | 通过 |
| C3 | `node tools/build-client.mjs --check` | 与 `client/` 源片逐字节相同：440783 字节、17 个源片、sha256 `c7d3f154…099514d` | 通过 |
| C4 | `npm test` 全链路 | 功能类用例全部通过；唯一红项是 `kernel/tests/shard-record.test.mjs:263` 的绝对 150ms 性能兜底：并发 3 份 npm test 时 fast P50=157.8/162.2ms；负载回落后单独复跑 **10/10 通过**（78.6ms，比值 1.38×） | 见补充说明 |

目标用例原始计数：`graph-api` 11/11、`graph` 30/30、`family-api` 5/5、`iter-035-r5-objects-api` 5/5、`client-build` 7/7、`manifest-state` 10/10、`hint-cache` 9/9、`tag-shadow` 10/10。

## ② 新增缺陷

**零新增缺陷。**

补充说明（非新增缺陷，既有测试在并发负载下的抖动）：
- 位置：`kernel/tests/shard-record.test.mjs:263`
- 复现：同时跑多份 `npm test` 时（本次 3 份并行），`fast P50` 157.8–162.2ms，超过 `≤150ms` 绝对兜底；同轮 `writeTypeShards` 基线 99–102ms（第 3 轮为 47.7ms，机器约慢 2×），比值判据 1.59× 远低于 3.5×。
- 反证：并发负载回落后同一文件复跑 `fast P50=78.6ms`、比值 1.38×，10/10 全过。
- 判定：非产品性能退化，属该用例绝对阈值对并发敏感；不计入本轮新增缺陷，建议验收时在空闲机器上跑 `npm test`（或给该用例加串行/重试）。

## ③ 结论

修复有效：带 `:` / `/` / `%` 的族在「只看此族」下经验不再丢失，详情卡显示解码族名；对象页第 3 轮残留、重复边断言口径均已收口。`/graph` 406/47、重复边 0、storage 6 字段、`/objects` 空库与 fixture 全部复跑通过；`test:ui` 283/283、`test:tools` 48/48、构建一致；真实库全程零写入。**零新增缺陷。**
