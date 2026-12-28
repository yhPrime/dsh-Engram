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
export const WRITE_GATE_CONTRACT = Object.freeze({ id: 'engram.write.gate', version: '1.1.0' });
export const FEATURE_SWITCH_HUB_CONTRACT = Object.freeze({ id: 'engram.feature-switches', version: '1.0.0' });
export const GOVERNANCE_CONTRACT = Object.freeze({ id: 'engram.governance', version: '1.0.0' });
export const MEMORY_PACK_CONTRACT = Object.freeze({ id: 'engram.memory', version: '1.0.0' });
export const RULE_PACK_CONTRACT = Object.freeze({ id: 'engram.rule', version: '1.0.0' });
export const EXPERIENCE_PACK_CONTRACT = Object.freeze({ id: 'engram.experience', version: '1.0.0' });
export const SKILL_PACK_CONTRACT = Object.freeze({ id: 'engram.skill', version: '1.3.0' });
export const EMBEDDING_LOCAL_CONTRACT = Object.freeze({ id: 'engram.embedding.local', version: '1.0.0' });
export const INDEX_ENGINE_CONTRACT = Object.freeze({ id: 'engram.index', version: '1.1.0' });
export const DISCLOSURE_GATE_CONTRACT = Object.freeze({ id: 'engram.disclosure', version: '1.0.0' });
export const SLEEP_RUNTIME_CONTRACT = Object.freeze({ id: 'engram.sleep.runtime', version: '1.0.0' });
export const VIEW_API_CONTRACT = Object.freeze({ id: 'engram.view.api', version: '1.0.0' });
export const UI_SHELL_CONTRACT = Object.freeze({ id: 'engram.ui.shell', version: '1.0.0' });
export const COMMAND_API_CONTRACT = Object.freeze({ id: 'engram.command.api', version: '1.0.0' });
export const SERVER_ADAPTER_CONTRACT = Object.freeze({ id: 'engram.server.adapter', version: '1.0.0' });
export const CLIENT_ADAPTER_CONTRACT = Object.freeze({ id: 'engram.client.adapter', version: '1.0.0' });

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
export const WRITE_GATE_METHODS = deepFreeze(['submit', 'getCommand', 'listCommands', 'registerMutationHook']);
export const FEATURE_SWITCH_HUB_METHODS = deepFreeze([
  'register', 'get', 'isEnabled', 'setEnabled', 'clearOverride', 'snapshot', 'onChange',
]);
export const GOVERNANCE_METHODS = deepFreeze([
  'addSource', 'getSource', 'listSources', 'addEvidence', 'listEvidence', 'recordReview', 'listReviews',
  'recordFeedback', 'listFeedback', 'startRun', 'finishRun', 'getRun', 'listRuns',
]);
export const MEMORY_PACK_METHODS = deepFreeze([
  'capture', 'get', 'list', 'promote', 'approveBatch', 'reject', 'contest', 'resolveContest',
  'supersede', 'expire', 'retire', 'attachEvidence', 'recordFeedback',
]);
export const RULE_PACK_METHODS = deepFreeze([
  'capture', 'get', 'list', 'activate', 'retire', 'assessGate', 'claim',
]);
export const EXPERIENCE_PACK_METHODS = deepFreeze([
  'capture', 'get', 'list', 'verify', 'activate', 'weaken', 'stale', 'reactivate',
  'supersede', 'retire', 'addSource', 'attachEvidence', 'recordOutcome',
]);
export const SKILL_PACK_METHODS = deepFreeze([
  'draft', 'importDraft', 'revise', 'activate', 'deprecate', 'retire', 'restore',
  'get', 'list', 'read', 'readText', 'listFiles', 'history', 'admitCandidate', 'reviseTags',
]);
export const EMBEDDING_LOCAL_METHODS = deepFreeze(['embed', 'embedMany', 'similarity', 'status']);
export const INDEX_ENGINE_METHODS = deepFreeze([
  'upsert', 'remove', 'clear', 'rebuild', 'search', 'searchLexical',
  'searchSemantic', 'expandNeighbors', 'stats',
  'syncPending', 'syncNode', 'status', 'rebuildAndVerify',
  'semanticObserve', 'semanticStep', 'semanticStatus',
]);
export const DISCLOSURE_GATE_METHODS = deepFreeze(['status', 'propose', 'open', 'find', 'read', 'feedback']);
export const SLEEP_RUNTIME_METHODS = deepFreeze(['status', 'getCursor', 'run', 'skillProvenance']);
export const VIEW_API_METHODS = deepFreeze(['overview', 'starMap', 'knowledgeTree', 'inbox', 'skillManager', 'runtimeTrace', 'controls', 'home', 'getView']);
export const UI_SHELL_METHODS = deepFreeze(['bootstrap', 'getView', 'listContributions', 'registerContribution']);
export const COMMAND_API_METHODS = deepFreeze(['listActions', 'execute']);
export const SERVER_ADAPTER_METHODS = deepFreeze(['status', 'propose', 'open', 'find', 'read', 'feedback', 'runSleep', 'sessionEnded', 'listTools', 'buildToolDefinitions', 'callTool']);
export const CLIENT_ADAPTER_METHODS = deepFreeze(['listContributions', 'getView', 'executeCommand', 'renderLocalPage']);

export const K1_CONTRACTS = deepFreeze([STORAGE_CONTRACT, CONTENT_CONTRACT]);
export const K2_CONTRACTS = deepFreeze([SCHEMA_REGISTRY_CONTRACT, GAM_GRAPH_CONTRACT, WRITE_GATE_CONTRACT]);
export const K3_CONTRACTS = deepFreeze([FEATURE_SWITCH_HUB_CONTRACT, GOVERNANCE_CONTRACT]);
export const K4_CONTRACTS = deepFreeze([MEMORY_PACK_CONTRACT, EXPERIENCE_PACK_CONTRACT, SKILL_PACK_CONTRACT, RULE_PACK_CONTRACT]);
export const K5_CONTRACTS = deepFreeze([EMBEDDING_LOCAL_CONTRACT, INDEX_ENGINE_CONTRACT, DISCLOSURE_GATE_CONTRACT]);
export const K6_CONTRACTS = deepFreeze([SLEEP_RUNTIME_CONTRACT]);
export const K7_CONTRACTS = deepFreeze([VIEW_API_CONTRACT, UI_SHELL_CONTRACT, COMMAND_API_CONTRACT]);
export const K8_CONTRACTS = deepFreeze([SERVER_ADAPTER_CONTRACT, CLIENT_ADAPTER_CONTRACT]);
