import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  BLOB_REF_SCHEMA,
  BLOB_REF_REQUIRED_FIELDS,
  CONTENT_CONTRACT,
  CONTENT_PORT_METHODS,
  EXPERIENCE_PACK_CONTRACT,
  EXPERIENCE_PACK_METHODS,
  SKILL_PACK_CONTRACT,
  SKILL_PACK_METHODS,
  EMBEDDING_LOCAL_CONTRACT,
  EMBEDDING_LOCAL_METHODS,
  INDEX_ENGINE_CONTRACT,
  INDEX_ENGINE_METHODS,
  DISCLOSURE_GATE_CONTRACT,
  DISCLOSURE_GATE_METHODS,
  SLEEP_RUNTIME_CONTRACT,
  SLEEP_RUNTIME_METHODS,
  K5_CONTRACTS,
  K6_CONTRACTS,
  VIEW_API_CONTRACT,
  VIEW_API_METHODS,
  UI_SHELL_CONTRACT,
  UI_SHELL_METHODS,
  COMMAND_API_CONTRACT,
  COMMAND_API_METHODS,
  SERVER_ADAPTER_CONTRACT,
  SERVER_ADAPTER_METHODS,
  CLIENT_ADAPTER_CONTRACT,
  CLIENT_ADAPTER_METHODS,
  K7_CONTRACTS,
  K8_CONTRACTS,
  FEATURE_SWITCH_HUB_CONTRACT,
  FEATURE_SWITCH_HUB_METHODS,
  GAM_GRAPH_CONTRACT,
  GOVERNANCE_CONTRACT,
  GOVERNANCE_METHODS,
  K3_CONTRACTS,
  K4_CONTRACTS,
  MEMORY_PACK_CONTRACT,
  MEMORY_PACK_METHODS,
  RULE_PACK_CONTRACT,
  RULE_PACK_METHODS,
  GAM_GRAPH_METHODS,
  K1_CONTRACTS,
  K2_CONTRACTS,
  SCHEMA_REGISTRY_CONTRACT,
  SCHEMA_REGISTRY_METHODS,
  STORAGE_CONTRACT,
  STORAGE_PORT_METHODS,
  WRITE_GATE_CONTRACT,
  WRITE_GATE_METHODS,
  resolveDataRoot,
  validateBlobRef,
} from '../src/index.js';
import { createKernel } from '../../engram-kernel/src/index.js';

const DIGEST = 'a'.repeat(64);

test('blob reference schema and validator accept only the canonical fields', () => {
  assert.deepEqual([...BLOB_REF_REQUIRED_FIELDS], ['algorithm', 'digest', 'size']);
  assert.ok(Object.isFrozen(BLOB_REF_SCHEMA));
  assert.ok(Object.isFrozen(BLOB_REF_SCHEMA.properties));
  assert.deepEqual(validateBlobRef({ algorithm: 'sha256', digest: DIGEST, size: 0 }), []);
  assert.deepEqual(validateBlobRef({ algorithm: 'sha256', digest: DIGEST, size: Number.MAX_SAFE_INTEGER }), []);
  const bad = [
    null, undefined, 0, 'x', [],
    { algorithm: 'sha1', digest: DIGEST, size: 0 },
    { algorithm: 'sha256', digest: DIGEST, size: -1 },
    { algorithm: 'sha256', digest: DIGEST, size: 1.5 },
    { algorithm: 'sha256', digest: DIGEST, size: Number.MAX_SAFE_INTEGER + 1 },
    { algorithm: 'sha256', digest: DIGEST.toUpperCase(), size: 0 },
    { algorithm: 'sha256', digest: 'a'.repeat(63), size: 0 },
    { algorithm: 'sha256', digest: DIGEST, size: 0, extra: true },
  ];
  for (const value of bad) assert.ok(validateBlobRef(value).length > 0, JSON.stringify(value));
});

test('K1 contract descriptors are frozen and can be registered in a kernel', async () => {
  assert.deepEqual(STORAGE_CONTRACT, { id: 'engram.storage.sqlite', version: '1.0.0' });
  assert.deepEqual(CONTENT_CONTRACT, { id: 'engram.storage.content', version: '1.0.0' });
  assert.equal(K1_CONTRACTS.length, 2);
  assert.ok(Object.isFrozen(K1_CONTRACTS));
  assert.deepEqual([...STORAGE_PORT_METHODS], ['transaction', 'migrate', 'backupTo', 'exec', 'prepare', 'run', 'get', 'all', 'close']);
  assert.deepEqual([...CONTENT_PORT_METHODS], ['putBlob', 'readBlob', 'statBlob', 'blobPath']);
  assert.ok(Object.isFrozen(STORAGE_PORT_METHODS));
  assert.ok(Object.isFrozen(CONTENT_PORT_METHODS));
  const kernel = createKernel();
  try {
    assert.deepEqual(kernel.contracts.define(STORAGE_CONTRACT), STORAGE_CONTRACT);
    assert.deepEqual(kernel.contracts.define(CONTENT_CONTRACT), CONTENT_CONTRACT);
    assert.equal(kernel.contracts.size, 2);
  } finally {
    await kernel.dispose();
  }
});


test('K2 contract descriptors name the schema, graph and write-gate ports and are frozen', () => {
  assert.deepEqual(SCHEMA_REGISTRY_CONTRACT, { id: 'engram.schema.registry', version: '1.0.0' });
  assert.deepEqual(GAM_GRAPH_CONTRACT, { id: 'engram.graph.gam', version: '1.0.0' });
  assert.deepEqual(WRITE_GATE_CONTRACT, { id: 'engram.write.gate', version: '1.1.0' });
  assert.deepEqual(K2_CONTRACTS, [SCHEMA_REGISTRY_CONTRACT, GAM_GRAPH_CONTRACT, WRITE_GATE_CONTRACT]);
  assert.deepEqual([...SCHEMA_REGISTRY_METHODS], ['register', 'get', 'require', 'latest', 'has', 'list', 'validate']);
  assert.deepEqual([...GAM_GRAPH_METHODS], [
    'ensureSchema', 'getNode', 'listNodes', 'listRevisions', 'listEdges', 'listOutbox',
    'createNode', 'reviseNode', 'transitionNode', 'addEdge',
  ]);
  assert.deepEqual([...WRITE_GATE_METHODS], ['submit', 'getCommand', 'listCommands', 'registerMutationHook']);
  for (const value of [K2_CONTRACTS, SCHEMA_REGISTRY_METHODS, GAM_GRAPH_METHODS, WRITE_GATE_METHODS]) {
    assert.ok(Object.isFrozen(value));
    for (const item of value) assert.ok(Object.isFrozen(item));
  }
  assert.equal(K1_CONTRACTS.length, 2);
});


test('K3 contract descriptors freeze the feature-switch hub and governance surfaces', () => {
  assert.deepEqual(FEATURE_SWITCH_HUB_CONTRACT, { id: 'engram.feature-switches', version: '1.0.0' });
  assert.deepEqual(GOVERNANCE_CONTRACT, { id: 'engram.governance', version: '1.0.0' });
  assert.deepEqual(K3_CONTRACTS, [FEATURE_SWITCH_HUB_CONTRACT, GOVERNANCE_CONTRACT]);
  assert.deepEqual([...FEATURE_SWITCH_HUB_METHODS], ['register', 'get', 'isEnabled', 'setEnabled', 'clearOverride', 'snapshot', 'onChange']);
  assert.deepEqual([...GOVERNANCE_METHODS], [
    'addSource', 'getSource', 'listSources', 'addEvidence', 'listEvidence', 'recordReview', 'listReviews',
    'recordFeedback', 'listFeedback', 'startRun', 'finishRun', 'getRun', 'listRuns',
  ]);
  for (const value of [K3_CONTRACTS, FEATURE_SWITCH_HUB_METHODS, GOVERNANCE_METHODS]) {
    assert.ok(Object.isFrozen(value));
    if (value === K3_CONTRACTS) for (const item of value) assert.ok(Object.isFrozen(item));
  }
});


test('K4 contract descriptors freeze the memory, experience, skill and appended rule pack surfaces', () => {
  assert.deepEqual(MEMORY_PACK_CONTRACT, { id: 'engram.memory', version: '1.0.0' });
  assert.deepEqual(RULE_PACK_CONTRACT, { id: 'engram.rule', version: '1.0.0' });
  assert.deepEqual(EXPERIENCE_PACK_CONTRACT, { id: 'engram.experience', version: '1.0.0' });
  assert.deepEqual(SKILL_PACK_CONTRACT, { id: 'engram.skill', version: '1.3.0' });
  assert.deepEqual(K4_CONTRACTS, [MEMORY_PACK_CONTRACT, EXPERIENCE_PACK_CONTRACT, SKILL_PACK_CONTRACT, RULE_PACK_CONTRACT]);
  assert.ok(Object.isFrozen(K4_CONTRACTS));
  assert.deepEqual([...SKILL_PACK_METHODS], [
    'draft', 'importDraft', 'revise', 'activate', 'deprecate', 'retire', 'restore',
    'get', 'list', 'read', 'readText', 'listFiles', 'history', 'admitCandidate', 'reviseTags',
  ]);
  assert.equal(SKILL_PACK_METHODS.length, 15);
  assert.ok(Object.isFrozen(SKILL_PACK_METHODS));
  assert.deepEqual([...EXPERIENCE_PACK_METHODS], [
    'capture', 'get', 'list', 'verify', 'activate', 'weaken', 'stale', 'reactivate',
    'supersede', 'retire', 'addSource', 'attachEvidence', 'recordOutcome',
  ]);
  assert.ok(Object.isFrozen(EXPERIENCE_PACK_METHODS));
  assert.deepEqual([...MEMORY_PACK_METHODS], [
    'capture', 'get', 'list', 'promote', 'approveBatch', 'reject', 'contest', 'resolveContest',
    'supersede', 'expire', 'retire', 'attachEvidence', 'recordFeedback',
  ]);
  assert.ok(Object.isFrozen(MEMORY_PACK_METHODS));
  assert.deepEqual([...RULE_PACK_METHODS], ['capture', 'get', 'list', 'activate', 'retire', 'assessGate', 'claim']);
  assert.ok(Object.isFrozen(RULE_PACK_METHODS));
});

test('resolveDataRoot follows explicit > DSH_HOME > home fallback without touching the disk', () => {
  const explicit = path.join(process.cwd(), 'explicit-root');
  assert.equal(resolveDataRoot({ dataRoot: explicit, env: { DSH_HOME: path.join(process.cwd(), 'env-root') } }), explicit);
  assert.equal(resolveDataRoot({ env: { DSH_HOME: path.join(process.cwd(), 'env-root') }, homeDir: path.join(process.cwd(), 'home') }),
    path.join(process.cwd(), 'env-root', 'engram'));
  assert.equal(resolveDataRoot({ env: {}, homeDir: path.join(process.cwd(), 'home') }),
    path.join(process.cwd(), 'home', '.dsh', 'engram'));
  assert.equal(resolveDataRoot({ env: { DSH_HOME: '   ' }, homeDir: path.join(process.cwd(), 'home') }),
    path.join(process.cwd(), 'home', '.dsh', 'engram'));
  assert.throws(() => resolveDataRoot({ dataRoot: '   ' }), TypeError);
  assert.throws(() => resolveDataRoot({ env: {}, homeDir: '' }), TypeError);
});

test('K5a contract descriptors freeze embedding-local and index-engine method surfaces', () => {
  assert.deepEqual(EMBEDDING_LOCAL_CONTRACT, { id: 'engram.embedding.local', version: '1.0.0' });
  assert.deepEqual(INDEX_ENGINE_CONTRACT, { id: 'engram.index', version: '1.1.0' });
  assert.deepEqual([...EMBEDDING_LOCAL_METHODS], ['embed', 'embedMany', 'similarity', 'status']);
  assert.deepEqual([...INDEX_ENGINE_METHODS], [
    'upsert', 'remove', 'clear', 'rebuild', 'search', 'searchLexical', 'searchSemantic', 'expandNeighbors', 'stats',
    'syncPending', 'syncNode', 'status', 'rebuildAndVerify', 'semanticObserve', 'semanticStep', 'semanticStatus',
  ]);
  assert.ok(Object.isFrozen(EMBEDDING_LOCAL_CONTRACT)); assert.ok(Object.isFrozen(INDEX_ENGINE_CONTRACT));
  assert.ok(Object.isFrozen(EMBEDDING_LOCAL_METHODS)); assert.ok(Object.isFrozen(INDEX_ENGINE_METHODS));
});


test('K5b contract descriptors freeze disclosure gate and the complete K5 set', () => {
  assert.deepEqual(DISCLOSURE_GATE_CONTRACT, { id: 'engram.disclosure', version: '1.0.0' });
  assert.deepEqual([...DISCLOSURE_GATE_METHODS], ['status', 'propose', 'open', 'find', 'read', 'feedback']);
  assert.deepEqual(K5_CONTRACTS, [EMBEDDING_LOCAL_CONTRACT, INDEX_ENGINE_CONTRACT, DISCLOSURE_GATE_CONTRACT]);
  assert.ok(Object.isFrozen(DISCLOSURE_GATE_CONTRACT)); assert.ok(Object.isFrozen(DISCLOSURE_GATE_METHODS)); assert.ok(Object.isFrozen(K5_CONTRACTS));
});


test('K6 contract descriptors freeze sleep runtime method surface', () => {
  assert.deepEqual(SLEEP_RUNTIME_CONTRACT, { id: 'engram.sleep.runtime', version: '1.0.0' });
  assert.deepEqual([...SLEEP_RUNTIME_METHODS], ['status', 'getCursor', 'run', 'skillProvenance']);
  assert.deepEqual(K6_CONTRACTS, [SLEEP_RUNTIME_CONTRACT]);
  assert.ok(Object.isFrozen(SLEEP_RUNTIME_CONTRACT)); assert.ok(Object.isFrozen(SLEEP_RUNTIME_METHODS)); assert.ok(Object.isFrozen(K6_CONTRACTS));
});


test('K7 contract descriptors freeze view-api and ui-shell method surfaces', () => {
  assert.deepEqual(VIEW_API_CONTRACT, { id: 'engram.view.api', version: '1.0.0' });
  assert.deepEqual(UI_SHELL_CONTRACT, { id: 'engram.ui.shell', version: '1.0.0' });
  assert.deepEqual([...VIEW_API_METHODS], ['overview', 'starMap', 'knowledgeTree', 'inbox', 'skillManager', 'runtimeTrace', 'controls', 'home', 'getView']);
  assert.deepEqual([...UI_SHELL_METHODS], ['bootstrap', 'getView', 'listContributions', 'registerContribution']);
  assert.deepEqual(COMMAND_API_CONTRACT, { id: 'engram.command.api', version: '1.0.0' });
  assert.deepEqual([...COMMAND_API_METHODS], ['listActions', 'execute']);
  assert.deepEqual(K7_CONTRACTS, [VIEW_API_CONTRACT, UI_SHELL_CONTRACT, COMMAND_API_CONTRACT]);
  assert.ok(Object.isFrozen(K7_CONTRACTS)); assert.ok(Object.isFrozen(VIEW_API_METHODS)); assert.ok(Object.isFrozen(UI_SHELL_METHODS)); assert.ok(Object.isFrozen(COMMAND_API_METHODS));
});

test('K8 server adapter contract freezes its operation surface', () => {
  assert.deepEqual(SERVER_ADAPTER_CONTRACT, { id: 'engram.server.adapter', version: '1.0.0' });
  assert.deepEqual([...SERVER_ADAPTER_METHODS], ['status', 'propose', 'open', 'find', 'read', 'feedback', 'runSleep', 'sessionEnded', 'listTools', 'buildToolDefinitions', 'callTool']);
  assert.deepEqual(CLIENT_ADAPTER_CONTRACT, { id: 'engram.client.adapter', version: '1.0.0' });
  assert.deepEqual([...CLIENT_ADAPTER_METHODS], ['listContributions', 'getView', 'executeCommand', 'renderLocalPage']);
  assert.deepEqual(K8_CONTRACTS, [SERVER_ADAPTER_CONTRACT, CLIENT_ADAPTER_CONTRACT]);
  assert.ok(Object.isFrozen(K8_CONTRACTS)); assert.ok(Object.isFrozen(SERVER_ADAPTER_METHODS)); assert.ok(Object.isFrozen(CLIENT_ADAPTER_METHODS));
});
