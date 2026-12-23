# K8c-2 认证 Command HTTP 路由验收（round 49）

- Host 新增 exact POST /engram-api/command，auth required，可选 webServer 注入下注册；handler 校验 POST、application/json、64KiB 上限，并委托 rt.services.commandApi.execute(action,input??{})。
- 真实隔离 web7 验证（token session）：unauth POST -> 401；认证 GET -> 405 ENGRAM_COMMAND_METHOD_NOT_ALLOWED；badjson -> 400 ENGRAM_COMMAND_BODY_INVALID；unknown action -> 400 COMMAND_UNKNOWN；controls.setEnabled 缺字段 -> 400 COMMAND_INVALID；合法 no-op controls.clearOverride ui.star-map -> 200 ok:true。
- host-wiring 新增 command 路由 + 既有 View/external 路由断言；全仓 808/808。
- Client UI 尚未有命令按钮；只验证了 Host 路由与 commandApi 委托。
