# 0.36.6 四轮测试第 10 轮 · 健壮性复验报告

- 被测树：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（git worktree，HEAD `733c23e release: 0.36.6`，package.json 0.36.6）
- 只读：未 commit / push；结束时 `git status --porcelain` 为空，HEAD 仍 `733c23e`。所有夹具在 `%TEMP%` 与 `verify10/`。
- 脚本与日志：`r10-main.mjs`（28 项）、`r10-build.ps1`（17 项）、`r10-find.mjs`（新增缺陷最小复现）、`probe-layout.mjs`（布局转义）、`probe-retired.mjs`（退休族悬空）、`r10-npmtest.log`（全链路）。
- 结论：**有缺陷（3 条，均建议级）**。任务列出的 4 个复验面全绿；新增缺陷都出在 0.36.6 对象层拼边/布局的边表不变量上（其中 1 条是 0.36.0 起的既有布局口径）。

## 1. 复验项与关键输出

| # | 项 | 结果 |
| --- | --- | --- |
| 1 | `objects.jsonl` 不存在时 `/graph?objects=1` | 200；objects=0；族图与 `/graph` 节点集/边集/计数逐字段一致（3 节点/2 边）；**不建文件**；读路径零写盘 |
| 2 | 坏行 5 种（非 JSON / null / 42 / string / array，均与 1 条好行同文件） | 每种都 200；对象层**整层不出**（object/chain=0、summary.objects=0）；族图与 `/graph` 完全一致；`storeError` 不被污染；`/objects` 仍 200 + `available=false` + 「objects.jsonl 第 2 行」 |
| 3 | `objects.jsonl` 是目录（EISDIR） | 200；对象层不出；族图正常；`/objects` 200 + `available=false` |
| 4 | 空文件 / 空白行 | 200；objects=0；不报坏库 |
| 5 | 坏行不扩散 | `/graph`、`/graph?objects=1`、`/graph?scope=summary&limit=5&objects=1`、`/state`、`/experiences`、`/families`、`/objects`、`/skills`、`/usage`、`/health` 十个读接口全 200 |
| 6 | 族名含 `: / %` 的 step 边转义 | 12 个固定刁钻名（含单字符 `:` `/` `%`、`a%3ab`、`a:b%2f`、`未分族`）+ 120 条随机 fuzz：step 边目标全部是已存在的族节点；目标 = `graphFamilyId(label)`；服务端与客户端 `graphFamilyIdOf` 同口径；`graphFamilyNameOf` 解码逐名还原；节点 id 无碰撞、不撞 `exp:/skill:/suite:/root` |
| 7 | 坏 `manifest.json`（无分片可自愈）6 形状 | 坏 JSON / 顶层数组 / 顶层数字 / types 非数组 / buckets 非数组 / 空文件：`/state` 均 200 + `storeError.code=store-unreadable` + `file` 指向 manifest.json + notice 回指；`/graph?objects=1` 均 200、不 5xx |
| 8 | 坏 `manifest.json` + 分片在（第 9 轮口径） | 读时自愈：`/state` 无 storeError、经验=1；`/graph?objects=1` 200 且不误报 |
| 9 | 坏 `exp-lib.json` 7 形状 | 坏 JSON / null / 数组 / 数字 / 字符串 / experiences 非数组 / types 非数组：`/state` 均 200 + `storeError.file` 指向 exp-lib.json + notice 回指；`/graph?objects=1` 均 200、不 5xx |
| 10 | 坏 objects 不污染 /state | `/state` 无 storeError、notice 空、totals.visible=1 |
| 11 | 上轮 D1 复验（manifest types 含数字重复 id） | 0.36.5 `b200cbf` 已修：`/state` 无 storeError、`/record` 200；`totals.types` 仍按 manifest 条目计 3（既有口径，非缺陷） |
| 12 | build-client 单行报错 | 17/17：源片缺失、坏 JSON、顶层数组、modules 空、条目缺 file、模块名/文件重复、缺 manifest、首行缺标记/无换行/形状不对、未知参数、`--check` 缺产物、`--check` lines 过期 —— 全部 1 行 stderr + exit 1 + 无栈；`--check` 内容不一致按约定给「第一处差异」 |
| 13 | 产物一致性 | worktree `node tools/build-client.mjs --check` exit 0：442734 字节 / 17 源片 / sha256 `90238019b723ee4a8624c6a0f8a35e591ce930401a7333b7d8969c176b998f95`，manifest.lines 现行 |
| 14 | 定向回归 | graph-api 12 / objects-api 5 / client-build 7 / manifest-state 10 / object-chain 11 / family-name 全 ok |
| 15 | 全链路回归 | `npm test` exit 0；日志 1051 个 `ok`、0 个 `FAIL`（比第 9 轮多 2 个 ok）；worktree 保持干净 |

## 2. 新增缺陷

### D1（建议）对象层 step 边不校验目标族节点是否存在——产生悬空边

- 复现 A（主路径，真实工具）：空目录里执行
  `exp_object create { object: '改标签系统', chain: [{ family: '跑 npm 测试' }, { family: '安装依赖' }] }`
  （工具只写 `objects.jsonl` + `families.json`，经验库 0 条）→ `GET /graph?objects=1`：
  - 200，`summary.objects=1`，`kind=family` 节点 **0 个**；
  - edges 里两条 `step`：`chain:ob_x#1 → family:跑 npm 测试`、`chain:ob_x#1 → family:安装依赖`，两个 target 都不在 nodes。
- 复现 B（不手改文件的正常路径）：某族下的经验全部退休（`retired_at`）后，族节点从图上消失，但 `families.json` 仍是有效 id，链里的 step 边继续指向它 → 悬空（`probe-retired.mjs` 实测 1 条悬空）。
- 复现 C：坏 `exp-lib.json` + 好对象层（族节点全空）→ 所有 step 边悬空（`r10-find.mjs`）。
- 复现 D：合法 JSON 行缺 `id`（手改/外部工具写坏）→ 链节点照画，但 `chain: object: -> chain:#1` 的 source 不在 nodes。
- 位置：`ui/shell.js:976-985`（chain 边 979、step 边 983）；族骨架只从可见经验行建在 `ui/shell.js:856`；`exp_object` 会为未记录过经验的族建注册表项（`kernel/tools.js:1821-1824`），所以 A/B 都是公开路径。
- 影响：不 5xx、不崩——客户端 `client/70-graph.js:72/81/95/101/105` 会过滤悬空边、渲染 675-677 跳过缺端点；但 `/graph` 违反既有「边不悬空」不变量（`ui/tests/graph-api.test.mjs:135-138`），API 消费者拿到坏边，chain 的 `degree` 虚高，「对象→族」连线静默丢失。
- 修法：拼 step 边前用 `families.has(graphFamilyId(ref.name))` 过滤；chain 边只在 object 节点已 push 时拼。或者反过来给对象引用到的族补 `count=0` 的族节点（产品口径二选一）。

### D2（建议）同一条链重复同一族——产生重复非 label 边

- 复现：`exp_record { family: '跑 npm 测试', ... }` 后
  `exp_object create { object: '改标签系统', chain: [{ family: '跑 npm 测试' }, { family: '跑 npm 测试' }] }`
  → `/graph?objects=1` 的边表里出现两条完全相同的 `chain:ob_x#1 → family:跑 npm 测试`；chain 节点 `degree=3`（可见只连 1 条族边）。别名合并后「旧 id + 新 id」同链也会撞成重复。
- 位置：`ui/shell.js:980-984`。
- 影响：违反非 label 边唯一不变量（`ui/tests/graph-api.test.mjs:125-132`）；客户端 `store.edges` 以 key 去重所以不重复画，但 API 数据与 degree 失真。链里重复同一动作族是正常建链方式。
- 修法：每条链用 Set 按目标族去重后再 push。

### D3（建议，0.36.0 起既有，非 0.36.6 引入）布局用未转义族名当 centers 键，含 `: / %` 的族经验贴到中心

- 复现 `probe-layout.mjs`：单族 + 单经验调 `layoutGraph`：
  - 普通族：族星半径 399.9、经验半径 502.3、经验距族星 103.5（正常）；
  - 族名 `a:b`：族星半径 370.7、经验半径 **103.5**、距族星 272.9；`a/b`、`a%b`、`a%3ab`、`x:y/z%w` 全是同一现象。
- 位置：`client/65-graph-theme.js:743` `const key = \`family:${node.family}\``，而族节点 id 是 `graphFamilyId(name)`（`:→%3A /→%2F %→%25`）。`centers.get(key)` 落空 → 经验以 `{0,0,0}`（太阳/root 位置）为圆心铺开，族边横跨场景。
- 影响：仅布局/视觉，不影响 id、过滤、边表；族名含这些字符（如 `C:\路径`、`100%`、`a/b`）时经验云贴到中心而不是族主星。
- 修法：key 改用与节点一致的转义（`graphFamilyIdOf(node.family)`），或直接用 `nodeById` 找父族节点。

## 3. 口径说明（非缺陷）

- 对象层读坏时「整层不出、不改 storeError」是代码注释写明的设计（`ui/shell.js:987`）；`/objects` 仍给 `available=false` + 行号，`/graph` 侧静默。本次按任务只要求 200 + 族图正常。
- 坏 manifest 有分片可重建时读时自愈、不报坏库，是第 9 轮既有口径；只有「坏 manifest 且无分片」才给 storeError。
- C4（两行同 id → 节点 id 重复）与 C3 的缺 id 只能靠手改/外部工具写出，`exp_object` 不会产生；归入 D1 追加面，未单列缺陷。
- 对象/链节点被选中时详情抽屉徽标仍显示「经验」（`client/70-graph.js:1230`），图例 summary 也未显示 objects 数（`client/70-graph.js:1175`）——新节点类型的文案/展示未覆盖，属 UI 完善项，非健壮性，未计缺陷。
- 对象层无条数上限、summary 不裁 objects；本次未对超大 `objects.jsonl` 做性能断言。

## 4. 证据文件

- `r10-main.mjs` / `r10-main.log`：28 项全绿（A/B/D/E + C 段观测）
- `r10-build.ps1` / `r10-build.log`：17 项全绿（单行报错 + --check）
- `r10-find.mjs` / `r10-find.log`：D1/D2 最小复现（真实工具造库）
- `probe-layout.mjs` / `probe-layout.log`：D3 布局复现
- `probe-retired.mjs` / `probe-retired.log`：D1 退休族复现
- `probe10.mjs` / `probe10.log`：对象层边表预探
- `probe-r9d1.mjs` `probe-r9d1b.mjs` / `probe-r9d1.log`：上轮 D1 复验
- `r10-npmtest.log`：全链路 1051 ok / 0 FAIL / exit 0
