# K8c-2 Inbox/Skills 命令按钮（round 51）

- Client 对 inbox 与 skill-manager 标签读取真实 View data.items[].actions，映射到 memory.* / experience.* / skill.* command；按钮传 nodeId、expectedRevision，需要 reviewer 的动作（memory.promote/reject, skill.activate）要求 reviewer 输入非空。
- VM test（client-shell 4/4）：inbox memory candidate 初始 reviewer 空 -> 按钮 disabled；填 alice 后 enabled；点击 POST body {action:'memory.promote',input:{nodeId:'m-1',expectedRevision:7,reviewer:'alice'}}，commandState ok。
- 本轮未做真实浏览器 Inbox 写入验证；未测 skill/experience 按钮；revise 的额外内容输入、审批确认、撤销等未做。
