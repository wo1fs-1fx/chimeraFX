// Behavioural tests for the Optics group (engine/src/tools/40-optics.js):
// diffusion, glow, fog, gradient, starFilter, shutterStreak.
//   CFX_ONLY=40-optics.js node --test tests/tools-generic.test.mjs tests/tools-optics.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine, makeScene } from './_load.mjs';

const LS = loadEngine();
const C = LS.color;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function solid(w, h, r, g = r, b = r, withAlpha = false) {
  const img = LS.image.create(w, h, withAlpha);
  for (let i = 0; i < w * h; i++) { img.rgb[i * 3] = r; img.rgb[i * 3 + 1] = g; img.rgb[i * 3 + 2] = b; }
  return img;
}
/** Paints an antialiased disc (radius in px) of linear color `c` into img. */
function disc(img, cx, cy, rad, c) {
  for (let y = Math.max(0, Math.floor(cy - rad - 2)); y <= Math.min(img.height - 1, Math.ceil(cy + rad + 2)); y++) {
    for (let x = Math.max(0, Math.floor(cx - rad - 2)); x <= Math.min(img.width - 1, Math.ceil(cx + rad + 2)); x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - rad;
      const a = d <= -0.5 ? 1 : d >= 0.5 ? 0 : 0.5 - d;
      if (a <= 0) continue;
      const o = (y * img.width + x) * 3;
      for (let k = 0; k < 3; k++) img.rgb[o + k] += (c[k] - img.rgb[o + k]) * a;
    }
  }
  return img;
}
function rect(img, x0, y0, x1, y1, c) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = (y * img.width + x) * 3; img.rgb[o] = c[0]; img.rgb[o + 1] = c[1]; img.rgb[o + 2] = c[2]; }
  return img;
}
function ctxFor(img, opts) { return Object.assign(Object.create(LS.makeContext(img.width, img.height, opts)), { seed: 5 }); }
function params(type, p = {}) { return LS.params.normalize(LS.getTool(type), p); }
/** Runs a spatial tool on a copy and returns it. */
function run(type, img, p = {}, opts) {
  const out = img.clone();
  LS.getTool(type).spatial(out, params(type, p), ctxFor(out, opts));
  return out;
}
const px = (img, x, y) => { const o = (y * img.width + x) * 3; return [img.rgb[o], img.rgb[o + 1], img.rgb[o + 2]]; };
const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** Luminance added by a tool at (x, y). */
const added = (out, src, x, y) => lum(px(out, x, y)) - lum(px(src, x, y));
function totalAdded(out, src) { let s = 0; for (let i = 0; i < out.rgb.length; i++) s += out.rgb[i] - src.rgb[i]; return s; }
function assertSane(img, label) {
  for (let i = 0; i < img.rgb.length; i++) {
    if (!Number.isFinite(img.rgb[i]) || img.rgb[i] < 0) assert.fail(`${label}: rgb[${i}] = ${img.rgb[i]}`);
  }
}
/** Mean / 99th-percentile display difference (code values) between the downscaled final and the preview. */
function previewVsFinal(type, p, sceneFn, W, H, k = 3) {
  const full = sceneFn(W, H), prev = LS.image.resize(full, Math.round(W / k), Math.round(H / k));
  const look = LS.look.create('pf');
  const t = LS.look.addTool(look, type, undefined, p); t.id = 'pf';
  const A = LS.image.resize(LS.render(full, look), prev.width, prev.height);
  const B = LS.render(prev, look, { sourceWidth: W, sourceHeight: H, quality: 'preview' });
  const e = new Float64Array(B.rgb.length); let sum = 0, eff = 0;
  for (let i = 0; i < e.length; i++) {
    e[i] = Math.abs(C.encode01(A.rgb[i]) - C.encode01(B.rgb[i])) * 255; sum += e[i];
    eff += Math.abs(C.encode01(B.rgb[i]) - C.encode01(prev.rgb[i])) * 255;
  }
  const sorted = Array.from(e).sort((a, b) => a - b);
  return { mean: sum / e.length, p99: sorted[Math.floor(e.length * 0.99)], effect: eff / e.length };
}
/** Night-ish test scene in normalized coordinates (same content at any size). */
function lightsScene(W, H) {
  const img = LS.image.create(W, H);
  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    for (let x = 0; x < W; x++) { const o = (y * W + x) * 3; img.rgb[o] = 0.004 + 0.01 * v; img.rgb[o + 1] = 0.005 + 0.012 * v; img.rgb[o + 2] = 0.02 + 0.02 * v; }
  }
  const s = H / 100;   // px per "scene unit"
  disc(img, 0.8 * W, 0.2 * H, 4 * s, [1, 0.95, 0.85]);          // moon-ish
  disc(img, 0.3 * W, 0.8 * H, 1.2 * s, [1, 1, 1]);              // headlights
  disc(img, 0.36 * W, 0.8 * H, 1.2 * s, [1, 1, 1]);
  disc(img, 0.6 * W, 0.55 * H, 1 * s, [1, 0.05, 0.02]);         // red tail light
  disc(img, 0.15 * W, 0.4 * H, 0.8 * s, [0.05, 1, 0.9]);        // cyan neon dot
  rect(img, Math.round(0.45 * W), Math.round(0.3 * H), Math.round(0.55 * W), Math.round(0.45 * H), [0.9, 0.75, 0.45]); // lit window
  rect(img, Math.round(0.05 * W), Math.round(0.7 * H), Math.round(0.2 * W), Math.round(0.95 * H), [0.25, 0.2, 0.18]);  // facade
  return img;
}
const sceneImg = (W, H) => { const s = makeScene(LS, W, H); return LS.image.fromInterleaved(s.data, W, H, { components: 4 }); };

// ---------------------------------------------------------------------------
// Spec conformance (docs/ENGINE.md, Optics table)
// ---------------------------------------------------------------------------
const SPEC = {
  diffusion: { kind: 'spatial', stages: ['matte'], params: { strength: [0, 1, 0.35], size: [0.002, 0.2, 0.03], highlights: [0, 1, 0.5], mode: ['mist', 'black', 'soft'], tint: '#ffffff' } },
  glow: { kind: 'spatial', stages: ['matte', 'lens', 'post'], params: { threshold: [0, 1, 0.7], intensity: [0, 3, 0.6], size: [0.005, 0.25, 0.05], tint: '#ffd9a0', knee: [0, 0.5, 0.15] } },
  fog: { kind: 'color', stages: ['matte', 'subject'], params: { amount: [0, 1, 0.2], color: '#b8c4d0', shadows: [0, 1, 0.7] } },
  gradient: { kind: 'spatial', stages: ['matte', 'post'], params: { mode: ['tint', 'nd', 'screen'], color: '#ff9a3c', amount: [0, 1, 0.5], stops: [-4, 0, -1], angle: [-180, 180, 0], position: [-1, 1, 0], softness: [0.02, 2, 0.8] } },
  starFilter: { kind: 'spatial', stages: ['matte', 'lens'], params: { threshold: [0.5, 1, 0.85], length: [0.01, 0.5, 0.12], points: ['4', '6', '8'], angle: [-90, 90, 20], intensity: [0, 2, 0.6], tint: '#ffffff' } },
  shutterStreak: { kind: 'spatial', stages: ['lens', 'camera'], params: { threshold: [0.5, 1, 0.8], length: [0.02, 1, 0.3], intensity: [0, 2, 0.6], angle: [-90, 90, 0], tint: '#7fb2ff' } },
};

test('optics tools match the spec: kinds, stages, params, ranges and defaults', () => {
  for (const [type, spec] of Object.entries(SPEC)) {
    const d = LS.getTool(type);
    assert.ok(d, `${type} registered`);
    assert.equal(d.group, 'Optics', `${type} group`);
    assert.equal(d.kind, spec.kind, `${type} kind`);
    assert.deepEqual(d.stages, spec.stages, `${type} stages`);
    assert.equal(d.defaultStage, spec.stages[0], `${type} default stage is the first listed`);
    assert.deepEqual(d.params.map((p) => p.key).sort(), Object.keys(spec.params).sort(), `${type} param keys`);
    for (const [key, want] of Object.entries(spec.params)) {
      const s = d.params.find((p) => p.key === key);
      if (typeof want === 'string') { assert.equal(s.type, 'color', `${type}.${key} type`); assert.equal(s.default, want, `${type}.${key} default`); }
      else if (typeof want[0] === 'string') {
        assert.equal(s.type, 'choice', `${type}.${key} type`);
        assert.deepEqual(s.options.map((o) => o.value), want, `${type}.${key} options`);
        assert.equal(s.default, want[0], `${type}.${key} default`);
      } else {
        assert.equal(s.type, 'number', `${type}.${key} type`);
        assert.deepEqual([s.min, s.max, s.default], want, `${type}.${key} range/default`);
      }
    }
    assert.ok(d.icon && d.description && typeof d.summary === 'function' && typeof d.isIdentity === 'function', `${type} metadata`);
    assert.equal(typeof d.summary(LS.params.defaults(d)), 'string');
  }
  assert.equal(LS.getTool('diffusion').icon, 'diffusion');
  assert.equal(LS.getTool('starFilter').icon, 'star');
  assert.equal(LS.getTool('shutterStreak').icon, 'streak');
});

test('labels and descriptions use original names only', () => {
  const banned = /magic bullet|red giant|maxon|colorista|mojo|cosmo|kodak|fuji|vision3|portra|ektachrome|velvia|tiffen|pro-?mist/i;
  for (const type of Object.keys(SPEC)) {
    const d = LS.getTool(type);
    const text = [d.name, d.description, ...d.params.flatMap((p) => [p.label, p.hint || '', ...(p.options || []).map((o) => o.label)])].join(' | ');
    assert.ok(!banned.test(text), `${type}: ${text.match(banned)}`);
  }
});

test('identity settings are detected and skipped', () => {
  const id = (type, p) => LS.getTool(type).isIdentity(params(type, p));
  assert.ok(id('diffusion', { strength: 0 }) && !id('diffusion', {}));
  assert.ok(id('glow', { intensity: 0 }) && !id('glow', {}));
  assert.ok(id('fog', { amount: 0 }) && !id('fog', {}));
  assert.ok(id('gradient', { amount: 0 }) && id('gradient', { mode: 'screen', amount: 0 }) && !id('gradient', {}));
  assert.ok(id('gradient', { mode: 'nd', stops: 0 }) && !id('gradient', { mode: 'nd', amount: 0 }), 'nd uses stops, not amount');
  assert.ok(id('starFilter', { intensity: 0 }) && !id('starFilter', {}));
  assert.ok(id('shutterStreak', { intensity: 0 }) && !id('shutterStreak', {}));
  // A look made only of identity tools renders the source unchanged.
  const src = sceneImg(64, 40), look = LS.look.create('id');
  LS.look.addTool(look, 'diffusion', 'matte', { strength: 0 });
  LS.look.addTool(look, 'glow', 'lens', { intensity: 0 });
  LS.look.addTool(look, 'starFilter', 'lens', { intensity: 0 });
  assert.deepEqual(Array.from(LS.render(src, look).rgb), Array.from(src.rgb));
});

test('every optics spatial tool handles tiny frames, alpha and HDR input', () => {
  const at = (type, end) => LS.getTool(type).params.reduce((o, s) => (s.type === 'number' ? Object.assign(o, { [s.key]: s[end] }) : o), {});
  for (const type of ['diffusion', 'glow', 'gradient', 'starFilter', 'shutterStreak']) {
    // min sizes / lengths with the effect still on (arms far shorter than a pixel used to overflow into NaN)
    const minP = Object.assign(at(type, 'min'), { intensity: 2, strength: 1, amount: 1, stops: -4 });
    for (const [w, h] of [[1, 1], [3, 2], [2, 7], [17, 1], [9, 1]]) {
      for (const p of [{}, at(type, 'max'), minP, Object.assign({}, minP, { points: '6', angle: 66 })]) {
        const img = solid(w, h, 0.9, 1.2, 4, true);
        img.alpha[0] = 0.25;
        const alpha = Array.from(img.alpha);
        const out = run(type, img, p);
        assert.equal(out.rgb.length, w * h * 3);
        assertSane(out, `${type} ${w}x${h} ${JSON.stringify(p)}`);
        assert.deepEqual(Array.from(out.alpha), alpha, `${type}: alpha untouched`);
      }
    }
    // HDR highlights (up to the LUT headroom of 16) stay finite.
    const hdr = disc(solid(40, 30, 0.02), 20, 15, 3, [16, 16, 16]);
    assertSane(run(type, hdr, { intensity: 2, strength: 1 }), `${type} HDR`);
  }
});

// ---------------------------------------------------------------------------
// Diffusion
// ---------------------------------------------------------------------------
test('diffusion blooms highlights into the dark surround, fading with distance', () => {
  const src = disc(solid(240, 160, 0.01), 120, 80, 8, [1, 1, 1]);
  const def = run('diffusion', src);   // default size: a tight halo at this frame size (sigma ~4 px)
  assert.ok(added(def, src, 130, 80) > 0.01, `default halo next to the light: ${added(def, src, 130, 80)}`);
  const out = run('diffusion', src, { size: 0.08 });   // sigma ~11.5 px
  const at = (d) => added(out, src, 120 + d, 80);
  assert.ok(at(12) > 0.01, `halo next to the light: ${at(12)}`);
  assert.ok(at(12) > at(24) && at(24) > at(40) && at(40) > 0, `halo falls off with distance: ${[at(12), at(24), at(40)]}`);
  assert.ok(at(110) < at(12) * 0.01, 'far field untouched');
  assertSane(out, 'diffusion');
});

test('diffusion: strength and size control the halo', () => {
  const src = disc(solid(240, 160, 0.01), 120, 80, 8, [1, 1, 1]);
  const h = (p, d) => added(run('diffusion', src, p), src, 120 + d, 80);
  assert.ok(h({ strength: 0.2 }, 16) < h({ strength: 0.5 }, 16) && h({ strength: 0.5 }, 16) < h({ strength: 1 }, 16), 'more strength, brighter halo');
  assert.ok(h({ size: 0.1 }, 45) > 2 * h({ size: 0.02 }, 45), 'bigger size, wider halo');
});

test('diffusion soft mode is an energy-conserving softening', () => {
  const src = sceneImg(192, 108);
  const out = run('diffusion', src, { mode: 'soft', strength: 0.8 });
  const m0 = LS.image.meanLuma(src), m1 = LS.image.meanLuma(out);
  assert.ok(Math.abs(m1 - m0) / m0 < 0.01, `mean luminance kept: ${m0} -> ${m1}`);
  // Fine detail loses contrast: a 2-px checkerboard flattens toward its mean.
  const chk = solid(96, 64, 0.1);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 96; x++) if (((x >> 1) + (y >> 1)) & 1) rect(chk, x, y, x + 1, y + 1, [0.6, 0.6, 0.6]);
  const sd = (img) => { const m = LS.image.meanLuma(img); let s = 0; for (let i = 0; i < 96 * 64; i++) s += (lum(px(img, i % 96, (i / 96) | 0)) - m) ** 2; return Math.sqrt(s / (96 * 64)); };
  const soft = run('diffusion', chk, { mode: 'soft', strength: 0.8, size: 0.08 });
  assert.ok(sd(soft) < sd(chk) * 0.7, `detail contrast ${sd(chk)} -> ${sd(soft)}`);
  assert.ok(sd(run('diffusion', chk, { mode: 'soft', strength: 0.3, size: 0.08 })) > sd(soft), 'less strength, less softening');
});

test('diffusion black mode keeps shadows deeper than the white mist', () => {
  const src = rect(solid(300, 200, 0.01), 120, 60, 180, 140, [1, 1, 1]);
  const lift = (mode) => added(run('diffusion', src, { mode, strength: 0.6 }), src, 180 + 30, 100);
  assert.ok(lift('black') < lift('mist') * 0.8, `black ${lift('black')} vs mist ${lift('mist')}`);
  assert.ok(lift('black') > 0, 'black mode still halos');
});

test('diffusion keeps greys neutral and flat areas flat; tint colors the halo', () => {
  const grey = solid(64, 48, 0.18);
  for (const mode of ['mist', 'black', 'soft']) {
    const out = run('diffusion', grey, { mode, strength: 1 });
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 64 * 48; i++) {
      const c = px(out, i % 64, (i / 64) | 0);
      assert.ok(Math.abs(c[0] - c[1]) < 1e-6 && Math.abs(c[1] - c[2]) < 1e-6, `${mode}: neutral`);
      lo = Math.min(lo, c[1]); hi = Math.max(hi, c[1]);
    }
    assert.ok(hi - lo < 1e-4, `${mode}: a flat field stays flat (${lo}..${hi})`);
    assert.ok(Math.abs(lo - 0.18) < 0.18 * 0.05, `${mode}: mid grey keeps its level (${lo})`);
  }
  const src = disc(solid(160, 120, 0.01), 80, 60, 6, [1, 1, 1]);
  const c = px(run('diffusion', src, { tint: '#ff8040', strength: 0.8 }), 96, 60);
  assert.ok(c[0] > c[1] && c[1] > c[2], `warm halo ${c}`);
});

test('diffusion never dims a clipped light, in any mode or strength', () => {
  // The scene was brighter than the file holds, so what the filter scatters away
  // must not turn the light grey (Soft at strength 1 used to take a 2 px light to 0.49).
  for (const mode of ['mist', 'black', 'soft']) {
    for (const strength of [0.35, 0.8, 1]) {
      for (const rad of [1.5, 2, 6]) {
        const src = disc(solid(240, 160, 0.01), 120.3, 80.4, rad, [1, 1, 1]);
        const out = run('diffusion', src, { mode, strength });
        for (let i = 0; i < src.rgb.length; i++) {
          if (src.rgb[i] >= 1) assert.ok(out.rgb[i] >= 1 - 1e-6, `${mode} ${strength} r${rad}: clipped pixel ${i} fell to ${out.rgb[i]}`);
        }
      }
    }
  }
});

test('diffusion never inverts highlight texture: a brighter pixel stays brighter', () => {
  // With a steep highlight weight, c * (1 - s * loss * wt(c)) falls near white, which
  // used to turn bright fine texture into dark, solarized patches (Black Mist from 0.4).
  for (const [lo, hi] of [[0.6, 0.75], [0.8, 0.9], [0.9, 0.97]]) {
    const chk = solid(96, 64, 0);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 96; x++) rect(chk, x, y, x + 1, y + 1, Array(3).fill(C.toLinear((x + y) & 1 ? hi : lo)));
    for (const mode of ['mist', 'black', 'soft']) {
      for (const strength of [0.4, 0.7, 1]) {
        for (const highlights of [0, 0.5, 1]) {
          const out = run('diffusion', chk, { mode, strength, highlights, size: 0.05 });
          const bright = px(out, 49, 32)[1], dim = px(out, 48, 32)[1];   // (49 + 32) is odd: the bright cell
          assert.ok(bright >= dim - 1e-6, `${mode} s${strength} h${highlights} ${lo}/${hi}: bright ${bright} < dim ${dim}`);
        }
      }
    }
  }
});

test('diffusion: a clipped speck in a bright area leaves no dark square around it', () => {
  // Only the extraction lets a clipped light's rim borrow the light's weight; the
  // sharp image used to lose all of a clipped speck's neighbours at high strength.
  const field = solid(96, 64, C.toLinear(0.9));
  rect(field, 48, 32, 49, 33, [1, 1, 1]);
  const out = run('diffusion', field, { mode: 'soft', strength: 1, highlights: 1, size: 0.05 });
  const far = px(out, 8, 8)[1];
  for (let y = 31; y <= 33; y++) for (let x = 47; x <= 49; x++) {
    if (x === 48 && y === 32) continue;
    assert.ok(px(out, x, y)[1] >= far - 1e-4, `neighbour (${x},${y}) ${px(out, x, y)[1]} darker than the field ${far}`);
  }
});

test('diffusion (default Mist) does not push unclipped near-whites past white', () => {
  // Only (nearly) clipped highlights (display >= 0.96) get the hidden-light boost.
  const flat = run('diffusion', solid(64, 48, C.toLinear(0.94)));
  assert.ok(C.toDisplay(px(flat, 32, 24)[1]) < 0.995, `0.94 -> ${C.toDisplay(px(flat, 32, 24)[1])}`);
});

test('diffusion ignores transparent pixels as light sources', () => {
  const src = disc(solid(160, 120, 0.01, 0.01, 0.01, true), 80, 60, 10, [1, 1, 1]);
  for (let y = 0; y < 120; y++) for (let x = 0; x < 160; x++) if (Math.hypot(x - 80, y - 60) < 14) src.alpha[y * 160 + x] = 0;
  const out = run('diffusion', src, { strength: 1 });
  assert.ok(Math.abs(added(out, src, 100, 60)) < 1e-4, 'no halo from transparent light');
});

// ---------------------------------------------------------------------------
// Glow
// ---------------------------------------------------------------------------
test('glow only adds light, and only above the threshold', () => {
  const src = sceneImg(192, 108);
  const out = run('glow', src);
  for (let i = 0; i < src.rgb.length; i++) assert.ok(out.rgb[i] >= src.rgb[i] - 1e-7, `glow never darkens (index ${i})`);
  assert.ok(totalAdded(out, src) > 0);
  // Nothing brighter than threshold - knee: exactly unchanged.
  const dim = solid(80, 60, C.toLinear(0.5));
  assert.deepEqual(Array.from(run('glow', dim).rgb), Array.from(dim.rgb));
  // Higher threshold, less glow.
  const e = (t) => totalAdded(run('glow', src, { threshold: t }), src);
  assert.ok(e(0.3) > e(0.6) && e(0.6) > e(0.9), 'monotone in threshold');
});

test('glow is linear in intensity, tinted, and spreads with size', () => {
  const src = disc(solid(200, 140, 0.0), 100, 70, 6, [1, 1, 1]);
  const a1 = run('glow', src, { intensity: 1 }), a2 = run('glow', src, { intensity: 2 });
  for (const d of [7, 10, 15]) {   // glow sigma ~6 px at this frame size
    const g1 = added(a1, src, 100 + d, 70), g2 = added(a2, src, 100 + d, 70);
    assert.ok(g1 > 0 && Math.abs(g2 - 2 * g1) < 1e-5 + 1e-3 * g1, `additive: ${g1} x2 = ${g2}`);
  }
  const warm = px(a1, 115, 70);
  assert.ok(warm[0] > warm[1] && warm[1] > warm[2], `default tint is warm: ${warm}`);
  const neutral = px(run('glow', src, { tint: '#ffffff' }), 115, 70);
  assert.ok(Math.abs(neutral[0] - neutral[2]) < 1e-5, 'white tint keeps a white light white');
  const far = (size) => added(run('glow', src, { size }), src, 160, 70);
  assert.ok(far(0.2) > 3 * far(0.03), 'bigger glow reaches further');
});

test('glow colors follow the light that makes them', () => {
  const src = disc(solid(160, 120, 0.0), 80, 60, 6, [0.05, 1, 0.9]);
  const c = px(run('glow', src, { tint: '#ffffff', threshold: 0.5 }), 94, 60);
  assert.ok(c[1] > 5 * c[0] && c[2] > 5 * c[0], `cyan light, cyan glow: ${c}`);
});

test('glow and diffusion halos are round and centred on their light at any phase', () => {
  // Box blurs gave squarish halos (diagonal ~28% stronger); block averaging and
  // 2x2 box pyramids moved a halo up to half a cell off its light.
  const lumAt = (out, src, fx, fy) => {   // bilinear sample of the added luminance
    const x0 = Math.floor(fx - 0.5), y0 = Math.floor(fy - 0.5), tx = fx - 0.5 - x0, ty = fy - 0.5 - y0;
    const v = (x, y) => lum(px(out, x, y)) - lum(px(src, x, y));
    return (v(x0, y0) * (1 - tx) + v(x0 + 1, y0) * tx) * (1 - ty) + (v(x0, y0 + 1) * (1 - tx) + v(x0 + 1, y0 + 1) * tx) * ty;
  };
  for (const [W, H, cx, cy] of [[400, 300, 200, 150], [401, 301, 150.5, 100.5], [300, 400, 151.25, 199.75]]) {
    const src = disc(solid(W, H, 0), cx, cy, 2.5, [1, 1, 1]);
    for (const [type, p] of [['glow', { size: 0.1, tint: '#ffffff' }], ['diffusion', { size: 0.1, strength: 1 }]]) {
      const out = run(type, src, p);
      let sx = 0, sy = 0, s = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const a = lum(px(out, x, y)) - lum(px(src, x, y));
        if (a > 0) { sx += a * (x + 0.5); sy += a * (y + 0.5); s += a; }
      }
      assert.ok(Math.hypot(sx / s - cx, sy / s - cy) < 0.1, `${type} ${W}x${H}: halo centred on the light (${sx / s}, ${sy / s}) vs (${cx}, ${cy})`);
      const sigma = 0.1 * 0.5 * Math.hypot(W, H);
      for (const d of [0.5 * sigma, sigma, 1.8 * sigma]) {
        const at = (deg) => lumAt(out, src, cx + d * Math.cos(deg * Math.PI / 180), cy - d * Math.sin(deg * Math.PI / 180));
        const axis = (at(0) + at(90) + at(180) + at(270)) / 4, diag = (at(45) + at(135) + at(225) + at(315)) / 4;
        assert.ok(Math.abs(diag / axis - 1) < 0.03, `${type} ${W}x${H} at ${d.toFixed(0)} px: diagonal/axis ${(diag / axis).toFixed(3)}`);
      }
    }
  }
});

test('a black tint is neutral like any grey: it neither switches an effect off nor blackens a sky', () => {
  // Tints are luminance-normalized, so only their hue counts; #010101 was white
  // while #000000 removed the glow / stars / streak and made Diffusion darken.
  const src = disc(solid(160, 120, 0.01), 80, 60, 5, [1, 1, 1]);
  for (const [type, p] of [['glow', {}], ['starFilter', { angle: 0 }], ['shutterStreak', {}], ['diffusion', { strength: 0.8 }]]) {
    const black = run(type, src, Object.assign({ tint: '#000000' }, p)), grey = run(type, src, Object.assign({ tint: '#808080' }, p));
    let d = 0;
    for (let i = 0; i < src.rgb.length; i++) d = Math.max(d, Math.abs(black.rgb[i] - grey.rgb[i]));
    assert.ok(d < 1e-5, `${type}: black tint behaves like grey (max diff ${d})`);
    assert.ok(totalAdded(black, src) > 0, `${type}: still adds light`);
  }
  const sky = solid(60, 40, 0.18);
  assert.deepEqual(Array.from(run('gradient', sky, { color: '#000000', amount: 1 }).rgb), Array.from(sky.rgb), 'black color filter keeps greys');
});

// ---------------------------------------------------------------------------
// Fog (color tool)
// ---------------------------------------------------------------------------
const fogFn = (p) => LS.getTool('fog').color(params('fog', p), LS.makeContext(10, 10));
const fogDisp = (p, v) => { const c = [v, v, v]; fogFn(p)(c); return c.map((x) => C.toDisplay(x)); };

test('fog lifts black to amount x fog color and keeps tones in order', () => {
  const F = C.hexToRgb('#b8c4d0');
  for (const amount of [0.2, 0.6, 1]) {
    for (const shadows of [0, 0.7, 1]) {
      const b = fogDisp({ amount, shadows }, 0);
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(b[k] - amount * F[k]) < 1e-6, `black -> a*F (${amount}, ${shadows})`);
      // monotone ramp per channel, from black to HDR
      let prev = [-1, -1, -1];
      for (let i = 0; i <= 200; i++) {
        const v = Math.pow(i / 200, 2) * 4;
        const c = [v, v, v]; fogFn({ amount, shadows, color: '#f0f0f0' })(c);
        for (let k = 0; k < 3; k++) { assert.ok(c[k] >= prev[k] - 1e-9, `no tone reversal at ${v} (${amount}, ${shadows})`); }
        prev = c;
      }
    }
  }
});

test('fog shadow bias: clean whites at 1, an even veil at 0; neutral fog stays neutral', () => {
  const w1 = fogDisp({ amount: 0.5, shadows: 1 }, 1);
  for (const v of w1) assert.ok(Math.abs(v - 1) < 1e-6, 'white untouched when the fog sits in the shadows');
  const w0 = fogDisp({ amount: 0.5, shadows: 0 }, 1), F = C.hexToRgb('#b8c4d0');
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(w0[k] - (1 + (F[k] - 1) * 0.5)) < 1e-6, 'even veil pulls white toward the fog');
  for (const v of [0, 0.05, 0.18, 0.5, 1, 3]) {
    const c = [v, v, v]; fogFn({ color: '#a0a0a0', amount: 0.7 })(c);
    assert.ok(Math.abs(c[0] - c[1]) < 1e-9 && Math.abs(c[1] - c[2]) < 1e-9, 'neutral');
  }
  const lift = (a) => fogDisp({ amount: a }, C.toLinear(0.1))[1];
  assert.ok(lift(0) < lift(0.3) && lift(0.3) < lift(0.6), 'more fog, more lift');
  const id = [0.3, 0.02, 0.7]; fogFn({ amount: 0 })(id);
  assert.deepEqual(id.map((x) => +x.toFixed(9)), [0.3, 0.02, 0.7]);
});

test('fog bakes a 65^3 LUT well inside the budget', () => {
  const fn = fogFn({ amount: 0.4 });
  const t0 = performance.now();
  LS.lut.bake([fn], 65);
  const ms = performance.now() - t0;
  assert.ok(ms < 500, `65^3 bake took ${ms.toFixed(0)} ms`);
});

// ---------------------------------------------------------------------------
// Graduated filter
// ---------------------------------------------------------------------------
test('gradient nd darkens the filtered edge by the given stops, neutrally', () => {
  const src = solid(120, 90, 0.18);
  const out = run('gradient', src, { mode: 'nd', stops: -2 });
  const top = px(out, 60, 0), bottom = px(out, 60, 89), mid = px(out, 60, 45);
  assert.ok(Math.abs(top[1] - 0.18 / 4) < 1e-4, `top: ${top}`);
  assert.ok(Math.abs(bottom[1] - 0.18) < 1e-6, `bottom untouched: ${bottom}`);
  assert.ok(Math.abs(mid[1] - 0.18 / 2) < 0.01, `half way: ${mid}`);
  assert.ok(Math.abs(top[0] - top[2]) < 1e-7, 'neutral');
  const deeper = px(run('gradient', src, { mode: 'nd', stops: -3 }), 60, 10)[1];
  assert.ok(deeper < px(out, 60, 10)[1], 'more stops, darker');
});

test('gradient tint colors without changing grey luminance; angle picks the edge', () => {
  const src = solid(120, 90, 0.18);
  const out = run('gradient', src);
  const top = px(out, 60, 0);
  assert.ok(top[0] > top[1] && top[1] > top[2], `orange filter: ${top}`);
  assert.ok(Math.abs(lum(top) - 0.18) < 1e-3, `luminance kept: ${lum(top)}`);
  assert.deepEqual(px(out, 60, 89).map((v) => +v.toFixed(7)), [0.18, 0.18, 0.18]);
  const bottom = run('gradient', src, { angle: 180 }), right = run('gradient', src, { angle: 90 });
  assert.ok(Math.abs(px(bottom, 60, 0)[2] - 0.18) < 1e-6 && px(bottom, 60, 89)[2] < 0.17, 'angle 180 filters the bottom');
  assert.ok(Math.abs(px(right, 0, 45)[2] - 0.18) < 1e-6 && px(right, 119, 45)[2] < 0.17, 'angle 90 filters the right');
  const weak = px(run('gradient', src, { amount: 0.2 }), 60, 0), strong = px(run('gradient', src, { amount: 1 }), 60, 0);
  assert.ok(weak[2] > top[2] && top[2] > strong[2], 'density increases with amount');
});

test('gradient screen adds colored light and never pushes past white', () => {
  const src = sceneImg(192, 108);
  const out = run('gradient', src, { mode: 'screen', amount: 0.8 });
  for (let i = 0; i < src.rgb.length; i++) {
    assert.ok(out.rgb[i] >= src.rgb[i] - 1e-6, 'screen only lightens');
    if (src.rgb[i] <= 1) assert.ok(out.rgb[i] <= 1 + 1e-6, 'never past white');
  }
  const blk = run('gradient', solid(40, 30, 0), { mode: 'screen', amount: 0.5, softness: 0.02, position: -0.9 });
  const F = C.hexToRgb('#ff9a3c'), c = px(blk, 20, 0).map((v) => C.toDisplay(v));
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(c[k] - 0.5 * F[k]) < 2e-3, `black screened to amount x color: ${c}`);
});

test('gradient is resolution independent', () => {
  for (const p of [{}, { mode: 'nd', angle: 33, softness: 0.3, position: 0.2 }, { mode: 'screen', angle: -120 }]) {
    const a = run('gradient', solid(90, 60, 0.3), p), b = run('gradient', solid(270, 180, 0.3), p);
    for (const [u, v] of [[0.1, 0.1], [0.5, 0.5], [0.8, 0.3], [0.3, 0.9]]) {
      const ca = px(a, Math.floor(u * 90), Math.floor(v * 60)), cb = px(b, Math.floor(u * 270) + 1, Math.floor(v * 180) + 1);
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(C.toDisplay(ca[k]) - C.toDisplay(cb[k])) < 0.01, `${JSON.stringify(p)} at ${u},${v}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Star filter
// ---------------------------------------------------------------------------
const pointSrc = (w = 201, h = 201, c = [1, 1, 1]) => disc(solid(w, h, 0), w / 2, h / 2, 2, c);
/** Added luminance at distance d from the centre along a screen direction (degrees, CCW, 0 = right). */
function along(out, src, deg, d) {
  const x = Math.round(src.width / 2 - 0.5 + d * Math.cos(deg * Math.PI / 180));
  const y = Math.round(src.height / 2 - 0.5 - d * Math.sin(deg * Math.PI / 180));
  return added(out, src, x, y);
}

test('star filter draws arms along points/2 axes at the given rotation', () => {
  const src = pointSrc();
  const cases = [
    [{ angle: 0 }, [0, 90, 180, 270], [45, 135]],
    [{ angle: 45 }, [45, 135, 225, 315], [0, 90]],
    [{ angle: 0, points: '6' }, [0, 60, 120, 180, 240, 300], [30, 90]],
    [{ angle: 0, points: '8' }, [0, 45, 90, 135, 225], [22.5, 67.5]],
    [{ angle: 20 }, [20, 110, 200], [65, 155]],
  ];
  for (const [p, on, off] of cases) {
    const out = run('starFilter', src, Object.assign({ length: 0.3, intensity: 1 }, p));
    const offMax = Math.max(...off.map((a) => along(out, src, a, 25)));
    for (const a of on) {
      const v = along(out, src, a, 25);
      assert.ok(v > 0.002 && v > 8 * offMax, `${JSON.stringify(p)}: arm at ${a}deg ${v} vs off-axis ${offMax}`);
    }
  }
});

test('star filter: length, intensity, threshold and tint', () => {
  const src = pointSrc();
  const reach = (len) => along(run('starFilter', src, { angle: 0, length: len }), src, 0, 60);
  assert.ok(reach(0.4) > 4 * reach(0.1), 'longer arms reach further');
  const o1 = run('starFilter', src, { angle: 0, intensity: 0.5 }), o2 = run('starFilter', src, { angle: 0, intensity: 1.5 });
  const v1 = along(o1, src, 0, 15), v2 = along(o2, src, 0, 15);
  assert.ok(v1 > 0 && Math.abs(v2 - 3 * v1) < 1e-3 * v2 + 1e-7, 'linear in intensity');
  const grey = solid(64, 64, C.toLinear(0.6));
  assert.deepEqual(Array.from(run('starFilter', grey).rgb), Array.from(grey.rgb), 'nothing above the threshold, nothing changes');
  const dimPoint = pointSrc(201, 201, [C.toLinear(0.82), C.toLinear(0.82), C.toLinear(0.82)]);
  assert.ok(totalAdded(run('starFilter', dimPoint, { threshold: 0.95 }), dimPoint) === 0, 'light below a high threshold makes no star');
  const red = run('starFilter', src, { angle: 0, tint: '#ff3020' }), c = px(red, 100 + 15, 100);
  assert.ok(c[0] > 3 * c[2], `tinted arms: ${c}`);
  const cyanSrc = pointSrc(201, 201, [0.05, 1, 0.95]), cc = px(run('starFilter', cyanSrc, { angle: 0 }), 115, 100);
  assert.ok(cc[1] > 5 * cc[0], `arms take the color of the light: ${cc}`);
  const out = run('starFilter', src);
  for (let i = 0; i < src.rgb.length; i++) assert.ok(out.rgb[i] >= src.rgb[i] - 1e-7, 'stars only add light');
});

test('star filter favours lights over large bright areas and ignores transparent ones', () => {
  // Same light energy: one small light vs a wide bright band. The band must not throw
  // stronger arms into the dark half of the frame than the light does.
  const light = disc(solid(240, 160, 0), 120, 40, 4, [1, 1, 1]);
  const band = rect(solid(240, 160, 0), 0, 0, 240, 60, [1, 1, 1]);
  const armLight = added(run('starFilter', light, { angle: 0, length: 0.4 }), light, 120, 40 + 30);
  const armBand = added(run('starFilter', band, { angle: 0, length: 0.4 }), band, 120, 60 + 30);
  assert.ok(armLight > 0.003, `light makes a star: ${armLight}`);
  assert.ok(armBand < armLight * 0.5, `big bright area is damped: ${armBand} vs ${armLight}`);
  const ghost = pointSrc(); ghost.alpha = new Float32Array(201 * 201).fill(1);
  for (let y = 90; y < 111; y++) for (let x = 90; x < 111; x++) ghost.alpha[y * 201 + x] = 0;
  assert.ok(Math.abs(totalAdded(run('starFilter', ghost), ghost)) < 1e-9, 'transparent light makes no star');
});

// ---------------------------------------------------------------------------
// Shutter streak
// ---------------------------------------------------------------------------
test('shutter streak throws a long blue line along the angle', () => {
  const src = pointSrc(301, 151);
  const out = run('shutterStreak', src, { length: 1 });
  const right = added(out, src, 150 + 60, 75), left = added(out, src, 150 - 60, 75);
  const up = added(out, src, 150, 75 - 20), diag = added(out, src, 150 + 40, 75 - 20);
  assert.ok(right > 0.002 && left > 0.002, `horizontal streak ${left} ${right}`);
  assert.ok(Math.abs(right - left) < 0.05 * right, 'symmetric');
  assert.ok(up < right * 0.02 && diag < right * 0.02, `thin: up ${up} diag ${diag}`);
  const c = px(out, 150 + 30, 75);
  assert.ok(c[2] > c[1] && c[1] > c[0], `default tint is blue: ${c}`);
  const vert = run('shutterStreak', src, { angle: 90, length: 1 });
  assert.ok(added(vert, src, 150, 75 - 40) > 10 * added(vert, src, 150 + 40, 75), 'angle 90 is vertical');
  const tilt = run('shutterStreak', src, { angle: 30, length: 1 });
  assert.ok(along(tilt, src, 30, 50) > 10 * along(tilt, src, 0, 50), 'angle 30 tilts the streak');
});

test('shutter streak: length and intensity; nothing below the threshold', () => {
  const src = pointSrc(401, 101);
  const reach = (len) => added(run('shutterStreak', src, { length: len }), src, 200 + 150, 50);
  assert.ok(reach(1) > 4 * reach(0.2), 'longer streak reaches further');
  const v1 = added(run('shutterStreak', src, { intensity: 0.4 }), src, 230, 50);
  const v2 = added(run('shutterStreak', src, { intensity: 1.2 }), src, 230, 50);
  assert.ok(v1 > 0 && Math.abs(v2 - 3 * v1) < 1e-3 * v2 + 1e-7, 'linear in intensity');
  const grey = solid(64, 64, C.toLinear(0.7));
  assert.deepEqual(Array.from(run('shutterStreak', grey).rgb), Array.from(grey.rgb));
});

test('stars and streaks stay finite when the arms are far shorter than a pixel (tiny frames)', () => {
  // The arm taps used to be built from 2 A lam sinh(1 / (2 lam)), which overflowed
  // here (lam ~ 0.004 px): the arms turned into Infinity / NaN or silently vanished.
  for (const [w, h] of [[9, 1], [12, 7], [20, 3]]) {
    const src = solid(w, h, 0.01);
    const o = ((h >> 1) * w + (w >> 1)) * 3; src.rgb[o] = src.rgb[o + 1] = src.rgb[o + 2] = 4;
    for (const [type, p] of [['starFilter', { length: 0.01, angle: 66, intensity: 1 }], ['starFilter', { length: 0.01, points: '6', angle: 7 }], ['shutterStreak', { length: 0.02, angle: 33 }]]) {
      const out = run(type, src, p);
      assertSane(out, `${type} ${w}x${h}`);
      assert.ok(out.rgb[o + 1] > src.rgb[o + 1], `${type} ${w}x${h}: the light still gets its (centre) glint`);
    }
  }
});

test('streaks and stars are mirror-symmetric: lights near the right or bottom edge are not dimmed', () => {
  // The backward recursion used to start without the tail beyond the grid, so a
  // light near the frame's right edge threw a ~1/3 weaker streak than its mirror
  // image near the left edge.
  const W = 600, H = 400;
  const energy = (type, p, u, v) => { const src = disc(solid(W, H, 0), u * W, v * H, 2, [1, 1, 1]); return totalAdded(run(type, src, p), src); };
  for (const [type, p] of [['shutterStreak', { length: 1 }], ['shutterStreak', { length: 0.3, angle: 90 }], ['starFilter', { angle: 0, length: 0.3 }]]) {
    const l = energy(type, p, 0.03, 0.5), r = energy(type, p, 0.97, 0.5), t = energy(type, p, 0.5, 0.04), b = energy(type, p, 0.5, 0.96);
    assert.ok(l > 0 && Math.abs(l - r) < 0.01 * l, `${type} ${JSON.stringify(p)}: left ${l} vs right ${r}`);
    assert.ok(t > 0 && Math.abs(t - b) < 0.01 * t, `${type} ${JSON.stringify(p)}: top ${t} vs bottom ${b}`);
  }
});

// ---------------------------------------------------------------------------
// Preview vs final (resolution independence on scenes with real highlights)
// ---------------------------------------------------------------------------
test('preview proxy matches the downscaled full render', () => {
  const cases = [
    ['diffusion', {}], ['diffusion', { mode: 'black', size: 0.08, strength: 0.8 }],
    ['glow', {}], ['glow', { size: 0.01, intensity: 2, threshold: 0.4 }],
    ['starFilter', {}], ['starFilter', { points: '6', length: 0.3, intensity: 1.5 }],
    ['shutterStreak', {}], ['shutterStreak', { length: 1, intensity: 2, angle: 12 }],
    ['gradient', { mode: 'screen', angle: 30 }],
  ];
  for (const [type, p] of cases) {
    const r = previewVsFinal(type, p, lightsScene, 900, 600);
    assert.ok(r.effect > 0.2, `${type} ${JSON.stringify(p)} visibly does something (${r.effect.toFixed(2)})`);
    assert.ok(r.mean < 1, `${type} ${JSON.stringify(p)}: mean error ${r.mean.toFixed(2)} code values`);
    assert.ok(r.p99 < 8, `${type} ${JSON.stringify(p)}: 99th percentile error ${r.p99.toFixed(1)} code values`);
  }
});
