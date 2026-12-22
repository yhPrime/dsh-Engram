# K8a 验收记录：Server Adapter 操作核心（K8 前半）

- 日期：2026-12-23。起点 6aed456（K7 完成，732/732）；计划 313529b；基线 6c3ef06；修复 bf5949f；对抗/边界 2f11b12；本文档随后提交。
- 状态：**K8a 完成，K8 仍进行**。已完成宿主无关的 Server Adapter 操作核心；真实 DSH hooks/tools/routes/ctx、session source、Client Adapter/slots 与 dsh-engram 外壳待 K8b。未安装、未改真实 profile、未推送、未发版。

## 1. 交付

- 新包 packages/adapters/server-adapter（engram-server-adapter 0.1.0-k8.0）：服务 serverAdapter，契约 engram.server.adapter 11 方法 status,propose,open,find,read,feedback,runSleep,sessionEnded,listTools,buildToolDefinitions,callTool；K8_CONTRACTS=[SERVER_ADAPTER_CONTRACT]。
- T0-T3/feedback 全部直接委托 disclosureGate，不重写 HMAC/预算/状态校验/T1 消息；propose 的 messages 原样返回由宿主决定注入。不写 prompt/transcript。
- runSleep 默认 trigger manual 并复制输入不改原对象；sessionEnded 强制 trigger session-end 并保留其余字段；非 plain 输入在 sessionEnded 本地抛 SERVER_INVALID，runSleep 按底层 SLEEP_INVALID 透传。sleep 的 source/timer 仍不在此包。
- status 只各调一次下层 status；其余原样透传。callTool 只接受 5 个 Map 白名单名；未知/原型名抛 ServerAdapterError SERVER_TOOL_UNKNOWN；非字符串 name 的 message 用安全 String 回退，toString 抛错不会逸出。
- 5 个模型工具：engram_find({intent})、engram_open({ref})、engram_read({ref,full?,sections?,file?})、engram_feedback({ref,outcome,note?,actor?})、engram_sleep({trigger?})。listTools 返回内层拷贝；buildToolDefinitions(defineTool) 调宿主传入的 DSH defineTool 恰 5 次，execute 走同一 callTool，output render 输出单 text JSON；不 import DSH 包。
- 本包目前不 import 任何 DSH/Node 内建、不碰 SQLite/GAM、不启 timer/network。README 明确 “host wiring K8b”。

## 2. 验证与覆盖率

- 全仓 **755/755 pass**（732 → 755，新增 23 = contracts 1、server-adapter 基础 4、对抗 13、K8a 包边界 5）。
- 包内 22/22 三轮一致；全仓 755/755。覆盖率 server-adapter.js 98.59% 行 / 97.10% 分支 / 100% 函数；全仓 95.00% 行 / 92.77% 分支。
- 真实宿主 defineTool（从安装态 app.asar 解出，仅临时验证）接受 5 个定义：参数 JSON Schema/required 正确；缺 intent → ToolArgsError INVALID_ARGS；合法 execute 到 callTool；engram_sleep {} → manual。
- 真实 kernel + disclosure-gate/sleep-runtime（stub source/extractor）：T1 propose→T2 open→T3 read→feedback 全通；真实 sleep runSleep manual / sessionEnded session-end 成功且不改输入；错误（DISCLOSURE_REF_INVALID、SLEEP_INVALID）原样传播。
- 包边界：真实 npm pack、解包零依赖 import、workspace/lock/node_modules、README/plan、无 DSH/sqlite/GAM/timer/network import。

## 3. 确认缺陷与加固

- 红队确认/低危：callTool 非字符串 name 在 String(name) 时可能抛 TypeError/原 Error 而非 SERVER_TOOL_UNKNOWN → 改为安全展示回退，仍保留普通值 message。
- 红队确认/低危：sessionEnded 非 plain 输入绕过 trigger 强制 → 非 plain 现在抛 SERVER_INVALID、不调用 sleep；README 已写清与 runSleep 的不对称。
- 对抗没有残留 [DEFECT]；两条观察加固后已纳入 [REGRESSION]。
- 观察：new ServerAdapter()/null 解构 TypeError（{} 才是 SERVER_INVALID，同前例）；listTools 外层/descriptor 是可修改新副本（内部目录冻结，改不回渗）；callTool 不额外做 args schema 验证（DSH defineTool/宿主做）；README "tiers-2" 用词；engram_sleep 描述已由 “manual only” 改为 “sleep pass, defaults to manual”。

## 4. P0：官方 skill 消费者停挂预检

见 docs/operations/k8a-skill-consumer-precheck.md。只读确认：安装的 @deepseek-ai/dsh@0.3.0-rc.4 的 dsh-base/cordis.patch.yml 仍包含 id skill → dsh-skill、skill-filesystem → dsh-skill-filesystem、tool-skill → dsh-tool-skill；当前 desktop profile 的 cordis.patch.yml 未对官方 tool-skill / skill-filesystem 做 disable（只看到 archify-skill-filesystem disabled）。profile patch 文件头证明顶层 YAML 数组可做 id-targeted override/disable，但未改真实 profile、未重启、未取得官方消费者已停挂的运行时证据。
- 结论：**不能声称已替换官方 skill 消费者或 T0 已成立**；不得拦截 prompt 假装 T0。K8b 只应给出 opt-in patch 模板/明确未生效，待用户另行授权安装/重启后再验证。

## 5. 未做（K8b）

真实 DSH plugin apply/ctx.tools.register/hooks 注入、会话完成 source、routes、Client Adapter（slots/locale/theme）、dsh-engram 薄壳与官方 skill provider 替换；没有修改真实 profile。下一轮 K8b。
