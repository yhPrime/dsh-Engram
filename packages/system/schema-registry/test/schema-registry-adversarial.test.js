// plan: adversarial contract tests for schema-registry: JSON Schema subset boundaries,
// type arrays, unknown keyword closure, cycles, prototype-shaped keys, states and transitions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SchemaRegistry, SchemaRegistryError, validateJsonSchema,
  schemaRegistryPlugin, SCHEMA_REGISTRY_SERVICE,
} from '../src/index.js';
import { createKernel } from '../../../engram-kernel/src/index.js';

function regError(code) { return (error) => error instanceof SchemaRegistryError && error.code === code; }
function note(extra = {}) {
  return { typeId: 'adv.note', schemaVersion: 1, owner: 'tests', schema: { type: 'object' }, ...extra };
}

test('type arrays accept only the listed JSON types with integer/number/null boundaries', () => {
  const reg = new SchemaRegistry();
  reg.register(note({ schema: { type: ['string', 'null'] } }));
  assert.deepEqual(reg.validate('x', 'adv.note', 1), []);
  assert.deepEqual(reg.validate(null, 'adv.note', 1), []);
  assert.ok(reg.validate(5, 'adv.note', 1).some((issue) => issue.includes('data must be string or null')));
  assert.ok(reg.validate(undefined, 'adv.note', 1).length > 0);
  assert.ok(reg.validate(false, 'adv.note', 1).length > 0);

  assert.deepEqual(validateJsonSchema({ type: ['number', 'null'] }, 3), []);
  assert.deepEqual(validateJsonSchema({ type: ['number', 'null'] }, 1.5), []);
  assert.deepEqual(validateJsonSchema({ type: ['number', 'null'] }, null), []);
  assert.ok(validateJsonSchema({ type: ['number', 'null'] }, '3').length > 0);
  assert.deepEqual(validateJsonSchema({ type: 'number' }, 3), []);
  assert.deepEqual(validateJsonSchema({ type: 'integer' }, 3), []);
  assert.ok(validateJsonSchema({ type: 'integer' }, 1.5).length > 0);
  assert.ok(validateJsonSchema({ type: 'integer' }, true).length > 0);
  assert.ok(validateJsonSchema({ type: 'object' }, null).length > 0);
  assert.ok(validateJsonSchema({ type: 'object' }, [1]).length > 0);
  assert.deepEqual(validateJsonSchema({ type: 'array' }, [1]), []);
  assert.deepEqual(validateJsonSchema({ type: 'boolean' }, false), []);
  assert.deepEqual(validateJsonSchema({ type: 'null' }, null), []);
  assert.deepEqual(validateJsonSchema({}, { anything: [1, null] }), [], 'untyped schema accepts any JSON value');

  for (const type of [[], ['string', 'string'], ['string', 1], ['any'], 'Object', 123, null, true]) {
    assert.throws(() => new SchemaRegistry().register(note({ schema: { type } })), regError('SCHEMA_INVALID'), JSON.stringify(type));
  }
});

test('the supported keyword set is closed: metadata is allowed, unknown keywords are rejected at every depth', () => {
  const full = {
    $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'T', description: 'D',
    type: 'object', required: ['s', 'n', 'a', 'o'], additionalProperties: false,
    properties: {
      s: { type: 'string', minLength: 1, maxLength: 3, pattern: '^[a-z]+$' },
      n: { type: 'number', minimum: 0, maximum: 10 },
      a: { type: 'array', items: { type: 'integer', enum: [1, 2, 3] }, minItems: 1, maxItems: 2 },
      o: { type: 'object', const: { k: true } },
    },
  };
  const reg = new SchemaRegistry();
  reg.register(note({ schema: full }));
  assert.deepEqual(reg.validate({ s: 'ab', n: 10, a: [1, 2], o: { k: true } }, 'adv.note', 1), []);
  const bad = reg.validate({ s: 'AB', n: 11, a: [1, 2, 3], o: { k: false }, extra: 1 }, 'adv.note', 1);
  for (const fragment of ['data.s', 'data.n', 'data.a', 'data.o', 'data.extra']) {
    assert.ok(bad.some((issue) => issue.includes(fragment)), fragment + ' in ' + JSON.stringify(bad));
  }

  for (const keyword of ['$ref', 'oneOf', 'anyOf', 'allOf', 'format', 'additionalItems', 'patternProperties',
    'minProperties', 'maxProperties', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'dependencies',
    'definitions', '$defs', '$id', 'nullable', 'default', 'if', 'then', 'else', 'propertyNames']) {
    assert.throws(
      () => new SchemaRegistry().register(note({ schema: { type: 'string', [keyword]: 'x' } })),
      regError('SCHEMA_INVALID'), keyword,
    );
  }
  for (const schema of [
    { type: 'object', properties: { a: { type: 'string', format: 'email' } } },
    { type: 'array', items: { type: 'string', minLength: 1, unknownKeyword: true } },
    { type: 'object', properties: { a: { type: 'array', items: { type: 'object', properties: { b: { enum: [1], $ref: '#/x' } } } } } },
  ]) {
    assert.throws(() => new SchemaRegistry().register(note({ schema })), regError('SCHEMA_INVALID'), JSON.stringify(schema));
  }

  for (const schema of [
    { type: 'object', required: 'x' }, { type: 'object', required: ['x', 'x'] }, { required: [''] }, { required: [1] },
    { properties: [] }, { properties: null }, { properties: { a: { type: 'string', bad: 1 } } },
    { additionalProperties: {} }, { additionalProperties: null }, { additionalProperties: 'false' },
    { items: [] }, { items: null }, { items: 'string' },
    { enum: [] }, { enum: 'a' }, { enum: {} },
    { minimum: '1' }, { maximum: NaN }, { minimum: Infinity }, { maximum: -Infinity },
    { minLength: -1 }, { maxLength: 1.5 }, { minItems: -1 }, { maxItems: '2' },
    { pattern: 5 }, { pattern: '(' }, { pattern: '[' }, { pattern: '\\p{Unknown}' },
  ]) {
    assert.throws(() => new SchemaRegistry().register(note({ schema })), regError('SCHEMA_INVALID'), JSON.stringify(schema));
  }
  // additionalProperties:true and an empty required/properties set are accepted.
  assert.doesNotThrow(() => new SchemaRegistry().register(note({ schema: { type: 'object', required: [], properties: {}, additionalProperties: true } })));
});

test('enum, const, numeric bounds, string lengths and array lengths are inclusive and deep-equality based', () => {
  const mixed = { enum: [null, 0, 'x', { k: 1 }, [1, 2]] };
  assert.deepEqual(validateJsonSchema(mixed, { k: 1 }), []);
  assert.deepEqual(validateJsonSchema(mixed, [1, 2]), []);
  assert.ok(validateJsonSchema(mixed, { k: 2 }).length > 0);
  assert.ok(validateJsonSchema({ enum: [0] }, false).length > 0, 'false is not 0');
  assert.ok(validateJsonSchema({ const: 0 }, '0').length > 0);
  assert.deepEqual(validateJsonSchema({ const: { a: [1] } }, { a: [1] }), []);
  assert.ok(validateJsonSchema({ const: { a: [1] } }, { a: [2] }).length > 0);

  assert.deepEqual(validateJsonSchema({ type: 'number', minimum: 2, maximum: 4 }, 2), []);
  assert.deepEqual(validateJsonSchema({ type: 'number', minimum: 2, maximum: 4 }, 4), []);
  assert.ok(validateJsonSchema({ type: 'number', minimum: 2, maximum: 4 }, 1.9).length > 0);
  assert.ok(validateJsonSchema({ type: 'number', minimum: 2, maximum: 4 }, 4.1).length > 0);
  assert.ok(validateJsonSchema({ type: 'number' }, NaN).length > 0, 'NaN is not a finite number');
  assert.ok(validateJsonSchema({ type: 'number' }, Infinity).length > 0);

  assert.deepEqual(validateJsonSchema({ type: 'string', minLength: 2, maxLength: 3, pattern: '^a+$' }, 'aa'), []);
  assert.deepEqual(validateJsonSchema({ type: 'string', minLength: 2, maxLength: 3, pattern: '^a+$' }, 'aaa'), []);
  assert.ok(validateJsonSchema({ type: 'string', minLength: 2, maxLength: 3, pattern: '^a+$' }, 'a').length > 0);
  assert.ok(validateJsonSchema({ type: 'string', minLength: 2, maxLength: 3, pattern: '^a+$' }, 'aaaa').length > 0);
  assert.ok(validateJsonSchema({ type: 'string', minLength: 2, maxLength: 3, pattern: '^a+$' }, 'aab').length > 0);
  assert.ok(validateJsonSchema({ type: 'string', pattern: '^a+$' }, 'A').length > 0);

  assert.deepEqual(validateJsonSchema({ type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer' } }, [1, 2]), []);
  assert.deepEqual(validateJsonSchema({ type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer' } }, [1]), []);
  assert.ok(validateJsonSchema({ type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer' } }, []).length > 0);
  assert.ok(validateJsonSchema({ type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer' } }, [1, 2, 3]).length > 0);
  assert.ok(validateJsonSchema({ type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer' } }, [1, 1.5]).some((i) => i.includes('data[1]')));

  // Bounds are accepted at registration even when they make the schema unsatisfiable; validation reports both issues.
  const unsat = new SchemaRegistry();
  unsat.register(note({ schema: { type: 'object', properties: { a: { type: 'number', minimum: 5, maximum: 3 } } } }));
  assert.equal(unsat.validate({ a: 4 }, 'adv.note', 1).length, 2);
});

test('validate reports nested data paths, never throws on mismatched data and only checks own properties', () => {
  const reg = new SchemaRegistry();
  reg.register(note({
    schema: {
      type: 'object', required: ['title'], additionalProperties: false,
      properties: {
        title: { type: 'string', minLength: 1 },
        items: { type: 'array', items: { type: 'object', required: ['n'], additionalProperties: false, properties: { n: { type: 'integer' } } } },
        meta: { type: 'object', properties: { tags: { type: 'array', items: { type: 'string', minLength: 1 } } } },
      },
    },
  }));
  assert.deepEqual(reg.validate({ title: 'ok', items: [{ n: 1 }], meta: { tags: ['a'] } }, 'adv.note', 1), []);
  const issues = reg.validate({ title: '', items: [{ n: 1 }, { n: 'x', extra: 1 }], meta: { tags: ['ok', ''] } }, 'adv.note', 1);
  for (const expected of ['data.title is shorter than 1', 'data.items[1].n must be integer', 'data.items[1].extra is not allowed', 'data.meta.tags[1] is shorter than 1']) {
    assert.ok(issues.includes(expected), expected + ' not in ' + JSON.stringify(issues));
  }
  for (const value of [null, undefined, 5, 'text', [], true]) {
    assert.ok(reg.validate(value, 'adv.note', 1).includes('data must be object'), String(value));
  }
  assert.ok(reg.validate({}, 'adv.note', 1).includes('data.title is required'));
  // JSON.parse creates an own __proto__ data property; it must never satisfy a required "title".
  const proto = JSON.parse('{"__proto__":{"title":"inherited"}}');
  assert.ok(reg.validate(proto, 'adv.note', 1).includes('data.title is required'));
  assert.ok(reg.validate(proto, 'adv.note', 1).some((issue) => issue.includes('__proto__') && issue.includes('not allowed')));

  // Prototype-named property schemas are matched only against own data properties.
  const shaped = new SchemaRegistry();
  shaped.register(note({ typeId: 'adv.shaped', schema: { type: 'object', properties: { toString: { type: 'string' }, constructor: { type: 'integer' } }, additionalProperties: false } }));
  assert.deepEqual(shaped.validate({}, 'adv.shaped', 1), []);
  assert.deepEqual(shaped.validate({ toString: 'own' }, 'adv.shaped', 1), []);
  assert.deepEqual(shaped.validate({ constructor: 4 }, 'adv.shaped', 1), []);
  assert.ok(shaped.validate({ constructor: 'x' }, 'adv.shaped', 1).some((issue) => issue.includes('constructor')));

  assert.throws(() => reg.validate({ title: 'x' }, 'adv.note', 2), regError('SCHEMA_NOT_FOUND'));
  assert.throws(() => reg.require('adv.note', 99), regError('SCHEMA_NOT_FOUND'));
});

test('[REGRESSION] object keywords apply to every non-array object, including non-plain instances', () => {
  const schema = { type: 'object', required: ['title'], additionalProperties: false, properties: { title: { type: 'string' } } };
  assert.ok(validateJsonSchema(schema, new Date()).length > 0,
    'a Date has no own title and must not satisfy required/title');
  class Box { constructor() { this.title = 5; this.extra = true; } }
  const issues = validateJsonSchema(schema, new Box());
  assert.ok(issues.some((issue) => issue.includes('title')), JSON.stringify(issues));
  assert.ok(issues.some((issue) => issue.includes('extra')), JSON.stringify(issues));
  const reg = new SchemaRegistry();
  reg.register(note({ schema }));
  assert.ok(reg.validate(new Box(), 'adv.note', 1).length > 0,
    'registry.validate returns no issue for a non-plain object with wrong/missing properties');
});

test('[REGRESSION] cyclic or over-deep schemas fail closed with SCHEMA_INVALID while shared sub-schemas remain valid', () => {
  const reg = new SchemaRegistry();
  const cyclicObject = { type: 'object', properties: {} };
  cyclicObject.properties.self = cyclicObject;
  assert.throws(
    () => reg.register(note({ typeId: 'adv.cycle', schema: cyclicObject })),
    regError('SCHEMA_INVALID'),
    'self-referential properties schema must be rejected as SCHEMA_INVALID',
  );
  const cyclicArray = { type: 'array' };
  cyclicArray.items = cyclicArray;
  assert.throws(
    () => reg.register(note({ typeId: 'adv.cycle2', schema: cyclicArray })),
    regError('SCHEMA_INVALID'),
    'self-referential items schema must be rejected as SCHEMA_INVALID',
  );
  assert.equal(reg.list().length, 0, 'rejected cyclic definitions must not be registered');

  // Over-deep schemas are rejected with the same typed error rather than overflowing the stack.
  let deep = { type: 'string' };
  for (let level = 0; level < 60; level += 1) deep = { type: 'object', properties: { x: deep } };
  assert.throws(() => reg.register(note({ typeId: 'adv.deep', schema: deep })), regError('SCHEMA_INVALID'));
  assert.equal(reg.has('adv.deep', 1), false);
  let moderate = { type: 'string' };
  for (let level = 0; level < 10; level += 1) moderate = { type: 'object', properties: { x: moderate } };
  assert.doesNotThrow(() => reg.register(note({ typeId: 'adv.moderate', schema: moderate })));

  // A shared (DAG, not cyclic) sub-schema is valid JSON and must remain accepted.
  const shared = { type: 'string', minLength: 1 };
  const dag = { type: 'object', properties: { a: shared, b: shared } };
  assert.doesNotThrow(() => reg.register(note({ typeId: 'adv.dag', schema: dag })));
});

test('[REGRESSION] non-JSON enum/const payloads report SCHEMA_INVALID instead of leaking DataCloneError', () => {
  const reg = new SchemaRegistry();
  const sparse = new Array(1);
  for (const schema of [
    { type: 'string', enum: [() => {}] },
    { const: () => {} },
    { type: 'string', enum: [Symbol('x')] },
    { type: 'string', enum: [new Date()] },
    { type: 'object', enum: [new Map()] },
    { type: 'object', enum: [new Uint8Array(1)] },
    { type: 'array', enum: [sparse] },
    { type: 'string', const: undefined },
    { minimum: NaN },
    { enum: [1n] },
  ]) {
    assert.throws(
      () => reg.register(note({ typeId: 'adv.clone', schema })),
      regError('SCHEMA_INVALID'),
      'registration must surface SchemaRegistryError for non-JSON schema payloads',
    );
  }
  assert.equal(reg.list().length, 0);
});

test('[REGRESSION] validate survives cyclic data, counts Unicode code points and inspects sparse array holes', () => {
  // A cyclic schema passed straight to validateJsonSchema must terminate with an issue, not overflow the stack.
  const cyclicSchema = { type: 'object', properties: {} };
  cyclicSchema.properties.self = cyclicSchema;
  const cyclicData = {};
  cyclicData.self = cyclicData;
  let issues;
  assert.doesNotThrow(() => { issues = validateJsonSchema(cyclicSchema, cyclicData); });
  assert.ok(issues.some((issue) => issue.includes('cycle')), JSON.stringify(issues));

  // Shared, non-cyclic references are not cycles and must validate cleanly.
  const shared = { n: 1 };
  const branchSchema = { type: 'object', properties: { a: { type: 'object', properties: { n: { type: 'integer' } } }, b: { type: 'object', properties: { n: { type: 'integer' } } } } };
  assert.deepEqual(validateJsonSchema(branchSchema, { a: shared, b: shared }), []);

  // minLength/maxLength count Unicode code points, not UTF-16 code units.
  const emoji = { type: 'string', minLength: 2, maxLength: 2 };
  assert.deepEqual(validateJsonSchema(emoji, '\u{1F600}\u{1F600}'), []);
  assert.ok(validateJsonSchema(emoji, '\u{1F600}').length > 0, 'one astral char is length 1, not 2');
  assert.ok(validateJsonSchema(emoji, '\u{1F600}\u{1F600}\u{1F600}').length > 0);

  // Sparse array holes must be visited as undefined items rather than skipped by forEach.
  const holes = new Array(2);
  holes[0] = 'a';
  const holeIssues = validateJsonSchema({ type: 'array', items: { type: 'string' } }, holes);
  assert.ok(holeIssues.some((issue) => issue.includes('data[1]')), JSON.stringify(holeIssues));
});

test('states and transitions are validated strictly and the documented defaults are exact', () => {
  const reg = new SchemaRegistry();
  const minimal = reg.register(note({ typeId: 'adv.min' }));
  assert.deepEqual(minimal.states, ['active']);
  assert.equal(minimal.initialState, 'active');
  assert.deepEqual(minimal.transitions, {});

  const withStates = reg.register(note({ typeId: 'adv.defaults', states: ['draft', 'live'] }));
  assert.equal(withStates.initialState, 'draft');
  const good = reg.register(note({
    typeId: 'adv.good', states: ['a', 'b', 'c'], initialState: 'b',
    transitions: { a: ['b'], b: ['c', 'a'], c: ['c'] },
  }));
  assert.deepEqual(good.transitions, { a: ['b'], b: ['c', 'a'], c: ['c'] });

  const bad = [
    { states: [] }, { states: ['a', 'a'] }, { states: ['a', 1] }, { states: ['a', ' '] }, { states: 'a' }, { states: null },
    { states: ['a'], initialState: 'b' }, { states: ['a'], initialState: 1 }, { states: ['a'], initialState: null }, { initialState: 'candidate' },
    { transitions: null }, { transitions: [] }, { transitions: 'x' }, { transitions: new Map() },
    { states: ['a', 'b'], transitions: { c: ['a'] } }, { states: ['a', 'b'], transitions: { a: ['c'] } },
    { states: ['a', 'b'], transitions: { a: [] } }, { states: ['a', 'b'], transitions: { a: ['b', 'b'] } },
    { states: ['a', 'b'], transitions: { a: [1] } }, { states: ['a', 'b'], transitions: { a: 'b' } },
    { states: ['a', 'b'], transitions: { a: [' '] } }, { states: ['a', 'b'], transitions: { toString: ['a'] } },
  ];
  for (const extra of bad) {
    const definition = note({ typeId: 'adv.bad', ...extra });
    assert.throws(() => reg.register(definition), regError('SCHEMA_INVALID'), JSON.stringify(extra));
    assert.equal(reg.has('adv.bad', 1), false, 'failed registration must not leave an entry');
  }
  // A failed definition does not poison the same key for a later valid registration.
  reg.register(note({ typeId: 'adv.bad', states: ['a'], transitions: {} }));
  assert.equal(reg.has('adv.bad', 1), true);

  for (const definition of [
    note({ typeId: 'adv.bad2', owner: '' }), note({ typeId: 'adv.bad2', owner: '   ' }), note({ typeId: 'adv.bad2', owner: 5 }),
    note({ typeId: 'adv.bad2', schemaVersion: 0 }), note({ typeId: 'adv.bad2', schemaVersion: 1.5 }),
    note({ typeId: 'adv.bad2', schemaVersion: '1' }), note({ typeId: 'adv.bad2', schemaVersion: null }),
    note({ typeId: 'Bad.Id' }), note({ typeId: 'a_b' }), note({ typeId: 'a..b' }), note({ typeId: 'a.' }), note({ typeId: '.a' }),
    note({ typeId: '1a' }), note({ typeId: 'a/b' }), note({ typeId: 'a b' }), note({ typeId: '' }),
    note({ typeId: 'adv.bad2', unknownTopLevel: true }),
    JSON.parse('{"typeId":"adv.bad2","schemaVersion":1,"owner":"tests","schema":{"type":"string"},"__proto__":{"polluted":true}}'),
  ]) {
    assert.throws(() => reg.register(definition), regError('SCHEMA_INVALID'), JSON.stringify(definition));
  }
  assert.equal(reg.has('adv.bad2', 1), false);
});

test('versions are isolated per typeId, latest is numeric and validate never falls back to another version', () => {
  const reg = new SchemaRegistry();
  for (const version of [2, 10, 1]) {
    reg.register(note({
      typeId: 'adv.ver', schemaVersion: version,
      schema: {
        type: 'object', required: version === 1 ? ['a'] : ['b'], additionalProperties: false,
        properties: { a: { type: 'string' }, b: { type: 'string' } },
      },
    }));
  }
  assert.equal(reg.latest('adv.ver').schemaVersion, 10);
  assert.deepEqual(reg.list('adv.ver').map((definition) => definition.schemaVersion), [1, 2, 10]);
  assert.equal(reg.latest('adv.none'), undefined);
  assert.deepEqual(reg.list('adv.none'), []);
  assert.deepEqual(reg.validate({ a: 'x' }, 'adv.ver', 1), []);
  assert.ok(reg.validate({ a: 'x' }, 'adv.ver', 2).some((issue) => issue.includes('b')));
  assert.throws(() => reg.validate({}, 'adv.ver', 3), regError('SCHEMA_NOT_FOUND'));
  assert.throws(() => reg.require('adv.ver', 11), regError('SCHEMA_NOT_FOUND'));
  reg.register(note({ typeId: 'adv.other', schemaVersion: 1 }));
  assert.equal(reg.latest('adv.other').typeId, 'adv.other');
  assert.equal(reg.latest('adv.ver').typeId, 'adv.ver');
  assert.throws(() => reg.register(note({ typeId: 'adv.ver', schemaVersion: 2 })), regError('SCHEMA_DUPLICATE'));
  assert.equal(reg.validate({ a: 'x' }, 'adv.ver', 2).length, 1, 'a duplicate registration must not overwrite the stored version');
  assert.equal(reg.list().length, 4);
});

test('definitions are deeply frozen and detached; prototype-shaped keys neither leak nor pollute Object.prototype', () => {
  const reg = new SchemaRegistry();
  const input = JSON.parse('{"typeId":"adv.proto","schemaVersion":1,"owner":"tests","schema":{"type":"object","required":["__proto__"],"additionalProperties":false,"properties":{"__proto__":{"type":"object","enum":[{"k":1}]},"constructor":{"type":"string"},"toString":{"type":"string"}}}}');
  const def = reg.register(input);
  assert.ok(Object.isFrozen(def));
  assert.ok(Object.isFrozen(def.schema.properties));
  assert.ok(Object.isFrozen(def.schema.properties['__proto__']));
  assert.ok(Object.isFrozen(def.schema.properties['__proto__'].enum));
  assert.ok(Object.isFrozen(def.schema.properties['__proto__'].enum[0]));
  assert.equal(Object.prototype.hasOwnProperty.call(def.schema.properties, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(def.schema.properties), Object.prototype);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  assert.deepEqual(reg.validate(JSON.parse('{"__proto__":{"k":1},"constructor":"y","toString":"z"}'), 'adv.proto', 1), []);
  assert.ok(reg.validate({}, 'adv.proto', 1).includes('data.__proto__ is required'));
  assert.ok(reg.validate(JSON.parse('{"__proto__":5}'), 'adv.proto', 1).includes('data.__proto__ must be object'));
  assert.ok(reg.validate(JSON.parse('{"__proto__":{"k":2}}'), 'adv.proto', 1).some((issue) => issue.includes('enum')));
  assert.ok(reg.validate(JSON.parse('{"__proto__":{"k":1},"extra":1}'), 'adv.proto', 1).some((issue) => issue.includes('extra')));

  input.schema.properties['__proto__'].enum[0].k = 99;
  assert.deepEqual(def.schema.properties['__proto__'].enum[0], { k: 1 }, 'caller mutation after registration must not leak in');
  assert.throws(() => { def.schema.properties['__proto__'].enum[0].k = 2; }, TypeError);
  assert.throws(() => { def.schema.properties['__proto__'].enum.push(1); }, TypeError);

  // Null-prototype schema objects are plain inputs; the stored snapshot is ordinary frozen data.
  const nullProto = Object.assign(Object.create(null), { type: 'string', minLength: 1 });
  const def2 = reg.register(note({ typeId: 'adv.nullproto', schema: nullProto }));
  assert.deepEqual(reg.validate('x', 'adv.nullproto', 1), []);
  assert.equal(Object.getPrototypeOf(def2.schema), Object.prototype);
});

test('each kernel gets an isolated registry service and disposing one plugin removes only its own service', async (t) => {
  const k1 = createKernel();
  const k2 = createKernel();
  t.after(async () => { try { await k1.dispose(); } catch { /* disposed */ } try { await k2.dispose(); } catch { /* disposed */ } });
  const h1 = k1.plugin(schemaRegistryPlugin);
  await h1.whenReady();
  const h2 = k2.plugin(schemaRegistryPlugin);
  await h2.whenReady();
  const r1 = k1.ctx.get(SCHEMA_REGISTRY_SERVICE);
  const r2 = k2.ctx.get(SCHEMA_REGISTRY_SERVICE);
  assert.ok(r1 instanceof SchemaRegistry);
  assert.ok(r2 instanceof SchemaRegistry);
  assert.notEqual(r1, r2);
  r1.register(note({ typeId: 'adv.only1' }));
  assert.equal(r1.has('adv.only1', 1), true);
  assert.equal(r2.has('adv.only1', 1), false);
  await h1.dispose();
  assert.equal(k1.ctx.get(SCHEMA_REGISTRY_SERVICE), undefined);
  assert.equal(k2.ctx.get(SCHEMA_REGISTRY_SERVICE), r2);
  assert.equal(schemaRegistryPlugin.name, 'schema-registry');
  assert.equal(SCHEMA_REGISTRY_SERVICE, 'schemaRegistry');
});
