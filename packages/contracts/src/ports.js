// plan: K2 freezes the schema-registry, GAM graph and write-gate provider surfaces.
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}

export const STORAGE_CONTRACT = Object.freeze({ id: 'engram.storage.sqlite', version: '1.0.0' });
export const CONTENT_CONTRACT = Object.freeze({ id: 'engram.storage.content', version: '1.0.0' });
export const SCHEMA_REGISTRY_CONTRACT = Object.freeze({ id: 'engram.schema.registry', version: '1.0.0' });
export const GAM_GRAPH_CONTRACT = Object.freeze({ id: 'engram.graph.gam', version: '1.0.0' });
export const WRITE_GATE_CONTRACT = Object.freeze({ id: 'engram.write.gate', version: '1.0.0' });

export const STORAGE_PORT_METHODS = deepFreeze([
  'transaction', 'migrate', 'backupTo', 'exec', 'prepare', 'run', 'get', 'all', 'close',
]);
export const CONTENT_PORT_METHODS = deepFreeze(['putBlob', 'readBlob', 'statBlob', 'blobPath']);
export const SCHEMA_REGISTRY_METHODS = deepFreeze([
  'register', 'get', 'require', 'latest', 'has', 'list', 'validate',
]);
export const GAM_GRAPH_METHODS = deepFreeze([
  'ensureSchema', 'getNode', 'listNodes', 'listRevisions', 'listEdges', 'listOutbox',
  'createNode', 'reviseNode', 'transitionNode', 'addEdge',
]);
export const WRITE_GATE_METHODS = deepFreeze(['submit', 'getCommand', 'listCommands']);

export const K1_CONTRACTS = deepFreeze([STORAGE_CONTRACT, CONTENT_CONTRACT]);
export const K2_CONTRACTS = deepFreeze([SCHEMA_REGISTRY_CONTRACT, GAM_GRAPH_CONTRACT, WRITE_GATE_CONTRACT]);
