// The host builds write only their own files into their output folder (scripts/build.mjs
// prepareOutDir): npm run photopea (dist/web, the folder docs/PHOTOPEA.md publishes as its own
// git repository) and npm run effectcraft (dist/effectcraft). A re-run keeps everything else (the
// repository's .git, a CNAME, a README…) and refreshes what it wrote before; --out at a folder
// that already holds other files and nothing from an earlier run is refused with a one-line
// message, and nothing in it is touched. Both used to empty their whole output folder first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeWebFolder } from '../scripts/photopea.mjs';
import { buildEffectCraft, HELPER_FILES } from '../scripts/build-effectcraft.mjs';
import { bundleVersion, findLeaks, privateNeedles, programsNeedingNewerMacOS, releaseFiles, RELEASE_MIN_MACOS, sha256Sums, staleBundleCopies } from '../scripts/release.mjs';
import { compareVersions, looksLikeMachO, machoMinOS, unpackVersion } from '../scripts/macho.mjs';
import { APP_MIN_MACOS } from '../scripts/build-craft.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(ROOT, 'dist', 'builder');
const WEB_FILES = ['.nojekyll', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'chimerafx-engine.js', 'chimerafx-ui.js', 'chimerafx.json', 'fonts', 'icon.png', 'index.html', 'photopea.html', 'sample', 'styles.css'];

/** Runs fn(dir) in a fresh temporary folder, removed afterwards. */
function inTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-hostbuild-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
/** Every file under `dir` (relative paths, sorted) with its text: what a refused run must leave alone. */
function snapshot(dir) {
  const out = {};
  (function walk(rel) {
    for (const f of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const r = rel ? rel + '/' + f.name : f.name;
      if (f.isDirectory()) walk(r); else out[r] = readFileSync(join(dir, r), 'utf8');
    }
  })('');
  return out;
}
/** ChimeraFX's license and the notices for what others made, as they are in the project. */
function assertLicenses(dir) {
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) assert.equal(readFileSync(join(dir, f), 'utf8'), readFileSync(join(ROOT, f), 'utf8'), f);
}
/** A folder that looks like a git repository: .git with a HEAD and a config holding a remote. */
function fakeRepo(dir) {
  mkdirSync(join(dir, '.git'), { recursive: true });
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(dir, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/me/chimerafx.git\n');
}
/** A refused run: exit 1 and one line on stderr, the script's name first, no stack trace. */
function assertRefused(run, script, dir) {
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const lines = run.stderr.trim().split('\n');
  assert.equal(lines.length, 1, 'one line: ' + run.stderr);
  assert.ok(lines[0].startsWith(script + ': ' + dir + ' already holds other files'), lines[0]);
  assert.match(lines[0], /choose a new or empty folder for --out$/);
  assert.doesNotMatch(run.stderr, /\n\s+at /, 'no stack trace');
}

test('npm run photopea: a re-run keeps the publishing repository (.git, CNAME, README) and refreshes its own files', () => inTemp((tmp) => {
  const out = join(tmp, 'web');
  assert.deepEqual(writeWebFolder(out, 'https://me.github.io/chimerafx/'), WEB_FILES);
  // docs/PHOTOPEA.md: git init in the folder, a custom domain, a README of the user's own.
  fakeRepo(out);
  writeFileSync(join(out, 'CNAME'), 'looks.example.com\n');
  writeFileSync(join(out, 'README.md'), '# My ChimeraFX page\n');
  // What the last run wrote has gone stale: a bundle edited by hand, a font file a build no longer has.
  writeFileSync(join(out, 'chimerafx-ui.js'), '// stale\n');
  writeFileSync(join(out, 'fonts', 'old-font.woff'), 'stale');
  const kept = snapshot(join(out, '.git'));

  assert.deepEqual(writeWebFolder(out, 'https://me.github.io/other/'), WEB_FILES, 'it lists only the files it wrote');
  assert.deepEqual(snapshot(join(out, '.git')), kept, '.git is untouched');
  assert.equal(readFileSync(join(out, 'CNAME'), 'utf8'), 'looks.example.com\n');
  assert.equal(readFileSync(join(out, 'README.md'), 'utf8'), '# My ChimeraFX page\n');
  assert.deepEqual(readdirSync(out).sort(), ['.git', 'CNAME', 'README.md'].concat(WEB_FILES).sort());
  assert.equal(readFileSync(join(out, 'chimerafx-ui.js'), 'utf8'), readFileSync(join(BUILDER, 'chimerafx-ui.js'), 'utf8'), 'the bundle is refreshed');
  assert.deepEqual(readdirSync(join(out, 'fonts')).sort(), readdirSync(join(BUILDER, 'fonts')).sort(), 'fonts/ is replaced whole');
  assertLicenses(out);
  assert.equal(JSON.parse(readFileSync(join(out, 'chimerafx.json'), 'utf8')).url, 'https://me.github.io/other/index.html?host=photopea');
}));

test('npm run photopea: --out takes a new or empty folder (a fresh clone of an empty repository too); a folder with other files is refused', () => inTemp((tmp) => {
  // A fresh clone of an empty repository holds only .git; Finder adds .DS_Store.
  const clone = join(tmp, 'clone');
  fakeRepo(clone);
  writeFileSync(join(clone, '.DS_Store'), '');
  assert.deepEqual(writeWebFolder(clone, 'https://me.github.io/chimerafx/'), WEB_FILES);
  assert.ok(existsSync(join(clone, '.git', 'HEAD')));

  // Someone else's folder, even with a file of the same name as one the Studio writes.
  const foreign = join(tmp, 'site');
  mkdirSync(join(foreign, 'blog'), { recursive: true });
  writeFileSync(join(foreign, 'index.html'), '<h1>My site</h1>\n');
  writeFileSync(join(foreign, 'README.md'), 'mine\n');
  writeFileSync(join(foreign, 'blog', 'post.md'), 'a post\n');
  const before = snapshot(foreign);
  assert.throws(() => writeWebFolder(foreign, 'https://me.github.io/chimerafx/'),
    (e) => e.message === foreign + ' already holds other files and none from an earlier npm run photopea (no photopea.html): choose a new or empty folder for --out');
  assert.deepEqual(snapshot(foreign), before, 'nothing written or removed');

  // The command line says it in one line and exits with 1.
  const run = spawnSync(process.execPath, [join(ROOT, 'scripts', 'photopea.mjs'), 'https://me.github.io/chimerafx/', '--out', foreign, '--no-build'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  assertRefused(run, 'photopea', foreign);
  assert.deepEqual(snapshot(foreign), before);
  // A file is not a folder.
  const file = join(tmp, 'file.txt');
  writeFileSync(file, 'x');
  assert.throws(() => writeWebFolder(file, null), /file\.txt is a file, not a folder/);
}));

test('npm run effectcraft: a rebuild keeps other files in the helper folder and refreshes its own; a folder without a launcher is refused', () => inTemp((tmp) => {
  const out = join(tmp, 'effectcraft');
  buildEffectCraft({ out, skipEngineBuild: true });
  assert.deepEqual(readdirSync(out).sort(), HELPER_FILES.slice().sort());
  assertLicenses(out);
  writeFileSync(join(out, 'notes.txt'), 'my notes\n');
  writeFileSync(join(out, 'chimerafx-helper.mjs'), '// stale\n');
  buildEffectCraft({ out, skipEngineBuild: true });
  assert.equal(readFileSync(join(out, 'notes.txt'), 'utf8'), 'my notes\n', 'kept');
  assert.equal(readFileSync(join(out, 'chimerafx-helper.mjs'), 'utf8'), readFileSync(join(ROOT, 'effectcraft', 'chimerafx-helper.mjs'), 'utf8'), 'refreshed');
  assert.deepEqual(readdirSync(out).sort(), HELPER_FILES.concat(['notes.txt']).sort());

  // Another helper's folder (it even has a README.md, a name this build writes too).
  const foreign = join(tmp, 'other-helper');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'effectcraft-helper-other'), '#!/bin/sh\n');
  writeFileSync(join(foreign, 'README.md'), 'another helper\n');
  const before = snapshot(foreign);
  assert.throws(() => buildEffectCraft({ out: foreign, skipEngineBuild: true }),
    (e) => e.message === foreign + ' already holds other files and none from an earlier npm run effectcraft (no effectcraft-helper-chimerafx): choose a new or empty folder for --out');
  assert.deepEqual(snapshot(foreign), before, 'nothing written or removed');
  const run = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build-effectcraft.mjs'), '--out', foreign, '--skip-engine-build', '--no-check'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  assertRefused(run, 'build-effectcraft', foreign);
  assert.deepEqual(snapshot(foreign), before);
}));

test('npm run effectcraft --portable: the launcher holds no path of the build folder and still starts its helper from a copy', () => inTemp((tmp) => {
  const out = join(tmp, 'build here', 'effectcraft');
  mkdirSync(out, { recursive: true });
  buildEffectCraft({ out, skipEngineBuild: true, portable: true });
  const sh = readFileSync(join(out, 'effectcraft-helper-chimerafx'), 'utf8');
  assert.ok(!sh.includes(tmp), 'no path of the build folder in the launcher');
  assert.match(sh, /must be next to this launcher/);
  // A copy elsewhere (a release, unzipped into EffectCraft's helpers folder) starts from where it is.
  const copy = join(tmp, 'helpers', 'chimerafx');
  mkdirSync(copy, { recursive: true });
  for (const f of HELPER_FILES) copyFileSync(join(out, f), join(copy, f));
  const v = spawnSync(join(copy, 'effectcraft-helper-chimerafx'), ['--version'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(v.status, 0, v.stderr);
  assert.equal(v.stdout.trim(), JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version);
  // Without the helper next to it, it says so instead of reaching for this machine's folders.
  const lone = join(tmp, 'lone');
  mkdirSync(lone);
  copyFileSync(join(out, 'effectcraft-helper-chimerafx'), join(lone, 'effectcraft-helper-chimerafx'));
  const missing = spawnSync(join(lone, 'effectcraft-helper-chimerafx'), ['--version'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /chimerafx-helper\.mjs must be next to this launcher/);
  // The default build keeps its fallback to the build folder (for a launcher that is linked elsewhere).
  buildEffectCraft({ out, skipEngineBuild: true });
  assert.ok(readFileSync(join(out, 'effectcraft-helper-chimerafx'), 'utf8').includes(out));
}));

test('npm run release: the files, their checksums, and no path of this machine in them', () => inTemp((tmp) => {
  assert.deepEqual(releaseFiles('9.8.7'), ['ChimeraFX-9.8.7.ccx', 'ChimeraFX-Blender-9.8.7.zip', 'ChimeraFX-AfterEffects-9.8.7-macOS.zip',
    'ChimeraFX-Craft-9.8.7-macOS.zip', 'ChimeraFX-EffectCraft-9.8.7.zip', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'SHA256SUMS.txt']);
  assert.deepEqual(privateNeedles('/Users/pat', 'pat'), ['/Users/pat', '/pat/'], 'the home folder, and the user name as a path part');
  // A leak anywhere: in text, in a binary, in a nested folder.
  mkdirSync(join(tmp, 'app', 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(tmp, 'app', 'launcher'), "#!/bin/sh\nNODE='/opt/homebrew/bin/node'\n");
  writeFileSync(join(tmp, 'app', 'Contents', 'MacOS', 'tool'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('/Users/pat/project/dist/engine.js'), Buffer.from([0])]));
  assert.deepEqual(findLeaks(join(tmp, 'app'), privateNeedles('/Users/pat', 'pat')), [
    { file: join('Contents', 'MacOS', 'tool'), needle: '/Users/pat' }, { file: join('Contents', 'MacOS', 'tool'), needle: '/pat/' }]);
  // shasum -a 256 -c reads these lines.
  writeFileSync(join(tmp, 'b.txt'), 'b');
  writeFileSync(join(tmp, 'a.txt'), 'a');
  assert.equal(sha256Sums(tmp, ['b.txt', 'a.txt']),
    'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb  a.txt\n3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d  b.txt\n');
  const check = spawnSync('shasum', ['-a', '256', '-c', '-'], { cwd: tmp, input: sha256Sums(tmp, ['a.txt', 'b.txt']), encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
}));

test('npm run release: ChimeraFX.plugin carries what its build copies in (native:build links it again when any of that changes)', () => inTemp((tmp) => {
  // The bundle is assembled after each link (copies, then codesign), so the link depends on
  // what goes into it. Before, an engine-only change left the old engine in the plug-in.
  const cm = readFileSync(join(ROOT, 'native', 'ae', 'CMakeLists.txt'), 'utf8');
  const deps = /^set_property\(TARGET ChimeraFX APPEND PROPERTY LINK_DEPENDS\s([^)]*)\)/m.exec(cm);
  assert.ok(deps, 'native/ae/CMakeLists.txt: LINK_DEPENDS on the ChimeraFX target');
  for (const v of ['${CFX_ENGINE_JS}', '${CFX_BRIDGE_JS}', '${CFX_RSRC}', '${CMAKE_CURRENT_BINARY_DIR}/Info.plist']) assert.ok(deps[1].includes('"' + v + '"'), v);
  assert.ok(deps[1].includes('${CFX_LICENSES}'));
  assert.match(cm, /^set\(CFX_LICENSES "\$\{CFX_REPO\}\/LICENSE" "\$\{CFX_REPO\}\/THIRD_PARTY_NOTICES\.md"\)$/m);
  assert.match(cm, /^ {2}COMMAND \$\{CMAKE_COMMAND\} -E copy \$\{CFX_LICENSES\} "\$\{CFX_BUNDLE_RES\}"$/m);
  assert.match(cm, /^set\(CFX_ENGINE_JS "\$\{CFX_REPO\}\/dist\/chimerafx-engine\.js"\)$/m);
  assert.match(cm, /^set\(CFX_BRIDGE_JS "\$\{CMAKE_SOURCE_DIR\}\/core\/bridge\.js"\)$/m);
  assert.match(cm, /^ {2}COMMAND \$\{CMAKE_COMMAND\} -E copy "\$\{CFX_ENGINE_JS\}" "\$\{CFX_BUNDLE_RES\}\/chimerafx-engine\.js"$/m);
  assert.match(cm, /^ {2}COMMAND \$\{CMAKE_COMMAND\} -E copy "\$\{CFX_BRIDGE_JS\}" "\$\{CFX_BUNDLE_RES\}\/bridge\.js"$/m);
  // The release refuses a plug-in whose copies differ from what its build copies in.
  const root = join(tmp, 'repo'), ae = join(tmp, 'build', 'ae'), plugin = join(ae, 'ChimeraFX.plugin'), res = join(plugin, 'Contents', 'Resources');
  for (const d of [join(root, 'dist'), join(root, 'native', 'core'), res]) mkdirSync(d, { recursive: true });
  writeFileSync(join(root, 'dist', 'chimerafx-engine.js'), '/*! engine v2 */');
  writeFileSync(join(root, 'native', 'core', 'bridge.js'), '// bridge');
  writeFileSync(join(ae, 'ChimeraFX.rsrc'), 'PiPL 2');
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) for (const d of [root, res]) writeFileSync(join(d, f), f);
  writeFileSync(join(res, 'chimerafx-engine.js'), '/*! engine v1 */');
  writeFileSync(join(res, 'bridge.js'), '// bridge');
  writeFileSync(join(res, 'ChimeraFX.rsrc'), 'PiPL 2');
  assert.deepEqual(staleBundleCopies(plugin, root), ['chimerafx-engine.js']);
  writeFileSync(join(res, 'chimerafx-engine.js'), '/*! engine v2 */');
  assert.deepEqual(staleBundleCopies(plugin, root), []);
  writeFileSync(join(ae, 'ChimeraFX.rsrc'), 'PiPL 3');
  rmSync(join(res, 'bridge.js'));
  assert.deepEqual(staleBundleCopies(plugin, root), ['bridge.js', 'ChimeraFX.rsrc']);
  rmSync(join(res, 'LICENSE'));
  writeFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'one more');
  assert.deepEqual(staleBundleCopies(plugin, root), ['bridge.js', 'ChimeraFX.rsrc', 'LICENSE', 'THIRD_PARTY_NOTICES.md']);
}));

/** A thin 64-bit Mach-O header with load commands [{ cmd, words }] (each word a uint32). */
function thinMachO(cpu, cmds) {
  const lc = Buffer.concat(cmds.map(({ cmd, words }) => {
    const b = Buffer.alloc(8 + words.length * 4);
    b.writeUInt32LE(cmd, 0); b.writeUInt32LE(b.length, 4);
    words.forEach((w, i) => b.writeUInt32LE(w >>> 0, 8 + i * 4));
    return b;
  }));
  const h = Buffer.alloc(32);
  h.writeUInt32LE(0xfeedfacf, 0); h.writeUInt32LE(cpu, 4); h.writeUInt32LE(2, 12); h.writeUInt32LE(cmds.length, 16); h.writeUInt32LE(lc.length, 20);
  return Buffer.concat([h, lc]);
}
/** A universal (fat) file of thin slices [{ cpu, buf }]. */
function fatMachO(slices) {
  const head = Buffer.alloc(8 + slices.length * 20);
  head.writeUInt32BE(0xcafebabe, 0); head.writeUInt32BE(slices.length, 4);
  let off = head.length;
  slices.forEach((s, i) => {
    const e = 8 + i * 20;
    head.writeUInt32BE(s.cpu, e); head.writeUInt32BE(off, e + 8); head.writeUInt32BE(s.buf.length, e + 12);
    off += s.buf.length;
  });
  return Buffer.concat([head, ...slices.map((s) => s.buf)]);
}
const ARM64 = 0x0100000c, X86_64 = 0x01000007;
const packed = (a, b, c = 0) => (a << 16) | (b << 8) | c;
const buildVersion = (minos, platform = 1) => ({ cmd: 0x32, words: [platform, minos, packed(15, 2), 0] });
const versionMin = (v) => ({ cmd: 0x24, words: [v, packed(26, 5)] });

test('npm run release: no program in it is built for a newer macOS than ChimeraFX supports (read from each Mach-O, thin or universal)', () => inTemp((tmp) => {
  assert.equal(unpackVersion(packed(11, 0)), '11.0');
  assert.equal(unpackVersion(packed(13, 0, 1)), '13.0.1');
  assert.ok(compareVersions('26.5', '11.0') > 0 && compareVersions('10.15', '11.0') < 0 && compareVersions('11', '11.0') === 0 && compareVersions('13.0', '13.0.1') < 0);
  assert.deepEqual(machoMinOS(thinMachO(ARM64, [{ cmd: 0x19, words: [0, 0] }, buildVersion(packed(11, 0))])), [{ arch: 'arm64', minos: '11.0' }]);
  // 0.2.9's ChimeraFX Studio.app: an AppleScript applet's program, 10.6 on Intel and the build Mac's 26.5 on Apple silicon.
  const applet = fatMachO([{ cpu: X86_64, buf: thinMachO(X86_64, [versionMin(packed(10, 6))]) }, { cpu: ARM64, buf: thinMachO(ARM64, [buildVersion(packed(26, 5))]) }]);
  assert.deepEqual(machoMinOS(applet), [{ arch: 'x86_64', minos: '10.6' }, { arch: 'arm64', minos: '26.5' }]);
  assert.deepEqual(machoMinOS(thinMachO(ARM64, [buildVersion(packed(17, 0), 2)])), [{ arch: 'arm64', minos: null }], 'an iOS build names no macOS');
  // Not programs: a Java class file (also 0xcafebabe) and text.
  const javaClass = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x34, 0, 0, 0, 0]);
  assert.ok(looksLikeMachO(javaClass) && machoMinOS(javaClass).length === 0);
  assert.ok(!looksLikeMachO(Buffer.from('#!/bin/sh\n')) && machoMinOS(Buffer.from('#!/bin/sh\n')).length === 0);

  // The rules: ChimeraFX Studio.app where ArtCraft's apps run, the native builds where CMake targets.
  assert.deepEqual(RELEASE_MIN_MACOS.map(([, m]) => m), [APP_MIN_MACOS, '13.0']);
  assert.match(readFileSync(join(ROOT, 'native', 'CMakeLists.txt'), 'utf8'), /^set\(CMAKE_OSX_DEPLOYMENT_TARGET 13\.0\)$/m, 'the native builds\' target is the rule\'s 13.0');
  const put = (rel, buf) => { mkdirSync(dirname(join(tmp, rel)), { recursive: true }); writeFileSync(join(tmp, rel), buf); };
  const studio = 'ChimeraFX-Craft-0.2.9/ChimeraFX Studio.app/Contents/MacOS/ChimeraFX Studio';
  put(studio, applet);
  put('bin/cfx-render', thinMachO(ARM64, [buildVersion(packed(13, 0))]));
  put('ChimeraFX.plugin/Contents/MacOS/ChimeraFX', thinMachO(ARM64, [buildVersion(packed(13, 0))]));
  put('Contents/Resources/Thing.class', javaClass);
  put('craft/start', Buffer.from('#!/bin/sh\n'));
  assert.deepEqual(programsNeedingNewerMacOS(tmp), [{ file: studio, arch: 'arm64', minos: '26.5', max: APP_MIN_MACOS }]);
  // 0.2.10's: macOS 11 on both.
  put(studio, fatMachO([X86_64, ARM64].map((cpu) => ({ cpu, buf: thinMachO(cpu, [buildVersion(packed(11, 0))]) }))));
  assert.deepEqual(programsNeedingNewerMacOS(tmp), []);
  // A plug-in built for a newer macOS, or one that names none, fails too.
  put('ChimeraFX.plugin/Contents/MacOS/ChimeraFX', thinMachO(ARM64, [buildVersion(packed(14, 0))]));
  put('bin/cfx-render', thinMachO(ARM64, []));
  assert.deepEqual(programsNeedingNewerMacOS(tmp).map((h) => `${h.file} ${h.minos} ${h.max}`).sort(),
    ['ChimeraFX.plugin/Contents/MacOS/ChimeraFX 14.0 13.0', 'bin/cfx-render null 13.0']);
  // npm run release runs it on every release file (the zips' contents too) and stops on a hit.
  const rel = readFileSync(join(ROOT, 'scripts', 'release.mjs'), 'utf8');
  assert.match(rel, /^ {6}for \(const hit of programsNeedingNewerMacOS\(dest\)\) tooNew\.push\(/m);
  assert.match(rel, /^ {4}if \(tooNew\.length\) throw new Error\(/m);
}));

test('npm run release: ChimeraFX.plugin says the release\'s version (native/ae/CMakeLists.txt reads package.json) in Info.plist and its About box, as ChimeraFX Studio.app does', () => inTemp((tmp) => {
  const cm = readFileSync(join(ROOT, 'native', 'ae', 'CMakeLists.txt'), 'utf8');
  assert.doesNotMatch(cm, /set\(CFX_AE_VERSION "/, 'no version of its own (it said 0.1.0 until 0.2.9)');
  assert.match(cm, /^file\(READ "\$\{CFX_REPO\}\/package\.json" CFX_PACKAGE_JSON\)$/m);
  assert.match(cm, /^string\(JSON CFX_AE_VERSION GET "\$\{CFX_PACKAGE_JSON\}" version\)$/m);
  assert.match(cm, /^set_property\(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "\$\{CFX_REPO\}\/package\.json"\)$/m, 'a new version configures again');
  const min = /^cmake_minimum_required\(VERSION (\d+)\.(\d+)\)$/m.exec(readFileSync(join(ROOT, 'native', 'CMakeLists.txt'), 'utf8'));
  assert.ok(min && (+min[1] > 3 || (+min[1] === 3 && +min[2] >= 19)), 'string(JSON) needs CMake 3.19');
  const plistIn = readFileSync(join(ROOT, 'native', 'ae', 'Info.plist.in'), 'utf8');
  assert.equal(plistIn.split('<string>@CFX_AE_VERSION@</string>').length - 1, 2, 'CFBundleShortVersionString and CFBundleVersion');
  // About (Effect Controls › About…) shows it too; the effect's own version (PiPL, my_version) stays.
  assert.match(cm, /^target_compile_definitions\(ChimeraFX PRIVATE CFX_VERSION_STRING="\$\{CFX_AE_VERSION\}"\)$/m);
  const cpp = readFileSync(join(ROOT, 'native', 'ae', 'ChimeraFX.cpp'), 'utf8');
  const about = /PF_Err About\([^)]*\) \{([\s\S]*?)\n\}/.exec(cpp);
  assert.ok(about && about[1].includes('CFX_VERSION_STRING') && !about[1].includes('CFX_MAJOR_VERSION'), 'About prints CFX_VERSION_STRING');
  assert.match(cpp, /out_data->my_version = PF_VERSION\(CFX_MAJOR_VERSION, CFX_MINOR_VERSION, CFX_BUG_VERSION,/, 'my_version: the PiPL\'s numbers');
  // What the release reads (macOS: plutil).
  if (process.platform === 'darwin') {
    const b = join(tmp, 'X.plugin');
    mkdirSync(join(b, 'Contents'), { recursive: true });
    assert.equal(bundleVersion(b), '', 'no Info.plist: no version');
    writeFileSync(join(b, 'Contents', 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>0.2.10</string></dict></plist>\n');
    assert.equal(bundleVersion(b), '0.2.10');
  }
  const rel = readFileSync(join(ROOT, 'scripts', 'release.mjs'), 'utf8');
  assert.match(rel, /^ {4}verifySignature\(plugin, 'ChimeraFX\.plugin'\);$/m);
  assert.match(rel, /^ {4}if \(bundleVersion\(plugin\) !== v\) \{\n {6}throw new Error\(/m);
  assert.match(rel, /^ {4}verifySignature\(craft\.app, 'ChimeraFX Studio\.app'\);$/m);
  assert.match(rel, /^ {4}if \(bundleVersion\(craft\.app\) !== v\) throw new Error\(/m);
  assert.match(rel, /^ {4}if \(archs !== 'arm64 x86_64'\) throw new Error\(/m, 'the app is for Apple silicon and Intel');
  assert.match(rel, /^ {2}try \{ execFileSync\('codesign', \['--verify', '--deep', '--strict', bundle\], \{ stdio: 'pipe' \}\); \} catch \(e\) \{\n {4}throw new Error\(/m);
}));

test('npm run build and npm run photopea run from a project folder whose path has a space (or is reached through a link)', () => inTemp((tmp) => {
  // Both scripts compared import.meta.url with 'file://' + the path Node was started with: a
  // space (%20 in the URL), another character URLs escape, a link or a Windows path (C:\...)
  // never matched, so the command did nothing at all and exited 0. A copy of the scripts in
  // "my project/", with the engine sources linked in.
  const proj = join(tmp, 'my project');
  mkdirSync(join(proj, 'scripts'), { recursive: true });
  for (const f of ['build.mjs', 'photopea.mjs']) copyFileSync(join(ROOT, 'scripts', f), join(proj, 'scripts', f));
  copyFileSync(join(ROOT, 'package.json'), join(proj, 'package.json'));
  symlinkSync(join(ROOT, 'engine'), join(proj, 'engine'), 'junction');
  const node = (args) => spawnSync(process.execPath, args, { cwd: proj, encoding: 'utf8', timeout: 60000 });

  const build = node([join(proj, 'scripts', 'build.mjs'), '--engine']);
  assert.equal(build.status, 0, build.stderr);
  assert.match(build.stdout, /^engine: dist[\\/]chimerafx-engine\.js \(\d+ sources/);
  assert.ok(existsSync(join(proj, 'dist', 'chimerafx-engine.js')), 'the engine bundle is written');

  const help = node([join(proj, 'scripts', 'photopea.mjs'), '--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /npm run photopea -- https:\/\/<you>\.github\.io\/<repo>\//, 'it prints its usage');

  // Started through a link to the project, too.
  const link = join(tmp, 'link');
  symlinkSync(proj, link, 'junction');
  const viaLink = spawnSync(process.execPath, [join(link, 'scripts', 'photopea.mjs'), '--help'], { cwd: tmp, encoding: 'utf8', timeout: 60000 });
  assert.match(viaLink.stdout, /npm run photopea/);
}));
