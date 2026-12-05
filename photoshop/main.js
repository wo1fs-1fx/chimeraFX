/*
 * ChimeraFX for Photoshop — plugin entry point.
 *
 * Panel + menu commands. "Open ChimeraFX Studio" reads a preview proxy of the active
 * layer (or the visible composite), opens the Studio window, and on Apply renders
 * the look at full resolution with the same engine (dist/chimerafx-engine.js) into a
 * new layer "ChimeraFX · <look>" whose opacity is the look strength. Every pass of the
 * look is composited inside that one render; a look with tools in Top and a strength
 * below 100% bakes its strength instead (layer at 100%). With "Passes as separate layers"
 * each pass gets a layer of its own (its opacity and blend mode), clipped to the source like
 * the one layer, with the strength as an Original layer above them and Top a layer on top
 * (writeLayered). The look is stored in the document (record v 2) so "Re-edit Look" can reopen
 * it later.
 */
'use strict';

const { entrypoints } = require('uxp');
const ps = require('photoshop');
const { app, core, action } = ps;

const LS = require('./chimerafx-engine.js');
const psio = require('./lib/psio.js');
const store = require('./lib/store.js');
const { StudioSession } = require('./lib/studio.js');

// FROZEN — persisted since 0.1.0, do not rename: keys in the plugin's store
// (lib/store.js) that hold the user's settings, recent looks and last look. A renamed
// key reads back as "nothing saved" and the next write drops the old data for good.
const KEYS = Object.freeze({
  pluginSettings: 'gfxr.pluginSettings',
  recentLooks: 'gfxr.recentLooks',
  lastLook: 'gfxr.lastLook'
});

const state = {
  busy: false,
  // passLayers: "Passes as separate layers" (one layer per pass; writeLayered).
  settings: { sourceMode: 'auto', strengthMode: 'opacity', passLayers: false },
  recent: []
};

function log() {
  const args = ['[ChimeraFX]'].concat(Array.prototype.slice.call(arguments));
  console.log.apply(console, args);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (id) => document.getElementById(id);

// -----------------------------------------------------------------------------
// Status + errors
// -----------------------------------------------------------------------------
function setStatus(text, kind) {
  const el = $('status');
  if (el) { el.textContent = text || ''; el.className = 'status' + (kind ? ' ' + kind : ''); }
  if (text) log(text);
}

function report(e, fromMenu) {
  const msg = (e && e.message) ? e.message : String(e);
  if (e && e.cancelled) { setStatus('Cancelled.'); return; }
  if (!(e && e.userFacing)) {
    console.error('[ChimeraFX]', e);
    // Photoshop's UXP log shows only the message: keep where it came from.
    if (e && e.stack) log(String(e.stack));
  }
  setStatus(msg, 'error');
  if (fromMenu || !(e && e.userFacing)) {
    try { app.showAlert('ChimeraFX: ' + msg); } catch (e2) { /* ignore */ }
  }
}

// -----------------------------------------------------------------------------
// Settings & recent looks
// -----------------------------------------------------------------------------
async function loadSettings() {
  const s = await store.get(KEYS.pluginSettings);
  if (s && typeof s === 'object') Object.assign(state.settings, s);
  const r = await store.get(KEYS.recentLooks);
  state.recent = Array.isArray(r) ? r : [];
  const damaged = store.takeDamagedNotice();
  if (damaged) {
    state.notice = 'ChimeraFX’s saved settings and My Looks could not be read (the file was damaged). ' +
      'A copy was kept as ' + damaged + ' in the plugin’s data folder.';
    log(state.notice);
  }
}

async function saveSettings() {
  try { await store.set(KEYS.pluginSettings, state.settings); } catch (e) { log('could not save settings', e); }
}

/** Remembers `look` for Apply Last Look and the recent list. Never fails the caller. */
async function rememberLook(look) {
  const key = (l) => LS.util.stableStringify({ n: l.name, f: LS.look.fingerprint(l) });
  const k = key(look);
  state.recent = [look].concat(state.recent.filter((l) => key(l) !== k)).slice(0, 6);
  try {
    await store.set(KEYS.lastLook, look);
    await store.set(KEYS.recentLooks, state.recent);
  } catch (e) {
    log('could not remember the look', e);
  }
}

// -----------------------------------------------------------------------------
// Core flows
// -----------------------------------------------------------------------------

function cancelledError() { const e = new Error('Cancelled.'); e.cancelled = true; return e; }

/** Where the source has any pixels, from a straight alpha plane (captured before tools change alpha). */
function coverageMask(alpha) {
  const m = new Uint8Array(alpha.length);
  for (let i = 0; i < alpha.length; i++) m[i] = alpha[i] > 0 ? 1 : 0;
  return m;
}

/** Makes an interleaved RGBA buffer opaque wherever `mask` is set and transparent elsewhere. */
function applyCoverage(buf, mask, max) {
  for (let i = 0, p = 3; i < mask.length; i++, p += 4) buf[p] = mask[i] ? max : 0;
}

/**
 * True if rendering `look` needs the source pixels again after its bottom pass started: a
 * pass above it that starts from the original, or the strength blend before active Top tools.
 */
function readsOriginalAgain(look) {
  const K = LS.look;
  if (!K.isSimple(look) && K.effectivePasses(look).slice(1).some((p) => K.passSource(p) !== 'previous')) return true;
  return K.hasActiveTop(look) && look.strength < 1;
}

/**
 * For looks made from "all visible layers" under an existing ChimeraFX layer (ctx.anchorId):
 * hides that layer and everything drawn above it, so the composite is exactly what lies
 * under it. Returns a function that shows them again.
 */
function hideAnchorAndAbove(doc, ctx) {
  if (ctx.mode !== 'merged' || ctx.anchorId === null || ctx.anchorId === undefined) return () => {};
  const anchor = psio.findLayer(doc, ctx.anchorId);
  if (!anchor) return () => {};
  const hidden = [];
  for (const l of [anchor].concat(psio.layersAbove(doc, anchor))) {
    try { if (l.visible) { l.visible = false; hidden.push(l); } } catch (e) { /* locked or gone */ }
  }
  return () => { for (const l of hidden) { try { l.visible = true; } catch (e) { /* ignore */ } } };
}

/** Reads the preview proxy inside a modal scope; temporary hiding leaves no history step. */
async function readProxy(ctx) {
  let proxy = null;
  await core.executeAsModal(async (ectx) => {
    const doc = psio.findDocument(ctx.docId);
    if (!doc) throw new psio.UserError('The document was closed.');
    let suspension = null;
    if (ctx.mode === 'merged' && ctx.anchorId !== null && ctx.anchorId !== undefined) {
      try { suspension = await ectx.hostControl.suspendHistory({ documentID: ctx.docId, name: 'ChimeraFX: Preparing preview' }); } catch (e) { suspension = null; }
    }
    const restore = hideAnchorAndAbove(doc, ctx);
    try {
      const px = await psio.readPixels(ctx, { proxy: true });
      proxy = { width: px.width, height: px.height, rgba: psio.toRGBA8(px) };
    } finally {
      restore();
      if (suspension) { try { await ectx.hostControl.resumeHistory(suspension, false); } catch (e) { /* ignore */ } }
    }
  }, { commandName: 'ChimeraFX: Preparing preview' });
  return proxy;
}

/**
 * The layers a look record made, as they are in the document now (key: the record's key):
 *  - one layer: { layered: false, layer, bottom: layer, topmost: layer };
 *  - passes as separate layers: { layered: true, passLayers: Map(pass id -> its layer, while it
 *    is still a pixel layer), original: the Original layer (the strength) or null, top: the Top
 *    layer or null, all: every one of them, bottom / topmost: the lowest / highest of them in
 *    their list }.
 * null when none of them is left.
 */
function lookUnit(doc, key, record) {
  const L = record && record.layers;
  if (!L || typeof L !== 'object') {
    const layer = psio.findLayer(doc, Number(key));
    return layer ? { layered: false, key: String(key), layer, bottom: layer, topmost: layer } : null;
  }
  const pick = (id) => {
    const l = id !== null && id !== undefined ? psio.findLayer(doc, Number(id)) : null;
    return l && psio.isPixelLayer(l) ? l : null;
  };
  const passLayers = new Map();
  for (const e of Array.isArray(L.passes) ? L.passes : []) {
    const l = e ? pick(e.layer) : null;
    if (l && !passLayers.has(e.id)) passLayers.set(e.id, l);
  }
  const original = pick(L.original), top = pick(L.top);
  const all = Array.from(passLayers.values()).concat(original ? [original] : [], top ? [top] : []);
  if (!all.length) return null;
  // Lowest and highest in the list they share (index 0 is the top of the list).
  const list = psio.siblingsOf(doc, all[0]);
  const ranked = all.map((l) => ({ l, at: psio.indexOfLayer(list, l) })).filter((x) => x.at >= 0).sort((a, b) => b.at - a.at);
  return { layered: true, key: String(key), passLayers, original, top, all, bottom: ranked[0].l, topmost: ranked[ranked.length - 1].l };
}

/**
 * Re-edit of a look applied as separate layers starts from what the Layers panel shows: the
 * Original layer's opacity is 100% minus the strength (no Original layer, or a hidden one:
 * 100%), each pass layer's name, opacity, blend mode and eye are its pass's, and the pass
 * layers' order is the order of their passes. A pass whose layer is gone is turned off (Apply
 * makes it a hidden layer again). A blend mode passes don't have keeps the stored one (a note
 * says so). `look` is a normalized copy; returns { look, notes }.
 */
function lookFromLayers(doc, look, record, unit) {
  const notes = [];
  const orig = unit.original;
  const op = orig && orig.visible !== false ? Number(orig.opacity) : 0;
  look.strength = op >= 0 && op <= 100 ? Math.round(100 - op) / 100 : 1;
  const listed = new Set((record.layers.passes || []).filter(Boolean).map((e) => e.id));
  const list = psio.siblingsOf(doc, unit.bottom);
  const slots = [], movers = [];
  look.passes.forEach((p, i) => {
    if (!listed.has(p.id)) return; // it had no layer (no active tool): as stored
    const layer = unit.passLayers.get(p.id);
    if (!layer) { p.enabled = false; return; }
    const name = String(layer.name === undefined || layer.name === null ? '' : layer.name).trim();
    if (name) p.name = name;
    const o = Number(layer.opacity);
    if (o >= 0 && o <= 100) p.opacity = Math.round(o) / 100;
    const blend = psio.passBlendOf(layer.blendMode);
    if (blend) p.blend = blend;
    else {
      notes.push('In Photoshop “' + p.name + '” uses ' + psio.blendModeLabel(layer.blendMode) + ', which passes don’t have: it keeps ' +
        (LS.blend.LABELS[p.blend] || p.blend) + ' here, and Apply sets the layer back to it.');
    }
    p.enabled = layer.visible !== false;
    slots.push(i);
    movers.push({ pass: p, at: psio.indexOfLayer(list, layer) });
  });
  movers.sort((a, b) => b.at - a.at); // bottom layer first
  slots.forEach((i, k) => { look.passes[i] = movers[k].pass; });
  return { look, notes };
}

/**
 * What a ChimeraFX layer's look was made from: its source layer, or, for looks made from
 * all visible layers, everything under the layer it was read under (the ChimeraFX layer
 * itself, or for a look stacked on another one, that one: record.underLayerId).
 * When a layer-mode source is gone, empty or no longer a pixel layer this throws a
 * UserError naming it (or returns null if `lenient`).
 */
function contextForRecord(doc, record, lookLayer, lenient) {
  if (record.mode === 'layer') {
    const src = psio.findLayer(doc, record.sourceLayerId);
    const was = record.sourceLayerName ? '“' + record.sourceLayerName + '”' : 'the layer it was made from';
    if (src && psio.isPixelLayer(src)) {
      try {
        return psio.contextFor(doc, src);
      } catch (e) {
        if (lenient) return null;
        if (e && e.userFacing) {
          throw new psio.UserError('ChimeraFX can’t re-edit this look: ' + was + ' is empty or outside the canvas. ' +
            'Paint on it or move it back, then try again.');
        }
        throw e;
      }
    }
    if (lenient) return null;
    throw new psio.UserError('ChimeraFX can’t re-edit this look: ' + was + ' was deleted, merged, or is no longer a pixel layer. ' +
      'Select a pixel layer and open ChimeraFX Studio to make a new look.');
  }
  const ctx = psio.contextFor(doc, null);
  const under = record.underLayerId !== undefined && record.underLayerId !== null ? psio.findLayer(doc, record.underLayerId) : null;
  const anchor = under || lookLayer;
  if (anchor) {
    ctx.anchorId = anchor.id;
    ctx.layerName = 'Layers under “' + String(anchor.name || 'ChimeraFX') + '”';
  }
  return ctx;
}

/**
 * Where a new or re-edited ChimeraFX layer goes and how it relates to its source: the one
 * rule both the Studio preview (clipToSource) and applyLook use.
 */
function layerPlan(doc, ctx, targetLayer) {
  const source = ctx.mode === 'layer' ? psio.findLayer(doc, ctx.layerId) : null;
  const stackOn = ctx.stackOn !== undefined && ctx.stackOn !== null ? psio.findLayer(doc, ctx.stackOn) : null;
  const below = targetLayer ? psio.layerBelow(doc, targetLayer) : (stackOn || source);
  const clip = ctx.mode === 'layer' ? psio.clipPlan(doc, source, below) : { clip: false, opaque: false };
  return { source, stackOn, below, clip };
}

/**
 * What a new look applies to. A selected ChimeraFX layer stands for its source: the new look
 * starts from the same original pixels (not the already graded ones) and lands directly
 * above the ChimeraFX layer (above the whole look, for a look applied as separate layers,
 * whichever of its layers is selected). ctx.activeIsLookLayer tells the panel whether
 * Re-edit applies.
 */
async function resolveContext(preferMerged) {
  const doc = psio.activeDocumentOrThrow();
  const active = psio.activeLayerOf(doc);
  const entry = active ? await psio.lookEntryFor(doc.id, active.id) : null;
  let ctx = null;
  if (entry && !preferMerged) {
    const unit = lookUnit(doc, entry.key, entry.record) || { bottom: active, topmost: active };
    ctx = contextForRecord(doc, entry.record, unit.bottom, true);
    if (ctx) ctx.stackOn = unit.topmost.id;
  }
  if (!ctx) ctx = psio.describeContext(preferMerged);
  ctx.activeIsLookLayer = !!entry;
  return ctx;
}

function describeSource(ctx) {
  if (ctx.mode === 'layer') return '“' + ctx.layerName + '”';
  return ctx.anchorId !== null && ctx.anchorId !== undefined ? 'the layers under the ChimeraFX layer' : 'visible layers';
}

async function openStudio(opts) {
  opts = opts || {};
  if (state.busy) return;
  state.busy = true;
  refreshPanel();
  try {
    let ctx, record = null, targetLayer = null, recordKey = null, look = null, notice = '';
    if (opts.reedit) {
      const doc = psio.activeDocumentOrThrow();
      const active = psio.activeLayerOf(doc);
      const entry = active ? await psio.lookEntryFor(doc.id, active.id) : null;
      if (!entry) throw new psio.UserError('Select a layer created by ChimeraFX to re-edit its look.');
      record = entry.record;
      recordKey = entry.key;
      const unit = lookUnit(doc, entry.key, record);
      if (!unit) throw new psio.UserError('Select a layer created by ChimeraFX to re-edit its look.');
      // A look applied as separate layers is re-edited from whichever of its layers is selected;
      // its lowest layer says where it sits.
      targetLayer = unit.layered ? unit.bottom : unit.layer;
      ctx = contextForRecord(doc, record, unit.bottom, false);
      look = JSON.parse(JSON.stringify(record.look));
      if (unit.layered) {
        const back = lookFromLayers(doc, LS.look.normalize(look).look, record, unit);
        look = back.look;
        notice = back.notes.join(' ');
        if (notice) log(notice);
      } else if ((record.strengthMode || 'opacity') !== 'bake') {
        // The layer's opacity is the look's strength: start from what is set in the Layers panel.
        const op = Number(targetLayer.opacity);
        if (op >= 0 && op <= 100) look.strength = Math.round(op) / 100;
      }
    } else {
      ctx = await resolveContext(state.settings.sourceMode === 'merged');
    }

    setStatus('Reading ' + describeSource(ctx) + '…');
    const proxy = await readProxy(ctx);
    // Preview exactly what applyLook will do: only a clipped, opaque-written layer
    // takes its source's transparency.
    let clipToSource = false;
    try {
      const doc = psio.findDocument(ctx.docId);
      const plan = doc ? layerPlan(doc, ctx, targetLayer).clip : null;
      clipToSource = !!(plan && plan.clip && plan.opaque);
    } catch (e) { log('could not work out the layer plan', e); }

    const session = new StudioSession({
      info: {
        docName: ctx.docName,
        layerName: ctx.layerName,
        width: ctx.width,
        height: ctx.height,
        bitDepth: ctx.bitDepth,
        mode: ctx.mode,
        profile: ctx.profile,
        reedit: !!opts.reedit,
        // The result will be clipped to its source layer: preview it that way.
        clipToSource,
        // Re-edit of a look applied as separate layers: what the Layers panel holds that the
        // look can't (the Studio shows it once).
        notice
      },
      look,
      settings: {
        strengthMode: state.settings.strengthMode,
        // A new look: the panel's option. A re-edit: how that look was applied.
        passLayers: opts.reedit ? !!(record && record.layers) : !!state.settings.passLayers,
        engineVersion: LS.VERSION,
        lastLook: await store.get(KEYS.lastLook)
      },
      proxy,
      store,
      log
    });
    setStatus('ChimeraFX Studio is open…');
    const outcome = await session.open();
    if (outcome.action !== 'apply' || !outcome.look) { setStatus('Closed without changes.'); return; }

    // A new look's "Passes as separate layers" becomes the panel's option (a re-edit's doesn't:
    // it says how that one look is applied).
    const options = outcome.options || {};
    if (!opts.reedit && typeof options.passLayers === 'boolean' && options.passLayers !== !!state.settings.passLayers) {
      state.settings.passLayers = options.passLayers;
      saveSettings();
      syncPanelOptions();
    }

    // Let the dialog finish closing before touching the document.
    await sleep(80);
    await applyLook(ctx, outcome.look, options, targetLayer, record, recordKey);
  } catch (e) {
    report(e, opts.fromMenu);
  } finally {
    state.busy = false;
    refreshPanel();
  }
}

/**
 * Renders `lookInput` at full resolution and writes it into the document, as one history step
 * "ChimeraFX: <look>": as one layer (writeSingle), or with options.passLayers as one layer per
 * pass (writeLayered; not in 32-bit documents). For a re-edit `targetLayer` is the look's layer
 * (its lowest layer, for a look applied as separate layers), `prevRecord` its record and
 * `prevKey` the record's key (default: targetLayer's id): the result replaces what that look made.
 */
async function applyLook(ctx, lookInput, options, targetLayer, prevRecord, prevKey) {
  const parsed = LS.look.normalize(lookInput);
  const look = parsed.look;
  if (parsed.warnings.length) log('look warnings:', parsed.warnings.join('; '));
  options = options || {};
  const strengthMode = options.strengthMode || state.settings.strengthMode || 'opacity';
  // Without an answer from the Studio, a re-edit keeps how the look was applied.
  const wantLayers = options.passLayers === undefined ? !!(prevRecord && prevRecord.layers) : !!options.passLayers;
  // Photoshop blends 32-bit layers in linear light (and has no Screen, Overlay or Soft Light
  // there): only one layer matches the Studio in a 32-bit document. A look without a pass that
  // has a tool is one layer too: its Top layer would be the whole look anyway.
  const is32 = Number(ctx.bitDepth) === 32;
  const noPasses = LS.look.layerPasses(look).length === 0;
  const layered = wantLayers && !is32 && !noPasses;
  const t0 = Date.now();
  setStatus('Rendering “' + look.name + '”…');
  let outcome = null;

  await core.executeAsModal(async (ectx) => {
    const doc = psio.findDocument(ctx.docId);
    if (!doc) throw new psio.UserError('The document was closed.');
    const progress = (value, label) => {
      try { ectx.reportProgress({ value: Math.max(0, Math.min(1, value)), commandName: 'ChimeraFX: ' + label }); } catch (e) { /* ignore */ }
    };
    // What the result replaces when re-editing: the layers that look made.
    const old = targetLayer ? lookUnit(doc, prevKey === undefined || prevKey === null ? String(targetLayer.id) : String(prevKey), prevRecord) : null;
    if (targetLayer && !old) throw new psio.UserError('The ChimeraFX layer was deleted while ChimeraFX Studio was open.');
    const suspension = await ectx.hostControl.suspendHistory({ documentID: ctx.docId, name: 'ChimeraFX: ' + look.name });
    let metadataSaved = true;
    try {
      progress(0.02, 'Reading pixels');
      let px;
      const restore = hideAnchorAndAbove(doc, ctx);
      try { px = await psio.readPixels(ctx, {}); } finally { restore(); }

      // Where the result goes, and whether it is clipped to its source layer.
      const { source, stackOn, clip: plan } = layerPlan(doc, ctx, targetLayer);
      // A source that is itself clipped can't also be a clipping base: the look then covers
      // it in Normal mode, without its own blend mode, opacity or mask.
      const notes = [];
      if (plan.clip && !plan.opaque && source) {
        notes.push('“' + String(source.name || 'The layer') + '” is clipped to another layer, so its own blend mode, opacity and mask don’t apply to the look.');
      }
      if (wantLayers && is32) {
        notes.push('Passes can’t be separate layers in a 32-bit document (Photoshop blends 32-bit layers in linear light), so the look is one layer.');
      } else if (wantLayers && noPasses) {
        notes.push('The look has no pass with a tool, so it is one layer.');
      }

      const depth = px.componentSize;
      const src = LS.image.fromInterleaved(px.data, px.width, px.height, {
        components: px.components, bitDepth: depth, linear: depth === 32
      });
      // Clipped to its source, a layer must cover every pixel the source has, once.
      const coverage = plan.opaque && src.alpha ? coverageMask(src.alpha) : null;
      const env = { doc, ctx, px, src, look, plan, source, stackOn, old, prevRecord, strengthMode, notes, progress, ectx, coverage };
      const res = layered ? await writeLayered(env) : await writeSingle(env);

      progress(0.97, 'Saving look');
      const map = await psio.readLookMap(ctx.docId);
      if (map) {
        psio.pruneLookMap(doc, map);
        const key = res.key;
        // A look stacked on another "all visible layers" ChimeraFX layer was read under that
        // layer: remember it, so re-editing reads the same pixels.
        const anchored = ctx.anchorId !== undefined && ctx.anchorId !== null && ctx.anchorId !== key.id && !(old && ctx.anchorId === old.bottom.id);
        // Records of the layers this result replaced (a look applied the other way) go.
        for (const k of res.dropKeys) if (k !== String(key.id)) delete map[k];
        // v 2: the look is a version 2 look (passes + Top). Version 1 records keep re-editing:
        // the Studio and applyLook normalize whatever look a record holds.
        const record = {
          v: 2,
          look,
          mode: ctx.mode,
          sourceLayerId: ctx.layerId,
          sourceLayerName: source ? String(source.name || '') : '',
          underLayerId: ctx.mode === 'merged' && anchored ? ctx.anchorId : null,
          // 'bake' when the strength is in the pixels (also forced by tools in Top), so
          // Re-edit starts from the stored strength instead of the layer's opacity.
          strengthMode: res.strengthMode
        };
        // Passes as separate layers: the record is keyed by the bottom pass layer and names every layer.
        if (res.layers) record.layers = res.layers;
        record.updated = new Date().toISOString();
        record.engine = LS.VERSION;
        map[String(key.id)] = record;
        await psio.writeLookMap(ctx.docId, map);
      } else {
        // Unreadable metadata: don't overwrite records we couldn't see.
        metadataSaved = false;
        log('look metadata unreadable; the new layer is not re-editable');
      }
      const pickLayer = res.select || res.key;
      try { doc.activeLayers = [pickLayer]; } catch (e) { try { pickLayer.selected = true; } catch (e2) { /* ignore */ } }

      await ectx.hostControl.resumeHistory(suspension, true);
      outcome = { res, notes, metadataSaved };
    } catch (e) {
      try { await ectx.hostControl.resumeHistory(suspension, false); } catch (e2) { /* ignore */ }
      throw e;
    }
  }, { commandName: 'ChimeraFX: Applying “' + look.name + '”' });

  await rememberLook(look);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const res = outcome.res;
  let done = 'Applied “' + look.name + '” in ' + secs + ' s';
  if (res.layers) {
    const n = res.layers.passes.length;
    done += ' as ' + n + (n === 1 ? ' pass layer' : ' pass layers') +
      (res.layers.original !== null ? ', the original at ' + Math.round((1 - look.strength) * 100) + '% above them for the ' + Math.round(look.strength * 100) + '% strength' : '') +
      (res.layers.top !== null ? ' and a Top layer' : '') + '.';
    if (res.layers.top !== null) outcome.notes.push('The Top layer shows the passes as they are now: after changing them in the Layers panel, Re-edit Look redraws it.');
  } else {
    done += '.';
  }
  applyLook.lastNote = outcome.notes.join(' ');
  applyLook.lastMetadataSaved = outcome.metadataSaved;
  if (outcome.metadataSaved === false) {
    setStatus(done.replace(/\.$/, '') + ', but the document’s metadata could not be read, so this look can’t be re-edited.', 'error');
  } else if (applyLook.lastNote) {
    setStatus(done + ' ' + applyLook.lastNote);
  } else {
    setStatus(done, 'ok');
  }
}

/**
 * One layer (the default): every effective pass, then Top, then Strength, in one render.
 * Strength becomes the layer's opacity, or is baked into the pixels in bake mode — and always
 * when tools in Top sit above a strength below 100%, which one layer's opacity can't express.
 * A re-edited one-layer look is rendered into the same layer; a look that was applied as
 * separate layers gets a new layer where its top layer was, and its layers go (layers of the
 * user's own between them stay).
 * Returns { key: the layer, strengthMode, layers: null, dropKeys }.
 */
async function writeSingle(env) {
  const { doc, ctx, px, src, look, plan, source, stackOn, old, prevRecord, strengthMode, notes, progress, ectx, coverage } = env;
  const depth = px.componentSize;
  // Passes are composited inside the render; Strength fades the whole stack. Without
  // tools in Top it stays the layer opacity (or is baked at encode time in bake mode).
  // Tools in Top sit above the faded look at 100%, which one layer's opacity can't
  // express: such a look renders its strength in (the flatten step before Top) and
  // the layer stays at 100% — bake mode, whatever the setting.
  const s = look.strength;
  const topActive = LS.look.hasActiveTop(look);
  const mode = topActive && s < 1 ? 'bake' : strengthMode;
  const bakeAtEncode = !topActive && mode === 'bake' && s < 1;
  if (topActive && s < 1 && strengthMode !== 'bake') {
    notes.push('Its strength (' + Math.round(s * 100) + '%) is baked into the pixels because tools in Top sit above it.');
  }
  // Passes that start from the original and the strength blend before Top re-decode the
  // source pixels: keep them for the render (less memory than the float copy the engine
  // would make otherwise), and for the encode in bake mode.
  const rereads = readsOriginalAgain(look);
  let original = bakeAtEncode || rereads ? px.data : null;
  px.data = null; // release the source buffer early when we don't need it

  const out = await LS.renderAsync(src, look, {
    quality: 'final',
    inPlace: true,
    hdr: depth === 32,
    original: rereads ? { data: original, components: px.components, bitDepth: depth, linear: depth === 32 } : null,
    onProgress: (f, label) => progress(0.05 + 0.85 * f, label),
    isCancelled: () => ectx.isCancelled
  });
  if (ectx.isCancelled) throw cancelledError();
  if (!bakeAtEncode) original = null; // the render was its last reader: free it before encoding

  progress(0.92, 'Writing layer');
  // LS.look.encodeStrength: 1 with active Top tools (the render already blended).
  const buffer = LS.image.toInterleaved(out, {
    components: px.components,
    bitDepth: depth,
    linear: depth === 32,
    original: bakeAtEncode ? original : null,
    strength: bakeAtEncode ? s : 1
  });
  if (coverage && px.components === 4) applyCoverage(buffer, coverage, psio.alphaMax(depth));

  const name = psio.LAYER_PREFIX + (look.name || 'Look');
  const fromLayers = !!(old && old.layered);
  // Re-edit keeps a name the user gave the layer. A name the plugin gave it, with the current
  // or a legacy prefix (psio.isAutoLayerName), follows the look's name.
  const handName = old && !fromLayers && !psio.isAutoLayerName(old.layer.name) ? String(old.layer.name) : null;
  let layer;
  if (old && !fromLayers) {
    layer = await psio.writePixels(ctx, px, buffer, { layer: old.layer }, handName ? null : name);
  } else if (fromLayers) {
    layer = await psio.createLayer(doc, name, { above: old.topmost });
    await psio.putLayerPixels(ctx, px, buffer, layer);
  } else {
    let placement;
    if (stackOn) placement = { above: stackOn };
    else if (ctx.mode === 'merged') placement = { toTop: true };
    else placement = { above: source };
    layer = await psio.writePixels(ctx, px, buffer, placement, name);
  }
  if (mode === 'opacity') {
    layer.opacity = Math.round(s * 100);
  } else if (!old || fromLayers || (prevRecord && (prevRecord.strengthMode || 'opacity') !== 'bake')) {
    // Baked: the strength is in the pixels now. A layer whose opacity used to carry
    // the strength goes back to 100%, or the strength would apply twice.
    layer.opacity = 100;
  }
  if (plan.clip && !psio.isClipped(layer)) {
    try { layer.isClippingMask = true; } catch (e) { log('could not clip the ChimeraFX layer to its source', e); }
  }
  if (fromLayers) {
    for (const l of old.all) await psio.deleteLayer(l);
  }
  return { key: layer, strengthMode: mode, layers: null, dropKeys: fromLayers && old.key ? [old.key] : [] };
}

/**
 * "Passes as separate layers": one layer per pass with an active tool (LS.look.layerPasses),
 * stacked bottom to top above the source and clipped to it like a one-layer look (Photoshop
 * can't clip a layer group, so there is none), each named after its pass, with its opacity,
 * blend mode and eye, holding what that pass lays down (LS.renderLayersAsync). Above them:
 *  - below 100% strength, "Original · <look>": the source's own pixels at 100% − strength,
 *    which fades every pass together toward the original exactly as Strength does (in any
 *    strength mode: no layer bakes it);
 *  - when Top has active tools, "Top · <look>" at 100%.
 * Re-editing a look applied this way reuses the layers it made (they keep their masks and
 * styles), adds layers for new passes, deletes those of passes that are gone (and the Original
 * and Top layers when they are no longer needed), and puts them in order, moving one only when
 * it is out of order, so a layer of the user's own between them stays where it is. A one-layer
 * look becomes such a stack where its layer was.
 * Returns { key: the bottom pass layer (the record's key), select: the top of the stack,
 * strengthMode: 'opacity', layers: { passes: [{ id, layer }] (bottom to top), original, top },
 * dropKeys }.
 */
async function writeLayered(env) {
  const { doc, ctx, px, src, look, plan, source, stackOn, old, prevRecord, progress, ectx, coverage } = env;
  const depth = px.componentSize, amax = psio.alphaMax(depth);
  const reuse = old && old.layered ? old : null;
  const replaced = old && !old.layered ? old.layer : null;
  const lookName = look.name || 'Look';
  const oldName = reuse && prevRecord && prevRecord.look ? (prevRecord.look.name || 'Look') : null;
  const s = look.strength;

  // Where the stack starts: on the layer under the look it replaces, else on the source (or the
  // look it is stacked on); "all visible layers" looks go to the top of the document.
  let ground = null;
  if (reuse) ground = psio.layerBelow(doc, reuse.bottom);
  else if (replaced) ground = replaced;
  else if (stackOn) ground = stackOn;
  else if (ctx.mode !== 'merged') ground = source;
  const startAt = ground ? { above: ground } : (reuse ? { below: reuse.bottom } : { toTop: true });

  // Puts `layer` above `prev` (directly above when it is new or out of order; a layer of the
  // user's own between them stays) and clips it to the source like a one-layer look.
  const position = async (layer, prev, fresh) => {
    if (!prev) {
      if (fresh || !reuse) await psio.placeLayer(doc, layer, startAt);
    } else {
      const list = psio.siblingsOf(doc, prev), at = psio.indexOfLayer(list, layer), below = psio.indexOfLayer(list, prev);
      if (fresh || at < 0 || at > below) await psio.placeLayer(doc, layer, { above: prev });
    }
    if (plan.clip && !psio.isClipped(layer)) {
      try { layer.isClippingMask = true; } catch (e) { log('could not clip a ChimeraFX layer to its source', e); }
    }
  };
  // A layer the plugin named keeps following the look; a name the user gave it stays.
  const rename = (layer, prefix) => {
    if (oldName !== null && layer.name === prefix + oldName && oldName !== lookName) layer.name = prefix + lookName;
  };

  const keep = reuse ? new Map(reuse.passLayers) : new Map(); // pass layers not (yet) used again
  const made = [];
  let last = null, original = null, top = null, originalDone = false;
  const sourcePixels = { data: px.data, components: px.components, bitDepth: depth, linear: false };
  px.data = null;

  // The strength: the source's own pixels at 100% − strength above the passes (none at 100%).
  const writeOriginal = async () => {
    originalDone = true;
    if (!(s < 1)) return;
    original = reuse && reuse.original ? reuse.original : null;
    const fresh = !original;
    if (fresh) original = await psio.createLayer(doc, psio.ORIGINAL_LAYER_PREFIX + lookName, { above: last });
    else rename(original, psio.ORIGINAL_LAYER_PREFIX);
    await position(original, last, fresh);
    const buffer = sourcePixels.data.slice();
    if (coverage && px.components === 4) applyCoverage(buffer, coverage, amax);
    await psio.putLayerPixels(ctx, px, buffer, original);
    original.opacity = Math.round((1 - s) * 100);
    original.blendMode = psio.blendModeFor('normal');
    original.visible = true;
    last = original;
  };

  await LS.renderLayersAsync(src, look, {
    quality: 'final',
    inPlace: true,
    hdr: false,
    // Passes that start from the original and the flatten step before Top re-decode the
    // source: the pixels that were read (4–8 bytes a pixel) instead of a float copy.
    original: sourcePixels,
    onProgress: (f, label) => progress(0.05 + 0.85 * f, label),
    isCancelled: () => ectx.isCancelled,
    onLayer: async (L) => {
      if (ectx.isCancelled) throw cancelledError();
      const buffer = LS.image.toInterleaved(L.image, { components: px.components, bitDepth: depth });
      if (coverage && px.components === 4) applyCoverage(buffer, coverage, amax);
      if (L.kind === 'pass') {
        let layer = L.id !== null && keep.has(L.id) ? keep.get(L.id) : null;
        const fresh = !layer;
        if (layer) keep.delete(L.id);
        else layer = await psio.createLayer(doc, L.name, last ? { above: last } : startAt);
        await position(layer, last, fresh);
        await psio.putLayerPixels(ctx, px, buffer, layer);
        if (layer.name !== L.name) layer.name = L.name;
        layer.opacity = Math.round(L.opacity * 100);
        layer.blendMode = psio.blendModeFor(L.blend);
        layer.visible = L.visible;
        made.push({ id: L.id, layer });
        last = layer;
      } else {
        if (!originalDone) await writeOriginal();
        top = reuse && reuse.top ? reuse.top : null;
        const fresh = !top;
        // The Top layer keeps the opacity, blend mode and eye given to it in the Layers panel.
        if (fresh) top = await psio.createLayer(doc, psio.TOP_LAYER_PREFIX + lookName, { above: last });
        else rename(top, psio.TOP_LAYER_PREFIX);
        await position(top, last, fresh);
        await psio.putLayerPixels(ctx, px, buffer, top);
        if (fresh) {
          top.opacity = 100;
          top.blendMode = psio.blendModeFor('normal');
        }
        last = top;
      }
    }
  });
  if (ectx.isCancelled) throw cancelledError();
  if (!originalDone) await writeOriginal();
  progress(0.95, 'Finishing the layers');
  // What this look made that it no longer needs.
  for (const l of keep.values()) await psio.deleteLayer(l);
  if (reuse && reuse.original && !original) await psio.deleteLayer(reuse.original);
  if (reuse && reuse.top && !top) await psio.deleteLayer(reuse.top);
  if (replaced) await psio.deleteLayer(replaced);
  const key = made[0].layer;
  const dropKeys = [];
  if (replaced) dropKeys.push(String(replaced.id));
  if (reuse && reuse.key && reuse.key !== String(key.id)) dropKeys.push(reuse.key);
  return {
    key,
    select: last,
    strengthMode: 'opacity',
    layers: { passes: made.map((m) => ({ id: m.id, layer: m.layer.id })), original: original ? original.id : null, top: top ? top.id : null },
    dropKeys
  };
}

async function applyStoredLook(look, fromMenu) {
  if (state.busy) return;
  state.busy = true;
  refreshPanel();
  try {
    if (!look) throw new psio.UserError('No look yet — open ChimeraFX Studio and apply one first.');
    const ctx = await resolveContext(state.settings.sourceMode === 'merged');
    await applyLook(ctx, look, { strengthMode: state.settings.strengthMode, passLayers: !!state.settings.passLayers }, null);
  } catch (e) {
    report(e, fromMenu);
  } finally {
    state.busy = false;
    refreshPanel();
  }
}

// -----------------------------------------------------------------------------
// Panel
// -----------------------------------------------------------------------------
let refreshTimer = null;
function refreshPanel() {
  clearTimeout(refreshTimer);
  // Photoshop fires many events (every brush stroke); one refresh per burst is enough.
  refreshTimer = setTimeout(doRefresh, 250);
}

function targetLabel(ctx) {
  if (ctx.mode === 'layer') return (ctx.stackOn !== undefined && ctx.stackOn !== null ? 'Source: ' : 'Layer: ') + ctx.layerName;
  return ctx.anchorId !== undefined && ctx.anchorId !== null ? 'Layers under the ChimeraFX layer' : 'All visible layers';
}

async function doRefresh() {
  const target = $('target');
  const openBtn = $('btnOpen'), reBtn = $('btnReedit'), lastBtn = $('btnLast');
  if (!target) return;
  let ctx = null, isLookLayer = false;
  try {
    ctx = await resolveContext(state.settings.sourceMode === 'merged');
    isLookLayer = !!ctx.activeIsLookLayer;
    target.textContent = targetLabel(ctx) +
      ' · ' + ctx.width + '×' + ctx.height + ' · ' + ctx.bitDepth + '-bit';
    target.className = 'target';
  } catch (e) {
    target.textContent = (e && e.message) || 'No document';
    target.className = 'target muted';
  }
  const disabled = state.busy || !ctx;
  setDisabled(openBtn, disabled);
  setDisabled(reBtn, state.busy || !isLookLayer);
  setDisabled(lastBtn, disabled);
  renderRecent(disabled);
}

/** Shows the options as state.settings has them (after the Studio changed one). */
function syncPanelOptions() {
  const lay = $('optLayers');
  if (lay) lay.checked = !!state.settings.passLayers;
}

function setDisabled(el, d) {
  if (!el) return;
  if (d) el.setAttribute('disabled', 'true'); else el.removeAttribute('disabled');
}

function renderRecent(disabled) {
  const list = $('recent');
  if (!list) return;
  while (list.firstChild) list.removeChild(list.firstChild);
  if (!state.recent.length) {
    const p = document.createElement('div');
    p.className = 'muted small';
    p.textContent = 'Looks you apply show up here for one-click reuse.';
    list.appendChild(p);
    return;
  }
  state.recent.forEach((look) => {
    const b = document.createElement('sp-action-button');
    b.className = 'recent-item';
    b.textContent = look.name || 'Untitled Look';
    // '<n> passes · <m> tools · strength X%' (the pass count only when there are several).
    const d = LS.look.describe(look);
    b.setAttribute('title', d.text + ' · strength ' + Math.round(d.strength * 100) + '%');
    if (disabled) b.setAttribute('disabled', 'true');
    b.addEventListener('click', () => applyStoredLook(look));
    list.appendChild(b);
  });
}

function bindPanel() {
  if (bindPanel.done) return;
  bindPanel.done = true;
  $('btnOpen').addEventListener('click', () => openStudio());
  $('btnReedit').addEventListener('click', () => openStudio({ reedit: true }));
  $('btnLast').addEventListener('click', async () => applyStoredLook(await store.get(KEYS.lastLook)));
  const src = $('optMerged');
  src.checked = state.settings.sourceMode === 'merged';
  src.addEventListener('change', () => { state.settings.sourceMode = src.checked ? 'merged' : 'auto'; saveSettings(); refreshPanel(); });
  const op = $('optOpacity');
  op.checked = state.settings.strengthMode !== 'bake';
  op.addEventListener('change', () => { state.settings.strengthMode = op.checked ? 'opacity' : 'bake'; saveSettings(); });
  // "Passes as separate layers": Apply Last Look and the recent looks use it, and the Studio
  // starts from it (and sets it to what a new look was applied with).
  const lay = $('optLayers');
  if (lay) {
    lay.checked = !!state.settings.passLayers;
    lay.addEventListener('change', () => { state.settings.passLayers = !!lay.checked; saveSettings(); });
  }
  const ver = $('version');
  if (ver) ver.textContent = 'v' + LS.VERSION;
  if (state.notice) { setStatus(state.notice, 'error'); state.notice = null; }
}

// Keep the panel in sync with Photoshop selection/document changes.
try {
  action.addNotificationListener(['select', 'open', 'close', 'make', 'delete', 'set', 'historyStateChanged'], () => refreshPanel());
} catch (e) { log('notification listener unavailable', e); }

const ready = loadSettings().catch((e) => log('settings load failed', e));

entrypoints.setup({
  plugin: {
    create() { log('plugin loaded, engine', LS.VERSION, 'tools', LS.listTools().length); }
  },
  // FROZEN — persisted since 0.1.0, do not rename: the entrypoint ids below match
  // manifest.json; Photoshop keys menu commands (and any shortcuts set for them) and the
  // panel's place in the workspace on them.
  commands: {
    openStudio: async () => { await ready; return openStudio({ fromMenu: true }); },
    // Also in the Plugins menu (not only the panel), so it works while the panel is
    // closed or collapsed.
    reeditLook: async () => { await ready; return openStudio({ reedit: true, fromMenu: true }); },
    reapplyLast: async () => { await ready; return applyStoredLook(await store.get(KEYS.lastLook), true); }
  },
  panels: {
    gfxrPanel: { // FROZEN panel id, see above
      async show() { await ready; bindPanel(); refreshPanel(); },
      menuItems: [{ id: 'about', label: 'About ChimeraFX' }],
      invokeMenu(id) {
        if (id === 'about') {
          app.showAlert('ChimeraFX ' + LS.VERSION + ' — a cinematic look builder (formerly GFXr).');
        }
      }
    }
  }
});

// Test hooks (Node test harness only; in UXP this file is a plain <script>).
if (typeof module !== 'undefined' && module && module.exports) {
  module.exports = { openStudio, applyLook, applyStoredLook, state, lookUnit, lookFromLayers };
}
