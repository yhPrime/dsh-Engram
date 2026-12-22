// Public contracts for the K1 data foundation and K2 GAM core.
export {
  BLOB_REF_SCHEMA,
  BLOB_REF_REQUIRED_FIELDS,
  validateBlobRef,
} from './blob-ref.js';
export { ENGRAM_DIR_NAME, resolveDataRoot } from './paths.js';
export {
  STORAGE_CONTRACT,
  CONTENT_CONTRACT,
  SCHEMA_REGISTRY_CONTRACT,
  GAM_GRAPH_CONTRACT,
  WRITE_GATE_CONTRACT,
  STORAGE_PORT_METHODS,
  CONTENT_PORT_METHODS,
  SCHEMA_REGISTRY_METHODS,
  GAM_GRAPH_METHODS,
  WRITE_GATE_METHODS,
  K1_CONTRACTS,
  K2_CONTRACTS,
} from './ports.js';
