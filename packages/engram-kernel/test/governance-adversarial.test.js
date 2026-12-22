// Adversarial governance tests: capability slots, contracts, switch manifest, audit.
// Deterministic only: fixed seeds + mulberry32, no Math.random and no wall-clock ordering.
// [REGRESSION] tests at the bottom pin defects confirmed on ffb428b; they are fixed in src and must stay green.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AuditLog,
  CapabilityRegistry,
  ContractRegistry,
  FEATURE_SWITCH_REQUIRED_FIELDS,
  FEATURE_SWITCH_SCHEMA,
  FeatureSwitchManifest,
  KernelError,
  isVersionCompatible,
  parseVersion,
  validateSwitchEntry,
} from '../src/index.js';

const ADV_CONTRACT_ID = 'adv.contract';
const ADV_SLOT_ID = 'adv.slot';
const COMPATIBLE_VERSIONS = ['1.2.0', '1.2.9', '1.3.0'];
const INCOMPATIBLE_VERSIONS = ['1.1.99', '2.0.0', '1.2.0-rc.1', '1.2'];

function assertKernelError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof KernelError, `expected KernelError, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

function capability(version = '1.2.0', id = ADV_CONTRACT_ID) {
  return { id, version };
}

function provider(id, version = '1.2.0', extra = {}) {
  return { id, contract: capability(version), value: { name: id }, ...extra };
}

function switchEntry(overrides = {}) {
  return {
    id: 'adv.switch',
    title: 'Adversarial switch',
    owner: 'governance',
    default: false,
    effect: { frontend: 'controls.adv', backend: 'gate.adv' },
    ...overrides,
  };
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rand, list) {
  return list[Math.floor(rand() * list.length)];
}

// Minimal stand-in for a plugin context. effect(fn) stores the cleanup returned by fn().
function makeOwner() {
  const owner = { unloaded: false, entries: [], ctx: null };
  owner.ctx = {
    effect(fn) {
      const cleanup = fn();
      owner.entries.push({ cleanup, lease: null, pid: null });
      return cleanup;
    },
  };
  return owner;
}

test('seeded state machine keeps one active provider and exact fallback order across 3 seeds', () => {
  for (const seed of [0x5eed1234, 0xc0ffee01, 0x0badf00d]) {
    const rand = mulberry32(seed);
    const audit = new AuditLog();
    const registry = new CapabilityRegistry({ audit });
    const slot = registry.defineSlot({ id: ADV_SLOT_ID, contract: capability('1.2.0') });
    const model = { entries: new Map(), activeId: null };
    const leases = new Map();
    const spent = new WeakSet();
    const owners = [makeOwner(), makeOwner()];
    const retired = [];
    let nextId = 0;

    const check = (label) => {
      const ids = [...model.entries.keys()];
      const expectedActive = model.activeId ?? undefined;
      assert.equal(slot.activeId, expectedActive, `${label}: activeId`);
      assert.equal(slot.active?.id, expectedActive, `${label}: active view`);
      assert.deepEqual(slot.shadowed.map((p) => p.id), ids.filter((id) => id !== model.activeId), `${label}: shadowed order`);
      if (ids.length === 0) assert.equal(slot.active, undefined, `${label}: empty slot has no active`);
      else assert.ok(ids.includes(model.activeId), `${label}: active must be offered`);
      const all = [slot.activeId, ...slot.shadowed.map((p) => p.id)].filter((id) => id !== undefined);
      assert.equal(new Set(all).size, all.length, `${label}: duplicate provider ids`);
      assert.equal(all.length, ids.length, `${label}: provider count`);
      for (const id of ids) assert.equal(slot.has(id), true, `${label}: has(${id})`);
      for (const view of [...(slot.active ? [slot.active] : []), ...slot.shadowed]) {
        assert.ok(Object.isFrozen(view), `${label}: provider view frozen`);
        assert.ok(Object.isFrozen(view.contract), `${label}: contract frozen`);
      }
      if (model.activeId !== null) {
        assert.deepEqual(slot.active.value, { name: model.activeId }, `${label}: active value`);
        assert.equal(slot.active.contract.id, ADV_CONTRACT_ID);
      }
      const entries = audit.list();
      entries.forEach((entry, index) => {
        assert.equal(entry.seq, index + 1, `${label}: audit seq contiguous`);
        assert.equal(typeof entry.type, 'string', `${label}: audit type`);
        assert.ok(entry.type.length > 0, `${label}: audit type non-empty`);
        assert.equal(entry.slotId, ADV_SLOT_ID, `${label}: audit slotId`);
      });
      assert.equal(audit.size, entries.length, `${label}: audit size`);
    };

    for (let step = 0; step < 400; step += 1) {
      const roll = rand();
      const live = [...model.entries.keys()];

      if (roll < 0.44) {
        // offer: fresh id or a previously released id (must become the newest order)
        let id;
        if (retired.length > 0 && rand() < 0.35) {
          const index = Math.floor(rand() * retired.length);
          id = retired.splice(index, 1)[0];
        } else {
          id = `p${nextId}`;
          nextId += 1;
        }
        const version = pick(rand, COMPATIBLE_VERSIONS);
        const available = owners.filter((owner) => !owner.unloaded);
        const owner = available.length > 0 && rand() < 0.8 ? pick(rand, available) : undefined;
        const before = audit.size;
        const wasEmpty = model.activeId === null;
        const previousActive = model.activeId;
        const lease = slot.offer(provider(id, version), owner?.ctx);
        leases.set(id, lease);
        model.entries.set(id, { version });
        if (wasEmpty) model.activeId = id;
        if (owner) {
          const record = owner.entries[owner.entries.length - 1];
          record.pid = id;
          record.lease = lease;
        }
        const tail = audit.list().slice(before);
        assert.deepEqual(tail.map((entry) => entry.type),
          wasEmpty ? ['capability.offered', 'capability.activated'] : ['capability.offered', 'capability.shadowed'],
          `seed ${seed} step ${step}: offer audit`);
        assert.equal(tail[0].providerId, id);
        assert.equal(tail[0].contract.version, version);
        if (wasEmpty) {
          assert.equal(tail[1].providerId, id);
          assert.equal(tail[1].reason, 'first');
        } else {
          assert.equal(tail[1].providerId, id);
          assert.equal(tail[1].activeId, previousActive);
        }
        check(`seed ${seed} step ${step} offer ${id}`);
        continue;
      }

      if (roll < 0.62) {
        // switch to a live provider, to the current active, or to an unknown id
        const target = live.length > 0 && rand() < 0.85 ? pick(rand, live) : `missing-${nextId++}`;
        const before = audit.size;
        if (!model.entries.has(target)) {
          assertKernelError(() => slot.switchTo(target), 'CAPABILITY_UNKNOWN_PROVIDER');
          assert.equal(slot.has(target), false);
        } else if (target === model.activeId) {
          assert.equal(slot.switchTo(target), false);
          assert.equal(audit.size, before);
        } else {
          const from = model.activeId;
          assert.equal(slot.switchTo(target), true);
          model.activeId = target;
          const tail = audit.list().slice(before);
          assert.deepEqual(tail.map((entry) => entry.type), ['capability.switched']);
          assert.equal(tail[0].from, from);
          assert.equal(tail[0].to, target);
        }
        check(`seed ${seed} step ${step} switch ${target}`);
        continue;
      }

      if (roll < 0.80) {
        // release a live provider through its lease; active release must fall back to latest offer
        if (live.length === 0) {
          assert.equal(slot.release('not-offered'), false);
          check(`seed ${seed} step ${step} empty release`);
          continue;
        }
        const id = pick(rand, live);
        const lease = leases.get(id);
        const wasActive = model.activeId === id;
        const before = audit.size;
        assert.equal(lease.release(), true);
        spent.add(lease);
        leases.delete(id);
        model.entries.delete(id);
        let fallback = null;
        if (wasActive) {
          const remaining = [...model.entries.keys()];
          fallback = remaining.length > 0 ? remaining[remaining.length - 1] : null;
          model.activeId = fallback;
        }
        const tail = audit.list().slice(before);
        const expectedTypes = ['capability.released'];
        if (wasActive && fallback !== null) expectedTypes.push('capability.activated');
        assert.deepEqual(tail.map((entry) => entry.type), expectedTypes, `seed ${seed} step ${step}: release audit`);
        assert.equal(tail[0].providerId, id);
        assert.equal(tail[0].wasActive, wasActive);
        if (wasActive && fallback !== null) {
          assert.equal(tail[1].providerId, fallback);
          assert.equal(tail[1].reason, 'fallback');
        }
        retired.push(id);
        const afterRelease = audit.size;
        assert.equal(lease.release(), false);
        assert.equal(audit.size, afterRelease);
        check(`seed ${seed} step ${step} release ${id}`);
        continue;
      }

      if (roll < 0.95) {
        // unload one owner context: every still-live lease it registered releases, in effect order
        const candidates = owners.filter((owner) => !owner.unloaded && owner.entries.length > 0);
        if (candidates.length === 0) {
          assert.equal(slot.release('ghost'), false);
          check(`seed ${seed} step ${step} idle`);
          continue;
        }
        const owner = pick(rand, candidates);
        owner.unloaded = true;
        const records = owner.entries;
        owner.entries = [];
        for (const record of records) {
          const { pid, lease } = record;
          if (spent.has(lease)) {
            const before = audit.size;
            record.cleanup();
            assert.equal(audit.size, before, `seed ${seed} step ${step}: spent cleanup must be a no-op`);
            continue;
          }
          assert.ok(model.entries.has(pid), `seed ${seed} step ${step}: owner cleanup pid ${pid} must be live`);
          assert.equal(leases.get(pid), lease);
          assert.equal(slot.has(pid), true);
          const wasActive = model.activeId === pid;
          const before = audit.size;
          record.cleanup();
          spent.add(lease);
          leases.delete(pid);
          model.entries.delete(pid);
          let fallback = null;
          if (wasActive) {
            const remaining = [...model.entries.keys()];
            fallback = remaining.length > 0 ? remaining[remaining.length - 1] : null;
            model.activeId = fallback;
          }
          const tail = audit.list().slice(before);
          const expectedTypes = ['capability.released'];
          if (wasActive && fallback !== null) expectedTypes.push('capability.activated');
          assert.deepEqual(tail.map((entry) => entry.type), expectedTypes, `seed ${seed} step ${step}: owner cleanup audit`);
          assert.equal(tail[0].providerId, pid);
          assert.equal(tail[0].wasActive, wasActive);
          if (wasActive && fallback !== null) {
            assert.equal(tail[1].providerId, fallback);
            assert.equal(tail[1].reason, 'fallback');
          }
          retired.push(pid);
          assert.equal(lease.release(), false);
        }
        check(`seed ${seed} step ${step} owner unload`);
        continue;
      }

      // invalid operations: state must be untouched and offer rejections audited
      const kind = Math.floor(rand() * 4);
      const before = audit.size;
      const stateBefore = { activeId: slot.activeId, shadowed: slot.shadowed.map((p) => p.id), size: model.entries.size };
      if (kind === 0 && live.length > 0) {
        const id = pick(rand, live);
        assertKernelError(() => slot.offer(provider(id)), 'CAPABILITY_DUPLICATE');
        const tail = audit.list().slice(before);
        assert.deepEqual(tail.map((entry) => entry.type), ['capability.rejected']);
        assert.equal(tail[0].reason, 'duplicate-provider');
        assert.equal(tail[0].providerId, id);
      } else if (kind === 1) {
        const id = `badver-${nextId++}`;
        const version = pick(rand, INCOMPATIBLE_VERSIONS);
        assertKernelError(() => slot.offer(provider(id, version)), 'CAPABILITY_CONTRACT_MISMATCH');
        const tail = audit.list().slice(before);
        assert.deepEqual(tail.map((entry) => entry.type), ['capability.rejected']);
        assert.equal(tail[0].reason, 'contract-version-mismatch');
        assert.equal(tail[0].providerId, id);
        assert.equal(slot.has(id), false);
      } else if (kind === 2) {
        const id = `badcontract-${nextId++}`;
        assertKernelError(() => slot.offer({ id, contract: capability('1.2.0', 'other.contract'), value: 1 }),
          'CAPABILITY_CONTRACT_MISMATCH');
        const tail = audit.list().slice(before);
        assert.deepEqual(tail.map((entry) => entry.type), ['capability.rejected']);
        assert.equal(tail[0].reason, 'contract-mismatch');
        assert.equal(tail[0].providerId, id);
        assert.equal(slot.has(id), false);
      } else {
        assertKernelError(() => slot.switchTo(`unknown-${nextId++}`), 'CAPABILITY_UNKNOWN_PROVIDER');
        assert.equal(slot.release(`unknown-${nextId++}`), false);
      }
      assert.equal(slot.activeId, stateBefore.activeId, `seed ${seed} step ${step}: invalid op changed active`);
      assert.deepEqual(slot.shadowed.map((p) => p.id), stateBefore.shadowed, `seed ${seed} step ${step}: invalid op changed shadowed`);
      assert.equal(model.entries.size, stateBefore.size);
      check(`seed ${seed} step ${step} invalid op`);
    }

    check(`seed ${seed} final`);
    assert.ok(model.entries.size > 0, `seed ${seed}: random walk should end with live providers`);
    const beforeClear = audit.size;
    slot.clear();
    model.entries.clear();
    model.activeId = null;
    check(`seed ${seed} after clear`);
    assert.equal(slot.active, undefined);
    assert.ok(audit.size > beforeClear);
    const q0 = slot.offer(provider('q0', '1.2.0'));
    const q1 = slot.offer(provider('q1', '1.3.0'));
    assert.equal(slot.activeId, 'q0');
    assert.deepEqual(slot.shadowed.map((p) => p.id), ['q1']);
    // late cleanups from contexts not unloaded before clear must not touch the fresh, unrelated ids
    for (const owner of owners) for (const record of owner.entries) record.cleanup();
    assert.equal(slot.activeId, 'q0');
    assert.deepEqual(slot.shadowed.map((p) => p.id), ['q1']);
    assert.equal(q1.release(), true);
    assert.equal(q0.release(), true);
    assert.equal(slot.active, undefined);
  }
});

test('multiple slots switch, fall back and clear independently inside one registry', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const contract = { id: 'multi.contract', version: '1.0.0' };
  const memory = registry.defineSlot({ id: 'engram.memory', contract });
  const skill = registry.defineSlot({ id: 'engram.skill', contract });
  memory.offer({ id: 'shared', contract, value: 'm-a' });
  const skillShared = skill.offer({ id: 'shared', contract, value: 's-a' });
  memory.offer({ id: 'memory-b', contract, value: 'm-b' });
  skill.offer({ id: 'skill-b', contract, value: 's-b' });
  assert.equal(memory.activeId, 'shared');
  assert.equal(skill.activeId, 'shared');
  assert.equal(memory.switchTo('memory-b'), true);
  assert.equal(skill.activeId, 'shared');
  assert.deepEqual(skill.shadowed.map((p) => p.id), ['skill-b']);
  assert.equal(skillShared.release(), true);
  assert.equal(skill.activeId, 'skill-b');
  assert.equal(memory.activeId, 'memory-b');
  assert.deepEqual(memory.shadowed.map((p) => p.id), ['shared']);
  skill.clear();
  assert.equal(skill.activeId, undefined);
  assert.equal(memory.activeId, 'memory-b');
  assert.deepEqual(memory.shadowed.map((p) => p.id), ['shared']);
  const entries = audit.list();
  assert.ok(entries.every((entry) => entry.slotId === 'engram.memory' || entry.slotId === 'engram.skill'));
  assert.ok(entries.every((entry, index) => entry.seq === index + 1));
  assert.equal(entries.filter((entry) => entry.slotId === 'engram.memory' && entry.type === 'capability.switched').length, 1);
  assert.equal(entries.filter((entry) => entry.slotId === 'engram.skill' && entry.type === 'capability.switched').length, 0);
  const listed = registry.listSlots();
  assert.deepEqual(listed.map((slot) => slot.id), ['engram.memory', 'engram.skill']);
  assert.equal(listed[0], memory);
  listed.length = 0;
  assert.equal(registry.listSlots().length, 2);
  assert.equal(registry.getSlot('engram.memory'), memory);
  assertKernelError(() => registry.defineSlot({ id: 'engram.memory', contract: { id: 'multi.contract', version: '9.0.0' } }),
    'CAPABILITY_DUPLICATE_SLOT');
  assert.equal(registry.getSlot('engram.memory'), memory);
  assert.deepEqual(memory.shadowed.find((p) => p.id === 'shared').value, 'm-a');
});

test('one owner context unloads providers in several slots independently', () => {
  const cleanups = [];
  const owner = { effect(fn) { const cleanup = fn(); cleanups.push(cleanup); return cleanup; } };
  const registry = new CapabilityRegistry({ audit: new AuditLog() });
  const contract = { id: 'owner.contract', version: '1.0.0' };
  const first = registry.defineSlot({ id: 'slot.first', contract });
  const second = registry.defineSlot({ id: 'slot.second', contract });
  const a1 = first.offer({ id: 'a1', contract, value: 1 }, owner);
  const a2 = first.offer({ id: 'a2', contract, value: 2 }, owner);
  const b1 = second.offer({ id: 'b1', contract, value: 3 }, owner);
  const b2 = second.offer({ id: 'b2', contract, value: 4 }, owner);
  assert.equal(cleanups.length, 4);
  first.switchTo('a2');
  second.switchTo('b2');
  assert.equal(first.activeId, 'a2');
  assert.equal(second.activeId, 'b2');
  for (const cleanup of cleanups) cleanup();
  assert.equal(first.activeId, undefined);
  assert.equal(second.activeId, undefined);
  assert.deepEqual(first.shadowed, []);
  assert.deepEqual(second.shadowed, []);
  assert.equal(a1.release(), false);
  assert.equal(a2.release(), false);
  assert.equal(b1.release(), false);
  assert.equal(b2.release(), false);
  for (const cleanup of cleanups) cleanup();
  assert.equal(first.active, undefined);
  assert.equal(second.active, undefined);
});

test('separate registries and kernels do not share slots or audit logs', () => {
  const auditA = new AuditLog();
  const auditB = new AuditLog();
  const registryA = new CapabilityRegistry({ audit: auditA });
  const registryB = new CapabilityRegistry({ audit: auditB });
  const contract = { id: 'iso.contract', version: '1.0.0' };
  const slotA = registryA.defineSlot({ id: 'iso.slot', contract });
  const slotB = registryB.defineSlot({ id: 'iso.slot', contract });
  assert.notEqual(slotA, slotB);
  const leaseA = slotA.offer({ id: 'p', contract, value: 'A' });
  assert.equal(slotA.activeId, 'p');
  assert.equal(slotB.activeId, undefined);
  assert.equal(slotB.has('p'), false);
  slotB.offer({ id: 'p', contract, value: 'B' });
  assert.equal(slotA.active.value, 'A');
  assert.equal(slotB.active.value, 'B');
  leaseA.release();
  assert.equal(slotA.activeId, undefined);
  assert.equal(slotB.activeId, 'p');
  assert.ok(auditA.list().every((entry) => entry.slotId === 'iso.slot'));
  assert.equal(auditA.list().filter((entry) => entry.type === 'capability.offered').length, 1);
  assert.equal(auditB.list().filter((entry) => entry.type === 'capability.offered').length, 1);
  assert.ok(auditA.list().length > auditB.list().length);
  assert.ok(auditB.list().every((entry) => entry.slotId === 'iso.slot'));
  assert.equal(registryA.getSlot('missing'), undefined);
});

test('offered providers snapshot contract and metadata and expose only frozen views', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const definition = { id: 'snap.slot', contract: { id: 'snap.contract', version: '2.0.0' } };
  const slot = registry.defineSlot(definition);
  definition.contract.version = '9.9.9';
  definition.contract.id = 'evil';
  assert.deepEqual(slot.contract, { id: 'snap.contract', version: '2.0.0' });
  assert.ok(Object.isFrozen(slot.contract));
  const implementation = { handle() { return 'ok'; } };
  const metadata = { label: 'first' };
  const input = { id: 'one', contract: { id: 'snap.contract', version: '2.0.0' }, value: implementation, metadata };
  const lease = slot.offer(input);
  assert.ok(Object.isFrozen(lease));
  assert.equal(lease.id, 'one');
  assert.equal(lease.slotId, 'snap.slot');
  input.id = 'renamed';
  input.contract.version = '9.9.9';
  input.contract.id = 'evil';
  metadata.label = 'changed';
  metadata.extra = true;
  const active = slot.active;
  assert.equal(slot.has('one'), true);
  assert.equal(slot.has('renamed'), false);
  assert.equal(active.id, 'one');
  assert.deepEqual(active.contract, { id: 'snap.contract', version: '2.0.0' });
  assert.notEqual(active.contract, input.contract);
  assert.deepEqual(active.metadata, { label: 'first' });
  assert.notEqual(active.metadata, metadata);
  assert.equal(active.value, implementation);
  assert.ok(Object.isFrozen(active));
  assert.ok(Object.isFrozen(active.contract));
  assert.ok(Object.isFrozen(active.metadata));
  assert.throws(() => { active.id = 'x'; }, TypeError);
  assert.throws(() => { active.contract.version = '9.9.9'; }, TypeError);
  assert.throws(() => { active.metadata.label = 'x'; }, TypeError);
  assert.notEqual(slot.active, slot.active);
  assert.deepEqual(slot.active, slot.active);
  slot.offer({ id: 'two', contract: { id: 'snap.contract', version: '2.0.0' }, value: 'plain' });
  assert.equal('metadata' in slot.shadowed[0], false);
  assert.ok(Object.isFrozen(slot.shadowed[0]));
  assert.ok(Object.isFrozen(slot.shadowed[0].contract));
  assert.throws(() => { slot.shadowed[0].id = 'x'; }, TypeError);
  const view = slot.shadowed;
  view.length = 0;
  assert.equal(slot.shadowed.length, 1);
  assert.equal(lease.release(), true);
  assert.equal(lease.release(), false);
});

test('malformed provider offers are rejected atomically before any state change', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const slot = registry.defineSlot({ id: 'invalid.slot', contract: capability('1.0.0', 'invalid.contract') });
  for (const bad of [null, undefined, 0, 7, 'provider', true, false, [], {}, () => ({})]) {
    assertKernelError(() => slot.offer(bad), 'CAPABILITY_INVALID');
  }
  for (const id of ['', '   ', '\t\n', 0, 1, null, undefined, {}, [], new String('wrapped')]) {
    assertKernelError(() => slot.offer({ id, contract: capability('1.0.0', 'invalid.contract'), value: 1 }), 'CAPABILITY_INVALID');
  }
  assert.equal(slot.active, undefined);
  assert.deepEqual(slot.shadowed, []);
  assert.equal(audit.list().filter((entry) => entry.type === 'capability.offered').length, 0);
  assertKernelError(() => slot.switchTo('missing'), 'CAPABILITY_UNKNOWN_PROVIDER');
  assertKernelError(() => slot.switchTo(undefined), 'CAPABILITY_UNKNOWN_PROVIDER');
  assert.equal(slot.release('missing'), false);
  assert.equal(slot.active, undefined);
  assert.equal(slot.has(''), false);
  const ok = slot.offer({ id: 'valid', contract: capability('1.0.0', 'invalid.contract'), value: 1 });
  assert.equal(slot.activeId, 'valid');
  assert.equal(slot.shadowed.length, 0);
  assert.equal(ok.id, 'valid');
});

test('defineSlot rejects malformed ids and contract versions without registering', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const invalid = [
    null, undefined, 'slot', 42, [], {},
    { id: '' }, { id: '  ' }, { id: 5 }, { id: null },
    { id: 's' },
    { id: 's', contract: null }, { id: 's', contract: 'c@1.0.0' }, { id: 's', contract: [] },
    { id: 's', contract: {} }, { id: 's', contract: { id: '' } }, { id: 's', contract: { id: '   ' } },
    { id: 's', contract: { id: 5 } }, { id: 's', contract: { id: 'c' } },
    { id: 's', contract: { id: 'c', version: '1.2' } },
    { id: 's', contract: { id: 'c', version: '1.2.3.4' } },
    { id: 's', contract: { id: 'c', version: '01.2.3' } },
    { id: 's', contract: { id: 'c', version: '1.2.3-rc.1' } },
    { id: 's', contract: { id: 'c', version: 'v1.2.3' } },
    { id: 's', contract: { id: 'c', version: 123 } },
    { id: 's', contract: { id: 'c', version: null } },
  ];
  for (const input of invalid) assertKernelError(() => registry.defineSlot(input), 'CAPABILITY_INVALID');
  assert.equal(registry.listSlots().length, 0);
  assert.equal(audit.list().filter((entry) => entry.type === 'capability.slot_defined').length, 0);
  const good = registry.defineSlot({ id: 's', contract: { id: 'c', version: '1.0.0' } });
  assert.equal(registry.getSlot('s'), good);
  assertKernelError(() => registry.defineSlot({ id: 's', contract: { id: 'c', version: '2.0.0' } }),
    'CAPABILITY_DUPLICATE_SLOT');
  assert.deepEqual(good.contract, { id: 'c', version: '1.0.0' });
  assert.equal(registry.listSlots().length, 1);
  const listed = registry.listSlots();
  listed.length = 0;
  assert.equal(registry.listSlots().length, 1);
  assert.equal(good.id, 's');
});

test('invalid owners and throwing owner.effect roll the offer back completely', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const slot = registry.defineSlot({ id: 'owner.slot', contract: capability('1.0.0') });
  slot.offer(provider('alpha', '1.0.0'));
  const snapshot = () => ({ activeId: slot.activeId, shadowed: slot.shadowed.map((p) => p.id) });
  const before = snapshot();
  for (const owner of [null, 0, '', {}, { effect: 'not-a-function' }, { effect: null }, 42, 'ctx', []]) {
    assertKernelError(() => slot.offer(provider('beta', '1.0.0'), owner), 'CAPABILITY_INVALID_OWNER');
    assert.equal(slot.has('beta'), false);
    assert.deepEqual(snapshot(), before);
  }
  const owner = makeOwner();
  const beta = slot.offer(provider('beta', '1.0.0'), owner.ctx);
  assert.equal(owner.entries.length, 1);
  assert.equal(slot.activeId, 'alpha');
  assert.deepEqual(slot.shadowed.map((p) => p.id), ['beta']);
  owner.entries[0].cleanup();
  assert.equal(slot.has('beta'), false);
  assert.equal(slot.activeId, 'alpha');
  assert.equal(beta.release(), false);
  // throwing owner.effect propagates and must not leave the provider registered
  assert.throws(() => slot.offer(provider('boom', '1.0.0'), { effect() { throw new Error('effect-boom'); } }),
    /effect-boom/);
  assert.equal(slot.has('boom'), false);
  assert.deepEqual(snapshot(), before);
  // same on an empty slot: failed first offer must not become active
  const empty = registry.defineSlot({ id: 'owner.empty', contract: capability('1.0.0') });
  assertKernelError(() => empty.offer(provider('first', '1.0.0'), {}), 'CAPABILITY_INVALID_OWNER');
  assert.equal(empty.active, undefined);
  assert.equal(empty.has('first'), false);
  assert.throws(() => empty.offer(provider('first', '1.0.0'), { effect() { throw new Error('first-boom'); } }),
    /first-boom/);
  assert.equal(empty.active, undefined);
  assert.equal(empty.has('first'), false);
  // the rejected ids are reusable once a valid owner is supplied
  const retry = empty.offer(provider('first', '1.0.0'), makeOwner().ctx);
  assert.equal(empty.activeId, 'first');
  assert.equal(retry.release(), true);
  assert.equal(empty.active, undefined);
});

test('slot version boundary: same major, not lower; minor bump resets patch', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const slot = registry.defineSlot({ id: 'version.slot', contract: capability('1.2.9', 'version.contract') });
  const attempts = [
    ['ok-1.2.9', '1.2.9', true],
    ['ok-1.2.10', '1.2.10', true],
    ['ok-1.3.0', '1.3.0', true],
    ['bad-1.2.8', '1.2.8', false],
    ['bad-1.1.99', '1.1.99', false],
    ['bad-2.0.0', '2.0.0', false],
    ['bad-1.2', '1.2', false],
    ['bad-1.2.9-rc.1', '1.2.9-rc.1', false],
    ['bad-01.2.9', '01.2.9', false],
    ['bad-1.2.9-space', '1.2.9 ', false],
    ['bad-null', null, false],
    ['bad-number', 123, false],
  ];
  const accepted = [];
  let rejectedCount = 0;
  for (const [id, version, ok] of attempts) {
    const input = { id, contract: { id: 'version.contract', version }, value: id };
    if (ok) {
      const lease = slot.offer(input);
      accepted.push(id);
      assert.equal(lease.id, id);
    } else {
      assertKernelError(() => slot.offer(input), 'CAPABILITY_CONTRACT_MISMATCH');
      rejectedCount += 1;
      assert.equal(slot.has(id), false);
    }
  }
  assert.deepEqual(accepted, ['ok-1.2.9', 'ok-1.2.10', 'ok-1.3.0']);
  assert.equal(slot.activeId, 'ok-1.2.9');
  assert.deepEqual(slot.shadowed.map((p) => p.id), accepted.slice(1));
  const rejected = audit.list().filter((entry) => entry.type === 'capability.rejected');
  assert.equal(rejected.length, rejectedCount);
  assert.ok(rejected.every((entry) => entry.slotId === 'version.slot' && entry.reason === 'contract-version-mismatch'));
  // rejection must not burn the id: the same id can be offered later with a compatible version
  slot.offer({ id: 'bad-1.2.8', contract: { id: 'version.contract', version: '1.3.0' }, value: 'recovered' });
  assert.equal(slot.has('bad-1.2.8'), true);
  // the documented rule applies to major 0 as well
  const zero = registry.defineSlot({ id: 'zero.slot', contract: { id: 'zero.contract', version: '0.1.0' } });
  zero.offer({ id: 'zero', contract: { id: 'zero.contract', version: '0.2.0' }, value: 0 });
  assert.equal(zero.activeId, 'zero');
  assertKernelError(() => zero.offer({ id: 'zero-major', contract: { id: 'zero.contract', version: '1.0.0' }, value: 0 }),
    'CAPABILITY_CONTRACT_MISMATCH');
});

test('slot contract id checks reject missing or non-object contracts and audit the reason', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const slot = registry.defineSlot({ id: 'contract.slot', contract: capability('1.0.0') });
  slot.offer(provider('alpha', '1.0.0'));
  const badContracts = [
    { id: 'other.contract', version: '1.0.0' },
    { id: '', version: '1.0.0' },
    { id: 'adv.contract ', version: '1.0.0' },
    { id: 'ADV.CONTRACT', version: '1.0.0' },
    null, undefined, 'adv.contract@1.0.0', 7, [], {},
  ];
  let count = 0;
  for (const contract of badContracts) {
    const id = `bad-${count}`;
    const before = audit.size;
    assertKernelError(() => slot.offer({ id, contract, value: 1 }), 'CAPABILITY_CONTRACT_MISMATCH');
    const tail = audit.list().slice(before);
    assert.deepEqual(tail.map((entry) => entry.type), ['capability.rejected']);
    assert.equal(tail[0].providerId, id);
    assert.equal(tail[0].slotId, 'contract.slot');
    assert.equal(tail[0].reason, 'contract-mismatch');
    assert.equal(slot.has(id), false);
    count += 1;
  }
  assert.equal(slot.activeId, 'alpha');
  assert.equal(slot.shadowed.length, 0);
  const accepted = slot.offer(provider('beta', '1.0.0'));
  assert.equal(accepted.id, 'beta');
  assert.equal(slot.shadowed.length, 1);
});
test('active release falls back to the latest offer regardless of switch history', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const slot = registry.defineSlot({ id: 'fallback.slot', contract: capability('1.0.0') });
  const a = slot.offer(provider('a', '1.0.0'));
  const b = slot.offer(provider('b', '1.0.0'));
  const c = slot.offer(provider('c', '1.0.0'));
  assert.equal(slot.switchTo('c'), true);
  assert.equal(slot.switchTo('b'), true);
  assert.equal(slot.switchTo('a'), true);
  let before = audit.size;
  assert.equal(c.release(), true);
  assert.equal(slot.activeId, 'a');
  let tail = audit.list().slice(before);
  assert.deepEqual(tail.map((entry) => entry.type), ['capability.released']);
  assert.equal(tail[0].wasActive, false);
  before = audit.size;
  assert.equal(a.release(), true);
  assert.equal(slot.activeId, 'b');
  tail = audit.list().slice(before);
  assert.deepEqual(tail.map((entry) => entry.type), ['capability.released', 'capability.activated']);
  assert.equal(tail[0].wasActive, true);
  assert.equal(tail[1].providerId, 'b');
  assert.equal(tail[1].reason, 'fallback');
  before = audit.size;
  assert.equal(b.release(), true);
  assert.equal(slot.active, undefined);
  assert.deepEqual(slot.shadowed, []);
  tail = audit.list().slice(before);
  assert.deepEqual(tail.map((entry) => entry.type), ['capability.released']);
  assert.equal(tail[0].wasActive, true);
  assert.equal(b.release(), false);
  assert.equal(audit.size, before + 1);
});

test('clear releases every provider, ends empty, is idempotent, and the slot can be reused', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const slot = registry.defineSlot({ id: 'clear.slot', contract: capability('1.0.0') });
  slot.offer(provider('a', '1.0.0'));
  slot.offer(provider('b', '1.0.0'));
  slot.offer(provider('c', '1.0.0'));
  let before = audit.size;
  assert.equal(slot.release('never-offered'), false);
  assert.equal(audit.size, before);
  before = audit.size;
  slot.clear();
  assert.equal(slot.active, undefined);
  assert.equal(slot.activeId, undefined);
  assert.deepEqual(slot.shadowed, []);
  for (const id of ['a', 'b', 'c']) assert.equal(slot.has(id), false);
  const tail = audit.list().slice(before);
  assert.deepEqual(tail.filter((entry) => entry.type === 'capability.released').map((entry) => entry.providerId).sort(),
    ['a', 'b', 'c']);
  assert.equal(tail.filter((entry) => entry.type === 'capability.activated').length, 1);
  assert.equal(tail.filter((entry) => entry.type === 'capability.activated')[0].providerId, 'c');
  const afterClear = audit.size;
  slot.clear();
  assert.equal(audit.size, afterClear);
  assert.equal(slot.active, undefined);
  const lease = slot.offer(provider('d', '1.0.0'));
  assert.equal(slot.activeId, 'd');
  assert.equal(lease.release(), true);
  assert.equal(slot.active, undefined);
  assert.deepEqual(slot.shadowed, []);
});

test('parseVersion accepts only canonical numeric triples and rejects near misses', () => {
  assert.deepEqual(parseVersion('0.0.0'), { major: 0, minor: 0, patch: 0 });
  assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3 });
  assert.deepEqual(parseVersion('10.20.30'), { major: 10, minor: 20, patch: 30 });
  for (const bad of ['', ' ', '1', '1.2', '1.2.3.4', ' 1.2.3', '1.2.3 ', '1.2.3\n', '1.2.3\t',
    'v1.2.3', 'V1.2.3', '01.2.3', '1.02.3', '1.2.03', '1.2.-1', '+1.2.3', '1.2.3-rc.1',
    '1.2.3+build.5', '1.2.x', '1,2,3', '1.2.3.0']) {
    assert.equal(parseVersion(bad), null, `should reject ${JSON.stringify(bad)}`);
  }
  for (const bad of [undefined, null, 123, 1.23, true, {}, ['1.2.3'], new String('1.2.3'), { toString: () => '1.2.3' }]) {
    assert.equal(parseVersion(bad), null, `should reject non-string ${String(bad)}`);
  }
  const first = parseVersion('1.2.3');
  first.major = 99;
  assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3 });
});

test('isVersionCompatible truth table covers patch, minor and major boundaries', () => {
  const rows = [
    ['1.2.3', '1.2.3', true],
    ['1.2.3', '1.2.4', true],
    ['1.2.3', '1.2.99', true],
    ['1.2.3', '1.2.2', false],
    ['1.2.3', '1.3.0', true],
    ['1.2.9', '1.3.0', true],
    ['1.3.0', '1.2.9', false],
    ['1.10.0', '1.9.0', false],
    ['1.9.0', '1.10.0', true],
    ['1.2.3', '2.0.0', false],
    ['2.0.0', '2.0.0', true],
    ['0.1.0', '0.2.0', true],
    ['0.1.0', '1.0.0', false],
    ['0.0.0', '0.0.1', true],
    ['10.0.0', '10.0.0', true],
  ];
  for (const [required, offered, expected] of rows) {
    assert.equal(isVersionCompatible(required, offered), expected, `${required} <- ${offered}`);
  }
  for (const bad of [undefined, null, 1.2, '1.2', 'v1.2.3', '1.2.3-rc.1', '01.2.3', '', {}]) {
    assert.equal(isVersionCompatible('1.2.3', bad), false, `offered ${String(bad)}`);
  }
  for (const bad of [undefined, null, 1.2, '1.2', 'v1.2.3', '1.2.3-rc.1']) {
    assert.equal(isVersionCompatible(bad, '1.2.3'), false, `required ${String(bad)}`);
  }
});

test('ContractRegistry validates atomically, snapshots its input and exposes frozen entries', () => {
  const registry = new ContractRegistry();
  for (const bad of [null, undefined, 'x', 42, [], {}, { id: '' }, { id: '   ' }, { id: 5 }, { id: 'c' },
    { id: 'c', version: '1.2' }, { id: 'c', version: '01.2.3' }, { id: 'c', version: '1.2.3-beta' },
    { id: 'c', version: 123 }, { id: 'c', version: '1.2.3', description: 5 },
    { id: 'c', version: '1.2.3', description: null }]) {
    assertKernelError(() => registry.define(bad), 'CONTRACT_INVALID');
  }
  assert.equal(registry.size, 0);
  assert.deepEqual(registry.list(), []);
  const input = { id: 'adv.contract', version: '4.5.6', description: 'adversarial' };
  const contract = registry.define(input);
  input.id = 'mutated';
  input.version = '9.9.9';
  input.description = 'changed';
  assert.deepEqual(contract, { id: 'adv.contract', version: '4.5.6', description: 'adversarial' });
  assert.notEqual(contract, input);
  assert.equal(registry.get('adv.contract'), contract);
  assert.equal(registry.has('adv.contract'), true);
  assert.ok(Object.isFrozen(contract));
  assert.throws(() => { contract.version = '9.9.9'; }, TypeError);
  assert.throws(() => { contract.extra = true; }, TypeError);
  const listed = registry.list();
  assert.equal(listed[0], contract);
  listed.length = 0;
  listed.push({ id: 'fake', version: '0.0.0' });
  assert.equal(registry.size, 1);
  assert.deepEqual(registry.list().map((entry) => entry.id), ['adv.contract']);
  const bare = registry.define({ id: 'adv.bare', version: '1.0.0' });
  assert.deepEqual(bare, { id: 'adv.bare', version: '1.0.0' });
  assert.equal('description' in bare, false);
  assert.equal(registry.get('adv.missing'), undefined);
  assert.equal(registry.has('adv.missing'), false);
  assertKernelError(() => registry.define({ id: 'adv.contract', version: '5.0.0' }), 'CONTRACT_DUPLICATE');
  assert.equal(registry.get('adv.contract'), contract);
  assert.equal(registry.size, 2);
  assert.deepEqual(registry.list().map((entry) => entry.id), ['adv.contract', 'adv.bare']);
});

test('validateSwitchEntry non-object matrix and all-fields-at-once reporting', () => {
  for (const bad of [null, undefined, 0, 1, true, 'entry', [], [switchEntry()], () => switchEntry()]) {
    assert.deepEqual(validateSwitchEntry(bad), ['entry must be an object']);
  }
  const empty = validateSwitchEntry({});
  assert.equal(empty.length, 5);
  for (const fragment of ['id', 'title', 'owner', 'default', 'effect']) {
    assert.ok(empty.some((issue) => issue.includes(fragment)), `empty entry should report ${fragment}`);
  }
  const table = [
    [{ id: 'Bad id' }, 'id'], [{ id: '' }, 'id'], [{ id: 5 }, 'id'], [{ id: 'A.b' }, 'id'],
    [{ title: '' }, 'title'], [{ title: '   ' }, 'title'], [{ title: '\t\n' }, 'title'], [{ title: 7 }, 'title'],
    [{ owner: '' }, 'owner'], [{ owner: ' \t ' }, 'owner'], [{ owner: null }, 'owner'], [{ owner: [] }, 'owner'],
    [{ default: undefined }, 'default'], [{ default: 'false' }, 'default'], [{ default: 0 }, 'default'],
    [{ default: null }, 'default'],
    [{ effect: undefined }, 'effect'], [{ effect: null }, 'effect'], [{ effect: [] }, 'effect'],
    [{ effect: 'x' }, 'effect'],
    [{ effect: {} }, 'effect.frontend'], [{ effect: {} }, 'effect.backend'],
    [{ effect: { frontend: 'f' } }, 'effect.backend'],
    [{ effect: { backend: 'b' } }, 'effect.frontend'],
    [{ effect: { frontend: ' ', backend: 'b' } }, 'effect.frontend'],
    [{ effect: { frontend: 'f', backend: 1 } }, 'effect.backend'],
  ];
  for (const [patch, fragment] of table) {
    const issues = validateSwitchEntry(switchEntry(patch));
    assert.ok(issues.length >= 1, `expected issues for ${JSON.stringify(patch)}`);
    assert.ok(issues.some((issue) => issue.includes(fragment)), `${JSON.stringify(patch)} -> ${JSON.stringify(issues)}`);
  }
  const many = validateSwitchEntry({ id: 'Bad id', title: '', owner: 'ok', default: 'no', effect: { frontend: '', backend: 'b' } });
  assert.equal(many.length, 4);
  const valid = switchEntry();
  const snapshot = JSON.stringify(valid);
  assert.deepEqual(validateSwitchEntry(valid), []);
  assert.equal(JSON.stringify(valid), snapshot);
  assert.deepEqual(validateSwitchEntry(switchEntry({ default: true })), []);
  assert.deepEqual(validateSwitchEntry(switchEntry({ dependsOn: [] })), []);
  assert.deepEqual(validateSwitchEntry(switchEntry({ dependsOn: ['adv.switch'] })), []);
});

test('switch ids follow the documented pattern and the schema regex agrees', () => {
  const valid = ['a', 'a0', 'a-b', 'a.b', 'memory.inject', 'a1.b2-c3', 'a.b.c', 'z9-z', 'x-0.y-1'];
  const invalid = ['', 'A', '1a', 'a_', '-a', '.a', 'a.', 'a..b', 'a--b', 'a-.b', 'a.-b', 'a b', ' a', 'a ',
    'a\n', 'a\t', 'a\u00e4', 'a/b', 'a:b', 'a+b', 'a@b'];
  const schemaPattern = new RegExp(FEATURE_SWITCH_SCHEMA.properties.id.pattern);
  for (const id of valid) {
    assert.deepEqual(validateSwitchEntry(switchEntry({ id })), [], `valid ${JSON.stringify(id)}`);
    assert.equal(schemaPattern.test(id), true, `schema accepts ${JSON.stringify(id)}`);
  }
  for (const id of invalid) {
    assert.ok(validateSwitchEntry(switchEntry({ id })).some((issue) => issue.includes('id must match')),
      `invalid ${JSON.stringify(id)}`);
    assert.equal(schemaPattern.test(id), false, `schema rejects ${JSON.stringify(id)}`);
  }
});

test('dependsOn matrix rejects non-arrays, blanks, non-strings and duplicates', () => {
  const table = [
    ['adv.switch', 'dependsOn must be an array'],
    [null, 'dependsOn must be an array'],
    [42, 'dependsOn must be an array'],
    [true, 'dependsOn must be an array'],
    [new Set(['adv.switch']), 'dependsOn must be an array'],
    [[1], 'dependsOn must contain non-empty strings'],
    [[''], 'dependsOn must contain non-empty strings'],
    [['   '], 'dependsOn must contain non-empty strings'],
    [[null], 'dependsOn must contain non-empty strings'],
    [[undefined], 'dependsOn must contain non-empty strings'],
    [[{}], 'dependsOn must contain non-empty strings'],
    [['adv.switch', 'adv.switch'], 'dependsOn must not contain duplicates'],
    [['a', 'b', 'a'], 'dependsOn must not contain duplicates'],
  ];
  for (const [deps, fragment] of table) {
    const issues = validateSwitchEntry(switchEntry({ dependsOn: deps }));
    assert.ok(issues.some((issue) => issue.includes(fragment)),
      `${JSON.stringify(deps)} -> ${JSON.stringify(issues)}`);
  }
  assert.deepEqual(validateSwitchEntry(switchEntry({ dependsOn: ['a', 'b'] })), []);
  assert.deepEqual(validateSwitchEntry(switchEntry({ dependsOn: [] })), []);
});

test('FeatureSwitchManifest enforces dependency order, duplicates and atomic registration', () => {
  const manifest = new FeatureSwitchManifest();
  const root = manifest.register(switchEntry({ id: 'adv.root', title: 'Root' }));
  assert.deepEqual(root.dependsOn, []);
  assertKernelError(() => manifest.register(switchEntry({ id: 'adv.child', dependsOn: ['adv.missing'] })),
    'FEATURE_SWITCH_UNKNOWN_DEPENDENCY');
  assert.equal(manifest.has('adv.child'), false);
  assert.equal(manifest.size, 1);
  assertKernelError(() => manifest.register(switchEntry({ id: 'adv.self', dependsOn: ['adv.self'] })),
    'FEATURE_SWITCH_UNKNOWN_DEPENDENCY');
  assertKernelError(() => manifest.register(switchEntry({ id: 'adv.self', dependsOn: ['adv.root', 'adv.self'] })),
    'FEATURE_SWITCH_UNKNOWN_DEPENDENCY');
  assert.equal(manifest.has('adv.self'), false);
  assertKernelError(() => manifest.register(switchEntry({ id: 'adv.join', dependsOn: ['adv.root', 'adv.left'] })),
    'FEATURE_SWITCH_UNKNOWN_DEPENDENCY');
  assert.equal(manifest.has('adv.join'), false);
  assert.equal(manifest.size, 1);
  manifest.register(switchEntry({ id: 'adv.left', dependsOn: ['adv.root'] }));
  const join = manifest.register(switchEntry({ id: 'adv.join', dependsOn: ['adv.root', 'adv.left'] }));
  assert.deepEqual(join.dependsOn, ['adv.root', 'adv.left']);
  const storedRoot = manifest.get('adv.root');
  assertKernelError(() => manifest.register(switchEntry({ id: 'adv.root', title: 'Changed' })),
    'FEATURE_SWITCH_DUPLICATE');
  assert.equal(manifest.get('adv.root'), storedRoot);
  assert.equal(storedRoot.title, 'Root');
  assertKernelError(() => manifest.register(switchEntry({ id: 'adv.root', default: 'no' })),
    'FEATURE_SWITCH_INVALID');
  assert.equal(manifest.size, 3);
  assert.deepEqual(manifest.list().map((entry) => entry.id), ['adv.root', 'adv.left', 'adv.join']);
  const listed = manifest.list();
  listed.length = 0;
  assert.equal(manifest.list().length, 3);
  assert.equal(manifest.get('adv.join'), join);
  assert.equal(manifest.get('adv.missing'), undefined);
  assert.equal(manifest.has('adv.missing'), false);
});

test('registered switch entries are frozen snapshots, unaffected by input mutation', () => {
  const manifest = new FeatureSwitchManifest();
  manifest.register(switchEntry({ id: 'adv.parent' }));
  const effect = { frontend: 'controls.adv.child', backend: 'gate.adv.child' };
  const deps = ['adv.parent'];
  const input = switchEntry({ id: 'adv.child', effect, dependsOn: deps });
  const registered = manifest.register(input);
  input.title = 'Mutated';
  input.default = true;
  input.owner = 'attacker';
  effect.frontend = 'controls.evil';
  effect.backend = 'gate.evil';
  deps.push('adv.parent');
  assert.equal(registered.title, 'Adversarial switch');
  assert.equal(registered.default, false);
  assert.equal(registered.owner, 'governance');
  assert.deepEqual(registered.effect, { frontend: 'controls.adv.child', backend: 'gate.adv.child' });
  assert.deepEqual(registered.dependsOn, ['adv.parent']);
  assert.notEqual(registered.effect, effect);
  assert.notEqual(registered.dependsOn, deps);
  for (const part of [registered, registered.effect, registered.dependsOn, manifest.get('adv.parent').dependsOn]) {
    assert.ok(Object.isFrozen(part));
  }
  assert.throws(() => { registered.title = 'x'; }, TypeError);
  assert.throws(() => { registered.effect.frontend = 'x'; }, TypeError);
  assert.throws(() => { registered.dependsOn.push('adv.parent'); }, TypeError);
  assert.ok(Object.isFrozen(manifest.list()[1]));
  const a = manifest.register(switchEntry({ id: 'adv.plain-a' }));
  const b = manifest.register(switchEntry({ id: 'adv.plain-b' }));
  assert.deepEqual(a.dependsOn, []);
  assert.ok(Object.isFrozen(a.dependsOn));
  assert.notEqual(a.dependsOn, b.dependsOn);
  assert.ok(Object.isFrozen(FEATURE_SWITCH_REQUIRED_FIELDS));
  assert.throws(() => { FEATURE_SWITCH_REQUIRED_FIELDS.push('extra'); }, TypeError);
  assert.equal(FEATURE_SWITCH_SCHEMA.required, FEATURE_SWITCH_REQUIRED_FIELDS);
  assert.equal(FEATURE_SWITCH_SCHEMA.properties.effect.required.length, 2);
});

test('AuditLog seq is strictly monotonic and reserved fields cannot be forged by detail', () => {
  const log = new AuditLog();
  assert.equal(log.size, 0);
  assert.deepEqual(log.list(), []);
  const payload = JSON.parse('{"seq":999,"type":"forged","at":"1999-01-01T00:00:00.000Z","__proto__":{"polluted":true}}');
  const first = log.append('audit.first', payload);
  assert.equal(first.seq, 1);
  assert.equal(first.type, 'audit.first');
  assert.notEqual(first.at, '1999-01-01T00:00:00.000Z');
  assert.ok(!Number.isNaN(Date.parse(first.at)));
  assert.ok(Object.isFrozen(first));
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(first), Object.prototype);
  const second = log.append('audit.second', { providerId: 'p', count: 2 });
  const third = log.append('audit.third');
  assert.deepEqual([first.seq, second.seq, third.seq], [1, 2, 3]);
  assert.equal(second.providerId, 'p');
  assert.equal(second.count, 2);
  assert.deepEqual(Object.keys(third).sort(), ['at', 'seq', 'type']);
  const listed = log.list();
  assert.equal(listed.length, 3);
  assert.ok(listed.every((entry, index) => entry.seq === index + 1));
  listed[0].type = 'tampered';
  listed[0].seq = 42;
  listed.push({ seq: 4, type: 'fake' });
  assert.equal(log.size, 3);
  assert.equal(log.list()[0].type, 'audit.first');
  assert.equal(log.list()[0].seq, 1);
  assert.equal(log.list().length, 3);
  assert.notEqual(first, log.list()[0]);
});

test('AuditLog clear is counted, never rewinds seq, and bad types do not consume a seq', () => {
  const log = new AuditLog();
  assert.equal(log.clear(), 0);
  log.append('a');
  log.append('b');
  log.append('c');
  assert.equal(log.clear(), 3);
  assert.equal(log.size, 0);
  assert.deepEqual(log.list(), []);
  assert.equal(log.append('d').seq, 4);
  assert.equal(log.clear(), 1);
  assert.equal(log.clear(), 0);
  const last = log.append('e');
  assert.equal(last.seq, 5);
  const sizeBefore = log.size;
  for (const bad of ['', null, undefined, 0, 42, {}, [], Symbol('t'), () => 'x']) {
    assert.throws(() => log.append(bad), TypeError);
  }
  assert.equal(log.size, sizeBefore);
  assert.equal(log.list().at(-1).seq, 5);
  assert.equal(log.append('after-invalid').seq, 6);
});

// ---------------------------------------------------------------------------
// Fixed regressions: each test pinned a defect confirmed on ffb428b. They are
// green now and guard against reintroduction.
// ---------------------------------------------------------------------------

test('[REGRESSION] validateSwitchEntry rejects sparse dependsOn holes as invalid', () => {
  const sparse = new Array(2);
  sparse[0] = 'adv.parent';
  const issues = validateSwitchEntry(switchEntry({ id: 'adv.sparse', dependsOn: sparse }));
  assert.ok(issues.some((issue) => issue.includes('dependsOn')),
    `sparse hole is not a non-empty string, expected dependsOn issue, got ${JSON.stringify(issues)}`);
  const manifest = new FeatureSwitchManifest();
  manifest.register(switchEntry({ id: 'adv.parent' }));
  // Previously the manifest rejected this as UNKNOWN_DEPENDENCY for `undefined`; it must be FEATURE_SWITCH_INVALID.
  assert.throws(() => manifest.register(switchEntry({ id: 'adv.sparse', dependsOn: sparse })),
    (error) => error.code === 'FEATURE_SWITCH_INVALID');
});

test('[REGRESSION] capability rejection audit snapshots the caller contract', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const slot = registry.defineSlot({ id: 'reverse.slot', contract: capability('1.0.0') });
  const badContract = { id: 'other.contract', version: '1.0.0' };
  assertKernelError(() => slot.offer({ id: 'bad', contract: badContract, value: 1 }), 'CAPABILITY_CONTRACT_MISMATCH');
  badContract.version = '9.9.9';
  const rejected = audit.list().find((entry) => entry.type === 'capability.rejected');
  assert.deepEqual(rejected.contract, { id: 'other.contract', version: '1.0.0' });
  // same defect on the version-mismatch branch
  const mismatch = { id: ADV_CONTRACT_ID, version: '0.0.1' };
  assertKernelError(() => slot.offer({ id: 'old', contract: mismatch, value: 1 }), 'CAPABILITY_CONTRACT_MISMATCH');
  mismatch.version = '9.9.9';
  const last = audit.list().at(-1);
  assert.equal(last.type, 'capability.rejected');
  assert.equal(last.contract.version, '0.0.1');
});

test('[REGRESSION] appended audit detail is isolated from caller mutation', () => {
  const log = new AuditLog();
  const detail = { context: { providerId: 'p' } };
  log.append('audit.x', detail);
  detail.context.providerId = 'mutated';
  assert.deepEqual(log.list()[0].context, { providerId: 'p' });
});

test('[REGRESSION] audit list() copies cannot mutate stored nested detail', () => {
  const log = new AuditLog();
  log.append('audit.x', { context: { providerId: 'p' } });
  const view = log.list();
  view[0].context.providerId = 'mutated';
  assert.deepEqual(log.list()[0].context, { providerId: 'p' });
});

test('[REGRESSION] switchTo(null) on an empty slot is rejected as an unknown provider', () => {
  const registry = new CapabilityRegistry({ audit: new AuditLog() });
  const slot = registry.defineSlot({ id: 'nullswitch.slot', contract: capability('1.0.0') });
  assert.equal(slot.active, undefined);
  assertKernelError(() => slot.switchTo(null), 'CAPABILITY_UNKNOWN_PROVIDER');
});

test('[REGRESSION] a lease kept from before clear() cannot release a newer provider with the same id', () => {
  const registry = new CapabilityRegistry({ audit: new AuditLog() });
  const slot = registry.defineSlot({ id: 'stale.slot', contract: capability('1.0.0') });
  const first = slot.offer(provider('reused', '1.0.0'));
  slot.clear();
  const second = slot.offer(provider('reused', '1.0.0'));
  assert.equal(slot.activeId, 'reused');
  assert.equal(first.release(), false, 'a lease from the cleared generation must not act on the new generation');
  assert.equal(slot.activeId, 'reused');
  assert.equal(second.release(), true);
  assert.equal(slot.active, undefined);
});

// ---------------------------------------------------------------------------
// Round-2 boundary regressions requested by the red-team follow-up.
// ---------------------------------------------------------------------------

test('versions with unsafe integer components are rejected at every version entry point', () => {
  const unsafe = [
    '9007199254740992.0.0',
    '0.9007199254740992.0',
    '0.0.9007199254740992',
    '999999999999999999999.0.0',
    '1.9007199254740993.0',
    '1.2.9007199254740993',
  ];
  for (const version of unsafe) {
    assert.equal(parseVersion(version), null, `parseVersion must reject ${version}`);
    assert.equal(isVersionCompatible('1.2.3', version), false, `offered ${version}`);
    assert.equal(isVersionCompatible(version, '1.2.3'), false, `required ${version}`);
  }
  // the largest safe integer components stay valid
  assert.deepEqual(parseVersion('9007199254740991.9007199254740991.9007199254740991'),
    { major: 9007199254740991, minor: 9007199254740991, patch: 9007199254740991 });
  // adjacent large majors can no longer collide after Number rounding
  assert.equal(isVersionCompatible('9007199254740992.0.0', '9007199254740993.0.0'), false);
  assert.equal(isVersionCompatible('9007199254740991.0.0', '9007199254740992.0.0'), false);
  assert.equal(isVersionCompatible('9007199254740991.0.0', '9007199254740991.0.0'), true);
  const contracts = new ContractRegistry();
  for (const version of unsafe) {
    assertKernelError(() => contracts.define({ id: 'unsafe.contract', version }), 'CONTRACT_INVALID');
  }
  assert.equal(contracts.size, 0);
  assert.equal(contracts.define({ id: 'maxsafe.contract', version: '9007199254740991.0.0' }).version,
    '9007199254740991.0.0');
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  for (const version of unsafe) {
    assertKernelError(() => registry.defineSlot({ id: 'unsafe.slot', contract: { id: 'unsafe.contract', version } }),
      'CAPABILITY_INVALID');
  }
  assert.equal(registry.listSlots().length, 0);
  const slot = registry.defineSlot({ id: 'safe.slot', contract: { id: 'safe.contract', version: '1.0.0' } });
  assert.equal(slot.active, undefined);
  assertKernelError(() => slot.offer({
    id: 'unsafe-provider', contract: { id: 'safe.contract', version: '1.0.9007199254740993' }, value: 1,
  }), 'CAPABILITY_CONTRACT_MISMATCH');
  assert.equal(slot.active, undefined);
  assert.equal(slot.has('unsafe-provider'), false);
  assert.equal(audit.list().at(-1).reason, 'contract-version-mismatch');
});

test('FEATURE_SWITCH_SCHEMA agrees with validateSwitchEntry on whitespace and invalid shapes', () => {
  function schemaAccepts(schema, value) {
    if (schema.type === 'object') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) return false;
      for (const [key, sub] of Object.entries(schema.properties ?? {})) {
        if (Object.hasOwn(value, key) && !schemaAccepts(sub, value[key])) return false;
      }
      return true;
    }
    if (schema.type === 'array') {
      if (!Array.isArray(value)) return false;
      if (schema.uniqueItems && new Set(value.map((item) => JSON.stringify(item))).size !== value.length) return false;
      if (schema.items) {
        for (let index = 0; index < value.length; index += 1) {
          if (!schemaAccepts(schema.items, value[index])) return false;
        }
      }
      return true;
    }
    if (schema.type === 'string') {
      if (typeof value !== 'string') return false;
      if (schema.minLength !== undefined && [...value].length < schema.minLength) return false;
      if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) return false;
      return true;
    }
    if (schema.type === 'boolean') return typeof value === 'boolean';
    return true;
  }
  const compare = (entry, label) => {
    const runtime = validateSwitchEntry(entry).length === 0;
    const schema = schemaAccepts(FEATURE_SWITCH_SCHEMA, entry);
    assert.equal(schema, runtime, `${label}: schema=${schema} runtime=${runtime} (${JSON.stringify(entry)})`);
    return runtime;
  };
  const whitespace = [' ', '   ', '\t', '\n', '\r\n', '\u00a0', '\u3000', '\ufeff'];
  for (const blank of whitespace) {
    assert.equal(compare(switchEntry({ title: blank }), `title ${JSON.stringify(blank)}`), false);
    assert.equal(compare(switchEntry({ owner: blank }), `owner ${JSON.stringify(blank)}`), false);
    assert.equal(compare(switchEntry({ effect: { frontend: blank, backend: 'b' } }),
      `effect.frontend ${JSON.stringify(blank)}`), false);
    assert.equal(compare(switchEntry({ effect: { frontend: 'f', backend: blank } }),
      `effect.backend ${JSON.stringify(blank)}`), false);
    assert.equal(compare(switchEntry({ dependsOn: [blank] }), `dependsOn item ${JSON.stringify(blank)}`), false);
  }
  const cases = [
    ['baseline', switchEntry(), true],
    ['padded text', switchEntry({ title: ' x ', owner: ' y ' }), true],
    ['padded effect', switchEntry({ effect: { frontend: ' f ', backend: ' b ' } }), true],
    ['empty title', switchEntry({ title: '' }), false],
    ['numeric title', switchEntry({ title: 7 }), false],
    ['missing owner', switchEntry({ owner: undefined }), false],
    ['string default', switchEntry({ default: 'false' }), false],
    ['numeric default', switchEntry({ default: 0 }), false],
    ['missing default', switchEntry({ default: undefined }), false],
    ['missing effect', switchEntry({ effect: undefined }), false],
    ['array effect', switchEntry({ effect: [] }), false],
    ['string effect', switchEntry({ effect: 'x' }), false],
    ['missing backend', switchEntry({ effect: { frontend: 'f' } }), false],
    ['numeric frontend', switchEntry({ effect: { frontend: 1, backend: 'b' } }), false],
    ['bad id', switchEntry({ id: 'Bad id' }), false],
    ['dependsOn string', switchEntry({ dependsOn: 'adv.switch' }), false],
    ['dependsOn numeric item', switchEntry({ dependsOn: [1] }), false],
    ['dependsOn null item', switchEntry({ dependsOn: [null] }), false],
    ['dependsOn duplicate', switchEntry({ dependsOn: ['a', 'a'] }), false],
    ['dependsOn empty', switchEntry({ dependsOn: [] }), true],
    ['dependsOn unique', switchEntry({ dependsOn: ['a', 'b'] }), true],
    ['dependsOn padded item', switchEntry({ dependsOn: [' a '] }), true],
  ];
  for (const [label, entry, expected] of cases) {
    assert.equal(compare(entry, label), expected, label);
  }
});

test('FEATURE_SWITCH_SCHEMA is frozen at every nesting level', () => {
  const seen = new Set();
  const walk = (value, path) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    assert.ok(Object.isFrozen(value), `${path} must be frozen`);
    for (const key of Reflect.ownKeys(value)) walk(value[key], `${path}.${String(key)}`);
  };
  walk(FEATURE_SWITCH_SCHEMA, 'FEATURE_SWITCH_SCHEMA');
  assert.ok(seen.size >= 12, `expected a deeply frozen schema tree, saw ${seen.size} objects`);
  assert.ok(Object.isFrozen(FEATURE_SWITCH_SCHEMA.properties.effect.properties));
  assert.ok(Object.isFrozen(FEATURE_SWITCH_SCHEMA.properties.dependsOn.items));
  assert.throws(() => { FEATURE_SWITCH_SCHEMA.$schema = 'x'; }, TypeError);
  assert.throws(() => { FEATURE_SWITCH_SCHEMA.properties.id.pattern = '.*'; }, TypeError);
  assert.throws(() => { FEATURE_SWITCH_SCHEMA.properties.effect.properties.frontend.minLength = 0; }, TypeError);
  assert.throws(() => { FEATURE_SWITCH_SCHEMA.properties.dependsOn.items.pattern = '.*'; }, TypeError);
  assert.equal(FEATURE_SWITCH_SCHEMA.properties.id.pattern, '^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$');
  assert.equal(FEATURE_SWITCH_SCHEMA.properties.title.pattern, '\\S');
  assert.equal(FEATURE_SWITCH_SCHEMA.properties.owner.pattern, '\\S');
  assert.equal(FEATURE_SWITCH_SCHEMA.properties.effect.properties.frontend.pattern, '\\S');
  assert.equal(FEATURE_SWITCH_SCHEMA.properties.effect.properties.backend.pattern, '\\S');
  assert.equal(FEATURE_SWITCH_SCHEMA.properties.dependsOn.items.pattern, '\\S');
});

test('unknown switch attempts are audited as unknown-provider rejections without state change', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const slot = registry.defineSlot({ id: 'unknown.slot', contract: capability('1.0.0') });
  const expectUnknown = (target) => {
    const before = audit.size;
    assertKernelError(() => slot.switchTo(target), 'CAPABILITY_UNKNOWN_PROVIDER');
    const tail = audit.list().slice(before);
    assert.equal(tail.length, 1, `one rejection event for ${String(target)}`);
    assert.equal(tail[0].type, 'capability.rejected');
    assert.equal(tail[0].slotId, 'unknown.slot');
    assert.equal(tail[0].reason, 'unknown-provider');
    assert.deepEqual(tail[0].providerId, target);
    assert.equal(tail[0].seq, before + 1);
  };
  // an empty slot must treat null/undefined as unknown ids, not as the internal empty sentinel
  expectUnknown(null);
  expectUnknown(undefined);
  expectUnknown('ghost');
  assert.equal(slot.active, undefined);
  assert.deepEqual(slot.shadowed, []);
  slot.offer(provider('alpha', '1.0.0'));
  slot.offer(provider('beta', '1.0.0'));
  assert.equal(slot.switchTo('beta'), true);
  const state = () => ({ activeId: slot.activeId, shadowed: slot.shadowed.map((p) => p.id) });
  const snapshot = state();
  for (const target of ['missing', 'alpha-missing', undefined, null, 42, {}, []]) expectUnknown(target);
  assert.deepEqual(state(), snapshot);
  // switching to the already-active provider is a silent no-op, not a rejection
  const beforeNoop = audit.size;
  assert.equal(slot.switchTo('beta'), false);
  assert.equal(audit.size, beforeNoop);
  assert.equal(audit.list().every((entry, index) => entry.seq === index + 1), true);
});

test('duplicate slot definitions are audited as duplicate-slot rejections without side effects', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const contract = capability('1.0.0');
  const first = registry.defineSlot({ id: 'dup.slot', contract });
  first.offer(provider('alpha', '1.0.0'));
  const before = audit.size;
  assertKernelError(() => registry.defineSlot({ id: 'dup.slot', contract: capability('9.0.0') }),
    'CAPABILITY_DUPLICATE_SLOT');
  const tail = audit.list().slice(before);
  assert.equal(tail.length, 1);
  assert.equal(tail[0].type, 'capability.rejected');
  assert.equal(tail[0].slotId, 'dup.slot');
  assert.equal(tail[0].reason, 'duplicate-slot');
  assert.equal(tail[0].seq, before + 1);
  assert.equal(registry.getSlot('dup.slot'), first);
  assert.deepEqual(first.contract, { id: ADV_CONTRACT_ID, version: '1.0.0' });
  assert.equal(first.activeId, 'alpha');
  assert.equal(registry.listSlots().length, 1);
  // the rejected duplicate neither replaces the slot nor burns an id for the next definition
  const other = registry.defineSlot({ id: 'other.slot', contract });
  assert.equal(registry.getSlot('other.slot'), other);
  assert.equal(registry.listSlots().length, 2);
  assert.equal(audit.list().every((entry, index) => entry.seq === index + 1), true);
});

test('invalid owner offers are rejected before any audit append or state change', () => {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const slot = registry.defineSlot({ id: 'owner.atomic', contract: capability('1.0.0') });
  slot.offer(provider('alpha', '1.0.0'));
  const before = audit.size;
  const state = () => ({ activeId: slot.activeId, shadowed: slot.shadowed.map((p) => p.id) });
  const snapshot = state();
  for (const owner of [null, 0, '', {}, { effect: 'x' }, 42, 'ctx', []]) {
    assertKernelError(() => slot.offer(provider('beta', '1.0.0'), owner), 'CAPABILITY_INVALID_OWNER');
    assert.equal(audit.size, before, 'invalid owner must not append offered/activated/released events');
    assert.deepEqual(state(), snapshot);
    assert.equal(slot.has('beta'), false);
  }
  // empty slot too: no offered/activated/released trail survives the rejection
  const empty = registry.defineSlot({ id: 'owner.empty', contract: capability('1.0.0') });
  const emptyBefore = audit.size;
  for (const owner of [{}, { effect: 7 }, null]) {
    assertKernelError(() => empty.offer(provider('first', '1.0.0'), owner), 'CAPABILITY_INVALID_OWNER');
    assert.equal(audit.size, emptyBefore);
    assert.equal(empty.active, undefined);
    assert.equal(empty.has('first'), false);
  }
  // the next valid offer starts at the next contiguous seq with exactly offered + activated
  const lease = empty.offer(provider('first', '1.0.0'));
  assert.deepEqual(audit.list().slice(emptyBefore).map((entry) => entry.type),
    ['capability.offered', 'capability.activated']);
  assert.equal(audit.list().at(-1).seq, emptyBefore + 2);
  assert.equal(empty.activeId, 'first');
  assert.equal(lease.release(), true);
});

test('AuditLog rejects blank types and non-object details without consuming a seq', () => {
  const log = new AuditLog();
  const entry = log.append('audit.ok', { context: { providerId: 'p' } });
  assert.ok(Object.isFrozen(entry));
  assert.ok(Object.isFrozen(entry.context));
  assert.throws(() => { entry.context.providerId = 'x'; }, TypeError);
  const size = log.size;
  const lastSeq = log.list().at(-1).seq;
  for (const type of ['', ' ', '   ', '\t', '\n', '\r\n', '\u00a0', '\u3000', '\ufeff',
    null, undefined, 0, 42, true, {}, [], Symbol('t'), () => 'x']) {
    assert.throws(() => log.append(type), TypeError, `blank/non-string type ${String(type)}`);
  }
  for (const detail of [null, 42, 'detail', ' ', true, false, [], [1, 2], Symbol('d'), () => ({})]) {
    assert.throws(() => log.append('audit.bad', detail), TypeError, `non-object detail ${String(detail)}`);
  }
  assert.equal(log.size, size);
  assert.equal(log.list().at(-1).seq, lastSeq);
  // omitted or undefined detail still means the empty-object default
  assert.equal(log.append('audit.default').seq, lastSeq + 1);
  assert.equal(log.append('audit.undefined', undefined).seq, lastSeq + 2);
  assert.equal(log.size, size + 2);
  assert.equal(log.append('audit.after', { ok: 1 }).seq, lastSeq + 3);
  assert.equal(log.list().every((item, index) => item.seq === index + 1), true);
});
