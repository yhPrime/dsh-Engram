/**
 * Public M1 persistence facade. Domain modules stay independently importable;
 * this barrel only re-exports their supported surface.
 */
export * from './errors.js'
export * from './paths.js'
export * from './driver.js'
export * from './migrations.js'
export * from './gam-repository.js'
export * from './write-actor.js'
export * from './read-index.js'
export * from './l0-store.js'
export * from './backup.js'
export * from './maintenance.js'
