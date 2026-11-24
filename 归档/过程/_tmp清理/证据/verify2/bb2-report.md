# 0.36.0 四轮第 2 轮 · 黑盒复验报告（agent-9，2026-11-19）

- 验证目标：仓库 `b7ff6b5`（0.36.0 + 第 1 轮修复）；只读仓库与真实库 `C:\Users\yh\WorkDeepSeek\.exp`。
- 脚本/日志：`_tmp/verify2/bb2-*`（`bb2-blackbox.mjs`、`bb2-render-fixes.mjs`、各 suite 日志）。
- 期间 HEAD 前进到 `d2387be`（仅 0.37 计划书 + 项目信息.md，`git diff --stat b7ff6b5..HEAD` 无源码差异）；repo 工作树前后均干净。

## ① 已确认修复项（第 1 轮缺陷逐条复验）

| # | 第 1 轮缺陷 | 验证方式 | 关键输出 | 结论 |
|---|---|---|---|---|
| 1 | `/state.storage` 缺 `layout/typeDirs/familyFiles/familyBytes/indexFiles/indexBytes` | `node _tmp\verify2\bb2-blackbox.mjs`（S7/S7b/S7c/S7d/S8） | 16 个键齐全；`layout="family-flat"`，`typeDirs=0`，`familyFiles=47`，`familyBytes=281297`，`indexFiles=1`，`indexBytes=11239`，`bucketFiles=47`，`fileCount=50`（第 1 轮为 10 键、layout=undefined） | 已修 |
| 2 | `/graph` root→skill 同向重复边 3 条（root 出边 54） | 同上（G4c/G4d/G18/G18b/G6b/G10） | `edges=421`，`(source,target)` 去重后 `421`（重复对 0）；root 出边 `51` = 47 族 + 4 技能树根（`skill:插件市场收录申请`、`suite:动画`、`skill:ai-base-tools`、`skill:ppt-master`，全为 kind=root）；degree 与边表完全一致（第 1 轮 424 边/54 出边） | 已修 |
| 3 | 族页对象链引用：分支步骤路径丢分支号 | `node _tmp\verify2\bb2-render-fixes.mjs`（点开「安装依赖」引用面板） | 面板输出「步骤 2.1.1」，未出现旧的「2.0.1」 | 已修 |
| 4 | 对象页空态/数据态缺 `eng-fill`，内层 `eng-scroll` 不生效 | 同上（空态 + 有数据两态） | 两态 class 均含 `eng-fill` + `eng-scroll` | 已修 |
| 5 | 纯对象意图产出全 0 分假排序 | `npm run test:kernel`（tag-shadow） | `ok rankByTags：纯对象意图不产出「全 0 分」的假排序`；`ok rankByTags：对象面权重为 0（0.32 口径）` | 已修 |
| 6 | 坏库横幅 `error.file` 指向真正出问题的文件 | 同上 blackbox（B1/B2 老库；B5 manifest 坏库） | 老库坏 `exp-lib.json`：`/state.file`、`/graph.storeError.file` 均指向 `exp-lib.json`（B1/B2 通过）；**只有坏 `manifest.json` 时仍指向不存在的 `exp-lib.json`（B5 失败，见 ②）** | 部分修复（残留 1 条） |
| 7 | `build-client.mjs` 可预期错误甩栈 | 复制 `client/`+`tools/` 到 `_tmp/verify2/bb2-buildfake` 后制造「源片缺失 / manifest 坏」 | `构建失败：源片缺失：client/40-recall-record.js`（exit 1，栈行 0）；`构建失败：Unexpected end of JSON input`（exit 1，栈行 0） | 已修 |
| 8 | 新测试未挂进 suite | 读 `package.json` + 全量跑 | `test:kernel` 含 `tag-shadow`/`iter-035-r5-concurrent`/`object-chain`；`test:ui` 含 `graph-api`/`iter-035-r5-objects-api`/`client-build`；两套全绿 | 已修 |
| 9 | `ui/API.md` 缺 0.36.0 增量 | 读 `ui/API.md:911-917` | 含 `/graph` 新 kind、`/families.unfiled` 口径、`/objects` 两种 `available=false`、`/state.storage` 新字段、`/graph` 边去重 | 已修 |

### 复跑关键断言（真实库，实际值）

`node _tmp\verify2\bb2-blackbox.mjs` → **78 通过 / 1 失败**（唯一失败 = ② 的 B5）。

- `/graph`：`nodes=406`（root=1 / family=47 / experience=329 / skill=28 / suite=1），`edges=421`，`total=329`，`byKind` 恰好 5 键，无 `type` 节点；边 kind 计数 `{root:51, family:329, label:16, suite:25}`（label 16 ≤ 120）；无悬空边、degree 全一致；`summary={families:47, experiences:329, skills:28, suites:2}`（与第 1 轮一致）。冷/热两次调用节点边数一致。
- `/graph?scope=summary&limit=5`：`total=329`、`truncated=true`、只裁 experience=5，骨架与全量一致、无残边。
- `/state`：`totals={all:329, visible:329, deleted:0, superseded:0, retired:0, types:3, skills:28}`，`notice=""`，`updatedAt=""`，`source.id=live`。
- `/families`：47 族、count 求和 329、「未分族」166、`unfiled=0`。
- `/objects` 空库形态：`available=true, total=0, objects=[], 无 error`，调用前后不建 `objects.jsonl`；fixture 形态（2 对象/3 链/失败步/分支/别名族）：X0–X13 全过（族名解析、`aliasOf`、hints 形状、坏行带行号、GET 不改文件）。
- 真实库快照（size+mtime，顶层 4 文件加 sha1）：本轮全部 GET 前后 **0 增 / 0 删 / 0 改**。

### 全量检查（本轮）

| 检查 | 命令 | 结果 |
|---|---|---|
| UI 测试 | `npm run test:ui` | **281/281 通过，0 失败**（24 个测试文件，exit 0） |
| 内核测试 | `npm run test:kernel` | **728/728 通过，0 失败**（77 个测试文件，exit 0） |
| 工具测试 | `npm run test:tools` | **48/48 通过，0 失败**（7 个文件，exit 0） |
| 客户端构建一致性 | `node tools/build-client.mjs --check` | 一致：17 源片 → 439738 B，sha256 `bbf66b24…d57a9fc`；重 build 内容未变 |
| 渲染层全页 | `node _tmp\verify2\bb2-render-fixes.mjs` | **42/42 通过**（12 tab 收敛、38 个 API 探针全 ok、含本轮 4 条修复断言） |

## ② 新增/残留缺陷

### D2-1（建议/低，残留）坏 `manifest.json` 时 `error.file` 仍指向 `exp-lib.json`

- 现象：库目录里只有一份坏 `manifest.json`（无 `buckets/`、无 `exp-lib.json`）时，`GET /state` 的 `data.file` 与 `GET /graph` 的 `data.storeError.file` 都是 `<dir>\exp-lib.json`（不存在的文件），不是真正解析失败的 `manifest.json`。`notice`/`message` 文案里带的是正确路径，只有结构化 `file` 字段错。
- 复现：
  ```powershell
  node _tmp\verify2\bb2-probe.mjs   # cwd 无关；看「只有坏 manifest.json」段
  # 实际：state.data.file=...\exp-lib.json
  #       graph.storeError.file=...\exp-lib.json
  #       notice=经验库 manifest.json 解析失败：…（…\manifest.json）…
  ```
  （等价的自动化断言是 `bb2-blackbox.mjs` 的 B5。）
- 文件:行：根因 `kernel/engine.js:298`（`file: manifest !== null ? manifestPath(dataDir) : singleFile`：manifest 解析失败时 `manifest` 仍为 null，于是退回老库单文件路径）；消费点 `ui/live.js:289`（`hot()` 用 `snapshot().file` 组 `error.file`）；透出 `/state.file` 在 `ui/shell.js:349`；UI 显示在 `client/35-experiences.js:128`、`client/70-graph.js:1204`、`client/75-settings.js:449,584`。
- 影响/触发面：有分片的正常库 manifest 坏会走 `rebuildManifest` 自愈，只有「manifest 坏且无分片可重建」或「自愈因锁被跳过」时才命中；老库坏 `exp-lib.json` 方向已正确（B1/B2 通过），说明第 1 轮只修了老库方向。
- 建议改法：`snapshot()` 里额外记录「本次实际读失败的文件」（manifest 读坏时 `manifestPath`，老库坏时 `singleFile`），`file` 用它。

### 已排除（非缺陷）

- 首轮跑全页渲染时 `settings` tab 报「80 轮未收敛」且 `GET /sync` 状态 0：当时 `npm run test:kernel` 正在并发跑（/sync 要多次 spawn git，超过夹具 80×6ms 窗口，`net.pending` 一直非 0，属夹具时间窗而非产品问题）。等内核测试结束后静置复跑：`settings` 21 轮收敛、38 个请求全 ok、42/42 通过；另单独只跑 settings 也 33 轮收敛。
- `test:ui`/`test:kernel` 内部个别用例打印「失败项是第 X 轮复验报出的 BUG/风险复现」：那是历史审计用例的固定文案，结果为 0 失败。

## ③ 结论

**有缺陷**：第 1 轮 9 项修复中 8 项已确认修好（含两项黑盒缺陷 `/state.storage` 与 `/graph` 重复根边），**新增 0 条严重/一般缺陷，残留 1 条建议级缺陷**（D2-1，第 1 轮「错误文件指向」修复不完整：坏 manifest 时 `file` 仍写 `exp-lib.json`）。因仍有 1 条残留，本轮不满足「零新增缺陷」收尾口径。
