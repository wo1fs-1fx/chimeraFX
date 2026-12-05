// LS.pick (engine/src/core/96-pick.js): the maths behind the colour pickers and
// eyedroppers — conversions for picker fields, hue / amount / wheel picks, hue
// statistics for drags, the neutralize solver (white balance, three-way wheels) and the
// declarative pick hints on the Color tools (docs/ENGINE.md, "Pick hints").
// Run in isolation:  CFX_ONLY=20-color.js node --test tests/pick.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadEngine } from './_load.mjs';

const LS = loadEngine();
const P = LS.pick, C = LS.color, U = LS.util;
const needColor = !LS.getTool('warmCool') && 'needs engine/src/tools/20-color.js';
const CTX = Object.create(LS.makeContext(1000, 1000));

/** Linear output of tool `type` with `params` for a linear input. */
function outOf(type, params, lin) {
  const d = LS.getTool(type), c = lin.slice();
  d.color(LS.params.normalize(d, params), CTX)(c);
  return c;
}
const chromaOut = (type, params, lin) => P.chroma(outOf(type, params, lin));
const toLin = (d) => d.map(C.toLinear);
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (tol ${tol})`);
const hueNear = (a, b, tol, msg) => assert.ok(Math.abs(U.angleDiff(a, b)) <= tol, `${msg || ''} hue ${a} vs ${b} (tol ${tol})`);
const onLattice = (v, step) => Math.abs(v / step - Math.round(v / step)) < 1e-6;

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------
test('conversions: hex parsing, 0..255 RGB and HSV round-trip', () => {
  assert.equal(P.parseHex('#ABCDEF'), '#abcdef');
  assert.equal(P.parseHex(' abc '), '#aabbcc');
  assert.equal(P.parseHex('#0f0'), '#00ff00');
  for (const bad of ['', '#12345', '#1234567', 'zzzzzz', null, undefined, 42, [1, 2, 3]]) assert.equal(P.parseHex(bad), null, String(bad));

  for (let i = 0; i < 4096; i += 7) {
    const rgb = [(i >> 8) * 17, ((i >> 4) & 15) * 17, (i & 15) * 17];
    const hex = P.rgb255ToHex(rgb[0], rgb[1], rgb[2]);
    assert.deepEqual(P.hexToRgb255(hex), rgb, hex);
    const hsv = P.hexToHsv(hex);
    assert.ok(hsv[0] >= 0 && hsv[0] < 360 && hsv[1] >= 0 && hsv[1] <= 1 && hsv[2] >= 0 && hsv[2] <= 1, hex);
    assert.equal(P.hsvToHex(hsv[0], hsv[1], hsv[2]), hex, 'HSV round trip ' + hex);
  }
  assert.equal(P.rgb255ToHex(-20, 300, 127.6), '#00ff80', 'rounded and clamped');
  assert.equal(P.hsvToHex(720 + 120, 1, 1), '#00ff00', 'hue wraps');
  assert.equal(P.hexToHsv('nope'), null);

  // Samples: hex, display triplet, renderer sample; junk -> null.
  assert.deepEqual(P.displayOf('#ff8000'), [1, 128 / 255, 0]);
  assert.deepEqual(P.displayOf([0.5, -1, 2]), [0.5, 0, 2], 'negatives -> 0, HDR kept');
  const lin = [0.2, 0.05, 0.9];
  const smp = { linear: lin, display: lin.map(C.toDisplay), hex: '#000000' };
  assert.deepEqual(P.linearOf(smp), lin, 'a renderer sample keeps its own linear values');
  assert.deepEqual(P.displayOf(smp), smp.display);
  assert.deepEqual(P.displayOf({ linear: lin }), lin.map(C.toDisplay));
  assert.deepEqual(P.displayOf({ hex: '#102030' }), P.displayOf('#102030'));
  for (let k = 0; k < 3; k++) near(P.linearOf('#336699')[k], C.hexToLinear('#336699')[k], 1e-12);
  assert.equal(P.hexOf([2, 0.5, -1]), '#ff8000');
  for (const bad of [null, undefined, 'nope', [NaN, 0, 0], [0, 0], {}, { display: [0, Infinity, 0] }, 7]) {
    assert.equal(P.displayOf(bad), null, JSON.stringify(bad));
    assert.equal(P.linearOf(bad), null, JSON.stringify(bad));
  }
});

// ---------------------------------------------------------------------------
// Hue picks
// ---------------------------------------------------------------------------
test('hueOf: the HSV hue of the display colour, null for greys (HSV saturation < 0.05)', () => {
  const cases = [['#ff0000', 0], ['#ffff00', 60], ['#00ff00', 120], ['#00ffff', 180], ['#0000ff', 240], ['#ff00ff', 300], ['#ff8000', 30.1]];
  for (const [hex, h] of cases) hueNear(P.hueOf(hex), h, 0.15, hex);
  for (const grey of ['#808080', '#000000', '#ffffff', '#7f8080', '#f4f2f3', [0.5, 0.49, 0.5], { linear: [0.2, 0.2, 0.2] }]) {
    assert.equal(P.hueOf(grey), null, JSON.stringify(grey));
  }
  // The threshold: 4.9% saturation has no hue, 5.1% has one.
  assert.equal(P.hueOf(C.hsvToRgb(200, 0.049, 0.8)), null);
  hueNear(P.hueOf(C.hsvToRgb(200, 0.051, 0.8)), 200, 1e-9);
  // Hue is scale-invariant, so HDR display values (> 1) work.
  hueNear(P.hueOf([2, 1, 0]), 30, 1e-9);
  assert.equal(P.hueOf('junk'), null);
});

test('hueAmountOf: hue plus amount = HSV saturation rounded to 0.01 (Lightroom-like)', () => {
  const r = P.hueAmountOf(C.hsvToRgb(210, 0.437, 0.6));
  hueNear(r.hue, 210, 1e-9);
  assert.equal(r.amount, 0.44);
  assert.deepEqual(P.hueAmountOf('#ff0000'), { hue: 0, amount: 1 });
  assert.equal(P.hueAmountOf('#7f8080'), null, 'greys have no hue');
  assert.equal(P.hueAmountOf(null), null);
});

test('hueStats: weighted circular mean (350° and 10° give 0°), chroma gate, spread', () => {
  const at = (h, s, v) => C.hsvToRgb(h, s === undefined ? 0.8 : s, v === undefined ? 0.9 : v);
  const a = P.hueStats([at(350), at(10)]);
  hueNear(a.center, 0, 1e-9, 'mean across 0°');
  assert.ok(a.center >= 0 && a.center < 360);
  near(a.spread, 10, 1e-9, 'spread');
  assert.equal(a.n, 2);
  assert.ok(a.r > 0.98);
  // Greys weigh nothing (the HSL Range gate), so they neither move the mean nor widen the spread.
  const b = P.hueStats([at(350), at(10), '#808080', '#ffffff', [0.4, 0.4, 0.401]]);
  hueNear(b.center, 0, 1e-9); near(b.spread, 10, 1e-9); assert.equal(b.n, 2);
  // Extra weights pull the mean.
  const c = P.hueStats([at(350), at(10)], [3, 1]);
  assert.ok(U.angleDiff(c.center, 0) < -2 && U.angleDiff(c.center, 0) > -10, 'weighted toward 350°: ' + c.center);
  // Faint colours count toward the mean but not the spread while clear colours exist.
  const faint = C.hsvToRgb(90, 0.03, 0.6), fl = toLin(faint);
  const gate = U.smoothstep(0.004, 0.05, P.chroma(fl));
  assert.ok(gate > 0 && gate < 0.25, 'probe colour is faint: gate ' + gate);
  const d = P.hueStats([at(200), at(220), faint]);
  near(d.spread, Math.abs(U.angleDiff(220, d.center)), 1e-9, 'faint sample ignored in the spread');
  // Mean resultant length near 0 when hues are all round the circle.
  assert.ok(P.hueStats([at(0), at(120), at(240)]).r < 1e-6);
  // Nothing coloured -> null.
  assert.equal(P.hueStats(['#808080', '#000000']), null);
  assert.equal(P.hueStats([]), null);
  assert.equal(P.hueStats(null), null);
  assert.equal(P.hueStats([at(10)], [0]), null, 'zero weights');
  // Width for HSL Range's `range`: twice the spread plus 3° per side, clamped.
  assert.equal(P.rangeFromSpread(10, 5, 180), 26);
  assert.equal(P.rangeFromSpread(0, 5, 180), 6);
  assert.equal(P.rangeFromSpread(170, 5, 180), 180);
});

// ---------------------------------------------------------------------------
// Colour wheels
// ---------------------------------------------------------------------------
test('wheelFromColor lands the puck where the wheel draws that colour (round trip)', () => {
  const W = P.WHEEL;
  const drawn = (angle, t) => C.hsvToRgb(angle, W.sat * Math.pow(t, W.satExp), W.val + W.valGain * Math.pow(t, W.valExp));
  for (let angle = 0; angle < 360; angle += 13.7) {
    for (const t of [0.05, 0.2, 0.5, 0.8, 1]) {
      // Exact colours: back within the wheel's own rounding (0.1°, 0.001).
      const v = P.wheelFromColor(drawn(angle, t));
      hueNear(v.angle, angle, 0.05 + 1e-9, `angle at ${angle}/${t}`);
      near(v.amount, t, 0.0005 + 1e-9, `amount at ${angle}/${t}`);
      assert.ok(onLattice(v.angle, 0.1) && onLattice(v.amount, 0.001), 'rounded like the wheel widget');
      // Through an 8-bit hex (what a swatch or an 8-bit image gives): within what the
      // rounding of each channel by half a code value can move hue and saturation.
      if (t >= 0.2) {
        const S = W.sat * Math.pow(t, W.satExp), V = W.val + W.valGain * Math.pow(t, W.valExp), dS = 1.5 / 255 / V;
        const hex = P.wheelColor({ angle, amount: t });
        const w = P.wheelFromColor(hex);
        hueNear(w.angle, angle, 60 * dS / S + 0.05, `hex angle at ${angle}/${t}`);
        const dAmount = dS * Math.pow(S / W.sat, 1 / W.satExp - 1) / (W.satExp * W.sat);
        near(w.amount, t, dAmount + 0.0005, `hex amount at ${angle}/${t}`);
        assert.equal(P.wheelColor(w), P.wheelColor({ angle: w.angle, amount: w.amount }));
      }
    }
  }
  // Greys sit in the centre and keep the given angle (as the wheel keeps it at amount 0).
  assert.deepEqual(P.wheelFromColor('#808080', 123.4), { angle: 123.4, amount: 0 });
  assert.deepEqual(P.wheelFromColor('#808080'), { angle: 0, amount: 0 });
  // Colours more saturated than the disc draws land on the rim.
  assert.deepEqual(P.wheelFromColor('#ff0000'), { angle: 0, amount: 1 });
  assert.equal(P.wheelFromColor('junk'), null);
  // The angle never comes back as 360.
  assert.ok(P.wheelFromColor(C.hsvToRgb(359.97, 0.5, 0.6)).angle === 0);
});

test('the wheel mapping matches the Studio wheel bitmap (ui/src/50-widgets.js)', () => {
  const src = readFileSync(new URL('../ui/src/50-widgets.js', import.meta.url), 'utf8');
  const m = /sat\s*=\s*([\d.]+)\s*\*\s*Math\.pow\(t,\s*([\d.]+)\);\s*val\s*=\s*([\d.]+)\s*\+\s*([\d.]+)\s*\*\s*Math\.pow\(t,\s*([\d.]+)\)/.exec(src);
  assert.ok(m, 'wheelBitmap still draws sat = a * t^b; val = c + d * t^e (update LS.pick.WHEEL with it)');
  assert.deepEqual(m.slice(1).map(Number), [P.WHEEL.sat, P.WHEEL.satExp, P.WHEEL.val, P.WHEEL.valGain, P.WHEEL.valExp]);
});

// ---------------------------------------------------------------------------
// Neutralize
// ---------------------------------------------------------------------------
test('neutralize: Warm / Cool white balance removes warm, cool, green and magenta casts', { skip: needColor }, () => {
  const def = LS.getTool('warmCool');
  P.solveNeutral('warmCool', {}, undefined, [0.3, 0.2, 0.1]);   // warm-up (JIT), not timed
  const casts = {
    'warm grey': [0.56, 0.5, 0.41], 'cool grey': [0.42, 0.48, 0.58], 'green cast': [0.47, 0.55, 0.46],
    'magenta white': [0.93, 0.85, 0.92], 'warm shadow': [0.12, 0.1, 0.08],
  };
  for (const [name, d] of Object.entries(casts)) {
    const lin = toLin(d);
    const t0 = performance.now();
    const r = P.solveNeutral('warmCool', {}, undefined, lin);
    const ms = performance.now() - t0;
    assert.ok(r.before > 0.01, `${name}: has a cast (${r.before})`);
    assert.ok(r.after < 1e-3, `${name}: OKLab chroma after ${r.after}`);
    near(chromaOut('warmCool', r.patch, lin), r.after, 1e-12, `${name}: reported residual`);
    assert.equal(r.partial, false, name);
    assert.deepEqual(Object.keys(r.patch).sort(), ['temperature', 'tint'], `${name}: patches the white-balance pair only`);
    for (const k of ['temperature', 'tint']) {
      const s = def.params.find((p) => p.key === k);
      assert.ok(r.patch[k] >= s.min && r.patch[k] <= s.max && onLattice(r.patch[k], s.step), `${name}: ${k} = ${r.patch[k]}`);
    }
    assert.ok(r.evals <= 2500, `${name}: ${r.evals} evaluations`);
    assert.ok(ms < 100, `${name}: took ${ms.toFixed(1)} ms`);
    assert.deepEqual(P.neutralize('warmCool', {}, ['temperature', 'tint'], lin), r.patch, 'neutralize() = solveNeutral().patch; keys as a list');
  }
  // Sign sanity: a warm cast is fixed by cooling (temperature < 0), a green cast by magenta (tint > 0).
  assert.ok(P.neutralize('warmCool', {}, undefined, toLin(casts['warm grey'])).temperature < -20);
  assert.ok(P.neutralize('warmCool', {}, undefined, toLin(casts['cool grey'])).temperature > 20);
  assert.ok(P.neutralize('warmCool', {}, undefined, toLin(casts['green cast'])).tint > 50);
  assert.ok(P.neutralize('warmCool', {}, undefined, toLin(casts['magenta white'])).tint < -20);
  // Works from any current setting, and the rest of the look's params are irrelevant to it.
  const r2 = P.solveNeutral('warmCool', { temperature: 70, tint: -40 }, undefined, toLin(casts['warm grey']));
  assert.ok(r2.after < 1e-3, 'from a non-default start: ' + r2.after);
});

test('neutralize: Three-Way wheels remove casts in the shadows, midtones and highlights', { skip: needColor }, () => {
  const cases = [
    ['shadows', 'cool shadow', [0.10, 0.13, 0.18]], ['shadows', 'warm black', [0.05, 0.03, 0.02]],
    ['midtones', 'green mid', [0.42, 0.5, 0.41]], ['midtones', 'magenta mid', [0.5, 0.42, 0.52]],
    ['highlights', 'warm highlight', [0.95, 0.88, 0.78]], ['highlights', 'blue white', [0.85, 0.9, 1.0]],
  ];
  for (const others of [{}, { saturation: 1.3, midtonesLevel: 0.2, shadowsLevel: -0.1, highlights: { angle: 40, amount: 0.2 } }]) {
    for (const [wheel, name, d] of cases) {
      const lin = toLin(d), params = Object.assign({}, others);
      if (wheel === 'highlights') delete params.highlights;
      const t0 = performance.now();
      const r = P.solveNeutral('threeWay', params, { wheel }, lin);
      const ms = performance.now() - t0;
      const where = `${wheel} / ${name} / ${JSON.stringify(others)}`;
      assert.ok(r.before > 0.005, `${where}: has a cast (${r.before})`);
      assert.ok(r.after < 1e-3, `${where}: OKLab chroma after ${r.after}`);
      assert.equal(r.partial, false, where);
      assert.deepEqual(Object.keys(r.patch), [wheel], `${where}: patches that wheel only`);
      const v = r.patch[wheel];
      assert.ok(v.angle >= 0 && v.angle < 360 && onLattice(v.angle, 0.1), `${where}: angle ${v.angle}`);
      assert.ok(v.amount > 0 && v.amount <= 1 && onLattice(v.amount, 0.001), `${where}: amount ${v.amount}`);
      near(chromaOut('threeWay', Object.assign({}, params, r.patch), lin), r.after, 1e-12, where);
      assert.ok(ms < 100, `${where}: took ${ms.toFixed(1)} ms`);
    }
  }
  // The wheel aims opposite the cast: a cool (blue) shadow is fixed toward orange.
  const v = P.neutralize('threeWay', {}, { wheel: 'shadows' }, toLin([0.10, 0.13, 0.18])).shadows;
  hueNear(v.angle, 39, 15, 'shadows toward orange');
  assert.deepEqual(P.neutralize('threeWay', {}, 'midtones', toLin([0.42, 0.5, 0.41])), P.neutralize('threeWay', {}, { wheel: 'midtones' }, toLin([0.42, 0.5, 0.41])), 'a wheel key as the target');
});

test('neutralize: keeps params when nothing improves, flags casts beyond the range, deterministic', { skip: needColor }, () => {
  // Already neutral: nothing to change.
  let r = P.solveNeutral('warmCool', { temperature: 0, tint: 0 }, undefined, [0.2, 0.2, 0.2]);
  assert.deepEqual(r.patch, { temperature: 0, tint: 0 });
  assert.equal(r.partial, false);
  // Black cannot be balanced: the current values stay (no jump to a corner of the range).
  r = P.solveNeutral('warmCool', { temperature: 12, tint: -3 }, undefined, [0, 0, 0]);
  assert.deepEqual(r.patch, { temperature: 12, tint: -3 });
  // A neutral input with a tinted wheel: the wheel goes back to 0 and keeps its angle.
  r = P.solveNeutral('threeWay', { shadows: { angle: 33, amount: 0.4 } }, { wheel: 'shadows' }, [0.02, 0.02, 0.02]);
  assert.deepEqual(r.patch, { shadows: { angle: 33, amount: 0 } });
  assert.ok(r.after < 1e-6);
  // A cast stronger than the range: as far as it goes (tint at +100), flagged partial.
  const lin = toLin([0.4, 0.6, 0.4]);
  r = P.solveNeutral('warmCool', {}, undefined, lin);
  assert.equal(r.patch.tint, 100);
  assert.equal(r.partial, true);
  assert.ok(r.after < 0.6 * r.before, `still reduces the cast: ${r.before} -> ${r.after}`);
  // The shadows (lift) wheel barely acts on a near-white sample: partial, never worse.
  r = P.solveNeutral('threeWay', {}, { wheel: 'shadows' }, toLin([0.98, 0.9, 0.8]));
  assert.equal(r.partial, true);
  assert.ok(r.after <= r.before);
  // Deterministic.
  const a = P.solveNeutral('threeWay', {}, { wheel: 'highlights' }, toLin([0.95, 0.88, 0.78]));
  const b = P.solveNeutral('threeWay', {}, { wheel: 'highlights' }, toLin([0.95, 0.88, 0.78]));
  assert.deepEqual(a, b);
});

test('neutralize: a generic solver for any colour tool; bad input gives null', { skip: needColor }, () => {
  if (!LS.getTool('__pickGain')) {
    LS.registerTool({
      type: '__pickGain', name: 'Pick Gain', stages: ['post'],
      params: [
        { key: 'r', type: 'number', min: 0.25, max: 4, step: 0.001, default: 1 },
        { key: 'g', type: 'number', min: 0.25, max: 4, step: 0.001, default: 1 },
        { key: 'b', type: 'number', min: 0.25, max: 4, default: 1 },   // no step: continuous
        { key: 'mode', type: 'choice', options: [{ value: 'a' }, { value: 'b' }], default: 'a' },
      ],
      color: (p) => (c) => { c[0] *= p.r; c[1] *= p.g; c[2] *= p.b; },
    });
  }
  const lin = [0.3, 0.2, 0.1];
  // Two keys: per-channel gains with an exact answer (r = 2/3, b = 2).
  let r = P.solveNeutral('__pickGain', {}, { keys: ['r', 'b'] }, lin);
  near(r.patch.r, 0.2 / 0.3, 0.001); near(r.patch.b, 2, 0.001);
  assert.ok(onLattice(r.patch.r, 0.001), 'stepped param on its lattice');
  assert.ok(r.after < 1e-4, 'residual ' + r.after);
  // One key: the other channels stay as they are.
  r = P.solveNeutral('__pickGain', { b: 2 }, { keys: ['r'] }, lin);
  near(r.patch.r, 2 / 3, 0.001);
  assert.deepEqual(Object.keys(r.patch), ['r']);
  // Three keys (overall scale is free, any neutral answer will do).
  r = P.solveNeutral('__pickGain', {}, { keys: ['r', 'g', 'b'] }, lin);
  assert.ok(r.after < 1e-3, '3-D residual ' + r.after);
  // A tool def works as well as a type.
  assert.deepEqual(P.neutralize(LS.getTool('__pickGain'), {}, ['r', 'b'], lin), P.neutralize('__pickGain', {}, ['r', 'b'], lin));
  // Bad input.
  assert.equal(P.neutralize('noSuchTool', {}, undefined, lin), null, 'unknown tool');
  assert.equal(P.neutralize('__pickGain', {}, undefined, lin), null, 'no target and no tool-level neutralize');
  assert.equal(P.neutralize('__pickGain', {}, { keys: ['mode'] }, lin), null, 'not a number param');
  assert.equal(P.neutralize('__pickGain', {}, { keys: ['r', 'r'] }, lin), null, 'duplicate keys');
  assert.equal(P.neutralize('__pickGain', {}, { keys: ['nope'] }, lin), null, 'unknown key');
  assert.equal(P.neutralize('__pickGain', {}, { wheel: 'r' }, lin), null, 'not a wheel');
  assert.equal(P.neutralize('warmCool', {}, undefined, [NaN, 0, 0]), null, 'not a colour');
  assert.equal(P.neutralize('warmCool', {}, undefined, null), null, 'no sample');
  const spatial = LS.listTools().find((d) => d.kind === 'spatial');
  if (spatial) assert.equal(P.neutralize(spatial.type, {}, undefined, lin), null, 'spatial tools have no color()');
});

// ---------------------------------------------------------------------------
// Pick hints
// ---------------------------------------------------------------------------
test('pick hints: the registry keeps them on the tool definitions and they are valid', { skip: needColor }, () => {
  const spec = (type, key) => LS.getTool(type).params.find((p) => p.key === key);
  assert.deepEqual(spec('splitTone', 'shadowHue').pick, { as: 'hue', amount: 'shadowAmount' });
  assert.deepEqual(spec('splitTone', 'highlightHue').pick, { as: 'hue', amount: 'highlightAmount' });
  assert.deepEqual(spec('tealOrange', 'warmHue').pick, { as: 'hue' });
  assert.deepEqual(spec('tealOrange', 'coolHue').pick, { as: 'hue' });
  assert.deepEqual(spec('hslRange', 'hue').pick, { as: 'hue', from: 'input', spread: 'range' });
  assert.deepEqual(spec('hslRange', 'hueShift').pick, { as: 'hueOffset', base: 'hue' });
  for (const w of ['shadows', 'midtones', 'highlights']) assert.deepEqual(spec('threeWay', w).pick, { neutralize: true });
  assert.deepEqual(LS.getTool('warmCool').neutralize, ['temperature', 'tint']);
  // Every hint of every tool refers to real params of the right types.
  for (const d of LS.listTools()) assert.deepEqual(P.checkHints(d), [], d.type);
  // The validator catches mistakes.
  const bad = {
    type: 'x', kind: 'spatial', neutralize: ['nope'],
    params: [
      { key: 'h', type: 'number', min: 0, max: 360, pick: { as: 'hue', amount: 'missing', from: 'elsewhere' } },
      { key: 'c', type: 'color', pick: { as: 'hue' } },
      { key: 'w', type: 'wheel', pick: { neutralize: true } },
      { key: 'o', type: 'number', min: -180, max: 180, pick: { as: 'hueOffset' } },
      { key: 'z', type: 'number', min: 0, max: 1, pick: 'yes' },
    ],
  };
  const problems = P.checkHints(bad);
  for (const frag of ['neutralize needs a color tool', 'neutralize must list', 'from must be', 'amount must name', 'as hue needs a number param', 'neutralize needs a color tool', 'base must name', 'must be an object']) {
    assert.ok(problems.some((p) => p.includes(frag)), `reports "${frag}": ${problems.join(' | ')}`);
  }
});

test('targetsOf: every colour param is pickable by default; the hinted params map to their kinds', { skip: needColor }, () => {
  for (const d of LS.listTools()) {
    const ids = P.targetsOf(d).map((t) => t.id);
    for (const s of d.params) {
      if (s.type === 'color' && s.pick !== false) assert.ok(ids.includes(s.key + ':color'), `${d.type}.${s.key} is pickable`);
      if (s.type === 'wheel') assert.ok(ids.includes(s.key + ':wheel'), `${d.type}.${s.key} takes a colour`);
    }
    for (const t of P.targetsOf(d)) {
      assert.ok(['color', 'hue', 'hueOffset', 'wheel', 'neutralize'].includes(t.kind), t.id);
      assert.ok(['shown', 'input'].includes(t.from), t.id);
      assert.ok(t.keys.length >= 1 && t.keys.every((k) => d.params.some((p) => p.key === k)), t.id);
      if (t.kind === 'neutralize') assert.equal(t.from, 'input', 'neutralize samples the colour arriving at the tool');
    }
  }
  const ids = (type) => P.targetsOf(type).map((t) => t.id);
  assert.deepEqual(ids('warmCool'), ['neutralize']);
  assert.deepEqual(ids('threeWay'), ['shadows:neutralize', 'shadows:wheel', 'midtones:neutralize', 'midtones:wheel', 'highlights:neutralize', 'highlights:wheel']);
  assert.deepEqual(ids('hslRange'), ['hue:hue', 'hueShift:hueOffset']);
  assert.deepEqual(ids('tealOrange'), ['warmHue:hue', 'coolHue:hue']);
  assert.deepEqual(ids('splitTone'), ['shadowHue:hue', 'highlightHue:hue']);
  const [wb] = P.targetsOf('warmCool');
  assert.deepEqual(wb, { id: 'neutralize', kind: 'neutralize', key: null, keys: ['temperature', 'tint'], label: 'Neutral', from: 'input' });
  const [hue, shift] = P.targetsOf('hslRange');
  assert.deepEqual(hue, { id: 'hue:hue', kind: 'hue', key: 'hue', keys: ['hue', 'range'], label: 'Hue', from: 'input', range: [0, 360], spread: 'range' });
  assert.deepEqual(shift, { id: 'hueShift:hueOffset', kind: 'hueOffset', key: 'hueShift', keys: ['hueShift'], label: 'Hue Shift', from: 'shown', range: [-180, 180], base: 'hue' });
  assert.deepEqual(P.targetsOf('splitTone')[0].keys, ['shadowHue', 'shadowAmount']);
  assert.deepEqual(P.targetsOf('tealOrange')[1].range, [150, 250]);
  assert.deepEqual(P.targetsOf('noSuchTool'), []);
});

test('resolvePick: hue targets (split tone amount, teal & orange clamp, HSL Range hue and drag range, hue offset)', { skip: needColor }, () => {
  // Split tone: hue and amount together.
  let r = P.resolvePick('splitTone', 'shadowHue', C.hsvToRgb(214.4, 0.62, 0.7), {});
  assert.deepEqual(r, { patch: { shadowHue: 214, shadowAmount: 0.62 }, note: null });
  r = P.resolvePick('splitTone', 'highlightHue', '#ffcc80', {});
  assert.deepEqual(Object.keys(r.patch), ['highlightHue', 'highlightAmount']);
  near(r.patch.highlightHue, Math.round(P.hueOf('#ffcc80')), 0);
  assert.equal(r.patch.highlightAmount, Math.round(P.hexToHsv('#ffcc80')[1] * 100) / 100);
  assert.equal(P.resolvePick('splitTone', 'shadowHue', '#808080', {}), null, 'a grey has no hue');
  // Full-circle hues never come back as 360.
  assert.equal(P.resolvePick('splitTone', 'shadowHue', C.hsvToRgb(359.7, 0.5, 0.5), {}).patch.shadowHue, 0);
  // Teal & orange: inside the range as picked, outside clamped to the circularly nearer end.
  assert.deepEqual(P.resolvePick('tealOrange', 'coolHue', C.hsvToRgb(190, 0.6, 0.7), {}).patch, { coolHue: 190 });
  r = P.resolvePick('tealOrange', 'warmHue', C.hsvToRgb(220, 0.6, 0.7), {});
  assert.deepEqual(r.patch, { warmHue: 90 }); assert.equal(r.clamped, true); assert.ok(/0°–90°/.test(r.note), r.note);
  assert.deepEqual(P.resolvePick('tealOrange', 'warmHue', C.hsvToRgb(350, 0.6, 0.7), {}).patch, { warmHue: 0 }, '350° is nearer 0° than 90°');
  assert.deepEqual(P.resolvePick('tealOrange', 'coolHue', C.hsvToRgb(30, 0.6, 0.7), {}).patch, { coolHue: 150 });
  assert.deepEqual(P.resolvePick('tealOrange', 'coolHue', C.hsvToRgb(300, 0.6, 0.7), {}).patch, { coolHue: 250 });
  // HSL Range: a click sets the hue; a drag sets the hue (circular mean) and the range (spread).
  assert.deepEqual(P.resolvePick('hslRange', 'hue', C.hsvToRgb(205.2, 0.5, 0.6), {}).patch, { hue: 205 });
  const drag = [195, 200, 210, 215].map((h) => C.hsvToRgb(h, 0.6, 0.7)).concat(['#808080']);
  r = P.resolvePick('hslRange', 'hue', drag, {});
  const st = P.hueStats(drag);
  assert.deepEqual(r.patch, { hue: Math.round(st.center), range: Math.round(2 * st.spread + 6) });
  assert.deepEqual(P.resolvePick('hslRange', 'hue', [355, 5].map((h) => C.hsvToRgb(h, 0.7, 0.8)), {}).patch, { hue: 0, range: 16 }, 'a drag across red');
  assert.equal(P.resolvePick('hslRange', 'hue', ['#808080', '#909090'], {}), null, 'a drag over greys');
  // HSL Range hue shift: the picked hue relative to the selected hue.
  assert.deepEqual(P.resolvePick('hslRange', 'hueShift', C.hsvToRgb(200, 0.6, 0.7), { hue: 30 }).patch, { hueShift: 170 });
  assert.deepEqual(P.resolvePick('hslRange', 'hueShift', C.hsvToRgb(250, 0.6, 0.7), { hue: 30 }).patch, { hueShift: -140 });
  assert.deepEqual(P.resolvePick('hslRange', 'hueShift', C.hsvToRgb(30, 0.6, 0.7), {}).patch, { hueShift: 0 }, 'default hue is 30');
  assert.equal(P.resolvePick('hslRange', 'hueShift', '#777777', { hue: 30 }), null);
});

test('resolvePick: colours, wheels and neutralize targets', { skip: needColor }, () => {
  // Colour params take the hex (display values clamped).
  assert.deepEqual(P.resolvePick('tint', 'color', [0.5, 0.25, 1.4], {}), { patch: { color: '#8040ff' }, note: null });
  // Wheel 'tint from colour': where the colour is drawn; greys keep the angle.
  const hex = P.wheelColor({ angle: 120, amount: 0.5 });
  assert.deepEqual(P.resolvePick('threeWay', 'midtones:wheel', hex, {}).patch, { midtones: P.wheelFromColor(hex) });
  assert.deepEqual(P.resolvePick('threeWay', 'midtones:wheel', '#808080', { midtones: { angle: 12, amount: 0.3 } }).patch, { midtones: { angle: 12, amount: 0 } });
  // A wheel's primary target is neutralize; it reads the renderer sample's linear values.
  const lin = toLin([0.10, 0.13, 0.18]);
  let r = P.resolvePick('threeWay', 'shadows', { linear: lin, display: lin.map(C.toDisplay), hex: P.hexOf(lin.map(C.toDisplay)) }, {});
  assert.deepEqual(r.patch, P.neutralize('threeWay', {}, { wheel: 'shadows' }, lin));
  assert.ok(r.residual < 1e-3 && r.note === null);
  // White balance through the tool's primary target (no target given), from a display triplet.
  r = P.resolvePick('warmCool', null, [0.56, 0.5, 0.41], { temperature: 10 });
  assert.ok(chromaOut('warmCool', r.patch, toLin([0.56, 0.5, 0.41])) < 1e-3);
  // A cast beyond the range: applied as far as it goes, with a note.
  r = P.resolvePick('warmCool', 'neutralize', [0.4, 0.6, 0.4], {});
  assert.equal(r.partial, true); assert.ok(r.note && /partly/i.test(r.note));
  // A list of samples is averaged in linear light for every target but a hue drag.
  const two = [[0.6, 0.5, 0.4], [0.52, 0.5, 0.42]];
  const mean = [0, 1, 2].map((k) => (C.toLinear(two[0][k]) + C.toLinear(two[1][k])) / 2);
  assert.deepEqual(P.resolvePick('warmCool', null, two, {}).patch, P.neutralize('warmCool', {}, undefined, mean));
  assert.deepEqual(P.resolvePick('tint', 'color', two, {}).patch, { color: P.hexOf(mean.map(C.toDisplay)) });
  // Targets by id, by spec object, by targetsOf entry.
  const t = P.targetsOf('threeWay')[1];
  assert.deepEqual(P.resolvePick('threeWay', t, hex, {}), P.resolvePick('threeWay', 'shadows:wheel', hex, {}));
  const spec = LS.getTool('splitTone').params[0];
  assert.deepEqual(P.resolvePick('splitTone', spec, '#3366cc', {}), P.resolvePick('splitTone', 'shadowHue', '#3366cc', {}));
  // Nothing to resolve.
  assert.equal(P.resolvePick('noSuchTool', null, '#ff0000', {}), null);
  assert.equal(P.resolvePick('splitTone', 'balance', '#ff0000', {}), null, 'no hint on that param');
  assert.equal(P.resolvePick('splitTone', 'shadowHue', 'junk', {}), null);
  assert.equal(P.resolvePick('saturation', null, '#ff0000', {}), null, 'a tool with nothing to pick');
});

test('resolvePick: every target of every tool gives an in-range patch for the keys it declares', { skip: needColor }, () => {
  const colourful = [C.hsvToRgb(25, 0.55, 0.75), C.hsvToRgb(160, 0.4, 0.5), C.hsvToRgb(285, 0.8, 0.3), [0.95, 0.88, 0.78], [0.1, 0.13, 0.18]];
  let count = 0, targets = 0;
  for (const d of LS.listTools()) {
    const params = LS.params.defaults(d);
    for (const t of P.targetsOf(d)) {
      targets++;
      for (const smp of colourful) {
        const r = P.resolvePick(d, t, smp, params);
        assert.ok(r && r.patch, `${d.type} ${t.id}: resolves ${JSON.stringify(smp)}`);
        const keys = Object.keys(r.patch);
        assert.ok(keys.length >= 1 && keys.every((k) => t.keys.includes(k)), `${d.type} ${t.id}: patch keys ${keys} within ${t.keys}`);
        // The patch is exactly what normalize() keeps: valid, in range, nothing to clean up.
        const merged = LS.params.normalize(d, Object.assign({}, params, r.patch));
        for (const k of keys) assert.deepEqual(merged[k], r.patch[k], `${d.type} ${t.id}: ${k} = ${JSON.stringify(r.patch[k])}`);
        assert.ok(r.note === null || typeof r.note === 'string');
        count++;
      }
      // Greys: no hue to take, but colours, wheels and neutralize still resolve.
      const g = P.resolvePick(d, t, '#7f7f7f', params);
      if (t.kind === 'hue' || t.kind === 'hueOffset') assert.equal(g, null, `${d.type} ${t.id}: grey`);
      else assert.ok(g && g.patch, `${d.type} ${t.id}: grey resolves`);
    }
  }
  // 20-color.js alone has 18 targets (8 colour, 6 wheel, 4 hue); the full bundle adds the other tools' colours.
  assert.ok(targets >= 18 && count === targets * colourful.length, `checked ${count} picks on ${targets} targets`);
});
