import test from 'node:test';
import assert from 'node:assert/strict';
import { SchemaRegistry, SchemaRegistryError, schemaRegistryPlugin, SCHEMA_REGISTRY_SERVICE, validateJsonSchema } from '../src/index.js';
import { createKernel } from '../../../engram-kernel/src/index.js';

const NOTE_SCHEMA = {
  type: 'object',
  required: ['title', 'body'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 20 },
    body: { type: 'string' },
    tags: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, maxItems: 2 },
    weight: { type: 'number', minimum: 0, maximum: 1 },
    optional: { type: ['string', 'null'] },
    meta: { type: 'object', properties: { score: { type: 'integer', minimum: 0 } } },
  },
};
const NOTE = {
  typeId: 'test.note',
  schemaVersion: 1,
  owner: 'tests',
  schema: NOTE_SCHEMA,
  states: ['candidate', 'active', 'retired'],
  initialState: 'candidate',
  transitions: { candidate: ['active'], active: ['retired'] },
};

function registryError(code) { return (error) => error instanceof SchemaRegistryError && error.code === code; }

test('register stores an immutable snapshot, defaults states, and supports versions/latest', () => {
  const registry = new SchemaRegistry();
  const def = registry.register(structuredClone(NOTE));
  assert.equal(def.typeId, 'test.note');
  assert.equal(def.initialState, 'candidate');
  assert.ok(Object.isFrozen(def));
  assert.ok(Object.isFrozen(def.schema.properties.title));
  assert.ok(registry.has('test.note', 1));
  assert.equal(registry.get('test.note', 1), def);
  assert.equal(registry.latest('test.note'), def);
  assert.deepEqual(registry.list().map((d) => [d.typeId, d.schemaVersion]), [['test.note', 1]]);
  const v2 = registry.register({ ...NOTE, schemaVersion: 2, owner: 'tests' });
  assert.equal(registry.latest('test.note'), v2);
  assert.deepEqual(registry.list('test.note').map((d) => d.schemaVersion), [1, 2]);
  const minimal = registry.register({ typeId: 'minimal.only', schemaVersion: 1, owner: 'tests', schema: { type: 'string' } });
  assert.deepEqual(minimal.states, ['active']);
  assert.equal(minimal.initialState, 'active');
  assert.deepEqual(minimal.transitions, {});
});

test('register rejects malformed definitions without partial registration', () => {
  const registry = new SchemaRegistry();
  registry.register(NOTE);
  const bad = [
    null, [], {}, { ...NOTE, typeId: 'Bad Id' }, { ...NOTE, typeId: 'good.type', schemaVersion: 0 },
    { ...NOTE, typeId: 'good.type', schemaVersion: 1.5 }, { ...NOTE, typeId: 'good.type', owner: '' },
    { ...NOTE, typeId: 'good.type', schema: null }, { ...NOTE, typeId: 'good.type', schema: { type: 'nope' } },
    { ...NOTE, typeId: 'good.type', schema: { type: 'string', unknownKeyword: true } },
    { ...NOTE, typeId: 'good.type', schema: { type: 'object', properties: { a: { type: 'string', bogus: 1 } } } },
    { ...NOTE, typeId: 'good.type', schema: { type: 'object', required: ['x', 'x'] } },
    { ...NOTE, typeId: 'good.type', schema: { type: 'string', pattern: '(' } },
    { ...NOTE, typeId: 'good.type', states: [] }, { ...NOTE, typeId: 'good.type', states: ['a', 'a'] },
    { ...NOTE, typeId: 'good.type', states: ['a'], initialState: 'b' },
    { ...NOTE, typeId: 'good.type', transitions: { missing: ['active'] } },
    { ...NOTE, typeId: 'good.type', transitions: { candidate: ['missing'] } },
    { ...NOTE, typeId: 'good.type', extra: true },
  ];
  for (const definition of bad) assert.throws(() => registry.register(definition), (e) => e instanceof SchemaRegistryError, JSON.stringify(definition));
  assert.equal(registry.list().length, 1);
  assert.throws(() => registry.register({ ...NOTE }), registryError('SCHEMA_DUPLICATE'));
});

test('registered definitions are detached from caller mutation', () => {
  const registry = new SchemaRegistry();
  const input = structuredClone(NOTE);
  const def = registry.register(input);
  input.schema.properties.title.minLength = 999;
  input.states.push('mutated');
  assert.equal(def.schema.properties.title.minLength, 1);
  assert.deepEqual(def.states, ['candidate', 'active', 'retired']);
  assert.throws(() => { def.states.push('x'); }, TypeError);
  assert.throws(() => { def.transitions.candidate.push('x'); }, TypeError);
});

test('schema validation covers the documented JSON-Schema subset and reports paths', () => {
  const registry = new SchemaRegistry();
  registry.register(NOTE);
  assert.deepEqual(registry.validate({ title: 'ok', body: 'b', tags: ['t'], weight: 0.5, optional: null, meta: { score: 2 } }, 'test.note', 1), []);
  const missing = registry.validate({ title: '', body: 4, extra: true, tags: [], weight: 2, meta: { score: 1.5 } }, 'test.note', 1);
  for (const fragment of ['title', 'body', 'extra', 'tags', 'weight', 'score']) {
    assert.ok(missing.some((issue) => issue.includes(fragment)), `${fragment} in ${JSON.stringify(missing)}`);
  }
  assert.ok(registry.validate({ title: 'ok' }, 'test.note', 1).some((issue) => issue.includes('is required') && issue.includes('body')));
  assert.ok(missing.some((issue) => issue.includes('not allowed')));
  assert.deepEqual(registry.validate({ title: 'a', body: 'b', optional: 'x' }, 'test.note', 1), []);
  assert.ok(registry.validate({ title: 'a', body: 'b', optional: 5 }, 'test.note', 1).some((i) => i.includes('optional')));
  assert.ok(validateJsonSchema({ enum: [{ a: 1 }], const: { a: 1 } }, { a: 2 }).length > 0);
  assert.deepEqual(validateJsonSchema({ enum: [{ a: 1 }] }, { a: 1 }), []);
  assert.throws(() => registry.validate({}, 'missing.type', 1), registryError('SCHEMA_NOT_FOUND'));
});

test('schemaRegistryPlugin provides a working service in a kernel', async (t) => {
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch { /* already disposed */ } });
  const handle = kernel.plugin(schemaRegistryPlugin);
  await handle.whenReady();
  const registry = kernel.ctx.get(SCHEMA_REGISTRY_SERVICE);
  assert.ok(registry instanceof SchemaRegistry);
  let injected;
  const consumer = kernel.plugin({ name: 'schema-consumer', inject: [SCHEMA_REGISTRY_SERVICE], apply(ctx) { injected = ctx[SCHEMA_REGISTRY_SERVICE]; } });
  await consumer.whenReady();
  assert.equal(injected, registry);
  registry.register(NOTE);
  assert.equal(registry.validate({ title: 't', body: 'b' }, 'test.note', 1).length, 0);
  await handle.dispose();
  assert.equal(kernel.ctx.get(SCHEMA_REGISTRY_SERVICE), undefined);
});
