/*
 * ChimeraFX tools — Lens: vignette, edge softness, swing/tilt focus, lens
 * distortion and lateral chromatic aberration.
 *
 * All five are spatial tools. Every size is a fraction of ctx.unit (the image
 * half-diagonal) and every position is normalized (u, v), so the preview proxy
 * and the full-resolution render produce the same picture.
 *
 * The variable-blur tools (edge softness, swing/tilt) blend the sharp image
 * with a few pre-blurred levels whose sigmas halve from the maximum blur down
 * to a few source pixels. Each level is computed on a [1 3 3 1]-decimated
 * pyramid at the coarsest resolution that still keeps ~1.25+ level pixels of
 * blur, with mirrored margins taken from the full image, so even a very large
 * blur costs a fraction of one full-size buffer, matches an exact Gaussian
 * (borders included) and looks the same on the preview proxy.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color, B = LS.blur;

  function signed(v, dec) { return (v > 0 ? '+' : '') + v.toFixed(dec); }
  function pct(v, dec) { return (v * 100).toFixed(dec || 0) + '%'; }
  function pointOf(pt) { return { x: U.finite(pt && pt.x, 0.5), y: U.finite(pt && pt.y, 0.5) }; }
  /** Half-diagonal in pixels (ctx.unit), recomputed if the context lacks it. */
  function unitOf(img, ctx) {
    var u = ctx && ctx.unit;
    return (u > 0 && isFinite(u)) ? u : 0.5 * Math.sqrt(img.width * img.width + img.height * img.height);
  }
  /**
   * Half-diagonal of the full-resolution SOURCE image in its own pixels: the same
   * number whether this render is the preview proxy or the final image.
   */
  function sourceUnitOf(img, ctx) {
    var sw = ctx && ctx.sourceWidth, sh = ctx && ctx.sourceHeight;
    if (sw > 0 && sh > 0 && isFinite(sw * sh)) return 0.5 * Math.sqrt(sw * sw + sh * sh);
    var s = ctx && ctx.scale;
    return unitOf(img, ctx) / (s > 0 && s < 1 ? s : 1);
  }

  // ===========================================================================
  // Variable blur machinery (shared by edgeSoftness and swingTilt)
  // ===========================================================================
  // A level is stored downsampled while its blur stays >= this many level px. Bilinear
  // upsampling slightly modulates the blur with the level grid; more level-px of blur
  // hides that. The top (maximum-blur) level is coarse and cheap, so it gets more.
  var LEVEL_MIN_SIGMA = 1.25, TOP_LEVEL_MIN_SIGMA = 2;
  var FINEST_SIGMA_PX = 3;     // finest pre-blurred level, in SOURCE px; below it the sharp image is mixed in
  var MAX_LEVELS = 6;
  var MIN_VISIBLE_SIGMA = 0.3; // SOURCE px; a smaller maximum blur is invisible even at full size, so the tool does nothing

  /**
   * Sigmas (px, ascending, last = sigmaMax) of the pre-blurred levels; each is half
   * the next. The number of levels is counted on sigmaSrc, the same blur in SOURCE
   * px (computed from the source size, so it is bit-identical for the preview and
   * the final render): a preview proxy gets exactly the same ladder (same relative
   * sigmas) as the full-resolution render, however small the proxy. Its finest
   * levels may then be well below one proxy pixel, which gaussHalfKernel handles.
   */
  function blurSigmas(sigmaMax, sigmaSrc) {
    var src = sigmaSrc, s = [sigmaMax];
    while (s.length < MAX_LEVELS && (src *= 0.5) >= FINEST_SIGMA_PX) s.unshift(s[0] * 0.5);
    return s;
  }

  /** Pyramid level (power of two) at which a blur of `sigma` px is computed and stored. */
  function levelExp(sigma, w, h, minSigma) {
    var j = 0;
    while (sigma / (1 << (j + 1)) >= minSigma && (w >> (j + 1)) >= 4 && (h >> (j + 1)) >= 4 && j < 20) j++;
    return j;
  }

  /** Normalized half kernel of a sampled Gaussian of width s: k[0] = center weight, k[i] = weight at offsets ±i. */
  function sampledHalfKernel(s, R) {
    var k = new Float64Array(R + 1), sum = 0, i;
    for (i = 0; i <= R; i++) { k[i] = Math.exp(-(i * i) / (2 * s * s)); sum += i ? 2 * k[i] : k[i]; }
    for (i = 0; i <= R; i++) k[i] /= sum;
    return k;
  }
  function halfKernelVariance(k) { var v = 0; for (var i = 1; i < k.length; i++) v += 2 * i * i * k[i]; return v; }

  /**
   * Half kernel of a Gaussian blur whose variance is sigma^2 on the pixel grid. Below
   * ~0.8 px a plainly sampled Gaussian is far too narrow (sigma 0.35 acts like 0.17,
   * so a preview of a small blur would look sharper than the downscaled final): there
   * the sampling width is widened until the discrete kernel's variance is sigma^2.
   */
  function gaussHalfKernel(sigma) {
    if (sigma >= 0.8) return sampledHalfKernel(sigma, Math.max(1, Math.ceil(sigma * 3)));
    var lo = 0.05, hi = 1.2, want = sigma * sigma;
    for (var it = 0; it < 40; it++) {
      var mid = 0.5 * (lo + hi);
      if (halfKernelVariance(sampledHalfKernel(mid, 3)) < want) lo = mid; else hi = mid;
    }
    return sampledHalfKernel(0.5 * (lo + hi), 3);
  }

  /**
   * Mirror index into [0, n): -1 -> 0, -2 -> 1, n -> n-1, and so on periodically
   * (period 2n) for indices more than one image away: an infinite mirror, the
   * zero-flux border that keeps a blur's mean even when it is wider than the image.
   */
  function reflectIndex(i, n) {
    if (i >= 0 && i < n) return i;
    var p = 2 * n;
    i %= p; if (i < 0) i += p;
    return i < n ? i : p - 1 - i;
  }

  /**
   * Exact separable Gaussian (kernel radius 3 sigma) with mirrored borders,
   * computed in place with only a few rows of scratch memory. Used for the
   * level blurs, which stay below ~4.5 px; inner loops run along whole rows
   * without per-tap bounds checks.
   */
  function smallGaussInPlace(buf, w, h, ch, sigma) {
    var k = gaussHalfKernel(sigma), R = k.length - 1, rowLen = w * ch, k0 = k[0], P = R * ch;
    var y, i, j, c, kj, off, base;
    // Horizontal pass: each row is copied into a padded scratch row with mirrored margins.
    var row = new Float32Array(rowLen + 2 * P);
    for (y = 0; y < h; y++) {
      base = y * rowLen;
      row.set(buf.subarray(base, base + rowLen), P);
      for (j = 1; j <= R; j++) {
        var xl = reflectIndex(-j, w) * ch, xr = reflectIndex(w - 1 + j, w) * ch;
        for (c = 0; c < ch; c++) { row[P - j * ch + c] = buf[base + xl + c]; row[P + rowLen + (j - 1) * ch + c] = buf[base + xr + c]; }
      }
      for (i = 0; i < rowLen; i++) buf[base + i] = k0 * row[P + i];
      for (j = 1; j <= R; j++) {
        kj = k[j]; off = j * ch;
        for (i = 0; i < rowLen; i++) buf[base + i] += kj * (row[P + i - off] + row[P + i + off]);
      }
    }
    // Vertical pass in place: a ring keeps the original values of rows y-R..y,
    // rows below y are still untouched in buf.
    var S = R + 1, ring = new Float32Array(S * rowLen);
    for (y = 0; y < h; y++) {
      var o = y * rowLen, slot = (y % S) * rowLen;
      ring.set(buf.subarray(o, o + rowLen), slot);
      for (i = 0; i < rowLen; i++) buf[o + i] = k0 * ring[slot + i];
      for (j = 1; j <= R; j++) {
        kj = k[j];
        var ra = reflectIndex(y - j, h), rb = reflectIndex(y + j, h);
        var A = ra <= y ? ring : buf, a = ra <= y ? (ra % S) * rowLen : ra * rowLen;
        var Bv = rb <= y ? ring : buf, b = rb <= y ? (rb % S) * rowLen : rb * rowLen;
        for (i = 0; i < rowLen; i++) buf[o + i] += kj * (A[a + i] + Bv[b + i]);
      }
    }
    return buf;
  }

  function blurInPlace(buf, w, h, ch, sigma) {
    if (!(sigma > 0.05)) return buf;                                    // variance < 0.0025 px^2: nothing to see
    // Exact kernel for small blurs, and for buffers too small for the box approximation, whose
    // clamp-to-edge border would dominate (only very wide or tall images get such levels).
    if (sigma < 4.5 || Math.min(w, h) < 8 * sigma) return smallGaussInPlace(buf, w, h, ch, sigma);
    return B.gaussianInPlace(buf, w, h, ch, sigma);
  }

  /**
   * Full-resolution copy with mx / my mirrored pixels of margin left+right / top+bottom
   * ((w + 2 mx) x (h + 2 my)); premultiplied RGBA when the image has alpha.
   */
  function paddedFull(img, mx, my) {
    var w = img.width, h = img.height, rgb = img.rgb, al = img.alpha, ch = al ? 4 : 3;
    var bw = w + 2 * mx, bh = h + 2 * my, out = new Float32Array(bw * bh * ch), cx = new Int32Array(bw);
    for (var x = 0; x < bw; x++) cx[x] = reflectIndex(x - mx, w);
    for (var y = 0; y < bh; y++) {
      var r = reflectIndex(y - my, h) * w, o = y * bw * ch;
      for (x = 0; x < bw; x++, o += ch) {
        var i = r + cx[x], q = i * 3;
        if (al) { var a = al[i]; out[o] = rgb[q] * a; out[o + 1] = rgb[q + 1] * a; out[o + 2] = rgb[q + 2] * a; out[o + 3] = a; }
        else { out[o] = rgb[q]; out[o + 1] = rgb[q + 1]; out[o + 2] = rgb[q + 2]; }
      }
    }
    return out;
  }

  // 2x decimation uses the separable [1 3 3 1] / 8 filter instead of a 2x2 box:
  // it reproduces linear ramps, so blurred features keep their exact position at
  // every pyramid level (a box shifts them by up to half a block). Each step
  // adds 0.75 px^2 of variance at the finer level.
  var TAP_A = 0.125, TAP_B = 0.375;

  /**
   * Pyramid level 1 of the image extended by Mx (left/right) and My (top/bottom)
   * mirrored source pixels (both even): output pixel x covers source
   * [2x - Mx - 1, 2x - Mx + 3), so the true image origin sits at level pixel
   * (Mx / 2, My / 2). Premultiplied RGBA with alpha. Horizontally decimated
   * source rows are cached in a 4-row ring.
   */
  function paddedHalf(img, Mx, My) {
    var w = img.width, h = img.height, rgb = img.rgb, al = img.alpha, ch = al ? 4 : 3;
    var dw = Math.ceil((w + 2 * Mx) / 2), dh = Math.ceil((h + 2 * My) / 2), rowLen = dw * ch;
    var out = new Float32Array(dw * dh * ch), x, i, c;
    var c0 = new Int32Array(dw), c1 = new Int32Array(dw), c2 = new Int32Array(dw), c3 = new Int32Array(dw);
    for (x = 0; x < dw; x++) {
      var s0 = 2 * x - Mx;
      c0[x] = reflectIndex(s0 - 1, w); c1[x] = reflectIndex(s0, w); c2[x] = reflectIndex(s0 + 1, w); c3[x] = reflectIndex(s0 + 2, w);
    }
    var ring = new Float32Array(4 * rowLen), held = [NaN, NaN, NaN, NaN];
    function hrow(s) {                      // horizontally decimated source row s (unreflected index)
      var slot = ((s % 4) + 4) % 4, o = slot * rowLen;
      if (held[slot] === s) return o;
      held[slot] = s;
      var r = reflectIndex(s, h) * w, xx, q, i0, i1, i2, i3;
      if (al) {
        for (xx = 0, q = o; xx < dw; xx++, q += 4) {
          i0 = r + c0[xx]; i1 = r + c1[xx]; i2 = r + c2[xx]; i3 = r + c3[xx];
          var a0 = al[i0] * TAP_A, a1 = al[i1] * TAP_B, a2 = al[i2] * TAP_B, a3 = al[i3] * TAP_A;
          i0 *= 3; i1 *= 3; i2 *= 3; i3 *= 3;
          ring[q] = rgb[i0] * a0 + rgb[i1] * a1 + rgb[i2] * a2 + rgb[i3] * a3;
          ring[q + 1] = rgb[i0 + 1] * a0 + rgb[i1 + 1] * a1 + rgb[i2 + 1] * a2 + rgb[i3 + 1] * a3;
          ring[q + 2] = rgb[i0 + 2] * a0 + rgb[i1 + 2] * a1 + rgb[i2 + 2] * a2 + rgb[i3 + 2] * a3;
          ring[q + 3] = a0 + a1 + a2 + a3;
        }
      } else {
        r *= 3;
        for (xx = 0, q = o; xx < dw; xx++, q += 3) {
          i0 = r + c0[xx] * 3; i1 = r + c1[xx] * 3; i2 = r + c2[xx] * 3; i3 = r + c3[xx] * 3;
          ring[q] = (rgb[i0] + rgb[i3]) * TAP_A + (rgb[i1] + rgb[i2]) * TAP_B;
          ring[q + 1] = (rgb[i0 + 1] + rgb[i3 + 1]) * TAP_A + (rgb[i1 + 1] + rgb[i2 + 1]) * TAP_B;
          ring[q + 2] = (rgb[i0 + 2] + rgb[i3 + 2]) * TAP_A + (rgb[i1 + 2] + rgb[i2 + 2]) * TAP_B;
        }
      }
      return o;
    }
    for (var y = 0; y < dh; y++) {
      var sy = 2 * y - My, oa = hrow(sy - 1), ob = hrow(sy), oc = hrow(sy + 1), od = hrow(sy + 2), o2 = y * rowLen;
      for (i = 0; i < rowLen; i++) out[o2 + i] = (ring[oa + i] + ring[od + i]) * TAP_A + (ring[ob + i] + ring[oc + i]) * TAP_B;
    }
    return { data: out, width: dw, height: dh };
  }

  /** 2x decimation of a level buffer with the [1 3 3 1] / 8 filter (clamped at its edges). */
  function down2(P, ch) {
    var w = P.width, h = P.height, d = P.data, dw = Math.ceil(w / 2), dh = Math.ceil(h / 2), x, y, c;
    var tmp = new Float32Array(h * dw * ch), out = new Float32Array(dw * dh * ch);
    for (y = 0; y < h; y++) {
      var r = y * w * ch, o = y * dw * ch;
      for (x = 0; x < dw; x++, o += ch) {
        var xa = 2 * x - 1, xb = 2 * x, xc = 2 * x + 1, xd = 2 * x + 2;
        xa = xa < 0 ? 0 : xa; xc = xc >= w ? w - 1 : xc; xd = xd >= w ? w - 1 : xd;
        xa = r + xa * ch; xb = r + xb * ch; xc = r + xc * ch; xd = r + xd * ch;
        for (c = 0; c < ch; c++) tmp[o + c] = (d[xa + c] + d[xd + c]) * TAP_A + (d[xb + c] + d[xc + c]) * TAP_B;
      }
    }
    var rowLen = dw * ch;
    for (y = 0; y < dh; y++) {
      var ya = 2 * y - 1, yb = 2 * y, yc = 2 * y + 1, yd = 2 * y + 2;
      ya = (ya < 0 ? 0 : ya) * rowLen; yb = yb * rowLen; yc = (yc >= h ? h - 1 : yc) * rowLen; yd = (yd >= h ? h - 1 : yd) * rowLen;
      var o3 = y * rowLen;
      for (var i = 0; i < rowLen; i++) out[o3 + i] = (tmp[ya + i] + tmp[yd + i]) * TAP_A + (tmp[yb + i] + tmp[yc + i]) * TAP_B;
    }
    return { data: out, width: dw, height: dh };
  }

  /** Copies the sub-rectangle [x0, x0 + bw) x [y0, y0 + bh) of a level (clamped to its extent). */
  function cropLevel(P, x0, y0, bw, bh, ch) {
    var out = new Float32Array(bw * bh * ch), pw = P.width, ph = P.height, d = P.data;
    for (var y = 0; y < bh; y++) {
      var sy = y0 + y; sy = sy < 0 ? 0 : (sy >= ph ? ph - 1 : sy);
      var xs = Math.max(0, x0), xe = Math.min(pw, x0 + bw), o = y * bw * ch;
      if (xs === x0 && xe === x0 + bw) { out.set(d.subarray((sy * pw + xs) * ch, (sy * pw + xe) * ch), o); continue; }
      for (var x = 0; x < bw; x++) {
        var sx = x0 + x; sx = sx < 0 ? 0 : (sx >= pw ? pw - 1 : sx);
        for (var c = 0; c < ch; c++) out[o + x * ch + c] = d[(sy * pw + sx) * ch + c];
      }
    }
    return out;
  }

  /** 2x box downsample straight to premultiplied RGBA (avoids a full-size RGBA copy). */
  function premulDown2(img) {
    var w = img.width, h = img.height, rgb = img.rgb, al = img.alpha;
    var dw = Math.max(1, (w + 1) >> 1), dh = Math.max(1, (h + 1) >> 1), out = new Float32Array(dw * dh * 4);
    for (var y = 0; y < dh; y++) {
      var ya = Math.min(h - 1, y * 2), yb = Math.min(h - 1, y * 2 + 1);
      for (var x = 0; x < dw; x++) {
        var xa = Math.min(w - 1, x * 2), xb = Math.min(w - 1, x * 2 + 1);
        var i0 = ya * w + xa, i1 = ya * w + xb, i2 = yb * w + xa, i3 = yb * w + xb;
        var a0 = al[i0], a1 = al[i1], a2 = al[i2], a3 = al[i3], o = (y * dw + x) * 4;
        for (var c = 0; c < 3; c++) {
          out[o + c] = 0.25 * (rgb[i0 * 3 + c] * a0 + rgb[i1 * 3 + c] * a1 + rgb[i2 * 3 + c] * a2 + rgb[i3 * 3 + c] * a3);
        }
        out[o + 3] = 0.25 * (a0 + a1 + a2 + a3);
      }
    }
    return { data: out, width: dw, height: dh };
  }

  /**
   * Builds one blurred copy of the image per sigma (px). Level k is computed at
   * pyramid level 2^j with the blur reduced by the variance the decimation
   * filters already added, and is stored with margins of `offX` / `offY` level
   * pixels of mirrored image context. The margins are taken from the
   * full-resolution image, so blurred borders are exact mirror-boundary
   * Gaussians at every level, whatever the image size. With alpha the data is
   * premultiplied RGBA.
   *
   * Each axis's margin is capped at one reflection of the image: a margin that
   * grows with the blur made very wide or tall images (panoramas, strips) use
   * several times the image's memory at strong settings. Beyond one reflection
   * the level blur's own (infinite) mirror continues the same mirrored image.
   */
  function buildLevels(img, sigmas) {
    var w = img.width, h = img.height, alpha = !!img.alpha, ch = alpha ? 4 : 3, K = sigmas.length;
    var js = [], sls = [], ms = [], J = 0, M = 0, k, j;
    for (k = 0; k < K; k++) {
      j = levelExp(sigmas[k], w, h, LEVEL_MIN_SIGMA);
      if (k === K - 1 && j > 0) j = Math.max(1, levelExp(sigmas[k], w, h, TOP_LEVEL_MIN_SIGMA));
      var sc = 1 << j, sl = sigmas[k] / sc;
      js.push(j);
      // Remove the variance already added by the decimation filters (0.25 (1 - 4^-j) level px^2)
      // and, on downsampled levels, the average variance of bilinear upsampling (1/6 level px^2).
      sls.push(Math.sqrt(Math.max(0, sl * sl - 0.25 * (1 - 1 / (sc * sc)) - (j > 0 ? 1 / 6 : 0))));
      ms.push(Math.ceil(3 * sls[k]) + 2);            // kernel support + bilinear tap, in level px
      if (j > J) J = j;
      if (j > 0) M = Math.max(M, (ms[k] + 3) * sc);  // pyramid margin in source px (+ decimation taps)
    }
    var A = 1 << J, up = function (v) { return Math.ceil(v / A) * A; };   // keep blocks aligned to the image origin
    // Margins in source px: what the blurs need, but at most one reflection of the image
    // (+ 3 coarsest-level px for the decimation taps) per axis.
    var Mx = Math.min(up(M), up(w) + 3 * A), My = Math.min(up(M), up(h) + 3 * A);
    var levels = new Array(K), cur = null;
    for (j = 0; j <= J; j++) {
      if (j === 1) cur = paddedHalf(img, Mx, My);
      else if (j > 1) cur = down2(cur, ch);
      for (k = 0; k < K; k++) {
        if (js[k] !== j) continue;
        // A margin wider than the level itself is cut to exactly one reflection, so the level
        // blur's own mirrored border continues the infinite mirror (only for huge blurs).
        var m = ms[k], lw = Math.ceil(w / (1 << j)), lh = Math.ceil(h / (1 << j));
        var mx = m > lw ? lw : m, my = m > lh ? lh : m, bw = lw + 2 * mx, bh = lh + 2 * my;
        var data = j === 0 ? paddedFull(img, mx, my) : cropLevel(cur, (Mx >> j) - mx, (My >> j) - my, bw, bh, ch);
        blurInPlace(data, bw, bh, ch, sls[k]);
        levels[k] = { data: data, width: bw, height: bh, scale: 1 << j, offX: mx, offY: my, rel: sigmas[k] / sigmas[K - 1] };
      }
    }
    return levels;
  }

  /** Per-column bilinear lookup tables for sampling a level at full-res pixel centers. */
  function prepareLevel(L, w, ch) {
    var inv = 1 / L.scale, lw = L.width;
    L.x0 = new Int32Array(w); L.x1 = new Int32Array(w); L.tx = new Float32Array(w);
    for (var x = 0; x < w; x++) {
      var fx = (x + 0.5) * inv - 0.5 + L.offX, ix = Math.floor(fx), t = fx - ix;
      var a = ix < 0 ? 0 : (ix >= lw ? lw - 1 : ix), b = ix + 1 < 0 ? 0 : (ix + 1 >= lw ? lw - 1 : ix + 1);
      L.x0[x] = a * ch; L.x1[x] = b * ch; L.tx[x] = t;
    }
  }

  /**
   * Blends one row (RGB, no alpha). Pixel x gets the sharp value mixed with the
   * finest level, or two adjacent levels mixed, according to t = tRow[x].
   * Level k is described by LD[k] (data), LX0/LX1/LTX[k] (column taps) and
   * R0/R1/TY[k] (row taps of the current row). Sampling is inlined on purpose.
   */
  function blendRow3(rgb, o, w, tRow, K, rel, LD, LX0, LX1, LTX, R0, R1, TY) {
    for (var x = 0; x < w; x++, o += 3) {
      var t = tRow[x];
      if (!(t > 0)) continue;
      if (t > 1) t = 1;
      var b = 0;
      while (b < K - 1 && rel[b] < t) b++;
      var d = LD[b], xa = LX0[b][x], xb = LX1[b][x], tx = LTX[b][x], ty = TY[b], r0 = R0[b], r1 = R1[b];
      var i00 = r0 + xa, i01 = r0 + xb, i10 = r1 + xa, i11 = r1 + xb;
      var w11 = tx * ty, w01 = tx - w11, w10 = ty - w11, w00 = 1 - tx - w10;
      var rB = d[i00] * w00 + d[i01] * w01 + d[i10] * w10 + d[i11] * w11;
      var gB = d[i00 + 1] * w00 + d[i01 + 1] * w01 + d[i10 + 1] * w10 + d[i11 + 1] * w11;
      var bB = d[i00 + 2] * w00 + d[i01 + 2] * w01 + d[i10 + 2] * w10 + d[i11 + 2] * w11;
      var rA, gA, bA, wt;
      if (b === 0) {
        wt = t / rel[0]; rA = rgb[o]; gA = rgb[o + 1]; bA = rgb[o + 2];
      } else {
        var a = b - 1;
        wt = (t - rel[a]) / (rel[b] - rel[a]);
        d = LD[a]; xa = LX0[a][x]; xb = LX1[a][x]; tx = LTX[a][x]; ty = TY[a]; r0 = R0[a]; r1 = R1[a];
        i00 = r0 + xa; i01 = r0 + xb; i10 = r1 + xa; i11 = r1 + xb;
        w11 = tx * ty; w01 = tx - w11; w10 = ty - w11; w00 = 1 - tx - w10;
        rA = d[i00] * w00 + d[i01] * w01 + d[i10] * w10 + d[i11] * w11;
        gA = d[i00 + 1] * w00 + d[i01 + 1] * w01 + d[i10 + 1] * w10 + d[i11 + 1] * w11;
        bA = d[i00 + 2] * w00 + d[i01 + 2] * w01 + d[i10 + 2] * w10 + d[i11 + 2] * w11;
      }
      var r = rA + (rB - rA) * wt, g = gA + (gB - gA) * wt, bl = bA + (bB - bA) * wt;
      rgb[o] = r > 0 ? r : 0; rgb[o + 1] = g > 0 ? g : 0; rgb[o + 2] = bl > 0 ? bl : 0;
    }
  }

  /** Same as blendRow3 for premultiplied RGBA levels: colors are un-premultiplied before mixing. */
  function blendRow4(rgb, o, w, tRow, K, rel, LD, LX0, LX1, LTX, R0, R1, TY) {
    for (var x = 0; x < w; x++, o += 3) {
      var t = tRow[x];
      if (!(t > 0)) continue;
      if (t > 1) t = 1;
      var b = 0;
      while (b < K - 1 && rel[b] < t) b++;
      var sr = rgb[o], sg = rgb[o + 1], sb = rgb[o + 2];
      var d = LD[b], xa = LX0[b][x], xb = LX1[b][x], tx = LTX[b][x], ty = TY[b], r0 = R0[b], r1 = R1[b];
      var i00 = r0 + xa, i01 = r0 + xb, i10 = r1 + xa, i11 = r1 + xb;
      var w11 = tx * ty, w01 = tx - w11, w10 = ty - w11, w00 = 1 - tx - w10;
      var aB = d[i00 + 3] * w00 + d[i01 + 3] * w01 + d[i10 + 3] * w10 + d[i11 + 3] * w11;
      var rB = sr, gB = sg, bB = sb;
      if (aB > 1e-6) {
        var iB = 1 / aB;
        rB = (d[i00] * w00 + d[i01] * w01 + d[i10] * w10 + d[i11] * w11) * iB;
        gB = (d[i00 + 1] * w00 + d[i01 + 1] * w01 + d[i10 + 1] * w10 + d[i11 + 1] * w11) * iB;
        bB = (d[i00 + 2] * w00 + d[i01 + 2] * w01 + d[i10 + 2] * w10 + d[i11 + 2] * w11) * iB;
      }
      var rA = sr, gA = sg, bA = sb, wt;
      if (b === 0) {
        wt = t / rel[0];
      } else {
        var a = b - 1;
        wt = (t - rel[a]) / (rel[b] - rel[a]);
        d = LD[a]; xa = LX0[a][x]; xb = LX1[a][x]; tx = LTX[a][x]; ty = TY[a]; r0 = R0[a]; r1 = R1[a];
        i00 = r0 + xa; i01 = r0 + xb; i10 = r1 + xa; i11 = r1 + xb;
        w11 = tx * ty; w01 = tx - w11; w10 = ty - w11; w00 = 1 - tx - w10;
        var aA = d[i00 + 3] * w00 + d[i01 + 3] * w01 + d[i10 + 3] * w10 + d[i11 + 3] * w11;
        if (aA > 1e-6) {
          var iA = 1 / aA;
          rA = (d[i00] * w00 + d[i01] * w01 + d[i10] * w10 + d[i11] * w11) * iA;
          gA = (d[i00 + 1] * w00 + d[i01 + 1] * w01 + d[i10 + 1] * w10 + d[i11 + 1] * w11) * iA;
          bA = (d[i00 + 2] * w00 + d[i01 + 2] * w01 + d[i10 + 2] * w10 + d[i11 + 2] * w11) * iA;
        }
      }
      var r = rA + (rB - rA) * wt, g = gA + (gB - gA) * wt, bl = bA + (bB - bA) * wt;
      rgb[o] = r > 0 ? r : 0; rgb[o + 1] = g > 0 ? g : 0; rgb[o + 2] = bl > 0 ? bl : 0;
    }
  }

  /**
   * Variable blur in place: pixel (x, y) gets a Gaussian blur of sigma
   * t * sigmaMax px (sigmaSrc = the same maximum blur in source px, see
   * blurSigmas), where rowAmount(y, tRow) fills tRow[x] = t in [0, 1] and
   * returns the row maximum (rows whose maximum is 0 are skipped). Pixels with
   * t = 0 are left bit-exact. Alpha is kept;
   * colors are blurred alpha-weighted (transparent pixels don't bleed in).
   * Contract: t is a non-decreasing function of a convex distance (true for the
   * radial and band masks), so its maximum lies in the first or last row; if both
   * are all-sharp the whole frame is, and nothing is built.
   */
  function variableBlur(img, sigmaMax, sigmaSrc, rowAmount) {
    var w = img.width, h = img.height;
    // Visibility is judged in source px: a blur too small to see on the preview proxy can
    // still be clearly visible in the full-resolution render, so the preview must show it.
    if (!(w > 0 && h > 0) || !(sigmaMax > 0) || !(sigmaSrc >= MIN_VISIBLE_SIGMA)) return;
    var tRow = new Float32Array(w);
    if (!(rowAmount(0, tRow) > 0) && !(rowAmount(h - 1, tRow) > 0)) return;
    var alpha = !!img.alpha, ch = alpha ? 4 : 3, rgb = img.rgb;
    var levels = buildLevels(img, blurSigmas(sigmaMax, sigmaSrc)), K = levels.length, k;
    var rel = new Float64Array(K), LD = [], LX0 = [], LX1 = [], LTX = [];
    var R0 = new Int32Array(K), R1 = new Int32Array(K), TY = new Float64Array(K);
    for (k = 0; k < K; k++) {
      var L = levels[k];
      prepareLevel(L, w, ch);
      rel[k] = L.rel; LD.push(L.data); LX0.push(L.x0); LX1.push(L.x1); LTX.push(L.tx);
    }
    var blendRow = alpha ? blendRow4 : blendRow3;
    for (var y = 0; y < h; y++) {
      if (!(rowAmount(y, tRow) > 0)) continue;
      for (k = 0; k < K; k++) {
        var Lk = levels[k], fy = (y + 0.5) / Lk.scale - 0.5 + Lk.offY, iy = Math.floor(fy), lh = Lk.height, stride = Lk.width * ch;
        TY[k] = fy - iy;
        R0[k] = (iy < 0 ? 0 : (iy >= lh ? lh - 1 : iy)) * stride;
        R1[k] = (iy + 1 < 0 ? 0 : (iy + 1 >= lh ? lh - 1 : iy + 1)) * stride;
      }
      blendRow(rgb, y * w * 3, w, tRow, K, rel, LD, LX0, LX1, LTX, R0, R1, TY);
    }
  }

  // ===========================================================================
  // Vignette
  // ===========================================================================
  // Positive amounts with a color add a glow of that color on top of the
  // brightening; this sets its level (linear, relative to the stop gain - 1).
  var VIGNETTE_GLOW = 0.18;

  LS.registerTool({
    type: 'vignette',
    name: 'Vignette',
    group: 'Lens',
    icon: 'vignette',
    stages: ['lens', 'post'],
    defaultStage: 'lens',
    description: 'Darkens (or brightens) the edges of the frame in photographic stops, optionally fading them toward a color.',
    params: [
      { key: 'amount', label: 'Amount', type: 'number', min: -4, max: 2, step: 0.01, default: -1, unit: 'stops',
        hint: 'Exposure change at the edge: negative darkens, positive brightens.' },
      { key: 'size', label: 'Size', type: 'number', min: 0.1, max: 1.6, step: 0.01, default: 0.8,
        hint: 'Radius where the falloff is halfway, in half-diagonals (1 reaches the corners). The center stays clear out to Size minus half the Softness.' },
      { key: 'softness', label: 'Softness', type: 'number', min: 0.05, max: 2, step: 0.01, default: 0.7,
        hint: 'Width of the falloff from the clear center to the full vignette, centered on Size.' },
      { key: 'roundness', label: 'Roundness', type: 'number', min: 0, max: 1, step: 0.01, default: 0.5, display: 'percent',
        hint: '0% follows the frame (oval), 100% is a perfect circle.' },
      { key: 'center', label: 'Center', type: 'point', default: { x: 0.5, y: 0.5 } },
      { key: 'color', label: 'Color', type: 'color', default: '#000000',
        hint: 'Black is a classic exposure vignette; any other color fades the edges toward it.' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) {
      return signed(p.amount, 2) + ' stops' + (String(p.color).toLowerCase() !== '#000000' ? ', tinted' : '');
    },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height, rgb = img.rgb;
      if (!(w > 0 && h > 0)) return;
      var c = pointOf(p.center);
      var mask = LS.masks.radial({ cx: c.x, cy: c.y, radius: U.finite(p.size, 0.8), softness: U.finite(p.softness, 0.7),
        roundness: U.finite(p.roundness, 0.5) }, w, h);
      var ln = U.finite(p.amount, 0) * Math.LN2;
      if (ln === 0) return;
      var col = C.hexToLinear(p.color || '#000000');
      var cr = col[0], cg = col[1], cb = col[2], tinted = cr + cg + cb > 0;
      var glow = VIGNETTE_GLOW;
      for (var y = 0; y < h; y++) {
        var v = (y + 0.5) / h, o = y * w * 3;
        for (var x = 0; x < w; x++, o += 3) {
          var m = mask((x + 0.5) / w, v);
          if (!(m > 0)) continue;
          var k = Math.exp(ln * m);
          if (!tinted) { rgb[o] *= k; rgb[o + 1] *= k; rgb[o + 2] *= k; continue; }
          // Darkening fades toward the color; brightening adds a glow of it.
          var q = k < 1 ? 1 - k : (k - 1) * glow;
          rgb[o] = rgb[o] * k + cr * q;
          rgb[o + 1] = rgb[o + 1] * k + cg * q;
          rgb[o + 2] = rgb[o + 2] * k + cb * q;
        }
      }
    }
  });

  // ===========================================================================
  // Edge softness
  // ===========================================================================
  LS.registerTool({
    type: 'edgeSoftness',
    name: 'Edge Softness',
    group: 'Lens',
    icon: 'edge',
    stages: ['lens'],
    defaultStage: 'lens',
    description: 'Softens the image toward the edges of the frame while the center stays sharp, like a vintage or wide-open lens.',
    params: [
      { key: 'amount', label: 'Blur', type: 'number', min: 0, max: 0.05, step: 0.0005, default: 0.01, display: 'percent',
        hint: 'Blur at the edges, as a fraction of the half-diagonal.' },
      { key: 'size', label: 'Sharp Area', type: 'number', min: 0.1, max: 1.5, step: 0.01, default: 0.6,
        hint: 'Radius where the blur is half built up, in half-diagonals (1 reaches the corners). The center stays sharp out to Sharp Area minus half the Transition.' },
      { key: 'softness', label: 'Transition', type: 'number', min: 0.05, max: 1.5, step: 0.01, default: 0.6,
        hint: 'Width of the zone over which the blur builds up, centered on Sharp Area.' },
      { key: 'roundness', label: 'Roundness', type: 'number', min: 0, max: 1, step: 0.01, default: 0.5, display: 'percent',
        advanced: true, hint: '0% follows the frame (oval), 100% is a perfect circle.' },
      { key: 'center', label: 'Center', type: 'point', default: { x: 0.5, y: 0.5 } }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) { return 'Blur ' + pct(p.amount, 1); },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height;
      if (!(w > 0 && h > 0)) return;
      var c = pointOf(p.center);
      var mask = LS.masks.radial({ cx: c.x, cy: c.y, radius: U.finite(p.size, 0.6), softness: U.finite(p.softness, 0.6),
        roundness: U.finite(p.roundness, 0.5) }, w, h);
      var amount = U.finite(p.amount, 0);
      variableBlur(img, amount * unitOf(img, ctx), amount * sourceUnitOf(img, ctx), function (y, out) {
        var v = (y + 0.5) / h, mx = 0;
        for (var x = 0; x < w; x++) { var m = mask((x + 0.5) / w, v); out[x] = m; if (m > mx) mx = m; }
        return mx;
      });
    }
  });

  // ===========================================================================
  // Swing / tilt (tilt-shift focus band)
  // ===========================================================================
  LS.registerTool({
    type: 'swingTilt',
    name: 'Swing-Tilt',
    group: 'Lens',
    icon: 'tilt',
    stages: ['lens'],
    defaultStage: 'lens',
    description: 'Tilt-shift focus: a sharp band through the focus point with blur growing away from it, for a miniature or selective-focus look.',
    params: [
      { key: 'center', label: 'Focus Point', type: 'point', default: { x: 0.5, y: 0.5 } },
      { key: 'angle', label: 'Angle', type: 'number', min: -90, max: 90, step: 1, default: 0, unit: '°',
        hint: 'Rotation of the focus band (0° = horizontal, positive = counter-clockwise).' },
      { key: 'focus', label: 'Focus Width', type: 'number', min: 0, max: 1, step: 0.01, default: 0.15, display: 'percent',
        hint: 'Half-width of the sharp band, in half-diagonals.' },
      { key: 'falloff', label: 'Transition', type: 'number', min: 0.02, max: 1, step: 0.01, default: 0.35, display: 'percent',
        hint: 'Distance over which the blur builds up to its maximum.' },
      { key: 'blur', label: 'Blur', type: 'number', min: 0, max: 0.05, step: 0.0005, default: 0.015, display: 'percent',
        hint: 'Maximum blur, as a fraction of the half-diagonal.' }
    ],
    isIdentity: function (p) { return p.blur === 0; },
    summary: function (p) { return 'Blur ' + pct(p.blur, 1) + (p.angle ? ', ' + Math.round(p.angle) + '°' : ''); },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height;
      if (!(w > 0 && h > 0)) return;
      var unit = unitOf(img, ctx), c = pointOf(p.center);
      var a = U.deg2rad(U.finite(p.angle, 0)), nx = Math.sin(a), ny = Math.cos(a);   // band normal (y down)
      var cxp = c.x * w, cyp = c.y * h, inv = 1 / unit;
      var f0 = Math.max(0, U.finite(p.focus, 0.15)), f1 = f0 + Math.max(1e-4, U.finite(p.falloff, 0.35));
      var span = 1 / (f1 - f0);
      var blur = U.finite(p.blur, 0);
      variableBlur(img, blur * unit, blur * sourceUnitOf(img, ctx), function (y, out) {
        var dyn = (y + 0.5 - cyp) * ny, mx = 0;
        for (var x = 0; x < w; x++) {
          var d = Math.abs((x + 0.5 - cxp) * nx + dyn) * inv, t = 0;
          if (d > f0) {
            t = (d - f0) * span;
            t = t >= 1 ? 1 : t * t * (3 - 2 * t);
          }
          out[x] = t;
          if (t > mx) mx = t;
        }
        return mx;
      });
    }
  });

  // ===========================================================================
  // Lens distortion
  // ===========================================================================
  // Radial model on r = distance from the frame center / half-diagonal (corner = 1).
  // Barrel (amount > 0): source radius = r (1 + k r^2)  (Brown–Conrady, one term).
  // Pincushion (amount < 0): the exact inverse of that mapping, so -a undoes +a
  // and the mapping never folds over.
  var DISTORT_K = 0.3;     // k at |amount| = 1
  var DT_N = 1024;         // table resolution over r^2 in [0, 1]

  /** Table of lambda(r^2) (source radius / output radius) for r^2 in [0, 1]. */
  function distortionTable(amount) {
    var T = new Float64Array(DT_N + 2), k = DISTORT_K * Math.abs(amount);
    for (var i = 0; i <= DT_N + 1; i++) {
      var r2 = i / DT_N;
      if (amount >= 0) { T[i] = 1 + k * r2; continue; }
      var r = Math.sqrt(r2), g = r / (1 + k * r2);
      for (var it = 0; it < 8; it++) g -= (g + k * g * g * g - r) / (1 + 3 * k * g * g);
      T[i] = r > 1e-9 ? g / r : 1;
    }
    return T;
  }
  function tableAt(T, r2) {
    var f = r2 * DT_N;
    if (!(f > 0)) return T[0];
    if (f > DT_N) f = DT_N;
    var i = f | 0;
    return T[i] + (T[i + 1] - T[i]) * (f - i);
  }

  /**
   * Largest scale s such that every point of the output frame, mapped through
   * s * lambda, stays inside the source frame (no empty borders, least crop).
   */
  function fitScale(T, w, h) {
    var hd = 0.5 * Math.sqrt(w * w + h * h), xe = 0.5 * w / hd, ye = 0.5 * h / hd, s = Infinity, n = 64;
    for (var i = 0; i <= n; i++) {
      var t = i / n, pts = [t * xe, ye, xe, t * ye];
      for (var q = 0; q < 4; q += 2) {
        var px = pts[q], py = pts[q + 1], l = tableAt(T, px * px + py * py);
        if (px * l > 1e-12) s = Math.min(s, xe / (px * l));
        if (py * l > 1e-12) s = Math.min(s, ye / (py * l));
      }
    }
    return isFinite(s) && s > 0 ? s : 1;
  }

  LS.registerTool({
    type: 'lensDistortion',
    name: 'Lens Distortion',
    group: 'Lens',
    icon: 'distortion',
    stages: ['lens'],
    defaultStage: 'lens',
    description: 'Bends straight lines like a real lens: barrel distortion bulges the image outward, pincushion pinches it inward.',
    params: [
      { key: 'amount', label: 'Distortion', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent',
        hint: 'Positive = barrel (bulges outward), negative = pincushion (pinches inward).' },
      { key: 'zoom', label: 'Zoom', type: 'number', min: 0.5, max: 2, step: 0.01, default: 1, unit: 'x',
        hint: 'Enlarges or shrinks the picture about the center; the distortion stays tied to the frame. Below 1 can show empty (black or transparent) borders.' },
      { key: 'autoScale', label: 'Auto Scale', type: 'bool', default: true,
        hint: 'Scales the picture so the distorted frame exactly fills the canvas: no empty corners, least cropping.' }
    ],
    isIdentity: function (p) { return p.amount === 0 && p.zoom === 1; },
    summary: function (p) {
      var s = p.amount > 0 ? 'Barrel ' + pct(p.amount) : (p.amount < 0 ? 'Pincushion ' + pct(-p.amount) : 'No distortion');
      return s + (p.zoom !== 1 ? ', ' + p.zoom.toFixed(2) + 'x' : '');
    },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height;
      if (!(w > 0 && h > 0)) return;
      var amount = U.clamp(U.finite(p.amount, 0), -1, 1), zoom = Math.max(0.05, U.finite(p.zoom, 1));
      if (amount === 0 && zoom === 1) return;
      var T = distortionTable(amount);
      var S = (p.autoScale !== false ? fitScale(T, w, h) : 1) / zoom;
      var hd = 0.5 * Math.sqrt(w * w + h * h), inv2 = 1 / (hd * hd), cx = 0.5 * w, cy = 0.5 * h;
      var n = w * h, src = img.rgb, al = img.alpha, out = new Float32Array(n * 3), outA = al ? new Float32Array(n) : null;
      // Areas that sample outside the source fade to black (or transparent with alpha).
      var needCover = !(p.autoScale !== false && zoom >= 1);

      // Minification (local source px per output px > 1) blends in a 2x box-filtered
      // level (trilinear), so zoomed-out or squeezed areas don't alias.
      var MW = new Float64Array(DT_N + 2), anyMip = false, i;
      for (i = 0; i <= DT_N + 1; i++) {
        // Local scale: tangential = lambda, radial = d(r lambda)/dr = lambda + 2 r^2 dlambda/d(r^2).
        var ia0 = Math.max(0, i - 1), ia1 = Math.min(DT_N + 1, i + 1);
        var r2 = i / DT_N, l0 = T[i], dl = (T[ia1] - T[ia0]) * DT_N / (ia1 - ia0);
        var radial = l0 + 2 * r2 * dl, local = S * Math.max(l0, radial);
        var mw = local > 1 ? Math.log(local) / Math.LN2 : 0;
        MW[i] = mw > 1 ? 1 : mw;
        if (MW[i] > 0.01) anyMip = true;
      }
      var half = null, hw = 0, hh = 0;
      if (anyMip) {
        if (al) { half = premulDown2(img); } else { var hd2 = B.downsample2(src, w, h, 3); half = hd2; }
        hw = half.width; hh = half.height;
      }
      var hdata = half ? half.data : null, hch = al ? 4 : 3;
      var s4 = new Float64Array(4);

      for (var y = 0; y < h; y++) {
        var dy = y + 0.5 - cy, dy2 = dy * dy * inv2;
        for (var x = 0; x < w; x++) {
          var dx = x + 0.5 - cx, rr = dx * dx * inv2 + dy2;
          var f = rr * DT_N; if (f > DT_N) f = DT_N;
          var fi = f | 0, ft = f - fi;
          var l = (T[fi] + (T[fi + 1] - T[fi]) * ft) * S;
          var sx = cx + dx * l, sy = cy + dy * l;
          // Bilinear taps (pixel centers at i + 0.5, clamp to edge) — same convention as LS.image.sampleBuffer.
          var fx = sx - 0.5, fy = sy - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
          var x0 = ix < 0 ? 0 : (ix >= w ? w - 1 : ix), x1 = ix + 1 < 0 ? 0 : (ix + 1 >= w ? w - 1 : ix + 1);
          var y0 = iy < 0 ? 0 : (iy >= h ? h - 1 : iy), y1 = iy + 1 < 0 ? 0 : (iy + 1 >= h ? h - 1 : iy + 1);
          var p00 = y0 * w + x0, p01 = y0 * w + x1, p10 = y1 * w + x0, p11 = y1 * w + x1;
          var w00 = (1 - tx) * (1 - ty), w01 = tx * (1 - ty), w10 = (1 - tx) * ty, w11 = tx * ty;
          var r, g, b, a = 1, o = (y * w + x) * 3;
          if (!al) {
            r = src[p00 * 3] * w00 + src[p01 * 3] * w01 + src[p10 * 3] * w10 + src[p11 * 3] * w11;
            g = src[p00 * 3 + 1] * w00 + src[p01 * 3 + 1] * w01 + src[p10 * 3 + 1] * w10 + src[p11 * 3 + 1] * w11;
            b = src[p00 * 3 + 2] * w00 + src[p01 * 3 + 2] * w01 + src[p10 * 3 + 2] * w10 + src[p11 * 3 + 2] * w11;
          } else {
            var q00 = w00 * al[p00], q01 = w01 * al[p01], q10 = w10 * al[p10], q11 = w11 * al[p11];
            a = q00 + q01 + q10 + q11;
            if (a > 1e-6) {
              var ia = 1 / a;
              r = (src[p00 * 3] * q00 + src[p01 * 3] * q01 + src[p10 * 3] * q10 + src[p11 * 3] * q11) * ia;
              g = (src[p00 * 3 + 1] * q00 + src[p01 * 3 + 1] * q01 + src[p10 * 3 + 1] * q10 + src[p11 * 3 + 1] * q11) * ia;
              b = (src[p00 * 3 + 2] * q00 + src[p01 * 3 + 2] * q01 + src[p10 * 3 + 2] * q10 + src[p11 * 3 + 2] * q11) * ia;
            } else {
              r = src[p00 * 3] * w00 + src[p01 * 3] * w01 + src[p10 * 3] * w10 + src[p11 * 3] * w11;
              g = src[p00 * 3 + 1] * w00 + src[p01 * 3 + 1] * w01 + src[p10 * 3 + 1] * w10 + src[p11 * 3 + 1] * w11;
              b = src[p00 * 3 + 2] * w00 + src[p01 * 3 + 2] * w01 + src[p10 * 3 + 2] * w10 + src[p11 * 3 + 2] * w11;
              a = 0;
            }
          }
          if (hdata) {
            var mwv = MW[fi] + (MW[fi + 1] - MW[fi]) * ft;
            if (mwv > 0) {
              sampleHalf(hdata, hw, hh, hch, sx * 0.5, sy * 0.5, s4);
              if (al) {
                if (s4[3] > 1e-6) { var ih = 1 / s4[3]; s4[0] *= ih; s4[1] *= ih; s4[2] *= ih; } else { s4[0] = r; s4[1] = g; s4[2] = b; }
                a += (s4[3] - a) * mwv;
              }
              r += (s4[0] - r) * mwv; g += (s4[1] - g) * mwv; b += (s4[2] - b) * mwv;
            }
          }
          if (needCover) {
            var rw = l > 1 ? l : 1;
            var cvx = (Math.min(sx, w - sx)) / rw + 0.5, cvy = (Math.min(sy, h - sy)) / rw + 0.5;
            var cov = (cvx <= 0 || cvy <= 0) ? 0 : (cvx >= 1 ? 1 : cvx) * (cvy >= 1 ? 1 : cvy);
            // With alpha the empty area becomes transparent (edge pixels keep their color so
            // they composite cleanly); fully empty pixels are zeroed so no edge smear lingers.
            if (al) { a *= cov; if (!(cov > 0)) { r = 0; g = 0; b = 0; } } else { r *= cov; g *= cov; b *= cov; }
          }
          out[o] = r > 0 ? r : 0; out[o + 1] = g > 0 ? g : 0; out[o + 2] = b > 0 ? b : 0;
          if (outA) outA[y * w + x] = a < 0 ? 0 : (a > 1 ? 1 : a);
        }
      }
      img.rgb = out;
      if (outA) img.alpha = outA;
    }
  });

  /** Bilinear sample (pixel centers at i + 0.5, clamp to edge) of an interleaved buffer into out. */
  function sampleHalf(d, w, h, ch, x, y, out) {
    var fx = x - 0.5, fy = y - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    var x0 = ix < 0 ? 0 : (ix >= w ? w - 1 : ix), x1 = ix + 1 < 0 ? 0 : (ix + 1 >= w ? w - 1 : ix + 1);
    var y0 = iy < 0 ? 0 : (iy >= h ? h - 1 : iy), y1 = iy + 1 < 0 ? 0 : (iy + 1 >= h ? h - 1 : iy + 1);
    var a = (y0 * w + x0) * ch, b = (y0 * w + x1) * ch, c = (y1 * w + x0) * ch, e = (y1 * w + x1) * ch;
    for (var k = 0; k < ch; k++) {
      var top = d[a + k] + (d[b + k] - d[a + k]) * tx, bot = d[c + k] + (d[e + k] - d[c + k]) * tx;
      out[k] = top + (bot - top) * ty;
    }
    return out;
  }

  // ===========================================================================
  // Chromatic aberration (lateral)
  // ===========================================================================
  var CA_MAX = 0.006;   // red-to-blue separation at the corners for amount = 1 and the usual shifts (+50% / -50%), in half-diagonals
  var CA_N = 2048;
  /** A channel whose shift stands out from the other two's by this factor names the fringes in the summary (8/7: the old Balance's ±20%). */
  var CA_STANDOUT = 8 / 7;
  var CA_FRINGES = [' red/cyan', ' green/magenta', ' blue/yellow'];

  /** Bilinear sample of one channel of an RGB buffer; with alpha the taps are alpha-weighted. */
  function sampleChannel(src, al, w, h, c, sx, sy, fallback) {
    var fx = sx - 0.5, fy = sy - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    var x0 = ix < 0 ? 0 : (ix >= w ? w - 1 : ix), x1 = ix + 1 < 0 ? 0 : (ix + 1 >= w ? w - 1 : ix + 1);
    var y0 = iy < 0 ? 0 : (iy >= h ? h - 1 : iy), y1 = iy + 1 < 0 ? 0 : (iy + 1 >= h ? h - 1 : iy + 1);
    var p00 = y0 * w + x0, p01 = y0 * w + x1, p10 = y1 * w + x0, p11 = y1 * w + x1;
    var w00 = (1 - tx) * (1 - ty), w01 = tx * (1 - ty), w10 = (1 - tx) * ty, w11 = tx * ty;
    if (al) {
      w00 *= al[p00]; w01 *= al[p01]; w10 *= al[p10]; w11 *= al[p11];
      var s = w00 + w01 + w10 + w11;
      if (!(s > 1e-6)) return fallback;
      return (src[p00 * 3 + c] * w00 + src[p01 * 3 + c] * w01 + src[p10 * 3 + c] * w10 + src[p11 * 3 + c] * w11) / s;
    }
    return src[p00 * 3 + c] * w00 + src[p01 * 3 + c] * w01 + src[p10 * 3 + c] * w10 + src[p11 * 3 + c] * w11;
  }

  /**
   * Params saved before 0.2.8 had one Balance (-1…1) where Red / Green / Blue are now: it split
   * a shift of 1 between red (larger) and blue (smaller), green unmoved. Gives the same shifts
   * as Red / Green / Blue (the same numbers, so such a look renders exactly as it did).
   */
  function caUpgrade(raw) {
    if (!raw || raw.balance === undefined || raw.red !== undefined || raw.green !== undefined || raw.blue !== undefined) return raw;
    var n = Number(raw.balance), bal = isFinite(n) ? U.clamp(n, -1, 1) : 0, out = {};
    Object.keys(raw).forEach(function (k) { if (k !== 'balance') out[k] = raw[k]; });
    out.red = 0.5 * (1 - bal);
    out.green = 0;
    out.blue = -0.5 * (1 + bal);
    return out;
  }
  /** [red, green, blue] shifts, each -1…1 (+: that channel's image is larger toward the corners). */
  function caShifts(p) {
    var q = caUpgrade(p) || {};
    return [U.clamp(U.finite(q.red, 0.5), -1, 1), U.clamp(U.finite(q.green, 0), -1, 1), U.clamp(U.finite(q.blue, -0.5), -1, 1)];
  }
  function channelHint(name, other) {
    return 'How much larger (+) or smaller (−) the ' + name + ' image is toward the corners. +: ' + name +
      ' fringes on the outer side of bright edges, ' + other + ' on the inner side; −: the other way round; 0: ' + name + ' stays put.';
  }

  LS.registerTool({
    type: 'chromaticAberration',
    name: 'Chromatic Aberration',
    group: 'Lens',
    icon: 'aberration',
    stages: ['lens'],
    defaultStage: 'lens',
    description: 'Lateral color fringing: the red, green and blue images are scaled slightly differently, so edges toward the corners pick up colored fringes.',
    params: [
      { key: 'amount', label: 'Amount', type: 'number', min: 0, max: 1, step: 0.01, default: 0.3, display: 'percent',
        hint: 'Scales every channel’s shift. At 100%, red at +50% and blue at −50% sit about 0.6% of the half-diagonal apart at the corners.' },
      { key: 'red', label: 'Red', type: 'number', min: -1, max: 1, step: 0.01, default: 0.5, display: 'percent',
        gradient: ['#3fbcd0', '#8b9299', '#e5554f'], hint: channelHint('red', 'cyan') },
      { key: 'green', label: 'Green', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent',
        gradient: ['#d25ec4', '#8b9299', '#4cbf6a'], hint: channelHint('green', 'magenta') },
      { key: 'blue', label: 'Blue', type: 'number', min: -1, max: 1, step: 0.01, default: -0.5, display: 'percent',
        gradient: ['#e3c443', '#8b9299', '#4b84f0'], hint: channelHint('blue', 'yellow') },
      { key: 'falloff', label: 'Falloff', type: 'number', min: 0.5, max: 3, step: 0.01, default: 1.5, advanced: true,
        hint: 'How fast the fringing grows toward the edges (1 = linear; higher keeps the center cleaner).' },
      { key: 'center', label: 'Center', type: 'point', default: { x: 0.5, y: 0.5 } }
    ],
    upgrade: caUpgrade,
    isIdentity: function (p) {
      var v = caShifts(p);
      return p.amount === 0 || (v[0] === 0 && v[1] === 0 && v[2] === 0);
    },
    // The fringes' colors: the channel that stands out from the other two (red/cyan, green/magenta, blue/yellow).
    summary: function (p) {
      var v = caShifts(p), d = [0, 1, 2].map(function (i) { return Math.abs(v[i] - (v[(i + 1) % 3] + v[(i + 2) % 3]) / 2); });
      var hi = d[0] >= d[1] && d[0] >= d[2] ? 0 : (d[1] >= d[2] ? 1 : 2);
      var next = Math.max(d[(hi + 1) % 3], d[(hi + 2) % 3]);
      return pct(p.amount) + (d[hi] > CA_STANDOUT * next + 1e-9 ? CA_FRINGES[hi] : '');
    },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height;
      if (!(w > 0 && h > 0)) return;
      var amount = Math.max(0, U.finite(p.amount, 0));
      if (amount === 0) return;
      var V = caShifts(p);
      if (V[0] === 0 && V[1] === 0 && V[2] === 0) return;
      var unit = unitOf(img, ctx), c = pointOf(p.center);
      var fall = Math.max(0.05, U.finite(p.falloff, 1.5));
      var S = amount * CA_MAX;
      var cxp = c.x * w, cyp = c.y * h, invU = 1 / unit;
      // Displacement table D(r) = S r^falloff (half-diagonals) over r in [0, rmax].
      var rmax = 0, cx = [0, w, 0, w], cy = [0, 0, h, h];
      for (var q = 0; q < 4; q++) rmax = Math.max(rmax, Math.sqrt((cx[q] - cxp) * (cx[q] - cxp) + (cy[q] - cyp) * (cy[q] - cyp)) * invU);
      rmax = rmax * 1.001 + 1e-6;
      var D = new Float64Array(CA_N + 2), step = rmax / CA_N, invStep = 1 / step, i;
      for (i = 0; i <= CA_N + 1; i++) D[i] = S * Math.pow(i * step, fall);
      var src = img.rgb, al = img.alpha, out = new Float32Array(src.length);
      for (var y = 0; y < h; y++) {
        var dy = y + 0.5 - cyp;
        for (var x = 0; x < w; x++) {
          var dx = x + 0.5 - cxp, o = (y * w + x) * 3;
          var r = Math.sqrt(dx * dx + dy * dy) * invU;
          if (!(r > 1e-9)) { out[o] = src[o]; out[o + 1] = src[o + 1]; out[o + 2] = src[o + 2]; continue; }
          var f = r * invStep; if (f > CA_N) f = CA_N;
          var fi = f | 0, fac = (D[fi] + (D[fi + 1] - D[fi]) * (f - fi)) / r;
          // Each channel is sampled at d * (1 - shift * fac) from the center: a + shift reads it
          // from further in, so its image comes out larger. A channel at 0 is copied as it is.
          for (var ch = 0; ch < 3; ch++) {
            var v = V[ch];
            if (v === 0) { out[o + ch] = src[o + ch]; continue; }
            var k = 1 - v * fac, val;
            if (al) val = sampleChannel(src, al, w, h, ch, cxp + dx * k, cyp + dy * k, src[o + ch]);
            else {
              // Inlined bilinear taps (pixel centers at i + 0.5, clamp to edge) for the common case.
              var sx = cxp + dx * k - 0.5, sy = cyp + dy * k - 0.5;
              var ix = Math.floor(sx), iy = Math.floor(sy), tx = sx - ix, ty = sy - iy;
              var x0 = ix < 0 ? 0 : (ix >= w ? w - 1 : ix), x1 = ix + 1 < 0 ? 0 : (ix + 1 >= w ? w - 1 : ix + 1);
              var y0 = (iy < 0 ? 0 : (iy >= h ? h - 1 : iy)) * w, y1 = (iy + 1 < 0 ? 0 : (iy + 1 >= h ? h - 1 : iy + 1)) * w;
              var top = src[(y0 + x0) * 3 + ch], bot = src[(y1 + x0) * 3 + ch];
              top += (src[(y0 + x1) * 3 + ch] - top) * tx; bot += (src[(y1 + x1) * 3 + ch] - bot) * tx;
              val = top + (bot - top) * ty;
            }
            out[o + ch] = val > 0 ? val : 0;
          }
        }
      }
      img.rgb = out;
    }
  });
})(globalThis.ChimeraFX);
