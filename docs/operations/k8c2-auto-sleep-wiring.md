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
## Round 65 真实结果

- 重载后真实新回合 06:26:47 自动 sleep **succeeded**，run sleep-9702197d，游标 dsh-session 从 :19992 推进到 :20206，批次 items_total 0（该回合无可抽取 durable 候选）。
- 06:12 的 failed 为单次瞬态（同源 error 无 failure code）；失败时游标保持 :19992 未推进，符合"失败不丢游标"约束。
- 结论：真实宿主上 turn/end → 宿主模型 extractor → sleepRuntime → 游标/批次/审计 全链路已运行两次成功、一次失败可重试；items_total 0 说明提取层工作但未产出候选（未验证真实产生候选并进入 Inbox）。
## Round 77: E2E candidate finally produced (source session.log fix)

- 发现真实 DSH Session 对象无 `events` 属性，实际事件数组是 `session.log`（Array）。此前 source 从 session.events 读 => events=[] => prompt 无 transcript => 模型 items 空。
- 修复 `createDshSessionCompletionSource.observe`: 优先 session.events，否则 session.log；过滤 user/assistant 消息。
- 发现 headless 退出时 auto sleep 未完成留下 governance_runs status=running / lock：runtime effect disposer 现在 await 所有 in-flight autoSleepTasks 后 dispose。
- prompt 明确显式耐久偏好为候选并加示例；最终隔离 E2E（sleep-e2e2，真实 headless）：governance_runs succeeded, items_total=1 created=1, model deepseek-flash, index indexed=1 vectors=1；engram_sleep_items memory created；gam_nodes memory.fact state=candidate；revision数据 `{text:"The user's favorite tea is jasmine.",title:"Favorite tea"}`。
- 所有 ENGRAM_SLEEP_* 调试输出已移除；全仓 817/817。
