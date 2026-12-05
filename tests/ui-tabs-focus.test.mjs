// The right panel's Tools / Controls tabs (ui/src/90-app.js setTab): adding a tool from the
// Tools pane (Enter in its search, or Enter / a click on a library row) shows the Controls
// pane and hides the Tools pane. The keyboard focus was inside the pane that goes hidden, so it
// moves to the Controls tab instead of falling back to the page (WCAG 2.4.3), and a keyboard
// user can Tab on into the new tool's controls. The app bundle runs in tests/_fake-dom.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { domSandbox } from './_fake-dom.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');

function studio() {
  const env = domSandbox(ROOT, { width: 1440, height: 900 });
  env.run(join(BUILDER, 'chimerafx-engine.js'));
  env.run(join(BUILDER, 'chimerafx-ui.js'));
  const UI = env.sb.ChimeraFXUI, doc = env.document;
  UI.dom.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); // D.icon parses markup
  UI.state.init(null);
  // The right panel of ui/index.html: the tab bar and its two panes.
  const el = (tag, id, attrs) => {
    const e = doc.createElement(tag);
    e.id = id;
    Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, v));
    doc.body.appendChild(e);
    return e;
  };
  const tabs = { tools: el('button', 'tab-tools', { role: 'tab' }), controls: el('button', 'tab-controls', { role: 'tab' }) };
  const panes = { tools: el('div', 'pane-tools', { role: 'tabpanel' }), controls: el('div', 'pane-controls', { role: 'tabpanel' }) };
  panes.controls.hidden = true;
  UI.app.setTab('tools');
  return { env, UI, doc, tabs, panes };
}

test('tabs: when the Tools pane goes hidden with the focus inside it, the focus moves to the Controls tab', () => {
  const { env, UI, doc, tabs, panes } = studio();
  try {
    // Enter in the Tools search: the field had the focus when the tool was added.
    const search = panes.tools.appendChild(doc.createElement('input'));
    search.focus();
    assert.ok(doc.activeElement === search);
    UI.app.setTab('controls'); // what S.emit('showControls') does after L.addTool
    assert.equal(panes.tools.hidden, true, 'the Tools pane is hidden');
    assert.equal(panes.controls.hidden, false, 'the Controls pane shows');
    assert.ok(doc.activeElement === tabs.controls, 'the focus is on the Controls tab, not left in a hidden pane');
    assert.equal(tabs.controls.tabIndex, 0, 'which is the tab bar\'s stop');

    // A library row (role=button, tabindex 0) activated with Enter: the same.
    UI.app.setTab('tools');
    const row = panes.tools.appendChild(doc.createElement('div'));
    row.setAttribute('tabindex', '0');
    row.focus();
    UI.app.setTab('controls');
    assert.ok(doc.activeElement === tabs.controls, 'a library row: the focus is on the Controls tab');

    // Focus elsewhere (a chip in the chain, say) stays where it is.
    UI.app.setTab('tools');
    const chip = doc.body.appendChild(doc.createElement('button'));
    chip.focus();
    UI.app.setTab('controls');
    assert.ok(doc.activeElement === chip, 'a focus outside the hidden pane is left alone');
    // And the other way round: focus in the Controls pane when it goes hidden lands on the Tools tab.
    const knob = panes.controls.appendChild(doc.createElement('button'));
    knob.focus();
    UI.app.setTab('tools');
    assert.ok(doc.activeElement === tabs.tools, 'the focus is on the Tools tab');
  } finally { env.dispose(); }
});
