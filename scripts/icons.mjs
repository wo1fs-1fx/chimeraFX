#!/usr/bin/env node
// Draws the plugin's PNG icons into photoshop/icons/ from the ChimeraFX mark: the Chimera
// family's 18 x 14 dot grid (three triangles) with the ChimeraFX node, split-tone, ice
// over amber. MARK_ROWS is the same as UI.dom.MARK_ROWS in ui/src/00-dom.js (the Studio's
// toolbar mark); tests/plugin.test.mjs checks that the two copies match and that the
// PNGs in photoshop/icons are what this script draws.
//   node scripts/icons.mjs
//
//   plugin.png, plugin@1x.png   48 px: the Chimera tile (graphite gradient, a rim) with the
//                               mark as a pixel panel: 2 x 2 px blocks over 1 px unlit dots
//   plugin@2x.png               96 px: the same tile with round LED dots at a 4 px pitch and
//                               the node's glow
//   panel-dark / panel-light    23 px (and @1x), @2x 46 px: the mark in solid blocks, one
//                               colour per Photoshop theme (the panel tab icon)
import { mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePNG } from '../tests/_img.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'photoshop/icons');

/** '#' triangle dot · 'c' cool node dot · 'w' warm node dot · '.' empty (keep in step with ui/src/00-dom.js). */
export const MARK_ROWS = Object.freeze([
  '......######......',
  '.....########.....',
  '.....########.....',
  '......######......',
  '......######......',
  '.......####.......',
  '.##.....##.....##.',
  '#####........#####',
  '######..cc..######',
  '#######.ww.#######',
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
const NODE = { c: hex('#8ecde6'), w: hex('#e2b062') };
const TILE_TOP = hex('#2c3137'), TILE_BOTTOM = hex('#14171a'), RIM = hex('#3f464d'), UNLIT = hex('#30353b');

/** The mark's cell at block (x, y): '#', 'c', 'w' or '' (outside or empty). */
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
  const round = size >= 96;
  const pitch = Math.round(size / 24); // 4 px at 96, 2 px at 48: whole pixels
  const ox = (size - MARK_W * pitch) / 2, oy = (size - MARK_H * pitch) / 2;
  const radius = 0.225 * size, rim = round ? 0.75 : 0.5, inset = 0.059 * size;
  const glowSigma = 0.45 * pitch, nodes = [];
  if (round) MARK_ROWS.forEach((row, y) => [...row].forEach((k, x) => { if (k === 'c' || k === 'w') nodes.push({ k, cx: ox + (x + 0.5) * pitch, cy: oy + (y + 0.5) * pitch }); }));
  return render(size, (px, py) => {
    const d = roundRect(px, py, 0, 0, size, size, radius);
    if (d >= 0) return [0, 0, 0, 0];
    let c = d > -rim ? RIM.concat(1) : mix(TILE_TOP, TILE_BOTTOM, py / size).concat(1);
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
  });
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
  mkdirSync(OUT, { recursive: true });
  for (const f of iconFiles()) writePNG(join(OUT, f.name), f.data, f.size, f.size);
  console.log('icons written to', OUT);
}
