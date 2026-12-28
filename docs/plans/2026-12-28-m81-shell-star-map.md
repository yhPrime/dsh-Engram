# M8.1 外壳与星图统一优化计划书

> 状态：**待授权实施（计划书定稿 2026-12-28）**。本轮仅整理计划书与完成只读预检、改动前备份；**未改任何产品代码或测试、未做 Git 提交、未安装/重启/推送、未触碰真实经验库**。
>
> 依据：用户 2026-12-28 两条批注（截图四条 + 星图展开后四项）、[M8 UI 整体改版方案（修订版）](2026-12-27-m8-ui-redesign-revision.md)、[项目信息](../../项目信息.md) 的长期开发纪律（全功能开关／纠错健壮性／完整报错反馈／可插拔 UI／管理流程三关）。
>
> **证据口径**：行号基于当前工作树 `v5/main` `packages/adapters/dsh-engram/client.js`（5629 行）静态核对，只作定位，会随提交移动；基线测试为本机实测。真机视觉签收另行授权与留证。

---

## 1. 背景与用户反馈台账

用户本次共提出 8 条具体意见，统一按「一套间距、尺寸、对齐与交互规则」整体优化，不拆成零散补丁。

| # | 用户原话要点 | 归属 | 当前根因（路径:行号） |
|---|---|---|---|
| F1 | 布局控制要跟随侧栏 | 外壳导航 | 布局切换按钮固定在 `.engram-hero-actions`（`client.js:5563-5565`），与菜单不在同一容器 |
| F2 | 去掉右侧布局 | 外壳导航 | `NAV_POSITIONS = ['top','left','right']`（`client.js:622`），CSS 有 `[data-engram-nav-position="right"]` 规则（`client.js:611-654` 区段） |
| F3 | 星图入口对齐菜单 | 外壳导航 | 星图按钮固定在 `.engram-topline > .engram-star-slot`（`client.js:5559-5560`），不随菜单移动 |
| F4 | Engram 头部单行置顶 | 外壳导航 | `.engram-hero` 为纵向堆叠（`client.js:12-15、67-73、102-106、120-125`），徽标／标题／副标题分三行，占位过高 |
| F5 | 星图点开后按钮混乱、点击无效 | 星图交互 | 同时存在「原位星图按钮」与「左箭头关闭」两套入口（`client.js:3845`）；关闭坐标 `closeStyle` 用全局 `getBoundingClientRect` 减弹层原点（`client.js:3823-3825`）；`StarOverlayHud` 按钮组无分组与禁用原因（`client.js:3716-3770`） |
| F6 | 铺满整个软件而非控制台 | 星图范围 | `engramPlugin.apply` 把 `EngramStarOverlay` 注册到宿主 `shell.overlay`（`client.js:5585`），天然覆盖整个 DSH；`starViewportRect()` 回退到 `window.innerWidth/innerHeight`（`client.js:1782`） |
| F7 | 节点全都挤在一起、很丑 | 星图密度 | `layoutGraph(data)`（`client.js:1320`）只保证大致入画，无节点最小间距约束；高密度未联动现有 LOD 聚合 |
| F8 | 画面非常糊 | 星图清晰度 | 打开动画对 `.engram-star-stage` 做非等比 `scale(sx, sy)` 拉伸位图（`client.js:3797-3799、3826-3829`）；`atomSpriteFor` 缓存键（`client.js:2470-2471`）与 `vignetteFor` 缓存键（`client.js:2510-2511`）均**不含 DPR**，DPR 变化后继续复用低分辨率离屏画布 |

**边界**：本轮只改 `packages/adapters/dsh-engram/client.js` 这个真实客户端外壳（星图实际渲染路径为该文件内的 `legacy-v0.61.1-port`，不是 `packages/ui/ui-shell/src/star-map.js` 的纯函数渲染器）；不动内核、数据库、真实经验库、功能开关语义、DSH 配置，不安装、不重启、不推送。

---

## 2. 统一优化后的目标形态

### 2.1 头部与导航

- **头部单行置顶**：徽标 + `Engram` 标题 + 副标题排成一行，刷新按钮右对齐；压缩上边距与头部高度；窄容器允许自然换行，不横向溢出；沿用现有 `--eng-*` token，不引入裸 px 间距（现有视觉测试有「无裸 px 间距」断言）。
- **导航只保留两位置**：`top`（顶部横栏）与 `left`（左侧窄栏）。删除右侧按钮、图标（`position-right`）与 CSS。旧偏好若为 `right`：安全回退到 `top`，保留 `expanded` 状态，并通过现有 `navNotice` 明确提示，不静默覆写原存储值。
- **布局控制跟随菜单**：
  - 顶部模式：星图入口、工作台菜单、布局切换组成同一工具带；刷新仍留在头部右侧（按批注 F1「这三个」理解为不搬走刷新）。
  - 左侧模式：星图入口置于侧栏顶部，布局切换置于侧栏底部，随整个侧栏滚动与伸缩。
- **星图入口仍为独立按钮**：不混入 `role="tablist"`，避免破坏键盘方向键与页签语义；继续受 `ui.star-map` 开关门控，保留禁用原因、`aria-describedby`、打开后焦点恢复与关闭返回原位置。
- **不新增重复开关**：复用 `ui.nav.mode` 与 `ui.star-map`；若引入新的视觉行为开关，必须同步注册进 `feature-switch-hub` 并登记中文名（长期开发纪律第 1、4 条）。

### 2.2 星图弹层

- **范围限定在控制台**：`EngramStarOverlay` 从 `shell.overlay` 迁入 `EngramPage` 返回的 `.engram-shell` 内部，弹层 `position: absolute; inset: 0`，只铺满忆痕控制台；DSH 左侧栏、顶栏与其他区域不被遮盖。
- **随控制台尺寸适配**：`ResizeObserver` 监听 `.engram-shell`，重算画布尺寸与相机适配；tooltip、点击命中、关闭入口全部使用控制台局部坐标，不再混合窗口坐标与控制台坐标。
- **单一明确关闭入口**：移除叠加在原位星图按钮上的第二个关闭按钮（`client.js:3845`），只保留 HUD 中一个带明确文案/图标与 `aria-label="关闭星图"` 的关闭按钮；ESC 与点击关闭行为一致。
- **HUD 按钮分组**：布局（orbit/layers）、缩放（缩小／百分比复位／放大）、显示开关（6 项）分三组排列，按钮点击后必须有真实状态变化；开关被禁用或命令失败时显示可查询原因（纪律第 2、3 条）。
- **`inert` 不连带星图**：弹层迁入 `.engram-shell` 后，只对控制台内背景内容设置 `inert` / `aria-hidden`（如 `.engram-topline`、`.engram-nav`、`.engram-scroll`），**禁止把弹层自身或 `.engram-shell` 根节点一起 `inert` 掉**；弹层内焦点循环仍生效，ESC 与焦点恢复继续可用。
- **清晰度**：取消对画布位图的非等比 `scale` 拉伸动画（改为只做透明度/位移或仅对容器做等比过渡）；`atomSpriteFor` 与 `vignetteFor` 缓存键加入 `dpr`，DPR 变化时失效重建；主画布按 `devicePixelRatio` 设置物理像素并 `setTransform(dpr,0,0,dpr,0,0)`。
- **密度与可读性**：默认视图增加密度感知——主题分环、节点最小间距约束、视野自动适配与现有 LOD 聚合协同；高密度时优先保证节点可分辨、点击可命中，而非把所有点硬塞进画面。

---

## 3. 精确实施清单（路径:行号）

| 阶段 | 目标 | 文件:行号 | 具体动作 |
|---|---|---|---|
| S1 | 头部单行置顶 | `client.js:11-15、67-73、102-106、120-125、5558-5565` | `.engram-hero` 实为 row+wrap（:12/:68/:124）；三行来自 **:5562 首子 div 内的块级元素**，须改该内层为 inline 排列；刷新右对齐；压缩 `margin-bottom` 与 `padding`；窄容器 `@media` 允许换行不溢出 |
| S2 | 删除右侧布局 | `client.js:622、139-142、614、5449、5468、5564` | `NAV_POSITIONS` 收紧为 `['top','left']`；右侧 CSS 实际在 **:139、:140、:142（:139 与 left 共用，须拆分删除 right 分支）与图标 position-right :614**；`normalizeNavPrefs` 对旧 `right` 做安全降级并给出 notice，保留 `expanded`；移除右侧按钮/图标/CSS；`onNavKeyDown` 方向键统一垂直判定 |
| S3 | 布局控制与星图入口随菜单 | `client.js:5559-5560、5564、5568-5573` | 顶部：星图入口 + 菜单 + 布局切换同带；左侧：星图入口进 `.engram-nav` 顶部、布局切换进 `.engram-nav` 底部；保留 `entryRef` 与焦点恢复链路 |
| S4 | 弹层迁入控制台 | `client.js:5585`、`5556`、`3772-3848`、`1782`、`1580-1595` | 删除 `shell.overlay` 注册，改由 `EngramPage` 在 `.engram-shell` 内条件渲染；`starViewportRect` 改为控制台 `.engram-shell` 矩形并保留安全回退；`starSpreadStart/starSpreadTransform` 改为控制台局部坐标；背景元素加 `inert`，弹层豁免 |
| S5 | 统一关闭与 HUD | `client.js:3716-3770、3842-3847` | 删除 `data-engram-star-close` 第二入口（:3845）；HUD 已有 role=group 三组（:3722 layout、:3723 zoom、:3728 flags），保留并补齐：唯一明确关闭按钮（现 dismiss 在 :3762）、禁用与失败原因可见（现仅 :3764 覆盖 flags） |
| S6 | 清晰度与密度 | `client.js:2470-2471、2510-2511、1320、2669、3035、3797-3799、3826-3829` | 缓存键含 `dpr`；动画不拉伸位图；`layoutGraph` 增节点最小间距与主题分环；`fitCamera`/LOD 按密度协同；主画布物理像素与 CSS 尺寸分离 |
| S7 | 契约测试同步 | 见 §4 清单 | 将旧「三位置／星图固定头部／shell.overlay 全局层」断言改为新契约，新增回归断言 |
| S8 | 使用说明 | `packages/adapters/dsh-engram/README.md` | 更新导航两位置、星图入口与控制台内弹层说明 |

---

## 4. 验证合约（可测试断言）

**VC-NAV（导航与头部）**

1. `NAV_POSITIONS` 恰为 `['top','left']`；页面与 CSS 中无 `data-engram-nav-option="right"` 或 `[data-engram-nav-position="right"]` 残留。
2. 旧 `engram:ui.nav` 中 `position:'right'` 读取后回退 `top`、`expanded` 不变、产生明确 `notice`，且原始值不被静默覆写。
3. 顶部模式：星图入口、菜单、布局切换在同一工具带；左侧模式：星图入口在侧栏顶部、布局切换在侧栏底部；两种模式均不刷新数据、不丢编辑状态。
4. 星图入口始终在 `tablist` 之外，键盘方向键/Home/End 与 `aria-orientation` 行为不变。
5. 头部单行：徽标、标题、副标题位于同一行且靠近顶部；窄容器下无横向溢出。

**VC-STAR（星图弹层）**

6. `engramPlugin.apply` 不再注册 `shell.overlay`；星图弹层是 `.engram-shell` 的子节点，覆盖范围等于控制台矩形，不等于窗口矩形。
7. 控制台尺寸变化时，画布、相机适配、tooltip、点击命中、关闭按钮同步使用局部坐标；点击节点可选中并显示详情，按钮点击有真实状态变化。
8. 弹层打开时仅背景内容 `inert`/`aria-hidden`，弹层自身可交互；ESC 关闭、焦点返回星图入口；关闭入口唯一。
9. 打开/关闭动画不拉伸画布位图；DPR 变化后 `atomSpriteFor` 与 `vignetteFor` 缓存失效重建，画布物理像素随 DPR 提升。
10. 密度三档回归（少量节点 / 200 节点 / 1200 节点）：节点间保持最小间距，无重叠堆挤，LOD 聚合生效且不显著掉帧。

---

## 5. 受影响测试与文档清单

| 文件 | 需改的旧假设（行号） | 新断言方向 |
|---|---|---|
| `test/m8-nav.test.js` | `:1` 注释三位置；`:173`、`:242`、`:266-269`、`:300-301`、`:417`、`:433-434`、`:501-503`、`:538-547`、`:562-563`、`:611-612`、`:656`、`:672`、`:679` | 两位置；旧 `right` 降级；星图与布局控制随菜单；头部单行；移除右侧 CSS/文案断言 |
| `test/m8-star-map.test.js` | `:1` 注释 `shell.overlay`；`:147`、`:223-243`、`:277-285`、`:364`、`:394`、`:428` | 控制台内弹层；注册数 3→2；唯一关闭入口；局部坐标；DPR/点击/密度回归 |
| `test/client-shell.test.js` | `:41`、`:44`、`:398` | 槽位清单由 `['main','shell.overlay','sidebar.panellist']` 改为 `['main','sidebar.panellist']`；overlay 从页面树取 |
| `test/m8-shell-registry.test.js` | `:413`、`:433` | 去 `right` 位置循环；保留方向键跨组断言 |
| `test/m8-visual-system.test.js` | `:287`、`:304` | 星图渲染入口改为 `EngramPage` 内部弹层 |
| `test/m8-home-overview.test.js` | 若有 `shell.overlay` 注册数/topline 假设 | 同步新契约 |
| `packages/adapters/dsh-engram/README.md` | 导航说明 | 两位置、入口与弹层范围 |

---

## 6. 基线实测与预检发现

| 检查项 | 结果 | 说明 |
|---|---|---|
| 工作树 | `v5/main` ahead 2；仅 2 个冻结未跟踪（`docs/API key/`、`docs/operations/k8c17-v3-disposition.md`） | 无已跟踪改动，不与并发会话冲突；上述两个未跟踪永不提交 |
| 改动前备份 | 已落 `备份/2026-12-28/engram-shell-star-unified/`（含 `client.js`、`README.md`、`m8-nav.test.js`、`m8-star-map.test.js`） | 工作区内独立目录，不进源文件目录 |
| 导航 + 星图基线 | `node --test m8-nav.test.js m8-star-map.test.js` → **33/33 通过** | 说明旧测试接受的是「全局弹层 + 三位置」旧行为，必须同步改契约，不能只改样式让测试假绿 |
| 适配器全量基线 | `npm test --prefix packages/adapters/dsh-engram` → **187 pass / 101 fail / 3 cancelled**（291 总计；日志 `dsh-engram/_tmp/m81/adapter-baseline.log`） | 典型失败 `db.setAuthorizer is not a function`、`embeddingConfig` 抛 `TypeError` 而非 `EmbeddingLocalError`；这是**实施前既有的本地环境/依赖基线问题**，与本轮改动无关。实施阶段须先核清其根因并在验收时区分既有失败与本轮回归，不得把既有失败算作本轮通过，也不得据此误判新改动 |

---

## 7. 实施流程与提交纪律

1. **计划关**：本计划书即精确指令清单；实施前由轻量子代理只读核对目标文件符号与行号仍成立（纪律第 5 条执行关）。
2. **实施**：按 S1→S6 落地客户端，S7→S8 同步测试与 README；触及时同步更新相关函数说明文档（纪律「代码与复用」）。
3. **验证**：依次跑 `m8-nav` + `m8-star-map` → 适配器全量 → 仓库全量测试；对 §6 既有基线失败做前后对照，确保本轮零新增失败。
4. **里程碑关**：由全新独立验证会话黑盒对照 §4 验证合约逐条复核，专抓跳步与遗漏分支；P0/P1 必须为 0。
5. **提交**：由主智能体分笔 `git add -- <path>` 仅暂存本轮文件，本地提交并附清晰变更说明；**不推送、不安装、不重启、不动真实库**。
6. **交接**：完成后更新 `dsh-engram/项目信息.md` 交接段（做到哪／下一步／待确认／别踩的坑，覆盖写不追加，≤4KB，主文件 ≤25KB），并做 `_索引.md` 体检。

---

## 8. 待确认与风险

- **待确认**：① F1 中「刷新」按「不搬走、仍留头部右侧」执行，如需一并跟随菜单请在实施前指出；② 打开动画改为「仅透明度/位移过渡」还是「完全取消动画」，默认取前者以保留视觉连续性。
- **风险**：弹层迁入 `.engram-shell` 后，`inert` 作用域与焦点恢复时机是最易出错处（现有 `client.js:1935、5501-5525` 已有相关修复注释）；测试 harness 中独立 `renderOverlay()` 的调用方式需同步改造，不能只改生产代码。
- **未验**：真实 DSH 桌面视觉、DPR 跨屏拖动、1200 节点实际帧率，需真机签收，不在此计划书内宣称已验收。
