import test from 'node:test';
import assert from 'node:assert/strict';
import { AuditLog, CapabilityRegistry, KernelError } from '../src/index.js';

const CONTRACT = Object.freeze({ id: 'example.capability', version: '1.2.0' });

function setup() {
  const audit = new AuditLog();
  const registry = new CapabilityRegistry({ audit });
  const slot = registry.defineSlot({ id: 'engram.example', contract: CONTRACT });
  return { audit, registry, slot };
}

function offer(slot, id, version = CONTRACT.version) {
  return slot.offer({
    id,
    contract: { id: CONTRACT.id, version },
    value: { name: id },
    metadata: { label: `provider-${id}` },
  });
}

test('a slot has exactly one active provider; later providers are shadowed until switched', () => {
  const { slot, audit } = setup();
  offer(slot, 'alpha');
  const beta = offer(slot, 'beta');
  assert.equal(slot.activeId, 'alpha');
  assert.deepEqual(slot.shadowed.map((provider) => provider.id), ['beta']);
  assert.deepEqual(slot.active.value, { name: 'alpha' });
  assert.equal(slot.switchTo('beta'), true);
  assert.equal(slot.activeId, 'beta');
  assert.deepEqual(slot.shadowed.map((provider) => provider.id), ['alpha']);
  assert.equal(slot.switchTo('beta'), false);
  assert.deepEqual(
    audit.list().map((entry) => entry.type),
    ['capability.slot_defined', 'capability.offered', 'capability.activated',
      'capability.offered', 'capability.shadowed', 'capability.switched'],
  );
  assert.deepEqual(slot.shadowed.find((provider) => provider.id === 'alpha').value, { name: 'alpha' });
});

test('releasing the active provider falls back to the most recently offered compatible provider', () => {
  const { slot, audit } = setup();
  const alpha = offer(slot, 'alpha');
  offer(slot, 'beta');
  offer(slot, 'gamma');
  assert.equal(slot.activeId, 'alpha');
  assert.equal(alpha.release(), true);
  assert.equal(alpha.release(), false);
  assert.equal(slot.activeId, 'gamma');
  assert.deepEqual(slot.shadowed.map((provider) => provider.id), ['beta']);
  const tail = audit.list().slice(-3);
  assert.deepEqual(tail.map((entry) => entry.type),
    ['capability.shadowed', 'capability.released', 'capability.activated']);
  assert.equal(tail[1].providerId, 'alpha');
  assert.deepEqual([tail[2].providerId, tail[2].reason], ['gamma', 'fallback']);
});

test('incompatible contract id/version is rejected without changing the active provider', () => {
  const { slot, audit } = setup();
  offer(slot, 'alpha');
  assert.throws(() => offer(slot, 'too-new', '2.0.0'), (error) => {
    assert.ok(error instanceof KernelError);
    assert.equal(error.code, 'CAPABILITY_CONTRACT_MISMATCH');
    return true;
  });
  assert.throws(() => offer(slot, 'too-old', '1.1.9'), /incompatible/);
  assert.throws(() => slot.offer({ id: 'wrong-contract', contract: { id: 'other', version: '1.2.0' }, value: 1 }), /incompatible/);
  assert.equal(slot.activeId, 'alpha');
  assert.equal(slot.shadowed.length, 0);
  assert.equal(audit.list().filter((entry) => entry.type === 'capability.rejected').length, 3);
});

test('duplicate providers, unknown switches and duplicate slots are explicit errors', () => {
  const { registry, slot } = setup();
  offer(slot, 'alpha');
  assert.throws(() => offer(slot, 'alpha'), (error) => error.code === 'CAPABILITY_DUPLICATE');
  assert.throws(() => slot.switchTo('missing'), (error) => error.code === 'CAPABILITY_UNKNOWN_PROVIDER');
  assert.throws(() => registry.defineSlot({ id: 'engram.example', contract: CONTRACT }), (error) => error.code === 'CAPABILITY_DUPLICATE_SLOT');
  assert.throws(() => registry.defineSlot({ id: 'bad', contract: { id: 'x', version: '1' } }), /major\.minor\.patch/);
  assert.equal(registry.getSlot('missing'), undefined);
  assert.equal(registry.listSlots().length, 1);
});

test('all compatible providers may be released and the next offer becomes active', () => {
  const { slot } = setup();
  const alpha = offer(slot, 'alpha');
  const beta = offer(slot, 'beta');
  beta.release();
  alpha.release();
  assert.equal(slot.active, undefined);
  assert.deepEqual(slot.shadowed, []);
  offer(slot, 'again');
  assert.equal(slot.activeId, 'again');
});
