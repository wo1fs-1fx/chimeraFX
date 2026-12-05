// Look format v2: stacked passes (docs/ENGINE.md, "Passes and Top").
//  - the model: v1/v2 normalization, exact round trips, unique ids, pass and chain helpers
//  - compositing: 'original' vs 'previous', no-op passes, every blend mode, HDR, alpha
//  - the fast path: single-pass looks render exactly like version 1 (same steps and keys)
//  - Session slots, async renders (progress, cancel, opts.original), .cube export
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine, makeScene, maxAbsDiff } from './_load.mjs';

const LS = loadEngine();
const K = LS.look;
const enc = (x) => LS.color.encode01(x);

// Test tools (independent of the tool files, so CFX_ONLY runs work too).
const SPY = {}; // spatial runs per tag
if (!LS.getTool('__pGain')) {
  LS.registerTool({
    type: '__pGain', name: 'Pass Gain', stages: ['subject', 'post'],
    params: [{ key: 'stops', type: 'number', min: -4, max: 4, default: 0 }],
    isIdentity: (p) => p.stops === 0,
    color: (p) => { const k = Math.pow(2, p.stops); return (c) => { c[0] *= k; c[1] *= k; c[2] *= k; }; },
  });
  LS.registerTool({
    type: '__pTint', name: 'Pass Tint', stages: ['subject', 'post'],
    params: [{ key: 'r', type: 'number', min: 0, max: 4, default: 1 }, { key: 'b', type: 'number', min: 0, max: 4, default: 1 }],
    isIdentity: (p) => p.r === 1 && p.b === 1,
    color: (p) => (c) => { c[0] *= p.r; c[2] *= p.b; },
  });
  LS.registerTool({
    type: '__pBlur', name: 'Pass Blur', stages: ['lens', 'post'],
    params: [{ key: 'size', type: 'number', min: 0, max: 0.2, default: 0.02 }],
    isIdentity: (p) => p.size === 0,
    spatial: (img, p, ctx) => { const b = LS.blur.blurImage(img, p.size * ctx.unit); img.rgb = b.rgb; },
  });
  // Counts its runs per tag; multiplies by 2^gain.
  LS.registerTool({
    type: '__pSpy', name: 'Pass Spy', stages: ['subject', 'post'],
    params: [{ key: 'gain', type: 'number', min: -4, max: 4, default: 0 }, { key: 'tag', type: 'number', min: 0, max: 1000, default: 0 }],
    isIdentity: (p) => p.gain === 0,
    spatial: (img, p) => { SPY[p.tag] = (SPY[p.tag] || 0) + 1; const k = Math.pow(2, p.gain); for (let i = 0; i < img.rgb.length; i++) img.rgb[i] *= k; },
  });
}
const spyCounts = () => ({ ...SPY });

function scene(w = 64, h = 36) {
  const s = makeScene(LS, w, h);
  return { ...s, src: () => LS.image.fromInterleaved(s.data, s.width, s.height, { components: 4 }) };
}
/** A uniform RGBA8 image of display code `v`. */
function flat(w, h, v) {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255; }
  return LS.image.fromInterleaved(data, w, h, { components: 4 });
}
function mean(img) { let s = 0; for (const v of img.rgb) s += v; return s / img.rgb.length; }
/** look with passes built from specs: [{ opacity, blend, source, enabled, name, tools: [[type, stage, params]] }] */
function stack(specs, extra = {}) {
  const look = K.create(extra.name || 'Stack');
  if (extra.strength !== undefined) look.strength = extra.strength;
  specs.forEach((sp, i) => {
    const props = { name: sp.name || (i ? 'P' + i : 'Base'), opacity: sp.opacity, blend: sp.blend, source: sp.source, enabled: sp.enabled };
    const pass = i === 0 ? Object.assign(look.passes[0], K.createPass(Object.assign({ id: look.passes[0].id }, props))) : K.addPass(look, props);
    (sp.tools || []).forEach(([type, stage, params]) => K.addTool(look, type, stage, params, null, { passId: pass.id }));
  });
  (extra.top || []).forEach(([type, params]) => K.addTool(look, type, 'top', params));
  return look;
}

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------
test('create(): a v2 look with one Base pass and an empty Top group, fixed key order', () => {
  const look = K.create('New');
  assert.deepEqual(Object.keys(look), ['format', 'version', 'name', 'category', 'notes', 'strength', 'passes', 'top']);
  assert.equal(look.version, 2);
  assert.equal(look.passes.length, 1);
  assert.deepEqual(Object.keys(look.passes[0]), ['id', 'name', 'enabled', 'opacity', 'blend', 'source', 'tools']);
  assert.deepEqual({ ...look.passes[0], id: 'x' }, { id: 'x', name: 'Base', enabled: true, opacity: 1, blend: 'normal', source: 'original', tools: [] });
  assert.deepEqual(look.top, { tools: [] });
  assert.deepEqual([...K.BLENDS], ['normal', 'multiply', 'screen', 'overlay', 'softLight', 'luminosity', 'color']);
  assert.deepEqual([...K.SOURCES], ['original', 'previous']);
  assert.equal(K.BLEND_LABELS.softLight, 'Soft Light');
  assert.equal(K.MAX_PASSES, 32);
});

test('normalize: a v1 chain becomes one Base pass (deterministic), v2 round-trips to the same text', () => {
  const v1 = { format: 'chimerafx.look', version: 1, name: 'Old', notes: 'n', author: 'me', strength: 0.6,
    tools: [{ id: 't_1', type: '__pGain', stage: 'subject', params: { stops: 1 } }, { id: 't_2', type: '__pBlur', stage: 'lens' }] };
  const a = K.normalize(v1), b = K.normalize(JSON.stringify(v1));
  assert.deepEqual(a.warnings, []);
  assert.deepEqual(Object.keys(a.look), ['format', 'version', 'name', 'category', 'notes', 'author', 'strength', 'passes', 'top']);
  assert.equal(a.look.passes.length, 1);
  const p = a.look.passes[0];
  assert.deepEqual([p.name, p.enabled, p.opacity, p.blend, p.source], ['Base', true, 1, 'normal', 'original']);
  assert.deepEqual(p.tools.map((t) => t.id), ['t_1', 't_2']);
  assert.equal(K.stringify(a.look), K.stringify(b.look), 'the same v1 look always normalizes to the same v2 look (pass id included)');
  assert.equal('tools' in a.look, false);
  // v2 exact round trip, with several passes and Top
  const look = stack([
    { tools: [['__pGain', 'subject', { stops: 0.5 }]] },
    { opacity: 0.35, blend: 'softLight', source: 'previous', tools: [['__pBlur', 'lens', { size: 0.03 }], ['__pGain', 'post', { stops: -1 }]] },
    { opacity: 0.8, blend: 'luminosity', enabled: false, tools: [['__pTint', 'subject', { r: 1.2 }]] },
  ], { strength: 0.7, top: [['__pGain', { stops: 0.2 }]] });
  const json = K.stringify(look);
  const back = K.normalize(json);
  assert.deepEqual(back.warnings, []);
  assert.equal(K.stringify(back.look), json);
  assert.equal(K.stringify(K.normalize(K.stringify(back.look, false)).look), json, 'compact JSON too');
});

test('normalize: pass fields are validated, ids made unique across the look, 1..32 passes', () => {
  const { look, warnings } = K.normalize({
    name: 'V', strength: 2,
    passes: [
      { id: 'dup', name: 'A', opacity: 7, blend: 'hardLight', source: 'nowhere', tools: [{ id: 'dup', type: '__pGain', params: { stops: 1 } }] },
      { id: 'dup', opacity: 'x', blend: null, enabled: false, tools: [{ id: 't_x', type: '__pGain' }, { id: 't_x', type: '__pBlur', stage: 'post' }, { type: 'nope' }] },
      null,
    ],
  });
  assert.equal(look.strength, 1);
  assert.equal(look.passes.length, 2, 'garbage entries are skipped');
  const [a, b] = look.passes;
  assert.deepEqual([a.name, a.opacity, a.blend, a.source], ['A', 1, 'normal', 'original']);
  assert.deepEqual([b.name, b.opacity, b.blend, b.enabled], ['Pass 2', 1, 'normal', false]);
  assert.ok(warnings.some((w) => /A: blend mode "hardLight" is not supported, using Normal/.test(w)), warnings.join('; '));
  assert.ok(warnings.some((w) => /unknown tool "nope"/.test(w)));
  assert.ok(!warnings.some((w) => /Pass 2: blend/.test(w)), 'a missing blend mode is not a warning');
  const ids = [a.id, b.id, ...K.allTools(look).map((t) => t.id)];
  assert.equal(new Set(ids).size, ids.length, 'pass and tool ids are unique: ' + ids.join(','));
  assert.equal(a.id, 'dup', 'the first holder keeps its id');
  // empty -> one pass; more than 32 -> the bottom 32, with a warning
  assert.equal(K.normalize({ passes: [] }).look.passes.length, 1);
  assert.equal(K.normalize({}).look.passes[0].name, 'Base');
  const many = K.normalize({ passes: Array.from({ length: 40 }, (_, i) => ({ id: 'p' + i, name: 'N' + i })) });
  assert.equal(many.look.passes.length, 32);
  assert.equal(many.look.passes[31].name, 'N31');
  assert.ok(many.warnings.some((w) => /32 of 40 passes/.test(w)));
});

test('passesOf / chainOf / allTools / findPass / passOfTool / containerOf work on looks and bare chains', () => {
  const look = stack([{ tools: [['__pGain', 'subject', { stops: 1 }]] }, { tools: [['__pBlur', 'lens', {}]] }], { top: [['__pTint', { r: 2 }]] });
  const [p0, p1] = look.passes, g = p0.tools[0], bl = p1.tools[0], tt = look.top.tools[0];
  assert.equal(K.passesOf(look), look.passes);
  assert.equal(K.chainOf(look), p0);
  assert.deepEqual(K.allTools(look).map((t) => t.type), ['__pGain', '__pBlur', '__pTint']);
  assert.equal(K.findPass(look, p1.id), p1);
  assert.equal(K.passIndex(look, p1.id), 1);
  assert.equal(K.findTool(look, bl.id), bl);
  assert.equal(K.findTool(look, tt.id), tt);
  assert.equal(K.passOfTool(look, bl.id), p1);
  assert.equal(K.passOfTool(look, tt.id), null, 'Top tools belong to no pass');
  assert.equal(K.containerOf(look, tt.id), look.top);
  assert.equal(K.containerOf(look, g.id), p0);
  // A bare chain (a v1 look or a pass) is its own single pass.
  const v1 = { strength: 1, tools: [] };
  const t = K.addTool(v1, '__pGain', 'subject', { stops: 1 });
  assert.deepEqual(K.passesOf(v1), [v1]);
  assert.equal(K.chainOf(v1), v1);
  assert.equal(K.findTool(v1, t.id), t);
  assert.equal(K.duplicateTool(v1, t.id).stage, 'subject');
  assert.equal(v1.tools.length, 2);
  assert.equal(K.moveTool(v1, t.id, 'post', 0), true);
  assert.equal(K.removeTool(v1, t.id), true);
  assert.equal(v1.tools.length, 1);
  assert.equal(K.activeCount(v1), 1);
});

test('chain helpers target passes[0], opts.passId, or the Top group; tools move between a pass and Top', () => {
  const look = stack([{}, { name: 'Second' }]);
  const [p0, p1] = look.passes;
  const a = K.addTool(look, '__pGain', 'subject', { stops: 1 });
  assert.deepEqual(p0.tools, [a], 'default target: passes[0]');
  const b = K.addTool(look, '__pBlur', 'lens', {}, null, { passId: p1.id });
  assert.deepEqual(p1.tools, [b]);
  assert.throws(() => K.addTool(look, '__pGain', 'subject', {}, null, { passId: 'nope' }), /Unknown pass/);
  // a move to another home stage keeps the tool in its own pass
  assert.equal(K.moveTool(look, b.id, 'post', 0), true);
  assert.equal(K.passOfTool(look, b.id), p1);
  // into Top and back out (to passes[0] by default, or opts.passId)
  assert.equal(K.moveTool(look, b.id, 'top'), true);
  assert.deepEqual(look.top.tools, [b]);
  assert.equal(b.stage, 'top');
  assert.equal(p1.tools.length, 0);
  const copy = K.duplicateTool(look, b.id);
  assert.deepEqual(look.top.tools, [b, copy], 'a duplicated Top tool stays in Top, right after the original');
  assert.equal(K.moveTool(look, b.id, 'post'), true);
  assert.equal(K.passOfTool(look, b.id), p0, 'out of Top: passes[0] unless a pass is named');
  assert.equal(K.moveTool(look, copy.id, 'lens', null, { passId: p1.id }), true);
  assert.equal(K.passOfTool(look, copy.id), p1);
  assert.equal(K.moveTool(look, a.id, 'lens'), false, 'still only home stages (plus Top)');
  const d = K.duplicateTool(look, copy.id);
  assert.equal(K.passOfTool(look, d.id), p1, 'duplicates stay in their pass');
  assert.equal(K.removeTool(look, d.id), true);
  assert.equal(K.removeTool(look, d.id), false);
  // orderedTools(look) = the default chain view: passes[0], then Top
  K.addTool(look, '__pTint', 'top', { r: 2 });
  assert.deepEqual(K.orderedTools(look).map((t) => t.stage), ['subject', 'post', 'top']);
});

test('effectivePasses / isSimple / activeCount / describe', () => {
  const look = stack([
    { tools: [['__pGain', 'subject', { stops: 1 }], ['__pGain', 'post', { stops: 0 }]] },
    { opacity: 0.5, tools: [] },
    { enabled: false, tools: [['__pGain', 'subject', { stops: 1 }]] },
    { opacity: 0, tools: [['__pGain', 'subject', { stops: 1 }]] },
  ]);
  assert.deepEqual(K.effectivePasses(look).map((p) => p.name), ['Base']);
  assert.equal(K.isSimple(look), true);
  look.passes[0].opacity = 0.9;
  assert.equal(K.isSimple(look), false, 'one pass below 100% is not the plain chain');
  look.passes[0].opacity = 1;
  look.passes[0].blend = 'screen';
  assert.equal(K.isSimple(look), false);
  look.passes[0].blend = 'normal';
  K.addTool(look, '__pBlur', 'lens', {}, null, { passId: look.passes[1].id });
  assert.equal(K.isSimple(look), false);
  assert.equal(K.activeCount(look), 3, 'enabled passes only (opacity does not matter), identity tools ignored');
  K.addTool(look, '__pGain', 'top', { stops: 1 });
  K.addTool(look, '__pGain', 'top', { stops: 0 });
  assert.equal(K.activeCount(look), 4);
  assert.deepEqual(K.describe(look), { passes: 4, activePasses: 2, tools: 4, topTools: 1, strength: 1, text: '4 passes · 4 tools' });
  assert.equal(K.describe(K.create('x')).text, '0 tools');
});

test('pass helpers: add, add empty (+), remove (keeps one), move, duplicate (fresh ids), set, limit', () => {
  const look = stack([{ tools: [['__pGain', 'subject', { stops: 1 }]] }]);
  const base = look.passes[0];
  const top = K.addPass(look, { name: 'Top one' });
  assert.equal(look.passes[1], top, 'on top by default');
  const e = K.addEmptyPass(look, base.id);
  assert.deepEqual([e.name, e.opacity, e.blend, e.source, e.tools.length], ['Pass 3', 0.5, 'normal', 'previous', 0]);
  assert.equal(look.passes[1], e, 'directly above the given pass');
  assert.equal(K.nextPassName(look), 'Pass 4');
  e.name = 'Pass 9';
  assert.equal(K.nextPassName(look), 'Pass 10');
  assert.equal(K.movePass(look, e.id, 2), true);
  assert.deepEqual(look.passes.map((p) => p.name), ['Base', 'Top one', 'Pass 9']);
  assert.equal(K.movePass(look, e.id, 2), false, 'already there');
  assert.equal(K.movePass(look, e.id, -5), true);
  assert.equal(look.passes[0], e);
  const dup = K.duplicatePass(look, base.id);
  assert.equal(look.passes[K.passIndex(look, base.id) + 1], dup);
  assert.equal(dup.name, 'Base copy');
  assert.notEqual(dup.id, base.id);
  assert.notEqual(dup.tools[0].id, base.tools[0].id, 'tools get fresh ids');
  assert.deepEqual(dup.tools[0].params, base.tools[0].params);
  assert.equal(K.setPass(look, dup.id, { opacity: 3, blend: 'nope', source: 'previous', name: '  Renamed  ', enabled: false }), dup);
  assert.deepEqual([dup.opacity, dup.blend, dup.source, dup.name, dup.enabled], [1, 'normal', 'previous', 'Renamed', false]);
  K.setPass(look, dup.id, { opacity: 0.25, blend: 'overlay', name: '' });
  assert.deepEqual([dup.opacity, dup.blend, dup.name], [0.25, 'overlay', 'Renamed']);
  assert.equal(K.setPass(look, 'nope', { opacity: 1 }), null);
  // remove: never the last one
  while (look.passes.length > 1) assert.equal(K.removePass(look, look.passes[0].id), true);
  assert.equal(K.removePass(look, look.passes[0].id), false);
  // limit
  while (look.passes.length < K.MAX_PASSES) assert.ok(K.addPass(look, {}));
  assert.equal(K.addPass(look, {}), null);
  assert.equal(K.duplicatePass(look, look.passes[0].id), null);
  assert.equal(K.addEmptyPass(look), null);
});

test('passesFromLook / addLookAsPasses: the effective passes, re-weighted so the block adds 50% of the saved look; Top tools; names; fresh ids', () => {
  const near = (x, want, why) => assert.ok(Math.abs(x - want) < 1e-12, `${why}: ${x} vs ${want}`);
  // The user's workflow: New look (an empty Base), stack two looks at 50% from the original, Strength 60%, Save.
  const saved = stack([
    { name: 'Base' },
    { name: 'A', opacity: 0.5, source: 'original', tools: [['__pGain', 'subject', { stops: 1 }]] },
    { name: 'B', opacity: 0.5, source: 'original', tools: [['__pTint', 'post', { r: 1.6, b: 0.7 }]] },
  ], { name: 'My Stack', strength: 0.6 });
  const out = K.passesFromLook(saved);
  assert.deepEqual(out.map((p) => p.name), ['A · My Stack', 'B · My Stack'], 'the empty Base is not copied; names are "<pass> · <look>"');
  // w = [0.5 x (1 - 0.5), 0.5]; b_k = f*s*w_k / (1 - f*s*sum_{j>k} w_j) with f*s = 0.5 x 0.6.
  const fs = 0.5 * 0.6;
  near(out[1].opacity, fs * 0.5, 'top pass');
  near(out[0].opacity, (fs * 0.25) / (1 - fs * 0.5), 'bottom pass');
  near(out[0].opacity * (1 - out[1].opacity), fs * 0.25, 'each pass keeps f*s of its share');
  assert.deepEqual(out.map((p) => [p.source, p.blend, p.enabled]), [['original', 'normal', true], ['original', 'normal', true]]);
  assert.equal(saved.passes.length, 3, 'the saved look is not modified');
  // Rendered: the block over the original is the saved look at 50% (within 1 code value).
  const sc = scene(64, 36);
  const enc8 = (look) => LS.image.toInterleaved(LS.render(sc.src(), look), { components: 4, bitDepth: 8, dither: false, original: sc.data, strength: K.encodeStrength(look) });
  const alone = enc8(saved);
  const target = K.create('New');
  K.addPasses(target, out);
  const after = enc8(target);
  let worst = 0, moved = 0;
  for (let i = 0; i < after.length; i++) {
    if (i % 4 === 3) continue;
    worst = Math.max(worst, Math.abs(after[i] - (sc.data[i] + alone[i]) / 2));
    moved = Math.max(moved, Math.abs(alone[i] - sc.data[i]));
  }
  assert.ok(moved > 20, 'the saved look changes the image');
  assert.ok(worst <= 1, `stacked = lerp(original, saved, 0.5) within 1 code value (worst ${worst})`);

  // A single-pass look is unchanged: one pass named after the look at 0.5 x strength x its opacity,
  // reading the original, its Top tools folded in at their default stages (end of stage).
  const single = stack([{ name: 'Grade', opacity: 0.8, blend: 'screen', source: 'previous', tools: [['__pGain', 'subject', { stops: 1 }], ['__pBlur', 'lens', { size: 0.05 }]] }],
    { name: 'Saved', strength: 0.8, top: [['__pTint', { r: 1.5 }], ['__pBlur', { size: 0.01 }]] });
  const one = K.passesFromLook(single);
  assert.equal(one.length, 1);
  assert.deepEqual([one[0].name, one[0].source, one[0].blend], ['Saved', 'original', 'screen']);
  near(one[0].opacity, 0.5 * 0.8 * 0.8, 'one pass: f x s x a');
  assert.deepEqual(one[0].tools.map((t) => t.type + '@' + t.stage), ['__pGain@subject', '__pTint@subject', '__pBlur@lens', '__pBlur@lens']);
  assert.equal(one[0].tools[3].params.size, 0.01, 'appended after the pass\'s own lens tools');
  assert.equal(single.top.tools.length, 2, 'the saved look is not modified');
  // v1 input; a custom opacity.
  const v1 = K.passesFromLook({ name: 'Old', strength: 1, tools: [{ type: '__pGain', stage: 'subject', params: { stops: 1 } }] }, { opacity: 1 });
  assert.deepEqual([v1.length, v1[0].name, v1[0].opacity], [1, 'Old', 1]);

  // Several passes and Top tools: the Top tools get a pass of their own on top, at 50%, reading the passes below.
  const withTop = stack([
    { name: 'Grade', tools: [['__pGain', 'subject', { stops: 1 }], ['__pGain', 'post', { stops: -0.5 }]] },
    { name: 'Hidden', enabled: false, tools: [['__pGain', 'subject', { stops: 2 }]] },
    { name: 'Glow', opacity: 0.4, blend: 'screen', source: 'previous', tools: [['__pBlur', 'lens', { size: 0.05 }]] },
    { name: 'Off', opacity: 0, tools: [['__pGain', 'subject', { stops: 2 }]] },
    { name: 'Identity', tools: [['__pGain', 'subject', { stops: 0 }]] },
  ], { name: 'Saved', strength: 0.8, top: [['__pTint', { r: 1.5 }], ['__pBlur', { size: 0.01 }]] });
  const three = K.passesFromLook(withTop);
  assert.deepEqual(three.map((p) => p.name), ['Grade · Saved', 'Glow · Saved', 'Top · Saved'], 'hidden, 0% and identity-only passes are left out');
  assert.deepEqual(three.map((p) => [p.source, p.blend]), [['original', 'normal'], ['previous', 'screen'], ['previous', 'normal']]);
  near(three[1].opacity, 0.4 * 0.4, 'Glow: f*s*a');
  near(three[0].opacity, 0.4, 'Grade: f*s, all of it shows (Glow reads it and screens, it hides none of it)');
  assert.equal(three[2].opacity, 0.5, 'Top · Saved at f');
  assert.deepEqual(three[2].tools.map((t) => t.type + '@' + t.stage), ['__pTint@post', '__pBlur@post'], 'at their last home stage, in Top order');
  assert.ok(three.every((p) => p.tools.every((t) => t.stage !== 'top')));
  const ids = three.flatMap((p) => [p.id, ...p.tools.map((t) => t.id)]);
  const old = new Set([...withTop.passes.map((p) => p.id), ...K.allTools(withTop).map((t) => t.id)]);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => !old.has(id)), 'all ids are new');
  assert.deepEqual(three.map((p) => Object.keys(p)), three.map(() => ['id', 'name', 'enabled', 'opacity', 'blend', 'source', 'tools']));

  // Only Top tools: one pass named after the look, at f, reading the passes below.
  const topOnly = K.passesFromLook(stack([{ name: 'Base' }], { name: 'Bars', strength: 0.3, top: [['__pTint', { b: 1.4 }]] }));
  assert.deepEqual(topOnly.map((p) => [p.name, p.opacity, p.source, p.tools.length]), [['Bars', 0.5, 'previous', 1]]);
  // Nothing that changes the image: nothing to stack.
  assert.deepEqual(K.passesFromLook(stack([{ name: 'Base' }, { name: 'P1', tools: [['__pGain', 'subject', { stops: 0 }]] }], { top: [['__pGain', { stops: 0 }]] })), []);
  assert.deepEqual(K.passesFromLook(K.create('Empty')), []);

  // f*s = 1 and an opaque pass on top: the passes it covers add nothing and are left out (never 0/0).
  const covered = stack([
    { name: 'Under', opacity: 0.5, tools: [['__pGain', 'subject', { stops: 1 }]] },
    { name: 'Lid', opacity: 1, tools: [['__pTint', 'post', { r: 1.2 }]] },
  ], { name: 'Opaque', strength: 1 });
  const full = K.passesFromLook(covered, { opacity: 1 });
  assert.deepEqual(full.map((p) => [p.name, p.opacity, p.source]), [['Opaque', 1, 'original']]);
  const halfCovered = stack([
    { name: 'Under', tools: [['__pGain', 'subject', { stops: 1 }]] },
    { name: 'Mid', opacity: 0.5, tools: [['__pGain', 'subject', { stops: -1 }]] },
    { name: 'Lid', opacity: 1, source: 'original', tools: [['__pTint', 'post', { r: 1.2 }]] },
    { name: 'Veil', opacity: 0.25, tools: [['__pTint', 'post', { b: 1.2 }]] },
  ], { name: 'Covered', strength: 1 });
  for (const opacity of [1, 0.5, 0]) {
    const res = K.passesFromLook(halfCovered, { opacity });
    assert.deepEqual(res.map((p) => p.name), ['Lid · Covered', 'Veil · Covered'], 'opacity ' + opacity);
    assert.ok(res.every((p) => Number.isFinite(p.opacity) && p.opacity >= 0 && p.opacity <= 1), 'finite opacities in [0, 1] at ' + opacity);
    assert.equal(res[0].source, 'original', 'the bottom new pass reads the original');
  }
  assert.deepEqual(K.passesFromLook(halfCovered, { opacity: 1 }).map((p) => p.opacity), [1, 0.25], 'f*s = 1: the saved opacities');

  // Only a Normal pass that reads the original covers what is below it. A finishing pass at 100%
  // that reads the passes below (or one that blends in another mode) shows them: they are kept,
  // at f*s of their share, never dropped as "covered".
  const finished = stack([
    { name: 'Grade', tools: [['__pGain', 'subject', { stops: -0.5 }]] },
    { name: 'Finish', opacity: 1, source: 'previous', tools: [['__pTint', 'post', { r: 1.2, b: 0.9 }]] },
  ], { name: 'Finished', strength: 1 });
  const fin = K.passesFromLook(finished);
  assert.deepEqual(fin.map((p) => [p.name, p.source, p.blend]), [['Grade · Finished', 'original', 'normal'], ['Finish · Finished', 'previous', 'normal']]);
  near(fin[0].opacity, 0.5, 'Grade: all of it shows through Finish');
  near(fin[1].opacity, 0.5, 'Finish');
  const alone2 = enc8(finished);
  const target2 = K.create('New');
  K.addPasses(target2, fin);
  const after2 = enc8(target2);
  let sum2 = 0, n2 = 0, worst2 = 0, moved2 = 0;
  for (let i = 0; i < after2.length; i++) {
    if (i % 4 === 3) continue;
    const e = Math.abs(after2[i] - (sc.data[i] + alone2[i]) / 2);
    sum2 += e; n2++; worst2 = Math.max(worst2, e);
    moved2 = Math.max(moved2, Math.abs(alone2[i] - sc.data[i]));
  }
  assert.ok(moved2 > 20, 'the saved look changes the image');
  // (Without the Grade pass, as when it was taken for covered, the mean error is about 10 code values.)
  assert.ok(sum2 / n2 < 0.6 && worst2 <= 2, `close to lerp(original, saved, 0.5): mean ${(sum2 / n2).toFixed(2)}, worst ${worst2}`);
  for (const blend of ['screen', 'multiply', 'softLight']) {
    const res = K.passesFromLook(stack([
      { name: 'Grade', tools: [['__pGain', 'subject', { stops: 1 }]] },
      { name: 'Over', opacity: 1, blend, tools: [['__pTint', 'post', { r: 1.3 }]] },
    ], { name: 'Blend' }));
    assert.deepEqual(res.map((p) => [p.name, p.opacity, p.blend]), [['Grade · Blend', 0.5, 'normal'], ['Over · Blend', 0.5, blend]], blend + ' at 100% keeps the pass below');
  }

  // Dropping into a look at an index: ids unique in the look.
  const look = stack([{ tools: [['__pGain', 'subject', { stops: 0.2 }]] }, { name: 'Last' }]);
  const added = K.addLookAsPasses(look, withTop, 1);
  assert.deepEqual(look.passes.map((p) => p.name), ['Base', 'Grade · Saved', 'Glow · Saved', 'Top · Saved', 'Last']);
  assert.equal(added.length, 3);
  const all = [...look.passes.map((p) => p.id), ...K.allTools(look).map((t) => t.id)];
  assert.equal(new Set(all).size, all.length);
});

test('addLookAsPasses: all or nothing at MAX_PASSES; null when the block doesn\'t fit, [] when there is nothing to stack', () => {
  const saved = stack([
    { name: 'Grade', tools: [['__pGain', 'subject', { stops: 1 }]] },
    { name: 'Glow', opacity: 0.4, blend: 'screen', source: 'previous', tools: [['__pBlur', 'lens', { size: 0.05 }]] },
  ], { name: 'Saved', top: [['__pTint', { r: 1.5 }]] });
  assert.equal(K.passesFromLook(saved).length, 3, 'two passes and "Top · Saved"');
  const target = K.create('Target');
  while (target.passes.length < K.MAX_PASSES - 2) assert.ok(K.addPass(target, {}));
  const before = K.stringify(target);
  assert.equal(K.addLookAsPasses(target, saved), null, 'three passes in two free places: null');
  assert.equal(K.addLookAsPasses(target, saved, 0), null, 'at an index too');
  assert.equal(K.stringify(target), before, 'nothing was inserted (not even the two that would fit)');
  // Exactly enough room: every pass goes in, at the index, and the new passes come back.
  K.removePass(target, target.passes[1].id);
  const added = K.addLookAsPasses(target, saved, 1);
  assert.deepEqual(added.map((p) => p.name), ['Grade · Saved', 'Glow · Saved', 'Top · Saved']);
  assert.equal(target.passes.length, K.MAX_PASSES);
  assert.deepEqual(target.passes.slice(1, 4), added);
  // A full look: nothing to stack is still [] (nothing was asked for), anything else is null.
  assert.deepEqual(K.addLookAsPasses(target, K.create('Empty')), []);
  assert.equal(K.addLookAsPasses(target, stack([{ name: 'One', tools: [['__pGain', 'subject', { stops: 1 }]] }])), null);
  assert.equal(target.passes.length, K.MAX_PASSES);
  assert.deepEqual(K.addLookAsPasses(null, saved), [], 'not a look: nothing inserted, as before');
});

test('passesFromLook: stacked pass names fit in 60 characters, stay distinct and come back unchanged from normalize', () => {
  const L = 'Lumen 4417 Print Emulation with Warm Highlights, Teal Shadows, Soft Halation and Heavy 35mm Grain v3';
  assert.equal(L.length, 100);
  const gain = (stops) => [['__pGain', 'subject', { stops }]];
  /** The names of stacked passes, checked: at most 60 characters, distinct, kept by normalize (save, load, session restore). */
  function names(passes, why, { distinct = true } = {}) {
    const out = passes.map((p) => p.name);
    for (const n of out) assert.ok(n.length <= 60, `${why}: "${n}" has ${n.length} characters`);
    if (distinct) assert.equal(new Set(out).size, out.length, why + ': distinct names');
    const target = K.create('Target');
    K.addPasses(target, passes);
    assert.deepEqual(K.normalize(K.stringify(target)).look.passes.slice(1).map((p) => p.name), out, why + ': normalize keeps them');
    return out;
  }

  // Several passes and Top tools: the look part is cut first, ending with '…'; the pass part stays whole.
  const two = K.passesFromLook(stack([
    { name: 'Base' },
    { name: 'Tungsten Film', opacity: 0.5, tools: gain(1) },
    { name: 'Bleach LUT', opacity: 0.5, tools: gain(-1) },
  ], { name: L, top: [['__pTint', { r: 1.2 }]] }));
  assert.deepEqual(names(two, 'two passes and Top'), [
    'Tungsten Film · ' + L.slice(0, 43) + '…',
    'Bleach LUT · ' + L.slice(0, 46) + '…',
    'Top · ' + L.slice(0, 53) + '…',
  ]);
  assert.deepEqual(two.map((p) => p.name.length), [60, 60, 60]);

  // One pass, and a look with only Top tools: the look's name, cut to 59 characters and '…'.
  const one = K.passesFromLook(stack([{ name: 'Grade', tools: gain(1) }], { name: L }));
  assert.deepEqual(names(one, 'one pass'), [L.slice(0, 59) + '…']);
  assert.equal(one[0].name.length, 60);
  const topOnly = K.passesFromLook(stack([{ name: 'Base' }], { name: L, top: [['__pTint', { b: 1.3 }]] }));
  assert.deepEqual(names(topOnly, 'only Top tools'), [L.slice(0, 59) + '…']);
  // A cut never ends in a space before the '…' or in half a surrogate pair.
  const spaced = K.passesFromLook(stack([{ name: 'Grade', tools: gain(1) }], { name: 'x'.repeat(58) + ' tail and more' }));
  assert.deepEqual(names(spaced, 'cut at a space'), ['x'.repeat(58) + '…']);
  const emoji = K.passesFromLook(stack([{ name: 'Grade', tools: gain(1) }], { name: 'x'.repeat(58) + '\u{1F3AC}\u{1F3AC} more' }));
  assert.deepEqual(names(emoji, 'cut at an emoji'), ['x'.repeat(58) + '…']);

  // Long pass names: the look part keeps 12 characters, then the pass part is cut too ('…'). Two
  // names that only differ after the cut stay distinct (' 2'); names that fit are untouched.
  const take = 'Bleach bypass with heavy grain and halation, take';
  const long = K.passesFromLook(stack([
    { name: 'Base' },
    { name: take + ' one', opacity: 0.5, tools: gain(1) },
    { name: take + ' two', opacity: 0.5, tools: gain(-1) },
    { name: 'Glow', opacity: 0.5, tools: gain(0.5) },
  ], { name: 'Night Exterior Grade' }));
  assert.deepEqual(names(long, 'long pass names'), [
    take.slice(0, 44) + '… · Night Exter…',
    take.slice(0, 42) + '… 2 · Night Exter…',
    'Glow · Night Exterior Grade',
  ]);
  // A pass name stacked before is cut again: stacking never makes names longer than 60.
  const saved2 = K.create('Final');
  K.addPasses(saved2, two);
  const again = K.passesFromLook(saved2);
  assert.deepEqual(names(again, 'stacked twice'), [
    'Tungsten Film · ' + L.slice(0, 35) + '… · Final',
    'Bleach LUT · ' + L.slice(0, 38) + '… · Final',
    'Top · ' + L.slice(0, 45) + '… · Final',
  ]);
  // Passes that have the same name in the saved look keep it, as before.
  const same = K.passesFromLook(stack([
    { name: 'Grain', opacity: 0.5, tools: gain(1) },
    { name: 'Grain', opacity: 0.5, tools: gain(-1) },
  ], { name: L }));
  assert.deepEqual(names(same, 'same names', { distinct: false }), ['Grain · ' + L.slice(0, 51) + '…', 'Grain · ' + L.slice(0, 51) + '…']);
  // A saved pass named 'Top' and the look's Top tools stay two differently named passes.
  const topNamed = K.passesFromLook(stack([
    { name: 'Top', opacity: 0.5, tools: gain(1) },
    { name: 'Grade', opacity: 0.5, tools: gain(-1) },
  ], { name: 'Dusk', top: [['__pTint', { r: 1.2 }]] }));
  assert.deepEqual(names(topNamed, 'a pass named Top'), ['Top · Dusk', 'Grade · Dusk', 'Top 2 · Dusk']);
});

test('fingerprint: what renders (strength, passes, tools, Top) — not names or pass ids; v1 == its v2 form', () => {
  const v1 = { name: 'A', strength: 0.5, tools: [{ id: 't_1', type: '__pGain', stage: 'subject', params: { stops: 1 } }] };
  const v2 = K.normalize(v1).look;
  assert.equal(K.fingerprint(v1), K.fingerprint(v2));
  const renamed = K.clone(v2); renamed.name = 'B'; renamed.passes[0].id = 'p_other'; renamed.passes[0].name = 'X';
  assert.equal(K.fingerprint(renamed), K.fingerprint(v2));
  for (const change of [(l) => { l.strength = 0.6; }, (l) => { l.passes[0].opacity = 0.5; }, (l) => { l.passes[0].blend = 'screen'; },
    (l) => { l.passes[0].tools[0].params.stops = 2; }, (l) => { l.passes[0].tools[0].id = 't_2'; }, (l) => { K.addTool(l, '__pGain', 'top', { stops: 1 }); }]) {
    const l = K.clone(v2); change(l);
    assert.notEqual(K.fingerprint(l), K.fingerprint(v2));
  }
});

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
// The version 1 pipeline, re-implemented: steps, cumulative keys and execution.
function v1Reference(tools, ctx) {
  const key64 = (s) => LS.util.hashString(s).toString(36) + LS.util.hashString(s + '\u0001').toString(36);
  const steps = []; let group = null;
  for (const t of tools) {
    if (!t || t.enabled === false) continue;
    const def = LS.getTool(t.type); const params = LS.params.normalize(def, t.params);
    if (def.isIdentity && def.isIdentity(params)) continue;
    const tctx = Object.assign(Object.create(ctx), { seed: LS.noise.seedFrom(t.id || t.type), toolId: t.id, stage: t.stage });
    const tkey = t.type + ':' + key64(LS.util.stableStringify(params)) + ':' + tctx.seed;
    if (def.kind === 'color') { if (!group) { group = { kind: 'color', fns: [], keys: [] }; steps.push(group); } group.fns.push(def.color(params, tctx)); group.keys.push(tkey); }
    else { group = null; steps.push({ kind: 'spatial', def, params, ctx: tctx, key: tkey }); }
  }
  let cum = 'src:' + (ctx.cacheKeyBase || '') + ':' + ctx.width + 'x' + ctx.height + ':' + ctx.lutSize;
  for (const st of steps) { cum = key64(cum + '>' + (st.kind === 'color' ? 'C[' + st.keys.join('|') + ']' : 'S[' + st.key + ']')); st.cumKey = cum; }
  return {
    keys: steps.map((s) => s.cumKey),
    run(src) {
      const img = src.clone();
      for (const st of steps) {
        if (st.kind === 'color') LS.lut.apply(LS.lut.bake(st.fns, ctx.lutSize), img.rgb, 0, img.width * img.height);
        else st.def.spatial(img, st.params, st.ctx);
      }
      return img;
    },
  };
}

test('single-pass looks without Top render exactly like version 1: same steps, same cache keys, same pixels', async () => {
  const sc = scene(80, 45);
  const look = stack([{ tools: [['__pGain', 'subject', { stops: 0.4 }], ['__pBlur', 'lens', { size: 0.03 }], ['__pTint', 'post', { r: 1.2 }], ['__pGain', 'post', { stops: -0.2 }]] }]);
  // extra passes that do nothing keep the look simple
  K.addPass(look, { enabled: false, tools: [] });
  K.addTool(look, '__pGain', 'subject', { stops: 2 }, null, { passId: look.passes[1].id });
  K.addEmptyPass(look);
  assert.equal(K.isSimple(look), true);
  for (const opts of [{}, { quality: 'preview', lutSize: 41, cacheKeyBase: 'abc' }]) {
    const ctx = LS.makeContext(sc.width, sc.height, opts);
    const ref = v1Reference(K.orderedTools(look.passes[0]), ctx);
    const prog = LS.compileLook(look, ctx);
    assert.equal(prog.kind, 'chain');
    assert.equal(prog.flattened, false);
    assert.deepEqual(prog.steps.map((s) => s.cumKey), ref.keys, 'cache keys equal version 1');
    assert.deepEqual(LS.compile(look, ctx).steps.map((s) => s.cumKey), ref.keys, 'LS.compile(look) = its passes[0]');
    const expected = ref.run(sc.src());
    assert.equal(maxAbsDiff(LS.render(sc.src(), look, opts).rgb, expected.rgb), 0, 'LS.render');
    assert.equal(maxAbsDiff((await LS.renderAsync(sc.src(), look, { ...opts, bandPixels: 700, yieldFn: () => Promise.resolve() })).rgb, expected.rgb), 0, 'LS.renderAsync');
    // the same chain as a bare version 1 object
    const v1 = { strength: 1, tools: K.clone(look.passes[0]).tools };
    assert.deepEqual(LS.compileLook(v1, ctx).steps.map((s) => s.cumKey), ref.keys);
    assert.equal(maxAbsDiff(LS.render(sc.src(), v1, opts).rgb, expected.rgb), 0);
  }
  // Session: chain path, same keys in its cache, identical image object on a repeat
  const session = new LS.Session(sc.src());
  const ref = v1Reference(K.orderedTools(look.passes[0]), session.context());
  const r1 = session.render(look);
  assert.equal(session.render(look), r1);
  assert.equal(maxAbsDiff(r1.rgb, ref.run(sc.src()).rgb), 0);
  assert.ok(ref.keys.every((k) => session.cache.map.has(k)), 'the session cache holds the version 1 step keys');
  assert.equal(session.slots.size, 0, 'no pass slots for plain chains');
});

test("'original' vs 'previous': two +1-stop passes at 100% Normal give +1 vs +2 stops", () => {
  const src = flat(24, 16, 40); // linear ~0.021: x4 stays far below 1
  const look = stack([{ tools: [['__pGain', 'subject', { stops: 1 }]] }, { opacity: 1, source: 'original', tools: [['__pGain', 'subject', { stops: 1 }]] }]);
  const m0 = mean(src);
  const r1 = mean(LS.render(src, look)) / m0;
  look.passes[1].source = 'previous';
  const r2 = mean(LS.render(src, look)) / m0;
  assert.ok(Math.abs(r1 - 2) < 0.02, `original: x${r1.toFixed(4)}`);
  assert.ok(Math.abs(r2 - 4) < 0.04, `previous: x${r2.toFixed(4)}`);
  // the bottom effective pass always reads the original, whatever its source says
  look.passes[0].source = 'previous';
  assert.ok(Math.abs(mean(LS.render(src, look)) / m0 - 4) < 0.04);
});

test('disabled, empty, identity-only and 0% passes are no-ops (bit-identical)', () => {
  const sc = scene(48, 27);
  for (const opacity of [1, 0.5]) {
    const base = stack([{ opacity, tools: [['__pGain', 'subject', { stops: 0.5 }], ['__pBlur', 'lens', { size: 0.02 }]] }]);
    const look = K.clone(base);
    const add = (props, tools) => { const p = K.addPass(look, props); tools.forEach(([t, s, v]) => K.addTool(look, t, s, v, null, { passId: p.id })); };
    add({ enabled: false, opacity: 1 }, [['__pGain', 'subject', { stops: 3 }]]);
    add({ opacity: 0.5, source: 'previous' }, []);
    add({ opacity: 1, source: 'original' }, [['__pGain', 'subject', { stops: 0 }]]);
    add({ opacity: 0, blend: 'multiply' }, [['__pGain', 'subject', { stops: -3 }]]);
    K.passesOf(look)[1].tools.push({ id: 't_unknown', type: 'notATool', stage: 'subject', enabled: true, params: {} });
    assert.equal(maxAbsDiff(LS.render(sc.src(), look).rgb, LS.render(sc.src(), base).rgb), 0, `base pass at ${opacity}`);
  }
});

// Independent blend formulas (display values) for the known-value tests.
const REF = (() => {
  const lum = (c) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  const clip = (c) => {
    const L = lum(c), n = Math.min(...c), x = Math.max(...c);
    let o = c.slice();
    if (n < 0) o = o.map((v) => L + (v - L) * L / (L - n));
    if (x > 1) o = o.map((v) => L + (v - L) * (1 - L) / (x - L));
    return o;
  };
  const setLum = (c, l) => { const d = l - lum(c); return clip(c.map((v) => v + d)); };
  const sep = {
    normal: (b, t) => t,
    multiply: (b, t) => b * t,
    screen: (b, t) => 1 - (1 - b) * (1 - t),
    overlay: (b, t) => (b < 0.5 ? 2 * b * t : 1 - 2 * (1 - b) * (1 - t)),
    softLight: (b, t) => (t < 0.5 ? 2 * b * t + b * b * (1 - 2 * t) : 2 * b * (1 - t) + Math.sqrt(b) * (2 * t - 1)),
  };
  return (mode, b, t) => (sep[mode] ? b.map((v, i) => sep[mode](v, t[i])) : mode === 'luminosity' ? setLum(b, lum(t)) : setLum(t, lum(b)));
})();

test('blend modes: known values (Photoshop formulas; soft light = Photoshop, luminosity/color with PDF SetLum/ClipColor)', () => {
  const B = LS.blend;
  const close = (a, b, msg) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-12), `${msg}: ${a} vs ${b}`);
  const px = (mode, b, t, hdr) => B.pixel(mode, b, t, [0, 0, 0], hdr);
  close(px('normal', [0.25, 0.25, 0.25], [0.6, 0.6, 0.6]), [0.6, 0.6, 0.6], 'normal');
  close(px('multiply', [0.25, 0.5, 1], [0.6, 0.6, 0.6]), [0.15, 0.3, 0.6], 'multiply');
  close(px('screen', [0.25, 0.5, 1], [0.6, 0.6, 0.6]), [0.7, 0.8, 1], 'screen');
  close(px('overlay', [0.25, 0.75, 0.5], [0.6, 0.6, 0.6]), [0.3, 0.8, 0.6], 'overlay');
  close(px('softLight', [0.25, 0.25, 1], [0.6, 0.3, 0.9]), [0.3, 0.175, 1], 'soft light (Photoshop)');
  close(px('luminosity', [0.8, 0.2, 0.2], [0.5, 0.5, 0.5]), [0.92, 0.32, 0.32], 'luminosity');
  close(px('color', [0.5, 0.5, 0.5], [0.8, 0.2, 0.2]), [0.92, 0.32, 0.32], 'color');
  close(px('luminosity', [1, 0, 0], [1, 1, 1]), [1, 1, 1], 'ClipColor pulls channels above 1 in (SDR)');
  close(px('luminosity', [1, 0, 0], [1, 1, 1], true), [1.7, 0.7, 0.7], 'HDR: no upper clip');
  close(px('color', [0, 0, 0], [1, 0, 0]), [0, 0, 0], 'ClipColor lifts negatives');
  assert.equal(B.separable('screen', 1.5, 0.5, true), 1.5, 'HDR screen carries the base headroom');
  assert.equal(B.separable('overlay', 1.25, 0.5, true), 1.25);
  assert.equal(B.separable('softLight', 2, 1, true), 2);
  assert.equal(B.separable('multiply', 1.5, 0.5, true), 0.75);
  assert.equal(B.separable('normal', 1.5, 2, true), 2);
  for (const mode of K.BLENDS) for (const b of [0, 0.1, 0.5, 0.9, 1]) for (const t of [0, 0.3, 0.5, 0.7, 1]) {
    const got = px(mode, [b, 1 - b, 0.5], [t, 0.2, 1 - t]), want = REF(mode, [b, 1 - b, 0.5], [t, 0.2, 1 - t]);
    assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 1e-9), `${mode} b=${b} t=${t}: ${got} vs ${want}`);
  }
});

test('every blend mode composites a pass exactly as the formula says (image level, with opacity)', () => {
  const sc = scene(40, 24);
  const src = sc.src();
  for (const mode of K.BLENDS) {
    const look = stack([
      { tools: [['__pGain', 'subject', { stops: 0.5 }]] },
      { opacity: 0.6, blend: mode, source: 'original', tools: [['__pGain', 'subject', { stops: -0.7 }], ['__pTint', 'post', { r: 1.4, b: 0.7 }]] },
    ]);
    const out = LS.render(src, look);
    // Each pass's content, rendered alone (the same steps and LUTs as inside the stack).
    const bImg = LS.render(src, { tools: look.passes[0].tools }), tImg = LS.render(src, { tools: look.passes[1].tools });
    let worst = 0;
    for (let i = 0; i < src.width * src.height; i++) {
      const b = [0, 1, 2].map((c) => enc(bImg.rgb[i * 3 + c])), t = [0, 1, 2].map((c) => enc(tImg.rgb[i * 3 + c]));
      const r = REF(mode, b, t).map((v, c) => b[c] + 0.6 * (Math.min(1, Math.max(0, v)) - b[c]));
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(enc(out.rgb[i * 3 + c]) - r[c]));
    }
    assert.ok(worst < 1e-4, `${mode}: worst display error ${(worst * 255).toFixed(4)} code values`);
  }
});

test('a Normal pass at opacity a matches strength a; pass opacity then strength matches their product (within 1 code value)', () => {
  const sc = scene(64, 36);
  const src = sc.src();
  const solid = stack([{ tools: [['__pGain', 'subject', { stops: 1 }], ['__pBlur', 'lens', { size: 0.02 }]] }]);
  const full = LS.render(src, solid);
  const enc8 = (img, s) => LS.image.toInterleaved(img, { components: 4, bitDepth: 8, dither: false, original: s === undefined ? undefined : sc.data, strength: s });
  const worst = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) if (i % 4 !== 3) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
  for (const a of [0.25, 0.5, 0.8]) {
    const look = K.clone(solid); look.passes[0].opacity = a;
    assert.equal(LS.compileLook(look, LS.makeContext(8, 8)).kind, 'passes');
    const viaPass = enc8(LS.render(src, look));
    assert.ok(worst(viaPass, enc8(full, a)) <= 1, `opacity ${a}`);
    assert.ok(worst(enc8(LS.render(src, look), 0.6), enc8(full, a * 0.6)) <= 1, `opacity ${a} x strength 0.6`);
  }
});

test('HDR: values above 1 survive the composite only with opts.hdr; below 1 both agree', () => {
  const w = 16, h = 8, data = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { const v = i % 2 ? 2.0 : 0.3; data[i * 4] = v; data[i * 4 + 1] = v * 0.8; data[i * 4 + 2] = v * 0.6; data[i * 4 + 3] = 1; }
  const src = () => LS.image.fromInterleaved(data, w, h, { components: 4, bitDepth: 32, linear: true });
  const look = stack([
    { tools: [['__pGain', 'subject', { stops: 1 }]] },
    { opacity: 0.5, blend: 'normal', source: 'original', tools: [['__pGain', 'subject', { stops: -1 }]] },
    { opacity: 0.3, blend: 'screen', source: 'previous', tools: [['__pTint', 'subject', { r: 1.1 }]] },
  ]);
  const hdr = LS.render(src(), look, { hdr: true }), sdr = LS.render(src(), look);
  let maxHdr = 0, maxSdr = 0, darkDiff = 0;
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) {
    const a = hdr.rgb[i * 3 + c], b = sdr.rgb[i * 3 + c];
    maxHdr = Math.max(maxHdr, a); maxSdr = Math.max(maxSdr, b);
    if (i % 2 === 0) darkDiff = Math.max(darkDiff, Math.abs(enc(a) - enc(b)));
  }
  assert.ok(maxHdr > 1.5, `hdr keeps headroom (max ${maxHdr})`);
  assert.ok(maxSdr <= 1 + 1e-6, `sdr clamps (max ${maxSdr})`);
  assert.ok(darkDiff < 1e-4, `below 1 they agree (${darkDiff})`);
  // the HDR context is part of the cache keys
  const kH = LS.compileLook(look, LS.makeContext(w, h, { hdr: true })).outKey, kS = LS.compileLook(look, LS.makeContext(w, h)).outKey;
  assert.notEqual(kH, kS);
});

test('cut-out alpha is preserved through passes (sync, async, Session)', async () => {
  const sc = scene(40, 30);
  const data = sc.data.slice();
  for (let i = 0; i < 40 * 30; i++) data[i * 4 + 3] = (i % 7 === 0) ? 0 : (i % 3 === 0 ? 128 : 255);
  const src = () => LS.image.fromInterleaved(data, 40, 30, { components: 4 });
  const look = stack([
    { tools: [['__pGain', 'subject', { stops: 0.3 }]] },
    { opacity: 0.5, blend: 'softLight', source: 'previous', tools: [['__pBlur', 'lens', { size: 0.03 }]] },
    { opacity: 0.3, blend: 'screen', source: 'original', tools: [['__pGain', 'subject', { stops: -0.2 }]] },
  ]);
  const want = Array.from(src().alpha);
  assert.deepEqual(Array.from(LS.render(src(), look).alpha), want);
  assert.deepEqual(Array.from((await LS.renderAsync(src(), look, { yieldFn: () => Promise.resolve() })).alpha), want);
  assert.deepEqual(Array.from(new LS.Session(src()).render(look).alpha), want);
  const enc8 = LS.image.toInterleaved(LS.render(src(), look), { components: 4, bitDepth: 8 });
  for (let i = 0; i < 40 * 30; i++) assert.equal(enc8[i * 4 + 3], data[i * 4 + 3]);
});

test('preview proxy ≈ downscaled final render for a 3-pass look', () => {
  const big = makeScene(LS, 384, 216), small = makeScene(LS, 128, 72);
  const look = stack([
    { tools: [['__pGain', 'subject', { stops: 0.3 }], ['__pBlur', 'lens', { size: 0.02 }]] },
    { opacity: 0.5, blend: 'softLight', source: 'previous', tools: [['__pBlur', 'lens', { size: 0.06 }], ['__pGain', 'post', { stops: 0.5 }]] },
    { opacity: 0.4, blend: 'luminosity', source: 'original', tools: [['__pTint', 'subject', { r: 1.3, b: 0.8 }], ['__pBlur', 'lens', { size: 0.01 }]] },
  ]);
  const A = LS.render(LS.image.fromInterleaved(big.data, 384, 216), look);
  const Bp = LS.render(LS.image.fromInterleaved(small.data, 128, 72), look, { quality: 'preview', sourceWidth: 384, sourceHeight: 216 });
  const Ad = LS.image.resize(A, 128, 72);
  let err = 0;
  for (let i = 0; i < Bp.rgb.length; i++) err += Math.abs(enc(Ad.rgb[i]) - enc(Bp.rgb[i]));
  err /= Bp.rgb.length;
  assert.ok(err < 0.01, `mean display error ${(err * 255).toFixed(2)} code values`);
});

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------
test('Session: cached repeat, opacity/blend changes run no tools, edits re-run only what depends on them, = fresh render', () => {
  const sc = scene(64, 36);
  const session = new LS.Session(sc.src(), { maxImages: 6 });
  const fresh = (look) => LS.render(sc.src(), look, { quality: 'preview', lutSize: 41 });
  const look = stack([
    { tools: [['__pSpy', 'subject', { gain: 0.4, tag: 1 }]] },
    { opacity: 0.5, blend: 'softLight', source: 'original', tools: [['__pSpy', 'subject', { gain: -0.5, tag: 2 }], ['__pSpy', 'post', { gain: 0.1, tag: 22 }]] },
    { opacity: 0.4, blend: 'normal', source: 'original', tools: [['__pSpy', 'subject', { gain: 0.3, tag: 3 }]] },
  ]);
  const diff = (before) => { const now = spyCounts(); const d = {}; for (const k of Object.keys(now)) if (now[k] !== (before[k] || 0)) d[k] = now[k] - (before[k] || 0); return d; };
  let c0 = spyCounts();
  const r1 = session.render(look);
  assert.deepEqual(diff(c0), { 1: 1, 2: 1, 22: 1, 3: 1 });
  assert.equal(session.slots.size, 3);
  c0 = spyCounts();
  assert.equal(session.render(look), r1, 'identical look returns the cached image');
  assert.deepEqual(diff(c0), {});
  assert.equal(maxAbsDiff(r1.rgb, fresh(look).rgb), 0, 'cached composite equals a fresh render');
  // opacity and blend: no tool runs at all
  c0 = spyCounts();
  look.passes[1].opacity = 0.8; look.passes[1].blend = 'overlay'; look.passes[2].opacity = 0.25;
  const r2 = session.render(look);
  assert.deepEqual(diff(c0), {}, 'only re-composited');
  assert.equal(maxAbsDiff(r2.rgb, fresh(look).rgb), 0);
  // editing an 'original' pass re-runs that pass only
  c0 = spyCounts();
  look.passes[1].tools[0].params.gain = -0.6;
  const r3 = session.render(look);
  assert.deepEqual(diff(c0), { 2: 1, 22: 1 });
  assert.equal(maxAbsDiff(r3.rgb, fresh(look).rgb), 0);
  // ... and the focus pass keeps its steps: once it ran as the focus, a late edit resumes from the cache
  look.passes[1].tools[1].params.gain = 0.15;
  c0 = spyCounts();
  session.render(look, { focusPassId: look.passes[1].id });
  assert.deepEqual(diff(c0), { 2: 1, 22: 1 }, 'first run as the focus pass (fills the step cache)');
  c0 = spyCounts();
  look.passes[1].tools[1].params.gain = 0.2;
  const r4 = session.render(look, { focusPassId: look.passes[1].id });
  assert.deepEqual(diff(c0), { 22: 1 }, 'the focus pass resumes after its cached first step');
  assert.equal(maxAbsDiff(r4.rgb, fresh(look).rgb), 0);
  // a 'previous' pass above re-runs when anything below it changes
  look.passes[2].source = 'previous';
  session.render(look);
  c0 = spyCounts();
  look.passes[1].opacity = 0.3;
  const r5 = session.render(look);
  assert.deepEqual(diff(c0), { 3: 1 }, "only the 'previous' pass above re-runs");
  assert.equal(maxAbsDiff(r5.rgb, fresh(look).rgb), 0);
  // a 'previous' focus pass resumes too (its keys include the composite below)
  look.passes[2].tools.push(K.createTool('__pSpy', 'post', { gain: 0.1, tag: 33 }));
  session.render(look, { focusPassId: look.passes[2].id });
  c0 = spyCounts();
  look.passes[2].tools[1].params.gain = 0.15;
  const r6 = session.render(look, { focusPassId: look.passes[2].id });
  assert.deepEqual(diff(c0), { 33: 1 });
  assert.equal(maxAbsDiff(r6.rgb, fresh(look).rgb), 0);
  // removed passes lose their slot; the source change clears everything
  K.removePass(look, look.passes[1].id);
  session.render(look);
  assert.equal(session.slots.size, 2);
  session.setSource(sc.src());
  assert.equal(session.slots.size, 0);
  c0 = spyCounts();
  session.render(look);
  assert.deepEqual(diff(c0), { 1: 1, 3: 1, 33: 1 });
});

test('Session.renderBefore: the input a pass tool receives (exclusive cut); slots of the real passes are kept', () => {
  const sc = scene(48, 27);
  const session = new LS.Session(sc.src());
  const look = stack([
    { tools: [['__pGain', 'subject', { stops: 0.6 }], ['__pSpy', 'post', { gain: 0.2, tag: 51 }]] },
    { opacity: 0.5, blend: 'multiply', source: 'previous', tools: [['__pTint', 'subject', { r: 1.5 }], ['__pSpy', 'post', { gain: -0.3, tag: 52 }]] },
    { opacity: 0.7, blend: 'screen', source: 'original', tools: [['__pGain', 'subject', { stops: -1 }], ['__pSpy', 'post', { gain: 0.5, tag: 53 }]] },
  ]);
  session.render(look);
  const [p0, p1, p2] = look.passes;
  const preview = { quality: 'preview', lutSize: 41 };
  // pass 0 (bottom): its first tool on the original
  const a = session.renderBefore(look, p0.tools[1].id);
  const wantA = LS.render(sc.src(), { tools: [p0.tools[0]] }, preview);
  assert.equal(maxAbsDiff(a.rgb, wantA.rgb), 0);
  // 'original' pass above: the original, through the tools before
  const c = session.renderBefore(look, p2.tools[1].id);
  assert.equal(maxAbsDiff(c.rgb, LS.render(sc.src(), { tools: [p2.tools[0]] }, preview).rgb), 0);
  assert.equal(maxAbsDiff(session.renderBefore(look, p2.tools[0].id).rgb, sc.src().rgb), 0, 'first tool: the untouched original');
  // 'previous' pass: the composite below it (clipped to display range), through the tools before
  const b = session.renderBefore(look, p1.tools[1].id);
  const below = LS.render(sc.src(), { passes: [p0] }, preview);
  const tint = (v, ch) => (ch === 0 ? v * 1.5 : v);
  let worst = 0;
  for (let i = 0; i < b.rgb.length; i++) worst = Math.max(worst, Math.abs(enc(b.rgb[i]) - enc(tint(Math.min(1, below.rgb[i]), i % 3))));
  assert.ok(worst < 2e-3, `previous-pass input: ${(worst * 255).toFixed(3)} code values`);
  assert.equal(maxAbsDiff(session.renderBefore(look, 'nope').rgb, session.render(look).rgb), 0, 'unknown tool: the whole look');
  // the real slots survive and are reused
  const c0 = spyCounts();
  session.render(look);
  assert.deepEqual(spyCounts(), c0, 'no pass re-ran after the cuts');
});

// ---------------------------------------------------------------------------
// Async, progress, cancel, opts.original
// ---------------------------------------------------------------------------
test('renderAsync equals render for a multi-pass look; progress reaches 1; cancel works between passes', async () => {
  const sc = scene(64, 36);
  const look = stack([
    { tools: [['__pGain', 'subject', { stops: 0.4 }], ['__pBlur', 'lens', { size: 0.02 }]] },
    { opacity: 0.5, blend: 'softLight', source: 'previous', tools: [['__pSpy', 'subject', { gain: 0.3, tag: 71 }]] },
    { opacity: 0.4, blend: 'color', source: 'original', tools: [['__pSpy', 'subject', { gain: -0.4, tag: 72 }], ['__pTint', 'post', { b: 1.3 }]] },
  ], { strength: 0.7, top: [['__pBlur', { size: 0.01 }]] });
  const sync = LS.render(sc.src(), look);
  const fr = [], labels = [];
  const asyncImg = await LS.renderAsync(sc.src(), look, { onProgress: (f, l) => { fr.push(f); labels.push(l); }, bandPixels: 600, yieldFn: () => Promise.resolve() });
  assert.equal(maxAbsDiff(sync.rgb, asyncImg.rgb), 0);
  assert.equal(fr[fr.length - 1], 1);
  for (let i = 1; i < fr.length; i++) assert.ok(fr[i] >= fr[i - 1] - 1e-12, 'progress never goes back');
  for (const want of ['Pass 1/3 · Color', 'Pass 2/3 · Pass Spy', 'Pass 3/3 · Blending', 'Strength', 'Top · Pass Blur']) {
    assert.ok(labels.includes(want), `label "${want}" in ${[...new Set(labels)].join(' | ')}`);
  }
  // sync progress too
  const fs = [];
  LS.render(sc.src(), look, { onProgress: (f) => fs.push(f) });
  assert.equal(fs[fs.length - 1], 1);
  // cancel once pass 2 starts: pass 3 never runs
  let cancelled = false;
  const before = SPY[72] || 0;
  await assert.rejects(LS.renderAsync(sc.src(), look, {
    isCancelled: () => cancelled, yieldFn: () => Promise.resolve(),
    onProgress: (f, l) => { if (l.startsWith('Pass 2/3')) cancelled = true; },
  }), (e) => e.cancelled === true);
  assert.equal(SPY[72] || 0, before, 'the pass after the cancel did not run');
  await assert.rejects(LS.renderAsync(sc.src(), look, { isCancelled: () => true }), (e) => e.cancelled === true, 'rejects (never throws synchronously)');
});

test('opts.original (re-decoding the source) equals the clone path: 8-bit, 16-bit (32768), 32-bit linear; no full-size copies', async () => {
  const w = 48, h = 30, sc = makeScene(LS, w, h);
  const formats = [
    { bitDepth: 8, data: sc.data },
    { bitDepth: 16, data: Uint16Array.from(sc.data, (v, i) => (i % 4 === 3 ? 32768 : Math.round(v / 255 * 32768))) },
    { bitDepth: 32, linear: true, hdr: true, data: Float32Array.from(sc.data, (v, i) => (i % 4 === 3 ? 1 : 2.5 * LS.color.toLinear(v / 255))) },
  ];
  const look = stack([
    { tools: [['__pGain', 'subject', { stops: 0.5 }], ['__pBlur', 'lens', { size: 0.02 }]] },
    { opacity: 0.5, blend: 'overlay', source: 'original', tools: [['__pTint', 'subject', { r: 1.3 }]] },
    { opacity: 0.6, blend: 'normal', source: 'previous', tools: [['__pGain', 'subject', { stops: -0.4 }]] },
  ], { strength: 0.65, top: [['__pGain', { stops: 0.1 }]] });
  const proto = LS.Image.prototype, realClone = proto.clone;
  for (const f of formats) {
    const fmt = { components: 4, bitDepth: f.bitDepth, linear: !!f.linear };
    const src = () => LS.image.fromInterleaved(f.data, w, h, fmt);
    const opts = { hdr: !!f.hdr };
    const ref = LS.render(src(), look, opts); // clone path (src stays pristine)
    let clones = 0;
    proto.clone = function () { clones++; return realClone.call(this); };
    let a, b, s1, s2;
    try {
      s1 = src(); s2 = src();
      a = LS.render(s1, look, { ...opts, inPlace: true, original: { data: f.data, ...fmt } });
      b = await LS.renderAsync(s2, look, { ...opts, inPlace: true, original: f.data, originalFormat: fmt, yieldFn: () => Promise.resolve(), bandPixels: 300 });
    } finally { proto.clone = realClone; }
    assert.equal(clones, 0, `${f.bitDepth}-bit: an in-place render with opts.original copies no image`);
    assert.equal(a, s1); assert.equal(b, s2);
    assert.ok(maxAbsDiff(a.rgb, ref.rgb) < 1e-6, `${f.bitDepth}-bit sync: ${maxAbsDiff(a.rgb, ref.rgb)}`);
    assert.ok(maxAbsDiff(b.rgb, ref.rgb) < 1e-6, `${f.bitDepth}-bit async: ${maxAbsDiff(b.rgb, ref.rgb)}`);
    // without opts.original an in-place render still works (it keeps its own copy)
    const c = LS.render(src(), look, { ...opts, inPlace: true });
    assert.equal(maxAbsDiff(c.rgb, ref.rgb), 0);
    if (f.hdr) assert.ok(Math.max(...ref.rgb) > 1, '32-bit keeps headroom');
  }
});

// ---------------------------------------------------------------------------
// .cube
// ---------------------------------------------------------------------------
test('.cube of a multi-pass look: passes baked with sources, blends and opacities; spatial tools listed per pass', () => {
  const look = stack([
    { name: 'Base', tools: [['__pGain', 'subject', { stops: 0.5 }]] },
    { name: 'Warm', opacity: 0.5, blend: 'softLight', source: 'previous', tools: [['__pTint', 'subject', { r: 1.6, b: 0.6 }]] },
    { name: 'Glow', opacity: 0.6, blend: 'luminosity', source: 'original', tools: [['__pGain', 'subject', { stops: -0.6 }], ['__pBlur', 'lens', { size: 0.03 }]] },
  ]);
  const { cube, skipped, strengthBaked } = LS.lookToCube(look, 33);
  assert.deepEqual(skipped, ['Glow: Pass Blur']);
  assert.equal(strengthBaked, false);
  // the cube == the per-pixel composite (rendered without the spatial tool)
  const colorOnly = K.clone(look);
  K.removeTool(colorOnly, look.passes[2].tools.find((t) => t.type === '__pBlur').id);
  let seed = 7; const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const N = 400, data = new Uint8Array(N * 4);
  for (let i = 0; i < N * 4; i++) data[i] = i % 4 === 3 ? 255 : Math.floor(rnd() * 256);
  const out = LS.render(LS.image.fromInterleaved(data, N, 1, { components: 4 }), colorOnly);
  let worst = 0, sum = 0; const s = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    LS.lut.sampleCube(cube, data[i * 4] / 255, data[i * 4 + 1] / 255, data[i * 4 + 2] / 255, s);
    for (let c = 0; c < 3; c++) { const e = Math.abs(s[c] - enc(out.rgb[i * 3 + c])) * 255; worst = Math.max(worst, e); sum += e; }
  }
  assert.ok(worst < 2.5 && sum / (N * 3) < 0.6, `cube vs render: max ${worst.toFixed(2)}, mean ${(sum / N / 3).toFixed(3)} code values`);
  // a plain look bakes exactly as version 1 did
  const plain = stack([{ tools: [['__pGain', 'subject', { stops: 1 }], ['__pBlur', 'lens', {}], ['__pTint', 'post', { r: 1.2 }]] }]);
  const ctx = LS.makeContext(1000, 1000, { quality: 'final' });
  const fns = plain.passes[0].tools.filter((t) => t.type !== '__pBlur').map((t) => LS.getTool(t.type).color(LS.params.normalize(LS.getTool(t.type), t.params), Object.assign(Object.create(ctx), { seed: LS.noise.seedFrom(t.id) })));
  const res = LS.lookToCube(plain, 17);
  assert.deepEqual(res.skipped, ['Pass Blur']);
  assert.equal(maxAbsDiff(res.cube.data, LS.lut.bakeDisplayCube(fns, 17, plain.name).data), 0);
});
