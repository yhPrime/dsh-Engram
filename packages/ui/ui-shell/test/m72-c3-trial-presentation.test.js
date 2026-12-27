// M7.2c3 ui-shell trial observation presentation contract tests (no visual redesign).
import test from 'node:test';
import assert from 'node:assert/strict';
import { experienceObservationPresentation, UiShellError, UiShell } from '../src/index.js';

function dto(overrides = {}) {
  return {
    version: 'experience-observation-v1', readOnly: true,
    trial: { enabled: true, disabled: false, reason: null, stage: 'trial', authoritative: false, effective: false, label: '待验证经验（观察试用，未生效）', notice: 'Trial only; not active.' },
    items: [{ lessonId: 'cand-1', title: 'Candidate', state: 'candidate', stage: 'trial', authoritative: false, effective: false, label: '待验证经验（观察试用，未生效）', notice: 'Trial only; not active.', telemetry: { stage: 'trial', recalled: 1, opened: 1, read: 0, used: 0 }, blockers: ['insufficient-real-outcomes'], exits: [{ action: 'experience.weaken', label: 'Weaken experience (supervision)', kind: 'supervision' }, { action: 'experience.retire', label: 'Retire experience (supervision)', kind: 'supervision' }, { action: 'experience.supersede', label: 'Supersede experience (supervision)', kind: 'supervision' }], approvalRequired: false }],
    exits: [{ action: 'experience.weaken', label: 'Weaken experience (supervision)', kind: 'supervision' }, { action: 'experience.retire', label: 'Retire experience (supervision)', kind: 'supervision' }, { action: 'experience.supersede', label: 'Supersede experience (supervision)', kind: 'supervision' }],
    approvalRequired: false,
    ...overrides,
  };
}

test('trial presentation keeps candidate/trial non-authoritative labels and never marks effective', () => {
  const view = experienceObservationPresentation(dto());
  assert.equal(view.kind, 'experience-observations');
  assert.equal(view.stage, 'trial'); assert.equal(view.authoritative, false); assert.equal(view.effective, false);
  assert.equal(view.disabled, false); assert.equal(view.reason, null);
  assert.equal(view.items.length, 1);
  const item = view.items[0];
  assert.equal(item.state, 'candidate'); assert.equal(item.stage, 'trial'); assert.equal(item.authoritative, false); assert.equal(item.effective, false);
  assert.equal(item.label, '待验证经验（观察试用，未生效）');
  assert.equal(item.notice, 'Trial only; not active.');
  assert.equal(item.approvalRequired, false);
});

test('disabled trial observation is explicit in presentation and does not present a silent empty list', () => {
  const view = experienceObservationPresentation(dto({ trial: { enabled: false, disabled: true, reason: 'experience.trial', notice: 'Trial only; not active.' }, items: [] }));
  assert.equal(view.disabled, true); assert.equal(view.reason, 'experience.trial');
  assert.equal(view.authoritative, false); assert.equal(view.effective, false);
  assert.equal(view.approvalRequired, false);
  assert.ok(view.label.length > 0); assert.ok(view.notice.length > 0);
  assert.deepEqual(view.items, []);
});

test('supervision exits are filtered to weaken/retire/supersede and approval actions are refused', () => {
  const view = experienceObservationPresentation(dto({ exits: [...dto().exits, { action: 'experience.verify', label: 'Verify (approval)', kind: 'approval' }, { action: 'experience.activate', label: 'Activate', kind: 'approval' }], items: [{ ...dto().items[0], exits: [{ action: 'experience.verify' }, ...dto().items[0].exits] }] }));
  assert.deepEqual(view.exits.map((entry) => entry.action), ['experience.weaken', 'experience.retire', 'experience.supersede']);
  assert.ok(view.exits.every((entry) => entry.kind === 'supervision'));
  assert.deepEqual(view.items[0].exits.map((entry) => entry.action), ['experience.weaken', 'experience.retire', 'experience.supersede']);
  const serialized = JSON.stringify(view);
  assert.equal(serialized.includes('experience.verify'), false); assert.equal(serialized.includes('experience.activate'), false);
  assert.equal(view.approvalRequired, false);
});

test('presentation is frozen/pure: inputs are not mutated, items are copied and caller mutations are rejected', () => {
  const input = dto();
  const before = JSON.stringify(input);
  const view = experienceObservationPresentation(input);
  assert.equal(JSON.stringify(input), before, 'input DTO is untouched');
  assert.equal(Object.isFrozen(view), true); assert.equal(Object.isFrozen(view.items), true); assert.equal(Object.isFrozen(view.items[0]), true);
  assert.equal(Object.isFrozen(view.items[0].exits), true);
  assert.throws(() => { view.items[0].authoritative = true; }, TypeError);
  assert.throws(() => { view.items.push({}); }, TypeError);
  assert.throws(() => { view.items[0].exits[0].action = 'experience.activate'; }, TypeError);
});

test('presentation never renders prompt, answer or body text and drops unknown payload fields', () => {
  const view = experienceObservationPresentation(dto({ items: [{ ...dto().items[0], body: 'SECRET-BODY', prompt: 'SECRET-PROMPT', answer: 'SECRET-ANSWER', text: 'SECRET-TEXT' }], body: 'TOP-SECRET' }));
  const serialized = JSON.stringify(view);
  for (const secret of ['SECRET-BODY', 'SECRET-PROMPT', 'SECRET-ANSWER', 'SECRET-TEXT', 'TOP-SECRET']) assert.equal(serialized.includes(secret), false, secret);
  assert.equal('body' in view.items[0], false); assert.equal('prompt' in view.items[0], false); assert.equal('answer' in view.items[0], false);
  assert.equal('body' in view, false);
});

test('invalid DTOs throw the shared UiShellError and UiShell exposes an additive read-only description helper', async () => {
  for (const bad of [null, undefined, 42, [], 'x']) assert.throws(() => experienceObservationPresentation(bad), (e) => e instanceof UiShellError && e.code === 'UI_INVALID');
  const dtoValue = dto({ items: [] });
  const viewApi = { getView(name) { if (name === 'experienceObservations') return dtoValue; if (name === 'star-map') return { enabled: true }; throw new Error('unexpected view ' + name); }, get: () => ({}) };
  const shell = new UiShell({ viewApi: { getView: (name) => viewApi.getView(name), get: () => ({}) }, switches: { isEnabled: () => true, snapshot: () => [] } });
  assert.equal(typeof shell.getView, 'function');
  assert.equal(experienceObservationPresentation(dtoValue).items.length, 0);
  assert.equal(Object.getOwnPropertyDescriptor(shell, 'experienceObservationPresentation'), undefined, 'presentation stays a pure exported helper, not a shell method');
});
