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

function asErrorInfo(error) {
  if (error && typeof error === 'object') {
    const info = {
      name: typeof error.name === 'string' ? error.name : 'Error',
      message: typeof error.message === 'string' ? error.message : String(error),
    };
    if (typeof error.code === 'string') info.code = error.code;
    if (Array.isArray(error.details?.issues)) info.issues = [...error.details.issues];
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
  if (!definition || typeof definition !== 'object' || typeof definition.apply !== 'function') {
    throw new KernelError('INVALID_PLUGIN', 'plugin must be a function or an object with apply(ctx, config, signal)');
  }
  return { ...definition, name: definition.name || 'anonymous', apply: definition.apply.bind(definition) };
}

function validateTimeout(value) {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (value === null || value === 0) return 0;
  if (!Number.isFinite(value) || value < 0) {
    throw new KernelError('INVALID_PLUGIN', 'timeoutMs must be a non-negative number or zero');
  }
  return value;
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
  get state() { return this.#record.state; }
  get quarantined() { return this.#record.quarantined; }
  get fiber() { return this.#record.fiber; }
  get signal() { return this.#record.controller.signal; }
  get startedAt() { return this.#record.startedAt; }
  get readyAt() { return this.#record.readyAt; }

  get error() {
    return this.#record.error === null ? null : { ...this.#record.error };
  }

  async whenReady() {
    try {
      await this.#record.fiber.await();
    } finally {
      this.#kernel._syncRecord(this.#record);
    }
    if (this.#record.state !== 'active') {
      throw new KernelError('PLUGIN_NOT_ACTIVE', `plugin ${this.#record.id} is ${this.#record.state}`);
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

  async dispose() {
    if (this.#record.state === 'stopped') return;
    this.#record.stopping = true;
    if (!this.#record.controller.signal.aborted) {
      this.#record.controller.abort(new KernelError('PLUGIN_DISPOSED', `plugin disposed: ${this.#record.id}`));
    }
    await this.#record.fiber.dispose();
    this.#kernel._syncRecord(this.#record);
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
    };

    const wrapped = {
      name: plugin.name,
      inject: plugin.inject,
      apply: async (ctx, rawConfig) => {
        record.startedAt ??= Date.now();
        const controller = new AbortController();
        record.controller = controller;
        try {
          const effective = plugin.normalizeConfig ? plugin.normalizeConfig.call(plugin, rawConfig) : rawConfig;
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
            if (typeof result === 'function') ctx.effect(() => result);
          } finally {
            if (timer) clearTimeout(timer);
          }
        } catch (error) {
          if (!record.stopping && record.fiber?.state !== 4 && record.fiber?.state !== 5) {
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
    record.state = state;
    record.quarantined = state === 'failed';
    record.stopping = state === 'stopping' || state === 'stopped';
    if (state === 'failed' && record.error === null) {
      record.error = asErrorInfo(fiber._error ?? new Error(`plugin ${record.id} failed`));
    }
    if (state === 'active' && record.readyAt === null) record.readyAt = Date.now();
  }

  healthSnapshot() {
    return this.#records.map((record) => ({
      id: record.id,
      name: record.name,
      state: record.state,
      quarantined: record.quarantined,
      error: record.error === null ? null : { ...record.error },
      startedAt: record.startedAt,
      readyAt: record.readyAt,
    }));
  }

  dispose() {
    if (this.#disposePromise) return this.#disposePromise;
    this.#disposed = true;
    this.#disposePromise = (async () => {
      for (const record of this.#records) {
        if (record.state !== 'stopped' && record.state !== 'failed') record.stopping = true;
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
