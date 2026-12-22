# K7b 验收记录：星图 Canvas 渲染（K7 中段）

- 日期：2026-12-23。起点 `89823b9`（K7a 完成，654/654）；计划 `d7ba6d7`；基线 `3ac7396`；修复 `04e46bb`；对抗/边界 `842ee79`；本文档随后提交。
- 状态：**K7b 完成；K7 仍继续（v5-ui 未 done）**。已完成纯 Canvas 星图渲染；其他工作面的 DOM 面板、本地 UI 外壳与命令 API 仍未做（K7c）；K8 适配器也待做。未安装、未推送、未发版。

## 1. 交付

- `packages/ui/ui-shell/src/star-map.js` 纯本地可测渲染器：`buildStarMapScene(viewModel, options)`、`drawStarMap(ctx, viewModel, options)`、`themeColor(themeId)`、`STAR_MAP_LAYOUTS`、`STAR_MAP_DEFAULTS`、`StarMapRenderError`；已从 ui-shell 导出。零 import（无 Node builtin、无 DOM 全局、无 timer/random）。
- 两种布局：`orbit`（root 中心、每个主题中心与 3 层同心轨道）；`layers`（memory/experience/skill 三层、真实 3D 坐标 x/y/z、透视相机 yaw/pitch、三层玻璃板 + 投影网格 + 主题色竖脊 + 节点 z 偏移，屏幕投影可复算）。
- 多面体线框：octahedron 6V/12E、cube 8V/12E、icosahedron 12V/30E、dodecahedron 20V/30E；未知 shape 与 sphere 用可见圆形线框（fill+stroke），主题为 dodecahedron、root 为 icosahedron。顶点/边由几何实时计算。
- 颜色跟主题：themeColor(themeId) 稳定 hash→HSL(hue+sat/l等)；同一主题的节点、源主题边、光晕、主题多面体与脊柱同色；root 中性色；不按类型着色（类型仅 shape）。
- 默认不绘字：labels=false 全流程零 `fillText`；labels=true 才画主题名/root 名/节点标题/三层名（layers 布局）/底注。selectedId 只加亮匹配节点光晕，不写 canvas 文字。
- 六开关真实：relations=false 无实际边/箭头；layers=false 无轨道椭圆（orbit）或无玻璃板/网格/脊（layers），节点/主题/边保留；stardust=false 无星尘；breathing=false 光晕不脉冲；motion=false 冻结相机 yaw/pitch、轨道相位与多面体自转（breathing 也没有时 time 变化不改变整个绘制命令流）。默认 labels=false，其余默认 true。
- 入口 viewModel 用 structuredClone 首读快照（嵌套 getter 只读一次，第一读值贯穿；不可克隆/抛错→STAR_MAP_INVALID）。options plain spread 首读 + 严格白名单/类型/范围。
- ctx 按 options 校验必需原语（始终 beginPath/moveTo/lineTo/stroke/fill/arc；labels→fillText；orbit+layers→ellipse；layers 布局→closePath）；clearRect/save/restore/fillRect 可缺省。drawStarMap 返回 `{layout,width,height,nodes,edges,themes,textDraws}`，其中 edges 是 scene 总边数而非 relations 开启时的绘制数。

## 2. 测试与覆盖率

- 全仓 **683/683 pass**（K7a 654 → 683，新增 29 = 基础 star-map 4、对抗 19、K7b 包边界 6）。
- ui-shell 包内 46/46；star-map 基础 4/4。对抗对 764BEEF9… 的最终源码复验 19/19；k7b 包边界 6/6；红队独立探针多轮再验（244 项+复验 58 项）无新回归。
- 覆盖率：`star-map.js` 100% 行 / 92.92% 分支 / 100% 函数；`ui-shell.js` 100% / 98.70%；全仓 94.77% 行 / 92.53% 分支。
- 对抗覆盖：几何 V/E/度数、主题/边/光晕/脊柱颜色一致、orbit 椭圆落点、layers 透视重建误差<1e-9、2^6 开关×2 布局=128 次重放、labels off 零 fillText、stardust 数量 28..90 按面积、时间冻结、空/缺主题/缺端点/重复/原型键 themeId/大图、ctx 必需方法、getter 首读、真实 npm pack 7 文件与解包 smoke。

## 3. 缺陷与修复

- **cube 0 边**（lead 自检发现）：cube 阈值误用 `dist2<1.01`；改 `dist2≈4` 后 8V/12E/deg3。红队独立重建确认；其余几何均正确。
- **viewModel 嵌套 getter 多次读取**（对抗确认）：同一节点 shape 第一次 octahedron 后续 icosahedron，造成 shape 与 radius/颜色不一致。入口 `structuredClone` 深快照后所有嵌套 getter 只读一次；不可克隆（Proxy/function/symbol/抛 getter）→ STAR_MAP_INVALID。
- 同时修对抗观察：分层箭头原来按屏幕 y 会误伤同层边，改按 `e.toLayer > e.fromLayer`；sphere/未知 shape 原只有 halo，补可见圆线框；ctx 所需方法按 options 校验→统一 STAR_MAP_INVALID；themeColor 加 sat/l 派生降低碰撞。
- 对抗测试最初 [DEFECT] 已改 [REGRESSION]；红队在最终哈希 764BEEF9 复验无新回归，另一次复验确认了 structuredClone/箭头/sphere/ctx/themeColor 全部修复。

## 4. 观察与未做

- **未做**：知识树/沉淀台/技能管理/运行轨迹/控制台的实际 DOM/HTML 面板与交互、命令 API（复核/启停/设开关等写操作）、本地 UI 外壳、Client Adapter contribution 挂载、DSH 实机 UI、有 canvas element/RAF/resize 的宿主循环仍属 K7c/K8。当前是纯函数渲染器。
- 观察：themeColor 的 360×sat×light 组合对 5000 个合成主题仍有少量碰撞（只保证同主题同色，不保证全局唯一）；symbol 键 options 被 spread 忽略；selectedId 只 trim 非空校验；layers=false 的 layers 布局仍要求 closePath（偏严，README 说明按布局要求）；ctx path 绘制后留在最后的节点线框（下一绘制从 beginPath 开始）；motion 与 breathing 独立，motion 关+breathing 开会随时间呼吸；relations=false 返回 edges 仍为 scene 总边数；不完整主题/缺 endpooint 的 DTO 有 fallback（不属正常 View API）。
- Modern Web Guidance：查阅了本地指南的 Canvas 触摸与 `prefers-reduced-motion` 相关条目；纯渲染器不含 DOM 焦点/媒体查询，本轮未据此改代码。K7c/K8 宿主层应为 Canvas 配键盘可达入口，并把 motion 默认与 `prefers-reduced-motion` 联动（渲染器已有 motion 开关）。
