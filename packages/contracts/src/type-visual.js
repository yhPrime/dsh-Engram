// plan: m8-P3 type visual single source of truth. Shape/level/icon truth table for knowledge types.
// Zero imports, browser-safe (no DOM or Node globals). The JSON data block is mirrored into
// packages/adapters/dsh-engram/client.js and packages/ui/ui-shell/src/star-map.js by
// scripts/sync-type-visual.mjs; never edit those mirror blocks by hand.

export const TYPE_VISUAL_VERSION = 1;

const icons = {
  note: {
    viewBox: '0 0 24 24',
    strokeWidth: 1.5,
    paths: [
      'M6 3.5h8.5L18.5 7.5V20.5H6Z',
      'M14.5 3.5V7.5H18.5',
      'M9 11.5h6',
      'M9 15h6',
      'M9 18.5h3.5',
    ],
  },
  compass: {
    viewBox: '0 0 24 24',
    strokeWidth: 1.5,
    paths: [
      'M12 3.2a8.8 8.8 0 1 0 0 17.6a8.8 8.8 0 1 0 0-17.6Z',
      'M15.6 8.4l-2 5.2-5.2 2 2-5.2Z',
    ],
  },
  wrench: {
    viewBox: '0 0 24 24',
    strokeWidth: 1.5,
    paths: [
      'M14.5 6.5a3.9 3.9 0 0 0-5.1 4.7l-5 5a1.8 1.8 0 0 0 2.5 2.5l5-5a3.9 3.9 0 0 0 4.7-5.1l-2.3 2.3-1.9-.4-.4-1.9Z',
    ],
  },
  'balance-scale': {
    viewBox: '0 0 24 24',
    strokeWidth: 1.5,
    paths: [
      'M12 4v16',
      'M8 20h8',
      'M5 7h14',
      'M5 7l-2.4 4.6a2.6 2.6 0 0 0 4.8 0Z',
      'M19 7l-2.4 4.6a2.6 2.6 0 0 0 4.8 0Z',
    ],
  },
  dot: {
    viewBox: '0 0 24 24',
    strokeWidth: 1.5,
    paths: ['M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5Z'],
  },
  sun: {
    viewBox: '0 0 24 24',
    strokeWidth: 1.5,
    paths: [
      'M12 7.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9Z',
      'M12 2.5v2.2',
      'M12 19.3v2.2',
      'M2.5 12h2.2',
      'M19.3 12h2.2',
      'M5.3 5.3l1.6 1.6',
      'M17.1 17.1l1.6 1.6',
      'M18.7 5.3l-1.6 1.6',
      'M6.9 17.1l-1.6 1.6',
    ],
  },
  orbit: {
    viewBox: '0 0 24 24',
    strokeWidth: 1.5,
    paths: [
      'M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15Z',
      'M3.8 12c0-1.6 3.7-2.9 8.2-2.9s8.2 1.3 8.2 2.9-3.7 2.9-8.2 2.9-8.2-1.3-8.2-2.9Z',
      'M12 10.8a1.2 1.2 0 1 0 0 2.4a1.2 1.2 0 1 0 0-2.4Z',
    ],
  },
};
const ICONS = Object.freeze(Object.fromEntries(Object.entries(icons).map(([id, icon]) => [id, Object.freeze({ viewBox: icon.viewBox, strokeWidth: icon.strokeWidth, paths: Object.freeze(icon.paths.slice()) })])));

const geometries = {
  icosahedron: { id: 'icosahedron', vertices: 12, edges: 30, faces: 20, radius: 18 },
  dodecahedron: { id: 'dodecahedron', vertices: 20, edges: 30, faces: 12, radius: 22 },
  octahedron: { id: 'octahedron', vertices: 6, edges: 12, faces: 8, radius: 15 },
  cube: { id: 'cube', vertices: 8, edges: 12, faces: 6, radius: 15 },
  tetrahedron: { id: 'tetrahedron', vertices: 4, edges: 6, faces: 4, radius: 13 },
  sphere: { id: 'sphere', vertices: 0, edges: 0, faces: 0, radius: 12, container: true },
};
const GEOMETRIES = Object.freeze(Object.fromEntries(Object.entries(geometries).map(([id, geometry]) => [id, Object.freeze({ ...geometry })])));

const TYPE_LEVELS = Object.freeze({
  'memory.fact': 'fact',
  'experience.lesson': 'lesson',
  'skill.entry': 'skill',
  'rule.directive': 'rule',
});

function levelVisual(levelId, role, order, geometry, icon, labelKey) {
  const fallback = Object.freeze({ icon, labelKey });
  return Object.freeze({
    levelId,
    role,
    order,
    geometry,
    faces: GEOMETRIES[geometry].faces,
    flatFallback: fallback,
    icon,
    labelKey,
  });
}

const TYPE_VISUAL = Object.freeze({
  root: levelVisual('root', 'root', 0, 'icosahedron', 'sun', 'ui.type.root'),
  fact: levelVisual('fact', 'level', 1, 'dodecahedron', 'note', 'ui.type.memory'),
  lesson: levelVisual('lesson', 'level', 2, 'octahedron', 'compass', 'ui.type.experience'),
  skill: levelVisual('skill', 'level', 3, 'cube', 'wrench', 'ui.type.skill'),
  rule: levelVisual('rule', 'level', 4, 'tetrahedron', 'balance-scale', 'ui.type.rule'),
  theme: levelVisual('theme', 'container', 5, 'sphere', 'orbit', 'ui.type.theme'),
});

const FLAT_VISUAL = Object.freeze({
  levelId: null,
  role: 'unknown',
  order: 0,
  geometry: 'flat',
  shape: 'flat',
  faces: 0,
  icon: 'dot',
  labelKey: 'ui.type.other',
  flat: true,
  fallback: Object.freeze({ icon: 'dot', labelKey: 'ui.type.other' }),
  flatFallback: Object.freeze({ icon: 'dot', labelKey: 'ui.type.other' }),
});

export { ICONS, GEOMETRIES, TYPE_LEVELS, TYPE_VISUAL, FLAT_VISUAL as FLAT_TYPE_VISUAL };

function hasOwn(object, key) { return Object.prototype.hasOwnProperty.call(object, key); }

function visualFor(typeId, levels, types = TYPE_LEVELS, typeMeta = null) {
  if (typeof typeId !== 'string') return FLAT_VISUAL;
  let levelId = null;
  if (hasOwn(types, typeId)) levelId = types[typeId];
  else if (typeId === 'root' || typeId === 'theme') levelId = typeId;
  if (levelId === null || !hasOwn(levels, levelId)) return FLAT_VISUAL;
  const entry = levels[levelId];
  // Registered type metadata wins over the inherited level icon/label; the level stays the shape source.
  const meta = typeMeta !== null && hasOwn(typeMeta, typeId) ? typeMeta[typeId] : null;
  const icon = meta === null ? entry.icon : meta.icon;
  const labelKey = meta === null ? entry.labelKey : meta.labelKey;
  const flatFallback = meta === null ? entry.flatFallback : meta.flatFallback;
  return Object.freeze({
    typeId,
    levelId,
    role: entry.role,
    order: entry.order,
    geometry: entry.geometry,
    shape: entry.geometry,
    faces: entry.faces,
    icon,
    labelKey,
    flat: false,
    fallback: flatFallback,
    flatFallback,
  });
}

const RESOLVED = new Map();
export function resolveTypeVisual(typeId) {
  if (typeof typeId !== 'string') return FLAT_VISUAL;
  if (!hasOwn(TYPE_LEVELS, typeId) && typeId !== 'root' && typeId !== 'theme') return FLAT_VISUAL;
  if (!RESOLVED.has(typeId)) RESOLVED.set(typeId, visualFor(typeId, TYPE_VISUAL));
  return RESOLVED.get(typeId);
}

export const TYPE_VISUAL_DATA = Object.freeze({
  version: TYPE_VISUAL_VERSION,
  geometries: GEOMETRIES,
  visual: TYPE_VISUAL,
  levels: TYPE_LEVELS,
  icons: ICONS,
});

function invalid(message) {
  const error = new Error('TYPE_VISUAL_INVALID: ' + message);
  error.code = 'TYPE_VISUAL_INVALID';
  return error;
}
function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function assertPlainObject(value, name) {
  if (!isPlainObject(value)) throw invalid(name + ' must be a plain object');
}
function assertAllowedKeys(value, allowed, name) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw invalid(name + ' has unknown key: ' + key);
}
function assertLevelId(levelId, levels) {
  if (typeof levelId !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(levelId)) throw invalid('levelId must be a lowercase kebab identifier');
  if (hasOwn(levels, levelId)) throw invalid('duplicate levelId: ' + levelId);
}
function assertIcon(icon, name) {
  if (typeof icon !== 'string' || !hasOwn(ICONS, icon)) throw invalid(name + ' must be a known icon id');
}
function assertLabelKey(labelKey, name) {
  if (typeof labelKey !== 'string' || labelKey.trim().length === 0) throw invalid(name + ' must be a non-empty string');
}
function assertFlatFallback(value, name) {
  assertPlainObject(value, name);
  assertAllowedKeys(value, ['icon', 'labelKey'], name);
  assertIcon(value.icon, name + '.icon');
  assertLabelKey(value.labelKey, name + '.labelKey');
  return Object.freeze({ icon: value.icon, labelKey: value.labelKey });
}

export function createTypeVisualRegistry() {
  const levels = Object.fromEntries(Object.entries(TYPE_VISUAL).map(([id, entry]) => [id, entry]));
  const types = Object.fromEntries(Object.entries(TYPE_LEVELS));
  const typeMeta = {};
  const resolved = new Map();
  const registry = {
    registerLevel(levelId, descriptor) {
      assertLevelId(levelId, levels);
      assertPlainObject(descriptor, 'level descriptor');
      assertAllowedKeys(descriptor, ['geometry', 'icon', 'labelKey', 'role', 'order', 'faces', 'flatFallback'], 'level descriptor');
      if (typeof descriptor.geometry !== 'string' || !hasOwn(GEOMETRIES, descriptor.geometry)) throw invalid('geometry must be a known geometry id');
      const geometry = GEOMETRIES[descriptor.geometry];
      if (descriptor.faces !== undefined && descriptor.faces !== geometry.faces) throw invalid('faces must match geometry ' + geometry.id + ' (' + geometry.faces + ')');
      assertIcon(descriptor.icon, 'icon');
      assertLabelKey(descriptor.labelKey, 'labelKey');
      const role = descriptor.role === undefined ? 'level' : descriptor.role;
      if (typeof role !== 'string' || role.trim().length === 0) throw invalid('role must be a non-empty string');
      const usedOrders = new Set(Object.values(levels).map((entry) => entry.order));
      const order = descriptor.order === undefined ? Math.max(0, ...usedOrders) + 1 : descriptor.order;
      if (!Number.isSafeInteger(order) || order < 0) throw invalid('order must be a non-negative integer');
      if (usedOrders.has(order)) throw invalid('duplicate order: ' + order);
      const fallback = descriptor.flatFallback === undefined ? Object.freeze({ icon: descriptor.icon, labelKey: descriptor.labelKey }) : assertFlatFallback(descriptor.flatFallback, 'flatFallback');
      const entry = Object.freeze({
        levelId, role, order,
        geometry: geometry.id,
        faces: geometry.faces,
        flatFallback: fallback,
        icon: descriptor.icon,
        labelKey: descriptor.labelKey,
      });
      levels[levelId] = entry;
      resolved.clear();
      return entry;
    },
    registerType(typeId, descriptor) {
      if (typeof typeId !== 'string' || !/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(typeId)) throw invalid('typeId must be a dotted lowercase identifier');
      if (hasOwn(types, typeId)) throw invalid('duplicate typeId: ' + typeId);
      assertPlainObject(descriptor, 'type descriptor');
      assertAllowedKeys(descriptor, ['levelId', 'icon', 'labelKey'], 'type descriptor');
      if (typeof descriptor.levelId !== 'string' || !hasOwn(levels, descriptor.levelId)) throw invalid('type descriptor must reference an existing levelId');
      assertIcon(descriptor.icon, 'icon');
      const level = levels[descriptor.levelId];
      const labelKey = descriptor.labelKey === undefined ? level.labelKey : descriptor.labelKey;
      assertLabelKey(labelKey, 'labelKey');
      const flatFallback = Object.freeze({ icon: descriptor.icon, labelKey });
      types[typeId] = descriptor.levelId;
      typeMeta[typeId] = Object.freeze({ icon: descriptor.icon, labelKey, flatFallback });
      const visual = visualFor(typeId, levels, types, typeMeta);
      resolved.set(typeId, visual);
      return visual;
    },
    resolve(typeId) {
      if (typeof typeId !== 'string') return FLAT_VISUAL;
      let levelId = null;
      if (hasOwn(types, typeId)) levelId = types[typeId];
      else if (typeId === 'root' || typeId === 'theme') levelId = typeId;
      if (levelId === null || !hasOwn(levels, levelId)) return FLAT_VISUAL;
      if (!resolved.has(typeId)) resolved.set(typeId, visualFor(typeId, levels, types, typeMeta));
      return resolved.get(typeId);
    },
    listLevels() { return Object.freeze(Object.values(levels)); },
    listTypes() { return Object.freeze({ ...types }); },
  };
  return Object.freeze(registry);
}

export function registerLevel(registry, levelId, descriptor) {
  if (!registry || typeof registry.registerLevel !== 'function') throw invalid('registry must come from createTypeVisualRegistry');
  return registry.registerLevel(levelId, descriptor);
}
export function registerType(registry, typeId, descriptor) {
  if (!registry || typeof registry.registerType !== 'function') throw invalid('registry must come from createTypeVisualRegistry');
  return registry.registerType(typeId, descriptor);
}
