# K8c-2 View HTTP 数据绑定验收（round 41）

- 隔离 web5 profile，临时 DSH_HOME/junction；HEAD 前值 c77e8c7，改动后见 git log。
- Host 在可选 `webServer` 存在时注册 exact `GET /engram-api/view`，auth required，resource 委托 `clientAdapter.getView(name,{})`。
- 带 token 会话后直接请求 `?name=star-map`：HTTP 200，204 字节 JSON，`ok:true`, view.enabled true, view.view star-map，data 含 generatedAt/root/themes/nodes/edges。未知 name=nope 返回 400。
- 无头 Edge + CDP：点击 sidebar Engram 后 `data-engram-view-status` 为 ready，可见正文显示 star-map JSON（enabled true, root, nodes, edges），旧占位文案不再出现。切到 Knowledge map tab 后状态 ready，正文变成 knowledge-tree JSON（enabled true, data.themes），star-map 文案消失。
- 无头 Edge Page.captureScreenshot 成功保存临时 PNG；随临时目录清理。
- 包内测试 31/31；全仓见本轮收尾输出。
- 边界：目前展示原始 JSON，还不是主题化工作台 UI；theme/locale/写命令/错误重试等未验。
