// The pass panel (ui/src/72-passes.js, UI.passes) without a browser: the built UI bundle runs in a
// vm against a document stub that throws on access (the approach of tests/ui-static.test.mjs), so
// these tests also prove the module only touches the DOM in UI.passes.init.
//
//  - rows run top pass first; row, drop-slot and look.passes indices map both ways
//  - the "+" menu: "Empty pass" and the saved looks of My Looks (UI.presets.list / getLook, feature-
//    detected; stubbed here, U1 provides them), "No saved looks yet" without them
//  - dropping a saved look stacks a copy (by value) at the slot, in one undo step, made active
//  - the "…" menu of a pass, the simple (one pass) mode (kept while a pass setting is dragged), the
//    Photoshop "strength is baked" hint, a saved stack that only partly fits, the drop effect
//  - Alt+] / Alt+[ switch passes; typing and other modifiers are left alone
//  - the page loads the module, the stylesheet has its section, docs/UI.md has its contract
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const read = (p) => readFileSync(p, 'utf8');
const LOOK_MIME = 'application/x-chimerafx-look';

// ---------------------------------------------------------------------------
// vm sandbox (as in tests/ui-static.test.mjs): a window with no DOM. `document` throws on access,
// except document.body once `allowBody` is set (UI.dom.isTyping compares a key's target with it).
// ---------------------------------------------------------------------------
function makeSandbox({ search = '', uxpHost } = {}) {
  const domAccess = [];
  const listeners = { window: [], document: [] };
  const timers = new Set();
  const state = { allowBody: false };
  const body = { tagName: 'BODY' };
  const fail = (what) => { domAccess.push(what); throw new Error('DOM access before boot: ' + what); };
  const document = new Proxy({}, {
    get(t, key) {
      if (typeof key === 'symbol') return undefined;
      if (key === 'readyState') return 'loading';
      if (key === 'addEventListener') return (type, fn) => { listeners.document.push({ type, fn }); };
      if (key === 'body' && state.allowBody) return body;
      return fail('document.' + key);
    },
    set(t, key) { fail('document.' + String(key) + ' = …'); return false; },
    has(t, key) { fail('"' + String(key) + '" in document'); return false; }
  });
  const sb = {
    console,
    navigator: { platform: 'MacIntel', userAgent: 'node-ui-passes-test' },
    location: { search, hash: '', href: 'http://127.0.0.1:4317/ui/index.html' + search, protocol: 'http:' },
    document,
    addEventListener(type, fn) { listeners.window.push({ type, fn }); },
    removeEventListener(type, fn) { listeners.window = listeners.window.filter((l) => !(l.type === type && l.fn === fn)); },
    setTimeout(fn, ms) { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); if (t.unref) t.unref(); timers.add(t); return t; },
    clearTimeout(t) { timers.delete(t); clearTimeout(t); },
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64')
  };
  if (uxpHost) sb.uxpHost = uxpHost;
  sb.window = sb;
  sb.self = sb;
  vm.createContext(sb);
  return {
    sb, domAccess, listeners, timers, state, body,
    run(file) { vm.runInContext(read(file), sb, { filename: relative(ROOT, file) }); },
    dispose() { timers.forEach((t) => clearTimeout(t)); timers.clear(); }
  };
}

function loadBuiltUI(opts) {
  const env = makeSandbox(opts);
  env.run(join(BUILDER, 'chimerafx-engine.js'));
  env.run(join(BUILDER, 'chimerafx-ui.js'));
  return env;
}

/**
 * A loaded UI with a fresh look, plus helpers. `history()` counts new undo steps; `toasts` collects
 * [text, kind] of every UI.dom.toast (stubbed: the real one needs the DOM).
 */
function passEnv(opts) {
  const env = loadBuiltUI(opts);
  const UI = env.sb.ChimeraFXUI, S = UI.state, LS = env.sb.ChimeraFX, PS = UI.passes;
  let steps = 0;
  S.on('history', () => { steps++; });
  const toasts = [];
  UI.dom.toast = (text, o) => { toasts.push([text, o && o.kind]); return { close() {}, update() {} }; };
  S.init(null);
  const names = () => Array.from(S.look.passes, (p) => p.name);           // bottom -> top
  const ids = () => Array.from(S.look.passes, (p) => p.id);
  return { env, UI, S, LS, PS, names, ids, toasts, history: () => steps };
}

/** Three passes A (bottom), B, C (top); the active pass is C. */
function threePasses(t) {
  const { S } = t;
  S.setPass(S.pass().id, { name: 'A' }, { final: true });
  S.addPass({ name: 'B' });
  S.addPass({ name: 'C' });
  return Array.from(S.look.passes, (p) => p.id);
}

/** A saved look as My Looks would hand it out: a normalized v2 look built in the vm's realm. */
function savedLook(LS, name, tools, strength) {
  const look = LS.look.create(name);
  tools.forEach(([type, stage, params]) => LS.look.addTool(look, type, stage, params || {}));
  look.strength = strength === undefined ? 1 : strength;
  return look;
}

/**
 * Stubs U1's UI.presets.list / getLook over `looks` ({ id: look }); getLook hands out copies, as the
 * contract says. Returns the ids asked for; `calls.handed` holds the objects handed out.
 */
function stubPresets(t, looks) {
  const { UI, LS } = t;
  const calls = [];
  calls.handed = [];
  UI.presets.list = () => Object.keys(looks).map((id) => ({ id, name: looks[id].name, category: looks[id].category || '', savedAt: 0, text: LS.look.describe(looks[id]).text }));
  UI.presets.getLook = (id) => {
    calls.push(id);
    const copy = looks[id] ? LS.look.normalize(JSON.parse(JSON.stringify(looks[id]))).look : null;
    if (copy) calls.handed.push(copy);
    return copy;
  };
  return calls;
}

const plain = (x) => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------------------
// Loading and contract
// ---------------------------------------------------------------------------
test('passes: UI.passes loads without touching the DOM and has its contract', () => {
  const env = loadBuiltUI();
  try {
    assert.deepEqual(env.domAccess, [], 'top-level code touched the DOM');
    assert.equal(env.timers.size, 0, 'no timers at load');
    const PS = env.sb.ChimeraFXUI.passes;
    for (const fn of ['init', 'render', 'strengthSlot', 'rowModel', 'indexOfRow', 'rowOfIndex', 'insertIndex', 'moveIndex', 'slotAboveActive',
      'isSimple', 'simpleMode', 'savedLooks', 'stackSaved', 'stackLook', 'addMenuItems', 'passMenuItems', 'strengthBaked', 'isLookDrag',
      'lookDropEffect', 'dropLook', 'previewDrop']) {
      assert.equal(typeof PS[fn], 'function', 'UI.passes.' + fn);
    }
    assert.equal(PS.strengthSlot(), null, 'no Strength slot before init');
    // 70-chain.js creates the panel's column in its table and hands it to UI.passes.init, with the
    // table as the drop area, its scroller and its reveal.
    assert.match(read(join(ROOT, 'ui', 'src', '70-chain.js')), /UI\.passes\.init\(passesEl, \{ area: tableEl, scroller: scrollEl, reveal: CH\.revealRow \}\)/);
  } finally { env.dispose(); }
});

// ---------------------------------------------------------------------------
// Rows and slots
// ---------------------------------------------------------------------------
test('passes: rows run top pass first; row and slot indices map to look.passes', () => {
  const t = passEnv();
  const { S, PS, ids } = t;
  try {
    const [a, b, c] = threePasses(t);
    S.selectPass(b);
    const model = plain(PS.rowModel(S.look, S.activePassId));
    assert.deepEqual(model.map((m) => m.id), [c, b, a], 'the top pass is the first row (Photoshop layer order)');
    assert.deepEqual(model.map((m) => [m.row, m.index]), [[0, 2], [1, 1], [2, 0]]);
    assert.deepEqual(model.map((m) => m.active), [false, true, false]);
    assert.deepEqual(model.map((m) => [m.top, m.bottom]), [[true, false], [false, false], [false, true]]);
    assert.deepEqual(model.map((m) => m.sourceShown), [true, true, false], 'no source switch on the bottom pass (both mean the original)');
    assert.deepEqual(model.map((m) => m.blendLabel), ['Normal', 'Normal', 'Normal']);
    assert.equal(model[2].opacity, 1);
    assert.equal(model[0].opacity, 0.5, 'a "+" pass starts at 50%');
    assert.equal(model[0].source, 'previous', '… reading the passes below');
    for (let n = 1; n <= 5; n++) {
      for (let row = 0; row < n; row++) {
        assert.equal(PS.rowOfIndex(PS.indexOfRow(row, n), n), row);
        assert.equal(PS.indexOfRow(row, n), n - 1 - row);
      }
      // Drop slots top-down: 0 = above the top row … n = below the bottom row.
      assert.deepEqual(Array.from({ length: n + 1 }, (_, s) => PS.insertIndex(s, n)), Array.from({ length: n + 1 }, (_, s) => n - s));
    }
    assert.equal(PS.insertIndex(-3, 3), 3, 'slots are clamped');
    assert.equal(PS.insertIndex(9, 3), 0);
    assert.equal(PS.slotAboveActive(S.look, b), 1, 'right above the active row');
    assert.equal(PS.slotAboveActive(S.look, c), 0);
    assert.equal(PS.slotAboveActive(S.look, a), 2);
    assert.equal(ids().length, 3);
  } finally { t.env.dispose(); }
});

test('passes: moveIndex matches dragging a row to a slot in the top-down list', () => {
  const t = passEnv();
  const { S, PS, ids } = t;
  try {
    // Every pass of a 4-pass look to every slot: the move S.movePass makes equals the row list
    // you get by taking the row out and putting it back at the slot.
    const n = 4;
    for (let from = 0; from < n; from++) {
      for (let slot = 0; slot <= n; slot++) {
        S.init(null);
        S.setPass(S.pass().id, { name: 'P0' }, { final: true });
        for (let i = 1; i < n; i++) S.addPass({ name: 'P' + i });
        const before = ids(), id = before[from];
        const rows = before.slice().reverse();
        const row = rows.indexOf(id);
        const without = rows.filter((x) => x !== id);
        without.splice(slot > row ? slot - 1 : slot, 0, id);
        const expected = without.reverse();
        const to = PS.moveIndex(from, slot, n);
        if (slot === row || slot === row + 1) assert.equal(to, from, 'slot ' + slot + ' is next to the row of pass ' + from + ': no move');
        const moved = S.movePass(id, to);
        assert.equal(moved, to !== from);
        assert.deepEqual(ids(), expected, 'pass ' + from + ' -> slot ' + slot);
      }
    }
  } finally { t.env.dispose(); }
});

test('passes: one pass at 100% Normal is the simple panel', () => {
  const t = passEnv();
  const { S, PS } = t;
  try {
    assert.equal(PS.isSimple(S.look), true, 'a new look');
    const base = S.pass().id;
    S.setPass(base, { opacity: 0.6 }, { final: true });
    assert.equal(PS.isSimple(S.look), false, 'a faded single pass shows its controls');
    S.undo();
    S.setPass(base, { blend: 'softLight' }, { final: true });
    assert.equal(PS.isSimple(S.look), false, 'so does a single pass with another blend mode');
    S.undo();
    S.togglePass(base, false);
    assert.equal(PS.isSimple(S.look), true, 'a hidden single pass stays simple (its eye is in the row)');
    S.togglePass(base, true);
    S.addPass();
    assert.equal(PS.isSimple(S.look), false, 'two passes');
  } finally { t.env.dispose(); }
});

test('passes: the panel keeps its mode while a pass setting changes, so a drag never rebuilds the row under the pointer', () => {
  const t = passEnv();
  const { S, PS, ids } = t;
  try {
    // The only pass at 50% (left over after deleting the others): the stacked row with its slider.
    const base = S.pass().id;
    S.setPass(base, { opacity: 0.5 }, { final: true });
    assert.equal(PS.simpleMode(S.look, null, false), false, 'the first build follows isSimple');
    const built = { ids: ids().join(','), simple: false };
    // Dragging that slider to 100% makes the look simple; the row stays stacked during and after
    // the drag (rebuilding it would drop the gesture, its final edit and the keyboard focus).
    S.setPass(base, { opacity: 1 }, { final: false });
    assert.equal(PS.isSimple(S.look), true);
    assert.equal(PS.simpleMode(S.look, built, false), false, 'mid-drag');
    S.setPass(base, { opacity: 1 }, { final: true });
    assert.equal(PS.simpleMode(S.look, built, false), false, 'after the drag');
    assert.equal(PS.simpleMode(S.look, built, true), true, 'a replaced look (load, undo / redo) is decided again');
    assert.equal(PS.simpleMode(S.look, { ids: built.ids, simple: true }, false), true, 'a simple panel stays simple while its pass is the same');
    // Other passes decide again.
    S.addPass();
    assert.equal(PS.simpleMode(S.look, built, false), false, 'two passes');
    S.removePass(S.pass().id);
    assert.equal(PS.simpleMode(S.look, { ids: ids().join(',') + ',p_gone', simple: false }, false), true, 'one pass at 100% again');
  } finally { t.env.dispose(); }
});

// ---------------------------------------------------------------------------
// Menus
// ---------------------------------------------------------------------------
test('passes: the "+" menu offers an empty pass, and saved looks when My Looks can list them (stacked on top, one toast)', () => {
  const t = passEnv();
  const { S, LS, PS, UI, names, history, toasts } = t;
  try {
    const labels = (items) => Array.from(items, (it) => it.separator ? '—' : it.header ? '# ' + it.header : it.label + (it.disabled ? ' (off)' : ''));
    // My Looks without list/getLook (feature-detected): the saved-look group says there is nothing yet.
    delete UI.presets.list;
    delete UI.presets.getLook;
    assert.deepEqual(labels(PS.addMenuItems()), ['Empty pass', '—', '# Saved look', 'No saved looks yet (off)']);
    UI.presets.getLook = () => null;
    UI.presets.list = () => { throw new Error('not ready'); };
    assert.deepEqual(labels(PS.addMenuItems()), ['Empty pass', '—', '# Saved look', 'No saved looks yet (off)'], 'a failing list() is "nothing yet"');
    UI.presets.list = () => [];
    assert.deepEqual(labels(PS.addMenuItems()), ['Empty pass', '—', '# Saved look', 'No saved looks yet (off)']);

    // "Empty pass" = S.addPass(): one undo step, 50%, reading the passes below, made active.
    const h0 = history();
    PS.addMenuItems()[0].onSelect();
    assert.equal(history() - h0, 1);
    assert.deepEqual(names(), ['Base', 'Pass 2']);
    assert.equal(S.pass().name, 'Pass 2');
    assert.deepEqual([S.pass().opacity, S.pass().source], [0.5, 'previous']);

    // With saved looks: one item each (newest first, as list() orders them), the description as hint.
    const calls = stubPresets(t, {
      u_warm: savedLook(LS, 'Warm Glow', [['exposure', 'subject', { stops: 0.3 }], ['warmCool', 'post', { temperature: 30 }]], 0.8),
      u_teal: savedLook(LS, 'Teal Night', [['tealOrange', 'post']])
    });
    const items = PS.addMenuItems();
    assert.deepEqual(labels(items), ['Empty pass', '—', '# Saved look', 'Warm Glow', 'Teal Night']);
    assert.deepEqual(Array.from(items.slice(3), (it) => it.hint), ['2 tools', '1 tool']);
    assert.equal(items[3].title, 'Stack “Warm Glow” on top, at half its strength');
    // With the bottom pass active (as after loading a stack) the look still goes on top.
    S.selectPass(S.look.passes[0].id);
    const h1 = history();
    toasts.length = 0;
    items[3].onSelect();
    assert.deepEqual(Array.from(calls), ['u_warm'], 'the look comes from UI.presets.getLook');
    assert.equal(history() - h1, 1, 'one undo step');
    assert.deepEqual(names(), ['Base', 'Pass 2', 'Warm Glow'], 'stacked on top of the stack');
    const p = S.pass();
    assert.equal(p.name, 'Warm Glow', 'the new pass is active');
    assert.equal(p.source, 'original');
    assert.ok(Math.abs(p.opacity - 0.5 * 0.8) < 1e-9, '50% of the saved strength');
    assert.deepEqual(Array.from(p.tools, (x) => x.type), ['exposure', 'warmCool']);
    assert.deepEqual(toasts, [['Stacked “Warm Glow” as a pass at 40%', 'ok']], 'one toast');

    // A full look: everything is off and the menu says why.
    while (S.look.passes.length < LS.look.MAX_PASSES) S.addPass();
    const fullItems = PS.addMenuItems();
    assert.match(fullItems[0].header, /at most 32 passes/);
    assert.ok(fullItems.filter((it) => it.label).every((it) => it.disabled), 'every item is off');
  } finally { t.env.dispose(); }
});

test('passes: "+" › saved looks are grouped by folder like My Looks (A-Z, Unfiled last, newest first in each)', () => {
  const t = passEnv();
  const { LS, PS, names } = t;
  try {
    const look = (name, category) => Object.assign(savedLook(LS, name || 'x', [['fade', 'post']]), { name, category });
    // list() order is newest first; folders come A-Z (case and numbers sorted like My Looks).
    stubPresets(t, {
      u1: look('Mono Grain', 'Film'),
      u2: look('Golden Hour', ''),
      u3: look('Soft Skin', 'portraits after dark'),
      u4: look('Teal Night', 'Film'),
      u5: look('', ''),
      u6: look('Bleach Day', 'Film 2'),
      u7: look('Old Default', 'My Looks')
    });
    const items = Array.from(PS.addMenuItems());
    const shape = items.map((it) => it.separator ? '—' : it.header ? '# ' + it.header : it.label);
    assert.deepEqual(shape, ['Empty pass', '—',
      '# Film', 'Mono Grain', 'Teal Night',
      '# Film 2', 'Bleach Day',
      '# portraits after dark', 'Soft Skin',
      '# Unfiled', 'Golden Hour', 'Untitled Look', 'Old Default']);
    // Each look is still one click: it stacks that look (on top).
    items.find((it) => it.label === 'Soft Skin').onSelect();
    assert.deepEqual(names().slice(-1), ['Soft Skin']);
    assert.equal(items.find((it) => it.label === 'Untitled Look').title, 'Stack “Untitled Look” on top, at half its strength', 'the fallback name');
    // Nothing filed: one "Saved look" header, as before.
    stubPresets(t, { a: look('One', ''), b: look('Two', '') });
    assert.deepEqual(Array.from(PS.addMenuItems(), (it) => it.separator ? '—' : it.header ? '# ' + it.header : it.label),
      ['Empty pass', '—', '# Saved look', 'One', 'Two']);
  } finally { t.env.dispose(); }
});

test('passes: the "…" menu of a pass: Duplicate, Rename…, Move up/down, Delete', () => {
  const t = passEnv();
  const { S, PS, names } = t;
  try {
    const labels = (id) => Array.from(PS.passMenuItems(id), (it) => it.separator ? '—' : it.label + (it.disabled ? ' (off)' : ''));
    const base = S.pass().id;
    assert.deepEqual(labels(base), ['Duplicate', 'Rename…', '—', 'Move up (off)', 'Move down (off)', '—', 'Delete (off)'], 'the only pass can\'t move or go');
    assert.equal(PS.passMenuItems('p_nope').length, 0, 'no menu for an unknown pass');
    const [a, b, c] = threePasses(t);
    assert.deepEqual(labels(c), ['Duplicate', 'Rename…', '—', 'Move up (off)', 'Move down', '—', 'Delete'], 'the top pass');
    assert.deepEqual(labels(a), ['Duplicate', 'Rename…', '—', 'Move up', 'Move down (off)', '—', 'Delete'], 'the bottom pass');
    const item = (id, label) => Array.from(PS.passMenuItems(id)).find((it) => it.label === label);
    item(c, 'Move down').onSelect();
    assert.deepEqual(names(), ['A', 'C', 'B']);
    item(a, 'Move up').onSelect();
    assert.deepEqual(names(), ['C', 'A', 'B']);
    item(b, 'Duplicate').onSelect();
    assert.deepEqual(names(), ['C', 'A', 'B', 'B copy']);
    assert.equal(S.pass().name, 'B copy', 'the copy is active');
    item(S.pass().id, 'Delete').onSelect();
    assert.deepEqual(names(), ['C', 'A', 'B']);
    item(b, 'Rename…').onSelect(); // inline rename needs the panel's DOM: nothing happens headless
    assert.deepEqual(names(), ['C', 'A', 'B']);
    assert.equal(base, a);
  } finally { t.env.dispose(); }
});

// ---------------------------------------------------------------------------
// Dropping a saved look
// ---------------------------------------------------------------------------
test('passes: a saved look dropped on the panel is stacked by value at its slot and made active; on the strip it goes on top', () => {
  const t = passEnv();
  const { S, LS, PS, names, history, toasts } = t;
  try {
    threePasses(t);
    const looks = { u_film: savedLook(LS, 'Film Grain', [['grain', 'post'], ['fade', 'post']], 1) };
    const calls = stubPresets(t, looks);
    const n = S.look.passes.length;
    // The data a My Looks card carries; dragover can only see the types.
    const transfer = (data) => ({
      types: Object.keys(data),
      getData: (type) => (Object.prototype.hasOwnProperty.call(data, type) ? data[type] : '')
    });
    assert.equal(PS.isLookDrag({ dataTransfer: transfer({ [LOOK_MIME]: 'u_film' }) }), true, 'recognised by its type');
    assert.equal(PS.isLookDrag({ dataTransfer: transfer({ 'text/plain': 'x' }) }), false);
    S.setDrag({ kind: 'new', type: 'grain', stages: ['post'], name: 'Grain' });
    assert.equal(PS.isLookDrag({ dataTransfer: transfer({ [LOOK_MIME]: 'u_film' }) }), false, 'a tool drag is not a look drag');
    S.setDrag(null);

    // From the drag payload (S.drag), into the slot between the 2nd and 3rd row (look.passes index 1).
    S.setDrag({ kind: 'look', lookId: 'u_film', name: 'Film Grain', stages: [] });
    assert.equal(PS.isLookDrag(null), true);
    const h0 = history();
    const res = PS.dropLook({}, PS.insertIndex(2, n));
    assert.equal(res.error, undefined);
    assert.deepEqual(Array.from(calls), ['u_film']);
    assert.equal(S.drag, null, 'the drag is over');
    assert.equal(history() - h0, 1, 'one undo step');
    assert.deepEqual(names(), ['A', 'Film Grain', 'B', 'C']);
    assert.equal(S.pass().name, 'Film Grain', 'the new pass is active');
    assert.deepEqual([S.pass().opacity, S.pass().source, S.pass().blend], [0.5, 'original', 'normal']);

    // By value: the stack keeps its own copy, with fresh ids, whatever happens to the look it was
    // handed (or to the saved look) afterwards.
    const handed = calls.handed[0];
    const handedIds = new Set([handed.passes[0].id].concat(LS.look.allTools(handed).map((x) => x.id)));
    assert.ok([S.pass().id].concat(Array.from(S.pass().tools, (x) => x.id)).every((id) => !handedIds.has(id)), 'fresh pass and tool ids');
    const stacked = JSON.stringify(S.look);
    handed.passes[0].tools[0].params.amount = 0.99;
    handed.passes[0].tools.push(handed.passes[0].tools[0]);
    handed.name = 'Renamed';
    looks.u_film.passes[0].tools.length = 0;
    delete looks.u_film;
    assert.equal(JSON.stringify(S.look), stacked);

    // From the drag data alone (a card of another window): the look MIME, then text/plain.
    looks.u_two = savedLook(LS, 'Second', [['vignette', 'lens']]);
    PS.dropLook({ dataTransfer: transfer({ [LOOK_MIME]: 'u_two' }) }, PS.insertIndex(0, S.look.passes.length));
    assert.deepEqual(names().slice(-1), ['Second'], 'slot 0 = on top');
    looks.u_three = savedLook(LS, 'Third', [['sharpen', 'post']]);
    PS.dropLook({ dataTransfer: transfer({ 'text/plain': 'chimerafx-look:u_three' }) }, PS.insertIndex(S.look.passes.length, S.look.passes.length));
    assert.equal(names()[0], 'Third', 'the last slot = at the bottom');

    // A drop on the chain strip (no slot: dropLook(e, null)) stacks on top, whatever pass is active, with one toast.
    S.selectPass(S.look.passes[0].id);
    looks.u_strip = savedLook(LS, 'Strip', [['fade', 'post', { amount: 0.3 }]], 0.6);
    S.setDrag({ kind: 'look', lookId: 'u_strip', name: 'Strip', stages: [] });
    toasts.length = 0;
    const h2 = history();
    const strip = PS.dropLook({}, null);
    assert.equal(strip.error, undefined);
    assert.equal(history() - h2, 1, 'one undo step');
    assert.deepEqual(names().slice(-1), ['Strip'], 'on top of the stack');
    assert.equal(S.pass().name, 'Strip', 'made active');
    assert.deepEqual(toasts, [['Stacked “Strip” as a pass at 30%', 'ok']], 'one toast');

    // Unknown or missing ids change nothing.
    const h1 = history(), before = JSON.stringify(S.look);
    toasts.length = 0;
    assert.equal(PS.dropLook({ dataTransfer: transfer({ [LOOK_MIME]: 'u_gone' }) }, 0).error, 'missing');
    assert.deepEqual(toasts, [['That saved look is no longer in My Looks.', 'warn']]);
    assert.equal(PS.dropLook({ dataTransfer: transfer({}) }, 0).error, 'missing');
    assert.equal(PS.stackSaved(null).error, 'missing');
    assert.equal(history(), h1);
    assert.equal(JSON.stringify(S.look), before);
    // Without UI.presets.getLook a drop can't be resolved.
    delete t.UI.presets.getLook;
    assert.equal(PS.stackSaved('u_two').error, 'unavailable');
    assert.equal(PS.stackLook('u_two').error, 'unavailable');
    assert.deepEqual(toasts.slice(-1), [['Saved looks can’t be stacked here yet.', 'warn']]);
    assert.deepEqual(t.env.domAccess, []);
  } finally { t.env.dispose(); }
});

test('passes: a saved stack that doesn\'t fit adds nothing and says how many passes it needs; the drop effect follows the card', () => {
  const t = passEnv();
  const { S, LS, PS, history, toasts } = t;
  try {
    // A saved stack of three passes with a letterbox in Top (four passes once stacked: the Top tools
    // get a "Top · Big Stack" pass), and only three places left: all or nothing.
    const big = savedLook(LS, 'Big Stack', [['grain', 'post']]);
    const two = LS.look.addPass(big, { name: 'Two', opacity: 0.5 });
    LS.look.addTool(big, 'fade', 'post', { amount: 0.3 }, null, { passId: two.id });
    const three = LS.look.addPass(big, { name: 'Three', opacity: 0.5 });
    LS.look.addTool(big, 'vignette', 'lens', {}, null, { passId: three.id });
    LS.look.addTool(big, 'letterbox', 'top', {});
    const blank = savedLook(LS, 'Blank', [['exposure', 'subject', { stops: 0 }]]);
    stubPresets(t, { u_big: big, u_one: savedLook(LS, 'One', [['fade', 'post']]), u_blank: blank });
    while (S.look.passes.length < LS.look.MAX_PASSES - 3) S.addPass();
    const h0 = history(), before = JSON.stringify(S.look), active = S.activePassId;
    toasts.length = 0;
    const res = PS.stackLook('u_big');
    assert.deepEqual([res.error, res.needed, res.name], ['full', 4, 'Big Stack']);
    assert.equal(history(), h0, 'no undo step');
    assert.equal(JSON.stringify(S.look), before, 'nothing was added');
    assert.equal(S.activePassId, active);
    assert.deepEqual(toasts, [['“Big Stack” needs 4 free passes — a look holds at most 32.', 'warn']]);
    // Nothing in a look changes the image: nothing to stack, and it says so.
    toasts.length = 0;
    assert.deepEqual(plain(PS.stackLook('u_blank')), { error: 'empty', name: 'Blank' });
    assert.deepEqual(toasts, [['“Blank” has no tools to stack.', 'warn']]);
    assert.equal(history(), h0);
    // With room, the whole block goes in, in one undo step.
    S.removePass(S.look.passes[1].id);
    toasts.length = 0;
    const h1 = history();
    const ok = PS.stackLook('u_big');
    assert.equal(ok.passes.length, 4);
    assert.equal(history() - h1, 1);
    assert.equal(S.look.passes.length, LS.look.MAX_PASSES);
    assert.deepEqual(Array.from(ok.passes, (p) => p.name), ['Base · Big Stack', 'Two · Big Stack', 'Three · Big Stack', 'Top · Big Stack']);
    // Its passes show their re-weighted opacities (and its own strength may be below 100%): no "50%".
    assert.deepEqual(toasts, [['Stacked “Big Stack” as 4 passes, at half its strength', 'ok']]);
    // A full look: one pass needed.
    toasts.length = 0;
    assert.deepEqual(plain(PS.stackLook('u_one')), { error: 'full', name: 'One', needed: 1 });
    assert.deepEqual(toasts, [['“One” needs 1 free pass — a look holds at most 32.', 'warn']]);
    S.undo();
    assert.equal(PS.stackSaved('u_one').passes.length, 1, 'a look that fits is stacked');

    // The drop effect matches what the dragged card allows (else the browser refuses the drop).
    const fx = (a) => PS.lookDropEffect({ dataTransfer: { effectAllowed: a } });
    assert.deepEqual(['copy', 'all', 'uninitialized', 'copyMove', 'copyLink', 'move', 'linkMove', 'link'].map(fx),
      ['copy', 'copy', 'copy', 'copy', 'copy', 'move', 'move', 'link']);
    assert.equal(PS.lookDropEffect({}), 'copy');
    assert.equal(PS.lookDropEffect(null), 'copy');
  } finally { t.env.dispose(); }
});

// ---------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------
test('passes: Alt+] / Alt+[ make the pass above / below active; typing and other modifiers are left alone', () => {
  const t = passEnv();
  const { S, env } = t;
  try {
    const [a, b, c] = threePasses(t);
    S.installKeyboard();
    env.state.allowBody = true;
    const keydown = env.listeners.document.filter((l) => l.type === 'keydown').map((l) => l.fn);
    assert.equal(keydown.length, 1, 'UI.state installs one keydown listener');
    const press = (o) => {
      const e = Object.assign({ key: '', code: '', altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, repeat: false, target: env.body, defaultPrevented: false }, o);
      e.preventDefault = () => { e.defaultPrevented = true; };
      keydown[0](e);
      return e;
    };
    S.selectPass(a);
    let e = press({ key: '‘', code: 'BracketRight', altKey: true }); // Mac: Option+] types a quote
    assert.equal(S.activePassId, b, 'Alt+] -> the pass above');
    assert.equal(e.defaultPrevented, true);
    press({ key: ']', altKey: true }); // no code (older engines): the key decides
    assert.equal(S.activePassId, c);
    e = press({ key: '‘', code: 'BracketRight', altKey: true });
    assert.equal(S.activePassId, c, 'the top pass stays active at the top');
    assert.equal(e.defaultPrevented, true);
    press({ key: '“', code: 'BracketLeft', altKey: true });
    assert.equal(S.activePassId, b, 'Alt+[ -> the pass below');
    press({ key: '[', altKey: true });
    assert.equal(S.activePassId, a);
    press({ key: '[', code: 'BracketLeft', altKey: true });
    assert.equal(S.activePassId, a, 'the bottom pass stays active at the bottom');

    // Left alone: typing in a field, a modal, other modifiers, the bare brackets (the curve editor's keys).
    const untouched = (o, why) => {
      const before = S.activePassId;
      const ev = press(o);
      assert.equal(S.activePassId, before, why);
      assert.equal(ev.defaultPrevented, !!o.defaultPrevented, why + ': not consumed');
    };
    untouched({ code: 'BracketRight', key: ']', altKey: true, target: { tagName: 'INPUT', type: 'text' } }, 'typing in a text field');
    untouched({ code: 'BracketRight', key: ']', altKey: true, target: { tagName: 'TEXTAREA' } }, 'typing in a text area');
    untouched({ code: 'BracketRight', key: ']', altKey: true, metaKey: true }, 'Cmd+Alt+]');
    untouched({ code: 'BracketRight', key: ']', altKey: true, ctrlKey: true }, 'Ctrl+Alt+] (AltGr on Windows types brackets)');
    untouched({ code: 'BracketRight', key: ']', altKey: true, shiftKey: true }, 'Shift+Alt+]');
    untouched({ code: 'BracketRight', key: ']' }, 'a bare ]');
    untouched({ code: 'BracketRight', key: ']', altKey: true, defaultPrevented: true }, 'an event a control already handled');
    // Undo still works the same way after switching (no undo steps for switching passes).
    assert.equal(S.historyInfo().undoLabel, 'Add pass');
  } finally { t.env.dispose(); }
});

// ---------------------------------------------------------------------------
// A tiny DOM, just enough for UI.passes.init (rows, focus, keys, the rename field): elements with
// attributes, classes, children, compound/descendant selectors, bubbling events and focus
// (blur / focusout, then focus / focusin; a blur handler that moves the focus wins, as in
// browsers). No layout: every box is 0 x 0 unless a test sets el._rect ({ left, right, top,
// bottom }); scrollLeft never goes below 0.
// ---------------------------------------------------------------------------
function makeDom() {
  const SVGNS = 'http://www.w3.org/2000/svg';
  const dom = { activeElement: null, focusLog: [] };
  function listenable(o) {
    o._l = Object.create(null);
    o.addEventListener = (type, fn, opt) => { (o._l[type] = o._l[type] || []).push({ fn, capture: opt === true || !!(opt && opt.capture) }); };
    o.removeEventListener = (type, fn) => { o._l[type] = (o._l[type] || []).filter((x) => x.fn !== fn); };
  }
  function parseCompound(sel) {
    const out = { tag: null, classes: [], attrs: [], id: null };
    const re = /^([a-zA-Z][\w-]*)|\.([\w-]+)|#([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g;
    let m;
    while ((m = re.exec(sel))) {
      if (m[1]) out.tag = m[1].toUpperCase();
      else if (m[2]) out.classes.push(m[2]);
      else if (m[3]) out.id = m[3];
      else out.attrs.push([m[4], m[5]]);
    }
    return out;
  }
  function matchCompound(el, c) {
    if (!el || el.nodeType !== 1) return false;
    if (c.tag && el.tagName !== c.tag) return false;
    if (c.id && el.getAttribute('id') !== c.id) return false;
    if (!c.classes.every((k) => el._classes.has(k))) return false;
    return c.attrs.every(([k, v]) => (v === undefined ? el.getAttribute(k) !== null : el.getAttribute(k) === v));
  }
  function matches(el, sel) {
    return sel.split(',').some((part) => {
      const chain = part.trim().split(/\s+/).map(parseCompound);
      if (!matchCompound(el, chain[chain.length - 1])) return false;
      let k = chain.length - 2;
      for (let n = el.parentNode; n && k >= 0; n = n.parentNode) if (matchCompound(n, chain[k])) k--;
      return k < 0;
    });
  }
  class Text {
    constructor(t) { this.nodeType = 3; this.data = t; this.parentNode = null; this.childNodes = []; }
    get textContent() { return this.data; }
    cloneNode() { return new Text(this.data); }
  }
  class El {
    constructor(tag, ns) {
      this.localName = tag; this.tagName = ns === SVGNS ? tag : tag.toUpperCase(); this.namespaceURI = ns || null;
      this.nodeType = 1; this.childNodes = []; this.parentNode = null; this.attrs = Object.create(null);
      this._classes = new Set(); this.style = { cssText: '', setProperty() {}, removeProperty() {} };
      this.hidden = false; this.disabled = false; this.value = ''; this.scrollTop = 0; this._scrollLeft = 0; this._tab = undefined; this._rect = null;
      listenable(this);
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get scrollLeft() { return this._scrollLeft; }
    set scrollLeft(v) { this._scrollLeft = Math.max(0, Number(v) || 0); }
    get classList() {
      const s = this._classes;
      return {
        add: (...c) => c.forEach((x) => s.add(x)), remove: (...c) => c.forEach((x) => s.delete(x)), contains: (c) => s.has(c),
        toggle: (c, on) => { const want = on === undefined ? !s.has(c) : !!on; if (want) s.add(c); else s.delete(c); return want; }
      };
    }
    get type() { return this.attrs.type || (this.tagName === 'BUTTON' ? 'submit' : 'text'); }
    get id() { return this.attrs.id || ''; }
    get tabIndex() { return this._tab !== undefined ? this._tab : (/^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(this.tagName) ? 0 : -1); }
    set tabIndex(v) { this._tab = Number(v); }
    get draggable() { return this.attrs.draggable === 'true'; }
    set draggable(v) { this.attrs.draggable = v ? 'true' : 'false'; }
    setAttribute(k, v) {
      if (k === 'class') this.className = v;
      else if (k === 'tabindex') this._tab = Number(v);
      else if (k === 'hidden') this.hidden = true;
      else this.attrs[k] = String(v);
    }
    getAttribute(k) {
      if (k === 'class') return this._classes.size ? this.className : null;
      if (k === 'tabindex') return this._tab === undefined ? null : String(this._tab);
      if (k === 'hidden') return this.hidden ? '' : null;
      return k in this.attrs ? this.attrs[k] : null;
    }
    hasAttribute(k) { return this.getAttribute(k) !== null; }
    removeAttribute(k) { if (k === 'hidden') this.hidden = false; else delete this.attrs[k]; }
    appendChild(c) { return this.insertBefore(c, null); }
    insertBefore(c, ref) {
      if (c.parentNode) c.parentNode.removeChild(c);
      const i = ref ? this.childNodes.indexOf(ref) : -1;
      if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c);
      c.parentNode = this;
      return c;
    }
    removeChild(c) {
      const i = this.childNodes.indexOf(c);
      if (i >= 0) this.childNodes.splice(i, 1);
      c.parentNode = null;
      // A removed focused element loses the focus without a blur event (Chrome).
      if (dom.activeElement && c.nodeType === 1 && c.contains(dom.activeElement)) dom.activeElement = dom.body;
      return c;
    }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
    set textContent(v) {
      this.childNodes.forEach((n) => { n.parentNode = null; });
      this.childNodes = [];
      if (v !== '' && v !== null && v !== undefined) this.appendChild(new Text(String(v)));
    }
    set innerHTML(v) { this.textContent = ''; if (/^\s*<svg/.test(v)) this.appendChild(new El('svg', SVGNS)); }
    contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
    closest(sel) { for (let x = this; x && x.nodeType === 1; x = x.parentNode) if (matches(x, sel)) return x; return null; }
    matches(sel) { return matches(this, sel); }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => n.childNodes.forEach((c) => { if (c.nodeType === 1) { if (matches(c, sel)) out.push(c); walk(c); } });
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    cloneNode(deep) {
      const c = new El(this.localName, this.namespaceURI);
      Object.assign(c.attrs, this.attrs);
      c._classes = new Set(this._classes);
      if (deep) this.childNodes.forEach((n) => c.appendChild(n.cloneNode(true)));
      return c;
    }
    focus() { dom.focus(this); }
    blur() { if (dom.activeElement === this) dom.focus(dom.body); }
    select() {}
    dispatchEvent(ev) { return dom.dispatch(this, ev); }
    getBoundingClientRect() {
      const r = Object.assign({ left: 0, top: 0, right: 0, bottom: 0 }, this._rect);
      return Object.assign(r, { width: r.right - r.left, height: r.bottom - r.top });
    }
    get offsetTop() { return 0; }
    get offsetHeight() { return 0; }
    get clientHeight() { return 0; }
    get clientWidth() { return 0; }
    get scrollWidth() { return 0; }
  }
  const document = {
    nodeType: 9, readyState: 'complete',
    createElement: (t) => new El(t), createElementNS: (ns, t) => new El(t, ns), createTextNode: (t) => new Text(t),
    getElementById: (id) => document.body.querySelector('#' + id),
    querySelector: (s) => document.body.querySelector(s), querySelectorAll: (s) => document.body.querySelectorAll(s),
    get activeElement() { return dom.activeElement; },
    contains: (n) => document.body.contains(n)
  };
  listenable(document);
  document.body = new El('body');
  document.body.parentNode = document;
  dom.body = document.body;
  dom.activeElement = document.body;
  dom.document = document;
  dom.El = El;
  dom.matches = matches;
  /** Dispatches a synthetic event up the tree (capture, then bubble), like the browser. */
  dom.dispatch = (target, ev) => {
    ev.target = target;
    ev.defaultPrevented = false;
    let stopped = false;
    ev.preventDefault = () => { ev.defaultPrevented = true; };
    ev.stopPropagation = () => { stopped = true; };
    ev.stopImmediatePropagation = () => { stopped = true; };
    const path = [];
    for (let n = target; n; n = n.parentNode) path.push(n);
    const fire = (node, capture) => {
      ev.currentTarget = node;
      ((node._l && node._l[ev.type]) || []).slice().forEach((l) => { if (l.capture === capture) l.fn.call(node, ev); });
    };
    for (let i = path.length - 1; i > 0 && !stopped; i--) fire(path[i], true);
    if (!stopped) { fire(target, true); fire(target, false); }
    if (ev.bubbles !== false) for (let i = 1; i < path.length && !stopped; i++) fire(path[i], false);
    return !ev.defaultPrevented;
  };
  /** Moves the focus: blur + focusout on the old element, then focus + focusin on the new one. */
  dom.focus = (el) => {
    const prev = dom.activeElement;
    if (prev === el) return;
    dom.activeElement = document.body;
    if (prev && prev !== document.body) {
      dom.dispatch(prev, { type: 'blur', bubbles: false });
      dom.dispatch(prev, { type: 'focusout', bubbles: true, relatedTarget: el });
      if (dom.activeElement !== document.body) return; // a blur handler moved the focus: the click's focus is lost
    }
    dom.activeElement = el || document.body;
    if (el && el !== document.body) {
      dom.focusLog.push(el);
      dom.dispatch(el, { type: 'focus', bubbles: false });
      dom.dispatch(el, { type: 'focusin', bubbles: true, relatedTarget: prev });
    }
  };
  /** A keydown on `target` (key, modifiers), like a real key press. Returns the event. */
  dom.key = (target, key, mods = {}) => {
    const ev = Object.assign({ type: 'keydown', bubbles: true, key, code: '', altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, repeat: false }, mods);
    dom.dispatch(target, ev);
    return ev;
  };
  return dom;
}

/**
 * The built UI over makeDom(), with the pass panel built into a column of the body (as 70-chain.js
 * does; { chain: true }: the whole chain footer, UI.chain.init) and the global keyboard installed.
 * UI.widgets' slider and choice are left out (the rows work without them); UI.dom.menu and
 * UI.dom.toast are recorded.
 */
function panelEnv(opts = {}) {
  const dom = makeDom();
  const timers = new Set();
  const errors = [];
  const sb = {
    console: { log: console.log, info() {}, warn() {}, error: (...a) => errors.push(a.map(String).join(' ')) },
    navigator: { platform: 'MacIntel', userAgent: 'node-ui-passes-test' },
    location: { search: '', hash: '', href: 'http://127.0.0.1:4317/ui/index.html', protocol: 'http:' },
    document: dom.document,
    addEventListener() {}, removeEventListener() {},
    setTimeout(fn, ms) { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); if (t.unref) t.unref(); timers.add(t); return t; },
    clearTimeout(t) { timers.delete(t); clearTimeout(t); },
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64')
  };
  sb.window = sb;
  sb.self = sb;
  vm.createContext(sb);
  vm.runInContext(read(join(BUILDER, 'chimerafx-engine.js')), sb, { filename: 'chimerafx-engine.js' });
  vm.runInContext(read(join(BUILDER, 'chimerafx-ui.js')), sb, { filename: 'chimerafx-ui.js' });
  const UI = sb.ChimeraFXUI, S = UI.state, LS = sb.ChimeraFX, PS = UI.passes;
  const menus = [], toasts = [];
  UI.dom.menu = (anchor, items, o) => { menus.push({ anchor, items, opts: o, focus: dom.activeElement }); return { close() {} }; };
  UI.dom.toast = (text, o) => { toasts.push([text, o && o.kind]); return { close() {}, update() {} }; };
  delete UI.widgets.slider;
  delete UI.widgets.choice;
  S.init(null);
  S.installKeyboard();
  const column = dom.document.createElement('div');
  dom.body.appendChild(column);
  if (opts.chain) UI.chain.init(column); else PS.init(column);
  const row = (name) => {
    const p = S.look.passes.find((x) => x.name === name);
    return p ? column.querySelector('.pass-row[data-id="' + p.id + '"]') : null;
  };
  return {
    dom, UI, S, LS, PS, column, menus, toasts, errors, row,
    dispose() { timers.forEach((t) => clearTimeout(t)); timers.clear(); }
  };
}

test('passes: E, Delete, F2 and Shift+F10 on a row\'s eye, source or "…" act on that pass, never on the selected tool', () => {
  const t = panelEnv();
  const { dom, S, LS, row, menus } = t;
  try {
    S.setPass(S.pass().id, { name: 'Base' }, { final: true });
    S.addPass({ name: 'Grade' });
    S.addPass({ name: 'Glow' });
    const box = S.addTool('letterbox', 'top', null, {}); // selected; a Top tool stays selected across passes
    assert.equal(S.selectedId, box.id);
    const grade = () => S.look.passes.find((p) => p.name === 'Grade');
    const btn = (name, cls) => row(name).querySelector('.' + cls);
    assert.ok(btn('Grade', 'pass-eye') && btn('Grade', 'pass-src') && btn('Grade', 'pass-more'), 'stacked rows have an eye, a source switch and "…"');

    // E on the eye (its tooltip says "Hide this pass (E)"): hides that pass; the tool stays on.
    let ev = dom.key(btn('Grade', 'pass-eye'), 'e');
    assert.equal(grade().enabled, false, 'E on the eye hides the pass');
    assert.equal(S.getTool(box.id).enabled, true, 'the selected tool is untouched');
    assert.equal(ev.defaultPrevented, true);
    // E on the source switch shows it again.
    dom.key(btn('Grade', 'pass-src'), 'E');
    assert.equal(grade().enabled, true);
    assert.equal(S.getTool(box.id).enabled, true);

    // "…" click: the row takes the focus before the menu opens, so the menu gives it back to the row.
    dom.dispatch(btn('Grade', 'pass-more'), { type: 'click', bubbles: true });
    const m = menus[menus.length - 1];
    assert.equal(m.anchor, btn('Grade', 'pass-more'), 'the menu opens under "…"');
    assert.equal(m.focus, row('Grade'), 'with the focus on the row (where Esc returns it)');
    assert.deepEqual(Array.from(m.items, (it) => it.label || '—'), ['Duplicate', 'Rename…', '—', 'Move up', 'Move down', '—', 'Delete']);
    // Shift+F10 on the eye opens the same menu, the focus on the row first.
    btn('Grade', 'pass-eye').focus();
    dom.key(btn('Grade', 'pass-eye'), 'F10', { shiftKey: true });
    assert.equal(menus.length, 2);
    assert.equal(menus[1].focus, row('Grade'));
    // F2 on "…" renames the pass.
    dom.key(btn('Grade', 'pass-more'), 'F2');
    const input = row('Grade').querySelector('.pass-name-input');
    assert.ok(input, 'F2 on "…" opens the rename field');
    assert.equal(dom.activeElement, input);
    dom.key(input, 'Escape');
    assert.equal(row('Grade').querySelector('.pass-name-input'), null);

    // Delete on "…" (e.g. after "…", Esc): deletes that pass, not the selected tool.
    const before = S.look.passes.length;
    btn('Grade', 'pass-more').focus();
    ev = dom.key(btn('Grade', 'pass-more'), 'Delete');
    assert.equal(S.look.passes.length, before - 1, 'Delete on "…" deletes the pass');
    assert.ok(!S.look.passes.some((p) => p.name === 'Grade'));
    assert.ok(S.getTool(box.id), 'the selected tool is still there');
    assert.equal(S.historyInfo().undoLabel, 'Delete pass “Grade”');
    S.undo();
    // Backspace on the eye, too.
    dom.key(btn('Grade', 'pass-eye'), 'Backspace');
    assert.ok(!S.look.passes.some((p) => p.name === 'Grade'));
    assert.ok(S.getTool(box.id));
    S.undo();

    // Enter / Space stay with the button (its click), arrows with the row only.
    const active = S.activePassId;
    ev = dom.key(btn('Grade', 'pass-eye'), 'Enter');
    assert.equal(ev.defaultPrevented, false, 'Enter on a button is the button\'s');
    assert.equal(S.activePassId, active, 'it does not select the pass');
    // Backstop: Delete / E from anywhere else in the pass panel never reach the tool shortcuts.
    const head = t.column.querySelector('.pass-head');
    dom.key(head, 'Delete');
    dom.key(head, 'e');
    assert.ok(S.getTool(box.id), 'Delete inside the panel never removes the selected tool');
    assert.equal(S.getTool(box.id).enabled, true, 'E inside the panel never disables it');
    // …while the same keys elsewhere still do.
    dom.key(dom.body, 'e');
    assert.equal(S.getTool(box.id).enabled, false, 'E elsewhere toggles the selected tool');
    assert.deepEqual(t.errors, []);
    assert.ok(LS.look.MAX_PASSES > 0);
  } finally { t.dispose(); }
});

test('passes: renaming — Enter / Escape go back to the row, a click elsewhere keeps its focus; Cmd/Ctrl keys reach the app', () => {
  const t = panelEnv();
  const { dom, S, row } = t;
  try {
    S.setPass(S.pass().id, { name: 'Base' }, { final: true });
    S.addPass({ name: 'Halo' });
    const haloId = row('Halo').getAttribute('data-id');
    const nameOf = () => S.getPass(haloId).name;
    const field = () => dom.body.querySelector('.pass-name-input');
    const search = dom.document.createElement('input');
    search.setAttribute('type', 'search');
    dom.body.appendChild(search);
    const doc = [];
    dom.document.addEventListener('keydown', (e) => { doc.push(e.key + (e.metaKey ? '+meta' : '') + (e.ctrlKey ? '+ctrl' : '')); });

    // Enter: commits, and the keyboard goes back to the row.
    row('Halo').focus();
    dom.key(row('Halo'), 'F2');
    assert.equal(dom.activeElement, field());
    field().value = 'Glow pass';
    dom.key(field(), 'Enter');
    assert.equal(nameOf(), 'Glow pass');
    assert.equal(field(), null);
    assert.equal(dom.activeElement, row('Glow pass'), 'Enter focuses the row');

    // Escape: keeps the old name, focuses the row.
    dom.key(row('Glow pass'), 'F2');
    field().value = 'Nope';
    dom.key(field(), 'Escape');
    assert.equal(nameOf(), 'Glow pass');
    assert.equal(dom.activeElement, row('Glow pass'), 'Escape focuses the row');

    // A click into another field: the blur commits the name and the focus stays in that field,
    // so typing there never reaches the row (E hid the pass, Backspace deleted it).
    dom.key(row('Glow pass'), 'F2');
    field().value = 'Halo';
    search.focus();
    assert.equal(nameOf(), 'Halo', 'the blur commits the name');
    assert.equal(field(), null);
    assert.equal(dom.activeElement, search, 'the focus stays where the click put it');
    const steps = S.historyInfo().undoLabel;
    dom.key(dom.activeElement, 't');
    dom.key(dom.activeElement, 'e');
    dom.key(dom.activeElement, 'Backspace');
    assert.equal(S.getPass(haloId).enabled, true, 'the pass is not hidden');
    assert.equal(S.look.passes.length, 2, 'nor deleted');
    assert.equal(S.historyInfo().undoLabel, steps);

    // In the field: plain keys stay there; Cmd/Ctrl shortcuts (Cmd+S: Save look) go on to the app.
    row('Halo').focus();
    dom.key(row('Halo'), 'F2');
    doc.length = 0;
    dom.key(field(), 'e');
    dom.key(field(), 'Delete');
    assert.deepEqual(doc, [], 'plain keys never reach the global shortcuts');
    assert.equal(S.getPass(haloId).enabled, true);
    dom.key(field(), 's', { metaKey: true });
    dom.key(field(), 'z', { ctrlKey: true });
    assert.deepEqual(doc, ['s+meta', 'z+ctrl'], 'Cmd/Ctrl shortcuts reach the document');
    assert.ok(field(), 'the field stays open');
    dom.key(field(), 'Escape');
    assert.equal(nameOf(), 'Halo');
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

// ---------------------------------------------------------------------------
// The chain footer: one row of tools per pass (70-chain.js), the pass cards beside them
// ---------------------------------------------------------------------------
/** A chain footer with passes A (bottom), B and C (top): tools in A and C, one in Top; C is active. */
function stackedChain() {
  const t = panelEnv({ chain: true });
  const { S, column } = t;
  S.setPass(S.pass().id, { name: 'A' }, { final: true });
  const exp = S.addTool('exposure', 'subject');
  const glow = S.addTool('glow', 'lens');
  S.addPass({ name: 'B' });
  S.addPass({ name: 'C' });
  const grain = S.addTool('grain', 'camera');
  const box = S.addTool('letterbox', 'top');
  S.select(null);
  const [a, b, c] = Array.from(S.look.passes, (p) => p.id);
  const cell = (passId, stage) => column.querySelector('.zone[data-stage="' + stage + '"][data-pass="' + passId + '"]');
  const chipOf = (id) => column.querySelector('.chip[data-id="' + id + '"]');
  return Object.assign(t, { a, b, c, cell, chipOf, tools: { exp, glow, grain, box } });
}

test('chain: one row per pass, top pass first beside its card; stage heads once; Top once, outside the table', () => {
  const t = stackedChain();
  const { S, column, a, b, c, cell, chipOf, tools, UI } = t;
  try {
    const table = column.querySelector('.chain-table');
    assert.ok(table && table.parentNode.classList.contains('chain-scroll'), 'the table scrolls in the footer');
    assert.ok(table.querySelector('.chain-passes'), 'the pass column is the table\'s first column');
    // Rows: top pass first, like the cards; each row's background and cells share its grid row.
    const lanes = Array.from(table.querySelectorAll('.lane'));
    assert.deepEqual(lanes.map((l) => l.getAttribute('data-pass')), [c, b, a], 'rows run top pass first');
    assert.deepEqual(Array.from(column.querySelectorAll('.pass-row'), (r) => r.getAttribute('data-id')), [c, b, a], 'as the cards do');
    lanes.forEach((l, i) => {
      assert.equal(l.style.gridRow, String(i + 2), 'row ' + i + ' sits in grid row ' + (i + 2) + ' (row 1: the heads)');
      for (const st of ['subject', 'matte', 'lens', 'camera', 'post']) assert.equal(cell(l.getAttribute('data-pass'), st).style.gridRow, String(i + 2));
    });
    // Stage heads once (no "+" there), cells per pass, the chips in their own pass's cells.
    assert.deepEqual(Array.from(table.querySelectorAll('.col-head'), (h) => h.getAttribute('data-stage')), ['subject', 'matte', 'lens', 'camera', 'post']);
    assert.equal(table.querySelectorAll('.col-head .zone-add').length, 0);
    assert.equal(table.querySelectorAll('.zone-arrow').length, 4, 'chevrons between the heads');
    assert.ok(cell(a, 'subject').contains(chipOf(tools.exp.id)) && cell(a, 'lens').contains(chipOf(tools.glow.id)));
    assert.ok(cell(c, 'camera').contains(chipOf(tools.grain.id)));
    assert.ok(cell(b, 'subject').classList.contains('is-empty'), 'an empty cell');
    assert.equal(cell(b, 'subject').getAttribute('aria-label'), 'Subject · B', 'cells say their stage and pass');
    assert.equal(cell(b, 'subject').querySelector('.zone-hint').getAttribute('aria-label'), 'Add a tool to Subject in B');
    assert.equal(cell(b, 'subject').querySelector('.zone-hint').tagName, 'BUTTON', 'an empty cell\'s hint is a button');
    // Top: one column, beside the table (never scrolled away), holding the Top group.
    const tops = column.querySelectorAll('.zone-any');
    assert.equal(tops.length, 1, 'one Top');
    assert.ok(!table.contains(tops[0]), 'outside the scrolling table');
    assert.ok(tops[0].contains(chipOf(tools.box.id)));
    // A stage no pass uses: its head is marked (narrow windows show only its icon).
    assert.deepEqual(Array.from(table.querySelectorAll('.col-head.is-empty'), (h) => h.getAttribute('data-stage')), ['matte', 'post']);
    // The active pass: its row tinted, its cells "active" (their hints in full); a hidden pass dims its row.
    assert.equal(column.querySelector('.lane.is-on').getAttribute('data-pass'), c);
    assert.ok(cell(c, 'post').classList.contains('is-active') && !cell(b, 'post').classList.contains('is-active'));
    S.selectPass(b);
    assert.equal(column.querySelector('.lane.is-on').getAttribute('data-pass'), b, 'another active pass moves the tint');
    S.togglePass(a, false);
    assert.ok(cell(a, 'lens').classList.contains('is-muted') && column.querySelector('.lane[data-pass="' + a + '"]').classList.contains('is-muted'));
    S.togglePass(a, true);
    // A click on a row (not on a chip) makes its pass active; a click on a chip selects it, in its pass.
    t.dom.dispatch(cell(a, 'matte'), { type: 'click', bubbles: true });
    assert.equal(S.activePassId, a, 'a click in a row');
    t.dom.dispatch(column.querySelector('.lane[data-pass="' + c + '"]'), { type: 'click', bubbles: true });
    assert.equal(S.activePassId, c, 'a click on the row behind the cells');
    t.dom.dispatch(chipOf(tools.glow.id), { type: 'click', bubbles: true });
    assert.deepEqual([S.selectedId, S.activePassId], [tools.glow.id, a], 'a chip of another pass: selected, its pass active');
    // Renaming a pass relabels its row; reordering passes reorders the rows (DOM order too).
    S.setPass(b, { name: 'Middle' }, { final: true });
    assert.equal(cell(b, 'lens').getAttribute('aria-label'), 'Lens · Middle');
    S.movePass(a, 2);
    assert.deepEqual(Array.from(table.querySelectorAll('.lane'), (l) => l.getAttribute('data-pass')), [a, c, b]);
    assert.equal(column.querySelector('.lane[data-pass="' + a + '"]').style.gridRow, '2');
    assert.ok(cell(a, 'lens').contains(chipOf(tools.glow.id)), 'the chips moved with their pass');
    // Deleting a pass takes its row away.
    S.removePass(b);
    assert.equal(column.querySelectorAll('.lane').length, 2);
    assert.equal(cell(b, 'subject'), null);
    assert.equal(UI.chain.SIZE.row, 52);
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('chain: a chip dropped on another pass\'s row moves the tool there; library tools go to the row they land on', () => {
  const t = stackedChain();
  const { S, dom, a, b, c, cell, chipOf, tools } = t;
  try {
    const transfer = () => ({ data: {}, types: [], setData(k, v) { this.data[k] = v; this.types.push(k); }, getData(k) { return this.data[k] || ''; }, effectAllowed: 'all', dropEffect: 'none' });
    const drag = (src, dst) => {
      const dt = transfer();
      dom.dispatch(src, { type: 'dragstart', bubbles: true, dataTransfer: dt });
      const over = { type: 'dragover', bubbles: true, dataTransfer: dt, clientX: 0, clientY: 0 };
      dom.dispatch(dst, over);
      const allowed = over.defaultPrevented;
      dom.dispatch(dst, { type: 'drop', bubbles: true, dataTransfer: dt, clientX: 0, clientY: 0 });
      dom.dispatch(src, { type: 'dragend', bubbles: true, dataTransfer: dt });
      return allowed;
    };
    const passOf = (id) => (S.passOfTool(id) || { name: 'Top' }).name;
    // Glow (Lens of A) onto Lens of B: it moves to B, selected, B active, one undo step.
    assert.equal(drag(chipOf(tools.glow.id), cell(b, 'lens')), true, 'Lens takes Glow in any row');
    assert.equal(passOf(tools.glow.id), 'B');
    assert.deepEqual([S.selectedId, S.activePassId], [tools.glow.id, b]);
    assert.ok(cell(b, 'lens').contains(chipOf(tools.glow.id)));
    assert.equal(S.historyInfo().undoLabel, 'Move Glow');
    S.undo();
    assert.equal(passOf(tools.glow.id), 'A', 'one undo step puts it back');
    assert.notEqual(S.historyInfo().undoLabel, 'Move Glow');
    // A stage that doesn't take the tool refuses it (and the cell is dimmed while dragging).
    const dt = transfer();
    dom.dispatch(chipOf(tools.grain.id), { type: 'dragstart', bubbles: true, dataTransfer: dt });
    assert.ok(cell(a, 'matte').classList.contains('drop-disallowed'), 'Matte, which Grain can\'t go into, is dimmed in every row');
    assert.ok(cell(b, 'camera').classList.contains('drop-allowed'));
    dom.dispatch(chipOf(tools.grain.id), { type: 'dragend', bubbles: true, dataTransfer: dt });
    assert.equal(cell(a, 'matte').classList.contains('drop-disallowed'), false, 'undimmed after the drag');
    assert.equal(drag(chipOf(tools.grain.id), cell(a, 'matte')), false);
    assert.equal(passOf(tools.grain.id), 'C', 'nothing moved');
    // Into Top, and out of Top into a row (that row, not the active pass).
    drag(chipOf(tools.grain.id), t.column.querySelector('.zone-any'));
    assert.equal(passOf(tools.grain.id), 'Top');
    S.selectPass(c);
    drag(chipOf(tools.grain.id), cell(a, 'camera'));
    assert.equal(passOf(tools.grain.id), 'A', 'from Top into the row it was dropped on');
    // A library tool (S.drag kind 'new', as 75-library sets it) dropped on a row joins that pass.
    S.selectPass(c);
    S.setDrag({ kind: 'new', type: 'fade', stages: ['subject', 'post'], name: 'Fade' });
    const over = { type: 'dragover', bubbles: true, dataTransfer: transfer(), clientX: 0, clientY: 0 };
    dom.dispatch(cell(b, 'post'), over);
    assert.equal(over.defaultPrevented, true);
    dom.dispatch(cell(b, 'post'), { type: 'drop', bubbles: true, dataTransfer: transfer(), clientX: 0, clientY: 0 });
    const fade = S.selectedTool();
    assert.deepEqual([fade.type, passOf(fade.id), fade.stage, S.activePassId], ['fade', 'B', 'post', b], 'added to B, selected, B active');
    // A cell's "+" menu adds to its own pass.
    S.selectPass(c);
    dom.dispatch(cell(a, 'post').querySelector('.zone-hint'), { type: 'click', bubbles: true });
    const menu = t.menus[t.menus.length - 1];
    menu.items.find((it) => it.label === 'Sharpen').onSelect();
    assert.deepEqual([S.selectedTool().type, passOf(S.selectedId)], ['sharpen', 'A'], 'the menu of A\'s Post adds to A');
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('chain: keys — Left/Right along the row, then Top; Up/Down the row above or below; Alt+Up/Down move the tool to that pass', () => {
  const t = stackedChain();
  const { S, dom, a, b, c, cell, chipOf, tools } = t;
  try {
    const where = (el) => {
      const z = el.closest('.zone');
      const p = S.getPass(z.getAttribute('data-pass'));
      return (p ? p.name : 'Top') + '/' + z.getAttribute('data-stage') + '/' + (el.classList.contains('chip') ? S.getTool(el.getAttribute('data-id')).type : el.className.split(' ')[0]);
    };
    const press = (k, mods) => dom.key(dom.activeElement, k, mods);
    // Tab order: the active row (C) and Top; other rows are reached with the arrows.
    const tabbable = () => Array.from(t.column.querySelectorAll('.chain-table .chip')).filter((x) => x.tabIndex === 0).map(where);
    assert.deepEqual(tabbable(), ['C/camera/grain']);
    assert.equal(chipOf(tools.box.id).tabIndex, 0, 'Top\'s chips always');
    chipOf(tools.grain.id).focus();
    press('ArrowRight');
    assert.equal(where(dom.activeElement), 'C/camera/zone-add', 'a cell\'s "+" after its chips');
    press('ArrowRight');
    assert.equal(where(dom.activeElement), 'C/post/zone-hint', 'an empty cell: its hint');
    press('ArrowRight');
    assert.equal(where(dom.activeElement), 'Top/top/letterbox', 'past the row: Top');
    press('ArrowLeft');
    assert.equal(where(dom.activeElement), 'C/post/zone-hint', 'and back to the row it came from');
    // Down: the same stage of the row below; the row holding the keyboard takes the Tab order.
    chipOf(tools.grain.id).focus();
    press('ArrowDown');
    assert.equal(where(dom.activeElement), 'B/camera/zone-hint');
    press('ArrowDown');
    assert.equal(where(dom.activeElement), 'A/camera/zone-hint');
    press('ArrowDown');
    assert.equal(where(dom.activeElement), 'A/camera/zone-hint', 'the bottom row: nowhere further');
    press('ArrowLeft');
    press('ArrowLeft');
    assert.equal(where(dom.activeElement), 'A/lens/glow');
    assert.deepEqual(tabbable(), ['A/subject/exposure', 'A/lens/glow'], 'the row with the keyboard is the Tab stop');
    press('ArrowUp');
    assert.equal(where(dom.activeElement), 'B/lens/zone-hint');
    // Alt+Up / Alt+Down: the tool goes to the pass above / below (same stage), one undo step each;
    // the focus stays on it; a selected tool stays selected, its new pass active.
    chipOf(tools.glow.id).focus();
    S.select(tools.glow.id);
    press('ArrowUp', { altKey: true });
    assert.equal(S.passOfTool(tools.glow.id).name, 'B');
    assert.equal(S.historyInfo().undoLabel, 'Move Glow');
    assert.equal(dom.activeElement, chipOf(tools.glow.id), 'the focus moved with it');
    assert.deepEqual([S.selectedId, S.activePassId], [tools.glow.id, b]);
    press('ArrowUp', { altKey: true });
    assert.equal(S.passOfTool(tools.glow.id).name, 'C');
    press('ArrowUp', { altKey: true });
    assert.equal(S.passOfTool(tools.glow.id).name, 'C', 'the top pass: it stays');
    press('ArrowDown', { altKey: true });
    assert.equal(S.passOfTool(tools.glow.id).name, 'B');
    // An unselected tool moves without changing the selection or the active pass.
    S.select(tools.exp.id);
    chipOf(tools.glow.id).focus();
    press('ArrowDown', { altKey: true });
    assert.equal(S.passOfTool(tools.glow.id).name, 'A');
    assert.deepEqual([S.selectedId, S.activePassId], [tools.exp.id, a]);
    // Alt+Left / Alt+Right still hop stages within the tool's own pass (another row than the active one).
    S.selectPass(c);
    chipOf(tools.exp.id).focus();
    press('ArrowRight', { altKey: true });
    assert.deepEqual([S.getTool(tools.exp.id).stage, S.passOfTool(tools.exp.id).name], ['matte', 'A'], 'to the next stage, in its own pass A');
    // In Top, Up / Down walk its chips and Alt+Up / Alt+Down reorder them.
    const sharp = S.addTool('sharpen', 'top');
    chipOf(tools.box.id).focus();
    press('ArrowDown');
    assert.equal(dom.activeElement, chipOf(sharp.id));
    press('ArrowUp', { altKey: true });
    assert.deepEqual(Array.from(S.look.top.tools, (x) => x.type), ['sharpen', 'letterbox']);
    // Enter selects, E toggles, Delete removes (the focus goes to the next stop).
    chipOf(tools.grain.id).focus();
    press('Enter');
    assert.equal(S.selectedId, tools.grain.id);
    press('e');
    assert.equal(S.getTool(tools.grain.id).enabled, false);
    press('e');
    press('Delete');
    assert.equal(S.getTool(tools.grain.id), null);
    assert.equal(where(dom.activeElement), 'C/camera/zone-hint', 'the emptied cell\'s hint takes the focus');
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('chain: the table scrolls under sticky heads: switching passes reveals the row, a loaded look starts at the top left, undo keeps the place', () => {
  const t = stackedChain();
  const { S, column, a, b, c, chipOf, tools, UI } = t;
  try {
    const scroll = column.querySelector('.chain-scroll');
    // Layout (the fake DOM has none): the scroller's box; the sticky pass column and heads stay
    // put; rows, cards and chips move with the scroll, as in a browser.
    scroll._rect = { left: 0, right: 1000, top: 700, bottom: 849 };
    column.querySelector('.chain-passes')._rect = { left: 0, right: 280, top: 700, bottom: 849 };
    column.querySelector('.chain-headband')._rect = { left: 280, right: 1000, top: 700, bottom: 722 };
    const at = (el, left, top, width, height, fixedX) => {
      Object.defineProperty(el, '_rect', {
        configurable: true,
        get: () => {
          const x = fixedX ? 0 : scroll.scrollLeft, y = scroll.scrollTop;
          return { left: left - x, right: left + width - x, top: top - y, bottom: top + height - y };
        }
      });
    };
    // Rows 52 px tall and 56 apart under the heads: C, B, A; each card beside its row.
    const layout = () => [c, b, a].forEach((id, i) => {
      at(column.querySelector('.lane[data-pass="' + id + '"]'), 280, 732 + 56 * i, 720, 52);
      at(column.querySelector('.pass-row[data-id="' + id + '"]'), 10, 732 + 56 * i, 260, 52, true);
    });
    layout();
    // A's row is below the visible part: making A active scrolls it into view (above the room
    // kept for the scrollbar), and keeps the sideways place.
    scroll.scrollLeft = 120;
    S.selectPass(a);
    assert.equal(scroll.scrollTop, 844 + 52 - (849 - 6 - 2), 'scrolled down to the row');
    assert.equal(scroll.scrollLeft, 120, 'the sideways place stays');
    // A row under the sticky heads scrolls down into view, 4 px under them.
    scroll.scrollTop = 80;
    S.selectPass(c);
    assert.equal(scroll.scrollTop, 80 - (722 + 4 - (732 - 80)), 'below the heads');
    // revealChip: a chip under the sticky pass column scrolls right of it, 8 px clear; one cut by
    // the right edge scrolls left; a visible one stays put.
    const chip = chipOf(tools.grain.id);
    at(chip, 430, 736, 168, 44);
    scroll.scrollLeft = 200;
    UI.chain.revealChip(chip);
    assert.equal(scroll.scrollLeft, 200 - (288 - 230));
    at(chip, 1100, 736, 168, 44);
    scroll.scrollLeft = 10;
    UI.chain.revealChip(chip);
    assert.equal(scroll.scrollLeft, 10 + (1268 - 10) - 992);
    at(chip, 533, 736, 168, 44);
    scroll.scrollLeft = 33;
    UI.chain.revealChip(chip);
    assert.equal(scroll.scrollLeft, 33);
    // A Top chip scrolls Top's own list (4 px for the ring), not the table.
    const topList = column.querySelector('.zone-any .zone-list');
    topList._rect = { left: 1010, right: 1200, top: 730, bottom: 840 };
    chipOf(tools.box.id)._rect = { left: 1150, right: 1318, top: 734, bottom: 778 };
    UI.chain.revealChip(chipOf(tools.box.id));
    assert.equal(topList.scrollLeft, 1318 - 1196);
    assert.equal(scroll.scrollLeft, 33);
    // Undo / redo keep the place; a loaded look starts at the top left.
    scroll.scrollLeft = 77;
    scroll.scrollTop = 40;
    S.addTool('fade', 'post');
    S.undo();
    assert.deepEqual([scroll.scrollLeft, scroll.scrollTop], [77, 40], 'undo keeps the place');
    S.redo();
    assert.deepEqual([scroll.scrollLeft, scroll.scrollTop], [77, 40], 'redo too');
    S.setLook(S.clone(S.look), { label: 'Load' });
    assert.deepEqual([scroll.scrollLeft, scroll.scrollTop], [0, 0], 'a loaded look starts at the top left (its active row in view)');
    // A click doesn't scroll at pointerdown (the chip would move from under the pointer): the
    // focus it gives reveals nothing; the selection that follows does.
    layout();
    const exp = chipOf(tools.exp.id);
    at(exp, 1100, 848, 168, 44);
    t.dom.dispatch(exp, { type: 'pointerdown', bubbles: true });
    exp.focus();
    assert.deepEqual([scroll.scrollLeft, scroll.scrollTop], [0, 0], 'a pointer\'s focus scrolls nothing');
    S.select(tools.exp.id);
    assert.equal(scroll.scrollLeft, 1268 - 992, 'selecting the clicked chip reveals it');
    assert.equal(scroll.scrollTop, 896 - 841, 'its row came into view with its pass');
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('chain: the footer grows with the passes up to 30% of the window in whole rows; the handle sets a height of its own', () => {
  const t = panelEnv({ chain: true });
  const { S, column, UI, dom } = t;
  const CH = UI.chain;
  try {
    // Pure sizes: 1 px border + 6 + 22 (heads) + 2 + 6 (scrollbar room) = 37, then 56 px a row.
    assert.deepEqual([CH.heightFor(1), CH.heightFor(2), CH.heightFor(5)], [93, 149, 317]);
    assert.equal(CH.heightFor(0), 93, 'at least one row');
    // Automatic: whole rows within 30% of the window below the toolbar (46 px tall at 760 and below).
    assert.equal(CH.autoHeight(5, 680), 149, '680 px: two rows');
    assert.equal(CH.autoHeight(5, 900), 205, '900 px: three');
    assert.equal(CH.autoHeight(5, 1080), 261, '1080 px: four');
    assert.equal(CH.autoHeight(5, 1200), 317, '1200 px: all five');
    assert.equal(CH.autoHeight(2, 1200), 149, 'never more rows than passes');
    assert.equal(CH.autoHeight(1, 680), 93);
    assert.deepEqual(plain(CH.heightRange(680)), { min: 93, max: 680 - 46 - 220 }, 'the user\'s own: one row up to the window less the toolbar and 220 px of viewer');
    assert.deepEqual(plain(CH.heightRange(300)), { min: 93, max: 93 });
    // In the footer (the fake window is 900 px tall): one pass, then three passes.
    assert.deepEqual(plain(CH.height()), { height: 93, user: null });
    S.addPass({ name: 'B' });
    S.addPass({ name: 'C' });
    S.addPass({ name: 'D' });
    assert.deepEqual(plain(CH.height()), { height: 205, user: null }, 'four passes in a 900 px window: three rows, the fourth scrolls');
    // The handle: a separator with its value; drag (pointer events), keys, double-click.
    const handle = column.querySelector('.chain-resize');
    assert.equal(handle.getAttribute('role'), 'separator');
    assert.equal(handle.getAttribute('aria-valuenow'), '205');
    assert.equal(handle.getAttribute('aria-valuetext'), 'Automatic: 3 rows of passes');
    const saved = [];
    S.on('chainHeight', (e) => saved.push(e.height));
    dom.dispatch(handle, { type: 'pointerdown', bubbles: true, button: 0, clientY: 600, pointerId: 1 });
    dom.dispatch(handle, { type: 'pointermove', bubbles: true, clientY: 599, pointerId: 1 });
    assert.deepEqual(saved, [], 'a 1 px wobble is no drag');
    dom.dispatch(handle, { type: 'pointermove', bubbles: true, clientY: 540, pointerId: 1 });
    assert.deepEqual(plain(CH.height()), { height: 265, user: 265 }, 'up by 60 px');
    dom.dispatch(handle, { type: 'pointermove', bubbles: true, clientY: -900, pointerId: 1 });
    assert.equal(CH.height().height, 900 - 52 - 220, 'no taller than the window allows');
    dom.dispatch(handle, { type: 'pointerup', bubbles: true, clientY: -900, pointerId: 1 });
    assert.deepEqual(saved, [628], 'kept once, at the end of the drag');
    dom.dispatch(handle, { type: 'keydown', bubbles: true, key: 'Home' });
    assert.deepEqual(plain(CH.height()), { height: 93, user: 93 }, 'Home: one row');
    dom.dispatch(handle, { type: 'keydown', bubbles: true, key: 'ArrowUp' });
    assert.equal(CH.height().height, 149, 'up a row');
    assert.equal(handle.getAttribute('aria-valuetext'), '2 rows of passes');
    dom.dispatch(handle, { type: 'dblclick', bubbles: true });
    assert.deepEqual(plain(CH.height()), { height: 205, user: null }, 'double-click: automatic again');
    assert.deepEqual(saved, [628, 93, 149, null]);
    assert.ok(column.classList.contains('has-user-height') === false);
    // Given back from the settings (90-app): applied, not saved again; more passes don't change it.
    CH.setHeight(180);
    assert.deepEqual(plain(CH.height()), { height: 180, user: 180 });
    S.addPass({ name: 'E' });
    assert.equal(CH.height().height, 180);
    CH.setHeight(null);
    assert.deepEqual(saved, [628, 93, 149, null]);
    dom.dispatch(handle, { type: 'keydown', bubbles: true, key: 'Enter' });
    assert.deepEqual(saved, [628, 93, 149, null], 'Enter on the automatic height changes nothing');
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('chain: a saved look or a pass dragged over the rows drops between passes, slot by height; on Top it goes on top', () => {
  const t = stackedChain();
  const { S, PS, dom, column, a, b, c, cell } = t;
  try {
    const table = column.querySelector('.chain-table');
    const line = table.querySelector('.pass-drop');
    assert.ok(line && line.getAttribute('aria-hidden') === 'true', 'the insertion line lies across the table');
    // Cards (and their rows) at 52 px a row, 4 px apart, under the heads.
    table._rect = { left: 0, right: 1200, top: 700, bottom: 900 };
    const cards = Array.from(column.querySelectorAll('.pass-row'));
    cards.forEach((r, i) => { r._rect = { left: 10, right: 270, top: 728 + i * 56, bottom: 780 + i * 56 }; });
    // A pass card dragged over B's Lens cell, low in it: slot 2 (between B and A).
    const transfer = { types: ['application/x-chimerafx-pass'], getData: () => '', setData() {}, effectAllowed: 'move', dropEffect: 'none' };
    dom.dispatch(column.querySelector('.pass-row[data-id="' + c + '"] .pass-grab'), { type: 'dragstart', bubbles: true, dataTransfer: transfer });
    assert.equal(S.drag.kind, 'pass');
    const over = { type: 'dragover', bubbles: true, dataTransfer: transfer, clientX: 600, clientY: 728 + 56 + 40 };
    dom.dispatch(cell(b, 'lens'), over);
    assert.equal(over.defaultPrevented, true, 'the rows take a pass');
    assert.equal(line.hidden, false);
    assert.equal(line.style.transform, 'translateY(' + (728 + 112 - 700 - 2) + 'px)', 'above A\'s card, across the table');
    dom.dispatch(cell(b, 'lens'), { type: 'drop', bubbles: true, dataTransfer: transfer, clientX: 600, clientY: 728 + 56 + 40 });
    assert.deepEqual(Array.from(S.look.passes, (p) => p.name), ['A', 'C', 'B'], 'C went between B and A');
    assert.equal(line.hidden, true);
    // A saved look dropped high on the top row's cells: slot 0, on top of the stack.
    const looks = { u_x: savedLook(t.LS, 'Extra', [['fade', 'post']]) };
    stubPresets(t, looks);
    Array.from(column.querySelectorAll('.pass-row')).forEach((r, i) => { r._rect = { left: 10, right: 270, top: 728 + i * 56, bottom: 780 + i * 56 }; });
    S.setDrag({ kind: 'look', lookId: 'u_x', name: 'Extra', stages: [] });
    const top = Array.from(column.querySelectorAll('.pass-row'))[0].getAttribute('data-id');
    dom.dispatch(cell(top, 'post'), { type: 'drop', bubbles: true, dataTransfer: { types: [], getData: () => '' }, clientX: 900, clientY: 720 });
    assert.equal(S.look.passes[S.look.passes.length - 1].name, 'Extra', 'stacked on top');
    assert.equal(S.pass().name, 'Extra');
    // On Top: on top of the stack too, with the preview line above the top row while over it.
    looks.u_y = savedLook(t.LS, 'Topper', [['sharpen', 'post']]);
    S.setDrag({ kind: 'look', lookId: 'u_y', name: 'Topper', stages: [] });
    const topZone = column.querySelector('.zone-any');
    const ov = { type: 'dragover', bubbles: true, dataTransfer: { types: [], getData: () => '', effectAllowed: 'copy' }, clientX: 1100, clientY: 800 };
    dom.dispatch(topZone, ov);
    assert.equal(ov.defaultPrevented, true);
    assert.ok(topZone.classList.contains('is-look-target'));
    assert.equal(line.hidden, false, 'the line previews where it lands');
    dom.dispatch(topZone, { type: 'drop', bubbles: true, dataTransfer: { types: [], getData: () => '' }, clientX: 1100, clientY: 800 });
    assert.equal(S.look.passes[S.look.passes.length - 1].name, 'Topper');
    assert.equal(topZone.classList.contains('is-look-target'), false);
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('passes: the strip\'s drop preview shows the line above the top row, scrolled into view, and gives the scroll back', () => {
  const t = panelEnv();
  const { S, PS, column } = t;
  try {
    S.setPass(S.pass().id, { name: 'Base' }, { final: true });
    ['Two', 'Three', 'Four'].forEach((name) => S.addPass({ name }));
    S.selectPass(S.look.passes[0].id); // editing the bottom pass: the list is scrolled down to it
    const list = column.querySelector('.pass-list'), line = column.querySelector('.pass-drop');
    list.scrollTop = 60;
    PS.previewDrop(true);
    assert.equal(line.hidden, false, 'the insertion line shows');
    assert.equal(list.scrollTop, 0, 'at the top of the list, where the look lands, in view');
    PS.previewDrop(true); // dragover repeats: the scroll to give back is kept
    PS.previewDrop(false);
    assert.equal(line.hidden, true);
    assert.equal(list.scrollTop, 60, 'the list scrolls back when the drag leaves the strip');
    PS.previewDrop(false);
    assert.equal(list.scrollTop, 60, 'once');
  } finally { t.dispose(); }
});

test('passes: while "Baked" shows, the Strength slider is described by its sentence (no extra Tab stop)', () => {
  const t = panelEnv({ chain: true });
  const { S, UI, column, dom } = t;
  try {
    UI.host.kind = 'photoshop';
    UI.host.settings = { strengthMode: 'opacity' };
    const tag = column.querySelector('.pass-bake');
    const desc = dom.document.getElementById('cfx-pass-bake-desc');
    const strength = column.querySelector('.pass-strength input');
    assert.ok(tag && desc && strength, 'the tag, its hidden sentence and the Strength control exist');
    const describedBy = () => (strength.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    assert.equal(tag.hidden, true);
    assert.deepEqual(describedBy(), []);
    S.addTool('grain', 'post');
    S.addTool('letterbox', 'top');
    S.setStrength(0.7, { final: true });
    assert.equal(tag.hidden, false, 'Top above a faded look: Baked');
    assert.ok(column.querySelector('.chain-passes').classList.contains('has-bake'));
    assert.deepEqual(describedBy(), ['cfx-pass-bake-desc'], 'the slider is described by the sentence');
    assert.equal(desc.hidden, false);
    assert.match(desc.textContent, /^Baked: Apply bakes the strength into the pixels, because tools in Top sit above it/);
    assert.ok(desc.classList.contains('chain-vh'), 'visually hidden');
    assert.equal(tag.getAttribute('aria-hidden'), 'true', 'read once: the visible tag is hidden from screen readers');
    assert.equal(tag.tabIndex, -1, 'no extra Tab stop');
    S.setStrength(1, { final: true });
    assert.equal(tag.hidden, true);
    assert.deepEqual(describedBy(), [], 'only while the tag shows');
    assert.equal(desc.hidden, true);
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('passes: the pass list holds list items only; Top\'s "100%" tag explains itself to screen readers', () => {
  const t = panelEnv({ chain: true });
  const { S, column } = t;
  try {
    const list = column.querySelector('.pass-list');
    const exposed = () => Array.from(list.children).filter((c) => c.getAttribute('aria-hidden') !== 'true');
    assert.equal(list.getAttribute('role'), 'list');
    // Simple panel: one card, its second line the "+ stack a pass" button.
    assert.ok(column.querySelector('.chain-passes').classList.contains('is-simple'));
    assert.deepEqual(exposed().map((c) => c.getAttribute('role')), ['listitem'], 'every exposed child is a listitem');
    const hint = list.querySelector('.pass-hint');
    assert.ok(hint && hint.tagName === 'BUTTON' && hint.parentNode.classList.contains('pass-row'), 'the hint button is on the card');
    // The insertion line lies across the chain's table (cards and rows), outside the list.
    const line = column.querySelector('.pass-drop');
    assert.equal(line.getAttribute('aria-hidden'), 'true', 'the insertion line is hidden from screen readers');
    assert.ok(!list.contains(line) && line.parentNode.classList.contains('chain-table'));
    // Stacked: cards only, the hint gone, each card two lines (Opacity and blend mode on the second).
    S.addPass({ name: 'Grade' });
    assert.deepEqual(exposed().map((c) => c.getAttribute('role') + ':' + c.className.split(' ')[0]), ['listitem:pass-row', 'listitem:pass-row']);
    assert.equal(list.querySelector('.pass-hint'), null);
    assert.deepEqual(Array.from(list.querySelector('.pass-row').children, (c) => c.className.split(' ').pop()),
      ['pass-eye', 'pass-grab', 'pass-src', 'pass-more', 'pass-ctl'], 'eye · name · source · "…", then the controls line');
    // The Top zone's tag: "100%" plus a visually hidden explanation.
    const tag = column.querySelector('.zone-any .zone-tag');
    assert.match(tag.textContent, /^100%, applied at full strength, after Strength$/);
    assert.ok(tag.querySelector('.chain-vh'), 'the explanation is visually hidden');
    assert.equal(tag.getAttribute('title'), 'Applied after Strength, at full strength');
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

// ---------------------------------------------------------------------------
// Photoshop: the strength-is-baked hint
// ---------------------------------------------------------------------------
test('passes: the "baked" hint shows only where Apply bakes a strength that would be the layer opacity', () => {
  const browser = passEnv();
  try {
    const { S, PS } = browser;
    S.addTool('letterbox', 'top', null, {});
    S.setStrength(0.5, { final: true });
    assert.equal(PS.strengthBaked(), false, 'the browser bakes every export: nothing to say');
  } finally { browser.env.dispose(); }

  const ps = passEnv({ uxpHost: { postMessage() {} } });
  try {
    const { S, PS, UI } = ps;
    assert.equal(UI.host.kind, 'photoshop');
    UI.host.settings = { strengthMode: 'opacity' };
    S.addTool('exposure', 'subject', null, { stops: 0.5 });
    S.setStrength(0.5, { final: true });
    assert.equal(PS.strengthBaked(), false, 'no Top: the strength is the layer opacity');
    const box = S.addTool('letterbox', 'top', null, {});
    assert.equal(PS.strengthBaked(), true, 'Top above a faded look: baked');
    S.setStrength(1, { final: true });
    assert.equal(PS.strengthBaked(), false, 'at 100% there is nothing to bake');
    S.setStrength(0.7, { final: true });
    S.toggleTool(box.id, false);
    assert.equal(PS.strengthBaked(), false, 'a disabled Top tool doesn\'t count');
    S.toggleTool(box.id, true);
    UI.host.settings = { strengthMode: 'bake' };
    assert.equal(PS.strengthBaked(), false, 'baked anyway in bake mode: nothing changes');
    UI.host.settings = {};
    assert.equal(PS.strengthBaked(), true, 'opacity is the default mode');
  } finally { ps.env.dispose(); }
});

// ---------------------------------------------------------------------------
// Page, stylesheet, docs
// ---------------------------------------------------------------------------
test('passes: the page loads 72-passes.js, styles.css has the Passes section after the Top zone, docs/UI.md has the contract', () => {
  const html = read(join(ROOT, 'ui', 'index.html'));
  assert.match(html, /<script src="src\/70-chain\.js"><\/script>\s*<script src="src\/72-passes\.js"><\/script>\s*<script src="src\/75-library\.js"><\/script>/);
  const css = read(join(ROOT, 'ui', 'styles.css'));
  const banners = [...css.matchAll(/^\/\* ===== (.+?) ===== \*\/$/gm)].map((m) => m[1]);
  const at = banners.indexOf('Passes');
  assert.ok(at > 0, 'a "Passes" section');
  assert.equal(banners[at - 1], 'Chain: Top zone', 'right after "Chain: Top zone"');
  const section = css.slice(css.indexOf('/* ===== Passes ===== */'), css.indexOf('/* ===== ' + banners[at + 1] + ' ===== */'));
  for (const sel of ['.chain-passes', '.pass-head', '.pass-list', '.pass-row', '.pass-row.is-on', '.pass-ctl', '.pass-name', '.pass-sub', '.pass-drop', '.pass-hint',
    '.pass-bake', '.chain-passes.has-bake', '.chain.is-look-drag', '.chain.is-scrolled-x .chain-passes']) {
    assert.ok(section.includes(sel), 'the Passes section styles ' + sel);
  }
  assert.ok(!/:has\(|color-mix\(/.test(section.replace(/\/\*[\s\S]*?\*\//g, '')), 'no :has() / color-mix()');
  assert.doesNotMatch(css, /pass-rows-[34]|chain-zones|is-pass-hidden/, 'nothing left of the one-pass strip and its footer growth classes');
  const bannered = (name) => {
    const i = banners.indexOf(name);
    return css.slice(css.indexOf('/* ===== ' + name + ' ===== */'), css.indexOf('/* ===== ' + banners[i + 1] + ' ===== */')).replace(/\/\*[\s\S]*?\*\//g, '');
  };
  const chain = bannered('Chain'), top = bannered('Chain: Top zone'), chips = bannered('Chain: chips'), passes = bannered('Passes');
  // The table: the pass column, a gap, five stage columns as wide as their widest cell with chevron
  // columns between them; the heads' row and one row per pass (--rows), at least 52 px; it scrolls both ways
  // inside the footer, the heads sticky at its top, the pass column at its left.
  assert.match(chain, /\.chain-scroll \{[^}]*overflow: auto;/);
  assert.match(chain, /\.chain-table \{[^}]*grid-template-columns: max-content 8px repeat\(4, auto 14px\) auto;[^}]*grid-template-rows: 22px repeat\(var\(--rows, 1\), minmax\(52px, 1fr\)\);[^}]*row-gap: 4px;/);
  assert.match(chain, /\.chain-table \{[^}]*width: fit-content;[^}]*min-width: 100%;/, 'chips shrink toward 118 px before the table scrolls; a narrow table fills the footer');
  assert.match(chain, /\.chain-headband \{[^}]*position: sticky; top: 0;/);
  assert.match(chain, /\.col-head \{[^}]*position: sticky; top: 0;/);
  assert.doesNotMatch(chain, /\.col-head \{[^}]*min-width: 0/, 'a column is at least as wide as its head');
  assert.match(passes, /\.chain-passes \{[^}]*position: sticky;[^}]*left: 0;/);
  assert.match(passes, /\.pass-head \{[^}]*position: sticky; top: 0;/);
  // Cells: empty ones narrow, quiet outside the active row.
  assert.match(chain, /\.zone-count:empty \{ display: none; \}/);
  assert.match(chain, /\.zone\.is-empty:not\(\.zone-any\) \.zone-hint \{ min-width: 72px; \}/);
  assert.match(chain, /\.zone:not\(\.is-active\):not\(\.zone-any\) \.zone-hint \{ border-color: transparent; \}/);
  assert.match(chain, /\.zone:not\(\.is-active\):not\(\.zone-any\) \.zone-hint-text \{ display: none; \}/);
  assert.match(chain, /@media \(max-width: 1279px\) \{[^}]*\.col-head\.is-empty \.zone-label \{[^}]*clip:[^}]*\}\s*\.zone\.is-empty:not\(\.zone-any\) \.zone-hint \{ min-width: 40px; \}\s*\.zone\.is-empty:not\(\.zone-any\) \.zone-hint-text \{ display: none; \}/,
    'narrow windows: a stage no pass uses is its icon (the label stays for screen readers), its hints a "+"');
  assert.match(chain, /\.chain-resize \{[^}]*cursor: row-resize;/, 'the handle on the footer\'s top edge');
  // Top: a column beside the table, at most a third of the footer, its chips down then across.
  assert.match(top, /\.zone-any \{[^}]*max-width: 34%;[^}]*\}/);
  assert.doesNotMatch(top, /\.zone-any \{[^}]*min-width/, 'Top keeps min-width auto (at 0 it collapses)');
  assert.match(top, /\.zone-any \.zone-list \{[^}]*grid-auto-flow: column;[^}]*grid-template-rows: repeat\(var\(--top-rows, 1\), 44px\);[^}]*grid-template-columns: repeat\(var\(--top-cols, 1\), 168px\);[^}]*overflow-x: auto;[^}]*overflow-y: hidden;/);
  assert.match(chips, /\.chip \{[^}]*min-width: 118px;/);
  assert.match(chips, /\.chip \{[^}]*height: 44px;/);
  assert.match(chips, /\.chip-text \{[^}]*width: 0;[^}]*\}/);
  assert.match(chips, /\.chip-name \{[^}]*font-stretch: 88%;/);
  assert.doesNotMatch(css, /\.chip \{ height: 42px; \}/, 'chips keep 44 px on short windows (the rows are fixed)');
  // The pass column: 280 px (264 at 1279 px and below) unless the user dragged its edge
  // (--passes-w), 44 px more for the "Baked" tag; cards as tall as the rows, 4 px apart.
  assert.match(passes, /\.chain-passes \{[^}]*gap: 4px;[^}]*width: var\(--passes-w, 280px\);/);
  assert.match(passes, /\.chain-passes\.has-bake \{ width: calc\(var\(--passes-w, 280px\) \+ 44px\); \}/);
  assert.match(passes, /@media \(max-width: 1279px\) \{\s*\.chain-passes \{ width: var\(--passes-w, 264px\); \}\s*\.chain-passes\.has-bake \{ width: calc\(var\(--passes-w, 264px\) \+ 44px\); \}\s*\}/);
  assert.match(passes, /\.passes-resize \{[^}]*position: absolute;[^}]*cursor: col-resize;/, 'the handle on the column\'s right edge');
  assert.match(passes, /\.pass-head \{[^}]*height: 22px;/);
  assert.match(passes, /\.pass-list \{[^}]*gap: 4px;/);
  assert.match(passes, /\.pass-row \{[^}]*grid-template-rows: 22px 22px;[^}]*height: 52px;/);
  assert.match(passes, /\.pass-hint \{[^}]*height: 22px;/);
  // Meta text people read (counts, hints, the "100%" tag, "0 tools") is pewter, 4.75:1 or better on
  // every surface it sits on; lead (2.6–3.3:1) stays for placeholders, icons and off states.
  for (const [sel, sec] of [['.zone-count', chain], ['.zone-hint', chain], ['.zone-tag', top], ['.pass-num', passes], ['.pass-sub', passes], ['.pass-hint', passes]]) {
    const rule = new RegExp(sel.replace(/\./g, '\\.') + ' \\{[^}]*\\}').exec(sec);
    assert.ok(rule, sel + ' is styled');
    assert.match(rule[0], /[^-]color: var\(--pewter\)/, sel + ' text is pewter');
  }
  const doc = read(join(ROOT, 'docs', 'UI.md'));
  const contract = /### `UI\.passes` \(72-passes\.js\)([\s\S]*?)\n### /.exec(doc);
  assert.ok(contract, 'docs/UI.md has a UI.passes contract section');
  for (const fn of ['init', 'rowModel', 'insertIndex', 'moveIndex', 'simpleMode', 'addMenuItems', 'passMenuItems', 'stackSaved', 'lookDropEffect', 'dropLook', 'strengthBaked', 'area', 'scroller', 'reveal']) {
    assert.ok(contract[1].includes(fn), 'the contract names ' + fn);
  }
  const chainDoc = /### `UI\.chain` \(70-chain\.js\)([\s\S]*?)\n### /.exec(doc);
  assert.ok(chainDoc, 'docs/UI.md has a UI.chain contract section');
  for (const fn of ['init', 'render', 'revealChip', 'revealRow', 'endDrag', 'setHeight', 'height', 'heightFor', 'autoHeight', 'heightRange', 'SIZE', 'chainHeight']) {
    assert.ok(chainDoc[1].includes(fn), 'the UI.chain contract names ' + fn);
  }
  assert.match(read(join(ROOT, 'ui', 'README.md')), /`src\/72-passes\.js`/, 'ui/README.md lists the file');
});

test('chain: UI.chain.SIZE is the Chain CSS in numbers, and 90-app keeps the user\'s height in the settings', () => {
  const env = loadBuiltUI();
  try {
    const CH = env.sb.ChimeraFXUI.chain;
    const SIZE = CH.SIZE;
    for (const fn of ['init', 'render', 'revealChip', 'revealRow', 'endDrag', 'setHeight', 'height', 'heightFor', 'autoHeight', 'heightRange']) {
      assert.equal(typeof CH[fn], 'function', 'UI.chain.' + fn);
    }
    assert.deepEqual(env.domAccess, [], 'no DOM before init');
    const css = read(join(ROOT, 'ui', 'styles.css')).replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (sel) => {
      const m = new RegExp('(?:^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}').exec(css);
      assert.ok(m, 'styles.css has a rule for ' + sel);
      return m[1];
    };
    const px = (text, re) => { const m = re.exec(text); assert.ok(m, String(re)); return m.slice(1).map(Number); };
    const table = rule('.chain-table');
    // Rows are at least SIZE.row and share a taller footer's spare height (minmax ... 1fr); the
    // table is at least the footer minus the scrollbar's room, so the automatic height grows nothing.
    assert.deepEqual(px(table, /grid-template-rows: (\d+)px repeat\(var\(--rows, 1\), minmax\((\d+)px, 1fr\)\)/), [SIZE.head, SIZE.row]);
    assert.deepEqual(px(table, /min-height: calc\(100% - (\d+)px\)/), [SIZE.bar]);
    assert.deepEqual(px(table, /row-gap: (\d+)px/), [SIZE.gap]);
    assert.deepEqual(px(table, /padding: (\d+)px \d+px (\d+)px 0;/), [SIZE.top, SIZE.bottom]);
    assert.deepEqual(px(rule('.chain'), /border-top: (\d+)px solid/), [SIZE.border]);
    assert.deepEqual(px(rule('.chain-scroll::-webkit-scrollbar'), /height: (\d+)px/), [SIZE.bar]);
    // The pass column's head and cards line up with the heads' row and the rows.
    assert.deepEqual(px(rule('.pass-head'), /height: (\d+)px/), [SIZE.head]);
    assert.deepEqual(px(rule('.pass-row'), /min-height: (\d+)px/), [SIZE.row]);
    assert.match(rule('.pass-row'), /flex: 1 1 0;/, 'cards stretch with their rows');
    assert.match(rule('.pass-list'), /flex: 1 1 auto;/, 'the list fills the pass column');
    assert.deepEqual(px(rule('.chain-passes'), /gap: (\d+)px/), [SIZE.gap]);
    // A cell: a 44 px chip, 3 px padding, 1 px border.
    const [pad] = px(rule('.zone'), /padding: (\d+)px;/), [bw] = px(rule('.zone'), /border: (\d+)px solid/), [chipH] = px(rule('.chip'), /height: (\d+)px/);
    assert.equal(chipH + 2 * pad + 2 * bw, SIZE.row);
    // Top's head and well line up with the heads and the rows; its bottom padding is the table's
    // plus the scrollbar's room.
    const anyZone = rule('.zone-any');
    assert.deepEqual(px(anyZone, /grid-template-rows: (\d+)px minmax\(0, 1fr\)/), [SIZE.head]);
    assert.deepEqual(px(anyZone, /row-gap: (\d+)px/), [SIZE.gap]);
    assert.deepEqual(px(anyZone, /padding: (\d+)px \d+px (\d+)px \d+px;/), [SIZE.top, SIZE.bottom + SIZE.bar]);
    // The footer's height before 70-chain sets it: one row.
    assert.deepEqual(px(css, /--chain-h: (\d+)px;/), [CH.heightFor(1)]);
    assert.doesNotMatch(css, /:root \{[^}]*--chain-h: 94px/, 'short windows don\'t override it');
    // 90-app keeps the user's height (state event 'chainHeight') and gives it back at start.
    const app = read(join(ROOT, 'ui', 'src', '90-app.js'));
    assert.match(app, /S\.on\('chainHeight', function \(e\) \{ saveSettings\(\{ chainHeight: /);
    assert.match(app, /UI\.chain\.setHeight\(settings\.chainHeight\)/);
    assert.equal((app.match(/applyChainHeight\(\);/g) || []).length, 2, 'once the settings are read: browser and Photoshop');
  } finally { env.dispose(); }
});

test('chain: Option/Alt-drag duplicates a chip where it lands (the original stays, one undo step, the copy selected); without it the chip moves', () => {
  const t = stackedChain();
  const { S, dom, a, b, cell, chipOf, tools } = t;
  try {
    const transfer = () => ({ data: {}, types: [], setData(k, v) { this.data[k] = v; this.types.push(k); }, getData(k) { return this.data[k] || ''; }, effectAllowed: 'all', dropEffect: 'none' });
    const drag = (src, dst, alt) => {
      const dt = transfer();
      dom.dispatch(src, { type: 'dragstart', bubbles: true, dataTransfer: dt });
      const over = { type: 'dragover', bubbles: true, dataTransfer: dt, clientX: 0, clientY: 0, altKey: !!alt };
      dom.dispatch(dst, over);
      const seen = { allowed: over.defaultPrevented, effect: dt.dropEffect, effectAllowed: dt.effectAllowed, copyClass: t.column.querySelector('.is-copy-drag') !== null || dom.document.querySelector('.is-copy-drag') !== null };
      dom.dispatch(dst, { type: 'drop', bubbles: true, dataTransfer: dt, clientX: 0, clientY: 0, altKey: !!alt });
      dom.dispatch(src, { type: 'dragend', bubbles: true, dataTransfer: dt });
      return seen;
    };
    const passOf = (id) => (S.passOfTool(id) || { name: 'Top' }).name;
    const glows = () => S.look.passes.flatMap((p) => p.tools).concat(S.look.top.tools).filter((x) => x.type === 'glow');
    S.setParam(tools.glow.id, 'intensity', 0.7, { final: true });
    const params = JSON.parse(JSON.stringify(S.getTool(tools.glow.id).params));
    // Option-drag Glow (Lens of A) onto Lens of B: a copy lands there, the original stays in A.
    const r = drag(chipOf(tools.glow.id), cell(b, 'lens'), true);
    assert.equal(r.effectAllowed, 'copyMove', 'a chip drag allows copying as well as moving');
    assert.deepEqual([r.allowed, r.effect], [true, 'copy'], 'Option shows the copy cursor');
    assert.equal(r.copyClass, true, 'the strip knows it is a copy (the original stays undimmed)');
    assert.equal(glows().length, 2);
    assert.equal(passOf(tools.glow.id), 'A', 'the original stays where it was');
    const copy = S.selectedTool();
    assert.notEqual(copy.id, tools.glow.id, 'the copy is selected');
    assert.deepEqual([copy.type, passOf(copy.id), copy.stage, S.activePassId], ['glow', 'B', 'lens', b]);
    assert.deepEqual(JSON.parse(JSON.stringify(copy.params)), params, 'with the same settings');
    assert.ok(cell(b, 'lens').contains(chipOf(copy.id)) && cell(a, 'lens').contains(chipOf(tools.glow.id)));
    assert.equal(S.historyInfo().undoLabel, 'Duplicate Glow');
    S.undo();
    assert.equal(glows().length, 1, 'one undo step takes the copy away');
    assert.equal(passOf(tools.glow.id), 'A');
    // Into Top as a copy.
    drag(chipOf(tools.glow.id), t.column.querySelector('.zone-any'), true);
    assert.deepEqual(Array.from(glows(), (x) => passOf(x.id)).sort(), ['A', 'Top']);
    S.undo();
    // Without Option it moves, as before.
    const m = drag(chipOf(tools.glow.id), cell(b, 'lens'), false);
    assert.deepEqual([m.effect, m.copyClass], ['move', false]);
    assert.equal(glows().length, 1);
    assert.equal(passOf(tools.glow.id), 'B');
    assert.equal(S.historyInfo().undoLabel, 'Move Glow');
    S.undo();
    // A stage that doesn't take the tool refuses a copy too.
    assert.equal(drag(chipOf(tools.grain.id), cell(a, 'matte'), true).allowed, false);
    assert.equal(S.look.passes.flatMap((p) => p.tools).filter((x) => x.type === 'grain').length, 1, 'nothing added');
    assert.equal(dom.document.querySelector('.is-copy-drag'), null, 'and the copy state ends with the drag');
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('state: duplicateToolTo puts the copy at an index among the tools already there, the original included', () => {
  const t = stackedChain();
  const { S, a, c, tools } = t;
  try {
    const lens = () => Array.from(S.stageTools('lens', a), (x) => x.id);
    const glow2 = S.addTool('glow', 'lens', undefined, undefined, a);
    const before = lens();
    assert.deepEqual(before, [tools.glow.id, glow2.id]);
    const first = S.duplicateToolTo(tools.glow.id, 'lens', 0, a);
    assert.deepEqual(lens(), [first.id, tools.glow.id, glow2.id], 'index 0: before the original');
    S.undo();
    const mid = S.duplicateToolTo(tools.glow.id, 'lens', 1, a);
    assert.deepEqual(lens(), [tools.glow.id, mid.id, glow2.id], 'index 1: right after it');
    S.undo();
    const last = S.duplicateToolTo(tools.glow.id, 'lens', null, a);
    assert.deepEqual(lens(), before.concat([last.id]), 'no index: at the end');
    S.undo();
    assert.deepEqual(lens(), before);
    // Another pass, and Top (no pass).
    const other = S.duplicateToolTo(tools.glow.id, 'lens', 0, c);
    assert.equal(S.passOfTool(other.id).id, c);
    S.undo();
    const top = S.duplicateToolTo(tools.glow.id, 'top', 0);
    assert.equal(S.passOfTool(top.id), null, 'in Top');
    S.undo();
    // Refused: a stage the tool can't go into, or no such tool.
    assert.equal(S.duplicateToolTo(tools.grain.id, 'matte', 0, a), null);
    assert.equal(S.duplicateToolTo('t_nope', 'lens', 0, a), null);
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('passes: Option/Alt-drag duplicates a pass at the slot it lands on, even its own; without it the pass moves; a full look says so', () => {
  const t = stackedChain();
  const { S, dom, column, b, c, cell, toasts } = t;
  try {
    const names = () => Array.from(S.look.passes, (p) => p.name);
    const table = column.querySelector('.chain-table');
    const line = table.querySelector('.pass-drop');
    const layout = () => {
      table._rect = { left: 0, right: 1200, top: 700, bottom: 900 };
      Array.from(column.querySelectorAll('.pass-row')).forEach((r, i) => { r._rect = { left: 10, right: 270, top: 728 + i * 56, bottom: 780 + i * 56 }; });
    };
    const dragPass = (id, dst, clientY, alt) => {
      layout();
      const dt = { types: ['application/x-chimerafx-pass'], getData: () => '', setData() {}, effectAllowed: 'all', dropEffect: 'none' };
      dom.dispatch(column.querySelector('.pass-row[data-id="' + id + '"] .pass-grab'), { type: 'dragstart', bubbles: true, dataTransfer: dt });
      const over = { type: 'dragover', bubbles: true, dataTransfer: dt, clientX: 600, clientY, altKey: !!alt };
      dom.dispatch(dst, over);
      const seen = { effectAllowed: dt.effectAllowed, effect: dt.dropEffect, line: !line.hidden };
      dom.dispatch(dst, { type: 'drop', bubbles: true, dataTransfer: dt, clientX: 600, clientY, altKey: !!alt });
      return seen;
    };
    assert.deepEqual(names(), ['A', 'B', 'C'], 'bottom to top; the rows show C, B, A');
    // C Option-dragged low over B's row: slot 2 (between B and A): a copy goes there, C stays on top.
    const r = dragPass(c, cell(b, 'lens'), 728 + 56 + 40, true);
    assert.deepEqual([r.effectAllowed, r.effect, r.line], ['copyMove', 'copy', true]);
    assert.deepEqual(names(), ['A', 'C copy', 'B', 'C']);
    assert.equal(S.pass().name, 'C copy', 'the copy is the active pass');
    assert.equal(S.historyInfo().undoLabel, 'Duplicate pass “C”');
    S.undo();
    assert.deepEqual(names(), ['A', 'B', 'C'], 'one undo step');
    // Over its own place (a move there would do nothing): a copy still lands right there.
    const own = dragPass(c, cell(c, 'lens'), 728 + 10, true);
    assert.equal(own.line, true, 'the line shows where the copy goes');
    assert.deepEqual(names(), ['A', 'B', 'C', 'C copy']);
    S.undo();
    // Without Option it moves, as before.
    const m = dragPass(c, cell(b, 'lens'), 728 + 56 + 40, false);
    assert.equal(m.effect, 'move');
    assert.deepEqual(names(), ['A', 'C', 'B']);
    S.undo();
    // A full look: no copy, and a toast says why.
    while (S.look.passes.length < t.LS.look.MAX_PASSES) S.addPass({});
    const n = S.look.passes.length;
    toasts.length = 0;
    const full = dragPass(c, cell(b, 'lens'), 728 + 56 + 40, true);
    assert.equal(full.effect, 'move', 'no copy cursor when there is no room');
    assert.equal(S.look.passes.length, n, 'nothing added');
    assert.deepEqual(toasts, [['A look holds at most ' + t.LS.look.MAX_PASSES + ' passes.', 'info']]);
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('chain: an Option/Alt-dragged chip lands where the line shows, the original counted (in a cell and in Top); the copy takes the focus; the copy state ends with the drag, Escape too', () => {
  const t = stackedChain();
  const { S, dom, a, cell, chipOf, tools, column } = t;
  try {
    const g1 = tools.glow.id, box = tools.box.id;
    const g2 = S.addTool('glow', 'lens', undefined, undefined, a).id;
    S.select(null);
    const top = column.querySelector('.zone-any');
    // The fake DOM has no layout: A's Lens cell from x 500, chips 80 px wide 10 px apart; Top's chips run down a column.
    const layout = () => {
      const z = cell(a, 'lens');
      z._rect = { left: 500, right: 900, top: 700, bottom: 752 };
      z.querySelector('.zone-list')._rect = { left: 504, right: 896, top: 702, bottom: 750 };
      Array.from(z.querySelectorAll('.chip')).forEach((el, i) => { el._rect = { left: 510 + i * 90, right: 590 + i * 90, top: 704, bottom: 748 }; });
      top._rect = { left: 1000, right: 1200, top: 600, bottom: 900 };
      top.querySelector('.zone-list')._rect = { left: 1005, right: 1195, top: 620, bottom: 900 };
      Array.from(top.querySelectorAll('.chip')).forEach((el, i) => { el._rect = { left: 1010, right: 1190, top: 630 + i * 40, bottom: 660 + i * 40 }; });
    };
    const transfer = () => ({ data: {}, types: [], setData(k, v) { this.data[k] = v; this.types.push(k); }, getData(k) { return this.data[k] || ''; }, effectAllowed: 'all', dropEffect: 'none' });
    // Option held from the first dragover to the drop; drop false: Escape (the drag ends without one).
    const drag = (id, dst, x, y, drop = true) => {
      layout();
      const dt = transfer(), src = chipOf(id);
      dom.dispatch(src, { type: 'dragstart', bubbles: true, dataTransfer: dt });
      dom.dispatch(dst, { type: 'dragover', bubbles: true, dataTransfer: dt, clientX: x, clientY: y, altKey: true });
      const seen = { line: dst.querySelector('.drop-indicator').style.transform, copy: column.classList.contains('is-copy-drag') };
      if (drop) dom.dispatch(dst, { type: 'drop', bubbles: true, dataTransfer: dt, clientX: x, clientY: y, altKey: true });
      dom.dispatch(src, { type: 'dragend', bubbles: true, dataTransfer: dt });
      return seen;
    };
    const lens = () => Array.from(S.stageTools('lens', a), (x) => x.id);
    // In A's Lens [g1, g2], g1 itself counts: before it (its left half), on its right half, after g2.
    for (const [x, at, line] of [[520, 0, 'translateX(6px)'], [580, 1, 'translateX(96px)'], [880, 2, 'translateX(183px)']]) {
      const seen = drag(g1, cell(a, 'lens'), x, 726);
      assert.equal(seen.line, line, 'the line at ' + x);
      const copy = S.selectedId, want = [g1, g2];
      want.splice(at, 0, copy);
      assert.deepEqual(lens(), want, 'the copy where the line was (x ' + x + ')');
      assert.equal(dom.activeElement, chipOf(copy), 'the copy takes the focus');
      assert.equal(column.classList.contains('is-copy-drag'), false);
      S.undo();
      assert.deepEqual(lens(), [g1, g2]);
    }
    // Top: the letterbox onto its own lower half: right after itself.
    assert.equal(drag(box, top, 1100, 655).line, 'translate(10px, 61px)');
    assert.deepEqual(Array.from(S.stageTools('top'), (x) => x.id), [box, S.selectedId]);
    assert.equal(dom.activeElement, chipOf(S.selectedId));
    S.undo();
    // Escape after Option: nothing added, and the copy state goes with the drag.
    const steps = S.historyInfo().undoLabel;
    assert.equal(drag(g1, cell(a, 'lens'), 520, 726, false).copy, true, 'while Option is down the strip knows');
    assert.deepEqual([lens(), S.historyInfo().undoLabel, S.drag], [[g1, g2], steps, null]);
    assert.equal(column.classList.contains('is-copy-drag'), false, 'and forgets it when the drag ends');
    assert.equal(dom.document.querySelectorAll('.is-drag-source').length, 0);
    // The original stays undimmed while Option is down.
    const css = read(join(ROOT, 'ui', 'styles.css')).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.match(css, /\n\.chip\.is-drag-source \{ opacity: 0\.3; \}\n\.is-copy-drag \.chip\.is-drag-source \{ opacity: 1; \}/);
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('passes: Option/Alt over a full look shows no insertion line and keeps a drop effect the drag allows (on macOS an Option drag may only copy), so the drop comes and says why', () => {
  const t = stackedChain();
  const { S, dom, column, b, c, cell, toasts } = t;
  try {
    while (S.look.passes.length < t.LS.look.MAX_PASSES) S.addPass({});
    const n = S.look.passes.length;
    const table = column.querySelector('.chain-table'), line = table.querySelector('.pass-drop');
    table._rect = { left: 0, right: 1200, top: 700, bottom: 3000 };
    Array.from(column.querySelectorAll('.pass-row')).forEach((r, i) => { r._rect = { left: 10, right: 270, top: 728 + i * 56, bottom: 780 + i * 56 }; });
    const dt = { types: ['application/x-chimerafx-pass'], getData: () => '', setData() {}, effectAllowed: 'all', dropEffect: 'none' };
    dom.dispatch(column.querySelector('.pass-row[data-id="' + c + '"] .pass-grab'), { type: 'dragstart', bubbles: true, dataTransfer: dt });
    const y = 728 + 5 * 56 + 10; // slot 5, far from C's own row
    const over = (alt) => { const ev = { type: 'dragover', bubbles: true, dataTransfer: dt, clientX: 600, clientY: y, altKey: alt }; dom.dispatch(cell(b, 'lens'), ev); return ev; };
    over(false);
    assert.deepEqual([dt.dropEffect, line.hidden], ['move', false], 'without Option: a move, the line shows where');
    const ev = over(true);
    assert.equal(ev.defaultPrevented, true);
    assert.deepEqual([dt.dropEffect, line.hidden], ['move', true], 'with Option no copy fits: no line, no copy cursor');
    // While Option is down macOS lets the drag only copy (the dragover's effectAllowed says 'copy'):
    // a drop effect outside it makes the browser refuse the drop, and the toast would never come.
    dt.effectAllowed = 'copy';
    over(true);
    assert.deepEqual([dt.dropEffect, line.hidden], ['copy', true]);
    toasts.length = 0;
    dom.dispatch(cell(b, 'lens'), { type: 'drop', bubbles: true, dataTransfer: dt, clientX: 600, clientY: y, altKey: true });
    assert.deepEqual(toasts, [['A look holds at most ' + t.LS.look.MAX_PASSES + ' passes.', 'info']]);
    assert.equal(S.look.passes.length, n, 'nothing added');
    assert.equal(S.drag, null);
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});

test('passes: the card of a pass being Option/Alt-dragged stays undimmed (the original stays, as a chip does); the state ends with the drag', () => {
  const t = stackedChain();
  const { S, dom, column, b, c, cell } = t;
  try {
    const panel = column.querySelector('.chain-passes');
    const table = column.querySelector('.chain-table');
    const layout = () => {
      table._rect = { left: 0, right: 1200, top: 700, bottom: 900 };
      Array.from(column.querySelectorAll('.pass-row')).forEach((r, i) => { r._rect = { left: 10, right: 270, top: 728 + i * 56, bottom: 780 + i * 56 }; });
    };
    const start = () => {
      layout();
      const dt = { types: ['application/x-chimerafx-pass'], getData: () => '', setData() {}, effectAllowed: 'all', dropEffect: 'none' };
      const grab = column.querySelector('.pass-row[data-id="' + c + '"] .pass-grab');
      dom.dispatch(grab, { type: 'dragstart', bubbles: true, dataTransfer: dt });
      const over = (alt) => dom.dispatch(cell(b, 'lens'), { type: 'dragover', bubbles: true, dataTransfer: dt, clientX: 600, clientY: 728 + 56 + 40, altKey: alt });
      return { dt, grab, over };
    };
    let d = start();
    assert.equal(panel.classList.contains('is-copy-drag'), false);
    d.over(true);
    assert.equal(panel.classList.contains('is-copy-drag'), true, 'Option down: the card stays undimmed');
    d.over(false);
    assert.equal(panel.classList.contains('is-copy-drag'), false, 'Option up: a move, the card dims');
    d.over(true);
    dom.dispatch(d.grab, { type: 'dragend', bubbles: true, dataTransfer: d.dt }); // Escape
    assert.equal(panel.classList.contains('is-copy-drag'), false, 'gone with the drag');
    d = start();
    d.over(true);
    dom.dispatch(cell(b, 'lens'), { type: 'drop', bubbles: true, dataTransfer: d.dt, clientX: 600, clientY: 728 + 56 + 40, altKey: true });
    assert.deepEqual(Array.from(S.look.passes, (p) => p.name), ['A', 'C copy', 'B', 'C']);
    assert.equal(dom.activeElement, column.querySelector('.pass-row[data-id="' + S.pass().id + '"]'), 'the copy (active) takes the focus');
    assert.equal(panel.classList.contains('is-copy-drag'), false, 'gone after the drop');
    const css = read(join(ROOT, 'ui', 'styles.css')).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.match(css, /\n\.pass-row\.is-dragging \{ opacity: 0\.3; \}\n\.is-copy-drag \.pass-row\.is-dragging \{ opacity: 1; \}/);
    assert.deepEqual(t.errors, []);
  } finally { t.dispose(); }
});
