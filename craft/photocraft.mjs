/*
 * ChimeraFX in PhotoCraft (docs/CRAFT.md): the bridge's adapter for the document open in
 * PhotoCraft, driven over its control channel (craft/craft-control.mjs) — what the Photoshop
 * plugin does with Photoshop's own API. Checked against PhotoCraft's sources on 2026-12-05
 * (engine-core layer_copy_cmds.rs, inspect.rs, ui-egui control/dispatch.rs, io flat.rs).
 *
 * Read (the Studio's image): the active layer, framed to the canvas like a Photoshop filter.
 *   session.inspect + document.inspect -> the active document and layer
 *   layer.duplicate {document: "new", layer}   a document of the same size, mode, depth and
 *                                              exact ICC profile, holding a copy of the layer
 *   layer.setProps / layerMask.delete / layerStyle.clear on the copy: its own pixels only (the
 *                                              layer's opacity, blend mode, mask and effects
 *                                              apply later, once, through the clip)
 *   app.save {path: "ChimeraFX/…png"}         8 or 16-bit PNG with the profile, in the agents'
 *                                              write folder; then file.close, document.activate
 * Apply: renders the look at full size here, writes a PNG into the agents' read folder, then
 *   app.open -> layer.copyToDocument {document: <original>, source: <temp>, name} (exact position,
 *   no colour conversion: the PNG carries the document's own profile) -> layer.moveTo above the
 *   source -> layer.setProps {opacity: strength, clipped} -> layer.xmpMetadata (the look, for
 *   Re-edit) -> file.close the temp document. Every edit carries one `coalesce` key, so the
 *   Apply is one step in PhotoCraft's History ("Duplicate Layer").
 * Re-edit: when the active layer is a ChimeraFX layer (its XMP holds a look), the Studio opens
 *   with that look on the layer it is clipped to, and Apply replaces it.
 *
 * The person lets ChimeraFX in: PhotoCraft's Edit › Preferences › AI Integrations (or the
 * ArtCraft Launcher's "Let AI agents use Craft apps"); files go through the agents' folders
 * (Documents/ArtCraft/Agents/PhotoCraft by default), which PhotoCraft limits agents to.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { APPS, connectApp, ControlError } from './craft-control.mjs';
import { BridgeError } from './bridge.mjs';
import { decodePNG, encodePNG } from './png.mjs';
import { normalizeLook, renderImage } from './render.mjs';

export const LAYER_PREFIX = 'ChimeraFX · ';
export const EXCHANGE = 'ChimeraFX';
// The look a ChimeraFX layer was made with, in the layer's own XMP (new in 0.2.6; never rename).
// The namespace is a name, not an address: it keeps the hosted site's spelling from before the
// repository became chimeraFX, and nothing fetches it.
export const XMP_NS = 'https://wo1fs-1fx.github.io/chimerafx/ns/1.0/';
export const XMP_PREFIX = 'chimerafx';

/** The system Documents folder (PhotoCraft's default agent folder lives in it). */
export function documentsDir(env = process.env, platform = process.platform) {
  const home = env.HOME || homedir();
  if (platform === 'win32') return join(env.USERPROFILE || home, 'Documents');
  if (platform === 'linux') {
    try {
      const cfg = readFileSync(join(env.XDG_CONFIG_HOME || join(home, '.config'), 'user-dirs.dirs'), 'utf8');
      const m = /^XDG_DOCUMENTS_DIR="([^"]+)"/m.exec(cfg);
      if (m) return m[1].replace(/^\$HOME/, home);
    } catch (e) { /* no XDG user dirs */ }
  }
  return join(home, 'Documents');
}

/** PhotoCraft's default agent folder (empty Read/Write Folder in Preferences › AI Integrations). */
export function defaultAgentFolder(env, platform) {
  return join(documentsDir(env, platform), 'ArtCraft', 'Agents', 'PhotoCraft');
}

const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xmlUnescape = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&');

/** The layer XMP that records `look` (at most 4 MiB, PhotoCraft's limit). */
export function lookXmp(look) {
  const json = JSON.stringify(look);
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about="" xmlns:${XMP_PREFIX}="${XMP_NS}"><${XMP_PREFIX}:look>${xmlEscape(json)}</${XMP_PREFIX}:look></rdf:Description>` +
    `</rdf:RDF></x:xmpmeta>`;
  return Buffer.byteLength(xmp) <= 4 * 1024 * 1024 ? xmp : null;
}

/** The look recorded in a layer's XMP by lookXmp, or null. */
export function parseLookXmp(raw) {
  if (typeof raw !== 'string' || raw.indexOf(XMP_NS) < 0) return null;
  const m = new RegExp(`<${XMP_PREFIX}:look>([\\s\\S]*?)</${XMP_PREFIX}:look>`).exec(raw);
  if (!m) return null;
  try { const v = JSON.parse(xmlUnescape(m[1])); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch (e) { return null; }
}

/** Finds layer `id` in a document.inspect tree: { layer, siblings (top-down), index, topLevel }. */
export function findLayer(layers, id, top = true) {
  for (let i = 0; i < (layers || []).length; i++) {
    const l = layers[i];
    if (l.id === id) return { layer: l, siblings: layers, index: i, topLevel: top };
    if (Array.isArray(l.children)) { const f = findLayer(l.children, id, false); if (f) return f; }
  }
  return null;
}

/** The layer a clipped layer at `index` clips to: the nearest unclipped sibling below it. */
export function clipBase(siblings, index) {
  for (let i = index + 1; i < siblings.length; i++) if (!siblings[i].clipped) return siblings[i];
  return null;
}

/**
 * Whether the look is clipped to its source: always, except on the bottom layer when it covers
 * the whole canvas (the Background, or a layer like it): clipping changes nothing there, and
 * Photoshop doesn't clip to a Background.
 */
export function shouldClip(found, width, height) {
  const l = found.layer, b = l.bounds;
  const bottom = found.topLevel && found.index === found.siblings.length - 1;
  const full = Array.isArray(b) && b[0] <= 0 && b[1] <= 0 && b[0] + b[2] >= width && b[1] + b[3] >= height;
  return !(bottom && full && !l.clipped && l.kind === 'Pixel');
}

function bridgeError(e) {
  if (e instanceof BridgeError) return e;
  return new BridgeError(`PhotoCraft: ${e && e.message || e}`, e instanceof ControlError && e.code === 'not-running' ? 503 : 502);
}

export function photocraftAdapter({ LS, port = null, tokenFile = null, folder = null, log = () => {}, connect = connectApp } = {}) {
  const st = { client: null, src: null, image: null, lastAdded: null };

  async function client() {
    // PhotoCraft closes a connection idle for 30 s: connect again for each read or apply.
    if (st.client && !st.client.closed) return st.client;
    st.client = await connect(APPS.photocraft, port ? { port, tokenFile } : {});
    return st.client;
  }

  /** The agents' read and write folders (absolute), each with the ChimeraFX exchange folder in it. */
  async function folders(c) {
    let read = folder, write = folder;
    if (!folder) {
      const pref = async (k) => { try { const v = await c.execute('prefs.get', { path: k }); return typeof v === 'string' ? v : ''; } catch (e) { return ''; } };
      const def = defaultAgentFolder();
      read = (await pref('integrations.readRoot')) || def;
      write = (await pref('integrations.writeRoot')) || def;
    }
    for (const d of [read, write]) {
      if (!isAbsolute(d)) throw new BridgeError(`PhotoCraft’s agent folder ${d} isn’t a full path: set it in Edit › Preferences › AI Integrations.`, 409);
      mkdirSync(join(d, EXCHANGE), { recursive: true });
    }
    return { read, write };
  }

  const exec = (c, cmd, params) => c.execute(cmd, params === undefined ? {} : params);

  async function read() {
    let c;
    try { c = await client(); } catch (e) { throw bridgeError(e); }
    try {
      const sess = await exec(c, 'session.inspect');
      if (!sess || sess.active === null || sess.active === undefined) {
        st.src = null; st.image = null;
        return { info: { docName: '', noDocument: true }, image: null };
      }
      const docIndex = sess.active;
      const doc = await exec(c, 'document.inspect', { document: docIndex });
      if (doc.mode !== 'Rgb') {
        throw new BridgeError(`ChimeraFX works on RGB documents, and “${doc.name}” is ${doc.mode}. In PhotoCraft choose Image › Mode › RGB Color, then click Reload.`, 409);
      }
      if (doc.depth !== 8 && doc.depth !== 16) {
        throw new BridgeError(`“${doc.name}” is a ${doc.depth}-bit document: ChimeraFX reads 8 and 16-bit documents from PhotoCraft. Choose Image › Mode › 16 Bits/Channel, then click Reload.`, 409);
      }
      let found = doc.activeLayer === null || doc.activeLayer === undefined ? null : findLayer(doc.layers, doc.activeLayer);
      if (!found) throw new BridgeError('Select a layer in PhotoCraft’s Layers panel, then click Reload.', 409);

      // Re-edit: a ChimeraFX layer carries its look; the image is the layer it is clipped to.
      let look = null, reedit = null;
      if (found.layer.hasXmp) {
        const x = await exec(c, 'layer.xmpMetadata', { layer: found.layer.id }).catch(() => null);
        look = parseLookXmp(x && x.rawData);
        if (look) {
          // Clipped: the layer it clips to. Not clipped (made on the Background): the layer below it.
          const base = found.layer.clipped ? clipBase(found.siblings, found.index) : (found.siblings[found.index + 1] || null);
          if (!base) throw new BridgeError(`“${found.layer.name}” holds a ChimeraFX look, but there is no layer under it any more, so ChimeraFX can’t tell which layer it was made from. Select that layer instead, then click Reload.`, 409);
          reedit = { id: found.layer.id, name: found.layer.name };
          found = findLayer(doc.layers, base.id);
        }
      }
      const src = found.layer;
      if (src.kind === 'Adjustment') throw new BridgeError(`“${src.name}” is an adjustment layer, which has no pixels of its own: select a pixel layer, then click Reload.`, 409);

      const prof = await exec(c, 'edit.profileInfo').catch(() => null);
      const embedded = !!(prof && prof.profile && prof.profile.embedded);
      const dirs = await folders(c);
      const rel = `${EXCHANGE}/read-${randomBytes(6).toString('hex')}.png`;
      const file = join(dirs.write, rel);
      let bytes;
      const dup = await exec(c, 'layer.duplicate', { document: 'new', layer: src.id });
      try {
        const t = dup.layer !== undefined ? dup.layer : dup.layers[0];
        // The copy's own pixels: its opacity, blend mode, mask and effects apply through the clip.
        await exec(c, 'layer.setProps', { layer: t, visible: true, opacity: 1, fill: 1, blend: 'Normal', clipped: false });
        if (src.hasMask) await exec(c, 'layer.layerMask.delete', { layer: t }).catch((e) => log('mask:', e.message));
        if (src.hasVectorMask) await exec(c, 'layer.vectorMask.delete', { layer: t }).catch((e) => log('vector mask:', e.message));
        await exec(c, 'layer.layerStyle.clear', { layer: t }).catch(() => null);
        await c.request('app.save', { path: rel }, { timeout: 120000 });
        bytes = readFileSync(file);
      } finally {
        await exec(c, 'file.close', { document: dup.document }).catch((e) => log('close:', e.message));
        await exec(c, 'document.activate', { document: docIndex }).catch((e) => log('activate:', e.message));
        rmSync(file, { force: true });
      }
      const png = decodePNG(bytes);
      if (png.width !== doc.width || png.height !== doc.height) {
        throw new BridgeError(`PhotoCraft saved a ${png.width} × ${png.height} image for a ${doc.width} × ${doc.height} document.`, 502);
      }
      const clip = shouldClip(found, doc.width, doc.height);
      st.src = {
        docIndex, docName: doc.name, docPath: doc.path || null, sourceId: src.id, sourceName: src.name, clip,
        iccp: embedded ? png.iccp : null, reedit, width: doc.width, height: doc.height, depth: doc.depth,
      };
      st.image = { width: png.width, height: png.height, depth: png.depth, data: png.data };
      st.lastAdded = null;
      return {
        info: {
          docName: doc.name, layerName: src.name, width: doc.width, height: doc.height, bitDepth: doc.depth,
          reedit: !!reedit, clipToSource: clip,
        },
        image: st.image,
        look,
      };
    } catch (e) { throw bridgeError(e); }
  }

  /** The original document's index now (tabs can move while the Studio is open). */
  async function findDocument(c) {
    const sess = await exec(c, 'session.inspect');
    const docs = (sess && sess.documents) || [];
    const order = [st.src.docIndex, ...docs.map((d) => d.index).filter((i) => i !== st.src.docIndex)];
    for (const i of order) {
      const d = docs.find((x) => x.index === i);
      if (!d || d.name !== st.src.docName || (st.src.docPath && d.path !== st.src.docPath)) continue;
      const doc = await exec(c, 'document.inspect', { document: i });
      if (findLayer(doc.layers, st.src.sourceId)) return { index: i, doc };
    }
    throw new BridgeError(`The layer “${st.src.sourceName}” in “${st.src.docName}” is gone (the document was closed or the layer deleted). Click Reload.`, 409);
  }

  async function apply(look, options, ctx) {
    if (!st.src || !st.image) throw new BridgeError('Nothing was read from PhotoCraft yet: select a layer there, then click Reload.', 409);
    const norm = normalizeLook(LS, look);
    const out = renderImage(LS, st.image, norm, { lutCache: ctx && ctx.lutCache });
    // Clipped: the result is opaque, and the source's own transparency shapes it once, through
    // the clip (soft edges would otherwise be applied twice).
    if (st.src.clip) { const full = out.depth === 16 ? 65535 : 255; for (let i = 3; i < out.data.length; i += 4) out.data[i] = full; }
    let c;
    try { c = await client(); } catch (e) { throw bridgeError(e); }
    const name = LAYER_PREFIX + (norm.name || 'Look');
    const key = 'chimerafx-' + randomUUID();
    let temp = null, file = null;
    try {
      const dirs = await folders(c);
      const rel = `${EXCHANGE}/apply-${randomBytes(6).toString('hex')}.png`;
      file = join(dirs.read, rel);
      writeFileSync(file, encodePNG({ ...out, channels: st.src.clip ? 3 : 4, iccp: st.src.iccp }));
      const orig = await findDocument(c);
      await c.request('app.open', { path: rel }, { timeout: 120000 });
      const sess = await exec(c, 'session.inspect');
      temp = sess.active;
      if (temp === orig.index) throw new BridgeError('PhotoCraft didn’t open the rendered image.', 502);
      const tdoc = await exec(c, 'document.inspect', { document: temp });
      const tl = tdoc.activeLayer !== null && tdoc.activeLayer !== undefined ? tdoc.activeLayer : (tdoc.layers[0] && tdoc.layers[0].id);
      await exec(c, 'document.activate', { document: orig.index });
      // Above the source, or above the last layer this window added, or in place of the
      // ChimeraFX layer being re-edited.
      const anchor = st.src.reedit ? st.src.reedit.id : (st.lastAdded && findLayer(orig.doc.layers, st.lastAdded) ? st.lastAdded : st.src.sourceId);
      await exec(c, 'layer.select', { layer: anchor, mode: 'replace', coalesce: key }).catch(() => null);
      const cp = await exec(c, 'layer.copyToDocument', { document: orig.index, source: temp, layers: [tl], name, coalesce: key });
      const added = cp && cp.layers && cp.layers[0];
      if (added === undefined) throw new BridgeError('PhotoCraft didn’t add the layer.', 502);
      const now = await exec(c, 'document.inspect', { document: orig.index });
      const f = findLayer(now.layers, added), a = findLayer(now.layers, anchor);
      if (f && a && !(f.siblings === a.siblings && f.index === a.index - 1)) {
        await exec(c, 'layer.moveTo', { layer: added, target: anchor, position: 'above', coalesce: key });
      }
      await exec(c, 'layer.setProps', { layer: added, opacity: Math.round(out.opacity * 1000) / 1000, clipped: st.src.clip, coalesce: key });
      const xmp = lookXmp(norm);
      if (xmp) await exec(c, 'layer.xmpMetadata', { layer: added, rawData: xmp, coalesce: key }).catch((e) => log('xmp:', e.message));
      if (st.src.reedit) {
        await exec(c, 'layer.delete', { layer: st.src.reedit.id, coalesce: key });
        st.src.reedit = { id: added, name };
      } else {
        st.lastAdded = added;
      }
      const pct = Math.round(out.opacity * 100);
      return {
        message: `Added “${name}” to “${st.src.docName}”` + (st.src.clip ? `, clipped to “${st.src.sourceName}”` : '') +
          (pct < 100 ? `, at ${pct}% opacity.` : out.baked && norm.strength < 1 ? ` (its strength is in the pixels: tools in Top sit above it).` : '.'),
      };
    } catch (e) {
      throw bridgeError(e);
    } finally {
      if (temp !== null) await exec(c, 'file.close', { document: temp }).catch((e) => log('close:', e.message));
      if (file) rmSync(file, { force: true });
    }
  }

  return {
    id: 'photocraft',
    name: 'PhotoCraft',
    read,
    apply,
    close() { if (st.client) st.client.close(); },
    /** For tests: what the adapter keeps between calls. */
    state: () => st,
  };
}
