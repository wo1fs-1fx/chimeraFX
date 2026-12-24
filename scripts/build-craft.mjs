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
 *                                PhotoCraft's active layer when double-clicked. Its program
 *                                (craft/app/launcher.m) is compiled with Apple's Command Line Tools
 *                                for Apple silicon and Intel, macOS 11 or newer (APP_MIN_MACOS);
 *                                without the tools, npm run craft leaves the app out
 *     README.md, LICENSE, THIRD_PARTY_NOTICES.md
 *                                (the last two are in studio/ as well, and so in the app)
 *
 *   node scripts/build-craft.mjs [--out <dir>] [--node <path to node>] [--skip-build] [--no-app] [--no-check]
 *
 * A rebuild replaces only these entries; anything else in the folder stays. --out takes a new or
 * empty folder, or one an earlier build wrote.
 */
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { buildEngine, buildUI, copyLicenses, LICENSE_FILES, prepareOutDir } from './build.mjs';
import { resolveNode } from './build-effectcraft.mjs';
import { appIcon } from './icons.mjs';
import { encodePNG } from '../craft/png.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const LAUNCHER = 'chimerafx-craft';
export const APP_NAME = 'ChimeraFX Studio.app';
export const BRIDGE_FILES = ['bridge.mjs', 'chimerafx-craft.mjs', 'craft-control.mjs', 'file-editor.mjs', 'photocraft.mjs', 'photocraft-launch.mjs', 'png.mjs', 'render.mjs', 'tiff.mjs'];
/** The app's program: macOS names the app by it in its privacy prompts ("… would like to access files in your Downloads folder"). */
export const APP_EXECUTABLE = 'ChimeraFX Studio';
export const APP_ID = 'io.github.wo1fs-1fx.chimerafx.studio';
/**
 * The oldest macOS the app is built for: that of ArtCraft's apps (PhotoCraft 0.23.1, LightCraft 0.22.0
 * and EffectCraft 0.26.0 say 11.0). Until 0.2.9 the app was an AppleScript applet, whose program comes
 * from the Mac that builds it: on Apple silicon, 0.2.7's and 0.2.9's were built for macOS 26.5. macOS
 * doesn't refuse a program built for a newer version, so they probably opened on older ones too, but
 * nothing made sure of it.
 */
export const APP_MIN_MACOS = '11.0';
/** The app's program, compiled when the app is built. */
export const APP_SOURCE = join(ROOT, 'craft', 'app', 'launcher.m');
/** clang's flags for it: both Macs, APP_MIN_MACOS, and an error for anything newer that isn't guarded. */
export const APP_CFLAGS = ['-x', 'objective-c', '-fobjc-arc', '-O2', '-Wall', '-Werror', '-Werror=unguarded-availability',
  '-Werror=unguarded-availability-new', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=' + APP_MIN_MACOS];
/** The icon, Contents/Resources/<APP_ICON>.icns: scripts/icons.mjs's app icon at iconutil's sizes. */
export const APP_ICON = 'ChimeraFX';
export const APP_ICONSET = Object.freeze([['icon_16x16', 16], ['icon_16x16@2x', 32], ['icon_32x32', 32], ['icon_32x32@2x', 64],
  ['icon_128x128', 128], ['icon_128x128@2x', 256], ['icon_256x256', 256], ['icon_256x256@2x', 512], ['icon_512x512', 512], ['icon_512x512@2x', 1024]]);
/** What a build writes into its folder: a rebuild replaces these and nothing else. */
export const OUT_ENTRIES = [LAUNCHER, 'craft', 'studio', 'README.md', ...LICENSE_FILES, APP_NAME];

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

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
 * A Node counts only if it runs on this Mac and is 20 or newer: Node.js 24 and newer need macOS
 * 13.5, so the current one from nodejs.org or Homebrew doesn't run on macOS 11 to 13.4 (Node.js 22
 * does). Prints the path, or exits 127 when there is none (the app then says so). The path is
 * printed with printf: /bin/sh's echo would turn a backslash in it into something else. Each path
 * is tried once, also when the build-time path is one of the usual places.
 * (places: the usual places, for the tests.)
 */
export const APP_NODE_PLACES = Object.freeze(['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']);
export function appNodeSearch(nodePath, places = APP_NODE_PLACES) {
  return 'ok() { [ -x "$1" ] && "$1" -e \'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)\' >/dev/null 2>&1; }; ' +
    `for n in ${[...new Set([nodePath, ...places])].map(shq).join(' ')}; do if ok "$n"; then printf '%s\\n' "$n"; exit 0; fi; done; ` +
    'n=$(/bin/zsh -lc \'command -v node\' 2>/dev/null); if [ -n "$n" ] && ok "$n"; then printf \'%s\\n\' "$n"; exit 0; fi; exit 127';
}

/**
 * The app's start script (Contents/Resources/chimerafx/start), which its program runs with
 * "photocraft" or "edit <image>": finds Node (appNodeSearch) and starts the bridge in the background,
 * its output in ~/Library/Logs/ChimeraFX/Craft.log, then returns. Exits 127 when there is no Node.
 * (search: the shell code that prints Node's path, for the tests.)
 */
export function appStartScript(nodePath, search = appNodeSearch(nodePath)) {
  return `#!/bin/sh
# ChimeraFX Studio.app (docs/CRAFT.md): its program (craft/app/launcher.m) runs
#   start photocraft | start edit <image>
# which starts the bridge in the background, its output in ~/Library/Logs/ChimeraFX/Craft.log.
# Exits 127 when there is no Node.js: the app then says so.
# Written by scripts/build-craft.mjs: rebuild with "npm run craft" instead of editing.
NODE=$(${search}) || exit 127
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
LOGS="$HOME/Library/Logs/ChimeraFX"
mkdir -p "$LOGS" || exit 1
"$NODE" "$DIR/craft/chimerafx-craft.mjs" --gui "$@" >> "$LOGS/Craft.log" 2>&1 &
`;
}

/** The images the app is an editor for in the Finder's Open With (UTIs; its Image File… panel takes the same). */
export const APP_IMAGE_TYPES = Object.freeze(['public.png', 'public.tiff', 'public.jpeg']);

/** The app's Info.plist, for ChimeraFX's version. */
export function appInfoPlist(version) {
  const str = (k, v) => `\t<key>${k}</key>\n\t<string>${xml(v)}</string>\n`;
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n<dict>\n' +
    str('CFBundleDevelopmentRegion', 'en') +
    str('CFBundleDisplayName', 'ChimeraFX Studio') +
    // PNG, TIFF and JPEG, the images the bridge edits, as an alternative editor (never the default
    // app for them): the Finder's Open With lists an app only for the types it names, so the
    // wildcard below doesn't put it there. As PhotoCraft declares them.
    '\t<key>CFBundleDocumentTypes</key>\n\t<array>\n\t\t<dict>\n' +
    '\t\t\t<key>CFBundleTypeName</key>\n\t\t\t<string>Image</string>\n' +
    '\t\t\t<key>CFBundleTypeRole</key>\n\t\t\t<string>Editor</string>\n' +
    '\t\t\t<key>LSHandlerRank</key>\n\t\t\t<string>Alternate</string>\n' +
    '\t\t\t<key>LSItemContentTypes</key>\n\t\t\t<array>\n' + APP_IMAGE_TYPES.map((t) => `\t\t\t\t<string>${t}</string>\n`).join('') + '\t\t\t</array>\n' +
    '\t\t</dict>\n\t\t<dict>\n' +
    // And any file, as the AppleScript droplet took until 0.2.9 (dropped on the app, say): the bridge
    // says which it can't open.
    '\t\t\t<key>CFBundleTypeExtensions</key>\n\t\t\t<array>\n\t\t\t\t<string>*</string>\n\t\t\t</array>\n' +
    '\t\t\t<key>CFBundleTypeOSTypes</key>\n\t\t\t<array>\n\t\t\t\t<string>****</string>\n\t\t\t</array>\n' +
    '\t\t\t<key>CFBundleTypeRole</key>\n\t\t\t<string>Viewer</string>\n' +
    '\t\t</dict>\n\t</array>\n' +
    str('CFBundleExecutable', APP_EXECUTABLE) +
    str('CFBundleIconFile', APP_ICON) +
    str('CFBundleIdentifier', APP_ID) +
    str('CFBundleInfoDictionaryVersion', '6.0') +
    str('CFBundleName', 'ChimeraFX Studio') +
    str('CFBundlePackageType', 'APPL') +
    str('CFBundleShortVersionString', version) +
    str('CFBundleSignature', '????') +
    str('CFBundleVersion', version) +
    str('LSMinimumSystemVersion', APP_MIN_MACOS) +
    '\t<key>NSHighResolutionCapable</key>\n\t<true/>\n' +
    str('NSPrincipalClass', 'NSApplication') +
    '</dict>\n</plist>\n';
}

/**
 * Whether this Mac can build the app: Apple's Command Line Tools (or Xcode) with clang. Asked of
 * xcode-select first, because without the tools xcrun opens a window offering to install them.
 */
export function appCompiler() {
  if (process.platform !== 'darwin') return false;
  const dev = spawnSync('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8' });
  if (dev.status !== 0 || !dev.stdout.trim() || !existsSync(dev.stdout.trim())) return false;
  const cc = spawnSync('/usr/bin/xcrun', ['--find', 'clang'], { encoding: 'utf8' });
  return cc.status === 0 && !!cc.stdout.trim();
}

/** Draws the app icon at every size of APP_ICONSET and writes it as an .icns (iconutil). */
export function writeAppIcon(dest) {
  const tmp = mkdtempSync(join(tmpdir(), 'chimerafx-icon-'));
  try {
    const set = join(tmp, APP_ICON + '.iconset');
    mkdirSync(set);
    const drawn = new Map();
    for (const [name, size] of APP_ICONSET) {
      if (!drawn.has(size)) drawn.set(size, encodePNG({ width: size, height: size, depth: 8, data: appIcon(size, size >= 512 ? 2 : 4) }));
      writeFileSync(join(set, name + '.png'), drawn.get(size));
    }
    tool('/usr/bin/iconutil', ['-c', 'icns', '-o', dest, set], 'iconutil');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

/** Runs a build tool; its own message when it fails. */
function tool(cmd, args, what) {
  try { execFileSync(cmd, args, { stdio: 'pipe' }); } catch (e) {
    throw new Error(what + ' failed: ' + String((e.stderr && e.stderr.length ? e.stderr : e.message) || '').trim());
  }
}

/**
 * Builds ChimeraFX Studio.app into `out` (macOS, with the Command Line Tools): its program, compiled
 * from APP_SOURCE; Info.plist; the icon; and in Contents/Resources/chimerafx the bridge from
 * `craftDir`, the Studio from `studioDir` and the start script. Then signs it (ad hoc).
 */
export function buildApp(out, nodePath, craftDir, studioDir, version) {
  if (!appCompiler()) throw new Error(APP_NAME + " needs Apple's Command Line Tools to build: install them with xcode-select --install");
  const app = join(out, APP_NAME);
  rmSync(app, { recursive: true, force: true });
  const contents = join(app, 'Contents'), res = join(contents, 'Resources'), own = join(res, 'chimerafx');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  mkdirSync(own, { recursive: true });
  tool('/usr/bin/xcrun', ['clang', ...APP_CFLAGS, '-o', join(contents, 'MacOS', APP_EXECUTABLE), APP_SOURCE,
    '-framework', 'Cocoa', '-framework', 'UniformTypeIdentifiers'], 'compiling ' + relative(ROOT, APP_SOURCE));
  writeFileSync(join(contents, 'Info.plist'), appInfoPlist(version));
  writeFileSync(join(contents, 'PkgInfo'), 'APPL????');
  writeAppIcon(join(res, APP_ICON + '.icns'));
  cpSync(craftDir, join(own, 'craft'), { recursive: true });
  cpSync(studioDir, join(own, 'studio'), { recursive: true });
  writeFileSync(join(own, 'start'), appStartScript(nodePath));
  chmodSync(join(own, 'start'), 0o755);
  tool('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], 'signing ' + APP_NAME);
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
  copyLicenses(out);
  const launcher = join(out, LAUNCHER);
  writeFileSync(launcher, launcherScript(nodePath));
  chmodSync(launcher, 0o755);
  const appPath = app ? buildApp(out, nodePath, craftDir, join(out, 'studio'), pkg.version) : null;
  return { out, launcher, node: nodePath, app: appPath };
}

async function main(argv) {
  const out = arg(argv, '--out');
  let app = process.platform === 'darwin' && !argv.includes('--no-app');
  if (app && !appCompiler()) {
    app = false;
    console.warn(`craft: ${APP_NAME} left out: building it needs Apple's Command Line Tools (xcode-select --install). The ${LAUNCHER} command works without them.`);
  }
  const r = buildCraft({ out: out ? resolve(out) : undefined, node: arg(argv, '--node'), skipBuild: argv.includes('--skip-build'), app });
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
    "${r.launcher}" edit <image>${r.app ? `\n  or copy ${APP_NAME} to Applications and set it as the app's external editor.` : ''}
See docs/CRAFT.md.`);
}

function isMain() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch (e) { return false; }
}

if (isMain()) {
  main(process.argv.slice(2)).catch((e) => { console.error('build-craft: ' + e.message); process.exit(1); });
}
