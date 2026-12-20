# M3 独立质量研究：真实本地 reranker 三臂对照（Stage 3）

- 日期：2026-12-20（Asia/Shanghai；证据时间戳为 UTC）
- 责任子代理：m4-arch（实验与自有纯策略模块；不是生产接线/上线批准）
- 范围：仅批准模型 hindsight-ai/hs-rerank-1 固定 revision 的本地 CPU 研究性推理；合成小样本质量评估；不修改生产检索/装配/配置，不提交，不安装依赖，不调用远程 judge。
- 原始真实结果：[M3-reranker-stage3-真实结果-2026-12-20.json](./M3-reranker-stage3-真实结果-2026-12-20.json)（2,249,275 B，SHA-256 b65dd078c40397792035efdd13cad0c0fc076816f4c928a357a8ad24eb131c4c）。

> 结论先行：**默认启用/自动信任注入为 NO-GO；只支持默认关闭的离线影子/实验性试点继续验证，不能宣称 M3 质量门通过。** 纯 raw-logit 策略臂相对当前无 reranker 注入显著更干净，但在从未用于调参的封存集上仍有 2/36 次误注入（5.56%，Wilson 95% CI 1.54%–18.15%），并漏掉 3/26 个相关查询。它不是“零错误修复”，也不能证明生产安全。

## 1. 授权、来源与许可边界

- 用户授权仅使用本机只读缓存的批准模型 hindsight-ai/hs-rerank-1，rev 6bc7caf42bfcd5873ed76309cd0785cb1f550f51；或经审来源取得其 ONNX。禁止其他模型、远程 LLM judge、凭据/API、全局安装、改真实 .exp/profile/缓存、修改生产代码/git 提交。
- 官方 huggingface.co 直连在本机超时，未能取得独立官方 OID。本轮与阶段 1 相同，经第三方镜像 hf-mirror.com 的固定 revision 路径取到 D: 隔离临时目录；**不声称官网直连**。实际文件整文件本地重算摘要与阶段 1/镜像 LFS 元数据一致后才加载：
  - onnx/model.onnx：160,582,339 B，SHA-256 c866580692c6bf274b11ca622db4329f4cbfd6f08f96af964badc31d748ef243。
  - tokenizer.json：34,363,188 B，SHA-256 609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f。
  - 小文件配置/README 与只读原缓存及镜像 tree OID 在阶段 1 已核对；本轮未改原缓存。
- 运行时是只读已有 C:/Users/yh/.dsh/memory/runtime（@huggingface/transformers 4.2.0，onnxruntime-node 1.24.3）；Node v24.22.0；仅 CPU。研究性 ONNX 读取**不随产品分发**。模型卡声明 MIT 但仓库无独立 LICENSE 文件；未作法律保证，上线分发前须独立核对模型/运行时条款。
- EmbeddingGemma q8 本地资产只用于重放当前 M3 生产 hybrid 的 dense 通道（embeddinggemma-300m，q8-mean-5090578d9565，768 维）；不是本轮新批准或新下载的 reranker。
- 未安装新包、未联网获取其他模型、未读/复用旧 baseline/holdout 标签调参。临时工作根为 D:/DSH-data/tmp/dsh-m3-rerank-stage3-20261220-0940；所有实验 SQLite/cache 均在 D: 临时子根，运行后各自 finally 删除；结束时已删除 download 权重与 cache（约 194.95 MB downloads 及空/临时 cache），保留约 2.7 MB 的小型原始 capture/log/script 证据作审计，没有残留自有模型进程。

## 2. 独立数据集与冻结

本轮新建两个主题互不重叠的合成集；旧 baseline、旧 holdout 及旧标签只作为历史，不用于本轮参数选择或评分。新标签只存在单独 labels 文件中，绝不送入 SQLite embedding、模型输入、生产检索或查询上下文。两个集在**本轮首次 reranker 推理之前**冻结（frozenAt 2026-12-20T01:52:32.128Z；freeze manifest SHA-256 95bbd1c8c9f58225c774978b928af2214c5a9f15211302bd620155dc76260d57）。

| 集 | 用途 | items | queries | 正例对 | 类别（每类查询数） | corpus SHA-256 / labels SHA-256 |
|---|---|---:|---:|---:|---|---|
| calibration | 唯一可拟合策略参数的集合 | 40 | 36 | 26 | 语义改写 10、词面陷阱 8、多语 4、长段 4、无相关 5、泛句 5 | ea4d6673a4d4cc9c6b0792c17fa3ec23ab2c198ae588aef2fc858e98eeb8f263 / 1139731d6afab1c3b268c2f611ce40f8eef82b1f2cd58ad2e4703a70a815d21f |
| sealed | 策略冻结后仅作最终一次性评分，不用于阈值/早停/选型 | 40 | 36 | 26 | 同上（全新主题与词面） | 720da3b9db3ca8c77ad6d1093f576d8b48d1c8dc95c09c45433a51b895faa38a / ba2e30b191b61287158ff2824f160e7611d7af04ef9eb70170d6c1dbc753b7b0 |

证据限制（必须与成绩一起读）：

- 这是作者自编的合成/半模板化数据，少量主题、每条标注作者主观定义“相关答案”；不是自然流量、独立标注者金标或多标注者一致性研究。标签设计者同时设计策略，存在共模板/乐观偏差风险；我们不把结果外推到真实用户分布。
- 合成 fixture 经真实 M3 SQLite schema 写入，必须适配 schema 上限，未修改冻结 corpus/labels 字节：calibration 中 c19（decision）原缺 statement，以 summary 137 字符填 statement；c20 summary 304→存300+statement尾4；c21 320→300+statement尾20。sealed 中 h19 summary 312→300+statement尾12；h21 337→300+statement尾37。raw rerank passage 由实际入库字段拼接，限制披露于 capture/final JSON。长段仍仅约 300–337 字符级，**未测超过模型 512 token 的截断**；适配本身可能影响分数。
- 标签分离不防止作者记忆；防泄漏依赖预先落盘 SHA、策略清单冻结、sealed 仅成功评分一次及脚本只从 calibration 选参。calibration 的选择结果与 sealed 的错误都完整披露。

## 3. 真实管线与三个评估臂

在隔离 SQLite M3 存储写入 40 个 verified artifacts，真实 EmbeddingGemma 建立持久向量（索引 ready、embedded 40、failed 0、remaining 0）；用与生产相同的 createM3AssociationProvider 对每 query 运行真实 hybrid（当前无 reranker 的 dense-calibrated 路径，含已修复的泛句 guard）。捕获 trace.gate 的最多 16 个入池候选；本轮新本地引擎把该 query 的生产语义文本放前、候选 passage 放后送 hs-rerank-1 ONNX，取得每对原始 logits。引擎只读研究进程内加载，生产无任何接线。

1. **currentProductionHybrid**：真实当前生产行为（无 reranker），同 query 捕获的 selectedIds。
2. **productionNativeRerankerAdapter**：把真实 raw logit 通过显式 sigmoid 适配为概率交给现有 retrieval 的 models.rerank 路径（重跑真实 provider 但模型在进程内，命中同一 raw 对缓存）。它用于观察现生产概率阈值风格会怎样；**不是已上线行为，也不与生产 sigmoidIfNeeded 边界完全等价**：生产 sigmoidIfNeeded 把 [0,1] 范围内的 raw 直接当概率，而本适配统一 sigmoid；校准中存在此类 raw，故两者在边界区间会分歧。权重未接入产品。
3. **rerankerPolicyV1**：离线纯函数 applyRerankerPolicy 只针对 real captured raw logits 做接受/弃权决策，不改检索，不写库，不调用模型。raw logits 为无界实数且**不是概率**；sigmoid(raw) 仅作诊断，不参与策略阈值。只有在 rerankStatus='ok'、modelKey 完全匹配 profile、raw logit 有限时才可能接受；degraded/unavailable/model mismatch 一律弃权，不退回 dense/词法注入。maxSelected=1、floorLogit=-4.85、minMargin=0.85；并按冻结 profile SHA 绑定。

指标：helpful@1/@2=前1/2槽含标注相关；MRR@2；cleanCorrect@2=相关查询有命中且所有选中项均为相关（相关正 query 只有1个目标）；wrongInjectionQueries=任何选中项不属于期望真值集合的 query 数（含无相关被选）；slots=总选中槽，relevantSlots/wrongSlots；slotPrecision=relevantSlots/slots；cleanZeroOnNoRelevant=无相关查询上零选中的比例（no_relevant 5 + generic 5，共10）。Wilson 95% 区间仅作边际描述，非多重比较/显著性检验；两臂配对同一查询，不宣称差异统计显著。

## 4. 校准（Sealed 前完成）

grid：floorLogit ∈ [-8,2] 步长 0.05（201档）× minMargin ∈ [0,4] 步长 0.05（81档）=16,281组合；maxSelected=1。选择目标优先干净正确/零错误注入与安全余量，不把是否多召回一个脏槽当改进。仅用 calibration 的 36 条标签/stored raw logits。最终冻结 profile：profileId m3-reranker-stage3-v1-calibration-selected，scoreSpace raw-logit，maxSelected 1，floorLogit -4.85，minMargin 0.85，modelKey hindsight-ai/hs-rerank-1|6bc7caf42bfcd5873ed76309cd0785cb1f550f51|onnx-raw-logit。profile SHA-256 a1b69b844466cb222e3b1598331dfa01adbaf0de90adeabc2127dbd25e5441af（10369 B）；冻结后未改。

Calibration 三臂（同一组 36，仅用于校准，不当作独立测试成绩）：

| 校准臂 | helpful@1 | helpful@2 | MRR@2 | cleanCorrect@2 | cleanZero(无相关) | wrongInjection | slots (相关/错) | slotPrecision |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| currentProductionHybrid | 19/26 | 23/26 | .8077 | 0/26 | 3/10 | 31/36 (.8611) | 62 (23/39) | .3710 |
| productionNativeRerankerAdapter | 19/26 | 20/26 | .7500 | 12/26 | 10/10 | 8/36 (.2222) | 28 (20/8) | .7143 |
| rerankerPolicyV1 | 23/26 | 23/26 | .8846 | 23/26 | 10/10 | 0/36 | 23 (23/0) | 1.0000 |

- 校准全量拟合面上 policy 无误注入，但这正是被 grid 选择的乐观值。**留一法 LOO（36折）**红项：各折重选出 5 个不同 profile（floor -4.95..-4.65，margin 0..1.2）；合并 LOO 结果 helpful@2 23/26、cleanCorrect@2 23/26、cleanZero 10/10、slotPrecision 23/24=.9583，**wrongInjectionQueries 1/36=.02778（Wilson95 .00492–.1417）**。说明全量校准零错误对样本扰动并不稳健；不能拿 IN-SAMPLE 0/36 当保证。后续 sealed 确实出现 2 个误注入，与 LOO 的警示一致。
- 校准中 target 未进 gate 上限：raw gate 覆盖 target 24/26；S04 为 baseline unbound、P02 baseline not-needed，两者不是被策略拒绝而是最初候选池就没有目标；policy 的 helpful 上限受此继承限制。校准 native 的 8 个词面陷阱全选了正确+陷阱（helpful@2 8/8 但 cleanCorrect 0，wrong 8），多语仅选中且正确1/4，另3被拒；这不是可靠答案过滤。

## 5. Sealed 一次性最终结果

策略/profile 冻结后只成功评分一次；sealed 标签未用于任何参数、阈值、早停或候选增补。下面是封存集的全部36条（26正、10负）结果，不隐藏错误/弃权/漏答。

| Sealed 臂 | helpful@1 | helpful@2 | MRR@2 | cleanCorrect@2 | cleanZero(无相关) | wrongInjection | slots (相关/错) | slotPrecision |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| currentProductionHybrid（当前真实） | 18/26 | 26/26 | .8462 | 0/26 | 3/10 | 33/36 (.9167) | 66 (26/40) | .3939 |
| productionNativeRerankerAdapter（概率适配概览） | 18/26 | 22/26 | .7692 | 14/26 | 10/10 | 8/36 (.2222) | 30 (22/8) | .7333 |
| rerankerPolicyV1（纯 raw-logit 策略） | 23/26 | 23/26 | .8846 | 23/26 | 9/10 | 2/36 (.0556) | 25 (23/2) | .9200 |

Policy 臂 95% Wilson 区间：helpful@2/cleanCorrect@2 23/26=.8846 [.710237,.959968]；wrongInjection 2/36=.05556 [.01537,.18145]；slotPrecision 23/25=.92 [.750335,.97778]；cleanZero 9/10=.9 [.595844,.982124]。旧生产 wrongInjection 33/36=.9167 [.78173,.971252]，slotPrecision 26/66=.3939 [.285028,.514518]，cleanZero 3/10 [.107789,.603227]；native wrong 8/36=.2222 [.117162,.38085]，slotPrecision 22/30=.7333 [.555517,.858175]，cleanCorrect 14/26=.53846 [.354576,.712444]。宽区间和小样本意味着不能把点估计当自然流量精确率。

### 5.1 按类别（Sealed）

| 类别(queries) | 当前生产：helpful@2 / cleanCC / wrong / slots | native适配：helpful@2 / cleanCC / wrong / slots | policy：helpful@2 / cleanCC / wrong / slots / 状态 |
|---|---|---|---|
| 语义改写10 | 10 / 0 / 10 / 20 | 10 / 10 / 0 / 10 | 10 / 10 / 0 / 10（全选中） |
| 词面陷阱8 | 8 / 0 / 8 / 16 | 8 / 0 / 8 / 16 | 6 / 6 / 1 / 7（7选中、1弃权） |
| 多语4 | 4 / 0 / 4 / 8 | 0 / 0 / 0 / 0（4全被拒） | 3 / 3 / 0 / 3（3选中、1弃权） |
| 长段4 | 4 / 0 / 4 / 8 | 4 / 4 / 0 / 4 | 4 / 4 / 0 / 4（全选中） |
| 无相关5 | 0 / 0 / 5 / 10 | 0 / 0 / 0 / 0（5全零选） | 0 / 0 / 1 / 1（4弃权、1误选） |
| 泛句5 | 0 / 0 / 2 / 4（3 not-needed） | 0 / 0 / 0 / 0（2被拒、3 not-needed） | 0 / 0 / 0 / 0（2弃权、3 not-needed） |

关键解读：

- **当前生产 helpful@2=26/26 是危险的漂亮数字**：每条相关查询都选了错项（cleanCorrect 0/26），错注入33/36，无相关5/5都注入，另有2条泛句在泛句 guard 后仍被选入；仅10条无相关中3条干净。旧 M3 的主要问题不是找不到正确，而是没有安全拒绝与槽位净化。
- Native概率适配改善干净度（14/26 clean、错注入8/36、无相关全净），但词面陷阱8条全部仍选“正确+陷阱”，而且4条多语全部被拒。raw 负 logit 不一定无关（例如 HM03 raw -2.918561 排1正确、与下名领先4.097，仍被概率 sigmoid≈.051 远低于 .35 而误拒）；raw logits 与概率边界混淆是实际风险，不能把该适配当已验证修复。
- Policy在独立集上 cleanCorrect 23/26 对旧0、native14；错注入2/36 对 old33、native8；槽精度.92。相对改进是真实的、跨三臂一致方向；但仍有真误注入且召回不满，下一步不是直接默认on。
- Policy outcomes：helpfulClean 23；helpfulWithWrong 0；missedCleanZero 2；missedWithWrong 1；negativeCleanZero 9；negativeWrongInjected 1。helpful@1=helpful@2=23，所有正确选择都是单槽干净命中；每个miss都显式。528候选 decisions：select 25、abstain 503；原因 raw-logit-accepted 25、max-selected-reached 375、ambiguous-margin 1、top-not-accepted 120、below-floor-logit 7。

### 5.2 Policy 的全部失败案例（真实 raw logits）

1. **HL05 词面陷阱——误注入错陷阱（false positive）**。用户问“墙上贴的壁纸鼓了几个包还能压平吗？”；标签 h15。raw top1 是错陷阱 **ht05=5.456816**（领先第二名1.685887≥.85，且过floor），正确的 h15=3.770929 仅第2 → 策略选 ht05。模型被高词面重叠/题材陷阱骗过，不是安全弃权。
2. **HN05 无相关——family false positive**。用户问“阳台种的薄荷叶子越长越小怎么办？”；标签空。top1 h20（龟背竹叶缘棕脆相关记忆）raw **-4.611732**，虽为负仍高于 floor -4.85，第二名 h25 -8.054276，领先3.442543≥.85 → 策略选 h20。语义邻近但非答案；“负 raw”不是自动安全。这说明只用单一绝对分与top-leading margin 仍可能把低分近邻放行。
3. **HL01 词面陷阱——安全漏答/弃权**。问“窗帘拉起来卡住一顿一顿的，轨道里掉进什么了？”；标签 h11。raw top1 确实正确 **h11=6.617213**，但第二错陷阱 ht01=6.355459，差距仅 .261754<.85 → 策略 abstain ambiguous-margin。宁缺不错但召回损失。
4. **HM02 多语——安全漏答/弃权**。英文问“Why are the leaf edges of my Monstera turning brown and crispy?”；标签 h20。raw top1 正确 h20 但 **-5.882979 < floor -4.85**（差1.032979），第二大 -7.200509；策略 below-floor-logit 弃权。低 raw 正例被 floor 截掉，与多语/跨语言得分偏移一致；校准选择无法兼顾而 sealed 罚分。

结论：失败不只是“弃权多”，还包括两种不同机制的**错误接受**（词面陷阱、语义近邻无相关）。在没有更大独立数据和更强判别前，不满足把误注入风险直接暴露给默认注入路径的标准。

### 5.3 Raw score 诊断（非策略、非修复、不得冒充校准概率）

| 集 | 正例行数/范围（min/median/max raw） | 负例行数/范围（min/median/max raw） | raw argmax top1 cleanCC / wrongInjection | raw 贪心 top2 helpful@2 / cleanCC / wrongInjection |
|---|---|---|---|---:|
| calibration | 24；-4.392574 / 3.209537 / 7.300597 | 472；-14.302456 / -9.871470 / +5.154277 | 23/26；8/36 | 24/26；0；31/36 |
| sealed | 26；-5.882979 / 3.554466 / 7.456127 | 502；-12.040932 / -9.378302 / +6.355459 | 25/26；8/36 | 26/26；0；33/36 |

- sigmoid 压缩后正例概率可低到 .00278（sealed min raw -5.88298），负例概率可高到 .998266；raw 正负范围高度重叠。raw 单调排序强但无置信门会误选近邻/陷阱；贪心取两槽更是每条触发正查询/多条负查询都带错。不能把 raw argmax 当注入策略，也不能用旧留出/本轮 sealed 标签再调阈值。
- native适配的 sigmoid 诊断仅解释现概率阈值风格问题；raw logits 可用负值表达相关分数，所以要用 raw 空间的校准阈值/接受规则，而不是假设“分数<0就无关”或“raw 0..1就是概率”。

## 6. 时延、内存与资源（诊断观测，不是 SLO）

共享主机 i5-12450H 级 8核12逻辑/16.86GB，其他 worker 同时工作；空闲内存波动大（calibration host free 约2.6GB→0.91GB；sealed 约2.79GB→0.34GB）。使用宽限实验配置：deadlineMs 60000、embedding requestTimeoutMs 90000、startupTimeoutMs 120000、coordinator 90000；OpenAI/DSH 生产 retrieval 的默认可选 provider timeout 250ms **远小于**本次单查询 CPU 重排耗时。因此以下只证明本机实验成本，不是生产时延达标，亦不是分位稳定性/吞吐压测。

| 计时毫秒 | Calibration | Sealed |
|---|---:|---:|
| 总墙钟（含初始化/索引/所有查询/收尾） | 118,065.28 | 130,712.60 |
| setup（创建隔离库） | 858.69 | 1,094.71 |
| embedding provider 创建 | 5,364.46 | 8,193.11 |
| 索引/嵌入40条 | 24,465.01 | 27,649.79 |
| reranker 加载（含 require/tokenizer/model） | 5,369.61 | 6,032.08 |
| warmup | 26.17 | 28.98 |
| 当前生产 hybrid provider 每查询（中位/p95/max） | 371.27 / 625.30 / 733.17 | 407.92 / 765.12 / 1,034.59 |
| native 概率适配 provider 每查询（中位/p95/max） | 631.67 / 1,034.26 / 1,049.66 | 680.78 / 947.14 / 949.81 |
| raw 重排 scorePairs 每查询（中位/p95/max；不计该查询 query embedding） | 1,313.32 / 2,291.46 / 2,460.14（31条触发） | 1,390.12 / 1,841.31 / 2,092.41（33条触发） |
| 每查询 query embedding 调用（中位/p95/max） | 469.48 / 732.21 / 975.92 | 511.80 / 811.63 / 833.18 |

- Reranker 累计：calibration 32 calls、497对、infer 47,048.92ms；sealed 34 calls、529对、infer 47,678.84ms（每对约25–26ms amortized，16候选仅重排就常为秒级）。本实验为统计计入 native/baseline 重复查询调用，cache命中496/528等是重复对复用，非生产缓存。
- 进程内存：calibration peakRSS 853,164 KB≈833 MiB；sealed peakRSS 747,916 KB≈730 MiB；RSS start→end calibration 63,352,832→648,040,448 B，sealed 63,287,296→728,195,072 B，且 cleanup 后回落（calibration rssAfterClose 462MB等级；sealed 462,012,416 B）。这仅是 Node harness 的 RSS，包含进程内 reranker；**不包含 EmbeddingGemma 子进程 RSS**。主机空闲内存最低约0.34GB，内存安全余量紧张，不能承诺低内存机器可同时承载两模型。
- Embedding provider counters requested/completed 102/102（calibration）与106/106（sealed），failed/timeouts/cancelled/rejected/lateReplies均0；reranker stats/counters失败/取消未发生。sealed cleanup.removedRoot=true、envRestored true；工作根 dsh-rr3-* 已删、临时权重/cache已清。未测并发重载、压测、长时间稳定性；本轮只两集各跑一次，不是吞吐基准。
- **成本结论**：即使只对至多1个槽做保守 raw-logit 决策，CPU 端到端增量仍把触发查询从约0.4s拉到约0.7s以上（且 raw 重排本身约1.1–2.1s需与 embedding 并行/超时设计）。与250ms可选超时门冲突；若产品接线只会在超时后丢弃/降级为无 rerank（fail-closed零联想），必须显式标降级且测真实宿主，不得假装注入了重排结果或因此拖垮稳定规则/工作卡。

## 7. 证据完整性与过程勘误（必须保留）

1. **预封存 policy-freeze 清单抄录错误**。我生成的原始预封存清单 tools/m3-reranker-stage3.policy-freeze.json（1651 B，SHA-256 f44403080c9b8b47f3dfc86c1df985450353093b397180341370edb5c26506f0，frozenAt 2026-12-20T02:21:02.868Z，文件 mtime 02:21:02.888Z）把 calibrationCapture.sha256 误写为 65 个十六进制字符（有效值前误多写一个“6”），不是合法 SHA-256。calibration capture 实际未改：1,155,819 B，SHA-256 a28f6a8589a2000a45494163cb7bb47a3c59b18077b94225d26f25b18c1a8b91e。sealed capture 创建于02:21:11.742Z（原始文件1,203,874 B，SHA-256 c3aeb8c766ea01c3927e1ba9e15f144cefa6c355abd3ae7f3b8982634e818739）也从未改。profile SHA与selector SHA保持冻结值。
2. **纠正方式与顺序**。前两次 report 尝试在摘要校验前失败（未读 sealed 标签评分，未写结果 JSON），发现抄录错误；在得到任何 sealed 评分前新增：
   - tools/m3-reranker-stage3.policy-freeze.erratum.json（2782 B，SHA-256 2ca51c4fce0231acfb1d7df3741c70cd5d4f6d897da19e0435f25d117e040a6f，recordedAt 02:26:04.084Z）记录原值/修正/证据/先后声明；
   - tools/m3-reranker-stage3.policy-freeze.corrected.json（2096 B，SHA-256 4ca7392254c987eeac935fdbdb4e04afe669c4f6aad506233cbba688f5d030c1）只改该字段为64位实际值并引用 erratum；除新增 erratum 指针外与原始清单 deepStrictEqual。**原始清单保留 byte-for-byte，不伪造未改动的预注册**。
   - 唯一成功的 sealed 评分报告 evaluatedOnceAt=2026-12-20T02:26:31.825Z（createdAt 02:26:31.823Z），晚于纠正时间；报告绑定原始/erratum/修正摘要及两次 capture 哈希。之后未再评分 sealed，未动 profile/阈值/标签。上面第7.1–7.2是流程缺陷透明记录；不把“修正错误清单”包装成模型结果改善。
3. **评分后对自有纯模块的等价性小修补（披露）**。首次完成评分后，测试发现 validateRerankPolicy(profile) 返回的规范化对象 maxSelected=1 时含 secondFloorLogit:null/secondMinMargin:null，再传 applyRerankerPolicy 会被二次 validate 以“second-slot thresholds only maxSelected=2”误拒；即验证过的输出不可直接重入。已将校验允许这两个字段为 null（仍拒 maxSelected=1 时非 null 二槽阈值），新增 RRP-08 验证 raw/validated 的 selectedIds、decisions 相同。此次补丁仅修输入规范化幂等性，不改任何排序/阈值/决策逻辑；最终报告 JSON 是补丁前已生成的原始评分，重放测试使用补丁后模块对报告内 raw rows/profile 计算 selectedIds 与报告逐条一致（RR3-09）。因此须诚实说明：**评估时策略源代码 SHA 曾为 a0655d4dda5e5069fcba3990561b84259ba3a18b290814d294b96c4c3612389f，最终磁盘 SHA 为 b57a1eceae9ea94412dc2ce0688f50160434017a121ed5a65a2770cb32357616**；原始清单未绑定该模块哈希，仅绑定 profile与selector；没有重写报告/重新评分 sealed。后续若正式产品化应重新冻结源代码与重跑独立复验。
4. **可复跑与防重复调参**：报告脚本仅以 corrected/erratum/原始 SHA、profile、selector、captures 验证后生成报告；已有最终 JSON 不应被覆盖或用 sealed 调参。纯函数/证据回归可重跑不发新模型推理；真实 capture 可复跑需要重新以批准来源取权并核整 SHA，且任何新尝试应作为新实验不能偷偷替换本轮结果。报告脚本/测试亦非预先冻结对象，后续只做校验性补测，不改模型结果。

## 8. 风险、未证边界与下一步门禁

- **质量门未过**：政策臂2个误注入（1个词面陷阱、1个无相关语义近邻）与3个相关漏答；CI宽（小 n）。误注入是用户体验/信任风险最高类，不能用平均召回提升抵消。已实现的是“好得多的保守候选”，不是经过生产验收的安全分类器。
- **数据**：作者合成、两组各40条/36 query规模很小；同源模板、主题有限、标注单一；存在校准选择过拟合（LOO1/36 wrong）及校准真零错误、sealed非零的泛化落差。无自然流量/真实用户任务分布/长尾歧义/多语言更大样本；未做正式显著性检验、校准概率(ECE)或假设检验多重校正，勿过度解读置信区间。
- **机器与模型**：仅单模型固定 rev、单一CPU/软件栈；raw logits依赖tokenizer/runtime/hardware/量化版本，换运行时/硬件是否保持同一 profile 未知，profile只绑定modelKey未绑定runtime版本；不同模型、远程judge、重训练/拟合未测且需新批准。无并发、取消/超时注入、长稳、端到端真实DSH宿主时延门/内存门证明。模型卡MIT声明未独立法律核验。
- **架构**：只评 top≤16 M3 gate候选，未绕过初召回漏项；native arm只概览现有概率阈值，不等同已验证的raw-logit生产接线；策略纯函数未接主链路、无持久运行状态。长文本截断只测约300字符适配，未测8192上下文能力/512 token截断边界。Reranker打分是“query-passage相关性”，不证明事实真伪、不产生用户指令权威、不替代证据/受保护规则；即便将来接线也只能非指令参考并保留来源/版本/provenance与降级显式性。
- **下一步（建议非既成授权）**：
  1. 默认关闭、离线影子/研究模式；生产保持当前状态直到有真实宿主集成审查。任何试点需 lead 批准并先解决 raw logits 传递、显式失败/超时降级、不把raw当prob、最大候选、严格预算/延迟、遥测不记敏感原文、可回滚开关。
  2. 扩更大独立数据：新主题/自然任务、独立标注/双盲、多语（含低raw正例与负例），强化近邻无相关与字面陷阱；用分组cross-validation选阈值，保留全新真正封存集一次性验，报告误注入、cleanCorrect、漏答、弃权率、按类别/语言/长度与置信区间。不得用本轮 sealed 调参。
  3. 研究更强判别信号（相对分布、多特征校准、是否直接回答问题而非同主题、词面陷阱识别），并复核现生产 sigmoidIfNeeded 概率边界；如用不同模型/远程需独立批准与许可核验；真实宿主时延/内存与并发验收另立门。
  4. 若诚实召回不足，宁可多弃权/零注入也不要放宽到脏槽；生产默认优先规则/工作卡，不受联想挤压。

## 9. 可复跑命令与交付文件清单

纯函数/证据回归（无模型加载、无 sealed 重评、毫秒级，34/34通过约0.7秒）：

```powershell
. 'D:\DSH-data\bin\use-d-data.ps1'
node --test --test-reporter=spec kernel/tests/m3-reranker-policy.test.mjs kernel/tests/m3-reranker-stage3.test.mjs kernel/tests/m3-relevance-calibration.test.mjs kernel/tests/m3-relevance-holdout.test.mjs
```

本轮真实模型运行历史命令（权重大件已清，不在本次收口重跑；需经批准重新获取核SHA并确保全部temp在D隔离目录）：
- capture calibration/sealed：node tools/m3-reranker-stage3-capture.mjs --split <calibration|sealed> --runtime-dir C:/Users/yh/.dsh/memory/runtime --embedding-model-dir C:/Users/yh/.dsh/memory/models/embeddinggemma-300m --model-dir <D隔离重取已核SHA目录>/hs-rerank-1 --work-root D:/DSH-data/tmp --out <D隔离日志>/<split>-capture.json。
- 校准入参选/冻结：node tools/m3-reranker-stage3-select.mjs --capture <ROOT>/logs/calibration-capture.json --out tools/m3-reranker-stage3.profile.json（历史一次；最终 profile 已存在，脚本拒绝覆盖）。先 policy-freeze（原件/erratum/corrected）后 sealed 一次性评分：node tools/m3-reranker-stage3-report.mjs --calibration <ROOT>/logs/calibration-capture.json --sealed <ROOT>/logs/sealed-capture.json --out docs/过程/M3-reranker-stage3-真实结果-2026-12-20.json。

| 交付文件 | 字节 | SHA-256 |
|---|---:|---|
| kernel/continuity/relevance-reranker-policy.js（最终，含等价幂等性修复） | 11,830 | b57a1eceae9ea94412dc2ce0688f50160434017a121ed5a65a2770cb32357616 |
| kernel/tests/m3-reranker-policy.test.mjs（8 tests） | 8,276 | ef60ecd4abcd6becc2e2a0b0f20fa99d03c0a4e1f42b2d5fc6d2d97066e443c3 |
| kernel/tests/m3-reranker-stage3.test.mjs（9 tests，含证据/错误重放；不加载模型） | 20,806 | 8b6b502e0e2b85eb322013383f73f6465ee32a79958ca58556e19769b8170893 |
| tools/m3-reranker-stage3-engine.mjs | 8,646 | ffbc6a65aaa10bdefacf3ab008bafe7e91d058dd486cb8091860b9cb7508f8b7 |
| tools/m3-reranker-stage3-eval.mjs | 11,387 | 74e55d2395384e44db58a6388def51c999c4a763c4f094f9c3e57f09674c2d6c |
| tools/m3-reranker-stage3-capture.mjs | 26,098 | d91f34f25b996d3ba81ea1c83df5cace97777bc72f7ca1e5e329e9e021b5b1b4 |
| tools/m3-reranker-stage3-select.mjs（仅校准） | 11,350 | 5937681b9249fdbdafe0c570d591365d570fc65d8bd843527d8ce436bd4bf0c2 |
| tools/m3-reranker-stage3-report.mjs | 8,723 | 015bef03c76cf17195f347697db3e6e35cd508e5fba1abda0e798d5c7f7f9b00 |
| tools/m3-reranker-stage3.freeze.json | 2,309 | 95bbd1c8c9f58225c774978b928af2214c5a9f15211302bd620155dc76260d57 |
| tools/m3-reranker-stage3.calibration.corpus.json | 20,161 | ea4d6673a4d4cc9c6b0792c17fa3ec23ab2c198ae588aef2fc858e98eeb8f263 |
| tools/m3-reranker-stage3.calibration.labels.json | 2,215 | 1139731d6afab1c3b268c2f611ce40f8eef82b1f2cd58ad2e4703a70a815d21f |
| tools/m3-reranker-stage3.sealed.corpus.json | 20,119 | 720da3b9db3ca8c77ad6d1093f576d8b48d1c8dc95c09c45433a51b895faa38a |
| tools/m3-reranker-stage3.sealed.labels.json | 2,267 | ba2e30b191b61287158ff2824f160e7611d7af04ef9eb70170d6c1dbc753b7b0 |
| tools/m3-reranker-stage3.profile.json（封存前拟合冻结，未改） | 10,369 | a1b69b844466cb222e3b1598331dfa01adbaf0de90adeabc2127dbd25e5441af |
| tools/m3-reranker-stage3.policy-freeze.json（原始缺陷清单，原样保留） | 1,651 | f44403080c9b8b47f3dfc86c1df985450353093b397180341370edb5c26506f0 |
| tools/m3-reranker-stage3.policy-freeze.erratum.json | 2,782 | 2ca51c4fce0231acfb1d7df3741c70cd5d4f6d897da19e0435f25d117e040a6f |
| tools/m3-reranker-stage3.policy-freeze.corrected.json | 2,096 | 4ca7392254c987eeac935fdbdb4e04afe669c4f6aad506233cbba688f5d030c1 |
| docs/过程/M3-reranker-stage3-真实结果-2026-12-20.json（一次性真实三臂+完整rawCaptures） | 2,249,275 | b65dd078c40397792035efdd13cad0c0fc076816f4c928a357a8ad24eb131c4c |
| docs/过程/M3-reranker-stage3独立质量研究-2026-12-20.md（本报告） | 最终大小/哈希见交付回执 | 不把自身哈希写入自身 |

未提交 git；未改生产 retrieval/association/plugin-runtime/settings/真实 .exp/profile/配置；临时 D 工作根仅留小型日志/脚本/元数据证据（原始 capture 哈希同上，权重与 cache 已清）。四项测试合计34/34通过（0 fail/0 skip），其中 m3-reranker-policy 8项、m3-reranker-stage3 9项、旧自有 relevance-calibration 12项、旧自有 relevance-holdout 5项；真实模型实验次数为 calibration一次、sealed一次，报告评分仅成功一次（前两次校验失败如前）。

## 10. Lead 独立复核与提交（2026-12-20）

- Lead 对已冻结 profile、selector、原始清单、勘误、修正清单、calibration/sealed 原始 capture 以及最终 policy 模块、测试、结果 JSON、本报告独立重算大小与 SHA-256，和本报告/交付回执一致；原始清单缺陷与修正后清单均保留，未覆盖原始评分结果。
- Lead 没有运行新的模型推理或再次评分 sealed；独立以 D 盘临时路由运行 `node tools/run-tests.mjs --check`，登记后 current 299 / kernel 247、legacy 210、磁盘 509 一致；独立运行 policy、stage3、旧 relevance-calibration、旧 relevance-holdout 四项纯回归 **34 pass / 0 fail / 0 skip，duration 934.716ms，exit 0**。其中 RR3-09 使用最终模块重放原始报告里的 raw rows，并核对全部报告选择与错误案例。
- 上述代码、冻结数据、错误与原始结果已本地提交 `cf78a64`（`research: evaluate opt-in reranker policy on fresh sealed split`）；未推送、未安装。研究模型仍默认 off 且未接生产主链路；**默认启用/自动注入 NO-GO，M3 质量门未过**。
