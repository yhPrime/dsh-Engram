# K8a 实施计划：Server Adapter 操作核心（K8 前半）

- 日期：2026-12-23；状态：已执行（K8a Server Adapter 操作核心完成；验收见 `docs/operations/k8a-server-adapter-acceptance.md`）。起点 v5/main `6aed456`，732/732；最终 755/755。K8b 接线仍待办。
- 范围：新增 `packages/adapters/server-adapter`，作为宿主无关的 Server Adapter 操作面（不做真实 DSH ctx/slot 接线；留 K8b）。

## 1. 设计

- 服务 `serverAdapter`，契约 `engram.server.adapter`，方法：`status,propose,find,open,read,feedback,runSleep,sessionEnded,listTools,buildToolDefinitions,callTool`。注入 `disclosureGate,sleepRuntime`。
- 自动/显式披露直接委托 disclosureGate：propose（T0/T1 消息结果原样返回，由宿主决定注入）、find/open/read/feedback；不自行改写 token/预算/校验。
- sleep：`runSleep({trigger?='manual',...})` 委托 sleepRuntime.run；`sessionEnded(input)` 将 trigger 强制为 'session-end'（source/limit 其余照传），作为 DSH 的会话完成 hook 入口；不拥有 source/timer。
- `status()`：返回 `{disclosure: disclosureGate.status(), sleep: sleepRuntime.status()}`，只读；调用方不得把 underlying 内部对象透传。
- 工具定义：5 个模型工具 `engram_find({intent})`、`engram_open({ref})`、`engram_read({ref,full?,sections?,file?})`、`engram_feedback({ref,outcome,note?,actor?})`、`engram_sleep({trigger?})`。`listTools()` 返回冻结描述；`buildToolDefinitions(defineTool)` 调注入的 DSH defineTool 生成工具对象并返回数组，`execute` 调同一个 `callTool`。不直接 import DSH 包；K8b 由 dsh-engram 外壳用宿主 defineTool 提供。
- `callTool(name,args)` 仅 Map 白名单，未知/原型名→ServerAdapterError `SERVER_TOOL_UNKNOWN`；已知→适配方法；不吞底层错误。ServerAdapterError 另有 `SERVER_INVALID`。
- 不做：真实 DSH hooks/tools/routes/ctx/slots；session 完成源实现/批次存储；官方 skill consumer 替换；任何 profile 改动。

## 2. 验收

- 委托保真：propose/find/open/read/feedback/runSleep/sessionEnded 的输入/返回/错误原样，不提前调用或二次解释；status 只读组合。
- 工具：5 个描述/参数集合；defineTool 未被提供/非法→SERVER_INVALID；defineTool 收到的定义名一致；execute 调 callTool；原型名/未知→SERVER_TOOL_UNKNOWN；listTools 修改不回内部。
- contracts/导出/workspace/node_modules/npm pack/包边界/README；对抗+红队；全量 732→新计数。
