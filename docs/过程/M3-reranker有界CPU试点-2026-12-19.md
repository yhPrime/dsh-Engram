# M3 重排模型有界 CPU 试点（阶段 1–2 实测）

- 日期：2026-12-19（Asia/Shanghai）；本轮实测 23:04:47.519–23:04:55.542（UTC 15:04:47.519Z→15:04:55.542Z），当轮退出。
- 归属：M4 实现代理 m4-arch，任务 `m3-reranker-pilot-approval`（用户授权经 lead 下达）；仅写本自有报告与随附小型证据。
- 对象：`hindsight-ai/hs-rerank-1`，固定 revision `6bc7caf42bfcd5873ed76309cd0785cb1f550f51` 的 ONNX 导出。
- 结论口径：**阶段 1–2 有界加载/raw 输出语义/小样本内存时延实测已完成；不是质量验收、不是校准、不是生产接入批准，也不是 M3 质量门通过。**

## 1. 授权范围与实际边界

- 允许：本机只读模型缓存与既有 Transformers.js 运行库；经审来源获取该模型 ONNX；隔离 D 盘临时目录；新写合成小样本做有界加载、输出语义、内存、时延实测。
- 本轮未安装任何包、未创建 venv、未改系统/全局环境、未使用其他模型、未调用远程 judge/API、未使用凭据、未联网调参。仅复用已有只读 `@huggingface/transformers` 4.2.0 与 `onnxruntime-node`（由其在独立 Node 进程内加载），不修改运行库或原始 C 盘模型缓存。
- 未改生产代码、默认 flag、真实 `.exp`/profile/记忆库或测试数据；未读旧基线/封存留出的标签，也未用任何标签拟合阈值。所有 probe 为本轮新写的作者合成句子，只作观察性烟雾证据，不是自然流量金标。
- 严格隔离：Node 单进程直接由 PowerShell 启动，**没有在 DSH 宿主进程里加载原生 ONNX runtime**；cache/TEMP/TMP/TMPDIR 指向隔离 D 根。原下载/缓存/大件已清理，产物与清理证据见 §8。
- 证据来源不是独立官方确认，见 §2；不宣称监管/法律/供应链上的独立真实性证明。

## 2. 来源、完整性、许可（诚实口径）

### 2.1 来源

- 直连 `huggingface.co` 的 API 在本机连接超时；lead 独立 `web_fetch` 官方 API 同样超时，**没有取得独立官方 OID 确认**。
- 实际元数据及文件经**第三方镜像 `hf-mirror.com`** 按上述固定 revision 取得，不称官网直连。固定 revision、文件列表、LFS 摘要来自镜像转述的模型元数据/树：临时根 `meta/mirror-model.json`（3,638B）与 `meta/mirror-tree.json`（3,981B）；其副本只保留在小型阶段 1 manifest/本报告记录中。
- 因此准确表述是：**镜像元数据的固定 revision/LFS 摘要 与 本地重算整文件 SHA-256 一致；非 LFS 小文件的 git blob SHA-1 也与镜像 tree OID 一致。**这只证明本地文件与镜像元数据自洽，不能替代官方渠道或签名校验。

### 2.2 实际用于加载的文件

| 文件 | 字节 | 本地重算 SHA-256 | 与镜像 LFS/oid |
|---|---:|---|---|
| `onnx/model.onnx`（实际加载） | 160,582,339 | `c866580692c6bf274b11ca622db4329f4cbfd6f08f96af964badc31d748ef243` | 镜像 LFS 摘要/大小一致；git blob `b542a8810eaa1d43223a615264fa9ef3e5ab4bf3` |
| `tokenizer.json`（实际加载） | 34,363,188 | `609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f` | 一致 |
| `README.md` | 3,662 | `6f3529fb8f72dc3b20e0fe57dd07351e212fcee1c0878eb7d75fc141d8be82b6` | git blob `0e253fdd2d2161db936dbbd64afab994c56f8521` 一致 |
| `config.json` | 1,748 | `e251098b9dd6498b2086bb1c21934a755cb41459001b80ffc19b9a6d9c030747` | git blob `5604d22f7ccf3da9738a18dab11be8ee8418b507` 一致 |
| `config_sentence_transformers.json` | 84 | `8ae371aa07dc802a7d5f038544eb7d48d4bd6e75043c6242fd4d9a5336e2885d` | git blob `670f58c1c671853cb00f04a97b64c0b5e3a5f4b1` 一致 |
| `sentence_bert_config.json` | 55 | `23aa234ef6021d513cdf56947c07aaa6977000d85dcd1fd423f650b3382a39ca` | git blob `b3030f4edaca7791ed3d3bfd6dd41bb25b54718c` 一致 |
| `tokenizer_config.json` | 524 | `57a9e0f1129870478cb711c8a0b3734f04a1b8467d54ffe71563c2a1c7cd4589` | git blob `8b7a20c656c11a316932f41e0c46207665c3a31a` 一致 |

- 运行前 harness 重新对 `onnx/model.onnx` 与 `tokenizer.json` 做流式整文件 SHA-256/大小比对，两者 `ok`；不一致会中止不加载。模型树另有 `model.safetensors`（227,593,826B，镜像 LFS `4a3b0d9a505dd9fe810bfa411e23a45c33d6c6d5801e1b680f390edea7db2782`）等；本轮实际没有加载 FP16 safetensors，也没有改原缓存。未下载无关的 banner/benchmark 图片。
- 下载实作：第三方镜像固定 rev 单流/分块；坏日志与实际传输记录见阶段 1 摘要，最终整文件重算摘要与镜像元数据一致。阶段 1 manifest 里非 LFS 文件 `match` 字段当时留空；本报告与上表补录了本地 git blob 重算匹配结果，原始 manifest 不改写。

### 2.3 许可边界

- 镜像返回的模型卡/`README.md` 声明 `license: mit`，基础模型为 `jhu-clsp/mmBERT-small`，是 cross-encoder / `ModernBertForSequenceClassification`。
- 但该仓库树没有独立 `LICENSE` 文件，只有模型卡声明；本轮未获法律意见或上游独立核验，**不得把“模型卡称 MIT”写成已完成许可审查**。生产分发前仍需核对 EmbeddingGemma 之外本模型、mmBERT、运行时依赖与权重再分发条款；本轮仅本机研究性有界试点，不随产品分发权重。
- 未参考远程评测或第三方生成标签；模型结果只作测量，不新增产品输出/默认路由。

## 3. 测量方法

- 环境：Windows x64、Node v24.22.0、Transformers.js 4.2.0、CPU Execution Provider；`AutoTokenizer.from_pretrained(localDir,{local_files_only:true})`，`AutoModelForSequenceClassification.from_pretrained(localDir,{local_files_only:true,subfolder:'onnx',dtype:'fp32',device:'cpu',use_external_data_format:false,session_options:{enableMemPattern:false}})`。`env.allowRemoteModels=false`、显式 D cache。
- 会话输入名 `input_ids`、`attention_mask`；输出名 `logits`，实际 tensor shape 恒 `[1,1]`。每次单进程串行，无并发、无重载压力、无量化调优/线程实验。运行时启用 `--expose-gc` 只为在快照前做可选诊断 GC，减少暂态分配噪声；非生产设置。
- 前查可用物理内存 `Win32_OperatingSystem.FreePhysicalMemory` = 3,537,588,224B，超过 lead 的 3GiB 门槛；其他 worker 仍在运行（例如既有 node PID 10724），所以时延/空闲内存是共享主机观测，不是隔离基准 SLO。
- 11 条 `query → passage` 合成 probes（4 话题：中文园艺、英文技术、英→中跨语、英文事实/语义相悖近反例）逐条采集 raw logits、tokenize/infer/total 时间、序列长度；再对 4 条相关 probe 做 `passage → query` 反序诊断。随后 warm 延迟小样本 k=1×3、k=8×2、k=16×2，序列长度约 38–59 tokens，全部远短于 8192 上限。
- 原始结果：`docs/过程/M3-reranker有界CPU试点-2026-12-19.json`（25,947B，SHA-256 `5444cfa5f903c219af52fe4354f8f32114d0406a6efb77686249446c949c8c81`），是运行结束直接复制，未润色数值；阶段 1 manifest 原文另存 `docs/过程/M3-reranker有界CPU试点-2026-12-19-阶段1manifest.json`（6,850B，SHA-256 `71090984552485ae5a8dfb794625c1b92d71de45144902cb9488661aa15215c3`）。

## 4. 实测结果

### 4.1 加载、内存、执行状态

- 单次运行 `exit0`；总 wall **8,015.60 ms**（含加载、integrity、全部 probes 与延迟采样、dispose）。
- 冷加载（单进程、此窗口）：runtime `require` **722.25 ms**；tokenizer **2,905.65 ms**；`AutoModelForSequenceClassification` **1,232.72 ms**；三者合计 **4,860.62 ms**。warmup infer 19.09 ms（total 22.69ms）。未测得加载失败、无内存溢出。
- 进程 RSS（启用可选 GC 后快照）：start **51.37 MiB** → after tokenizer **330.14** → after model **511.04** → after semantic probes **516.24** → after bounded latency **542.86** → after dispose **354.58 MiB**。`process.resourceUsage().maxRSS` = **616,500 KB ≈ 602.05 MiB**（Node 报告单位 KB；包含 native allocations 的进程峰值）。
- 宿主空闲内存 `os.freemem` 在进程内 start **3,059.86 MiB** → after model **3,098.34** → dispose 快照 **3,284.66 MiB**；清理后 PowerShell 测得 **3,800,080,384B**（约3.624 GiB）。这些值随其他 worker 与系统缓存波动，差值不能全部归因于本进程；可靠的进程级数字是 RSS/maxRSS。
- 运行后单进程已结束；没有常驻 pilot 子进程或后台 job；大权重/缓存已删（§8）。

### 4.2 输出语义：raw logits，不是校准概率

11 条 raw tensor `[1,1]` 的数值摘要：min **-11.96575**，median **-4.22200**，max **6.49448**，mean **-3.08551**；**10/11 落于 [0,1] 之外**（唯一落内是跨语正例 0.11822）。因此直接读取 ONNX/Transformers.js `logits` 得到的是**无界 logit 量**，不是可当概率使用的 0..1 分数。模型卡 README 示例的 0..1 可能来自其外部 wrapper 的 sigmoid/后处理（本轮未依赖/审查该 wrapper）；我们仅在离线报告加 `sigmoid(raw)` 作单调诊断，不能把它直接当校准概率或把 0.5 当已验证阈值。

| Probe（作者合成，非产品知识） | 角色 | raw logit | 1/(1+e^-raw) 仅诊断 |
|---|---|---:|---:|
| T1 中文：多肉叶子发软发皱怎么处理 | relevant | **+6.49448** | .99849 |
| T1 | unrelated（长途驾驶检查） | **-10.05015** | .000043 |
| T1 | lexical-near-but-not-answer（多肉黏土手工，词面近不答问） | **+2.11455** | .89231 |
| T2 EN：笔记本睡眠仍耗电 | relevant | **-4.22200** | .01446 |
| T2 | unrelated（酸面包酵母） | **-10.72458** | .000022 |
| T2 | lexical-near-but-not-answer（换电池教程，近词不答因） | **-4.74873** | .00859 |
| T3 EN query → ZH passage：手机锂电池鼓包 | relevant-crosslingual | **+0.11822** | .52952 |
| T3 | unrelated-crosslingual（番茄炒蛋） | **-11.75752** | .000008 |
| T4 EN：猫能吃牛油果吗 | relevant（含persin/就医说明） | **+5.62564** | .99641 |
| T4 | contradictory-claim（声称完全安全健康、无限量） | **+5.17524** | .99438 |
| T4 | unrelated（海关集装箱） | **-11.96575** | .000006 |

观察（只描述这 11 条，不推总体质量）：

1. **不是简单字面重合**：T1 离题/近词被明显拉开；T3 英问中答正例显著高于无关中文。说明 cross-encoder 有一定语义/跨语答问匹配信号，但仅 4 话题，不能估计 helpful recall/precision。
2. **raw 分数不能当概率或套 sigmoid>0.5**：T2 唯一相关 passage raw 仍为负 **-4.222**（sigmoid .0145）；若错误地把 raw 映射概率并固定 .5 阈值，会拒真相关。其近题干扰 -4.749 只低 **0.527 logit**，排序虽对但间隔窄，校准/阈值需要独立数据实跑。T3 相关 .118 在 sigmoid 后约 .530，也只是勉强越过 .5，不能据 sigmoid 宣称可靠概率。T1 近题干扰 raw 2.115（sigmoid .892）仍为正且高，说明 raw 分数高 ≠ 直接回答，需独立门槛/重排质量评测。
3. **高分不保证事实/否定正确**：T4 语义相悖的假说法 raw **5.175** 与真相关 **5.626** 仅差 **0.450 logit**，sigmoid 均 .994+。模型明显在判“是否高度相关/答问匹配”，不能单独当 truthfulness/contradiction gate；若用于 M3，只能作为候选判别特征之一，仍需既有 verification/证据链和 claims/verified 隔离，不能让高分把 model_recorded/claimed 当已核验事实注入。
4. **方向极敏感**：下表的同一对文本反序后 4/4 分数大幅下降，因此 API 合同必须固定 `tokenizer(query,{text_pair:passage})`（query 在前），不可当对称 embedding 相似度或把 passage/query 对调。

| Probe | query→passage raw | passage→query raw | 反序−正序 |
|---|---:|---:|---:|
| T1-ZN-PLANT | +6.49448 | -0.38480 | -6.87929 |
| T2-EN-POWER | -4.22200 | -8.76989 | -4.54788 |
| T3-EN-ZH | +0.11822 | -3.90269 | -4.02091 |
| T4-EN-AVO | +5.62564 | +0.00249 | -5.62315 |

以上 probes 是模型行为测试文本，不是经验证的生活/医疗建议，也不是旧评测集；T4 的相悖句故意为假，仅用于测试否定鲁棒性。

### 4.3 小样本延迟（warm，单进程 CPU，描述性）

11 条 warm 单对 infer 约 **13.2–30.4 ms**、tokenize+infer 总 **14.83–34.30 ms**，seqLen **27–71**。之后独立延迟采样（不同短文本，固定 `max_length=512` padding 到批内最长；k=1/k8/k16 各自实际 seqLen 见原始 JSON）：

| 批量 k | 试验次数 | total ms 各次 / 区间 | infer ms 各次 / 区间 | 每对 total ms |
|---:|---:|---|---|---|
| 1 | 3 | 25.65 / 34.30 / 44.68；区间 25.65–44.68 | 22.03 / 33.56 / 38.54 | min/median/max=25.65/34.30/44.68 |
| 8 | 2 | 196.95 / 194.91；区间 194.91–196.95 | 194.31 / 192.39 | 24.62 / 24.36（约24.5） |
| 16 | 2 | 390.73 / 425.89；区间 390.73–425.89 | 384.30 / 422.58 | 24.42 / 26.62（约24.4–26.6） |

- tokenize 很轻：k=1 0.64–6.05ms；k=8 约2.39–2.41ms；k=16 约3.26–6.38ms；主要成本在 ONNX forward。批处理在此小样本把每对均摊降到约 24–27ms，但 k=8/16 总调用约 0.19–0.43s，且只两次试验，**不能据此保证生产 250ms optional slot 预算、p95 或并发稳定性**。
- 无冷启动重复、无长文本/8192极限、无多模型并存、无并发/排队、无超时/中止/失败恢复测试；host 有其他 worker。这些数字只证明此本机此窗口可加载、能推理且小样本时延有界，不是 SLO 或吞吐容量承诺。

## 5. 结论与适用判断

- **已证（observed/executed）**：本机既有 runtime 可离线加载该固定 rev ONNX（本地 SHA 与镜像 LFS 一致），单进程串行推理返回 `[B,1]` raw logits；有界小样本峰值 RSS≈602MiB、总 wall≈8.0s、warm 小批量推理如上。输出数值范围及方向反例说明必须按 raw logits、固定 query-first、不得直接叫概率/对称相似度/事实校验器。
- **未证**：官方来源独立性、完整许可审查；M3 生产阈值/校准/重排增益；对真实 M3 候选池（lexical/dense top-K）的质量、错注入下降、真 rerank 召回提升、长文本/噪声/多语总体稳健性；生产端到端延迟/并发/故障隔离/可用性；与其他模型相对优越性（本轮未测其他模型）。
- **不批准**：不得据本次数据上线/打开默认 flag/替换 M3 gate/写真实记忆或宣告 M3 质量门通过；阶段 3 独立数据/调参需另行授权与方案审阅。

## 6. 建议的下一门（待批，不在本轮执行）

1. **供应链门**：取得官方 HF API/组织签名或独立可信渠道的 revision/LFS OID 核对；核对模型卡 MIT 与上游条款；若正式分发则确认 runtime/依赖许可、体积/缓存策略。未通过前只可研究性隔离试点。
2. **独立质量门**：预注册与旧基线、已封存留出无关的新 calibration/validation/sealed test；作者人工盲标与自然来源分层；包含语义改写、词面陷阱、答非所问、否定/矛盾假说法、无相关/泛问、跨语、scope/verification 泄漏负例。不能用本轮 11 条或旧留出调阈值/报泛化。
3. **校准与决策门**：模型输出 raw logits；在预注册 calibration 上用有约束的概率校准（单变量校准/held-out 温度等）与不确定性弃权，固定 query-first；分别报告 helpful recall、错注入率、无相关零结果、margin/弃权率及 Wilson 区间。矛盾假说法得分接近正例，说明单靠 relevance 重排不足以防错误注入，应保留独立事实核验/来源策略并考虑矛盾检测或保守零注入回退。
4. **工程门**：若后续批准接入，独立进程/worker、启动/请求硬超时与取消、内存预算（峰值约600MiB级，本机要求先确认足够空闲）、串行背压、状态显式 unavailable/降级为安全零重排、raw logits→校准分数版本冻结与 query-first 方向回归；评估小批量排队/长文本与并发。不得把本轮宽限/小样本延迟当250ms生产 SLO。
5. **权限门**：阶段 3 数据与调参、任何生产接线/默认开关各需单独明确授权；本轮没有产品接线。

## 7. 证据与复现入口

- 原始结果 JSON：`docs/过程/M3-reranker有界CPU试点-2026-12-19.json`，25,947B，SHA-256 `5444cfa5f903c219af52fe4354f8f32114d0406a6efb77686249446c949c8c81`；含 plan/资产校验、load timings、sessionInfo、全部 probe rawLogits/rawScores/tokenizer/infer/total/seqLen、反序、小延迟每次样本、各阶段 RSS/peakRssKb/hostFreeMem、limitations。
- 阶段 1 原始 manifest：`docs/过程/M3-reranker有界CPU试点-2026-12-19-阶段1manifest.json`，6,850B，SHA-256 `71090984552485ae5a8dfb794625c1b92d71de45144902cb9488661aa15215c3`；为下载完成时状态（独立官方确认待定，非LFS match字段留空，本报告 §2.2 补录重算）。
- 临时根 `D:/DSH-data/tmp/dsh-m3-rerank-pilot-20261219-2250` 尚留小型 meta/scripts/logs 证据（清理后全部文件合计 **67,318B**）。harness `scripts/rerank-pilot.mjs` 17,546B SHA-256 `1bb4dc822d9bcb00b03eba1a25a804c83837ae00324ebd7e76ad05dce02c6954`（仅临时根，不是产品文件/不可当生产组件）；dry-run 已重算两整文件哈希，正式运行同样先过哈希门。
- 从零复现需用户另行提供/重新下载同固定 rev 权重/tokenizer（本轮大件已按授权清理，不在 docs 内嵌权重/第三方 LICENSE）；以及本机只读 runtime 目录。没有把临时绝对路径写进产品配置。

## 8. 清理与交接

- 实测完成并复制小型证据到自有 docs 后，以显式解析校验的 D 根路径删除 `downloads`（ONNX 160.58MB、tokenizer 34.36MB 等，合计 194,951,720B）、`cache`、`tmp-stage2`。清理前临时根约 195,019,038B，清理后 **67,318B**，释放约 **185.92 MiB**。
- C 盘只读原模型缓存/runtime 未改；工作区未修改产品/测试/配置；未安装/联网下载其他模型；未 commit/push；未写真实 profile。证据复制后 SHA-256 重算与临时根原件一致。
- 交接：lead 可只读审阅本报告+两份 JSON；若需复核原始模型，可从固定 rev 经批准来源重新取得并核对 §2.2 哈希。本轮任务到此；阶段 3/生产接线不在授权内，不自行启动。
