#!/usr/bin/env node
// Builds everything and packages the Photoshop plugin as dist/ChimeraFX-<version>.ccx
// (a .ccx is a zip of the plugin folder with manifest.json at the root).
//   node scripts/package.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEngine, buildUI, buildPlugin } from './build.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const e = buildEngine(); // also removes stale bundles from before the rename (older .ccx files are kept)
if (e.removed.length) console.log(`removed stale outputs: ${e.removed.join(', ')}`);
buildUI();
const p = buildPlugin();
if (!p) { console.error('photoshop/manifest.json missing'); process.exit(1); }
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const out = join(ROOT, 'dist', `ChimeraFX-${version}.ccx`);
if (existsSync(out)) rmSync(out);
execFileSync('zip', ['-r', '-X', '-q', out, '.', '-x', '*.DS_Store', '-x', '__MACOSX/*'], { cwd: p.outDir, stdio: 'inherit' });
console.log(`packaged ${out} (${(statSync(out).size / 1024).toFixed(0)} KB)`);

// Creative Cloud 6.11 changes "BL" in the path of a double-clicked .ccx to "UI" before
// reading it (a folder like .../TABLE/... arrives as .../TAUIE/...), then fails with
// "Couldn't install plugin, error code -2".
if (out.includes('BL')) {
  console.log('note: Creative Cloud can\'t install a .ccx whose path contains "BL" (error code -2).\n' +
    '      Copy it to a folder without "BL" in its path, such as Downloads, and open it there.');
}
