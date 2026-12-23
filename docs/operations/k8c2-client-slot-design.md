# K8c-2 Client 绑定设计记录（未实现）

- 日期：2026-12-23；HEAD e9f968c，798/798。仅只读查阅安装的 DSH 0.3.0-rc.4 docs，不新增未验证 client 代码。
- 目标：把 6 个 workbench 经真实 DSH slots 挂载，不替换 app root、不 append body、不使用 iframe 私页代替宿主主题。

## 已确认的公开 slot 约定

- `@deepseek-ai/dsh-client-ui-sidebar/README.md` §Global panel entries：插件把一个图标组件注册到 root-scoped `sidebar.panellist` list，带 `id`、可选 `order`、string 或 locale-aware `label`；同一 id 指向 layout 的 root-scoped `main` keyed slot（`conversation` 为保留 key）。
- `@deepseek-ai/dsh-client-ui-layout/README.md`：root main keyed slot 可注册 global panel；`ctx.layout.selectPanel(id)` 选中，`null` 回到 Conversation。没有 main registration 就选会抛错，不能只注册 sidebar 入口。
- `@deepseek-ai/dsh-client-ui-sidebar`：slot 注册作用域与注册顺序/生命周期由槽 owner 管理；未注册 panellist 不显示导航。
- DSH ui-plugin 文档：浏览器 artifact 采用 `window.__ModuleLoader__.load` lazy factory；React 由模块表提供；manifest 增加 `dsh.client`（platform/immediately/inject）与 `./client` export；UI 文案走 locale service、颜色用 theme tokens；组件内注册样式/清理随 React 卸载。

## 计划中的最小 Client 切片（未做）

1. 选一个全局 panel id（如 `engram`），注册 `sidebar.panellist` icon + `main` keyed component。
2. Component 只通过 Client Adapter contribution registry 读 6 个 workbench 描述（star-map、knowledge-tree、inbox、skill-manager、runtime-trace、controls），提供内部 tabs；先只读渲染 View DTO/HTML-safe 内容或后续实现 React 视图，不 import DSH 内部 primitives。
3. 真正的命令按钮走已存在的 command-api/共享接口（按 DSH Client 数据通道接入），不复制内核/存储；开关仍由 uiShell 门控。
4. 在隔离 DSH web profile 中加载 client bundle，核对 client manifest、slot 注册、theme light/dark、locale 文案、dispose 重载；无 browser/slot inspection 证据不能宣称生效。
5. 仍不得在未授权前改真实 desktop profile。

## 仍未验证/不能声称

- 没有本机 live `cordis_inspect` 的 slot 树/theme token 列表；以上是文档口径，不是 live 界面证据。
- 未实现任何 `client.js`、`dsh.client` manifest、locale/icon/detail，也未启动隔离 web UI 截图。
- 官方 skill 消费者停挂/provider/name 入口仍未做；T0 替换不成立。
