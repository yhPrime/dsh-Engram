/**
 * M5 controlled replay: real continuity plugin runtime + M2/M3/M4/M5 SQLite ledger,
 * real pre-step assembler and real tool-result fact ingestion, with a scripted
 * candidate provider and an in-process fake HostAdapter. This is NOT a real DSH
 * host, real model, or a behavioural benchmark. All data is synthetic and local.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createContinuityPluginRuntime } from '../../../kernel/continuity/plugin-runtime.js';
import { getContinuityAssemblyTrace } from '../../../kernel/continuity/assembler.js';
import { openM2ReadIndex } from '../../../kernel/persistence/m2-read-index.js';
import { openWriterConnection } from '../../../kernel/persistence/driver.js';
import { migrateDatabase } from '../../../kernel/persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../../../kernel/persistence/paths.js';

export const SESSION = 'm5-replay-synthetic-session-001';
export const WORKSPACE = process.platform === 'win32' ? 'C:\\Work\\M5ReplaySynthetic' : '/work/m5-replay-synthetic';
export const TARGET_TEXT = '请基于本轮提供的三份本地调研材料，编写一份中文改进建议书。目标是把自动续接的验收标准、失败边界和后续行动写清楚，交付前逐项核对证据。只做本地文档，不改生产代码，不访问网络，不安装软件；不要重启宿主。';
const NORMALIZED_GOAL = '完成中文改进建议书：写清自动续接的验收标准、失败边界与后续行动。';
const LONG_TITLE = '自动续接改进建议书（合成回放）';
const CONSTRAINT_A = '只做本地文档，不改生产代码、不安装、不联网';
const CONSTRAINT_B = '交付前逐项核对证据，未验证项必须标 pending';
const CONSTRAINT_C = '不得读写真实用户记忆库或桌面 profile';
const PLAN_A = '梳理本地材料并列出建议书目录';
const PLAN_B = '起草验收标准、失败边界和后续行动三节';
const PLAN_C = '运行本地文档校验并交付建议书';
const NEXT_A = '起草三节正文并保存到 synthetic/m5/recommendation.md';
const NEXT_B = '执行本地文档校验脚本';
const correctedOnly = '把交付目标改为先提交两页风险清单；不写完整建议书，不运行交付脚本。';
const CORRECTED_GOAL = '先提交两页风险清单（合成回放用户纠正）；不写完整建议书。';
const CORRECTED_PLAN_A = '列出前三项最高风险及触发条件';
const CORRECTED_PLAN_B = '把两页风险清单保存到 synthetic/m5/risk-register.md';
const CORRECTED_NEXT = '保存两页风险清单并等待用户确认';
const BASE_SYSTEM = 'HOST_SYSTEM_UNCHANGED_M5';
const BASE_HISTORY = ['HOST_HISTORY_UNCHANGED_M5'];

function hashText(text) { return createHash('sha256').update(text, 'utf8').digest('hex'); }
function initFreshSqliteStore(dir) {
  const db = openWriterConnection(primaryDbPath(dir));
  try { migrateDatabase(db, { appliedBy: 'm5-replay-synthetic', now: () => Date.now() }); } finally { db.close(); }
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'm5-replay-synthetic-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: new Date().toISOString() });
}
function compact(value, max = 500) { const text = JSON.stringify(value); return text && text.length > max ? text.slice(0, max) + '…' : text; }
function msgText(message) { return (message.content || []).filter((b) => b && b.type === 'text').map((b) => b.text).join(''); }
function safeItemText(item) { return typeof item === 'string' ? item : item && (item.text || item.title || item.description || JSON.stringify(item)); }

/** In-process fake host transcript persisted only inside the isolated temp directory. */
function createHostAdapter(stateDir) {
  const logPath = path.join(stateDir, 'synthetic-host-session.json');
  let events = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : [];
  let handlers = new Map();
  let nextSeq = events.reduce((n, e) => Math.max(n, Number.isInteger(e.seq) ? e.seq : 0), 0) + 1;
  let nextEvent = 0;
  let nextHuman = 0;
  const modelConversation = [];
  const liveSession = Object.freeze({ id: SESSION });
  const host = {
    liveSession,
    events: () => events.map((e) => ({ ...e })),
    modelConversation,
    sessionsFlushed: 0,
    sessionQueryCalls: 0,
    readCount: 0,
    ctx() {
      return {
        sessionQuery: { readSession: async (sessionId) => { host.sessionQueryCalls++; if (sessionId !== SESSION) return { events: [] }; return { events: events.map((e) => ({ ...e })) } } },
        sessions: { get: (sessionId) => { return sessionId === SESSION ? host.liveSession : undefined; }, flush: (live) => { host.sessionsFlushed++; if (!live || live.id !== SESSION) return false; return true; } },
      };
    },
    target() {
      handlers = new Map();
      return {
        tools: { register() {} },
        on(name, listener) { const list = handlers.get(name) || []; list.push(listener); handlers.set(name, list); return () => { const at = list.indexOf(listener); if (at >= 0) list.splice(at, 1); }; },
      };
    },
    listenerCount(name) { return (handlers.get(name) || []).length; },
    async emit(name, ...args) {
      const list = [...(handlers.get(name) || [])].reverse();
      if (name === 'llm/stream') {
        let next = () => 'FAKE_HOST_STREAM_SENTINEL';
        let current = next;
        for (const l of list) { const inner = current; current = () => l(...args, inner); }
        return await current();
      }
      for (const l of list) await l(...args);
    },
    async invokePreStep(turn, text) {
      const payload = { agent: { id: SESSION, session: { id: SESSION, header: { cwd: WORKSPACE } } }, messages: [{ role: 'user', content: [{ type: 'text', text }] }], turn };
      const human = { id: 'host-human-' + (++nextHuman), role: 'user', content: [{ type: 'text', text }], source: { kind: 'human-input' } };
      const baseDecision = async () => ({ kind: 'accept', messages: [human], systemPrompt: BASE_SYSTEM, history: [...BASE_HISTORY] });
      let current = baseDecision;
      for (const l of [...(handlers.get('agent/pre-step') || [])].reverse()) { const inner = current; current = () => l(payload, inner); }
      const decision = await current();
      return { decision, human };
    },
    /** Real host would durably append accepted messages, then emit session/event. */
    async persistAccepted(decision, appendedFrom = 1) {
      const added = decision.messages.slice(appendedFrom).map((m) => ({ seq: nextSeq++, type: 'user/message', data: JSON.parse(JSON.stringify(m)) }));
      for (const e of added) { events.push(e); fs.writeFileSync(logPath, JSON.stringify(events)); modelConversation.push(JSON.parse(JSON.stringify(e.data))); await host.emit('session/event', SESSION, JSON.parse(JSON.stringify(e))); }
      return added;
    },
    async appendCheckpoint() {
      const compactionId = '11111111-2222-4333-8444-' + String(++nextEvent).padStart(12, '0');
      const event = { seq: nextSeq++, type: 'user/message', data: { id: 'host-compact-' + nextEvent, role: 'user', content: [{ type: 'text', text: '[SYNTHETIC HOST COMPACTION CHECKPOINT — prior chat is not model-visible]' }], source: { kind: 'compact-checkpoint', compactionId } } };
      events.push(event); fs.writeFileSync(logPath, JSON.stringify(events));
      modelConversation.length = 0; // simulated host compaction: prior chat is no longer model-visible
      return { compactionId, seq: event.seq, event };
    },
    async ensureHumanInModelConversation(human) { if (!modelConversation.some((m) => m.id === human.id)) modelConversation.push(JSON.parse(JSON.stringify(human))); },
    async requestModel(turn) {
      const request = { m5ReplayAgentLoop: true, sessionId: SESSION, requestId: 'fake-request-' + turn, messages: JSON.parse(JSON.stringify(modelConversation)) };
      return await host.emit('llm/stream', request);
    },
    async emitToolSuccess(callId, cwd) {
      const exec = { name: 'pwsh', callId, agent: { id: SESSION, session: { header: { cwd: WORKSPACE } } } };
      const result = { isError: false, value: { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, cwd: cwd || WORKSPACE, stdout: 'SYNTHETIC_IGNORED_STDOUT' } };
      return await host.emit('tools/result', exec, result);
    },
  };
  return host;
}

function ledgerSnapshot(dataDir) {
  const reader = openM2ReadIndex(dataDir);
  try {
    return reader.withSnapshot((snap) => {
      const threads = snap.ledger.listThreads().map((t) => ({ thread: t, view: snap.ledger.getWorkView(t.threadId), evidence: snap.ledger.listEvidence(t.threadId), revisions: snap.ledger.listRevisions(t.threadId) }));
      return {
        threads,
        deliveries: snap.ledger.listDeliveries({ sessionId: SESSION }).items.map((d) => ({ deliveryId: d.deliveryId, threadId: d.threadId, revisionId: d.revisionId, revisionNo: d.revisionNo, kind: d.kind, state: d.state, materialId: d.materialId, textSha256: d.textSha256, contextEpoch: d.contextEpoch ?? d.context_epoch ?? d.contextEpochValue ?? null, reason: d.reason, attempts: (d.attempts || []).map((a) => ({ attemptNo: a.attemptNo, eventType: a.eventType, from: a.fromState ?? a.from_state, to: a.toState ?? a.to_state, authority: a.authority })) })),
        bindings: snap.ledger.listBindings({ sessionId: SESSION }),
      };
    });
  } finally { reader.close(); }
}
function viewSummary(view) {
  return { threadId: view.thread_id, title: view.title, status: view.status, revisionNo: view.revision_no, revisionId: view.revision_id, goal: view.goal, constraints: (view.constraints || []).map(safeItemText), plan: (view.plan || []).map(safeItemText), done: view.done, decisions: view.decisions, deliverables: view.deliverables, blockers: view.blockers, nextSteps: (view.next_steps || []).map(safeItemText), continuity: view.continuity || {} };
}
function summarizeCard(msg) {
  if (!msg) return null;
  const text = msgText(msg);
  return { id: msg.id, role: msg.role, source: msg.source, text, chars: text.length, textSha256: hashText(text), lines: text.split('\n') };
}

export async function runM5RealReplay(options = {}) {
  const ownsDir = !options.dir;
  const dir = options.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m5-replay-'));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, 'engram-store.json'))) initFreshSqliteStore(dir);
  const host = createHostAdapter(dir);
  const auditLines = [];
  const scriptCalls = [];
  const records = [];
  const deliveriesSeen = [];
  let handle = null;
  let stage = 'initial';
  const traceFor = (decision) => { try { return getContinuityAssemblyTrace(decision); } catch { return null; } };
  const candidateProvider = async (input) => {
    const rawView = input && input.view ? input.view : null;
    const evidence = Array.isArray(input && input.evidence) ? input.evidence : [];
    const call = { n: scriptCalls.length + 1, stage, revisionNo: input && input.revisionNo, threadId: input && input.threadId, inputKeys: input ? Object.keys(input) : [], viewGoal: rawView && rawView.goal, evidenceCount: evidence.length, evidenceKinds: evidence.map((e) => ({ id: e.evidenceId ?? e.id, kind: e.kind, verification: e.verification ?? e.verificationStatus })) };
    scriptCalls.push(call);
    if (!rawView) return null;
    const phase = rawView.continuity && rawView.continuity.phase;
    if (stage === 'initial') {
      const verified = evidence.find((e) => e.verification === 'verified' && e.kind === 'command_result');
      if (!phase) {
        call.decision = 'full:structured-goal-constraints-plan';
        return { view: { goal: NORMALIZED_GOAL, constraints: [CONSTRAINT_A, CONSTRAINT_B, CONSTRAINT_C], plan: [PLAN_A, PLAN_B, PLAN_C], done: [], decisions: [], deliverables: [], blockers: [], next_steps: [NEXT_A, NEXT_B], continuity: { phase: 'planned', m5Replay: 'scripted-v1' } }, evidenceRefIds: [], title: LONG_TITLE };
      }
      if (phase === 'planned' && verified) {
        call.decision = 'delta:verified-local-check-done-and-pending-draft';
        return { delta: { done: [{ id: 'm5-local-check', text: '已运行本地文档校验脚本，宿主记录 exit 0（仅证明命令成功，不证明正文质量）', status: 'completed', verification: 'verified', evidenceRefs: [verified.evidenceId ?? verified.id] }], deliverables: [{ id: 'm5-recommendation-draft', text: '改进建议书草案 synthetic/m5/recommendation.md', status: 'pending_review', verification: 'unverified' }], plan: { replace: [PLAN_A, PLAN_B, PLAN_C] }, continuity: { phase: 'verified-local-check', m5Replay: 'scripted-v1' } }, evidenceRefIds: [verified.evidenceId ?? verified.id] };
      }
      // Respect authoritative user correction: a well-behaved scripted candidate does not reassert old planned work.
      if (phase === 'planned' || phase === 'verified-local-check' || phase === 'user-corrected') { call.decision = 'null:no-new-evidence-or-authoritative-correction-retained'; return null; }
      call.decision = 'null:unhandled-initial-phase'; return null;
    }
    if (stage === 'complete') {
      const verified = evidence.find((e) => e.verification === 'verified' && e.kind === 'command_result');
      if (!verified || (rawView.continuity && rawView.continuity.phase === 'completed-reported')) { call.decision = 'null:no-new-evidence-or-already-complete'; return null; }
      call.decision = 'delta:completed-with-deterministic-tool-evidence';
      // The scripted candidate obeys the user's corrected deliverable: no old recommendation draft is completed or resurrected.
      // Delta arrays append by design; update the existing pending deliverable with the explicit { replace } form so its id is not duplicated.
      return { delta: { done: [{ id: 'm5-delivery-check', text: '最终交付校验命令成功；正文质量与用户验收未由脚本判定', status: 'completed', verification: 'verified', evidenceRefs: [verified.evidenceId ?? verified.id] }], deliverables: { replace: [{ id: 'm5-risk-register-draft', text: '两页风险清单（最终交付） synthetic/m5/risk-register.md', status: 'completed', verification: 'verified', evidenceRefs: [verified.evidenceId ?? verified.id] }] }, next_steps: [], continuity: { phase: 'completed-reported', m5Replay: 'scripted-v1' } }, evidenceRefIds: [verified.evidenceId ?? verified.id] };
    }
    call.decision = 'null:stage-already-committed';
    return null;
  };
  async function openRuntime() {
    handle = await createContinuityPluginRuntime({ dataDir: dir, ctx: host.ctx(), actorId: 'm5-replay-synthetic', candidateProvider, isAgentLoopRequest: (r) => !!(r && r.m5ReplayAgentLoop === true), audit: (line) => auditLines.push(String(line)), assemblerOptions: options.assemblerOptions });
    if (handle.enabled !== true) throw new Error('M5 replay runtime not enabled: ' + handle.initError);
    const target = host.target();
    handle.register(target);
    if (handle.getRuntime().m2 && typeof handle.getRuntime().m2.startThread !== 'function') throw new Error('real M2 actor missing');
    return handle;
  }
  async function stopRuntime() { if (handle) { const h = handle; handle = null; await h.close(); } }
  async function turn(label, turnNo, text) {
    const before = ledgerSnapshot(dir);
    const { decision } = await host.invokePreStep(turnNo, text);
    await handle.whenIdle();
    const trace = traceFor(decision);
    const original = decision.messages[0];
    const appended = decision.messages.slice(1);
    const hostMessageIds = [];
    const acceptedEvents = await host.persistAccepted(decision, 1);
    hostMessageIds.push(...acceptedEvents.map((e) => e.seq));
    await handle.whenIdle();
    const afterTransfer = ledgerSnapshot(dir);
    const statesAfterTransfer = afterTransfer.deliveries.slice(before.deliveries.length).map((d) => ({ deliveryId: d.deliveryId, state: d.state }));
    await host.ensureHumanInModelConversation(original);
    await host.requestModel(turnNo);
    await handle.whenIdle();
    const afterModel = ledgerSnapshot(dir);
    const newDeliveries = afterModel.deliveries.slice(before.deliveries.length).map((d) => ({ deliveryId: d.deliveryId, threadId: d.threadId, revisionId: d.revisionId, revisionNo: d.revisionNo, kind: d.kind, state: d.state, materialId: d.materialId, textSha256: d.textSha256, contextEpoch: d.contextEpoch, reason: d.reason, attempts: d.attempts }));
    deliveriesSeen.push(...newDeliveries);
    const cardMsg = appended.find((m) => m && m.source && m.source.kind === 'engram-continuation-card');
    const card = summarizeCard(cardMsg);
    const allSourceKinds = appended.map((m) => m && m.source && m.source.kind);
    const traceSummary = trace ? { outcome: trace.outcome, sessionId: trace.sessionId, contextEpoch: trace.contextEpoch, epochReason: trace.epochReason, threadId: trace.threadId, revisionId: trace.revisionId, revisionNo: trace.revisionNo, revisionHash: trace.revisionHash, previousRevisionId: trace.previousRevisionId, kind: trace.kind, change: trace.change, appended: trace.appended, hostAcknowledged: trace.hostAcknowledged, error: trace.error, delivery: trace.delivery, providers: trace.providers, warnings: trace.warnings, budget: trace.budget && { bySlot: trace.budget.bySlot, total: trace.budget.total, limits: trace.budget.limits, warnings: trace.budget.warnings, excluded: trace.budget.excluded, cardExclusion: trace.budget.cardExclusion } } : null;
    const record = { label, turnNo, text, hadRuntimeHandle: true, beforeDeliveryCount: before.deliveries.length, trace: traceSummary, card, systemPromptUnchanged: decision.systemPrompt === BASE_SYSTEM && JSON.stringify(decision.systemPrompt) === JSON.stringify(BASE_SYSTEM), historyUnchanged: JSON.stringify(decision.history) === JSON.stringify(BASE_HISTORY), originalHumanPreserved: original && original.source && original.source.kind === 'human-input' && msgText(original) === text, appendedCount: appended.length, sourceKinds: allSourceKinds, statesAfterTransfer, newDeliveries: newDeliveries.map((d) => ({ revisionId: d.revisionId, revisionNo: d.revisionNo, kind: d.kind, state: d.state, materialId: d.materialId, textSha256: d.textSha256, contextEpoch: d.contextEpoch, reason: d.reason, attempts: d.attempts })), ledger: viewSummary((afterModel.threads.find((t) => t.thread.threadId === trace?.threadId) || afterModel.threads[0] || { view: {} }).view || {}), ledgerThreadCount: afterModel.threads.length, modelConversationKinds: host.modelConversation.map((m) => m && m.source && m.source.kind), hostEventsCount: host.events().length, appendedEvents: acceptedEvents.map((e) => e.seq) };
    records.push(record);
    return record;
  }
  try {
    await openRuntime();
    // 1. Cold synthetic user objective with constraints; no engram_recall/skill/file tool is invoked.
    stage = 'initial';
    await turn('T1 cold target', 1, TARGET_TEXT);
    // 2. Real deterministic tool-result ingestion supplies the 'verified local check' evidence.
    await host.emitToolSuccess('m5-call-local-check-001');
    await handle.whenIdle();
    // 3. Generic continuation in the same epoch after progress: asks for continuation, not new task.
    await turn('T2 generic continuation after verified progress', 2, '继续');
    // 4. Host compaction checkpoint, then a new visible turn. Prior chat is wiped from modelConversation.
    const checkpoint = await host.appendCheckpoint();
    await turn('T3 after host compaction', 3, '继续，把剩下部分完成');
    // 5. Real runtime process restart (close then reopen on durable temp SQLite). Same host raw transcript incl checkpoint remains.
    await stopRuntime();
    await openRuntime();
    await turn('T4 after runtime restart in same epoch', 4, '继续');
    // 6. Authoritative user correction: a new goal supersedes the old plan. No model action changes it.
    const beforeCorrection = ledgerSnapshot(dir);
    const cur = beforeCorrection.threads.find((t) => t.thread && t.thread.status === 'open') || beforeCorrection.threads[0];
    const threadId = cur.thread.threadId;
    const actor = handle.getRuntime();
    const correctedView = { goal: CORRECTED_GOAL, constraints: [CONSTRAINT_A, CONSTRAINT_B, CONSTRAINT_C, '仅提交两页风险清单，不写完整建议书'], plan: [CORRECTED_PLAN_A, CORRECTED_PLAN_B], done: [], decisions: ['用户纠正：改用两页风险清单，替代原三节建议书计划'], deliverables: [{ id: 'm5-risk-register-draft', text: '两页风险清单草案 synthetic/m5/risk-register.md', status: 'pending_review', verification: 'unverified' }], blockers: [], next_steps: [CORRECTED_NEXT], continuity: { phase: 'user-corrected', m5Replay: 'scripted-v1' } };
    const proposal = await actor.m2.proposeRevision(threadId, { view: correctedView, evidenceRefIds: [], origin: 'user_correction', authority: 'user', supersedeCurrent: true });
    const cid = proposal.candidate?.candidateId || proposal.candidateId || proposal.candidate?.candidate_id;
    if (!cid) throw new Error('user correction candidate missing: ' + compact(proposal));
    const committed = await actor.m2.commitRevision(cid, { authority: 'user', origin: 'user_correction' });
    const correction = { threadId, candidateId: cid, committed: compact(committed, 1000), beforeRevisionId: cur.view.revision_id, afterRevisionId: ledgerSnapshot(dir).threads.find((t) => t.thread.threadId === threadId).view.revision_id };
    await turn('T5 after authoritative user correction', 5, '继续');
    // 7. Completion evidence through real tools/result classification -> new committed view -> one incremental delivery.
    stage = 'complete';
    await host.emitToolSuccess('m5-call-final-artifact-002');
    await handle.whenIdle();
    await turn('T6 after completion evidence', 6, '继续');
    await turn('T7 repeated continuation after completion unchanged', 7, '继续');
    const finalLedger = ledgerSnapshot(dir);
    const runtimeBeforeClose = { enabled: handle.enabled, semanticProviderAvailable: handle.semanticProviderAvailable, initError: handle.initError };
    await stopRuntime();
    runtimeBeforeClose.closed = true;
    return { ok: true, synthetic: true, realModel: false, realHost: false, dir: ownsDir ? null : dir, tempDataDir: dir, constraints: { package: '@dsh-engram/m5-replay', runtimeWritesOnlyTempDb: true, noNetwork: true, noRealExp: true }, workspace: WORKSPACE, session: SESSION, targetText: TARGET_TEXT, checkpoint, correction, scriptCalls, calls: scriptCalls, turns: records, deliveries: finalLedger.deliveries, finalLedger: { threads: finalLedger.threads.map((t) => ({ thread: t.thread, view: viewSummary(t.view), evidence: t.evidence.map((e) => ({ id: e.evidenceId ?? e.id, kind: e.kind, locator: e.locator, verification: e.verification ?? e.verificationStatus, source: e.source, authority: e.authority })), revisions: t.revisions.map((r) => ({ revisionId: r.revisionId ?? r.revision_id, revisionNo: r.revisionNo ?? r.revision_no, status: r.status, origin: r.origin, authority: r.authority, supersedesId: r.supersedesId ?? r.supersedes_id })) })), bindings: finalLedger.bindings }, host: { sessionsFlushed: host.sessionsFlushed, sessionQueryCalls: host.sessionQueryCalls, eventCount: host.events().length, listenerCountsAfterRun: { preStep: host.listenerCount('agent/pre-step'), sessionEvent: host.listenerCount('session/event'), llmStream: host.listenerCount('llm/stream'), toolsResult: host.listenerCount('tools/result'), turnStopping: host.listenerCount('agent/turn-stopping') } }, runtime: runtimeBeforeClose, auditTail: auditLines.slice(-30) };
  } catch (error) {
    return { ok: false, error: { message: error && error.message, stack: error && error.stack, code: error && error.code }, dir: ownsDir ? null : dir, tempDataDir: dir, calls: scriptCalls, turns: records, deliveries: deliveriesSeen, host: { events: host.events(), modelConversationKinds: host.modelConversation.map((m) => m && m.source && m.source.kind) }, auditTail: auditLines.slice(-60) };
  } finally {
    try { await stopRuntime(); } catch (error) { auditLines.push('close error: ' + (error && error.message)); }
    if (ownsDir && options.cleanup !== false) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  }
}

export function summarizeM5Replay(r) {
  if (!r || r.ok !== true) return r;
  return {
    ok: r.ok, synthetic: r.synthetic, dir: r.dir, tempDataDir: r.tempDataDir, checkpoint: r.checkpoint, correction: r.correction,
    calls: r.scriptCalls.map((c) => ({ n: c.n, stage: c.stage, revisionNo: c.revisionNo, evidenceKinds: c.evidenceKinds, decision: c.decision })),
    turns: r.turns.map((t) => ({ label: t.label, text: t.text, outcome: t.trace?.outcome, change: t.trace?.change, revisionNo: t.trace?.revisionNo, revisionId: t.trace?.revisionId, previousRevisionId: t.trace?.previousRevisionId, epoch: t.trace?.contextEpoch, epochReason: t.trace?.epochReason, kind: t.trace?.kind, appendedCount: t.appendedCount, sourceKinds: t.sourceKinds, card: t.card && { chars: t.card.chars, id: t.card.id, sha256: t.card.textSha256, text: t.card.text }, delivery: t.trace?.delivery && { id: t.trace.delivery.deliveryId, state: t.trace.delivery.state, kind: t.trace.delivery.kind, materialId: t.trace.delivery.materialId, textSha256: t.trace.delivery.textSha256, created: t.trace.delivery.created, idempotent: t.trace.delivery.idempotent }, providers: t.trace && { rules: t.trace.providers?.rules, evidence: t.trace.providers?.evidence, association: t.trace.providers?.association && { count: t.trace.providers.association.count, appended: t.trace.providers.association.appended, status: t.trace.providers.association.providerTrace?.status, reason: t.trace.providers.association.providerTrace?.reason, query: t.trace.providers.association.providerTrace?.query } }, statesAfterTransfer: t.statesAfterTransfer, newDeliveries: t.newDeliveries, budget: t.trace?.budget, ledger: { revisionNo: t.ledger.revisionNo, revisionId: t.ledger.revisionId, goal: t.ledger.goal, constraints: t.ledger.constraints, plan: t.ledger.plan, done: t.ledger.done, deliverables: t.ledger.deliverables, nextSteps: t.ledger.nextSteps, continuity: t.ledger.continuity }, systemPromptUnchanged: t.systemPromptUnchanged, historyUnchanged: t.historyUnchanged, originalHumanPreserved: t.originalHumanPreserved, appendedEvents: t.appendedEvents, modelConversationKinds: t.modelConversationKinds, warnings: t.trace?.warnings, error: t.trace?.error })),
    deliveries: r.deliveries.map((d) => ({ revisionNo: d.revisionNo, kind: d.kind, state: d.state, contextEpoch: d.contextEpoch, materialId: d.materialId, textSha256: d.textSha256, reason: d.reason, attempts: d.attempts.map((a) => ({ eventType: a.eventType, from: a.from, to: a.to, authority: a.authority })) })),
    evidence: r.finalLedger.threads.flatMap((t) => t.evidence),
    bindings: r.finalLedger.bindings,
    host: r.host, runtime: r.runtime, auditTail: r.auditTail,
  };
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const summaryOnly = process.argv.includes('--summary');
  const result = await runM5RealReplay({ cleanup: !process.argv.includes('--keep') });
  const out = summaryOnly ? summarizeM5Replay(result) : result;
  process.stdout.write(JSON.stringify(out, null, summaryOnly ? 0 : 2) + '\n');
  process.exitCode = result.ok ? 0 : 1;
}
