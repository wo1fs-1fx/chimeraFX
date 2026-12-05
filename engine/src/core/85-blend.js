/*
 * ChimeraFX engine — compositing stacked passes like Photoshop layers (LS.blend).
 *
 * A look's passes are composited bottom to top in DISPLAY space (sRGB-encoded values),
 * with Photoshop's layer formulas:
 *
 *   C0 = enc(O)                                  O = the original image (linear)
 *   Ck = b + a (B(b, t) - b)                     b = C(k-1), t = enc(pass k's output),
 *                                                a = the pass opacity, B = its blend mode
 *   composite = dec(Cn)
 *
 * SDR (Studio previews, browser export, Photoshop 8/16-bit): enc clamps to [0, 1] and so
 * does every Ck — what Photoshop does with 8/16-bit layers while "Blend RGB Colors Using
 * Gamma" is off (its default).
 * HDR (opts.hdr: Photoshop 32-bit): enc/dec follow the sRGB curve past 1 and values above 1
 * survive. Normal, multiply, luminosity and color have no upper clamp (ClipColor only lifts
 * negatives); screen, overlay and soft light carry the base's headroom: for b > 1 the
 * result is B(1, t) + (b - 1).
 *
 * Accumulators ("display buffers") hold n*3 values: Uint16Array (value / 65535) in SDR,
 * Float32Array in HDR. Pass contents are quantized the same way whether they come from a
 * Session slot (encodeImage) or straight from a rendered image (layer() encodes on the
 * fly), so cached and fresh renders are bit-identical.
 *
 * Blend formulas B(b, t) (b = below, t = the pass, display values):
 *   normal      t
 *   multiply    b t
 *   screen      b + t - b t
 *   overlay     b <= 1/2 ? 2 b t : 1 - 2 (1 - b)(1 - t)
 *   softLight   Photoshop's: t <= 1/2 ? 2 b t + b^2 (1 - 2 t) : 2 b (1 - t) + sqrt(b) (2 t - 1)
 *               (not the W3C/PDF formula the tint tool uses; they differ by up to ~17 code values)
 *   luminosity  SetLum(b, Lum(t))      color  SetLum(t, Lum(b))
 *               Lum = 0.30 R + 0.59 G + 0.11 B; SetLum/ClipColor as in the PDF compositing spec
 */
(function (LS) {
  'use strict';
  var C = LS.color, I = LS.image;
  var B = LS.blend = {};

  B.MODES = ['normal', 'multiply', 'screen', 'overlay', 'softLight', 'luminosity', 'color'];
  B.LABELS = { normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', softLight: 'Soft Light', luminosity: 'Luminosity', color: 'Color' };
  /** Lightness weights of the non-separable modes (luminosity, color). */
  B.LUM = [0.3, 0.59, 0.11];
  /** Full scale of SDR display buffers. */
  B.U16 = 65535;

  function sep(mode, b, t) {
    switch (mode) {
      case 'multiply': return b * t;
      case 'screen': return b + t - b * t;
      case 'overlay': return b <= 0.5 ? 2 * b * t : 1 - 2 * (1 - b) * (1 - t);
      case 'softLight': return t <= 0.5 ? 2 * b * t + b * b * (1 - 2 * t) : 2 * b * (1 - t) + Math.sqrt(b) * (2 * t - 1);
      default: return t; // normal
    }
  }
  function carriesHeadroom(mode) { return mode === 'screen' || mode === 'overlay' || mode === 'softLight'; }

  /** True for the per-channel modes (everything except luminosity and color). */
  B.isSeparable = function (mode) { return mode !== 'luminosity' && mode !== 'color'; };

  /**
   * B(b, t) of a separable mode on display values (b, t >= 0). With hdr, screen / overlay /
   * soft light carry the base's headroom above 1.
   */
  B.separable = function (mode, b, t, hdr) {
    if (hdr && b > 1 && carriesHeadroom(mode)) return sep(mode, 1, t) + (b - 1);
    return sep(mode, b, t);
  };

  function lum(r, g, b) { return 0.3 * r + 0.59 * g + 0.11 * b; }
  // ClipColor (PDF spec): keeps the lightness, pulls the channels into [0, 1]; HDR only lifts negatives.
  function clipColor(c, hdr) {
    var L = lum(c[0], c[1], c[2]);
    var n = Math.min(c[0], c[1], c[2]), x = Math.max(c[0], c[1], c[2]), k;
    if (n < 0) { k = L / (L - n); c[0] = L + (c[0] - L) * k; c[1] = L + (c[1] - L) * k; c[2] = L + (c[2] - L) * k; }
    if (!hdr && x > 1) { k = (1 - L) / (x - L); c[0] = L + (c[0] - L) * k; c[1] = L + (c[1] - L) * k; c[2] = L + (c[2] - L) * k; }
    return c;
  }

  /**
   * B(b, t) for any mode on one pixel: b3, t3 = display RGB; writes out3 (may alias b3).
   * Does not apply opacity.
   */
  B.pixel = function (mode, b3, t3, out3, hdr) {
    if (mode === 'luminosity' || mode === 'color') {
      var lumOf = mode === 'luminosity' ? t3 : b3, from = mode === 'luminosity' ? b3 : t3;
      var d = lum(lumOf[0], lumOf[1], lumOf[2]) - lum(from[0], from[1], from[2]);
      var r = from[0] + d, g = from[1] + d, bl = from[2] + d;
      out3[0] = r; out3[1] = g; out3[2] = bl;
      return clipColor(out3, hdr);
    }
    for (var c = 0; c < 3; c++) out3[c] = B.separable(mode, b3[c], t3[c], hdr);
    return out3;
  };

  /** Linear -> display: clamped to [0, 1] (SDR) or extended past 1 (hdr). Negative/NaN -> 0. */
  B.enc = function (x, hdr) { return hdr && x > 1 ? C.linearToSrgb(x) : C.encode01(x); };
  /** Display -> linear: inverse of enc (table based on [0, 1]). */
  B.dec = function (d, hdr) { return d > 1 ? (hdr ? C.srgbToLinear(d) : 1) : I.decode01(d); };

  // Uint16 display code -> linear, exact per code.
  var DECU = null;
  function decTableU16() {
    if (!DECU) {
      DECU = new Float32Array(65536);
      for (var i = 0; i < 65536; i++) DECU[i] = C.srgbToLinear(i / 65535);
    }
    return DECU;
  }

  /**
   * Display-encodes an image's RGB into a display buffer: SDR -> Uint16Array of
   * round(enc * 65535), hdr -> Float32Array. `out` is reused when its type and length fit.
   * start / end (pixel indices, optional) encode only that range (progressive renders).
   */
  B.encodeImage = function (img, out, hdr, start, end) {
    var rgb = img.rgb, n = rgb.length, i, v;
    var i0 = (start || 0) * 3, i1 = end === undefined ? n : end * 3;
    if (hdr) {
      if (!(out instanceof Float32Array) || out.length !== n) out = new Float32Array(n);
      for (i = i0; i < i1; i++) { v = rgb[i]; out[i] = v > 1 ? C.linearToSrgb(v) : C.encode01(v); }
    } else {
      if (!(out instanceof Uint16Array) || out.length !== n) out = new Uint16Array(n);
      for (i = i0; i < i1; i++) out[i] = Math.round(C.encode01(rgb[i]) * 65535);
    }
    return out;
  };

  /**
   * Decodes a display buffer (+ optional alpha plane) into a linear LS.Image of w x h.
   * Writes into `outImg` (its buffers are reused) when given. A Float32 buffer keeps values
   * above 1 only with hdr. start / end (pixel indices, optional) decode only that range.
   */
  B.decodeImage = function (acc, accA, w, h, hdr, outImg, start, end) {
    var n = w * h, i, d;
    var img = outImg || new LS.Image(w, h);
    if (img.width !== w || img.height !== h || img.rgb.length !== n * 3) throw new Error('decodeImage: output image has the wrong size');
    var p0 = start || 0, p1 = end === undefined ? n : end, i0 = p0 * 3, i1 = p1 * 3;
    var rgb = img.rgb;
    if (acc instanceof Uint16Array) {
      var T = decTableU16();
      for (i = i0; i < i1; i++) rgb[i] = T[acc[i]];
    } else {
      for (i = i0; i < i1; i++) { d = acc[i]; rgb[i] = d > 1 ? (hdr ? C.srgbToLinear(d) : 1) : I.decode01(d); }
    }
    if (accA) {
      if (!img.alpha || img.alpha.length !== n) img.alpha = new Float32Array(n);
      for (i = p0; i < p1; i++) img.alpha[i] = accA[i];
    } else img.alpha = null;
    return img;
  };

  var CHUNK = 2048;
  var TB = new Float64Array(CHUNK * 3), P_B = [0, 0, 0], P_T = [0, 0, 0], P_O = [0, 0, 0];

  /**
   * Composites one pass over the accumulator, for pixels [start, end):
   *   acc  = b + opacity (B(b, t) - b)          (SDR: clamped to [0, 1])
   *   accA = accA + opacity (topA - accA)       (only when both alpha planes exist)
   *  acc / accA: the composite so far (display buffer; Float32Array alpha or null)
   *  top:  the pass content — a display buffer of the same kind as acc (with topA), or a
   *        linear LS.Image, encoded on the fly with the same quantization (topA = its alpha)
   * Mutates acc / accA. Band-able: call with consecutive ranges for progressive renders.
   */
  B.layer = function (acc, accA, top, topA, mode, opacity, start, end, hdr) {
    var a = opacity > 0 ? (opacity < 1 ? opacity : 1) : 0;
    if (!(a > 0)) return;
    mode = B.MODES.indexOf(mode) >= 0 ? mode : 'normal';
    var sdr = acc instanceof Uint16Array;
    var isImg = top instanceof LS.Image, src = isImg ? top.rgb : top, srcU16 = top instanceof Uint16Array;
    if (isImg) topA = top.alpha;
    var nonSep = !B.isSeparable(mode), normal = mode === 'normal';
    var enc = C.encode01, lin2s = C.linearToSrgb;
    for (var p0 = start; p0 < end; p0 += CHUNK) {
      var p1 = Math.min(end, p0 + CHUNK), base = p0 * 3, m = (p1 - p0) * 3, k, v, q, b, r;
      // 1. the pass content as display values
      if (isImg) {
        if (hdr) for (k = 0; k < m; k++) { v = src[base + k]; TB[k] = Math.fround(v > 1 ? lin2s(v) : enc(v)); }
        else for (k = 0; k < m; k++) { q = Math.round(enc(src[base + k]) * 65535); TB[k] = q / 65535; }
      } else if (srcU16) for (k = 0; k < m; k++) TB[k] = src[base + k] / 65535;
      else for (k = 0; k < m; k++) TB[k] = src[base + k];
      // 2. blend into the accumulator
      if (!nonSep) {
        for (k = 0; k < m; k++) {
          b = sdr ? acc[base + k] / 65535 : acc[base + k];
          r = b + a * ((normal ? TB[k] : B.separable(mode, b, TB[k], hdr)) - b);
          if (sdr) acc[base + k] = Math.round((r > 0 ? (r < 1 ? r : 1) : 0) * 65535);
          else acc[base + k] = r > 0 ? r : 0;
        }
      } else {
        for (k = 0; k < m; k += 3) {
          var j = base + k;
          if (sdr) { P_B[0] = acc[j] / 65535; P_B[1] = acc[j + 1] / 65535; P_B[2] = acc[j + 2] / 65535; }
          else { P_B[0] = acc[j]; P_B[1] = acc[j + 1]; P_B[2] = acc[j + 2]; }
          P_T[0] = TB[k]; P_T[1] = TB[k + 1]; P_T[2] = TB[k + 2];
          B.pixel(mode, P_B, P_T, P_O, hdr);
          for (var c = 0; c < 3; c++) {
            r = P_B[c] + a * (P_O[c] - P_B[c]);
            if (sdr) acc[j + c] = Math.round((r > 0 ? (r < 1 ? r : 1) : 0) * 65535);
            else acc[j + c] = r > 0 ? r : 0;
          }
        }
      }
      // 3. alpha
      if (accA && topA) for (k = p0; k < p1; k++) accA[k] = accA[k] + a * (topA[k] - accA[k]);
    }
  };
})(globalThis.ChimeraFX);
