// "Passes as separate layers" in the Studio (Photoshop only, docs/UI.md "Behaviour"): the toggle
// beside Apply (ui/src/90-app.js), UI.host.passLayers / setPassLayers / passLayersBlocked, what
// Apply sends (cfx:apply options.passLayers), the passes panel's "Baked" tag, and the built-in
// mock plugin of ?host=photoshop. The app bundle runs in tests/_fake-dom.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { domSandbox } from './_fake-dom.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The Studio bundle with the toolbar's toggle and Apply button; opts.photoshop: a plugin bridge, opts.search: the page query. */
function studio(opts = {}) {
  const env = domSandbox(ROOT, { width: 1440, height: 900 });
  const sent = [];
  if (opts.photoshop) env.sb.uxpHost = { postMessage(m) { sent.push(JSON.parse(JSON.stringify(m))); } };
  if (opts.search) env.sb.location.search = opts.search;
  // The mock plugin answers with window.postMessage.
  env.sb.postMessage = (m) => env.sb.setTimeout(() => env.sb.dispatchEvent(env.event('message', { data: JSON.parse(JSON.stringify(m)) })), 0);
  env.run(join(BUILDER, 'chimerafx-engine.js'));
  env.run(join(BUILDER, 'chimerafx-ui.js'));
  const UI = env.sb.ChimeraFXUI, doc = env.document;
  UI.dom.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  UI.state.init(null);
  const btn = doc.createElement('button');
  btn.id = 'btn-pass-layers';
  btn.hidden = true;
  doc.body.appendChild(btn);
  const apply = doc.createElement('button');
  apply.id = 'btn-apply';
  doc.body.appendChild(apply);
  return { env, UI, doc, btn, apply, sent };
}

test('Studio in Photoshop: the "Pass layers" toggle beside Apply turns separate layers on, Apply sends it, and the Baked tag goes', async () => {
  const { env, UI, btn, apply, sent } = studio({ photoshop: true });
  try {
    const H = UI.host, S = UI.state;
    assert.equal(H.kind, 'photoshop');
    // What cfx:init brings: the plugin's settings (the panel option) and the document.
    H.settings = { strengthMode: 'opacity', passLayers: false };
    H.info = { bitDepth: 16 };
    const events = [];
    S.on('applyOptions', (e) => events.push(e));
    assert.equal(UI.app.setPassLayers(false), false);
    assert.equal(btn.hidden, false, 'shown in Photoshop');
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.match(btn.getAttribute('title'), /^Passes as separate layers: off\. Apply renders the whole look as one layer\./);

    // A look whose strength one layer would have to bake (tools in Top below 100%).
    S.addTool('exposure', 'subject', null, { stops: 0.4 });
    S.addTool('letterbox', 'top', null, {});
    S.setStrength(0.6, { final: true });
    assert.equal(UI.passes.strengthBaked(), true, 'one layer: Baked');

    assert.equal(UI.app.setPassLayers(true), true);
    assert.equal(H.passLayers(), true);
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
    assert.ok(btn.classList.contains('is-on'));
    assert.match(btn.getAttribute('title'), /^Passes as separate layers: on\. Apply makes one layer per pass, with its opacity and blend mode; below 100%, Strength is the original on a layer above them, and tools in Top get a layer on top\.$/);
    assert.equal(apply.getAttribute('title'), 'Render the look in Photoshop as one layer per pass, with its opacity and blend mode');
    assert.equal(events.at(-1).passLayers, true, 'the passes panel hears it');
    assert.equal(UI.passes.strengthBaked(), false, 'separate layers: the Original layer carries the strength, nothing is baked');

    UI.app.apply();
    const msg = sent.filter((m) => m.type === 'cfx:apply').pop();
    assert.ok(msg, 'cfx:apply sent');
    assert.deepEqual(msg.options, { strengthMode: 'opacity', passLayers: true });
    assert.equal(msg.look.top.tools[0].type, 'letterbox');
  } finally { env.dispose(); }
});

test('Studio in Photoshop: a 32-bit document can\'t take separate layers: the toggle is dimmed, says why, and Apply sends one layer', () => {
  const { env, UI, btn, doc, sent } = studio({ photoshop: true });
  try {
    const H = UI.host, S = UI.state;
    H.settings = { strengthMode: 'opacity', passLayers: true };
    H.info = { bitDepth: 32 };
    assert.equal(H.passLayers(), false);
    assert.match(H.passLayersBlocked(), /^Passes can’t be separate layers in a 32-bit document: Photoshop blends 32-bit layers in linear light/);
    assert.equal(UI.app.setPassLayers(true), false, 'refused');
    assert.equal(btn.getAttribute('aria-disabled'), 'true');
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(btn.getAttribute('title'), H.passLayersBlocked(), 'the tooltip says why');
    assert.ok(doc.querySelectorAll('.toast').some((t) => /32-bit document/.test(t.textContent)), 'and so does a toast');
    S.addTool('letterbox', 'top', null, {});
    S.setStrength(0.5, { final: true });
    assert.equal(UI.passes.strengthBaked(), true, 'one layer bakes it');
    UI.app.apply();
    assert.deepEqual(sent.filter((m) => m.type === 'cfx:apply').pop().options, { strengthMode: 'opacity', passLayers: false });
  } finally { env.dispose(); }
});

test('Studio in a browser (and Photopea): no separate layers, no toggle', () => {
  const { env, UI, btn } = studio();
  try {
    const H = UI.host;
    assert.equal(H.kind, 'browser');
    H.settings = { passLayers: true }; // the Studio's own settings never switch it on
    assert.equal(H.passLayers(), false);
    assert.equal(UI.app.setPassLayers(true), false);
    assert.equal(btn.hidden, true);
  } finally { env.dispose(); }
});

test('the mock plugin (?host=photoshop) sends passLayers in its settings and answers a separate-layers Apply like the plugin', async () => {
  const { env, UI } = studio({ search: '?host=photoshop' });
  try {
    const H = UI.host, LS = env.sb.ChimeraFX;
    assert.equal(H.kind, 'photoshop');
    const res = await H.init();
    assert.equal(H.isMock, true);
    assert.equal(res.settings.passLayers, false, 'the panel option, off');
    assert.equal(H.passLayers(), false);
    const statuses = [];
    H.onStatus((s) => { if (s.phase === 'host') statuses.push(s); });
    const look = LS.look.create('Mock Stack');
    LS.look.addTool(look, 'exposure', 'subject', { stops: 0.3 });
    const up = LS.look.addPass(look, { name: 'Up', opacity: 0.5, blend: 'screen' });
    LS.look.addTool(look, 'contrast', 'subject', { amount: 0.3 }, null, { passId: up.id });
    LS.look.addTool(look, 'letterbox', 'top', {});
    look.strength = 0.8;
    await H.apply(look, { strengthMode: 'opacity', passLayers: true });
    for (let i = 0; i < 80 && !statuses.some((s) => !s.busy); i++) await wait(50);
    const done = statuses.find((s) => !s.busy);
    assert.ok(done, 'the mock finished');
    assert.equal(done.text, 'Mock host: applied “Mock Stack” as 2 pass layers, the original at 20% above them for the 80% strength and a Top layer. Photoshop closes this window at this point.');
  } finally { env.dispose(); }
});

test('the toolbar has the toggle, Photoshop only, hidden until the plugin\'s settings arrive; the plugin panel has the option', () => {
  const html = readFileSync(join(ROOT, 'ui', 'index.html'), 'utf8');
  const m = /<button[^>]*id="btn-pass-layers"[^>]*>([\s\S]*?)<\/button>/.exec(html);
  assert.ok(m, 'the toggle');
  for (const attr of ['class="btn btn-ghost ps-only"', 'aria-pressed="false"', 'aria-label="Passes as separate layers"', 'hidden']) assert.ok(m[0].includes(attr), attr);
  assert.match(m[1], /data-icon="layers"[\s\S]*<span class="btn-label">Pass layers<\/span>/);
  assert.ok(html.indexOf('id="btn-pass-layers"') < html.indexOf('id="btn-cancel"'), 'before Cancel and Apply');
  const panel = readFileSync(join(ROOT, 'photoshop', 'index.html'), 'utf8');
  assert.match(panel, /<sp-checkbox id="optLayers">Passes as separate layers<\/sp-checkbox>/);
});
