# 0.36.8 四轮测试第 12 轮（模拟真实使用）报告

- 被测：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（worktree，HEAD `11fcf1f`，release: 0.36.8，版本 0.36.8）
- 只读：未 commit / push / 改库；`git status --porcelain` 0 条、`git diff --ignore-cr-at-eol --stat` 0 改动；`lib-real` / `lib-live` 前后 sha256 不变。
- 方式：迷你 React 运行时加载 worktree 的真实 `client.js`，fetch 走真实 `ui/shell.js` host 路由；真实库只用只读副本渲染：
  - `lib-real`：上轮起沿用的**一致快照**（334 行 / 51 族 / 28 技能，manifest schema 4 / family-flat）；
  - `lib-live`：本轮 04:0x 从 `~/.exp` 只读复制的**当前真实库快照**（manifest 已被运行中的旧 host 写成 schema 2，见缺陷 D2）。
- 脚本：`verify12/realuse-r12.mjs`（36 项）；`verify12/r12-probe-flat-write.mjs`、`r12-probe-repro.mjs`（缺陷复现）；`verify12/r12-probe-live.mjs`、`r12-probe-detail-row.mjs`（诊断）。
- 结果：**36 项通过 / 0 项失败 / 2 条实测发现**；**新增缺陷 2 条（均严重）**；`node tools/build-client.mjs --check` 一致；`npm test` EXIT=0（1406 行输出全部 0 failed）；`npm run test:ui` EXIT=0；`ui/tests/graph-api.test.mjs` 12/12；`kernel/tests/engine-manifest.test.mjs` 16/16。

## 1. 复验项与关键输出

| 复验项 | 结果 | 关键输出 |
|---|---|---|
| 设置页 `ui.graphObjects` 存在且默认关 | 通过 | `SETTINGS_SPEC.ui` 有 `graphObjects`（boolean、default=false、label=关系图对象层）；未保存过时 `/settings.ui={}`；checkbox `checked=false`，文本含「关」「默认关」 |
| 打开开关并保存 → 落盘 | 通过 | 点开关「开」→「关」状态联动；`POST /settings` 后 `ui.graphObjects=true`；再关保存回 false；`Graph` 请求 `GET /graph` → `GET /graph?objects=1` |
| 打开后对象/链节点渲染 | 通过（无浏览器画布） | 小库：17→25 节点（+3 对象 +5 链），`step` 边 6；真实库副本：415→424 节点（+3 对象 +6 链）；对象最小半径 702.5（真实库 719.4），族最大半径 391.1（397.9），链距父对象 ≤60；布局两次结果完全一致 |
| 筛选「对象」 | 通过 | 点后 `data-active=true`，提示「已显示 3 / 25」，读屏列表只剩 3 个对象节点；0 console.error |
| 详情/搜索/读屏中文 kind | 通过 | 对象徽标「对象」/tone=brand，链徽标「链」/tone=muted；搜索「改标签」命中行「改标签系统 · 对象」；读屏列表「（对象）」「（链）」，无「（object）/（chain）」 |
| 关闭后回到族图 | 通过 | 只请求 `GET /graph`，节点列表回到 16 条（root 除外），无对象/链 |
| **经验详情无对象面提示** | 通过 | `ex_eefe937fc750` 详情：缺面提示只有「缺动作/任务：再补一个动作标签…」；新标签面下拉只有「动作/任务、主题/场景、质量/异常」；对象面旧标签「插件」落「其他已用标签」，详情无「对象面」字样 |
| 0.36.7 修复：悬空 step 边 | 通过 | 「跑校验」2 条经验全部退休后：族节点消失、悬空边 0、`step` 边 6→4，`graphInvariants` 全绿 |
| 0.36.7 修复：同链重复族去重 | 通过 | 一条链重复 3 次同一族 → 只画 1 条 `step` 边（target=family:写断言） |
| 0.36.7 修复：缺 id 脏行 | 通过 | 缺 id 的 objects.jsonl 行整条不画：0 对象 0 链、族图 17 节点不变、无 `object:`/`chain:#` 悬空 |
| 0.36.7 修复：布局族键转义 | 通过 | 族名 `A:B/C` → 节点 id `family:A%3AB%2FC`，2 条经验距族 <200；图例「只看此族」命中 1 族 + 2 经验，提示「只看「A:B/C」 · 已显示 3 / 18」 |
| **0.36.8 修复：exp-lib.json 被目录占用** | 通过 | `exp-lib.json` 建成目录：`/state` 200 + `storeError`「经验库路径被占用（不是普通文件）：…exp-lib.json」、`exists=true`、`totals.all=0`、`notice` 含「经验库文件读不了」；`/experiences` 200 空行 + `storeError`（EISDIR，file 指向 exp-lib.json） |
| 坏库下 12 tab | 通过 | 12/12 渲染、无「页面渲染出错」、0 console.error；经验页横幅含「经验数据读取失败」 |
| 12 tab（mock 一轮） | 通过 | 12/12；0 console.error；0 非预期 host 5xx（mock 的 `POST /type` 501 是示例数据已知限制） |
| 12 tab（真实库副本，对象层关） | 通过 | 12/12；0 console.error；0 host 500 |
| 12 tab（真实库副本，对象层开） | 通过 | 12/12；`GET /graph` → `GET /graph?objects=1` 各一次；424 节点照常渲染；0 console.error |
| 12 tab（当前真实库快照） | 通过 | 12/12 渲染不抛错；但经验/族/图均为 0 条（缺陷 D2 的表现，见下） |
| 只读与收尾 | 通过 | `lib-real` 13,238 文件、`lib-live` 13,236 文件 hash 前后未变；worktree git 干净 |

## 2. 新增缺陷

### D1（严重）flat 布局下同族跨 typeId 写入：同一族文件被两组互相覆盖，丢行且 manifest 给同一文件登记两个 typeId

- 复现：`node _tmp/verify12/r12-probe-flat-write.mjs diff-type`（在 `lib-real` 的副本上走 `engine.record`，`typeName=测试`）。
  - 写前：334 行 / 51 桶 / 0 重复文件。
  - 写后：`statsAll=335`、`buckets=52`，`library/未分族~644130c9.jsonl` 同时登记 `ty_action/未分族（count=166）` 与 `ty_78a579cd/未分族（count=1）`；文件实际只剩 **1 行**，磁盘总行数 **334→169**。
  - 对照：`r12-probe-flat-write.mjs same-type`（同 typeName）→ 335 行 / 51 桶 / 无重复，正常。
- 触发面：任何「同一族里已有不同 typeId 的行」的 flat 库；普通 `exp_record` 不给 type（落 `ty_other`）就算。未分族有 166 行跨多类型，一次普通记录可丢上百行。
- 原因：
  - `groupRecordsByFamily` 按 `(typeId, family)` 分组（[kernel/shard-store.js:2758-2772](_tmp/wt-0361/kernel/shard-store.js#L2758-L2772)）；
  - flat 的 `familyRelPath` 只按族名生成文件、忽略 typeId（[kernel/shard-store.js:2737-2742](_tmp/wt-0361/kernel/shard-store.js#L2737-L2742)）；
  - `writeFamilyShards` 逐组 flush、把同 rel 的两份文本都压进 `pendingWritesFull`，后写覆盖前写；manifest 同时收录两组（[kernel/shard-store.js:2814-2831](_tmp/wt-0361/kernel/shard-store.js#L2814-L2831)）。
- 影响：静默丢行；随后读会因「同文件两个桶」抛错或触发 D2。真实库 2026-11-20 03:45 的那次 `exp_record`（usage.jsonl 可见）正是此形态，`校验~20feecea.jsonl` 从 3422B/1 行被覆盖成 1 行。
- 建议：flat 布局的分组键改为 `family`（filename 与 entries 都按族唯一），或写前把同族各行按文件合并成一次写；manifest 不得出现重复 rel。

### D2（严重）flat 布局的读自愈认不出 `library/*.jsonl`：把 manifest 重建成空 schema 2，整库静默 0 条

- 复现：
  1. `node _tmp/verify12/r12-probe-repro.mjs write`：在 `lib-real` 副本上记一条同族不同 type 的经验（写后 manifest schema 4 / stats 335 / 52 桶，族文件被覆盖）；
  2. `node _tmp/verify12/r12-probe-repro.mjs read`（新进程）：`readHot rows=334` → manifest 变成 `{schema:2, stats.all:0, buckets:0}`；`/state totals.all=0` 且 **无 storeError**，`/experiences` 0 行。
- 当前真实库已是这个状态：`lib-live`（`~/.exp` 只读快照）`/state totals.all=0`、`/graph` 0 经验；磁盘 `library/` 仍有 51 个族文件、**334 行**，`library/_index.json total=335`（其中 1 行在 D1 写入时被覆盖丢失）。
- 原因：
  - `readManifest` 发现 manifest 与磁盘不符 → `rebuildManifest`；family 分支要求 `hasShardFiles(dataDir)` 为真（[kernel/store.js:466](_tmp/wt-0361/kernel/store.js#L466)）；
  - 但 `hasShardFiles` 只把 `library/<子目录>` 当证据，flat 布局的 `library/*.jsonl` 全被跳过（[kernel/shard-store.js:629-653](_tmp/wt-0361/kernel/shard-store.js#L629-L653)，跳过点 643-647）→ 落入 legacy 分支；
  - legacy 分支只扫 `buckets/`（空）→ `buildManifest` 不带 layout、默认 `schema=2`、stats 0（[kernel/store.js:648-668](_tmp/wt-0361/kernel/store.js#L648-L668)、[kernel/shard-store.js:1165-1201](_tmp/wt-0361/kernel/shard-store.js#L1165-L1201)）→ 整库不可见；
  - 之后 `isFlatLayout` 只认 `manifest.layout==='family-flat'`（[kernel/shard-store.js:2699-2703](_tmp/wt-0361/kernel/shard-store.js#L2699-L2703)），`resolveLayout` 在 manifest 无 layout 时只数子目录 `_index.json`（[kernel/shard-store.js:3219-3262](_tmp/wt-0361/kernel/shard-store.js#L3219-L3262)），读路径没有兜底（[kernel/store.js:735-737](_tmp/wt-0361/kernel/store.js#L735-L737)）→ 永远 0 条，且不报坏库。
- 影响：真实用户打开控制台看到「经验 0 条」，召回/提示段同样 0，没有任何错误提示。此时再记一条经验会按 0 行重建 manifest（1 桶/1 行），磁盘上 334 行成为孤儿；本轮验证第二次写仍保留 51 个族文件、334 行，但控制台只可见 2 条。
- 交叉确认：本轮健壮性子报告（`verify12/verify12-robustness.log` 的 C4/C5/C7/C9）独立复现同一读路径问题；`verify12/repro-d1-write-loss.mjs` 与 D1 同因。
- 建议：`hasShardFiles` 把 flat 布局的 `library/*.jsonl` 也算「有分片」；`resolveLayout` 在 manifest 无 layout 时认 `library/_index.json` / 根层族文件为 flat；重建时保留/推导 `layout: 'family-flat'` 与 schema 4；读不到时至少按坏库报 `storeError`，不能静默 0。

## 3. 观察（未计缺陷）

- **OBS-1（沿用上轮）**：真实库 424 节点时，读屏节点列表 `slice(0, 300)` 把追加在末尾的对象/链全截掉（本轮仍 0 对象 0 链）；键盘方向键与搜索仍可达，未计缺陷。位置 [client/70-graph.js:1205-1209](_tmp/wt-0361/client/70-graph.js#L1205-L1209)。
- **OBS-2**：坏库（exp-lib.json 是目录）时，`/state` 文案是「经验库路径被占用（不是普通文件）」，`/experiences` `/graph` 是「经验库读取失败（已重试 10 次…）：EISDIR」；两者都带 `storeError` 且页面有横幅，属同一异常的不同层文案，未计缺陷。
- **OBS-3（沿用）**：对象层默认关时，筛选「对象」仍常驻为死按钮（点后 0/17），与既有 kind 筛选同构，未计缺陷。

## 4. 口径与限制

- 无浏览器自动化环境（无 Playwright/jsdom），画布逐帧未截图；「外圈」证据来自纯函数 `layoutGraph` 坐标 + Graph 读屏节点列表 + `/graph` 接口返回，不是像素级读数。
- `lib-real` 是与 round 10/11 同一份 334 行一致快照；`lib-live` 是当前 `~/.exp` 的只读复制，用于暴露 D2。当前 `~/.exp` 正被运行中的 host 使用，本轮未对其做前后 hash（读取时点前后 manifest/_index hash 与复制时一致，未改动）。
- 本轮 D1/D2 是**内核问题**，不影响第 1 节 UI 清单的结论；0.36.8 的 exp-lib 目录占用修复本身通过。

## 5. 证据文件（本轮 agent-50 产出）

- `verify12/realuse-r12.mjs` / `realuse-r12.log`：36 项通过 / 0 失败 / 2 条实测发现，EXIT=0
- `verify12/r12-probe-flat-write.mjs` / `r12-probe-flat-write.log`：D1 最小复现（对照组 + 复现组 + 读后 + 降级库再写）
- `verify12/r12-probe-repro.mjs` / `r12-probe-repro.log`：D2 两进程复现（写 → 新进程读 → manifest 空 schema 2）
- `verify12/r12-probe-live.mjs` / `r12-probe-live.log`：当前真实库快照 vs 上轮一致快照读数
- `verify12/r12-probe-detail-row.mjs` / `r12-probe-detail-row.log`：详情面分组取行诊断
- `verify12/r12-build-check.log`、`r12-npm-test.log`、`r12-test-ui.log`、`r12-engine-manifest.log`：构建一致 + 测试全绿
- `verify12/lib-real` / `lib-live` / `lib-small` / `lib-badlib`：只读副本与坏库夹具

## 结论

**有缺陷（2 条，均严重）**：本轮指定清单（12 tab mock/真实库各一轮、对象层开关默认关/打开后对象链与「对象」筛选、详情-搜索-读屏中文 kind、关闭回族图、经验详情无对象面提示）**全部通过**；0.36.8 的 exp-lib 目录占用修复也通过。新发现两条内核缺陷：flat 布局同族跨 typeId 写入覆盖丢行（D1），以及 flat 布局读自愈把 manifest 重建为空 schema 2 导致整库静默 0 条（D2）；当前真实库已处于 D2 状态（控制台 0 / 磁盘 334 行），建议优先修复 D2 的布局识别并在修复前避免对真实库做写入。
