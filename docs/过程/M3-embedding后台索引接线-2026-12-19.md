# M3 本地 embedding 后台索引接线（2026-12-19）

状态：代码切片已实现并独立复跑；默认关闭、仅显式配置启用。属于生产接线增补，不代表 M3 终门通过。

## 1. 接通了什么

- 新 `kernel/continuity/embedding-index-coordinator.js`：只读自己的 SQLite，枚举 `status=active`、`verification=verified`、kind 为 document/report/decision/commit 且拥有真实 64 位 sha256 `content_hash` 的 M3 条目；经可信 runtime.m3.vectors 写向量，禁止伪 hash/零向量。
- 向量只覆盖当前内容哈希：同模型/版本/维度的旧向量若哈希不匹配则重算；已撤回、claimed、未验证、旧内容不会被选中。null/无效 hash 计入 unsupported，不阻断其他可嵌入条目，也不冒充可召回。
- 模型文本为 title 加 summary（缺 summary 时用 statement）。不写入或改变 M2 修订/证据、不把语义候选晋升 verified。
- `kernel/continuity/plugin-runtime.js` 新增显式 opt-in 的异步 provider 启动和后台排空；`artifact-indexer` 完成后触发索引；`whenIdle` 等待启动/索引，`close` 撤销订阅、中止推理、等待排空并关闭 provider。pre-step 从不等待模型加载或向量计算。
- 固定模型代理交给现有 M3 association：只有 provider 可用且全量可嵌入项均有当前向量、持久状态 ready 时 `available=true`。失败/缺项/不可用时稠密通道明确不可用，既有词法 M3 独立保留，不伪造语义命中。

## 2. 显式配置

`kernel/settings.js` 新增 `m3LocalEmbedding: null` 默认值；仅可信配置给出对象且 `enabled!==false` 才启用，例如 `{enabled:true,runtimeDir:"绝对路径",modelDir:"绝对路径"}`。绝对路径必需；不自动探测第三方安装、不读取其用户数据库或凭据、不联网下载。`plugin.js` 将此值传入 runtime；尚未新增 GUI 配置控件，也不在默认/发布配置中写任何本机具体路径。

配置缺失、资产校验失败或 provider 不可用只写有界审计并把 embedding 状态记为 unavailable，dense 关闭；不抛出到宿主 pre-step。显式启用专属模型资产/许可/分发边界见既有《M3-embedding生产接线说明》：本切片未解决 model 许可、缓存/服务快照等价或全量 runtime 审计。

## 3. 实测

- 常规（不启用真实模型）：`node --test kernel/tests/m3-embedding-coordinator.test.mjs` → 5 pass / 0 fail / 0 skip，约 7s；可选真实用例按显式环境变量跳过。覆盖 verified/claimed/retracted 隔离、哈希复用、部分失败 pending 且 dense 不可用、重试后 ready、unavailable 零调用、单飞/关闭中止未完成推理零落库、opt-in runtime 启动补建既有项并关闭释放。
- 真实模型（显式 `DSH_M3_EMBEDDING_TEST_RUNTIME_DIR=C:/Users/yh/.dsh/memory/runtime` 与 `DSH_M3_EMBEDDING_TEST_MODEL_DIR=C:/Users/yh/.dsh/memory/models/embeddinggemma-300m`）：6 pass / 0 fail / 0 skip，duration 24695ms；EMBIDX-06 由真实本地 embedding 生成两条 768 维向量，状态 ready，真实查询下相关 SQLite 迁移锁复盘排在天气条目之前。仅合成隔离 SQLite、离线只读资产。
- 关联回归：`kernel/tests/m2-plugin-runtime.test.mjs` 9/9 + 协调器常规 5/5，合计 14 pass；M2 原有 runtime 行为未回退。

## 4. 未验证与边界

- 未用真实 DSH GUI/模型会话重跑此新 embedding 设置；真实会话 R/P 质量金标、上下文查询束命中率、rerank 尚未测。小样本排序是接线证据，不是 M3 质量终验。
- 无 ANN/重排器；768 维精扫与后台嵌入延迟/资源争用未纳入冻结 SLO；provider 许可/跨机部署与 Electron fork 未重新验证。
- 只桥接 M3 派生条目，不自动召回旧 GAM 经验；旧库保守只读桥接另见《M3-旧长期记忆只读桥接-2026-12-19.md》，尚未加入 association 生产多源。
