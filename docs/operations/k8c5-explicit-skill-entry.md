# K8c-5 全来源 `/engram` 显式技能入口与外部检索修正

- 实现提交 `ff2a5b0`，测试提交 `a9dd9de`（HEAD）；全仓 **829/829** 通过（`node --test "packages/**/*.test.js"`）；工作树仅保留用户未跟踪的 `docs/API key/`。
- 目标：官方 tool-skill 取消全目录注入后，用户仍能在不依赖官方 `/name` 消费者的前提下，显式列出并读取 Engram 自管与外部技能；同步修复外部列出的两处边界。

## `/engram` 命令行为

- 裸 `/engram` 走同一个 `createEngramSkillProvider`（不再只读 `skillPack.list`），列出自管 active 与外部 active/effective 中 `userInvocable !== false` 的条目：每行稳定 alias、显示名、来源 `[engram]` 或 `[engram-external]`。`userInvocable:false` 不列出；模型不可调用但用户可调用的技能仍可由用户显式使用。
- `/engram show <alias 或显示名>`：先精确匹配稳定 alias，再大小写不敏感匹配唯一显示名；缺失、非用户可调用、别名同名歧义分别返回错误，不随意挑一个同名条目。成功时返回来自 `provider.get` 的正文（去 frontmatter），自管与外部均可用。
- `show` 的读取每次现查：自管复核 active、revHash 与 alias；外部现扫状态并复核 active、digest 与 alias；已 changed/ignore/disable/retire 等不回正文。展示的正文由宿主 `commands.register` 的显式用户命令返回；它不是模型工具路径，不签发 disclosure ref，也不走 `engram_read` 的 T3 字符预算。
- `/engram search <intent>` 保留 T2 元数据输出，外部结果追加 `[external]` 来源标记；不返回正文。

## 修复的边界

- `host-skill-provider` 的 `activeNodes()` 在 `skill.pack` 关闭时改为返回 `null`，使 `list()` 同时隐藏外部候选；此前该函数返回空数组后仍会追加外部 active 条目，和 disclosure gate 的 pack 门禁不一致。
- `disclosureGate.find` 在语义索引暂停或返回非 ok 时不再立即丢弃外部候选：仍按 active/effective、模型可调用与摘要重验结果列出外部 T2 并签发 ref；若没有外部结果，返回原 `{status:'paused',code,reason,results:[]}`，不改变仅有图节点时的语义。

## 验证

- `host-wiring.test.js` 的真实 `createHostPlugin`+runtime 接线用例扩展：先写自管 active `House Discipline`、`Operator Only`(userInvocable:false) 与外部 `Orion External`；`/engram` 只列出前两者等用户可调用项；`show` 可由显示名与外部 alias 读取 T3 正文，不泄正文于列目录；hidden/missing/空/错误用法均拒绝；源文件变更后 `show Orion External` 不再返回已失效技能。
- `host-skill-provider.test.js` 增加 skill.pack off 时外部候选也返回 [] 的回归断言。
- `disclosure-gate-external.test.js` 增加 6 项中的新用例：索引抛 `INDEX_FEATURE_DISABLED` 时仍有外部结果且无外部时保持 paused。
- 定向 15/15；全仓 829/829；`git diff --check` 通过。

## 仍未验 / 未做

- 未在真实隔离 Web UI 中实际输入并执行 `/engram show`，也未在真实手机端/宿主命令面板截图验收；当前证据为真实 adapter/runtime 的进程内接线与注册 handler 调用。
- 官方 tool-skill 的 `/name` 消费者仍保持 disabled；自有显式入口为 `/engram show`，不是同名 `/name` 命令。
- 仍未做：shadowed 显式切回、真实 DSH 宿主外部根 E2E、真实 Edge 点击外部按钮、真实 desktop 自动 sleep 候选/Inbox 复验、完整 theme/locale 与 experience/skill/revise 表单、K9 最终验收与清理交接。
