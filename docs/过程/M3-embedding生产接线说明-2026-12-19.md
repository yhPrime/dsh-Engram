# M3 可选本地真实 embedding 生产接线说明（2026-12-19）

## 1. 结论与边界

- 本轮交付的是 **显式 opt-in、可选、可卸载、实验性** 的本地真实向量生产器，不是 DSH 官方 embedding API，也不是 M3 终门已过的证据。
- 默认保持关闭：连续性默认不启用 dense/embedding，M3 配置不默认启用，不静默探测任何插件目录，不把第三方插件私有路径写为产品默认。
- 资产路径只能由可信配置显式传入 runtimeDir/modelDir；资产只读。实现不读取 dsh-prime-memory 的用户记忆、store、凭据或激活状态，不修改其文件，不联网、不下载。子进程环境仅 allowlist 白名单及离线开关，不传 DSH/DeepSeek 凭据。
- 缺配置、资产指纹不符、启动失败、子进程退出等均返回 typed unavailable（available=false，reason 为 M3_EMBEDDING_*），零向量注入，不回退 hash/ngram/伪随机向量。
- 本轮只新增两个生产模块与自有测试；未改 plugin-runtime（由 lead 接线）、storage、assembler、settings、root plugin；未安装依赖、未推送、未重启、未提交。

## 2. 交付文件与 API

- kernel/continuity/embedding-local-child.js：隔离 fork 子入口，单 worker 串行推理，允许离线加载 pinned runtime 与 pinned 模型资产；对超长输入先按 maxInputChars 裁剪，tokenizer 超上限明确返回 M3_EMBEDDING_INPUT_TOKEN_LIMIT。
- kernel/continuity/embedding-local-provider.js：
  - 导出 createLocalEmbeddingProvider(options)、verifyLocalEmbeddingAssets({runtimeDir,modelDir})、LOCAL_EMBEDDING_MODEL、LOCAL_EMBEDDING_LIMITS、EMBEDDING_LOCAL_PROVIDER_SCHEMA_VERSION、EMBEDDING_LOCAL_COMPONENT、EMBEDDING_LOCAL_PROVIDER_CODES、EmbeddingLocalProviderError。
  - createLocalEmbeddingProvider 异步返回冻结 provider；即使不可用也返回 typed provider 而非异常对象，调用方必须检查 provider.available / status().state。
  - provider 形状：model、modelId、modelVersion、dim、available、reason、embed(text,{timeoutMs,signal}) → Float32Array(768)、embedDetailed → {vector,dim,tokens,inputChars,clipped,durationMs}、warmup()、close()、status()。它可直接作为 memory-retrieval/association-provider 的 models 对象（仅 embed，无 rerank）。
  - 可选 options：requestTimeoutMs 默认 15000、startupTimeoutMs 默认 30000、maxPending 默认 4、maxInputChars 默认 480、maxInputTokens 默认 1024、nodePath 默认 process.execPath、onAudit 审计回调（只含类型/耗时/维度/token 数，不含文本、向量或凭据）。
  - 模型身份：modelId=embeddinggemma-300m；modelVersion=q8-mean-5090578d9565；dim=768；revision=5090578d9565bb06545b4552f76e6bc2c93e4a66；repo=onnx-community/embeddinggemma-300m-ONNX；dtype=q8；pooling=mean；normalize=true。
- kernel/tests/m3-embedding-local-provider.test.mjs：自有合成与真实资产门控测试（见第 6 节）。

## 3. 资产完整性、来源与限制

- 当前可用性来自本机已有第三方 runtime 与模型资产的实测；实现不把它们设为默认。显式验证路径示例（只读）：C:/Users/yh/.dsh/memory/runtime 与 C:/Users/yh/.dsh/memory/models/embeddinggemma-300m。测试通过环境变量 DSH_M3_EMBEDDING_TEST_RUNTIME_DIR 与 DSH_M3_EMBEDDING_TEST_MODEL_DIR 显式传入，不写死在仓库。
- 运行时依赖：@huggingface/transformers 4.2.0（包元数据标注 Apache-2.0）、onnxruntime-node 1.24.3 / onnxruntime-common 1.24.3（MIT）；这是第三方 dsh-memory-runtime 私有依赖布局，不是 DSH 官方 API。完整性索引只固定部分运行时文件：package.json、transformers 包元数据与 dist/transformers.node.cjs、onnxruntime-node/package.json、onnxruntime-common/package.json（精确字节数与 sha256 见源码 RUNTIME_FILES）。这不是对全部传递依赖、原生二进制或完整安装目录的审计；升级 runtime 需更新 pin 并重验。
- 模型：EmbeddingGemma 300M ONNX（onnx-community/embeddinggemma-300m-ONNX，q8 量化，mean pooling，L2 归一化）。MODEL_FILES 固定 8 个文件（config.json、added_tokens.json、special_tokens_map.json、tokenizer_config.json、generation_config.json、tokenizer.json、onnx/model_quantized.onnx、onnx/model_quantized.onnx_data），合计 330,941,235 字节（约 331 MB）。校验每个文件尺寸与 sha256，并做 realpath 防符号链接逃逸。
- 本地模型目录未见 LICENSE/README；不要在文档或发布物中臆称模型是 MIT。模型许可需在上线/分发前核对上游 EmbeddingGemma / Gemma Terms；若跨机部署，需明确由用户显式安装兼容 runtime、提供模型目录、提供 nodePath，不能假定本机私有目录存在。若分发 runtime 还需复核依赖许可与体积。
- 换模型、modelVersion 或 dim 后必须全量重新嵌入；检索仅比较同 modelId+modelVersion+dim 且 contentHash 一致的 ready 向量，不混用。

## 4. lead 生产接线建议（未由本轮修改 plugin-runtime）

1. 配置入口：只从可信、用户显式开启的配置读取 embedding 选项与 runtimeDir/modelDir；默认关闭。构造 provider 时传入显式 nodePath（宿主内 fork 需是可用 Node/ELECTRON_RUN_AS_NODE 的可执行文件；本轮实测用系统 Node v24.22.x，未在真实 Electron 宿主进程内验证 fork）。缺任一配置直接跳过，不探测。
2. 启动策略：后台异步 warmup / 懒加载，仅在显式启用后创建。createLocalEmbeddingProvider 会校验资产并启动子进程，耗时可能很长（空闲机器实测创建约 5.7–7.2 秒，load 约 3.9 秒；共享主机高负载时观察过启动 30–86 秒），不可放在同步 pre-step 热路径。失败保持 typed unavailable，零注入。
3. 索引生产：对已由 artifact-indexer 物化并经确定性证据核验的 M3 items，取允许嵌入的文本（建议 title+summary 等；provider 输入上限 480 字符，超长裁剪并标 clipped），调用 provider.embed，然后 actor.m3.vectors.put({modelId:provider.modelId, modelVersion:provider.modelVersion, dim:provider.dim, vectors:[{subjectId:itemId, scopeKey, contentHash:item.contentHash, vector:Array.from(vec)}]})，同一 model/version/dim 全部 ready 后用 actor.m3.vectors.setState({modelId,modelVersion,dim,status:'ready',...})。索引失败/缺向量不可 setState 假 ready；内容哈希变化需重新嵌入旧向量由 storage 的 hash JOIN 自动排除。
4. 检索接线：仅当 worker ready 且向量索引 ready（getEmbeddingState 非 unavailable；m3_index_state 状态由生产方维护）时，把 provider 作为 models 传入 createM3AssociationProvider({dataDir, reader:createStorageRetrievalReader({dataDir}), models:provider,...})。未 ready/缺资产时不要传伪 models，dense 保持 off/unavailable，词法检索仍可独立工作。不把 dense 设为必需 on 除非接受 unavailable 时整轮零联想。
5. 延迟边界（重要）：本机空闲实测单条真实 embedding 约 0.4–1.06 秒，3 条并发约 1.24 秒；共享主机高负载下观察到单次请求可超过 30 秒。默认 pre-step 预算 250ms 下，query embedding 不应同步放在主链路等待并宣称为 250ms 内完成。当前 retrieveForAssembly 的 deadline 只在外层等待结果，不会向 provider.embed 传 AbortSignal；超时后晚回被计 lateReplies 且被忽略，但推理 worker 可能仍被占用直到完成。lead 接入时建议默认 off/显式 opt-in，后台批量嵌入；若要在线使用，应评估增加可取消 signal 或预热缓存并重新做延迟基准。不要以有真实模型就称 M3 终门已过；M3 检索规模/延迟/召回门仍待统一实测。
6. 卸载/关闭：provider.close() 幂等，向子进程发 shutdown，并设 kill 回退；关闭后 embed/warmup 报 M3_EMBEDDING_CLOSED。由 plugin-runtime 生命周期负责调用。

## 5. 错误码与隔离语义

- M3_EMBEDDING_CONFIG_MISSING / CONFIG_INVALID：未显式提供绝对 runtimeDir/modelDir、nodePath 非绝对路径或不可执行、数值选项越界等。
- M3_EMBEDDING_RUNTIME_INTEGRITY / MODEL_INTEGRITY / VERIFY_FAILED：资产不匹配或只读校验失败，不启动子进程、不出向量。
- M3_EMBEDDING_SPAWN_FAILED / CHILD_EXIT / CHILD_FATAL / CHILD_LOAD_FAILED / STARTUP TIMEOUT（M3_EMBEDDING_TIMEOUT）：启动失败或推理子进程故障，provider 变 unavailable 并拒绝 pending 请求。
- 单请求：M3_EMBEDDING_INVALID_INPUT（空文本/参数非法）、M3_EMBEDDING_BUSY（超过 maxPending）、M3_EMBEDDING_TIMEOUT、M3_EMBEDDING_CANCELLED、M3_EMBEDDING_INPUT_TOKEN_LIMIT、M3_EMBEDDING_INFER_FAILED、M3_EMBEDDING_BAD_VECTOR。请求超时/取消不毒化已 ready 的 provider，后续请求可恢复；计数器 requested/completed/failed/timeouts/cancelled/rejected/lateReplies 可诊断，其中 failed 含被拒的超时/取消。
- 返回向量前验证长度 768、每分量有限、norm>0 并再次 L2 归一化；错误向量按 BAD_VECTOR 拒绝，不输出部分/伪向量。

## 6. 测试矩阵与实测结果

执行方式：node --test kernel/tests/m3-embedding-local-provider.test.mjs；真实用例需显式设置 DSH_M3_EMBEDDING_TEST_RUNTIME_DIR 与 DSH_M3_EMBEDDING_TEST_MODEL_DIR（指向上述只读资产），未设置则真实套件整体 skip，不触碰任何私有默认路径。

- EMB-01 缺配置/相对路径/非法 nodePath/非法并发选项：unavailable typed、available=false、requested=0、embed/warmup 拒绝、close 后 CLOSED。通过。
- EMB-02 临时伪造 runtime 目录：verify 报 RUNTIME_INTEGRITY，create 返回 unavailable，零向量、不 spawn。通过。
- EMB-REAL-TAMPER 用真实 pinned runtime + 临时空模型目录：报 MODEL_INTEGRITY，不启动推理。通过。
- EMB-REAL-01 真实权重身份/完整性、Float32Array(768)、有限、单位范数、tokens>0、重复确定性（实测 maxAbsDiff=0、cosSelf=1；测试容差 <=1e-6）、语义排序（空闲探针 query 与“回滚重试补充回归验证”cos≈0.746，与天气句 cos≈0.515；测试门槛相关>0.6 且比无关高 0.1 以上）、审计不含文本/向量。通过。
- EMB-REAL-02 非法输入隔离、3 条并发、单请求 20ms 超时后恢复、AbortSignal 取消后恢复、pre-aborted 取消、关闭边界。通过（空闲约 2.8 秒；共享主机高负载下单独重跑约 95.6 秒仍通过；一次全套高负载运行该用例的测试请求上限 30000ms 被外部争用触发 TIMEOUT）。
- EMB-REAL-03 真实模型 + 真实隔离临时 v4 SQLite：通过 persistence API 迁移/启动 openM3Runtime，verified report upsert，真实 summary/query embedding 写入 actor.m3.vectors.put（Array.from Float32Array），setEmbeddingState ready，searchExact 返回同一 itemId/contentHash 且 cos>0.6，createStorageRetrievalReader.searchDense 返回同一向量距离（差 <1e-6）。通过（一次 3.4 秒，另一次高负载 22.5 秒）。
- EMB-REAL-04 幂等 close、子进程释放、close 后 embed/warmup 报 CLOSED。通过（单独运行约 14.3 秒；最终复用共享 warmed provider 后全套该用例通过）。
- 配置/tamper 的无真实环境运行：2 pass、1 skip 真实套件；早期较闲机器非存储真实用例 4/4 pass。

诚实记录：共享主机同时有其他 agent 的 M5 benchmark 与桌面服务占用 CPU/内存，后续一次全套（测试仅把 startupTimeoutMs 提高到 120000，产品默认不变）为 6 pass / 1 fail（失败为 EMB-REAL-02 单请求 30000ms 超时）；此前一次全套为 6 pass / 1 fail（旧版 REAL-04 另起第二个模型进程时启动失败，改用共享已预热 provider 后已通过）。没有一个最终版本在单次完整全套运行中 7/7 全绿的记录；每个用例均有独立或较早运行通过的证据，真实存储 round-trip 已实测。该波动本身印证生产必须后台可选、不可承诺固定 250ms。测试时曾发现 persistence 迁移模块 ESM 循环导致 import 失败（migrations.js 的 KNOWN_MIGRATIONS 与 m3-migrations.js 反向 import），不属本轮文件，已告知 lead，其他 owner 修复后真实存储集成已通过。

## 7. 尚未接线 / 未证明事项

- 未改 plugin-runtime 配置、生命周期、调度或真实宿主注入；未测真实 Electron fork；只在系统 Node 进程实测。
- 本轮真实模型仅验证单条/3 并发/超时/取消/恢复/关闭及到 storage vector + reader 的 round-trip；未运行带真实 embedding 的完整 M3 assembler 端到端混合召回/重排相关性门基准，也未与假模型桩之外的既有 M3 测试重跑全量回归。
- 当前生产模型只有 embed，无 rerank；M1 experience/GAM/aliases 投影仍未接入该 reader；ANN 未实现也未实测；大规模延迟、召回率、重排校准、token 节省都不在本轮证明范围。
- 许可与分发体积限制见第 3 节；未获得任何官方认可或终门批准。
