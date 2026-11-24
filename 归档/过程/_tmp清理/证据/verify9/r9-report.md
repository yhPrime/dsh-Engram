# 0.36.4 四轮测试第 9 轮 · 健壮性复验报告

- 被测树：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（git worktree，HEAD `ebbb7c7 release: 0.36.4`，package.json 0.36.4）
- 只读：未 commit / push / 改库；`git status --porcelain` 为空、`git diff --ignore-cr-at-eol` 为空；HEAD 仍 `ebbb7c7`。
- 所有夹具在 `%TEMP%` 与 `verify9/`，未落进 worktree。
- 脚本与日志：`r9-main.mjs`（46 项）、`r9-build.ps1`（17 项）、`r9-find1.mjs`（新缺陷最小复现）、`r9-npm-test.log`（全链路 114 个测试文件）、`probe-d1.mjs / probe-d1b.mjs / probe-extramf.mjs`（预探）。
- 结论：**有缺陷（1 条：建议级）**。0.36.4 的 D1（manifest types 重复 id → `/state` 坏库横幅）确认修复；其余健壮性面全绿。

## 1. 复验项与关键输出

| # | 项 | 结果 |
| --- | --- | --- |
| 1 | 坏 `manifest.json`（坏 JSON） | 读接口全 200；`read.file` / `hot.error.file` / `/state.storeError.file` 全指向 `manifest.json` 完整路径；notice 回指；写路径（`/record`、`/families/backfill`）被拦、manifest 字节不变、数据面零写盘 |
| 2 | 坏 manifest（顶层数组 / types 非数组 / buckets 非数组） | 三种均 `/state` 200 + `storeError.file=manifest.json` + notice 回指；读接口 200；数据面零写盘 |
| 3 | 坏 manifest 额外形状（顶层数字 42 / types 字符串 / 空文件） | 三种均 `/state` 200 + `storeError.file=manifest.json` + notice 回指 + `/experiences` 200/storeError + 数据面零写盘 |
| 4 | **0.36.4 D1 修复：manifest types 重复 id** | `/state` 200 + `storeError{code:'store-unreadable', file:'…manifest.json'}` + notice「经验库文件读不了：…类型 id 重复」；9 个读接口 200；`/experiences`、`/graph`、summary 带同一 storeError；检索态 `mode=unavailable` + storeError；`/record` 500「结构损坏：类型 id 重复」；manifest 字节与分片字节不变（不洗库）；零写盘 |
| 5 | 合法多类型库 + `types` 里空 id / 缺 id（4 条 types） | 不误判：`/state` 无 storeError、无横幅；`/experiences` storeError=null、total=2 |
| 6 | 坏 manifest 自愈（分片在） | 读时重建 manifest：3 条经验全保留、2 个分片逐字节不变、`/state` 无 storeError |
| 7 | 坏 `exp-lib.json` 九种形状（坏 JSON / null / 数组 / 数字 / 字符串 / experiences 对象 / experiences 字符串 / types 非数组 / type id 重复）+ 空文件 | 每种均 `/state` 200 + `storeError.file='…exp-lib.json'`（完整路径）+ notice 回指；18 个读接口 200；`/experiences`、`/graph`、summary 带 `store-unreadable`；检索态 200 + `mode=unavailable` + storeError；`/experience` 503；`/pending` 500（口径）；数据面零写盘、usage 只记一行 `ok:false` 审计 |
| 8 | 合法最小库 6 种（`{}` / `{version}` / 空 experiences / null 字段 / 最小 types） | `/state` 无 storeError、无横幅；`/experiences` 不误判 |
| 9 | null 坏库写路径（0.36.3 D2 回归） | `/families/backfill{dryRun:false}`、`/record` 均 500「经验库结构损坏：…顶层是 null」；不建 manifest/buckets/library；数据面零变化；`/families/manage create` 200 且不建 manifest；坏库信号仍在 |
| 10 | 坏 `objects.jsonl` | 5 种坏行（not-json/null/42/"text"/[]）均 `/objects` 200 + `available=false` + 错误含 `objects.jsonl 第 2 行`；不污染 `/state /graph /experiences /families /skills /usage`（6 接口 200）；空串/空白 `available=true total=0`；EISDIR 200 |
| 11 | 空目录 / 空库 | 已存在空目录 15 个读接口全 200（空库 `/graph` 仅 root、`truncated=false`）；未创建目录 200 + notice「没有找到经验库文件」；未配置 dataDir 不抛 |
| 12 | 族名转义唯一无悬空 | 21 个固定刁钻名 + 369 个随机名（`% : / \ < > & " '` 制表符 emoji）两两唯一、服务端/客户端同口径、解码可还原；369 族 `/graph` 节点 id 唯一、边无悬空、逐族「只看此族」条数=族计数、过滤后无悬空；`: / %` 族名在 `/families` 与 `/graph` 一致，族 id 不撞 `exp:`/`skill:`/`suite:`/`root` |
| 13 | 质量面影子文案含「质量」 | 3/3：只命中质量面 note 含「质量」且不说「没命中」、不误写「对象标签」；对象+质量同列「对象/质量」；`exp_recall(tagShadow=true).shadow.note` 含「质量」且候选与默认召回逐字段一致 |
| 14 | `/graph summary` 截断 | 1300 行：limit 5/1200/1/0/-3/abc/99999/默认/大写 = 5/1200/1/1/1/300/1200/300/300；`total` 与 `summary.experiences` 全量；root/family/skill/suite 骨架不裁；300/300 `truncated=false`、301/300 `true`；无残边；坏库 summary 200 + storeError |
| 15 | `build-client` 单行报错 | 13 类错误全 **1 行 stderr + exit 1 + 无栈**：源片物理删除（`源片缺失：client/10-b.js`）、坏 JSON（含路径与 JSON 行列）、顶层数组、modules 空、条目缺 file、模块名重复、文件重复、缺 manifest、首行缺标记/无换行/形状不对、未知参数、`--check` 缺产物；`--check` 内容不一致按约定给「第一处差异」（多行）；`--check` lines 过期 stdout 报一致 + stderr 单行提示 |
| 16 | `build-client` 删源片（从 manifest 移除）/ 成功路径 | 构建成功、产物不含该片、`manifest.lines` 重算为 `[1,1]`、`--check` exit 0；成功路径 stdout 单行、产物逐字节等于源片拼接、二次构建「内容未变」 |
| 17 | worktree 产物一致性 | `node tools/build-client.mjs --check` exit 0：441204 字节、17 源片、sha256 `37e572cd…b9fcdb`（与第 8 轮一致） |
| 18 | 回归 | `npm test` 全链路 **114 个测试文件、1049 个 ok、exit 0**（含 manifest-state / live / client-build / family-name / tag-shadow / graph-api / objects-api / store / engine-manifest 等定向面）；`git status --porcelain` 空 |

## 2. 新增缺陷

### D1（建议）`manifest.types` 含非字符串 id 时 `/state` 假阳性坏库

- 复现（`verify9/r9-find1.mjs`）：正常分片库记 1 条经验后，把 `manifest.json` 的 `types` 追加 `{"id":1}` 与 `{"id":"1"}`（两个同 id 数字也可）：
  - `GET /state` → 200，`storeError.code='store-unreadable'`、`file='…manifest.json'`、`message='经验库结构损坏：类型 id 重复（1）'`、notice「…已按空库显示」；
  - 同一目录 `GET /experiences` → 200，`storeError=null`、`total=1`；`GET /graph` 正常；检索态 `mode=evidence`；
  - `POST /record` → **200 成功**，写后 `/state` 横幅自行消失（自愈）。
- 原因：新校验把 id 一律 `String(type.id || '')` 后判重（`kernel/engine.js:293`），而读路径 `normalizeStore` 只接受「非空字符串 id」并在判重前滤掉非字符串（`kernel/store.js:369-371`）——两侧口径不同：快照认为重复，读路径认为不存在。老库分支 `kernel/engine.js:316` 是同一写法（0.36.3 起就有）。
- 影响：库实际可读可写，概览却报「库读不了、已按空库显示」，与 0.36.4 刚统一的「坏库信号与真实可读性一致」口径相悖；插件自身不会写出这种 manifest（类型 id 为随机字符串，且读路径会过滤），只有手改/外部工具写入触发，写一次即自愈 → 建议级。
- 修法：判重前先按 `normalizeStore` 的口径过滤 `typeof type.id === 'string' && type.id !== ''`，再比较。
- 最小复现日志：`verify9/r9-find1.log`。

## 3. 口径说明（非缺陷）

- manifest types 真重复时，`/state` 的 `totals.types` 仍按 manifest 计为 2（真实 1 个），且 notice 说「已按空库显示」而 totals 仍取 manifest.stats——0.36.4 之前既有的展示口径；横幅已给出坏库信号，故不计缺陷，建议后续顺手对齐。
- 坏库下 `/pending` 500（概览横幅）、坏 manifest 时 `/cold` 500 `cold-unreadable`、坏老库时 `/cold` 200 空档——沿用第 6/7/8 轮计划书口径。
- 坏 `manifest.json` 空文件首次读取约 0.2–2.4s（`readJsonFile` 10 次重试，容忍并发写）——既有口径。
- `objects.jsonl` 为目录（EISDIR）时错误文案为 Node 原文；`usage.jsonl` 审计行（含失败行）是工具调用既有语义，不计入数据面写盘。

## 4. 证据文件

- `r9-main.mjs` / `r9-main.log`：46 项全绿
- `r9-build.ps1` / `r9-build.log`：17 项全绿
- `r9-npm-test.log`：全链路 114 文件、1049 ok、exit 0
- `r9-find1.mjs` / `r9-find1.log`：新增缺陷最小复现
- `probe-d1.mjs` / `probe-d1b.mjs`、`probe-extramf.mjs`：D1 修复与额外坏形状预探
