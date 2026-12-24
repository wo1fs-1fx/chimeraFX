#!/usr/bin/env node
/*
 * ChimeraFX for EffectCraft: builds dist/effectcraft/, an external effect helper that is ready
 * to copy into EffectCraft's helpers/ folder (docs/EFFECTCRAFT.md).
 *
 *   dist/effectcraft/
 *     effectcraft-helper-chimerafx   launcher EffectCraft finds and starts (POSIX shell script)
 *     chimerafx-helper.mjs           the helper (effectcraft/chimerafx-helper.mjs)
 *     chimerafx-engine.js            the engine bundle, unchanged
 *     README.md
 *     LICENSE, THIRD_PARTY_NOTICES.md
 *
 * Apps opened from the Finder don't get your shell's PATH (no Homebrew, nvm...), so the
 * launcher calls Node by the absolute path found now. Rebuild after moving or removing Node.
 *
 *   node scripts/build-effectcraft.mjs [--out <dir>] [--node <path to node>]
 *                                      [--skip-engine-build] [--no-check] [--portable]
 *
 * --portable writes a launcher for another computer (a release): it doesn't fall back to this
 * build folder when the helper isn't next to it, so no path of this machine is written into it.
 *
 * A rebuild replaces only these files; anything else in the folder stays. --out takes a new
 * or empty folder, or one an earlier build wrote: a folder that holds other files and no
 * launcher is refused.
 */
import { spawn, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, openSync, closeSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync, accessSync, constants } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEngine, copyLicenses, LICENSE_FILES, prepareOutDir } from './build.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const LAUNCHER = 'effectcraft-helper-chimerafx';
const MIN_NODE_MAJOR = 20;

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

function isExecutable(p) {
  try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch (e) { return false; }
}

function nodeMajor(p) {
  try {
    const v = execFileSync(p, ['--version'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const m = /^v(\d+)\./.exec(v);
    return m ? Number(m[1]) : 0;
  } catch (e) { return 0; }
}

/**
 * An absolute path to Node >= 20: --node, $CHIMERAFX_NODE, the first `node` on PATH (a stable
 * link such as /opt/homebrew/bin/node, which survives upgrades), then the Node running this.
 */
export function resolveNode(explicit) {
  const candidates = [];
  if (explicit) candidates.push(resolve(explicit));
  if (process.env.CHIMERAFX_NODE) candidates.push(resolve(process.env.CHIMERAFX_NODE));
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (dir && isAbsolute(dir)) candidates.push(join(dir, process.platform === 'win32' ? 'node.exe' : 'node'));
  }
  candidates.push(process.execPath);
  for (const c of candidates) {
    if (isExecutable(c) && nodeMajor(c) >= MIN_NODE_MAJOR) return c;
  }
  throw new Error(`no Node.js ${MIN_NODE_MAJOR}+ found (pass --node /path/to/node)`);
}

const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

/** The launcher script: absolute Node first, then the usual install places, then PATH. */
export function launcherScript(nodePath, builtDir = null) {
  return `#!/bin/sh
# ChimeraFX effect helper for EffectCraft (docs/EFFECTCRAFT.md).
# Written by scripts/build-effectcraft.mjs: rebuild with "npm run effectcraft" instead of editing.
# EffectCraft starts this with --effectcraft-helper. Apps opened from the Finder don't see the
# shell's PATH, so Node is called by the absolute path found at build time.
NODE=${shq(nodePath)}
if [ ! -x "$NODE" ]; then
  for n in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    if [ -x "$n" ]; then NODE="$n"; break; fi
  done
fi
if [ ! -x "$NODE" ]; then NODE=$(command -v node 2>/dev/null); fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  echo "ChimeraFX helper: Node.js ${MIN_NODE_MAJOR}+ not found. Install it, then run: npm run effectcraft" >&2
  exit 127
fi
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
${builtDir ? `if [ ! -f "$DIR/chimerafx-helper.mjs" ]; then DIR=${shq(builtDir)}; fi` : 'if [ ! -f "$DIR/chimerafx-helper.mjs" ]; then echo "ChimeraFX helper: chimerafx-helper.mjs must be next to this launcher ($DIR)" >&2; exit 1; fi'}
exec "$NODE" "$DIR/chimerafx-helper.mjs" "$@"
`;
}

/** Starts the launcher like EffectCraft does and checks hello + describe; resolves to the effect count. */
export function selfCheck(launcher, timeoutMs = 60000) {
  return new Promise((resolvePromise, reject) => {
    const dir = mkdtempSync(join(tmpdir(), 'chimerafx-ec-check-'));
    const frames = join(dir, 'check.frames');
    closeSync(openSync(frames, 'w', 0o600));
    const child = spawn(launcher, ['--effectcraft-helper'], { stdio: ['pipe', 'pipe', 'pipe'], env: Object.assign({}, process.env, { EFFECTCRAFT_HELPER_STATE_DIR: dir }) });
    let out = '', err = '', step = 0, effects = 0, settled = false;
    const finish = (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch (x) { /* gone */ }
      rmSync(dir, { recursive: true, force: true });
      if (e) reject(new Error(e + (err.trim() ? '\n' + err.trim() : ''))); else resolvePromise(effects);
    };
    const timer = setTimeout(() => finish('the helper did not answer in time'), timeoutMs);
    child.on('error', (e) => finish(`can't start ${launcher}: ${e.message}`));
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => { if (step < 2) finish(`the helper exited (${code})`); });
    child.stdout.on('data', (d) => {
      out += d;
      let k;
      while ((k = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, k);
        out = out.slice(k + 1);
        const at = line.indexOf('@ec-helper ');
        if (at < 0) continue;
        let r;
        try { r = JSON.parse(line.slice(at + 11)); } catch (e) { return finish('unreadable reply: ' + line); }
        if (step === 0) {
          if (r.op !== 'hello' || r.version !== 1) return finish('unexpected hello reply: ' + line);
          step = 1;
          try { unlinkSync(frames); } catch (e) { /* as EffectCraft does on Unix */ }
          child.stdin.write('{"op":"describe"}\n');
        } else if (step === 1) {
          if (r.op !== 'effects' || !Array.isArray(r.effects) || !r.effects.length) return finish('unexpected describe reply: ' + line.slice(0, 200));
          effects = r.effects.length;
          step = 2;
          child.stdin.write('{"op":"shutdown"}\n');
          child.on('exit', () => finish(null));
        }
      }
    });
    child.stdin.write(JSON.stringify({ op: 'hello', version: 1, frames }) + '\n');
  });
}

/** The files buildEffectCraft writes into its folder: a rebuild replaces these and nothing else. */
export const HELPER_FILES = [LAUNCHER, 'chimerafx-helper.mjs', 'chimerafx-engine.js', 'README.md', ...LICENSE_FILES];

/**
 * Builds the helper folder; returns { out, launcher, node }. Only HELPER_FILES are replaced:
 * anything else in the folder stays. A folder that holds other files but no launcher (so it isn't
 * an earlier build) is refused (scripts/build.mjs prepareOutDir).
 */
export function buildEffectCraft({ out = join(ROOT, 'dist', 'effectcraft'), node, skipEngineBuild = false, portable = false } = {}) {
  const engine = join(ROOT, 'dist', 'chimerafx-engine.js');
  if (!skipEngineBuild) buildEngine();
  if (!existsSync(engine)) throw new Error('dist/chimerafx-engine.js is missing (run: node scripts/build.mjs)');
  const nodePath = resolveNode(node);
  prepareOutDir(out, HELPER_FILES, LAUNCHER, 'npm run effectcraft');
  copyFileSync(join(ROOT, 'effectcraft', 'chimerafx-helper.mjs'), join(out, 'chimerafx-helper.mjs'));
  copyFileSync(engine, join(out, 'chimerafx-engine.js'));
  copyFileSync(join(ROOT, 'effectcraft', 'README.md'), join(out, 'README.md'));
  copyLicenses(out);
  const launcher = join(out, LAUNCHER);
  writeFileSync(launcher, launcherScript(nodePath, portable ? null : resolve(out)));
  chmodSync(launcher, 0o755);
  return { out, launcher, node: nodePath };
}

function settingsHelpersDir() {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'EffectCraft', 'helpers');
  if (process.platform === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'EffectCraft', 'helpers');
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'effectcraft', 'helpers');
}

async function main(argv) {
  const out = arg(argv, '--out');
  const r = buildEffectCraft({ out: out ? resolve(out) : undefined, node: arg(argv, '--node'), skipEngineBuild: argv.includes('--skip-engine-build'), portable: argv.includes('--portable') });
  const shown = relative(process.cwd(), r.out) || '.';
  console.log(`effectcraft: ${shown} (Node: ${r.node})`);
  if (process.platform === 'win32') {
    console.log('Note: on Windows EffectCraft only starts helpers named *.exe; this launcher is a POSIX script (see docs/EFFECTCRAFT.md, Limits).');
  } else if (!argv.includes('--no-check')) {
    const n = await selfCheck(r.launcher);
    console.log(`checked: the helper starts and offers ${n} effects`);
  }
  const dest = join(settingsHelpersDir(), 'chimerafx');
  console.log(`
Install in EffectCraft (v0.26.0 or newer, desktop):
  1. Quit EffectCraft if it is open.
  2. Copy the folder into EffectCraft's helpers folder:
       mkdir -p "${dest}"
       cp -R "${r.out}/." "${dest}/"
  3. Start EffectCraft and choose Effect > Scan for Effect Helpers.
     The effects are listed in Effects & Presets under "ChimeraFX".
Rebuild (npm run effectcraft) and copy again after updating ChimeraFX or moving Node.`);
}

function isMain() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch (e) { return false; }
}

if (isMain()) {
  main(process.argv.slice(2)).catch((e) => { console.error('build-effectcraft: ' + e.message); process.exit(1); });
}
