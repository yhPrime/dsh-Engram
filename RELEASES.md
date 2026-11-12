# 发布记录 / Release policy

这是 **标准 DSH 插件发布仓**：仓库根目录就是可安装的插件包。

- 安装：`npm pack` 后 `dsh plugin --profile <profile> add ./dsh-engram-<版本>.tgz`
- 开发在本地开发仓（`dsh-Engram-dev`）进行，发布时用 `tools/build-release.mjs` 生成到这里；
- `main` 只放稳定发布，实验改动不进来；
- 每次发布打 `vX.Y.Z` tag。

## 包结构（标准 DSH 插件，0.11.0 起为单插件单入口）

| 文件 | 作用 |
|---|---|
| `package.json` | 插件清单；`dsh.bundle.patch` + `dsh.client`；`exports` 含 `./package.json` 与 `./client` |
| `plugin.js` | **唯一入口**：同一个 `apply` 挂工具面（kernel）+ 控制台 API（`/exp-ui/api`） |
| `client.js` | 经验库控制台客户端（DSH 模块加载器 bundle 形态） |
| `cordis.patch.yml` | 只插一条 `dsh-engram`（裸包名）条目 |
| `kernel/` | 引擎：存储、检索、簇路由、沉淀、反馈、技能 |
| `ui/` | 控制台：`shell.js`（API）、`live.js` / `mock.js`（数据源）、`locale/` |
| `icon.svg` | 插件图标（自有标记） |

## 借鉴与致谢

本插件的很多设计来自公开项目与 DSH 生态，明确记录：

| 来源 | 借了什么 | 体现 |
|---|---|---|
| [asdfd3/3d-memory-sea](https://github.com/asdfd3/3d-memory-sea) | 星海式关系图：球面簇布局、真三维透视投影、轨道旋转/滚轮推拉、深度遮挡、流光与景深 | 关系图页（0.9.0 起） |
| [Yuuyuko-uu/dsh-xingxi](https://github.com/Yuuyuko-uu/dsh-xingxi) | 悬停只亮邻居其余压暗、越新越亮、镜头自动适配 | 关系图交互（0.10.0 起） |
| [DeepSeek Harness](https://github.com/deepseek-ai) | 插件双半结构、`dsh.client` bundle 约定、`sidebar.panellist` 图标契约 | `plugin.js` / `client.js` 结构 |
| [omdsh-dev/dsh-mnemon](https://github.com/omdsh-dev/dsh-mnemon) | 本插件 0.1–0.10 是它的记忆空间 Provider；类型/簇/技能分层从这套思路长出来 | kernel 数据模型（0.11.0 起解耦） |
| 前身 `dsh-exp-lib-provider`（同作者） | `exp-lib.json` 格式、反馈学习率、退休/取代语义 | `kernel/store.js`，源码用 `@legacy-provider` 标注 |

关系图配色不借预设主题：默认读 DSH 运行时主题 token。

## 当前发布

- **v0.15.1（UI P1：设计系统）**
  - `--eng-*` token 层：间距七档 / 字号七档 / 圆角六档 / 动效 / 阴影 / 密度；comfortable 与 compact 两档，设置页可切（localStorage）
  - 层次：页面 `bg-base`、侧栏 `sidebar-fill`、卡片 `layer-1` + 4% label 底、输入 `layer-2`、浮层 `bg-overlay`；卡片/表头同步，浅色下也有可测层次
  - 状态色改用宿主 `state-*-primary`，并与 `label-primary` 50% 混合，保证 Badge 文本 ≥4.5:1；主按钮默认用 `bg-base` 作文字色，JS 按品牌亮度 0.19 阈值覆写，深色下不再白字白底
  - 侧栏改四组（总览/数据/动作/系统），当前项 2px 品牌竖条；导航图标统一 16px
  - 新增 Skeleton / ErrorState / Kbd；经验、冷档、技能、使用记录的加载与错误态接入
  - 新增 `ui/tests/eng-tokens.test.mjs`：token 引用必须都有定义、密度挂载、容器命名、reduced-motion 位置
  - 对比度复核（`_tmp/ui-0.15/contrast-report.md`）：按建议落 50% 混合 + 4% 卡片底后 14 对全过（最小余量约 0.45，未真机复测）
- **v0.15.0（UI P0：契约对齐）**
  - 详情：情境/维度/预期 G/主动提取/判定/历史/反馈日志接上真实字段，不再「情境恒空」
  - 检索：候选去掉已不存在的 Q/V，改显示 advantage/support/mean_similarity；渲染 route/weak/recent/pending/induction；高级参数 all/cold/cluster/detail/mark 透传
  - 新增「冷档」页：分页/按意图搜/年份过滤/只读详情；`GET /cold` + `engine.coldRows()`
  - 坏桶不再静默成空库：`hot()` 返回 `{store,error}`，列表/关系图显示横幅，详情 503 `store-unreadable`
  - `/usage` 每行补 `chars` + 展开行（routeScore/ids/op/error）；`/state.usage.byDay` 7 天
  - 经验列表排序 + 分页（50/100/200，上限 300）；类型页/详情支持单条改挂
  - 导入弹窗改为「整包复制」文案，显示 classifier（模型会话/本地关键词）与 skipped
  - 设置页新增「存储结构」块；4 个失效主题 token 换成现名并加守卫测试
  - 测试：UI 12 文件 159 通过 / 2 条 `/sync` 为沙箱 `spawnSync git EPERM` 已知红；kernel engine-manifest 13、kernel 19 全过
- **v0.14.4（存储结构可见）**
  - 概览新增「存储结构」块：`manifest` / `分片`（个数 + 字节）/ `冷档` / `legacy` 四格 + 「总计 X KB · N 个文件」；legacy 标注「迁移前快照，仅用于回滚（可删）」
  - 概览新增「冷档」只读列表：年档/条数/大小 + 前 50 条摘要（id/意图/类型/最后使用）；无冷档显示「暂无冷档（容量安全阀未触发）」，冷档文件缺失显示读取失败而不是静默当空
  - 新增 `engine.coldList()`（只读，不迁移不改 manifest）；`/state` 挂 `cold`
  - `npm test` 72 步 487 断言全绿
- **v0.14.1（设置页提示不再被裁）**
  - 设置项「?」的说明气泡改挂到 `<body>` 上、`position: fixed` 定位：宽度 `min(340px, 100vw - 16px)`，左右夹回视口、上方放不下就翻到下方
  - 以前是 `.eng-tip` 里的绝对定位子元素，面板一窄或一滚动就被 overflow 容器裁掉半截（只露中间几行）
  - 滚动画布 / 缩放窗口 / 移开或失焦都会收掉气泡，不会留下一个漂着的说明；气泡底色/文字色从锚点抄面板的 `--dsw-alias-*`，深色主题下不会发白
  - 回归用例 `ui/tests/tip-layer.test.mjs`（9 项）：宽度上限、左右上下夹取、翻转、去重、主题色、降级
- **v0.14.0（存储分片）**
  - 真库从单个 `exp-lib.json` 改为 `manifest.json` + `buckets/<typeId>.<0|1>.jsonl` + `cold/<year>-<a|b|…>.jsonl`；迁移保留 `exp-lib.legacy.json` 回滚
  - 迁移幂等：实测真库 128 条 **101 ms**，逐字段等价、提示段逐字符相同
  - `exp_record` 走定向写：只读 2/14 分片、写 1 分片 + manifest；10x 库单条 **11–19 ms**（原 315 ms）
  - 提示段缓存只认 manifest 指纹（暖 **0.12 ms**）；`readStore({cache:true})` 缓存读 **0.54 ms**
  - 容量降为安全阀：单桶 2 MiB / 热档 32 MiB / `N_MAX` 20000；冷档默认不召回、`cold:true` 可查
  - 故障注入 9 类全过（半写/被杀/分片损坏/并发/超大行/空库/非法 UTF-8/冷档缺失/磁盘满）；`npm test` 72 步 484 断言全绿
- **v0.11.0（单插件）**
  - 合并为一个插件：`dsh-engram` 一个包、一个 cordis 入口（裸包名），工具面与控制台 API 在同一个 `apply` 里
  - 客户端入口 `client.js` 移到包根；`exports` 补 `./package.json`（DSH 客户端加载器要解析包清单）
  - 自有图标：插件 `icon.svg`（双侧记忆弧）+ 侧栏同款 16 栅格自绘标记
  - 控制台经验页详情修复（原为漏调用的内联 IIFE，渲染空白），抽成 `DetailPane` 并加渲染回归
  - 与 dsh-mnemon 彻底解耦；数据在 `.exp/exp-lib.json`，不再经记忆空间
  - 测试：内核 38 套件 + 外壳 7 套件全绿
- **v0.10.1**（内核 0.33.3 / 外壳 0.10.1）
  - 借鉴 dsh-xingxi：悬停只亮相连节点、其余压暗；越新的经验越亮（旧星渐暗不消失）；镜头按网络范围自动适配
  - 颜色仍是 DSH 主题渐变，节点无外发光
- v0.9.9（内核 0.33.3 / 外壳 0.9.9）
  - 关系图改主题渐变：节点径向渐变（主题浅色→主色），连线浅→主渐变；默认 DSH 主题即蓝→浅蓝，其他主题跟着各自主题色
- v0.9.8（内核 0.33.3 / 外壳 0.9.8）
  - 类型节点改回实心填充（最大的节点不再空心），颜色仍跟随 DSH 主题
- v0.9.7（内核 0.33.3 / 外壳 0.9.7）
  - 关系图颜色直接读取 DSH 主题 token（`--dsw-alias-brand-primary` / `label-deep-diving` / `border-l3` / `label-dimmed`），任何 DSH 主题（含昔涟粉）都跟随
  - 每 30 帧刷新一次主题色，切换 DSH 主题不用重开面板
- v0.9.6（内核 0.33.3 / 外壳 0.9.6）
  - 修复关系图 `Cannot access 'theme' before initialization` 崩溃
  - 节点颜色统一跟随 DSH 明/暗主题（亮色蓝、暗色青），切换 DSH 主题实时更新；图内 7 主题只改外形，不再改颜色
- v0.9.5（内核 0.33.3 / 外壳 0.9.5）
  - 关系图节点颜色统一（已由 v0.9.6 修正为只跟 DSH 明暗主题）
- v0.9.4（内核 0.33.3 / 外壳 0.9.4）
  - 去掉关系图所有节点的外发光，只保留颜色与描边；背景仍全幅透明
- v0.9.3（内核 0.33.3 / 外壳 0.9.3）
  - 关系图配色修正：不再用品牌黑，按亮/暗主题给青/紫/绿/琥珀/玫红；类型节点改空心环，技能菱形加大并带外圈
  - 全幅透明背景、点击详情保持
- v0.9.2（内核 0.33.3 / 外壳 0.9.2）
  - 关系图改为全幅透明背景（跟随 DSH 页面底色），去掉灰色画布块与暗角内发光
  - 节点按结果分色（成功青绿 / 部分琥珀 / 失败玫红 / 未标灰），尺寸收小，点击节点弹出详情卡
- v0.9.1（内核 0.33.3 / 外壳 0.9.1）
  - 控制台完全跟随 DSH 主题（清掉旧自定义样式与暗底容器）
  - 关系图默认「跟随 DSH 主题」配色（读取宿主 CSS 变量），赛博/极光/黑金等配色仍可手动选择
- v0.9.0（内核 0.33.3 / 外壳 0.9.0）
  - 关系图升级为 **3D 记忆海**（借鉴 asdfd3/3d-memory-sea）：簇在球面铺开、真三维透视投影、左键拖拽旋转、滚轮推拉、按深度排序遮挡
  - 节点连续尺寸/呼吸脉冲、连线分层与流光粒子、景深虚化、选中脉冲；7 主题 / 7 配色 / 旋转 / 泛光 / 色散 / 浮尘可配置
- v0.8.2（内核 0.33.3 / 外壳 0.8.2）
  - 关系图改为力导向有机网络：斥力/弹簧自然散开，不再固定圆环；高权重节点居中辐射
  - 节点尺寸连续分级、呼吸脉冲、景深排序；连线按强度分层（弱线淡、强线亮），流光粒子
  - 选中脉冲光环、相连连线提亮；主题/配色/旋转/泛光/色散仍可配置
- v0.8.1（内核 0.33.3 / 外壳 0.8.1）
  - 控制台恢复跟随 DSH 主题；仅关系图保留自己的主题/配色
  - 关系图仍是 Canvas 动态记忆网络（7 主题 / 7 配色 / 漂移 / 景深 / 流光 / 浮尘 / 选中脉冲）
- v0.8.0（内核 0.33.3 / 外壳 0.8.0）
  - 关系图改为 Canvas 动态记忆网络：节点漂移/景深/流光粒子/浮尘/选中脉冲，权重与关联强度平滑过渡，增删淡入淡出
  - 7 种主题（个人记忆碎片 / 梦境 / 知识概念 / 情绪链路 / 时空时间线 / 集体共享 / 灵感蛛网）
  - 7 套配色（赛博朋克 / 极光 / 黑金 / 蒸汽 / 青墨 / 极简 / 熔岩），旋转、泛光、色散、浮尘可配置
  - 经验库控制台：概览 / 关系图 / 经验 / 检索 / 记录 / 技能 / 类型 / 使用记录 / 设置
- v0.7.1：标准 DSH 插件单包（内核 0.33.3 / 外壳 0.7.1）
- v0.7.0：首个标准发布（此前为 monorepo 开发布局）
