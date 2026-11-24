# 0.36.6 四轮测试第 10 轮（模拟真实使用）报告

- 被测：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（worktree，HEAD `733c23e`，release: 0.36.6，版本 0.36.6）
- 只读：未 commit / push / 改库；`git status --porcelain` 0 条、`git diff --ignore-cr-at-eol --stat` 0 改动。
- 方式：迷你 React 运行时加载 worktree 的真实 `client.js`，fetch 走真实 `ui/shell.js` host 路由；真实库只用 `verify10/lib-real` 只读副本渲染（334 行 / 51 族 / 28 技能），小库为 4 族 / 12 条；对象夹具由 `verify10/make-fixtures.mjs` 生成（3 对象 / 5–6 链，含别名与已删除族）。
- 脚本：`verify10/realuse-r10.mjs`（24 项）；`verify10/probe-missing-family.mjs`（悬空边最小复现）；`verify10/make-fixtures.mjs`
- 结果：**24 项通过 / 0 项失败**；新增缺陷 2 条（均建议/低），1 条观察未计缺陷；`node tools/build-client.mjs --check` 一致；`npm run test:ui` EXIT=0（16 个子套件全部 0 failed）。

## 1. 复验项与关键输出

| 复验项 | 结果 | 关键输出 |
|---|---|---|
| 设置页 ui.graphObjects 存在且默认关 | 通过 | `SETTINGS_SPEC.ui` 有 `graphObjects`（boolean、default=false、label=关系图对象层）；未保存过时 `/settings.ui={}`；设置页 checkbox `checked=false`、文本「关 / 默认关」 |
| 打开开关 → 关系图请求 objects=1 | 通过 | 点开关后状态「开」；点「保存数据源」→ `/settings.ui.graphObjects=true`；Graph 请求序列 `GET /graph` → `GET /graph?objects=1` |
| 打开后渲染对象/链节点（外圈） | 通过（无浏览器画布） | 小库 `objects=3 / chain=5`，读屏节点列表出现 `改标签系统（object）`、`链 1（chain）`；真实库 415→424 节点（+3 对象 +6 链）；布局 `layoutGraph`：对象最小半径 702.5（真实库 719.4），族最大半径 391.1（397.9），链距父对象 ≤60 |
| 筛选「对象」可用 | 通过 | 点「对象」后按钮 `data-active=true`，提示「已显示 3 / 25」，读屏列表只剩 3 个 object；0 console.error |
| 关闭后回到族图 | 通过 | 保存 false 后只请求 `GET /graph`，节点数回到 17，读屏列表 16 个（root 除外），无 object/chain |
| 12 tab 渲染无抛错 | 通过 | mock 12/12、小库 12/12、真实库副本 12/12；0 console.error；0 非预期 host 5xx（mock 的 `POST /type` 501 是示例数据已知限制） |
| 对象层边界 | 通过 | 缺 `objects.jsonl` → 0 对象、族图 12 条不变；`objects.jsonl` 坏行 → 对象层整层不出、族图仍 200；族 id 解析不到（已删除族）不画边 |
| 对象层不改族图骨架 | 通过 | 关/开时族与经验节点 id 集合完全一致 |
| 只读与收尾 | 通过 | 真实库 13,236 文件 sha256 前后未变；副本 13,238 文件未变；worktree git 干净 |

## 2. 新增缺陷

### D1（建议 / 低）新增 kind（对象/链）没有中文文案映射：详情徽标显示「经验」，搜索行/读屏列表显示英文 object/chain

- 复现：设置打开「关系图对象层」→ 关系图 → 点「关系图设置」展开抽屉 → 在节点列表/画布点对象「改标签系统」→ 右侧详情徽标显示「经验」（应为「对象」）；点链节点同样显示「经验」。搜索框输入「改标签」→ 命中行「改标签系统 · object」；读屏节点列表读作「（object）」「（chain）」。键盘方向键循环也会经过对象/链节点。
- 影响：只影响文案/可访问性，不崩溃、不丢数据；新增 kind 落到旧的三元兜底分支。
- 位置：[client/70-graph.js:1230](_tmp/wt-0361/client/70-graph.js#L1230)（详情徽标映射；client.js:5547）、[client/70-graph.js:1145](_tmp/wt-0361/client/70-graph.js#L1145)（搜索命中 `· ${node.kind}`；client.js:5462）、[client/70-graph.js:1203-1208](_tmp/wt-0361/client/70-graph.js#L1203-L1208)（读屏列表 kind 兜底；client.js:5520）。
- 建议：kind→中文表补 `object: '对象'`、`chain: '链'`；详情徽标与 tone 分支同步补。

### D2（建议 / 低）对象链指向的族当前没有可见经验时，`/graph?objects=1` 返回悬空 step 边

- 复现（[verify10/probe-missing-family.mjs](_tmp/verify10/probe-missing-family.mjs)）：小库把「跑校验」的 2 条经验标 `retired_at`（`families.json` 里族 id 保留）→ `GET /graph?objects=1`：族节点按设计消失，但对象链仍生成 `step:chain:ob_small1#2->family:跑校验`、`step:chain:ob_small2#1->family:跑校验` 两条边，端点不存在。
- 影响：前端绘制对缺失端点直接 `continue`（[client/70-graph.js:675](_tmp/wt-0361/client/70-graph.js#L675)），不崩；但这根「链 → 族」连线静默消失，且违反 `/graph`「边两端必须存在」的既有不变量（`graph-api` 的 `assertGraphInvariants` 会红）。新用例只覆盖「族 id 解析不到」，没覆盖「解析得到但当前无可见行」。
- 位置：[ui/shell.js:981-983](_tmp/wt-0361/ui/shell.js#L981-L983)（`resolveFamilyRef` 命中后直接按族名建边，未确认 `families` 已有该节点）。
- 建议：建 step 边前加 `families.has(graphFamilyId(ref.name))` 判断。

## 3. 观察（未计缺陷）

- OBS-1：对象层默认关时，筛选「对象」仍常驻，点后关系图清空并提示「已显示 0 / 17」。与既有「族/经验/技能/套件」kind 筛选同构（无数据时同样为空），故按既有口径记为观察；若要收紧，可按 `graphObjects` 开关隐藏/禁用「对象」按钮。
- OBS-2：对象层打开时，Graph 首帧先请求 `GET /graph`（settings 未到时按关），settings 到达后再请求 `GET /graph?objects=1`；多一次请求，理论上会闪一下族图。属实现取舍，未计缺陷。

## 4. 口径与限制

- 无浏览器自动化环境（无 Playwright/jsdom），画布逐帧未截图；「外圈」证据来自纯函数 `layoutGraph` 坐标（对象 700+、链贴父对象）+ Graph 读屏节点列表 + `/graph` 接口返回，不是像素级读数。
- mock 数据源的 `POST /type` 返回 501「示例数据不支持类型管理」是已知限制，不计 5xx。

## 5. 证据文件

- `realuse-r10.mjs` / `realuse-r10.log` / `realuse-r10-run2.log`：24 项 × 3 次运行一致，EXIT=0
- `build-check.log`：client.js 与 17 个源片逐字节一致
- `test-ui.log`：`npm run test:ui` 16 个子套件全绿，EXIT=0
- `graph-api.log`：12 项全绿（含 0.36.6 新用例）
- `probe-missing-family.mjs`：D2 最小复现
- `make-fixtures.mjs` + `lib-small` / `lib-real`：对象夹具与真实库只读副本

## 结论

有缺陷（2 条，均建议/低）：本轮指定清单（设置项默认关、打开后对象/链外圈与「对象」筛选、关闭回族图、12 tab 渲染）全部通过；新增缺陷是新增 kind 的文案映射（D1）与对象链到「无可见经验族」的悬空 step 边（D2），都不影响页面渲染与数据安全。
