// Minimal image I/O for tests and visual QA (no dependencies):
//   readBMP(path)            -> { width, height, data: Uint8Array RGBA }   (24/32-bit BMP, e.g. from `sips -s format bmp`)
//   writePNG(path, rgba, w, h)
//   tile(images, cols, gap)  -> { width, height, data }  side-by-side contact sheet
//   saveLookPNG(LS, srcRGBA, w, h, look, path, opts) renders a look and writes a PNG
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

export const TEST_IMAGE_DIR = process.env.CFX_TESTIMG || process.env.GFXR_TESTIMG || join(tmpdir(), 'chimerafx-testimg');

export function readBMP(path) {
  const b = readFileSync(path);
  if (b[0] !== 0x42 || b[1] !== 0x4d) throw new Error('not a BMP: ' + path);
  const off = b.readUInt32LE(10), width = b.readInt32LE(18), hRaw = b.readInt32LE(22), bpp = b.readUInt16LE(28);
  const height = Math.abs(hRaw), topDown = hRaw < 0, bytes = bpp / 8;
  if (bpp !== 24 && bpp !== 32) throw new Error('unsupported BMP bpp ' + bpp);
  const stride = Math.ceil((width * bytes) / 4) * 4;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = off + (topDown ? y : height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const s = row + x * bytes, d = (y * width + x) * 4;
      data[d] = b[s + 2]; data[d + 1] = b[s + 1]; data[d + 2] = b[s]; data[d + 3] = bytes === 4 ? b[s + 3] : 255;
    }
  }
  return { width, height, data };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

export function encodePNG(rgba, w, h) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
export function writePNG(path, rgba, w, h) { writeFileSync(path, encodePNG(rgba, w, h)); return path; }

/** Tiles equally-tall RGBA images into a grid with a dark gap. */
export function tile(images, cols = images.length, gap = 6) {
  const cw = Math.max(...images.map((i) => i.width)), ch = Math.max(...images.map((i) => i.height));
  const rows = Math.ceil(images.length / cols);
  const W = cols * cw + (cols + 1) * gap, H = rows * ch + (rows + 1) * gap;
  const out = new Uint8Array(W * H * 4);
  for (let i = 0; i < out.length; i += 4) { out[i] = 18; out[i + 1] = 18; out[i + 2] = 20; out[i + 3] = 255; }
  images.forEach((img, k) => {
    const ox = gap + (k % cols) * (cw + gap), oy = gap + Math.floor(k / cols) * (ch + gap);
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const s = (y * img.width + x) * 4, d = ((oy + y) * W + ox + x) * 4;
      out[d] = img.data[s]; out[d + 1] = img.data[s + 1]; out[d + 2] = img.data[s + 2]; out[d + 3] = 255;
    }
  });
  return { width: W, height: H, data: out };
}

/** Loads the QA photos (test1..3.bmp) if present, downscaled to maxEdge. */
export function loadTestPhotos(LS, maxEdge = 640) {
  const out = [];
  for (let i = 1; i <= 3; i++) {
    const p = `${TEST_IMAGE_DIR}/test${i}.bmp`;
    if (!existsSync(p)) continue;
    const bmp = readBMP(p);
    const img = LS.image.fitWithin(LS.image.fromInterleaved(bmp.data, bmp.width, bmp.height, { components: 4 }), maxEdge);
    out.push(img);
  }
  return out;
}

/** Renders a look on an LS.Image and returns RGBA8 {width,height,data}. */
export function renderRGBA(LS, img, look, opts = {}) {
  const out = LS.render(img, look, opts);
  return { width: out.width, height: out.height, data: LS.image.toRGBA8(out) };
}
export function toRGBA(LS, img) { return { width: img.width, height: img.height, data: LS.image.toRGBA8(img) }; }
