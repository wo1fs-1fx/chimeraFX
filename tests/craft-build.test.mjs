// npm run craft (scripts/build-craft.mjs): dist/craft/ holds the command, the bridge, the engine
// and the Studio, and on macOS ChimeraFX Studio.app; the command starts from the built folder; a
// rebuild replaces only its own entries and refuses a folder that holds other files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { encodePNG } from '../craft/png.mjs';
import { buildCraft, BRIDGE_FILES, LAUNCHER, APP_NAME, APP_EXECUTABLE, APP_ID, APP_ICON, APP_MIN_MACOS, APP_SOURCE, APP_CFLAGS,
  launcherScript, appNodeSearch, appStartScript, appInfoPlist, appCompiler, APP_NODE_PLACES, APP_IMAGE_TYPES } from '../scripts/build-craft.mjs';
import { machoMinOS } from '../scripts/macho.mjs';
import { appIcon } from '../scripts/icons.mjs';

/** A Mac that can build ChimeraFX Studio.app (Apple's Command Line Tools). */
const MAC = appCompiler();
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
/** A plist as JSON (plutil's raw output needs macOS 12). */
const readPlist = (file) => JSON.parse(spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }).stdout);
/**
 * ChimeraFX Studio.app's document types: PNG, TIFF and JPEG as an alternative editor (the Finder's
 * Open With lists an app only for types it names), and any file, as the AppleScript droplet took until 0.2.9.
 */
const DOC_TYPES = [
  { CFBundleTypeName: 'Image', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.png', 'public.tiff', 'public.jpeg'] },
  { CFBundleTypeExtensions: ['*'], CFBundleTypeOSTypes: ['****'], CFBundleTypeRole: 'Viewer' },
];

test('craft build: the folder, a command that starts from it, rebuilds that keep other files, and a foreign folder refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-craft-build-'));
  try {
    const out = join(dir, 'craft');
    const r = buildCraft({ out, skipBuild: true, app: false });
    for (const f of BRIDGE_FILES) assert.ok(existsSync(join(out, 'craft', f)), f);
    assert.ok(existsSync(join(out, 'craft', 'chimerafx-engine.js')));
    assert.ok(existsSync(join(out, 'studio', 'index.html')));
    for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) assert.ok(readFileSync(join(out, f)).equals(readFileSync(join(ROOT, f))), f);
    assert.match(readFileSync(join(out, 'craft', 'package.json'), 'utf8'), /"version"/);
    const v = spawnSync(r.launcher, ['--version'], { encoding: 'utf8' });
    assert.equal(v.status, 0, v.stderr);
    assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+$/);
    const help = spawnSync(r.launcher, ['edit'], { encoding: 'utf8' });
    assert.notEqual(help.status, 0);
    assert.match(help.stderr, /Which file\?/);
    writeFileSync(join(out, 'notes.txt'), 'mine');
    buildCraft({ out, skipBuild: true, app: false });
    assert.equal(readFileSync(join(out, 'notes.txt'), 'utf8'), 'mine', 'a rebuild keeps other files');
    const foreign = join(dir, 'foreign');
    mkdirSync(foreign);
    writeFileSync(join(foreign, 'thesis.docx'), 'x');
    assert.throws(() => buildCraft({ out: foreign, skipBuild: true, app: false }), /already holds other files/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('craft command: the bridge quits after its window says goodbye, or after its pings stop; pings keep it alive', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-craft-life-'));
  try {
    const img = join(dir, 'a.png');
    writeFileSync(img, encodePNG({ width: 4, height: 4, depth: 8, data: new Uint8Array(64).fill(200) }));
    const start = (env) => {
      const p = spawn(process.execPath, [join(ROOT, 'craft', 'chimerafx-craft.mjs'), 'edit', img, '--no-open'], { env: Object.assign({}, process.env, { CHIMERAFX_CRAFT_STORAGE: join(dir, 'st') }, env), stdio: ['ignore', 'pipe', 'pipe'] });
      const url = new Promise((res) => { let out = ''; p.stdout.on('data', (d) => { out += d; if (out.includes('\n')) res(new URL(out.trim())); }); });
      const exited = new Promise((res) => p.on('exit', () => res(Date.now())));
      return { p, url, exited };
    };
    // Goodbye: gone after the grace time.
    let b = start({ CHIMERAFX_BRIDGE_BYE_MS: '200', CHIMERAFX_BRIDGE_QUIET_MS: '60000' });
    let u = await b.url;
    await fetch(`${u.origin}/api/bye?session=${u.searchParams.get('session')}`, { method: 'POST' });
    const t0 = Date.now();
    await b.exited;
    assert.ok(Date.now() - t0 < 5000, 'quits soon after the goodbye');
    // Pings keep it alive past the quiet time; silence ends it.
    b = start({ CHIMERAFX_BRIDGE_QUIET_MS: '1200', CHIMERAFX_BRIDGE_BYE_MS: '60000' });
    u = await b.url;
    const H = { 'X-ChimeraFX-Session': u.searchParams.get('session') };
    let alive = true;
    b.exited.then(() => { alive = false; });
    for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 400)); assert.equal((await fetch(`${u.origin}/api/ping`, { headers: H })).status, 204); }
    assert.ok(alive, 'still running while it hears pings (3.2 s > 1.2 s quiet time)');
    const t1 = Date.now();
    await b.exited;
    assert.ok(Date.now() - t1 < 6000, 'quits once the pings stop');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('craft build: the command and the app\'s start script quote paths with spaces and quotes', () => {
  const sh = launcherScript("/Users/o'neil/My Node/bin/node");
  assert.ok(sh.includes(`NODE='/Users/o'\\''neil/My Node/bin/node'`));
  const st = appStartScript("/Users/o'neil/My Node/bin/node");
  assert.ok(st.includes(`for n in '/Users/o'\\''neil/My Node/bin/node' '/opt/homebrew/bin/node' '/usr/local/bin/node' '/usr/bin/node'; do if ok "$n"`), st);
  assert.match(st, /^"\$NODE" "\$DIR\/craft\/chimerafx-craft\.mjs" --gui "\$@" >> "\$LOGS\/Craft\.log" 2>&1 &$/m, 'the bridge, in the background, into the log');
});

/** Waits until fn() is true (polling), or fails after ms. */
async function until(fn, ms, what) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) assert.fail('timed out: ' + what);
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('craft build: the app finds Node on another Mac too (the usual places, then a login shell), and its start script says when there is none', async () => {
  const st = appStartScript('/Users/builder/.nvm/node');
  assert.ok(st.includes(appNodeSearch('/Users/builder/.nvm/node')), 'the search the command also does, then a login shell');
  assert.match(st, /'\/opt\/homebrew\/bin\/node' '\/usr\/local\/bin\/node' '\/usr\/bin\/node'/, 'the places the command also tries');
  assert.deepEqual(APP_NODE_PLACES, ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']);
  // Each path once, also when the build-time path is one of the usual places (0.2.10 listed it twice).
  assert.match(appNodeSearch('/opt/homebrew/bin/node'), /for n in '\/opt\/homebrew\/bin\/node' '\/usr\/local\/bin\/node' '\/usr\/bin\/node'; do /);
  assert.match(appNodeSearch('/usr/bin/node'), /for n in '\/usr\/bin\/node' '\/opt\/homebrew\/bin\/node' '\/usr\/local\/bin\/node'; do /);
  const run = (p) => spawnSync('/bin/sh', ['-c', appNodeSearch(p)], { encoding: 'utf8' });
  // The build-time path first, quotes and all.
  const here = run(process.execPath);
  assert.equal(here.status, 0);
  assert.equal(here.stdout.trim(), process.execPath);
  // A path that is gone: another Node, or exit 127 (the app's dialog) when there is none.
  const gone = run("/nowhere/o'neil/node");
  if (gone.status === 0) assert.ok(statSync(gone.stdout.trim()).isFile(), 'prints a Node that exists: ' + gone.stdout);
  else assert.equal(gone.status, 127);
  // A Node that doesn't run on this Mac (Node.js 24+ on macOS 11 to 13.4) or is older than 20: skipped.
  const bad = mkdtempSync(join(tmpdir(), 'cfx-craft-badnode-'));
  try {
    const broken = join(bad, 'node');
    writeFileSync(broken, '#!/bin/sh\nexit 1\n');
    chmodSync(broken, 0o755);
    const r = run(broken);
    assert.notEqual(r.stdout.trim(), broken, 'a Node that fails the check is not used');
    if (r.status === 0) assert.equal(spawnSync(r.stdout.trim(), ['-e', 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)']).status, 0, 'the one used runs');
    else assert.equal(r.status, 127);
    // A Node that runs but is older than 20 (this one says 18.20.4): skipped too.
    writeFileSync(join(bad, 'v18.cjs'), "Object.defineProperty(process, 'versions', { value: Object.assign({}, process.versions, { node: '18.20.4' }) });\n");
    const old = join(bad, 'node18');
    writeFileSync(old, `#!/bin/sh\nexec '${process.execPath}' -r '${join(bad, 'v18.cjs')}' "$@"\n`);
    chmodSync(old, 0o755);
    assert.equal(spawnSync(old, ['-p', 'process.versions.node'], { encoding: 'utf8' }).stdout.trim(), '18.20.4', 'the stand-in says 18');
    assert.notEqual(run(old).stdout.trim(), old, 'a Node older than 20 is not used');
    // The path it prints is the path, backslashes and all (/bin/sh's echo would expand them).
    const odd = join(bad, 'C:\\node\\tools');
    mkdirSync(odd);
    writeFileSync(join(odd, 'node'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(odd, 'node'), 0o755);
    assert.equal(run(join(odd, 'node')).stdout, join(odd, 'node') + '\n');
    // Last, a login shell's Node (~/.zprofile), checked the same way: here with no usual places.
    const home = join(bad, 'home'), bin = join(bad, 'bin');
    mkdirSync(home); mkdirSync(bin);
    writeFileSync(join(home, '.zprofile'), `export PATH='${bin}':"$PATH"\n`);
    const login = () => spawnSync('/bin/sh', ['-c', appNodeSearch('/nowhere/node', [])], { encoding: 'utf8', env: Object.assign({}, process.env, { HOME: home, ZDOTDIR: home }) });
    writeFileSync(join(bin, 'node'), '#!/bin/sh\nexit 1\n');
    chmodSync(join(bin, 'node'), 0o755);
    const none = login();
    assert.equal(none.status, 127, 'the login shell\'s Node fails the check: none ' + none.stdout);
    writeFileSync(join(bin, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`);
    const found = login();
    assert.equal(found.status, 0);
    assert.equal(found.stdout, join(bin, 'node') + '\n', 'the login shell\'s Node, when it runs');
  } finally { rmSync(bad, { recursive: true, force: true }); }

  // The start script itself, with a stand-in for Node that writes down how it was started.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cfx-craft-start-')));
  try {
    const node = join(dir, "o'neil's node");
    // A stand-in for Node: it passes the search's check (-e: runs, 20 or newer), then writes down its arguments.
    writeFileSync(node, '#!/bin/sh\nif [ "$1" = "-e" ]; then exit 0; fi\nfor a in "$@"; do printf \'%s\\n\' "$a"; done > "$CFX_ARGS.tmp" && mv "$CFX_ARGS.tmp" "$CFX_ARGS"\n');
    chmodSync(node, 0o755);
    const own = join(dir, 'Resources', 'chimerafx');
    mkdirSync(join(own, 'craft'), { recursive: true });
    const start = (search, home, args) => {
      writeFileSync(join(own, 'start'), search ? appStartScript(node, search) : appStartScript(node));
      return spawnSync('/bin/sh', [join(own, 'start'), ...args], { encoding: 'utf8', env: Object.assign({}, process.env, { HOME: home, CFX_ARGS: join(dir, 'args.txt') }) });
    };
    const home = join(dir, 'home');
    const photo = join(dir, "pics/o'neil's \"best\" photo.tif");
    const r = start(null, home, ['edit', photo]);
    assert.equal(r.status, 0, r.stderr);
    await until(() => existsSync(join(dir, 'args.txt')), 10000, 'the bridge starts');
    assert.deepEqual(readFileSync(join(dir, 'args.txt'), 'utf8').split('\n').slice(0, -1), [join(own, 'craft', 'chimerafx-craft.mjs'), '--gui', 'edit', photo]);
    assert.ok(existsSync(join(home, 'Library', 'Logs', 'ChimeraFX', 'Craft.log')), 'its output goes to ~/Library/Logs/ChimeraFX/Craft.log');
    rmSync(join(dir, 'args.txt'));
    // No Node: 127, and nothing started (the app then says so).
    const none = start('exit 127', home, ['photocraft']);
    assert.equal(none.status, 127);
    // No log folder: 1 (the app shows the status).
    const nolog = start(null, '/dev/null/home', ['photocraft']);
    assert.equal(nolog.status, 1);
    await new Promise((res) => setTimeout(res, 300));
    assert.ok(!existsSync(join(dir, 'args.txt')), 'no bridge without Node or a log');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('craft app: its program asks PhotoCraft Layer, Image File… or Cancel when double-clicked, opens the files it is given, and runs the start script', () => {
  const m = readFileSync(APP_SOURCE, 'utf8');
  for (const s of ['openURLs:', 'applicationDidFinishLaunching:', '@"photocraft"', '@"edit"', 'resourcePath stringByAppendingPathComponent:@"chimerafx"]',
    '[own stringByAppendingPathComponent:@"start"]', '@"/bin/sh"', 'status == 127',
    'UTTypePNG, UTTypeTIFF, UTTypeJPEG', 'needs Node.js 20 or newer', 'Edit in Other Editor', '[App() terminate:nil]']) assert.ok(m.includes(s), s);
  // LightCraft's setting as LightCraft 0.22.0 names it: a text box, Other editor, in Settings… › General
  // (not "LightCraft › Settings › External Editor", as until 0.2.10).
  const informative = /alert\.informativeText = ((?:\s*@"(?:[^"\\]|\\.)*")+);/.exec(m)[1].match(/@"((?:[^"\\]|\\.)*)"/g).map((s) => s.slice(2, -1)).join('');
  assert.ok(informative.includes('\\n\\nTo edit photos from LightCraft, type ChimeraFX Studio as the Other editor in LightCraft › Settings… › General ' +
    'and choose sRGB below it, then use Photo › Edit In › Edit in Other Editor.'), informative);
  assert.ok(!m.includes('External Editor'), 'no "External Editor" setting: LightCraft has none');
  // NSApp and sharedApplication are __kindof NSApplication *: the compiler doesn't always check what
  // is sent to them against macOS 11, so only App() names the application.
  const code = m.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /\bNSApp\b/, 'App(), not NSApp');
  assert.equal((code.match(/\bsharedApplication\b/g) || []).length, 1, 'sharedApplication only in App()');
  // Opened with files: each one edited, by its path, and no dialog; double-clicked: the dialog; then quit.
  assert.match(code, /openURLs:\(NSArray<NSURL \*> \*\)urls \{\s*self\.openedFiles = YES;/);
  assert.match(code, /if \(url\.isFileURL\) \[self start:@\[ @"edit", url\.path \]\];/);
  assert.match(code, /if \(!self\.openedFiles\) \[self ask\];\s*\[App\(\) terminate:nil\];/);
  assert.match(code, /\} else if \(choice == NSAlertSecondButtonReturn\) \{/, 'Cancel (the third button) starts nothing');
  assert.match(code, /for \(NSURL \*url in urls\) \{\s*if \(self\.stopped\) break;/, 'nothing can start: one message, not one per file');
  // Every way start: fails says so through cannotStart:, which stops the rest.
  const start = /- \(BOOL\)start:[\s\S]*?\n\}\n/.exec(code)[0];
  assert.doesNotMatch(start, /\[self tell:/, 'start: says why through cannotStart:');
  assert.equal((start.match(/\[self cannotStart:/g) || []).length, 4, 'missing files, no launch, no Node.js, another status');
  assert.match(code, /- \(void\)cannotStart:\(NSString \*\)text \{\s*self\.stopped = YES;\s*\[self tell:text\];/);
  // Its files are checked before /bin/sh runs: sh exits 127 for a missing script too, which means no Node.js.
  assert.ok(start.indexOf('isReadableFileAtPath:') > 0 && start.indexOf('isReadableFileAtPath:') < start.indexOf('[NSTask new]'), 'files checked first');
  assert.match(start, /for \(NSString \*file in @\[ script, \[own stringByAppendingPathComponent:@"craft\/chimerafx-craft\.mjs"\] \]\)/, 'start and the bridge');
  // The app is compiled with these flags (the build's command, not just the probe below).
  assert.match(readFileSync(join(ROOT, 'scripts', 'build-craft.mjs'), 'utf8'),
    /tool\('\/usr\/bin\/xcrun', \['clang', \.\.\.APP_CFLAGS, '-o', join\(contents, 'MacOS', APP_EXECUTABLE\), APP_SOURCE,/);
  // The buttons as the AppleScript had them: PhotoCraft Layer the default (Return), Cancel on Esc.
  const order = ['@"PhotoCraft Layer"', '@"Image File…"', '@"Cancel"'].map((b) => m.indexOf('addButtonWithTitle:' + b));
  assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], 'addButtonWithTitle: PhotoCraft Layer, Image File…, Cancel');
});

test('craft app: anything newer than macOS 11 in its program fails the build unless guarded', { skip: !MAC && 'macOS with the Command Line Tools only' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-craft-cc-'));
  try {
    const cc = (src) => {
      writeFileSync(join(dir, 'x.m'), '#import <Cocoa/Cocoa.h>\nint main(void) {\n' + src + '\n  return 0;\n}\n');
      return spawnSync('/usr/bin/xcrun', ['clang', ...APP_CFLAGS, '-o', join(dir, 'x'), join(dir, 'x.m'), '-framework', 'Cocoa'], { encoding: 'utf8' });
    };
    // A property and a class of macOS 12, the property on a typed receiver as the program's App().
    // (An SDK older than 12 has nothing newer than 11 to try.)
    const sdk = spawnSync('/usr/bin/xcrun', ['--show-sdk-version'], { encoding: 'utf8' }).stdout.trim();
    if (parseInt(sdk, 10) < 12) return;
    const app = '  NSApplication *app = NSApplication.sharedApplication;\n';
    const bare = cc(app + '  (void)app.protectedDataAvailable;');
    assert.notEqual(bare.status, 0);
    assert.match(bare.stderr, /'isProtectedDataAvailable' is only available on macOS 12\.0 or newer/);
    const cls = cc('  NSTextLayoutManager *m = [NSTextLayoutManager new]; (void)m;');
    assert.match(cls.stderr, /'NSTextLayoutManager' is only available on macOS 12\.0 or newer/);
    const guarded = cc(app + '  if (@available(macOS 12.0, *)) (void)app.protectedDataAvailable;');
    assert.equal(guarded.status, 0, guarded.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('craft build: ChimeraFX Studio.app is its own program for Apple silicon and Intel on macOS 11 or newer, signed, with the bridge, the Studio and the icon', { skip: !MAC && 'macOS with the Command Line Tools only' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-craft-app-'));
  try {
    const r = buildCraft({ out: dir, skipBuild: true, app: true });
    assert.equal(r.app, join(dir, APP_NAME));
    const contents = join(r.app, 'Contents'), own = join(contents, 'Resources', 'chimerafx');
    // Both Macs, built for macOS 11 (0.2.9's applet program was built for 26.5 on Apple silicon: the build Mac's).
    const exe = join(contents, 'MacOS', APP_EXECUTABLE);
    assert.deepEqual(machoMinOS(readFileSync(exe)).map((s) => s.arch + ' ' + s.minos).sort(), ['arm64 ' + APP_MIN_MACOS, 'x86_64 ' + APP_MIN_MACOS]);
    // Info.plist: valid, the app's name, id and version, the minimum, the icon, any file.
    const plist = join(contents, 'Info.plist');
    assert.equal(spawnSync('/usr/bin/plutil', ['-lint', plist]).status, 0);
    const info = readPlist(plist);
    assert.equal(info.CFBundleIdentifier, APP_ID);
    assert.equal(info.CFBundleExecutable, APP_EXECUTABLE);
    assert.equal(info.CFBundleName, 'ChimeraFX Studio');
    assert.equal(info.CFBundlePackageType, 'APPL');
    assert.equal(info.CFBundleShortVersionString, VERSION);
    assert.equal(info.CFBundleVersion, VERSION);
    assert.equal(info.LSMinimumSystemVersion, APP_MIN_MACOS);
    assert.equal(info.CFBundleIconFile, APP_ICON);
    assert.deepEqual(info.CFBundleDocumentTypes, DOC_TYPES);
    assert.equal(readFileSync(join(contents, 'PkgInfo'), 'utf8'), 'APPL????');
    // The icon: every size of the set, up to 1024 px (ic10).
    const icns = readFileSync(join(contents, 'Resources', APP_ICON + '.icns'));
    assert.equal(icns.toString('latin1', 0, 4), 'icns');
    const types = [];
    for (let o = 8; o + 8 <= icns.length;) { const n = icns.readUInt32BE(o + 4); types.push(icns.toString('latin1', o, o + 4)); if (n < 8) break; o += n; }
    for (const t of ['ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14']) assert.ok(types.includes(t), t + ' in ' + types.join(' '));
    assert.ok(['ic04', 'icp4', 'is32'].some((t) => types.includes(t)), '16 px in ' + types.join(' '));
    assert.ok(['ic05', 'icp5', 'il32'].some((t) => types.includes(t)), '32 px in ' + types.join(' '));
    // Nothing of the AppleScript applet it replaces.
    for (const gone of ['Resources/Scripts', 'Resources/droplet.icns', 'Resources/droplet.rsrc', 'Resources/Assets.car', 'MacOS/droplet']) assert.ok(!existsSync(join(contents, gone)), gone);
    // The bridge, the Studio and the start script; the bridge starts from inside the bundle.
    assert.ok(existsSync(join(own, 'craft', 'chimerafx-craft.mjs')));
    assert.ok(existsSync(join(own, 'craft', 'chimerafx-engine.js')));
    assert.ok(existsSync(join(own, 'studio', 'index.html')));
    // The app is moved out of its folder: the licenses are inside it as well.
    for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) assert.ok(readFileSync(join(own, 'studio', f)).equals(readFileSync(join(ROOT, f))), f);
    assert.equal(readFileSync(join(own, 'start'), 'utf8'), appStartScript(r.node));
    const v = spawnSync(r.node, [join(own, 'craft', 'chimerafx-craft.mjs'), '--version'], { encoding: 'utf8' });
    assert.equal(v.status, 0, v.stderr);
    assert.equal(v.stdout.trim(), VERSION);
    const sig = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', r.app], { encoding: 'utf8' });
    assert.equal(sig.status, 0, sig.stderr);
    assert.ok(existsSync(join(dir, LAUNCHER)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('craft app: its Info.plist and compiler flags (any platform): both Macs, macOS 11, PNG, TIFF and JPEG for Open With and any file, the version', () => {
  assert.equal(APP_MIN_MACOS, '11.0', "ArtCraft's apps' minimum (PhotoCraft 0.23.1, LightCraft 0.22.0, EffectCraft 0.26.0)");
  for (const f of ['-mmacosx-version-min=' + APP_MIN_MACOS, '-Werror', '-Werror=unguarded-availability', '-Werror=unguarded-availability-new', '-fobjc-arc']) {
    assert.ok(APP_CFLAGS.includes(f), f);
  }
  for (const a of ['arm64', 'x86_64']) assert.ok(APP_CFLAGS.some((f, i) => f === '-arch' && APP_CFLAGS[i + 1] === a), '-arch ' + a);
  const x = appInfoPlist('9.8.7');
  for (const [k, v] of [['CFBundleExecutable', APP_EXECUTABLE], ['CFBundleIdentifier', APP_ID], ['CFBundlePackageType', 'APPL'], ['CFBundleShortVersionString', '9.8.7'],
    ['CFBundleVersion', '9.8.7'], ['LSMinimumSystemVersion', APP_MIN_MACOS], ['CFBundleIconFile', APP_ICON], ['NSPrincipalClass', 'NSApplication']]) {
    assert.ok(x.includes(`<key>${k}</key>\n\t<string>${v}</string>`), k);
  }
  const types = /<key>CFBundleDocumentTypes<\/key>\s*<array>([\s\S]*?)<\/array>\s*<key>CFBundleExecutable<\/key>/.exec(x);
  assert.ok(types, 'CFBundleDocumentTypes');
  assert.deepEqual(types[1].match(/<dict>[\s\S]*?<\/dict>/g).map((d) => d.replace(/\s+/g, '')), [
    '<dict><key>CFBundleTypeName</key><string>Image</string><key>CFBundleTypeRole</key><string>Editor</string><key>LSHandlerRank</key><string>Alternate</string>' +
      '<key>LSItemContentTypes</key><array><string>public.png</string><string>public.tiff</string><string>public.jpeg</string></array></dict>',
    '<dict><key>CFBundleTypeExtensions</key><array><string>*</string></array><key>CFBundleTypeOSTypes</key><array><string>****</string></array><key>CFBundleTypeRole</key><string>Viewer</string></dict>',
  ]);
  // The same images as the Image File… panel (UTTypePNG, UTTypeTIFF, UTTypeJPEG).
  assert.deepEqual(APP_IMAGE_TYPES, ['public.png', 'public.tiff', 'public.jpeg']);
  assert.ok(readFileSync(APP_SOURCE, 'utf8').includes('allowedContentTypes = @[ UTTypePNG, UTTypeTIFF, UTTypeJPEG ]'));
  if (process.platform === 'darwin') {
    const dir = mkdtempSync(join(tmpdir(), 'cfx-craft-plist-'));
    try {
      writeFileSync(join(dir, 'Info.plist'), x);
      assert.equal(spawnSync('/usr/bin/plutil', ['-lint', join(dir, 'Info.plist')]).status, 0, 'a valid plist');
      assert.deepEqual(readPlist(join(dir, 'Info.plist')).CFBundleDocumentTypes, DOC_TYPES);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('craft app: its icon at 16 px is the dark tile with the orange node (the mark is drawn larger, then shrunk)', () => {
  const px = appIcon(16);
  let luma = 0, n = 0, node = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 200) continue;
    luma += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; n++;
    if (px[i] === 0xfc && px[i + 1] === 0x8c && px[i + 2] === 0x45) node++;
  }
  assert.ok(luma / n < 100, 'mostly the dark tile, mean luma ' + (luma / n).toFixed(0) + ' (the mark overflowing the tile made it about 128)');
  assert.equal(node, 4, 'the node: 2 x 2 pixels of its own orange');
  const at = (x, y) => Array.from(px.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 4));
  for (const [x, y] of [[7, 8], [8, 8], [7, 9], [8, 9]]) assert.deepEqual(at(x, y), [0xfc, 0x8c, 0x45, 255], 'node at ' + x + ',' + y);
  for (const [x, y] of [[0, 0], [15, 0], [0, 15], [15, 15]]) assert.equal(at(x, y)[3], 0, 'transparent corner ' + x + ',' + y);
  // Its shape: the 64 px icon's coverage, 4 x 4 pixels at a time.
  const big = appIcon(64);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    let a = 0;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) a += big[((y * 4 + j) * 64 + x * 4 + i) * 4 + 3];
    const want = [[7, 8], [8, 8], [7, 9], [8, 9]].some(([nx, ny]) => nx === x && ny === y) ? 255 : Math.round(a / 16);
    assert.ok(Math.abs(at(x, y)[3] - want) <= 1, `alpha at ${x},${y}: ${at(x, y)[3]}, not ${want}`);
  }
});

test('npm run craft without the Command Line Tools: the folder and the command, without the app, and it says so', { skip: process.platform !== 'darwin' && 'macOS only' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-craft-noclt-'));
  try {
    const out = join(dir, 'craft');
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build-craft.mjs'), '--out', out, '--skip-build', '--no-check'],
      { encoding: 'utf8', env: Object.assign({}, process.env, { DEVELOPER_DIR: join(dir, 'no-tools') }), timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /left out: building it needs Apple's Command Line Tools \(xcode-select --install\)/);
    assert.ok(existsSync(join(out, LAUNCHER)), 'the command');
    assert.ok(!existsSync(join(out, APP_NAME)), 'no app');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
