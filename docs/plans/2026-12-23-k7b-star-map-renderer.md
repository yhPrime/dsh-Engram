# K7b 实施计划：星图 Canvas 渲染（K7 中段）

- 日期：2026-12-23；状态：已执行（K7b 星图渲染完成；验收见 `docs/operations/k7b-star-map-renderer-acceptance.md`）。起点 v5/main `89823b9`，654/654；最终 683/683。K7c DOM 面板/命令仍待办。
- 范围：ui-shell 内新增纯本地可测的星图场景构建+Canvas 2D 绘制：star-orbit 与 layers 3D 分层；颜色跟主题、形状表类型、默认不 fillText、六个前端开关真实生效、确定性 time 冻结。

## 1. 导出与 API

- 新文件 `packages/ui/ui-shell/src/star-map.js`，导出 `STAR_MAP_LAYOUTS, STAR_MAP_DEFAULTS, themeColor, buildStarMapScene, drawStarMap`；不引入 DOM/Node builtins。`drawStarMap(ctx, viewModel, options)` 返回 `{layout,width,height,nodes,edges,textDraws}`。
- scene: 主题颜色（同一 themeId hash 到 HSL 色相；节点/边/光晕/主题/脊线共用 themeId 的颜色，根节中性色）；shape 来自 viewModel（memory 八面体/经验立方体/技能二十面体/主题十二面体/根二十面体）；3D 顶点/边线框 + 投影。
- layouts: `star-orbit`（root 中心；每主题一个中心 + 三层同心轨道 ellipse；节点在对应层轨道上）；`layers`（三层玻璃平面 + 透视网格 + 主题竖脊/轨道带 + 3D 透视投影；memory 上/experience 中/skill 下；层间关系边向下连接）；未知 layout→STAR_MAP_INVALID。
- options: layout='orbit', width=960,height=640,time=0, labels=false, layers=true, relations=true, motion=true, breathing=true, stardust=true, selectedId?；快照 plain input；绑定宽度/高度/有限time校验。options 对应 manifest 的 ui.star-map.* 开关（调用方把 enabled 传入）。
- 真实开关语义：labels=false 全程不调用 ctx.fillText（节点/主题/层名/root/bottom notes）；relations=false 不画 actual edges（也不画轨道关系弧）；layers=false 不画玻璃平面/网格/竖脊/轨道环；motion=false 冻结相机 yaw/pitch 与多面体自转（time 无效）；breathing=false 冻结光晕呼吸；stardust=false 不画星尘。
- 确定性：相同 viewModel/options/time 产生同一 draw 指令序列；motion false + breathing false 时 time 改变不改变指令；stardust 由稳定 hash 生成；无随机数。

## 2. 测试与验收

- base: 场景 node/theme/edge 颜色 theme 一致；不同 theme 不同色；形状映射；orbit/layers 两种 scene 坐标差异；layers 真 3D（z、透视、projected screen）; 三个层与 theme spines；labels off no fillText and on includes; relations/layers/stardust/breathing/motion 每个开关 off 指令变化且不崩；未知 layout/非法 options。
- 独立对抗+红队：Canvas mock 指令日志验证；无 DOM/fs 依赖；prototype/特殊 theme；空图；深嵌套 getter 首读；时间/宽度/NaN；所有开关重放；`node:check`/全量/覆盖率/包边界。
- 不改契约方法；可能仅 ui-shell README/导出。K7c 再做其他面板与命令 API/本地 UI。
