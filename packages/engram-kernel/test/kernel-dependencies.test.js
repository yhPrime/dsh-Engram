// Adversarial tests for the kernel-owned optional dependency mechanism and the
// bounded required-dependency wait (plan v3 §3-①②). Independent from
// kernel-lifecycle.test.js / kernel-adversarial.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { KernelError, createKernel } from '../src/index.js';

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate, label = 'condition', timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(2);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function kernelFor(t, options) {
  const kernel = createKernel(options);
  t.after(async () => { await kernel.dispose(); });
  return kernel;
}

// Mock-timer harness that keeps an explicit ledger of armed timers so
// "no timer left behind" and "deadline armed at loss time" are direct assertions.
function trackTimers(t) {
  const nativeSet = globalThis.setTimeout;
  const nativeClear = globalThis.clearTimeout;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mockSet = globalThis.setTimeout;
  const mockClear = globalThis.clearTimeout;
  const state = { armed: new Map(), delays: [] };
  let next = 0;
  globalThis.setTimeout = (fn, ms, ...args) => {
    const token = (next += 1);
    const handle = mockSet(() => {
      state.armed.delete(token);
      fn(...args);
    }, ms);
    state.armed.set(token, { ms, handle });
    state.delays.push(ms);
    return handle;
  };
  globalThis.clearTimeout = (handle) => {
    for (const [token, record] of state.armed) {
      if (record.handle === handle) {
        state.armed.delete(token);
        break;
      }
    }
    return mockClear(handle);
  };
  state.restore = () => {
    globalThis.setTimeout = nativeSet;
    globalThis.clearTimeout = nativeClear;
    t.mock.timers.reset();
  };
  return state;
}

async function flushMicrotasks() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

function runInChild(source, timeout = 10000) {
  const entry = new URL('../src/index.js', import.meta.url).href;
  const script = `import { createKernel } from ${JSON.stringify(entry)};\n${source}`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout,
    env,
    windowsHide: true,
  });
}

test('createKernel validates dependencyTimeoutMs and keeps the documented values', async () => {
  for (const dependencyTimeoutMs of [-1, -0.5, NaN, Infinity, -Infinity, '10', {}, true, 10n, 2 ** 31, 2 ** 31 + 1]) {
    assert.throws(
      () => createKernel({ dependencyTimeoutMs }),
      (error) => error instanceof KernelError && error.code === 'INVALID_KERNEL_OPTIONS'
        && /dependencyTimeoutMs/.test(error.message),
      `dependencyTimeoutMs=${String(dependencyTimeoutMs)} must be rejected`,
    );
  }
  const cases = [
    [undefined, 30_000],
    [0, 0],
    [null, 0],
    [200, 200],
    [2_147_483_647, 2_147_483_647],
  ];
  for (const [input, expected] of cases) {
    const kernel = input === undefined ? createKernel() : createKernel({ dependencyTimeoutMs: input });
    try {
      assert.equal(kernel.dependencyTimeoutMs, expected);
      assert.deepEqual(kernel.health.snapshot(), []);
    } finally {
      await kernel.dispose();
    }
  }
});

test('the default dependency wait is bounded at 30000ms', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const kernel = createKernel();
  try {
    let starts = 0;
    const consumer = kernel.plugin({ name: 'default-dependency-timeout', inject: ['store'], apply() { starts++; } });
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.equal(consumer.state, 'pending');
    assert.equal(kernel.dependencyTimeoutMs, 30_000);
    t.mock.timers.tick(29_999);
    await Promise.resolve();
    assert.equal(consumer.state, 'pending');
    assert.equal(consumer.reason, null);
    assert.equal(consumer.error, null);
    t.mock.timers.tick(1);
    assert.equal(consumer.state, 'unavailable');
    assert.equal(consumer.reason, 'missing-dependency');
    assert.match(consumer.error.message, /30000ms/);
    await assert.rejects(consumer.whenReady(), (error) => error.code === 'DEPENDENCY_TIMEOUT');
    assert.equal(starts, 0);
  } finally {
    await kernel.dispose();
    t.mock.timers.reset();
  }
});

test('optional dependencies absent: the plugin is active immediately and reports each missing capability', async (t) => {
  const kernel = kernelFor(t);
  let starts = 0;
  let cleaned = false;
  let observed;
  const consumer = kernel.plugin({
    name: 'optional-consumer',
    optional: ['cache', 'telemetry'],
    apply(ctx) {
      starts += 1;
      observed = [ctx.get('cache'), ctx.get('telemetry')];
      ctx.effect(() => () => { cleaned = true; });
    },
  });
  await consumer.whenReady();
  assert.equal(consumer.state, 'active');
  assert.equal(consumer.quarantined, false);
  assert.equal(consumer.reason, null);
  assert.equal(consumer.error, null);
  assert.equal(consumer.signal.aborted, false);
  assert.equal(consumer.fiber.state, 2, 'the vendored fiber itself is active, not waiting on optional names');
  assert.equal(starts, 1);
  assert.deepEqual(observed, [undefined, undefined]);
  assert.deepEqual(consumer.missingOptional, ['cache', 'telemetry']);
  assert.deepEqual(consumer.optionalDependencies, { cache: 'unavailable', telemetry: 'unavailable' });
  assert.deepEqual(consumer.missingDependencies, []);

  const entry = kernel.health.snapshot().find((record) => record.id === consumer.id);
  assert.equal(entry.state, 'active');
  assert.equal(entry.reason, null);
  assert.equal(entry.quarantined, false);
  assert.equal(entry.error, null);
  assert.deepEqual(entry.missingOptional, ['cache', 'telemetry']);
  assert.deepEqual(entry.optionalDependencies, { cache: 'unavailable', telemetry: 'unavailable' });
  assert.deepEqual(entry.missingDependencies, []);
  assert.equal(typeof entry.startedAt, 'number');
  assert.equal(typeof entry.readyAt, 'number');
  assert.ok(entry.readyAt >= entry.startedAt);

  // Getters return detached copies; mutating them cannot corrupt the record.
  consumer.missingOptional.push('injected');
  consumer.optionalDependencies.cache = 'available';
  consumer.missingDependencies.push('injected');
  entry.missingOptional.push('injected');
  entry.optionalDependencies.cache = 'available';
  assert.deepEqual(consumer.missingOptional, ['cache', 'telemetry']);
  assert.deepEqual(consumer.optionalDependencies, { cache: 'unavailable', telemetry: 'unavailable' });
  assert.deepEqual(consumer.missingDependencies, []);
  assert.deepEqual(kernel.health.snapshot()[0].missingOptional, ['cache', 'telemetry']);
  assert.deepEqual(kernel.health.snapshot()[0].optionalDependencies, { cache: 'unavailable', telemetry: 'unavailable' });

  await consumer.dispose();
  assert.equal(cleaned, true);
});

test('function plugins may declare optional dependencies', async (t) => {
  const kernel = kernelFor(t);
  let starts = 0;
  function optionalFunction(ctx, config, signal) {
    starts += 1;
    assert.equal(signal.aborted, false);
  }
  optionalFunction.optional = ['feature'];
  const handle = kernel.plugin(optionalFunction);
  await handle.whenReady();
  assert.equal(handle.state, 'active');
  assert.equal(starts, 1);
  assert.deepEqual(handle.missingOptional, ['feature']);
  assert.deepEqual(handle.optionalDependencies, { feature: 'unavailable' });
});

test('optional dependencies that arrive later are visible by query and subscription without restarting the consumer', async (t) => {
  const kernel = kernelFor(t);
  let starts = 0;
  const signals = [];
  const log = [];
  const consumer = kernel.plugin({
    name: 'optional-consumer',
    optional: ['cache', 'metrics'],
    apply(ctx, config, signal) {
      starts += 1;
      signals.push(signal);
      const activation = starts;
      log.push(`start:${activation}`);
      ctx.effect(() => () => log.push(`cleanup:${activation}`));
    },
  });
  await consumer.whenReady();
  assert.deepEqual(consumer.missingOptional, ['cache', 'metrics']);

  const changes = [];
  const off = consumer.onOptionalChange((event) => changes.push(event));

  // Negative arm: unrelated service traffic and repeated reads are not changes.
  const readEverything = () => {
    void consumer.state;
    void consumer.reason;
    void consumer.error;
    void consumer.missingOptional;
    void consumer.optionalDependencies;
    void kernel.health.snapshot();
  };
  const unrelated = kernel.plugin({ name: 'unrelated-provider', apply(ctx) { ctx.provide('unrelated', { ok: true }); } });
  await unrelated.whenReady();
  readEverything();
  readEverything();
  await sleep(10);
  assert.equal(changes.length, 0, 'an unrelated service arrival and repeated reads must not emit optional events');
  await unrelated.dispose();
  readEverything();
  await sleep(10);
  assert.equal(changes.length, 0, 'an unrelated service departure and repeated reads must not emit optional events');
  assert.equal(kernel.audit.list().filter((entry) => entry.type === 'optional.listener_error').length, 0);

  const cacheA = kernel.plugin({ name: 'cache-a', apply(ctx) { ctx.provide('cache', { generation: 1 }); } });
  await cacheA.whenReady();
  assert.equal(consumer.state, 'active');
  assert.equal(starts, 1);
  assert.deepEqual(consumer.missingOptional, ['metrics']);
  assert.deepEqual(consumer.optionalDependencies, { cache: 'available', metrics: 'unavailable' });
  assert.equal(kernel.ctx.get('cache').generation, 1);
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0], {
    id: consumer.id,
    name: 'optional-consumer',
    optionalDependencies: { cache: 'available', metrics: 'unavailable' },
    missingOptional: ['metrics'],
  });
  assert.equal(Object.isFrozen(changes[0]), true);
  assert.equal(Object.isFrozen(changes[0].optionalDependencies), true);
  assert.equal(Object.isFrozen(changes[0].missingOptional), true);
  readEverything();
  readEverything();
  await sleep(5);
  assert.equal(changes.length, 1, 'repeated reads and health snapshots after a change must not re-emit');
  assert.equal(starts, 1);

  const metrics = kernel.plugin({ name: 'metrics-provider', apply(ctx) { ctx.provide('metrics', { ok: true }); } });
  await metrics.whenReady();
  assert.deepEqual(consumer.missingOptional, []);
  assert.deepEqual(consumer.optionalDependencies, { cache: 'available', metrics: 'available' });
  assert.equal(changes.length, 2);
  assert.equal(starts, 1, 'optional arrival must not restart the consumer');
  assert.equal(signals.length, 1);

  await cacheA.dispose();
  await until(() => consumer.optionalDependencies.cache === 'unavailable', 'cache departure observed');
  assert.equal(consumer.state, 'active');
  assert.equal(starts, 1, 'optional departure must not restart the consumer');
  assert.equal(signals[0].aborted, false);
  assert.equal(kernel.ctx.get('cache'), undefined);
  assert.deepEqual(consumer.optionalDependencies, { cache: 'unavailable', metrics: 'available' });
  assert.deepEqual(consumer.missingOptional, ['cache']);
  assert.equal(changes.length, 3);
  assert.deepEqual(changes[2].optionalDependencies, { cache: 'unavailable', metrics: 'available' });
  assert.deepEqual(changes[2].missingOptional, ['cache']);

  const cacheB = kernel.plugin({ name: 'cache-b', apply(ctx) { ctx.provide('cache', { generation: 2 }); } });
  await cacheB.whenReady();
  assert.equal(kernel.ctx.get('cache').generation, 2);
  assert.deepEqual(consumer.optionalDependencies, { cache: 'available', metrics: 'available' });
  assert.equal(changes.length, 4);
  assert.equal(starts, 1);
  assert.equal(signals.length, 1);

  // Health reports the same optional view as the handle.
  let entry = kernel.health.snapshot().find((record) => record.id === consumer.id);
  assert.deepEqual(entry.optionalDependencies, { cache: 'available', metrics: 'available' });
  assert.deepEqual(entry.missingOptional, []);

  assert.equal(off(), true, 'unsubscribe reports that the listener was removed');
  assert.equal(off(), false, 'unsubscribe is idempotent');
  await metrics.dispose();
  assert.deepEqual(consumer.optionalDependencies, { cache: 'available', metrics: 'unavailable' });
  assert.deepEqual(consumer.missingOptional, ['metrics']);
  assert.equal(changes.length, 4, 'an unsubscribed listener must not be called again');
  entry = kernel.health.snapshot().find((record) => record.id === consumer.id);
  assert.deepEqual(entry.missingOptional, ['metrics']);
  assert.deepEqual(log, ['start:1'], 'no superseded activation occurred');
});

test('an optional observer that throws is contained and recorded without breaking bookkeeping', async (t) => {
  const kernel = kernelFor(t);
  const consumer = kernel.plugin({ name: 'observed-optional', optional: ['svc'], apply() {} });
  await consumer.whenReady();
  const good = [];
  kernel.onOptionalChange(() => { throw new Error('kernel listener boom'); });
  kernel.onOptionalChange((event) => { good.push(['kernel', event.id]); });
  consumer.onOptionalChange(() => { throw new Error('handle listener boom'); });
  consumer.onOptionalChange((event) => { good.push(['handle', event.id]); });

  const provider = kernel.plugin({ name: 'svc-provider', apply(ctx) { ctx.provide('svc', { ok: true }); } });
  await provider.whenReady();
  assert.deepEqual(consumer.optionalDependencies, { svc: 'available' });
  assert.deepEqual(good, [['handle', consumer.id], ['kernel', consumer.id]]);
  assert.equal(provider.state, 'active');
  assert.equal(consumer.state, 'active');

  let entries = kernel.audit.list().filter((entry) => entry.type === 'optional.listener_error');
  assert.equal(entries.length, 2, 'both throwing listeners are reported once each');
  assert.deepEqual(entries.map((entry) => entry.error.message).sort(), ['handle listener boom', 'kernel listener boom']);
  assert.ok(entries.every((entry) => entry.id === consumer.id && entry.name === 'observed-optional'));

  await provider.dispose();
  await until(() => consumer.optionalDependencies.svc === 'unavailable', 'departure observed');
  assert.deepEqual(good, [['handle', consumer.id], ['kernel', consumer.id], ['handle', consumer.id], ['kernel', consumer.id]]);
  entries = kernel.audit.list().filter((entry) => entry.type === 'optional.listener_error');
  assert.equal(entries.length, 4);
  assert.equal(consumer.state, 'active');
  assert.deepEqual(consumer.missingOptional, ['svc']);
});

test('a plugin can subscribe to optional availability from inside apply and unsubscribe through its effect cleanups', async (t) => {
  const kernel = kernelFor(t);
  const observed = [];
  const watcher = kernel.plugin({
    name: 'optional-watcher',
    optional: ['svc'],
    apply(ctx) {
      const kernelService = ctx.get('kernel');
      assert.equal(kernelService, kernel);
      ctx.effect(() => kernelService.onOptionalChange((event) => {
        if (event.name === 'optional-watcher') observed.push(event.optionalDependencies.svc);
      }));
    },
  });
  await watcher.whenReady();
  assert.deepEqual(observed, []);

  const first = kernel.plugin({ name: 'svc-provider-1', apply(ctx) { ctx.provide('svc', 1); } });
  await first.whenReady();
  assert.deepEqual(observed, ['available']);
  await first.dispose();
  await until(() => watcher.optionalDependencies.svc === 'unavailable', 'departure observed');
  assert.deepEqual(observed, ['available', 'unavailable']);

  const second = kernel.plugin({ name: 'svc-provider-2', apply(ctx) { ctx.provide('svc', 2); } });
  await second.whenReady();
  assert.deepEqual(observed, ['available', 'unavailable', 'available']);
  await watcher.dispose();
  await second.dispose();
  assert.deepEqual(observed, ['available', 'unavailable', 'available'],
    'the subscription registered from apply ends with the plugin effect cleanups');
});

test('a required dependency that misses its deadline turns the instance unavailable and rejects whenReady with an explicit error', async (t) => {
  const kernel = kernelFor(t, { dependencyTimeoutMs: 30 });
  let starts = 0;
  let siblingStarts = 0;
  const sibling = kernel.plugin({ name: 'sibling', apply() { siblingStarts += 1; } });
  await sibling.whenReady();
  const consumer = kernel.plugin({
    name: 'bounded-consumer',
    inject: ['store'],
    optional: ['cache'],
    apply() { starts += 1; },
  });
  const pendingSignal = consumer.signal;
  assert.equal(consumer.state, 'pending');
  assert.deepEqual(consumer.missingDependencies, ['store']);
  assert.equal(consumer.reason, null);
  assert.equal(consumer.error, null);
  assert.deepEqual(consumer.optionalDependencies, { cache: 'unavailable' });
  assert.deepEqual(consumer.missingOptional, ['cache']);

  const firstWaiter = consumer.whenReady().then(() => ({ ok: true }), (error) => ({ error }));
  const secondWaiter = consumer.whenReady().then(() => null, (error) => error);
  await until(() => consumer.state === 'unavailable', 'unavailable after dependency timeout');

  assert.equal(starts, 0, 'apply must never run without the required dependency');
  assert.equal(sibling.state, 'active', 'a sibling stays healthy');
  assert.equal(siblingStarts, 1);
  assert.equal(consumer.quarantined, false, 'a dependency timeout is not a quarantined plugin failure');
  assert.equal(consumer.reason, 'missing-dependency');
  const expectedMessage = `plugin ${consumer.id} is unavailable: missing required dependencies store after waiting 30ms`;
  assert.deepEqual(consumer.error, { name: 'KernelError', message: expectedMessage, code: 'DEPENDENCY_TIMEOUT' });
  assert.equal(consumer.startedAt, null);
  assert.equal(consumer.readyAt, null);
  assert.deepEqual(consumer.missingDependencies, ['store']);
  assert.equal(pendingSignal.aborted, true, 'the pending epoch signal is aborted at the deadline');
  assert.equal(pendingSignal.reason.code, 'DEPENDENCY_TIMEOUT');

  const first = await firstWaiter;
  assert.equal(first.ok, undefined);
  assert.ok(first.error instanceof KernelError);
  assert.equal(first.error.code, 'DEPENDENCY_TIMEOUT');
  assert.equal(first.error.message, expectedMessage);
  assert.deepEqual(first.error.details, { missing: ['store'], timeoutMs: 30 });
  assert.equal(first.error, pendingSignal.reason, 'whenReady rejects with the recorded timeout error');
  const second = await secondWaiter;
  assert.equal(second, first.error, 'every pending waiter observes the same recorded error');
  await assert.rejects(consumer.whenReady(), (error) => error === first.error);
  await assert.rejects(async () => consumer, (error) => error === first.error);

  const entry = kernel.health.snapshot().find((record) => record.id === consumer.id);
  assert.equal(entry.state, 'unavailable');
  assert.equal(entry.reason, 'missing-dependency');
  assert.equal(entry.quarantined, false);
  assert.deepEqual(entry.error, consumer.error);
  assert.equal(entry.startedAt, null);
  assert.equal(entry.readyAt, null);
  assert.deepEqual(entry.missingDependencies, ['store']);
  assert.deepEqual(entry.optionalDependencies, { cache: 'unavailable' });
  assert.deepEqual(entry.missingOptional, ['cache']);
  assert.deepEqual(kernel.health.snapshot().find((record) => record.id === sibling.id).state, 'active');

  await sleep(50);
  assert.equal(consumer.state, 'unavailable', 'the unavailable state is stable until the dependency returns');
  assert.deepEqual(consumer.error, { name: 'KernelError', message: expectedMessage, code: 'DEPENDENCY_TIMEOUT' });
  assert.equal(starts, 0);

  await kernel.dispose();
  assert.equal(consumer.state, 'stopped');
  assert.equal(consumer.error, null, 'stopping clears the dependency-unavailable error');
  assert.equal(consumer.reason, null);
  await assert.rejects(consumer.whenReady(), (error) => error.code === 'PLUGIN_NOT_ACTIVE');
});

test('dependency restored after a timeout: superseded reactivation clears the error and uses a fresh signal', async (t) => {
  const kernel = kernelFor(t, { dependencyTimeoutMs: 30 });
  let starts = 0;
  const signals = [];
  const log = [];
  const consumer = kernel.plugin({
    name: 'restarted-consumer',
    inject: ['svc'],
    apply(ctx, config, signal) {
      starts += 1;
      const activation = starts;
      signals.push(signal);
      log.push(`start:${activation}:${ctx.svc.version}`);
      ctx.effect(() => () => log.push(`cleanup:${activation}`));
    },
  });
  const pendingSignal = consumer.signal;
  await until(() => consumer.state === 'unavailable', 'unavailable after dependency timeout');
  assert.equal(pendingSignal.aborted, true);
  assert.equal(pendingSignal.reason.code, 'DEPENDENCY_TIMEOUT');
  assert.equal(consumer.error.code, 'DEPENDENCY_TIMEOUT');

  const provider = kernel.plugin({ name: 'svc-provider', apply(ctx) { ctx.provide('svc', { version: 'A' }); } });
  await provider.whenReady();
  await consumer.whenReady();
  assert.equal(consumer.state, 'active');
  assert.equal(consumer.reason, null);
  assert.equal(consumer.error, null, 'the old dependency error is cleared on the new activation');
  assert.equal(consumer.quarantined, false);
  assert.deepEqual(consumer.missingDependencies, []);
  assert.equal(starts, 1);
  assert.equal(signals.length, 1);
  assert.notEqual(signals[0], pendingSignal, 'reactivation must use a fresh AbortSignal');
  assert.equal(pendingSignal.aborted, true, 'the superseded pending signal stays aborted');
  assert.equal(signals[0].aborted, false);
  assert.equal(consumer.signal, signals[0]);
  assert.equal(typeof consumer.startedAt, 'number');
  assert.equal(typeof consumer.readyAt, 'number');
  assert.ok(consumer.readyAt >= consumer.startedAt);
  assert.deepEqual(log, ['start:1:A']);

  const entry = kernel.health.snapshot().find((record) => record.id === consumer.id);
  assert.equal(entry.state, 'active');
  assert.equal(entry.reason, null);
  assert.equal(entry.error, null);
  assert.equal(entry.quarantined, false);
  assert.equal(entry.readyAt, consumer.readyAt);
  assert.deepEqual(entry.missingDependencies, []);
});

test('a dependency lost from an active instance is bounded again and later recovery restarts it', async (t) => {
  const kernel = kernelFor(t, { dependencyTimeoutMs: 30 });
  const providerA = kernel.plugin({ name: 'dep-a', apply(ctx) { ctx.provide('dep', { version: 'A' }); } });
  await providerA.whenReady();
  let starts = 0;
  const signals = [];
  const log = [];
  const consumer = kernel.plugin({
    name: 'lossy-consumer',
    inject: ['dep'],
    apply(ctx, config, signal) {
      starts += 1;
      const activation = starts;
      signals.push(signal);
      log.push(`start:${activation}:${ctx.dep.version}`);
      ctx.effect(() => () => log.push(`cleanup:${activation}`));
    },
  });
  await consumer.whenReady();
  assert.equal(starts, 1);
  assert.deepEqual(log, ['start:1:A']);

  await providerA.dispose();
  await until(() => consumer.state === 'pending', 'consumer parked after losing its dependency');
  assert.equal(consumer.error, null);
  assert.equal(consumer.reason, null);
  assert.equal(signals[0].aborted, true);
  assert.deepEqual(consumer.missingDependencies, ['dep']);

  await until(() => consumer.state === 'unavailable', 'unavailable after the dependency stayed missing');
  assert.equal(consumer.reason, 'missing-dependency');
  assert.equal(consumer.error.code, 'DEPENDENCY_TIMEOUT');
  assert.match(consumer.error.message, /missing required dependencies dep/);
  assert.equal(consumer.quarantined, false);
  assert.equal(starts, 1, 'the lost activation never runs again without its dependency');
  await assert.rejects(consumer.whenReady(), (error) => error.code === 'DEPENDENCY_TIMEOUT');

  const providerB = kernel.plugin({ name: 'dep-b', apply(ctx) { ctx.provide('dep', { version: 'B' }); } });
  await providerB.whenReady();
  await consumer.whenReady();
  assert.equal(consumer.state, 'active');
  assert.equal(starts, 2);
  assert.equal(signals.length, 2);
  assert.notEqual(signals[1], signals[0]);
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
  assert.equal(consumer.error, null);
  assert.equal(consumer.reason, null);
  assert.equal(consumer.quarantined, false);
  assert.deepEqual(consumer.missingDependencies, []);
  assert.equal(kernel.ctx.get('dep').version, 'B');
  assert.deepEqual(log, ['start:1:A', 'cleanup:1', 'start:2:B']);
  const entry = kernel.health.snapshot().find((record) => record.id === consumer.id);
  assert.equal(entry.state, 'active');
  assert.equal(entry.error, null);
  assert.equal(entry.reason, null);
});

// Fixed regression (independent review P1-1): releasing ONLY the ctx.provide()
// dispose while the provider fiber stays active moves the consumer
// stopping -> pending with no further event. The deadline must be armed by that
// transition itself, so a first read past the deadline is already unavailable.
test('releasing only the provide effect arms the dependency deadline at loss time (fake timers)', async (t) => {
  const timers = trackTimers(t);
  const kernel = createKernel({ dependencyTimeoutMs: 30 });
  try {
    let releaseProvide;
    let starts = 0;
    const provider = kernel.plugin({
      name: 'provide-owner',
      apply(ctx) { releaseProvide = ctx.provide('svc', { version: 1 }); },
    });
    const consumer = kernel.plugin({
      name: 'provide-release-consumer',
      inject: ['svc'],
      apply() { starts += 1; },
    });
    await consumer.whenReady();
    assert.equal(consumer.state, 'active');
    assert.equal(timers.armed.size, 0, 'no timer is left after activation');

    await releaseProvide();
    await flushMicrotasks();
    assert.equal(provider.state, 'active', 'only the provide effect was released');
    assert.equal(provider.fiber.state, 2);
    assert.equal(kernel.ctx.get('svc'), undefined);
    // No read of the consumer from here: the loss itself must arm the deadline.
    assert.equal(timers.armed.size, 1, 'the dependency deadline is armed when the service disappears');
    assert.deepEqual([...timers.armed.values()].map((record) => record.ms), [30]);

    t.mock.timers.tick(29);
    await flushMicrotasks();
    assert.equal(timers.armed.size, 1);
    t.mock.timers.tick(1);
    await flushMicrotasks();
    assert.equal(timers.armed.size, 0);

    assert.equal(consumer.state, 'unavailable', 'the first read after the deadline already observes unavailable');
    assert.equal(consumer.reason, 'missing-dependency');
    assert.equal(consumer.error.code, 'DEPENDENCY_TIMEOUT');
    assert.match(consumer.error.message, /missing required dependencies svc after waiting 30ms/);
    assert.equal(consumer.quarantined, false);
    assert.equal(consumer.startedAt === null, false, 'the instance had a previous activation');
    assert.equal(starts, 1, 'apply must not run again without the dependency');
    await assert.rejects(consumer.whenReady(), (error) => error.code === 'DEPENDENCY_TIMEOUT');
  } finally {
    await kernel.dispose();
    timers.restore();
  }
});

test('releasing only the provide effect is bounded in real time without any observation', async () => {
  const kernel = createKernel({ dependencyTimeoutMs: 30 });
  try {
    let releaseProvide;
    let starts = 0;
    const signals = [];
    const provider = kernel.plugin({
      name: 'provide-owner',
      apply(ctx) { releaseProvide = ctx.provide('svc', { version: 1 }); },
    });
    const consumer = kernel.plugin({
      name: 'readless-release-consumer',
      inject: ['svc'],
      apply(ctx, config, signal) { starts += 1; signals.push(signal); },
    });
    await consumer.whenReady();
    assert.equal(starts, 1);
    const firstSignal = consumer.signal;
    await releaseProvide();
    assert.equal(provider.state, 'active');
    assert.equal(kernel.ctx.get('svc'), undefined);

    // No read of the consumer for 5x the deadline: the wait must expire on its own.
    await sleep(150);
    assert.equal(consumer.state, 'unavailable');
    assert.equal(consumer.reason, 'missing-dependency');
    assert.equal(consumer.error.code, 'DEPENDENCY_TIMEOUT');
    assert.equal(consumer.quarantined, false);
    assert.equal(starts, 1);
    assert.equal(signals.length, 1);
    assert.equal(firstSignal.aborted, true);
    await assert.rejects(consumer.whenReady(), (error) => error.code === 'DEPENDENCY_TIMEOUT');

    const replacement = kernel.plugin({
      name: 'replacement-provider',
      apply(ctx) { ctx.provide('svc', { version: 2 }); },
    });
    await replacement.whenReady();
    await consumer.whenReady();
    assert.equal(consumer.state, 'active');
    assert.equal(consumer.reason, null);
    assert.equal(consumer.error, null);
    assert.equal(consumer.quarantined, false);
    assert.equal(starts, 2);
    assert.equal(signals.length, 2);
    assert.notEqual(signals[1], firstSignal);
    assert.equal(signals[1].aborted, false);
    assert.equal(kernel.ctx.get('svc').version, 2);
  } finally {
    await kernel.dispose();
  }
});

test('a dependency that arrives before the deadline never flips the instance to unavailable', async (t) => {
  const kernel = kernelFor(t, { dependencyTimeoutMs: 60 });
  let starts = 0;
  const consumer = kernel.plugin({ name: 'early-bird', inject: ['late-svc'], apply() { starts += 1; } });
  assert.equal(consumer.state, 'pending');
  await sleep(10);
  const provider = kernel.plugin({ name: 'late-provider', apply(ctx) { ctx.provide('late-svc', { ok: true }); } });
  await provider.whenReady();
  await consumer.whenReady();
  assert.equal(consumer.state, 'active');
  assert.equal(starts, 1);
  const readyAt = consumer.readyAt;
  // Wait past the original deadline: the cleared timer must not fire.
  await sleep(100);
  assert.equal(consumer.state, 'active');
  assert.equal(consumer.reason, null);
  assert.equal(consumer.error, null);
  assert.equal(consumer.quarantined, false);
  assert.deepEqual(consumer.missingDependencies, []);
  assert.equal(consumer.readyAt, readyAt);
  assert.equal(starts, 1);
  await assert.doesNotReject(consumer.whenReady());
});

test('a partial dependency arrival after the deadline keeps the instance unavailable and refreshes the recorded missing list', async (t) => {
  const kernel = kernelFor(t, { dependencyTimeoutMs: 25 });
  let starts = 0;
  const consumer = kernel.plugin({ name: 'two-deps', inject: ['alpha', 'beta'], apply() { starts += 1; } });
  await until(() => consumer.state === 'unavailable', 'unavailable after both dependencies timed out');
  assert.deepEqual(consumer.missingDependencies, ['alpha', 'beta']);
  assert.match(consumer.error.message, /missing required dependencies alpha, beta after waiting 25ms/);

  const alpha = kernel.plugin({ name: 'alpha-provider', apply(ctx) { ctx.provide('alpha', 1); } });
  await alpha.whenReady();
  assert.equal(consumer.state, 'unavailable', 'beta is still missing, so the instance stays unavailable');
  assert.equal(consumer.reason, 'missing-dependency');
  assert.deepEqual(consumer.missingDependencies, ['beta']);
  assert.match(consumer.error.message, /missing required dependencies beta after waiting 25ms/);
  assert.doesNotMatch(consumer.error.message, /alpha/);
  await assert.rejects(consumer.whenReady(), (error) => (
    error.code === 'DEPENDENCY_TIMEOUT' && /missing required dependencies beta after waiting 25ms/.test(error.message)
  ));
  assert.equal(starts, 0);

  const beta = kernel.plugin({ name: 'beta-provider', apply(ctx) { ctx.provide('beta', 2); } });
  await beta.whenReady();
  await consumer.whenReady();
  assert.equal(consumer.state, 'active');
  assert.equal(consumer.error, null);
  assert.equal(consumer.reason, null);
  assert.deepEqual(consumer.missingDependencies, []);
  assert.equal(starts, 1);
  assert.equal(kernel.ctx.get('alpha') + kernel.ctx.get('beta'), 3);
});

test('dependencyTimeoutMs 0 and null disable the bounded dependency wait', async () => {
  for (const dependencyTimeoutMs of [0, null]) {
    const kernel = createKernel({ dependencyTimeoutMs });
    try {
      let starts = 0;
      const consumer = kernel.plugin({ name: 'unbounded', inject: ['svc'], apply() { starts += 1; } });
      await sleep(40);
      assert.equal(consumer.state, 'pending', `dependencyTimeoutMs=${String(dependencyTimeoutMs)} keeps waiting`);
      assert.equal(consumer.reason, null);
      assert.equal(consumer.error, null);
      assert.equal(consumer.quarantined, false);
      assert.equal(consumer.signal.aborted, false);
      assert.equal(starts, 0);
      const provider = kernel.plugin({ name: 'provider', apply(ctx) { ctx.provide('svc', { ok: true }); } });
      await provider.whenReady();
      await consumer.whenReady();
      assert.equal(consumer.state, 'active');
      assert.equal(starts, 1);
    } finally {
      await kernel.dispose();
    }
  }
});

test('invalid optional declarations are rejected at mount time without consuming a record or id', async (t) => {
  const kernel = kernelFor(t);
  const sparse = ['a', , 'b'];
  const bads = [
    { name: 'bad-optional', optional: 'svc', apply() {} },
    { name: 'bad-optional', optional: null, apply() {} },
    { name: 'bad-optional', optional: [''], apply() {} },
    { name: 'bad-optional', optional: ['   '], apply() {} },
    { name: 'bad-optional', optional: [1], apply() {} },
    { name: 'bad-optional', optional: [null], apply() {} },
    { name: 'bad-optional', optional: ['a', 'a'], apply() {} },
    { name: 'bad-optional', optional: sparse, apply() {} },
    { name: 'bad-optional', inject: ['a'], optional: ['a'], apply() {} },
    { name: 'bad-optional', inject: { a: null }, optional: ['a'], apply() {} },
  ];
  for (const definition of bads) {
    assert.throws(
      () => kernel.plugin(definition),
      (error) => error instanceof KernelError && error.code === 'INVALID_PLUGIN',
      `definition with optional=${JSON.stringify(definition.optional)} must be rejected`,
    );
  }
  function conflictingFunction() {}
  conflictingFunction.inject = ['a'];
  conflictingFunction.optional = ['a'];
  assert.throws(
    () => kernel.plugin(conflictingFunction),
    (error) => error instanceof KernelError && error.code === 'INVALID_PLUGIN',
  );
  assert.deepEqual(kernel.health.snapshot(), []);
  assert.throws(
    () => kernel.onOptionalChange('not a function'),
    (error) => error instanceof KernelError && error.code === 'INVALID_OPTIONAL_LISTENER',
  );
  const ok = kernel.plugin({ name: 'ok', optional: ['svc'], apply() {} });
  assert.equal(ok.id, 'ok#1', 'rejected definitions must not advance the sequence');
  assert.throws(
    () => ok.onOptionalChange(null),
    (error) => error instanceof KernelError && error.code === 'INVALID_OPTIONAL_LISTENER',
  );
  await ok.whenReady();
  assert.equal(ok.state, 'active');
  assert.deepEqual(ok.missingOptional, ['svc']);
});

test('a dependency timeout rejects pending waiters without unhandled rejections and leaves no timer behind', () => {
  const result = runInChild([
    'const nativeSetTimeout = globalThis.setTimeout;',
    'const nativeClearTimeout = globalThis.clearTimeout;',
    'const sleep = (ms) => new Promise((resolve) => nativeSetTimeout(resolve, ms));',
    'const armed = new Map();',
    'globalThis.setTimeout = (fn, ms, ...args) => {',
    '  let handle;',
    '  handle = nativeSetTimeout((...callbackArgs) => { armed.delete(handle); fn(...callbackArgs); }, ms, ...args);',
    '  armed.set(handle, ms);',
    '  return handle;',
    '};',
    'globalThis.clearTimeout = (handle) => { armed.delete(handle); return nativeClearTimeout(handle); };',
    'const timeoutResources = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;',
    'const baselineTimeouts = timeoutResources();',
    'const unhandled = [];',
    'process.on("unhandledRejection", (reason) => { unhandled.push(String((reason && reason.message) || reason)); });',
    'const kernel = createKernel({ dependencyTimeoutMs: 25 });',
    'const consumer = kernel.plugin({ name: "timeout-child", inject: ["svc"], apply() { throw new Error("must not start without svc"); } });',
    'if (armed.size !== 1 || [...armed.values()][0] !== 25) throw new Error("dependency timer was not armed at mount: " + JSON.stringify([...armed.values()]));',
    'let first;',
    'try { await consumer.whenReady(); } catch (error) { first = error; }',
    'if (armed.size !== 0) throw new Error("dependency timer still tracked after the timeout fired: " + JSON.stringify([...armed.values()]));',
    'if (!first || first.code !== "DEPENDENCY_TIMEOUT") throw new Error("unexpected whenReady result: " + (first && first.code));',
    'if (consumer.state !== "unavailable" || consumer.reason !== "missing-dependency") throw new Error("unexpected state: " + consumer.state + "/" + consumer.reason);',
    'const second = await consumer.whenReady().then(() => null, (error) => error);',
    'if (second !== first) throw new Error("a later whenReady did not observe the recorded timeout error");',
    'if (consumer.error.code !== "DEPENDENCY_TIMEOUT") throw new Error("health error missing: " + JSON.stringify(consumer.error));',
    'const parked = kernel.plugin({ name: "parked-child", inject: ["never"], apply() { throw new Error("must not start"); } });',
    'if (armed.size !== 1) throw new Error("parked dependency timer was not armed: " + JSON.stringify([...armed.values()]));',
    'if (parked.state !== "pending") throw new Error("parked plugin did not start pending: " + parked.state);',
    'await parked.dispose();',
    'if (armed.size !== 0) throw new Error("handle.dispose left a tracked timer behind: " + JSON.stringify([...armed.values()]));',
    'if (parked.state !== "stopped") throw new Error("parked plugin did not stop: " + parked.state);',
    'await sleep(70);',
    'if (armed.size !== 0) throw new Error("a disposed plugin left a tracked timer behind: " + JSON.stringify([...armed.values()]));',
    'if (parked.state !== "stopped") throw new Error("a disposed plugin changed state after its deadline: " + parked.state);',
    'await kernel.dispose();',
    'if (armed.size !== 0) throw new Error("kernel.dispose left a tracked timer behind: " + JSON.stringify([...armed.values()]));',
    'await new Promise((resolve) => setImmediate(resolve));',
    'const excessTimeouts = timeoutResources() - baselineTimeouts;',
    'if (excessTimeouts > 0) throw new Error("active Timeout resources above baseline after dispose: " + excessTimeouts);',
    'if (consumer.state !== "stopped" || consumer.error !== null) throw new Error("consumer did not stop cleanly: " + consumer.state + "/" + JSON.stringify(consumer.error));',
    'if (unhandled.length) throw new Error("unhandled rejections: " + unhandled.join(" | "));',
    'console.log("CHILD_OK armed=0 timeoutsAboveBaseline=0");',
  ].join('\n'), 10000);
  assert.equal(
    result.status,
    0,
    `child did not finish cleanly (status=${result.status}, signal=${result.signal}, error=${result.error?.message}): ${result.stderr}`,
  );
  assert.match(result.stdout, /CHILD_OK/);
  assert.doesNotMatch(result.stderr, /UnhandledPromiseRejection|unhandledRejection/i);
});
