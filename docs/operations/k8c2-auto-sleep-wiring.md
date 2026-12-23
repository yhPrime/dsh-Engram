# K8c-2 默认 auto-sleep extractor + turn/end 接线（round 62）

- 授权后实现：autoSleep 默认开启（config.autoSleep !== false）；`createDshSessionCompletionSource` 批只含最近 user/assistant 消息 data；`createDshLlmSleepExtractor` 调 ctx.llm.stream(provider/model from agentDefaultModel.currentSelection())，prompt 固定 JSON，parse 只接受 memory/experience/skill candidate 形状，不产 active。
- 默认 connection: ctx.inject(['llm','agentDefaultModel']) 设置 extractor；ctx.inject(['sessions']) 监听 session/event turn/end -> sleepRuntime.run({trigger:'session-end',sourceId:'dsh-session'})；busy guard。可 autoSleep:false 或 custom sleepConfig.source/extractor。
- host-wiring new test: fake sessions + fake llm + ctx.on; turn/end -> llm.stream called, prompt contains user text, SQLite engram_sleep_cursors dsh-session= s1:2, no warnings.
- host-hooks tests: prompt filters relevant-memories/disclosure, parses fenced JSON, errors invalid JSON, stream usage mapped.
- 全仓 813/813。真实 profile 上的 plugin reload 后才会启用该新接线；需在下一轮观察真实 turn/end 是否运行。
