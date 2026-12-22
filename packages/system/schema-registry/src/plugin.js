// plan: provide a fresh runtime schema registry for one kernel instance.
import { SchemaRegistry } from './registry.js';

export const SCHEMA_REGISTRY_SERVICE = 'schemaRegistry';

export const schemaRegistryPlugin = {
  name: 'schema-registry',
  apply(ctx) {
    ctx.provide(SCHEMA_REGISTRY_SERVICE, new SchemaRegistry());
  },
};
