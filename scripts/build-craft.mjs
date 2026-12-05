#!/usr/bin/env node
/*
 * ChimeraFX for ArtCraft's Craft apps: builds dist/craft/ (docs/CRAFT.md).
 *
 *   dist/craft/
 *     chimerafx-craft            the command (POSIX shell script calling Node by absolute path):
 *                                  chimerafx-craft photocraft | chimerafx-craft edit <image>
 *     craft/                     the bridge (craft/*.mjs) and the engine bundle, unchanged
 *     studio/                    ChimeraFX Studio (dist/builder)
 *     ChimeraFX Studio.app       macOS only: the same, as an app that image apps can use as their
 *                                external editor (LightCraft's Edit in Other Editor, VectorCraft's
 *                                Edit Original, the Finder's Open With) and that opens the Studio on
 *                                PhotoCraft's active layer when double-clicked
 *     README.md
 *
 *   node scripts/build-craft.mjs [--out <dir>] [--node <path to node>] [--skip-build] [--no-app] [--no-check]
 *
 * A rebuild replaces only these entries; anything else in the folder stays. --out takes a new or
 * empty folder, or one an earlier build wrote.
 */
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { buildEngine, buildUI, prepareOutDir } from './build.mjs';
import { resolveNode } from './build-effectcraft.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const LAUNCHER = 'chimerafx-craft';
export const APP_NAME = 'ChimeraFX Studio.app';
export const BRIDGE_FILES = ['bridge.mjs', 'chimerafx-craft.mjs', 'craft-control.mjs', 'file-editor.mjs', 'photocraft.mjs', 'photocraft-launch.mjs', 'png.mjs', 'render.mjs', 'tiff.mjs'];
/** The app's program: macOS names the app by it in its privacy prompts ("… would like to access files in your Pictures folder"). */
export const APP_EXECUTABLE = 'ChimeraFX Studio';
/** What a build writes into its folder: a rebuild replaces these and nothing else. */
export const OUT_ENTRIES = [LAUNCHER, 'craft', 'studio', 'README.md', APP_NAME];

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const asq = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

/** The command: absolute Node first, then the usual install places, then PATH. */
export function launcherScript(nodePath) {
  return `#!/bin/sh
# ChimeraFX for ArtCraft's Craft apps (docs/CRAFT.md).
# Written by scripts/build-craft.mjs: rebuild with "npm run craft" instead of editing.
#   chimerafx-craft photocraft        ChimeraFX Studio on PhotoCraft's active layer
#   chimerafx-craft edit <image>      ChimeraFX Studio on an image file
NODE=${shq(nodePath)}
if [ ! -x "$NODE" ]; then
  for n in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    if [ -x "$n" ]; then NODE="$n"; break; fi
  done
fi
if [ ! -x "$NODE" ]; then NODE=$(command -v node 2>/dev/null); fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  echo "ChimeraFX: Node.js 20+ not found. Install it, then run: npm run craft" >&2
  exit 127
fi
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$NODE" "$DIR/craft/chimerafx-craft.mjs" "$@"
`;
}

/**
 * The shell code the app runs to find Node: the path found at build time, then the usual install
 * places (as the command does), then a login shell's PATH (an app gets none of the user's PATH).
 * Prints the path, or exits 127 when there is no Node.
 */
export function appNodeSearch(nodePath) {
  return `if [ -x ${shq(nodePath)} ]; then echo ${shq(nodePath)}; exit 0; fi; ` +
    'for n in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do if [ -x "$n" ]; then echo "$n"; exit 0; fi; done; ' +
    'n=$(/bin/zsh -lc \'command -v node\' 2>/dev/null); if [ -n "$n" ] && [ -x "$n" ]; then echo "$n"; exit 0; fi; exit 127';
}

/** The macOS app's AppleScript: a droplet for image files; double-click asks what to open. */
export function appScript(nodePath) {
  return `-- ChimeraFX Studio for ArtCraft's Craft apps (docs/CRAFT.md).
-- Written by scripts/build-craft.mjs: rebuild with "npm run craft" instead of editing.
property nodePath : ${asq(nodePath)}
property nodeSearch : ${asq(appNodeSearch(nodePath))}

on run
	set choice to button returned of (display dialog "Open ChimeraFX Studio on the active layer of the document open in PhotoCraft, or on an image file (Apply writes the look into the file)." & return & return & "To edit photos from LightCraft, choose this app in LightCraft › Settings › External Editor, then use Photo › Edit In › Edit in Other Editor." with title "ChimeraFX Studio" buttons {"Cancel", "Image File…", "PhotoCraft Layer"} default button "PhotoCraft Layer" cancel button "Cancel")
	if choice is "PhotoCraft Layer" then
		startBridge({"photocraft"})
	else
		set f to choose file with prompt "Open an image in ChimeraFX Studio:" of type {"public.png", "public.tiff", "public.jpeg"}
		startBridge({"edit", POSIX path of f})
	end if
end run

on open theItems
	repeat with f in theItems
		startBridge({"edit", POSIX path of f})
	end repeat
end open

on findNode()
	try
		return do shell script nodeSearch
	on error
		display dialog "ChimeraFX Studio needs Node.js 20 or newer. Install it (nodejs.org or Homebrew), then open ChimeraFX Studio again." with title "ChimeraFX Studio" buttons {"OK"} default button "OK" with icon caution
		error number -128
	end try
end findNode

on startBridge(args)
	set node to findNode()
	set res to POSIX path of (path to me) & "Contents/Resources/chimerafx/"
	set logDir to POSIX path of (path to library folder from user domain) & "Logs/ChimeraFX"
	set cmd to "mkdir -p " & quoted form of logDir & "; " & quoted form of node & " " & quoted form of (res & "craft/chimerafx-craft.mjs") & " --gui"
	repeat with a in args
		set cmd to cmd & " " & quoted form of (a as text)
	end repeat
	do shell script cmd & " >> " & quoted form of (logDir & "/Craft.log") & " 2>&1 &"
end startBridge
`;
}

/** Builds ChimeraFX Studio.app into `out` from the bridge in `craftDir` and the Studio in `studioDir` (macOS). */
export function buildApp(out, nodePath, craftDir, studioDir) {
  const app = join(out, APP_NAME);
  rmSync(app, { recursive: true, force: true });
  const tmp = mkdtempSync(join(tmpdir(), 'chimerafx-app-'));
  try {
    const src = join(tmp, 'ChimeraFX Studio.applescript');
    writeFileSync(src, appScript(nodePath));
    execFileSync('/usr/bin/osacompile', ['-o', app, src], { stdio: 'pipe' });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  const res = join(app, 'Contents', 'Resources', 'chimerafx');
  mkdirSync(res, { recursive: true });
  cpSync(craftDir, join(res, 'craft'), { recursive: true });
  cpSync(studioDir, join(res, 'studio'), { recursive: true });
  // Identify the app (so the Finder and the image apps show its name), then sign it again: its
  // contents changed after osacompile signed the applet. Its program is renamed from osacompile's
  // "droplet": macOS's privacy prompts name the program, not the app.
  const plist = join(app, 'Contents', 'Info.plist');
  const set = (key, value) => spawnSync('/usr/bin/plutil', ['-replace', key, '-string', value, plist], { stdio: 'ignore' });
  const stub = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', plist], { encoding: 'utf8' }).stdout.trim() || 'droplet';
  if (stub !== APP_EXECUTABLE) renameSync(join(app, 'Contents', 'MacOS', stub), join(app, 'Contents', 'MacOS', APP_EXECUTABLE));
  set('CFBundleExecutable', APP_EXECUTABLE);
  set('CFBundleIdentifier', 'io.github.wo1fs-1fx.chimerafx.studio');
  set('CFBundleName', 'ChimeraFX Studio');
  set('CFBundleDisplayName', 'ChimeraFX Studio');
  spawnSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'ignore' });
  return app;
}

/** Builds the folder; returns { out, launcher, node, app }. */
export function buildCraft({ out = join(ROOT, 'dist', 'craft'), node, skipBuild = false, app = process.platform === 'darwin' } = {}) {
  if (!skipBuild) { buildEngine(); buildUI(); }
  const engine = join(ROOT, 'dist', 'chimerafx-engine.js');
  const studio = join(ROOT, 'dist', 'builder');
  if (!existsSync(engine) || !existsSync(join(studio, 'index.html'))) throw new Error('dist/chimerafx-engine.js or dist/builder is missing (run: npm run build)');
  const nodePath = resolveNode(node);
  prepareOutDir(out, OUT_ENTRIES, LAUNCHER, 'npm run craft');
  const craftDir = join(out, 'craft');
  mkdirSync(craftDir, { recursive: true });
  for (const f of BRIDGE_FILES) copyFileSync(join(ROOT, 'craft', f), join(craftDir, f));
  copyFileSync(engine, join(craftDir, 'chimerafx-engine.js'));
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  writeFileSync(join(craftDir, 'package.json'), JSON.stringify({ name: 'chimerafx-craft', version: pkg.version, private: true, type: 'module' }, null, 2) + '\n');
  cpSync(studio, join(out, 'studio'), { recursive: true });
  copyFileSync(join(ROOT, 'craft', 'README.md'), join(out, 'README.md'));
  const launcher = join(out, LAUNCHER);
  writeFileSync(launcher, launcherScript(nodePath));
  chmodSync(launcher, 0o755);
  const appPath = app ? buildApp(out, nodePath, craftDir, join(out, 'studio')) : null;
  return { out, launcher, node: nodePath, app: appPath };
}

async function main(argv) {
  const out = arg(argv, '--out');
  const r = buildCraft({ out: out ? resolve(out) : undefined, node: arg(argv, '--node'), skipBuild: argv.includes('--skip-build'), app: process.platform === 'darwin' && !argv.includes('--no-app') });
  const shown = relative(process.cwd(), r.out) || '.';
  console.log(`craft: ${shown} (Node: ${r.node})${r.app ? `\n  app: ${relative(process.cwd(), r.app)}` : ''}`);
  if (!argv.includes('--no-check')) {
    const v = spawnSync(r.launcher, ['--version'], { encoding: 'utf8', timeout: 30000 });
    if (v.status !== 0) throw new Error(`${LAUNCHER} --version failed: ${(v.stderr || v.stdout || '').trim()}`);
    console.log(`checked: ${LAUNCHER} ${v.stdout.trim()} starts`);
  }
  console.log(`
PhotoCraft: in PhotoCraft turn on Edit › Preferences › AI Integrations (or ArtCraft Launcher ›
  Settings › AI agents › "Let AI agents use Craft apps"), select a layer, then run
    "${r.launcher}" photocraft${r.app ? `\n  or double-click ${APP_NAME} and choose PhotoCraft Layer.` : ''}
Image files (LightCraft's Edit in Other Editor, VectorCraft's Edit Original, linked images):
    "${r.launcher}" edit <image>${r.app ? `\n  or copy ${APP_NAME} to Applications and choose it as the app's external editor.` : ''}
See docs/CRAFT.md.`);
}

function isMain() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch (e) { return false; }
}

if (isMain()) {
  main(process.argv.slice(2)).catch((e) => { console.error('build-craft: ' + e.message); process.exit(1); });
}
