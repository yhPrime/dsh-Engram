// plan: exclusive capability slots with active/shadowed providers and audited switching.
import { KernelError, isVersionCompatible, parseVersion } from './contract.js';

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function publicProvider(entry) {
  return Object.freeze({
    id: entry.id,
    contract: entry.contract,
    value: entry.value,
    ...(entry.metadata === undefined ? {} : { metadata: entry.metadata }),
  });
}

function snapshotContractForAudit(contract) {
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return null;
  return { id: contract.id, version: contract.version };
}

function auditProviderId(providerId) {
  return typeof providerId === 'function' || typeof providerId === 'symbol' ? String(providerId) : providerId;
}

export class CapabilitySlot {
  #id;
  #contract;
  #audit;
  #providers = new Map();
  #activeId = null;
  #sequence = 0;

  constructor({ id, contract, audit }) {
    this.#id = id;
    this.#contract = contract;
    this.#audit = audit;
  }

  get id() { return this.#id; }
  get contract() { return this.#contract; }
  get activeId() { return this.#activeId ?? undefined; }

  get active() {
    const entry = this.#activeId === null ? undefined : this.#providers.get(this.#activeId);
    return entry ? publicProvider(entry) : undefined;
  }

  get shadowed() {
    return [...this.#providers.values()]
      .filter((entry) => entry.id !== this.#activeId)
      .map(publicProvider);
  }

  has(providerId) {
    return this.#providers.has(providerId);
  }

  offer(input, owner) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new KernelError('CAPABILITY_INVALID', 'capability provider must be an object');
    }
    if (!isNonEmptyString(input.id)) {
      throw new KernelError('CAPABILITY_INVALID', 'provider id must be a non-empty string');
    }
    if (this.#providers.has(input.id)) {
      this.#audit.append('capability.rejected', {
        slotId: this.#id, providerId: input.id, reason: 'duplicate-provider',
      });
      throw new KernelError('CAPABILITY_DUPLICATE', `provider already offered: ${input.id}`);
    }

    const contract = input.contract;
    const wrongContract = !contract || contract.id !== this.#contract.id;
    const wrongVersion = !wrongContract && !isVersionCompatible(this.#contract.version, contract.version);
    if (wrongContract || wrongVersion) {
      const reason = wrongContract ? 'contract-mismatch' : 'contract-version-mismatch';
      this.#audit.append('capability.rejected', {
        slotId: this.#id, providerId: input.id, reason, contract: snapshotContractForAudit(contract),
      });
      throw new KernelError('CAPABILITY_CONTRACT_MISMATCH',
        `provider ${input.id} is incompatible with ${this.#id} ${this.#contract.id}@${this.#contract.version}`);
    }

    if (owner !== undefined && (!owner || typeof owner.effect !== 'function')) {
      throw new KernelError('CAPABILITY_INVALID_OWNER', 'capability owner must be a context with effect()');
    }

    const entry = {
      id: input.id,
      contract: Object.freeze({ id: contract.id, version: contract.version }),
      value: input.value,
      metadata: input.metadata === undefined ? undefined : Object.freeze({ ...input.metadata }),
      order: ++this.#sequence,
    };
    this.#providers.set(input.id, entry);
    this.#audit.append('capability.offered', {
      slotId: this.#id, providerId: entry.id, contract: entry.contract,
    });

    if (this.#activeId === null) {
      this.#activeId = entry.id;
      this.#audit.append('capability.activated', {
        slotId: this.#id, providerId: entry.id, reason: 'first',
      });
    } else {
      this.#audit.append('capability.shadowed', {
        slotId: this.#id, providerId: entry.id, activeId: this.#activeId,
      });
    }

    let released = false;
    const lease = Object.freeze({
      id: entry.id,
      slotId: this.#id,
      release: () => {
        if (released) return false;
        released = true;
        if (this.#providers.get(entry.id) !== entry) return false;
        return this.release(entry.id);
      },
    });
    if (owner !== undefined) {
      try {
        owner.effect(() => () => lease.release());
      } catch (error) {
        lease.release();
        throw error;
      }
    }
    return lease;
  }

  switchTo(providerId) {
    if (this.#activeId !== null && this.#activeId === providerId) return false;
    if (!this.#providers.has(providerId)) {
      this.#audit.append('capability.rejected', {
        slotId: this.#id, providerId: auditProviderId(providerId), reason: 'unknown-provider',
      });
      throw new KernelError('CAPABILITY_UNKNOWN_PROVIDER', `provider not offered: ${String(providerId)}`);
    }
    const from = this.#activeId;
    this.#activeId = providerId;
    this.#audit.append('capability.switched', { slotId: this.#id, from, to: providerId });
    return true;
  }

  release(providerId) {
    if (!this.#providers.has(providerId)) return false;
    const wasActive = this.#activeId === providerId;
    this.#providers.delete(providerId);
    this.#audit.append('capability.released', { slotId: this.#id, providerId, wasActive });
    if (!wasActive) return true;

    this.#activeId = null;
    const fallback = [...this.#providers.values()].sort((a, b) => b.order - a.order)[0];
    if (fallback) {
      this.#activeId = fallback.id;
      this.#audit.append('capability.activated', {
        slotId: this.#id, providerId: fallback.id, reason: 'fallback',
      });
    }
    return true;
  }

  clear() {
    for (const id of [...this.#providers.keys()]) this.release(id);
  }
}

export class CapabilityRegistry {
  #slots = new Map();
  #audit;

  constructor({ audit }) {
    this.#audit = audit;
  }

  defineSlot(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !isNonEmptyString(input.id)) {
      throw new KernelError('CAPABILITY_INVALID', 'slot id must be a non-empty string');
    }
    const contract = input.contract;
    if (!contract || typeof contract !== 'object' || Array.isArray(contract) || !isNonEmptyString(contract.id)) {
      throw new KernelError('CAPABILITY_INVALID', 'slot contract must have a non-empty id');
    }
    if (!parseVersion(contract.version)) {
      throw new KernelError('CAPABILITY_INVALID', 'slot contract version must be major.minor.patch');
    }
    if (this.#slots.has(input.id)) {
      this.#audit.append('capability.rejected', {
        slotId: input.id, reason: 'duplicate-slot',
      });
      throw new KernelError('CAPABILITY_DUPLICATE_SLOT', `capability slot already defined: ${input.id}`);
    }
    const frozenContract = Object.freeze({ id: contract.id, version: contract.version });
    const slot = new CapabilitySlot({ id: input.id, contract: frozenContract, audit: this.#audit });
    this.#slots.set(input.id, slot);
    this.#audit.append('capability.slot_defined', {
      slotId: input.id, contract: frozenContract,
    });
    return slot;
  }

  getSlot(slotId) {
    return this.#slots.get(slotId);
  }

  listSlots() {
    return [...this.#slots.values()];
  }
}
