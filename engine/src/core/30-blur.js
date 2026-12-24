/*
 * ChimeraFX engine — blurs and image pyramids.
 *
 * All blurs are resolution independent when callers express sigma relative to
 * the image size (see ctx.unit in the pipeline). Large blurs run on a
 * downsampled pyramid level, so cost stays roughly constant with radius and the
 * preview proxy and the full-resolution render produce matching results.
 */
(function (LS) {
  'use strict';
  var B = LS.blur = {};

  /**
   * Box widths (odd) whose n-fold convolution approximates a Gaussian of sigma. After Ivan
   * Kutskir's boxesForGauss (MIT License: THIRD_PARTY_NOTICES.md).
   */
  B.boxesForGauss = function (sigma, n) {
    var wIdeal = Math.sqrt((12 * sigma * sigma / n) + 1);
    var wl = Math.floor(wIdeal);
    if (wl % 2 === 0) wl--;
    var wu = wl + 2;
    var mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
    var m = Math.round(mIdeal);
    var sizes = [];
    for (var i = 0; i < n; i++) sizes.push(i < m ? wl : wu);
    return sizes;
  };

  // Horizontal running-sum box blur, radius r, clamp-to-edge.
  function boxH(src, dst, w, h, ch, r) {
    if (r <= 0) { dst.set(src); return; }
    var inv = 1 / (2 * r + 1);
    for (var y = 0; y < h; y++) {
      var base = y * w * ch;
      for (var c = 0; c < ch; c++) {
        var sum = 0, k, xi;
        for (k = -r; k <= r; k++) { xi = k < 0 ? 0 : (k >= w ? w - 1 : k); sum += src[base + xi * ch + c]; }
        dst[base + c] = sum * inv;
        for (var x = 1; x < w; x++) {
          var ai = x + r; if (ai >= w) ai = w - 1;
          var si = x - r - 1; if (si < 0) si = 0;
          sum += src[base + ai * ch + c] - src[base + si * ch + c];
          dst[base + x * ch + c] = sum * inv;
        }
      }
    }
  }

  // Vertical running-sum box blur (row-major friendly), radius r, clamp-to-edge.
  function boxV(src, dst, w, h, ch, r) {
    if (r <= 0) { dst.set(src); return; }
    var inv = 1 / (2 * r + 1), rowLen = w * ch;
    var sums = new Float64Array(rowLen), i, k, yi, off;
    for (k = -r; k <= r; k++) {
      yi = k < 0 ? 0 : (k >= h ? h - 1 : k);
      off = yi * rowLen;
      for (i = 0; i < rowLen; i++) sums[i] += src[off + i];
    }
    for (i = 0; i < rowLen; i++) dst[i] = sums[i] * inv;
    for (var y = 1; y < h; y++) {
      var ay = y + r; if (ay >= h) ay = h - 1;
      var sy = y - r - 1; if (sy < 0) sy = 0;
      var ao = ay * rowLen, so = sy * rowLen, doff = y * rowLen;
      for (i = 0; i < rowLen; i++) {
        sums[i] += src[ao + i] - src[so + i];
        dst[doff + i] = sums[i] * inv;
      }
    }
  }

  // Direct separable Gaussian convolution for small sigmas (accurate where box blur is coarse).
  function gaussSmall(buf, w, h, ch, sigma) {
    var rad = Math.max(1, Math.ceil(sigma * 3));
    var kern = new Float32Array(2 * rad + 1), sum = 0, k;
    for (k = -rad; k <= rad; k++) { kern[k + rad] = Math.exp(-(k * k) / (2 * sigma * sigma)); sum += kern[k + rad]; }
    for (k = 0; k < kern.length; k++) kern[k] /= sum;
    var tmp = new Float32Array(buf.length), x, y, c, acc, xi, yi;
    for (y = 0; y < h; y++) {
      var base = y * w * ch;
      for (x = 0; x < w; x++) {
        for (c = 0; c < ch; c++) {
          acc = 0;
          for (k = -rad; k <= rad; k++) {
            xi = x + k; xi = xi < 0 ? 0 : (xi >= w ? w - 1 : xi);
            acc += buf[base + xi * ch + c] * kern[k + rad];
          }
          tmp[base + x * ch + c] = acc;
        }
      }
    }
    var rowLen = w * ch;
    for (y = 0; y < h; y++) {
      for (var i = 0; i < rowLen; i++) {
        acc = 0;
        for (k = -rad; k <= rad; k++) {
          yi = y + k; yi = yi < 0 ? 0 : (yi >= h ? h - 1 : yi);
          acc += tmp[yi * rowLen + i] * kern[k + rad];
        }
        buf[y * rowLen + i] = acc;
      }
    }
  }

  /** In-place Gaussian blur of an interleaved float buffer at the buffer's own resolution. */
  B.gaussianInPlace = function (buf, w, h, ch, sigma) {
    if (!(sigma > 0.3) || w < 1 || h < 1) return buf;
    if (sigma < 2.5) { gaussSmall(buf, w, h, ch, sigma); return buf; }
    var sizes = B.boxesForGauss(sigma, 3);
    var tmp = new Float32Array(buf.length);
    // 3 horizontal passes (buf -> tmp -> buf -> tmp), copy back, then 3 vertical.
    boxH(buf, tmp, w, h, ch, (sizes[0] - 1) / 2);
    boxH(tmp, buf, w, h, ch, (sizes[1] - 1) / 2);
    boxH(buf, tmp, w, h, ch, (sizes[2] - 1) / 2);
    boxV(tmp, buf, w, h, ch, (sizes[0] - 1) / 2);
    boxV(buf, tmp, w, h, ch, (sizes[1] - 1) / 2);
    boxV(tmp, buf, w, h, ch, (sizes[2] - 1) / 2);
    return buf;
  };

  /** Separable per-axis Gaussian (sigmaX may differ from sigmaY; either may be 0). */
  B.gaussianXYInPlace = function (buf, w, h, ch, sigmaX, sigmaY) {
    var tmp = new Float32Array(buf.length), s, i;
    if (sigmaX > 0.3) {
      s = B.boxesForGauss(Math.max(sigmaX, 0.8), 3);
      boxH(buf, tmp, w, h, ch, (s[0] - 1) / 2); boxH(tmp, buf, w, h, ch, (s[1] - 1) / 2);
      boxH(buf, tmp, w, h, ch, (s[2] - 1) / 2); buf.set(tmp);
    }
    if (sigmaY > 0.3) {
      s = B.boxesForGauss(Math.max(sigmaY, 0.8), 3);
      boxV(buf, tmp, w, h, ch, (s[0] - 1) / 2); boxV(tmp, buf, w, h, ch, (s[1] - 1) / 2);
      boxV(buf, tmp, w, h, ch, (s[2] - 1) / 2); buf.set(tmp);
    }
    return buf;
  };

  /** 2x2 box downsample (odd edges are clamped). */
  B.downsample2 = function (src, w, h, ch) {
    var dw = Math.max(1, (w + 1) >> 1), dh = Math.max(1, (h + 1) >> 1);
    var out = new Float32Array(dw * dh * ch);
    for (var y = 0; y < dh; y++) {
      var y0 = Math.min(h - 1, y * 2), y1 = Math.min(h - 1, y * 2 + 1);
      for (var x = 0; x < dw; x++) {
        var x0 = Math.min(w - 1, x * 2), x1 = Math.min(w - 1, x * 2 + 1);
        var a = (y0 * w + x0) * ch, b = (y0 * w + x1) * ch, c = (y1 * w + x0) * ch, d = (y1 * w + x1) * ch;
        var o = (y * dw + x) * ch;
        for (var k = 0; k < ch; k++) out[o + k] = 0.25 * (src[a + k] + src[b + k] + src[c + k] + src[d + k]);
      }
    }
    return { data: out, width: dw, height: dh };
  };

  /** Bilinear upsample of a small buffer to W x H (pixel-center aligned). */
  B.upsample = function (src, w, h, ch, W, H) {
    if (w === W && h === H) return new Float32Array(src);
    var out = new Float32Array(W * H * ch);
    var sx = w / W, sy = h / H;
    var xi0 = new Int32Array(W), xi1 = new Int32Array(W), xt = new Float32Array(W);
    for (var x = 0; x < W; x++) {
      var fx = (x + 0.5) * sx - 0.5, ix = Math.floor(fx);
      xt[x] = fx - ix;
      xi0[x] = ix < 0 ? 0 : (ix >= w ? w - 1 : ix);
      xi1[x] = ix + 1 < 0 ? 0 : (ix + 1 >= w ? w - 1 : ix + 1);
    }
    for (var y = 0; y < H; y++) {
      var fy = (y + 0.5) * sy - 0.5, iy = Math.floor(fy), ty = fy - iy;
      var r0 = (iy < 0 ? 0 : (iy >= h ? h - 1 : iy)) * w * ch;
      var r1 = (iy + 1 < 0 ? 0 : (iy + 1 >= h ? h - 1 : iy + 1)) * w * ch;
      var o = y * W * ch;
      for (var x2 = 0; x2 < W; x2++) {
        var a0 = r0 + xi0[x2] * ch, a1 = r0 + xi1[x2] * ch, b0 = r1 + xi0[x2] * ch, b1 = r1 + xi1[x2] * ch, t = xt[x2];
        for (var k = 0; k < ch; k++) {
          var top = src[a0 + k] + (src[a1 + k] - src[a0 + k]) * t;
          var bot = src[b0 + k] + (src[b1 + k] - src[b0 + k]) * t;
          out[o + x2 * ch + k] = top + (bot - top) * ty;
        }
      }
    }
    return out;
  };

  /**
   * Gaussian blur of any size. For sigma > 8 px the buffer is downsampled by
   * powers of two until sigma <= 8 at that level, blurred there, then
   * upsampled back. Returns a NEW buffer at the original resolution.
   *  opts.returnSmall: if true, return {data,width,height,scale} at the blur
   *    level instead (callers can sample it lazily).
   */
  B.blur = function (src, w, h, ch, sigma, opts) {
    opts = opts || {};
    var data = src, cw = w, chh = h, s = sigma, scale = 1, owned = false;
    while (s > 8 && cw > 8 && chh > 8) {
      var d = B.downsample2(data, cw, chh, ch);
      data = d.data; cw = d.width; chh = d.height; owned = true;
      s = s / 2; scale *= 2;
      // The 2x2 box adds ~0.5 px (at the finer level) of blur; compensate slightly.
      s = Math.sqrt(Math.max(0, s * s - 0.25 * 0.25));
    }
    if (!owned) data = new Float32Array(src);
    B.gaussianInPlace(data, cw, chh, ch, s);
    if (opts.returnSmall) return { data: data, width: cw, height: chh, scale: scale };
    if (cw === w && chh === h) return data;
    return B.upsample(data, cw, chh, ch, w, h);
  };

  /**
   * Blur an LS.Image (RGB, optionally alpha-weighted so transparent pixels
   * don't contribute). Returns a new LS.Image.
   */
  B.blurImage = function (img, sigma) {
    var w = img.width, h = img.height, n = w * h;
    if (!img.alpha) return new LS.Image(w, h, B.blur(img.rgb, w, h, 3, sigma), null);
    var pm = new Float32Array(n * 4);
    for (var i = 0; i < n; i++) {
      var a = img.alpha[i];
      pm[i * 4] = img.rgb[i * 3] * a; pm[i * 4 + 1] = img.rgb[i * 3 + 1] * a; pm[i * 4 + 2] = img.rgb[i * 3 + 2] * a; pm[i * 4 + 3] = a;
    }
    var r = B.blur(pm, w, h, 4, sigma);
    var out = new LS.Image(w, h, null, new Float32Array(img.alpha));
    for (var j = 0; j < n; j++) {
      var aa = r[j * 4 + 3], inv = aa > 1e-6 ? 1 / aa : 0;
      out.rgb[j * 3] = r[j * 4] * inv; out.rgb[j * 3 + 1] = r[j * 4 + 1] * inv; out.rgb[j * 3 + 2] = r[j * 4 + 2] * inv;
    }
    return out;
  };

  /** Single-channel convenience: returns a new blurred plane. */
  B.blurPlane = function (plane, w, h, sigma) { return B.blur(plane, w, h, 1, sigma); };

  /**
   * Builds a Gaussian pyramid: level 0 is a copy of src, each next level is a
   * blurred 2x downsample. Useful for multi-scale glow/bloom.
   */
  B.pyramid = function (src, w, h, ch, levels) {
    var out = [{ data: src, width: w, height: h, scale: 1 }];
    var cur = out[0];
    for (var l = 1; l < levels && cur.width > 2 && cur.height > 2; l++) {
      var blurred = new Float32Array(cur.data);
      B.gaussianInPlace(blurred, cur.width, cur.height, ch, 1.0);
      var d = B.downsample2(blurred, cur.width, cur.height, ch);
      cur = { data: d.data, width: d.width, height: d.height, scale: cur.scale * 2 };
      out.push(cur);
    }
    return out;
  };
})(globalThis.ChimeraFX);
