/*
 * ChimeraFX tools — Finishing: clarity, skin smoothing, sharpening, letterbox.
 *
 * clarity and skinSmooth share a fast guided filter (He & Sun, "Fast Guided
 * Filter", 2015) on log luminance. Its statistics are gathered on a
 * power-of-two block grid sized from the filter radius, so the cost barely
 * depends on the radius, the preview proxy and the full render see the same
 * normalized filter, and edges stay crisp because the smooth low-res
 * coefficients multiply the full-resolution luminance. clarity, skinSmooth and
 * sharpen change luminance only (RGB is scaled by a per-pixel ratio), so hue
 * and saturation never shift. On layers with transparency their neighbourhood
 * statistics are alpha weighted, so the hidden colour of transparent pixels
 * never leaks into visible ones (no halos or rims along cut-out edges).
 *
 * Performance note: every hot loop is a single flat loop over one image row,
 * called once per row. V8 optimizes small, frequently called functions right
 * away; one long call over a whole 12 MP image could instead get stuck in a
 * slower tier (repeatedly deoptimizing an on-stack-replaced inner loop, or
 * running to completion in baseline code while its optimized version was being
 * prepared), which made some calls 3-10x slower.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;
  var LR = 0.2126, LG = 0.7152, LB = 0.0722;

  // Tuning constants (log-luminance units unless noted).
  //  toe:    offset in ln(Y + toe); keeps deep-shadow noise from reading as contrast
  //  eps:    guided-filter edge threshold (variance); larger = fewer edges preserved
  //          (negative clarity keeps more shapes: epsNeg)
  //  gain:   log-contrast multiplier at +100 % (gainNeg at -100 %); positive clarity
  //          is also faded out where the filter detects an edge, (1 - A)^2, which
  //          removes most of the halo next to strong edges while texture keeps its pop
  //  limit:  soft cap of the detail term (halo control)
  //  glow:   negative clarity lets brighter surroundings bleed into darker areas
  var CLARITY = { toe: 0.01, eps: 0.25, epsNeg: 0.06, gain: 2, gainNeg: 1, limit: 0.4, glow: 0.5 };
  var SKIN = { toe: 0.01, eps: 0.06 };
  //  minSigma:  smallest blur (proxy px) used on a preview proxy
  //  matchFreq: proxy frequency (rad/px) at which the proxy's sharpening response
  //             is matched to the full-resolution render
  //  knee/floor: sqrt-luminance ratios; below the knee darkening rolls off smoothly
  //             toward the floor instead of clipping to black (floor 0.3 = -3.5 stops)
  //  ceil:      cap of the sqrt-luminance gain (bright specks on black)
  var SHARPEN = { minSigma: 0.3, matchFreq: 0.75 * Math.PI, knee: 0.6, floor: 0.3, ceil: 4 };

  function signed(v, dec) { return (v > 0 ? '+' : '') + v.toFixed(dec); }
  function pct(v) { return Math.round(v * 100) + '%'; }
  function unitOf(ctx, w, h) { return ctx && ctx.unit > 0 ? ctx.unit : 0.5 * Math.sqrt(w * w + h * h); }

  // ---------------------------------------------------------------------------
  // Small Gaussian blurs (pixel-area integrated kernels, row-wise passes).
  // ---------------------------------------------------------------------------

  /** erf, Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7). */
  function erf(x) {
    var s = x < 0 ? -1 : 1;
    x = x < 0 ? -x : x;
    var t = 1 / (1 + 0.3275911 * x);
    var y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return s * y;
  }

  /**
   * Half kernel (k[0] = center, k[j] = weight at +-j) of a Gaussian integrated
   * over each pixel's area. Unlike a point-sampled kernel it stays meaningful
   * for sub-pixel sigmas (it fades smoothly to the identity).
   */
  function gaussKernel(sigma) {
    sigma = Math.max(1e-3, sigma);
    var rad = Math.max(1, Math.ceil(3 * sigma + 0.5)), k = new Float32Array(rad + 1), sum = 0, i;
    var inv = 1 / (Math.SQRT2 * sigma);
    for (i = 0; i <= rad; i++) {
      k[i] = 0.5 * (erf((i + 0.5) * inv) - erf((i - 0.5) * inv));
      sum += i ? 2 * k[i] : k[i];
    }
    for (i = 0; i <= rad; i++) k[i] /= sum;
    return k;
  }

  /** High-pass response 1 - K(omega) of a symmetric half kernel at frequency omega (rad/px). */
  function highPass(k, omega) {
    var g = k[0];
    for (var j = 1; j < k.length; j++) g += 2 * k[j] * Math.cos(j * omega);
    return 1 - g;
  }

  // Blur building blocks. Each hot function is a single flat loop (see the
  // performance note at the top); the loops over rows and kernel taps live in
  // blurInto, where they only make a few thousand calls.
  function scaleSpan(src, so, dst, o, n, k0) {           // dst[o + i] = src[so + i] * k0
    for (var i = 0; i < n; i++) dst[o + i] = src[so + i] * k0;
  }
  function addPair(a, ao, b, bo, dst, o, n, kj) {         // dst[o + i] += (a[ao + i] + b[bo + i]) * kj
    for (var i = 0; i < n; i++) dst[o + i] += (a[ao + i] + b[bo + i]) * kj;
  }
  function addShifted(src, so, dst, o, n, sh, kj) {       // dst[o + i] += (src[so + i - sh] + src[so + i + sh]) * kj
    for (var i = 0, l = so - sh, r = so + sh; i < n; i++) dst[o + i] += (src[l + i] + src[r + i]) * kj;
  }
  // Clamped taps for the first / last columns of a row (at most rad columns each).
  function edgeColumns(src, so, dst, o, w, ch, k, x0, x1) {
    var rad = k.length - 1, last = w - 1;
    for (var x = x0; x < x1; x++) {
      for (var c = 0; c < ch; c++) {
        var acc = src[so + x * ch + c] * k[0];
        for (var j = 1; j <= rad; j++) {
          var xl = x - j, xr = x + j;
          acc += (src[so + (xl < 0 ? 0 : xl) * ch + c] + src[so + (xr > last ? last : xr) * ch + c]) * k[j];
        }
        dst[o + x * ch + c] = acc;
      }
    }
  }

  /**
   * Separable Gaussian of an interleaved Float32 buffer: writes dst (may equal
   * src). Needs no full-size scratch buffer: the vertical pass runs in place on
   * dst, keeping copies of the last rad + 1 input rows in a small ring (the
   * same ring holds the row being blurred during an in-place horizontal pass).
   */
  function blurInto(src, dst, w, h, ch, sigma) {
    if (!(sigma > 0.05) || !w || !h) { if (dst !== src) dst.set(src); return dst; }
    if (sigma > 6) { if (dst !== src) dst.set(src); return LS.blur.gaussianInPlace(dst, w, h, ch, sigma); }
    var k = gaussKernel(sigma), rad = k.length - 1, rowLen = w * ch, R = rad + 1, y, j;
    var lo = rad < w ? rad : w, hi = w - rad > lo ? w - rad : lo, mid = (hi - lo) * ch;
    var ring = new Float32Array(R * rowLen);
    for (y = 0; y < h; y++) {                                // horizontal: src -> dst
      var base = y * rowLen, s = src, sb = base;
      if (dst === src) { ring.set(src.subarray(base, base + rowLen)); s = ring; sb = 0; }
      scaleSpan(s, sb, dst, base, rowLen, k[0]);
      for (j = 1; j <= rad; j++) addShifted(s, sb + lo * ch, dst, base + lo * ch, mid, j * ch, k[j]);
      edgeColumns(s, sb, dst, base, w, ch, k, 0, lo);
      edgeColumns(s, sb, dst, base, w, ch, k, hi, w);
    }
    for (y = 0; y < h; y++) {                                // vertical, in place on dst
      var o = y * rowLen, slot = (y % R) * rowLen;
      ring.set(dst.subarray(o, o + rowLen), slot);           // rows below still need this input row
      scaleSpan(ring, slot, dst, o, rowLen, k[0]);
      for (j = 1; j <= rad; j++) {
        var yu = y - j < 0 ? 0 : y - j, yd = y + j < h ? y + j : h - 1;   // rows above: ring; below: untouched dst
        if (yd > y) addPair(ring, (yu % R) * rowLen, dst, yd * rowLen, dst, o, rowLen, k[j]);
        else addPair(ring, (yu % R) * rowLen, ring, slot, dst, o, rowLen, k[j]);
      }
    }
    return dst;
  }

  // ---------------------------------------------------------------------------
  // Fast guided filter on log luminance (shared by clarity and skinSmooth).
  // ---------------------------------------------------------------------------

  // A full-resolution grid (s = 1) costs a skin-key evaluation and ~20 bytes per
  // pixel; images with more pixels than this use at least 2 x 2 blocks instead.
  var MAX_FULLRES_GRID = 1 << 22;

  /**
   * Block grid: s is a power of two chosen so sigma / s lands in [1.25, 2.5) px
   * (sigma / s >= ~0.7 when a big image is kept off the full-resolution grid).
   */
  function gridFor(sigma, w, h) {
    var s = 1, shift = 0;
    while (sigma >= 2.5 * s && w >= 16 * s && h >= 16 * s) { s *= 2; shift++; }
    if (s === 1 && w * h > MAX_FULLRES_GRID && w >= 32 && h >= 32) { s = 2; shift = 1; }
    return { s: s, shift: shift, lw: Math.ceil(w / s), lh: Math.ceil(h / s), sigma: sigma / s };
  }

  function opaqueSpan(al, i, e) {
    for (; i < e; i++) if (!(al[i] >= 0.99999)) return false;   // (resampling leaves 0.99999994s)
    return true;
  }
  /**
   * The alpha plane when the image has (partly) transparent pixels, else null.
   * Transparent pixels then get no weight in the neighbourhood statistics.
   */
  function transparency(img) {
    var al = img.alpha, w = img.width, h = img.height;
    if (!al) return null;
    for (var y = 0; y < h; y++) if (!opaqueSpan(al, y * w, (y + 1) * w)) return al;
    return null;
  }
  // P = a * src and A = a (alpha clamped to [0, 1]; P may be src).
  function premulSpan(src, al, P, A, i, e) {
    for (; i < e; i++) {
      var a = al[i];
      a = a > 0 ? (a < 1 ? a : 1) : 0;
      A[i] = a; P[i] = a * src[i];
    }
  }
  // P = P / A where something visible contributed, else the fallback F.
  function unpremulSpan(P, A, F, i, e) {
    for (; i < e; i++) { var a = A[i]; P[i] = a > 1e-6 ? P[i] / a : F[i]; }
  }

  function logLumaSpan(rgb, out, i, e, toe) {
    for (var o = i * 3; i < e; i++, o += 3) {
      var y = LR * rgb[o] + LG * rgb[o + 1] + LB * rgb[o + 2];
      out[i] = Math.log((y > 0 ? y : 0) + toe);
    }
  }
  /** Plane of ln(Y + toe) (NaN / negative luminance treated as 0). */
  function logLuma(rgb, w, h, toe) {
    var out = new Float32Array(w * h);
    for (var y = 0; y < h; y++) logLumaSpan(rgb, out, y * w, (y + 1) * w, toe);
    return out;
  }
  // Pixels with nothing visible around them get back their own log luminance.
  function unpremulLogSpan(L, A, rgb, toe, i, e) {
    for (; i < e; i++) {
      var a = A[i];
      if (a > 1e-6) { L[i] /= a; continue; }
      var o = 3 * i, y = LR * rgb[o] + LG * rgb[o + 1] + LB * rgb[o + 2];
      L[i] = Math.log((y > 0 ? y : 0) + toe);
    }
  }

  function smoothRowH(P, i, w, a, c) {
    var prev = P[i], cur, end = i + w - 1;
    for (; i < end; i++) { cur = P[i]; P[i] = a * (prev + P[i + 1]) + c * cur; prev = cur; }
    P[i] = a * prev + (1 - a) * P[i];
  }
  function smoothRowV(P, row, dn, up, w, a, c) {
    for (var x = 0; x < w; x++) {
      var cur = P[row + x];
      P[row + x] = a * (up[x] + P[dn + x]) + c * cur;
      up[x] = cur;
    }
  }
  /** In-place separable 3-tap smoothing [a, 1 - 2a, a] (a = 0.25: 3x3 binomial), clamp-to-edge. */
  function smooth3(P, w, h, a) {
    if (!(a > 0)) return P;
    var c = 1 - 2 * a, y;
    if (w > 1) for (y = 0; y < h; y++) smoothRowH(P, y * w, w, a, c);
    if (h > 1) {
      var up = new Float32Array(P.subarray(0, w));
      for (y = 0; y < h; y++) smoothRowV(P, y * w, y < h - 1 ? (y + 1) * w : y * w, up, w, a, c);
    }
    return P;
  }

  /**
   * Weight of the pixel-scale pre-smoothing: a 3x3 binomial at source
   * resolution, fading out on preview proxies (whose pixels already average
   * the noise), so proxy and full render keep the same visible detail.
   */
  function presmoothWeight(ctx) {
    var sc = ctx && ctx.scale > 0 ? Math.min(1, ctx.scale) : 1;
    return 0.25 * sc * sc;
  }
  /** smooth3 of the log-luminance plane, alpha weighted when al is given (in place). */
  function presmooth(L, al, rgb, w, h, toe, a) {
    if (!(a > 0)) return L;
    if (!al) return smooth3(L, w, h, a);
    var A = new Float32Array(w * h), y;
    for (y = 0; y < h; y++) premulSpan(L, al, L, A, y * w, (y + 1) * w);
    smooth3(L, w, h, a); smooth3(A, w, h, a);
    for (y = 0; y < h; y++) unpremulLogSpan(L, A, rgb, toe, y * w, (y + 1) * w);
    return L;
  }

  // Moment sums per grid cell: [a L, a L^2, a] at stride 3 (a = 1: the third
  // channel is set by blockMoments; counting it here would double the cost), or
  // at stride 4 with a = alpha (the 4th channel is filled in later by coeffSpan).
  function momentsRow(L, acc, i, w, off, sh) {
    for (var x = 0; x < w; x++, i++) {
      var v = L[i], o = off + (x >> sh) * 3;
      acc[o] += v; acc[o + 1] += v * v;
    }
  }
  function momentsRowA(L, al, acc, i, w, off, sh) {
    for (var x = 0; x < w; x++, i++) {
      var v = L[i], a = al[i], o = off + (x >> sh) * 4;
      a = a > 0 ? (a < 1 ? a : 1) : 0;
      acc[o] += a * v; acc[o + 1] += a * v * v; acc[o + 2] += a;
    }
  }
  // Full-resolution grid (s = 1): the moments are the pixels themselves.
  function momentsPix(L, out, i, e) {
    for (var o = i * 3; i < e; i++, o += 3) { var v = L[i]; out[o] = v; out[o + 1] = v * v; out[o + 2] = 1; }
  }
  function momentsPixA(L, al, out, i, e) {
    for (var o = i * 4; i < e; i++, o += 4) {
      var v = L[i], a = al[i];
      a = a > 0 ? (a < 1 ? a : 1) : 0;
      out[o] = a * v; out[o + 1] = a * v * v; out[o + 2] = a;
    }
  }
  // Sums -> means for one grid row (cells are s x s except at the right / bottom edge).
  function normalizeRow(acc, out, ly, g, w, h, ch) {
    var s = g.s, lw = g.lw, bh = Math.min(s, h - ly * s), q = ly * lw * ch;
    for (var lx = 0; lx < lw; lx++, q += ch) {
      var inv = 1 / (bh * Math.min(s, w - lx * s));
      for (var c = 0; c < ch; c++) out[q + c] = acc[q + c] * inv;
    }
  }
  /**
   * Block means of a L, a L^2 and a on grid g (lw x lh; stride 3, or 4 with
   * alpha al, where a is the pixel's alpha instead of 1).
   */
  function blockMoments(L, al, w, h, g) {
    var sh = g.shift, lw = g.lw, lh = g.lh, ch = al ? 4 : 3, out = new Float32Array(lw * lh * ch), y;
    if (g.s === 1) {
      for (y = 0; y < h; y++) { if (al) momentsPixA(L, al, out, y * w, (y + 1) * w); else momentsPix(L, out, y * w, (y + 1) * w); }
      return out;
    }
    var acc = new Float64Array(lw * lh * ch);
    for (y = 0; y < h; y++) {
      if (al) momentsRowA(L, al, acc, y * w, w, (y >> sh) * lw * 4, sh);
      else momentsRow(L, acc, y * w, w, (y >> sh) * lw * 3, sh);
    }
    for (y = 0; y < lh; y++) normalizeRow(acc, out, y, g, w, h, ch);
    if (!al) for (var q = 2; q < out.length; q += 3) out[q] = 1;
    return out;
  }

  /**
   * Self-guided filter coefficients on the block grid, smoothed, in place: [A, B,
   * E] per cell; the filtered value at a full-res pixel is A * L + B. E is
   * `extra` (smoothed the same way) or, when null, the Gaussian mean of L. With
   * alpha (stride 4) the means only count visible pixels, and each window's
   * coefficients are averaged with its visible weight, so empty windows (whose
   * statistics are undefined) never reach a visible pixel.
   */
  function guidedCoeffs(mom, g, eps, extra, alpha) {
    var lw = g.lw, lh = g.lh, ch = alpha ? 4 : 3, y;
    blurInto(mom, mom, lw, lh, ch, g.sigma);
    for (y = 0; y < lh; y++) coeffSpan(mom, ch, extra, y * lw, (y + 1) * lw, eps);
    blurInto(mom, mom, lw, lh, ch, g.sigma);
    if (alpha) for (y = 0; y < lh; y++) unweightSpan(mom, y * lw, (y + 1) * lw);
    return mom;
  }
  function coeffSpan(co, ch, extra, i, e, eps) {
    for (var q = i * ch; i < e; i++, q += ch) {
      var s0 = co[q + 2], m = 0, v = 0;
      if (s0 > 1e-9) { m = co[q] / s0; v = co[q + 1] / s0 - m * m; if (!(v > 0)) v = 0; } else s0 = 0;
      var a = v / (v + eps), b = m - a * m, E = extra ? extra[i] : m;
      if (ch === 3) { co[q] = a; co[q + 1] = b; co[q + 2] = E; }
      else { co[q] = s0 * a; co[q + 1] = s0 * b; co[q + 2] = s0 * E; co[q + 3] = s0; }
    }
  }
  function unweightSpan(co, i, e) {
    for (var q = i * 4; i < e; i++, q += 4) {
      var s = co[q + 3];
      if (s > 1e-9) { s = 1 / s; co[q] *= s; co[q + 1] *= s; co[q + 2] *= s; }
      else { co[q] = 1; co[q + 1] = 0; co[q + 2] = 0; }      // nothing visible nearby: pass through
    }
  }

  /** Bilinear lookup tables mapping full-res columns to grid cells (offsets pre-multiplied by stride). */
  function axisTable(n, ln, s, stride) {
    var i0 = new Int32Array(n), i1 = new Int32Array(n), t = new Float32Array(n), inv = 1 / s;
    for (var x = 0; x < n; x++) {
      var f = (x + 0.5) * inv - 0.5, ix = Math.floor(f), a = ix, b = ix + 1;
      a = a < 0 ? 0 : (a > ln - 1 ? ln - 1 : a);
      b = b < 0 ? 0 : (b > ln - 1 ? ln - 1 : b);
      i0[x] = a * stride; i1[x] = b * stride; t[x] = f - ix;
    }
    return { i0: i0, i1: i1, t: t };
  }

  /** Row setup for the bilinear lookup: [offset of grid row 0, of grid row 1, ty]. */
  function rowTable(y, lh, lw, s, stride, out) {
    var f = (y + 0.5) / s - 0.5, iy = Math.floor(f), a = iy, b = iy + 1;
    a = a < 0 ? 0 : (a > lh - 1 ? lh - 1 : a);
    b = b < 0 ? 0 : (b > lh - 1 ? lh - 1 : b);
    out[0] = a * lw * stride; out[1] = b * lw * stride; out[2] = f - iy;
    return out;
  }

  /**
   * Midtone weight as a function of local log luminance (table). midtones = 0
   * gives 1 everywhere; 1 fades the effect out toward black and white.
   */
  function toneTable(midtones, toe) {
    var N = 1024, lo = Math.log(toe), hi = Math.log(16 + toe), t = new Float32Array(N + 1);
    for (var i = 0; i <= N; i++) {
      var d = C.toDisplay(Math.exp(lo + (hi - lo) * i / N) - toe);
      var bell = U.smoothstep(0, 0.35, d) * (1 - U.smoothstep(0.65, 1.05, d));
      t[i] = 1 + (bell - 1) * midtones;
    }
    return { t: t, lo: lo, k: N / (hi - lo), n: N };
  }

  // ---------------------------------------------------------------------------
  // q: { TT, tlo, tk, tn, m, glow, invL2 } (see clarity.spatial)
  function clarityRow(rgb, L, co, X0, X1, XT, i, w, r0, r1, ty, q) {
    var TT = q.TT, tlo = q.tlo, tk = q.tk, tn = q.tn, m = q.m, glow = q.glow, invL2 = q.invL2;
    for (var x = 0, o = i * 3; x < w; x++, i++, o += 3) {
      var a = r0 + X0[x], b = r0 + X1[x], c = r1 + X0[x], d = r1 + X1[x], tx = XT[x], t0, t1;
      t0 = co[a] + (co[b] - co[a]) * tx; t1 = co[c] + (co[d] - co[c]) * tx;
      var A = t0 + (t1 - t0) * ty;
      t0 = co[a + 1] + (co[b + 1] - co[a + 1]) * tx; t1 = co[c + 1] + (co[d + 1] - co[c + 1]) * tx;
      var B = t0 + (t1 - t0) * ty;
      var l = L[i], base = A * l + B;
      var ti = (base - tlo) * tk;
      ti = ti < 0 ? 0 : (ti > tn ? tn : ti);
      var D = l - base;
      var lr = m * D / Math.sqrt(1 + D * D * invL2);        // soft-limited detail
      if (glow > 0) {
        t0 = co[a + 2] + (co[b + 2] - co[a + 2]) * tx; t1 = co[c + 2] + (co[d + 2] - co[c + 2]) * tx;
        var G = t0 + (t1 - t0) * ty - base;                   // surrounding mean minus the local base
        if (G > 0) {                                          // negative clarity: brighter surroundings
          lr += glow * G / Math.sqrt(1 + G * G * invL2);      // bleed into darker areas across edges
        }
      } else {
        lr *= (1 - A) * (1 - A);                              // fade out next to strong edges (halos)
      }
      var r = Math.exp(TT[(ti + 0.5) | 0] * lr);
      rgb[o] *= r; rgb[o + 1] *= r; rgb[o + 2] *= r;
    }
  }

  LS.registerTool({
    type: 'clarity',
    name: 'Clarity',
    group: 'Finishing',
    icon: 'clarity',
    stages: ['subject', 'post'],
    defaultStage: 'subject',
    description: 'Local contrast that makes texture and midtones pop without shifting color; negative values soften with a gentle glow.',
    params: [
      { key: 'amount', label: 'Clarity', type: 'number', min: -1, max: 1, step: 0.01, default: 0.3, display: 'percent',
        hint: 'Positive adds punch to texture and shape; negative smooths it into a soft glow.' },
      { key: 'radius', label: 'Radius', type: 'number', min: 0.002, max: 0.1, step: 0.001, default: 0.02, display: 'percent',
        hint: 'Size of the detail that is enhanced, relative to the image (half-diagonal). Small = fine texture, large = broad shapes.' },
      { key: 'midtones', label: 'Midtone Focus', type: 'number', min: 0, max: 1, step: 0.01, default: 0.7, display: 'percent',
        hint: 'Concentrates the effect on the midtones so deep shadows and bright highlights are protected.' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) { return signed(Math.round(p.amount * 100), 0) + '%'; },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height, n = w * h, rgb = img.rgb;
      if (!n || !p.amount) return;
      var K = CLARITY, toe = K.toe, pos = p.amount > 0, al = transparency(img);
      var g = gridFor(p.radius * unitOf(ctx, w, h), w, h);
      // The gain field is computed from a pixel-scale smoothed luminance, so it is
      // smooth itself: structure is boosted, single-pixel noise is not.
      var L = presmooth(logLuma(rgb, w, h, toe), al, rgb, w, h, toe, presmoothWeight(ctx));
      var co = guidedCoeffs(blockMoments(L, al, w, h, g), g, pos ? K.eps : K.epsNeg, null, !!al);
      var tw = toneTable(p.midtones, toe);
      var q = {
        TT: tw.t, tlo: tw.lo, tk: tw.k, tn: tw.n,
        m: p.amount * (pos ? K.gain : K.gainNeg),
        glow: pos ? 0 : -p.amount * K.glow,
        invL2: 1 / (K.limit * K.limit)
      };
      var stride = al ? 4 : 3, ax = axisTable(w, g.lw, g.s, stride), row = [0, 0, 0];
      for (var y = 0; y < h; y++) {
        rowTable(y, g.lh, g.lw, g.s, stride, row);
        clarityRow(rgb, L, co, ax.i0, ax.i1, ax.t, y * w, w, row[0], row[1], row[2], q);
      }
    }
  });

  // ---------------------------------------------------------------------------
  function rgbBlockRow(rgb, acc, p, w, off, sh) {           // sums of r, g, b per cell
    for (var x = 0; x < w; x++, p += 3) {
      var o = off + (x >> sh) * 3;
      acc[o] += rgb[p]; acc[o + 1] += rgb[p + 1]; acc[o + 2] += rgb[p + 2];
    }
  }
  function rgbBlockRowA(rgb, al, acc, i, w, off, sh) {      // sums of a r, a g, a b, a per cell
    for (var x = 0, p = i * 3; x < w; x++, i++, p += 3) {
      var a = al[i], o = off + (x >> sh) * 4;
      a = a > 0 ? (a < 1 ? a : 1) : 0;
      acc[o] += a * rgb[p]; acc[o + 1] += a * rgb[p + 1]; acc[o + 2] += a * rgb[p + 2]; acc[o + 3] += a;
    }
  }
  function skinSpan(src, out, i, e, range) {                // colours at stride 3
    var skin = LS.masks.skinWeight;
    for (var q = i * 3; i < e; i++, q += 3) out[i] = skin(src[q], src[q + 1], src[q + 2], range);
  }
  function skinSpanA(src, out, i, e, range) {               // alpha-weighted sums at stride 4
    var skin = LS.masks.skinWeight;
    for (var q = i * 4; i < e; i++, q += 4) {
      var a = src[q + 3];
      out[i] = a > 1e-9 ? skin(src[q] / a, src[q + 1] / a, src[q + 2] / a, range) : 0;
    }
  }
  function skinPixA(rgb, al, out, i, e, range) {            // full-res grid with alpha
    var skin = LS.masks.skinWeight;
    for (var q = i * 3; i < e; i++, q += 3) out[i] = al[i] > 0 ? skin(rgb[q], rgb[q + 1], rgb[q + 2], range) : 0;
  }
  /** Skin likelihood per grid cell from block-mean colors (lw x lh); with alpha, of the visible pixels. */
  function skinGrid(rgb, al, w, h, g, range) {
    var lw = g.lw, lh = g.lh, n = lw * lh, out = new Float32Array(n), sh = g.shift, src, y;
    if (g.s === 1) {
      for (y = 0; y < h; y++) {
        if (al) skinPixA(rgb, al, out, y * w, (y + 1) * w, range); else skinSpan(rgb, out, y * w, (y + 1) * w, range);
      }
      return out;
    }
    if (al) {                          // block sums (float32 is ample for a color key)
      src = new Float32Array(n * 4);
      for (y = 0; y < h; y++) rgbBlockRowA(rgb, al, src, y * w, w, (y >> sh) * lw * 4, sh);
      for (y = 0; y < lh; y++) skinSpanA(src, out, y * lw, (y + 1) * lw, range);
      return out;
    }
    src = new Float32Array(n * 3);     // block sums -> means, in place
    for (y = 0; y < h; y++) rgbBlockRow(rgb, src, y * w * 3, w, (y >> sh) * lw * 3, sh);
    for (y = 0; y < lh; y++) normalizeRow(src, src, y, g, w, h, 3);
    for (y = 0; y < lh; y++) skinSpan(src, out, y * lw, (y + 1) * lw, range);
    return out;
  }

  function skinRow(rgb, L, co, X0, X1, XT, i, w, r0, r1, ty, amt) {
    for (var x = 0, o = i * 3; x < w; x++, i++, o += 3) {
      var a = r0 + X0[x], b = r0 + X1[x], c = r1 + X0[x], d = r1 + X1[x], tx = XT[x], t0, t1;
      t0 = co[a + 2] + (co[b + 2] - co[a + 2]) * tx; t1 = co[c + 2] + (co[d + 2] - co[c + 2]) * tx;
      var k = amt * (t0 + (t1 - t0) * ty);                  // amount x skin mask
      if (!(k > 1e-4)) continue;
      t0 = co[a] + (co[b] - co[a]) * tx; t1 = co[c] + (co[d] - co[c]) * tx;
      var A = t0 + (t1 - t0) * ty;
      t0 = co[a + 1] + (co[b + 1] - co[a + 1]) * tx; t1 = co[c + 1] + (co[d + 1] - co[c + 1]) * tx;
      var l = L[i];
      var r = Math.exp(k * (A * l + t0 + (t1 - t0) * ty - l)); // toward the edge-preserving base
      rgb[o] *= r; rgb[o + 1] *= r; rgb[o + 2] *= r;
    }
  }

  LS.registerTool({
    type: 'skinSmooth',
    name: 'Skin Smoothing',
    group: 'Finishing',
    icon: 'skin',
    stages: ['subject'],
    defaultStage: 'subject',
    description: 'Softens skin texture and blemishes with an edge-preserving filter, leaving eyes, hair and everything that is not skin sharp.',
    params: [
      { key: 'amount', label: 'Smoothing', type: 'number', min: 0, max: 1, step: 0.01, default: 0.5, display: 'percent',
        hint: 'How much skin texture is smoothed away. Around 30-60% keeps skin natural; 100% looks airbrushed.' },
      { key: 'detail', label: 'Texture Size', type: 'number', min: 0.001, max: 0.02, step: 0.0005, default: 0.004, display: 'percent',
        hint: 'Size of the texture that is smoothed (pores, blemishes), relative to the image. Raise it for close-ups.' },
      { key: 'range', label: 'Skin Range', type: 'number', min: 0.2, max: 2, step: 0.01, default: 1, unit: 'x',
        hint: 'Widens (> 1) or narrows (< 1) the range of hues treated as skin.' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) { return pct(p.amount); },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height, n = w * h, rgb = img.rgb;
      if (!n || !(p.amount > 0)) return;
      var K = SKIN, al = transparency(img);
      var g = gridFor(p.detail * unitOf(ctx, w, h), w, h);
      var L = logLuma(rgb, w, h, K.toe);
      var co = guidedCoeffs(blockMoments(L, al, w, h, g), g, K.eps, skinGrid(rgb, al, w, h, g, p.range), !!al);
      var stride = al ? 4 : 3, ax = axisTable(w, g.lw, g.s, stride), row = [0, 0, 0];
      for (var y = 0; y < h; y++) {
        rowTable(y, g.lh, g.lw, g.s, stride, row);
        skinRow(rgb, L, co, ax.i0, ax.i1, ax.t, y * w, w, row[0], row[1], row[2], p.amount);
      }
    }
  });

  // ---------------------------------------------------------------------------
  function sqrtLumaSpan(rgb, out, i, e) {
    for (var o = i * 3; i < e; i++, o += 3) {
      var y = LR * rgb[o] + LG * rgb[o + 1] + LB * rgb[o + 2];
      out[i] = y > 0 ? Math.sqrt(y) : 0;
    }
  }

  // ts converts proxy detail to the full-resolution detail it stands for (so the
  // threshold judges the same edges at any scale); amt already includes 1 / ts.
  // q: { amt, ts, thr2, knee, floor, ceil } (see sharpen.spatial)
  function sharpenSpan(rgb, S, Bl, i, e, q) {
    var amt = q.amt, ts = q.ts, thr2 = q.thr2, knee = q.knee, fl = q.floor, ceil = q.ceil;
    var span = knee - fl, invSpan = 1 / span;
    for (var o = i * 3; i < e; i++, o += 3) {
      var l = S[i];
      if (!(l > 0)) continue;
      var dd = (l - Bl[i]) * ts;
      if (thr2 > 0) dd = dd * dd * dd / (dd * dd + thr2);    // soft threshold: small detail (noise) left alone
      var g = 1 + amt * dd / l;                              // new / old sqrt-luminance
      if (g < knee) g = fl + span * Math.exp((g - knee) * invSpan); // C1 roll-off toward the floor: never black
      else if (g > ceil) g = ceil;
      var r = g * g;
      rgb[o] *= r; rgb[o + 1] *= r; rgb[o + 2] *= r;
    }
  }

  LS.registerTool({
    type: 'sharpen',
    name: 'Sharpen',
    group: 'Finishing',
    icon: 'sharpen',
    stages: ['post'],
    defaultStage: 'post',
    description: 'Unsharp-mask sharpening of luminance with a noise threshold; radius is measured on the full-resolution image.',
    params: [
      { key: 'amount', label: 'Amount', type: 'number', min: 0, max: 2, step: 0.01, default: 0.5, display: 'percent',
        hint: 'Strength of the edge contrast that is added.' },
      { key: 'radius', label: 'Radius', type: 'number', min: 0.3, max: 3, step: 0.05, default: 1, unit: 'px',
        hint: 'Edge width in pixels of the full-resolution image. 0.5-1 for fine detail, 2-3 for a bolder, print-style bite.' },
      { key: 'threshold', label: 'Threshold', type: 'number', min: 0, max: 0.1, step: 0.001, default: 0.01, display: 'percent',
        hint: 'Leaves low-contrast detail such as noise, grain and skin alone; raise it to sharpen only real edges.' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) {
      var r = p.radius;                                      // 1.0, 2.5, 0.35 (the step is 0.05)
      return pct(p.amount) + ' · ' + (Math.abs(r * 10 - Math.round(r * 10)) < 1e-6 ? r.toFixed(1) : r.toFixed(2)) + ' px';
    },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height, n = w * h, rgb = img.rgb;
      if (!n || !(p.amount > 0)) return;
      var K = SHARPEN;
      // Radius is in source pixels, so on a proxy it shrinks with ctx.scale. A
      // sub-pixel proxy kernel responds differently from the full-res one, so the
      // amount is rescaled to match the full render's response at a mid-high proxy
      // frequency, and the threshold is applied to the equivalent full-res detail
      // (ratio of the kernels' step responses).
      var scale = ctx && ctx.scale > 0 ? ctx.scale : 1;
      var sigma = p.radius * scale, gain = 1, ts = 1;
      if (scale < 0.999) {
        sigma = Math.max(sigma, K.minSigma);
        var kp = gaussKernel(sigma), kf = gaussKernel(p.radius);
        gain = highPass(kf, K.matchFreq * scale) / highPass(kp, K.matchFreq);
        ts = (1 - kf[0]) / (1 - kp[0]);
      }
      var S = new Float32Array(n), Bl = new Float32Array(n), al = transparency(img), y;
      for (y = 0; y < h; y++) sqrtLumaSpan(rgb, S, y * w, (y + 1) * w);
      if (al) {                        // alpha-weighted blur: hidden colours do not create edges
        var A = new Float32Array(n);
        for (y = 0; y < h; y++) premulSpan(S, al, Bl, A, y * w, (y + 1) * w);
        blurInto(Bl, Bl, w, h, 1, sigma); blurInto(A, A, w, h, 1, sigma);
        for (y = 0; y < h; y++) unpremulSpan(Bl, A, S, y * w, (y + 1) * w);
        A = null;
      } else blurInto(S, Bl, w, h, 1, sigma);
      var q ={ amt: p.amount * gain / ts, ts: ts, thr2: p.threshold * p.threshold, knee: K.knee, floor: K.floor, ceil: K.ceil };
      for (y = 0; y < h; y++) sharpenSpan(rgb, S, Bl, y * w, (y + 1) * w, q);
    }
  });

  // ---------------------------------------------------------------------------
  /** Length of the overlap of [a0, a1) and [b0, b1). */
  function overlap(a0, a1, b0, b1) {
    var lo = a0 > b0 ? a0 : b0, hi = a1 < b1 ? a1 : b1;
    return hi > lo ? hi - lo : 0;
  }

  function encodeD(v) { return v <= 1 ? C.encode01(v) : C.toDisplay(v); }

  /**
   * Bar over pixels [i, end). The bar is composited with opacity `op` like a
   * Photoshop layer (display-space "over", straight alpha); `cov` < 1 marks
   * pixels only partly inside the bar (proxy edges), which are area-averaged
   * in linear light, exactly as downscaling the full render would.
   */
  function barSpan(rgb, al, i, end, cov, op, lin, disp) {
    var o, full = cov >= 1;
    if (full && op >= 1) {
      for (o = i * 3; i < end; i++, o += 3) {
        rgb[o] = lin[0]; rgb[o + 1] = lin[1]; rgb[o + 2] = lin[2];
        if (al) al[i] = 1;
      }
      return;
    }
    for (o = i * 3; i < end; i++, o += 3) {
      var a = al ? al[i] : 1, r = lin[0], g = lin[1], b = lin[2], ab = 1;
      if (op < 1) {
        ab = op + a * (1 - op);
        var wb = ab > 0 ? op / ab : 1, wi = 1 - wb;
        r = C.toLinear(encodeD(rgb[o]) * wi + disp[0] * wb);
        g = C.toLinear(encodeD(rgb[o + 1]) * wi + disp[1] * wb);
        b = C.toLinear(encodeD(rgb[o + 2]) * wi + disp[2] * wb);
      }
      if (full) {
        rgb[o] = r; rgb[o + 1] = g; rgb[o + 2] = b;
        if (al) al[i] = ab;
        continue;
      }
      var pc = cov * ab, pi = (1 - cov) * a, ao = pc + pi, inv = ao > 0 ? 1 / ao : 0;
      rgb[o] = (pc * r + pi * rgb[o]) * inv;
      rgb[o + 1] = (pc * g + pi * rgb[o + 1]) * inv;
      rgb[o + 2] = (pc * b + pi * rgb[o + 2]) * inv;
      if (al) al[i] = ao;
    }
  }

  function pillarRow(rgb, al, i, w, cov, op, lin, disp) {
    for (var x = 0; x < w; x++) if (cov[x] > 0) barSpan(rgb, al, i + x, i + x + 1, cov[x], op, lin, disp);
  }

  LS.registerTool({
    type: 'letterbox',
    name: 'Letterbox',
    group: 'Finishing',
    icon: 'letterbox',
    stages: ['post'],
    defaultStage: 'post',
    description: 'Cinema bars that crop the frame to a widescreen aspect ratio (or pillarbox bars when the frame is wider).',
    params: [
      { key: 'aspect', label: 'Aspect Ratio', type: 'choice', default: '2.39', options: [
        { value: '2.76', label: '2.76:1 Ultra wide' },
        { value: '2.39', label: '2.39:1 Scope' },
        { value: '2.35', label: '2.35:1 Classic scope' },
        { value: '2.0', label: '2.00:1' },
        { value: '1.85', label: '1.85:1 Flat' },
        { value: '1.78', label: '1.78:1 (16:9)' },
        { value: 'custom', label: 'Custom' }
      ], hint: 'Shape of the picture left between the bars (width : height).' },
      { key: 'custom', label: 'Custom Ratio', type: 'number', min: 1, max: 4, step: 0.01, default: 2.39, unit: 'x',
        hint: 'Frame width divided by height, e.g. 2.39 for 2.39:1.', showIf: { key: 'aspect', equals: 'custom' } },
      { key: 'color', label: 'Bar Color', type: 'color', default: '#000000' },
      { key: 'opacity', label: 'Opacity', type: 'number', min: 0, max: 1, step: 0.01, default: 1, display: 'percent',
        hint: 'Below 100% the bars blend over the picture like a Photoshop layer.' },
      { key: 'offset', label: 'Offset', type: 'number', min: -0.5, max: 0.5, step: 0.01, default: 0, display: 'percent',
        hint: 'Slides the picture between the bars: + moves it up (right, for side bars); 50% puts it against the edge.' }
    ],
    isIdentity: function (p) { return p.opacity === 0; },
    summary: function (p) {
      var a = p.aspect === 'custom' ? p.custom : Number(p.aspect);
      return a.toFixed(2) + ':1' + (p.opacity < 1 ? ' · ' + pct(p.opacity) : '');
    },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height, rgb = img.rgb, al = img.alpha;
      var op = U.clamp01(U.finite(p.opacity, 1));
      if (!w || !h || op <= 0) return;
      var target = p.aspect === 'custom' ? U.finite(p.custom, 2.39) : parseFloat(p.aspect);
      if (!(target > 0)) target = 2.39;
      var off = U.clamp(U.finite(p.offset, 0), -0.5, 0.5);
      var lin = C.hexToLinear(p.color), disp = C.hexToRgb(p.color);
      // Bar edges are placed on whole pixels of the full-resolution source (crisp in
      // the final render) and mapped to this image, so a preview proxy shows exactly
      // where the final bars land (as fractional, anti-aliased coverage).
      var sw = ctx && ctx.sourceWidth > 0 ? ctx.sourceWidth : w, sh = ctx && ctx.sourceHeight > 0 ? ctx.sourceHeight : h;
      var aspect = sw / sh, x, y, k;
      if (Math.abs(aspect - target) <= 1e-9 * target) return;
      if (aspect < target) {                                   // letterbox: bars top and bottom
        var band = sw / target, top = (sh - band) * (0.5 - off), ky = h / sh;
        var bot = Math.round(top + band) * ky;
        top = Math.round(top) * ky;
        for (y = 0; y < h; y++) {
          k = overlap(y, y + 1, -1, top) + overlap(y, y + 1, bot, h + 1);
          if (k > 0) barSpan(rgb, al, y * w, (y + 1) * w, k, op, lin, disp);
        }
      } else {                                                 // pillarbox: bars left and right
        var bandW = sh * target, left = (sw - bandW) * (0.5 + off), kx = w / sw;
        var right = Math.round(left + bandW) * kx;
        left = Math.round(left) * kx;
        var cov = new Float32Array(w);
        for (x = 0; x < w; x++) cov[x] = overlap(x, x + 1, -1, left) + overlap(x, x + 1, right, w + 1);
        for (y = 0; y < h; y++) pillarRow(rgb, al, y * w, w, cov, op, lin, disp);
      }
    }
  });
})(globalThis.ChimeraFX);
