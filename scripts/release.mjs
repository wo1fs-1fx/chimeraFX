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
 *   LICENSE, THIRD_PARTY_NOTICES.md        each of the files above holds them, too
 *   SHA256SUMS.txt                         SHA-256 of the files above, as shasum -a 256 writes them
 *
 * The files go to other people's computers, so nothing of this machine may be in them: the
 * script fails if any file in them (inside the zips too) holds this home folder's path or the
 * user name as a path part. It also fails if a program in them is built for a newer macOS than
 * ChimeraFX supports (RELEASE_MIN_MACOS), or if ChimeraFX.plugin or ChimeraFX Studio.app has another
 * version than package.json's or an invalid signature. It publishes nothing: that is gh release
 * create's job.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_EXECUTABLE, APP_MIN_MACOS, buildCraft } from './build-craft.mjs';
import { buildEffectCraft } from './build-effectcraft.mjs';
import { copyLicenses, isMainModule, LICENSE_FILES } from './build.mjs';
import { compareVersions, looksLikeMachO, machoMinOS } from './macho.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = () => JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

/** The release's file names for a version, in the order the release lists them. */
export function releaseFiles(v) {
  return [`ChimeraFX-${v}.ccx`, `ChimeraFX-Blender-${v}.zip`, `ChimeraFX-AfterEffects-${v}-macOS.zip`,
    `ChimeraFX-Craft-${v}-macOS.zip`, `ChimeraFX-EffectCraft-${v}.zip`, ...LICENSE_FILES, 'SHA256SUMS.txt'];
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
 * build copies in, by name: [] when the bundle is current. The build copies the engine, bridge.js,
 * the PiPL (ChimeraFX.rsrc, built next to the bundle) and the licenses in after linking, so a stale copy means
 * the bundle wasn't assembled again (the first 0.2.9 build put 0.2.7's engine in:
 * native/ae/CMakeLists.txt now links again when they change).
 */
export function staleBundleCopies(plugin, root = ROOT) {
  const res = join(plugin, 'Contents', 'Resources');
  return [['chimerafx-engine.js', join(root, 'dist', 'chimerafx-engine.js')], ['bridge.js', join(root, 'native', 'core', 'bridge.js')],
    ['ChimeraFX.rsrc', join(dirname(plugin), 'ChimeraFX.rsrc')], ...LICENSE_FILES.map((f) => [f, join(root, f)])]
    .filter(([name, src]) => !existsSync(join(res, name)) || !existsSync(src) || !readFileSync(join(res, name)).equals(readFileSync(src)))
    .map(([name]) => name);
}

/**
 * The newest macOS a program in the release may be built for, by its path in a release file (the
 * first rule that matches): ChimeraFX Studio.app for ArtCraft's apps' macOS (APP_MIN_MACOS), the
 * After Effects plug-in and cfx-render (the Blender add-on's) for native/CMakeLists.txt's
 * CMAKE_OSX_DEPLOYMENT_TARGET 13.0. 0.2.7 and 0.2.9 shipped an app whose Apple silicon part was
 * built for macOS 26.5, the version of the Mac that built it.
 */
export const RELEASE_MIN_MACOS = Object.freeze([[/(^|\/)ChimeraFX Studio\.app\//, APP_MIN_MACOS], [/^/, '13.0']]);

/**
 * Mac programs (Mach-O files) under `dir` built for a newer macOS than `rules` allow, or that name
 * none: [{ file, arch, minos, max }], file relative to `dir`.
 */
export function programsNeedingNewerMacOS(dir, rules = RELEASE_MIN_MACOS) {
  const hits = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        const bytes = readFileSync(p);
        if (!looksLikeMachO(bytes)) continue;
        const file = relative(dir, p);
        const rule = rules.find(([re]) => re.test(file));
        const max = rule ? rule[1] : null;
        for (const s of machoMinOS(bytes)) {
          if (!s.minos || (max && compareVersions(s.minos, max) > 0)) hits.push({ file, arch: s.arch, minos: s.minos, max });
        }
      }
    }
  };
  walk(dir);
  return hits;
}

/** A macOS bundle's version (CFBundleShortVersionString), or '' when it has none (plutil's json: raw needs macOS 12). */
export function bundleVersion(bundle) {
  const r = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(bundle, 'Contents', 'Info.plist')], { encoding: 'utf8' });
  try { return r.status === 0 ? String(JSON.parse(r.stdout).CFBundleShortVersionString || '') : ''; } catch (e) { return ''; }
}

/** Checks that a bundle's signature is valid (ad hoc: no Developer ID here). */
function verifySignature(bundle, name) {
  try { execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'pipe' }); } catch (e) {
    throw new Error(name + '\'s signature is not valid: ' + String(e.stderr || e.message).trim());
  }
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
    verifySignature(plugin, 'ChimeraFX.plugin');
    if (bundleVersion(plugin) !== v) {
      throw new Error(`ChimeraFX.plugin says version ${bundleVersion(plugin) || '(none)'}, not ${v} (native/ae/CMakeLists.txt reads package.json): run npm run native:build, then npm run release again`);
    }
    run('npm', ['run', 'package']);
    run('npm', ['run', 'blender', '--', '--skip-build']);
    copyFileSync(join(ROOT, 'dist', `ChimeraFX-${v}.ccx`), join(out, `ChimeraFX-${v}.ccx`));
    copyFileSync(join(ROOT, 'dist', `ChimeraFX-Blender-${v}.zip`), join(out, `ChimeraFX-Blender-${v}.zip`));
    zip(plugin, join(out, `ChimeraFX-AfterEffects-${v}-macOS.zip`));
    const craft = buildCraft({ out: join(stage, `ChimeraFX-Craft-${v}`), skipBuild: true, app: true });
    verifySignature(craft.app, 'ChimeraFX Studio.app');
    if (bundleVersion(craft.app) !== v) throw new Error(`ChimeraFX Studio.app says version ${bundleVersion(craft.app) || '(none)'}, not ${v}`);
    const archs = machoMinOS(readFileSync(join(craft.app, 'Contents', 'MacOS', APP_EXECUTABLE))).map((s) => s.arch).sort().join(' ');
    if (archs !== 'arm64 x86_64') throw new Error(`ChimeraFX Studio.app's program is for ${archs || 'no Mac'}, not Apple silicon and Intel (arm64 x86_64)`);
    zip(craft.out, join(out, `ChimeraFX-Craft-${v}-macOS.zip`));
    const ec = buildEffectCraft({ out: join(stage, 'chimerafx'), skipEngineBuild: true, portable: true });
    zip(ec.out, join(out, `ChimeraFX-EffectCraft-${v}.zip`));
    copyLicenses(out);

    // Nothing of this machine in any file, the zips' contents included, and no program built for a
    // newer macOS than ChimeraFX supports.
    const needles = privateNeedles();
    const check = join(stage, 'check');
    const leaks = [], tooNew = [];
    for (const name of readdirSync(out)) {
      const dest = join(check, name);
      mkdirSync(dest, { recursive: true });
      if (/\.(zip|ccx)$/.test(name)) execFileSync('/usr/bin/ditto', ['-x', '-k', join(out, name), dest]);
      else copyFileSync(join(out, name), join(dest, name));
      for (const hit of findLeaks(dest, needles)) leaks.push(name + ': ' + hit.file);
      for (const hit of programsNeedingNewerMacOS(dest)) tooNew.push(`${name}: ${hit.file} (${hit.arch}) is built for macOS ${hit.minos || '(not said)'}, newer than ${hit.max}`);
    }
    if (leaks.length) throw new Error('these files hold a path of this machine:\n  ' + leaks.join('\n  '));
    if (tooNew.length) throw new Error('these programs are built for a newer macOS than ChimeraFX supports:\n  ' + tooNew.join('\n  '));

    const names = releaseFiles(v).filter((n) => n !== 'SHA256SUMS.txt');
    for (const n of names) if (!existsSync(join(out, n))) throw new Error(n + ' is missing');
    writeFileSync(join(out, 'SHA256SUMS.txt'), sha256Sums(out, names));
  } finally { rmSync(stage, { recursive: true, force: true }); }

  console.log(`\nrelease files: ${relative(process.cwd(), out)}/`);
  for (const n of releaseFiles(v)) console.log(`  ${n.padEnd(40)} ${(statSync(join(out, n)).size / 1024).toFixed(0).padStart(6)} KB`);
  console.log(`\nNo path of this machine in them, and no program built for a newer macOS than ChimeraFX supports. To publish (after pushing the tag v${v}):\n` +
    `  gh release create v${v} ${relative(process.cwd(), out)}/* --title "ChimeraFX ${v}" --notes-file <notes.md>`);
}

if (isMainModule(import.meta.url)) {
  try { main(); } catch (e) { console.error('release: ' + e.message); process.exit(1); }
}
