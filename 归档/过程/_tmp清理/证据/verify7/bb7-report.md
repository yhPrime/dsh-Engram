# 0.36.2 四轮测试第 7 轮 · 黑盒复验报告

- 被测树：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（worktree，分支 `release/0.36.1`，HEAD `bb24e74`，版本 0.36.2）。全程只读，未 commit/push。
- 真实库：`C:\Users\yh\WorkDeepSeek\.exp`，只读；前后 14691 个文件 sha256 全等，worktree `git status` 前后一致。
- 行尾差异：worktree 里 487 个文件 `git status` 显示 M，但 `git diff --numstat` 为 0 行、`--ignore-all-space` 无差异 → 仅 CRLF/LF，按口径不算缺陷。
- 方法：直接从 worktree import `ui/shell.js` + `ui/live.js`，`DSH_HOME` 隔离临时目录，夹具全落系统临时目录。
- 脚本：`bb7.mjs`（30 项断言，26 通过 / 4 失败同一根因）、`probe7*.mjs`（补充探针）、`bb7.log`、`bb7-result.json`。

## 通过项（关键读数）

| 项 | 结果 |
| --- | --- |
| 身份 | HEAD `bb24e74` / `release/0.36.1` / package 0.36.2 / `/health` version 0.36.2、source=live |
| 真实库 /graph | 408 节点 / 423 边 / 48 族 / 330 经验 / 28 技能 / 1 suite；无 type 节点；id 唯一、无悬空边、degree/byKind 自洽 |
| 真实库 /state | totals 330/330，storage.layout=family-flat，familyFiles=48，notice='' |
| 真实库 /experiences | total=330，默认 rows=100，storeError=null |
| 真实库 /objects | available=true，total=0，无 error |
| 口径对齐 | graph 经验 330 = /experiences.total = /state.totals.visible；/families 48 = graph 族节点 48；族 count 合计 330 |
| /graph?scope=summary&limit=50 | 经验 50/330、族节点全留、truncated=true、无残边 |
| 真实库只读 | 14691 文件 sha256 前后全等；worktree status 不变 |
| 夹具 | 分片库 2 条 / 旧单文件库 1 条：state=exp=graph 一致；/objects 读出链与步且 GET 不改文件；无 objects.jsonl 不建文件 |
| 坏 exp-lib 的 /experiences | null / [] / experiences 非数组 / 数字：200，storeError.code=store-unreadable，file=exp-lib.json 全路径，rows=0，notice 带全路径 |
| 坏 exp-lib 的 /graph、/experience | /graph 同步 storeError + 文件路径；/experience 503 store-unreadable |
| 坏库 notice 路径 | 坏 exp-lib（非法 JSON）、坏 manifest.json：notice 与 storeError.file 均含完整路径 |
| 混合布局 | 坏 manifest + 可读 exp-lib：降级读老库 1 条，不静默当空库 |
| 反例 | `{"version":1}`、`{"experiences":null}`：不误判损坏（notice=''、storeError=null） |
| 既有 UI 测试 | `ui/tests/live.test.mjs` 10/10、`ui/tests/shell.test.mjs` 56/56 通过 |

## 失败项（4 条，同一根因）

四类指定坏形状（null / [] / experiences 非数组 / 数字）下：
`/state` 有 notice（含完整路径，用户可见不再静默），但**没有 `storeError` 字段**。
本轮复验口径要求 `/state` 与 `/experiences` 都报 `storeError` 并指向 `exp-lib.json`；`/experiences` 满足，`/state` 不满足。

## 新增缺陷（本轮发现）

### D1（中）坏库时 /state 的错误信号不全：指定形状缺 storeError；相邻结构损坏彻底静默

- 指定形状（null / [] / experiences 非数组 / 数字）：`/state` 无 `storeError`，只有 `notice`。
- 更进一步：`{"version":1,"types":"x","experiences":[]}` 或类型 id 重复时，`/state` **连 notice 都为空**、totals 全 0；而 `/experiences`、`/graph` 都报 `store-unreadable`。同一份坏库两个页面口径相反。
- 根因：
  - `kernel/engine.js:289-301`：snapshot 的结构损坏检测只覆盖「顶层不是对象 / experiences 不是数组」，不覆盖 `types` 非数组、类型 id 重复等 store 层会抛的损坏。
  - `ui/shell.js:329-388`：`buildState` 走 `storeOf(source)` 时丢弃了 `storeRead.error`，也不回填 `storeError`。
- 复现：
  ```
  mkdir <tmp>; echo '{"version":1,"types":"x","experiences":[]}' > <tmp>/exp-lib.json
  GET /state         → 200 notice='' totals.all=0（无任何错误信号）
  GET /experiences   → 200 storeError={code:store-unreadable, message:结构损坏：types 应为数组}
  GET /graph         → 200 storeError=同上
  ```
- 影响：坏库时概览页静默显示 0 条，用户可能误以为库空了；与列表/关系图的错误横幅不一致。

### D2（低）坏库时 /experiences 检索态直接 500 internal，未按列表态给 storeError

- `GET /experiences?query=课件` 在 null / [] / experiences 非数组 / types 非数组上均返回 500 `{code:"internal"}`；列表态同库是 200 + storeError + 文件路径。
- 且数组/experiences 非数组两种形状的 500 message 不含文件路径。
- 根因：`ui/shell.js:409-415` 检索态直接 `source.recall()`（`ui/live.js:373-380` → `engine.recall`），未捕获 store-unreadable 转成 200 + storeError。
- 影响：检索页拿到的是一般性 500，而不是坏库横幅；数据仍未伪装成空，属于契约不一致。
