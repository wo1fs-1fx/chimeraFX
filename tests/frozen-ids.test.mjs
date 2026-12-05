// Persisted identifiers from GFXr 0.1.x that ChimeraFX must keep reading and writing
// (docs/PHOTOSHOP.md, "Frozen identifiers"). A renamed key or file reads back as "nothing
// saved", and the next write would drop the user's data for good. Most of them are also
// exercised by tests/plugin.test.mjs and tests/ui-static.test.mjs; this file pins the exact
// values in one place, including the ones no behaviour test reaches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

/** The string value of `const|var NAME = '...'` in a source file. */
function constant(src, name) {
  const m = new RegExp('(?:const|var|let)\\s+' + name + "\\s*=\\s*'([^']*)'").exec(src);
  return m ? m[1] : null;
}

/** The key/value pairs of a frozen object literal assigned to `name` (string values only). */
function frozenObject(src, name) {
  const m = new RegExp(name.replace(/\./g, '\\.') + '\\s*=\\s*Object\\.freeze\\(\\{([\\s\\S]*?)\\}\\)').exec(src);
  if (!m) return null;
  const out = {};
  for (const kv of m[1].matchAll(/(\w+)\s*:\s*'([^']*)'/g)) out[kv[1]] = kv[2];
  return out;
}

test('plugin store keys and file names keep their 0.1.0 values', () => {
  const main = read('photoshop/main.js');
  assert.deepEqual(frozenObject(main, 'const KEYS'), {
    pluginSettings: 'gfxr.pluginSettings',
    recentLooks: 'gfxr.recentLooks',
    lastLook: 'gfxr.lastLook'
  });
  const store = read('photoshop/lib/store.js');
  assert.equal(constant(store, 'STORE_FILE'), 'gfxr-store.json');
  assert.equal(constant(store, 'STORE_TMP'), 'gfxr-store.tmp.json');
  assert.equal(constant(store, 'DAMAGED_PREFIX'), 'gfxr-store.damaged-');
});

test('Studio storage keys and the mock plugin prefix keep their 0.1.0 values', () => {
  const host = read('ui/src/10-host.js');
  assert.deepEqual(frozenObject(host, 'H.KEYS'), {
    userLooks: 'gfxr.userLooks',
    settings: 'gfxr.settings',
    session: 'gfxr.session'
  });
  assert.equal(constant(host, 'MOCK_PREFIX'), 'gfxr.mock.');
});

test('the docs list every frozen identifier pinned here', () => {
  const doc = read('docs/PHOTOSHOP.md');
  for (const id of ['app.gfxr.photoshop', 'gfxrPanel', 'gfxr.userLooks', 'gfxr.settings', 'gfxr.session',
    'gfxr.pluginSettings', 'gfxr.recentLooks', 'gfxr.lastLook', 'gfxr-store.json', 'http://ns.gfxr.app/1.0/']) {
    assert.ok(doc.includes(id), 'docs/PHOTOSHOP.md mentions ' + id);
  }
});
