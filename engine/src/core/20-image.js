/*
 * ChimeraFX engine — image container and I/O (decode/encode, resize, sampling).
 *
 * LS.Image holds LINEAR float RGB (interleaved, 3 floats per pixel) plus an
 * optional straight (non-premultiplied) alpha plane.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;
  var I = LS.image = {};

  function LSImage(width, height, rgb, alpha) {
    this.width = width | 0;
    this.height = height | 0;
    this.rgb = rgb || new Float32Array(this.width * this.height * 3);
    this.alpha = alpha || null;
  }
  LSImage.prototype.clone = function () {
    return new LSImage(this.width, this.height, new Float32Array(this.rgb), this.alpha ? new Float32Array(this.alpha) : null);
  };
  LSImage.prototype.pixelCount = function () { return this.width * this.height; };
  LS.Image = LSImage;

  I.create = function (width, height, withAlpha) {
    var img = new LSImage(width, height);
    if (withAlpha) { img.alpha = new Float32Array(width * height); img.alpha.fill(1); }
    return img;
  };

  /**
   * Decode an interleaved pixel buffer (Photoshop imaging data, canvas ImageData...)
   * into a linear LS.Image.
   *  opts.components: 3 or 4 (default 4 if data.length === w*h*4)
   *  opts.bitDepth: 8 | 16 | 32 (default from typed array type)
   *  opts.linear: true if values are already linear light (Photoshop 32-bit docs)
   *  opts.maxValue: integer full-scale for 16-bit data (Photoshop uses 32768)
   *  opts.out: an LS.Image of the same size to decode into (its buffers are reused), so a
   *            render can re-decode the original without allocating (multi-pass looks)
   */
  I.fromInterleaved = function (data, width, height, opts) {
    opts = opts || {};
    var n = width * height;
    var comps = opts.components || (data.length >= n * 4 ? 4 : 3);
    var depth = opts.bitDepth || (data instanceof Float32Array ? 32 : (data instanceof Uint16Array ? 16 : 8));
    var img = opts.out || new LSImage(width, height);
    if (img.width !== width || img.height !== height || !img.rgb || img.rgb.length !== n * 3) {
      throw new Error('fromInterleaved: opts.out must be a ' + width + 'x' + height + ' image');
    }
    var rgb = img.rgb;
    var alpha = comps === 4 ? (opts.out && img.alpha && img.alpha.length === n ? img.alpha : new Float32Array(n)) : null;
    var i, p, q;
    if (depth === 8) {
      var T8 = opts.linear ? null : C.decodeTable8();
      for (i = 0, p = 0, q = 0; i < n; i++, p += comps, q += 3) {
        if (T8) { rgb[q] = T8[data[p]]; rgb[q + 1] = T8[data[p + 1]]; rgb[q + 2] = T8[data[p + 2]]; }
        else { rgb[q] = data[p] / 255; rgb[q + 1] = data[p + 1] / 255; rgb[q + 2] = data[p + 2] / 255; }
        if (alpha) alpha[i] = data[p + 3] / 255;
      }
    } else if (depth === 16) {
      var max = opts.maxValue || 32768;
      if (max === 32768 && !opts.linear) {
        var T16 = C.decodeTable16();
        for (i = 0, p = 0, q = 0; i < n; i++, p += comps, q += 3) {
          rgb[q] = T16[Math.min(32768, data[p])];
          rgb[q + 1] = T16[Math.min(32768, data[p + 1])];
          rgb[q + 2] = T16[Math.min(32768, data[p + 2])];
          if (alpha) alpha[i] = Math.min(1, data[p + 3] / max);
        }
      } else {
        for (i = 0, p = 0, q = 0; i < n; i++, p += comps, q += 3) {
          for (var c = 0; c < 3; c++) {
            var v = data[p + c] / max;
            rgb[q + c] = opts.linear ? v : C.srgbToLinear(v);
          }
          if (alpha) alpha[i] = Math.min(1, data[p + 3] / max);
        }
      }
    } else { // 32-bit float
      for (i = 0, p = 0, q = 0; i < n; i++, p += comps, q += 3) {
        for (var c2 = 0; c2 < 3; c2++) {
          var f = data[p + c2];
          f = (f > 0 && isFinite(f)) ? f : 0;
          rgb[q + c2] = opts.linear ? f : C.srgbToLinear(f);
        }
        if (alpha) alpha[i] = U.clamp01(data[p + 3]);
      }
    }
    img.alpha = alpha;
    return img;
  };

  /** Browser ImageData (RGBA8) -> LS.Image. */
  I.fromImageData = function (imageData) {
    return I.fromInterleaved(imageData.data, imageData.width, imageData.height, { components: 4, bitDepth: 8 });
  };

  // Deterministic TPDF dither in [-1, 1) LSB.
  function dither(x, y, c) {
    var h1 = LS.noise.hash2(x, y, 7919 + c), h2 = LS.noise.hash2(x, y, 104729 + c);
    return (h1 - h2) / 4294967296;
  }

  /**
   * Encode a linear LS.Image back to an interleaved buffer.
   *  opts.components: 3 | 4 (default: 4 if img.alpha or opts.original has 4 comps, else 3)
   *  opts.bitDepth: 8 | 16 | 32 (default 8)
   *  opts.maxValue: 16-bit full scale (default 32768)
   *  opts.linear: write linear values (32-bit Photoshop docs)
   *  opts.original + opts.strength: blend with the original ENCODED pixels
   *      (same layout) like layer opacity: out = orig + (look - orig) * strength
   *  opts.dither: add TPDF dither for 8-bit output (default true)
   *  opts.out: optional destination typed array
   *  opts.rowStart/rowEnd: encode only a band of rows (for progressive work)
   */
  I.toInterleaved = function (img, opts) {
    opts = opts || {};
    var w = img.width, h = img.height, n = w * h;
    var depth = opts.bitDepth || 8;
    var comps = opts.components || ((img.alpha || (opts.original && opts.original.length >= n * 4)) ? 4 : 3);
    var out = opts.out;
    if (!out) {
      if (depth === 8) out = new Uint8Array(n * comps);
      else if (depth === 16) out = new Uint16Array(n * comps);
      else out = new Float32Array(n * comps);
    }
    var orig = opts.original || null;
    var s = opts.strength === undefined ? 1 : U.clamp01(opts.strength);
    if (s >= 1) orig = null;
    var max = depth === 16 ? (opts.maxValue || 32768) : (depth === 8 ? 255 : 1);
    var doDither = depth === 8 && opts.dither !== false;
    var rgb = img.rgb, alpha = img.alpha;
    var y0 = opts.rowStart || 0, y1 = opts.rowEnd === undefined ? h : opts.rowEnd;
    for (var y = y0; y < y1; y++) {
      for (var x = 0; x < w; x++) {
        var i = y * w + x, q = i * 3, p = i * comps;
        for (var c = 0; c < 3; c++) {
          var v = rgb[q + c];
          var e;
          if (depth === 32) {
            e = opts.linear ? (v > 0 ? v : 0) : C.encode01(v);
            if (orig) e = orig[p + c] + (e - orig[p + c]) * s;
            out[p + c] = e;
            continue;
          }
          e = C.encode01(v) * max;
          if (orig) e = orig[p + c] + (e - orig[p + c]) * s;
          if (doDither) e += dither(x, y, c) * 0.5;
          e = Math.round(e);
          out[p + c] = e < 0 ? 0 : (e > max ? max : e);
        }
        if (comps === 4) {
          var a;
          if (alpha) a = alpha[i] * max; else a = max;
          if (orig && !alpha) a = orig[p + 3];
          out[p + 3] = depth === 32 ? a : Math.round(a);
        }
      }
    }
    return out;
  };

  /**
   * Fast display -> linear for d in [0, 1] (clamped): the 16-bit decode table with linear
   * interpolation (error < 1e-9; no Math.pow per pixel).
   */
  var DEC16 = null;
  I.decode01 = function (d) {
    var T = DEC16 || (DEC16 = C.decodeTable16());
    if (!(d > 0)) return 0;
    if (d >= 1) return T[32768];
    var f = d * 32768, i = f | 0;
    return T[i] + (T[i + 1] - T[i]) * (f - i);
  };

  /**
   * The "flatten" step: blends `img` toward `original` by `s` like layer opacity, inside
   * the render. A look whose Top group is active runs it right before the Top tools, so
   * Strength fades everything below Top and Top stays at 100% (90-pipeline.js).
   *  original: an LS.Image (linear) or the interleaved source pixels
   *            { data, components, bitDepth, maxValue (16-bit full scale, default 32768), linear }
   *  opts.linear: blend linear values with no clipping (Photoshop 32-bit documents, which apply
   *            layer opacity in linear light). Default: blend sRGB-encoded values clipped to
   *            [0, 1] — the same math as toInterleaved's strength (8/16-bit, previews), so the
   *            result also clips like a Photoshop 8/16-bit layer would.
   *  opts.rowStart / opts.rowEnd: process a band of rows (async renders)
   * Mutates and returns img. At s >= 1 the original is never read: display mode only clips,
   * linear mode leaves img unchanged.
   */
  I.flatten = function (img, original, s, opts) {
    opts = opts || {};
    var w = img.width, h = img.height, n = w * h, rgb = img.rgb;
    var enc = C.encode01, dec = I.decode01;
    s = U.clamp01(U.finite(s, 1));
    var linear = !!opts.linear;
    var y0 = opts.rowStart || 0, y1 = opts.rowEnd === undefined ? h : opts.rowEnd;
    var i, i0 = y0 * w * 3, i1 = y1 * w * 3;
    if (s >= 1) {
      if (!linear) for (i = i0; i < i1; i++) rgb[i] = dec(enc(rgb[i]));
      return img;
    }
    if (!original) throw new Error('flatten: the original image is required when strength < 1');
    if (original instanceof LSImage) {
      var o = original.rgb, od;
      if (linear) for (i = i0; i < i1; i++) rgb[i] = o[i] + (rgb[i] - o[i]) * s;
      else for (i = i0; i < i1; i++) { od = enc(o[i]); rgb[i] = dec(od + (enc(rgb[i]) - od) * s); }
      return img;
    }
    var data = original.data;
    var comps = original.components || (data.length >= n * 4 ? 4 : 3);
    var depth = original.bitDepth || (data instanceof Float32Array ? 32 : (data instanceof Uint16Array ? 16 : 8));
    var max = depth === 16 ? (original.maxValue || 32768) : (depth === 8 ? 255 : 1);
    var srcLinear = !!original.linear;
    // The original's linear value, decoded exactly like fromInterleaved does.
    var T8 = depth === 8 && !srcLinear ? C.decodeTable8() : null;
    var T16 = depth === 16 && max === 32768 && !srcLinear ? C.decodeTable16() : null;
    function origLinear(raw) {
      if (T8) return T8[raw];
      if (T16) return T16[Math.min(32768, raw)];
      if (!(raw > 0) || !isFinite(raw)) return 0;
      return srcLinear ? raw / max : C.srgbToLinear(raw / max);
    }
    for (var px = y0 * w, pEnd = y1 * w; px < pEnd; px++) {
      var p = px * comps, q = px * 3;
      for (var c = 0; c < 3; c++) {
        var raw = data[p + c], v = rgb[q + c];
        if (linear) {
          var ol = origLinear(raw);
          rgb[q + c] = ol + (v - ol) * s;
        } else {
          var d0 = srcLinear ? enc(raw / max) : (raw > 0 ? (raw < max ? raw / max : 1) : 0);
          rgb[q + c] = dec(d0 + (enc(v) - d0) * s);
        }
      }
    }
    return img;
  };

  /** LS.Image -> RGBA8 array (Uint8ClampedArray for canvas ImageData). */
  I.toRGBA8 = function (img, opts) {
    opts = opts || {};
    var out = opts.out || new Uint8ClampedArray(img.width * img.height * 4);
    I.toInterleaved(img, { components: 4, bitDepth: 8, out: out, original: opts.original, strength: opts.strength, dither: opts.dither });
    if (!img.alpha && !opts.keepAlpha) {
      for (var i = 3; i < out.length; i += 4) out[i] = 255;
    }
    return out;
  };

  // ---------------------------------------------------------------------------
  // Resampling
  // ---------------------------------------------------------------------------

  // Builds area-average weights for resampling srcN -> dstN samples (dstN <= srcN).
  function areaWeights(srcN, dstN) {
    var scale = srcN / dstN, idx = [], wts = [], starts = new Int32Array(dstN + 1);
    for (var d = 0; d < dstN; d++) {
      starts[d] = idx.length;
      var a = d * scale, b = a + scale;
      var i0 = Math.floor(a), i1 = Math.min(srcN, Math.ceil(b));
      for (var i = i0; i < i1; i++) {
        var w = Math.min(i + 1, b) - Math.max(i, a);
        if (w > 1e-9) { idx.push(i); wts.push(w / scale); }
      }
    }
    starts[dstN] = idx.length;
    return { idx: Int32Array.from(idx), wts: Float32Array.from(wts), starts: starts };
  }
  // Bilinear (tent) weights for upsampling srcN -> dstN (dstN > srcN), pixel-center aligned.
  function tentWeights(srcN, dstN) {
    var scale = srcN / dstN, idx = [], wts = [], starts = new Int32Array(dstN + 1);
    for (var d = 0; d < dstN; d++) {
      starts[d] = idx.length;
      var s = (d + 0.5) * scale - 0.5;
      var i0 = Math.floor(s), t = s - i0;
      var a = Math.max(0, Math.min(srcN - 1, i0)), b = Math.max(0, Math.min(srcN - 1, i0 + 1));
      if (a === b) { idx.push(a); wts.push(1); }
      else { idx.push(a); wts.push(1 - t); idx.push(b); wts.push(t); }
    }
    starts[dstN] = idx.length;
    return { idx: Int32Array.from(idx), wts: Float32Array.from(wts), starts: starts };
  }

  // Resample a planar-interleaved float buffer along X then Y.
  function resampleBuffer(src, sw, sh, ch, dw, dh) {
    var wx = dw <= sw ? areaWeights(sw, dw) : tentWeights(sw, dw);
    var wy = dh <= sh ? areaWeights(sh, dh) : tentWeights(sh, dh);
    var tmp = new Float32Array(dw * sh * ch);
    var x, y, c, k;
    for (y = 0; y < sh; y++) {
      var srow = y * sw * ch, trow = y * dw * ch;
      for (x = 0; x < dw; x++) {
        var k0 = wx.starts[x], k1 = wx.starts[x + 1];
        for (c = 0; c < ch; c++) {
          var acc = 0;
          for (k = k0; k < k1; k++) acc += src[srow + wx.idx[k] * ch + c] * wx.wts[k];
          tmp[trow + x * ch + c] = acc;
        }
      }
    }
    var out = new Float32Array(dw * dh * ch);
    var rowLen = dw * ch;
    for (y = 0; y < dh; y++) {
      var j0 = wy.starts[y], j1 = wy.starts[y + 1], orow = y * rowLen;
      for (k = j0; k < j1; k++) {
        var wgt = wy.wts[k], trow2 = wy.idx[k] * rowLen;
        for (x = 0; x < rowLen; x++) out[orow + x] += tmp[trow2 + x] * wgt;
      }
    }
    return out;
  }
  I.resampleBuffer = resampleBuffer;

  /** Resize an LS.Image (area-average when shrinking, bilinear when enlarging). */
  I.resize = function (img, dw, dh) {
    dw = Math.max(1, dw | 0); dh = Math.max(1, dh | 0);
    if (dw === img.width && dh === img.height) return img.clone();
    if (!img.alpha) return new LSImage(dw, dh, resampleBuffer(img.rgb, img.width, img.height, 3, dw, dh), null);
    // Premultiplied resampling so transparent pixels don't bleed their color.
    var n = img.width * img.height, pm = new Float32Array(n * 4);
    for (var i = 0; i < n; i++) {
      var a = img.alpha[i];
      pm[i * 4] = img.rgb[i * 3] * a; pm[i * 4 + 1] = img.rgb[i * 3 + 1] * a; pm[i * 4 + 2] = img.rgb[i * 3 + 2] * a; pm[i * 4 + 3] = a;
    }
    var r = resampleBuffer(pm, img.width, img.height, 4, dw, dh);
    var out = new LSImage(dw, dh, null, new Float32Array(dw * dh));
    for (var j = 0; j < dw * dh; j++) {
      var aa = r[j * 4 + 3], inv = aa > 1e-6 ? 1 / aa : 0;
      out.rgb[j * 3] = r[j * 4] * inv; out.rgb[j * 3 + 1] = r[j * 4 + 1] * inv; out.rgb[j * 3 + 2] = r[j * 4 + 2] * inv;
      out.alpha[j] = U.clamp01(aa);
    }
    return out;
  };

  /** Scale so the longest edge is at most maxEdge (returns the same image if already small). */
  I.fitWithin = function (img, maxEdge) {
    var m = Math.max(img.width, img.height);
    if (m <= maxEdge) return img;
    var s = maxEdge / m;
    return I.resize(img, Math.max(1, Math.round(img.width * s)), Math.max(1, Math.round(img.height * s)));
  };

  /**
   * Bilinear sample of an interleaved float buffer at pixel coordinates (x, y),
   * where pixel i spans [i, i+1) and its center is i + 0.5. Clamp-to-edge.
   */
  I.sampleBuffer = function (buf, w, h, ch, x, y, out) {
    var fx = x - 0.5, fy = y - 0.5;
    var ix = Math.floor(fx), iy = Math.floor(fy);
    var tx = fx - ix, ty = fy - iy;
    var x0 = ix < 0 ? 0 : (ix >= w ? w - 1 : ix), x1 = ix + 1 < 0 ? 0 : (ix + 1 >= w ? w - 1 : ix + 1);
    var y0 = iy < 0 ? 0 : (iy >= h ? h - 1 : iy), y1 = iy + 1 < 0 ? 0 : (iy + 1 >= h ? h - 1 : iy + 1);
    var a = (y0 * w + x0) * ch, b = (y0 * w + x1) * ch, c = (y1 * w + x0) * ch, d = (y1 * w + x1) * ch;
    for (var k = 0; k < ch; k++) {
      var top = buf[a + k] + (buf[b + k] - buf[a + k]) * tx;
      var bot = buf[c + k] + (buf[d + k] - buf[c + k]) * tx;
      out[k] = top + (bot - top) * ty;
    }
    return out;
  };

  /** Bilinear sample of an LS.Image's RGB at pixel coords. */
  I.sample = function (img, x, y, out) {
    return I.sampleBuffer(img.rgb, img.width, img.height, 3, x, y, out || [0, 0, 0]);
  };

  /** Mean linear luminance (useful for tests / auto tools). */
  I.meanLuma = function (img) {
    var s = 0, rgb = img.rgb, n = img.width * img.height;
    for (var i = 0; i < n; i++) s += 0.2126 * rgb[i * 3] + 0.7152 * rgb[i * 3 + 1] + 0.0722 * rgb[i * 3 + 2];
    return s / Math.max(1, n);
  };
})(globalThis.ChimeraFX);
