// Headless tests of My Looks, the saved-looks sidebar (ui/src/80-presets.js, UI.presets): the
// data layer that UI.presets.internal exposes, run against dist/builder in a vm with no DOM
// (document throws on access) and an in-memory localStorage; the panel itself (P.init, render,
// UI.dom.menu) against a small fake DOM.
//
//  - stored records: the legacy 'My Looks' category reads as Unfiled, version 1 looks become
//    version 2, reading writes nothing
//  - never losing saved looks: blocked storage (session-only mode and its notice), a write that
//    only reaches memory, a full storage (the change is undone and explained), an unreadable list
//    (backed up before anything is written), entries this build can't fully read (kept verbatim),
//    another window's change (a 'storage' event), the session autosave
//  - folders (A-Z, Unfiled last), search over pass names and the tools of every pass and Top
//  - getLook returns a copy; list() is newest first and Update keeps a look's place
//  - Save / Update / Duplicate / Rename / Move / Delete rules
//  - look packs: export (built-in LUTs travel with a baked copy, the same values as Look › Export
//    look) -> import (bare references, new ids, "Name (2)"), a single version 1 look, files that
//    hold no looks, looks and packs from a newer ChimeraFX; packs, lists, .cube text and plain
//    look JSON reach the right importer from Import look…, paste and drop
//  - the drag payload of a card (the passes stack it with S.addLookAsPass(getLook(id))); a card
//    dropped on the image loads it; text fields refuse it; card keys work from its "…" button
//  - cards: a double-click loads once, the meta line, the tooltip; Save look's state; the folder
//    menu's radio items
//  - nothing is written until the list was read
//  - styles: meta text is pewter (≥ 4.5:1), the right panel's tab bar fits, focus rings clear the
//    sticky folder heads
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const KEY = 'gfxr.userLooks'; // FROZEN: UI.host.KEYS.userLooks
const BACKUP = 'chimerafx.userLooksBackup';

/** Copies a value out of the vm realm (deepStrictEqual compares prototypes). */
const plain = (x) => JSON.parse(JSON.stringify(x));
/** Lets pending promise callbacks and zero-delay timers run. */
const settle = () => new Promise((r) => setTimeout(r, 5));

const quotaError = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError', code: 22 });
const securityError = () => Object.assign(new Error('Access is denied for this document.'), { name: 'SecurityError', code: 18 });

/**
 * An in-memory localStorage. failGet(key) / failSet(key, value) may throw (blocked, full);
 * `writes` counts the writes that went through. Several vm instances can share one.
 */
function makeStorage(seed) {
  const m = new Map(Object.entries(seed || {}));
  const st = {
    map: m, writes: 0, failGet: null, failSet: null,
    getItem(k) { if (st.failGet) st.failGet(k); return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { if (st.failSet) st.failSet(k, v); m.set(k, String(v)); st.writes++; },
    removeItem(k) { m.delete(k); }
  };
  return st;
}

// ---------------------------------------------------------------------------
// A small DOM for the panel tests (P.init, render, UI.dom.menu): elements with attributes,
// classes, children, listeners (no bubbling: el.fire(type, props) calls el's own) and focus;
// querySelectorAll by tag, classes and [attr]. No layout: every rect is 0.
// ---------------------------------------------------------------------------
function makeDom() {
  const doc = {};
  class Text {
    constructor(t) { this.nodeType = 3; this.data = t; this.parentNode = null; }
    get textContent() { return this.data; }
    contains() { return false; }
  }
  class El {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.nodeType = 1;
      this.childNodes = [];
      this.parentNode = null;
      this.attrs = Object.create(null);
      this.listeners = Object.create(null);
      this.style = { cssText: '', setProperty() {} };
      this.value = '';
      this.disabled = false;
      this.scrollTop = 0;
      const self = this;
      this.classList = {
        add(...c) { const s = self.cls(); c.forEach((x) => s.add(x)); self.setCls(s); },
        remove(...c) { const s = self.cls(); c.forEach((x) => s.delete(x)); self.setCls(s); },
        toggle(c, on) { const s = self.cls(), want = on === undefined ? !s.has(c) : !!on; if (want) s.add(c); else s.delete(c); self.setCls(s); return want; },
        contains(c) { return self.cls().has(c); }
      };
    }
    cls() { return new Set((this.attrs.class || '').split(/\s+/).filter(Boolean)); }
    setCls(s) { this.attrs.class = [...s].join(' '); }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get title() { return this.attrs.title || ''; }
    set title(v) { this.attrs.title = String(v); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    hasAttribute(k) { return k in this.attrs; }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get firstChild() { return this.childNodes[0] || null; }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
    insertBefore(c, ref) {
      if (c.parentNode) c.parentNode.removeChild(c);
      const i = ref ? this.childNodes.indexOf(ref) : -1;
      c.parentNode = this;
      if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c);
      return c;
    }
    removeChild(c) {
      const i = this.childNodes.indexOf(c);
      if (i >= 0) this.childNodes.splice(i, 1);
      if (doc.activeElement && c.contains(doc.activeElement)) doc.activeElement = doc.body;
      c.parentNode = null;
      return c;
    }
    contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
    get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
    set textContent(v) { this.childNodes.forEach((n) => { n.parentNode = null; }); this.childNodes = []; if (v !== '' && v !== null && v !== undefined) this.appendChild(new Text(String(v))); }
    get innerHTML() { return this.html || ''; }
    set innerHTML(v) { this.textContent = ''; this.html = String(v); }
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
    removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter((f) => f !== fn); }
    fire(type, props) {
      const ev = Object.assign({ type, target: this, currentTarget: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} }, props);
      (this.listeners[type] || []).slice().forEach((fn) => fn.call(this, ev));
      return ev;
    }
    click() { return this.fire('click', { detail: 0 }); }
    focus() { doc.activeElement = this; }
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    get offsetWidth() { return 0; }
    get offsetHeight() { return 0; }
    get offsetParent() { return null; }
    querySelectorAll(sel) {
      const parts = String(sel).split(',').map((s) => s.trim());
      const out = [];
      (function walk(n) { n.children.forEach((c) => { if (parts.some((p) => matches(c, p))) out.push(c); walk(c); }); })(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    cloneNode() { const c = new El(this.tagName); Object.assign(c.attrs, this.attrs); return c; }
  }
  /** 'tag', '.a.b', 'tag.a', '[attr]', '[attr="v"]' and combinations (no descendant selectors). */
  function matches(el, p) {
    const m = /^([a-z0-9]*)((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/i.exec(p);
    if (!m) return false;
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    const cls = el.cls();
    if (m[2] && !m[2].split('.').filter(Boolean).every((c) => cls.has(c))) return false;
    const attrs = m[3].match(/\[[^\]]+\]/g) || [];
    return attrs.every((a) => {
      const am = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(a);
      return am && (am[2] === undefined ? el.hasAttribute(am[1]) : el.getAttribute(am[1]) === am[2]);
    });
  }
  const body = new El('body');
  Object.assign(doc, {
    body, readyState: 'loading', activeElement: body,
    createElement: (t) => new El(t),
    createElementNS: (ns, t) => new El(t),
    createTextNode: (t) => new Text(String(t)),
    getElementById(id) {
      let hit = null;
      (function walk(n) { n.children.forEach((c) => { if (!hit && c.getAttribute('id') === id) hit = c; if (!hit) walk(c); }); })(body);
      return hit;
    },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: (s) => body.querySelectorAll(s),
    querySelector: (s) => body.querySelector(s)
  });
  return { doc, El };
}

/**
 * The built engine + UI in a vm with localStorage (window listeners are recorded in `listeners`).
 * opts.storage: a makeStorage() to use (shared between instances); opts.lsThrows: reading
 * window.localStorage throws a SecurityError (blocked storage); opts.search: the page's query
 * (?host=photopea); opts.dom: the fake DOM above as `document` (else a document that throws on
 * any access, except document.body when opts.body is set: UI.dom.isTyping compares against it).
 */
function loadLooks(opts) {
  opts = opts || {};
  for (const f of ['chimerafx-engine.js', 'chimerafx-ui.js']) {
    assert.ok(existsSync(join(BUILDER, f)), 'dist/builder/' + f + ' is missing (run: node scripts/build.mjs)');
  }
  const storage = opts.storage || makeStorage();
  const warnings = [];
  const domAccess = [];
  const listeners = [];
  const BODY = { tagName: 'BODY' };
  const dom = opts.dom ? makeDom() : null;
  const document = dom ? dom.doc : new Proxy({}, {
    get(t, key) {
      if (typeof key === 'symbol') return undefined;
      if (key === 'readyState') return 'loading';
      if (key === 'addEventListener') return () => {};
      if (key === 'body' && opts.body) return BODY;
      domAccess.push('document.' + key);
      throw new Error('DOM access in a headless test: document.' + key);
    }
  });
  const search = opts.search || '';
  const sb = {
    console: { log: console.log, info() {}, error: console.error, warn: (...a) => warnings.push(a.join(' ')) },
    navigator: { platform: 'MacIntel', userAgent: 'node-ui-looks-test' },
    location: { search, hash: '', href: 'http://127.0.0.1:4331/ui/index.html' + search, protocol: 'http:' },
    document,
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener(type, fn) { listeners.push({ type, fn }); },
    removeEventListener(type, fn) { const i = listeners.findIndex((l) => l.type === type && l.fn === fn); if (i >= 0) listeners.splice(i, 1); },
    setTimeout(fn, ms) { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t; },
    clearTimeout,
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64')
  };
  if (opts.lsThrows) Object.defineProperty(sb, 'localStorage', { get() { throw securityError(); } });
  else sb.localStorage = storage;
  sb.window = sb;
  sb.self = sb;
  vm.createContext(sb);
  for (const f of ['chimerafx-engine.js', 'chimerafx-ui.js']) {
    vm.runInContext(readFileSync(join(BUILDER, f), 'utf8'), sb, { filename: relative(ROOT, join(BUILDER, f)) });
  }
  const UI = sb.ChimeraFXUI;
  const LS = sb.ChimeraFX;
  if (dom) UI.dom.icon = () => new dom.El('svg'); // the real one parses SVG markup
  return {
    sb, UI, LS, storage, warnings, domAccess, listeners, dom,
    P: UI.presets, I: UI.presets.internal, S: UI.state,
    /** What is stored under the My Looks key (parsed), or null. */
    stored: () => { const s = storage.map.get(KEY); return s === undefined ? null : JSON.parse(s); },
    seed: (list) => storage.map.set(KEY, JSON.stringify(list)),
    /** Dispatches a window event to the recorded listeners. */
    fire: (type, ev) => listeners.filter((l) => l.type === type).map((l) => l.fn(ev))
  };
}

/** Replaces the toasts and dialogs of `env` with recorders: prompt answers `name`, confirm says yes. Returns the toasts. */
function stubUI(env, name) {
  const toasts = [];
  env.UI.dom.toast = (text, o) => { toasts.push({ kind: (o && o.kind) || 'info', text: String(text), sticky: !!(o && o.sticky) }); return { close() {}, update() {} }; };
  env.UI.dom.prompt = () => Promise.resolve(name === undefined ? 'Saved Look' : name);
  env.UI.dom.confirm = () => Promise.resolve(true);
  return toasts;
}

/** A version 2 look built with the engine of `env`: tools as [type, stage, params] in pass 0. */
function lookOf(env, name, tools, more) {
  const { LS } = env;
  const look = LS.look.create(name);
  (tools || []).forEach(([type, stage, params]) => LS.look.addTool(look, type, stage, params || {}));
  return Object.assign(look, more || {});
}

/** Two passes (exposure; grain in "Texture" at 40% screen) and a letterbox in Top. */
function stackedLook(env, name) {
  const { LS } = env;
  const look = lookOf(env, name, [['exposure', 'subject', { stops: 0.3 }]]);
  const up = LS.look.addPass(look, { name: 'Texture', opacity: 0.4, blend: 'screen', source: 'previous' });
  LS.look.addTool(look, 'grain', 'post', { amount: 0.4 }, null, { passId: up.id });
  LS.look.addTool(look, 'letterbox', 'top', {});
  return look;
}

test('My Looks: stored looks read as version 2, "My Looks" means Unfiled, ids stay unique, reading writes nothing', async () => {
  const env = loadLooks();
  const { P, I, LS, storage } = env;
  const film = stackedLook(env, 'Night Film');
  film.category = 'Film';
  const seed = [
    // Version 1 (0.1.x), with the category every older build forced onto saved looks.
    { format: 'gfxr.look', version: 1, name: 'Old Warm', category: 'My Looks', notes: 'from 0.1', strength: 0.8,
      tools: [{ id: 't_a', type: 'exposure', stage: 'subject', enabled: true, params: { stops: 0.5 } }], userLookId: 'u_l_old00001', savedAt: 1000 },
    Object.assign(LS.look.clone(film), { userLookId: 'u_l_film0001', savedAt: 3000, createdAt: 2000 }),
    Object.assign(lookOf(env, 'Spaced'), { category: '  My   Looks ', userLookId: 'u_l_film0001', savedAt: 4000 }), // a duplicate id
    Object.assign(lookOf(env, 'No Id'), { category: '  Portraits ' }),
    42, null, 'junk', [1, 2]
  ];
  env.seed(seed);
  const before = storage.getItem(KEY);
  await P.reload();
  assert.equal(I.state(), 'ok');
  assert.equal(storage.getItem(KEY), before, 'reading the list writes nothing');
  assert.equal(storage.writes, 0);

  const list = plain(P.list());
  assert.deepEqual(list.map((l) => l.name), ['Old Warm', 'Night Film', 'Spaced', 'No Id'], 'the stored order; entries that are not looks are dropped');
  assert.deepEqual(list.map((l) => l.category), ['', 'Film', '', 'Portraits'], '"My Looks" (older builds) reads as Unfiled; folder names are trimmed');
  const recs = I.records();
  const old = recs[0];
  assert.equal(old.format, 'chimerafx.look');
  assert.equal(old.version, 2);
  assert.ok(!('tools' in old), 'a version 1 chain becomes a pass');
  assert.equal(old.passes.length, 1);
  assert.equal(old.passes[0].name, 'Base');
  assert.equal(old.passes[0].tools[0].id, 't_a');
  assert.deepEqual([old.userLookId, old.savedAt, old.createdAt, old.notes, old.strength], ['u_l_old00001', 1000, 1000, 'from 0.1', 0.8]);
  assert.equal(recs[1].createdAt, 2000);
  const ids = recs.map((r) => r.userLookId);
  assert.equal(new Set(ids).size, ids.length, 'every record has its own id');
  assert.equal(ids[1], 'u_l_film0001', 'the first one keeps it');
  assert.match(ids[2], /^u_l_[a-z0-9]{8}$/, 'a repeated id is replaced');
  assert.match(ids[3], /^u_l_[a-z0-9]{8}$/, 'a missing id is made');
  assert.deepEqual(env.domAccess, [], 'the data layer touches no DOM');
});

test('My Looks: entries this build can\'t fully read are kept verbatim, never shown, and mentioned once', async () => {
  const env = loadLooks();
  const { P, I, LS } = env;
  const toasts = stubUI(env);
  const pass = (tools, more) => Object.assign({ id: 'p_' + Math.random().toString(36).slice(2, 8), name: 'Base', tools: tools || [] }, more || {});
  const kept = [
    // A newer format version (with parts this build doesn't know), as tests/ui-looks used to monkeypatch it.
    { format: 'chimerafx.look', version: 9, name: 'From the future', passes: [], whatever: { x: 1 } },
    { format: 'chimerafx.look', version: 3, name: 'Version 3', passes: [pass([{ type: 'exposure', stage: 'subject', params: { stops: 1 } }], { masks: [{ kind: 'luma' }] })], userLookId: 'u_l_v3', savedAt: 7 },
    { format: 'someone.else', version: 1, name: 'Other format', tools: [] },
    { format: 'chimerafx.look', version: 2, name: 'Unknown tool', passes: [pass([{ id: 't_h', type: 'hologram', stage: 'post', params: { x: 1 } }, { id: 't_e', type: 'exposure', stage: 'subject', params: { stops: 0.1 } }])], top: { tools: [] } },
    { format: 'chimerafx.look', version: 2, name: 'Unknown in Top', passes: [pass()], top: { tools: [{ type: 'aiSky', params: {} }] } },
    { format: 'gfxr.look', version: 1, name: 'Old with unknown', tools: [{ type: 'teleport', stage: 'post' }] },
    { format: 'chimerafx.look', version: 2, name: 'Forty passes', passes: Array.from({ length: 40 }, (_, i) => pass([], { name: 'P' + i })) },
    null, 'x', 42, [], [1, 2]
  ];
  const fine = Object.assign(lookOf(env, 'Fine', [['fade', 'post', { amount: 0.2 }]]), { userLookId: 'u_l_fine0001', savedAt: 5 });
  env.seed([kept[0], fine].concat(kept.slice(1)));
  const texts = kept.map((k) => JSON.stringify(k));
  await P.reload();
  assert.equal(I.state(), 'ok');
  assert.deepEqual(plain(P.list()).map((l) => l.name), ['Fine'], 'only the look this build reads fully is listed');
  assert.deepEqual(kept.slice(0, 7).map((k) => I.keptWhy(k)), ['version', 'version', 'format', 'tools', 'tools', 'tools', 'passes']);
  assert.deepEqual(kept.slice(7).map((k) => I.keptWhy(k)), ['not a look', 'not a look', 'not a look', 'not a look', 'not a look']);
  assert.equal(I.keptWhy(fine), '');
  assert.deepEqual(toasts, [{ kind: 'info', text: '7 saved looks were made with a newer ChimeraFX. They’re kept, but this version can’t show them.', sticky: false }],
    'one info toast; entries that are not looks are kept silently');
  assert.equal(env.storage.writes, 0, 'reading writes nothing');

  await I.rename('u_l_fine0001', 'Still fine');
  const stored = env.stored();
  assert.equal(stored[0].name, 'Still fine');
  assert.deepEqual(stored.slice(1).map((k) => JSON.stringify(k)), texts, 'every kept entry is written back byte for byte, in its order');
  await I.save(lookOf(env, 'x', [['grain', 'post', {}]]), 'Another');
  await I.remove('u_l_fine0001');
  assert.deepEqual(env.stored().slice(1).map((k) => JSON.stringify(k)), texts, 'and after a save and a delete');

  // Reading again (Try again, another window) says nothing more this session.
  await P.reload();
  assert.equal(toasts.length, 1);
  // One newer look: the singular.
  const one = loadLooks();
  const t1 = stubUI(one);
  one.seed([kept[1]]);
  await one.P.reload();
  assert.deepEqual(t1.map((t) => t.text), ['1 saved look was made with a newer ChimeraFX. It’s kept, but this version can’t show it.']);

  // A look that normalize can't read at all (it throws) is kept as it was too.
  const env2 = loadLooks();
  const broken = { format: 'chimerafx.look', version: 2, name: 'Throws', passes: [] };
  env2.seed([Object.assign(lookOf(env2, 'Fine'), { userLookId: 'u_l_fine0001', savedAt: 5 }), broken]);
  const normalize = env2.LS.look.normalize;
  env2.LS.look.normalize = function (input) {
    if (input && input.name === 'Throws') throw new Error('unknown format version');
    return normalize.apply(this, arguments);
  };
  try { await env2.P.reload(); } finally { env2.LS.look.normalize = normalize; }
  assert.deepEqual(plain(env2.P.list()).map((l) => l.name), ['Fine']);
  assert.ok(env2.warnings.some((w) => /could not be read/.test(w)), 'it is reported on the console');
  await env2.I.rename('u_l_fine0001', 'Still fine');
  assert.deepEqual(env2.stored()[1], broken, 'written back untouched');
});

test('My Looks: folders A-Z, sections with Unfiled last, the current spelling of a folder wins', async () => {
  const env = loadLooks();
  const { P, I, S } = env;
  S.init(null);
  await P.reload();
  const save = (name, folder) => I.save(lookOf(env, name, [['exposure', 'subject', { stops: 0.1 }]]), name, { folder });
  await save('A', 'Portraits');
  await save('B', '');
  await save('C', 'Film 10');
  await save('D', 'Film 2');
  await save('E', 'film 2');           // an existing folder, other case: joins it
  await save('F', 'My Looks');         // the legacy name means Unfiled
  const recs = I.records();
  assert.deepEqual(Array.from(I.foldersOf(recs)), ['Film 2', 'Film 10', 'Portraits'], 'A-Z, numbers in order, one spelling per folder');
  assert.deepEqual(plain(P.list()).map((l) => [l.name, l.category]), [['F', ''], ['E', 'Film 2'], ['D', 'Film 2'], ['C', 'Film 10'], ['B', ''], ['A', 'Portraits']]);
  const groups = plain(I.groupsOf(recs)).map((g) => [g.folder, g.looks.map((r) => r.name)]);
  assert.deepEqual(groups, [['Film 2', ['E', 'D']], ['Film 10', ['C']], ['Portraits', ['A']], ['', ['F', 'B']]], 'sections: folders A-Z, then Unfiled, each newest first');
  assert.deepEqual(plain(I.groupsOf(recs.filter((r) => r.category))).map((g) => g.folder), ['Film 2', 'Film 10', 'Portraits'], 'no Unfiled section without unfiled looks');

  const e = recs.find((r) => r.name === 'E');
  const moved = await I.move(e.userLookId, ' portraits ');
  assert.equal(moved.category, 'Portraits', 'moving into an existing folder uses its spelling');
  assert.equal(I.find(e.userLookId), moved, 'the record is replaced (a failed write can go back to the old one)');
  assert.equal(e.category, 'Film 2', 'the old record is not edited');
  await I.move(e.userLookId, 'Archive');
  assert.equal(I.find(e.userLookId).category, 'Archive', 'a new folder');
  await I.move(e.userLookId, '');
  assert.equal(I.find(e.userLookId).category, '', 'out of any folder');
  await I.move(e.userLookId, 'My Looks');
  assert.equal(I.find(e.userLookId).category, '');
  assert.deepEqual(env.stored().map((l) => l.category), plain(P.list()).map((l) => l.category), 'every change is stored');
});

test('My Looks: search looks through the name, folder, notes and the tools of every pass and Top', async () => {
  const env = loadLooks();
  const { I, LS, S } = env;
  const look = stackedLook(env, 'Midnight');
  look.category = 'Night work';
  look.notes = 'For the rooftop scenes';
  const lut = LS.lutLibrary.list()[0];
  LS.look.addTool(look, 'lut', 'post', { lut: LS.lutLibrary.ref(lut.id) });
  const rec = I.storable(look);
  const m = (q) => I.matches(rec, q);
  assert.equal(m(''), true);
  assert.equal(m('   '), true);
  assert.equal(m('midnight'), true, 'the name');
  assert.equal(m('night work'), true, 'the folder');
  assert.equal(m('rooftop'), true, 'the notes');
  assert.equal(m('grain'), true, 'a tool of the second pass (Film Grain)');
  assert.equal(m('GRAIN'), true, 'any case');
  assert.equal(m('film grain'), true, 'every word must match');
  assert.equal(m('letterbox'), true, 'a tool in Top');
  assert.equal(m('exposure'), true);
  assert.equal(m(lut.name.toLowerCase()), true, 'the title of a built-in LUT');
  assert.equal(m('glow'), false);
  assert.equal(m('grain glow'), false, 'all words, not any');
  assert.equal(S.toolName(LS.look.allTools(rec).find((t) => t.type === 'grain')), 'Film Grain');
  // Pass names: a renamed pass finds its look.
  assert.equal(m('texture'), true, 'the name of the second pass');
  const mist = stackedLook(env, 'Evening');
  LS.look.addPass(mist, { name: 'Glow Mist', opacity: 0.5 });
  assert.equal(I.matches(I.storable(mist), 'glow mist'), true, 'a pass named "Glow Mist"');
  assert.equal(I.matches(I.storable(mist), 'mist evening'), true);
  // The names the app gives passes by itself ('Base', 'Pass 3') say nothing about a look: with
  // them, "base" would list every saved look.
  assert.equal(m('base'), false, 'the default "Base" pass');
  const numbered = lookOf(env, 'Plain', [['fade', 'post', {}]]);
  LS.look.addPass(numbered, { name: LS.look.nextPassName(numbered), opacity: 0.5 });
  assert.deepEqual(Array.from(numbered.passes, (p) => p.name), ['Base', 'Pass 2']);
  assert.equal(I.matches(I.storable(numbered), 'pass'), false, '"Pass 2"');
  assert.equal(I.matches(I.storable(numbered), 'base'), false);
  numbered.passes[1].name = 'Base Glow';
  assert.equal(I.matches(I.storable(numbered), 'base'), true, 'a pass the user named finds its look');
});

test('My Looks: getLook returns a version 2 copy without the My Looks fields; changing it changes nothing', async () => {
  const env = loadLooks();
  const { P, I } = env;
  await P.reload();
  const saved = await I.save(stackedLook(env, 'Copy Me'), 'Copy Me', { folder: 'Film' });
  const id = saved.userLookId;
  const before = JSON.stringify(I.find(id));
  const a = P.getLook(id);
  assert.equal(a.format, 'chimerafx.look');
  assert.equal(a.version, 2);
  assert.equal(a.name, 'Copy Me');
  assert.equal(a.category, 'Film');
  for (const k of ['userLookId', 'savedAt', 'createdAt']) assert.ok(!(k in a), 'no ' + k);
  assert.equal(a.passes.length, 2);
  assert.equal(a.top.tools[0].type, 'letterbox');
  // Change everything that can be changed.
  a.name = 'Changed';
  a.passes[1].opacity = 1;
  a.passes[1].tools[0].params.amount = 1;
  a.passes.push(a.passes[0]);
  a.top.tools.length = 0;
  assert.equal(JSON.stringify(I.find(id)), before, 'the saved look is untouched');
  const b = P.getLook(id);
  assert.notEqual(b, a, 'a fresh copy every time');
  assert.equal(b.passes.length, 2);
  assert.equal(b.passes[1].tools[0].params.amount, 0.4);
  assert.equal(P.getLook('u_l_nothing0'), null);
  assert.equal(P.getLook(null), null);
});

test('My Looks: list() is newest first with "N passes · N tools"; Save over a name and Update keep the place', async () => {
  const env = loadLooks();
  const { P, I, LS } = env;
  await P.reload();
  const a = await I.save(lookOf(env, 'x', [['exposure', 'subject', { stops: 0.2 }]]), 'Alpha');
  const b = await I.save(lookOf(env, 'x', [['contrast', 'subject', { amount: 0.2 }]]), 'Bravo');
  const three = stackedLook(env, 'x');
  LS.look.addPass(three, { name: 'Third' });
  const c = await I.save(three, 'Charlie', { folder: 'Film' });
  let list = plain(P.list());
  assert.deepEqual(list.map((l) => l.name), ['Charlie', 'Bravo', 'Alpha'], 'newest first');
  assert.deepEqual(list[0], { id: c.userLookId, name: 'Charlie', category: 'Film', savedAt: c.savedAt, text: '3 passes · 3 tools' });
  assert.equal(list[2].text, '1 tool', 'one pass: just the tools');
  assert.equal(typeof list[1].savedAt, 'number');

  // Update: the current look's passes, Top and strength; name, folder, id, creation time and place kept.
  const upd = lookOf(env, 'Something else', [['fade', 'post', { amount: 0.3 }], ['grain', 'post', {}]], { strength: 0.6, notes: 'new notes' });
  const createdA = a.createdAt;
  const u = await I.update(a.userLookId, upd);
  list = plain(P.list());
  assert.deepEqual(list.map((l) => l.name), ['Charlie', 'Bravo', 'Alpha'], 'Update keeps the position');
  assert.equal(u.userLookId, a.userLookId);
  assert.equal(u.name, 'Alpha');
  assert.equal(u.createdAt, createdA);
  assert.ok(u.savedAt >= createdA);
  assert.equal(u.strength, 0.6);
  assert.equal(u.notes, 'new notes');
  assert.deepEqual(Array.from(LS.look.allTools(u), (t) => t.type), ['fade', 'grain']);
  assert.notEqual(I.find(a.userLookId), a, 'Update replaces the record (thumbnails are keyed on it)');

  // Save with the name of a saved look (after the user agreed to replace it): same place, id and folder.
  const r = await I.save(lookOf(env, 'y', [['saturation', 'post', {}]]), 'Charlie', { replaceId: c.userLookId, folder: 'Elsewhere' });
  assert.equal(r.userLookId, c.userLookId);
  assert.equal(r.category, 'Film', 'the record keeps its folder');
  assert.equal(r.createdAt, c.createdAt);
  assert.deepEqual(plain(P.list()).map((l) => l.name), ['Charlie', 'Bravo', 'Alpha']);
  assert.deepEqual(env.stored().map((l) => l.name), ['Charlie', 'Bravo', 'Alpha'], 'stored in display order');
  assert.ok(env.stored().every((l) => typeof l.userLookId === 'string' && typeof l.savedAt === 'number' && typeof l.createdAt === 'number' && l.version === 2));
  assert.equal(b.name, 'Bravo');
});

test('My Looks: Duplicate makes a unique "copy" at the top; Rename refuses a name another look has; Delete', async () => {
  const env = loadLooks();
  const { P, I } = env;
  await P.reload();
  const warm = await I.save(lookOf(env, 'w', [['warmCool', 'post', { temperature: 20 }]]), 'Warm', { folder: 'Film' });
  const d1 = await I.duplicate(warm.userLookId);
  assert.equal(d1.name, 'Warm copy');
  assert.notEqual(d1.userLookId, warm.userLookId);
  assert.equal(d1.category, 'Film', 'same folder');
  assert.equal(JSON.stringify(d1.passes), JSON.stringify(warm.passes), 'same look');
  assert.equal(plain(P.list())[0].id, d1.userLookId, 'at the top: newest first');
  const d2 = await I.duplicate(warm.userLookId);
  assert.equal(d2.name, 'Warm copy 2');
  const d3 = await I.duplicate(d1.userLookId);
  assert.equal(d3.name, 'Warm copy 3', 'a copy of a copy counts on');
  assert.equal(I.copyName('Grade', {}), 'Grade copy');
  assert.equal(I.copyName('Grade copy 7', {}), 'Grade copy');
  assert.equal(I.copyName('Grade', { 'grade copy': true }), 'Grade copy 2');

  await assert.rejects(I.rename(d1.userLookId, 'warm'), /already called “Warm”\./, 'case-insensitive, like Save; the message spells the other look\'s name as it is');
  await assert.rejects(I.rename(d1.userLookId, '   '), /Give the look a name/);
  assert.equal(I.find(d1.userLookId).name, 'Warm copy', 'nothing changed');
  await I.rename(d1.userLookId, '  WARM   copy ');
  assert.equal(I.find(d1.userLookId).name, 'WARM copy', 'its own name in another case is fine (trimmed, single spaces)');
  await I.rename(d1.userLookId, 'Cold');
  assert.equal(env.stored().find((l) => l.userLookId === d1.userLookId).name, 'Cold');
  assert.equal(I.nameError('cold', warm.userLookId), 'A saved look is already called “Cold”.');
  assert.equal(I.nameError('cold', d1.userLookId), '');
  assert.equal(I.numberedName('Warm', { warm: true }), 'Warm (2)');
  assert.equal(I.numberedName('Warm', { warm: true, 'warm (2)': true }), 'Warm (3)');
  assert.equal(I.numberedName('Warm (2)', { warm: true, 'warm (2)': true }), 'Warm (3)');
  assert.equal(I.numberedName('Fresh', { warm: true }), 'Fresh');

  await I.remove(d2.userLookId);
  assert.ok(!plain(P.list()).some((l) => l.id === d2.userLookId));
  assert.ok(!env.stored().some((l) => l.userLookId === d2.userLookId));
  assert.equal(P.getLook(d2.userLookId), null);
  await assert.rejects(I.remove(d2.userLookId), /no longer in My Looks/);
});

test('My Looks: a copy or a numbered import of a long name stays within 120 characters, so a reload keeps it apart from the original', async () => {
  const storage = makeStorage();
  const env = loadLooks({ storage });
  const { P, I, LS } = env;
  await P.reload();
  // 119 characters, with a surrogate pair (an emoji) where the suffix makes room: a cut there
  // must not leave half of it behind.
  const long = 'a'.repeat(114) + '\u{1F600}' + 'bbb';
  assert.equal(long.length, 119);
  const loneHalf = /[\ud800-\udbff](?![\udc00-\udfff])|(^|[^\ud800-\udbff])[\udc00-\udfff]/;
  const fits = (name, what) => {
    assert.ok(name.length <= 120, what + ' is at most 120 characters (' + name.length + ')');
    assert.ok(!loneHalf.test(name), what + ' keeps whole characters');
    assert.equal(LS.look.normalize({ name, passes: [] }).look.name, name, what + ' is unchanged by the 120-character cut of a reload');
  };

  const orig = await I.save(lookOf(env, 'x', [['exposure', 'subject', { stops: 0.4 }]]), long);
  assert.equal(orig.name, long);
  const d1 = await I.duplicate(orig.userLookId);
  fits(d1.name, 'the copy');
  assert.match(d1.name, / copy$/);
  const d2 = await I.duplicate(orig.userLookId);
  fits(d2.name, 'the second copy');
  assert.match(d2.name, / copy 2$/);
  const d3 = await I.duplicate(d1.userLookId);
  fits(d3.name, 'a copy of the copy');
  assert.match(d3.name, / copy 3$/);
  const n2 = I.numberedName(long, { [long.toLowerCase()]: true });
  fits(n2, 'a numbered name');
  assert.match(n2, / \(2\)$/);

  // An import of the same look: "(2)" at the end, inside the limit.
  const res = await I.importText(I.packText([I.find(orig.userLookId)]), 'pack.cfxlooks');
  assert.equal(res.renamed, 1);
  fits(res.added[0].name, 'the imported clash');
  assert.match(res.added[0].name, / \(2\)$/);

  // A reload (normalize cuts names at 120 characters) keeps every name its own.
  const names = plain(P.list()).map((l) => l.name);
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, names.length, 'distinct before a reload');
  const again = loadLooks({ storage });
  await again.P.reload();
  const after = plain(again.P.list()).map((l) => l.name);
  assert.deepEqual(after, names, 'the same names after a reload');
  assert.equal(new Set(after.map((n) => n.toLowerCase())).size, after.length, 'distinct after a reload');
});

test('My Looks: a look pack round trip: built-in LUTs travel with a baked copy and come back as references', async () => {
  const env = loadLooks();
  const { P, I, LS, S } = env;
  S.init(null);
  await P.reload();
  const entry = LS.lutLibrary.list()[0];
  const ref = plain(LS.lutLibrary.ref(entry.id));
  const look = stackedLook(env, 'x');
  LS.look.addTool(look, 'lut', 'post', { lut: LS.lutLibrary.portable(LS.lutLibrary.ref(entry.id), 17), strength: 0.7 });
  look.strength = 0.9;
  const saved = await I.save(look, 'Teal Night', { folder: 'Film' });
  const lutOf = (l) => plain(LS.look.allTools(l).find((t) => t.type === 'lut').params.lut);
  assert.deepEqual(lutOf(saved), ref, 'My Looks keeps a built-in LUT as a bare reference (the baked copy dropped)');
  await I.save(lookOf(env, 'y', [['fade', 'post', { amount: 0.2 }]]), 'Plain');

  const text = I.packText();
  const pack = JSON.parse(text);
  assert.equal(pack.format, 'chimerafx.lookpack');
  assert.equal(pack.version, 1);
  assert.ok(!isNaN(Date.parse(pack.exportedAt)), 'exportedAt is a date');
  assert.deepEqual(pack.looks.map((l) => l.name), ['Plain', 'Teal Night'], 'display order');
  for (const l of pack.looks) {
    for (const k of ['userLookId', 'savedAt', 'createdAt']) assert.ok(!(k in l), 'a pack look has no ' + k);
    assert.equal(l.format, 'chimerafx.look');
  }
  assert.equal(pack.looks[1].category, 'Film', 'the folder travels');
  const portable = lutOf(pack.looks[1]);
  assert.equal(portable.builtin, ref.builtin);
  assert.equal(portable.v, ref.v);
  assert.equal(portable.size, 33, 'baked at 33³');
  assert.equal(typeof portable.b64, 'string');
  assert.ok(portable.b64.length > 1000);
  assert.deepEqual(lutOf(I.find(saved.userLookId)), ref, 'exporting leaves the saved look as it was');
  assert.equal(I.PACK_NAME, 'ChimeraFX Looks.cfxlooks');

  // Back into the same My Looks: clashing names are numbered, ids are new, LUTs compact again, nothing is loaded.
  const current = JSON.stringify(S.look);
  const res = await I.importText(text, 'ChimeraFX Looks.cfxlooks');
  assert.deepEqual(plain(res.added).map((r) => r.name), ['Plain (2)', 'Teal Night (2)']);
  assert.equal(res.renamed, 2);
  assert.deepEqual(plain(res.skipped), []);
  assert.deepEqual(plain(P.list()).map((l) => l.name), ['Plain (2)', 'Teal Night (2)', 'Plain', 'Teal Night'], 'imported looks go to the top, in the pack\'s order');
  const back = res.added[1];
  assert.notEqual(back.userLookId, saved.userLookId);
  assert.equal(back.category, 'Film');
  assert.deepEqual(lutOf(back), ref, 'a built-in this build has comes back as a bare reference');
  assert.equal(LS.look.fingerprint(back), LS.look.fingerprint(I.find(saved.userLookId)), 'it renders the same');
  assert.equal(JSON.stringify(S.look), current, 'importing loads nothing');
  assert.deepEqual(env.stored().map((l) => l.name), ['Plain (2)', 'Teal Night (2)', 'Plain', 'Teal Night'], 'stored');
  assert.equal(I.importMessage(res), 'Imported 2 looks · 2 renamed (the name was taken)');

  // Into an empty My Looks (another computer): same names, same render.
  const other = loadLooks();
  await other.P.reload();
  const res2 = await other.I.importText(text, 'pack.json');
  assert.deepEqual(plain(res2.added).map((r) => r.name), ['Plain', 'Teal Night']);
  assert.equal(res2.renamed, 0);
  assert.equal(other.LS.look.fingerprint(other.P.getLook(res2.added[1].userLookId)), LS.look.fingerprint(P.getLook(saved.userLookId)));
  assert.deepEqual(plain(other.P.list()).map((l) => l.category), ['', 'Film']);
});

test('My Looks: importing one version 1 look, a list, and files that hold no looks', async () => {
  const env = loadLooks();
  const { P, I } = env;
  await P.reload();
  const v1 = { format: 'gfxr.look', version: 1, name: 'Desert', category: 'My Looks', strength: 1,
    tools: [{ type: 'exposure', stage: 'subject', params: { stops: 0.4 } }, { type: 'warmCool', stage: 'post', params: { temperature: 25 } }] };
  const res = await I.importText(JSON.stringify(v1), 'desert.gfxrlook');
  assert.equal(res.added.length, 1);
  const rec = res.added[0];
  assert.equal(rec.name, 'Desert');
  assert.equal(rec.category, '', '"My Looks" is Unfiled');
  assert.equal(rec.format, 'chimerafx.look');
  assert.equal(rec.version, 2);
  assert.ok(!('tools' in rec));
  assert.equal(rec.passes.length, 1);
  assert.deepEqual(plain(rec.passes[0].tools).map((t) => t.type), ['exposure', 'warmCool']);
  assert.equal(I.importMessage(res), 'Imported “Desert”');

  // A pack with a look, something else and a number: the look comes in, the rest is skipped.
  const pack = { format: 'chimerafx.lookpack', version: 1, looks: [{ format: 'chimerafx.look', version: 2, name: 'Fine', passes: [{ tools: [] }] }, { hello: 1, name: 'Nope' }, 42] };
  const res2 = await I.importText(JSON.stringify(pack), 'mixed.cfxlooks');
  assert.deepEqual(plain(res2.added).map((r) => r.name), ['Fine']);
  assert.deepEqual(plain(res2.skipped), [{ name: 'Nope', reason: 'not a look' }, { name: 'Look 3', reason: 'not a look' }]);
  assert.equal(I.importMessage(res2), 'Imported “Fine” · 2 skipped (not looks)');
  // A bare list of looks (what the storage key holds) works too; unknown tools are reported.
  const res3 = await I.importText(JSON.stringify([{ name: 'Listed', tools: [{ type: 'noSuchTool', stage: 'post' }] }]), 'list.json');
  assert.deepEqual(plain(res3.added).map((r) => r.name), ['Listed']);
  assert.ok(res3.warnings.some((w) => /noSuchTool/.test(w)));

  await assert.rejects(I.importText('not json at all', 'notes.txt'), /“notes\.txt” is not a look or a look pack/);
  await assert.rejects(I.importText('{"hello": 1}', 'x.json'), /is not a ChimeraFX look or look pack/);
  await assert.rejects(I.importText('{"format": "chimerafx.lookpack", "version": 1}', 'empty.cfxlooks'), /a look pack without looks/);
  await assert.rejects(I.importText('{"format": "someone.else", "tools": []}', 'other.json'), /is not a ChimeraFX look/);
  const res4 = await I.importText(JSON.stringify({ format: 'chimerafx.lookpack', version: 1, looks: [] }), 'none.cfxlooks');
  assert.equal(res4.added.length, 0);
  assert.equal(I.importMessage(res4), 'No looks imported');
  assert.deepEqual(plain(P.list()).map((l) => l.name), ['Listed', 'Fine', 'Desert']);
});

test('My Looks: dragging a card sets the drag payload; the passes stack the look by value', async () => {
  const env = loadLooks();
  const { P, I, S, LS } = env;
  S.init(null);
  await P.reload();
  const rec = await I.save(stackedLook(env, 'x'), 'Warm Stack');
  const id = rec.userLookId;
  const calls = [];
  const dt = { effectAllowed: 'none', dropEffect: 'none', setData(type, value) { calls.push([type, value]); } };
  const events = [];
  S.on('drag', (d) => events.push(plain(d)));
  const payload = I.startDrag(rec, { dataTransfer: dt });
  const want = { kind: 'look', lookId: id, name: 'Warm Stack', stages: [] };
  assert.deepEqual(plain(payload), want);
  assert.deepEqual(plain(S.drag), want, 'S.drag holds the payload (zones neither dim nor take kind "look")');
  assert.equal(dt.effectAllowed, 'copy');
  assert.deepEqual(calls, [['text/plain', 'chimerafx-look:' + id], ['application/x-chimerafx-look', id]]);
  assert.equal(I.DRAG_MIME, 'application/x-chimerafx-look');
  assert.deepEqual(events, [want], "a 'drag' event");
  I.endDrag();
  assert.equal(S.drag, null, 'dragend clears it');
  assert.deepEqual(events[1], null);

  // An engine that refuses custom types still gets the payload.
  I.startDrag(rec, { dataTransfer: { setData() { throw new Error('no custom types'); } } });
  assert.equal(S.drag.lookId, id);
  I.endDrag();

  // The consumer's side: S.addLookAsPass(UI.presets.getLook(id)) adds passes; the saved look is untouched.
  const before = JSON.stringify(I.find(id));
  const added = S.addLookAsPass(P.getLook(S.drag ? S.drag.lookId : id));
  assert.equal(added.length, 3, 'a two-pass look with a Top tool stacks as its two passes and a "Top · …" pass');
  assert.equal(S.look.passes.length, 4);
  added[0].opacity = 0.123;
  assert.equal(JSON.stringify(I.find(id)), before, 'stacking copies the look');
  assert.equal(LS.look.passOpacity(I.find(id).passes[0]), 1);
});

test('My Looks: text fields refuse a dragged card, so its text payload is never typed into one', async () => {
  const env = loadLooks({ body: true });
  const { P, I, S } = env;
  S.init(null);
  await P.reload();
  const rec = await I.save(lookOf(env, 'x', [['fade', 'post', { amount: 0.2 }]]), 'Dragged');
  const ev = (type, target) => ({
    type, target, prevented: false, dataTransfer: { dropEffect: 'copy' },
    preventDefault() { this.prevented = true; }
  });
  const search = { tagName: 'INPUT', type: 'search' };
  I.startDrag(rec, { dataTransfer: { setData() {} } });
  const over = ev('dragover', search);
  I.refuseLookDrop(over);
  assert.equal(over.prevented, true, 'dragover on a search field: refused');
  assert.equal(over.dataTransfer.dropEffect, 'none');
  for (const target of [{ tagName: 'TEXTAREA' }, { tagName: 'INPUT' }, { tagName: 'DIV', isContentEditable: true }]) {
    const drop = ev('drop', target);
    I.refuseLookDrop(drop);
    assert.equal(drop.prevented, true, 'drop on a ' + target.tagName + ': the text is not inserted');
  }
  for (const target of [{ tagName: 'DIV' }, { tagName: 'INPUT', type: 'checkbox' }, { tagName: 'BUTTON' }]) {
    const e = ev('dragover', target);
    I.refuseLookDrop(e);
    assert.equal(e.prevented, false, 'a ' + target.tagName + ' is left to its own handlers (the passes take the look)');
    assert.equal(e.dataTransfer.dropEffect, 'copy');
  }
  I.endDrag();
  const after = ev('drop', search);
  I.refuseLookDrop(after);
  assert.equal(after.prevented, false, 'no saved look being dragged: nothing to refuse');
  S.setDrag({ kind: 'move', id: 't_x', type: 'fade', stages: ['post'], name: 'Fade' });
  const tool = ev('drop', search);
  I.refuseLookDrop(tool);
  assert.equal(tool.prevented, false, 'tool drags are not this guard\'s business');
  S.setDrag(null);
  assert.deepEqual(env.domAccess, []);
});

test('My Looks: card keys also work from its "…" button; the footer keeps its height (source checks)', () => {
  const src = readFileSync(join(ROOT, 'ui', 'src', '80-presets.js'), 'utf8');
  // A click leaves focus on the "…" button: Delete there must delete the look (after a confirm),
  // not fall through to the chain's Delete shortcut, which removes the selected tool.
  assert.match(src, /var onMore = ev\.target === more;\s*if \(\(ev\.target !== el && !onMore\) \|\|/, 'the card\'s keydown handles its "…" button too');
  assert.match(src, /if \(k === 'Enter' \|\| k === ' '\) \{ if \(onMore\) return;/, 'Enter / Space still press the "…" button');
  assert.match(src, /more\.addEventListener\('click', function \(ev\) \{[\s\S]{0,200}?el\.focus\(\{ preventScroll: true \}\);\s*openMenu\(e\.id, more\);/,
    'the "…" button focuses its card before the menu opens, so the menu gives focus back to the card');
  assert.match(src, /document\.addEventListener\('dragover', refuseLookDrop, true\);\s*document\.addEventListener\('drop', refuseLookDrop, true\);/, 'init installs the text-field guard');
  const css = readFileSync(join(ROOT, 'ui', 'styles.css'), 'utf8');
  const looks = css.slice(css.indexOf('/* ===== My Looks (left panel) ===== */'), css.indexOf('/* ===== Viewer ===== */'));
  assert.ok(looks.length > 100, 'the My Looks section exists');
  assert.match(looks, /\.presets-count:empty::before \{ content: "\\00a0"; \}/, 'an empty count keeps the footer one line tall');
  assert.doesNotMatch(looks, /\.presets-foot:empty/, 'the footer always holds the count, so :empty never matched it');
});

test('My Looks: nothing is written until the list was read; a failed read keeps what is stored', async () => {
  const env = loadLooks();
  const { P, I, UI } = env;
  const keep = [Object.assign(lookOf(env, 'Precious', [['fade', 'post', {}]]), { userLookId: 'u_l_precious', savedAt: 9 })];
  env.seed(keep);
  const stored = env.storage.getItem(KEY);
  const read = UI.host.storage.read;

  // Still reading (in Photoshop the read waits for the image handshake): saving waits, others are refused.
  let release;
  UI.host.storage.read = () => new Promise((r) => { release = r; });
  const reading = P.reload();
  assert.equal(I.state(), 'pending');
  assert.deepEqual(plain(I.saveState()), { disabled: true, title: 'Your saved looks are still loading…' });
  await assert.rejects(I.save(lookOf(env, 'x'), 'Too Early'), /still loading/);
  const importing = I.importText(JSON.stringify(lookOf(env, 'Queued')), 'queued.cfxlook');
  release({ state: 'ok', value: JSON.parse(stored), raw: stored });
  await reading;
  const res = await importing;
  assert.deepEqual(plain(res.added).map((r) => r.name), ['Queued'], 'an import waits for the read, then adds to what was stored');
  assert.deepEqual(env.stored().map((l) => l.name), ['Queued', 'Precious']);

  // The read fails: nothing can be written, so the stored list survives.
  env.seed(keep);
  UI.host.storage.read = () => Promise.reject(new Error('no answer from Photoshop'));
  await P.reload();
  assert.equal(I.state(), 'failed');
  assert.deepEqual(plain(P.list()), []);
  assert.ok(env.warnings.some((w) => /could not be loaded/.test(w)));
  assert.deepEqual(plain(I.saveState()), { disabled: true, title: 'Saving is off: your saved looks couldn’t be loaded' });
  await assert.rejects(I.save(lookOf(env, 'x'), 'Overwrite'), /couldn’t be loaded, so saving is off/);
  await assert.rejects(I.importText(JSON.stringify(lookOf(env, 'y')), 'y.cfxlook'), /couldn’t be loaded/);
  assert.equal(env.storage.getItem(KEY), stored, 'the stored looks are untouched');

  // Try again.
  UI.host.storage.read = read;
  await P.reload();
  assert.equal(I.state(), 'ok');
  assert.deepEqual(plain(P.list()).map((l) => l.name), ['Precious']);
});

test('My Looks: the module contract (and a dropped look pack goes to My Looks)', () => {
  const env = loadLooks();
  const P = env.P;
  for (const fn of ['init', 'saveCurrent', 'load', 'getLook', 'list', 'isPack', 'importText', 'reload', 'render']) assert.equal(typeof P[fn], 'function', 'UI.presets.' + fn);
  for (const fn of ['save', 'rename', 'update', 'duplicate', 'move', 'remove', 'importText', 'packText', 'readImport', 'matches', 'foldersOf', 'groupsOf',
    'startDrag', 'endDrag', 'dragPayload', 'state', 'records', 'sessionOnly', 'keptWhy', 'onStorage', 'takeNotes', 'saveState', 'cardClick', 'cardMeta',
    'cardTitle', 'folderMenuItems', 'failText']) assert.equal(typeof env.I[fn], 'function', 'UI.presets.internal.' + fn);
  assert.equal(typeof env.UI.host.storage.read, 'function', 'UI.host.storage.read (the detailed read My Looks uses)');
  assert.equal(env.I.state(), 'pending', 'nothing is read before init / reload');
  assert.deepEqual(plain(P.list()), []);
  assert.deepEqual(env.domAccess, []);
  const app = readFileSync(join(ROOT, 'ui', 'src', '90-app.js'), 'utf8');
  assert.match(app, /\\\.cfxlooks\$\/i\.test\(name\)[\s\S]{0,200}UI\.presets\.importText\(/, 'A.handleFile sends .cfxlooks files to UI.presets.importText');
});

// ---------------------------------------------------------------------------
// Never losing saved looks: blocked storage, memory-only writes, a full storage, unreadable data,
// another window, the session autosave
// ---------------------------------------------------------------------------
test('UI.host.storage: the detailed read tells "nothing saved" from "blocked" and "unreadable"; set resolves false for memory only', async () => {
  const st = makeStorage({ a: '[1,2]', b: '{"cut', n: 'null' });
  const env = loadLooks({ storage: st });
  const H = env.UI.host;
  assert.deepEqual(plain(await H.storage.read('a')), { state: 'ok', value: [1, 2], raw: '[1,2]' });
  assert.deepEqual(plain(await H.storage.read('b')), { state: 'unreadable', value: null, raw: '{"cut' });
  assert.deepEqual(plain(await H.storage.read('n')), { state: 'ok', value: null, raw: 'null' });
  assert.deepEqual(plain(await H.storage.read('zz')), { state: 'absent', value: null, raw: null });
  assert.equal(await H.storage.get('b'), null, 'get: unreadable still reads as nothing (settings, the session, recent colors)');
  st.failGet = () => { throw securityError(); };
  assert.deepEqual(plain(await H.storage.read('a')), { state: 'blocked', value: null, raw: null });
  assert.equal(await H.storage.get('a'), null);
  st.failGet = null;
  st.failSet = () => { throw securityError(); };
  assert.equal(await H.storage.set('k', 1), false, 'only kept in memory: resolves false');
  assert.equal(await H.storage.get('k'), 1, 'get finds it for the rest of the session');
  assert.equal((await H.storage.read('k')).state, 'absent', 'the detailed read says it is not stored');
  st.failSet = () => { throw quotaError(); };
  const err = await H.storage.set('k', 2).then(() => null, (e) => e);
  assert.ok(err && err.quota === true && /storage is full/.test(err.message), 'a full storage rejects, marked quota');
  st.failSet = null;
  assert.equal(await H.storage.set('k', 3), true);
  // The localStorage getter itself throws (a frame with blocked third-party data).
  const blocked = loadLooks({ lsThrows: true });
  assert.deepEqual(plain(await blocked.UI.host.storage.read('a')), { state: 'blocked', value: null, raw: null });
  assert.equal(await blocked.UI.host.storage.set('a', 1), false);
});

test('My Looks: when the browser refuses storage, looks are kept for the session and it says so; nothing is written', async () => {
  for (const search of ['?host=photopea', '']) {
    const storage = makeStorage({ [KEY]: '[{"name":"Stored elsewhere","tools":[]}]' });
    const env = loadLooks({ lsThrows: true, storage, search });
    const { P, I, S, UI } = env;
    assert.equal(UI.host.kind, search ? 'photopea' : 'browser');
    const toasts = stubUI(env, 'Pea Look');
    await P.reload();
    assert.equal(I.state(), 'ok', 'not "couldn’t load": My Looks works');
    assert.equal(I.sessionOnly(), true, 'session-only mode (the panel shows its notice)');
    assert.deepEqual(plain(P.list()), [], 'the list starts empty');
    S.init(lookOf(env, 'Current', [['fade', 'post', { amount: 0.3 }]]));
    const rec = await P.saveCurrent();
    assert.equal(rec.name, 'Pea Look');
    assert.deepEqual(toasts.pop(), { kind: 'warn', text: 'Saved “Pea Look” for this session', sticky: false });
    assert.deepEqual(plain(P.list()).map((l) => l.name), ['Pea Look']);
    // Rename, duplicate, delete and import work in memory.
    await I.rename(rec.userLookId, 'Renamed');
    const dup = await I.duplicate(rec.userLookId);
    await I.remove(dup.userLookId);
    await P.importText(JSON.stringify(lookOf(env, 'Imported', [['grain', 'post', {}]])), 'imported.cfxlook');
    assert.deepEqual(toasts.pop(), { kind: 'warn', text: 'Imported “Imported” · kept for this session', sticky: false });
    assert.deepEqual(plain(P.list()).map((l) => l.name), ['Imported', 'Renamed']);
    // Reading again keeps what this session has; other windows' changes are not read.
    await P.reload();
    assert.deepEqual(plain(P.list()).map((l) => l.name), ['Imported', 'Renamed']);
    assert.equal(I.onStorage({ key: KEY }), null, 'storage events are ignored');
    assert.equal(storage.writes, 0, 'localStorage is never written');
    assert.equal(storage.map.get(KEY), '[{"name":"Stored elsewhere","tools":[]}]');
  }
});

test('My Looks: a write that only reaches memory switches to session-only mode, and that save says so', async () => {
  const env = loadLooks();
  const { P, I, S } = env;
  const toasts = stubUI(env, 'Second');
  env.seed([Object.assign(lookOf(env, 'First', [['fade', 'post', {}]]), { userLookId: 'u_l_first001', savedAt: 1 })]);
  const before = env.storage.map.get(KEY);
  await P.reload();
  assert.equal(I.sessionOnly(), false);
  S.init(lookOf(env, 'Current', [['grain', 'post', {}]]));
  env.storage.failSet = () => { throw securityError(); };
  const rec = await P.saveCurrent();
  assert.ok(rec, 'the save resolves');
  assert.equal(I.sessionOnly(), true);
  assert.deepEqual(toasts.pop(), { kind: 'warn', text: 'Saved “Second” for this session', sticky: false });
  assert.deepEqual(plain(P.list()).map((l) => l.name), ['Second', 'First'], 'listed for this session');
  env.storage.failSet = null;
  await I.rename('u_l_first001', 'First renamed');
  assert.equal(env.storage.writes, 0, 'from then on nothing is written, even when storage would take it');
  assert.equal(env.storage.map.get(KEY), before, 'so a later write can’t replace what is stored');
});

test('My Looks: a full storage undoes the change and names the look; the list counts only what is stored', async () => {
  const env = loadLooks();
  const { P, I, S, LS } = env;
  const toasts = stubUI(env, 'Big Look');
  const a = Object.assign(lookOf(env, 'Alpha', [['fade', 'post', {}]]), { userLookId: 'u_l_alpha001', savedAt: 2, category: 'Film' });
  const b = Object.assign(lookOf(env, 'Bravo', [['grain', 'post', {}]]), { userLookId: 'u_l_bravo001', savedAt: 1 });
  env.seed([a, b]);
  const before = env.storage.map.get(KEY);
  await P.reload();
  S.init(lookOf(env, 'Current', [['exposure', 'subject', { stops: 0.2 }]]));
  env.storage.failSet = (k) => { if (k === KEY) throw quotaError(); };
  const names = () => plain(P.list()).map((l) => l.name);
  const FULL = ': browser storage is full. Looks with a loaded .cube LUT are large — keep them as files with Export look….';

  assert.equal(await P.saveCurrent(), null, 'Save resolves null');
  assert.deepEqual(toasts.pop(), { kind: 'error', text: 'Couldn’t save “Big Look”' + FULL, sticky: false });
  assert.equal(I.sessionOnly(), false, 'a full storage is an error, not session-only mode');
  assert.deepEqual(names(), ['Alpha', 'Bravo'], 'the look that wasn’t stored is not listed (the footer still counts 2)');
  assert.equal(S.look.userLookId, undefined, 'the current look is not marked as saved');

  const err = await I.save(lookOf(env, 'x', [['fade', 'post', {}]]), 'Data').then(() => null, (e) => e);
  assert.equal(err.quota, true, 'storage-full errors are marked');
  await assert.rejects(I.rename('u_l_alpha001', 'Renamed'), /storage is full/);
  assert.equal(I.find('u_l_alpha001').name, 'Alpha', 'a failed rename is undone');
  await assert.rejects(I.remove('u_l_bravo001'), /storage is full/);
  assert.deepEqual(names(), ['Alpha', 'Bravo'], 'a failed delete is undone');
  await assert.rejects(I.move('u_l_alpha001', 'Elsewhere'), /storage is full/);
  assert.equal(I.find('u_l_alpha001').category, 'Film', 'a failed move is undone');
  await assert.rejects(I.duplicate('u_l_alpha001'), /storage is full/);
  await assert.rejects(I.update('u_l_alpha001', lookOf(env, 'y', [['grain', 'post', {}]])), /storage is full/);
  assert.deepEqual(Array.from(LS.look.allTools(I.find('u_l_alpha001')), (t) => t.type), ['fade'], 'a failed update is undone');
  assert.equal(await P.importText(JSON.stringify(lookOf(env, 'Imp')), 'imp.cfxlook'), null);
  assert.deepEqual(toasts.pop(), { kind: 'error', text: 'Couldn’t import “imp.cfxlook”' + FULL, sticky: false });
  assert.deepEqual(names(), ['Alpha', 'Bravo']);
  assert.equal(env.storage.map.get(KEY), before, 'nothing was stored');
  // Each action is named in its toast.
  assert.equal(I.failText('rename', 'Alpha', err), 'Couldn’t rename “Alpha”' + FULL);
  assert.equal(I.failText('delete', 'Bravo', err), 'Couldn’t delete “Bravo”' + FULL);
  assert.equal(I.failText('move', 'Alpha', new Error('Photoshop could not store it (timeout).')), 'Couldn’t move “Alpha”: Photoshop could not store it (timeout).');

  // A quota like the browser's: one look with a big custom LUT fits, the next doesn't.
  env.storage.failSet = null;
  const LIMIT = before.length + 4000;
  env.storage.failSet = (k, v) => { if (k === KEY && String(v).length > LIMIT) throw quotaError(); };
  const big = lookOf(env, 'z', [['fade', 'post', {}]]);
  big.notes = 'n'.repeat(3000);
  await I.save(big, 'Fits');
  await assert.rejects(I.save(big, 'Too big'), /storage is full/);
  await assert.rejects(I.save(big, 'Too big 2'), /storage is full/);
  assert.deepEqual(env.stored().map((l) => l.name), names(), 'stored = listed');
  assert.deepEqual(names(), ['Fits', 'Alpha', 'Bravo']);
});

test('My Looks: a stored value that is not a list of looks is backed up before anything is written', async () => {
  for (const raw of ['[{"name":"A","tools":[]},{"name":"B", "tools": [', '{}', '"just a string"', '{"looks":[{"name":"A","tools":[]}]}']) {
    const env = loadLooks();
    const { P, I, UI } = env;
    const toasts = stubUI(env);
    env.storage.map.set(KEY, raw);
    await P.reload();
    assert.equal(I.state(), 'ok', raw);
    assert.equal(env.storage.map.get(KEY), raw, 'not written over');
    assert.equal(JSON.parse(env.storage.map.get(BACKUP)), raw, 'the backup holds the stored text byte for byte');
    assert.equal(await UI.host.storage.get(BACKUP), raw);
    assert.deepEqual(toasts, [{ kind: 'warn', sticky: true, text: 'Your saved looks couldn’t be read, so My Looks starts empty. The old data was kept as a backup (chimerafx.userLooksBackup).' }]);
    assert.deepEqual(plain(P.list()), []);
    await P.reload();
    assert.equal(toasts.length, 1, 'read again: no second backup, no second toast');
    assert.deepEqual([...env.storage.map.keys()].filter((k) => k.startsWith(BACKUP)), [BACKUP]);
    await I.save(lookOf(env, 'x', [['fade', 'post', {}]]), 'After');
    assert.deepEqual(env.stored().map((l) => l.name), ['After'], 'saving works afterwards');
    assert.equal(JSON.parse(env.storage.map.get(BACKUP)), raw, 'the backup stays');
  }
  // 'null' and nothing at all are just "no looks yet".
  for (const seed of [{ [KEY]: 'null' }, {}]) {
    const env = loadLooks({ storage: makeStorage(seed) });
    const toasts = stubUI(env);
    await env.P.reload();
    assert.equal(env.I.state(), 'ok');
    assert.deepEqual(toasts, []);
    assert.equal(env.storage.map.has(BACKUP), false);
  }
});

test('My Looks: a second unreadable value gets its own backup key; a backup that fails keeps saving off', async () => {
  const storage = makeStorage({ [KEY]: '{"broken": 1', [BACKUP]: '"an older backup"' });
  const env = loadLooks({ storage });
  const toasts = stubUI(env);
  await env.P.reload();
  const keys = [...storage.map.keys()].filter((k) => k.startsWith(BACKUP + '.'));
  assert.equal(keys.length, 1);
  assert.match(keys[0], /^chimerafx\.userLooksBackup\.\d{13}$/);
  assert.equal(JSON.parse(storage.map.get(keys[0])), '{"broken": 1');
  assert.equal(storage.map.get(BACKUP), '"an older backup"', 'no backup is ever overwritten');
  assert.equal(toasts.length, 1);
  assert.ok(toasts[0].text.endsWith('(' + keys[0] + ').'), 'the toast names the key used');

  // The backup can't be stored (storage full, or only memory): saving stays off, the value stays.
  for (const fail of [quotaError, securityError]) {
    const st = makeStorage({ [KEY]: '{"broken": 2' });
    st.failSet = (k) => { if (k.startsWith(BACKUP)) throw fail(); };
    const e2 = loadLooks({ storage: st });
    const t2 = stubUI(e2);
    await e2.P.reload();
    assert.equal(e2.I.state(), 'failed', fail.name);
    assert.deepEqual(t2, [], 'no "kept as a backup" toast');
    await assert.rejects(e2.I.save(lookOf(e2, 'x', [['fade', 'post', {}]]), 'Overwrite'), /saving is off/);
    assert.equal(st.map.get(KEY), '{"broken": 2', 'gfxr.userLooks is untouched');
    assert.ok(e2.warnings.some((w) => /could not be loaded/.test(w)));
  }
});

test('My Looks: reopening before anything is saved uses the backup already kept instead of copying the data again', async () => {
  const raw = '{"looks":[{"name":"A","tools":[]}],"from":"somewhere else"}';
  const storage = makeStorage({ [KEY]: raw });
  const backups = () => [...storage.map.keys()].filter((k) => k.startsWith(BACKUP)).sort();
  const first = loadLooks({ storage });
  stubUI(first);
  await first.P.reload();
  assert.deepEqual(backups(), [BACKUP]);
  const writes = storage.writes;
  // The next visits (new pages on the same storage), still without a save: the same data is not
  // copied again, so reloading can't fill the storage with copies; each visit still says where it is.
  for (let visit = 0; visit < 3; visit++) {
    const again = loadLooks({ storage });
    const toasts = stubUI(again);
    await again.P.reload();
    assert.equal(again.I.state(), 'ok');
    assert.deepEqual(backups(), [BACKUP], 'no new backup key');
    assert.equal(storage.writes, writes, 'nothing written');
    assert.deepEqual(toasts.map((t) => t.text), ['Your saved looks couldn’t be read, so My Looks starts empty. The old data was kept as a backup (chimerafx.userLooksBackup).']);
  }
  // Different data while the first backup is still there: it goes to a timestamped key.
  storage.map.set(KEY, '[{"name":"cut short');
  const third = loadLooks({ storage });
  stubUI(third);
  await third.P.reload();
  const stamped = backups().filter((k) => k !== BACKUP);
  assert.equal(stamped.length, 1);
  assert.equal(JSON.parse(storage.map.get(BACKUP)), raw, 'the first backup is untouched');
  assert.equal(JSON.parse(storage.map.get(stamped[0])), '[{"name":"cut short');
  // In Photoshop the plugin's store answers the same way: read, nothing written.
  const ps = loadLooks();
  const psToasts = stubUI(ps);
  const store = { [KEY]: { looks: 'not a list' }, [BACKUP]: '{"looks":"not a list"}' };
  const calls = [];
  ps.UI.host.kind = 'photoshop';
  ps.UI.host.storage.get = (k) => { calls.push('get ' + k); return Promise.resolve(k in store ? store[k] : null); };
  ps.UI.host.storage.set = (k) => { calls.push('set ' + k); return Promise.resolve(true); };
  await ps.P.reload();
  assert.equal(ps.I.state(), 'ok');
  assert.deepEqual(calls, ['get ' + KEY, 'get ' + BACKUP]);
  assert.equal(psToasts.length, 1);
});

test('My Looks: in Photoshop the backup goes through the storage RPC the same way', async () => {
  const env = loadLooks();
  const { UI, P, I } = env;
  const toasts = stubUI(env);
  const store = { [KEY]: { looks: 'not a list' } };
  const calls = [];
  UI.host.kind = 'photoshop'; // storage.read wraps storage.get (the RPC) in Photoshop mode
  UI.host.storage.get = (k) => { calls.push('get ' + k); return Promise.resolve(k in store ? store[k] : null); };
  UI.host.storage.set = (k, v) => { calls.push('set ' + k); store[k] = JSON.parse(JSON.stringify(v)); return Promise.resolve(true); };
  await P.reload();
  assert.equal(I.state(), 'ok');
  assert.equal(store[BACKUP], '{"looks":"not a list"}', 'the value, as its JSON text');
  assert.deepEqual(store[KEY], { looks: 'not a list' }, 'untouched until the first save');
  assert.deepEqual(calls, ['get ' + KEY, 'get ' + BACKUP, 'set ' + BACKUP], 'the backup is stored before anything else');
  assert.equal(toasts.length, 1);
  await I.save(lookOf(env, 'x', [['fade', 'post', {}]]), 'Saved in Photoshop');
  assert.deepEqual(store[KEY].map((l) => l.name), ['Saved in Photoshop']);
  // The plugin can't store the backup: saving stays off.
  const e2 = loadLooks();
  stubUI(e2);
  e2.UI.host.kind = 'photoshop';
  e2.UI.host.storage.get = (k) => Promise.resolve(k === KEY ? 42 : null);
  e2.UI.host.storage.set = () => Promise.reject(new Error('Photoshop could not store it (timeout).'));
  await e2.P.reload();
  assert.equal(e2.I.state(), 'failed');
  assert.deepEqual(plain(await e2.UI.host.storage.read(KEY)), { state: 'ok', value: 42, raw: null });
  assert.deepEqual(plain(await e2.UI.host.storage.read('nothing')), { state: 'absent', value: null, raw: null });
});

test('My Looks: two windows pick up each other\'s changes (a storage event reads the list again)', async () => {
  const shared = makeStorage();
  const A = loadLooks({ storage: shared }), B = loadLooks({ storage: shared });
  stubUI(A); stubUI(B);
  A.seed([Object.assign(lookOf(A, 'Existing', [['fade', 'post', {}]]), { userLookId: 'u_l_exist001', savedAt: 1 })]);
  await A.P.reload();
  await B.P.reload();
  await B.I.save(lookOf(B, 'x', [['grain', 'post', {}]]), 'Saved in B');
  assert.deepEqual(plain(A.P.list()).map((l) => l.name), ['Existing'], 'A has not heard of it yet');
  assert.equal(A.I.onStorage({ key: 'gfxr.settings' }), null, 'other keys are ignored');
  const reading = A.I.onStorage({ key: KEY, newValue: shared.map.get(KEY) });
  assert.equal(A.I.state(), 'ok', 'no "Loading" state in between');
  await reading;
  assert.deepEqual(plain(A.P.list()).map((l) => l.name), ['Saved in B', 'Existing']);
  await A.I.save(lookOf(A, 'y', [['fade', 'post', {}]]), 'Saved in A');
  assert.deepEqual(A.stored().map((l) => l.name), ['Saved in A', 'Saved in B', 'Existing'], 'A’s next save keeps both');
  await B.I.onStorage({ key: KEY });
  await B.I.remove(B.I.records().find((r) => r.name === 'Existing').userLookId);
  await A.I.onStorage({ key: null }); // localStorage.clear() or a change of several keys
  assert.deepEqual(plain(A.P.list()).map((l) => l.name), ['Saved in A', 'Saved in B'], 'a delete in B reaches A');
  // init listens on the window (browser and Photopea; Photoshop mode ignores the event).
  const src = readFileSync(join(ROOT, 'ui', 'src', '80-presets.js'), 'utf8');
  assert.match(src, /window\.addEventListener\('storage', onStorage\);/);
});

test('the session autosave says once when it can\'t keep the work in progress', async () => {
  const env = loadLooks();
  const toasts = stubUI(env);
  const A = env.UI.app;
  env.S.init(lookOf(env, 'WIP', [['fade', 'post', {}]]));
  assert.equal(await A.persistSession(), true);
  assert.equal(JSON.parse(env.storage.map.get('gfxr.session')).look.name, 'WIP');
  env.storage.failSet = (k) => { if (k === 'gfxr.session') throw quotaError(); };
  assert.equal(await A.persistSession(), false);
  assert.equal(await A.persistSession(), false);
  assert.deepEqual(toasts, [{ kind: 'warn', text: 'Your work in progress can’t be kept for next time: browser storage is full.', sticky: false }]);
  assert.match(readFileSync(join(ROOT, 'ui', 'src', '90-app.js'), 'utf8'), /var saveSession = D\.debounce\(function \(\) \{ A\.persistSession\(\); \}, 700\);/);
});

// ---------------------------------------------------------------------------
// Files: packs and lists reach My Looks, newer formats, the shared LUT mapping
// ---------------------------------------------------------------------------
test('Import look…, paste and drop send look packs and lists to My Looks; .cube text and plain look JSON to their importers', async () => {
  const env = loadLooks();
  const { UI, P, S, LS } = env;
  const A = UI.app;
  const toasts = stubUI(env);
  S.init(null);
  await P.reload();
  const pack = JSON.stringify({ format: 'chimerafx.lookpack', version: 1, looks: [lookOf(env, 'Pack One', [['fade', 'post', {}]]), lookOf(env, 'Pack Two', [['grain', 'post', {}]])] });
  const list = JSON.stringify([lookOf(env, 'Listed', [['fade', 'post', {}]])]);
  // Old .gfxrlook files still open (the picker takes them), but no visible text lists that extension.
  assert.deepEqual(Array.from(A.lookAccept()), ['.cfxlook', '.gfxrlook', '.json', '.cfxlooks'], 'Import look… can pick a look pack');

  const current = JSON.stringify(S.look);
  assert.equal(A.importLookText(pack, 'My Looks pack.json'), true);
  await settle();
  assert.deepEqual(plain(P.list()).map((l) => l.name), ['Pack One', 'Pack Two']);
  assert.deepEqual(toasts.pop(), { kind: 'ok', text: 'Imported 2 looks', sticky: false });
  assert.equal(JSON.stringify(S.look), current, 'nothing is loaded');
  assert.equal(A.importLookText(list, 'list.json'), true);
  await settle();
  assert.deepEqual(toasts.pop(), { kind: 'ok', text: 'Imported “Listed”', sticky: false });

  // Paste (outside text fields).
  assert.equal(A.pasteText(pack), 'pack');
  await settle();
  assert.deepEqual(toasts.pop(), { kind: 'ok', text: 'Imported 2 looks · 2 renamed (the name was taken)', sticky: false });
  assert.equal(A.pasteText(list), 'pack');
  await settle();
  assert.match(toasts.pop().text, /^Imported “Listed \(2\)”/);
  const cube = 'TITLE "Pasted Teal"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
  assert.equal(A.pasteText(cube), 'lut');
  assert.deepEqual(toasts.pop(), { kind: 'ok', text: 'Added LUT “Pasted Teal”', sticky: false });
  assert.equal(LS.look.allTools(S.look).filter((t) => t.type === 'lut').length, 1, 'a LUT tool holds it');
  // A 1D .cube (the LUT tool takes those too) is a .cube LUT as well, not "nothing the clipboard can hold".
  assert.equal(A.pasteText('TITLE "Pasted Curve"\nLUT_1D_SIZE 2\n0 0 0\n1 1 1\n'), 'lut');
  assert.deepEqual(toasts.pop(), { kind: 'ok', text: 'Added LUT “Pasted Curve”', sticky: false });
  assert.equal(LS.look.allTools(S.look).filter((t) => t.type === 'lut').length, 2);
  assert.equal(A.pasteText(JSON.stringify({ name: 'Bare', tools: [{ type: 'vignette', params: { amount: 0.5 } }] })), 'look', 'look JSON without a format');
  assert.equal(S.look.name, 'Bare');
  assert.deepEqual(toasts.pop(), { kind: 'ok', text: 'Imported “Bare”', sticky: false });
  for (const junk of ['hello there', '{"hello": 1}', '{"format": "someone.else", "tools": []}', '42', '"text"']) {
    assert.equal(A.pasteText(junk), null, junk);
    assert.deepEqual(toasts.pop(), { kind: 'warn', text: 'The clipboard doesn’t hold an image, a look, a look pack or a .cube LUT.', sticky: false });
  }
  const app = readFileSync(join(ROOT, 'ui', 'src', '90-app.js'), 'utf8');
  assert.match(app, /if \(!text \|\| !\/\\S\/\.test\(text\)\) return;\s*e\.preventDefault\(\);\s*A\.pasteText\(text\);/, 'the paste handler hands the text to A.pasteText');

  // Drop: a pack saved as .json, a list, something else.
  UI.host.readFile = (f) => Promise.resolve({ name: f.name, text: f.text });
  A.handleFile({ name: 'My Looks pack.json', text: pack });
  await settle();
  assert.match(toasts.pop().text, /^Imported 2 looks · 2 renamed/);
  A.handleFile({ name: 'list.cfxlook', text: list });
  await settle();
  assert.match(toasts.pop().text, /^Imported “Listed \(3\)”/);
  A.handleFile({ name: 'notes.txt', type: 'text/plain', text: 'x' });
  assert.deepEqual(toasts.pop(), { kind: 'warn', text: '“notes.txt” is not an image, a look (.cfxlook, .json), a look pack (.cfxlooks) or a .cube LUT.', sticky: false });
  // A dropped look file from before the rename still opens.
  A.handleFile({ name: 'Desert.gfxrlook', text: JSON.stringify({ format: 'gfxr.look', version: 1, name: 'Desert', strength: 1, tools: [{ type: 'exposure', stage: 'subject', params: { stops: 0.5 } }] }) });
  await settle();
  assert.deepEqual(toasts.pop(), { kind: 'ok', text: 'Imported “Desert”', sticky: false });
  assert.equal(S.look.name, 'Desert');
  // The drop overlay lists packs too, and only the extension looks are saved with.
  const html = readFileSync(join(ROOT, 'ui', 'index.html'), 'utf8');
  assert.match(html, /<div class="drop-sub">Images · looks \(\.cfxlook, \.json\) · look packs \(\.cfxlooks\) · \.cube LUTs<\/div>/);
  assert.doesNotMatch(html, /gfxr/i, 'the page itself never shows the old name');
});

test('Look › Export .cube says what to do with the strength in any app; Export look… and Export .cube refuse an empty look, as Save does', async () => {
  const env = loadLooks();
  const { UI, S, LS } = env;
  const A = UI.app;
  const toasts = stubUI(env); // confirm (the tools a LUT can't hold) says yes
  const saved = [];
  UI.host.saveFile = (f) => { saved.push(f); return Promise.resolve(true); };

  // An empty look (no tool in any pass or in Top): Save's toast, nothing written.
  S.init(null);
  assert.equal(LS.look.allTools(S.look).length, 0);
  const EMPTY = { kind: 'info', text: 'Add a tool first: the current look is empty.', sticky: false };
  A.exportLook();
  A.exportCube(33);
  A.exportCube(65);
  await settle();
  assert.deepEqual(saved, [], 'nothing is written');
  assert.deepEqual(toasts.splice(0), [EMPTY, EMPTY, EMPTY]);
  // A pass with nothing in it but another pass with a tool is not empty; neither is a look whose only tool is off.
  S.setLook(lookOf(env, 'Only Off', [['fade', 'post', {}]]));
  S.toggleTool(LS.look.allTools(S.look)[0].id);
  assert.equal(LS.look.allTools(S.look)[0].enabled, false);
  A.exportLook();
  await settle();
  assert.equal(saved.pop().name, 'Only Off.cfxlook');
  assert.deepEqual(toasts.splice(0), [{ kind: 'ok', text: 'Exported Only Off.cfxlook', sticky: false }]);

  // At 100% strength: just the file name, no stray period.
  S.setLook(lookOf(env, 'Warm Grade', [['exposure', 'subject', { stops: 0.5 }]]));
  A.exportCube(33);
  await settle();
  assert.equal(saved.pop().name, 'Warm Grade_33.cube');
  assert.deepEqual(toasts.splice(0), [{ kind: 'ok', text: 'Exported Warm Grade_33.cube', sticky: false }]);
  // Below 100% without Top: the LUT is the look at 100%; the app's own amount carries the strength.
  S.setStrength(0.8);
  A.exportCube(65);
  await settle();
  assert.equal(saved.pop().name, 'Warm Grade_65.cube');
  assert.deepEqual(toasts.splice(0), [{ kind: 'warn', text: 'Exported Warm Grade_65.cube. It’s the look at 100%: set the LUT’s amount to 80% (Color Lookup opacity, Lumetri Intensity or Mix).', sticky: false }]);
  // With tools in Top the strength is in the LUT.
  S.addTool('contrast', 'top', null, { amount: 0.3 });
  assert.equal(LS.look.hasActiveTop(S.look), true);
  A.exportCube(33);
  await settle();
  assert.equal(saved.pop().name, 'Warm Grade_33.cube');
  assert.deepEqual(toasts.splice(0), [{ kind: 'ok', text: 'Exported Warm Grade_33.cube. Strength 80% is included (the look has tools in Top): keep the LUT at 100%.', sticky: false }]);
  // A cancelled save says nothing.
  UI.host.saveFile = () => Promise.resolve(false);
  A.exportCube(33);
  A.exportLook();
  await settle();
  assert.deepEqual(toasts, []);
});

test('looks and packs from a newer ChimeraFX say so on import', async () => {
  const env = loadLooks();
  const { UI, P, I, S, LS } = env;
  const A = UI.app;
  const toasts = stubUI(env);
  S.init(null);
  await P.reload();
  const v3 = { format: 'chimerafx.look', version: 3, name: 'From the future', strength: 1, passes: [{ name: 'Base', masks: [{ kind: 'luma' }], tools: [{ type: 'exposure', stage: 'subject', params: { stops: 1 } }] }], top: { tools: [] }, groups: [{ id: 'g1' }] };
  const v3bare = { format: 'chimerafx.look', version: 3, name: 'Layers only', layers: [{ tools: [] }] };
  // Look › Import look…, paste, drop.
  assert.equal(A.importLookText(JSON.stringify(v3), 'future.cfxlook'), true);
  assert.equal(S.look.name, 'From the future');
  assert.deepEqual(toasts.pop(), { kind: 'warn', text: 'Imported “From the future” — made with a newer ChimeraFX (format 3): some settings may be missing', sticky: false });
  assert.equal(A.importLookText(JSON.stringify(v3bare), 'future2.cfxlook'), false);
  assert.deepEqual(toasts.pop(), { kind: 'error', text: '“future2.cfxlook” was made with a newer ChimeraFX (format 3): this version can’t read it.', sticky: false });
  assert.equal(A.pasteText(JSON.stringify(v3bare)), 'look');
  assert.equal(toasts.pop().text, '“Clipboard” was made with a newer ChimeraFX (format 3): this version can’t read it.');
  assert.equal(A.importLookText(JSON.stringify(lookOf(env, 'Today', [['fade', 'post', {}]])), 'today.cfxlook'), true);
  assert.deepEqual(toasts.pop(), { kind: 'ok', text: 'Imported “Today”', sticky: false }, 'a look of this version: no warning');

  // My Looks › Import looks…: one look, then a pack.
  await assert.rejects(I.importText(JSON.stringify(v3bare), 'future2.cfxlook'), /^Error: “future2\.cfxlook” was made with a newer ChimeraFX \(format 3\): this version can’t read it\.$/);
  const res1 = await I.importText(JSON.stringify(v3), 'future.cfxlook');
  assert.equal(I.importMessage(res1), 'Imported “From the future” · made with a newer ChimeraFX (format 3): some settings may be missing');
  const pack = { format: 'chimerafx.lookpack', version: 2, looks: [v3, Object.assign({}, v3, { name: 'Also new', version: 4 }), v3bare, lookOf(env, 'Today', [['fade', 'post', {}]])] };
  const res = await I.importText(JSON.stringify(pack), 'future.cfxlooks');
  assert.equal(res.newer, 2, 'the summary counts the newer looks');
  assert.equal(I.importMessage(res), 'Imported 3 looks · 2 made with a newer ChimeraFX: some settings may be missing · 1 renamed (the name was taken) · ' +
    '1 skipped (made with a newer ChimeraFX) · the look pack was made with a newer ChimeraFX (format 2): some looks or settings may be missing');
  await assert.rejects(I.importText(JSON.stringify({ format: 'chimerafx.lookpack', version: 5, items: [] }), 'p.cfxlooks'), /“p\.cfxlooks” was made with a newer ChimeraFX \(look pack format 5\): this version can’t read it\./);
  assert.equal(I.newerFormat(v3), 3);
  assert.equal(I.newerFormat(lookOf(env, 'now')), 0);
  assert.equal(I.newerFormat({ format: 'other', version: 9 }), 0, 'only formats this build knows');
  assert.equal(LS.look.VERSION, 2);
});

test('My Looks export and import share the Studio\'s LUT mapping: the same values as Look › Export look, bare references back', async () => {
  const env = loadLooks();
  const { UI, P, I, S, LS } = env;
  S.init(null);
  await P.reload();
  const entries = LS.lutLibrary.list().slice(0, 3);
  const look = lookOf(env, 'Lutted', [['lut', 'post', { lut: LS.lutLibrary.ref(entries[0].id) }]]);
  const up = LS.look.addPass(look, { name: 'Up', opacity: 0.5 });
  LS.look.addTool(look, 'lut', 'post', { lut: LS.lutLibrary.ref(entries[1].id) }, null, { passId: up.id });
  LS.look.addTool(look, 'lut', 'top', { lut: LS.lutLibrary.ref(entries[2].id) });
  const rec = await I.save(look, 'Lutted');
  const lutsOf = (l) => plain(LS.look.allTools(l).filter((t) => t.type === 'lut').map((t) => t.params.lut));
  const refs = plain(entries.map((e) => LS.lutLibrary.ref(e.id)));
  assert.deepEqual(lutsOf(rec), refs, 'kept as bare references');
  const fromCard = lutsOf(I.exportable(rec));
  // Look › Export look writes UI.luts.portableLook(cleanCopy(S.look), 33).
  S.setLook(P.getLook(rec.userLookId), { record: false });
  const fromMenu = lutsOf(UI.luts.portableLook(S.clone(S.look), 33));
  assert.equal(fromCard.length, 3);
  assert.deepEqual(fromCard, fromMenu, 'two passes and Top: the same baked copies as Look › Export look');
  assert.ok(fromCard.every((v) => v.size === 33 && typeof v.b64 === 'string' && v.b64.length > 1000));
  assert.ok(lutsOf(I.packOf([rec]).looks[0]).every((v, i) => v.b64 === fromCard[i].b64), 'Export all looks… too');
  // Without UI.luts (a page that doesn't load it) the stand-in helpers give the same values.
  const portable = UI.luts.portableLook, compact = UI.luts.compactLook;
  UI.luts.portableLook = undefined;
  UI.luts.compactLook = undefined;
  try {
    assert.deepEqual(lutsOf(I.exportable(rec)), fromCard);
    assert.deepEqual(lutsOf(I.storable(I.exportable(rec))), refs);
  } finally { UI.luts.portableLook = portable; UI.luts.compactLook = compact; }
  // Back in: bare references again.
  const res = await I.importText(LS.look.stringify(I.exportable(rec)), 'lutted.cfxlook');
  assert.deepEqual(lutsOf(res.added[0]), refs);
  assert.deepEqual(lutsOf(env.stored()[0]), refs, 'stored as references');
  const src = readFileSync(join(ROOT, 'ui', 'src', '80-presets.js'), 'utf8');
  assert.match(src, /UI\.luts\.compactLook\(look\)/);
  assert.match(src, /UI\.luts\.portableLook\(look, PACK_LUT_SIZE\)/);
});

// ---------------------------------------------------------------------------
// The panel (a fake DOM): notice, Save look, cards, the folder menu, a storage event, drop on the image
// ---------------------------------------------------------------------------
/** A loaded instance with the panel built in a fake DOM. */
async function panelEnv(opts) {
  const env = loadLooks(Object.assign({ dom: true }, opts));
  env.toasts = stubUI(env, opts && opts.name);
  env.S.init(opts && opts.look ? opts.look(env) : null);
  if (opts && opts.seed) env.seed(opts.seed(env));
  const root = env.dom.doc.createElement('div');
  env.dom.doc.body.appendChild(root);
  await env.P.init(root);
  env.root = root;
  env.cards = () => root.querySelectorAll('.preset');
  env.card = (name) => env.cards().find((c) => c.querySelector('.preset-name').textContent === name);
  return env;
}

test('My Looks panel: the session-only notice; Save look and "Save current look" follow one rule', async () => {
  const blocked = await panelEnv({ lsThrows: true, search: '?host=photopea' });
  const notice = blocked.root.querySelector('.presets-notice');
  assert.ok(notice, 'the notice is in the panel');
  assert.equal(notice.hidden, false, 'it shows');
  assert.equal(notice.getAttribute('role'), 'status');
  assert.equal(notice.textContent, 'This browser doesn’t let ChimeraFX keep data here, so saved looks last until you close it. Use … › Export all looks… to keep them.');
  // An empty look: both buttons off, with the same title.
  const top = blocked.root.querySelector('.presets-save');
  const first = blocked.root.querySelector('.presets-empty-actions').querySelector('button');
  assert.equal(first.textContent, 'Save current look');
  for (const b of [top, first]) assert.deepEqual([b.disabled, b.title], [true, 'Add a tool first']);
  // A tool in Top alone turns both on.
  blocked.S.addTool('letterbox', 'top');
  for (const b of [top, first]) assert.deepEqual([b.disabled, b.title], [false, 'Save the current look to My Looks (⌘S)']);
  blocked.S.undo();
  assert.equal(top.disabled, true, 'empty again');

  const normal = await panelEnv({});
  assert.equal(normal.root.querySelector('.presets-notice').hidden, true, 'no notice when storage works');
  assert.match(readFileSync(join(ROOT, 'ui', 'src', '80-presets.js'), 'utf8'), /noticeEl\.hidden = !sessionOnly;/);

  // ⌘S and Look › Save to My Looks… (both call saveCurrent) follow the same rule: an empty look
  // is not saved, and no name is asked for.
  let asked = 0;
  normal.UI.dom.prompt = () => { asked++; return Promise.resolve('Empty'); };
  assert.equal(await normal.P.saveCurrent(), null);
  assert.equal(asked, 0, 'no name dialog');
  assert.deepEqual(normal.toasts.pop(), { kind: 'info', text: 'Add a tool first: the current look is empty.', sticky: false });
  assert.deepEqual(plain(normal.P.list()), [], 'nothing saved');
  normal.S.addTool('letterbox', 'top');
  const rec = await normal.P.saveCurrent();
  assert.equal(asked, 1);
  assert.equal(rec && rec.name, 'Empty', 'a tool in Top alone is enough');
});

test('My Looks panel: cards show "3 passes" (tools in the tooltip); a double-click loads once; Enter loads', async () => {
  const t = await panelEnv({
    seed: (env) => {
      const three = stackedLook(env, 'Golden Hour Warmth');
      LS3(env, three);
      return [Object.assign(three, { userLookId: 'u_l_three001', savedAt: 2 }), Object.assign(lookOf(env, 'Teal Night', [['fade', 'post', {}]]), { userLookId: 'u_l_teal0001', savedAt: 1 })];
    }
  });
  function LS3(env, look) { env.LS.look.addPass(look, { name: 'Glow Mist' }); }
  const stack = t.card('Golden Hour Warmth'), single = t.card('Teal Night');
  assert.equal(stack.querySelector('.preset-meta').textContent, '3 passes', 'the meta line: passes only');
  assert.equal(single.querySelector('.preset-meta'), null, 'one pass: no meta line');
  assert.equal(stack.title, 'Golden Hour Warmth · 3 passes · 3 tools\nClick (or drop on the image) to load · drag onto the passes to stack it · right-click for more');
  assert.equal(single.title.split('\n')[0], 'Teal Night · 1 tool');
  assert.equal(t.I.cardMeta(t.I.find('u_l_three001')), '3 passes');

  let steps = 0, loads = 0;
  t.S.on('history', () => { steps++; });
  const setLook = t.S.setLook;
  t.S.setLook = function () { loads++; return setLook.apply(this, arguments); };
  stack.fire('click', { detail: 1 });
  stack.fire('click', { detail: 2 }); // the second click of a double-click
  assert.equal(loads, 1, 'one setLook');
  assert.equal(steps, 1, 'one undo step');
  assert.equal(t.S.historyInfo().undoLabel, 'Load “Golden Hour Warmth”');
  assert.equal(t.S.look.name, 'Golden Hour Warmth');
  t.card('Teal Night').fire('keydown', { key: 'Enter', repeat: false });
  assert.equal(loads, 2, 'Enter still loads');
  assert.equal(t.S.look.name, 'Teal Night');
  t.card('Golden Hour Warmth').click(); // a programmatic click (Enter in the search) has detail 0
  assert.equal(loads, 3);
});

test('My Looks panel: "Move to folder…" lists the folders as radio items', async () => {
  const t = await panelEnv({
    seed: (env) => [
      Object.assign(lookOf(env, 'A', [['fade', 'post', {}]]), { userLookId: 'u_l_a0000001', savedAt: 2, category: 'Film' }),
      Object.assign(lookOf(env, 'B', [['fade', 'post', {}]]), { userLookId: 'u_l_b0000001', savedAt: 1, category: 'Portraits' })
    ]
  });
  const items = t.I.folderMenuItems('u_l_a0000001');
  const menu = t.UI.dom.menu({ x: 10, y: 10 }, items);
  const roles = menu.el.querySelectorAll('.menu-item').map((b) => [b.textContent, b.getAttribute('role'), b.getAttribute('aria-checked')]);
  menu.close(true);
  assert.deepEqual(roles, [
    ['Film', 'menuitemradio', 'true'],
    ['Portraits', 'menuitemradio', 'false'],
    ['New folder…', 'menuitem', null],
    ['Remove from folder', 'menuitem', null]
  ]);
  // A checkbox item (no radio) is still a menuitemcheckbox.
  const m2 = t.UI.dom.menu({ x: 0, y: 0 }, [{ label: 'Use all visible layers', checked: false }]);
  assert.equal(m2.el.querySelector('.menu-item').getAttribute('role'), 'menuitemcheckbox');
  m2.close(true);
});

test('My Looks panel: "Update with current look" never saves an empty look', async () => {
  const t = await panelEnv({
    seed: (env) => [Object.assign(lookOf(env, 'Warm Saved', [['fade', 'post', { amount: 0.3 }]]), { userLookId: 'u_l_warm0001', savedAt: 1 })]
  });
  const before = JSON.stringify(t.stored());
  const EMPTY = { kind: 'info', text: 'Add a tool first: the current look is empty.', sticky: false };
  let asked = 0;
  t.UI.dom.confirm = () => { asked++; return Promise.resolve(true); };
  /** Opens the card's menu (right-click) and returns its "Update with current look" button. */
  function updateItem() {
    t.card('Warm Saved').fire('contextmenu', { clientX: 4, clientY: 4 });
    return t.dom.doc.body.querySelectorAll('.menu-item').find((b) => b.textContent === 'Update with current look');
  }

  // The current look has no tool in any pass or in Top: the item is off and says why.
  assert.equal(t.LS.look.allTools(t.S.look).length, 0);
  let item = updateItem();
  assert.ok(item, 'the card menu has the item');
  assert.deepEqual([item.disabled, item.title], [true, 'Add a tool first']);
  item.click();
  await settle();
  assert.equal(asked, 0, 'an item that is off does nothing');
  t.UI.dom.closeMenus();

  // A menu opened while the look had a tool, used once it is empty again: the update itself
  // refuses with Save's message, before asking anything.
  t.S.addTool('letterbox', 'top');
  item = updateItem();
  assert.deepEqual([item.disabled, item.title], [false, ''], 'a tool in Top alone turns it on');
  t.S.undo();
  item.click();
  await settle();
  assert.equal(asked, 0, 'no "Update?" question');
  assert.deepEqual(t.toasts.pop(), EMPTY);

  // The look becomes empty while the question is open: confirming replaces nothing.
  t.S.addTool('letterbox', 'top');
  t.UI.dom.confirm = () => { asked++; t.S.undo(); return Promise.resolve(true); };
  updateItem().click();
  await settle();
  assert.equal(asked, 1);
  assert.deepEqual(t.toasts.pop(), EMPTY);
  assert.equal(JSON.stringify(t.stored()), before, 'the saved look is untouched');

  // With a tool, Update replaces the saved look.
  t.UI.dom.confirm = () => Promise.resolve(true);
  t.S.addTool('grain', 'post');
  updateItem().click();
  await settle();
  assert.deepEqual(t.toasts.pop(), { kind: 'ok', text: 'Updated “Warm Saved”', sticky: false });
  assert.deepEqual(Array.from(t.LS.look.allTools(t.stored()[0]), (x) => x.type), ['grain']);
});

test('My Looks panel: a storage event from another window updates the list without a loading flash, keeping the search', async () => {
  const shared = makeStorage();
  const t = await panelEnv({
    storage: shared,
    seed: (env) => [Object.assign(lookOf(env, 'Warm Saved', [['fade', 'post', {}]]), { userLookId: 'u_l_warm0001', savedAt: 1 })]
  });
  const other = loadLooks({ storage: shared });
  stubUI(other);
  await other.P.reload();
  const search = t.root.querySelector('input');
  search.value = 'saved';
  search.fire('input');
  await new Promise((r) => setTimeout(r, 150)); // the search is debounced
  const scroll = t.root.querySelector('.presets-scroll');
  scroll.scrollTop = 40;
  await other.I.save(lookOf(other, 'x', [['grain', 'post', {}]]), 'Cool Saved');
  const pending = t.fire('storage', { key: KEY });
  assert.equal(pending.length, 1, 'init listens for storage events on the window');
  assert.equal(t.root.querySelector('.presets-state'), null, 'no "Loading" state');
  await Promise.all(pending);
  assert.deepEqual(t.cards().map((c) => c.querySelector('.preset-name').textContent), ['Cool Saved', 'Warm Saved']);
  assert.equal(search.value, 'saved', 'the search text stays');
  assert.equal(t.root.classList.contains('has-query'), true);
  assert.equal(scroll.scrollTop, 40, 'the scroll position stays');
});

test('a saved look dropped on the image loads it (one undo step); dropped elsewhere it does nothing', async () => {
  const t = await panelEnv({
    seed: (env) => [Object.assign(lookOf(env, 'Soft Glow', [['glow', 'post', {}]]), { userLookId: 'u_l_glow0001', savedAt: 1 })]
  });
  const { doc } = t.dom;
  const viewer = doc.createElement('div');
  viewer.setAttribute('id', 'viewer');
  const canvas = doc.createElement('canvas');
  viewer.appendChild(canvas);
  const toolbar = doc.createElement('header');
  doc.body.appendChild(viewer);
  doc.body.appendChild(toolbar);
  const A = t.UI.app;
  let steps = 0;
  t.S.on('history', () => { steps++; });
  const ev = (target) => ({ target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, dataTransfer: { dropEffect: 'none' } });
  assert.equal(A.lookDropTarget(ev(canvas)), false, 'no drag: nothing to take');
  t.I.startDrag(t.I.find('u_l_glow0001'), { dataTransfer: { setData() {} } });
  assert.equal(A.lookDropTarget(ev(canvas)), true, 'a card over the image');
  assert.equal(A.lookDropTarget(ev(toolbar)), false, 'a card over the toolbar');
  const off = ev(toolbar);
  assert.equal(A.dropLook(off), false);
  assert.equal(off.defaultPrevented, false);
  assert.equal(steps, 0, 'dropped on the toolbar: nothing happens');
  const on = ev(canvas);
  assert.equal(A.dropLook(on), true);
  assert.equal(on.defaultPrevented, true);
  assert.equal(t.S.look.name, 'Soft Glow');
  assert.equal(steps, 1, 'one undo step');
  assert.equal(t.S.historyInfo().undoLabel, 'Load “Soft Glow”', 'the same step as a click');
  t.I.endDrag();
  const app = readFileSync(join(ROOT, 'ui', 'src', '90-app.js'), 'utf8');
  assert.match(app, /window\.addEventListener\('dragover', function \(e\) \{\s*if \(A\.lookDropTarget\(e\)\) \{/, 'dragover accepts it over the viewer');
  assert.match(app, /window\.addEventListener\('drop', function \(e\) \{\s*if \(A\.dropLook\(e\)\) return;/, 'drop loads it');
});

test('the toolbar rename gives focus back to the name only after Enter or Esc (source check)', () => {
  const app = readFileSync(join(ROOT, 'ui', 'src', '90-app.js'), 'utf8');
  const fn = app.slice(app.indexOf('function startRename()'), app.indexOf('function updateLookName()'));
  assert.match(fn, /if \(refocus\) lookNameBtn\.focus\(\);/);
  assert.match(fn, /e\.key === 'Enter'\) \{ e\.preventDefault\(\); finish\(true, true\); \}/);
  assert.match(fn, /e\.key === 'Escape'\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); finish\(false, true\); \}/);
  assert.match(fn, /addEventListener\('blur', function \(\) \{ finish\(true, false\); \}\);/, 'a blur commits and leaves focus where the user clicked');
});

test('styles: meta text in My Looks, menus and the toolbar is pewter (≥ 4.5:1); the tab bar fits the right panel; first-row focus rings clear the folder heads', () => {
  const css = readFileSync(join(ROOT, 'ui', 'styles.css'), 'utf8');
  /** The declarations of the rule whose selector is exactly `sel`. */
  const rule = (sel) => {
    const i = css.indexOf('\n' + sel + ' {');
    assert.ok(i >= 0, 'rule ' + sel);
    return css.slice(i, css.indexOf('}', i));
  };
  const token = (name) => { const m = new RegExp('--' + name + ':\\s*(#[0-9a-f]{6})', 'i').exec(css); assert.ok(m, '--' + name); return m[1]; };
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lum = (c) => { const l = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const over = (fg, a, bg) => fg.map((v, i) => Math.round(v * a + bg[i] * (1 - a)));
  const pewter = rgb(token('pewter')), text2 = rgb(token('text-2')), orange = rgb(token('orange'));
  const surfaces = {
    '.look-label': [token('header')],
    '.tab-badge': [token('well'), token('raised-2')],
    '.presets-foot': [token('graphite')],
    '.preset-section-count': [token('graphite')],
    '.preset-meta': ['#23272b', '#1f2226'], // the card gradient (--card)
    '.presets-tip': [token('graphite')],
    '.menu-hint': [token('pop')],
    '.menu-header': [token('pop')]
  };
  for (const [sel, bgs] of Object.entries(surfaces)) {
    assert.match(rule(sel), /color: var\(--pewter\)/, sel + ' uses pewter, not lead');
    for (const bg of bgs) assert.ok(ratio(pewter, rgb(bg)) >= 4.5, sel + ' on ' + bg + ': ' + ratio(pewter, rgb(bg)).toFixed(2));
  }
  // Tinted states take text-2: the current card (orange .07) and a hovered menu item (white .07).
  assert.match(rule('.preset.is-current .preset-meta'), /color: var\(--text-2\)/);
  assert.ok(ratio(text2, over(orange, 0.07, rgb('#23272b'))) >= 4.5);
  assert.match(rule('.menu-item:hover .menu-hint, .menu-item:focus-visible .menu-hint'), /color: var\(--text-2\)/);
  assert.ok(ratio(text2, over([255, 255, 255], 0.07, rgb(token('pop')))) >= 4.5);
  assert.match(rule('.menu-item:disabled .menu-hint'), /color: var\(--lead\)/, 'a disabled item stays dim');
  assert.ok(!css.includes('.preset-section.is-unfiled .preset-section-name { color: var(--lead)'), 'the Unfiled head reads like the others');
  // Both side panels: their children fit inside the panel's 1 px border (the left panel's is on
  // its right, the right panel's on its left), so neither scrolls sideways by a pixel; the tab bar
  // also inside its 10 px margins.
  assert.match(rule('.panel-left'), /border-right: 1px solid/);
  assert.match(rule('.panel-right'), /border-left: 1px solid/);
  assert.match(rule('.panel-left > *'), /width: calc\(var\(--left-w\) - 1px\);/, 'the left panel\'s children are 1 px narrower than its column');
  assert.match(rule('.panel-right > *'), /width: calc\(var\(--right-w\) - 1px\);/);
  assert.match(rule('.panel-right > .tabs'), /width: calc\(var\(--right-w\) - 21px\);/);
  assert.match(rule('.tabs'), /margin: 10px 10px 4px;/, 'the margins the width above accounts for');
  // The sticky folder head (z-index 3) no longer covers the first row's 2 px focus ring (offset 2 px).
  assert.match(rule('.preset-section > .preset-grid'), /padding-top: 4px;/);
  assert.match(rule('.preset:focus-visible'), /outline: 2px solid var\(--orange\); outline-offset: 2px;/);
  // The style guide says the same.
  const ui = readFileSync(join(ROOT, 'docs', 'UI.md'), 'utf8');
  assert.match(ui, /\| meta, counts, sub lines \| 11–11\.5 \/ 400, pewter [^|]*never lead[^|]*\|/);
});
