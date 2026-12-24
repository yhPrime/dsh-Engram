# K8c-12 默认轻载、真实滚动与星图探索化返工

> **2026-12-24 纠偏（K8c-13）**：用户指出本页所称星图仍是平面。复核确认本页当时的 `StarMapPanel` 只做屏幕空间椭圆/折线 + CSS 缩放，没有三维世界坐标、透视相机或视差；下文的“三层透视 glass plate”“三层轨道”等只是平面装饰，不能算 3D 或恢复旧版。本页的默认沉淀台、内部滚动与懒加载仍有效；现行星图见 [K8c-14](k8c14-legacy-star-sea-port.md)（其前的 K8c-13 重写也已被用户判定不是旧版风格，保留为备选分层/历史）。本页 `star-orbit.png`、`star-orbit-detail-dark.png`、`star-layers-dark.png` 为**过期外观**，仅保留历史。

- 触发：用户指出进入 Engram 不应直接启动星图（Canvas/动画有卡顿风险）、页面无法向下滚、且星图相较旧版过于简陋。
- 实现 `785b6a7`，测试 `842f39a`；全仓 **842/842**，client-shell 定向 **15/15**。真实 desktop 签收见下；工作树仅保留用户未跟踪 `docs/API key/`。

## 默认入口改为轻量沉淀台

- `EngramPage` 初始 tab 从 `star-map` 改为 `inbox`；只有用户点击“星图”时才挂载 `StarMapPanel` 与 Canvas，离开即卸载并取消 `requestAnimationFrame`。
- 隔离真实 Web 1440×1100 重载后实测：选中页签为沉淀台，`[data-engram-star-map]` 不存在，实际 View 请求只有 `?name=inbox`，未请求 star-map；原先约 16 万非透明 Canvas 像素的初始化开销不再发生。
- 单元回归：初始请求 inbox、初始无 Canvas/StarMapPanel、rAF 计数 0；点击星图后才出现。

## 修复滚动条与底部可达性

- 根因：旧版根容器有 `height:100%; max-height:100%; min-height:0; overflow:hidden` 并让 `.eng-content` 单独滚动；v5 直接让内容撑开 root，被宿主实际高度裁掉。
- `.engram-shell` 现为 `height:100%;max-height:100%;min-height:0;overflow:hidden;display:flex;flex-direction:column`；页头/页签固定，新增 `.engram-scroll {flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable}` 并带 token 细滚动条。
- 隔离真实 Web 实测：root 1100px，滚动区 clientHeight 846、scrollHeight 1569、overflow-y:auto；`scrollTop=0→723`，成功看到底部“添加证据来源 / 添加来源”；星图页自身也可在 846px 视口内滚到完整页脚。

## 星图表现与交互（仍用 `--dsw-alias-*` 主题）

- 背景：116 个确定性星尘、随呼吸/运动轻微变化的亮度与主题色高光，不再只是空白 canvas + 少量节点。
- 星轨：每个主题三层椭圆轨道，带双线边、轨道刻度粒子、聚集缩放；一主题居中，多主题环绕中心；主题核心增加多层光晕/环带/十二面体/核心亮点。
- 节点：按真实 `typeId` 区分八面体/立方体/二十面体，外圈柔光、环线、亮核、呼吸脉动；悬停/选中用对比描边与扩大光环，节点标题仅在 labels 打开时绘制。
- 关系：按主题着色、两段弯折路径分双层透明描边并带路径信标，不再只是直线。
- 分层：三层透视椭圆 “glass plate” 带填充、外环、内环、十二条透视辐线和层标签（仅 labels=true）；不同层节点用真实主题色，不再三圈单色线。
- 探索：新增 − / 100% / + 缩放（75%–170%），选中详情从画布下方移到画布右下毛玻璃浮层；悬停命中改光标；方向键在节点间循环、Enter/Space 选首节点、Esc 收起；命中测试按 zoom 反算。
- 图例：主题色 legend + 节点类型 legend（只列实际存在的 memory/experience/skill）+ 操作提示。
- 单元回归扩至 15：星尘数量、曲线多段线、zoom transform/坐标反算、悬停 cursor、初始懒挂载、滚动 CSS。

## 隔离真实 Web 证据（可公开，1440×1100）

- `assets/v5-ui-rework/landing-light.png` · 98,392 B · sha256 `1b9f974048176d6a92a509aa4267947087987c5935c20ff9726a2ddcc052bd93`：重载后默认沉淀台，无 Canvas，含滚动条。
- `landing-bottom.png` · 92,214 B · `88bc04cf75a6b0674b11e41340447fd9a3334d50bf9aba82fa5d0897b2062435`：滚到底部的经验证据表单与来源表单可见。
- `star-orbit.png` · 465,910 B · `94bb1c54b6f305564871d01c202f78439748cf98541ee4fb03e69879742e0e40`：点击星图后浅色多主题轨道，Canvas 130,321 个非透明像素（调小多主题聚集半径后的最终图）。
- `star-orbit-detail-dark.png` · 474,640 B · `13cd80d99db4b725a1ece0b58a7a5de9a57f4c51160fb25b55164a4dac67a960`：真实暗色、115% 缩放、方向键选中节点后的浮层详情。
- `star-layers-dark.png` · 297,194 B · `4a50a35867437308f84f64d44803ef3173c1afb46cf766e7b50374106bc1066f`：真实暗色分层布局。
- 测试夹具 12 节点/9 主题/8 关系（较真实库更密），故意验证多主题；一主题实际库会更疏。临时隔离根 `%TEMP%/engram-ui-rework-Zkha1O` 已停止服务、清理，未触碰真实数据/未提交密钥。原有 `assets/v5-ui` 与 `k8c11` 记录是更早外观的历史证据。

## 真实 desktop 签收（2026-12-23 深夜）

- 在已启用 v5 的真实 DeepSeek Harness desktop 窗口，以非系统后台 Ctrl+R 重新加载当前 adapter bundle，再从 Engram 入口打开。显示真实库的 18 条记忆、7 条经验待审候选（无测试数据注入、未审批）；重载后默认选中「沉淀台」，UIA 无 `知识星图` 图例/画布，截图亦无 Canvas。
- 滚动：真实根 bounds `[81,0,1762,1021]` 固定，页头/页签不动，内容纵坐标上移，右侧可见滚动条。连续下滚至最后一条候选 `External skill state path · candidate`（UIA y=839）；继续向下滚后该坐标不变，确认滚动已到容器底。真实库该页尾未出现隔离夹具中的经验/来源表单（原因未查、未改数据）；隔离夹具的表单底部可达性仍由 `landing-bottom.png` 作证。
- 星图：切到「星图」后 UIA 出现 `Image "知识星图，共 25 个节点、1 个主题。图例与选中节点详情提供文字替代。"` 与 `节点 25 · 主题 1 · 关系 0`；真实截图可见星尘、轨道层环、光晕节点和新版缩放控件。后台点「放大」一次后截图显示 `115%`，再「重置缩放」并切回沉淀台；最终窗口停在沉淀台顶部。真实库仅 1 个主题，多主题与暗色仍由隔离 Web 补足。
- 签收截图含账号、余额和会话标题，仅本机查看，不提交公开仓库；本轮只切换页签、滚动、缩放与重置，未提交任何审批或改写真实记忆。

## 未做与仍需确认

- 真实 desktop 已签收默认页、滚动和浅色星图/缩放；暗色与多主题视觉仍只有隔离 Web 证据。真实库页尾未出现隔离夹具表单，原因未查，未纳入本轮返工。
- 仍未移植旧版图谱的拖拽平移、小地图/聚焦动画、节点双击钻取、搜索过滤/高亮、全屏、截图导出等深交互；这轮明显补强了星图视觉与悬停/缩放/键盘探索，但不等同旧版全部图谱功能。
- 标签密集时仍可能重叠，真实 desktop 暗色轮次仍由隔离 Web 补足；其余旧缺口（`/engram show` 可见性等）未因本轮 UI 工作自动关闭。