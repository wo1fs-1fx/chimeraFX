/*
 * ChimeraFX for Photoshop — document/layer I/O.
 *
 * Everything that touches Photoshop's DOM, batchPlay or the Imaging API lives
 * here. Facts this relies on (verified against Photoshop 27.2 / UXP 9.0.2):
 *  - require('photoshop').imaging: getPixels / putPixels / createImageDataFromBuffer,
 *    16-bit data uses 0..32768, 32-bit is linear float. Layer reads are trimmed
 *    to the pixel area and report it in `sourceBounds`.
 *  - Reads with targetSize at an exact power-of-two ratio can return pixels from
 *    the wrong place (UXP 9.0.2 bug), so proxy sizes avoid those ratios.
 *  - Every document change must run inside core.executeAsModal.
 *  - Imaging supports RGB/Gray/Lab only and getData() crashes on CMYK, so ChimeraFX
 *    only runs on RGB documents.
 */
'use strict';

const ps = require('photoshop');
const { app, core, action, imaging, constants } = ps;

const PROXY_EDGE = 1600;
// FROZEN — persisted since 0.1.0, do not rename. Every document saved with this plugin
// keeps its look records under this XMP namespace and prefix (property 'looks'), or in
// the <!--GFXR:…--> fallback comment written by writeLookMap. Changing any of them
// silently makes every existing document un-re-editable.
const XMP_NS = 'http://ns.gfxr.app/1.0/';
const XMP_PREFIX = 'gfxr';

/** Name prefix of the layers the plugin creates ("ChimeraFX · <look>"). */
const LAYER_PREFIX = 'ChimeraFX · ';
/** Name prefix of the Top layer of a look applied as separate layers ("Top · <look>"). */
const TOP_LAYER_PREFIX = 'Top · ';
/** Name prefix of the layer that holds the strength of a look applied as separate layers ("Original · <look>"). */
const ORIGINAL_LAYER_PREFIX = 'Original · ';
/** Prefixes of auto-named layers made by earlier versions (0.1.x): still recognised. */
const LEGACY_LAYER_PREFIXES = ['GFXr · '];

/**
 * True when `name` is one the plugin gave the layer (current or legacy prefix), so a
 * re-edit may rename it; false for a name the user typed, which a re-edit keeps.
 */
function isAutoLayerName(name) {
  const n = String(name === undefined || name === null ? '' : name);
  return n.indexOf(LAYER_PREFIX) === 0 || LEGACY_LAYER_PREFIXES.some((p) => n.indexOf(p) === 0);
}

class UserError extends Error {
  constructor(message) { super(message); this.userFacing = true; }
}

function str(v) { return v === undefined || v === null ? '' : String(v); }

function findDocument(id) {
  const docs = app.documents;
  for (let i = 0; i < docs.length; i++) if (docs[i].id === id) return docs[i];
  return null;
}

function findLayer(doc, id) {
  if (!doc || id === null || id === undefined) return null;
  const walk = (layers) => {
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i];
      if (l.id === id) return l;
      if (l.layers && l.layers.length) { const f = walk(l.layers); if (f) return f; }
    }
    return null;
  };
  return walk(doc.layers);
}

function bitDepthOf(doc) {
  const m = str(doc.bitsPerChannel).match(/(8|16|32)/);
  return m ? Number(m[1]) : 8;
}

function isRGB(doc) {
  const mode = str(doc.mode).toLowerCase();
  return mode.indexOf('rgb') >= 0;
}

function isPixelLayer(layer) {
  if (!layer) return false;
  const k = str(layer.kind).toLowerCase();
  const NORMAL = str(constants.LayerKind && constants.LayerKind.NORMAL).toLowerCase();
  return k === NORMAL || k === 'pixel' || k === 'normal' || !!layer.isBackgroundLayer;
}

function boundsSize(b) {
  if (!b) return { width: 0, height: 0 };
  const w = (b.width !== undefined ? b.width : b.right - b.left);
  const h = (b.height !== undefined ? b.height : b.bottom - b.top);
  return { width: Math.max(0, Math.round(w)), height: Math.max(0, Math.round(h)) };
}

/**
 * Describes what ChimeraFX would work on right now.
 * mode: 'layer' (active pixel layer) or 'merged' (all visible layers).
 */
function activeDocumentOrThrow() {
  const doc = app.activeDocument;
  if (!doc) throw new UserError('Open an image in Photoshop first.');
  if (!isRGB(doc)) throw new UserError('ChimeraFX works on RGB documents. Convert with Image › Mode › RGB Color, then try again.');
  return doc;
}

function activeLayerOf(doc) {
  return doc.activeLayers && doc.activeLayers.length === 1 ? doc.activeLayers[0] : null;
}

/** The layer's pixel area clipped to the canvas, or null when nothing of it is on the canvas. */
function layerArea(layer, docWidth, docHeight) {
  const b = layer && (layer.boundsNoEffects || layer.bounds);
  if (!b) return null;
  const sz = boundsSize(b);
  const left = Math.round(Number(b.left) || 0), top = Math.round(Number(b.top) || 0);
  const l = Math.max(0, left), t = Math.max(0, top);
  const r = Math.min(docWidth, left + sz.width), btm = Math.min(docHeight, top + sz.height);
  if (!(r > l && btm > t)) return null;
  return { left: l, top: t, width: r - l, height: btm - t };
}

/**
 * Builds a render context for `doc`: from a pixel `layer`, or from the visible
 * composite when `layer` is null.
 *
 * Looks are always framed to the canvas (ctx.width/height = document size), like a
 * Photoshop filter: a vignette or letterbox on a cut-out layer sits where it would on
 * the whole picture, and grain and glow sizes don't change from layer to layer.
 * ctx.layerBounds is the layer's own pixel area within that frame.
 */
function contextFor(doc, layer) {
  const usable = isPixelLayer(layer);
  const active = activeLayerOf(doc);
  const docWidth = Math.round(Number(doc.width)), docHeight = Math.round(Number(doc.height));
  const ctx = {
    docId: doc.id,
    docName: str(doc.title || doc.name),
    docWidth,
    docHeight,
    width: docWidth,
    height: docHeight,
    bitDepth: bitDepthOf(doc),
    profile: str(doc.colorProfileName || ''),
    mode: usable ? 'layer' : 'merged',
    layerId: usable ? layer.id : null,
    layerName: usable ? str(layer.name) : 'All visible layers',
    isBackground: usable ? !!layer.isBackgroundLayer : false,
    layerBounds: null,
    activeLayerId: active ? active.id : null,
    activeLayerName: active ? str(active.name) : ''
  };
  if (usable) {
    ctx.layerBounds = layerArea(layer, docWidth, docHeight);
    if (!ctx.layerBounds) throw new UserError('The selected layer is empty. Paint something on it, choose another layer, or turn on “Use all visible layers”.');
  }
  if (!(docWidth > 0 && docHeight > 0)) throw new UserError('The document has no pixels.');
  return ctx;
}

function hasPixels(layer, doc) {
  if (!layer) return false;
  if (doc) return !!layerArea(layer, Math.round(Number(doc.width)), Math.round(Number(doc.height)));
  const sz = boundsSize(layer.boundsNoEffects || layer.bounds);
  return sz.width > 0 && sz.height > 0;
}

/**
 * Describes what ChimeraFX would work on right now: the active pixel layer, or the
 * visible composite when the active layer isn't a pixel layer, is empty (a fresh
 * layer on top is the usual way to ask for "everything below"), or preferMerged.
 */
function describeContext(preferMerged) {
  const doc = activeDocumentOrThrow();
  const layer = activeLayerOf(doc);
  const usable = !preferMerged && isPixelLayer(layer) && hasPixels(layer, doc);
  return contextFor(doc, usable ? layer : null);
}

function isPow2Ratio(long, t) {
  const ratio = long / t;
  const r = Math.round(ratio);
  return Math.abs(ratio - r) < 1e-9 && r >= 1 && (r & (r - 1)) === 0;
}

/** Long-edge target that avoids exact power-of-two downscale ratios (UXP 9.0.2 imaging bug). */
function safeTargetSize(width, height, maxEdge) {
  const long = Math.max(width, height);
  if (long <= maxEdge) return null;
  let t = maxEdge;
  for (let guard = 0; guard < 8 && t > 1 && isPow2Ratio(long, t); guard++) t -= 1;
  return width >= height ? { width: t } : { height: t };
}

/** Target size for reading a `w`×`h` area at `scale` (< 1), avoiding power-of-two ratios. */
function scaledTargetSize(w, h, scale) {
  const long = Math.max(w, h);
  let t = Math.max(1, Math.round(long * scale));
  if (t >= long) return null;
  for (let guard = 0; guard < 8 && t > 1 && isPow2Ratio(long, t); guard++) t -= 1;
  return w >= h ? { width: t } : { height: t };
}

function alphaMax(componentSize) { return componentSize === 16 ? 32768 : (componentSize === 32 ? 1 : 255); }

/**
 * Places a layer read (Photoshop returns only the layer's own pixel area) into a
 * transparent canvas-sized buffer, scaled by `scale` for proxies. Composite reads
 * and layers that already cover the canvas are returned unchanged.
 */
function frameToCanvas(px, ctx, scale) {
  if (ctx.mode !== 'layer') return px;
  const W = Math.max(1, Math.round(ctx.docWidth * scale)), H = Math.max(1, Math.round(ctx.docHeight * scale));
  const b = px.bounds || { left: 0, top: 0 };
  const ox = Math.round((Number(b.left) || 0) * scale), oy = Math.round((Number(b.top) || 0) * scale);
  if (ox === 0 && oy === 0 && px.width === W && px.height === H) return px;
  const sc = px.components, w = px.width, h = px.height, src = px.data;
  const out = new (src.constructor)(W * H * 4); // zero = transparent
  const amax = alphaMax(px.componentSize);
  const x0 = Math.max(0, -ox), x1 = Math.min(w, W - ox);
  for (let y = 0; y < h && x1 > x0; y++) {
    const ty = y + oy;
    if (ty < 0 || ty >= H) continue;
    if (sc === 4) {
      out.set(src.subarray((y * w + x0) * 4, (y * w + x1) * 4), (ty * W + ox + x0) * 4);
    } else {
      for (let x = x0, s = (y * w + x0) * sc, d = (ty * W + ox + x0) * 4; x < x1; x++, s += sc, d += 4) {
        out[d] = src[s]; out[d + 1] = src[s + 1]; out[d + 2] = src[s + 2]; out[d + 3] = amax;
      }
    }
  }
  return Object.assign({}, px, { data: out, width: W, height: H, components: 4, hasAlpha: true, bounds: { left: 0, top: 0, right: W, bottom: H }, framed: true });
}

/**
 * Reads pixels of the context's layer (or the visible composite), framed to the canvas.
 * opts.proxy: read a downscaled 8-bit proxy (for the Studio preview).
 * Returns { data, width, height, components, componentSize, colorProfile, bounds, hasAlpha }.
 * Must be called inside executeAsModal.
 */
async function readPixels(ctx, opts) {
  opts = opts || {};
  const req = { documentID: ctx.docId, colorSpace: 'RGB', componentSize: opts.proxy ? 8 : -1 };
  if (ctx.mode === 'layer') {
    req.layerID = ctx.layerId;
    // Ask for exactly the layer's on-canvas area, so a layer reaching past the canvas
    // isn't read whole and the proxy's targetSize applies to the area it was sized for.
    const lb = ctx.layerBounds;
    if (lb) req.sourceBounds = { left: lb.left, top: lb.top, right: lb.left + lb.width, bottom: lb.top + lb.height };
  }
  let scale = 1;
  if (opts.proxy) {
    const ts = safeTargetSize(ctx.width, ctx.height, opts.maxEdge || PROXY_EDGE);
    if (ts) {
      scale = ts.width ? ts.width / ctx.width : ts.height / ctx.height;
      // getPixels scales the layer's own pixel area, so ask for that area at the canvas scale.
      if (ctx.mode === 'layer' && ctx.layerBounds) {
        const lt = scaledTargetSize(ctx.layerBounds.width, ctx.layerBounds.height, scale);
        if (lt) req.targetSize = lt;
      } else {
        req.targetSize = ts;
      }
    }
  }
  let res;
  try {
    res = await imaging.getPixels(req);
  } catch (e) {
    throw new UserError('Could not read the image pixels (' + (e && e.message ? e.message : e) + ').');
  }
  const id = res.imageData;
  let px;
  try {
    const data = await id.getData({ chunky: true });
    px = {
      data,
      width: id.width,
      height: id.height,
      components: id.components,
      componentSize: id.componentSize,
      colorProfile: id.colorProfile,
      hasAlpha: !!id.hasAlpha,
      bounds: res.sourceBounds,
      level: res.level
    };
  } finally {
    try { id.dispose(); } catch (e) { /* already released */ }
  }
  return frameToCanvas(px, ctx, scale);
}

/** Converts an RGB(A)8 buffer to RGBA8 (for the Studio, which always takes RGBA). */
function toRGBA8(px) {
  if (px.components === 4) return px.data instanceof Uint8Array ? px.data : new Uint8Array(px.data);
  const n = px.width * px.height, out = new Uint8Array(n * 4), src = px.data;
  for (let i = 0, p = 0, q = 0; i < n; i++, p += 3, q += 4) {
    out[q] = src[p]; out[q + 1] = src[p + 1]; out[q + 2] = src[p + 2]; out[q + 3] = 255;
  }
  return out;
}

function cleanProfile(name, componentSize) {
  let p = str(name);
  if (componentSize === 32) p = p.replace(/\s*\(Linear RGB Profile\)\s*$/i, '');
  return p || undefined;
}

/**
 * Moves `layer` to `where`: { above: x } directly above x, { below: x } directly below x (both
 * in x's own list, so into x's group), or { toTop: true } at the top of the document. A layer
 * already there isn't moved. Must be called inside executeAsModal.
 */
async function placeLayer(doc, layer, where) {
  const P = constants.ElementPlacement;
  if (!layer || !where) return;
  if (where.toTop) {
    if (doc.layers.length && doc.layers[0].id !== layer.id) await layer.move(doc.layers[0], P.PLACEBEFORE);
    return;
  }
  if (where.above) {
    if (where.above.id === layer.id) return;
    const list = siblingsOf(doc, where.above), i = indexIn(list, where.above);
    if (i > 0 && list[i - 1].id === layer.id) return;
    await layer.move(where.above, P.PLACEBEFORE);
    return;
  }
  if (where.below) {
    if (where.below.id === layer.id) return;
    const list = siblingsOf(doc, where.below), i = indexIn(list, where.below);
    if (i >= 0 && list[i + 1] && list[i + 1].id === layer.id) return;
    await layer.move(where.below, P.PLACEAFTER);
    return;
  }
}

function indexIn(list, layer) {
  for (let i = 0; i < list.length; i++) if (list[i].id === layer.id) return i;
  return -1;
}

/**
 * A new, empty pixel layer named `name`, placed at `where` (see placeLayer). Unlike
 * writePixels this throws when the move fails: a pass layer left out of place would composite
 * wrongly (the caller's history step is then rolled back).
 */
async function createLayer(doc, name, where) {
  const layer = await doc.createPixelLayer({ name: name });
  await placeLayer(doc, layer, where);
  return layer;
}

/**
 * placeLayer for a new layer: a failed move is cosmetic (it stays where Photoshop put it) as long
 * as it landed in the list it was meant for; otherwise (it landed in a group) the error is thrown.
 */
async function placeLenient(doc, layer, where) {
  try {
    await placeLayer(doc, layer, where);
  } catch (e) {
    const want = where && where.above ? parentGroup(where.above) : null, got = parentGroup(layer);
    if ((want ? want.id : null) !== (got ? got.id : null)) throw e;
  }
}

/** Deletes a layer (a group with its contents). Must be called inside executeAsModal. */
async function deleteLayer(layer) {
  if (layer) await layer.delete();
}

/**
 * Writes `buffer` (same layout as the read) into a layer.
 * target: { layer } to replace an existing ChimeraFX layer, or { above, toTop } to create one.
 * Must be called inside executeAsModal. Returns the layer.
 */
async function writePixels(ctx, px, buffer, target, name) {
  const doc = findDocument(ctx.docId);
  if (!doc) throw new UserError('The document was closed while ChimeraFX was rendering.');
  let layer = target.layer || null;
  if (!layer) {
    layer = await doc.createPixelLayer({ name: name });
    await placeLenient(doc, layer, target.toTop ? { toTop: true } : (target.above ? { above: target.above } : null));
  } else if (name) {
    layer.name = name;
  }
  return putLayerPixels(ctx, px, buffer, layer);
}

/** Writes `buffer` (same layout as the read, canvas framing) into an existing pixel layer. */
async function putLayerPixels(ctx, px, buffer, layer) {
  const opts = {
    width: px.width,
    height: px.height,
    components: px.components,
    colorSpace: 'RGB',
    chunky: true
  };
  // Untagged documents (no embedded profile, common for web images) report an empty
  // profile. Photoshop rejects a colorProfile key that isn't a string, so leave it out
  // and let the pixels go back as they came.
  const profile = cleanProfile(px.colorProfile, px.componentSize);
  if (typeof profile === 'string' && profile) opts.colorProfile = profile;
  const imageData = await imaging.createImageDataFromBuffer(buffer, opts);
  try {
    const b = px.bounds || { left: 0, top: 0 };
    await imaging.putPixels({
      documentID: ctx.docId,
      layerID: layer.id,
      imageData,
      replace: true,
      targetBounds: { left: b.left || 0, top: b.top || 0 },
      commandName: 'ChimeraFX'
    });
  } finally {
    try { imageData.dispose(); } catch (e) { /* ignore */ }
  }
  return layer;
}

// -----------------------------------------------------------------------------
// Layer stack helpers. Lists are top to bottom, as in the Layers panel.
// -----------------------------------------------------------------------------

/** The group containing `layer`, or null at the top level (never the document itself). */
function parentGroup(layer) {
  let p = null;
  try { p = layer && layer.parent; } catch (e) { p = null; }
  return p && p.kind !== undefined && p.layers && p.layers.length !== undefined ? p : null;
}

/** The list `layer` sits in: its group's layers, or the document's top level. */
function siblingsOf(doc, layer) {
  const p = parentGroup(layer);
  return p ? p.layers : doc.layers;
}

/** The layer directly below `layer` in its own list, or null. */
function layerBelow(doc, layer) {
  if (!layer) return null;
  const list = siblingsOf(doc, layer);
  for (let i = 0; i < list.length; i++) if (list[i].id === layer.id) return list[i + 1] || null;
  return null;
}

function isClipped(layer) {
  try { return !!(layer && layer.isClippingMask); } catch (e) { return false; }
}

/** The base of the clipping group `layer` belongs to (the layer itself when it isn't clipped). */
function clipBaseOf(doc, layer) {
  let cur = layer;
  for (let guard = 0; cur && isClipped(cur) && guard < 1000; guard++) cur = layerBelow(doc, cur);
  return cur || null;
}

/**
 * How a ChimeraFX layer sitting directly above `below` should relate to its source layer.
 * A ChimeraFX layer clipped to its source gets the source's transparency, blend mode,
 * opacity and mask exactly once, so it is written opaque wherever the source has
 * pixels ({ clip, opaque }). When the source is itself clipped, the ChimeraFX layer joins
 * that group and keeps the source's alpha instead. The Background can't be a
 * clipping base, and is opaque anyway.
 */
function clipPlan(doc, source, below) {
  if (!source || !below || source.isBackgroundLayer) return { clip: false, opaque: false };
  const base = clipBaseOf(doc, below);
  if (!base) return { clip: false, opaque: false };
  if (!isClipped(source)) return base.id === source.id ? { clip: true, opaque: true } : { clip: false, opaque: false };
  const sourceBase = clipBaseOf(doc, source);
  return sourceBase && base.id === sourceBase.id ? { clip: true, opaque: false } : { clip: false, opaque: false };
}

/**
 * Layers drawn above `target`: the siblings above it in its own list and above each
 * enclosing group. Hiding these (plus the target) leaves exactly what is under it.
 */
function layersAbove(doc, target) {
  const out = [];
  let cur = target;
  for (let guard = 0; cur && guard < 100; guard++) {
    const list = siblingsOf(doc, cur);
    for (let i = 0; i < list.length && list[i].id !== cur.id; i++) out.push(list[i]);
    cur = parentGroup(cur);
  }
  return out;
}

// Pass blend modes (LS.blend.MODES) and Photoshop's BlendMode constants, which use the same
// names ('softLight' …).
const BLEND_CONSTANTS = {
  normal: 'NORMAL', multiply: 'MULTIPLY', screen: 'SCREEN', overlay: 'OVERLAY', softLight: 'SOFTLIGHT',
  luminosity: 'LUMINOSITY', color: 'COLOR'
};

/** Photoshop's blend mode for a pass blend mode; Normal for anything else. */
function blendModeFor(blend) {
  const key = Object.prototype.hasOwnProperty.call(BLEND_CONSTANTS, blend) ? blend : 'normal';
  const BM = constants.BlendMode || {};
  return BM[BLEND_CONSTANTS[key]] || key;
}

/**
 * The pass blend mode of a layer's Photoshop blend mode, or null for one passes don't have
 * (Hard Light, Pass Through …).
 */
function passBlendOf(mode) {
  const v = str(mode), flat = v.toLowerCase().replace(/[^a-z]/g, '');
  const BM = constants.BlendMode || {};
  for (const b of Object.keys(BLEND_CONSTANTS)) {
    if (flat === b.toLowerCase() || (BM[BLEND_CONSTANTS[b]] !== undefined && v === str(BM[BLEND_CONSTANTS[b]]))) return b;
  }
  return null;
}

/** "Hard Light" for 'hardLight' (Photoshop's constant): a blend mode's name for messages. */
function blendModeLabel(mode) {
  const v = str(mode).replace(/^.*\./, '');
  if (!v) return 'another blend mode';
  return v.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** Ids of every layer in the document, groups included. */
function allLayerIds(doc) {
  const ids = new Set();
  const walk = (layers) => {
    for (let i = 0; layers && i < layers.length; i++) {
      ids.add(layers[i].id);
      if (layers[i].layers && layers[i].layers.length) walk(layers[i].layers);
    }
  };
  walk(doc.layers);
  return ids;
}

// -----------------------------------------------------------------------------
// Look metadata. Looks are stored in the document's XMP (saved with the PSD) as
// a JSON map { "<layerId>": { look, source, mode, updated } } under our namespace. A look
// applied as separate layers is keyed by its bottom pass layer's id and names its layers in
// `layers` ({ passes: [{ id, layer }], original, top }; findLookEntry finds it from any of them).
// The namespace, prefix, property name and fallback marker are FROZEN (see XMP_NS):
// documents saved by any earlier version must keep re-editing.
// -----------------------------------------------------------------------------

function xmpModule() {
  try { return require('uxp').xmp; } catch (e) { return null; }
}

async function getDocumentXMP(docId) {
  const r = await action.batchPlay([{
    _obj: 'get',
    _target: [{ _property: 'XMPMetadataAsUTF8' }, { _ref: 'document', _id: docId }]
  }], {});
  return r && r[0] && typeof r[0].XMPMetadataAsUTF8 === 'string' ? r[0].XMPMetadataAsUTF8 : '';
}

async function setDocumentXMP(docId, xmpString) {
  const r = await action.batchPlay([{
    _obj: 'set',
    _target: [{ _property: 'XMPMetadataAsUTF8' }, { _ref: 'document', _id: docId }],
    to: { _obj: 'document', XMPMetadataAsUTF8: xmpString }
  }], {});
  if (r && r[0] && r[0]._obj === 'error') throw new Error(r[0].message || 'XMP write failed');
}

function readPropValue(prop) {
  if (prop === undefined || prop === null) return '';
  if (typeof prop === 'string') return prop;
  if (prop.value !== undefined) return String(prop.value);
  return String(prop);
}

/**
 * Returns the stored map: an empty object when the document has none, or null when
 * the metadata could not be read (so callers never overwrite records they couldn't
 * see). Works outside modal scope.
 */
async function readLookMap(docId) {
  try {
    const xmp = xmpModule();
    const raw = await getDocumentXMP(docId);
    if (!raw) return {};
    if (xmp && xmp.XMPMeta) {
      try { xmp.XMPMeta.registerNamespace(XMP_NS, XMP_PREFIX); } catch (e) { /* already registered */ }
      const meta = new xmp.XMPMeta(raw);
      const v = readPropValue(meta.getProperty(XMP_NS, 'looks'));
      if (v) return JSON.parse(v);
    }
    // Fallback: our own marker comment (see writeLookMap). FROZEN marker, see XMP_NS.
    const m = raw.match(/<!--GFXR:([A-Za-z0-9+/=]+)-->/);
    if (m) return JSON.parse(decodeURIComponent(escape(atob(m[1]))));
    return {};
  } catch (e) {
    console.warn('[ChimeraFX] could not read look metadata:', e);
    return null;
  }
}

const MAX_RECORDS = 64;

/**
 * Keeps the record map small without losing looks Undo could bring back: records of
 * layers that are gone are only dropped once there are more than MAX_RECORDS, oldest
 * first (layer ids are never reused, so a kept record can't attach to another layer).
 */
function pruneLookMap(doc, map) {
  const keys = Object.keys(map);
  if (keys.length <= MAX_RECORDS) return map;
  const ids = allLayerIds(doc);
  const missing = keys.filter((k) => !ids.has(Number(k)) && !ids.has(k))
    .sort((a, b) => String((map[a] && map[a].updated) || '').localeCompare(String((map[b] && map[b].updated) || '')));
  for (let i = 0; i < missing.length && Object.keys(map).length > MAX_RECORDS; i++) delete map[missing[i]];
  return map;
}

/** Stores the map in the document XMP. Must be called inside executeAsModal. */
async function writeLookMap(docId, map) {
  const json = JSON.stringify(map);
  const xmp = xmpModule();
  let raw = await getDocumentXMP(docId);
  let written = false;
  if (xmp && xmp.XMPMeta) {
    try {
      try { xmp.XMPMeta.registerNamespace(XMP_NS, XMP_PREFIX); } catch (e) { /* already registered */ }
      const meta = raw ? new xmp.XMPMeta(raw) : new xmp.XMPMeta();
      meta.setProperty(XMP_NS, 'looks', json);
      await setDocumentXMP(docId, meta.serialize());
      // Read back: some builds silently drop custom-namespace properties.
      const back = await readLookMap(docId);
      written = JSON.stringify(back) === json;
    } catch (e) {
      console.warn('[ChimeraFX] XMPMeta write failed, using fallback:', e);
    }
  }
  if (!written) {
    raw = await getDocumentXMP(docId);
    const payload = '<!--GFXR:' + btoa(unescape(encodeURIComponent(json))) + '-->';
    let next;
    if (/<!--GFXR:[A-Za-z0-9+/=]*-->/.test(raw)) next = raw.replace(/<!--GFXR:[A-Za-z0-9+/=]*-->/, payload);
    else if (raw.indexOf('</x:xmpmeta>') >= 0) next = raw.replace('</x:xmpmeta>', payload + '</x:xmpmeta>');
    else next = (raw || '<x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta>').replace('</x:xmpmeta>', payload + '</x:xmpmeta>');
    await setDocumentXMP(docId, next);
  }
}

/**
 * The record `layerId` belongs to in `map`: { key, record } for the layer a one-layer look was
 * written into, or for any layer of a look applied as separate layers (record.layers: its pass
 * layers, the bottom one being the key, its Original and its Top layer). null for anything else.
 */
function findLookEntry(map, layerId) {
  if (!map || layerId === null || layerId === undefined) return null;
  const direct = map[String(layerId)];
  if (direct) return { key: String(layerId), record: direct };
  const id = Number(layerId);
  for (const key of Object.keys(map)) {
    const L = map[key] && map[key].layers;
    if (!L || typeof L !== 'object') continue;
    const is = (v) => v !== null && v !== undefined && Number(v) === id;
    if (is(L.top) || is(L.original) ||
      (Array.isArray(L.passes) && L.passes.some((e) => e && Number(e.layer) === id))) {
      return { key, record: map[key] };
    }
  }
  return null;
}

/** Is `layerId` a ChimeraFX layer (or a layer of one) in `docId`? { key, record } or null. */
async function lookEntryFor(docId, layerId) {
  if (layerId === null || layerId === undefined) return null;
  return findLookEntry(await readLookMap(docId), layerId);
}

/** Is `layerId` a ChimeraFX layer (or a layer of one) in `docId`? Returns its record or null. */
async function lookRecordFor(docId, layerId) {
  const entry = await lookEntryFor(docId, layerId);
  return entry ? entry.record : null;
}

module.exports = {
  UserError,
  PROXY_EDGE,
  XMP_NS,
  XMP_PREFIX,
  LAYER_PREFIX,
  TOP_LAYER_PREFIX,
  ORIGINAL_LAYER_PREFIX,
  LEGACY_LAYER_PREFIXES,
  isAutoLayerName,
  describeContext,
  contextFor,
  activeDocumentOrThrow,
  activeLayerOf,
  safeTargetSize,
  scaledTargetSize,
  frameToCanvas,
  alphaMax,
  layerBelow,
  siblingsOf,
  parentGroup,
  indexOfLayer: indexIn,
  isClipped,
  clipBaseOf,
  clipPlan,
  layersAbove,
  blendModeFor,
  passBlendOf,
  blendModeLabel,
  pruneLookMap,
  readPixels,
  toRGBA8,
  placeLayer,
  createLayer,
  deleteLayer,
  writePixels,
  putLayerPixels,
  readLookMap,
  writeLookMap,
  findLookEntry,
  lookEntryFor,
  lookRecordFor,
  findDocument,
  findLayer,
  isPixelLayer,
  bitDepthOf
};
