# K8c-2 /engram 显式命令（round 66）

- Host 在可选 commands 服务下注册 /engram（input hint '[search <intent>]'，recordInput:false）：裸命令列 active 自管技能；'search <intent>' 走 disclosureGate.find 返回 T2 元数据 title/state（不含正文）；非法参数返回 error。
- host-wiring fake commands 断言：注册 1 条 name engram；list 含 Test-Discipline；search Hyperion 返回 success 文本；'nonsense' 返回 error。
- 这是 Engram 自己的显式入口，不依赖官方 tool-skill 的 <available_skills> 注入；但真实 Web/命令菜单点击仍待独立验证。
## Round 67 真实 Web 验证

- 隔离 web10 + 无头 Edge + CDP：编辑器输入 `/` 后命令菜单出现 `engram`，描述 'List Engram skills or search Engram memory/experience/skill metadata'，证明真实宿主注册成功。
- 选择该行后编辑器写入 `/engram`；按 Enter 后编辑器清空、页面无结果文本，执行层未取得证据（可能需显式回车确认或结果区域不可见）。headless `dsh --profile w '/engram'` 报 'too many arguments'（web app 不接受位置参数），不能作为执行证据。
- 结论：命令注册与发现已验证；真实 UI 执行/结果渲染未验证。
