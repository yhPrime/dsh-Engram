# dsh-engram 0.36.0 · 四轮第 2 轮（子任务：第 1 轮缺陷回归 + 完整套检查 + 模拟真实使用）

- 时间：2026-11-19 23:00–23:30（Asia/Shanghai）
- 仓库：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`
- 起始 HEAD：`b7ff6b5`（0.36.0 + 第 1 轮修复）；验证期间 HEAD 前进到 `d2387be`（仅 0.37 计划书 + 项目信息，`git diff b7ff6b5..HEAD` 不含代码），代码树仍是 `b7ff6b5`
- 只读：仓库 `git status --short` 始终为空；所有 fixture/日志在本目录 `_tmp/verify2/r2c3/`
- 环境：Windows / Node v24.22.0 / npm 11.19.1 / PowerShell 7

## 一、第 1 轮缺陷回归（9 项）

| # | 第 1 轮缺陷 | 回归检查 | 结果 |
|---|---|---|---|
| 1 | `/state.storage` 缺 6 个分族字段（严重） | `node blackbox-036.mjs` S7/S8 | 已修：`layout=family-flat`、`typeDirs=0`、`familyFiles/familyBytes/indexFiles/indexBytes` 齐全；66/66 |
| 2 | 关系图 `root→skill` 同向重复边 | `node probe-fixes.mjs` §1 | 已修：stub root→skill=1；真实库 406 节点 / 421 边 / 0 重复；degree 一致 |
| 3 | 族页对象链分支步骤路径丢分支号 | `node render-all.mjs` 追加用例 | 已修：显示「步骤 2.1.2」，无「2.0.x」 |
| 4 | 对象页缺 `eng-fill`（第 1 轮唯一失败项） | `node render-all.mjs` | 已修：空态 `eng-fill,eng-scroll`；有数据 `eng-fill,eng-split,eng-scroll`；41/41 |
| 5 | 纯对象意图产出全 0 分假排序 | `node probe-object-only.mjs` | 已修：`top=[] total=0`；tag-shadow 10/10 |
| 6 | 坏库横幅 `error.file` 指向错文件 | `node probe-fixes.mjs` §2 | 部分修：老库 `exp-lib.json` 已对；manifest/分族文件坏仍指向 `exp-lib.json`（见缺陷 A） |
| 7 | `build-client --check` 预期错误甩栈 | `node probe-fixes.mjs` §3 | 已修：源片缺失/manifest 坏均 exit 1、stderr 单行、无栈 |
| 8 | 契约文档缺 0.36 增量 | `node probe-fixes.mjs` §4 | 已修：`ui/API.md` 有「0.36.0 增量」四条口径 |
| 9 | 新增测试未挂进套件 | 同上 + package.json | 已修：test 挂 4 个、test:ui 挂 2 个、test:kernel 挂 2 个 |

### 完整套检查

| 命令 | 结果 |
|---|---|
| `npm test` | EXIT=0；76 个测试文件、1043 条 ok、0 FAIL、0 个失败汇总 |
| `npm run test:ui` | EXIT=0；281 条 ok、0 FAIL（第 1 轮 266，+15 = graph-api 10 + objects-api 5） |
| `npm run test:tools` | EXIT=0；13 项通过 |
| `npm run test:blackbox` | EXIT=0；4 项通过 |
| `node tools/build-client.mjs --check` | EXIT=0；439738 字节、17 片、sha256 `bbf66b24…57a9fc` |
| `node blackbox-036.mjs` | 66 通过 / 0 失败（第 1 轮 65/66） |
| `node render-all.mjs` | 41 通过 / 0 失败（第 1 轮 37/38；12 tab 全 0 抛错；对象 fixture 全过） |

## 二、新增/残留缺陷

### A（一般，残留·同类未覆盖）`error.file` 在 manifest / 分族文件损坏时指向不存在的 `exp-lib.json`

- 现象：`GET /graph`（及经验页横幅）`storeError.file` 在
  - manifest.json 坏时 = `<dir>\exp-lib.json`（修复前是 `manifest.json`，反而正确）；
  - 分族 `.jsonl` 坏时 = `<dir>\exp-lib.json`（真实文件是 `library\<族>~<hash>.jsonl`）。
  横幅会显示「（exp-lib.json）」，排障被带偏；`message` 里仍含真实路径。
- 复现：
  1) 临时目录只写 `manifest.json` 内容 `{ 这不是 JSON`；
  2) `createLiveSource({dataDir}).hot().error.file` → `exp-lib.json`；
  3) 分族文件坏：`ensureDefaultTypes` + `engine.record` 后把 `library/*.jsonl` 改成坏行，同样得到 `exp-lib.json`。
  - 落地脚本：`_tmp/verify2/r2c3/probe-fixes.mjs`（2 个 FAIL 即此项）。
- 文件:行：`ui/live.js:289`（用 `engine.snapshot().file`）；`kernel/engine.js:296-298`（`file = manifest !== null ? manifestPath : singleFile`，`readManifest` 抛错时 `manifest` 为 null）。
- 建议：让 `engine.snapshot()` 显式返回 `corruptFile`（readManifest 抛错时把真实路径带出），`hot()` 优先用它；或从 `error.message` 的绝对路径解析。

### B（建议，新增边缘）纯对象意图的空影子说明与 queryTags 自相矛盾

- 现象：意图「PPT 文件」`queryTags.object=["PPT"]`、`top=[]`，但 `note` 仍是「意图里没有命中动作/主题/对象标签…」；召回页影子面板上方列出「对象 PPT」，下方说明说没命中对象标签。
- 复现：`node _tmp/verify2/r2c3/probe-object-only.mjs`；页面见 `client/40-recall-record.js:125`。
- 文件:行：`kernel/tag-rank.js:115`。
- 建议：空影子分支按「只有权重为 0 的面命中」区分文案，例如「对象标签命中但不计权重，标签影子排序为空」。

## 三、结论

- 第 1 轮 9 项修复中 8 项确认已修；第 1 轮唯一失败项（对象页 `eng-fill`）已修。
- 新增/残留 2 项：1 个一般（`error.file` 覆盖不全）、1 个建议（空影子文案）。
- 结论：**有缺陷**（非零新增缺陷；均不影响读写主流程）。
