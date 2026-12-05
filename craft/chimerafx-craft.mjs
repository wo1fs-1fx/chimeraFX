#!/usr/bin/env node
/*
 * ChimeraFX for ArtCraft's Craft apps (docs/CRAFT.md). Starts the bridge (craft/bridge.mjs) and
 * opens ChimeraFX Studio in a browser window, on:
 *
 *   chimerafx-craft photocraft [--port P --token-file F --folder D]
 *       the active layer of the document open in PhotoCraft. Apply renders the look at full
 *       size and adds it as a layer "ChimeraFX · <look>", clipped to the layer, Strength as its
 *       opacity. ChimeraFX connects to a PhotoCraft that lets agents connect (newer builds:
 *       Edit › Preferences › AI Integrations), or starts PhotoCraft itself so that it can connect
 *       (PhotoCraft 0.23.1 has no such setting; craft/photocraft-launch.mjs).
 *   chimerafx-craft edit <image file>
 *       an image file (PNG, TIFF; JPEG on macOS): Apply writes the look into the file. This is
 *       what LightCraft's Edit in Other Editor, VectorCraft's Edit Original and linked images
 *       use (ChimeraFX Studio.app runs this).
 *
 * Options: --no-open (print the address instead of opening a window), --gui (report a failure
 * in a dialog, for the macOS app), --version. The bridge quits a little after its Studio
 * window closes: at once when the window says so, else when its pings (every minute) have
 * stopped for 5 minutes.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { startBridge, openWindow } from './bridge.mjs';
import { loadEngine } from './render.mjs';
import { fileAdapter, formatOf } from './file-editor.mjs';
import { photocraftAdapter } from './photocraft.mjs';
import { resolvePhotoCraft } from './photocraft-launch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const QUIET_MS = Number(process.env.CHIMERAFX_BRIDGE_QUIET_MS) || 5 * 60 * 1000;   // no ping, no request
const BYE_GRACE_MS = Number(process.env.CHIMERAFX_BRIDGE_BYE_MS) || 20000;
const TICK_MS = 15000;

/** The Studio's files: $CHIMERAFX_STUDIO, ../studio (the built folder), ../dist/builder (this checkout). */
export function studioDir(env = process.env) {
  const c = [env.CHIMERAFX_STUDIO, join(HERE, '..', 'studio'), join(HERE, '..', 'dist', 'builder')].filter(Boolean);
  return c.find((d) => existsSync(join(d, 'index.html'))) || null;
}

/** Where the bridge keeps My Looks and the Studio's settings for the Craft apps. */
export function storageDir(env = process.env, platform = process.platform) {
  if (env.CHIMERAFX_CRAFT_STORAGE) return env.CHIMERAFX_CRAFT_STORAGE;
  const home = env.HOME || homedir();
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'ChimeraFX', 'Craft');
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'ChimeraFX', 'Craft');
  const xdg = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, '.config');
  return join(xdg, 'chimerafx', 'craft');
}

function version() {
  try { return JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8')).version; } catch (e) { /* the checkout's */ }
  try { return JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8')).version; } catch (e) { return ''; }
}

function parse(argv) {
  const o = { cmd: null, file: null, port: null, tokenFile: null, folder: null, open: true, gui: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-open') o.open = false;
    else if (a === '--gui') o.gui = true;
    else if (a === '--port') o.port = Number(argv[++i]);
    else if (a === '--token-file') o.tokenFile = argv[++i];
    else if (a === '--folder') o.folder = resolve(String(argv[++i] || ''));
    else if (a === '--version') o.cmd = 'version';
    else if (a === '--help' || a === '-h') o.cmd = 'help';
    else if (!o.cmd) o.cmd = a;
    else if (o.cmd === 'edit' && !o.file) o.file = a;
    else throw new Error(`unexpected argument "${a}"`);
  }
  return o;
}

const HELP = `ChimeraFX for ArtCraft's Craft apps

  chimerafx-craft photocraft      ChimeraFX Studio on PhotoCraft's active layer
  chimerafx-craft edit <file>     ChimeraFX Studio on an image file (PNG, TIFF, JPEG on macOS)

  --no-open    print the Studio's address instead of opening a window
  --port P --token-file F --folder D
               PhotoCraft started with --control P --control-token-file F and D as its
               --automation-read-root and --automation-write-root
  --version    print the version

See docs/CRAFT.md in the ChimeraFX project.
`;

/** A failure the person must see: a dialog with --gui on macOS, else standard error. */
function report(o, message) {
  process.stderr.write('ChimeraFX: ' + message + '\n');
  if (o.gui && process.platform === 'darwin') {
    const text = String(message).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    spawnSync('/usr/bin/osascript', ['-e', `display dialog "${text}" with title "ChimeraFX Studio" buttons {"OK"} default button "OK" with icon caution`], { stdio: 'ignore', timeout: 600000 });
  }
}

export async function main(argv = process.argv.slice(2)) {
  let o;
  try { o = parse(argv); } catch (e) { process.stderr.write(e.message + '\n\n' + HELP); return 64; }
  if (o.cmd === 'version') { process.stdout.write(version() + '\n'); return 0; }
  if (!o.cmd || o.cmd === 'help') { process.stdout.write(HELP); return o.cmd ? 0 : 64; }

  const log = (...a) => process.stderr.write('[ChimeraFX] ' + a.join(' ') + '\n');
  let LS;
  try { LS = loadEngine(); } catch (e) { report(o, e.message); return 1; }
  const studio = studioDir();
  if (!studio) { report(o, 'ChimeraFX Studio’s files were not found next to the bridge (run npm run build, or npm run craft).'); return 1; }

  let adapter;
  if (o.cmd === 'edit') {
    if (!o.file) { report(o, 'Which file? chimerafx-craft edit <image file>'); return 64; }
    const file = resolve(o.file);
    if (!existsSync(file)) { report(o, `${file} doesn’t exist.`); return 1; }
    if (!formatOf(file)) { report(o, `ChimeraFX can open PNG, TIFF and JPEG files, not ${file}.`); return 1; }
    adapter = fileAdapter(file, { LS });
  } else if (o.cmd === 'photocraft') {
    // Find a PhotoCraft ChimeraFX can connect to, or start one (craft/photocraft-launch.mjs);
    // fail early, in a dialog, when that isn't possible.
    let where;
    try { where = await resolvePhotoCraft({ port: o.port, tokenFile: o.tokenFile, folder: o.folder, storageDir: storageDir() }); } catch (e) { report(o, e.message); return 1; }
    if (where.how === 'launched') log(`started PhotoCraft so that ChimeraFX can connect (port ${where.port}); open an image there, then click Reload in the Studio`);
    adapter = photocraftAdapter({ LS, port: where.port, tokenFile: where.tokenFile, folder: where.folder, log });
  } else {
    process.stderr.write(`unknown command "${o.cmd}"\n\n` + HELP);
    return 64;
  }

  let byeTimer = null, bridge = null;
  const quit = async (why) => {
    log(why);
    try { if (adapter.close) await adapter.close(); } catch (e) { /* closing anyway */ }
    if (bridge) await bridge.close();
    process.exit(0);
  };
  const lutCache = new LS.LRU(48);
  bridge = await startBridge({
    adapter, studioDir: studio, storageDir: storageDir(), lutCache, log,
    onBye: () => {
      // The window closed or reloaded: a reload asks for /api/init again within moments.
      const at = Date.now();
      if (byeTimer) clearTimeout(byeTimer);
      byeTimer = setTimeout(() => { if (bridge.state.last <= at + 100) quit('the Studio window was closed'); }, BYE_GRACE_MS);
    },
  });
  // The window pings every minute while it is open. A tick much later than planned means the
  // computer slept: start counting again rather than quitting under a window that is still there.
  let lastTick = Date.now();
  setInterval(() => {
    const now = Date.now();
    if (now - lastTick > 3 * TICK_MS) bridge.state.last = now;
    lastTick = now;
    if (!bridge.state.busy && now - bridge.state.last > QUIET_MS) quit('the Studio window stopped answering (closed)');
  }, Math.min(TICK_MS, QUIET_MS)).unref();
  process.on('SIGINT', () => quit('stopped'));
  process.on('SIGTERM', () => quit('stopped'));
  log(`ChimeraFX Studio for ${o.cmd === 'edit' ? o.file : adapter.name}: ${bridge.url}`);
  if (o.open) log('opened in ' + openWindow(bridge.url));
  else process.stdout.write(bridge.url + '\n');
  return null;   // keep serving
}

// Real paths on both sides: the launcher may call this through a symlinked folder (/var → /private/var).
function isMain() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch (e) { return false; }
}

if (isMain()) {
  // exitCode, not exit(): output still queued on a pipe would be cut off.
  main().then((code) => { if (code !== null && code !== undefined) process.exitCode = code; }, (e) => {
    process.stderr.write('ChimeraFX: ' + (e && e.stack || e) + '\n');
    process.exitCode = 1;
  });
}
