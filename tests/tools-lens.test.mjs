// Behavioural tests for the Lens tools (engine/src/tools/50-lens.js):
// vignette, edgeSoftness, swingTilt, lensDistortion, chromaticAberration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadEngine, makeScene } from './_load.mjs';

const LS = loadEngine();
const TYPES = ['vignette', 'edgeSoftness', 'swingTilt', 'lensDistortion', 'chromaticAberration'];

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function ctxFor(img, opts) {
  return Object.assign(Object.create(LS.makeContext(img.width, img.height, opts)), { seed: 1 });
}
/** Runs a tool's spatial() directly on img (mutates it) with normalized params. */
function run(type, img, params, ctxOpts) {
  const def = LS.getTool(type);
  def.spatial(img, LS.params.normalize(def, params || {}), ctxFor(img, ctxOpts));
  return img;
}
function flat(w, h, rgb, withAlpha) {
  const img = LS.image.create(w, h, withAlpha);
  for (let i = 0; i < w * h; i++) { img.rgb[i * 3] = rgb[0]; img.rgb[i * 3 + 1] = rgb[1]; img.rgb[i * 3 + 2] = rgb[2]; }
  return img;
}
/** 1-px checkerboard of two greys (neutral), the hardest content for blur tests. */
function checker(w, h, lo = 0.05, hi = 0.8) {
  const img = LS.image.create(w, h, false);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = (x + y) & 1 ? hi : lo, o = (y * w + x) * 3;
    img.rgb[o] = img.rgb[o + 1] = img.rgb[o + 2] = v;
  }
  return img;
}
/** Scene from tests/_load.mjs as an LS.Image (no alpha unless asked). */
function scene(w, h, keepAlpha) {
  const s = makeScene(LS, w, h);
  const img = LS.image.fromInterleaved(s.data, w, h, { components: 4 });
  if (!keepAlpha) img.alpha = null;
  return img;
}
const px = (img, x, y, c = 1) => img.rgb[(y * img.width + x) * 3 + c];
/** Local contrast (std of green) in a box — high for sharp checker, ~0 when blurred. */
function boxStd(img, x0, y0, bw, bh) {
  let s = 0, s2 = 0, n = 0;
  for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) { const v = px(img, x, y); s += v; s2 += v * v; n++; }
  const m = s / n;
  return Math.sqrt(Math.max(0, s2 / n - m * m));
}
function allFiniteNonNeg(img) {
  for (const v of img.rgb) if (!Number.isFinite(v) || v < 0) return false;
  if (img.alpha) for (const a of img.alpha) if (!(a >= 0 && a <= 1)) return false;
  return true;
}
/** Mean / 99th percentile display-space difference between two equal-size images. */
function displayDiff(a, b) {
  const errs = new Float64Array(a.rgb.length);
  let s = 0;
  for (let i = 0; i < a.rgb.length; i++) { errs[i] = Math.abs(LS.color.encode01(a.rgb[i]) - LS.color.encode01(b.rgb[i])); s += errs[i]; }
  errs.sort();
  return { mean: s / errs.length, p99: errs[Math.floor(errs.length * 0.99)], max: errs[errs.length - 1] };
}
/** Weighted centroid of channel c over a window. */
function centroid(img, c, x0, y0, x1, y1, base = 0) {
  let s = 0, sx = 0, sy = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const v = Math.max(0, img.rgb[(y * img.width + x) * 3 + c] - base);
    s += v; sx += v * (x + 0.5); sy += v * (y + 0.5);
  }
  return { x: sx / s, y: sy / s, mass: s };
}

// ---------------------------------------------------------------------------
// catalog contract
// ---------------------------------------------------------------------------
test('lens tools match the ENGINE.md catalog (types, stages, keys, ranges, defaults)', () => {
  const spec = {
    vignette: { stages: ['lens', 'post'], params: { amount: [-4, 2, -1], size: [0.1, 1.6, 0.8], softness: [0.05, 2, 0.7], roundness: [0, 1, 0.5], center: { x: 0.5, y: 0.5 }, color: '#000000' } },
    edgeSoftness: { stages: ['lens'], params: { amount: [0, 0.05, 0.01], size: [0.1, 1.5, 0.6], softness: [0.05, 1.5, 0.6], roundness: [0, 1, 0.5], center: { x: 0.5, y: 0.5 } } },
    swingTilt: { stages: ['lens'], params: { center: { x: 0.5, y: 0.5 }, angle: [-90, 90, 0], focus: [0, 1, 0.15], falloff: [0.02, 1, 0.35], blur: [0, 0.05, 0.015] } },
    lensDistortion: { stages: ['lens'], params: { amount: [-1, 1, 0], zoom: [0.5, 2, 1], autoScale: true } },
    chromaticAberration: { stages: ['lens'], params: { amount: [0, 1, 0.3], red: [-1, 1, 0.5], green: [-1, 1, 0], blue: [-1, 1, -0.5], falloff: [0.5, 3, 1.5], center: { x: 0.5, y: 0.5 } } },
  };
  const icons = { vignette: 'vignette', edgeSoftness: 'edge', swingTilt: 'tilt', lensDistortion: 'distortion', chromaticAberration: 'aberration' };
  for (const type of TYPES) {
    const d = LS.getTool(type), s = spec[type];
    assert.ok(d, `${type} registered`);
    assert.equal(d.kind, 'spatial', `${type} is spatial`);
    assert.equal(d.group, 'Lens');
    assert.equal(d.icon, icons[type]);
    assert.deepEqual(d.stages, s.stages, `${type} stages`);
    assert.equal(d.defaultStage, s.stages[0]);
    assert.deepEqual(d.params.map((p) => p.key).sort(), Object.keys(s.params).sort(), `${type} param keys`);
    for (const p of d.params) {
      const want = s.params[p.key];
      assert.ok(p.label, `${type}.${p.key} label`);
      if (Array.isArray(want)) {
        assert.equal(p.type, 'number');
        assert.deepEqual([p.min, p.max, p.default], want, `${type}.${p.key} range/default`);
      } else if (typeof want === 'boolean') {
        assert.equal(p.type, 'bool'); assert.equal(p.default, want);
      } else if (typeof want === 'string') {
        assert.equal(p.type, 'color'); assert.equal(p.default, want);
      } else {
        assert.equal(p.type, 'point'); assert.deepEqual(LS.params.defaults(d)[p.key], want);
      }
    }
    assert.equal(typeof LS.look.toolSummary(LS.look.createTool(type)), 'string');
  }
});

test('identity settings are detected and leave pixels bit-exact', () => {
  const neutral = { vignette: { amount: 0 }, edgeSoftness: { amount: 0 }, swingTilt: { blur: 0 }, lensDistortion: {}, chromaticAberration: { amount: 0 } };
  const ca = LS.getTool('chromaticAberration');
  assert.ok(ca.isIdentity(LS.params.normalize(ca, { amount: 1, red: 0, green: 0, blue: 0 })), 'chromaticAberration: no channel shifted is identity too');
  for (const type of TYPES) {
    const def = LS.getTool(type), p = LS.params.normalize(def, neutral[type]);
    assert.ok(def.isIdentity(p), `${type}: isIdentity at neutral settings`);
    for (const alpha of [false, true]) {
      const img = scene(64, 40, alpha), ref = img.clone();
      def.spatial(img, p, ctxFor(img));
      assert.deepEqual(img.rgb, ref.rgb, `${type}: rgb untouched`);
      if (alpha) assert.deepEqual(img.alpha, ref.alpha, `${type}: alpha untouched`);
    }
  }
  for (const type of ['vignette', 'edgeSoftness', 'swingTilt', 'chromaticAberration']) {
    const def = LS.getTool(type);
    assert.ok(!def.isIdentity(LS.params.defaults(def)), `${type}: defaults do something`);
  }
  assert.ok(LS.getTool('lensDistortion').isIdentity(LS.params.defaults(LS.getTool('lensDistortion'))), 'lensDistortion: defaults are identity');
  assert.ok(!LS.getTool('lensDistortion').isIdentity({ amount: 0, zoom: 1.2, autoScale: true }), 'zoom alone is not identity');
});

test('summaries read well', () => {
  const sum = (type, params) => LS.look.toolSummary(LS.look.createTool(type, undefined, params));
  assert.equal(sum('vignette', {}), '-1.00 stops');
  assert.match(sum('vignette', { amount: 0.5, color: '#ff8800' }), /^\+0\.50 stops, tinted$/);
  assert.equal(sum('edgeSoftness', {}), 'Blur 1.0%');
  assert.equal(sum('swingTilt', { angle: 30 }), 'Blur 1.5%, 30°');
  assert.equal(sum('lensDistortion', { amount: 0.3 }), 'Barrel 30%');
  assert.equal(sum('lensDistortion', { amount: -0.5, zoom: 1.2 }), 'Pincushion 50%, 1.20x');
  assert.equal(sum('chromaticAberration', {}), '30%');
  // The channel that stands out from the other two names the fringes.
  assert.equal(sum('chromaticAberration', { red: 0.9, blue: -0.1 }), '30% red/cyan');
  assert.equal(sum('chromaticAberration', { amount: 0.5, red: 0.5, green: 0.5, blue: -0.5 }), '50% blue/yellow');
  assert.equal(sum('chromaticAberration', { red: 0.4, green: -0.6, blue: 0.4 }), '30% green/magenta');
  assert.equal(sum('chromaticAberration', { red: 0.6, blue: -0.4 }), '30%', 'at the old Balance\'s -20% the fringes are still both');
  assert.equal(sum('chromaticAberration', { balance: -0.5 }), '30% red/cyan', 'a look saved with Balance reads the same');
  assert.equal(sum('chromaticAberration', { balance: 0.5 }), '30% blue/yellow');
});

// ---------------------------------------------------------------------------
// vignette
// ---------------------------------------------------------------------------
test('vignette: exposure in stops weighted by the radial mask; center untouched; neutral stays neutral', () => {
  const W = 300, H = 200, g = 0.18;
  for (const params of [{}, { amount: -2.5, size: 0.5, softness: 1.1, roundness: 1, center: { x: 0.4, y: 0.6 } }, { amount: 1.5, roundness: 0 }]) {
    const p = LS.params.normalize(LS.getTool('vignette'), params);
    const img = run('vignette', flat(W, H, [g, g, g]), p);
    const mask = LS.masks.radial({ cx: p.center.x, cy: p.center.y, radius: p.size, softness: p.softness, roundness: p.roundness }, W, H);
    for (let y = 0; y < H; y += 7) for (let x = 0; x < W; x += 7) {
      const want = g * Math.pow(2, p.amount * mask((x + 0.5) / W, (y + 0.5) / H));
      for (let c = 0; c < 3; c++) assert.ok(Math.abs(px(img, x, y, c) - want) <= 1e-6 * Math.max(1, want), `(${x},${y}) ${px(img, x, y, c)} vs ${want}`);
    }
  }
  const def = run('vignette', flat(W, H, [g, g, g]), {});
  assert.equal(px(def, W / 2, H / 2), Math.fround(g), 'center is untouched at defaults');
  assert.ok(px(def, 0, 0) < g * 0.6, 'corner is darker (about -0.9 stop at defaults)');
});

test('vignette: monotonic along the radius and in amount; full mask gives exactly `amount` stops', () => {
  const W = 400, H = 260, g = 0.3;
  const img = run('vignette', flat(W, H, [g, g, g]), { amount: -2 });
  let prev = Infinity;
  for (let t = 0; t <= 1; t += 0.01) {
    const x = Math.min(W - 1, Math.floor(W / 2 + t * (W / 2))), y = Math.min(H - 1, Math.floor(H / 2 + t * (H / 2)));
    const v = px(img, x, y);
    assert.ok(v <= prev + 1e-7, `luminance never increases toward the corner (t=${t.toFixed(2)})`);
    prev = v;
  }
  let last = Infinity;
  for (const amount of [0, -0.5, -1, -2, -4]) {
    const v = px(run('vignette', flat(W, H, [g, g, g]), { amount }), 2, 2);
    assert.ok(v < last || amount === 0, `amount ${amount} darker than the previous`);
    last = v;
  }
  // Small hard vignette: the corners are fully inside the mask.
  for (const amount of [-2, -0.75, 1, 2]) {
    const v = px(run('vignette', flat(W, H, [g, g, g]), { amount, size: 0.1, softness: 0.05 }), 0, 0);
    assert.ok(Math.abs(v / g - Math.pow(2, amount)) < 1e-5, `corner gain for ${amount} stops`);
  }
});

test('vignette: smooth falloff without steps (no banding source)', () => {
  const W = 2000, H = 8, g = 0.5, amount = -4, softness = 0.5;
  const img = run('vignette', flat(W, H, [g, g, g]), { amount, size: 0.3, softness, roundness: 1 });
  let maxStep = 0, maxCurv = 0;
  for (let x = 1; x < W - 1; x++) {
    const a = px(img, x - 1, 4), b = px(img, x, 4), c = px(img, x + 1, 4);
    maxStep = Math.max(maxStep, Math.abs(c - b));
    maxCurv = Math.max(maxCurv, Math.abs(c - 2 * b + a));
  }
  // Analytic bounds for g * 2^(amount * smoothstep) over a ramp `softness` half-diagonals wide:
  // any banding-like step would exceed the curvature bound by orders of magnitude.
  const width = softness * 0.5 * Math.hypot(W, H), k = Math.abs(amount) * Math.LN2;
  const slope = g * k * 1.5 / width, curv = g * (k * k * (1.5 / width) ** 2 + k * 6 / width ** 2);
  assert.ok(maxStep <= slope * 1.05, `adjacent pixels differ by ${maxStep} (bound ${slope})`);
  assert.ok(maxCurv <= curv * 1.05, `second difference ${maxCurv} (bound ${curv})`);
  assert.ok(maxStep > slope * 0.2, 'the ramp is actually there');
});

test('vignette: a color fades the edges toward it; positive amounts add a glow of it', () => {
  const W = 240, H = 160, g = 0.2;
  const p = { size: 0.1, softness: 0.05 };   // full mask at the corners
  const black = run('vignette', flat(W, H, [g, g, g]), { ...p, amount: -1 });
  const white = run('vignette', flat(W, H, [g, g, g]), { ...p, amount: -1, color: '#ffffff' });
  assert.ok(Math.abs(px(black, 0, 0) - g / 2) < 1e-6);
  assert.ok(Math.abs(px(white, 0, 0) - (g / 2 + 0.5)) < 1e-6, 'halfway to white at -1 stop');
  const blue = run('vignette', flat(W, H, [g, g, g]), { ...p, amount: -2, color: '#2040c0' });
  const col = LS.color.hexToLinear('#2040c0');
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(px(blue, 0, 0, c) - (g * 0.25 + col[c] * 0.75)) < 1e-6, 'mix toward the color');
  assert.ok(px(blue, 0, 0, 2) > px(blue, 0, 0, 0) * 2, 'corner turns blue');
  const glow = run('vignette', flat(W, H, [g, g, g]), { ...p, amount: 1, color: '#ff8000' });
  const plain = run('vignette', flat(W, H, [g, g, g]), { ...p, amount: 1 });
  assert.ok(Math.abs(px(plain, 0, 0) - 2 * g) < 1e-6, '+1 stop without color');
  assert.ok(px(glow, 0, 0, 0) > px(plain, 0, 0, 0) && px(glow, 0, 0, 2) <= px(plain, 0, 0, 2) + 1e-6, 'orange glow added');
  assert.equal(px(glow, W / 2, H / 2), Math.fround(g), 'center untouched');
});

test('vignette: follows its center and keeps alpha', () => {
  const W = 200, H = 120, g = 0.4;
  const img = run('vignette', flat(W, H, [g, g, g], true), { amount: -3, center: { x: 0.2, y: 0.3 }, size: 0.5, softness: 0.6 });
  assert.equal(px(img, 40, 36), Math.fround(g), 'new center untouched');
  assert.ok(px(img, W - 1, H - 1) < px(img, 0, 0), 'far corner darker than the near corner');
  assert.ok(img.alpha.every((a) => a === 1), 'alpha untouched');
});

// ---------------------------------------------------------------------------
// edge softness + swing/tilt (variable blur)
// ---------------------------------------------------------------------------
test('edgeSoftness: sharp center is bit-exact, edges are blurred, stronger with amount', () => {
  const W = 240, H = 160, ref = checker(W, H);
  const p = LS.params.normalize(LS.getTool('edgeSoftness'), { amount: 0.02 });
  const img = run('edgeSoftness', ref.clone(), p);
  const dist = LS.masks.radialDistance({ cx: 0.5, cy: 0.5, roundness: p.roundness }, W, H);
  let inside = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (dist((x + 0.5) / W, (y + 0.5) / H) < p.size - p.softness / 2) {
      inside++;
      for (let c = 0; c < 3; c++) assert.equal(px(img, x, y, c), px(ref, x, y, c));
    }
  }
  assert.ok(inside > 1000, 'there is a sharp center');
  const sharp = boxStd(ref, 0, 0, 12, 12);
  let prev = sharp;
  for (const amount of [0.005, 0.01, 0.02, 0.05]) {
    const s = boxStd(run('edgeSoftness', ref.clone(), { amount }), 0, 0, 12, 12);
    assert.ok(s < prev, `corner contrast drops with amount ${amount}: ${s}`);
    prev = s;
  }
  assert.ok(prev < sharp * 0.02, 'max amount wipes out 1-px detail at the corners');
});

test('variable blur: flat stays flat, neutral stays neutral, mass is preserved', () => {
  for (const [type, params] of [['edgeSoftness', { amount: 0.05, size: 0.2 }], ['swingTilt', { blur: 0.05, focus: 0, falloff: 0.1 }]]) {
    const f = run(type, flat(181, 97, [0.3, 0.3, 0.3]), params);
    for (const v of f.rgb) assert.ok(Math.abs(v - 0.3) < 1e-5, `${type}: flat field stays flat (${v})`);
    const ref = checker(181, 97), img = run(type, ref.clone(), params);
    let sumA = 0, sumB = 0;
    for (let i = 0; i < img.rgb.length; i += 3) {
      assert.ok(Math.abs(img.rgb[i] - img.rgb[i + 1]) < 1e-6 && Math.abs(img.rgb[i + 2] - img.rgb[i + 1]) < 1e-6, `${type}: grey stays grey`);
      sumA += ref.rgb[i]; sumB += img.rgb[i];
    }
    assert.ok(Math.abs(sumA - sumB) / sumA < 0.01, `${type}: average brightness preserved`);
  }
});

test('variable blur: a blurred point keeps its exact position, mass and sigma (pyramid accuracy)', () => {
  // Focus band far outside the frame: the whole image gets the maximum blur.
  for (const [W, H, blur] of [[640, 427, 0.02], [601, 397, 0.03], [333, 211, 0.012]]) {
    const unit = 0.5 * Math.hypot(W, H), sigma = blur * unit, img = LS.image.create(W, H, false);
    const pts = [[Math.floor(W / 2), Math.floor(H / 2)], [Math.floor(W / 3) + 1, Math.floor(H / 3)], [Math.floor(W * 0.7), Math.floor(H * 0.6) + 1]];
    for (const [x, y] of pts) img.rgb[(y * W + x) * 3 + 1] = 1;
    run('swingTilt', img, { blur, focus: 0, falloff: 0.02, center: { x: 0.5, y: -1 } });
    for (const [x0, y0] of pts) {
      const R = Math.ceil(sigma * 3.5);
      let s = 0, sx = 0, sy = 0, sxx = 0;
      for (let y = y0 - R; y <= y0 + R; y++) for (let x = x0 - R; x <= x0 + R; x++) {
        const v = px(img, x, y); s += v; sx += v * (x - x0); sy += v * (y - y0); sxx += v * (x - x0) * (x - x0);
      }
      const cx = sx / s, cy = sy / s, sd = Math.sqrt(sxx / s - cx * cx);
      assert.ok(Math.abs(cx) < 0.02 && Math.abs(cy) < 0.02, `${W}x${H}: centroid (${cx}, ${cy}) stays on the point`);
      assert.ok(Math.abs(s - 1) < 0.01, `${W}x${H}: mass ${s}`);
      assert.ok(Math.abs(sd / sigma - 1) < 0.03, `${W}x${H}: sigma ${sd} vs ${sigma}`);
    }
  }
});

test('variable blur: full blur equals an exact mirrored-border Gaussian, borders included (odd sizes, strips)', () => {
  // Infinite mirror (period 2n): the zero-flux border, also right when the blur is wider than the image.
  const refl = (i, n) => { const p = 2 * n; i = ((i % p) + p) % p; return i < n ? i : p - 1 - i; };
  function exact(src, w, h, sigma) {
    const R = Math.ceil(sigma * 4), k = [];
    let sum = 0;
    for (let i = -R; i <= R; i++) { k.push(Math.exp(-i * i / (2 * sigma * sigma))); sum += k[k.length - 1]; }
    const tmp = new Float64Array(src.length), out = new Float64Array(src.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      let a = 0; for (let i = -R; i <= R; i++) a += k[i + R] * src[(y * w + refl(x + i, w)) * 3 + c];
      tmp[(y * w + x) * 3 + c] = a / sum;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      let a = 0; for (let i = -R; i <= R; i++) a += k[i + R] * tmp[(refl(y + i, h) * w + x) * 3 + c];
      out[(y * w + x) * 3 + c] = a / sum;
    }
    return out;
  }
  // The 1200x40 strip has a blur (sigma 30 px) almost as tall as the image itself.
  for (const [W, H, blur] of [[301, 187, 0.05], [257, 129, 0.02], [1200, 40, 0.05]]) {
    const src = scene(W, H), sigma = blur * 0.5 * Math.hypot(W, H);
    const img = run('swingTilt', src.clone(), { blur, focus: 0, falloff: 0.02, center: { x: 0.5, y: -1 } });
    const ref = exact(src.rgb, W, H, sigma);
    let worst = 0, edgeWorst = 0, mean = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
      const i = (y * W + x) * 3 + c, e = Math.abs(LS.color.encode01(img.rgb[i]) - LS.color.encode01(ref[i])) * 255;
      worst = Math.max(worst, e); mean += e;
      if (x < 3 || y < 3 || x >= W - 3 || y >= H - 3) edgeWorst = Math.max(edgeWorst, e);
    }
    mean /= W * H * 3;
    // The synthetic scene has hard, full-range edges (worst case for the pyramid approximation).
    assert.ok(mean < 0.2, `${W}x${H} sigma ${sigma.toFixed(1)}: mean error ${mean.toFixed(3)} code values`);
    assert.ok(worst < 2.5, `${W}x${H} sigma ${sigma.toFixed(1)}: max error ${worst.toFixed(2)} code values`);
    assert.ok(edgeWorst < 2.5, `${W}x${H}: border error ${edgeWorst.toFixed(2)} code values`);
  }
});

test('variable blur: sub-pixel blurs keep their full variance (small blurs, preview proxies)', () => {
  // A plainly sampled Gaussian of sigma 0.35 px only has variance 0.033 (it acts like 0.18 px).
  for (const sigma of [0.35, 0.5, 0.7, 1.2]) {
    const W = 201, H = 151, unit = 0.5 * Math.hypot(W, H), img = LS.image.create(W, H, false);
    img.rgb[(75 * W + 100) * 3 + 1] = 1;
    run('swingTilt', img, { blur: sigma / unit, focus: 0, falloff: 0.02, center: { x: 0.5, y: -1 } });
    let s = 0, sxx = 0, syy = 0;
    for (let y = 65; y <= 85; y++) for (let x = 90; x <= 110; x++) { const v = px(img, x, y); s += v; sxx += v * (x - 100) ** 2; syy += v * (y - 75) ** 2; }
    assert.ok(Math.abs(s - 1) < 1e-4, `sigma ${sigma}: mass ${s}`);
    assert.ok(Math.abs(sxx / s / (sigma * sigma) - 1) < 0.02 && Math.abs(syy / s / (sigma * sigma) - 1) < 0.02,
      `sigma ${sigma}: variance ${(sxx / s).toFixed(4)} / ${(syy / s).toFixed(4)}, want ${(sigma * sigma).toFixed(4)}`);
  }
});

test('variable blur: small preview proxies match the final render (same blur ladder, small blurs not skipped)', () => {
  // Band-limited texture, so the comparison measures the blur and not resampling aliasing.
  const W = 960, H = 720, full = LS.image.create(W, H, false);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = 0.18 * Math.exp(1.2 * LS.noise.value2((x + 0.5) / W * 18, (y + 0.5) / H * 13.5, 3)), o = (y * W + x) * 3;
    full.rgb[o] = v; full.rgb[o + 1] = v * 0.8; full.rgb[o + 2] = v * 0.6;
  }
  // 1/8 and 1/10 previews of a 7.7k px wide original; at 1/10 the 0.003 blur is below 0.3 proxy px.
  for (const f of [8, 10]) {
    const pw = W / f, ph = H / f, proxy = LS.image.resize(full, pw, ph);
    for (const [type, params] of [['edgeSoftness', {}], ['edgeSoftness', { amount: 0.003 }], ['swingTilt', { blur: 0.004, falloff: 0.5 }]]) {
      const A = LS.image.resize(run(type, full.clone(), params), pw, ph);
      const P = run(type, proxy.clone(), params, { sourceWidth: W, sourceHeight: H, quality: 'preview' });
      const d = displayDiff(A, P);
      assert.ok(d.mean * 255 < 0.1 && d.max * 255 < 2, `${type} ${JSON.stringify(params)} at 1/${f}: mean ${(d.mean * 255).toFixed(3)}, max ${(d.max * 255).toFixed(2)} code values`);
    }
  }
});

/** Bytes of typed arrays allocated (not views) while fn runs; the engine runs in this realm. */
function allocatedBytes(fn) {
  const real = [globalThis.Float32Array, globalThis.Float64Array, globalThis.Int32Array];
  let bytes = 0;
  const wrap = (T) => new Proxy(T, { construct(t, args) { const a = new t(...args); if (!(args[0] instanceof ArrayBuffer)) bytes += a.byteLength; return a; } });
  [globalThis.Float32Array, globalThis.Float64Array, globalThis.Int32Array] = real.map(wrap);
  try { fn(); } finally { [globalThis.Float32Array, globalThis.Float64Array, globalThis.Int32Array] = real; }
  return bytes;
}

test('variable blur: very wide or tall images keep memory bounded and the mean exact', () => {
  for (const [W, H, tol] of [[1200, 40, 1e-3], [40, 1200, 1e-3], [6000, 64, 1e-3], [6000, 60, 0.1]]) {
    const img = LS.image.create(W, H, false);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3, v = (y < H / 4 || x < W / 4 ? 0.9 : 0.05) + ((x * 13 + y * 7) % 7) * 0.01;
      img.rgb[o] = img.rgb[o + 1] = img.rgb[o + 2] = v;
    }
    let s0 = 0; for (let i = 0; i < img.rgb.length; i += 3) s0 += img.rgb[i];
    const bytes = allocatedBytes(() => run('swingTilt', img, { blur: 0.05, focus: 0, falloff: 0.02, center: { x: 0.5, y: -3 } }));
    let s1 = 0; for (let i = 0; i < img.rgb.length; i += 3) s1 += img.rgb[i];
    // The blur is as wide as the strip is short: a clamped border used to brighten such strips by up to 84%.
    assert.ok(Math.abs(s1 / s0 - 1) < tol, `${W}x${H}: mean changed by ${((s1 / s0 - 1) * 100).toFixed(3)}%`);
    // Cumulative allocations incl. short-lived temporaries (peak is lower); margins that grew with
    // the blur used to allocate 5.5-12x here (and 8x for a 20000x300 panorama).
    assert.ok(bytes < 4 * W * H * 12, `${W}x${H}: allocated ${(bytes / (W * H * 12)).toFixed(2)}x the image's RGB buffer`);
    assert.ok(allFiniteNonNeg(img));
  }
});

test('variable blur: nothing is built when the whole frame stays sharp', () => {
  const W = 400, H = 300, ref = checker(W, H);
  for (const [type, params] of [['swingTilt', { focus: 1, blur: 0.05 }], ['edgeSoftness', { amount: 0.05, size: 1.5, softness: 0.05 }]]) {
    const img = ref.clone();
    const bytes = allocatedBytes(() => run(type, img, params));
    assert.deepEqual(img.rgb, ref.rgb, `${type}: untouched`);
    assert.ok(bytes <= W * 4, `${type}: allocated ${bytes} bytes for a no-op`);
  }
});

test('swingTilt: focus band stays sharp, blur grows with distance, angle rotates the band', () => {
  const W = 300, H = 200, ref = checker(W, H), unit = 0.5 * Math.hypot(W, H);
  const p = { focus: 0.1, falloff: 0.3, blur: 0.02 };
  const img = run('swingTilt', ref.clone(), p);
  const band = Math.floor(0.1 * unit) - 1;
  for (let y = H / 2 - band; y < H / 2 + band; y++) for (let x = 0; x < W; x++) assert.equal(px(img, x, y), px(ref, x, y), `row ${y} in focus`);
  let prev = Infinity;
  for (let y = H / 2 + band; y + 6 <= H; y += 6) {
    const s = boxStd(img, 100, y, 100, 6);
    assert.ok(s <= prev + 1e-6, `contrast falls away from the band (row ${y})`);
    prev = s;
  }
  assert.ok(boxStd(img, 100, H - 8, 100, 8) < 0.05 * boxStd(ref, 100, H - 8, 100, 8), 'bottom is blurred');
  // 90 degrees: the band is vertical through the center.
  const v = run('swingTilt', ref.clone(), { ...p, angle: 90 });
  assert.equal(px(v, W / 2, 2), px(ref, W / 2, 2), 'top-center sharp with a vertical band');
  assert.ok(boxStd(v, 0, 90, 10, 20) < 0.1 * boxStd(ref, 0, 90, 10, 20), 'left edge blurred with a vertical band');
  // Moving the focus point moves the band.
  const moved = run('swingTilt', ref.clone(), { ...p, center: { x: 0.5, y: 0.85 } });
  assert.equal(px(moved, 50, Math.floor(0.85 * H)), px(ref, 50, Math.floor(0.85 * H)), 'band follows the focus point');
  assert.ok(boxStd(moved, 100, H / 2 - 10, 100, 6) < boxStd(ref, 100, H / 2 - 10, 100, 6) * 0.5, 'old band area is now blurred');
});

test('variable blur with alpha: transparent pixels do not bleed, alpha is kept', () => {
  const W = 160, H = 100;
  for (const [type, params] of [['edgeSoftness', { amount: 0.05, size: 0.1, softness: 0.1 }], ['swingTilt', { blur: 0.05, focus: 0, falloff: 0.05, center: { x: 0.5, y: -1 } }]]) {
    const img = LS.image.create(W, H, true);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, opaque = x < W / 2;
      img.alpha[i] = opaque ? 1 : 0;
      img.rgb[i * 3] = opaque ? 0.8 : 0; img.rgb[i * 3 + 1] = opaque ? 0 : 1; img.rgb[i * 3 + 2] = 0;   // hidden green
    }
    const alpha0 = new Float32Array(img.alpha);
    run(type, img, params);
    assert.deepEqual(img.alpha, alpha0, `${type}: alpha unchanged`);
    for (let y = 0; y < H; y++) for (let x = 0; x < W / 2; x++) {
      assert.ok(px(img, x, y, 1) < 1e-4, `${type}: no hidden green at (${x},${y})`);
      assert.ok(Math.abs(px(img, x, y, 0) - 0.8) < 1e-4, `${type}: opaque red stays red`);
    }
    assert.ok(allFiniteNonNeg(img));
  }
});

// ---------------------------------------------------------------------------
// lens distortion
// ---------------------------------------------------------------------------
/** Row position (brightness centroid) of a bright horizontal line at column x, searched in [y0, y1). */
function lineY(img, x, y0, y1) {
  let s = 0, sy = 0;
  for (let y = y0; y < y1; y++) { const d = Math.max(0, px(img, x, y) - 0.05); s += d; sy += d * (y + 0.5); }
  return sy / s;
}
/** Dark frame with one bright 2-px horizontal line (empty/black areas then don't count as line). */
function lineImage(W, H, yLine) {
  const img = flat(W, H, [0.05, 0.05, 0.05]);
  for (let y = yLine; y < yLine + 2; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 3; img.rgb[o] = img.rgb[o + 1] = img.rgb[o + 2] = 0.9; }
  return img;
}

test('lensDistortion: barrel bows lines outward, pincushion inward, stronger with |amount|', () => {
  const W = 400, H = 300, yl = 50;
  let prevBow = 0;
  for (const amount of [0.3, 0.6, 1]) {
    const img = run('lensDistortion', lineImage(W, H, yl), { amount, autoScale: false });
    const mid = lineY(img, W / 2, 0, 120), edge = lineY(img, 30, 0, 140);
    const bow = edge - mid;
    assert.ok(bow > 1, `barrel ${amount}: line ends sit closer to the center than its middle (bow ${bow})`);
    assert.ok(bow > prevBow, 'bow grows with amount');
    prevBow = bow;
  }
  prevBow = 0;
  for (const amount of [-0.3, -0.6, -1]) {
    const img = run('lensDistortion', lineImage(W, H, yl), { amount, autoScale: false });
    const mid = lineY(img, W / 2, 0, 120), edge = lineY(img, 30, 0, 120);
    const bow = mid - edge;
    assert.ok(bow > 1, `pincushion ${amount}: line ends pulled outward (bow ${bow})`);
    assert.ok(bow > prevBow, 'bow grows with |amount|');
    prevBow = bow;
  }
});

test('lensDistortion: autoScale fills the frame exactly; empty areas are black without alpha, transparent with it', () => {
  const W = 300, H = 200;
  for (const amount of [1, 0.4, -0.4, -1]) {
    const img = run('lensDistortion', flat(W, H, [0.7, 0.7, 0.7]), { amount });
    for (let i = 0; i < img.rgb.length; i++) assert.ok(Math.abs(img.rgb[i] - 0.7) < 1e-5, `amount ${amount}: no empty border (${img.rgb[i]} at ${i})`);
    // ...and it is a tight fit: 3% less zoom shows empty pixels.
    const loose = run('lensDistortion', flat(W, H, [0.7, 0.7, 0.7]), { amount, zoom: 0.97 });
    assert.ok(loose.rgb.some((v) => v < 0.35), `amount ${amount}: fit is tight`);
  }
  // Barrel without autoScale pulls the whole border inward ("pillow"), most at the corners.
  const pillow = run('lensDistortion', flat(W, H, [0.7, 0.7, 0.7]), { amount: 1, autoScale: false });
  assert.equal(px(pillow, 0, 0), 0, 'barrel without autoScale leaves black corners');
  assert.equal(px(pillow, 15, 15), 0, 'the empty area is deep at the corners');
  assert.ok(Math.abs(px(pillow, W / 2, 15) - 0.7) < 1e-5, '...and shallow at the edge midpoints');
  const zoomed = run('lensDistortion', flat(W, H, [0.7, 0.7, 0.7], true), { zoom: 0.6 });
  assert.equal(zoomed.alpha[0], 0, 'zoomed-out border is transparent with alpha');
  assert.equal(px(zoomed, 0, 0), 0, 'and carries no stale color');
  assert.equal(zoomed.alpha[(H / 2) * W + W / 2], 1, 'center stays opaque');
  assert.ok(Math.abs(px(zoomed, W / 2, H / 2) - 0.7) < 1e-6);
});

test('lensDistortion: center is fixed, pincushion undoes barrel, zoom magnifies about the center', () => {
  const W = 201, H = 151, src = scene(W, H);
  const smooth = new LS.Image(W, H, LS.blur.blur(src.rgb, W, H, 3, 2));
  for (const params of [{ amount: 0.7 }, { amount: -0.7, zoom: 1.4 }, { amount: 0.2, zoom: 1.7, autoScale: false }]) {
    const out = run('lensDistortion', smooth.clone(), params);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(px(out, 100, 75, c) - px(smooth, 100, 75, c)) < 1e-6, 'center pixel maps to itself');
  }
  // Zoomed out (minified), the center is prefiltered against aliasing but stays put.
  const out = run('lensDistortion', smooth.clone(), { amount: 0.2, zoom: 0.6, autoScale: false });
  assert.ok(Math.abs(px(out, 100, 75) - px(smooth, 100, 75)) < 0.01, 'minified center stays put (prefiltered)');
  const there = run('lensDistortion', smooth.clone(), { amount: 0.6, autoScale: false });
  const back = run('lensDistortion', there, { amount: -0.6, autoScale: false });
  let err = 0, n = 0;
  for (let y = 25; y < H - 25; y++) for (let x = 30; x < W - 30; x++) { err += Math.abs(px(back, x, y) - px(smooth, x, y)); n++; }
  assert.ok(err / n < 0.004, `round trip error ${err / n}`);
  // zoom 2: the pixel at 1/4 width lands at the left edge... i.e. output x maps to source (x - cx) / 2 + cx.
  const z = run('lensDistortion', smooth.clone(), { zoom: 2 });
  assert.ok(Math.abs(px(z, 20, 75) - LS.image.sample(smooth, (20.5 - 100.5) / 2 + 100.5, 75.5)[1]) < 1e-5, 'zoom 2 maps x to center + dx / 2');
});

test('lensDistortion: alpha is resampled with the color and hidden colors do not bleed', () => {
  const W = 200, H = 100, img = LS.image.create(W, H, true);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, hole = x >= 120 && x < 140;   // transparent stripe right of center
    img.alpha[i] = hole ? 0 : 1;
    img.rgb[i * 3] = hole ? 0 : 0.6; img.rgb[i * 3 + 1] = hole ? 1 : 0; img.rgb[i * 3 + 2] = 0;
  }
  run('lensDistortion', img, { zoom: 1.5 });   // x_src = 100 + (x - 100) / 1.5 -> stripe moves to [130, 160)
  const a = (x) => img.alpha[50 * W + x];
  assert.ok(a(125) > 0.99, 'old stripe position is opaque again');
  assert.ok(a(145) < 0.01, 'stripe moved outward');
  for (let x = 0; x < W; x++) if (img.alpha[50 * W + x] > 0.01) assert.ok(px(img, x, 50, 1) < 1e-5, `no hidden green bleeds at x=${x}`);
  assert.ok(allFiniteNonNeg(img));
});

// ---------------------------------------------------------------------------
// chromatic aberration
// ---------------------------------------------------------------------------
function dotImage(W, H, cx, cy, r = 2) {
  const img = flat(W, H, [0.01, 0.01, 0.01]);
  for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) { const o = (y * W + x) * 3; img.rgb[o] = img.rgb[o + 1] = img.rgb[o + 2] = 1; }
  return img;
}

test('chromaticAberration: green, center and flat areas untouched; red moves out, blue moves in', () => {
  const W = 800, H = 600, ref = scene(W, H);
  const img = run('chromaticAberration', ref.clone(), { amount: 1 });
  for (let i = 1; i < img.rgb.length; i += 3) assert.equal(img.rgb[i], ref.rgb[i], 'green is the reference channel');
  const f = run('chromaticAberration', flat(W, H, [0.2, 0.5, 0.3]), { amount: 1, red: 0.3, green: -0.6, blue: -0.7 });
  for (let i = 0; i < f.rgb.length; i++) assert.ok(Math.abs(f.rgb[i] - [0.2, 0.5, 0.3][i % 3]) < 1e-6, 'flat field unchanged');
  // A dot right of and below the center: red centroid further out than green, blue closer in.
  const dot = run('chromaticAberration', dotImage(W, H, 700, 520), { amount: 1 });
  const win = [680, 500, 721, 541], cr = centroid(dot, 0, ...win, 0.01), cg = centroid(dot, 1, ...win, 0.01), cb = centroid(dot, 2, ...win, 0.01);
  assert.ok(cr.x > cg.x + 0.3 && cr.y > cg.y + 0.3, `red outward (${cr.x - cg.x}, ${cr.y - cg.y})`);
  assert.ok(cb.x < cg.x - 0.3 && cb.y < cg.y - 0.3, 'blue inward');
  // Mirror position: directions flip.
  const left = run('chromaticAberration', dotImage(W, H, 100, 80), { amount: 1 });
  const w2 = [80, 60, 121, 101];
  assert.ok(centroid(left, 0, ...w2, 0.01).x < centroid(left, 1, ...w2, 0.01).x - 0.3, 'red outward on the left side too');
});

test('chromaticAberration: amount 1 separates red and blue by ~0.6% of the half-diagonal at the corners; per-channel shifts and falloff', () => {
  const W = 1000, H = 750, unit = 0.5 * Math.hypot(W, H);
  const X = 940, Y = 705;                         // near the bottom-right corner
  const r = Math.hypot(X + 0.5 - W / 2, Y + 0.5 - H / 2) / unit;
  const win = [X - 20, Y - 20, X + 21, Y + 21];
  const ux = (X + 0.5 - W / 2) / (r * unit), uy = (Y + 0.5 - H / 2) / (r * unit);  // radial unit vector
  // Each channel's centroid along the radius, from where the dot is (+: moved outward).
  const moved = (params) => {
    const img = run('chromaticAberration', dotImage(W, H, X, Y), params);
    return [0, 1, 2].map((c) => { const m = centroid(img, c, ...win, 0.01); return (m.x - X - 0.5) * ux + (m.y - Y - 0.5) * uy; });
  };
  const sep = (params) => { const [cr, cg, cb] = moved(params); return { red: cr - cg, blue: cb - cg }; };
  const want = 0.006 * unit * Math.pow(r, 1.5);
  const s = sep({ amount: 1 });
  assert.ok(Math.abs((s.red - s.blue) / want - 1) < 0.08, `separation ${s.red - s.blue} px vs ${want}`);
  assert.ok(Math.abs(s.red - s.blue / -1) < 0.15 * want, 'red +50% / blue -50% split it evenly');
  const redOnly = sep({ amount: 1, red: 1, blue: 0 }), blueOnly = sep({ amount: 1, red: 0, blue: -1 });
  assert.ok(Math.abs(redOnly.blue) < 0.03 * want && redOnly.red > 0.9 * want, 'red alone (red/cyan)');
  assert.ok(Math.abs(blueOnly.red) < 0.03 * want && -blueOnly.blue > 0.9 * want, 'blue alone (blue/yellow)');
  // Green moves too when asked: out at +, in at -, red and blue staying put at 0.
  const gOut = moved({ amount: 1, red: 0, green: 1, blue: 0 }), gIn = moved({ amount: 1, red: 0, green: -0.5, blue: 0 });
  assert.ok(gOut[1] > 0.9 * want && Math.abs(gOut[0]) < 0.03 * want && Math.abs(gOut[2]) < 0.03 * want, `green +100% moves green out (${gOut.map((v) => v.toFixed(2))})`);
  assert.ok(-gIn[1] > 0.45 * want && -gIn[1] < 0.55 * want, 'green -50%: in by half as much');
  // Each channel's shift is its own: red +100% moves twice as far as red +50%.
  const r1 = moved({ amount: 1, red: 1, blue: 0 })[0], rHalf = moved({ amount: 1, red: 0.5, blue: 0 })[0];
  assert.ok(Math.abs(r1 / rHalf - 2) < 0.1, `red scales with its shift (${(r1 / rHalf).toFixed(3)})`);
  const half = sep({ amount: 0.5 });
  assert.ok(Math.abs((half.red - half.blue) / (s.red - s.blue) - 0.5) < 0.05, 'separation scales with amount');
  // falloff: at mid radius a high falloff keeps the image cleaner than a low one.
  const midDot = (falloff) => {
    const img = run('chromaticAberration', dotImage(W, H, 750, 560), { amount: 1, falloff });
    return centroid(img, 0, 730, 540, 771, 581, 0.01).x - centroid(img, 1, 730, 540, 771, 581, 0.01).x;
  };
  assert.ok(midDot(3) < midDot(1) && midDot(1) < midDot(0.5), 'higher falloff, smaller shift at mid radius');
});

test('chromaticAberration: the same shift on every channel makes no fringes (a neutral image stays neutral)', () => {
  const W = 320, H = 200, img = LS.image.create(W, H, false);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = ((x >> 3) + (y >> 3)) & 1 ? 0.9 : 0.05, o = (y * W + x) * 3;
    img.rgb[o] = img.rgb[o + 1] = img.rgb[o + 2] = v;
  }
  run('chromaticAberration', img, { amount: 1, red: 0.6, green: 0.6, blue: 0.6 });
  for (let i = 0; i < W * H; i++) {
    assert.ok(Math.abs(img.rgb[i * 3] - img.rgb[i * 3 + 1]) < 1e-6 && Math.abs(img.rgb[i * 3 + 2] - img.rgb[i * 3 + 1]) < 1e-6, `pixel ${i} stays neutral`);
  }
});

/** A deterministic scene for the legacy check below (the same as when its checksums were taken). */
function legacyScene(w, h, alpha) {
  const img = LS.image.create(w, h, alpha);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3;
    img.rgb[o] = ((x * 37 + y * 11) % 97) / 60; img.rgb[o + 1] = ((x * 13 + y * 29) % 89) / 70; img.rgb[o + 2] = ((x * 7 + y * 53) % 83) / 50;
    if (alpha) img.alpha[y * w + x] = ((x + 2 * y) % 5) / 4;
  }
  return img;
}

test('chromaticAberration: looks saved with Balance (before 0.2.8) read as Red / Green / Blue and render exactly as they did', () => {
  const def = LS.getTool('chromaticAberration');
  // Balance split a shift of 1 between red (out) and blue (in); green stayed.
  for (const bal of [-1, -0.6, 0, 0.35, 1]) {
    const p = LS.params.normalize(def, { amount: 0.4, balance: bal });
    assert.deepEqual([p.red, p.green, p.blue], [0.5 * (1 - bal), 0, -0.5 * (1 + bal)], `balance ${bal}`);
    assert.ok(!('balance' in p), 'no balance key left');
    assert.equal(p.amount, 0.4);
  }
  assert.deepEqual(LS.params.normalize(def, { balance: 'x' }).red, 0.5, 'a balance that is not a number reads as 0');
  const p2 = LS.params.normalize(def, { balance: -1, red: 0.2 });
  assert.deepEqual([p2.red, p2.green, p2.blue], [0.2, 0, -0.5], 'params that already have Red / Green / Blue keep them (Balance is ignored)');
  // In a look file: normalized on the way in, saved without Balance.
  const look = LS.look.normalize({ passes: [{ tools: [{ type: 'chromaticAberration', stage: 'lens', params: { amount: 1, balance: -0.6 } }] }] }).look;
  assert.deepEqual(look.passes[0].tools[0].params, { amount: 1, red: 0.8, green: 0, blue: -0.2, falloff: 1.5, center: { x: 0.5, y: 0.5 } });
  // Checksums of 0.2.7's renders (its engine, balance and all) of the same scenes and params.
  const hash = (img) => createHash('sha256').update(Buffer.from(img.rgb.buffer, img.rgb.byteOffset, img.rgb.byteLength)).digest('hex').slice(0, 16);
  const cases = [
    ['default', {}, false, '3f1cf084c632a0b5'],
    ['red-heavy', { amount: 1, balance: -0.6, falloff: 0.8, center: { x: 0.4, y: 0.55 } }, false, '0f01b4a179e72cce'],
    ['blue-heavy alpha', { amount: 0.7, balance: 0.35 }, true, '0c2e1ee2669b2215'],
  ];
  for (const [name, params, alpha, want] of cases) {
    const t = LS.look.normalize({ passes: [{ tools: [{ type: 'chromaticAberration', stage: 'lens', params }] }] }).look.passes[0].tools[0];
    const img = legacyScene(48, 32, alpha);
    def.spatial(img, t.params, ctxFor(img));
    assert.equal(hash(img), want, `${name}: the same pixels as 0.2.7`);
  }
});

test('chromaticAberration: alpha kept, transparent neighbours do not bleed into opaque pixels', () => {
  const W = 300, H = 200, img = LS.image.create(W, H, true);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, opaque = x < 250;
    img.alpha[i] = opaque ? 1 : 0;
    img.rgb[i * 3] = opaque ? 0.5 : 9; img.rgb[i * 3 + 1] = 0.5; img.rgb[i * 3 + 2] = opaque ? 0.5 : 9;
  }
  const a0 = new Float32Array(img.alpha);
  run('chromaticAberration', img, { amount: 1, green: 0.8 });
  assert.deepEqual(img.alpha, a0);
  for (let y = 0; y < H; y++) for (let x = 0; x < 250; x++) {
    assert.ok(Math.abs(px(img, x, y, 0) - 0.5) < 1e-6 && Math.abs(px(img, x, y, 1) - 0.5) < 1e-6 && Math.abs(px(img, x, y, 2) - 0.5) < 1e-6, `no bleed at (${x},${y})`);
  }
});

// ---------------------------------------------------------------------------
// all tools
// ---------------------------------------------------------------------------
test('preview proxy matches the downscaled full render (default and strong settings)', () => {
  const cases = [
    ['vignette', {}], ['vignette', { amount: -3, size: 0.4, softness: 0.5, color: '#3050a0' }],
    ['edgeSoftness', {}], ['edgeSoftness', { amount: 0.04, size: 0.3 }],
    ['swingTilt', {}], ['swingTilt', { blur: 0.04, focus: 0.05, falloff: 0.2, angle: 25 }],
    ['lensDistortion', { amount: 0.6 }], ['lensDistortion', { amount: -0.8, zoom: 0.8 }],
    ['chromaticAberration', {}], ['chromaticAberration', { amount: 1, red: 0.75, green: -0.4, blue: -0.25 }],
  ];
  // Smooth the synthetic scene a little so the comparison measures the tool, not raw edge aliasing.
  const W = 600, H = 400, pw = 200, ph = 134, s0 = scene(W, H);
  const full = new LS.Image(W, H, LS.blur.blur(s0.rgb, W, H, 3, 1.5));
  const proxy = LS.image.resize(full, pw, ph);
  for (const [type, params] of cases) {
    const look = LS.look.create('pf');
    LS.look.addTool(look, type, undefined, params).id = 'pf';
    const A = LS.image.resize(LS.render(full, look), pw, ph);
    const P = LS.render(proxy, look, { sourceWidth: W, sourceHeight: H, quality: 'preview' });
    const d = displayDiff(A, P);
    const tol = type === 'lensDistortion' ? 2.5 : 1;   // resampling a proxy is inherently softer
    assert.ok(d.mean * 255 < tol, `${type} ${JSON.stringify(params)}: mean ${(d.mean * 255).toFixed(2)} code values`);
    assert.ok(d.p99 * 255 < tol * 6, `${type} ${JSON.stringify(params)}: p99 ${(d.p99 * 255).toFixed(2)} code values`);
  }
});

test('tiny and odd images: finite, non-negative, size kept, alpha sane, deterministic', () => {
  const strong = {
    vignette: { amount: -4, size: 0.1, softness: 0.05, color: '#ff0000' },
    edgeSoftness: { amount: 0.05, size: 0.1, softness: 0.05 },
    swingTilt: { blur: 0.05, focus: 0, falloff: 0.02, angle: 45 },
    lensDistortion: { amount: -1, zoom: 0.5, autoScale: false },
    chromaticAberration: { amount: 1, red: 0, green: 0.7, blue: -1, falloff: 0.5, center: { x: -0.5, y: 1.5 } },
  };
  for (const [w, h] of [[1, 1], [2, 1], [1, 5], [3, 2], [7, 3], [17, 9]]) {
    for (const type of TYPES) {
      for (const params of [{}, strong[type], { ...strong[type], amount: 1 }]) {
        for (const alpha of [false, true]) {
          const make = () => {
            const img = LS.image.create(w, h, alpha);
            for (let i = 0; i < img.rgb.length; i++) img.rgb[i] = ((i * 7919) % 13) / 6;
            if (alpha) for (let i = 0; i < w * h; i++) img.alpha[i] = (i % 3) / 2;
            return img;
          };
          const a = run(type, make(), params), b = run(type, make(), params);
          assert.equal(a.width, w); assert.equal(a.height, h);
          assert.equal(a.rgb.length, w * h * 3);
          assert.ok(allFiniteNonNeg(a), `${type} ${w}x${h} ${JSON.stringify(params)} alpha=${alpha}`);
          assert.deepEqual(a.rgb, b.rgb, `${type}: deterministic`);
        }
      }
    }
  }
});

test('extreme highlights stay finite and bright (linear headroom is kept)', () => {
  for (const type of TYPES) {
    const img = flat(97, 61, [0.1, 0.1, 0.1]);
    for (let y = 28; y < 33; y++) for (let x = 46; x < 51; x++) { const o = (y * 97 + x) * 3; img.rgb[o] = img.rgb[o + 1] = img.rgb[o + 2] = 16; }
    const params = { vignette: { amount: 2 }, edgeSoftness: { amount: 0.05 }, swingTilt: { blur: 0.05 }, lensDistortion: { amount: 1 }, chromaticAberration: { amount: 1 } }[type];
    run(type, img, params);
    assert.ok(allFiniteNonNeg(img), type);
    assert.ok(Math.max(...img.rgb) > 1, `${type}: super-white survives`);
  }
});
