// A look as separate layers (docs/ENGINE.md "Layers"): LS.look.layerPasses and
// LS.renderLayersAsync, which Photoshop's "Passes as separate layers" writes one layer each from.
//  - which passes get a layer (hidden and 0% ones too, empty ones not) and what each holds
//  - layered over the original with their opacities and blend modes they ARE the passes' composite
//  - a 'previous' pass starts from the effective passes below it; the Top layer is the whole look
//  - strength is in no pass layer; onLayer is awaited in order; cancel; in-place with opts.original
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine, makeScene, maxAbsDiff } from './_load.mjs';

const LS = loadEngine();
const K = LS.look, B = LS.blend;
const W = 96, H = 64;
const scene = makeScene(LS, W, H);
const source = () => LS.image.fromInterleaved(scene.data, W, H, { components: 4, bitDepth: 8 });

/** Base; Wash (60% Soft Light, the original); Off (turned off, the passes below); Empty; Grade (40% Luminosity, the passes below). */
function stack() {
  const look = K.create('Layers');
  K.addTool(look, 'exposure', 'subject', { stops: 0.5 });
  const wash = K.addPass(look, { name: 'Wash', opacity: 0.6, blend: 'softLight', source: 'original' });
  K.addTool(look, 'contrast', 'subject', { amount: 0.5 }, null, { passId: wash.id });
  const off = K.addPass(look, { name: 'Off', enabled: false, source: 'previous' });
  K.addTool(look, 'exposure', 'subject', { stops: -2 }, null, { passId: off.id });
  K.addPass(look, { name: 'Empty' });
  const grade = K.addPass(look, { name: 'Grade', opacity: 0.4, blend: 'luminosity', source: 'previous' });
  K.addTool(look, 'saturation', 'post', { saturation: 1.8 }, null, { passId: grade.id });
  look.strength = 0.7;
  return look;
}

/** Renders `look` as layers; each layer's image is copied (the work image is reused). */
async function layersOf(look, opts) {
  const layers = [];
  const res = await LS.renderLayersAsync(source(), look, Object.assign({
    quality: 'final',
    onLayer: (L) => { layers.push(Object.assign({}, L, { image: L.image.clone() })); }
  }, opts));
  return { layers, res };
}
const rgbDiff = (a, b) => maxAbsDiff(a.rgb, b.rgb);
const encoded = (img) => LS.image.toRGBA8(img, { dither: false });

test('layerPasses: every pass with an active tool, hidden and 0% ones too; empty and identity-only passes get none', () => {
  const look = stack();
  K.addTool(look, 'exposure', 'subject', { stops: 0 }, null, { passId: look.passes[3].id }); // an identity tool in Empty
  K.setPass(look, look.passes[1].id, { opacity: 0 });
  assert.deepEqual(K.layerPasses(look).map((p) => p.name), ['Base', 'Wash', 'Off', 'Grade']);
  assert.deepEqual(K.effectivePasses(look).map((p) => p.name), ['Base', 'Grade'], 'the composite counts the enabled, non-0% ones');
  assert.deepEqual(K.layerPasses({ tools: [{ id: 't', type: 'exposure', stage: 'subject', params: { stops: 1 } }] }).length, 1, 'a version 1 chain is one pass');
  assert.deepEqual(K.layerPasses(null), []);
});

test('renderLayersAsync: one layer per pass, bottom to top, that composite over the original exactly to the passes', async () => {
  const look = stack();
  const { layers, res } = await layersOf(look);
  assert.deepEqual(res, { passes: 4, top: false, strength: 0.7 });
  assert.deepEqual(layers.map((L) => [L.kind, L.index, L.count, L.name, L.blend, L.opacity, L.visible, L.effective, L.input]), [
    ['pass', 0, 4, 'Base', 'normal', 1, true, true, 'original'],
    ['pass', 1, 4, 'Wash', 'softLight', 0.6, true, true, 'original'],
    ['pass', 2, 4, 'Off', 'normal', 1, false, false, 'previous'],
    ['pass', 3, 4, 'Grade', 'luminosity', 0.4, true, true, 'previous']
  ]);
  assert.deepEqual(layers.map((L) => L.id), [0, 1, 2, 4].map((i) => look.passes[i].id));
  assert.ok(layers.every((L) => L.pass === look.passes.find((p) => p.id === L.id)));

  // Layered over the original like Photoshop's 8/16-bit layers (the visible ones, with their
  // opacities and blend modes), they give LS.render's composite, bit for bit.
  const acc = B.encodeImage(source(), null, false);
  for (const L of layers) if (L.visible && L.opacity > 0) B.layer(acc, null, L.image, null, L.blend, L.opacity, 0, W * H, false);
  const composite = B.decodeImage(acc, null, W, H, false);
  assert.equal(rgbDiff(composite, LS.render(source(), look, { quality: 'final' })), 0);
  // Strength is in no layer: it fades the whole stack (Photoshop: the group's opacity).
  const faint = K.clone(look);
  faint.strength = 0.2;
  const again = await layersOf(faint);
  again.layers.forEach((L, i) => assert.equal(rgbDiff(L.image, layers[i].image), 0, L.name + ' is the same at any strength'));
});

test('renderLayersAsync: a pass on the passes below starts from the effective ones only; one on the original from the original', async () => {
  const look = stack();
  const { layers } = await layersOf(look);
  const [base, wash, off, grade] = layers;
  // Base and Wash: their tools on the original.
  const solo = (name) => { const c = K.clone(look); c.passes = [Object.assign(c.passes.find((p) => p.name === name), { opacity: 1, blend: 'normal', enabled: true })]; return c; };
  assert.equal(rgbDiff(base.image, LS.render(source(), solo('Base'), { quality: 'final' })), 0);
  assert.equal(rgbDiff(wash.image, LS.render(source(), solo('Wash'), { quality: 'final' })), 0);
  // Grade: on Base + Wash (Off is turned off), as the engine renders it at 100% Normal there.
  const upTo = (name, extra) => {
    const c = K.clone(look);
    const i = c.passes.findIndex((p) => p.name === name);
    c.passes = c.passes.slice(0, i).concat(extra || []).concat([Object.assign(c.passes[i], { opacity: 1, blend: 'normal', enabled: true })]);
    return c;
  };
  // (within 1 code value: that render goes through the engine's composite once more)
  assert.ok(maxAbsDiff(encoded(grade.image), encoded(LS.render(source(), upTo('Grade'), { quality: 'final' }))) <= 1, 'Grade: from Base and Wash');
  // Off (hidden) starts from the passes below it too, and Grade never sees it.
  assert.ok(maxAbsDiff(encoded(off.image), encoded(LS.render(source(), upTo('Off'), { quality: 'final' }))) <= 1, 'Off: from Base and Wash');
  const offOn = K.clone(look);
  offOn.passes[2].enabled = true;
  const withOff = await layersOf(offOn);
  assert.ok(rgbDiff(withOff.layers[3].image, grade.image) > 0.01, 'turning Off on changes what Grade starts from');
  assert.equal(rgbDiff(withOff.layers[2].image, off.image), 0, 'and not Off\'s own layer');
});

test('renderLayersAsync: tools in Top make a last layer, the whole look (passes faded by the strength, then Top), as LS.render gives it', async () => {
  const look = stack();
  K.addTool(look, 'letterbox', 'top', { aspect: '2.39' });
  const { layers, res } = await layersOf(look);
  assert.deepEqual(res, { passes: 4, top: true, strength: 0.7 });
  const top = layers.at(-1);
  assert.deepEqual([top.kind, top.index, top.count, top.name, top.blend, top.opacity, top.visible, top.id, top.pass], ['top', 4, 5, 'Top', 'normal', 1, true, null, null]);
  assert.equal(rgbDiff(top.image, LS.render(source(), look, { quality: 'final' })), 0);
  // At another strength only the Top layer changes.
  const half = K.clone(look);
  half.strength = 0.3;
  const other = await layersOf(half);
  assert.equal(rgbDiff(other.layers[3].image, layers[3].image), 0);
  assert.ok(rgbDiff(other.layers[4].image, top.image) > 0.01);
  // A look with only Top tools: just the Top layer.
  const only = K.create('Only Top');
  K.addTool(only, 'letterbox', 'top', {});
  const t = await layersOf(only);
  assert.deepEqual(t.layers.map((L) => L.kind), ['top']);
  assert.deepEqual(t.res, { passes: 0, top: true, strength: 1 });
  assert.deepEqual((await layersOf(K.create('Empty'))).layers, [], 'an empty look: no layers');
});

test('renderLayersAsync: onLayer is awaited before the next layer renders; in place with opts.original it gives the same layers; cancel rejects', async () => {
  const look = stack();
  K.addTool(look, 'letterbox', 'top', {});
  const ref = await layersOf(look);
  // In place, with the interleaved source as the original (how the plugin renders), and a slow host.
  const order = [];
  let busy = false, work = null;
  const src = source();
  await LS.renderLayersAsync(src, look, {
    quality: 'final', inPlace: true, original: { data: scene.data, components: 4, bitDepth: 8 },
    onLayer: (L) => {
      assert.equal(busy, false, 'never called while the previous layer is still being written');
      if (work) assert.equal(L.image, work, 'the work image is reused');
      work = L.image;
      busy = true;
      order.push(L.name);
      // (the flatten step reads the interleaved original's codes: within 1e-6, docs/ENGINE.md)
      assert.ok(rgbDiff(L.image, ref.layers[order.length - 1].image) <= 1e-6, L.name + ': the same pixels');
      return new Promise((r) => setTimeout(() => { busy = false; r(); }, 5));
    }
  });
  assert.deepEqual(order, ['Base', 'Wash', 'Off', 'Grade', 'Top']);
  assert.equal(work, src, 'rendered in the source image itself');
  // Cancelled after the first layer: rejects with .cancelled, no more layers.
  let n = 0, cancelled = false;
  await assert.rejects(LS.renderLayersAsync(source(), look, {
    quality: 'final', isCancelled: () => cancelled,
    onLayer: () => { n++; cancelled = true; }
  }), (e) => e.cancelled === true);
  assert.equal(n, 1);
  // Progress ends at 1, with layer labels on the way.
  const labels = [];
  let last = 0;
  await LS.renderLayersAsync(source(), look, { quality: 'final', onProgress: (f, label) => { assert.ok(f >= last - 1e-9); last = f; labels.push(label); } });
  assert.equal(last, 1);
  assert.ok(labels.some((l) => /^Layer 4\/5 · /.test(l)) && labels.some((l) => /^Top · /.test(l)), labels.join(', '));
});
