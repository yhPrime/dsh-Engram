// Adversarial lifecycle / DI tests for the K0 kernel.
// Independent from kernel-lifecycle.test.js. Tests marked 'Fixed regression' pin
// defects found during the adversarial rounds and now fixed in src; this file is green.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { KernelError, createKernel } from '../src/index.js';

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate, label = 'condition', timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function kernelFor(t, options) {
  const kernel = createKernel(options);
  t.after(async () => { await kernel.dispose(); });
  return kernel;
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

test('createKernel validates options and applies the documented default name', async () => {
  for (const bad of [null, [], 'engram', 42, { name: '' }, { name: '   ' }, { name: 7 }]) {
    assert.throws(() => createKernel(bad), (error) => (
      error instanceof KernelError && error.code === 'INVALID_KERNEL_OPTIONS'
    ));
  }
  const fallback = createKernel();
  const named = createKernel({ name: 'custom-kernel' });
  try {
    assert.equal(fallback.name, 'engram');
    assert.equal(named.name, 'custom-kernel');
    assert.notEqual(fallback.ctx, named.ctx);
  } finally {
    await fallback.dispose();
    await named.dispose();
  }
});

test('invalid plugin definitions throw synchronously without consuming a record or id', async (t) => {
  const kernel = kernelFor(t);
  for (const bad of [null, undefined, 0, '', 'plugin', {}, { apply: 1 }, { apply: null }, [], Symbol('x')]) {
    assert.throws(() => kernel.plugin(bad), (error) => (
      error instanceof KernelError && error.code === 'INVALID_PLUGIN'
    ));
  }
  assert.deepEqual(kernel.health.snapshot(), []);
  const ok = kernel.plugin({ name: 'ok', apply() {} });
  assert.equal(ok.id, 'ok#1', 'rejected definitions must not advance the sequence');
  await ok.whenReady();
});

test('invalid timeoutMs values are rejected at mount time without leaving health records', async (t) => {
  const kernel = kernelFor(t);
  for (const timeoutMs of [-1, -0.5, NaN, Infinity, -Infinity, '10', {}, true, 10n]) {
    assert.throws(() => kernel.plugin({ name: 'bad-timeout', timeoutMs, apply() {} }), (error) => (
      error instanceof KernelError && error.code === 'INVALID_PLUGIN'
    ));
  }
  assert.throws(() => kernel.plugin(Object.assign(function badFn() {}, { timeoutMs: -1 })), (error) => (
    error instanceof KernelError && error.code === 'INVALID_PLUGIN'
  ));
  assert.deepEqual(kernel.health.snapshot(), []);
  const ok = kernel.plugin({ name: 'ok', apply() {} });
  assert.equal(ok.id, 'ok#1');
  await ok.whenReady();
});

test('timeoutMs 0 and null disable the startup timer', async (t) => {
  const kernel = kernelFor(t);
  for (const [name, timeoutMs] of [['zero', 0], ['null', null]]) {
    const handle = kernel.plugin({ name: `no-timeout-${name}`, timeoutMs, async apply() { await sleep(25); } });
    await handle.whenReady();
    assert.equal(handle.state, 'active');
  }
});

// Fixed regression: timeoutMs above the 32-bit timer ceiling used to be accepted and
// then silently clamped to 1ms by Node's setTimeout.
test('timeoutMs above the 32-bit timer ceiling is rejected explicitly', async (t) => {
  const kernel = kernelFor(t);
  for (const timeoutMs of [2 ** 31, 2 ** 31 + 1, Number.MAX_SAFE_INTEGER]) {
    assert.throws(
      () => kernel.plugin({ name: 'huge-timeout', timeoutMs, async apply() { await sleep(30); } }),
      (error) => error instanceof KernelError && error.code === 'INVALID_PLUGIN' && /2147483647/.test(error.message),
    );
  }
  assert.deepEqual(kernel.health.snapshot(), []);
  const max = kernel.plugin({ name: 'max-timeout', timeoutMs: 2_147_483_647, apply() {} });
  await max.whenReady();
  assert.equal(max.state, 'active');
});

test('handles are awaitable thenables across success and failure', async (t) => {
  const kernel = kernelFor(t);
  const good = kernel.plugin({ name: 'good', apply() {} });
  assert.equal(await good, undefined);
  assert.equal(await Promise.resolve(good), undefined);
  assert.equal(await good.then(() => 'ok'), 'ok');

  const thrown = new Error('boom');
  const bad = kernel.plugin({ name: 'bad', apply() { throw thrown; } });
  let finallyCalled = 0;
  await assert.rejects(bad.finally(() => { finallyCalled++; }), (error) => error === thrown);
  assert.equal(finallyCalled, 1);
  assert.equal(await bad.catch((error) => error), thrown);
  await assert.rejects(async () => bad, (error) => error === thrown);
  await assert.rejects(bad.whenReady(), (error) => error === thrown);
  await until(() => bad.state === 'failed', 'bad failed');
  assert.equal(bad.quarantined, true);
});

test('whenReady on a stopped handle rejects with PLUGIN_NOT_ACTIVE', async (t) => {
  const kernel = kernelFor(t);
  const handle = kernel.plugin({ name: 'stopped', apply() {} });
  await handle.whenReady();
  await handle.dispose();
  assert.equal(handle.state, 'stopped');
  for (const attempt of [() => handle.whenReady(), async () => handle]) {
    await assert.rejects(attempt, (error) => (
      error instanceof KernelError && error.code === 'PLUGIN_NOT_ACTIVE'
    ));
  }
});

test('sequential handle.dispose() calls are idempotent and run async cleanup once', async (t) => {
  const kernel = kernelFor(t);
  let cleanups = 0;
  const handle = kernel.plugin({
    name: 'once',
    apply(ctx) { ctx.effect(() => async () => { await sleep(5); cleanups++; }); },
  });
  await handle.whenReady();
  await handle.dispose();
  await handle.dispose();
  assert.equal(cleanups, 1);
  assert.equal(handle.state, 'stopped');
});

// Fixed regression: a concurrent second handle.dispose() used to resolve before the teardown finished.
test('concurrent handle.dispose() calls both wait for async cleanup', async (t) => {
  const kernel = kernelFor(t);
  let cleanups = 0;
  const handle = kernel.plugin({
    name: 'slow-cleanup',
    apply(ctx) { ctx.effect(() => async () => { await sleep(30); cleanups++; }); },
  });
  await handle.whenReady();
  const first = handle.dispose();
  const second = handle.dispose();
  await second;
  assert.equal(handle.state, 'stopped', 'second dispose resolved while the handle was still stopping');
  assert.equal(cleanups, 1, 'second dispose resolved before async cleanup finished');
  await first;
  assert.equal(cleanups, 1);
});

// Fixed regression: handle.dispose() during an in-progress kernel.dispose() used to return before cleanup.
test('handle.dispose() joins an in-progress kernel.dispose() instead of resolving early', async (t) => {
  const kernel = kernelFor(t);
  let cleaned = false;
  const handle = kernel.plugin({
    name: 'slow',
    apply(ctx) { ctx.effect(() => async () => { await sleep(30); cleaned = true; }); },
  });
  await handle.whenReady();
  const kernelDone = kernel.dispose();
  await until(() => handle.state === 'stopping', 'stopping');
  await handle.dispose();
  assert.equal(cleaned, true, 'handle.dispose resolved before the shared cleanup finished');
  await kernelDone;
});

test('a disposer returned by apply runs before earlier ctx.effect cleanups', async (t) => {
  const kernel = kernelFor(t);
  const order = [];
  const handle = kernel.plugin({
    name: 'returns-disposer',
    apply(ctx) {
      ctx.effect(() => () => order.push('effect-1'));
      ctx.effect(() => () => order.push('effect-2'));
      return () => order.push('returned');
    },
  });
  await handle.whenReady();
  await handle.dispose();
  assert.deepEqual(order, ['returned', 'effect-2', 'effect-1']);
});

test('an async disposer returned by an awaited apply is awaited by handle.dispose', async (t) => {
  const kernel = kernelFor(t);
  let cleaned = false;
  const handle = kernel.plugin({
    name: 'async-returned',
    async apply() {
      await sleep(5);
      return async () => { await sleep(15); cleaned = true; };
    },
  });
  await handle.whenReady();
  const pending = handle.dispose();
  assert.equal(cleaned, false);
  await pending;
  assert.equal(cleaned, true);
  assert.equal(handle.state, 'stopped');
});

// Fixed regression: when dispose raced a slow apply, the disposer returned by apply used to be dropped.
test('a disposer returned by apply still runs when dispose races a slow startup', async (t) => {
  const kernel = kernelFor(t);
  const gate = deferred();
  let cleanupRan = false;
  const handle = kernel.plugin({
    name: 'racy-cleanup',
    timeoutMs: 0,
    async apply() { await gate.promise; return () => { cleanupRan = true; }; },
  });
  await sleep(2);
  const disposal = handle.dispose();
  await sleep(5);
  gate.resolve();
  await disposal;
  await sleep(5);
  assert.equal(handle.state, 'stopped');
  assert.equal(cleanupRan, true, 'returned disposer was dropped when apply settled after disposal began');
});

test('dispose waits for an in-flight apply that ignores the abort signal and records no failure', async (t) => {
  const kernel = kernelFor(t);
  const gate = deferred();
  let entered = false;
  let settled = false;
  const handle = kernel.plugin({
    name: 'ignores-abort',
    timeoutMs: 0,
    async apply() { entered = true; await gate.promise; },
  });
  await until(() => entered, 'apply entered');
  const disposal = handle.dispose().then(() => { settled = true; });
  await sleep(10);
  assert.equal(settled, false, 'dispose cannot finish while apply is still pending');
  assert.equal(handle.signal.aborted, true);
  assert.equal(handle.signal.reason.code, 'PLUGIN_DISPOSED');
  gate.resolve();
  await disposal;
  assert.equal(handle.state, 'stopped');
  assert.equal(handle.error, null);
  assert.equal(handle.quarantined, false);
});

test('a plugin that resolves after its startup timeout cannot revive or register cleanup', async (t) => {
  const kernel = kernelFor(t);
  const gate = deferred();
  let cleanupCalled = false;
  const handle = kernel.plugin({
    name: 'late-after-timeout',
    timeoutMs: 15,
    async apply() { await gate.promise; return () => { cleanupCalled = true; }; },
  });
  await assert.rejects(handle.whenReady(), (error) => error.code === 'PLUGIN_TIMEOUT');
  await until(() => handle.state === 'failed', 'failed');
  gate.resolve();
  await sleep(10);
  assert.equal(handle.state, 'failed');
  assert.equal(handle.quarantined, true);
  assert.equal(handle.error.code, 'PLUGIN_TIMEOUT');
  await kernel.dispose();
  assert.equal(cleanupCalled, false);
});

test('a failing plugin still runs registered effects and aborts its signal', async (t) => {
  const kernel = kernelFor(t);
  let cleaned = false;
  let seenSignal;
  const handle = kernel.plugin({
    name: 'fails-after-effect',
    apply(ctx, config, signal) {
      seenSignal = signal;
      ctx.effect(() => () => { cleaned = true; });
      throw new Error('boom');
    },
  });
  await assert.rejects(handle.whenReady(), /boom/);
  await until(() => cleaned && handle.state === 'failed', 'cleanup and failed');
  assert.equal(seenSignal, handle.signal);
  assert.equal(handle.signal.aborted, true);
  assert.equal(handle.signal.reason.message, 'boom');
  assert.equal(handle.quarantined, true);
  assert.deepEqual(handle.error, { name: 'Error', message: 'boom' });
});

test('kernel.dispose aborts active signals, awaits async cleanup, and rejects new mounts immediately', async (t) => {
  const kernel = kernelFor(t);
  let cleanups = 0;
  let aborted = false;
  const handle = kernel.plugin({
    name: 'slow',
    apply(ctx, config, signal) {
      signal.addEventListener('abort', () => { aborted = true; });
      ctx.effect(() => async () => { await sleep(20); cleanups++; });
    },
  });
  await handle.whenReady();
  const first = kernel.dispose();
  assert.throws(() => kernel.plugin({ name: 'after', apply() {} }), (error) => (
    error instanceof KernelError && error.code === 'KERNEL_DISPOSED'
  ));
  const second = kernel.dispose();
  await Promise.all([first, second]);
  assert.equal(cleanups, 1);
  assert.equal(aborted, true);
  assert.equal(handle.signal.aborted, true);
  assert.equal(handle.state, 'stopped');
});

// Fixed regression: kernel.dispose() used to leave the signal of a pending instance un-aborted.
test('kernel.dispose aborts the signal of a plugin destroyed while still pending', async (t) => {
  const kernel = kernelFor(t);
  let started = 0;
  const handle = kernel.plugin({ name: 'pending-on-dep', inject: ['missing'], apply() { started++; } });
  await sleep(5);
  assert.equal(handle.state, 'pending');
  await kernel.dispose();
  assert.equal(handle.state, 'stopped');
  assert.equal(started, 0);
  assert.equal(handle.signal.aborted, true, 'pending instance was destroyed but its signal was never aborted');
  assert.ok(handle.signal.reason instanceof KernelError);
  assert.equal(handle.signal.reason?.code, 'PLUGIN_DISPOSED');
  assert.equal(handle.signal.reason?.message, `plugin disposed: ${handle.id}`);
});

// Fixed regression: kernel.dispose() called right after plugin() used to let apply run during shutdown.
test('kernel.dispose() cancels a just-mounted plugin before its apply runs', async (t) => {
  const kernel = kernelFor(t);
  let started = 0;
  const handle = kernel.plugin({ name: 'just-mounted', apply() { started++; } });
  await kernel.dispose();
  await sleep(5);
  assert.equal(started, 0, 'apply ran after kernel.dispose() was requested');
  assert.equal(handle.state, 'stopped');
});

test('handle.dispose() called synchronously after mount prevents apply from running', async (t) => {
  const kernel = kernelFor(t);
  let started = 0;
  const handle = kernel.plugin({ name: 'never', apply() { started++; } });
  await handle.dispose();
  await sleep(5);
  assert.equal(started, 0);
  assert.equal(handle.state, 'stopped');
  await assert.rejects(handle.whenReady(), (error) => error.code === 'PLUGIN_NOT_ACTIVE');
});

test('a dependent restarts with the replacement service and a fresh signal after its provider is disposed', async (t) => {
  const kernel = kernelFor(t);
  const log = [];
  const signals = [];
  const providerA = kernel.plugin({ name: 'provider-a', apply(ctx) { ctx.provide('dep', { version: 'A' }); } });
  await providerA.whenReady();
  const consumer = kernel.plugin({
    name: 'consumer',
    inject: { dep: null },
    apply(ctx, config, signal) {
      const version = ctx.dep.version;
      signals.push(signal);
      log.push(`start:${version}`);
      ctx.effect(() => () => log.push(`cleanup:${version}`));
    },
  });
  await consumer.whenReady();
  assert.deepEqual(log, ['start:A']);
  await providerA.dispose();
  await until(() => consumer.state === 'pending', 'consumer pending');
  assert.equal(signals[0].aborted, true);
  const providerB = kernel.plugin({ name: 'provider-b', apply(ctx) { ctx.provide('dep', { version: 'B' }); } });
  await providerB.whenReady();
  await until(() => consumer.state === 'active' && signals.length === 2, 'consumer restarted');
  assert.deepEqual(log, ['start:A', 'cleanup:A', 'start:B']);
  assert.equal(signals[1].aborted, false);
  assert.notEqual(signals[1], signals[0]);
  assert.equal(kernel.ctx.get('dep').version, 'B');
});

test('a provider that throws after ctx.provide leaves the service unavailable and the dependent pending', async (t) => {
  const kernel = kernelFor(t);
  let consumerStarts = 0;
  const consumer = kernel.plugin({ name: 'consumer', inject: ['svc'], apply() { consumerStarts++; } });
  const bad = kernel.plugin({
    name: 'bad-provider',
    apply(ctx) { ctx.provide('svc', { v: 1 }); throw new Error('provider boom'); },
  });
  await assert.rejects(bad.whenReady(), /provider boom/);
  await until(() => bad.state === 'failed', 'bad provider failed');
  await sleep(10);
  assert.equal(consumer.state, 'pending');
  assert.equal(consumerStarts, 0);
  assert.equal(kernel.ctx.get('svc'), undefined);
  const good = kernel.plugin({ name: 'good-provider', apply(ctx) { ctx.provide('svc', { v: 2 }); } });
  await good.whenReady();
  await consumer.whenReady();
  assert.equal(consumerStarts, 1);
  assert.deepEqual(kernel.ctx.get('svc'), { v: 2 });
});

test('a failed dependent is not automatically restarted when its dependency is replaced', async (t) => {
  const kernel = kernelFor(t);
  let starts = 0;
  const first = kernel.plugin({ name: 'p1', apply(ctx) { ctx.provide('d', 1); } });
  await first.whenReady();
  const consumer = kernel.plugin({
    name: 'c',
    inject: ['d'],
    apply() { starts++; throw new Error('dependent boom'); },
  });
  await assert.rejects(consumer.whenReady(), /dependent boom/);
  await until(() => consumer.state === 'failed', 'consumer failed');
  await first.dispose();
  await sleep(10);
  assert.equal(consumer.state, 'failed');
  const second = kernel.plugin({ name: 'p2', apply(ctx) { ctx.provide('d', 2); } });
  await second.whenReady();
  await sleep(20);
  assert.equal(consumer.state, 'failed');
  assert.equal(starts, 1);
  assert.equal(consumer.quarantined, true);
});

test('disposing a provider waits for its dependent async cleanup before settling', async (t) => {
  const kernel = kernelFor(t);
  const gate = deferred();
  let cleanupStarted = false;
  let providerDisposed = false;
  const provider = kernel.plugin({ name: 'provider', apply(ctx) { ctx.provide('d', { v: 1 }); } });
  await provider.whenReady();
  const dependent = kernel.plugin({
    name: 'dependent',
    inject: ['d'],
    apply(ctx) { ctx.effect(() => async () => { cleanupStarted = true; await gate.promise; }); },
  });
  await dependent.whenReady();
  const disposal = provider.dispose().then(() => { providerDisposed = true; });
  await until(() => cleanupStarted, 'dependent cleanup started');
  await sleep(5);
  assert.equal(providerDisposed, false, 'provider disposal resolved before dependent cleanup finished');
  gate.resolve();
  await disposal;
  assert.equal(providerDisposed, true);
  await until(() => dependent.state === 'pending', 'dependent pending');
});

test('ctx.isolate keeps per-scope service provisions out of the root and sibling scopes', async (t) => {
  const kernel = kernelFor(t);
  const seen = [];
  const children = [];
  const mountScope = (name, value) => kernel.plugin({
    name,
    apply(ctx) {
      const scoped = ctx.isolate('token');
      scoped.provide('token', value);
      children.push(scoped.plugin({
        name: `${name}-child`,
        inject: ['token'],
        apply(child) { seen.push(`${name}:${child.token}`); },
      }));
    },
  });
  const a = mountScope('scope-a', 'A');
  await a.whenReady();
  const b = mountScope('scope-b', 'B');
  await b.whenReady();
  await until(() => seen.length === 2, 'both scoped children started');
  assert.deepEqual(seen, ['scope-a:A', 'scope-b:B']);
  assert.equal(kernel.ctx.get('token'), undefined);
  await a.dispose();
  assert.equal(a.state, 'stopped');
  assert.equal(b.state, 'active');
  assert.equal(kernel.ctx.get('token'), undefined);
});

test('multiple plugin instances sharing a name get distinct ids and independent lifecycles', async (t) => {
  const kernel = kernelFor(t);
  let calls = 0;
  const signals = [];
  const shared = function shared(ctx, config, signal) { calls++; signals.push(signal); };
  const a = kernel.plugin(shared);
  const b = kernel.plugin(shared);
  await Promise.all([a.whenReady(), b.whenReady()]);
  assert.equal(a.id, 'shared#1');
  assert.equal(b.id, 'shared#2');
  assert.notEqual(a.signal, b.signal);
  assert.equal(calls, 2);
  assert.deepEqual(
    kernel.health.snapshot().map((entry) => `${entry.id}:${entry.state}`),
    ['shared#1:active', 'shared#2:active'],
  );
  await a.dispose();
  assert.equal(a.state, 'stopped');
  assert.equal(b.state, 'active');
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
  await b.dispose();
  assert.equal(b.state, 'stopped');
  assert.ok(kernel.health.snapshot().every((entry) => entry.state === 'stopped'));
});

test('two kernels with the same name keep separate records and teardown', async () => {
  const a = createKernel({ name: 'same' });
  const b = createKernel({ name: 'same' });
  const h1 = a.plugin({ name: 'p', apply() {} });
  const h2 = b.plugin({ name: 'p', apply() {} });
  await Promise.all([h1.whenReady(), h2.whenReady()]);
  assert.equal(h1.id, 'p#1');
  assert.equal(h2.id, 'p#1');
  assert.notEqual(h1.signal, h2.signal);
  await a.dispose();
  assert.equal(h1.state, 'stopped');
  assert.equal(h2.state, 'active');
  assert.equal(a.health.snapshot()[0].state, 'stopped');
  assert.equal(b.health.snapshot()[0].state, 'active');
  await b.dispose();
  assert.equal(h2.state, 'stopped');
});

test('failed health errors are sanitized to name/message/code/issues only', async (t) => {
  const kernel = kernelFor(t);
  const raw = new TypeError('bad input');
  raw.code = 'E_BAD_INPUT';
  raw.status = 500;
  raw.details = { issues: ['first', { field: 'x' }], secret: 'drop' };
  raw.cause = new Error('root cause');
  const handle = kernel.plugin({ name: 'shape', apply() { throw raw; } });
  await assert.rejects(handle.whenReady(), (error) => error === raw);
  await until(() => handle.state === 'failed', 'failed');
  const expected = { name: 'TypeError', message: 'bad input', code: 'E_BAD_INPUT', issues: ['first', { field: 'x' }] };
  assert.deepEqual(handle.error, expected);
  assert.deepEqual(kernel.health.snapshot()[0].error, expected);
  for (const hidden of ['stack', 'cause', 'status', 'details']) {
    assert.equal(hidden in handle.error, false, `${hidden} must not leak into the health error`);
  }

  const numericCode = kernel.plugin({
    name: 'numeric-code',
    apply() { throw Object.assign(new Error('numeric'), { code: 42, details: { issues: 'not-an-array' } }); },
  });
  await assert.rejects(numericCode.whenReady(), /numeric/);
  await until(() => numericCode.state === 'failed', 'numeric failed');
  assert.deepEqual(numericCode.error, { name: 'Error', message: 'numeric' });

  const prim = kernel.plugin({ name: 'primitive', apply() { throw 'plain failure'; } });
  await assert.rejects(prim.whenReady());
  await until(() => prim.state === 'failed', 'primitive failed');
  assert.deepEqual(prim.error, { name: 'Error', message: 'plain failure' });
});

test('health snapshots are detached at the top level and handle.error returns a fresh object', async (t) => {
  const kernel = kernelFor(t);
  const gate = deferred();
  const waiting = kernel.plugin({ name: 'pending-here', apply() { return gate.promise; } });
  await until(() => waiting.state === 'starting', 'starting');
  const snap = kernel.health.snapshot();
  snap[0].state = 'active';
  snap[0].name = 'mutated';
  snap.push({ id: 'ghost' });
  assert.equal(kernel.health.snapshot().length, 1);
  assert.equal(kernel.health.snapshot()[0].name, 'pending-here');
  assert.equal(kernel.health.snapshot()[0].state, 'starting');
  assert.equal(waiting.state, 'starting');
  gate.resolve();
  await waiting.whenReady();

  const failed = kernel.plugin({ name: 'bad', apply() { throw new Error('boom'); } });
  await assert.rejects(failed.whenReady(), /boom/);
  await until(() => failed.state === 'failed', 'failed');
  const borrowed = failed.error;
  borrowed.message = 'mutated';
  borrowed.name = 'Mutated';
  assert.equal(failed.error.message, 'boom');
  assert.equal(failed.error.name, 'Error');
  assert.notEqual(failed.error, borrowed);
});

// Fixed regression: error.issues used to be shared between the record, handle.error and snapshots.
test('mutating error.issues in a health snapshot cannot corrupt later snapshots', async (t) => {
  const kernel = kernelFor(t);
  const raw = new Error('with issues');
  raw.details = { issues: ['only', { nested: { v: 1 } }] };
  const handle = kernel.plugin({ name: 'issues', apply() { throw raw; } });
  await assert.rejects(handle.whenReady(), (error) => error === raw);
  await until(() => handle.state === 'failed', 'failed');
  const snap = kernel.health.snapshot();
  snap[0].error.issues.push('injected');
  snap[0].error.issues[1].nested.v = 99;
  assert.deepEqual(
    kernel.health.snapshot()[0].error.issues,
    ['only', { nested: { v: 1 } }],
    'snapshot mutation leaked into the kernel record',
  );
  const borrowed = handle.error;
  borrowed.issues.push('also-injected');
  borrowed.issues[1].nested.v = 42;
  assert.deepEqual(
    kernel.health.snapshot()[0].error.issues,
    ['only', { nested: { v: 1 } }],
    'handle.error mutation leaked into the kernel record',
  );
});

test('a startup timeout is surfaced as a KernelError summary with id and duration', async (t) => {
  const kernel = kernelFor(t);
  let seenSignal;
  const handle = kernel.plugin({
    name: 'slow',
    timeoutMs: 15,
    apply(ctx, config, signal) { seenSignal = signal; return new Promise(() => {}); },
  });
  await assert.rejects(handle.whenReady(), (error) => error instanceof KernelError && error.code === 'PLUGIN_TIMEOUT');
  await until(() => handle.state === 'failed', 'failed');
  assert.equal(handle.error.name, 'KernelError');
  assert.equal(handle.error.code, 'PLUGIN_TIMEOUT');
  assert.match(handle.error.message, /slow#1/);
  assert.match(handle.error.message, /15ms/);
  assert.equal('issues' in handle.error, false);
  assert.equal('stack' in handle.error, false);
  assert.deepEqual(kernel.health.snapshot()[0].error, handle.error);
  assert.equal(seenSignal, handle.signal);
  assert.equal(seenSignal.aborted, true);
  assert.equal(seenSignal.reason.code, 'PLUGIN_TIMEOUT');
});

test('whenReady on a pending plugin waits for its dependency instead of rejecting', async (t) => {
  const kernel = kernelFor(t);
  let starts = 0;
  let settled = false;
  let rejection = null;
  const consumer = kernel.plugin({ name: 'waiting', inject: ['svc'], apply() { starts++; } });
  const ready = consumer.whenReady().then(
    () => { settled = true; },
    (error) => { settled = true; rejection = error; },
  );
  await sleep(20);
  assert.equal(settled, false, 'whenReady rejected while the dependency was still missing');
  assert.equal(consumer.state, 'pending');
  assert.equal(starts, 0);
  const provider = kernel.plugin({ name: 'provider', apply(ctx) { ctx.provide('svc', { ok: true }); } });
  await provider.whenReady();
  await ready;
  assert.equal(settled, true);
  assert.equal(rejection, null);
  assert.equal(consumer.state, 'active');
  assert.equal(starts, 1);
});

test('whenReady on a starting plugin waits for its async apply to settle', async (t) => {
  const kernel = kernelFor(t);
  const gate = deferred();
  let settled = false;
  const handle = kernel.plugin({ name: 'slow-start', async apply() { await gate.promise; } });
  const ready = handle.whenReady().then(() => { settled = true; });
  await until(() => handle.state === 'starting', 'starting');
  await sleep(10);
  assert.equal(settled, false, 'whenReady resolved before apply finished');
  gate.resolve();
  await ready;
  assert.equal(settled, true);
  assert.equal(handle.state, 'active');
});

test('whenReady waiters on a pending plugin reject with PLUGIN_NOT_ACTIVE when it is disposed', async (t) => {
  const kernel = kernelFor(t);
  const handle = kernel.plugin({ name: 'never-ready', inject: ['missing'], apply() {} });
  const byHandle = handle.whenReady().then(() => null, (error) => error);
  await sleep(5);
  await handle.dispose();
  const handleError = await byHandle;
  assert.ok(handleError instanceof KernelError);
  assert.equal(handleError.code, 'PLUGIN_NOT_ACTIVE');
  assert.equal(handle.state, 'stopped');

  const other = kernel.plugin({ name: 'kernel-never-ready', inject: ['missing'], apply() {} });
  const byKernel = other.whenReady().then(() => null, (error) => error);
  await sleep(5);
  await kernel.dispose();
  const kernelError = await byKernel;
  assert.ok(kernelError instanceof KernelError);
  assert.equal(kernelError.code, 'PLUGIN_NOT_ACTIVE');
  assert.equal(other.state, 'stopped');
});

test('a timeout after its dependency is withdrawn during startup leaves pending health clean and reactivation works', async (t) => {
  const kernel = kernelFor(t);
  let starts = 0;
  let firstStarted = false;
  const signals = [];
  const provider = kernel.plugin({ name: 'provider', apply(ctx) { ctx.provide('dep', { v: 1 }); } });
  await provider.whenReady();
  const consumer = kernel.plugin({
    name: 'consumer',
    timeoutMs: 40,
    inject: ['dep'],
    apply(ctx, config, signal) {
      starts++;
      signals.push(signal);
      if (starts === 1) {
        firstStarted = true;
        return new Promise(() => {});
      }
    },
  });
  await until(() => firstStarted, 'first activation entered');
  await provider.dispose();
  await until(() => consumer.state === 'pending', 'consumer parked after its dependency was withdrawn');
  assert.equal(consumer.quarantined, false);
  assert.equal(consumer.error, null, 'pending health kept the superseded timeout error');
  const parked = kernel.health.snapshot().find((entry) => entry.id === consumer.id);
  assert.equal(parked.state, 'pending');
  assert.equal(parked.error, null);
  assert.equal(parked.readyAt, null);
  assert.equal(consumer.signal, signals[0]);
  assert.equal(consumer.signal.aborted, true);
  assert.equal(consumer.signal.reason.code, 'PLUGIN_TIMEOUT', 'the superseded activation should have ended through its timeout');

  await sleep(5);
  const replacement = kernel.plugin({ name: 'replacement', apply(ctx) { ctx.provide('dep', { v: 2 }); } });
  await replacement.whenReady();
  await consumer.whenReady();
  assert.equal(consumer.state, 'active');
  assert.equal(starts, 2);
  assert.equal(consumer.error, null);
  assert.equal(consumer.quarantined, false);
  assert.equal(kernel.health.snapshot().find((entry) => entry.id === consumer.id).error, null);
  assert.equal(signals[1].aborted, false);
  assert.notEqual(signals[1], signals[0]);
});

test('a late apply throw after its dependency is withdrawn during startup leaves pending health clean and reactivation works', async (t) => {
  const kernel = kernelFor(t);
  let starts = 0;
  let firstStarted = false;
  const gate = deferred();
  const signals = [];
  const provider = kernel.plugin({ name: 'provider', apply(ctx) { ctx.provide('dep', { v: 1 }); } });
  await provider.whenReady();
  const consumer = kernel.plugin({
    name: 'consumer',
    inject: ['dep'],
    apply(ctx, config, signal) {
      starts++;
      signals.push(signal);
      if (starts === 1) {
        firstStarted = true;
        return gate.promise.then(() => { throw new Error('late apply boom'); });
      }
    },
  });
  await until(() => firstStarted, 'first activation entered');
  const disposing = provider.dispose();
  await sleep(5);
  gate.resolve();
  await disposing;
  await until(() => consumer.state === 'pending', 'consumer parked after its dependency was withdrawn');
  assert.equal(consumer.quarantined, false);
  assert.equal(consumer.error, null, 'pending health kept the error from the superseded activation');
  const parked = kernel.health.snapshot().find((entry) => entry.id === consumer.id);
  assert.equal(parked.state, 'pending');
  assert.equal(parked.error, null);
  assert.equal(parked.readyAt, null);
  assert.equal(signals[0].aborted, true);

  await sleep(5);
  const replacement = kernel.plugin({ name: 'replacement', apply(ctx) { ctx.provide('dep', { v: 2 }); } });
  await replacement.whenReady();
  await consumer.whenReady();
  assert.equal(consumer.state, 'active');
  assert.equal(starts, 2);
  assert.equal(consumer.error, null);
  assert.equal(consumer.quarantined, false);
  assert.equal(kernel.health.snapshot().find((entry) => entry.id === consumer.id).error, null);
  assert.equal(signals[1].aborted, false);
  assert.notEqual(signals[1], signals[0]);
});

test('async normalizeConfig is rejected explicitly before apply runs', async (t) => {
  const kernel = kernelFor(t);
  let applyCalls = 0;
  const handle = kernel.plugin({
    name: 'async-normalize',
    async normalizeConfig(raw) { return raw; },
    apply() { applyCalls++; },
  });
  await assert.rejects(handle.whenReady(), (error) => (
    error instanceof KernelError && error.code === 'PLUGIN_CONFIG_INVALID'
  ));
  await until(() => handle.state === 'failed', 'failed');
  assert.equal(applyCalls, 0);
  assert.equal(handle.quarantined, true);
  assert.deepEqual(handle.error, {
    name: 'KernelError',
    message: 'normalizeConfig must return synchronously, not a promise',
    code: 'PLUGIN_CONFIG_INVALID',
  });
  assert.deepEqual(kernel.health.snapshot()[0].error, handle.error);

  let thenableApply = 0;
  const thenable = kernel.plugin({
    name: 'thenable-normalize',
    normalizeConfig() { return { then(resolve) { resolve('value'); } }; },
    apply() { thenableApply++; },
  });
  await assert.rejects(thenable.whenReady(), (error) => error.code === 'PLUGIN_CONFIG_INVALID');
  await until(() => thenable.state === 'failed', 'thenable failed');
  assert.equal(thenableApply, 0);

  let seen;
  const good = kernel.plugin({
    name: 'sync-normalize',
    normalizeConfig(raw) { return raw + 1; },
    apply(ctx, config) { seen = config; },
  }, 41);
  await good.whenReady();
  assert.equal(seen, 42);
});

test('startedAt and readyAt track each activation, clear readiness while pending, and match health', async (t) => {
  const kernel = kernelFor(t);
  const gate = deferred();
  let starts = 0;
  const consumer = kernel.plugin({
    name: 'timestamps',
    inject: ['ts-dep'],
    async apply() { starts++; if (starts === 1) await gate.promise; else await sleep(8); },
  });
  const find = () => kernel.health.snapshot().find((entry) => entry.id === consumer.id);
  assert.equal(consumer.state, 'pending');
  assert.equal(consumer.startedAt, null);
  assert.equal(consumer.readyAt, null);
  assert.deepEqual([find().startedAt, find().readyAt], [null, null]);

  const firstProvider = kernel.plugin({ name: 'ts-provider', apply(ctx) { ctx.provide('ts-dep', 1); } });
  await firstProvider.whenReady();
  await until(() => consumer.state === 'starting', 'consumer starting');
  const firstStartedAt = consumer.startedAt;
  assert.equal(typeof firstStartedAt, 'number');
  assert.equal(consumer.readyAt, null);
  assert.equal(find().startedAt, firstStartedAt);
  assert.equal(find().readyAt, null);

  gate.resolve();
  await consumer.whenReady();
  const firstReadyAt = consumer.readyAt;
  assert.equal(typeof firstReadyAt, 'number');
  assert.ok(firstReadyAt >= firstStartedAt, 'readyAt must not precede startedAt');
  assert.equal(consumer.startedAt, firstStartedAt);
  assert.equal(find().readyAt, firstReadyAt);

  await sleep(8);
  await firstProvider.dispose();
  await until(() => consumer.state === 'pending', 'consumer pending');
  assert.equal(consumer.readyAt, null, 'pending activation is not ready');
  assert.equal(consumer.startedAt, firstStartedAt, 'startedAt keeps the last activation start while pending');
  assert.equal(find().readyAt, null);
  assert.equal(find().startedAt, firstStartedAt);

  await sleep(8);
  const secondProvider = kernel.plugin({ name: 'ts-provider-2', apply(ctx) { ctx.provide('ts-dep', 2); } });
  await secondProvider.whenReady();
  await consumer.whenReady();
  assert.equal(consumer.state, 'active');
  assert.ok(consumer.startedAt > firstStartedAt, 'a new activation must get a fresh startedAt');
  assert.ok(consumer.readyAt >= consumer.startedAt, 'readyAt must not precede startedAt');
  assert.ok(consumer.readyAt > firstReadyAt, 'a new activation must refresh readyAt');
  assert.equal(find().startedAt, consumer.startedAt);
  assert.equal(find().readyAt, consumer.readyAt);
});

test('a failed reactivation reports the new startedAt, a null readyAt and the new error', async (t) => {
  const kernel = kernelFor(t);
  let starts = 0;
  const provider = kernel.plugin({ name: 'provider', apply(ctx) { ctx.provide('dep', 1); } });
  await provider.whenReady();
  const consumer = kernel.plugin({
    name: 'fails-second',
    inject: ['dep'],
    apply() { starts++; if (starts === 2) throw new Error('second activation boom'); },
  });
  await consumer.whenReady();
  const firstStartedAt = consumer.startedAt;
  const firstReadyAt = consumer.readyAt;
  await sleep(8);
  await provider.dispose();
  await until(() => consumer.state === 'pending', 'pending');
  await sleep(8);
  const replacement = kernel.plugin({ name: 'replacement', apply(ctx) { ctx.provide('dep', 2); } });
  await replacement.whenReady();
  await until(() => consumer.state === 'failed', 'second activation failed');
  assert.equal(starts, 2);
  assert.ok(consumer.startedAt > firstStartedAt, 'failed activation must have its own startedAt');
  assert.equal(consumer.readyAt, null, 'a failed activation must not keep the previous readyAt');
  assert.ok(firstReadyAt !== null);
  assert.equal(consumer.quarantined, true);
  assert.deepEqual(consumer.error, { name: 'Error', message: 'second activation boom' });
  const entry = kernel.health.snapshot().find((e) => e.id === consumer.id);
  assert.equal(entry.startedAt, consumer.startedAt);
  assert.equal(entry.readyAt, null);
  assert.equal(entry.state, 'failed');
  await assert.rejects(consumer.whenReady(), /second activation boom/);
});

// Fixed regression: whenReady() used to wake every waiter on every _syncRecord(); two
// or more concurrent waiters on a pending plugin woke each other forever in a
// microtask loop, starving timers so the dependency provider could never be mounted.
// Kept in a child process because the old livelock would hang this whole test file.
test('two concurrent whenReady() waiters on a pending plugin do not livelock the event loop', () => {
  const result = runInChild([
    'const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));',
    'const kernel = createKernel();',
    'let starts = 0;',
    "const handle = kernel.plugin({ name: 'pending', inject: ['svc'], apply() { starts++; } });",
    'const first = handle.whenReady();',
    'const second = handle.whenReady();',
    'await sleep(20);',
    "const provider = kernel.plugin({ name: 'provider', apply(ctx) { ctx.provide('svc', 1); } });",
    'await provider.whenReady();',
    'await Promise.all([first, second]);',
    'await sleep(1);',
    "if (starts !== 1) throw new Error('unexpected start count: ' + starts);",
    'await kernel.dispose();',
    "console.log('CHILD_OK');",
  ].join('\n'), 10000);
  assert.equal(
    result.status,
    0,
    `child did not finish cleanly (status=${result.status}, signal=${result.signal}, error=${result.error?.message}): ${result.stderr}`,
  );
  assert.match(result.stdout, /CHILD_OK/);
});

test('concurrent whenReady() waiters both resolve for a timer-based slow startup', async (t) => {
  const kernel = kernelFor(t);
  let starts = 0;
  const handle = kernel.plugin({
    name: 'slow-timer',
    async apply() { starts++; await sleep(30); },
  });
  await Promise.all([handle.whenReady(), handle.whenReady()]);
  assert.equal(handle.state, 'active');
  assert.equal(starts, 1);
});

test('concurrent whenReady() waiters both resolve when the dependency arrives later', async (t) => {
  const kernel = kernelFor(t);
  let starts = 0;
  const consumer = kernel.plugin({ name: 'waiting-twice', inject: ['late-svc'], apply() { starts++; } });
  const waiters = Promise.all([consumer.whenReady(), consumer.whenReady()]);
  await sleep(15);
  assert.equal(consumer.state, 'pending');
  assert.equal(starts, 0);
  const provider = kernel.plugin({ name: 'late-provider', apply(ctx) { ctx.provide('late-svc', 1); } });
  await provider.whenReady();
  await waiters;
  assert.equal(consumer.state, 'active');
  assert.equal(starts, 1);
});

test('switchTo with a function provider id throws KernelError and audits a string id', async (t) => {
  const kernel = kernelFor(t);
  const slot = kernel.capabilities.defineSlot({
    id: 'adversarial.function-switch',
    contract: { id: 'adversarial.contract', version: '1.0.0' },
  });
  slot.offer({ id: 'provider-a', contract: { id: 'adversarial.contract', version: '1.0.0' }, value: 1 });
  const unknown = () => {};
  assert.throws(
    () => slot.switchTo(unknown),
    (error) => error instanceof KernelError && error.code === 'CAPABILITY_UNKNOWN_PROVIDER',
  );
  const rejected = kernel.audit.list().at(-1);
  assert.equal(rejected.type, 'capability.rejected');
  assert.equal(rejected.reason, 'unknown-provider');
  assert.equal(rejected.providerId, String(unknown));
  assert.equal(slot.activeId, 'provider-a');
});

// Fixed regression: switchTo(Symbol) used to throw TypeError while formatting the
// unknown-provider error. It now builds KernelError after safely stringifying the id.
test('switchTo with a Symbol provider id throws KernelError rather than TypeError', async (t) => {
  const kernel = kernelFor(t);
  const slot = kernel.capabilities.defineSlot({
    id: 'adversarial.symbol-switch',
    contract: { id: 'adversarial.contract', version: '1.0.0' },
  });
  slot.offer({ id: 'provider-a', contract: { id: 'adversarial.contract', version: '1.0.0' }, value: 1 });
  assert.throws(
    () => slot.switchTo(Symbol('nope')),
    (error) => error instanceof KernelError && error.code === 'CAPABILITY_UNKNOWN_PROVIDER',
  );
  const rejected = kernel.audit.list().at(-1);
  assert.equal(rejected.type, 'capability.rejected');
  assert.equal(rejected.reason, 'unknown-provider');
  assert.equal(typeof rejected.providerId, 'string');
  assert.equal(slot.activeId, 'provider-a');
});


// Fixed regression: a rejecting async normalizeConfig used to leave an unhandled
// rejection when the kernel threw PLUGIN_CONFIG_INVALID. The thenable is now observed.
test('an async normalizeConfig that rejects is rejected without an unhandled rejection', () => {
  const result = runInChild([
    'const kernel = createKernel();',
    "const handle = kernel.plugin({ name: 'async-normalize-reject', async normalizeConfig() { throw new Error('async config boom'); }, apply() {} });",
    'let code;',
    'try { await handle.whenReady(); } catch (error) { code = error.code; }',
    "if (code !== 'PLUGIN_CONFIG_INVALID') throw new Error('unexpected code: ' + code);",
    'await new Promise((resolve) => setTimeout(resolve, 20));',
    'await kernel.dispose();',
    "console.log('CHILD_OK');",
  ].join('\n'), 10000);
  assert.equal(
    result.status,
    0,
    `child exited with status=${result.status} (signal=${result.signal}); stderr: ${result.stderr}`,
  );
  assert.match(result.stdout, /CHILD_OK/);
});
