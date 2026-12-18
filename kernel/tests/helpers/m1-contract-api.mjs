/**
 * Test-side public-contract loader for M1 black-box tests.
 * It only imports documented public persistence modules and never reaches into
 * internals or creates backdoor methods. Missing modules fail loudly with
 * M1_CONTRACT_DEPENDENCY_MISSING instead of being mocked or silently skipped.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PERSISTENCE_DIR = fileURLToPath(new URL('../../persistence/', import.meta.url))

export const PUBLIC_MODULE_FILES = Object.freeze({
  paths: 'paths.js',
  errors: 'errors.js',
  driver: 'driver.js',
  migrations: 'migrations.js',
  actor: 'write-actor.js',
  read: 'read-index.js',
  gam: 'gam-repository.js',
  index: 'index.js',
})

export function dependencyError(message) {
  const error = new Error(message)
  error.code = 'M1_CONTRACT_DEPENDENCY_MISSING'
  return error
}

export async function loadPersistence(name) {
  const file = PUBLIC_MODULE_FILES[name]
  if (!file) throw new Error(`unknown persistence module key: ${name}`)
  const full = path.join(PERSISTENCE_DIR, file)
  if (!fs.existsSync(full)) {
    throw dependencyError(`M1 contract dependency missing: kernel/persistence/${file} (${name}) is not implemented yet`)
  }
  try {
    return await import(pathToFileURL(full).href)
  } catch (error) {
    if (error && error.code === 'ERR_MODULE_NOT_FOUND') {
      const wrapped = dependencyError(`M1 contract dependency could not load kernel/persistence/${file}: ${error.message}`)
      wrapped.cause = error
      throw wrapped
    }
    throw error
  }
}

export async function requireExport(name, exportName) {
  const mod = await loadPersistence(name)
  if (typeof mod[exportName] !== 'function') {
    throw dependencyError(`M1 public contract ${PUBLIC_MODULE_FILES[name]} does not export ${exportName}`)
  }
  return mod[exportName]
}

export async function call(fn, ...args) {
  if (typeof fn !== 'function') throw new Error('contract call target is not a function')
  return await fn(...args)
}

/**
 * Opens a fresh synthetic database through the public driver + migrations and
 * returns the still-open writer connection. Tests that need only a DB handle
 * (schema/constraint attacks) must close it themselves.
 */
export async function migrateFreshDb(dataDir, { appliedBy = 'm1-contract-test' } = {}) {
  const dbPath = path.join(dataDir, 'engram.sqlite3')
  const openWriterConnection = await requireExport('driver', 'openWriterConnection')
  const migrateDatabase = await requireExport('migrations', 'migrateDatabase')
  const db = await openWriterConnection(dbPath)
  try {
    const result = migrateDatabase(db, { appliedBy })
    if (result && typeof result.then === 'function') await result
    return db
  } catch (error) {
    try { db.close() } catch { /* ignore */ }
    throw error
  }
}

/**
 * Full sqlite fixture: migrate v1, close writer, then write the marker the
 * public read-index requires. Default backend is intentionally NOT changed
 * from legacy to sqlite automatically by any test helper of the product.
 */
export async function setupSqliteDir(dataDir, { generation = 'm1-contract-test-gen' } = {}) {
  const db = await migrateFreshDb(dataDir)
  try { db.close() } catch { /* ignore */ }
  const writeStoreStateAtomic = await requireExport('paths', 'writeStoreStateAtomic')
  await writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation, schemaVersion: 1 })
  return dataDir
}

/** Alias used by read/actor tests: returns the prepared temp dataDir. */
export async function migrateFresh(dataDir, options) {
  return await setupSqliteDir(dataDir, options)
}

export async function assertSchema(db) {
  const assertDatabaseSchema = await requireExport('migrations', 'assertDatabaseSchema')
  const result = assertDatabaseSchema(db, { allowNewer: false })
  if (result && typeof result.then === 'function') await result
  return result
}

export async function openActor(dataDir, options = {}) {
  const openWriteActor = await requireExport('actor', 'openWriteActor')
  const actor = await openWriteActor({ dataDir, actor: 'm1-contract-test', ...options })
  if (!actor) throw new Error('openWriteActor returned no actor handle')
  return actor
}

export async function closeActor(actor) {
  if (!actor || typeof actor.close !== 'function') return
  await actor.close()
}

/** M1 public surface (lead m00161 + storage m00181): top-level actor.putNode. */
export async function actorPutNode(actor, input) {
  if (!actor || typeof actor.putNode !== 'function') throw new Error('WriteActor public surface lacks top-level putNode')
  return await actor.putNode(input)
}

export async function actorLink(actor, input) {
  if (!actor || typeof actor.linkPointer !== 'function') throw new Error('WriteActor public surface lacks top-level linkPointer')
  return await actor.linkPointer(input)
}

export async function openRead(dataDir) {
  if (!fs.existsSync(path.join(dataDir, 'engram-store.json'))) {
    throw dependencyError('M1 contract fixture prerequisite: engram-store.json sqlite marker must exist before openReadIndex')
  }
  const openReadIndex = await requireExport('read', 'openReadIndex')
  const read = await openReadIndex(dataDir)
  if (!read) throw new Error('openReadIndex returned no handle')
  return read
}

export async function closeRead(read) {
  if (read && typeof read.close === 'function') await read.close()
}

export async function closeQuietly(resource) {
  try {
    if (resource && typeof resource.close === 'function') await resource.close()
  } catch { /* cleanup must not mask the assertion */ }
}

export function assertDependencyAvailable() {}
