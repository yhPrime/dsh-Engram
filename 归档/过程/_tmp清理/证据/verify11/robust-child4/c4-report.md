# 0.36.7 四轮测试第 11 轮 · 健壮性复验报告

- 被测树：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（git worktree，HEAD `b8ec942 release: 0.36.7`，package.json 0.36.7）
- 只读：未 commit / push；结束时 `git status --porcelain` 为空、HEAD 仍 `b8ec942`、`client.js` 未改动（442851 字节，sha256 `2bb761…c21307`）。
- 证据目录：`_tmp\verify11\robust-child4\`（verify11 与兄弟会话共享，本会话用独立子目录，避免文件名互撞）。
- 脚本：`c4-main.mjs`（44 项）、`c4-layout.mjs`（16 项）、`c4-layout-e2e.mjs`（3 项，真实 /graph → layoutGraph）、`c4-build.ps1`（22 项）、`c4-d7-evidence.mjs` / `c4-d7-write.mjs`（新增缺陷取证）、`c4-npmtest.log`（全链路）。
- 结论：**有缺陷（1 条，建议级）**。任务列出的四个复验面全绿：上轮 D1/D2/D3 三条缺陷均已修复；新发现 1 条只在 `exp-lib.json` 是目录（EISDIR）时出现，属显示层信号不一致，写路径仍明确失败、无数据丢失。

## 1. 复验项与关键输出

| # | 项 | 结果 |
| --- | --- | --- |
| 1 | `objects.jsonl` 不存在 | 200；objects=0；族图与 `/graph` 逐字段一致；**不建文件**；读路径零写盘 |
| 2 | 坏行 5 种（非 JSON / null / 42 / string / array） | 每种 200；对象层整层不出；族图不变；`storeError` 不被污染；`/objects` 200 + `available=false` + 「第 2 行」 |
| 3 | `objects.jsonl` 是目录（EISDIR） | 200；对象层不出；族图不变；`/objects` 200 + `available=false` |
| 4 | 空/空白；BOM；CRLF；dataDir 不存在 | 全部 200：空白 objects=0；**BOM 被 trim 吃掉、正常读**（objects=1/step=1）；CRLF 正常（objects=2）；dataDir 不存在不建目录 |
| 5 | 坏行不扩散 | `/graph`、`/graph?objects=1`、`scope=summary`、`/state`、`/experiences`、`/families`、`/objects`、`/skills`、`/usage`、`/health` 十个读接口全 200 |
| 6 | 族名含 `: / %` 的 step 边转义 | 12 个固定刁钻名（含单字符 `:` `/` `%`、`a%3ab`、`a:b%2f`、`未分族`）+ 120 条 fuzz：step 目标全部是已存在族节点、目标 = `graphFamilyId(label)`；服务端与客户端 `graphFamilyIdOf` 同口径；`graphFamilyNameOf` 逐名还原；节点 id 无碰撞 |
| 7 | 上轮 D1（悬空 step 边）已修 | 只用 `exp_object` 建库（经验 0 条）：family=0、step=0、链 degree=1，无悬空；族下经验全退休后族节点消失、step 同时消失；坏 `exp-lib` + 好对象：step=0；坏 `families.json`：step=0。全部无悬空 |
| 8 | 上轮 D2（同链重复族重复边）已修 | 同链重复同一族 → step=1、链 degree=2、无重复非 label 边；别名旧 id + 新 id 同链 → 归一成 1 条 |
| 9 | 上轮 D3（刁钻族名布局贴中心）已修 | `c4-layout.mjs` 16/16：普通族距族星 103.7；`a:b` / `a/b` / `a%b` / `a%3ab` / `100%` / `x:y/z%w` / `:` / `/` / `%` / `a::b%%c` / `C:\路径\100%` 全部距族星 103.7、经验半径 465–489（基准 502）；多族混排「距自己÷距最近别族」最大 0.29；40 条 fuzz 族名 × 2 经验全部围族星、无 NaN |
| 10 | 布局端到端（真实 `/graph` 数据） | 12 族 × 3 经验：每条经验距自己族星 < 220（实测最远 107.5）、经验半径 256–? 显著大于该距离；族星半径 319–379 正常；step 边 12 条、悬空 0 |
| 11 | 缺 id 行 | 整条不画（object=0/chain=0/无悬空）；与好行混排只画好行 |
| 12 | 真实工具路径 + 刁钻族名 | `exp_record` 记 `100% / a:b / a/b / C:\路径\x` 后 `exp_object` 建链：4 族 / 4 step 边 / 无悬空（工具会把族名规范化成小写） |
| 13 | 脏 step 形状 / 大对象库 | chains 字符串、steps 对象、familyId 数字：200、不崩、只画合法 step；5000 对象 × 2 链：200、step=5000、无悬空，耗时 2.6–4.6s |
| 14 | 坏 `manifest.json`（无分片）6 形状 | 坏 JSON / 顶层数组 / 顶层数字 / types 非数组 / buckets 非数组 / 空文件：`/state` 200 + `storeError.code=store-unreadable` + `file=…manifest.json` + notice 回指；`/graph?objects=1` 200 |
| 15 | 坏 `manifest.json` + 分片在 | 读时自愈：`/state` 无 storeError、经验=1；`/graph` 200 |
| 16 | 坏 `exp-lib.json` 7 形状 | 坏 JSON / null / 数组 / 数字 / 字符串 / experiences 非数组 / types 非数组：`/state` 均 200 + storeError 指向 exp-lib.json + notice 回指 |
| 17 | 坏 objects 不污染 `/state`；合法库 | 坏 objects：storeError=undefined、notice 空、visible=1；合法库：objects=2/chain=1/step=1 与 summary 一致 |
| 18 | EISDIR 扩展：`manifest.json` 是目录 | `/state` 200 + storeError 指向 manifest.json + `/graph` 200 |
| 19 | EISDIR 扩展：`exp-lib.json` 是目录 | **FAIL（D1）**：`/state` 无 storeError、exists=false、totals=0、notice「没有找到经验库文件…manifest.json」；`/experiences`、`/graph` 都报 store-unreadable |
| 20 | build-client 单行报错 | 22/22：源片缺失、源片 EISDIR、源片 BOM、坏 JSON、空 manifest、顶层数组、modules 空、条目缺 file、条目 null/42、模块名/文件重复、缺 manifest、首行缺标记/无换行/形状不对、未知参数、`--check`+未知参数、`--check` 缺产物/lines 过期 —— 全部 1 行 stderr + exit 1 + 无栈；`--check` 内容不一致按约定给「第一处差异」 |
| 21 | 产物一致性 | worktree `node tools/build-client.mjs --check` exit 0：442851 字节 / 17 源片 / sha256 `2bb761bbbac6c71c0e6ae49863bb4588f82132526d8d78bf170db41d27c21307` |
| 22 | 定向回归 | graph-api 12 / objects-api 5 / client-build 7 / manifest-state 10 / object-chain 11 / family-name 全 ok |
| 23 | 全链路回归 | `npm test` exit 0；1051 个 `ok`、0 个 `FAIL`（与第 10 轮同数）；worktree 保持干净 |

## 2. 新增缺陷

### D1（建议）`exp-lib.json` 是目录（EISDIR）时 `/state` 静默当空库——与 `/experiences`、`/graph` 信号不一致

- 复现（`c4-d7-evidence.mjs`）：空 dataDir 里 `mkdir exp-lib.json`（目录里可放现场文件），然后：
  - `GET /state` → 200；
    - `storeError` **缺**、`exists=false`、`bytes=0`、`file=…\exp-lib.json`；
    - `notice` = 「没有找到经验库文件：…\manifest.json（先跑一次 exp_record，或确认 dataDir 配置）」；
    - `totals` 全 0、`storage.single.exists=false`。
  - `GET /experiences`、`GET /graph?objects=1` → 200，但都给
    `storeError={code:'store-unreadable', file:'…\exp-lib.json', message:'…EISDIR: illegal operation on a directory, read'}`。
  - 同一坏库，概览页说「没有库」，列表/关系图说「读不了」。
- 位置：`kernel/engine.js:275` `const singleExists = statIsFile(singleFile)`（`statIsFile` 用 `statSync().isFile()`，目录 → false）；`kernel/engine.js:306` 的「老库坏库检查」整段被 `singleExists` 跳过；`kernel/engine.js:340` `exists` 也随之 false；`/state` 的 storeError 只信 `ui/live.js:251` 的 `snapshot.corrupt`。
- 影响：仅显示/诊断层。概览把「库坏了」显示成「库不存在」，并给出「先跑一次 exp_record」的误导提示；写路径已实测会明确失败（`c4-d7-write.mjs`：`exp_record` 抛 EISDIR，目录与目录内现场文件都保留），所以不丢数据。手工 `mkdir`、备份还原把文件还原成目录等场景可达；不是 0.36.7 引入（P3-A snapshot 起既有），本轮新发现。
- 修法建议：snapshot 里把「路径存在但不是普通文件」也判坏库（`fs.existsSync(singleFile) && !statIsFile(singleFile)` → `corrupt=true`，message 写「不是普通文件/是目录」），与 manifest 走 EISDIR 时已经报错的路径对齐。

## 3. 口径说明 / 观测（不计缺陷）

- **两行同 id**（上轮 C4，已在 0.36.6 报告记录）：`/graph?objects=1` 200，objects=2，但节点 id 重复 1 个（`object:ob_1`），违反节点 id 唯一不变量。`exp_object` 不会产生（id 随机生成），只能手改/外部工具写出；本轮未修，不列为新缺陷。
- **大对象库性能**：5000 对象 × 2 链 = 15003 节点 / 15002 边，`/graph?objects=1` 两次实测 2597ms、4627ms；没有超时/5xx，属合成大库的性能观测，未做上限断言。
- **BOM / CRLF**：`objects.jsonl` 首行 BOM 会被 `trim()` 吃掉、CRLF 正常解析——比第 10 轮预期更宽容，不是缺陷。
- **族名大小写**：`exp_record` / `exp_object` 落库都会 `normalizeFamilyName`（拉丁小写），正常路径两侧一致；只有手写 `exp-lib.json` 里保留大写 `C:`、而注册表已小写时，step 边会按「目标族不存在」被过滤（不悬空）——符合 0.36.7 的修复口径（只连图上真有的族），不计缺陷。

## 4. 证据文件

- `c4-main.mjs` / `c4-main.log`：44 passed / 1 failed（失败项即 D1）；含 A/B/C/D/E 全段
- `c4-layout.mjs` / `c4-layout.log`：16/16（上轮 D3 复验）
- `c4-layout-e2e.mjs` / `c4-layout-e2e.log`：3/3（真实 `/graph` → `layoutGraph`）
- `c4-build.ps1` / `c4-build.log`：22/22（单行报错 + `--check`）
- `c4-d7-evidence.mjs` / `c4-d7-evidence.log`：D1 的 `/state`、`/experiences`、`/graph` 三接口对照
- `c4-d7-write.mjs` / `c4-d7-write.log`：写路径明确失败、现场保留
- `c4-debug-e2e.mjs` / `c4-debug-e2e.log`：族名规范化与 step 边解析的调试记录
- `c4-targeted.log`：6 个定向回归套件
- `c4-npmtest.log`：全链路 1051 ok / 0 FAIL / exit 0
