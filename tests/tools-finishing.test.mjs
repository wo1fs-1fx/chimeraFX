// Behavioural tests for the Finishing tools (engine/src/tools/60-finishing.js):
// clarity, skinSmooth, sharpen, letterbox.
//
// Isolated run: CFX_ONLY=60-finishing.js node --test tests/tools-generic.test.mjs tests/tools-finishing.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine, makeScene } from './_load.mjs';

const LS = loadEngine();
const C = LS.color;
const TYPES = ['clarity', 'skinSmooth', 'sharpen', 'letterbox'];

// ---------------------------------------------------------------------------
// helpers

function ctxFor(img, opts = {}) {
  return Object.assign(Object.create(LS.makeContext(img.width, img.height, opts)), { seed: 1, stage: 'post' });
}
/** Runs one tool on a copy of img (opts = makeContext options, e.g. a proxy's sourceWidth). */
function run(type, img, params = {}, opts = {}) {
  const def = LS.getTool(type);
  const out = img.clone();
  def.spatial(out, LS.params.normalize(def, params), ctxFor(out, opts));
  return out;
}
/** Image from f(x, y) -> linear [r, g, b]. */
function synth(w, h, f, alpha = null) {
  const img = LS.image.create(w, h, alpha !== null);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = f(x, y), o = (y * w + x) * 3;
    img.rgb[o] = c[0]; img.rgb[o + 1] = c[1]; img.rgb[o + 2] = c[2];
    if (alpha !== null) img.alpha[y * w + x] = typeof alpha === 'function' ? alpha(x, y) : alpha;
  }
  return img;
}
const lin = (rgb255) => rgb255.map((v) => C.toLinear(v / 255));
/** Multiplicative (log-domain) texture around a base color. */
function texture(w, h, base, amp = 0.08, cell = 2.5, seed = 5) {
  return synth(w, h, (x, y) => { const f = Math.exp(amp * LS.noise.value2(x / cell, y / cell, seed)); return base.map((c) => c * f); });
}
function scene(w, h) { const s = makeScene(LS, w, h); return LS.image.fromInterleaved(s.data, w, h, { components: 4 }); }
/**
 * Photo-like test image: 1/f multi-scale log-luminance texture with soft colour
 * variation (defined in normalized coordinates, so any size shows the same picture).
 */
function natural(w, h, seed = 11) {
  return synth(w, h, (x, y) => {
    const u = (x + 0.5) / w * 64, v = (y + 0.5) / h * 36;
    let l = 0;
    for (let o = 0, f = 1, a = 0.9; o < 6; o++, f *= 2, a *= 0.6) l += a * LS.noise.value2(u * f / 8, v * f / 8, seed + o);
    const Y = 0.18 * Math.exp(0.9 * l), t = 0.5 + 0.25 * LS.noise.value2(u / 12, v / 12, seed + 9);
    return [Y * (0.7 + 0.6 * t), Y, Y * (1.3 - 0.6 * t)];
  });
}
const lum = (img, i) => 0.2126 * img.rgb[3 * i] + 0.7152 * img.rgb[3 * i + 1] + 0.0722 * img.rgb[3 * i + 2];
const disp = (v) => C.encode01(v);
function logStd(img, x0 = 0, y0 = 0, w = img.width, h = img.height) {
  let s = 0, s2 = 0, n = 0;
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const v = Math.log(lum(img, y * img.width + x)); s += v; s2 += v * v; n++; }
  return Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2));
}
function meanDisplayDiff(a, b) {
  let s = 0; for (let i = 0; i < a.rgb.length; i++) s += Math.abs(disp(a.rgb[i]) - disp(b.rgb[i]));
  return s / a.rgb.length * 255;
}
function rmsDisplayDiff(a, b) {
  let s = 0; for (let i = 0; i < a.rgb.length; i++) s += (disp(a.rgb[i]) - disp(b.rgb[i])) ** 2;
  return Math.sqrt(s / a.rgb.length) * 255;
}
function maxAbs(a, b) { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; }
function assertSane(img, label) {
  for (let i = 0; i < img.rgb.length; i++) {
    if (!Number.isFinite(img.rgb[i]) || img.rgb[i] < 0) assert.fail(`${label}: rgb[${i}] = ${img.rgb[i]}`);
  }
  if (img.alpha) for (const a of img.alpha) assert.ok(a >= 0 && a <= 1, `${label}: alpha ${a}`);
}
/** Per-pixel channel ratios are unchanged (the tool scaled luminance only). */
function assertChromaKept(before, after, label, tol = 2e-4) {
  for (let i = 0; i < before.width * before.height; i++) {
    const o = 3 * i, a = before.rgb, b = after.rgb;
    const sa = a[o] + a[o + 1] + a[o + 2], sb = b[o] + b[o + 1] + b[o + 2];
    if (sa < 1e-6 || sb < 1e-6) continue;
    for (let c = 0; c < 3; c++) {
      if (Math.abs(a[o + c] / sa - b[o + c] / sb) > tol) assert.fail(`${label}: chromaticity changed at pixel ${i}`);
    }
  }
}

// ---------------------------------------------------------------------------
// spec conformance

const SPEC = {
  clarity: { stages: ['subject', 'post'], icon: 'clarity', num: { amount: [-1, 1, 0.3], radius: [0.002, 0.1, 0.02], midtones: [0, 1, 0.7] }, percent: ['amount', 'midtones'] },
  skinSmooth: { stages: ['subject'], icon: 'skin', num: { amount: [0, 1, 0.5], detail: [0.001, 0.02, 0.004], range: [0.2, 2, 1] }, percent: ['amount'] },
  sharpen: { stages: ['post'], icon: 'sharpen', num: { amount: [0, 2, 0.5], radius: [0.3, 3, 1], threshold: [0, 0.1, 0.01] }, percent: ['amount'] },
  letterbox: { stages: ['post'], icon: 'letterbox', num: { custom: [1, 4, 2.39], opacity: [0, 1, 1], offset: [-0.5, 0.5, 0] }, percent: ['opacity'],
    other: { aspect: 'choice', color: 'color' } },
};

test('finishing tools match the ENGINE.md catalog (types, stages, params, ranges, defaults)', () => {
  for (const type of TYPES) {
    const d = LS.getTool(type), s = SPEC[type];
    assert.ok(d, `${type} registered`);
    assert.equal(d.kind, 'spatial', `${type} is spatial`);
    assert.equal(d.group, 'Finishing');
    assert.deepEqual(d.stages, s.stages, `${type} stages`);
    assert.equal(d.defaultStage, s.stages[0], `${type} default stage`);
    assert.equal(d.icon, s.icon, `${type} icon`);
    const expectedKeys = [...Object.keys(s.num), ...Object.keys(s.other || {})].sort();
    assert.deepEqual(d.params.map((p) => p.key).sort(), expectedKeys, `${type} param keys`);
    for (const [key, [min, max, def]] of Object.entries(s.num)) {
      const p = d.params.find((q) => q.key === key);
      assert.equal(p.type, 'number', `${type}.${key} type`);
      assert.deepEqual([p.min, p.max, p.default], [min, max, def], `${type}.${key} range/default`);
      assert.ok(p.label && p.step > 0, `${type}.${key} label/step`);
    }
    for (const key of s.percent) assert.equal(d.params.find((q) => q.key === key).display, 'percent', `${type}.${key} shown as percent`);
    for (const [key, t] of Object.entries(s.other || {})) assert.equal(d.params.find((q) => q.key === key).type, t, `${type}.${key} type`);
  }
  const aspect = LS.getTool('letterbox').params.find((p) => p.key === 'aspect');
  assert.deepEqual(aspect.options.map((o) => o.value), ['2.76', '2.39', '2.35', '2.0', '1.85', '1.78', 'custom']);
  assert.equal(aspect.default, '2.39');
  assert.equal(LS.getTool('letterbox').params.find((p) => p.key === 'color').default, '#000000');
});

test('finishing tools use original names only (no trademarks in labels or text)', () => {
  const banned = /magic bullet|red giant|maxon|colorista|mojo|cosmo|kodak|fuji|vision3|portra|ektachrome|velvia|panavision|technicolor/i;
  for (const type of TYPES) {
    const d = LS.getTool(type);
    const text = JSON.stringify({ n: d.name, d: d.description, p: d.params });
    assert.ok(!banned.test(text), `${type}: ${text.match(banned)}`);
  }
});

test('identity settings are detected and leave pixels bit-identical', () => {
  const img = scene(64, 36);
  const ident = { clarity: { amount: 0 }, skinSmooth: { amount: 0 }, sharpen: { amount: 0 }, letterbox: { opacity: 0 } };
  for (const type of TYPES) {
    const def = LS.getTool(type);
    assert.equal(def.isIdentity(LS.params.normalize(def, ident[type])), true, `${type} identity`);
    assert.equal(def.isIdentity(LS.params.defaults(def)), false, `${type} defaults are not identity`);
    const out = run(type, img, ident[type]);
    assert.equal(maxAbs(out.rgb, img.rgb), 0, `${type} changed pixels at identity`);
  }
});

test('summaries are short and informative', () => {
  const sum = (type, p) => LS.getTool(type).summary(LS.params.normalize(LS.getTool(type), p));
  assert.equal(sum('clarity', {}), '+30%');
  assert.equal(sum('clarity', { amount: -0.5 }), '-50%');
  assert.equal(sum('skinSmooth', {}), '50%');
  assert.equal(sum('sharpen', {}), '50% · 1.0 px');
  assert.equal(sum('sharpen', { radius: 0.35 }), '50% · 0.35 px', 'radius step is 0.05: no misleading rounding');
  assert.equal(sum('sharpen', { radius: 2.5 }), '50% · 2.5 px');
  assert.equal(sum('letterbox', {}), '2.39:1');
  assert.equal(sum('letterbox', { aspect: 'custom', custom: 1.2, opacity: 0.5 }), '1.20:1 · 50%');
});

// ---------------------------------------------------------------------------
// clarity

test('clarity: flat fields and black stay unchanged', () => {
  for (const c of [[0.18, 0.18, 0.18], [0.6, 0.2, 0.05], [0, 0, 0], [4, 4, 4]]) {
    const img = synth(80, 50, () => c);
    for (const amount of [1, -1]) {
      const out = run('clarity', img, { amount });
      for (let i = 0; i < out.rgb.length; i++) assert.ok(Math.abs(out.rgb[i] - img.rgb[i]) <= 1e-4 * (img.rgb[i] + 1e-6), `flat ${c} amount ${amount}`);
    }
  }
});

test('clarity: positive adds, negative removes local contrast (monotonic in amount)', () => {
  const img = texture(200, 160, [0.18, 0.18, 0.18], 0.25, 6, 3);
  const s0 = logStd(img);
  const ratios = [-1, -0.5, 0, 0.3, 0.6, 1].map((amount) => logStd(run('clarity', img, { amount })) / s0);
  for (let i = 1; i < ratios.length; i++) assert.ok(ratios[i] > ratios[i - 1], `monotonic: ${ratios.map((r) => r.toFixed(3))}`);
  assert.ok(ratios[3] > 1.1, `default +30% adds at least 10% local contrast (${ratios[3].toFixed(3)})`);
  assert.ok(ratios[0] < 0.75, `-100% removes at least 25% (${ratios[0].toFixed(3)})`);
});

test('clarity: changes luminance only (greys stay neutral, chromaticity is kept)', () => {
  const grey = texture(96, 64, [0.2, 0.2, 0.2], 0.3, 4);
  const g = run('clarity', grey, { amount: 1 });
  for (let i = 0; i < g.rgb.length; i += 3) assert.ok(g.rgb[i] === g.rgb[i + 1] && g.rgb[i + 1] === g.rgb[i + 2], 'neutral');
  const sc = scene(96, 54);
  for (const amount of [1, -1]) assertChromaKept(sc, run('clarity', sc, { amount }), `clarity ${amount}`);
});

test('clarity: midtone focus protects deep shadows and bright highlights', () => {
  // three textured bands: deep shadow, midtone, near-white
  const levels = [0.004, 0.18, 0.85];
  const img = synth(240, 180, (x, y) => { const v = levels[Math.min(2, Math.floor(y / 60))] * Math.exp(0.2 * LS.noise.value2(x / 5, y / 5, 7)); return [v, v, v]; });
  const change = (midtones) => {
    const out = run('clarity', img, { amount: 1, midtones });
    return [0, 1, 2].map((band) => {
      let s = 0, n = 0;
      for (let y = band * 60 + 12; y < band * 60 + 48; y++) for (let x = 0; x < 240; x++) { const i = y * 240 + x; s += Math.abs(Math.log(lum(out, i) / lum(img, i))); n++; }
      return s / n;
    });
  };
  const [d0, m0, h0] = change(0), [d1, m1, h1] = change(1);
  assert.ok(m1 > 0.01, 'midtones still get clarity');
  assert.ok(d1 < 0.5 * m1 && h1 < 0.5 * m1, `protected at midtones=1: ${[d1, m1, h1].map((v) => v.toFixed(4))}`);
  assert.ok(d1 < d0 && h1 < h0, 'midtone focus reduces the effect in shadows and highlights');
});

test('clarity: no strong halos next to high-contrast edges', () => {
  for (const [a, b, maxCodes] of [[0.02, 0.8, 6], [0.1, 0.5, 14], [0.004, 0.3, 6]]) {
    const img = synth(480, 240, (x) => (x < 240 ? [a, a, a] : [b, b, b]));
    const out = run('clarity', img, { amount: 1 });
    let mx = 0; for (let i = 0; i < out.rgb.length; i++) mx = Math.max(mx, Math.abs(disp(out.rgb[i]) - disp(img.rgb[i])));
    assert.ok(mx * 255 < maxCodes, `step ${a}|${b}: max change ${(mx * 255).toFixed(1)} code values`);
  }
});

test('clarity: preview proxy matches the downscaled full render', () => {
  for (const big of [natural(384, 216), scene(384, 216)]) {
    const small = LS.image.resize(big, 128, 72);
    for (const p of [{ amount: 1 }, { amount: -1 }, { amount: 1, radius: 0.005 }, { amount: 1, radius: 0.1, midtones: 0 }]) {
      const full = LS.image.resize(run('clarity', big, p), 128, 72);
      const prev = run('clarity', small, p, { sourceWidth: 384, sourceHeight: 216, quality: 'preview' });
      const err = meanDisplayDiff(full, prev), effect = meanDisplayDiff(full, small);
      assert.ok(err < 0.35 * effect + 0.1, `${JSON.stringify(p)}: error ${err.toFixed(2)} vs effect ${effect.toFixed(2)} code values`);
    }
  }
});

// ---------------------------------------------------------------------------
// skinSmooth

const SKIN = lin([226, 172, 142]);

test('skinSmooth: smooths skin texture, more with a higher amount', () => {
  const img = texture(256, 256, SKIN);
  const s0 = logStd(img);
  const r = [0.25, 0.5, 1].map((amount) => logStd(run('skinSmooth', img, { amount, detail: 0.02 })) / s0);
  assert.ok(r[0] < 0.97 && r[1] < r[0] && r[2] < r[1], `monotonic: ${r.map((v) => v.toFixed(3))}`);
  assert.ok(r[2] < 0.6, `full smoothing removes most texture (${r[2].toFixed(3)})`);
  assert.ok(logStd(run('skinSmooth', img, {})) < 0.95 * s0, 'defaults visibly smooth');
});

test('skinSmooth: leaves everything that is not skin untouched', () => {
  for (const base of [lin([40, 70, 140]), lin([55, 115, 45]), [0.2, 0.2, 0.2], [0.002, 0.0015, 0.001]]) {
    const img = texture(128, 128, base);
    const out = run('skinSmooth', img, { amount: 1, detail: 0.02 });
    assert.equal(maxAbs(out.rgb, img.rgb), 0, `non-skin ${base.map((v) => v.toFixed(3))} changed`);
  }
});

test('skinSmooth: keeps edges and features inside skin sharp', () => {
  const img = synth(256, 256, (x, y) => {
    if (Math.abs(y - 128) < 3) return [0.03, 0.02, 0.015];              // a dark feature line (brow / lash line)
    const f = Math.exp(0.08 * LS.noise.value2(x / 2.5, y / 2.5, 5));
    return SKIN.map((c) => c * f);
  });
  const out = run('skinSmooth', img, { amount: 1, detail: 0.01 });
  const ratio = (im) => {
    let line = 0, skin = 0;
    for (let x = 20; x < 236; x++) { for (const y of [127, 128, 129]) line += lum(im, y * 256 + x); for (const y of [100, 156]) skin += lum(im, y * 256 + x); }
    return (skin / 2) / (line / 3);
  };
  assert.ok(ratio(out) > 0.95 * ratio(img), `feature contrast ${ratio(img).toFixed(2)} -> ${ratio(out).toFixed(2)}`);
  // the line edge itself stays a step: the row just outside the line is still skin-bright
  assert.ok(lum(out, 125 * 256 + 128) > 5 * lum(out, 128 * 256 + 128), 'edge not smeared');
});

test('skinSmooth: Skin Range widens or narrows the hues treated as skin', () => {
  const pinkish = texture(128, 128, lin([220, 150, 170]));
  const s0 = logStd(pinkish);
  const narrow = logStd(run('skinSmooth', pinkish, { amount: 1, detail: 0.02, range: 0.2 })) / s0;
  const wide = logStd(run('skinSmooth', pinkish, { amount: 1, detail: 0.02, range: 2 })) / s0;
  assert.ok(narrow > 0.999, `narrow range ignores the off-hue color (${narrow.toFixed(4)})`);
  assert.ok(wide < 0.9, `wide range smooths it (${wide.toFixed(3)})`);
});

test('skinSmooth: changes luminance only and matches on the preview proxy', () => {
  const sc = scene(96, 54);
  assertChromaKept(sc, run('skinSmooth', sc, { amount: 1 }), 'skinSmooth');
  const big = synth(384, 288, (x, y) => { const f = Math.exp(0.1 * LS.noise.value2(x / 3, y / 3, 2)); const c = x < 280 ? SKIN : lin([40, 70, 140]); return c.map((v) => v * f); });
  const small = LS.image.resize(big, 128, 96);
  for (const p of [{}, { amount: 1, detail: 0.02 }]) {
    const full = LS.image.resize(run('skinSmooth', big, p), 128, 96);
    const prev = run('skinSmooth', small, p, { sourceWidth: 384, sourceHeight: 288, quality: 'preview' });
    const err = meanDisplayDiff(full, prev), effect = meanDisplayDiff(full, small);
    assert.ok(err < 0.5 * effect + 0.1, `${JSON.stringify(p)}: error ${err.toFixed(3)} vs effect ${effect.toFixed(3)}`);
  }
});

// ---------------------------------------------------------------------------
// sharpen

/** Soft (blurred) vertical edge between two greys. */
const softEdge = (w = 200, h = 20, width = 1.5) => synth(w, h, (x) => { const t = 1 / (1 + Math.exp(-(x - w / 2) / width)); const v = 0.05 + 0.5 * t; return [v, v, v]; });

test('sharpen: flat fields are unchanged', () => {
  for (const c of [[0.18, 0.18, 0.18], [0.7, 0.3, 0.1], [0, 0, 0]]) {
    const img = synth(60, 40, () => c);
    const out = run('sharpen', img, { amount: 2, radius: 3, threshold: 0 });
    for (let i = 0; i < out.rgb.length; i++) assert.ok(Math.abs(out.rgb[i] - img.rgb[i]) <= 1e-5 * (img.rgb[i] + 1e-6), `flat ${c}`);
  }
});

test('sharpen: steepens edges with overshoot, more with a higher amount', () => {
  const img = softEdge(), w = img.width, row = 10 * w;
  const maxGrad = (im) => { let m = 0; for (let x = 1; x < w; x++) m = Math.max(m, disp(lum(im, row + x)) - disp(lum(im, row + x - 1))); return m; };
  const g0 = maxGrad(img);
  const grads = [0.5, 1, 2].map((amount) => maxGrad(run('sharpen', img, { amount, threshold: 0 })) / g0);
  assert.ok(grads[0] > 1.02 && grads[1] > grads[0] && grads[2] > grads[1], `edge gradient gain ${grads.map((g) => g.toFixed(3))}`);
  const crisp = softEdge(200, 20, 0.7), out = run('sharpen', crisp, { amount: 1, threshold: 0 });
  let lo = Infinity, hi = -Infinity; for (let x = 0; x < w; x++) { lo = Math.min(lo, lum(out, row + x)); hi = Math.max(hi, lum(out, row + x)); }
  assert.ok(hi > lum(crisp, row + w - 1) * 1.003 && lo < lum(crisp, row) * 0.99, 'over- and undershoot on both sides of the edge');
});

test('sharpen: threshold leaves low-contrast noise alone', () => {
  const img = synth(128, 128, (x, y) => { const v = 0.18 * (1 + 0.01 * LS.noise.gauss2(x, y, 9)); return [v, v, v]; });
  const s0 = logStd(img);
  const t0 = logStd(run('sharpen', img, { amount: 1, threshold: 0 })) / s0;
  const t5 = logStd(run('sharpen', img, { amount: 1, threshold: 0.05 })) / s0;
  assert.ok(t0 > 1.4, `no threshold sharpens noise (${t0.toFixed(3)})`);
  assert.ok(t5 < 1.02, `5% threshold ignores 1% noise (${t5.toFixed(3)})`);
});

test('sharpen: changes luminance only', () => {
  const sc = scene(96, 54);
  assertChromaKept(sc, run('sharpen', sc, { amount: 2, threshold: 0 }), 'sharpen');
  const grey = texture(64, 64, [0.3, 0.3, 0.3], 0.3, 1.5);
  const g = run('sharpen', grey, { amount: 2, threshold: 0 });
  for (let i = 0; i < g.rgb.length; i += 3) assert.ok(g.rgb[i] === g.rgb[i + 1] && g.rgb[i + 1] === g.rgb[i + 2], 'neutral');
});

test('sharpen: radius is measured in full-resolution pixels', () => {
  const img = synth(200, 10, (x) => (x < 100 ? [0.05, 0.05, 0.05] : [0.5, 0.5, 0.5]));
  const width = (radius) => {
    const out = run('sharpen', img, { amount: 1, radius, threshold: 0 });
    let n = 0; for (let x = 0; x < 200; x++) if (Math.abs(disp(lum(out, 5 * 200 + x)) - disp(lum(img, 5 * 200 + x))) > 0.5 / 255) n++;
    return n;
  };
  const w05 = width(0.5), w1 = width(1), w3 = width(3);
  assert.ok(w05 < w1 && w1 < w3, `affected band widens with radius: ${w05}, ${w1}, ${w3}`);
  assert.ok(w3 >= 10 && w3 <= 30, `3 px radius touches roughly +-3 sigma (${w3} px)`);
});

test('sharpen: preview proxy is neither oversharpened nor lost', () => {
  const big = natural(384, 216);
  for (const [f, p] of [[3, {}], [3, { amount: 2, radius: 2 }], [4, { amount: 1, threshold: 0 }], [2, { amount: 1, radius: 0.3 }]]) {
    const W = 384 / f, H = 216 / f, small = LS.image.resize(big, W, H);
    const full = LS.image.resize(run('sharpen', big, p), W, H);
    const prev = run('sharpen', small, p, { sourceWidth: 384, sourceHeight: 216, quality: 'preview' });
    assertSane(prev, 'sharpen proxy');
    const finalEnergy = rmsDisplayDiff(full, small), ratio = rmsDisplayDiff(prev, small) / finalEnergy;
    // (a 0.3 px source radius is invisible at 1/2 scale: only the absolute error matters there)
    if (finalEnergy > 0.25) assert.ok(ratio > 0.5 && ratio < 1.6, `1/${f} ${JSON.stringify(p)}: proxy/final sharpening ${ratio.toFixed(2)}`);
    const err = meanDisplayDiff(full, prev), effect = meanDisplayDiff(full, small);
    assert.ok(err < 0.35 * effect + 0.15, `1/${f} ${JSON.stringify(p)}: mean error ${err.toFixed(2)} vs effect ${effect.toFixed(2)}`);
  }
  // A tiny proxy of a huge source: effectively no sharpening, and no blow-ups.
  const tiny = run('sharpen', LS.image.resize(big, 48, 27), { amount: 2, radius: 0.3, threshold: 0 }, { sourceWidth: 3840, sourceHeight: 2160 });
  assertSane(tiny, 'sharpen tiny proxy');
});

test('sharpen: strong settings roll dark halos off instead of clipping to black', () => {
  const img = synth(64, 8, (x) => (x < 32 ? [0.002, 0.002, 0.002] : [0.9, 0.9, 0.9]));
  const out = run('sharpen', img, { amount: 2, radius: 3, threshold: 0 });
  let mn = Infinity; for (const v of out.rgb) mn = Math.min(mn, v);
  assert.ok(mn > 0.002 * 0.05, `darkest pixel ${mn}`);
});

// ---------------------------------------------------------------------------
// letterbox

const BAR = (img, i, lin3) => img.rgb[3 * i] === lin3[0] && img.rgb[3 * i + 1] === lin3[1] && img.rgb[3 * i + 2] === lin3[2];
function rowKinds(out, src, barLin) {
  // 'B' = whole row is bar color, 'P' = whole row untouched, '?' = anything else
  const kinds = [];
  for (let y = 0; y < out.height; y++) {
    let bar = true, pic = true;
    for (let x = 0; x < out.width; x++) {
      const i = y * out.width + x;
      if (!BAR(out, i, barLin)) bar = false;
      if (out.rgb[3 * i] !== src.rgb[3 * i] || out.rgb[3 * i + 1] !== src.rgb[3 * i + 1] || out.rgb[3 * i + 2] !== src.rgb[3 * i + 2]) pic = false;
    }
    kinds.push(bar ? 'B' : pic ? 'P' : '?');
  }
  return kinds.join('');
}

test('letterbox: 2.39 bars on a 16:9 frame are crisp and correctly sized', () => {
  const img = scene(480, 270);
  const out = run('letterbox', img, {});
  const k = rowKinds(out, img, [0, 0, 0]);
  assert.ok(!k.includes('?'), 'every row is either bar or untouched picture (no soft edge)');
  const band = k.split('').filter((c) => c === 'P').length;
  assert.ok(Math.abs(band - 480 / 2.39) <= 1, `picture height ${band} vs ${(480 / 2.39).toFixed(1)}`);
  assert.equal(k, 'B'.repeat(35) + 'P'.repeat(200) + 'B'.repeat(35));
});

test('letterbox: offset slides the picture between the bars', () => {
  const img = scene(480, 270);
  const up = rowKinds(run('letterbox', img, { offset: 0.5 }), img, [0, 0, 0]);
  const down = rowKinds(run('letterbox', img, { offset: -0.5 }), img, [0, 0, 0]);
  assert.equal(up, 'P'.repeat(201) + 'B'.repeat(69), '+50% puts the picture against the top');
  assert.equal(down, 'B'.repeat(69) + 'P'.repeat(201), '-50% puts it against the bottom');
});

test('letterbox: pillarbox bars when the frame is wider than the target', () => {
  const img = scene(300, 100);
  const out = run('letterbox', img, {});          // 3:1 frame, 2.39 target -> 239 px wide picture
  const colIsBar = (x) => { for (let y = 0; y < 100; y++) if (!BAR(out, y * 300 + x, [0, 0, 0])) return false; return true; };
  let bars = 0; for (let x = 0; x < 300; x++) if (colIsBar(x)) bars++;
  assert.equal(bars, 300 - 239);
  assert.ok(colIsBar(0) && colIsBar(299) && !colIsBar(150), 'bars at the sides');
});

test('letterbox: custom ratio applies only with aspect = custom; no bars at the target aspect', () => {
  const img = scene(480, 270);
  assert.equal(maxAbs(run('letterbox', img, { custom: 1.5 }).rgb, run('letterbox', img, {}).rgb), 0, 'custom ignored for presets');
  const k = rowKinds(run('letterbox', img, { aspect: 'custom', custom: 2 }), img, [0, 0, 0]);
  assert.equal(k.split('').filter((c) => c === 'P').length, 240);
  const exact = scene(239, 100);
  assert.equal(maxAbs(run('letterbox', exact, {}).rgb, exact.rgb), 0, 'frame already 2.39:1');
  const hd = scene(480, 270);
  assert.equal(maxAbs(run('letterbox', hd, { aspect: '1.78' }).rgb, hd.rgb), 0, '16:9 frame with 1.78 target (bars < half a pixel)');
});

test('letterbox: bar color, opacity (display-space blend) and alpha', () => {
  const grey = synth(200, 100, () => [C.toLinear(0.5), C.toLinear(0.5), C.toLinear(0.5)]);
  const half = run('letterbox', grey, { opacity: 0.5 });
  assert.ok(Math.abs(disp(half.rgb[0]) - 0.25) < 1 / 255, `50% black over display 0.5 -> ${disp(half.rgb[0]).toFixed(4)}`);
  const mid = (100 / 2) * 200 * 3;
  assert.equal(half.rgb[mid], grey.rgb[mid], 'picture untouched');

  const colored = run('letterbox', grey, { color: '#ff8000' });
  assert.deepEqual(Array.from(colored.rgb.slice(0, 3)), Array.from(new Float32Array(C.hexToLinear('#ff8000'))), 'bar color');

  const clear = synth(200, 100, () => [0.3, 0.3, 0.3], 0);
  const opaque = run('letterbox', clear, {});
  assert.equal(opaque.alpha[0], 1, 'bars are opaque on a transparent layer');
  assert.equal(opaque.alpha[50 * 200 + 100], 0, 'picture alpha untouched');
  const semi = run('letterbox', clear, { opacity: 0.5 });
  assert.ok(Math.abs(semi.alpha[0] - 0.5) < 1e-6, 'semi-transparent bars over transparency');
  assert.deepEqual(Array.from(semi.rgb.slice(0, 3)), [0, 0, 0], 'bar color over a transparent pixel');
});

test('letterbox: preview proxy shows exactly where the full-resolution bars land', () => {
  const big = scene(384, 216), small = LS.image.resize(big, 128, 72);
  for (const p of [{}, { offset: 0.23, opacity: 0.7 }, { aspect: 'custom', custom: 1.3, color: '#336699' }, { aspect: '2.76', offset: -0.4 }]) {
    const full = LS.image.resize(run('letterbox', big, p), 128, 72);
    const prev = run('letterbox', small, p, { sourceWidth: 384, sourceHeight: 216, quality: 'preview' });
    assert.ok(meanDisplayDiff(full, prev) < 0.05, `${JSON.stringify(p)}: ${meanDisplayDiff(full, prev).toFixed(3)} code values`);
  }
});

// ---------------------------------------------------------------------------
// transparency, memory and cost

/** Textured skin-coloured disc on a transparent layer whose hidden RGB comes from hidden(x, y). */
function cutout(w, h, hidden) {
  return synth(w, h, (x, y) => {
    if (Math.hypot(x - w / 2, y - h / 2) >= h * 0.35 + 0.5) return hidden(x, y);
    const f = Math.exp(0.12 * LS.noise.value2(x / 2.5, y / 2.5, 4) + 0.1 * LS.noise.value2(x / 9, y / 9, 5));
    return SKIN.map((c) => c * f);
  }, (x, y) => Math.max(0, Math.min(1, h * 0.35 + 0.5 - Math.hypot(x - w / 2, y - h / 2))));
}
const ALPHA_CASES = [['clarity', {}], ['clarity', { amount: 1 }], ['clarity', { amount: -1, radius: 0.05 }], ['skinSmooth', { amount: 1 }],
  ['skinSmooth', { amount: 1, detail: 0.02 }], ['sharpen', {}], ['sharpen', { amount: 2, radius: 3, threshold: 0 }]];

test('clarity, skinSmooth and sharpen ignore the hidden colour of transparent pixels (no rims on cut-outs)', () => {
  const black = cutout(160, 120, () => [0, 0, 0]), white = cutout(160, 120, () => [1, 1, 1]);
  const noisy = cutout(160, 120, (x, y) => [16 * LS.noise.rand2(x, y, 1), LS.noise.rand2(x, y, 2), 0]);
  for (const [type, p] of ALPHA_CASES) {
    for (const opts of [{}, { sourceWidth: 480, sourceHeight: 360 }]) {
      const a = run(type, black, p, opts), b = run(type, white, p, opts), c = run(type, noisy, p, opts);
      assert.ok(meanDisplayDiff(a, black) > 0.01, `${type} ${JSON.stringify(p)} does something`);
      let mx = 0;
      for (let i = 0; i < 160 * 120; i++) {
        if (!(black.alpha[i] > 0)) continue;                    // every visible pixel, anti-aliased edge included
        for (let k = 3 * i; k < 3 * i + 3; k++) mx = Math.max(mx, Math.abs(disp(a.rgb[k]) - disp(b.rgb[k])), Math.abs(disp(a.rgb[k]) - disp(c.rgb[k])));
      }
      assert.ok(mx * 255 < 0.01, `${type} ${JSON.stringify(p)} ${JSON.stringify(opts)}: visible pixels moved ${(mx * 255).toFixed(2)} code values`);
      assertSane(c, `${type} hidden garbage`);
    }
  }
});

test('alpha weighting gives the opaque result wherever the layer is opaque', () => {
  const opaque = natural(160, 120);
  const holed = opaque.clone();
  holed.alpha = new Float32Array(160 * 120).fill(1);
  for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) holed.alpha[y * 160 + x] = 0;     // a tiny hole in one corner
  for (const [type, p] of ALPHA_CASES) {
    const a = run(type, opaque, p), b = run(type, holed, p);
    let mx = 0;
    for (let y = 40; y < 120; y++) for (let x = 60; x < 160; x++) {
      const i = 3 * (y * 160 + x);
      for (let k = i; k < i + 3; k++) mx = Math.max(mx, Math.abs(a.rgb[k] - b.rgb[k]) / (a.rgb[k] + 1e-3));
    }
    assert.ok(mx < 1e-4, `${type} ${JSON.stringify(p)}: weighted path differs by ${mx.toExponential(2)}`);
  }
});

/** Bytes of typed arrays allocated while fn runs (engine code looks the constructors up at call time). */
function allocatedBytes(fn) {
  const names = ['Float32Array', 'Float64Array', 'Int32Array'], saved = names.map((n) => globalThis[n]);
  let bytes = 0;
  names.forEach((n, k) => {
    globalThis[n] = new Proxy(saved[k], { construct(t, args) { const a = Reflect.construct(t, args); bytes += a.byteLength; return a; } });
  });
  try { fn(); } finally { names.forEach((n, k) => { globalThis[n] = saved[k]; }); }
  return bytes;
}

test('finishing tools stay within ~2 extra full-size buffers, even at their finest settings', () => {
  // 1200 x 900: the smallest clarity radius / skin texture size runs on a full-resolution grid here
  const img = synth(1200, 900, (x, y) => { const f = 1 + 0.2 * Math.sin(x * 0.7) * Math.sin(y * 0.9); return SKIN.map((c) => c * f); });
  const rgbBytes = img.rgb.byteLength;
  const cases = [['clarity', { radius: 0.002 }, 2], ['clarity', {}, 2], ['skinSmooth', { detail: 0.001 }, 2], ['skinSmooth', {}, 2], ['sharpen', { radius: 3 }, 0.8]];
  for (const [type, p, budget] of cases) {
    const ratio = allocatedBytes(() => run(type, img, p)) / rgbBytes - 1;   // minus run()'s own clone
    assert.ok(ratio <= budget, `${type} ${JSON.stringify(p)}: allocated ${ratio.toFixed(2)} full-size RGB buffers`);
  }
  // with transparency (alpha-weighted statistics) the full-resolution skin grid peaks at 24 bytes / pixel
  const cut = cutout(600, 450, () => [0.5, 0.5, 0.5]);
  for (const [type, p] of ALPHA_CASES) {
    const ratio = allocatedBytes(() => run(type, cut, p)) / cut.rgb.byteLength - 1 - 1 / 3;   // minus the clone (rgb + alpha)
    assert.ok(ratio <= 2.1, `${type} ${JSON.stringify(p)} with alpha: allocated ${ratio.toFixed(2)} full-size RGB buffers`);
  }
});

test('skinSmooth keeps big images off the per-pixel skin key (cost at the smallest texture size)', () => {
  const w = 2100, h = 2100, img = LS.image.create(w, h);     // 4.4 MP: 0.001 x unit = 1.5 px
  for (let i = 0; i < w * h; i++) { const f = 1 + 0.1 * Math.sin(i * 0.37); img.rgb[3 * i] = SKIN[0] * f; img.rgb[3 * i + 1] = SKIN[1] * f; img.rgb[3 * i + 2] = SKIN[2] * f; }
  const masks = LS.masks, skin = masks.skinWeight;
  let calls = 0;
  masks.skinWeight = function () { calls++; return skin.apply(this, arguments); };
  try { run('skinSmooth', img, { detail: 0.001 }); } finally { masks.skinWeight = skin; }
  assert.ok(calls > 0 && calls <= Math.ceil(w / 2) * Math.ceil(h / 2), `skin key evaluated ${calls} times for ${w * h} pixels`);
});

// ---------------------------------------------------------------------------
// robustness

test('finishing tools survive tiny images, extreme values and alpha', () => {
  const strong = { clarity: { amount: -1, radius: 0.1 }, skinSmooth: { amount: 1, detail: 0.02, range: 2 }, sharpen: { amount: 2, radius: 3, threshold: 0 }, letterbox: { aspect: 'custom', custom: 4, opacity: 0.6, offset: 0.5 } };
  const sizes = [[1, 1], [2, 1], [1, 2], [3, 2], [5, 3], [17, 1]];
  for (const type of TYPES) {
    for (const [w, h] of sizes) {
      for (const p of [{}, strong[type], { ...strong[type], amount: 1 }]) {
        const img = synth(w, h, (x, y) => [((x * 7 + y * 3) % 5) / 4 * 16, 0.5 * ((x + y) % 2), 0], (x) => (x % 2 ? 0.5 : 1));
        const out = run(type, img, p);
        assert.equal(out.rgb.length, w * h * 3);
        assertSane(out, `${type} ${w}x${h} ${JSON.stringify(p)}`);
        if (type !== 'letterbox') assert.equal(maxAbs(out.alpha, img.alpha), 0, `${type} leaves alpha alone`);
      }
    }
    // NaN-free on non-finite input garbage is not required, but zeros and 16s are.
    const ext = synth(40, 30, (x, y) => ((x + y) % 3 === 0 ? [16, 16, 16] : (x + y) % 3 === 1 ? [0, 0, 0] : [16, 0, 1e-6]));
    assertSane(run(type, ext, strong[type]), `${type} extremes`);
  }
});

test('finishing tools are deterministic and work through LS.render', () => {
  const look = LS.look.create('finish');
  LS.look.addTool(look, 'skinSmooth', 'subject', {});
  LS.look.addTool(look, 'clarity', 'subject', {});
  LS.look.addTool(look, 'sharpen', 'post', {});
  LS.look.addTool(look, 'letterbox', 'post', {});
  const src = scene(192, 108);
  const a = LS.render(src, look), b = LS.render(src, look);
  assert.equal(maxAbs(a.rgb, b.rgb), 0);
  assertSane(a, 'render');
  assert.ok(meanDisplayDiff(a, src) > 1, 'the look does something');
});
