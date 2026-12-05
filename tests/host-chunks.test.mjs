// Large plugin -> page answers in Photoshop mode (ui/src/10-host.js; docs/PHOTOSHOP.md).
// Plugin -> page messages are injected as script, so the plugin sends an RPC answer whose JSON
// is over ~1 MB as cfx:response-chunk messages { id, index, count, data }: slices of the JSON
// text of the cfx:response (photoshop/lib/studio.js; tests/plugin.test.mjs covers that side).
// Here the built Studio runs headless in a vm: request() must settle from the slices, and the
// built-in mock plugin (?host=photoshop in a browser tab) must answer the same way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const CHUNK = 1024 * 1024;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const plain = (v) => JSON.parse(JSON.stringify(v)); // copy out of the vm realm

/**
 * The built Studio in a vm with no DOM. `uxpHost` stands in for the plugin bridge; without it
 * (and with ?host=photoshop, not framed) the Studio installs its built-in mock plugin, whose
 * replies come back through window.postMessage.
 */
function studio({ search = '', uxpHost, storage } = {}) {
  for (const f of ['chimerafx-engine.js', 'chimerafx-ui.js']) assert.ok(existsSync(join(BUILDER, f)), 'dist/builder/' + f + ' is missing (run: node scripts/build.mjs)');
  const listeners = [];
  const timers = new Set();
  const delivered = [];
  const store = storage || new Map();
  const document = new Proxy({}, {
    get(t, key) {
      if (typeof key === 'symbol') return undefined;
      if (key === 'readyState') return 'loading';
      if (key === 'addEventListener') return () => {};
      throw new Error('DOM access: document.' + String(key));
    }
  });
  const sb = {
    console: { log() {}, info() {}, warn() {}, error: console.error },
    navigator: { platform: 'MacIntel', userAgent: 'node-host-chunks-test' },
    location: { search, hash: '', href: 'http://127.0.0.1:4317/ui/index.html' + search, protocol: 'http:' },
    document,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } },
    addEventListener(type, fn) { listeners.push({ type, fn }); },
    removeEventListener(type, fn) { const i = listeners.findIndex((l) => l.type === type && l.fn === fn); if (i >= 0) listeners.splice(i, 1); },
    setTimeout(fn, ms) { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); if (t.unref) t.unref(); timers.add(t); return t; },
    clearTimeout(t) { timers.delete(t); clearTimeout(t); },
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64'),
    // The mock plugin's replies: a window 'message' event, delivered later like a real one.
    postMessage(data) { const copy = structuredClone(data); sb.setTimeout(() => message(copy), 0); },
  };
  function message(data) {
    delivered.push(data);
    listeners.filter((l) => l.type === 'message').forEach((l) => l.fn({ type: 'message', data }));
  }
  if (uxpHost) sb.uxpHost = uxpHost;
  sb.window = sb;
  sb.self = sb;
  sb.parent = sb;
  vm.createContext(sb);
  for (const f of ['chimerafx-engine.js', 'chimerafx-ui.js']) vm.runInContext(readFileSync(join(BUILDER, f), 'utf8'), sb, { filename: f });
  return {
    sb, H: sb.ChimeraFXUI.host, store, delivered,
    /** Delivers a plugin -> page message the way the WebView does. */
    message,
    dispose() { timers.forEach((t) => clearTimeout(t)); timers.clear(); }
  };
}

/** Slices like the plugin's: at most `size` characters, never between the halves of a surrogate pair. */
function slices(text, size) {
  const out = [];
  for (let at = 0; at < text.length;) {
    let end = Math.min(text.length, at + size);
    if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end -= 1;
    out.push(text.slice(at, end));
    at = end;
  }
  return out;
}

/** A ~3 MB look file text: escapes (quotes, backslashes, line breaks) and characters outside the BMP. */
function bigText() {
  let text = '';
  const piece = '{"b64": "QUJD\\\\RA==",\n "title": "Teal \u{1F3AC}"}\r\n' + 'x'.repeat(300);
  while (text.length < 3 * CHUNK) text += piece;
  return text;
}

test('Photoshop mode: request() settles from cfx:response-chunk slices (any order, second copies, JSON strings)', { timeout: 20000 }, async () => {
  const sent = [];
  const s = studio({ uxpHost: { postMessage(msg) { sent.push(plain(msg)); } } });
  try {
    assert.equal(s.H.kind, 'photoshop');
    const text = bigText();
    // Look > Import look...: file.open answered in slices.
    const opened = s.H.openFile({ accept: ['.cfxlook', '.json'] });
    const req = sent.filter((m) => m.type === 'cfx:request').pop();
    assert.equal(req.method, 'file.open');
    const json = JSON.stringify({ type: 'cfx:response', id: req.id, result: { name: 'Big stack.cfxlook', text } });
    // Small slices so that cuts land inside escape sequences too.
    const parts = slices(json, 400000);
    assert.ok(parts.length >= 8);
    const chunk = (i, data = parts[i]) => ({ type: 'cfx:response-chunk', id: req.id, index: i, count: parts.length, data });
    s.message(chunk(2));
    s.message(JSON.stringify(chunk(0)));                     // a JSON string, as some bridges deliver
    s.message(chunk(0, '{"oops": '));                        // a second copy of index 0 is ignored
    s.message(JSON.stringify(JSON.stringify(chunk(1))));     // double-encoded
    s.message({ type: 'cfx:response-chunk', id: 'r-nobody', index: 0, count: 2, data: '{' }); // not ours
    for (let i = parts.length - 1; i >= 3; i--) s.message(chunk(i));
    const file = plain(await opened);
    assert.equal(file.name, 'Big stack.cfxlook');
    assert.ok(file.text === text, 'the identical text');
    // Late copies after the answer settled change nothing.
    assert.doesNotThrow(() => s.message(chunk(0)));

    // An error answer can come in slices too, and small answers are unchanged.
    const failing = s.H.request('file.open', {}, 60000);
    const id2 = sent.filter((m) => m.type === 'cfx:request').pop().id;
    const err = slices(JSON.stringify({ type: 'cfx:response', id: id2, error: 'Disk on fire ' + 'x'.repeat(50) }), 20);
    err.forEach((data, i) => s.message({ type: 'cfx:response-chunk', id: id2, index: i, count: err.length, data }));
    await assert.rejects(failing, /^Error: Disk on fire x+$/);
    const small = s.H.request('storage.get', { key: 'gfxr.settings' }, 60000);
    const id3 = sent.filter((m) => m.type === 'cfx:request').pop().id;
    s.message({ type: 'cfx:response', id: id3, result: { strengthMode: 'bake' } });
    assert.deepEqual(plain(await small), { strengthMode: 'bake' });

    // Slices that don't join into JSON fail the request with a message instead of hanging.
    const broken = s.H.request('file.open', {}, 60000);
    const id4 = sent.filter((m) => m.type === 'cfx:request').pop().id;
    s.message({ type: 'cfx:response-chunk', id: id4, index: 0, count: 2, data: '{"type": "cfx:resp' });
    s.message({ type: 'cfx:response-chunk', id: id4, index: 1, count: 2, data: 'onse", "result": ' });
    await assert.rejects(broken, /arrived damaged \(2 parts\)/);
  } finally { s.dispose(); }
});

test('Photoshop mode: slices of a request that timed out are dropped', { timeout: 20000 }, async () => {
  const sent = [];
  const s = studio({ uxpHost: { postMessage(msg) { sent.push(plain(msg)); } } });
  try {
    const late = s.H.request('file.open', {}, 30);
    const id = sent.filter((m) => m.type === 'cfx:request').pop().id;
    s.message({ type: 'cfx:response-chunk', id, index: 0, count: 2, data: '{"type": "cfx:response", ' });
    await assert.rejects(late, /did not answer "file.open" in time/);
    s.message({ type: 'cfx:response-chunk', id, index: 1, count: 2, data: '"id": "' + id + '", "result": 1}' });
    await tick(5);
  } finally { s.dispose(); }
});

test('the built-in mock plugin (?host=photoshop in a browser tab) sends large answers as slices too', { timeout: 20000 }, async () => {
  const store = new Map();
  // A stored value whose answer is ~2.5 MB of JSON, with characters outside the BMP.
  const big = { looks: Array.from({ length: 2500 }, (_, i) => ({ name: 'Look ' + i + ' \u{1F3AC}', notes: 'n'.repeat(1000) })) };
  store.set('gfxr.mock.gfxr.userLooks', JSON.stringify(big));
  store.set('gfxr.mock.gfxr.settings', JSON.stringify({ strengthMode: 'opacity' }));
  const s = studio({ search: '?host=photoshop', storage: store });
  try {
    const res = await s.H.init();
    assert.equal(s.H.isMock, true);
    assert.ok(res.image && res.image.width > 0, 'the mock sent its image');
    const got = await s.H.storage.get('gfxr.userLooks');
    assert.deepEqual(plain(got), big);
    const parts = s.delivered.filter((m) => m.type === 'cfx:response-chunk');
    assert.ok(parts.length >= 3, parts.length + ' slices');
    assert.ok(parts.every((m) => m.count === parts.length && typeof m.data === 'string' && m.data.length <= CHUNK));
    assert.deepEqual(parts.map((m) => m.index), parts.map((m, i) => i));
    for (const m of parts) assert.ok(!/^[\udc00-\udfff]|[\ud800-\udbff]$/.test(m.data), 'every slice is well-formed text');
    assert.ok(!s.delivered.some((m) => m.type === 'cfx:response' && m.id === parts[0].id), 'no unchunked copy');
    // Small answers stay one cfx:response.
    const before = s.delivered.length;
    assert.deepEqual(plain(await s.H.storage.get('gfxr.settings')), { strengthMode: 'opacity' });
    assert.deepEqual(s.delivered.slice(before).map((m) => m.type), ['cfx:response']);
  } finally { s.dispose(); }
});

test('the built-in mock plugin answers storage.set like browser mode: false when the value only reached memory, a full storage rejects', { timeout: 20000 }, async () => {
  // localStorage whose setItem can be made to throw (the mock plugin keeps its store there).
  const store = new (class extends Map { set(k, v) { if (this.fail) throw this.fail(); return super.set(k, v); } })();
  const s = studio({ search: '?host=photoshop', storage: store });
  try {
    await s.H.init();
    assert.equal(s.H.isMock, true);
    assert.equal(await s.H.storage.set('gfxr.settings', { a: 1 }), true, 'stored: true');
    assert.equal(store.get('gfxr.mock.gfxr.settings'), '{"a":1}');
    // The browser refuses storage: the mock keeps the value in memory and answers false.
    store.fail = () => Object.assign(new Error('Access is denied for this document.'), { name: 'SecurityError', code: 18 });
    assert.equal(await s.H.storage.set('gfxr.session', { s: 1 }), false, 'only kept in memory: false, as in browser mode');
    assert.deepEqual(plain(await s.H.storage.get('gfxr.session')), { s: 1 }, 'get finds it for the rest of the session');
    assert.equal(store.has('gfxr.mock.gfxr.session'), false, 'not stored');
    // A full storage still rejects, marked quota.
    store.fail = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError', code: 22 });
    const err = await s.H.storage.set('gfxr.settings', { a: 2 }).then(() => null, (e) => e);
    assert.ok(err && err.quota === true && /storage is full/.test(err.message), 'a full storage rejects, marked quota');
    store.fail = null;
    assert.equal(await s.H.storage.set('gfxr.settings', { a: 3 }), true);
    assert.equal(store.get('gfxr.mock.gfxr.settings'), '{"a":3}');
  } finally { s.dispose(); }
});
