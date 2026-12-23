# K8c-2 Client Controls 写入命令 UI 验收（round 50）

- Client 在 Controls 标签页读取真实 controls View 的 data.switches[]，为每个开关渲染 `controls.setEnabled` 按钮（含 override 时渲染 `controls.clearOverride`），并显示 data-engram-command-status 状态。
- 命令通过同源 POST engram-api/command 调用；成功后再 GET engram-api/view?name=controls 刷新 View。
- VM client-shell 测试：controls View 初始 enabled=false；点击按钮 POST body 为 {action:'controls.setEnabled',input:{id:'ui.star-map.labels',enabled:true}}，状态 ok 且再次请求 View。
- 真实无头 Edge + CDP（隔离 web8）：点击 Engram -> Controls，找到按钮；点击后 data-engram-command-status=ok，提示 `Command accepted: controls.setEnabled`，刷新后的 View 显示 `ui.star-map.labels = true`。
- 其他写入动作 UI（memory/experience/skill manager 的按钮）尚未实现；只有 Controls 开关按钮。