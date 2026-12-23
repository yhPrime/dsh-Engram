# v5 就绪度审计（round 57）

- HEAD e9bad85（写文前）；811/811；工作树仅 docs/API key 未跟踪。
- Round56 新关：官方 dsh plugin add -> bundles自动追加 -> 真启动 web -> 首页含 dsh-engram/client.js + View 200；官方 remove -> bundles/deps/dump 清除 -> 真启动 web 首页无 dsh-engram (51442) + View 404。
- 遗留观察：remove 后 node_modules/dsh-engram junction 仍在(指向 workspace)；已安全摘除并记录未隐藏。未验证热 reload。

## 当前优先级

1. 自动 sleep：尚无默认 extractor，Dsh completion source 纯模块未接 runtime/trigger。
2. §7：外部技能仅 transient scan + config overlay + View；无持久 overlay/audit、冲突遮蔽、trash/fork、changed 重建、T2/T3 接入、/name。
3. UI：六工作台为原始 JSON；Controls 开关和 Inbox/Skills 按钮已有（Inbox memory.promote 真机通过）；theme/locale 未验，experience/skill/revise 操作未全验。
4. K9 全系统验收、清理与交接未完成。
