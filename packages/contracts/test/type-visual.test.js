// plan: m8-P3 VC-VISUAL-1/2 contracts tests: single truth table, face counts, flat sentinel and mirrors.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  BLOB_REF_SCHEMA,
} from '../src/index.js';
import {
  TYPE_VISUAL_VERSION, TYPE_VISUAL_DATA, GEOMETRIES, TYPE_VISUAL, TYPE_LEVELS, ICONS, FLAT_TYPE_VISUAL,
  resolveTypeVisual, createTypeVisualRegistry, registerLevel, registerType,
} from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const BEGIN = '// @engram-generated type-visual begin';
const END = '// @engram-generated type-visual end';
const FILES = ['packages/adapters/dsh-engram/client.js', 'packages/ui/ui-shell/src/star-map.js'];

function mirrorBlock(relative) {
  const text = fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8');
  const begin = text.indexOf(BEGIN); const end = text.indexOf(END);
  assert.ok(begin >= 0 && end > begin, relative + ' has the generated marker block');
  assert.equal(text.indexOf(BEGIN, begin + 1), -1, relative + ' has one begin marker');
  assert.equal(text.indexOf(END, end + 1), -1, relative + ' has one end marker');
  const body = text.slice(begin + BEGIN.length, end).trim();
  const match = body.match(/^const ENGRAM_TYPE_VISUAL_DATA = (.*);$/s);
  assert.ok(match, relative + ' mirror body is a JSON data const');
  return JSON.parse(match[1]);
}

test('VC-VISUAL-1 shape truth table: memory dodecahedron, experience octahedron, skill cube, rule tetrahedron, root icosahedron, theme sphere', () => {
  assert.equal(TYPE_VISUAL_VERSION, 1);
  const expected = {
    icosahedron: { vertices: 12, edges: 30, faces: 20 },
    dodecahedron: { vertices: 20, edges: 30, faces: 12 },
    octahedron: { vertices: 6, edges: 12, faces: 8 },
    cube: { vertices: 8, edges: 12, faces: 6 },
    tetrahedron: { vertices: 4, edges: 6, faces: 4 },
  };
  for (const [id, counts] of Object.entries(expected)) {
    const geometry = GEOMETRIES[id];
    assert.equal(geometry.vertices, counts.vertices, id + ' vertices');
    assert.equal(geometry.edges, counts.edges, id + ' edges');
    assert.equal(geometry.faces, counts.faces, id + ' faces');
    assert.equal(typeof geometry.radius, 'number');
  }
  assert.equal(GEOMETRIES.sphere.container, true);
  assert.equal(GEOMETRIES.sphere.faces, 0);
  assert.equal(TYPE_VISUAL.fact.geometry, 'dodecahedron'); assert.equal(TYPE_VISUAL.fact.faces, 12);
  assert.equal(TYPE_VISUAL.lesson.geometry, 'octahedron'); assert.equal(TYPE_VISUAL.lesson.faces, 8);
  assert.equal(TYPE_VISUAL.skill.geometry, 'cube'); assert.equal(TYPE_VISUAL.skill.faces, 6);
  assert.equal(TYPE_VISUAL.rule.geometry, 'tetrahedron'); assert.equal(TYPE_VISUAL.rule.faces, 4);
  assert.equal(TYPE_VISUAL.root.geometry, 'icosahedron'); assert.equal(TYPE_VISUAL.root.faces, 20);
  assert.equal(TYPE_VISUAL.theme.geometry, 'sphere'); assert.equal(TYPE_VISUAL.theme.role, 'container');
  assert.deepEqual(TYPE_LEVELS, { 'memory.fact': 'fact', 'experience.lesson': 'lesson', 'skill.entry': 'skill', 'rule.directive': 'rule' });
  for (const [levelId, entry] of Object.entries(TYPE_VISUAL)) {
    assert.equal(entry.levelId, levelId);
    assert.ok(['root', 'level', 'container'].includes(entry.role));
    assert.equal(typeof entry.order, 'number');
    assert.ok(entry.icon in ICONS, levelId + ' icon exists');
    assert.ok('flatFallback' in entry);
    assert.equal(typeof entry.labelKey, 'string');
  }
  for (const icon of Object.values(ICONS)) {
    assert.equal(icon.viewBox, '0 0 24 24');
    assert.equal(icon.strokeWidth, 1.5);
    assert.ok(Array.isArray(icon.paths) && icon.paths.length > 0);
  }
  assert.ok('note' in ICONS && 'compass' in ICONS && 'wrench' in ICONS && 'balance-scale' in ICONS && 'dot' in ICONS);
  assert.equal(TYPE_VISUAL.fact.icon, 'note'); assert.equal(TYPE_VISUAL.lesson.icon, 'compass');
  assert.equal(TYPE_VISUAL.skill.icon, 'wrench'); assert.equal(TYPE_VISUAL.rule.icon, 'balance-scale');
  assert.equal(FLAT_TYPE_VISUAL.icon, 'dot');
  assert.ok(Object.isFrozen(TYPE_VISUAL_DATA) && Object.isFrozen(GEOMETRIES) && Object.isFrozen(TYPE_VISUAL) && Object.isFrozen(ICONS));
});

test('VC-VISUAL-2 resolveTypeVisual returns the truth-table geometry and the flat sentinel for every unknown id', () => {
  for (const [typeId, levelId] of Object.entries(TYPE_LEVELS)) {
    const visual = resolveTypeVisual(typeId);
    assert.equal(visual.levelId, levelId);
    assert.equal(visual.geometry, TYPE_VISUAL[levelId].geometry);
    assert.equal(visual.shape, visual.geometry);
    assert.equal(visual.faces, TYPE_VISUAL[levelId].faces);
    assert.equal(visual.flat, false);
    assert.equal(resolveTypeVisual(typeId), visual, 'resolution is cached and stable');
  }
  assert.equal(resolveTypeVisual('root').geometry, 'icosahedron');
  assert.equal(resolveTypeVisual('theme').geometry, 'sphere');
  for (const unknown of ['custom.type', 'constructor', '__proto__', 'toString', 'memory', '', 'FLAT', null, undefined, 1, {}, [], 'memory.fact ']) {
    const visual = resolveTypeVisual(unknown);
    assert.equal(visual.geometry, 'flat', String(unknown) + ' geometry is flat');
    assert.equal(visual.shape, 'flat');
    assert.equal(visual.levelId, null);
    assert.equal(visual.role, 'unknown');
    assert.equal(visual.faces, 0);
    assert.equal(visual.icon, 'dot');
    assert.equal(visual.labelKey, 'ui.type.other');
    assert.equal(visual.flat, true);
    assert.equal(visual.flatFallback.icon, 'dot');
    assert.equal(visual, FLAT_TYPE_VISUAL);
  }
  assert.equal(Object.isFrozen(FLAT_TYPE_VISUAL), true);
  assert.equal('geom' in resolveTypeVisual('nope'), false);
  assert.equal(resolveTypeVisual('nope').icon, 'dot');
});

test('VC-VISUAL-1/2 generated mirror blocks deepEqual the contracts truth table and pass --check', () => {
  const truth = JSON.parse(JSON.stringify(TYPE_VISUAL_DATA));
  assert.deepEqual(truth, {
    version: TYPE_VISUAL_VERSION,
    geometries: JSON.parse(JSON.stringify(GEOMETRIES)),
    visual: JSON.parse(JSON.stringify(TYPE_VISUAL)),
    levels: JSON.parse(JSON.stringify(TYPE_LEVELS)),
    icons: JSON.parse(JSON.stringify(ICONS)),
  });
  for (const relative of FILES) {
    assert.deepEqual(mirrorBlock(relative), truth, relative + ' mirror matches contracts exactly (no drift)');
  }
  const script = path.join(REPO_ROOT, 'scripts/sync-type-visual.mjs');
  const check = spawnSync(process.execPath, [script, '--check'], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(check.status, 0, 'sync-type-visual --check must pass: ' + (check.stderr || check.stdout));
  assert.match(check.stdout, /in sync/);
});

test('VC-VISUAL-1 type-visual registry inherits shapes from existing levels and rejects duplicates or illegal declarations', () => {
  const registry = createTypeVisualRegistry();
  assert.equal(registry.resolve('memory.fact').geometry, 'dodecahedron');
  assert.equal(registry.resolve('constructor').geometry, 'flat');
  assert.equal(registry.resolve('root').geometry, 'icosahedron');
  assert.equal(registry.resolve('theme').geometry, 'sphere');
  const level = registry.registerLevel('artifact', { geometry: 'cube', icon: 'note', labelKey: 'ui.type.other' });
  assert.equal(level.faces, 6); assert.equal(level.role, 'level');
  assert.equal(registry.resolve('artifact'), FLAT_TYPE_VISUAL, 'a level without a type id stays unknown until a type is registered');
  const added = registry.registerType('artifact.sheet', { levelId: 'artifact', icon: 'compass' });
  assert.equal(added.geometry, 'cube'); assert.equal(added.faces, 6); assert.equal(added.levelId, 'artifact');
  assert.equal(added.icon, 'compass'); assert.equal(added.labelKey, 'ui.type.other');
  assert.equal(added.flatFallback.icon, 'compass');
  assert.equal(registry.resolve('artifact.sheet').geometry, 'cube');
  assert.equal(registry.registerType('artifact.plan', { levelId: 'artifact', icon: 'wrench', labelKey: 'ui.type.other' }).geometry, 'cube');
  const viaFunction = registerType(registry, 'artifact.note', { levelId: 'artifact', icon: 'note' });
  assert.equal(viaFunction.geometry, 'cube');
  assert.equal(registerLevel(registry, 'panel', { geometry: 'tetrahedron', icon: 'dot', labelKey: 'ui.type.other' }).faces, 4);
  for (const [label, fn] of [
    ['duplicate level', () => registry.registerLevel('artifact', { geometry: 'cube', icon: 'note', labelKey: 'x' })],
    ['duplicate base level', () => registry.registerLevel('fact', { geometry: 'cube', icon: 'note', labelKey: 'x' })],
    ['bad level id', () => registry.registerLevel('Bad Id', { geometry: 'cube', icon: 'note', labelKey: 'x' })],
    ['unknown geometry', () => registry.registerLevel('newshape', { geometry: 'flat', icon: 'note', labelKey: 'x' })],
    ['faces mismatch', () => registry.registerLevel('mismatch', { geometry: 'cube', faces: 4, icon: 'note', labelKey: 'x' })],
    ['duplicate order', () => registry.registerLevel('dup-order', { geometry: 'cube', icon: 'note', labelKey: 'x', order: 1 })],
    ['unknown icon', () => registry.registerLevel('bad-icon', { geometry: 'cube', icon: 'rocket', labelKey: 'x' })],
    ['unknown level key', () => registry.registerLevel('bad-key', { geometry: 'cube', icon: 'note', labelKey: 'x', shape: 'cube' })],
    ['duplicate type', () => registry.registerType('artifact.sheet', { levelId: 'artifact', icon: 'note' })],
    ['base type', () => registry.registerType('memory.fact', { levelId: 'fact', icon: 'note' })],
    ['missing levelId', () => registry.registerType('artifact.none', { icon: 'note' })],
    ['unknown levelId', () => registry.registerType('artifact.none', { levelId: 'missing', icon: 'note' })],
    ['prototype levelId', () => registry.registerType('artifact.proto', { levelId: '__proto__', icon: 'note' })],
    ['override geometry', () => registry.registerType('artifact.override', { levelId: 'artifact', icon: 'note', geometry: 'sphere' })],
    ['override faces', () => registry.registerType('artifact.faces', { levelId: 'artifact', icon: 'note', faces: 4 })],
    ['missing icon', () => registry.registerType('artifact.noicon', { levelId: 'artifact' })],
    ['bad type id', () => registry.registerType('NoDots', { levelId: 'artifact', icon: 'note' })],
    ['prototype type id', () => registry.registerType('__proto__', { levelId: 'artifact', icon: 'note' })],
  ]) {
    assert.throws(fn, (error) => error.code === 'TYPE_VISUAL_INVALID', label + ' must be rejected');
  }
  assert.equal(registry.resolve('artifact.override').geometry, 'flat', 'rejected declarations never register');
});

test('VC-VISUAL-1 registry instances are isolated from the frozen base exports', () => {
  const registry = createTypeVisualRegistry();
  registry.registerType('custom.edge', { levelId: 'rule', icon: 'dot' });
  assert.equal(registry.resolve('custom.edge').geometry, 'tetrahedron');
  assert.equal(resolveTypeVisual('custom.edge').geometry, 'flat', 'base resolveTypeVisual stays frozen to the truth table');
  assert.equal('custom.edge' in TYPE_LEVELS, false);
  assert.throws(() => registerType(registry, 'custom.edge', { levelId: 'rule', icon: 'dot' }), { code: 'TYPE_VISUAL_INVALID' });
  assert.throws(() => registerLevel(null, 'x', { geometry: 'cube', icon: 'note', labelKey: 'x' }), { code: 'TYPE_VISUAL_INVALID' });
  assert.throws(() => registerType(null, 'x.y', { levelId: 'fact', icon: 'note' }), { code: 'TYPE_VISUAL_INVALID' });
  const levels = registry.listLevels(); assert.ok(Object.isFrozen(levels)); assert.ok(levels.some((entry) => entry.levelId === 'artifact') === false);
  assert.equal(Object.isFrozen(registry), true);
  assert.equal(BLOB_REF_SCHEMA !== undefined, true);
});

test('VC-VISUAL-1 registry resolve keeps registered type metadata (icon/labelKey/flatFallback); level only supplies shape', () => {
  const registry = createTypeVisualRegistry();
  const level = registry.registerLevel('extra', { geometry: 'octahedron', icon: 'dot', labelKey: 'ui.level.extra' });
  assert.equal(level.icon, 'dot'); assert.equal(level.labelKey, 'ui.level.extra');
  const added = registry.registerType('custom.fact', { levelId: 'extra', icon: 'note', labelKey: 'ui.reg.extra' });
  assert.equal(added.icon, 'note'); assert.equal(added.labelKey, 'ui.reg.extra');
  assert.deepEqual(JSON.parse(JSON.stringify(added.flatFallback)), { icon: 'note', labelKey: 'ui.reg.extra' });
  const resolved = registry.resolve('custom.fact');
  assert.equal(resolved.icon, 'note', 'type icon wins over the level icon');
  assert.equal(resolved.labelKey, 'ui.reg.extra', 'type labelKey wins over the level labelKey');
  assert.deepEqual(JSON.parse(JSON.stringify(resolved.flatFallback)), { icon: 'note', labelKey: 'ui.reg.extra' }, 'type flatFallback survives resolve');
  assert.equal(resolved.fallback.icon, 'note'); assert.equal(resolved.fallback.labelKey, 'ui.reg.extra');
  assert.equal(resolved.geometry, 'octahedron', 'shape is still inherited from the level');
  assert.equal(resolved.shape, 'octahedron'); assert.equal(resolved.faces, 8); assert.equal(resolved.levelId, 'extra');
  assert.equal(resolved.flat, false);
  assert.equal(registry.resolve('custom.fact'), added, 'registered visual is returned consistently by resolve');
  const derived = registry.registerType('custom.note', { levelId: 'extra', icon: 'wrench' });
  assert.equal(derived.icon, 'wrench'); assert.equal(derived.labelKey, 'ui.level.extra', 'labelKey falls back to the level when omitted');
  const derivedResolved = registry.resolve('custom.note');
  assert.equal(derivedResolved.icon, 'wrench'); assert.equal(derivedResolved.labelKey, 'ui.level.extra');
  assert.deepEqual(JSON.parse(JSON.stringify(derivedResolved.flatFallback)), { icon: 'wrench', labelKey: 'ui.level.extra' });
  assert.equal(derivedResolved.geometry, 'octahedron');
  assert.equal(resolveTypeVisual('custom.fact').geometry, 'flat', 'base resolve remains frozen to the built-in truth table');
  assert.equal(resolveTypeVisual('memory.fact').icon, 'note');
});
