# M4 R10 隔离真实 GUI：AI 优化采用/恢复证据快照（2026-12-20）

> 仅真实隔离实例 main 18612 / Electron 用户数据 ROOT\electron；合成夹具；未操作真实 profile/.exp。本文只记录事实；规则审核截断失败不记 pass。

## 1. GUI 事件链（Lead CUA 真实点击，本代理只读截图/AX/文件）
- 窗口：最终自有 `984876`，自有用户数据 ROOT\electron；用户窗 67246 未动。证据图保存于 `D:\DSH-data\tmp\m4-gui-model-r10-20261220\lead-evidence\`。
- 07:39:26Z `01-real-native-health-reply.webp` 自动预热回复「隔离界面已就绪。」完成，输入区和 M4 dock 可见；此后未再发送任何 GUI 消息。
- 07:41:04Z `02-draftA-original-in-gui.webp` 原稿 draftA 可见。draftA（71 字符）：「请帮我写个发布说明吧，就是那个新版本上线的事情，然后要把时间和影响范围讲一下，还要说如果出问题了怎么回滚，尽量简洁一点用三条说清楚，别写太长。」
- 07:41:34Z `03-ai-polish-candidate.webp`（Lead CUA 真实点击 AI 优化后，响应候选 UI）：「请帮我写一份新版本上线的发布说明，内容包括上线时间和影响范围，并说明出现问题的回滚方式。请尽量简洁，用三条说清楚，不要写太长。」面板标题「AI 优化候选（尚未采用）」，当时输入框仍原稿，线程 1轮1步。该候选与 07:31 独立 HTTP API 的候选措辞不同；属于新的真实响应。
- 07:42:30Z `04-after-replace-draft.webp` Lead 点击替换草稿，输入为上述新候选。
- 07:42:44Z `05-after-restore-original.webp` Lead 点击恢复，输入恢复 draftA；卡「草稿原稿备份」「已恢复原稿（仅文字；内联引用与附件不会随之恢复）」「已替换当前草稿…没有发送消息，也没有写入记忆…只有手动发送后对话才会变化」。线程仍 1轮1步。
- 我的脱敏副本：`ROOT\out\r10-gui-polish-candidate.webp` 230624B sha256 ff7858d9b4cd89e7c50fccb33afb6768beceda7247cee35a85e96e8ffb43d9b1 = Lead 03；`ROOT\out\r10-gui-polish-restored.webp` 202868B sha256 7cd76b281012fc315e57b067e27afaa964a476c726545445da15debad3492a69 = Lead 05。Lead 04 sha256 ea076f886f259495efe0238b1ad81d1a832ae822b233a87ea0fe2a87998e9fa4。

## 2. 前端调用与边界（repo client/93-composer-assist.js）
- `startPolish` 412-448：只从当前 `props` 读 `draft,draftRev,sessionId,phase`；仅当 `phase==="plain"` 且 draft 非空；POST `/m4/polish` body `{draft,sessionId?}`（无 history、无常驻上下文、无 prompt 控件）；AbortController/timeoutMs45000；成功要求 data.candidateText 非空；只在点击调用，未自动调用。
- `acceptPolishCandidate` 449-470：仅候选 ready、snapshot matches 当前 draft/draftRev 且 phase plain；有 inline 时先确认；`cur.actions.setDraft(current.candidateText)` 唯一写回输入的方式；不 submit。原稿以组件内存备份，不持久化到 DB。
- `restoreOriginal` 471-482：仅当仍 phase plain 且当前 draft === 已采用候选全文，调用 `actions.setDraft(backup.originalText)`；备份只文字，不恢复引用/附件；是显式恢复而非宿主 undo/redo 快捷键。
- `dismissPolish` 413-417、卸载/sessionId effect 380-394 清理 timer/controller/state。

## 3. 服务端真实模型/无副作用的证据与缺口
- `ui/api-m4.js:166-202` POST /m4/polish：仅允许 body keys draft/sessionId；把客户端断开映射 AbortController；调用 `m4.polishService.optimize(input)`；只将 candidateText/usage 及受控元数据返回 HTTP 200；没有 session append、send、记忆写入或库写入调用。
- `kernel/continuity/polish-provider.js:303-411`：校验 draft/边界；`sessionId` 仅送 trusted getRoute；使用 `hostChat` system=固定 POLISH_SYSTEM_PROMPT、user=当前 draft JSON；maxTokens默认1024、timeout30000、input/candidate最多16000字符。严格解析 raw JSON 仅 candidateText；截断拒绝半成品；无工具/无会话日志写入。`getLastRunMetadata()` 只保存在进程内存（：412）。
- **独立早先真实 HTTP API 运行**（不同 invocation，不冒充 GUI 点击）：`ROOT\out\api-polish-a.json` 保存 at07:31:40.130Z，对 HEALTH_SID draftA 真调成功。HTTP200, data 候选「请帮我写一份新版本上线的发布说明。请用三条简洁说明，分别涵盖上线时间、影响范围，以及出问题时的回滚方式；整体尽量简洁，不要写太长。」provider deepseek-official / model deepseek-flash / channel host / finish.kind stop / usage input561 output152 total713 / latencyMs1033 / invocationId **mp_8cb27fcc-166e-432d-a8f5-a7652a14999c** / promptVersion polish-prompt-v1 / promptHash 9ec8f80406b9d9c8689199d900a202345e6409e1dc28166d0f1d79ef2543a768 / inputChars71 candidateChars65 / status ok / usageScope polish。
- **GUI 点击事件精确元数据缺口（如实）**：生产装配 `kernel/continuity/plugin-runtime.js:181` 调用 createPolishProvider 没传 onMetadata；返回的 polisher 未挂持久账，plugin-apply.log 无 polish 调用记录，m4_usage_events 仅1条 rule_review error 行。因此上述 invocationId/token 只属于 HTTP API 运行，不能写成 07:41 GUI 点击的 invocation；GUI 真实成功由独立截图（候选不同措辞）、前端只在成功响应后 setPolish(ready) 和随后真实 setDraft/恢复的可观察状态证明。若验收必须逐调用审计，建议后续把 polish onMetadata 接入脱敏有界账本（M0/M4 后项，本代理未改代码）。
- 未发消息：唯一 GUI session `session-1d3397ea-344a-4043-bc96-f63372723d7e` 的 `session.v4.jsonl.zstd` 38139B，mtime07:39:16.000Z（规则提交前后仍不变）；解压23事件仅一个 turn，真实用户只有 seq10 预热；之后无 user/message、request、assistant 或 tool。UI 也1轮1步。早先另有官方RPC HEALTH_SID作健康/API验证，不混算GUI点击。
- 未写记忆草稿：只读 SQLite 对全部表所有 text/summary/payload/content等列的 LIKE `%请帮我写%` 命中0；m4_audit_events 18行=夹具写入/更新/释放/生命周期shadow+规则提交；无 polish/replace/restore 审计。m4_memories 7含6条合成夹具+1条待审规则；m4_memory_versions8（夹具6 + E1 v2额外版本 + 待审规则1）；规则1、版本1、确认1、review1(error)、usage1；m4_rule_findings/decisions均0。
- 文件级扫描 ROOT\engram、ROOT\home\{agents,profiles,storages,sessions} 可读文本/SQLite/JSON/解压zstd：116文件10,350,070B，原稿/候选措辞命中0；唯一命中为 `engram\engram.sqlite3-wal` 中已提交待审规则「再补充必要步骤」，属预期用户点击永久记住(规则)，不是草稿自动落库。二进制截图/缓存不在该扫描证明范围。

## 4. 次日重试前的真实失败快照（不称 pass）
- `ROOT\out\r10-gui-rule-pass-truncated.webp` 219162B sha256 134bf37bbe93fc9ec6ff7abdc20f852a2a04d04764133ffaa9cf8d8a8b458140，mtime07:43:52Z。截图「规则审查暂未完成，暂未生效」「服务端仍保留这条待审规则，尚未生效」。
- 规则/版本/评审/usage 精确ID见上一阶段只读SQLite输出；review error RULE_REVIEW_TRUNCATED, input1088 output1024 total2112, latency4381ms；audit 原文：`rule review model output was truncated by the token limit (finish kind "maxtokens", maxTokens=1024); refusing to parse or accept partial findings`。未自动重试。
- Lead 15:47 通知 m4-arch 已把默认maxTokens提高4096，本代理仅重启自有加载，不自动重试或提交；本轮旧失败证据保留。
