// Esc in Photoshop (ui/src/90-app.js A.onEscapeKey / A.onEscape): the Studio runs in a modal
// dialog that Esc closes like Cancel. An Esc nothing in the page used would close it; with
// unapplied changes the Studio asks first ("Close without applying?") and keeps the dialog
// open by preventing the key's default, as an Esc the eyedropper uses does (checked in
// Photoshop 2026). Without changes, in the browser, and for an Esc another handler used, it
// stays out of the way. The app bundle runs in tests/_fake-dom.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { domSandbox } from './_fake-dom.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function studio(kind) {
  const env = domSandbox(ROOT, { width: 1440, height: 900 });
  env.run(join(BUILDER, 'chimerafx-engine.js'));
  env.run(join(BUILDER, 'chimerafx-ui.js'));
  const UI = env.sb.ChimeraFXUI, doc = env.document;
  UI.dom.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); // D.icon parses markup
  UI.state.init(null);
  UI.host.kind = kind;
  const calls = { cancel: 0 };
  UI.host.cancel = () => { calls.cancel++; return Promise.resolve(true); };
  env.sb.addEventListener('keydown', UI.app.onEscapeKey); // as boot() registers it
  UI.app.markCloseBaseline(); // as onInit() does once the starting look is in place
  const esc = (target) => { const ev = env.event('keydown', { key: 'Escape' }); (target || doc.body).dispatchEvent(ev); return ev; };
  const dialog = () => doc.querySelector('.modal');
  const button = (label) => (dialog() ? dialog().querySelectorAll('button') : []).find((b) => b.textContent === label);
  return { env, UI, doc, calls, esc, dialog, button };
}

test('Esc in Photoshop: closes as before without changes; with unapplied changes it asks, and only "Close without applying" closes', async () => {
  const { env, UI, doc, calls, esc, dialog, button } = studio('photoshop');
  try {
    // Nothing changed since the Studio opened: the key keeps its default (the dialog closes like Cancel).
    let ev = esc();
    assert.equal(ev.defaultPrevented, false, 'no changes: Esc closes the Studio as before');
    assert.equal(dialog(), null, 'and nothing is asked');
    assert.equal(UI.app.hasUnappliedChanges(), false);

    // A change: the key's default is prevented (the Studio stays open) and the question shows.
    UI.state.addTool('exposure', undefined, undefined, { stops: 0.5 });
    assert.equal(UI.app.hasUnappliedChanges(), true);
    ev = esc();
    assert.equal(ev.defaultPrevented, true, 'unapplied changes: Esc does not close the Studio');
    assert.ok(dialog(), 'it asks');
    assert.match(doc.querySelector('.modal-title').textContent, /Close without applying\?/);
    await wait(40); // the dialog focuses its first button after 20 ms
    assert.equal(doc.activeElement && doc.activeElement.textContent, 'Keep editing', 'the focus starts on "Keep editing", so Enter keeps editing');
    assert.ok(!dialog().querySelector('[data-primary]'), 'no primary button: closing is never the default');

    // Esc again while it asks goes to the dialog: keep editing, nothing closes.
    ev = esc(doc.activeElement);
    await wait(0);
    assert.equal(ev.defaultPrevented, true);
    assert.equal(calls.cancel, 0, 'Esc in the question keeps editing');
    await wait(200); // the dialog leaves after its fade
    assert.equal(UI.dom.modalOpen(), false);

    // "Keep editing" keeps editing.
    esc();
    button('Keep editing').click();
    await wait(0);
    assert.equal(calls.cancel, 0, '"Keep editing" keeps the Studio open');
    await wait(200);

    // "Close without applying" closes, through the same path as the Cancel button.
    esc();
    button('Close without applying').click();
    await wait(0);
    assert.equal(calls.cancel, 1, '"Close without applying" cancels the session');
    await wait(200);

    // A quick second Esc while the question is still opening doesn't ask twice.
    esc();
    esc();
    assert.equal(doc.querySelectorAll('.modal').length, 1, 'one question at a time');
    button('Keep editing').click();
    await wait(200);

    // Undo back to the look the session started with: nothing to lose, Esc closes as before.
    UI.state.undo();
    assert.equal(UI.app.hasUnappliedChanges(), false);
    ev = esc();
    assert.equal(ev.defaultPrevented, false, 'back where it started: Esc closes the Studio as before');
    assert.equal(dialog(), null);
  } finally { env.dispose(); }
});

test('Esc in Photoshop: an Esc another handler used (a popup, a search, a pick) is left alone, and so is a name change', async () => {
  const { env, UI, doc, calls, esc, dialog } = studio('photoshop');
  try {
    UI.state.addTool('exposure', undefined, undefined, { stops: 0.5 });
    // A popup or a search handles Esc on its own element and prevents its default.
    const field = doc.body.appendChild(doc.createElement('input'));
    field.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.preventDefault(); });
    const ev = esc(field);
    assert.equal(ev.defaultPrevented, true);
    assert.equal(dialog(), null, 'an Esc the page used never asks');
    // The eyedropper stops the key at window capture: nothing else sees it.
    const stop = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); } };
    env.sb.addEventListener('keydown', stop, true);
    esc();
    assert.equal(dialog(), null, 'an Esc a pick used never asks');
    env.sb.removeEventListener('keydown', stop, true);
    assert.equal(calls.cancel, 0);

    // A rename alone renders nothing new: it doesn't count as a change.
    UI.state.undo();
    UI.state.renameLook('Renamed');
    assert.equal(UI.app.hasUnappliedChanges(), false, 'a new name alone is not an unapplied change');
  } finally { env.dispose(); }
});

test('Esc outside Photoshop, and during an Apply', async () => {
  const browser = studio('browser');
  try {
    browser.UI.state.addTool('exposure', undefined, undefined, { stops: 0.5 });
    const ev = browser.esc();
    assert.equal(ev.defaultPrevented, false, 'the browser has no dialog to keep open');
    assert.equal(browser.dialog(), null);
  } finally { browser.env.dispose(); }

  // During an Apply the Studio never closes on Esc (the dialog would close mid-apply).
  const ps = studio('photoshop');
  try {
    ps.UI.host.apply = () => new Promise(() => {}); // the plugin is still rendering
    ps.UI.state.addTool('exposure', undefined, undefined, { stops: 0.5 });
    ps.UI.app.apply();
    const ev = ps.esc();
    assert.equal(ev.defaultPrevented, true, 'Esc during an Apply is held');
    assert.ok(!ps.doc.querySelectorAll('.modal').some((m) => /Close without applying/.test(m.textContent)), 'and asks nothing');
    assert.equal(ps.calls.cancel, 0);
  } finally { ps.env.dispose(); }
});
