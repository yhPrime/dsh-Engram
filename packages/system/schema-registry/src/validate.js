// plan: a deliberately small JSON-Schema subset for persisted GAM data; fail closed on unsupported keywords.
import { isDeepStrictEqual } from 'node:util';
import { SchemaRegistryError } from './errors.js';

const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const KEYWORDS = new Set([
  '$schema', 'title', 'description', 'type', 'required', 'properties', 'additionalProperties',
  'items', 'enum', 'const', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern',
  'minItems', 'maxItems',
]);
const MAX_SCHEMA_DEPTH = 100;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function typeList(schema) {
  const raw = schema.type;
  if (raw === undefined) return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0) throw new SchemaRegistryError('SCHEMA_INVALID', 'schema.type must not be empty');
  if (list.some((item) => typeof item !== 'string' || !TYPES.has(item))) {
    throw new SchemaRegistryError('SCHEMA_INVALID', 'schema.type contains an unsupported type');
  }
  if (new Set(list).size !== list.length) throw new SchemaRegistryError('SCHEMA_INVALID', 'schema.type contains duplicates');
  return list;
}

// Schema definitions must be plain JSON: no dates/maps/typed arrays/functions, no cycles or deep stacks.
export function assertJsonOnly(value, path = 'schema', depth = 0, stack = new Set()) {
  const kind = typeof value;
  if (value === null || kind === 'string' || kind === 'boolean') return value;
  if (kind === 'number') {
    if (!Number.isFinite(value)) throw new SchemaRegistryError('SCHEMA_INVALID', `${path} must contain only finite JSON numbers`);
    return value;
  }
  if (kind !== 'object') throw new SchemaRegistryError('SCHEMA_INVALID', `${path} must contain only JSON values`);
  if (depth > MAX_SCHEMA_DEPTH) throw new SchemaRegistryError('SCHEMA_INVALID', `${path} exceeds the supported schema depth`);
  if (stack.has(value)) throw new SchemaRegistryError('SCHEMA_INVALID', `${path} must not contain a cycle`);
  stack.add(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      if (!(index in value)) throw new SchemaRegistryError('SCHEMA_INVALID', `${path}[${index}] must not be a sparse array hole`);
      assertJsonOnly(value[index], `${path}[${index}]`, depth + 1, stack);
    }
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) assertJsonOnly(value[key], `${path}.${key}`, depth + 1, stack);
  } else {
    throw new SchemaRegistryError('SCHEMA_INVALID', `${path} must contain only plain JSON objects`);
  }
  stack.delete(value);
  return value;
}

export function assertSchemaShape(schema, path = 'schema') {
  if (!isPlainObject(schema)) throw new SchemaRegistryError('SCHEMA_INVALID', `${path} must be an object schema`);
  for (const key of Object.keys(schema)) {
    if (!KEYWORDS.has(key)) throw new SchemaRegistryError('SCHEMA_INVALID', `${path}.${key} is an unsupported keyword`);
  }
  typeList(schema);
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some((key) => typeof key !== 'string' || key.length === 0)
      || new Set(schema.required).size !== schema.required.length) {
      throw new SchemaRegistryError('SCHEMA_INVALID', `${path}.required must be an array of unique non-empty strings`);
    }
  }
  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) throw new SchemaRegistryError('SCHEMA_INVALID', `${path}.properties must be an object`);
    for (const [key, value] of Object.entries(schema.properties)) assertSchemaShape(value, `${path}.properties.${key}`);
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    throw new SchemaRegistryError('SCHEMA_INVALID', `${path}.additionalProperties supports only boolean values`);
  }
  if (schema.items !== undefined) assertSchemaShape(schema.items, `${path}.items`);
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    throw new SchemaRegistryError('SCHEMA_INVALID', `${path}.enum must be a non-empty array`);
  }
  for (const key of ['minimum', 'maximum']) {
    if (schema[key] !== undefined && (typeof schema[key] !== 'number' || !Number.isFinite(schema[key]))) {
      throw new SchemaRegistryError('SCHEMA_INVALID', `${path}.${key} must be a finite number`);
    }
  }
  for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems']) {
    if (schema[key] !== undefined && (!Number.isSafeInteger(schema[key]) || schema[key] < 0)) {
      throw new SchemaRegistryError('SCHEMA_INVALID', `${path}.${key} must be a non-negative integer`);
    }
  }
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== 'string') throw new SchemaRegistryError('SCHEMA_INVALID', `${path}.pattern must be a string`);
    try { new RegExp(schema.pattern, 'u'); } catch (error) {
      throw new SchemaRegistryError('SCHEMA_INVALID', `${path}.pattern is not a valid regular expression: ${error.message}`);
    }
  }
  return schema;
}

function valueType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && Number.isInteger(value)) return 'integer';
  return typeof value;
}

function matchesType(value, type) {
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  return valueType(value) === type;
}

export function validateJsonSchema(schema, value, path = 'data', ancestors = new Set()) {
  const issues = [];
  const types = typeList(schema);
  if (types && !types.some((type) => matchesType(value, type))) {
    issues.push(`${path} must be ${types.join(' or ')}`);
    return issues;
  }
  if ('const' in schema && !isDeepStrictEqual(value, schema.const)) issues.push(`${path} must equal its const`);
  if (schema.enum !== undefined && !schema.enum.some((item) => isDeepStrictEqual(value, item))) {
    issues.push(`${path} must be one of its enum values`);
  }
  if (typeof value === 'string') {
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) issues.push(`${path} is shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && length > schema.maxLength) issues.push(`${path} is longer than ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) issues.push(`${path} does not match its pattern`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) issues.push(`${path} is less than ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) issues.push(`${path} is greater than ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) { issues.push(`${path} contains a cycle`); return issues; }
    ancestors.add(value);
    if (schema.minItems !== undefined && value.length < schema.minItems) issues.push(`${path} has fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) issues.push(`${path} has more than ${schema.maxItems} items`);
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index += 1) {
        issues.push(...validateJsonSchema(schema.items, value[index], `${path}[${index}]`, ancestors));
      }
    }
    ancestors.delete(value);
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (ancestors.has(value)) { issues.push(`${path} contains a cycle`); return issues; }
    ancestors.add(value);
    const properties = schema.properties ?? {};
    if (schema.required !== undefined) {
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) issues.push(`${path}.${key} is required`);
      }
    }
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        issues.push(...validateJsonSchema(propertySchema, value[key], `${path}.${key}`, ancestors));
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) issues.push(`${path}.${key} is not allowed`);
      }
    }
    ancestors.delete(value);
  }
  return issues;
}
