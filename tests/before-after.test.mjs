// The README's picture of ChimeraFX Studio (scripts/before-after.mjs): the Studio in Split view,
// its divider sweeping across a picture, the original left of it and the look right of it.
// GitHub shows a README's images from raw.githubusercontent.com, under
// "Content-Security-Policy: default-src 'none'": every picture is embedded (data: URIs) and the
// animation is the SVG's own (SMIL), since an image can't load or run anything else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDefault, studioBeforeAfterSvg, jpegSize, pngSize, DEFAULTS } from '../scripts/before-after.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const attr = (s, k) => { const m = new RegExp(' ' + k + '="([^"]*)"').exec(s); return m ? m[1] : null; };
const files = () => ({
  gui: readFileSync(DEFAULTS.gui), split: readFileSync(DEFAULTS.split), layout: readFileSync(DEFAULTS.layout, 'utf8'),
  before: readFileSync(DEFAULTS.before), after: readFileSync(DEFAULTS.after)
});

test('before-after: the README shows the committed SVG, which node scripts/before-after.mjs makes from its pieces', () => {
  assert.match(readFileSync(join(ROOT, 'README.md'), 'utf8'), /\]\(docs\/images\/studio-before-after\.svg\)/);
  assert.equal(buildDefault(), readFileSync(DEFAULTS.out, 'utf8'), 'the SVG can\'t drift from gui.jpg, split.png, layout.json and the two pictures');
});

test('before-after: the pieces fit together (sizes, the picture\'s place, the divider over it)', () => {
  const f = files(), L = JSON.parse(f.layout);
  assert.deepEqual([jpegSize(f.gui).width, jpegSize(f.gui).height], L.size, 'gui.jpg has layout.size');
  assert.deepEqual([pngSize(f.split).width, pngSize(f.split).height], [L.stage.w, L.stage.h], 'split.png is cut to the stage');
  const inside = (r, o) => r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h;
  assert.ok(inside(L.image, L.stage) && inside(L.stage, { x: 0, y: 0, w: L.size[0], h: L.size[1] }), 'the picture in the stage, the stage in the window');
  const b = jpegSize(f.before), a = jpegSize(f.after);
  assert.deepEqual([b.width, b.height], [a.width, a.height]);
  assert.ok(Math.abs(b.width / b.height - L.image.w / L.image.h) < 0.01, 'the pictures have the shape of their place');
  assert.ok(L.divider > L.image.x && L.divider < L.image.x + L.image.w);
  assert.ok(L.sweep[0] > 0 && L.sweep[0] < L.sweep[1] && L.sweep[1] < 1);
});

test('before-after: the window, both pictures in their place, the after one right of the divider, and the Studio\'s divider moving with it', () => {
  const f = files(), L = JSON.parse(f.layout), svg = readFileSync(DEFAULTS.out, 'utf8');
  assert.match(svg, new RegExp(`viewBox="0 0 ${L.size[0]} ${L.size[1]}"`));
  const images = [...svg.matchAll(/<image ([^>]*)\/>/g)].map((m) => ' ' + m[1]);
  assert.equal(images.length, 4, 'the window, before, after, the divider');
  const bytes = (s) => Buffer.from(/href="data:image\/(?:jpeg|png);base64,([^"]+)"/.exec(s)[1], 'base64');
  assert.equal(bytes(images[0]).compare(f.gui), 0, 'the window first');
  assert.equal(bytes(images[1]).compare(f.before), 0, 'then the picture as it was');
  assert.equal(bytes(images[2]).compare(f.after), 0, 'then the picture with the look');
  assert.equal(bytes(images[3]).compare(f.split), 0, 'then the Studio\'s divider and labels');
  for (const im of images.slice(1, 3)) {
    assert.deepEqual(['x', 'y', 'width', 'height'].map((k) => Number(attr(im, k))), [L.image.x, L.image.y, L.image.w, L.image.h]);
    assert.equal(attr(im, 'preserveAspectRatio'), 'none');
  }
  assert.equal(attr(images[2], 'clip-path'), 'url(#cfx-after)');
  assert.deepEqual(['x', 'y', 'width', 'height'].map((k) => Number(attr(images[3], k))), [L.stage.x, L.stage.y, L.stage.w, L.stage.h]);
  assert.match(svg, /<g clip-path="url\(#cfx-stage\)"><g>\n<animateTransform /, 'the divider stays in the viewer');
  // One timeline: the clip's edge and the divider move together, from where it was captured, and back.
  const clip = /<animate ([^>]*)\/>/.exec(svg), move = /<animateTransform ([^>]*)\/>/.exec(svg);
  const xs = attr(' ' + clip[1], 'values').split(';').map(Number);
  const dx = attr(' ' + move[1], 'values').split(';').map((v) => Number(v.split(' ')[0]));
  assert.deepEqual(dx, xs.map((x) => Math.round((x - L.divider) * 10) / 10), 'the divider follows the clip');
  for (const k of ['dur', 'keyTimes', 'keySplines', 'calcMode', 'repeatCount']) assert.equal(attr(' ' + move[1], k), attr(' ' + clip[1], k), k);
  assert.equal(attr(' ' + clip[1], 'repeatCount'), 'indefinite');
  assert.equal(xs[0], L.divider, 'starts where it was captured (and stays there without SVG animation)');
  assert.equal(xs[xs.length - 1], xs[0], 'and comes back: a seamless loop');
  assert.deepEqual([Math.min(...xs), Math.max(...xs)], [L.image.x + L.sweep[0] * L.image.w, L.image.x + L.sweep[1] * L.image.w].map((v) => Math.round(v * 10) / 10));
  assert.equal(attr(' ' + clip[1], 'keyTimes').split(';').length, xs.length);
  assert.equal(attr(' ' + clip[1], 'keySplines').split(';').length, xs.length - 1);
  // Nothing an image can't load or run: no other address, no script, no outside font or style.
  const rest = svg.replace(/data:image\/(?:jpeg|png);base64,[^"]+/g, '');
  assert.deepEqual([...rest.matchAll(/https?:\/\/[^\s"']+/g)].map((m) => m[0]), ['http://www.w3.org/2000/svg']);
  assert.doesNotMatch(rest, /<script|<foreignObject|<style|@import|url\((?!#)/i);
});

test('before-after: pieces that don\'t fit are refused', () => {
  const f = files();
  const L = JSON.parse(f.layout);
  assert.throws(() => studioBeforeAfterSvg({ ...f, layout: { ...L, size: [L.size[0] + 1, L.size[1]] } }), /gui\.jpg is/);
  assert.throws(() => studioBeforeAfterSvg({ ...f, layout: { ...L, stage: { ...L.stage, w: L.stage.w - 1 } } }), /split\.png is/);
  assert.throws(() => studioBeforeAfterSvg({ ...f, after: f.gui }), /differ in size/);
  assert.throws(() => studioBeforeAfterSvg({ ...f, layout: { ...L, divider: L.image.x - 5 } }), /over the picture/);
  assert.throws(() => studioBeforeAfterSvg({ ...f, before: f.split }), /not a JPEG/);
});
