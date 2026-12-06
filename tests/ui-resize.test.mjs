// Sizes the user can drag (0.2.8): the table's chips grow with their rows (UI.chain.chipScale,
// --chip-s, at most 1.5x since 0.2.9, fitted on a hidden copy of the table), and every area's
// edge is a handle (UI.dom.resizer): My Looks and Tools / Controls
// (90-app, --left-w / --right-w), the Passes column (70-chain, --passes-w), the scopes dock
// (90-app, --scopes-h), beside the footer's own. The usual sizes stay the stylesheet's, and the
// user's are kept in the Studio's settings. The UI bundle runs in tests/_fake-dom.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { domSandbox } from './_fake-dom.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const read = (p) => readFileSync(p, 'utf8');

function sandbox() {
  const env = domSandbox(ROOT, { width: 1440, height: 900 });
  env.run(join(BUILDER, 'chimerafx-engine.js'));
  env.run(join(BUILDER, 'chimerafx-ui.js'));
  const UI = env.sb.ChimeraFXUI, doc = env.document;
  UI.dom.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); // D.icon parses markup
  UI.state.init(null);
  return { env, UI, doc };
}

test('chips grow with their rows: 1 at a row\'s 52 px, a 44 px chip filling a taller row less 8 px, at most 1.5', () => {
  const { env, UI } = sandbox();
  try {
    const CH = UI.chain, f = CH.heightFor;
    assert.equal(CH.chipScale(f(1), 1), 1, 'one row at its minimum');
    assert.equal(CH.chipScale(f(3), 3), 1, 'every row at its minimum');
    assert.equal(CH.chipScale(f(3) - 30, 3), 1, 'rows that scroll stay at 1');
    assert.equal(CH.chipScale(f(1) + 22, 1), 1.5, 'a 74 px row: a 66 px chip');
    assert.equal(CH.chipScale(f(1) + 44, 1), 1.5, 'a 96 px row: still a 66 px chip, the most');
    assert.equal(CH.chipScale(f(1) + 400, 1), 1.5, 'never more than one and a half times');
    assert.equal(CH.chipScale(f(2) + 20, 2), 1.227, 'two rows share the spare height: 62 px rows');
    assert.equal(CH.chipScale(f(1) + 10, 1), Math.floor((52 + 10 - 8) / 44 * 1000) / 1000, 'rounded down to 1/1000');
    assert.equal(CH.chipScaleNow(), 1, 'the table starts at 1');
  } finally { env.dispose(); }
});

test('UI.dom.resizer: arrows, Home / End and Enter on a handle; sizes rounded and kept in range', () => {
  const { env, UI, doc } = sandbox();
  try {
    const el = doc.createElement('div');
    doc.body.appendChild(el);
    let size = 300, calls = [];
    const handle = UI.dom.resizer(el, {
      axis: 'x', sign: -1, step: 16,
      get: () => size,
      range: () => ({ min: 280, max: 640 }),
      set: (px, final) => { calls.push([px, final]); size = px === null ? 332 : px; }
    });
    assert.deepEqual(['aria-valuemin', 'aria-valuemax', 'aria-valuenow'].map((a) => el.getAttribute(a)), ['280', '640', '300']);
    const key = (k) => { const ev = env.event('keydown', { key: k }); el.dispatchEvent(ev); return ev; };
    // sign -1 (a right panel's left edge): → moves the edge right, so the panel gets narrower.
    assert.equal(key('ArrowRight').defaultPrevented, true);
    assert.deepEqual(calls.pop(), [284, true]);
    key('ArrowLeft');
    assert.deepEqual(calls.pop(), [300, true]);
    key('ArrowUp');
    assert.deepEqual(calls.pop(), [316, true], 'across the axis, Up grows');
    key('ArrowDown'); key('ArrowDown');
    assert.deepEqual(calls.pop(), [284, true]);
    key('ArrowDown');
    assert.deepEqual(calls.pop(), [280, true], 'kept in range');
    key('End');
    assert.deepEqual(calls.pop(), [640, true]);
    assert.equal(el.getAttribute('aria-valuenow'), '640');
    key('Home');
    assert.deepEqual(calls.pop(), [280, true]);
    key('Enter');
    assert.deepEqual(calls.pop(), [null, true], 'Enter: the usual size');
    assert.equal(el.getAttribute('aria-valuenow'), '332');
    const n = calls.length;
    assert.equal(key('a').defaultPrevented, false, 'other keys pass');
    assert.equal(key('ArrowLeft', true) && calls.length, n + 1);
    el.dispatchEvent(env.event('dblclick', {}));
    assert.deepEqual(calls.pop(), [null, true], 'double-click: the usual size');
    size = 500; handle.sync();
    assert.equal(el.getAttribute('aria-valuenow'), '500', 'sync() after a change elsewhere');
  } finally { env.dispose(); }
});

test('the Passes column: a handle on its right edge sets --passes-w (224–480 px) and says so with \'passesWidth\'', () => {
  const { env, UI, doc } = sandbox();
  try {
    const footer = doc.createElement('footer');
    doc.body.appendChild(footer);
    UI.chain.init(footer);
    const grip = footer.querySelector('.chain-passes > .passes-resize');
    const pw = () => ({ ...UI.chain.passesWidth() }); // out of the sandbox's realm
    assert.ok(grip, 'the handle is in the pass column');
    assert.equal(grip.getAttribute('role'), 'separator');
    assert.equal(grip.getAttribute('aria-orientation'), 'vertical');
    assert.deepEqual(pw(), { width: 280, user: null }, 'the usual width');
    const said = [];
    UI.state.on('passesWidth', (e) => said.push(e.width));
    grip.dispatchEvent(env.event('keydown', { key: 'ArrowRight' }));
    assert.deepEqual(pw(), { width: 296, user: 296 });
    assert.equal(footer.style.getPropertyValue('--passes-w'), '296px');
    grip.dispatchEvent(env.event('keydown', { key: 'End' }));
    assert.equal(UI.chain.passesWidth().width, 480);
    grip.dispatchEvent(env.event('keydown', { key: 'Enter' }));
    assert.deepEqual(pw(), { width: 280, user: null });
    assert.equal(footer.style.getPropertyValue('--passes-w'), '', 'the usual width again: the variable is gone');
    assert.deepEqual(said, [296, 480, null], 'each change is kept (90-app saves settings.passesWidth)');
    // A width given back from the settings is kept in range and says nothing.
    UI.chain.setPassesWidth(9999);
    assert.equal(UI.chain.passesWidth().width, 480);
    UI.chain.setPassesWidth(null);
    assert.equal(said.length, 3);
    // 72-passes re-renders its list only: the handle stays.
    UI.state.addPass();
    assert.ok(footer.querySelector('.chain-passes > .passes-resize'), 'the handle survives a re-render');
  } finally { env.dispose(); }
});

test('the chips\' fit is measured on a hidden copy of the table, kept until something it depends on changes, and redone when the pass column widens', () => {
  const { env, UI, doc } = sandbox();
  try {
    // A stand-in ResizeObserver (the fake DOM has none): 70-chain watches the footer and the pass column.
    const observers = [];
    env.sb.ResizeObserver = class { constructor(cb) { this.cb = cb; this.els = []; observers.push(this); } observe(el) { this.els.push(el); } unobserve() {} disconnect() {} };
    const footer = doc.createElement('footer');
    doc.body.appendChild(footer);
    UI.chain.init(footer);
    const table = footer.querySelector('.chain-table'), scroller = footer.querySelector('.chain-scroll'), passes = footer.querySelector('.chain-passes');
    const ro = observers.find((o) => o.els.includes(footer));
    assert.ok(ro, 'the footer is watched');
    assert.ok(ro.els.includes(passes), 'and the pass column (its "Baked" tag widens it)');
    let clones = 0;
    const cloneNode = table.cloneNode;
    table.cloneNode = function (deep) { clones++; return cloneNode.call(this, deep); };
    const appended = [];
    const appendChild = scroller.appendChild;
    scroller.appendChild = function (el) { appended.push(el.className); return appendChild.call(this, el); };
    scroller._rect = { left: 0, top: 0, width: 1200, height: 300 }; // room for the chips: the copy measures 0 here
    UI.chain.setHeight(400);
    assert.equal(UI.chain.chipScaleNow(), 1.5, 'one pass in a 400 px footer: the most');
    assert.equal(table.style.getPropertyValue('--chip-s'), '1.5');
    assert.equal(clones, 1, 'measured once, on a copy');
    assert.deepEqual(appended, ['chain-table is-probe'], 'the copy goes into the scroller, marked');
    assert.equal(footer.querySelectorAll('.is-probe').length, 0, 'and is gone again');
    UI.chain.render();
    assert.equal(clones, 1, 'a render that changes nothing it depends on keeps the scale');
    UI.state.addTool('exposure', 'subject');
    assert.equal(clones, 2, 'a new chip: measured again');
    passes.classList.add('has-bake');
    passes._rect = { left: 0, top: 0, width: 324, height: 300 };
    ro.cb([]);
    assert.equal(clones, 3, 'the pass column widened without a render: measured again');
    ro.cb([]);
    assert.equal(clones, 3, 'no width changed: nothing to do');
    assert.equal(footer.querySelectorAll('.is-probe').length, 0);
    assert.equal(UI.chain.chipScaleNow(), 1.5);
  } finally { env.dispose(); }
});

test('styles and wiring: scaled table chips, the handles\' CSS, the usual sizes unchanged, settings kept', () => {
  const css = read(join(ROOT, 'ui', 'styles.css'));
  const app = read(join(ROOT, 'ui', 'src', '90-app.js'));
  // The usual sizes are still the stylesheet's.
  assert.match(css, /:root \{[^}]*--left-w: 264px;[^}]*--right-w: 332px;/);
  assert.match(css, /\.chain-passes \{[^}]*width: var\(--passes-w, 280px\);/);
  assert.match(css, /\.scopes-body \.gx-scope \{ height: var\(--scopes-h, 168px\); \}/);
  assert.match(css, /@media \(max-height: 760px\) \{[^@]*?\.scopes-body \.gx-scope \{ height: var\(--scopes-h, 124px\); \}/);
  // Chips in the table scale with --chip-s; Top's (.zone-any) don't.
  for (const [sel, prop, px] of [['.chain-table .chip', 'flex-basis', 168], ['.chain-table .chip', 'min-width', 118], ['.chain-table .chip', 'height', 44],
    ['.chain-table .chip-name', 'font-size', 12.5], ['.chain-table .chip-sum', 'font-size', 11], ['.chain-table .chip-btn', 'width', 18], ['.chain-table .zone-add', 'width', 20]]) {
    const rule = new RegExp(sel.replace(/\./g, '\\.') + ' \\{[^}]*' + prop + ': calc\\(' + px + 'px \\* var\\(--chip-s, 1\\)\\)').exec(css);
    assert.ok(rule, `${sel} ${prop} scales from ${px} px`);
  }
  assert.match(css, /@media \(max-width: 1279px\) \{[^@]*?\.chain-table \.chip \{ flex-basis: calc\(156px \* var\(--chip-s, 1\)\); min-width: calc\(112px \* var\(--chip-s, 1\)\); \}/);
  assert.doesNotMatch(css, /\.zone-any[^{]*\{[^}]*--chip-s/, 'Top keeps its chips\' size');
  // The scroller is a stacking context: WebKit composites the table and its sticky heads as one layer.
  assert.match(css, /\.chain-scroll \{[^}]*overflow: auto;[^}]*isolation: isolate;/);
  // The hidden copy the chips' fit is measured on: every column at its narrowest, nothing shown.
  assert.match(css, /\.chain-table\.is-probe \{[^}]*position: absolute;[^}]*visibility: hidden;[^}]*width: min-content;[^}]*min-width: 0;/);
  assert.match(css, /\.chain-table\.is-probe \.chain-headband, \.chain-table\.is-probe \.col-head, \.chain-table\.is-probe \.zone-arrow \{ position: static; \}/);
  assert.match(css, /\.chain-table\.is-probe \.chain-passes > \*, \.chain-table\.is-probe \.chip > \* \{ display: none; \}/);
  // The handles.
  assert.match(css, /\.panel-resize \{[^}]*position: absolute;[^}]*cursor: col-resize;/);
  assert.match(css, /\.panel-resize-left \{ left: calc\(var\(--left-w\) - 3px\); \}/);
  assert.match(css, /\.panel-resize-right \{ right: calc\(var\(--right-w\) - 3px\); \}/);
  assert.match(css, /\.app\.left-collapsed \.panel-resize-left, \.app\.right-collapsed \.panel-resize-right \{ display: none; \}/);
  assert.match(css, /\.app\.is-resizing-panels \.workspace \{ transition: none; \}/);
  assert.match(css, /\.scopes-resize \{[^}]*cursor: row-resize;/);
  // 90-app keeps the widths and heights with the Studio's settings and gives them back.
  for (const key of ['leftWidth', 'rightWidth', 'passesWidth', 'scopesHeight']) assert.ok(app.includes(key), `settings.${key}`);
  assert.match(app, /S\.on\('passesWidth', function \(e\) \{ saveSettings\(\{ passesWidth: /);
  assert.equal((app.match(/applyPanelSettings\(\);/g) || []).length, 2, 'once the settings are read: browser and Photoshop');
  assert.match(app, /var MIN_VIEWER_W = 360;/);
});
