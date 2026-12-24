// ChimeraFX as an EffectCraft external effect helper (effectcraft/chimerafx-helper.mjs).
//
// A mock EffectCraft starts the real helper process and speaks protocol 1 the way
// EffectCraft's crates/helper-host does (checked at v0.26.0): JSON request lines on stdin,
// "@ec-helper "-prefixed reply lines on stdout, frames as premultiplied RGBA float32 in a
// shared exchange file that is unlinked right after hello. Rendered frames are compared with
// LS.render of the same look through an independent model of the buffer convention.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEngine, makeScene, isolatedFiles } from './_load.mjs';
import * as H from '../effectcraft/chimerafx-helper.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HELPER = join(ROOT, 'effectcraft', 'chimerafx-helper.mjs');
const LS = loadEngine();
const MAGIC = '@ec-helper ';
// The helper process always loads the full bundle; isolated runs (CFX_ONLY) can't model it.
const skip = isolatedFiles().length > 0 && 'isolated mode (CFX_ONLY) loads only some tools';
const SPREAD = ['glow', 'diffusion', 'halation', 'starFilter', 'shutterStreak'];

// ---------------------------------------------------------------------------------------------
// Mock EffectCraft
// ---------------------------------------------------------------------------------------------

class MockHost {
  constructor({ program = process.execPath, args = [HELPER, '--effectcraft-helper'] } = {}) {
    this.dir = mkdtempSync(join(tmpdir(), 'cfx-ec-test-'));
    this.framesPath = join(this.dir, 'effectcraft-helper-test.frames');
    this.fd = openSync(this.framesPath, 'w+', 0o600);
    this.top = 0;
    this.replies = []; this.waiters = []; this.other = []; this.stderr = '';
    this.proc = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, EFFECTCRAFT_HELPER_STATE_DIR: this.dir } });
    let buf = '';
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => {
      buf += d;
      for (let k = buf.indexOf('\n'); k >= 0; k = buf.indexOf('\n')) { this.onLine(buf.slice(0, k)); buf = buf.slice(k + 1); }
    });
    this.proc.stderr.on('data', (d) => { this.stderr += d; });
    this.exited = new Promise((res) => this.proc.on('exit', (code, signal) => res({ code, signal })));
  }
  onLine(line) {
    const at = line.indexOf(MAGIC);
    if (at < 0) { this.other.push(line); return; }   // EffectCraft only logs these
    const reply = JSON.parse(line.slice(at + MAGIC.length));
    const w = this.waiters.shift();
    if (w) w(reply); else this.replies.push(reply);
  }
  next(ms = 30000) {
    if (this.replies.length) return Promise.resolve(this.replies.shift());
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('the helper did not answer\n' + this.stderr)), ms);
      this.waiters.push((r) => { clearTimeout(t); res(r); });
    });
  }
  send(obj) { this.proc.stdin.write((typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n'); }
  call(obj) { this.send(obj); return this.next(); }
  async hello() {
    const r = await this.call({ op: 'hello', version: 1, frames: this.framesPath });
    if (r.op === 'hello') unlinkSync(this.framesPath);   // EffectCraft unlinks it once the helper has it open
    return r;
  }
  async describe() {
    const r = await this.call({ op: 'describe' });
    this.effects = new Map(r.effects.map((e) => [e.manifest.id, e]));
    return r;
  }
  manifest(id) { return this.effects.get(id).manifest; }
  /** Room for an image at the top of the exchange file (64-byte aligned, like EffectCraft). */
  alloc(width, height, origin = [0, 0], scale = 1) {
    const ref = { offset: this.top, width, height, origin, scale };
    this.top += Math.ceil(width * height * 16 / 64) * 64;
    return ref;
  }
  write(ref, px) { writeSync(this.fd, Buffer.from(px.buffer, px.byteOffset, px.byteLength), 0, px.byteLength, ref.offset); }
  read(ref) {
    const px = new Float32Array(ref.width * ref.height * 4);
    readSync(this.fd, Buffer.from(px.buffer), 0, px.byteLength, ref.offset);
    return px;
  }
  /** Writes the frame, sends render with values flattened like EffectCraft, reads the frame back. */
  async render(effect, px, { width, height, origin = [0, 0], scale = 1, layerSize, values = {}, time = 0, instance = 7, frameRate = 30 } = {}) {
    const ls = layerSize || [width / scale, height / scale];
    const ref = this.alloc(width, height, origin, scale);
    this.write(ref, px);
    const { flat, texts } = flatten(this.manifest(effect), values, { origin, scale, layerSize: ls });
    const reply = await this.call({ op: 'render', effect, instance, time, frame: ref, layer_size: ls, flat, texts, frame_rate: frameRate, frame_range: null });
    this.top = ref.offset;   // freed when the render ends
    return { reply, px: this.read(ref) };
  }
  async padding(effect, { values = {}, layerSize, scale = 1, time = 0 } = {}) {
    const { flat, texts } = flatten(this.manifest(effect), values, { origin: [0, 0], scale, layerSize });
    return this.call({ op: 'padding', effect, instance: 7, time, scale, layer_size: layerSize, flat, texts });
  }
  async shutdown() {
    this.send({ op: 'shutdown' });
    return this.finish();
  }
  async finish() {
    const e = await this.exited;
    try { closeSync(this.fd); } catch (x) { /* closed */ }
    rmSync(this.dir, { recursive: true, force: true });
    return e;
  }
}

/**
 * Parameter values -> flat / texts, as EffectCraft's flatten_params does: popup = index,
 * checkbox 0/1, colour 4 floats, points from layer pixels to buffer pixels (q * scale +
 * origin); a point's default is a fraction of the layer size.
 */
function flatten(manifest, values, { origin, scale, layerSize }) {
  const flat = [], texts = [];
  for (const p of manifest.params) {
    const has = Object.prototype.hasOwnProperty.call(values, p.id);
    const v = has ? values[p.id] : p.default;
    if (p.type === 'point') {
      const q = has ? v : [p.default[0] * layerSize[0], p.default[1] * layerSize[1]];
      flat.push(q[0] * scale + origin[0], q[1] * scale + origin[1]);
    } else if (p.type === 'color') flat.push(...v);
    else if (p.type === 'checkbox') flat.push(v ? 1 : 0);
    else if (p.type === 'text' || p.type === 'hidden') texts.push(String(v));
    else flat.push(Number(v));
  }
  return { flat, texts };
}

/** PluginManifest::validate (crates/effects/src/plugin.rs) plus what serde needs of each type. */
function manifestProblems(m) {
  const bad = [];
  const num = (x) => typeof x === 'number' && Number.isFinite(x);
  if (!(m.api === 1 || m.api === 2)) bad.push('api');
  if (!/^[A-Za-z0-9._-]+$/.test(m.id) || m.id.startsWith('ec.')) bad.push('id ' + m.id);
  if (!String(m.name || '').trim() || !String(m.category || '').trim()) bad.push('name/category');
  if (!Array.isArray(m.params) || m.params.length > 1024) bad.push('params');
  const seen = new Set();
  for (const p of m.params || []) {
    if (!/^[A-Za-z0-9_]+$/.test(p.id) || seen.has(p.id)) bad.push('param id ' + p.id);
    seen.add(p.id);
    if (typeof p.name !== 'string' || !p.name.trim()) bad.push(p.id + ': name');
    if (p.group !== undefined && typeof p.group !== 'string') bad.push(p.id + ': group');
    const d = p.default;
    switch (p.type) {
      case 'slider': {
        const min = p.min ?? 0, max = p.max ?? 100, lo = p.sliderMin ?? min, hi = p.sliderMax ?? max;
        if (![d, min, max, lo, hi].every(num) || min > max || lo > hi || d < min || d > max) bad.push(p.id + ': slider range');
        if (p.decimals !== undefined && !(Number.isInteger(p.decimals) && p.decimals >= 0 && p.decimals <= 255)) bad.push(p.id + ': decimals');
        if (p.integer !== undefined && typeof p.integer !== 'boolean') bad.push(p.id + ': integer');
        break;
      }
      case 'angle': if (!num(d)) bad.push(p.id + ': angle'); break;
      case 'checkbox': if (typeof d !== 'boolean') bad.push(p.id + ': checkbox'); break;
      case 'popup':
        if (!Array.isArray(p.options) || !p.options.length || !p.options.every((o) => typeof o === 'string' && o) || !Number.isInteger(d) || d < 0 || d >= p.options.length) bad.push(p.id + ': popup');
        break;
      case 'point': if (!Array.isArray(d) || d.length !== 2 || !d.every(num)) bad.push(p.id + ': point'); break;
      case 'color': if (!Array.isArray(d) || d.length !== 4 || !d.every((c) => num(c) && c >= 0 && c <= 1)) bad.push(p.id + ': color'); break;
      case 'text': case 'hidden': if (typeof d !== 'string') bad.push(p.id + ': text'); break;
      default: bad.push(p.id + ': type ' + p.type);
    }
  }
  return bad;
}

// ---------------------------------------------------------------------------------------------
// Frames and the reference model
// ---------------------------------------------------------------------------------------------

const ENCODINGS = {
  srgb: { dec: (v) => LS.color.srgbToLinear(v), enc: (v) => LS.color.linearToSrgb(v) },
  gamma24: { dec: (v) => (v > 0 ? Math.pow(v, 2.4) : 0), enc: (v) => (v > 0 ? Math.pow(v, 1 / 2.4) : 0) },
  linear: { dec: (v) => (v > 0 ? v : 0), enc: (v) => (v > 0 ? v : 0) },
};
const SPACE_INDEX = { srgb: 0, gamma24: 1, linear: 2 };

/**
 * Premultiplied RGBA float32 frame from the synthetic scene. alphaRamp: the left third fades
 * in from transparent (so unpremultiplying matters). gain scales the encoded values (HDR).
 */
function sceneFrame(w, h, { space = 'srgb', alphaRamp = true, gain = 1 } = {}) {
  const s = makeScene(LS, w, h), px = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = alphaRamp ? Math.min(1, x / (w / 3)) : 1;
      for (let c = 0; c < 3; c++) {
        const d = s.data[i + c] / 255;
        const e = space === 'srgb' ? d : ENCODINGS[space].enc(LS.color.srgbToLinear(d));
        px[i + c] = e * gain * a;
      }
      px[i + 3] = a;
    }
  }
  return px;
}

/**
 * What the helper must produce, from the documented convention: unpremultiply, decode the
 * working space to linear, LS.render, encode, premultiply (engine alpha if it returns one),
 * pixels transparent before and after left alone, then mix with the input by
 * strength x LS.look.encodeStrength(look), as the Studio and Photoshop encode a render: the
 * look's own strength, or 1 when tools in Top got it inside the render already. `strength`
 * is the effect's Strength / Opacity (tool looks have no strength of their own).
 */
function reference(px, w, h, look, { space = 'srgb', strength = 1, scale = 1 } = {}) {
  const { dec, enc } = ENCODINGS[space];
  const n = w * h, img = LS.image.create(w, h), A = new Float32Array(n);
  let opaque = true;
  for (let j = 0; j < n; j++) {
    const a = Math.min(1, Math.max(0, px[j * 4 + 3] || 0));
    A[j] = a;
    if (a !== 1) opaque = false;
    if (a > 0) for (let c = 0; c < 3; c++) img.rgb[j * 3 + c] = dec(px[j * 4 + c] / a);
  }
  if (!opaque) img.alpha = new Float32Array(A);
  const res = LS.render(img, look, { quality: 'final', sourceWidth: w / scale, sourceHeight: h / scale });
  const out = new Float32Array(px);
  for (let j = 0; j < n; j++) {
    const a0 = A[j], a = res.alpha ? Math.min(1, Math.max(0, res.alpha[j])) : a0;
    if (!(a0 > 0) && !(a > 0)) continue;
    for (let c = 0; c < 3; c++) out[j * 4 + c] = enc(res.rgb[j * 3 + c]) * a;
    out[j * 4 + 3] = a;
  }
  const s = strength * LS.look.encodeStrength(look);
  if (s < 1) for (let i = 0; i < out.length; i++) out[i] = px[i] + (out[i] - px[i]) * s;
  return out;
}

function maxDiff(a, b) {
  assert.equal(a.length, b.length);
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (!(d <= m)) m = d;   // NaN wins
  }
  return m;
}

/** Copies the w x h rect at (x0, y0) out of a W-wide RGBA frame. */
function crop(px, W, x0, y0, w, h) {
  const out = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) out.set(px.subarray(((y0 + y) * W + x0) * 4, ((y0 + y) * W + x0 + w) * 4), y * w * 4);
  return out;
}

/** A look with one tool, the way the helper builds its tool effects (params normalized). */
function toolLook(type, params) {
  const def = LS.getTool(type);
  return { tools: [{ id: 'chimerafx.' + type, type, stage: def.defaultStage, enabled: true, params: LS.params.normalize(def, params) }] };
}

// Reference looks from tests/fixtures (the former presets), built like reference-looks.test.mjs.
function referenceLooks() {
  const raw = [];
  const spy = Object.create(LS);
  spy.registerPresets = (list) => { list.forEach((p) => raw.push(p)); };
  const dir = join(ROOT, 'tests/fixtures');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.js')).sort()) new Function('globalThis', readFileSync(join(dir, f), 'utf8'))({ ChimeraFX: spy });
  const looks = new Map();
  for (const def of raw) {
    const look = LS.look.create(def.name);
    look.strength = def.strength === undefined ? 1 : def.strength;
    const pass = look.passes[0];
    def.tools.forEach((t, i) => {
      if (!LS.getTool(t.type)) return;
      const tool = LS.look.createTool(t.type, t.stage, t.params);
      tool.id = 'p_' + LS.util.hashString(def.name + '#' + i).toString(36);
      pass.tools.push(tool);
    });
    pass.tools = LS.look.passTools(pass);
    looks.set(def.name, look);
  }
  return looks;
}

/** The first reference look that uses all of `types` (fixture names may change; tools don't). */
function lookWith(...types) {
  const not = typeof types[types.length - 1] === 'object' ? types.pop().not : null;
  for (const look of LOOKS.values()) {
    if (look === not) continue;
    const used = new Set(LS.look.allTools(look).map((t) => t.type));
    if (types.every((t) => used.has(t))) return look;
  }
  assert.fail('no reference look uses ' + types.join(' + '));
}

// ---------------------------------------------------------------------------------------------
// One helper process serves most tests (EffectCraft also keeps one running).
// ---------------------------------------------------------------------------------------------

let host, LOOKS;
before(async () => {
  if (skip) return;
  LOOKS = referenceLooks();
  host = new MockHost();
  const hello = await host.hello();
  assert.equal(hello.op, 'hello', JSON.stringify(hello) + host.stderr);
  await host.describe();
});
after(async () => {
  if (!host) return;
  const e = await host.shutdown();
  assert.equal(e.code, 0, 'shutdown exits cleanly');
});

const FX = (type) => H.TOOL_EFFECT_PREFIX + type;

test('hello and describe follow protocol 1; every manifest passes EffectCraft\'s checks', { skip }, async () => {
  assert.ok(!existsSync(host.framesPath), 'the exchange file was unlinked after hello (the helper keeps it open)');
  const probe = new MockHost();
  try {
    const hello = await probe.hello();
    assert.deepEqual(hello, { op: 'hello', version: 1, name: 'ChimeraFX', helper_version: LS.VERSION, loads: [] });
    const d = await probe.describe();
    assert.equal(d.op, 'effects');
    assert.deepEqual(d.errors, []);
    const ids = d.effects.map((e) => e.manifest.id);
    assert.equal(ids[0], H.LOOK_EFFECT_ID);
    assert.equal(new Set(ids).size, ids.length, 'unique effect ids');
    for (const e of d.effects) {
      const m = e.manifest;
      assert.deepEqual(manifestProblems(m), [], m.id);
      assert.ok(m.id.startsWith('chimerafx.'), m.id);
      assert.equal(m.api, 2);
      assert.equal(m.category, 'ChimeraFX');
      assert.equal(typeof e.padding, 'boolean');
      assert.ok(JSON.stringify(m).length < 1 << 20, 'manifest under 1 MiB');
    }
    // One effect per tool; only tools that can't act from Effect Controls are left out.
    const offered = new Set(ids.filter((id) => id.startsWith(H.TOOL_EFFECT_PREFIX)).map((id) => id.slice(H.TOOL_EFFECT_PREFIX.length)));
    // Today that is Curves and LUT: a tool is only left out when a curve or LUT payload is
    // what makes it act; every other param type maps.
    const MAPPED = new Set(['number', 'bool', 'choice', 'color', 'point', 'wheel']);
    for (const def of LS.listTools()) {
      if (offered.has(def.type)) continue;
      assert.ok(def.params.some((p) => !MAPPED.has(p.type)), def.type + ' was left out but all its params map');
    }
    assert.ok(!offered.has('curves'));
    assert.ok(offered.size >= LS.listTools().length - 2, 'all but a few tools are offered');
    for (const def of LS.listTools()) {
      if (!offered.has(def.type)) continue;
      const e = probe.effects.get(FX(def.type));
      assert.equal(e.manifest.name, 'ChimeraFX · ' + def.name);
      assert.equal(e.padding, SPREAD.includes(def.type), def.type + ' padding');
      const pids = e.manifest.params.map((p) => p.id);
      assert.ok(pids.includes('cfx_opacity') && pids.includes('cfx_space'), def.type);
      assert.equal(pids.includes('cfx_spill'), SPREAD.includes(def.type));
    }
    const look = probe.effects.get(H.LOOK_EFFECT_ID).manifest;
    assert.deepEqual(look.params.map((p) => [p.id, p.type]),
      [['cfx_file', 'text'], ['cfx_look', 'text'], ['cfx_strength', 'slider'], ['cfx_grain', 'checkbox'], ['cfx_seed', 'slider'], ['cfx_space', 'popup']]);
    assert.deepEqual(probe.effects.get(H.LOOK_EFFECT_ID).padding, false);
    const space = look.params.find((p) => p.id === 'cfx_space');
    assert.equal(space.options.length, 3);
    assert.deepEqual(await probe.call({ op: 'ping' }), { op: 'pong' });
    // Wheels become a hue dial and an amount slider; every param type the tools use maps.
    const three = probe.effects.get(FX('threeWay')).manifest.params;
    assert.deepEqual(three.filter((p) => p.id.startsWith('shadows_')).map((p) => p.type), ['angle', 'slider']);
  } finally {
    assert.equal((await probe.shutdown()).code, 0);
  }
});

test('a hello with another protocol version is refused', { skip }, async () => {
  const h = new MockHost();
  try {
    const r = await h.call({ op: 'hello', version: 2, frames: h.framesPath });
    assert.equal(r.op, 'error');
    assert.match(r.message, /protocol 1/);
  } finally {
    await h.shutdown();
  }
});

test('ChimeraFX Look renders like LS.render (sRGB working space, premultiplied alpha, Strength)', { skip }, async () => {
  const w = 96, h = 54, px = sceneFrame(w, h);
  const cases = [lookWith('glow', 'grain', 'vignette', 'letterbox'), lookWith('lensDistortion', 'grain'), lookWith('lut'), lookWith('blackWhite')];
  for (const look of cases) {
    const name = look.name;
    const json = JSON.stringify(look);
    const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_look: json, cfx_grain: false } });
    assert.deepEqual(r.reply, { op: 'done' }, name);
    const want = reference(px, w, h, look);
    assert.ok(maxDiff(r.px, want) <= 1e-6, `${name}: max diff ${maxDiff(r.px, want)}`);
    assert.ok(maxDiff(r.px, px) > 0.01, name + ' changed the frame');
  }
  // Without tools in Top, Strength scales the look's own strength (a look saved at 80 %, the
  // effect at 50 %: 40 %).
  const look = Object.assign({}, cases[0], { strength: 0.8 });
  assert.equal(LS.look.hasActiveTop(look), false);
  const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_look: JSON.stringify(look), cfx_grain: false, cfx_strength: 50 } });
  assert.ok(maxDiff(r.px, reference(px, w, h, look, { strength: 0.5 })) <= 1e-6);
  assert.ok(maxDiff(r.px, reference(px, w, h, Object.assign({}, look, { strength: 1 }), { strength: 0.4 })) <= 1e-6, '0.5 x 0.8');
  // Strength 0 and an empty look leave the frame exactly as it was.
  for (const values of [{ cfx_look: JSON.stringify(look), cfx_strength: 0 }, {}]) {
    const r0 = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values });
    assert.equal(r0.reply.op, 'done');
    assert.equal(maxDiff(r0.px, px), 0);
  }
});

test('a look with tools in Top: its strength applies once, inside the render, and Top stays at full strength (as in the Studio)', { skip }, async () => {
  const w = 96, h = 54, px = sceneFrame(w, h, { alphaRamp: false });
  // The user's stack: a base pass, a second pass at 50 % over the original, a letterbox in Top.
  const stacked = (strength) => {
    const look = LS.look.create('Bars');
    LS.look.addTool(look, 'exposure', 'subject', { stops: 1 });
    const up = LS.look.addPass(look, { name: 'Wash', opacity: 0.5, source: 'original' });
    LS.look.addTool(look, 'saturation', 'subject', { saturation: 0 }, null, { passId: up.id });
    LS.look.addTool(look, 'letterbox', 'top', { aspect: '2.39' });
    look.strength = strength;
    return look;
  };
  const render = async (look, cfx_strength = 100) => {
    const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_look: JSON.stringify(look), cfx_grain: false, cfx_strength } });
    assert.deepEqual(r.reply, { op: 'done' }, host.stderr);
    return r.px;
  };
  const bars = (out) => [0, 1, 2, h - 3, h - 2, h - 1].flatMap((y) => [0, w >> 1, w - 1].map((x) => Array.from(out.slice((y * w + x) * 4, (y * w + x) * 4 + 4))));
  for (const strength of [0.5, 0]) {
    const look = stacked(strength);
    assert.equal(LS.look.hasActiveTop(look), true);
    assert.equal(LS.look.encodeStrength(look), 1, 'the render already holds the strength');
    const out = await render(look);
    // The Studio's render: LS.render (passes blended toward the original by the strength,
    // then Top at 100 %), encoded at LS.look.encodeStrength = 1.
    assert.ok(maxDiff(out, reference(px, w, h, look)) <= 1e-6, `strength ${strength}: ${maxDiff(out, reference(px, w, h, look))}`);
    for (const p of bars(out)) assert.deepEqual(p, [0, 0, 0, 1], `strength ${strength}: the letterbox stays black`);
    // Not the old double application (passes at strength², Top faded to the strength).
    const twice = reference(px, w, h, Object.assign({}, look, { top: { tools: [] } }), { strength: strength * strength });
    assert.ok(maxDiff(out, twice) > 0.05, 'the strength is applied once');
    // The effect's Strength mixes the finished look, Top included, with its input like layer
    // opacity: in + (studio - in) x 0.5. At 0 % the effect is off.
    const half = await render(look, 50);
    const mixed = out.map((v, i) => px[i] + (v - px[i]) * 0.5);
    assert.ok(maxDiff(half, mixed) <= 1e-6, `Strength 50 %: ${maxDiff(half, mixed)}`);
    assert.ok(maxDiff(half, reference(px, w, h, look, { strength: 0.5 })) <= 1e-6);
    assert.equal(maxDiff(await render(look, 0), px), 0, 'Strength 0 % leaves the frame as it was');
  }
  // At strength 0 the passes are gone and only Top shows: the picture between the bars is the input.
  const zero = await render(stacked(0));
  const mid = ((h >> 1) * w + (w >> 1)) * 4;
  assert.ok(maxDiff(zero.slice(mid, mid + 4), px.slice(mid, mid + 4)) <= 1e-6);
  // A look without Top is unchanged: the look's strength mixes like layer opacity, after the render.
  const plain = stacked(0.5);
  plain.top.tools = [];
  assert.equal(LS.look.encodeStrength(plain), 0.5);
  const flat = reference(px, w, h, Object.assign({}, plain, { strength: 1 }), { strength: 0.5 });
  assert.ok(maxDiff(await render(plain), flat) <= 1e-6, 'no Top: in + (render - in) x 0.5');
  assert.ok(maxDiff(await render(plain, 50), reference(px, w, h, Object.assign({}, plain, { strength: 1 }), { strength: 0.25 })) <= 1e-6, 'no Top, Strength 50 %: 0.25');
});

test('look files: .cfxlook path, the legacy extension and format, a path typed into Look JSON', { skip }, async () => {
  const w = 64, h = 36, px = sceneFrame(w, h);
  const look = lookWith('warmCool');
  const want = reference(px, w, h, look);
  const dir = mkdtempSync(join(tmpdir(), 'cfx-ec-looks-'));
  try {
    const current = join(dir, 'Golden Hero' + LS.look.FILE_EXT);
    writeFileSync(current, JSON.stringify(look, null, 2));
    const legacy = join(dir, 'old' + LS.look.LEGACY_FILE_EXTS[0]);
    writeFileSync(legacy, '﻿' + JSON.stringify(Object.assign({}, look, { format: LS.look.LEGACY_FORMATS[0] })));
    for (const values of [{ cfx_file: current }, { cfx_file: legacy }, { cfx_look: current }, { cfx_file: current.replace(/ /g, '\\ ') }]) {
      const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: Object.assign({ cfx_grain: false }, values) });
      assert.deepEqual(r.reply, { op: 'done' }, JSON.stringify(values));
      assert.ok(maxDiff(r.px, want) <= 1e-6, JSON.stringify(values));
    }
    // Pasted JSON wins over the file.
    const other = lookWith('blackWhite', { not: look });
    const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_file: current, cfx_look: JSON.stringify(other), cfx_grain: false } });
    assert.ok(maxDiff(r.px, reference(px, w, h, other)) <= 1e-6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('looks with passes (format v2) are accepted and rendered by the engine\'s own LS.render', { skip }, async () => {
  const w = 48, h = 27, px = sceneFrame(w, h, { alphaRamp: false });
  const v2 = {
    format: LS.look.FORMAT, version: 2, name: 'Two passes', strength: 1,
    passes: [
      { id: 'pa', name: 'Base', enabled: true, opacity: 1, blend: 'normal', source: 'original', tools: [{ id: 'ta', type: 'exposure', stage: 'subject', params: { stops: 0.5 } }] },
      { id: 'pb', name: 'Pass 2', enabled: true, opacity: 0.5, blend: 'normal', source: 'original', tools: [{ id: 'tb', type: 'saturation', stage: 'subject', params: { saturation: 0 } }] },
    ],
  };
  const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_look: JSON.stringify(v2) } });
  assert.deepEqual(r.reply, { op: 'done' });
  const norm = LS.look.normalize(v2).look;
  // Before the engine reads passes, normalize() leaves no tools and the frame is untouched.
  assert.ok(maxDiff(r.px, reference(px, w, h, norm)) <= 1e-5);
});

test('linear and gamma 2.4 working spaces decode and re-encode the frame; headroom above 1 is kept', { skip }, async () => {
  const w = 64, h = 36;
  const look = lookWith('contrast');
  for (const space of ['linear', 'gamma24']) {
    const px = sceneFrame(w, h, { space, gain: space === 'linear' ? 3 : 1 });
    const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_look: JSON.stringify(look), cfx_space: SPACE_INDEX[space], cfx_grain: false } });
    assert.deepEqual(r.reply, { op: 'done' });
    assert.ok(maxDiff(r.px, reference(px, w, h, look, { space })) <= 1e-6, space);
  }
  // 32 bpc: +1 stop on linear values above 1 stays above 1 (no clamping on the way through).
  const px = new Float32Array(4 * 4 * 4).fill(2);
  const r = await host.render(FX('exposure'), px, { width: 4, height: 4, values: { stops: 1, cfx_space: 2 } });
  assert.ok(r.px[0] > 3.9 && r.px[0] < 4.1 && r.px[3] === 1, String(r.px.slice(0, 4)));
});

test('tool effects: sliders (percent), checkboxes, popups, colours, points, wheels and Opacity map to the tool', { skip }, async () => {
  const w = 80, h = 45, px = sceneFrame(w, h);
  const cases = [
    ['exposure', { stops: 1.5 }, { stops: 1.5 }],
    ['contrast', { amount: 30, pivot: 0.4 }, { amount: 0.3, pivot: 0.4 }],
    ['tint', { color: [1, 0, 0, 1], mode: 2, amount: 40 }, { color: '#ff0000', mode: LS.getTool('tint').params.find((p) => p.key === 'mode').options[2].value, amount: 0.4 }],
    ['photoFilter', { preserveLuminosity: false, density: 60 }, { preserveLuminosity: false, density: 0.6 }],
    ['vignette', { center: [w * 0.25, h * 0.75], amount: -2, color: [0.2, 0.1, 0.4, 1] }, { center: { x: 0.25, y: 0.75 }, amount: -2, color: LS.color.rgbToHex(0.2, 0.1, 0.4) }],
    ['threeWay', { shadows_hue: 200, shadows_amount: 50, highlights_hue: 40, highlights_amount: 30 }, { shadows: { angle: 200, amount: 0.5 }, highlights: { angle: 40, amount: 0.3 } }],
    ['letterbox', { aspect: 1 }, { aspect: LS.getTool('letterbox').params.find((p) => p.key === 'aspect').options[1].value }],
  ];
  for (const [type, values, params] of cases) {
    for (const opacity of [100, 50]) {
      const r = await host.render(FX(type), px, { width: w, height: h, values: Object.assign({ cfx_opacity: opacity }, values) });
      assert.deepEqual(r.reply, { op: 'done' }, type);
      const want = reference(px, w, h, toolLook(type, params), { strength: opacity / 100 });
      assert.ok(maxDiff(r.px, want) <= 1e-6, `${type} @${opacity}: ${maxDiff(r.px, want)}`);
    }
  }
  // At their no-op values tools leave the frame untouched.
  const idle = await host.render(FX('exposure'), px, { width: w, height: h, values: { stops: 0 } });
  assert.equal(maxDiff(idle.px, px), 0);
  // Stacked passes: two effects at 50 % opacity, each over the previous result.
  const a = await host.render(FX('glow'), px, { width: w, height: h, values: { cfx_opacity: 50, intensity: 150 } });
  const b = await host.render(FX('bleachBypass'), a.px, { width: w, height: h, values: { cfx_opacity: 50 } });
  const wantA = reference(px, w, h, toolLook('glow', { intensity: 1.5 }), { strength: 0.5 });
  assert.ok(maxDiff(b.px, reference(wantA, w, h, toolLook('bleachBypass', {}), { strength: 0.5 })) <= 1e-5);
});

test('every effect keeps the parameters it was published with: EffectCraft projects save values by id', { skip }, () => {
  // tests/fixtures/effectcraft-published.json is what the 0.2.7 helper offered. EffectCraft sends a
  // helper only the ids its manifest lists, so an id may be added but never dropped, renamed or
  // given another type, and the published ones keep their order. A popup is saved as the index of
  // its option: new options go after the published ones.
  const published = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'effectcraft-published.json'), 'utf8'));
  const cat = new Map(H.buildCatalog(LS).map((fx) => [fx.manifest.id, fx.manifest.params]));
  for (const [id, params] of Object.entries(published.effects)) {
    assert.ok(cat.has(id), `${id}, published in ${published.version}, is gone`);
    const cur = cat.get(id).map((p) => p.id + ':' + p.type);
    assert.deepEqual(cur.filter((p) => params.includes(p)), params, `${id}: its parameters as published in ${published.version}`);
  }
  for (const [id, popups] of Object.entries(published.options)) {
    for (const [pid, options] of Object.entries(popups)) {
      const cur = cat.get(id).find((p) => p.id === pid).options;
      assert.deepEqual(cur.slice(0, options.length), options, `${id} ${pid}: its options as published in ${published.version}`);
    }
  }
});

test('ChimeraFX · Chromatic Aberration keeps Balance: a project saved with 0.2.7 renders as it did, through the tool\'s upgrade', { skip }, async () => {
  // The tool's Balance became Red, Green and Blue in 0.2.8 (H.KEPT_PARAMS); the effect keeps Balance.
  const fx = H.buildCatalog(LS).find((f) => f.manifest.id === FX('chromaticAberration'));
  assert.deepEqual(fx.manifest.params.map((p) => p.id), ['amount', 'balance', 'falloff', 'center', 'cfx_opacity', 'cfx_space']);
  const w = 80, h = 45, px = sceneFrame(w, h);
  for (const balance of [-100, -40, 0, 30, 100]) {
    const r = await host.render(FX('chromaticAberration'), px, { width: w, height: h, values: { amount: 100, balance } });
    assert.deepEqual(r.reply, { op: 'done' });
    // The split the tool's upgrade gives a look saved with that Balance (tests/tools-lens.test.mjs
    // pins those renders to 0.2.7's).
    const b = balance / 100;
    const want = reference(px, w, h, toolLook('chromaticAberration', { amount: 1, red: 0.5 * (1 - b), green: 0, blue: -0.5 * (1 + b) }));
    assert.ok(maxDiff(r.px, want) <= 1e-6, `Balance ${balance}: ${maxDiff(r.px, want)}`);
  }
});

test('preview resolution: sizes and points follow the layer, not the smaller buffer', { skip }, async () => {
  // A 128x72 layer rendered at half resolution: a 64x36 buffer with scale 0.5.
  const w = 64, h = 36, scale = 0.5, px = sceneFrame(w, h, { alphaRamp: false });
  const look = { tools: [
    { id: 'v', type: 'vignette', stage: 'lens', params: { amount: -2, center: { x: 0.3, y: 0.6 } } },
    { id: 's', type: 'sharpen', stage: 'post', params: { amount: 1.5, radius: 2 } },
    { id: 'g', type: 'glow', stage: 'matte', params: { intensity: 1 } },
  ] };
  const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, scale, layerSize: [128, 72], values: { cfx_look: JSON.stringify(look) } });
  assert.ok(maxDiff(r.px, reference(px, w, h, LS.look.normalize(look).look, { scale })) <= 1e-6);
  const v = await host.render(FX('vignette'), px, { width: w, height: h, scale, layerSize: [128, 72], values: { center: [128 * 0.3, 72 * 0.6], amount: -2 } });
  assert.ok(maxDiff(v.px, reference(px, w, h, toolLook('vignette', { center: { x: 0.3, y: 0.6 }, amount: -2 }), { scale })) <= 1e-6);
});

test('grain moves from frame to frame (per applied effect) unless Animate Grain is off', { skip }, async () => {
  const w = 64, h = 40, px = new Float32Array(w * h * 4);
  for (let i = 0; i < px.length; i += 4) { px[i] = px[i + 1] = px[i + 2] = 0.45; px[i + 3] = 1; }
  const grain = (values) => host.render(FX('grain'), px, Object.assign({ width: w, height: h }, values));
  const f0 = await grain({ time: 0, values: { amount: 60 } });
  const f1 = await grain({ time: 1 / 30, values: { amount: 60 } });
  const f0again = await grain({ time: 0, values: { amount: 60 } });
  const other = await grain({ time: 0, values: { amount: 60 }, instance: 8 });
  // (On a frame this small the engine's resolution-independent grain is faint: ~0.003.)
  assert.ok(maxDiff(f0.px, f1.px) > 1e-3, 'a new pattern on the next frame');
  assert.equal(maxDiff(f0.px, f0again.px), 0, 'deterministic for a frame');
  assert.ok(maxDiff(f0.px, other.px) > 1e-3, 'two grain passes are not the same pattern');
  const still0 = await grain({ time: 0, values: { amount: 60, cfx_grain: false } });
  const still1 = await grain({ time: 2, values: { amount: 60, cfx_grain: false } });
  assert.equal(maxDiff(still0.px, still1.px), 0, 'held grain');
  assert.ok(maxDiff(still0.px, reference(px, w, h, toolLook('grain', { amount: 0.6 }))) <= 1e-6);
  // Grain Seed picks another pattern (a time expression on it animates grain on stills).
  const seeded = await grain({ time: 2, values: { amount: 60, cfx_grain: false, cfx_seed: 2000 } });
  const seededAgain = await grain({ time: 0, values: { amount: 60, cfx_grain: false, cfx_seed: 2000 } });
  assert.ok(maxDiff(still0.px, seeded.px) > 1e-3);
  assert.equal(maxDiff(seeded.px, seededAgain.px), 0);
  // The same inside a look: animated grain differs per frame, held grain matches the Studio's.
  const look = lookWith('grain', 'sharpen'), json = JSON.stringify(look);
  const l0 = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, time: 0, values: { cfx_look: json } });
  const l1 = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, time: 0.5, values: { cfx_look: json } });
  assert.ok(maxDiff(l0.px, l1.px) > 1e-3);
  const held = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, time: 0.5, values: { cfx_look: json, cfx_grain: false } });
  assert.ok(maxDiff(held.px, reference(px, w, h, look)) <= 1e-6);
});

test('padding: spread tools ask for room only with Spill Past Layer Edges, sized from their params', { skip }, async () => {
  const layerSize = [80, 50], unit = 0.5 * Math.hypot(80, 50);
  assert.deepEqual(await host.padding(FX('glow'), { layerSize, values: { size: 10 } }), { op: 'padding', pixels: 0 });
  assert.deepEqual(await host.padding(FX('glow'), { layerSize, values: { size: 10, cfx_spill: true } }), { op: 'padding', pixels: Math.ceil(3 * 0.1 * unit) });
  assert.deepEqual(await host.padding(FX('glow'), { layerSize, scale: 0.5, values: { size: 10, cfx_spill: true } }), { op: 'padding', pixels: Math.ceil(3 * 0.1 * unit * 0.5) });
  assert.deepEqual(await host.padding(FX('diffusion'), { layerSize, values: { size: 4, cfx_spill: true } }), { op: 'padding', pixels: Math.ceil(3 * 0.04 * unit) });
  assert.deepEqual(await host.padding(FX('glow'), { layerSize, values: { intensity: 0, cfx_spill: true } }), { op: 'padding', pixels: 0 });
  assert.deepEqual(await host.padding(FX('shutterStreak'), { layerSize: [8000, 8000], values: { length: 100, cfx_spill: true } }), { op: 'padding', pixels: 4096 });
  assert.deepEqual(await host.padding(FX('exposure'), { layerSize, values: {} }), { op: 'padding', pixels: 0 });
  assert.deepEqual(await host.padding(H.LOOK_EFFECT_ID, { layerSize, values: {} }), { op: 'padding', pixels: 0 });
});

test('spill: a glow lights the transparent margin EffectCraft added; without spill it stays clipped', { skip }, async () => {
  // A "logo" layer: transparent except an opaque white disc near its right edge.
  const lw = 80, lh = 50, cx = 74, cy = 25, R = 6;
  const values = { intensity: 200, size: 10, threshold: 50, cfx_spill: true };
  const pad = (await host.padding(FX('glow'), { layerSize: [lw, lh], values })).pixels;
  assert.ok(pad > 0);
  const W = lw + 2 * pad, Hh = lh + 2 * pad, px = new Float32Array(W * Hh * 4);
  for (let y = 0; y < lh; y++) {
    for (let x = 0; x < lw; x++) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > R * R) continue;
      px.fill(1, ((y + pad) * W + x + pad) * 4, ((y + pad) * W + x + pad) * 4 + 4);
    }
  }
  const at = (p, x, y) => p[((y + pad) * W + x + pad) * 4 + 3];   // alpha at layer pixel (x, y)
  const spill = await host.render(FX('glow'), px, { width: W, height: Hh, origin: [pad, pad], layerSize: [lw, lh], values });
  assert.deepEqual(spill.reply, { op: 'done' });
  assert.ok(at(spill.px, lw + 2, cy) > 0.02, 'light beyond the layer\'s right edge: ' + at(spill.px, lw + 2, cy));
  assert.ok(at(spill.px, cx - R - 3, cy) > 0.02, 'light on transparent pixels inside the layer');
  assert.equal(at(spill.px, -pad, -pad), 0, 'far corner untouched');
  // Where light lands on transparency, premultiplied colour stays within alpha (opaque pixels
  // may go above 1: float headroom, clamped by 8/16 bpc projects).
  for (let i = 0; i < spill.px.length; i += 4) {
    if (spill.px[i + 3] < 1) for (let c = 0; c < 3; c++) assert.ok(spill.px[i + c] <= spill.px[i + 3] + 1e-6, 'premultiplied colour within alpha');
  }
  const clipped = await host.render(FX('glow'), px, { width: W, height: Hh, origin: [pad, pad], layerSize: [lw, lh], values: Object.assign({}, values, { cfx_spill: false }) });
  assert.equal(at(clipped.px, lw + 2, cy), 0);
  assert.equal(at(clipped.px, cx - R - 3, cy), 0);
  // The disc itself gets about the same light either way.
  const i0 = ((cy + pad) * W + cx + pad) * 4;
  assert.ok(Math.abs(spill.px[i0] - clipped.px[i0]) < 0.02, `${spill.px[i0]} vs ${clipped.px[i0]}`);
});

test('a buffer grown by effects above: the look stays framed to the layer', { skip }, async () => {
  const lw = 72, lh = 40, m = 9, W = lw + 2 * m, Hh = lh + 2 * m;
  const layer = sceneFrame(lw, lh, { alphaRamp: false });
  const px = new Float32Array(W * Hh * 4);
  for (let y = 0; y < lh; y++) px.set(layer.subarray(y * lw * 4, (y + 1) * lw * 4), ((y + m) * W + m) * 4);
  const look = LS.look.normalize({ tools: [
    { type: 'vignette', params: { amount: -3, size: 0.5 } },
    { type: 'letterbox', params: { aspect: '2.39' } },
    { type: 'warmCool', params: { temperature: 40 } },
  ] }).look;
  const json = JSON.stringify(look);
  const want = reference(layer, lw, lh, look);
  const r = await host.render(H.LOOK_EFFECT_ID, px, { width: W, height: Hh, origin: [m, m], layerSize: [lw, lh], values: { cfx_look: json } });
  assert.ok(maxDiff(crop(r.px, W, m, m, lw, lh), want) <= 1e-6, 'the layer renders as if alone');
  for (let i = 0; i < px.length; i += 4) {
    const x = (i / 4) % W, y = Math.floor(i / 4 / W);
    if (x >= m && x < m + lw && y >= m && y < m + lh) continue;
    for (let c = 0; c < 4; c++) assert.equal(r.px[i + c], px[i + c], 'the transparent margin passes through');
  }
  // Visible pixels in the margin (an upstream glow, say) get the look too; the layer is unchanged.
  const lit = new Float32Array(px);
  for (let x = 0; x < W; x++) { const i = (2 * W + x) * 4; lit[i] = lit[i + 1] = lit[i + 2] = 0.25; lit[i + 3] = 0.5; }
  const r2 = await host.render(H.LOOK_EFFECT_ID, lit, { width: W, height: Hh, origin: [m, m], layerSize: [lw, lh], values: { cfx_look: json } });
  assert.ok(maxDiff(crop(r2.px, W, m, m, lw, lh), want) <= 1e-6);
  assert.ok(Math.abs(r2.px[(2 * W + 40) * 4 + 2] - lit[(2 * W + 40) * 4 + 2]) > 1e-3, 'the margin was graded');
});

/** How often `text` is in the helper's log (stderr), once `until` lines are there or 1 s has gone by. */
async function logCount(text, until = 1) {
  const count = () => host.stderr.split(text).length - 1;
  for (const t0 = Date.now(); count() < until && Date.now() - t0 < 1000;) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 30));   // and nothing more arrives
  return count();
}

test('built-in LUTs: a baked copy renders like the reference, a copy of a built-in this build lacks renders from its cube, a missing one is logged once', { skip }, async () => {
  const w = 64, h = 36, px = sceneFrame(w, h, { alphaRamp: false });
  const lutLook = (lut, name) => {
    const look = LS.look.create(name);
    LS.look.addTool(look, 'exposure', 'subject', { stops: 0.3 });
    LS.look.addTool(look, 'lut', 'post', { lut, strength: 0.9 });
    // The same tool ids in every variant, so only the LUT value differs.
    LS.look.allTools(look).forEach((t, i) => { t.id = 't_lut' + i; });
    look.passes[0].id = 'p_lut';
    return look;
  };
  const render = async (look) => {
    const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_look: JSON.stringify(look), cfx_grain: false } });
    assert.deepEqual(r.reply, { op: 'done' }, host.stderr);
    return r.px;
  };
  const ref = LS.lutLibrary.ref('teal-dusk');
  const portable = LS.lutLibrary.portable(ref, 33);
  assert.equal(typeof portable.b64, 'string', 'a portable value carries the baked cube');
  const byRef = await render(lutLook(ref, 'By ref'));
  assert.ok(maxDiff(byRef, reference(px, w, h, lutLook(ref, 'By ref'))) <= 1e-6);
  assert.ok(maxDiff(byRef, await render(lutLook(null, 'No LUT'))) > 0.01, 'the LUT changes the frame');
  assert.equal(maxDiff(await render(lutLook(portable, 'Portable')), byRef), 0, 'a baked copy of a known built-in renders the recipe, exactly');
  // A built-in this build doesn't have, with its baked copy (a look from a newer build).
  const future = Object.assign({}, portable, { builtin: 'future-lut', title: 'Future LUT' });
  assert.equal(LS.lutLibrary.describe(future).state, 'fallback');
  const fromCube = await render(lutLook(future, 'Future'));
  assert.ok(maxDiff(fromCube, reference(px, w, h, lutLook(future, 'Future'))) <= 1e-6, 'renders from its cube');
  assert.ok(maxDiff(fromCube, byRef) < 0.1, 'close to the recipe it was baked from (33³ cube)');
  // A built-in this build doesn't have and no copy (only in hand-made files): the rest of the
  // look renders, and the log says so once per look.
  const missing = { builtin: 'future-lut', v: 1, title: 'Future LUT' };
  assert.equal(LS.lutLibrary.describe(missing).state, 'missing');
  const message = 'LUT “Future LUT” is not in this ChimeraFX build';
  const before = await logCount(message, 0);
  const look = lutLook(missing, 'Missing');
  const out = await render(look);
  await render(look);
  assert.ok(maxDiff(out, reference(px, w, h, look)) <= 1e-6, 'the exposure still applies');
  assert.equal(await logCount(message, before + 1) - before, 1, 'logged once for the look');
  // Alone, the missing LUT leaves the frame as it was (and is still explained).
  const alone = LS.look.create('Only the LUT');
  LS.look.addTool(alone, 'lut', 'post', { lut: missing });
  assert.equal(maxDiff(await render(alone), px), 0);
  assert.equal(await logCount(message, before + 2) - before, 2);
  // In process: the warning comes with the parsed look.
  assert.deepEqual(H.parseLook(LS, JSON.stringify(alone), 'Look JSON').warnings, [message]);
  assert.deepEqual(H.parseLook(LS, JSON.stringify(lutLook(future, 'Future')), 'Look JSON').warnings, []);
});

test('a look pack or a look from a newer format says so', { skip }, async () => {
  const w = 32, h = 18, px = sceneFrame(w, h, { alphaRamp: false });
  const one = LS.look.create('One');
  LS.look.addTool(one, 'exposure', 'subject', { stops: 0.5 });
  const pack = { format: H.LOOK_PACK_FORMAT, version: 1, exportedAt: '2026-12-01T10:00:00.000Z', looks: [one, LS.look.create('Two')] };
  const dir = mkdtempSync(join(tmpdir(), 'cfx-ec-pack-'));
  try {
    const file = join(dir, 'My looks.cfxlooks');
    writeFileSync(file, JSON.stringify(pack, null, 2));
    const advice = 'is a look pack (.cfxlooks): export a single look from My Looks (card › Export look…) or with Look › Export look….';
    for (const [values, who] of [[{ cfx_file: file }, '“My looks.cfxlooks”'], [{ cfx_look: file }, '“My looks.cfxlooks”'], [{ cfx_look: JSON.stringify(pack) }, 'Look JSON']]) {
      const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values });
      assert.deepEqual(r.reply, { op: 'error', message: who + ' ' + advice }, JSON.stringify(values).slice(0, 60));
      assert.equal(maxDiff(r.px, px), 0, 'frame untouched');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Format 3 with passes: what this build reads renders, and the log says what may be missing.
  const v3 = {
    format: LS.look.FORMAT, version: LS.look.VERSION + 1, name: 'From the future', strength: 1,
    passes: [{ id: 'p1', name: 'Base', masks: [{ kind: 'luma' }], tools: [{ id: 't1', type: 'exposure', stage: 'subject', params: { stops: 1 } }, { id: 't2', type: 'aiSky', stage: 'subject', params: {} }] }],
    top: { tools: [] }, groups: [{ id: 'g1' }],
  };
  const json = JSON.stringify(v3);
  const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_look: json, cfx_grain: false } });
  assert.deepEqual(r.reply, { op: 'done' });
  assert.ok(maxDiff(r.px, reference(px, w, h, LS.look.normalize(v3).look)) <= 1e-6);
  assert.ok(maxDiff(r.px, px) > 0.01);
  await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_look: json, cfx_grain: false } });
  const newer = `Look JSON was made with a newer ChimeraFX (format ${LS.look.VERSION + 1}): some settings may be missing`;
  assert.equal(await logCount(newer), 1, 'logged once for the look');
  assert.deepEqual(H.parseLook(LS, json, 'Look File', 'future.cfxlook').warnings,
    [`“future.cfxlook” was made with a newer ChimeraFX (format ${LS.look.VERSION + 1}): some settings may be missing`, 'Skipped unknown tool "aiSky"']);
  // Nothing this build can read: update the helper.
  for (const other of [{ format: LS.look.FORMAT, version: 3, name: 'Layers', layers: [{ tools: [] }] }, { format: LS.look.FORMAT, version: 3, passes: [{ layers: [] }] }]) {
    const e = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_look: JSON.stringify(other) } });
    assert.deepEqual(e.reply, { op: 'error', message: 'Look JSON was made with a newer ChimeraFX (format 3): update the ChimeraFX helper' });
    assert.equal(maxDiff(e.px, px), 0);
  }
  // This version and older ones never warn about the format.
  assert.deepEqual(H.parseLook(LS, JSON.stringify(one), 'Look JSON').warnings, []);
  assert.deepEqual(H.parseLook(LS, JSON.stringify({ format: 'gfxr.look', version: 1, tools: [{ type: 'exposure', params: { stops: 1 } }] }), 'Look JSON').warnings, []);
  // Other JSON with a version field is not from a newer ChimeraFX: it is no look at all.
  for (const other of [{ format: 'some.other.app', version: 3, items: [] }, { version: 7, data: [] }]) {
    assert.throws(() => H.parseLook(LS, JSON.stringify(other), 'Look File', 'settings.json'), { message: 'Look File is not a ChimeraFX look (it has no tools)' });
  }
  assert.throws(() => H.parseLook(LS, JSON.stringify({ format: 'some.other.app', version: 3, tools: [] }), 'Look File', 'x.json'), { message: 'Look File has an unknown format "some.other.app"' });
  assert.deepEqual(H.parseLook(LS, JSON.stringify({ version: 3, tools: [{ type: 'exposure', params: { stops: 1 } }] }), 'Look JSON').warnings, [], 'a bare tool list (no format) is read as before');
});

test('errors: a bad look, a missing file or an unknown effect fail that render only; the frame is left alone', { skip }, async () => {
  const w = 16, h = 9, px = sceneFrame(w, h);
  const bad = [
    [{ cfx_look: '{"tools": [' }, /not valid look JSON/],
    [{ cfx_look: '{"name": "no tools here"}' }, /not a ChimeraFX look/],
    [{ cfx_look: '{"format": "someone.else", "tools": []}' }, /unknown format/],
    [{ cfx_file: join(tmpdir(), 'no-such-dir-cfx', 'missing' + LS.look.FILE_EXT) }, /Look File not found/],
    [{ cfx_file: 'looks/relative' + LS.look.FILE_EXT }, /needs a full path/],
  ];
  for (const [values, message] of bad) {
    const r = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values });
    assert.equal(r.reply.op, 'error', JSON.stringify(values));
    assert.match(r.reply.message, message);
    assert.equal(maxDiff(r.px, px), 0, 'frame untouched');
  }
  const ref = host.alloc(w, h);
  host.write(ref, px);
  const unknown = await host.call({ op: 'render', effect: 'chimerafx.nope', instance: 1, time: 0, frame: ref, layer_size: [w, h], flat: [], texts: [], frame_rate: 30, frame_range: null });
  assert.equal(unknown.op, 'error');
  assert.match(unknown.message, /unknown effect/);
  const tooBig = await host.call({ op: 'render', effect: FX('exposure'), instance: 1, time: 0, frame: { offset: 0, width: 1 << 15, height: 1 << 15 }, layer_size: [1, 1], flat: [1, 0, 100, 0], texts: [], frame_rate: 30, frame_range: null });
  assert.equal(tooBig.op, 'error');
  assert.equal((await host.call('{"op": "render", oops')).op, 'error', 'a line that is not JSON');
  assert.equal((await host.call({ op: 'teleport' })).op, 'error');
  assert.equal((await host.call({ op: 'load', path: '/tmp/x.ofx' })).op, 'error');
  assert.deepEqual(await host.call({ op: 'ping' }), { op: 'pong' }, 'still serving');
  // destroy has no reply: the next reply is the pong.
  host.send({ op: 'destroy', instance: 7 });
  assert.deepEqual(await host.call({ op: 'ping' }), { op: 'pong' });
  // Nothing but protocol lines on stdout, even when the engine warns (unknown tools in a look).
  const warned = await host.render(H.LOOK_EFFECT_ID, px, { width: w, height: h, values: { cfx_look: JSON.stringify({ tools: [{ type: 'notATool' }, { type: 'exposure', params: { stops: 1 } }] }) } });
  assert.equal(warned.reply.op, 'done');
  assert.deepEqual(host.other, []);
});

test('a render before hello is an error; closing stdin ends the helper', { skip }, async () => {
  const h = new MockHost();
  const r = await h.call({ op: 'render', effect: FX('exposure'), instance: 1, time: 0, frame: { offset: 0, width: 2, height: 2 }, layer_size: [2, 2], flat: [1, 0, 100, 0], texts: [], frame_rate: 30, frame_range: null });
  assert.equal(r.op, 'error');
  assert.match(r.message, /hello first/);
  h.proc.stdin.end();
  assert.equal((await h.finish()).code, 0);
});

test('pure helpers: frame rect, working-space round trip, param decoding', { skip }, () => {
  // Grain is re-seeded wherever it sits: v1 tools, every pass and the Top group.
  const seeded = H.reseedGrain({ passes: [{ tools: [{ id: 'a', type: 'grain' }, { id: 'b', type: 'fade' }] }], top: { tools: [{ id: 't', type: 'grain' }] }, tools: [{ id: 'v', type: 'grain' }] }, '#f3@1');
  assert.deepEqual([seeded.passes[0].tools[0].id, seeded.passes[0].tools[1].id, seeded.top.tools[0].id, seeded.tools[0].id], ['a#f3@1', 'b', 't#f3@1', 'v#f3@1']);
  assert.deepEqual(H.frameRect(100, 50, [0, 0], 1, [100, 50]), { x0: 0, y0: 0, x1: 100, y1: 50, full: true, unit: 0.5 * Math.hypot(100, 50) });
  const g = H.frameRect(120, 70, [10, 10], 1, [100, 50]);
  assert.deepEqual([g.x0, g.y0, g.x1, g.y1, g.full], [10, 10, 110, 60, false]);
  assert.equal(H.frameRect(50, 25, [0, 0], 0.5, [100, 50]).full, true, 'preview buffer = the layer at half size');
  assert.equal(H.frameRect(8, 8, [0, 0], 1, [0, 0]).full, true, 'unknown layer size: the buffer');
  for (const s of H.SPACES) {
    const t = H.transfer(s.id, LS);
    for (const v of [0, 0.001, 0.04, 0.5, 1, 2.5]) assert.ok(Math.abs(t.encode(t.decode(v)) - v) < 1e-12, `${s.id} ${v}`);
    assert.equal(t.decode(NaN), 0);
    assert.equal(t.decode(-1), 0);
    assert.equal(t.decode(Infinity), 0);
  }
  assert.equal(H.frameIndex(1, 24), 24);
  assert.equal(H.frameIndex(0.5, 0), 15, 'unknown rate: 30 fps');
  const cat = H.buildCatalog(LS), vig = cat.find((f) => f.manifest.id === FX('vignette'));
  const st = H.decodeParams(vig, [], [], { px: 0, py: 0, pw: 10, ph: 10 });
  assert.deepEqual(st.params.center, { x: 0.5, y: 0.5 }, 'missing values fall back to defaults');
  assert.equal(st.opts.strength, 1);
});

test('effectcraft/ uses the ChimeraFX name only (old look files are found through LS.look.LEGACY_*)', () => {
  const dir = join(ROOT, 'effectcraft');
  for (const f of readdirSync(dir)) {
    readFileSync(join(dir, f), 'utf8').split('\n').forEach((line, i) => assert.doesNotMatch(line, /gfxr/i, `effectcraft/${f}:${i + 1}`));
  }
});

test('npm run effectcraft builds a helper folder whose launcher runs Node by absolute path', { skip: skip || (process.platform === 'win32' && 'POSIX launcher') }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-ec-build-'));
  try {
    const out = join(dir, 'effectcraft');
    const run = spawnSync(process.execPath, [join(ROOT, 'scripts/build-effectcraft.mjs'), '--out', out, '--skip-engine-build'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
    assert.equal(run.status, 0, run.stderr + run.stdout);
    const n = H.buildCatalog(LS).length;
    assert.match(run.stdout, new RegExp(`checked: the helper starts and offers ${n} effects`));
    assert.match(run.stdout, /Scan for Effect Helpers/);
    const launcher = join(out, 'effectcraft-helper-chimerafx');
    assert.ok(statSync(launcher).mode & 0o111, 'executable');
    assert.deepEqual(readdirSync(out).sort(), ['LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'chimerafx-engine.js', 'chimerafx-helper.mjs', 'effectcraft-helper-chimerafx']);
    const node = /^NODE='(.*)'$/m.exec(readFileSync(launcher, 'utf8'));
    assert.ok(node && isAbsolute(node[1]) && existsSync(node[1]), 'absolute node path: ' + (node && node[1]));
    // EffectCraft only starts programs named effectcraft-helper-<name> without a dot.
    assert.match('effectcraft-helper-chimerafx', /^effectcraft-helper-[^.]+$/);
    // The installed launcher speaks the protocol and renders.
    const h = new MockHost({ program: launcher, args: ['--effectcraft-helper'] });
    try {
      assert.equal((await h.hello()).op, 'hello');
      assert.equal((await h.describe()).effects.length, n);
      const px = sceneFrame(24, 14);
      const r = await h.render(FX('exposure'), px, { width: 24, height: 14, values: { stops: -1 } });
      assert.ok(maxDiff(r.px, reference(px, 24, 14, toolLook('exposure', { stops: -1 }))) <= 1e-6);
    } finally {
      assert.equal((await h.shutdown()).code, 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
