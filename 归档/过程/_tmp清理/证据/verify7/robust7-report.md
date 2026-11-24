# 0.36.2 四轮测试第 7 轮 · 健壮性复验报告

- 被测树：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（git worktree，分支 `release/0.36.1`，HEAD `bb24e74`，版本 0.36.2）
- 只读：未 commit / push / 改仓；`git diff` 为空（`git status` 的 M 是 autocrlf 行尾差异，内容等价）。所有 fixture 落在 `%TEMP%`，真实库未写。
- 脚本与日志：均在本目录（`verify7/`）。
- 结论：**有缺陷（2 条：一般 1、建议 1）**；0.36.2 针对第 6 轮的两项修复确认生效，其余健壮性面全绿。

## 1. 复验项与关键输出

| # | 项 | 结果 |
| --- | --- | --- |
| 1 | 复跑第 6 轮健壮性脚本（`robust7-round6-rerun.mjs`，原 `verify6.mjs`） | **21/21 通过**；坏库 notice 带完整路径、坏单文件库 null/数组/experiences 非数组不再静默空库，两项旧缺陷确认修复 |
| 2 | 坏 `manifest.json`（坏 JSON + 结构坏：顶层数组 / types 非数组 / buckets 非数组） | 13 个页面级接口全 200；`read.file` / `notice` / `hot.error.file` / `/experiences.storeError.file` 均指向 `manifest.json` 完整路径；读路径零写盘（目录哈希前后一致） |
| 3 | 坏 `manifest.json` 自愈 | 有分片时坏 JSON / 顶层数组都自愈重建：经验 id/行数保留、`library` 分片字节不变；有老库时退回 `exp-lib.json` 读 1 行、不改写坏 manifest |
| 4 | 坏 `exp-lib.json` 9 种形状（坏 JSON / null / 数组 / 数字 / 字符串 / experiences 对象·字符串 / types 对象 / type id 重复） | 13 个页面级接口全 200；`/experiences`、`/graph` 带 `store-unreadable` + 完整文件路径；`/experience` 503；读路径零写盘；0.36.2 覆盖的 6 种形状 `/state` 均有「读不了」横幅并带路径 |
| 5 | 坏 `objects.jsonl` | 坏行/非对象行（`null`/数字/字符串/数组）均 200 + `available=false`，错误含 `objects.jsonl 第 N 行`；空/空白文件 `available=true total=0`；目录（EISDIR）200；经验接口 /state、/graph、/experiences、/families、/skills、/usage 均 200 且不被带崩 |
| 6 | `build-client` 单行报错 | **11/11**：缺 manifest、坏 JSON、modules 空、源片缺失、首行标记缺失、未知参数、条目缺 file、模块名重复、`--check` 缺产物 → 均为 **1 行 stderr + exit 1 + 无栈**；`--check` 内容不一致按约定 5 行给「第一处差异」；成功路径 stdout 1 行、产物逐字节等于源片拼接 |
| 7 | 族名转义唯一无悬空 | 26 条刁钻名 + 400 条随机名（fuzz）转义两两唯一、服务端与客户端同口径、解码可还原；`/graph` 26 族 / 28 行：节点 id 唯一、全边无悬空、逐族「只看此族」保留数 = 族计数、过滤后无悬空；`/families` 原名一致；`exp:`/`skill:`/`suite:`/`root` 前缀互不撞车 |
| 8 | 质量面影子文案含「质量」 | 3/3：只命中质量面 note 含「质量」、不说「没命中」、不误写「对象标签」；对象+质量 note 列「对象/质量」；`exp_recall(tagShadow=true)` 的 `shadow.note` 含「质量」且候选与默认召回逐字段一致 |
| 9 | 0.36.2 客户端回归（详情标签） | `client/35-experiences.js` 与产物 `client.js` 的 `rowMissing` 都只要求 `['action']`，详情提示不再出现「对象/项目类型」缺面文案 |
| 10 | 定向回归测试 | 11 个文件全绿：store 20、engine-manifest 13、manifest-state 10、live 10、client-build 7、family-name 15、tag-shadow 10、graph 30、graph-api 11、family-api 5、iter-035-r5-concurrent 5 |
| 11 | 构建一致性 | `node tools/build-client.mjs --check`：一致，441204 字节，17 个源片，sha256 `37e572cd…b9fcdb` |

口径说明（非缺陷）：

- 坏库时 `/pending` 返回 500：概览页「待判定」卡片按 `pending.error` 显示红色横幅，不是静默空。
- 坏 `manifest.json` 时 `/cold` 返回 500 `cold-unreadable`：计划书明确「不能把丢了显示成没有」，属设计口径；坏老库时 `/cold` 200 空档。
- `objects.jsonl` 是目录（EISDIR）时错误文案为 Node 原文、未带文件名：沿用第 6 轮口径，本轮只验 200 兜底，不判缺陷。

## 2. 新增缺陷

### D1（建议）坏 exp-lib 的 types 结构坏 / type id 重复时，`/state` 的坏库横幅缺失

- 复现：建 `.exp`，写 `exp-lib.json = {"version":1,"types":{}}`（或 types 里两条同 `id`），`GET /state` → 200、`notice=""`、`totals` 全 0（顶部按空库呈现）；同一目录 `GET /experiences` / `GET /graph` 正确带 `storeError`「经验库结构损坏：types 应为数组…」，`GET /experience?id=x` → 503。概览页只有「待判定」卡片因 `/pending` 500 露出错误文本。
- 影响：与 null/数组/experiences 形状「/state 有横幅」的口径不一致；坏库在概览顶部仍呈现为空库。非数据丢失，故建议级。
- 位置：`kernel/engine.js:289-307`（`snapshot()` 结构校验只判顶层与 experiences，未校验 types 非数组/重复 id，与 `normalizeStore` 不同口径）；相关 `ui/shell.js:369-387`（`/state` 回退时丢掉 `storeRead.error`）。
- 建议修法：`snapshot()` 补 `types` 非数组与重复 type id 判定（与 `kernel/store.js:365-381` 同口径）；或 `/state` 回退分支带上 `storeRead.error` 让前端统一横幅。

### D2（一般）null 坏库的写路径会静默建空分片 manifest，把坏库洗成空库

- 复现：建 `.exp`，写 `exp-lib.json = null`（0.36.2 已把该形状判为结构损坏：`readStore` 抛错、`/state` 有横幅）；`POST /families/backfill {"dryRun":false}`（UI 族页「补族」预览后确认）→ HTTP 200，目录从 `[exp-lib.json]` 变为 `[buckets, exp-lib.json, manifest.json]`；随后 `/state` notice 变空、`readStore` 0 行，坏库被当成一个合法空库。
- 影响：没有任何条目可丢（null 本身无数据），但坏库证据被隐藏、后续写入以空库为准；与 0.36.2「null 不再静默当空库」的修复口径不一致。
- 位置：`kernel/store.js:1162-1163`（`migrateStore` 用 `readJsonFile`，把 JSON `null` 与「文件不存在」都当 no-legacy）；`kernel/store.js:1188-1192`（`writeStore` 据此继续写分片）；可达路径 `ui/shell.js:1193-1202`（`/families/backfill` 确认时用空 store 调 `writeStore`）。
- 建议修法：`migrateStore` 与 `readStoreUncached` 同口径——`readJsonFile` 返回 null 且文件存在时抛「经验库结构损坏：… 顶层是 null」；`/families/backfill` 在 `storeRead.error` 非空时拒绝写。

## 3. 证据文件

- `robust7-main.mjs` / `robust7-main.log`：第 7 轮主脚本（36 项通过、2 条 FIND）
- `robust7-round6-rerun.mjs` / `robust7-round6-rerun.log`：第 6 轮健壮性脚本复跑（21/21）
- `robust7-build.ps1` / `robust7-build.log`：build-client 单行报错 11/11
- `robust7-probe.mjs`、`robust7-obj-probe.mjs`、`robust7-routes-probe.mjs`：结构坏/对象库/路由错误字段预探
