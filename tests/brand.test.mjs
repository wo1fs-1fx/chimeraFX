// The rename from GFXr to ChimeraFX. Nothing in the product (ui/, photoshop/, engine/src,
// scripts, craft) may still say GFXr, except the FROZEN identifiers that hold users' data and
// old documents, and the legacy forms that are still read. Every exception is listed,
// with its reason, in tests/_brand.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ROOT, LEGACY_ALLOWED, stripAllowed, scanFiles } from './_brand.mjs';

const SCANNED = ['ui', 'photoshop', 'engine/src', 'scripts', 'craft'];

test('no GFXr left in ui/, photoshop/, engine/src, scripts/ or craft/ outside the allowlist', () => {
  const files = scanFiles(SCANNED);
  assert.ok(files.length > 30, 'scanned the sources');
  const hits = [];
  for (const file of files) {
    const rel = relative(ROOT, file);
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/gfxr/i.test(stripAllowed(rel, line))) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, [], 'rename these, or (only for a frozen identifier or a legacy form that is still read) list them in tests/_brand.mjs');
});

test('every allowlist entry still matches something (no stale exceptions)', () => {
  const files = scanFiles(SCANNED).map((f) => ({ rel: relative(ROOT, f), text: readFileSync(f, 'utf8') }));
  for (const a of LEGACY_ALLOWED) {
    const used = files.some((f) => a.files.test(f.rel) && new RegExp(a.token.source).test(f.text));
    assert.ok(used, `allowlist entry ${a.token} (${a.why}) matches nothing: remove it`);
  }
});

test('the build leaves no output under the old names (older installers are kept as rollback copies)', () => {
  const dist = join(ROOT, 'dist');
  assert.ok(existsSync(join(dist, 'chimerafx-engine.js')), 'dist/chimerafx-engine.js (run: node scripts/build.mjs)');
  const stale = [];
  for (const [dir, re] of [['', /^gfxr-engine\.js$/], ['builder', /^gfxr-/], ['plugin', /^gfxr-/]]) {
    const p = join(dist, dir);
    if (existsSync(p)) for (const f of readdirSync(p)) if (re.test(f)) stale.push(join('dist', dir, f));
  }
  assert.deepEqual(stale, []);
});
