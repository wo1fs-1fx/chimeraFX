#!/usr/bin/env node
/*
 * The files of a GitHub release: builds every installer from this checkout into
 * dist/release/v<version>/ and writes their checksums (README, "Download").
 *
 *   npm run release          (macOS on Apple silicon, with the After Effects SDK: see native/README.md)
 *
 *   ChimeraFX-<v>.ccx                      Photoshop 2025+ (npm run package)
 *   ChimeraFX-Blender-<v>.zip              the Blender 5.2+ add-on, macOS Apple silicon (npm run blender)
 *   ChimeraFX-AfterEffects-<v>-macOS.zip   ChimeraFX.plugin, After Effects 2026, macOS Apple silicon
 *   ChimeraFX-Craft-<v>-macOS.zip          ChimeraFX Studio.app and the chimerafx-craft command, for
 *                                          ArtCraft's apps (npm run craft; needs Node.js 20+)
 *   ChimeraFX-EffectCraft-<v>.zip          the EffectCraft helper, a chimerafx/ folder for EffectCraft's
 *                                          helpers/ folder (npm run effectcraft --portable; needs Node.js 20+)
 *   THIRD_PARTY_NOTICES.md
 *   SHA256SUMS.txt                         SHA-256 of the files above, as shasum -a 256 writes them
 *
 * The files go to other people's computers, so nothing of this machine may be in them: the
 * script fails if any file in them (inside the zips too) holds this home folder's path or the
 * user name as a path part. It publishes nothing: that is gh release create's job.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCraft } from './build-craft.mjs';
import { buildEffectCraft } from './build-effectcraft.mjs';
import { isMainModule } from './build.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = () => JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

/** The release's file names for a version, in the order the release lists them. */
export function releaseFiles(v) {
  return [`ChimeraFX-${v}.ccx`, `ChimeraFX-Blender-${v}.zip`, `ChimeraFX-AfterEffects-${v}-macOS.zip`,
    `ChimeraFX-Craft-${v}-macOS.zip`, `ChimeraFX-EffectCraft-${v}.zip`, 'THIRD_PARTY_NOTICES.md', 'SHA256SUMS.txt'];
}

/** What must not be in a published file: this home folder's path and the user name as a path part. */
export function privateNeedles(home = homedir(), user = userInfo().username) {
  return [home, '/' + user + '/'].filter((s, i, all) => s && s.length > 2 && all.indexOf(s) === i);
}

/** Files under `dir` (recursively) whose bytes hold any of `needles`: [{ file, needle }]. */
export function findLeaks(dir, needles) {
  const hits = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        const bytes = readFileSync(p);
        for (const n of needles) if (bytes.includes(Buffer.from(n))) hits.push({ file: relative(dir, p), needle: n });
      }
    }
  };
  walk(dir);
  return hits;
}

/**
 * The files ChimeraFX.plugin carries a copy of (Contents/Resources) that differ from what its
 * build copies in, by name: [] when the bundle is current. The build copies the engine, bridge.js
 * and the PiPL (ChimeraFX.rsrc, built next to the bundle) in after linking, so a stale copy means
 * the bundle wasn't assembled again (the first 0.2.9 build put 0.2.7's engine in:
 * native/ae/CMakeLists.txt now links again when they change).
 */
export function staleBundleCopies(plugin, root = ROOT) {
  const res = join(plugin, 'Contents', 'Resources');
  return [['chimerafx-engine.js', join(root, 'dist', 'chimerafx-engine.js')], ['bridge.js', join(root, 'native', 'core', 'bridge.js')],
    ['ChimeraFX.rsrc', join(dirname(plugin), 'ChimeraFX.rsrc')]]
    .filter(([name, src]) => !existsSync(join(res, name)) || !existsSync(src) || !readFileSync(join(res, name)).equals(readFileSync(src)))
    .map(([name]) => name);
}

/** shasum -a 256's lines ("<hex>  <name>") for the files in `dir`, by name. */
export function sha256Sums(dir, names) {
  return names.slice().sort().map((n) => createHash('sha256').update(readFileSync(join(dir, n))).digest('hex') + '  ' + n).join('\n') + '\n';
}

const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
/** A zip of `src` (the folder or bundle itself, at the zip's root), without macOS metadata. */
const zip = (src, out) => execFileSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--noacl', '--keepParent', src, out]);

function main() {
  if (process.platform !== 'darwin') throw new Error('the release is built on a Mac (After Effects plug-in, ChimeraFX Studio.app)');
  const v = version();
  const out = join(ROOT, 'dist', 'release', 'v' + v);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const stage = mkdtempSync(join(tmpdir(), 'chimerafx-release-'));
  try {
    // Native first: cfx-render (in the Blender add-on) and the After Effects plug-in.
    run('npm', ['run', 'native:build']);
    const plugin = join(ROOT, 'native', 'build', 'ae', 'ChimeraFX.plugin');
    if (!existsSync(plugin)) throw new Error('native/build/ae/ChimeraFX.plugin was not built (the After Effects SDK is missing: see native/README.md)');
    // Before npm run package writes the engine again (with a new build time in its first line).
    const stale = staleBundleCopies(plugin);
    if (stale.length) {
      throw new Error(`ChimeraFX.plugin holds a different ${stale.join(', ')} from the one its build copies in, so the bundle wasn't ` +
        'assembled again: check that the After Effects SDK is found, run cmake --build native/build --clean-first, then npm run release again');
    }
    try { execFileSync('codesign', ['--verify', '--strict', plugin], { stdio: 'pipe' }); } catch (e) {
      throw new Error('ChimeraFX.plugin\'s signature is not valid: ' + String(e.stderr || e.message).trim());
    }
    run('npm', ['run', 'package']);
    run('npm', ['run', 'blender', '--', '--skip-build']);
    copyFileSync(join(ROOT, 'dist', `ChimeraFX-${v}.ccx`), join(out, `ChimeraFX-${v}.ccx`));
    copyFileSync(join(ROOT, 'dist', `ChimeraFX-Blender-${v}.zip`), join(out, `ChimeraFX-Blender-${v}.zip`));
    zip(plugin, join(out, `ChimeraFX-AfterEffects-${v}-macOS.zip`));
    const craft = buildCraft({ out: join(stage, `ChimeraFX-Craft-${v}`), skipBuild: true });
    zip(craft.out, join(out, `ChimeraFX-Craft-${v}-macOS.zip`));
    const ec = buildEffectCraft({ out: join(stage, 'chimerafx'), skipEngineBuild: true, portable: true });
    zip(ec.out, join(out, `ChimeraFX-EffectCraft-${v}.zip`));
    copyFileSync(join(ROOT, 'THIRD_PARTY_NOTICES.md'), join(out, 'THIRD_PARTY_NOTICES.md'));

    // Nothing of this machine in any file, the zips' contents included.
    const needles = privateNeedles();
    const check = join(stage, 'check');
    const leaks = [];
    for (const name of readdirSync(out)) {
      const dest = join(check, name);
      mkdirSync(dest, { recursive: true });
      if (/\.(zip|ccx)$/.test(name)) execFileSync('/usr/bin/ditto', ['-x', '-k', join(out, name), dest]);
      else copyFileSync(join(out, name), join(dest, name));
      for (const hit of findLeaks(dest, needles)) leaks.push(name + ': ' + hit.file);
    }
    if (leaks.length) throw new Error('these files hold a path of this machine:\n  ' + leaks.join('\n  '));

    const names = releaseFiles(v).filter((n) => n !== 'SHA256SUMS.txt');
    for (const n of names) if (!existsSync(join(out, n))) throw new Error(n + ' is missing');
    writeFileSync(join(out, 'SHA256SUMS.txt'), sha256Sums(out, names));
  } finally { rmSync(stage, { recursive: true, force: true }); }

  console.log(`\nrelease files: ${relative(process.cwd(), out)}/`);
  for (const n of releaseFiles(v)) console.log(`  ${n.padEnd(40)} ${(statSync(join(out, n)).size / 1024).toFixed(0).padStart(6)} KB`);
  console.log(`\nNo path of this machine in them. To publish (after pushing the tag v${v}):\n` +
    `  gh release create v${v} ${relative(process.cwd(), out)}/* --title "ChimeraFX ${v}" --notes-file <notes.md>`);
}

if (isMainModule(import.meta.url)) {
  try { main(); } catch (e) { console.error('release: ' + e.message); process.exit(1); }
}
