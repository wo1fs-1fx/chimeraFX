// Helpers for the native comparison tests: .cfxraw frames, synthetic test frames, the
// JavaScript reference render, test looks and the cfx-render runner.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEngine } from '../../tests/_load.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CLI = join(ROOT, 'native/build/cfx-render');
export const LS = loadEngine();

// --- .cfxraw ------------------------------------------------------------------------------

/** Frame: { width, height, depth, argb, premultiplied, linear, max, data (Uint8/Uint16/Float32Array) }. */
export function writeRaw(path, f) {
  const head = Buffer.alloc(32);
  head.write('CFXRAW1\0', 0, 'latin1');
  head.writeUInt32LE(f.width, 8);
  head.writeUInt32LE(f.height, 12);
  head.writeUInt32LE(f.depth, 16);
  head.writeUInt32LE((f.argb ? 1 : 0) | (f.premultiplied ? 2 : 0) | (f.linear ? 4 : 0), 20);
  head.writeUInt32LE(f.depth === 32 ? 1 : f.max, 24);
  writeFileSync(path, Buffer.concat([head, Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength)]));
}

export function readRaw(path) {
  const b = readFileSync(path);
  if (b.toString('latin1', 0, 7) !== 'CFXRAW1') throw new Error(path + ' is not a .cfxraw file');
  const width = b.readUInt32LE(8), height = b.readUInt32LE(12), depth = b.readUInt32LE(16), flags = b.readUInt32LE(20);
  const n = width * height * 4, bytes = b.subarray(32);
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const data = depth === 8 ? copy : depth === 16 ? new Uint16Array(copy.buffer, 0, n) : new Float32Array(copy.buffer, 0, n);
  return { width, height, depth, argb: !!(flags & 1), premultiplied: !!(flags & 2), linear: !!(flags & 4), max: b.readUInt32LE(24), data };
}

// --- test frames --------------------------------------------------------------------------

const C = LS.color;

/**
 * A synthetic frame with broad color coverage: a hue/saturation/value sweep, a grey ramp,
 * dark gradients, a skin-like patch, saturated chips and a bright light (above white in
 * 32-bit). Options: depth 8 | 16 | 32, linear (32-bit), alpha (cut-out and 50% regions),
 * argb + premultiplied (After Effects layout).
 */
export function makeFrame(width, height, opts = {}) {
  const depth = opts.depth || 8, linear = !!opts.linear, argb = !!opts.argb, pm = !!opts.premultiplied;
  const max = depth === 8 ? 255 : depth === 16 ? 32768 : 1;
  const Arr = depth === 8 ? Uint8Array : depth === 16 ? Uint16Array : Float32Array;
  const data = new Arr(width * height * 4);
  const hsv = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = width > 1 ? x / (width - 1) : 0, v = height > 1 ? y / (height - 1) : 0;
      let r, g, b, a = 1;
      if (v < 0.5) {                       // hue sweep: saturation falls and value falls down the band
        const t = v / 0.5;
        C.hsvToRgb(u * 360, 1 - 0.85 * t, 1 - 0.8 * t * t, hsv);
        [r, g, b] = hsv;
      } else if (v < 0.62) {               // grey ramp
        r = g = b = u;
      } else {                             // dark scene with a skin patch, chips and a light
        r = 0.04 + 0.35 * u * (v - 0.62) / 0.38; g = 0.05 + 0.25 * u; b = 0.08 + 0.2 * (1 - u);
        const dx = u - 0.35, dy = v - 0.8;
        if (dx * dx * 3 + dy * dy * 5 < 0.01) { r = 0.87; g = 0.67; b = 0.55; }
        if (v > 0.92) {
          const k = Math.min(7, Math.floor(u * 8));
          [r, g, b] = [[1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [1, 0, 1], [0, 0, 0], [1, 1, 1]][k];
        }
        if (Math.abs(u - 0.8) < 0.04 && Math.abs(v - 0.75) < 0.05) {   // a light source
          r = g = b = depth === 32 ? C.linearToSrgb(4) : 1;                // 4x white in 32-bit
        }
      }
      if (opts.alpha) {
        if (u < 0.12 && v < 0.2) a = 0;
        else if (u > 0.88) a = 0.5;
        else if (v > 0.55 && v < 0.6) a = 0.25 + 0.75 * u;
      }
      if (a === 0) r = g = b = 0;          // fully transparent: no color (as hosts store it)
      let vals = [r, g, b].map((d) => {
        if (depth === 32) return linear ? C.srgbToLinear(d) : d;
        return Math.round(Math.min(1, d) * max);
      });
      let av = depth === 32 ? a : Math.round(a * max);
      if (pm) vals = vals.map((c) => (depth === 32 ? c * a : Math.round(c * a)));
      const o = (y * width + x) * 4;
      if (argb) { data[o] = av; data[o + 1] = vals[0]; data[o + 2] = vals[1]; data[o + 3] = vals[2]; }
      else { data[o] = vals[0]; data[o + 1] = vals[1]; data[o + 2] = vals[2]; data[o + 3] = av; }
    }
  }
  return { width, height, depth, linear, argb, premultiplied: pm, max, data };
}

/** The same frame as straight RGBA (what the JS engine reads). */
export function toStraightRGBA(f) {
  if (!f.argb && !f.premultiplied) return f;
  const n = f.width * f.height, data = new f.data.constructor(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    let a, r, g, b;
    if (f.argb) { a = f.data[o]; r = f.data[o + 1]; g = f.data[o + 2]; b = f.data[o + 3]; }
    else { r = f.data[o]; g = f.data[o + 1]; b = f.data[o + 2]; a = f.data[o + 3]; }
    if (f.premultiplied) {
      const an = a / (f.depth === 32 ? 1 : f.max);
      if (an > 0) { r /= an; g /= an; b /= an; } else r = g = b = 0;
    }
    data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = a;
  }
  return { ...f, argb: false, premultiplied: false, data };
}

// --- the JavaScript reference -------------------------------------------------------------

const lutCache = new LS.LRU(64);

/**
 * Renders `look` on straight RGBA frame `f` the way the Photoshop plugin does (decode,
 * LS.render with the interleaved original, encode with the look's encode strength × s).
 * Options: sourceWidth / sourceHeight (reduced-resolution render), strength (multiplier).
 */
export function jsRender(look, f, opts = {}) {
  const fmt = { components: 4, bitDepth: f.depth, maxValue: f.depth === 16 ? f.max : undefined, linear: f.linear };
  const src = LS.image.fromInterleaved(f.data, f.width, f.height, fmt);
  const out = LS.render(src, look, {
    quality: 'final', hdr: f.depth === 32, original: { data: f.data, ...fmt }, lutCache,
    sourceWidth: opts.sourceWidth, sourceHeight: opts.sourceHeight
  });
  const s = (opts.strength === undefined ? 1 : opts.strength) * LS.look.encodeStrength(look);
  const enc = LS.image.toInterleaved(out, {
    components: 4, bitDepth: f.depth, maxValue: f.depth === 16 ? f.max : undefined, linear: f.linear,
    original: f.data, strength: s
  });
  if (opts.keepOverRange && f.depth === 32 && !f.linear) {
    // After Effects 32 bpc keeps display values above white (the effect's keepOverRange), where
    // toInterleaved clips them: re-encode those with the sRGB curve extended past 1.
    const rgb = out.rgb, n = f.width * f.height, sc = Math.min(1, Math.max(0, s));
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) {
        const v = rgb[i * 3 + c];
        if (!(v > 1)) continue;
        const o = f.data[i * 4 + c], e = C.linearToSrgb(v);
        enc[i * 4 + c] = sc >= 1 ? e : o + (e - o) * sc;
      }
    }
  }
  return enc;
}

/**
 * Differences between two frames' pixels in 8-bit code values: 16-bit scaled to 255, 32-bit
 * compared after sRGB encoding (extended above 1). Optionally premultiplies `b` by its alpha
 * first and reads `a` in ARGB order (After Effects frames). Returns { max, mean, over1, at }.
 */
export function diff(a, b, f, opts = {}) {
  const n = f.width * f.height;
  let max = 0, sum = 0, over1 = 0, at = -1;
  const scale = f.depth === 32 ? 255 : 255 / f.max;
  const toCode = (v) => (f.depth === 32 ? (f.linear ? C.linearToSrgb(v) : v) * 255 : v * scale);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const pa = opts.argb ? [a[o + 1], a[o + 2], a[o + 3], a[o]] : [a[o], a[o + 1], a[o + 2], a[o + 3]];
    const pb = [b[o], b[o + 1], b[o + 2], b[o + 3]];
    if (opts.premultiplyB) {
      const an = pb[3] / (f.depth === 32 ? 1 : f.max);
      for (let c = 0; c < 3; c++) pb[c] = f.depth === 32 ? pb[c] * an : Math.round(pb[c] * an);
    }
    for (let c = 0; c < 4; c++) {
      const d = c === 3 ? Math.abs(pa[c] - pb[c]) * (f.depth === 32 ? 255 : scale) : Math.abs(toCode(pa[c]) - toCode(pb[c]));
      sum += d;
      if (d > 1) over1++;
      if (d > max) { max = d; at = i; }
    }
  }
  return { max, mean: sum / (n * 4), over1, at: at < 0 ? null : { x: at % f.width, y: Math.floor(at / f.width) } };
}

// --- test looks -----------------------------------------------------------------------------

/** The 48 reference chains of tests/fixtures as looks with deterministic tool ids. */
export function referenceLooks() {
  const raw = [];
  const spy = Object.create(LS);
  spy.registerPresets = (list) => { list.forEach((p) => raw.push(p)); };
  const dir = join(ROOT, 'tests/fixtures');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.js')).sort()) {
    new Function('globalThis', readFileSync(join(dir, f), 'utf8'))({ ChimeraFX: spy });
  }
  return raw.map((def) => {
    const look = LS.look.create(def.name);
    look.strength = def.strength === undefined ? 1 : def.strength;
    const base = look.passes[0];
    (def.tools || []).forEach((t, i) => {
      if (!LS.getTool(t.type)) return;
      const tool = LS.look.createTool(t.type, t.stage, t.params);
      tool.id = 'p_' + LS.util.hashString(def.name + '#' + i).toString(36);
      if (t.enabled === false) tool.enabled = false;
      base.tools.push(tool);
    });
    base.tools = LS.look.orderedTools(base);
    return LS.look.normalize(JSON.parse(JSON.stringify(look))).look;
  });
}

let idCounter = 0;
/** A tool with a stable id (ids seed grain). */
export function tool(type, stage, params) {
  const t = LS.look.createTool(type, stage, params || {});
  t.id = 't_native_' + (++idCounter).toString(36);
  return t;
}

/**
 * A v2 look from a spec: { name, strength, passes: [{ name, opacity, blend, source, tools }],
 * top: [tools] }. Built-in LUT references get their baked copies, as Export look… writes them.
 */
export function makeLook(spec) {
  const look = LS.look.create(spec.name);
  look.strength = spec.strength === undefined ? 1 : spec.strength;
  look.passes = spec.passes.map((p, i) => ({
    id: 'pass_' + i, name: p.name || 'Pass ' + (i + 1), enabled: true,
    opacity: p.opacity === undefined ? 1 : p.opacity, blend: p.blend || 'normal', source: p.source || 'original',
    tools: p.tools
  }));
  look.top = { tools: (spec.top || []).map((t) => ({ ...t, stage: 'top' })) };
  const n = LS.look.normalize(JSON.parse(JSON.stringify(look)));
  if (n.warnings.length) throw new Error(spec.name + ': ' + n.warnings.join('; '));
  return exportable(n.look);
}

/** The look as the Studio's Export look… writes it (built-in LUTs carry baked copies). */
export function exportable(look) {
  const copy = JSON.parse(JSON.stringify(look));
  for (const p of copy.passes) for (const t of p.tools) if (t.type === 'lut') t.params.lut = LS.lutLibrary.portable(t.params.lut);
  for (const t of copy.top.tools) if (t.type === 'lut') t.params.lut = LS.lutLibrary.portable(t.params.lut);
  return copy;
}

// --- running cfx-render -----------------------------------------------------------------------

export function cliBuilt() { return existsSync(CLI); }

/** Runs cfx-render on a batch of jobs; returns one report per job (parsed JSON lines). */
export function runBatch(jobsPath) {
  let out;
  try {
    out = execFileSync(CLI, ['--batch', jobsPath], { encoding: 'utf8', maxBuffer: 64 << 20 });
  } catch (e) {
    out = e.stdout || '';
    if (!out) throw e;
  }
  return out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
