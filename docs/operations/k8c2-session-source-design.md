# K8c-2 DSH 会话完成源接入设计（round 53，尚未实现）

## 已核对接口

- dsh-session README：ctx.sessions 由 dsh-session-store 提供，ctx.sessions.list() 返回 live sessions，session.events 是 committed log。
- 宿主事件：ctx.on('session/event', (session,event)=>...) 是 session log 追加事件；文档示例使用 isAppendSurfaceEvent。
- SleepRuntime.run 需要 source.listCompleted({after,limit}) 返回 completed:true 的批次（id、cursor 字符串）和 extractor.extract({batch,cursor,sourceId}) -> {items:[]}。当前 host 仅 `sleepConfig` 透传可注入 source/extractor；未提供默认 DSH source/extractor。
- sleepRuntime 已有游标/单飞锁/幂等/批记审计/索引重建。

## 下一步最小实现

1. 插件注入 sessions（可选，缺省不注册），监听 session/event，在 event.type==='turn/end' 时，把该 session id/turn seq 和该 turn 的只读事件做 batch（completed:true，cursor=event.seq 的稳定字符串），不进当前 turn。
2. on 插件启动时，通过 ctx.sessions.list() 的事件日志补找 missed completed turns（以 sleepRuntime.getCursor(sourceId) 为基准）。
3. 默认 extractor 只产候选，不直接 active；先做不调用模型的 pass（例如保留现有手动 sleep tool），model extractor 另行定义。失败不推进 cursor。
4. 自动触发器先做 session-end 的保守路径；定时/静默需独立开关与节奏配置。

## 未做

- 尚未实现 source/extractor，也未启动真实自动 sleep；没有自动睡眠的 run/audit/游标推进证据。
## Round 54: source slice implemented (not wired)

- host-hooks.js adds createDshSessionCompletionSource(maxBatches): observe(session,event) only turn/end -> in-memory completed batch {id:sessionId:seq, cursor, sessionId, seq, events(last 200 shallow metadata)}; duplicate observe ignored; listCompleted({after,limit}) slices after cursor.
- Not passed to createEngramRuntime/sleepConfig; no automatic sleep/extractor. Integration blocked on a real extractor; manual sleep behavior unchanged.
- host-hooks tests 7/7; full suite see next output.
## Round 61: real session event shape

- Current session id from session_trace; session_event_search timed out. Direct read-only zstd decode of its session.v4.jsonl.zstd.
- turn/end: keys type,seq,time,data; data keys turn,reason (e.g. reason.kind error).
- user/message: data keys content,source,role,id; content is array with text blocks.
- assistant/message: data keys turn,step,message,usage,stream (no content array; extractor must read message).
- 89 turn/end events exist in this long session; default extractor must bound input, ignore non-user/relevant-memory/system messages and never include the current turn.
