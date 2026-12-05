// The Craft bridge (craft/bridge.mjs) and ChimeraFX Studio's 'craft' host (ui/src/10-host.js):
// the server only answers its own Studio window (Host check, the session token, no CORS, no path
// out of the Studio folder), keeps My Looks, signals a closed window; then the built Studio
// (dist/builder) runs in a vm whose fetch goes to a real bridge — first with a scripted adapter,
// then end to end with the PhotoCraft adapter and the stand-in PhotoCraft
// (tests/_photocraft-fake.mjs): init shows the layer, Apply adds the clipped layer, Reload reads
// it again.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { loadEngine } from './_load.mjs';
import { startBridge, previewOf, BridgeError } from '../craft/bridge.mjs';
import { photocraftAdapter } from '../craft/photocraft.mjs';
import { FakePhotoCraft } from './_photocraft-fake.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const LS = loadEngine();
let tmp;
before(() => { tmp = mkdtempSync(join(tmpdir(), 'cfx-bridge-test-')); });
after(() => rmSync(tmp, { recursive: true, force: true }));

function rgba8(w, h) {
  const d = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { d[i * 4] = (i * 5) & 255; d[i * 4 + 1] = 100; d[i * 4 + 2] = 200; d[i * 4 + 3] = 255; }
  return d;
}

/** A scripted adapter: what the bridge asked, and what it answers. */
function scripted(opts = {}) {
  const st = { reads: 0, applied: [] };
  return Object.assign(st, {
    id: opts.id || 'photocraft', name: opts.name || 'PhotoCraft',
    async read() { st.reads += 1; return { info: { docName: 'Doc.psd', layerName: 'Layer ' + st.reads, width: 3000, height: 2000, bitDepth: 16 }, image: { width: 30, height: 20, depth: 8, data: rgba8(30, 20) }, look: opts.look || null }; },
    async apply(look) { st.applied.push(look); if (opts.failApply) throw new BridgeError(opts.failApply, 409); return { message: `Added “ChimeraFX · ${look.name}”.` }; },
  });
}

/** One raw HTTP request (node:http, so the Host header can be anything). */
function raw(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

test('bridge: only its own Studio window gets answers (Host, session token, no CORS, nothing outside the Studio folder)', async () => {
  const byes = [];
  const b = await startBridge({ adapter: scripted(), studioDir: BUILDER, storageDir: join(tmp, 's1'), onBye: () => byes.push(1) });
  try {
    const H = (extra) => Object.assign({ Host: `127.0.0.1:${b.port}`, 'X-ChimeraFX-Session': b.token }, extra || {});
    assert.match(b.url, /^http:\/\/127\.0\.0\.1:\d+\/studio\/index\.html\?host=craft&app=photocraft&session=[0-9a-f]{48}$/);
    let r = await raw(b.port, { path: '/api/init', headers: H() });
    assert.equal(r.status, 200);
    const init = JSON.parse(r.body);
    assert.equal(init.info.appName, 'PhotoCraft');
    assert.equal(init.info.app, 'photocraft');
    assert.deepEqual([init.image.width, init.image.height], [30, 20]);
    assert.equal((await raw(b.port, { path: '/api/ping', headers: H() })).status, 204);
    assert.equal((await raw(b.port, { path: '/api/ping', headers: { Host: `127.0.0.1:${b.port}` } })).status, 403, 'pings need the token too');
    r = await raw(b.port, { path: init.image.url, headers: H() });
    assert.equal(r.body.length, 30 * 20 * 4);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal((await raw(b.port, { path: '/api/init', headers: H({ Host: 'attacker.example' }) })).status, 403, 'DNS rebinding: wrong Host');
    assert.equal((await raw(b.port, { path: '/api/init', headers: H({ 'X-ChimeraFX-Session': 'x' }) })).status, 403, 'wrong token');
    assert.match(JSON.parse((await raw(b.port, { path: '/api/init', headers: { Host: `127.0.0.1:${b.port}` } })).body).error, /no longer connected to PhotoCraft/);
    assert.equal((await raw(b.port, { method: 'OPTIONS', path: '/api/apply', headers: H() })).status, 403, 'no CORS preflight is ever approved');
    assert.equal((await raw(b.port, { path: '/studio/../package.json', headers: H() })).status, 404);
    assert.equal((await raw(b.port, { path: '/studio/%2e%2e/%2e%2e/package.json', headers: H() })).status, 404);
    assert.equal((await raw(b.port, { path: '/studio/%E0%A4%A', headers: H() })).status, 400, 'a malformed escape is an answer, not a crash');
    assert.equal((await raw(b.port, { path: '/api/init', headers: H() })).status, 200, 'still serving');
    assert.equal((await raw(b.port, { path: '/studio/index.html', headers: H() })).status, 200);
    assert.equal((await raw(b.port, { path: '/', headers: H() })).headers.location, '/studio/index.html');
    // Storage: keys are checked, values kept as JSON files.
    assert.equal((await raw(b.port, { method: 'PUT', path: '/api/storage?key=../x', headers: H(), body: { value: 1 } })).status, 400);
    assert.equal((await raw(b.port, { method: 'PUT', path: '/api/storage?key=chimerafx.test', headers: H(), body: { value: { a: [1, 2] } } })).status, 200);
    assert.deepEqual(JSON.parse((await raw(b.port, { path: '/api/storage?key=chimerafx.test', headers: H() })).body), { value: { a: [1, 2] } });
    assert.ok(existsSync(join(tmp, 's1', 'chimerafx.test.json')));
    // Apply: the adapter's answer; a refusal comes back as its message.
    r = await raw(b.port, { method: 'POST', path: '/api/apply', headers: H({ 'Content-Type': 'application/json' }), body: { look: { name: 'L', passes: [] } } });
    assert.deepEqual(JSON.parse(r.body), { ok: true, message: 'Added “ChimeraFX · L”.' });
    assert.equal((await raw(b.port, { method: 'POST', path: '/api/apply', headers: H(), body: {} })).status, 400);
    // The window closing: the token travels in the query (a beacon can't set headers).
    assert.equal((await raw(b.port, { method: 'POST', path: '/api/bye?session=nope', headers: H() })).status, 204);
    assert.equal(byes.length, 0);
    await raw(b.port, { method: 'POST', path: '/api/bye?session=' + b.token, headers: H() });
    assert.equal(byes.length, 1);
  } finally { await b.close(); }
});

test('bridge: the Studio’s preview is at most 1600 px, averaged without transparent pixels bleeding in', () => {
  const W = 4000, H = 10, d = new Uint16Array(W * H * 4);
  for (let i = 0; i < W * H; i++) { const x = i % W; d[i * 4] = x % 2 ? 65535 : 0; d[i * 4 + 3] = x % 2 ? 65535 : 0; }
  const p = previewOf({ width: W, height: H, depth: 16, data: d });
  assert.equal(p.width, 1600);
  assert.equal(p.height, 4);
  const small = previewOf({ width: 30, height: 20, depth: 8, data: new Uint8Array(30 * 20 * 4).fill(9) });
  assert.deepEqual([small.width, small.height, small.data[0]], [30, 20, 9], 'small images pass unchanged');
  assert.equal(p.data[0], 255, 'only the opaque white pixels count for the colour');
  assert.ok(p.data[3] > 100 && p.data[3] < 160, 'coverage is the average');
});

// --- the built Studio, in a vm, talking to a real bridge ------------------------------------
function studio(bridge, search) {
  for (const f of ['chimerafx-engine.js', 'chimerafx-ui.js']) assert.ok(existsSync(join(BUILDER, f)), 'dist/builder/' + f + ' is missing (run: node scripts/build.mjs)');
  const base = `http://127.0.0.1:${bridge.port}`;
  const timers = new Set(), listeners = {}, beacons = [];
  const document = new Proxy({}, { get(t, k) { if (k === 'readyState') return 'loading'; if (k === 'addEventListener') return () => {}; if (typeof k === 'symbol') return undefined; throw new Error('DOM access: document.' + String(k)); } });
  const sb = {
    console: { log() {}, info() {}, warn() {}, error: console.error },
    navigator: { platform: 'MacIntel', userAgent: 'node-craft-test', sendBeacon: (u) => { beacons.push(u); return true; } },
    location: { search, hash: '', href: base + '/studio/index.html' + search, protocol: 'http:' },
    document,
    localStorage: { getItem() { throw new Error('the Craft host must not use localStorage'); }, setItem() { throw new Error('the Craft host must not use localStorage'); } },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); }, removeEventListener() {},
    setTimeout(fn, ms) { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; },
    clearTimeout(t) { timers.delete(t); clearTimeout(t); },
    fetch: (u, i) => fetch(new URL(u, base), i), AbortController,
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64'),
    TextEncoder, TextDecoder,
    ImageData: class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } },
    performance: { now: () => performance.now() },
  };
  sb.window = sb; sb.self = sb;
  vm.createContext(sb);
  for (const f of ['chimerafx-engine.js', 'chimerafx-ui.js']) vm.runInContext(readFileSync(join(BUILDER, f), 'utf8'), sb, { filename: f });
  const H = sb.ChimeraFXUI.host, statuses = [];
  H.onStatus((s) => statuses.push(JSON.parse(JSON.stringify(s))));
  return { H, statuses, listeners, beacons, dispose() { timers.forEach((t) => clearTimeout(t)); timers.clear(); } };
}

test('Studio as a Craft host: ?host=craft&app=photocraft reads through the bridge, applies with its message, reloads, keeps My Looks there', async () => {
  const look = { format: 'chimerafx.look', version: 2, name: 'From Layer', strength: 1, passes: [] };
  const ad = scripted({ look });
  const b = await startBridge({ adapter: ad, studioDir: BUILDER, storageDir: join(tmp, 's2') });
  const env = studio(b, `?host=craft&app=photocraft&session=${b.token}`);
  try {
    assert.equal(env.H.kind, 'craft');
    assert.equal(env.H.appName(), 'PhotoCraft');
    assert.equal(env.H.craft.isFile(), false);
    const res = await env.H.init();
    assert.equal(res.info.host, 'craft');
    assert.equal(res.info.layerName, 'Layer 1');
    assert.equal(res.info.width, 3000, 'the full size, for sizes in the Studio');
    assert.equal(res.image.width, 30);
    assert.equal(res.image.data.length, 30 * 20 * 4);
    assert.equal(res.look.name, 'From Layer');
    assert.ok(env.statuses.some((s) => /Connecting to PhotoCraft/.test(s.text)));
    await env.H.storage.set('gfxr.userLooks', [{ name: 'Mine' }]);
    assert.deepEqual(await env.H.storage.get('gfxr.userLooks'), [{ name: 'Mine' }]);
    assert.deepEqual((await env.H.storage.read('gfxr.userLooks')).state, 'ok');
    assert.equal(await env.H.apply({ name: 'Teal', passes: [] }, { strengthMode: 'opacity' }), true);
    assert.equal(ad.applied[0].name, 'Teal');
    const done = env.statuses[env.statuses.length - 1];
    assert.equal(done.phase, 'host');
    assert.equal(done.busy, false);
    assert.equal(done.text, 'Added “ChimeraFX · Teal”.');
    const again = await env.H.reload();
    assert.equal(again.info.layerName, 'Layer 2');
    // The window closing tells the bridge.
    for (const fn of env.listeners.pagehide || []) fn();
    assert.deepEqual(env.beacons, ['/api/bye?session=' + b.token]);
  } finally { env.dispose(); await b.close(); }
});

test('Studio as a Craft host: a refused Apply and a vanished bridge read as what happened; file mode names the file', async () => {
  const b = await startBridge({ adapter: scripted({ failApply: 'The layer is gone.' }), studioDir: BUILDER, storageDir: join(tmp, 's3') });
  let env = studio(b, `?host=craft&app=photocraft&session=${b.token}`);
  try {
    await env.H.init();
    await assert.rejects(env.H.apply({ name: 'X', passes: [] }, {}), /The layer is gone\./);
  } finally { env.dispose(); await b.close(); }
  env = studio(b, `?host=craft&app=photocraft&session=${b.token}`);
  try {
    await assert.rejects(env.H.init(), /ChimeraFX bridge for PhotoCraft isn’t running any more/);
  } finally { env.dispose(); }
  const f = await startBridge({ adapter: Object.assign(scripted({ id: 'file', name: 'File' }), { async read() { return { info: { docName: 'IMG_1-Edit.tif', width: 30, height: 20, bitDepth: 16 }, image: { width: 30, height: 20, depth: 8, data: rgba8(30, 20) } }; } }), studioDir: BUILDER, storageDir: join(tmp, 's4') });
  env = studio(f, `?host=craft&app=file&session=${f.token}`);
  try {
    assert.equal(env.H.craft.isFile(), true);
    await env.H.init();
    assert.equal(env.H.appName(), 'IMG_1-Edit.tif');
    await env.H.apply({ name: 'Y', passes: [] }, {});
    assert.ok(env.statuses.some((s) => /writing it into IMG_1-Edit\.tif/.test(s.text)));
  } finally { env.dispose(); await f.close(); }
});

test('end to end: Studio → bridge → PhotoCraft adapter → (stand-in) PhotoCraft: the layer comes in, the look goes back as a clipped layer', async () => {
  const fake = new FakePhotoCraft({ settingsDir: join(tmp, 'pc-settings'), agentFolder: join(tmp, 'pc-agents'), prefs: { 'integrations.readRoot': join(tmp, 'pc-agents'), 'integrations.writeRoot': join(tmp, 'pc-agents') } });
  await fake.start();
  process.env.PHOTOCRAFT_CONFIG_DIR = fake.settingsDir;
  const W = 64, H = 40;
  const data = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) { data[i * 4] = i & 255; data[i * 4 + 1] = (i >> 2) & 255; data[i * 4 + 2] = 90; data[i * 4 + 3] = (i % W) < 6 ? 0 : 255; }
  const doc = fake.addDocument({ name: 'Bike.psd', width: W, height: H, depth: 8, layers: [{ name: 'Bike', data, bounds: [6, 0, W - 6, H] }, { name: 'Background' }] });
  const adapter = photocraftAdapter({ LS });
  const b = await startBridge({ adapter, studioDir: BUILDER, storageDir: join(tmp, 's5'), lutCache: new LS.LRU(8) });
  const env = studio(b, `?host=craft&app=photocraft&session=${b.token}`);
  try {
    const res = await env.H.init();
    assert.equal(res.info.docName, 'Bike.psd');
    assert.equal(res.info.layerName, 'Bike');
    assert.equal(res.info.clipToSource, true);
    assert.deepEqual(Array.from(res.image.data.slice(6 * 4, 6 * 4 + 4)), Array.from(data.slice(6 * 4, 6 * 4 + 4)));
    const look = { format: 'chimerafx.look', version: 2, name: 'Warm', strength: 0.4, passes: [{ tools: [{ type: 'warmCool', params: {} }, { type: 'grain', params: {} }] }] };
    await env.H.apply(look, { strengthMode: 'opacity' });
    const done = env.statuses[env.statuses.length - 1];
    assert.match(done.text, /Added “ChimeraFX · Warm” to “Bike.psd”, clipped to “Bike”, at 40% opacity\./);
    assert.deepEqual(doc.layers.map((l) => l.name), ['ChimeraFX · Warm', 'Bike', 'Background']);
    assert.equal(doc.layers[0].opacity, 0.4);
    assert.equal(fake.docs.length, 1);
  } finally {
    env.dispose(); adapter.close(); await b.close(); await fake.stop();
    delete process.env.PHOTOCRAFT_CONFIG_DIR;
  }
});
