// Exercises the Photoshop plugin (dist/plugin) end to end against mocked
// `photoshop` / `uxp` modules and a fake Studio page: proxy read -> init + image
// chunks -> apply -> full-resolution render -> putPixels -> look metadata.
import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { inflateSync } from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { makeScene } from './_load.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = join(ROOT, 'dist/plugin');

// ---------------------------------------------------------------------------
// Mock Photoshop document
// ---------------------------------------------------------------------------
// `xmp`: the document's metadata packet to start from (default: an empty packet).
function makeMocks({ width = 640, height = 360, bitDepth = 8, withXmpModule = false, profile = 'sRGB IEC61966-2.1', xmp: seedXmp = null } = {}) {
  // ops: document changes in order ({ op, id, suspended }); history: suspendHistory / resumeHistory calls.
  const calls = { putPixels: [], getPixels: [], batchPlay: [], modal: [], created: [], alerts: [], opened: [], deleted: [], ops: [], history: [] };
  let suspended = 0;
  const op = (name, id) => calls.ops.push({ op: name, id, suspended: suspended > 0 });
  const scene = makeScene({ color: null }, width, height); // makeScene only needs dimensions
  let pixels = scene.data; // RGBA8
  if (bitDepth === 16) {
    const p16 = new Uint16Array(pixels.length);
    for (let i = 0; i < pixels.length; i++) p16[i] = Math.round(pixels[i] / 255 * 32768);
    pixels = p16;
  } else if (bitDepth === 32) {
    // 32-bit documents are linear floats (a rough curve is enough here).
    pixels = Float32Array.from(pixels, (v, i) => ((i & 3) === 3 ? v / 255 : Math.pow(v / 255, 2.2)));
  }
  let xmp = seedXmp || '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"></rdf:RDF></x:xmpmeta>';
  let nextId = 10;
  const layers = [];
  // Layers keep their stack order (top first, like the Layers panel) and can be clipped.
  // Groups ('group', Pass Through) hold their layers top first (`_kids`; `layers` is a list
  // like Photoshop's, see uxpList); a layer's `parent` is its group (null at the top level).
  // move() works like Photoshop's: placeBefore = above `rel`, placeAfter = below it (both in
  // rel's list), placeInside = at the top of group `rel`. Photoshop 27 refuses to clip a group
  // (Layer › Create Clipping Mask is greyed out for one, Pass Through or not, empty or not).
  const listOf = (l) => (l.parent ? l.parent._kids : layers);
  // Photoshop's layer lists (Layer.layers) are proxies over an empty array: index and length
  // work, and so do array methods called on the list (list.map …), but Array.prototype methods
  // given the list as `this` (Array.prototype.slice.call(list)) see no elements: no `has` trap.
  function uxpList(arr) {
    return new Proxy([], {
      get(t, k) {
        if (k === 'length') return arr.length;
        if (typeof k === 'string' && String(parseInt(k, 10)) === k) return arr[Number(k)];
        if (typeof Array.prototype[k] === 'function') return Array.prototype[k].bind(arr.slice());
        return undefined;
      },
    });
  }
  function makeLayer(props) {
    const group = props && props.kind === 'group';
    const kids = group ? (Array.isArray(props.layers) ? props.layers : []) : null;
    const l = Object.assign({
      kind: 'pixel', visible: true, opacity: 100, blendMode: group ? 'passThrough' : 'normal', parent: null,
      isClippingMask: false, boundsNoEffects: null
    }, props);
    delete l.layers;
    if (group) {
      l._kids = kids;
      let clipped = !!l.isClippingMask;
      delete l.isClippingMask;
      Object.defineProperty(l, 'layers', { get() { return uxpList(this._kids); }, enumerable: true });
      Object.defineProperty(l, 'isClippingMask', {
        get() { return clipped; },
        set(v) {
          if (v && !clipped) throw new Error('The command “Create Clipping Mask” is not currently available.');
          clipped = !!v;
        },
        enumerable: true,
      });
    } else {
      l.layers = null;
    }
    l.move = async function (rel, where) {
      calls.created.push({ moved: true, rel: rel && rel.id, where });
      op('move', this.id);
      if (this.deleted || (rel && rel.deleted)) throw new Error('The layer no longer exists');
      for (let p = rel; p; p = p.parent) if (p === this) throw new Error('A group can\'t go inside itself');
      if (where === 'placeInside' && !(rel && rel.kind === 'group')) throw new Error('placeInside needs a group');
      const from = listOf(this);
      from.splice(from.indexOf(this), 1);
      if (where === 'placeInside') { rel._kids.splice(0, 0, this); this.parent = rel; return; }
      const list = rel ? listOf(rel) : layers, j = rel ? list.indexOf(rel) : 0;
      list.splice(where === 'placeAfter' ? j + 1 : Math.max(0, j), 0, this);
      this.parent = rel ? rel.parent : null;
    };
    l.delete = async function () {
      op('delete', this.id);
      if (this.deleted) throw new Error('The layer no longer exists');
      const list = listOf(this);
      list.splice(list.indexOf(this), 1);
      const gone = (x) => { x.deleted = true; calls.deleted.push(x.id); (x._kids || []).forEach(gone); };
      gone(this);
    };
    return l;
  }
  // Photoshop puts a new layer or group directly above the active layer, in its list, and selects it.
  function insertAboveActive(l) {
    const active = doc.activeLayers[0];
    const list = active && !active.deleted ? listOf(active) : layers;
    const i = active ? list.indexOf(active) : -1;
    list.splice(i >= 0 ? i : 0, 0, l);
    l.parent = active && i >= 0 ? active.parent : null;
    doc.activeLayers = [l];
  }
  const bg = makeLayer({ id: 1, name: 'Background', isBackgroundLayer: true, boundsNoEffects: { left: 0, top: 0, right: width, bottom: height } });
  layers.push(bg);
  const doc = {
    id: 77, title: 'test.psd', width, height, mode: 'RGBColorMode', bitsPerChannel: 'bitDepth' + bitDepth,
    colorProfileName: 'sRGB IEC61966-2.1', layers, activeLayers: [bg],
    async createPixelLayer({ name }) {
      // As in Photoshop's DOM: it selects the front layer first, so the new layer starts at the
      // top of the document whatever was selected, inside the front item when that is a group.
      const l = makeLayer({ id: nextId++, name });
      const front = layers[0];
      if (front && front.kind === 'group') { front._kids.splice(0, 0, l); l.parent = front; }
      else { layers.splice(0, 0, l); l.parent = null; }
      doc.activeLayers = [l];
      calls.created.push({ id: l.id, name });
      op('create', l.id);
      return l;
    },
    async createLayerGroup({ name, fromLayers }) {
      if (fromLayers) throw new Error('the mock makes empty groups only');
      const g = makeLayer({ id: nextId++, name, kind: 'group', layers: [] });
      insertAboveActive(g);
      calls.created.push({ id: g.id, name, group: true });
      op('createGroup', g.id);
      return g;
    },
    // A layer of the test's own: above `above` in its list (into its group), or at the top.
    addLayer(props, above) {
      const l = makeLayer(Object.assign({ id: nextId++ }, props));
      if (l._kids) l._kids.forEach((c) => { c.parent = l; });
      const list = above ? listOf(above) : layers;
      const i = above ? list.indexOf(above) : 0;
      list.splice(i >= 0 ? i : 0, 0, l);
      l.parent = above ? above.parent : null;
      return l;
    },
    /** Every layer, groups and their contents included, top first. */
    allLayers() {
      const out = [];
      const walk = (list) => list.forEach((l) => { out.push(l); if (l._kids) walk(l._kids); });
      walk(layers);
      return out;
    },
  };
  const app = { activeDocument: doc, documents: [doc], showAlert: (m) => calls.alerts.push(m) };

  function resizeNearest(src, sw, sh, comps, tw, th) {
    const out = new (src.constructor)(tw * th * comps);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const sx = Math.min(sw - 1, Math.floor((x + 0.5) * sw / tw)), sy = Math.min(sh - 1, Math.floor((y + 0.5) * sh / th));
      for (let c = 0; c < comps; c++) out[(y * tw + x) * comps + c] = src[(sy * sw + sx) * comps + c];
    }
    return out;
  }

  const imaging = {
    async getPixels(req) {
      // Remember what was visible at read time (merged reads must hide some layers).
      calls.getPixels.push(Object.assign({}, req, { hidden: layers.filter((l) => !l.visible).map((l) => l.id) }));
      const own = req.layerID !== undefined ? layers.find((l) => l.id === req.layerID && l.pixels) : null;
      if (own) {
        // A layer with its own pixels: Photoshop returns only its pixel area (or the
        // requested sourceBounds within it).
        const ob = own.boundsNoEffects, ow = ob.right - ob.left;
        let b = ob, d = own.pixels;
        if (req.sourceBounds) {
          const s = req.sourceBounds;
          b = { left: Math.max(ob.left, s.left), top: Math.max(ob.top, s.top), right: Math.min(ob.right, s.right), bottom: Math.min(ob.bottom, s.bottom) };
          const cw = b.right - b.left, ch = b.bottom - b.top, crop = new Uint8Array(cw * ch * 4);
          for (let y = 0; y < ch; y++) {
            const sy = y + b.top - ob.top, sx = b.left - ob.left;
            crop.set(own.pixels.subarray((sy * ow + sx) * 4, (sy * ow + sx + cw) * 4), y * cw * 4);
          }
          d = crop;
        }
        const lw = b.right - b.left, lh = b.bottom - b.top;
        let w2 = lw, h2 = lh;
        if (req.targetSize) {
          const s = req.targetSize.width ? req.targetSize.width / lw : req.targetSize.height / lh;
          w2 = Math.round(lw * s); h2 = Math.round(lh * s);
          d = resizeNearest(d, lw, lh, 4, w2, h2);
        }
        const copy = d.slice();
        return {
          imageData: { width: w2, height: h2, components: 4, componentSize: 8, colorProfile: profile, hasAlpha: true,
            async getData() { return copy; }, dispose() {} },
          sourceBounds: { left: b.left, top: b.top, right: b.right, bottom: b.bottom }, level: 0,
        };
      }
      let w = width, h = height, data = pixels, size = bitDepth;
      if (req.componentSize === 8 && bitDepth !== 8) {
        data = Uint8Array.from(pixels, (v) => Math.round(v / 32768 * 255)); size = 8;
      }
      if (req.targetSize) {
        const s = req.targetSize.width ? req.targetSize.width / width : req.targetSize.height / height;
        const tw = Math.round(width * s), th = Math.round(height * s);
        data = resizeNearest(data, w, h, 4, tw, th); w = tw; h = th;
      }
      const copy = data.slice();
      return {
        imageData: { width: w, height: h, components: 4, componentSize: size, colorProfile: profile, hasAlpha: true,
          async getData() { return copy; }, dispose() {} },
        sourceBounds: { left: 0, top: 0, right: width, bottom: height }, level: 0,
      };
    },
    async createImageDataFromBuffer(buf, opts) {
      // Photoshop validates option types: a colorProfile key must hold a string.
      if ('colorProfile' in opts && typeof opts.colorProfile !== 'string') throw new Error('Incorrect type for key: colorProfile. Expected: string');
      return { buf, opts, dispose() {} };
    },
    async putPixels(req) {
      const target = doc.allLayers().find((l) => l.id === req.layerID);
      if (!target) throw new Error('putPixels: no layer ' + req.layerID);
      if (target.kind === 'group') throw new Error('putPixels: a group has no pixels');
      op('put', req.layerID);
      calls.putPixels.push(req);
    },
  };

  const action = {
    failXmpRead: false,
    async batchPlay(descs) {
      calls.batchPlay.push(descs);
      const d = descs[0];
      if (d._obj === 'get' && d._target[0]._property === 'XMPMetadataAsUTF8') {
        if (action.failXmpRead) throw new Error('metadata unavailable');
        return [{ XMPMetadataAsUTF8: xmp }];
      }
      if (d._obj === 'set' && d._target[0]._property === 'XMPMetadataAsUTF8') { xmp = d.to.XMPMetadataAsUTF8; return [{}]; }
      return [{}];
    },
    addNotificationListener() {},
  };

  const core = {
    async executeAsModal(fn, opts) {
      calls.modal.push(opts.commandName);
      const ectx = {
        isCancelled: false,
        reportProgress() {},
        hostControl: {
          async suspendHistory(o) { suspended++; calls.history.push({ op: 'suspend', name: o && o.name, documentID: o && o.documentID }); return { id: calls.history.length }; },
          async resumeHistory(sus, commit) { suspended--; calls.history.push({ op: 'resume', commit: commit !== false }); },
        },
      };
      return fn(ectx);
    },
    // Async, as in Photoshop 27.2 (a sync mock once hid a bug that sized the Studio wrong).
    async getDisplayConfiguration() { return [{ globalWorkingBounds: { left: 0, top: 0, right: 1728, bottom: 1080 }, scaleFactor: 1 }]; },
  };

  const files = new Map();
  const dataFolder = {
    async getEntry(name) { if (!files.has(name)) throw new Error('nope'); return { name, async read() { return files.get(name); } }; },
    async createFile(name) { return { name, async write(s) { files.set(name, s); } }; },
  };
  // A namespace-aware stand-in for uxp.xmp.XMPMeta: properties are read and written per
  // namespace URI (as in rdf:Description blocks with xmlns declarations), and serialize()
  // declares each namespace with the prefix registered for it. A plugin that renamed its
  // namespace would therefore not find the records older documents carry.
  const xmpModule = withXmpModule ? (() => {
    const registered = new Map(); // namespace URI -> prefix
    const DESC = /<rdf:Description rdf:about=""((?:\s+xmlns:[\w-]+="[^"]*")*)>([\s\S]*?)<\/rdf:Description>/g;
    class XMPMeta {
      constructor(raw) {
        this.raw = raw || '';
        this.props = new Map(); // '<uri> <name>' -> value
        for (const d of this.raw.matchAll(DESC)) {
          const ns = new Map([...d[1].matchAll(/xmlns:([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
          for (const p of d[2].matchAll(/<([\w-]+):([\w-]+)>([\s\S]*?)<\/\1:\2>/g)) {
            if (ns.has(p[1])) this.props.set(ns.get(p[1]) + ' ' + p[2], xmlUnescape(p[3]));
          }
        }
      }
      static registerNamespace(uri, prefix) { registered.set(uri, prefix); }
      getProperty(ns, name) { const v = this.props.get(ns + ' ' + name); return v === undefined ? undefined : { value: v }; }
      setProperty(ns, name, val) { this.props.set(ns + ' ' + name, String(val)); }
      serialize() {
        const byNs = new Map();
        for (const [k, v] of this.props) {
          const uri = k.slice(0, k.lastIndexOf(' ')), name = k.slice(k.lastIndexOf(' ') + 1);
          if (!byNs.has(uri)) byNs.set(uri, []);
          byNs.get(uri).push([name, v]);
        }
        let n = 0;
        const descs = [...byNs].map(([uri, props]) => {
          const p = registered.get(uri) || 'ns' + (++n);
          return `<rdf:Description rdf:about="" xmlns:${p}="${uri}">` +
            props.map(([name, v]) => `<${p}:${name}>${xmlEscape(v)}</${p}:${name}>`).join('') + '</rdf:Description>';
        }).join('');
        let base = this.raw.replace(DESC, '');
        if (!base.includes('</x:xmpmeta>')) base = '<x:xmpmeta xmlns:x="adobe:ns:meta/">' + base + '</x:xmpmeta>';
        if (!base.includes('</rdf:RDF>')) base = base.replace('</x:xmpmeta>', `<rdf:RDF xmlns:rdf="${RDF_NS}"></rdf:RDF></x:xmpmeta>`);
        return base.replace('</rdf:RDF>', descs + '</rdf:RDF>');
      }
    }
    return { XMPMeta };
  })() : undefined;

  let setupCfg = null;
  // Files "picked" in the open dialog, in order ({ name, read() }); none left = cancelled.
  const picks = [];
  const uxp = {
    entrypoints: { setup(cfg) { setupCfg = cfg; } },
    storage: {
      localFileSystem: {
        async getDataFolder() { return dataFolder; },
        async getFileForOpening(opts) { calls.opened.push(opts); return picks.shift() || null; },
      },
      formats: { utf8: 'utf8', binary: 'binary' },
    },
    xmp: xmpModule,
  };
  const constants = {
    LayerKind: { NORMAL: 'pixel', GROUP: 'group' },
    ElementPlacement: { PLACEBEFORE: 'placeBefore', PLACEAFTER: 'placeAfter', PLACEINSIDE: 'placeInside' },
    // Photoshop's BlendMode constants are these strings.
    BlendMode: { NORMAL: 'normal', MULTIPLY: 'multiply', SCREEN: 'screen', OVERLAY: 'overlay', SOFTLIGHT: 'softLight', HARDLIGHT: 'hardLight', LUMINOSITY: 'luminosity', COLOR: 'color', PASSTHROUGH: 'passThrough' },
  };
  const photoshop = { app, core, action, imaging, constants };
  return { photoshop, uxp, calls, doc, files, picks, getXmp: () => xmp, getSetup: () => setupCfg, pixels, width, height };
}

const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
function xmlEscape(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function xmlUnescape(v) { return v.replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&'); }

/**
 * A document's metadata exactly as GFXr 0.1.x saved it: the look map under the frozen
 * namespace http://ns.gfxr.app/1.0/ (prefix gfxr, property 'looks') when Photoshop's
 * XMPMeta was available, otherwise in the <!--GFXR:base64--> fallback comment.
 */
function legacyXmp(map, viaXmpMeta) {
  const json = JSON.stringify(map);
  const desc = viaXmpMeta
    ? '<rdf:Description rdf:about="" xmlns:gfxr="http://ns.gfxr.app/1.0/"><gfxr:looks>' + xmlEscape(json) + '</gfxr:looks></rdf:Description>'
    : '';
  const comment = viaXmpMeta ? '' : '<!--GFXR:' + Buffer.from(json, 'utf8').toString('base64') + '-->';
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="${RDF_NS}">${desc}</rdf:RDF>${comment}</x:xmpmeta>`;
}

/** A look as GFXr 0.1.x stored it (format 'gfxr.look'), already in normalized form. */
function legacyLook(name, stops, strength) {
  return {
    format: 'gfxr.look', version: 1, name, category: '', notes: '', strength,
    tools: [{ id: 't_old' + name.length, type: 'exposure', stage: 'subject', enabled: true, params: { stops, offset: 0 } }]
  };
}

// ---------------------------------------------------------------------------
// Minimal DOM: window events, dialog + webview elements, a fake Studio page.
// ---------------------------------------------------------------------------
function installDom(page) {
  const winListeners = new Map();
  const win = {
    addEventListener(t, f) { (winListeners.get(t) || winListeners.set(t, new Set()).get(t)).add(f); },
    removeEventListener(t, f) { winListeners.get(t)?.delete(f); },
    dispatch(t, e) { for (const f of [...(winListeners.get(t) || [])]) f(e); },
  };
  function el(tag) {
    const listeners = new Map();
    const e = {
      tagName: tag.toUpperCase(), attrs: {}, children: [], style: {}, className: '',
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k]; }, removeAttribute(k) { delete this.attrs[k]; },
      appendChild(c) { this.children.push(c); c.parent = this; return c; },
      addEventListener(t, f) { (listeners.get(t) || listeners.set(t, new Set()).get(t)).add(f); },
      removeEventListener(t, f) { listeners.get(t)?.delete(f); },
      fire(t, ev) { for (const f of [...(listeners.get(t) || [])]) f(ev || {}); },
      remove() { this.removed = true; },
    };
    if (tag === 'dialog') {
      e.uxpShowModal = function (opts) {
        this.shownWith = opts;
        return new Promise((resolve) => { this._resolve = resolve; setTimeout(() => page.onShown(this), 0); });
      };
      e.close = function (v) { this._resolve && this._resolve(v); };
    }
    if (tag === 'webview') {
      e.postMessage = function (msg, origin) { page.onPluginMessage(JSON.parse(JSON.stringify(msg)), origin); };
    }
    return e;
  }
  globalThis.window = win;
  globalThis.document = { body: el('body'), createElement: el, getElementById: () => null };
  return {
    // The real UXP bridge: page -> plugin arrives on window 'message' with parsed data.
    sendFromPage(msg) { win.dispatch('message', { data: JSON.parse(JSON.stringify(msg)) }); },
  };
}

// The plugin requires 'photoshop' and 'uxp' when it loads, and lib/psio.js requires
// 'uxp' again at run time for the XMP module: both resolve to the mocks of the test that
// loaded the plugin last (tests in this file run one after another).
let activeMocks = null;
const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (activeMocks && request === 'photoshop') return activeMocks.photoshop;
  if (activeMocks && request === 'uxp') return activeMocks.uxp;
  return realLoad.apply(this, arguments);
};

function loadPlugin(mocks) {
  activeMocks = mocks;
  const req = createRequire(join(PLUGIN, 'main.js'));
  for (const k of Object.keys(req.cache)) if (k.startsWith(PLUGIN)) delete req.cache[k];
  delete globalThis.ChimeraFX;
  const exported = req(join(PLUGIN, 'main.js'));
  const cfg = mocks.getSetup();
  if (cfg) cfg.__test = exported;
  return cfg;
}

const skip = !existsSync(join(PLUGIN, 'main.js')) && 'run node scripts/build.mjs first';

test('safe proxy sizes avoid power-of-two downscale ratios', { skip }, () => {
  const req = createRequire(join(PLUGIN, 'main.js'));
  const mocks = makeMocks();
  const origLoad = Module._load;
  Module._load = function (r) { if (r === 'photoshop') return mocks.photoshop; if (r === 'uxp') return mocks.uxp; return origLoad.apply(this, arguments); };
  try {
    const psio = req(join(PLUGIN, 'lib/psio.js'));
    assert.deepEqual(psio.safeTargetSize(3200, 1800, 1600), { width: 1599 });
    assert.deepEqual(psio.safeTargetSize(6400, 3600, 1600), { width: 1599 });
    assert.deepEqual(psio.safeTargetSize(1800, 3200, 1600), { height: 1599 });
    assert.deepEqual(psio.safeTargetSize(3000, 2000, 1600), { width: 1600 });
    assert.equal(psio.safeTargetSize(1200, 800, 1600), null);
  } finally { Module._load = origLoad; }
});

test('empty and non-pixel active layers fall back to all visible layers', { skip }, () => {
  const req = createRequire(join(PLUGIN, 'main.js'));
  const mocks = makeMocks({ width: 1200, height: 800 });
  const origLoad = Module._load;
  Module._load = function (r) { if (r === 'photoshop') return mocks.photoshop; if (r === 'uxp') return mocks.uxp; return origLoad.apply(this, arguments); };
  try {
    for (const k of Object.keys(req.cache)) if (k.startsWith(PLUGIN)) delete req.cache[k]; // fresh module bound to these mocks
    const psio = req(join(PLUGIN, 'lib/psio.js'));
    // A fresh layer has no pixels (Photoshop reports zero-size bounds).
    const empty = { id: 9, name: 'Layer 3', kind: 'pixel', visible: true, boundsNoEffects: { left: 0, top: 0, right: 0, bottom: 0 }, layers: null };
    mocks.doc.activeLayers = [empty];
    let ctx = psio.describeContext(false);
    assert.equal(ctx.mode, 'merged');
    assert.equal(ctx.layerName, 'All visible layers');
    assert.deepEqual([ctx.width, ctx.height], [1200, 800]);
    // Text / adjustment layers too.
    mocks.doc.activeLayers = [{ id: 11, name: 'Title', kind: 'text', boundsNoEffects: { left: 10, top: 10, right: 200, bottom: 60 }, layers: null }];
    assert.equal(psio.describeContext(false).mode, 'merged');
    // A pixel layer with pixels is used, framed to the canvas, with its own area recorded.
    mocks.doc.activeLayers = [{ id: 12, name: 'Cutout', kind: 'pixel', boundsNoEffects: { left: 100, top: 50, right: 700, bottom: 450 }, layers: null }];
    ctx = psio.describeContext(false);
    assert.equal(ctx.mode, 'layer');
    assert.deepEqual([ctx.width, ctx.height], [1200, 800], 'looks are framed to the canvas');
    assert.deepEqual(ctx.layerBounds, { left: 100, top: 50, width: 600, height: 400 });
    // Partly off the canvas: only the visible part counts. Entirely off: like an empty layer.
    mocks.doc.activeLayers = [{ id: 13, name: 'Half out', kind: 'pixel', boundsNoEffects: { left: -200, top: 600, right: 300, bottom: 1000 }, layers: null }];
    assert.deepEqual(psio.describeContext(false).layerBounds, { left: 0, top: 600, width: 300, height: 200 });
    mocks.doc.activeLayers = [{ id: 14, name: 'Off canvas', kind: 'pixel', boundsNoEffects: { left: 1300, top: 0, right: 1500, bottom: 100 }, layers: null }];
    assert.equal(psio.describeContext(false).mode, 'merged');
  } finally { Module._load = origLoad; }
});

for (const variant of [{ bitDepth: 8, withXmpModule: false }, { bitDepth: 16, withXmpModule: true }]) {
  test(`open Studio -> apply -> new layer with look metadata (${variant.bitDepth}-bit, xmp module ${variant.withXmpModule})`, { skip }, async () => {
    const mocks = makeMocks({ width: 2400, height: 1350, ...variant });
    const received = [];
    let shownDialog = null;
    const page = {
      onShown(d) { shownDialog = d; dom.sendFromPage({ type: 'cfx:hello', mid: 'h1' }); dom.sendFromPage({ type: 'cfx:hello', mid: 'h1' }); },
      onPluginMessage(msg) {
        received.push(msg);
        const init = received.find((m) => m.type === 'cfx:init');
        const chunks = received.filter((m) => m.type === 'cfx:image-chunk');
        if (init && chunks.length === init.image.chunks && !page.applied) {
          page.applied = true;
          // Simulate the user: storage RPC, then apply a look.
          dom.sendFromPage({ type: 'cfx:request', id: 'r1', mid: 'm-r1', method: 'storage.set', params: { key: 'gfxr.userLooks', value: [{ name: 'x' }] } });
          setTimeout(() => {
            const LS = globalThis.ChimeraFX;
            const look = LS.look.create('Desert Ops');
            LS.look.addTool(look, 'exposure', 'subject', { stops: 0.5 });
            LS.look.addTool(look, 'contrast', 'subject', { amount: 0.3 });
            look.strength = 0.8;
            dom.sendFromPage({ type: 'cfx:apply', mid: 'a1', look, options: { strengthMode: 'opacity' } });
            dom.sendFromPage({ type: 'cfx:apply', mid: 'a1', look, options: { strengthMode: 'opacity' } }); // duplicate copy
          }, 5);
        }
      },
    };
    const dom = installDom(page);
    const cfg = loadPlugin(mocks);
    assert.ok(cfg && cfg.commands && cfg.commands.openStudio, 'entrypoints registered');
    await cfg.commands.openStudio();

    // Proxy read: 8-bit, safe target size (2400 -> 1600 is not a power of two ratio).
    const proxyReq = mocks.calls.getPixels[0];
    assert.equal(proxyReq.componentSize, 8);
    assert.deepEqual(proxyReq.targetSize, { width: 1600 });
    assert.equal(shownDialog.shownWith.resize, 'both');
    assert.deepEqual(shownDialog.shownWith.size, { width: 1590, height: 972 }, '92% x 90% of the display working area');
    const wv = shownDialog.children[0];
    assert.equal(wv.attrs.src, 'plugin:/builder/index.html', 'Studio loads from the documented plugin:/ URL');
    // The WebView only fills the dialog in Photoshop when both are 100%-sized blocks.
    for (const el of [shownDialog, wv]) {
      assert.equal(el.style.display, 'block');
      assert.equal(el.style.width, '100%');
      assert.equal(el.style.height, '100%');
    }

    // Init + chunks decode to the proxy.
    const init = received.find((m) => m.type === 'cfx:init');
    assert.equal(received.filter((m) => m.type === 'cfx:init').length, 1, 'duplicate hello ignored');
    assert.equal(init.image.width, 1600);
    assert.equal(init.image.height, 900);
    const b64 = received.filter((m) => m.type === 'cfx:image-chunk').sort((a, b) => a.index - b.index).map((m) => m.data).join('');
    assert.equal(Buffer.from(b64, 'base64').length, 1600 * 900 * 4);
    assert.equal(init.info.layerName, 'Background');
    assert.equal(init.info.bitDepth, variant.bitDepth);
    const rpc = received.find((m) => m.type === 'cfx:response' && m.id === 'r1');
    assert.ok(rpc && rpc.result === true, 'storage RPC answered');

    // Apply: exactly one full-res write, into a new layer, right layout and depth.
    assert.equal(mocks.calls.putPixels.length, 1, 'duplicate apply ignored');
    const put = mocks.calls.putPixels[0];
    const created = mocks.calls.created.find((c) => c.name);
    assert.equal(put.layerID, created.id);
    assert.equal(created.name, 'ChimeraFX · Desert Ops');
    const written = mocks.calls.batchPlay.length;
    assert.ok(written > 0);
    const fullReq = mocks.calls.getPixels[1];
    assert.equal(fullReq.componentSize, -1);
    assert.equal(fullReq.targetSize, undefined);

    // Output pixels: brighter than the source (exposure +0.5) and same size/depth.
    const created2 = mocks.doc.layers.find((l) => l.id === created.id);
    assert.equal(created2.opacity, 80, 'strength -> opacity');
    const outBuf = put.imageData.buf;
    assert.equal(outBuf.length, mocks.width * mocks.height * 4);
    assert.equal(outBuf instanceof Uint16Array, variant.bitDepth === 16);
    let sIn = 0, sOut = 0;
    for (let i = 0; i < outBuf.length; i += 4 * 97) { sIn += mocks.pixels[i + 1]; sOut += outBuf[i + 1]; }
    assert.ok(sOut > sIn * 1.05, `rendered output is brighter (${sOut} vs ${sIn})`);
    assert.equal(put.imageData.opts.components, 4);
    assert.equal(put.imageData.opts.colorSpace, 'RGB');

    // Metadata round trip: the new layer is recognised as a ChimeraFX layer with its look.
    const req = createRequire(join(PLUGIN, 'main.js'));
    const psio = req(join(PLUGIN, 'lib/psio.js'));
    const rec = await psio.lookRecordFor(mocks.doc.id, created.id);
    assert.ok(rec, 'look record stored in document XMP');
    assert.equal(rec.look.name, 'Desert Ops');
    assert.equal(rec.look.format, 'chimerafx.look');
    assert.equal(rec.mode, 'layer');
    assert.equal(rec.sourceLayerId, 1);
    assert.equal(rec.look.version, 2, 'the record holds a version 2 look');
    assert.equal(rec.look.passes.length, 1);
    assert.equal(rec.look.passes[0].tools.length, 2);
    // Written under the frozen identifiers: through XMPMeta when Photoshop provides it,
    // otherwise in the fallback comment.
    if (variant.withXmpModule) {
      assert.ok(mocks.getXmp().includes('xmlns:gfxr="http://ns.gfxr.app/1.0/"'), 'XMPMeta path, frozen namespace + prefix');
      assert.ok(!mocks.getXmp().includes('<!--GFXR:'), 'no fallback comment needed');
    } else {
      assert.match(mocks.getXmp(), /<!--GFXR:[A-Za-z0-9+/=]+-->/, 'fallback comment, frozen marker');
    }
  });
}

test('re-edit reopens the stored look and replaces the same layer; Apply Last Look adds a new one', { skip }, async () => {
  const mocks = makeMocks({ width: 900, height: 600 });
  const received = [];
  let script = null; // what the fake user does on each Studio open
  const page = {
    onShown() { received.length = 0; dom.sendFromPage({ type: 'cfx:hello', mid: 'h' + Math.random() }); },
    onPluginMessage(msg) {
      received.push(msg);
      const init = received.find((m) => m.type === 'cfx:init');
      const chunks = received.filter((m) => m.type === 'cfx:image-chunk');
      if (init && chunks.length === init.image.chunks && script) { const s = script; script = null; setTimeout(() => s(init), 0); }
    },
  };
  const dom = installDom(page);
  const cfg = loadPlugin(mocks);
  const LS = globalThis.ChimeraFX;

  // 1) First apply.
  script = () => {
    const look = LS.look.create('Night Ops');
    LS.look.addTool(look, 'exposure', 'subject', { stops: -0.5 });
    dom.sendFromPage({ type: 'cfx:apply', mid: 'a-1', look, options: {} });
  };
  await cfg.commands.openStudio();
  assert.equal(mocks.calls.putPixels.length, 1);
  const layerId = mocks.calls.putPixels[0].layerID;
  const lookLayer = mocks.doc.layers.find((l) => l.id === layerId);
  assert.ok(lookLayer);

  // 2) Re-edit: select the ChimeraFX layer, the Studio must receive the stored look.
  mocks.doc.activeLayers = [lookLayer];
  let initLook = null;
  script = (init) => {
    initLook = init.look;
    assert.equal(init.info.reedit, true);
    const look = JSON.parse(JSON.stringify(init.look));
    look.passes[0].tools[0].params.stops = -1.5;
    look.name = 'Night Ops (deeper)';
    dom.sendFromPage({ type: 'cfx:apply', mid: 'a-2', look, options: {} });
  };
  assert.ok(cfg.panels && cfg.panels.gfxrPanel, 'panel registered');
  const before = mocks.calls.created.filter((c) => c.name).length;
  await cfg.commands.reeditLook(); // Plugins › ChimeraFX › Re-edit ChimeraFX Look…
  assert.equal(initLook && initLook.name, 'Night Ops');
  assert.equal(mocks.calls.putPixels.length, 2);
  assert.equal(mocks.calls.putPixels[1].layerID, layerId, 're-edit writes into the same layer');
  assert.equal(mocks.calls.created.filter((c) => c.name).length, before, 'no new layer on re-edit');
  assert.equal(lookLayer.name, 'ChimeraFX · Night Ops (deeper)');
  // The re-edit read the SOURCE layer (Background, id 1), not the ChimeraFX layer.
  assert.equal(mocks.calls.getPixels.at(-1).layerID, 1);
  const req = createRequire(join(PLUGIN, 'main.js'));
  const psio = req(join(PLUGIN, 'lib/psio.js'));
  const rec = await psio.lookRecordFor(mocks.doc.id, layerId);
  assert.equal(rec.look.passes[0].tools[0].params.stops, -1.5);

  // 3) Apply Last Look from the menu adds another layer with the last look.
  mocks.doc.activeLayers = [mocks.doc.layers.find((l) => l.id === 1)];
  await cfg.commands.reapplyLast();
  assert.equal(mocks.calls.putPixels.length, 3);
  const last = mocks.calls.created.filter((c) => c.name).at(-1);
  assert.equal(last.name, 'ChimeraFX · Night Ops (deeper)');
  assert.deepEqual(mocks.calls.alerts, []);
});

// A 200×200 cut-out at (100, 50) on a 400×300 canvas: opaque core, a 50% soft ring, clear corners.
function cutoutPixels() {
  const w = 200, h = 200, d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = Math.hypot(x - 100, y - 100), p = (y * w + x) * 4;
    d[p] = 200; d[p + 1] = 120; d[p + 2] = 60;
    d[p + 3] = r < 60 ? 255 : (r < 90 ? 128 : 0);
  }
  return d;
}
const alphaAt = (buf, W, x, y) => buf[(y * W + x) * 4 + 3];

function simpleLook(name, stops) {
  const LS = globalThis.ChimeraFX;
  const look = LS.look.create(name);
  LS.look.addTool(look, 'exposure', 'subject', { stops });
  return look;
}

test('a cut-out layer: framed to the canvas, clipped to its source, opaque exactly where the source has pixels', { skip }, async () => {
  const mocks = makeMocks({ width: 400, height: 300 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const cut = mocks.doc.addLayer({ name: 'Soldier', boundsNoEffects: { left: 100, top: 50, right: 300, bottom: 250 }, pixels: cutoutPixels() });
  mocks.doc.activeLayers = [cut];

  await cfg.__test.applyStoredLook(simpleLook('Desert Ops', 0.4), true);
  assert.deepEqual(mocks.calls.alerts, []);
  const read = mocks.calls.getPixels.at(-1);
  assert.equal(read.layerID, cut.id, 'reads the cut-out layer');
  const put = mocks.calls.putPixels.at(-1);
  assert.deepEqual(put.targetBounds, { left: 0, top: 0 }, 'written in canvas framing');
  assert.equal(put.imageData.opts.width, 400);
  assert.equal(put.imageData.opts.height, 300);
  const buf = put.imageData.buf;
  // Opaque wherever the source has any pixels (the 50% ring too), clear elsewhere:
  // clipped to the source, the source's own alpha then applies exactly once.
  assert.equal(alphaAt(buf, 400, 200, 150), 255, 'core');
  assert.equal(alphaAt(buf, 400, 200 + 75, 150), 255, 'soft ring is opaque on the ChimeraFX layer');
  assert.equal(alphaAt(buf, 400, 105, 55), 0, 'clear corner of the cut-out');
  assert.equal(alphaAt(buf, 400, 20, 20), 0, 'outside the cut-out');
  const lookLayer = mocks.doc.layers.find((l) => l.id === put.layerID);
  assert.equal(lookLayer.isClippingMask, true, 'clipped to the cut-out');
  assert.equal(mocks.doc.layers[mocks.doc.layers.indexOf(lookLayer) + 1], cut, 'directly above its source');
});

test('with a ChimeraFX layer selected, Apply Last Look starts from its source and lands above it (no look-on-look)', { skip }, async () => {
  const mocks = makeMocks({ width: 400, height: 300 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const cut = mocks.doc.addLayer({ name: 'Soldier', boundsNoEffects: { left: 100, top: 50, right: 300, bottom: 250 }, pixels: cutoutPixels() });
  mocks.doc.activeLayers = [cut];
  await cfg.__test.applyStoredLook(simpleLook('First', 0.3), true);
  const first = mocks.doc.layers.find((l) => l.id === mocks.calls.putPixels.at(-1).layerID);
  assert.deepEqual(mocks.doc.activeLayers, [first], 'the new ChimeraFX layer is selected');

  await cfg.__test.applyStoredLook(simpleLook('Second', -0.3), true);
  assert.deepEqual(mocks.calls.alerts, []);
  assert.equal(mocks.calls.getPixels.at(-1).layerID, cut.id, 'read the original cut-out, not the graded layer');
  const second = mocks.doc.layers.find((l) => l.id === mocks.calls.putPixels.at(-1).layerID);
  assert.notEqual(second, first);
  const i = mocks.doc.layers.indexOf(second);
  assert.equal(mocks.doc.layers[i + 1], first, 'stacked directly above the selected ChimeraFX layer');
  assert.equal(second.isClippingMask, true, 'in the same clipping group as its source');
  const req = createRequire(join(PLUGIN, 'main.js'));
  const rec = await req(join(PLUGIN, 'lib/psio.js')).lookRecordFor(mocks.doc.id, second.id);
  assert.equal(rec.sourceLayerId, cut.id);
  assert.equal(rec.sourceLayerName, 'Soldier');
});

test('re-edit keeps the opacity and name set in the Layers panel; a missing source is explained, not replaced', { skip }, async () => {
  const mocks = makeMocks({ width: 400, height: 300 });
  let script = null;
  const received = [];
  const page = {
    onShown() { received.length = 0; dom.sendFromPage({ type: 'cfx:hello', mid: 'h' + Math.random() }); },
    onPluginMessage(msg) {
      received.push(msg);
      const init = received.find((m) => m.type === 'cfx:init');
      if (init && received.filter((m) => m.type === 'cfx:image-chunk').length === init.image.chunks && script) { const s = script; script = null; setTimeout(() => s(init), 0); }
    },
  };
  const dom = installDom(page);
  const cfg = loadPlugin(mocks);
  const cut = mocks.doc.addLayer({ name: 'Soldier', boundsNoEffects: { left: 100, top: 50, right: 300, bottom: 250 }, pixels: cutoutPixels() });
  mocks.doc.activeLayers = [cut];
  await cfg.__test.applyStoredLook(simpleLook('Grade', 0.2), true);
  const g = mocks.doc.layers.find((l) => l.id === mocks.calls.putPixels.at(-1).layerID);
  g.opacity = 40; g.name = 'My grade'; // changed by hand after applying
  mocks.doc.activeLayers = [g];

  let seenStrength = null, seenInfo = null;
  script = (init) => {
    seenStrength = init.look.strength; seenInfo = init.info;
    dom.sendFromPage({ type: 'cfx:apply', mid: 'ra1', look: init.look, options: { strengthMode: 'opacity' } });
  };
  await cfg.commands.reeditLook();
  assert.deepEqual(mocks.calls.alerts, []);
  assert.equal(seenStrength, 0.4, 'the Studio starts from the layer opacity');
  assert.deepEqual([seenInfo.width, seenInfo.height], [400, 300], 'the Studio gets the canvas frame');
  assert.equal(g.name, 'My grade', 'a hand-given name is kept');
  assert.equal(g.opacity, 40, 'opacity unchanged by an unchanged re-edit');

  // Delete the source: re-edit must refuse clearly, read nothing and write nothing.
  mocks.doc.layers.splice(mocks.doc.layers.indexOf(cut), 1);
  const reads = mocks.calls.getPixels.length, writes = mocks.calls.putPixels.length;
  await cfg.commands.reeditLook();
  assert.equal(mocks.calls.alerts.length, 1);
  assert.match(mocks.calls.alerts[0], /can’t re-edit this look: “Soldier”/);
  assert.equal(mocks.calls.getPixels.length, reads);
  assert.equal(mocks.calls.putPixels.length, writes);
});

test('re-editing an all-visible-layers look hides the ChimeraFX layer and everything above it while reading', { skip }, async () => {
  const mocks = makeMocks({ width: 300, height: 200 });
  let script = null;
  const received = [];
  const page = {
    onShown() { received.length = 0; dom.sendFromPage({ type: 'cfx:hello', mid: 'h' + Math.random() }); },
    onPluginMessage(msg) {
      received.push(msg);
      const init = received.find((m) => m.type === 'cfx:init');
      if (init && received.filter((m) => m.type === 'cfx:image-chunk').length === init.image.chunks && script) { const s = script; script = null; setTimeout(() => s(init), 0); }
    },
  };
  const dom = installDom(page);
  const cfg = loadPlugin(mocks);
  cfg.__test.state.settings.sourceMode = 'merged';
  await cfg.__test.applyStoredLook(simpleLook('Stamp', 0.2), true);
  cfg.__test.state.settings.sourceMode = 'auto';
  const g = mocks.doc.layers.find((l) => l.id === mocks.calls.putPixels.at(-1).layerID);
  assert.equal(mocks.doc.layers[0], g, 'merged looks go on top');
  const title = mocks.doc.addLayer({ name: 'Title', kind: 'text', boundsNoEffects: { left: 10, top: 10, right: 120, bottom: 40 } });
  const group = mocks.doc.addLayer({ name: 'Logo', kind: 'group', layers: [] });
  assert.deepEqual(mocks.doc.layers.slice(0, 3), [group, title, g]);

  mocks.doc.activeLayers = [g];
  script = (init) => {
    assert.match(init.info.layerName, /^Layers under “ChimeraFX · Stamp”/);
    dom.sendFromPage({ type: 'cfx:apply', mid: 'm1', look: init.look, options: {} });
  };
  const before = mocks.calls.getPixels.length;
  await cfg.commands.reeditLook();
  assert.deepEqual(mocks.calls.alerts, []);
  const reads = mocks.calls.getPixels.slice(before);
  assert.equal(reads.length, 2, 'proxy + full-resolution read');
  for (const r of reads) {
    assert.equal(r.layerID, undefined, 'composite read');
    assert.deepEqual(r.hidden.sort(), [g.id, title.id, group.id].sort(), 'ChimeraFX layer and everything above it hidden');
  }
  assert.ok(g.visible && title.visible && group.visible, 'all shown again afterwards');
  assert.equal(mocks.calls.putPixels.at(-1).layerID, g.id, 'written back into the same layer');
});

// A fake Studio page that runs `script(init)` once the image has arrived.
function scriptedPage() {
  const received = [];
  const ctl = { script: null, dom: null };
  ctl.page = {
    onShown() { received.length = 0; ctl.dom.sendFromPage({ type: 'cfx:hello', mid: 'h' + Math.random() }); },
    onPluginMessage(msg) {
      received.push(msg);
      const init = received.find((m) => m.type === 'cfx:init');
      if (init && received.filter((m) => m.type === 'cfx:image-chunk').length === init.image.chunks && ctl.script) {
        const s = ctl.script; ctl.script = null; setTimeout(() => s(init), 0);
      }
    },
  };
  ctl.dom = installDom(ctl.page);
  ctl.apply = (init, mid, options) => ctl.dom.sendFromPage({ type: 'cfx:apply', mid, look: init.look, options: options || {} });
  ctl.cancel = (mid) => ctl.dom.sendFromPage({ type: 'cfx:cancel', mid });
  return ctl;
}

test('re-editing an opacity-strength layer with "bake" on resets the opacity (strength applied once)', { skip }, async () => {
  const mocks = makeMocks({ width: 200, height: 100 });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  await cfg.__test.applyStoredLook(Object.assign(simpleLook('Op', 0.2), { strength: 1 }), true);
  const g = mocks.doc.layers.find((l) => l.id === mocks.calls.putPixels.at(-1).layerID);
  g.opacity = 55;
  mocks.doc.activeLayers = [g];
  let seen = null;
  ui.script = (init) => { seen = init.look.strength; ui.apply(init, 'b1', { strengthMode: 'bake' }); };
  await cfg.commands.reeditLook();
  assert.deepEqual(mocks.calls.alerts, []);
  assert.equal(seen, 0.55, 'the Studio starts from the 55% opacity');
  assert.equal(g.opacity, 100, 'baked at 55%, so the layer is back at 100%');
});

test('a look stacked on an all-visible-layers look re-edits from under the first one (no grade of a grade)', { skip }, async () => {
  const mocks = makeMocks({ width: 240, height: 160 });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  cfg.__test.state.settings.sourceMode = 'merged';
  await cfg.__test.applyStoredLook(simpleLook('A', 0.3), true);
  cfg.__test.state.settings.sourceMode = 'auto';
  const g1 = mocks.doc.layers.find((l) => l.id === mocks.calls.putPixels.at(-1).layerID);
  mocks.doc.activeLayers = [g1];
  await cfg.__test.applyStoredLook(simpleLook('B', -0.3), true); // stacked on G1, read under it
  const n = mocks.doc.layers.find((l) => l.id === mocks.calls.putPixels.at(-1).layerID);
  assert.equal(mocks.doc.layers.indexOf(n), mocks.doc.layers.indexOf(g1) - 1, 'B sits directly above A');
  assert.ok(mocks.calls.getPixels.at(-1).hidden.includes(g1.id), 'B was read under A');

  mocks.doc.activeLayers = [n];
  ui.script = (init) => ui.apply(init, 'rb');
  const before = mocks.calls.getPixels.length;
  await cfg.commands.reeditLook();
  assert.deepEqual(mocks.calls.alerts, []);
  for (const r of mocks.calls.getPixels.slice(before)) {
    assert.ok(r.hidden.includes(g1.id) && r.hidden.includes(n.id), 'the re-edit reads under A again, with A and B hidden');
  }
});

test('a layer partly off the canvas is read as exactly its on-canvas area', { skip }, async () => {
  const mocks = makeMocks({ width: 400, height: 300 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  // 300×200 layer at x = -100: only 200 px of it are on the canvas.
  const w = 300, h = 200, px = new Uint8Array(w * h * 4).fill(255);
  const big = mocks.doc.addLayer({ name: 'Wide', boundsNoEffects: { left: -100, top: 20, right: 200, bottom: 220 }, pixels: px });
  mocks.doc.activeLayers = [big];
  await cfg.__test.applyStoredLook(simpleLook('Edge', 0.1), true);
  assert.deepEqual(mocks.calls.alerts, []);
  const read = mocks.calls.getPixels.at(-1);
  assert.deepEqual(read.sourceBounds, { left: 0, top: 20, right: 200, bottom: 220 });
  const put = mocks.calls.putPixels.at(-1);
  assert.deepEqual([put.imageData.opts.width, put.imageData.opts.height], [400, 300]);
  assert.equal(alphaAt(put.imageData.buf, 400, 0, 20), 255, 'left edge of the visible part');
  assert.equal(alphaAt(put.imageData.buf, 400, 199, 219), 255);
  assert.equal(alphaAt(put.imageData.buf, 400, 200, 100), 0, 'right of the layer');
});

test('the Studio previews clipping exactly when the layer will be clipped and opaque', { skip }, async () => {
  const mocks = makeMocks({ width: 400, height: 300 });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  const cut = mocks.doc.addLayer({ name: 'Soldier', boundsNoEffects: { left: 100, top: 50, right: 300, bottom: 250 }, pixels: cutoutPixels() });
  const seen = [];
  const capture = (init) => { seen.push(init.info.clipToSource); ui.cancel('c' + seen.length); };
  mocks.doc.activeLayers = [cut];
  ui.script = capture; await cfg.commands.openStudio();
  mocks.doc.activeLayers = [mocks.doc.layers.find((l) => l.isBackgroundLayer)];
  ui.script = capture; await cfg.commands.openStudio();
  // An old, unclipped ChimeraFX layer above the cut-out: a new look stacks on it, unclipped.
  const old = mocks.doc.addLayer({ name: 'GFXr · Old', boundsNoEffects: { left: 0, top: 0, right: 400, bottom: 300 }, pixels: new Uint8Array(400 * 300 * 4) }, cut);
  const req = createRequire(join(PLUGIN, 'main.js'));
  const psio = req(join(PLUGIN, 'lib/psio.js'));
  const map = (await psio.readLookMap(mocks.doc.id)) || {};
  map[String(old.id)] = { v: 1, look: simpleLook('Old', 0.1), mode: 'layer', sourceLayerId: cut.id, strengthMode: 'opacity' };
  await psio.writeLookMap(mocks.doc.id, map);
  mocks.doc.activeLayers = [old];
  ui.script = capture; await cfg.commands.openStudio();
  assert.deepEqual(seen, [true, false, false]);
});

test('a ChimeraFX layer whose source is empty or off the canvas says so by name', { skip }, async () => {
  const mocks = makeMocks({ width: 400, height: 300 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const cut = mocks.doc.addLayer({ name: 'Soldier', boundsNoEffects: { left: 100, top: 50, right: 300, bottom: 250 }, pixels: cutoutPixels() });
  mocks.doc.activeLayers = [cut];
  await cfg.__test.applyStoredLook(simpleLook('Grade', 0.2), true);
  const g = mocks.doc.layers.find((l) => l.id === mocks.calls.putPixels.at(-1).layerID);
  cut.boundsNoEffects = { left: 500, top: 0, right: 700, bottom: 200 }; // moved off the canvas
  mocks.doc.activeLayers = [g];
  await cfg.commands.reeditLook();
  assert.equal(mocks.calls.alerts.length, 1);
  assert.match(mocks.calls.alerts[0], /“Soldier” is empty or outside the canvas/);
});

test('records of deleted layers survive (Undo can bring them back) until there are many', { skip }, () => {
  const req = createRequire(join(PLUGIN, 'main.js'));
  const mocks = makeMocks();
  const origLoad = Module._load;
  Module._load = function (r) { if (r === 'photoshop') return mocks.photoshop; if (r === 'uxp') return mocks.uxp; return origLoad.apply(this, arguments); };
  try {
    for (const k of Object.keys(req.cache)) if (k.startsWith(PLUGIN)) delete req.cache[k];
    const psio = req(join(PLUGIN, 'lib/psio.js'));
    const rec = (i) => ({ v: 1, look: {}, mode: 'layer', updated: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() });
    const small = { 1: rec(0), 999: rec(1) }; // 999 is gone
    assert.deepEqual(Object.keys(psio.pruneLookMap(mocks.doc, small)).sort(), ['1', '999']);
    const many = {};
    for (let i = 0; i < 70; i++) many[String(1000 + i)] = rec(i); // all gone, oldest first
    many['1'] = rec(99);
    const out = psio.pruneLookMap(mocks.doc, many);
    assert.equal(Object.keys(out).length, 64);
    assert.ok(out['1'] && out['1069'] && !out['1000'] && !out['1005'], 'oldest missing ones go first; live ones stay');
  } finally { Module._load = origLoad; }
});

test('store: a damaged file is set aside (not overwritten), and writes go through a temporary file', { skip }, async () => {
  const mocks = makeMocks();
  const files = new Map([['gfxr-store.json', '{"gfxr.userLooks": [{"name": "Mine"}'] ]); // cut short
  const fileObj = (name) => ({
    name,
    async read() { return files.get(name); },
    async write(s) { files.set(name, s); },
    async moveTo(dir, opts) { files.set(opts.newName, files.get(name)); files.delete(name); },
  });
  mocks.uxp.storage.localFileSystem.getDataFolder = async () => ({
    async getEntry(name) { if (!files.has(name)) throw new Error('not found'); return fileObj(name); },
    async createFile(name) { files.set(name, ''); return fileObj(name); },
  });
  const req = createRequire(join(PLUGIN, 'main.js'));
  const origLoad = Module._load;
  Module._load = function (r) { if (r === 'photoshop') return mocks.photoshop; if (r === 'uxp') return mocks.uxp; return origLoad.apply(this, arguments); };
  try {
    for (const k of Object.keys(req.cache)) if (k.startsWith(PLUGIN)) delete req.cache[k];
    const store = req(join(PLUGIN, 'lib/store.js'));
    assert.equal(await store.get('gfxr.userLooks'), null);
    const kept = store.takeDamagedNotice();
    assert.match(kept, /^gfxr-store\.damaged-\d+\.json$/);
    assert.equal(files.get(kept), '{"gfxr.userLooks": [{"name": "Mine"}', 'the damaged file is kept as it was');
    assert.equal(store.takeDamagedNotice(), null, 'reported once');
    await store.set('gfxr.lastLook', { name: 'X' });
    assert.ok(!files.has('gfxr-store.tmp.json'), 'the temporary file was renamed into place');
    assert.deepEqual(JSON.parse(files.get('gfxr-store.json')), { 'gfxr.lastLook': { name: 'X' } });
  } finally { Module._load = origLoad; }
});

test('untagged documents (no color profile) apply without a colorProfile key; tagged ones keep theirs', { skip }, async () => {
  // '' and null: what Photoshop reports for a document without an embedded profile.
  for (const [profile, expectKey] of [['', false], [null, false], ['Display P3', true]]) {
    const mocks = makeMocks({ width: 160, height: 120, profile });
    installDom({ onShown() {}, onPluginMessage() {} });
    const cfg = loadPlugin(mocks);
    await cfg.__test.applyStoredLook(simpleLook('Web image', 0.2), true);
    assert.deepEqual(mocks.calls.alerts, [], `no error for profile ${JSON.stringify(profile)}`);
    assert.equal(mocks.calls.putPixels.length, 1);
    const opts = mocks.calls.putPixels[0].imageData.opts;
    assert.equal('colorProfile' in opts, expectKey, `colorProfile key for ${JSON.stringify(profile)}`);
    if (expectKey) assert.equal(opts.colorProfile, profile);
  }
});

test('unreadable document metadata is never overwritten', { skip }, async () => {
  const mocks = makeMocks({ width: 200, height: 100 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const before = mocks.getXmp();
  mocks.photoshop.action.failXmpRead = true;
  await cfg.__test.applyStoredLook(simpleLook('Blind', 0.1), true);
  assert.equal(mocks.calls.putPixels.length, 1, 'the look is still applied');
  const xmpWrites = mocks.calls.batchPlay.filter((d) => d[0]._obj === 'set' && d[0]._target[0]._property === 'XMPMetadataAsUTF8');
  assert.equal(xmpWrites.length, 0, 'no metadata write');
  assert.equal(mocks.getXmp(), before);
});

test('store: a failed write is reported, and later writes still work', { skip }, async () => {
  const mocks = makeMocks();
  let failNext = true;
  const files = new Map();
  mocks.uxp.storage.localFileSystem.getDataFolder = async () => ({
    async getEntry(name) { if (!files.has(name)) throw new Error('nope'); return { name, async read() { return files.get(name); } }; },
    async createFile(name) { return { name, async write(s) { if (failNext) { failNext = false; throw new Error('disk full'); } files.set(name, s); } }; },
  });
  const req = createRequire(join(PLUGIN, 'main.js'));
  const origLoad = Module._load;
  Module._load = function (r) { if (r === 'photoshop') return mocks.photoshop; if (r === 'uxp') return mocks.uxp; return origLoad.apply(this, arguments); };
  try {
    for (const k of Object.keys(req.cache)) if (k.startsWith(PLUGIN)) delete req.cache[k];
    const store = req(join(PLUGIN, 'lib/store.js'));
    await assert.rejects(store.set('gfxr.userLooks', [{ name: 'A' }]), /disk full/);
    assert.equal(await store.set('gfxr.userLooks', [{ name: 'A' }]), true);
    assert.deepEqual(JSON.parse(files.get('gfxr-store.json'))['gfxr.userLooks'], [{ name: 'A' }]);
  } finally { Module._load = origLoad; }
});

test('store: a value whose write failed is never stored by a later write of another key, nor answered by get()', { skip }, async () => {
  const mocks = makeMocks();
  const files = new Map();
  const stored = [];          // every text that reached the store file
  const failing = new Set();  // write numbers (counted from 1) that fail
  let writes = 0;
  const fileObj = (name) => ({
    name,
    async read() { return files.get(name); },
    async write(s) { writes++; if (failing.has(writes)) throw new Error('disk full'); files.set(name, s); },
    async moveTo(dir, opts) {
      files.set(opts.newName, files.get(name)); files.delete(name);
      if (opts.newName === 'gfxr-store.json') stored.push(files.get(opts.newName));
    },
  });
  mocks.uxp.storage.localFileSystem.getDataFolder = async () => ({
    async getEntry(name) { if (!files.has(name)) throw new Error('not found'); return fileObj(name); },
    async createFile(name) { return fileObj(name); },
  });
  /** The next writes that fail, counted from now: failNext(1) = the next one; failNext(2) = the one after it. */
  const failNext = (...ns) => ns.forEach((n) => failing.add(writes + n));
  const disk = () => JSON.parse(files.get('gfxr-store.json'));
  const neverStored = (marker, why) => assert.ok(stored.every((t) => !t.includes(marker)), why + ': the store file never held "' + marker + '"');
  const req = createRequire(join(PLUGIN, 'main.js'));
  const origLoad = Module._load;
  Module._load = function (r) { if (r === 'photoshop') return mocks.photoshop; if (r === 'uxp') return mocks.uxp; return origLoad.apply(this, arguments); };
  try {
    for (const k of Object.keys(req.cache)) if (k.startsWith(PLUGIN)) delete req.cache[k];
    const store = req(join(PLUGIN, 'lib/store.js'));
    await store.set('gfxr.settings', { a: 1 });

    // A new key whose write fails is gone again: the next write of another key doesn't store it.
    failNext(1);
    await assert.rejects(store.set('gfxr.userLooks', [{ name: 'Failed list' }]), /disk full/);
    assert.equal(await store.get('gfxr.userLooks'), null, 'get() doesn\'t answer the value that failed');
    assert.equal(await store.set('gfxr.recentLooks', [{ name: 'Recent' }]), true);
    assert.deepEqual(disk(), { 'gfxr.settings': { a: 1 }, 'gfxr.recentLooks': [{ name: 'Recent' }] });
    neverStored('Failed list', 'a new key');

    // A key that had a value gets it back; so does a key whose removal failed.
    failNext(1);
    await assert.rejects(store.set('gfxr.settings', { a: 'Failed setting' }), /disk full/);
    assert.deepEqual(await store.get('gfxr.settings'), { a: 1 });
    failNext(1);
    await assert.rejects(store.set('gfxr.recentLooks', null), /disk full/);
    assert.deepEqual(await store.get('gfxr.recentLooks'), [{ name: 'Recent' }]);
    await store.set('gfxr.lastLook', { name: 'Last' });
    assert.deepEqual(disk(), { 'gfxr.settings': { a: 1 }, 'gfxr.recentLooks': [{ name: 'Recent' }], 'gfxr.lastLook': { name: 'Last' } });
    neverStored('Failed setting', 'a changed key');

    // Overlapping writes (the Studio saves My Looks while the session autosaves): each write
    // stores the file as last written plus its own value, never a value still being written.
    for (const n of [1, 2]) {
      failNext(n);
      const doomed = store.set.bind(null, 'gfxr.userLooks', ['Doomed ' + n]);
      const kept = store.set.bind(null, 'gfxr.session', { kept: n });
      const res = await Promise.allSettled(n === 1 ? [doomed(), kept()] : [kept(), doomed()]);
      assert.deepEqual(res.map((r) => r.status), n === 1 ? ['rejected', 'fulfilled'] : ['fulfilled', 'rejected'], 'write ' + n + ' of 2 failed');
      assert.equal(await store.get('gfxr.userLooks'), null);
      assert.deepEqual(await store.get('gfxr.session'), { kept: n });
      await store.set('gfxr.lastLook', { name: 'Last ' + n });
      assert.deepEqual(disk()['gfxr.session'], { kept: n });
      assert.ok(!('gfxr.userLooks' in disk()));
      neverStored('Doomed ' + n, 'overlapping writes, write ' + n + ' of 2 failed');
    }

    // Two pending writes of one key: only the newer one decides what the key holds afterwards.
    failNext(1, 2);
    let res = await Promise.allSettled([store.set('gfxr.lastLook', { name: 'Doomed A' }), store.set('gfxr.lastLook', { name: 'Doomed B' })]);
    assert.deepEqual(res.map((r) => r.status), ['rejected', 'rejected']);
    assert.deepEqual(await store.get('gfxr.lastLook'), { name: 'Last 2' }, 'both failed: the stored value, not the first failed one');
    failNext(1);
    res = await Promise.allSettled([store.set('gfxr.lastLook', null), store.set('gfxr.lastLook', null)]);
    assert.deepEqual(res.map((r) => r.status), ['rejected', 'fulfilled']);
    assert.equal(await store.get('gfxr.lastLook'), null, 'the second removal went through: the first one failing doesn\'t bring the value back');
    assert.ok(!('gfxr.lastLook' in disk()));
    failNext(2);
    res = await Promise.allSettled([store.set('gfxr.lastLook', { name: 'Stored C' }), store.set('gfxr.lastLook', { name: 'Doomed D' })]);
    assert.deepEqual(res.map((r) => r.status), ['fulfilled', 'rejected']);
    assert.deepEqual(await store.get('gfxr.lastLook'), { name: 'Stored C' }, 'what the store file holds');
    await store.set('gfxr.settings', { a: 3 });
    assert.deepEqual(disk(), { 'gfxr.settings': { a: 3 }, 'gfxr.recentLooks': [{ name: 'Recent' }], 'gfxr.session': { kept: 2 }, 'gfxr.lastLook': { name: 'Stored C' } });
    for (const m of ['Doomed A', 'Doomed B', 'Doomed D']) neverStored(m, 'one key written twice');
  } finally { Module._load = origLoad; }
});

test('store: a value the caller changes in place (the panel\'s settings object) reaches the file only through its own write', { skip }, async () => {
  const mocks = makeMocks();
  const files = new Map();
  const stored = [];   // every text that reached the store file
  let failWrite = false;
  const fileObj = (name) => ({
    name,
    async read() { return files.get(name); },
    async write(s) { if (failWrite) { failWrite = false; throw new Error('disk full'); } files.set(name, s); },
    async moveTo(dir, opts) {
      files.set(opts.newName, files.get(name)); files.delete(name);
      if (opts.newName === 'gfxr-store.json') stored.push(files.get(opts.newName));
    },
  });
  files.set('gfxr-store.json', JSON.stringify({ 'gfxr.recentLooks': [{ name: 'Recent' }] }));
  mocks.uxp.storage.localFileSystem.getDataFolder = async () => ({
    async getEntry(name) { if (!files.has(name)) throw new Error('not found'); return fileObj(name); },
    async createFile(name) { return fileObj(name); },
  });
  const disk = () => JSON.parse(files.get('gfxr-store.json'));
  const req = createRequire(join(PLUGIN, 'main.js'));
  const origLoad = Module._load;
  Module._load = function (r) { if (r === 'photoshop') return mocks.photoshop; if (r === 'uxp') return mocks.uxp; return origLoad.apply(this, arguments); };
  try {
    for (const k of Object.keys(req.cache)) if (k.startsWith(PLUGIN)) delete req.cache[k];
    const store = req(join(PLUGIN, 'lib/store.js'));
    // main.js keeps its settings in one object, changes it when a panel checkbox changes and
    // stores that same object again (saveSettings).
    const settings = { sourceMode: 'auto', strengthMode: 'opacity' };
    await store.set('gfxr.pluginSettings', settings);
    settings.sourceMode = 'merged';
    failWrite = true;
    await assert.rejects(store.set('gfxr.pluginSettings', settings), /disk full/);
    assert.deepEqual(await store.get('gfxr.pluginSettings'), { sourceMode: 'auto', strengthMode: 'opacity' }, 'get() answers what the store file holds');
    await store.set('gfxr.lastLook', { name: 'Last' }); // rememberLook
    assert.deepEqual(disk()['gfxr.pluginSettings'], { sourceMode: 'auto', strengthMode: 'opacity' }, 'another key\'s write doesn\'t store the failed settings');
    assert.ok(stored.every((t) => !t.includes('merged')), 'the store file never held the failed value');
    // A change made in place after a write that went through waits for its own write too.
    settings.strengthMode = 'bake';
    await store.set('gfxr.recentLooks', []);
    assert.equal(disk()['gfxr.pluginSettings'].strengthMode, 'opacity');
    await store.set('gfxr.pluginSettings', settings);
    assert.deepEqual(disk(), { 'gfxr.recentLooks': [], 'gfxr.pluginSettings': { sourceMode: 'merged', strengthMode: 'bake' }, 'gfxr.lastLook': { name: 'Last' } });
    // The file is what JSON.stringify writes, keys in their order.
    assert.equal(files.get('gfxr-store.json'), '{"gfxr.recentLooks":[],"gfxr.pluginSettings":{"sourceMode":"merged","strengthMode":"bake"},"gfxr.lastLook":{"name":"Last"}}');
    // What get() hands out can be changed by the caller without reaching the file either.
    (await store.get('gfxr.lastLook')).name = 'Changed';
    await store.set('gfxr.session', { s: 1 });
    assert.deepEqual(disk()['gfxr.lastLook'], { name: 'Last' });
  } finally { Module._load = origLoad; }
});

test('store: calls made while the store file is first read share that read, so a value set meanwhile is kept', { skip }, async () => {
  const mocks = makeMocks();
  const files = new Map([['gfxr-store.json', JSON.stringify({ 'gfxr.recentLooks': [{ name: 'Recent' }] })]]);
  const gates = []; // one per read of the store file; released by hand
  const fileObj = (name) => ({
    name,
    read() { return new Promise((resolve) => gates.push(() => resolve(files.get(name)))); },
    async write(s) { files.set(name, s); },
    async moveTo(dir, opts) { files.set(opts.newName, files.get(name)); files.delete(name); },
  });
  mocks.uxp.storage.localFileSystem.getDataFolder = async () => ({
    async getEntry(name) { if (!files.has(name)) throw new Error('not found'); return fileObj(name); },
    async createFile(name) { return fileObj(name); },
  });
  const req = createRequire(join(PLUGIN, 'main.js'));
  const origLoad = Module._load;
  Module._load = function (r) { if (r === 'photoshop') return mocks.photoshop; if (r === 'uxp') return mocks.uxp; return origLoad.apply(this, arguments); };
  try {
    for (const k of Object.keys(req.cache)) if (k.startsWith(PLUGIN)) delete req.cache[k];
    const store = req(join(PLUGIN, 'lib/store.js'));
    const got = store.get('gfxr.recentLooks');
    const wrote = store.set('gfxr.lastLook', { name: 'Last' });
    for (let i = 0; i < 50 && gates.length < 2; i++) await new Promise((r) => setImmediate(r));
    assert.equal(gates.length, 1, 'the store file is read once');
    while (gates.length) gates.pop()(); // newest first: what a second, unshared read would do
    assert.deepEqual(await got, [{ name: 'Recent' }]);
    assert.equal(await wrote, true);
    assert.deepEqual(await store.get('gfxr.lastLook'), { name: 'Last' }, 'the value set during the read is kept');
    await store.set('gfxr.session', { s: 1 });
    assert.deepEqual(JSON.parse(files.get('gfxr-store.json')), { 'gfxr.recentLooks': [{ name: 'Recent' }], 'gfxr.lastLook': { name: 'Last' }, 'gfxr.session': { s: 1 } });
    assert.equal(gates.length, 0, 'and never read again');
  } finally { Module._load = origLoad; }
});

test('every manifest entrypoint has a handler, and re-edit without a ChimeraFX layer explains itself', { skip }, async () => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, 'manifest.json'), 'utf8'));
  const mocks = makeMocks();
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const commands = manifest.entrypoints.filter((e) => e.type === 'command').map((e) => e.id);
  const panels = manifest.entrypoints.filter((e) => e.type === 'panel').map((e) => e.id);
  assert.deepEqual(commands, ['openStudio', 'reeditLook', 'reapplyLast']);
  for (const id of commands) assert.equal(typeof cfg.commands[id], 'function', `handler for command ${id}`);
  for (const id of panels) assert.ok(cfg.panels[id], `handler for panel ${id}`);
  // Background layer selected: re-edit must refuse with a clear message, not open the Studio.
  await cfg.commands.reeditLook();
  assert.equal(mocks.calls.alerts.length, 1);
  assert.match(mocks.calls.alerts[0], /Select a layer created by ChimeraFX/);
  assert.equal(mocks.calls.getPixels.length, 0, 'nothing read');
});

// ---------------------------------------------------------------------------
// The look of the plugin (docs/UI.md "Style guide"): the Studio page carries its font as
// data:, the font's licence ships with the plugin, the icons are the ChimeraFX mark
// ---------------------------------------------------------------------------

/** Minimal PNG reader for 8-bit RGBA, non-interlaced (what scripts/icons.mjs writes). */
function decodePNG(buf) {
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature');
  let off = 8, width = 0, height = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString('latin1', off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      assert.deepEqual([data[8], data[9], data[12]], [8, 6, 0], '8-bit RGBA, not interlaced');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = width * 4, out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], row = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? out[y * stride + x - 4] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= 4 && y ? out[(y - 1) * stride + x - 4] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      out[y * stride + x] = (raw[row + x] + pred) & 255;
    }
  }
  return { width, height, data: out };
}

test('the Studio page carries Archivo as a data: URL and loads nothing by url()', { skip }, () => {
  const html = readFileSync(join(PLUGIN, 'builder/index.html'), 'utf8');
  const style = (html.match(/<style>[\s\S]*?<\/style>/g) || []).join('\n');
  const urls = [...style.matchAll(/url\(\s*["']?([^"')\s]*)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 2, 'the inlined stylesheet has its url()s');
  // The page runs as a file: document: WebView2 refuses @font-face files from file: origins,
  // so a relative font url() would fall back to the system font on Windows.
  assert.deepEqual(urls.filter((u) => !/^(data:|#)/i.test(u)), [], 'no relative or remote url( in the plugin page\'s stylesheet');
  assert.ok(!/url\(\s*["']?(?!data:|#)[^"')\s]*\.(woff2?|ttf|otf|css|png|jpe?g|gif|svg|webp)\b/i.test(html), 'no url( to a file anywhere in the page');
  assert.ok(!/@import\b/.test(style), 'no @import');
  const font = /url\("data:font\/woff;base64,([A-Za-z0-9+/=]+)"\)/.exec(style);
  assert.ok(font, 'Archivo is inlined as data:font/woff;base64');
  assert.ok(Buffer.from(font[1], 'base64').equals(readFileSync(join(ROOT, 'ui/fonts/archivo-var.woff'))), 'the inlined font is ui/fonts/archivo-var.woff');
  assert.equal((html.match(/data:font\/woff;base64,/g) || []).length, 1, 'inlined once');
});

test('build: inlineCssUrls turns fonts/ urls into data: and refuses anything that would load a file', async () => {
  const { inlineCssUrls } = await import('../scripts/build.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'cfx-css-'));
  try {
    mkdirSync(join(dir, 'fonts'));
    writeFileSync(join(dir, 'fonts', 'a.woff'), Buffer.from('wOFF-test'));
    const arrow = 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\'%3E%3C/svg%3E")';
    const out = inlineCssUrls(`@font-face { src: url("fonts/a.woff") format("woff"); } .x { background: ${arrow}; } .y { fill: url(#cfx-lit); }`, dir);
    assert.ok(out.includes('url("data:font/woff;base64,' + Buffer.from('wOFF-test').toString('base64') + '")'));
    assert.ok(out.includes(arrow), 'data: URLs stay as they are');
    assert.ok(out.includes('url(#cfx-lit)'), '#fragment references stay');
    assert.equal(inlineCssUrls("src: url('fonts/a.woff')", dir), 'src: url("data:font/woff;base64,' + Buffer.from('wOFF-test').toString('base64') + '")');
    assert.throws(() => inlineCssUrls('.a { background: url(img/bg.png); }', dir), /img\/bg\.png/);
    assert.throws(() => inlineCssUrls('.a { background: url("https://example.com/x.png"); }', dir), /https:\/\/example\.com/);
    assert.throws(() => inlineCssUrls('src: url("fonts/missing.woff")', dir), /does not exist/);
    assert.throws(() => inlineCssUrls('src: url("fonts/readme.txt")', dir), /not a font/);
    assert.throws(() => inlineCssUrls('@import "other.css";', dir), /@import/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the font licence ships with the plugin: dist/plugin/fonts/OFL.txt', { skip }, () => {
  const ofl = join(PLUGIN, 'fonts/OFL.txt');
  assert.ok(existsSync(ofl), 'dist/plugin/fonts/OFL.txt');
  assert.ok(readFileSync(ofl).equals(readFileSync(join(ROOT, 'ui/fonts/OFL.txt'))), 'the same text as ui/fonts/OFL.txt');
  assert.ok(!existsSync(join(PLUGIN, 'fonts/archivo-var.woff')), 'the font itself travels inside builder/index.html only');
});

test('the license and the notices for what others made ship with the plugin, and name what the code says is theirs', { skip }, () => {
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) assert.ok(readFileSync(join(PLUGIN, f)).equals(readFileSync(join(ROOT, f))), f);
  assert.match(readFileSync(join(PLUGIN, 'LICENSE'), 'utf8'), /^MIT License\n\nCopyright \(c\) \d{4} wo1fs-1fx\n/);
  const notices = readFileSync(join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  for (const [file, code, named] of [
    ['ui/src/00-dom.js', /undo and redo are Lucide's undo-2 and redo-2/, /Copyright \(c\) \d{4} Lucide Icons and Contributors[\s\S]*Permission to use, copy, modify, and\/or distribute/],
    ['engine/src/core/30-blur.js', /Kutskir's boxesForGauss/, /Copyright \(c\) Ivan Kutskir[\s\S]*Permission is hereby granted, free of charge/],
    ['native/core/cfx_blur.cpp', /Kutskir's boxesForGauss/, /`native\/core\/cfx_blur\.cpp`/],
  ]) {
    assert.match(readFileSync(join(ROOT, file), 'utf8'), code, file);
    assert.match(notices, named, 'THIRD_PARTY_NOTICES.md: ' + file);
  }
});

const hasZip = spawnSync('zip', ['-v']).status === 0 && spawnSync('unzip', ['-v']).status === 0;
test('the .ccx holds the font licence (packed the way scripts/package.mjs packs it)', { skip: skip || (!hasZip && 'zip/unzip not available') }, () => {
  const pkg = readFileSync(join(ROOT, 'scripts/package.mjs'), 'utf8');
  const ZIP_ARGS = ['-r', '-X', '-q', '<out>', '.', '-x', '*.DS_Store', '-x', '__MACOSX/*'];
  assert.ok(pkg.includes("execFileSync('zip', ['-r', '-X', '-q', out, '.', '-x', '*.DS_Store', '-x', '__MACOSX/*'], { cwd: p.outDir"),
    'scripts/package.mjs zips the whole plugin folder (update this test with it)');
  const dir = mkdtempSync(join(tmpdir(), 'cfx-ccx-'));
  try {
    const ccx = join(dir, 'ChimeraFX-test.ccx');
    execFileSync('zip', ZIP_ARGS.map((a) => (a === '<out>' ? ccx : a)), { cwd: PLUGIN });
    const names = execFileSync('unzip', ['-Z1', ccx], { encoding: 'utf8' }).split('\n').filter(Boolean);
    for (const n of ['manifest.json', 'builder/index.html', 'fonts/OFL.txt', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) assert.ok(names.includes(n), 'the .ccx holds ' + n);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the plugin and panel icons are the ChimeraFX mark, exactly as scripts/icons.mjs draws them', async () => {
  const { iconFiles, MARK_ROWS } = await import('../scripts/icons.mjs');
  const files = iconFiles();
  const manifest = JSON.parse(readFileSync(join(ROOT, 'photoshop/manifest.json'), 'utf8'));
  const listed = [...manifest.icons, ...manifest.entrypoints.flatMap((e) => e.icons || [])];
  for (const icon of listed) {
    for (const scale of icon.scale) {
      for (const name of [icon.path.replace(/^icons\//, ''), icon.path.replace(/^icons\//, '').replace(/\.png$/, '@' + scale + 'x.png')]) {
        if (scale === 2 && !name.includes('@')) continue;
        const f = files.find((x) => x.name === name);
        assert.ok(f, 'scripts/icons.mjs draws ' + name);
        assert.equal(f.size, icon.width * (name.includes('@2x') ? 2 : 1), name + ' size');
      }
    }
  }
  for (const f of files) {
    const png = decodePNG(readFileSync(join(ROOT, 'photoshop/icons', f.name)));
    assert.deepEqual([png.width, png.height], [f.size, f.size], f.name);
    let worst = 0;
    for (let i = 0; i < f.data.length; i++) worst = Math.max(worst, Math.abs(png.data[i] - f.data[i]));
    assert.ok(worst <= 1, 'photoshop/icons/' + f.name + ' is not what scripts/icons.mjs draws (run: node scripts/icons.mjs)');
  }
  // The panel glyph is the mark in solid blocks, one pixel per block at 23 px.
  const dots = MARK_ROWS.join('').replace(/\./g, '').length;
  for (const name of ['panel-dark.png', 'panel-light.png']) {
    const d = files.find((f) => f.name === name).data;
    let opaque = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] === 255) opaque++;
    assert.equal(opaque, dots, name + ': one opaque pixel per block of the mark');
  }
  // The plugin icon's node is lit orange, all four dots (48 px: 2 px blocks, the mark at 6, 10).
  const p48 = files.find((f) => f.name === 'plugin.png').data;
  const px = (x, y) => Array.from(p48.subarray((y * 48 + x) * 4, (y * 48 + x) * 4 + 3));
  for (const [bx, by] of [[8, 8], [9, 8], [8, 9], [9, 9]]) {
    const [r, g, b] = px(6 + bx * 2, 10 + by * 2);
    assert.ok(r > g + 60 && g > b + 40 && r > 200, 'node dot ' + bx + ',' + by + ' is orange: ' + [r, g, b]);
  }
});

test('the README icon is the app icon as scripts/icons.mjs draws it', async () => {
  const { readmeFiles } = await import('../scripts/icons.mjs');
  for (const f of readmeFiles()) {
    const png = decodePNG(readFileSync(join(ROOT, f.path)));
    assert.deepEqual([png.width, png.height], [f.size, f.size], f.path);
    let worst = 0;
    for (let i = 0; i < f.data.length; i++) worst = Math.max(worst, Math.abs(png.data[i] - f.data[i]));
    assert.ok(worst <= 1, f.path + ' is not what scripts/icons.mjs draws (run: node scripts/icons.mjs)');
    // Transparent corners (the shadow fades out), an opaque tile in the middle with the lit node.
    assert.equal(png.data[3], 0, 'top-left corner is transparent');
    const mid = (f.size / 2) * f.size * 4 + (f.size / 2) * 4;
    assert.equal(png.data[mid + 3], 255, 'the tile is opaque');
  }
});

test('the Studio window opens on the Studio page\'s own background; the panel keeps the host font', () => {
  const css = readFileSync(join(ROOT, 'ui/styles.css'), 'utf8');
  const graphite = /--graphite:\s*(#[0-9a-f]{6})/i.exec(css)[1].toLowerCase();
  assert.match(css, /--bg:\s*var\(--graphite\)/, 'the page background is graphite');
  const studio = readFileSync(join(ROOT, 'photoshop/lib/studio.js'), 'utf8');
  assert.equal(/const STUDIO_BG = '(#[0-9a-f]{6})'/i.exec(studio)[1].toLowerCase(), graphite, 'STUDIO_BG = the page\'s --bg, so the dialog never flashes');
  const panel = readFileSync(join(ROOT, 'photoshop/index.html'), 'utf8');
  for (const cls of ['cfx-studio-dialog', 'cfx-studio-view']) {
    assert.equal(new RegExp('\\.' + cls + ' \\{[^}]*background-color: (#[0-9a-f]{6})', 'i').exec(panel)[1].toLowerCase(), graphite, cls);
  }
  assert.ok(!/@font-face|archivo|url\(/i.test(panel), 'no web font in the UXP panel');
  assert.match(panel, /<span class="brand-name">Chimera<\/span><span class="brand-fx">FX<\/span>/, 'the brand as two flex siblings');
  assert.match(panel, /prefers-color-scheme: light/, 'theme-aware colours');
});

// ---------------------------------------------------------------------------
// The rename from GFXr: an in-place update that keeps every persisted identifier
// ---------------------------------------------------------------------------
test('frozen identifiers keep their 0.1.0 values; everything the user sees says ChimeraFX', { skip }, () => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, 'manifest.json'), 'utf8'));
  // Creative Cloud identity and the plugin's data folder (the user's store) hang off the id.
  assert.equal(manifest.id, 'app.gfxr.photoshop');
  assert.equal(manifest.name, 'ChimeraFX');
  assert.equal(manifest.version, JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version);
  const panel = manifest.entrypoints.find((e) => e.type === 'panel');
  assert.equal(panel.id, 'gfxrPanel', 'Photoshop keeps the panel position under this id');
  assert.equal(panel.label.default, 'ChimeraFX');
  assert.deepEqual(manifest.entrypoints.filter((e) => e.type === 'command').map((e) => [e.id, e.label.default]), [
    ['openStudio', 'Open ChimeraFX Studio…'],
    ['reeditLook', 'Re-edit ChimeraFX Look…'],
    ['reapplyLast', 'Apply Last ChimeraFX Look']
  ]);
  const mocks = makeMocks();
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  assert.ok(cfg.panels.gfxrPanel, 'main.js registers the panel under the frozen id');
  const psio = createRequire(join(PLUGIN, 'main.js'))(join(PLUGIN, 'lib/psio.js'));
  assert.equal(psio.XMP_NS, 'http://ns.gfxr.app/1.0/', 'documents keep their look records under this namespace');
  assert.equal(psio.XMP_PREFIX, 'gfxr');
  assert.match(readFileSync(join(PLUGIN, 'lib/psio.js'), 'utf8'), /<!--GFXR:\(\[A-Za-z0-9\+\/=\]\+\)-->/, 'fallback marker read as before');
  assert.equal(psio.LAYER_PREFIX, 'ChimeraFX · ');
  assert.deepEqual([...psio.LEGACY_LAYER_PREFIXES], ['GFXr · ']);
  for (const [name, auto] of [['ChimeraFX · Dusk', true], ['GFXr · Dusk', true], ['Dusk', false], ['My GFXr · grade', false], ['', false], [undefined, false]]) {
    assert.equal(psio.isAutoLayerName(name), auto, `isAutoLayerName(${JSON.stringify(name)})`);
  }
  // The Studio window and the bundle it renders with.
  const studio = readFileSync(join(PLUGIN, 'lib/studio.js'), 'utf8');
  assert.match(studio, /title: 'ChimeraFX Studio'/);
  assert.ok(existsSync(join(PLUGIN, 'chimerafx-engine.js')), 'dist/plugin/chimerafx-engine.js');
  assert.ok(!existsSync(join(PLUGIN, 'gfxr-engine.js')), 'no stale bundle under the old name');
});

test('the source manifest and engine say the release version that the build stamps (package.json)', () => {
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  assert.equal(JSON.parse(readFileSync(join(ROOT, 'photoshop/manifest.json'), 'utf8')).version, version, 'photoshop/manifest.json');
  assert.equal(/LS\.VERSION = '([^']+)'/.exec(readFileSync(join(ROOT, 'engine/src/core/00-namespace.js'), 'utf8'))[1], version, 'LS.VERSION in engine/src/core/00-namespace.js');
  if (existsSync(join(ROOT, 'dist/chimerafx-engine.js'))) {
    assert.match(readFileSync(join(ROOT, 'dist/chimerafx-engine.js'), 'utf8'), new RegExp(`LS\\.VERSION = ${JSON.stringify(version).replace(/\./g, '\\.')};`), 'the built engine');
  }
});

test('plugin create() and the About item work without a preset library', { skip }, () => {
  const mocks = makeMocks();
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  assert.equal(globalThis.ChimeraFX.listPresets, undefined, 'the engine has no preset registry');
  const log = console.log;
  console.log = () => {};
  try { assert.doesNotThrow(() => cfg.plugin.create(), 'create() runs at plugin load'); } finally { console.log = log; }
  const panel = cfg.panels.gfxrPanel;
  assert.deepEqual(panel.menuItems.map((m) => m.label), ['About ChimeraFX']);
  assert.doesNotThrow(() => panel.invokeMenu('about'));
  assert.equal(mocks.calls.alerts.length, 1);
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  assert.equal(mocks.calls.alerts[0], 'ChimeraFX ' + version + ' — a cinematic look builder (formerly GFXr).');
  assert.doesNotMatch(mocks.calls.alerts[0], /preset/i);
});

for (const viaXmpMeta of [false, true]) {
  test(`documents saved by GFXr re-edit; auto-named layers take the ChimeraFX prefix, hand-named ones keep theirs (${viaXmpMeta ? 'XMPMeta' : 'fallback comment'})`, { skip }, async () => {
    const W = 320, H = 200;
    const map = {
      501: { v: 1, look: legacyLook('Dusk', 0.4, 0.6), mode: 'layer', sourceLayerId: 1, sourceLayerName: 'Background', underLayerId: null, strengthMode: 'opacity', updated: '2026-11-02T10:00:00.000Z', engine: '0.1.5' },
      502: { v: 1, look: legacyLook('Steel', -0.3, 1), mode: 'layer', sourceLayerId: 1, sourceLayerName: 'Background', underLayerId: null, strengthMode: 'opacity', updated: '2026-11-02T10:05:00.000Z', engine: '0.1.5' }
    };
    const mocks = makeMocks({ width: W, height: H, withXmpModule: viaXmpMeta, xmp: legacyXmp(map, viaXmpMeta) });
    const ui = scriptedPage();
    const cfg = loadPlugin(mocks);
    const full = { left: 0, top: 0, right: W, bottom: H };
    const auto = mocks.doc.addLayer({ id: 501, name: 'GFXr · Old', opacity: 60, boundsNoEffects: full, pixels: new Uint8Array(W * H * 4) });
    const mine = mocks.doc.addLayer({ id: 502, name: 'Sky grade (final)', opacity: 100, boundsNoEffects: full, pixels: new Uint8Array(W * H * 4) });

    // 1) The auto-named layer: re-edit finds the old record and renames the layer.
    mocks.doc.activeLayers = [auto];
    let seen = null;
    ui.script = (init) => { seen = init; ui.apply(init, 'old-1'); };
    await cfg.commands.reeditLook();
    assert.deepEqual(mocks.calls.alerts, []);
    assert.ok(seen && seen.info.reedit, 'the Studio opened in re-edit mode');
    assert.equal(seen.look.name, 'Dusk', 'the Studio received the stored look');
    assert.equal(seen.look.strength, 0.6, 'starting from the layer opacity');
    assert.equal(mocks.calls.getPixels.at(-1).layerID, 1, 'read the original source layer');
    assert.equal(mocks.calls.putPixels.at(-1).layerID, auto.id, 'rendered into the same layer');
    assert.equal(auto.name, 'ChimeraFX · Dusk', 'a name GFXr gave the layer follows the look, with the new prefix');
    const psio = createRequire(join(PLUGIN, 'main.js'))(join(PLUGIN, 'lib/psio.js'));
    const after = await psio.readLookMap(mocks.doc.id);
    assert.equal(after['501'].look.format, 'chimerafx.look', 'the re-edited record is saved in the current format');
    assert.deepEqual(after['502'], map['502'], 'the other old record is kept as it was');
    // Still written under the frozen identifiers, so older builds and this one agree.
    if (viaXmpMeta) assert.ok(mocks.getXmp().includes('xmlns:gfxr="http://ns.gfxr.app/1.0/"'), 'same XMP namespace and prefix');
    else assert.match(mocks.getXmp(), /<!--GFXR:[A-Za-z0-9+/=]+-->/, 'same fallback marker');

    // 2) A layer the user renamed: re-edit keeps the name.
    mocks.doc.activeLayers = [mine];
    ui.script = (init) => { seen = init; ui.apply(init, 'old-2'); };
    await cfg.commands.reeditLook();
    assert.deepEqual(mocks.calls.alerts, []);
    assert.equal(seen.look.name, 'Steel');
    assert.equal(mocks.calls.putPixels.at(-1).layerID, mine.id);
    assert.equal(mine.name, 'Sky grade (final)', 'a hand-given name is kept');
    assert.equal((await psio.lookRecordFor(mocks.doc.id, mine.id)).look.format, 'chimerafx.look');
  });
}

test('settings, recent looks and the last look saved by GFXr carry over', { skip }, async () => {
  const mocks = makeMocks({ width: 200, height: 120 });
  const old = legacyLook('Old Favourite', 0.25, 0.5);
  // The store exactly as GFXr 0.1.x left it in the plugin's data folder.
  mocks.files.set('gfxr-store.json', JSON.stringify({
    'gfxr.pluginSettings': { sourceMode: 'auto', strengthMode: 'bake' },
    'gfxr.recentLooks': [old],
    'gfxr.lastLook': old,
    'gfxr.userLooks': [Object.assign({ userLookId: 'u_l_old00001', savedAt: 1 }, old)]
  }));
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  await cfg.commands.reapplyLast(); // Plugins › ChimeraFX › Apply Last ChimeraFX Look
  assert.deepEqual(mocks.calls.alerts, []);
  assert.equal(cfg.__test.state.settings.strengthMode, 'bake', 'plugin settings were read');
  const created = mocks.calls.created.filter((c) => c.name).at(-1);
  assert.equal(created.name, 'ChimeraFX · Old Favourite', 'the last look from GFXr applies');
  assert.equal(mocks.doc.layers.find((l) => l.id === created.id).opacity, 100, 'baked, as the old settings say');
  const stored = JSON.parse(mocks.files.get('gfxr-store.json'));
  assert.equal(stored['gfxr.lastLook'].name, 'Old Favourite');
  assert.equal(stored['gfxr.lastLook'].format, 'chimerafx.look');
  assert.equal(stored['gfxr.recentLooks'].length, 1, 'the same look is not listed twice');
  assert.deepEqual(stored['gfxr.pluginSettings'], { sourceMode: 'auto', strengthMode: 'bake' });
  assert.equal(stored['gfxr.userLooks'][0].userLookId, 'u_l_old00001', 'My Looks untouched');
});

// ---------------------------------------------------------------------------
// Look format v2: passes are composited inside ONE baked layer; Top bakes the strength
// ---------------------------------------------------------------------------
function maxDiff(a, b) {
  assert.equal(a.length, b.length, 'same buffer size');
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}
/** What the plugin must write for `look` on `mocks`' Background: the engine's own render, encoded (strength 1). */
function engineBuffer(mocks, look, bitDepth, strength) {
  const LS = globalThis.ChimeraFX;
  const src = LS.image.fromInterleaved(mocks.pixels, mocks.width, mocks.height, { components: 4, bitDepth });
  const out = LS.render(src, LS.look.normalize(look).look, { quality: 'final' });
  return LS.image.toInterleaved(out, { components: 4, bitDepth, original: strength === undefined ? null : mocks.pixels, strength });
}
/** Captures the plugin's status lines (setStatus logs them) while `fn` runs. */
async function withStatusLog(fn) {
  const lines = [], log = console.log;
  console.log = (...a) => { if (a[0] === '[ChimeraFX]') lines.push(a.slice(1).join(' ')); };
  try { await fn(); } finally { console.log = log; }
  return lines;
}

for (const bitDepth of [8, 16]) {
  test(`a look with two passes applies as ONE layer equal to the engine composite; the record keeps the passes and re-edit sends them back (${bitDepth}-bit)`, { skip }, async () => {
    const mocks = makeMocks({ width: 240, height: 160, bitDepth });
    const ui = scriptedPage();
    const cfg = loadPlugin(mocks);
    const LS = globalThis.ChimeraFX;
    const look = LS.look.create('Stacked');
    LS.look.addTool(look, 'exposure', 'subject', { stops: 0.6 });
    const up = LS.look.addPass(look, { name: 'Wash', opacity: 0.5, blend: 'softLight', source: 'original' });
    LS.look.addTool(look, 'contrast', 'subject', { amount: 0.5 }, null, { passId: up.id });
    LS.look.addTool(look, 'warmCool', 'post', { temperature: 40 }, null, { passId: up.id });
    look.strength = 0.7;
    ui.script = () => ui.dom.sendFromPage({ type: 'cfx:apply', mid: 'stack-' + bitDepth, look, options: { strengthMode: 'opacity' } });
    await cfg.commands.openStudio();
    assert.deepEqual(mocks.calls.alerts, []);
    assert.equal(mocks.calls.putPixels.length, 1, 'one write');
    assert.equal(mocks.calls.created.filter((c) => c.name).length, 1, 'one layer, not one per pass');
    const put = mocks.calls.putPixels[0];
    const layer = mocks.doc.layers.find((l) => l.id === put.layerID);
    assert.equal(layer.name, 'ChimeraFX · Stacked');
    assert.equal(layer.opacity, 70, 'strength -> layer opacity');
    const want = engineBuffer(mocks, look, bitDepth);
    assert.equal(maxDiff(put.imageData.buf, want), 0, 'the layer holds exactly the engine composite of both passes');
    // A real composite: neither pass alone.
    const baseOnly = LS.look.clone(look); baseOnly.passes.length = 1;
    assert.ok(maxDiff(put.imageData.buf, engineBuffer(mocks, baseOnly, bitDepth)) > 0, 'the upper pass shows');

    const psio = createRequire(join(PLUGIN, 'main.js'))(join(PLUGIN, 'lib/psio.js'));
    const rec = await psio.lookRecordFor(mocks.doc.id, layer.id);
    assert.equal(rec.v, 2, 'record version 2');
    assert.equal(rec.strengthMode, 'opacity');
    assert.ok(!('tools' in rec.look), 'the stored look is version 2');
    assert.deepEqual(rec.look.passes.map((p) => [p.name, p.opacity, p.blend, p.source, p.tools.length]),
      [['Base', 1, 'normal', 'original', 1], ['Wash', 0.5, 'softLight', 'original', 2]]);

    // Re-edit: the Studio gets both passes back, starting from the layer opacity.
    layer.opacity = 55;
    mocks.doc.activeLayers = [layer];
    let seen = null;
    ui.script = (init) => { seen = init.look; ui.apply(init, 're-' + bitDepth, { strengthMode: 'opacity' }); };
    await cfg.commands.reeditLook();
    assert.deepEqual(mocks.calls.alerts, []);
    assert.equal(seen.passes.length, 2, 're-edit sends the passes back');
    assert.deepEqual(seen.passes.map((p) => [p.id, p.name, p.opacity, p.blend, p.source]), rec.look.passes.map((p) => [p.id, p.name, p.opacity, p.blend, p.source]));
    assert.equal(seen.strength, 0.55, 'starting from the layer opacity');
    assert.equal(mocks.calls.putPixels.length, 2);
    assert.equal(mocks.calls.putPixels[1].layerID, layer.id, 'into the same layer');
    assert.equal(maxDiff(mocks.calls.putPixels[1].imageData.buf, want), 0, 'an unchanged re-edit writes the same pixels');
    assert.equal(layer.opacity, 55);
  });
}

test('a version 1 record (one chain) still re-edits and is saved back as record v 2 with one pass', { skip }, async () => {
  const W = 200, H = 120;
  // As written by 0.2.0 before passes: format chimerafx.look, version 1, a tools[] chain.
  const v1look = {
    format: 'chimerafx.look', version: 1, name: 'Chain', category: '', notes: '', strength: 1,
    tools: [
      { id: 't_v1a', type: 'exposure', stage: 'subject', enabled: true, params: { stops: 0.5, offset: 0 } },
      { id: 't_v1b', type: 'warmCool', stage: 'post', enabled: true, params: { temperature: -20, tint: 0 } }
    ]
  };
  const map = { 601: { v: 1, look: v1look, mode: 'layer', sourceLayerId: 1, sourceLayerName: 'Background', underLayerId: null, strengthMode: 'opacity', updated: '2026-11-20T10:00:00.000Z', engine: '0.2.0' } };
  const mocks = makeMocks({ width: W, height: H, xmp: legacyXmp(map, false) });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  const layer = mocks.doc.addLayer({ id: 601, name: 'ChimeraFX · Chain', opacity: 60, boundsNoEffects: { left: 0, top: 0, right: W, bottom: H }, pixels: new Uint8Array(W * H * 4) });
  mocks.doc.activeLayers = [layer];
  let seen = null;
  ui.script = (init) => { seen = JSON.parse(JSON.stringify(init.look)); ui.apply(init, 'v1-re'); };
  await cfg.commands.reeditLook();
  assert.deepEqual(mocks.calls.alerts, []);
  assert.ok(seen && Array.isArray(seen.tools) && seen.tools.length === 2, 'the Studio gets the stored chain (it normalizes it)');
  assert.equal(seen.strength, 0.6, 'starting from the layer opacity');
  assert.equal(mocks.calls.putPixels.at(-1).layerID, 601, 'rendered into the same layer');
  const psio = createRequire(join(PLUGIN, 'main.js'))(join(PLUGIN, 'lib/psio.js'));
  const rec = await psio.lookRecordFor(mocks.doc.id, 601);
  assert.equal(rec.v, 2);
  assert.equal(rec.look.version, 2);
  assert.ok(!('tools' in rec.look));
  assert.equal(rec.look.passes.length, 1);
  assert.deepEqual(rec.look.passes[0].tools.map((t) => t.id), ['t_v1a', 't_v1b'], 'the chain became the Base pass, ids kept');
  assert.equal(rec.look.top.tools.length, 0);
  assert.equal(layer.opacity, 60);
  assert.equal(maxDiff(mocks.calls.putPixels.at(-1).imageData.buf, engineBuffer(mocks, v1look, 8)), 0, 'renders exactly like the chain did');
});

test('recent looks: looks that differ only in their passes are listed separately; the same look once', { skip }, async () => {
  const mocks = makeMocks({ width: 120, height: 80 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const LS = globalThis.ChimeraFX;
  const a = LS.look.create('Stacked');
  LS.look.addTool(a, 'exposure', 'subject', { stops: 0.3 });
  const up = LS.look.addPass(a, { name: 'Up', opacity: 0.5 });
  LS.look.addTool(a, 'contrast', 'subject', { amount: 0.3 }, null, { passId: up.id });
  const b = LS.look.clone(a); b.passes[1].opacity = 0.8;              // same name, tools and strength
  const c = LS.look.clone(a); c.passes[1].blend = 'screen';
  const d = LS.look.clone(a); d.passes = d.passes.slice(0, 1);       // one pass fewer
  for (const l of [a, b, c, d]) await cfg.__test.applyStoredLook(l, true);
  assert.deepEqual(mocks.calls.alerts, []);
  const recent = () => cfg.__test.state.recent;
  assert.equal(recent().length, 4, 'pass opacity, blend and count make different looks');
  await cfg.__test.applyStoredLook(LS.look.clone(b), true);
  assert.equal(recent().length, 4, 'applying the same look again does not list it twice');
  assert.equal(recent()[0].passes[1].opacity, 0.8, 'and moves it to the front');
  const stored = JSON.parse(mocks.files.get('gfxr-store.json'));
  assert.equal(stored['gfxr.recentLooks'].length, 4);
  assert.equal(stored['gfxr.lastLook'].passes.length, 2, 'Apply Last Look keeps the passes');
});

test('a look with tools in Top at 50% strength is baked in opacity mode: layer 100%, record "bake", Top stays solid; re-edit starts at 50%', { skip }, async () => {
  const mocks = makeMocks({ width: 320, height: 180 });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  const LS = globalThis.ChimeraFX;
  const look = LS.look.create('Boxed');
  LS.look.addTool(look, 'exposure', 'subject', { stops: 0.8 });
  LS.look.addTool(look, 'letterbox', 'top', { aspect: '2.39' });
  look.strength = 0.5;
  ui.script = () => ui.dom.sendFromPage({ type: 'cfx:apply', mid: 'box-1', look, options: { strengthMode: 'opacity' } });
  const status = await withStatusLog(() => cfg.commands.openStudio());
  assert.deepEqual(mocks.calls.alerts, []);
  const put = mocks.calls.putPixels.at(-1);
  const layer = mocks.doc.layers.find((l) => l.id === put.layerID);
  assert.equal(layer.opacity, 100, 'the strength is in the pixels: the layer stays at 100%');
  assert.ok(status.some((s) => /strength \(50%\) is baked into the pixels because tools in Top sit above it/.test(s)), 'the panel says why');
  const psio = createRequire(join(PLUGIN, 'main.js'))(join(PLUGIN, 'lib/psio.js'));
  const rec = await psio.lookRecordFor(mocks.doc.id, layer.id);
  assert.equal(rec.strengthMode, 'bake');
  assert.equal(rec.v, 2);
  assert.equal(rec.look.strength, 0.5);
  assert.equal(rec.look.top.tools[0].type, 'letterbox');
  // Letterbox rows (2.39:1 on 16:9: about 23 px top and bottom) stay black: Top is not faded.
  const buf = put.imageData.buf, W = 320, H = 180;
  for (const y of [0, 10, 20, H - 21, H - 1]) for (const x of [0, 160, W - 1]) {
    const p = (y * W + x) * 4;
    assert.deepEqual([buf[p], buf[p + 1], buf[p + 2]], [0, 0, 0], `bar pixel ${x},${y}`);
  }
  // The picture is the look at 50% over the original, as the layer opacity would have made it.
  const noTop = LS.look.clone(look); noTop.top.tools = [];
  const faded = engineBuffer(mocks, noTop, 8, 0.5);
  let worst = 0;
  for (let y = 40; y < H - 40; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
    const p = (y * W + x) * 4 + c;
    worst = Math.max(worst, Math.abs(buf[p] - faded[p]));
  }
  assert.ok(worst <= 1, 'picture rows equal the 50% blend within 1 code value (worst ' + worst + ')');
  assert.equal(maxDiff(buf, engineBuffer(mocks, look, 8)), 0, 'exactly the engine render, encoded at strength 1');

  // Re-edit starts from the stored strength (the layer reads 100%), and stays baked.
  mocks.doc.activeLayers = [layer];
  let seen = null;
  ui.script = (init) => { seen = init.look.strength; ui.apply(init, 'box-2', { strengthMode: 'opacity' }); };
  await cfg.commands.reeditLook();
  assert.deepEqual(mocks.calls.alerts, []);
  assert.equal(seen, 0.5, 're-edit starts at 50%, not at the layer\'s 100%');
  assert.equal(layer.opacity, 100);
  assert.equal((await psio.lookRecordFor(mocks.doc.id, layer.id)).strengthMode, 'bake');
});

test('a look with tools in Top at strength 100% keeps opacity mode', { skip }, async () => {
  const mocks = makeMocks({ width: 200, height: 100 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const LS = globalThis.ChimeraFX;
  const look = LS.look.create('Full');
  LS.look.addTool(look, 'exposure', 'subject', { stops: 0.4 });
  LS.look.addTool(look, 'letterbox', 'top', {});
  const status = await withStatusLog(() => cfg.__test.applyStoredLook(look, true));
  assert.deepEqual(mocks.calls.alerts, []);
  const put = mocks.calls.putPixels.at(-1);
  const layer = mocks.doc.layers.find((l) => l.id === put.layerID);
  assert.equal(layer.opacity, 100);
  const rec = await createRequire(join(PLUGIN, 'main.js'))(join(PLUGIN, 'lib/psio.js')).lookRecordFor(mocks.doc.id, layer.id);
  assert.equal(rec.strengthMode, 'opacity', 'nothing to bake at 100%: the layer opacity stays the strength');
  assert.ok(!status.some((s) => /baked into the pixels/.test(s)));
  assert.equal(maxDiff(put.imageData.buf, engineBuffer(mocks, look, 8)), 0);
  // A Top look in bake mode below 100% bakes as usual (no extra note), and a look without
  // Top tools at 50% keeps the layer opacity.
  cfg.__test.state.settings.strengthMode = 'bake';
  const half = LS.look.clone(look); half.strength = 0.5; half.name = 'Half';
  const st2 = await withStatusLog(() => cfg.__test.applyStoredLook(half, true));
  assert.equal(mocks.doc.layers.find((l) => l.id === mocks.calls.putPixels.at(-1).layerID).opacity, 100);
  assert.ok(!st2.some((s) => /because tools in Top/.test(s)), 'bake was asked for: no note');
  cfg.__test.state.settings.strengthMode = 'opacity';
  const plain = LS.look.clone(look); plain.top.tools = []; plain.strength = 0.5; plain.name = 'Plain';
  await cfg.__test.applyStoredLook(plain, true);
  assert.equal(mocks.doc.layers.find((l) => l.id === mocks.calls.putPixels.at(-1).layerID).opacity, 50, 'no Top: strength is the layer opacity');
});

test('built-in LUTs in an applied look: a baked copy renders like its reference; a copy of a built-in this build lacks renders from its cube', { skip }, async () => {
  const mocks = makeMocks({ width: 160, height: 90 });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  const LS = globalThis.ChimeraFX, L = LS.lutLibrary;
  // Two passes and Top, each with a LUT, built the same way for every variant of the values.
  const lutLook = (name, value) => {
    const look = LS.look.create(name);
    LS.look.addTool(look, 'exposure', 'subject', { stops: 0.3 });
    LS.look.addTool(look, 'lut', 'post', { lut: value('teal-dusk'), strength: 0.8 });
    const up = LS.look.addPass(look, { name: 'Wash', opacity: 0.5, blend: 'softLight', source: 'original' });
    LS.look.addTool(look, 'lut', 'subject', { lut: value('slog3-sgamut3cine-709') }, null, { passId: up.id });
    LS.look.addTool(look, 'lut', 'top', { lut: value('mono-red'), strength: 0.5 });
    return look;
  };
  const apply = async (look) => {
    ui.script = () => ui.dom.sendFromPage({ type: 'cfx:apply', mid: 'lut-' + look.name, look, options: { strengthMode: 'opacity' } });
    await cfg.commands.openStudio();
    assert.deepEqual(mocks.calls.alerts, []);
    const put = mocks.calls.putPixels.at(-1);
    assert.equal(mocks.doc.layers.find((l) => l.id === put.layerID).name, 'ChimeraFX · ' + look.name);
    return put.imageData.buf;
  };
  const refs = lutLook('Refs', (id) => L.ref(id));
  for (const t of LS.look.allTools(refs)) if (t.type === 'lut') assert.ok(LS.look.isActiveTool(t), t.params.lut.builtin);
  const byRef = await apply(refs);
  assert.equal(maxDiff(byRef, engineBuffer(mocks, refs, 8)), 0, 'the engine render');
  const noLut = LS.look.clone(refs);
  noLut.passes.forEach((p) => { p.tools = p.tools.filter((t) => t.type !== 'lut'); });
  noLut.top.tools = [];
  assert.ok(maxDiff(byRef, engineBuffer(mocks, noLut, 8)) > 3, 'the LUTs changed the pixels');
  // What an exported look file carries: each reference with a baked 33³ copy.
  const portable = lutLook('Portable', (id) => L.portable(L.ref(id), 33));
  assert.ok(LS.look.allTools(portable).filter((t) => t.type === 'lut').every((t) => typeof t.params.lut.b64 === 'string'));
  assert.equal(maxDiff(await apply(portable), byRef), 0, 'baked copies of known built-ins render the exact recipes');
  // A look from a build with a built-in this one lacks: the baked copy renders.
  const future = lutLook('Future', (id) => Object.assign(L.portable(L.ref(id), 33), { builtin: 'future-' + id, title: 'Future ' + id }));
  for (const t of LS.look.allTools(future)) if (t.type === 'lut') assert.equal(L.describe(t.params.lut).state, 'fallback');
  const fromCubes = await apply(future);
  assert.equal(maxDiff(fromCubes, engineBuffer(mocks, future, 8)), 0, 'the engine render from the cubes');
  assert.ok(maxDiff(fromCubes, byRef) <= 24, 'close to the recipes they were baked from (33³ cubes)');
  assert.ok(maxDiff(fromCubes, engineBuffer(mocks, noLut, 8)) > 3, 'the copies did something');
});

test('a large file.open answer crosses the bridge as cfx:response-chunk slices that rebuild the exact text; small answers stay one cfx:response', { skip }, async () => {
  const mocks = makeMocks({ width: 160, height: 90 });
  const received = [];
  const page = {
    onShown() { dom.sendFromPage({ type: 'cfx:hello', mid: 'h-big' }); },
    onPluginMessage(msg) {
      received.push(msg);
      const init = received.find((m) => m.type === 'cfx:init');
      if (init && !page.asked && received.filter((m) => m.type === 'cfx:image-chunk').length === init.image.chunks) {
        page.asked = true;
        // Look > Import look... and a storage read, both in flight at once.
        dom.sendFromPage({ type: 'cfx:request', id: 'big', mid: 'm-big', method: 'file.open', params: { accept: ['.cfxlook'], binary: false } });
        dom.sendFromPage({ type: 'cfx:request', id: 'small', mid: 'm-small', method: 'storage.get', params: { key: 'gfxr.settings' } });
      }
      const parts = received.filter((m) => m.type === 'cfx:response-chunk');
      const bigDone = (parts.length && parts.length === parts[0].count) || received.some((m) => m.type === 'cfx:response' && m.id === 'big');
      if (!page.closed && bigDone && received.some((m) => m.id === 'small')) {
        page.closed = true;
        setTimeout(() => dom.sendFromPage({ type: 'cfx:cancel', mid: 'c-big' }), 0);
      }
    },
  };
  const dom = installDom(page);
  const cfg = loadPlugin(mocks);
  const CHUNK = 1024 * 1024; // JSON characters per chunk: the image chunk size
  // A ~5 MB look file (what a stack with many baked LUTs exports), with quotes, backslashes and
  // line breaks (escaped in the JSON) and a surrogate pair exactly on the first 1 MB cut.
  const name = 'Big stack.cfxlook';
  const head = JSON.stringify({ type: 'cfx:response', id: 'big', result: { name, text: '' } }).length - 3; // '"text":"' ends here
  let text = 'a'.repeat(CHUNK - 1 - head) + '\u{1F600}';
  const filler = '{"b64": "QUJD\\\\RA==",\n "title": "Teal \u{1F3AC}"}\r\n' + 'x'.repeat(200);
  while (text.length < 5 * 1024 * 1024) text += filler;
  mocks.picks.push({ name, async read(opts) { assert.equal(opts.format, 'utf8'); return text; } });
  await cfg.commands.openStudio();
  assert.deepEqual(mocks.calls.alerts, []);
  assert.deepEqual(mocks.calls.opened, [{ types: ['cfxlook'] }]);

  const parts = received.filter((m) => m.type === 'cfx:response-chunk');
  assert.ok(parts.length >= 5, parts.length + ' chunks');
  assert.ok(parts.every((m) => m.id === 'big' && m.count === parts.length), 'one answer, its chunk count on every part');
  assert.deepEqual(parts.map((m) => m.index), parts.map((m, i) => i), 'sent in index order');
  assert.ok(parts.every((m) => typeof m.data === 'string' && m.data.length <= CHUNK), 'at most 1 MB each');
  assert.equal(parts[0].data.length, CHUNK - 1, 'the first cut moved back off the surrogate pair');
  for (const m of parts) assert.ok(!/^[\udc00-\udfff]|[\ud800-\udbff]$/.test(m.data), 'every slice is well-formed text');
  const res = JSON.parse(parts.map((m) => m.data).join(''));
  assert.deepEqual(Object.keys(res), ['type', 'id', 'result']);
  assert.equal(res.type, 'cfx:response');
  assert.equal(res.id, 'big');
  assert.equal(res.result.name, name);
  assert.ok(res.result.text === text, 'the identical text');
  assert.ok(!received.some((m) => m.type === 'cfx:response' && m.id === 'big'), 'no unchunked copy');
  // A small answer is one cfx:response.
  const small = received.filter((m) => m.id === 'small');
  assert.deepEqual(small.map((m) => m.type), ['cfx:response']);
  assert.ok('result' in small[0]);
  const studio = createRequire(join(PLUGIN, 'main.js'))(join(PLUGIN, 'lib/studio.js'));
  assert.equal(studio.CHUNK, CHUNK);
  assert.deepEqual(studio.sliceText('ab\u{1F600}cd', 3), ['ab', '\u{1F600}c', 'd'], 'never between the halves of a surrogate pair');
});

test('Studio page: falls back to the relative URL when plugin:/ fails, then works normally', { skip }, async () => {
  const mocks = makeMocks();
  let shownDialog = null;
  const received = [];
  const page = {
    onShown(d) {
      shownDialog = d;
      const wv = d.children[0];
      assert.equal(wv.attrs.src, 'plugin:/builder/index.html');
      // The first URL fails to load: the plugin must switch to the relative path...
      wv.fire('loaderror', { url: wv.attrs.src, message: 'not found' });
      assert.equal(wv.attrs.src, 'builder/index.html');
      // ...and a second error must not loop or change it again.
      wv.fire('loaderror', { url: wv.attrs.src, message: 'still broken' });
      assert.equal(wv.attrs.src, 'builder/index.html');
      // The page from the fallback URL connects and cancels.
      dom.sendFromPage({ type: 'cfx:hello', mid: 'fb-h1' });
    },
    onPluginMessage(msg) {
      received.push(msg);
      const init = received.find((m) => m.type === 'cfx:init');
      if (init && received.filter((m) => m.type === 'cfx:image-chunk').length === init.image.chunks && !page.done) {
        page.done = true;
        dom.sendFromPage({ type: 'cfx:cancel', mid: 'fb-c1' });
      }
    },
  };
  const dom = installDom(page);
  const cfg = loadPlugin(mocks);
  await cfg.commands.openStudio();
  assert.ok(shownDialog, 'dialog shown');
  assert.ok(received.some((m) => m.type === 'cfx:init'), 'init sent after the fallback page said hello');
  assert.equal(mocks.calls.putPixels.length, 0, 'cancel leaves the document untouched');
  assert.deepEqual(mocks.calls.alerts, []);
});

test('Studio page in the plugin is one self-contained file', { skip }, () => {
  const html = readFileSync(join(PLUGIN, 'builder/index.html'), 'utf8');
  assert.ok(!/<(script|link)\b[^>]*\b(src|href)=/i.test(html), 'no external scripts or stylesheets');
  assert.equal((html.match(/<script>/g) || []).length, 2, 'engine + UI bundles inlined');
  assert.ok(html.includes('<style>'), 'stylesheet inlined');
  const mocks = makeMocks();
  const origLoad = Module._load;
  Module._load = function (r) { if (r === 'photoshop') return mocks.photoshop; if (r === 'uxp') return mocks.uxp; return origLoad.apply(this, arguments); };
  try {
    const { STUDIO_URLS } = createRequire(join(PLUGIN, 'main.js'))(join(PLUGIN, 'lib/studio.js'));
    assert.deepEqual(STUDIO_URLS, ['plugin:/builder/index.html', 'builder/index.html']);
  } finally { Module._load = origLoad; }
});

// ---------------------------------------------------------------------------
// "Passes as separate layers": one layer per pass (its opacity, blend mode and eye) in a Pass
// Through group whose opacity is the strength, Top on its own layer above the group; the group
// holds the record, and Re-edit reads the Layers panel back and replaces the layers it made
// ---------------------------------------------------------------------------
const psioOf = () => createRequire(join(PLUGIN, 'main.js'))(join(PLUGIN, 'lib/psio.js'));
const listOf = (mocks, l) => (l.parent ? l.parent.layers : mocks.doc.layers);
const lastPut = (mocks, layer) => mocks.calls.putPixels.filter((p) => p.layerID === layer.id).at(-1);

/** Base (100% Normal), Wash (50% Soft Light on the original), Grade (35% Multiply on the passes below), Top: a letterbox; strength 80%. */
function stackLook(name, withTop = true) {
  const LS = globalThis.ChimeraFX;
  const look = LS.look.create(name);
  look.passes[0].name = 'Base';
  LS.look.addTool(look, 'exposure', 'subject', { stops: 0.4 });
  const wash = LS.look.addPass(look, { name: 'Wash', opacity: 0.5, blend: 'softLight', source: 'original' });
  LS.look.addTool(look, 'contrast', 'subject', { amount: 0.5 }, null, { passId: wash.id });
  LS.look.addTool(look, 'warmCool', 'post', { temperature: 40 }, null, { passId: wash.id });
  const grade = LS.look.addPass(look, { name: 'Grade', opacity: 0.35, blend: 'multiply', source: 'previous' });
  LS.look.addTool(look, 'saturation', 'post', { saturation: 1.6 }, null, { passId: grade.id });
  if (withTop) LS.look.addTool(look, 'letterbox', 'top', { aspect: '2.39' });
  look.strength = 0.8;
  return look;
}

/** The cut-out of cutoutPixels() framed to its 400×300 canvas at (100, 50), as the plugin reads it. */
function framedCutout() {
  const W = 400, H = 300, out = new Uint8Array(W * H * 4), cut = cutoutPixels();
  for (let y = 0; y < 200; y++) out.set(cut.subarray(y * 200 * 4, (y + 1) * 200 * 4), ((y + 50) * W + 100) * 4);
  return out;
}

/** The engine's render of `look` on `data` (W×H RGBA), encoded at strength 1; opaque wherever the source has pixels when `cover`. */
function renderOn(data, W, H, look, bitDepth, cover) {
  const LS = globalThis.ChimeraFX;
  const src = LS.image.fromInterleaved(data, W, H, { components: 4, bitDepth });
  const buf = LS.image.toInterleaved(LS.render(src, LS.look.normalize(look).look, { quality: 'final' }), { components: 4, bitDepth });
  if (cover) for (let i = 3; i < buf.length; i += 4) buf[i] = data[i] > 0 ? (bitDepth === 16 ? 32768 : 255) : 0;
  return buf;
}

/** What pass `id` alone lays down: the passes below it (for 'previous'), then it at 100% Normal; no Top, strength 1. */
function passContent(look, id) {
  const LS = globalThis.ChimeraFX;
  const c = LS.look.clone(look);
  c.top.tools = [];
  c.strength = 1;
  const i = c.passes.findIndex((p) => p.id === id), p = c.passes[i];
  Object.assign(p, { opacity: 1, blend: 'normal', enabled: true });
  c.passes = p.source === 'previous' ? c.passes.slice(0, i + 1) : [p];
  return c;
}

/** Ops (create, move, put, delete) and history calls made since `mark` ({ ops, history } lengths). */
function since(mocks, mark) {
  return { ops: mocks.calls.ops.slice(mark.ops), history: mocks.calls.history.slice(mark.history) };
}
const markOf = (mocks) => ({ ops: mocks.calls.ops.length, history: mocks.calls.history.length });

/** One history step: one suspendHistory named "ChimeraFX: <name>", committed, every document change inside it. */
function assertOneHistoryStep(mocks, mark, name) {
  const { ops, history } = since(mocks, mark);
  assert.deepEqual(history.map((h) => h.op), ['suspend', 'resume'], 'one suspended history step');
  assert.equal(history[0].name, 'ChimeraFX: ' + name);
  assert.equal(history[1].commit, true, 'committed');
  assert.ok(ops.length > 0 && ops.every((o) => o.suspended), 'every document change is inside it: ' + JSON.stringify(ops.filter((o) => !o.suspended)));
}

/** The layers directly above `source` in its list, top first: the `n` a look stacked there. */
const stackAbove = (mocks, source, n) => { const list = listOf(mocks, source), i = list.indexOf(source); return list.slice(i - n, i); };
const facts = (l) => [l.name, l.opacity, l.blendMode, l.visible, l.isClippingMask, l.kind];
/** `data` with every pixel that has any alpha made opaque (a clipped layer's coverage). */
const covered = (data, bitDepth) => { const out = data.slice(); for (let i = 3; i < out.length; i += 4) out[i] = data[i] > 0 ? (bitDepth === 16 ? 32768 : 255) : 0; return out; };

test('passes as separate layers: one layer per pass with its opacity and blend mode, clipped to the source, the original above them at 100% − strength, Top on top, one history step', { skip }, async () => {
  const mocks = makeMocks({ width: 400, height: 300 });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  const cut = mocks.doc.addLayer({ name: 'Soldier', boundsNoEffects: { left: 100, top: 50, right: 300, bottom: 250 }, pixels: cutoutPixels() });
  mocks.doc.activeLayers = [cut];
  const look = stackLook('Night Ops');
  let initSettings = null;
  ui.script = (init) => { initSettings = init.settings; ui.dom.sendFromPage({ type: 'cfx:apply', mid: 'lay-1', look, options: { strengthMode: 'opacity', passLayers: true } }); };
  const mark = markOf(mocks);
  const status = await withStatusLog(() => cfg.commands.openStudio());
  assert.deepEqual(mocks.calls.alerts, []);
  assert.equal(initSettings.passLayers, false, 'the Studio starts from the panel option (off by default)');

  // The stack, directly above the source and clipped to it (no group: Photoshop can't clip one).
  const [top, orig, grade, wash, base] = stackAbove(mocks, cut, 5);
  assert.deepEqual([top, orig, grade, wash, base].map(facts), [
    ['Top · Night Ops', 100, 'normal', true, true, 'pixel'],
    ['Original · Night Ops', 20, 'normal', true, true, 'pixel'],
    ['Grade', 35, 'multiply', true, true, 'pixel'],
    ['Wash', 50, 'softLight', true, true, 'pixel'],
    ['Base', 100, 'normal', true, true, 'pixel']
  ]);
  assert.equal(listOf(mocks, cut).indexOf(top), 0, 'nothing else above');
  assert.ok(!mocks.doc.allLayers().some((l) => l.kind === 'group'), 'no group');
  assert.deepEqual(mocks.doc.activeLayers, [top], 'the top of the stack is selected');

  // Pixels: each pass layer holds what its pass lays down, the Original layer the source's own
  // pixels, the Top layer the whole look (passes at 80%, then the letterbox); every one opaque
  // exactly where the source has pixels.
  assert.equal(mocks.calls.putPixels.length, 5, 'three pass layers, the Original and the Top layer');
  const src = framedCutout();
  const ids = Object.fromEntries(look.passes.map((p) => [p.name, p.id]));
  assert.equal(maxDiff(lastPut(mocks, base).imageData.buf, renderOn(src, 400, 300, passContent(look, ids.Base), 8, true)), 0, 'Base: its tools on the original');
  assert.equal(maxDiff(lastPut(mocks, wash).imageData.buf, renderOn(src, 400, 300, passContent(look, ids.Wash), 8, true)), 0, 'Wash: its tools on the original');
  assert.ok(maxDiff(lastPut(mocks, grade).imageData.buf, renderOn(src, 400, 300, passContent(look, ids.Grade), 8, true)) <= 1, 'Grade: its tools on Base + Wash');
  assert.equal(maxDiff(lastPut(mocks, orig).imageData.buf, covered(src, 8)), 0, 'Original: the source itself');
  assert.equal(maxDiff(lastPut(mocks, top).imageData.buf, renderOn(src, 400, 300, look, 8, true)), 0, 'Top: the whole look, as one layer would hold it');
  for (const l of [base, wash, grade, orig, top]) {
    const buf = lastPut(mocks, l).imageData.buf;
    assert.deepEqual([alphaAt(buf, 400, 200, 150), alphaAt(buf, 400, 275, 150), alphaAt(buf, 400, 105, 55), alphaAt(buf, 400, 20, 20)], [255, 255, 0, 0], l.name + ': covers the source once');
  }

  // The record: keyed by the bottom pass layer, naming every layer; any of them finds it.
  const psio = psioOf();
  const rec = await psio.lookRecordFor(mocks.doc.id, base.id);
  assert.equal(rec.v, 2);
  assert.equal(rec.strengthMode, 'opacity');
  assert.equal(rec.look.strength, 0.8);
  assert.deepEqual(rec.layers, { passes: [{ id: ids.Base, layer: base.id }, { id: ids.Wash, layer: wash.id }, { id: ids.Grade, layer: grade.id }], original: orig.id, top: top.id });
  for (const l of [base, wash, grade, orig, top]) assert.equal((await psio.lookEntryFor(mocks.doc.id, l.id)).key, String(base.id), l.name + ' -> the record');
  assert.deepEqual(Object.keys(await psio.readLookMap(mocks.doc.id)), [String(base.id)], 'one record');

  assertOneHistoryStep(mocks, mark, 'Night Ops');
  assert.ok(status.some((s) => /as 3 pass layers, the original at 20% above them for the 80% strength and a Top layer\./.test(s)), 'the panel says what it made');
  assert.ok(status.some((s) => /Re-edit Look redraws it/.test(s)), 'and that the Top layer is a snapshot');
  assert.ok(!status.some((s) => /baked into the pixels/.test(s)), 'nothing baked');
  assert.ok(!mocks.calls.ops.some((o) => o.op === 'createGroup'), 'no group was made');
});

test('passes as separate layers on the Background (16-bit): unclipped above it, and with the Original layer they composite like Photoshop to the one-layer look', { skip }, async (t) => {
  const mocks = makeMocks({ width: 240, height: 160, bitDepth: 16 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const LS = globalThis.ChimeraFX;
  cfg.__test.state.settings.passLayers = true; // Apply Last Look and the recent looks follow the panel option
  const look = stackLook('Dust', false);
  await cfg.__test.applyStoredLook(look, true);
  assert.deepEqual(mocks.calls.alerts, []);
  const bg = mocks.doc.layers.find((l) => l.isBackgroundLayer);
  const stack = stackAbove(mocks, bg, 4);
  assert.deepEqual(stack.map((l) => [l.name, l.opacity, l.blendMode, l.isClippingMask]), [
    ['Original · Dust', 20, 'normal', false], ['Grade', 35, 'multiply', false], ['Wash', 50, 'softLight', false], ['Base', 100, 'normal', false]
  ], 'the Background can\'t be a clipping base');
  assert.equal(mocks.calls.putPixels.length, 4, 'no Top layer for a look without Top tools');
  const layers = stack.slice().reverse(); // bottom first
  const bufs = layers.map((l) => lastPut(mocks, l).imageData.buf);
  assert.ok(bufs.every((b) => b instanceof Uint16Array), '16-bit layers');

  // Composite the layers the way Photoshop does in 8/16-bit (display values, each blend mode
  // clipped) over the Background, the Original layer last, and compare with one layer.
  const want = engineBuffer(mocks, look, 16, look.strength);
  const px = mocks.pixels, N = mocks.width * mocks.height, q = 32768, B = LS.blend;
  const b3 = [0, 0, 0], t3 = [0, 0, 0], o3 = [0, 0, 0];
  let worst = 0;
  for (let i = 0; i < N; i++) {
    for (let c = 0; c < 3; c++) b3[c] = px[i * 4 + c] / q;
    layers.forEach((l, k) => {
      if (!l.visible) return;
      for (let c = 0; c < 3; c++) t3[c] = bufs[k][i * 4 + c] / q;
      B.pixel(l.blendMode, b3.slice(), t3, o3, false);
      for (let c = 0; c < 3; c++) b3[c] = Math.min(1, Math.max(0, b3[c] + l.opacity / 100 * (o3[c] - b3[c])));
    });
    for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(Math.round(b3[c] * q) - want[i * 4 + c]));
  }
  t.diagnostic('worst difference: ' + worst + ' of 32768');
  assert.ok(worst <= 2, 'within 2 of 32768 (' + worst + ')');
  assert.equal(maxDiff(bufs[3], mocks.pixels), 0, 'the Original layer is the Background\'s own pixels');
});

/** Re-edit opens the Studio on the look the Layers panel shows; `edit(look)` changes it there before Apply. */
async function reeditWith(cfg, ui, edit, options) {
  let seen = null;
  ui.script = (init) => {
    seen = init;
    const look = JSON.parse(JSON.stringify(init.look));
    if (edit) edit(look, init);
    ui.dom.sendFromPage({ type: 'cfx:apply', mid: 're-' + Math.random(), look, options: Object.assign({ strengthMode: 'opacity', passLayers: true }, options) });
  };
  await cfg.commands.reeditLook();
  return seen;
}

test('re-edit of separate layers: the Studio gets the Layers panel\'s strength, opacities, blend modes, eyes, names and order; Apply reuses the layers it made, adds and removes them, and leaves the user\'s own where they are', { skip }, async () => {
  const mocks = makeMocks({ width: 400, height: 300 });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  const LS = globalThis.ChimeraFX;
  const cut = mocks.doc.addLayer({ name: 'Soldier', boundsNoEffects: { left: 100, top: 50, right: 300, bottom: 250 }, pixels: cutoutPixels() });
  mocks.doc.activeLayers = [cut];
  cfg.__test.state.settings.passLayers = true;
  const look = stackLook('Night Ops');
  await cfg.__test.applyStoredLook(look, true);
  const [top, orig, grade, wash, base] = stackAbove(mocks, cut, 5);
  const ids = Object.fromEntries(look.passes.map((p) => [p.name, p.id]));

  // In the Layers panel: the Original to 40% (strength 60%), Wash to 30% Screen and above Grade,
  // Grade hidden, Base renamed, and a layer of the user's own above Wash.
  orig.opacity = 40;
  Object.assign(wash, { opacity: 30, blendMode: 'screen' });
  await wash.move(grade, 'placeBefore');
  grade.visible = false;
  base.name = 'Base (mine)';
  const curves = mocks.doc.addLayer({ name: 'Curves (mine)', kind: 'adjustment' }, wash);
  assert.deepEqual(stackAbove(mocks, cut, 6).map((l) => l.name), ['Top · Night Ops', 'Original · Night Ops', 'Curves (mine)', 'Wash', 'Grade', 'Base (mine)']);

  // Re-edit from a pass layer: the Studio gets the look as the Layers panel shows it.
  mocks.doc.activeLayers = [wash];
  const puts = mocks.calls.putPixels.length, mark = markOf(mocks);
  let glowId = null;
  const seen = await reeditWith(cfg, ui, (l) => {
    l.passes.find((p) => p.name === 'Wash').tools.find((t) => t.type === 'contrast').params.amount = 0.2;
    const glow = LS.look.addPass(l, { name: 'Glow', opacity: 0.4, blend: 'screen', source: 'previous' });
    LS.look.addTool(l, 'exposure', 'post', { stops: 0.7 }, null, { passId: glow.id });
    glowId = glow.id;
  });
  assert.deepEqual(mocks.calls.alerts, []);
  assert.equal(seen.info.reedit, true);
  assert.equal(seen.settings.passLayers, true, 'a look applied as separate layers re-edits as separate layers');
  assert.equal(seen.look.strength, 0.6, '100% minus the Original layer\'s opacity');
  assert.deepEqual(seen.look.passes.map((p) => [p.id, p.name, p.opacity, p.blend, p.enabled]), [
    [ids.Base, 'Base (mine)', 1, 'normal', true],
    [ids.Grade, 'Grade', 0.35, 'multiply', false],
    [ids.Wash, 'Wash', 0.3, 'screen', true]
  ], 'names, opacities, blend modes, eyes and order from the Layers panel');
  assert.equal(seen.info.notice, '', 'nothing the look can\'t hold');

  // Apply: the same layers, a new one for Glow above Wash, the user's layer where it was.
  const now = stackAbove(mocks, cut, 7);
  assert.deepEqual(now.map((l) => l.name), ['Top · Night Ops', 'Original · Night Ops', 'Curves (mine)', 'Glow', 'Wash', 'Grade', 'Base (mine)']);
  const glow = now[3];
  assert.deepEqual([now[0], now[1], now[4], now[5], now[6]], [top, orig, wash, grade, base], 'the layers it made are reused (masks and styles stay)');
  assert.deepEqual([glow, wash, grade, base].map((l) => [l.opacity, l.blendMode, l.visible, l.isClippingMask]),
    [[40, 'screen', true, true], [30, 'screen', true, true], [35, 'multiply', false, true], [100, 'normal', true, true]]);
  assert.equal(orig.opacity, 40);
  assert.equal(curves.deleted, undefined, 'a layer of the user\'s own stays');
  assert.equal(mocks.calls.putPixels.length - puts, 6, 'four pass layers, the Original and Top rewritten');
  const rec = await psioOf().lookRecordFor(mocks.doc.id, base.id);
  assert.deepEqual(rec.layers, {
    passes: [{ id: ids.Base, layer: base.id }, { id: ids.Grade, layer: grade.id }, { id: ids.Wash, layer: wash.id }, { id: glowId, layer: glow.id }],
    original: orig.id, top: top.id
  });
  assert.equal(rec.look.passes.find((p) => p.id === ids.Wash).tools.find((t) => t.type === 'contrast').params.amount, 0.2);
  assertOneHistoryStep(mocks, mark, 'Night Ops');
  assert.deepEqual(mocks.doc.activeLayers, [top]);

  // Again, from the Top layer: drop Wash and Top's letterbox, strength back to 100%, rename
  // the look → the Wash, Original and Top layers go.
  mocks.doc.activeLayers = [top];
  await reeditWith(cfg, ui, (l) => {
    l.passes = l.passes.filter((p) => p.name !== 'Wash');
    l.top.tools = [];
    l.strength = 1;
    l.name = 'Night Ops II';
  });
  assert.deepEqual(mocks.calls.alerts, []);
  assert.ok(wash.deleted && orig.deleted && top.deleted, 'the layers it no longer needs are deleted');
  assert.deepEqual(stackAbove(mocks, cut, 4).map((l) => l.name), ['Curves (mine)', 'Glow', 'Grade', 'Base (mine)']);
  const rec2 = await psioOf().lookRecordFor(mocks.doc.id, base.id);
  assert.deepEqual(rec2.layers, { passes: [{ id: ids.Base, layer: base.id }, { id: ids.Grade, layer: grade.id }, { id: glowId, layer: glow.id }], original: null, top: null });

  // Strength below 100% once more: an Original layer named after the look, directly above the
  // passes (the user's Curves stays above them).
  mocks.doc.activeLayers = [glow];
  await reeditWith(cfg, ui, (l) => { l.strength = 0.75; });
  const again = stackAbove(mocks, cut, 5);
  assert.deepEqual(again.map((l) => l.name), ['Curves (mine)', 'Original · Night Ops II', 'Glow', 'Grade', 'Base (mine)']);
  assert.deepEqual(facts(again[1]), ['Original · Night Ops II', 25, 'normal', true, true, 'pixel']);
});

test('re-edit of separate layers: a deleted pass layer turns its pass off; a blend mode passes don\'t have is kept and explained; auto-named layers follow the look', { skip }, async () => {
  const mocks = makeMocks({ width: 200, height: 120 });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  cfg.__test.state.settings.passLayers = true;
  const look = stackLook('Ash');
  await cfg.__test.applyStoredLook(look, true);
  const bg = mocks.doc.layers.find((l) => l.isBackgroundLayer);
  const [top, orig, grade, wash, base] = stackAbove(mocks, bg, 5);
  await grade.delete();
  wash.blendMode = 'hardLight';
  top.name = 'Bars (mine)';
  mocks.doc.activeLayers = [base];
  const seen = await reeditWith(cfg, ui, (l) => { l.name = 'Ash 2'; });
  assert.deepEqual(mocks.calls.alerts, []);
  assert.deepEqual(seen.look.passes.map((p) => [p.name, p.enabled, p.blend]), [['Base', true, 'normal'], ['Wash', true, 'softLight'], ['Grade', false, 'multiply']]);
  assert.equal(seen.info.notice, 'In Photoshop “Wash” uses Hard Light, which passes don’t have: it keeps Soft Light here, and Apply sets the layer back to it.');
  // Applied: the turned-off pass is a hidden layer again, Wash is Soft Light; the Original layer
  // (named by the plugin) follows the look's new name, the Top layer the user renamed doesn't.
  const now = stackAbove(mocks, bg, 5);
  assert.deepEqual(now.map((l) => [l.name, l.visible, l.blendMode]), [
    ['Bars (mine)', true, 'normal'], ['Original · Ash 2', true, 'normal'], ['Grade', false, 'multiply'], ['Wash', true, 'softLight'], ['Base', true, 'normal']
  ]);
  assert.notEqual(now[2], grade);
  assert.deepEqual([now[0], now[1]], [top, orig]);
});

test('separate layers: hidden and 0% passes become hidden and 0% layers, empty passes none; a pass above a hidden one starts from the passes without it; 100% strength needs no Original layer', { skip }, async () => {
  const mocks = makeMocks({ width: 160, height: 100 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const LS = globalThis.ChimeraFX;
  cfg.__test.state.settings.passLayers = true;
  const look = LS.look.create('Ghosts');
  LS.look.addTool(look, 'exposure', 'subject', { stops: 0.5 });
  const off = LS.look.addPass(look, { name: 'Off', enabled: false });
  LS.look.addTool(look, 'exposure', 'subject', { stops: -2 }, null, { passId: off.id });
  const zero = LS.look.addPass(look, { name: 'Zero', opacity: 0 });
  LS.look.addTool(look, 'saturation', 'post', { saturation: 0 }, null, { passId: zero.id });
  LS.look.addPass(look, { name: 'Empty' });
  const fin = LS.look.addPass(look, { name: 'Finish', source: 'previous', opacity: 0.5 });
  LS.look.addTool(look, 'contrast', 'subject', { amount: 0.4 }, null, { passId: fin.id });
  await cfg.__test.applyStoredLook(look, true);
  assert.deepEqual(mocks.calls.alerts, []);
  const bg = mocks.doc.layers.find((l) => l.isBackgroundLayer);
  assert.equal(mocks.doc.layers.indexOf(bg), 4, 'four layers above the Background, nothing else');
  const stack = stackAbove(mocks, bg, 4);
  assert.deepEqual(stack.map((l) => [l.name, l.visible, l.opacity]), [['Finish', true, 50], ['Zero', true, 0], ['Off', false, 100], ['Base', true, 100]]);
  // Finish reads Base alone (Off is turned off, Zero at 0%): its layer equals Base then Finish at
  // 100% (within the rounding of the engine's composite, which that render goes through once more).
  const solo = LS.look.clone(look);
  solo.passes = [solo.passes[0], Object.assign(solo.passes.find((p) => p.name === 'Finish'), { opacity: 1 })];
  assert.ok(maxDiff(lastPut(mocks, stack[0]).imageData.buf, engineBuffer(mocks, solo, 8)) <= 1);
  const withOff = LS.look.clone(solo);
  withOff.passes.splice(1, 0, Object.assign(LS.look.clone(look).passes.find((p) => p.name === 'Off'), { enabled: true }));
  assert.ok(maxDiff(lastPut(mocks, stack[0]).imageData.buf, engineBuffer(mocks, withOff, 8)) > 20, 'not from the turned-off pass');
});

test('separate layers: with one of their layers selected a new look starts from the source and lands above the whole stack, in its clipping group', { skip }, async () => {
  const mocks = makeMocks({ width: 400, height: 300 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const cut = mocks.doc.addLayer({ name: 'Soldier', boundsNoEffects: { left: 100, top: 50, right: 300, bottom: 250 }, pixels: cutoutPixels() });
  mocks.doc.activeLayers = [cut];
  cfg.__test.state.settings.passLayers = true;
  await cfg.__test.applyStoredLook(stackLook('First'), true);
  const [top, , , wash] = stackAbove(mocks, cut, 5);
  mocks.doc.activeLayers = [wash];
  cfg.__test.state.settings.passLayers = false;
  await cfg.__test.applyStoredLook(simpleLook('Second', -0.3), true);
  assert.deepEqual(mocks.calls.alerts, []);
  assert.equal(mocks.calls.getPixels.at(-1).layerID, cut.id, 'read the original cut-out');
  const second = mocks.doc.layers.find((l) => l.name === 'ChimeraFX · Second');
  assert.equal(mocks.doc.layers[mocks.doc.layers.indexOf(top) - 1], second, 'directly above the first look\'s Top layer');
  assert.equal(second.isClippingMask, true, 'in the same clipping group');
  // And the other way round: separate layers stacked on a one-layer look.
  mocks.doc.activeLayers = [second];
  cfg.__test.state.settings.passLayers = true;
  await cfg.__test.applyStoredLook(stackLook('Third', false), true);
  const third = stackAbove(mocks, cut, 10).slice(0, 4); // First (5 layers) + Second (1) + Third (4)
  assert.deepEqual(third.map((l) => [l.name, l.isClippingMask]), [['Original · Third', true], ['Grade', true], ['Wash', true], ['Base', true]]);
  assert.equal(mocks.doc.layers[mocks.doc.layers.indexOf(second) - 1], third[3], 'its bottom layer directly above the one-layer look');
  assert.equal(mocks.calls.getPixels.at(-1).layerID, cut.id);
});

test('re-edit turns a one-layer look into separate layers and back: the layers it made are replaced where they were, the record moves along, a layer of the user\'s own stays', { skip }, async () => {
  const mocks = makeMocks({ width: 400, height: 300 });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  const cut = mocks.doc.addLayer({ name: 'Soldier', boundsNoEffects: { left: 100, top: 50, right: 300, bottom: 250 }, pixels: cutoutPixels() });
  mocks.doc.activeLayers = [cut];
  await cfg.__test.applyStoredLook(stackLook('Turn'), true);
  const single = mocks.doc.layers.find((l) => l.name === 'ChimeraFX · Turn');
  mocks.doc.activeLayers = [single];
  const psio = psioOf();

  // One layer -> separate layers.
  const seen = await reeditWith(cfg, ui, null, { passLayers: true });
  assert.equal(seen.settings.passLayers, false, 'a one-layer look re-edits as one layer unless asked');
  assert.deepEqual(mocks.calls.alerts, []);
  assert.equal(single.deleted, true, 'the one layer is replaced');
  const stack = stackAbove(mocks, cut, 5);
  assert.deepEqual(stack.map((l) => l.name), ['Top · Turn', 'Original · Turn', 'Grade', 'Wash', 'Base'], 'where it was');
  assert.ok(stack.every((l) => l.isClippingMask));
  let map = await psio.readLookMap(mocks.doc.id);
  assert.deepEqual(Object.keys(map), [String(stack[4].id)], 'the record moved to the bottom pass layer');

  // Separate layers -> one layer; a layer of the user's own between them stays.
  const mine = mocks.doc.addLayer({ name: 'Dodge (mine)', boundsNoEffects: { left: 0, top: 0, right: 400, bottom: 300 }, pixels: new Uint8Array(400 * 300 * 4) }, stack[2]);
  mocks.doc.activeLayers = [stack[3]];
  await reeditWith(cfg, ui, null, { passLayers: false });
  assert.deepEqual(mocks.calls.alerts, []);
  assert.ok(stack.every((l) => l.deleted), 'the pass layers, the Original and the Top layer go');
  assert.ok(!mine.deleted);
  const [back, keptMine] = stackAbove(mocks, cut, 2);
  assert.equal(keptMine, mine, 'the user\'s layer stays where it was');
  assert.equal(back.name, 'ChimeraFX · Turn');
  assert.equal(back.kind, 'pixel');
  assert.equal(back.isClippingMask, true);
  assert.equal(back.opacity, 100, 'tools in Top at 80%: baked, as one layer must');
  map = await psio.readLookMap(mocks.doc.id);
  assert.deepEqual(Object.keys(map), [String(back.id)]);
  assert.equal(map[String(back.id)].layers, undefined);
  assert.equal(map[String(back.id)].strengthMode, 'bake');
});

test('separate layers from all visible layers: the stack goes on top unclipped, and re-edit reads under it with all its layers hidden', { skip }, async () => {
  const mocks = makeMocks({ width: 240, height: 160 });
  const ui = scriptedPage();
  const cfg = loadPlugin(mocks);
  Object.assign(cfg.__test.state.settings, { sourceMode: 'merged', passLayers: true });
  await cfg.__test.applyStoredLook(stackLook('Haze'), true);
  cfg.__test.state.settings.sourceMode = 'auto';
  const stack = mocks.doc.layers.slice(0, 5);
  assert.deepEqual(stack.map((l) => [l.name, l.isClippingMask]), [['Top · Haze', false], ['Original · Haze', false], ['Grade', false], ['Wash', false], ['Base', false]]);
  mocks.doc.activeLayers = [stack[3]];
  const before = mocks.calls.getPixels.length;
  const seen = await reeditWith(cfg, ui, null);
  assert.deepEqual(mocks.calls.alerts, []);
  assert.match(seen.info.layerName, /^Layers under “Base”/);
  const reads = mocks.calls.getPixels.slice(before);
  assert.equal(reads.length, 2);
  for (const r of reads) assert.deepEqual(r.hidden.slice().sort(), stack.map((l) => l.id).sort(), 'the look\'s layers hidden while reading');
  assert.ok(stack.every((l) => l.visible));
  assert.deepEqual(mocks.doc.layers.slice(0, 5), stack, 'rewritten in place');
  const rec = await psioOf().lookRecordFor(mocks.doc.id, stack[4].id);
  assert.equal(rec.mode, 'merged');
  assert.equal(rec.underLayerId, null);
});

test('separate layers: a look with only Top tools is one layer (the Top layer would be the whole look); a 32-bit document gets one layer; both say why', { skip }, async () => {
  const mocks = makeMocks({ width: 200, height: 100 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg = loadPlugin(mocks);
  const LS = globalThis.ChimeraFX;
  cfg.__test.state.settings.passLayers = true;
  const boxed = LS.look.create('Boxed');
  LS.look.addTool(boxed, 'letterbox', 'top', {});
  boxed.strength = 0.5;
  const st = await withStatusLog(() => cfg.__test.applyStoredLook(boxed, true));
  assert.deepEqual(mocks.calls.alerts, []);
  const one = mocks.doc.layers[0];
  assert.equal(one.name, 'ChimeraFX · Boxed');
  assert.equal(mocks.doc.layers.length, 2, 'one layer above the Background');
  assert.equal(one.opacity, 100, 'Top at 50%: baked, as one layer must');
  assert.equal(maxDiff(lastPut(mocks, one).imageData.buf, engineBuffer(mocks, boxed, 8)), 0);
  assert.ok(st.some((s) => /The look has no pass with a tool, so it is one layer\./.test(s)), 'the panel says why');
  // The mock refuses to clip a group, as Photoshop 27 does.
  const group = await mocks.doc.createLayerGroup({ name: 'Any group' });
  assert.throws(() => { group.isClippingMask = true; }, /Create Clipping Mask/);

  const m32 = makeMocks({ width: 120, height: 80, bitDepth: 32 });
  installDom({ onShown() {}, onPluginMessage() {} });
  const cfg32 = loadPlugin(m32);
  cfg32.__test.state.settings.passLayers = true;
  const status = await withStatusLog(() => cfg32.__test.applyStoredLook(stackLook('Float', false), true));
  assert.deepEqual(m32.calls.alerts, []);
  assert.equal(m32.calls.putPixels.length, 1, 'one layer');
  assert.ok(status.some((s) => /Passes can’t be separate layers in a 32-bit document/.test(s)), 'the panel says why');
});

/** The panel's elements, by id (enough DOM for bindPanel and the refresh). */
function panelDom() {
  const els = {};
  const make = (id) => {
    const kids = [];
    const ls = new Map();
    return els[id] = {
      id, checked: false, textContent: '', className: '', attrs: {},
      get firstChild() { return kids[0] || null; },
      appendChild(c) { kids.push(c); return c; },
      removeChild(c) { kids.splice(kids.indexOf(c), 1); },
      setAttribute(k, v) { this.attrs[k] = String(v); }, removeAttribute(k) { delete this.attrs[k]; },
      addEventListener(t, f) { (ls.get(t) || ls.set(t, []).get(t)).push(f); },
      fire(t) { (ls.get(t) || []).forEach((f) => f({})); },
    };
  };
  ['target', 'btnOpen', 'btnReedit', 'btnLast', 'optMerged', 'optOpacity', 'optLayers', 'version', 'recent', 'status'].forEach(make);
  const doc = globalThis.document;
  doc.getElementById = (id) => els[id] || null;
  const create = doc.createElement;
  doc.createElement = (tag) => Object.assign(create(tag), { addEventListener() {} });
  return els;
}

test('the panel option "Passes as separate layers" is saved; the Studio starts from it and a new look\'s Apply sets it, a re-edit\'s doesn\'t', { skip }, async () => {
  const mocks = makeMocks({ width: 200, height: 120 });
  const ui = scriptedPage();
  const els = panelDom();
  const cfg = loadPlugin(mocks);
  await cfg.panels.gfxrPanel.show();
  assert.equal(els.optLayers.checked, false, 'off by default');
  els.optLayers.checked = true;
  els.optLayers.fire('change');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(JSON.parse(mocks.files.get('gfxr-store.json'))['gfxr.pluginSettings'].passLayers, true, 'saved under the frozen settings key');
  assert.equal(cfg.__test.state.settings.passLayers, true);

  // The Studio starts from it; applying a new look with it off turns the option off.
  let seen = null;
  ui.script = (init) => { seen = init.settings.passLayers; ui.dom.sendFromPage({ type: 'cfx:apply', mid: 'p1', look: simpleLook('One', 0.2), options: { passLayers: false } }); };
  await cfg.commands.openStudio();
  assert.equal(seen, true);
  assert.equal(cfg.__test.state.settings.passLayers, false);
  assert.equal(els.optLayers.checked, false, 'the checkbox follows');
  assert.ok(!mocks.doc.allLayers().some((l) => l.kind === 'group'));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(JSON.parse(mocks.files.get('gfxr-store.json'))['gfxr.pluginSettings'].passLayers, false);

  // A re-edit applied as separate layers leaves the option alone.
  mocks.doc.activeLayers = [mocks.doc.layers.find((l) => l.name === 'ChimeraFX · One')];
  await reeditWith(cfg, ui, null, { passLayers: true });
  assert.deepEqual(mocks.calls.alerts, []);
  const recs = Object.values(await psioOf().readLookMap(mocks.doc.id));
  assert.ok(recs.some((r) => r.layers && r.layers.passes.length === 1), 're-edited as separate layers');
  assert.equal(cfg.__test.state.settings.passLayers, false, 'the option is unchanged');
});
