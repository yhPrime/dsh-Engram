# engram-server-adapter · K8a

Host-facing Server Adapter **operation core** for Engram v5. It turns disclosure-gate T0–T3 + feedback and sleep runtime into one operation port for the DSH host. It deliberately has no DSH imports, hooks, routes or slot code yet; the thin host wiring is K8b.

## Service

Plugin: `serverAdapterPlugin` → service `serverAdapter`; injects `disclosureGate, sleepRuntime`. Contract `engram.server.adapter`: 11 methods `status, propose, open, find, read, feedback, runSleep, sessionEnded, listTools, buildToolDefinitions, callTool`. `ServerAdapterError` codes: `SERVER_INVALID`, `SERVER_TOOL_UNKNOWN`; underlying disclosure/sleep errors pass through untouched.

- `status()` → `{disclosure: disclosureGate.status(), sleep: sleepRuntime.status()}` (read only).
- `propose(input)`, `find(input)`, `open(input)`, `read(input)`, `feedback(input)`: direct delegation to disclosureGate. No local reinvention of HMAC, budget, state checks or T0–T3 messages. The host decides whether/when to use propose's T1 user-channel source message; this module writes no prompt or transcript.
- `runSleep({trigger?='manual',...})` delegates to sleepRuntime.run; `sessionEnded(input)` mirrors the same input but forces trigger `session-end` (a DSH session-complete hook can call this). Neither owns a source or timer; no session completion source exists yet.
- `listTools()`: copies of five frozen model-tool descriptors: `engram_find({intent})`, `engram_open({ref})`, `engram_read({ref,full?,sections?,file?})`, `engram_feedback({ref,outcome,note?,actor?})`, `engram_sleep({trigger?})`.
- `buildToolDefinitions(defineTool)`: calls the supplied DSH `defineTool` helper once per descriptor, with output `{schema:{type:'object',additionalProperties:true},render:(_args,v)=>[{type:'text',text:JSON.stringify(v)}]}` and `execute(args)` → same `callTool`. It does not import any DSH package itself; K8b supplies the host helper. A missing/non-function defineTool → `SERVER_INVALID`.
- `callTool(name,args)`: Map whitelist only. Unknown/prototype names → `SERVER_TOOL_UNKNOWN`. `engram_sleep` with trigger session-end goes through sessionEnded; otherwise same args to runSleep.

## Boundaries

No dynamic prompt interception, no direct SQLite/GAM access, no timers/network. No official skill consumer is replaced here. `err message` only includes names; it never fabricates a body. K8b must cover host hook timing, T0 zero-injection proof and the official skill consumer P0 precondition before activation. Tests: `node --test "test/*.test.js"`.
