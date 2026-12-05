/*
 * PNG in and out for the Craft bridge (craft/chimerafx-craft.mjs): the Craft apps hand pixels to
 * other programs as files, and PNG is the format that carries 8 and 16 bits per channel with
 * alpha both ways. Pure Node (node:zlib), no dependencies.
 *
 *   decodePNG(bytes) -> { width, height, depth: 8 | 16, data: Uint8Array | Uint16Array (RGBA,
 *                         full scale 255 / 65535), alpha (the file has transparency), iccp:
 *                         { name, compressed } | null, srgb, gamma }
 *   encodePNG({ width, height, depth, data (RGBA), channels?: 3 | 4, iccp?, srgb? }) -> Buffer
 *
 * Every PNG type is read (gray, RGB, palette, gray + alpha, RGBA; 1–16 bits; tRNS; Adam7
 * interlace) and expanded to RGBA. 1, 2 and 4-bit images come back as 8-bit. Writing is RGBA at
 * 8 or 16 bits, with the source's ICC profile carried over unchanged (iCCP), so the app reads the
 * pixels back in the colour space they came from.
 */
import zlib from 'node:zlib';

const { deflateSync, inflateSync } = zlib;
// zlib.crc32 exists from Node 22.2; Node 20 uses the table below.
const zcrc32 = typeof zlib.crc32 === 'function' ? zlib.crc32 : null;

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PIXELS = 2 ** 28;

let CRC_TABLE = null;
function crc32(buf) {
  if (zcrc32) return zcrc32(buf) >>> 0;
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export class PNGError extends Error {
  constructor(message) { super(message); this.name = 'PNGError'; }
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ALLOWED_DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
// Adam7 passes: x0, y0, dx, dy.
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Undoes the row filters of one (sub)image in place; returns its rows. */
function unfilter(raw, offset, rows, rowBytes, bpp) {
  const out = Buffer.alloc(rows * rowBytes);
  let prev = null, p = offset;
  for (let y = 0; y < rows; y++) {
    if (p + 1 + rowBytes > raw.length) throw new PNGError('the PNG image data is too short');
    const type = raw[p++];
    const row = out.subarray(y * rowBytes, (y + 1) * rowBytes);
    raw.copy(row, 0, p, p + rowBytes);
    p += rowBytes;
    switch (type) {
      case 0: break;
      case 1: for (let i = bpp; i < rowBytes; i++) row[i] = (row[i] + row[i - bpp]) & 255; break;
      case 2: if (prev) for (let i = 0; i < rowBytes; i++) row[i] = (row[i] + prev[i]) & 255; break;
      case 3:
        for (let i = 0; i < rowBytes; i++) {
          const left = i >= bpp ? row[i - bpp] : 0, up = prev ? prev[i] : 0;
          row[i] = (row[i] + ((left + up) >> 1)) & 255;
        }
        break;
      case 4:
        for (let i = 0; i < rowBytes; i++) {
          const left = i >= bpp ? row[i - bpp] : 0, up = prev ? prev[i] : 0, ul = prev && i >= bpp ? prev[i - bpp] : 0;
          row[i] = (row[i] + paeth(left, up, ul)) & 255;
        }
        break;
      default: throw new PNGError(`unknown PNG row filter ${type}`);
    }
    prev = row;
  }
  return { rows: out, next: p };
}

/** Reads one sample (any depth) of pixel x, channel c from a row. */
function sampleAt(row, x, c, channels, depth) {
  if (depth === 8) return row[x * channels + c];
  if (depth === 16) { const i = (x * channels + c) * 2; return (row[i] << 8) | row[i + 1]; }
  const bit = (x * channels + c) * depth;
  return (row[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
}

export function decodePNG(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : input);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new PNGError('not a PNG file');
  let p = 8, hdr = null, plte = null, trns = null, iccp = null, srgb = false, gamma = null;
  const idat = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8);
    if (p + 12 + len > buf.length) throw new PNGError(`the PNG chunk ${type} is cut off`);
    const data = buf.subarray(p + 8, p + 8 + len);
    p += 12 + len;
    if (type === 'IHDR') {
      hdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], color: data[9], compression: data[10], filter: data[11], interlace: data[12] };
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'iCCP') {
      const z = data.indexOf(0);
      if (z > 0 && z < 80 && data[z + 1] === 0) iccp = { name: data.toString('latin1', 0, z), compressed: Buffer.from(data.subarray(z + 2)) };
    } else if (type === 'sRGB') srgb = true;
    else if (type === 'gAMA' && len === 4) gamma = data.readUInt32BE(0) / 100000;
    else if (type === 'IEND') break;
  }
  if (!hdr) throw new PNGError('the PNG has no header');
  const { width: w, height: h, depth, color, interlace } = hdr;
  if (!(w > 0 && h > 0) || w * h > MAX_PIXELS) throw new PNGError(`the PNG is ${w} × ${h}, which is not supported`);
  if (!CHANNELS[color] || !ALLOWED_DEPTHS[color].includes(depth)) throw new PNGError(`unsupported PNG type (color ${color}, ${depth} bits)`);
  if (hdr.compression !== 0 || hdr.filter !== 0 || interlace > 1) throw new PNGError('unsupported PNG compression, filter or interlace');
  if (color === 3 && !plte) throw new PNGError('the palette PNG has no palette');
  const channels = CHANNELS[color];
  // Bounded: the image data can't inflate to more than the header's size allows.
  const rawMax = Math.ceil((w * channels * depth) / 8) * h + h * 8 + 1024;
  let raw;
  try { raw = inflateSync(Buffer.concat(idat), { maxOutputLength: rawMax }); } catch (e) { throw new PNGError(`the PNG image data is damaged (${e.code || e.message})`); }
  const outDepth = depth === 16 ? 16 : 8;
  const out = outDepth === 16 ? new Uint16Array(w * h * 4) : new Uint8Array(w * h * 4);
  const full = outDepth === 16 ? 65535 : 255;
  const scale = depth < 8 && color !== 3 ? 255 / ((1 << depth) - 1) : 1;
  const bpp = Math.max(1, (channels * depth) >> 3);
  // Transparent key colour (types 0 and 2), at the file's depth.
  const key = trns && color === 0 && trns.length >= 2 ? [trns.readUInt16BE(0)]
    : trns && color === 2 && trns.length >= 6 ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)] : null;

  const put = (row, x, X, Y) => {
    const o = (Y * w + X) * 4;
    if (color === 3) {
      const idx = sampleAt(row, x, 0, 1, depth);
      out[o] = plte[idx * 3] || 0; out[o + 1] = plte[idx * 3 + 1] || 0; out[o + 2] = plte[idx * 3 + 2] || 0;
      out[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      return;
    }
    const v = (c) => sampleAt(row, x, c, channels, depth);
    if (color === 0 || color === 4) {
      const g = v(0);
      out[o] = out[o + 1] = out[o + 2] = Math.round(g * scale);
      out[o + 3] = color === 4 ? v(1) : (key && g === key[0] ? 0 : full);
    } else {
      const r = v(0), g = v(1), b = v(2);
      out[o] = r; out[o + 1] = g; out[o + 2] = b;
      out[o + 3] = color === 6 ? v(3) : (key && r === key[0] && g === key[1] && b === key[2] ? 0 : full);
    }
  };

  if (interlace === 0) {
    const rowBytes = Math.ceil((w * channels * depth) / 8);
    const { rows } = unfilter(raw, 0, h, rowBytes, bpp);
    for (let y = 0; y < h; y++) {
      const row = rows.subarray(y * rowBytes, (y + 1) * rowBytes);
      for (let x = 0; x < w; x++) put(row, x, x, y);
    }
  } else {
    let off = 0;
    for (const [x0, y0, dx, dy] of ADAM7) {
      const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
      if (pw <= 0 || ph <= 0) continue;
      const rowBytes = Math.ceil((pw * channels * depth) / 8);
      const { rows, next } = unfilter(raw, off, ph, rowBytes, bpp);
      off = next;
      for (let y = 0; y < ph; y++) {
        const row = rows.subarray(y * rowBytes, (y + 1) * rowBytes);
        for (let x = 0; x < pw; x++) put(row, x, x0 + x * dx, y0 + y * dy);
      }
    }
  }
  const alpha = color === 4 || color === 6 || !!trns;
  return { width: w, height: h, depth: outDepth, data: out, alpha, iccp, srgb, gamma };
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * RGBA (Uint8Array at 8 bits, Uint16Array at 16) -> PNG bytes, RGBA or (channels: 3) RGB. Rows
 * use the Up filter (fast, and it compresses photographs well). opts.level: zlib level (default 3).
 */
export function encodePNG({ width: w, height: h, depth = 8, data, channels = 4, iccp = null, srgb = false }, opts = {}) {
  if (!(w > 0 && h > 0) || w * h > MAX_PIXELS) throw new PNGError(`can't write a ${w} × ${h} PNG`);
  if (depth !== 8 && depth !== 16) throw new PNGError(`can't write a ${depth}-bit PNG`);
  if (!data || data.length < w * h * 4) throw new PNGError('not enough pixels for the PNG');
  const ch = channels === 3 ? 3 : 4;
  const bpp = (depth === 16 ? 2 : 1) * ch, rowBytes = w * bpp;
  const raw = Buffer.alloc((rowBytes + 1) * h);
  const line = Buffer.alloc(rowBytes), prev = Buffer.alloc(rowBytes);
  for (let y = 0; y < h; y++) {
    const base = y * w * 4;
    for (let x = 0, j = 0; x < w; x++) {
      for (let c = 0; c < ch; c++) {
        const v = data[base + x * 4 + c];
        if (depth === 8) line[j++] = v;
        else { line[j++] = v >> 8; line[j++] = v & 255; }
      }
    }
    const o = y * (rowBytes + 1);
    raw[o] = y === 0 ? 0 : 2;
    for (let i = 0; i < rowBytes; i++) raw[o + 1 + i] = y === 0 ? line[i] : (line[i] - prev[i]) & 255;
    line.copy(prev);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = depth; ihdr[9] = ch === 4 ? 6 : 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [SIGNATURE, chunk('IHDR', ihdr)];
  if (iccp && iccp.compressed && iccp.compressed.length) {
    const name = String(iccp.name || 'ICC profile').replace(/[^\x20-\x7e]/g, '').slice(0, 79) || 'ICC profile';
    parts.push(chunk('iCCP', Buffer.concat([Buffer.from(name, 'latin1'), Buffer.from([0, 0]), Buffer.from(iccp.compressed)])));
  } else if (srgb) {
    parts.push(chunk('sRGB', Buffer.from([0])));
  }
  parts.push(chunk('IDAT', deflateSync(raw, { level: opts.level === undefined ? 3 : opts.level })), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}
