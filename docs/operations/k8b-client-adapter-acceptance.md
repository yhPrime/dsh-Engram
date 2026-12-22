# K8b 验收记录：Client Adapter 核心（K8 中段）

- 日期：2026-12-23。起点 745bf5d（K8a 完成，755/755）；计划 a5a303e；基线 97088e7；修复 247a808；对抗/边界 1dbeeaa；本文档随后提交。
- 状态：**K8b 完成，K8 仍进行**。已完成宿主无关的 Client Adapter 核心；真实 DSH slots/locale/theme 绑定与 dsh-engram 薄壳待 K8c。

## 1. 交付

- 新包 packages/adapters/client-adapter（engram-client-adapter 0.1.0-k8.0）：服务 clientAdapter，契约 engram.client.adapter 4 方法 listContributions,getView,executeCommand,renderLocalPage；K8_CONTRACTS 增补 CLIENT_ADAPTER_CONTRACT（当前 [server,client]）。
- 构造器校验 uiShell.listContributions/getView/bootstrap 与 commandApi.execute；任一缺失/非函数→ClientAdapterError CLIENT_INVALID，不提供 half-built 服务。
- listContributions 返回 uiShell 6 个贡献的逐项浅副本（无缓存、不绕过 enabled）；getView 委托 uiShell.getView（disabled/UI 错误原样）；executeCommand 委托 commandApi.execute（UI gate/字段校验/领域错误原样）；不重加门控、不绕道。
- renderLocalPage({active?,options?}) 委托 ui-shell renderLocalPage，但始终使用本 adapter 的 uiShell；外部 args.uiShell 不可覆盖，args getter 只读一次，非对象 args 默认页面。
- 无 DSH/React/浏览器 DOM import、无 theme token/locale catalog/slot id 伪造、无缓存；实际 DSH Client 接线留 K8c。依赖 engram-ui-shell/engram-command-api/engram-contracts。

## 2. 验证与覆盖率

- 全仓 **775/775 pass**（K8a 755 → 775，新增 20 = client-adapter 基础 4、对抗 11、K8b 包边界 5；contracts K8 断言是既有测试扩展）。
- 包内 20/20 三轮一致；全仓 775/775。覆盖率 client-adapter.js 100% 行 / 100% 分支 / 100% 函数；全仓 95.02% 行 / 92.92% 分支。
- 对抗覆盖：构造器全缺失矩阵（含独立缺 bootstrap）、委托同引用/同错误/this/默认{}新鲜、原型名透传、禁止 uiShell 覆盖（自有/inherited/__proto__/getter）、真实 UiShell+stub 集成、真实 npm pack 6 文件/解包依赖闭包导入、workspace/lock/node_modules/README/plan。
- 红队确认并复验：唯一确认缺陷为构造器漏校验 uiShell.bootstrap；已修（247a808）后 802C4DE6… 基础 4/4、无新缺陷。

## 3. 确认缺陷与观察

- 确认缺陷（低-中）：97088e7 构造器只查 listContributions/getView/execute，漏 uiShell.bootstrap；renderLocalPage 才抛 UiShellError。修后缺 bootstrap 构造期抛 ClientAdapterError CLIENT_INVALID，plugin.apply 不会提供 half-built。
- 观察：new ClientAdapter()/null 解构 TypeError（{} 才 CLIENT_INVALID，同 K8a）；manifest 声明 command-api/contracts 但 src 只用 engram-ui-shell（声明未用）；renderLocalPage enumerable own 的 uiShell getter 会先读一次再覆盖（值不会进 renderer）；Date/Map 等 non-plain args 走默认；listContributions 假定 uiShell 返回数组。
- 未做（K8c）：真实 DSH client.js 模块、ctx.slots.inject/register 实际接线、locale/theme token 采信、DSH host 插件 apply/hook/tool 注册、session source、dsh-engram 薄壳、官方 skill 停挂 opt-in 模板。

## 4. 下一步

K8c：真正 DSH Server/Client 薄接线与 dsh-engram 外壳；当前 Client Adapter 只是操作核心，不可宣称 DSH 实机 UI 已挂载。P0 预检（k8a-skill-consumer-precheck.md）仍：官方 tool-skill 未停挂、不能用拦截 prompt 假装 T0。
