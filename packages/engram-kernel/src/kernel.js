// plan: a Kernel wraps one private Cordis core context and adds health, cancellation,
// capability slots, contracts and switch validation. It knows no domain pack.
// Optional dependencies, dependency-wait bounds and their explicit states live in
// this kernel-owned wrapper; the vendored Cordis core still resolves required inject.
import { Context } from './vendor/cordis-core.js';
import { AuditLog } from './audit.js';
import { CapabilityRegistry } from './capability.js';
import { ContractRegistry, KernelError } from './contract.js';
import { FeatureSwitchManifest } from './switch-manifest.js';

// These numeric values are the vendored Cordis 4.2.1 Fiber state order.
const STATE_BY_CODE = ['pending', 'starting', 'active', 'failed', 'stopped', 'stopping'];
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const OPTIONAL_AVAILABLE = 'available';
const OPTIONAL_UNAVAILABLE = 'unavailable';
const REASON_MISSING_DEPENDENCY = 'missing-dependency';
const DEPENDENCY_TIMEOUT_CODE = 'DEPENDENCY_TIMEOUT';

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
      optional: definition.optional,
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

function validateDependencyTimeout(value) {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (value === null || value === 0) return 0;
  if (!Number.isFinite(value) || value < 0 || value > MAX_TIMER_DELAY_MS) {
    throw new KernelError('INVALID_KERNEL_OPTIONS', 'dependencyTimeoutMs must be between 0 and 2147483647 milliseconds');
  }
  return value;
}

function declaredRequiredNames(inject) {
  if (Array.isArray(inject)) return inject.filter((name) => typeof name === 'string');
  if (inject !== null && typeof inject === 'object') return Object.keys(inject);
  return [];
}

function normalizeOptional(value, requiredNames) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new KernelError('INVALID_PLUGIN', 'optional must be an array of service names');
  }
  const names = [];
  const seen = new Set();
  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) throw new KernelError('INVALID_PLUGIN', 'optional must not contain holes');
    const name = value[index];
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new KernelError('INVALID_PLUGIN', 'optional service names must be non-empty strings');
    }
    if (seen.has(name)) throw new KernelError('INVALID_PLUGIN', `optional dependency declared twice: ${name}`);
    if (requiredNames.includes(name)) {
      throw new KernelError('INVALID_PLUGIN', `dependency ${name} is declared as both required and optional`);
    }
    seen.add(name);
    names.push(name);
  }
  return names;
}

function dependencyTimeoutError(id, missing, timeoutMs) {
  return new KernelError(
    DEPENDENCY_TIMEOUT_CODE,
    `plugin ${id} is unavailable: missing required dependencies ${missing.join(', ')} after waiting ${timeoutMs}ms`,
    { missing: [...missing], timeoutMs },
  );
}

function sameAvailability(previous, next) {
  const previousNames = Object.keys(previous);
  const nextNames = Object.keys(next);
  if (previousNames.length !== nextNames.length) return false;
  return previousNames.every((name) => previous[name] === next[name]);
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
  // null while the instance is not in an explicit unavailable state; otherwise
  // the machine-readable reason, e.g. 'missing-dependency'.
  get reason() {
    this.#kernel._syncRecord(this.#record);
    return this.#record.reason;
  }
  get missingDependencies() {
    this.#kernel._syncRecord(this.#record);
    return [...this.#record.missingDependencies];
  }
  // Map of declared optional service name -> 'available' | 'unavailable'.
  get optionalDependencies() {
    this.#kernel._syncRecord(this.#record);
    return { ...this.#record.optionalDependencies };
  }
  get missingOptional() {
    this.#kernel._syncRecord(this.#record);
    return [...this.#record.missingOptional];
  }

  get error() {
    this.#kernel._syncRecord(this.#record);
    return cloneErrorInfo(this.#record.error);
  }

  // Subscribe to optional dependency arrival/departure for this instance only.
  // Listeners receive a frozen snapshot; returning the function unsubscribes.
  // Subscriptions end when the instance stops or the kernel is disposed.
  onOptionalChange(listener) {
    if (typeof listener !== 'function') {
      throw new KernelError('INVALID_OPTIONAL_LISTENER', 'optional change listener must be a function');
    }
    this.#kernel._syncRecord(this.#record);
    if (this.#record.state === 'stopped') return () => false;
    this.#record.optionalListeners.add(listener);
    return () => this.#record.optionalListeners.delete(listener);
  }

  async whenReady() {
    for (;;) {
      this.#kernel._syncRecord(this.#record);
      const state = this.#record.state;
      if (state === 'active') return;
      if (state === 'unavailable') {
        const error = this.#record.dependencyError;
        if (error) throw error;
        throw new KernelError(DEPENDENCY_TIMEOUT_CODE,
          `plugin ${this.#record.id} is unavailable: missing required dependencies ${this.#record.missingDependencies.join(', ')}`);
      }
      if (state === 'failed') {
        // Cordis retains the original thrown value; awaiting the settled fiber
        // preserves identity for callers that catch it.
        await this.#record.fiber.await();
        throw new KernelError('PLUGIN_NOT_ACTIVE', `plugin ${this.#record.id} is ${state}`);
      }
      if (state === 'stopped') {
        throw new KernelError('PLUGIN_NOT_ACTIVE', `plugin ${this.#record.id} is stopped`);
      }
      // Pending/starting: wait for a real state transition. This covers
      // not-yet-satisfied injections, an async apply still running, and a
      // bounded dependency wait that becomes unavailable after its deadline.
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
  #optionalListeners = new Set();

  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new KernelError('INVALID_KERNEL_OPTIONS', 'kernel options must be an object');
    }
    const name = options.name === undefined ? 'engram' : options.name;
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new KernelError('INVALID_KERNEL_OPTIONS', 'kernel name must be a non-empty string');
    }
    this.name = name;
    this.dependencyTimeoutMs = validateDependencyTimeout(options.dependencyTimeoutMs);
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
    // The vendored core emits internal/service whenever a service becomes
    // strictly visible (provider active) or stops being visible (provider
    // stopping/released/failed). The kernel owns optional bookkeeping on top.
    this.ctx.on('internal/service', (serviceName) => {
      this.#handleServiceChange(serviceName);
    });
    this.ctx.provide('kernel', this);
  }

  plugin(definition, config) {
    if (this.#disposed) throw new KernelError('KERNEL_DISPOSED', 'cannot mount a plugin on a disposed kernel');
    const plugin = normalizeDefinition(definition);
    const timeoutMs = validateTimeout(plugin.timeoutMs);
    const requiredNames = declaredRequiredNames(plugin.inject);
    const optionalNames = normalizeOptional(plugin.optional, requiredNames);
    const sequence = ++this.#sequence;
    const id = `${plugin.name}#${sequence}`;
    const record = {
      id,
      name: plugin.name,
      state: 'pending',
      reason: null,
      quarantined: false,
      error: null,
      stopping: false,
      startedAt: null,
      readyAt: null,
      fiber: null,
      controller: new AbortController(),
      waiters: new Set(),
      disposePromise: null,
      required: requiredNames,
      optional: optionalNames,
      optionalDependencies: {},
      missingOptional: [...optionalNames],
      missingDependencies: [...requiredNames],
      optionalBaseline: false,
      optionalListeners: new Set(),
      dependencyTimer: null,
      dependencyTimedOut: false,
      dependencyError: null,
    };

    const wrapped = {
      name: plugin.name,
      inject: plugin.inject,
      apply: async (ctx, rawConfig) => {
        if (record.stopping) return;
        record.startedAt = Date.now();
        record.readyAt = null;
        record.error = null;
        record.dependencyTimedOut = false;
        record.dependencyError = null;
        if (record.dependencyTimer !== null) {
          clearTimeout(record.dependencyTimer);
          record.dependencyTimer = null;
        }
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
    // Fiber.inject is the authoritative resolved required-dependency map.
    record.required = Object.keys(fiber.inject ?? {});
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

  // Subscribe to optional dependency arrival/departure across all instances.
  // Listeners receive the same frozen snapshot shape as handle.onOptionalChange.
  onOptionalChange(listener) {
    if (typeof listener !== 'function') {
      throw new KernelError('INVALID_OPTIONAL_LISTENER', 'optional change listener must be a function');
    }
    if (this.#disposed) throw new KernelError('KERNEL_DISPOSED', 'cannot subscribe to a disposed kernel');
    this.#optionalListeners.add(listener);
    return () => this.#optionalListeners.delete(listener);
  }

  #serviceAvailable(name) {
    const reflect = this.ctx.reflect;
    if (!reflect || typeof reflect._getImpl !== 'function') return false;
    // Strict lookup: only a service whose providing fiber is active counts.
    return reflect._getImpl(name, true) !== undefined;
  }

  #handleServiceChange(serviceName) {
    if (typeof serviceName !== 'string') return;
    for (const record of [...this.#records]) {
      if (!record.required.includes(serviceName) && !record.optional.includes(serviceName)) continue;
      this._syncRecord(record);
    }
  }

  #handleDependencyTimeout(record) {
    record.dependencyTimer = null;
    if (this.#disposed || record.stopping) return;
    const fiber = record.fiber;
    if (!fiber || STATE_BY_CODE[fiber.state] !== 'pending') return;
    const committed = fiber._store ?? {};
    const missing = record.required.filter((name) => committed[name] === undefined);
    if (missing.length === 0) return;
    const error = dependencyTimeoutError(record.id, missing, this.dependencyTimeoutMs);
    record.dependencyTimedOut = true;
    record.dependencyError = error;
    // Abort the pending epoch's signal; the next activation gets a fresh one.
    if (!record.controller.signal.aborted) record.controller.abort(error);
    this._syncRecord(record);
  }

  #emitOptionalChange(record) {
    const event = Object.freeze({
      id: record.id,
      name: record.name,
      optionalDependencies: Object.freeze({ ...record.optionalDependencies }),
      missingOptional: Object.freeze([...record.missingOptional]),
    });
    for (const listener of [...record.optionalListeners]) {
      try {
        listener(event);
      } catch (error) {
        this.#reportOptionalListenerError(record, error);
      }
    }
    for (const listener of [...this.#optionalListeners]) {
      try {
        listener(event);
      } catch (error) {
        this.#reportOptionalListenerError(record, error);
      }
    }
  }

  #reportOptionalListenerError(record, error) {
    try {
      this.audit.append('optional.listener_error', {
        id: record.id,
        name: record.name,
        error: asErrorInfo(error),
      });
    } catch {
      // Reporting a listener failure must never break dependency bookkeeping.
    }
  }

  _syncRecord(record) {
    const fiber = record.fiber;
    if (!fiber) return;
    const rawState = STATE_BY_CODE[fiber.state] ?? 'unknown';
    const previousState = record.state;
    const previousReason = record.reason;
    // Derive the stopping flag from THIS observation, never from the previous
    // sync. A dependency can be released by its provide disposer while the
    // provider fiber stays active: the consumer then moves stopping -> pending
    // with no further event. That pending observation must already see
    // stopping=false so the bounded wait is armed at loss time, not on a
    // later getter read.
    const stoppingNow = rawState === 'stopping' || rawState === 'stopped';
    record.stopping = stoppingNow;

    // Required dependencies missing from Cordis' committed view of this fiber.
    const committed = fiber._store ?? {};
    const missingDependencies = record.required.filter((name) => committed[name] === undefined);
    const waitingForDependency = rawState === 'pending' && missingDependencies.length > 0
      && !stoppingNow && !this.#disposed;
    record.missingDependencies = missingDependencies;

    if (!waitingForDependency) {
      if (record.dependencyTimer !== null) {
        clearTimeout(record.dependencyTimer);
        record.dependencyTimer = null;
      }
      record.dependencyTimedOut = false;
      record.dependencyError = null;
      // A dependency-unavailable error belongs to the timed-out epoch only;
      // superseded reactivation, disposal or a restored dependency clears it.
      if (previousReason === REASON_MISSING_DEPENDENCY && record.error !== null
        && record.error.code === DEPENDENCY_TIMEOUT_CODE) {
        record.error = null;
      }
    } else if (record.dependencyTimedOut) {
      // A partial arrival after the deadline keeps the instance unavailable,
      // but the recorded error must name the dependencies still missing.
      const recorded = record.dependencyError?.details?.missing;
      const stale = !Array.isArray(recorded)
        || recorded.length !== missingDependencies.length
        || recorded.some((name, index) => name !== missingDependencies[index]);
      if (stale) {
        record.dependencyError = dependencyTimeoutError(record.id, missingDependencies, this.dependencyTimeoutMs);
      }
    } else if (record.dependencyTimer === null && this.dependencyTimeoutMs > 0) {
      record.dependencyTimer = setTimeout(() => {
        this.#handleDependencyTimeout(record);
      }, this.dependencyTimeoutMs);
    }

    let state = rawState;
    if (waitingForDependency && record.dependencyTimedOut) state = 'unavailable';

    record.state = state;
    record.reason = state === 'unavailable' ? REASON_MISSING_DEPENDENCY : null;
    record.quarantined = state === 'failed';

    if (state === 'pending' || state === 'starting' || state === 'active') {
      // A superseded activation can end in pending/starting while still holding
      // an error from a timeout/throw in the previous epoch; health must not
      // show an inactive or active record with a stale error.
      record.error = null;
      if (state !== 'active') record.readyAt = null;
    }
    if (state === 'unavailable') {
      record.error = asErrorInfo(record.dependencyError);
      record.readyAt = null;
    }
    if (state === 'failed' && record.error === null) {
      record.error = asErrorInfo(fiber._error ?? new Error(`plugin ${record.id} failed`));
    }
    if (state === 'active' && record.readyAt === null) record.readyAt = Date.now();

    // Optional dependencies never gate Cordis activation. The kernel keeps an
    // explicit available/unavailable snapshot on the activation record and
    // notifies subscribers only when that snapshot actually changes.
    const optionalDependencies = {};
    const missingOptional = [];
    for (const name of record.optional) {
      const available = this.#serviceAvailable(name);
      optionalDependencies[name] = available ? OPTIONAL_AVAILABLE : OPTIONAL_UNAVAILABLE;
      if (!available) missingOptional.push(name);
    }
    const optionalChanged = record.optionalBaseline
      && !sameAvailability(record.optionalDependencies, optionalDependencies);
    record.optionalDependencies = optionalDependencies;
    record.missingOptional = missingOptional;
    record.optionalBaseline = true;

    if (previousState !== state) {
      for (const wake of [...record.waiters]) {
        record.waiters.delete(wake);
        wake();
      }
    }
    // Only a terminal stop ends the instance's subscriptions. 'stopping' can
    // be a transient superseded epoch that still reports availability changes.
    if (state === 'stopped') {
      record.optionalListeners.clear();
    }
    // A transient 'stopping' epoch is how Cordis supersedes an activation when
    // a required provider leaves; optional observers must still see the
    // availability change that epoch produced. Only a truly stopped instance
    // is silent (its subscriptions are ended).
    if (optionalChanged && state !== 'stopped') {
      this.#emitOptionalChange(record);
    }
  }

  healthSnapshot() {
    const records = this.#records;
    for (const record of records) this._syncRecord(record);
    return records.map((record) => ({
      id: record.id,
      name: record.name,
      state: record.state,
      reason: record.reason,
      quarantined: record.quarantined,
      error: cloneErrorInfo(record.error),
      startedAt: record.startedAt,
      readyAt: record.readyAt,
      missingDependencies: [...record.missingDependencies],
      optionalDependencies: { ...record.optionalDependencies },
      missingOptional: [...record.missingOptional],
    }));
  }

  _disposeRecord(record) {
    if (this.#disposePromise) return this.#disposePromise;
    if (record.disposePromise) return record.disposePromise;
    if (record.state === 'stopped') return Promise.resolve();
    record.stopping = true;
    if (record.dependencyTimer !== null) {
      clearTimeout(record.dependencyTimer);
      record.dependencyTimer = null;
    }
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
        if (record.dependencyTimer !== null) {
          clearTimeout(record.dependencyTimer);
          record.dependencyTimer = null;
        }
        if (!record.controller.signal.aborted) {
          record.controller.abort(new KernelError('PLUGIN_DISPOSED', `plugin disposed: ${record.id}`));
        }
      }
      await this.ctx.fiber.dispose();
      for (const record of this.#records) {
        this._syncRecord(record);
      }
      this.#optionalListeners.clear();
      for (const record of this.#records) record.optionalListeners.clear();
      this.capabilities.listSlots().forEach((slot) => slot.clear());
    })();
    return this.#disposePromise;
  }
}

export function createKernel(options) {
  return new Kernel(options);
}
