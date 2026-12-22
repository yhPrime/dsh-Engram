// plan: kernel error type + generic contract registry and version compatibility.
// No domain contract is declared here.

export class KernelError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'KernelError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = VERSION_PATTERN.exec(value);
  if (!match) return null;
  const parsed = { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
  return Number.isSafeInteger(parsed.major) && Number.isSafeInteger(parsed.minor)
    && Number.isSafeInteger(parsed.patch) ? parsed : null;
}

export function isVersionCompatible(required, offered) {
  const need = parseVersion(required);
  const have = parseVersion(offered);
  if (!need || !have || need.major !== have.major) return false;
  if (have.minor !== need.minor) return have.minor > need.minor;
  return have.patch >= need.patch;
}

export class ContractRegistry {
  #contracts = new Map();

  define(input) {
    if (!input || typeof input !== 'object') {
      throw new KernelError('CONTRACT_INVALID', 'contract definition must be an object');
    }
    const { id, version, description } = input;
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new KernelError('CONTRACT_INVALID', 'contract id must be a non-empty string');
    }
    if (!parseVersion(version)) {
      throw new KernelError('CONTRACT_INVALID', 'contract version must be major.minor.patch');
    }
    if (description !== undefined && typeof description !== 'string') {
      throw new KernelError('CONTRACT_INVALID', 'contract description must be a string');
    }
    if (this.#contracts.has(id)) {
      throw new KernelError('CONTRACT_DUPLICATE', `contract already defined: ${id}`);
    }
    const contract = Object.freeze({
      id,
      version,
      ...(description === undefined ? {} : { description }),
    });
    this.#contracts.set(id, contract);
    return contract;
  }

  get(id) {
    return this.#contracts.get(id);
  }

  has(id) {
    return this.#contracts.has(id);
  }

  list() {
    return [...this.#contracts.values()];
  }

  get size() {
    return this.#contracts.size;
  }
}
