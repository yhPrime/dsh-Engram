# K8c-2 真实模型会话验收（round 35，隔离 headless）

- 日期：2026-12-23；仓库 HEAD 911628e（写本文档前）。只在用户授权的隔离 DSH_HOME / headless profile 中执行，未改真实 desktop profile。
- 凭据：用户提供的 DeepSeek API key 仅从文件读出放入单次进程环境变量 `DEEPSEEK_API_KEY`，未打印、未写入仓库、未提交；仓库中该 key 文件保持未跟踪。
- profile：隔离 `--from-default-profile headless`，默认 provider `deepseek-official`、`dsh-llm-deepseek-api-key`；通过 bundle 列表加载 `dsh-engram`，用 overlay 停用 tool-skill 与 skill-filesystem，并设置 replaceOfficialSkills:true。

## 真实调用结果

1. 无插件基线：隔离 headless 用该 key 请求 `Reply with exactly OK`，返回 OK，说明 key/provider 可用。
2. T0 零注入：dataRoot 只含一条 active skill、未建可命中索引。prompt `Reply with exactly TOKEN0 and do not call any tools.` 退出 0 并返回 TOKEN0；该会话 zstd 解压后不含 `available_skills`、`HYPERION_SKILL_MARKER`、`engram-disclosure`、`v1.`。说明在停挂官方消费者与 fs provider 后，没有官方 skill 目录注入，也没有 T1。
3. T1 自动披露：dataRoot 含一条 active memory（Zephyr code phrase amber-orchid-42）与 active skill，并重建索引。普通 prompt 的会话日志含 `engram-disclosure`、`v1.`，不含 `available_skills` 或 `HYPERION_SKILL_MARKER`；模型输出提到有 Engram retrieval reference。
4. 真实工具执行：prompt 要求使用 Engram 工具找并读 Zephyr code phrase。新会话日志：`tool/call` 2 次，名字为 `engram_find`、`engram_read`；`tool/result` 2 次；含 `engram-disclosure`、`v1.`；不含 `available_skills`、`HYPERION_SKILL_MARKER`；模型最终返回 `amber-orchid-42`，reasoning 中说明读到正文。

## 结论与边界

- 在上述隔离 headless 组合下，真实模型会话的 T0 零注入、T1 自动披露、Engram 工具调用和 T3 正文读取已走通；且官方 tool-skill/skill-filesystem 停挂时 Engram 的 active skill 没有通过官方 catalog 自动注入。
- 仍未覆盖：真实 DSH Web Client/slots/theme/locale；routes；session-complete source；真实 bundle 安装/卸载/重载；本验证只使用隔离 bundle 列表 + junction + --patch，未安装到真实 profile。
- 该隔离组合仍存在其他内置 skill provider；本轮只验证官方 tool-skill/skill-filesystem disabled 后无 catalog/T1 零注入，不宣称替换了全部技能来源。
- 真实会话消耗了用户 key 少量额度；日志中未出现 key 型字符串（已检查解压会话文本中无 `sk-` 样式）。
