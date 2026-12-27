// K11 L0 capture scope: category switches, visible-only projection, 8KB truncation, idempotency
// and self-injection exclusion for the DSH host wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime } from '../src/index.js';
import { createHostPlugin } from '../host-plugin-core.js';
import {
  CAPTURE_TOOL_RESULT_MAX_BYTES, CAPTURE_CATEGORY_SWITCH_IDS, CAPTURE_CATEGORY_DEFAULT_ENABLED,
  truncateCaptureText, renderCaptureEvent, isSelfToolName, createDshSessionCaptureObserver,
  createDshSessionCompletionSource,
} from '../host-hooks.js';
import { CAPTURE_SWITCH_IDS, AUTO_PRODUCTION_CAPTURE_SWITCHES } from 'engram-auto-production';

const EXPECTED_CAPTURE_DEFAULTS = {
  'capture.tool-call': false, 'capture.command': false, 'capture.tool-result': false,
  'capture.assistant': true, 'capture.task-state': false,
};
const textEvent = (seq, text) => ({ seq, type: 'assistant/message', time: '2026-12-27T00:00:0' + (seq % 10) + '.000Z', data: { turn: 0, step: seq, message: { role: 'assistant', content: [{ type: 'text', text }] } } });
const userEvent = (seq, text) => ({ seq, type: 'user/message', time: '2026-12-27T00:00:0' + (seq % 10) + '.000Z', data: { id: 'u' + seq, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } });
const toolCallEvent = (seq, callId, name, args = '{}') => ({ seq, type: 'tool/call', time: '2026-12-27T00:00:0' + (seq % 10) + '.000Z', data: { turn: 0, step: seq, callId, name, arguments: args } });
const toolResultEvent = (seq, callId, text, options = {}) => ({ seq, type: 'tool/result', time: '2026-12-27T00:00:0' + (seq % 10) + '.000Z', data: { turn: 0, step: seq, ...(options.error ? { error: options.error } : {}), message: { id: 'tr' + seq, role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, ...(options.isError ? { isError: true } : {}), content: [{ type: 'text', text }] } } });

test('K11 capture switch ids/defaults in host-hooks stay aligned with auto-production registration', () => {
  assert.deepEqual({ ...CAPTURE_CATEGORY_SWITCH_IDS }, {
    'tool.call': CAPTURE_SWITCH_IDS.toolCall, command: CAPTURE_SWITCH_IDS.command,
    'tool.result': CAPTURE_SWITCH_IDS.toolResult, assistant: CAPTURE_SWITCH_IDS.assistant,
    'task.state': CAPTURE_SWITCH_IDS.taskState,
  });
  const registeredDefaults = Object.fromEntries(AUTO_PRODUCTION_CAPTURE_SWITCHES.map((entry) => [entry.id, entry.default]));
  assert.deepEqual(registeredDefaults, EXPECTED_CAPTURE_DEFAULTS);
  assert.equal(CAPTURE_CATEGORY_DEFAULT_ENABLED['tool.call'], false);
  assert.equal(CAPTURE_CATEGORY_DEFAULT_ENABLED.command, false);
  assert.equal(CAPTURE_CATEGORY_DEFAULT_ENABLED['tool.result'], false);
  assert.equal(CAPTURE_CATEGORY_DEFAULT_ENABLED.assistant, true);
  assert.equal(CAPTURE_CATEGORY_DEFAULT_ENABLED['task.state'], false);
  assert.equal(CAPTURE_TOOL_RESULT_MAX_BYTES, 8192);
});

test('K11 truncateCaptureText caps at 8192 UTF-8 bytes without corrupting code points and leaves short text intact', () => {
  assert.equal(truncateCaptureText('short'), 'short');
  const exact = 'x'.repeat(8192);
  assert.equal(truncateCaptureText(exact), exact, 'text exactly at the limit is unchanged');
  const ascii = truncateCaptureText('x'.repeat(10000));
  assert.ok(Buffer.byteLength(ascii, 'utf8') <= 8192);
  assert.ok(ascii.endsWith('…[truncated]'));
  assert.ok(ascii.length > 8000);
  const chinese = truncateCaptureText('记'.repeat(5000));
  assert.ok(Buffer.byteLength(chinese, 'utf8') <= 8192);
  assert.equal(chinese.includes('\uFFFD'), false, 'no replacement character from a cut code point');
  assert.ok(chinese.endsWith('…[truncated]'));
});

test('K11 renderCaptureEvent projects visible text only and never hidden reasoning or stream data', () => {
  const assistant = { type: 'assistant/message', data: { turn: 2, message: { role: 'assistant', content: [
    { type: 'reasoning', text: 'HIDDEN-REASONING-BLOCK' },
    { type: 'thinking', text: 'HIDDEN-THINKING-BLOCK' },
    { type: 'text', text: 'VISIBLE-ANSWER' },
  ] }, stream: [{ type: 'reasoning-delta', text: 'HIDDEN-STREAM-DELTA' }] } };
  const rendered = renderCaptureEvent(assistant);
  assert.equal(rendered.category, 'assistant');
  assert.equal(rendered.kind, 'assistant.message');
  assert.equal(rendered.actorRole, 'assistant');
  assert.equal(rendered.turnId, '2');
  assert.equal(rendered.text, 'VISIBLE-ANSWER');
  for (const needle of ['HIDDEN-REASONING-BLOCK', 'HIDDEN-THINKING-BLOCK', 'HIDDEN-STREAM-DELTA']) assert.equal(rendered.text.includes(needle), false, needle);
  assert.equal(renderCaptureEvent({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'only hidden' }] } } }), null);
  assert.equal(renderCaptureEvent(userEvent(1, 'user text')), null, 'user input keeps its existing pre-step path');
  assert.equal(renderCaptureEvent({ type: 'system/message', data: { message: { content: [{ type: 'text', text: 'system prompt' }] } } }), null);
  assert.equal(renderCaptureEvent({ type: 'developer/message', data: { message: { content: [{ type: 'text', text: 'developer prompt' }] } } }), null);
  assert.equal(renderCaptureEvent({ type: 'unknown/event', data: {} }), null);
});

test('K11 renderCaptureEvent renders tool/command/task events and filters Engram own tools, commands and outputs', () => {
  const call = renderCaptureEvent(toolCallEvent(7, 'call-1', 'pwsh', '{"command":"dir"}'));
  assert.equal(call.category, 'tool.call');
  assert.equal(call.kind, 'tool.call');
  assert.equal(call.actorRole, 'assistant');
  assert.ok(call.text.includes('pwsh'));
  assert.ok(call.text.includes('call-1'));
  assert.ok(call.text.includes('dir'));
  for (const selfName of ['engram_find', 'engram_read', 'experience_observe', 'experience-pack', 'experience.write']) {
    assert.equal(isSelfToolName(selfName), true, selfName);
    assert.equal(renderCaptureEvent(toolCallEvent(8, 'call-self', selfName)), null, selfName);
  }
  for (const foreignName of ['pwsh', 'read_file', 'engrammatic', 'experiences']) assert.equal(isSelfToolName(foreignName), false, foreignName);
  const result = renderCaptureEvent(toolResultEvent(9, 'call-1', 'x'.repeat(10000)));
  assert.equal(result.category, 'tool.result');
  assert.equal(result.actorRole, 'tool');
  assert.ok(result.text.includes('call-1'));
  assert.ok(result.text.includes(' ok'));
  assert.ok(Buffer.byteLength(result.text, 'utf8') <= 8192);
  assert.ok(result.text.endsWith('…[truncated]'));
  const failed = renderCaptureEvent(toolResultEvent(10, 'call-2', 'denied', { isError: true, error: { code: 'E_ACCESS', name: 'ToolError' } }));
  assert.ok(failed.text.includes('error E_ACCESS'));
  assert.ok(failed.text.includes('denied'));
  assert.equal(renderCaptureEvent(toolResultEvent(11, 'call-self', 'secret'), { isSelfCall: (id) => id === 'call-self' }), null);
  assert.equal(renderCaptureEvent({ type: 'tool/result', data: { message: { role: 'user', content: [{ type: 'text', text: 'x' }] } } }), null);
  const cmdRun = renderCaptureEvent({ type: 'command/run', data: { commandId: 'cmd-1', name: 'compact', args: '--now', source: 'user' } });
  assert.equal(cmdRun.category, 'command');
  assert.equal(cmdRun.kind, 'command.run');
  assert.ok(cmdRun.text.includes('compact'));
  assert.ok(cmdRun.text.includes('--now'));
  assert.equal(renderCaptureEvent({ type: 'command/run', data: { commandId: 'cmd-2', name: 'engram', args: 'search x' } }), null);
  const cmdDone = renderCaptureEvent({ type: 'command/done', data: { commandId: 'cmd-1', kind: 'success', text: 'done' } });
  assert.equal(cmdDone.kind, 'command.done');
  assert.ok(cmdDone.text.includes('success'));
  assert.equal(renderCaptureEvent({ type: 'command/done', data: { commandId: 'cmd-2', kind: 'success' } }, { isSelfCommand: (id) => id === 'cmd-2' }), null);
  const todo = renderCaptureEvent({ type: 'todo/write', data: { todos: [{ content: 'ship k11', status: 'in_progress' }] } });
  assert.equal(todo.category, 'task.state');
  assert.equal(todo.kind, 'task.todo');
  assert.ok(todo.text.includes('[in_progress] ship k11'));
  const job = renderCaptureEvent({ type: 'job/settled', data: { jobId: 'j1', kind: 'shell', label: 'build', status: 'completed', cause: 'producer', detail: 'exit code: 0', producerReported: true, secretExtra: 'SKIP-NESTED' } });
  assert.equal(job.kind, 'task.job.settled');
  assert.ok(job.text.includes('jobId=j1'));
  assert.ok(job.text.includes('status=completed'));
  assert.equal(job.text.includes('SKIP-NESTED'), false);
  // Real DSH payload shapes (dsh-goal/src/domain.ts GoalSnapshotChangeMeta|GoalClearChangeMeta).
  const goal = renderCaptureEvent({ type: 'goal/change', data: {
    kind: 'goal/change', version: 1, operation: 'edit',
    goal: { id: 'goal-1', revision: 3, objective: 'Finish k11 capture', phase: 'active', maxGoalRounds: 8 },
    roundsStarted: 1, createdAt: 1, updatedAt: 2, staleGoalId: 'SKIP-GOAL-TOP',
  } });
  assert.equal(goal.category, 'task.state');
  assert.equal(goal.kind, 'task.goal');
  assert.ok(goal.text.includes('operation=edit'));
  assert.ok(goal.text.includes('id=goal-1'));
  assert.ok(goal.text.includes('revision=3'));
  assert.ok(goal.text.includes('phase=active'));
  assert.ok(goal.text.includes('maxGoalRounds=8'));
  assert.ok(goal.text.includes('objective=Finish k11 capture'));
  assert.ok(goal.text.includes('roundsStarted=1'));
  assert.equal(goal.text.includes('SKIP-GOAL-TOP'), false);
  assert.equal(goal.text.includes('goalId='), false, 'stale top-level goalId is not rendered');
  const goalClear = renderCaptureEvent({ type: 'goal/change', data: {
    kind: 'goal/change', version: 1, operation: 'clear', cleared: { id: 'goal-2', revision: 4 }, clearedAt: 9,
  } });
  assert.equal(goalClear.kind, 'task.goal');
  assert.ok(goalClear.text.includes('operation=clear'));
  assert.ok(goalClear.text.includes('id=goal-2'));
  assert.ok(goalClear.text.includes('revision=4'));
  // Real DSH payload shapes (dsh-schedule/src/types.ts ScheduleCreateChange|ScheduleDeleteChange|ScheduleDispatchChange).
  const scheduleCreate = renderCaptureEvent({ type: 'schedule/change', data: {
    version: 1, operation: 'create',
    schedule: { id: 'sched-1', kind: 'every', title: 'Ping me', prompt: 'Check the build', everySeconds: 300, scheduledAt: '2026-12-27T02:00:00.000Z' },
    staleScheduleId: 'SKIP-SCHED-TOP',
  } });
  assert.equal(scheduleCreate.category, 'task.state');
  assert.equal(scheduleCreate.kind, 'task.schedule');
  assert.ok(scheduleCreate.text.includes('operation=create'));
  assert.ok(scheduleCreate.text.includes('id=sched-1'));
  assert.ok(scheduleCreate.text.includes('kind=every'));
  assert.ok(scheduleCreate.text.includes('title=Ping me'));
  assert.ok(scheduleCreate.text.includes('prompt=Check the build'));
  assert.ok(scheduleCreate.text.includes('scheduledAt=2026-12-27T02:00:00.000Z'));
  assert.equal(scheduleCreate.text.includes('SKIP-SCHED-TOP'), false);
  const scheduleDispatch = renderCaptureEvent({ type: 'schedule/change', data: {
    version: 1, operation: 'dispatch', id: 'sched-1', acceptedAt: '2026-12-27T02:00:00.000Z',
  } });
  assert.equal(scheduleDispatch.kind, 'task.schedule');
  assert.ok(scheduleDispatch.text.includes('operation=dispatch'));
  assert.ok(scheduleDispatch.text.includes('id=sched-1'));
  assert.ok(scheduleDispatch.text.includes('acceptedAt=2026-12-27T02:00:00.000Z'));
  const scheduleDelete = renderCaptureEvent({ type: 'schedule/change', data: { version: 1, operation: 'delete', id: 'sched-2' } });
  assert.ok(scheduleDelete.text.includes('operation=delete'));
  assert.ok(scheduleDelete.text.includes('id=sched-2'));
  // Real DSH payload shape (dsh-agent-team/src/types.ts 'team/task': { version: 2, teamId, task: TeamTaskSnapshot }).
  const teamTask = renderCaptureEvent({ type: 'team/task', data: {
    version: 2, teamId: 'team-1',
    task: { id: 'task-9', revision: 5, subject: 'Ship k11', description: 'Capture scope fix', status: 'in_progress', ownerName: 'worker-a', blockedBy: ['task-1'], writeScopes: ['packages/adapters'], secretTask: 'SKIP-TEAM-NESTED' },
    secretTeam: 'SKIP-TEAM-TOP',
  } });
  assert.equal(teamTask.category, 'task.state');
  assert.equal(teamTask.kind, 'task.team');
  assert.ok(teamTask.text.includes('teamId=team-1'));
  assert.ok(teamTask.text.includes('id=task-9'));
  assert.ok(teamTask.text.includes('revision=5'));
  assert.ok(teamTask.text.includes('status=in_progress'));
  assert.ok(teamTask.text.includes('subject=Ship k11'));
  assert.ok(teamTask.text.includes('description=Capture scope fix'));
  assert.ok(teamTask.text.includes('ownerName=worker-a'));
  assert.ok(teamTask.text.includes('blockedBy=task-1'));
  assert.equal(teamTask.text.includes('SKIP-TEAM'), false);
  assert.equal(teamTask.text.includes('writeScopes'), false, 'undeclared snapshot arrays are not dumped');
});

test('K11 observer unit: per-category gating, self call/command pairing, idempotent event ids and contextual failure logs', async () => {
  const calls = [];
  const fakeAuto = {
    fail: false,
    observe(input) { calls.push(input); if (this.fail && input.eventId.endsWith(':6')) { const error = new Error('observe failed'); error.code = 'AUTO_EVENT_INVALID'; throw error; } return { accepted: true }; },
    enqueueHot() {}, async flushHot() {},
  };
  const enabled = new Set(['tool.call']);
  const logs = [];
  const observer = createDshSessionCaptureObserver({
    getRuntime: async () => ({ services: { autoProduction: fakeAuto } }),
    isEnabled: (category) => enabled.has(category),
    logger: { warn: (...args) => logs.push(args) },
    now: () => Date.parse('2026-12-27T01:02:03.000Z'),
  });
  const session = { id: 'sess-1' };
  observer.observe(session, toolResultEvent(1, 'c1', 'disabled-category'));
  await observer.drain();
  assert.equal(calls.length, 0, 'tool.result is off while only tool.call is enabled');
  observer.observe(session, toolCallEvent(2, 'c1', 'pwsh', '{"command":"ls"}'));
  observer.observe(session, toolCallEvent(3, 'self-1', 'engram_find'));
  observer.observe(session, toolResultEvent(4, 'self-1', 'secret self output'));
  await observer.drain();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].eventId, 'sess-1:2');
  assert.equal(calls[0].kind, 'tool.call');
  assert.equal(calls[0].actorRole, 'assistant');
  assert.equal(calls[0].sourceKind, 'conversation');
  assert.equal(calls[0].payloadRef, 'dsh-session:sess-1:seq:2');
  assert.equal(calls[0].occurredAt, '2026-12-27T00:00:02.000Z');
  assert.ok(calls[0].text.includes('pwsh'));
  assert.equal(calls[0].text.includes('secret self output'), false);
  observer.observe(session, toolCallEvent(5, 'c5', 'read_file'));
  observer.observe({ id: 'sess-1' }, toolCallEvent(5, 'c5', 'read_file'));
  enabled.add('assistant');
  fakeAuto.fail = true;
  observer.observe(session, textEvent(6, 'visible but failing'));
  await observer.drain();
  assert.equal(calls.length, 4, 'duplicate seq is offered to the journal, which deduplicates by eventId');
  assert.equal(calls[1].eventId, calls[2].eventId);
  assert.equal(calls[3].eventId, 'sess-1:6');
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], 'dsh-engram session capture failed');
  assert.equal(logs[0][1].sessionId, 'sess-1');
  assert.equal(logs[0][1].seq, 6);
  assert.equal(logs[0][1].type, 'assistant/message');
  assert.equal(logs[0][1].category, 'assistant');
  assert.equal(logs[0][1].code, 'AUTO_EVENT_INVALID');
  const closedCalls = [];
  const failClosed = createDshSessionCaptureObserver({
    getRuntime: async () => ({ services: { autoProduction: { observe(input) { closedCalls.push(input); return { accepted: true }; }, enqueueHot() {}, async flushHot() {} } } }),
    isEnabled: () => { throw new Error('switch read failed'); },
  });
  failClosed.observe(session, textEvent(7, 'must not capture'));
  await failClosed.drain();
  assert.equal(closedCalls.length, 0, 'an unreadable switch fails closed');
});

test('K11 completion source keeps the 24-event conversation window, gates categories independently, strips hidden reasoning, truncates tool results and excludes self events', () => {
  const events = [];
  let seq = 0;
  for (let i = 0; i < 15; i += 1) { events.push(userEvent(++seq, 'user-' + i)); events.push(textEvent(++seq, 'assistant-' + i)); }
  events.push(toolCallEvent(++seq, 'c-all', 'pwsh', '{"command":"dir"}'));
  const toolResultSeq = ++seq; events.push(toolResultEvent(toolResultSeq, 'c-all', 'y'.repeat(10000)));
  events.push(toolCallEvent(++seq, 'c-self', 'engram_read'));
  events.push(toolResultEvent(++seq, 'c-self', 'SELF-RESULT'));
  events.push({ seq: ++seq, type: 'command/run', data: { commandId: 'cmd-1', name: 'compact', args: '', source: 'user' } });
  const taskSeq = ++seq; events.push({ seq: taskSeq, type: 'todo/write', data: { todos: [{ content: 'ship k11', status: 'pending' }] } });
  events.push({ seq: ++seq, type: 'user/message', data: { id: 'u-disclosure', role: 'user', source: { kind: 'engram-disclosure' }, content: [{ type: 'text', text: 'SELF-INJECTED-DISCLOSURE' }] } });
  events.push({ seq: ++seq, type: 'user/message', data: { id: 'u-recall', role: 'user', source: { kind: 'engram-rule-recall' }, content: [{ type: 'text', text: 'SELF-INJECTED-RECALL' }] } });
  events.push({ seq: ++seq, type: 'user/message', data: { id: 'u-marker', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '<relevant-memories>SELF-INJECTED-MARKER</relevant-memories>' }] } });
  const endSeq = ++seq;
  const session = { id: 'complete-s', events: [...events, { seq: endSeq, type: 'turn/end', time: '2026-12-27T00:10:00.000Z' }] };
  const allOn = { 'tool.call': true, 'tool.result': true, command: true, 'task.state': true, assistant: true };
  const source = createDshSessionCompletionSource({ isCaptureEnabled: (category) => allOn[category] === true });
  assert.equal(source.observe(session, { seq: endSeq, type: 'turn/end', time: '2026-12-27T00:10:00.000Z' }), true);
  const batch = source.listCompleted()[0];
  const conversation = batch.events.filter((event) => event.type === 'user/message' || event.type === 'assistant/message');
  assert.equal(conversation.length, 24, 'historical conversation window remains 24 events');
  assert.equal(conversation[0].type, 'user/message');
  assert.equal(conversation[0].data.content[0].text, 'user-3');
  assert.equal(conversation[1].data.message.content[0].text, 'assistant-3');
  assert.equal('stream' in conversation[1].data, false, 'assistant stream is never carried');
  const toolCall = batch.events.find((event) => event.type === 'tool/call');
  assert.ok(toolCall && toolCall.data.text.includes('pwsh'));
  const toolResult = batch.events.find((event) => event.type === 'tool/result');
  assert.ok(toolResult);
  assert.ok(Buffer.byteLength(toolResult.data.text, 'utf8') <= 8192);
  assert.ok(toolResult.data.text.endsWith('…[truncated]'));
  assert.ok(batch.events.some((event) => event.type === 'command/run' && event.data.text.includes('compact')));
  assert.ok(batch.events.some((event) => event.type === 'todo/write' && event.data.text.includes('ship k11')));
  assert.equal(batch.events.some((event) => typeof event.data?.text === 'string' && event.data.text.includes('SELF-RESULT')), false);
  assert.equal(batch.events.some((event) => event.seq < 3), false, 'dropped conversation events are not re-added by capture categories');
  assert.equal(batch.events.some((event) => event.type === 'user/message' && JSON.stringify(event).includes('SELF-INJECTED')), false, 'self-injected user/message sources and marker text are excluded from the batch itself');
  assert.equal(batch.events.filter((event) => event.type === 'user/message').every((event) => event.data?.source?.kind === 'user'), true);
  assert.deepEqual(batch.events.map((event) => event.seq), [...batch.events.map((event) => event.seq)].sort((a, b) => a - b));
  const callOnly = createDshSessionCompletionSource({ isCaptureEnabled: (category) => category === 'tool.call' });
  callOnly.observe(session, { seq: endSeq, type: 'turn/end' });
  const callOnlyBatch = callOnly.listCompleted()[0];
  assert.equal(callOnlyBatch.events.some((event) => event.type === 'tool/call' && event.data.text.includes('pwsh')), true);
  assert.equal(callOnlyBatch.events.some((event) => event.type === 'tool/result'), false);
  assert.equal(callOnlyBatch.events.some((event) => event.type === 'command/run'), false);
  assert.equal(callOnlyBatch.events.some((event) => event.type === 'todo/write'), false);
  assert.equal(callOnlyBatch.events.some((event) => event.type === 'assistant/message'), false, 'assistant capture switch is independent');
  const defaultSource = createDshSessionCompletionSource();
  const assistantDefaultSession = { id: 'default-s', events: [userEvent(1, 'hi'), { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'visible default' }, { type: 'reasoning', text: 'HIDDEN' }] }, stream: [{ type: 'reasoning-delta', text: 'HIDDEN-STREAM' }] } }, toolCallEvent(3, 'c1', 'pwsh'), { seq: 4, type: 'turn/end' }] };
  assert.equal(defaultSource.observe(assistantDefaultSession, { seq: 4, type: 'turn/end' }), true);
  const defaultBatch = defaultSource.listCompleted()[0];
  assert.deepEqual(defaultBatch.events.map((event) => event.type), ['user/message', 'assistant/message']);
  assert.equal(defaultBatch.events[1].data.message.content[0].text, 'visible default');
  const serialized = JSON.stringify(defaultBatch.events);
  assert.equal(serialized.includes('HIDDEN'), false);
  const manyCalls = [];
  for (let i = 0; i < 30; i += 1) manyCalls.push(toolCallEvent(i + 1, 'call-' + i, 'pwsh', '{}'));
  const capSource = createDshSessionCompletionSource({ isCaptureEnabled: (category) => category === 'tool.call' });
  capSource.observe({ id: 'cap-s', events: [...manyCalls, { seq: 31, type: 'turn/end' }] }, { seq: 31, type: 'turn/end' });
  const capBatch = capSource.listCompleted()[0];
  assert.equal(capBatch.events.length, 24, 'each capture category keeps its own last-24 cap');
  assert.equal(capBatch.events[0].seq, 7);
  assert.equal(capBatch.events[23].seq, 30);
});

async function bootHostAssembly(t, { root: providedRoot = null, deferRuntime = false } = {}) {
  const ownsRoot = providedRoot === null;
  const root = ownsRoot ? fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k11-host-')) : providedRoot;
  const effects = []; const tools = []; const handlers = new Map(); const warnings = [];
  let runtime = null; let onReady; const ready = new Promise((resolve) => { onReady = resolve; });
  let resolveGate; const gate = new Promise((resolve) => { resolveGate = resolve; });
  const ctx = {
    effect(fn) { effects.push(fn()); return () => {}; },
    tools: { register(definition) { tools.push(definition); return () => {}; } },
    skills: { registerProvider() { return () => {}; } },
    on(event, handler) { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(handler); return () => {}; },
    inject() {},
    logger: { error(...args) { warnings.push(['error', ...args]); }, warn(...args) { warnings.push(['warn', ...args]); } },
  };
  const plugin = createHostPlugin({ defineTool: (spec) => spec, createUserMessage: (input) => ({ id: 'host-injected', role: 'user', ...input }), createRuntime: async (options) => { if (deferRuntime) await gate; runtime = await createEngramRuntime(options); onReady(runtime); return runtime; } });
  plugin.apply(ctx, { dataRoot: root, autoSleep: false });
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    try { await effects[0]?.(); } catch { /* disposed */ }
  };
  t.after(async () => {
    await dispose();
    if (!ownsRoot) return;
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }); } catch { /* best effort */ }
  });
  const emit = (event, ...args) => { for (const handler of handlers.get(event) ?? []) handler(...args); };
  if (deferRuntime) return { root, rt: null, ready, resolveRuntime: () => resolveGate(), emit, warnings, dispose };
  const rt = await ready;
  await new Promise((resolve) => setImmediate(resolve));
  return { root, rt, emit, warnings, dispose };
}
async function waitForRows(rt, sessionId, predicate, label) {
  for (let i = 0; i < 200; i += 1) {
    const rows = rt.services.sqliteStore.all('SELECT seq, kind, actor_role, source_kind, event_text FROM engram_auto_events WHERE session_id = ? ORDER BY seq ASC', sessionId);
    if (predicate(rows)) return rows;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  const rows = rt.services.sqliteStore.all('SELECT seq, kind, event_text FROM engram_auto_events WHERE session_id = ? ORDER BY seq ASC', sessionId);
  assert.fail('timed out waiting for ' + label + '; rows=' + JSON.stringify(rows.map((row) => [row.seq, row.kind])));
}

test('K11 host wiring: capture switches are console-visible with the agreed defaults and each category captures only when enabled', async (t) => {
  const host = await bootHostAssembly(t);
  const { rt, emit } = host;
  const controls = rt.services.viewApi.controls();
  const byId = Object.fromEntries(controls.switches.map((entry) => [entry.id, entry]));
  for (const [id, expected] of Object.entries(EXPECTED_CAPTURE_DEFAULTS)) {
    assert.ok(byId[id], 'controls.switches lists ' + id);
    assert.equal(byId[id].default, expected, id + ' default');
    assert.equal(byId[id].enabled, expected, id + ' enabled');
  }
  const session = { id: 'k11-s' };
  const emitEvent = (event) => emit('session/event', session, event);
  emitEvent({ seq: 2, type: 'assistant/message', time: '2026-12-27T00:00:02.000Z', data: { turn: 0, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'HIDDEN-REASONING' }, { type: 'text', text: 'VISIBLE host answer' }] }, stream: [{ type: 'reasoning-delta', text: 'HIDDEN-STREAM' }] } });
  emitEvent(toolCallEvent(3, 'c-3', 'pwsh', '{"command":"dir"}'));
  emitEvent(toolResultEvent(4, 'c-3', 'r'.repeat(10000)));
  emitEvent({ seq: 5, type: 'command/run', data: { commandId: 'cmd-5', name: 'compact', source: 'user' } });
  emitEvent({ seq: 6, type: 'todo/write', data: { todos: [{ content: 'ship k11', status: 'pending' }] } });
  const initial = await waitForRows(rt, 'k11-s', (rows) => rows.some((row) => row.seq === 2), 'assistant row');
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(initial.map((row) => row.seq), [2], 'default-on assistant only; tool/command/task categories default off');
  assert.equal(initial[0].kind, 'assistant.message');
  assert.equal(initial[0].actor_role, 'assistant');
  assert.equal(initial[0].source_kind, 'conversation');
  assert.ok(initial[0].event_text.includes('VISIBLE host answer'));
  assert.equal(initial[0].event_text.includes('HIDDEN'), false);
  rt.services.featureSwitches.setEnabled('capture.tool-call', true);
  emitEvent(toolCallEvent(7, 'c-7', 'read_file', '{"path":"README.md"}'));
  await waitForRows(rt, 'k11-s', (rows) => rows.some((row) => row.seq === 7), 'tool call row');
  rt.services.featureSwitches.setEnabled('capture.tool-result', true);
  emitEvent(toolResultEvent(8, 'c-8', '记'.repeat(5000)));
  const withResult = await waitForRows(rt, 'k11-s', (rows) => rows.some((row) => row.seq === 8), 'tool result row');
  const resultRow = withResult.find((row) => row.seq === 8);
  assert.equal(resultRow.kind, 'tool.result');
  assert.ok(Buffer.byteLength(resultRow.event_text, 'utf8') <= 8192);
  assert.ok(resultRow.event_text.endsWith('…[truncated]'));
  assert.equal(withResult.some((row) => row.seq === 5 || row.seq === 6), false);
  rt.services.featureSwitches.setEnabled('capture.command', true);
  emitEvent({ seq: 9, type: 'command/run', data: { commandId: 'cmd-9', name: 'compact', source: 'user' } });
  await waitForRows(rt, 'k11-s', (rows) => rows.some((row) => row.seq === 9), 'command row');
  rt.services.featureSwitches.setEnabled('capture.task-state', true);
  emitEvent({ seq: 10, type: 'todo/write', data: { todos: [{ content: 'ship k11', status: 'completed' }] } });
  const withTask = await waitForRows(rt, 'k11-s', (rows) => rows.some((row) => row.seq === 10), 'task row');
  assert.equal(withTask.find((row) => row.seq === 10).kind, 'task.todo');
  // Self-injection and Engram's own tools/commands must never enter the raw feed.
  emitEvent(toolCallEvent(11, 'c-11', 'engram_find', '{"intent":"x"}'));
  emitEvent(toolResultEvent(12, 'c-11', 'CREATED-BY-ENGRAM-TOOL'));
  emitEvent({ seq: 13, type: 'command/run', data: { commandId: 'cmd-13', name: 'engram', source: 'user' } });
  emitEvent({ seq: 14, type: 'user/message', data: { role: 'user', source: { kind: 'engram-disclosure' }, content: [{ type: 'text', text: 'CREATED-BY-ENGRAM-INJECTION' }] } });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const afterSelf = await waitForRows(rt, 'k11-s', () => true, 'rows');
  assert.deepEqual(afterSelf.map((row) => row.seq).filter((seq) => seq >= 11), [], 'self tools/commands/injections are not captured');
  assert.equal(JSON.stringify(afterSelf).includes('CREATED-BY-ENGRAM'), false);
  const forbidden = { eventId: 'k11-forbidden:1', occurredAt: '2026-12-27T00:00:00.000Z', kind: 'user.message', actorRole: 'user', payloadRef: 'test:forbidden', sourceKind: 'engram-disclosure', text: 'must be rejected' };
  assert.throws(() => rt.services.autoProduction.observe(forbidden), (error) => error && error.code === 'AUTO_EVENT_SOURCE_FORBIDDEN');
  // Re-emitting an already observed seq stays idempotent in the event journal.
  emitEvent(toolCallEvent(7, 'c-7', 'read_file', '{"path":"README.md"}'));
  await new Promise((resolve) => setTimeout(resolve, 120));
  const counts = rt.services.sqliteStore.get('SELECT COUNT(*) AS n FROM engram_auto_events WHERE session_id = ? AND seq = ?', 'k11-s', 7);
  assert.equal(counts.n, 1);
  rt.services.featureSwitches.setEnabled('capture.assistant', false);
  emitEvent(textEvent(15, 'assistant after off'));
  await new Promise((resolve) => setTimeout(resolve, 150));
  const finalRows = await waitForRows(rt, 'k11-s', () => true, 'final rows');
  assert.equal(finalRows.some((row) => row.seq === 15), false, 'capture.assistant off stops assistant capture');
  assert.equal(finalRows.some((row) => row.seq === 7), true, 'other capture categories keep their own state');
});

test('K11 host wiring: capture observer failures are logged with context and never break host event emission', async (t) => {
  const host = await bootHostAssembly(t);
  const { rt, emit } = host;
  rt.services.featureSwitches.setEnabled('capture.tool-call', true);
  // A session id containing a control character passes host event emission but is rejected by
  // the canonical event validator, exercising the real observer failure path without patching.
  const badSessionId = 'k11-fail\u0001';
  assert.doesNotThrow(() => emit('session/event', { id: badSessionId }, toolCallEvent(1, 'c1', 'pwsh')));
  for (let i = 0; i < 100 && !host.warnings.some((entry) => entry[0] === 'warn' && entry[1] === 'dsh-engram session capture failed'); i += 1) await new Promise((resolve) => setTimeout(resolve, 15));
  const warning = host.warnings.find((entry) => entry[0] === 'warn' && entry[1] === 'dsh-engram session capture failed');
  assert.ok(warning, 'failure is reported');
  assert.equal(warning[2].sessionId, badSessionId);
  assert.equal(warning[2].seq, 1);
  assert.equal(warning[2].type, 'tool/call');
  assert.equal(warning[2].category, 'tool.call');
  assert.equal(warning[2].code, 'AUTO_EVENT_INVALID');
});

test('K11 startup window fails closed and capture.assistant respects a persisted off override once the runtime is ready', async (t) => {
  const first = await bootHostAssembly(t);
  first.rt.services.featureSwitches.setEnabled('capture.assistant', false);
  await first.dispose();
  const second = await bootHostAssembly(t, { root: first.root, deferRuntime: true });
  const session = { id: 'k11-startup' };
  const emitAssistant = (seq) => second.emit('session/event', session, textEvent(seq, 'assistant-visible-' + seq));
  emitAssistant(2);
  second.resolveRuntime();
  const rt = await second.ready;
  await new Promise((resolve) => setImmediate(resolve));
  // Give any (incorrectly) queued pre-ready work time to flush before asserting the journal is empty.
  await new Promise((resolve) => setTimeout(resolve, 120));
  let rows = rt.services.sqliteStore.all('SELECT seq FROM engram_auto_events WHERE session_id = ? ORDER BY seq ASC', 'k11-startup');
  assert.deepEqual(rows.map((row) => row.seq), [], 'events observed before the runtime switch hub is readable are not captured, even for assistant');
  assert.equal(rt.services.featureSwitches.isEnabled('capture.assistant'), false, 'the persisted override is loaded by the hub');
  emitAssistant(3);
  await new Promise((resolve) => setTimeout(resolve, 140));
  rows = rt.services.sqliteStore.all('SELECT seq FROM engram_auto_events WHERE session_id = ? ORDER BY seq ASC', 'k11-startup');
  assert.deepEqual(rows.map((row) => row.seq), [], 'after the runtime is ready the persisted off value is authoritative (no fail-open to the default)');
  rt.services.featureSwitches.setEnabled('capture.assistant', true);
  emitAssistant(4);
  await waitForRows(rt, 'k11-startup', (seen) => seen.some((row) => row.seq === 4), 'assistant row after explicit enable');
  rows = rt.services.sqliteStore.all('SELECT seq FROM engram_auto_events WHERE session_id = ? ORDER BY seq ASC', 'k11-startup');
  assert.deepEqual(rows.map((row) => row.seq), [4], 'only the event observed after the hub reports enabled is captured');
  await second.dispose();
});
