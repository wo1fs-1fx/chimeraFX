// The global Top group (docs/ENGINE.md, "Passes and Top"): a sixth stage that takes ANY tool,
// runs after every pass is composited, and is not faded by Strength — the composite is
// blended toward the original by the strength first (the flatten step), Top runs at 100%,
// and the encoder uses strength 1 (LS.look.encodeStrength).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine, makeScene, maxAbsDiff } from './_load.mjs';

const LS = loadEngine();
const K = LS.look;
const enc = (x) => LS.color.encode01(x);

const SPY = {};
if (!LS.getTool('__tGain')) {
  LS.registerTool({
    type: '__tGain', name: 'Top Gain', stages: ['subject', 'post'],
    params: [{ key: 'stops', type: 'number', min: -4, max: 4, default: 0 }],
    isIdentity: (p) => p.stops === 0,
    color: (p) => { const k = Math.pow(2, p.stops); return (c) => { c[0] *= k; c[1] *= k; c[2] *= k; }; },
  });
  // A color tool whose only home stage is Post (so moving it to Lens is refused).
  LS.registerTool({
    type: '__tCurve', name: 'Top Curve', stages: ['post'],
    params: [{ key: 'lift', type: 'number', min: 0, max: 0.5, default: 0 }],
    isIdentity: (p) => p.lift === 0,
    color: (p) => (c) => { for (let i = 0; i < 3; i++) { const d = LS.color.toDisplay(c[i]); c[i] = LS.color.toLinear(p.lift + (1 - p.lift) * Math.min(1, d) * Math.min(1, d)); } },
  });
  LS.registerTool({ // paints the first row black
    type: '__tRow0', name: 'Top Row Zero', stages: ['post'], params: [],
    spatial: (img) => { img.rgb.fill(0, 0, img.width * 3); },
  });
  LS.registerTool({ // counts its runs per tag; multiplies by `k`
    type: '__tSpy', name: 'Top Spy', stages: ['subject', 'lens', 'post'],
    params: [{ key: 'k', type: 'number', min: 0, max: 4, default: 1 }, { key: 'tag', type: 'number', min: 0, max: 1000, default: 0 }],
    isIdentity: (p) => p.k === 1,
    spatial: (img, p) => { SPY[p.tag] = (SPY[p.tag] || 0) + 1; for (let i = 0; i < img.rgb.length; i++) img.rgb[i] *= p.k; },
  });
}
const counts = () => ({ ...SPY });
const diff = (before) => { const now = counts(), d = {}; for (const k of Object.keys(now)) if (now[k] !== (before[k] || 0)) d[k] = now[k] - (before[k] || 0); return d; };

function scene(w = 64, h = 40) {
  const s = makeScene(LS, w, h);
  return { ...s, src: () => LS.image.fromInterleaved(s.data, s.width, s.height, { components: 4 }) };
}
const enc8 = (img, opts) => LS.image.toInterleaved(img, Object.assign({ components: 4, bitDepth: 8, dither: false }, opts));
function codeDiff(a, b, rows) { // { mean, max } over RGB, optionally only rows [y0, y1) of width w
  let s = 0, n = 0, m = 0;
  for (let i = 0; i < a.length; i++) {
    if (i % 4 === 3) continue;
    if (rows && (Math.floor(i / 4 / rows.w) < rows.y0 || Math.floor(i / 4 / rows.w) >= rows.y1)) continue;
    const d = Math.abs(a[i] - b[i]); s += d; n++; if (d > m) m = d;
  }
  return { mean: s / n, max: m };
}

test('six stages: Top is an `any` stage; def.stages stays the home stages; helpers answer where a tool may go', () => {
  assert.deepEqual(LS.STAGES.map((s) => s.id), ['subject', 'matte', 'lens', 'camera', 'post', 'top']);
  const top = LS.STAGES[5];
  assert.deepEqual([top.label, top.any, LS.STAGE_INDEX.top], ['Top', true, 5]);
  assert.equal(top.description, 'Above everything else: takes any tool and applies it last, on the finished look, at full strength.');
  assert.ok(LS.STAGES.slice(0, 5).every((s) => !s.any));
  assert.deepEqual([...LS.HOME_STAGES], ['subject', 'matte', 'lens', 'camera', 'post']);
  const curve = LS.getTool('__tCurve');
  assert.equal(LS.stageAllows(curve, 'post'), true);
  assert.equal(LS.stageAllows(curve, 'top'), true);
  assert.equal(LS.stageAllows(curve, 'lens'), false);
  assert.equal(LS.stageAllows(curve, 'nope'), false);
  assert.equal(LS.stageAllows(null, 'top'), false);
  assert.deepEqual(LS.allowedStages(curve), ['post', 'top']);
  assert.equal(LS.toolsForStage('top').length, LS.listTools().length, 'every tool may go in Top');
  assert.ok(LS.toolsForStage('lens').every((d) => d.stages.includes('lens')));
  for (const d of LS.listTools()) assert.ok(!d.stages.includes('top') && d.defaultStage !== 'top', `${d.type}: home stages only`);
  // registerTool never makes Top a home or default stage
  const a = LS.registerTool({ type: '__tNoStages', params: [], spatial: () => {} });
  assert.deepEqual(a.stages, LS.HOME_STAGES); assert.equal(a.defaultStage, 'subject');
  const b = LS.registerTool({ type: '__tOnlyTop', stages: ['top'], defaultStage: 'top', params: [], spatial: () => {} });
  assert.deepEqual(b.stages, LS.HOME_STAGES); assert.equal(b.defaultStage, 'subject');
  const c = LS.registerTool({ type: '__tTopPost', stages: ['top', 'post'], defaultStage: 'top', params: [], spatial: () => {} });
  assert.deepEqual(c.stages, ['post']); assert.equal(c.defaultStage, 'post');
});

test('Top takes any tool, sorts last, round-trips without warnings; stray Top tools are found and normalized', () => {
  const look = K.create('Top');
  const g = K.addTool(look, '__tGain', 'subject', { stops: 1 });
  K.addTool(look, '__tSpy', 'lens', { k: 2, tag: 900 });
  const c = K.addTool(look, '__tCurve', 'top', { lift: 0.1 });
  assert.equal(c.stage, 'top');
  assert.deepEqual(look.top.tools, [c]);
  assert.equal(K.createTool('__tCurve', 'top').stage, 'top');
  assert.equal(K.moveTool(look, c.id, 'lens'), false, 'Curve is a Post tool');
  assert.equal(K.moveTool(look, g.id, 'top', 0), true);
  assert.deepEqual(look.top.tools.map((t) => t.type), ['__tGain', '__tCurve']);
  K.addTool(look, '__tSpy', 'post', { k: 0.5, tag: 901 });
  assert.equal(K.orderedTools(look).at(-1).stage, 'top');
  assert.deepEqual(K.orderedTools(look).map((t) => t.stage), ['lens', 'post', 'top', 'top']);
  const json = K.stringify(look);
  const back = K.normalize(json);
  assert.deepEqual(back.warnings, []);
  assert.equal(K.stringify(back.look), json);
  // a version 1 chain with a stage 'top' tool, a Top group given as an array, tools in Top with other stages
  const n = K.normalize({ tools: [{ id: 'a', type: '__tGain', stage: 'subject', params: { stops: 1 } }, { id: 'b', type: '__tRow0', stage: 'top' }],
    top: [{ id: 'c', type: '__tCurve', stage: 'post', params: { lift: 0.2 } }] });
  assert.deepEqual(n.warnings, []);
  assert.deepEqual(n.look.passes[0].tools.map((t) => t.id), ['a']);
  assert.deepEqual(n.look.top.tools.map((t) => t.id + '@' + t.stage), ['c@top', 'b@top']);
  // a bare chain keeps Top tools inline; the engine still treats them as Top
  const chain = { strength: 0.5, tools: [] };
  K.addTool(chain, '__tGain', 'subject', { stops: 1 });
  K.addTool(chain, '__tRow0', 'top');
  assert.equal(chain.tools.at(-1).stage, 'top');
  assert.equal(K.hasActiveTop(chain), true);
  assert.deepEqual(LS.compileLook(chain, LS.makeContext(8, 8)).steps.map((s) => s.kind), ['color', 'flatten', 'spatial']);
});

test('hasActiveTop / encodeStrength', () => {
  const look = K.create('S'); look.strength = 0.4;
  K.addTool(look, '__tGain', 'subject', { stops: 1 });
  assert.equal(K.hasActiveTop(look), false);
  assert.equal(K.encodeStrength(look), 0.4, 'no Top: strength is applied when encoding, as before');
  const t = K.addTool(look, '__tGain', 'top', { stops: 0 });
  assert.equal(K.hasActiveTop(look), false, 'an identity tool does not count');
  t.params.stops = 1;
  assert.equal(K.hasActiveTop(look), true);
  assert.equal(K.encodeStrength(look), 1, 'Top active: the render already applied the strength');
  t.enabled = false;
  assert.equal(K.hasActiveTop(look), false);
  assert.equal(K.encodeStrength({ strength: 7 }), 1);
});

test('compileLook: a flatten step before Top (always, also at strength 1); nothing changes without active Top', () => {
  const look = K.create('F'); look.strength = 0.7;
  K.addTool(look, '__tGain', 'subject', { stops: 1 });
  const ctx = LS.makeContext(32, 20, {});
  const plain = LS.compileLook(look, ctx);
  const t = K.addTool(look, '__tGain', 'top', { stops: -1 });
  const p = LS.compileLook(look, ctx);
  assert.equal(p.kind, 'chain');
  assert.deepEqual(p.steps.map((s) => s.kind), ['color', 'flatten', 'color'], 'color tools never merge across the flatten');
  assert.equal(p.flattened, true);
  assert.deepEqual([p.steps[1].strength, p.steps[1].linear], [0.7, false]);
  assert.equal(p.steps[0].cumKey, plain.steps[0].cumKey, 'the steps below Top keep their keys');
  look.strength = 1;
  assert.equal(LS.compileLook(look, ctx).steps[1].kind, 'flatten', 'flatten runs at 100% too (keeps 100% -> 99% continuous)');
  assert.equal(LS.compileLook(look, LS.makeContext(32, 20, { hdr: true })).steps[1].linear, true, '32-bit: linear light');
  t.enabled = false;
  assert.deepEqual(LS.compileLook(look, ctx).steps.map((s) => s.cumKey), plain.steps.map((s) => s.cumKey));
  t.enabled = true;
  K.addPass(look, { opacity: 0.5, source: 'previous', tools: [K.createTool('__tGain', 'subject', { stops: 0.5 })] });
  const pp = LS.compileLook(look, ctx);
  assert.equal(pp.kind, 'passes');
  assert.deepEqual(pp.tail.steps.map((s) => s.kind), ['flatten', 'color']);
  assert.equal(pp.outKey, pp.tail.steps[1].cumKey);
});

test('a letterbox in Top stays black at 50% strength; in Post it would turn grey', { skip: !LS.getTool('letterbox') && 'letterbox not loaded' }, () => {
  const sc = scene(240, 160); // 1.5:1, so 2.39 bars sit top and bottom
  for (const passes of [1, 2]) {
    const look = K.create('Bars'); look.strength = 0.5;
    K.addTool(look, '__tGain', 'subject', { stops: 1 });
    if (passes === 2) K.addPass(look, { opacity: 0.5, blend: 'softLight', source: 'previous', tools: [K.createTool('__tGain', 'subject', { stops: -1 })] });
    K.addTool(look, 'letterbox', 'top', { aspect: '2.39' });
    const top = enc8(LS.render(sc.src(), look), { original: sc.data, strength: K.encodeStrength(look) });
    assert.deepEqual(Array.from(top.slice(0, 12)), [0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255], `${passes} pass(es): solid bars`);
    const asPost = K.clone(look);
    K.moveTool(asPost, asPost.top.tools[0].id, 'post');
    const grey = enc8(LS.render(sc.src(), asPost), { original: sc.data, strength: K.encodeStrength(asPost) });
    assert.ok(grey[0] > 20, `in Post the bars fade with strength (${grey[0]})`);
  }
});

test('Top runs after the strength blend at full strength; the rest matches the encode-time blend', () => {
  const sc = scene(64, 40);
  for (const twoPasses of [false, true]) {
    const look = K.create('After'); look.strength = 0.5;
    K.addTool(look, '__tGain', 'subject', { stops: 1 });
    if (twoPasses) K.addPass(look, { opacity: 0.4, blend: 'screen', tools: [K.createTool('__tGain', 'subject', { stops: -0.5 })] });
    const noTop = K.clone(look);
    K.addTool(look, '__tRow0', 'top');
    const out = enc8(LS.render(sc.src(), look), { original: sc.data, strength: K.encodeStrength(look) });
    const ref = enc8(LS.render(sc.src(), noTop), { original: sc.data, strength: K.encodeStrength(noTop) });
    for (let x = 0; x < 64; x++) for (let c = 0; c < 3; c++) assert.equal(out[x * 4 + c], 0, 'row 0 is painted at 100%');
    const d = codeDiff(out, ref, { w: 64, y0: 1, y1: 40 });
    assert.ok(d.max <= 1, `elsewhere identical to the encode-time strength (max ${d.max})`);
  }
});

test('strength 100% -> 99% is continuous with Top (the flatten clips at 100% too)', () => {
  const sc = scene(64, 40);
  const at = (s) => {
    const look = K.create('C'); look.strength = s;
    K.addTool(look, '__tGain', 'subject', { stops: 2 });
    K.addTool(look, '__tSpy', 'top', { k: 0.25, tag: 1 });
    return enc8(LS.render(sc.src(), look), { strength: K.encodeStrength(look) });
  };
  const d = codeDiff(at(1), at(0.99));
  assert.ok(d.mean < 1 && d.max <= 3, `mean ${d.mean.toFixed(2)}, max ${d.max}`);
});

test('Session: a strength change re-runs only flatten + Top (chain and passes); results equal fresh renders', () => {
  const sc = scene(64, 40);
  const fresh = (look) => LS.render(sc.src(), look, { quality: 'preview', lutSize: 41 });
  for (const multi of [false, true]) {
    const session = new LS.Session(sc.src());
    const look = K.create('Sess'); look.strength = 0.8;
    K.addTool(look, '__tSpy', 'subject', { k: 1.5, tag: 10 });
    if (multi) K.addPass(look, { opacity: 0.5, blend: 'overlay', source: 'previous', tools: [K.createTool('__tSpy', 'subject', { k: 0.7, tag: 11 })] });
    K.addTool(look, '__tSpy', 'top', { k: 0.9, tag: 19 });
    let c0 = counts();
    const r1 = session.render(look);
    assert.deepEqual(diff(c0), multi ? { 10: 1, 11: 1, 19: 1 } : { 10: 1, 19: 1 });
    assert.equal(maxAbsDiff(r1.rgb, fresh(look).rgb), 0);
    assert.equal(session.render(look), r1);
    for (const s of [0.6, 0.35, 1]) {
      c0 = counts();
      look.strength = s;
      const r = session.render(look);
      assert.deepEqual(diff(c0), { 19: 1 }, `strength ${s}: only Top re-ran`);
      assert.equal(maxAbsDiff(r.rgb, fresh(look).rgb), 0);
    }
  }
});

test('Session.renderBefore / renderUpTo on Top tools: composite, flattened by strength, then the Top tools before (or up to) it', () => {
  const sc = scene(48, 30);
  const session = new LS.Session(sc.src());
  const look = K.create('Cut'); look.strength = 0.6;
  K.addTool(look, '__tGain', 'subject', { stops: 1.2 });
  K.addPass(look, { opacity: 0.5, blend: 'multiply', source: 'original', tools: [K.createTool('__tGain', 'subject', { stops: -1 })] });
  const t1 = K.addTool(look, '__tSpy', 'top', { k: 0.5, tag: 31 });
  const t2 = K.addTool(look, '__tSpy', 'top', { k: 3, tag: 32 });
  session.render(look);
  const noTop = K.clone(look); noTop.top.tools = [];
  const composite = session.render(noTop);
  const flat = LS.image.flatten(composite.clone(), sc.src(), 0.6);
  const before1 = session.renderBefore(look, t1.id);
  assert.equal(maxAbsDiff(before1.rgb, flat.rgb), 0, 'before the first Top tool: the flattened composite');
  const before2 = session.renderBefore(look, t2.id);
  assert.equal(maxAbsDiff(before2.rgb, flat.rgb.map((v) => Math.fround(v * 0.5))), 0, 'then the Top tools before it');
  assert.equal(maxAbsDiff(session.renderUpTo(look, t1.id).rgb, before2.rgb), 0, 'renderUpTo includes the tool');
  assert.ok(session.slots.size >= 2);
});

test('.cube: Top color tools bake the strength (strengthBaked); spatial Top tools are listed as "Top: …"', () => {
  const look = K.create('Cube'); look.strength = 0.6;
  K.addTool(look, '__tGain', 'subject', { stops: 1 });
  assert.equal(LS.lookToCube(look, 9).strengthBaked, false);
  K.addTool(look, '__tCurve', 'top', { lift: 0.15 });
  K.addTool(look, '__tRow0', 'top');
  const { cube, skipped, strengthBaked } = LS.lookToCube(look, 33);
  assert.equal(strengthBaked, true);
  assert.deepEqual(skipped, ['Top: Top Row Zero']);
  const curve = (d) => 0.15 + 0.85 * Math.min(1, d) * Math.min(1, d);
  const out = [0, 0, 0];
  for (const x of [0, 0.1, 0.25, 0.4, 0.5, 0.63, 0.8, 0.95, 1]) {
    const main = Math.min(1, LS.color.toDisplay(LS.color.toLinear(x) * 2));
    const want = Math.min(1, curve(x + 0.6 * (main - x)));
    LS.lut.sampleCube(cube, x, x, x, out);
    assert.ok(Math.abs(out[0] - want) < 1 / 255, `x=${x}: ${out[0]} vs ${want}`);
  }
});

test('LS.image.flatten: display mode = the encode-time strength; s = 1 only clips; linear mode (32-bit); interleaved originals', () => {
  const sc = scene(40, 24);
  const src = sc.src();
  const img = src.clone();
  for (let i = 0; i < img.rgb.length; i++) img.rgb[i] = img.rgb[i] * 3 + (i % 5) * 0.01; // bright, some above 1
  // s = 1: display mode clips to [0, 1]; linear mode leaves values alone; the original is not needed
  const clipped = LS.image.flatten(img.clone(), null, 1);
  assert.ok(Math.max(...clipped.rgb) <= 1 + 1e-6 && Math.max(...img.rgb) > 1.5);
  assert.equal(maxAbsDiff(LS.image.flatten(img.clone(), null, 1, { linear: true }).rgb, img.rgb), 0);
  // display mode == toInterleaved's strength blend
  const flat = LS.image.flatten(img.clone(), src, 0.4);
  const d = codeDiff(enc8(flat), enc8(img, { original: sc.data, strength: 0.4 }));
  assert.ok(d.max <= 1, `max ${d.max}`);
  // interleaved originals give the same result as the decoded image
  const u16 = Uint16Array.from(sc.data, (v) => Math.round(v / 255 * 32768));
  const src16 = LS.image.fromInterleaved(u16, 40, 24, { components: 4, bitDepth: 16 });
  assert.ok(maxAbsDiff(LS.image.flatten(img.clone(), { data: sc.data, components: 4, bitDepth: 8 }, 0.4).rgb, flat.rgb) < 1e-6, '8-bit');
  assert.ok(maxAbsDiff(LS.image.flatten(img.clone(), { data: u16, components: 4, bitDepth: 16, maxValue: 32768 }, 0.4).rgb,
    LS.image.flatten(img.clone(), src16, 0.4).rgb) < 1e-6, '16-bit');
  // linear mode: v = o + (v - o) s, no clipping (Photoshop 32-bit documents)
  const f32 = Float32Array.from(sc.data, (v, i) => (i % 4 === 3 ? 1 : 2 * LS.color.toLinear(v / 255)));
  const src32 = LS.image.fromInterleaved(f32, 40, 24, { components: 4, bitDepth: 32, linear: true });
  const lin = LS.image.flatten(img.clone(), { data: f32, components: 4, bitDepth: 32, linear: true }, 0.25, { linear: true });
  let worst = 0;
  for (let i = 0; i < lin.rgb.length; i++) worst = Math.max(worst, Math.abs(lin.rgb[i] - (src32.rgb[i] + (img.rgb[i] - src32.rgb[i]) * 0.25)));
  assert.ok(worst < 1e-6);
  assert.ok(Math.max(...lin.rgb) > 1, 'keeps headroom');
  // bands == one call
  const banded = img.clone();
  LS.image.flatten(banded, src, 0.4, { rowStart: 0, rowEnd: 9 });
  LS.image.flatten(banded, src, 0.4, { rowStart: 9, rowEnd: 24 });
  assert.equal(maxAbsDiff(banded.rgb, flat.rgb), 0);
  assert.throws(() => LS.image.flatten(img.clone(), null, 0.5), /original/);
});

test('32-bit documents (opts.hdr): the strength blend before Top is linear and keeps values above 1', () => {
  const w = 16, h = 8, data = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { const v = i % 2 ? 1.8 : 0.2; data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 1; }
  const src = LS.image.fromInterleaved(data, w, h, { components: 4, bitDepth: 32, linear: true });
  const look = K.create('HDR'); look.strength = 0.5;
  K.addTool(look, '__tGain', 'subject', { stops: 1 });
  K.addTool(look, '__tSpy', 'top', { k: 0.5, tag: 41 });
  const out = LS.render(src, look, { hdr: true });
  const noTop = K.clone(look); noTop.top.tools = [];
  const main = LS.render(src, noTop, { hdr: true }); // the same steps below Top
  for (let i = 0; i < w * h * 3; i++) {
    const o = src.rgb[i], want = (o + (main.rgb[i] - o) * 0.5) * 0.5; // linear mix by strength, then Top
    assert.ok(Math.abs(out.rgb[i] - want) < 1e-6 * Math.max(1, want), `px ${i}: ${out.rgb[i]} vs ${want}`);
  }
  assert.ok(Math.max(...out.rgb) > 1.3);
});
