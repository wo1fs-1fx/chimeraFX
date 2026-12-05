// Behavioural tests for the Film tools (engine/src/tools/30-film.js):
// filmStock, filmPrint, bleachBypass, lut, grain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine, makeScene, meanDisplayDiff } from './_load.mjs';

const LS = loadEngine();
const C = LS.color;
const CTX = LS.makeContext(1000, 750);

const STOCKS = ['neutral', 'tungsten500', 'daylight50', 'portrait400', 'slide100', 'cineTeal', 'crossProcess', 'vintage70s'];
const PRINTS = ['standard', 'warm', 'cool', 'highContrast', 'lowContrast', 'bleach'];

function def(type) { const d = LS.getTool(type); assert.ok(d, `${type} is registered`); return d; }
function colorFn(type, params) {
  const d = def(type);
  return d.color(LS.params.normalize(d, params || {}), Object.assign(Object.create(CTX), { seed: 1 }));
}
/** Runs a color fn on a DISPLAY triplet and returns the DISPLAY result. */
function onDisp(fn, disp) { const c = disp.map((v) => C.toLinear(v)); fn(c); return c.map((v) => C.toDisplay(v)); }
const grey = (fn, v) => onDisp(fn, [v, v, v]);
const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const spread = (c) => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
function sceneImage(w = 192, h = 108) { const s = makeScene(LS, w, h); return LS.image.fromInterleaved(s.data, s.width, s.height, { components: 4 }); }
function renderTool(img, type, params, opts) {
  const look = LS.look.create('t');
  const t = LS.look.addTool(look, type, undefined, params || {});
  t.id = 'fixed-' + type;
  return LS.render(img, look, opts);
}
function paramSpec(d, key) { const s = d.params.find((p) => p.key === key); assert.ok(s, `${d.type}.${key} exists`); return s; }
function checkNumber(d, key, min, max, dflt) {
  const s = paramSpec(d, key);
  assert.equal(s.type, 'number', `${d.type}.${key} type`);
  assert.deepEqual([s.min, s.max, s.default], [min, max, dflt], `${d.type}.${key} range/default`);
}

// ---------------------------------------------------------------------------
test('film tools match the catalog spec (kind, stages, params, ranges, defaults)', () => {
  const fs = def('filmStock');
  assert.equal(fs.kind, 'color'); assert.deepEqual(fs.stages, ['camera']); assert.equal(fs.group, 'Film');
  assert.deepEqual(fs.params.map((p) => p.key), ['stock', 'strength', 'exposure']);
  assert.deepEqual(paramSpec(fs, 'stock').options.map((o) => o.value), STOCKS);
  assert.deepEqual(paramSpec(fs, 'stock').options.map((o) => o.label),
    ['Neutral Negative', 'Tungsten 500T', 'Fine Daylight 50D', 'Warm Portrait 400', 'Slide Reversal 100', 'Cine Teal', 'Cross Process', "Faded '70s"]);
  assert.equal(paramSpec(fs, 'stock').default, 'neutral');
  checkNumber(fs, 'strength', 0, 1, 1); checkNumber(fs, 'exposure', -2, 2, 0);

  const fp = def('filmPrint');
  assert.equal(fp.kind, 'color'); assert.deepEqual(fp.stages, ['post']);
  assert.deepEqual(fp.params.map((p) => p.key), ['print', 'strength', 'exposure']);
  assert.deepEqual(paramSpec(fp, 'print').options.map((o) => o.value), PRINTS);
  assert.equal(paramSpec(fp, 'print').default, 'standard');
  checkNumber(fp, 'strength', 0, 1, 1); checkNumber(fp, 'exposure', -1, 1, 0);

  const bb = def('bleachBypass');
  assert.equal(bb.kind, 'color'); assert.deepEqual(bb.stages, ['camera', 'post']);
  checkNumber(bb, 'amount', 0, 1, 0.6); checkNumber(bb, 'contrast', 0, 1, 0.5); checkNumber(bb, 'desaturation', 0, 1, 0.5);

  const lt = def('lut');
  assert.equal(lt.kind, 'color'); assert.deepEqual(lt.stages, ['post', 'camera', 'subject']);
  assert.equal(paramSpec(lt, 'lut').type, 'lut'); assert.equal(LS.params.defaults(lt).lut, null);
  checkNumber(lt, 'strength', 0, 1, 1);
  assert.equal(paramSpec(lt, 'name').type, 'text'); assert.equal(LS.params.defaults(lt).name, '');

  const gr = def('grain');
  assert.equal(gr.kind, 'spatial'); assert.deepEqual(gr.stages, ['camera', 'post']);
  checkNumber(gr, 'amount', 0, 1, 0.25); checkNumber(gr, 'size', 0.5, 6, 1.5); checkNumber(gr, 'color', 0, 1, 0.15);
  assert.deepEqual(paramSpec(gr, 'response').options.map((o) => o.value), ['film', 'flat', 'shadows', 'highlights']);
  assert.equal(paramSpec(gr, 'response').default, 'film');

  for (const d of [fs, fp, bb, lt, gr]) {
    assert.ok(['film', 'print', 'bleach', 'lut', 'grain'].includes(d.icon), `${d.type} icon`);
    for (const s of d.params) if (s.type === 'number' && s.min === 0 && s.max === 1) assert.equal(s.display, 'percent', `${d.type}.${s.key} shows percent`);
    assert.equal(typeof d.summary(LS.params.defaults(d)), 'string');
  }
});

// ---------------------------------------------------------------------------
// filmStock
// ---------------------------------------------------------------------------
test('filmStock: strength 0 is identity', () => {
  const d = def('filmStock');
  assert.ok(d.isIdentity(LS.params.normalize(d, { strength: 0, stock: 'slide100' })));
  assert.ok(!d.isIdentity(LS.params.defaults(d)));
  const fn = colorFn('filmStock', { stock: 'crossProcess', strength: 0, exposure: 1.3 });
  for (const v of [[0.1, 0.5, 0.9], [0, 0, 0], [0.46, 0.46, 0.46]]) {
    const out = onDisp(fn, v);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(out[k] - v[k]) < 2e-4, `${out} vs ${v}`);
  }
});

test('filmStock: neutral keeps greys neutral, holds mid grey and is gentle', () => {
  const fn = colorFn('filmStock', { stock: 'neutral' });
  for (let v = 0; v <= 1.0001; v += 0.05) {
    const o = grey(fn, v);
    assert.ok(spread(o) < 1e-4, `grey ${v.toFixed(2)} stays neutral: ${o}`);
  }
  const mid = grey(fn, C.toDisplay(0.18));
  assert.ok(Math.abs(mid[1] - C.toDisplay(0.18)) < 0.005, `mid grey ${mid[1]}`);
  // Gentle: close to the original on the synthetic scene, whites only softly compressed.
  const img = sceneImage();
  const out = renderTool(img, 'filmStock', { stock: 'neutral' });
  const diff = meanDisplayDiff(LS, img, out);
  assert.ok(diff < 0.02, `neutral mean display change ${(diff * 255).toFixed(1)} code values`);
  const white = grey(fn, 1)[1];
  assert.ok(white > 0.93 && white < 1, `white ${white}`);
});

test('filmStock: every stock is monotone on a grey ramp, bounded, finite and C0 across exposure', () => {
  for (const s of STOCKS) {
    for (const exposure of [-2, 0, 2]) {
      const fn = colorFn('filmStock', { stock: s, exposure });
      let prev = -1;
      for (let i = 0; i <= 400; i++) {
        const x = 16 * Math.pow(i / 400, 2);
        const c = [x, x, x]; fn(c);
        const y = luma(c.map((v) => C.toDisplay(v)));
        assert.ok(Number.isFinite(y) && y >= prev - 1e-6, `${s} exp ${exposure}: luma not monotone at x=${x}`);
        assert.ok(y <= 1 + 1e-6, `${s}: display output ${y} above white`);
        prev = y;
      }
    }
  }
});

test('filmStock: exposure brightens/darkens monotonically', () => {
  for (const s of STOCKS) {
    let prev = -1;
    for (let e = -2; e <= 2.0001; e += 0.5) {
      const y = luma(grey(colorFn('filmStock', { stock: s, exposure: e }), 0.4));
      assert.ok(y > prev, `${s}: exposure ${e} gives ${y} (prev ${prev})`);
      prev = y;
    }
  }
});

test('filmStock: stocks have their documented characters', () => {
  const F = Object.fromEntries(STOCKS.map((s) => [s, colorFn('filmStock', { stock: s })]));
  const g = (s, v) => grey(F[s], v);
  const contrast = (s) => luma(g(s, 0.75)) - luma(g(s, 0.2));
  const sat = (s, c) => spread(onDisp(F[s], c));
  const red = [0.75, 0.3, 0.25], sky = [0.35, 0.5, 0.8];
  // Tungsten 500T: cool and soft
  assert.ok(g('tungsten500', 0.46)[2] - g('tungsten500', 0.46)[0] > 0.03, 'tungsten500 is cool');
  assert.ok(contrast('tungsten500') < contrast('neutral'), 'tungsten500 is softer than neutral');
  // Fine Daylight 50D: crisp and saturated
  assert.ok(contrast('daylight50') > contrast('neutral'), 'daylight50 is crisper');
  assert.ok(sat('daylight50', red) > sat('neutral', red) * 1.08, 'daylight50 is more saturated');
  // Warm Portrait 400: warm, soft, keeps blue skies blue
  assert.ok(g('portrait400', 0.6)[0] - g('portrait400', 0.6)[2] > 0.02, 'portrait400 is warm');
  assert.ok(contrast('portrait400') < contrast('neutral'), 'portrait400 is soft');
  const ps = onDisp(F.portrait400, sky);
  assert.ok(ps[2] - ps[0] > 0.3, `portrait400 keeps skies blue: ${ps}`);
  // Slide Reversal 100: punchy contrast, deep blacks, saturated
  assert.ok(contrast('slide100') > contrast('daylight50'), 'slide100 has the most contrast');
  assert.ok(luma(g('slide100', 0.1)) < luma(g('neutral', 0.1)) * 0.6, 'slide100 has deep blacks');
  assert.ok(sat('slide100', red) > sat('daylight50', red), 'slide100 is very saturated');
  // Cine Teal: teal shadows, warm highlights
  const ts = g('cineTeal', 0.12), th = g('cineTeal', 0.8);
  assert.ok(ts[2] > ts[0] + 0.02 && ts[1] > ts[0], `cineTeal shadows teal: ${ts}`);
  assert.ok(th[0] > th[2] + 0.05, `cineTeal highlights warm: ${th}`);
  // Cross Process: cyan/blue shadows, yellow-green highlights, high contrast
  const xs = g('crossProcess', 0.12), xh = g('crossProcess', 0.8);
  assert.ok(xs[2] > xs[0] + 0.05, `crossProcess shadows cyan/blue: ${xs}`);
  assert.ok(xh[1] > xh[2] + 0.15 && xh[0] > xh[2] + 0.15, `crossProcess highlights yellow-green: ${xh}`);
  assert.ok(contrast('crossProcess') > contrast('neutral'));
  // Faded '70s: lifted warm blacks, lowered creamy whites, warm, low contrast
  const vb = g('vintage70s', 0), vw = g('vintage70s', 1);
  assert.ok(luma(vb) > 0.03 && vb[0] > vb[2], `vintage70s lifted warm blacks: ${vb}`);
  assert.ok(luma(vw) < 0.93 && vw[0] > vw[2] + 0.05, `vintage70s creamy whites: ${vw}`);
  assert.ok(contrast('vintage70s') < contrast('portrait400'));
});

test('filmStock: all stocks look different from each other and from the original', () => {
  const img = sceneImage(96, 54);
  const outs = STOCKS.map((s) => renderTool(img, 'filmStock', { stock: s }));
  for (let i = 0; i < STOCKS.length; i++) {
    if (STOCKS[i] !== 'neutral') assert.ok(meanDisplayDiff(LS, img, outs[i]) > 0.012, `${STOCKS[i]} differs from the original`);
    for (let j = i + 1; j < STOCKS.length; j++) {
      assert.ok(meanDisplayDiff(LS, outs[i], outs[j]) > 0.008, `${STOCKS[i]} vs ${STOCKS[j]} too similar`);
    }
  }
});

test('filmStock / filmPrint: strength mixes with the input in display space', () => {
  for (const [type, key, val] of [['filmStock', 'stock', 'cineTeal'], ['filmPrint', 'print', 'warm']]) {
    const full = colorFn(type, { [key]: val }), half = colorFn(type, { [key]: val, strength: 0.5 });
    for (const v of [[0.1, 0.2, 0.3], [0.8, 0.5, 0.2], [0.46, 0.46, 0.46]]) {
      const a = onDisp(full, v), b = onDisp(half, v);
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(b[k] - (v[k] + a[k]) / 2) < 1e-3, `${type} half strength ch${k}: ${b[k]} vs ${(v[k] + a[k]) / 2}`);
    }
  }
});

test('filmStock: extreme and invalid inputs stay finite and non-negative', () => {
  for (const s of STOCKS) {
    const fn = colorFn('filmStock', { stock: s, exposure: 2 });
    for (const c0 of [[NaN, 0.5, 0.5], [-1, 0.2, 0.3], [16, 0, 16], [1e-12, 1e-12, 1e-12], [40, 40, 40]]) {
      const c = c0.slice(); fn(c);
      for (const v of c) assert.ok(Number.isFinite(v) && v >= 0, `${s}: ${c0} -> ${c}`);
    }
  }
  // Unknown names in un-normalized params (direct calls) fall back to the default stock / print,
  // including names that exist on Object.prototype.
  for (const [type, key, dflt] of [['filmStock', 'stock', 'neutral'], ['filmPrint', 'print', 'standard']]) {
    const d = def(type), ref = d.color(LS.params.normalize(d, { [key]: dflt }), CTX);
    for (const bogus of ['constructor', 'toString', '__proto__', 'nope']) {
      const fn = d.color({ [key]: bogus, strength: 1, exposure: 0 }, CTX);
      for (const v of [[0.05, 0.05, 0.05], [0.18, 0.3, 0.6], [0.9, 0.5, 0.1]]) {
        const a = v.slice(), b = v.slice(); fn(a); ref(b);
        assert.deepEqual(a, b, `${type} "${bogus}" falls back to ${dflt}`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// filmPrint
// ---------------------------------------------------------------------------
test('filmPrint: standard print is a neutral S-curve with a soft shoulder', () => {
  const fn = colorFn('filmPrint', {});
  assert.ok(luma(grey(fn, 0.2)) < 0.2 - 0.02, 'shadows get denser');
  assert.ok(luma(grey(fn, 0.65)) > 0.65, 'upper mids brighter');
  const w = luma(grey(fn, 1));
  assert.ok(w > 0.9 && w < 1, `white rolls off softly: ${w}`);
  const m = luma(grey(fn, C.toDisplay(0.18)));
  assert.ok(Math.abs(m - C.toDisplay(0.18)) < 0.02, `mid grey roughly held: ${m}`);
  for (let v = 0; v <= 1.0001; v += 0.1) assert.ok(spread(grey(fn, v)) < 0.012, `standard print near-neutral at ${v}`);
  // headroom compresses toward white instead of clipping hard
  const c = [4, 4, 4]; fn(c);
  assert.ok(C.toDisplay(c[1]) <= 1 && C.toDisplay(c[1]) > w);
});

test('filmPrint: contrast ordering, crossovers and bleach desaturation', () => {
  const P = Object.fromEntries(PRINTS.map((s) => [s, colorFn('filmPrint', { print: s })]));
  const contrast = (s) => luma(grey(P[s], 0.75)) - luma(grey(P[s], 0.2));
  assert.ok(contrast('highContrast') > contrast('standard') && contrast('standard') > contrast('lowContrast'));
  const wg = grey(P.warm, 0.6), cg = grey(P.cool, 0.6);
  assert.ok(wg[0] > wg[2] + 0.03, `warm print: ${wg}`);
  assert.ok(cg[2] > cg[0] + 0.03, `cool print: ${cg}`);
  const skin = [0.85, 0.65, 0.55];
  assert.ok(spread(onDisp(P.bleach, skin)) < 0.7 * spread(onDisp(P.standard, skin)), 'bleach print desaturates');
  assert.ok(luma(grey(P.lowContrast, 0)) > 0.02, 'low contrast print lifts blacks');
  for (const s of PRINTS) {
    let prev = -1;
    for (let e = -1; e <= 1.0001; e += 0.5) {
      const y = luma(grey(colorFn('filmPrint', { print: s, exposure: e }), 0.45));
      assert.ok(y > prev, `${s} exposure ${e}`); prev = y;
    }
    let p2 = -1;
    for (let v = 0; v <= 1.0001; v += 0.02) { const y = luma(grey(P[s], v)); assert.ok(y >= p2 - 1e-6, `${s} monotone at ${v}`); p2 = y; }
  }
  assert.ok(def('filmPrint').isIdentity(LS.params.normalize(def('filmPrint'), { strength: 0 })));
});

// ---------------------------------------------------------------------------
// bleachBypass
// ---------------------------------------------------------------------------
test('bleachBypass: identity when off, neutral greys, holds mid grey', () => {
  const d = def('bleachBypass');
  assert.ok(d.isIdentity(LS.params.normalize(d, { amount: 0 })));
  assert.ok(d.isIdentity(LS.params.normalize(d, { contrast: 0, desaturation: 0 })));
  assert.ok(!d.isIdentity(LS.params.defaults(d)));
  const off = colorFn('bleachBypass', { amount: 0 });
  const v0 = onDisp(off, [0.7, 0.3, 0.2]);
  assert.ok(Math.abs(v0[0] - 0.7) < 1e-4 && Math.abs(v0[2] - 0.2) < 1e-4);
  const fn = colorFn('bleachBypass', { amount: 1, contrast: 1, desaturation: 0.5 });
  for (let v = 0; v <= 1.0001; v += 0.05) assert.ok(spread(grey(fn, v)) < 1e-4, `neutral at ${v}`);
  const mid = grey(fn, C.toDisplay(0.18))[1];
  assert.ok(Math.abs(mid - C.toDisplay(0.18)) < 0.01, `mid grey held: ${mid}`);
});

test('bleachBypass: adds contrast and removes color, both monotone in their params', () => {
  const skin = [0.85, 0.62, 0.5];
  let prevSat = Infinity;
  for (const desaturation of [0, 0.25, 0.5, 0.75, 1]) {
    const s = spread(onDisp(colorFn('bleachBypass', { amount: 1, contrast: 0, desaturation }), skin));
    assert.ok(s < prevSat + 1e-9, `desaturation ${desaturation}: ${s}`); prevSat = s;
  }
  assert.ok(prevSat < 1e-4, 'full desaturation is black and white');
  let prevC = -Infinity;
  for (const contrast of [0, 0.5, 1]) {
    const fn = colorFn('bleachBypass', { amount: 1, contrast, desaturation: 0 });
    const c = luma(grey(fn, 0.8)) - luma(grey(fn, 0.2));
    assert.ok(c > prevC, `contrast ${contrast}: ${c}`); prevC = c;
  }
  const dflt = colorFn('bleachBypass', {});
  assert.ok(luma(grey(dflt, 0.15)) < 0.15 && luma(grey(dflt, 0.85)) > 0.85, 'default deepens shadows and lifts highlights');
  assert.ok(spread(onDisp(dflt, skin)) < spread(skin) * 0.85, 'default mutes color');
  let prev = -1;
  for (let v = 0; v <= 1.0001; v += 0.02) { const y = luma(grey(dflt, v)); assert.ok(y >= prev - 1e-6); prev = y; }
  const hi = [4, 4, 4]; dflt(hi); assert.ok(hi[0] > 3.9, 'highlight headroom survives');
});

// ---------------------------------------------------------------------------
// lut
// ---------------------------------------------------------------------------
function cube3d(n, f, domainMin, domainMax) {
  const data = new Float32Array(n * n * n * 3), mn = domainMin || [0, 0, 0], mx = domainMax || [1, 1, 1];
  let p = 0;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const o = f(mn[0] + (mx[0] - mn[0]) * r / (n - 1), mn[1] + (mx[1] - mn[1]) * g / (n - 1), mn[2] + (mx[2] - mn[2]) * b / (n - 1));
    data[p++] = o[0]; data[p++] = o[1]; data[p++] = o[2];
  }
  return { kind: '3d', size: n, data, domainMin: mn, domainMax: mx, title: 'test' };
}
const packed = (cube) => JSON.parse(JSON.stringify(LS.lut.packCube(cube)));

test('lut: no LUT (or strength 0) is identity', () => {
  const d = def('lut');
  assert.ok(d.isIdentity(LS.params.defaults(d)));
  assert.ok(d.isIdentity(LS.params.normalize(d, { lut: packed(cube3d(5, (r, g, b) => [b, g, r])), strength: 0 })));
  const fn = colorFn('lut', {});
  const c = [0.2, 0.5, 3]; fn(c); assert.deepEqual(c, [0.2, 0.5, 3]);
  assert.match(d.summary(LS.params.defaults(d)), /no lut/i);
});

test('lut: applies 3D cubes in display space with tetrahedral accuracy', () => {
  const id = colorFn('lut', { lut: packed(cube3d(17, (r, g, b) => [r, g, b])) });
  const swap = colorFn('lut', { lut: packed(cube3d(17, (r, g, b) => [b, r, g])) });
  for (const v of [[0.1, 0.5, 0.9], [0.33, 0.33, 0.33], [1, 0, 0.5]]) {
    const a = onDisp(id, v), s = onDisp(swap, v);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(a[k] - v[k]) < 1e-3, `identity cube ${a} vs ${v}`);
    assert.ok(Math.abs(s[0] - v[2]) < 1e-3 && Math.abs(s[1] - v[0]) < 1e-3 && Math.abs(s[2] - v[1]) < 1e-3, `swap ${s}`);
  }
  // strength mixes in display space
  const half = colorFn('lut', { lut: packed(cube3d(9, (r, g, b) => [1 - r, 1 - g, 1 - b])), strength: 0.5 });
  const h = onDisp(half, [0.2, 0.6, 0.9]);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(h[k] - 0.5) < 2e-3, `half-strength invert -> 0.5: ${h}`);
});

test('lut: 1D cubes, odd domains and parsed .cube text', () => {
  const n = 64, d1 = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const x = i / (n - 1); d1[i * 3] = x * x; d1[i * 3 + 1] = x; d1[i * 3 + 2] = Math.sqrt(x); }
  const one = colorFn('lut', { lut: packed({ kind: '1d', size: n, data: d1, domainMin: [0, 0, 0], domainMax: [1, 1, 1] }) });
  const o = onDisp(one, [0.5, 0.5, 0.5]);
  assert.ok(Math.abs(o[0] - 0.25) < 2e-3 && Math.abs(o[1] - 0.5) < 1e-3 && Math.abs(o[2] - Math.SQRT1_2) < 3e-3, `1D: ${o}`);
  // Wide domain (log-style cubes): identity over [-0.25, 1.25]
  const wide = colorFn('lut', { lut: packed(cube3d(21, (r, g, b) => [r, g, b].map((v) => Math.min(1, Math.max(0, v))), [-0.25, -0.25, -0.25], [1.25, 1.25, 1.25])) });
  const ow = onDisp(wide, [0.3, 0.6, 0.9]);
  assert.ok(Math.abs(ow[0] - 0.3) < 2e-3 && Math.abs(ow[1] - 0.6) < 2e-3 && Math.abs(ow[2] - 0.9) < 2e-3, `wide domain ${ow}`);
  // Narrow domain [0, 0.5] doubling values; inputs above the domain clamp to its edge
  const narrow = colorFn('lut', { lut: packed(cube3d(9, (r, g, b) => [2 * r, 2 * g, 2 * b], [0, 0, 0], [0.5, 0.5, 0.5])) });
  const on = onDisp(narrow, [0.2, 0.4, 0.8]);
  assert.ok(Math.abs(on[0] - 0.4) < 2e-3 && Math.abs(on[1] - 0.8) < 2e-3 && Math.abs(on[2] - 1) < 2e-3, `narrow domain ${on}`);
  // Real .cube text through parseCube (with comments, TITLE and DOMAIN lines)
  const lines = ['# test', 'TITLE "Warm Test"', 'LUT_3D_SIZE 2', 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) lines.push(`${Math.min(1, r * 1.0 + 0.05)} ${g} ${b * 0.8}`);
  // Large 1D cube (common LUT_1D_SIZE 4096) and a numeric-string size from a hand-edited look file
  const big = new Float32Array(4096 * 3).map((_, i) => 1 - Math.floor(i / 3) / 4095);
  const inv1d = colorFn('lut', { lut: packed({ kind: '1d', size: 4096, data: big, domainMin: [0, 0, 0], domainMax: [1, 1, 1] }) });
  const oi = onDisp(inv1d, [0.25, 0.5, 0.75]);
  assert.ok(Math.abs(oi[0] - 0.75) < 2e-3 && Math.abs(oi[2] - 0.25) < 2e-3, `4096-entry 1D cube: ${oi}`);
  const strSize = Object.assign(LS.lut.packCube(cube3d(5, (r, g, b) => [b, g, r])), { size: '5' });
  const os = onDisp(colorFn('lut', { lut: strSize }), [0.2, 0.5, 0.8]);
  assert.ok(Math.abs(os[0] - 0.8) < 2e-3, `string size accepted: ${os}`);
  const parsed = LS.lut.parseCube(lines.join('\n'));
  const warm = colorFn('lut', { lut: packed(parsed) });
  const ow2 = onDisp(warm, [0.5, 0.5, 0.5]);
  assert.ok(ow2[0] > ow2[1] && ow2[1] > ow2[2], `parsed cube applies: ${ow2}`);
  assert.equal(def('lut').summary(LS.params.normalize(def('lut'), { lut: packed(parsed) })), 'Warm Test');
  assert.equal(def('lut').summary(LS.params.normalize(def('lut'), { lut: packed(parsed), name: 'Mine', strength: 0.5 })), 'Mine 50%');
});

test('lut: malformed or degenerate LUTs never produce NaN and fall back to identity', () => {
  const good = LS.lut.packCube(cube3d(5, (r, g, b) => [g, b, r]));
  const bad = [
    'not an object', 42, {}, { b64: '' },
    Object.assign({}, good, { b64: good.b64.slice(0, 40) }),          // truncated payload
    Object.assign({}, good, { size: 1 }),                               // degenerate size
    Object.assign({}, good, { size: 5.5 }),
    { kind: '3d', size: 3, data: [NaN] },                               // too short
  ];
  for (const lutVal of bad) {
    const fn = colorFn('lut', { lut: lutVal });
    const c = [0.2, 0.4, 0.6]; fn(c);
    assert.deepEqual(c, [0.2, 0.4, 0.6], `identity for ${JSON.stringify(lutVal).slice(0, 60)}`);
  }
  // Odd but usable headers: NaN / inverted / degenerate domains fall back to [0, 1]; NaN entries -> 0
  for (const dom of [[[NaN, 0, 0], [1, 1, 1]], [[1, 1, 1], [0, 0, 0]], [[0.5, 0.5, 0.5], [0.5, 0.5, 0.5]]]) {
    const fn = colorFn('lut', { lut: Object.assign({}, good, { domainMin: dom[0], domainMax: dom[1] }) });
    for (const v of [[0, 0, 0], [0.3, 0.6, 0.9], [16, 16, 16]]) { const c = v.slice(); fn(c); c.forEach((x) => assert.ok(Number.isFinite(x) && x >= 0)); }
  }
  const nanCube = cube3d(3, () => [NaN, -5, 1e9]);
  const fn = colorFn('lut', { lut: nanCube });
  const c = [0.5, 0.5, 0.5]; fn(c);
  c.forEach((x) => assert.ok(Number.isFinite(x) && x >= 0, `sanitized ${c}`));
  // Unusable payloads count as "off": no no-op LUT pass in the pipeline, not counted as active, chip says so.
  const d = def('lut');
  for (const lutVal of bad.filter((v) => v && typeof v === 'object')) {
    const p = LS.params.normalize(d, { lut: lutVal });
    assert.ok(d.isIdentity(p), `isIdentity for ${JSON.stringify(lutVal).slice(0, 60)}`);
    assert.equal(d.summary(p), 'Unreadable LUT');
  }
  const look = LS.look.create('broken');
  LS.look.addTool(look, 'lut', 'post', { lut: bad[4] });
  assert.equal(LS.compile(look, LS.makeContext(64, 64)).steps.length, 0);
  assert.equal(LS.look.activeCount(look), 0);
  assert.ok(!d.isIdentity(LS.params.normalize(d, { lut: good })), 'a good LUT is not identity');
});

test('lut: unpacked cube is cached across compiles (by identity and by content)', () => {
  const orig = LS.lut.unpackCube;
  let calls = 0;
  LS.lut.unpackCube = function (p) { calls++; return orig.call(this, p); };
  try {
    const p1 = packed(cube3d(9, (r, g, b) => [g, r, b]));
    for (let i = 0; i < 4; i++) colorFn('lut', { lut: p1 });
    assert.equal(calls, 1, 'same object unpacked once');
    for (let i = 0; i < 3; i++) colorFn('lut', { lut: JSON.parse(JSON.stringify(p1)) });
    assert.equal(calls, 1, 'deep copies (undo history, look files) reuse the cache');
    const p2 = packed(cube3d(9, (r, g, b) => [b, g, r]));
    const f2 = colorFn('lut', { lut: p2 });
    assert.equal(calls, 2, 'a different LUT is unpacked');
    const c = [C.toLinear(0.1), C.toLinear(0.5), C.toLinear(0.9)]; f2(c);
    assert.ok(Math.abs(C.toDisplay(c[0]) - 0.9) < 2e-3, 'and the right one is used');
    // an in-place edit of the same param object is noticed, not served stale
    const pm = packed(cube3d(5, (r, g, b) => [r, g, b]));
    const before = onDisp(colorFn('lut', { lut: pm }), [0.2, 0.5, 0.8]);
    Object.assign(pm, LS.lut.packCube(cube3d(5, (r, g, b) => [b, g, r])));
    const after = onDisp(colorFn('lut', { lut: pm }), [0.2, 0.5, 0.8]);
    assert.ok(Math.abs(before[0] - 0.2) < 2e-3 && Math.abs(after[0] - 0.8) < 2e-3, `mutated LUT re-read: ${before} -> ${after}`);
  } finally { LS.lut.unpackCube = orig; }
});

test('lut: survives the full render pipeline and look serialization', () => {
  const img = sceneImage(64, 36);
  const look = LS.look.create('L');
  LS.look.addTool(look, 'lut', 'post', { lut: packed(cube3d(17, (r, g, b) => [1 - r, 1 - g, 1 - b])), name: 'Invert' });
  const back = LS.look.parse(LS.look.stringify(look));
  const a = LS.render(img, look), b = LS.render(img, back);
  assert.ok(meanDisplayDiff(LS, a, b) < 1e-6);
  const i0 = C.toDisplay(img.rgb[0]), o0 = C.toDisplay(a.rgb[0]);
  assert.ok(Math.abs(o0 - (1 - i0)) < 0.01, `inverted ${o0} vs ${1 - i0}`);
});

test('lut: Resolve-style shaper + 3D cubes and wide-range payloads apply correctly', () => {
  // shaper x^2 (1D, 1024 entries) then a channel-swapping 3D cube: out = (b^2, r^2, g^2)
  const lines = ['TITLE "Shaped"', 'LUT_1D_SIZE 1024', 'LUT_1D_INPUT_RANGE 0.0 1.0', 'LUT_3D_SIZE 5', 'LUT_3D_INPUT_RANGE 0.0 1.0'];
  for (let i = 0; i < 1024; i++) { const x = i / 1023; lines.push(`${x * x} ${x * x} ${x * x}`); }
  for (let b = 0; b < 5; b++) for (let g = 0; g < 5; g++) for (let r = 0; r < 5; r++) lines.push(`${b / 4} ${r / 4} ${g / 4}`);
  const shaped = LS.lut.parseCube(lines.join('\n'));
  const fn = colorFn('lut', { lut: packed(shaped) });
  const o = onDisp(fn, [0.2, 0.5, 0.8]);
  for (const [k, want] of [[0, 0.64], [1, 0.04], [2, 0.25]]) assert.ok(Math.abs(o[k] - want) < 2e-3, `shaper then cube: ${o}`);
  assert.equal(def('lut').summary(LS.params.normalize(def('lut'), { lut: packed(shaped) })), 'Shaped');
  // same 3D table without the shaper: the cache must not hand back the shaped cube
  const plain = Object.assign({}, packed(shaped)); delete plain.shaper;
  const op = onDisp(colorFn('lut', { lut: plain }), [0.2, 0.5, 0.8]);
  assert.ok(Math.abs(op[0] - 0.8) < 2e-3 && Math.abs(op[1] - 0.2) < 2e-3, `no shaper: ${op}`);
  // a broken shaper makes the payload unreadable (identity), never NaN
  const broken = Object.assign({}, packed(shaped), { shaper: { size: 1024, b64: 'AAAA' } });
  const d = def('lut');
  assert.ok(d.isIdentity(LS.params.normalize(d, { lut: broken })));
  // outputs above 1 survive a range-packed payload; the classic payload clamps them
  const hdr = cube3d(5, (r, g, b) => [2 * r, 2 * g, 2 * b]);
  const wide = JSON.parse(JSON.stringify(LS.lut.packCube(hdr, { range: 'auto' })));
  assert.deepEqual(wide.range, [0, 2]);
  const ow = onDisp(colorFn('lut', { lut: wide }), [0.75, 0.25, 0.5]);
  assert.ok(Math.abs(ow[0] - 1.5) < 2e-3 && Math.abs(ow[1] - 0.5) < 2e-3, `range-packed: ${ow}`);
  const oc = onDisp(colorFn('lut', { lut: packed(hdr) }), [0.75, 0.25, 0.5]);
  assert.ok(Math.abs(oc[0] - 1) < 2e-3, `classic payload clamps: ${oc}`);
});

// ---------------------------------------------------------------------------
// lut: built-in LUTs (LS.lutLibrary) referenced by id and version
// ---------------------------------------------------------------------------
const LIB = LS.lutLibrary;
const DENSE = { builtin: 'dense-print', v: 1, title: 'Dense Print' };
const LUT_PROBES = [[0.1, 0.5, 0.9], [0.46, 0.46, 0.46], [0.87, 0.67, 0.55], [0.3, 0.5, 0.2], [0.9, 0.1, 0.1], [0, 0, 0], [1, 1, 1]];
function recipeOnDisp(res, disp) { const c = disp.map((v) => C.toLinear(v)); res.fns.forEach((f) => f(c)); return c.map((v) => C.toDisplay(v)); }

test('lut: a built-in reference renders the library recipe exactly', () => {
  const d = def('lut');
  const res = LIB.resolve(DENSE);
  assert.ok(res && res.exact, 'dense-print@1 resolves exactly');
  const fn = colorFn('lut', { lut: DENSE });
  for (const v of LUT_PROBES) {
    const a = onDisp(fn, v), b = recipeOnDisp(res, v);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(a[k] - b[k]) < 1e-9, `${v}: ${a} vs ${b}`);
  }
  // ...and matches its baked .cube (what other apps get) within interpolation error
  const cube = LIB.toCube('dense-print', 33);
  for (const v of LUT_PROBES) {
    const a = onDisp(fn, v), s = LS.lut.sampleCube(cube, v[0], v[1], v[2]);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(a[k] - s[k]) < 4e-3, `cube ${s} vs ${a} at ${v}`);
  }
  assert.ok(!d.isIdentity(LS.params.normalize(d, { lut: DENSE })));
  assert.equal(d.summary(LS.params.normalize(d, { lut: DENSE })), 'Dense Print');
  assert.equal(d.summary(LS.params.normalize(d, { lut: DENSE, name: 'Print', strength: 0.4 })), 'Print 40%');
  // recipes of film tools resolve with only this file loaded (CFX_ONLY=30-film.js)
  const warm = LIB.resolve(LIB.ref('warm-print'));
  assert.ok(warm && warm.exact);
  const w = onDisp(colorFn('lut', { lut: LIB.ref('warm-print') }), [0.46, 0.46, 0.46]);
  assert.ok(w[0] > w[2] + 0.02, `Warm Print warms grey: ${w}`);
  // a camera conversion: an S-Log3 frame grab of an 18% card lands at display ~0.46
  const cam = colorFn('lut', { lut: LIB.ref('slog3-sgamut3cine-709') });
  const g = grey(cam, LS.camlog.linearToGrab('slog3', 0.18));
  assert.ok(Math.abs(g[1] - 0.46) < 0.02 && spread(g) < 2e-3, `S-Log3 grey card -> ${g}`);
});

test('lut: built-in strength mixes in display space; strength 0 is off', () => {
  const full = colorFn('lut', { lut: DENSE }), part = colorFn('lut', { lut: DENSE, strength: 0.35 });
  for (const v of LUT_PROBES) {
    const f = onDisp(full, v), h = onDisp(part, v);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(h[k] - (v[k] + (f[k] - v[k]) * 0.35)) < 1e-5, `35%: ${h} vs mix of ${v} and ${f}`);
  }
  const d = def('lut');
  assert.ok(d.isIdentity(LS.params.normalize(d, { lut: DENSE, strength: 0 })));
  const c = [0.2, 0.5, 3]; colorFn('lut', { lut: DENSE, strength: 0 })(c); assert.deepEqual(c, [0.2, 0.5, 3]);
  assert.equal(d.summary(LS.params.normalize(d, { lut: DENSE, strength: 0.5 })), 'Dense Print 50%');
});

test('lut: missing and newer built-ins, and references carrying an embedded copy', () => {
  const d = def('lut'), P = (lut, extra) => LS.params.normalize(d, Object.assign({ lut }, extra));
  // an id this build doesn't have: no LUT pass, "Missing LUT: <title>"
  const missing = { builtin: 'no-such-lut', v: 1, title: 'Lost Look' };
  assert.ok(d.isIdentity(P(missing)));
  assert.equal(d.summary(P(missing)), 'Missing LUT: Lost Look');
  assert.equal(d.summary(P({ builtin: 'no-such-lut', v: 1 })), 'Missing LUT: no-such-lut');
  const c = [0.2, 0.4, 0.6]; colorFn('lut', { lut: missing })(c); assert.deepEqual(c, [0.2, 0.4, 0.6]);
  const look = LS.look.create('m'); LS.look.addTool(look, 'lut', 'post', { lut: missing });
  assert.equal(LS.compile(look, LS.makeContext(32, 32)).steps.length, 0);
  assert.equal(LS.look.activeCount(look), 0);
  // made with a newer version than this build has: this build's latest renders, the chip says so
  const newer = { builtin: 'dense-print', v: 99, title: 'Dense Print' };
  assert.ok(!d.isIdentity(P(newer)));
  assert.equal(d.summary(P(newer)), 'Dense Print (needs update)');
  assert.deepEqual(onDisp(colorFn('lut', { lut: newer }), [0.3, 0.5, 0.7]), onDisp(colorFn('lut', { lut: DENSE }), [0.3, 0.5, 0.7]));
  // an unknown id with an embedded copy (a newer build's portable export) renders the copy
  const invert = packed(cube3d(9, (r, g, b) => [1 - r, 1 - g, 1 - b]));
  const withCopy = Object.assign({}, invert, { builtin: 'from-the-future', v: 3, title: 'Future Look' });
  assert.ok(!d.isIdentity(P(withCopy)));
  assert.equal(d.summary(P(withCopy)), 'Future Look');
  const oc = onDisp(colorFn('lut', { lut: withCopy }), [0.2, 0.5, 0.8]);
  assert.ok(Math.abs(oc[0] - 0.8) < 2e-3 && Math.abs(oc[2] - 0.2) < 2e-3, `embedded copy: ${oc}`);
  assert.equal(LIB.describe(withCopy).state, 'fallback');
  // ...a newer version with a copy also uses the copy (the newer build's bake)...
  const newerCopy = Object.assign({}, invert, newer);
  assert.ok(Math.abs(onDisp(colorFn('lut', { lut: newerCopy }), [0.2, 0.5, 0.8])[0] - 0.8) < 2e-3);
  // ...but a known id@v always renders the exact recipe, never its copy
  const knownCopy = Object.assign({}, invert, DENSE);
  assert.deepEqual(onDisp(colorFn('lut', { lut: knownCopy }), [0.2, 0.5, 0.8]), onDisp(colorFn('lut', { lut: DENSE }), [0.2, 0.5, 0.8]));
  // malformed references never throw or produce NaN
  for (const lut of [{ builtin: '' }, { builtin: 42 }, { builtin: 'dense-print', v: 0 }, { builtin: 'dense-print', v: 'x' }, { builtin: 'nope', v: null, title: 7 }]) {
    const p = P(lut);
    assert.equal(typeof d.summary(p), 'string');
    const x = [0.3, 0.6, 0.9]; colorFn('lut', { lut })(x);
    x.forEach((v) => assert.ok(Number.isFinite(v) && v >= 0, `${JSON.stringify(lut)} -> ${x}`));
  }
  assert.equal(d.summary(P({ builtin: 'nope', v: null, title: 7 })), 'Missing LUT: nope');
});

test('lut: a built-in reference keeps looks tiny, survives save/load and renders through the pipeline', () => {
  const img = sceneImage(64, 36);
  const look = LS.look.create('B');
  LS.look.addTool(look, 'lut', 'post', { lut: LIB.ref('dense-print') });
  const json = LS.look.stringify(look);
  assert.ok(json.length < 1000, `a look with a built-in LUT stays small (${json.length} chars)`);
  const back = LS.look.parse(json);
  const tool = LS.look.orderedTools(back).find((t) => t.type === 'lut');
  assert.deepEqual(tool.params.lut, DENSE);
  const a = LS.render(img, look), b = LS.render(img, back);
  assert.ok(meanDisplayDiff(LS, a, b) < 1e-9, 'the reloaded look renders the same');
  assert.ok(meanDisplayDiff(LS, a, img) > 2 / 255, 'and visibly changes the image');
  assert.equal(LS.look.toolSummary(tool), 'Dense Print');
  // LS.lookToCube bakes the built-in like the library export does
  const { cube, skipped } = LS.lookToCube(look, 17);
  const lib = LIB.toCube('dense-print', 17);
  assert.deepEqual(skipped, []);
  let worst = 0;
  for (let i = 0; i < lib.data.length; i++) worst = Math.max(worst, Math.abs(cube.data[i] - lib.data[i]));
  assert.ok(worst < 1e-6, `lookToCube vs lutLibrary.toCube: ${worst}`);
});

// ---------------------------------------------------------------------------
// grain
// ---------------------------------------------------------------------------
function flatImage(w, h, disp) { const img = LS.image.create(w, h); img.rgb.fill(C.toLinear(disp)); return img; }
function applyGrain(img, params, opts = {}) {
  const d = def('grain');
  const out = img.clone();
  const ctx = Object.assign(Object.create(LS.makeContext(out.width, out.height, opts)), { seed: opts.seed === undefined ? 1234 : opts.seed });
  d.spatial(out, LS.params.normalize(d, params || {}), ctx);
  return out;
}
/** Mean and std of the display-space change of channel ch (default green). */
function grainStats(a, b, ch = 1, x0 = 0, x1 = a.width) {
  let s = 0, s2 = 0, n = 0;
  for (let y = 0; y < a.height; y++) for (let x = x0; x < x1; x++) {
    const i = (y * a.width + x) * 3 + ch, d = C.toDisplay(a.rgb[i]) - C.toDisplay(b.rgb[i]);
    s += d; s2 += d * d; n++;
  }
  const mean = s / n;
  return { mean, std: Math.sqrt(Math.max(0, s2 / n - mean * mean)) };
}

test('grain: identity at amount 0, deterministic per seed, zero-mean', () => {
  const d = def('grain');
  assert.ok(d.isIdentity(LS.params.normalize(d, { amount: 0 })));
  assert.ok(!d.isIdentity(LS.params.defaults(d)));
  const img = flatImage(160, 2000, 0.45);   // 2000 px tall: grain at its nominal size
  const a = applyGrain(img, {}), b = applyGrain(img, {}), c = applyGrain(img, {}, { seed: 99 });
  assert.deepEqual(Array.from(a.rgb), Array.from(b.rgb), 'same seed, same grain');
  const st = grainStats(a, img);
  assert.ok(grainStats(a, c).std > 1.25 * st.std, 'different seeds give independent grain');
  assert.ok(st.std > 0.005, `grain visible: std ${st.std}`);
  assert.ok(Math.abs(st.mean) < 0.1 * st.std + 2e-4, `zero mean in display: ${st.mean}`);
});

test('grain: strength scales with amount and grows with size', () => {
  const img = flatImage(400, 300, 0.45);
  const s25 = grainStats(applyGrain(img, { amount: 0.25, response: 'flat' }), img).std;
  const s50 = grainStats(applyGrain(img, { amount: 0.5, response: 'flat' }), img).std;
  assert.ok(Math.abs(s50 / s25 - 2) < 0.1, `std ratio ${s50 / s25}`);
  // Bigger grain = coarser texture (higher neighbour correlation) and more visible at a given resolution
  function lag1(out) {
    let num = 0, den = 0;
    for (let y = 0; y < out.height; y++) for (let x = 0; x + 1 < out.width; x++) {
      const i = (y * out.width + x) * 3 + 1;
      const d0 = C.toDisplay(out.rgb[i]) - 0.45, d1 = C.toDisplay(out.rgb[i + 3]) - 0.45;
      num += d0 * d1; den += d0 * d0;
    }
    return num / den;
  }
  let prevCorr = -1, prevStd = 0;
  for (const size of [0.5, 1.5, 3, 6]) {
    const out = applyGrain(img, { size, response: 'flat' });
    const corr = lag1(out), std = grainStats(out, img).std;
    assert.ok(corr > prevCorr && std > prevStd, `size ${size}: corr ${corr.toFixed(3)} std ${std.toFixed(4)}`);
    prevCorr = corr; prevStd = std;
  }
});

test('grain: luminance response curves put the grain where they say', () => {
  // left half dark (0.12), right half bright (0.85)
  const W = 400, H = 300, img = LS.image.create(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) img.rgb.fill(C.toLinear(x < W / 2 ? 0.12 : 0.85), (y * W + x) * 3, (y * W + x) * 3 + 3);
  const ratio = (response) => {
    const out = applyGrain(img, { response, amount: 0.5, color: 0 });
    return grainStats(out, img, 1, 0, W / 2).std / grainStats(out, img, 1, W / 2, W).std;
  };
  assert.ok(ratio('shadows') > 2.5, `shadows ${ratio('shadows')}`);
  assert.ok(ratio('highlights') < 0.5, `highlights ${ratio('highlights')}`);
  assert.ok(ratio('film') > 1.3, `film is stronger in shadows/mids than highlights: ${ratio('film')}`);
  const flat = ratio('flat');
  assert.ok(flat > 0.75 && flat < 1.33, `flat ${flat}`);
  // Pure black stays clean (no lifted, noisy blacks) for every response
  const black = flatImage(64, 64, 0);
  for (const r of ['film', 'flat', 'shadows', 'highlights']) {
    const out = applyGrain(black, { response: r, amount: 1 });
    assert.ok(Math.max(...out.rgb) === 0, `${r}: black stays black`);
  }
});

test('grain: color 0 is monochrome, color > 0 adds per-channel grain', () => {
  const img = flatImage(120, 2000, 0.5);
  const mono = applyGrain(img, { color: 0, amount: 0.6 });
  let maxChDiff = 0;
  for (let i = 0; i < mono.rgb.length; i += 3) {
    const dr = C.toDisplay(mono.rgb[i]), dg = C.toDisplay(mono.rgb[i + 1]), db = C.toDisplay(mono.rgb[i + 2]);
    maxChDiff = Math.max(maxChDiff, Math.abs(dr - dg), Math.abs(dg - db));
  }
  assert.ok(maxChDiff < 1e-5, `mono grain is neutral: ${maxChDiff}`);
  const chromaStd = (color) => {
    const out = applyGrain(img, { color, amount: 0.6 });
    let s2 = 0;
    for (let i = 0; i < out.rgb.length; i += 3) { const d = C.toDisplay(out.rgb[i]) - C.toDisplay(out.rgb[i + 2]); s2 += d * d; }
    return Math.sqrt(s2 / (out.rgb.length / 3));
  };
  const c15 = chromaStd(0.15), c100 = chromaStd(1);
  assert.ok(c15 > 0.002 && c100 > 4 * c15, `chroma grain grows with color: ${c15} ${c100}`);
  // luma grain strength roughly independent of the color setting
  const lumaStd = (color) => {
    const out = applyGrain(img, { color, amount: 0.6 });
    let s2 = 0, n = out.rgb.length / 3;
    for (let i = 0; i < out.rgb.length; i += 3) { const d = luma([0, 1, 2].map((k) => C.toDisplay(out.rgb[i + k]))) - 0.5; s2 += d * d; }
    return Math.sqrt(s2 / n);
  };
  const l0 = lumaStd(0), l1 = lumaStd(1);
  assert.ok(Math.abs(l1 / l0 - 1) < 0.2, `luma grain ${l0} vs ${l1}`);
});

test('grain: a 1/3-size preview matches the downscaled full render statistically', () => {
  const FW = 1200, FH = 900, PW = 400, PH = 300;
  for (const base of ['flat', 'scene']) {
    const mk = base === 'flat' ? (w, h) => flatImage(w, h, 0.42) : (w, h) => sceneImage(w, h);
    const full = mk(FW, FH), prev = mk(PW, PH);
    for (const size of [0.5, 1.5, 3, 6]) {
      const params = { size, amount: 0.5, color: 0.15 };
      const F = applyGrain(full, params, { seed: 5 });
      const P = applyGrain(prev, params, { seed: 5, sourceWidth: FW, sourceHeight: FH });
      const ctxP = LS.makeContext(PW, PH, { sourceWidth: FW, sourceHeight: FH });
      assert.ok(ctxP.scale < 1);
      const Fd = LS.image.resize(F, PW, PH), Fd0 = LS.image.resize(full, PW, PH);
      for (const ch of [0, 1, 2]) {
        const sF = grainStats(Fd, Fd0, ch).std, sP = grainStats(P, prev, ch).std;
        assert.ok(sF > 0.002, `${base} size ${size}: final grain survives downscaling (${sF})`);
        assert.ok(Math.abs(sP / sF - 1) < 0.2, `${base} size ${size} ch${ch}: preview std ${sP.toFixed(4)} vs downscaled final ${sF.toFixed(4)}`);
      }
      // and the overall brightness matches too
      assert.ok(Math.abs(LS.image.meanLuma(Fd) - LS.image.meanLuma(P)) < 0.004, `${base} size ${size}: mean luma`);
    }
  }
});

test('grain: dark tones keep their level and saturated colours keep clean empty channels', () => {
  // Heavy grain on dark flats: clamping the negative noise tail at 0 used to lift
  // the shadows by several code values (milky, speckled blacks).
  for (const response of ['flat', 'shadows', 'film']) {
    for (const v of [0.02, 0.05, 0.1]) {
      const img = flatImage(300, 2000, v);
      const out = applyGrain(img, { amount: 1, response, color: 1 });
      for (const ch of [0, 1, 2]) {
        const st = grainStats(out, img, ch);
        assert.ok(st.std > 0.15 * v, `${response} at ${v}: grain still visible (std ${st.std})`);
        assert.ok(Math.abs(st.mean) < 0.6 / 255, `${response} at ${v} ch${ch}: mean shift ${(st.mean * 255).toFixed(2)} code values`);
      }
    }
  }
  // A saturated primary: grain lives in the lit channel, the empty channels stay exactly 0.
  const red = LS.image.create(300, 300);
  for (let i = 0; i < red.rgb.length; i += 3) red.rgb[i] = C.toLinear(0.9);
  const out = applyGrain(red, { amount: 1, color: 1, response: 'flat' });
  let maxGB = 0;
  for (let i = 0; i < out.rgb.length; i += 3) maxGB = Math.max(maxGB, out.rgb[i + 1], out.rgb[i + 2]);
  assert.equal(maxGB, 0, 'green/blue of pure red stay clean');
  assert.ok(grainStats(out, red, 0).std > 0.02, 'red channel is grainy');
  // Mono grain on neutral pixels is still exactly neutral in the shadows.
  const dark = applyGrain(flatImage(200, 200, 0.04), { amount: 1, color: 0, response: 'shadows' });
  for (let i = 0; i < dark.rgb.length; i += 3) assert.ok(dark.rgb[i] === dark.rgb[i + 1] && dark.rgb[i + 1] === dark.rgb[i + 2]);
});

test('grain: portrait (tall) images — preview matches the downscaled final', () => {
  const FW = 600, FH = 1500, PW = 200, PH = 500;
  const full = sceneImage(FW, FH), prev = LS.image.resize(full, PW, PH);
  for (const size of [1.5, 6]) {
    const params = { size, amount: 0.6, color: 0.3 };
    const F = applyGrain(full, params, { seed: 9 });
    const P = applyGrain(prev, params, { seed: 9, sourceWidth: FW, sourceHeight: FH });
    const Fd = LS.image.resize(F, PW, PH), Fd0 = LS.image.resize(full, PW, PH);
    for (const ch of [0, 1, 2]) {
      const sF = grainStats(Fd, Fd0, ch).std, sP = grainStats(P, prev, ch).std;
      assert.ok(sF > 0.002 && Math.abs(sP / sF - 1) < 0.2, `tall size ${size} ch${ch}: preview ${sP.toFixed(4)} vs final ${sF.toFixed(4)}`);
    }
    assert.ok(Math.abs(LS.image.meanLuma(Fd) - LS.image.meanLuma(P)) < 0.004, `tall size ${size}: mean luma`);
  }
  // grain size follows the image height (spec: "px at 2000 px image height"), whatever the orientation
  const lag1 = (img, ref) => {
    let num = 0, den = 0;
    for (let y = 0; y < img.height; y++) for (let x = 0; x + 1 < img.width; x++) {
      const i = (y * img.width + x) * 3 + 1;
      const a = C.toDisplay(img.rgb[i]) - C.toDisplay(ref.rgb[i]), b = C.toDisplay(img.rgb[i + 3]) - C.toDisplay(ref.rgb[i + 3]);
      num += a * b; den += a * a;
    }
    return num / den;
  };
  const tallFlat = flatImage(400, 1500, 0.45), wideFlat = flatImage(2000, 1500, 0.45);
  const a = lag1(applyGrain(tallFlat, { size: 4, response: 'flat' }), tallFlat), b = lag1(applyGrain(wideFlat, { size: 4, response: 'flat' }), wideFlat);
  assert.ok(Math.abs(a - b) < 0.03, `same height, same grain texture: ${a} vs ${b}`);
});

test('grain: alpha untouched, headroom kept, tiny images safe', () => {
  const img = sceneImage(48, 32);
  img.alpha = new Float32Array(48 * 32).map((_, i) => (i % 7) / 6);
  const alpha0 = Float32Array.from(img.alpha);
  img.rgb[0] = 6; img.rgb[1] = 3; img.rgb[2] = 1.5;
  const out = applyGrain(img, { amount: 1, size: 6, color: 1, response: 'flat' });
  assert.deepEqual(Array.from(out.alpha), Array.from(alpha0));
  assert.ok(out.rgb[0] > 4 && out.rgb[1] > 2, 'super-whites stay super-white');
  for (const [w, h] of [[1, 1], [3, 2], [2, 3], [1, 9], [9, 1]]) {
    for (const size of [0.5, 6]) {
      const t = applyGrain(flatImage(w, h, 0.5), { amount: 1, size, color: 1 });
      for (const v of t.rgb) assert.ok(Number.isFinite(v) && v >= 0, `${w}x${h} size ${size}: ${v}`);
    }
  }
});

test('film chain renders end to end without NaN (stock -> grain -> bleach -> print -> LUT)', () => {
  const img = sceneImage(96, 54);
  const look = LS.look.create('Chain');
  LS.look.addTool(look, 'filmStock', 'camera', { stock: 'cineTeal', exposure: 0.3 });
  LS.look.addTool(look, 'grain', 'camera', { amount: 0.4 });
  LS.look.addTool(look, 'bleachBypass', 'post', { amount: 0.3 });
  LS.look.addTool(look, 'filmPrint', 'post', { print: 'warm', strength: 0.8 });
  LS.look.addTool(look, 'lut', 'post', { lut: packed(cube3d(9, (r, g, b) => [r * 0.9 + 0.05, g, b])) });
  const out = LS.render(img, look);
  for (const v of out.rgb) assert.ok(Number.isFinite(v) && v >= 0);
  const summaries = look.passes[0].tools.map((t) => LS.look.toolSummary(t));
  assert.deepEqual(summaries.slice(0, 2), ['Cine Teal, +0.3 st', '40%, 1.5 px']);
  assert.ok(meanDisplayDiff(LS, img, out) > 0.02);
});
