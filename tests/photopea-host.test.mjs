// ChimeraFX Studio as a Photopea plugin (ui/src/10-host.js, kind 'photopea'; docs/PHOTOPEA.md).
// Headless: the built Studio (dist/builder) runs in a vm whose window.parent is a fake
// Photopea (tests/_photopea-fake.mjs) that runs every script the Studio sends as real
// JavaScript against a small document model, and answers the way photopea.com does:
// app.echoToOE strings and saveToOE files in order, then 'done', broadcast to every plugin.
// Covered: detection, the init sequence (handshake, layer read through a temporary
// document, PNG decode), apply (render, PNG, insert, name, opacity, clip, stacking),
// one request at a time, nonce filtering of other plugins' replies, name quoting,
// failures, cancel, the PNG codec and storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { FakePhotopea, buildPng, decodeSimplePng, lintScript, makeLayer } from './_photopea-fake.mjs';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { normalizeBase, pluginEntry, photopeaUrl, writeWebFolder, DEFAULT_SIZE } from '../scripts/photopea.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const plain = (v) => JSON.parse(JSON.stringify(v)); // copy out of the vm realm

/**
 * The built Studio in a vm. `document` throws on access (nothing in the bridge may need the
 * DOM); window.parent is the fake Photopea unless `framed` is false or `parent` is given.
 */
function studio({ search = '?host=photopea', ancestorOrigins, framed = true, parent, referrer, noise = false, placeDelayMs = 25, storage, dom, globals } = {}) {
  for (const f of ['chimerafx-engine.js', 'chimerafx-ui.js']) assert.ok(existsSync(join(BUILDER, f)), 'dist/builder/' + f + ' is missing (run: node scripts/build.mjs)');
  const domAccess = [];
  const listeners = [];
  const timers = new Set();
  const env = { booted: false };
  // `dom` (fitDom below) replaces the document for the panel-fit test.
  const document = dom || new Proxy({}, {
    get(t, key) {
      if (typeof key === 'symbol') return undefined;
      if (key === 'readyState') return 'loading';
      if (key === 'addEventListener') return () => {};
      if (key === 'referrer' && env.booted && referrer !== undefined) return referrer;
      domAccess.push('document.' + String(key));
      throw new Error('DOM access: document.' + String(key));
    }
  });
  const store = storage || new Map();
  const sb = {
    console,
    navigator: { platform: 'MacIntel', userAgent: 'node-photopea-test' },
    location: { search, hash: '', href: 'https://example.github.io/chimerafx/index.html' + search, protocol: 'https:', ancestorOrigins },
    document,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } },
    addEventListener(type, fn) { listeners.push({ type, fn }); },
    removeEventListener(type, fn) { const i = listeners.findIndex((l) => l.type === type && l.fn === fn); if (i >= 0) listeners.splice(i, 1); },
    setTimeout(fn, ms) { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; },
    clearTimeout(t) { timers.delete(t); clearTimeout(t); },
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64'),
    Blob, Response, CompressionStream, DecompressionStream, TextEncoder, TextDecoder,
    ImageData: class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } },
    performance: { now: () => performance.now() },
    ...(globals || {})
  };
  sb.window = sb;
  sb.self = sb;
  const other = { postMessage() {} };
  let fake = null;
  if (parent) sb.parent = parent;
  else if (framed) {
    sb.parent = { postMessage: (data, origin) => fake.postMessage(data, origin) };
    fake = new FakePhotopea((data, source) => {
      const ev = { type: 'message', data, source: source === fake.window ? sb.parent : other, origin: 'https://www.photopea.com' };
      listeners.filter((l) => l.type === 'message').forEach((l) => l.fn(ev));
    }, { noise, placeDelayMs });
  } else sb.parent = sb;
  vm.createContext(sb);
  for (const f of ['chimerafx-engine.js', 'chimerafx-ui.js']) vm.runInContext(readFileSync(join(BUILDER, f), 'utf8'), sb, { filename: f });
  const UI = sb.ChimeraFXUI, LS = sb.ChimeraFX, H = UI.host;
  // Short waits for the tests (the defaults wait for slow documents and a starting Photopea).
  H.photopea.timing.poll = 5;
  H.photopea.timing.handshake = [400, 400];
  return {
    sb, UI, LS, H, fake, domAccess, listeners, timers, env, store,
    /** What 90-app's onInit / Reload do with the host's answer. */
    show(res) {
      UI.state.init(null);
      UI.renderer.setImage({ width: res.image.width, height: res.image.height, data: res.image.data, keepFull: !!res.image.full, clipToSource: !!res.info.clipToSource, name: 'test' });
    },
    dispose() { timers.forEach((t) => clearTimeout(t)); timers.clear(); }
  };
}

/** A deterministic photo-like RGBA image. */
function photo(w, h, seed = 1) {
  const d = new Uint8ClampedArray(w * h * 4);
  let s = seed >>> 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const i = (y * w + x) * 4, n = (s >>> 24) % 9;
    d[i] = (x * 255 / (w - 1) + n) | 0; d[i + 1] = (y * 200 / (h - 1) + 30 + n) | 0; d[i + 2] = ((x + y) * 3 + n) & 255; d[i + 3] = 255;
  }
  return d;
}

/** A soft-edged cut-out: straight alpha with every value from 0 to 255. */
function cutout(w, h) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, dx = (x - w / 2) / (w * 0.35), dy = (y - h / 2) / (h * 0.35), r = Math.sqrt(dx * dx + dy * dy);
    const a = r < 0.6 ? 255 : r < 1 ? Math.round((1 - r) / 0.4 * 255) : 0;
    if (!a) continue;
    d[i] = 40 + (x * 7) % 200; d[i + 1] = 90 + (y * 5) % 150; d[i + 2] = 200 - (x + y) % 120; d[i + 3] = a;
  }
  return d;
}

function makeLook(LS, name, strength, tools) {
  const look = LS.look.create(name);
  for (const [type, params] of tools) LS.look.addTool(look, type, undefined, params);
  look.strength = strength;
  return look;
}

/** What the layer must hold: the engine's full-resolution render (strength 1 unless baked), covered when clipped. */
async function expected(LS, src, w, h, look, { strength = 1, clip = false } = {}) {
  const img = LS.image.fromInterleaved(src, w, h, { components: 4, bitDepth: 8 });
  let opaque = true;
  for (let i = 3; i < src.length; i += 4) if (src[i] !== 255) { opaque = false; break; }
  if (opaque) img.alpha = null;
  const copy = JSON.parse(JSON.stringify(look));
  const out = await LS.renderAsync(img, copy, { quality: 'final', inPlace: true });
  const rgba = LS.image.toRGBA8(out, { original: src, strength });
  if (clip) for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 0) rgba[i] = 255;
  return rgba;
}

function maxDiff(a, b) {
  assert.equal(a.length, b.length, 'same size');
  let m = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > m) m = d; }
  return m;
}

async function waitFor(cond, ms = 4000) {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await tick(5); }
}

const requestScripts = (fake) => fake.scripts.filter((s) => !/^app\.echoToOE\("cfx:[^"]+:s"\);$/.test(s));

// ---------------------------------------------------------------------------
test('Photopea mode: chosen by ?host=photopea or a photopea.com parent; nothing touches the DOM at load', () => {
  const a = studio();
  try {
    assert.equal(a.H.kind, 'photopea');
    assert.deepEqual(a.domAccess, []);
    assert.equal(a.timers.size, 0, 'no timers at load');
    assert.deepEqual(a.listeners.map((l) => l.type), [], 'the message listener is added by init, not at load');
    assert.equal(a.fake.scripts.length, 0, 'nothing is sent before init');
  } finally { a.dispose(); }

  const b = studio({ search: '', ancestorOrigins: ['https://www.photopea.com'] });
  try { assert.equal(b.H.kind, 'photopea', 'framed by www.photopea.com (location.ancestorOrigins)'); assert.deepEqual(b.domAccess, []); } finally { b.dispose(); }
  const b2 = studio({ search: '', ancestorOrigins: ['https://photopea.com'] });
  try { assert.equal(b2.H.kind, 'photopea'); } finally { b2.dispose(); }

  const c = studio({ search: '', ancestorOrigins: ['https://evil.example'] });
  try { assert.equal(c.H.kind, 'browser', 'another parent is not Photopea'); } finally { c.dispose(); }
  const d = studio({ search: '', ancestorOrigins: ['https://www.photopea.com.evil.example'] });
  try { assert.equal(d.H.kind, 'browser', 'a look-alike origin is not Photopea'); } finally { d.dispose(); }
  const e = studio({ search: '', framed: false, ancestorOrigins: [] });
  try { assert.equal(e.H.kind, 'browser', 'not framed: the standalone Studio'); } finally { e.dispose(); }

  // Firefox has no ancestorOrigins: the referrer decides, but only once the page has booted.
  const f = studio({ search: '', referrer: 'https://www.photopea.com/' });
  try {
    assert.equal(f.H.kind, 'browser', 'at load the referrer is not read (no DOM access)');
    assert.deepEqual(f.domAccess, []);
    f.env.booted = true;
    assert.equal(f.H.detect(), 'photopea', 'H.detect() at boot reads document.referrer');
  } finally { f.dispose(); }
});

test('init: handshake, the active layer read alone through a temporary document, exact straight alpha, one request at a time', async () => {
  const W = 64, Hh = 40;
  const s = studio({ noise: true });
  try {
    const bg = photo(W, Hh), cut = cutout(W, Hh);
    const doc = s.fake.openImage('Portrait', W, Hh, bg, [{ name: 'Cutout', px: cut }]);
    const historyBefore = doc.history;
    s.store.set('gfxr.session', JSON.stringify({ look: { format: 'chimerafx.look', version: 1, name: 'Saved session', strength: 0.7, tools: [] } }));
    s.store.set('gfxr.settings', JSON.stringify({ scopesOpen: true }));
    const statuses = [];
    s.H.onStatus((x) => statuses.push(x));

    const res = await s.H.init();
    assert.equal(res.image.width, W);
    assert.equal(res.image.height, Hh);
    assert.equal(res.image.full, true, 'the full-resolution image (Apply renders from it)');
    assert.equal(maxDiff(res.image.data, cut), 0, 'the layer alone, straight alpha exact (soft edge included)');
    assert.deepEqual(plain(res.info), {
      host: 'photopea', docName: 'Portrait', layerName: 'Cutout', width: W, height: Hh, mode: 'layer', clipToSource: true, reedit: false
    });
    assert.equal(res.look.name, 'Saved session', 'the last session look comes back, as in the browser');
    assert.deepEqual(plain(res.settings), { scopesOpen: true });

    // Two requests: info, then the read; the read went through a temporary document.
    const reqs = requestScripts(s.fake);
    assert.equal(reqs.length, 2);
    assert.match(reqs[0], /app\.documents\.length/);
    assert.match(reqs[1], /app\.documents\.add\(/);
    assert.match(reqs[1], /\.duplicate\(cT\)/);
    assert.match(reqs[1], /cT\.close\(\)/);
    assert.equal(s.fake.docs.length, 1, 'the temporary document was closed');
    assert.equal(s.fake.activeDoc, doc, 'the source document is active again');
    assert.equal(doc.history, historyBefore, "the source document's history is untouched");
    // Every request is followed by its sentinel; replies of other plugins were ignored.
    assert.equal(s.fake.scripts.length, 4);
    assert.ok(s.fake.echoes.some((e) => e.startsWith('cfx:') && e.includes(':d:{"docs":1')), 'the info echo');
    assert.deepEqual(s.fake.violations, [], 'scripts follow the Photopea rules and run one at a time');
    assert.ok(statuses.some((x) => x.phase === 'init' && /Reading “Portrait” › Cutout from Photopea/.test(x.text)));
    assert.deepEqual(s.domAccess, []);
    assert.deepEqual(plain(s.H.photopea.state()), {
      target: { name: 'Portrait', w: W, h: Hh, src: 'file', index: 0, mode: 'layer', layerId: s.fake.layer(doc, 'Cutout').id, layerName: 'Cutout', clip: true },
      busy: false, queued: 0, applying: false, listening: true
    });
  } finally { s.dispose(); }
});

test('apply: full-resolution render inserted as "ChimeraFX · <look>" above its source, clipped, strength as opacity; passes stack upwards; bake mode', async () => {
  const W = 72, Hh = 48;
  const s = studio({ noise: true });
  try {
    const bg = photo(W, Hh, 7), cut = cutout(W, Hh);
    const doc = s.fake.openImage('Street', W, Hh, bg, [{ name: 'Cutout', px: cut }]);
    const res = await s.H.init();
    s.show(res);
    const statuses = [];
    s.H.onStatus((x) => statuses.push(x));

    const look1 = makeLook(s.LS, 'Pass one', 0.5, [['warmCool', { temperature: 40 }], ['vignette', { amount: 0.6 }]]);
    assert.equal(await s.H.apply(look1, { strengthMode: 'opacity' }), true);
    const l1 = s.fake.layer(doc, 'ChimeraFX · Pass one');
    assert.ok(l1, 'the layer is named after the look');
    assert.equal(l1.kind, 0, 'rasterized: a plain pixel layer');
    assert.equal(l1.grouped, true, 'clipped to its source');
    assert.equal(Math.round(l1.o255 * 100 / 255), 50, 'opacity = strength');
    assert.equal(maxDiff(l1.px, await expected(s.LS, cut, W, Hh, look1, { clip: true })), 0,
      'pixels: the full-strength render, opaque wherever the source has pixels');
    const done = statuses.filter((x) => x.phase === 'host' && !x.busy);
    assert.equal(done.length, 1);
    assert.equal(done[0].text, 'Added “ChimeraFX · Pass one” to Photopea at 50% opacity.');
    assert.ok(statuses.some((x) => x.busy && x.phase === 'host' && typeof x.progress === 'number'), 'progress while rendering');

    // The PNG travelled in a data URL inside one script; the place script and the others follow the rules.
    const place = requestScripts(s.fake).find((x) => x.includes('app.open("data:image/png;base64,'));
    assert.ok(place, 'app.open(dataURL, null, true)');
    assert.match(place, /app\.open\("data:image\/png;base64,[A-Za-z0-9+/=]+",null,true\)/);
    assert.equal(decodeSimplePng(s.fake.placed[0]).width, W);

    // A second pass from the same source goes above the first, also clipped.
    const look2 = makeLook(s.LS, 'Pass two', 0.3, [['glow', { amount: 0.8 }]]);
    await s.H.apply(look2);
    assert.deepEqual(s.fake.layerList(doc).map((l) => [l.name, l.grouped, l.opacity]), [
      ['ChimeraFX · Pass two', true, 30],
      ['ChimeraFX · Pass one', true, 50],
      ['Cutout', false, 100],
      ['Background', false, 100]
    ]);

    // Bake: the strength goes into the pixels and the layer stays at 100%.
    const look3 = makeLook(s.LS, 'Baked', 0.4, [['saturation', { amount: -0.5 }]]);
    await s.H.apply(look3, { strengthMode: 'bake' });
    const l3 = s.fake.layer(doc, 'ChimeraFX · Baked');
    assert.equal(Math.round(l3.o255 * 100 / 255), 100);
    assert.equal(maxDiff(l3.px, await expected(s.LS, cut, W, Hh, look3, { strength: 0.4, clip: true })), 0);
    assert.equal(s.fake.layerList(doc)[0].name, 'ChimeraFX · Baked', 'stacked on top of the earlier passes');

    // Reading the same source again keeps stacking above its last pass.
    s.show(await s.H.reload());
    await s.H.apply(makeLook(s.LS, 'After reload', 1, [['vignette', { amount: 0.3 }]]));
    assert.equal(s.fake.layerList(doc)[0].name, 'ChimeraFX · After reload');
    assert.equal(s.fake.layerList(doc)[0].opacity, 100);

    assert.deepEqual(s.fake.violations, []);
    assert.deepEqual(s.domAccess, []);
  } finally { s.dispose(); }
});

test('apply: a look with tools in Top below 100% bakes its strength (Top stays at full strength), like the Photoshop plugin', async () => {
  const W = 48, Hh = 32;
  const s = studio({ noise: true });
  try {
    const bg = photo(W, Hh, 3);
    const doc = s.fake.openImage('Topped', W, Hh, bg);
    s.show(await s.H.init());
    const statuses = [];
    s.H.onStatus((x) => statuses.push(x));
    const look = makeLook(s.LS, 'With Top', 0.5, [['warmCool', { temperature: 40 }]]);
    s.LS.look.addTool(look, 'letterbox', 'top', {});
    assert.ok(s.LS.look.hasActiveTop(look));
    await s.H.apply(look, { strengthMode: 'opacity' });
    const l = s.fake.layer(doc, 'ChimeraFX · With Top');
    assert.equal(Math.round(l.o255 * 100 / 255), 100, 'baked: the layer stays at 100%');
    // The engine applies the 50% strength before Top, then the letterbox at full strength.
    assert.equal(maxDiff(l.px, await expected(s.LS, bg, W, Hh, look)), 0);
    assert.deepEqual([l.px[0], l.px[1], l.px[2]], [0, 0, 0], 'the letterbox bar stays black');
    const done = statuses.filter((x) => x.phase === 'host' && !x.busy);
    assert.equal(done.length, 1);
    assert.match(done[0].text, /strength \(50%\) is baked into the pixels because tools in Top sit above it/);
    // At 100% nothing is baked: strength-as-opacity stays.
    const full = makeLook(s.LS, 'Top full', 1, [['warmCool', { temperature: 40 }]]);
    s.LS.look.addTool(full, 'letterbox', 'top', {});
    await s.H.apply(full, { strengthMode: 'opacity' });
    assert.equal(Math.round(s.fake.layer(doc, 'ChimeraFX · Top full').o255 * 100 / 255), 100);
    assert.deepEqual(s.fake.violations, []);
    assert.deepEqual(s.domAccess, []);
  } finally { s.dispose(); }
});

test('apply: built-in LUTs as references, baked copies, and copies of a built-in this build lacks render like the engine', async () => {
  const W = 48, Hh = 32;
  const s = studio({ noise: true });
  try {
    const bg = photo(W, Hh, 7);
    const doc = s.fake.openImage('Luts', W, Hh, bg);
    s.show(await s.H.init());
    const L = s.LS.lutLibrary;
    const lutLook = (name, value) => {
      const look = makeLook(s.LS, name, 1, [['exposure', { stops: 0.3 }]]);
      s.LS.look.addTool(look, 'lut', 'post', { lut: value('two-strip-teal'), strength: 0.8 });
      s.LS.look.addTool(look, 'lut', 'top', { lut: value('mono-red'), strength: 0.5 });
      return look;
    };
    const layer = async (look) => {
      await s.H.apply(look, { strengthMode: 'opacity' });
      const l = s.fake.layer(doc, 'ChimeraFX · ' + look.name);
      assert.ok(l, look.name);
      return l.px;
    };
    const byRef = await layer(lutLook('Refs', (id) => L.ref(id)));
    assert.equal(maxDiff(await layer(lutLook('Portable', (id) => L.portable(L.ref(id), 33))), byRef), 0, 'baked copies of known built-ins render the exact recipes');
    const future = lutLook('Future', (id) => Object.assign(L.portable(L.ref(id), 33), { builtin: 'future-' + id, title: 'Future ' + id }));
    assert.equal(L.describe(future.passes[0].tools.find((t) => t.type === 'lut').params.lut).state, 'fallback');
    const fromCubes = await layer(future);
    assert.equal(maxDiff(fromCubes, await expected(s.LS, bg, W, Hh, future)), 0, 'rendered from the cubes, like the engine');
    assert.ok(maxDiff(fromCubes, byRef) <= 24, 'close to the recipes they were baked from');
    assert.ok(maxDiff(fromCubes, bg) > 24, 'and the look did something');
    assert.deepEqual(s.fake.violations, []);
    assert.deepEqual(s.domAccess, []);
  } finally { s.dispose(); }
});

test('apply with "Use all visible layers": composite read (palette PNG), the layer goes to the very top, unclipped', async () => {
  const W = 40, Hh = 30;
  const store = new Map();
  const s = studio({ storage: store });
  try {
    // Few colours: Photopea writes a palette PNG with tRNS for such images.
    const bg = new Uint8ClampedArray(W * Hh * 4);
    for (let p = 0; p < W * Hh; p++) { const k = (p % W) < W / 2 ? 0 : 1; bg[p * 4] = k ? 200 : 20; bg[p * 4 + 1] = 120; bg[p * 4 + 2] = k ? 30 : 220; bg[p * 4 + 3] = 255; }
    const doc = s.fake.openImage('Flat', W, Hh, bg);
    // A group on top (with a half-transparent layer in it) and the group active.
    const groupLayer = new Uint8ClampedArray(W * Hh * 4);
    for (let p = 0; p < W * Hh; p++) if (p % 3 === 0) { groupLayer[p * 4] = 255; groupLayer[p * 4 + 3] = 128; }
    const group = makeLayer(doc, { name: 'Group', set: true });
    group.children.push(makeLayer(doc, { name: 'Dots', px: groupLayer }));
    doc.root.unshift(group);
    doc.activeId = group.id;

    s.H.photopea.setAllLayers(false);
    let res = await s.H.init();
    assert.equal(res.info.mode, 'composite', 'a group is active: everything visible is read');
    assert.equal(res.info.layerName, 'All visible layers');

    s.H.photopea.setAllLayers(true);
    assert.equal(JSON.parse(store.get('chimerafx.photopea')).allLayers, true, 'the choice is saved (new key with the chimerafx. prefix)');
    doc.activeId = doc.root[1].id; // even with the pixel layer active
    res = await s.H.reload();
    assert.equal(res.info.mode, 'composite');
    assert.equal(res.info.clipToSource, false);
    // Everything visible, decoded exactly from the palette PNG Photopea writes for few colours.
    assert.equal(s.fake.saved[s.fake.saved.length - 1][25], 3, 'saveToOE wrote a palette PNG (colour type 3)');
    assert.equal(maxDiff(res.image.data, s.fake.compositeOf(doc)), 0);
    s.show(res);

    const look = makeLook(s.LS, 'Top pass', 0.75, [['vignette', { amount: 0.5 }]]);
    await s.H.apply(look);
    const list = s.fake.layerList(doc);
    assert.deepEqual(list[0], { id: list[0].id, name: 'ChimeraFX · Top pass', kind: 0, set: false, grouped: false, opacity: 75, parent: null },
      'top level, above the group it was placed into');
    const l = s.fake.layer(doc, 'ChimeraFX · Top pass');
    assert.equal(maxDiff(l.px, await expected(s.LS, res.image.data, W, Hh, look)), 0);
    assert.deepEqual(s.fake.violations, []);
  } finally { s.dispose(); }
});

test('names are quoted: quotes, backslashes, newlines, U+2028 and script injection end up as plain layer names', async () => {
  const W = 20, Hh = 16;
  const s = studio();
  try {
    const doc = s.fake.openImage('quote "doc" \\ \u2028 #1', W, Hh, photo(W, Hh, 3));
    s.show(await s.H.init());
    const nasty = 'Tést "q" \\ back\nline \u2028\u2029 x");app.echoToOE("PWNED");//\n#not a comment';
    await s.H.apply(makeLook(s.LS, nasty, 1, [['vignette', { amount: 0.4 }]]));
    assert.equal(s.fake.layerList(doc)[0].name, 'ChimeraFX · ' + nasty, 'the exact name, byte for byte');
    assert.ok(!s.fake.echoes.includes('PWNED'), 'nothing in a name runs as script');
    for (const script of s.fake.scripts) {
      assert.ok(!/[\r\n\u2028\u2029]/.test(script), 'every script is one line');
      assert.ok(/^[\x20-\x7e]*$/.test(script), 'every script is plain ASCII (other characters are \\u escapes)');
    }
    assert.deepEqual(s.fake.violations, []);
  } finally { s.dispose(); }
});

test('failures: not in Photopea, no document, a silent parent, a script that dies, a closed document, cancel', async () => {
  // Not framed at all (?host=photopea opened in a tab).
  const a = studio({ framed: false });
  try {
    await assert.rejects(a.H.init(), /not running inside Photopea/);
  } finally { a.dispose(); }

  // Framed by something that never answers: the handshake is retried, then gives up.
  const posted = [];
  const b = studio({ parent: { postMessage: (d) => posted.push(d) } });
  try {
    await assert.rejects(b.H.init(), /Photopea did not answer/);
    assert.equal(posted.filter((x) => !/:s"\);$/.test(x)).length, 2, 'one try per handshake wait');
  } finally { b.dispose(); }

  // No document open: init resolves without an image; Apply explains.
  const c = studio();
  try {
    const res = await c.H.init();
    assert.equal(res.image, null);
    assert.equal(res.info.noDocument, true);
    await assert.rejects(c.H.apply(makeLook(c.LS, 'x', 1, [])), /no Photopea image to apply to/);
    assert.deepEqual(c.fake.violations, []);
  } finally { c.dispose(); }

  // A script that dies on a native error (no 'z', no 'done'): the sentinel ends the wait at once.
  const d = studio();
  try {
    d.fake.openImage('Doc', 16, 12, photo(16, 12));
    d.fake.dieOn = /saveToOE/;
    const t0 = Date.now();
    await assert.rejects(d.H.init(), /Photopea could not read the image/);
    assert.ok(Date.now() - t0 < 2000, 'no timeout needed');
    d.fake.dieOn = null;
    const res = await d.H.reload();
    assert.equal(res.image.width, 16, 'the bridge keeps working afterwards');
    assert.deepEqual(d.fake.violations, []);
  } finally { d.dispose(); }

  // The user switched documents: Apply still goes to the one it read. Then that one is closed.
  const e = studio();
  try {
    const src = e.fake.openImage('Source', 24, 16, photo(24, 16, 5));
    e.show(await e.H.init());
    const other = e.fake.openImage('Other', 30, 20, photo(30, 20, 6));
    assert.equal(e.fake.activeDoc, other);
    await e.H.apply(makeLook(e.LS, 'Switch', 1, [['vignette', { amount: 0.5 }]]));
    assert.equal(e.fake.layerList(src)[0].name, 'ChimeraFX · Switch');
    assert.equal(e.fake.layerList(other).length, 1, 'the other document is untouched');
    e.fake.docs.splice(e.fake.docs.indexOf(src), 1);
    e.fake.active = 0;
    await assert.rejects(e.H.apply(makeLook(e.LS, 'Gone', 1, [])), /“Source” is no longer open in Photopea/);
    assert.deepEqual(e.fake.violations, []);
  } finally { e.dispose(); }

  // Cancel before the layer is sent: nothing reaches Photopea; the next Apply works.
  const f = studio();
  try {
    const doc = f.fake.openImage('Doc', 32, 20, photo(32, 20, 9));
    f.show(await f.H.init());
    const before = f.fake.scripts.length;
    const p = f.H.apply(makeLook(f.LS, 'Cancelled', 0.5, [['glow', { amount: 0.5 }]]));
    assert.equal(await f.H.cancel(), true);
    await assert.rejects(p, (err) => err.cancelled === true);
    assert.equal(f.fake.scripts.length, before, 'no script was sent');
    assert.equal(await f.H.cancel(), false, 'nothing left to cancel');
    await f.H.apply(makeLook(f.LS, 'Next', 0.5, [['glow', { amount: 0.5 }]]));
    assert.equal(f.fake.layerList(doc)[0].name, 'ChimeraFX · Next');
    // Two Applies at once are refused.
    const one = f.H.apply(makeLook(f.LS, 'One', 1, []));
    await assert.rejects(f.H.apply(makeLook(f.LS, 'Two', 1, [])), /already running/);
    await one;
    assert.deepEqual(f.fake.violations, []);
  } finally { f.dispose(); }
});

test('requests queue up: concurrent ones run one at a time and each gets its own answer', async () => {
  const s = studio({ noise: true });
  try {
    s.fake.openImage('Doc', 8, 8, photo(8, 8));
    await s.H.init();
    const ask = (n) => s.H.photopea.request((o) => 'var cV=' + n + '*2;' + o.data('{n:' + n + ',twice:cV}'), { what: 'answer ' + n });
    const answers = await Promise.all([ask(1), ask(2), ask(3)]);
    assert.deepEqual(answers.map((a) => plain(a.data)), [[{ n: 1, twice: 2 }], [{ n: 2, twice: 4 }], [{ n: 3, twice: 6 }]]);
    assert.deepEqual(s.fake.violations, [], 'never two requests in flight');
    assert.equal(requestScripts(s.fake).length, 5);
    // A request whose script reports a failure rejects; the queue carries on.
    const bad = s.H.photopea.request((o) => o.fail('docgone'), { target: { name: 'Doc' } });
    const after = ask(4);
    await assert.rejects(bad, /“Doc” is no longer open/);
    assert.deepEqual(plain((await after).data), [{ n: 4, twice: 8 }]);
  } finally { s.dispose(); }
});

test('the fake enforces the Photopea script rules (so a script the real interpreter would choke on fails here)', () => {
  assert.deepEqual(lintScript('var a=0;if(a==0){app.echoToOE("x");}'), []);
  assert.ok(lintScript('var a=null;').length, 'null');
  assert.deepEqual(lintScript('app.open("x",null,true);'), [], 'null as an argument is fine (Photopea\'s gallery plugin does it)');
  assert.ok(lintScript('a||b').length, '||');
  assert.ok(lintScript('q.count++').length, 'member ++');
  assert.ok(lintScript('a[i]=1').length, 'computed member assignment');
  assert.ok(lintScript('throw 1').length, 'throw');
  assert.ok(lintScript('parent.x').length, 'blocked global');
  assert.ok(lintScript('a;\nb').length, 'two lines');
  assert.deepEqual(lintScript('app.echoToOE("a||b null throw parent")'), [], 'text inside strings is not code');
});

test('PNG codec: exact round trip with soft alpha; decodes every colour type, bit depth and row filter', async () => {
  const s = studio();
  try {
    const P = s.H.png;
    // Round trip (RGBA with every alpha value, then opaque -> RGB).
    const w = 37, h = 23, rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 97 + (i >> 7)) & 255;
    const png = await P.encode(rgba, w, h);
    assert.equal(png[25], 6, 'RGBA when some pixel is not opaque');
    const back = await P.decode(png);
    assert.equal(maxDiff(back.data, rgba), 0);
    assert.equal(maxDiff(decodeSimplePng(png).data, rgba), 0, 'a second, independent decoder agrees (valid file, CRCs)');
    const opaque = photo(w, h, 11);
    const png2 = await P.encode(opaque, w, h);
    assert.equal(png2[25], 2, 'RGB when every pixel is opaque');
    assert.equal(maxDiff((await P.decode(png2.buffer.slice(png2.byteOffset, png2.byteOffset + png2.length))).data, opaque), 0, 'decodes an ArrayBuffer too');

    // Every colour type and bit depth, with all five row filters.
    const W = 13, H = 9, F = [0, 1, 2, 3, 4];
    const cases = [];
    const px = (fn) => { const out = new Uint8ClampedArray(W * H * 4); for (let p = 0; p < W * H; p++) out.set(fn(p), p * 4); return out; };
    { // RGBA 16-bit
      const raw = Buffer.alloc(W * H * 8);
      const want = px((p) => { const v = [p * 4111 & 65535, p * 977 & 65535, 65535 - p * 300, p * 1000 & 65535]; v.forEach((x, c) => raw.writeUInt16BE(x, p * 8 + c * 2)); return v.map((x) => Math.round(x / 257)); });
      cases.push(['RGBA16', buildPng({ w: W, h: H, ctype: 6, depth: 16, raw, filters: F }), want]);
    }
    { // RGB 16-bit with a transparent colour (tRNS)
      const raw = Buffer.alloc(W * H * 6);
      const want = px((p) => { const v = p === 5 ? [1000, 2000, 3000] : [p * 500, 60000 - p * 100, p * 7]; v.forEach((x, c) => raw.writeUInt16BE(x, p * 6 + c * 2)); return v.map((x) => Math.round(x / 257)).concat(p === 5 ? 0 : 255); });
      const trns = Buffer.alloc(6); trns.writeUInt16BE(1000, 0); trns.writeUInt16BE(2000, 2); trns.writeUInt16BE(3000, 4);
      cases.push(['RGB16+tRNS', buildPng({ w: W, h: H, ctype: 2, depth: 16, raw, trns, filters: F }), want]);
    }
    { // grey + alpha 8-bit
      const raw = Buffer.alloc(W * H * 2);
      const want = px((p) => { const g = (p * 3) & 255; raw[p * 2] = g; raw[p * 2 + 1] = 255 - p; return [g, g, g, 255 - p]; });
      cases.push(['GA8', buildPng({ w: W, h: H, ctype: 4, raw, filters: F }), want]);
    }
    { // grey 8-bit with tRNS
      const raw = Buffer.alloc(W * H);
      const want = px((p) => { raw[p] = p % 50; return [p % 50, p % 50, p % 50, p % 50 === 7 ? 0 : 255]; });
      cases.push(['G8+tRNS', buildPng({ w: W, h: H, ctype: 0, raw, trns: Buffer.from([0, 7]), filters: F }), want]);
    }
    { // grey 1-bit
      const stride = Math.ceil(W / 8), raw = Buffer.alloc(stride * H);
      const want = px((p) => { const x = p % W, y = (p / W) | 0, bit = (x + y) & 1; if (bit) raw[y * stride + (x >> 3)] |= 0x80 >> (x & 7); return [bit * 255, bit * 255, bit * 255, 255]; });
      cases.push(['G1', buildPng({ w: W, h: H, ctype: 0, depth: 1, raw, filters: F }), want]);
    }
    { // palette 4-bit with tRNS
      const plte = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9]), trns = Buffer.from([255, 128, 0]);
      const stride = Math.ceil(W / 2), raw = Buffer.alloc(stride * H);
      const want = px((p) => { const x = p % W, y = (p / W) | 0, i = (x + 2 * y) % 4; raw[y * stride + (x >> 1)] |= x & 1 ? i : i << 4; return [plte[i * 3], plte[i * 3 + 1], plte[i * 3 + 2], i < 3 ? trns[i] : 255]; });
      cases.push(['P4+tRNS', buildPng({ w: W, h: H, ctype: 3, depth: 4, raw, plte, trns, filters: F }), want]);
    }
    for (const [name, file, want] of cases) {
      const got = await P.decode(file);
      assert.equal(got.width, W, name);
      assert.equal(maxDiff(got.data, want), 0, name + ' decodes exactly');
    }
    // Interlaced PNGs need a canvas (none here): a clear rejection, not garbage.
    const inter = buildPng({ w: 4, h: 4, ctype: 6, raw: Buffer.alloc(64), interlace: 1 });
    await assert.rejects(P.decode(inter));
    await assert.rejects(P.decode(Buffer.from('not a png at all')), /Not a PNG/);
    assert.deepEqual(s.domAccess, []);
  } finally { s.dispose(); }
});

test('storage and files in Photopea mode: the iframe localStorage with the frozen keys, as in the browser', async () => {
  const store = new Map();
  const s = studio({ storage: store });
  try {
    s.fake.openImage('Doc', 8, 8, photo(8, 8));
    await s.H.init();
    await s.H.storage.set(s.H.KEYS.userLooks, [{ name: 'Mine' }]);
    assert.deepEqual(JSON.parse(store.get('gfxr.userLooks')), [{ name: 'Mine' }], 'FROZEN key gfxr.userLooks');
    assert.deepEqual(plain(await s.H.storage.get('gfxr.userLooks')), [{ name: 'Mine' }]);
    assert.equal(requestScripts(s.fake).length, 2, 'storage never talks to Photopea');
    assert.equal(await s.H.cancel(), false, 'Cancel is a no-op when nothing runs (a plugin cannot close its panel)');
  } finally { s.dispose(); }
});

/** Just enough document for the panel fit: elements, head/body, the root's class list and style properties. */
function fitDom() {
  const el = (tag) => ({
    tag, className: '', textContent: '', attrs: {}, children: [],
    style: { cssText: '', props: {}, setProperty(k, v) { this.props[k] = v; } },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    appendChild(c) { this.children.push(c); return c; }
  });
  const classes = new Set();
  const root = el('html');
  root.classList = { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); return !!on; }, contains: (n) => classes.has(n) };
  // 'loading' like the default document, so the app does not boot in the vm.
  return { readyState: 'loading', addEventListener() {}, documentElement: root, head: el('head'), body: el('body'), createElement: el, classes };
}

/** A stand-in IntersectionObserver: show() reports which part of the frame Photopea shows. */
class FakeIO {
  static last = null;
  constructor(cb, opts) { this.cb = cb; this.opts = opts; this.targets = []; FakeIO.last = this; }
  observe(t) { this.targets.push(t); }
  unobserve() {}
  disconnect() {}
  /** vis: the visible part of a vw × vh frame, in frame px ({ left, right, top, bottom }), or null for none. */
  show(vw, vh, vis) {
    const rect = (left, top, right, bottom) => ({ left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top });
    const none = rect(0, 0, 0, 0);
    const [across, down] = this.targets;
    this.cb([
      { target: across, isIntersecting: !!vis, boundingClientRect: rect(0, 0, vw, 1), intersectionRect: vis ? rect(vis.left, 0, vis.right, 1) : none },
      { target: down, isIntersecting: !!vis, boundingClientRect: rect(vw - 1, 0, vw, vh), intersectionRect: vis ? rect(vw - 1, vis.top, vw, vis.bottom) : none }
    ], this);
  }
}

test('panel fit: Photopea leaves the panel partly off screen; the Studio lays itself out in the part that shows', async () => {
  FakeIO.last = null;
  const dom = fitDom();
  const s = studio({ dom, globals: { IntersectionObserver: FakeIO, innerWidth: 1080, innerHeight: 760 } });
  try {
    assert.equal(FakeIO.last, null, 'nothing is watched at load');
    s.fake.openImage('Doc', 8, 8, photo(8, 8));
    await s.H.init();
    const io = FakeIO.last;
    assert.ok(io, 'init watches the panel');
    assert.equal(io.opts.threshold.length, 501, 'fine thresholds: a change of about 2 px is reported');
    const [across, down] = io.targets;
    assert.equal(io.targets.length, 2);
    assert.match(across.style.cssText, /^position:fixed;pointer-events:none;opacity:0;left:0;right:0;top:0;height:1px;$/, 'a probe along the top edge');
    assert.match(down.style.cssText, /^position:fixed;pointer-events:none;opacity:0;top:0;bottom:0;right:0;width:1px;$/, 'a probe down the right edge');
    assert.equal(across.attrs['aria-hidden'], 'true');
    assert.deepEqual(dom.body.children.slice(-2).map((c) => c.className), ['pp-probe', 'pp-probe']);
    const style = dom.head.children.find((c) => c.tag === 'style');
    assert.ok(style, 'the fit rules are added once');
    assert.match(style.textContent, /html\.pp-fit body,html\.pp-fit \.modal-back,html\.pp-fit \.busy-back,html\.pp-fit \.drop-overlay\{padding-left:var\(--pp-fit-left,0px\);padding-bottom:var\(--pp-fit-bottom,0px\);\}/);
    assert.match(style.textContent, /html\.pp-fit \.toasts\{margin:0 0 var\(--pp-fit-bottom,0px\) calc\(var\(--pp-fit-left,0px\) \/ 2\)/);
    const props = dom.documentElement.style.props;

    io.show(1080, 760, { left: 0, right: 1080, top: 0, bottom: 760 });
    assert.deepEqual(plain(s.H.photopea.fit()), { hidden: { left: 0, bottom: 0 }, left: 0, bottom: 0 }, 'all of it shows: nothing to do');
    assert.equal(dom.classes.has('pp-fit'), false);
    assert.deepEqual(props, {}, 'not even the properties are set');

    // A 1240-px panel in a full-width window on a 1728-px screen, as seen in Photopea: 146 px on the left are outside.
    s.sb.innerWidth = 1240; s.sb.innerHeight = 800;
    io.show(1240, 800, { left: 145.6, right: 1240, top: 0, bottom: 800 });
    assert.deepEqual(plain(s.H.photopea.fit()), { hidden: { left: 145.6, bottom: 0 }, left: 146, bottom: 0 }, 'whole pixels, rounded up');
    assert.equal(dom.classes.has('pp-fit'), true);
    assert.deepEqual([props['--pp-fit-left'], props['--pp-fit-bottom']], ['146px', '0px']);

    // A 1080 × 760 panel in a 1440 × 900 screen's window: 274 px on the left and 54 at the bottom are outside.
    // The Studio keeps at least 860 × 600: 220 px of padding, the other 54 px stay hidden.
    s.sb.innerWidth = 1080; s.sb.innerHeight = 760;
    io.show(1080, 760, { left: 274, right: 1080, top: 0, bottom: 706 });
    assert.deepEqual(plain(s.H.photopea.fit()), { hidden: { left: 274, bottom: 54 }, left: 220, bottom: 54 });
    assert.deepEqual([props['--pp-fit-left'], props['--pp-fit-bottom']], ['220px', '54px']);

    // Photopea shrinks the frame (its window got smaller): the minimum leaves less room for padding.
    s.sb.innerWidth = 900;
    s.listeners.filter((l) => l.type === 'resize').forEach((l) => l.fn({ type: 'resize' }));
    assert.equal(s.H.photopea.fit().left, 40, '900 − 860');

    // Out of view (another tab of the panel group in front): the last fit stays.
    io.show(900, 760, null);
    assert.deepEqual(plain(s.H.photopea.fit()), { hidden: { left: 274, bottom: 54 }, left: 40, bottom: 54 });

    // Back in full view: the padding goes.
    io.show(900, 760, { left: 0, right: 900, top: 0, bottom: 760 });
    assert.deepEqual(plain(s.H.photopea.fit()), { hidden: { left: 0, bottom: 0 }, left: 0, bottom: 0 });
    assert.equal(dom.classes.has('pp-fit'), false);
    assert.deepEqual([props['--pp-fit-left'], props['--pp-fit-bottom']], ['0px', '0px']);

    await s.H.reload();
    assert.equal(FakeIO.last, io, 'a Reload keeps the one watcher');
    assert.equal(dom.head.children.filter((c) => c.tag === 'style').length, 1);
  } finally { s.dispose(); }

  // Not framed (the hosted page opened on its own): nothing to fit, the DOM is left alone.
  FakeIO.last = null;
  const alone = fitDom();
  const t = studio({ framed: false, dom: alone, globals: { IntersectionObserver: FakeIO, innerWidth: 1080, innerHeight: 760 } });
  try {
    await assert.rejects(t.H.init(), /not running inside Photopea/);
    assert.equal(FakeIO.last, null);
    assert.equal(t.H.photopea.fit(), null);
    assert.deepEqual([alone.head.children.length, alone.body.children.length], [0, 0]);
  } finally { t.dispose(); }
  // Without IntersectionObserver (the other tests' sandbox) init never touches the DOM: see their domAccess checks.
});

test('scripts/photopea.mjs: a hostable folder, the plugin descriptor and the Photopea bookmark link', () => {
  assert.equal(normalizeBase('https://me.github.io/chimerafx'), 'https://me.github.io/chimerafx/');
  assert.equal(normalizeBase('https://me.github.io/chimerafx/index.html?x=1#y'), 'https://me.github.io/chimerafx/');
  assert.throws(() => normalizeBase('ftp://me/x'), /https/);
  assert.throws(() => normalizeBase('not a url'), /Not a URL/);
  const entry = pluginEntry('https://me.github.io/chimerafx', { size: { w: 1300, h: 820 } });
  assert.deepEqual(entry, {
    name: 'ChimeraFX', url: 'https://me.github.io/chimerafx/index.html?host=photopea',
    icon: '===https://me.github.io/chimerafx/icon.png', w: 1300, h: 820
  });
  const link = photopeaUrl(entry);
  assert.ok(link.startsWith('https://www.photopea.com#'), 'a "#" config also skips photopea.com\'s landing page');
  assert.deepEqual(JSON.parse(decodeURIComponent(link.split('#')[1])), { environment: { plugins: [entry] } });

  const out = mkdtempSync(join(tmpdir(), 'cfx-web-'));
  try {
    const files = writeWebFolder(out, 'https://me.github.io/chimerafx/');
    assert.deepEqual(files, ['.nojekyll', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'chimerafx-engine.js', 'chimerafx-ui.js', 'chimerafx.json', 'fonts', 'icon.png', 'index.html', 'photopea.html', 'sample', 'styles.css']);
    // The sample photo the Studio opens on in a browser: published unmodified (CC BY-ND 2.0 allows
    // nothing else), with the credit the Studio shows (sample.json), all of it on the same site.
    const sample = JSON.parse(readFileSync(join(out, 'sample', 'sample.json'), 'utf8'));
    assert.deepEqual(readdirSync(join(out, 'sample')).sort(), [sample.file, 'sample.json'].sort());
    assert.ok(readFileSync(join(out, 'sample', sample.file)).equals(readFileSync(join(ROOT, 'photopea', 'sample', sample.file))), 'the photo, byte for byte');
    assert.match(sample.file, /^[\w.-]+\.(jpe?g|png|webp)$/i, 'a plain file name next to sample.json (what the Studio accepts)');
    for (const k of ['title', 'author', 'license']) assert.ok(typeof sample[k] === 'string' && sample[k].length > 0, k);
    for (const k of ['source', 'licenseUrl']) assert.match(sample[k], /^https:\/\/\S+$/, k);
    assert.equal(sample.license, 'CC BY-ND 2.0');
    assert.equal(sample.licenseUrl, 'https://creativecommons.org/licenses/by-nd/2.0/');
    // styles.css loads the Archivo font from fonts/; its licence travels with it.
    assert.match(readFileSync(join(out, 'styles.css'), 'utf8'), /url\(["']?fonts\/archivo-var\.woff/);
    assert.equal(readFileSync(join(out, 'fonts', 'archivo-var.woff')).subarray(0, 4).toString('latin1'), 'wOFF');
    assert.match(readFileSync(join(out, 'fonts', 'OFL.txt'), 'utf8'), /SIL Open Font License/);
    assert.deepEqual(JSON.parse(readFileSync(join(out, 'chimerafx.json'), 'utf8')), pluginEntry('https://me.github.io/chimerafx/'));
    // Photopea puts the panel left of its plugin bar (634 px from the right, with ads) and 104 px down,
    // without keeping it on screen: the default fits a full-width window on a 1728-px-wide screen.
    assert.deepEqual([DEFAULT_SIZE.w, DEFAULT_SIZE.h], [1080, 760]);
    assert.ok(1728 - 634 - DEFAULT_SIZE.w >= 0 && 104 + DEFAULT_SIZE.h <= 864);
    const bookmark = readFileSync(join(ROOT, 'photopea', 'bookmark.html'), 'utf8');
    assert.match(bookmark, /id="w"[^>]*value="1080"/);
    assert.match(bookmark, /id="h"[^>]*value="760"/);
    const template = JSON.parse(readFileSync(join(ROOT, 'photopea', 'chimerafx.json'), 'utf8'));
    assert.deepEqual([template.w, template.h], [DEFAULT_SIZE.w, DEFAULT_SIZE.h], 'the descriptor template has the same size');
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    assert.match(html, /<script src="chimerafx-engine\.js"><\/script>/);
    assert.match(html, /<script src="chimerafx-ui\.js"><\/script>/);
    // (an SVG namespace URI is an identifier, not a request)
    const live = html.replace(/<!--[\s\S]*?-->/g, '').replace(/\sxmlns(:\w+)?="http:\/\/www\.w3\.org\/[^"]*"/g, '');
    assert.ok(!/https?:\/\//.test(live), 'the Studio page loads nothing from the network');
    const page = readFileSync(join(out, 'photopea.html'), 'utf8');
    assert.ok(!/<(script|link|img)\b[^>]*\s(src|href)=/i.test(page), 'the bookmark page loads nothing either');
    assert.equal(readFileSync(join(out, 'icon.png')).subarray(1, 4).toString('latin1'), 'PNG');
  } finally { rmSync(out, { recursive: true, force: true }); }
});
