// plan: K7b star-map adversarial tests, independent of star-map.test.js. Read-only against src.
// Canvas instruction-log mock covers theme colors (node/edge/halo/theme/spine/root), canonical
// wireframe vertex+edge+degree counts (octa 6/12, cube 8/12, icosa 12/30, dodeca 20/30),
// orbit/layers geometry + perspective reconstruction + layer-ordered arrows, labels off/on,
// each switch actually changing commands and off-leak checks, 2^6 switch replay, time/width/NaN,
// selectedId, option/prototype/getter snapshot semantics, viewModel snapshot read-once through
// structuredClone, ctx missing/guarded/throwing behaviour and draw order, empty/duplicate/missing
// endpoints/prototype-key/large graphs, determinism and returned-scene isolation.
// [DEFECT] marks a confirmed contract gap; none is known on the current source (all fixed above).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as starMap from '../src/star-map.js';

const { STAR_MAP_LAYOUTS, STAR_MAP_DEFAULTS, themeColor, buildStarMapScene, drawStarMap, StarMapRenderError } = starMap;
const T = 'theme-work';
const L = 'theme-life';
const ALLOWED_OP_WORDS = ['beginPath', 'moveTo', 'lineTo', 'closePath', 'stroke', 'fill', 'arc', 'ellipse', 'fillRect', 'clearRect', 'fillText', 'save', 'restore'];
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const INVALID = (error) => error instanceof StarMapRenderError && error.code === 'STAR_MAP_INVALID' && error instanceof Error && error.name === 'StarMapRenderError';

function makeCtx(omit = []) {
  const ctx = {
    ops: [], path: [], strokeLog: [], fillLog: [], fillTexts: [],
    globalAlpha: 1, strokeStyle: '', fillStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
  };
  const rec = (name, args = []) => ctx.ops.push({ name, args, alpha: ctx.globalAlpha, stroke: ctx.strokeStyle, fill: ctx.fillStyle, lw: ctx.lineWidth });
  const defs = {
    beginPath() { ctx.path = []; rec('beginPath'); },
    moveTo(x, y) { ctx.path.push([x, y]); rec('moveTo', [x, y]); },
    lineTo(x, y) { ctx.path.push([x, y]); rec('lineTo', [x, y]); },
    closePath() { rec('closePath'); },
    stroke() { rec('stroke'); ctx.strokeLog.push({ pts: ctx.path.slice(), stroke: ctx.strokeStyle, alpha: ctx.globalAlpha, lw: ctx.lineWidth }); },
    fill() { rec('fill'); ctx.fillLog.push({ pts: ctx.path.slice(), fill: ctx.fillStyle, alpha: ctx.globalAlpha }); },
    arc(x, y, r, a, b) { rec('arc', [x, y, r, a, b]); },
    ellipse(x, y, rx, ry, rot, a, b) { rec('ellipse', [x, y, rx, ry, rot, a, b]); },
    fillRect(x, y, w, h) { rec('fillRect', [x, y, w, h]); },
    clearRect(x, y, w, h) { rec('clearRect', [x, y, w, h]); },
    fillText(t, x, y) { ctx.fillTexts.push(t); rec('fillText', [t, x, y]); },
    save() { rec('save'); },
    restore() { rec('restore'); },
  };
  for (const [k, fn] of Object.entries(defs)) if (!omit.includes(k)) ctx[k] = fn;
  return ctx;
}
function draw(vm, options) { const ctx = makeCtx(); const result = drawStarMap(ctx, vm, options); return { ctx, result }; }
function model() {
  const tw = T, tl = L;
  return {
    root: { id: 'engram-root', title: 'Engram', shape: 'icosahedron' },
    themes: [
      { id: tw, theme: 'work', label: 'work', shape: 'sphere', count: 5 },
      { id: tl, theme: null, label: 'Uncategorized', shape: 'sphere', count: 2 },
    ],
    nodes: [
      { id: 'm1', typeId: 'memory.fact', state: 'active', title: 'Memory One', themeId: tw, shape: 'dodecahedron' },
      { id: 'm2', typeId: 'memory.fact', state: 'candidate', title: 'Memory Two', themeId: tl, shape: 'dodecahedron' },
      { id: 'e1', typeId: 'experience.lesson', state: 'verified', title: 'Experience One', themeId: tw, shape: 'octahedron' },
      { id: 'e2', typeId: 'experience.lesson', state: 'candidate', title: 'Experience Two', themeId: tw, shape: 'octahedron' },
      { id: 's1', typeId: 'skill.entry', state: 'draft', title: 'Skill One', themeId: tw, shape: 'cube' },
      { id: 's2', typeId: 'skill.entry', state: 'active', title: 'Skill Two', themeId: tl, shape: 'cube' },
    ],
    edges: [
      { id: 'a', fromId: 'm1', toId: 'e1', relation: 'supports' },
      { id: 'b', fromId: 'e1', toId: 's1', relation: 'derived' },
      { id: 'c', fromId: 'm2', toId: 's2', relation: 'derived' },
      { id: 'd', fromId: 'm1', toId: 'e2', relation: 'rel' },
      { id: 'self', fromId: 'm1', toId: 'm1', relation: 'rel' },
    ],
  };
}
function emptyModel() { return { root: { id: 'root', title: 'Root', shape: 'icosahedron' }, themes: [], nodes: [], edges: [] }; }
function edgeModel() {
  return {
    root: { id: 'r', title: 'R', shape: 'sphere' },
    themes: [{ id: 't', theme: 'x', label: 'x', shape: 'sphere', count: 6 }],
    nodes: [
      { id: 'm1', typeId: 'memory.fact', state: 'a', title: 'M1', themeId: 't', shape: 'dodecahedron' },
      { id: 'm2', typeId: 'memory.fact', state: 'a', title: 'M2', themeId: 't', shape: 'dodecahedron' },
      { id: 'm3', typeId: 'memory.fact', state: 'a', title: 'M3', themeId: 't', shape: 'dodecahedron' },
      { id: 'm4', typeId: 'memory.fact', state: 'a', title: 'M4', themeId: 't', shape: 'dodecahedron' },
      { id: 'e1', typeId: 'experience.lesson', state: 'a', title: 'E1', themeId: 't', shape: 'octahedron' },
      { id: 's1', typeId: 'skill.entry', state: 'a', title: 'S1', themeId: 't', shape: 'cube' },
    ],
    edges: [
      { id: 'same1', fromId: 'm1', toId: 'm3', relation: 'r' },
      { id: 'same2', fromId: 'm3', toId: 'm1', relation: 'r' },
      { id: 'down1', fromId: 'm1', toId: 'e1', relation: 'r' },
      { id: 'down2', fromId: 'e1', toId: 's1', relation: 'r' },
      { id: 'up1', fromId: 's1', toId: 'm4', relation: 'r' },
    ],
  };
}
const edgeOpts = { layout: 'layers', width: 800, height: 600, time: 0, motion: false, breathing: false, labels: false };
const POLY = {
  tetrahedron: { vertices: 4, edges: 6, degree: 3 },
  octahedron: { vertices: 6, edges: 12, degree: 4 },
  cube: { vertices: 8, edges: 12, degree: 3 },
  icosahedron: { vertices: 12, edges: 30, degree: 5 },
  dodecahedron: { vertices: 20, edges: 30, degree: 3 },
};
const SHAPE_EDGES = { tetrahedron: 6, octahedron: 12, cube: 12, icosahedron: 30, dodecahedron: 30, sphere: 0, flat: 0 };
const COLOR_KEYS = ['STAR_MAP_DEFAULTS', 'STAR_MAP_LAYOUTS', 'StarMapRenderError', 'buildStarMapScene', 'drawStarMap', 'themeColor'].sort();

test('exports are exactly the documented six, layout/default tables are frozen and themeColor is a stable distinct HSL hash', () => {
  assert.deepEqual(Object.keys(starMap).sort(), COLOR_KEYS);
  assert.equal('default' in starMap, false);
  assert.deepEqual([...STAR_MAP_LAYOUTS], ['orbit', 'layers']);
  assert.equal(Object.isFrozen(STAR_MAP_LAYOUTS), true);
  assert.throws(() => STAR_MAP_LAYOUTS.push('flat'), TypeError);
  assert.deepEqual(STAR_MAP_DEFAULTS, { layout: 'orbit', width: 960, height: 640, time: 0, labels: false, layers: true, relations: true, motion: true, breathing: true, stardust: true });
  assert.equal(Object.isFrozen(STAR_MAP_DEFAULTS), true);
  assert.throws(() => { STAR_MAP_DEFAULTS.labels = true; }, TypeError);
  assert.throws(() => { STAR_MAP_DEFAULTS.extra = 1; }, TypeError);

  const ids = ['theme-work', 'theme-life', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', '', 'a', 'b', 'theme-0', 'theme-1'];
  for (const id of ids) {
    const color = themeColor(id);
    assert.match(color, new RegExp('^hsl\\([0-9]{1,3}, [0-9]{1,2}%, [0-9]{1,2}%\\)$'));
    assert.equal(themeColor(id), color, 'themeColor is deterministic for ' + id);
  }
  assert.notEqual(themeColor(T), themeColor(L));
  assert.notEqual(themeColor(T), 'hsl(215, 55%, 88%)');
  const protoKeys = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'].map(themeColor);
  assert.equal(new Set(protoKeys).size, protoKeys.length, 'prototype-name theme ids get distinct colors');
  assert.notEqual(themeColor('theme-life'), themeColor('constructor'));
  assert.equal(typeof themeColor(undefined), 'string');
  assert.equal(({}).polluted, undefined);
});

test('orbit scene: documented keys, root centered, theme ring, three concentric orbits per theme, nodes on their layer ellipse', () => {
  const m = model();
  const s = buildStarMapScene(m, { layout: 'orbit', width: 800, height: 600, time: 0, motion: false, breathing: false });
  assert.deepEqual(Object.keys(s).sort(), ['breathingTime', 'camera', 'edges', 'height', 'layers', 'layout', 'motionTime', 'nodes', 'orbits', 'root', 'spines', 'stardust', 'themes', 'time', 'width'].sort());
  assert.equal(s.layout, 'orbit'); assert.equal(s.width, 800); assert.equal(s.height, 600); assert.equal(s.time, 0);
  assert.equal(s.camera, null);
  assert.equal(s.spines.length, 0);
  assert.deepEqual(s.layers.map((l) => l.label), ['memory', 'experience', 'skill']);
  assert.deepEqual(s.layers.map((l) => l.typeId), ['memory.fact', 'experience.lesson', 'skill.entry']);
  assert.equal(s.orbits.length, 3 * s.themes.length);
  assert.equal(s.root.screenX, 400); assert.equal(s.root.screenY, 300);
  assert.equal(s.root.title, 'Engram'); assert.equal(s.root.shape, 'icosahedron'); assert.equal(s.root.radius, 21);
  assert.equal(s.themes.length, 2); assert.equal(s.nodes.length, 6); assert.equal(s.edges.length, 5);

  const ring = 600 * 0.30;
  for (const theme of s.themes) {
    assert.ok(close(((theme.x - 400) / (ring * 1.25)) ** 2 + ((theme.y - 300) / (ring * 0.70)) ** 2, 1), 'theme center on the orbit ring');
    const orbits = s.orbits.filter((o) => o.themeId === theme.id).sort((a, b) => a.layer - b.layer);
    assert.equal(orbits.length, 3);
    for (let i = 0; i < 3; i += 1) {
      assert.equal(orbits[i].layer, i);
      assert.equal(orbits[i].cx, theme.x); assert.equal(orbits[i].cy, theme.y);
      assert.equal(orbits[i].color, theme.color);
      assert.ok(close(orbits[i].rx / orbits[i].ry, 1.45 / 0.72), 'constant ellipse aspect');
      if (i > 0) assert.ok(orbits[i].rx > orbits[i - 1].rx && orbits[i].ry > orbits[i - 1].ry, 'concentric radii grow by layer');
    }
  }
  const layerByType = { 'memory.fact': 0, 'experience.lesson': 1, 'skill.entry': 2 };
  for (const n of s.nodes) {
    assert.equal(n.layer, layerByType[n.typeId]);
    assert.equal(n.screenX, n.x); assert.equal(n.screenY, n.y); assert.equal(n.scale, 1);
    assert.ok(Number.isFinite(n.z));
    const orbit = s.orbits.find((o) => o.themeId === n.themeId && o.layer === n.layer);
    assert.ok(orbit, 'orbit exists for node layer');
    assert.ok(close(((n.x - orbit.cx) / orbit.rx) ** 2 + ((n.y - orbit.cy) / orbit.ry) ** 2, 1), 'node sits on its layer ellipse');
  }
  // fallbacks when optional theme/root fields are absent
  const bare = buildStarMapScene({ root: { id: 'r' }, themes: [{ id: 't0' }, { id: 't1', theme: 'named' }], nodes: [], edges: [] });
  assert.equal(bare.root.title, 'Engram'); assert.equal(bare.root.shape, 'icosahedron');
  assert.equal(bare.themes[0].label, 'Uncategorized'); assert.equal(bare.themes[0].shape, 'sphere'); assert.equal(bare.themes[0].count, 0);
  assert.equal(bare.themes[1].label, 'named');
  // defaults apply when options are omitted entirely
  const d = buildStarMapScene(m);
  assert.equal(d.layout, 'orbit'); assert.equal(d.width, 960); assert.equal(d.height, 640); assert.equal(d.time, 0); assert.equal(d.camera, null);
});

test('layers layout: three ordered 3D planes, perspective camera and exact projection, theme spines and layer-tagged edges', () => {
  const m = model();
  const o = { layout: 'layers', width: 800, height: 600, time: 0, motion: false, breathing: false };
  const s = buildStarMapScene(m, o);
  assert.deepEqual(s.camera, { focal: 690, centerX: 400, centerY: 300, yaw: 0.12, pitch: 0.32 });
  assert.deepEqual(s.layers.map((l) => l.y), [-138, 0, 138]);
  for (const layer of s.layers) {
    assert.equal(layer.corners.length, 4);
    for (const c of layer.corners) { assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y)); assert.ok(Number.isFinite(c.z)); }
    assert.ok(layer.corners[0].x !== layer.corners[2].x || layer.corners[0].y !== layer.corners[2].y, 'plate is a non-degenerate projected quad');
  }
  const cam = s.camera;
  const rotate = (x, y, z, yaw, pitch) => {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
    return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
  };
  let maxErr = 0, sawNonUnitScale = false, sawNonZeroZ = false;
  for (const n of s.nodes) {
    assert.equal(n.y, [-138, 0, 138][n.layer]);
    assert.ok(Number.isFinite(n.z)); if (n.z !== 0) sawNonZeroZ = true; if (n.scale !== 1) sawNonUnitScale = true;
    const r = rotate(n.x, n.y, n.z, cam.yaw, cam.pitch);
    const depth = Math.max(-cam.focal * 0.85, Math.min(cam.focal * 8, r[2]));
    const sc = cam.focal / (cam.focal + depth);
    maxErr = Math.max(maxErr, Math.abs(cam.centerX + r[0] * sc - n.screenX), Math.abs(cam.centerY + r[1] * sc - n.screenY), Math.abs(sc - n.scale));
  }
  assert.ok(maxErr < 1e-9, 'screen coordinates reconstruct from world coordinates + camera');
  assert.equal(sawNonZeroZ, true); assert.equal(sawNonUnitScale, true);
  const work = s.nodes.filter((n) => n.themeId === T);
  const byLayer = (layer) => work.find((n) => n.layer === layer);
  assert.ok(byLayer(0).screenY < byLayer(1).screenY && byLayer(1).screenY < byLayer(2).screenY, 'memory is above experience above skill on screen');
  assert.ok(byLayer(0).y < byLayer(1).y && byLayer(1).y < byLayer(2).y, 'world y orders the three layers');
  assert.equal(s.spines.length, s.themes.length);
  for (const sp of s.spines) {
    const theme = s.themes.find((t) => t.id === sp.themeId);
    assert.equal(sp.screenX, theme.screenX); assert.equal(sp.topY, theme.screenY);
    assert.ok(sp.bottomY > sp.topY); assert.equal(sp.color, theme.color);
  }
  for (const e of s.edges) {
    const a = s.nodes.find((n) => n.id === e.fromId), b = s.nodes.find((n) => n.id === e.toId);
    assert.equal(e.fromLayer, a.layer); assert.equal(e.toLayer, b.layer);
    assert.equal(e.fromX, a.screenX); assert.equal(e.fromY, a.screenY); assert.equal(e.toX, b.screenX); assert.equal(e.toY, b.screenY);
    assert.equal(e.color, a.color);
  }
  // camera focal/center follow the documented formula at other canvas sizes
  const small = buildStarMapScene(m, { layout: 'layers', width: 320, height: 240, motion: false });
  assert.deepEqual(small.camera, { focal: 360, centerX: 160, centerY: 120, yaw: 0.12, pitch: 0.32 });
  const big = buildStarMapScene(m, { layout: 'layers', width: 1200, height: 900, motion: false });
  assert.deepEqual(big.camera, { focal: 1035, centerX: 600, centerY: 450, yaw: 0.12, pitch: 0.32 });
  assert.deepEqual(big.layers.map((l) => l.y), [-207, 0, 207]);
});

test('shape wireframes are canonical polyhedra: tetrahedron 4v/6e, octahedron 6v/12e, cube 8v/12e, icosahedron 12v/30e, dodecahedron 20v/30e with regular degree', () => {
  const opts = { layout: 'orbit', layers: false, relations: false, stardust: false, motion: false, breathing: false, labels: false };
  for (const shape of Object.keys(POLY)) {
    const vm = {
      root: { id: 'r', title: 'R', shape: 'sphere' },
      themes: [{ id: 't', theme: 'x', label: 'x', shape: 'sphere', count: 1 }],
      nodes: [{ id: 'n', typeId: 'memory.fact', state: 'active', title: 'N', themeId: 't', shape }],
      edges: [],
    };
    const { ctx } = draw(vm, opts);
    const wire = ctx.strokeLog.filter((seg) => seg.pts.length === 2);
    const expected = POLY[shape];
    assert.equal(wire.length, expected.edges, shape + ' edge count');
    const verts = new Map();
    for (const seg of wire) {
      assert.ok(seg.pts[0][0] !== seg.pts[1][0] || seg.pts[0][1] !== seg.pts[1][1], 'no degenerate edge');
      for (const pt of seg.pts) {
        const key = pt[0].toFixed(6) + ',' + pt[1].toFixed(6);
        verts.set(key, (verts.get(key) ?? 0) + 1);
      }
      assert.equal(seg.stroke, themeColor('t'), 'wireframe uses the node theme color');
    }
    assert.equal(verts.size, expected.vertices, shape + ' vertex count from stroke endpoints');
    for (const degree of verts.values()) assert.equal(degree, expected.degree, shape + ' regular vertex degree');
    // light sanity: every projected vertex is a finite 2D point within the node radius box
    const sn = buildStarMapScene(vm, opts).nodes[0];
    for (const key of verts.keys()) {
      const [x, y] = key.split(',').map(Number);
      assert.ok(Number.isFinite(x) && Number.isFinite(y));
      assert.ok(Math.abs(x - sn.screenX) <= sn.radius * 3 && Math.abs(y - sn.screenY) <= sn.radius * 3);
    }
  }
});

test('sphere and unknown shapes are drawn as a visible circle halo+outline, never as an invisible zero-edge polyhedron', () => {
  const opts = { layout: 'orbit', layers: false, relations: false, stardust: false, motion: false, breathing: false, labels: false };
  for (const shape of ['sphere', 'banana']) {
    const vm = {
      root: { id: 'r', title: 'R', shape: 'sphere' },
      themes: [{ id: 't', theme: 'x', label: 'x', shape: 'sphere', count: 1 }],
      nodes: [{ id: 'n', typeId: 'memory.fact', state: 'active', title: 'N', themeId: 't', shape }],
      edges: [],
    };
    const ctx = makeCtx(); drawStarMap(ctx, vm, opts);
    assert.equal(ctx.strokeLog.filter((seg) => seg.pts.length === 2).length, 0, shape + ' has no wireframe edges');
    const color = themeColor('t');
    const bodyIdx = ctx.ops.findIndex((op) => op.name === 'arc' && op.args[2] === 12 && op.args[0] === 480 && op.args[4] === Math.PI * 2);
    assert.ok(bodyIdx > 0, shape + ' gets a node-sized body circle');
    const bodyFill = ctx.ops[bodyIdx + 1]; const bodyStroke = ctx.ops[bodyIdx + 2];
    assert.equal(bodyFill.name, 'fill'); assert.equal(bodyFill.alpha, 0.2); assert.equal(bodyFill.fill, color);
    assert.equal(bodyStroke.name, 'stroke'); assert.equal(bodyStroke.alpha, 0.9); assert.equal(bodyStroke.stroke, color);
    assert.equal(ctx.ops.filter((op) => op.name === 'arc' && op.args[2] === 12).length, 1, 'exactly one node-sized body circle');
    assert.equal(buildStarMapScene(vm, opts).nodes[0].shape, shape === 'sphere' ? 'sphere' : 'flat', 'known sphere is preserved; unknown shape degrades to the flat sentinel');
  }
});

test('theme color flows through nodes, edges, halos, theme polyhedra and spines; root is neutral; color never encodes type', () => {
  const m = model();
  const o = { layout: 'layers', width: 800, height: 600, time: 0, motion: false, breathing: false, labels: false };
  const s = buildStarMapScene(m, o);
  const { ctx, result } = draw(m, o);
  const byTheme = new Map(s.themes.map((t) => [t.id, t.color]));
  for (const t of s.themes) assert.equal(t.color, themeColor(t.id));
  assert.notEqual(byTheme.get(T), byTheme.get(L));
  for (const n of s.nodes) assert.equal(n.color, byTheme.get(n.themeId));
  for (const e of s.edges) assert.equal(e.color, byTheme.get(s.nodes.find((n) => n.id === e.fromId).themeId));
  for (const sp of s.spines) assert.equal(sp.color, byTheme.get(sp.themeId));
  const themeColors = new Set(s.themes.map((t) => t.color));
  assert.equal(themeColors.has(s.root.color), false, 'root color is not a theme color');
  assert.match(s.root.color, new RegExp('^hsl\\('));

  // halo fills: one per theme (alpha .12, radius 31*scale) and one per node (alpha .12, radius 1.7*radius*scale)
  for (const t of s.themes) {
    assert.equal(ctx.fillLog.filter((f) => f.alpha === 0.12 && f.fill === t.color && f.pts.length === 0 && ctx.ops.some((op) => op.name === 'arc' && op.args[2] === 31 * t.scale && op.args[0] === t.screenX && op.args[1] === t.screenY)).length >= 1, true, 'theme halo ' + t.id);
  }
  for (const n of s.nodes) {
    assert.equal(ctx.fillLog.filter((f) => f.alpha === 0.12 && f.fill === n.color).length >= 1, true, 'node halo ' + n.id);
    assert.ok(ctx.ops.some((op) => op.name === 'arc' && op.args[0] === n.screenX && op.args[1] === n.screenY && close(op.args[2], n.radius * 1.7 * n.scale, 1e-9)), 'node halo radius ' + n.id);
  }
  // root halo and wireframe use the neutral root color
  assert.ok(ctx.fillLog.some((f) => f.alpha === 0.10 && f.fill === s.root.color), 'root halo neutral');
  assert.equal(ctx.fillLog.filter((f) => f.alpha === 0.10).length, 1);

  // wireframe stroke totals by theme color = node shapes only (theme containers are sphere + halo, no wireframe)
  const expectedWire = new Map();
  for (const t of s.themes) expectedWire.set(t.color, 0);
  for (const n of s.nodes) expectedWire.set(n.color, (expectedWire.get(n.color) ?? 0) + SHAPE_EDGES[n.shape]);
  for (const [color, count] of expectedWire) {
    assert.equal(ctx.strokeLog.filter((st) => st.pts.length === 2 && st.alpha === 1 && st.stroke === color).length, count, 'wireframe strokes for ' + color);
  }
  assert.equal(ctx.strokeLog.filter((st) => st.pts.length === 2 && st.alpha === 1 && st.stroke === s.root.color).length, 30, 'root icosahedron wireframe is neutral');

  // edge strokes use the source theme color; spine strokes use the theme color with lw 2 / alpha .28
  const edgeSegs = ctx.strokeLog.filter((st) => st.lw === 1.3 && st.alpha === 0.55 && st.pts.length === 2);
  assert.ok(edgeSegs.length >= s.edges.length);
  for (const seg of edgeSegs) assert.equal(themeColors.has(seg.stroke), true, 'edge strokes only carry theme colors');
  for (const e of s.edges) assert.ok(edgeSegs.some((st) => st.pts[0][0] === e.fromX && st.pts[0][1] === e.fromY && st.pts[1][0] === e.toX && st.pts[1][1] === e.toY && st.stroke === e.color), 'edge drawn in source theme color: ' + e.id);
  const spineSegs = ctx.strokeLog.filter((st) => st.lw === 2 && st.alpha === 0.28);
  assert.equal(spineSegs.length, s.themes.length);
  for (const sp of s.spines) {
    const seg = spineSegs.find((st) => st.pts[0][0] === sp.screenX && st.pts[0][1] === sp.topY && st.pts[1][0] === sp.bottomX && st.pts[1][1] === sp.bottomY);
    assert.ok(seg); assert.equal(seg.stroke, sp.color);
  }

  // color never encodes type: same theme, different type/shape -> identical color; same shape, different theme -> different color
  assert.equal(s.nodes.find((n) => n.id === 'm1').color, s.nodes.find((n) => n.id === 'e1').color);
  assert.equal(s.nodes.find((n) => n.id === 'e1').color, s.nodes.find((n) => n.id === 's1').color);
  assert.notEqual(s.nodes.find((n) => n.id === 'm1').color, s.nodes.find((n) => n.id === 'm2').color);

  // orbit layout uses the same theme colors (no theme-colored spines there)
  const os = buildStarMapScene(m, { layout: 'orbit', width: 800, height: 600, motion: false });
  for (const orb of os.orbits) assert.equal(orb.color, byTheme.get(orb.themeId));
  assert.equal(result.nodes, 6);
});

test('labels: default and labels:false emit zero fillText; labels:true draws every theme, root, node, layer and bottom label last', () => {
  const m = model();
  const base = { width: 800, height: 600, time: 0, motion: false, breathing: false };
  for (const layout of ['orbit', 'layers']) {
    const offDefault = draw(m, { ...base, layout });
    assert.equal(offDefault.result.textDraws, 0);
    assert.equal(offDefault.ctx.fillTexts.length, 0);
    assert.equal(offDefault.ctx.ops.some((op) => op.name === 'fillText'), false);
    const offExplicit = draw(m, { ...base, layout, labels: false });
    assert.equal(offExplicit.ctx.ops.some((op) => op.name === 'fillText'), false);

    const s = buildStarMapScene(m, { ...base, layout, labels: true });
    const { ctx, result } = draw(m, { ...base, layout, labels: true });
    const expected = [
      ...m.themes.map((t) => t.label),
      m.root.title,
      ...m.nodes.map((n) => n.title),
      ...(layout === 'layers' ? ['memory', 'experience', 'skill'] : []),
      'Engram · ' + layout,
    ];
    assert.deepEqual(ctx.fillTexts, expected);
    assert.equal(result.textDraws, expected.length);
    assert.equal(ctx.ops.filter((op) => op.name === 'fillText').length, expected.length);
    const firstText = ctx.ops.findIndex((op) => op.name === 'fillText');
    assert.ok(firstText > 0);
    assert.equal(ctx.ops.slice(firstText).every((op) => op.name === 'fillText' || op.name === 'restore'), true, 'labels are drawn after everything else');
    assert.equal(ctx.ops.at(-1).name, 'restore');
    // label anchors follow the documented screen offsets
    const textOp = (text) => ctx.ops.find((op) => op.name === 'fillText' && op.args[0] === text);
    for (const t of s.themes) { const op = textOp(t.label); assert.equal(op.args[1], t.screenX); assert.equal(op.args[2], t.screenY - 32); }
    assert.equal(textOp(s.root.title).args[1], s.root.screenX);
    assert.equal(textOp(s.root.title).args[2], s.root.screenY - 30);
    for (const n of s.nodes) { const op = textOp(n.title); assert.equal(op.args[1], n.screenX); assert.equal(op.args[2], n.screenY - n.radius - 8); }
    const bottom = textOp('Engram · ' + layout);
    assert.equal(bottom.args[1], 800 - 88); assert.equal(bottom.args[2], 600 - 18);
    if (layout === 'layers') for (const layer of s.layers) { const op = textOp(layer.label); assert.equal(op.args[1], 34); assert.equal(op.args[2], layer.corners[0].y + 14); }

    // the layers switch is structural only: labels stay identical when it is off
    const noLayers = draw(m, { ...base, layout, labels: true, layers: false });
    assert.deepEqual(noLayers.ctx.fillTexts, ctx.fillTexts);
  }
});

test('relations:false removes every edge/arrow stroke; relations:true draws each actual edge and adds arrowheads only for downward cross-layer edges', () => {
  const m = edgeModel();
  const s = buildStarMapScene(m, edgeOpts);
  const on = draw(m, edgeOpts);
  const off = draw(m, { ...edgeOpts, relations: false });
  const edgeSegsOn = on.ctx.strokeLog.filter((st) => st.lw === 1.3 && st.alpha === 0.55 && st.pts.length === 2);
  const downwards = s.edges.filter((e) => e.toLayer > e.fromLayer);
  assert.equal(downwards.map((e) => e.id).sort().join(','), 'down1,down2');
  assert.equal(edgeSegsOn.length, s.edges.length + 2 * downwards.length, 'one line per edge + two arrow lines per downward cross-layer edge');
  for (const e of s.edges) {
    const own = edgeSegsOn.filter((st) => st.pts[0][0] === e.fromX && st.pts[0][1] === e.fromY && st.pts[1][0] === e.toX && st.pts[1][1] === e.toY);
    assert.equal(own.length, 1, 'own edge line for ' + e.id);
    assert.equal(own[0].stroke, e.color);
    const arriving = edgeSegsOn.filter((st) => st.pts[0][0] === e.toX && st.pts[0][1] === e.toY && close(Math.hypot(st.pts[1][0] - e.toX, st.pts[1][1] - e.toY), 8, 1e-9));
    if (e.toLayer > e.fromLayer) {
      assert.equal(arriving.length, 2, 'downward cross-layer edge ' + e.id + ' gets exactly two arrowhead lines at its target');
      for (const arrow of arriving) {
        assert.equal(arrow.stroke, e.color);
        const dx = arrow.pts[1][0] - e.toX, dy = arrow.pts[1][1] - e.toY;
        assert.ok(close(Math.hypot(dx, dy), 8, 1e-9), 'arrowhead arms are 8px long');
      }
      assert.ok(close(Math.abs(Math.atan2(arriving[0].pts[1][1] - e.toY, arriving[0].pts[1][0] - e.toX) - Math.atan2(arriving[1].pts[1][1] - e.toY, arriving[1].pts[1][0] - e.toX)), 1.0, 1e-9), 'arrowhead arms are symmetric around the edge angle');
    } else {
      assert.equal(arriving.length, 0, 'same-layer or upward edge ' + e.id + ' gets no arrowhead');
    }
  }
  assert.equal(off.ctx.strokeLog.filter((st) => st.lw === 1.3 && st.alpha === 0.55).length, 0, 'relations:false leaves no edge-like stroke behind');
  assert.equal(off.ctx.fillTexts.length, 0);
  assert.equal(on.ctx.ops.length > off.ctx.ops.length, true);
  // relations has no effect on stardust, halos, wireframes or text
  assert.equal(on.ctx.ops.filter((op) => op.name === 'arc').length, off.ctx.ops.filter((op) => op.name === 'arc').length);
  const onNoRelText = draw(m, { ...edgeOpts, relations: true, labels: true });
  const offNoRelText = draw(m, { ...edgeOpts, relations: false, labels: true });
  assert.deepEqual(onNoRelText.ctx.fillTexts, offNoRelText.ctx.fillTexts);
  // orbit layout never draws arrowheads, and relations:false still leaves orbit rings alone
  for (const layout of ['orbit', 'layers']) {
    const so = buildStarMapScene(model(), { layout, width: 800, height: 600, motion: false, breathing: false });
    const relOn = draw(model(), { layout, width: 800, height: 600, motion: false, breathing: false });
    const relOff = draw(model(), { layout, width: 800, height: 600, motion: false, breathing: false, relations: false });
    const lines = relOn.ctx.strokeLog.filter((st) => st.lw === 1.3 && st.alpha === 0.55);
    const expectedArrows = layout === 'layers' ? 2 * so.edges.filter((e) => e.toLayer > e.fromLayer).length : 0;
    assert.equal(lines.length, so.edges.length + expectedArrows);
    assert.equal(relOff.ctx.strokeLog.filter((st) => st.lw === 1.3 && st.alpha === 0.55).length, 0);
    assert.equal(relOff.ctx.ops.filter((op) => op.name === 'ellipse').length, relOn.ctx.ops.filter((op) => op.name === 'ellipse').length);
  }
});

test('layers:false removes exactly the contiguous structural block (orbit rings or plates+grid+spines) and keeps nodes, themes, edges and labels', () => {
  const m = model();
  for (const layout of ['orbit', 'layers']) {
    const o = { layout, width: 800, height: 600, time: 1.25 };
    const on = draw(m, o), off = draw(m, { ...o, layers: false });
    const s = buildStarMapScene(m, { ...o, stardust: true });
    const k = 3 + s.stardust.length * 3; // clearRect, save, fillRect + 3 ops per dust mote
    const d = on.ctx.ops.length - off.ctx.ops.length;
    assert.ok(d > 0);
    const reduce = (op) => ({ name: op.name, args: op.args, alpha: op.alpha });
    assert.deepEqual(on.ctx.ops.slice(0, k).map(reduce), off.ctx.ops.slice(0, k).map(reduce), 'prefix before the structure block identical (' + layout + ')');
    assert.deepEqual(on.ctx.ops.slice(k + d).map(reduce), off.ctx.ops.slice(k).map(reduce), 'suffix after the structure block identical (' + layout + ')');
    const block = on.ctx.ops.slice(k, k + d);
    if (layout === 'orbit') {
      assert.equal(d, s.orbits.length * 3);
      assert.equal(block.every((op, i) => op.name === ['beginPath', 'ellipse', 'stroke'][i % 3]), true);
      assert.equal(off.ctx.ops.filter((op) => op.name === 'ellipse').length, 0);
      assert.equal(on.ctx.ops.filter((op) => op.name === 'ellipse').length, s.orbits.length);
    } else {
      assert.equal(off.ctx.ops.filter((op) => op.name === 'fill' && op.fill === 'rgba(64, 96, 140, 0.12)').length, 0, 'no plate fill');
      assert.equal(off.ctx.ops.filter((op) => op.name === 'stroke' && (op.stroke === 'rgba(126, 164, 216, 0.32)' || op.stroke === 'rgba(126, 164, 216, 0.16)')).length, 0, 'no plate outline or grid');
      assert.equal(off.ctx.strokeLog.filter((st) => st.lw === 2 && st.alpha === 0.28 && s.themes.some((t) => t.color === st.stroke)).length, 0, 'no theme spine');
      assert.equal(on.ctx.strokeLog.filter((st) => st.lw === 2 && st.alpha === 0.28).length, s.themes.length);
      assert.equal(on.ctx.ops.filter((op) => op.name === 'fill' && op.fill === 'rgba(64, 96, 140, 0.12)').length, 3, 'three glass plates when on');
    }
    // nodes/themes/edges/wireframes survive the structural switch
    assert.equal(on.result.nodes, off.result.nodes); assert.equal(on.result.themes, off.result.themes); assert.equal(on.result.edges, off.result.edges);
    const wire = (c) => c.strokeLog.filter((st) => st.pts.length === 2 && st.alpha === 1 && (st.lw === 1.15 || st.lw === 1.3)).length;
    assert.equal(wire(on.ctx), wire(off.ctx), 'wireframes intact');
    for (const n of s.nodes) {
      assert.ok(off.ctx.ops.some((op) => op.name === 'arc' && op.args[0] === n.screenX && op.args[1] === n.screenY && op.alpha === 0.12 && op.fill === n.color && op.args[2] > 0), 'node halo still drawn: ' + n.id);
    }
    assert.equal(on.result.textDraws, off.result.textDraws);
  }
});

test('stardust: stable hash-seeded count clamps 28..90 by area, deterministic, drawn first after background, stardust:false draws none and freezes with motion', () => {
  const m = model();
  for (const [w, h, expected] of [[320, 240, 28], [800, 600, 34], [960, 640, 44], [8192, 8192, 90], [8192, 240, 90]]) {
    const s = buildStarMapScene(m, { layout: 'orbit', width: w, height: h, time: 0, motion: false });
    const formula = Math.round(Math.min(90, Math.max(28, (w * h) / 14000)));
    assert.equal(s.stardust.length, formula);
    assert.equal(formula, expected);
    for (const d of s.stardust) {
      assert.ok(Number.isFinite(d.x) && Number.isFinite(d.y) && d.x >= 0 && d.x <= w && d.y >= 0 && d.y <= h);
      assert.ok(d.r >= 0.6 && d.r <= 1.8); assert.ok(d.alpha >= 0.18 && d.alpha <= 0.52);
    }
  }
  const orbit = buildStarMapScene(m, { layout: 'orbit', width: 800, height: 600, time: 0, motion: false });
  const layers = buildStarMapScene(m, { layout: 'layers', width: 800, height: 600, time: 0, motion: false });
  assert.deepEqual(orbit.stardust, layers.stardust, 'dust is layout independent');
  assert.deepEqual(buildStarMapScene(m, { layout: 'orbit', width: 800, height: 600, time: 0, motion: false }).stardust, orbit.stardust, 'deterministic dust');
  const moved = buildStarMapScene(m, { layout: 'orbit', width: 800, height: 600, time: 3, motion: true });
  assert.notDeepEqual(moved.stardust, orbit.stardust, 'motion true drifts dust over time');
  assert.deepEqual(buildStarMapScene(m, { layout: 'orbit', width: 800, height: 600, time: 3, motion: false }).stardust, orbit.stardust, 'motion false freezes dust drift');

  const on = draw(m, { layout: 'orbit', width: 800, height: 600, time: 0, motion: false, breathing: false });
  const off = draw(m, { layout: 'orbit', width: 800, height: 600, time: 0, motion: false, breathing: false, stardust: false });
  assert.equal(buildStarMapScene(m, { layout: 'orbit', width: 800, height: 600, time: 0, motion: false, stardust: false }).stardust.length, 0);
  const dustFillsOn = on.ctx.ops.filter((op) => op.name === 'fill' && op.fill === '#9ab4d9');
  assert.equal(dustFillsOn.length, orbit.stardust.length);
  assert.equal(off.ctx.ops.filter((op) => op.name === 'fill' && op.fill === '#9ab4d9').length, 0, 'stardust:false leaks zero dust fills');
  // the first ops after the background fillRect are exactly the dust motes
  assert.equal(on.ctx.ops[0].name, 'clearRect'); assert.equal(on.ctx.ops[1].name, 'save');
  assert.equal(on.ctx.ops[2].name, 'fillRect'); assert.equal(on.ctx.ops[2].fill, '#08111f');
  for (let i = 0; i < orbit.stardust.length; i += 1) {
    const d = orbit.stardust[i];
    assert.equal(on.ctx.ops[3 + i * 3].name, 'beginPath');
    assert.equal(on.ctx.ops[4 + i * 3].name, 'arc');
    assert.deepEqual(on.ctx.ops[4 + i * 3].args.slice(0, 3), [d.x, d.y, d.r]);
    assert.equal(on.ctx.ops[4 + i * 3].args[4], Math.PI * 2);
    assert.equal(on.ctx.ops[5 + i * 3].name, 'fill');
    assert.equal(on.ctx.ops[5 + i * 3].alpha, d.alpha);
  }
  assert.equal(on.ctx.ops[3 + orbit.stardust.length * 3].name === 'arc', false, 'dust ends before halos/structure');
  // off is a pure removal of the dust block: prefix and suffix still match
  const k = 3, d = on.ctx.ops.length - off.ctx.ops.length;
  assert.equal(d, orbit.stardust.length * 3);
  const reduce = (op) => ({ name: op.name, args: op.args, alpha: op.alpha });
  assert.deepEqual(on.ctx.ops.slice(0, k).map(reduce), off.ctx.ops.slice(0, k).map(reduce));
  assert.deepEqual(on.ctx.ops.slice(k + d).map(reduce), off.ctx.ops.slice(k).map(reduce));
});

test('breathing: on pulses halo radii with time while alpha stays fixed; off freezes radii, alpha and the whole stream when motion is off', () => {
  const m = model();
  for (const layout of ['orbit', 'layers']) {
    const base = { layout, width: 800, height: 600, motion: false };
    const onA = draw(m, { ...base, time: 0, breathing: true });
    const onB = draw(m, { ...base, time: 2, breathing: true });
    const arcsA = onA.ctx.ops.filter((op) => op.name === 'arc');
    const arcsB = onB.ctx.ops.filter((op) => op.name === 'arc');
    assert.equal(onA.ctx.ops.length, onB.ctx.ops.length);
    const opsA = onA.ctx.ops;
    const opsB = onB.ctx.ops;
    let changed = 0;
    for (let i = 0; i < opsA.length; i += 1) {
      const oa = opsA[i], ob = opsB[i];
      if (oa.name === 'arc') {
        if (JSON.stringify(oa.args) !== JSON.stringify(ob.args)) changed += 1;
        assert.equal(oa.alpha, ob.alpha); assert.equal(oa.fill, ob.fill); assert.equal(oa.stroke, ob.stroke);
      } else {
        assert.deepEqual(oa, ob, 'non-arc op frozen across time when motion is off');
      }
    }
    assert.equal(changed, m.themes.length + m.nodes.length, 'breathing changes exactly the theme+node halo arcs');
    for (const [i, a] of arcsA.entries()) {
      const b = arcsB[i];
      assert.equal(a.args[0], b.args[0]); assert.equal(a.args[1], b.args[1]); assert.equal(a.args[3], b.args[3]); assert.equal(a.args[4], b.args[4]);
      if (close(a.args[2], b.args[2], 1e-12)) assert.ok(a.args[2] === b.args[2]);
    }
    // alphas never change with time under breathing on or off
    assert.deepEqual(onA.ctx.ops.map((op) => op.alpha), onB.ctx.ops.map((op) => op.alpha));

    const offA = draw(m, { ...base, time: 0, breathing: false });
    const offB = draw(m, { ...base, time: 2, breathing: false });
    assert.deepEqual(offA.ctx.ops, offB.ctx.ops, 'breathing:false + motion:false is time-invariant');
    assert.notDeepEqual(onA.ctx.ops, offA.ctx.ops, 'breathing switch changes the stream');
    // with breathing off halo radii are fixed base values and alpha is constant
    const s = buildStarMapScene(m, base);
    for (const n of s.nodes) {
      const halo = offA.ctx.ops.find((op) => op.name === 'arc' && op.args[0] === n.screenX && op.args[1] === n.screenY && op.alpha === 0.12);
      assert.ok(halo); assert.ok(close(halo.args[2], n.radius * 1.7 * n.scale, 1e-9));
    }
    assert.equal(offA.ctx.ops.filter((op) => op.name === 'fill' && op.alpha === 0.12).length, s.themes.length + s.nodes.length);
  }
});

test('motion:false freezes camera yaw/pitch, orbit phase, polyhedron spin and dust drift; motion:true changes them over time', () => {
  const m = model();
  for (const layout of ['orbit', 'layers']) {
    const fixedA = buildStarMapScene(m, { layout, width: 800, height: 600, time: 0, motion: false, breathing: false });
    const fixedB = buildStarMapScene(m, { layout, width: 800, height: 600, time: 99, motion: false, breathing: false });
    const live = buildStarMapScene(m, { layout, width: 800, height: 600, time: 1.25, motion: true, breathing: false });
    assert.equal(fixedA.motionTime, 0); assert.equal(live.motionTime, 1.25);
    assert.equal(fixedA.breathingTime, 0);
    assert.deepEqual(fixedB.nodes.map((n) => [n.x, n.y, n.z]), fixedA.nodes.map((n) => [n.x, n.y, n.z]), 'orbit phase frozen');
    assert.notDeepEqual(live.nodes.map((n) => [n.screenX, n.screenY]), fixedA.nodes.map((n) => [n.screenX, n.screenY]), 'motion moves nodes on screen');
    assert.deepEqual(fixedB.themes.map((t) => [t.screenX, t.screenY]), fixedA.themes.map((t) => [t.screenX, t.screenY]));
    assert.notDeepEqual(live.themes.map((t) => [t.screenX, t.screenY]), fixedA.themes.map((t) => [t.screenX, t.screenY]));
    assert.notDeepEqual(fixedB.stardust, undefined);
    if (layout === 'layers') {
      assert.deepEqual(fixedA.camera, { focal: 690, centerX: 400, centerY: 300, yaw: 0.12, pitch: 0.32 });
      assert.deepEqual(fixedB.camera, fixedA.camera, 'camera frozen when motion:false');
      assert.notDeepEqual(live.camera, fixedA.camera, 'camera yaw/pitch move when motion:true');
      assert.equal(live.camera.focal, fixedA.camera.focal); assert.equal(live.camera.centerX, fixedA.camera.centerX); assert.equal(live.camera.centerY, fixedA.camera.centerY);
    } else {
      assert.equal(fixedA.camera, null);
    }
    // polyhedron spin is frozen: rotations are the static at*0.57 / time-independent
    assert.deepEqual(fixedB.nodes.map((n) => n.rotation), fixedA.nodes.map((n) => n.rotation));
    assert.notDeepEqual(live.nodes.map((n) => n.rotation), fixedA.nodes.map((n) => n.rotation));
    // whole stream identical across time when motion and breathing are off
    const z1 = draw(m, { layout, width: 800, height: 600, time: 1, motion: false, breathing: false });
    const z99 = draw(m, { layout, width: 800, height: 600, time: 99, motion: false, breathing: false });
    assert.deepEqual(z1.ctx.ops, z99.ctx.ops);
    // motion on, breathing off: stream differs across time (geometry moved)
    const m1 = draw(m, { layout, width: 800, height: 600, time: 1, motion: true, breathing: false });
    const m2 = draw(m, { layout, width: 800, height: 600, time: 2, motion: true, breathing: false });
    assert.notDeepEqual(m1.ctx.ops, m2.ctx.ops);
    // motion off, breathing on: geometry ops stay identical, only breathing arcs change
    const b1 = draw(m, { layout, width: 800, height: 600, time: 1, motion: false, breathing: true });
    const b2 = draw(m, { layout, width: 800, height: 600, time: 2, motion: false, breathing: true });
    assert.deepEqual(b1.ctx.ops.filter((op) => op.name !== 'arc'), b2.ctx.ops.filter((op) => op.name !== 'arc'), 'motion freeze is independent of breathing');
    assert.notDeepEqual(b1.ctx.ops.filter((op) => op.name === 'arc'), b2.ctx.ops.filter((op) => op.name === 'arc'));
  }
});

test('selectedId adds one larger halo in the node theme color only for a matching node; unknown, root and theme ids add nothing', () => {
  const m = model();
  for (const layout of ['orbit', 'layers']) {
    const baseOpt = { layout, width: 800, height: 600, time: 0, motion: false, breathing: false, stardust: false, layers: false };
    const base = draw(m, baseOpt);
    const sel = draw(m, { ...baseOpt, selectedId: 'm1' });
    const s = buildStarMapScene(m, baseOpt);
    const n = s.nodes.find((x) => x.id === 'm1');
    assert.equal(sel.ctx.ops.length, base.ctx.ops.length + 3);
    assert.equal(base.ctx.fillLog.filter((f) => f.alpha === 0.16).length, 0);
    const extra = sel.ctx.fillLog.filter((f) => f.alpha === 0.16);
    assert.equal(extra.length, 1); assert.equal(extra[0].fill, n.color);
    const selArc = sel.ctx.ops.filter((op) => op.name === 'arc' && op.args[0] === n.screenX && op.args[1] === n.screenY && close(op.args[2], n.radius * 2.3, 1e-9));
    assert.equal(selArc.length, 1); assert.equal(selArc[0].alpha, 0.16); assert.equal(selArc[0].fill, n.color);
    // the base stream is a subsequence: only the three highlight ops were added
    let j = 0;
    for (const op of sel.ctx.ops) {
      if (j < base.ctx.ops.length && JSON.stringify(op) === JSON.stringify(base.ctx.ops[j])) j += 1;
    }
    assert.equal(j, base.ctx.ops.length);
    // non-matching or non-node ids change nothing
    for (const id of ['nope', 'engram-root', T, 'engram-root ']) {
      const other = draw(m, { ...baseOpt, selectedId: id });
      assert.deepEqual(other.ctx.ops, base.ctx.ops, 'selectedId=' + JSON.stringify(id) + ' draws no highlight');
    }
    // labels unaffected; selection works with labels on
    const labelled = draw(m, { ...baseOpt, labels: true, selectedId: 's1' });
    const s1 = s.nodes.find((x) => x.id === 's1');
    assert.ok(labelled.ctx.fillLog.some((f) => f.alpha === 0.16 && f.fill === s1.color));
    const plainLabelled = draw(m, { ...baseOpt, labels: true });
    assert.deepEqual(labelled.ctx.fillTexts, plainLabelled.ctx.fillTexts);
  }
});

test('option validation: exact documented boundaries, booleans, layout, selectedId, unknown/prototype keys; getters are read once and first-read wins', () => {
  const m = model();
  const invalid = [
    null, [], 3, 'x', true, () => {}, Symbol('x'), new Date(),
    { layout: 'flat' }, { layout: 1 }, { layout: undefined }, { layout: 'ORBIT' },
    { width: 319 }, { width: 8193 }, { width: NaN }, { width: Infinity }, { width: -Infinity }, { width: '800' }, { width: null }, { width: 10n },
    { height: 239 }, { height: 8193 }, { height: NaN }, { height: Infinity }, { height: '600' },
    { time: -1 }, { time: NaN }, { time: Infinity }, { time: -Infinity }, { time: '1' }, { time: null }, { time: undefined },
    { selectedId: '' }, { selectedId: '   ' }, { selectedId: 0 }, { selectedId: null }, { selectedId: ['m1'] },
    { bogus: true }, { labels: true, bogus: 1 }, JSON.parse('{"__proto__":{"labels":true}}'), JSON.parse('{"constructor":1}'),
    Object.create({ width: 320 }), Object.assign(Object.create({ width: 320 }), { height: 600 }),
  ];
  for (const key of ['labels', 'layers', 'relations', 'motion', 'breathing', 'stardust']) {
    for (const bad of [0, 1, 'true', null, undefined]) invalid.push({ [key]: bad });
  }
  for (const options of invalid) {
    assert.throws(() => buildStarMapScene(m, options), INVALID, 'buildStarMapScene rejects invalid options');
    assert.throws(() => drawStarMap(makeCtx(), m, options), INVALID, 'drawStarMap rejects invalid options');
  }
  const valid = [
    undefined, {}, { layout: 'orbit' }, { layout: 'layers' }, { width: 320 }, { width: 8192 }, { height: 240 }, { height: 8192 },
    { width: 320.5 }, { height: 240.5 }, { time: 0 }, { time: -0 }, { time: 1e9 }, { time: Number.MAX_VALUE }, { time: Number.MIN_VALUE },
    { labels: true, layers: false, relations: false, motion: false, breathing: false, stardust: false },
    { labels: false, layers: true, relations: true, motion: true, breathing: true, stardust: true },
    { selectedId: 'm1' }, { selectedId: ' engram-root ' },
  ];
  for (const options of valid) {
    assert.doesNotThrow(() => buildStarMapScene(m, options), 'accepts ' + JSON.stringify(options));
    assert.doesNotThrow(() => drawStarMap(makeCtx(), m, options), 'draw accepts ' + JSON.stringify(options));
  }
  const d = buildStarMapScene(m, {});
  assert.equal(d.width, 960); assert.equal(d.height, 640); assert.equal(d.time, 0); assert.equal(d.layout, 'orbit');
  assert.equal(buildStarMapScene(m, undefined).width, 960);
  const nullProto = Object.assign(Object.create(null), { width: 800, labels: true, layout: 'orbit' });
  assert.equal(buildStarMapScene(m, nullProto).width, 800);
  // a frozen options object is accepted and never mutated
  const frozen = Object.freeze({ layout: 'layers', width: 800, height: 600, labels: true });
  const r = draw(m, frozen);
  assert.equal(r.result.width, 800); assert.equal(r.result.layout, 'layers');

  // option getters: each read exactly once; stateful getters cannot drift between validation and draw
  const reads = { layout: 0, width: 0, height: 0, time: 0, labels: 0, layers: 0, relations: 0, motion: 0, breathing: 0, stardust: 0, selectedId: 0 };
  const getterOptions = {
    get layout() { reads.layout += 1; return 'layers'; },
    get width() { reads.width += 1; return 800; },
    get height() { reads.height += 1; return 600; },
    get time() { reads.time += 1; return 1.25; },
    get labels() { reads.labels += 1; return true; },
    get layers() { reads.layers += 1; return true; },
    get relations() { reads.relations += 1; return true; },
    get motion() { reads.motion += 1; return false; },
    get breathing() { reads.breathing += 1; return false; },
    get stardust() { reads.stardust += 1; return true; },
    get selectedId() { reads.selectedId += 1; return 'm1'; },
  };
  const got = draw(m, getterOptions);
  assert.deepEqual(reads, { layout: 1, width: 1, height: 1, time: 1, labels: 1, layers: 1, relations: 1, motion: 1, breathing: 1, stardust: 1, selectedId: 1 }, 'each option getter read exactly once');
  assert.equal(got.result.layout, 'layers'); assert.equal(got.result.width, 800); assert.equal(got.result.height, 600);
  assert.equal(got.result.textDraws, got.ctx.fillTexts.length); assert.ok(got.result.textDraws > 0);
  // changing getter: only the first read is used, even with the draw-time re-validation inside drawStarMap
  let wc = 0, lc = 0;
  const drift = { get width() { wc += 1; return wc === 1 ? 800 : 320; }, get labels() { lc += 1; return lc === 1; } };
  const drifted = draw(m, drift);
  assert.equal(wc, 1, 'width getter first-read only'); assert.equal(lc, 1, 'labels getter first-read only');
  assert.equal(drifted.result.width, 800); assert.ok(drifted.result.textDraws > 0, 'labels validated as true from the first read');
  let wc2 = 0;
  const drift2 = { get width() { wc2 += 1; return wc2 === 1 ? 800 : 320; } };
  const sDrift = buildStarMapScene(m, drift2);
  assert.equal(wc2, 1); assert.equal(sDrift.width, 800);
  // invalid options are rejected before ctx validation (documented error precedence: invalid options first)
  assert.throws(() => drawStarMap(null, m, { layout: 'flat' }), (e) => e instanceof StarMapRenderError && e.code === 'STAR_MAP_INVALID' && e.message.indexOf('layout') >= 0);
  // buildStarMapScene validates the view model before options (a missing model is STAR_MAP_INVALID either way)
  assert.throws(() => buildStarMapScene(null, { bogus: 1 }), INVALID);
});

test('viewModel snapshot: non-cloneable or throwing input is STAR_MAP_INVALID; every nested getter is read exactly once and stateful getters cannot desync the scene', () => {
  const invalid = [
    null, undefined, [], 'x', 3, true,
    { root: { id: 'r' } },
    { root: { id: 'r' }, themes: [], edges: [] },
    { root: { id: 'r' }, nodes: [], edges: [] },
    { root: { id: 'r' }, themes: [], nodes: [] },
    { root: null, themes: [], nodes: [], edges: [] },
    { root: { id: 'r' }, themes: 'x', nodes: [], edges: [] },
    { root: { id: 'r' }, themes: [], nodes: 'x', edges: [] },
    { root: { id: 'r' }, themes: [], nodes: [], edges: null },
    { root: { id: 'r' }, themes: [], nodes: [{ id: 'n', fn() {} }], edges: [] },
    { root: { id: 'r' }, themes: [], nodes: [{ id: 'n', tag: Symbol('x') }], edges: [] },
    { root: { id: 'r' }, themes: [], nodes: [], edges: [], extra: () => 1 },
    { root: { id: 'r' }, themes: [], nodes: [], edges: [], get bad() { throw new RangeError('boom'); } },
  ];
  for (const vm of invalid) {
    assert.throws(() => buildStarMapScene(vm, {}), INVALID, 'rejects non-cloneable/invalid viewModel');
    assert.throws(() => drawStarMap(makeCtx(), vm, {}), INVALID);
  }
  assert.throws(() => buildStarMapScene(new Proxy({ root: { id: 'r' }, themes: [], nodes: [], edges: [] }, {}), {}), INVALID, 'proxies are not structured-cloneable');
  // null-prototype view models are plain data and clone fine
  const nullProto = Object.assign(Object.create(null), { root: { id: 'r' }, themes: [], nodes: [], edges: [] });
  assert.doesNotThrow(() => buildStarMapScene(nullProto, {}));

  const counted = (obj, prefix, counts) => {
    const out = {};
    for (const k of Object.keys(obj)) {
      Object.defineProperty(out, k, { enumerable: true, configurable: true, get() { counts[prefix + '.' + k] = (counts[prefix + '.' + k] ?? 0) + 1; return obj[k]; } });
    }
    return out;
  };
  const rawTheme = { id: T, theme: 'work', label: 'work', shape: 'sphere', count: 2 };
  const rawNode1 = { id: 'm1', typeId: 'memory.fact', state: 'active', title: 'Memory One', themeId: T, shape: 'dodecahedron' };
  const rawNode2 = { id: 'e1', typeId: 'experience.lesson', state: 'verified', title: 'Experience One', themeId: T, shape: 'octahedron' };
  const rawEdge = { id: 'x', fromId: 'm1', toId: 'e1', relation: 'rel' };
  const rawRoot = { id: 'root', title: 'Root', shape: 'icosahedron' };
  const getterModel = (counts) => ({
    get root() { counts['root.list'] = (counts['root.list'] ?? 0) + 1; return counted(rawRoot, 'root', counts); },
    get themes() { counts['themes.list'] = (counts['themes.list'] ?? 0) + 1; return [counted(rawTheme, 'theme0', counts)]; },
    get nodes() { counts['nodes.list'] = (counts['nodes.list'] ?? 0) + 1; return [counted(rawNode1, 'node0', counts), counted(rawNode2, 'node1', counts)]; },
    get edges() { counts['edges.list'] = (counts['edges.list'] ?? 0) + 1; return [counted(rawEdge, 'edge0', counts)]; },
  });
  for (const layout of ['orbit', 'layers']) {
    const counts = {};
    const s = buildStarMapScene(getterModel(counts), { layout, width: 800, height: 600, motion: false, breathing: false });
    const keys = Object.keys(counts);
    assert.equal(keys.length, 4 + 6 + 6 + 6 + 4 + 2, 'every top-level and nested getter was observed');
    assert.equal(keys.every((k) => counts[k] === 1), true, 'each deeply nested getter read exactly once (' + layout + '): ' + JSON.stringify(counts));
    assert.equal(s.nodes.length, 2); assert.equal(s.themes.length, 1); assert.equal(s.edges.length, 1);
  }

  // stateful drift: a getter returning a different value on every read must still contribute only its first value
  let shapeReads = 0;
  const driftingNode = { id: 'n1', typeId: 'memory.fact', state: 'active', title: 'N', themeId: T };
  Object.defineProperty(driftingNode, 'shape', { enumerable: true, get() { shapeReads += 1; return shapeReads === 1 ? 'octahedron' : 'icosahedron'; } });
  let idReads = 0;
  const driftingTheme = { theme: 'work', label: 'work', shape: 'dodecahedron', count: 1 };
  Object.defineProperty(driftingTheme, 'id', { enumerable: true, get() { idReads += 1; return idReads === 1 ? T : 'theme-other'; } });
  const dm = {
    root: { id: 'root', title: 'Root', shape: 'icosahedron' },
    themes: [driftingTheme],
    nodes: [driftingNode],
    edges: [],
  };
  const ds = buildStarMapScene(dm, { layout: 'orbit', width: 800, height: 600, motion: false, breathing: false });
  assert.equal(shapeReads, 1); assert.equal(idReads, 1);
  assert.equal(ds.nodes[0].shape, 'octahedron'); assert.equal(ds.nodes[0].radius, 15, 'radius matches the first-read shape');
  assert.equal(ds.themes[0].id, T); assert.equal(ds.themes[0].color, themeColor(T));
  assert.equal(ds.nodes[0].color, themeColor(T));
  assert.equal(ds.orbits.every((orb) => orb.color === themeColor(T)), true);

  // deep-frozen input works and is never mutated; returned scenes are isolated from later caller mutation
  const m = model();
  const deepFreeze = (v) => { if (v && typeof v === 'object') { Object.freeze(v); for (const c of Object.values(v)) deepFreeze(c); } return v; };
  const frozenModel = deepFreeze(model());
  const before = JSON.stringify(frozenModel);
  for (const layout of ['orbit', 'layers']) {
    const c = makeCtx();
    const r = drawStarMap(c, frozenModel, deepFreeze({ layout, width: 800, height: 600, labels: true, selectedId: 'm1', motion: false, breathing: false }));
    assert.ok(r.textDraws > 0);
    assert.equal(JSON.stringify(frozenModel), before, 'viewModel unchanged after draw');
  }
  assert.deepEqual(frozenModel, m);
  const s1 = buildStarMapScene(m, { layout: 'layers' });
  const baseline = JSON.stringify(buildStarMapScene(m, { layout: 'layers' }));
  s1.nodes[0].shape = 'HACK'; s1.nodes.length = 0; s1.themes[0].color = 'HACK'; s1.stardust.length = 0; s1.camera.yaw = 99;
  assert.equal(JSON.stringify(buildStarMapScene(m, { layout: 'layers' })), baseline, 'mutating a returned scene cannot poison later calls');
  assert.equal(JSON.stringify(m), JSON.stringify(m), 'sanity');
});

test('robustness: empty graph, missing theme/endpoints, duplicate ids/edges, prototype-key themes, large graph all draw deterministically', () => {
  // empty graph, both layouts
  for (const layout of ['orbit', 'layers']) {
    const e = emptyModel();
    const s = buildStarMapScene(e, { layout, width: 800, height: 600, motion: false, breathing: false });
    assert.equal(s.nodes.length, 0); assert.equal(s.themes.length, 0); assert.equal(s.edges.length, 0); assert.equal(s.orbits.length, 0); assert.equal(s.spines.length, 0);
    assert.equal(s.layers.length, 3);
    const quiet = draw(e, { layout, width: 800, height: 600, motion: false, breathing: false });
    assert.deepEqual(quiet.result, { layout, width: 800, height: 600, nodes: 0, edges: 0, themes: 0, textDraws: 0 });
    assert.equal(quiet.ctx.fillTexts.length, 0);
    assert.ok(quiet.ctx.ops.length > 0);
    const labelled = draw(e, { layout, width: 800, height: 600, motion: false, breathing: false, labels: true });
    const expected = ['Root', ...(layout === 'layers' ? ['memory', 'experience', 'skill'] : []), 'Engram · ' + layout];
    assert.deepEqual(labelled.ctx.fillTexts, expected);
    assert.equal(labelled.result.textDraws, expected.length);
    if (layout === 'orbit') assert.equal(quiet.ctx.ops.filter((op) => op.name === 'ellipse').length, 0);
  }
  // zero themes but nodes referencing a missing theme: fall back to the canvas center without crashing
  for (const layout of ['orbit', 'layers']) {
    const vm = { root: { id: 'root', title: 'Root', shape: 'icosahedron' }, themes: [], nodes: [{ id: 'n', typeId: 'memory.fact', state: 'a', title: 'N', themeId: 'ghost', shape: 'octahedron' }], edges: [] };
    const s = buildStarMapScene(vm, { layout, width: 800, height: 600, motion: false, breathing: false });
    assert.equal(s.nodes.length, 1); assert.ok(Number.isFinite(s.nodes[0].screenX)); assert.equal(typeof s.nodes[0].color, 'string');
    assert.doesNotThrow(() => draw(vm, { layout, width: 800, height: 600, labels: true }));
  }
  // missing edge endpoints are dropped from scene and never drawn; self edges, duplicate edges and duplicate node ids survive
  {
    const m = model();
    m.edges.push({ id: 'bad-from', fromId: 'ghost', toId: 'm1', relation: 'r' }, { id: 'bad-to', fromId: 'm1', toId: 'ghost', relation: 'r' });
    m.edges.push({ id: 'dup', fromId: 'm1', toId: 'e1', relation: 'r' });
    for (const layout of ['orbit', 'layers']) {
      const s = buildStarMapScene(m, { layout, width: 800, height: 600, motion: false, breathing: false });
      assert.equal(s.edges.length, 6, '5 original (including self) + 1 duplicate; 2 missing-endpoint edges dropped');
      assert.equal(s.edges.some((e) => e.id === 'bad-from' || e.id === 'bad-to'), false);
      const { ctx, result } = draw(m, { layout, width: 800, height: 600, motion: false, breathing: false });
      assert.equal(result.edges, 6);
      const lines = ctx.strokeLog.filter((st) => st.lw === 1.3 && st.alpha === 0.55 && st.pts.length === 2);
      const arrows = layout === 'layers' ? 2 * s.edges.filter((e) => e.toLayer > e.fromLayer).length : 0;
      assert.equal(lines.length, s.edges.length + arrows);
    }
    const dupNodes = model();
    dupNodes.nodes.push({ ...dupNodes.nodes[0], title: 'Duplicate m1' });
    for (const layout of ['orbit', 'layers']) {
      assert.doesNotThrow(() => draw(dupNodes, { layout, width: 800, height: 600 }));
      assert.deepEqual(buildStarMapScene(dupNodes, { layout: 'orbit', width: 800, height: 600, motion: false }), buildStarMapScene(dupNodes, { layout: 'orbit', width: 800, height: 600, motion: false }));
      assert.equal(draw(dupNodes, { layout, width: 800, height: 600 }).result.nodes, 7);
    }
    const dupThemes = model();
    dupThemes.themes.push({ ...dupThemes.themes[0] });
    for (const layout of ['orbit', 'layers']) {
      const s = buildStarMapScene(dupThemes, { layout, width: 800, height: 600, motion: false, breathing: false });
      assert.equal(s.themes.length, 3);
      assert.equal(s.themes.every((t) => t.color === themeColor(t.id)), true);
      assert.doesNotThrow(() => draw(dupThemes, { layout, width: 800, height: 600 }));
    }
  }
  // prototype-name theme ids: Map-safe colors, labels, no Object.prototype pollution
  for (const layout of ['orbit', 'layers']) {
    const ids = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', ''];
    const vm = {
      root: { id: 'root', title: 'Root', shape: 'icosahedron' },
      themes: ids.map((id, i) => ({ id, theme: 't' + i, label: 'L-' + i, shape: 'sphere', count: 1 })),
      nodes: ids.map((id, i) => ({ id: 'n' + i, typeId: 'memory.fact', state: 'active', title: 'N' + i, themeId: id, shape: 'dodecahedron' })),
      edges: [{ id: 'e0', fromId: 'n0', toId: 'n1', relation: 'r' }],
    };
    const s = buildStarMapScene(vm, { layout, width: 800, height: 600, motion: false, breathing: false });
    assert.equal(s.themes.length, ids.length); assert.equal(s.nodes.length, ids.length);
    for (const t of s.themes) assert.equal(t.color, themeColor(t.id));
    for (let i = 0; i < ids.length; i += 1) assert.equal(s.nodes[i].color, themeColor(ids[i]));
    assert.equal(s.edges[0].color, themeColor('__proto__'));
    if (layout === 'layers') assert.equal(s.spines.length, ids.length); else assert.equal(s.spines.length, 0);
    const { ctx } = draw(vm, { layout, width: 800, height: 600, motion: false, breathing: false, labels: true });
    for (let i = 0; i < ids.length; i += 1) assert.ok(ctx.fillTexts.includes('L-' + i));
    assert.equal(Object.hasOwn(Object.prototype, 'n0'), false);
    assert.equal(({}).polluted, undefined);
  }
  // large graph: 160 nodes, 8 themes, 300 edges, both layouts
  {
    const themes = Array.from({ length: 8 }, (_, i) => ({ id: 'theme-' + i, theme: 't' + i, label: 'T' + i, shape: 'sphere', count: 20 }));
    const types = ['memory.fact', 'experience.lesson', 'skill.entry'];
    const shapes = ['dodecahedron', 'octahedron', 'cube'];
    const nodes = Array.from({ length: 160 }, (_, i) => ({ id: 'n' + i, typeId: types[i % 3], state: 'active', title: 'Node ' + i, themeId: 'theme-' + (i % 8), shape: shapes[i % 3] }));
    const edges = Array.from({ length: 300 }, (_, i) => ({ id: 'e' + i, fromId: 'n' + (i % 160), toId: 'n' + ((i * 7 + 3) % 160), relation: 'rel' }));
    const vm = { root: { id: 'root', title: 'Root', shape: 'icosahedron' }, themes, nodes, edges };
    for (const layout of ['orbit', 'layers']) {
      const start = performance.now();
      const s = buildStarMapScene(vm, { layout, width: 960, height: 640, motion: false, breathing: false });
      const a = draw(vm, { layout, width: 960, height: 640, motion: false, breathing: false });
      const b = draw(vm, { layout, width: 960, height: 640, motion: false, breathing: false });
      const elapsed = performance.now() - start;
      assert.deepEqual(a.result, { layout, width: 960, height: 640, nodes: 160, edges: 300, themes: 8, textDraws: 0 });
      assert.equal(s.nodes.length, 160); assert.equal(s.nodes.every((n) => Number.isFinite(n.screenX) && Number.isFinite(n.screenY)), true);
      assert.equal(JSON.stringify(a.ctx.ops), JSON.stringify(b.ctx.ops), 'large graph is deterministic');
      for (const op of a.ctx.ops) for (const arg of op.args) if (typeof arg === 'number') assert.ok(Number.isFinite(arg), 'no NaN/Infinity in large-graph ops');
      assert.ok(elapsed < 10000, 'large graph draws promptly: ' + elapsed.toFixed(1) + 'ms');
    }
  }
});

test('ctx contract: per-option required primitives, guarded optional methods, exception propagation, order and style cleanup', () => {
  const m = model();
  const okOpts = { layout: 'orbit', width: 800, height: 600, time: 0, motion: false, breathing: false, labels: false };
  // bad ctx objects and each core primitive missing -> STAR_MAP_INVALID
  for (const bad of [null, undefined, 0, 'ctx', [], true, {}]) {
    assert.throws(() => drawStarMap(bad, m, okOpts), INVALID);
  }
  for (const required of ['beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc']) {
    assert.throws(() => drawStarMap(makeCtx([required]), m, okOpts), INVALID, 'missing ' + required);
  }
  assert.throws(() => drawStarMap({ beginPath: 1, moveTo() {}, lineTo() {}, stroke() {}, fill() {}, arc() {} }, m, okOpts), INVALID);
  // per-option requirements: ellipse only when orbit rings are on; fillText only when labels on; closePath only for layers
  assert.throws(() => drawStarMap(makeCtx(['ellipse']), m, { ...okOpts, layout: 'orbit', layers: true }), INVALID, 'orbit+layers:true requires ellipse');
  assert.doesNotThrow(() => drawStarMap(makeCtx(['ellipse']), m, { ...okOpts, layout: 'orbit', layers: false }), 'orbit layers:false does not need ellipse');
  assert.throws(() => drawStarMap(makeCtx(['fillText']), m, { ...okOpts, labels: true }), INVALID, 'labels:true requires fillText');
  assert.doesNotThrow(() => drawStarMap(makeCtx(['fillText']), m, okOpts), 'labels:false does not need fillText');
  assert.throws(() => drawStarMap(makeCtx(['closePath']), m, { ...okOpts, layout: 'layers' }), INVALID, 'layers layout requires closePath');
  assert.throws(() => drawStarMap(makeCtx(['closePath']), m, { ...okOpts, layout: 'layers', layers: false }), INVALID, 'layers layout requires closePath even when layers:false');
  assert.doesNotThrow(() => drawStarMap(makeCtx(['closePath']), m, { ...okOpts, layout: 'orbit' }), 'orbit does not need closePath');
  // optional methods are guarded: clearRect/save/restore/fillRect may be absent without changing the result counts
  for (const optional of ['clearRect', 'save', 'restore', 'fillRect']) {
    const ctx = makeCtx([optional]);
    const r = drawStarMap(ctx, m, okOpts);
    assert.equal(r.nodes, 6); assert.equal(r.edges, 5); assert.equal(r.textDraws, 0);
  }
  // a ctx that throws mid-draw propagates the original error object (never wrapped or swallowed)
  {
    const ctx = makeCtx(); const err = new Error('stroke boom'); let calls = 0; const original = ctx.stroke;
    ctx.stroke = function () { calls += 1; if (calls === 2) throw err; return original.call(ctx); };
    assert.throws(() => drawStarMap(ctx, m, okOpts), (e) => e === err && e.message === 'stroke boom');
  }
  {
    const ctx = makeCtx(); const err = new RangeError('beginPath boom'); ctx.beginPath = function () { throw err; };
    assert.throws(() => drawStarMap(ctx, m, okOpts), (e) => e === err);
  }
  // draw order: clearRect, save, background fillRect; labels last; restore last; alpha is reset to 1
  for (const layout of ['orbit', 'layers']) {
    for (const labels of [false, true]) {
      const { ctx } = draw(m, { layout, width: 800, height: 600, labels, motion: false, breathing: false });
      assert.deepEqual(ctx.ops[0], { name: 'clearRect', args: [0, 0, 800, 600], alpha: 1, stroke: '', fill: '', lw: 1 });
      assert.equal(ctx.ops[1].name, 'save');
      assert.equal(ctx.ops[2].name, 'fillRect'); assert.deepEqual(ctx.ops[2].args, [0, 0, 800, 600]); assert.equal(ctx.ops[2].fill, '#08111f');
      assert.equal(ctx.ops.at(-1).name, 'restore');
      assert.equal(ctx.ops.filter((op) => op.name === 'restore').length, 1);
      assert.equal(ctx.ops.filter((op) => op.name === 'save').length, 1);
      if (labels) assert.equal(ctx.ops.slice(ctx.ops.findIndex((op) => op.name === 'fillText')).every((op) => op.name === 'fillText' || op.name === 'restore'), true);
      assert.equal(ctx.globalAlpha, 1, 'globalAlpha reset at the end');
      assert.equal(ctx.ops.every((op) => op.alpha >= 0 && op.alpha <= 1), true);
      assert.equal(ctx.ops.every((op) => op.name === 'fillText' || op.args.every((a) => typeof a !== 'number' || Number.isFinite(a))), true);
    }
  }
  // result shape is exact and equals the scene counts
  for (const layout of ['orbit', 'layers']) {
    const s = buildStarMapScene(m, { layout, width: 800, height: 600, motion: false, breathing: false });
    const { ctx, result } = draw(m, { layout, width: 800, height: 600, motion: false, breathing: false, labels: true });
    assert.deepEqual(Object.keys(result).sort(), ['edges', 'height', 'layout', 'nodes', 'textDraws', 'themes', 'width']);
    assert.deepEqual(result, { layout, width: 800, height: 600, nodes: s.nodes.length, edges: s.edges.length, themes: s.themes.length, textDraws: ctx.fillTexts.length });
  }
  // default ctx is compatible with only the documented Canvas primitives: every called method is in the standard list
  const called = new Set();
  for (const layout of ['orbit', 'layers']) {
    const ctx = makeCtx();
    const wrapped = {};
    for (const key of Object.keys(ctx)) wrapped[key] = ctx[key];
    for (const name of ALLOWED_OP_WORDS) { const fn = ctx[name]; if (typeof fn === 'function') wrapped[name] = (...args) => { called.add(name); return fn(...args); }; }
    drawStarMap(wrapped, m, { layout, width: 800, height: 600, labels: true });
  }
  for (const name of called) assert.ok(ALLOWED_OP_WORDS.includes(name), name + ' is a documented canvas primitive');
});

test('all 2^6 switch combinations replay cleanly per layout with no off-switch leakage, and each switch individually changes the command stream', () => {
  const m = model();
  const keys = ['labels', 'layers', 'relations', 'motion', 'breathing', 'stardust'];
  for (const layout of ['orbit', 'layers']) {
    for (let mask = 0; mask < 64; mask += 1) {
      const o = { layout, width: 800, height: 600, time: 1.25 };
      keys.forEach((k, i) => { o[k] = Boolean(mask & (1 << i)); });
      const s = buildStarMapScene(m, o);
      const { ctx, result } = draw(m, o);
      assert.equal(result.nodes, s.nodes.length); assert.equal(result.themes, s.themes.length); assert.equal(result.edges, s.edges.length);
      assert.equal(result.textDraws, ctx.fillTexts.length);
      if (o.labels) assert.equal(ctx.fillTexts.length, s.themes.length + 1 + s.nodes.length + (layout === 'layers' ? 3 : 0) + 1);
      else { assert.equal(ctx.fillTexts.length, 0); assert.equal(result.textDraws, 0); assert.equal(ctx.ops.some((op) => op.name === 'fillText'), false); }
      if (!o.relations) assert.equal(ctx.strokeLog.filter((st) => st.lw === 1.3 && st.alpha === 0.55).length, 0);
      else assert.ok(ctx.strokeLog.filter((st) => st.lw === 1.3 && st.alpha === 0.55).length > 0);
      if (!o.stardust) assert.equal(ctx.ops.filter((op) => op.name === 'fill' && op.fill === '#9ab4d9').length, 0);
      else assert.equal(ctx.ops.filter((op) => op.name === 'fill' && op.fill === '#9ab4d9').length, s.stardust.length);
      if (layout === 'orbit') {
        assert.equal(ctx.ops.filter((op) => op.name === 'ellipse').length, o.layers ? s.orbits.length : 0);
      } else if (!o.layers) {
        assert.equal(ctx.ops.filter((op) => op.name === 'fill' && op.fill === 'rgba(64, 96, 140, 0.12)').length, 0);
        assert.equal(ctx.ops.some((op) => op.stroke === 'rgba(126, 164, 216, 0.32)' || op.stroke === 'rgba(126, 164, 216, 0.16)'), false);
      }
      for (const op of ctx.ops) for (const arg of op.args) if (typeof arg === 'number') assert.ok(Number.isFinite(arg), 'finite op args at mask ' + mask);
    }
    const base = draw(m, { layout, width: 800, height: 600, time: 1.25 });
    assert.notDeepEqual(draw(m, { layout, width: 800, height: 600, time: 1.25, labels: true }).ctx.ops, base.ctx.ops, 'labels true changes stream');
    for (const k of ['layers', 'relations', 'motion', 'breathing', 'stardust']) {
      assert.notDeepEqual(draw(m, { layout, width: 800, height: 600, time: 1.25, [k]: false }).ctx.ops, base.ctx.ops, k + ':false must change the command stream');
    }
  }
});

test('determinism and isolation: repeated builds/draws produce identical scene and command streams with no shared mutable state', () => {
  const m = model();
  for (const layout of ['orbit', 'layers']) {
    const o = { layout, width: 800, height: 600, time: 1.25, labels: true, selectedId: 'e1' };
    const s1 = buildStarMapScene(m, o), s2 = buildStarMapScene(m, o);
    assert.deepEqual(s1, s2);
    assert.notEqual(s1, s2); assert.notEqual(s1.nodes, s2.nodes); assert.notEqual(s1.nodes[0], s2.nodes[0]);
    const d1 = draw(m, o), d2 = draw(m, o);
    assert.equal(JSON.stringify(d1.ctx.ops), JSON.stringify(d2.ctx.ops), 'identical command log for identical input');
    assert.deepEqual(d1.result, d2.result);
    assert.equal(JSON.stringify(m), JSON.stringify(model()), 'viewModel untouched by build/draw');
    assert.deepEqual(o, { layout, width: 800, height: 600, time: 1.25, labels: true, selectedId: 'e1' }, 'options untouched');
    // drawing twice on fresh contexts after other work is still identical (no module-level cursor/state)
    draw(model(), { layout: layout === 'orbit' ? 'layers' : 'orbit', width: 320, height: 240, time: 7 });
    const d3 = draw(m, o);
    assert.equal(JSON.stringify(d3.ctx.ops), JSON.stringify(d1.ctx.ops));
  }
});
