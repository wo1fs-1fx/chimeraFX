/*
 * ChimeraFX engine — color math.
 *
 * Conventions used throughout the engine:
 *  - Pixel buffers hold LINEAR-light RGB with sRGB/Rec.709 primaries ("linear").
 *  - "Display" values are sRGB-encoded (what Photoshop shows for an sRGB document).
 *  - Color tools receive linear values and convert to display space themselves when
 *    an operation is defined on encoded values (curves, contrast, levels...).
 */
(function (LS) {
  'use strict';
  var C = LS.color = {};

  // Rec.709 / sRGB luminance weights (apply to linear values for luminance,
  // to display values for Rec.709 luma Y').
  var LR = 0.2126, LG = 0.7152, LB = 0.0722;
  C.LUMA = [LR, LG, LB];

  C.luma = function (r, g, b) { return LR * r + LG * g + LB * b; };

  /** sRGB EOTF: display [0..1+] -> linear. Negative/NaN -> 0. */
  C.srgbToLinear = function (v) {
    if (!(v > 0)) return 0;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };

  /** sRGB inverse EOTF: linear [0..1+] -> display. Negative/NaN -> 0. Extends smoothly above 1. */
  C.linearToSrgb = function (x) {
    if (!(x > 0)) return 0;
    return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  };

  // Short aliases used by tools.
  C.toDisplay = C.linearToSrgb;
  C.toLinear = C.srgbToLinear;

  // ---------------------------------------------------------------------------
  // Fast table-based decode/encode for image I/O.
  // ---------------------------------------------------------------------------
  var DEC8 = null, DEC16 = null, ENC = null;
  var ENC_N = 8192; // sqrt-spaced samples of the encode curve over linear [0, 1]

  C.decodeTable8 = function () {
    if (!DEC8) {
      DEC8 = new Float32Array(256);
      for (var i = 0; i < 256; i++) DEC8[i] = C.srgbToLinear(i / 255);
    }
    return DEC8;
  };

  /** Photoshop 16-bit documents use the range 0..32768. */
  C.decodeTable16 = function () {
    if (!DEC16) {
      DEC16 = new Float32Array(32769);
      for (var i = 0; i <= 32768; i++) DEC16[i] = C.srgbToLinear(i / 32768);
    }
    return DEC16;
  };

  function encTable() {
    if (!ENC) {
      ENC = new Float32Array(ENC_N + 2);
      for (var i = 0; i <= ENC_N + 1; i++) {
        var s = i / ENC_N;
        ENC[i] = C.linearToSrgb(Math.min(1, s * s));
      }
    }
    return ENC;
  }

  /** Fast linear -> display encode, clamped to [0, 1]. Max error < 1e-7. */
  C.encode01 = function (x) {
    if (!(x > 0)) return 0;
    if (x >= 1) return 1;
    var T = ENC || encTable();
    var f = Math.sqrt(x) * ENC_N;
    var i = f | 0;
    var t = f - i;
    return T[i] + (T[i + 1] - T[i]) * t;
  };
  C.encodeTable = encTable;
  C.ENC_N = ENC_N;

  // ---------------------------------------------------------------------------
  // Hex / HSV / HSL helpers (operate on DISPLAY values in [0, 1]).
  // ---------------------------------------------------------------------------
  C.hexToRgb = function (hex) {
    if (Array.isArray(hex)) return hex.slice(0, 3);
    var s = String(hex || '').replace('#', '').trim();
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    var n = parseInt(s, 16);
    if (!(s.length === 6) || isNaN(n)) return [1, 1, 1];
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  };
  C.rgbToHex = function (r, g, b) {
    function h(v) { var n = Math.round(LS.util.clamp01(v) * 255); return (n < 16 ? '0' : '') + n.toString(16); }
    return '#' + h(r) + h(g) + h(b);
  };
  /** Hex color (display) -> linear RGB triplet. */
  C.hexToLinear = function (hex) {
    var d = C.hexToRgb(hex);
    return [C.srgbToLinear(d[0]), C.srgbToLinear(d[1]), C.srgbToLinear(d[2])];
  };

  /** r,g,b -> [h(0..360), s(0..1), v]. */
  C.rgbToHsv = function (r, g, b, out) {
    out = out || [0, 0, 0];
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, h = 0;
    if (d > 1e-12) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    out[0] = h; out[1] = max > 1e-12 ? d / max : 0; out[2] = max;
    return out;
  };
  C.hsvToRgb = function (h, s, v, out) {
    out = out || [0, 0, 0];
    h = LS.util.wrapDeg(h) / 60;
    var i = Math.floor(h), f = h - i;
    var p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
    switch (i % 6) {
      case 0: out[0] = v; out[1] = t; out[2] = p; break;
      case 1: out[0] = q; out[1] = v; out[2] = p; break;
      case 2: out[0] = p; out[1] = v; out[2] = t; break;
      case 3: out[0] = p; out[1] = q; out[2] = v; break;
      case 4: out[0] = t; out[1] = p; out[2] = v; break;
      default: out[0] = v; out[1] = p; out[2] = q; break;
    }
    return out;
  };
  C.rgbToHsl = function (r, g, b, out) {
    out = out || [0, 0, 0];
    var max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min, h = 0, s = 0;
    if (d > 1e-12) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    out[0] = h; out[1] = s; out[2] = l;
    return out;
  };
  C.hslToRgb = function (h, s, l, out) {
    out = out || [0, 0, 0];
    var c = (1 - Math.abs(2 * l - 1)) * s;
    var hp = LS.util.wrapDeg(h) / 60, x = c * (1 - Math.abs((hp % 2) - 1)), m = l - c / 2;
    var r = 0, g = 0, b = 0;
    if (hp < 1) { r = c; g = x; } else if (hp < 2) { r = x; g = c; } else if (hp < 3) { g = c; b = x; }
    else if (hp < 4) { g = x; b = c; } else if (hp < 5) { r = x; b = c; } else { r = c; b = x; }
    out[0] = r + m; out[1] = g + m; out[2] = b + m;
    return out;
  };

  // ---------------------------------------------------------------------------
  // OKLab / OKLCh (Björn Ottosson, 2020) on LINEAR sRGB. Good for perceptual
  // hue-ranged edits, saturation and vibrance.
  // ---------------------------------------------------------------------------
  C.linearToOklab = function (r, g, b, out) {
    out = out || [0, 0, 0];
    var l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
    var m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
    var s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
    var l_ = Math.cbrt(l), m_ = Math.cbrt(m), s_ = Math.cbrt(s);
    out[0] = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
    out[1] = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
    out[2] = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
    return out;
  };
  C.oklabToLinear = function (L, a, b, out) {
    out = out || [0, 0, 0];
    var l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    var m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    var s_ = L - 0.0894841775 * a - 1.2914855480 * b;
    var l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
    out[0] = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    out[1] = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    out[2] = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
    return out;
  };
  /** linear RGB -> [L, C, h(deg 0..360)] */
  C.linearToOklch = function (r, g, b, out) {
    out = C.linearToOklab(r, g, b, out);
    var a = out[1], bb = out[2];
    out[1] = Math.sqrt(a * a + bb * bb);
    var h = Math.atan2(bb, a) * 180 / Math.PI;
    out[2] = h < 0 ? h + 360 : h;
    return out;
  };
  C.oklchToLinear = function (L, Ch, h, out) {
    var hr = h * Math.PI / 180;
    return C.oklabToLinear(L, Ch * Math.cos(hr), Ch * Math.sin(hr), out);
  };

  // ---------------------------------------------------------------------------
  // Grading-wheel helper: a hue angle (HSV degrees: 0 red, 60 yellow, 120 green,
  // 180 cyan, 240 blue, 300 magenta) -> luma-neutral RGB direction whose largest
  // component magnitude is 1. Adding k * dir to a pixel tints it without changing
  // its Rec.709 luma.
  // ---------------------------------------------------------------------------
  C.wheelDirection = function (angleDeg, out) {
    out = out || [0, 0, 0];
    var c = C.hsvToRgb(angleDeg, 1, 1);
    var y = LR * c[0] + LG * c[1] + LB * c[2];
    var r = c[0] - y, g = c[1] - y, b = c[2] - y;
    var m = Math.max(Math.abs(r), Math.abs(g), Math.abs(b)) || 1;
    out[0] = r / m; out[1] = g / m; out[2] = b / m;
    return out;
  };

  /**
   * Angle (radians, standard math orientation, 0 = +x/right, counter-clockwise)
   * at which a given HSV hue sits on a Rec.709 vectorscope (Cb on x, Cr on y).
   * UIs use this to lay out color wheels like a vectorscope.
   */
  C.vectorscopeAngle = function (hueDeg) {
    var c = C.hsvToRgb(hueDeg, 1, 1);
    var y = LR * c[0] + LG * c[1] + LB * c[2];
    var cb = (c[2] - y) / 1.8556, cr = (c[0] - y) / 1.5748;
    return Math.atan2(cr, cb);
  };
  /** Inverse of vectorscopeAngle (numerical; returns HSV hue degrees). */
  C.hueFromVectorscopeAngle = function (rad) {
    // Coarse search + refinement; cheap enough for UI use.
    var best = 0, bestErr = 1e9;
    for (var h = 0; h < 360; h += 2) {
      var e = Math.abs(LS.util.angleDiff(C.vectorscopeAngle(h) * 180 / Math.PI, rad * 180 / Math.PI));
      if (e < bestErr) { bestErr = e; best = h; }
    }
    for (var step = 1; step > 0.01; step /= 2) {
      var cands = [best - step, best + step];
      for (var k = 0; k < 2; k++) {
        var e2 = Math.abs(LS.util.angleDiff(C.vectorscopeAngle(cands[k]) * 180 / Math.PI, rad * 180 / Math.PI));
        if (e2 < bestErr) { bestErr = e2; best = cands[k]; }
      }
    }
    return LS.util.wrapDeg(best);
  };

  // ---------------------------------------------------------------------------
  // Correlated color temperature helpers (Kim et al. 2002 Planckian approximation).
  // ---------------------------------------------------------------------------
  C.kelvinToXY = function (T) {
    T = LS.util.clamp(T, 1667, 25000);
    var T2 = T * T, T3 = T2 * T, x, y;
    if (T <= 4000) x = -0.2661239e9 / T3 - 0.2343589e6 / T2 + 0.8776956e3 / T + 0.179910;
    else x = -3.0258469e9 / T3 + 2.1070379e6 / T2 + 0.2226347e3 / T + 0.240390;
    var x2 = x * x, x3 = x2 * x;
    if (T <= 2222) y = -1.1063814 * x3 - 1.34811020 * x2 + 2.18555832 * x - 0.20219683;
    else if (T <= 4000) y = -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867;
    else y = 3.0817580 * x3 - 5.87338670 * x2 + 3.75112997 * x - 0.37001483;
    return [x, y];
  };

  /** XYZ (D65-relative) -> linear sRGB. */
  C.xyzToLinear = function (X, Y, Z, out) {
    out = out || [0, 0, 0];
    out[0] = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
    out[1] = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
    out[2] = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
    return out;
  };

  /** Linear RGB of a Planckian light at T kelvin, normalized to luminance 1. */
  C.kelvinToLinear = function (T) {
    var xy = C.kelvinToXY(T);
    var X = xy[0] / xy[1], Z = (1 - xy[0] - xy[1]) / xy[1];
    var rgb = C.xyzToLinear(X, 1, Z);
    var y = LR * rgb[0] + LG * rgb[1] + LB * rgb[2];
    return [Math.max(1e-4, rgb[0] / y), Math.max(1e-4, rgb[1] / y), Math.max(1e-4, rgb[2] / y)];
  };

  var REF = null;
  /**
   * Channel gains that re-light an image from a 6504K reference to a light of
   * temperature T (lower T = warmer). `tint` in [-1, 1] pushes green(+) / magenta(-).
   * Gains are normalized so a neutral grey keeps its luminance.
   */
  C.temperatureGains = function (T, tint) {
    if (!REF) REF = C.kelvinToLinear(6504);
    var k = C.kelvinToLinear(T);
    var r = k[0] / REF[0], g = k[1] / REF[1], b = k[2] / REF[2];
    var t = LS.util.finite(tint, 0);
    if (t) { var gm = Math.pow(2, 0.5 * t); g *= gm; r /= Math.sqrt(gm); b /= Math.sqrt(gm); }
    var y = LR * r + LG * g + LB * b;
    return [r / y, g / y, b / y];
  };
})(globalThis.ChimeraFX);
