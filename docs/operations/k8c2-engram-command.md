# K8c-2 /engram 显式命令（round 66）

- Host 在可选 commands 服务下注册 /engram（input hint '[search <intent>]'，recordInput:false）：裸命令列 active 自管技能；'search <intent>' 走 disclosureGate.find 返回 T2 元数据 title/state（不含正文）；非法参数返回 error。
- host-wiring fake commands 断言：注册 1 条 name engram；list 含 Test-Discipline；search Hyperion 返回 success 文本；'nonsense' 返回 error。
- 这是 Engram 自己的显式入口，不依赖官方 tool-skill 的 <available_skills> 注入；但真实 Web/命令菜单点击仍待独立验证。
