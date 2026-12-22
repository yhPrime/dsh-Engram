# engram-schema-registry · K2

Runtime type registry for typed GAM data. A definition binds `(typeId, schemaVersion)` to an owner, a JSON-Schema subset, allowed states, an initial state and the allowed transitions. The registry is intentionally in-memory: domain packs register their definitions again when they load.

## Use

```js
import { createKernel } from 'engram-kernel'
import { schemaRegistryPlugin } from 'engram-schema-registry'

const kernel = createKernel()
await kernel.plugin(schemaRegistryPlugin).whenReady()
const registry = kernel.ctx.get('schemaRegistry')
registry.register({
  typeId: 'memory.fact', schemaVersion: 1, owner: 'memory-pack',
  schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
  states: ['candidate', 'active', 'retired'], initialState: 'candidate',
  transitions: { candidate: ['active'], active: ['retired'] },
})
registry.validate({ text: 'ok' }, 'memory.fact', 1) // []
```

The service name is `schemaRegistry`; inject it with `inject: ['schemaRegistry']`.

## Definition

`{ typeId, schemaVersion, owner, schema, states?, initialState?, transitions? }`

- `typeId`: lowercase dotted identifier such as `memory.fact` or `experience.lesson`.
- `schemaVersion`: positive safe integer. Multiple versions of the same typeId are allowed; `latest(typeId)` returns the greatest registered one. Writes must name a version explicitly; there is no automatic migration.
- `owner`: non-empty string naming the pack that owns the type.
- `states` defaults to `['active']`; names are unique non-empty strings. `initialState` defaults to `states[0]` and must be a member. Every transition source and target must be a state.
- `transitions` maps a state to the array of directly allowed next states (default `{}`). K2 write-gate enforces this map; GAM graph itself does not.
- Registered definitions are detached, deeply frozen snapshots. Re-registering the same `(typeId, schemaVersion)` throws `SCHEMA_DUPLICATE`. Unknown top-level fields and unknown schema keywords are rejected (fail closed).
- A definition must contain only plain JSON values: no `Date`, `Map`, typed array, function, `undefined`, bigint, NaN/Infinity, sparse array holes or cyclic references. The schema JSON value tree is capped at 100 nesting levels (each `properties` object counts as a level); malformed input throws `SCHEMA_INVALID` instead of leaking a clone/freeze/storage error. Symbol and non-enumerable keys are ignored (the JSON round-trip drops them).

## Supported JSON Schema subset

`type` (string or array; null/integer/number/object/array/string/boolean), `required`, `properties`, `additionalProperties` (boolean only), `items` (single schema), `enum`, `const`, `minimum`, `maximum`, `minLength`, `maxLength`, `pattern`, `minItems`, `maxItems`. Metadata keywords `$schema`, `title`, `description` are allowed and ignored. There is no `$ref`, `oneOf`, `anyOf`, `allOf`, `format`, tuple `items` or schema-valued `additionalProperties` in K2.

`validate(data, typeId, schemaVersion)` returns an array of human-readable issues rooted at `data`; it does not throw for a schema-shaped data mismatch. Missing type/version throws `SchemaRegistryError` with `SCHEMA_NOT_FOUND`. Non-array JS objects (including class instances) are checked for `required`/`properties`/`additionalProperties`; cyclic data yields an issue instead of recursing forever. String lengths (`minLength`/`maxLength`) count Unicode code points. `pattern` is evaluated by JavaScript RegExp without a backtracking/time guard: register patterns only from trusted packs and treat catastrophic regexes as a residual risk.

## API

- `register(definition)` → frozen definition
- `get(typeId, schemaVersion)` → definition or `undefined`
- `require(typeId, schemaVersion)` → definition or throws `SCHEMA_NOT_FOUND`
- `latest(typeId)` → highest-version definition or `undefined`
- `has(typeId, schemaVersion)`, `list(typeId?)`, `validate(data, typeId, schemaVersion)`

Error codes: `SCHEMA_INVALID`, `SCHEMA_DUPLICATE`, `SCHEMA_NOT_FOUND`.

## Boundary

No persistence, no domain definitions, no lifecycle execution and no writes. The three domain packs and future migration tooling can register definitions; K2 does not ship them. Depends on no third-party package. Tests: `node --test "test/*.test.js"` from this directory.
