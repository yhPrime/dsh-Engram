# K5b 验收记录：disclosure-gate T0–T3（K5 收口）

- 日期：2026-12-23。
- 起点：`65b241f`（K5a 完成，516/516）；计划 `d2d4815`；基线 `37684ba`；修复/加固 `18dbc42`；对抗/包边界 `a285a11`。
- 状态：**K5b 完成，K5 检索/披露里程碑收口；整个 v5 仍 active。** 下一步 K6 sleep-runtime。未安装、未推送、未发版。

## 1. 交付

- 新包 `packages/system/disclosure-gate`（engram-disclosure-gate 0.1.0-k5.0）：服务 `disclosureGate`，6 方法 `status, propose, open, find, read, feedback`，开关 `retrieval.disclosure`；`K5_CONTRACTS` = [embedding-local, index-engine, disclosure-gate]（全部 frozen）。
- **T0**：`propose` 零命中原样零注入（messages/refs=[]、无 systemPrompt）；embedding 或 index 关闭时返回 tier0/2 paused + code+reason，不回落词法。
- **T1**：只发一条普通 source 消息，固定句 + 最多 3 个短期 ref token，≤600 码点；无 name/slug/title/theme/tag/summary/score/type/ordinal 明文。不调用主模型。
- **T2**：`open(ref)` 只给：memory theme+同主题 active 数；experience conditions/tags；skill name/description/H2 标题（id,required）/resources。`find(intent)` 显式搜索并返回带新 ref 的 T2 metadata；不注入 T1。
- **T3**：`read({ref,full:true|sections|file})` 才给正文；memory/experience 隐式 body 节；skill sections 自动并入 required（默认全部 required，仅标题显式 `<!-- engram:optional -->` 才可选）；预算按 Unicode 码点，超限 `DISCLOSURE_BUDGET_EXCEEDED` 整次拒绝、不截断；file 只读 manifest 内文件并校验 sha/size，脚本不自动执行；每次 T2/T3 重新校验 manifest 全部文件，变化→`DISCLOSURE_CONTENT_CHANGED`。
- 引用：HMAC 签名短期 token（默认 TTL 5min，每实例随机 secret；payload 含 node id+expiry），不存 ref 表/会话目录/累积清单；每次 open/read/feedback 重新验签+查当前 active 状态和 pack 主开关，禁用即时拒绝。
- feedback：入 governance.recordFeedback；不自动改 state。
- 无新 SQLite 迁移、无新 GAM 类型；K5 共 3 包均本地 MIT/真实 npm pack 已验。

## 2. 测试与覆盖率

- 起始 516；最终 **574/574 pass**；新增 58：contracts K5b 1、disclosure 基础 15、对抗 36、K5b 包边界 6。
- 覆盖：`disclosure-gate.js` 99.37% 行 / 95.42% 分支 / 97.87% 函数；全仓 94.16% 行 / 92.18% 分支。
- 对抗覆盖：T0/T1 泄漏与预算、T2 三类 metadata 无正文、T3 全量/节/必需节/optional/未知/码点预算等值/越1整拒、file 路径/sha/同长度篡改/删除、ref TTL/篡改/跨secret/retire/deprecate/pack off/即时失效、find paused、feedback、开关/重挂、getter 首读、无累积、真实 npm pack 解包 T0→T3。
- 修复后三轮 56/56 disclosure（14+36+6），全仓 574/574；红队独立复核确认无正文泄漏/预算绕过。

## 3. 确认缺陷与修复/加固

- **确认缺陷（中，已修）：T2/T3 只校验 SKILL.md**，同长度篡改脚本后 open/full 仍成功。按蓝图“每次加载核对摘要”改为 T2/T3 每次校验 manifest 全部文件；缺失/变化→CONTENT_CHANGED。补 [REGRESSION]。
- 红队疑似一并收紧：H2 节解析跳过 ```/~~~ 围栏代码并沿用 CommonMark 的字符+长度匹配（4 反引号围栏不会被 3 反引号提前关闭；代码中的 `##` 不再变可选节、不能藏 required 内容）；feedback 改走当前引用校验（retire/deprecate/pack off 即 REF_REVOKED）；index 关闭时 propose/find 返回 paused 形状；T1 超预算 token 改跳过（不再提前停止扫描）；base64url 签名必须规范；#skillFile 强制安全相对路径；propose limit 严格正整数；T3 空 title 省略。
- 观察/边界：T1 ref payload 的 node id/expiry 可 base64url 解码（无标题/正文/score/type；已声明）；read 的 sections:[] 对 memory/experience 会返回隐式 body（未定义为空节）；propose/find 的非法 index option 仍透出 IndexEngineError；root README/验收/项目信息在本提交收尾。

## 4. 边界与未做

- 本步只提供 gate API 与其返回的消息/预算；真正接入宿主 system prompt/会话是在 K8 Server Adapter（此前不得声称系统级 T0 已由宿主验证）。
- 无 UI、无自动注入、无 session 持久化；引用只在进程内有效（重启不同 secret 即失效）；无外部技能 overlay 开关（后续 K8）；无自动反馈改状态（experience feedback 弱化仍由 Experience Pack 自己的 recordOutcome API）。
- T2/T3 skill 节以 H2 为主；“节”不含围栏代码内伪标题；H3 不是可单独 open 的节。
- K5 闭环后下一步：K6 sleep-runtime（游标、单飞、幂等、草案、索引增量）。
