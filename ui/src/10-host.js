/*
 * ChimeraFX Studio — host bridge (UI.host).
 *
 * Three implementations behind one API (docs/UI.md "UI.host", docs/PHOTOSHOP.md, docs/PHOTOPEA.md):
 *
 *   browser    localStorage, <input type=file>, Blob downloads. "Apply" is not available.
 *   photopea   the Studio is a Photopea plugin (an iframe in photopea.com). It posts script
 *              strings to window.parent; Photopea broadcasts every reply ('done', app.echoToOE
 *              strings, saveToOE files) to all plugin iframes, so each request is tagged with a
 *              nonce and only one runs at a time. init reads the document as a PNG
 *              (saveToOE); apply renders at full resolution here, encodes a PNG and inserts it
 *              as a new layer (app.open(dataURL, null, true)), then names it, sets its opacity
 *              to the strength and clips it to the source layer. Storage and files work as in
 *              the browser (the iframe's own localStorage, same keys).
 *   photoshop  messages with the ChimeraFX UXP plugin (the bridge is JSON-only):
 *                UI -> plugin  window.uxpHost.postMessage(obj)  (the bridge stringifies;
 *                              every message carries a unique `mid` for de-duplication)
 *                plugin -> UI  window 'message' events; e.data is an object or a JSON string
 *              cfx:hello -> cfx:init + N x cfx:image-chunk (slices of ONE base64 string:
 *              concatenate in index order, then decode -> RGBA8), cfx:request/cfx:response RPC
 *              (ids + timeouts; an answer over ~1 MB of JSON comes as cfx:response-chunk slices
 *              of that JSON), cfx:status, cfx:apply, cfx:cancel.
 *
 * Photoshop mode is selected when window.uxpHost exists or the page URL has
 * ?host=photoshop. Without a uxpHost, messages go to window.parent when the page
 * is framed, otherwise a built-in mock plugin answers (handy for testing the
 * whole protocol in a normal browser tab: ui/index.html?host=photoshop).
 * Photopea mode is selected by ?host=photopea, or when the page is framed by photopea.com
 * (location.ancestorOrigins; document.referrer once the page has booted).
 *   blender    the ChimeraFX add-on in Blender serves the Studio from a small HTTP server on
 *              127.0.0.1 and opens it in a browser window (?host=blender&session=<token>). Every
 *              request carries the token in a header. init reads the ChimeraFX node: its look,
 *              the render size and the frame Blender rendered for it (raw RGBA8, display-
 *              referred); storage is a folder Blender keeps; apply sends the look back and
 *              Blender renders it on the node; reload asks Blender to render the preview again.
 *              Files open and save as in the browser (docs/BLENDER.md).
 *   craft      a Craft app of ArtCraft's suite (PhotoCraft…): the ChimeraFX bridge
 *              (craft/chimerafx-craft.mjs) serves the Studio exactly as the Blender add-on does
 *              (?host=craft&app=<id>&session=<token>, the same /api/ routes and session header).
 *              init reads the app's active layer; apply renders the look there at full size and
 *              adds it as a layer; reload reads the layer again (docs/CRAFT.md).
 *
 * API: kind · detect() · init() · apply(look, options) · cancel() · openFile({ accept, binary }) ·
 *      saveFile({ name, text | bytes | blob, mime }) · storage.get/read/set · onStatus(fn) · KEYS ·
 *      passLayers() / setPassLayers(on) / passLayersBlocked() (Photoshop: "Passes as separate
 *      layers") · reload() (Photopea: read the image again; Blender: render it again) ·
 *      photopea { allLayers, setAllLayers, state() } · blender { timing, state() } · craft { timing, state(), app() } ·
 *      appName() (the app the Studio applies to, for messages) · png { encode, decode }
 */
(function (UI, LS) {
  'use strict';

  var PROTOCOL_VERSION = 1;
  var H = UI.host = {};

  // FROZEN — persisted since 0.1.0, do not rename. The user's saved looks (My Looks), the
  // Studio's settings and the browser session live under these keys: in localStorage in a
  // browser, in the plugin's store in Photoshop. A renamed key reads back as "nothing
  // saved", and the next save would overwrite what the user has.
  H.KEYS = Object.freeze({
    userLooks: 'gfxr.userLooks',
    settings: 'gfxr.settings',
    session: 'gfxr.session'
  });
  // FROZEN — persisted since 0.1.0: localStorage prefix of the built-in mock plugin's store.
  var MOCK_PREFIX = 'gfxr.mock.';

  function query(name) {
    var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(window.location.search || '');
    return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : null;
  }

  function hasUxpHost() { return !!(window.uxpHost && typeof window.uxpHost.postMessage === 'function'); }

  // Photopea serves its editor from these origins (the plugin iframe's parent).
  var PHOTOPEA_ORIGIN = /^https:\/\/(www\.)?photopea\.com$/i;

  /**
   * True when the page is framed by photopea.com. location.ancestorOrigins (Chrome, Safari)
   * works at load time; document.referrer (Firefox) only with `withDom`, i.e. after boot:
   * nothing may touch the DOM while the scripts load.
   */
  function framedByPhotopea(withDom) {
    var framed = false;
    try { framed = !!(window.parent && window.parent !== window); } catch (e) { framed = true; }
    if (!framed) return false;
    try {
      var ao = window.location && window.location.ancestorOrigins;
      if (ao && ao.length) return PHOTOPEA_ORIGIN.test(String(ao[0]));
    } catch (e) { /* ignore */ }
    if (!withDom) return false;
    try {
      var m = /^https?:\/\/[^/?#]+/i.exec(document.referrer || '');
      return !!(m && PHOTOPEA_ORIGIN.test(m[0]));
    } catch (e) { return false; }
  }

  function detectKind(withDom) {
    if (hasUxpHost()) return 'photoshop';
    var q = query('host');
    if (q === 'photoshop' || q === 'ps') return 'photoshop';
    if (q === 'photopea' || q === 'pp') return 'photopea';
    if (q === 'blender') return 'blender';
    if (q === 'craft') return 'craft';
    return framedByPhotopea(withDom) ? 'photopea' : 'browser';
  }
  H.kind = detectKind(false);
  H.isMock = false;
  H.info = null;
  H.settings = {};

  /** Re-runs host detection (call at boot, before building host-specific UI). */
  H.detect = function () {
    if (!initPromise) H.kind = detectKind(true);
    if (H.kind === 'photoshop') listen();
    return H.kind;
  };

  // ---------------------------------------------------------------------------
  // Status channel (plugin cfx:status messages + local progress)
  // ---------------------------------------------------------------------------
  var statusFns = [];
  H.onStatus = function (fn) {
    statusFns.push(fn);
    return function () { var i = statusFns.indexOf(fn); if (i >= 0) statusFns.splice(i, 1); };
  };
  function emitStatus(s) {
    statusFns.slice().forEach(function (fn) {
      try { fn(s); } catch (e) { if (window.console) console.error(e); }
    });
  }
  H.emitStatus = emitStatus;

  // ---------------------------------------------------------------------------
  // Base64 helpers (atob/btoa are native in browsers and WKWebView)
  // ---------------------------------------------------------------------------
  function b64ToBytes(str) {
    if (typeof str !== 'string') return new Uint8Array(0);
    if (typeof window.atob === 'function') {
      var bin = window.atob(str.replace(/[^A-Za-z0-9+/=]/g, ''));
      var n = bin.length, out = new Uint8Array(n);
      for (var i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return LS.lut.base64ToBytes(str);
  }
  function bytesToB64(bytes) {
    if (typeof window.btoa !== 'function') return LS.lut.bytesToBase64(bytes);
    var parts = [], CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray ? bytes.subarray(i, i + CH) : bytes.slice(i, i + CH)));
    }
    return window.btoa(parts.join(''));
  }
  H.b64ToBytes = b64ToBytes;
  H.bytesToB64 = bytesToB64;

  function blobToBytes(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(new Uint8Array(fr.result)); };
      fr.onerror = function () { reject(fr.error || new Error('Could not read data')); };
      fr.readAsArrayBuffer(blob);
    });
  }
  H.blobToBytes = blobToBytes;

  // ---------------------------------------------------------------------------
  // Browser implementations
  // ---------------------------------------------------------------------------
  var memStore = Object.create(null);

  /** The value of `key`, or null for anything missing or unreadable (a value kept only in memory counts). */
  function lsGet(key) {
    try {
      var s = window.localStorage.getItem(key);
      if (s === null || s === undefined) return memStore[key] === undefined ? null : memStore[key];
      return JSON.parse(s);
    } catch (e) {
      return memStore[key] === undefined ? null : memStore[key];
    }
  }
  /**
   * What localStorage holds under `key`, telling "nothing saved" from "can't read":
   * { state: 'ok', value, raw } · { state: 'absent' } · { state: 'blocked' } (the browser refuses
   * storage on this page: the localStorage getter or getItem throws, as in a third-party frame
   * with blocked site data) · { state: 'unreadable', raw } (the stored text is not JSON). raw is
   * the stored text. Values kept only in memory don't count: they are not stored.
   */
  function lsRead(key) {
    var s;
    try { s = window.localStorage.getItem(key); } catch (e) { return { state: 'blocked', value: null, raw: null }; }
    if (s === null || s === undefined) return { state: 'absent', value: null, raw: null };
    try { return { state: 'ok', value: JSON.parse(s), raw: s }; } catch (e) { return { state: 'unreadable', value: null, raw: s }; }
  }
  /**
   * Returns true when the value reached localStorage, false when it is only kept in memory.
   * Throws when storage is full (the error has quota: true).
   */
  function lsSet(key, value) {
    var s = JSON.stringify(value === undefined ? null : value);
    try {
      window.localStorage.setItem(key, s);
      delete memStore[key];
      return true;
    } catch (e) {
      memStore[key] = JSON.parse(s);
      var quota = e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014);
      if (quota) {
        var full = new Error('Browser storage is full — the data could not be saved permanently.');
        full.quota = true;
        throw full;
      }
      return false;
    }
  }

  /** Reads a File into { name, text } or { name, bytes } (+ file, type). */
  function readFile(file, binary) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () {
        var r = { name: file.name, type: file.type || '', size: file.size, file: file };
        if (binary) r.bytes = new Uint8Array(fr.result); else r.text = String(fr.result);
        resolve(r);
      };
      fr.onerror = function () { reject(fr.error || new Error('Could not read ' + file.name)); };
      if (binary) fr.readAsArrayBuffer(file); else fr.readAsText(file);
    });
  }
  H.readFile = readFile;

  /**
   * Opens the browser file chooser. Must be called synchronously from a user
   * gesture (click/keydown handler) or browsers block the dialog.
   * opts.raw: resolve with the File itself ({ name, type, size, file }) without reading it.
   */
  function browserOpenFile(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var input = document.createElement('input');
      input.type = 'file';
      if (opts.accept) input.accept = [].concat(opts.accept).join(',');
      input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
      document.body.appendChild(input);
      var done = false, focusTimer = null;
      function finish(v) {
        if (done) return;
        done = true;
        window.removeEventListener('focus', onFocus, true);
        if (focusTimer) clearTimeout(focusTimer);
        if (input.parentNode) input.parentNode.removeChild(input);
        resolve(v);
      }
      // Fallback for engines without the 'cancel' event: the window regains focus
      // when the dialog closes; if no file arrived shortly after, treat it as cancel.
      function onFocus() {
        if (focusTimer) clearTimeout(focusTimer);
        focusTimer = setTimeout(function () { if (!done && !(input.files && input.files.length)) finish(null); }, 1500);
      }
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        if (!f) { finish(null); return; }
        if (opts.raw) { finish({ name: f.name, type: f.type || '', size: f.size, file: f }); return; }
        readFile(f, !!opts.binary).then(finish, function (err) {
          if (window.console) console.error(err);
          finish(null);
        });
      });
      input.addEventListener('cancel', function () { finish(null); });
      window.addEventListener('focus', onFocus, true);
      input.click();
    });
  }

  function browserSaveFile(opts) {
    opts = opts || {};
    try {
      var blob = opts.blob || new Blob([opts.bytes || (opts.text === undefined ? '' : opts.text)], { type: opts.mime || 'application/octet-stream' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = opts.name || 'download';
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        URL.revokeObjectURL(url);
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 60000);
      return Promise.resolve(true);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  // ---------------------------------------------------------------------------
  // Photoshop transport
  // ---------------------------------------------------------------------------
  var rpcSeq = 0, midSeq = 0;
  var rpcPending = Object.create(null);
  var listening = false;
  var gotPluginMessage = false;
  var sessionTag = Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);

  /** Sends a protocol message (an object: the bridge JSON-stringifies it). */
  function post(msg) {
    midSeq += 1;
    msg.mid = 'm' + sessionTag + '_' + midSeq;
    if (hasUxpHost()) { window.uxpHost.postMessage(msg); return; }
    if (window.parent && window.parent !== window) { window.parent.postMessage(msg, '*'); return; }
    throw new Error('No Photoshop host connection');
  }
  H.post = post;

  function request(method, params, timeoutMs) {
    return new Promise(function (resolve, reject) {
      rpcSeq += 1;
      var id = 'r' + sessionTag + '_' + rpcSeq;
      var timer = setTimeout(function () {
        if (!rpcPending[id]) return;
        delete rpcPending[id];
        reject(new Error('Photoshop did not answer "' + method + '" in time'));
      }, timeoutMs || 15000);
      rpcPending[id] = { resolve: resolve, reject: reject, timer: timer, method: method };
      try {
        post({ type: 'cfx:request', id: id, method: method, params: params || {} });
      } catch (e) {
        clearTimeout(timer);
        delete rpcPending[id];
        reject(e);
      }
    });
  }
  H.request = request;

  function onResponse(msg) {
    var p = rpcPending[msg.id];
    if (!p) return;
    delete rpcPending[msg.id];
    delete rpcParts[msg.id];
    clearTimeout(p.timer);
    if (msg.error) {
      var text = typeof msg.error === 'string' ? msg.error : (msg.error.message || 'Request failed');
      p.reject(new Error(text));
    } else {
      p.resolve(msg.result === undefined ? null : msg.result);
    }
  }

  /**
   * A large answer (a look file with baked LUTs is megabytes) comes as cfx:response-chunk
   * messages { id, index, count, data }: slices of the JSON text of one cfx:response. Once all
   * have arrived they are joined in index order and handled as that response.
   */
  var rpcParts = Object.create(null); // id -> { count, list, received }
  function onResponseChunk(msg) {
    var id = msg.id, count = msg.count | 0, i = msg.index | 0;
    for (var k in rpcParts) if (!rpcPending[k]) delete rpcParts[k]; // requests that timed out
    if (typeof id !== 'string' || !rpcPending[id] || count <= 0 || i < 0 || i >= count || typeof msg.data !== 'string') return;
    var parts = rpcParts[id];
    if (!parts || parts.count !== count) parts = rpcParts[id] = { count: count, list: new Array(count), received: 0 };
    if (parts.list[i] !== undefined) return; // a second copy
    parts.list[i] = msg.data;
    parts.received += 1;
    if (parts.received < count) return;
    delete rpcParts[id];
    var res = null;
    try { res = JSON.parse(parts.list.join('')); } catch (e) { res = null; }
    if (!res || typeof res !== 'object') res = { error: 'The answer from Photoshop arrived damaged (' + count + ' parts).' };
    res.id = id;
    onResponse(res);
  }

  // --- init handshake + image assembly --------------------------------------
  var boot = null; // { resolve, reject, msg, parts, received, expected, earlyChunks, done, timers }

  function clearBootTimers() {
    if (!boot) return;
    if (boot.helloTimer) clearTimeout(boot.helloTimer);
    if (boot.initTimer) clearTimeout(boot.initTimer);
    if (boot.stallTimer) clearTimeout(boot.stallTimer);
    boot.helloTimer = boot.initTimer = boot.stallTimer = null;
  }

  function failBoot(err) {
    if (!boot || boot.done) return;
    boot.done = true;
    clearBootTimers();
    emitStatus({ text: '', busy: false, phase: 'init' });
    boot.reject(err);
  }

  function finishBoot(image) {
    if (!boot || boot.done) return;
    boot.done = true;
    clearBootTimers();
    var m = boot.msg || {};
    H.info = m.info || null;
    H.settings = m.settings || {};
    emitStatus({ text: '', busy: false, phase: 'init' });
    boot.resolve({ info: m.info || {}, look: m.look || null, settings: m.settings || {}, image: image });
  }

  function armStall() {
    if (boot.stallTimer) clearTimeout(boot.stallTimer);
    boot.stallTimer = setTimeout(function () {
      failBoot(new Error('The image transfer from Photoshop stalled (' + boot.received + ' of ' + boot.expected + ' parts received).'));
    }, 30000);
  }

  /** Decodes the received base64 slices: concatenated in index order (protocol), or per slice if padded. */
  function decodeParts(parts) {
    var paddedInside = false;
    for (var i = 0; i < parts.length - 1; i++) if (parts[i].indexOf('=') >= 0) { paddedInside = true; break; }
    if (!paddedInside) return [b64ToBytes(parts.join(''))];
    return parts.map(b64ToBytes); // tolerate plugins that encode each slice separately
  }

  function assemble() {
    var img = boot.msg.image, w = img.width | 0, hgt = img.height | 0;
    var need = w * hgt * 4, total = 0, i;
    var arrays;
    try {
      arrays = decodeParts(boot.parts);
    } catch (e) {
      failBoot(new Error('Could not decode the image sent by Photoshop: ' + (e && e.message)));
      return;
    }
    boot.parts = null;
    for (i = 0; i < arrays.length; i++) total += arrays[i].length;
    var data = new Uint8ClampedArray(need);
    var off = 0;
    for (i = 0; i < arrays.length && off < need; i++) {
      var p = arrays[i];
      var take = Math.min(p.length, need - off);
      data.set(take === p.length ? p : p.subarray(0, take), off);
      off += take;
    }
    if (total !== need && window.console) console.warn('[ChimeraFX] image size mismatch: expected ' + need + ' bytes, got ' + total);
    if (off < need) { for (i = off - (off % 4) + 3; i < need; i += 4) data[i] = 255; }
    finishBoot({ width: w, height: hgt, data: data });
  }

  function acceptChunk(msg) {
    var i = msg.index | 0;
    if (i < 0 || i >= boot.expected || boot.parts[i] !== undefined) return;
    var d = msg.data;
    if (typeof d !== 'string') {
      // Not per protocol, but accept plain byte arrays defensively.
      d = d && d.length !== undefined ? bytesToB64(Uint8Array.from(d)) : '';
    }
    boot.parts[i] = d;
    boot.received += 1;
    armStall();
    var frac = boot.received / boot.expected;
    emitStatus({ text: 'Receiving image from Photoshop… ' + Math.round(frac * 100) + '%', busy: true, progress: frac, phase: 'init' });
    if (boot.received === boot.expected) {
      emitStatus({ text: 'Decoding image…', busy: true, progress: 1, phase: 'init' });
      assemble();
    }
  }

  function onInit(msg) {
    if (!boot || boot.done) return;           // duplicate init after completion (e.g. a re-sent hello): ignore
    if (boot.msg) {
      var a = boot.msg.image || {}, b = msg.image || {};
      if (a.width === b.width && a.height === b.height && a.chunks === b.chunks) return; // same transfer announced twice
    }
    boot.msg = msg;
    if (boot.helloTimer) { clearTimeout(boot.helloTimer); boot.helloTimer = null; }
    if (boot.initTimer) { clearTimeout(boot.initTimer); boot.initTimer = null; }
    var img = msg.image;
    var n = img ? (img.chunks | 0) : 0;
    if (img && img.format && img.format !== 'rgba8' && window.console) console.warn('[ChimeraFX] unexpected image format ' + img.format);
    if (!img || !(img.width > 0) || !(img.height > 0) || n <= 0) { finishBoot(null); return; }
    boot.expected = n;
    boot.parts = new Array(n);
    boot.received = 0;
    emitStatus({ text: 'Receiving image from Photoshop… 0%', busy: true, progress: 0, phase: 'init' });
    armStall();
    var early = boot.earlyChunks || [];
    boot.earlyChunks = [];
    for (var i = 0; i < early.length && !boot.done; i++) acceptChunk(early[i]);
  }

  function onChunk(msg) {
    if (!boot || boot.done) return;
    if (!boot.msg) { boot.earlyChunks.push(msg); return; }
    acceptChunk(msg);
  }

  function onMessage(e) {
    // No e.source filtering: UXP's WebView does not document what `source` holds for
    // plugin messages, and nothing else can post into it. Only well-formed cfx:* messages count.
    var msg = e.data;
    for (var k = 0; k < 2 && typeof msg === 'string'; k++) { // object, JSON string, or double-encoded JSON
      if (msg.indexOf('cfx:') < 0) return;
      try { msg = JSON.parse(msg); } catch (err) { return; }
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string' || msg.type.indexOf('cfx:') !== 0) return;
    switch (msg.type) {
      case 'cfx:init': gotPluginMessage = true; onInit(msg); break;
      case 'cfx:image-chunk': gotPluginMessage = true; onChunk(msg); break;
      case 'cfx:response': gotPluginMessage = true; onResponse(msg); break;
      case 'cfx:response-chunk': gotPluginMessage = true; onResponseChunk(msg); break;
      case 'cfx:status':
        gotPluginMessage = true;
        emitStatus({ text: msg.text ? String(msg.text) : '', busy: !!msg.busy, progress: typeof msg.progress === 'number' ? msg.progress : undefined, phase: 'host' });
        break;
      default: break; // our own outgoing types echoed back (framed test harnesses), or future messages
    }
  }

  function listen() {
    if (listening) return;
    listening = true;
    window.addEventListener('message', onMessage, false);
  }

  function photoshopInit() {
    listen();
    return new Promise(function (resolve, reject) {
      boot = { resolve: resolve, reject: reject, msg: null, parts: null, received: 0, expected: 0, earlyChunks: [], done: false };
      var sends = 0, delays = [1500, 2500, 4000, 6000, 9000];
      function hello() {
        if (boot.done || boot.msg) return;
        sends += 1;
        try {
          post({ type: 'cfx:hello', version: PROTOCOL_VERSION, ui: (LS && LS.VERSION) || '0.0.0' });
        } catch (e) {
          failBoot(e);
          return;
        }
        // Re-send until the plugin answers (its listener may attach after the page loaded).
        // The plugin ignores hellos within 1 s of its last init, so retries never overlap.
        if (sends <= delays.length) {
          boot.helloTimer = setTimeout(function () {
            if (gotPluginMessage) return;
            // Framed without a real plugin (e.g. an embedding preview) and the parent stays silent:
            // fall back to the built-in mock so the Photoshop code path can still be exercised.
            if (!hasUxpHost() && sends >= 2) installMock();
            hello();
          }, delays[sends - 1]);
        }
      }
      emitStatus({ text: 'Connecting to Photoshop…', busy: true, phase: 'init' });
      boot.initTimer = setTimeout(function () {
        failBoot(new Error('No answer from the ChimeraFX plugin in Photoshop.'));
      }, 60000);
      hello();
    });
  }

  // ---------------------------------------------------------------------------
  // Built-in mock plugin (only for ?host=photoshop in a normal browser tab)
  // ---------------------------------------------------------------------------
  function installMock() {
    H.isMock = true;
    var MOCK_INFO = { docName: 'Mock Document.psd', layerName: 'Background copy', width: 4800, height: 2700, bitDepth: 16, mode: 'RGBColor', profile: 'sRGB IEC61966-2.1', reedit: false };
    var CHUNK = 1024 * 1024; // base64 characters per chunk, like the real plugin
    var seen = Object.create(null);
    function reply(m) { window.postMessage(m, '*'); }
    function later(fn, ms) { setTimeout(fn, ms || 0); }

    function sendImage() {
      var img = null;
      try {
        if (UI.sample && UI.sample.generate) img = UI.sample.generate(1600, 900);
      } catch (e) { img = null; }
      if (!img) {
        var w = 640, hh = 360, d = new Uint8ClampedArray(w * hh * 4);
        for (var y = 0; y < hh; y++) for (var x = 0; x < w; x++) {
          var i = (y * w + x) * 4; d[i] = 40 + x * 0.3; d[i + 1] = 60 + y * 0.4; d[i + 2] = 120; d[i + 3] = 255;
        }
        img = { width: w, height: hh, data: d };
      }
      var bytes = img.data instanceof Uint8Array ? img.data : new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.length);
      var b64 = bytesToB64(bytes);
      var chunks = Math.max(1, Math.ceil(b64.length / CHUNK));
      reply({
        type: 'cfx:init', info: MOCK_INFO, look: null,
        settings: { strengthMode: 'opacity', passLayers: false, lastLook: null, engineVersion: (LS && LS.VERSION) || '0.0.0', mock: true },
        image: { width: img.width, height: img.height, chunks: chunks, format: 'rgba8' }
      });
      var k = 0;
      (function next() {
        if (k >= chunks) return;
        reply({ type: 'cfx:image-chunk', index: k, data: b64.slice(k * CHUNK, (k + 1) * CHUNK) });
        k += 1;
        later(next, 10);
      })();
    }

    // Like the plugin: an answer whose JSON is over CHUNK characters goes as cfx:response-chunk
    // slices of that JSON (never splitting a surrogate pair), one per tick.
    function respond(m) {
      var json = JSON.stringify(m);
      if (json.length <= CHUNK) { reply(m); return; }
      var parts = [];
      for (var at = 0; at < json.length;) {
        var end = Math.min(json.length, at + CHUNK);
        if (end < json.length && /[\ud800-\udbff]/.test(json.charAt(end - 1))) end -= 1;
        parts.push(json.slice(at, end));
        at = end;
      }
      var k = 0;
      (function next() {
        if (k >= parts.length) return;
        reply({ type: 'cfx:response-chunk', id: m.id, index: k, count: parts.length, data: parts[k] });
        k += 1;
        later(next, 0);
      })();
    }

    function handleRequest(msg) {
      var p = msg.params || {};
      function ok(result) { respond({ type: 'cfx:response', id: msg.id, result: result }); }
      function fail(err) { respond({ type: 'cfx:response', id: msg.id, error: String(err && err.message || err) }); }
      switch (msg.method) {
        case 'storage.get': later(function () { ok(lsGet(MOCK_PREFIX + p.key)); }, 5); break;
        case 'storage.set':
          // Like browser mode: false when the browser refuses storage and the value is only kept
          // in memory; a full storage fails the request.
          try { var stored = lsSet(MOCK_PREFIX + p.key, p.value); later(function () { ok(stored); }, 5); } catch (e) { fail(e); }
          break;
        case 'file.open':
          // Synchronous so the browser still sees the user gesture.
          browserOpenFile({ accept: p.accept, binary: !!p.binary }).then(function (r) {
            if (!r) { ok(null); return; }
            ok(r.bytes ? { name: r.name, base64: bytesToB64(r.bytes) } : { name: r.name, text: r.text });
          }, fail);
          break;
        case 'file.save': {
          var data = p.text !== undefined ? p.text : (p.base64 ? b64ToBytes(p.base64) : '');
          browserSaveFile({ name: p.name, text: typeof data === 'string' ? data : undefined, bytes: typeof data === 'string' ? undefined : data, mime: p.mime })
            .then(function () { ok({ saved: true }); }, fail);
          break;
        }
        default: later(function () { fail('Unknown method ' + msg.method); }, 5);
      }
    }

    function simulateApply(msg) {
      var steps = 12, i = 0;
      var name = (msg.look && msg.look.name) || 'Look';
      (function tick() {
        if (i <= steps) {
          reply({ type: 'cfx:status', busy: true, progress: i / steps, text: 'Rendering “' + name + '” at ' + MOCK_INFO.width + '×' + MOCK_INFO.height + '… ' + Math.round(i / steps * 100) + '%' });
          i += 1;
          later(tick, 120);
        } else {
          var s = msg.look && typeof msg.look.strength === 'number' ? msg.look.strength : 1;
          if (msg.options && msg.options.passLayers && msg.look) {
            // Like the plugin: one layer per pass, the original above them at 100% − strength, Top on top.
            var n = LS.look.layerPasses(msg.look).length, top = LS.look.hasActiveTop(msg.look);
            reply({ type: 'cfx:status', busy: false, text: 'Mock host: applied “' + name + '” as ' + n + (n === 1 ? ' pass layer' : ' pass layers') +
              (s < 1 ? ', the original at ' + Math.round((1 - s) * 100) + '% above them for the ' + Math.round(s * 100) + '% strength' : '') +
              (top ? ' and a Top layer' : '') + '. Photoshop closes this window at this point.' });
            return;
          }
          // Like the plugin: baked (100%) in bake mode, or when tools in Top sit above a faded look.
          var baked = (msg.options && msg.options.strengthMode === 'bake') || (s < 1 && !!msg.look && LS.look.hasActiveTop(msg.look));
          var opacity = baked ? 100 : Math.round(s * 100);
          reply({ type: 'cfx:status', busy: false, text: 'Mock host: applied as layer “ChimeraFX · ' + name + '” at ' + opacity + '% opacity. Photoshop closes this window at this point.' });
        }
      })();
    }

    window.uxpHost = {
      __cfxMock: true,
      postMessage: function (raw) {
        var msg = raw;
        if (typeof msg === 'string') { try { msg = JSON.parse(msg); } catch (e) { return; } }
        if (!msg || !msg.type) return;
        if (msg.mid) { if (seen[msg.mid]) return; seen[msg.mid] = true; }
        if (msg.type === 'cfx:hello') later(sendImage, 120);
        else if (msg.type === 'cfx:request') handleRequest(msg);
        else if (msg.type === 'cfx:apply') later(function () { simulateApply(msg); }, 30);
        else if (msg.type === 'cfx:cancel') later(function () { reply({ type: 'cfx:status', busy: false, text: 'Mock host: cancelled. Photoshop closes this window at this point.' }); }, 30);
      }
    };
    if (window.console) console.info('[ChimeraFX] Photoshop mode without a plugin: using the built-in mock host.');
  }

  // ---------------------------------------------------------------------------
  // PNG codec (Photopea bridge)
  // ---------------------------------------------------------------------------
  // Photopea exchanges pixels only as encoded files: saveToOE('png') in, app.open(dataURL)
  // out. Coding PNG here keeps straight alpha exact (a canvas premultiplies it, which rounds
  // the colour of soft edges) and needs no DOM, so the bridge also runs headless in the
  // tests. zlib comes from CompressionStream / DecompressionStream ('deflate' is the RFC 1950
  // stream PNG uses); without them (old browsers) a canvas does the work.
  var PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  var PNG_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }; // by colour type
  var crcTable = null;

  function crc32(buf, start, end) {
    var t = crcTable, c, i, k;
    if (!t) {
      t = crcTable = new Int32Array(256);
      for (i = 0; i < 256; i++) {
        c = i;
        for (k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[i] = c;
      }
    }
    c = -1;
    for (i = start; i < end; i++) c = t[(c ^ buf[i]) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }

  function readU32(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0; }
  function writeU32(b, i, v) { b[i] = (v >>> 24) & 255; b[i + 1] = (v >>> 16) & 255; b[i + 2] = (v >>> 8) & 255; b[i + 3] = v & 255; }

  function hasZlibStreams() {
    return typeof window.CompressionStream === 'function' && typeof window.DecompressionStream === 'function' &&
      typeof window.Blob === 'function' && typeof window.Response === 'function';
  }

  function zlib(bytes, compress) {
    var Ctor = compress ? window.CompressionStream : window.DecompressionStream;
    var stream = new window.Blob([bytes]).stream().pipeThrough(new Ctor('deflate'));
    return new window.Response(stream).arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
  }

  function pngChunk(type, data) {
    var out = new Uint8Array(12 + data.length);
    writeU32(out, 0, data.length);
    for (var i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    writeU32(out, 8 + data.length, crc32(out, 4, 8 + data.length));
    return out;
  }

  /** RGBA8 (straight alpha) -> PNG bytes: 8-bit RGB when every pixel is opaque, else RGBA. */
  function pngEncode(rgba, w, h) {
    var n = w * h * 4, opaque = true, i;
    for (i = 3; i < n; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
    var bpp = opaque ? 3 : 4, stride = w * bpp;
    var raw = new Uint8Array((stride + 1) * h);
    var prev = new Uint8Array(stride), cur = new Uint8Array(stride), swap;
    for (var y = 0; y < h; y++) {
      var s = y * w * 4, o = y * (stride + 1), k;
      if (opaque) {
        for (k = 0; k < stride; k += 3, s += 4) { cur[k] = rgba[s]; cur[k + 1] = rgba[s + 1]; cur[k + 2] = rgba[s + 2]; }
      } else {
        for (k = 0; k < stride; k++) cur[k] = rgba[s + k];
      }
      raw[o++] = 4; // every row Paeth-filtered: a good fit for photographs
      for (k = 0; k < stride; k++) {
        var a = k >= bpp ? cur[k - bpp] : 0, b = prev[k], c = k >= bpp ? prev[k - bpp] : 0;
        var p = a + b - c, pa = p > a ? p - a : a - p, pb = p > b ? p - b : b - p, pc = p > c ? p - c : c - p;
        raw[o++] = (cur[k] - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      swap = prev; prev = cur; cur = swap;
    }
    return zlib(raw, true).then(function (z) {
      var ihdr = new Uint8Array(13);
      writeU32(ihdr, 0, w);
      writeU32(ihdr, 4, h);
      ihdr[8] = 8;                // bit depth
      ihdr[9] = opaque ? 2 : 6;   // RGB / RGBA (compression, filter method, interlace stay 0)
      var parts = [new Uint8Array(PNG_SIG), pngChunk('IHDR', ihdr), pngChunk('IDAT', z), pngChunk('IEND', new Uint8Array(0))];
      var total = 0, off = 0, j;
      for (j = 0; j < parts.length; j++) total += parts[j].length;
      var out = new Uint8Array(total);
      for (j = 0; j < parts.length; j++) { out.set(parts[j], off); off += parts[j].length; }
      return out;
    });
  }

  /** PNG bytes -> { width, height, data: Uint8ClampedArray RGBA8 (straight alpha) }. Not interlaced. */
  function pngDecode(input) {
    var b = input instanceof Uint8Array ? input : new Uint8Array(input);
    var i;
    for (i = 0; i < 8; i++) if (b[i] !== PNG_SIG[i]) return Promise.reject(new Error('Not a PNG file.'));
    var pos = 8, hdr = null, plte = null, trns = null, idat = [], total = 0;
    while (pos + 12 <= b.length) {
      var len = readU32(b, pos), type = String.fromCharCode(b[pos + 4], b[pos + 5], b[pos + 6], b[pos + 7]);
      var body = b.subarray(pos + 8, pos + 8 + len);
      if (type === 'IHDR') hdr = { w: readU32(body, 0), h: readU32(body, 4), depth: body[8], ctype: body[9], interlace: body[12] };
      else if (type === 'PLTE') plte = body;
      else if (type === 'tRNS') trns = body;
      else if (type === 'IDAT') { idat.push(body); total += body.length; }
      else if (type === 'IEND') break;
      pos += 12 + len;
    }
    if (!hdr || !PNG_CHANNELS[hdr.ctype] || [1, 2, 4, 8, 16].indexOf(hdr.depth) < 0 || hdr.interlace !== 0 ||
        !(hdr.w > 0 && hdr.h > 0) || (hdr.ctype === 3 && !plte)) {
      return Promise.reject(new Error('Unsupported PNG variant.'));
    }
    var z = new Uint8Array(total), off = 0;
    for (i = 0; i < idat.length; i++) { z.set(idat[i], off); off += idat[i].length; }
    return zlib(z, false).then(function (data) { return pngExpand(hdr, plte, trns, data); });
  }

  /** Undoes the row filters, then converts any colour type / bit depth to RGBA8. */
  function pngExpand(hdr, plte, trns, data) {
    var w = hdr.w, h = hdr.h, depth = hdr.depth, ct = hdr.ctype, ch = PNG_CHANNELS[ct];
    var bits = ch * depth, bpp = Math.max(1, bits >> 3), stride = Math.ceil(w * bits / 8);
    if (data.length < (stride + 1) * h) throw new Error('The PNG data is truncated.');
    var rows = new Uint8Array(stride * h);
    var pos = 0, y, k, o, up;
    for (y = 0; y < h; y++) {
      var f = data[pos++];
      o = y * stride; up = o - stride;
      if (f === 0) {
        for (k = 0; k < stride; k++) rows[o + k] = data[pos + k];
      } else if (f === 1) {
        for (k = 0; k < stride; k++) rows[o + k] = data[pos + k] + (k >= bpp ? rows[o + k - bpp] : 0);
      } else if (f === 2) {
        for (k = 0; k < stride; k++) rows[o + k] = data[pos + k] + (y ? rows[up + k] : 0);
      } else if (f === 3) {
        for (k = 0; k < stride; k++) rows[o + k] = data[pos + k] + (((k >= bpp ? rows[o + k - bpp] : 0) + (y ? rows[up + k] : 0)) >> 1);
      } else if (f === 4) {
        for (k = 0; k < stride; k++) {
          var a = k >= bpp ? rows[o + k - bpp] : 0, b = y ? rows[up + k] : 0, c = y && k >= bpp ? rows[up + k - bpp] : 0;
          var p = a + b - c, pa = p > a ? p - a : a - p, pb = p > b ? p - b : b - p, pc = p > c ? p - c : c - p;
          rows[o + k] = data[pos + k] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        }
      } else {
        throw new Error('Corrupt PNG (row filter ' + f + ').');
      }
      pos += stride;
    }
    var out = new Uint8ClampedArray(w * h * 4);
    var maxv = depth === 16 ? 65535 : (1 << depth) - 1;
    var t0 = -1, t1 = -1, t2 = -1;
    if (trns && ct === 0 && trns.length >= 2) t0 = (trns[0] << 8) | trns[1];
    if (trns && ct === 2 && trns.length >= 6) { t0 = (trns[0] << 8) | trns[1]; t1 = (trns[2] << 8) | trns[3]; t2 = (trns[4] << 8) | trns[5]; }
    function sample(row, x, c) { // channel c of pixel x, at the file's depth
      if (depth === 8) return rows[row + x * ch + c];
      if (depth === 16) { var q = row + (x * ch + c) * 2; return (rows[q] << 8) | rows[q + 1]; }
      var bit = (x * ch + c) * depth;
      return (rows[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & maxv;
    }
    function to8(v) { return depth === 8 ? v : depth === 16 ? ((v + 128) / 257) | 0 : Math.round(v * 255 / maxv); }
    for (y = 0; y < h; y++) {
      var row = y * stride, di = y * w * 4;
      for (var x = 0; x < w; x++, di += 4) {
        var v0 = sample(row, x, 0);
        if (ct === 6) {
          out[di] = to8(v0); out[di + 1] = to8(sample(row, x, 1)); out[di + 2] = to8(sample(row, x, 2)); out[di + 3] = to8(sample(row, x, 3));
        } else if (ct === 2) {
          var v1 = sample(row, x, 1), v2 = sample(row, x, 2);
          out[di] = to8(v0); out[di + 1] = to8(v1); out[di + 2] = to8(v2);
          out[di + 3] = v0 === t0 && v1 === t1 && v2 === t2 ? 0 : 255;
        } else if (ct === 3) {
          var pi = v0 * 3;
          if (pi + 2 < plte.length) { out[di] = plte[pi]; out[di + 1] = plte[pi + 1]; out[di + 2] = plte[pi + 2]; }
          out[di + 3] = trns && v0 < trns.length ? trns[v0] : 255;
        } else if (ct === 4) {
          out[di] = out[di + 1] = out[di + 2] = to8(v0);
          out[di + 3] = to8(sample(row, x, 1));
        } else {
          out[di] = out[di + 1] = out[di + 2] = to8(v0);
          out[di + 3] = v0 === t0 ? 0 : 255;
        }
      }
    }
    return { width: w, height: h, data: out };
  }

  /** Canvas fallbacks: exact for opaque pixels (a canvas premultiplies alpha). */
  function canvasEncode(rgba, w, h) {
    return new Promise(function (resolve, reject) {
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      var ctx = c.getContext('2d');
      var id = ctx.createImageData(w, h);
      id.data.set(rgba);
      ctx.putImageData(id, 0, 0);
      c.toBlob(function (blob) {
        if (!blob) { reject(new Error('The browser could not encode the image.')); return; }
        blobToBytes(blob).then(resolve, reject);
      }, 'image/png');
    });
  }

  function canvasDecode(bytes) {
    var blob = new window.Blob([bytes], { type: 'image/png' });
    function draw(src, w, h) {
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      var ctx = c.getContext('2d');
      ctx.drawImage(src, 0, 0);
      return { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data };
    }
    if (typeof window.createImageBitmap === 'function') {
      return window.createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).then(function (bmp) {
        var r = draw(bmp, bmp.width, bmp.height);
        if (bmp.close) bmp.close();
        return r;
      });
    }
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); try { resolve(draw(img, img.naturalWidth, img.naturalHeight)); } catch (e) { reject(e); } };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('The image from Photopea could not be decoded.')); };
      img.src = url;
    });
  }

  H.png = {
    /** encode(rgba, width, height) -> Promise<Uint8Array> */
    encode: function (rgba, w, h) { return hasZlibStreams() ? pngEncode(rgba, w, h) : canvasEncode(rgba, w, h); },
    /** decode(bytes | ArrayBuffer) -> Promise<{ width, height, data }>; interlaced files go through a canvas */
    decode: function (bytes) {
      if (!hasZlibStreams()) return canvasDecode(bytes);
      return pngDecode(bytes).catch(function (err) {
        if (typeof window.createImageBitmap !== 'function' && typeof window.Image !== 'function') throw err;
        return canvasDecode(bytes);
      });
    }
  };

  // ---------------------------------------------------------------------------
  // Photopea host (docs/PHOTOPEA.md)
  // ---------------------------------------------------------------------------
  // Script rules (verified against Photopea's script runner, built 2026-12-03): it is its own
  // interpreter for a subset of JavaScript. A native error (say, reading a property of
  // nothing) ends the script without 'done' and without reaching a try/catch, so scripts check
  // before they touch. There is no `throw` and `||` does not short-circuit. Every access to a
  // document or layer returns a new wrapper object: compare ids, never objects. A variable
  // that holds null is not assigned in place, and `a.b++` / `a[i] = v` misbehave, so the
  // scripts start variables at 0 and assign members by name. Lines starting with '#' are
  // dropped: every script is one line. Names start with "c" (no clash with Photopea's globals).
  var PP_PREFS_KEY = 'chimerafx.photopea'; // { allLayers }
  var PP_LAYER_PREFIX = 'ChimeraFX · ';    // the same layer name as the Photoshop plugin
  var PP_MAX_PIXELS = 40e6;                // like images opened in the browser
  // Timeouts in ms (UI.host.photopea.timing; the tests shorten them).
  var PP_TIMING = {
    start: 20000,                          // until Photopea starts a script
    run: 300000,                           // until it finishes one (saveToOE of a large document)
    land: 120000,                          // until a placed image shows up as a layer
    poll: 200,                             // between "has it landed?" checks
    handshake: [2500, 4000, 6000, 8000, 12000] // first contact, retried while a framing page starts Photopea
  };

  var pp = {
    seq: 0,
    queue: [],      // requests waiting to be sent
    current: null,  // the request Photopea is working on (one at a time)
    listening: false,
    target: null,   // where the Studio's image came from: Apply goes there
    job: null,      // the running Apply: { cancelled, sent, task }
    prefs: null,
    fit: null       // the panel's hidden edges and the padding that keeps the Studio in view (ppWatchVisible)
  };

  function ppPrefs() {
    if (!pp.prefs) {
      var p = lsGet(PP_PREFS_KEY);
      pp.prefs = { allLayers: !!(p && p.allLayers) };
    }
    return pp.prefs;
  }

  /** A string literal for a Photopea script: JSON quoting with every non-ASCII character escaped. */
  function ppQuote(s) {
    return JSON.stringify(String(s)).replace(/[\u007f-\uffff]/g, function (chr) {
      return '\\u' + ('000' + chr.charCodeAt(0).toString(16)).slice(-4);
    });
  }
  function ppNum(v) { v = Number(v); return isFinite(v) ? String(Math.round(v)) : '0'; }

  function ppPost(data) {
    var parent = null;
    try { parent = window.parent; } catch (e) { parent = null; }
    if (!parent || parent === window) throw new Error('ChimeraFX Studio is not running inside Photopea: open it with the ChimeraFX button in Photopea’s plugin bar.');
    parent.postMessage(data, '*');
  }

  function isArrayBuffer(v) { return Object.prototype.toString.call(v) === '[object ArrayBuffer]'; }

  function ppListen() {
    if (pp.listening) return;
    pp.listening = true;
    window.addEventListener('message', ppOnMessage, false);
  }

  /**
   * Photopea sends every reply to every plugin frame. Ours are tagged 'cfx:<nonce>:' and come
   * as one run: b (begin), d:<json> (data) and files, e:<code> (failure), z (end), then the
   * sentinel s. 'done', other plugins' echoes and files outside our b…z run are ignored.
   */
  function ppOnMessage(e) {
    if (!e || e.source !== window.parent) return; // only the frame that hosts us speaks for Photopea
    var req = pp.current, d = e.data;
    if (!req || req.done) return;
    if (typeof d === 'string') {
      if (d.slice(0, req.tag.length) !== req.tag) return;
      var kind = d.charAt(req.tag.length), payload = d.slice(req.tag.length + 2);
      if (kind === 'b') {
        req.begun = true;
        ppArm(req, req.opts.runTimeout || PP_TIMING.run, false);
        return;
      }
      if (!req.begun) return;
      if (kind === 'd') {
        var v;
        try { v = JSON.parse(payload); } catch (err) { ppSettle(req, new Error('Photopea sent data ChimeraFX could not read.')); return; }
        req.data.push(v);
      } else if (kind === 'e') {
        ppSettle(req, ppError(payload, req.opts.target));
      } else if (kind === 'z') {
        ppSettle(req, null);
      } else if (kind === 's') {
        // Photopea runs scripts in order: the sentinel overtaking 'z' means the script died.
        ppSettle(req, new Error('Photopea could not ' + (req.opts.what || 'run ChimeraFX’s script') + ' (its script stopped with an error).'));
      }
      return;
    }
    if (isArrayBuffer(d) && req.begun) req.files.push(d);
  }

  function ppError(code, t) {
    var doc = t ? '“' + t.name + '”' : 'The document';
    switch (code) {
      case 'docgone': return new Error(doc + ' is no longer open in Photopea, or it was renamed or resized. Click Reload to read the current document.');
      case 'layergone': return new Error('The layer “' + (t && t.layerName) + '” is no longer in ' + doc + '. Click Reload to read the current layer.');
      case 'placedgone': return new Error('Photopea added the layer, but ChimeraFX could not find it again to name it.');
      default: return new Error('Photopea: ' + code);
    }
  }

  function ppArm(req, ms, starting) {
    if (req.timer) clearTimeout(req.timer);
    req.timer = setTimeout(function () {
      var err = new Error(starting ? 'Photopea did not answer.' : 'Photopea did not finish in time (' + (req.opts.what || 'script') + ').');
      err.notStarted = starting;
      ppSettle(req, err);
    }, ms);
  }

  function ppSettle(req, err) {
    if (req.done) return;
    req.done = true;
    if (req.timer) clearTimeout(req.timer);
    req.timer = null;
    if (pp.current === req) pp.current = null;
    if (err) req.reject(err); else req.resolve({ data: req.data, files: req.files });
    ppNext();
  }

  function ppNext() {
    if (pp.current || !pp.queue.length) return;
    var req = pp.current = pp.queue.shift();
    pp.seq += 1;
    req.tag = 'cfx:' + sessionTag + 'p' + pp.seq + ':';
    var out = {
      data: function (expr) { return 'app.echoToOE(' + ppQuote(req.tag + 'd:') + '+JSON.stringify(' + expr + '));'; },
      fail: function (code) { return 'app.echoToOE(' + ppQuote(req.tag + 'e:' + code) + ');'; }
    };
    var script;
    try {
      script = 'app.echoToOE(' + ppQuote(req.tag + 'b') + ');try{' + req.build(out) + '}catch(cE){app.echoToOE(' + ppQuote(req.tag + 'e:') +
        '+String(cE&&cE.message?cE.message:cE));}app.echoToOE(' + ppQuote(req.tag + 'z') + ');';
      ppListen();
      ppArm(req, req.opts.timeout || PP_TIMING.start, true);
      ppPost(script);
      ppPost('app.echoToOE(' + ppQuote(req.tag + 's') + ');');
    } catch (e) {
      ppSettle(req, e);
    }
  }

  /**
   * Runs one script in Photopea; requests queue up and run one at a time. build(out) returns
   * the script body: out.data(expr) sends JSON back, out.fail(code) reports a known failure.
   * opts: { what (for messages), target (for messages), timeout (to start), runTimeout }.
   * Resolves { data: [values], files: [ArrayBuffer] }.
   */
  function ppRequest(build, opts) {
    return new Promise(function (resolve, reject) {
      pp.queue.push({ build: build, opts: opts || {}, resolve: resolve, reject: reject, data: [], files: [], begun: false, done: false, timer: null });
      ppNext();
    });
  }

  // --- scripts ---------------------------------------------------------------
  var PPS = {
    /** Runs `each` for every layer (cX) of document `doc`, groups included, top-down. */
    walk: function (doc, each) {
      return 'var cS=[' + doc + '.layers];while(cS.length>0){var cA=cS.pop();for(var cJ=0;cJ<cA.length;cJ++){var cX=cA[cJ];' + each +
        'if(cX.typename=="LayerSet"){var cK=cX.layers;if(cK)cS.push(cK);}}}';
    },
    /** cD = the target document, or 0 when it is gone (matched by name, size and source). */
    findDoc: function (t) {
      return 'var cD=0;var cN=app.documents.length;for(var cI=0;cI<cN;cI++){var cC=app.documents[cI];' +
        'if(cC.name==' + ppQuote(t.name) + '&&cC.width==' + ppNum(t.w) + '&&cC.height==' + ppNum(t.h) + '&&String(cC.source)==' + ppQuote(t.src) + '){' +
        'if(cD==0)cD=cC;if(cI==' + ppNum(t.index) + ')cD=cC;}}';
    },
    /** The active document and layer: { docs, doc: { name, w, h, res, src, index, count, maxId, layer } | 0 }. */
    info: function (o) {
      return 'var r={docs:app.documents.length,doc:0};if(r.docs>0){var cD=app.activeDocument;' +
        'var q={name:cD.name,w:cD.width,h:cD.height,res:cD.resolution,src:String(cD.source),index:-1,count:0,maxId:0,layer:0};' +
        'for(var cI=0;cI<r.docs;cI++){var cC=app.documents[cI];if(q.index<0&&cC.name==q.name&&cC.width==q.w&&cC.height==q.h&&String(cC.source)==q.src)q.index=cI;}' +
        PPS.walk('cD', 'q.count=q.count+1;if(cX.id>q.maxId)q.maxId=cX.id;') +
        'var cL=cD.activeLayer;if(cL.selected){var cB=cL.bounds;q.layer={name:cL.name,id:cL.id,type:cL.typename,kind:cL.kind,' +
        'bg:cL.isBackgroundLayer,visible:cL.visible,grouped:cL.grouped,bounds:[cB[0].value,cB[1].value,cB[2].value,cB[3].value]};}' +
        'r.doc=q;}' + o.data('r');
    },
    /** saveToOE of the whole document: everything visible. */
    readComposite: function (o, t) {
      return PPS.findDoc(t) + 'if(cD==0){' + o.fail('docgone') + '}else{app.activeDocument=cD;cD.saveToOE("png");' + o.data('1') + '}';
    },
    /**
     * One layer alone: duplicated into a temporary transparent document of the same size
     * (so it keeps its place on the canvas), at 100% opacity in Normal mode, exported, closed.
     * The user's document and its history are left as they were.
     */
    readLayer: function (o, t) {
      return PPS.findDoc(t) + 'if(cD==0){' + o.fail('docgone') + '}else{app.activeDocument=cD;var cL=0;' +
        PPS.walk('cD', 'if(cX.id==' + ppNum(t.layerId) + ')cL=cX;') +
        'if(cL==0){' + o.fail('layergone') + '}else{var cT=app.documents.add(cD.width,cD.height,cD.resolution,"ChimeraFX");' +
        'app.activeDocument=cD;cL.duplicate(cT);app.activeDocument=cT;var cY=cT.layers[0];' +
        'cY.visible=true;cY.opacity=100;cY.fillOpacity=100;cY.blendMode="norm";if(cY.grouped)cY.grouped=false;' +
        'cT.saveToOE("png");cT.close();app.activeDocument=cD;' + o.data('1') + '}}';
    },
    /**
     * Places the PNG as a smart object (Photopea's own gallery plugin does the same) above the
     * source layer (above the last layer ChimeraFX made from it, so passes stack upwards), or
     * above the top layer for all visible layers. Loading is asynchronous: returns { maxId }
     * so the new layer can be recognised by its id.
     */
    place: function (o, t, dataUrl) {
      // Goes into the script between plain quotes (no JSON pass over tens of megabytes): base64 only.
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) throw new Error('Not a PNG data URL.');
      var layer = t.mode === 'layer';
      return PPS.findDoc(t) + 'if(cD==0){' + o.fail('docgone') + '}else{app.activeDocument=cD;var cL=0;var cP=0;var cM=0;' +
        PPS.walk('cD', 'if(cX.id>cM)cM=cX.id;' + (layer ? 'if(cX.id==' + ppNum(t.layerId) + ')cL=cX;if(cX.id==' + ppNum(t.lastId || -1) + ')cP=cX;' : '')) +
        (layer ? 'if(cL==0){' + o.fail('layergone') + '}else{if(cP==0)cD.activeLayer=cL;else cD.activeLayer=cP;' : '{cD.activeLayer=cD.layers[0];') +
        'app.open("' + dataUrl + '",null,true);' + o.data('{maxId:cM}') + '}}';
    },
    /** { id } of the newest layer above maxId, 0 while Photopea is still loading it. */
    landed: function (o, t, maxId) {
      return PPS.findDoc(t) + 'if(cD==0){' + o.fail('docgone') + '}else{var cM=0;' +
        PPS.walk('cD', 'if(cX.id>' + ppNum(maxId) + '&&cX.id>cM)cM=cX.id;') + o.data('{id:cM}') + '}';
    },
    /** Rasterizes, (top) moves, names, sets the opacity and clips the placed layer. */
    finish: function (o, t, id, name, opacity, clip) {
      return PPS.findDoc(t) + 'if(cD==0){' + o.fail('docgone') + '}else{app.activeDocument=cD;var cL=0;' +
        PPS.walk('cD', 'if(cX.id==' + ppNum(id) + ')cL=cX;') +
        'if(cL==0){' + o.fail('placedgone') + '}else{cD.activeLayer=cL;if(cL.kind==1)cL.rasterize();' +
        (t.mode === 'layer' ? '' : 'if(cD.layers[0].id!=' + ppNum(id) + ')cL.move(cD.layers[0],ElementPlacement.PLACEBEFORE);') +
        'cL.name=' + ppQuote(name) + ';cL.opacity=' + ppNum(opacity) + ';' + (clip ? 'if(!cL.grouped)cL.grouped=true;' : '') +
        o.data('{id:cL.id,name:cL.name,opacity:cL.opacity,grouped:cL.grouped,kind:cL.kind}') + '}}';
    }
  };

  // --- reading ---------------------------------------------------------------
  /** The first request, retried while a framing page may still be starting Photopea. */
  function ppHandshake() {
    var waits = PP_TIMING.handshake, attempt = 0;
    function once() {
      return ppRequest(PPS.info, { what: 'read the document', timeout: waits[attempt], runTimeout: 30000 }).catch(function (err) {
        if (err && err.notStarted && attempt < waits.length - 1) { attempt += 1; return once(); }
        if (err && err.notStarted) throw new Error('Photopea did not answer. Open ChimeraFX with the ChimeraFX button in Photopea’s plugin bar.');
        throw err;
      });
    }
    return once();
  }

  /**
   * Reads what Apply will work on: the active layer alone when it is a pixel layer (or smart
   * object) with pixels, else (and with "Use all visible layers") everything visible.
   * Resolves { info, image: { width, height, data, full: true } | null }.
   */
  function ppLoad() {
    emitStatus({ text: 'Connecting to Photopea…', busy: true, phase: 'init' });
    return ppHandshake().then(function (r) {
      var res = r.data[0] || {}, d = res.doc;
      if (!res.docs || !d) {
        pp.target = null;
        H.info = { host: 'photopea', docName: '', layerName: '', noDocument: true };
        return { info: H.info, image: null };
      }
      if (!(d.w > 0 && d.h > 0)) throw new Error('Photopea reported an empty document.');
      if (d.w * d.h > PP_MAX_PIXELS) {
        throw new Error('“' + d.name + '” has ' + (d.w * d.h / 1e6).toFixed(1) + ' megapixels; ChimeraFX in Photopea works on documents up to ' +
          (PP_MAX_PIXELS / 1e6) + ' MP. Reduce it with Image › Image Size, then click Reload.');
      }
      var L = d.layer || null;
      var pixels = !!(L && L.type !== 'LayerSet' && (L.kind === 0 || L.kind === 1) && L.bounds &&
        L.bounds[2] > L.bounds[0] && L.bounds[3] > L.bounds[1]);
      var layerMode = pixels && !ppPrefs().allLayers;
      var t = {
        name: String(d.name), w: d.w, h: d.h, src: String(d.src), index: d.index | 0,
        mode: layerMode ? 'layer' : 'composite',
        layerId: layerMode ? L.id : 0, layerName: layerMode ? String(L.name) : '',
        clip: layerMode && !L.bg
      };
      // A visible layer that is the only one is its own composite: no temporary document needed.
      var direct = !layerMode || (d.count <= 1 && L.visible);
      emitStatus({ text: 'Reading “' + t.name + '”' + (layerMode ? ' › ' + t.layerName : '') + ' from Photopea…', busy: true, phase: 'init' });
      return ppRequest(function (o) { return direct ? PPS.readComposite(o, t) : PPS.readLayer(o, t); },
        { what: 'read the image', target: t, timeout: 60000 }).then(function (r2) {
        var file = r2.files[r2.files.length - 1];
        if (!file) throw new Error('Photopea sent no image.');
        emitStatus({ text: 'Decoding ' + t.w + ' × ' + t.h + '…', busy: true, phase: 'init' });
        return H.png.decode(file);
      }).then(function (img) {
        if (img.width !== t.w || img.height !== t.h) {
          throw new Error('Photopea sent a ' + img.width + ' × ' + img.height + ' image for a ' + t.w + ' × ' + t.h + ' document.');
        }
        var old = pp.target; // reading the same source again keeps stacking above its last pass
        if (old && old.lastId && old.mode === t.mode && old.layerId === t.layerId && old.name === t.name && old.src === t.src &&
            old.w === t.w && old.h === t.h) t.lastId = old.lastId;
        pp.target = t;
        H.info = {
          host: 'photopea', docName: t.name,
          layerName: layerMode ? t.layerName : (d.count <= 1 && L ? String(L.name) : 'All visible layers'),
          width: t.w, height: t.h, mode: t.mode, clipToSource: t.clip, reedit: false
        };
        emitStatus({ text: '', busy: false, phase: 'init' });
        return { info: H.info, image: { width: img.width, height: img.height, data: img.data, full: true } };
      });
    }).catch(function (err) {
      emitStatus({ text: '', busy: false, phase: 'init' });
      throw err;
    });
  }

  // --- applying --------------------------------------------------------------
  function ppCancelled() { var e = new Error('Apply cancelled'); e.cancelled = true; return e; }

  function ppWaitForLayer(t, maxId) {
    var t0 = Date.now();
    return new Promise(function (resolve, reject) {
      (function poll() {
        ppRequest(function (o) { return PPS.landed(o, t, maxId); }, { what: 'find the new layer', target: t }).then(function (r) {
          var id = r.data[0] && r.data[0].id;
          if (id > 0) { resolve(id); return; }
          if (Date.now() - t0 > PP_TIMING.land) { reject(new Error('Photopea did not add the layer within ' + Math.round(PP_TIMING.land / 1000) + ' s.')); return; }
          emitStatus({ text: 'Photopea is adding the layer…', busy: true, progress: 0.95, phase: 'host' });
          setTimeout(poll, PP_TIMING.poll);
        }, reject);
      })();
    });
  }

  /**
   * Renders the look on the full-resolution image (the one read at init/reload), encodes it
   * and adds it to the document it came from as "ChimeraFX · <look>": above the source layer
   * and clipped to it, or at the top for all visible layers. Strength becomes the layer
   * opacity (options.strengthMode 'bake' renders it into the pixels instead).
   */
  function ppApply(look, options) {
    if (pp.job) return Promise.reject(new Error('An Apply is already running.'));
    var t = pp.target, R = UI.renderer;
    if (!t) return Promise.reject(new Error('There is no Photopea image to apply to. Open a document in Photopea, then click Reload.'));
    if (!R || !R.canExportFull || !R.canExportFull()) return Promise.reject(new Error('The full-resolution image from Photopea is not loaded. Click Reload.'));
    look = JSON.parse(JSON.stringify(look || {}));
    var bake = !!(options && options.strengthMode === 'bake');
    var strength = typeof look.strength === 'number' ? Math.max(0, Math.min(1, look.strength)) : 1;
    // Tools in Top sit above the strength blend, so a layer opacity would fade them too:
    // such a look bakes its strength into the pixels (the Photoshop plugin does the same).
    var topBake = !bake && strength < 1 && LS.look.hasActiveTop(look);
    if (topBake) bake = true;
    if (!bake) look.strength = 1;
    var opacity = bake ? 100 : Math.round(strength * 100);
    var name = PP_LAYER_PREFIX + (look.name || 'Look');
    var job = pp.job = { cancelled: false, sent: false, task: null };
    function status(text, p) { emitStatus({ text: text, busy: true, progress: p, phase: 'host' }); }
    function check() { if (job.cancelled) throw ppCancelled(); }
    status('Rendering “' + (look.name || 'Look') + '” at ' + t.w + ' × ' + t.h + '…', 0);
    job.task = R.exportFull(look, {
      onProgress: function (f, label) { status((label || 'Rendering') + '… ' + Math.round(f * 100) + '%', f * 0.8); }
    });
    return job.task.promise.then(function (res) {
      check();
      if (res.width !== t.w || res.height !== t.h) throw new Error('The image no longer matches the Photopea document. Click Reload.');
      var data = res.data;
      if (t.clip) { // clipped to its source: cover every pixel the source has, once
        for (var i = 3; i < data.length; i += 4) if (data[i] > 0) data[i] = 255;
      }
      status('Encoding the layer…', 0.82);
      return H.png.encode(data, res.width, res.height);
    }).then(function (png) {
      check();
      status('Sending the layer to Photopea…', 0.88);
      job.sent = true; // from here on Photopea has it: no more cancelling
      var url = 'data:image/png;base64,' + bytesToB64(png);
      return ppRequest(function (o) { return PPS.place(o, t, url); }, { what: 'add the layer', target: t, timeout: 60000 });
    }).then(function (r) {
      status('Photopea is adding the layer…', 0.92);
      return ppWaitForLayer(t, (r.data[0] && r.data[0].maxId) || 0);
    }).then(function (id) {
      status('Naming the layer…', 0.97);
      return ppRequest(function (o) { return PPS.finish(o, t, id, name, opacity, t.clip); }, { what: 'name the layer', target: t });
    }).then(function (r) {
      pp.job = null;
      var done = r.data[0] || {};
      if (done.id > 0 && t.mode === 'layer') t.lastId = done.id; // the next pass from this source goes above this one
      var pct = typeof done.opacity === 'number' ? Math.round(done.opacity) : opacity;
      emitStatus({ text: 'Added “' + name + '” to Photopea' + (bake ? '' : ' at ' + pct + '% opacity') + '.' +
        (topBake ? ' Its strength (' + Math.round(strength * 100) + '%) is baked into the pixels because tools in Top sit above it.' : ''), busy: false, phase: 'host' });
      return true;
    }, function (err) {
      pp.job = null;
      throw err;
    });
  }

  // --- the visible part of the panel -------------------------------------------
  // Photopea right-aligns a plugin's floating panel to its plugin bar and puts its top below
  // its toolbar, without keeping it inside its window, and the panel can't be dragged (seen in
  // Photopea 2026-12-04). In a window narrower than the panel needs, the panel's left side is
  // outside the window; in a short one, its bottom. IntersectionObserver measures a frame
  // against the top-level window even across origins, so two 1-px probes, one along the
  // panel's top edge and one down its right edge (the edges Photopea keeps in view), tell how
  // much is hidden. The Studio then pads itself into the part that shows, down to PP_FIT_MIN
  // (still usable there; below that the rest stays hidden on the left and at the bottom), and
  // centres its dialogs, the Apply progress and the toasts there too.
  var PP_FIT_MIN = { w: 860, h: 600 };
  var PP_FIT_STEPS = 500; // observer thresholds: a change of about 2 px is reported
  var PP_FIT_CSS =
    'html.pp-fit body,html.pp-fit .modal-back,html.pp-fit .busy-back,html.pp-fit .drop-overlay{' +
    'padding-left:var(--pp-fit-left,0px);padding-bottom:var(--pp-fit-bottom,0px);}' +
    'html.pp-fit .toasts{margin:0 0 var(--pp-fit-bottom,0px) calc(var(--pp-fit-left,0px) / 2);' +
    'max-width:calc(100vw - 32px - var(--pp-fit-left,0px));}';

  /** The padding { left, bottom } (whole px) that keeps the Studio in the visible part. */
  function ppFitPadding(hidden, vw, vh) {
    return {
      left: Math.max(0, Math.min(Math.ceil(hidden.left || 0), Math.floor(vw - PP_FIT_MIN.w))),
      bottom: Math.max(0, Math.min(Math.ceil(hidden.bottom || 0), Math.floor(vh - PP_FIT_MIN.h)))
    };
  }

  /**
   * Starts watching which part of the panel Photopea shows (once, inside Photopea only). Does
   * nothing without IntersectionObserver, so the DOM is never touched there.
   */
  function ppWatchVisible() {
    var IO = window.IntersectionObserver;
    if (pp.fit || typeof IO !== 'function') return;
    var framed = false;
    try { framed = !!(window.parent && window.parent !== window); } catch (e) { framed = true; }
    var doc = window.document, body = framed && doc && doc.body, root = body && doc.documentElement;
    if (!root) return;
    var fit = pp.fit = { hidden: { left: 0, bottom: 0 }, left: 0, bottom: 0 };
    var css = doc.createElement('style');
    css.textContent = PP_FIT_CSS;
    (doc.head || body).appendChild(css);
    function probe(style) {
      var d = doc.createElement('div');
      d.className = 'pp-probe';
      d.setAttribute('aria-hidden', 'true');
      d.style.cssText = 'position:fixed;pointer-events:none;opacity:0;' + style;
      body.appendChild(d);
      return d;
    }
    var across = probe('left:0;right:0;top:0;height:1px;');
    var down = probe('top:0;bottom:0;right:0;width:1px;');
    function apply() {
      var p = ppFitPadding(fit.hidden, window.innerWidth, window.innerHeight);
      if (p.left === fit.left && p.bottom === fit.bottom) return;
      fit.left = p.left;
      fit.bottom = p.bottom;
      // Everything is border-box (styles.css): the app shrinks into the visible part, and the
      // viewer and the panels follow their own size (ResizeObserver).
      root.style.setProperty('--pp-fit-left', p.left + 'px');
      root.style.setProperty('--pp-fit-bottom', p.bottom + 'px');
      root.classList.toggle('pp-fit', !!(p.left || p.bottom));
    }
    var steps = [];
    for (var i = 0; i <= PP_FIT_STEPS; i++) steps.push(i / PP_FIT_STEPS);
    var io = new IO(function (entries) {
      for (var k = 0; k < entries.length; k++) {
        var e = entries[k], b = e.boundingClientRect, r = e.intersectionRect;
        // Not showing at all (another tab of the panel group is in front): keep the last fit.
        if (!e.isIntersecting || !r || !(r.width > 0 && r.height > 0)) continue;
        if (e.target === across) fit.hidden.left = Math.max(0, r.left - b.left);
        else if (e.target === down) fit.hidden.bottom = Math.max(0, b.bottom - r.bottom);
      }
      apply();
    }, { threshold: steps });
    io.observe(across);
    io.observe(down);
    // A frame resized by Photopea leaves another minimum to keep (the observer reports the rest).
    window.addEventListener('resize', apply, false);
  }

  H.photopea = {
    LAYER_PREFIX: PP_LAYER_PREFIX,
    MAX_PIXELS: PP_MAX_PIXELS,
    timing: PP_TIMING,
    FIT_MIN: PP_FIT_MIN,
    /** The panel's hidden edges and the padding applied: { hidden: { left, bottom }, left, bottom } (null until watched). */
    fit: function () { return pp.fit ? JSON.parse(JSON.stringify(pp.fit)) : null; },
    /** "Use all visible layers" (saved): read the composite even when a pixel layer is active. */
    allLayers: function () { return ppPrefs().allLayers; },
    setAllLayers: function (on) {
      ppPrefs().allLayers = !!on;
      try { lsSet(PP_PREFS_KEY, pp.prefs); } catch (e) { /* kept for this session */ }
      return pp.prefs.allLayers;
    },
    /** For tests and debugging: what the bridge is doing. */
    state: function () {
      return {
        target: pp.target ? JSON.parse(JSON.stringify(pp.target)) : null,
        busy: !!pp.current, queued: pp.queue.length, applying: !!pp.job, listening: pp.listening
      };
    },
    /** Runs a raw script body (debugging): build(out) as for the internal requests. */
    request: function (build, opts) { return ppRequest(build, opts); }
  };

  // ---------------------------------------------------------------------------
  // Blender host (docs/BLENDER.md)
  // ---------------------------------------------------------------------------
  // The page comes from the add-on's server (same origin), so requests are plain fetches to
  // /api/…. The session token in the header is what lets this window, and only this one,
  // drive Blender: another page can't read it, and a cross-site request can't send the header
  // without a preflight the add-on never approves. A newer Edit Look… replaces the session;
  // this window's requests are then refused with a message saying so.
  var BL_HEADER = 'X-ChimeraFX-Session';
  // Timeouts in ms (UI.host.blender.timing; the tests shorten them).
  var BL_TIMING = {
    request: 30000,        // init, storage, the image
    apply: 300000,         // Blender renders the look at full size (cfx-render), then answers
    render: 3600000        // a preview render can take as long as the scene takes
  };
  var bl = { session: null, applying: false, rendering: false, requests: 0 };

  // Craft apps use the same server protocol through the ChimeraFX bridge (kind 'craft').
  var CRAFT_APPS = { photocraft: 'PhotoCraft', lightcraft: 'LightCraft', filmcraft: 'FilmCraft', effectcraft: 'EffectCraft' };
  function isServerHost() { return H.kind === 'blender' || H.kind === 'craft'; }
  /** Craft, editing an image file (chimerafx-craft edit; LightCraft's Edit in Other Editor…). */
  function isFileHost() { return H.kind === 'craft' && query('app') === 'file'; }
  /** The app a server host stands for, for messages: Blender, the Craft app's name, or the file. */
  function srvName() {
    if (H.kind !== 'craft') return 'Blender';
    if (isFileHost()) return H.info && H.info.docName ? String(H.info.docName) : 'the file';
    if (H.info && H.info.appName) return String(H.info.appName);
    var a = query('app');
    return (a && CRAFT_APPS[a]) || 'the Craft app';
  }
  H.appName = function () {
    return isServerHost() ? srvName() : H.kind === 'photopea' ? 'Photopea' : H.kind === 'photoshop' ? 'Photoshop' : '';
  };

  function blSession() {
    if (bl.session === null) bl.session = query('session') || '';
    return bl.session;
  }

  function blNotReached() {
    if (H.kind === 'craft') {
      return new Error('The ChimeraFX bridge for ' + srvName() + ' isn’t running any more. Start it again ' +
        '(chimerafx-craft ' + (query('app') || 'photocraft') + '): it opens a new ChimeraFX Studio window.');
    }
    return new Error('Blender is not reachable. Is it still open, with the ChimeraFX add-on enabled? ' +
      'Open ChimeraFX Studio again with Edit Look… on the ChimeraFX node.');
  }

  /**
   * One request to the add-on. opts: { method, json (body), binary (resolve an ArrayBuffer),
   * timeout }. Resolves the JSON answer; an answer that isn't 2xx rejects with the add-on's
   * { error } text when it sent one.
   */
  function blFetch(path, opts) {
    opts = opts || {};
    var F = window.fetch;
    if (typeof F !== 'function') return Promise.reject(new Error('This browser can’t talk to ' + srvName() + ' (it has no fetch).'));
    var headers = {};
    headers[BL_HEADER] = blSession();
    if (opts.json !== undefined) headers['Content-Type'] = 'application/json';
    var Ctrl = window.AbortController, ctrl = typeof Ctrl === 'function' ? new Ctrl() : null;
    var init = { method: opts.method || 'GET', headers: headers, cache: 'no-store' };
    if (opts.json !== undefined) init.body = JSON.stringify(opts.json);
    if (ctrl) init.signal = ctrl.signal;
    var route = path.split('?')[0];
    bl.requests += 1;
    // The timeout settles the request itself: a fetch that ignores the abort must not leave
    // the Studio waiting.
    return new Promise(function (resolve, reject) {
      var settled = false;
      function settle(fn, v) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        bl.requests -= 1;
        fn(v);
      }
      var timer = setTimeout(function () {
        if (ctrl) { try { ctrl.abort(); } catch (e) { /* ignore */ } }
        settle(reject, new Error(srvName() + ' did not answer in time (' + route + ').'));
      }, opts.timeout || BL_TIMING.request);
      var p;
      try { p = Promise.resolve(F.call(window, path, init)); } catch (e) { p = Promise.reject(e); }
      p.then(function (res) {
        if (!res.ok) {
          return res.text().then(function (text) {
            var msg = '';
            try { var j = JSON.parse(text); msg = j && j.error ? String(j.error) : ''; } catch (e) { msg = ''; }
            throw new Error(msg || (srvName() + ' answered ' + res.status + ' to ' + route + '.'));
          });
        }
        return opts.binary ? res.arrayBuffer() : res.json();
      }).then(function (v) { settle(resolve, v); }, function (err) {
        // fetch rejects with a TypeError when nothing listens on the port any more.
        settle(reject, err && err.name === 'TypeError' ? blNotReached() : err);
      });
    });
  }

  /** The frame Blender rendered for the node: meta { width, height, url } -> { width, height, data, full: false }. */
  function blImage(meta) {
    if (!meta || !(meta.width > 0) || !(meta.height > 0) || !meta.url) return Promise.resolve(null);
    emitStatus({ text: H.kind === 'craft' ? 'Receiving the image from ' + srvName() + '…' : 'Receiving the render from Blender…', busy: true, phase: 'init' });
    return blFetch(String(meta.url), { binary: true, timeout: BL_TIMING.request * 4 }).then(function (buf) {
      var bytes = new Uint8Array(buf), need = meta.width * meta.height * 4;
      if (bytes.length !== need) {
        throw new Error(srvName() + ' sent ' + bytes.length + ' bytes for a ' + meta.width + ' × ' + meta.height + ' image (' + need + ' expected).');
      }
      return { width: meta.width, height: meta.height, data: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.length), full: false };
    });
  }

  /** An /api/init (or /api/render) answer -> what init resolves: { info, look, settings, image }. */
  function blLoad(res) {
    res = res || {};
    var info = res.info && typeof res.info === 'object' ? res.info : {};
    info.host = H.kind;
    H.info = info;
    H.settings = res.settings && typeof res.settings === 'object' ? res.settings : {};
    return blImage(res.image).then(function (img) {
      emitStatus({ text: '', busy: false, phase: 'init' });
      return { info: H.info, look: res.look && typeof res.look === 'object' ? res.look : null, settings: H.settings, image: img };
    });
  }

  function blInit() {
    if (!blSession()) {
      return Promise.reject(new Error(H.kind === 'craft'
        ? 'This window isn’t connected to ' + srvName() + '. Start ChimeraFX for ' + srvName() + ' (chimerafx-craft ' + (query('app') || 'photocraft') + '): it opens ChimeraFX Studio on the active layer.'
        : 'This window isn’t connected to Blender. Open ChimeraFX Studio with Edit Look… on the ChimeraFX node in Blender’s compositor.'));
    }
    emitStatus({ text: 'Connecting to ' + srvName() + '…', busy: true, phase: 'init' });
    return blFetch('/api/init').then(blLoad).catch(function (err) {
      emitStatus({ text: '', busy: false, phase: 'init' });
      throw err;
    });
  }

  /**
   * Sends the look to the node. Blender stores it in the node (it is saved with the .blend),
   * renders it on the node's last frame with cfx-render and answers with what it did; that
   * message ends the Apply (status, phase 'host').
   */
  function blApply(look, options) {
    if (bl.applying) return Promise.reject(new Error('An Apply is already running.'));
    look = JSON.parse(JSON.stringify(look || {}));
    var name = look.name || 'Look';
    bl.applying = true;
    emitStatus({
      text: isFileHost() ? 'Rendering “' + name + '” at full size and writing it into ' + srvName() + '…'
        : H.kind === 'craft' ? 'Rendering “' + name + '” at full size and adding it to ' + srvName() + '…' : 'Rendering “' + name + '” in Blender…',
      busy: true, progress: 0.4, phase: 'host'
    });
    return blFetch('/api/apply', { method: 'POST', json: { look: look, options: options || {} }, timeout: BL_TIMING.apply }).then(function (r) {
      bl.applying = false;
      emitStatus({ text: (r && r.message) ? String(r.message) : 'Applied “' + name + '” in ' + srvName() + '.', busy: false, phase: 'host' });
      return true;
    }, function (err) {
      bl.applying = false;
      throw err;
    });
  }

  /** Re-render: Blender renders the preview again (preview samples and size), then it is read like at init. */
  function blReload() {
    if (bl.rendering) return Promise.reject(new Error(H.kind === 'craft' ? 'ChimeraFX is already reading the image from ' + srvName() + '.' : 'Blender is already rendering the preview.'));
    if (bl.applying) return Promise.reject(new Error('Wait until the Apply has finished.'));
    bl.rendering = true;
    emitStatus({ text: H.kind === 'craft' ? 'Reading the image from ' + srvName() + '…' : 'Rendering the preview in Blender…', busy: true, phase: 'init' });
    return blFetch('/api/render', { method: 'POST', json: {}, timeout: BL_TIMING.render }).then(blLoad).then(function (r) {
      bl.rendering = false;
      return { info: r.info, image: r.image, look: r.look };
    }, function (err) {
      bl.rendering = false;
      emitStatus({ text: '', busy: false, phase: 'init' });
      throw err;
    });
  }

  H.blender = {
    HEADER: BL_HEADER,
    timing: BL_TIMING,
    /** For tests and debugging: what the bridge is doing. */
    state: function () {
      return { session: blSession(), applying: bl.applying, rendering: bl.rendering, requests: bl.requests };
    }
  };
  /** Craft apps talk through the same server code (the ChimeraFX bridge). */
  H.craft = {
    HEADER: BL_HEADER, timing: BL_TIMING, state: H.blender.state,
    app: function () { return query('app') || ''; },
    /** True when the Studio edits an image file rather than an app's layer. */
    isFile: isFileHost
  };
  // The bridge quits a little after its Studio window closes (craft/bridge.mjs): the window pings
  // it every minute while open, and says goodbye when it closes (/api/bye; a beacon can't carry
  // the session header, so that one route takes the token in the query). Not every browser
  // delivers the goodbye, so the pings decide in the end.
  var PING_MS = 60000;
  function craftPing() {
    if (H.kind !== 'craft' || !blSession() || typeof window.fetch !== 'function') return;
    var headers = {};
    headers[BL_HEADER] = blSession();
    try { Promise.resolve(window.fetch('/api/ping', { headers: headers, cache: 'no-store' })).catch(function () {}); } catch (e) { /* the bridge is gone */ }
    window.setTimeout(craftPing, PING_MS);
  }
  if (H.kind === 'craft' && typeof window.setTimeout === 'function') window.setTimeout(craftPing, PING_MS);
  if (H.kind === 'craft' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', function () {
      try {
        if (navigator && typeof navigator.sendBeacon === 'function' && blSession()) navigator.sendBeacon('/api/bye?session=' + encodeURIComponent(blSession()));
      } catch (e) { /* the window is closing anyway */ }
    });
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------
  var initPromise = null;
  var readyResolve = null;
  var readyPromise = new Promise(function (r) { readyResolve = r; });

  H.init = function () {
    if (initPromise) return initPromise;
    H.kind = detectKind(true);
    if (H.kind === 'photoshop') {
      var framed = false;
      try { framed = window.parent && window.parent !== window; } catch (e) { framed = true; }
      if (!hasUxpHost() && (query('mock') === '1' || !framed)) installMock();
      initPromise = photoshopInit();
    } else if (H.kind === 'photopea') {
      // Storage is the iframe's own localStorage, as in the browser; the image comes from Photopea.
      ppListen();
      try { ppWatchVisible(); } catch (e) { if (window.console) console.warn('[ChimeraFX] could not watch the visible part of the panel:', e && e.message); }
      initPromise = Promise.all([H.storage.get(H.KEYS.settings), H.storage.get(H.KEYS.session)]).then(function (r) {
        var session = r[1];
        H.settings = r[0] || {};
        return ppLoad().then(function (res) {
          return { info: res.info, look: session && session.look ? session.look : null, settings: H.settings, image: res.image };
        });
      });
    } else if (H.kind === 'blender' || H.kind === 'craft') {
      // Blender: the look is the node's own (null for a new node). Craft: the bridge sends the
      // look to start from (the last session's, kept in its storage).
      initPromise = blInit();
    } else {
      initPromise = Promise.all([H.storage.get(H.KEYS.settings), H.storage.get(H.KEYS.session)]).then(function (r) {
        var session = r[1];
        H.info = { host: 'browser' };
        H.settings = r[0] || {};
        return { info: H.info, look: session && session.look ? session.look : null, settings: H.settings, image: null };
      });
    }
    initPromise.then(function () { readyResolve(); }, function () { readyResolve(); });
    return initPromise;
  };

  /** Resolves once the host handshake settled (immediately in browser mode). */
  function whenReady() { return H.kind === 'photoshop' ? readyPromise : Promise.resolve(); }
  H.ready = whenReady;

  H.storage = {
    /** The value of `key`, or null when nothing (or nothing readable) is stored. */
    get: function (key) {
      if (isServerHost()) {
        // Blender (or the Craft bridge) keeps it in a folder of its own: no local fallback, for the reason below.
        return blFetch('/api/storage?key=' + encodeURIComponent(key)).then(function (r) {
          return r && r.value !== undefined ? r.value : null;
        }, function (err) {
          if (window.console) console.warn('[ChimeraFX] storage.get via ' + srvName() + ' failed:', err && err.message);
          throw err;
        });
      }
      if (H.kind !== 'photoshop') return Promise.resolve(lsGet(key));
      // No local fallback here: the plugin's page has no localStorage, so a fallback would
      // read "nothing saved" and the next save would overwrite what Photoshop has stored.
      return whenReady().then(function () { return request('storage.get', { key: key }, 10000); }).catch(function (err) {
        if (window.console) console.warn('[ChimeraFX] storage.get via Photoshop failed:', err && err.message);
        throw err;
      });
    },
    /**
     * A detailed read for data that must never be overwritten by mistake (My Looks):
     * Promise<{ state: 'ok' | 'absent' | 'blocked' | 'unreadable', value, raw }>. Browser and
     * Photopea: localStorage, as lsRead reports it. Photoshop and Blender: the host's store
     * ('ok' or 'absent', raw null); a failed request rejects, as get does.
     */
    read: function (key) {
      if (H.kind !== 'photoshop' && !isServerHost()) return Promise.resolve(lsRead(key));
      return H.storage.get(key).then(function (v) {
        return v === null || v === undefined ? { state: 'absent', value: null, raw: null } : { state: 'ok', value: v, raw: null };
      });
    },
    /**
     * Stores `value`. Resolves true when it was stored, false when the browser refuses storage
     * here and it is only kept in memory until the page closes; rejects when storage is full
     * (the error has quota: true) or Photoshop could not store it.
     */
    set: function (key, value) {
      if (isServerHost()) {
        return blFetch('/api/storage?key=' + encodeURIComponent(key), { method: 'PUT', json: { value: value === undefined ? null : value } })
          .then(function () { return true; }, function (err) {
            throw new Error(srvName() + ' could not store it (' + ((err && err.message) || 'no answer') + ').');
          });
      }
      if (H.kind !== 'photoshop') {
        try { return Promise.resolve(lsSet(key, value)); } catch (e) { return Promise.reject(e); }
      }
      // The plugin answers true; the built-in mock answers false when its value only reached memory.
      return whenReady().then(function () { return request('storage.set', { key: key, value: value }, 10000); }).then(function (r) { return r !== false; }, function (err) {
        if (window.console) console.warn('[ChimeraFX] storage.set via Photoshop failed, using local storage:', err && err.message);
        // The plugin's WebView is a file: page without localStorage: if that fallback only
        // reached memory, say so instead of pretending the data was saved.
        if (lsSet(key, value)) return true;
        throw new Error('Photoshop could not store it (' + ((err && err.message) || 'no answer') + ').');
      });
    }
  };

  /** openFile({ accept: ['.cube'], binary }) -> Promise<{ name, text } | { name, bytes } | null> */
  H.openFile = function (opts) {
    opts = opts || {};
    if (H.kind !== 'photoshop') return browserOpenFile(opts);
    return request('file.open', { accept: [].concat(opts.accept || []), binary: !!opts.binary }, 15 * 60 * 1000).then(function (r) {
      if (!r) return null;
      var out = { name: r.name || 'file' };
      if (opts.binary) {
        if (typeof r.base64 === 'string') out.bytes = b64ToBytes(r.base64);
        else if (r.bytes && r.bytes.length !== undefined) out.bytes = Uint8Array.from(r.bytes);
        else if (typeof r.text === 'string' && window.TextEncoder) out.bytes = new TextEncoder().encode(r.text);
        else out.bytes = new Uint8Array(0);
      } else {
        if (typeof r.text === 'string') out.text = r.text;
        else if (typeof r.base64 === 'string') out.text = window.TextDecoder ? new TextDecoder().decode(b64ToBytes(r.base64)) : '';
        else out.text = '';
      }
      return out;
    });
  };

  /** saveFile({ name, text | bytes | blob, mime }) -> Promise<boolean> */
  H.saveFile = function (opts) {
    opts = opts || {};
    if (H.kind !== 'photoshop') return browserSaveFile(opts);
    var prep = opts.blob ? blobToBytes(opts.blob).then(function (b) { return { bytes: b }; }) : Promise.resolve(opts);
    return prep.then(function (src) {
      var params = { name: opts.name || 'untitled', mime: opts.mime || 'application/octet-stream' };
      if (src.text !== undefined && src.text !== null && !src.bytes) params.text = String(src.text);
      else params.base64 = bytesToB64(src.bytes || new Uint8Array(0));
      return request('file.save', params, 15 * 60 * 1000);
    }).then(function (r) { return !!(r && r.saved); });
  };

  /**
   * Photoshop: "Passes as separate layers" — Apply makes one layer per pass (its opacity and
   * blend mode), clipped to the layer like one look layer, with the strength as the original on
   * a layer above them and a Top layer on top, instead of one layer. Starts from the plugin's settings at init (for a re-edit: how that
   * look was applied); setPassLayers changes it for this window (the plugin remembers what a
   * new look is applied with). Always false in the other hosts and in 32-bit documents.
   */
  H.passLayers = function () {
    return H.kind === 'photoshop' && !!(H.settings && H.settings.passLayers) && !H.passLayersBlocked();
  };
  H.setPassLayers = function (on) {
    if (H.kind !== 'photoshop') return false;
    if (!H.settings || typeof H.settings !== 'object') H.settings = {};
    H.settings.passLayers = !!on;
    return H.passLayers();
  };
  /** Why passes can't be separate layers in this document ('' when they can). */
  H.passLayersBlocked = function () {
    if (H.kind !== 'photoshop' || !H.info || Number(H.info.bitDepth) !== 32) return '';
    return 'Passes can’t be separate layers in a 32-bit document: Photoshop blends 32-bit layers in linear light, so Apply makes one layer.';
  };

  /**
   * Photoshop: the plugin closes the window, then renders the look on the layer.
   * Photopea: renders here and adds the layer; progress and the result come as status
   * messages (phase 'host'); resolves true when the layer is in the document.
   * Blender: sends the look to the ChimeraFX node, which stores it and renders it on its last
   * frame (cfx-render); Blender's answer ends the Apply as a status message.
   */
  H.apply = function (look, options) {
    if (H.kind === 'photopea') return ppApply(look, options);
    if (isServerHost()) return blApply(look, options);
    if (H.kind !== 'photoshop') return Promise.resolve(false);
    try {
      post({ type: 'cfx:apply', look: look, options: options || { strengthMode: 'opacity' } });
      return Promise.resolve(true);
    } catch (e) {
      return Promise.reject(e);
    }
  };

  /**
   * Photoshop: close without changes. Photopea: a plugin can't close its panel; this stops a
   * running Apply until its layer has been sent (resolves true when it did), else does nothing.
   */
  H.cancel = function () {
    if (H.kind === 'photopea') {
      var job = pp.job;
      if (!job || job.sent || job.cancelled) return Promise.resolve(false);
      job.cancelled = true;
      if (job.task) job.task.cancel();
      return Promise.resolve(true);
    }
    if (H.kind !== 'photoshop') return Promise.resolve(false);
    try { post({ type: 'cfx:cancel' }); return Promise.resolve(true); } catch (e) { return Promise.reject(e); }
  };

  /**
   * Photopea: reads the image again (the panel stays open while the user switches documents
   * or layers). Resolves { info, image } like init (image null when no document is open).
   * Blender: renders the node's preview again (preview samples and size), then reads it.
   */
  H.reload = function () {
    if (isServerHost()) return blReload();
    if (H.kind !== 'photopea') return Promise.reject(new Error('Reload works in Photopea, Blender and the Craft apps only.'));
    if (pp.job) return Promise.reject(new Error('Wait until the Apply has finished.'));
    ppListen();
    return ppLoad();
  };

  // Start listening right away in Photoshop mode so no early message is lost.
  if (H.kind === 'photoshop') listen();
})(window.ChimeraFXUI, window.ChimeraFX);
