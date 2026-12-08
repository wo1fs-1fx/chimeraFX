// The README's before and after (scripts/before-after.mjs): an SVG in which a divider sweeps
// across a picture, the original left of it and the look right of it. GitHub shows a README's
// images from raw.githubusercontent.com, under "Content-Security-Policy: default-src 'none'":
// the pictures are embedded (data: URIs) and the animation is the SVG's own (SMIL), as an image
// can't load or run anything else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAfterSvg, jpegSize, DEFAULTS } from '../scripts/before-after.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('before-after: the README shows the committed SVG, made from the two JPEGs as they are', () => {
  const before = readFileSync(DEFAULTS.before), after = readFileSync(DEFAULTS.after);
  const svg = readFileSync(DEFAULTS.out, 'utf8');
  assert.match(readFileSync(join(ROOT, 'README.md'), 'utf8'), /\]\(docs\/images\/excision-before-after\.svg\)/);
  // Remade from the JPEGs, it is the same file: the SVG can't drift from its pictures.
  const desc = /<desc id="d">([^<]*)<\/desc>/.exec(svg)[1].replace(/&lt;/g, '<').replace(/&amp;/g, '&');
  assert.equal(beforeAfterSvg(before, after, { desc }), svg, 'node scripts/before-after.mjs makes the committed SVG');
  // Both pictures, byte for byte, the after one clipped to the right of the divider.
  const images = [...svg.matchAll(/<image ([^>]*)\/>/g)].map((m) => m[1]);
  assert.equal(images.length, 2);
  assert.equal(Buffer.from(/href="data:image\/jpeg;base64,([^"]+)"/.exec(images[0])[1], 'base64').compare(before), 0, 'the before picture first');
  assert.equal(Buffer.from(/href="data:image\/jpeg;base64,([^"]+)"/.exec(images[1])[1], 'base64').compare(after), 0, 'then the after picture');
  assert.match(images[1], /clip-path="url\(#cfx-after\)"/);
  // Nothing an image can't load or run: no other URL, no script, no external font or style.
  const rest = svg.replace(/data:image\/jpeg;base64,[^"]+/g, '');
  assert.deepEqual([...rest.matchAll(/https?:\/\/[^\s"']+/g)].map((m) => m[0]), ['http://www.w3.org/2000/svg']);
  assert.doesNotMatch(rest, /<script|<foreignObject|@import|url\((?!#)/i);
});

test('before-after: the divider and the clip move together, from the middle, eased, and come back', () => {
  const svg = readFileSync(DEFAULTS.out, 'utf8');
  const { width, height } = jpegSize(readFileSync(DEFAULTS.before));
  assert.match(svg, new RegExp(`viewBox="0 0 ${width} ${height}"`));
  const clip = /<clipPath id="cfx-after"><rect x="([\d.]+)"[^>]*><animate ([^>]*)\/>/.exec(svg);
  const move = /<animateTransform ([^>]*)\/>/.exec(svg);
  assert.ok(clip && move, 'an animated clip and an animated divider');
  const attr = (s, k) => new RegExp(k + '="([^"]*)"').exec(s)[1];
  const xs = attr(clip[2], 'values').split(';').map(Number);
  assert.deepEqual(attr(move[1], 'values').split(';').map((v) => Number(v.split(' ')[0])), xs, 'the divider follows the clip');
  for (const k of ['dur', 'keyTimes', 'keySplines', 'calcMode', 'repeatCount']) assert.equal(attr(move[1], k), attr(clip[2], k), k);
  assert.equal(attr(clip[2], 'repeatCount'), 'indefinite');
  assert.equal(xs[0], width / 2, 'from the middle (where it stays without SVG animation)');
  assert.equal(Number(clip[1]), width / 2);
  assert.equal(xs[xs.length - 1], xs[0], 'and back, so the loop is seamless');
  assert.ok(Math.max(...xs) > width * 0.75 && Math.min(...xs) < width * 0.25, 'shows most of each side');
  const times = attr(clip[2], 'keyTimes').split(';').map(Number);
  assert.equal(times.length, xs.length);
  assert.equal(attr(clip[2], 'keySplines').split(';').length, xs.length - 1);
  for (const label of ['>Before<', '>After<']) assert.ok(svg.includes(label), label);
  assert.throws(() => beforeAfterSvg(readFileSync(DEFAULTS.before), readFileSync(join(ROOT, 'native', 'test', 'samples', 'Glow and Bars.cfxlook'))), /not a JPEG/);
});
