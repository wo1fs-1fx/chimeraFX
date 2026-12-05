// Reference looks (tests/fixtures/*.js, formerly the built-in presets): 48 realistic
// multi-tool chains that together use every tool. Every look loads cleanly, uses only
// known tools with valid, in-range params on allowed stages, renders without NaN at
// every step, stays resolution independent, and the set is varied and original.
// The product ships no presets; these chains are regression fixtures for the engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEngine, makeScene, isolatedFiles } from './_load.mjs';

const LS = loadEngine();
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(ROOT, 'tests/fixtures');
const TOOL_TYPES = LS.listTools().map((d) => d.type).filter((t) => !t.startsWith('__'));
const enc = LS.color.encode01;
// Isolated runs (CFX_ONLY) load only some tool files, so most chains can't build there.
const skip = isolatedFiles().length > 0 && 'isolated mode (CFX_ONLY) loads only some tools';

/**
 * Raw definitions exactly as written in tests/fixtures/*.js, before they are turned into
 * looks (normalization silently drops unknown keys and clamps values, so validity has to
 * be checked on the source). Each file runs against a namespace whose registerPresets
 * only records the list.
 */
function rawDefinitions() {
  const raw = [];
  const spy = Object.create(LS);
  spy.registerPresets = (list) => { list.forEach((p) => raw.push(p)); };
  for (const f of readdirSync(FIXTURES).filter((n) => n.endsWith('.js')).sort()) {
    new Function('globalThis', readFileSync(join(FIXTURES, f), 'utf8'))({ ChimeraFX: spy });
  }
  return raw;
}
const RAW = rawDefinitions();

/**
 * A definition as a look, the way the old preset registry built it: only the listed
 * params are set, and tool ids derive from the look's name and the tool's index, so
 * grain seeds (and therefore renders) are deterministic.
 */
function toLook(def) {
  const look = LS.look.create(def.name);
  look.category = def.category || 'Uncategorized';
  look.notes = def.notes || '';
  look.strength = def.strength === undefined ? 1 : def.strength;
  const base = look.passes[0]; // a reference chain is one pass
  (def.tools || []).forEach((t, i) => {
    if (!LS.getTool(t.type)) return; // reported by the "known tools" test
    const tool = LS.look.createTool(t.type, t.stage, t.params);
    tool.id = 'p_' + LS.util.hashString(def.name + '#' + i).toString(36);
    if (t.enabled === false) tool.enabled = false;
    base.tools.push(tool);
  });
  base.tools = LS.look.orderedTools(base);
  return look;
}
/** The tools of a reference look (its single pass). */
const toolsOf = (look) => look.passes[0].tools;
const LOOKS = skip ? [] : RAW.map(toLook);

/** Categories in first-seen order. */
function categories() {
  const out = [];
  for (const l of LOOKS) if (!out.includes(l.category)) out.push(l.category);
  return out;
}

function sceneImage(w, h) { const s = makeScene(LS, w, h); return LS.image.fromInterleaved(s.data, s.width, s.height); }
function meanDisplayDiff(a, b) {
  let e = 0;
  for (let i = 0; i < a.rgb.length; i++) e += Math.abs(enc(a.rgb[i]) - enc(b.rgb[i]));
  return e / a.rgb.length;
}
/** Copy of a look with the per-pixel texture tools (grain, sharpen) switched off. */
function withoutTexture(p) {
  const look = LS.look.clone(p);
  LS.look.allTools(look).forEach((t) => { if (t.type === 'grain' || t.type === 'sharpen') t.enabled = false; });
  return look;
}

/** Returns a problem description if `v` is not a valid, in-range value for `spec`, else ''. */
function checkValue(spec, v) {
  const inUnit = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
  switch (spec.type) {
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'not a finite number';
      if (v < spec.min || v > spec.max) return `out of range [${spec.min}, ${spec.max}]`;
      return '';
    case 'bool': return typeof v === 'boolean' ? '' : 'not a boolean';
    case 'choice': return spec.options.some((o) => o.value === v) ? '' : 'not one of ' + spec.options.map((o) => o.value).join('/');
    case 'color': return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? '' : 'not a #rrggbb color';
    case 'text': return typeof v === 'string' ? '' : 'not a string';
    case 'wheel':
      if (!v || typeof v !== 'object') return 'not a wheel';
      if (!(v.angle >= 0 && v.angle < 360)) return 'wheel angle outside [0, 360)';
      return inUnit(v.amount) ? '' : 'wheel amount outside [0, 1]';
    case 'point': return v && inUnit(v.x) && inUnit(v.y) ? '' : 'point outside the frame';
    case 'curve': {
      if (!v || typeof v !== 'object') return 'not a curve';
      for (const ch of ['master', 'r', 'g', 'b']) {
        const pts = v[ch];
        if (!Array.isArray(pts) || pts.length < 2) return `curve.${ch} needs >= 2 points`;
        for (let i = 0; i < pts.length; i++) {
          if (!Array.isArray(pts[i]) || !inUnit(pts[i][0]) || !inUnit(pts[i][1])) return `curve.${ch} point ${i} outside [0, 1]`;
          if (i && !(pts[i][0] > pts[i - 1][0])) return `curve.${ch} x not increasing`;
          if (i && pts[i][1] < pts[i - 1][1]) return `curve.${ch} reverses tones`;
        }
      }
      return '';
    }
    case 'lut': {
      if (v === null) return '';
      if (LS.lutLibrary.isRef(v)) {
        const res = LS.lutLibrary.resolve(v);
        return res && res.exact ? '' : `built-in LUT ${v.builtin}@${v.v} is not in the library`;
      }
      const cube = LS.lut.unpackCube(v);
      const need = cube && (cube.kind === '1d' ? cube.size * 3 : cube.size * cube.size * cube.size * 3);
      return cube && cube.size >= 2 && cube.data && cube.data.length >= need ? '' : 'LUT payload does not unpack to a valid cube';
    }
  }
  return 'unknown param type ' + spec.type;
}

test('the engine ships no preset library', () => {
  for (const api of ['registerPresets', 'listPresets', 'presetCategories', 'instantiatePreset']) {
    assert.equal(LS[api], undefined, `LS.${api} is gone`);
  }
});

test('the reference library: names, categories and notes', { skip }, () => {
  assert.ok(RAW.length >= 30, `expected a full library, found ${RAW.length} looks`);
  assert.equal(LOOKS.length, RAW.length, 'every definition builds into a look');
  const names = new Set();
  for (const p of LOOKS) {
    assert.ok(typeof p.name === 'string' && p.name.trim() && p.name.length <= 32, `name "${p.name}"`);
    assert.ok(!names.has(p.name.toLowerCase()), `duplicate look name "${p.name}"`);
    names.add(p.name.toLowerCase());
    assert.ok(typeof p.category === 'string' && p.category.trim() && p.category !== 'Uncategorized', `${p.name}: category`);
    assert.ok(typeof p.notes === 'string' && p.notes.length >= 30, `${p.name}: needs a one-line description in notes`);
    assert.ok(p.strength >= 0 && p.strength <= 1, `${p.name}: strength`);
    assert.ok(toolsOf(p).length > 0, `${p.name}: has tools`);
  }
  const cats = categories();
  assert.ok(cats.length >= 5, 'several categories');
  for (const c of cats) {
    const n = LOOKS.filter((p) => p.category === c).length;
    assert.ok(n >= 3, `category "${c}" has only ${n} look(s)`);
  }
});

test('every reference look loads with zero normalize warnings (as defined and after a save/load round trip)', { skip }, () => {
  for (const def of RAW) {
    const { look, warnings } = LS.look.normalize({ name: def.name, category: def.category, notes: def.notes, strength: def.strength, tools: def.tools });
    assert.deepEqual(warnings, [], `${def.name}: ${warnings.join('; ')}`);
    assert.equal(look.passes.length, 1, `${def.name}: a version 1 chain loads as one pass`);
    assert.equal(toolsOf(look).length, def.tools.length, `${def.name}: a tool was dropped`);
  }
  for (const p of LOOKS) {
    const json = LS.look.stringify(LS.look.clone(p));
    const { look, warnings } = LS.look.normalize(json);
    assert.deepEqual(warnings, [], `${p.name} (round trip): ${warnings.join('; ')}`);
    assert.equal(json, LS.look.stringify(look), `${p.name}: exact round trip`);
    assert.equal(toolsOf(look).length, toolsOf(p).length, `${p.name}: tools survive a round trip`);
    assert.deepEqual(toolsOf(look).map((t) => t.id), toolsOf(p).map((t) => t.id), `${p.name}: tool ids survive a round trip (grain seeds)`);
    for (const t of toolsOf(look)) assert.equal(typeof LS.look.toolSummary(t), 'string');
  }
});

test('reference looks use only known tools on allowed stages with valid, in-range param keys', { skip }, () => {
  const problems = [];
  for (const def of RAW) {
    assert.ok(Array.isArray(def.tools) && def.tools.length, `${def.name}: tools`);
    def.tools.forEach((t, i) => {
      const where = `${def.name} › #${i} ${t.type}`;
      const tool = LS.getTool(t.type);
      if (!tool) { problems.push(`${where}: unknown tool`); return; }
      if (!t.stage) problems.push(`${where}: no stage given`);
      else if (!tool.stages.includes(t.stage)) problems.push(`${where}: stage "${t.stage}" not allowed (${tool.stages.join(', ')})`);
      const specs = new Map(tool.params.map((s) => [s.key, s]));
      for (const [key, value] of Object.entries(t.params || {})) {
        const spec = specs.get(key);
        if (!spec) { problems.push(`${where}: unknown param "${key}"`); continue; }
        const why = checkValue(spec, value);
        if (why) problems.push(`${where}.${key} = ${JSON.stringify(value)}: ${why}`);
      }
    });
  }
  assert.deepEqual(problems, []);
});

test('the reference library uses every tool type at least once', { skip }, () => {
  const used = new Set();
  RAW.forEach((def) => def.tools.forEach((t) => used.add(t.type)));
  assert.deepEqual(TOOL_TYPES.filter((t) => !used.has(t)), []);
});

test('letterbox bars are the last step of any reference look that uses them', { skip }, () => {
  for (const p of LOOKS) {
    const tools = LS.look.orderedTools(p).filter((t) => t.enabled !== false);
    const at = tools.findIndex((t) => t.type === 'letterbox');
    if (at >= 0) assert.equal(at, tools.length - 1, `${p.name}: tools after the letterbox would paint over the bars`);
  }
});

test('color chains stay finite and non-negative for any input (no NaN-black pixels after LUT baking)', { skip }, () => {
  // The LUT bake maps NaN to 0, so a NaN anywhere in a chain would show up as a
  // black pixel instead of failing: evaluate the unbaked functions directly.
  const probes = [];
  const g = [0, 0.02, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
  for (const r of g) for (const gg of g) for (const b of g) probes.push([r, gg, b].map((v) => LS.color.toLinear(v)));
  for (const v of [1.5, 4, 16]) probes.push([v, v, v], [v, 0, 0], [0, v, 0], [0, 0, v], [v, v * 0.5, 0]);
  const ctx = LS.makeContext(1200, 800);
  for (const p of LOOKS) {
    const program = LS.compile(p, ctx);
    for (const st of program.steps) {
      if (st.kind !== 'color') continue;
      for (const pr of probes) {
        const c = new Float64Array(pr);
        st.fns.forEach((fn, k) => {
          fn(c);
          for (let ch = 0; ch < 3; ch++) {
            if (!Number.isFinite(c[ch]) || c[ch] < -1e-6) {
              assert.fail(`${p.name}: ${st.tools[k].type} produced ${c[ch]} for input ${pr.map((x) => x.toFixed(4))}`);
            }
          }
        });
      }
    }
  }
});

test('every reference look renders the test scene without NaN or negative values at any step', { skip }, () => {
  const src = sceneImage(192, 108);
  for (const p of LOOKS) {
    const program = LS.compile(p, LS.makeContext(src.width, src.height, { lutSize: 17 }));
    const img = src.clone();
    for (const st of program.steps) {
      if (st.kind === 'color') LS.lut.apply(LS.lut.bake(st.fns, 17), img.rgb, 0, img.width * img.height);
      else st.def.spatial(img, st.params, st.ctx);
      assert.equal(img.rgb.length, 192 * 108 * 3, `${p.name}: image size after ${st.kind === 'color' ? 'color' : st.def.type}`);
      for (let i = 0; i < img.rgb.length; i++) {
        const v = img.rgb[i];
        if (!Number.isFinite(v) || v < -1e-6) assert.fail(`${p.name}: ${v} at rgb[${i}] after ${st.kind === 'color' ? 'a color step' : st.def.type}`);
      }
    }
    // and through the public entry point
    const out = LS.render(src, p, { lutSize: 33 });
    assert.equal(out.width, 192); assert.equal(out.height, 108);
    for (const v of out.rgb) if (!Number.isFinite(v)) assert.fail(`${p.name}: LS.render produced ${v}`);
  }
});

test('reference looks are resolution independent (preview ≈ downscaled full render)', { skip }, () => {
  const big = sceneImage(384, 216), small = sceneImage(128, 72);
  const failures = [];
  for (const p of LOOKS) {
    const look = withoutTexture(p);
    const A = LS.render(big, look, { lutSize: 33 });
    const B = LS.render(small, look, { lutSize: 33, sourceWidth: 384, sourceHeight: 216 });
    const err = meanDisplayDiff(LS.image.resize(A, 128, 72), B);
    if (err > 0.015) failures.push(`${p.name}: mean display error ${(err * 255).toFixed(2)} code values`);
  }
  assert.deepEqual(failures, []);
});

test('every reference look visibly changes the image and no two look alike', { skip }, () => {
  const src = sceneImage(192, 108);
  const outs = LOOKS.map((p) => LS.render(src, p, { lutSize: 33 }));
  LOOKS.forEach((p, i) => {
    const d = meanDisplayDiff(outs[i], src);
    assert.ok(d > 2 / 255, `${p.name} barely changes the image (${(d * 255).toFixed(2)} code values)`);
  });
  const twins = [];
  for (let i = 0; i < LOOKS.length; i++) {
    for (let j = i + 1; j < LOOKS.length; j++) {
      const d = meanDisplayDiff(outs[i], outs[j]);
      if (d < 3 / 255) twins.push(`${LOOKS[i].name} ≈ ${LOOKS[j].name} (${(d * 255).toFixed(2)} code values)`);
    }
  }
  assert.deepEqual(twins, []);
});

test('the LUT reference look uses a built-in LUT by reference (no baked cube in the look)', { skip }, () => {
  const withLut = LOOKS.filter((p) => toolsOf(p).some((t) => t.type === 'lut' && t.params.lut));
  assert.ok(withLut.length >= 1, 'at least one reference look exercises the LUT tool');
  const def = LS.getTool('lut');
  for (const p of withLut) {
    const t = toolsOf(p).find((x) => x.type === 'lut');
    assert.deepEqual(t.params.lut, { builtin: 'dense-print', v: 1, title: 'Dense Print' }, `${p.name}: a plain built-in reference`);
    assert.ok(JSON.stringify(t.params.lut).length < 100, `${p.name}: the look stays small (no b64 payload)`);
    const res = LS.lutLibrary.resolve(t.params.lut);
    assert.ok(res && res.exact, `${p.name}: the reference resolves exactly`);
    assert.equal(res.entry.name, t.params.lut.title, `${p.name}: the stored title is the library name`);
    const params = LS.params.normalize(def, t.params);
    assert.equal(def.isIdentity(params), false, `${p.name}: LUT must resolve`);
    assert.equal(LS.look.toolSummary(t), 'Dense Print');
    const fn = def.color(params, LS.makeContext(100, 100));
    let moved = 0;
    for (const c of [[0.05, 0.2, 0.6], [0.6, 0.25, 0.05], [0.18, 0.18, 0.18], [0.8, 0.8, 0.8]]) {
      const x = c.slice(); fn(x);
      moved += Math.abs(x[0] - c[0]) + Math.abs(x[1] - c[1]) + Math.abs(x[2] - c[2]);
      // exactly the library recipe
      const y = c.slice(); res.fns.forEach((f) => f(y));
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(x[k] - y[k]) < 1e-12, `${p.name}: same as the recipe`);
    }
    assert.ok(moved > 0.01, `${p.name}: the LUT should change colors`);
  }
});

test('names and descriptions are original (no trademarks, titles or franchises)', { skip }, () => {
  const banned = new RegExp('\\b(' + [
    'magic\\s*bullet', 'red\\s*giant', 'maxon', 'colorista', 'mojo', 'cosmo', 'looks\\s*builder', 'photolooks', 'look\\s*theater',
    'kodak', 'fuji(film)?', 'vision\\s*3', 'portra', 'ektachrome', 'velvia', 'kodachrome', 'technicolor', 'cinestill', 'polaroid',
    'lomo(graphy)?', 'instagram', 'tiffen', 'pro-?\\s?mist', 'glimmerglass',
    'call\\s*of\\s*duty', 'modern\\s*warfare', 'black\\s*ops', 'warzone', 'battlefield', 'medal\\s*of\\s*honor', 'counter-?strike',
    'spec\\s*ops', 'ghost\\s*recon', 'rainbow\\s*six', 'matrix', 'blade\\s*runner', 'sin\\s*city', 'mad\\s*max', 'transformers'
  ].join('|') + ')\\b', 'i');
  for (const p of LOOKS) {
    const texts = [p.name, p.category, p.notes];
    toolsOf(p).forEach((t) => {
      if (t.type === 'lut' && t.params.lut) texts.push(t.params.lut.title || '', t.params.name || '');
    });
    for (const s of texts) assert.ok(!banned.test(s), `${p.name}: "${s}" uses a protected or borrowed name`);
  }
});
