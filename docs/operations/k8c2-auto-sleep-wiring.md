# K8c-2 默认 auto-sleep extractor + turn/end 接线（round 62）

- 授权后实现：autoSleep 默认开启（config.autoSleep !== false）；`createDshSessionCompletionSource` 批只含最近 user/assistant 消息 data；`createDshLlmSleepExtractor` 调 ctx.llm.stream(provider/model from agentDefaultModel.currentSelection())，prompt 固定 JSON，parse 只接受 memory/experience/skill candidate 形状，不产 active。
- 默认 connection: ctx.inject(['llm','agentDefaultModel']) 设置 extractor；ctx.inject(['sessions']) 监听 session/event turn/end -> sleepRuntime.run({trigger:'session-end',sourceId:'dsh-session'})；busy guard。可 autoSleep:false 或 custom sleepConfig.source/extractor。
- host-wiring new test: fake sessions + fake llm + ctx.on; turn/end -> llm.stream called, prompt contains user text, SQLite engram_sleep_cursors dsh-session= s1:2, no warnings.
- host-hooks tests: prompt filters relevant-memories/disclosure, parses fenced JSON, errors invalid JSON, stream usage mapped.
- 全仓 813/813。真实 profile 上的 plugin reload 后才会启用该新接线；需在下一轮观察真实 turn/end 是否运行。
## Round 63-64 真实观察

- 真实 engram.db：06:03 sleep 成功，游标 session-72ca...:19992，items 0，model deepseek-flash；06:12 新回合 sleep failed，error: extractor failed: host model extraction failed: error（未带 failure code）。
- governance_runs 实际列：id,kind,status,cursor_before,cursor_after,started_at,ended_at,stats_json,error（无 finished_at）。
- 修复：仅接受 finish.reason.kind==='stop'；其它 kind 抛 * (failure.code)；新增 3 个失败/中止/缺失终态测试。待重载后观察下一次真实 turn/end 的审计是否带 code 或转为成功。
## Round 64 补正

- 全仓曾出现稳定失败：host-wiring fake LLM 仍以 `{kind:'end'}` 结束，严格判定后判为失败；已改测试为真实 `stop`，移除临时诊断后全仓 814/814。
