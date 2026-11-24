# 0.36.3 四轮测试第 8 轮 · 健壮性复验报告

- 被测树：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（git worktree，branch `release/0.36.1`，HEAD `0788a9d`，版本 0.36.3）
- 只读：未 commit / push / 改库；`git status --short` 为空；所有 fixture 落在 `%TEMP%` 与 `verify8/`。
- 脚本与日志：`verify8/r8-main.mjs`（39 项）、`r8-build.ps1`（17 项）、`verify7/robust7-round6-rerun.mjs`（21 项复跑）、`r8-find1.mjs`（新缺陷最小复现）、`r8-target-tests.log`（14 个定向测试文件）。
- 结论：**有缺陷（1 条：建议级）**。0.36.3 的 D1（exp-lib types/重复 id 的 /state 横幅）与 D2（null 坏库写路径）均确认修复；其余健壮性面全绿。

## 1. 复验项与关键输出

| # | 项 | 结果 |
| --- | --- | --- |
| 1 | 坏 `manifest.json`（坏 JSON） | 18 个读接口全 200；`read.file` / `hot.error.file` / `/state.storeError.file` 全指向 `manifest.json` 完整路径；`/cold` 500 `cold-unreadable`（设计口径）；数据面零写盘；写路径被拦、manifest 字节不变 |
| 2 | 坏 `manifest.json`（顶层数组 / types 非数组 / buckets 非数组） | 三种结构坏均 `/state` 200 + `storeError.file=manifest.json` + notice 回指；读接口 200；数据面零写盘 |
| 3 | 坏 manifest 自愈（分片在） | 读时重建 manifest：3 条经验全保留、2 个分片逐字节不变、`/state` 无 storeError |
| 4 | 坏 `exp-lib.json` 九种形状（坏 JSON / null / 数组 / 数字 / 字符串 / experiences 对象 / experiences 字符串 / types 非数组 / type id 重复） | 每种均 `/state` 200 + `storeError.file=exp-lib.json` + notice 带完整路径；18 个读接口 200；`/experiences`、`/graph`、summary 均带 `store-unreadable`；`/experience` 503；检索态 `/experiences?query=` 200 + `mode=unavailable` + `storeError`（0.36.3 修复）；数据面零写盘 |
| 5 | 合法最小库不误伤 | `{}` / `{version}` / 空 experiences / null 字段 / 最小 types 共 6 种：`/state` 无 storeError、无横幅 |
| 6 | `null` 坏库写路径（0.36.3 D2） | `/families/backfill {dryRun:false}` 与 `/record` 均 500「经验库结构损坏：…顶层是 null」；不生成 manifest.json / buckets/ / library/；数据面零变化；`/state` 坏库信号仍在。`/families/manage create` 200 且不生成 manifest |
| 7 | 坏 `objects.jsonl` | 坏 JSON / null / 数字 / 字符串 / 数组 5 种坏行：`/objects` 200 + `available=false` + 错误含 `objects.jsonl 第 2 行`；空串/空白文件 `available=true total=0`；EISDIR 200；`/state`、`/graph`、`/experiences`、`/families`、`/skills`、`/usage` 均 200 |
| 8 | `build-client` 单行报错 | 13 类错误全 **1 行 stderr + exit 1 + 无栈**：源片物理删除（`源片缺失：client/10-b.js`）、坏 JSON、顶层数组、modules 空、条目缺 file、模块名重复、文件重复、缺 manifest、首行缺标记/无换行/形状不对、未知参数、`--check` 缺产物；`--check` 内容不一致按约定给「第一处差异」（多行）；`--check` lines 过期 stdout 报一致 + stderr 单行提示 |
| 9 | `build-client` 删源片（从 manifest 移除） | 构建成功、产物不含该片、`manifest.lines` 重算为 `[1,1]`、`--check` exit 0；成功路径 stdout 单行、产物逐字节等于源片拼接、二次构建「内容未变」 |
| 10 | 族名转义唯一无悬空 | 21 个固定刁钻名 + 369 个随机名（`% : / \ < > & " '` 制表符 emoji）：转义两两唯一、服务端/客户端同口径、解码可还原；370 族 `/graph` 节点 id 唯一、边无悬空、逐族「只看此族」条数=族计数、过滤后无悬空；族 id 不撞 `exp:`/`skill:`/`suite:`/`root`；`/families` 原名一致 |
| 11 | 质量面影子文案含「质量」 | 3/3：只命中质量面 note 含「质量」且不说「没命中」、不误写「对象标签」；对象+质量同列「对象/质量」；`exp_recall(tagShadow=true).shadow.note` 含「质量」且候选与默认召回逐字段一致 |
| 12 | 空目录 | 已存在空目录 15 个读接口全 200（空库 `/graph` 仅 root、`truncated=false`）；未创建目录 200 + notice「没有找到经验库文件」；未配置 dataDir 不抛 |
| 13 | `/graph summary` 截断 | 1300 行：`limit` 5/1200/1/0/-3/abc/99999/默认/大写 = 5/1200/1/1/1/300/1200/300/300；`total` 与 `summary.experiences` 保持全量；骨架（root/family/skill/suite）不裁；300/300 `truncated=false`、301/300 `true`；无残边；坏库 summary 200 + storeError |
| 14 | 回归 | 第 6 轮健壮性脚本复跑 **21/21**；14 个定向测试文件 **217 项全绿**（engine-manifest 14、store 20、manifest-state 10、live 10、client-build 7、family-name 15、tag-shadow 10、graph 30、graph-api 11、family-api 5、contract 19、shell 56、iter-035-r5-concurrent 5、objects-api 5）；`build-client --check` 一致（441204 字节，17 源片，sha256 `37e572cd…b9fcdb`） |

口径说明（非缺陷）：

- `GET /experiences?query=` 走 `exp_recall` 工具，会在数据目录写一行 `usage.jsonl` 审计（失败也记 `ok:false`，已断言）；这是工具调用审计的既有语义，不属于数据面写盘。数据面（exp-lib/manifest/buckets）零写盘已验证。
- 坏库下 `/pending` 500（概览「待判定」卡片显示错误横幅，非静默空）——沿用第 6/7 轮口径。
- 坏 manifest 时 `/cold` 500 `cold-unreadable`；坏老库时 `/cold` 200 空档——计划书设计口径。
- `objects.jsonl` 为目录（EISDIR）时错误文案为 Node 原文、未带文件名——沿用第 6 轮口径。
- 坏 manifest（分片在）的读路径会自愈重写 manifest，因此该场景不适用「零写盘」；分片字节与行数已验证不变。

## 2. 新增缺陷

### D1（建议）manifest 的 types 含重复 id 时，`/state` 静默无横幅且类型计数翻倍

- 复现（`verify8/r8-find1.mjs`）：正常库记 2 条经验后，把 `manifest.json` 的 `types` 追加一条同 `id` 副本（如 `ty_other`）：
  - `GET /state` → 200，`notice=""`、`storeError=undefined`、`totals.types=2`（真实 1 个类型）；
  - 同一目录 `GET /experiences` / `GET /graph` → 200 + `storeError{code:'store-unreadable', message:'…类型 id 重复（ty_other）…', file:'…manifest.json'}`；
  - `POST /record` → 500 `internal`「经验库结构损坏：类型 id 重复…」。
- 影响：库已不可读（列表/图/写全失败），概览却无任何坏库信号且类型数翻倍——与 0.36.3 刚收口的「坏库信号一致」口径（以及第 7 轮 D1 的判据）相悖。数据未丢（buckets 完好、写路径安全拒绝），故建议级。
- 位置：
  - `kernel/engine.js:282-287`（`snapshot()` 只在 `readManifest` 抛错时置 corrupt；manifest 语义坏不抛）
  - `kernel/shard-store.js:381-392`（`readManifestFile` 只校验 types/buckets 是否数组，不校验 id 唯一）
  - `kernel/store.js:375-381`（`normalizeStore` 对重复 type id 抛错，只在 `readHot` 才触发）
  - `ui/shell.js:361-369`（`/state` 的 manifest 快路径直接用 manifest，不调用 store 读；回退路径 `storeOf` 也丢弃 error，`ui/shell.js:371-388`）
  - `ui/data-source.js:445-464`（`typesOfManifest` 按 manifest.types 逐条计数，重复 id 计两次）
- 建议修法：`snapshot()` 在 manifest 非 null 时补一次与 `normalizeStore` 同口径的 type id 唯一校验（命中置 corrupt、`corruptFile=manifest.json`）；或 `/state`（含 manifest.stats 快路径）也带 `storeReadOf().error`，让横幅统一。
- 最小复现日志：`verify8/r8-find1.log`。

## 3. 证据文件

- `r8-main.mjs` / `r8-main.log`：主脚本 39 项全绿
- `r8-build.ps1` / `r8-build.log`：build-client 17 项全绿
- `r8-round6-rerun.log`：第 6 轮脚本复跑 21/21
- `r8-target-tests.log`：14 个定向测试文件 217 项全绿
- `r8-build-check.log`：worktree `build-client --check` 一致
- `r8-find1.mjs` / `r8-find1.log`：新增缺陷最小复现
- `probe-mandup.mjs`、`probe-mandup2.mjs`、`probe-lostshard.mjs`、`probe-datadir.mjs`、`probe-badrows2.mjs`：结构坏 manifest / 丢分片 / dataDir 误配 / 畸形行的预探
