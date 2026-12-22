// plan: validate the generic Feature Switch Manifest without implementing features.
import { KernelError } from './contract.js';

const ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

export const FEATURE_SWITCH_REQUIRED_FIELDS = Object.freeze([
  'id', 'title', 'owner', 'default', 'effect',
]);

// JSON Schema mirror of the K0 validator; the runtime validator stays authoritative
// for dependency existence, which JSON Schema cannot express without instance data.
export const FEATURE_SWITCH_SCHEMA = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Engram Feature Switch Entry',
  type: 'object',
  required: FEATURE_SWITCH_REQUIRED_FIELDS,
  properties: {
    id: { type: 'string', pattern: '^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$' },
    title: { type: 'string', minLength: 1 },
    owner: { type: 'string', minLength: 1 },
    default: { type: 'boolean' },
    effect: {
      type: 'object',
      required: ['frontend', 'backend'],
      properties: { frontend: { type: 'string', minLength: 1 }, backend: { type: 'string', minLength: 1 } },
    },
    dependsOn: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
  },
});

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validateSwitchEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return ['entry must be an object'];
  }
  const issues = [];
  if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
    issues.push('id must match ^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$');
  }
  if (!isNonEmptyString(entry.title)) issues.push('title is required');
  if (!isNonEmptyString(entry.owner)) issues.push('owner is required');
  if (typeof entry.default !== 'boolean') issues.push('default must be a boolean');
  const effect = entry.effect;
  if (!effect || typeof effect !== 'object' || Array.isArray(effect)) {
    issues.push('effect must be an object');
  } else {
    if (!isNonEmptyString(effect.frontend)) issues.push('effect.frontend is required');
    if (!isNonEmptyString(effect.backend)) issues.push('effect.backend is required');
  }
  if (entry.dependsOn !== undefined) {
    if (!Array.isArray(entry.dependsOn)) {
      issues.push('dependsOn must be an array');
    } else {
      if (entry.dependsOn.some((dep) => !isNonEmptyString(dep))) {
        issues.push('dependsOn must contain non-empty strings');
      }
      if (new Set(entry.dependsOn).size !== entry.dependsOn.length) {
        issues.push('dependsOn must not contain duplicates');
      }
    }
  }
  return issues;
}

export class FeatureSwitchManifest {
  #entries = new Map();

  register(entry) {
    const issues = validateSwitchEntry(entry);
    if (issues.length > 0) {
      throw new KernelError('FEATURE_SWITCH_INVALID', `invalid feature switch: ${issues.join('; ')}`, { issues });
    }
    if (this.#entries.has(entry.id)) {
      throw new KernelError('FEATURE_SWITCH_DUPLICATE', `feature switch already registered: ${entry.id}`);
    }
    const dependsOn = entry.dependsOn === undefined ? [] : [...entry.dependsOn];
    for (const dependency of dependsOn) {
      if (dependency === entry.id) {
        throw new KernelError('FEATURE_SWITCH_UNKNOWN_DEPENDENCY', `feature switch ${entry.id} depends on itself`);
      }
      if (!this.#entries.has(dependency)) {
        throw new KernelError('FEATURE_SWITCH_UNKNOWN_DEPENDENCY',
          `feature switch ${entry.id} depends on unknown switch ${dependency}`);
      }
    }
    const normalized = Object.freeze({
      id: entry.id,
      title: entry.title,
      owner: entry.owner,
      default: entry.default,
      effect: Object.freeze({ frontend: entry.effect.frontend, backend: entry.effect.backend }),
      dependsOn: Object.freeze(dependsOn),
    });
    this.#entries.set(normalized.id, normalized);
    return normalized;
  }

  get(id) { return this.#entries.get(id); }
  has(id) { return this.#entries.has(id); }
  list() { return [...this.#entries.values()]; }
  get size() { return this.#entries.size; }
}
