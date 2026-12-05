// Contract tests that every registered tool must pass (see docs/ENGINE.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine, makeScene } from './_load.mjs';

const LS = loadEngine();
const TOOLS = LS.listTools().filter((d) => !d.type.startsWith('__'));
const GROUPS = ['Light & Tone', 'Color', 'Film', 'Optics', 'Lens', 'Texture', 'Finishing'];

// Deterministic pseudo-random for param sampling.
let seed = 12345;
function rnd() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }

function sampleParams(def, mode) {
  const p = LS.params.defaults(def);
  for (const s of def.params) {
    if (mode === 'default') continue;
    switch (s.type) {
      case 'number': p[s.key] = mode === 'min' ? s.min : mode === 'max' ? s.max : s.min + (s.max - s.min) * rnd(); break;
      case 'bool': p[s.key] = rnd() > 0.5; break;
      case 'choice': p[s.key] = s.options[Math.floor(rnd() * s.options.length)].value; break;
      case 'color': p[s.key] = LS.color.rgbToHex(rnd(), rnd(), rnd()); break;
      case 'wheel': p[s.key] = { angle: rnd() * 360, amount: mode === 'max' ? 1 : rnd() }; break;
      case 'point': p[s.key] = { x: rnd(), y: rnd() }; break;
      case 'curve': p[s.key] = { master: [[0, 0.1 * rnd()], [0.5, 0.3 + 0.4 * rnd()], [1, 0.9 + 0.1 * rnd()]], r: [[0, 0], [1, 1]], g: [[0, 0], [0.5, 0.55], [1, 1]], b: [[0, 0], [1, 1]] }; break;
      default: break;
    }
  }
  return LS.params.normalize(def, p);
}

test('tool definitions are well-formed', () => {
  assert.ok(TOOLS.length > 0);
  for (const d of TOOLS) {
    assert.ok(/^[a-z][A-Za-z0-9]*$/.test(d.type), `${d.type}: lowerCamelCase type`);
    assert.ok(d.name && d.description && d.description.length > 10, `${d.type}: name + description`);
    assert.ok(GROUPS.includes(d.group), `${d.type}: group "${d.group}" must be one of ${GROUPS.join(', ')}`);
    assert.ok(d.stages.length > 0 && d.stages.includes(d.defaultStage), `${d.type}: stages/defaultStage`);
    const keys = new Set();
    for (const s of d.params) {
      assert.ok(!keys.has(s.key), `${d.type}: duplicate param ${s.key}`); keys.add(s.key);
      assert.ok(s.label, `${d.type}.${s.key}: label`);
      if (s.type === 'number') {
        assert.ok(typeof s.min === 'number' && typeof s.max === 'number' && s.min < s.max, `${d.type}.${s.key}: min<max`);
        assert.ok(s.default >= s.min && s.default <= s.max, `${d.type}.${s.key}: default in range`);
      }
      if (s.type === 'choice') {
        assert.ok(Array.isArray(s.options) && s.options.length > 1, `${d.type}.${s.key}: options`);
        assert.ok(s.options.some((o) => o.value === s.default), `${d.type}.${s.key}: default is an option`);
      }
    }
  }
});

test('color tools are finite, non-negative and pure over [0, 16]', () => {
  const ctx = LS.makeContext(1000, 600);
  const probes = [];
  for (const v of [0, 1e-5, 0.001, 0.01, 0.05, 0.18, 0.4, 0.8, 1, 1.5, 4, 16]) probes.push([v, v, v]);
  for (let i = 0; i < 60; i++) probes.push([rnd() * 1.2, rnd() * 1.2, rnd() * 1.2]);
  probes.push([1, 0, 0], [0, 1, 0], [0, 0, 1], [16, 0, 0], [0, 0, 16]);
  for (const d of TOOLS.filter((t) => t.kind === 'color')) {
    for (const mode of ['default', 'min', 'max', 'rand', 'rand', 'rand']) {
      const p = sampleParams(d, mode);
      const fn = d.color(p, Object.assign(Object.create(ctx), { seed: 7 }));
      for (const pr of probes) {
        const c = new Float64Array(pr);
        fn(c);
        for (let k = 0; k < 3; k++) {
          assert.ok(Number.isFinite(c[k]), `${d.type} (${mode}) produced ${c[k]} for ${pr} params ${JSON.stringify(p)}`);
          assert.ok(c[k] > -1e-6, `${d.type} (${mode}) produced negative ${c[k]} for ${pr}`);
        }
        const c2 = new Float64Array(pr); fn(c2);
        assert.deepEqual(Array.from(c2), Array.from(c), `${d.type}: fn must be deterministic`);
      }
    }
  }
});

test('spatial tools keep dimensions, stay finite, and leave alpha sane', () => {
  const sc = makeScene(LS, 96, 64);
  for (const d of TOOLS.filter((t) => t.kind === 'spatial')) {
    for (const mode of ['default', 'max', 'rand']) {
      const img = LS.image.fromInterleaved(sc.data, sc.width, sc.height, { components: 4 });
      const ctx = Object.assign(Object.create(LS.makeContext(img.width, img.height)), { seed: 99 });
      const p = sampleParams(d, mode);
      d.spatial(img, p, ctx);
      assert.equal(img.width, 96); assert.equal(img.height, 64);
      assert.equal(img.rgb.length, 96 * 64 * 3, `${d.type}: rgb length`);
      for (let i = 0; i < img.rgb.length; i++) {
        if (!Number.isFinite(img.rgb[i]) || img.rgb[i] < -1e-6) assert.fail(`${d.type} (${mode}) rgb[${i}] = ${img.rgb[i]}`);
      }
      if (img.alpha) for (const a of img.alpha) assert.ok(a >= 0 && a <= 1, `${d.type}: alpha in range`);
    }
  }
});

test('every tool is resolution independent (preview ≈ downscaled full render)', () => {
  const big = makeScene(LS, 384, 216), small = makeScene(LS, 128, 72);
  const failures = [];
  for (const d of TOOLS) {
    if (d.type === 'grain' || d.type === 'sharpen') continue; // inherently per-pixel texture; tested in their own suites
    const look = LS.look.create('res');
    const p = sampleParams(d, 'default');
    const t = LS.look.addTool(look, d.type, d.defaultStage, p);
    t.id = 'fixed-id';
    const A = LS.render(LS.image.fromInterleaved(big.data, 384, 216), look);
    const B = LS.render(LS.image.fromInterleaved(small.data, 128, 72), look, { sourceWidth: 384, sourceHeight: 216 });
    const Ad = LS.image.resize(A, 128, 72);
    let err = 0;
    for (let i = 0; i < B.rgb.length; i++) err += Math.abs(LS.color.encode01(Ad.rgb[i]) - LS.color.encode01(B.rgb[i]));
    err /= B.rgb.length;
    if (err > 0.02) failures.push(`${d.type}: mean display error ${(err * 255).toFixed(2)} code values`);
  }
  assert.deepEqual(failures, []);
});

test('every tool can be added, serialized and parsed back', () => {
  const look = LS.look.create('all');
  for (const d of TOOLS) LS.look.addTool(look, d.type, d.defaultStage, sampleParams(d, 'rand'));
  const json = LS.look.stringify(look);
  const { look: back, warnings } = LS.look.normalize(json);
  assert.deepEqual(warnings, []);
  assert.equal(back.passes[0].tools.length, TOOLS.length);
  assert.equal(LS.look.stringify(back), json);
  for (const t of back.passes[0].tools) assert.equal(typeof LS.look.toolSummary(t), 'string');
});

test('every tool can be placed in Top, renders finite pixels there and round-trips without warnings', () => {
  const sc = makeScene(LS, 64, 40);
  const look = LS.look.create('top');
  LS.look.addTool(look, TOOLS[0].type, TOOLS[0].defaultStage, sampleParams(TOOLS[0], 'rand'));
  look.strength = 0.6;
  for (const d of TOOLS) {
    assert.ok(LS.stageAllows(d, 'top'), `${d.type}: allowed in Top`);
    assert.equal(LS.allowedStages(d).at(-1), 'top', `${d.type}: Top is listed last`);
    assert.ok(!d.stages.includes('top') && d.defaultStage !== 'top', `${d.type}: Top is never a home or default stage`);
    const t = LS.look.addTool(look, d.type, 'top', sampleParams(d, 'rand'));
    assert.equal(t.stage, 'top', `${d.type}: added to Top`);
  }
  assert.equal(LS.look.topTools(look).length, TOOLS.length);
  assert.equal(look.passes[0].tools.length, 1, 'Top tools live in look.top, not in a pass');
  const json = LS.look.stringify(look);
  const { look: back, warnings } = LS.look.normalize(json);
  assert.deepEqual(warnings, []);
  assert.equal(LS.look.stringify(back), json);
  const out = LS.render(LS.image.fromInterleaved(sc.data, sc.width, sc.height), back, { lutSize: 17 });
  for (let i = 0; i < out.rgb.length; i++) if (!Number.isFinite(out.rgb[i]) || out.rgb[i] < -1e-6) assert.fail(`Top render produced ${out.rgb[i]} at ${i}`);
});
