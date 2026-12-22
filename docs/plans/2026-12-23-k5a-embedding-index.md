# K5a 实施计划：embedding-local 与 index-engine（检索前两块）

- 日期：2026-12-23；状态：已执行（K5a 完成，待评审；验收见 `docs/operations/k5a-retrieval-acceptance.md`）。起点 v5/main `ee54d78`，453/453。
- 范围：只做 K5 的本地向量 provider 与可重建派生索引；disclosure-gate T0–T3 归下一片。

## 1. embedding-local

- 新包 `packages/system/embedding-local`，服务 `embeddingLocal`，契约 `engram.embedding.local`。方法 4：`embed`, `embedMany`, `similarity`, `status`。
- 默认内置 provider 为确定性本地 hash n-gram 向量（`engram-hash-ngram-v1`, 256 维）：NFKC+lower、词/中文 bigram/字符 trigram 特征、FNV 索引、符号哈希、L2 归一化。可注入 provider（id/dimension/embed/available/reason）；缺 provider、provider 报不可用、开关关都返回 `{available:false, reason}`；embed 抛 `EMBEDDING_UNAVAILABLE`，绝不回退词面猜。
- 开关 `retrieval.embedding`（default true，owner embedding-local）控制可用性；plugin 幂等注册。导出 `lexicalTerms(text)` 供 index 词法辅助，保持中英文可分。
- 测试：确定性、维度/归一、无关低分、多语言（中英词）、provider unavailable、开关关、非法输入、克隆/只读。

## 2. index-engine

- 新包 `packages/system/index-engine`，服务 `indexEngine`，契约 `engram.index`。方法：`upsert`, `remove`, `clear`, `rebuild`, `search`, `searchLexical`, `searchSemantic`, `expandNeighbors`, `stats`（9）。
- 派生表（不进 GAM）：`engram_index_docs`（node/type/state/title/text/theme/tags/scope/environment/valid times/updated_at/model namespace/vector BLOB）与 FTS5 `engram_index_fts(node_id UNINDEXED, tokens)`；所有重建/更新只写派生表。
- `upsert(doc)`：安全快照、tokenize、当前可用 embedding 的向量（不可用则 null）；同步更新 FTS 与 docs。`remove`、`clear` 清理两表。只通过 `retrieval.index` 开关。
- `rebuild()`：从 GAM 当前节点重建 memory.fact / experience.lesson / skill.entry@1（正文 skill 从 contentFs dataRoot 的 content/skills/<id>/<revHash>/SKILL.md 读，不写 GAM；GAM 正文不复制）。重建前清空派生表；向量缺失记 null。
- `searchLexical`：FTS5 MATCH + BM25，返回 CandidateRef `{nodeId,score,reason}`；过滤 typeIds/states/scope/environment/tags/updatedAfter/asOf。
- `searchSemantic`：embedding unavailable → `{status:'paused',reason,candidates:[]}`，绝不退回词面；available → cosine ≥ minScore（默认 0.12 待校准）返回 CandidateRef，向量按 modelId+dimension 隔离。
- `search`：语义+词法 RRF 融合（semantic 是主，词法辅助；语义不可用直接 paused），`expand:true` 时沿 GAM 边一层扩展（邻居也需过滤通过，score 衰减、reason 标 graph:<relation>）。
- `stats`：docs总数、byType/byState、vectorsReady、模型/维度、embedding 状态/reason。
- 测试：FTS5 中文/英文词法、重建、向量更新、模型命名空间、paused（embedding关、provider坏）、过滤、阈值、fusion、一层邻居、删除与统计、幂等重挂、开关、派生表不进 GAM。

## 3. 契约/接入/验收

- contracts 新增 `EMBEDDING_LOCAL_CONTRACT`, `INDEX_ENGINE_CONTRACT` + 方法表；导出快照/workspace/lock/node_modules/包边界同步。`K5_CONTRACTS` 留到 disclosure 完成时再定义。
- 两包 MIT/LICENSE/README/allowlist/真实 npm pack；workspace glob 已覆盖。
- 起点 453 → 新计数；独立对抗 + 只读红队 + 全量三轮；文档验收/项目信息/提交。
