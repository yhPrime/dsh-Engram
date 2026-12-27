import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStarMapScene, drawStarMap, themeColor, STAR_MAP_LAYOUTS, STAR_MAP_DEFAULTS, StarMapRenderError } from '../src/star-map.js';

function makeCtx() {
  const ctx = { ops: [], path: [], fillTexts: [], globalAlpha: 1, strokeStyle: '', fillStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '' };
  const rec = (name, args = []) => ctx.ops.push({ name, args, alpha: ctx.globalAlpha, stroke: ctx.strokeStyle, fill: ctx.fillStyle, lw: ctx.lineWidth });
  ctx.beginPath = () => { ctx.path = []; rec('beginPath'); };
  ctx.moveTo = (x, y) => { ctx.path.push([x, y]); rec('moveTo', [x, y]); };
  ctx.lineTo = (x, y) => { ctx.path.push([x, y]); rec('lineTo', [x, y]); };
  ctx.closePath = () => rec('closePath');
  ctx.stroke = () => rec('stroke');
  ctx.fill = () => rec('fill');
  ctx.arc = (x, y, r, a, b) => { rec('arc', [x, y, r, a, b]); };
  ctx.ellipse = (x, y, rx, ry, rot, a, b) => { rec('ellipse', [x, y, rx, ry, rot, a, b]); };
  ctx.fillRect = (x, y, w, h) => rec('fillRect', [x, y, w, h]);
  ctx.clearRect = (x, y, w, h) => rec('clearRect', [x, y, w, h]);
  ctx.fillText = (text, x, y) => { ctx.fillTexts.push(text); rec('fillText', [text, x, y]); };
  ctx.save = () => rec('save'); ctx.restore = () => rec('restore');
  return ctx;
}
function model() {
  const themeWork = 'theme-work', themeLife = 'theme-life';
  return {
    generatedAt: '2026-12-23T00:00:00.000Z',
    root: { id: 'engram-root', title: 'Engram', shape: 'icosahedron' },
    themes: [
      { id: themeWork, theme: 'work', label: 'work', shape: 'sphere', count: 3 },
      { id: themeLife, theme: null, label: 'Uncategorized', shape: 'sphere', count: 1 },
    ],
    nodes: [
      { id: 'm1', typeId: 'memory.fact', state: 'active', title: 'Memory One', theme: 'work', themeId: themeWork, shape: 'dodecahedron' },
      { id: 'e1', typeId: 'experience.lesson', state: 'verified', title: 'Experience One', theme: 'work', themeId: themeWork, shape: 'octahedron' },
      { id: 's1', typeId: 'skill.entry', state: 'draft', title: 'Skill One', theme: 'work', themeId: themeWork, shape: 'cube' },
      { id: 'm2', typeId: 'rule.directive', state: 'candidate', title: 'Memory Two', theme: null, themeId: themeLife, shape: 'tetrahedron' },
    ],
    edges: [ { id: 'e-m1-e1', fromId: 'm1', toId: 'e1', relation: 'supports' }, { id: 'e-e1-s1', fromId: 'e1', toId: 's1', relation: 'derived' } ],
  };
}
const opts = { width: 800, height: 600, time: 1.25, motion: false, breathing: false, labels: false };

test('theme colors, shapes, themes, edges, and both layouts are deterministic read-only scene data', () => {
  const m = model(); const before = JSON.stringify(m);
  assert.deepEqual([...STAR_MAP_LAYOUTS], ['orbit', 'layers']); assert.equal(STAR_MAP_DEFAULTS.labels, false);
  assert.equal(themeColor('theme-work'), themeColor('theme-work'));
  for (const layout of ['orbit', 'layers']) {
    const s = buildStarMapScene(m, { ...opts, layout });
    assert.equal(s.layout, layout); assert.equal(s.width, 800); assert.equal(s.height, 600);
    assert.equal(s.themes.length, 2); assert.equal(s.nodes.length, 4); assert.equal(s.edges.length, 2);
    const colors = new Map(s.themes.map((t) => [t.id, t.color]));
    for (const n of s.nodes) assert.equal(n.color, colors.get(n.themeId));
    for (const e of s.edges) assert.equal(e.color, colors.get(s.nodes.find((n) => n.id === e.fromId).themeId));
    assert.equal(s.nodes[0].shape, 'dodecahedron'); assert.equal(s.nodes[1].shape, 'octahedron'); assert.equal(s.nodes[2].shape, 'cube'); assert.equal(s.nodes[3].shape, 'tetrahedron');
    assert.equal(s.nodes[0].layer, 0); assert.equal(s.nodes[1].layer, 1); assert.equal(s.nodes[2].layer, 2);
    assert.equal(s.root.shape, 'icosahedron'); assert.ok(Number.isFinite(s.root.screenX));
    assert.deepEqual(buildStarMapScene(m, { ...opts, layout }), s, 'deterministic scene');
  }
  const orbit = buildStarMapScene(m, { ...opts, layout: 'orbit' });
  assert.equal(orbit.layers.length, 3); assert.equal(orbit.orbits.length, 6); assert.equal(orbit.spines.length, 0);
  assert.equal(orbit.root.screenX, 400); assert.equal(orbit.root.screenY, 300);
  const layers = buildStarMapScene(m, { ...opts, layout: 'layers' });
  assert.equal(layers.layers.length, 3); assert.equal(layers.spines.length, 2); assert.ok(layers.camera);
  assert.ok(layers.nodes.some((n) => n.z !== 0));
  assert.notDeepEqual(orbit.nodes.map((n) => [n.screenX, n.screenY]), layers.nodes.map((n) => [n.screenX, n.screenY]));
  assert.equal(JSON.stringify(m), before, 'view model is not mutated');
});

test('labels default off means zero fillText; labels on draws node/theme/root/layer/bottom text', () => {
  const m = model();
  for (const layout of ['orbit', 'layers']) {
    const ctx = makeCtx(); const r = drawStarMap(ctx, m, { ...opts, layout });
    assert.equal(r.textDraws, 0); assert.equal(ctx.fillTexts.length, 0); assert.equal(ctx.ops.some((o) => o.name === 'fillText'), false);
    const ctx2 = makeCtx(); const r2 = drawStarMap(ctx2, m, { ...opts, layout, labels: true });
    assert.ok(r2.textDraws > 0); assert.equal(ctx2.fillTexts.length, r2.textDraws); assert.ok(ctx2.fillTexts.includes('Engram'));
    for (const n of m.nodes) assert.ok(ctx2.fillTexts.includes(n.title));
    for (const t of m.themes) assert.ok(ctx2.fillTexts.includes(t.label));
  }
});

test('relations, layers, stardust, breathing and motion switches change the actual draw command stream', () => {
  const m = model();
  const draw = (extra, layout = 'orbit') => { const ctx = makeCtx(); drawStarMap(ctx, m, { ...opts, layout, ...extra }); return ctx.ops; };
  const base = draw({});
  assert.notDeepEqual(draw({ relations: false }), base);
  assert.ok(draw({ relations: true }).filter((o) => o.name === 'stroke').length > draw({ relations: false }).filter((o) => o.name === 'stroke').length);
  assert.ok(draw({ layers: true }).length > draw({ layers: false }).length);
  assert.equal(draw({ layers: false }, 'orbit').some((o) => o.name === 'ellipse'), false);
  assert.equal(draw({ layers: false }, 'layers').some((o) => o.fill === 'rgba(64, 96, 140, 0.12)'), false);
  assert.ok(draw({ stardust: true }).filter((o) => o.name === 'arc').length > draw({ stardust: false }).filter((o) => o.name === 'arc').length);
  const breathingOn = (() => { const ctx = makeCtx(); drawStarMap(ctx, m, { ...opts, motion: false, breathing: true, time: 2 }); return ctx.ops; })();
  const breathingOff = (() => { const ctx = makeCtx(); drawStarMap(ctx, m, { ...opts, motion: false, breathing: false, time: 2 }); return ctx.ops; })();
  assert.notDeepEqual(breathingOn, breathingOff);
  const frozen = (() => { const ctx = makeCtx(); drawStarMap(ctx, m, { ...opts, motion: false, breathing: false, time: 1 }); return ctx.ops; })();
  const frozen2 = (() => { const ctx = makeCtx(); drawStarMap(ctx, m, { ...opts, motion: false, breathing: false, time: 99 }); return ctx.ops; })();
  assert.deepEqual(frozen, frozen2, 'motion off + breathing off freezes polyhedron spin and camera');
  const moving = (() => { const ctx = makeCtx(); drawStarMap(ctx, m, { ...opts, motion: true, breathing: false, time: 1 }); return ctx.ops; })();
  const moving2 = (() => { const ctx = makeCtx(); drawStarMap(ctx, m, { ...opts, motion: true, breathing: false, time: 2 }); return ctx.ops; })();
  assert.notDeepEqual(moving, moving2);
});

test('empty model, selectedId highlight, unknown layout and invalid options fail explicitly', () => {
  const empty = { root: { id: 'engram-root', title: 'Engram', shape: 'icosahedron' }, themes: [], nodes: [], edges: [] };
  for (const layout of ['orbit', 'layers']) { const ctx = makeCtx(); const r = drawStarMap(ctx, empty, { ...opts, layout }); assert.equal(r.nodes, 0); assert.equal(r.textDraws, 0); }
  const m = model(); const plain = drawOps({ ...opts }); const selected = drawOps({ ...opts, selectedId: 'm1' });
  assert.notDeepEqual(plain, selected);
  assert.throws(() => buildStarMapScene(m, { ...opts, layout: 'flat' }), (e) => e instanceof StarMapRenderError && e.code === 'STAR_MAP_INVALID');
  assert.throws(() => buildStarMapScene(m, { ...opts, width: 100 }), (e) => e.code === 'STAR_MAP_INVALID');
  assert.throws(() => buildStarMapScene(m, { ...opts, time: NaN }), (e) => e.code === 'STAR_MAP_INVALID');
  assert.throws(() => buildStarMapScene(m, { ...opts, labels: 'yes' }), (e) => e.code === 'STAR_MAP_INVALID');
  assert.throws(() => buildStarMapScene(m, { ...opts, bogus: true }), (e) => e.code === 'STAR_MAP_INVALID');
  assert.throws(() => drawStarMap(null, m, opts), (e) => e.code === 'STAR_MAP_INVALID');
  function drawOps(o) { const ctx = makeCtx(); drawStarMap(ctx, m, o); return ctx.ops; }
});
