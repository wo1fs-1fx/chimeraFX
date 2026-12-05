// Colour picking in the Studio (track U3a): the colour popover, eyedroppers and the pick glue.
// Headless, like tests/ui-static.test.mjs (its loadBuiltUI / document-stub approach, copied here):
//  - the widgets (and the dev gallery's script set) still load without touching the DOM, and the
//    picker APIs exist: UI.widgets.colorPopover / dropper / colorChip / recentColors,
//    UI.viewer.startEyedropper, UI.renderer.sample / snapshot, UI.controls.pickPlan / applyPick
//  - R.sample: 'shown' reads what the viewer shows (Before / After / a snapshot), 'toolInput' reads
//    the colour arriving at a tool (= R.renderBefore at that pixel), memoized while it stays current
//  - the controls glue as pure functions: which accessories a tool gets from LS.pick.targetsOf, and
//    a pick -> one S.setParams through LS.pick.resolvePick (drags coalesce, cancel restores)
//  - recent colours: newest first, at most 12, in UI.host.storage under 'chimerafx.recentColors'
//  - the I shortcut and its guards
//  - in a fake DOM (tests/_fake-dom.mjs): the colour popover while its eyedropper runs (a press on
//    it stops the pick and reaches nothing else, K7), the accessible text of the hue Amount strip
//    and of the White balance button
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { domSandbox } from './_fake-dom.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UI_DIR = join(ROOT, 'ui');
const BUILDER = join(ROOT, 'dist', 'builder');
const read = (p) => readFileSync(p, 'utf8');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const plain = (v) => JSON.parse(JSON.stringify(v)); // out of the vm realm

// ---------------------------------------------------------------------------
// vm sandbox: a window with no DOM. `document` is a Proxy that throws on access, except for
// the keys a test puts in state.doc after the scripts have loaded.
// ---------------------------------------------------------------------------
function makeSandbox() {
  const domAccess = [];
  const listeners = { window: [], document: [] };
  const timers = new Set();
  const state = { loading: true, doc: null };
  const fail = (what) => { domAccess.push(what); throw new Error('DOM access before boot: ' + what); };
  const document = new Proxy({}, {
    get(t, key) {
      if (typeof key === 'symbol') return undefined;
      if (key === 'readyState') return state.loading ? 'loading' : 'interactive';
      if (key === 'addEventListener') return (type, fn) => { listeners.document.push({ type, fn }); };
      if (state.doc && Object.prototype.hasOwnProperty.call(state.doc, key)) return state.doc[key];
      return fail('document.' + key);
    },
    set(t, key) { fail('document.' + String(key) + ' = …'); return false; },
    has(t, key) { fail('"' + String(key) + '" in document'); return false; }
  });
  const sb = {
    console,
    navigator: { platform: 'MacIntel', userAgent: 'node-ui-picker-test' },
    location: { search: '', hash: '', href: 'http://127.0.0.1:4317/ui/index.html', protocol: 'http:' },
    document,
    addEventListener(type, fn) { listeners.window.push({ type, fn }); },
    removeEventListener(type, fn) { listeners.window = listeners.window.filter((l) => !(l.type === type && l.fn === fn)); },
    setTimeout(fn, ms) { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); if (t.unref) t.unref(); timers.add(t); return t; },
    clearTimeout(t) { timers.delete(t); clearTimeout(t); },
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64')
  };
  sb.window = sb;
  sb.self = sb;
  vm.createContext(sb);
  return {
    sb, domAccess, listeners, timers, state,
    run(file) { vm.runInContext(read(file), sb, { filename: relative(ROOT, file) }); },
    dispose() { timers.forEach((t) => clearTimeout(t)); timers.clear(); }
  };
}

function loadBuiltUI() {
  const env = makeSandbox();
  assert.ok(existsSync(join(BUILDER, 'chimerafx-ui.js')), 'dist/builder is missing (run: node scripts/build.mjs)');
  env.run(join(BUILDER, 'chimerafx-engine.js'));
  env.run(join(BUILDER, 'chimerafx-ui.js'));
  return env;
}

/** A sandbox that can render: the vm has no DOM, so ImageData is provided. */
function loadRenderableUI() {
  const env = loadBuiltUI();
  env.sb.ImageData = class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } };
  return env;
}

// ---------------------------------------------------------------------------
// Load time and the API
// ---------------------------------------------------------------------------
test('the picker API exists and nothing touches the DOM while the scripts load (app bundle and the dev gallery)', () => {
  const env = loadBuiltUI();
  try {
    assert.deepEqual(env.domAccess, []);
    assert.equal(env.timers.size, 0, 'no timers at load');
    const UI = env.sb.ChimeraFXUI;
    const fns = (obj, names, label) => names.forEach((n) => assert.equal(typeof obj[n], 'function', label + '.' + n + ' is a function'));
    fns(UI.widgets, ['colorPopover', 'colorSwatch', 'dropper', 'colorChip', 'hueChipColor', 'slider', 'colorWheel'], 'UI.widgets');
    fns(UI.widgets.recentColors, ['load', 'list', 'push'], 'UI.widgets.recentColors');
    assert.equal(UI.widgets.recentColors.KEY, 'chimerafx.recentColors');
    assert.equal(UI.widgets.recentColors.MAX, 12);
    fns(UI.viewer, ['startEyedropper', 'cancelEyedropper', 'eyedropperActive', 'sideAt'], 'UI.viewer');
    fns(UI.renderer, ['sample', 'snapshot', 'releaseSamples'], 'UI.renderer');
    fns(UI.controls, ['pickPlan', 'applyPick', 'pickHandlers', 'startPick', 'cancelPick', 'pickInstruction', 'huePatch'], 'UI.controls');
    // Before the viewer is set up there is nothing to pick from: no session, still no DOM.
    assert.equal(UI.viewer.startEyedropper({ label: 'x' }), null);
    assert.equal(UI.viewer.eyedropperActive(), false);
    assert.equal(UI.renderer.sample({ u: 0.5, v: 0.5 }), null, 'no image yet');
    assert.equal(UI.renderer.snapshot(), null);
    assert.equal(UI.widgets.hueChipColor(120, null), '#30f230', 'a hue chip: 80% saturation without an amount');
    assert.equal(UI.widgets.hueChipColor(0, 0.05), '#f2cece', 'at least 15% saturation');
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }

  // The gallery loads the engine, 00-dom.js, 50-widgets.js and 85-scopes.js directly.
  const html = read(join(UI_DIR, 'dev', 'widgets.html'));
  const g = makeSandbox();
  try {
    g.run(join(ROOT, 'dist', 'chimerafx-engine.js'));
    for (const f of ['00-dom.js', '50-widgets.js', '85-scopes.js']) {
      assert.ok(html.includes('src="../src/' + f + '"'), 'the gallery loads ' + f);
      g.run(join(UI_DIR, 'src', f));
    }
    assert.deepEqual(g.domAccess, [], 'the gallery scripts load without the DOM');
    assert.equal(g.timers.size, 0);
    assert.equal(typeof g.sb.ChimeraFXUI.widgets.colorPopover, 'function');
    assert.equal(g.sb.ChimeraFXUI.viewer, undefined, 'no viewer in the gallery: popovers hide their eyedropper');
  } finally { g.dispose(); }
  for (const s of ['W.colorPopover(', "mode: 'hue'", 'hueRange: [150, 250]', 'accessory: [', 'W.dropper(', "text: 'Pick'", 'actions: wheelDrop.el']) {
    assert.ok(html.includes(s), 'the gallery demos ' + s);
  }
  // It runs version 2 looks (K9): tools through LS.look.allTools, the strength on the look and
  // encoded with LS.look.encodeStrength; "setValue: random" shows built-in LUT references.
  assert.ok(!/\blook\.tools\b/.test(html), 'no version 1 look.tools');
  for (const s of ['LS.look.allTools(look)', 'look.strength = strength', 'strength: LS.look.encodeStrength(look)', 'L.ref(list[']) assert.ok(html.includes(s), 'the gallery uses ' + s);
});

// ---------------------------------------------------------------------------
// R.sample
// ---------------------------------------------------------------------------
test('renderer: R.sample reads what is shown (After, Before, a snapshot) and the colour arriving at a tool (= renderBefore, memoized)', async () => {
  const env = loadRenderableUI();
  try {
    const UI = env.sb.ChimeraFXUI, S = UI.state, R = UI.renderer, LS = env.sb.ChimeraFX;
    const W = 120, Hh = 68, rgba = new Uint8ClampedArray(W * Hh * 4);
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      rgba[p] = 20 + x * 2; rgba[p + 1] = 30 + y * 3; rgba[p + 2] = 220 - x; rgba[p + 3] = 255;
    }
    const frames = [];
    S.on('frame', (f) => frames.push(f));
    async function nextFrame(label) {
      const want = frames.length + 1;
      for (let i = 0; i < 300 && frames.length < want; i++) await tick(5);
      assert.ok(frames.length >= want, (label || 'render') + ': a frame arrived');
      return frames[frames.length - 1];
    }
    S.init(null);
    R.setImage({ width: W, height: Hh, data: rgba, name: 'grad', keepFull: true });
    await nextFrame('first frame');
    const exp = S.addTool('exposure', 'subject', null, { stops: 0.6 });
    S.addTool('splitTone', 'post', null, { shadowHue: 200, shadowAmount: 0.5 });
    const hsl = S.addTool('hslRange', 'post', null, { hue: 210, saturation: 0.4 });
    const box = S.addTool('vignette', 'top', null, { amount: 0.5 });
    let f = await nextFrame('the look');
    while (f.interactive) f = await nextFrame('the full preview');
    const P = R.preview, C = LS.color;
    const at = (img, x, y) => [img.rgb[(y * img.width + x) * 3], img.rgb[(y * img.width + x) * 3 + 1], img.rgb[(y * img.width + x) * 3 + 2]];
    const pixelOf = (u, v, w, h) => [Math.min(w - 1, Math.floor(u * w)), Math.min(h - 1, Math.floor(v * h))];
    const points = [[0.5, 0.5], [0.1, 0.9], [0.83, 0.27], [0, 0], [0.999, 0.999]];

    // toolInput, radius 0: exactly the pixel R.renderBefore gives (a pass tool and a Top tool).
    for (const tool of [hsl, box]) {
      const before = R.renderBefore(tool.id);
      for (const [u, v] of points) {
        const s = R.sample({ source: 'toolInput', toolId: tool.id, u, v, radius: 0 });
        const [x, y] = pixelOf(u, v, before.width, before.height);
        assert.deepEqual(Array.from(s.linear), at(before, x, y), tool.type + ' input at ' + u + ',' + v);
        assert.deepEqual(Array.from(s.display), at(before, x, y).map(C.toDisplay));
        assert.equal(s.hex, C.rgbToHex(...s.display));
        assert.equal(s.source, 'toolInput');
        assert.deepEqual([s.x, s.y], [x, y]);
      }
    }
    // radius 2: the linear mean of the 5×5 patch, clipped at the image edge.
    const before = R.renderBefore(hsl.id);
    for (const [u, v] of [[0.5, 0.5], [0, 0]]) {
      const [x, y] = pixelOf(u, v, before.width, before.height), acc = [0, 0, 0];
      let n = 0;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(before.height - 1, y + 2); yy++) {
        for (let xx = Math.max(0, x - 2); xx <= Math.min(before.width - 1, x + 2); xx++) {
          const c = at(before, xx, yy); acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; n++;
        }
      }
      const s = R.sample({ source: 'toolInput', toolId: hsl.id, u, v, radius: 2 });
      assert.equal(s.count, n, 'patch size at ' + u + ',' + v);
      s.linear.forEach((c, k) => assert.ok(Math.abs(c - acc[k] / n) < 1e-9, 'mean channel ' + k));
    }

    // shown: After = the frame on screen, Before = the original proxy; the Split side defaults to
    // After without a viewer, `side` forces one.
    const frameHex = (data, w, x, y) => C.rgbToHex(data[(y * w + x) * 4] / 255, data[(y * w + x) * 4 + 1] / 255, data[(y * w + x) * 4 + 2] / 255);
    S.setViewMode('after');
    for (const [u, v] of points) {
      const [x, y] = pixelOf(u, v, f.width, f.height);
      const s = R.sample({ source: 'shown', u, v, radius: 0 });
      assert.equal(s.hex, frameHex(f.imageData.data, f.width, x, y), 'After at ' + u + ',' + v);
      assert.equal(s.side, 'after');
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(s.display[k] - f.imageData.data[(y * f.width + x) * 4 + k] / 255) < 1e-6);
      const [bx, by] = pixelOf(u, v, P.width, P.height);
      assert.equal(R.sample({ source: 'shown', u, v, radius: 0, side: 'before' }).hex, frameHex(P.rgba, P.width, bx, by), 'Before (forced) at ' + u + ',' + v);
    }
    S.setViewMode('before');
    let s0 = R.sample({ u: 0.5, v: 0.5, radius: 0 });
    assert.equal(s0.side, 'before', 'the default source is what is shown: Before');
    assert.equal(s0.hex, frameHex(P.rgba, P.width, ...pixelOf(0.5, 0.5, P.width, P.height)));
    S.setViewMode('split');
    assert.equal(R.sample({ u: 0.5, v: 0.5 }).side, 'after', 'Split without a viewer: After');
    S.setViewMode('after');

    // A snapshot keeps the frame a drag started on, whatever renders after it.
    const snap = R.snapshot();
    const old = R.sample({ u: 0.3, v: 0.6, radius: 1 });
    S.setParam(exp.id, 'stops', -1.2, { final: true });
    f = await nextFrame('after the edit');
    while (f.interactive) f = await nextFrame('the full preview');
    assert.notEqual(R.sample({ u: 0.3, v: 0.6, radius: 1 }).hex, old.hex, 'the frame changed');
    assert.deepEqual(plain(R.sample({ u: 0.3, v: 0.6, radius: 1, snapshot: snap })), plain(old), 'the snapshot did not');

    // The tool input is rendered once and kept while what it depends on stays the same: the tool's
    // own params (live edits of a pick) don't count, an earlier tool does; releaseSamples drops it.
    const session = R.preview.session, real = session.renderBefore;
    let calls = 0;
    session.renderBefore = function () { calls++; return real.apply(this, arguments); };
    R.releaseSamples();
    R.sample({ source: 'toolInput', toolId: hsl.id, u: 0.4, v: 0.4 });
    R.sample({ source: 'toolInput', toolId: hsl.id, u: 0.6, v: 0.2 });
    assert.equal(calls, 1, 'one render for a whole pick');
    S.setParams(hsl.id, { hue: 30, range: 40 }, { final: false });
    S.setParams(hsl.id, { hue: 35, range: 44 }, { final: true });
    const kept = R.sample({ source: 'toolInput', toolId: hsl.id, u: 0.4, v: 0.4, radius: 0 });
    assert.equal(calls, 1, "the picked tool's own edits keep the memo");
    S.setParam(exp.id, 'stops', 0.9, { final: true });
    const fresh = R.sample({ source: 'toolInput', toolId: hsl.id, u: 0.4, v: 0.4, radius: 0 });
    assert.equal(calls, 2, 'an earlier tool changes the input: rendered again');
    assert.notDeepEqual(plain(fresh.linear), plain(kept.linear));
    session.renderBefore = real;
    const now = R.renderBefore(hsl.id), [px, py] = pixelOf(0.4, 0.4, now.width, now.height);
    assert.deepEqual(Array.from(fresh.linear), at(now, px, py), 'and it is the current input');

    // Nothing to sample: outside the image, an unknown tool.
    for (const [u, v] of [[1, 0.5], [-0.01, 0.5], [0.5, 1], [NaN, 0.2]]) assert.equal(R.sample({ u, v }), null, u + ',' + v);
    assert.equal(R.sample({ source: 'toolInput', toolId: 't_nope', u: 0.5, v: 0.5 }), null);
    assert.equal(R.sample({ source: 'toolInput', u: 0.5, v: 0.5 }), null, 'toolInput needs a tool');
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

// ---------------------------------------------------------------------------
// The controls glue (pure)
// ---------------------------------------------------------------------------
test('controls: the accessories a tool gets come from LS.pick.targetsOf (pickPlan) and the hints say what to click', () => {
  const env = loadBuiltUI();
  try {
    const UI = env.sb.ChimeraFXUI, C = UI.controls, LS = env.sb.ChimeraFX;
    for (const def of LS.listTools()) {
      const list = LS.pick.targetsOf(def), plan = C.pickPlan(def);
      assert.equal(plan.count, list.length, def.type);
      assert.equal(plan.primary ? plan.primary.id : null, list.length ? list[0].id : null, def.type + ': the I key takes the first target');
      for (const s of def.params) if (s.type === 'color' && s.pick !== false) assert.ok(plan.swatches[s.key], def.type + '.' + s.key + ': every colour param gets an eyedropper');
      const placed = Object.keys(plan.swatches).length + Object.keys(plan.hues).length + (plan.neutralize ? 1 : 0) +
        Object.values(plan.wheels).reduce((n, w) => n + (w.neutralize ? 1 : 0) + (w.wheel ? 1 : 0), 0);
      assert.equal(placed, list.length, def.type + ': every target has a place in the panel');
    }
    const plan = (type) => plain(C.pickPlan(LS.getTool(type)));
    let p = plan('warmCool');
    assert.deepEqual(p.neutralize.keys, ['temperature', 'tint'], 'Warm / Cool: the White balance row');
    assert.equal(p.primary.id, 'neutralize');
    assert.deepEqual([Object.keys(p.hues), Object.keys(p.swatches), Object.keys(p.wheels)], [[], [], []]);
    p = plan('threeWay');
    assert.deepEqual(Object.keys(p.wheels), ['shadows', 'midtones', 'highlights']);
    for (const k of ['shadows', 'midtones', 'highlights']) {
      assert.equal(p.wheels[k].neutralize.id, k + ':neutralize');
      assert.equal(p.wheels[k].neutralize.from, 'input', 'neutralize reads the colour arriving at the tool');
      assert.equal(p.wheels[k].wheel.id, k + ':wheel');
    }
    assert.equal(p.primary.id, 'shadows:neutralize');
    assert.equal(p.neutralize, null);
    p = plan('hslRange');
    assert.deepEqual([p.hues.hue.kind, p.hues.hue.spread, p.hues.hue.from], ['hue', 'range', 'input'], 'HSL Range hue: a drag sets hue + range, from the tool input');
    assert.deepEqual([p.hues.hueShift.kind, p.hues.hueShift.base], ['hueOffset', 'hue']);
    assert.equal(p.primary.id, 'hue:hue');
    p = plan('splitTone');
    assert.deepEqual([p.hues.shadowHue.amount, p.hues.highlightHue.amount], ['shadowAmount', 'highlightAmount']);
    p = plan('tealOrange');
    assert.deepEqual([p.hues.warmHue.range, p.hues.coolHue.range], [[0, 90], [150, 250]], 'the hue popover strip is limited to the range');
    assert.deepEqual(Object.keys(plan('tint').swatches), ['color']);
    assert.deepEqual(Object.keys(plan('glow').swatches), ['tint'], 'spatial tools pick colours too');
    p = plan('exposure');
    assert.deepEqual([p.count, p.primary], [0, null], 'a tool without colours gets nothing');

    const t = (type, id) => LS.pick.targetsOf(LS.getTool(type)).find((x) => x.id === id);
    assert.equal(C.pickInstruction(t('warmCool', 'neutralize')), 'Click something that should be white or gray');
    assert.equal(C.pickInstruction(t('threeWay', 'midtones:neutralize')), 'Click something that should be neutral gray');
    assert.equal(C.pickInstruction(t('hslRange', 'hue:hue')), 'Click or drag across the colors to select');
    assert.equal(C.pickInstruction(t('splitTone', 'shadowHue:hue')), 'Click a color in the image');
    assert.equal(C.pickInstruction(t('threeWay', 'shadows:wheel')), 'Click a color to tint toward');
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('controls: a pick is one S.setParams through LS.pick.resolvePick; greys and clamps say so; drags coalesce and cancel restores', () => {
  const env = loadBuiltUI();
  try {
    const UI = env.sb.ChimeraFXUI, C = UI.controls, S = UI.state, LS = env.sb.ChimeraFX;
    let steps = 0;
    S.on('history', () => { steps++; });
    const params = (id) => plain(S.getTool(id).params);
    S.init(null);

    // Split Tone: a colour sets the hue and the amount (its saturation): one undo step.
    const st = S.addTool('splitTone', 'post');
    const def = LS.getTool('splitTone'), p0 = params(st.id);
    const expect = plain(LS.pick.resolvePick(def, 'shadowHue:hue', '#33cc99', S.getTool(st.id).params).patch);
    let h0 = steps;
    let r = plain(C.applyPick(st.id, 'shadowHue:hue', '#33cc99', { final: true }));
    assert.deepEqual([r.ok, r.message], [true, null]);
    assert.deepEqual(r.patch, expect, 'the patch is what LS.pick.resolvePick makes of it');
    assert.equal(params(st.id).shadowHue, 160);
    assert.equal(params(st.id).shadowAmount, 0.75);
    assert.equal(steps - h0, 1, 'one undo step');
    assert.equal(S.historyInfo().undoLabel, 'Split Tone: Shadow Hue, Shadow Amount');
    S.undo();
    assert.deepEqual(params(st.id), p0, 'undo puts it back');
    S.redo();

    // A renderer sample works the same; a grey gives nothing (and no undo step).
    const lin = [0.05, 0.2, 0.6];
    const smp = { linear: lin, display: lin.map(LS.color.toDisplay), hex: '#000000' };
    r = plain(C.applyPick(st.id, 'highlightHue:hue', smp, { final: true }));
    assert.ok(r.ok && params(st.id).highlightHue === Math.round(LS.pick.hueOf(smp)), 'a renderer sample: its own display colour');
    h0 = steps;
    const before = params(st.id);
    r = plain(C.applyPick(st.id, 'shadowHue:hue', '#808080', { final: true }));
    assert.deepEqual([r.ok, r.message], [false, 'Pick a more colorful spot']);
    assert.deepEqual(params(st.id), before);
    assert.equal(steps, h0, 'nothing applied, nothing to undo');
    assert.equal(plain(C.applyPick(st.id, 'shadowHue:hue', '#808080', { final: false })).message, null, 'no message while dragging');
    assert.equal(C.applyPick(st.id, 'nope:hue', '#ff0000').ok, false, 'an unknown target');

    // Teal & Orange: hues are clamped into their range, and the note says so.
    const to = S.addTool('tealOrange', 'post');
    r = plain(C.applyPick(to.id, 'coolHue:hue', '#ff0000', { final: true }));
    assert.deepEqual([r.ok, params(to.id).coolHue, r.message], [true, 250, 'Hue clamped to 150°–250°']);

    // Warm / Cool: white balance from a warm grey arriving at the tool.
    const wc = S.addTool('warmCool', 'subject');
    const warm = [0.3, 0.22, 0.15];
    r = plain(C.applyPick(wc.id, null, { linear: warm, display: warm.map(LS.color.toDisplay), hex: '#000000' }, { final: true }));
    assert.ok(r.ok && params(wc.id).temperature < 0, 'cooler to remove a warm cast');
    const wdef = LS.getTool('warmCool'), out = warm.slice();
    wdef.color(LS.params.normalize(wdef, params(wc.id)), Object.create(LS.makeContext(1000, 1000)))(out);
    assert.ok(LS.pick.chroma(out) < 2e-3, 'the picked grey comes out neutral');
    h0 = steps;
    r = plain(C.applyPick(wc.id, null, { linear: warm, display: warm.map(LS.color.toDisplay), hex: '#000000' }, { final: true }));
    assert.deepEqual([r.ok, r.changed, r.message, steps - h0], [true, false, 'Already neutral', 0], 'picking the same grey again changes nothing');

    // HSL Range: a drag's live edits and its final one make one undo step (always the same keys).
    const hs = S.addTool('hslRange', 'post');
    const hp0 = params(hs.id);
    const reds = ['#e0402a', '#d82f45', '#e65a2c', '#cc2d3c'];
    const drag = C.pickHandlers(hs.id, 'hue:hue');
    h0 = steps;
    drag.onSample(reds.slice(0, 1), { final: false });
    drag.onSample(reds.slice(0, 2), { final: false });
    drag.onSample(reds.slice(0, 3), { final: false });
    drag.onSample(reds, { final: true });
    const want = plain(LS.pick.resolvePick(LS.getTool('hslRange'), 'hue:hue', reds, hp0).patch);
    assert.equal(params(hs.id).hue, want.hue);
    assert.equal(params(hs.id).range, want.range, 'a drag sets the range from the spread');
    assert.equal(steps - h0, 1, 'the whole drag is one undo step');
    S.undo();
    assert.deepEqual(params(hs.id), hp0);
    // A drag cancelled half-way puts the params back.
    const drag2 = C.pickHandlers(hs.id, 'hue:hue');
    drag2.onSample(['#2a6be0', '#3a7bf0'], { final: false });
    assert.notEqual(params(hs.id).hue, hp0.hue, 'live while dragging');
    drag2.onCancel();
    assert.deepEqual(params(hs.id), hp0, 'cancel restores');

    // Hue popover values -> params: a hue + amount, an offset from its base hue, the 0..360 wrap.
    const hueT = LS.pick.targetsOf(def).find((x) => x.id === 'shadowHue:hue');
    assert.deepEqual(plain(C.huePatch(def, hueT, { hue: 365.4, amount: 0.456 }, {})), { shadowHue: 5, shadowAmount: 0.46 });
    const hd = LS.getTool('hslRange'), offT = LS.pick.targetsOf(hd).find((x) => x.id === 'hueShift:hueOffset');
    assert.deepEqual(plain(C.huePatch(hd, offT, { hue: 100 }, { hue: 200 })), { hueShift: -100 });
    assert.deepEqual(plain(C.huePatch(hd, offT, { hue: 380 }, { hue: 200 })), { hueShift: 180 });
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('controls: what a drag pick says and leaves behind (no "Already neutral" after a drag, a drag ending on a grey keeps its colour, an undo during a drag keeps redo)', () => {
  const env = loadBuiltUI();
  try {
    const UI = env.sb.ChimeraFXUI, C = UI.controls, S = UI.state, LS = env.sb.ChimeraFX;
    const toasts = [];
    UI.dom.toast = (text, opts) => { toasts.push([text, opts && opts.kind]); return { close() {}, update() {} }; };
    let steps = 0;
    S.on('history', () => { steps++; });
    const params = (id) => plain(S.getTool(id).params);
    const said = () => toasts.map((t) => t[0]);
    S.init(null);

    // White balance by dragging over a warm grey: the live edit neutralizes it, so the release
    // (the same colour again) changes nothing more. That is not "Already neutral".
    const warm = [0.3, 0.22, 0.15];
    const warmSample = { linear: warm, display: warm.map(LS.color.toDisplay), hex: '#000000' };
    const wc = S.addTool('warmCool', 'subject');
    const drag = C.pickHandlers(wc.id, null);
    let h0 = steps;
    drag.onSample(warmSample, { final: false });
    assert.ok(params(wc.id).temperature < 0, 'live while dragging');
    drag.onSample(warmSample, { final: true });
    assert.ok(!said().includes('Already neutral'), 'a drag that neutralized the colour does not say it was already neutral');
    assert.equal(steps - h0, 1, 'one undo step');
    assert.equal(C.applyPick(wc.id, null, warmSample, { final: true, force: true }).message, null, 'applyPick: no "Already neutral" when forced (a drag)');
    C.pickHandlers(wc.id, null).onSample(warmSample, { final: true });
    assert.deepEqual(said(), ['Already neutral'], 'a plain click on the same colour still says so');

    // A drag that ends on a grey keeps the colour it showed, quietly; a click on a grey still warns.
    toasts.length = 0;
    const st = S.addTool('splitTone', 'post');
    const dragG = C.pickHandlers(st.id, 'shadowHue:hue');
    h0 = steps;
    dragG.onSample('#33cc99', { final: false });
    const shown = params(st.id);
    assert.equal(shown.shadowHue, 160);
    dragG.onSample('#808080', { final: false });
    dragG.onSample('#808080', { final: true });
    assert.deepEqual(params(st.id), shown, 'the colour the drag showed stays');
    assert.deepEqual(toasts, [], 'no warning after a drag that applied a colour');
    assert.equal(steps - h0, 1, 'one undo step');
    C.pickHandlers(st.id, 'shadowHue:hue').onSample('#808080', { final: true });
    assert.deepEqual(toasts, [['Pick a more colorful spot', 'warn']]);

    // Undo (Cmd+Z) during a drag puts the params back and cancels the pick: the cancel then has
    // nothing to restore, so it writes nothing (no empty undo step, and redo stays available).
    const dragU = C.pickHandlers(st.id, 'highlightHue:hue');
    const pre = params(st.id);
    dragU.onSample('#3366ff', { final: false });
    assert.notEqual(params(st.id).highlightHue, pre.highlightHue, 'live while dragging');
    S.undo();
    assert.deepEqual(params(st.id), pre, 'undo puts it back');
    const h1 = steps;
    dragU.onCancel();
    assert.deepEqual(params(st.id), pre);
    assert.equal(steps, h1, 'no extra undo step');
    assert.ok(S.canRedo(), 'redo is still available');
    // A cancel without an undo still restores (and redo is gone as for any edit).
    const dragC = C.pickHandlers(st.id, 'highlightHue:hue');
    dragC.onSample('#ff3366', { final: false });
    dragC.onCancel();
    assert.deepEqual(params(st.id), pre, 'cancel restores');
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

// ---------------------------------------------------------------------------
// Recent colours
// ---------------------------------------------------------------------------
function storageStub(initial, opts) {
  const store = new Map(Object.entries(initial || {}));
  const calls = [];
  return {
    calls, store,
    get(key) { calls.push(['get', key]); return opts && opts.fail ? Promise.reject(new Error('no answer')) : Promise.resolve(store.has(key) ? store.get(key) : null); },
    set(key, value) { calls.push(['set', key, JSON.parse(JSON.stringify(value))]); store.set(key, value); return Promise.resolve(true); }
  };
}

test('recent colours: newest first, once each, at most 12, kept in UI.host.storage under chimerafx.recentColors, loaded on first use', async () => {
  const KEY = 'chimerafx.recentColors';
  let env = loadBuiltUI();
  try {
    const UI = env.sb.ChimeraFXUI, RC = UI.widgets.recentColors;
    const st = storageStub({ [KEY]: ['#111111', '#22AA22', 'junk', '#111111', 42] });
    UI.host.storage = st;
    assert.deepEqual(st.calls, [], 'nothing is read at load');
    assert.deepEqual(plain(RC.list()), []);
    assert.deepEqual(plain(await RC.load()), ['#111111', '#22aa22'], 'stored values are cleaned (hex, lower case, once each)');
    assert.deepEqual(st.calls, [['get', KEY]]);
    await RC.load();
    assert.equal(st.calls.length, 1, 'loaded once');
    assert.deepEqual(plain(RC.push('#ABCDEF')), ['#abcdef', '#111111', '#22aa22']);
    assert.deepEqual(st.calls[1], ['set', KEY, ['#abcdef', '#111111', '#22aa22']]);
    assert.deepEqual(plain(RC.push('#111111')), ['#111111', '#abcdef', '#22aa22'], 'a colour used again moves to the front');
    const n = st.calls.length;
    RC.push('#111111');
    RC.push('not a colour');
    assert.equal(st.calls.length, n, 'no change, no write');
    for (let i = 0; i < 15; i++) RC.push('#0000' + (16 + i).toString(16));
    const list = plain(RC.list());
    assert.equal(list.length, 12, 'at most 12');
    assert.equal(list[0], '#00001e', 'newest first');
    assert.deepEqual(st.store.get(KEY), RC.list(), 'what is stored is the list');
  } finally { env.dispose(); }

  // A colour committed before the list was read joins what is stored (and is saved).
  env = loadBuiltUI();
  try {
    const UI = env.sb.ChimeraFXUI, RC = UI.widgets.recentColors;
    const st = storageStub({ [KEY]: ['#123456'] });
    UI.host.storage = st;
    RC.push('#00ff00');
    await tick(5);
    assert.deepEqual(plain(RC.list()), ['#00ff00', '#123456']);
    assert.deepEqual(st.calls, [['get', KEY], ['set', KEY, ['#00ff00', '#123456']]]);
  } finally { env.dispose(); }

  // When the stored list can't be read (Photoshop's storage did not answer), it is never overwritten.
  env = loadBuiltUI();
  try {
    const UI = env.sb.ChimeraFXUI, RC = UI.widgets.recentColors;
    const st = storageStub({}, { fail: true });
    UI.host.storage = st;
    await RC.load();
    RC.push('#ff0000');
    await tick(5);
    assert.deepEqual(plain(RC.list()), ['#ff0000'], 'kept for this session');
    assert.ok(!st.calls.some((c) => c[0] === 'set'), 'nothing written');
  } finally { env.dispose(); }
});

// ---------------------------------------------------------------------------
// The I shortcut
// ---------------------------------------------------------------------------
test("keyboard: I asks for the selected tool's primary pick ('pickRequest'); not while typing, with modifiers, on repeat, or for a tool without colours", () => {
  const env = loadBuiltUI();
  try {
    const UI = env.sb.ChimeraFXUI, S = UI.state;
    env.state.loading = false;
    env.state.doc = { body: { tagName: 'BODY' } }; // D.isTyping compares with document.body
    S.init(null);
    S.installKeyboard();
    const keydown = env.listeners.document.filter((l) => l.type === 'keydown').map((l) => l.fn);
    assert.equal(keydown.length, 1, 'UI.state installed one keydown listener');
    const asked = [];
    S.on('pickRequest', (e) => asked.push(e.toolId));
    const div = { tagName: 'DIV' };
    function press(key, extra) {
      let prevented = false;
      keydown[0](Object.assign({ key, code: 'Key' + key.toUpperCase(), target: div, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false,
        defaultPrevented: false, preventDefault() { prevented = true; } }, extra || {}));
      return prevented;
    }
    assert.equal(press('i'), false, 'no tool selected');
    assert.deepEqual(asked, []);
    const st = S.addTool('splitTone', 'post');
    assert.equal(press('i'), true);
    assert.equal(press('I', { shiftKey: true }), true);
    assert.deepEqual(asked, [st.id, st.id], 'the selected tool, both cases');
    asked.length = 0;
    press('i', { target: { tagName: 'INPUT', type: 'text' } });
    press('i', { target: { tagName: 'TEXTAREA' } });
    press('i', { metaKey: true });
    press('i', { ctrlKey: true });
    press('i', { altKey: true });
    press('i', { repeat: true });
    press('i', { defaultPrevented: true });
    assert.deepEqual(asked, [], 'ignored while typing, with modifiers, on repeat, when already handled');
    press('i', { target: { tagName: 'INPUT', type: 'range' } });
    assert.deepEqual(asked, [st.id], 'a range input is not typing');
    asked.length = 0;
    S.addTool('exposure', 'subject');
    assert.equal(press('i'), false, 'a tool without colour targets');
    assert.deepEqual(asked, []);
  } finally { env.dispose(); }
});

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------
test('styles: the Eyedropper section follows the viewer; the popover recipe and the dropper live in the gx CSS', () => {
  const css = read(join(UI_DIR, 'styles.css'));
  const banners = [...css.matchAll(/^\/\* ===== (.+?) ===== \*\/$/gm)].map((m) => m[1]);
  const i = banners.indexOf('Eyedropper');
  assert.ok(i > 0, 'styles.css has an "Eyedropper" section');
  assert.equal(banners[i - 1], 'Viewer', 'right after the viewer section');
  const section = css.slice(css.indexOf('/* ===== Eyedropper ===== */'), css.indexOf('/* ===== ' + banners[i + 1] + ' ===== */'));
  for (const sel of ['.eyedrop-layer', '.eyedrop-ring', '.eyedrop-hint', '.eyedrop-esc', '.ctl-pick']) assert.ok(section.includes(sel), 'Eyedropper section styles ' + sel);
  // In Photoshop, Esc may close the whole Studio window, so the pick hint offers the right-click there.
  const viewer = read(join(UI_DIR, 'src', '40-viewer.js'));
  assert.match(viewer, /'eyedrop-esc' \}, UI\.host && UI\.host\.kind === 'photoshop' \? 'Right-click to cancel' : 'Esc to cancel'\)/, 'the hint names the right-click in Photoshop');
  assert.match(viewer, /listen\(d\.layer, 'contextmenu', function \(e\) \{ e\.preventDefault\(\); endEyedropper\(d, true\); \}\)/, 'and a right-click on the image does cancel');
  assert.match(section, /\.eyedrop-layer\s*\{[^}]*cursor:\s*crosshair/, 'a crosshair over the image');
  assert.ok(!/:has\(|color-mix\(/.test(section.replace(/\/\*[\s\S]*?\*\//g, '')));
  const wcss = read(join(UI_DIR, 'widgets.css'));
  for (const sel of ['.gx-pop .gx-swatches', '.gx-pop .gx-swatch.is-on', '.gx-pop .gx-swatch:focus-visible', '.gx-pop .gx-pop-label', '.gx-pop .gx-pop-fields',
    '.gx-pop.is-dropping', '.gx-w .gx-dropper.is-active', '.gx-w .gx-chipbtn', '.gx-slider.gx-has-acc', '.gx-w .gx-wheel-actions']) {
    assert.ok(wcss.includes(sel + ' ') || wcss.includes(sel + ','), 'ui/widgets.css has ' + sel);
  }
  assert.match(wcss, /\.gx-pop \{[^}]*max-height: calc\(100vh - 16px\)[^}]*overflow-y: auto/, 'the popover scrolls on short screens');
  // The popover while its eyedropper runs (.is-dropping): see the K7 test below.
  // The hint keeps its title at every width (the label and the title truncate instead).
  assert.ok(!/@media[^{]*\{\s*\.eyedrop-title \{ display: none/.test(section), 'the title is not hidden on narrow windows');
});

test('styles: the hue chip and its eyedropper meet the 24 px target spacing (WCAG 2.5.8); LUT pills are 24 px tall', () => {
  const wcss = read(join(UI_DIR, 'widgets.css')), css = read(join(UI_DIR, 'styles.css'));
  const px = (text, sel, prop) => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rule = new RegExp('(?:^|\\n)' + esc + '\\s*\\{([^}]*)\\}').exec(text);
    assert.ok(rule, sel + ' is styled');
    const m = new RegExp('(?:^|;)\\s*' + prop + ':\\s*([\\d.]+)px').exec(rule[1]);
    assert.ok(m, sel + ' sets ' + prop + ' in px');
    return +m[1];
  };
  const chip = [px(wcss, '.gx-w .gx-chipbtn', 'width'), px(wcss, '.gx-w .gx-chipbtn', 'height')];
  const drop = [px(wcss, '.gx-w .gx-dropper', 'width'), px(wcss, '.gx-w .gx-dropper', 'height')];
  const gap = px(wcss, '.gx-slider > .gx-acc', 'gap');
  assert.deepEqual(chip, [20, 20], 'the hue chip is 20 × 20');
  // Side by side in the slider's accessory slot: 24 px circles centred on each must not overlap.
  const centres = chip[0] / 2 + gap + drop[0] / 2;
  assert.ok(centres >= 24, 'chip and eyedropper centres are ' + centres + ' px apart (needs 24)');
  assert.equal(px(css, '.lut-pill', 'height'), 24, 'LUT pills are 24 px tall');
});

test('styles: meta text in the library, Controls, LUT browser and colour popover reads at 4.5:1 or more (pewter, not lead)', () => {
  const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lum = (rgb) => rgb.map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); })
    .reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const over = (rgb, a, bg) => rgb.map((c, i) => Math.round(c * a + bg[i] * (1 - a)));
  function sheet(file) {
    const text = read(join(UI_DIR, file)).replace(/\/\*[\s\S]*?\*\//g, '');
    const vars = {};
    for (const m of text.matchAll(/(--[\w-]+):\s*([^;]+);/g)) if (!(m[1] in vars)) vars[m[1]] = m[2].trim();
    const resolve = (v) => { for (let i = 0; i < 6 && /^var\(/.test(v); i++) v = vars[/^var\((--[\w-]+)\)/.exec(v)[1]]; return v; };
    return {
      color(sel) {
        const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const m = new RegExp('(?:^|\\n|\\}\\s*)' + esc + '\\s*\\{([^}]*)\\}').exec(text);
        assert.ok(m, file + ' styles ' + sel);
        const c = /(?:^|;)\s*color:\s*([^;]+)/.exec(m[1]);
        assert.ok(c, sel + ' sets a color');
        const hex = resolve(c[1].trim());
        assert.match(hex, /^#[0-9a-f]{6}$/i, sel + ': ' + c[1] + ' resolves to a colour');
        return hexRgb(hex);
      }
    };
  }
  const css = sheet('styles.css'), wcss = sheet('widgets.css');
  const graphite = hexRgb('#1b1e21'), orange = hexRgb('#ff964f'), white = [255, 255, 255];
  const cases = [
    [css, '.lib-count', { graphite }],
    [css, '.lib-group-count', { graphite, 'head hover': over(white, 0.03, graphite) }],
    [css, '.lib-desc', { graphite, 'row hover': over(white, 0.03, graphite), 'row pressed': over(orange, 0.08, graphite) }],
    [css, '.lib-subhead', { graphite }],
    [css, '.ctl-note', { graphite }],
    [css, '.lut-meta', { 'tile top': hexRgb('#23272b'), 'tile bottom': hexRgb('#1f2226') }],
    [css, '.lut-tile.is-on .lut-meta', { 'current tile': over(orange, 0.07, hexRgb('#262a2f')) }],
    [wcss, '.gx-pop .gx-pop-label', { popover: hexRgb('#262a2f') }],
    [wcss, '.gx-curve-hint', { panel: graphite }]
  ];
  for (const [s, sel, surfaces] of cases) {
    const fg = s.color(sel);
    for (const [name, bg] of Object.entries(surfaces)) {
      const r = ratio(fg, bg);
      assert.ok(r >= 4.5, sel + ' on ' + name + ': ' + r.toFixed(2) + ':1 (needs 4.5)');
    }
  }
});

// ---------------------------------------------------------------------------
// In a fake DOM (tests/_fake-dom.mjs)
// ---------------------------------------------------------------------------
/** The engine, 00-dom.js and 50-widgets.js (the dev gallery's set) in a fake DOM, with a viewer whose eyedropper the test drives. */
function widgetsInFakeDom() {
  const env = domSandbox(ROOT);
  env.run(join(ROOT, 'dist', 'chimerafx-engine.js'));
  for (const f of ['00-dom.js', '50-widgets.js']) env.run(join(UI_DIR, 'src', f));
  const UI = env.sb.ChimeraFXUI;
  const picks = { started: 0, cancelled: 0, session: null };
  UI.viewer = {
    startEyedropper(opts) {
      picks.started++;
      const s = {
        opts, live: true,
        cancel() { if (!s.live) return; s.live = false; picks.cancelled++; if (opts.onCancel) opts.onCancel(); if (opts.onEnd) opts.onEnd(); },
        active() { return s.live; }
      };
      picks.session = s;
      return s;
    },
    eyedropperActive() { return !!(picks.session && picks.session.live); },
    cancelEyedropper() { if (picks.session) picks.session.cancel(); }
  };
  return { env, UI, W: UI.widgets, doc: env.document, picks };
}

test('colour popover (K7): while its eyedropper runs it stays opaque and takes the pointer; a press on it stops the pick and nothing else acts on it', () => {
  // CSS: the popover keeps its pointer events and its opacity while it picks, so a click on it
  // can never land on the control under it; its content is dimmed, the lit eyedropper is not.
  const wcss = read(join(UI_DIR, 'widgets.css'));
  const rules = [...wcss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*\.is-dropping[^{}]*)\{([^}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  assert.ok(rules.length >= 2, 'widgets.css styles .gx-pop.is-dropping');
  for (const r of rules) {
    assert.ok(!/pointer-events:\s*none/.test(r.body), r.sel + ': keeps its pointer events');
    assert.ok(!/opacity:/.test(r.body), r.sel + ': stays opaque (not see-through)');
  }
  assert.ok(rules.some((r) => /filter:\s*saturate\(0\.4\) brightness\(0\.7\)/.test(r.body) && /\.gx-pop-tools > :not\(\.gx-pop-drop\)/.test(r.sel)),
    'the content looks inert; the eyedropper button is left out');

  const { env, W, doc, picks } = widgetsInFakeDom();
  try {
    // The app's own listeners (bubbling to the document) must not see a swallowed press either.
    const reached = [];
    for (const type of ['pointerdown', 'mousedown', 'click']) doc.addEventListener(type, () => reached.push(type));
    const anchor = doc.body.appendChild(doc.createElement('button'));
    W.recentColors.push('#22aa66');
    const inputs = [];
    const pop = W.colorPopover({ anchor, value: '#ff3c14', title: 'Color', eyedropper: {}, onInput: (v, info) => inputs.push([v, info.final]) });
    const $ = (s) => pop.el.querySelector(s);
    const drop = $('.gx-pop-drop');
    assert.ok(drop, 'the popover has its eyedropper (there is a viewer)');
    const startPick = () => {
      env.click(drop);
      assert.ok(pop.el.classList.contains('is-dropping'), 'picking');
      assert.equal(drop.getAttribute('aria-pressed'), 'true');
      reached.length = 0;
    };

    // A press on the saturation/brightness square: the pick stops, the colour stays, the popover
    // is back to normal, and neither the square nor anything else got the press or the click.
    startPick();
    const evs = env.click($('.gx-sv'), { clientX: 40, clientY: 30 });
    assert.deepEqual([picks.started, picks.cancelled], [1, 1], 'the press stopped the pick');
    assert.ok(!pop.el.classList.contains('is-dropping'), 'the popover is back to normal');
    assert.equal(drop.getAttribute('aria-pressed'), 'false');
    assert.ok(evs[0].defaultPrevented && evs[0].propagationStopped, 'the pointerdown is swallowed');
    assert.ok(evs[4].defaultPrevented && evs[4].propagationStopped, 'and the click after it');
    assert.deepEqual(inputs, [], 'the colour did not change');
    assert.equal(pop.getValue(), '#ff3c14');
    assert.deepEqual(reached, [], 'no other handler saw the press');
    assert.ok(pop.isOpen(), 'the popover stays open');

    // A recent colour (a button that applies on click) and the hue strip, during a pick: the same.
    startPick();
    env.click($('.gx-swatch'));
    startPick();
    env.click($('.gx-hue'), { clientX: 50 });
    assert.equal(picks.cancelled, 3);
    assert.deepEqual(inputs, [], 'still nothing applied');
    assert.deepEqual(reached, []);
    // Once the pick has stopped, the popover works as usual again.
    env.click($('.gx-swatch'));
    assert.deepEqual(inputs, [['#22aa66', true]], 'a click on a recent colour applies it');

    // The lit eyedropper still stops the pick with its own click.
    startPick();
    env.click(drop);
    assert.equal(picks.cancelled, 4);
    assert.ok(!pop.el.classList.contains('is-dropping'));
    assert.equal(picks.started, 4, 'that click did not start another pick');
    pop.close(false);
    assert.equal(pop.el.parentNode, null, 'closed');
  } finally { env.dispose(); }
});

test('accessible text: the hue popover\'s Amount strip reads as a percent; the White balance button says what it picks', () => {
  // The hue popover (Split Tone's Shadow Hue + Shadow Amount).
  let { env, W, doc } = widgetsInFakeDom();
  try {
    const anchor = doc.body.appendChild(doc.createElement('button'));
    const inputs = [];
    const pop = W.colorPopover({ anchor, title: 'Shadow Hue', mode: 'hue', value: { hue: 200, amount: 0.3 }, onInput: (v, info) => inputs.push([v.amount, info.final]) });
    const amt = pop.el.querySelector('.gx-amt'), hue = pop.el.querySelector('.gx-hue.is-big');
    assert.deepEqual([amt.getAttribute('role'), amt.getAttribute('aria-label'), amt.getAttribute('aria-valuenow'), amt.getAttribute('aria-valuetext')], ['slider', 'Amount', '30', '30%']);
    assert.equal(hue.getAttribute('aria-valuetext'), '200 degrees');
    amt.dispatchEvent(env.event('keydown', { key: 'ArrowRight' }));
    amt.dispatchEvent(env.event('keyup', { key: 'ArrowRight' }));
    assert.deepEqual(inputs, [[0.31, false], [0.31, true]]);
    assert.equal(amt.getAttribute('aria-valuetext'), '31%', 'it follows the value');
    pop.sync({ hue: 200, amount: 0.75 });
    assert.equal(amt.getAttribute('aria-valuetext'), '75%');
    pop.close(false);
  } finally { env.dispose(); }

  // The White balance row of Warm / Cool, in the real controls panel.
  env = domSandbox(ROOT);
  try {
    env.run(join(BUILDER, 'chimerafx-engine.js'));
    env.run(join(BUILDER, 'chimerafx-ui.js'));
    const UI = env.sb.ChimeraFXUI, S = UI.state;
    doc = env.document;
    UI.dom.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); // D.icon parses markup
    S.init(null);
    UI.controls.init(doc.body.appendChild(doc.createElement('div')));
    S.select(S.addTool('warmCool', 'subject').id);
    const btn = doc.querySelector('.ctl-pick button');
    assert.ok(btn, 'the White balance row is there');
    assert.equal(btn.textContent, 'Pick');
    assert.equal(btn.getAttribute('aria-label'), 'Pick white balance from the image (I)', 'its accessible name says what it picks, and its key');
    assert.equal(btn.title, 'Click something that should be white or gray  (I)');
  } finally { env.dispose(); }
});

test('copy: the Studio\'s strings spell color and gray the US way (the pick messages included)', () => {
  /** The '…' and "…" string literals of a classic script; comments, template literals (the embedded CSS) and regex literals are skipped. */
  function quotedStrings(src) {
    const out = [];
    let i = 0, prev = '';
    while (i < src.length) {
      const c = src[i], d = src[i + 1];
      if (c === '/' && d === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
      if (c === '/' && d === '*') { i = src.indexOf('*/', i + 2) + 2; if (i < 2) break; continue; }
      if (c === '"' || c === "'" || c === '`') {
        let j = i + 1, s = '';
        while (j < src.length && src[j] !== c) { if (src[j] === '\\') { s += src[j + 1]; j += 2; } else s += src[j++]; }
        if (c !== '`') out.push(s);
        i = j + 1;
        prev = c;
        continue;
      }
      if (c === '/' && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
        let j = i + 1, cls = false;
        while (j < src.length && (cls || src[j] !== '/')) { if (src[j] === '\\') j++; else if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; j++; }
        i = j + 1;
        prev = ')';
        continue;
      }
      if (!/\s/.test(c)) prev = c;
      i++;
    }
    return out;
  }
  const files = readdirSync(join(UI_DIR, 'src')).filter((f) => f.endsWith('.js'));
  let count = 0;
  for (const f of files) {
    const strings = quotedStrings(read(join(UI_DIR, 'src', f)));
    count += strings.length;
    for (const s of strings) assert.ok(!/colour|\bgrey/i.test(s), f + ': "' + s + '" (use color / gray, like the rest of the UI)');
  }
  assert.ok(count > 3000, 'the scanner found the strings (' + count + ')');
  const env = loadBuiltUI();
  try {
    const C = env.sb.ChimeraFXUI.controls;
    assert.equal(C.pickInstruction({ kind: 'neutralize', key: null }), 'Click something that should be white or gray');
    assert.equal(C.pickInstruction({ kind: 'neutralize', key: 'midtones' }), 'Click something that should be neutral gray');
  } finally { env.dispose(); }
});
