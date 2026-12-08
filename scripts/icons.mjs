#!/usr/bin/env node
// Draws the plugin's PNG icons into photoshop/icons/ from the ChimeraFX mark: the Chimera
// family's 18 x 14 dot grid (three triangles, Chimera's 8-bit block icon on an LED panel)
// with the ChimeraFX node lit orange between their tips, as ChimeraLink lights its node
// ice. MARK_ROWS is the same as UI.dom.MARK_ROWS in ui/src/00-dom.js (the Studio's
// toolbar mark); tests/plugin.test.mjs checks that the two copies match and that the
// PNGs in photoshop/icons and docs/images are what this script draws.
//   node scripts/icons.mjs
//
//   plugin.png, plugin@1x.png   48 px: the Chimera tile (graphite gradient, a rim) with the
//                               mark as a pixel panel: 2 x 2 px blocks over 1 px unlit dots
//   plugin@2x.png               96 px: the same tile with round LED dots at a 4 px pitch and
//                               the node's glow
//   panel-dark / panel-light    23 px (and @1x), @2x 46 px: the mark in solid blocks, one
//                               colour per Photoshop theme (the panel tab icon)
//   docs/images/icon.png        512 px: the app icon as macOS draws it (the tile on Apple's
//                               icon grid, 824/1024, with its drop shadow), for the README
//
// ChimeraFX Studio.app's icon is the same app icon, drawn when the app is built
// (scripts/build-craft.mjs).
import { mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'photoshop/icons');

/** '#' triangle dot · 'o' node dot · '.' empty (keep in step with ui/src/00-dom.js). */
export const MARK_ROWS = Object.freeze([
  '......######......',
  '.....########.....',
  '.....########.....',
  '......######......',
  '......######......',
  '.......####.......',
  '.##.....##.....##.',
  '#####........#####',
  '######..oo..######',
  '#######.oo.#######',
  '#######....#######',
  '######......######',
  '#####........#####',
  '.##............##.',
]);
export const MARK_W = 18;
export const MARK_H = 14;

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);
const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);

// The light on the triangles: the web mark's gradient #cfx-lit (ui/index.html), from
// (2.823, 3.481) to (13.149, 16.217) in blocks, i.e. from the top left.
const LIT = ['#e6e8eb', '#d4d6d9', '#bfc2c5', '#a7abaf', '#898e93'].map(hex);
const G0 = [2.823, 3.481], G1 = [13.149, 16.217];
function litColor(bx, by) {
  const dx = G1[0] - G0[0], dy = G1[1] - G0[1];
  const t = clamp01(((bx - G0[0]) * dx + (by - G0[1]) * dy) / (dx * dx + dy * dy)) * (LIT.length - 1);
  const i = Math.min(LIT.length - 2, Math.floor(t));
  return mix(LIT[i], LIT[i + 1], t - i);
}
/** The node's LED: ChimeraFX orange (UI.dom markSvg paints it the same). */
const NODE = { o: hex('#fc8c45') };
const TILE_TOP = hex('#2c3137'), TILE_BOTTOM = hex('#14171a'), RIM = hex('#3f464d'), UNLIT = hex('#30353b');
/** The rim's light along the top of a large tile (the glass edge). */
const GLASS = hex('#6b747d');

/** The mark's cell at block (x, y): '#', 'o' or '' (outside or empty). */
function cell(x, y) {
  if (y < 0 || y >= MARK_H || x < 0 || x >= MARK_W) return '';
  const k = MARK_ROWS[y].charAt(x);
  return k === '.' ? '' : k;
}
function cellColor(k, x, y) { return k === '#' ? litColor(x + 0.5, y + 0.5) : NODE[k]; }

// "over" for straight-alpha [r, g, b, a] colours (a in 0..1)
function over(dst, src) {
  const a = src[3] + dst[3] * (1 - src[3]);
  if (!a) return [0, 0, 0, 0];
  return [0, 1, 2].map((k) => (src[k] * src[3] + dst[k] * dst[3] * (1 - src[3])) / a).concat(a);
}

/** size x size RGBA8 from shade(x, y) -> [r, g, b, a], supersampled ss x ss per pixel. */
function render(size, shade, ss = 4) {
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const c = shade(x + (sx + 0.5) / ss, y + (sy + 0.5) / ss);
      r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
    }
    const i = (y * size + x) * 4;
    if (a > 0) { out[i] = Math.round(r / a); out[i + 1] = Math.round(g / a); out[i + 2] = Math.round(b / a); }
    out[i + 3] = Math.round((a / (ss * ss)) * 255);
  }
  return out;
}

/** Signed distance to a rounded rectangle (negative inside). */
function roundRect(px, py, x0, y0, x1, y1, r) {
  const qx = Math.abs(px - (x0 + x1) / 2) - ((x1 - x0) / 2 - r), qy = Math.abs(py - (y0 + y1) / 2) - ((y1 - y0) / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * The plugin icon: Chimera's rounded tile (radius 22.5 %, graphite gradient, a lighter rim)
 * with the mark centred on a field of unlit dots that stops 5.9 % from the edge.
 * size 48: a pixel panel (lit blocks of 2 x 2 px, unlit single pixels). size 96: round
 * dots at a 4 px pitch (lit 3.1 px, unlit 2 px) and a soft glow round the node.
 */
export function pluginIcon(size) {
  return render(size, tileShader(size));
}

/**
 * The tile with the mark, as a function of a point in a size x size square (see pluginIcon).
 * From 256 px the rim grows with the tile and is lit along the top, like the glass edge
 * macOS 26 draws round an app icon.
 */
function tileShader(size) {
  const round = size >= 96;
  const pitch = Math.round(size / 24); // 4 px at 96, 2 px at 48: whole pixels
  const ox = (size - MARK_W * pitch) / 2, oy = (size - MARK_H * pitch) / 2;
  const radius = 0.225 * size, rim = round ? Math.max(0.75, (size * 1.5) / 412) : 0.5, inset = 0.059 * size;
  const glass = size >= 256;
  const glowSigma = 0.45 * pitch, nodes = [];
  if (round) MARK_ROWS.forEach((row, y) => [...row].forEach((k, x) => { if (k === 'o') nodes.push({ k, cx: ox + (x + 0.5) * pitch, cy: oy + (y + 0.5) * pitch }); }));
  return (px, py) => {
    const d = roundRect(px, py, 0, 0, size, size, radius);
    if (d >= 0) return [0, 0, 0, 0];
    let c = d > -rim ? (glass ? mix(GLASS, RIM, clamp01(py / size)) : RIM).concat(1) : mix(TILE_TOP, TILE_BOTTOM, py / size).concat(1);
    const bx = Math.floor((px - ox) / pitch), by = Math.floor((py - oy) / pitch);
    const x0 = ox + bx * pitch, y0 = oy + by * pitch, k = cell(bx, by);
    if (!k) {
      // an unlit dot, inside the field
      const cx = x0 + pitch / 2, cy = y0 + pitch / 2;
      if (roundRect(cx, cy, inset, inset, size - inset, size - inset, Math.max(0, radius - inset)) < 0) {
        const on = round ? Math.hypot(px - cx, py - cy) < pitch * 0.25 : px - x0 < 1 && py - y0 < 1;
        if (on) c = over(c, UNLIT.concat(1));
      }
    }
    for (const n of nodes) {
      const g = 0.33 * Math.exp(-((px - n.cx) ** 2 + (py - n.cy) ** 2) / (2 * glowSigma * glowSigma));
      if (g > 0.002) c = over(c, NODE[n.k].concat(g));
    }
    if (k && (!round || Math.hypot(px - (x0 + pitch / 2), py - (y0 + pitch / 2)) < pitch * 0.3875)) c = over(c, cellColor(k, bx, by).concat(1));
    return c;
  };
}

/** erfc(x), for the drop shadow's edge (Abramowitz & Stegun 7.1.26, error below 1.5e-7). */
function erfc(x) {
  const z = Math.abs(x), t = 1 / (1 + 0.3275911 * z);
  const r = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-z * z);
  return x >= 0 ? r : 2 - r;
}

/**
 * The app icon as macOS draws it (docs/images/icon.png, the README's, and ChimeraFX Studio.app's):
 * the tile on Apple's icon grid (824/1024 of the canvas, centred) over a soft drop shadow, the
 * shadow a Gaussian blur of the tile moved down (its edge is erfc of the distance to the tile).
 * ss x ss samples a pixel (2 is plenty from 512 px, and four times quicker). Below 32 px the mark
 * (18 blocks across) can't fit the tile in whole pixels, so it is drawn four times larger and each
 * 4 x 4 pixels averaged (16 px: the Finder's lists on a 1x display); the node's LED keeps its own
 * colour on the pixels it falls in, as at 32 px (averaged, it turns brown).
 */
export function appIcon(size, ss = 4) {
  if (size > 0 && size < 32) {
    const big = size * 4, img = shrink(appIcon(big, ss), big, 4);
    // Where tileShader(body) puts the node's blocks in the big icon (its pitch and offsets).
    const body = Math.round((big * 824) / 1024), pitch = Math.round(body / 24);
    const ox = (big - body) / 2 + (body - MARK_W * pitch) / 2, oy = (big - body) / 2 + (body - MARK_H * pitch) / 2;
    MARK_ROWS.forEach((row, by) => [...row].forEach((k, bx) => {
      if (!NODE[k]) return;
      for (let y = Math.floor((oy + by * pitch) / 4); y <= Math.floor((oy + (by + 1) * pitch - 1) / 4); y++) {
        for (let x = Math.floor((ox + bx * pitch) / 4); x <= Math.floor((ox + (bx + 1) * pitch - 1) / 4); x++) {
          const q = (y * size + x) * 4;
          img[q] = NODE[k][0]; img[q + 1] = NODE[k][1]; img[q + 2] = NODE[k][2]; img[q + 3] = 255;
        }
      }
    }));
    return img;
  }
  const body = Math.round((size * 824) / 1024), o = (size - body) / 2;
  const radius = 0.225 * body, dy = (size * 12.5) / 1024, sigma = (size * 14) / 1024;
  const tile = tileShader(body);
  return render(size, (px, py) => {
    const ds = roundRect(px, py - dy, o, o, o + body, o + body, radius);
    const shadow = [0, 0, 0, 0.45 * 0.5 * erfc(ds / (sigma * Math.SQRT2))];
    const c = tile(px - o, py - o);
    return c[3] ? over(shadow, c) : shadow;
  }, ss);
}

/** A size x size RGBA8 image made k times smaller: each k x k pixels averaged, colours by alpha. */
function shrink(src, size, k) {
  const n = size / k, out = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) {
      const p = ((y * k + j) * size + x * k + i) * 4, w = src[p + 3];
      r += src[p] * w; g += src[p + 1] * w; b += src[p + 2] * w; a += w;
    }
    const q = (y * n + x) * 4;
    if (a > 0) { out[q] = Math.round(r / a); out[q + 1] = Math.round(g / a); out[q + 2] = Math.round(b / a); }
    out[q + 3] = Math.round(a / (k * k));
  }
  return out;
}

/** The README's icon: [{ path (project-relative), size, data }]. */
export function readmeFiles() {
  return [{ path: 'docs/images/icon.png', size: 512, data: appIcon(512) }];
}

/** The panel tab icon: the mark in solid blocks of one colour on transparent (1 px a block at 23 px, 2 px at 46 px). */
export function panelIcon(size, color) {
  const block = Math.max(1, Math.floor(size / 23));
  const ox = Math.floor((size - MARK_W * block) / 2), oy = Math.floor((size - MARK_H * block) / 2);
  const rgb = hex(color);
  return render(size, (px, py) => (cell(Math.floor((px - ox) / block), Math.floor((py - oy) / block)) ? rgb.concat(1) : [0, 0, 0, 0]), 1);
}

export const PANEL_COLORS = Object.freeze({ 'panel-dark': '#d9d9d9', 'panel-light': '#3a3a3a' });

/**
 * Every icon file: [{ name, size, data }]. Photoshop looks for name@1x.png first when the
 * manifest lists scale [1, 2] (its plugin log says "Scaled Icon : icons/plugin@1x.png not
 * found"), so the @1x copies are written too.
 */
export function iconFiles() {
  const out = [];
  const add = (name, size, data) => out.push({ name, size, data });
  const p48 = pluginIcon(48);
  add('plugin.png', 48, p48);
  add('plugin@1x.png', 48, p48);
  add('plugin@2x.png', 96, pluginIcon(96));
  for (const [name, color] of Object.entries(PANEL_COLORS)) {
    const p23 = panelIcon(23, color);
    add(`${name}.png`, 23, p23);
    add(`${name}@1x.png`, 23, p23);
    add(`${name}@2x.png`, 46, panelIcon(46, color));
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { writePNG } = await import('../tests/_img.mjs');
  mkdirSync(OUT, { recursive: true });
  for (const f of iconFiles()) writePNG(join(OUT, f.name), f.data, f.size, f.size);
  console.log('icons written to', OUT);
  for (const f of readmeFiles()) {
    mkdirSync(dirname(join(ROOT, f.path)), { recursive: true });
    writePNG(join(ROOT, f.path), f.data, f.size, f.size);
    console.log('README icon written to', f.path);
  }
}
