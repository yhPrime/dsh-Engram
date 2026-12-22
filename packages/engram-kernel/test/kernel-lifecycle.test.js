import test from 'node:test';
import assert from 'node:assert/strict';
import { KernelError, createKernel } from '../src/index.js';

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate, label = 'condition', timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${label}`);
}

test('kernel instances have isolated contexts and do not share services', async () => {
  const a = createKernel({ name: 'a' });
  const b = createKernel({ name: 'b' });
  await a.plugin({ name: 'provide-token', apply(ctx) { ctx.provide('token', 42); } }).whenReady();
  assert.equal(a.ctx.get('token'), 42);
  assert.equal(b.ctx.get('token'), undefined);
  let started = false;
  const waiting = b.plugin({ name: 'waiting', inject: ['token'], apply() { started = true; } });
  await sleep(10);
  assert.equal(waiting.state, 'pending');
  assert.equal(started, false);
  await a.dispose();
  await b.dispose();
  assert.equal(waiting.state, 'stopped');
});

test('a dependent plugin starts only after its injected service exists', async () => {
  const kernel = createKernel();
  const order = [];
  const consumer = kernel.plugin({
    name: 'consumer',
    inject: ['greeter'],
    apply(ctx) { order.push('consumer'); assert.equal(ctx.greeter.hello, 'hi'); },
  });
  await sleep(10);
  assert.equal(consumer.state, 'pending');
  assert.deepEqual(order, []);
  const provider = kernel.plugin({
    name: 'provider',
    apply(ctx) { order.push('provider'); ctx.provide('greeter', { hello: 'hi' }); },
  });
  await provider.whenReady();
  await consumer.whenReady();
  assert.deepEqual(order, ['provider', 'consumer']);
  assert.equal(consumer.state, 'active');
  let kernelService;
  const access = kernel.plugin({
    name: 'kernel-access',
    inject: ['kernel'],
    apply(ctx) { kernelService = ctx.kernel; },
  });
  await access.whenReady();
  assert.equal(kernelService, kernel);
  await kernel.dispose();
});

test('dispose is idempotent and tears effects down in reverse order', async () => {
  const kernel = createKernel();
  const disposed = [];
  await kernel.plugin({ name: 'first', apply(ctx) { ctx.effect(() => () => disposed.push('first')); } }).whenReady();
  await kernel.plugin({ name: 'second', apply(ctx) { ctx.effect(() => () => disposed.push('second')); } }).whenReady();
  await kernel.dispose();
  assert.deepEqual(disposed, ['second', 'first']);
  await kernel.dispose();
  assert.deepEqual(disposed, ['second', 'first']);
  assert.ok(kernel.health.snapshot().every((entry) => entry.state === 'stopped'));
  assert.throws(() => kernel.plugin({ name: 'after', apply() {} }), (error) => {
    assert.ok(error instanceof KernelError);
    assert.equal(error.code, 'KERNEL_DISPOSED');
    return true;
  });
});

test('disposing a pending plugin prevents it from ever starting', async () => {
  const kernel = createKernel();
  let started = 0;
  const pending = kernel.plugin({ name: 'late', inject: ['late-service'], apply() { started++; } });
  await sleep(10);
  assert.equal(pending.state, 'pending');
  await pending.dispose();
  assert.equal(pending.state, 'stopped');
  await kernel.plugin({ name: 'late-provider', apply(ctx) { ctx.provide('late-service', { ready: true }); } }).whenReady();
  await sleep(20);
  assert.equal(started, 0);
  assert.equal(pending.state, 'stopped');
  await kernel.dispose();
});

test('a lost dependency parks its dependent; re-providing it gets a fresh signal', async () => {
  const kernel = createKernel();
  let starts = 0;
  let aborts = 0;
  const signals = [];
  const provider = kernel.plugin({ name: 'provider', apply(ctx) { ctx.provide('dep', { value: 1 }); } });
  await provider.whenReady();
  const dependent = kernel.plugin({
    name: 'dependent',
    inject: ['dep'],
    apply(ctx, config, signal) {
      starts++;
      signals.push(signal);
      signal.addEventListener('abort', () => { aborts++; }, { once: true });
    },
  });
  await dependent.whenReady();
  await provider.dispose();
  await until(() => dependent.state === 'pending', 'dependent parked after losing dependency');
  assert.equal(kernel.health.snapshot().find((entry) => entry.name === 'dependent').state, 'pending');
  assert.equal(aborts, 1);
  assert.equal(signals[0].aborted, true);
  const replacement = kernel.plugin({ name: 'replacement', apply(ctx) { ctx.provide('dep', { value: 2 }); } });
  await replacement.whenReady();
  await until(() => dependent.state === 'active' && starts === 2, 'dependent restarted');
  assert.deepEqual([starts, aborts], [2, 1]);
  assert.notEqual(signals[1], signals[0]);
  assert.equal(signals[1].aborted, false);
  await kernel.dispose();
});

test('a capability offered with a plugin context is released when that fiber stops or fails', async () => {
  const kernel = createKernel();
  const slot = kernel.capabilities.defineSlot({
    id: 'engram.example',
    contract: { id: 'example.contract', version: '1.0.0' },
  });
  let lease;
  const holder = kernel.plugin({
    name: 'holder',
    inject: ['kernel'],
    apply(ctx) {
      lease = slot.offer({
        id: 'holder-provider',
        contract: { id: 'example.contract', version: '1.0.0' },
        value: { live: true },
      }, ctx);
    },
  });
  await holder.whenReady();
  assert.equal(slot.activeId, 'holder-provider');
  await holder.dispose();
  assert.equal(slot.activeId, undefined);
  assert.equal(lease.release(), false, 'the fiber cleanup already released the lease');
  const failing = kernel.plugin({
    name: 'failing-holder',
    inject: ['kernel'],
    apply(ctx) {
      slot.offer({
        id: 'failing-provider',
        contract: { id: 'example.contract', version: '1.0.0' },
        value: { live: true },
      }, ctx);
      throw new Error('after offering');
    },
  });
  await assert.rejects(failing.whenReady(), /after offering/);
  await until(() => failing.state === 'failed', 'failing holder failed');
  await until(() => slot.activeId === undefined, 'failed holder capability released');
  await kernel.dispose();
});

test('a failing plugin is quarantined, does not restart by itself, and siblings stay active', async () => {
  const kernel = createKernel();
  let badCalls = 0;
  const bad = kernel.plugin({ name: 'bad', apply() { badCalls++; throw new Error('boom'); } });
  await assert.rejects(bad.whenReady(), /boom/);
  await until(() => bad.state === 'failed' && bad.quarantined, 'bad quarantined');
  assert.equal(bad.error.message, 'boom');
  assert.equal(bad.error.name, 'Error');
  const good = kernel.plugin({ name: 'good', apply() {} });
  await good.whenReady();
  assert.equal(good.state, 'active');
  await sleep(40);
  assert.equal(badCalls, 1, 'a failed fiber must require an explicit recovery, not retry every tick');
  assert.equal(bad.state, 'failed');
  const health = kernel.health.snapshot();
  assert.equal(health.find((entry) => entry.id === bad.id).quarantined, true);
  assert.equal(health.find((entry) => entry.id === good.id).state, 'active');
  await kernel.dispose();
});

test('a startup timeout is a failed/quarantined plugin with an audit-friendly error code', async () => {
  const kernel = createKernel();
  const slow = kernel.plugin({
    name: 'slow',
    timeoutMs: 25,
    apply(ctx, config, signal) {
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  await assert.rejects(slow.whenReady(), (error) => error.code === 'PLUGIN_TIMEOUT');
  await until(() => slow.state === 'failed' && slow.quarantined, 'timeout quarantined');
  assert.equal(slow.error.code, 'PLUGIN_TIMEOUT');
  assert.equal(slow.signal.aborted, true);
  await kernel.dispose();
});

test('disposing a running plugin aborts its signal and observes cancellation', async () => {
  const kernel = createKernel();
  let signalReady;
  const started = new Promise((resolve) => { signalReady = resolve; });
  let aborted = false;
  const running = kernel.plugin({
    name: 'cancellable',
    async apply(ctx, config, signal) {
      signalReady();
      await new Promise((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener('abort', resolve, { once: true });
      });
      aborted = true;
    },
  });
  await started;
  await running.dispose();
  assert.equal(aborted, true);
  assert.equal(running.signal.aborted, true);
  assert.equal(running.state, 'stopped');
  assert.equal(running.error, null);
  await kernel.dispose();
});

test('normalizeConfig runs before apply and a validation error is contained as failed health', async () => {
  const kernel = createKernel();
  let seen;
  await kernel.plugin({
    name: 'normalizer',
    normalizeConfig(input) { if (typeof input !== 'string') throw new RangeError('config must be a string'); return input.trim(); },
    apply(ctx, config) { seen = config; },
  }, '  hello  ').whenReady();
  assert.equal(seen, 'hello');
  const bad = kernel.plugin({
    name: 'bad-config',
    normalizeConfig() { throw new RangeError('bad config'); },
    apply() {},
  }, 1);
  await assert.rejects(bad.whenReady(), /bad config/);
  await until(() => bad.state === 'failed', 'bad config failed');
  assert.equal(bad.quarantined, true);
  assert.equal(bad.error.name, 'RangeError');
  await kernel.dispose();
});

test('the default startup timeout is 30 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const kernel = createKernel();
  try {
    const hanging = kernel.plugin({ name: 'default-timeout', apply() { return new Promise(() => {}); } });
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.equal(hanging.state, 'starting');
    t.mock.timers.tick(29_999);
    await Promise.resolve();
    assert.equal(hanging.state, 'starting');
    t.mock.timers.tick(1);
    await assert.rejects(hanging.whenReady(), (error) => error.code === 'PLUGIN_TIMEOUT');
    assert.equal(hanging.state, 'failed');
    assert.match(hanging.error.message, /30000ms/);
    assert.equal(hanging.signal.aborted, true);
  } finally {
    await kernel.dispose();
    t.mock.timers.reset();
  }
});
