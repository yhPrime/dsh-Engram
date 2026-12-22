# K5a 验收记录：embedding-local 与 index-engine

- 日期：2026-12-23。
- 起点：`ee54d78`（K4c 完成，453/453）；计划 `cabd8fa`；基线 `b6e65be`；options 快照修复 `bbc93e9`；缺陷/加固 `d933e06`；对抗/包边界 `f4665a7`。
- 状态：**K5a 完成；K5 的 disclosure-gate T0–T3 尚未做**，整个 v5 仍 active。未安装、未推送、未发版。

## 1. 交付

- `packages/system/embedding-local`（engram-embedding-local 0.1.0-k5.0）：`retrieval.embedding` 开关，4 方法 `embed/embedMany/similarity/status`；内置确定性 256 维 hash n-gram 向量（NFKC、词/中文 bigram/trigram），可注入本地 provider；provider 不可用/开关关返回 status unavailable，`embed` 抛 `EMBEDDING_UNAVAILABLE`；绝不回退词面猜测。
- `packages/system/index-engine`（engram-index-engine 0.1.0-k5.0）：`retrieval.index` 开关，9 方法 upsert/remove/clear/rebuild/search/searchLexical/searchSemantic/expandNeighbors/stats。
- 派生表：`engram_index_docs` + FTS5 `engram_index_fts`（不在 GAM 追加图，不写 nodes/revisions/outbox）。向量按 `model_id + dimension` 命名空间存储；当前以 SQLite 表承载向量快照，不另写 `index/` 文件。
- FTS5 词法：unicode61 表 + 预分词（词、中文 bigram），BM25 排序；查询引用/参数化；候选 `CandidateRef={nodeId,score,reason}` 冻结，仅三字段。语义 cosine，默认阈值 0.12；RRF 融合（semantic 主、lexical 辅）；embedding 不可用返回 `{status:'paused',code,reason,candidates:[]}`，不退回词法（`searchLexical` 仍可显式调用）。
- 过滤：typeIds/states/scope/environment/tags（全包含）/updatedAfter/asOf；`search` 默认 states=['active']（可显式覆盖）；`expand`/`expandNeighbors` 沿 GAM 入/出边一层，过同 filters，score=max(parent)*0.5，reason=graph:<relation>。
- `rebuild()` 从 GAM 的 memory.fact/experience.lesson/skill.entry@1 + skill 的 SKILL.md 重建派生表；原子事务；不写 GAM。当前没有 outbox 自动消费者，自动增量留待 K6。
- contracts 导出 EMBEDDING_LOCAL_CONTRACT/INDEX_ENGINE_CONTRACT 与 4/9 方法表；`K5_CONTRACTS` 聚合留到 disclosure 完成后再定义。无新迁移（派生表由 index-engine 自己 CREATE IF NOT EXISTS）。

## 2. 测试与覆盖率

- 起始 453；最终 **516/516 pass**；新增 63：contracts K5a 1、embedding 基础 6、index 基础 11、对抗 45（embedding 14 + index 25 + 包边界 6）。
- 覆盖：`embedding-local.js` 100% 行 / 99.19% 分支 / 100% 函数；`index-engine.js` 98.10% 行 / 94.65% 分支 / 96% 函数；全仓 93.88% 行 / 91.78% 分支。
- 对抗：FTS5 特殊字符/中文/大小写/控制字符 fuzz、BM25、filters 与边界、阈值、模型命名空间、paused 不 fallback、RRF、一层邻居、重建/回滚、provider 异常、状态 getter、开关、真实 npm pack 解包。
- 真实验收：全量三轮一致（子代理 45 连跑三轮，lead 最终全量 516）；红队独立只读复核 62/62 与全仓 516。

## 3. 确认缺陷与修复

- **BM25 分数倒挂**：旧 `1/(1+|rank|)` 令更靠前的较优候选分数更小；改为 rank<0 时 `|rank|/(1+|rank|)`（正 rank 用 1/(1+rank)），保持 0..1 且与 BM25 排序同向，排序/limit 不变。
- **NUL 查询泄漏原生 SQLite 错误**：`lexicalTerms` 归一化时把 U+0000–U+001F/U+007F 控制字符转空格，查询 `alpha\0beta` 不再 raw error；fuzz 无原生异常。
- **stats 的 `__proto__` 键丢失**：byType/byState 改 Object.defineProperty 写自有键，total 与分组对得上。
- 低危加固：`expandNeighbors` options 必须 plain object（bad options→INDEX_INVALID）；邻居分取 max(parent)*0.5 与候选顺序无关；移除词法 32 项静默截断（全 terms OR，40 词查询命中第 39 词）；注入 provider dimension 8..4096 且 id 非空白，否则 unavailable。
- 红队独立确认：三条确认缺陷修复有效；低危四项复验关闭；无回归。

## 4. 边界与未做

- 内置向量是确定性 hash n-gram 基线，不是神经语义模型；真实本地模型须通过 provider 注入，缺模型时 paused。
- 当前无 disclosure-gate（T0–T3）、无自动匹配入口/无用户 open/read、无 UI；无自动 outbox listener/增量索引（K6）；无 index/ 文件快照（向量在 SQLite model_id+dimension 命名空间）；无后台 GC。
- trusted lower-level：直接数据库/GAM/文件写可绕过派生索引；index 只是派生缓存，搜索不返回正文。
- 观察：rebuild 全有或全无（任一可索引节点 data 异常会回滚整次）；注入 provider 的 id/dimension 现已校验；30k 词以上畸形 query 无硬错但耗时可观；路径值来自受信 node.data，需本机写权限。
- K5 下一片：disclosure-gate T0–T3、引用寿命/禁用立即拒绝、预算整次拒绝、无累积清单。
