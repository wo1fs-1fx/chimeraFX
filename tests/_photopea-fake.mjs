// A stand-in for Photopea, for tests/photopea-host.test.mjs. It plays the parent window of the
// ChimeraFX plugin iframe the way photopea.com does (verified against the live app, see
// docs/PHOTOPEA.md):
//  - every message from the plugin that is a string (not starting with '{') is a script; it
//    runs, its app.echoToOE strings and saveToOE files are posted back in order, then 'done';
//  - a script that dies on a native error posts nothing more (no 'done' either);
//  - documents and layers are reached through wrapper objects that are new on every access,
//    and property setters act on the ACTIVE document (as in Photopea);
//  - app.open(dataURL, null, true) places the image asynchronously as a smart object above
//    the active layer of the document that was active when it was called;
//  - saveToOE('png') writes palette PNGs (with tRNS) when the image has <= 256 colours, like
//    Photopea's encoder, RGB when opaque, else RGBA, cycling through all five row filters.
// Scripts run as real JavaScript (node:vm), and are first checked against the limits of
// Photopea's own interpreter (no throw/switch/functions/new, no `||`, no null, no `a.b++`,
// no `a[i] = v`, no blocked globals, one line).
import vm from 'node:vm';
import zlib from 'node:zlib';

// ---------------------------------------------------------------------------
// PNG (independent of the Studio's codec)
// ---------------------------------------------------------------------------
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(b) { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Filters raw scanlines (row bytes without filter bytes) with filter types from `filters` (cycled). */
export function filterRows(raw, stride, h, bpp, filters = [0, 1, 2, 3, 4]) {
  const out = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const f = filters[y % filters.length], o = y * (stride + 1), r = y * stride, u = r - stride;
    out[o] = f;
    for (let k = 0; k < stride; k++) {
      const x = raw[r + k], a = k >= bpp ? raw[r + k - bpp] : 0, b = y ? raw[u + k] : 0, c = y && k >= bpp ? raw[u + k - bpp] : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[o + 1 + k] = (x - pred) & 255;
    }
  }
  return out;
}

/** Assembles a PNG from unfiltered scanlines. */
export function buildPng({ w, h, depth = 8, ctype, raw, plte, trns, filters, interlace = 0 }) {
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  const bits = ch * depth, stride = Math.ceil(w * bits / 8), bpp = Math.max(1, bits >> 3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = depth; ihdr[9] = ctype; ihdr[12] = interlace;
  const parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr)];
  if (plte) parts.push(chunk('PLTE', plte));
  if (trns) parts.push(chunk('tRNS', trns));
  const z = zlib.deflateSync(filterRows(raw, stride, h, bpp, filters));
  // Split the image data over several IDAT chunks, as encoders may.
  const cut = Math.max(1, Math.ceil(z.length / 3));
  for (let i = 0; i < z.length; i += cut) parts.push(chunk('IDAT', z.subarray(i, i + cut)));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

/** RGBA8 -> PNG like Photopea's saveToOE: palette when <= 256 colours, else RGB / RGBA. */
export function encodeLikePhotopea(rgba, w, h) {
  const colors = new Map();
  for (let i = 0; i < rgba.length && colors.size <= 256; i += 4) {
    const key = (rgba[i] << 24 | rgba[i + 1] << 16 | rgba[i + 2] << 8 | rgba[i + 3]) >>> 0;
    if (!colors.has(key)) colors.set(key, colors.size);
  }
  if (colors.size <= 256) {
    const plte = Buffer.alloc(colors.size * 3), trns = Buffer.alloc(colors.size);
    for (const [key, i] of colors) { plte[i * 3] = key >>> 24; plte[i * 3 + 1] = (key >>> 16) & 255; plte[i * 3 + 2] = (key >>> 8) & 255; trns[i] = key & 255; }
    const raw = Buffer.alloc(w * h);
    for (let p = 0; p < w * h; p++) raw[p] = colors.get((rgba[p * 4] << 24 | rgba[p * 4 + 1] << 16 | rgba[p * 4 + 2] << 8 | rgba[p * 4 + 3]) >>> 0);
    return buildPng({ w, h, ctype: 3, raw, plte, trns });
  }
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
  if (!opaque) return buildPng({ w, h, ctype: 6, raw: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.length) });
  const raw = Buffer.alloc(w * h * 3);
  for (let p = 0; p < w * h; p++) { raw[p * 3] = rgba[p * 4]; raw[p * 3 + 1] = rgba[p * 4 + 1]; raw[p * 3 + 2] = rgba[p * 4 + 2]; }
  return buildPng({ w, h, ctype: 2, raw });
}

/** PNG (8-bit RGB or RGBA, what the Studio writes) -> { width, height, data: RGBA8 }. */
export function decodeSimplePng(buf) {
  buf = Buffer.from(buf);
  let pos = 8, w = 0, h = 0, ctype = 0, depth = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8), body = buf.subarray(pos + 8, pos + 8 + len);
    if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== buf.readUInt32BE(pos + 8 + len)) throw new Error('bad CRC in ' + type);
    if (type === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; ctype = body[9]; }
    if (type === 'IDAT') idat.push(body);
    pos += 12 + len;
  }
  if (depth !== 8 || (ctype !== 2 && ctype !== 6)) throw new Error('unexpected PNG ' + ctype + '/' + depth);
  const ch = ctype === 6 ? 4 : 3, stride = w * ch, data = zlib.inflateSync(Buffer.concat(idat));
  const rows = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = data[y * (stride + 1)], s = y * (stride + 1) + 1, o = y * stride;
    for (let k = 0; k < stride; k++) {
      const a = k >= ch ? rows[o + k - ch] : 0, b = y ? rows[o - stride + k] : 0, c = y && k >= ch ? rows[o - stride + k - ch] : 0;
      let pred = 0;
      if (f === 1) pred = a; else if (f === 2) pred = b; else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      rows[o + k] = (data[s + k] + pred) & 255;
    }
  }
  const out = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    out[p * 4] = rows[p * ch]; out[p * 4 + 1] = rows[p * ch + 1]; out[p * 4 + 2] = rows[p * ch + 2];
    out[p * 4 + 3] = ch === 4 ? rows[p * ch + 3] : 255;
  }
  return { width: w, height: h, data: out, ctype };
}

// ---------------------------------------------------------------------------
// Script checks: what Photopea's interpreter can't run (docs/PHOTOPEA.md, "Script rules")
// ---------------------------------------------------------------------------
const RULES = [
  [/\bthrow\b/, 'throw (not supported)'],
  [/\bswitch\b/, 'switch (not supported)'],
  [/=>/, 'arrow functions'],
  [/\bfunction\b/, 'functions (scope quirks)'],
  [/\bnew\s/, 'new (only Array and app classes)'],
  [/\|\|/, '|| (does not short-circuit in Photopea)'],
  [/=\s*null\b/, 'x = null (a variable holding null is not assigned in place)'],
  [/\.\s*[A-Za-z_$][\w$]*\s*(\+\+|--)/, 'a.b++ (evaluates b as a variable)'],
  [/\]\s*(=(?!=)|\+=|-=)/, 'a[i] = v (assigns a["i"])'],
  [/\b(document|parent|top|eval|postMessage|setTimeout|setInterval|fetch)\b/, 'blocked global'],
];
export function lintScript(script) {
  const problems = [];
  if (/[\r\n]/.test(script)) problems.push('more than one line');
  if (script.charAt(0) === '{') problems.push('starts with "{" (Photopea ignores it)');
  const code = script.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  for (const [re, what] of RULES) if (re.test(code)) problems.push(what + ': …' + code.slice(Math.max(0, code.search(re) - 30), code.search(re) + 30) + '…');
  return problems;
}

// ---------------------------------------------------------------------------
// The document model
// ---------------------------------------------------------------------------
let docSeq = 0;
export function makeLayer(doc, props) {
  const l = Object.assign({ id: doc.nextId++, name: 'Layer', kind: 0, set: false, children: [], visible: true, o255: 255, f255: 255, blend: 'norm', grouped: false, bg: false, px: null }, props);
  if (!l.set && !l.px) l.px = new Uint8ClampedArray(doc.w * doc.h * 4);
  return l;
}
export function makeDoc(fake, { name, w, h, source, layers = [] }) {
  const doc = { seq: ++docSeq, name, w, h, res: 72, source: source === undefined ? 'local,' + docSeq + ',' + name : source, root: [], nextId: 1, activeId: 0, history: 1 };
  for (const spec of layers) doc.root.push(makeLayer(doc, spec)); // top first
  if (doc.root.length) doc.activeId = doc.root[0].id;
  fake.docs.push(doc);
  fake.active = fake.docs.length - 1;
  return doc;
}

function find(list, id, parent = null) {
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === id) return { layer: list[i], list, index: i, parent };
    if (list[i].set) { const r = find(list[i].children, id, list[i]); if (r) return r; }
  }
  return null;
}
function allLayers(list, out = []) { for (const l of list) { out.push(l); if (l.set) allLayers(l.children, out); } return out; }

/** Normal-mode composite of a layer list (top first), straight alpha, with clipping. */
function composite(doc, list, dst) {
  let base = null;
  for (let i = list.length - 1; i >= 0; i--) {
    const l = list[i];
    if (!l.grouped) base = l;
    if (!l.visible) continue;
    if (l.set) { composite(doc, l.children, dst); continue; }
    const clipTo = l.grouped && base && base !== l ? base : null;
    if (clipTo && !clipTo.visible) continue;
    const op = (l.o255 / 255) * (l.f255 / 255);
    for (let p = 0; p < dst.length; p += 4) {
      let a = (l.px[p + 3] / 255) * op;
      if (clipTo) a *= clipTo.px ? clipTo.px[p + 3] / 255 : 0;
      if (a <= 0) continue;
      const da = dst[p + 3] / 255, oa = a + da * (1 - a);
      for (let c = 0; c < 3; c++) dst[p + c] = Math.round((l.px[p + c] * a + dst[p + c] * da * (1 - a)) / oa);
      dst[p + 3] = Math.round(oa * 255);
    }
  }
  return dst;
}

// ---------------------------------------------------------------------------
// The fake app
// ---------------------------------------------------------------------------
export class FakePhotopea {
  /**
   * deliver(data, source): posts a message into the plugin frame (source: who sent it).
   * opts.noise: also post other plugins' traffic around every reply.
   * opts.placeDelayMs: how long app.open takes to place an image.
   */
  constructor(deliver, opts = {}) {
    this.deliverRaw = deliver;
    this.opts = Object.assign({ noise: false, placeDelayMs: 40 }, opts);
    this.docs = [];
    this.active = -1;
    this.scripts = [];      // every script received
    this.requests = 0;      // request scripts (not sentinels)
    this.inflight = 0;      // request scripts whose replies are not all out yet
    this.violations = [];
    this.echoes = [];       // every echo, in order
    this.outbox = Promise.resolve();
    this.window = { name: 'photopea' };
    this.other = { name: 'another frame' };
    this.dieOn = null;      // RegExp: scripts matching it die with a native error
  }

  /** Messages are delivered one after another, asynchronously, in order. `before` runs just before delivery. */
  send(data, source = this.window, before = null) {
    this.outbox = this.outbox.then(() => new Promise((r) => setImmediate(() => { if (before) before(); this.deliverRaw(data, source); r(); })));
    return this.outbox;
  }

  /** Other plugins' traffic, broadcast by Photopea like everything else. */
  noise() {
    if (!this.opts.noise) return;
    this.send('done');
    this.send('cfx:someoneelse1:b');
    this.send('cfx:someoneelse1:d:{"docs":99}');
    this.send(new ArrayBuffer(16));
    this.send('cfx:someoneelse1:z');
    this.send('Hello from another plugin');
  }

  /** A sibling frame posting straight into the plugin with the plugin's own tag: never trusted. */
  forge(tag) {
    if (!this.opts.noise || !tag) return;
    this.send(new ArrayBuffer(8), this.other);
    this.send(tag + 'd:{"forged":true}', this.other);
    this.send(tag + 'e:forged by another frame', this.other);
  }

  /** window.parent.postMessage(data, origin) from the plugin. */
  postMessage(data, origin) {
    if (origin !== '*') this.violations.push('postMessage target origin ' + origin);
    if (typeof data !== 'string') { this.violations.push('non-string message ' + Object.prototype.toString.call(data)); return; }
    this.scripts.push(data);
    const sentinel = /^app\.echoToOE\("cfx:[^"]+:s"\);$/.test(data);
    if (!sentinel) {
      this.requests += 1;
      if (this.inflight > 0) this.violations.push('a new request arrived while ' + this.inflight + ' was still running');
      this.inflight += 1;
      for (const p of lintScript(data)) this.violations.push(p);
    }
    setImmediate(() => this.run(data, sentinel));
  }

  run(script, sentinel) {
    const tag = (/^app\.echoToOE\("(cfx:[^":]+:)b"\)/.exec(script) || [])[1] || null;
    if (!sentinel) this.noise();
    const ctx = this.ctx = {
      replies: [], dead: false,
      // Photopea: a native error ends the script on the spot. Its own try/catch never sees it,
      // so nothing after it is sent: no later echo, no 'z', no 'done'.
      die: (msg) => { ctx.dead = true; throw new TypeError(msg); }
    };
    try {
      vm.runInNewContext(script, { app: this.api(), ElementPlacement: { INSIDE: 0, PLACEATBEGINNING: 1, PLACEATEND: 2, PLACEBEFORE: 3, PLACEAFTER: 4 }, JSON, String, Math, Number }, { timeout: 5000 });
    } catch (e) {
      ctx.dead = true;
    }
    if (this.dieOn && this.dieOn.test(script)) { ctx.replies.splice(1); ctx.dead = true; }
    this.ctx = null;
    const out = ctx.replies.slice();
    if (!ctx.dead) out.push('done');
    // The client may send its next request as soon as this one has ended for it: at 'z', or
    // (for a script that died) after its last reply.
    let end = tag ? out.indexOf(tag + 'z') : -1;
    if (end < 0) end = out.length - 1;
    const finished = () => { if (!sentinel) this.inflight -= 1; };
    if (end < 0) finished();
    out.forEach((r, i) => {
      this.send(r, this.window, i === end ? finished : null);
      if (i === 0 && !sentinel) this.forge(tag); // right after 'b', while the plugin listens for this request
    });
  }

  // --- the scripting API ------------------------------------------------------
  api() {
    const fake = this;
    return {
      get documents() {
        const o = { length: fake.docs.length, add: (w, h, res, name) => fake.addDoc(w, h, res, name) };
        fake.docs.forEach((d, i) => { o[i] = fake.wrapDoc(d); });
        return o;
      },
      get activeDocument() { return fake.wrapDoc(fake.docs[fake.active]); },
      set activeDocument(w) { const i = fake.docs.indexOf(w && w.__doc); if (i < 0) fake.ctx.die('not a document'); fake.active = i; },
      echoToOE(s) { if (!fake.ctx.dead) { fake.ctx.replies.push(String(s)); fake.echoes.push(String(s)); } },
      open(url, as, asSmart) {
        const doc = fake.docs[fake.active];
        if (!asSmart || !doc) { fake.violations.push('app.open without a target document'); return; }
        const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(url);
        if (!m) { fake.violations.push('app.open with an unexpected URL'); return; }
        const png = Buffer.from(m[1], 'base64');
        fake.placed.push(png);
        setTimeout(() => fake.place(doc, decodeSimplePng(png)), fake.opts.placeDelayMs);
      }
    };
  }

  get placed() { return this._placed || (this._placed = []); }  // PNGs given to app.open
  get saved() { return this._saved || (this._saved = []); }     // PNGs written by saveToOE

  addDoc(w, h, res, name) {
    const doc = makeDoc(this, { name, w, h, source: 'new,' + name, layers: [{ name: 'Background' }] });
    doc.res = res;
    return this.wrapDoc(doc);
  }

  /** app.open(…, true): a smart object above the active layer (inside a group when a group is active). */
  place(doc, img) {
    if (this.docs.indexOf(doc) < 0) return;
    const layer = makeLayer(doc, { name: 'image', kind: 1, px: img.data });
    const at = find(doc.root, doc.activeId);
    if (!at) doc.root.unshift(layer);
    else if (at.layer.set) at.layer.children.unshift(layer);
    else at.list.splice(at.index, 0, layer);
    doc.activeId = layer.id;
    doc.history += 1;
  }

  /** Setters act on the active document in Photopea: using them elsewhere is a bug. */
  mustBeActive(doc, what) {
    if (this.docs[this.active] !== doc) this.violations.push(what + ' on a layer of a document that is not active');
  }

  wrapDoc(doc) {
    const fake = this;
    if (!doc) {
      // Photopea: properties of "no document" are a native error.
      return new Proxy({}, { get() { fake.ctx.die("Cannot read properties of undefined (reading 's')"); } });
    }
    return {
      __doc: doc,
      get name() { return doc.name; },
      get width() { return doc.w; },
      get height() { return doc.h; },
      get resolution() { return doc.res; },
      get source() { return doc.source; },
      get mode() { return 7; },
      get layers() { return fake.wrapList(doc, doc.root); },
      get activeLayer() { const f = find(doc.root, doc.activeId); return fake.wrapLayer(doc, f ? f.layer : undefined); },
      set activeLayer(w) { if (!w || w.__doc !== doc) { fake.violations.push('activeLayer set to a layer of another document'); return; } doc.activeId = w.__layer.id; },
      get historyStates() { return { length: doc.history }; },
      saveToOE(fmt) {
        if (fmt !== 'png') fake.violations.push('saveToOE ' + fmt);
        const png = encodeLikePhotopea(composite(doc, doc.root, new Uint8ClampedArray(doc.w * doc.h * 4)), doc.w, doc.h);
        fake.saved.push(png);
        const ab = png.buffer.slice(png.byteOffset, png.byteOffset + png.length);
        if (!fake.ctx.dead) fake.ctx.replies.push(ab);
      },
      close() {
        const i = fake.docs.indexOf(doc);
        if (i < 0) return;
        fake.docs.splice(i, 1);
        fake.active = fake.docs.length ? Math.min(i, fake.docs.length - 1) : -1;
      }
    };
  }

  wrapList(doc, list) {
    const o = { length: list.length };
    list.forEach((l, i) => { o[i] = this.wrapLayer(doc, l); });
    return o;
  }

  wrapLayer(doc, layer) {
    const fake = this;
    if (!layer) {
      return new Proxy({}, { get(t, k) { if (k === 'selected') return false; fake.ctx.die("Cannot read properties of undefined (reading 'getName')"); } });
    }
    const set = (what, fn) => { fake.mustBeActive(doc, what); fn(); doc.history += 1; };
    return {
      __doc: doc, __layer: layer,
      get typename() { return layer.set ? 'LayerSet' : 'ArtLayer'; },
      get id() { return layer.id; },
      get name() { return layer.name; },
      set name(v) { set('name', () => { layer.name = String(v); }); },
      get kind() { return layer.kind; },
      get isBackgroundLayer() { return layer.bg; },
      get visible() { return layer.visible; },
      set visible(v) { set('visible', () => { layer.visible = !!v; }); },
      get opacity() { return layer.o255 * 100 / 255; },
      set opacity(v) { set('opacity', () => { layer.o255 = Math.round(255 * v / 100); }); },
      get fillOpacity() { return layer.f255 * 100 / 255; },
      set fillOpacity(v) { set('fillOpacity', () => { layer.f255 = Math.round(255 * v / 100); }); },
      get blendMode() { return layer.blend; },
      set blendMode(v) { set('blendMode', () => { layer.blend = v; }); },
      get grouped() { return layer.grouped; },
      set grouped(v) { set('grouped', () => { layer.grouped = !!v; }); },
      get selected() { return doc.activeId === layer.id; },
      get bounds() {
        let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
        for (const l of layer.set ? allLayers(layer.children) : [layer]) {
          if (!l.px) continue;
          for (let p = 3, i = 0; p < l.px.length; p += 4, i++) {
            if (!l.px[p]) continue;
            const x = i % doc.w, y = (i / doc.w) | 0;
            if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
          }
        }
        const b = x1 < 0 ? [0, 0, 0, 0] : [x0, y0, x1 + 1, y1 + 1];
        return b.map((value) => ({ value }));
      },
      get layers() { return layer.set ? fake.wrapList(doc, layer.children) : null; },
      duplicate(target) {
        fake.mustBeActive(doc, 'duplicate');
        const td = target && target.__doc;
        if (!td) fake.ctx.die('duplicate needs a document');
        const copy = (l) => makeLayer(td, { name: l.name + ' copy', kind: l.kind, set: l.set, visible: l.visible, o255: l.o255, f255: l.f255, blend: l.blend, grouped: l.grouped, px: l.px ? l.px.slice() : null, children: l.children.map(copy) });
        td.root.unshift(copy(layer));
        td.history += 1;
        return fake.wrapLayer(doc, layer);
      },
      rasterize() { set('rasterize', () => { layer.kind = 0; }); },
      move(target, placement) {
        set('move', () => {
          if (placement !== 3) fake.ctx.die('only PLACEBEFORE is modelled');
          const from = find(doc.root, layer.id);
          from.list.splice(from.index, 1);
          const to = find(doc.root, target.__layer.id);
          to.list.splice(to.index, 0, layer);
        });
      }
    };
  }

  // --- helpers for the tests ------------------------------------------------
  /** A document as Photopea opens an image file: one layer "Background" (source "file"). */
  openImage(name, w, h, rgba, extraLayers = []) {
    return makeDoc(this, { name, w, h, source: 'file', layers: extraLayers.concat([{ name: 'Background', px: Uint8ClampedArray.from(rgba) }]) });
  }
  get activeDoc() { return this.docs[this.active]; }
  /** RGBA of everything visible in `doc`, as saveToOE renders it. */
  compositeOf(doc) { return composite(doc, doc.root, new Uint8ClampedArray(doc.w * doc.h * 4)); }
  layerList(doc = this.activeDoc) {
    return allLayers(doc.root).map((l) => ({ id: l.id, name: l.name, kind: l.kind, set: l.set, grouped: l.grouped, opacity: Math.round(l.o255 * 100 / 255), parent: (find(doc.root, l.id).parent || { name: null }).name }));
  }
  layer(doc, name) { return allLayers(doc.root).find((l) => l.name === name); }
}
