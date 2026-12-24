# engram-server-adapter · K8a

Host-facing Server Adapter **operation core** for Engram v5. It turns disclosure-gate T0–T3 + feedback and sleep runtime into one operation port for the DSH host. It deliberately has no DSH imports, hooks, routes or slot code yet; the thin host wiring is K8b.

## Service

Plugin: `serverAdapterPlugin` → service `serverAdapter`; injects `disclosureGate` and declares optional `sleepRuntime` (read at apply time). Contract `engram.server.adapter`: 11 methods `status, propose, open, find, read, feedback, runSleep, sessionEnded, listTools, buildToolDefinitions, callTool`. `ServerAdapterError` codes: `SERVER_INVALID`, `SERVER_TOOL_UNKNOWN`, `SERVER_SLEEP_UNAVAILABLE`; underlying disclosure/sleep errors pass through untouched.

- `status()` always calls disclosureGate.status() once and returns `{disclosure, sleep}` (read only). When sleepRuntime is available it calls sleepRuntime.status() once and returns that snapshot; when sleepRuntime is absent it returns a paused sleep snapshot `{status:'paused', enabled:false, code:'SERVER_SLEEP_UNAVAILABLE', reason:'sleepRuntime is unavailable'}` without throwing.
- `propose(input)`, `find(input)`, `open(input)`, `read(input)`, `feedback(input)`: direct delegation to disclosureGate. No local reinvention of HMAC, budget, state checks or T0–T3 messages. The host decides whether/when to use propose's T1 user-channel source message; this module writes no prompt or transcript.
- `runSleep({trigger?='manual',...})` delegates to sleepRuntime.run; `sessionEnded(input)` mirrors the same input but forces trigger `session-end` (a DSH session-complete hook can call this). Neither owns a source or timer; no session completion source exists yet. runSleep forwards non-plain input to sleepRuntime (which rejects with SLEEP_INVALID); sessionEnded rejects non-plain input locally with SERVER_INVALID before calling sleepRuntime. With no sleepRuntime both methods reject with `SERVER_SLEEP_UNAVAILABLE` and never pretend to run.
- `listTools()`: copies of frozen model-tool descriptors. With sleepRuntime available: five descriptors `engram_find({intent})`, `engram_open({ref})`, `engram_read({ref,full?,sections?,file?})`, `engram_feedback({ref,outcome,note?,actor?})`, `engram_sleep({trigger?})`. Without sleepRuntime: four descriptors; `engram_sleep` is not registered.
- Tool descriptions: engram_find: Find candidate memory, experience or skill metadata. Does not return bodies. engram_open: Open a signed reference for tiers-2 metadata only. engram_read: Explicitly read a signed reference body, sections or a listed resource file. engram_feedback: Record usage feedback for a signed reference. engram_sleep: Run a sleep pass over completed batches; defaults to manual; only candidates and drafts are produced.
- `buildToolDefinitions(defineTool)`: calls the supplied DSH defineTool helper once per available descriptor (five with sleepRuntime, four without), with output `{schema:{type:'object',additionalProperties:true},render:(_args,v)=>[{type:'text',text:JSON.stringify(v)}]}` and `execute(args)` → same `callTool`. It does not import any DSH package itself; K8b supplies the host helper. A missing/non-function defineTool → `SERVER_INVALID`.
- `callTool(name,args)`: Map whitelist only. Unknown/prototype names → `SERVER_TOOL_UNKNOWN`. engram_sleep with trigger session-end goes through sessionEnded; otherwise same args to runSleep. Calling engram_sleep without sleepRuntime rejects with `SERVER_SLEEP_UNAVAILABLE`.

## Boundaries

No dynamic prompt interception; this module has no direct SQLite/GAM access, no timers/network. No official skill consumer is replaced here. `err message` only includes names; it never fabricates a body. K8b must cover host hook timing, T0 zero-injection proof and the official skill consumer P0 precondition before activation. Tests: `node --test "test/*.test.js"`.

## Sleep compatibility

`sleepRuntime` is optional since M2c-1: the default Engram shell no longer mounts `sleep-runtime`, so the adapter stays active with the four recall/feedback tools and a paused sleep status. Passing `sleepRuntime` to the constructor (or mounting it before this plugin in a kernel) restores the five-tool catalogue and the old forwarding behavior. Invalid non-null sleepRuntime objects still fail construction with `SERVER_INVALID`.
