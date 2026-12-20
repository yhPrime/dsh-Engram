# R10 真实隔离 GUI 验收证据报告（更正+最终成功续篇；截至 2026-12-20T08:12:54.594Z）

> 结论先行：**真实 GUI 成功闭环已发生（rule6）：在 composer 写「请始终用简体中文回复我。」，只真实点击一次“永久记住（规则）”；native deepseek-flash 独立审查真实 pass，后端在同一显式用户提交请求链中通过 G1–G7 自动激活 active，并新增 rule_activation 用户 pin；隔离发布版只读保护规则 provider 实际选中这一条。** AI 优化提示词的真实 GUI 候选→替换→恢复也有证据。所有此前失败与澄清均保留，绝不改写成 pass：1024 两次（旧快照预算）、4096 两次（修订 v2 fresh review）、持久幂等键冲突一次（未调模型）；rule4/5 的 clarify→修订最终文本→确认→fresh review error 仍非通过/active；尚无真实冲突→保留/取代实跑。

## 1. 范围、安全、环境
- 唯一自有隔离 ROOT：`D:/DSH-data/tmp/m4-gui-model-r10-20261220`。自有安装版 DSH desktop 0.3.0-rc.4，隔离 dsh-engram 0.60.0 实体快照（不是真实 `C:/Users/yh/.dsh/profiles/desktop`，未写真实 C:/Users/yh/WorkDeepSeek/.exp）。所有模型输入、规则、记忆皆合成。
- 最后自有实例（真实最终操作所在）**mainPID=12588 / windowId=984966 / origin http://127.0.0.1:63597**，renderer18308、gpu18436、utility12148、Node host7052；新启动 08:01:45Z，仅为自有进程重启；早先 main12876/window1902114 为历史。未改真实profile、未触碰用户窗口。启动日志 `link:<repo>` 是误导显示，实际加载经核验为 ROOT/home/profiles/desktop/node_modules/dsh-engram 的隔离实体快照。
- 模型 key 只从 repo 根 key.txt 读入启动 shell 的临时子进程环境，finally 清除；本报告/manifest及D证据不含 key、host token、Cookie 或 credentials。启动用 `--user-data-dir=ROOT/electron`，DSH_HOME/AGENTS_HOME/ENGRAM_DATA_DIR/TEMP均隔离在D；未安装、未推送、未commit、未改真实profile或产品代码；本项目repo只读。

## 2. 三项结果总览
| 项目 | 已实证 | 缺口 |
|---|---|---|
| 输入框下方非模态 UI + 真实 AI 优化 | 真实GUI出现候选、替换、显式恢复；未发送消息、未落记忆 | GUI polish 点击的invocation/tokens无日志/usage，独立API数字不能冒充GUI；历史 setDraft 能力边界沿用M0报告 |
| 规则永久记住：一次真实提交→pass→自动active | **rule6 真实 native pass**；唯一显式 submit_initial 确认；约14ms后active；新增pin；只读provider选中该条；审计/usage/GET/截图齐全 | 审查通过后不要求第二次人工确认（既有设计）；未另发模型turn证下一轮protected card；历史失败保留 |
| 澄清→修订最终文本、冲突→保留/取代 | rule4/5真实clarify→用户编辑最终文本→确认生成v2→fresh review启动；rule5有正常offset规范化证据 | 两条修订v2 fresh review均4096截断error，未通过/active；没有真实冲突→保留/取代实跑 |

## 3. GUI 的 AI 优化提示词：候选→替换→恢复（历史成功证据保留）
- 真实GUI线程 `session-1d3397ea-344a-4043-bc96-f63372723d7e`（隔离默认工作区；经官方RPC命名/预热），原生回复「隔离界面已就绪。」（Lead帧01）。
- 原稿draftA（71字）「请帮我写个发布说明吧，就是那个新版本上线的事情，然后要把时间和影响范围讲一下，还要说如果出问题了怎么回滚，尽量简洁一点用三条说清楚，别写太长。」
- Lead真实点击 AI 优化后，GUI「AI 优化候选（尚未采用）」实例全文：「请帮我写一份新版本上线的发布说明，内容包括上线时间和影响范围，并说明出现问题的回滚方式。请尽量简洁，用三条说清楚，不要写太长。」面板注明对照点击原稿、不发送不写记忆；按钮替换草稿/复制候选/重新优化/取消。此时输入仍原稿、1轮1步。
- Lead真实采用后输入显示候选（帧04，仍1轮1步）；再显式恢复后回到draftA（帧05），插件显示「草稿原稿备份…仅文字；内联引用与附件不会随之恢复」「没有发送消息，也没有写入记忆；恢复入口只在草稿仍等于已采用候选时提供」。不承诺宿主Ctrl+Z。
- **独立只读核证**：GUI线程zstd日志在polish期间未增长，至07:48:24Z 38,220B/95,566字符/24 events；仅1 turn/start、1 step/start、1 request/header、1 assistant/message、1 turn/end，唯一真实用户轮是合成预热。全ROOT文本+解压扫描未命中draftA/候选（仅规则稿命中之后真实提交的待审规则）。
- **GUI元数据缺口**：当时 `kernel/continuity/plugin-runtime.js:181` 创建polish provider未传onMetadata，插件日志/DB usage无 polish 行；不能把独立API的 invocation/tokens冒充GUI那次。
- 独立真实native API（非GUI元数据）`out/api-polish-a.json`：07:31:40.130Z POST /m4/polish HTTP200；候选「请帮我写一份新版本上线的发布说明。请用三条简洁说明，分别涵盖上线时间、影响范围，以及出问题时的回滚方式；整体尽量简洁，不要写太长。」；provider deepseek-official/model deepseek-flash/channel host/finish stop；usage input561/output152/total713、reasoning null；latency1033ms；invocation `mp_8cb27fcc-166e-432d-a8f5-a7652a14999c`；promptVersion polish-prompt-v1/hash9ec8f804…；status ok；仅证明同一路线独立成功。

### 3.1 GUI polish 图片校验（相对ROOT）
| 状态 | 文件 | 字节 | SHA-256 |
|---|---|---:|---|
| 原生回复 | lead-evidence/01-real-native-health-reply.webp | 171064 | 9e5cd1147e118931775a6f0049044f79cf2221cb66bd907fb88fe42ee0503ed6 |
| 点击前原稿 | lead-evidence/02-draftA-original-in-gui.webp | 183080 | 64e091754764b79775ba313408a951244c3ecc896b8a959fe65df0eedea38099 |
| 候选未采用 | lead-evidence/03-ai-polish-candidate.webp = out/r10-gui-polish-candidate.webp | 230624 | ff7858d9b4cd89e7c50fccb33afb6768beceda7247cee35a85e96e8ffb43d9b1 |
| 已替换草稿 | lead-evidence/04-after-replace-draft.webp | 206962 | ea076f886f259495efe0238b1ad81d1a832ae822b233a87ea0fe2a87998e9fa4 |
| 已恢复原稿 | lead-evidence/05-after-restore-original.webp = out/r10-gui-polish-restored.webp | 202868 | 7cd76b281012fc315e57b067e27afaa964a476c726545445da15debad3492a69 |
| 规则草稿 | lead-evidence/06-longterm-rule-draft.webp | 182600 | 51155a3fce2a73c5e3b0afbfadb88b72d916fe42b3211356200568137f8d2666 |

## 4. 真实规则审阅：逐轮证据（模型状态不伪装）
共同测试规则初稿1：「以后每次回答都先给出结论，再补充必要步骤。」

### 4.1 第1次（07:43Z）：真实native maxTokens=1024 截断
- rule `m4m_01a6a389-1143-4216-9805-11e17ff5d88b` / version `m4mv_150aa01b-b92c-4a0b-8405-aee7f6087956` rev1；hash d71265dc…；pending_review，active null；version.request_id req_26，确认 `m4conf_1e20c5c6-b442-4f9d-8180-ae7eaa7cc4ef` request_id req_31。
- review `rv_8f5c6388-f6f5-4712-9702-1e3015c30c74` status error/RULE_REVIEW_TRUNCATED；deepseek-official/deepseek-flash；usage input1088/output1024/total2112；latency4381ms；started07:43:39.134Z finished07:43:43.515Z；usage `m4u_0f5302ec-a17c-41ea-8e93-6c48678bc124`。
- audit narrative errorReason output-truncated，errorMessage `rule review model output was truncated by the token limit (finish kind "maxtokens", maxTokens=1024); refusing to parse or accept partial findings`；log `continuity: rule review error RULE_REVIEW_TRUNCATED invocation=mrr_b6f440e5-5e03-40a6-b042-7d797e1a0670 latencyMs=4381`。失败帧 Lead 08 = out/r10-gui-rule-pass-truncated.webp，sha134bf37b…。

### 4.2 第2次（07:49Z）：启动仍加载旧隔离快照，实测仍1024截断
- 新rule `m4m_217e1957-2508-44fe-ab19-9172427097c4` / version `m4mv_fb4e162e-9de4-4757-8141-4b501e77be25` rev1；version.request_id **req_9**；hash d71265dc…；created07:49:20.677Z；确认 `m4conf_74234112-2c06-488b-a2ab-8fc41646728c` request_id **req_14**；pending_review active null。
- review `rv_689eeade-e878-44c1-bbee-363fae8de816` error/RULE_REVIEW_TRUNCATED；input192/output1024/total2112；latency4758ms；started07:49:20.732Z finished07:49:25.490Z；usage `m4u_0bdfb46d-5d73-42a5-82f9-8c9b6f2f1709`；log error invocation mrr_d19cd0b8-052d-4e21-b0e8-42b5159cf8ae latency4758。Lead帧09 sha29b0c35c…。
- 根因：repo默认已经4096，但实际加载隔离实体快照的旧schemas仍默认1024；入口日志显示 link:<repo> 不可信。仅此轮失败不是mock「4096仍失败」，而是旧代码1024实测。

### 4.3 快照同步后第3次（07:53Z）：跨runtime持久幂等键冲突，未调用模型
- 经Lead授权仅同步隔离实体快照4个规则文件（schemas36025B sha7c8059c2…、provider19518B shab9aef111…、rule-service83925B sha5cc688d5…、permanence-guard14529B shadcf533b2…）；源/隔离hash4/4相等，fresh import默认4096。证据 out/r10-snapshot-sync-evidence.json（2452B sha018db4eb…）；只证明代码更新，不等于成功。
- 重启main12876后真实再点规则提交。新孤儿rule `m4m_aa3924f3-c9f0-469f-8326-5e4574cd4e8e` / version `m4mv_ac232a74-2664-4999-955b-c8cb6690ed56`，created07:53:22.024Z，version.request_id req_9，confirmed_text_hash=null、active=null、pending_review。audit仅rule.create_pending(ref req_9)与rule.registered(ref req_10)：没有submitted/review/usage，无模型调用。
- UI红字两行 `requestId was already used for a different confirmation`，帧10=out/r10-gui-third-duplicate-requestid.webp，198340B sha c7219a9f…。
- **更正早期报告**：第二轮已持久确认占的是 **req_14**，不是req_9；req_9是版本/创建事件键（versions.request_id不唯一）。旧worker.requestId=`req_<id>`每runtime重置；第二轮create用id9、submit用id14。第三轮create id9再写版本req_9不冲突，随后submit同序号上下文推断为req_14，撞旧确认req_14被conflict拒绝。失败请求不落审计，具体冲突请求键由代码/序列推断；旧确认req_14为DB实证。详见已更正的 out/r10-third-attempt-diagnostic.md。

### 4.4 同步actor持久命名空间补丁；第4次真实GUI：首次clarify成功
- m4-arch修复 `kernel/persistence/actor-worker.js:319-322` 改用 `req_<lockToken>_<id>`，per-runtime lock UUID隔离。经Lead明确授权仅同步该文件到隔离快照，备份 out/snapshot-before-sync-actor-main12876/actor-worker.js；源20397B sha5055e5ebe3cabda4862eb1ee1f751e9c348fdcca1acbf53b66653ae804b20903与隔离一致，旧20172B保留。证据 out/r10-actor-worker-sync-evidence.json（2358B sha51b1fff35e32f20f124a5adc050fa12a9bbe677e40a62b9dcee9bdc4f9c2755b）。未动repo/真实profile。
- 仅停自己旧树并归档 before-restart5-*；最终自有实例为 **main12588/renderer18308/origin63597/window984966**（见§1）；较早的 main12876/window1902114/origin51734 是同步前历史实例，不再作为最终读数。
- **rule4** `m4m_cf62b429-746f-4f5e-b5ef-800dd3a1c400`，v1 `m4mv_ff9330ea-2fb5-4a59-88aa-d1e48847e10b` rev1 created07:43? **实际08:03:53.174Z**；原文=确认文本=初稿1；hash d71265dc…。真实新namespace键：version request_id `req_002b6387-a19d-4e05-997d-d3398a25ebdd_9`，确认 `m4conf_cb7e1564-ff15-48d1-acaf-2d4aea9cc46a` request_id `…_14`、gesture rules_submit_initial。两者与旧req_9/req_14共存无冲突，**直接证明修复命中**。
- review `rv_02f16ebf-85e0-44bb-97f3-57807a20be5f` **status/verdict=clarify、errorCode=null**，provider deepseek-official/model deepseek-flash；usage **input192/output1308/total2396**、latency **5766ms**，started08:03:53.219Z finished08:03:58.985Z；usage `m4u_fd61ed77-cfd3-4651-9275-f6e575227606` scope rule_review/status ok；log `continuity: rule review ok invocation=mrr_da9b5ef2-3adb-46d2-89ea-2bd326ac0017 latencyMs=5766`。audit verdict clarify、findings4、offsetCanonicalizationCount0；summary「规则要求每次回答先结论后步骤，无冲突；但“每次回答”“先给出结论”“必要步骤”的适用范围与判定标准不够明确，需澄清。」
- 初始clarify时 `activationState=clarify, activeVersionId=null`；nextAction arbitrate_or_confirm_final、canConfirmFinal=true、canRetry=false；blockers STATE_NOT_STAGED+REVIEW_NOT_PASS+4×M4_CONFLICT_UNRESOLVED。完整只读脱敏GET存 **out/r10-rule4-clarify-view-2026-12-20.json** 14346B sha99a710ac…，4条歧义：①「每次回答」quantifier scope：全部回复/仅实质性回复；②「先给出结论」task_nature：信息不足仍写结论句/可跳过；③「必要步骤」success_criteria：最小步骤/含必要说明；④「以后」time：下一条起/即刻起。完整id/interpretations/options在该JSON；Lead帧11-13。

### 4.5 rule4真实修订v2→fresh review在4096截断
- Lead在真实clarify面板键盘编辑并点「确认并作为最终文本提交审查」；编辑中帧 out/r10-gui-clarify-edited-final.webp=lead-evidence/14-rule-clarify-edited-final-text.webp，243080B shab791b40a…（只是编辑中稿，不等于最终提交）。最终提交来自DB全文，证明完整保存：
```text
从下一条回复开始，适用于此后所有回复（包括简短确认和澄清提问）：每条回复开头必须先用一句话给出结论或当前判断；如果信息不足，开头就明确写出目前无法确定以及需要确认的事项。随后只列出支撑该结论所需的最小必要步骤，省略背景和可选建议。
```
- 新v2 **`m4rv_cfba8755-f0ee-45b8-853d-8a6456e3b4e4`**（m4rv_前缀）revision=2/current_version_no=2，created_via rules_confirm_final，created_at08:06:07.001Z，request_id `req_…_61`，original_text=confirmed_text（115字完整），hash **21f9f2b5dba318fb120ee111bf95746ff07430a678acaa80b450ac7ea643d644**；确认 `m4conf_cb041362-5abb-4578-8770-7e9f94c297eb`，action confirm_final、gesture rules_confirm_final、request_id `…_61`；audit confirm_final→final_text_confirmed→review.requested(reason=confirm_final_fresh_review)，无幂等冲突。旧v1仍保留。
- 新review `rv_1c5947fb-ac75-4b51-8e21-67708d33f088` 绑定v2，status error/RULE_REVIEW_TRUNCATED；started08:06:07.021Z finished08:06:25.541Z latency **18520ms**；usage **input470/output4096/total5334**；usage `m4u_e728c7ca-9bc3-4c2b-bad8-7348d6ec5b00`；log `rule review error RULE_REVIEW_TRUNCATED invocation=mrr_473f62da-9552-469a-b169-f34c2483aea1 latencyMs=18520`。
- 失败层：audit errorReason output-truncated，errorMessage `…(finish kind "maxtokens", maxTokens=4096); refusing to parse or accept partial findings`；新review findings=0、decisions=0、summary JSON null；GET advisory summary「Independent rule review failed; the previous effective verdict is unchanged.」。**不是schema/offset/guard失败，是provider在4096截断拒解析；原始模型输出无raw_output持久列/GET字段，无法提供原文片段。**
- 后果：rule current v2，**activationState=pending_review、activeVersionId=null**，GET nextAction retry_review；旧4 findings只属v1 clarify；m4_pins该规则0，未生效。失败帧 out/r10-gui-clarify-confirm-truncated-4096.webp=Lead帧15，215930B sha20b2e3f8…。

### 4.6 真实GUI独立新短稿rule5：初始clarify ok（输出819、2歧义、offset规范化1次成功）
- Lead将草稿改为「所有回答都必须先给出结论，再说明理由。」并真实重新点永久记住，关闭旧提示。新rule **`m4m_4c769c5f-eda1-4b10-aebe-3f84d2cc9791`**，v1 `m4mv_7b9f8345-54b6-4d30-9b33-fc179a5a22be` revision1，created08:07:48.849Z，hash **a5490356828245ee81ee24b2a60bc3bcb4f3c58e4ac69a2ab8e42016a88673e6**；version键 `req_…_93`，确认 `m4conf_74958e00-559f-4b53-8087-e92b76ea584c` 键 `req_…_98`（新namespace）。
- review **`rv_43506470-e2d5-46fe-9211-9253a4ff2ac2`** review_no1 **status ok/verdict clarify**，errorCode=null；provider deepseek-official/model deepseek-flash；usage **input314/output819/reasoning null/total1901**、latency **4185ms**，started08:07:48.880Z finished08:07:53.065Z；usage `m4u_ef32e7ed-ca3e-4890-a7aa-7a59873730a0` scope rule_review/status ok/error_code null；log `continuity: rule review ok invocation=mrr_58aa0880-10ae-464c-98b2-9ef0018669e9 latencyMs=4185`。
- 权威状态 `activationState=clarify, activeVersionId=null`；nextAction arbitrate_or_confirm_final、canConfirmFinal=true、canRetry=false；blockers STATE_NOT_STAGED+REVIEW_NOT_PASS+2×M4_CONFLICT_UNRESOLVED。summary「规则未与任何有效规则冲突，但“所有回答”的适用范围不清，且对没有理由或没有明确结论的回答缺少可判断标准。」
- **两条完整findings**（完整JSON保存 **out/r10-rule5-clarify-view-2026-12-20.json** 55572B sha51fd7f7c…；Lead帧17，我实时帧 out/r10-gui-latest-state.webp 该时刻即当前失败状态副本另归档 r10-gui-rule5-final-truncated-4096.webp）：
  1. `rf_a_c1000d32-65d9-4c96-a2fd-cd293d80f248` kind ambiguity/issue **scope**；snippet「所有回答」start0/end4。问：「“所有回答”是否包括寒暄、澄清追问、简短确认等不需要论证的回复？」理解A：适用于每一次回复，包括寒暄、追问澄清、简短确认等非分析性回复；后果：即使只问候/一字确认也得凑「结论+理由」可能冗长。理解B：仅适用于需说明理由的实质性问题，寒暄、澄清提问、纯事实查询可豁免；后果：简短自然但哪些算需理由需自行判断、边界不稳。选项「全部回复」=所有回复包括寒暄与简短确认；「仅实质性回答」=仅适用于需要给出理由的实质性回答，寒暄、澄清追问与简短确认不受限。
  2. `rf_a_6a78db11-3ee3-4c5f-8d4b-ea12a5f9f5eb` kind ambiguity/issue **success_criteria**；snippet「先给出结论，再说明理由」start7/end18。问：「当回答本身没有可分离的“结论”与“理由”（如单纯事实查询、澄清提问、明确表示不确定）时，应该怎么处理？」理解A：任何回答必须明确结论句+理由两部分；后果：纯事实或不确定时也要硬造可能牵强。理解B：仅回答含判断/建议时前置结论，纯事实/反问澄清无需拆分；后果：事实可直述但哪些属含判断由模型自判、不一致。选项「仍须拆分」=任何回答都必须显式给出结论句并随后给出理由；「可豁免」=仅在回答包含判断或建议时才要求先结论后理由，纯事实或澄清类回复不受限。
- 审计还证实**offset修复成功作用**：rule.review.recorded(findings) offsetCanonicalizationCount=1；$.ambiguities[1]原始originalStart7/originalEnd17→canonicalStart7/canonicalEnd18（snippetSha256 2a8888bdb6e653e5c9d0f8a7faddb2a8acfb0e505d7dd958b3176503557496a4）。这是正常clarify，不是schema/offset报错。
- 记录边界：这是真实模型对**不同的新原文**发起的独立新审阅，出现与rule4不同的新增澄清要求（scope/成功标准）；不能当作同一输入重复采样，故不得单凭它宣称随机非确定性。可称「不同文本上真实模型给出新的/非一致澄清要求」。

### 4.7 rule5真实修订v2→fresh review再次在4096截断
- Lead依澄清将最终文本改为以下并真实点确认；DB original_text=confirmed_text完整保留：
```text
只对需要分析、判断或给出建议的回复适用，简短确认、询问澄清和纯事实回答不必套用：先直接写出结论或明确写“目前无法确定”，再简要说明理由。
```
- 新v2 **`m4rv_a726f145-ecc0-42bf-81d5-3c4a8f413127`** revision=2/current_version_no=2，created_via rules_confirm_final，created_at08:08:37.230Z，request_id `req_…_145`，hash **74725cbf74df56931984443d1c941f61055b13c757a2d85bffbe8f989f7e7322**；确认 `m4conf_4d598721-e047-48e4-b1c3-d2b7800f2e86` action confirm_final/gesture rules_confirm_final/req_…_145。audit rule.confirm_final→rule.final_text_confirmed→rule.review.requested(confirm_final_fresh_review)。Lead帧18 `lead-evidence/18-rule-revised-text-scope-exceptions.webp` 260872B sha64d40a7a…。
- 新fresh review **`rv_191a1c37-7fa3-4f1d-901a-b227f82943c4`**绑定v2，**status error/RULE_REVIEW_TRUNCATED**；started08:08:37.250Z finished08:08:53.299Z latency **16049ms**；usage **input410/output4096/reasoning null/total5274**；usage行 **`m4u_4d5214e6-fc68-4250-b1d8-933d735aa2ac`** scope rule_review/status error/error_code同上/actor continuity；log08:08:53.300Z `continuity: rule review error RULE_REVIEW_TRUNCATED invocation=mrr_db546dc6-e862-46e4-905b-4e2a65e9013f latencyMs=16049`。
- audit errorReason output-truncated、errorMessage `…(finish kind "maxtokens", maxTokens=4096); refusing to parse or accept partial findings`；不是schema/offset/guard。该新review findings预期0、decisions空；旧v1四条或两条findings不属v2。GET/DB无raw_output，不编造。
- **rule5当前状态**：currentVersionId=v2、current_version_no=2、activationState=**pending_review**、activeVersionId=**null**；updated08:08:37.230Z；m4_pins该规则0，未生效。失败帧 **out/r10-gui-rule5-final-truncated-4096.webp**=`lead-evidence/19-rule-revised-review-failed.webp`=out/r10-gui-latest-state.webp；246052B sha **133a3866c5c043c3fa45343ea73021f2b299788483f0dcfd34c85f6a42a8ad19**；图中标题「规则审查暂未完成，暂未生效」，显示规则id m4m_4c769c5f…及重试审查。

### 4.8 规则审阅运行总表（所有真实attempt保留）
| 序 | rule/version | 触发 | 结果 | input/output/total | latency | 证据id |
|---|---|---|---|---|---:|---|
| 1 | rule1 m4m_01a6… v1 | 初始提交真实GUI | error RULE_REVIEW_TRUNCATED@1024 | 1088/1024/2112 | 4381ms | rv_8f5c… / m4u_0f53… |
| 2 | rule2 m4m_217e… v1 | 新短初稿真实GUI（旧快照仍1024） | error TRUNCATED@1024 | 192/1024/2112 | 4758ms | rv_689e… / m4u_0bdf… |
| 3 | rule3 m4m_aa39… v1 | 同步4096后真实GUI | requestId冲突；未调模型、无review/usage | — | — | audit仅create_pending/registered |
| 4 | rule4 m4m_cf62… v1 | actor修复后真实GUI初始提交 | **ok/clarify**，4 findings | 192/1308/2396 | 5766ms | rv_02f1… / m4u_fd61… |
| 5 | rule4 m4m_cf62… v2 | 澄清后用户编辑长稿真实确认 | error RULE_REVIEW_TRUNCATED@4096；0 findings | 470/4096/5334 | 18520ms | rv_1c59… / m4u_e728… |
| 6 | rule5 m4m_4c76… v1 | 新短稿真实GUI初始提交 | **ok/clarify**，2 findings，offset规范化1 | 314/819/1901 | 4185ms | rv_4350… / m4u_ef32… |
| 7 | rule5 m4m_4c76… v2 | 澄清后用户修订真实确认 | error RULE_REVIEW_TRUNCATED@4096；0 findings | 410/4096/5274 | 16049ms | rv_191a… / m4u_4d52… |
| 8 | **rule6 m4m_0972… v1** | **真实GUI新短偏好一次显式提交** | **ok / verdict pass；ACTIVE，新pin** | **305/588/1661** | **3639ms** | **rv_d7bc… / m4u_f420…** |

注：序号指八次提交/审查阶段，共7次真实模型review（第3次幂等冲突未调模型）；规则计6条。**仅rule6真实pass且active；rule1–5保留其失败/澄清原状态，绝不能混算作通过。** rule4/5已走clarify→用户修订v2→fresh review但error；无真实冲突→保留/取代实跑。普通记忆若另测应独立记录，不混作规则pass。

### 4.9 最终真实GUI成功：rule6 一次明确提交 → native pass → 自动active → 新pin
- Lead报告并在真实GUI实际完成：将composer改为短偏好「请始终用简体中文回复我。」，只真实点击一次底栏「永久记住（规则）」，随后界面显示「已生效」「每轮自动出现在受保护规则中（作用域：所有会话与工作区）」「生效中的规则：请始终用简体中文回复我。」；我未代替操作UI，仅独立只读SQLite/GET/log/截图核证。成功帧 `out/r10-gui-success-rule-active.webp`（=Lead `lead-evidence/21-rule-passed-and-active-screenshot.webp`）206554B sha `9adc7ae2d5fa499efb929ff276177b4e9e0479e30d8cd5f3d82ab7922e63891e`。
- **规则/版本/记忆**：rule **`m4m_09729b2e-760b-4722-b1dd-c5a50f4a64f8`**；唯一version **`m4mv_0b5a2e8d-469e-44f7-bf5f-94218b429094`** revision=1/current_version_no=1；original_text=confirmed_text原词「请始终用简体中文回复我。」；hash **`5ae02a9d3584c779fb9b0dcd72eb41dbbec0e4113d9b4205ef47de873fa6376d`**；created08:09:40.051Z；created_by user/origin user_manual/scope user。rule `current_version_id=active_version_id=该v1`，`activation_state=active`，updated_at **08:09:43.744Z**；memory `kind=rule, state=live, presence=always, activation_state=active, authority=user`。GET view HTTP200：nextAction `none`、activationBlockers `[]`、findings0、effectiveReview pass、唯一active pin。
- **真实模型review（native host route，不是mock）**：`rv_d7bc85d2-f90b-4031-81bb-fe6fca580866` review_no=1，**status=pass / verdict=pass**，errorCode=null、error=null、findings=[]/ambiguities=[]/conflicts=[]；provider **deepseek-official / deepseek-flash**，prompt `rule-review-prompt-v1`/hash `9e5a8c09…`；base_rules_hash `4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945`（当时无有效规则）；input_hash `0d27b80b…`。started **08:09:40.079Z**、finished **08:09:43.718Z**、DB latency_ms **3639**；usage **input305 / output588 / reasoning null / total1661**；usage行 **`m4u_f420b0f3-6986-4a1a-ab9c-0de188729f95`** scope rule_review/status ok/error_code null/latency3640ms/created08:09:43.726Z；log **08:09:43.720Z `continuity: rule review ok invocation=mrr_c3a6ac1d-1115-4bdb-b7b9-b7c89e28b3b7 latencyMs=3640`**。
- **审查摘要**：「规则“请始终用简体中文回复我。”含义明确：作用域为对用户的全部回复，量词为“始终/每次”，语气为持续生效的长期规则，成功的标准是用简体中文回复；没有现有有效规则需要比对，也未发现冲突。」audit `rule.review.recorded` verdict pass、findings0、offsetCanonicalizationCount0。
- **唯一确认（关键：本次没有第二次人工确认）**：`m4_rule_confirmations` 唯一行 **`m4conf_7c57a0a2-09c0-4ee5-abb9-3fa501e75956`**，rule/version/hash匹配，created08:09:40.067Z，**action=submit_initial**、confirmed_by=local-desktop-user、user_gesture=**rules_submit_initial**、request_id `req_002b6387-a19d-4e05-997d-d3398a25ebdd_173`（version创建键 `…_168`）。无confirm_final/无arbitrate_confirm/无第二条确认。
- **audit完整时间线（UTC，trace引用省略公共前缀 req_002b6387-a19d-4e05-997d-d3398a25ebdd）**：
  1. `08:09:40.051Z` rule.create_pending，actor service continuity，versionId…，键…_168；`40.061Z` rule.registered actor user/local-desktop-user，键…_169。
  2. `40.067Z` rule.submit_initial service（confirmation m4conf_7c57…，键…_173）→`40.070Z` rule.submitted user（键…_174）→`40.075Z` rule.review.requested user reason=submit_initial（键…_182）。
  3. `43.732Z` rule.review_recorded service，status=**pass**，transition **pending_review→passed_staged** changed=true（键…_198）；`43.736Z` rule.review.narrative reviewer（键…_199，summary如上）；`43.739Z` rule.review.recorded reviewer verdict=pass/findings0/offset0（键…_200）。
  4. `43.746Z` **rule.activated** actor service continuity，previousVersionId=null、version=v1、reviewId=rv_d7bc…、confirmationId=m4conf_7c57…、**pinId=m4p_236beba8-2af9-484b-a28f-6bbd8ac5b228**（键…_208）；`43.750Z` rule.activation.confirmed actor_kind=user/local-desktop-user，reviewId同上，supersedes=[]（键…_209）。passed_staged→active约14ms。
- **授权链核验（是否由用户显式意图授权：是，按当前既有实现）**：真实GUI规则按钮 `client/93-composer-assist.js:654` POST `/exp-ui/api/m4/rules` body `{text,scope:{kind:"user",key:"user"},submit:true}`。HTTP `ui/api-m4.js:217-222` 强制 `body.submit === true`（否则400 M4_CONFIRMATION_REQUIRED），经 `operatorOf(m4)` 取真实用户，调用 `ruleService.createUserRule({...,userId,origin:"user_manual",confirm:true})`，不是匿名/模型工具调用。`kernel/rules/rule-service.js:1027-1034` 登记pending后立即 `submitInitial({...,confirm:true})`；:1038-1074 要求 `requireUser(args,{confirm:true})` 并持久化唯一submit_initial确认。`runReview` :670-724 在 `applied.verdict === "pass"` 后**同一调用**执行 `tryActivate({ruleId,versionId,userId,requestId,soft:true})`；`tryActivate` :747-790取本次gates的confirmationId，`store.activate(...)`成功后写 `rule.activation.confirmed`。故 audit中user行是程序在**原始显式提交**授权范围内写入，不是第二次用户手势，也非自动重试/后台轮询（日志仅1次review）。
- **持久闸门与pin**：`kernel/persistence/m4-repository.js:128` G3要求匹配该version/hash的user confirmation且接受action `submit_initial`（本次唯一确认合法）；:130 G4要求最新非error review=pass且reviewed_text_hash匹配confirmed hash、base_rules_hash匹配当前active规则集合（本次空集4f53…）、findings=0；:132 G7无未决decision。全过后 :138 同事务将rule.active_version设v1/state=active，memory state=live/presence=always/activation_state=active，并在无既有active pin时插入新pin。**新增pin `m4p_236beba8-2af9-484b-a28f-6bbd8ac5b228`**：memory=rule6，active=1，pin_class=user，pinned_by=local-desktop-user，pin_source=**rule_activation**，pin_reason=`rule.active:m4mv_0b5a2e8d-469e-44f7-bf5f-94218b429094`，pinned_at=created_at08:09:43.744Z，released_at=null。总pins7：active6=原5夹具+rule6；inactive1=原R1。其他5条非active规则无pin。**若未来产品要求“通过后另一次激活确认”，当前实现不会这样执行，应另改闸门；不得把本次合法真实成功说成绕过。**
- **listed/effective_any口径**：GET rule view没有字面`effective_any`字段。以隔离发布版 `kernel/continuity/rules-provider.js` 新建独立只读provider对同一ROOT/engram查询，结果 `state:"ok", ruleCount:1, ruleIds:["m4m_09729b2e…"], skipped:[]`，唯一输出 `{id:rule6,versionHash:"v1-5ae02a9d…",text:"请始终用简体中文回复我。",presence:"always"}`（该源码仅取active+live+presence always且scope适用）。证据 `out/r10-rule6-protected-provider-evidence.json` 989B sha `f896da62d0b308ea9b0a3f95ad5f32c1940d3324807b6fa1a7a8e079663c776e`。这是独立只读调用同一隔离库，**不是主进程内存journal**；截至报告时UI线程仍1轮1步，未在成功后再发消息，故“自动注入下一轮模型请求”的运行动态只到provider选择层，未实抓下一turn模型上下文。
- **成功状态证据**：GET脱敏原件 `out/r10-rule6-active-view-2026-12-20.json` 10248B sha `08c6899d410e5143d4145b2a5338de76be3988c819c1defff1901e8b12862074`；截图 `out/r10-gui-success-rule-active.webp` 206554B sha `9adc7ae2d5fa499efb929ff276177b4e9e0479e30d8cd5f3d82ab7922e63891e`。DB/log/audit原读数见上，无敏感信息。
## 5. 只读最终状态（截至 2026-12-20T08:12:54.594Z）
- DB计数：m4_rules=**6**（**仅rule6 active**；rule1/2/3 pending_review v1；rule4/5当前v2 pending_review；其余5条active_version_id=null）；m4_rule_versions=**8**；m4_rule_reviews=**7**（error@1024×2、clarify×2、error@4096×2、**pass×1**；rule3幂等冲突无review行）；m4_usage_events=**7**（最后一条为rule6 pass真实305/588/1661；无polish usage）；m4_rule_confirmations=**7**（rule1、rule2、rule3无、rule4 v1 submit_initial+v2 confirm_final、rule5 v1 submit_initial+v2 confirm_final、**rule6唯一submit_initial**）；m4_rule_findings=**6**（仍只属rule4 v1四条、rule5 v1两条；error/pass版无findings）；m4_rule_decisions=**0**；m4_memories=**12**（6夹具+6 rule，rule6 live/always/active）；m4_pins=**7**（**active6=原5夹具P1/P2/P3/E1/D1 + rule6新pin**；inactive1=原R1 released）；m4_audit_events=**66**。
- active规则数 **1（只rule6 `m4m_09729b2e-760b-4722-b1dd-c5a50f4a64f8` / v1 `m4mv_0b5a2e8d-469e-44f7-bf5f-94218b429094`）**；其唯一review `rv_d7bc85d2-f90b-4031-81bb-fe6fca580866` pass；其唯一pin `m4p_236beba8-2af9-484b-a28f-6bbd8ac5b228` active、pin_source=rule_activation。旧rule均未生效；verdict clarify/error/null不能记active。provider只读查询只列出rule6；下轮模型实际保护卡未另行实跑。
- 只读SQLite用 `node:sqlite DatabaseSync(...,{readOnly:true})`，API GET只读；没有手写DB、未改模型输出、未绕过guard/oracle、未改真实库。实例仍为自有main12588，未创建新turn、未事后清理；D证据与自有进程保留供Lead收尾。

## 6. 缺口、风险与建议
1. **rule6成功范围与授权**：一次真实显式submit:true已按既有后端G1–G7在pass后自动激活并pin；唯一确认action=submit_initial，rule.activation.confirmed user审计行由程序写，不是第二次人工点击。如果产品希望“审查通过后再单独确认激活”，需另行调整设计；当前验收应准确表述为“一次显式提交、审查通过自动生效”。下次真实模型轮次尚未执行，只能证到受保护provider选择层（实际规则选择=rule6）；如产品需端到端自动注入证明，后续可另发一条极小合成消息看实际request/受保护卡。
2. **修订v2 still失败边界**：rule4/5从clarify进入用户编辑并确认生成v2，fresh review却在4096(messages finish kind "maxtokens")截断，provider拒解析；不是schema/offset/guard失败，不把clarify或error写pass。当前有真实clarify、编辑/确认最终文本、失败证据，**未取得“澄清→修订稿pass→active”成功闭环**；是否调预算/模型/提示策略由架构/Lead决定，不无限重试。
3. **真实冲突→保留/取代未实跑**：rule6通过时当时无有效规则需比对；rule4/5从未pass active，未在有效旧规则存在时提交相冲突新规则，decisions=0。不能以“未发现冲突”的pass代替冲突仲裁验收；若范围要求此项，须明确记为缺口/后续独立工作。
4. **幂等键已修复且真实验证**：旧报告confirmations键误写req9已更正为旧确认req31/req14；新namespace req_<uuid>_<id>生效（rule4/5/6多runtime共存、rule6 pass前无碰撞）。第三轮孤儿pending规则（rule3）及前两失败pending保留，不手改SQL变绿；后续是否撤回/清理由产品/Lead决定。
5. **GUI polish取证缺口**：真实候选→替换→显式恢复有Lead原始截图+我核证，会话未增turn、无自动发送/落记忆；但该版本polish provider未传onMetadata，无GUI点击的invocation/token日志，不用独立API数字替代。历史渲染器crash三次来自UIA未分组展开路径，最终稳定窗口/实例为自有隔离main12588；真实机读元数据与结构化输出稳定性建议后续补强。
6. 全部改动/临时物仅在D自有ROOT与工具；repo产品修与提交归Lead/m4-arch。未改真实profile、真实.app数据；`+ledir+`等非我产出未触碰。

## 7. 证据索引（D自有root；绝对ROOT=D:/DSH-data/tmp/m4-gui-model-r10-20261220）
- 脱敏最终清单 **out/r10-gui-evidence-manifest-2026-12-20.json**（schema v2；记录最终rule6 active/pin/usage/audit、旧attempts失败状态、产物bytes/mtime/sha以清单为准）。
- **成功最终证据**：out/r10-rule6-active-view-2026-12-20.json（10248B sha08c6899d…）；out/r10-gui-success-rule-active.webp（206554B sha9adc7ae2…，=Lead lead-evidence/21-rule-passed-and-active-screenshot.webp）；out/r10-rule6-protected-provider-evidence.json（989B shaf896da…）。Lead原帧目录 lead-evidence/01…21（含最终成功21）保留。
- API/夹具/健康：out/api-polish-a.json、out/fixture-evidence.json、out/r10-health-evidence.json、out/health-session.json。GUI polish候选/恢复副本 out/r10-gui-polish-candidate.webp、out/r10-gui-polish-restored.webp；独立证据汇总 out/r10-gui-polish-evidence-2026-12-20.md、本报告。
- 真实clarify/修订/失败快照：out/r10-rule4-clarify-view-2026-12-20.json、out/r10-rule5-clarify-view-2026-12-20.json、out/r10-gui-clarify-edited-final.webp、out/r10-gui-clarify-confirm-truncated-4096.webp、out/r10-gui-rule5-final-truncated-4096.webp、out/r10-gui-latest-state.webp（历史中间态名，不是最终状态）；历史误名 out/r10-gui-rule-pass-truncated.webp 实际是首次失败。
- 同步与诊断：out/r10-snapshot-sync-evidence.json、out/r10-actor-worker-sync-evidence.json、out/r10-third-attempt-diagnostic.md（更正版）；旧重启日志 before-restart1..5-* 保留。
- 原始运行日志：ROOT/engram/plugin-apply.log（真实native调用成功/失败/usage镜像）；DB ROOT/engram/engram.sqlite3（只读）；成功状态可复读GET /exp-ui/api/m4/rules/m4m_09729b2e-760b-4722-b1dd-c5a50f4a64f8。

> 报告最终更新：2026-12-20T08:12:54.594Z。状态：**已完成R10真实GUI核证收尾（rule6真实pass→自动active→新pin；既有失败与澄清全部保留）；待Lead决定后续/收尾清理；本subagent inactive。**
