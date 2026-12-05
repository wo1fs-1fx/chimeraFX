/*
 * TIFF in and out for the Craft bridge (craft/chimerafx-craft.mjs). LightCraft's Edit in Other
 * Editor hands over a 16-bit Deflate TIFF with an ICC profile and reads the same file back, and
 * other Craft apps link TIFF files; the ChimeraFX editor reads one, and writes the look back over
 * it in the same layout. Pure Node (node:zlib), no dependencies.
 *
 *   decodeTIFF(bytes) -> { width, height, depth: 8 | 16, data: RGBA (Uint8Array | Uint16Array, full
 *                          scale 255 / 65535), alpha: 'none' | 'straight' | 'premultiplied',
 *                          channels, icc: Buffer | null, keep: { tags… to write back } }
 *   encodeTIFF({ width, height, depth, data (RGBA), channels: 3 | 4, icc, keep }) -> Buffer
 *
 * Read: classic TIFF and BigTIFF, both byte orders, the first image; strips or tiles, chunky or
 * planar; no compression, LZW, Deflate (8 and 32946) and PackBits, with or without horizontal
 * differencing; 8 or 16-bit RGB or grayscale, with or without alpha (ExtraSamples). Other kinds
 * (float, CMYK, Lab, YCbCr, palette, 1-bit…) are refused with a message.
 * Write: what the Craft apps write themselves (craft-libs image-codecs, the `tiff` crate):
 * little-endian classic TIFF, chunky RGB or RGBA (unassociated alpha), Deflate with the
 * horizontal predictor, in strips; the source's ICC profile, XMP, resolution and description
 * tags are carried over.
 */
import zlib from 'node:zlib';

const { inflateSync, deflateSync } = zlib;

export class TIFFError extends Error {
  constructor(message) { super(message); this.name = 'TIFFError'; }
}

const MAX_PIXELS = 2 ** 28;
const T = {
  NewSubfileType: 254, ImageWidth: 256, ImageLength: 257, BitsPerSample: 258, Compression: 259,
  Photometric: 262, ImageDescription: 270, Make: 271, Model: 272, StripOffsets: 273, Orientation: 274,
  SamplesPerPixel: 277, RowsPerStrip: 278, StripByteCounts: 279, XResolution: 282, YResolution: 283,
  PlanarConfig: 284, ResolutionUnit: 296, Software: 305, DateTime: 306, Artist: 315, Predictor: 317,
  TileWidth: 322, TileLength: 323, TileOffsets: 324, TileByteCounts: 325, ExtraSamples: 338,
  SampleFormat: 339, Copyright: 33432, XMP: 700, ICC: 34675,
};
// Tags carried over unchanged when the look is written back (the pixels' own are rewritten).
const KEEP_TAGS = [T.ImageDescription, T.Make, T.Model, T.XResolution, T.YResolution, T.ResolutionUnit, T.DateTime, T.Artist, T.Copyright, T.XMP];
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };

class Reader {
  constructor(buf) {
    this.buf = buf;
    const bo = buf.toString('latin1', 0, 2);
    if (bo !== 'II' && bo !== 'MM') throw new TIFFError('not a TIFF file');
    this.le = bo === 'II';
    const magic = this.u16(2);
    if (magic === 42) { this.big = false; this.first = this.u32(4); }
    else if (magic === 43) {
      if (this.u16(4) !== 8) throw new TIFFError('unsupported BigTIFF offset size');
      this.big = true; this.first = this.u64(8);
    } else throw new TIFFError('not a TIFF file');
  }
  check(off, n) { if (!(off >= 0 && off + n <= this.buf.length)) throw new TIFFError('the TIFF file is cut off or damaged'); }
  u8(o) { this.check(o, 1); return this.buf[o]; }
  u16(o) { this.check(o, 2); return this.le ? this.buf.readUInt16LE(o) : this.buf.readUInt16BE(o); }
  u32(o) { this.check(o, 4); return this.le ? this.buf.readUInt32LE(o) : this.buf.readUInt32BE(o); }
  u64(o) {
    this.check(o, 8);
    const v = this.le ? this.buf.readBigUInt64LE(o) : this.buf.readBigUInt64BE(o);
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new TIFFError('the TIFF file is too large');
    return Number(v);
  }

  /** The first IFD: Map tag -> { type, count, raw (bytes as stored), values() }. */
  ifd(off) {
    const entries = new Map();
    const n = this.big ? this.u64(off) : this.u16(off);
    const size = this.big ? 20 : 12, start = off + (this.big ? 8 : 2);
    if (n > 4096) throw new TIFFError('the TIFF directory is damaged');
    for (let i = 0; i < n; i++) {
      const e = start + i * size;
      const tag = this.u16(e), type = this.u16(e + 2);
      const count = this.big ? this.u64(e + 4) : this.u32(e + 4);
      const unit = TYPE_SIZE[type];
      if (!unit) continue;
      const bytes = unit * count, inline = this.big ? 8 : 4;
      const at = bytes <= inline ? e + (this.big ? 12 : 8) : (this.big ? this.u64(e + 12) : this.u32(e + 8));
      this.check(at, bytes);
      entries.set(tag, { tag, type, count, at, raw: this.buf.subarray(at, at + bytes) });
    }
    return entries;
  }

  values(e) {
    if (!e) return null;
    const out = [];
    const step = TYPE_SIZE[e.type];
    for (let i = 0; i < e.count; i++) {
      const o = e.at + i * step;
      switch (e.type) {
        case 1: case 6: case 7: out.push(this.u8(o)); break;
        case 3: case 8: out.push(this.u16(o)); break;
        case 4: case 9: case 13: out.push(this.u32(o)); break;
        case 16: case 17: case 18: out.push(this.u64(o)); break;
        case 5: case 10: out.push(this.u32(o) / (this.u32(o + 4) || 1)); break;
        default: out.push(0);
      }
    }
    return out;
  }
}

/** TIFF LZW (MSB-first codes, early change), as libtiff writes it. */
function lzwDecode(src, expected) {
  const out = Buffer.alloc(expected);
  let o = 0, bitPos = 0, width = 9, next = 258, prev = -1;
  const total = src.length * 8;
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096), length = new Uint16Array(4096);
  for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; first[i] = i; length[i] = 1; }
  const stack = new Uint8Array(4096);
  const emit = (code) => {
    let n = length[code], c = code, k = n;
    while (k > 0) { stack[--k] = suffix[c]; c = prefix[c]; }
    for (let i = 0; i < n && o < expected; i++) out[o++] = stack[i];
  };
  while (bitPos + width <= total && o < expected) {
    let code = 0;
    for (let i = 0; i < width; i++) { code = (code << 1) | ((src[(bitPos + i) >> 3] >> (7 - ((bitPos + i) & 7))) & 1); }
    bitPos += width;
    if (code === 256) { width = 9; next = 258; prev = -1; continue; }
    if (code === 257) break;
    if (prev < 0) { if (code > 255) throw new TIFFError('damaged LZW data'); emit(code); prev = code; continue; }
    let entry;
    if (code < next) { emit(code); entry = first[code]; }
    else if (code === next) { entry = first[prev]; }
    else throw new TIFFError('damaged LZW data');
    if (next < 4096) {
      prefix[next] = prev; suffix[next] = entry; first[next] = first[prev]; length[next] = length[prev] + 1;
      if (code === next) emit(next);
      next++;
      if (next + 1 >= (1 << width) && width < 12) width++;
    } else if (code === next) emit(code);
    prev = code;
  }
  return out;
}

function packbitsDecode(src, expected) {
  const out = Buffer.alloc(expected);
  let i = 0, o = 0;
  while (i < src.length && o < expected) {
    const n = (src[i++] << 24) >> 24;
    if (n >= 0) { for (let k = 0; k <= n && o < expected; k++) out[o++] = src[i++]; }
    else if (n !== -128) { const v = src[i++]; for (let k = 0; k < 1 - n && o < expected; k++) out[o++] = v; }
  }
  return out;
}

function decompress(comp, data, expected) {
  switch (comp) {
    case 1: return data;
    case 5: return lzwDecode(data, expected);
    case 8: case 32946:
      try { return inflateSync(data, { maxOutputLength: expected + 65536 }); } catch (e) { throw new TIFFError(`the TIFF image data is damaged (${e.code || e.message})`); }
    case 32773: return packbitsDecode(data, expected);
    default: throw new TIFFError(`TIFF compression ${comp} isn’t supported (use no compression, LZW, ZIP or PackBits)`);
  }
}

export function decodeTIFF(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const r = new Reader(buf);
  const d = r.ifd(r.first);
  const one = (tag, def) => { const v = r.values(d.get(tag)); return v && v.length ? v[0] : def; };
  const width = one(T.ImageWidth, 0), height = one(T.ImageLength, 0);
  if (!(width > 0 && height > 0) || width * height > MAX_PIXELS) throw new TIFFError(`the TIFF is ${width} × ${height}, which is not supported`);
  const spp = one(T.SamplesPerPixel, 1);
  const bits = r.values(d.get(T.BitsPerSample)) || [1];
  const depth = bits[0];
  if (bits.some((b) => b !== depth) || (depth !== 8 && depth !== 16)) throw new TIFFError(`${depth}-bit TIFF files aren’t supported (8 or 16 bits per channel)`);
  const fmt = one(T.SampleFormat, 1);
  if (fmt !== 1) throw new TIFFError('floating-point and signed TIFF files aren’t supported (8 or 16-bit)');
  const photometric = one(T.Photometric, 2);
  const color = photometric === 2 ? 3 : (photometric === 1 || photometric === 0) ? 1 : 0;
  if (!color) throw new TIFFError(`this TIFF’s colour model (${photometric}) isn’t supported: save it as RGB or grayscale`);
  if (spp < color) throw new TIFFError('the TIFF has too few channels');
  const extra = r.values(d.get(T.ExtraSamples)) || [];
  const hasAlpha = spp > color && extra.length > 0 && (extra[0] === 1 || extra[0] === 2);
  const alpha = !hasAlpha ? 'none' : extra[0] === 1 ? 'premultiplied' : 'straight';
  const comp = one(T.Compression, 1), predictor = one(T.Predictor, 1);
  if (predictor !== 1 && predictor !== 2) throw new TIFFError(`TIFF predictor ${predictor} isn’t supported`);
  const planar = one(T.PlanarConfig, 1);
  const bps = depth / 8;
  const tiled = d.has(T.TileOffsets);
  const tw = tiled ? one(T.TileWidth, 0) : width;
  const th = tiled ? one(T.TileLength, 0) : Math.min(height, one(T.RowsPerStrip, height) || height);
  if (!(tw > 0 && th > 0) || tw * th > MAX_PIXELS) throw new TIFFError('the TIFF’s strips or tiles are damaged');
  const offsets = r.values(d.get(tiled ? T.TileOffsets : T.StripOffsets)) || [];
  const counts = r.values(d.get(tiled ? T.TileByteCounts : T.StripByteCounts)) || [];
  const across = Math.ceil(width / tw), down = Math.ceil(height / th);
  const planes = planar === 2 ? spp : 1, perChunk = planar === 2 ? 1 : spp;
  if (offsets.length < across * down * planes) throw new TIFFError('the TIFF has missing strips');

  // All samples, chunky, at the file's depth.
  const samples = depth === 16 ? new Uint16Array(width * height * spp) : new Uint8Array(width * height * spp);
  for (let p = 0; p < planes; p++) {
    for (let ty = 0; ty < down; ty++) {
      for (let tx = 0; tx < across; tx++) {
        const idx = p * across * down + ty * across + tx;
        const rowsHere = tiled ? th : Math.min(th, height - ty * th);
        const rowBytes = tw * perChunk * bps, expected = rowBytes * rowsHere;
        r.check(offsets[idx], counts[idx] || 0);
        const raw = decompress(comp, buf.subarray(offsets[idx], offsets[idx] + (counts[idx] || 0)), expected);
        if (raw.length < expected) throw new TIFFError('the TIFF image data is cut off');
        for (let y = 0; y < rowsHere; y++) {
          const Y = ty * th + y;
          // Undo horizontal differencing on this row, at the sample size, in the file's byte order.
          const vals = depth === 16 ? new Uint16Array(tw * perChunk) : new Uint8Array(tw * perChunk);
          for (let i = 0; i < tw * perChunk; i++) {
            const o = y * rowBytes + i * bps;
            vals[i] = depth === 16 ? (r.le ? raw[o] | (raw[o + 1] << 8) : (raw[o] << 8) | raw[o + 1]) : raw[o];
          }
          if (predictor === 2) {
            const mask = depth === 16 ? 0xffff : 0xff;
            for (let i = perChunk; i < tw * perChunk; i++) vals[i] = (vals[i] + vals[i - perChunk]) & mask;
          }
          if (Y >= height) continue;
          for (let x = 0; x < tw; x++) {
            const X = tx * tw + x;
            if (X >= width) break;
            const base = (Y * width + X) * spp;
            if (planar === 2) samples[base + p] = vals[x];
            else for (let c = 0; c < spp; c++) samples[base + c] = vals[x * spp + c];
          }
        }
      }
    }
  }

  const full = depth === 16 ? 65535 : 255;
  const data = depth === 16 ? new Uint16Array(width * height * 4) : new Uint8Array(width * height * 4);
  for (let i = 0, s = 0, o = 0; i < width * height; i++, s += spp, o += 4) {
    let rr, gg, bb;
    if (color === 3) { rr = samples[s]; gg = samples[s + 1]; bb = samples[s + 2]; }
    else { rr = gg = bb = photometric === 0 ? full - samples[s] : samples[s]; }
    let a = hasAlpha ? samples[s + color] : full;
    if (alpha === 'premultiplied' && a > 0 && a < full) {
      const k = full / a;
      rr = Math.min(full, Math.round(rr * k)); gg = Math.min(full, Math.round(gg * k)); bb = Math.min(full, Math.round(bb * k));
    }
    data[o] = rr; data[o + 1] = gg; data[o + 2] = bb; data[o + 3] = a;
  }

  const iccEntry = d.get(T.ICC);
  const keep = [];
  for (const tag of KEEP_TAGS) { const e = d.get(tag); if (e) keep.push({ tag, type: e.type, count: e.count, raw: Buffer.from(e.raw), le: r.le }); }
  return {
    width, height, depth, data, alpha, channels: color === 3 ? (hasAlpha ? 4 : 3) : (hasAlpha ? 4 : 3), gray: color === 1,
    icc: iccEntry ? Buffer.from(iccEntry.raw) : null, keep, compression: comp,
  };
}

// --- writing -------------------------------------------------------------------------------

/** Re-encodes a kept entry's values in little-endian order (the file being read may be big-endian). */
function toLE(entry) {
  if (entry.le) return entry.raw;
  const unit = TYPE_SIZE[entry.type], out = Buffer.from(entry.raw);
  if (unit === 1) return out;
  const half = entry.type === 5 || entry.type === 10;   // rationals are two LONGs
  const step = half ? 4 : unit;
  for (let o = 0; o + step <= out.length; o += step) out.subarray(o, o + step).reverse();
  return out;
}

/**
 * RGBA -> TIFF bytes. opts: { channels (3 drops alpha, 4 keeps it), icc, keep, rowsPerStrip,
 * level }. 8 or 16 bits per channel, chunky, Deflate + horizontal predictor.
 */
export function encodeTIFF({ width: w, height: h, depth = 16, data, channels = 4, icc = null, keep = [] }, opts = {}) {
  if (!(w > 0 && h > 0) || w * h > MAX_PIXELS) throw new TIFFError(`can't write a ${w} × ${h} TIFF`);
  if (depth !== 8 && depth !== 16) throw new TIFFError(`can't write a ${depth}-bit TIFF`);
  const spp = channels === 3 ? 3 : 4, bps = depth / 8, rowBytes = w * spp * bps;
  const rps = Math.max(1, Math.min(h, opts.rowsPerStrip || Math.floor((1 << 20) / rowBytes) || 1));
  const strips = [];
  const row = depth === 16 ? new Uint16Array(w * spp) : new Uint8Array(w * spp);
  for (let y0 = 0; y0 < h; y0 += rps) {
    const rows = Math.min(rps, h - y0), raw = Buffer.alloc(rows * rowBytes);
    for (let y = 0; y < rows; y++) {
      const src = (y0 + y) * w * 4;
      for (let x = 0; x < w; x++) for (let c = 0; c < spp; c++) row[x * spp + c] = data[src + x * 4 + c];
      // Horizontal differencing, from the right so each value still sees its unchanged neighbour.
      const mask = depth === 16 ? 0xffff : 0xff, o = y * rowBytes;
      for (let i = w * spp - 1; i >= spp; i--) {
        const v = (row[i] - row[i - spp]) & mask;
        if (depth === 16) raw.writeUInt16LE(v, o + i * 2); else raw[o + i] = v;
      }
      for (let i = 0; i < spp; i++) { if (depth === 16) raw.writeUInt16LE(row[i], o + i * 2); else raw[o + i] = row[i]; }
    }
    strips.push(deflateSync(raw, { level: opts.level === undefined ? 4 : opts.level }));
  }

  // Entries: [tag, type, values | Buffer]. Values that don't fit in 4 bytes go after the IFD.
  const entries = [
    [T.NewSubfileType, 4, [0]], [T.ImageWidth, 4, [w]], [T.ImageLength, 4, [h]],
    [T.BitsPerSample, 3, new Array(spp).fill(depth)], [T.Compression, 3, [8]], [T.Photometric, 3, [2]],
    [T.StripOffsets, 4, strips.map(() => 0)], [T.Orientation, 3, [1]], [T.SamplesPerPixel, 3, [spp]],
    [T.RowsPerStrip, 4, [rps]], [T.StripByteCounts, 4, strips.map((s) => s.length)], [T.PlanarConfig, 3, [1]],
    [T.Software, 2, Buffer.from('ChimeraFX\0', 'latin1')], [T.Predictor, 3, [2]],
  ];
  if (spp === 4) entries.push([T.ExtraSamples, 3, [2]]);
  entries.push([T.SampleFormat, 3, new Array(spp).fill(1)]);
  for (const k of keep || []) if (KEEP_TAGS.includes(k.tag)) entries.push([k.tag, k.type, toLE(k), k.count]);
  if (icc && icc.length) entries.push([T.ICC, 7, Buffer.from(icc)]);
  entries.sort((a, b) => a[0] - b[0]);

  const bytesOf = ([, type, v]) => {
    if (Buffer.isBuffer(v)) return v;
    const unit = TYPE_SIZE[type], b = Buffer.alloc(unit * v.length);
    v.forEach((x, i) => { if (unit === 2) b.writeUInt16LE(x, i * 2); else if (unit === 4) b.writeUInt32LE(x >>> 0, i * 4); else b[i] = x; });
    return b;
  };
  const ifdSize = 2 + entries.length * 12 + 4;
  const ifdAt = 8;
  let extraAt = ifdAt + ifdSize;
  const extras = [];
  const placed = entries.map((e) => {
    const b = bytesOf(e);
    const count = e[3] !== undefined ? e[3] : (Buffer.isBuffer(e[2]) ? b.length / TYPE_SIZE[e[1]] : e[2].length);
    if (b.length <= 4) return { e, b, count, at: -1 };
    const at = extraAt + (extraAt & 1);   // word-aligned values
    extraAt = at + b.length;
    extras.push({ at, b });
    return { e, b, count, at };
  });
  let dataAt = extraAt + (extraAt & 1);
  const stripAt = strips.map((s) => { const a = dataAt; dataAt += s.length; return a; });
  // The strip offsets are known now: patch them into their entry.
  const so = placed.find((p) => p.e[0] === T.StripOffsets);
  const sob = Buffer.alloc(4 * strips.length);
  stripAt.forEach((a, i) => sob.writeUInt32LE(a, i * 4));
  if (so.at < 0) so.b = sob; else { const x = extras.find((q) => q.at === so.at); x.b = sob; }
  if (dataAt > 0xffffffff) throw new TIFFError('the image is too large for a classic TIFF');

  const out = Buffer.alloc(dataAt);
  out.write('II', 0, 'latin1'); out.writeUInt16LE(42, 2); out.writeUInt32LE(ifdAt, 4);
  out.writeUInt16LE(entries.length, ifdAt);
  placed.forEach((p, i) => {
    const o = ifdAt + 2 + i * 12;
    out.writeUInt16LE(p.e[0], o); out.writeUInt16LE(p.e[1], o + 2); out.writeUInt32LE(p.count, o + 4);
    if (p.at < 0) p.b.copy(out, o + 8); else out.writeUInt32LE(p.at, o + 8);
  });
  out.writeUInt32LE(0, ifdAt + 2 + entries.length * 12);
  for (const x of extras) x.b.copy(out, x.at);
  strips.forEach((s, i) => s.copy(out, stripAt[i]));
  return out;
}
