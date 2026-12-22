# K8b 实施计划：Client Adapter 核心（K8 中段）

- 日期：2026-12-23；状态：已执行（K8b Client Adapter 核心完成；验收见 `docs/operations/k8b-client-adapter-acceptance.md`）。起点 v5/main `745bf5d`，755/755；最终 775/775。K8c 真实 DSH 接线仍待办。
- 范围：新增 `packages/adapters/client-adapter` 核心；不写真实 DSH slot 注册/主题/本地化绑定，留 K8c。

## 1. 设计

- 服务 `clientAdapter`，契约 `engram.client.adapter`，4 方法 `listContributions, getView, executeCommand, renderLocalPage`；`K8_CONTRACTS` 增补。注入 uiShell, commandApi。
- `listContributions()` 直接返回 uiShell.listContributions() 的副本（6 个贡献、enabled 状态），不缓存/不绕过开关。
- `getView(name,options)` 委托 uiShell.getView（disabled 仍返回禁用结构，不触发 View API）。
- `executeCommand(action,input)` 委托 commandApi.execute；UI 开关/领域校验/错误由 command-api 和领域包决定；不改变 write 规则。
- `renderLocalPage({active,options})` 委托 ui-shell 的 renderLocalPage（完整 HTML 文档、可访问状态、无注入），不改现有 local UI。
- 无 DSH import、无浏览器全局依赖、无缓存/DOM/定时器；实际 slots/locale/theme 接入留 K8c。

## 2. 验收

- 委托保真（同引用/同错误）、开关 disabled 透传、未知 view 错误原样、执行命令成功/错误透传；listContributions 副本；构造器/方法缺失和 README/plan/contracts/workspace/pack 边界。
- 独立对抗+红队；全量 755→新计数。
