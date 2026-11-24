# 0.36.3 四轮测试第 8 轮（模拟真实使用）报告

- 被测：`C:\Users\yh\WorkDeepSeek\插件\_tmp\wt-0361`，branch `release/0.36.1`，HEAD `0788a9d`（release: 0.36.3）
- 方式：迷你 React 运行时加载 worktree 的真实 `client.js`，fetch 走真实 `ui/shell.js` host 路由；真实库只用 `verify8/lib-real` 副本渲染
- 脚本：`verify8/realuse-r8.mjs`（71 项）、`verify8/probe8-badlib.mjs`、`verify8/probe8-taggroups.mjs`
- 结果：`71 项通过 / 0 项失败 / 0 条实测发现`；`npm run test:ui` EXIT=0（各子套件 0 failed）

## 复验项与关键输出

| 复验项 | 结果 | 关键输出 |
|---|---|---|
| 12 tab（mock 一轮） | 通过 | 12/12 渲染；overview 1147 字…settings 441 字；`/state visible=12 skills=5 cold=2 source=mock`；0 console.error |
| 12 tab（真实库一轮） | 通过 | 12/12 渲染；图 17143 字、经验 7879 字、使用 14177 字；`/state visible=332 skills=28`；0 console.error |
| 经验详情不出现「对象/项目类型」「再补一个对象标签」 | 通过 | 真实库 12 条带 context 采样 × 3 个禁用文案 0 命中；196 条缺动作面只提示「缺动作/任务：再补一个动作标签」；104 条有动作面 0 提示；1 条含对象面旧词的经验归「其他已用标签」；合成对象面旧词也不提示对象面；页面级 3 条（含对象面旧词行）同样 0 命中 |
| 记录页标签选择器只有动作/主题/质量 | 通过 | 记录页标签组=动作/任务、主题/场景、质量/异常（live 另有「其他已用标签」兜底桶 7 个词表外标签，非对象面）；新建标签面下拉=动作/任务/主题/场景/质量/异常；点选→选中→移除正常；`/tag-registry` 的 facets/labels/groups 均无 object |
| 对象页 aborted/别名/时间/族名可点/已删除族不可点 | 通过 | `GET /objects` steps=开发 > 开发(别名) > (族已删除)；aborted 徽标=放弃收工(bad)；别名=「已并入开发」；时间=2026-11-19 20:34；族名按钮 3 个、点击回调「开发」；已删除族 0 按钮 |
| #types 落族页 | 通过 | `#types` → 活动导航「分类·族」、hash=`#families`；`#types?type=ty_legacy` → hash=`#families?type=ty_legacy`；对象页族名点击落点经验页 family 筛选真实收窄（22 条） |
| 0.36.3 坏库信号收口 | 通过 | 6 个坏库（null/array/number/experiences 非数组/types 非数组/类型 id 重复）`/state` 均带 storeError 且 file=exp-lib.json；检索态 `/experiences?query=` 均 200 + rows=[] + storeError；`exp-lib.json=null` 迁移抛「顶层是 null」且不生成 manifest.json |
| 坏库下 12 tab | 通过 | 12/12 渲染、无「页面渲染出错」、概览/经验页给出坏库原因、0 console.error |
| 只读与收尾 | 通过 | 真实库副本 13234 文件 sha256 `6dd22a6f88e14a50…` 前后未变；真实库（跳过 .git/.cache/.locks）同 sha 未变；worktree `git status --porcelain` 0 条、`git diff --ignore-cr-at-eol` 0 改动 |

## 观察（未计缺陷）

- 坏库下 `GET /pending` 仍回 500（`ui/shell.js` /pending 未做降级），概览「待判定」区会多一条红条，展示服务端「经验库结构损坏：…」原因；页面不崩，且顶部已有坏库 notice。属「错误横幅」设计路径，本轮清单未要求，未记缺陷。
- 记录页 live 轮多一个「其他已用标签」桶（`其它动作/失败/执行/整理/分析/部署/配置`），是词表外标签兜底，不是第四个面；三个面仍是动作/主题/质量。
- 坏库下 `POST /type` 也回 500（经验页词表读取失败横幅按设计展示原因），与 r7 口径一致。

## 结论

零新增缺陷。
