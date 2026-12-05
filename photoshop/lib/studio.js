/*
 * ChimeraFX for Photoshop — the Studio window: a resizable modal dialog hosting a
 * <webview> that loads plugin:/builder/index.html (the same Studio UI as the
 * standalone app, built as one self-contained page) and talks to it with the
 * protocol in docs/PHOTOSHOP.md.
 *
 * Bridge facts (Photoshop 27.2 / UXP 9.0.2, macOS WKWebView):
 *  - Both directions are JSON only: postMessage(obj) JSON-stringifies; typed
 *    arrays and transfer lists are not supported, so pixels travel as base64.
 *  - Plugin -> page payloads are injected as script, so the proxy image is sent
 *    in ~1 MB base64 chunks, and so is an RPC answer over ~1 MB of JSON (a look
 *    file with baked LUTs): cfx:response-chunk slices of the cfx:response JSON.
 *  - Page -> plugin messages arrive on the plugin's window ('message', e.data
 *    parsed). Some builds also fire 'message' on the element with the raw JSON in
 *    e.message — we listen to both and de-duplicate.
 *  - We never call executeAsModal while the dialog is open (PS 2026 can reject
 *    modal calls from inside showModal dialogs): Apply closes the dialog first.
 */
'use strict';

const { core } = require('photoshop');

const CHUNK = 1024 * 1024; // base64 characters per image chunk; JSON characters per response chunk

/**
 * Cuts `text` into slices of at most `size` characters, never between the two halves of a
 * surrogate pair (each slice stays well-formed text on its way through the bridge).
 */
function sliceText(text, size) {
  const parts = [];
  for (let at = 0; at < text.length;) {
    let end = Math.min(text.length, at + size);
    if (end < text.length) { const c = text.charCodeAt(end - 1); if (c >= 0xd800 && c <= 0xdbff) end -= 1; }
    parts.push(text.slice(at, end));
    at = end;
  }
  return parts;
}

// Where the Studio page lives. Adobe documents plugin:/ URLs for local WebView
// content (UXP 8.0+); first-party plugins also use plain relative paths. If the
// first one fails to load or the page never says hello, the next one is tried.
const STUDIO_URLS = ['plugin:/builder/index.html', 'builder/index.html'];
const HELLO_TIMEOUT_MS = 7000;

const MIN_SIZE = { width: 1000, height: 640 };
const STUDIO_BG = '#1b1e21'; // the Studio page's --bg (graphite), so the window never flashes another colour

/**
 * Size for the Studio: ~92% x 90% of the main display's working area.
 * core.getDisplayConfiguration is async in Photoshop 27.2 (Adobe's own plugins await
 * it and read globalWorkingBounds); a sync result is accepted too.
 */
async function displaySize() {
  const fallback = { width: 1360, height: 860 };
  try {
    let cfg = core.getDisplayConfiguration ? core.getDisplayConfiguration({ physicalResolution: false }) : null;
    if (cfg && typeof cfg.then === 'function') cfg = await cfg;
    const list = Array.isArray(cfg) ? cfg : (cfg && cfg.displays) || [];
    const main = list.find((d) => d && (d.isPrimary || d.isPrimaryDisplay)) || list[0];
    const b = main && (main.globalWorkingBounds || main.workingBounds || main.globalBounds || main.bounds);
    if (!b) return fallback;
    const w = (b.right !== undefined ? b.right - b.left : b.width), h = (b.bottom !== undefined ? b.bottom - b.top : b.height);
    if (!(w > 0 && h > 0)) return fallback;
    return {
      width: Math.min(Math.round(w), Math.max(MIN_SIZE.width, Math.round(w * 0.92))),
      height: Math.min(Math.round(h), Math.max(MIN_SIZE.height, Math.round(h * 0.9)))
    };
  } catch (e) {
    return fallback;
  }
}

function setStyles(el, styles) {
  if (!el || !el.style) return;
  for (const k of Object.keys(styles)) { try { el.style[k] = styles[k]; } catch (e) { /* unsupported property */ } }
}

function rectOf(el) {
  try {
    const r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    return r ? { width: r.width, height: r.height } : null;
  } catch (e) {
    return null;
  }
}

function fmt(r) { return r ? Math.round(r.width) + 'x' + Math.round(r.height) : '?'; }

class StudioSession {
  /**
   * @param {object} opts
   *   info, look, settings, proxy ({width,height,rgba Uint8Array}), store, log(fn)
   *   (store is lib/store.js, injected so this module needs no relative require)
   */
  constructor(opts) {
    this.opts = opts;
    this.outcome = { action: 'cancel' };
    this.seen = new Map();
    this._onWindowMessage = (e) => this._receive(e && e.data, 'window');
    this._onElementMessage = (e) => {
      const raw = e && (e.message !== undefined ? e.message : e.data);
      if (raw === undefined) return;
      // Give the window-level dispatch a moment; only use this copy if it never arrives.
      setTimeout(() => this._receive(raw, 'element'), 25);
    };
  }

  log() { if (this.opts.log) this.opts.log.apply(null, arguments); }

  /** Opens the Studio and resolves with { action: 'apply', look, options } or { action: 'cancel' }. */
  async open() {
    const size = await displaySize();
    const dlg = document.createElement('dialog');
    dlg.className = 'cfx-studio-dialog';
    // Photoshop only stretches the WebView over the dialog when both are blocks with
    // 100% sizes (the pattern Adobe's own WebView dialogs use). Without this the
    // WebView collapses to a ~20 px strip. Inline so no stylesheet can override it.
    setStyles(dlg, { display: 'block', width: '100%', height: '100%', padding: '0', margin: '0', border: 'none', overflow: 'hidden', backgroundColor: STUDIO_BG });
    const wv = document.createElement('webview');
    wv.setAttribute('id', 'cfxStudioView');
    this._urlIndex = 0;
    this._gotHello = false;
    wv.setAttribute('src', STUDIO_URLS[0]);
    wv.className = 'cfx-studio-view';
    setStyles(wv, { display: 'block', width: '100%', height: '100%', border: '0', backgroundColor: STUDIO_BG });
    dlg.appendChild(wv);
    document.body.appendChild(dlg);
    this.dialog = dlg;
    this.webview = wv;

    window.addEventListener('message', this._onWindowMessage);
    wv.addEventListener('message', this._onElementMessage);
    wv.addEventListener('loadstart', (e) => this.log('studio loadstart', e && e.url));
    wv.addEventListener('loadstop', (e) => { this._loadStopped = true; this.log('studio loadstop', e && e.url); });
    wv.addEventListener('loaderror', (e) => {
      this.log('studio loaderror', e && (e.message || e.code), e && e.url);
      this._tryNextUrl('loaderror');
    });
    this._armHelloWatchdog();

    this.log('studio size', size.width + 'x' + size.height);
    this._layoutTimer = setTimeout(() => this._checkLayout(size), 600);
    let result;
    try {
      result = await dlg.uxpShowModal({
        title: 'ChimeraFX Studio',
        resize: 'both',
        size,
        // Never larger than the window itself on small screens.
        minSize: { width: Math.min(MIN_SIZE.width, size.width), height: Math.min(MIN_SIZE.height, size.height) }
      });
    } catch (e) {
      this.log('dialog error', e);
      result = 'reasonCanceled';
    } finally {
      if (this._helloTimer) { clearTimeout(this._helloTimer); this._helloTimer = null; }
      if (this._layoutTimer) { clearTimeout(this._layoutTimer); this._layoutTimer = null; }
      if (this._syncTimer) { clearInterval(this._syncTimer); this._syncTimer = null; }
      window.removeEventListener('message', this._onWindowMessage);
      try { wv.removeEventListener('message', this._onElementMessage); } catch (e) { /* ignore */ }
      try { dlg.remove(); } catch (e) { /* ignore */ }
    }
    if (result !== 'apply') this.outcome = { action: 'cancel' };
    return this.outcome;
  }

  /**
   * Logs the dialog and WebView sizes once the dialog is up. If the WebView still
   * didn't stretch, pins it to the dialog's size in pixels and keeps it in step with
   * window resizes.
   */
  _checkLayout(requested) {
    this._layoutTimer = null;
    const d = rectOf(this.dialog), w = rectOf(this.webview);
    this.log('studio layout: dialog ' + fmt(d) + ', webview ' + fmt(w));
    if (!this.webview || (w && d && w.height >= d.height - 4 && w.height > 100)) return;
    const sync = () => {
      const r = rectOf(this.dialog);
      const width = r && r.width > 100 ? r.width : requested.width;
      const height = r && r.height > 100 ? r.height : requested.height;
      setStyles(this.webview, { width: Math.round(width) + 'px', height: Math.round(height) + 'px' });
    };
    sync();
    this.log('studio layout: pinned webview to ' + fmt(rectOf(this.webview)));
    this._syncTimer = setInterval(sync, 400);
  }

  /** Switches the WebView to the next Studio URL if the page has not said hello yet. */
  _tryNextUrl(reason) {
    if (this._gotHello || this._urlIndex >= STUDIO_URLS.length - 1 || !this.webview) return false;
    this._urlIndex += 1;
    this._loadStopped = false;
    this.log('studio: ' + reason + ', trying ' + STUDIO_URLS[this._urlIndex]);
    try { this.webview.setAttribute('src', STUDIO_URLS[this._urlIndex]); } catch (e) { this.log('src switch failed', e); }
    this._armHelloWatchdog();
    return true;
  }

  /**
   * Falls back to the next URL only when the page never finished loading. A page that
   * loaded (loadstop) but is slow to say hello is still starting up: switching would
   * only reload the same file, so wait for it.
   */
  _armHelloWatchdog() {
    if (this._helloTimer) clearTimeout(this._helloTimer);
    this._helloTimer = setTimeout(() => {
      this._helloTimer = null;
      if (this._gotHello) return;
      if (this._loadStopped) { this.log('studio: page loaded but has not said hello yet; still waiting'); return; }
      this._tryNextUrl('no load after ' + HELLO_TIMEOUT_MS + ' ms');
    }, HELLO_TIMEOUT_MS);
  }

  _send(msg) {
    try { this.webview.postMessage(msg, '*'); } catch (e) { this.log('postMessage failed', e); }
  }

  _receive(data, via) {
    let msg = data;
    if (typeof msg === 'string') { try { msg = JSON.parse(msg); } catch (e) { return; } }
    if (typeof msg === 'string') { try { msg = JSON.parse(msg); } catch (e) { return; } } // double-encoded
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string' || msg.type.indexOf('cfx:') !== 0) return;
    // De-duplicate window/element copies of the same message.
    const key = msg.mid || msg.id || (msg.type + ':' + JSON.stringify(msg).length + ':' + JSON.stringify(msg).slice(0, 200));
    const now = Date.now();
    // Remember ids for a minute: a late second copy of file.open must not open a second dialog.
    for (const [k, t] of this.seen) if (now - t > 60000) this.seen.delete(k);
    if (this.seen.has(key)) return;
    this.seen.set(key, now);
    void via;
    this._handle(msg).catch((e) => this.log('handler error', msg.type, e));
  }

  async _handle(msg) {
    switch (msg.type) {
      case 'cfx:hello': {
        this._gotHello = true;
        if (this._helloTimer) { clearTimeout(this._helloTimer); this._helloTimer = null; }
        // A reloaded page says hello again; resend, but ignore echoes within 1 s.
        if (this._lastInit && Date.now() - this._lastInit < 1000) return;
        this._lastInit = Date.now();
        await this._sendInit();
        return;
      }
      case 'cfx:apply': {
        this.outcome = { action: 'apply', look: msg.look, options: msg.options || {} };
        this.dialog.close('apply');
        return;
      }
      case 'cfx:cancel': {
        this.outcome = { action: 'cancel' };
        this.dialog.close('cancel');
        return;
      }
      case 'cfx:request': {
        let result = null, error = null;
        try {
          result = await this._rpc(msg.method, msg.params || {});
        } catch (e) {
          error = (e && e.message) || String(e);
        }
        await this._respond(error ? { type: 'cfx:response', id: msg.id, error } : { type: 'cfx:response', id: msg.id, result });
        return;
      }
      default:
        this.log('unknown message', msg.type);
    }
  }

  /**
   * Sends an RPC answer. One whose JSON is over CHUNK characters (file.open of a look file
   * with baked LUTs is megabytes) goes as cfx:response-chunk messages { id, index, count,
   * data }: slices of that JSON in order, yielding between them like the image. The page joins
   * them in index order and handles the result as the cfx:response.
   */
  async _respond(msg) {
    const json = JSON.stringify(msg);
    if (json.length <= CHUNK) { this._send(msg); return; }
    const parts = sliceText(json, CHUNK);
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 0));
      this._send({ type: 'cfx:response-chunk', id: msg.id, index: i, count: parts.length, data: parts[i] });
    }
    this.log('response sent', msg.id, json.length + ' characters in ' + parts.length + ' chunks');
  }

  async _rpc(method, params) {
    switch (method) {
      case 'storage.get': return this.opts.store.get(String(params.key));
      case 'storage.set': return this.opts.store.set(String(params.key), params.value);
      case 'file.open': return this.opts.store.openFile(params);
      case 'file.save': return this.opts.store.saveFile(params);
      default: throw new Error('Unknown method ' + method);
    }
  }

  async _sendInit() {
    const { info, look, settings, proxy } = this.opts;
    const b64 = this.opts.store.bytesToBase64(proxy.rgba);
    const chunks = Math.max(1, Math.ceil(b64.length / CHUNK));
    this._send({
      type: 'cfx:init',
      info,
      look: look || null,
      settings: settings || {},
      image: { width: proxy.width, height: proxy.height, chunks, format: 'rgba8' }
    });
    for (let i = 0; i < chunks; i++) {
      // Yield between chunks so the dialog stays responsive.
      await new Promise((r) => setTimeout(r, 0));
      this._send({ type: 'cfx:image-chunk', index: i, data: b64.slice(i * CHUNK, (i + 1) * CHUNK) });
    }
    this.log('init sent', proxy.width + 'x' + proxy.height, chunks + ' chunks');
  }
}

module.exports = { StudioSession, displaySize, STUDIO_URLS, CHUNK, sliceText };
