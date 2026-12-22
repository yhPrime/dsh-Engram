// plan: a Kernel wraps one private Cordis core context and adds health, cancellation,
// capability slots, contracts and switch validation. It knows no domain pack.
import { Context } from './vendor/cordis-core.js';
import { AuditLog } from './audit.js';
import { CapabilityRegistry } from './capability.js';
import { ContractRegistry, KernelError } from './contract.js';
import { FeatureSwitchManifest } from './switch-manifest.js';

// These numeric values are the vendored Cordis 4.2.1 Fiber state order.
const STATE_BY_CODE = ['pending', 'starting', 'active', 'failed', 'stopped', 'stopping'];
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

function copyIssues(issues) {
  return issues.map((issue) => {
    if (issue && typeof issue === 'object') {
      try {
        return structuredClone(issue);
      } catch {
        return { ...issue };
      }
    }
    return issue;
  });
}

function cloneErrorInfo(error) {
  if (error === null) return null;
  const copy = { ...error };
  if (Array.isArray(error.issues)) copy.issues = copyIssues(error.issues);
  return copy;
}

function asErrorInfo(error) {
  if (error && typeof error === 'object') {
    const info = {
      name: typeof error.name === 'string' ? error.name : 'Error',
      message: typeof error.message === 'string' ? error.message : String(error),
    };
    if (typeof error.code === 'string') info.code = error.code;
    if (Array.isArray(error.details?.issues)) info.issues = copyIssues(error.details.issues);
    return info;
  }
  return { name: 'Error', message: String(error) };
}

function normalizeDefinition(definition) {
  if (typeof definition === 'function') {
    return {
      name: definition.name || 'anonymous',
      inject: definition.inject,
      timeoutMs: definition.timeoutMs,
      normalizeConfig: definition.normalizeConfig,
      apply: (ctx, config, signal) => definition(ctx, config, signal),
    };
  }
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)
    || typeof definition.apply !== 'function') {
    throw new KernelError('INVALID_PLUGIN', 'plugin must be a function or an object with apply(ctx, config, signal)');
  }
  return { ...definition, name: definition.name || 'anonymous', apply: definition.apply.bind(definition) };
}

function validateTimeout(value) {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (value === null || value === 0) return 0;
  if (!Number.isFinite(value) || value < 0 || value > MAX_TIMER_DELAY_MS) {
    throw new KernelError('INVALID_PLUGIN', 'timeoutMs must be between 0 and 2147483647 milliseconds');
  }
  return value;
}

function isInactiveEffectError(error) {
  return error && typeof error === 'object' && error.code === 'INACTIVE_EFFECT';
}

export class PluginHandle {
  #kernel;
  #record;

  constructor(kernel, record) {
    this.#kernel = kernel;
    this.#record = record;
  }

  get id() { return this.#record.id; }
  get name() { return this.#record.name; }
  get state() {
    this.#kernel._syncRecord(this.#record);
    return this.#record.state;
  }
  get quarantined() {
    this.#kernel._syncRecord(this.#record);
    return this.#record.quarantined;
  }
  get fiber() { return this.#record.fiber; }
  get signal() { return this.#record.controller.signal; }
  get startedAt() { return this.#record.startedAt; }
  get readyAt() { return this.#record.readyAt; }

  get error() {
    this.#kernel._syncRecord(this.#record);
    return cloneErrorInfo(this.#record.error);
  }

  async whenReady() {
    for (;;) {
      this.#kernel._syncRecord(this.#record);
      const state = this.#record.state;
      if (state === 'active') return;
      if (state === 'failed') {
        // Cordis retains the original thrown value; awaiting the settled fiber
        // preserves identity for callers that catch it.
        await this.#record.fiber.await();
        throw new KernelError('PLUGIN_NOT_ACTIVE', `plugin ${this.#record.id} is ${state}`);
      }
      if (state === 'stopped') {
        throw new KernelError('PLUGIN_NOT_ACTIVE', `plugin ${this.#record.id} is stopped`);
      }
      // Pending/starting: wait for a real state transition. This covers both
      // not-yet-satisfied injections and an async apply that is still running.
      await new Promise((resolve) => { this.#record.waiters.add(resolve); });
    }
  }

  then(onFulfilled, onRejected) {
    return this.whenReady().then(onFulfilled, onRejected);
  }

  catch(onRejected) {
    return this.whenReady().catch(onRejected);
  }

  finally(onFinally) {
    return this.whenReady().finally(onFinally);
  }

  dispose() {
    return this.#kernel._disposeRecord(this.#record);
  }
}

export class Kernel {
  #records = [];
  #byFiber = new WeakMap();
  #sequence = 0;
  #disposed = false;
  #disposePromise = undefined;

  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new KernelError('INVALID_KERNEL_OPTIONS', 'kernel options must be an object');
    }
    const name = options.name === undefined ? 'engram' : options.name;
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new KernelError('INVALID_KERNEL_OPTIONS', 'kernel name must be a non-empty string');
    }
    this.name = name;
    this.ctx = new Context();
    this.audit = new AuditLog();
    this.contracts = new ContractRegistry();
    this.capabilities = new CapabilityRegistry({ audit: this.audit });
    this.switches = new FeatureSwitchManifest();
    this.health = Object.freeze({ snapshot: () => this.healthSnapshot() });
    this.ctx.on('internal/status', (fiber) => {
      const record = this.#byFiber.get(fiber);
      if (record) this._syncRecord(record);
    });
    this.ctx.provide('kernel', this);
  }

  plugin(definition, config) {
    if (this.#disposed) throw new KernelError('KERNEL_DISPOSED', 'cannot mount a plugin on a disposed kernel');
    const plugin = normalizeDefinition(definition);
    const timeoutMs = validateTimeout(plugin.timeoutMs);
    const sequence = ++this.#sequence;
    const id = `${plugin.name}#${sequence}`;
    const record = {
      id,
      name: plugin.name,
      state: 'pending',
      quarantined: false,
      error: null,
      stopping: false,
      startedAt: null,
      readyAt: null,
      fiber: null,
      controller: new AbortController(),
      waiters: new Set(),
      disposePromise: null,
    };

    const wrapped = {
      name: plugin.name,
      inject: plugin.inject,
      apply: async (ctx, rawConfig) => {
        if (record.stopping) return;
        record.startedAt = Date.now();
        record.readyAt = null;
        record.error = null;
        const controller = new AbortController();
        record.controller = controller;
        try {
          const effective = plugin.normalizeConfig ? plugin.normalizeConfig.call(plugin, rawConfig) : rawConfig;
          if (effective !== null && (typeof effective === 'object' || typeof effective === 'function')
            && typeof effective.then === 'function') {
            // Mark a rejecting thenable as observed before rejecting the config;
            // otherwise Node reports an unhandled rejection from the abandoned thenable.
            Promise.resolve(effective).catch(() => {});
            throw new KernelError('PLUGIN_CONFIG_INVALID', 'normalizeConfig must return synchronously, not a promise');
          }
          ctx.effect(() => () => {
            if (!controller.signal.aborted) {
              controller.abort(new KernelError('PLUGIN_DISPOSED', `plugin disposed: ${id}`));
            }
          });

          let timer;
          let timeout;
          if (timeoutMs > 0) {
            timeout = new Promise((_, reject) => {
              timer = setTimeout(() => {
                const error = new KernelError('PLUGIN_TIMEOUT', `plugin ${id} timed out after ${timeoutMs}ms`);
                if (!controller.signal.aborted) controller.abort(error);
                reject(error);
              }, timeoutMs);
            });
          }
          try {
            const work = Promise.resolve().then(() => plugin.apply(ctx, effective, controller.signal));
            const result = timeout ? await Promise.race([work, timeout]) : await work;
            if (typeof result === 'function') {
              try {
                // Register normally when the fiber is alive so normal unload order
                // runs this disposer before the plugin's earlier effects.
                ctx.effect(() => result);
              } catch (error) {
                if (!isInactiveEffectError(error)) throw error;
                // Disposal raced the end of apply. The returned disposer still
                // belongs to that activation and must be awaited by the unload.
                await result();
              }
            }
          } finally {
            if (timer) clearTimeout(timer);
          }
        } catch (error) {
          if (record.controller === controller && !record.stopping
            && record.fiber?.state !== 4 && record.fiber?.state !== 5) {
            record.error = asErrorInfo(error);
          }
          if (!controller.signal.aborted) controller.abort(error);
          throw error;
        }
      },
    };

    let fiber;
    try {
      fiber = this.ctx.plugin(wrapped, config);
    } catch (error) {
      record.state = 'failed';
      record.error = asErrorInfo(error);
      record.quarantined = true;
      throw error;
    }
    record.fiber = fiber;
    this.#records.push(record);
    this.#byFiber.set(fiber, record);
    // ctx.plugin() hands back an Object.create(fiber) thenable wrapper, while
    // internal/status events carry the underlying Fiber identity.
    const eventIdentity = Object.getPrototypeOf(fiber);
    if (eventIdentity && eventIdentity !== fiber) this.#byFiber.set(eventIdentity, record);
    this._syncRecord(record);
    fiber.await().catch((error) => {
      if (!record.stopping && record.error === null) record.error = asErrorInfo(error);
      this._syncRecord(record);
    });
    return new PluginHandle(this, record);
  }

  _syncRecord(record) {
    const fiber = record.fiber;
    if (!fiber) return;
    const state = STATE_BY_CODE[fiber.state] ?? 'unknown';
    const stateChanged = record.state !== state;
    record.state = state;
    record.quarantined = state === 'failed';
    record.stopping = state === 'stopping' || state === 'stopped';
    if (state === 'pending' || state === 'active') {
      // A superseded activation can end in pending while still holding an error
      // from a timeout/throw that happened after its dependency was withdrawn.
      // Cordis does not quarantine that epoch; health must not show active+error.
      record.error = null;
      if (state === 'pending') record.readyAt = null;
    }
    if (state === 'failed' && record.error === null) {
      record.error = asErrorInfo(fiber._error ?? new Error(`plugin ${record.id} failed`));
    }
    if (state === 'active' && record.readyAt === null) record.readyAt = Date.now();
    if (stateChanged) {
      for (const wake of [...record.waiters]) {
        record.waiters.delete(wake);
        wake();
      }
    }
  }

  healthSnapshot() {
    const records = this.#records;
    for (const record of records) this._syncRecord(record);
    return records.map((record) => ({
      id: record.id,
      name: record.name,
      state: record.state,
      quarantined: record.quarantined,
      error: cloneErrorInfo(record.error),
      startedAt: record.startedAt,
      readyAt: record.readyAt,
    }));
  }

  _disposeRecord(record) {
    if (this.#disposePromise) return this.#disposePromise;
    if (record.disposePromise) return record.disposePromise;
    if (record.state === 'stopped') return Promise.resolve();
    record.stopping = true;
    if (!record.controller.signal.aborted) {
      record.controller.abort(new KernelError('PLUGIN_DISPOSED', `plugin disposed: ${record.id}`));
    }
    record.disposePromise = (async () => {
      await record.fiber.dispose();
      this._syncRecord(record);
    })();
    return record.disposePromise;
  }

  dispose() {
    if (this.#disposePromise) return this.#disposePromise;
    this.#disposed = true;
    this.#disposePromise = (async () => {
      for (const record of this.#records) {
        record.stopping = true;
        if (!record.controller.signal.aborted) {
          record.controller.abort(new KernelError('PLUGIN_DISPOSED', `plugin disposed: ${record.id}`));
        }
      }
      await this.ctx.fiber.dispose();
      for (const record of this.#records) {
        this._syncRecord(record);
      }
      this.capabilities.listSlots().forEach((slot) => slot.clear());
    })();
    return this.#disposePromise;
  }
}

export function createKernel(options) {
  return new Kernel(options);
}
