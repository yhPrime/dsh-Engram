# K8c-2 真实浏览器 Inbox promote 验收（round 52）

- 隔离 web9 dataRoot 预置一条 memory candidate（id ba169426...），真实 dsh web 启动后使用无头 Edge CDP。
- 点击 sidebar Engram -> Inbox，看到真实 reviewer input 与 candidate item。
- 初始 reviewer 为空：button data-engram-command=memory.promote disabled=true。
- 以原生 input value setter 填 alice 并触发 input 事件后，button disabled=false。
- 点击内存 promote：data-engram-command-status=ok，文本 `Command accepted: memory.promote`；刷新后 inbox item 数量 0，候选文本消失。
- 这一轮确认 reviewer gate 与真实 View/Command 绑定在浏览器内生效。未验证 reject/retire、experience/skill 按钮与 revise 输入。
