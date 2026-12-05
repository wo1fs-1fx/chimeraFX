/*
 * The local server ChimeraFX Studio talks to when it edits a look for a Craft app
 * (ui/src/10-host.js, kind 'craft'; docs/CRAFT.md). It is the Blender add-on's bridge
 * (blender/chimerafx/bridge.py) in Node: the Studio's files and a small JSON API on 127.0.0.1,
 * on a port the system picks.
 *
 * The Studio opens at /studio/index.html?host=craft&session=<token>; every /api/ request must
 * carry that token in the X-ChimeraFX-Session header: another web page can't read it, and a
 * cross-site request can't send the header without a CORS preflight this server never
 * approves. Requests whose Host isn't this server are refused (DNS rebinding).
 *
 *   GET  /api/init            -> { info, look, settings, image: { width, height, url } | null }
 *   GET  /api/image?v=N       -> the preview: raw RGBA8, straight alpha, top row first
 *   GET  /api/storage?key=K   -> { value }       (My Looks, the Studio's settings)
 *   PUT  /api/storage?key=K   <- { value }  -> { ok: true }
 *   POST /api/apply           <- { look, options }  -> { ok, message }
 *   POST /api/render          -> reads the image from the app again, then answers like /api/init
 *   GET  /api/ping            -> 204: the Studio window is still open (every minute)
 *   POST /api/bye?session=T   <- the Studio window is closing (navigator.sendBeacon, which can't
 *                                set a header: the token is in the query for this one route). The
 *                                program that started the bridge decides whether to quit (onBye).
 *                                Not every browser sends it (a closing webview may not), so the
 *                                pings are what tells for sure that the window is gone.
 *
 * What the image is and what Apply does is the adapter's (craft/photocraft.mjs):
 *   adapter.name                         'PhotoCraft'
 *   adapter.read()      -> { info, image: { width, height, depth, data (RGBA 8/16) } | null, look }
 *   adapter.apply(look, options, ctx)  -> { message }   ctx: { render(src, look) }
 */
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { extname, join, sep } from 'node:path';
import { spawn } from 'node:child_process';

export const HEADER = 'x-chimerafx-session';
export const PREVIEW_EDGE = 1600;       // like the Photoshop plugin's proxy (photoshop/lib/psio.js)
const MAX_BODY = 256 * 1024 * 1024;     // a look pack with several 65-point LUTs is tens of MB
const KEY_RE = /^[A-Za-z0-9._-]{1,80}$/;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
};

export class BridgeError extends Error {
  constructor(message, status) { super(message); this.name = 'BridgeError'; this.status = status || 400; }
}

/**
 * RGBA (8 or 16 bit) -> RGBA8 at most `maxEdge` on its long side (box filter), for the Studio.
 * Returns { width, height, data: Uint8Array }.
 */
export function previewOf(img, maxEdge = PREVIEW_EDGE) {
  const { width: W, height: H, depth, data } = img;
  const s = Math.min(1, maxEdge / Math.max(W, H));
  const w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
  const out = new Uint8Array(w * h * 4);
  const shift = depth === 16 ? 1 / 257 : 1;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * H) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * H) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * W) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * W) / w));
      // Average premultiplied, so transparent pixels don't bleed their colour.
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * W + xx) * 4, al = data[i + 3] * shift;
          r += data[i] * shift * al; g += data[i + 1] * shift * al; b += data[i + 2] * shift * al; a += al; n++;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
      out[o + 3] = Math.round(a / n);
    }
  }
  return { width: w, height: h, data: out };
}

/** A folder of JSON values, one file per key (the Studio's My Looks and settings). */
export class Storage {
  constructor(dir) { this.dir = dir; }
  path(key) {
    if (!KEY_RE.test(String(key || ''))) throw new BridgeError('Bad storage key.');
    return join(this.dir, key + '.json');
  }
  get(key) {
    const p = this.path(key);
    if (!existsSync(p)) return null;
    try { return JSON.parse(readFileSync(p, 'utf8')); } catch (e) { throw new BridgeError(`The stored ${key} can’t be read (${e.message}).`, 500); }
  }
  set(key, value) {
    const p = this.path(key);
    mkdirSync(this.dir, { recursive: true });
    const tmp = p + '.' + process.pid + '.tmp';
    writeFileSync(tmp, JSON.stringify(value === undefined ? null : value));
    renameSync(tmp, p);   // atomic: a crash never leaves half a My Looks behind
  }
}

function sameToken(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/**
 * Starts the server. opts: { adapter, studioDir, storageDir, lutCache, log, onBye, port }.
 * Resolves { port, token, url, state, close() }.
 */
export function startBridge(opts) {
  const { adapter, studioDir } = opts;
  const storage = new Storage(opts.storageDir);
  const log = opts.log || (() => {});
  const token = randomBytes(24).toString('hex');
  const state = { preview: null, serial: 0, busy: false, last: Date.now(), byeAt: 0 };
  let port = 0;

  const send = (res, status, body, type, extra) => {
    const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
    res.writeHead(status, Object.assign({
      'Content-Type': type || 'application/json', 'Content-Length': buf.length, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    }, extra || {}));
    res.end(res.req.method === 'HEAD' ? undefined : buf);
  };
  const json = (res, status, obj) => send(res, status, JSON.stringify(obj));
  const fail = (res, status, message) => json(res, status, { ok: false, error: message });

  const readBody = (req) => new Promise((resolve, reject) => {
    const n = Number(req.headers['content-length'] || 0);
    if (n > MAX_BODY) { reject(new BridgeError(`That is too large to send to ${adapter.name} (${n >> 20} MB).`, 413)); return; }
    const parts = [];
    let got = 0;
    req.on('data', (d) => { got += d.length; if (got > MAX_BODY) { reject(new BridgeError('Request too large.', 413)); req.destroy(); } else parts.push(d); });
    req.on('end', () => {
      const raw = Buffer.concat(parts).toString('utf8');
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(new BridgeError('The request isn’t JSON.')); }
    });
    req.on('error', reject);
  });

  /** One read from the app -> the /api/init answer (the preview is kept for /api/image). */
  const load = async () => {
    const r = await adapter.read();
    let image = null;
    if (r.image) {
      state.preview = previewOf(r.image);
      state.serial += 1;
      image = { width: state.preview.width, height: state.preview.height, url: '/api/image?v=' + state.serial };
    } else {
      state.preview = null;
    }
    const info = Object.assign({ app: adapter.id, appName: adapter.name }, r.info || {});
    // The Studio's own settings key (FROZEN in ui/src/10-host.js) — the bridge passes what it
    // has kept, and the last session's look when the app has none of its own for this layer.
    let settings = {}, session = null;
    try { settings = storage.get('gfxr.settings') || {}; } catch (e) { settings = {}; }
    try { session = storage.get('gfxr.session'); } catch (e) { session = null; }
    const look = r.look || (session && session.look && typeof session.look === 'object' ? session.look : null);
    return { info, look, settings, image };
  };

  const serial = (fn) => async (...a) => {
    if (state.busy) throw new BridgeError(`ChimeraFX is still talking to ${adapter.name}. Try again in a moment.`, 409);
    state.busy = true;
    try { return await fn(...a); } finally { state.busy = false; }
  };
  const doLoad = serial(load);
  const doApply = serial(async (look, options) => {
    const r = await adapter.apply(look, options || {}, { lutCache: opts.lutCache || null });
    return { ok: true, message: r && r.message ? String(r.message) : `Applied “${look.name || 'Look'}” in ${adapter.name}.` };
  });

  const staticFile = (res, rel) => {
    if (!studioDir) { fail(res, 404, 'ChimeraFX Studio isn’t installed with the bridge.'); return; }
    let full;
    try {
      const base = realpathSync(studioDir);
      full = realpathSync(join(base, rel || 'index.html'));
      if (!(full === base || full.startsWith(base + sep)) || !statSync(full).isFile()) throw new Error('outside');
    } catch (e) { fail(res, 404, 'Not found.'); return; }
    send(res, 200, readFileSync(full), TYPES[extname(full).toLowerCase()] || 'application/octet-stream');
  };

  const server = createServer((req, res) => {
    // Nothing a request carries may take the bridge down: every failure is an answer.
    route(req, res).catch((e) => {
      log(`request failed: ${e && e.stack || e}`);
      try { if (!res.headersSent) fail(res, 400, 'Bad request.'); else res.end(); } catch (x) { /* gone */ }
    });
  });

  async function route(req, res) {
    state.last = Date.now();
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) { fail(res, 403, 'Wrong host.'); return; }
    if (req.method === 'OPTIONS') { fail(res, 403, 'Cross-origin requests aren’t allowed.'); return; }
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const path = url.pathname;
    if (path === '/' || path === '/studio' || path === '/studio/') { send(res, 302, '', 'text/plain', { Location: '/studio/index.html' }); return; }
    if (path.startsWith('/studio/') && (req.method === 'GET' || req.method === 'HEAD')) {
      let rel;
      try { rel = decodeURIComponent(path.slice('/studio/'.length)); } catch (e) { fail(res, 400, 'Bad path.'); return; }
      staticFile(res, rel);
      return;
    }
    if (!path.startsWith('/api/')) { fail(res, 404, 'Not found.'); return; }
    if (path === '/api/bye' && req.method === 'POST') {
      if (sameToken(url.searchParams.get('session'), token)) { state.byeAt = Date.now(); if (opts.onBye) opts.onBye(); }
      send(res, 204, Buffer.alloc(0), 'text/plain');
      return;
    }
    if (!sameToken(req.headers[HEADER], token)) {
      fail(res, 403, `This ChimeraFX Studio window is no longer connected to ${adapter.name}: the bridge that opened it was restarted. Close this window and open ChimeraFX Studio again.`);
      return;
    }
    const name = path.slice('/api/'.length);
    try {
      if (name === 'ping' && req.method === 'GET') send(res, 204, Buffer.alloc(0), 'text/plain');
      else if (name === 'init' && req.method === 'GET') json(res, 200, await doLoad());
      else if (name === 'image' && req.method === 'GET') {
        if (!state.preview) throw new BridgeError(`${adapter.name} sent no image.`, 404);
        send(res, 200, Buffer.from(state.preview.data.buffer, state.preview.data.byteOffset, state.preview.data.byteLength), 'application/octet-stream');
      } else if (name === 'storage' && req.method === 'GET') json(res, 200, { value: storage.get(url.searchParams.get('key')) });
      else if (name === 'storage' && req.method === 'PUT') {
        const body = await readBody(req);
        storage.set(url.searchParams.get('key'), body.value);
        json(res, 200, { ok: true });
      } else if (name === 'apply' && req.method === 'POST') {
        const body = await readBody(req);
        if (!body.look || typeof body.look !== 'object') throw new BridgeError('No look was sent.');
        json(res, 200, await doApply(body.look, body.options));
      } else if (name === 'render' && req.method === 'POST') {
        await readBody(req);
        json(res, 200, await doLoad());
      } else fail(res, 404, 'Not found.');
    } catch (e) {
      if (!(e instanceof BridgeError)) log(`${name} failed: ${e && e.stack || e}`);
      fail(res, e instanceof BridgeError ? e.status : 500, e instanceof BridgeError ? e.message : `${adapter.name}: ${e && e.message || e}`);
    }
  }

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port || 0, '127.0.0.1', () => {
      port = server.address().port;
      resolve({
        port, token, server, state,
        url: `http://127.0.0.1:${port}/studio/index.html?host=craft&app=${encodeURIComponent(adapter.id)}&session=${token}`,
        close: () => new Promise((r) => { server.close(() => r()); if (server.closeAllConnections) server.closeAllConnections(); }),
      });
    });
  });
}

/** Chromium browsers that can open the Studio as an app window (no tabs, no address bar). */
const APP_BROWSERS = ['/Applications/Google Chrome.app', '/Applications/Microsoft Edge.app', '/Applications/Brave Browser.app', '/Applications/Chromium.app'];

/** Opens `url`: as an app window with a Chromium browser on macOS, else in the default browser. Returns how. */
export function openWindow(url, { app = true } = {}) {
  const quiet = { stdio: 'ignore', detached: true };
  if (process.platform === 'darwin') {
    const browser = app ? APP_BROWSERS.find((p) => existsSync(p)) : null;
    if (browser) { spawn('open', ['-na', browser, '--args', '--app=' + url, '--window-size=1500,940'], quiet).unref(); return browser.replace(/^.*\/|\.app$/g, ''); }
    spawn('open', [url], quiet).unref();
    return 'the default browser';
  }
  if (process.platform === 'win32') { spawn('cmd', ['/c', 'start', '', url], Object.assign({ windowsHide: true }, quiet)).unref(); return 'the default browser'; }
  spawn('xdg-open', [url], quiet).unref();
  return 'the default browser';
}

export function removeQuietly(p) { try { unlinkSync(p); } catch (e) { /* already gone */ } }
