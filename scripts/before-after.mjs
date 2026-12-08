#!/usr/bin/env node
/*
 * The README's picture of ChimeraFX Studio (README.md, at the top): the Studio in Split view,
 * its divider sweeping across a picture, the original to its left and the same picture through
 * a ChimeraFX look to its right. A README can't run anything (GitHub strips scripts), so it is
 * an SVG with its own animation (SMIL) and every picture embedded (data: URIs), which is all an
 * image may use: GitHub shows README images under "Content-Security-Policy: default-src 'none'".
 *
 *   node scripts/before-after.mjs
 *
 * It is made from docs/images/studio-before-after/:
 *   gui.jpg       the Studio in Split view, captured without its divider (the picture's area
 *                 filled flat: the before and after pictures cover it)
 *   split.png     the Studio's own divider, knob and Before / After labels on transparent, cut
 *                 to the viewer (where they were captured: at layout.divider)
 *   layout.json   { size: [w, h], stage, image: { x, y, w, h }, divider, sweep: [from, to] } in
 *                 gui.jpg's pixels: the viewer, the picture's place in it, the divider's x, and
 *                 how far the divider sweeps (fractions of the picture's width)
 * and the two pictures, docs/images/excision-before.jpg and docs/images/excision-after.jpg,
 * which are drawn into layout.image as they are. Writes docs/images/studio-before-after.svg.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'docs', 'images', 'studio-before-after');
export const DEFAULTS = {
  gui: join(DIR, 'gui.jpg'),
  split: join(DIR, 'split.png'),
  layout: join(DIR, 'layout.json'),
  before: join(ROOT, 'docs', 'images', 'excision-before.jpg'),
  after: join(ROOT, 'docs', 'images', 'excision-after.jpg'),
  out: join(ROOT, 'docs', 'images', 'studio-before-after.svg')
};
export const TITLE = 'ChimeraFX Studio in Split view: a header for Excision before and after a look';
export const DESC = 'ChimeraFX Studio with a header for Excision that its author made in 2020, in Split view. ' +
  'The divider sweeps across the header: to its left the header as made, to its right the same image through ' +
  'the look whose passes and tools are below it. My Looks is on the left and the Diffusion tool\'s controls on the right.';

/** { width, height } of a baseline or progressive JPEG (its frame header). */
export function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('not a JPEG');
  let p = 2;
  while (p + 9 < buf.length) {
    if (buf[p] !== 0xff) { p++; continue; }
    const m = buf[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
      return { height: buf.readUInt16BE(p + 5), width: buf.readUInt16BE(p + 7) };
    }
    p += 2 + buf.readUInt16BE(p + 2);
  }
  throw new Error('no frame header in the JPEG');
}

/** { width, height } of a PNG (its IHDR). */
export function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('latin1', 12, 16) !== 'IHDR') throw new Error('not a PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const num = (v) => Math.round(v * 10) / 10;
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/**
 * The SVG. The divider starts where it was captured (where it stays in a viewer without SVG
 * animation), sweeps right, holds, sweeps left, holds and comes back, eased, every `seconds`;
 * the after picture shows right of it, and the Studio's divider and labels move with it.
 */
export function studioBeforeAfterSvg({ gui, split, layout, before, after }, { seconds = 8, title = TITLE, desc = DESC } = {}) {
  const L = typeof layout === 'string' || Buffer.isBuffer(layout) ? JSON.parse(String(layout)) : layout;
  const [W, H] = L.size, { stage: st, image: im } = L;
  const g = jpegSize(gui), s = pngSize(split);
  if (g.width !== W || g.height !== H) throw new Error(`gui.jpg is ${g.width} × ${g.height}, layout.size says ${W} × ${H}`);
  if (s.width !== st.w || s.height !== st.h) throw new Error(`split.png is ${s.width} × ${s.height}, the stage ${st.w} × ${st.h}`);
  const a = jpegSize(before), b = jpegSize(after);
  if (a.width !== b.width || a.height !== b.height) throw new Error(`the pictures differ in size: ${a.width} × ${a.height} and ${b.width} × ${b.height}`);
  if (Math.abs(a.width / a.height - im.w / im.h) > 0.01) throw new Error(`the pictures (${a.width} × ${a.height}) don't have the shape of layout.image (${im.w} × ${im.h})`);
  const d = L.divider, [from, to] = L.sweep;
  if (!(d > im.x && d < im.x + im.w && from > 0 && to < 1 && from < to)) throw new Error('layout.divider must be over the picture and sweep within (0, 1)');
  const xs = [d, im.x + to * im.w, im.x + to * im.w, im.x + from * im.w, im.x + from * im.w, d].map(num);
  const timing = `dur="${seconds}s" repeatCount="indefinite" calcMode="spline" keyTimes="0;0.22;0.3;0.7;0.78;1" ` +
    `keySplines="0.45 0 0.55 1;0 0 1 1;0.45 0 0.55 1;0 0 1 1;0.45 0 0.55 1"`;
  const data = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;
  const pic = (buf, extra = '') => `<image x="${im.x}" y="${im.y}" width="${im.w}" height="${im.h}" preserveAspectRatio="none"${extra} href="${data('image/jpeg', buf)}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
<title id="t">${esc(title)}</title>
<desc id="d">${esc(desc)}</desc>
<defs>
<clipPath id="cfx-after"><rect x="${d}" y="${im.y}" width="${W}" height="${im.h}"><animate attributeName="x" ${timing} values="${xs.join(';')}"/></rect></clipPath>
<clipPath id="cfx-stage"><rect x="${st.x}" y="${st.y}" width="${st.w}" height="${st.h}"/></clipPath>
</defs>
<image width="${W}" height="${H}" href="${data('image/jpeg', gui)}"/>
${pic(before)}
${pic(after, ' clip-path="url(#cfx-after)"')}
<g clip-path="url(#cfx-stage)"><g>
<animateTransform attributeName="transform" type="translate" ${timing} values="${xs.map((x) => num(x - d) + ' 0').join(';')}"/>
<image x="${st.x}" y="${st.y}" width="${st.w}" height="${st.h}" href="${data('image/png', split)}"/>
</g></g>
</svg>
`;
}

/** Reads the default files and makes the SVG (what the README shows). */
export function buildDefault() {
  return studioBeforeAfterSvg({
    gui: readFileSync(DEFAULTS.gui), split: readFileSync(DEFAULTS.split), layout: readFileSync(DEFAULTS.layout, 'utf8'),
    before: readFileSync(DEFAULTS.before), after: readFileSync(DEFAULTS.after)
  });
}

function isMain() {
  try { return !!process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]; } catch (e) { return false; }
}

if (isMain()) {
  try {
    const svg = buildDefault();
    writeFileSync(DEFAULTS.out, svg);
    console.log(`before-after: ${relative(process.cwd(), DEFAULTS.out)} (${Math.round(svg.length / 1024)} KB)`);
  } catch (e) {
    console.error('before-after: ' + e.message);
    process.exit(1);
  }
}
