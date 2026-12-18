// Independent crash worker: commits ledger + delivery transitions, announces READY, then waits to be SIGKILLed.
// Only operates on an isolated OS-temp SQLite dataDir supplied by the acceptance test.
import crypto from 'node:crypto';
import { openM2Runtime } from '../../../kernel/persistence/index.js';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const at = (n) => new Date(Date.parse('2026-12-19T00:00:00.000Z') + n * 1000).toISOString();
const [dataDir, threadId] = process.argv.slice(2);
try {
  const actor = await openM2Runtime({ dataDir, actor: 'm2-independent-crash-child', actorId: 'm2-accept-crash-worker' });
  const body = '# 建议书 h2\n崩溃前写入的定稿。\n'; const hash = sha(body);
  const fact = await actor.m2.appendEvent({ threadId, kind: 'file_write', source: 'acceptance-tool', authority: 'deterministic', payload: { path: 'proposal-h2.md', sha256: hash }, at: at(10) });
  await actor.m2.addEvidence({ evidenceId: 'ev_crash_h2', threadId, kind: 'file.version', sourceEventId: fact.event.eventId, locator: 'proposal-h2.md', contentHash: hash, verification: 'verified', verifiedByEventId: fact.event.eventId, at: at(11) });
  const nextView = { goal: '在真实子进程中持久化 h2 建议书', constraints: ['只写文档，不改产品代码'], plan: ['写入 h2', '核对持久化'], done: [{ id: 'h2-written', text: 'h2 已落盘并有确定性文件证据', status: 'completed', verification: 'verified', evidenceRefs: ['ev_crash_h2'] }], deliverables: [{ id: 'crash-deliverable', path: 'proposal-h2.md', version: 'h2', status: 'completed', verification: 'verified', evidenceRefs: ['ev_crash_h2'], contentHash: hash }], decisions: [], blockers: [], next_steps: ['恢复后续写'] };
  const pending = await actor.m2.proposeRevision(threadId, { view: nextView, evidenceRefIds: ['ev_crash_h2'], origin: 'agent', authority: 'assistant', idempotencyKey: 'accept-crash-h2', at: at(12) });
  const committed = await actor.m2.commitRevision(pending.candidate.candidateId, { at: at(13) });
  const reserved = await actor.m2.reserveDelivery({ sessionId: 'accept-crash-session', contextEpoch: 3, revisionId: committed.revision.revisionId, kind: 'full', materialId: 'mat_accept_crash_01', textSha256: sha('崩溃前已提交的投递材料'), at: at(14) });
  const d = reserved.delivery;
  const identity = { materialId: d.materialId, textSha256: d.textSha256, sessionId: d.sessionId, contextEpoch: d.contextEpoch };
  const delivered = await actor.m2.transitionDelivery(d.deliveryId, { type: 'host.ack', authority: 'official-host', persisted: true, ...identity }, { at: at(15) });
  const adopted = await actor.m2.transitionDelivery(d.deliveryId, { type: 'host.request.observed', authority: 'official-host', observedInRequest: true, ...identity }, { at: at(16) });
  process.stdout.write('READY ' + JSON.stringify({ revisionId: committed.revision.revisionId, deliveryId: d.deliveryId, deliveredState: delivered.delivery.state, state: adopted.delivery.state, attempts: adopted.delivery.attempts.length, evidenceId: 'ev_crash_h2' }) + '\n');
  // Deliberately no close(): the parent terminates this whole process tree with SIGKILL after READY.
  await new Promise(() => {});
} catch (e) { process.stderr.write('WORKER_ERROR ' + (e?.stack || e) + '\n'); process.exitCode = 1; }
