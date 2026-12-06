#!/usr/bin/env node
/*
 * ChimeraFX effect helper for EffectCraft.
 *
 * EffectCraft (github.com/storytold/effectcraft, v0.26.0+) runs "external effect helpers":
 * programs named effectcraft-helper-<name> in a helpers/ folder that it starts with the single
 * argument --effectcraft-helper and talks to over JSON lines (protocol version 1, see
 * docs/EFFECTCRAFT.md). This file is that program for ChimeraFX: it runs the unchanged
 * ChimeraFX engine (chimerafx-engine.js, a classic script) in Node and offers
 *   - "ChimeraFX Look"            a whole look (.cfxlook JSON, pasted or from a file) + Strength
 *   - "ChimeraFX · <Tool name>"   one effect for every engine tool except Curves and LUT (their
 *                                 controls have no EffectCraft equivalent), with an Opacity
 *                                 slider, so several passes can be stacked at different strengths.
 *
 * Protocol facts this file relies on (checked against crates/helper-host and
 * crates/effects/src/plugin.rs of EffectCraft at HEAD and at the v0.26.0 tag):
 *   - Requests arrive one JSON object per line on stdin; every reply is one line on stdout
 *     that starts with "@ec-helper ". Anything else on stdout is ignored by EffectCraft, so
 *     console output is sent to stderr here anyway.
 *   - hello {version:1, frames:<path>} -> the helper opens the frame exchange file read/write
 *     BEFORE replying; on Unix EffectCraft unlinks it right after the reply, so the file
 *     descriptor is kept for the whole session.
 *   - A frame is width*height pixels of premultiplied RGBA float32 in native byte order,
 *     rows top to bottom, starting at byte `offset`. It is processed in place.
 *   - The pixels are in the project's working-space ENCODING: the sRGB curve in default
 *     projects (no working space, Working Gamma 2.2), a pure 2.4 power curve with Working
 *     Gamma 2.4 or a Rec. 709 / Rec. 2020 working space, linear light with Linearize Working
 *     Space or an ACES space. The protocol does not say which, so every effect has a
 *     "Working Space" popup. 8 and 16 bpc projects clamp to 0..1 after each effect; 32 bpc
 *     frames may exceed 1 (kept: the engine has headroom).
 *   - Parameters arrive flattened: slider/angle/checkbox/popup one f64 each, point two
 *     (buffer pixels), color four (RGBA 0..1); text/hidden strings come separately in `texts`.
 *   - `scale` = buffer pixels per layer pixel (preview resolution); `origin` = buffer position
 *     of layer pixel (0, 0); `layer_size` = the layer in layer pixels. Padding is in buffer
 *     pixels, at most 4096 per side.
 *
 * The ChimeraFX engine works on LS.Image: linear-light RGB (sRGB primaries) with straight
 * alpha. Frames are unpremultiplied and decoded on the way in, encoded and premultiplied on
 * the way out, all in float (no 8/16-bit round trip).
 */
import { openSync, readSync, writeSync, closeSync, readFileSync, statSync, existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import vm from 'node:vm';
import readline from 'node:readline';

export const PROTOCOL_VERSION = 1;
export const MAGIC = '@ec-helper ';
export const HELPER_ARG = '--effectcraft-helper';
export const HELPER_NAME = 'ChimeraFX';
export const CATEGORY = 'ChimeraFX';
export const LOOK_EFFECT_ID = 'chimerafx.look';
export const TOOL_EFFECT_PREFIX = 'chimerafx.tool.';
export const MAX_PIXELS = 2 ** 28;
export const MAX_PADDING = 4096;

const HERE = dirname(fileURLToPath(import.meta.url));
const IO_CHUNK = 1 << 30;

// ---------------------------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------------------------

/** Where the engine bundle is looked for: $CHIMERAFX_ENGINE, next to this file, ../dist/. */
export function engineCandidates() {
  return [process.env.CHIMERAFX_ENGINE, join(HERE, 'chimerafx-engine.js'), join(HERE, '..', 'dist', 'chimerafx-engine.js')].filter(Boolean);
}

/** Loads dist/chimerafx-engine.js (a classic script) into this process; returns the ChimeraFX namespace. */
export function loadEngine(path) {
  const ns = globalThis.ChimeraFX;
  if (ns && typeof ns.render === 'function' && typeof ns.listTools === 'function') return ns;
  const tried = path ? [path] : engineCandidates();
  for (const p of tried) {
    if (!existsSync(p)) continue;
    vm.runInThisContext(readFileSync(p, 'utf8'), { filename: p });
    if (globalThis.ChimeraFX && typeof globalThis.ChimeraFX.render === 'function') return globalThis.ChimeraFX;
    throw new Error(`${p} is not the ChimeraFX engine`);
  }
  throw new Error('the ChimeraFX engine (chimerafx-engine.js) was not found; looked in: ' + tried.join(', '));
}

// ---------------------------------------------------------------------------------------------
// Working-space encodings
// ---------------------------------------------------------------------------------------------

/** The "Working Space" popup, in order (the index is what EffectCraft stores). */
export const SPACES = [
  { id: 'srgb', label: 'sRGB (default projects)' },
  { id: 'gamma24', label: 'Gamma 2.4 (Rec. 709, Rec. 2020)' },
  { id: 'linear', label: 'Linear (Linearize Working Space, ACES)' },
];

/**
 * { decode(encoded) -> linear, encode(linear) -> encoded } for a working space. Values above 1
 * keep their headroom; negative and non-finite values become 0 (the engine expects >= 0).
 */
export function transfer(space, LS) {
  const C = LS.color;
  const ok = (v) => v > 0 && v < Infinity;
  if (space === 'linear') return { decode: (v) => (ok(v) ? v : 0), encode: (v) => (ok(v) ? v : 0) };
  if (space === 'gamma24') {
    return { decode: (v) => (ok(v) ? Math.pow(v, 2.4) : 0), encode: (v) => (ok(v) ? Math.pow(v, 1 / 2.4) : 0) };
  }
  return { decode: (v) => (ok(v) ? C.srgbToLinear(v) : 0), encode: (v) => (ok(v) ? C.linearToSrgb(v) : 0) };
}

// ---------------------------------------------------------------------------------------------
// Effects and parameters
// ---------------------------------------------------------------------------------------------

/**
 * Tools whose light travels away from where it starts. With "Spill Past Layer Edges" on they
 * ask for padding and may light up transparent pixels. reach(params, unit) = how far the
 * visible light goes, in buffer pixels (unit = half the layer diagonal in buffer pixels).
 * Glow and diffusion blur with sigma = size * unit (3 sigma ~ 1 %); halation's wide blur is
 * 3.5x its sigma; star and streak arms decay exponentially over 0.33 / 0.3 x length * unit
 * (1 % after ~1.5 x length * unit).
 */
export const SPREAD_TOOLS = {
  glow: (p, unit) => (p.intensity > 0 ? 3 * p.size * unit : 0),
  diffusion: (p, unit) => (p.strength > 0 ? 3 * p.size * unit : 0),
  halation: (p, unit) => (p.intensity > 0 ? 3 * 3.5 * Math.max(0.5, p.size * unit) : 0),
  starFilter: (p, unit) => (p.intensity > 0 ? 1.6 * p.length * unit : 0),
  shutterStreak: (p, unit) => (p.intensity > 0 ? 1.6 * p.length * unit : 0),
};

/**
 * Effect Controls a tool effect keeps from the build that published it, in place of params the
 * tool has replaced since. EffectCraft saves a project's values by parameter id and sends a
 * helper only the ids its manifest lists (docs/EFFECTCRAFT.md, "Identifiers"), so a replaced
 * param must stay: the effect keeps the old one, in the same place, and the tool's upgrade(raw)
 * turns it into the current params when the helper normalizes them. Per tool type: `replaces`,
 * the tool's params left out of the effect; `params`, the old param specs, as the engine had them;
 * `description`, the effect's, when the tool's own no longer fits it.
 */
export const KEPT_PARAMS = {
  // Balance (0.2.6, 0.2.7) became Red, Green and Blue in 0.2.8; those take a look (ChimeraFX Look).
  chromaticAberration: {
    replaces: ['red', 'green', 'blue'],
    params: [{ key: 'balance', label: 'Balance', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent',
      hint: 'Negative: red/cyan fringes. Positive: blue/yellow fringes. 0: both.' }],
    description: 'Lateral color fringing: red and blue images are scaled slightly differently, so edges toward the corners ' +
      'pick up colored fringes. To set red, green and blue apart, make the look in ChimeraFX Studio and apply it with ChimeraFX Look.',
  },
};

const round6 = (x) => Math.round(x * 1e6) / 1e6;
const fin = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : d);

function nameOf(spec) { return String(spec.label || spec.key); }

/**
 * A parameter descriptor: { id, width (f64 slots in `flat`), text (true: one `texts` slot),
 * manifest (EffectCraft API 2 param JSON), apply(state, slots, text, geom) }.
 * apply() writes engine values into state.params (tool params) or state.opts (helper options).
 */
function sliderParam(id, name, min, max, def, decimals, apply, extra) {
  // Never "integer": the engine takes any value in range, and keyframed values stay smooth.
  const m = { id, name, type: 'slider', default: def, min, max, decimals };
  return { id, width: 1, manifest: Object.assign(m, extra || {}), apply };
}

function mapNumber(spec) {
  if (!Number.isFinite(spec.min) || !Number.isFinite(spec.max) || spec.min > spec.max) return null;
  const f = spec.display === 'percent' ? 100 : 1;
  const min = round6(spec.min * f), max = round6(spec.max * f);
  const def = Math.min(max, Math.max(min, round6(fin(spec.default, spec.min) * f)));
  const step = (spec.step > 0 ? spec.step : 0.01) * f;
  const decimals = step >= 0.999 ? 0 : step >= 0.0999 ? 1 : step >= 0.00999 ? 2 : 3;
  const unit = f === 100 ? '%' : spec.unit === 'x' ? '×' : spec.unit;
  const key = spec.key;
  return [sliderParam(key, nameOf(spec) + (unit ? ` (${unit})` : ''), min, max, def, decimals,
    (st, v) => { st.params[key] = fin(v[0], def) / f; }, spec.advanced ? { group: 'Advanced' } : null)];
}

function mapBool(spec) {
  const key = spec.key;
  return [{ id: key, width: 1, manifest: { id: key, name: nameOf(spec), type: 'checkbox', default: !!spec.default },
    apply: (st, v) => { st.params[key] = v[0] >= 0.5; } }];
}

function mapChoice(spec) {
  const options = Array.isArray(spec.options) ? spec.options : [];
  if (!options.length) return null;
  const key = spec.key;
  let def = options.findIndex((o) => o.value === spec.default);
  if (def < 0) def = 0;
  const labels = options.map((o) => String(o.label !== undefined && o.label !== '' ? o.label : o.value));
  return [{ id: key, width: 1, manifest: { id: key, name: nameOf(spec), type: 'popup', options: labels, default: def },
    apply: (st, v) => {
      const i = Math.round(fin(v[0], def));
      st.params[key] = options[i >= 0 && i < options.length ? i : def].value;
    } }];
}

function mapColor(spec, LS) {
  const key = spec.key;
  const d = LS.color.hexToRgb(spec.default || '#808080').map(round6);
  return [{ id: key, width: 4, manifest: { id: key, name: nameOf(spec), type: 'color', default: [d[0], d[1], d[2], 1] },
    apply: (st, v) => { st.params[key] = LS.color.rgbToHex(fin(v[0], d[0]), fin(v[1], d[1]), fin(v[2], d[2])); } }];
}

function mapPoint(spec) {
  const key = spec.key;
  const dx = round6(fin(spec.default && spec.default.x, 0.5)), dy = round6(fin(spec.default && spec.default.y, 0.5));
  return [{ id: key, width: 2, manifest: { id: key, name: nameOf(spec), type: 'point', default: [dx, dy] },
    apply: (st, v, t, g) => {
      // Buffer pixels -> 0..1 across the frame the engine renders.
      st.params[key] = { x: (fin(v[0], g.px + dx * g.pw) - g.px) / g.pw, y: (fin(v[1], g.py + dy * g.ph) - g.py) / g.ph };
    } }];
}

/** A color wheel becomes a hue dial (HSV degrees) and an amount slider. */
function mapWheel(spec) {
  const key = spec.key, label = nameOf(spec);
  const da = round6(fin(spec.default && spec.default.angle, 0)), dm = round6(fin(spec.default && spec.default.amount, 0) * 100);
  const wheel = (st) => (st.params[key] = st.params[key] || { angle: da, amount: dm / 100 });
  return [
    { id: key + '_hue', width: 1, manifest: { id: key + '_hue', name: label + ' Hue', type: 'angle', default: da },
      apply: (st, v) => { wheel(st).angle = fin(v[0], da); } },
    sliderParam(key + '_amount', label + ' Amount (%)', 0, 100, Math.min(100, Math.max(0, dm)), 0,
      (st, v) => { wheel(st).amount = fin(v[0], dm) / 100; }),
  ];
}

const MAPPERS = { number: mapNumber, bool: mapBool, choice: mapChoice, color: mapColor, point: mapPoint, wheel: mapWheel };

function strengthParam(id, name) {
  return sliderParam(id, name + ' (%)', 0, 100, 100, 1, (st, v) => { st.opts.strength = Math.min(1, Math.max(0, fin(v[0], 100) / 100)); });
}
function spaceParam() {
  return { id: 'cfx_space', width: 1,
    manifest: { id: 'cfx_space', name: 'Working Space', type: 'popup', options: SPACES.map((s) => s.label), default: 0, group: 'Advanced' },
    apply: (st, v) => { const i = Math.round(fin(v[0], 0)); st.opts.space = (SPACES[i] || SPACES[0]).id; } };
}
/**
 * Animate Grain, and Grain Seed: another grain pattern. EffectCraft's layer cache keys a layer
 * on its parameter values, not on time, so a still layer renders once: an expression such as
 * `time * 1000` on Grain Seed makes every frame different there.
 */
function grainParams() {
  return [
    { id: 'cfx_grain', width: 1, manifest: { id: 'cfx_grain', name: 'Animate Grain', type: 'checkbox', default: true },
      apply: (st, v) => { st.opts.animateGrain = v[0] >= 0.5; } },
    sliderParam('cfx_seed', 'Grain Seed', 0, 1e9, 0, 0, (st, v) => { st.opts.seed = Math.round(Math.abs(fin(v[0], 0))); }, { sliderMax: 1000 }),
  ];
}
function spillParam() {
  return { id: 'cfx_spill', width: 1, manifest: { id: 'cfx_spill', name: 'Spill Past Layer Edges', type: 'checkbox', default: false },
    apply: (st, v) => { st.opts.spill = v[0] >= 0.5; } };
}
function textParam(id, name) {
  return { id, width: 0, text: true, manifest: { id, name, type: 'text', default: '' },
    apply: (st, v, t) => { st.opts[id] = typeof t === 'string' ? t : ''; } };
}

/**
 * Whether a tool can change the image with only its mapped params (e.g. the LUT tool can't:
 * its .cube payload has no Effect Controls equivalent, so it is not offered).
 */
function canAct(LS, def, mapped) {
  if (typeof def.isIdentity !== 'function') return true;
  const base = LS.params.defaults(def);
  const idle = (over) => { try { return !!def.isIdentity(LS.params.normalize(def, Object.assign({}, base, over))); } catch (e) { return false; } };
  if (!idle({})) return true;
  for (const spec of def.params) {
    if (!mapped.has(spec.key)) continue;
    const tries = spec.type === 'number' ? [spec.min, spec.max, (spec.min + spec.max) / 2]
      : spec.type === 'bool' ? [!spec.default]
      : spec.type === 'choice' ? (spec.options || []).map((o) => o.value)
      : spec.type === 'color' ? ['#000000', '#ffffff', '#ff0000']
      : spec.type === 'wheel' ? [{ angle: 0, amount: 1 }, { angle: 180, amount: 0.5 }]
      : spec.type === 'point' ? [{ x: 0, y: 0 }, { x: 1, y: 1 }] : [];
    for (const v of tries) if (!idle({ [spec.key]: v })) return true;
  }
  return false;
}

function finishEffect(fx) {
  let width = 0, texts = 0;
  for (const p of fx.params) { p.slot = width; width += p.width; if (p.text) p.textSlot = texts++; }
  fx.flatLength = width;
  fx.textCount = texts;
  fx.manifest.params = fx.params.map((p) => p.manifest);
  return fx;
}

function lookEffect(LS) {
  return finishEffect({
    kind: 'look',
    padding: false,
    params: [
      textParam('cfx_file', 'Look File'),
      textParam('cfx_look', 'Look JSON'),
      strengthParam('cfx_strength', 'Strength'),
      ...grainParams(),
      spaceParam(),
    ],
    manifest: {
      api: 2, id: LOOK_EFFECT_ID, name: 'ChimeraFX Look', category: CATEGORY, version: String(LS.VERSION || ''), author: 'ChimeraFX',
      description: 'Applies a whole ChimeraFX look (a .cfxlook file from ChimeraFX Studio: set Look File to its path, or paste its JSON into Look JSON). Strength blends the finished look over the layer like layer opacity, on top of the look\'s own strength.',
    },
  });
}

/** A tool's param specs as its effect offers them: KEPT_PARAMS in place of the params they stand for. */
function effectSpecs(def) {
  const kept = KEPT_PARAMS[def.type];
  if (!kept) return def.params;
  const out = [];
  let placed = false;
  for (const spec of def.params) {
    if (!kept.replaces.includes(spec.key)) out.push(spec);
    else if (!placed) { out.push(...kept.params); placed = true; }
  }
  return out;
}

function toolEffect(LS, def) {
  const params = [], mapped = new Set(), seen = new Set(['cfx_opacity', 'cfx_space', 'cfx_spill', 'cfx_grain', 'cfx_seed']);
  for (const spec of effectSpecs(def)) {
    const map = MAPPERS[spec.type];
    const ps = map ? map(spec, LS) : null;
    if (!ps || ps.some((p) => !/^[A-Za-z0-9_]+$/.test(p.id) || seen.has(p.id))) continue;
    ps.forEach((p) => { seen.add(p.id); params.push(p); });
    mapped.add(spec.key);
  }
  if (!mapped.size || !canAct(LS, def, mapped)) return null;
  params.push(strengthParam('cfx_opacity', 'Opacity'));
  const spread = SPREAD_TOOLS[def.type] || null;
  if (spread) params.push(spillParam());
  if (def.type === 'grain') params.push(...grainParams());
  params.push(spaceParam());
  const about = (KEPT_PARAMS[def.type] && KEPT_PARAMS[def.type].description) || def.description;
  return finishEffect({
    kind: 'tool', tool: def.type, spread, padding: !!spread, params,
    manifest: {
      api: 2, id: TOOL_EFFECT_PREFIX + def.type, name: 'ChimeraFX · ' + def.name, category: CATEGORY,
      version: String(LS.VERSION || ''), author: 'ChimeraFX',
      description: (about ? about + ' ' : '') + 'Opacity blends it over its input like a layer, so several passes can be stacked.',
    },
  });
}

/** Every effect this helper offers: the look effect first, then one per mappable engine tool. */
export function buildCatalog(LS) {
  const out = [lookEffect(LS)];
  for (const def of LS.listTools()) {
    const fx = toolEffect(LS, def);
    if (fx) out.push(fx);
  }
  return out;
}

/** The `describe` reply. */
export function describeReply(catalog) {
  return { op: 'effects', effects: catalog.map((fx) => ({ manifest: fx.manifest, padding: fx.padding })), errors: [] };
}

/**
 * Turns a request's flat / texts values into { params (tool params), opts (helper options) }.
 * geom = { px, py, pw, ph }: the frame the engine sees, in buffer pixels (for points).
 */
export function decodeParams(fx, flat, texts, geom) {
  const st = { params: {}, opts: { strength: 1, space: 'srgb', animateGrain: true, seed: 0, spill: false } };
  const f = Array.isArray(flat) ? flat : [], t = Array.isArray(texts) ? texts : [];
  const g = geom || { px: 0, py: 0, pw: 1, ph: 1 };
  for (const p of fx.params) {
    const slots = [];
    for (let k = 0; k < p.width; k++) slots.push(typeof f[p.slot + k] === 'number' ? f[p.slot + k] : NaN);
    p.apply(st, slots, p.text ? t[p.textSlot] : undefined, g);
  }
  return st;
}

// ---------------------------------------------------------------------------------------------
// Looks
// ---------------------------------------------------------------------------------------------

const LOOK_EXTS = (LS) => [LS.look.FILE_EXT].concat(LS.look.LEGACY_FILE_EXTS || []);

function expandHome(p) {
  return p === '~' ? homedir() : (p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
}

/** What My Looks › Export all looks… writes (.cfxlooks, ui/src/80-presets.js): several looks in one file. */
export const LOOK_PACK_FORMAT = 'chimerafx.lookpack';

/** Titles of the built-in LUTs a look uses that this build can't render (no recipe here, no baked copy). */
function missingLuts(LS, look) {
  const L = LS.lutLibrary, out = [];
  if (!L || typeof L.describe !== 'function') return out;
  for (const t of LS.look.allTools(look)) {
    const def = LS.getTool(t.type);
    for (const spec of (def && def.params) || []) {
      if (spec.type !== 'lut') continue;
      const d = L.describe(t.params ? t.params[spec.key] : null);
      if (d.state === 'missing' && !out.includes(d.title)) out.push(d.title);
    }
  }
  return out;
}

/**
 * Parses look JSON (any version normalize() accepts); throws a message meant for the user.
 * `name` is the file's name when the look comes from a file. The warnings are logged once per
 * look, when it is parsed: what normalize() reports, a look from a newer format (rendered with
 * what this build reads) and built-in LUTs this build doesn't have.
 */
export function parseLook(LS, text, source, name) {
  let src;
  try { src = JSON.parse(String(text).replace(/^﻿/, '')); } catch (e) {
    throw new Error(`${source} is not valid look JSON (${e.message})`);
  }
  const what = name ? `“${name}”` : source;
  const obj = src && typeof src === 'object' && !Array.isArray(src) ? src : null;
  if (obj && obj.format === LOOK_PACK_FORMAT) {
    throw new Error(`${what} is a look pack (.cfxlooks): export a single look from My Looks (card › Export look…) or with Look › Export look….`);
  }
  // Only a file that names a ChimeraFX look format can come from a newer ChimeraFX; other JSON
  // with a version field is not a look at all.
  const newer = obj && obj.format && LS.look.isKnownFormat(obj.format) && typeof obj.version === 'number' && obj.version > LS.look.VERSION ? obj.version : 0;
  const update = `${what} was made with a newer ChimeraFX (format ${newer}): update the ChimeraFX helper`;
  if (!obj || !(Array.isArray(obj.tools) || Array.isArray(obj.passes))) {
    throw new Error(newer ? update : `${source} is not a ChimeraFX look (it has no tools)`);
  }
  if (!LS.look.isKnownFormat(obj.format)) throw new Error(`${source} has an unknown format "${obj.format}"`);
  const r = LS.look.normalize(obj);
  const warnings = (r.warnings || []).slice();
  if (newer) {
    // Render what this build reads; a look it can read nothing of needs a newer helper.
    if (!LS.look.allTools(r.look).length) throw new Error(update);
    warnings.unshift(`${what} was made with a newer ChimeraFX (format ${newer}): some settings may be missing`);
  }
  for (const title of missingLuts(LS, r.look)) warnings.push(`LUT “${title}” is not in this ChimeraFX build`);
  return { look: r.look, warnings };
}

/** Small cache of parsed looks (pasted JSON or files), so frames don't re-parse megabytes. */
class LookCache {
  constructor(max) { this.max = max || 8; this.map = new Map(); }
  get(key, make) {
    if (this.map.has(key)) { const v = this.map.get(key); this.map.delete(key); this.map.set(key, v); return v; }
    const v = make();
    this.map.set(key, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return v;
  }
}

/** The look a "ChimeraFX Look" effect asks for, or null when none is set. */
export function resolveLook(LS, opts, cache, log) {
  let text = String(opts.cfx_look || '').trim();
  let file = String(opts.cfx_file || '').trim();
  // A path typed into the JSON field is read as a file.
  if (text && text[0] !== '{' && (LOOK_EXTS(LS).some((e) => text.toLowerCase().endsWith(e)) || isAbsolute(expandHome(text)))) { file = text; text = ''; }
  const c = cache || new LookCache(1);
  if (text) return c.get('json:' + text, () => warn(parseLook(LS, text, 'Look JSON'), log)).look;
  if (!file) return null;
  const given = expandHome(file.replace(/^["']|["']$/g, ''));
  // EffectCraft's working folder is not the project's: a relative path would be a guess.
  if (!isAbsolute(given)) throw new Error(`Look File needs a full path (/... or ~/...), not "${file}"`);
  let path = resolve(given);
  // A path dragged into a terminal has its spaces escaped ("My\ Looks").
  if (!existsSync(path) && /\\ /.test(path)) path = path.replace(/\\ /g, ' ');
  let st;
  try { st = statSync(path); } catch (e) { throw new Error(`Look File not found: ${path}`); }
  if (!st.isFile()) throw new Error(`Look File is not a file: ${path}`);
  return c.get(`file:${path}:${st.mtimeMs}:${st.size}`, () => warn(parseLook(LS, readFileSync(path, 'utf8'), 'Look File', basename(path)), log)).look;
}

function warn(r, log) {
  if (log && r.warnings.length) log('look: ' + r.warnings.join('; '));
  return r;
}

/** The tools of a look, whatever its version (v1: look.tools; v2: look.passes[].tools and look.top.tools). */
function mapTools(look, fn) {
  const out = Object.assign({}, look);
  if (Array.isArray(look.tools)) out.tools = look.tools.map(fn);
  if (Array.isArray(look.passes)) out.passes = look.passes.map((p) => Object.assign({}, p, { tools: (p.tools || []).map(fn) }));
  if (look.top && Array.isArray(look.top.tools)) out.top = Object.assign({}, look.top, { tools: look.top.tools.map(fn) });
  return out;
}

/**
 * The suffix that re-seeds grain: per frame and applied effect with Animate Grain, plus the
 * Grain Seed. Empty when neither is used (grain then matches the Studio's).
 */
export function grainTag(opts, frame, instance) {
  return (opts.animateGrain ? '#f' + frame + '@' + instance : '') + (opts.seed ? '#s' + opts.seed : '');
}

/** Appends `tag` to the id of every grain tool (grain is seeded from the tool id). */
export function reseedGrain(look, tag) {
  if (!tag) return look;
  return mapTools(look, (t) => (t && t.type === 'grain' ? Object.assign({}, t, { id: (t.id || 'grain') + tag }) : t));
}

export function frameIndex(time, fps) {
  const rate = fps > 0 && fps < 1e4 ? fps : 30;
  return Math.round(fin(time, 0) * rate);
}

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

/**
 * The layer's frame inside the buffer: { x0, y0, x1, y1 (buffer pixels, clamped), full (the
 * buffer is the frame), unit (half the layer diagonal in buffer pixels) }.
 */
export function frameRect(W, H, origin, scale, layerSize) {
  const s = scale > 0 ? scale : 1;
  const lw = layerSize && layerSize[0] > 0 ? layerSize[0] * s : W;
  const lh = layerSize && layerSize[1] > 0 ? layerSize[1] * s : H;
  const ox = fin(origin && origin[0], 0), oy = fin(origin && origin[1], 0);
  const cl = (v, hi) => Math.min(hi, Math.max(0, v));
  let x0 = cl(Math.round(ox), W), y0 = cl(Math.round(oy), H), x1 = cl(Math.round(ox + lw), W), y1 = cl(Math.round(oy + lh), H);
  if (x1 - x0 < 1 || y1 - y0 < 1) { x0 = 0; y0 = 0; x1 = W; y1 = H; }
  return { x0, y0, x1, y1, full: x0 === 0 && y0 === 0 && x1 === W && y1 === H, unit: 0.5 * Math.hypot(lw, lh) };
}

/** Pixels of `px` (W wide) inside rect -> LS.Image (linear, straight alpha; alpha null when opaque). */
export function toEngineImage(LS, px, W, rect, decode) {
  const w = rect.x1 - rect.x0, h = rect.y1 - rect.y0, n = w * h;
  const rgb = new Float32Array(n * 3), A = new Float32Array(n);
  let opaque = true;
  for (let y = 0; y < h; y++) {
    let i = ((rect.y0 + y) * W + rect.x0) * 4, o = y * w * 3, j = y * w;
    for (let x = 0; x < w; x++, i += 4, o += 3, j++) {
      const a0 = px[i + 3], a = a0 > 0 ? (a0 < 1 ? a0 : 1) : 0;
      A[j] = a;
      if (a !== 1) opaque = false;
      if (a > 0) { rgb[o] = decode(px[i] / a); rgb[o + 1] = decode(px[i + 1] / a); rgb[o + 2] = decode(px[i + 2] / a); }
    }
  }
  // The engine gets its own alpha plane (tools may replace it); `alpha` keeps the input's.
  return { img: new LS.Image(w, h, rgb, opaque ? null : new Float32Array(A)), alpha: A };
}

/**
 * Writes the rendered image `res` (linear, straight) into `out` (premultiplied, encoded) at rect.
 * Alpha is the engine's when it returns one (only Lens Distortion changes it), else the
 * input's. Pixels transparent before and after are left as they came (nothing to show there).
 * With `skip` (a rect), only pixels outside it are written.
 */
function composeInto(out, W, rect, res, inAlpha, encode, skip) {
  const w = rect.x1 - rect.x0, h = rect.y1 - rect.y0, rgb = res.rgb, RA = res.alpha;
  for (let y = 0; y < h; y++) {
    const by = rect.y0 + y;
    let i = (by * W + rect.x0) * 4, o = y * w * 3, j = y * w;
    for (let x = 0; x < w; x++, i += 4, o += 3, j++) {
      if (skip && by >= skip.y0 && by < skip.y1 && rect.x0 + x >= skip.x0 && rect.x0 + x < skip.x1) continue;
      const a0 = inAlpha[j];
      const a = RA ? (RA[j] > 0 ? (RA[j] < 1 ? RA[j] : 1) : 0) : a0;
      if (!(a0 > 0) && !(a > 0)) continue;
      out[i] = encode(rgb[o]) * a; out[i + 1] = encode(rgb[o + 1]) * a; out[i + 2] = encode(rgb[o + 2]) * a; out[i + 3] = a;
    }
  }
}

/**
 * Spill: the light a spread tool added (res - src, linear) also lands on the transparent part
 * of each pixel, with coverage = its brightest encoded channel, so over a background it acts
 * like a Screen of the light (and never pushes 8 bpc premultiplied colour above alpha).
 */
function composeSpill(out, src, res, inAlpha, encode) {
  const s = src.rgb, r = res.rgb, n = inAlpha.length, E = [0, 0, 0];
  for (let j = 0, i = 0, o = 0; j < n; j++, i += 4, o += 3) {
    let m = 0;
    for (let c = 0; c < 3; c++) {
      const L = r[o + c] - s[o + c];
      E[c] = L > 0 ? encode(L) : 0;
      if (E[c] > m) m = E[c];
    }
    if (m > 1) m = 1;
    const a = inAlpha[j];
    if (!(a > 0)) {
      if (m > 0) { out[i] += E[0]; out[i + 1] += E[1]; out[i + 2] += E[2]; out[i + 3] = m; }
      continue;
    }
    const k = 1 - a;
    out[i] = encode(r[o]) * a + k * E[0];
    out[i + 1] = encode(r[o + 1]) * a + k * E[1];
    out[i + 2] = encode(r[o + 2]) * a + k * E[2];
    out[i + 3] = a + k * m;
  }
}

function anyVisibleOutside(px, W, H, rect) {
  for (let y = 0; y < H; y++) {
    const inside = y >= rect.y0 && y < rect.y1;
    for (let x = 0, i = y * W * 4; x < W; x++, i += 4) {
      if (inside && x >= rect.x0 && x < rect.x1) { x = rect.x1 - 1; i = (y * W + x) * 4; continue; }
      if (px[i + 3] > 0) return true;
    }
  }
  return false;
}

function hasHeadroom(px) {
  for (let i = 0; i < px.length; i++) if ((i & 3) !== 3 && px[i] > 1) return true;
  return false;
}

/**
 * Renders a look on one frame. px: premultiplied RGBA float32 (W x H), not modified.
 * frame = { origin, scale, layerSize }, job = { look, strength (0..1), space, spill }.
 * Returns the new pixels (Float32Array, same layout).
 *  - The engine sees the layer's frame (normally the whole buffer), so sizes and positions
 *    match ChimeraFX Studio. If effects above this one grew the buffer, the frame is rendered
 *    on its own and the visible part of the margin with the whole buffer.
 *  - spill (spread tools only): the whole (padded) buffer is rendered with sizes measured on
 *    the layer, and added light may cover transparent pixels.
 *  - strength < 1 mixes the result with the input like layer opacity, in the working space.
 */
export function renderFrame(LS, px, W, H, frame, job, caches) {
  const tf = transfer(job.space, LS);
  const scale = frame.scale > 0 ? frame.scale : 1;
  const rect = frameRect(W, H, frame.origin, scale, frame.layerSize);
  const lutCache = (caches && caches.lut) || null;
  const opts = (w, h) => ({ quality: 'final', sourceWidth: w / scale, sourceHeight: h / scale, lutCache, inPlace: true, hdr: job.space === 'linear' || hasHeadroom(px) });
  const out = new Float32Array(px);
  const whole = { x0: 0, y0: 0, x1: W, y1: H };
  if (job.spill) {
    const src = toEngineImage(LS, px, W, whole, tf.decode);
    const ctx = LS.makeContext(W, H, { quality: 'final', sourceWidth: W / scale, sourceHeight: H / scale });
    ctx.unit = ctx.halfDiag = rect.unit;   // sizes follow the layer, not the padded buffer
    const res = LS.runProgram(LS.compile(job.look, ctx), src.img, { lutCache });
    composeSpill(out, src.img, res, src.alpha, tf.encode);
  } else if (rect.full) {
    const src = toEngineImage(LS, px, W, whole, tf.decode);
    const res = LS.render(src.img, job.look, opts(W, H));
    composeInto(out, W, whole, res, src.alpha, tf.encode, null);
  } else {
    if (anyVisibleOutside(px, W, H, rect)) {
      const all = toEngineImage(LS, px, W, whole, tf.decode);
      composeInto(out, W, whole, LS.render(all.img, job.look, opts(W, H)), all.alpha, tf.encode, rect);
    }
    const src = toEngineImage(LS, px, W, rect, tf.decode);
    const res = LS.render(src.img, job.look, opts(rect.x1 - rect.x0, rect.y1 - rect.y0));
    composeInto(out, W, rect, res, src.alpha, tf.encode, null);
  }
  const s = job.strength;
  if (s < 1) for (let i = 0; i < out.length; i++) out[i] = px[i] + (out[i] - px[i]) * s;
  return out;
}

/**
 * What one render request asks for: { fx, look, strength, space, spill, geom } or null when
 * the effect would leave the frame as it is (no look, strength 0, a tool at its no-op values).
 */
export function prepareJob(LS, fx, req, caches, log) {
  const ref = req.frame;
  const scale = ref.scale > 0 ? ref.scale : 1;
  const rect = frameRect(ref.width, ref.height, ref.origin, scale, req.layer_size);
  const spillGeom = { px: 0, py: 0, pw: ref.width, ph: ref.height };
  const frameGeom = { px: rect.x0, py: rect.y0, pw: rect.x1 - rect.x0, ph: rect.y1 - rect.y0 };
  const probe = decodeParams(fx, req.flat, req.texts, frameGeom);
  const spill = fx.kind === 'tool' && !!fx.spread && probe.opts.spill;
  const st = spill ? decodeParams(fx, req.flat, req.texts, spillGeom) : probe;
  const o = st.opts;
  const frame = frameIndex(req.time, req.frame_rate);
  const instance = req.instance === undefined ? 0 : String(req.instance);
  let look, strength = o.strength;
  if (fx.kind === 'look') {
    const base = resolveLook(LS, o, caches && caches.looks, log);
    if (!base) return null;
    // The look's own strength, applied the way the Studio and Photoshop encode it. With active
    // Top tools LS.render already blends the passes toward the original by it and runs Top at
    // 100%, so encodeStrength is 1 (and a look at 0 % still shows its Top tools); otherwise it
    // is the look's strength, mixed in below like layer opacity. The effect's Strength then
    // mixes the finished look, Top included, with the input.
    strength *= LS.look.encodeStrength(base);
    look = reseedGrain(base, grainTag(o, frame, instance));
    if (typeof LS.look.activeCount === 'function' && LS.look.activeCount(look) === 0) return null;
  } else {
    const def = LS.getTool(fx.tool);
    if (!def) throw new Error(`the ChimeraFX engine has no tool "${fx.tool}"`);
    const params = LS.params.normalize(def, st.params);
    if (def.isIdentity && def.isIdentity(params)) return null;
    const id = 'chimerafx.' + fx.tool + (fx.tool === 'grain' ? grainTag(o, frame, instance) : '');
    look = { tools: [{ id, type: fx.tool, stage: def.defaultStage, enabled: true, params }] };
  }
  if (!(strength > 0)) return null;
  return { fx, look, strength: Math.min(1, strength), space: o.space, spill };
}

/** Transparent pixels a spread tool wants on each side (0 unless Spill Past Layer Edges is on). */
export function paddingFor(LS, fx, req) {
  if (fx.kind !== 'tool' || !fx.spread) return 0;
  const st = decodeParams(fx, req.flat, req.texts, null);
  if (!st.opts.spill || !(st.opts.strength > 0)) return 0;
  const def = LS.getTool(fx.tool);
  const params = LS.params.normalize(def, st.params);
  const s = req.scale > 0 ? req.scale : 1;
  const ls = Array.isArray(req.layer_size) ? req.layer_size : [0, 0];
  const unit = 0.5 * Math.hypot(fin(ls[0], 0) * s, fin(ls[1], 0) * s);
  const reach = fx.spread(params, unit);
  return reach > 0 ? Math.min(MAX_PADDING, Math.ceil(reach)) : 0;
}

// ---------------------------------------------------------------------------------------------
// Frame exchange file
// ---------------------------------------------------------------------------------------------

export function checkImageRef(ref) {
  if (!ref || typeof ref !== 'object') throw new Error('the request has no frame');
  const { offset, width, height } = ref;
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) throw new Error(`bad frame size ${width}x${height}`);
  if (width * height > MAX_PIXELS) throw new Error(`frame ${width}x${height} is too large`);
  if (!(Number.isInteger(offset) && offset >= 0)) throw new Error(`bad frame offset ${offset}`);
}

export class Exchange {
  constructor(path) { this.path = path; this.fd = openSync(path, 'r+'); }
  read(ref) {
    const px = new Float32Array(ref.width * ref.height * 4);
    const buf = Buffer.from(px.buffer, px.byteOffset, px.byteLength);
    for (let done = 0; done < buf.length;) {
      const n = readSync(this.fd, buf, done, Math.min(buf.length - done, IO_CHUNK), ref.offset + done);
      if (n <= 0) throw new Error('frame exchange: the file ends inside the frame');
      done += n;
    }
    return px;
  }
  write(ref, px) {
    const buf = Buffer.from(px.buffer, px.byteOffset, px.byteLength);
    for (let done = 0; done < buf.length;) done += writeSync(this.fd, buf, done, Math.min(buf.length - done, IO_CHUNK), ref.offset + done);
  }
  close() { try { closeSync(this.fd); } catch (e) { /* already closed */ } }
}

// ---------------------------------------------------------------------------------------------
// Protocol
// ---------------------------------------------------------------------------------------------

/**
 * One helper session. handle(request) answers one request through send(reply); requests are
 * served one at a time, in order. Never throws: failures become {op:"error"} replies.
 */
export class HelperSession {
  constructor({ LS, engineError, send, log, exit }) {
    this.LS = LS || null;
    this.engineError = engineError || null;
    this.send = send;
    this.log = log || (() => {});
    this.exit = exit || (() => {});
    this.exchange = null;
    this.closed = false;
    this.caches = LS ? { lut: new LS.LRU(48), looks: new LookCache(8) } : null;
    this.catalog = null;
    this.byId = new Map();
    if (LS) {
      this.catalog = buildCatalog(LS);
      for (const fx of this.catalog) this.byId.set(fx.manifest.id, fx);
    }
  }

  error(message) { this.send({ op: 'error', message: String(message) }); }

  handleLine(line) {
    const text = String(line).trim();
    if (!text || this.closed) return;
    let req;
    try { req = JSON.parse(text); } catch (e) { return this.error('bad request: ' + e.message); }
    this.handle(req);
  }

  handle(req) {
    const op = req && typeof req === 'object' ? req.op : undefined;
    try {
      switch (op) {
        case 'hello': return this.hello(req);
        case 'describe':
          if (!this.LS) return this.error('ChimeraFX can\'t start: ' + this.engineError);
          return this.send(describeReply(this.catalog));
        case 'load': return this.error('the ChimeraFX helper does not load files: use the ChimeraFX Look effect\'s Look File');
        case 'padding': return this.padding(req);
        case 'render': return this.render(req);
        case 'destroy': return undefined;   // nothing is kept per instance
        case 'ping': return this.send({ op: 'pong' });
        case 'shutdown': return this.close();
        case 'image': case 'params': return this.error('no callback is waiting for an answer');
        default: return this.error(`unknown request "${op}"`);
      }
    } catch (e) {
      this.log(`${op} failed: ${e && e.stack || e}`);
      return this.error(e && e.message ? e.message : String(e));
    }
  }

  hello(req) {
    if (req.version !== PROTOCOL_VERSION) return this.error(`this helper speaks protocol ${PROTOCOL_VERSION}, not ${req.version}`);
    if (!this.LS) return this.error('ChimeraFX can\'t start: ' + this.engineError);
    let ex;
    try { ex = new Exchange(String(req.frames)); } catch (e) { return this.error(`can't open the frame exchange file: ${e.message}`); }
    if (this.exchange) this.exchange.close();
    this.exchange = ex;
    return this.send({ op: 'hello', version: PROTOCOL_VERSION, name: HELPER_NAME, helper_version: String(this.LS.VERSION || ''), loads: [] });
  }

  effect(id) {
    if (!this.LS) throw new Error('ChimeraFX can\'t start: ' + this.engineError);
    const fx = this.byId.get(id);
    if (!fx) throw new Error(`unknown effect "${id}"`);
    return fx;
  }

  padding(req) {
    const fx = this.effect(req.effect);
    return this.send({ op: 'padding', pixels: paddingFor(this.LS, fx, req) });
  }

  render(req) {
    const fx = this.effect(req.effect);
    checkImageRef(req.frame);
    if (!this.exchange) throw new Error('no frame exchange file (hello first)');
    const job = prepareJob(this.LS, fx, req, this.caches, this.log);
    if (job) {
      const t0 = Date.now(), ref = req.frame;
      const px = this.exchange.read(ref);
      const out = renderFrame(this.LS, px, ref.width, ref.height, { origin: ref.origin, scale: ref.scale, layerSize: req.layer_size }, job, this.caches);
      this.exchange.write(ref, out);
      if (process.env.CHIMERAFX_HELPER_DEBUG) this.log(`${req.effect} ${ref.width}x${ref.height} t=${req.time}: ${Date.now() - t0} ms`);
    }
    return this.send({ op: 'done' });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.exchange) this.exchange.close();
    this.exchange = null;
    this.exit(0);
  }
}

/** Serves EffectCraft on stdin / stdout until `shutdown` or until stdin closes. */
export function serve() {
  // Only protocol lines go to stdout.
  const log = (...a) => process.stderr.write('[ChimeraFX] ' + a.join(' ') + '\n');
  console.log = console.info = console.debug = (...a) => log(...a.map(String));
  let LS = null, engineError = null;
  try { LS = loadEngine(); LS.log = (...a) => log(...a.map(String)); } catch (e) { engineError = e.message; log(e.message); }
  process.stdout.on('error', () => process.exit(0));   // EffectCraft went away
  const send = (reply) => process.stdout.write(MAGIC + JSON.stringify(reply) + '\n');
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  // Stop reading and let Node exit once stdout is flushed (process.exit could drop a reply
  // still queued on the pipe); the unref'd timer only fires if something else holds on.
  const exit = (code) => {
    process.exitCode = code;
    rl.close();
    process.stdin.destroy();
    setTimeout(() => process.exit(code), 2000).unref();
  };
  const session = new HelperSession({ LS, engineError, send, log, exit });
  rl.on('line', (line) => session.handleLine(line));
  rl.on('close', () => session.close());
}

const HELP = `ChimeraFX effect helper for EffectCraft.

EffectCraft starts this program itself (with ${HELPER_ARG}). To install it, run
"npm run effectcraft" in the ChimeraFX project and follow the steps it prints
(see docs/EFFECTCRAFT.md).

  --list      list the effects and their parameters
  --version   print the version
`;

function main(argv) {
  if (argv.includes(HELPER_ARG)) return serve();
  if (argv.includes('--version')) { process.stdout.write(String(loadEngine().VERSION || '') + '\n'); return undefined; }
  if (argv.includes('--list')) {
    process.stdout.on('error', () => process.exit(0));   // e.g. piped into head
    for (const fx of buildCatalog(loadEngine())) {
      process.stdout.write(`${fx.manifest.id}  ${fx.manifest.name}${fx.padding ? '  [padding]' : ''}\n`);
      for (const p of fx.manifest.params) process.stdout.write(`    ${p.id}: ${p.type}  "${p.name}"\n`);
    }
    return undefined;
  }
  process.stderr.write(HELP);
  process.exitCode = 64;
  return undefined;
}

function isMain() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch (e) { return false; }
}

if (isMain()) main(process.argv.slice(2));
