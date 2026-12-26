# engram-client-adapter

Engram 的宿主无关客户端适配核心。它在 UI 外壳的贡献目录、只读 View DTO 与写命令之上提供一层稳定的客户端调用接口，供 DSH 或其他宿主的界面绑定使用；自身不包含宿主插件、浏览器全局、React、主题或缓存。

## Service

Contract `engram.client.adapter`, 4 methods：契约 `engram.client.adapter`，共 4 个方法。插件 `clientAdapterPlugin` 提供服务 `clientAdapter`，注入 `uiShell, commandApi`。`ClientAdapterError` 的 `CLIENT_INVALID` 只用于构造器协作者缺失或形状错误。

- `listContributions()` → shallow copies of `uiShell.listContributions()`：返回六个工作台描述符及启用标志，不建立新注册表，也不缓存结果。
- `getView(name,options={})` → delegates `uiShell.getView`：原样透传禁用状态（`{enabled:false,...}`）、未知视图与非法选项错误；开关关闭时不会越过外壳访问视图数据。
- `executeCommand(action,input={})` → delegates `commandApi.execute`：原样透传 UI 功能闸门、输入校验、领域错误与返回结果，不提供绕过入口。
- `renderLocalPage({active?,options?})` → delegates the local HTML document renderer in ui-shell：始终使用本适配器注入的 `uiShell`（调用方不能借参数替换为另一个外壳）；其余参数沿用本地页的快照语义，非对象参数使用本地页默认视图。

## Boundaries

本包不发明主题令牌、语言目录、真实 DSH slot ID 或宿主注册；这些由上层 UI 绑定拥有。适配器不直接访问存储、不启动服务器、不注册工具，构造或委托不会修改传入的协作者。宿主若需要自己的主题、本地化或页面挂载方式，应在这四个方法之外实现绑定。
