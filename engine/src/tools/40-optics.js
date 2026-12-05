/*
 * ChimeraFX tools — Optics: diffusion, glow, fog, graduated filter, star filter and
 * shutter streak. Filters in front of the lens and light that spreads inside it.
 *
 * Every spatial size is a fraction of ctx.unit (half the image diagonal), so a
 * preview proxy and the full-resolution render look the same.
 *
 * Shared machinery (private to this file):
 *  - extract(): a bright-pass measured on every full-resolution pixel and
 *    splatted (bilinear, centroid-keeping) straight into a small working
 *    buffer. Light energy and position are kept (small highlights still
 *    count, halos stay centred) and big renders never allocate a full-size
 *    scratch copy of the image.
 *  - multiBlur(): weighted sum of isotropic Gaussians computed on an image
 *    pyramid — a round, heavy-tailed halo (bright core + wide skirt) like
 *    real optical scatter.
 *  - streak(): two-sided exponential streaks made with recursive (IIR)
 *    filters along the rows / columns of a rotated grid, so the cost does not
 *    depend on the streak length.
 *  - RowUp: bilinear upsampling fused into the final full-resolution pass.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color, B = LS.blur;

  var LR = 0.2126, LG = 0.7152, LB = 0.0722;
  // Brightness used to find highlights: luminance, but saturated lights (a red
  // neon, a blue LED) still count: b = max(Y, SAT * max(r, g, b)).
  var SAT = 0.6;
  // Lookup tables over brightness b in [0, 16], sqrt-spaced: q = sqrt(b) * QS.
  var QN = 2048, QS = QN / 4;

  function pct(v) { return Math.round(v * 100) + '%'; }
  function signed(v, dec) { return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(dec); }

  function bTable(fn) {
    var t = new Float32Array(QN + 2);
    for (var i = 0; i <= QN + 1; i++) { var q = Math.min(1, i / QN); t[i] = fn(q * q * 16); }
    return t;
  }

  /**
   * Soft-knee bright-pass on display-referred settings: returns a table of the
   * FRACTION of a pixel's light above the threshold (0 below thr - knee, a
   * quadratic knee, then b - threshold) and the brightness floor below which
   * nothing passes.
   */
  function brightPass(thr, knee) {
    var lo = C.toLinear(Math.max(0, thr - knee)), hi = C.toLinear(thr + knee);
    var mid = 0.5 * (lo + hi), span = hi - lo;
    return {
      floor: lo,
      t: bTable(function (b) {
        if (!(b > lo)) return 0;
        var e = b < hi ? (b - lo) * (b - lo) / (2 * span) : b - mid;
        return e > 0 ? e / b : 0;
      })
    };
  }

  /**
   * Linear tint gains normalized to luminance 1 (white = no change); saturated
   * colors are capped at maxGain. Only the hue of the tint matters, so black
   * (no hue) is neutral like every other grey — it must not switch the effect
   * off or, in the graduated filter, turn the sky black.
   */
  function tintGains(hex, maxGain) {
    var c = C.hexToLinear(hex), y = LR * c[0] + LG * c[1] + LB * c[2];
    var d = Math.max(y, Math.max(c[0], c[1], c[2]) / (maxGain || 4));
    if (!(d > 1e-6)) return [1, 1, 1];
    return [c[0] / d, c[1] / d, c[2] / d];
  }

  // ---------------------------------------------------------------------------
  // Working levels: effects run on a copy of the light with cells 2^lev px wide.
  // ---------------------------------------------------------------------------
  var BIG = 4e6;        // frames above this never get full-resolution scratch buffers
  var STREAK_PX = 2.2e6; // streak working buffers stay at or below this many pixels

  /** Pyramid blurs: the finest octave (sigma, full-res px) still spans >= 2.5 px at the working level. */
  function blurLevel(W, H, sigmaMin) {
    var lev = 0;
    while (sigmaMin / (2 << lev) >= 2.5 && (W >> (lev + 1)) >= 8 && (H >> (lev + 1)) >= 8) lev++;
    if (lev === 0 && W * H > BIG) lev = 1;
    return lev;
  }

  /** Streaks: working buffer of at most ~STREAK_PX pixels (a preview-sized frame). */
  function streakLevel(W, H) {
    var lev = 0;
    while (W * H / Math.pow(4, lev) > STREAK_PX && (W >> (lev + 1)) >= 4 && (H >> (lev + 1)) >= 4) lev++;
    return lev;
  }

  // ---------------------------------------------------------------------------
  // Extraction: S = local mean of  frac(b) * rgb * alpha  on a grid of cells
  // 2^lev pixels wide.
  // ---------------------------------------------------------------------------
  /**
   * Tables for shrinking n samples to m cells of s samples: each sample is
   * shared bilinearly between the two nearest cell centres (clamped at the
   * ends) — the exact adjoint of the bilinear upsampling used on the way back
   * (upsample / RowUp). Plain block averaging would snap a light to the
   * centre of its block, so its halo landed up to half a block (at 12 MP up
   * to ~16 px on the widest halo) off the light, lopsided by up to ~30%, and
   * differently in the preview. Splatting keeps every light's centroid.
   * norm[k] = 1 / (total weight received by cell k).
   */
  function splatAxis(n, m, s) {
    var i0 = new Int32Array(n), i1 = new Int32Array(n), t = new Float32Array(n), norm = new Float64Array(m);
    for (var x = 0; x < n; x++) {
      var u = (x + 0.5) / s - 0.5, a = Math.floor(u), f = u - a;
      if (a < 0) { a = 0; f = 0; } else if (a >= m - 1) { a = m - 1; f = 0; }
      i0[x] = a; i1[x] = a + 1 < m ? a + 1 : a; t[x] = f;
      norm[a] += 1 - f; norm[i1[x]] += f;
    }
    for (var k = 0; k < m; k++) norm[k] = norm[k] > 0 ? 1 / norm[k] : 0;
    return { i0: i0, i1: i1, t: t, norm: norm };
  }

  /** Halves a w x h x ch buffer with the splat above (s = 2): a [1 3 3 1] / 8 tent; sizes as LS.blur.downsample2. */
  function down2(src, w, h, ch) {
    var dw = (w + 1) >> 1, dh = (h + 1) >> 1, ax = splatAxis(w, dw, 2), ay = splatAxis(h, dh, 2);
    var tmp = new Float32Array(dw * h * ch), out = new Float32Array(dw * dh * ch), x, y, c, k;
    for (y = 0; y < h; y++) {
      var so = y * w * ch, to = y * dw * ch;
      for (x = 0; x < w; x++) {
        var a = to + ax.i0[x] * ch, b = to + ax.i1[x] * ch, t = ax.t[x], s0 = so + x * ch;
        for (c = 0; c < ch; c++) { var v = src[s0 + c]; tmp[a + c] += v * (1 - t); tmp[b + c] += v * t; }
      }
      for (x = 0; x < dw; x++) { var nx = ax.norm[x]; for (c = 0; c < ch; c++) tmp[to + x * ch + c] *= nx; }
    }
    var rowLen = dw * ch;
    for (y = 0; y < h; y++) {
      var A = ay.i0[y] * rowLen, Bo = ay.i1[y] * rowLen, ty = ay.t[y], r = y * rowLen;
      for (k = 0; k < rowLen; k++) { var v2 = tmp[r + k]; out[A + k] += v2 * (1 - ty); out[Bo + k] += v2 * ty; }
    }
    for (y = 0; y < dh; y++) { var ny = ay.norm[y], o = y * rowLen; for (k = 0; k < rowLen; k++) out[o + k] *= ny; }
    return { data: out, width: dw, height: dh };
  }

  /** Brightness b = max(Y, SAT * maxRGB) of one image row. */
  function brightRow(rgb, W, y, out) {
    for (var x = 0, o = y * W * 3; x < W; x++, o += 3) {
      var r = rgb[o], g = rgb[o + 1], bl = rgb[o + 2];
      var b = LR * r + LG * g + LB * bl, m = r > g ? r : g;
      if (bl > m) m = bl;
      m *= SAT;
      out[x] = m > b ? m : b;
    }
  }
  function hmax3(src, W, out) {
    for (var x = 0; x < W; x++) {
      var v = src[x];
      if (x > 0 && src[x - 1] > v) v = src[x - 1];
      if (x + 1 < W && src[x + 1] > v) v = src[x + 1];
      out[x] = v;
    }
  }
  /**
   * Rolling 3x3 maximum of brightness, one row at a time (rows must be asked
   * for in order 0, 1, 2...). A light's antialiased edge pixels then pass the
   * threshold with the light itself and contribute in proportion to their
   * coverage at any resolution, so a small preview proxy keeps (nearly) the
   * same light energy as the full-resolution frame. Needs 5 rows of scratch.
   */
  function MaxRows(img) {
    var W = img.width;
    this.rgb = img.rgb; this.W = W; this.H = img.height;
    this.b = new Float32Array(W); this.out = new Float32Array(W);
    this.h0 = new Float32Array(W); this.h1 = new Float32Array(W); this.h2 = new Float32Array(W);
    brightRow(this.rgb, W, 0, this.b); hmax3(this.b, W, this.h1); this.h0.set(this.h1);
  }
  MaxRows.prototype.row = function (y) {
    var W = this.W, h0 = this.h0, h1 = this.h1, h2 = this.h2, out = this.out;
    if (y + 1 < this.H) { brightRow(this.rgb, W, y + 1, this.b); hmax3(this.b, W, h2); } else h2.set(h1);
    for (var x = 0; x < W; x++) {
      var v = h0[x];
      if (h1[x] > v) v = h1[x];
      if (h2[x] > v) v = h2[x];
      out[x] = v;
    }
    this.h0 = h1; this.h1 = h2; this.h2 = h0;   // rotate for the next row
    return out;
  };

  /** Table value at brightness b >= 0 (linear interpolation, clamped at b = 16). */
  function look(T, b) {
    var q = Math.sqrt(b) * QS;
    if (q < QN) { var k = q | 0; return T[k] + (T[k + 1] - T[k]) * (q - k); }
    return T[QN];
  }

  /**
   * Clipped-ness of a brightness: 0 below display CLIP_LO, 1 at white and above.
   * (From 0.92 the hidden-light boost pushed unclipped whites past white: a flat
   * display-0.95 area went to 1.05 with the default Mist.)
   */
  var CLIP_LO = 0.96, CLIP = null;
  function clipTable() {
    if (!CLIP) CLIP = bTable(function (b) { return U.smoothstep(CLIP_LO, 1, C.toDisplay(Math.min(b, 1))); });
    return CLIP;
  }

  /**
   * ch = 3: color light (frac * rgb * alpha). ch = 1: light energy (frac * b * alpha).
   * The fraction comes from table T at the pixel's brightness b, or, with
   * `local`, at the 3x3 brightness maximum bm (see MaxRows). With a `clip`
   * table the two are blended by clip(bm): only next to (nearly) clipped
   * lights does a pixel borrow its neighbour's weight, so ordinary textured
   * highlights keep their own (resolution-stable) response.
   * On a coarser grid (lev > 0) each pixel is splatted bilinearly into the
   * four nearest cells (see splatAxis), so lights keep their position.
   * Returns { d, w, h, s (cell size), lev, any (true if some light passed) }.
   */
  function extract(img, lev, T, floor, ch, local, clip) {
    var W = img.width, H = img.height, s = 1 << lev;
    var w = Math.max(1, Math.ceil(W / s)), h = Math.max(1, Math.ceil(H / s));
    var d = new Float32Array(w * h * ch);
    var rgb = img.rgb, A = img.alpha, any = false;
    var mx = local ? new MaxRows(img) : null, bmRow = null;
    var AX = lev > 0 ? splatAxis(W, w, s) : null, AY = lev > 0 ? splatAxis(H, h, s) : null;
    var X0 = AX && AX.i0, X1 = AX && AX.i1, TX = AX && AX.t;
    for (var y = 0; y < H; y++) {
      var i = y * W, o = i * 3, r0 = y * w, r1 = r0, ty = 0;
      if (AY) { r0 = AY.i0[y] * w; r1 = AY.i1[y] * w; ty = AY.t[y]; }
      if (mx) bmRow = mx.row(y);
      for (var x = 0; x < W; x++, i++, o += 3) {
        var r = rgb[o], g = rgb[o + 1], bl = rgb[o + 2];
        var b = LR * r + LG * g + LB * bl, m = r > g ? r : g;
        if (bl > m) m = bl;
        m *= SAT;
        if (m > b) b = m;
        var bq = bmRow ? bmRow[x] : b;
        // (NaN / absurd values never pass, so one bad pixel cannot poison a blur)
        if (!(bq > floor) || !(bq < 1e6) || !(b < 1e6)) continue;
        if (!(r > 0)) r = 0;
        if (!(g > 0)) g = 0;
        if (!(bl > 0)) bl = 0;
        if (!(b > 0)) b = 0;
        var f;
        if (clip) {
          var fb = b > floor ? look(T, b) : 0;
          f = fb + (look(T, bq) - fb) * look(clip, bq);
        } else f = look(T, bq);
        if (A) f *= A[i];
        if (!(f > 0)) continue;
        any = true;
        if (!AX) {
          if (ch === 3) { var p = (r0 + x) * 3; d[p] += f * r; d[p + 1] += f * g; d[p + 2] += f * bl; }
          else d[r0 + x] += f * b;
          continue;
        }
        var x0 = X0[x], x1 = X1[x], tx = TX[x];
        var w11 = f * tx * ty, w10 = f * tx - w11, w01 = f * ty - w11, w00 = f - w10 - w01 - w11;
        if (ch === 3) {
          var p00 = (r0 + x0) * 3, p10 = (r0 + x1) * 3, p01 = (r1 + x0) * 3, p11 = (r1 + x1) * 3;
          d[p00] += w00 * r; d[p00 + 1] += w00 * g; d[p00 + 2] += w00 * bl;
          d[p10] += w10 * r; d[p10 + 1] += w10 * g; d[p10 + 2] += w10 * bl;
          d[p01] += w01 * r; d[p01 + 1] += w01 * g; d[p01 + 2] += w01 * bl;
          d[p11] += w11 * r; d[p11 + 1] += w11 * g; d[p11 + 2] += w11 * bl;
        } else {
          d[r0 + x0] += w00 * b; d[r0 + x1] += w10 * b; d[r1 + x0] += w01 * b; d[r1 + x1] += w11 * b;
        }
      }
    }
    if (AX && any) {
      for (var Y = 0; Y < h; Y++) {
        var ny = AY.norm[Y];
        for (var Xc = 0; Xc < w; Xc++) {
          var inv = AX.norm[Xc] * ny, q = (Y * w + Xc) * ch;
          for (var c = 0; c < ch; c++) d[q + c] *= inv;
        }
      }
    }
    return { d: d, w: w, h: h, s: s, lev: lev, any: any };
  }

  // ---------------------------------------------------------------------------
  // Blurs and resampling
  // ---------------------------------------------------------------------------
  /** Gaussian blur in place; box-based above ~1 px (fast at any size), direct kernel below. */
  function gblur(buf, w, h, ch, sigma) {
    if (!(sigma > 0.35) || w < 1 || h < 1) return buf;
    if (sigma >= 1) return B.gaussianXYInPlace(buf, w, h, ch, sigma, sigma);
    return B.gaussianInPlace(buf, w, h, ch, sigma);   // radius <= 3 taps, only on small sigmas
  }

  /**
   * True (isotropic) Gaussian of an interleaved buffer, clamp-to-edge, kernel
   * truncated at 4 sigma; returns a new buffer (src is not modified). Halos
   * need this: stacked box blurs have a square footprint whose tail shows as
   * squarish glows around bright lights. Meant for the small sigmas
   * (<= 3 px) left on pyramid levels, where a direct kernel is cheap.
   */
  function gaussIso(src, w, h, ch, sigma) {
    var out = new Float32Array(src.length);
    if (!(sigma > 0.35) || w < 1 || h < 1) { out.set(src); return out; }
    var R = Math.max(1, Math.ceil(sigma * 4)), K = new Float32Array(R + 1), sum = 0, k, x, y, c, i;
    for (k = 0; k <= R; k++) { K[k] = Math.exp(-(k * k) / (2 * sigma * sigma)); sum += k ? 2 * K[k] : K[k]; }
    for (k = 0; k <= R; k++) K[k] /= sum;
    var rowLen = w * ch, tmp = new Float32Array(src.length), pad = new Float32Array((w + 2 * R) * ch), k0 = K[0];
    // Horizontal pass through a row copy padded with the edge pixels.
    for (y = 0; y < h; y++) {
      var base = y * rowLen;
      for (x = -R; x < w + R; x++) {
        var xi = x < 0 ? 0 : (x >= w ? w - 1 : x), so = base + xi * ch, po = (x + R) * ch;
        for (c = 0; c < ch; c++) pad[po + c] = src[so + c];
      }
      for (i = 0; i < rowLen; i++) {
        var p = R * ch + i, acc = k0 * pad[p];
        for (k = 1; k <= R; k++) { var dk = k * ch; acc += K[k] * (pad[p - dk] + pad[p + dk]); }
        tmp[base + i] = acc;
      }
    }
    // Vertical pass, a whole row at a time.
    for (y = 0; y < h; y++) {
      var o = y * rowLen;
      for (i = 0; i < rowLen; i++) out[o + i] = k0 * tmp[o + i];
      for (k = 1; k <= R; k++) {
        var a = (y - k < 0 ? 0 : y - k) * rowLen, b = (y + k >= h ? h - 1 : y + k) * rowLen, kk = K[k];
        for (i = 0; i < rowLen; i++) out[o + i] += kk * (tmp[a + i] + tmp[b + i]);
      }
    }
    return out;
  }

  /** Bilinear upsample by an exact factor s (pixel-centre aligned with splatAxis / down2). */
  function upsample(src, w, h, ch, W, H, s) {
    var out = new Float32Array(W * H * ch), x, y, c;
    var x0 = new Int32Array(W), x1 = new Int32Array(W), tx = new Float32Array(W);
    for (x = 0; x < W; x++) {
      var fx = (x + 0.5) / s - 0.5, ix = Math.floor(fx);
      tx[x] = fx - ix;
      x0[x] = (ix < 0 ? 0 : ix >= w ? w - 1 : ix) * ch;
      x1[x] = (ix + 1 < 0 ? 0 : ix + 1 >= w ? w - 1 : ix + 1) * ch;
    }
    var o = 0;
    for (y = 0; y < H; y++) {
      var fy = (y + 0.5) / s - 0.5, iy = Math.floor(fy), ty = fy - iy;
      var r0 = (iy < 0 ? 0 : iy >= h ? h - 1 : iy) * w * ch;
      var r1 = (iy + 1 < 0 ? 0 : iy + 1 >= h ? h - 1 : iy + 1) * w * ch;
      for (x = 0; x < W; x++) {
        var a0 = r0 + x0[x], a1 = r0 + x1[x], b0 = r1 + x0[x], b1 = r1 + x1[x], t = tx[x];
        for (c = 0; c < ch; c++) {
          var top = src[a0 + c] + (src[a1 + c] - src[a0 + c]) * t;
          var bot = src[b0 + c] + (src[b1 + c] - src[b0 + c]) * t;
          out[o++] = top + (bot - top) * ty;
        }
      }
    }
    return out;
  }

  /**
   * Weighted sum of Gaussian blurs of `src` (w x h x ch, not modified).
   * sig[k]: sigma in px of this buffer; wts[k]: weight. Large sigmas run on
   * pyramid levels (centroid-keeping 2x downsamples, so at most 3 px remain
   * per level: short direct kernels) with an isotropic Gaussian, and are
   * upsampled coarse-to-fine. baseLev > 0: src was splatted from a finer
   * image and goes back through RowUp. Returns a new buffer the size of src,
   * clamped >= 0.
   */
  function multiBlur(src, w, h, ch, sig, wts, baseLev) {
    var n = sig.length, plan = [], maxL = 0, k, L, i;
    for (k = 0; k < n; k++) {
      var s = sig[k], lw = w, lh = h;
      L = 0;
      while (s > 3 && lw > 8 && lh > 8) { s *= 0.5; lw = (lw + 1) >> 1; lh = (lh + 1) >> 1; L++; }
      // Blur (variance, px^2 of level L) the resampling already adds: splat +
      // RowUp tents (1/6 + 1/6) at the working level, then per pyramid step a
      // [1 3 3 1] / 8 tent down (0.1875) and a bilinear tent up (1/6).
      var extra = baseLev > 0 ? 1 / 3 : 0;
      for (var j = 1; j <= L; j++) extra = extra / 4 + 0.1875 + 1 / 6;
      plan.push({ L: L, s: Math.sqrt(Math.max(0, s * s - extra)), wt: wts[k] });
      if (L > maxL && wts[k] > 0) maxL = L;
    }
    var lv = [{ d: src, w: w, h: h }];
    for (L = 1; L <= maxL; L++) {
      var pr = lv[L - 1], dn = down2(pr.d, pr.w, pr.h, ch);
      lv.push({ d: dn.data, w: dn.width, h: dn.height });
    }
    var acc = null;
    for (L = maxL; L >= 0; L--) {
      var cur = lv[L];
      if (acc) acc = upsample(acc, lv[L + 1].w, lv[L + 1].h, ch, cur.w, cur.h, 2);
      for (k = 0; k < n; k++) {
        if (plan[k].L !== L || !(plan[k].wt > 0)) continue;
        // (an octave the resampling alone already blurs enough needs no copy)
        var t = plan[k].s > 0.35 ? gaussIso(cur.d, cur.w, cur.h, ch, plan[k].s) : cur.d, wt = plan[k].wt;
        if (!acc) acc = new Float32Array(t.length);
        for (i = 0; i < t.length; i++) acc[i] += wt * t[i];
      }
    }
    if (!acc) acc = new Float32Array(w * h * ch);
    for (i = 0; i < acc.length; i++) if (!(acc[i] > 0)) acc[i] = 0;
    return acc;
  }

  /**
   * Bilinear upsampler from a working buffer (block size s) to full-resolution
   * rows, one row at a time (the returned row buffer is reused).
   */
  function RowUp(src, w, h, ch, s, W) {
    this.src = src; this.w = w; this.h = h; this.ch = ch; this.s = s; this.W = W;
    this.x0 = new Int32Array(W); this.x1 = new Int32Array(W); this.tx = new Float32Array(W);
    for (var x = 0; x < W; x++) {
      var fx = (x + 0.5) / s - 0.5, ix = Math.floor(fx);
      this.tx[x] = fx - ix;
      this.x0[x] = (ix < 0 ? 0 : ix >= w ? w - 1 : ix) * ch;
      this.x1[x] = (ix + 1 < 0 ? 0 : ix + 1 >= w ? w - 1 : ix + 1) * ch;
    }
    this.row = new Float32Array(W * ch);
    this.mid = new Float32Array(w * ch);
  }
  RowUp.prototype.get = function (y) {
    var s = this.s, ch = this.ch, w = this.w, h = this.h, src = this.src, n = w * ch, i;
    if (s === 1) return src.subarray(y * n, (y + 1) * n);
    var fy = (y + 0.5) / s - 0.5, iy = Math.floor(fy), ty = fy - iy;
    var r0 = (iy < 0 ? 0 : iy >= h ? h - 1 : iy) * n, r1 = (iy + 1 < 0 ? 0 : iy + 1 >= h ? h - 1 : iy + 1) * n;
    var mid = this.mid, row = this.row, x0 = this.x0, x1 = this.x1, tx = this.tx, W = this.W;
    for (i = 0; i < n; i++) mid[i] = src[r0 + i] + (src[r1 + i] - src[r0 + i]) * ty;
    if (ch === 3) {
      for (var x = 0, o = 0; x < W; x++, o += 3) {
        var a = x0[x], b = x1[x], t = tx[x];
        row[o] = mid[a] + (mid[b] - mid[a]) * t;
        row[o + 1] = mid[a + 1] + (mid[b + 1] - mid[a + 1]) * t;
        row[o + 2] = mid[a + 2] + (mid[b + 2] - mid[a + 2]) * t;
      }
    } else {
      for (var x2 = 0; x2 < W; x2++) row[x2] = mid[x0[x2]] + (mid[x1[x2]] - mid[x0[x2]]) * tx[x2];
    }
    return row;
  };

  // ---------------------------------------------------------------------------
  // Streaks
  // ---------------------------------------------------------------------------
  /**
   * Keeps lights and damps large bright areas, so lamps, headlights and the
   * moon make streaks while a bright sky, a window or a white shirt does not
   * smear. Coverage r = (light blurred over `sigma`) / (local peak light) is
   * ~0 for a light much smaller than sigma and ~0.5-1 on and around big
   * bright areas; the light is scaled by 1 - beta * smoothstep(CORE_LO,
   * CORE_HI, r). The local peak (3x3 max) keeps a light's soft edge pixels
   * with the light, at any resolution. S: w x h x ch, modified in place.
   */
  function isolateCores(S, w, h, ch, sigma, beta) {
    var n = w * h, L = new Float32Array(n), i, x, y;
    if (ch === 3) for (i = 0; i < n; i++) L[i] = LR * S[i * 3] + LG * S[i * 3 + 1] + LB * S[i * 3 + 2];
    else L.set(S);
    var Lb = new Float32Array(L);
    gblur(Lb, w, h, 1, sigma);
    var P = new Float32Array(n);   // 3x3 local maximum of L
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var v = 0;
        for (var yy = (y > 0 ? y - 1 : 0); yy <= (y + 1 < h ? y + 1 : y); yy++) {
          for (var xx = (x > 0 ? x - 1 : 0); xx <= (x + 1 < w ? x + 1 : x); xx++) { var t = L[yy * w + xx]; if (t > v) v = t; }
        }
        P[y * w + x] = v;
      }
    }
    for (i = 0; i < n; i++) {
      var l = P[i];
      if (!(L[i] > 0) || !(l > 0)) continue;
      var r = Lb[i] / l;
      if (r <= CORE_LO) continue;
      var k = 1 - beta * U.smoothstep(CORE_LO, CORE_HI, r);
      if (ch === 3) { S[i * 3] *= k; S[i * 3 + 1] *= k; S[i * 3 + 2] *= k; } else S[i] *= k;
    }
  }

  /**
   * Arm components from a normalized profile [[decay as a fraction of `len`,
   * amplitude], ...]: the continuous arm A e^(-t / (k len)) (t in
   * half-diagonals) is integrated over each working pixel, so the light in an
   * arm does not depend on the resolution (a coarse proxy would otherwise
   * lose a short arm's energy). With e = e^(-1 / (2 lam)), lam = decay in px:
   * the centre tap is c0 = 2 A lam (1 - e), the tap at d >= 1 px is
   * w1 a^(d - 1) with a = e^2 and w1 = A lam (e - e^3). (Written as
   * g a^d with g = 2 A lam sinh(1 / (2 lam)), g overflowed for decays far
   * below a pixel — tiny frames, short arms — and came out as NaN.)
   */
  function streakComps(profile, len, u) {
    var out = [];
    for (var i = 0; i < profile.length; i++) {
      var lam = profile[i][0] * len * u, A = profile[i][1] / Math.max(u, 1e-6);
      if (!(lam > 1e-3)) { out.push({ a: 0, w1: 0, c0: A * 2 * Math.max(0, lam) }); continue; }
      var e = Math.exp(-0.5 / lam);
      out.push({ a: e * e, w1: A * lam * (e - e * e * e), c0: A * 2 * lam * (1 - e) });
    }
    return out;
  }

  /**
   * Adds two-sided exponential streaks of the single-channel map `src` (w x h)
   * into `acc` along the axis at `deg` degrees (counter-clockwise on screen)
   * and, if `both`, also along deg + 90. The map is resampled onto a rotated
   * grid where both axes are rows / columns, filtered with forward + backward
   * first-order recursions (kernel a^|d|, re-weighted so the centre tap is
   * c0), and resampled back. `perp` = sigma (px) of a soft blur across a
   * single-axis streak.
   */
  function streak(src, acc, w, h, deg, both, comps, perp) {
    var rad = deg * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad);
    if (Math.abs(cs) < 1e-9) cs = 0;
    if (Math.abs(sn) < 1e-9) sn = 0;
    var acs = Math.abs(cs), asn = Math.abs(sn), PAD = 2;
    var RW = Math.ceil(w * acs + h * asn - 1e-6) + 2 * PAD, RH = Math.ceil(w * asn + h * acs - 1e-6) + 2 * PAD;
    var hx = RW / 2, hy = RH / 2, cx = w / 2, cy = h / 2;
    var N = RW * RH, X = new Float32Array(N), live = new Uint8Array(RH);
    var i, j, o, t, c;
    // 1. Resample onto the rotated grid: cell (i, j) centre -> C + p e1 + q e2,
    //    e1 = (cos, -sin), e2 = (sin, cos) in image coordinates (y down).
    for (j = 0; j < RH; j++) {
      var q = j + 0.5 - hy, p0 = 0.5 - hx;
      var px = cx + p0 * cs + q * sn - 0.5, py = cy - p0 * sn + q * cs - 0.5;
      var rowLive = 0;
      o = j * RW;
      for (i = 0; i < RW; i++, o++, px += cs, py -= sn) {
        var ix = Math.floor(px), iy = Math.floor(py);
        if (ix < -1 || iy < -1 || ix >= w || iy >= h) continue;
        var fx = px - ix, fy = py - iy, v = 0, r;
        if (iy >= 0) {
          r = iy * w;
          if (ix >= 0) v += src[r + ix] * (1 - fx) * (1 - fy);
          if (ix + 1 < w) v += src[r + ix + 1] * fx * (1 - fy);
        }
        if (iy + 1 < h) {
          r = (iy + 1) * w;
          if (ix >= 0) v += src[r + ix] * (1 - fx) * fy;
          if (ix + 1 < w) v += src[r + ix + 1] * fx * fy;
        }
        if (v > 0) { X[o] = v; rowLive = 1; }
      }
      live[j] = rowLive;
    }
    // 2. Streaks along the rows: the centre tap, then each side as its own
    //    one-sided recursion s[t] = a s[t -/+ 1] + w1 x[t -/+ 1], which starts
    //    exactly at its end of the grid. (A cascaded forward/backward pass
    //    started the backward recursion without the tail beyond the grid and
    //    dimmed both arms of every light near that end: a long streak by up
    //    to ~2/3 near the frame's right edge, against its mirror image.)
    var R = new Float32Array(N), c0 = 0, a, w1, s;
    for (c = 0; c < comps.length; c++) c0 += comps[c].c0;
    for (t = 0; t < N; t++) R[t] = c0 * X[t];
    for (c = 0; c < comps.length; c++) {
      a = comps[c].a; w1 = comps[c].w1;
      if (!(a > 0) || !(w1 > 0)) continue;
      for (j = 0; j < RH; j++) {
        if (!live[j]) continue;
        o = j * RW;
        for (s = 0, t = 0; t < RW; t++) { R[o + t] += s; s = a * s + w1 * X[o + t]; }
        for (s = 0, t = RW - 1; t >= 0; t--) { R[o + t] += s; s = a * s + w1 * X[o + t]; }
      }
    }
    if (perp > 0.35) gblurCols(R, RW, RH, perp);
    // 3. Streaks along the columns (second axis), all columns at once.
    if (both) {
      var S2 = new Float32Array(RW);
      for (t = 0; t < N; t++) R[t] += c0 * X[t];
      for (c = 0; c < comps.length; c++) {
        a = comps[c].a; w1 = comps[c].w1;
        if (!(a > 0) || !(w1 > 0)) continue;
        S2.fill(0);
        for (j = 0; j < RH; j++) { o = j * RW; for (t = 0; t < RW; t++) { R[o + t] += S2[t]; S2[t] = a * S2[t] + w1 * X[o + t]; } }
        S2.fill(0);
        for (j = RH - 1; j >= 0; j--) { o = j * RW; for (t = 0; t < RW; t++) { R[o + t] += S2[t]; S2[t] = a * S2[t] + w1 * X[o + t]; } }
      }
    }
    // 4. Back to the image grid (bilinear), accumulate the positive part.
    for (var y = 0; y < h; y++) {
      var dy = y + 0.5 - cy, dx0 = 0.5 - cx;
      var fi = dx0 * cs - dy * sn + hx - 0.5, fj = dx0 * sn + dy * cs + hy - 0.5;
      o = y * w;
      for (var x = 0; x < w; x++, o++, fi += cs, fj += sn) {
        var ii = Math.floor(fi), jj = Math.floor(fj), tx = fi - ii, ty = fj - jj;
        if (ii < 0) { ii = 0; tx = 0; } else if (ii > RW - 2) { ii = RW - 2; tx = 1; }
        if (jj < 0) { jj = 0; ty = 0; } else if (jj > RH - 2) { jj = RH - 2; ty = 1; }
        var b0 = jj * RW + ii, b1 = b0 + RW;
        var top = R[b0] + (R[b0 + 1] - R[b0]) * tx, bot = R[b1] + (R[b1 + 1] - R[b1]) * tx;
        var val = top + (bot - top) * ty;
        if (val > 0) acc[o] += val;
      }
    }
  }

  /** Small Gaussian across rows (vertical), single channel, in place. */
  function gblurCols(buf, w, h, sigma) {
    var rad = Math.max(1, Math.ceil(sigma * 2.5)), kern = new Float32Array(2 * rad + 1), sum = 0, k;
    for (k = -rad; k <= rad; k++) { kern[k + rad] = Math.exp(-(k * k) / (2 * sigma * sigma)); sum += kern[k + rad]; }
    for (k = 0; k < kern.length; k++) kern[k] /= sum;
    var src = new Float32Array(buf);
    for (var y = 0; y < h; y++) {
      var o = y * w;
      for (var x = 0; x < w; x++) buf[o + x] = 0;
      for (k = -rad; k <= rad; k++) {
        var yy = y + k;
        if (yy < 0 || yy >= h) continue;
        var wk = kern[k + rad], so = yy * w;
        for (var x2 = 0; x2 < w; x2++) buf[o + x2] += wk * src[so + x2];
      }
    }
  }

  function planar(S, n, c) {
    var out = new Float32Array(n);
    for (var i = 0; i < n; i++) out[i] = S[i * 3 + c];
    return out;
  }

  // ---------------------------------------------------------------------------
  // Diffusion
  // ---------------------------------------------------------------------------
  // Per filter type: highlight-weight exponent = base + span * highlights;
  // halo octave weights for sigma/4, sigma/2, sigma; extra scatter from
  // near-clipped highlights (they were brighter than the file can hold);
  // loss = share of the scattered light taken out of the sharp image (1 = pure
  // energy-conserving softening, < 1 = part of the halo is added light).
  // Clipped pixels never end below their recorded level (their true level is
  // unknown); the energy bookkeeping above holds for everything below clipping.
  var DIFFUSION = {
    mist: { base: 0, span: 6, w: [0.25, 0.3, 0.45], boost: 1.5, loss: 0.6 },
    black: { base: 2, span: 6, w: [0.45, 0.35, 0.2], boost: 1.5, loss: 0.8 },
    soft: { base: 0, span: 2, w: [0.55, 0.3, 0.15], boost: 0, loss: 1 }
  };
  var DIFFUSION_LABEL = { mist: 'Mist', black: 'Black Mist', soft: 'Soft' };

  /**
   * Share of a pixel's light left in the sharp image, 1 - sl * wt(b), as a
   * table over brightness, made monotonic: the sharp part b * keep(b) is a
   * running maximum, so brighter tones may flatten but never end darker than
   * dimmer ones. With a steep highlight weight the raw form falls near white
   * (Black Mist from strength 0.4, Mist from 0.75), which inverted fine
   * highlight texture into dark, solarized bands.
   */
  function keepTable(wtf, sl) {
    var t = new Float32Array(QN + 2), env = 0;
    for (var i = 0; i <= QN + 1; i++) {
      var q = Math.min(1, i / QN), b = q * q * 16, v = b * (1 - sl * wtf(b));
      if (v > env) env = v;
      t[i] = b > 0 ? env / b : 1;
    }
    return t;
  }

  function diffuse(img, p, ctx) {
    var W = img.width, H = img.height, rgb = img.rgb, A = img.alpha;
    var mode = DIFFUSION[p.mode] || DIFFUSION.mist, s = p.strength;
    var expo = mode.base + mode.span * p.highlights, boost = mode.boost;
    // Weight of a pixel's light that scatters (wtf) and the scattered source (ws, with the highlight boost).
    var wtf = function (b) { return b >= 1 ? 1 : (expo > 0 ? Math.pow(C.toDisplay(b), expo) : 1); };
    // Only (nearly) clipped highlights get the extra scatter: they hide light the
    // file could not record. Everything else is energy conserving (a uniform area
    // keeps its level: what it scatters away comes back from its neighbours).
    var ws = bTable(function (b) { return wtf(b) * (1 + boost * U.smoothstep(CLIP_LO, 1, C.toDisplay(Math.min(b, 1)))); });
    var CL = clipTable();
    var sigma = p.size * ctx.unit;
    var lev = blurLevel(W, H, sigma / 4);
    var S = extract(img, lev, ws, 0, 3, true, CL);
    var sc = 1 / S.s;
    var halo = S.any ? multiBlur(S.d, S.w, S.h, 3, [sigma / 4 * sc, sigma / 2 * sc, sigma * sc], mode.w, lev) : S.d;
    var T = tintGains(p.tint, 4), k0 = s * T[0], k1 = s * T[1], k2 = s * T[2], sl = s * mode.loss;
    var KP = keepTable(wtf, sl);
    var up = new RowUp(halo, S.w, S.h, 3, S.s, W);
    for (var y = 0; y < H; y++) {
      var row = up.get(y), i = y * W, o = i * 3;
      for (var x = 0, j = 0; x < W; x++, i++, o += 3, j += 3) {
        var r = rgb[o], g = rgb[o + 1], bl = rgb[o + 2];
        var b = LR * r + LG * g + LB * bl, m = r > g ? r : g;
        if (bl > m) m = bl;
        m *= SAT;
        if (m > b) b = m;
        // keep = light that is not scattered and stays in the sharp image, from
        // the pixel's own weight (as in the extraction, where only the rim of a
        // clipped light also borrows the light's weight). Borrowing here too
        // emptied every neighbour of a clipped speck at high strength, leaving
        // dark 3x3 squares in bright textured areas.
        var keep = 1, cw = 0;
        if (b > 0 && b < 1e6) {
          keep = look(KP, b);
          if (A) keep = 1 - A[i] * (1 - keep);
          cw = look(CL, b);
        }
        var nr = r * keep + k0 * row[j], ng = g * keep + k1 * row[j + 1], nb = bl * keep + k2 * row[j + 2];
        if (cw > 0) {
          // A (nearly) clipped pixel never ends below its recorded level: the
          // scene was brighter than the file holds, so what scatters away still
          // leaves it clipped. Without this, small lights turned grey (a clipped
          // 2 px light fell to 0.87 display in Soft mode at default strength,
          // 0.49 at full). A floor rather than "no loss", so a clipped speck in
          // a bright textured area is not left brighter than its surroundings.
          var fr = r * cw, fg = g * cw, fb = bl * cw;
          if (nr < fr) nr = fr;
          if (ng < fg) ng = fg;
          if (nb < fb) nb = fb;
        }
        rgb[o] = nr > 0 ? nr : 0; rgb[o + 1] = ng > 0 ? ng : 0; rgb[o + 2] = nb > 0 ? nb : 0;
      }
    }
  }

  LS.registerTool({
    type: 'diffusion',
    name: 'Diffusion',
    group: 'Optics',
    icon: 'diffusion',
    stages: ['matte'],
    defaultStage: 'matte',
    description: 'Mist filter in front of the lens: highlights bloom into soft halos, contrast relaxes and the image takes on a gentle glow.',
    params: [
      { key: 'strength', label: 'Strength', type: 'number', min: 0, max: 1, step: 0.01, default: 0.35, display: 'percent',
        hint: 'Filter grade: how much of the light is scattered into the halo.' },
      { key: 'size', label: 'Halo Size', type: 'number', min: 0.002, max: 0.2, step: 0.001, default: 0.03, display: 'percent',
        hint: 'Reach of the halo, as a fraction of the frame half-diagonal.' },
      { key: 'highlights', label: 'Highlight Bias', type: 'number', min: 0, max: 1, step: 0.01, default: 0.5, display: 'percent',
        hint: '0 = every tone scatters (an overall haze); 1 = only the brightest areas bloom.' },
      { key: 'mode', label: 'Filter', type: 'choice', default: 'mist', options: [
        { value: 'mist', label: 'Mist' }, { value: 'black', label: 'Black Mist' }, { value: 'soft', label: 'Soft' }],
        hint: 'Mist: milky halos and slightly lifted blacks. Black Mist: halos around lights, deep blacks. Soft: overall softening with little bloom.' },
      { key: 'tint', label: 'Halo Tint', type: 'color', default: '#ffffff',
        hint: 'White keeps each halo the color of the light that made it.' }
    ],
    isIdentity: function (p) { return p.strength === 0; },
    summary: function (p) { return (DIFFUSION_LABEL[p.mode] || 'Mist') + ' ' + pct(p.strength); },
    spatial: diffuse
  });

  // ---------------------------------------------------------------------------
  // Glow
  // ---------------------------------------------------------------------------
  var GLOW_OCTAVES = [0.3, 0.3, 0.4];   // weights for sigma/4, sigma/2, sigma

  function glow(img, p, ctx) {
    var W = img.width, H = img.height, rgb = img.rgb;
    var bp = brightPass(p.threshold, p.knee);
    var sigma = p.size * ctx.unit;
    var lev = blurLevel(W, H, sigma / 4);
    var S = extract(img, lev, bp.t, bp.floor, 3, true, clipTable());
    if (!S.any) return;
    var sc = 1 / S.s;
    var halo = multiBlur(S.d, S.w, S.h, 3, [sigma / 4 * sc, sigma / 2 * sc, sigma * sc], GLOW_OCTAVES, lev);
    var T = tintGains(p.tint, 4), k0 = p.intensity * T[0], k1 = p.intensity * T[1], k2 = p.intensity * T[2];
    var up = new RowUp(halo, S.w, S.h, 3, S.s, W);
    for (var y = 0; y < H; y++) {
      var row = up.get(y), o = y * W * 3;
      for (var x = 0, j = 0; x < W; x++, o += 3, j += 3) {
        rgb[o] += k0 * row[j]; rgb[o + 1] += k1 * row[j + 1]; rgb[o + 2] += k2 * row[j + 2];
      }
    }
  }

  LS.registerTool({
    type: 'glow',
    name: 'Glow',
    group: 'Optics',
    icon: 'glow',
    stages: ['matte', 'lens', 'post'],
    defaultStage: 'matte',
    description: 'Bright areas radiate a soft, tinted glow — added light, like halation or a bloom pass.',
    params: [
      { key: 'threshold', label: 'Threshold', type: 'number', min: 0, max: 1, step: 0.01, default: 0.7, display: 'percent',
        hint: 'Brightness (display level) above which areas start to glow.' },
      { key: 'intensity', label: 'Intensity', type: 'number', min: 0, max: 3, step: 0.01, default: 0.6, display: 'percent' },
      { key: 'size', label: 'Size', type: 'number', min: 0.005, max: 0.25, step: 0.001, default: 0.05, display: 'percent',
        hint: 'Reach of the glow, as a fraction of the frame half-diagonal.' },
      { key: 'tint', label: 'Tint', type: 'color', default: '#ffd9a0',
        hint: 'Color of the glow. White keeps the color of the light that makes it.' },
      { key: 'knee', label: 'Threshold Softness', type: 'number', min: 0, max: 0.5, step: 0.01, default: 0.15, display: 'percent', advanced: true,
        hint: 'Eases areas in around the threshold instead of switching them on abruptly.' }
    ],
    isIdentity: function (p) { return p.intensity === 0; },
    summary: function (p) { return pct(p.intensity) + ' above ' + pct(p.threshold); },
    spatial: glow
  });

  // ---------------------------------------------------------------------------
  // Fog
  // ---------------------------------------------------------------------------
  LS.registerTool({
    type: 'fog',
    name: 'Fog',
    group: 'Optics',
    icon: 'fog',
    stages: ['matte', 'subject'],
    defaultStage: 'matte',
    description: 'Atmospheric haze: a veil of fog-colored light that lifts the shadows and softens contrast.',
    params: [
      { key: 'amount', label: 'Density', type: 'number', min: 0, max: 1, step: 0.01, default: 0.2, display: 'percent' },
      { key: 'color', label: 'Fog Color', type: 'color', default: '#b8c4d0' },
      { key: 'shadows', label: 'Shadow Bias', type: 'number', min: 0, max: 1, step: 0.01, default: 0.7, display: 'percent',
        hint: '0 = an even veil over every tone; 1 = the veil sits in the darks and the highlights stay clean.' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) { return pct(p.amount); },
    color: function (p) {
      // In display space, per channel: a blend of an even veil, d + a (F - d)
      // (atmospheric haze: every tone moves toward the fog color), and a
      // shadow lift, d + a F (1 - d) (a screen: blacks rise to a F, white stays
      // white). Both are increasing in d, so tones never reverse; blacks always
      // land on a * F whatever the shadow bias.
      var F = C.hexToRgb(p.color), a = p.amount, sh = p.shadows;
      var g0 = 1 - a * (1 - sh) - a * sh * F[0], g1 = 1 - a * (1 - sh) - a * sh * F[1], g2 = 1 - a * (1 - sh) - a * sh * F[2];
      var o0 = a * F[0], o1 = a * F[1], o2 = a * F[2];
      return function (c) {
        c[0] = C.toLinear(o0 + g0 * C.toDisplay(c[0]));
        c[1] = C.toLinear(o1 + g1 * C.toDisplay(c[1]));
        c[2] = C.toLinear(o2 + g2 * C.toDisplay(c[2]));
      };
    }
  });

  // ---------------------------------------------------------------------------
  // Graduated filter
  // ---------------------------------------------------------------------------
  var GN = 1024;   // gain table resolution over the mask value
  var DEC_N = 4096, DEC = null;   // display -> linear table over [0, 1]
  function decTable() {
    if (!DEC) {
      DEC = new Float32Array(DEC_N + 2);
      for (var i = 0; i <= DEC_N + 1; i++) DEC[i] = C.toLinear(Math.min(1, i / DEC_N));
    }
    return DEC;
  }

  function dirName(a) {
    var n = ((Math.round(a) % 360) + 360) % 360;
    return n === 0 ? 'top' : n === 90 ? 'right' : n === 180 ? 'bottom' : n === 270 ? 'left' : Math.round(a) + '°';
  }

  function gradient(img, p) {
    var W = img.width, H = img.height, rgb = img.rgb, x, y, o, m;
    var mask = LS.masks.linear({ angle: p.angle, position: p.position, softness: p.softness }, W, H);
    if (p.mode === 'screen') {
      // Screen in display space: d' = 1 - (1 - d)(1 - k F), whites stay white.
      var F = C.hexToRgb(p.color), a = p.amount, D = decTable();
      for (y = 0; y < H; y++) {
        var v = (y + 0.5) / H;
        o = y * W * 3;
        for (x = 0; x < W; x++, o += 3) {
          m = mask((x + 0.5) / W, v) * a;
          if (!(m > 1e-6)) continue;
          for (var c = 0; c < 3; c++) {
            var lin = rgb[o + c];
            if (lin >= 1) continue;
            var d = C.encode01(lin);
            d += m * F[c] * (1 - d);
            var f = d * DEC_N, k = f | 0;
            var nv = D[k] + (D[k + 1] - D[k]) * (f - k);
            if (nv > lin) rgb[o + c] = nv;
          }
        }
      }
      return;
    }
    // Multiplicative modes: per-channel gain as a function of the mask value.
    var G = new Float32Array((GN + 2) * 3), i, g0, g1, g2;
    if (p.mode === 'nd') {
      for (i = 0; i <= GN + 1; i++) { g0 = Math.pow(2, p.stops * Math.min(1, i / GN)); G[i * 3] = G[i * 3 + 1] = G[i * 3 + 2] = g0; }
    } else {
      // Color filter: multiply by the filter color normalized to luminance 1 (a
      // grey keeps its brightness), faded in like filter coverage. Saturated
      // colors are capped (no channel gain above 2.5x) so whites do not clip.
      var T = tintGains(p.color, 2.5);
      for (i = 0; i <= GN + 1; i++) {
        var dd = p.amount * Math.min(1, i / GN);
        G[i * 3] = 1 + (T[0] - 1) * dd; G[i * 3 + 1] = 1 + (T[1] - 1) * dd; G[i * 3 + 2] = 1 + (T[2] - 1) * dd;
      }
    }
    for (y = 0; y < H; y++) {
      var vv = (y + 0.5) / H;
      o = y * W * 3;
      for (x = 0; x < W; x++, o += 3) {
        m = mask((x + 0.5) / W, vv);
        if (!(m > 0)) continue;
        var fm = m * GN, km = fm | 0, tm = fm - km, gi = km * 3;
        rgb[o] *= G[gi] + (G[gi + 3] - G[gi]) * tm;
        rgb[o + 1] *= G[gi + 1] + (G[gi + 4] - G[gi + 1]) * tm;
        rgb[o + 2] *= G[gi + 2] + (G[gi + 5] - G[gi + 2]) * tm;
      }
    }
  }

  LS.registerTool({
    type: 'gradient',
    name: 'Graduated Filter',
    group: 'Optics',
    icon: 'gradient',
    stages: ['matte', 'post'],
    defaultStage: 'matte',
    description: 'A graduated filter across the frame: tint the sky, hold back a bright sky with neutral density, or screen in colored light.',
    params: [
      { key: 'mode', label: 'Filter', type: 'choice', default: 'tint', options: [
        { value: 'tint', label: 'Color' }, { value: 'nd', label: 'Neutral Density' }, { value: 'screen', label: 'Screen' }],
        hint: 'Color: a colored glass filter. Neutral Density: darkens by stops. Screen: adds colored light.' },
      { key: 'color', label: 'Color', type: 'color', default: '#ff9a3c', showIf: { key: 'mode', notEquals: 'nd' } },
      { key: 'amount', label: 'Density', type: 'number', min: 0, max: 1, step: 0.01, default: 0.5, display: 'percent',
        showIf: { key: 'mode', notEquals: 'nd' } },
      { key: 'stops', label: 'Stops', type: 'number', min: -4, max: 0, step: 0.01, default: -1, unit: 'stops',
        showIf: { key: 'mode', equals: 'nd' } },
      { key: 'angle', label: 'Angle', type: 'number', min: -180, max: 180, step: 1, default: 0, unit: '°',
        hint: 'Which edge is filtered: 0 = top, 90 = right, 180 = bottom, −90 = left.' },
      { key: 'position', label: 'Position', type: 'number', min: -1, max: 1, step: 0.01, default: 0,
        hint: 'Moves the transition toward the filtered edge (+) or away from it (−).' },
      { key: 'softness', label: 'Softness', type: 'number', min: 0.02, max: 2, step: 0.01, default: 0.8,
        hint: 'Width of the transition, as a fraction of the frame.' }
    ],
    isIdentity: function (p) { return p.mode === 'nd' ? p.stops === 0 : p.amount === 0; },
    summary: function (p) {
      var where = ' · ' + dirName(p.angle);
      if (p.mode === 'nd') return 'ND ' + signed(p.stops, 1) + ' stops' + where;
      return (p.mode === 'screen' ? 'Screen ' : 'Color ') + pct(p.amount) + where;
    },
    spatial: gradient
  });

  // ---------------------------------------------------------------------------
  // Star filter
  // ---------------------------------------------------------------------------
  var STAR_KNEE = 0.05;
  // Light isolation (see isolateCores): neighbourhood radius as a fraction of
  // the half-diagonal, coverage window and how much big areas are damped.
  var CORE_SIGMA = 0.08, CORE_LO = 0.1, CORE_HI = 0.4, CORE_BETA = 0.95;
  // Arm profile: [decay length as a fraction of `length`, amplitude] components.
  var STAR_PROFILE = [[0.08, 65], [0.33, 14]];

  function starFilter(img, p, ctx) {
    var W = img.width, H = img.height, rgb = img.rgb;
    var bp = brightPass(p.threshold, STAR_KNEE);
    var S = extract(img, streakLevel(W, H), bp.t, bp.floor, 3, true);
    if (!S.any) return;
    var w = S.w, h = S.h, n = w * h, u = ctx.unit / S.s;
    isolateCores(S.d, w, h, 3, CORE_SIGMA * u, CORE_BETA);
    var comps = streakComps(STAR_PROFILE, p.length, u);
    var pts = parseInt(p.points, 10) || 4, axes = [], k;
    if (pts === 6) axes = [[p.angle, false], [p.angle + 60, false], [p.angle + 120, false]];
    else if (pts === 8) axes = [[p.angle, true], [p.angle + 45, true]];
    else axes = [[p.angle, true]];
    var acc = new Float32Array(n * 3);
    for (var c = 0; c < 3; c++) {
      var src = planar(S.d, n, c), out = new Float32Array(n);
      for (k = 0; k < axes.length; k++) streak(src, out, w, h, axes[k][0], axes[k][1], comps, 0);
      for (var i = 0; i < n; i++) acc[i * 3 + c] = out[i];
    }
    var T = tintGains(p.tint, 4), k0 = p.intensity * T[0], k1 = p.intensity * T[1], k2 = p.intensity * T[2];
    var up = new RowUp(acc, w, h, 3, S.s, W);
    for (var y = 0; y < H; y++) {
      var row = up.get(y), o = y * W * 3;
      for (var x = 0, j = 0; x < W; x++, o += 3, j += 3) {
        rgb[o] += k0 * row[j]; rgb[o + 1] += k1 * row[j + 1]; rgb[o + 2] += k2 * row[j + 2];
      }
    }
  }

  LS.registerTool({
    type: 'starFilter',
    name: 'Star Filter',
    group: 'Optics',
    icon: 'star',
    stages: ['matte', 'lens'],
    defaultStage: 'matte',
    description: 'Cross-screen filter: bright points of light burst into 4, 6 or 8-point stars.',
    params: [
      { key: 'threshold', label: 'Threshold', type: 'number', min: 0.5, max: 1, step: 0.01, default: 0.85, display: 'percent',
        hint: 'Only lights brighter than this (display level) make stars.' },
      { key: 'length', label: 'Length', type: 'number', min: 0.01, max: 0.5, step: 0.001, default: 0.12, display: 'percent',
        hint: 'Length of the star arms, as a fraction of the frame half-diagonal.' },
      { key: 'points', label: 'Points', type: 'choice', default: '4', options: [
        { value: '4', label: '4' }, { value: '6', label: '6' }, { value: '8', label: '8' }] },
      { key: 'angle', label: 'Rotation', type: 'number', min: -90, max: 90, step: 1, default: 20, unit: '°' },
      { key: 'intensity', label: 'Intensity', type: 'number', min: 0, max: 2, step: 0.01, default: 0.6, display: 'percent' },
      { key: 'tint', label: 'Tint', type: 'color', default: '#ffffff',
        hint: 'White keeps each star the color of its light.' }
    ],
    isIdentity: function (p) { return p.intensity === 0; },
    summary: function (p) { return p.points + '-point ' + pct(p.intensity); },
    spatial: starFilter
  });

  // ---------------------------------------------------------------------------
  // Shutter streak (anamorphic-style line flare)
  // ---------------------------------------------------------------------------
  var STREAK_KNEE = 0.05;
  var STREAK_PROFILE = [[0.05, 30], [0.3, 6]];
  var STREAK_SOFT = 0.002;    // blur across the streak (fraction of the half-diagonal)

  function shutterStreak(img, p, ctx) {
    var W = img.width, H = img.height, rgb = img.rgb;
    var bp = brightPass(p.threshold, STREAK_KNEE);
    var S = extract(img, streakLevel(W, H), bp.t, bp.floor, 1, true);
    if (!S.any) return;
    var w = S.w, h = S.h, u = ctx.unit / S.s;
    isolateCores(S.d, w, h, 1, CORE_SIGMA * u, CORE_BETA);
    var acc = new Float32Array(w * h);
    streak(S.d, acc, w, h, p.angle, false, streakComps(STREAK_PROFILE, p.length, u), STREAK_SOFT * u);
    var T = tintGains(p.tint, 4), k0 = p.intensity * T[0], k1 = p.intensity * T[1], k2 = p.intensity * T[2];
    var up = new RowUp(acc, w, h, 1, S.s, W);
    for (var y = 0; y < H; y++) {
      var row = up.get(y), o = y * W * 3;
      for (var x = 0; x < W; x++, o += 3) {
        var v = row[x];
        if (v > 0) { rgb[o] += k0 * v; rgb[o + 1] += k1 * v; rgb[o + 2] += k2 * v; }
      }
    }
  }

  LS.registerTool({
    type: 'shutterStreak',
    name: 'Shutter Streak',
    group: 'Optics',
    icon: 'streak',
    stages: ['lens', 'camera'],
    defaultStage: 'lens',
    description: 'Anamorphic-style line flare: bright lights throw a long, thin, tinted streak across the frame.',
    params: [
      { key: 'threshold', label: 'Threshold', type: 'number', min: 0.5, max: 1, step: 0.01, default: 0.8, display: 'percent',
        hint: 'Only lights brighter than this (display level) make streaks.' },
      { key: 'length', label: 'Length', type: 'number', min: 0.02, max: 1, step: 0.01, default: 0.3, display: 'percent',
        hint: 'Reach of the streak on each side, as a fraction of the frame half-diagonal.' },
      { key: 'intensity', label: 'Intensity', type: 'number', min: 0, max: 2, step: 0.01, default: 0.6, display: 'percent' },
      { key: 'angle', label: 'Angle', type: 'number', min: -90, max: 90, step: 1, default: 0, unit: '°',
        hint: '0 = horizontal.' },
      { key: 'tint', label: 'Tint', type: 'color', default: '#7fb2ff' }
    ],
    isIdentity: function (p) { return p.intensity === 0; },
    summary: function (p) { return pct(p.intensity) + (p.angle ? ' · ' + p.angle + '°' : ''); },
    spatial: shutterStreak
  });
})(globalThis.ChimeraFX);
