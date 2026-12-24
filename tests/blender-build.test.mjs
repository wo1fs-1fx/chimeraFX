// npm run blender (scripts/build-blender.mjs): the add-on folder and its zip, as Blender's
// Install from Disk takes them (docs/BLENDER.md). The manifest gets package.json's version and
// the platform of the cfx-render it bundles; the zip has the manifest at its root, the Studio,
// cfx-render (executable), the engine and its bridge. Needs cfx-render (npm run native:build).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBlender, manifestFor, CLI, ADDON_SRC } from '../scripts/build-blender.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

test('npm run blender: the manifest gets the version and platforms; a manifest without those lines is refused', () => {
  const src = readFileSync(join(ADDON_SRC, 'blender_manifest.toml'), 'utf8');
  const out = manifestFor(src, '9.8.7', ['macos-arm64', 'macos-x64']);
  assert.match(out, /^version = "9\.8\.7"$/m);
  assert.match(out, /^platforms = \["macos-arm64", "macos-x64"\]$/m);
  assert.match(out, /^id = "chimerafx"$/m, 'the extension id never changes (installed copies update in place)');
  assert.throws(() => manifestFor('id = "chimerafx"\n', '1.0.0', ['macos-arm64']), /version or platforms line missing/);
});

test('npm run blender: the add-on folder and zip hold the add-on, the Studio, cfx-render, the engine and its bridge',
  { skip: existsSync(CLI) ? false : 'cfx-render not built (npm run native:build)' }, () => {
    const tmp = mkdtempSync(join(tmpdir(), 'cfx-blender-build-'));
    try {
      const r = buildBlender({ skipBuild: true, outDir: join(tmp, 'blender'), zipPath: join(tmp, 'addon.zip') });
      assert.equal(r.version, VERSION);
      const manifest = readFileSync(join(r.out, 'blender_manifest.toml'), 'utf8');
      assert.match(manifest, new RegExp('^version = "' + VERSION.replace(/\./g, '\\.') + '"$', 'm'));
      for (const f of ['__init__.py', 'node.py', 'bridge.py', 'studio.py', 'ops.py', 'engine.py', 'frames.py', 'paths.py',
        'studio/index.html', 'studio/chimerafx-ui.js', 'studio/chimerafx-engine.js', 'studio/styles.css',
        'bin/cfx-render', 'bin/chimerafx-engine.js', 'bin/bridge.js', 'THIRD_PARTY_NOTICES.md']) {
        assert.ok(existsSync(join(r.out, f)), f);
      }
      // The add-on's own license at the top (the one its manifest names), ChimeraFX's with the programs it starts.
      assert.match(manifest, /^license = \["SPDX:GPL-3\.0-or-later"\]$/m);
      assert.match(readFileSync(join(r.out, 'LICENSE'), 'utf8'), /^\s*GNU GENERAL PUBLIC LICENSE\n\s*Version 3,/);
      for (const f of ['bin/LICENSE', 'studio/LICENSE']) assert.equal(readFileSync(join(r.out, f), 'utf8'), readFileSync(join(ROOT, 'LICENSE'), 'utf8'), f);
      assert.ok(statSync(join(r.out, 'bin', 'cfx-render')).mode & 0o100, 'cfx-render is executable');
      const list = execFileSync('unzip', ['-Z1', r.zip], { encoding: 'utf8' }).split('\n').filter(Boolean);
      assert.ok(list.includes('blender_manifest.toml'), 'the manifest is at the zip root (Blender looks for it there)');
      for (const f of ['bin/cfx-render', 'studio/index.html', 'LICENSE', 'bin/LICENSE', 'studio/LICENSE', 'THIRD_PARTY_NOTICES.md']) assert.ok(list.includes(f), f);
      assert.ok(!list.some((f) => /__pycache__|\.pyc$|\.DS_Store$/.test(f)), 'no caches in the zip');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
