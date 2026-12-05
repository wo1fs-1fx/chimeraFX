/*
 * ChimeraFX as an external image editor (docs/CRAFT.md, "Edit a file"): the Studio opens on an
 * image file, and Apply writes the look back into that file, in its own format, bit depth,
 * channels and colour profile. The app that handed over the file reads it back:
 *   - LightCraft: Photo › Edit In › Edit in Other Editor makes a 16-bit TIFF copy, stacks it on the
 *     original and reloads it when its window gets the focus back;
 *   - VectorCraft: Edit Original on a linked image; the link updates when the file changes;
 *   - FigCraft, DesignCraft, TextureCraft: images linked to files (update the link afterwards);
 *   - any other app with an "external editor" setting, or the Finder's Open With.
 *
 * Every Apply renders from the pixels as they were when the file was read, so applying again
 * replaces the look instead of stacking it on the last one. Reload reads the file again (after
 * another app changed it). The strength is mixed into the pixels: a file has no layer opacity.
 *
 * Formats: PNG and TIFF (8 or 16 bits, RGB or gray, with or without alpha), read and written
 * here; JPEG through macOS's `sips` (written back at quality 95).
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { decodePNG, encodePNG } from './png.mjs';
import { decodeTIFF, encodeTIFF } from './tiff.mjs';
import { BridgeError, removeQuietly } from './bridge.mjs';
import { normalizeLook, renderImage } from './render.mjs';

export const FORMATS = { '.png': 'png', '.tif': 'tiff', '.tiff': 'tiff', '.jpg': 'jpeg', '.jpeg': 'jpeg' };

export function formatOf(path) {
  return FORMATS[extname(path).toLowerCase()] || null;
}

function sips(args) {
  try {
    execFileSync('/usr/bin/sips', args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120000 });
  } catch (e) {
    throw new BridgeError(`macOS couldn’t convert the JPEG (${String(e.stderr || e.message).trim().split('\n').pop()})`, 500);
  }
}

/**
 * Reads an image file -> { image: { width, height, depth, data RGBA }, meta } where meta holds
 * what writing it back needs (format, channels, profile, kept TIFF tags).
 */
export function readImageFile(path) {
  const format = formatOf(path);
  if (!format) throw new BridgeError(`ChimeraFX can’t edit ${extname(path) || 'this kind of'} files: use PNG, TIFF or JPEG.`, 415);
  let bytes;
  try { bytes = readFileSync(path); } catch (e) { throw new BridgeError(`Can’t read ${path}: ${e.message}`, 404); }
  try {
    if (format === 'png') {
      const p = decodePNG(bytes);
      return { image: { width: p.width, height: p.height, depth: p.depth, data: p.data }, meta: { format, channels: p.alpha ? 4 : 3, iccp: p.iccp, srgb: p.srgb } };
    }
    if (format === 'tiff') {
      const t = decodeTIFF(bytes);
      return { image: { width: t.width, height: t.height, depth: t.depth, data: t.data }, meta: { format, channels: t.channels, icc: t.icc, keep: t.keep } };
    }
    // JPEG: macOS converts it to PNG and back (the profile travels with it).
    if (process.platform !== 'darwin') throw new BridgeError('JPEG files can be edited on macOS only: save the image as PNG or TIFF.', 415);
    const dir = mkdtempSync(join(tmpdir(), 'chimerafx-jpeg-'));
    try {
      const png = join(dir, 'in.png');
      sips(['-s', 'format', 'png', path, '--out', png]);
      const p = decodePNG(readFileSync(png));
      return { image: { width: p.width, height: p.height, depth: p.depth, data: p.data }, meta: { format, channels: 3, iccp: p.iccp, srgb: p.srgb } };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } catch (e) {
    if (e instanceof BridgeError) throw e;
    throw new BridgeError(`${basename(path)} can’t be read: ${e.message}`, 415);
  }
}

/** Encodes `image` the way `meta` says and replaces `path` atomically (same folder, same mode). */
export function writeImageFile(path, image, meta) {
  let bytes;
  if (meta.format === 'png') bytes = encodePNG({ ...image, channels: meta.channels, iccp: meta.iccp, srgb: meta.srgb });
  else if (meta.format === 'tiff') bytes = encodeTIFF({ ...image, channels: meta.channels, icc: meta.icc, keep: meta.keep });
  else if (meta.format === 'jpeg') {
    const dir = mkdtempSync(join(tmpdir(), 'chimerafx-jpeg-'));
    try {
      const png = join(dir, 'out.png'), jpg = join(dir, 'out.jpg');
      const eight = image.depth === 8 ? image : to8(image);
      writeFileSync(png, encodePNG({ ...eight, channels: 3, iccp: meta.iccp, srgb: meta.srgb }));
      sips(['-s', 'format', 'jpeg', '-s', 'formatOptions', '95', png, '--out', jpg]);
      bytes = readFileSync(jpg);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } else throw new BridgeError(`can’t write ${meta.format} files`, 500);
  const tmp = join(dirname(path), `.${basename(path)}.chimerafx-${process.pid}.tmp`);
  let mode = null;
  try { mode = statSync(path).mode & 0o7777; } catch (e) { mode = null; }
  try {
    writeFileSync(tmp, bytes);
    if (mode !== null) chmodSync(tmp, mode);
    renameSync(tmp, path);   // the file is never half-written, even if this process dies
  } catch (e) {
    removeQuietly(tmp);
    throw new BridgeError(`Can’t write ${path}: ${e.message}`, 500);
  }
  return bytes.length;
}

function to8(image) {
  const d = new Uint8Array(image.data.length);
  for (let i = 0; i < d.length; i++) d[i] = Math.round(image.data[i] / 257);
  return { width: image.width, height: image.height, depth: 8, data: d };
}

function stamp(path) {
  try { const s = statSync(path); return `${s.size}:${s.mtimeMs}`; } catch (e) { return null; }
}

/** The bridge adapter for one file. opts: { LS, label (the app that opened it, for messages) }. */
export function fileAdapter(path, { LS }) {
  const state = { image: null, meta: null, stamp: null };
  const name = basename(path);
  return {
    id: 'file',
    name: 'File',
    path,
    async read() {
      if (!existsSync(path)) throw new BridgeError(`${path} doesn’t exist any more.`, 404);
      const r = readImageFile(path);
      state.image = r.image;
      state.meta = r.meta;
      state.stamp = stamp(path);
      return {
        info: {
          docName: name, layerName: '', width: r.image.width, height: r.image.height, bitDepth: r.image.depth,
          file: path, format: r.meta.format.toUpperCase(),
        },
        image: r.image,
      };
    },
    async apply(look, options, ctx) {
      if (!state.image) throw new BridgeError('Nothing was read from the file yet: click Reload.', 409);
      // Another app wrote the file since it was read: writing now would throw its work away.
      const now = stamp(path);
      if (state.stamp && now !== state.stamp) {
        throw new BridgeError(`${name} changed on disk since ChimeraFX read it. Click Reload to read it again, then Apply.`, 409);
      }
      const norm = normalizeLook(LS, look);
      const out = renderImage(LS, state.image, norm, { bake: true, lutCache: ctx && ctx.lutCache });
      writeImageFile(path, out, state.meta);
      state.stamp = stamp(path);
      const s = Math.round(100 * Math.min(1, Math.max(0, norm.strength === undefined ? 1 : norm.strength)));
      return { message: `Wrote “${norm.name || 'Look'}” into ${name}${s < 100 ? ` (Strength ${s}% mixed in)` : ''}. Switch back to the app that opened it to see it.` };
    },
  };
}
