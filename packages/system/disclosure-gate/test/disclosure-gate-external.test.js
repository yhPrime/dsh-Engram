import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DisclosureGate, DisclosureGateError } from '../src/index.js';

const DESCRIPTION = 'Orion calibration handbook with prism notes.';
const WHEN = 'When calibrating an Orion probe.';
function makeMarkdown() {
  return [
    '---',
    'name: Orion Calibration',
    'description: ' + DESCRIPTION,
    'whenToUse: ' + WHEN,
    'tags: ["orion", "calibration"]',
    'disable-model-invocation: false',
    '---',
    '## Required Steps',
    'BODY-REQUIRED-MARKER: calibrate the prism then record measurements.',
    '## Optional Examples <!-- engram:optional -->',
    'BODY-OPTIONAL-MARKER: an optional example follows.',
  ].join('\n');
}
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function makeEntry(markdown, overrides = {}) {
  return { id: '0:orion/SKILL.md', alias: 'orion-calibration-0orionskillmd', sourcePath: '/external/orion/SKILL.md', status: 'active', effective: true, name: 'Orion Calibration', description: DESCRIPTION, whenToUse: WHEN, tags: ['orion', 'calibration'], digest: sha256(markdown), size: Buffer.byteLength(markdown), ...overrides };
}
function makeGate({ markdown = makeMarkdown(), entryOverrides = {}, t3MaxChars = 4000, external = true, search = () => ({ status: 'ok', candidates: [] }) } = {}) {
  const entry = makeEntry(markdown, entryOverrides);
  const state = { entries: [entry] };
  const source = { markdown, failRead: false };
  const flags = new Map([['retrieval.disclosure', true], ['skill.pack', true], ['memory.pack', true], ['experience.pack', true]]);
  const switches = { isEnabled(id) { if (!flags.has(id)) { const error = new Error('unknown switch ' + id); error.code = 'SWITCH_UNKNOWN'; throw error; } return flags.get(id); } };
  const externalSkills = !external ? undefined : {
    state() { return { entries: state.entries }; },
    read(requested) { if (source.failRead) throw new Error('unreadable'); assert.equal(requested.id, entry.id); return source.markdown; },
  };
  const clock = { value: 1000000 };
  const gate = new DisclosureGate({ switches, graph: { getNode() { return undefined; }, listNodes() { return []; } }, index: { search }, governance: { recordFeedback() { throw new Error('not used'); } }, contentFs: { dataRoot: 'unused' }, now: () => clock.value, secret: 'external-test-secret', ttlMs: 60000, t3MaxChars, externalSkills });
  return { gate, entry, state, source, flags, clock };
}
function dErr(code) { return (error) => error instanceof DisclosureGateError && error.code === code; }

test('external skills stay out of T0; explicit find/open return T2 metadata without body', () => {
  const h = makeGate();
  const zero = h.gate.propose('Orion calibration handbook prism notes');
  assert.equal(zero.tier, 0); assert.deepEqual(zero.refs, []);
  assert.equal(JSON.stringify(zero).includes('BODY-REQUIRED-MARKER'), false);
  const found = h.gate.find({ intent: 'Orion calibration', limit: 5 });
  assert.equal(found.tier, 2); assert.equal(found.status, 'ok'); assert.equal(found.results.length, 1);
  const hit = found.results[0];
  assert.equal(hit.kind, 'skill'); assert.equal(hit.source, 'external'); assert.equal(hit.externalId, h.entry.id);
  assert.equal(JSON.stringify(found).includes('BODY-'), false, 'find never returns T3 body');
  const opened = h.gate.open({ ref: hit.ref });
  assert.equal(opened.tier, 2); assert.equal(opened.kind, 'skill'); assert.equal(opened.source, 'external'); assert.equal(opened.metadata.source, 'external');
  assert.equal(opened.metadata.name, 'Orion Calibration'); assert.equal(opened.metadata.description, DESCRIPTION);
  assert.equal(JSON.stringify(opened).includes('BODY-'), false, 'open metadata never returns T3 body');
  assert.equal('content' in opened.metadata, false); assert.deepEqual(opened.metadata.resources, []);
  const optional = opened.metadata.sections.find((section) => section.title === 'Optional Examples'); const required = opened.metadata.sections.find((section) => section.title === 'Required Steps');
  assert.equal(optional.required, false); assert.equal(required.required, true);
});

test('external find lists only active effective model-invocable entries and never issues a stale ref', () => {
  const h = makeGate();
  assert.equal(h.gate.find('Orion calibration').results.length, 1);
  for (const patch of [{ status: 'changed', effective: false }, { status: 'disabled', effective: false }, { status: 'ignored', effective: false }, { status: 'shadowed', effective: false }, { status: 'invalid', effective: false }, { effective: false }, { disableModelInvocation: true }]) {
    h.state.entries = [{ ...h.entry, ...patch }];
    assert.equal(h.gate.find('Orion calibration').results.length, 0, JSON.stringify(patch));
  }
  h.state.entries = [h.entry]; h.source.markdown += '\nEDITED-SOURCE';
  assert.equal(h.gate.find('Orion calibration').results.length, 0, 'source changed without a new digest is skipped');
});

test('external refs revalidate state and digest and fail changed or revoked without leaking content', () => {
  const h = makeGate();
  const token = h.gate.find('Orion calibration').results[0].ref;
  h.state.entries = [{ ...h.entry, status: 'changed', effective: false }];
  assert.throws(() => h.gate.open({ ref: token }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  assert.throws(() => h.gate.read({ ref: token, full: true }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  h.state.entries = [h.entry]; h.source.markdown += '\nEDITED-SOURCE';
  assert.throws(() => h.gate.open({ ref: token }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  assert.throws(() => h.gate.read({ ref: token, full: true }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  const updated = makeEntry(h.source.markdown);
  h.state.entries = [updated];
  assert.throws(() => h.gate.open({ ref: token }), dErr('DISCLOSURE_CONTENT_CHANGED'), 'old digest ref is stale after reindex');
  const fresh = h.gate.find('Orion calibration').results[0].ref;
  assert.ok(h.gate.read({ ref: fresh, full: true }).content.includes('EDITED-SOURCE'));
  for (const status of ['disabled', 'ignored', 'shadowed', 'invalid']) {
    h.state.entries = [{ ...updated, status, effective: false }];
    assert.throws(() => h.gate.open({ ref: fresh }), dErr('DISCLOSURE_REF_REVOKED'), status);
    assert.throws(() => h.gate.read({ ref: fresh, sections: [] }), dErr('DISCLOSURE_REF_REVOKED'), status);
  }
  h.state.entries = []; assert.throws(() => h.gate.open({ ref: fresh }), dErr('DISCLOSURE_REF_REVOKED'));
  h.state.entries = [updated]; h.flags.set('skill.pack', false);
  assert.throws(() => h.gate.open({ ref: fresh }), dErr('DISCLOSURE_REF_REVOKED'));
  h.flags.set('skill.pack', true); h.source.failRead = true;
  assert.throws(() => h.gate.open({ ref: fresh }), dErr('DISCLOSURE_CONTENT_CHANGED'));
  h.source.failRead = false; h.source.markdown = makeMarkdown(); h.state.entries = [{ ...h.entry, size: h.entry.size + 1 }];
  assert.throws(() => h.gate.open({ ref: token }), dErr('DISCLOSURE_CONTENT_CHANGED'), 'size mismatch is treated as changed');
  const noPort = makeGate({ external: false });
  assert.throws(() => noPort.gate.open({ ref: token }), dErr('DISCLOSURE_REF_REVOKED'), 'a gate without the port rejects external refs');
});

test('external T3 read returns full or chosen sections, auto-includes required sections, and supports only the indexed SKILL.md file', () => {
  const h = makeGate();
  const token = h.gate.find('Orion calibration').results[0].ref; const meta = h.gate.open({ ref: token }).metadata;
  const required = meta.sections.find((section) => section.title === 'Required Steps'); const optional = meta.sections.find((section) => section.title === 'Optional Examples');
  const full = h.gate.read({ ref: token, full: true });
  assert.equal(full.tier, 3); assert.equal(full.source, 'external'); assert.equal(full.truncated, false);
  assert.ok(full.content.includes('BODY-REQUIRED-MARKER')); assert.ok(full.content.includes('BODY-OPTIONAL-MARKER'));
  assert.equal(full.content.startsWith('---'), false); assert.equal(full.content.includes('name: Orion Calibration'), false);
  const onlyOptional = h.gate.read({ ref: token, sections: [optional.id] });
  assert.ok(onlyOptional.content.includes('BODY-REQUIRED-MARKER'), 'hard-constrained required section is auto-included');
  assert.ok(onlyOptional.content.includes('BODY-OPTIONAL-MARKER'));
  assert.deepEqual([...onlyOptional.sections].sort(), [required.id, optional.id].sort());
  const onlyRequired = h.gate.read({ ref: token, sections: [required.id] });
  assert.ok(onlyRequired.content.includes('BODY-REQUIRED-MARKER')); assert.equal(onlyRequired.content.includes('BODY-OPTIONAL-MARKER'), false);
  assert.throws(() => h.gate.read({ ref: token, sections: ['missing-section'] }), dErr('DISCLOSURE_SECTION_UNKNOWN'));
  assert.throws(() => h.gate.read({ ref: token }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => h.gate.read({ ref: token, full: true, file: 'SKILL.md' }), dErr('DISCLOSURE_INVALID'));
  assert.throws(() => h.gate.read({ ref: token, full: true, bogus: true }), dErr('DISCLOSURE_INVALID'));
  const file = h.gate.read({ ref: token, file: 'SKILL.md' });
  assert.equal(file.file, 'SKILL.md'); assert.equal(file.content, makeMarkdown()); assert.equal(file.sha256, sha256(makeMarkdown())); assert.equal(file.size, Buffer.byteLength(makeMarkdown()));
  assert.throws(() => h.gate.read({ ref: token, file: 'scripts/private.mjs' }), dErr('DISCLOSURE_FILE_NOT_FOUND'));
});

test('external T3 rejects over-budget reads as a whole while T2 open still works', () => {
  const markdown = makeMarkdown();
  const fullGate = makeGate({ markdown });
  const reference = fullGate.gate.find('Orion calibration').results[0].ref; const meta = fullGate.gate.open({ ref: reference }).metadata;
  const optional = meta.sections.find((section) => section.title === 'Optional Examples');
  const onlyRequired = fullGate.gate.read({ ref: reference, sections: [meta.sections.find((section) => section.title === 'Required Steps').id] });
  const both = fullGate.gate.read({ ref: reference, sections: [optional.id] });
  const optionalExtra = both.content.length - onlyRequired.content.length;
  const budget = onlyRequired.content.length + Math.max(1, Math.floor(optionalExtra / 2));
  assert.ok(budget < both.content.length, 'budget lies between optional-only size and the required auto-included size');
  const small = makeGate({ markdown, t3MaxChars: budget });
  assert.equal(small.gate.open({ ref: small.gate.find('Orion calibration').results[0].ref }).tier, 2);
  let error; try { small.gate.read({ ref: reference, sections: [optional.id] }); } catch (caught) { error = caught; }
  assert.ok(error instanceof DisclosureGateError && error.code === 'DISCLOSURE_BUDGET_EXCEEDED'); assert.equal('content' in error, false);
  assert.throws(() => small.gate.read({ ref: reference, full: true }), dErr('DISCLOSURE_BUDGET_EXCEEDED'));
  assert.throws(() => small.gate.read({ ref: reference, file: 'SKILL.md' }), dErr('DISCLOSURE_BUDGET_EXCEEDED'));
});


test('an unavailable index does not hide explicit external candidates but preserves graph paused semantics', () => {
  const pausedSearch=()=>{ const error=new Error('index disabled'); error.code='INDEX_FEATURE_DISABLED'; throw error; };
  const h=makeGate({search:pausedSearch}); const found=h.gate.find('Orion calibration');
  assert.equal(found.status,'ok'); assert.equal(found.results.length,1); assert.equal(found.results[0].source,'external'); assert.ok(found.results[0].ref);
  const off=makeGate({external:false,search:pausedSearch}); const paused=off.gate.find('Orion calibration');
  assert.equal(paused.status,'paused'); assert.equal(paused.code,'INDEX_FEATURE_DISABLED'); assert.deepEqual(paused.results,[]);
});
