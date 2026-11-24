# 0.36.4 四轮测试第 9 轮（模拟真实使用）报告

- 被测：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（worktree，HEAD `ebbb7c7`，release: 0.36.4）
- 只读：未 commit / push / 改库；`git status --porcelain` 0 条、`git diff --ignore-cr-at-eol` 0 改动。
- 方式：迷你 React 运行时加载 worktree 的真实 `client.js`，fetch 走真实 `ui/shell.js` host 路由；真实库只用 `verify9/lib-real` 快照副本渲染（渲染后逐字节未变）。
- 脚本：`verify9/realuse-r9.mjs`（76 项）、`verify9/probe-dupstate.mjs`（小夹具）、`verify9/probe-realdup.mjs`（真实库规模副本）
- 结果：**76 项通过 / 0 项失败**；新增缺陷 1 条（建议/低，0.36.4 修复残留）。

## 1. 复验项与关键输出

| 复验项 | 结果 | 关键输出 |
|---|---|---|
| 12 tab（mock 一轮） | 通过 | 12/12 渲染；overview 1147 字…settings 441 字；`/state visible=12 skills=5 cold=2 source=mock`；0 console.error |
| 12 tab（真实库一轮） | 通过 | 12/12 渲染；图 17143 字、经验 7879 字、使用 14202 字；`/state visible=332 skills=28 cold=0`；0 console.error |
| 经验详情无对象面提示 | 通过 | 真实库 12 条带 context 采样 × 3 个禁用文案 0 命中；196 条缺动作面只提示「缺动作/任务：再补一个动作标签」；104 条有动作面 0 提示；1 条含对象面旧词的经验归「其他已用标签」；合成对象面旧词也不提示对象面；页面级 3 条（含对象面旧词行）同样 0 命中 |
| 记录页标签选择器只有动作/主题/质量 | 通过 | 记录页标签组=动作/任务、主题/场景、质量/异常（live 另有「其他已用标签」兜底桶）；新建标签面下拉=动作/任务/主题/场景/质量/异常；点选→选中→移除正常；`/tag-registry` 的 facets/labels/groups 均无 object |
| 对象页 aborted/别名/时间/族名可点/已删除族不可点 | 通过 | `GET /objects` steps=开发 > 开发(别名) > (族已删除)；aborted 徽标=放弃收工(bad)；别名=「已并入开发」；时间=2026-11-19 20:34；族名按钮 3 个、点击回调「开发」；已删除族 0 按钮（独立夹具同样只有灰字） |
| #types 落族页 | 通过 | `#types` → 活动导航「分类·族」、hash=`#families`；`#types?type=ty_legacy` → hash=`#families?type=ty_legacy`；对象页族名点击落点经验页 family 筛选真实收窄（22 条） |
| 0.36.4 修复：manifest 类型 id 重复也算坏库 | 通过（信号部分） | `engine.snapshot()` corrupt=true + file=manifest.json + parseError 带重复 id；`/state` 200 + `storeError{code:store-unreadable, file:manifest.json}` + notice 指向 manifest.json；`/experiences`、`/graph` 同口径报坏库；`POST /record` 500「类型 id 重复」；概览/经验页横幅说明原因、不整页报错、0 console.error |
| 0.36.3 回归：坏库信号收口 | 通过 | 6 个坏库（null/array/number/experiences 非数组/types 非数组/类型 id 重复）`/state` 均带 storeError 且 file=exp-lib.json；检索态 `/experiences?query=` 均 200 + rows=[] + storeError；`exp-lib.json=null` 迁移抛「顶层是 null」且不生成 manifest.json |
| 坏库下 12 tab | 通过 | 12/12 渲染、无「页面渲染出错」、概览/经验页给出坏库原因、0 console.error |
| 只读与收尾 | 通过 | 真实库副本 13234 文件 sha256 `f90a06f928eea627…` 前后未变；真实库（跳过 .git/.cache/.locks）同 sha 未变；worktree `git status --porcelain` 0 条、忽略行尾差异 0 内容改动 |

## 2. 新增缺陷

### D1（建议 / 低）坏 manifest（types 重复 id）时 `/state` 的 totals/types 与「已按空库显示」自相矛盾（0.36.4 修复残留）

0.36.4 已把「manifest 类型 id 重复」识别为坏库：`/state` 有 `storeError`、`file` 指向 `manifest.json`、notice 非空（本轮要求的部分**已满足**）。残留问题是同一响应里**数据面仍按 manifest 缓存报**：

- 复现（`verify9/probe-realdup.mjs`，真实库快照副本只读复制后往 `manifest.types` 追加同 id 副本）：
  - 正常：`visible=332`、`types=4`
  - 坏库：`/state` 200，`storeError=store-unreadable`（file=manifest.json），notice「…类型 id 重复（ty_action）；**已按空库显示**。」
  - 同一响应：`totals={all:332, visible:332, types:5}`；`types=["ty_action:330","ty_action(副本):330","ty_6ddea024:1","ty_b75e7b97:1","ty_other:0"]`，count 合计 **662 > visible 332**；
  - 同库 `/experiences` → 200 + storeError + **total=0**；`/graph` → 200 + storeError。
  - 小夹具同样（`verify9/probe-dupstate.mjs`）：`totals.visible=1/types=3`，概览渲染文本同时出现「可见经验 1 条」与「…已按空库显示。」（`verify9/r9-dup-manifest-texts.txt`）。
- 影响：概览一边说「读不了、已按空库显示」，一边展示 332 条经验与 5 个类型（重复 id 各 330，合计 662 > 332），与列表/关系图的 0 条口径相反，用户容易误判库还在。数据未丢（buckets 完好，写路径安全拒绝），故建议级。
- 根因：
  - `kernel/engine.js:288-303`：重复 id 命中后只置 `corrupt/parseError`，`manifest` 仍原样返回；
  - `ui/live.js:243-256`：`corrupt=true` 时仍把 `snapshot.manifest` 交给外壳（同时给 `error`）；
  - `ui/shell.js:361-368`：`buildState` 只要 `manifest.stats` 是对象就走 manifest 快路径，产出 totals/types，不因 `read.error` 降级；
  - `ui/data-source.js:445-463`：`typesOfManifest` 按 `manifest.types` 逐条映射，重复 id 各生成一行且拿同一份 cluster count。
- 建议修法（二选一）：`buildState` 在 `read.error` 非空时跳过 manifest 快路径（回到空库 totals，与 notice 一致）；或 `live.read()` 在 `corrupt=true` 时不再返回 `manifest`；若要保留类型名做提示，`typesOfManifest` 至少按 id 去重。
- 备注：本轮黑盒复验 `verify9/r9-report.md` 的 D1 是同一问题（真实库规模同证），两条可合并为一条。

## 3. 口径说明（非缺陷）

- 记录页 live 轮多一个「其他已用标签」桶（7 个词表外标签），是兜底桶，不是第四个面；三个面仍是动作/主题/质量。
- 坏库下 `/pending` 仍回 500（概览「待判定」卡片显示服务端原因），沿用第 6/7/8 轮口径；页面不崩。

## 4. 证据文件

- `realuse-r9.mjs` / `realuse-r9.log`：主脚本 76 项全绿（两次运行一致，EXIT=0）
- `r9-mock-texts.txt` / `r9-live-texts.txt`：mock / 真实库两轮 12 tab 可见文本
- `r9-dup-manifest-texts.txt`：坏 manifest 下概览/经验页渲染文本（KPI 与 notice 并存）
- `probe-dupstate.mjs`、`probe-realdup.mjs` / `probe-realdup.log`：修复残留的最小与真实规模复现

## 结论

有缺陷（1 条，建议/低）：本轮指定清单全部通过；新增缺陷是 0.36.4「manifest 类型 id 重复」修复的残留（信号已到位，数据面未降级）。
