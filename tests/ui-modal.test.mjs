// Dialogs (ui/src/00-dom.js UI.dom.modal, used by prompt and confirm): a press on the scrim
// outside the box cancels the dialog, but not the second click of the double-click that opened
// it. Save look, the look name's pencil, Rename… or Delete… double-clicked used to open the
// dialog and close it again at once (the second press landed on the new scrim). No press on the
// scrim or on the dialog's plain content takes the focus out of it, so Esc, Enter and Tab keep
// working; fields and buttons take presses as usual. The app bundle runs in tests/_fake-dom.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { domSandbox } from './_fake-dom.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('dialogs: the scrim cancels a dialog, but not the second click of the double-click that opened it', async () => {
  const env = domSandbox(ROOT, { width: 1440, height: 900 });
  try {
    env.run(join(BUILDER, 'chimerafx-engine.js'));
    env.run(join(BUILDER, 'chimerafx-ui.js'));
    const D = env.sb.ChimeraFXUI.dom, doc = env.document;
    D.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const press = (el) => el.dispatchEvent(env.event('pointerdown', { button: 0 }));

    let answer = 'open';
    D.prompt({ title: 'Save to My Looks', label: 'Name', value: 'Grade' }).then((v) => { answer = v; });
    const back = doc.querySelector('.modal-back');
    assert.ok(back, 'the dialog is open');
    press(back); // the second press of a double-click, right after the first opened the dialog
    await wait(0);
    assert.equal(answer, 'open', 'a press on the scrim just after the dialog opened leaves it open');
    assert.equal(D.modalOpen(), true);
    press(doc.querySelector('.modal'));
    await wait(0);
    assert.equal(answer, 'open', 'a press inside the box never cancels it');

    await wait(600);
    press(back);
    await wait(0);
    assert.equal(answer, null, 'later, a press on the scrim cancels the dialog');
    assert.equal(D.modalOpen(), false);

    // A dialog that can't be dismissed ignores the scrim at any time.
    let kept = 'open';
    D.modal({ title: 'Busy', dismissable: false, buttons: [{ label: 'OK', value: true, primary: true }] }).promise.then((v) => { kept = v; });
    await wait(600);
    press(doc.querySelectorAll('.modal-back').slice(-1)[0]);
    await wait(0);
    assert.equal(kept, 'open');
  } finally { env.dispose(); }
});

test('dialogs: a press on the scrim never moves the focus to the page: after a double-click Enter, Esc and typing still reach the dialog', async () => {
  // A real double-click's second press comes 0.1-0.5 s after the first, when the dialog has
  // already focused its field. The press was ignored, but its mousedown still moved the focus to
  // the page, so the dialog stayed open with Esc and Enter dead (its keys are heard on the scrim)
  // and typing lost. The same default action undid close()'s focus restore after a cancel.
  const env = domSandbox(ROOT, { width: 1440, height: 900 });
  try {
    env.run(join(BUILDER, 'chimerafx-engine.js'));
    env.run(join(BUILDER, 'chimerafx-ui.js'));
    const D = env.sb.ChimeraFXUI.dom, doc = env.document;
    D.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    // A browser's mouse press: pointerdown, then mousedown, whose default action focuses what was
    // pressed, or the page when that can't take the focus (the scrim).
    const mousePress = (el) => {
      el.dispatchEvent(env.event('pointerdown', { button: 0 }));
      if (el.dispatchEvent(env.event('mousedown', { button: 0 }))) doc.activeElement.blur();
    };
    const opener = doc.body.appendChild(doc.createElement('button')); // Save look
    opener.focus();

    let answer = 'open';
    D.prompt({ title: 'Save to My Looks', label: 'Name', value: 'Grade' }).then((v) => { answer = v; });
    await wait(60); // the dialog focuses its field 20 ms after it opens
    const input = doc.querySelector('.modal input');
    assert.ok(doc.activeElement === input, 'the field has the focus');
    mousePress(doc.querySelector('.modal-back')); // the double-click's second press
    await wait(0);
    assert.equal(answer, 'open', 'the dialog stays open');
    assert.ok(doc.activeElement === input, 'the field keeps the focus');
    doc.activeElement.dispatchEvent(env.event('keydown', { key: 'Escape' }));
    await wait(0);
    assert.equal(answer, null, 'Esc still closes the dialog');
    assert.ok(doc.activeElement === opener, 'the focus is back on the button that opened it');

    // A cancel by the scrim, later than a double-click: the focus goes back to the opener and stays.
    let again = 'open';
    D.prompt({ title: 'Rename', label: 'Name', value: 'Grade' }).then((v) => { again = v; });
    await wait(600);
    mousePress(doc.querySelectorAll('.modal-back').slice(-1)[0]);
    await wait(0);
    assert.equal(again, null, 'the scrim cancels');
    assert.ok(doc.activeElement === opener, 'the focus is on the opener, not the page');
  } finally { env.dispose(); }
});

test('dialogs: a press on the title, the text or a label keeps the focus in the dialog; fields and buttons take presses as usual', async () => {
  // Clicking plain, non-focusable content of a dialog (its title, say) moved the focus to the
  // page: Esc, Enter and Tab (heard on the scrim) then did nothing until a field or a button
  // was clicked. Such a press now keeps the focus where it is; a press on a field still places
  // the caret and selects text, and a button still takes the focus.
  const env = domSandbox(ROOT, { width: 1440, height: 900 });
  try {
    env.run(join(BUILDER, 'chimerafx-engine.js'));
    env.run(join(BUILDER, 'chimerafx-ui.js'));
    const D = env.sb.ChimeraFXUI.dom, doc = env.document;
    D.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    // A browser's mouse press: pointerdown, then mousedown, whose default action focuses the
    // focusable element pressed (or the one around it) and otherwise moves the focus to the page.
    // Returns whether that default action ran.
    const FOCUSABLE = 'input, textarea, select, button, a[href], [tabindex], [contenteditable]';
    const mousePress = (el) => {
      el.dispatchEvent(env.event('pointerdown', { button: 0 }));
      if (!el.dispatchEvent(env.event('mousedown', { button: 0 }))) return false;
      const f = el.closest(FOCUSABLE);
      if (f) f.focus(); else doc.activeElement.blur();
      return true;
    };
    const key = (k) => doc.activeElement.dispatchEvent(env.event('keydown', { key: k }));
    const opener = doc.body.appendChild(doc.createElement('button')); // Save look
    opener.focus();

    let answer = 'open';
    D.prompt({ title: 'Save to My Looks', label: 'Name', value: 'Grade', text: 'Saved looks preview on your image.' }).then((v) => { answer = v; });
    await wait(60); // the dialog focuses its field 20 ms after it opens
    const input = doc.querySelector('.modal input');
    assert.ok(doc.activeElement === input, 'the field has the focus');
    for (const sel of ['.modal-title', '.modal-text', '.modal-label', '.modal-head', '.modal-foot', '.modal']) {
      assert.equal(mousePress(doc.querySelector(sel)), false, sel + ': the press keeps the focus');
      assert.ok(doc.activeElement === input, sel + ': the field still has the focus');
    }
    key('Escape');
    await wait(0);
    assert.equal(answer, null, 'Esc still cancels after a press on the title');
    assert.ok(doc.activeElement === opener, 'and the focus is back on the opener');

    // Enter still submits; a press in the field keeps its default (caret, text selection).
    let named = 'open';
    D.prompt({ title: 'Rename look', label: 'Name', value: 'Grade' }).then((v) => { named = v; });
    await wait(60);
    const field = doc.querySelectorAll('.modal input').slice(-1)[0];
    assert.equal(mousePress(doc.querySelectorAll('.modal-title').slice(-1)[0]), false);
    assert.equal(mousePress(field), true, 'a press in the field is the browser’s (caret, selection)');
    assert.ok(doc.activeElement === field);
    field.value = 'Night Grade';
    assert.equal(mousePress(doc.querySelectorAll('.modal-head').slice(-1)[0]), false);
    key('Enter');
    await wait(0);
    assert.equal(named, 'Night Grade', 'Enter still submits');

    // A confirm: its button keeps the focus through a press on the text; a press on a button is the browser's.
    let ok = 'open';
    D.confirm({ title: 'Delete “Grade”?', text: 'This removes the look from My Looks. It can’t be undone.', okLabel: 'Delete', danger: true }).then((v) => { ok = v; });
    await wait(60);
    const focused = doc.activeElement;
    assert.ok(focused.closest('.modal') && focused.tagName === 'BUTTON', 'a button has the focus');
    assert.equal(mousePress(doc.querySelectorAll('.modal-text').slice(-1)[0]), false);
    assert.ok(doc.activeElement === focused);
    const cancel = doc.querySelectorAll('.modal-foot button').slice(-2)[0];
    assert.equal(mousePress(cancel), true, 'a press on a button takes the focus as usual');
    assert.ok(doc.activeElement === cancel);
    key('Escape');
    await wait(0);
    assert.equal(ok, false, 'Esc cancels the confirm');
  } finally { env.dispose(); }
});
