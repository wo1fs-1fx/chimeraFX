// A preview render that fails names the tool that broke it (ui/src/30-renderer.js findCulprit)
// and the chain marks that tool's chip and pass row (70-chain.js, 72-passes.js). Only tools
// that render can be blamed: the active tools of the effective passes (enabled, opacity > 0),
// bottom pass first, then the active Top tools — never a tool in a hidden or 0% pass.
// The app bundle runs in the fake DOM of tests/_fake-dom.mjs, with a test tool that throws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { domSandbox } from './_fake-dom.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

const tool = (id, type, stage, params, more) => Object.assign({ id, type, stage, enabled: true, params }, more || {});
const pass = (id, name, tools, more) => Object.assign({ id, name, enabled: true, opacity: 1, blend: 'normal', source: 'previous', tools }, more || {});
const look = (passes, top) => ({ format: 'chimerafx.look', version: 2, name: 'Boom test', category: '', notes: '', strength: 1, passes, top: { tools: top || [] } });

test('render errors: blamed on a tool that renders (the visible pass and its chip), never on one in a hidden or 0% pass', async () => {
  const env = domSandbox(ROOT);
  const quiet = console.error;
  try {
    env.run(join(BUILDER, 'chimerafx-engine.js'));
    env.run(join(BUILDER, 'chimerafx-ui.js'));
    const UI = env.sb.ChimeraFXUI, S = UI.state, R = UI.renderer, LS = env.sb.ChimeraFX, doc = env.document;
    UI.dom.icon = () => doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); // D.icon parses markup
    LS.registerTool({
      type: 'boom', name: 'Boom', group: 'Test', stages: ['subject', 'post'], defaultStage: 'post', description: 'Throws above 0.9 (test tool).',
      params: [{ key: 'amount', label: 'Amount', type: 'number', default: 0, min: 0, max: 1 }],
      isIdentity: (p) => !(p.amount > 0),
      spatial: (img, p) => { if (p.amount > 0.9) throw new Error('boom failed'); }
    });
    S.init(null);
    const strip = doc.body.appendChild(doc.createElement('div'));
    UI.chain.init(strip); // the chain strip with the pass panel
    const errors = [];
    S.on('renderError', (e) => errors.push({ toolId: e.toolId, toolName: e.toolName, message: e.message }));
    let frames = 0;
    S.on('frame', () => { frames++; });
    console.error = () => {}; // the renderer logs each failure
    R.setImage({ width: 64, height: 36, data: new Uint8ClampedArray(64 * 36 * 4).fill(128), name: 'grey' });
    for (let i = 0; i < 200 && !frames; i++) await tick(5);
    assert.ok(frames > 0, 'the first frame rendered');
    async function failWith(l, passId) {
      errors.length = 0;
      S.setLook(l, { passId });
      for (let i = 0; i < 300 && !errors.length; i++) await tick(5);
      assert.ok(errors.length, 'the render failed');
      return errors[errors.length - 1];
    }
    const rows = () => strip.querySelectorAll('.pass-row').map((r) => r.querySelector('.pass-name').textContent + (r.classList.contains('is-error') ? ' !' : ''));
    const badChips = () => strip.querySelectorAll('.chip.is-error').map((c) => c.getAttribute('data-id'));

    // A hidden pass at the bottom whose tool also fails on its own, under the visible Base.
    let e = await failWith(look([
      pass('p_hid', 'Second (hidden)', [tool('t_hid', 'boom', 'post', { amount: 1 })], { enabled: false, source: 'original' }),
      pass('p_base', 'Base', [tool('t_ok', 'exposure', 'subject', { stops: 0.3 }), tool('t_vis', 'boom', 'post', { amount: 1 })])
    ]), 'p_base');
    assert.deepEqual([e.toolId, e.toolName, e.message], ['t_vis', 'Boom', 'boom failed'], 'the tool in the visible pass');
    assert.deepEqual(rows(), ['Base !', 'Second (hidden)'], 'the visible pass row is marked, not the hidden one');
    assert.deepEqual(badChips(), ['t_vis'], 'and its chip');

    // A 0% pass, a disabled and an identity (amount 0) tool are skipped too: the Top tool is blamed.
    e = await failWith(look([
      pass('p_zero', 'Faded out', [tool('t_zero', 'boom', 'post', { amount: 1 })], { opacity: 0 }),
      pass('p_main', 'Main', [tool('t_off', 'boom', 'post', { amount: 1 }, { enabled: false }), tool('t_idle', 'boom', 'subject', { amount: 0 }), tool('t_exp', 'exposure', 'subject', { stops: 0.2 })])
    ], [tool('t_top', 'boom', 'top', { amount: 1 })]), 'p_main');
    assert.equal(e.toolId, 't_top', 'the active Top tool, after every pass that renders');
    assert.deepEqual(badChips(), ['t_top'], 'its chip in the Top zone is marked');
    assert.deepEqual(rows().filter((r) => r.endsWith('!')), [], 'no pass row: the culprit is in Top');
  } finally {
    console.error = quiet;
    env.dispose();
  }
});
