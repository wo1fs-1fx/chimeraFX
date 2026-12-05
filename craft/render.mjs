/*
 * Renders a ChimeraFX look on full-resolution pixels for the Craft bridge, the way the Photoshop
 * plugin's Apply does (photoshop/main.js, writeSingle): the engine bundle runs unchanged in this
 * Node process, display-referred 8 or 16-bit RGBA goes in and comes out at the same depth.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Where the engine bundle is looked for: $CHIMERAFX_ENGINE, next to this file, ../dist/. */
export function engineCandidates() {
  return [process.env.CHIMERAFX_ENGINE, join(HERE, 'chimerafx-engine.js'), join(HERE, '..', 'dist', 'chimerafx-engine.js')].filter(Boolean);
}

/** Loads the engine (a classic script) into this process once; returns the ChimeraFX namespace. */
export function loadEngine(path) {
  const ns = globalThis.ChimeraFX;
  if (ns && typeof ns.render === 'function' && typeof ns.listTools === 'function') return ns;
  const tried = path ? [path] : engineCandidates();
  for (const p of tried) {
    if (!existsSync(p)) continue;
    vm.runInThisContext(readFileSync(p, 'utf8'), { filename: p });
    if (globalThis.ChimeraFX && typeof globalThis.ChimeraFX.render === 'function') return globalThis.ChimeraFX;
    throw new Error(`${p} is not the ChimeraFX engine`);
  }
  throw new Error('the ChimeraFX engine (chimerafx-engine.js) was not found; looked in: ' + tried.join(', '));
}

/**
 * src: { width, height, depth: 8 | 16, data: RGBA at full scale 255 / 65535, straight alpha }.
 * Returns { width, height, depth, data, opacity, baked }:
 *   - the passes, Top and the strength rendered as the Photoshop plugin's one-layer Apply does;
 *   - opacity: what the new layer's opacity must be (0..1). It is the look's strength, except for
 *     a look with active Top tools, whose strength the render already blended in (Top must stay
 *     at 100%): then the layer stays at 100% (LS.look.encodeStrength).
 */
export function renderImage(LS, src, look, opts = {}) {
  const { width, height, depth } = src;
  const max = depth === 16 ? 65535 : undefined;
  const img = LS.image.fromInterleaved(src.data, width, height, { components: 4, bitDepth: depth, maxValue: max });
  const out = LS.render(img, look, { quality: 'final', inPlace: true, hdr: false, lutCache: opts.lutCache || null });
  const opacity = Math.min(1, Math.max(0, LS.look.encodeStrength(look)));
  // opts.bake: there is no layer to carry the strength (a file): mix it into the pixels like
  // layer opacity over the original, as the Photoshop plugin's bake mode does.
  const bake = !!opts.bake && opacity < 1;
  const data = LS.image.toInterleaved(out, { components: 4, bitDepth: depth, maxValue: max, original: bake ? src.data : null, strength: bake ? opacity : 1 });
  const baked = bake || (LS.look.hasActiveTop(look) && look.strength < 1);
  return { width, height, depth, data, opacity: bake ? 1 : opacity, baked };
}

/** A look as the Studio sent it -> the engine's current format (any version normalize() reads). */
export function normalizeLook(LS, look) {
  if (!look || typeof look !== 'object' || Array.isArray(look)) throw new Error('no look was sent');
  return LS.look.normalize(look).look;
}
