// The ChimeraFX add-on for Blender (blender/chimerafx, docs/BLENDER.md), run inside a real
// Blender in background mode: blender/tests/test_addon.py renders small Workbench frames
// through the ChimeraFX node, checks that the node's own tone mapping matches Blender's AgX
// view, that a look comes out of the compositor exactly as cfx-render renders it, preview
// captures, Strength, the add-on's server (token, host check, storage, Apply), node removal,
// a missing engine and a saved and reopened .blend.
//
// Needs Blender 5.2 or newer ($BLENDER, or /Applications/Blender*.app) and cfx-render
// (npm run native:build); skipped without them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEngine } from './_load.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'native', 'build', 'cfx-render');

/** Blender's version as [major, minor, patch], or null. */
function blenderVersion(exe) {
  try {
    const out = execFileSync(exe, ['--version'], { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /Blender (\d+)\.(\d+)\.(\d+)/.exec(out);
    return m ? m.slice(1).map(Number) : null;
  } catch (e) { return null; }
}

/** The newest Blender >= 5.2: $BLENDER, else the apps in /Applications. */
export function findBlender() {
  const candidates = [];
  if (process.env.BLENDER) candidates.push(process.env.BLENDER);
  try {
    for (const app of readdirSync('/Applications')) {
      if (/^Blender.*\.app$/.test(app)) candidates.push(join('/Applications', app, 'Contents', 'MacOS', 'Blender'));
    }
  } catch (e) { /* not a Mac */ }
  let best = null;
  for (const exe of candidates) {
    if (!existsSync(exe)) continue;
    const v = blenderVersion(exe);
    if (!v || v[0] < 5 || (v[0] === 5 && v[1] < 2)) continue;
    if (!best || v[0] * 1e6 + v[1] * 1e3 + v[2] > best.v[0] * 1e6 + best.v[1] * 1e3 + best.v[2]) best = { exe, v };
  }
  return best;
}

const blender = findBlender();
const skip = !blender ? 'Blender 5.2 or newer not found (set $BLENDER)' : !existsSync(CLI) ? 'cfx-render not built (npm run native:build)' : false;

test('Blender add-on: node, tone mapping, cfx-render bake, preview, server, save and reopen (in Blender ' +
  (blender ? blender.v.join('.') : '?') + ')', { skip, timeout: 600000 }, () => {
  const LS = loadEngine();
  const out = mkdtempSync(join(tmpdir(), 'cfx-blender-'));
  try {
    const a = LS.look.create('Look A');
    for (const [type, params] of [['exposure', { stops: 0.3 }], ['contrast', {}], ['tealOrange', {}], ['glow', {}], ['vignette', {}], ['grain', {}]]) {
      LS.look.addTool(a, type, undefined, params);
    }
    const b = LS.look.create('Look B');
    for (const [type, params] of [['warmCool', {}], ['halation', {}], ['clarity', {}]]) LS.look.addTool(b, type, undefined, params);
    writeFileSync(join(out, 'a.cfxlook'), JSON.stringify(a));
    writeFileSync(join(out, 'b.cfxlook'), JSON.stringify(b));
    const run = spawnSync(blender.exe, ['-b', '--factory-startup', '--python-exit-code', '1',
      '--python', join(ROOT, 'blender', 'tests', 'test_addon.py'), '--',
      '--repo', ROOT, '--look', join(out, 'a.cfxlook'), '--look2', join(out, 'b.cfxlook'), '--out', out],
    { encoding: 'utf8', timeout: 540000, maxBuffer: 64 << 20 });
    const resultsPath = join(out, 'results.json');
    assert.ok(existsSync(resultsPath), 'Blender wrote no results:\n' + (run.stdout || '').slice(-4000) + (run.stderr || '').slice(-4000));
    const res = JSON.parse(readFileSync(resultsPath, 'utf8'));
    const report = res.results.map(([k, v]) => k + '  ' + (typeof v === 'string' ? v : JSON.stringify(v))).join('\n');
    assert.equal(res.failed, 0, report);
    assert.ok(res.total >= 9, 'every test ran (' + res.total + ')\n' + report);
    assert.equal(run.status, 0, 'Blender exit code\n' + report);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
