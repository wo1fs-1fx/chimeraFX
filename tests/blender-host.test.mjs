// ChimeraFX Studio as Blender's editor (ui/src/10-host.js, kind 'blender'; docs/BLENDER.md).
// The add-on serves the Studio on 127.0.0.1 and opens it with ?host=blender&session=<token>.
// Headless: the built Studio (dist/builder) runs in a vm whose fetch is a fake add-on server
// that answers like blender/chimerafx/bridge.py. Covered: detection, init (the node's look,
// the frame as raw RGBA8, the render size), the token on every request, storage, Apply (the
// look goes to the node, Blender's message ends it), Re-render, and every failure the window
// can meet (no session, a replaced session, Blender gone, a slow answer, a damaged frame).
// The app's Apply and Re-render buttons run in tests/_fake-dom.mjs. The add-on side is
// tested inside Blender by tests/blender-addon.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { domSandbox } from './_fake-dom.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const TOKEN = 'tok-3f9a';
const plain = (v) => JSON.parse(JSON.stringify(v));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function rgba(w, h, seed = 7) {
  const d = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { d[i * 4] = (i * seed) & 255; d[i * 4 + 1] = (i >> 3) & 255; d[i * 4 + 2] = 128; d[i * 4 + 3] = 255; }
  return d;
}

/** A fake add-on server: fetch(url, init) answering like bridge.py. */
function fakeBlender(opts = {}) {
  const st = {
    calls: [], store: new Map(), look: opts.look || null, applied: [], renders: 0,
    frame: { w: 64, h: 36 }, full: { w: 1920, h: 1080 }, hold: null, next: null
  };
  const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
  function initPayload() {
    return {
      info: { docName: 'machine.blend', layerName: 'Scene › ChimeraFX', width: st.full.w, height: st.full.h, reedit: !!st.look, preview: 'preview 50%' },
      look: st.look, settings: { lastLook: null },
      image: { width: st.frame.w, height: st.frame.h, url: '/api/image?v=' + (st.renders + 1) }
    };
  }
  st.fetch = async function (url, init = {}) {
    const u = new URL(url, 'http://127.0.0.1:5555');
    const method = init.method || 'GET', headers = init.headers || {};
    const call = { path: u.pathname + u.search, method, token: headers['X-ChimeraFX-Session'], body: init.body ? JSON.parse(init.body) : undefined };
    st.calls.push(call);
    if (st.hold) { const h = st.hold; st.hold = null; return h(call, init); }
    if (st.next) { const n = st.next; st.next = null; return n(call); }
    if (call.token !== TOKEN) return json(403, { ok: false, error: 'This ChimeraFX Studio window is no longer connected to Blender: Edit Look… opened a newer one.' });
    const key = u.searchParams.get('key');
    switch (u.pathname) {
      case '/api/init': return json(200, initPayload());
      case '/api/image': return new Response(rgba(st.frame.w, st.frame.h), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
      case '/api/storage':
        if (method === 'PUT') { st.store.set(key, JSON.stringify(call.body.value)); return json(200, { ok: true }); }
        return json(200, { value: st.store.has(key) ? JSON.parse(st.store.get(key)) : null });
      case '/api/apply':
        st.applied.push(call.body);
        st.look = call.body.look;
        return json(200, { ok: true, message: 'Applied “' + call.body.look.name + '” to ChimeraFX in Blender: rendered on the 1920 × 1080 frame in 0.4 s.' });
      case '/api/render':
        st.renders += 1;
        st.frame = { w: 80, h: 45 };
        return json(200, initPayload());
      default: return json(404, { ok: false, error: 'Not found.' });
    }
  };
  return st;
}

/** The built Studio in a vm with the fake server; `document` throws (the bridge needs no DOM). */
function studio({ search = '?host=blender&session=' + TOKEN, blender = fakeBlender() } = {}) {
  for (const f of ['chimerafx-engine.js', 'chimerafx-ui.js']) assert.ok(existsSync(join(BUILDER, f)), 'dist/builder/' + f + ' is missing (run: node scripts/build.mjs)');
  const domAccess = [], timers = new Set();
  const document = new Proxy({}, {
    get(t, key) {
      if (typeof key === 'symbol') return undefined;
      if (key === 'readyState') return 'loading';
      if (key === 'addEventListener') return () => {};
      domAccess.push('document.' + String(key));
      throw new Error('DOM access: document.' + String(key));
    }
  });
  const sb = {
    console: { log() {}, info() {}, warn() {}, error: console.error },
    navigator: { platform: 'MacIntel', userAgent: 'node-blender-test' },
    location: { search, hash: '', href: 'http://127.0.0.1:5555/studio/index.html' + search, protocol: 'http:' },
    document,
    localStorage: { getItem() { throw new Error('the Blender host must not use localStorage'); }, setItem() { throw new Error('the Blender host must not use localStorage'); } },
    addEventListener() {}, removeEventListener() {},
    setTimeout(fn, ms) { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; },
    clearTimeout(t) { timers.delete(t); clearTimeout(t); },
    fetch: (u, i) => blender.fetch(u, i), AbortController,
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64'),
    TextEncoder, TextDecoder,
    ImageData: class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } },
    performance: { now: () => performance.now() }
  };
  sb.window = sb;
  sb.self = sb;
  vm.createContext(sb);
  for (const f of ['chimerafx-engine.js', 'chimerafx-ui.js']) vm.runInContext(readFileSync(join(BUILDER, f), 'utf8'), sb, { filename: f });
  const UI = sb.ChimeraFXUI, H = UI.host;
  const statuses = [];
  H.onStatus((s) => statuses.push(plain(s)));
  return { sb, UI, LS: sb.ChimeraFX, H, blender, statuses, domAccess, dispose() { timers.forEach((t) => clearTimeout(t)); timers.clear(); } };
}

test('Blender host: detected from ?host=blender; init reads the node (look, render size, the frame as RGBA8) with the token on every request', async () => {
  const look = { format: 'chimerafx.look', version: 2, name: 'Machine Teal', strength: 0.8, passes: [] };
  const env = studio({ blender: fakeBlender({ look }) });
  try {
    assert.equal(env.H.kind, 'blender');
    assert.equal(env.H.detect(), 'blender');
    const res = await env.H.init();
    assert.equal(res.info.host, 'blender');
    assert.equal(res.info.width, 1920);
    assert.equal(res.info.preview, 'preview 50%');
    assert.equal(res.look.name, 'Machine Teal', 'the node’s look comes back for a re-edit');
    assert.equal(res.image.width, 64);
    assert.equal(res.image.height, 36);
    assert.equal(res.image.full, false, 'a preview: Blender renders the full frame itself');
    assert.equal(res.image.data.length, 64 * 36 * 4);
    assert.deepEqual([...res.image.data.slice(0, 8)], [...rgba(64, 36).slice(0, 8)]);
    assert.deepEqual(env.blender.calls.map((c) => c.method + ' ' + c.path), ['GET /api/init', 'GET /api/image?v=1']);
    assert.ok(env.blender.calls.every((c) => c.token === TOKEN), 'every request carries the session token');
    const texts = env.statuses.map((s) => s.text);
    assert.ok(texts.includes('Connecting to Blender…') && texts.includes('Receiving the render from Blender…'), texts.join(' | '));
    assert.deepEqual(env.statuses[env.statuses.length - 1], { text: '', busy: false, phase: 'init' });
    assert.equal(env.H.passLayers(), false, 'no "Passes as separate layers" in Blender');
    assert.deepEqual(env.domAccess, [], 'the bridge never touches the DOM');
  } finally { env.dispose(); }
});

test('Blender host: storage goes to Blender’s folder (get, set, read), never to localStorage', async () => {
  const env = studio();
  try {
    assert.equal(await env.H.storage.get(env.H.KEYS.userLooks), null);
    assert.deepEqual(plain(await env.H.storage.read(env.H.KEYS.userLooks)), { state: 'absent', value: null, raw: null });
    const looks = [{ name: 'Night', passes: [] }, { name: 'Dust', passes: [] }];
    assert.equal(await env.H.storage.set(env.H.KEYS.userLooks, looks), true);
    const put = env.blender.calls.find((c) => c.method === 'PUT');
    assert.equal(put.path, '/api/storage?key=gfxr.userLooks');
    assert.deepEqual(put.body, { value: looks });
    assert.deepEqual(plain(await env.H.storage.get(env.H.KEYS.userLooks)), looks);
    assert.deepEqual(plain(await env.H.storage.read(env.H.KEYS.userLooks)), { state: 'ok', value: looks, raw: null });
    // A failed store says so (My Looks must never believe a save happened).
    env.blender.next = () => new Response(JSON.stringify({ ok: false, error: 'Disk full.' }), { status: 500 });
    const err = await env.H.storage.set('gfxr.settings', { a: 1 }).then(() => null, (e) => e);
    assert.match(err.message, /^Blender could not store it \(Disk full\.\)\.$/);
  } finally { env.dispose(); }
});

test('Blender host: Apply sends the look to the node and Blender’s answer ends it; one Apply at a time', async () => {
  const env = studio();
  try {
    await env.H.init();
    const look = { format: 'chimerafx.look', version: 2, name: 'Steel', strength: 1, passes: [{ id: 'p1', tools: [] }] };
    let release;
    env.blender.hold = (call, init) => new Promise((r) => { release = () => r(env.blender.fetch('/api/apply', init)); });
    const p = env.H.apply(look, { strengthMode: 'opacity' });
    await tick(5);
    const busy = env.statuses[env.statuses.length - 1];
    assert.equal(busy.busy, true);
    assert.equal(busy.phase, 'host');
    assert.match(busy.text, /^Rendering “Steel” in Blender…$/);
    const second = await env.H.apply(look).then(() => null, (e) => e);
    assert.match(second.message, /already running/);
    release();
    assert.equal(await p, true);
    const sent = env.blender.applied[0];
    assert.equal(sent.look.name, 'Steel');
    assert.deepEqual(sent.options, { strengthMode: 'opacity' });
    const done = env.statuses[env.statuses.length - 1];
    assert.deepEqual(done, { text: 'Applied “Steel” to ChimeraFX in Blender: rendered on the 1920 × 1080 frame in 0.4 s.', busy: false, phase: 'host' });
    assert.equal(env.H.blender.state().applying, false);
  } finally { env.dispose(); }
});

test('Blender host: Re-render asks Blender for a new frame and reads it like init', async () => {
  const env = studio();
  try {
    await env.H.init();
    const res = await env.H.reload();
    assert.equal(res.image.width, 80);
    assert.equal(res.image.data.length, 80 * 45 * 4);
    assert.equal(env.blender.renders, 1);
    assert.deepEqual(env.blender.calls.slice(-2).map((c) => c.method + ' ' + c.path), ['POST /api/render', 'GET /api/image?v=2']);
    assert.ok(env.statuses.some((s) => s.text === 'Rendering the preview in Blender…' && s.busy));
    assert.equal(env.H.blender.state().rendering, false);
  } finally { env.dispose(); }
});

test('Blender host: failures read as what happened (no session, a newer window, Blender gone, slow, a damaged frame)', async () => {
  // Opened without a session (a bookmarked URL).
  let env = studio({ search: '?host=blender' });
  try {
    const err = await env.H.init().then(() => null, (e) => e);
    assert.match(err.message, /isn’t connected to Blender/);
    assert.equal(env.blender.calls.length, 0, 'nothing is asked without a session');
  } finally { env.dispose(); }
  // A newer Edit Look… replaced this window: Blender's own words.
  env = studio({ search: '?host=blender&session=old-one' });
  try {
    const err = await env.H.init().then(() => null, (e) => e);
    assert.match(err.message, /no longer connected to Blender: Edit Look… opened a newer one/);
  } finally { env.dispose(); }
  // Blender quit: fetch fails with a TypeError.
  env = studio();
  try {
    env.blender.next = () => Promise.reject(new TypeError('fetch failed'));
    const err = await env.H.apply({ name: 'X' }).then(() => null, (e) => e);
    assert.match(err.message, /^Blender is not reachable\. Is it still open, with the ChimeraFX add-on enabled\?/);
    assert.equal(env.H.blender.state().applying, false, 'a failed Apply can be retried');
  } finally { env.dispose(); }
  // No answer in time.
  env = studio();
  try {
    env.H.blender.timing.request = 40;
    env.blender.next = (call) => new Promise(() => {});
    const err = await env.H.storage.get('gfxr.settings').then(() => null, (e) => e);
    assert.match(err.message, /^Blender did not answer in time \(\/api\/storage\)\.$/);
    assert.equal(env.H.blender.state().requests, 0);
  } finally { env.dispose(); }
  // A frame whose size doesn't match what init announced.
  env = studio();
  try {
    const orig = env.blender.fetch;
    env.blender.fetch = async (u, i) => (String(u).startsWith('/api/image') ? new Response(new Uint8Array(10)) : orig(u, i));
    const err = await env.H.init().then(() => null, (e) => e);
    assert.match(err.message, /^Blender sent 10 bytes for a 64 × 36 image/);
  } finally { env.dispose(); }
  // Reload works in Photopea, Blender and the Craft apps only.
  env = studio({ search: '' });
  try {
    assert.equal(env.H.kind, 'browser');
    const err = await env.H.reload().then(() => null, (e) => e);
    assert.match(err.message, /Photopea, Blender and the Craft apps only/);
  } finally { env.dispose(); }
});

test('Studio app in Blender: Apply posts the current look; Re-render shows the new frame at the render’s size', async () => {
  const env = domSandbox(ROOT, { width: 1440, height: 900 });
  const blender = fakeBlender();
  env.sb.location.search = '?host=blender&session=' + TOKEN;
  env.sb.fetch = (u, i) => blender.fetch(u, i);
  env.sb.AbortController = AbortController;
  env.run(join(BUILDER, 'chimerafx-engine.js'));
  env.run(join(BUILDER, 'chimerafx-ui.js'));
  const UI = env.sb.ChimeraFXUI, doc = env.document;
  try {
    UI.dom.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    UI.state.init(null);
    assert.equal(UI.host.detect(), 'blender');
    const res = await UI.host.init();
    UI.renderer.setImage({ width: res.image.width, height: res.image.height, data: res.image.data, sourceWidth: 1920, sourceHeight: 1080 });
    // Re-render first: while an Apply waits for Blender's answer, Re-render waits too (the
    // answer, a host status, ends the Apply through the status handler boot() registers).
    UI.app.reloadFromHost();
    for (let i = 0; i < 100 && UI.renderer.source && UI.renderer.source.width !== 80; i++) await tick(5);
    assert.equal(UI.renderer.source.width, 80, 'the new frame is shown');
    assert.equal(UI.renderer.source.sourceWidth, 1920, 'at the render’s size (spatial tools preview at the right scale)');
    UI.state.addTool('exposure', undefined, undefined, { stops: 0.5 });
    UI.app.apply();
    for (let i = 0; i < 50 && !blender.applied.length; i++) await tick(5);
    assert.equal(blender.applied.length, 1, 'Apply posted the look');
    assert.equal(blender.applied[0].look.passes[0].tools[0].type, 'exposure');
  } finally { env.dispose(); }
});
