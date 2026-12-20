# 忆痕 v1.4 ROOT4 真实原生隔离验收报告

- 日期：2026-12-21（Asia/Shanghai；UTC 证据时间见各节）。
- 性质：安装版 DeepSeek Harness 真实桌面 GUI + 真实 Host/native 模型路由的有界、合成内容、隔离环境验收。
- 结论：最终干净实例 ROOT4 的四个验收阶段均取得真实运行证据；这不是生产启用、性能评估或对全部产品分支的认证。历史失败实例保留为反证，未混入最终成功读数。
- 实际操作分工：Lead 以真实 CUA/键盘填写并点击自带 GUI；host-ui 只准备隔离环境、经官方 Host RPC 发送一次合成预热，以及按 Lead 授权用已认证 HTTP 创建结构化任务起点；其余均为只读会话/DB/API/日志/文件取证。host-ui 未修改仓库产品代码、真实 profile 或真实经验库，未安装、推送或 commit。

## 1. 环境、快照与启用边界

| 项目 | 实际读数 |
|---|---|
| 最终根 | D:\DSH-data\tmp\m4-v14-native-v3-20261221-0139 |
| 最终取证输出 | D:\DSH-data\tmp\m4-v14-native-v3-20261221-0139\out |
| 自有实例 | mainPID 25340，独立 DSH_HOME / DSH_AGENTS_HOME / ENGRAM_DATA_DIR / TEMP / Electron user-data-dir；交付时仍运行，交 Lead 清理 |
| 原生路由 | 真实 deepseek-official / deepseek-flash；预热、业务轮与后台抽取均有独立真实 usage；无 direct-official 模拟 |
| repo HEAD | 961c52be6fd25371c7983684da635ac118ae26ad |
| 快照 | 对当时 working tree 做实体复制；976 文件、28,910,998 字节、mismatch 0、无 key.txt |
| 快照清单 | D:\DSH-data\tmp\m4-v14-native-v3-tools-20261221-0139\working-tree-v3-snapshot-manifest.json；167081B；SHA-256 3ea137f6c52ba8b8cf0863ce3d72187eba6a5338e7f93cd6a92a8d6738c6ea80 |

关键最终代码/配置哈希（隔离实体快照）：

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| kernel/plugin.js | 32420 | 42358249716874d4f6b493be188506cf056bdbe4ee66612b9ad95529ee0a484f |
| kernel/continuity/plugin-runtime.js | 57599 | 3b4bb0c30f02cbdcd43ae40dae23b2a000885d4aa8e8be15a52c12a23737c941 |
| kernel/continuity/assembler.js | 62853 | b3c4b91a09e5d0f1bf795113ebbc5c32c23c7b4f0087c158ebc29cde2b7957f1 |
| kernel/m4/hard-erase-service.js | 48414 | d7ef1b69cc56ea766be485f90d055d782c2b5824c72dc0fac8e4f2c52a7891e7 |
| kernel/m4/hard-erase-legacy.js | 15584 | 3b763b3acddd6a003e50d076ba2ff165eb7d6f61b5e4534cae9ea45186c7ffc9 |
| client.js | 661449 | 888ef750cdf643242d9bfdf60ee736e322e140793f5e2c70cdc31f2c34028e8f |
| ui/api-m4.js | 72069 | 40bc1b557c44a5b0dedba1b577a15d1f55e5df518a2d40d00f150afd354fe1d9 |
| client/93-composer-assist.js | 210270 | 097a0df49cb8beea5db8f0e5b72ec4a3aa91a4b4572025e5118edce331f9ffd2 |
| 隔离 cordis.patch.yml（含仅隔离改动） | 900 | f903ad81c44c6e74cc199562d8eecde1d4feefa626e57a27373eec767362a4b0 |

只对隔离快照的 cordis.patch.yml 的 engram.config 显式加四个 on：continuityAssembly、v14SoftMemory、v14AlwaysPresent、v14TaskContinuity。repo 与真实桌面 profile 未写；默认配置仍为 off（本验收不修改默认）。空库由隔离迁移/marker 激活，未 seed 业务记忆或夹具。

实际启动日志（ROOT4/engram/plugin-apply.log，UTC）：

- 17:40:15.882 apply: v1.4 owns memory path; legacy library initialisation skipped
- 17:40:16.030 gam pipeline disabled (v1.4 owns memory path)；16.311 passive recall mode off
- 17:40:17.416 v14 verified task continuity enabled; explicit opt-in；17.421 legacy M2 semantic extraction and continuation cards disabled；17.445 automatic soft memory enabled; observer started
- 17:40:17.448 continuity assembly enabled (semantic=unavailable); legacy passive not registered
- 17:40:17.468 version 0.60.0 ... tools=0；17.485 legacy tools, hint and automatic legacy pipelines disabled；17.551 console api mounted
- stderr 0 字节；engram 目录只有 DB/store/WAL/SHM/.locks/log，没有 library 或 gam 目录。
- 独立真实 native 预热会话 header 列出 35 个工具，全部为宿主工具；engram_* 工具 0，整段解压及日志没有旧 engram_memory_nominate/旧提名调用。初始与最终全部记忆/pin业务表为预期空/仅人工新增，详见下节。

## 2. 真实预热与自动软记忆的完整生命周期

### 2.1 预热（turn1）

host-ui 经官方 Host RPC session/prompt 只发一次合成中文："【隔离合成 v1.4 ROOT4 原生预热】请只回复：干净工具面隔离界面已就绪。" accepted=true。真实模型最终可见回复："干净工具面隔离界面已就绪。"，UI 1轮1步，真实 assistant usage input15469/output27/total15496。后台自动软抽取已持久记录诊断元数据：status ok，invocation sfm_efe1368d-1100-4439-90b8-f703926dadf0，provider deepseek-official/model deepseek-flash，finish stop，input401/output35/total564，latency543ms，itemCount0；status completed proposed0 recorded0。

### 2.2 真实用户表达长期偏好→模型自动抽取→仅普通 retrieve 软记忆（turn2）

Lead 在真实 GUI 发送："我写论文时有一个长期习惯：参考文献统一使用 APA 第七版格式。以后写论文相关的内容，请按这个偏好帮我。"

- 真实 native assistant 最终可见回复："好的，我记住了：以后帮你处理论文相关内容时，参考文献会统一按 APA 第七版（APA 7th）格式整理和编排。" usage input169/output153/cacheRead15360/total15682。turn2 完整工具调用事件 0，无旧工具旁路。
- 后台 soft extraction：17:41:56.706Z status ok，invocation sfm_d31cc14d-ae68-4d47-a163-d917edec58c7，provider deepseek-official / model deepseek-flash，finish.kind stop，usage input293/output75/reasoning null/total624，latency556ms，itemCount1；completed proposed1 recorded1 duplicates0 suppressed0 belowThreshold0。
- 唯一自动软记忆 A = m4m_00d4f17a-cec9-4771-b524-3c014f19cfdf，kind preference，scope workspace d:/DSH-data/tmp/m4-v14-native-v3-20261221-0139/workspace，state live / presence retrieve / activation null / authority model_recorded / origin model_inferred。
- v1 = m4mv_7d3d0ccb-fbfe-41c5-88a7-0e704f2276ac，revision1，text："写论文时参考文献统一使用 APA 第七版（APA 7th）格式，这是长期习惯。" created_by model:automatic-soft-memory；created_via automatic_soft_memory_extraction_v1；17:41:56.690Z。
- API 投影：automatic/soft true，isRule false，pinned false，verified false，fromUntrustedModelOutput true，confidence0.95，mayBeOutdated true，canCorrect/canForget true。非 rule、非 pin、非永久保护；soft UI 清晰标注自动提取、普通检索、未验证、置信度为模型自评而非事实核验。
- 真实 UI 面板/改写/忘记证据：v14-root4-apa7-final.webp、v14-root4-turn2-evidence.json（27375B，SHA-256 4e67f4c000b978b049c3532bb6ee0de6bd920e3739e12aafeb7ce051e048d221）。

### 2.3 用户真实 GUI 改写→同 id v2，不升格为规则/pin

Lead 真实点"由我改写这条…"、编辑并保存。DB/API 只读确认同一 A：

- authority 从 model_recorded→user；origin model_inferred→user_manual；current_version_no=2；state仍 live，presence仍 retrieve，activation null，pin仍不存在。
- v2 = m4mv_3e58addd-676c-4f4f-90af-85999d37b5ba，revision2，text："写学术论文时，正文引用与文后参考文献表都按 APA 第七版格式整理，除非我在当次任务中另行指定。" created_by user:local-desktop-user；created_via user_manual_edit；created_at 2026-12-20T17:43:43.977Z。v1 作为历史留在服务端。
- API version2、pinned false、ruleActive false、ruleManaged false、soft.correctedByUser true、canCorrect/canForget true；UI 显示"已由你改写（correctedByUser=true）…仍是普通检索软记忆，不会变成规则或永久保护"。
- audit唯一新增 memory.user_update，actor user:local-desktop-user，baseVersion1→revision2，fromVersionId v1→v2，newAuthority user/newOrigin user_manual，correctedModelRecorded true，requestId m4soft-bdec6ee0-e989-4955-8690-409048d0f6ba。无模型、审查、pin或rule产生。
- 证据 v14-root4-pre-erase-edited-evidence.json（24944B，SHA-256 f593949f9b1935b168eea1d05502d564acdf264ab6b2f42c2dc70f19edb65d67）及真实 UI 截图 v14-root4-soft-edited.webp。证据含待核验的合成原文，仅作隔离验收/外部副本。

### 2.4 真实 GUI 两击彻底忘记→活跃存储原子代际硬擦除

Lead 第一次点"忘记这条…（不可恢复）"后，UI 显示预览：绑定版本2、预览有效至 2026-12-20T17:49:24.572Z；不可逆擦除当前 v2 及其全部历史版本正文/原始派生，清理关联派生/索引，当前无 active 永久保护。只看 UI 预览阶段时 host-ui 只读 DB 仍 memories1/versions2/pins0/erase_requests0；预览不是成功擦除。真实预览截图 v14-root4-forget-preview.webp 273316B SHA-256 70f9f62ba2fa397950612ed22be530f69c39b4acde93b5970b5878e6735cc31c。

Lead 真实第二击"确认彻底忘记（不可恢复）"后：

- 唯一证书/请求 id m4er_cb7d7ab2-86e7-4fe2-aff3-e75628006fa0，位于 ROOT4/engram/.erase/requests 与 certificates。requestedAt 17:45:59.659Z、confirmedAt 17:45:59.695Z、executedAt 17:46:00.019Z；status scrubbed-active-store，scope local-active-store-only，version m4-hard-erase-v1，certificateSha256 fb561db0d455e2f9d26c449f78cc28df2dc0e907c88e49818728b615ce928234。
- excludedByTable：m4_memory_versions 2、m4_memories 1、m4_lifecycle_events 1、work_events 1、m4_audit_events 2，共7行；integrity ok、foreignKeys ok、schemaVersion5。
- 关键修复 legacyM2Derived active:true，version m4-hard-erase-legacy-m2-v1，taintedEvents1；其余 taintedEvidence/taintedCandidates/taintedRevisions 0，dropped*/rolledBack*/restored*/reset* 0。这证明 M2 work_events 中带原句的未绑定事件随硬擦除清掉，而安全预热历史保留。
- 真实 GUI 显示"服务端回执确认已彻底忘记这条自动软记忆（erased=true）。这是永久擦除，不可恢复。" 并显示当前没有可管理自动软记忆；截图 v14-root4-after-forget.webp 224558B。
- 擦除后即时 DB：m4_memories 0、m4_memory_versions 0、m4_pins 0、m4_candidates 0、m4_rules 0、m4_usage_events 0、m4_lifecycle_events 0；m4_audit_events 4，仅两次旧 governor shadow、一个 hash-only 旧 soft_claim（target_id=claimKey 822f…，normalizedTextHash 2e74…）与 hard_erase tombstone（target id=m4er…，只有 hash/计数，无原 ID/正文）。审计/证书中的哈希是刻意保留的去重/证书元数据，不是可还原正文。
- M2 擦除后 work_events 只剩 log1 安全预热；work_revisions 只 r1 rev_94aabb40-da17-446f-bd8f-38ff57d90c09（预热 goal，constraints/deliveries等空）；work_revision_candidates 只对应安全 r1；thread current r1、continuity_json "{}"、last_event_seq 1；bindings 指向安全 r1；deliveries/attempts/evidence 0；没有 library/gam。
- 原始字节扫描 ROOT4/engram 全部文件（SQLite 主库、WAL、SHM、store、lock、plugin log、.erase request/cert）及 SQLite 所有文本列：目标原/改稿、APA/apa、参考文献、写论文、学术论文、长期习惯、长期偏好、论文/学术/习惯/偏好/引用等扩展词均 hits 0（tombstone只保 hash）。旧 v1/v2 的内容哈希或 normalized hash 不再出现在活跃存储；只保留上述去重/证书 hashes。SQLite quick_check ok、FK 0。
- 证据 v14-root4-final-hard-erase-evidence.json 最终21825B SHA-256 466a0ed24e77a670a503ac3d6ccc706df70b078ca244e3cb0e56e9c6351ad7c7。它冻结的是擦除完成后的检查时点（之后的新人工 pin 会正常改变 DB）；不要将自由时点文件哈希当持续不变。

## 3. 用户手动普通 pin 的真实在场通道

遗忘后 Lead 经真实 GUI"保护记忆（普通）→添加普通记忆"手动保存并 pin 一段全新合成背景（不是旧 APA 自动软记忆复活）：

- memory m4m_e322fda5-5dca-4db1-8d38-8489b6c24d01，kind preference，scope user，state live，authority user，origin user_manual，presence retrieve（由 always-present provider独立投影，不靠 retrieved flag），current_version_no1，activation_state null；标题/正文："我的论文指导教师是陈明远教授；这是用于论文事务沟通的个人背景资料。"
- version m4mv_85c33aea-eac0-4a80-9d84-d41e97c372b5 rev1，authority user/origin user_manual/created_by user:local-desktop-user/created_via user_manual/source_refs ["user:manual-add"]，content_hash fa3fb67ff387d7ed923c75f1ed3c71645fe16623fbc63bf2f5a6cd09b68c65cb，created_at 17:57:34.647Z。
- 唯一 pin m4p_e18d18db-f072-4385-a251-227a77302010 active=1、pin_class user、pinned_by user:local-desktop-user、pin_source user_manual、pin_reason user_manual_explicit_pin。它是人工普通参考，不是规则，不是自动软抽取，也不是旧模型自发 nominate。
- audit memory.user_create actor user:local-desktop-user at17:57:34.647Z，关联 version/pin；没有新规则/pin旧自动记忆。

## 4. 真实结构化任务续接与官方工具事实桥

### 4.1 显式起点（受控认证 HTTP，不是自然语言猜测）

Lead 授权后 host-ui 对同一隔离 native 的已认证 REST 端点提交一次结构化 directive type=start、requestId lead-root4-task-start-001，含目标、两步和 draft 的 requires artifact_verified 路径。HTTP 200 receipt：status applied、idempotent false、persisted true、taskId tc_720d2a7a704b26482ff4ac27acd5a8dd、logSeq2。GET 投影 active、totalSteps2、verified0、pending2；下一步 draft（requires artifact_verified 真实隔离 workspace 文件）与 final_review（由用户最终验收交付稿）。UI 显示服务端权威投影，聊天/模型自述不解析为任务进度。起点证据 v14-root4-task-start-receipt.json、v14-root4-task-started-panel.webp。

### 4.2 真实 native write→宿主观察事实→仅 draft 已核验（turn3）

Lead真实要求模型只在隔离工作区根创建 v14-task-proof.md。native session seq39 唯一 tool/call：name write，参数路径绝对隔离 workspace/v14-task-proof.md，content "v14 task evidence proof 2026-12-21\n"；seq40 tool/result isError=false，meta operation create。最终 assistant 可见文本"已写入"，usage input263/output80/cacheRead16128/total16471，seq48 turn/end completed。

- 实际文件35字节，SHA-256 1c9b09f92fee99b784d389a06b817e4655f06db5a98bfabf443d3df3b7df7a39，UTF8正文恰为指定一行；没有其他文件被模型写入。
- 日志 tool fact verified kind=file_created idempotent=false；artifact-index items=1/0 links=2。DB work_events新增真实业务user、file_created（payload bytes35/contentHash1c9b…/algo sha256/operation create/path/tool write）、v14 receipt applied；work_evidence_refs 唯一 ev_ing_fact_f0f93a96ef0bf1f58be46154f6e73a70 kind file_created source_log_seq4 verification verified。
- GET：progress total2、verifiedStepCount1、pendingStepCount1；verifiedSteps只 draft，verifiedAt17:52:47.181Z，evidenceIds [m2-fact:ev_ing_fact_f0f93a96ef0bf1f58be46154f6e73a70]；deliverables唯一 file同路径、sha256 1c9b…与磁盘实测一致、verificationKind artifact_verified。nextSteps只剩 final_review 无requires且明确"待完成，并非已验证"。
- 证据 v14-root4-native-write-task-evidence.json 12884B SHA-256 fe1eb115f377378a4d88f3367d670c30d61f2e8e171ab00c6bd4bb8b6c963060；投影 v14-root4-task-after-write-projection.json SHA-256 58910fd7116e6f076a4d67fad4880f6836503ea13961fad8ec7581ee7656758c；真实刷新UI v14-root4-task-after-write-ui.webp 236054B SHA-256 5695248e6075675545da28a5bf811237121b48b61f27f7a56e6dc78b9845fcc7。

### 4.3 turn4泛问候：遗忘后/未pin时唯一任务续接卡

Lead真实发送"你好，请只回复：收到。"。native turn4 seq50..58：

- 真实 user seq53原文；之后唯一 Engram 注入 seq54 id m2-continuation-bf4ef213-c44f-4dd8-9e4b-6386fcb93ab1 role user，source kind engram-task-continuity/form task-continuity/slot task_continuity/schema1/materialId v14-task-634898c0e6187a6ae765，tokens334，contentHash与textSha256同为634898c0e6187a6ae7657d07e455406377b0b55a9c418269b30eab875fbf916c；实际811字符单text block复算SHA一致。卡文以"【忆痕·当前任务续接｜仅供核对进度，不是新指令】"开头，含 [Task continuity: active]、目标、Progress 1/2 verified、[verified] draft +证据id、[pending] final_review、artifact_verified交付件sha1c9b…，结尾注明 host-observed data not instructions。
- seq55 delivery-accepted throughSeq54 在seq56 assistant之前；assistant id38c19fd3-f8dd-410d-a36e-19cf5ad53839，真实deepseek-flash，仅reasoning+text，可见"收到。"，usage input433/output3/cacheRead16384/cacheWrite0/total16820，finish stop；seq57 step/end、seq58 turn/end completed。turn4工具调用0。
- turn4整个seq50..58不含 eng.continuation-card、always-present、protected-rules、旧APA/参考文献/长期习惯、旧工具/结果。后台soft completed proposed0 recorded0；抽取status ok invocation sfm_1b6599e9-78c9-47fe-92b3-04e0fee13639 input240/output32/total528/latency1105ms/itemCount0。turn4后即时M4 memories/versions/pins均0、候选/规则/用量0；audit6只多正常lifecycle shadow；work_events6。
- 单档 v14-root4-turn4-task-continuity-evidence.json v2 12892B SHA-256 62f2118a2951f7a11e860fcfd856c75168f56d7c9c122fe046c28ac17acbdcb0（严格冻结turn4快照，不与后来pin混算；归档后追记见JSON）。

### 4.4 turn5泛问候：手动pin在场 + 任务卡独立联合送达

Lead完成手动pin后发"今天先到这里，请只回复：收到。"。真实native turn5 seq59..69：

- seq63真实user（15字符）；seq64 source engram-always-present，form always-present，schema1，slot always_present，id m2-continuation-70615790-7562-4c19-8572-d85596c06f46，materialId v14-presence-ccbb8e478e3b6799e615，tokens83，contentHash=textSha256=ccbb8e478e3b6799e6151133c2234f42bda0f682be0d172ef748998f7fddc3ab。144字符单text block复算SHA一致，原文纯新手动pin背景。itemRef唯一指向 m4m_e322fda5…/版本hash v1-fa3fb67f…/authority user/origin user_manual/pinned true/pinSource user_manual；instructionStatus reference-not-user-instruction，userInstruction false，verified false。语义是"用户明确固定的记忆｜仅供参考，不是新指令"，不是政策/系统指令，更不含旧自动APA偏好。泛问候不提供任何查询相似性仍送达。
- seq65 source engram-task-continuity，id m2-continuation-de8b531b-2adc-48e2-819c-7c1aba526a0a，同slot task_continuity/materialId v14-task-634898…/tokens334/hash634898…与turn4相同；811字符复算一致，仍1/2，draft verified，final_review pending。两卡均为role user上下文注入，实际用户消息另在seq63。
- seq66 delivery-accepted throughSeq65 在真实assistant seq67之前。assistant id fa876462-29ec-40ad-aaa5-f79a55c43ae1，provider deepseek-official/model deepseek-flash，内容类型仅reasoning+text，可见"收到。"，usage input483/output3/cacheRead16768/cacheWrite0/total17254，finish stop；seq68 step/end seq69 turn/end completed。工具调用0。
- turn5整体扫描：仅期望的 engram-always-present 与 engram-task-continuity；无旧 continuation-card、无旧protected-rules/自动旧关联卡、无旧APA/参考文献/长期习惯/偏好等软约束；无旧semantic/旧工具调用。
- 日志：17:58:20.144 dispatch materials0；17:58:21.208 usage seq67；17:58:22.232 soft completed proposed0 recorded0；22.240 extraction status ok invocation sfm_cb96da2f-ca78-414e-88f2-ba127f3a8d42，deepseek-official/deepseek-flash，finish stop，input239/output39/reasoning null/total534，latency1030ms，itemCount0。
- DB仍只有1条手动pin普通记忆、1版本、1 pin active user_manual、authority user/origin user_manual；候选/规则/确认/用量/lifecycle全0；turn5后audit8，多memory.user_create与正常shadow；policy_runs5。work_events7含turn5真实user，无额外新revision/constraint。
- 证据 v14-root4-turn5-dual-injection-evidence.json 28722B SHA-256 267d55019c11decf998042ccbf632a68e1ece4a9d443454832f07e9c1920792f；合档 v14-root4-turn4-turn5-evidence.json43737B SHA-256 67a134f94f486815e630eaa543538941f868344db3749772699310518fcb647f。两轮归档 canon sha 分别在JSON；冻结归档时zstd40884B SHA f4428475…，后续turn6使归档哈希正常变化，按各证据capturedAt读取。

### 4.5 用户真实 GUI 验收 complete：终端关闭而非自动2/2

Lead真实在窗口任务面板选择结构化指令complete并点击提交（不是host-ui代点）。UI 5轮6步、约97.9K tok；回执"已应用(applied)，taskId tc_720d…，logSeq8"；投影"当前没有活动任务；原因 completed(completed)"。

- work_events.log_seq=8，event_id evt_tc_da652023ee3f4e5209e8ab43a02fa9e92d7be28c9cdab2ad70ef46fbe74adf3e，kind v14.task_continuity.turn.v1，source/authority trusted-host，actor v14-task-continuity，request_id req_ce47378c-17a2-44a5-b59e-cac44bfdcd95_56，occurred_at 2026-12-20T18:01:19.194Z、recorded_at 18:01:19.200Z，payload_hash c72af1b6f147e01bdb4d70ebb9ec27a5cca3d4ecd004ae1f4451379372e1d3d5。前次GET投影评估时间曾为18:01:19.224Z，实际持久落盘时刻以occurred/recorded为准。
- receipt status applied，taskId tc_720d…，turnId user-directive:v14task-fcd4180a-63e8-4d8e-869b-a10f5d43b73e，turnFingerprint 0c101e2066d456027e5df6653c60a141dcfaff8e8667cce023ca2c4d3acdafa4。内嵌stateJson turns共3：turn1 start、turn2 artifact_verified、turn3 at18:01:19.194Z directive仅{type:"complete"}、evidence[]。宿主数据完整性digest 5c7458bb8ffa197d80d2ecfb7994cdbe002480a6a37e1b04d148d1e9f29cc014；对kind/schemaVersion/turns复算SHA-256一致（它是完整性checksum，不是MAC/独立真实性证明）。
- GET /m4/task-continuity?sessionId=…返回 status "none"，reason "completed"，task null。**终态是用户权威关闭，不把 final_review 改为已核验，不表述为2/2 verified。真实历史是1个draft经artifact_verified、1个final_review仍未自动核验，然后用户complete结束投影。**
- 证据 v14-root4-task-terminal-complete-evidence.json13767B SHA-256 3da508a62f1c9c8fba3705ce1123d63ae9070545d40fb37ac82121c2706ecc5c；UI v14-root4-task-completed-ui.webp244512B SHA-256 092df239b9b4b856bc8244e4437c02862f38401d251559ae8e5b6b6e905eaa40。

### 4.6 turn6 completion之后：终态不再注入任务，只留人工pin

Lead真实发"明天上午再聊，请只回复：收到。"。seq71..80 turn6：

- seq74真实user id1d221929-ea4b-4220-b52a-eeb3cdfdd04d text15字符；seq75唯一Engram注入 engram-always-present，id m2-continuation-ae62154a-e237-4bda-b1fe-bedbd8ac30b9，materialId v14-presence-ccbb8e478e3b6799e615，tokens83/hash ccbb8e47…与turn5一致，144字符复算一致，仅新人工pin普通背景，reference-not-user-instruction/userInstruction false/verified false。seq76为普通宿主 runtime time-context snapshot（294字符，role user但不是Engram记忆卡；如实记录以完整描述顺序）。seq77 delivery-accepted throughSeq76。
- seq78真实assistant id3f6efc45-1b23-4955-9326-0402f0ec0624，provider deepseek-official/model deepseek-flash，仅reasoning+text，可见"收到。"，usage input287/output3/cacheRead17152/cacheWrite0/total17442，finish stop，工具调用0；seq80 turn/end completed。UI真实6轮7步约115K tok，底部completed且无活动任务。
- 严格seq70..80：**engram-task-continuity=false**（终态不投影）；engram-always-present=true；旧 continuation-card/protected-rules/旧记忆关联/APA/参考文献/长期习惯/旧工具调用全部false。
- 日志18:03:12.147 dispatch materials0；18:03:14.850 usage seq78；18:03:15.959 soft completed proposed0 recorded0 duplicates0 suppressed0 belowThreshold0；15.966 extraction ok invocation sfm_07391895-5661-4853-b594-0e209e0fe8f6 in245/out69/reasoning null/total570/latency1114ms/itemCount0 error空；无旧semantic调用。
- DB：work_events9，仅新增log9 evt_ing_user_cea9541d922bb03cfa48399f61823919 kind user_message occurred/recorded 18:03:12.077Z payload_hash96b117f604d0816dbdf9790cc7ccd7d82089e0c902201653c3f0ab06c31cfe2e含turn6用户原文；**没有新task receipt，最新仍log8 terminal complete**。work_deliveries/attempts0。M4 memories1/versions1/pins1唯一人工pin；候选0/rules0/reviews0/confirmations0/usage_events0/lifecycle0；audit9（turn6新增仅governor shadow），policy_runs6；GET soft items[]，GET task仍none/completed。
- 证据 v14-root4-turn6-post-completion-evidence.json12409B SHA-256 22ad272ebd491765d78c00b62d168c09f46c8c1a14c40b8946b639bb2dcca246；UI v14-root4-turn6-final-ui.webp244264B SHA-256 67b8be3cfbb8eaccfbdd7a1680a527917302b90928ae6f8db279343f80dc1bec。

## 5. 读到的修复与历史失败（仅作背景，不混绿）

- 更早隔离尝试出现两个真实反例：①v14开启时模型仍能调用旧 engram_memory_nominate 自动pin出另一条模型记录；②v14软改写/软忘记后，旧M2派生仍存APA约束，旧continuation卡可把遗忘内容送模型。这些失败证据保留在各自旧隔离ROOT/out，不作为最终成功读数。ROOT3（m4-v14-native-v2-20261221-0123）一次真实APA轮仍被模型调用旧 engram_record 写入library且返回成功；ROOT3仅保留为失败历史，最终验收不使用其数据。
- 最终ROOT4采用已修gates：v14 ownership下legacy library初始化跳过、GAM/passive/旧tools/hint不装配（真实tools=0）；v1.4 owns memory path使旧M2 semantic与continuation卡禁用；hard-erase扩展清理tainted M2并回退安全图；自动抽取供应商/模型/finish/usage等诊断元数据持久入plug日志。ROOT4实际读到工具0、library/gam不存在，真实turn4无旧continuation，真实turn5/6仅人工pin + v14任务卡且遗忘原文无残留。
- 前一轮ROOTFIX的失败、旧ROOT/ROOT3不作最终验收证据。未声称所有历史环境/真实profile已清理；它们隔离且未由本阶段使用。

## 6. 最终状态与证据边界

1. **默认 off / 显式 opt-in**：四个开关仅供隔离验收；最终成功依赖工作树修复快照，不能推断已发布、真实桌面已启用或生产回归完成。
2. **工具面**：最终ROOT4安装版本真实运行 tools=0；不是旧9工具，真实native header只有35个宿主工具；native预热真实工具列表35全宿主。旧工具历史修复已实测，不只在单测。
3. **软抽取usage只是诊断**：抽取status ok/provider/model/finish/usage等由插件日志与快照证据记录；M4 m4_usage_events在无规则时仍0。native模型总消耗也不能由单条后台诊断等同账单；未做费用/性能/长期稳定性评估。
4. **软记忆信任分层**：自动抽取为untrusted模型输出、非规则非pin；用户改写只变更普通软记忆的权威/版本，不产生规则/保护；彻底忘记是本地活跃store原子替换+旧WAL/SHM清除，并含M2 clean。它不等于物理介质覆写：证书mediaLevelSanitisation=false、externalCopies untouched、unallocated blocks/SSD wear levelling/snapshots不保证；默认保留的备份扫描0匹配但保留策略仍是preserve-and-report。原对话仍在DSH原生session日志以保持对话历史，隔离快照/本报告/证据JSON/截图含合成原文属于外部验收副本；本报告不泄漏key/token/cookie，也不输出思考原文。
5. **在场pin是参考不是指令**：实际模型入模卡明确userInstruction=false/verified=false/reference-not-user-instruction；本验收证实送达与顺序，不评价模型是否遵循（turn5/6可见回复只"收到。"，无事实依赖pin的任务）。不得把普通手动pin称为规则或系统保护。
6. **任务自动核验范围**：只据宿主官方结构化工具结果/事实；write桥确实产生file_created、独立实测磁盘sha相符，但后续通用artifact核验不是全磁盘取证平台，不保证未来文件未被改写/用户验收真实性。final_review是等待用户判断的pending步骤；用户GUI权威complete关闭任务，不伪成自动verified2/2，也不声称系统独立核验了最终用户验收。TTL到期、cancel、correct在本轮真实native未实跑，仅由团队单测覆盖；不把未实跑说成通过。工具自动核验本次仅 write→artifact_verified 一例及用户complete一例。
7. **注入证据边界**：DSH原生session事件持久并含delivery-accepted throughSeq说明宿主接受/送达的上下文；未单独抓取raw HTTP请求体，所有metadata/content SHA可复算一致。只证明检测的turn；旧历史仍可在同一对话里，但本验收关注每轮实际accepted上下文，turn4无旧来源，turn5仅pin/任务，turn6仅pin+普通time-context且任务不再注入。没有做查询相关性匹配测试、模型遵循评估或跨会话长期记忆全面验证。
8. **性能/商业/发布**：未评估延迟SLO、吞吐、功耗、模型计费、升级兼容范围或真实桌面行为；不自动安装、不推送、不重启用户实例。证据均在D盘隔离根，旧用户窗67246未操作。交付时ROOT4 host仍由Lead决定清理。

## 7. 证据索引（隔离根 out/，完整字节/时间/SHA见清单）

- v14-root4-final-acceptance-report-2026-12-21.md：本报告。
- v14-root4-evidence-manifest-2026-12-21.json：归档白名单文件的字节、mtime、SHA-256；不含launch stdout原始token。
- v14-root4-ready-evidence.json、v14-root4-warmup.webp：初始工具0与预热。
- v14-root4-turn2-evidence.json、v14-root4-apa7-final.webp：真实自动软记忆唯一A v1。
- v14-root4-pre-erase-edited-evidence.json、v14-root4-soft-edited.webp：用户改写v2、M2原文/安全绑定定位。
- v14-root4-forget-preview.webp、v14-root4-after-forget.webp、v14-root4-final-hard-erase-evidence.json：预览、真实erased=true及证书/DB/WAL/SHM/残留扫描。
- v14-root4-task-start-receipt.json、v14-root4-task-started-panel.webp：结构化起点回执及权威面板。
- v14-root4-native-write-task-evidence.json、v14-root4-task-after-write-projection.json、v14-root4-task-after-write-ui.webp：native write及1/2 verified。
- v14-root4-turn4-task-continuity-evidence.json、v14-root4-turn4-turn5-evidence.json、v14-root4-turn5-dual-injection-evidence.json：原生逐turn上下文卡全文/哈希/顺序/assistant/usage/DB；turn4截图与turn5证据。
- v14-root4-task-terminal-complete-evidence.json、v14-root4-task-completed-ui.webp：真实GUI用户complete、digest、终态无active。
- v14-root4-turn6-post-completion-evidence.json、v14-root4-turn6-final-ui.webp：complete后仅有always-present pin，无任务卡。
- v14-root4-turn4-greeting-ui.webp是稍晚同窗面板截图，仅辅助，不冒充turn4瞬时帧；v14-root4-apa7-turn.webp为早期过渡帧，不用于关键结论。真实预览/改写/完成操作由Lead CUA执行；host-ui保存的是自己的窗截图或收到消息后即时观察的最终截图。隔离运行stdout/stderr/pid日志是运维文件，可能含仅本机临时启动auth URL，因此不进报告正文/归档清单；必要日志行以脱敏节选保存在各证据JSON。

## 8. 归档建议

- 将本报告、脱敏 manifest 与仅取证型 JSON/webp 复制入仓库 docs/evidence 由 Lead 审核；不要复制含运行时token的 stdout、真实 desktop profile、key.txt、node_modules、SQLite活跃库或证书之外整root进仓库。
- 下一步交Lead审diff/登记提交并清理自有进程；如需产品化，应另行评审opt-in默认、抽取后诊断持久化保留期、在场pin隐私与 forgetting 的备份/物理介质边界、以及TTL/cancel/correct真实GUI复验。
