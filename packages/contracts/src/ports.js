// plan: K1 freezes the method names of the two storage ports it actually consumes.
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}

export const STORAGE_CONTRACT = Object.freeze({ id: 'engram.storage.sqlite', version: '1.0.0' });
export const CONTENT_CONTRACT = Object.freeze({ id: 'engram.storage.content', version: '1.0.0' });

export const STORAGE_PORT_METHODS = deepFreeze([
  'transaction', 'migrate', 'backupTo', 'exec', 'prepare', 'run', 'get', 'all', 'close',
]);
export const CONTENT_PORT_METHODS = deepFreeze(['putBlob', 'readBlob', 'statBlob', 'blobPath']);

export const K1_CONTRACTS = deepFreeze([STORAGE_CONTRACT, CONTENT_CONTRACT]);
