// plan: a deliberately small JSON-Schema subset for persisted GAM data; fail closed on unsupported keywords.
import { isDeepStrictEqual } from 'node:util';
import { SchemaRegistryError } from './errors.js';

const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const KEYWORDS = new Set([
  '$schema', 'title', 'description', 'type', 'required', 'properties', 'additionalProperties',
  'items', 'enum', 'const', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern',
  'minItems', 'maxItems',
]);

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

export function validateJsonSchema(schema, value, path = 'data') {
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
    if (schema.minLength !== undefined && value.length < schema.minLength) issues.push(`${path} is shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) issues.push(`${path} is longer than ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) issues.push(`${path} does not match its pattern`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) issues.push(`${path} is less than ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) issues.push(`${path} is greater than ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) issues.push(`${path} has fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) issues.push(`${path} has more than ${schema.maxItems} items`);
    if (schema.items !== undefined) {
      value.forEach((item, index) => issues.push(...validateJsonSchema(schema.items, item, `${path}[${index}]`)));
    }
  }
  if (isPlainObject(value)) {
    const properties = schema.properties ?? {};
    if (schema.required !== undefined) {
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) issues.push(`${path}.${key} is required`);
      }
    }
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        issues.push(...validateJsonSchema(propertySchema, value[key], `${path}.${key}`));
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) issues.push(`${path}.${key} is not allowed`);
      }
    }
  }
  return issues;
}
