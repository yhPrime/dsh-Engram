# dsh-engram 0.36.0 · 健壮性轮报告（只读仓库，全部在 _tmp/verify/robustness 下）

- 环境：Windows / Node v24.22.0 / PowerShell 7；仓库 `C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`（HEAD e3dceae）
- 仓库状态：试验前后 `git status --porcelain` 均为空；`client.js` sha256 = `e0824241…8b136559` 两次一致（未改任何受版本控制文件）
- 证据目录：`C:\Users\yh\WorkDeepSeek\插件\_tmp\verify\robustness\`
  - `t1-build-client.ps1` / `t1-log.txt` / `t1-result.json`：构建脚本失败路径
  - `live-probe.mjs` / `live-probe.log` / `probe-report.json`：live 数据源 + /graph + /objects
  - `copy/`：client/ + tools/build-client.mjs + client.js 的副本（当前停在 T1-2 的「改一字符」状态，供复现）
  - `tmp/`：6 个临时 live 库（空/A2 不存在/B 坏 JSON/C 坏对象库/D 特殊族名/D2 百分号）、`home/`：隔离的 DSH_HOME
- 所有命令都在仓库根目录跑，脚本从仓库外部读取模块（不写仓库）。

## 一、测试 1：`tools/build-client.mjs --check` 的失败路径

| 输入 | 退出码 | 输出（关键行） |
| --- | --- | --- |
| 副本基线（与仓库一致） | 0 | `一致：client.js 与 client/ 源片逐字节相同（439508 字节，17 个源片，sha256 e0824241…）` |
| 删掉 `client/55-families.js` | 1 | `Error: 源片缺失：client/55-families.js` + 未捕获异常栈 |
| `client/30-overview.js` 第 3 行改 1 个字符（`recent`→`recenT`） | 1 | `不一致：client.js 与 client/ 源片拼接结果不同` / `第一处差异：第 1372 行第 18 列（字节 101563，0x54）上下文："…const recenT = useLoad…"` / `当前文件该字节：0x74` |

- 期望行号 1372 = manifest 里 30-overview 起始行 1371 + 源片第 3 行偏移 - 2，实测一致；字节/列/上下文都对。
- 删源片时的「源片缺失」是抛错导致的进程级未捕获异常（退出码仍为 1），不是 main 捕获后打印的一行错误（见缺陷 3）。

## 二、测试 2/3/4：live 数据源指向临时目录

### 每种输入的 HTTP 状态 / 返回形状 / 是否 5xx

| 用例 | 请求 | 状态 | 返回形状（data 顶层键） | 5xx |
| --- | --- | --- | --- | --- |
| A 空目录 | GET /graph | 200 | `{notice, storeError, nodes(1), edges(0), total, truncated, byKind, summary, updatedAt}`，storeError=null | 否 |
| A 空目录 | GET /objects | 200 | `{available:true, total:0, objects:[]}` | 否 |
| A2 dataDir 不存在 | GET /graph | 200 | 同 A，storeError=null；且不会创建该目录 | 否 |
| A2 dataDir 不存在 | GET /objects | 200 | `{available:true, total:0, objects:[]}` | 否 |
| B exp-lib.json 坏 JSON | GET /graph | 200（约 309 ms，来自坏文件读重试 10×20ms） | `{…, storeError:{code:"store-unreadable", message:"经验库读取失败（文件可能正被写入）：Expected double-quoted property name…", file:"…\b-bad-json\manifest.json"}}` | 否 |
| B 同上 | GET /objects | 200 | `{available:true, total:0, objects:[]}`（对象库与经验库解耦） | 否 |
| C objects.jsonl 第 2 行半截 | GET /objects | 200（约 5 ms） | `{available:false, total:0, objects:[], error:"对象库损坏：objects.jsonl 第 2 行不是合法对象"}` | 否 |
| D 族名含冒号+斜杠 | GET /graph | 200 | `{notice, storeError:null, nodes(6), edges(5), total:3, truncated:false, byKind, summary, updatedAt}` | 否 |
| D2 族名含百分号 | GET /graph | 200 | nodes(3)，族节点 1 个 | 否 |
| D3 `?scope=summary&limit=1` | GET /graph | 200 | nodes(4) edges(3) total=3 truncated=true summary.families=2 byKind.family=2 | 否 |

坏行处理的实际行为（C）：`kernel/objects.js:54-80` 的设计是**报错而不是跳过**——第一行合法记录也不会返回（total=0），整表 `available:false` + 行号 error，HTTP 仍是 200。
客户端 `client/80-objects.js:11-17` 会把 `data.error` 渲染成「对象数据读不到：…」，不会白屏。

### 测试 3：族名转义

族名 `构建: 提交/推送` → 节点 id `family:构建%3A 提交%2F推送`（与 `ui/shell.js:811-816` 的规则一致：`%`→`%25`、`:`→`%3A`、`/`→`%2F`）。
- 节点 id 尾部不再含裸 `:` / `/`；`label` 保留原族名；
- 6 个节点 / 5 条边，**悬空边 0 条**（每条 edge 的 source/target 都在 nodes 里）；
- 族计数 2（两条同族经验），经验节点回填的 `family` 是原族名；
- `JSON.parse` 成功，无 NaN/循环引用。
- 补测 `覆盖率 100% 的族` → `family:覆盖率 100%25 的族`，node id 无重复。

### 测试 4：summary.families 与 byKind.family 一致

| 用例 | summary.families | byKind.family | 实测族节点数 |
| --- | --- | --- | --- |
| A 空库 | 0 | 0 | 0 |
| A2 目录不存在 | 0 | 0 | 0 |
| B 坏库 | 0 | 0 | 0 |
| D 特殊族名 | 2 | 2 | 2 |
| D2 百分号族名 | 1 | 1 | 1 |
| D3 summary 截断 | 2 | 2 | 2 |

全部一致；summary 截断只裁经验节点（experiences 仍是全量 3、truncated=true），族骨架与计数不裁。

## 三、缺陷清单

### 缺陷 1（一般）坏库横幅把文件指成 manifest.json，实际坏的是 exp-lib.json
- 现象：legacy 单文件布局下 `exp-lib.json` 解析失败时，`GET /graph` 的 `data.storeError.file` 是 `<dataDir>\manifest.json`（磁盘上根本没有这个文件）；界面横幅会显示错的文件路径，排障会被带偏。
- 复现：`_tmp/verify/robustness/tmp/b-bad-json/exp-lib.json` 写坏 → 在仓库根 `node ..\_tmp\verify\robustness\live-probe.mjs`，看 B 用例 `storeError.file`。
- 文件:行：`ui/live.js:214`（`file` 恒为 `path.join(dataDir,'manifest.json')`）+ `ui/live.js:285-288`（`hot()` 的 catch 把这个 `file` 塞进 error）；对照 `kernel/engine.js:285`（snapshot 在无 manifest 时返回 `exp-lib.json`，本来是对的）。
- 建议修法：`hot()` 的 error 里 `file` 改成 `engine.snapshot().file`（或让内核异常统一携带真实路径），`code/message` 不动。

### 缺陷 2（建议）坏 JSON 文案「文件可能正被写入」+ 不含文件名
- 现象：`readJsonFile` 重试 10 次（约 200 ms）后仍抛「经验库读取失败（文件可能正被写入）：<parse error>」；对永久性坏文件这是错误猜测，消息里也没有文件名（只有 label「经验库」），叠加缺陷 1 后用户拿不到能直接去修的文件。
- 复现：同上 B 用例，看 `storeError.message`。
- 文件:行：`kernel/shard-store.js:154-175`（文案在 171 行；`readJsonFile(file, label)` 有 `file` 却没拼进消息）。
- 建议修法：消息改成 `经验库文件解析失败（已重试 10 次）：${file}：${parseError}`；仅在重试过程中（未耗尽）保留「可能正被写入」。

### 缺陷 3（建议）`--check` 的「源片缺失」以未捕获异常栈退出
- 现象：删掉一个源片后，stderr 是 ~10 行 Node 栈（`Error: 源片缺失：client/55-families.js at assemble … Node.js v24.22.0`），不是一行可读错误；退出码 1 正确，但 CI/日志可读性差，且 `main()` 里后续逻辑（如 manifest.lines 提示）全部跳过。
- 复现：`_tmp/verify/robustness/copy` 下删 `client/55-families.js` → `node tools/build-client.mjs --check`（见 `t1-log.txt` 的 T1-1）。
- 文件:行：`tools/build-client.mjs:58`（throw）+ `:158`（`process.exitCode = main(...)`，main 无 try/catch）。
- 建议修法：`main` 包 `try { … } catch (error) { console.error(String(error.message || error)); return 1 }`；需要栈时再加 `--stack`/`DEBUG`。

## 四、通过项

1. 仓库基线 `--check` 通过（439508 字节、17 片、sha256 一致），副本同样通过。
2. 删源片 → 报「源片缺失：client/55-families.js」且退出码 1（对象正确，仅输出形态见缺陷 3）。
3. 改 1 个字节 → 报第一处差异（行 1372 / 列 18 / 字节 101563 / 0x 与上下文），退出码 1，定位精确。
4. 空目录：/graph 200 且只有 root 节点、storeError=null；/objects 200 available=true total=0；不创建任何文件。
5. dataDir 不存在：/graph、/objects 均 200，不报错、不建目录。
6. exp-lib.json 坏 JSON：/graph 200 + `storeError{code:store-unreadable,message,file}`，**不 5xx**、不白屏；约 309 ms 内返回（无挂起）。
7. objects.jsonl 半截坏行：/objects 200 + `available:false` + 带行号的 error，**不 5xx**；首行合法记录也不返回（既定「报错不跳过」口径），前端有错误态文案。
8. 族名含 `:` 与 `/`：id 正确转义（`%3A`/`%2F`），label 保真，边不悬空，JSON 可解析。
9. 族名含 `%`：`%25` 转义正确，节点 id 无重复。
10. `summary.families === byKind.family`（6 个用例，含 summary 截断分支）全部成立。
11. 全程仓库 `git status` 干净，未改任何受版本控制文件。
