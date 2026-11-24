# dsh-Engram 0.36.0 第 4 轮 · 白盒复验（目标 HEAD `86c46f0`）

- 目标版本：`86c46f0e789470d55d428dd7fea659b247117fde`（任务指定 HEAD）
- 仓库：`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev`（只读；本会话未写仓库，脚本/日志全在 `_tmp/verify4/wb4/`）
- 权威验证副本：`_tmp/verify4/wb4/target86c46f0/`（`git cat-file` 按 blob 原字节导出 509 个 tracked 文件；`ui/shell.js` 的 `git hash-object` = `8acb5224…` = `86c46f0:ui/shell.js`）
- 结论：**三条白盒命令全绿；第 3 轮两条白盒缺陷复验通过；零新增缺陷（另 1 条建议级观察，见 ②）。**

## 环境警告：仓库在验证期间被并发会话持续改动

- 开始前后工作树已有 4 个未提交文件（0.37 P0 WIP：`kernel/skills.js`、`kernel/tools.js`、`kernel/tests/hint-cache.test.mjs`、1 个计划书）。
- 运行期间 HEAD 连续前移：`86c46f0` → `510ce81` → `27443c4` → `3777e22`；`kernel/skills.js` 于 00:04:57 被改写、`shard-store.js`/`store.js`/`tag-rank.js` 等陆续出现改动。
- 因此「在仓库里跑」的那次 `npm test` 不可用：跑到第 29 个文件/301 项时在 `skill-tools` 第 5 项前以 EXIT=1 中断，日志里没有任何 FAIL 断言输出；同一文件随后单独复跑 **16/16、EXIT=0**。判定为并发改动/长任务被打断，不记为缺陷。
- 另注：`git archive` 在 `core.autocrlf=true` 下把文本转成 CRLF，会让 `client-build.test` 的 `stripHeader` 误红（2 项失败），所以权威副本改用 blob 原字节导出（LF 与仓库一致）。

## ① 复验项与关键输出

### 1. 三条白盒命令（86c46f0 精确副本）

| 命令 | 结果 | 关键输出 |
|---|---|---|
| `npm run test:ui` | **EXIT=0** | 283/283，24 个文件；`graph-api` 11/11 |
| `node tools/build-client.mjs --check` | **EXIT=0** | 「一致：client.js 与 client/ 源片逐字节相同（440783 字节，17 个源片，sha256 c7d3f154…）」 |
| `npm test` | **EXIT=0** | 1004/1004，104 个文件，0 失败 |

仓库内对照（并发改动前完成）：`test:ui` 283/283 EXIT=0；`build --check` EXIT=0；`npm test` 中断如上。

### 2. 第 3 轮缺陷 1：重复边断言对 root/derived 重复无效 —— 已修且回归用例有效

- 用例存在：`ui/tests/graph-api.test.mjs:168-177`「顶层独立技能只挂一条根边（root/derived 去重回归）」，fixture 为 `skills:[{id:'solo', path:'solo', derivedFrom:[]}]`。
- 基线：`11 passed, 0 failed`，该用例 `ok`。
- 变异：在临时副本删除 `ui/shell.js:949` 的守卫 ` && !rootLinked.has(\`skill:${id}\`)` 后重跑 → **`10 passed, 1 failed`、EXIT=1**，失败信息：`顶层独立技能应只有一条根边，实际 2`（`graph-api.test.mjs:174`）。
- 结论：用例真的在守这条守卫；去掉守卫必红。

### 3. 第 3 轮缺陷 2：label 边口径 —— 已修，不误报重复

- 新口径：`ui/tests/graph-api.test.mjs:122-134`——非 label 边按 `source|target` 唯一；label 边按 `source|target|label` 唯一。
- 构造两条经验（`family:'共享族'`）共享两个标签 `['共享标签甲','共享标签乙']` → `/graph` 出 **2 条 label 边，端点同为 `exp:e1`→`exp:e2`，label 各一**；`assertGraphInvariants` 通过；同一数据用旧口径 `source|target|kind` 必然冲突（探针内已断言 `new Set(oldKeys).size < oldKeys.length`，证明用例能区分新旧口径）。
- 结果：`12 passed, 0 failed`（11 条原有 + 1 条新增），EXIT=0；在精确 target 副本复跑同样 12/12。

### 4. 第 3 轮其余缺陷（代码已修；无回归用例，见 ②）

| 缺陷 | 证据 |
|---|---|
| 健壮性：族名含 `:`/`/` 时「只看此族」把经验全滤掉 | `client/70-graph.js:3` `graphFamilyIdOf` 与服务端 `ui/shell.js:811` `graphFamilyId` 同转义顺序（`%` → `:` → `/`），`:77` 用它比较；实测 `研发/测试:甲%` 两侧均产出 `family:研发%2F测试%3A甲%25` |
| 模拟真实使用：对象页 `aborted` 未标红 | `client/80-objects.js:43` `branch.result === 'aborted' ? h(Badge, { tone: 'bad' }, '放弃收工')` |
| 模拟真实使用：别名只显示裸 `fm_` id | `client/80-objects.js:35`「由旧族合并而来（已并入「${step.family}」）」 |
| 模拟真实使用：族名可点、左列补时间 | `client/80-objects.js:31-32` 可点按钮 + `client/90-console.js:229` 接 `onOpenFamily` 跳经验页；`:49` `fmtTime(chain.at)` |
| 白盒：影子提示按面区分 | `kernel/tag-rank.js:117-120` `zeroFacets` 区分对象/质量面文案 |

## ② 新增缺陷

**无阻断/一般缺陷。** 附 1 条建议级观察（不计为缺陷）：

- **[建议] 第 3 轮 3 个前端修复点没有回归用例**：全测试目录 grep 不到 `放弃收工` / `graphFamilyId` / 质量面提示断言；把 `client/70-graph.js:77` 变异回旧写法 `` `family:${node.family}` `` 后，`ui/tests/graph.test.mjs` 30/30、`ui/tests/client.test.mjs` 40/40 仍绿。复现：上述变异 + 跑这两个文件。建议补 client 渲染/静态断言，否则同类回归不会被任何测试发现。

## ③ 结论

**零新增缺陷**（1 条建议级观察）。三条白盒命令在 86c46f0 精确副本上全绿；第 3 轮两条白盒缺陷（重复边断言口径、label 边口径）复验通过，回归用例在去掉 `rootLinked` 守卫时会变红。

## 产物

- `_tmp/verify4/wb4/target86c46f0/`：86c46f0 精确副本（509 文件）
- `_tmp/verify4/wb4/50-target-three.log`：三条命令完整日志
- `_tmp/verify4/wb4/21-graph-api-mutated.log`：去掉 rootLinked 守卫后的红
- `_tmp/verify4/wb4/60-label-probe-target.log`：共享双标签 12/12
- `_tmp/verify4/wb4/61-mut-family-filter-graph.log`、`62-mut-family-filter-client.log`：无回归用例的变异证据
- `_tmp/verify4/wb4/10-three-checks.log`：仓库内那次被并发改动打断的运行（仅供追溯）
