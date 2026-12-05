// Behavioural tests for the Color tools (engine/src/tools/20-color.js).
// Run in isolation:  CFX_ONLY=20-color.js node --test tests/tools-generic.test.mjs tests/tools-color.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine, makeScene, meanDisplayDiff } from './_load.mjs';

const LS = loadEngine();
const C = LS.color, U = LS.util;
const CTX = LS.makeContext(1000, 600);

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const def = (type) => LS.getTool(type);
const norm = (type, p) => LS.params.normalize(def(type), p || {});
const fnFor = (type, p) => def(type).color(norm(type, p), Object.assign(Object.create(CTX), { seed: 1 }));
/** Applies a tool to one LINEAR color, returns a new array. */
const lin = (type, p, c) => { const o = c.slice(); fnFor(type, p)(o); return o; };
/** Applies a tool to one DISPLAY color (0..1), returns display values. */
const disp = (type, p, d) => lin(type, p, d.map(C.toLinear)).map(C.toDisplay);
const lchOf = (c) => C.linearToOklch(c[0], c[1], c[2]);
const lchOfDisp = (d) => lchOf(d.map(C.toLinear));
const Y = (c) => C.luma(c[0], c[1], c[2]);
const hueDist = (a, b) => Math.abs(U.angleDiff(a, b));
const dispHex = (hex) => C.hexToRgb(hex);
const okHueOfHsv = (h) => lchOfDisp(C.hsvToRgb(h, 1, 1))[2];
const spread = (c) => Math.max(...c) - Math.min(...c);
const maxDiff = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

// Probe colors: a 6x6x6 display grid, a few HDR colors, greys.
const GRID = [];
for (let r = 0; r <= 5; r++) for (let g = 0; g <= 5; g++) for (let b = 0; b <= 5; b++) GRID.push([r / 5, g / 5, b / 5].map(C.toLinear));
const HDR = [[2, 1.5, 1], [4, 0.5, 0.2], [0.1, 0.3, 3], [16, 16, 16], [8, 2, 0]];
const GREY_LEVELS = [0, 1e-4, 0.002, 0.02, 0.1, 0.18, 0.5, 0.9, 1, 2, 8];
const GREYS = GREY_LEVELS.map((v) => [v, v, v]);
const SKIN = ['#e0ac69', '#c68642', '#8d5524', '#e8b6a0', '#f1c27d'].map(dispHex);
const SKY = dispHex('#4f7fc0');

const ICONS = 'sun contrast levels curve rolloff fade spot saturation temperature wheels hue split tint filter duotone bw film print bleach lut grain diffusion glow fog gradient star streak vignette edge tilt distortion aberration clarity skin sharpen letterbox'.split(' ');

// Spec table from docs/ENGINE.md: [min, max, default] for numbers, otherwise the default
// (choices: [default, options]).
const SPEC = {
  saturation: { stages: ['subject', 'camera', 'post'], params: { saturation: [0, 2, 1], vibrance: [-1, 1, 0] } },
  warmCool: { stages: ['subject', 'matte', 'camera', 'post'], params: { temperature: [-100, 100, 0], tint: [-100, 100, 0] } },
  threeWay: {
    stages: ['subject', 'post'],
    params: { shadows: 'wheel', midtones: 'wheel', highlights: 'wheel', shadowsLevel: [-1, 1, 0], midtonesLevel: [-1, 1, 0], highlightsLevel: [-1, 1, 0], saturation: [0, 2, 1] },
  },
  hslRange: { stages: ['subject', 'post'], params: { hue: [0, 360, 30], range: [5, 180, 50], softness: [0, 90, 30], hueShift: [-180, 180, 0], saturation: [0, 3, 1], lightness: [-1, 1, 0] } },
  tealOrange: { stages: ['subject', 'post'], params: { amount: [0, 1, 0.5], warmHue: [0, 90, 35], coolHue: [150, 250, 195], skinProtect: [0, 1, 0.7], saturation: [0, 1, 0.3] } },
  splitTone: { stages: ['post', 'camera'], params: { shadowHue: [0, 360, 200], shadowAmount: [0, 1, 0.3], highlightHue: [0, 360, 40], highlightAmount: [0, 1, 0.3], balance: [-1, 1, 0] } },
  tint: { stages: ['subject', 'matte', 'post'], params: { color: '#3a6ea5', amount: [0, 1, 0.25], mode: ['color', ['color', 'multiply', 'screen', 'overlay', 'softLight']] } },
  photoFilter: { stages: ['matte', 'post'], params: { color: '#ec8a00', density: [0, 1, 0.25], preserveLuminosity: true } },
  duotone: {
    stages: ['post'],
    params: { shadowColor: '#1b2a49', highlightColor: '#f2c57c', useMid: false, midColor: '#a05a5a', amount: [0, 1, 1], balance: [-1, 1, 0], contrast: [-1, 1, 0] },
  },
  blackWhite: {
    stages: ['camera', 'post', 'subject'],
    params: { filter: ['neutral', ['neutral', 'red', 'orange', 'yellow', 'green', 'blue', 'custom']], red: [-1, 2, 0.3], green: [-1, 2, 0.59], blue: [-1, 2, 0.11], amount: [0, 1, 1], contrast: [-1, 1, 0] },
  },
};
const TYPES = Object.keys(SPEC);

// Strong / unusual settings used by the robustness tests.
const STRONG = {
  saturation: { saturation: 2, vibrance: 1 },
  warmCool: { temperature: 100, tint: -100 },
  threeWay: { shadows: { angle: 200, amount: 1 }, midtones: { angle: 30, amount: 1 }, highlights: { angle: 40, amount: 1 }, shadowsLevel: 0.5, midtonesLevel: -0.5, highlightsLevel: 0.5, saturation: 1.6 },
  hslRange: { hue: 210, range: 120, softness: 60, hueShift: 90, saturation: 3, lightness: -1 },
  tealOrange: { amount: 1, saturation: 1, skinProtect: 0 },
  splitTone: { shadowAmount: 1, highlightAmount: 1, balance: 1, shadowHue: 260, highlightHue: 50 },
  tint: { mode: 'softLight', amount: 1, color: '#ff6a00' },
  photoFilter: { density: 1, color: '#1f6fd0', preserveLuminosity: false },
  duotone: { useMid: true, amount: 0.6, balance: 0.7, contrast: 0.7 },
  blackWhite: { filter: 'custom', red: 2, green: -1, blue: 0.5, amount: 0.6, contrast: 1 },
};

// ---------------------------------------------------------------------------
// Spec conformance
// ---------------------------------------------------------------------------
test('color tools match the ENGINE.md catalog (types, stages, params, ranges, defaults)', () => {
  for (const [type, spec] of Object.entries(SPEC)) {
    const d = def(type);
    assert.ok(d, `${type} registered`);
    assert.equal(d.group, 'Color', `${type}.group`);
    assert.equal(d.kind, 'color', `${type} is a color tool`);
    assert.deepEqual(d.stages, spec.stages, `${type}.stages`);
    assert.equal(d.defaultStage, spec.stages[0], `${type}.defaultStage`);
    assert.ok(ICONS.includes(d.icon), `${type}.icon "${d.icon}" is a known icon key`);
    assert.equal(typeof d.isIdentity, 'function', `${type}.isIdentity`);
    assert.equal(typeof d.summary, 'function', `${type}.summary`);
    assert.deepEqual(d.params.map((p) => p.key).sort(), Object.keys(spec.params).sort(), `${type} param keys`);
    for (const p of d.params) {
      const s = spec.params[p.key];
      assert.ok(p.label && p.label.length > 1, `${type}.${p.key} label`);
      if (s === 'wheel') {
        assert.equal(p.type, 'wheel');
        assert.deepEqual(LS.params.defaults(d)[p.key], { angle: 0, amount: 0 });
      } else if (Array.isArray(s) && typeof s[0] === 'number') {
        assert.equal(p.type, 'number', `${type}.${p.key} type`);
        assert.deepEqual([p.min, p.max, p.default], s, `${type}.${p.key} range/default`);
        assert.ok(p.step > 0, `${type}.${p.key} step`);
        if (p.min >= 0 && p.max === 1 && !p.unit) assert.equal(p.display, 'percent', `${type}.${p.key}: 0..1 amounts display as percent`);
      } else if (Array.isArray(s)) {
        assert.equal(p.type, 'choice');
        assert.equal(p.default, s[0]);
        assert.deepEqual(p.options.map((o) => o.value), s[1]);
        assert.ok(p.options.every((o) => o.label), `${type}.${p.key} option labels`);
      } else if (typeof s === 'boolean') {
        assert.equal(p.type, 'bool'); assert.equal(p.default, s);
      } else {
        assert.equal(p.type, 'color', `${type}.${p.key} is a color`); assert.equal(p.default, s);
      }
    }
  }
});

test('summaries are short strings for default and strong settings', () => {
  for (const type of TYPES) {
    for (const p of [{}, STRONG[type]]) {
      const s = def(type).summary(norm(type, p));
      assert.equal(typeof s, 'string');
      assert.ok(s.length > 0 && s.length <= 48, `${type} summary "${s}"`);
    }
  }
  assert.equal(def('warmCool').summary(norm('warmCool', { temperature: 25, tint: -10 })), 'Warmer 25 · Green 10');
  assert.equal(def('blackWhite').summary(norm('blackWhite', { filter: 'red' })), 'Red filter');
  assert.match(def('splitTone').summary(norm('splitTone', {})), /azure 30% \/ orange 30%/);
});

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------
test('identity: neutral settings are flagged and the functions really are no-ops', () => {
  const neutral = {
    saturation: {}, warmCool: {}, threeWay: {}, hslRange: {},
    tealOrange: { amount: 0 }, splitTone: { shadowAmount: 0, highlightAmount: 0 }, tint: { amount: 0 },
    photoFilter: { density: 0 }, duotone: { amount: 0 }, blackWhite: { amount: 0 },
  };
  for (const [type, p] of Object.entries(neutral)) {
    assert.equal(def(type).isIdentity(norm(type, p)), true, `${type} isIdentity(${JSON.stringify(p)})`);
    const fn = fnFor(type, p);
    let worst = 0;
    for (const c of GRID.concat(HDR, GREYS)) {
      const o = c.slice(); fn(o);
      worst = Math.max(worst, maxDiff(o.map(C.toDisplay), c.map(C.toDisplay)));
    }
    assert.ok(worst < 2e-4, `${type}: identity settings change display values by up to ${worst}`);
  }
  // ...and the default settings of the "effect" tools are not identities.
  for (const type of ['tealOrange', 'splitTone', 'tint', 'photoFilter', 'duotone', 'blackWhite']) {
    assert.equal(def(type).isIdentity(norm(type, {})), false, `${type} defaults do something`);
  }
});

// ---------------------------------------------------------------------------
// Saturation & vibrance
// ---------------------------------------------------------------------------
test('saturation: scales chroma at constant OKLab lightness and hue; 0% is greyscale', () => {
  for (const c of GRID) {
    const [L, ch, h] = lchOf(c);
    const g = lin('saturation', { saturation: 0 }, c);
    assert.ok(spread(g) < 1e-6 * Math.max(1, ...g) + 1e-9, `sat 0 of ${c} is neutral: ${g}`);
    assert.ok(Math.abs(lchOf(g)[0] - L) < 1e-6, 'sat 0 keeps OKLab lightness');
    const s = lin('saturation', { saturation: 1.5 }, c);
    const [L2, ch2, h2] = lchOf(s);
    // Exact while the color fits. Colors pushed out of the gamut are pulled back along a straight line in
    // linear RGB (continuous, unlike a constant-hue search), and right at the gamut edge (min/max channel
    // < 5%) the push turns into HSV-style saturation, e.g. (0.1,0.1,1) -> pure blue: L moves a little there.
    const edge = Math.min(...c) / Math.max(...c) < 0.05;
    assert.ok(Math.abs(L2 - L) < (edge ? 0.02 : 5e-3), `sat 150% keeps lightness: ${L} -> ${L2} for ${c}`);
    assert.ok(ch2 >= ch - 2e-3, `sat 150% never lowers chroma: ${ch} -> ${ch2}`);
    if (ch > 0.03) assert.ok(hueDist(h, h2) < 2.5, `sat 150% keeps hue: ${h} -> ${h2}`);
    for (const v of s) assert.ok(v >= 0 && v <= 1 + 1e-9, 'display-range colors stay displayable');
  }
  // A muted color really gets 1.5x chroma.
  const muted = dispHex('#8a7f70').map(C.toLinear);
  assert.ok(Math.abs(lchOf(lin('saturation', { saturation: 1.5 }, muted))[1] / lchOf(muted)[1] - 1.5) < 0.01);
});

test('saturation: greys stay grey, colors at the gamut edge stay put, ramps stay monotonic', () => {
  for (const p of [{ saturation: 2 }, { saturation: 0.3 }, { vibrance: 1 }, { vibrance: -1 }, { saturation: 2, vibrance: 1 }]) {
    for (const g of GREYS) {
      const o = lin('saturation', p, g);
      assert.ok(spread(o) <= 1e-5 * Math.max(1, g[0]), `${JSON.stringify(p)} keeps grey ${g[0]} neutral: ${o}`);
    }
  }
  // Fully saturated colors cannot get more saturated: they come back unchanged (no grey patches, and no
  // sliding along the gamut edge — in the blue fold the OKLab push would turn azure into pure blue).
  for (const p of [{ saturation: 2 }, { saturation: 1.3 }, { vibrance: 1 }, { saturation: 2, vibrance: 1 }]) {
    for (let h = 0; h < 360; h += 2.5) {
      for (const v of [0.3, 0.6, 1]) {
        const d = C.hsvToRgb(h, 1, v), o = disp('saturation', p, d);
        assert.ok(maxDiff(o, d) < 0.01, `hsv(${h},1,${v}) at ${JSON.stringify(p)}: ${d} -> ${o}`);
      }
    }
  }
  const tw = disp('threeWay', { saturation: 2 }, C.hsvToRgb(220, 1, 0.6));
  assert.ok(maxDiff(tw, C.hsvToRgb(220, 1, 0.6)) < 0.01, `three-way saturation keeps an S=1 azure: ${tw}`);
  // Chroma order along a hue ray is preserved (no inversions) for vibrance either way.
  for (const vib of [1, -1]) {
    let prev = -1;
    for (let k = 0; k <= 40; k++) {
      const c = C.oklchToLinear(0.65, 0.004 * k, 140);
      const ch = lchOf(lin('saturation', { vibrance: vib }, c))[1];
      assert.ok(ch >= prev - 1e-6, `vibrance ${vib}: chroma not monotonic at step ${k}`);
      prev = ch;
    }
  }
});

test('vibrance: favors muted colors, protects skin, negative mutes the quiet colors first', () => {
  const gain = (p, c) => lchOf(lin('saturation', p, c))[1] / lchOf(c)[1];
  const muted = C.oklchToLinear(0.6, 0.03, 250), vivid = C.oklchToLinear(0.6, 0.15, 250);
  assert.ok(gain({ vibrance: 1 }, muted) > 1.6, 'muted color boosted strongly');
  assert.ok(gain({ vibrance: 1 }, muted) > gain({ vibrance: 1 }, vivid) + 0.3, 'muted boosted more than vivid');
  assert.ok(gain({ vibrance: -1 }, muted) < gain({ vibrance: -1 }, vivid) - 0.2, 'negative vibrance mutes muted colors more');
  assert.ok(gain({ vibrance: -1 }, vivid) > 0.4, 'vivid colors keep some color at -100%');
  for (const s of SKIN) {
    const c = s.map(C.toLinear), [L, ch] = lchOf(c);
    const other = C.oklchToLinear(L, ch, 150);      // same lightness / chroma, not skin
    assert.ok(gain({ vibrance: 1 }, c) < gain({ vibrance: 1 }, other) - 0.05, `skin ${s} is protected`);
  }
});

// ---------------------------------------------------------------------------
// Warm / cool
// ---------------------------------------------------------------------------
test('warm/cool: direction, monotonic strength, ~3600 K at +100, luminance kept per pixel', () => {
  const grey = [0.18, 0.18, 0.18];
  let prev = 0;
  for (let t = -100; t <= 100; t += 10) {
    const o = lin('warmCool', { temperature: t }, grey);
    const rb = o[0] / o[2];
    assert.ok(rb > prev, `R/B rises with temperature (t=${t})`);
    prev = rb;
    assert.ok(Math.abs(Y(o) - 0.18) < 1e-9, 'grey keeps luminance');
    if (t > 0) assert.ok(o[0] > o[1] && o[1] > o[2], 'warmer: r > g > b');
    if (t < 0) assert.ok(o[2] > o[0], 'cooler: b > r');
  }
  const g3600 = C.temperatureGains(3600, 0), w = lin('warmCool', { temperature: 100 }, grey);
  assert.ok(Math.abs(w[0] / w[2] / (g3600[0] / g3600[2]) - 1) < 0.02, '+100 re-lights with a ~3600 K light');
  for (const p of [{ temperature: 100 }, { temperature: -100 }, { tint: 100 }, { temperature: 60, tint: -40 }]) {
    for (const c of GRID.concat(HDR)) {
      const o = lin('warmCool', p, c);
      assert.ok(Math.abs(Y(o) - Y(c)) <= 1e-9 + 1e-9 * Y(c), `luminance kept for ${c}`);
    }
  }
  const mag = lin('warmCool', { tint: 50 }, grey), grn = lin('warmCool', { tint: -50 }, grey);
  assert.ok(mag[1] < mag[0] && mag[1] < mag[2], '+tint is magenta');
  assert.ok(grn[1] > grn[0] && grn[1] > grn[2], '-tint is green');
});

// ---------------------------------------------------------------------------
// Three-way
// ---------------------------------------------------------------------------
test('three-way: lift tints shadows visibly but not neon, keeps white; gain keeps black', () => {
  const teal = { shadows: { angle: 195, amount: 1 } };
  const dark = disp('threeWay', teal, [0.15, 0.15, 0.15]);
  assert.ok(dark[2] > dark[0] && dark[1] > dark[0], `teal shadows: ${dark}`);
  assert.ok(spread(dark) > 0.06 && spread(dark) < 0.25, `visible but not neon (spread ${spread(dark)})`);
  assert.ok(lchOfDisp(dark)[1] < 0.06, 'shadow tint chroma stays moderate');
  assert.ok(maxDiff(disp('threeWay', teal, [1, 1, 1]), [1, 1, 1]) < 1e-9, 'lift leaves white');
  const half = disp('threeWay', { shadows: { angle: 195, amount: 0.5 } }, [0.15, 0.15, 0.15]);
  assert.ok(spread(half) < spread(dark) && spread(half) > 0.02, 'amount scales the tint');
  const warmHi = { highlights: { angle: 40, amount: 1 } };
  assert.ok(maxDiff(disp('threeWay', warmHi, [0, 0, 0]), [0, 0, 0]) < 1e-9, 'gain leaves black');
  const w = disp('threeWay', warmHi, [0.8, 0.8, 0.8]);
  assert.ok(w[0] > w[2] + 0.1, `warm highlights: ${w}`);
  const mid = { midtones: { angle: 120, amount: 1 } };
  assert.ok(maxDiff(disp('threeWay', mid, [0, 0, 0]), [0, 0, 0]) < 1e-9 && maxDiff(disp('threeWay', mid, [1, 1, 1]), [1, 1, 1]) < 1e-9,
    'gamma keeps black and white');
  const m = disp('threeWay', mid, [0.5, 0.5, 0.5]);
  assert.ok(m[1] > m[0] + 0.05 && m[1] > m[2] + 0.05, `green midtones: ${m}`);
});

test('three-way: wheels are luma-neutral, levels move the tones, tone curves stay monotonic', () => {
  const luma = (d) => 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];   // Rec.709 luma on display values
  for (const angle of [0, 60, 120, 195, 240, 300]) {
    for (const x of [0.3, 0.5, 0.7]) {
      const lifted = disp('threeWay', { shadows: { angle, amount: 0.6 } }, [x, x, x]);
      assert.ok(Math.abs(luma(lifted) - x) < 1e-6, `lift wheel ${angle} is luma-neutral at ${x}`);
      const gained = disp('threeWay', { highlights: { angle, amount: 0.6 } }, [x, x, x]);
      assert.ok(Math.abs(luma(gained) - x) < 1e-6, `gain wheel ${angle} is luma-neutral at ${x}`);
      const gam = disp('threeWay', { midtones: { angle, amount: 0.6 } }, [x, x, x]);
      assert.ok(Math.abs(luma(gam) - x) < 0.02, `gamma wheel ${angle} is nearly luma-neutral at ${x}`);
    }
  }
  assert.ok(disp('threeWay', { shadowsLevel: 1 }, [0, 0, 0])[0] > 0.1, 'shadows level + lifts black');
  assert.ok(disp('threeWay', { shadowsLevel: -1 }, [0.1, 0.1, 0.1])[0] < 0.05, 'shadows level - crushes');
  assert.ok(disp('threeWay', { midtonesLevel: 1 }, [0.5, 0.5, 0.5])[0] > 0.6, 'midtones level + brightens mids');
  assert.ok(disp('threeWay', { highlightsLevel: -1 }, [1, 1, 1])[0] < 0.75, 'highlights level - dims white');
  assert.ok(spread(lin('threeWay', { saturation: 0 }, dispHex('#c04020').map(C.toLinear))) < 1e-6, 'saturation 0 is greyscale');
  let seed = 7;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let k = 0; k < 25; k++) {
    const p = {
      shadows: { angle: rnd() * 360, amount: rnd() }, midtones: { angle: rnd() * 360, amount: rnd() }, highlights: { angle: rnd() * 360, amount: rnd() },
      shadowsLevel: rnd() * 2 - 1, midtonesLevel: rnd() * 2 - 1, highlightsLevel: rnd() * 2 - 1,
    };
    const fn = fnFor('threeWay', p);
    let prev = [-1, -1, -1];
    for (let i = 0; i <= 64; i++) {
      const v = C.toLinear(i / 64 * 1.2), o = [v, v, v]; fn(o);
      for (let ch = 0; ch < 3; ch++) { assert.ok(o[ch] >= prev[ch] - 1e-12, `monotonic tone curve (${JSON.stringify(p)})`); }
      prev = o;
    }
  }
});

// ---------------------------------------------------------------------------
// HSL range
// ---------------------------------------------------------------------------
test('hsl range: only the selected hues change, greys never do', () => {
  const edits = [{ hueShift: 40 }, { saturation: 0 }, { saturation: 3 }, { lightness: -1 }, { lightness: 1 }, { hue: 210, range: 180, softness: 90, hueShift: -90 }];
  for (const p of edits) for (const g of GREYS) assert.deepEqual(lin('hslRange', p, g), g, `grey ${g[0]} untouched by ${JSON.stringify(p)}`);
  // Default window: hue 30, range 50, softness 30 -> nothing beyond 55° from orange changes.
  for (const h of [90, 120, 180, 220, 260, 300]) {
    const d = C.hsvToRgb(h, 0.8, 0.8);
    assert.deepEqual(disp('hslRange', { saturation: 0, lightness: -1, hueShift: 50 }, d), d.map((v) => C.toDisplay(C.toLinear(v))), `hue ${h} outside the window`);
  }
  // The effect fades smoothly from the center to the edge of the window.
  let prev = Infinity;
  for (let h = 30; h <= 90; h += 5) {
    const d = C.hsvToRgb(h, 0.8, 0.9), out = disp('hslRange', { saturation: 0 }, d);
    const kept = lchOfDisp(out)[1] / lchOfDisp(d)[1];
    const effect = 1 - kept;
    assert.ok(effect <= prev + 1e-4, `effect decreases away from the center (hue ${h})`);
    prev = effect;
    if (h <= 50) assert.ok(effect > 0.99, `full effect inside the range (hue ${h})`);
    if (h >= 90) assert.ok(effect < 1e-9, 'no effect beyond range/2 + softness');
  }
});

test('hsl range: hue shift lands on the slider hue; saturation and lightness act on the range', () => {
  for (const [h, s, v] of [[30, 1, 1], [30, 0.5, 0.95], [20, 0.7, 0.6]]) {
    const out = disp('hslRange', { hueShift: 30 }, C.hsvToRgb(h, s, v));
    const target = lchOfDisp(C.hsvToRgb(h + 30, s, v))[2];
    assert.ok(hueDist(lchOfDisp(out)[2], target) < 3, `hsv(${h},${s},${v}) +30° -> OKLCh hue ${lchOfDisp(out)[2]} vs ${target}`);
  }
  // The shifted hue survives extra saturation / lightness on colors at the gamut edge (HSV hue of the result),
  // including blues, where OKLab's hue lines run along the gamut edge toward pure blue.
  const hsvHue = (d) => C.rgbToHsv(d[0], d[1], d[2])[0];
  for (const [p, d, want] of [
    [{ hue: 210, hueShift: -20, saturation: 1.4, lightness: -0.3 }, [0, 0, 1], 222],
    [{ hue: 210, hueShift: -20, saturation: 1.4 }, [0, 0, 0.6], 222],
    [{ hue: 60, hueShift: -30 }, [1, 1, 0], 30],
    [{ hue: 60, hueShift: -30, lightness: 0.5 }, [1, 1, 0], 30],
    [{ hue: 0, hueShift: 30, saturation: 2 }, [0.8, 0.2, 0.2], 30],
  ]) {
    const o = disp('hslRange', p, d);
    assert.ok(hueDist(hsvHue(o), want) < 6, `${JSON.stringify(p)} on ${d}: HSV hue ${hsvHue(o).toFixed(1)}, expected ~${want}`);
  }
  const orange = C.hsvToRgb(30, 0.7, 0.85);
  const [L0, c0] = lchOfDisp(orange);
  assert.ok(lchOfDisp(disp('hslRange', { saturation: 0 }, orange))[1] < 0.005, 'saturation 0 greys the range');
  assert.ok(lchOfDisp(disp('hslRange', { saturation: 1.5 }, orange))[1] > c0 * 1.2, 'saturation 150% enriches');
  const dark = lchOfDisp(disp('hslRange', { lightness: -1 }, orange))[0], light = lchOfDisp(disp('hslRange', { lightness: 1 }, orange))[0];
  assert.ok(dark < L0 - 0.15 && light > L0 + 0.05 && light < 1, `lightness moves L: ${dark} < ${L0} < ${light}`);
  // Darkening keeps relative contrast inside the range (no dark outlines around bright cores).
  const a = lchOfDisp(disp('hslRange', { lightness: -0.8 }, C.hsvToRgb(30, 0.6, 1)))[0] / lchOfDisp(C.hsvToRgb(30, 0.6, 1))[0];
  const b = lchOfDisp(disp('hslRange', { lightness: -0.8 }, C.hsvToRgb(30, 0.6, 0.6)))[0] / lchOfDisp(C.hsvToRgb(30, 0.6, 0.6))[0];
  assert.ok(Math.abs(a - b) < 0.02, `bright and dark oranges darken by the same factor (${a} vs ${b})`);
});

// ---------------------------------------------------------------------------
// Teal & orange
// ---------------------------------------------------------------------------
test('teal & orange: skies go teal, warm colors stay warm, shadows teal and highlights warm', () => {
  const coolOk = okHueOfHsv(195), warmOk = okHueOfHsv(35);
  const sky = SKY.map(C.toLinear), skyOut = lin('tealOrange', {}, sky);
  assert.ok(hueDist(lchOf(skyOut)[2], coolOk) < hueDist(lchOf(sky)[2], coolOk) - 4, 'sky hue moves toward the cool pole');
  const strong = lin('tealOrange', { amount: 1 }, sky);
  assert.ok(hueDist(lchOf(strong)[2], coolOk) < hueDist(lchOf(skyOut)[2], coolOk), 'amount strengthens the push');
  const orange = C.hsvToRgb(20, 0.8, 0.9).map(C.toLinear), oOut = lin('tealOrange', { skinProtect: 0 }, orange);
  assert.ok(hueDist(lchOf(oOut)[2], warmOk) < hueDist(lchOf(orange)[2], warmOk), 'red-orange moves toward the warm pole');
  const sh = lchOf(lin('tealOrange', {}, [0.03, 0.03, 0.03])), hi = lchOf(lin('tealOrange', {}, [0.8, 0.8, 0.8]));
  assert.ok(sh[1] > 0.01 && hueDist(sh[2], coolOk) < 10, `neutral shadows turn teal (C ${sh[1]}, h ${sh[2]})`);
  assert.ok(hi[1] > 0.004 && hueDist(hi[2], warmOk) < 10, `neutral highlights turn warm (C ${hi[1]}, h ${hi[2]})`);
  assert.deepEqual(lin('tealOrange', {}, [0, 0, 0]), [0, 0, 0], 'black stays black');
  // The poles themselves are fixed points of the hue field.
  for (const h of [35, 195]) {
    const c = C.hsvToRgb(h, 0.5, 0.8).map(C.toLinear);
    assert.ok(hueDist(lchOf(lin('tealOrange', { amount: 1, saturation: 0, skinProtect: 0 }, c))[2], lchOf(c)[2]) < 2, `pole ${h} keeps its hue`);
  }
});

test('teal & orange: skin protection keeps faces natural; the hue map never inverts', () => {
  for (const s of SKIN) {
    const c = s.map(C.toLinear);
    const dProt = meanAbs(lin('tealOrange', { amount: 1, skinProtect: 1 }, c), c), dNone = meanAbs(lin('tealOrange', { amount: 1, skinProtect: 0 }, c), c);
    assert.ok(dProt < dNone * 0.6 + 1e-4, `skin ${s}: protected change ${dProt} vs ${dNone}`);
  }
  for (const amount of [0.5, 1]) {
    const fn = fnFor('tealOrange', { amount, skinProtect: 0, saturation: 0 });
    let prev = null, total = 0;
    for (let h = 0; h <= 360; h += 1) {
      const o = C.hsvToRgb(h, 0.7, 0.8).map(C.toLinear); fn(o);
      const oh = C.rgbToHsv(...o.map(C.toDisplay))[0];
      if (prev !== null) {
        const step = U.angleDiff(oh, prev);
        assert.ok(step > -0.5, `hue order inverted near HSV ${h} (amount ${amount}): step ${step}`);
        total += step;
      }
      prev = oh;
    }
    assert.ok(Math.abs(total - 360) < 2, `the hue map winds once (${total})`);
  }
});

function meanAbs(a, b) { return a.reduce((s, v, i) => s + Math.abs(C.toDisplay(v) - C.toDisplay(b[i])), 0) / 3; }

// ---------------------------------------------------------------------------
// Split tone
// ---------------------------------------------------------------------------
test('split tone: shadows take the shadow hue, highlights the highlight hue, balance moves the split', () => {
  const p = { shadowHue: 200, highlightHue: 40, shadowAmount: 0.6, highlightAmount: 0.6 };
  const sh = lchOf(lin('splitTone', p, [0.03, 0.03, 0.03])), hi = lchOf(lin('splitTone', p, [0.7, 0.7, 0.7]));
  assert.ok(sh[1] > 0.02 && hueDist(sh[2], okHueOfHsv(200)) < 3, `shadow tint hue ${sh[2]} vs ${okHueOfHsv(200)}`);
  assert.ok(hi[1] > 0.02 && hueDist(hi[2], okHueOfHsv(40)) < 3, `highlight tint hue ${hi[2]} vs ${okHueOfHsv(40)}`);
  // Toning keeps lightness (exactly while the tint fits; within 1e-3 where it has to be absorbed near the gamut edge).
  for (const g of GREYS) assert.ok(Math.abs(lchOf(lin('splitTone', p, g))[0] - lchOf(g)[0]) < 1e-3, 'toning keeps lightness');
  assert.deepEqual(lin('splitTone', p, [0, 0, 0]), [0, 0, 0], 'black stays black');
  const warmth = (bal) => { const o = lch(lin('splitTone', { ...p, balance: bal }, [0.18, 0.18, 0.18])); return o; };
  const toward = (o, hue) => o[1] * Math.cos((o[2] - hue) * Math.PI / 180);
  const hh = okHueOfHsv(40);
  assert.ok(toward(warmth(1), hh) > toward(warmth(0), hh) + 0.01 && toward(warmth(0), hh) > toward(warmth(-1), hh) + 0.01, 'balance + favors the highlight tint');
  // Vivid colors at the gamut edge are not washed out by the tint.
  for (const d of [[1, 0, 0], [1, 1, 0], [0, 0, 1], [0, 1, 0]]) assert.ok(maxDiff(disp('splitTone', p, d), d) < 1e-3, `edge color ${d} kept`);
  function lch(c) { return lchOf(c); }
});

// ---------------------------------------------------------------------------
// Tint
// ---------------------------------------------------------------------------
test('tint: blend modes behave like Photoshop layers (and their neutral colors are no-ops)', () => {
  const probes = GRID.map((c) => c.map(C.toDisplay));
  const neutral = [['multiply', '#ffffff'], ['screen', '#000000'], ['overlay', '#808080'], ['softLight', '#808080']];
  for (const [mode, color] of neutral) {
    for (const d of probes) assert.ok(maxDiff(disp('tint', { mode, color, amount: 1 }, d), d) < 0.006, `${mode} with ${color} is neutral`);
  }
  for (const d of probes) {
    const m = disp('tint', { mode: 'multiply', color: '#3a6ea5', amount: 1 }, d), s = disp('tint', { mode: 'screen', color: '#3a6ea5', amount: 1 }, d);
    for (let i = 0; i < 3; i++) { assert.ok(m[i] <= d[i] + 1e-9, 'multiply darkens'); assert.ok(s[i] >= d[i] - 1e-9, 'screen lightens'); }
  }
  let prev = 0;
  for (const amount of [0.25, 0.5, 0.75, 1]) {
    const dist = maxDiff(disp('tint', { mode: 'overlay', color: '#ff8000', amount }, [0.4, 0.5, 0.6]), [0.4, 0.5, 0.6]);
    assert.ok(dist > prev, 'stronger with amount'); prev = dist;
  }
});

test('tint (color mode): takes the tint hue at the pixel lightness; whites stay white', () => {
  const tintHue = lchOfDisp(dispHex('#3a6ea5'))[2];
  for (const v of [0.1, 0.18, 0.5]) {
    const o = lchOf(lin('tint', { amount: 1 }, [v, v, v]));
    assert.ok(hueDist(o[2], tintHue) < 2 && o[1] > 0.02, `grey ${v} takes the tint hue`);
    assert.ok(Math.abs(o[0] - lchOf([v, v, v])[0]) < 1e-6, 'lightness kept');
  }
  assert.ok(maxDiff(disp('tint', { amount: 1 }, [1, 1, 1]), [1, 1, 1]) < 1e-4, 'white stays white (no clipped hue shift)');
  const half = lchOf(lin('tint', { amount: 0.5 }, dispHex('#c08040').map(C.toLinear)));
  assert.ok(half[1] > 0.005, 'partial amount mixes toward the tint');
});

// ---------------------------------------------------------------------------
// Photo filter
// ---------------------------------------------------------------------------
test('photo filter: colored glass with optional luminosity compensation', () => {
  const grey = [0.18, 0.18, 0.18];
  const warm = lin('photoFilter', {}, grey);
  assert.ok(warm[0] > warm[1] && warm[1] > warm[2], `default orange glass warms: ${warm}`);
  assert.ok(Math.abs(Y(warm) - 0.18) < 1e-9, 'preserve luminosity keeps neutral luminance');
  const dark = lin('photoFilter', { preserveLuminosity: false }, grey);
  assert.ok(Y(dark) < 0.18 * 0.95, 'without compensation the glass darkens');
  let prev = 1;
  for (const density of [0.2, 0.4, 0.6, 0.8, 1]) {
    const o = lin('photoFilter', { density }, grey);
    assert.ok(o[2] / o[0] < prev, 'denser glass, stronger color'); prev = o[2] / o[0];
  }
  for (const d of [0.5, 1]) assert.deepEqual(lin('photoFilter', { color: '#ffffff', density: d }, [0.2, 0.5, 0.1]), [0.2, 0.5, 0.1], 'clear glass is a no-op');
  const blueSky = lin('photoFilter', { density: 1 }, [0.05, 0.15, 0.6]);
  assert.ok(Math.min(...blueSky) >= 0 && blueSky[2] > 0.01, 'even dense glass never blocks a channel completely');
});

// ---------------------------------------------------------------------------
// Duotone
// ---------------------------------------------------------------------------
test('duotone: maps luminance onto the gradient (black -> shadows, white -> highlights)', () => {
  const p = {};
  assert.ok(maxDiff(disp('duotone', p, [0, 0, 0]), dispHex('#1b2a49')) < 1.5 / 255, 'black -> shadow color');
  assert.ok(maxDiff(disp('duotone', p, [1, 1, 1]), dispHex('#f2c57c')) < 1.5 / 255, 'white -> highlight color');
  // Output depends only on luminance.
  const a = C.oklchToLinear(0.6, 0.12, 30), y = Y(a), b = [y, y, y];
  assert.ok(maxDiff(lin('duotone', p, a), lin('duotone', p, b)) < 1e-9, 'same luminance, same output');
  // Darker in, darker out.
  let prev = -1;
  for (let i = 0; i <= 50; i++) {
    const v = C.toLinear(i / 50), L = lchOf(lin('duotone', p, [v, v, v]))[0];
    assert.ok(L >= prev - 1e-6, 'monotonic in luminance'); prev = L;
  }
  const mid = disp('duotone', { useMid: true }, [0.5, 0.5, 0.5]);
  const midD = maxDiff(mid, dispHex('#a05a5a'));
  assert.ok(midD < 0.04, `display-mid grey -> mid color (off by ${midD})`);
  const Lb = (bal) => lchOf(lin('duotone', { balance: bal }, [0.18, 0.18, 0.18]))[0];
  assert.ok(Lb(0.8) > Lb(0) + 0.05 && Lb(0) > Lb(-0.8) + 0.05, 'balance + gives more to the highlight color');
  const Lc = (con, v) => lchOf(lin('duotone', { contrast: con }, [v, v, v]))[0];
  assert.ok(Lc(0.8, 0.03) < Lc(0, 0.03) && Lc(0.8, 0.6) > Lc(0, 0.6), 'contrast + spreads the tones');
  const half = disp('duotone', { amount: 0.5 }, [0.2, 0.5, 0.8]), full = disp('duotone', {}, [0.2, 0.5, 0.8]);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(half[i] - (0.5 * [0.2, 0.5, 0.8][i] + 0.5 * full[i])) < 1e-6, 'amount mixes in display space');
});

// ---------------------------------------------------------------------------
// Black & white
// ---------------------------------------------------------------------------
test('black & white: channel mixer with classic filters, neutral greys keep their value', () => {
  const filters = ['neutral', 'red', 'orange', 'yellow', 'green', 'blue'];
  for (const filter of filters) {
    for (const c of GRID) { const o = lin('blackWhite', { filter }, c); assert.ok(spread(o) < 1e-12, `${filter}: monochrome`); }
    for (const g of GREYS) assert.ok(Math.abs(lin('blackWhite', { filter }, g)[0] - g[0]) < 1e-9 * Math.max(1, g[0]), `${filter}: grey ${g[0]} keeps its value`);
  }
  const sky = SKY.map(C.toLinear), skin = SKIN[1].map(C.toLinear), v = (filter, c) => lin('blackWhite', { filter }, c)[0];
  assert.ok(v('red', sky) < v('orange', sky) && v('orange', sky) < v('yellow', sky) && v('yellow', sky) < v('neutral', sky), 'red > orange > yellow darken the sky');
  assert.ok(v('blue', sky) > v('neutral', sky) * 1.5, 'blue filter lightens the sky');
  assert.ok(v('red', skin) > v('neutral', skin) && v('blue', skin) < v('neutral', skin), 'red lightens skin, blue darkens it');
  const custom = lin('blackWhite', { filter: 'custom', red: 1, green: 0, blue: 0 }, [0.3, 0.6, 0.9]);
  assert.deepEqual(custom, [0.3, 0.3, 0.3], 'custom weights are a channel mixer in linear light');
  assert.deepEqual(lin('blackWhite', { filter: 'custom', red: 0, green: -1, blue: 0 }, [0.3, 0.6, 0.9]), [0, 0, 0], 'negative results clamp to black');
  const c = [0.6, 0.2, 0.1], half = lin('blackWhite', { amount: 0.5 }, c), full = lin('blackWhite', {}, c);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(half[i] - (c[i] + full[i]) / 2) < 1e-12, 'amount mixes back to color');
  const lo = lin('blackWhite', { contrast: 0.7 }, [0.02, 0.02, 0.02])[0], hi = lin('blackWhite', { contrast: 0.7 }, [0.6, 0.6, 0.6])[0];
  assert.ok(lo < 0.02 && hi > 0.6, 'contrast deepens shadows and brightens highlights');
  const flo = lin('blackWhite', { contrast: -0.7 }, [0.02, 0.02, 0.02])[0], fhi = lin('blackWhite', { contrast: -0.7 }, [0.6, 0.6, 0.6])[0];
  assert.ok(flo > 0.02 && fhi < 0.6, 'negative contrast lifts shadows and lowers highlights');
});

test('negative contrast (black & white, duotone) keeps finite slopes at black and white', () => {
  // A power curve x^k with k < 1 has an infinite slope at 0 and 1: code value 1 jumped to ~24 and 254 to ~228.
  const cv = (type, p, v) => disp(type, p, [v / 255, v / 255, v / 255])[0] * 255;
  const bw = { shadowColor: '#000000', highlightColor: '#ffffff' };
  for (const [type, extra] of [['blackWhite', {}], ['duotone', bw]]) {
    for (const contrast of [-1, -0.5]) {
      const p = { ...extra, contrast };
      assert.ok(cv(type, p, 0) < 0.5 && cv(type, p, 255) > 254.5, `${type} ${contrast}: black and white stay`);
      assert.ok(cv(type, p, 1) < 4, `${type} ${contrast}: code value 1 -> ${cv(type, p, 1).toFixed(1)}`);
      assert.ok(cv(type, p, 254) > 250, `${type} ${contrast}: code value 254 -> ${cv(type, p, 254).toFixed(1)}`);
      let prev = -1;
      for (let v = 0; v <= 255; v += 5) { const o = cv(type, p, v); assert.ok(o >= prev - 1e-9, `${type} ${contrast}: monotonic`); prev = o; }
    }
  }
  // Duotone balance is a bias curve with finite slopes too (a gamma would spread near-black noise across the ramp).
  for (const balance of [1, -1]) {
    const p = { ...bw, balance };
    assert.ok(cv('duotone', p, 1) < 4 && cv('duotone', p, 254) > 250, `duotone balance ${balance}: ends stay put`);
  }
});

// ---------------------------------------------------------------------------
// Pipeline: LUT baking, robustness, alpha, tiny images, preview vs final
// ---------------------------------------------------------------------------
function lookWith(type, params, stage) {
  const look = LS.look.create('t');
  const t = LS.look.addTool(look, type, stage, params);
  t.id = 'fixed';
  return look;
}

test('LUT-baked renders match the exact functions (smooth enough to bake) and stay finite', () => {
  const sc = makeScene(LS, 160, 90);
  const src = LS.image.fromInterleaved(sc.data, sc.width, sc.height);
  for (const type of TYPES) {
    for (const p of [{}, STRONG[type]]) {
      if (def(type).isIdentity(norm(type, p))) continue;
      const out = LS.render(src, lookWith(type, p));
      const exact = src.clone(), fn = fnFor(type, p), c = [0, 0, 0];
      for (let i = 0; i < exact.rgb.length; i += 3) {
        c[0] = exact.rgb[i]; c[1] = exact.rgb[i + 1]; c[2] = exact.rgb[i + 2]; fn(c);
        exact.rgb[i] = c[0]; exact.rgb[i + 1] = c[1]; exact.rgb[i + 2] = c[2];
      }
      for (const v of out.rgb) assert.ok(Number.isFinite(v) && v >= 0, `${type}: finite, non-negative`);
      const err = meanDisplayDiff(LS, out, exact) * 255;
      assert.ok(err < 1.0, `${type} ${JSON.stringify(p)}: LUT vs exact mean error ${err.toFixed(2)} code values`);
    }
  }
});

test('alpha is left alone and tiny images (1x1, 3x2) render', () => {
  for (const type of TYPES) {
    for (const [w, h] of [[1, 1], [3, 2]]) {
      const data = new Uint8Array(w * h * 4);
      for (let i = 0; i < data.length; i++) data[i] = (i * 67 + 13) % 256;
      const img = LS.image.fromInterleaved(data, w, h, { components: 4 });
      const alpha = Float32Array.from(img.alpha);
      const out = LS.render(img, lookWith(type, STRONG[type]));
      assert.equal(out.width, w); assert.equal(out.height, h);
      assert.deepEqual(Array.from(out.alpha), Array.from(alpha), `${type}: alpha untouched`);
      for (const v of out.rgb) assert.ok(Number.isFinite(v) && v >= 0, `${type}: ${w}x${h} finite`);
    }
  }
});

test('preview render matches the downscaled final render (strong settings)', () => {
  const big = makeScene(LS, 384, 216), small = makeScene(LS, 128, 72);
  for (const type of TYPES) {
    const look = lookWith(type, STRONG[type]);
    const A = LS.render(LS.image.fromInterleaved(big.data, 384, 216), look);
    const B = LS.render(LS.image.fromInterleaved(small.data, 128, 72), look, { quality: 'preview', sourceWidth: 384, sourceHeight: 216 });
    const err = meanDisplayDiff(LS, LS.image.resize(A, 128, 72), B) * 255;
    assert.ok(err < 4, `${type}: preview vs final ${err.toFixed(2)} code values`);
  }
});

test('no seams: neighbouring input colors give neighbouring outputs (fine hue / saturation / value sweeps)', () => {
  // Gamut mapping along constant-OKLab-hue rays jumped by up to dE 0.04 near blue and pale yellow, where the
  // gamut surface folds back across those rays (visible as seams in skies at saturation 200% or in split
  // tone). A step counts as a jump when the output moves > 30x more than the input (OKLab distance).
  const lab = (c) => C.linearToOklab(c[0], c[1], c[2]);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  function worstJump(fn, gen, n) {
    let pi = null, po = null, worst = 0, at = null;
    for (let i = 0; i <= n; i++) {
      const d = gen(i / n), c = d.map(C.toLinear), o = c.slice(); fn(o);
      const li = lab(c), lo = lab(o);
      if (pi) { const j = dist(lo, po); if (j > 30 * dist(li, pi) && j > worst) { worst = j; at = d; } }
      pi = li; po = lo;
    }
    return [worst, at];
  }
  const cases = [
    ['saturation', { saturation: 2 }, 0.006], ['saturation', { saturation: 2, vibrance: 1 }, 0.006], ['saturation', { vibrance: 0.5 }, 0.006],
    ['threeWay', STRONG.threeWay, 0.006], ['splitTone', {}, 0.006], ['splitTone', { shadowAmount: 1, highlightAmount: 1, balance: -1 }, 0.006],
    ['tealOrange', {}, 0.006], ['tealOrange', STRONG.tealOrange, 0.006], ['tint', { amount: 1 }, 0.006], ['tint', { amount: 0.5, color: '#ffd000' }, 0.006],
    ['hslRange', STRONG.hslRange, 0.025], ['hslRange', { hueShift: 180 }, 0.025],
  ];
  for (const [type, p, limit] of cases) {
    const fn = fnFor(type, p);
    const sweeps = [];
    for (const s of [0.6, 0.9, 1]) for (const v of [0.4, 0.85, 1]) sweeps.push([(t) => C.hsvToRgb(t * 360, s, v), 3600]);
    for (let h = 0; h < 360; h += 15) for (const v of [0.2, 0.85]) { sweeps.push([(t) => C.hsvToRgb(h, t, v), 800]); sweeps.push([(t) => C.hsvToRgb(h, 0.3 + 0.7 * (h % 30 ? 1 : 0.5), t), 800]); }
    for (const [gen, n] of sweeps) {
      const [j, at] = worstJump(fn, gen, n);
      assert.ok(j <= limit, `${type} ${JSON.stringify(p)}: output jumps by dE ${j.toFixed(4)} near display ${at && at.map((v) => v.toFixed(3))}`);
    }
  }
});

test('HDR input keeps its headroom and stays finite for every tool', () => {
  for (const type of TYPES) {
    const fn = fnFor(type, STRONG[type]);
    for (const c of HDR.concat([[1e5, 0, 0], [NaN, 0.5, 0.5], [-1, 0.5, 2]])) {
      const o = c.slice(); fn(o);
      for (const v of o) assert.ok(Number.isFinite(v) && v >= 0, `${type}: ${c} -> ${o}`);
    }
  }
  // Display-referred tools don't squash a bright HDR highlight back to white.
  assert.ok(lin('saturation', { saturation: 1.2 }, [4, 2, 1])[0] > 3, 'saturation keeps HDR headroom');
});

test('65^3 LUT bake of every color tool stays well under 0.5 s', () => {
  const report = [];
  for (const type of TYPES) {
    const fn = fnFor(type, STRONG[type]);
    LS.lut.bake([fn], 17);
    const t0 = performance.now();
    LS.lut.bake([fn], 65);
    const ms = performance.now() - t0;
    report.push(`${type} ${ms.toFixed(0)}ms`);
    assert.ok(ms < 500, `${type}: 65^3 bake took ${ms.toFixed(0)} ms`);
  }
  console.log('# 65^3 bake (strong settings): ' + report.join(', '));
});
