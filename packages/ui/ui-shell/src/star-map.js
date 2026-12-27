// plan: K7b pure Canvas star map. Scene geometry is deterministic; every visual switch has a real draw effect.
// No DOM globals, no Node built-ins, no timers. Caller supplies a CanvasRenderingContext2D-like object.

export class StarMapRenderError extends Error {
  constructor(code, message) { super(message ?? code); this.name = 'StarMapRenderError'; this.code = code ?? 'STAR_MAP_INVALID'; }
}
export const STAR_MAP_LAYOUTS = Object.freeze(['orbit', 'layers']);
export const STAR_MAP_DEFAULTS = Object.freeze({ layout: 'orbit', width: 960, height: 640, time: 0, labels: false, layers: true, relations: true, motion: true, breathing: true, stardust: true });

const TAU = Math.PI * 2;
const PHI = (1 + Math.sqrt(5)) / 2;
const TYPE_LAYER = new Map([['memory.fact', 0], ['experience.lesson', 1], ['skill.entry', 2]]);
const LAYER_LABEL = ['memory', 'experience', 'skill'];
// @engram-generated type-visual begin
const ENGRAM_TYPE_VISUAL_DATA = {"version":1,"geometries":{"icosahedron":{"id":"icosahedron","vertices":12,"edges":30,"faces":20,"radius":18},"dodecahedron":{"id":"dodecahedron","vertices":20,"edges":30,"faces":12,"radius":22},"octahedron":{"id":"octahedron","vertices":6,"edges":12,"faces":8,"radius":15},"cube":{"id":"cube","vertices":8,"edges":12,"faces":6,"radius":15},"tetrahedron":{"id":"tetrahedron","vertices":4,"edges":6,"faces":4,"radius":13},"sphere":{"id":"sphere","vertices":0,"edges":0,"faces":0,"radius":12,"container":true}},"visual":{"root":{"levelId":"root","role":"root","order":0,"geometry":"icosahedron","faces":20,"flatFallback":{"icon":"sun","labelKey":"ui.type.root"},"icon":"sun","labelKey":"ui.type.root"},"fact":{"levelId":"fact","role":"level","order":1,"geometry":"dodecahedron","faces":12,"flatFallback":{"icon":"note","labelKey":"ui.type.memory"},"icon":"note","labelKey":"ui.type.memory"},"lesson":{"levelId":"lesson","role":"level","order":2,"geometry":"octahedron","faces":8,"flatFallback":{"icon":"compass","labelKey":"ui.type.experience"},"icon":"compass","labelKey":"ui.type.experience"},"skill":{"levelId":"skill","role":"level","order":3,"geometry":"cube","faces":6,"flatFallback":{"icon":"wrench","labelKey":"ui.type.skill"},"icon":"wrench","labelKey":"ui.type.skill"},"rule":{"levelId":"rule","role":"level","order":4,"geometry":"tetrahedron","faces":4,"flatFallback":{"icon":"balance-scale","labelKey":"ui.type.rule"},"icon":"balance-scale","labelKey":"ui.type.rule"},"theme":{"levelId":"theme","role":"container","order":5,"geometry":"sphere","faces":0,"flatFallback":{"icon":"orbit","labelKey":"ui.type.theme"},"icon":"orbit","labelKey":"ui.type.theme"}},"levels":{"memory.fact":"fact","experience.lesson":"lesson","skill.entry":"skill","rule.directive":"rule"},"icons":{"note":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M6 3.5h8.5L18.5 7.5V20.5H6Z","M14.5 3.5V7.5H18.5","M9 11.5h6","M9 15h6","M9 18.5h3.5"]},"compass":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M12 3.2a8.8 8.8 0 1 0 0 17.6a8.8 8.8 0 1 0 0-17.6Z","M15.6 8.4l-2 5.2-5.2 2 2-5.2Z"]},"wrench":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M14.5 6.5a3.9 3.9 0 0 0-5.1 4.7l-5 5a1.8 1.8 0 0 0 2.5 2.5l5-5a3.9 3.9 0 0 0 4.7-5.1l-2.3 2.3-1.9-.4-.4-1.9Z"]},"balance-scale":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M12 4v16","M8 20h8","M5 7h14","M5 7l-2.4 4.6a2.6 2.6 0 0 0 4.8 0Z","M19 7l-2.4 4.6a2.6 2.6 0 0 0 4.8 0Z"]},"dot":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5Z"]},"sun":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M12 7.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9Z","M12 2.5v2.2","M12 19.3v2.2","M2.5 12h2.2","M19.3 12h2.2","M5.3 5.3l1.6 1.6","M17.1 17.1l1.6 1.6","M18.7 5.3l-1.6 1.6","M6.9 17.1l-1.6 1.6"]},"orbit":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15Z","M3.8 12c0-1.6 3.7-2.9 8.2-2.9s8.2 1.3 8.2 2.9-3.7 2.9-8.2 2.9-8.2-1.3-8.2-2.9Z","M12 10.8a1.2 1.2 0 1 0 0 2.4a1.2 1.2 0 1 0 0-2.4Z"]}}};
// @engram-generated type-visual end
const TYPE_VISUAL = ENGRAM_TYPE_VISUAL_DATA;
const GEOMETRY_DEFS = TYPE_VISUAL.geometries;
const SHAPE_RADIUS = new Map([...Object.values(GEOMETRY_DEFS).map((geometry) => [geometry.id, geometry.radius]), ['flat', GEOMETRY_DEFS.sphere.radius]]);

function isPlainObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) return false; const p = Object.getPrototypeOf(value); return p === Object.prototype || p === null; }
function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
function hash32(value) { let h = 2166136261; const s = String(value); for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function themeColor(themeId) { const h = hash32(themeId); return 'hsl(' + (h % 360) + ', ' + (62 + ((h >>> 9) % 18)) + '%, ' + (58 + ((h >>> 17) % 10)) + '%)'; }

function opts(input) {
  if (input === undefined) input = {};
  if (!isPlainObject(input)) throw new StarMapRenderError('STAR_MAP_INVALID', 'render options must be an object');
  const c = { ...input }; const allowed = new Set([...Object.keys(STAR_MAP_DEFAULTS), 'selectedId']);
  for (const key of Object.keys(c)) if (!allowed.has(key)) throw new StarMapRenderError('STAR_MAP_INVALID', 'unknown render option: ' + key);
  const out = { ...STAR_MAP_DEFAULTS, ...c };
  if (!STAR_MAP_LAYOUTS.includes(out.layout)) throw new StarMapRenderError('STAR_MAP_INVALID', 'layout must be orbit or layers');
  if (!finite(out.width) || out.width < 320 || out.width > 8192) throw new StarMapRenderError('STAR_MAP_INVALID', 'width must be finite 320..8192');
  if (!finite(out.height) || out.height < 240 || out.height > 8192) throw new StarMapRenderError('STAR_MAP_INVALID', 'height must be finite 240..8192');
  if (!finite(out.time) || out.time < 0) throw new StarMapRenderError('STAR_MAP_INVALID', 'time must be a finite non-negative number');
  for (const key of ['labels', 'layers', 'relations', 'motion', 'breathing', 'stardust']) if (typeof out[key] !== 'boolean') throw new StarMapRenderError('STAR_MAP_INVALID', key + ' must be boolean');
  if (out.selectedId !== undefined && (typeof out.selectedId !== 'string' || !out.selectedId.trim())) throw new StarMapRenderError('STAR_MAP_INVALID', 'selectedId must be a non-empty string');
  return out;
}

function makeGeometry() {
  const tetra = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
  const octa = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const cube = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) cube.push([x, y, z]);
  const ico = []; for (const s1 of [-1, 1]) for (const s2 of [-1, 1]) { ico.push([0, s1, s2 * PHI], [s1, s2 * PHI, 0], [s2 * PHI, 0, s1]); }
  const dodec = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) dodec.push([x, y, z]);
  for (const s1 of [-1, 1]) for (const s2 of [-1, 1]) { dodec.push([0, s1 / PHI, s2 * PHI], [s1 / PHI, s2 * PHI, 0], [s2 * PHI, 0, s1 / PHI]); }
  const edgeFor = (verts, test) => { const edges = []; for (let i = 0; i < verts.length; i += 1) for (let j = i + 1; j < verts.length; j += 1) if (test(verts[i], verts[j])) edges.push([i, j]); return { vertices: verts, edges }; };
  const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const builders = new Map([
    ['octahedron', edgeFor(octa, (a, b) => Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) < 0.01)],
    ['cube', edgeFor(cube, (a, b) => Math.abs(dist2(a, b) - 4) < 0.01)],
    ['icosahedron', edgeFor(ico, (a, b) => Math.abs(dist2(a, b) - 4) < 0.01)],
    ['dodecahedron', edgeFor(dodec, (a, b) => dist2(a, b) < 1.6)],
    ['tetrahedron', edgeFor(tetra, () => true)],
    ['sphere', edgeFor(octa, () => false)],
  ]);
  const out = new Map();
  for (const id of Object.keys(GEOMETRY_DEFS)) if (builders.has(id)) out.set(id, builders.get(id));
  return out;
}
const GEOMETRY = makeGeometry();
function knownShape(shape) { return typeof shape === 'string' && Object.prototype.hasOwnProperty.call(GEOMETRY_DEFS, shape) ? shape : null; }
function nodeShape(shape) { return knownShape(shape) ?? 'flat'; }
function themeShape() { return TYPE_VISUAL.visual.theme.geometry; }
function rootShape(shape) { return knownShape(shape) ?? TYPE_VISUAL.visual.root.geometry; }

function layerOfType(typeId) { return TYPE_LAYER.get(typeId) ?? 0; }
function rotateAbout(x, y, z, yaw, pitch) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const x1 = x * cy + z * sy; const z1 = -x * sy + z * cy;
  return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
}
function makeCamera(o) {
  const min = Math.min(o.width, o.height);
  return { focal: Math.max(360, min * 1.15), centerX: o.width / 2, centerY: o.height / 2, yaw: 0.12 + (o.motion ? Math.sin(o.time * 0.25) * 0.10 : 0), pitch: 0.32 + (o.motion ? Math.sin(o.time * 0.17) * 0.04 : 0) };
}
function project(point, cam) {
  const [x, y, z] = rotateAbout(point[0], point[1], point[2], cam.yaw, cam.pitch);
  const depth = clamp(z, -cam.focal * 0.85, cam.focal * 8);
  const scale = cam.focal / (cam.focal + depth);
  return { x: cam.centerX + x * scale, y: cam.centerY + y * scale, z, scale };
}
function stardustFor(o, motionTime) {
  const count = Math.round(clamp((o.width * o.height) / 14000, 28, 90)); const out = [];
  for (let i = 0; i < count; i += 1) {
    const a = hash32('dust-a-' + i), b = hash32('dust-b-' + i);
    const x = ((a % 10000) / 10000) * o.width + (motionTime ? Math.sin(o.time * 0.05 + i) * 2 : 0);
    const y = ((b % 10000) / 10000) * o.height + (motionTime ? Math.cos(o.time * 0.04 + i) * 1.5 : 0);
    out.push({ x: ((x % o.width) + o.width) % o.width, y: ((y % o.height) + o.height) % o.height, r: 0.6 + (a % 13) / 10, alpha: 0.18 + (b % 35) / 100 });
  }
  return out;
}

export function buildStarMapScene(viewModelInput, input) {
  if (!viewModelInput || typeof viewModelInput !== 'object') throw new StarMapRenderError('STAR_MAP_INVALID', 'viewModel must be a starMap DTO');
  let viewModel;
  try { viewModel = structuredClone(viewModelInput); } catch (error) { throw new StarMapRenderError('STAR_MAP_INVALID', 'viewModel must be a readable starMap DTO: ' + (error && error.message ? error.message : String(error))); }
  if (!Array.isArray(viewModel.nodes) || !Array.isArray(viewModel.themes) || !Array.isArray(viewModel.edges) || !viewModel.root) throw new StarMapRenderError('STAR_MAP_INVALID', 'viewModel must be a starMap DTO');
  const o = opts(input); const motionTime = o.motion ? o.time : 0; const breatheTime = o.breathing ? o.time : 0;
  const width = o.width, height = o.height; const min = Math.min(width, height); const centerX = width / 2, centerY = height / 2;
  const themeColorMap = new Map(); for (const theme of viewModel.themes) themeColorMap.set(theme.id, themeColor(theme.id));
  const themeIndex = new Map(viewModel.themes.map((theme, i) => [theme.id, i]));
  const themePositions = new Map(); const themes = []; const nodes = []; const layers = []; const orbits = [];
  const scene = { layout: o.layout, width, height, time: o.time, motionTime, breathingTime: breatheTime, camera: null, root: null, themes, nodes, edges: [], layers, spines: [], orbits, stardust: o.stardust ? stardustFor(o, motionTime) : [] };

  if (o.layout === 'layers') {
    const cam = makeCamera(o); scene.camera = cam;
    const topY = -height * 0.23, midY = 0, lowY = height * 0.23; const layerY = [topY, midY, lowY];
    const plateW = width * 0.78, plateD = min * 0.55;
    for (let i = 0; i < 3; i += 1) {
      const corners = [project([-plateW / 2, layerY[i], -plateD / 2], cam), project([plateW / 2, layerY[i], -plateD / 2], cam), project([plateW / 2, layerY[i], plateD / 2], cam), project([-plateW / 2, layerY[i], plateD / 2], cam)];
      layers.push({ index: i, typeId: [...TYPE_LAYER.keys()][i], label: LAYER_LABEL[i], y: layerY[i], corners });
    }
    const themeCount = viewModel.themes.length || 1; const themeStep = (width * 0.62) / Math.max(1, themeCount); const themeSpan = themeStep * (themeCount - 1);
    viewModel.themes.forEach((theme, i) => {
      const x = centerX - themeSpan / 2 + i * themeStep; const pos = project([x, topY - height * 0.08, 0], cam);
      themes.push({ id: theme.id, label: theme.label ?? theme.theme ?? 'Uncategorized', shape: themeShape(), count: theme.count ?? 0, color: themeColorMap.get(theme.id), x, y: topY - height * 0.08, z: 0, screenX: pos.x, screenY: pos.y, scale: pos.scale });
      themePositions.set(theme.id, { x, z: 0 });
    });
    const byThemeLayer = new Map();
    for (const node of viewModel.nodes) { const key = node.themeId + '|' + layerOfType(node.typeId); if (!byThemeLayer.has(key)) byThemeLayer.set(key, []); byThemeLayer.get(key).push(node); }
    viewModel.nodes.forEach((node) => {
      const layer = layerOfType(node.typeId); const tp = themePositions.get(node.themeId) ?? { x: centerX, z: 0 }; const peers = byThemeLayer.get(node.themeId + '|' + layer) ?? [node]; const at = peers.indexOf(node);
      const x = tp.x + (at - (peers.length - 1) / 2) * Math.min(26, width * 0.022); const z = ((at % 4) - 1.5) * min * 0.035; const y3 = layerY[layer];
      const p = project([x, y3, z], cam);
      nodes.push({ id: node.id, typeId: node.typeId, state: node.state, title: node.title, shape: nodeShape(node.shape), themeId: node.themeId, color: themeColorMap.get(node.themeId) ?? 'hsl(210, 20%, 80%)', layer, x, y: y3, z, screenX: p.x, screenY: p.y, scale: p.scale, radius: SHAPE_RADIUS.get(nodeShape(node.shape)) ?? SHAPE_RADIUS.get('flat'), rotation: (o.motion ? motionTime * 0.42 : 0) + at * 0.57 });
    });
    viewModel.themes.forEach((theme) => { const pos = project([themePositions.get(theme.id).x, lowY + height * 0.015, 0], cam); const top = themes.find((t) => t.id === theme.id); scene.spines.push({ spine: true, themeId: theme.id, screenX: top.screenX, topY: top.screenY, bottomX: pos.x, bottomY: pos.y, color: themeColorMap.get(theme.id) }); });
    const rootPos = project([centerX, topY - height * 0.18, 0], cam);
    scene.root = { id: viewModel.root.id, title: viewModel.root.title ?? 'Engram', shape: rootShape(viewModel.root.shape), color: 'hsl(215, 55%, 88%)', x: centerX, y: topY - height * 0.18, z: 0, screenX: rootPos.x, screenY: rootPos.y, scale: rootPos.scale, radius: 21 };
    for (const edge of viewModel.edges) { const a = nodes.find((n) => n.id === edge.fromId), b = nodes.find((n) => n.id === edge.toId); if (a && b) scene.edges.push({ id: edge.id, relation: edge.relation, fromId: edge.fromId, toId: edge.toId, fromX: a.screenX, fromY: a.screenY, toX: b.screenX, toY: b.screenY, color: a.color, fromLayer: a.layer, toLayer: b.layer }); }
  } else if (o.layout === 'orbit') {
    const themeCount = viewModel.themes.length; const ring = viewModel.themes.length ? min * 0.30 : 0;
    viewModel.themes.forEach((theme, i) => {
      const angle = -Math.PI / 2 + (themeCount ? (TAU * i) / themeCount : 0) + (o.motion ? motionTime * 0.045 : 0);
      const x = centerX + Math.cos(angle) * ring * 1.25, y = centerY + Math.sin(angle) * ring * 0.70;
      themes.push({ id: theme.id, label: theme.label ?? theme.theme ?? 'Uncategorized', shape: themeShape(), count: theme.count ?? 0, color: themeColorMap.get(theme.id), x, y, z: 0, screenX: x, screenY: y, scale: 1 });
      themePositions.set(theme.id, { x, y });
    });
    const layerRadii = [min * 0.065, min * 0.105, min * 0.15];
    for (let i = 0; i < 3; i += 1) layers.push({ index: i, typeId: [...TYPE_LAYER.keys()][i], label: LAYER_LABEL[i], y: 0, corners: [] });
    viewModel.themes.forEach((theme) => {
      const t = themePositions.get(theme.id), col = themeColorMap.get(theme.id);
      for (let layer = 0; layer < 3; layer += 1) orbits.push({ themeId: theme.id, layer, cx: t.x, cy: t.y, rx: layerRadii[layer] * 1.45, ry: layerRadii[layer] * 0.72, color: col });
    });
    const counts = new Map();
    for (const node of viewModel.nodes) { const key = node.themeId + '|' + layerOfType(node.typeId); counts.set(key, (counts.get(key) ?? 0) + 1); }
    const seen = new Map();
    for (const node of viewModel.nodes) {
      const layer = layerOfType(node.typeId); const key = node.themeId + '|' + layer; const at = seen.get(key) ?? 0; seen.set(key, at + 1); const count = counts.get(key) ?? 1; const t = themePositions.get(node.themeId) ?? { x: centerX, y: centerY };
      const angle = -Math.PI / 2 + (TAU * at) / Math.max(1, count) + layer * 0.7 + (o.motion ? motionTime * 0.12 : 0); const r = layerRadii[layer];
      const x = t.x + Math.cos(angle) * r * 1.45, y = t.y + Math.sin(angle) * r * 0.72;
      nodes.push({ id: node.id, typeId: node.typeId, state: node.state, title: node.title, shape: nodeShape(node.shape), themeId: node.themeId, color: themeColorMap.get(node.themeId) ?? 'hsl(210, 20%, 80%)', layer, x, y, z: Math.sin(angle) * 20, screenX: x, screenY: y, scale: 1, radius: SHAPE_RADIUS.get(nodeShape(node.shape)) ?? SHAPE_RADIUS.get('flat'), rotation: (o.motion ? motionTime * 0.42 : 0) + at * 0.57 });
    }
    for (const edge of viewModel.edges) { const a = nodes.find((n) => n.id === edge.fromId), b = nodes.find((n) => n.id === edge.toId); if (a && b) scene.edges.push({ id: edge.id, relation: edge.relation, fromId: edge.fromId, toId: edge.toId, fromX: a.screenX, fromY: a.screenY, toX: b.screenX, toY: b.screenY, color: a.color, fromLayer: a.layer, toLayer: b.layer }); }
    scene.root = { id: viewModel.root.id, title: viewModel.root.title ?? 'Engram', shape: rootShape(viewModel.root.shape), color: 'hsl(215, 55%, 88%)', x: centerX, y: centerY, z: 0, screenX: centerX, screenY: centerY, scale: 1, radius: 21 };
  }
  return scene;
}

function setStyle(ctx, key, value) { ctx[key] = value; }
function line(ctx, x1, y1, x2, y2, color, width, alpha) {
  setStyle(ctx, 'globalAlpha', alpha); setStyle(ctx, 'strokeStyle', color); setStyle(ctx, 'lineWidth', width);
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); setStyle(ctx, 'globalAlpha', 1);
}
function poly(ctx, points, fillStyle, alpha) {
  setStyle(ctx, 'globalAlpha', alpha); setStyle(ctx, 'fillStyle', fillStyle); ctx.beginPath(); ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y); ctx.closePath(); ctx.fill(); setStyle(ctx, 'globalAlpha', 1);
}
function drawPolyhedron(ctx, shape, x, y, radius, color, rotation) {
  const geo = GEOMETRY.get(shape);
  if (!geo || shape === 'sphere' || shape === 'flat') { setStyle(ctx, 'strokeStyle', color); setStyle(ctx, 'lineWidth', 1.3); setStyle(ctx, 'globalAlpha', 0.2); setStyle(ctx, 'fillStyle', color); ctx.beginPath(); ctx.arc(x, y, radius, 0, TAU); ctx.fill(); setStyle(ctx, 'globalAlpha', 0.9); ctx.stroke(); setStyle(ctx, 'globalAlpha', 1); return; }
  const pts = geo.vertices.map(([vx, vy, vz]) => { const r = rotateAbout(vx, vy, vz, rotation, 0.42); const s = 1 / (1 + r[2] * 0.22); return { x: x + r[0] * radius * s, y: y - r[1] * radius * s }; });
  setStyle(ctx, 'strokeStyle', color); setStyle(ctx, 'lineWidth', shape === 'dodecahedron' ? 1.3 : 1.15);
  for (const [i, j] of geo.edges) { ctx.beginPath(); ctx.moveTo(pts[i].x, pts[i].y); ctx.lineTo(pts[j].x, pts[j].y); ctx.stroke(); }
}
function halo(ctx, x, y, radius, color, alpha) { setStyle(ctx, 'globalAlpha', alpha); setStyle(ctx, 'fillStyle', color); ctx.beginPath(); ctx.arc(x, y, radius, 0, TAU); ctx.fill(); setStyle(ctx, 'globalAlpha', 1); }

export function drawStarMap(ctx, viewModel, input) {
  const o = opts(input);
  const required = ['beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc'];
  if (o.labels) required.push('fillText');
  if (o.layout === 'layers') required.push('closePath');
  if (o.layers && o.layout === 'orbit') required.push('ellipse');
  if (!ctx || required.some((name) => typeof ctx[name] !== 'function')) throw new StarMapRenderError('STAR_MAP_INVALID', 'ctx must be a CanvasRenderingContext2D-like object');
  const scene = buildStarMapScene(viewModel, o); let textDraws = 0;
  if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, scene.width, scene.height);
  if (typeof ctx.save === 'function') ctx.save(); setStyle(ctx, 'globalAlpha', 1);
  setStyle(ctx, 'fillStyle', '#08111f'); ctx.fillRect ? ctx.fillRect(0, 0, scene.width, scene.height) : null;
  for (const dust of scene.stardust) { setStyle(ctx, 'globalAlpha', dust.alpha); setStyle(ctx, 'fillStyle', '#9ab4d9'); ctx.beginPath(); ctx.arc(dust.x, dust.y, dust.r, 0, TAU); ctx.fill(); }
  setStyle(ctx, 'globalAlpha', 1);
  if (o.layers && scene.layout === 'layers') {
    for (const spine of scene.spines) line(ctx, spine.screenX, spine.topY, spine.bottomX, spine.bottomY, spine.color, 2, 0.28);
    for (const layer of scene.layers) {
      poly(ctx, layer.corners, 'rgba(64, 96, 140, 0.12)', 1); setStyle(ctx, 'strokeStyle', 'rgba(126, 164, 216, 0.32)'); setStyle(ctx, 'lineWidth', 1); ctx.beginPath(); ctx.moveTo(layer.corners[0].x, layer.corners[0].y); for (let i = 1; i < 4; i += 1) ctx.lineTo(layer.corners[i].x, layer.corners[i].y); ctx.closePath(); ctx.stroke();
      for (let g = 1; g < 5; g += 1) { const t = g / 5; line(ctx, layer.corners[0].x + (layer.corners[1].x - layer.corners[0].x) * t, layer.corners[0].y + (layer.corners[1].y - layer.corners[0].y) * t, layer.corners[3].x + (layer.corners[2].x - layer.corners[3].x) * t, layer.corners[3].y + (layer.corners[2].y - layer.corners[3].y) * t, 'rgba(126, 164, 216, 0.16)', 1, 1); }
    }
  }
  if (o.layers && scene.layout === 'orbit') for (const orb of scene.orbits) { setStyle(ctx, 'strokeStyle', orb.color); setStyle(ctx, 'lineWidth', 1); setStyle(ctx, 'globalAlpha', 0.25); ctx.beginPath(); ctx.ellipse(orb.cx, orb.cy, orb.rx, orb.ry, 0, 0, TAU); ctx.stroke(); setStyle(ctx, 'globalAlpha', 1); }
  if (o.relations) for (const e of scene.edges) { line(ctx, e.fromX, e.fromY, e.toX, e.toY, e.color, 1.3, 0.55); if (scene.layout === 'layers' && e.toLayer > e.fromLayer) { const ang = Math.atan2(e.toY - e.fromY, e.toX - e.fromX); line(ctx, e.toX, e.toY, e.toX - Math.cos(ang - 0.5) * 8, e.toY - Math.sin(ang - 0.5) * 8, e.color, 1.3, 0.55); line(ctx, e.toX, e.toY, e.toX - Math.cos(ang + 0.5) * 8, e.toY - Math.sin(ang + 0.5) * 8, e.color, 1.3, 0.55); } }
  for (const t of scene.themes) { const breathe = o.breathing ? 1 + 0.06 * Math.sin(scene.breathingTime * 2 + hash32(t.id)) : 1; halo(ctx, t.screenX, t.screenY, 31 * t.scale * breathe, t.color, 0.12); drawPolyhedron(ctx, t.shape, t.screenX, t.screenY, 22 * t.scale, t.color, o.motion ? scene.motionTime * 0.12 : 0); }
  if (scene.root) { halo(ctx, scene.root.screenX, scene.root.screenY, scene.root.radius * 1.45, scene.root.color, 0.10); drawPolyhedron(ctx, scene.root.shape, scene.root.screenX, scene.root.screenY, scene.root.radius, scene.root.color, o.motion ? scene.motionTime * 0.1 : 0); }
  for (let i = 0; i < scene.nodes.length; i += 1) { const n = scene.nodes[i]; const breathe = o.breathing ? 1 + 0.16 * Math.sin(scene.breathingTime * 2 + i * 0.8) : 1; halo(ctx, n.screenX, n.screenY, n.radius * 1.7 * n.scale * breathe, n.color, 0.12); if (o.selectedId === n.id) halo(ctx, n.screenX, n.screenY, n.radius * 2.3, n.color, 0.16); drawPolyhedron(ctx, n.shape, n.screenX, n.screenY, n.radius * n.scale, n.color, n.rotation); }
  if (o.labels) {
    setStyle(ctx, 'font', '12px system-ui, sans-serif'); setStyle(ctx, 'textAlign', 'center'); setStyle(ctx, 'textBaseline', 'middle');
    for (const t of scene.themes) { setStyle(ctx, 'fillStyle', t.color); ctx.fillText(t.label, t.screenX, t.screenY - 32); textDraws += 1; }
    if (scene.root) { setStyle(ctx, 'fillStyle', scene.root.color); ctx.fillText(scene.root.title, scene.root.screenX, scene.root.screenY - 30); textDraws += 1; }
    for (const n of scene.nodes) { setStyle(ctx, 'fillStyle', n.color); ctx.fillText(n.title, n.screenX, n.screenY - n.radius - 8); textDraws += 1; }
    if (scene.layout === 'layers') for (const layer of scene.layers) { setStyle(ctx, 'fillStyle', '#b9cbe6'); ctx.fillText(layer.label, 34, layer.corners[0].y + 14); textDraws += 1; }
    setStyle(ctx, 'fillStyle', '#8fa9ca'); ctx.fillText('Engram · ' + scene.layout, scene.width - 88, scene.height - 18); textDraws += 1;
  }
  if (typeof ctx.restore === 'function') ctx.restore();
  return { layout: scene.layout, width: scene.width, height: scene.height, nodes: scene.nodes.length, edges: scene.edges.length, themes: scene.themes.length, textDraws };
}
