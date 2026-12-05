// npm run craft (scripts/build-craft.mjs): dist/craft/ holds the command, the bridge, the engine
// and the Studio, and on macOS ChimeraFX Studio.app; the command starts from the built folder; a
// rebuild replaces only its own entries and refuses a folder that holds other files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { encodePNG } from '../craft/png.mjs';
import { buildCraft, BRIDGE_FILES, LAUNCHER, APP_NAME, APP_EXECUTABLE, launcherScript, appScript, appNodeSearch } from '../scripts/build-craft.mjs';

const MAC = process.platform === 'darwin' && existsSync('/usr/bin/osacompile');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('craft build: the folder, a command that starts from it, rebuilds that keep other files, and a foreign folder refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-craft-build-'));
  try {
    const out = join(dir, 'craft');
    const r = buildCraft({ out, skipBuild: true, app: false });
    for (const f of BRIDGE_FILES) assert.ok(existsSync(join(out, 'craft', f)), f);
    assert.ok(existsSync(join(out, 'craft', 'chimerafx-engine.js')));
    assert.ok(existsSync(join(out, 'studio', 'index.html')));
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

test('craft build: the command and the app script quote paths with spaces and quotes', () => {
  const sh = launcherScript("/Users/o'neil/My Node/bin/node");
  assert.ok(sh.includes(`NODE='/Users/o'\\''neil/My Node/bin/node'`));
  const as = appScript('/Apps/"Node"/node');
  assert.ok(as.includes('property nodePath : "/Apps/\\"Node\\"/node"'));
  assert.match(as, /on open theItems/);
  assert.match(as, /quoted form of/);
});

test('craft build: the app finds Node on another Mac too (the usual places, then a login shell), and says so when there is none', () => {
  const as = appScript('/Users/builder/.nvm/node');
  assert.match(as, /property nodeSearch : ".*\/opt\/homebrew\/bin\/node \/usr\/local\/bin\/node \/usr\/bin\/node/, 'the places the command also tries');
  assert.match(as, /set node to findNode\(\)/, 'the bridge starts with the Node found then');
  assert.match(as, /needs Node\.js 20 or newer/, 'no Node: a dialog, not a silent failure');
  const run = (p) => spawnSync('/bin/sh', ['-c', appNodeSearch(p)], { encoding: 'utf8' });
  // The build-time path first, quotes and all.
  const here = run(process.execPath);
  assert.equal(here.status, 0);
  assert.equal(here.stdout.trim(), process.execPath);
  // A path that is gone: another Node, or exit 127 (the app's dialog) when there is none.
  const gone = run("/nowhere/o'neil/node");
  if (gone.status === 0) assert.ok(statSync(gone.stdout.trim()).isFile(), 'prints a Node that exists: ' + gone.stdout);
  else assert.equal(gone.status, 127);
});

test('craft build: ChimeraFX Studio.app is a signed droplet that carries the bridge and the Studio', { skip: !MAC && 'macOS only' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-craft-app-'));
  try {
    const r = buildCraft({ out: dir, skipBuild: true, app: true });
    assert.equal(r.app, join(dir, APP_NAME));
    const res = join(r.app, 'Contents', 'Resources', 'chimerafx');
    assert.ok(existsSync(join(res, 'craft', 'chimerafx-craft.mjs')));
    assert.ok(existsSync(join(res, 'craft', 'chimerafx-engine.js')));
    assert.ok(existsSync(join(res, 'studio', 'index.html')));
    const id = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', join(r.app, 'Contents', 'Info.plist')], { encoding: 'utf8' });
    assert.equal(id.stdout.trim(), 'io.github.wo1fs-1fx.chimerafx.studio');
    // macOS's privacy prompts name the app's program: it must not be osacompile's "droplet".
    const exe = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', join(r.app, 'Contents', 'Info.plist')], { encoding: 'utf8' });
    assert.equal(exe.stdout.trim(), APP_EXECUTABLE);
    assert.ok(existsSync(join(r.app, 'Contents', 'MacOS', APP_EXECUTABLE)));
    assert.ok(!existsSync(join(r.app, 'Contents', 'MacOS', 'droplet')));
    const sig = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', r.app], { encoding: 'utf8' });
    assert.equal(sig.status, 0, sig.stderr);
    // The app's bridge starts from inside the bundle (what its AppleScript runs).
    const v = spawnSync(r.node, [join(res, 'craft', 'chimerafx-craft.mjs'), '--version'], { encoding: 'utf8' });
    assert.equal(v.status, 0, v.stderr);
    assert.ok(existsSync(join(dir, LAUNCHER)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
