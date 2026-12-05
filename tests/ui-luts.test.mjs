// The built-in LUTs in ChimeraFX Studio (track U3b): UI.luts (ui/src/55-luts.js), the LUT
// field's pure helpers (UI.widgets.lutField.describe / cubeFile / fromText), the library's
// LUTs group (ui/src/75-library.js) and the look-file mapping used by 90-app.js.
//
// Like tests/ui-static.test.mjs, dist/builder/chimerafx-ui.js runs in a vm against a document
// stub that THROWS on any access: everything tested here works without a DOM.
//  - lutField.describe gives the text for every LS.lutLibrary.describe() state
//  - lutField.cubeFile / fromText: .cube export (33 or 65 points, loaded cubes as they are)
//    and import (range 'auto': values above 1 survive)
//  - portableLook then compactLook restores the bare references; loaded cubes are untouched
//  - thumbnail cache keys (image + id@v), the one-tool thumbnail looks, thumbnails rendered on
//    the current image and dropped when the image changes
//  - the library's LUT entries and where they land (stage / index)
//  - several picks in one browsing session make ONE undo step
//  - browsing keeps a chip name the user typed (review fix)
//  - thumbnail canvases that left the page are forgotten, cached ones included (review fix)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { domSandbox } from './_fake-dom.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const read = (p) => readFileSync(p, 'utf8');

/**
 * The body of the function assigned at `head` in the source `src` (e.g. 'A.importLookText =
 * function'): the text between its opening brace and the matching closing one. Braces in
 * strings and comments don't count. The body must not run into the module's next top-level
 * 'A.' assignment (a sign the matching went wrong).
 */
function functionBody(src, head) {
  const at = src.indexOf(head);
  assert.ok(at >= 0, head + ' is in the file');
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
    } else if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i);
      if (i < 0) break;
    } else if (c === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2) + 1;
      if (i <= 0) break;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      const body = src.slice(open + 1, i);
      assert.ok(!/\n {2}A\.\w+ = /.test(body), head + ': the body ends before the next A. assignment');
      return body;
    }
  }
  assert.fail(head + ': no closing brace');
}

// ---------------------------------------------------------------------------
// vm sandbox: a window with no DOM (copied from tests/ui-static.test.mjs).
// ---------------------------------------------------------------------------
function makeSandbox() {
  const domAccess = [];
  const timers = new Set();
  const fail = (what) => { domAccess.push(what); throw new Error('DOM access before boot: ' + what); };
  const document = new Proxy({}, {
    get(t, key) {
      if (typeof key === 'symbol') return undefined;
      if (key === 'readyState') return 'loading';
      if (key === 'addEventListener') return () => {};
      return fail('document.' + key);
    },
    set(t, key) { fail('document.' + String(key) + ' = …'); return false; },
    has(t, key) { fail('"' + String(key) + '" in document'); return false; }
  });
  const sb = {
    console,
    navigator: { platform: 'MacIntel', userAgent: 'node-ui-luts-test' },
    location: { search: '', hash: '', href: 'http://127.0.0.1:4334/ui/index.html', protocol: 'http:' },
    document,
    addEventListener() {},
    removeEventListener() {},
    setTimeout(fn, ms) { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); if (t.unref) t.unref(); timers.add(t); return t; },
    clearTimeout(t) { timers.delete(t); clearTimeout(t); },
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64'),
    // The renderer encodes into ImageData.
    ImageData: class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } }
  };
  sb.window = sb;
  sb.self = sb;
  vm.createContext(sb);
  return {
    sb, domAccess,
    run(file) { vm.runInContext(read(file), sb, { filename: relative(ROOT, file) }); },
    dispose() { timers.forEach((t) => clearTimeout(t)); timers.clear(); }
  };
}

function loadUI() {
  const env = makeSandbox();
  env.run(join(BUILDER, 'chimerafx-engine.js'));
  env.run(join(BUILDER, 'chimerafx-ui.js'));
  const UI = env.sb.ChimeraFXUI, LS = env.sb.ChimeraFX;
  return { env, UI, LS, S: UI.state, LU: UI.luts, LIB: LS.lutLibrary, field: UI.widgets.lutField };
}
/** Copies a value out of the vm realm (deepEqual compares prototypes). */
const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/** A small packed .cube (3D, 2 points) with a title. */
function packedCube(LS, title, scale = 1) {
  const data = [];
  for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) data.push(r * scale, g * scale, b * scale);
  return LS.lut.packCube({ kind: '3d', size: 2, data: new Float32Array(data), domainMin: [0, 0, 0], domainMax: [1, 1, 1], title }, { range: 'auto' });
}

// ---------------------------------------------------------------------------
test('UI.luts: the module loads without the DOM, sits in the DEV-SCRIPTS block and has its API', () => {
  const { env, UI, LU } = loadUI();
  try {
    assert.deepEqual(env.domAccess, [], 'no DOM access while the scripts load');
    for (const n of ['matches', 'rank', 'list', 'categories', 'entryOf', 'stageFor', 'thumbLook', 'thumbKey', 'thumb', 'renderThumb', 'thumbInto',
      'pickSession', 'needsMove', 'moveToStart', 'cameraHint', 'open', 'close', 'isOpen', 'mapLuts', 'portableLook', 'compactLook', 'trackedCanvases']) {
      assert.equal(typeof LU[n], 'function', 'UI.luts.' + n);
    }
    for (const n of ['describe', 'cubeFile', 'fromText']) assert.equal(typeof UI.widgets.lutField[n], 'function', 'lutField.' + n);
    for (const n of ['lutGroups', 'lutTarget', 'addLut']) assert.equal(typeof UI.library[n], 'function', 'UI.library.' + n);
    assert.equal(LU.isOpen(), false);
  } finally { env.dispose(); }
  const html = read(join(ROOT, 'ui', 'index.html'));
  assert.match(html, /<script src="src\/50-widgets\.js"><\/script>\s*<script src="src\/55-luts\.js"><\/script>\s*<script src="src\/60-controls\.js"><\/script>/);
  // Wiring in the files this track touches lightly.
  assert.match(read(join(ROOT, 'ui/src/60-controls.js')), /W\.lutField\(\{[^}]*toolId: id/, 'the controls panel gives the LUT field its tool');
  assert.match(read(join(ROOT, 'ui/src/70-chain.js')), /S\.addTool\(d\.type, sid, slot\.index, d\.params, passId\)/, 'a dropped library LUT keeps its params');
  const app = read(join(ROOT, 'ui/src/90-app.js'));
  assert.match(app, /A\.exportLook = function[\s\S]{0,400}UI\.luts\.portableLook\(look, 33\)/, 'Export look bakes portable copies');
  // Imports drop them again: inside A.importLookText, compactLook comes before the look is set.
  const importBody = functionBody(app, 'A.importLookText = function');
  const compactAt = importBody.indexOf('UI.luts.compactLook(data)');
  assert.ok(compactAt >= 0, 'A.importLookText calls UI.luts.compactLook(data)');
  assert.ok(importBody.indexOf('S.setLook(data') > compactAt, 'A.importLookText calls UI.luts.compactLook(data) before S.setLook(data (every S.setLook(data comes after it)');
  assert.match(app, /A\.addLutFromText = function[\s\S]{0,300}lutFromText\(text, fileName\)/, 'a dropped .cube is checked and packed like the LUT field does');
});

test('lutField.describe: the text for every lutLibrary.describe() state', () => {
  const { env, LS, LIB, field } = loadUI();
  try {
    const d = (v) => plain(field.describe(v));
    const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
    const K = ['state', 'name', 'tag', 'meta', 'danger', 'exportable', 'sizes'];

    assert.deepEqual(pick(d(null), K), { state: 'none', name: 'No LUT', tag: '', meta: 'Pick a built-in LUT or load a .cube file', danger: false, exportable: false, sizes: null });
    assert.equal(d(undefined).state, 'none');

    const teal = LIB.ref('teal-dusk');
    assert.deepEqual(pick(d(teal), K), { state: 'builtin', name: 'Teal Dusk', tag: 'Cinematic', meta: 'Built-in', danger: false, exportable: true, sizes: [33, 65] });
    assert.equal(d(teal).entry.id, 'teal-dusk');
    const cam = LIB.list({ kind: 'camera' })[0];
    assert.deepEqual(pick(d(LIB.ref(cam)), ['state', 'name', 'tag']), { state: 'builtin', name: cam.name, tag: 'Camera Log' });

    // Saved by a newer build: this build's version renders, flagged.
    const newer = d({ builtin: 'teal-dusk', v: 99, title: 'Teal Dusk' });
    assert.deepEqual(pick(newer, ['state', 'name', 'tag', 'danger', 'exportable']), { state: 'newer', name: 'Teal Dusk (needs update)', tag: 'Cinematic', danger: false, exportable: true });
    assert.match(newer.meta, /newer version/);

    // A built-in this build lacks, with the copy an exported file carries.
    const copy = Object.assign(packedCube(LS, 'ignored'), { builtin: 'not-in-this-build', v: 3, title: 'Future Look' });
    const fb = d(copy);
    assert.deepEqual(pick(fb, ['state', 'name', 'tag', 'danger', 'exportable', 'sizes']), { state: 'fallback', name: 'Future Look', tag: 'Built-in', danger: false, exportable: true, sizes: null });
    assert.match(fb.meta, /copy saved with the look/);

    // ... and without one: "Missing LUT: <title>" in the danger colour.
    const miss = d({ builtin: 'not-in-this-build', v: 1, title: 'Gone Look' });
    assert.deepEqual(pick(miss, ['state', 'name', 'danger', 'exportable']), { state: 'missing', name: 'Missing LUT: Gone Look', danger: true, exportable: false });
    assert.equal(d({ builtin: 'no-title-here', v: 1 }).name, 'Missing LUT: no-title-here', 'the id when there is no title');

    // A loaded .cube: title and size.
    assert.deepEqual(pick(d(packedCube(LS, 'My Grade')), ['state', 'name', 'tag', 'meta', 'exportable', 'sizes']),
      { state: 'custom', name: 'My Grade', tag: '', meta: '3D · 2³', exportable: true, sizes: null });
    assert.equal(d(packedCube(LS, '')).name, 'Untitled LUT');
    const broken = d({});
    assert.deepEqual(pick(broken, ['state', 'name', 'exportable']), { state: 'custom', name: 'Unreadable LUT', exportable: false });
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('lutField.cubeFile: built-ins at 33 or 65 points, loaded cubes as they are; fromText keeps values above 1', () => {
  const { env, LS, LIB, field } = loadUI();
  try {
    const f33 = field.cubeFile(LIB.ref('teal-dusk'), 33);
    assert.equal(f33.name, 'Teal Dusk_33.cube');
    assert.equal(f33.size, 33);
    const lines = f33.text.split('\n');
    assert.match(lines[0], /^# Created with ChimeraFX /);
    assert.equal(lines[1], 'TITLE "Teal Dusk"');
    assert.equal(lines[2], 'LUT_3D_SIZE 33');
    assert.equal(f33.text, LIB.toCubeText(LIB.ref('teal-dusk'), 33), 'the same text as the library bakes');
    const parsed = LS.lut.parseCube(f33.text);
    assert.equal(parsed.size, 33);
    assert.equal(parsed.data.length, 33 * 33 * 33 * 3);

    const f65 = field.cubeFile(LIB.ref('teal-dusk'), 65);
    assert.equal(f65.name, 'Teal Dusk_65.cube');
    assert.match(f65.text, /\nLUT_3D_SIZE 65\n/);
    assert.equal(field.cubeFile(LIB.ref('teal-dusk')).size, 33, '33 points by default');

    // Camera names hold '/': the file name doesn't.
    const cam = LIB.list({ kind: 'camera' }).find((e) => e.name.includes('/'));
    const fc = field.cubeFile(LIB.ref(cam), 33);
    assert.ok(!/[\\/:*?"<>|]/.test(fc.name), fc.name);
    assert.ok(fc.name.endsWith('_33.cube'));

    // A loaded cube keeps its own size and values (values above 1 included: range 'auto').
    const mine = packedCube(LS, 'Bright', 2);
    const fm = field.cubeFile(mine, 65);
    assert.equal(fm.name, 'Bright.cube');
    assert.match(fm.text, /\nLUT_3D_SIZE 2\n/);
    const back = LS.lut.parseCube(fm.text);
    assert.equal(Math.max(...back.data), 2, 'an output of 2 survives the round trip');
    // The copy a built-in from a newer build carries exports too.
    assert.match(field.cubeFile(Object.assign(packedCube(LS, ''), { builtin: 'not-in-this-build', v: 2, title: 'Future' })).name, /^Future\.cube$/);
    for (const v of [null, { builtin: 'not-in-this-build', v: 1, title: 'Gone' }, {}, { kind: '3d', size: 33, b64: 'AAAA' }]) {
      assert.equal(field.cubeFile(v, 33), null, 'nothing to export: ' + JSON.stringify(v));
    }

    // Loading: range 'auto' keeps outputs above 1; the file name is the fallback title.
    const text = 'LUT_3D_SIZE 2\n' + [0, 0, 0, 2.5, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1].join(' ').replace(/(\S+ \S+ \S+) /g, '$1\n') + '\n';
    const res = field.fromText(text, 'folder/hot red.cube');
    assert.equal(res.title, 'hot red');
    assert.deepEqual(plain(res.value.range), [0, 2.5]);
    const un = LS.lut.unpackCube(res.value);
    assert.ok(Math.abs(un.data[3] - 2.5) < 1e-3, 'the 2.5 output survives packing');
    assert.equal(field.fromText('TITLE "Named"\n' + text, 'x.cube').title, 'Named');
    assert.throws(() => field.fromText('   ', 'a.cube'), /the file is empty/);
    assert.throws(() => field.fromText('LUT_3D_SIZE 130\n0 0 0\n', 'big.cube'), /too large|entries/);
    assert.throws(() => field.fromText('LUT_3D_SIZE 2\n' + '1e999 0 0\n'.repeat(8), 'inf.cube'), /invalid numbers/);
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('look files: portableLook bakes copies, compactLook restores the bare references, loaded cubes are untouched', () => {
  const { env, LS, LIB, LU } = loadUI();
  try {
    const look = LS.look.create('Mapped');
    LS.look.addTool(look, 'lut', 'post', { lut: LIB.ref('teal-dusk'), strength: 0.6 });
    const custom = packedCube(LS, 'My Grade');
    const p2 = LS.look.addPass(look, { name: 'Second', opacity: 0.5 });
    LS.look.addTool(look, 'lut', 'subject', { lut: custom }, null, { passId: p2.id });
    const cam = LIB.list({ kind: 'camera' })[0];
    LS.look.addTool(look, 'lut', 'top', { lut: LIB.ref(cam) });
    LS.look.addTool(look, 'exposure', 'subject', { stops: 0.3 });
    const before = JSON.stringify(look);

    const port = LU.portableLook(look, 33);
    assert.equal(JSON.stringify(look), before, 'the look itself is not changed');
    const pv = port.passes[0].tools.find((t) => t.type === 'lut').params.lut;
    assert.deepEqual([pv.builtin, pv.v, pv.title, pv.kind, pv.size], ['teal-dusk', 1, 'Teal Dusk', '3d', 33]);
    assert.ok(typeof pv.b64 === 'string' && pv.b64.length > 100000, 'a baked 33³ copy rides along');
    assert.equal(port.top.tools[0].params.lut.builtin, cam.id);
    assert.ok(port.top.tools[0].params.lut.b64, 'Top tools are mapped too');
    assert.deepEqual(plain(port.passes[1].tools[0].params.lut), plain(custom), 'a loaded cube is untouched');
    assert.equal(port.passes[0].tools.find((t) => t.type === 'exposure').params.stops, 0.3, 'other tools are untouched');
    assert.equal(port.passes[0].tools.find((t) => t.type === 'lut').params.strength, 0.6);
    // A build without the built-in renders the copy: the portable value describes as 'builtin' here.
    assert.equal(LIB.describe(pv).state, 'builtin');

    // Through the file and back: compact restores exactly the references the look had.
    const fromFile = JSON.parse(LS.look.stringify(port));
    const comp = LU.compactLook(fromFile);
    assert.deepEqual(plain(comp.passes[0].tools.find((t) => t.type === 'lut').params.lut), plain(LIB.ref('teal-dusk')));
    assert.deepEqual(plain(comp.top.tools[0].params.lut), plain(LIB.ref(cam)));
    assert.deepEqual(plain(comp.passes[1].tools[0].params.lut), plain(custom));
    assert.equal(JSON.stringify(LU.compactLook(look)), before, 'compacting a compact look changes nothing');
    assert.ok(JSON.stringify(comp).length < 4000, 'the imported look is small again (' + JSON.stringify(comp).length + ' chars)');

    // A copy of a built-in this build lacks stays, so it keeps rendering; so do raw v1 files.
    const foreign = Object.assign(packedCube(LS, ''), { builtin: 'not-in-this-build', v: 1, title: 'Future' });
    const v1 = { format: 'gfxr.look', version: 1, name: 'Old', tools: [{ type: 'lut', stage: 'post', params: { lut: foreign } }, { type: 'lut', stage: 'post', params: { lut: pv } }] };
    const v1c = LU.compactLook(v1);
    assert.deepEqual(plain(v1c.tools[0].params.lut), plain(foreign));
    assert.deepEqual(plain(v1c.tools[1].params.lut), plain(LIB.ref('teal-dusk')));
    assert.equal(LU.compactLook(null), null);
    assert.deepEqual(plain(LU.compactLook({ passes: [{ tools: [{ type: 'lut' }, null, { type: 'nope', params: { lut: 1 } }] }] })),
      { passes: [{ tools: [{ type: 'lut' }, null, { type: 'nope', params: { lut: 1 } }] }] }, 'odd input passes through');
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('entries, search and categories', () => {
  const { env, LIB, LU } = loadUI();
  try {
    assert.deepEqual(Array.from(LU.categories()), ['All'].concat(Array.from(LIB.categories())));
    assert.equal(LU.list().length, LIB.list().length);
    assert.equal(LU.list({ category: 'All' }).length, LIB.list().length);
    assert.deepEqual(plain(LU.list({ category: 'Mono' }).map((e) => e.category).filter((c) => c !== 'Mono')), []);
    assert.ok(LU.list({ query: 'teal' }).some((e) => e.id === 'teal-dusk'));
    assert.ok(LU.list({ query: 'TEAL dusk' }).every((e) => LU.matches(e, 'teal dusk')), 'every word must match, any case');
    assert.deepEqual(plain(LU.list({ query: 'zzz-nothing' })), []);
    assert.ok(LU.list({ query: 'camera' }).length >= LIB.list({ kind: 'camera' }).length, '"camera" finds the camera log conversions');
    assert.equal(LU.entryOf(LIB.ref('teal-dusk')).id, 'teal-dusk');
    assert.equal(LU.entryOf('teal-dusk').id, 'teal-dusk');
    assert.equal(LU.entryOf({ builtin: 'teal-dusk', v: 99 }).id, 'teal-dusk', 'a newer reference shows this build\'s entry');
    assert.equal(LU.entryOf({ builtin: 'not-in-this-build', v: 1 }), null);
    assert.equal(LU.entryOf(null), null);
  } finally { env.dispose(); }
});

test('search: name matches (a word of the name starts with each word typed) rank first, then the rest in library order (K8)', () => {
  const { env, LIB, LU } = loadUI();
  try {
    const ids = (o) => plain(LU.list(o).map((e) => e.id));
    const e = (id) => LIB.list().find((x) => x.id === id);
    // 'golden' is in Warm Print's and Amber Noon's descriptions and in Golden Hour's name.
    assert.deepEqual([LU.rank(e('golden-hour'), 'golden'), LU.rank(e('warm-print'), 'golden'), LU.rank(e('mono-red'), 'golden')], [2, 1, 0]);
    assert.deepEqual(ids({ query: 'golden' }), ['golden-hour', 'warm-print', 'amber-noon'], 'the name match first, then library order');
    assert.equal(LU.rank(e('golden-hour'), ''), 1, 'an empty query matches everything alike');
    assert.equal(LU.rank(e('golden-hour'), 'olden'), 1, 'inside a word is not a name match');
    assert.equal(ids({ query: 'GOLD hou' })[0], 'golden-hour', 'every word, any case, word prefixes');
    // Words inside names split at punctuation: 's-log3' and 'warm tone' are name matches.
    const slog = ids({ query: 's-log3' });
    assert.deepEqual(slog.slice(0, 2), ['slog3-sgamut3cine-709', 'slog3-sgamut3-709']);
    assert.equal(LU.rank(e('warm-mono'), 'tone warm'), 2);
    // Inside each rank the library order is kept.
    const lib = plain(LIB.list().map((x) => x.id)), teal = ids({ query: 'teal' });
    const r2 = teal.filter((id) => LU.rank(e(id), 'teal') === 2), r1 = teal.filter((id) => LU.rank(e(id), 'teal') === 1);
    assert.deepEqual(teal, r2.concat(r1));
    assert.deepEqual(r2, ['teal-dusk', 'two-strip-teal']);
    for (const part of [r2, r1]) assert.deepEqual(part, part.slice().sort((a, b) => lib.indexOf(a) - lib.indexOf(b)));
    // list() still filters by a category it is given (the browser passes none while searching).
    assert.deepEqual(ids({ category: 'Camera Log', query: 'teal' }), []);
    assert.deepEqual(ids({ category: 'Cinematic', query: 'golden' }), ['golden-hour', 'amber-noon']);
    // LU.matches (the library's LUTs group uses it) is unchanged: every word anywhere.
    assert.equal(LU.matches(e('warm-print'), 'golden skin'), true);
  } finally { env.dispose(); }
});

/** The app bundle in a fake DOM (tests/_fake-dom.mjs) with a lut tool selected: for the LUT browser itself. */
function lutBrowserEnv() {
  const env = domSandbox(ROOT);
  env.run(join(BUILDER, 'chimerafx-engine.js'));
  env.run(join(BUILDER, 'chimerafx-ui.js'));
  const UI = env.sb.ChimeraFXUI, S = UI.state, doc = env.document;
  UI.dom.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); // D.icon parses markup (innerHTML)
  S.init(null);
  const tool = S.addTool('lut', 'post', null, { lut: env.sb.ChimeraFX.lutLibrary.ref('warm-print') });
  const anchor = doc.body.appendChild(doc.createElement('button'));
  return { env, UI, S, LU: UI.luts, doc, tool, anchor };
}

test('LUT browser: a typed search looks through every category, Enter applies the first (name) match, clearing it goes back to the pill (K8)', () => {
  const { env, S, LU, doc, tool, anchor } = lutBrowserEnv();
  try {
    const br = LU.open({ anchor, toolId: tool.id });
    assert.ok(br && LU.isOpen(), 'the browser opened');
    const pop = br.el, search = pop.querySelector('.search-field');
    const tiles = () => pop.querySelectorAll('.lut-tile').map((t) => t.getAttribute('data-id'));
    const pillsOn = () => pop.querySelectorAll('.lut-pill').filter((p) => p.getAttribute('aria-checked') === 'true').map((p) => p.getAttribute('data-cat'));
    const type = (text) => { search.value = text; search.dispatchEvent(env.event('input')); };
    const key = (k) => search.dispatchEvent(env.event('keydown', { key: k }));
    assert.equal(doc.activeElement, search, 'the search has the focus');
    assert.deepEqual(pillsOn(), ['All']);

    // 'golden' + Enter applies Golden Hour (its name), not Warm Print ('golden skin' in its description).
    type('golden');
    key('Enter');
    assert.deepEqual(plain(tiles()), ['golden-hour', 'warm-print', 'amber-noon']);
    assert.equal(S.getTool(tool.id).params.lut.builtin, 'golden-hour', 'Enter applied the name match');
    assert.deepEqual(pillsOn(), [], 'no pill is selected while searching');
    assert.equal(pop.querySelectorAll('.lut-cat-head').length, 0, 'one ranked list, no category heads');

    // With the Camera Log pill selected, a search still finds creative LUTs ...
    key('Escape');
    assert.equal(search.value, '');
    pop.querySelector('.lut-pill[data-cat="Camera Log"]').click();
    assert.deepEqual(pillsOn(), ['Camera Log']);
    assert.ok(tiles().every((id) => id.includes('709')), 'the pill shows the camera log conversions');
    type('teal');
    key('ArrowDown'); // flushes the search (and moves the focus to the tiles)
    assert.deepEqual(plain(tiles()), ['teal-dusk', 'two-strip-teal']);
    assert.deepEqual(pillsOn(), []);
    // ... and clearing the query returns to that pill.
    pop.querySelector('.search-clear').click();
    assert.deepEqual(pillsOn(), ['Camera Log']);
    assert.ok(tiles().length >= 10 && tiles().every((id) => id.includes('709')));

    // No match: the message names the query, no category.
    type('zzz-nothing');
    key('Enter');
    assert.equal(pop.querySelector('.lut-empty').textContent, 'No LUTs match “zzz-nothing”.');
    assert.equal(S.getTool(tool.id).params.lut.builtin, 'golden-hour', 'Enter with no result applies nothing');
    // A pill clicked while searching clears the search and shows that category.
    pop.querySelector('.lut-pill[data-cat="Mono"]').click();
    assert.equal(search.value, '');
    assert.deepEqual(pillsOn(), ['Mono']);
    assert.deepEqual(plain(tiles()), ['mono-neutral', 'mono-red', 'warm-mono', 'cool-mono']);
    pop.querySelector('.lut-pill[data-cat="All"]').click(); // the browser remembers the pill for the next open
    LU.close();
    assert.equal(LU.isOpen(), false);
  } finally { env.dispose(); }
});

test('thumbnails: cache keys are image + id@v; one-tool looks; rendered on the current image, dropped with it', () => {
  const { env, UI, LS, LIB, LU, S } = loadUI();
  try {
    const teal = LIB.latest('teal-dusk');
    const cam = LIB.list({ kind: 'camera' })[0];
    assert.equal(LU.thumbKey(teal, 'img7'), 'img7|teal-dusk@' + teal.v);
    assert.equal(LU.thumbKey(cam, 'img7'), 'img7|' + cam.id + '@' + cam.v);
    assert.equal(LU.thumbKey(teal), null, 'no image yet: no key');
    assert.equal(LU.renderThumb(teal), null, 'nothing to render on');

    // The look a thumbnail renders: one lut tool, Subject for camera conversions, else Post.
    const tl = LU.thumbLook(teal), cl = LU.thumbLook(cam);
    assert.equal(LU.thumbLook(teal), tl, 'memoized per id@v');
    assert.deepEqual(plain(LS.look.allTools(tl).map((t) => [t.type, t.stage])), [['lut', 'post']]);
    assert.deepEqual(plain(LS.look.allTools(cl).map((t) => [t.type, t.stage])), [['lut', 'subject']]);
    assert.deepEqual(plain(tl.passes[0].tools[0].params.lut), plain(LIB.ref(teal)));
    assert.equal(LU.stageFor(cam), 'subject');
    assert.equal(LU.stageFor(teal), 'post');

    // On an image: rendered through the renderer's thumbnail session and cached.
    S.init(null);
    const W = 64, Hh = 40, rgba = new Uint8ClampedArray(W * Hh * 4);
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      rgba[p] = 20 + x * 3; rgba[p + 1] = 30 + y * 5; rgba[p + 2] = 180 - x * 2; rgba[p + 3] = 255;
    }
    const R = UI.renderer;
    R.setImage({ width: W, height: Hh, data: rgba, name: 'grad' });
    const id1 = R.imageId;
    assert.equal(LU.thumbKey(teal), id1 + '|teal-dusk@' + teal.v);
    assert.equal(LU.thumb(teal), null, 'not rendered yet');
    const th = LU.renderThumb(teal);
    assert.equal(th.width, R.thumb.width);
    assert.equal(th.height, R.thumb.height);
    assert.deepEqual(Array.from(th.data), Array.from(R.renderThumb(LU.thumbLook(teal)).data), 'the renderer\'s thumbnail of the one-tool look');
    const orig = R.thumbOriginal().data;
    let diff = 0;
    for (let i = 0; i < orig.length; i++) diff = Math.max(diff, Math.abs(orig[i] - th.data[i]));
    assert.ok(diff > 8, 'the LUT shows on the image (max diff ' + diff + ')');
    assert.equal(LU.thumb(teal), th, 'cached');
    assert.equal(LU.renderThumb(teal), th, 'served from the cache');
    assert.ok(LU.renderThumb(cam).data, 'camera entries render too');

    // A new image: new keys, the old thumbnails are gone.
    R.setImage({ width: W, height: Hh, data: rgba.map((v, i) => (i % 4 === 3 ? 255 : 255 - v)), name: 'inverted' });
    assert.notEqual(R.imageId, id1);
    assert.equal(LU.thumbKey(teal), R.imageId + '|teal-dusk@' + teal.v);
    assert.equal(LU.thumb(teal), null, 'thumbnails are cached per image');
    assert.notDeepEqual(Array.from(LU.renderThumb(teal).data), Array.from(th.data));
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('library: the LUTs group lists every built-in by category; camera entries land first in Subject, creative ones at the end of Post', () => {
  const { env, UI, LS, LIB, S } = loadUI();
  try {
    const L = UI.library;
    const groups = L.lutGroups('');
    assert.deepEqual(plain(groups.map((g) => g.category)), plain(LIB.categories()));
    assert.equal(groups.reduce((n, g) => n + g.entries.length, 0), LIB.list().length, 'every built-in, once');
    groups.forEach((g) => g.entries.forEach((e) => assert.equal(e.category, g.category)));
    const tealGroups = L.lutGroups('Teal');
    assert.ok(tealGroups.some((g) => g.entries.some((e) => e.id === 'teal-dusk')), 'the search matches LUT names');
    assert.deepEqual(plain(L.lutGroups('zzz-nothing')), []);

    const cam = LIB.list({ kind: 'camera' })[0];
    assert.deepEqual(plain(L.lutTarget(cam)), { stage: 'subject', index: 0 });
    assert.deepEqual(plain(L.lutTarget(LIB.latest('teal-dusk'))), { stage: 'post' });

    S.init(null);
    const shown = [];
    S.on('showControls', () => shown.push(true));
    const expo = S.addTool('exposure', 'subject');
    const contrast = S.addTool('contrast', 'post');
    const ids = (stage) => Array.from(S.stageTools(stage), (t) => t.id);

    const c = L.addLut(cam.id);
    assert.equal(c.type, 'lut');
    assert.deepEqual(ids('subject'), [c.id, expo.id], 'a camera conversion goes first in Subject');
    assert.deepEqual(plain(S.getTool(c.id).params.lut), plain(LIB.ref(cam)));
    assert.equal(S.getTool(c.id).params.name, '', 'the chip shows the built-in\'s name');
    assert.match(LS.look.toolSummary(S.getTool(c.id)), new RegExp('^' + cam.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(S.selectedId, c.id, 'the new tool is selected');
    assert.equal(shown.length, 1, 'and the Controls tab is shown');

    // Creative LUTs: the end of Post, even with a Top tool selected (a library LUT is no "next to" add).
    const box = S.addTool('letterbox', 'top');
    S.select(box.id);
    const t = L.addLut('teal-dusk');
    assert.deepEqual(ids('post'), [contrast.id, t.id], 'a creative LUT goes at the end of Post');
    assert.deepEqual(plain(S.getTool(t.id).params.lut), plain(LIB.ref('teal-dusk')));
    assert.equal(S.look.top.tools.length, 1, 'not into Top');

    // Into the active pass; one undo step each.
    const p2 = S.addPass().id;
    const t2 = L.addLut('teal-dusk');
    assert.equal(S.passOfTool(t2.id).id, p2);
    assert.equal(S.undo(), true);
    assert.equal(S.getTool(t2.id), null, 'one undo removes it');
    assert.equal(L.addLut('not-in-this-build'), null);
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('browsing: several picks in one session are ONE undo step; finish() is final; other edits and undo are respected', () => {
  const { env, LS, LIB, LU, S } = loadUI();
  try {
    S.init(null);
    let steps = 0;
    S.on('history', () => { steps++; });
    const finals = [];
    S.on('look', (e) => { if (e && e.kind === 'params' && e.source === 'luts') finals.push(e.final); });
    // A LUT tool with a loaded .cube, its title filled in as the chip name (what dropping a
    // .cube leaves).
    const grade = packedCube(LS, 'My Grade');
    const tool = S.addTool('lut', 'post', null, { lut: grade, name: 'My Grade' });
    const lut = () => plain(S.getTool(tool.id).params.lut);
    const name = () => S.getTool(tool.id).params.name;

    assert.equal(LU.pickSession('t_nope'), null, 'unknown tool');
    let s = LU.pickSession(tool.id);
    const h0 = steps;
    assert.equal(s.pick('teal-dusk'), true);
    assert.equal(s.pick(LIB.ref('amber-noon')), true);
    assert.equal(s.pick(LIB.latest('steel-blue')), true);
    assert.equal(s.pick('not-in-this-build'), false, 'unknown ids are refused');
    assert.deepEqual(lut(), plain(LIB.ref('steel-blue')));
    assert.equal(name(), '', 'the name that only echoed the old LUT is cleared: the chip shows the built-in');
    assert.deepEqual(finals, [false, false, false], 'non-final while browsing');
    s.finish();
    assert.deepEqual(finals, [false, false, false, true], 'made final on close');
    assert.equal(steps - h0, 1, 'three picks, one undo step');
    assert.equal(s.picked(), true);
    s.finish();
    assert.equal(s.pick('teal-dusk'), false, 'a finished session takes no more picks');
    assert.equal(steps - h0, 1);

    assert.equal(S.undo(), true);
    assert.deepEqual(lut(), plain(grade), 'one undo goes back to before the session');
    assert.equal(name(), 'My Grade');
    assert.equal(S.redo(), true);
    assert.deepEqual(lut(), plain(LIB.ref('steel-blue')));

    // A second session is its own undo step (not merged into the first).
    s = LU.pickSession(tool.id);
    const h1 = steps;
    s.pick('graphite');
    s.finish();
    assert.equal(steps - h1, 1);
    S.undo();
    assert.deepEqual(lut(), plain(LIB.ref('steel-blue')), 'undo returns to the first session\'s pick');
    S.redo();

    // Picking what the tool already has changes nothing.
    s = LU.pickSession(tool.id);
    const h2 = steps;
    assert.equal(s.pick('graphite'), true);
    s.finish();
    assert.equal(steps - h2, 0, 'no undo step');
    assert.equal(s.picked(), false);

    // Another edit during the session closes its undo step: finish() adds no empty step.
    s = LU.pickSession(tool.id);
    const h3 = steps;
    s.pick('golden-hour');
    S.setStrength(0.7, { final: true });
    s.finish();
    assert.equal(steps - h3, 2, 'the pick and the strength change, nothing more');
    assert.deepEqual(lut(), plain(LIB.ref('golden-hour')));

    // Undo in the middle of a session: finish() must not re-apply the pick.
    s = LU.pickSession(tool.id);
    s.pick('rose-haze');
    assert.equal(S.undo(), true);
    s.finish();
    assert.deepEqual(lut(), plain(LIB.ref('golden-hour')), 'the undo stands');

    // null clears the LUT; a removed tool ends the session quietly.
    s = LU.pickSession(tool.id);
    assert.equal(s.pick(null), true);
    assert.equal(lut(), null);
    S.removeTool(tool.id);
    s.finish();
    assert.equal(S.getTool(tool.id), null);
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('camera log conversions: needsMove until the tool is first in Subject; moveToStart puts it there', () => {
  const { env, LIB, LU, S } = loadUI();
  try {
    S.init(null);
    const cam = LIB.list({ kind: 'camera' })[0];
    const expo = S.addTool('exposure', 'subject');
    const t = S.addTool('lut', 'post', null, { lut: LIB.ref(cam) });
    assert.equal(LU.needsMove(t.id), true, 'in Post');
    assert.equal(LU.moveToStart(t.id), true);
    assert.equal(S.getTool(t.id).stage, 'subject');
    assert.deepEqual(Array.from(S.stageTools('subject'), (x) => x.id), [t.id, expo.id]);
    assert.equal(LU.needsMove(t.id), false, 'first in Subject');
    assert.equal(LU.moveToStart(t.id), false, 'already there');
    assert.equal(S.undo(), true, 'the move is undoable');
    assert.equal(S.getTool(t.id).stage, 'post');

    // Second in Subject still needs the move; so does Top (it moves into the active pass).
    S.moveTool(t.id, 'subject', 1);
    assert.equal(LU.needsMove(t.id), true);
    S.moveTool(t.id, 'top');
    assert.equal(LU.needsMove(t.id), true);
    assert.equal(LU.moveToStart(t.id), true);
    assert.equal(S.passOfTool(t.id).id, S.pass().id);
    assert.equal(S.indexInStage(S.getTool(t.id)), 0);

    // Creative LUTs and empty LUT tools never ask.
    const c = S.addTool('lut', 'post', null, { lut: LIB.ref('teal-dusk') });
    const e = S.addTool('lut', 'post');
    assert.equal(LU.needsMove(c.id), false);
    assert.equal(LU.needsMove(e.id), false);
    assert.equal(LU.needsMove('t_nope'), false);
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

// ---------------------------------------------------------------------------
// Review fixes
// ---------------------------------------------------------------------------
test('browsing: a chip name the user typed stays; an empty name or the old LUT\'s title is cleared', () => {
  const { env, LIB, LU, S } = loadUI();
  try {
    S.init(null);
    const t = S.addTool('lut', 'post', null, { lut: LIB.ref('teal-dusk') });
    const tool = () => S.getTool(t.id);
    S.setParam(t.id, 'name', 'Skin pass', { final: true });
    let steps = 0;
    S.on('history', () => { steps++; });

    let s = LU.pickSession(t.id);
    const h0 = steps;
    s.pick('amber-noon');
    s.pick('graphite');
    s.finish();
    assert.deepEqual(plain(tool().params.lut), plain(LIB.ref('graphite')));
    assert.equal(tool().params.name, 'Skin pass', 'the user\'s label stays');
    assert.equal(steps - h0, 1, 'still one undo step');
    assert.equal(S.undo(), true);
    assert.deepEqual(plain(tool().params.lut), plain(LIB.ref('teal-dusk')));
    assert.equal(tool().params.name, 'Skin pass');

    // A name that is just the current LUT's title follows the LUT (the chip shows the new one).
    S.setParam(t.id, 'name', 'Teal Dusk', { final: true });
    s = LU.pickSession(t.id);
    s.pick('rose-haze');
    s.finish();
    assert.deepEqual(plain(tool().params.lut), plain(LIB.ref('rose-haze')));
    assert.equal(tool().params.name, '');

    // With a typed name, picking the LUT the tool already has changes nothing.
    S.setParam(t.id, 'name', 'Mine', { final: true });
    s = LU.pickSession(t.id);
    const h1 = steps;
    assert.equal(s.pick('rose-haze'), true);
    s.finish();
    assert.equal(steps - h1, 0, 'no undo step');
    assert.equal(tool().params.name, 'Mine');
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('thumbnails: canvases that left the page are forgotten, also when the thumbnail came from the cache', async () => {
  const { env, UI, LIB, LU, S } = loadUI();
  try {
    S.init(null);
    const W = 32, Hh = 20;
    UI.renderer.setImage({ width: W, height: Hh, data: new Uint8ClampedArray(W * Hh * 4).fill(160), name: 'flat' });
    const teal = LIB.latest('teal-dusk');
    assert.ok(LU.renderThumb(teal).data, 'cached');
    let painted = 0;
    const box = { classList: { add() {}, remove() {}, toggle() {} } };
    const canvas = (inPage) => ({ width: 16, height: 9, isConnected: inPage, parentNode: box, getContext: () => ({ putImageData() { painted++; } }) });

    const base = LU.trackedCanvases();
    // A library or browser rebuilt many times: its old rows are no longer in the page.
    for (let i = 0; i < 150; i++) LU.thumbInto(canvas(false), teal);
    const shown = canvas(true);
    LU.thumbInto(shown, teal);
    const building = canvas(false); // painted first, attached before the task ends
    LU.thumbInto(building, teal);
    building.isConnected = true;
    assert.equal(painted, 152, 'cached thumbnails paint at once');
    assert.equal(LU.trackedCanvases(), base + 152, 'nothing is dropped while the task runs');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(LU.trackedCanvases(), base + 2, 'only the canvases in the page are kept');
    LU.thumbInto(shown, teal);
    assert.equal(LU.trackedCanvases(), base + 2, 'a canvas is tracked once');
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('browsing: back-to-back sessions, or one right after a Clear, are separate undo steps (no 0.7 s merge)', () => {
  const { env, LS, LIB, LU, S } = loadUI();
  try {
    S.init(null);
    const grade = packedCube(LS, 'My Grade');
    const t = S.addTool('lut', 'post', null, { lut: grade, name: 'My Grade' });
    const lut = () => plain(S.getTool(t.id).params.lut);
    let steps = 0;
    S.on('history', () => { steps++; });

    // The LUT field's Clear (60-controls.js: the same params, final) and at once a session.
    S.setParams(t.id, { lut: null, name: '' }, { final: true, source: 'controls' });
    let s = LU.pickSession(t.id);
    s.pick('teal-dusk');
    s.finish();
    // ... and straight away another session.
    s = LU.pickSession(t.id);
    s.pick('graphite');
    s.pick('rose-haze');
    s.finish();
    assert.equal(steps, 3, 'Clear, session 1, session 2');
    assert.deepEqual(lut(), plain(LIB.ref('rose-haze')));
    S.undo();
    assert.deepEqual(lut(), plain(LIB.ref('teal-dusk')), 'undo takes back the second session only');
    S.undo();
    assert.equal(lut(), null, 'then the first one');
    S.undo();
    assert.deepEqual(lut(), plain(grade), 'then the Clear');

    // The newStep option only starts the step: picks of one session still merge.
    S.redo(); S.redo(); S.redo();
    steps = 0;
    s = LU.pickSession(t.id);
    s.pick('amber-noon'); s.pick('steel-blue'); s.pick('golden-hour');
    s.finish();
    assert.equal(steps, 1);
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('LUT field: Clear (and Load .cube…) is an undo step of its own, also when its click closes the LUT browser', async () => {
  const { env, UI, S, LU, doc, tool } = lutBrowserEnv();
  try {
    const LIB = env.sb.ChimeraFX.lutLibrary;
    const box = doc.body.appendChild(doc.createElement('div'));
    UI.controls.init(box);
    S.select(tool.id);
    const lut = () => plain(S.getTool(tool.id).params.lut);
    const field = box.querySelector('.gx-lut');
    const button = (text) => field.querySelectorAll('.gx-btn').find((b) => b.textContent === text);
    const clear = field.querySelector('.gx-icon-btn[aria-label="Clear LUT"]');
    let steps = 0;
    S.on('history', () => { steps++; });

    // Browse…, a pick, then a click on the field's ×: its pointerdown closes the browser (the
    // session's final edit), its click clears. Two undo steps, the picked LUT one undo away.
    env.click(button('Browse…'));
    assert.ok(LU.isOpen(), 'the LUT browser is open');
    doc.querySelector('.lut-tile[data-id="cool-print"]').click();
    assert.deepEqual(lut(), plain(LIB.ref('cool-print')));
    env.click(clear);
    assert.equal(LU.isOpen(), false, 'the press on × closed the browser');
    assert.equal(lut(), null, 'cleared');
    assert.equal(steps, 2, 'the browsing session and the Clear');
    S.undo();
    assert.deepEqual(lut(), plain(LIB.ref('cool-print')), 'one undo restores the LUT picked last');
    S.undo();
    assert.deepEqual(lut(), plain(LIB.ref('warm-print')), 'the next one the LUT from before browsing');

    // Load .cube… right after a browsing session: the same.
    S.redo(); S.redo();
    UI.host.openFile = () => Promise.resolve({ name: 'grade.cube', text: 'TITLE "Grade"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n' });
    steps = 0;
    env.click(button('Browse…'));
    doc.querySelector('.lut-tile[data-id="teal-dusk"]').click();
    env.click(button('Load .cube…'));
    assert.equal(LU.isOpen(), false, 'the press on Load .cube… closed the browser');
    for (let i = 0; i < 20 && lut() && lut().builtin; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(lut().title, 'Grade', 'the loaded cube');
    assert.equal(S.getTool(tool.id).params.name, 'Grade', 'the chip takes its title');
    assert.equal(steps, 2, 'the browsing session and the load');
    S.undo();
    assert.deepEqual(lut(), plain(LIB.ref('teal-dusk')), 'one undo goes back to the LUT picked last');
    // Loading the same file again changes nothing, and makes no undo step.
    S.redo();
    steps = 0;
    env.click(button('Load .cube…'));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(steps, 0, 'no step for an unchanged LUT');
  } finally { env.dispose(); }
});

test('styles: every built-in LUT name fits its tile in the LUT browser, and the tiles keep their size', () => {
  // A three-column tile leaves its name about 87 px (the 340 px popover, 8 px gaps, the 10 px
  // scrollbar): "Seventies Fade", "Mono Red Filter", "Cool-Tone Mono" and "Warm-Tone Mono" were
  // cut by 1-14 px. Measured in the browser at 1100x700, 1440x900 and 1920x1080: at 84% width
  // with no side padding all 31 names fit (the tightest, "Warm-Tone Mono", with 2.4 px to spare),
  // the tiles keep their size and rows and columns stay aligned.
  const css = read(join(ROOT, 'ui', 'styles.css'));
  const rule = (sel) => {
    const m = new RegExp('(?:^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(css);
    assert.ok(m, 'styles.css has a rule for ' + sel);
    return m[1];
  };
  const name = rule('.lut-name');
  assert.match(name, /font-stretch:\s*84%/, 'condensed');
  assert.doesNotMatch(name, /padding/, 'no side padding');
  assert.match(name, /text-overflow:\s*ellipsis/, 'a longer name a later build adds still ends in "…" (its tile\'s tooltip has it whole)');
  assert.match(name, /font-size:\s*12px/);
  const wide = rule('.lut-tile.is-wide .lut-name');
  assert.match(wide, /font-stretch:\s*100%/, 'camera tiles span the row and keep the normal width, on two lines at most');
  assert.match(wide, /-webkit-line-clamp:\s*2/);
  // The tiles themselves are unchanged.
  assert.match(rule('.lut-pop'), /width:\s*340px/);
  assert.match(rule('.lut-grid'), /grid-template-columns:\s*repeat\(auto-fill, minmax\(92px, 1fr\)\);\s*gap:\s*8px/);
});
