#!/usr/bin/env node
/*
 * ChimeraFX for Blender: builds the add-on (a Blender extension) into dist/blender/chimerafx/
 * and zips it as dist/ChimeraFX-Blender-<version>.zip, ready for Blender's Install from Disk
 * (or drop the zip onto a Blender window). docs/BLENDER.md.
 *
 *   dist/blender/chimerafx/
 *     blender_manifest.toml       the version comes from package.json
 *     __init__.py, *.py            the add-on (blender/chimerafx/)
 *     LICENSE                      the add-on's own: GPL 3.0 or later (blender/LICENSE)
 *     studio/                      ChimeraFX Studio (dist/builder), with ChimeraFX's MIT License
 *     bin/cfx-render               the native renderer (npm run native:build)
 *     bin/chimerafx-engine.js      the engine cfx-render runs
 *     bin/bridge.js                cfx-render's bridge to it (native/core/bridge.js)
 *     bin/LICENSE                  ChimeraFX's MIT License, for the three
 *     THIRD_PARTY_NOTICES.md
 *
 *   node scripts/build-blender.mjs [--skip-build]
 *
 * buildBlender({ outDir, zipPath }) writes elsewhere (the tests use a temporary folder).
 *
 * cfx-render is macOS-only (JavaScriptCore) and built for this Mac's processor, so the zip
 * declares macos-arm64 or macos-x64 to match.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEngine, buildUI, isMainModule } from './build.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
export const ADDON_SRC = join(ROOT, 'blender', 'chimerafx');
export const CLI = join(ROOT, 'native', 'build', 'cfx-render');

function version() {
  return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version || '0.0.0';
}

/** macos-arm64 or macos-x64, from the cfx-render binary itself. */
export function cliPlatform(cli = CLI) {
  const out = execFileSync('file', ['-b', cli], { encoding: 'utf8' });
  if (/arm64/.test(out) && /x86_64/.test(out)) return ['macos-arm64', 'macos-x64'];
  if (/arm64/.test(out)) return ['macos-arm64'];
  if (/x86_64/.test(out)) return ['macos-x64'];
  throw new Error('cfx-render is not a macOS program (' + out.trim() + ')');
}

/** The manifest with this build's version and platforms. */
export function manifestFor(text, ver, platforms) {
  if (!/^version = ".*"$/m.test(text) || !/^platforms = \[.*\]$/m.test(text)) throw new Error('blender_manifest.toml: version or platforms line missing');
  return text
    .replace(/^version = ".*"$/m, 'version = "' + ver + '"')
    .replace(/^platforms = \[.*\]$/m, 'platforms = [' + platforms.map((p) => '"' + p + '"').join(', ') + ']');
}

export function buildBlender({ skipBuild = false, outDir = join(DIST, 'blender'), zipPath } = {}) {
  if (!skipBuild) {
    buildEngine();
    buildUI();
  }
  if (!existsSync(CLI)) {
    throw new Error('native/build/cfx-render is missing: run npm run native:build first (needs Apple\'s Command Line Tools and CMake)');
  }
  for (const f of [join(DIST, 'builder', 'index.html'), join(DIST, 'chimerafx-engine.js')]) {
    if (!existsSync(f)) throw new Error(f + ' is missing: run npm run build first');
  }
  const ver = version();
  const outRoot = outDir;
  const out = join(outRoot, 'chimerafx');
  rmSync(outRoot, { recursive: true, force: true });
  cpSync(ADDON_SRC, out, { recursive: true, filter: (src) => !/(__pycache__|\.pyc$|\.DS_Store$)/.test(src) });
  const manifest = join(out, 'blender_manifest.toml');
  writeFileSync(manifest, manifestFor(readFileSync(manifest, 'utf8'), ver, cliPlatform()));
  cpSync(join(DIST, 'builder'), join(out, 'studio'), { recursive: true });
  mkdirSync(join(out, 'bin'), { recursive: true });
  copyFileSync(CLI, join(out, 'bin', 'cfx-render'));
  chmodSync(join(out, 'bin', 'cfx-render'), 0o755);
  copyFileSync(join(DIST, 'chimerafx-engine.js'), join(out, 'bin', 'chimerafx-engine.js'));
  copyFileSync(join(ROOT, 'native', 'core', 'bridge.js'), join(out, 'bin', 'bridge.js'));
  copyFileSync(join(ROOT, 'LICENSE'), join(out, 'bin', 'LICENSE'));
  copyFileSync(join(ROOT, 'blender', 'LICENSE'), join(out, 'LICENSE'));
  copyFileSync(join(ROOT, 'THIRD_PARTY_NOTICES.md'), join(out, 'THIRD_PARTY_NOTICES.md'));
  const zip = zipPath || join(DIST, 'ChimeraFX-Blender-' + ver + '.zip');
  rmSync(zip, { force: true });
  execFileSync('zip', ['-r', '-X', '-q', zip, '.', '-x', '*.DS_Store', '-x', '__MACOSX/*', '-x', '*/__pycache__/*'], { cwd: out, stdio: 'inherit' });
  return { out, zip, version: ver, bytes: statSync(zip).size };
}

if (isMainModule(import.meta.url)) {
  try {
    const r = buildBlender({ skipBuild: process.argv.includes('--skip-build') });
    console.log('blender: ' + r.out);
    console.log('packaged ' + r.zip + ' (' + (r.bytes / 1024).toFixed(0) + ' KB): in Blender, Edit › Preferences › Get Extensions › ⌄ › Install from Disk…, or drop it onto Blender');
  } catch (e) {
    console.error('build-blender: ' + e.message);
    process.exit(1);
  }
}
