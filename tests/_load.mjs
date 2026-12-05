// Loads the ChimeraFX engine into this Node process and returns the ChimeraFX namespace.
//
// Default: loads the built bundle dist/chimerafx-engine.js (npm test builds it first).
// Isolated mode: CFX_ONLY="20-color.js,30-film.js" loads engine/src/core/* plus only
// the listed tool files straight from source — lets several people work on different
// tool files at once without breaking each other's test runs — and the built-in LUTs
// (engine/src/luts/*; a built-in whose tools are not loaded just doesn't resolve).
// (The old variable name, GFXR_ONLY, is still read.)
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function srcFiles(dir) {
  return readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.js')).sort().map((f) => join(ROOT, dir, f));
}

/** The tool files named by CFX_ONLY (or the old GFXR_ONLY); empty when the full bundle is used. */
export function isolatedFiles() {
  return (process.env.CFX_ONLY || process.env.GFXR_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
}

export function loadEngine() {
  if (globalThis.ChimeraFX && globalThis.ChimeraFX.__loaded) return globalThis.ChimeraFX;
  const only = isolatedFiles();
  if (only.length) {
    const files = [
      ...srcFiles('engine/src/core'),
      ...srcFiles('engine/src/tools').filter((f) => only.some((o) => f.endsWith('/' + o))),
      ...srcFiles('engine/src/luts'),
    ];
    for (const f of files) vm.runInThisContext(readFileSync(f, 'utf8'), { filename: f });
  } else {
    const code = readFileSync(join(ROOT, 'dist/chimerafx-engine.js'), 'utf8');
    vm.runInThisContext(code, { filename: 'chimerafx-engine.js' });
  }
  globalThis.ChimeraFX.__loaded = true;
  return globalThis.ChimeraFX;
}

/** Synthetic test scene: sky gradient, warm "skin" patch, saturated chips, black/white bars. */
export function makeScene(LS, w = 192, h = 108) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const u = x / (w - 1), v = y / (h - 1);
      let r = 40 + 150 * (1 - v), g = 90 + 120 * (1 - v), b = 160 + 90 * (1 - v);   // sky
      if (v > 0.6) { r = 70 + 40 * u; g = 60 + 30 * u; b = 40; }                     // ground
      const dx = u - 0.5, dy = v - 0.45;
      if (dx * dx * 3 + dy * dy * 5 < 0.02) { r = 222; g = 170; b = 140; }           // skin-ish patch
      if (Math.abs(u - 0.8) < 0.03 && v < 0.3) { r = 255; g = 250; b = 235; }        // bright light source
      if (v > 0.85) {                                                                  // color chips
        const k = Math.min(7, Math.floor(u * 8));
        const chips = [[255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [255, 0, 255], [0, 0, 0], [255, 255, 255]];
        [r, g, b] = chips[k];
      }
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

export function maxAbsDiff(a, b) {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

/** Mean absolute difference in display space between two LS.Images of equal size. */
export function meanDisplayDiff(LS, a, b) {
  let s = 0;
  for (let i = 0; i < a.rgb.length; i++) s += Math.abs(LS.color.encode01(a.rgb[i]) - LS.color.encode01(b.rgb[i]));
  return s / a.rgb.length;
}
