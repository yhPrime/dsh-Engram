// plan: K2 runtime registry for typed GAM data: immutable type definitions, states, transitions and schema validation.
import { SchemaRegistryError } from './errors.js';
import { assertJsonOnly, assertSchemaShape, validateJsonSchema } from './validate.js';

const TYPE_ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const DEFINITION_KEYS = new Set(['typeId', 'schemaVersion', 'owner', 'schema', 'states', 'initialState', 'transitions']);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function keyOf(typeId, schemaVersion) { return `${typeId}\u0000${schemaVersion}`; }

function validateStringList(value, field) {
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
    throw new SchemaRegistryError('SCHEMA_INVALID', `${field} must be a non-empty array of non-empty strings`);
  }
  if (new Set(value).size !== value.length) throw new SchemaRegistryError('SCHEMA_INVALID', `${field} must not contain duplicates`);
  return [...value];
}

export class SchemaRegistry {
  #definitions = new Map();

  register(definition) {
    if (!isPlainObject(definition)) throw new SchemaRegistryError('SCHEMA_INVALID', 'type definition must be an object');
    for (const key of Object.keys(definition)) {
      if (!DEFINITION_KEYS.has(key)) throw new SchemaRegistryError('SCHEMA_INVALID', `unknown type definition field: ${key}`);
    }
    const { typeId, schemaVersion, owner, schema } = definition;
    if (typeof typeId !== 'string' || !TYPE_ID.test(typeId)) throw new SchemaRegistryError('SCHEMA_INVALID', 'typeId must match a lowercase dotted identifier');
    if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) throw new SchemaRegistryError('SCHEMA_INVALID', 'schemaVersion must be a positive safe integer');
    if (typeof owner !== 'string' || owner.trim().length === 0) throw new SchemaRegistryError('SCHEMA_INVALID', 'owner must be a non-empty string');
    if (this.#definitions.has(keyOf(typeId, schemaVersion))) {
      throw new SchemaRegistryError('SCHEMA_DUPLICATE', `schema already registered: ${typeId}@${schemaVersion}`);
    }
    assertJsonOnly(schema, 'schema');
    const schemaCopy = JSON.parse(JSON.stringify(schema));
    assertSchemaShape(schemaCopy, 'schema');
    const states = definition.states === undefined ? ['active'] : validateStringList(definition.states, 'states');
    const initialState = definition.initialState === undefined ? states[0] : definition.initialState;
    if (typeof initialState !== 'string' || !states.includes(initialState)) {
      throw new SchemaRegistryError('SCHEMA_INVALID', 'initialState must be one of states');
    }
    const rawTransitions = definition.transitions === undefined ? {} : definition.transitions;
    if (!isPlainObject(rawTransitions)) throw new SchemaRegistryError('SCHEMA_INVALID', 'transitions must be an object');
    const transitionEntries = [];
    for (const [from, targets] of Object.entries(rawTransitions)) {
      if (!states.includes(from)) throw new SchemaRegistryError('SCHEMA_INVALID', `transition source is not a state: ${from}`);
      const list = validateStringList(targets, `transitions.${from}`);
      if (list.some((target) => !states.includes(target))) {
        throw new SchemaRegistryError('SCHEMA_INVALID', `transition target is not a state from ${from}`);
      }
      transitionEntries.push([from, list]);
    }
    const transitions = Object.fromEntries(transitionEntries);
    const normalized = deepFreeze({
      typeId,
      schemaVersion,
      owner,
      schema: schemaCopy,
      states,
      initialState,
      transitions,
    });
    this.#definitions.set(keyOf(typeId, schemaVersion), normalized);
    return normalized;
  }

  get(typeId, schemaVersion) { return this.#definitions.get(keyOf(typeId, schemaVersion)); }
  has(typeId, schemaVersion) { return this.#definitions.has(keyOf(typeId, schemaVersion)); }

  require(typeId, schemaVersion) {
    const definition = this.get(typeId, schemaVersion);
    if (!definition) throw new SchemaRegistryError('SCHEMA_NOT_FOUND', `schema not registered: ${typeId}@${schemaVersion}`);
    return definition;
  }

  latest(typeId) {
    let found;
    for (const definition of this.#definitions.values()) {
      if (definition.typeId !== typeId) continue;
      if (!found || definition.schemaVersion > found.schemaVersion) found = definition;
    }
    return found;
  }

  list(typeId) {
    const values = [...this.#definitions.values()].filter((definition) => typeId === undefined || definition.typeId === typeId);
    return values.sort((a, b) => a.typeId.localeCompare(b.typeId) || a.schemaVersion - b.schemaVersion);
  }

  validate(data, typeId, schemaVersion) {
    return validateJsonSchema(this.require(typeId, schemaVersion).schema, data, 'data');
  }
}
