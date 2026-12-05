// A stand-in for PhotoCraft's desktop control channel (craft/photocraft.mjs; PhotoCraft's
// docs/control-protocol.md), for tests: a loopback JSON-lines server with PhotoCraft's handshake
// (auth.challenge + auth proof, or the single-frame token), its connection file, and the
// commands the ChimeraFX bridge uses, on an in-memory model of documents and layers. Files
// go through an agent folder like PhotoCraft's (requests are paths relative to it).
//
// Modelled from PhotoCraft's sources (2026-12-05): session.inspect / document.inspect replies
// (engine-core inspect.rs), layer.duplicate to a new document (same size, depth and ICC),
// app.save writing the single layer's pixels as PNG with the profile, app.open adding a document
// ("Layer 0" with alpha, "Background" when opaque), layer.copyToDocument (above the destination's
// active layer, the destination becomes active, colour converted when the ICC bytes differ),
// file.close (the active one closed -> min(index, n - 1) becomes active), coalesced history.
import net from 'node:net';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { decodePNG, encodePNG } from '../craft/png.mjs';

const LABEL_S = 'photocraft-control-v1 server', LABEL_C = 'photocraft-control-v1 client';
const hmac = (token, label, cn, sn) => createHmac('sha256', Buffer.from(token, 'ascii')).update(`${label}\n${cn}\n${sn}`).digest('hex');

export class FakePhotoCraft {
  /**
   * opts: { settingsDir (agent-connection.json goes here), agentFolder (read and write root),
   *         token, prefs: { 'integrations.readRoot': '' … } }
   */
  constructor(opts) {
    this.settingsDir = opts.settingsDir;
    this.agentFolder = opts.agentFolder;
    this.token = opts.token || randomBytes(32).toString('hex');
    this.prefs = Object.assign({ 'integrations.readRoot': '', 'integrations.writeRoot': '' }, opts.prefs || {});
    this.docs = [];
    this.active = null;
    this.nextId = 100;
    this.calls = [];
    this.opened = [];          // app.open paths (PhotoCraft adds them to Open Recent)
    this.failOn = null;        // a command name that answers an error (tests)
  }

  // --- model -------------------------------------------------------------------------------
  /** Adds a document: { name, width, height, depth, iccp, embedded, layers: [{ name, kind, pixels… }] } (layers top-down). */
  addDocument(d) {
    const doc = Object.assign({ path: null, mode: 'Rgb', depth: 8, iccp: null, embedded: false, history: [], revision: 1 }, d);
    doc.layers = (d.layers || []).map((l) => this.makeLayer(l, doc));
    doc.activeLayer = doc.layers.length ? doc.layers[0].id : null;
    this.docs.push(doc);
    this.active = this.docs.length - 1;
    return doc;
  }

  makeLayer(l, doc) {
    const full = doc.depth === 16 ? 65535 : 255;
    const n = doc.width * doc.height * 4;
    const data = l.data || (doc.depth === 16 ? new Uint16Array(n).fill(full) : new Uint8Array(n).fill(full));
    return Object.assign({ id: this.nextId++, name: 'Layer', kind: 'Pixel', visible: true, opacity: 1, fill: 1, blend: 'Normal', clipped: false, hasMask: false, xmp: null, bounds: [0, 0, doc.width, doc.height] }, l, { data });
  }

  findLayer(doc, id, list = doc.layers) {
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) return { list, index: i, layer: list[i] };
      if (list[i].children) { const f = this.findLayer(doc, id, list[i].children); if (f) return f; }
    }
    return null;
  }

  layerJSON(l) {
    const v = { id: l.id, name: l.name, kind: l.kind, visible: l.visible, opacity: l.opacity, fill: l.fill, blend: l.blend, clipped: l.clipped, hasMask: l.hasMask, hasVectorMask: !!l.hasVectorMask, bounds: l.bounds, selected: false, hasXmp: !!l.xmp };
    if (l.children) v.children = l.children.map((c) => this.layerJSON(c));
    return v;
  }

  record(doc, label, p) {
    const key = p && p.coalesce;
    const last = doc.history[doc.history.length - 1];
    if (key && last && last.key === key) last.commands.push(label);
    else doc.history.push({ label, key: key || null, commands: [label] });
    doc.revision += 1;
  }

  doc(i) {
    const d = this.docs[i === undefined || i === null ? this.active : i];
    if (!d) throw new Error(`no document at index ${i}`);
    return d;
  }

  rootPath(kind, rel) {
    if (typeof rel !== 'string' || !rel || rel.startsWith('/') || rel.includes('..')) throw new Error(`path refused: ${rel}`);
    const root = this.prefs[kind === 'read' ? 'integrations.readRoot' : 'integrations.writeRoot'] || this.agentFolder;
    return join(root, rel);
  }

  // --- commands ------------------------------------------------------------------------------
  execute(cmd, p = {}) {
    if (this.failOn === cmd) throw new Error(`${cmd} refused (test)`);
    switch (cmd) {
      case 'session.inspect':
        return { active: this.active, documents: this.docs.map((d, index) => ({ index, name: d.name, path: d.path, width: d.width, height: d.height, dirty: false, revision: d.revision })) };
      case 'document.inspect': {
        const d = this.doc(p.document);
        return { name: d.name, path: d.path, width: d.width, height: d.height, mode: d.mode, depth: d.depth, activeLayer: d.activeLayer, selectedLayers: d.activeLayer === null ? [] : [d.activeLayer], layers: d.layers.map((l) => this.layerJSON(l)), revision: d.revision };
      }
      case 'prefs.get': return Object.prototype.hasOwnProperty.call(this.prefs, p.path) ? this.prefs[p.path] : null;
      case 'edit.profileInfo': { const d = this.doc(); return { profile: { description: d.embedded ? 'Display P3' : 'sRGB IEC61966-2.1', embedded: !!d.embedded }, builtins: [] }; }
      case 'layer.duplicate': {
        if (p.document !== 'new') throw new Error('only document: "new" is modelled');
        const src = this.doc();
        const f = this.findLayer(src, p.layer);
        if (!f) throw new Error(`no layer ${p.layer}`);
        const nd = this.addDocument({ name: src.name + ' copy', width: src.width, height: src.height, depth: src.depth, mode: src.mode, iccp: src.iccp, embedded: src.embedded, layers: [] });
        const copy = this.makeLayer(Object.assign({}, f.layer, { data: f.layer.data.slice(), children: undefined }), nd);
        nd.layers.push(copy);
        nd.activeLayer = copy.id;
        return { document: this.docs.length - 1, layers: [copy.id], layer: copy.id };
      }
      case 'layer.setProps': {
        const d = this.doc(), f = this.findLayer(d, p.layer === undefined ? d.activeLayer : p.layer);
        if (!f) throw new Error(`no layer ${p.layer}`);
        for (const k of ['name', 'visible', 'opacity', 'fill', 'blend', 'clipped']) if (p[k] !== undefined) f.layer[k] = p[k];
        if (p.opacity !== undefined && !(p.opacity >= 0 && p.opacity <= 1)) throw new Error('opacity must be 0..1');
        this.record(d, 'Layer Properties', p);
        return null;
      }
      case 'layer.layerMask.delete': { const d = this.doc(), f = this.findLayer(d, p.layer); f.layer.hasMask = false; f.layer.maskApplied = false; this.record(d, 'Delete Layer Mask', p); return null; }
      case 'layer.layerStyle.clear': return null;
      case 'layer.vectorMask.delete': { const d = this.doc(), f = this.findLayer(d, p.layer); f.layer.hasVectorMask = false; return null; }
      case 'layer.select': { const d = this.doc(); if (!this.findLayer(d, p.layer)) throw new Error(`no layer ${p.layer}`); d.activeLayer = p.layer; return null; }
      case 'document.activate': { if (!this.docs[p.document]) throw new Error(`no document at index ${p.document}`); this.active = p.document; return { document: p.document }; }
      case 'file.close': {
        const i = p.document === undefined ? this.active : p.document;
        if (!this.docs[i]) throw new Error(`no document at index ${i}`);
        this.docs.splice(i, 1);
        if (!this.docs.length) this.active = null;
        else if (i === this.active) this.active = Math.min(i, this.docs.length - 1);
        else if (i < this.active) this.active -= 1;
        return null;
      }
      case 'layer.copyToDocument': {
        const dest = this.doc(p.document), src = this.doc(p.source === undefined ? this.active : p.source);
        if (dest === src) throw new Error('the destination is the source document (use layer.duplicate)');
        const out = [];
        for (const id of p.layers) {
          const f = this.findLayer(src, id);
          const copy = this.makeLayer(Object.assign({}, f.layer, { data: f.layer.data.slice() }), dest);
          if (p.name) copy.name = p.name;
          if (copy.name === 'Background') copy.name = 'Layer 0';
          // PhotoCraft converts the pixels when the profiles differ (ICC bytes or none).
          const a = src.iccp ? Buffer.from(src.iccp.compressed) : null, b = dest.iccp ? Buffer.from(dest.iccp.compressed) : null;
          copy.converted = !(a === b || (a && b && a.equals(b))) || src.depth !== dest.depth;
          const at = dest.activeLayer === null ? null : this.findLayer(dest, dest.activeLayer);
          if (at) at.list.splice(at.index, 0, copy); else dest.layers.unshift(copy);
          out.push(copy.id);
        }
        dest.activeLayer = out[out.length - 1];
        this.active = this.docs.indexOf(dest);
        this.record(dest, 'Duplicate Layer', p);
        return { document: this.docs.indexOf(dest), layers: out, offset: [0, 0] };
      }
      case 'layer.moveTo': {
        const d = this.doc(), f = this.findLayer(d, p.layer);
        f.list.splice(f.index, 1);
        const t = this.findLayer(d, p.target);
        t.list.splice(p.position === 'below' ? t.index + 1 : t.index, 0, f.layer);
        this.record(d, 'Reorder Layer', p);
        return null;
      }
      case 'layer.xmpMetadata': {
        const d = this.doc(), f = this.findLayer(d, p.layer);
        if (!f) throw new Error(`no layer ${p.layer}`);
        if (p.rawData === undefined) return { layer: p.layer, rawData: f.layer.xmp, changed: false };
        if (p.rawData !== null && p.rawData.length > 4 * 1024 * 1024) throw new Error('XMP too large');
        f.layer.xmp = p.rawData;
        this.record(d, 'Layer Metadata', p);
        return { layer: p.layer, rawData: p.rawData, changed: true };
      }
      case 'layer.delete': {
        const d = this.doc(), f = this.findLayer(d, p.layer);
        f.list.splice(f.index, 1);
        if (d.activeLayer === p.layer) d.activeLayer = f.list[Math.min(f.index, f.list.length - 1)] ? f.list[Math.min(f.index, f.list.length - 1)].id : null;
        this.record(d, 'Delete Layer', p);
        return null;
      }
      default: throw new Error(`unknown command \`${cmd}\``);
    }
  }

  appSave(p) {
    const d = this.doc();
    const file = this.rootPath('write', p.path);
    if (!existsSync(dirname(file))) throw new Error(`the folder of ${p.path} doesn't exist`);
    if (d.layers.length !== 1) throw new Error('the fake saves single-layer documents only');
    const l = d.layers[0];
    const iccp = d.iccp || { name: 'sRGB built-in', compressed: Buffer.from([120, 156, 3, 0, 0, 0, 0, 1]) };   // untagged -> built-in sRGB
    writeFileSync(file, encodePNG({ width: d.width, height: d.height, depth: d.depth, data: l.visible ? l.data : new (l.data.constructor)(l.data.length), iccp }));
    return { path: p.path, warnings: [] };
  }

  appOpen(p) {
    const file = this.rootPath('read', p.path);
    const png = decodePNG(readFileSync(file));
    const opaque = !png.alpha;
    const doc = this.addDocument({ name: p.path.split('/').pop(), width: png.width, height: png.height, depth: png.depth, iccp: png.iccp, embedded: !!png.iccp, layers: [{ name: opaque ? 'Background' : 'Layer 0', data: png.data }] });
    this.opened.push(p.path);
    return { path: p.path, name: doc.name, warnings: [] };
  }

  // --- server --------------------------------------------------------------------------------
  start() {
    return new Promise((resolve) => {
      this.sockets = new Set();
      this.server = net.createServer((sock) => { this.sockets.add(sock); sock.on('close', () => this.sockets.delete(sock)); this.serve(sock); });
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        mkdirSync(this.settingsDir, { recursive: true });
        mkdirSync(this.agentFolder, { recursive: true });
        this.tokenFile = join(this.settingsDir, 'agent-control.token');
        writeFileSync(this.tokenFile, this.token + '\n', { mode: 0o600 });
        writeFileSync(join(this.settingsDir, 'agent-connection.json'), JSON.stringify({ version: 1, pid: process.pid, port: this.port, tokenFile: this.tokenFile, app: '0.23.1 (fake)' }));
        resolve(this);
      });
    });
  }

  serve(sock) {
    let buf = '', authed = false, nonce = null;
    sock.setEncoding('utf8');
    const reply = (o) => { if (!sock.destroyed) sock.write(JSON.stringify(o) + '\n'); };
    sock.on('error', () => {});
    sock.on('data', (d) => {
      buf += d;
      let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k); buf = buf.slice(k + 1);
        if (!line.trim()) continue;
        let m;
        try { m = JSON.parse(line); } catch (e) { reply({ id: null, ok: false, error: 'bad JSON' }); sock.destroy(); return; }
        this.calls.push({ method: m.method, params: m.params });
        if (!authed) {
          if (m.method === 'auth.challenge' && !nonce) {
            const cn = String(m.params && m.params.clientNonce || '');
            nonce = { cn, sn: randomBytes(32).toString('hex') };
            reply({ id: m.id, ok: true, result: { serverNonce: nonce.sn, serverProof: this.badProof ? '0'.repeat(64) : hmac(this.token, LABEL_S, cn, nonce.sn) } });
            continue;
          }
          const ok = m.method === 'auth' && m.params && (nonce ? m.params.proof === hmac(this.token, LABEL_C, nonce.cn, nonce.sn) : m.params.token === this.token);
          if (!ok) { reply({ id: m.id, ok: false, error: 'authentication required' }); sock.destroy(); return; }
          authed = true;
          reply({ id: m.id, ok: true, result: { authenticated: true } });
          continue;
        }
        try {
          let result;
          if (m.method === 'engine.execute') result = this.execute(m.params.command, m.params.params || {});
          else if (m.method === 'app.save') result = this.appSave(m.params || {});
          else if (m.method === 'app.open') result = this.appOpen(m.params || {});
          else throw new Error(`unknown method \`${m.method}\``);
          reply({ id: m.id, ok: true, result: result === undefined ? null : result });
        } catch (e) {
          reply({ id: m.id, ok: false, error: e.message });
        }
      }
    });
  }

  /** Stops listening and drops open connections (as PhotoCraft quitting would). */
  stop() {
    return new Promise((r) => { this.server.close(() => r()); for (const s of this.sockets) s.destroy(); });
  }
}
