// plan: validate the generic Feature Switch Manifest without implementing features.
import { KernelError } from './contract.js';

const ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

export const FEATURE_SWITCH_REQUIRED_FIELDS = Object.freeze([
  'id', 'title', 'owner', 'default', 'effect',
]);

// JSON Schema mirror of the K0 validator; the runtime validator stays authoritative
// for dependency existence, which JSON Schema cannot express without instance data.
export const FEATURE_SWITCH_SCHEMA = deepFreeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Engram Feature Switch Entry',
  type: 'object',
  required: FEATURE_SWITCH_REQUIRED_FIELDS,
  properties: {
    id: { type: 'string', pattern: '^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$' },
    title: { type: 'string', minLength: 1, pattern: '\\S' },
    owner: { type: 'string', minLength: 1, pattern: '\\S' },
    default: { type: 'boolean' },
    effect: {
      type: 'object',
      required: ['frontend', 'backend'],
      properties: {
        frontend: { type: 'string', minLength: 1, pattern: '\\S' },
        backend: { type: 'string', minLength: 1, pattern: '\\S' },
      },
    },
    dependsOn: {
      type: 'array',
      items: { type: 'string', minLength: 1, pattern: '\\S' },
      uniqueItems: true,
    },
    group: { type: 'string', minLength: 1, maxLength: 256, pattern: '\\S' },
  },
});

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}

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
      let invalid = false;
      let duplicate = false;
      const seen = new Set();
      for (let index = 0; index < entry.dependsOn.length; index += 1) {
        if (!(index in entry.dependsOn) || !isNonEmptyString(entry.dependsOn[index])) {
          invalid = true;
          continue;
        }
        if (seen.has(entry.dependsOn[index])) duplicate = true;
        else seen.add(entry.dependsOn[index]);
      }
      if (invalid) issues.push('dependsOn must contain non-empty strings');
      if (duplicate) issues.push('dependsOn must not contain duplicates');
    }
  }
  if (entry.group !== undefined) {
    if (!isNonEmptyString(entry.group) || entry.group.length > 256 || /[\u0000-\u001f\u007f]/.test(entry.group)) {
      issues.push('group must be a non-empty single-line string of at most 256 characters');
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
      ...(entry.group !== undefined ? { group: entry.group } : {}),
    });
    this.#entries.set(normalized.id, normalized);
    return normalized;
  }

  get(id) { return this.#entries.get(id); }
  has(id) { return this.#entries.has(id); }
  list() { return [...this.#entries.values()]; }
  get size() { return this.#entries.size; }
}
