#!/usr/bin/env node
/*
 * The README's before and after (README.md, "Before and after"): an SVG in which a divider
 * sweeps across a picture, the original to its left and the same picture through a ChimeraFX
 * look to its right, like the Studio's Split view. A README can't run a slider (GitHub strips
 * scripts), but an SVG's own animation plays wherever the image is shown.
 *
 *   node scripts/before-after.mjs [<before.jpg> <after.jpg> <out.svg>]
 *
 * Defaults: docs/images/excision-before.jpg, docs/images/excision-after.jpg and
 * docs/images/excision-before-after.svg. Both JPEGs must have the same size: they are embedded
 * as they are (data: URIs; an image can't load anything else).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULTS = {
  before: join(ROOT, 'docs', 'images', 'excision-before.jpg'),
  after: join(ROOT, 'docs', 'images', 'excision-after.jpg'),
  out: join(ROOT, 'docs', 'images', 'excision-before-after.svg')
};

/** { width, height } of a baseline or progressive JPEG (its SOF segment). */
export function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('not a JPEG');
  let p = 2;
  while (p + 9 < buf.length) {
    if (buf[p] !== 0xff) { p++; continue; }
    const m = buf[p + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { p += m === 0xff ? 1 : 2; continue; }
    const len = buf.readUInt16BE(p + 2);
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
      return { height: buf.readUInt16BE(p + 5), width: buf.readUInt16BE(p + 7) };
    }
    p += 2 + len;
  }
  throw new Error('no frame header in the JPEG');
}

/**
 * The SVG: the before picture, the after picture clipped to the right of the divider, the
 * divider and its knob, and Before / After labels. The divider starts in the middle (where it
 * stays in a viewer without SVG animation), sweeps right, holds, sweeps left, holds and comes
 * back, eased, every `seconds`.
 */
export function beforeAfterSvg(beforeJpeg, afterJpeg, { seconds = 8, title = 'Before and after a ChimeraFX look', desc = '' } = {}) {
  const a = jpegSize(beforeJpeg), b = jpegSize(afterJpeg);
  if (a.width !== b.width || a.height !== b.height) throw new Error(`the pictures differ in size: ${a.width} × ${a.height} and ${b.width} × ${b.height}`);
  const W = a.width, H = a.height, s = W / 1600;   // sizes below are for a 1600-px-wide picture
  const r = (v) => Math.round(v * s * 10) / 10;
  const mid = r(800), right = r(1300), left = r(300);
  const times = '0;0.22;0.3;0.7;0.78;1';
  const ease = '0.45 0 0.55 1', hold = '0 0 1 1';
  const splines = [ease, hold, ease, hold, ease].join(';');
  const anim = (attr, vals, extra = '') =>
    `<animate${extra} attributeName="${attr}" dur="${seconds}s" repeatCount="indefinite" calcMode="spline" keyTimes="${times}" keySplines="${splines}" values="${vals}"/>`;
  const xs = [mid, right, right, left, left, mid];
  const pill = (x, label, color) => {
    const w = r(label.length * 12.5 + 34), hgt = r(34), y = r(18);
    return `<rect x="${x}" y="${y}" width="${w}" height="${hgt}" rx="${r(17)}" fill="#0a0c0e" fill-opacity="0.72"/>` +
      `<text x="${Math.round((x + w / 2) * 10) / 10}" y="${r(41)}" text-anchor="middle" fill="${color}">${label}</text>`;
  };
  const afterLabelX = W - r(18) - r('After'.length * 12.5 + 34);
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
<title id="t">${esc(title)}</title>
<desc id="d">${esc(desc)}</desc>
<defs>
<clipPath id="cfx-after"><rect x="${mid}" y="0" width="${W}" height="${H}">${anim('x', xs.join(';'))}</rect></clipPath>
<filter id="cfx-shadow" x="-200%" y="-10%" width="500%" height="120%"><feDropShadow dx="0" dy="0" stdDeviation="${r(3)}" flood-color="#000" flood-opacity="0.6"/></filter>
</defs>
<image width="${W}" height="${H}" href="data:image/jpeg;base64,${beforeJpeg.toString('base64')}"/>
<image width="${W}" height="${H}" clip-path="url(#cfx-after)" href="data:image/jpeg;base64,${afterJpeg.toString('base64')}"/>
<g filter="url(#cfx-shadow)" transform="translate(${mid} 0)">
<animateTransform attributeName="transform" type="translate" dur="${seconds}s" repeatCount="indefinite" calcMode="spline" keyTimes="${times}" keySplines="${splines}" values="${xs.map((x) => x + ' 0').join(';')}"/>
<rect x="${r(-1.5)}" y="0" width="${r(3)}" height="${H}" fill="#fff"/>
<circle cx="0" cy="${H / 2}" r="${r(21)}" fill="#fff"/>
<path d="M ${r(-5)} ${H / 2 - r(8)} L ${r(-11)} ${H / 2} L ${r(-5)} ${H / 2 + r(8)} M ${r(5)} ${H / 2 - r(8)} L ${r(11)} ${H / 2} L ${r(5)} ${H / 2 + r(8)}" fill="none" stroke="#16191c" stroke-width="${r(2.6)}" stroke-linecap="round" stroke-linejoin="round"/>
</g>
<g font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Helvetica, Arial, sans-serif" font-size="${r(19)}" font-weight="600">
${pill(r(18), 'Before', '#e9eaeb')}
${pill(afterLabelX, 'After', '#ff964f')}
</g>
</svg>
`;
}

function isMain() {
  try { return process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]; } catch (e) { return false; }
}

if (isMain()) {
  const [before = DEFAULTS.before, after = DEFAULTS.after, out = DEFAULTS.out] = process.argv.slice(2);
  try {
    const svg = beforeAfterSvg(readFileSync(before), readFileSync(after), {
      desc: 'A header for Excision made by ChimeraFX\'s author in 2020. A divider sweeps across it: to its left the header as made, to its right the same image through a ChimeraFX look.'
    });
    writeFileSync(out, svg);
    console.log(`before-after: ${relative(process.cwd(), out)} (${Math.round(svg.length / 1024)} KB)`);
  } catch (e) {
    console.error('before-after: ' + e.message);
    process.exit(1);
  }
}
