# 0.36.7 四轮测试第 11 轮（模拟真实使用）报告

- 被测：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`（worktree，HEAD `b8ec942`，release: 0.36.7，版本 0.36.7）
- 只读：未 commit / push / 改库；`git status --porcelain` 0 条、`git diff --ignore-cr-at-eol --stat` 0 改动。
- 方式：迷你 React 运行时加载 worktree 的真实 `client.js`，fetch 走真实 `ui/shell.js` host 路由；真实库只用 `verify11/lib-real` 只读副本渲染（334 行 / 51 族 / 28 技能），小库为 4 族 / 12 条；对象与脏数据夹具由 `realuse-r11.mjs` 现场生成（3 对象 / 5 链 + 悬空族 / 重复族 / 缺 id / 族名带 `:` `/` 四类）。
- 脚本：`verify11/realuse-r11.mjs`（29 项）；`verify11/lib-*` 夹具；两轮运行结果一致。
- 结果：**29 项通过 / 0 项失败**；新增缺陷 0 条；观察 1 条（读屏列表 300 条上限，非本轮回归）。`node tools/build-client.mjs --check` 一致；`node ui/tests/graph-api.test.mjs` 12/12；`npm run test:ui` EXIT=0（全部子套件 0 failed）。

## 1. 复验项与关键输出

| 复验项 | 结果 | 关键输出 |
|---|---|---|
| 设置页开关默认关 | 通过 | `SETTINGS_SPEC.ui.graphObjects`（boolean、default=false、label=关系图对象层）；未保存过时 `/settings.ui={}`；设置页 checkbox `checked=false`，文本含「关」「默认关」 |
| 打开开关并保存 | 通过 | 点开关「开」→「关」状态联动；点「保存数据源」→ `/settings.ui.graphObjects=true`；再关保存可回 false |
| 打开对象层后对象/链节点渲染 | 通过（无浏览器画布） | 小库：请求 `GET /graph?objects=1`，节点 17→25（+3 对象 +5 链），`step` 边 6；真实库：415→424（+3 对象 +6 链），`step` 边 8；布局对象最小半径 702.5（真实库 719.4），族最大半径 391.1（397.9），链距父对象 ≤60 |
| 筛选「对象」 | 通过 | 点「对象」后 `data-active=true`，提示「已显示 3 / 25」，读屏列表只剩 3 个对象节点；0 console.error |
| 详情徽标显示「对象/链」 | 通过 | 对象节点徽标 `对象`、tone=brand；链节点徽标 `链`、tone=muted（`GRAPH_KIND_LABELS` 生效） |
| 搜索命中显示中文 kind | 通过 | 搜索「改标签」命中行「改标签系统 · 对象」，不再出现「· object」 |
| 读屏列表中文 | 通过 | 小库读屏列表读作「改标签系统（对象）」「链 1（链）」，不再出现「（object）/（chain）」 |
| 关闭后回族图 | 通过 | 保存 false 后只请求 `GET /graph`，节点列表回到 16 条（root 除外），无对象/链 |
| 12 tab 渲染无抛错 | 通过 | mock 12/12、小库 12/12、真实库副本 12/12；0 console.error；0 非预期 host 5xx（mock 的 `POST /type` 501 是示例数据已知限制） |
| 0.36.7 修复：悬空 step 边 | 通过 | 「跑校验」2 条经验全部退休后：族节点消失、悬空边 0、`step` 边 6→4，`graphInvariants` 全绿 |
| 0.36.7 修复：同链重复族去重 | 通过 | 一条链重复 3 次同一族 → 只画 1 条 `step` 边（target=family:写断言） |
| 0.36.7 修复：缺 id 脏行 | 通过 | 缺 id 的 objects.jsonl 行整条不画：0 对象 0 链、族图 17 节点不变、无 `object:`/`chain:#` 悬空 |
| 0.36.7 修复：布局族键用转义 id | 通过 | 族名 `A:B/C` → 节点 id `family:A%3AB%2FC`，2 条经验距族主星 <200（修前会落到原点）；图例「只看此族」命中 1 族 + 2 经验，提示「只看「A:B/C」 · 已显示 3 / 18」 |
| 对象层不改族图骨架 / 坏库 / 缺文件 | 通过 | 开/关时族与经验节点 id 集合一致；缺 `objects.jsonl` 0 对象；坏行对象层整层不出、族图仍 200 |
| 只读与收尾 | 通过 | 真实库 13,236 文件、副本 13,238 文件 hash 前后未变；worktree git 干净 |

## 2. 新增缺陷

无（0 条）。

## 3. 观察（未计缺陷）

### OBS-1（观察）真实库 424 节点时，读屏节点列表的 300 条上限把对象/链全截掉

- 复现：设置打开「关系图对象层」→ 关系图（真实库副本）→ 展开「关系图设置」→ 读屏列表 300 条（上限）里对象 0、链 0。小库 25 节点时列表能读到「（对象）/（链）」。
- 原因：读屏列表按节点数组顺序 `.filter(root).slice(0, 300)`；对象/链追加在节点数组末尾，而真实库 root/族/经验已占满 300 条。键盘方向键仍可循环到对象/链，搜索也能命中并选中，因此未按缺陷计。
- 位置：[client/70-graph.js:1205-1209](_tmp/wt-0361/client/70-graph.js#L1205-L1209)。
- 建议（若要收紧）：读屏列表优先保留结构节点（对象/链/族/技能），或只对经验截断。

沿用上轮观察（未变化）：上轮 OBS-1 对象层默认关时筛选「对象」仍常驻、点后清空关系图（0/17）；上轮 OBS-2 对象层打开时 Graph 首帧先请求 `GET /graph`，settings 到达后再请求 `GET /graph?objects=1`（本轮 12 tab 真实库日志可见两次请求）。

## 4. 口径与限制

- 无浏览器自动化环境（无 Playwright/jsdom），画布逐帧未截图；「外圈」证据来自纯函数 `layoutGraph` 坐标 + Graph 读屏节点列表 + `/graph` 接口返回，不是像素级读数。
- 真实库为 `verify11/lib-real` 只读副本（与 round 10 同一份 334 行数据），不触碰 `~/.exp`。
- mock 数据源的 `POST /type` 返回 501「示例数据不支持类型管理」是已知限制，不计 5xx。

## 5. 证据文件（本轮 agent-46 产出）

- `realuse-r11.mjs` / `realuse-r11.log` / `realuse-r11-run2.log`：29 项 × 2 次运行一致，EXIT=0
- `build-check.log`：client.js 与 17 个源片逐字节一致
- `graph-api.log`：12 项全绿
- `test-ui.log`：`npm run test:ui` 全部子套件 0 failed，EXIT=0
- `lib-small` / `lib-real` / `lib-badobj` / `lib-noobj` / `lib-missing-family` / `lib-dup-family` / `lib-no-id` / `lib-escaped-family`：夹具（前两组为 round 10 副本）

## 结论

零新增缺陷（0 条）：本轮指定清单（设置开关默认关、打开后对象/链外圈与「对象」筛选、对象/链中文徽标与搜索/读屏文案、关闭回族图、12 tab 无抛错）全部通过，0.36.7 的 D1/D2 与三项健壮性修复均已复验通过。1 条观察为既有 300 条读屏上限与真实库规模叠加的可达性限制，不影响渲染与数据安全。
