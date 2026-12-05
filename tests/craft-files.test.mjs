// Image files for the Craft bridge (craft/png.mjs, craft/tiff.mjs, craft/file-editor.mjs):
// PNG and TIFF read from files made here by hand (every PNG colour type and depth, Adam7, tRNS;
// TIFF in both byte orders, strips and tiles, chunky and planar, PackBits, the predictor, alpha),
// written back in the source's layout with its profile and tags, and the file editor's Apply
// (the strength mixed in, every Apply from the pixels as read, refusing a file another app
// changed). TIFFs from macOS's own encoder (LZW) are read too when `sips` is there.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadEngine } from './_load.mjs';
import { decodePNG, encodePNG } from '../craft/png.mjs';
import { decodeTIFF, encodeTIFF } from '../craft/tiff.mjs';
import { fileAdapter, readImageFile } from '../craft/file-editor.mjs';
import { renderImage, normalizeLook } from '../craft/render.mjs';

const LS = loadEngine();
const SIPS = process.platform === 'darwin' && existsSync('/usr/bin/sips');

// --- a PNG writer independent of craft/png.mjs ------------------------------------------------
function crc(buf) { return zlib.crc32 ? zlib.crc32(buf) >>> 0 : crcTable(buf); }
function crcTable(buf) { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return ~c >>> 0; }
function chunk(type, data) {
  const h = Buffer.alloc(8); h.writeUInt32BE(data.length, 0); h.write(type, 4, 'latin1');
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([h.subarray(4), data])), 0);
  return Buffer.concat([h, data, c]);
}
/** rows: array of Buffers (packed samples, no filter byte). */
function rawPNG({ w, h, depth, color, rows, interlace = 0, extra = [] }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = color; ihdr[12] = interlace;
  const body = Buffer.concat(rows.map((r) => Buffer.concat([Buffer.from([0]), r])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...extra, chunk('IDAT', zlib.deflateSync(body)), chunk('IEND', Buffer.alloc(0))]);
}
const packBits = (vals, depth) => {
  const out = Buffer.alloc(Math.ceil((vals.length * depth) / 8));
  vals.forEach((v, i) => { const bit = i * depth; out[bit >> 3] |= v << (8 - depth - (bit & 7)); });
  return out;
};

test('PNG: gray at 1, 2, 4, 8 and 16 bits, gray + alpha, palette with tRNS, RGB with a tRNS key colour', () => {
  for (const depth of [1, 2, 4, 8]) {
    const max = (1 << depth) - 1, vals = [0, max, Math.floor(max / 2), 1 % (max + 1)];
    const p = decodePNG(rawPNG({ w: 4, h: 1, depth, color: 0, rows: [packBits(vals, depth)] }));
    assert.equal(p.depth, 8);
    assert.deepEqual([0, 4, 8, 12].map((i) => p.data[i]), vals.map((v) => Math.round((v * 255) / max)), `${depth}-bit gray`);
    assert.equal(p.alpha, false);
  }
  const g16 = Buffer.alloc(4); g16.writeUInt16BE(0x1234, 0); g16.writeUInt16BE(0xffff, 2);
  assert.deepEqual(Array.from(decodePNG(rawPNG({ w: 2, h: 1, depth: 16, color: 0, rows: [g16] })).data), [0x1234, 0x1234, 0x1234, 65535, 65535, 65535, 65535, 65535]);
  const ga = decodePNG(rawPNG({ w: 1, h: 1, depth: 8, color: 4, rows: [Buffer.from([90, 20])] }));
  assert.deepEqual(Array.from(ga.data), [90, 90, 90, 20]);
  assert.equal(ga.alpha, true);
  const pal = decodePNG(rawPNG({ w: 3, h: 1, depth: 2, color: 3, rows: [packBits([2, 0, 1], 2)], extra: [chunk('PLTE', Buffer.from([10, 20, 30, 40, 50, 60, 70, 80, 90])), chunk('tRNS', Buffer.from([255, 0]))] }));
  assert.deepEqual(Array.from(pal.data), [70, 80, 90, 255, 10, 20, 30, 255, 40, 50, 60, 0]);
  const key = Buffer.alloc(6); key.writeUInt16BE(1, 0); key.writeUInt16BE(2, 2); key.writeUInt16BE(3, 4);
  const rgb = decodePNG(rawPNG({ w: 2, h: 1, depth: 8, color: 2, rows: [Buffer.from([1, 2, 3, 4, 5, 6])], extra: [chunk('tRNS', key)] }));
  assert.deepEqual(Array.from(rgb.data), [1, 2, 3, 0, 4, 5, 6, 255]);
});

test('PNG and TIFF: image data that inflates past what the header allows is refused, not unpacked', () => {
  const bomb = zlib.deflateSync(Buffer.alloc(50 * 1024 * 1024));
  const png = Buffer.concat([rawPNG({ w: 1, h: 1, depth: 8, color: 0, rows: [Buffer.from([1])] }).subarray(0, 33), chunk('IDAT', bomb), chunk('IEND', Buffer.alloc(0))]);
  assert.throws(() => decodePNG(png), /damaged/);
  assert.throws(() => decodeTIFF(rawTIFF({ entries: [[256, 3, [1]], [257, 3, [1]], [258, 3, [8, 8, 8]], [259, 3, [8]], [262, 3, [2]], [277, 3, [3]]], strips: [bomb] })), /damaged/);
});

test('PNG: Adam7 interlaced images come out like the plain ones; iCCP is read and written back unchanged', () => {
  const w = 11, h = 9, px = (x, y) => [(x * 23) & 255, (y * 29) & 255, (x * y) & 255];
  const plainRows = [];
  for (let y = 0; y < h; y++) { const r = []; for (let x = 0; x < w; x++) r.push(...px(x, y)); plainRows.push(Buffer.from(r)); }
  const passRows = [];
  for (const [x0, y0, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]) {
    for (let y = y0; y < h; y += dy) { const r = []; for (let x = x0; x < w; x += dx) r.push(...px(x, y)); if (r.length) passRows.push(Buffer.from(r)); }
  }
  const a = decodePNG(rawPNG({ w, h, depth: 8, color: 2, rows: plainRows }));
  const b = decodePNG(rawPNG({ w, h, depth: 8, color: 2, rows: passRows, interlace: 1 }));
  assert.deepEqual(Array.from(b.data), Array.from(a.data));
  const icc = { name: 'Display P3', compressed: zlib.deflateSync(Buffer.from('not really an ICC profile')) };
  const round = decodePNG(encodePNG({ width: w, height: h, depth: 16, data: new Uint16Array(w * h * 4).fill(4097), channels: 3, iccp: icc }));
  assert.equal(round.iccp.name, 'Display P3');
  assert.ok(round.iccp.compressed.equals(icc.compressed));
  assert.equal(round.alpha, false);
  assert.equal(round.data[3], 65535);
});

// --- a TIFF writer independent of craft/tiff.mjs ----------------------------------------------
/** entries: [tag, type, values]; strips: Buffers. Values of type 3/4 only; offsets patched. */
function rawTIFF({ le = true, entries, strips, offsetsTag = 273, countsTag = 279 }) {
  const u16 = (b, o, v) => (le ? b.writeUInt16LE(v, o) : b.writeUInt16BE(v, o));
  const u32 = (b, o, v) => (le ? b.writeUInt32LE(v, o) : b.writeUInt32BE(v, o));
  const all = entries.concat([[offsetsTag, 4, strips.map(() => 0)], [countsTag, 4, strips.map((s) => s.length)]]).sort((a, b) => a[0] - b[0]);
  const ifd = 8, size = 2 + all.length * 12 + 4;
  let extra = ifd + size;
  const blobs = [];
  const pos = all.map(([tag, type, vals]) => {
    const n = (type === 3 ? 2 : 4) * vals.length;
    if (n <= 4) return null;
    const at = extra; extra += n; blobs.push({ at, tag }); return at;
  });
  let dataAt = extra;
  const stripAt = strips.map((s) => { const a = dataAt; dataAt += s.length; return a; });
  const out = Buffer.alloc(dataAt);
  out.write(le ? 'II' : 'MM', 0, 'latin1'); u16(out, 2, 42); u32(out, 4, ifd); u16(out, ifd, all.length);
  all.forEach(([tag, type, vals], i) => {
    if (tag === offsetsTag) vals = stripAt;
    const o = ifd + 2 + i * 12;
    u16(out, o, tag); u16(out, o + 2, type); u32(out, o + 4, vals.length);
    const at = pos[i] === null ? o + 8 : pos[i];
    if (pos[i] !== null) u32(out, o + 8, pos[i]);
    vals.forEach((v, k) => (type === 3 ? u16(out, at + k * 2, v) : u32(out, at + k * 4, v)));
  });
  strips.forEach((s, i) => s.copy(out, stripAt[i]));
  return out;
}

test('TIFF: big-endian, PackBits, planar, tiled, 16-bit gray with premultiplied alpha, the predictor', () => {
  // 3 × 2 RGB 8-bit, big-endian, uncompressed, one row per strip.
  const px = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180];
  const base = [[256, 3, [3]], [257, 3, [2]], [258, 3, [8, 8, 8]], [259, 3, [1]], [262, 3, [2]], [277, 3, [3]], [278, 3, [1]]];
  const be = decodeTIFF(rawTIFF({ le: false, entries: base, strips: [Buffer.from(px.slice(0, 9)), Buffer.from(px.slice(9))] }));
  assert.deepEqual(Array.from(be.data), [10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255, 130, 140, 150, 255, 160, 170, 180, 255]);
  // PackBits: a literal run and a repeat run.
  const pb = decodeTIFF(rawTIFF({ entries: [[256, 3, [3]], [257, 3, [1]], [258, 3, [8, 8, 8]], [259, 3, [32773]], [262, 3, [2]], [277, 3, [3]]], strips: [Buffer.from([2, 1, 2, 3, 0xfa, 9])] }));
  assert.deepEqual(Array.from(pb.data), [1, 2, 3, 255, 9, 9, 9, 255, 9, 9, 9, 255]);
  // Planar: R plane, G plane, B plane.
  const planar = decodeTIFF(rawTIFF({ entries: [[256, 3, [2]], [257, 3, [1]], [258, 3, [8, 8, 8]], [259, 3, [1]], [262, 3, [2]], [277, 3, [3]], [284, 3, [2]]], strips: [Buffer.from([1, 2]), Buffer.from([3, 4]), Buffer.from([5, 6])] }));
  assert.deepEqual(Array.from(planar.data), [1, 3, 5, 255, 2, 4, 6, 255]);
  // Tiles of 16 × 16 over a 20 × 3 image (tiles overhang the edges).
  const tile = (t) => { const b = Buffer.alloc(16 * 16 * 3); for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) b.set([t, x, y], (y * 16 + x) * 3); return b; };
  const tiled = decodeTIFF(rawTIFF({ entries: [[256, 3, [20]], [257, 3, [3]], [258, 3, [8, 8, 8]], [259, 3, [1]], [262, 3, [2]], [277, 3, [3]], [322, 3, [16]], [323, 3, [16]]], strips: [tile(1), tile(2)], offsetsTag: 324, countsTag: 325 }));
  const at = (x, y) => Array.from(tiled.data.slice((y * 20 + x) * 4, (y * 20 + x) * 4 + 3));
  assert.deepEqual(at(15, 2), [1, 15, 2]);
  assert.deepEqual(at(16, 2), [2, 0, 2]);
  assert.deepEqual(at(19, 0), [2, 3, 0]);
  // 16-bit gray + premultiplied alpha, little-endian, horizontal differencing.
  const g = Buffer.alloc(8);
  g.writeUInt16LE(16000, 0); g.writeUInt16LE(32768, 2);           // pixel 0: gray 16000 at alpha 32768 (premultiplied)
  g.writeUInt16LE((65535 - 16000) & 0xffff, 4); g.writeUInt16LE((65535 - 32768) & 0xffff, 6);   // pixel 1 = 65535, 65535 (differenced)
  const ga = decodeTIFF(rawTIFF({ entries: [[256, 3, [2]], [257, 3, [1]], [258, 3, [16, 16]], [259, 3, [1]], [262, 3, [1]], [277, 3, [2]], [317, 3, [2]], [338, 3, [1]]], strips: [g] }));
  assert.equal(ga.alpha, 'premultiplied');
  assert.equal(ga.gray, true);
  assert.deepEqual(Array.from(ga.data.slice(0, 4)), [32000, 32000, 32000, 32768]);
  assert.deepEqual(Array.from(ga.data.slice(4)), [65535, 65535, 65535, 65535]);
  // Kinds we can't round-trip are refused with a message.
  assert.throws(() => decodeTIFF(rawTIFF({ entries: [[256, 3, [1]], [257, 3, [1]], [258, 3, [32, 32, 32]], [259, 3, [1]], [262, 3, [2]], [277, 3, [3]], [339, 3, [3, 3, 3]]], strips: [Buffer.alloc(12)] })), /32-bit TIFF/);
  assert.throws(() => decodeTIFF(rawTIFF({ entries: [[256, 3, [1]], [257, 3, [1]], [258, 3, [8, 8, 8, 8]], [259, 3, [1]], [262, 3, [5]], [277, 3, [4]]], strips: [Buffer.alloc(4)] })), /colour model/);
});

test('TIFF: written as the Craft apps write it (Deflate + predictor, chunky), with the ICC profile and kept tags, read back exactly', () => {
  const w = 37, h = 21;
  for (const depth of [8, 16]) for (const channels of [3, 4]) {
    const full = depth === 16 ? 65535 : 255;
    const d = depth === 16 ? new Uint16Array(w * h * 4) : new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) { d[i * 4] = (i * 97) % full; d[i * 4 + 1] = (i * 31) % full; d[i * 4 + 2] = (i * 7) % full; d[i * 4 + 3] = channels === 4 ? (i * 13) % full : full; }
    const keep = [{ tag: 270, type: 2, count: 6, raw: Buffer.from('Hello\0'), le: true }, { tag: 282, type: 5, count: 1, raw: Buffer.from([0, 0, 1, 44, 0, 0, 0, 1]), le: false }];
    const t = decodeTIFF(encodeTIFF({ width: w, height: h, depth, data: d, channels, icc: Buffer.from('ICC!'), keep }, { rowsPerStrip: 4 }));
    assert.deepEqual(Array.from(t.data), Array.from(d), `${depth}-bit, ${channels} channels`);
    assert.equal(t.compression, 8);
    assert.equal(t.icc.toString(), 'ICC!');
    assert.equal(t.keep.find((k) => k.tag === 270).raw.toString('latin1'), 'Hello\0');
    assert.deepEqual(Array.from(t.keep.find((k) => k.tag === 282).raw), [44, 1, 0, 0, 1, 0, 0, 0], 'a big-endian rational is written little-endian');
  }
});

test('TIFF: files written by macOS (uncompressed and LZW, 8 and 16-bit) read like the PNG they came from', { skip: !SIPS && 'needs macOS sips' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-tiff-'));
  try {
    for (const depth of [8, 16]) {
      const w = 29, h = 17, full = depth === 16 ? 65535 : 255;
      const d = depth === 16 ? new Uint16Array(w * h * 4) : new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) { d[i * 4] = (i * 211) % full; d[i * 4 + 1] = (i * 17) % full; d[i * 4 + 2] = (i * 3) % full; d[i * 4 + 3] = full; }
      writeFileSync(join(dir, 'src.png'), encodePNG({ width: w, height: h, depth, data: d }));
      for (const opt of [[], ['-s', 'formatOptions', 'lzw']]) {
        const out = join(dir, `out-${depth}-${opt.length}.tif`);
        const r = spawnSync('/usr/bin/sips', ['-s', 'format', 'tiff', ...opt, join(dir, 'src.png'), '--out', out], { encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
        const t = decodeTIFF(readFileSync(out));
        assert.equal(t.depth, depth);
        for (let i = 0; i < d.length; i++) if ((i & 3) !== 3) assert.equal(t.data[i], d[i], `${depth}-bit ${opt.join(' ') || 'none'} sample ${i}`);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- the file editor ----------------------------------------------------------------------------
const LOOK = { format: 'chimerafx.look', version: 2, name: 'Faded Print', strength: 0.5, passes: [{ tools: [{ type: 'fade', params: {} }, { type: 'saturation', params: { amount: -0.3 } }] }] };

test('file editor: Apply writes the look into the file in its own format, depth, channels and profile, with the strength mixed in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-edit-'));
  try {
    const w = 24, h = 16;
    const d16 = new Uint16Array(w * h * 4);
    for (let i = 0; i < w * h; i++) { d16[i * 4] = (i * 500) % 65536; d16[i * 4 + 1] = 30000; d16[i * 4 + 2] = (i * 900) % 65536; d16[i * 4 + 3] = 65535; }
    const icc = Buffer.from('lightcraft-adobe-rgb');
    const tif = join(dir, 'IMG_0042-Edit.tif');
    writeFileSync(tif, encodeTIFF({ width: w, height: h, depth: 16, data: d16, channels: 3, icc, keep: [{ tag: 700, type: 1, count: 9, raw: Buffer.from('<x:xmp/>!'), le: true }] }));
    chmodSync(tif, 0o640);
    const ed = fileAdapter(tif, { LS });
    const r = await ed.read();
    assert.equal(r.info.docName, 'IMG_0042-Edit.tif');
    assert.equal(r.info.bitDepth, 16);
    assert.equal(r.info.format, 'TIFF');
    const msg = await ed.apply(LOOK, {});
    assert.match(msg.message, /Wrote “Faded Print” into IMG_0042-Edit\.tif \(Strength 50% mixed in\)/);
    const t = decodeTIFF(readFileSync(tif));
    assert.equal(t.depth, 16);
    assert.equal(t.channels, 3, 'still RGB without alpha');
    assert.ok(t.icc.equals(icc), 'the profile is kept');
    assert.equal(t.keep.find((k) => k.tag === 700).raw.toString(), '<x:xmp/>!', 'XMP is kept');
    assert.equal(statSync(tif).mode & 0o777, 0o640, 'file permissions are kept');
    const want = renderImage(LS, r.image, normalizeLook(LS, LOOK), { bake: true });
    assert.deepEqual(Array.from(t.data), Array.from(want.data));
    // Apply again: rendered from the pixels as read, not from the last Apply.
    await ed.apply(LOOK, {});
    assert.deepEqual(Array.from(decodeTIFF(readFileSync(tif)).data), Array.from(want.data));
    // Another app wrote the file meanwhile: refuse, until Reload.
    const later = new Date(Date.now() + 5000);
    utimesSync(tif, later, later);
    await assert.rejects(ed.apply(LOOK, {}), /changed on disk since ChimeraFX read it/);
    await ed.read();
    await ed.apply(LOOK, {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('file editor: PNG with alpha keeps alpha and its profile; unknown kinds are refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-edit-'));
  try {
    const w = 10, h = 6;
    const d = new Uint8Array(w * h * 4).map((v, i) => ((i & 3) === 3 ? (i * 7) & 255 : (i * 13) & 255));
    const p = join(dir, 'linked.png');
    const iccp = { name: 'sRGB', compressed: zlib.deflateSync(Buffer.from('icc')) };
    writeFileSync(p, encodePNG({ width: w, height: h, depth: 8, data: d, iccp }));
    const ed = fileAdapter(p, { LS });
    await ed.read();
    await ed.apply(Object.assign({}, LOOK, { strength: 1 }), {});
    const out = decodePNG(readFileSync(p));
    assert.equal(out.alpha, true);
    assert.equal(out.iccp.name, 'sRGB');
    for (let i = 3; i < d.length; i += 4) assert.equal(out.data[i], d[i], 'alpha unchanged');
    writeFileSync(join(dir, 'x.webp'), 'RIFF');
    assert.throws(() => readImageFile(join(dir, 'x.webp')), /PNG, TIFF or JPEG/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('file editor: JPEG goes through macOS and back', { skip: !SIPS && 'needs macOS sips' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfx-edit-'));
  try {
    const w = 32, h = 20, d = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) { d[i * 4] = 200; d[i * 4 + 1] = (i * 3) & 255; d[i * 4 + 2] = 60; d[i * 4 + 3] = 255; }
    writeFileSync(join(dir, 'src.png'), encodePNG({ width: w, height: h, depth: 8, data: d }));
    const jpg = join(dir, 'photo.jpg');
    assert.equal(spawnSync('/usr/bin/sips', ['-s', 'format', 'jpeg', join(dir, 'src.png'), '--out', jpg]).status, 0);
    const ed = fileAdapter(jpg, { LS });
    const r = await ed.read();
    assert.equal(r.info.format, 'JPEG');
    await ed.apply(Object.assign({}, LOOK, { strength: 1 }), {});
    const head = readFileSync(jpg).subarray(0, 3);
    assert.deepEqual(Array.from(head), [0xff, 0xd8, 0xff], 'still a JPEG');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
