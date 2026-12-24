/*! ChimeraFX engine v0.2.13 — built 2026-12-24T20:42:50.747Z — do not edit; edit engine/src/* and run node scripts/build.mjs */

/* ---- engine/src/core/00-namespace.js ---- */
/*
 * ChimeraFX engine — namespace + small math utilities.
 *
 * Every engine source file is a classic script wrapped in an IIFE that receives
 * the shared `ChimeraFX` namespace object (LS). Files are concatenated in
 * filename order by scripts/build.mjs into dist/chimerafx-engine.js, which runs
 * unchanged in a browser, a UXP WebView, the UXP plugin runtime and Node.
 */
(function (root) {
  'use strict';
  var LS = root.ChimeraFX || (root.ChimeraFX = {});

  LS.NAME = 'ChimeraFX';
  // scripts/build.mjs stamps package.json's version into the bundle (and the plugin manifest);
  // keep this in step with it for runs straight from the sources (CFX_ONLY).
  LS.VERSION = '0.2.13';

  var U = LS.util = {};

  U.clamp = function (x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); };
  U.clamp01 = function (x) { return x < 0 ? 0 : (x > 1 ? 1 : x); };
  U.mix = function (a, b, t) { return a + (b - a) * t; };
  U.smoothstep = function (e0, e1, x) {
    if (e0 === e1) return x < e0 ? 0 : 1;
    var t = (x - e0) / (e1 - e0);
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
    return t * t * (3 - 2 * t);
  };
  U.fract = function (x) { return x - Math.floor(x); };
  U.deg2rad = function (d) { return d * Math.PI / 180; };
  U.rad2deg = function (r) { return r * 180 / Math.PI; };
  /** Wraps an angle in degrees to [0, 360). */
  U.wrapDeg = function (d) { d = d % 360; return d < 0 ? d + 360 : d; };
  /** Signed smallest difference a-b between two angles in degrees, in (-180, 180]. */
  U.angleDiff = function (a, b) {
    var d = (a - b) % 360;
    if (d > 180) d -= 360; else if (d <= -180) d += 360;
    return d;
  };
  /** NaN/Infinity-safe number coercion. */
  U.finite = function (x, fallback) {
    return (typeof x === 'number' && isFinite(x)) ? x : (fallback === undefined ? 0 : fallback);
  };

  U.now = function () {
    return (typeof performance !== 'undefined' && performance && performance.now) ? performance.now() : Date.now();
  };

  /** Short random id for tool instances (not used for rendering, so Math.random is fine). */
  U.uid = function (prefix) {
    var s = '';
    for (var i = 0; i < 8; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'.charAt(Math.floor(Math.random() * 36));
    return (prefix || 't') + '_' + s;
  };

  U.deepClone = function (v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); };

  /** JSON.stringify with sorted object keys, so equal objects give equal strings (cache keys). */
  U.stableStringify = function stable(v) {
    if (v === null || typeof v !== 'object') {
      if (typeof v === 'number' && !isFinite(v)) return 'null';
      return JSON.stringify(v === undefined ? null : v);
    }
    if (ArrayBuffer.isView(v)) {
      // Typed arrays (e.g. LUT payloads): hash instead of serialising megabytes.
      return '"#typed:' + v.length + ':' + U.hashTyped(v) + '"';
    }
    if (Array.isArray(v)) {
      var a = [];
      for (var i = 0; i < v.length; i++) a.push(stable(v[i]));
      return '[' + a.join(',') + ']';
    }
    var keys = Object.keys(v).sort();
    var parts = [];
    for (var k = 0; k < keys.length; k++) {
      if (v[keys[k]] === undefined) continue;
      parts.push(JSON.stringify(keys[k]) + ':' + stable(v[keys[k]]));
    }
    return '{' + parts.join(',') + '}';
  };

  /** FNV-1a 32-bit hash of a string, returned as an unsigned int. */
  U.hashString = function (str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  };

  /** Cheap content hash for typed arrays (samples up to ~4096 elements + length). */
  U.hashTyped = function (arr) {
    var h = 0x811c9dc5 ^ arr.length;
    var step = Math.max(1, Math.floor(arr.length / 4096));
    for (var i = 0; i < arr.length; i += step) {
      h ^= Math.round(arr[i] * 65536) | 0;
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  };

  /** Lightweight event-free logger hook; hosts may replace LS.log. */
  LS.log = function () {
    if (typeof console !== 'undefined' && console.log) console.log.apply(console, ['[ChimeraFX]'].concat([].slice.call(arguments)));
  };

  if (typeof module !== 'undefined' && module && module.exports) module.exports = LS;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));


/* ---- engine/src/core/10-color.js ---- */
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


/* ---- engine/src/core/20-image.js ---- */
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


/* ---- engine/src/core/30-blur.js ---- */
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


/* ---- engine/src/core/40-noise.js ---- */
/*
 * ChimeraFX engine — deterministic noise.
 *
 * Everything is hash based (no stateful PRNG), so any pixel's noise can be
 * computed independently and the same seed gives the same pattern in the
 * preview and in the full-resolution render.
 */
(function (LS) {
  'use strict';
  var N = LS.noise = {};

  // "lowbias32" integer hash (Chris Wellons).
  function lowbias32(x) {
    x = x | 0;
    x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
    x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
    x ^= x >>> 16;
    return x >>> 0;
  }
  N.hash1 = lowbias32;

  /** Hash of two integer coordinates + seed -> uint32. */
  N.hash2 = function (x, y, seed) {
    return lowbias32((x | 0) + lowbias32((y | 0) + lowbias32((seed | 0) + 0x9e3779b9)));
  };

  /** Uniform [0, 1) for integer coordinates. */
  N.rand2 = function (x, y, seed) { return N.hash2(x, y, seed) / 4294967296; };

  /** Approximately standard-normal value for integer coordinates (Irwin–Hall of 4). */
  N.gauss2 = function (x, y, seed) {
    var s = (seed | 0) * 4;
    var u = N.hash2(x, y, s) + N.hash2(x, y, s + 1) + N.hash2(x, y, s + 2) + N.hash2(x, y, s + 3);
    return (u / 4294967296 - 2) * 1.7320508075688772;
  };

  /** Seed from a string (tool id, look name...). */
  N.seedFrom = function (str) { return LS.util.hashString(String(str || '')) & 0x7fffffff; };

  function quintic(t) { return t * t * t * (t * (t * 6 - 15) + 10); }

  /**
   * Smooth value noise at continuous lattice coordinates (u, v): Gaussian values
   * on integer lattice points, quintic-interpolated. Std is ~0.55 of a lattice value.
   */
  N.value2 = function (u, v, seed) {
    var iu = Math.floor(u), iv = Math.floor(v);
    var fu = quintic(u - iu), fv = quintic(v - iv);
    var a = N.gauss2(iu, iv, seed), b = N.gauss2(iu + 1, iv, seed);
    var c = N.gauss2(iu, iv + 1, seed), d = N.gauss2(iu + 1, iv + 1, seed);
    var top = a + (b - a) * fu, bot = c + (d - c) * fu;
    return top + (bot - top) * fv;
  };
  N.VALUE2_STD = 0.55;

  /**
   * Fills `out` (Float32Array w*h) with zero-mean, ~unit-std grain noise whose
   * cell size is `cellRel` × image height. The lattice is anchored to normalized
   * image coordinates, so a downscaled preview shows statistically the same
   * grain as the full-size render (finer-than-a-pixel grain averages out with
   * the correct reduced amplitude instead of aliasing).
   */
  N.grainField = function (w, h, cellRel, seed, out) {
    out = out || new Float32Array(w * h);
    var cellPx = Math.max(1e-6, cellRel * h);
    var x, y, i = 0;
    if (cellPx >= 1) {
      var inv = 1 / cellPx, norm = 1 / N.VALUE2_STD;
      for (y = 0; y < h; y++) {
        var v = (y + 0.5) * inv;
        for (x = 0; x < w; x++, i++) out[i] = N.value2((x + 0.5) * inv, v, seed) * norm;
      }
    } else {
      // Each pixel spans 1/cellPx lattice cells per axis; averaging n = (1/cellPx)^2
      // independent unit values leaves std = cellPx.
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++, i++) out[i] = N.gauss2(x, y, seed ^ 0x5bd1e995) * cellPx;
      }
    }
    return out;
  };
})(globalThis.ChimeraFX);


/* ---- engine/src/core/50-masks.js ---- */
/*
 * ChimeraFX engine — resolution-independent masks.
 *
 * Coordinates: u = (x + 0.5) / width, v = (y + 0.5) / height, both in [0, 1],
 * origin top-left. Distances are measured in units of the image half-diagonal
 * (center-to-corner = 1), so masks look identical at any resolution.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;
  var M = LS.masks = {};

  /**
   * Returns d(u, v): distance from (cx, cy).
   *  roundness 0 => ellipse matching the image aspect (corners at d = 1 when centered)
   *  roundness 1 => true circle in pixel space (corners at d = 1 when centered)
   *  angle (degrees) rotates the ellipse (only matters when roundness < 1 or stretch != 1)
   *  stretch > 1 widens horizontally, < 1 makes it taller.
   */
  M.radialDistance = function (opts, width, height) {
    var cx = U.finite(opts.cx, 0.5), cy = U.finite(opts.cy, 0.5);
    var round = U.clamp01(U.finite(opts.roundness, 1));
    var stretch = Math.max(0.05, U.finite(opts.stretch, 1));
    var ang = U.deg2rad(U.finite(opts.angle, 0)), ca = Math.cos(ang), sa = Math.sin(ang);
    var halfDiag = 0.5 * Math.sqrt(width * width + height * height);
    // Aspect ellipse: per-axis normalization so the corner is at distance 1.
    var ex = 2 / Math.SQRT2, ey = 2 / Math.SQRT2;
    var px = width / halfDiag, py = height / halfDiag;
    return function (u, v) {
      var du = u - cx, dv = v - cy;
      var ax = du * ex, ay = dv * ey;          // aspect-ellipse space
      var bx = du * px, by = dv * py;          // circular space
      var x = ax + (bx - ax) * round, y = ay + (by - ay) * round;
      var rx = x * ca + y * sa, ry = -x * sa + y * ca;
      rx /= stretch;
      return Math.sqrt(rx * rx + ry * ry);
    };
  };

  /**
   * Radial mask: 0 inside `radius`, rising to 1 across `softness` (both in
   * half-diagonal units). Set opts.invert to get 1 inside / 0 outside.
   */
  M.radial = function (opts, width, height) {
    var dist = M.radialDistance(opts, width, height);
    var r = Math.max(0, U.finite(opts.radius, 0.5));
    var s = Math.max(1e-4, U.finite(opts.softness, 0.3));
    var inv = !!opts.invert;
    var e0 = r - s * 0.5, e1 = r + s * 0.5;
    return function (u, v) {
      var m = U.smoothstep(e0, e1, dist(u, v));
      return inv ? 1 - m : m;
    };
  };

  /**
   * Linear gradient mask across the frame. `angle` 0 = top (mask is 1 at the top
   * edge, fading toward the bottom), 90 = right, 180 = bottom, 270 = left.
   * `position` moves the transition center along that axis (-1..1, 0 = middle),
   * `softness` is the transition width as a fraction of the frame extent.
   */
  M.linear = function (opts, width, height) {
    var ang = U.deg2rad(U.finite(opts.angle, 0));
    var dx = Math.sin(ang), dy = -Math.cos(ang);       // direction pointing at the "1" side
    var halfDiag = 0.5 * Math.sqrt(width * width + height * height);
    var px = width / halfDiag, py = height / halfDiag;
    // Extent of the frame along the direction (center-to-edge), for normalization.
    var ext = Math.abs(dx) * px * 0.5 + Math.abs(dy) * py * 0.5;
    var pos = U.finite(opts.position, 0) * ext;
    var soft = Math.max(1e-4, U.finite(opts.softness, 0.5) * ext * 2);
    var inv = !!opts.invert;
    return function (u, v) {
      var t = (u - 0.5) * px * dx + (v - 0.5) * py * dy;
      var m = U.smoothstep(pos - soft * 0.5, pos + soft * 0.5, t);
      return inv ? 1 - m : m;
    };
  };

  /**
   * Splits display luma y (0..1) into shadow / midtone / highlight weights that
   * sum to 1. `pivotLow` / `pivotHigh` move the crossovers.
   */
  M.toneWeights = function (y, out, pivotLow, pivotHigh) {
    out = out || [0, 0, 0];
    var lo = pivotLow === undefined ? 0.5 : pivotLow, hi = pivotHigh === undefined ? 0.5 : pivotHigh;
    var sh = 1 - U.smoothstep(0, lo + 0.05, y);
    var hl = U.smoothstep(hi - 0.05, 1, y);
    var mid = Math.max(0, 1 - sh - hl);
    var tot = sh + mid + hl || 1;
    out[0] = sh / tot; out[1] = mid / tot; out[2] = hl / tot;
    return out;
  };

  var tmpLch = [0, 0, 0];
  /**
   * Skin-tone likelihood (0..1) for a LINEAR RGB color, using OKLCh hue/chroma/
   * lightness windows that cover light to dark skin. `width` (default 1) widens
   * or narrows the hue window.
   */
  M.skinWeight = function (r, g, b, width) {
    var lch = C.linearToOklch(r, g, b, tmpLch);
    var L = lch[0], ch = lch[1], h = lch[2];
    var wk = width === undefined ? 1 : Math.max(0.2, width);
    var dh = Math.abs(U.angleDiff(h, 55));
    var wh = 1 - U.smoothstep(22 * wk, 45 * wk, dh);
    var wc = U.smoothstep(0.015, 0.04, ch) * (1 - U.smoothstep(0.16, 0.24, ch));
    var wl = U.smoothstep(0.18, 0.3, L) * (1 - U.smoothstep(0.92, 0.99, L));
    return wh * wc * wl;
  };

  /**
   * Soft hue window: 1 when hue is within `width/2` of `center` (degrees),
   * falling to 0 over `softness` degrees.
   */
  M.hueWindow = function (hue, center, width, softness) {
    var d = Math.abs(U.angleDiff(hue, center));
    var half = Math.max(0, width * 0.5), s = Math.max(1e-3, softness);
    return 1 - U.smoothstep(half, half + s, d);
  };
})(globalThis.ChimeraFX);


/* ---- engine/src/core/60-curves.js ---- */
/*
 * ChimeraFX engine — tone curves.
 *
 * Curves are lists of [x, y] control points in DISPLAY space (0..1). They are
 * interpolated with a monotone cubic Hermite spline (Fritsch–Carlson), which
 * never overshoots between points — the behaviour colorists expect from a
 * grading curve. Beyond the end points the curve continues linearly with its
 * end slopes, so super-white values (> 1) keep their headroom.
 */
(function (LS) {
  'use strict';
  var U = LS.util;
  var K = LS.curves = {};

  K.IDENTITY = [[0, 0], [1, 1]];

  /** Sorts, clamps and de-duplicates control points. Always returns >= 2 points. */
  K.sanitize = function (points) {
    var pts = [];
    if (Array.isArray(points)) {
      for (var i = 0; i < points.length; i++) {
        var p = points[i];
        if (!p) continue;
        var x = Array.isArray(p) ? p[0] : p.x, y = Array.isArray(p) ? p[1] : p.y;
        if (typeof x !== 'number' || typeof y !== 'number' || !isFinite(x) || !isFinite(y)) continue;
        pts.push([U.clamp01(x), U.clamp(y, -0.5, 1.5)]);
      }
    }
    pts.sort(function (a, b) { return a[0] - b[0]; });
    var out = [];
    for (var j = 0; j < pts.length; j++) {
      if (out.length && Math.abs(out[out.length - 1][0] - pts[j][0]) < 1e-4) out[out.length - 1] = pts[j];
      else out.push(pts[j]);
    }
    if (out.length === 0) return K.IDENTITY.map(function (p) { return p.slice(); });
    if (out.length === 1) return [[0, out[0][1]], [1, out[0][1]]];
    return out;
  };

  K.isIdentity = function (points) {
    var pts = K.sanitize(points);
    for (var i = 0; i < pts.length; i++) if (Math.abs(pts[i][0] - pts[i][1]) > 1e-4) return false;
    return true;
  };

  /** Builds a spline object {xs, ys, ms} (Fritsch–Carlson tangents). */
  K.build = function (points) {
    var pts = K.sanitize(points), n = pts.length;
    var xs = new Float64Array(n), ys = new Float64Array(n), ms = new Float64Array(n);
    var d = new Float64Array(n - 1), i;
    for (i = 0; i < n; i++) { xs[i] = pts[i][0]; ys[i] = pts[i][1]; }
    for (i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / Math.max(1e-9, xs[i + 1] - xs[i]);
    ms[0] = d[0]; ms[n - 1] = d[n - 2];
    for (i = 1; i < n - 1; i++) {
      if (d[i - 1] * d[i] <= 0) ms[i] = 0;
      else {
        // Weighted harmonic mean (Fritsch–Butland) — monotone and smooth.
        var h0 = xs[i] - xs[i - 1], h1 = xs[i + 1] - xs[i];
        var w1 = 2 * h1 + h0, w2 = h1 + 2 * h0;
        ms[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
      }
    }
    // End tangents: one-sided three-point estimate, limited to stay monotone.
    if (n > 2) {
      ms[0] = endSlope(xs[1] - xs[0], xs[2] - xs[1], d[0], d[1]);
      ms[n - 1] = endSlope(xs[n - 1] - xs[n - 2], xs[n - 2] - xs[n - 3], d[n - 2], d[n - 3]);
    }
    return { xs: xs, ys: ys, ms: ms, n: n };
  };

  function endSlope(h0, h1, d0, d1) {
    var m = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
    if (m * d0 <= 0) return 0;
    if (d0 * d1 <= 0 && Math.abs(m) > Math.abs(3 * d0)) return 3 * d0;
    return m;
  }

  /** Evaluates a spline built by K.build at x (linear extrapolation outside). */
  K.evaluate = function (sp, x) {
    var xs = sp.xs, ys = sp.ys, ms = sp.ms, n = sp.n;
    if (x <= xs[0]) return ys[0] + (x - xs[0]) * (xs[0] > 0 ? 0 : ms[0]);
    if (x >= xs[n - 1]) return ys[n - 1] + (x - xs[n - 1]) * (xs[n - 1] < 1 ? 0 : ms[n - 1]);
    var lo = 0, hi = n - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
    var h = xs[hi] - xs[lo], t = (x - xs[lo]) / h, t2 = t * t, t3 = t2 * t;
    var h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    return h00 * ys[lo] + h10 * h * ms[lo] + h01 * ys[hi] + h11 * h * ms[hi];
  };

  /** Returns f(x) for the given control points (fast path for identity). */
  K.fn = function (points) {
    if (K.isIdentity(points)) return function (x) { return x; };
    var sp = K.build(points);
    return function (x) { return K.evaluate(sp, x); };
  };

  /** Samples a curve into a Float32Array of `size` values over [0, 1]. */
  K.table = function (points, size) {
    size = size || 1024;
    var sp = K.build(points), t = new Float32Array(size);
    for (var i = 0; i < size; i++) t[i] = K.evaluate(sp, i / (size - 1));
    return t;
  };
})(globalThis.ChimeraFX);


/* ---- engine/src/core/70-lut3d.js ---- */
/*
 * ChimeraFX engine — 3D LUTs.
 *
 * Runs of consecutive "color" tools (pure per-pixel functions) are baked into a
 * single 3D LUT and applied with tetrahedral interpolation. That makes a chain
 * of ten color tools cost about the same as one, and lets a look's color part
 * be exported as a .cube file for Photoshop's Color Lookup adjustment layer.
 *
 * Internal LUTs index LINEAR input through a shaper:
 *   S(x) = 0.8 * sRGB_OETF(x)                  for 0 <= x <= 1
 *   S(x) = 0.8 + 0.2 * log2(x) / log2(XMAX)    for 1 <  x <= XMAX (16, +4 stops)
 * so 80% of the grid covers the normal [0, 1] range with sRGB-like spacing and
 * the rest keeps highlight headroom (glows, exposure pushes) for later tools.
 * Grid outputs are stored as linear values.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;
  var L = LS.lut = {};

  var XMAX = 16, LOG2_XMAX = 4;
  L.XMAX = XMAX;

  L.shape = function (x) {
    if (!(x > 0)) return 0;
    if (x <= 1) return 0.8 * C.linearToSrgb(x);
    if (x >= XMAX) return 1;
    return 0.8 + 0.2 * (Math.log(x) / Math.LN2) / LOG2_XMAX;
  };
  L.unshape = function (s) {
    if (!(s > 0)) return 0;
    if (s <= 0.8) return C.srgbToLinear(s / 0.8);
    if (s >= 1) return XMAX;
    return Math.pow(2, (s - 0.8) / 0.2 * LOG2_XMAX);
  };

  // Fast shaper: table over q = sqrt(x / XMAX), linear interpolation.
  var SH_N = 16384, SH = null;
  function shTable() {
    if (!SH) {
      SH = new Float32Array(SH_N + 2);
      for (var i = 0; i <= SH_N + 1; i++) { var q = Math.min(1, i / SH_N); SH[i] = L.shape(q * q * XMAX); }
    }
    return SH;
  }
  L.shapeFast = function (x) {
    if (!(x > 0)) return 0;
    if (x >= XMAX) return 1;
    var T = SH || shTable();
    var f = Math.sqrt(x / XMAX) * SH_N, i = f | 0;
    return T[i] + (T[i + 1] - T[i]) * (f - i);
  };

  /**
   * Bakes a chain of color functions into a LUT of `size`^3 entries.
   * Each fn(c) mutates c = [r, g, b] (linear) in place.
   * Returns { size, data: Float32Array(size^3 * 3) } with red varying fastest.
   */
  L.bake = function (fns, size) {
    size = Math.max(2, size | 0);
    var data = new Float32Array(size * size * size * 3);
    var axis = new Float64Array(size), c = new Float64Array(3);
    for (var i = 0; i < size; i++) axis[i] = L.unshape(i / (size - 1));
    var p = 0, nf = fns.length;
    for (var b = 0; b < size; b++) {
      for (var g = 0; g < size; g++) {
        for (var r = 0; r < size; r++) {
          c[0] = axis[r]; c[1] = axis[g]; c[2] = axis[b];
          for (var k = 0; k < nf; k++) fns[k](c);
          for (var ch = 0; ch < 3; ch++) {
            var v = c[ch];
            data[p++] = v > 0 ? (v < XMAX ? v : XMAX) : 0; // also maps NaN -> 0
          }
        }
      }
    }
    return { size: size, data: data };
  };

  /**
   * Applies a baked LUT in place to an interleaved RGB float buffer, for pixel
   * indices [start, end). Tetrahedral interpolation.
   */
  L.apply = function (lut, buf, start, end) {
    var N = lut.size, N1 = N - 1, D = lut.data;
    var dR = 3, dG = 3 * N, dB = 3 * N * N;
    var T = SH || shTable();
    var s0 = (start || 0), s1 = end === undefined ? buf.length / 3 : end;
    for (var px = s0; px < s1; px++) {
      var o = px * 3;
      var r = buf[o], g = buf[o + 1], b = buf[o + 2], f, i;
      // inline shaper
      if (!(r > 0)) r = 0; else if (r >= XMAX) r = 1; else { f = Math.sqrt(r / XMAX) * SH_N; i = f | 0; r = T[i] + (T[i + 1] - T[i]) * (f - i); }
      if (!(g > 0)) g = 0; else if (g >= XMAX) g = 1; else { f = Math.sqrt(g / XMAX) * SH_N; i = f | 0; g = T[i] + (T[i + 1] - T[i]) * (f - i); }
      if (!(b > 0)) b = 0; else if (b >= XMAX) b = 1; else { f = Math.sqrt(b / XMAX) * SH_N; i = f | 0; b = T[i] + (T[i + 1] - T[i]) * (f - i); }
      var fr = r * N1, fg = g * N1, fb = b * N1;
      var ir = fr | 0, ig = fg | 0, ib = fb | 0;
      if (ir >= N1) ir = N1 - 1; if (ig >= N1) ig = N1 - 1; if (ib >= N1) ib = N1 - 1;
      fr -= ir; fg -= ig; fb -= ib;
      var base = (ib * N + ig) * N * 3 + ir * 3;
      var c000 = base, c111 = base + dR + dG + dB, a1, a2, w0, w1, w2, w3;
      if (fr > fg) {
        if (fg > fb) { a1 = base + dR; a2 = base + dR + dG; w0 = 1 - fr; w1 = fr - fg; w2 = fg - fb; w3 = fb; }
        else if (fr > fb) { a1 = base + dR; a2 = base + dR + dB; w0 = 1 - fr; w1 = fr - fb; w2 = fb - fg; w3 = fg; }
        else { a1 = base + dB; a2 = base + dR + dB; w0 = 1 - fb; w1 = fb - fr; w2 = fr - fg; w3 = fg; }
      } else {
        if (fb > fg) { a1 = base + dB; a2 = base + dG + dB; w0 = 1 - fb; w1 = fb - fg; w2 = fg - fr; w3 = fr; }
        else if (fb > fr) { a1 = base + dG; a2 = base + dG + dB; w0 = 1 - fg; w1 = fg - fb; w2 = fb - fr; w3 = fr; }
        else { a1 = base + dG; a2 = base + dR + dG; w0 = 1 - fg; w1 = fg - fr; w2 = fr - fb; w3 = fb; }
      }
      buf[o] = w0 * D[c000] + w1 * D[a1] + w2 * D[a2] + w3 * D[c111];
      buf[o + 1] = w0 * D[c000 + 1] + w1 * D[a1 + 1] + w2 * D[a2 + 1] + w3 * D[c111 + 1];
      buf[o + 2] = w0 * D[c000 + 2] + w1 * D[a1 + 2] + w2 * D[a2 + 2] + w3 * D[c111 + 2];
    }
  };

  /** Evaluates a baked LUT for one linear color (slow path, for tests/UI). */
  L.lookup = function (lut, r, g, b, out) {
    var tmp = new Float32Array([r, g, b]);
    L.apply(lut, tmp, 0, 1);
    out = out || [0, 0, 0];
    out[0] = tmp[0]; out[1] = tmp[1]; out[2] = tmp[2];
    return out;
  };

  // ---------------------------------------------------------------------------
  // .cube files (Adobe/Resolve format). Cube LUTs operate on DISPLAY values.
  // ---------------------------------------------------------------------------

  /**
   * Parses .cube text -> { kind:'3d'|'1d', size, data(Float32Array), domainMin, domainMax, title,
   * shaper? }. A Resolve-style file that holds a 1D shaper AND a 3D cube (LUT_1D_SIZE +
   * LUT_3D_SIZE; the 1D table comes first) returns the 3D cube with
   * `shaper: { size, data, domainMin, domainMax }`; the shaper's input range is
   * LUT_1D_INPUT_RANGE (or DOMAIN_MIN/MAX), the cube's is LUT_3D_INPUT_RANGE.
   */
  L.parseCube = function (text) {
    var lines = String(text || '').split(/\r?\n/);
    var size3 = 0, size1 = 0, title = '', dmin = null, dmax = null, r1 = null, r3 = null, vals = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line || line.charAt(0) === '#') continue;
      var parts = line.split(/\s+/);
      var key = parts[0].toUpperCase();
      if (key === 'TITLE') { title = line.replace(/^TITLE\s+/i, '').replace(/^"|"$/g, ''); continue; }
      if (key === 'LUT_3D_SIZE') { size3 = parseInt(parts[1], 10); continue; }
      if (key === 'LUT_1D_SIZE') { size1 = parseInt(parts[1], 10); continue; }
      if (key === 'DOMAIN_MIN') { dmin = [parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3])]; continue; }
      if (key === 'DOMAIN_MAX') { dmax = [parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3])]; continue; }
      if (key === 'LUT_3D_INPUT_RANGE' || key === 'LUT_1D_INPUT_RANGE') {
        var lo = parseFloat(parts[1]), hi = parseFloat(parts[2]);
        var rg = { min: [lo, lo, lo], max: [hi, hi, hi] };
        if (key === 'LUT_3D_INPUT_RANGE') r3 = rg; else r1 = rg;
        continue;
      }
      if (/^[-+0-9.eE]/.test(parts[0]) && parts.length >= 3) {
        vals.push(parseFloat(parts[0]), parseFloat(parts[1]), parseFloat(parts[2]));
      }
    }
    var dom = (dmin || dmax) ? { min: dmin || [0, 0, 0], max: dmax || [1, 1, 1] } : null;
    var unit = { min: [0, 0, 0], max: [1, 1, 1] };
    if (size3 > 1) {
      var need = size3 * size3 * size3 * 3;
      if (size1 > 1 && vals.length >= size1 * 3 + need) {
        var sr = r1 || dom || unit, cr = r3 || unit;
        return {
          kind: '3d', size: size3, data: Float32Array.from(vals.slice(size1 * 3, size1 * 3 + need)),
          domainMin: cr.min, domainMax: cr.max, title: title,
          shaper: { size: size1, data: Float32Array.from(vals.slice(0, size1 * 3)), domainMin: sr.min, domainMax: sr.max }
        };
      }
      if (vals.length < need) throw new Error('.cube: expected ' + (need / 3) + ' entries, found ' + (vals.length / 3));
      var d3 = r3 || dom || r1 || unit;
      return { kind: '3d', size: size3, data: Float32Array.from(vals.slice(0, need)), domainMin: d3.min, domainMax: d3.max, title: title };
    }
    if (size1 > 1) {
      if (vals.length < size1 * 3) throw new Error('.cube: expected ' + size1 + ' 1D entries');
      var d1 = r1 || dom || r3 || unit;
      return { kind: '1d', size: size1, data: Float32Array.from(vals.slice(0, size1 * 3)), domainMin: d1.min, domainMax: d1.max, title: title };
    }
    throw new Error('.cube: missing LUT_3D_SIZE / LUT_1D_SIZE');
  };

  /** Per-channel linear interpolation in a 1D table `t` ({ size, data, domainMin, domainMax }). */
  function sample1d(t, r, g, b, out) {
    var n1 = t.size - 1, D = t.data;
    var mn = t.domainMin || [0, 0, 0], mx = t.domainMax || [1, 1, 1];
    var x = U.clamp01((r - mn[0]) / ((mx[0] - mn[0]) || 1));
    var y = U.clamp01((g - mn[1]) / ((mx[1] - mn[1]) || 1));
    var z = U.clamp01((b - mn[2]) / ((mx[2] - mn[2]) || 1));
    for (var c = 0; c < 3; c++) {
      var f = (c === 0 ? x : (c === 1 ? y : z)) * n1, i = Math.min(n1 - 1, f | 0), u = f - i;
      out[c] = D[i * 3 + c] + (D[(i + 1) * 3 + c] - D[i * 3 + c]) * u;
    }
    return out;
  }

  /**
   * Samples a parsed cube at DISPLAY input (r,g,b) -> display output (tetrahedral for 3D).
   * A `shaper` (1D table) is applied first; its output is the cube's input.
   */
  L.sampleCube = function (cube, r, g, b, out) {
    out = out || [0, 0, 0];
    if (cube.shaper && cube.shaper.data) {
      sample1d(cube.shaper, r, g, b, out);
      r = out[0]; g = out[1]; b = out[2];
    }
    if (cube.kind === '1d') return sample1d(cube, r, g, b, out);
    var n = cube.size, n1 = n - 1, D = cube.data;
    var mn = cube.domainMin || [0, 0, 0], mx = cube.domainMax || [1, 1, 1];
    var x = U.clamp01((r - mn[0]) / ((mx[0] - mn[0]) || 1));
    var y = U.clamp01((g - mn[1]) / ((mx[1] - mn[1]) || 1));
    var z = U.clamp01((b - mn[2]) / ((mx[2] - mn[2]) || 1));
    var fr = x * n1, fg = y * n1, fb = z * n1;
    var ir = Math.min(n1 - 1, fr | 0), ig = Math.min(n1 - 1, fg | 0), ib = Math.min(n1 - 1, fb | 0);
    fr -= ir; fg -= ig; fb -= ib;
    var dR = 3, dG = 3 * n, dB = 3 * n * n, base = (ib * n + ig) * n * 3 + ir * 3;
    var c111 = base + dR + dG + dB, a1, a2, w0, w1, w2, w3;
    if (fr > fg) {
      if (fg > fb) { a1 = base + dR; a2 = base + dR + dG; w0 = 1 - fr; w1 = fr - fg; w2 = fg - fb; w3 = fb; }
      else if (fr > fb) { a1 = base + dR; a2 = base + dR + dB; w0 = 1 - fr; w1 = fr - fb; w2 = fb - fg; w3 = fg; }
      else { a1 = base + dB; a2 = base + dR + dB; w0 = 1 - fb; w1 = fb - fr; w2 = fr - fg; w3 = fg; }
    } else {
      if (fb > fg) { a1 = base + dB; a2 = base + dG + dB; w0 = 1 - fb; w1 = fb - fg; w2 = fg - fr; w3 = fr; }
      else if (fb > fr) { a1 = base + dG; a2 = base + dG + dB; w0 = 1 - fg; w1 = fg - fb; w2 = fb - fr; w3 = fr; }
      else { a1 = base + dG; a2 = base + dR + dG; w0 = 1 - fg; w1 = fg - fr; w2 = fr - fb; w3 = fb; }
    }
    for (var k = 0; k < 3; k++) out[k] = w0 * D[base + k] + w1 * D[a1 + k] + w2 * D[a2 + k] + w3 * D[c111 + k];
    return out;
  };

  /**
   * Bakes color functions into a DISPLAY-domain cube (what Photoshop's Color
   * Lookup expects): grid input is sRGB-encoded, decoded to linear, run through
   * fns, re-encoded and clamped to [0, 1].
   */
  L.bakeDisplayCube = function (fns, size, title) {
    size = size || 33;
    var data = new Float32Array(size * size * size * 3), c = new Float64Array(3), p = 0;
    for (var b = 0; b < size; b++) for (var g = 0; g < size; g++) for (var r = 0; r < size; r++) {
      c[0] = C.srgbToLinear(r / (size - 1)); c[1] = C.srgbToLinear(g / (size - 1)); c[2] = C.srgbToLinear(b / (size - 1));
      for (var k = 0; k < fns.length; k++) fns[k](c);
      data[p++] = U.clamp01(C.linearToSrgb(c[0]));
      data[p++] = U.clamp01(C.linearToSrgb(c[1]));
      data[p++] = U.clamp01(C.linearToSrgb(c[2]));
    }
    return { kind: '3d', size: size, data: data, domainMin: [0, 0, 0], domainMax: [1, 1, 1], title: title || 'ChimeraFX Look' };
  };

  /**
   * Serialises a cube to .cube text: a 3D cube (what Photoshop's Color Lookup, After Effects,
   * Final Cut and Photopea read), a 1D table, or a Resolve-style 1D shaper + 3D cube.
   */
  L.serializeCube = function (cube) {
    var out = [];
    function num(v, k, dflt) { var x = v && isFinite(v[k]) ? +v[k] : dflt; return x === Math.round(x) ? x.toFixed(1) : String(x); }
    function triple(v, dflt) { return num(v, 0, dflt) + ' ' + num(v, 1, dflt) + ' ' + num(v, 2, dflt); }
    function rows(D, count) {
      for (var i = 0; i < count; i += 3) out.push(D[i].toFixed(6) + ' ' + D[i + 1].toFixed(6) + ' ' + D[i + 2].toFixed(6));
    }
    out.push('# Created with ' + LS.NAME + ' ' + LS.VERSION);
    // One line, one quoted string: line breaks and other control characters become spaces,
    // double quotes apostrophes.
    var title = String(cube.title || '').split(/[\u0000-\u001f\u007f]+/).join(' ').replace(/"/g, "'").trim();
    out.push('TITLE "' + (title || 'ChimeraFX Look') + '"');
    var sh = cube.shaper && cube.shaper.data ? cube.shaper : null;
    if (sh) {
      // Resolve's layout; an input range is one pair for all three channels (red's is written).
      out.push('LUT_1D_SIZE ' + sh.size);
      out.push('LUT_1D_INPUT_RANGE ' + num(sh.domainMin, 0, 0) + ' ' + num(sh.domainMax, 0, 1));
      out.push('LUT_3D_SIZE ' + cube.size);
      out.push('LUT_3D_INPUT_RANGE ' + num(cube.domainMin, 0, 0) + ' ' + num(cube.domainMax, 0, 1));
      rows(sh.data, sh.size * 3);
      rows(cube.data, cube.size * cube.size * cube.size * 3);
      return out.join('\n') + '\n';
    }
    out.push((cube.kind === '1d' ? 'LUT_1D_SIZE ' : 'LUT_3D_SIZE ') + cube.size);
    out.push('DOMAIN_MIN ' + triple(cube.domainMin, 0));
    out.push('DOMAIN_MAX ' + triple(cube.domainMax, 1));
    rows(cube.data, cube.data.length);
    return out.join('\n') + '\n';
  };

  // Compact storage of LUT payloads inside look JSON: base64 of uint16-quantized
  // values in [0, 1] (scaled by 65535). Works in browsers, UXP and Node.
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function bytesToB64(bytes) {
    var out = '', i;
    for (i = 0; i + 2 < bytes.length; i += 3) {
      var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    }
    var rem = bytes.length - i;
    if (rem === 1) { var n1 = bytes[i] << 16; out += B64[(n1 >> 18) & 63] + B64[(n1 >> 12) & 63] + '=='; }
    else if (rem === 2) { var n2 = (bytes[i] << 16) | (bytes[i + 1] << 8); out += B64[(n2 >> 18) & 63] + B64[(n2 >> 12) & 63] + B64[(n2 >> 6) & 63] + '='; }
    return out;
  }
  function b64ToBytes(str) {
    var lookup = {}, i;
    for (i = 0; i < 64; i++) lookup[B64[i]] = i;
    str = String(str).replace(/[^A-Za-z0-9+/]/g, '');
    var bytes = new Uint8Array(Math.floor(str.length * 3 / 4)), p = 0;
    for (i = 0; i + 3 < str.length + 3; i += 4) {
      var a = lookup[str[i]], b = lookup[str[i + 1]], c = lookup[str[i + 2]], d = lookup[str[i + 3]];
      if (a === undefined || b === undefined) break;
      var n = (a << 18) | (b << 12) | ((c || 0) << 6) | (d || 0);
      if (p < bytes.length) bytes[p++] = (n >> 16) & 255;
      if (c !== undefined && p < bytes.length) bytes[p++] = (n >> 8) & 255;
      if (d !== undefined && p < bytes.length) bytes[p++] = n & 255;
    }
    return bytes.subarray(0, p);
  }
  L.bytesToBase64 = bytesToB64;
  L.base64ToBytes = b64ToBytes;

  /**
   * Value range of a packed payload: null = the classic [0, 1] (values outside are
   * clamped), else [lo, hi]. `spec` is 'auto' (the data's own range, widened to
   * include [0, 1]), an explicit [lo, hi], or anything else for the classic range.
   */
  function packRange(D, spec) {
    var lo = 0, hi = 1;
    if (spec === 'auto') {
      for (var i = 0; i < D.length; i++) { var v = D[i]; if (v < lo) lo = v; else if (v > hi) hi = v; }   // NaN is skipped
    } else if (spec && spec.length === 2 && isFinite(spec[0]) && isFinite(spec[1]) && +spec[1] > +spec[0]) {
      lo = +spec[0]; hi = +spec[1];
    }
    return lo === 0 && hi === 1 ? null : [lo, hi];
  }
  /** A stored range if it is usable, else null (= [0, 1]). */
  function storedRange(r) {
    return r && r.length === 2 && typeof r[0] === 'number' && typeof r[1] === 'number' && isFinite(r[0]) && isFinite(r[1]) && r[1] > r[0] ? r : null;
  }
  function packValues(D, range) {
    var bytes = new Uint8Array(D.length * 2), lo = range ? range[0] : 0, k = range ? 1 / (range[1] - range[0]) : 1;
    for (var i = 0; i < D.length; i++) {
      var v = Math.round(U.clamp01((D[i] - lo) * k) * 65535);
      bytes[i * 2] = v & 255; bytes[i * 2 + 1] = v >> 8;
    }
    return bytesToB64(bytes);
  }
  function unpackValues(b64, range) {
    var bytes = b64ToBytes(b64 || ''), n = bytes.length >> 1, data = new Float32Array(n), i;
    if (!range) {
      for (i = 0; i < n; i++) data[i] = (bytes[i * 2] | (bytes[i * 2 + 1] << 8)) / 65535;
    } else {
      var lo = range[0], k = (range[1] - range[0]) / 65535;
      for (i = 0; i < n; i++) data[i] = lo + (bytes[i * 2] | (bytes[i * 2 + 1] << 8)) * k;
    }
    return data;
  }

  /**
   * Packs a parsed cube for JSON storage: { kind, size, title, domainMin, domainMax, b64 }
   * plus `range: [lo, hi]` when opts.range ('auto' or [lo, hi]) widens the stored range
   * beyond [0, 1], and `shaper: { size, domainMin, domainMax, b64, range? }` for a
   * Resolve-style shaper (always stored with its own range). Without opts the output is
   * exactly the classic format, which every version reads.
   */
  L.packCube = function (cube, opts) {
    var range = packRange(cube.data, opts && opts.range);
    var out = { kind: cube.kind, size: cube.size, title: cube.title || '', domainMin: cube.domainMin, domainMax: cube.domainMax, b64: packValues(cube.data, range) };
    if (range) out.range = range;
    var sh = cube.shaper;
    if (sh && sh.data && sh.data.length) {
      var sr = packRange(sh.data, 'auto');
      out.shaper = { size: sh.size, domainMin: sh.domainMin, domainMax: sh.domainMax, b64: packValues(sh.data, sr) };
      if (sr) out.shaper.range = sr;
    }
    return out;
  };
  /** Inverse of packCube (also accepts an already-unpacked cube). */
  L.unpackCube = function (packed) {
    if (!packed) return null;
    if (packed.data && packed.data.length) return packed;
    var out = { kind: packed.kind || '3d', size: packed.size, title: packed.title, domainMin: packed.domainMin || [0, 0, 0], domainMax: packed.domainMax || [1, 1, 1],
      data: unpackValues(packed.b64, storedRange(packed.range)) };
    var sh = packed.shaper;
    if (sh && typeof sh === 'object') {
      out.shaper = { size: sh.size, domainMin: sh.domainMin || [0, 0, 0], domainMax: sh.domainMax || [1, 1, 1],
        data: sh.data && sh.data.length ? sh.data : unpackValues(sh.b64, storedRange(sh.range)) };
    }
    return out;
  };
})(globalThis.ChimeraFX);


/* ---- engine/src/core/72-lutlib.js ---- */
/*
 * ChimeraFX engine — built-in LUT library (LS.lutLibrary) and camera log conversions
 * (LS.camlog).
 *
 * Built-in LUTs are small recipes evaluated at runtime, not baked tables. A look stores
 * only a reference in the `lut` tool's `lut` param,
 *     { builtin: 'teal-dusk', v: 1, title: 'Teal Dusk' }        (about 50 bytes)
 * and the tool runs the recipe exactly, at any precision. LS.lutLibrary.toCube(id, size)
 * bakes any entry into a display-domain .cube for other apps (Photoshop's Color Lookup,
 * After Effects, Final Cut, PhotoCraft, Photopea).
 *
 * Entries are registered by engine/src/luts/*.js:
 *   { id, v, name, category, kind: 'creative' | 'camera', description, and exactly one of
 *       recipe: [[toolType, params], ...]   color tools, run in order (params as in a look)
 *       build:  function () -> fn(c)        a pure color fn (linear RGB in/out, mutating c)
 *       camera: { curve, gamut }            LS.camlog ids: log frame grab -> Rec.709 display }
 *
 * Versions: an id@v never changes what it renders once shipped. A recipe that has to
 * change is registered again as v + 1 (the registry is append-only), so saved looks keep
 * rendering as they were made. Recipes follow the maths of the tools they use, so
 * tests/lut-library.test.mjs pins every id@v with golden values: a tool change that moves
 * one must either be accepted on purpose or ship with the old id@v frozen as data.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;
  var LR = 0.2126, LG = 0.7152, LB = 0.0722;

  // ---------------------------------------------------------------------------
  // LS.camlog — camera log curves and gamuts, from each vendor's published formulas.
  // Every curve maps scene-linear reflectance x (0.18 = 18% grey card) to the curve's
  // signal and back. `legalRange: true` marks curves whose published formula is written
  // in 10-bit code values / 1023 (black at code 64 = 0 IRE); a frame grab with video
  // levels expanded to full range holds (code - 64) / 876 for those, which
  // grabToLinear() undoes. The other curves are written in that full-range signal already.
  // ---------------------------------------------------------------------------
  var CL = LS.camlog = {};
  var log10 = Math.log10, log2 = Math.log2, pow = Math.pow;

  function curve(id, name, legalRange, encode, decode) {
    return Object.freeze({ id: id, name: name, legalRange: legalRange, encode: encode, decode: decode });
  }

  var CURVES = {};
  // Sony S-Log3 (technical summary for S-Gamut3.Cine/S-Log3 and S-Gamut3/S-Log3).
  CURVES.slog3 = curve('slog3', 'S-Log3', true,
    function (x) { return x >= 0.01125 ? (420 + log10((x + 0.01) / 0.19) * 261.5) / 1023 : (x * (171.2102946929 - 95) / 0.01125 + 95) / 1023; },
    function (y) { return y >= 171.2102946929 / 1023 ? pow(10, (y * 1023 - 420) / 261.5) * 0.19 - 0.01 : (y * 1023 - 95) * 0.01125 / (171.2102946929 - 95); });
  // ARRI LogC3, EI 800, scene-linear parameters.
  (function () {
    var cut = 0.010591, a = 5.555556, b = 0.052272, c = 0.247190, d = 0.385537, e = 5.367655, f = 0.092809;
    CURVES.logc3 = curve('logc3', 'LogC3 (EI 800)', false,
      function (x) { return x > cut ? c * log10(a * x + b) + d : e * x + f; },
      function (t) { return t > e * cut + f ? (pow(10, (t - d) / c) - b) / a : (t - f) / e; });
  })();
  // ARRI LogC4.
  (function () {
    var a = (pow(2, 18) - 16) / 117.45, b = (1023 - 95) / 1023, c = 95 / 1023;
    var s = (7 * Math.LN2 * pow(2, 7 - 14 * c / b)) / (a * b), t = (pow(2, 14 * (-c / b) + 6) - 64) / a;
    CURVES.logc4 = curve('logc4', 'LogC4', false,
      function (x) { return x >= t ? (log2(a * x + 64) - 6) / 14 * b + c : (x - t) / s; },
      function (E) { return E >= 0 ? (pow(2, 14 * (E - c) / b + 6) - 64) / a : E * s + t; });
  })();
  // Panasonic V-Log (V-Log/V-Gamut reference manual).
  CURVES.vlog = curve('vlog', 'V-Log', true,
    function (x) { return x < 0.01 ? 5.6 * x + 0.125 : 0.241514 * log10(x + 0.00873) + 0.598206; },
    function (y) { return y < 0.181 ? (y - 0.125) / 5.6 : pow(10, (y - 0.598206) / 0.241514) - 0.00873; });
  // Canon Log 3, v1 form (signal in IRE; the v1.2 code-value form is the same curve,
  // (v1 * 876 + 64) / 1023). The formula's input is reflectance / 0.9.
  CURVES.clog3 = curve('clog3', 'Canon Log 3', false,
    function (X) {
      var x = X / 0.9;
      if (x < -0.014) return -0.42889912 * log10(-x * 14.98325 + 1) + 0.07623209;
      if (x <= 0.014) return 2.3069815 * x + 0.073059361;
      return 0.42889912 * log10(x * 14.98325 + 1) + 0.069886632;
    },
    function (y) {
      var x;
      if (y < 0.04076162) x = -(pow(10, (0.07623209 - y) / 0.42889912) - 1) / 14.98325;
      else if (y <= 0.105357102) x = (y - 0.073059361) / 2.3069815;
      else x = (pow(10, (y - 0.069886632) / 0.42889912) - 1) / 14.98325;
      return x * 0.9;
    });
  // Apple Log (Apple Log profile white paper).
  (function () {
    var R0 = -0.05641088, Rt = 0.01, cc = 47.28711236, beta = 0.00964052, gamma = 0.08550479, delta = 0.69336945;
    var Pt = cc * (Rt - R0) * (Rt - R0);
    CURVES.applelog = curve('applelog', 'Apple Log', false,
      function (x) { return x >= Rt ? gamma * log2(x + beta) + delta : (x >= R0 ? cc * (x - R0) * (x - R0) : 0); },
      function (P) { return P >= Pt ? pow(2, (P - delta) / gamma) - beta : (P > 0 ? Math.sqrt(P / cc) + R0 : R0); });
  })();
  // Blackmagic Film Generation 5.
  (function () {
    var A = 0.08692876065491224, B = 0.005494072432257808, Cc = 0.5300133392291939, D = 8.283605932402494, E = 0.09246575342465753;
    var cut = D * 0.005 + E;
    CURVES.bmdfilm5 = curve('bmdfilm5', 'Blackmagic Film Gen 5', false,
      function (x) { return x < 0.005 ? D * x + E : A * Math.log(x + B) + Cc; },
      function (y) { return y < cut ? (y - E) / D : Math.exp((y - Cc) / A) - B; });
  })();
  // DJI D-Log (D-Log/D-Gamut white paper; its decode constants are the published ones).
  CURVES.dlog = curve('dlog', 'D-Log', false,
    function (x) { return x <= 0.0078 ? 6.025 * x + 0.0929 : log10(x * 0.9892 + 0.0108) * 0.256663 + 0.584555; },
    function (y) { return y <= 0.14 ? (y - 0.0929) / 6.025 : (pow(10, 3.89616 * y - 2.27752) - 0.0108) / 0.9892; });
  // F-Log2 (F-Log2 Data Sheet Ver.1.1: 10-bit code 95 / 400 / 570 at 0 / 18 / 90 % reflectance).
  (function () {
    var cut1 = 0.000889, cut2 = 0.100686685370811, a = 5.555556, b = 0.064829, c = 0.245281, d = 0.384316, e = 8.799461, f = 0.092864;
    CURVES.flog2 = curve('flog2', 'F-Log2', true,
      function (x) { return x >= cut1 ? c * log10(a * x + b) + d : e * x + f; },
      function (y) { return y >= cut2 ? pow(10, (y - d) / c) / a - b / a : (y - f) / e; });
  })();
  CL.curves = Object.freeze(CURVES);

  // Gamuts: CIE xy primaries (R, G, B) and white point.
  var D65 = [0.3127, 0.3290];
  function gamut(id, name, primaries, white) { return Object.freeze({ id: id, name: name, primaries: primaries, white: white || D65 }); }
  CL.gamuts = Object.freeze({
    rec709: gamut('rec709', 'Rec.709', [[0.64, 0.33], [0.30, 0.60], [0.15, 0.06]]),
    sgamut3cine: gamut('sgamut3cine', 'S-Gamut3.Cine', [[0.766, 0.275], [0.225, 0.800], [0.089, -0.087]]),
    sgamut3: gamut('sgamut3', 'S-Gamut3', [[0.730, 0.280], [0.140, 0.855], [0.100, -0.050]]),
    awg3: gamut('awg3', 'ARRI Wide Gamut 3', [[0.6840, 0.3130], [0.2210, 0.8480], [0.0861, -0.1020]]),
    awg4: gamut('awg4', 'ARRI Wide Gamut 4', [[0.7347, 0.2653], [0.1424, 0.8576], [0.0991, -0.0308]]),
    vgamut: gamut('vgamut', 'V-Gamut', [[0.730, 0.280], [0.165, 0.840], [0.100, -0.030]]),
    cinemagamut: gamut('cinemagamut', 'Cinema Gamut', [[0.740, 0.270], [0.170, 1.140], [0.080, -0.100]]),
    rec2020: gamut('rec2020', 'Rec.2020', [[0.708, 0.292], [0.170, 0.797], [0.131, 0.046]]),
    bmdwg5: gamut('bmdwg5', 'Blackmagic Wide Gamut Gen 5', [[0.7177215, 0.3171181], [0.2280410, 0.8615690], [0.1005841, -0.0820452]], [0.3127170, 0.3290312]),
    dgamut: gamut('dgamut', 'D-Gamut', [[0.71, 0.31], [0.21, 0.88], [0.09, -0.08]]),
    fgamut: gamut('fgamut', 'F-Gamut', [[0.708, 0.292], [0.170, 0.797], [0.131, 0.046]])
  });

  function inv3(m) {
    var a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g = m[6], h = m[7], i = m[8];
    var A = e * i - f * h, B = -(d * i - f * g), Cc = d * h - e * g, det = a * A + b * B + c * Cc;
    return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
      B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
      Cc / det, -(a * h - b * g) / det, (a * e - b * d) / det];
  }
  function mul3(A, B) {
    var M = [];
    for (var r = 0; r < 3; r++) for (var c = 0; c < 3; c++) M.push(A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]);
    return M;
  }
  /** Normalized primary matrix (linear RGB -> CIE XYZ, Y of white = 1) of a gamut. */
  function npm(gm) {
    function xyz(p) { return [p[0] / p[1], 1, (1 - p[0] - p[1]) / p[1]]; }
    var R = xyz(gm.primaries[0]), G = xyz(gm.primaries[1]), B = xyz(gm.primaries[2]), W = xyz(gm.white);
    var P = [R[0], G[0], B[0], R[1], G[1], B[1], R[2], G[2], B[2]], Pi = inv3(P);
    var S = [Pi[0] * W[0] + Pi[1] * W[1] + Pi[2] * W[2], Pi[3] * W[0] + Pi[4] * W[1] + Pi[5] * W[2], Pi[6] * W[0] + Pi[7] * W[1] + Pi[8] * W[2]];
    return [P[0] * S[0], P[1] * S[1], P[2] * S[2], P[3] * S[0], P[4] * S[1], P[5] * S[2], P[6] * S[0], P[7] * S[1], P[8] * S[2]];
  }
  var matMemo = Object.create(null);
  /**
   * 3x3 matrix (row-major) from a gamut's linear RGB to linear Rec.709 / sRGB. Rows are
   * normalized so white maps to exactly (1, 1, 1) (absorbs white points a hair off D65).
   */
  CL.matrixTo709 = function (gamutId) {
    if (matMemo[gamutId]) return matMemo[gamutId].slice();
    var gm = Object.prototype.hasOwnProperty.call(CL.gamuts, gamutId) ? CL.gamuts[gamutId] : null;
    if (!gm) return null;
    var M = mul3(inv3(npm(CL.gamuts.rec709)), npm(gm));
    for (var r = 0; r < 3; r++) {
      var s = M[r * 3] + M[r * 3 + 1] + M[r * 3 + 2];
      M[r * 3] /= s; M[r * 3 + 1] /= s; M[r * 3 + 2] /= s;
    }
    matMemo[gamutId] = M;
    return M.slice();
  };

  function curveOf(id) { return Object.prototype.hasOwnProperty.call(CURVES, id) ? CURVES[id] : null; }
  /** Frame-grab value v (display 0..1, video levels expanded to full range) -> scene-linear reflectance. */
  CL.grabToLinear = function (curveId, v) {
    var cv = curveOf(curveId);
    if (!cv) return NaN;
    v = v > 0 ? (v < 1 ? v : 1) : 0;
    return cv.decode(cv.legalRange ? (v * 876 + 64) / 1023 : v);
  };
  /** Inverse of grabToLinear (for tests and tools): reflectance -> frame-grab value. */
  CL.linearToGrab = function (curveId, x) {
    var cv = curveOf(curveId);
    if (!cv) return NaN;
    var y = cv.encode(x);
    return cv.legalRange ? (y * 1023 - 64) / 876 : y;
  };

  /**
   * Color fn (linear in -> linear out) that turns a frame grab of log footage into Rec.709
   * display color like the rest of the app: the pixel's display value is the log signal
   * (clamped to 0..1) -> decode -> gamut -> Rec.709 -> negative channels pulled toward
   * luma (hue and luma kept) -> the Film Stock tool's 'Neutral Negative' rendering
   * (18% grey -> display 0.46, a soft shoulder for the highlights).
   */
  CL.toDisplayFn = function (curveId, gamutId) {
    var cv = curveOf(curveId), M = CL.matrixTo709(gamutId);
    if (!cv) throw new Error('camlog: unknown curve ' + curveId);
    if (!M) throw new Error('camlog: unknown gamut ' + gamutId);
    var film = LS.getTool && LS.getTool('filmStock');
    if (!film || !film.color) throw new Error('camlog: the filmStock tool is not loaded');
    var render = film.color(LS.params.normalize(film, { stock: 'neutral', strength: 1, exposure: 0 }), Object.create(LS.makeContext(1000, 1000)));
    var dec = cv.decode, legal = cv.legalRange, s = [0, 0, 0];
    var m0 = M[0], m1 = M[1], m2 = M[2], m3 = M[3], m4 = M[4], m5 = M[5], m6 = M[6], m7 = M[7], m8 = M[8];
    return function (c) {
      for (var k = 0; k < 3; k++) {
        var v = C.linearToSrgb(c[k]);
        v = v > 0 ? (v < 1 ? v : 1) : 0;
        s[k] = dec(legal ? (v * 876 + 64) / 1023 : v);
      }
      var r = m0 * s[0] + m1 * s[1] + m2 * s[2], g = m3 * s[0] + m4 * s[1] + m5 * s[2], b = m6 * s[0] + m7 * s[1] + m8 * s[2];
      var Y = LR * r + LG * g + LB * b, t = 1;
      if (!(Y > 0)) Y = 0;
      if (r < 0) t = Math.min(t, Y / (Y - r));
      if (g < 0) t = Math.min(t, Y / (Y - g));
      if (b < 0) t = Math.min(t, Y / (Y - b));
      if (t < 1) { r = Y + (r - Y) * t; g = Y + (g - Y) * t; b = Y + (b - Y) * t; }
      c[0] = r; c[1] = g; c[2] = b;
      render(c);
    };
  };

  // ---------------------------------------------------------------------------
  // LS.lutLibrary — the registry.
  // ---------------------------------------------------------------------------
  var LIB = LS.lutLibrary = {};
  LIB.CATEGORIES = Object.freeze(['Film Print', 'Cinematic', 'Soft & Vintage', 'Mono', 'Camera Log']);
  LIB.KINDS = Object.freeze(['creative', 'camera']);
  LIB.MAX_NAME = 40;
  LIB.DEFAULT_CUBE_SIZE = 33;
  var ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

  var recs = Object.create(null);    // 'id@v' -> { entry, recipe, build, camera, fns }
  var byId = Object.create(null);    // id -> [entry, ...] ascending v
  var idOrder = [];                  // ids in first-registration order

  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.keys(o).forEach(function (k) { deepFreeze(o[k]); });
    }
    return o;
  }
  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  /**
   * Registers a built-in LUT (see the file header for the entry shape). Throws on an
   * invalid entry or a duplicate id@v. `version` is accepted as an alias of `v`.
   */
  LIB.register = function (def) {
    if (!def || typeof def !== 'object') throw new Error('lutLibrary.register: expected an entry object');
    var id = def.id, v = def.v !== undefined ? def.v : def.version;
    var where = 'lutLibrary.register(' + JSON.stringify(id) + '): ';
    if (typeof id !== 'string' || !ID_RE.test(id) || id.length > 48) throw new Error(where + 'id must be lowercase a-z / 0-9 words joined by "-", at most 48 characters');
    if (typeof v !== 'number' || !(v >= 1) || v !== Math.floor(v)) throw new Error(where + 'v must be an integer >= 1');
    if (recs[id + '@' + v]) throw new Error(where + id + '@' + v + ' is already registered (a shipped id@v never changes: register v + 1)');
    if (typeof def.name !== 'string' || !def.name.trim() || def.name.length > LIB.MAX_NAME) throw new Error(where + 'name must be 1-' + LIB.MAX_NAME + ' characters');
    if (LIB.CATEGORIES.indexOf(def.category) < 0) throw new Error(where + 'category must be one of ' + LIB.CATEGORIES.join(', '));
    if (LIB.KINDS.indexOf(def.kind) < 0) throw new Error(where + 'kind must be ' + LIB.KINDS.join(' or '));
    if (typeof def.description !== 'string' || def.description.trim().length < 30) throw new Error(where + 'description must be a sentence (30+ characters)');
    var count = (def.recipe !== undefined ? 1 : 0) + (def.build !== undefined ? 1 : 0) + (def.camera !== undefined ? 1 : 0);
    if (count !== 1) throw new Error(where + 'give exactly one of recipe, build or camera');
    if ((def.kind === 'camera') !== (def.camera !== undefined)) throw new Error(where + "kind 'camera' goes with a camera spec, and only with one");
    if ((def.kind === 'camera') !== (def.category === 'Camera Log')) throw new Error(where + "camera entries, and only those, go in 'Camera Log'");
    var rec = { entry: null, recipe: null, build: null, camera: null, fns: null };
    var entry = { id: id, v: v, name: def.name, category: def.category, kind: def.kind, description: def.description };
    if (def.recipe !== undefined) {
      if (!Array.isArray(def.recipe) || !def.recipe.length) throw new Error(where + 'recipe must be a non-empty list of [toolType, params]');
      def.recipe.forEach(function (step, i) {
        if (!Array.isArray(step) || typeof step[0] !== 'string' || !step[0] ||
            (step[1] !== undefined && (step[1] === null || typeof step[1] !== 'object' || Array.isArray(step[1])))) {
          throw new Error(where + 'recipe step ' + i + ' must be [toolType, params]');
        }
      });
      rec.recipe = deepFreeze(def.recipe.map(function (s) { return [s[0], U.deepClone(s[1] || {})]; }));
      entry.recipe = rec.recipe;
    } else if (def.build !== undefined) {
      if (typeof def.build !== 'function') throw new Error(where + 'build must be a function returning a color fn');
      rec.build = def.build;
    } else {
      var cam = def.camera;
      if (!cam || !curveOf(cam.curve) || !own(CL.gamuts, cam.gamut)) throw new Error(where + 'camera needs a known LS.camlog curve and gamut');
      rec.camera = { curve: cam.curve, gamut: cam.gamut };
      entry.camera = Object.freeze({ curve: cam.curve, gamut: cam.gamut });
    }
    rec.entry = Object.freeze(entry);
    recs[id + '@' + v] = rec;
    if (!byId[id]) { byId[id] = []; idOrder.push(id); }
    byId[id].push(rec.entry);
    byId[id].sort(function (a, b) { return a.v - b.v; });
    return rec.entry;
  };

  /** Entry id@v (the latest version when v is omitted), or null. Entries are frozen. */
  LIB.get = function (id, v) {
    if (v === undefined || v === null) return LIB.latest(id);
    var rec = typeof id === 'string' ? recs[id + '@' + v] : null;
    return rec ? rec.entry : null;
  };
  /** Newest registered version of `id`, or null. */
  LIB.latest = function (id) {
    var list = typeof id === 'string' && own(byId, id) ? byId[id] : null;
    return list ? list[list.length - 1] : null;
  };
  /** Every registered version of `id`, oldest first. */
  LIB.versions = function (id) { return typeof id === 'string' && own(byId, id) ? byId[id].slice() : []; };

  /**
   * The latest version of every built-in, grouped by category in CATEGORIES order (stable
   * within a category). opts: { category, kind } filters.
   */
  LIB.list = function (opts) {
    opts = opts || {};
    var out = [];
    idOrder.forEach(function (id, i) {
      var e = LIB.latest(id);
      if (opts.category && e.category !== opts.category) return;
      if (opts.kind && e.kind !== opts.kind) return;
      out.push({ e: e, i: i });
    });
    out.sort(function (a, b) { return (LIB.CATEGORIES.indexOf(a.e.category) - LIB.CATEGORIES.indexOf(b.e.category)) || (a.i - b.i); });
    return out.map(function (x) { return x.e; });
  };
  /** Categories that hold at least one built-in, in CATEGORIES order. */
  LIB.categories = function () {
    var used = {};
    idOrder.forEach(function (id) { used[LIB.latest(id).category] = true; });
    return LIB.CATEGORIES.filter(function (c) { return used[c]; });
  };

  /** True for a built-in reference ({ builtin: 'id', ... }) as stored in a look. */
  LIB.isRef = function (value) {
    return !!value && typeof value === 'object' && typeof value.builtin === 'string' && value.builtin.length > 0;
  };
  /**
   * Reference to store in a look: { builtin, v, title }. `id` may also be an entry; v
   * defaults to the latest version. Null for an unknown id@v.
   */
  LIB.ref = function (id, v) {
    if (id && typeof id === 'object') { if (v === undefined) v = id.v; id = id.id; }
    var e = LIB.get(id, v);
    return e ? { builtin: e.id, v: e.v, title: e.name } : null;
  };

  function hasPayload(value) {
    return (typeof value.b64 === 'string' && value.b64.length > 0) || !!(value.data && value.data.length);
  }
  var recipeCtx = null;
  /** The color fns of a record, compiled once per id@v. Throws if a tool is missing. */
  function compile(rec) {
    if (rec.fns) return rec.fns;
    var fns = [];
    if (rec.recipe) {
      if (!recipeCtx) recipeCtx = LS.makeContext(1000, 1000, { quality: 'final' });
      rec.recipe.forEach(function (step) {
        var def = LS.getTool(step[0]);
        if (!def) throw new Error('lutLibrary: ' + rec.entry.id + ' needs the ' + step[0] + ' tool, which is not loaded');
        if (def.kind !== 'color') throw new Error('lutLibrary: ' + rec.entry.id + ': ' + step[0] + ' is not a color tool');
        var p = LS.params.normalize(def, step[1]);
        if (def.isIdentity && def.isIdentity(p)) return;
        var tctx = Object.create(recipeCtx);
        tctx.seed = 0;
        fns.push(def.color(p, tctx));
      });
    } else if (rec.build) {
      var f = rec.build();
      fns = typeof f === 'function' ? [f] : f;
      if (!Array.isArray(fns) || !fns.every(function (x) { return typeof x === 'function'; })) throw new Error('lutLibrary: ' + rec.entry.id + ': build() must return a color fn');
    } else {
      fns = [CL.toDisplayFn(rec.camera.curve, rec.camera.gamut)];
    }
    rec.fns = fns;
    return fns;
  }

  /**
   * What a `lut` param value renders with: { entry, fns, exact } or null.
   *  1. the exact id@v                                   -> exact: true
   *  2. not available but the value embeds a cube (b64)  -> null (the lut tool renders the copy)
   *  3. a newer v than this build has, or no valid v     -> the latest version, exact: false
   *  4. anything else (unknown id, a tool not loaded)    -> null ("Missing LUT")
   * A plain id string resolves like ref(id). `fns` are shared: call them, never change them.
   */
  LIB.resolve = function (value) {
    var ref = typeof value === 'string' ? LIB.ref(value) : value;
    if (!LIB.isRef(ref) || !own(byId, ref.builtin)) return null;
    var v = Number(ref.v), pinned = v >= 1 && v === Math.floor(v);
    var rec = pinned ? recs[ref.builtin + '@' + v] : null, exact = !!rec;
    if (!rec) {
      if (hasPayload(ref)) return null;
      var top = LIB.latest(ref.builtin);
      if (pinned && v < top.v) return null;
      rec = recs[top.id + '@' + top.v];
    }
    var fns;
    try { fns = compile(rec); } catch (e) { return null; }
    return { entry: rec.entry, fns: fns, exact: exact };
  };

  /**
   * UI status of a `lut` param value: { state, entry, title }.
   *  'none'      no LUT
   *  'builtin'   a built-in this build has (entry = what renders)
   *  'newer'     made with a newer version of the built-in; renders with this build's latest
   *  'fallback'  a built-in this build lacks, rendered from the cube embedded in the value
   *  'missing'   a built-in this build lacks and no embedded cube: renders as no LUT
   *  'custom'    a loaded .cube (packed or unpacked cube object; validity not checked)
   */
  LIB.describe = function (value) {
    if (value === null || value === undefined || value === '') return { state: 'none', entry: null, title: '' };
    if (!LIB.isRef(value)) return { state: 'custom', entry: null, title: value && typeof value.title === 'string' ? value.title : '' };
    var res = LIB.resolve(value);
    if (res) return { state: Number(value.v) > res.entry.v ? 'newer' : 'builtin', entry: res.entry, title: res.entry.name };
    var title = typeof value.title === 'string' && value.title ? value.title : value.builtin;
    return { state: hasPayload(value) ? 'fallback' : 'missing', entry: null, title: title };
  };

  /**
   * Bakes a built-in (id, ref or entry) into a display-domain 3D cube
   * ({ kind, size, data, domainMin, domainMax, title }) for LS.lut.serializeCube. size
   * defaults to 33 (After Effects reads up to 64). Null when it cannot be resolved.
   */
  LIB.toCube = function (idOrRef, size) {
    var ref = idOrRef && typeof idOrRef === 'object' && !LIB.isRef(idOrRef) && typeof idOrRef.id === 'string' ? LIB.ref(idOrRef) : idOrRef;
    var res = LIB.resolve(ref);
    if (!res) return null;
    var n = Math.round(Number(size) || LIB.DEFAULT_CUBE_SIZE);
    n = n < 2 ? 2 : (n > 129 ? 129 : n);
    return LS.lut.bakeDisplayCube(res.fns, n, res.entry.name);
  };
  /** .cube file text of a built-in (see toCube), or null. */
  LIB.toCubeText = function (idOrRef, size) {
    var cube = LIB.toCube(idOrRef, size);
    return cube ? LS.lut.serializeCube(cube) : null;
  };

  /**
   * A `lut` value for look files that travel to other builds: a built-in reference plus a
   * baked copy of its cube ({ builtin, v, title, kind, size, domainMin, domainMax, b64 }),
   * so a build without this id@v still renders it (rule 2 of resolve). Anything else, or a
   * reference this build cannot resolve exactly, is returned unchanged.
   */
  LIB.portable = function (value, size) {
    var res = LIB.isRef(value) && !hasPayload(value) ? LIB.resolve(value) : null;
    if (!res || !res.exact) return value;
    var out = LS.lut.packCube(LIB.toCube(value, size || LIB.DEFAULT_CUBE_SIZE));
    out.builtin = value.builtin; out.v = res.entry.v; out.title = typeof value.title === 'string' && value.title ? value.title : res.entry.name;
    return out;
  };
  /**
   * The bare reference { builtin, v, title } when this build renders the value's id@v
   * exactly (drops a portable copy before a look goes to XMP, My Looks or undo history);
   * anything else is returned unchanged.
   */
  LIB.compact = function (value) {
    var res = LIB.isRef(value) ? LIB.resolve(value) : null;
    if (!res || !res.exact) return value;
    return { builtin: value.builtin, v: res.entry.v, title: typeof value.title === 'string' && value.title ? value.title : res.entry.name };
  };
})(globalThis.ChimeraFX);


/* ---- engine/src/core/80-registry.js ---- */
/*
 * ChimeraFX engine — stages, tool registry and parameter schemas.
 *
 * A look's passes are chains of tool instances placed in five "home" stages that
 * follow light from the scene to the final print:
 *   Subject -> Matte -> Lens -> Camera -> Post
 * plus a sixth stage, Top (`any: true`), that takes ANY tool: the look's one
 * global Top group, applied last on the finished look at full strength (see
 * 95-look.js and 90-pipeline.js).
 *
 * Whether a tool may sit in a stage is answered by LS.stageAllows(def, stage)
 * (home stages from def.stages, plus every `any` stage); LS.allowedStages(def)
 * lists them. def.stages keeps meaning "home stages" and never contains 'top'.
 *
 * Tool definition contract (see docs/ENGINE.md for the full spec):
 * {
 *   type: 'exposure',              // unique id, lowerCamelCase
 *   name: 'Exposure',              // UI label
 *   group: 'Light',                // tool-library group (UI)
 *   stages: ['subject', 'camera', 'post'],   // home stages (where it may be placed besides Top)
 *   defaultStage: 'subject',
 *   description: 'One sentence for tooltips.',
 *   icon: 'sun',                   // icon key the UI understands (optional)
 *   params: [ ParamSpec, ... ],
 *   // exactly one of:
 *   color(params, ctx) -> fn(c)    // pure per-pixel op on linear RGB c=[r,g,b] (mutate in place). LUT-baked.
 *   spatial(img, params, ctx)      // anything that needs neighbours/position; mutates img (LS.Image) in place
 *   // optional:
 *   isIdentity(params) -> bool     // true when the tool would do nothing (skipped)
 *   summary(params) -> string      // short text for the chain chip, e.g. "+0.5 stops"
 *   upgrade(raw) -> raw            // maps params saved by an older build (a key replaced by
 *                                  // others) to the current keys, before LS.params.normalize
 * }
 *
 * ParamSpec: { key, label, type, default, min, max, step, unit, options, hint, advanced, showIf, gradient }
 *   type: 'number' | 'bool' | 'choice' | 'color' (hex) | 'wheel' ({angle, amount})
 *         | 'curve' ({master,r,g,b} point lists) | 'point' ({x,y} 0..1) | 'lut' (packed cube) | 'text'
 *   showIf: { key, equals | notEquals | in: [...] }  (UI hint only)
 *   gradient: ['#hex', ...]  a number slider's track, the colors spread evenly from min to max (UI hint only)
 */
(function (LS) {
  'use strict';
  var U = LS.util;

  LS.STAGES = [
    { id: 'subject', label: 'Subject', description: 'The scene itself: exposure, color and contrast of what is in front of the camera.' },
    { id: 'matte', label: 'Matte', description: 'Filters in front of the lens: gradients, photo filters, diffusion and haze.' },
    { id: 'lens', label: 'Lens', description: 'Optical character: vignetting, edge softness, distortion and aberration.' },
    { id: 'camera', label: 'Camera', description: 'The capture medium: film stock, grain, streaks and shutter effects.' },
    { id: 'post', label: 'Post', description: 'Finishing: color grading, LUTs, print emulation and letterbox.' },
    { id: 'top', label: 'Top', any: true, description: 'Above everything else: takes any tool and applies it last, on the finished look, at full strength.' }
  ];
  LS.STAGE_INDEX = {};
  LS.STAGES.forEach(function (s, i) { LS.STAGE_INDEX[s.id] = i; });
  /** The regular stages a tool can call home (every stage except the `any` ones), in chain order. */
  LS.HOME_STAGES = LS.STAGES.filter(function (s) { return !s.any; }).map(function (s) { return s.id; });

  /** True if a tool with definition `def` may be placed in `stage`: one of its home stages, or an `any` stage (Top). */
  LS.stageAllows = function (def, stage) {
    var i = LS.STAGE_INDEX[stage];
    if (!def || i === undefined) return false;
    return LS.STAGES[i].any === true || (def.stages || []).indexOf(stage) >= 0;
  };
  /** Every stage `def` may be placed in: its home stages (def.stages, default first), then the `any` stages. */
  LS.allowedStages = function (def) {
    var home = (def && def.stages) || [];
    return home.concat(LS.STAGES.filter(function (s) { return s.any && home.indexOf(s.id) < 0; }).map(function (s) { return s.id; }));
  };

  var tools = Object.create(null);
  var order = [];

  function validParamType(t) {
    return ['number', 'bool', 'choice', 'color', 'wheel', 'curve', 'point', 'lut', 'text'].indexOf(t) >= 0;
  }

  LS.registerTool = function (def) {
    if (!def || !def.type) throw new Error('registerTool: missing type');
    if (!def.color === !def.spatial) throw new Error('registerTool(' + def.type + '): define exactly one of color() or spatial()');
    def.params = def.params || [];
    def.params.forEach(function (p) {
      if (!p.key || !validParamType(p.type)) throw new Error('registerTool(' + def.type + '): bad param ' + JSON.stringify(p));
    });
    // Home stages only: Top ('any') takes every tool anyway, and no tool defaults to it.
    def.stages = (def.stages && def.stages.length ? def.stages : LS.HOME_STAGES)
      .filter(function (s) { return LS.HOME_STAGES.indexOf(s) >= 0; });
    if (!def.stages.length) def.stages = LS.HOME_STAGES.slice();
    def.defaultStage = def.defaultStage && def.stages.indexOf(def.defaultStage) >= 0 ? def.defaultStage : def.stages[0];
    def.kind = def.color ? 'color' : 'spatial';
    def.name = def.name || def.type;
    def.group = def.group || 'Other';
    if (!(def.type in tools)) order.push(def.type);
    tools[def.type] = def;
    return def;
  };

  LS.getTool = function (type) { return tools[type] || null; };
  LS.listTools = function () { return order.map(function (t) { return tools[t]; }); };
  /** Tools that may be placed in `stage` (every tool for Top). */
  LS.toolsForStage = function (stage) {
    return LS.listTools().filter(function (d) { return LS.stageAllows(d, stage); });
  };

  var P = LS.params = {};

  function defaultFor(spec) {
    var d = spec.default;
    switch (spec.type) {
      case 'number': return U.finite(d, U.finite(spec.min, 0));
      case 'bool': return !!d;
      case 'choice': return d !== undefined ? d : (spec.options && spec.options.length ? spec.options[0].value : null);
      case 'color': return typeof d === 'string' ? d : '#808080';
      case 'wheel': return { angle: U.finite(d && d.angle, 0), amount: U.finite(d && d.amount, 0) };
      case 'curve': return U.deepClone(d) || { master: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] };
      case 'point': return { x: U.finite(d && d.x, 0.5), y: U.finite(d && d.y, 0.5) };
      case 'lut': return d || null;
      case 'text': return d === undefined ? '' : String(d);
    }
    return d;
  }

  P.defaults = function (def) {
    var out = {};
    def.params.forEach(function (spec) { out[spec.key] = defaultFor(spec); });
    return out;
  };

  function normalizeValue(spec, v) {
    if (v === undefined || v === null) return defaultFor(spec);
    switch (spec.type) {
      case 'number': {
        var n = Number(v);
        if (!isFinite(n)) return defaultFor(spec);
        if (typeof spec.min === 'number') n = Math.max(spec.min, n);
        if (typeof spec.max === 'number') n = Math.min(spec.max, n);
        return n;
      }
      case 'bool': return !!v;
      case 'choice': {
        if (!spec.options) return v;
        for (var i = 0; i < spec.options.length; i++) if (spec.options[i].value === v) return v;
        return defaultFor(spec);
      }
      case 'color': return /^#?[0-9a-fA-F]{6}$/.test(String(v)) ? (String(v).charAt(0) === '#' ? String(v) : '#' + v).toLowerCase() : defaultFor(spec);
      case 'wheel': return { angle: U.wrapDeg(U.finite(v.angle, 0)), amount: U.clamp(U.finite(v.amount, 0), 0, 1) };
      case 'curve': {
        var d = defaultFor(spec), out = {};
        ['master', 'r', 'g', 'b'].forEach(function (ch) {
          out[ch] = Array.isArray(v[ch]) ? LS.curves.sanitize(v[ch]) : d[ch] || [[0, 0], [1, 1]];
        });
        return out;
      }
      case 'point': return { x: U.clamp(U.finite(v.x, 0.5), -0.5, 1.5), y: U.clamp(U.finite(v.y, 0.5), -0.5, 1.5) };
      case 'lut': return v;
      case 'text': return String(v);
    }
    return v;
  }

  /** Returns a complete, range-checked params object for `def`. */
  P.normalize = function (def, params) {
    var out = {};
    params = params || {};
    if (typeof def.upgrade === 'function') params = def.upgrade(params) || params;
    def.params.forEach(function (spec) { out[spec.key] = normalizeValue(spec, params[spec.key]); });
    return out;
  };

  /** Human-readable value for a number param (used by UI + summaries). */
  P.format = function (spec, v) {
    if (spec.type !== 'number') return String(v);
    var dec = spec.step >= 1 ? 0 : (spec.step >= 0.1 ? 1 : 2);
    var s = Number(v).toFixed(dec);
    if (spec.unit === 'stops' && v > 0) s = '+' + s;
    return s + (spec.unit && spec.unit !== 'x' ? (spec.unit === '%' || spec.unit === '°' ? '' : ' ') + spec.unit : '');
  };
})(globalThis.ChimeraFX);


/* ---- engine/src/core/85-blend.js ---- */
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


/* ---- engine/src/core/90-pipeline.js ---- */
/*
 * ChimeraFX engine — compiling and running looks.
 *
 *   ctx      = LS.makeContext(width, height, { quality, lutSize, sourceWidth, sourceHeight, hdr })
 *   program  = LS.compileLook(look, ctx)       // a whole look: passes, compositing, Top
 *   image    = LS.runLook(program, src, opts)  // LS.runLookAsync: yields, progress, cancel
 *   image    = LS.render(src, look, opts)      // compileLook + runLook (LS.renderAsync)
 *   session  = new LS.Session(previewImage)   // cached, incremental re-rendering for UIs
 *
 *   LS.compile(chain, ctx) and LS.runProgram(program, src, opts) compile / run ONE chain (a
 *   pass, or a version 1 look; given a version 2 look, LS.compile takes passes[0]).
 *
 * How a look renders (docs/ENGINE.md, "Passes and Top"):
 *  1. Passes: every effective pass runs its chain on the original image (source 'original',
 *     and always the bottom effective pass) or on the composite of the passes below it
 *     ('previous'), and is composited over them with its opacity and blend mode in display
 *     space (LS.blend). SDR clamps to [0, 1]; opts.hdr (Photoshop 32-bit) keeps values above 1.
 *  2. Top: when the Top group has active tools, the composite is first blended toward the
 *     original by the look's strength and clipped (the 'flatten' step; linear light and no
 *     clipping with hdr), then the Top tools run on it at 100%, and the encoder uses strength
 *     1 (LS.look.encodeStrength). Without active Top tools strength stays an encode-time blend
 *     (LS.image.toInterleaved / toRGBA8 with original + strength), exactly as in version 1.
 *  A look with at most one effective pass at 100% Normal compiles to a plain chain whose
 *  steps, cache keys and pixels are identical to version 1 ('chain' programs).
 *
 * Images returned from a Session are cached and MUST be treated as read-only.
 */
(function (LS) {
  'use strict';
  var U = LS.util;

  /**
   * Rendering context shared by all tools.
   *  unit      = half-diagonal in pixels; express sizes as fractions of it
   *  scale     = width / sourceWidth (< 1 when rendering a preview proxy)
   *  hdr       = composite passes with headroom above 1 (Photoshop 32-bit documents)
   */
  LS.makeContext = function (width, height, opts) {
    opts = opts || {};
    var quality = opts.quality || 'final';
    var halfDiag = 0.5 * Math.sqrt(width * width + height * height);
    var sw = opts.sourceWidth || width, sh = opts.sourceHeight || height;
    return {
      width: width,
      height: height,
      aspect: width / height,
      halfDiag: halfDiag,
      unit: halfDiag,
      quality: quality,
      lutSize: opts.lutSize || (quality === 'preview' ? 41 : 65),
      sourceWidth: sw,
      sourceHeight: sh,
      scale: width / sw,
      seed: 0,
      cacheKeyBase: opts.cacheKeyBase || '',
      hdr: !!opts.hdr
    };
  };

  function key64(str) {
    return LS.util.hashString(str).toString(36) + LS.util.hashString(str + '\u0001').toString(36);
  }
  // Cache key of the source image a program starts from.
  function baseKey(ctx) {
    return 'src:' + (ctx.cacheKeyBase || '') + ':' + ctx.width + 'x' + ctx.height + ':' + ctx.lutSize + (ctx.hdr ? ':hdr' : '');
  }

  // Tools (in run order) -> steps; consecutive color tools share one LUT step.
  function compileSteps(tools, ctx) {
    var steps = [], group = null;
    for (var i = 0; i < tools.length; i++) {
      var t = tools[i];
      if (!t || t.enabled === false) continue;
      var def = LS.getTool(t.type);
      if (!def) continue;
      var params = LS.params.normalize(def, t.params);
      if (def.isIdentity && def.isIdentity(params)) continue;
      var tctx = Object.create(ctx);
      tctx.seed = LS.noise.seedFrom(t.id || t.type);
      tctx.toolId = t.id;
      tctx.stage = t.stage;
      var tkey = t.type + ':' + key64(U.stableStringify(params)) + ':' + tctx.seed;
      if (def.kind === 'color') {
        if (!group) { group = { kind: 'color', fns: [], keys: [], tools: [] }; steps.push(group); }
        group.fns.push(def.color(params, tctx));
        group.keys.push(tkey);
        group.tools.push(t);
      } else {
        group = null;
        steps.push({ kind: 'spatial', def: def, params: params, ctx: tctx, tool: t, key: tkey });
      }
    }
    return steps;
  }
  function ownKey(st) {
    if (st.kind === 'color') return 'C[' + st.keys.join('|') + ']';
    if (st.kind === 'flatten') return 'F[' + st.strength + (st.linear ? ':lin' : '') + ']';
    return 'S[' + st.key + ']';
  }
  // A one-chain program; cumulative cache keys start from `base`.
  function chainProgram(steps, ctx, base) {
    var cum = base, flattened = false;
    for (var s = 0; s < steps.length; s++) {
      var st = steps[s];
      st.ownKey = ownKey(st);
      cum = key64(cum + '>' + st.ownKey);
      st.cumKey = cum;
      if (st.kind === 'flatten') flattened = true;
    }
    return { kind: 'chain', steps: steps, ctx: ctx, flattened: flattened, outKey: cum };
  }
  function passLabel(look, p) {
    return (p && p.name) || 'Pass ' + (LS.look.passIndex(look, p && p.id) + 1);
  }

  /**
   * Compiles one chain (a pass or a version 1 look; a version 2 look -> its passes[0]) into
   * executable steps: { kind: 'chain', steps, ctx, flattened: false, outKey }. Top tools are
   * not treated specially here: render whole looks with LS.compileLook.
   */
  LS.compile = function (chain, ctx) {
    return chainProgram(compileSteps(LS.look.orderedTools(LS.look.chainOf(chain)), ctx), ctx, baseKey(ctx));
  };

  /**
   * Compiles a whole look (v1 or v2). Returns one of:
   *  { kind: 'chain', steps, ctx, flattened, strength, outKey, passId }
   *     at most one effective pass at 100% Normal: that pass's steps, then (Top active) a
   *     { kind: 'flatten', strength, linear } step and the Top steps. Without Top the steps
   *     and keys equal LS.compile of that pass.
   *  { kind: 'passes', ctx, passes: [ { id, pass, name, index, input: 'original'|'previous',
   *     blend, opacity, program, contentKey, compKey } ], compositeKey,
   *     tail: { kind: 'chain', steps: [flatten, ...Top steps] or [] }, flattened, strength, outKey }
   * contentKey identifies a pass's rendered content (its program's last key; a 'previous'
   * pass's keys also cover the composite below it); compKey the composite up to that pass.
   *  opts.flatten: add the flatten step even without active Top tools (Session.renderBefore)
   */
  LS.compileLook = function (look, ctx, opts) {
    opts = opts || {};
    var K = LS.look;
    var s = U.clamp01(U.finite(look && look.strength, 1));
    var base = baseKey(ctx);
    var eff = K.effectivePasses(look);
    var topSteps = compileSteps(K.topTools(look), ctx);
    topSteps.forEach(function (st) { st.labelPrefix = 'Top · '; });
    var flatten = topSteps.length > 0 || !!opts.flatten;
    var tail = flatten ? [{ kind: 'flatten', strength: s, linear: !!ctx.hdr }].concat(topSteps) : [];
    var prog;
    if (eff.length === 0 || (eff.length === 1 && K.passOpacity(eff[0]) >= 1 && K.passBlend(eff[0]) === 'normal')) {
      prog = chainProgram((eff.length ? compileSteps(K.passTools(eff[0]), ctx) : []).concat(tail), ctx, base);
      prog.strength = s;
      prog.passId = eff.length ? eff[0].id : null;
      return prog;
    }
    var passes = [], comp = base;
    for (var k = 0; k < eff.length; k++) {
      var p = eff[k];
      var input = k > 0 && K.passSource(p) === 'previous' ? 'previous' : 'original';
      var program = chainProgram(compileSteps(K.passTools(p), ctx), ctx, input === 'previous' ? base + '|in:' + comp : base);
      var blend = K.passBlend(p), opacity = K.passOpacity(p);
      comp = key64(comp + '>' + program.outKey + '#' + blend + '@' + opacity);
      passes.push({
        id: p.id, pass: p, name: passLabel(look, p), index: k, input: input, blend: blend, opacity: opacity,
        program: program, contentKey: program.outKey, compKey: comp
      });
    }
    var compositeKey = 'cmp:' + comp;
    var tailProg = chainProgram(tail, ctx, compositeKey);
    return {
      kind: 'passes', ctx: ctx, passes: passes, compositeKey: compositeKey, tail: tailProg,
      flattened: flatten, strength: s, outKey: tailProg.outKey
    };
  };

  /** Small LRU cache keyed by strings. */
  function LRU(max) { this.max = max || 16; this.map = new Map(); }
  LRU.prototype.get = function (k) {
    if (!this.map.has(k)) return undefined;
    var v = this.map.get(k); this.map.delete(k); this.map.set(k, v); return v;
  };
  LRU.prototype.set = function (k, v) {
    if (this.map.has(k)) this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  };
  LRU.prototype.clear = function () { this.map.clear(); };
  LS.LRU = LRU;

  function lutFor(step, size, lutCache) {
    var k = step.ownKey + '@' + size;
    var lut = lutCache ? lutCache.get(k) : undefined;
    if (!lut) {
      lut = LS.lut.bake(step.fns, size);
      if (lutCache) lutCache.set(k, lut);
    }
    return lut;
  }

  function stepWeight(st) { return st.kind === 'spatial' ? 2 : 1; }
  function stepsWeight(program) {
    var w = 0;
    for (var i = 0; i < program.steps.length; i++) w += stepWeight(program.steps[i]);
    return w;
  }
  function stepLabel(st, prefix) {
    return (st.labelPrefix || prefix || '') + (st.kind === 'color' ? 'Color' : (st.kind === 'flatten' ? 'Strength' : st.def.name));
  }
  function flattenIndex(program) {
    for (var i = 0; i < program.steps.length; i++) if (program.steps[i].kind === 'flatten') return i;
    return -1;
  }

  /**
   * The original image a render blends toward: an LS.Image, the interleaved source pixels
   * { data, components, bitDepth, maxValue, linear }, or a bare typed array with
   * opts.originalFormat { components, bitDepth, maxValue, linear }.
   */
  function originalOf(opts) {
    var o = opts && opts.original;
    if (!o) return null;
    if (o instanceof LS.Image) return o;
    if (ArrayBuffer.isView(o)) {
      var f = opts.originalFormat || {};
      return { data: o, components: f.components, bitDepth: f.bitDepth, maxValue: f.maxValue, linear: !!f.linear };
    }
    return o.data ? o : null;
  }

  function runStepSync(st, img, original, ctx, lutCache) {
    if (st.kind === 'color') LS.lut.apply(lutFor(st, ctx.lutSize, lutCache), img.rgb, 0, img.width * img.height);
    else if (st.kind === 'flatten') LS.image.flatten(img, original, st.strength, { linear: st.linear });
    else st.def.spatial(img, st.params, st.ctx);
  }

  // Runs a 'chain' program synchronously (see LS.runProgram).
  function runChain(program, src, opts) {
    var steps = program.steps, ctx = program.ctx, cache = opts.cache;
    var img = src, start = 0, owned = !!opts.inPlace;
    if (cache) {
      for (var i = steps.length - 1; i >= 0; i--) {
        var hit = cache.get(steps[i].cumKey);
        if (hit) { img = hit; start = i + 1; owned = false; break; }
      }
    }
    // The flatten step blends toward the untouched source: keep a copy if steps before it
    // would overwrite src in place (hosts avoid the copy by passing opts.original).
    var fi = flattenIndex(program), original = null;
    if (fi >= start && steps[fi].strength < 1) {
      original = originalOf(opts);
      if (!original) original = opts.inPlace && !cache && fi > start ? src.clone() : src;
    }
    var total = 0, done = 0, s;
    for (s = 0; s < steps.length; s++) total += stepWeight(steps[s]);
    for (s = 0; s < start; s++) done += stepWeight(steps[s]);
    for (s = start; s < steps.length; s++) {
      var st = steps[s];
      // Cached images are shared: copy before mutating. With no cache we only copy once.
      if (!owned || cache) { img = img.clone(); owned = true; }
      runStepSync(st, img, original, ctx, opts.lutCache);
      if (cache) cache.set(st.cumKey, img);
      done += stepWeight(st);
      if (opts.onProgress) opts.onProgress(total ? done / total : 1, stepLabel(st, opts.labelPrefix));
    }
    if (img === src && !opts.inPlace) img = src.clone();
    return img;
  }

  function defaultYield() { return new Promise(function (r) { setTimeout(r, 0); }); }
  function cancelCheck(opts) {
    return function () {
      if (opts.isCancelled && opts.isCancelled()) { var e = new Error('cancelled'); e.cancelled = true; throw e; }
    };
  }

  // Async variant of runChain (see LS.runProgramAsync).
  function runChainAsync(program, src, opts) {
    var steps = program.steps, ctx = program.ctx;
    var yieldFn = opts.yieldFn || defaultYield;
    var fi = flattenIndex(program), original = null;
    if (fi >= 0 && steps[fi].strength < 1) original = originalOf(opts) || (opts.inPlace && fi > 0 ? src.clone() : src);
    var img = opts.inPlace ? src : src.clone();
    var band = Math.max(1, (opts.bandPixels || 1 << 20));
    var total = stepsWeight(program), done = 0, s = 0;
    function report(label, frac) { if (opts.onProgress) opts.onProgress(total ? Math.min(1, frac) : 1, label); }
    var checkCancel = cancelCheck(opts);

    function runStep() {
      if (s >= steps.length) return Promise.resolve(img);
      checkCancel();
      var st = steps[s], label = stepLabel(st, opts.labelPrefix);
      if (st.kind === 'color' || st.kind === 'flatten') {
        // Pixel-wise steps run in bands, yielding in between.
        var n = img.width * img.height, rows = Math.max(1, Math.floor(band / img.width)), pos = 0;
        var lut = st.kind === 'color' ? lutFor(st, ctx.lutSize, opts.lutCache) : null;
        var loop = function () {
          checkCancel();
          var end;
          if (lut) {
            end = Math.min(n, pos + band);
            LS.lut.apply(lut, img.rgb, pos, end);
          } else {
            var y0 = pos / img.width, y1 = Math.min(img.height, y0 + rows);
            LS.image.flatten(img, original, st.strength, { linear: st.linear, rowStart: y0, rowEnd: y1 });
            end = y1 * img.width;
          }
          pos = end;
          report(label, (done + stepWeight(st) * pos / n) / total);
          if (pos < n) return yieldFn().then(loop);
          done += stepWeight(st); s++;
          return yieldFn().then(runStep);
        };
        return loop();
      }
      report(label, done / total);
      return yieldFn().then(function () {
        checkCancel();
        st.def.spatial(img, st.params, st.ctx);
        done += stepWeight(st); s++;
        report(label, done / total);
        return yieldFn().then(runStep);
      });
    }
    return Promise.resolve().then(runStep);
  }

  // --- passes ------------------------------------------------------------------
  // Whether a passes program reads the original after the bottom pass started.
  function needsOriginal(prog) {
    for (var k = 1; k < prog.passes.length; k++) if (prog.passes[k].input === 'original') return true;
    return prog.flattened && prog.strength < 1;
  }
  // Progress weights: 1 to prepare (encode the original), each pass's steps + 1 to blend it, the tail.
  function passesWeight(prog) {
    var w = 1 + stepsWeight(prog.tail);
    prog.passes.forEach(function (it) { w += stepsWeight(it.program) + 1; });
    return w;
  }
  function passPrefix(prog, k) { return 'Pass ' + (k + 1) + '/' + prog.passes.length + ' · '; }

  // Puts the original (O) back into the work image, decoded exactly like the source was.
  function loadOriginal(work, orig, O, withAlpha) {
    var n = work.width * work.height;
    if (orig && !(orig instanceof LS.Image)) {
      LS.image.fromInterleaved(orig.data, work.width, work.height, {
        components: orig.components, bitDepth: orig.bitDepth, maxValue: orig.maxValue, linear: orig.linear, out: work
      });
      if (!withAlpha) work.alpha = null;
      return;
    }
    var from = orig || O;
    work.rgb.set(from.rgb);
    if (withAlpha && from.alpha) {
      if (!work.alpha || work.alpha.length !== n) work.alpha = new Float32Array(n);
      work.alpha.set(from.alpha);
    } else work.alpha = null;
  }

  // State of one passes render: the work image (pass input / output, then the result),
  // the display accumulator and what is needed to restore the original.
  function passesState(prog, src, opts) {
    var orig = originalOf(opts);
    var st = {
      hdr: !!prog.ctx.hdr, w: src.width, h: src.height, n: src.width * src.height,
      orig: orig,
      // No opts.original: keep a pristine copy only if the original is needed again later.
      O: !orig && needsOriginal(prog) ? (opts.inPlace ? src.clone() : src) : null,
      work: opts.inPlace ? src : src.clone(),
      lutCache: opts.lutCache || new LRU(16)
    };
    st.withAlpha = !!st.work.alpha;
    st.accA = st.withAlpha ? new Float32Array(st.work.alpha) : null;
    return st;
  }
  function loadInput(st, it) {
    if (it.input === 'previous') LS.blend.decodeImage(st.acc, st.accA, st.w, st.h, st.hdr, st.work);
    else loadOriginal(st.work, st.orig, st.O, st.withAlpha);
  }

  function runPasses(prog, src, opts) {
    var B = LS.blend, st = passesState(prog, src, opts);
    var total = passesWeight(prog), done = 1, onProgress = opts.onProgress;
    st.acc = B.encodeImage(st.work, null, st.hdr);
    if (onProgress) onProgress(done / total, 'Preparing');
    prog.passes.forEach(function (it, k) {
      if (k > 0) loadInput(st, it);
      var pw = stepsWeight(it.program), d0 = done, prefix = passPrefix(prog, k);
      runChain(it.program, st.work, {
        inPlace: true, lutCache: st.lutCache, labelPrefix: prefix,
        onProgress: onProgress ? function (f, label) { onProgress((d0 + f * pw) / total, label); } : null
      });
      B.layer(st.acc, st.accA, st.work, null, it.blend, it.opacity, 0, st.n, st.hdr);
      done = d0 + pw + 1;
      if (onProgress) onProgress(done / total, prefix + 'Blending');
    });
    B.decodeImage(st.acc, st.accA, st.w, st.h, st.hdr, st.work);
    st.acc = null;
    if (prog.tail.steps.length) {
      var d1 = done, tw = stepsWeight(prog.tail);
      runChain(prog.tail, st.work, {
        inPlace: true, lutCache: st.lutCache, original: st.orig || st.O,
        onProgress: onProgress ? function (f, label) { onProgress((d1 + f * tw) / total, label); } : null
      });
    }
    if (onProgress) onProgress(1, 'Done');
    return st.work;
  }

  function runPassesAsync(prog, src, opts) {
    var B = LS.blend, yieldFn = opts.yieldFn || defaultYield, checkCancel = cancelCheck(opts);
    var band = Math.max(1, (opts.bandPixels || 1 << 20));
    var total = passesWeight(prog), done = 0, st = null, k = 0;
    function report(frac, label) { if (opts.onProgress) opts.onProgress(Math.min(1, frac), label); }
    // Runs fn(start, end) over all pixels in bands, yielding (and checking cancel) in between.
    function banded(fn, d0, label) {
      var pos = 0;
      function loop() {
        checkCancel();
        var end = Math.min(st.n, pos + band);
        fn(pos, end);
        pos = end;
        report((d0 + pos / st.n) / total, label);
        if (pos < st.n) return yieldFn().then(loop);
        return null;
      }
      return loop();
    }
    function nextPass() {
      checkCancel();
      if (k >= prog.passes.length) return finish();
      var it = prog.passes[k], pw = stepsWeight(it.program), d0 = done, prefix = passPrefix(prog, k);
      if (k > 0) loadInput(st, it);
      return runChainAsync(it.program, st.work, {
        inPlace: true, lutCache: st.lutCache, yieldFn: yieldFn, bandPixels: band, isCancelled: opts.isCancelled,
        labelPrefix: prefix, onProgress: function (f, label) { report((d0 + f * pw) / total, label); }
      }).then(function () {
        return banded(function (a, b) { B.layer(st.acc, st.accA, st.work, null, it.blend, it.opacity, a, b, st.hdr); }, d0 + pw, prefix + 'Blending');
      }).then(function () {
        done = d0 + pw + 1; k++;
        return yieldFn().then(nextPass);
      });
    }
    function finish() {
      B.decodeImage(st.acc, st.accA, st.w, st.h, st.hdr, st.work);
      st.acc = null;
      if (!prog.tail.steps.length) { report(1, 'Done'); return st.work; }
      var d0 = done, tw = stepsWeight(prog.tail);
      return runChainAsync(prog.tail, st.work, {
        inPlace: true, lutCache: st.lutCache, original: st.orig || st.O, yieldFn: yieldFn, bandPixels: band,
        isCancelled: opts.isCancelled, onProgress: function (f, label) { report((d0 + f * tw) / total, label); }
      }).then(function () { report(1, 'Done'); return st.work; });
    }
    return Promise.resolve().then(function () {
      checkCancel();
      st = passesState(prog, src, opts);
      st.acc = st.hdr ? new Float32Array(st.n * 3) : new Uint16Array(st.n * 3);
      return banded(function (a, b) { B.encodeImage(st.work, st.acc, st.hdr, a, b); }, 0, 'Preparing');
    }).then(function () { done = 1; return nextPass(); });
  }

  /**
   * Runs a compiled program (LS.compileLook or LS.compile) synchronously.
   *  opts.inPlace   mutate `src` (final renders; saves memory) and return it
   *  opts.original  what the flatten step and 'original' passes restore from when `src` is
   *                 rendered in place: the interleaved source pixels { data, components,
   *                 bitDepth, maxValue, linear } (re-decoded into the work image: no copy) or
   *                 an LS.Image. Without it an in-place render clones the source when needed.
   *  opts.cache     LRU of intermediate images (keyed by cumulative step key; chain programs)
   *  opts.lutCache  LRU of baked LUTs
   *  opts.onProgress(fraction, label)
   */
  LS.runLook = function (program, src, opts) {
    opts = opts || {};
    return program && program.kind === 'passes' ? runPasses(program, src, opts) : runChain(program, src, opts);
  };
  LS.runProgram = function (program, src, opts) { return LS.runLook(program, src, opts); };

  /**
   * Async variant for big final renders: yields to the host between steps and between row
   * bands of pixel-wise work (LUTs, compositing, the flatten step), reports progress
   * (labels like 'Pass 2/4 · Glow') and supports cancellation via opts.isCancelled() (the
   * promise rejects with an Error whose .cancelled is true). Same options as LS.runLook,
   * plus yieldFn and bandPixels.
   */
  LS.runLookAsync = function (program, src, opts) {
    opts = opts || {};
    return program && program.kind === 'passes' ? runPassesAsync(program, src, opts) : runChainAsync(program, src, opts);
  };
  LS.runProgramAsync = function (program, src, opts) { return LS.runLookAsync(program, src, opts); };

  /** Compile + run a whole look (final quality unless opts.quality says otherwise; opts.hdr for 32-bit). */
  LS.render = function (src, look, opts) {
    opts = opts || {};
    var ctx = LS.makeContext(src.width, src.height, opts);
    return LS.runLook(LS.compileLook(look, ctx), src, opts);
  };
  LS.renderAsync = function (src, look, opts) {
    opts = opts || {};
    var ctx = LS.makeContext(src.width, src.height, opts);
    return LS.runLookAsync(LS.compileLook(look, ctx), src, opts);
  };

  // --- layers --------------------------------------------------------------------
  /**
   * Compiles a look for LS.renderLayersAsync: one item per pass that gets a layer
   * (LS.look.layerPasses), bottom to top, and the Top tail ([flatten, ...Top steps], or null
   * without active Top tools). An item's input is the original unless it reads the passes below
   * ('previous') and an effective pass lies below it: exactly the inputs LS.compileLook gives the
   * effective passes, so the layers composite to the look.
   */
  function compileLayers(look, ctx) {
    var K = LS.look, base = baseKey(ctx);
    var eff = K.effectivePasses(look), items = [], below = 0;
    K.layerPasses(look).forEach(function (p, i) {
      var effective = eff.indexOf(p) >= 0;
      items.push({
        id: p.id || null, pass: p, name: passLabel(look, p), index: i, effective: effective,
        input: below > 0 && K.passSource(p) === 'previous' ? 'previous' : 'original',
        blend: K.passBlend(p), opacity: K.passOpacity(p), visible: p.enabled !== false,
        program: chainProgram(compileSteps(K.passTools(p), ctx), ctx, base)
      });
      if (effective) below++;
    });
    var s = U.clamp01(U.finite(look && look.strength, 1));
    var topSteps = compileSteps(K.topTools(look), ctx);
    topSteps.forEach(function (st) { st.labelPrefix = 'Top · '; });
    var tail = topSteps.length ? chainProgram([{ kind: 'flatten', strength: s, linear: !!ctx.hdr }].concat(topSteps), ctx, base + '|top') : null;
    return { ctx: ctx, items: items, tail: tail, strength: s };
  }

  /**
   * Renders a look as separate layers, for hosts that composite them themselves (Photoshop's
   * "Passes as separate layers", docs/ENGINE.md "Layers"):
   *  - one layer per pass with an active tool (LS.look.layerPasses), bottom to top, holding the
   *    pass's chain run on its input (the original, or for source 'previous' the composite of the
   *    effective passes below it): what the pass lays down before its opacity and blend mode.
   *    Layered over the original in order, each with its pass's opacity and blend mode (hidden
   *    for a turned-off pass), they composite to LS.render's passes, in display space;
   *  - when Top has active tools, one Top layer: the Top tools run on that composite blended
   *    toward the original by the strength (the flatten step). It goes on top at 100% and covers
   *    what is under it.
   * Strength is in no layer: it fades the passes as a whole (in Photoshop, the original above
   * them at 1 − strength), so encode every layer at strength 1.
   * opts: as LS.renderAsync (quality, hdr, inPlace, original, lutCache, yieldFn, bandPixels,
   * onProgress, isCancelled), plus onLayer(layer) -> optional Promise, called once per layer,
   * bottom to top, with { kind: 'pass' | 'top', index, count, id, name, pass, blend, opacity,
   * visible, effective, input, image }. `image` (an LS.Image, the work image) may only be read,
   * and only until the promise onLayer returned settles. Resolves { passes, top, strength }.
   */
  LS.renderLayersAsync = function (src, look, opts) {
    opts = opts || {};
    var B = LS.blend, yieldFn = opts.yieldFn || defaultYield, checkCancel = cancelCheck(opts);
    var band = Math.max(1, (opts.bandPixels || 1 << 20));
    var plan = compileLayers(look, LS.makeContext(src.width, src.height, opts));
    var items = plan.items, tail = plan.tail, hdr = !!plan.ctx.hdr;
    var count = items.length + (tail ? 1 : 0), w = src.width, h = src.height, n = w * h;
    var orig = originalOf(opts);
    // The original is read again by an item after the first one that starts from it, and by
    // the flatten step below 100%; the composite only when something reads it.
    var needOrig = items.some(function (it, k) { return k > 0 && it.input === 'original'; }) || (!!tail && plan.strength < 1);
    var needAcc = !!tail || items.some(function (it) { return it.input === 'previous'; });
    var O = !orig && needOrig ? (opts.inPlace ? src.clone() : src) : null;
    var work = opts.inPlace ? src : src.clone();
    var withAlpha = !!work.alpha;
    var lutCache = opts.lutCache || new LRU(16);
    var acc = null, accA = null;
    var total = (needAcc ? 1 : 0) + (tail ? stepsWeight(tail) + 1 : 0), done = 0, k = 0;
    items.forEach(function (it) { total += stepsWeight(it.program) + 1 + (needAcc && it.effective ? 1 : 0); });
    function report(frac, label) { if (opts.onProgress) opts.onProgress(total ? Math.min(1, frac) : 1, label); }
    function banded(fn, d0, label) {
      var pos = 0;
      function loop() {
        checkCancel();
        var end = Math.min(n, pos + band);
        fn(pos, end);
        pos = end;
        report((d0 + pos / n) / total, label);
        if (pos < n) return yieldFn().then(loop);
        return null;
      }
      return loop();
    }
    function emit(layer) {
      report(done / total, (layer.kind === 'top' ? 'Top' : layer.name) + ' · Writing');
      return Promise.resolve(opts.onLayer ? opts.onLayer(layer) : null).then(function () { checkCancel(); });
    }
    function nextItem() {
      checkCancel();
      if (k >= items.length) return finish();
      var it = items[k], pw = stepsWeight(it.program), d0 = done, prefix = 'Layer ' + (k + 1) + '/' + count + ' · ';
      if (k > 0) {
        if (it.input === 'previous') B.decodeImage(acc, accA, w, h, hdr, work);
        else loadOriginal(work, orig, O, withAlpha);
      }
      return runChainAsync(it.program, work, {
        inPlace: true, lutCache: lutCache, yieldFn: yieldFn, bandPixels: band, isCancelled: opts.isCancelled,
        labelPrefix: prefix, onProgress: function (f, label) { report((d0 + f * pw) / total, label); }
      }).then(function () {
        done = d0 + pw;
        return emit({
          kind: 'pass', index: k, count: count, id: it.id, name: it.name, pass: it.pass, blend: it.blend, opacity: it.opacity,
          visible: it.visible, effective: it.effective, input: it.input, image: work
        });
      }).then(function () {
        done += 1;
        if (!(needAcc && it.effective)) return null;
        return Promise.resolve(banded(function (a, b) { B.layer(acc, accA, work, null, it.blend, it.opacity, a, b, hdr); }, done, prefix + 'Blending'))
          .then(function () { done += 1; });
      }).then(function () { k++; return yieldFn().then(nextItem); });
    }
    function summary() { return { passes: items.length, top: !!tail, strength: plan.strength }; }
    function finish() {
      if (!tail) { report(1, 'Done'); return summary(); }
      B.decodeImage(acc, accA, w, h, hdr, work);
      acc = null;
      var d0 = done, tw = stepsWeight(tail);
      return runChainAsync(tail, work, {
        inPlace: true, lutCache: lutCache, original: orig || O, yieldFn: yieldFn, bandPixels: band,
        isCancelled: opts.isCancelled, onProgress: function (f, label) { report((d0 + f * tw) / total, label); }
      }).then(function () {
        done = d0 + tw;
        return emit({
          kind: 'top', index: items.length, count: count, id: null, name: 'Top', pass: null, blend: 'normal', opacity: 1,
          visible: true, effective: true, input: 'previous', image: work
        });
      }).then(function () { report(1, 'Done'); return summary(); });
    }
    return Promise.resolve().then(function () {
      checkCancel();
      if (!needAcc) return null;
      acc = hdr ? new Float32Array(n * 3) : new Uint16Array(n * 3);
      accA = withAlpha ? new Float32Array(work.alpha) : null;
      return Promise.resolve(banded(function (a, b) { B.encodeImage(work, acc, hdr, a, b); }, 0, 'Preparing')).then(function () { done = 1; });
    }).then(nextItem);
  };

  // --- Session -------------------------------------------------------------------
  /**
   * Interactive rendering session over a (preview-sized) source image.
   *  opts.sourceWidth/sourceHeight: size of the full-resolution original.
   *  opts.maxImages (12): LRU of intermediate step images. A plain chain re-renders only
   *    the steps after the first one whose settings changed; in a multi-pass look only the
   *    focus pass (render opts.focusPassId) keeps its steps here.
   *  opts.maxLuts (48), opts.maxOutputs (3): baked LUTs; multi-pass composites and their final images.
   * Multi-pass looks keep one display-encoded content "slot" per pass (6 bytes/pixel, +4
   * with alpha), valid while the pass's contentKey is unchanged: changing a pass's opacity
   * or blend re-runs no tool, and editing a pass re-runs only that pass and the 'previous'
   * passes above it.
   */
  function Session(source, opts) {
    opts = opts || {};
    this.opts = opts;
    this.cache = new LRU(opts.maxImages || 12);
    this.lutCache = new LRU(opts.maxLuts || 48);
    this.outCache = new LRU(opts.maxOutputs || 3);
    this.slots = new Map();
    this.base = null;
    this.setSource(source, opts.sourceWidth, opts.sourceHeight);
  }
  Session.prototype.setSource = function (source, sourceWidth, sourceHeight) {
    this.source = source;
    this.sourceWidth = sourceWidth || (source && source.width);
    this.sourceHeight = sourceHeight || (source && source.height);
    this.sourceId = U.uid('src');
    this.cache.clear();
    this.outCache.clear();
    this.slots.clear();
    this.base = null;
  };
  Session.prototype.context = function (opts) {
    opts = opts || {};
    return LS.makeContext(this.source.width, this.source.height, {
      quality: 'preview',
      lutSize: opts.lutSize || this.opts.lutSize || 41,
      sourceWidth: this.sourceWidth,
      sourceHeight: this.sourceHeight,
      cacheKeyBase: this.sourceId,
      hdr: !!(opts.hdr || this.opts.hdr)
    });
  };
  /** Drops the content slots of passes that are no longer in `look`. */
  Session.prototype.pruneSlots = function (look) {
    var ids = Object.create(null), dead = [];
    LS.look.passesOf(look).forEach(function (p) { if (p) ids[p.id] = true; });
    this.slots.forEach(function (v, id) { if (!ids[id]) dead.push(id); });
    for (var i = 0; i < dead.length; i++) this.slots.delete(dead[i]);
  };
  // Composites a 'passes' program from the per-pass slots (re-rendering stale ones).
  Session.prototype._composite = function (prog, opts) {
    var B = LS.blend, src = this.source, w = src.width, h = src.height, n = w * h, hdr = !!prog.ctx.hdr;
    if (!this.base || this.base.hdr !== hdr) this.base = { hdr: hdr, disp: B.encodeImage(src, null, hdr) };
    var acc = this.base.disp.slice(), accA = src.alpha ? new Float32Array(src.alpha) : null;
    for (var k = 0; k < prog.passes.length; k++) {
      var it = prog.passes[k], slot = this.slots.get(it.id);
      if (!slot || slot.key !== it.contentKey) {
        var cache = it.id === opts.focusPassId ? this.cache : null, img;
        if (it.input === 'original') img = runChain(it.program, src, { cache: cache, lutCache: this.lutCache });
        else {
          // A focus pass resuming from its cached steps doesn't need its input decoded.
          var resumes = !!cache && it.program.steps.some(function (st) { return cache.map.has(st.cumKey); });
          var input = resumes ? src : B.decodeImage(acc, accA, w, h, hdr);
          img = runChain(it.program, input, { cache: cache, lutCache: this.lutCache, inPlace: !cache });
        }
        slot = { key: it.contentKey, disp: B.encodeImage(img, slot ? slot.disp : null, hdr), alpha: img.alpha ? new Float32Array(img.alpha) : null };
        this.slots.set(it.id, slot);
      }
      B.layer(acc, accA, slot.disp, slot.alpha, it.blend, it.opacity, 0, n, hdr);
      if (opts.onProgress) opts.onProgress((k + 1) / (prog.passes.length + 1), passPrefix(prog, k) + 'Blending');
    }
    return B.decodeImage(acc, accA, w, h, hdr);
  };
  /**
   * Renders the look; the returned image is cached: do not mutate it.
   *  opts.focusPassId  the pass being edited (its intermediate steps are cached)
   *  opts.original     what the flatten step blends toward (default: the session's source);
   *                    the Studio passes its encoded proxy { data: rgba, components: 4, bitDepth: 8 }
   *                    so in-render strength matches the encode-time blend exactly
   *  opts.lutSize, opts.hdr, opts.onProgress
   * Encode the result with LS.look.encodeStrength(look).
   */
  Session.prototype.render = function (look, opts) {
    opts = opts || {};
    var prog = LS.compileLook(look, this.context(opts), opts._flatten ? { flatten: true } : null);
    if (!opts._keepSlots) this.pruneSlots(look);
    var original = originalOf(opts) || this.source;
    if (prog.kind !== 'passes') {
      return runChain(prog, this.source, { cache: this.cache, lutCache: this.lutCache, onProgress: opts.onProgress, original: original });
    }
    var hit = this.outCache.get(prog.outKey);
    if (hit) return hit;
    var composite = this.outCache.get(prog.compositeKey);
    if (!composite) {
      composite = this._composite(prog, opts);
      this.outCache.set(prog.compositeKey, composite);
    }
    if (!prog.tail.steps.length) return composite;
    var out = runChain(prog.tail, composite, { lutCache: this.lutCache, original: original });
    this.outCache.set(prog.outKey, out);
    return out;
  };

  // Where tool `id` sits in run order: { where: 'pass'|'top', passIndex, pass, tools, index }.
  function locateTool(look, id) {
    var K = LS.look, passes = K.passesOf(look), i;
    for (var k = 0; k < passes.length; k++) {
      var tools = K.passTools(passes[k]);
      for (i = 0; i < tools.length; i++) if (tools[i].id === id) return { where: 'pass', passIndex: k, pass: passes[k], tools: tools, index: i };
    }
    var top = K.topTools(look);
    for (i = 0; i < top.length; i++) if (top[i].id === id) return { where: 'top', tools: top, index: i };
    return null;
  }
  function cutOpts(opts, flatten) {
    var o = {};
    for (var k in opts || {}) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
    o._keepSlots = true;
    if (flatten) o._flatten = true;
    return o;
  }
  // A copy of `pass` with other tools, under a separate slot id (the real pass's slot is kept).
  function cutPass(pass, suffix, tools, props) {
    var K = LS.look;
    var p = { id: pass.id + suffix, name: pass.name, enabled: true, opacity: K.passOpacity(pass), blend: K.passBlend(pass), source: K.passSource(pass), tools: tools };
    for (var k in props || {}) if (Object.prototype.hasOwnProperty.call(props, k)) p[k] = props[k];
    return p;
  }

  /**
   * The image tool `toolId` receives as its input (an exclusive cut, e.g. for an eyedropper):
   *  - a tool in a pass: that pass's input (the original, or the composite of the passes
   *    below it for a 'previous' pass above the bottom effective pass) run through the pass's
   *    tools before it; the pass's own opacity, blend and enabled state don't apply;
   *  - a tool in Top: every pass composited, blended toward the original by the strength
   *    (the flatten step, always), then the Top tools before it.
   * Strength is never applied again: encode the result with strength 1. An unknown id renders
   * the whole look. Slots of the real passes are reused and kept.
   */
  Session.prototype.renderBefore = function (look, toolId, opts) {
    var K = LS.look, loc = locateTool(look, toolId);
    if (!loc) return this.render(look, opts);
    var passes = K.passesOf(look);
    if (loc.where === 'top') {
      return this.render({ strength: look.strength, passes: passes, top: { tools: loc.tools.slice(0, loc.index) } }, cutOpts(opts, true));
    }
    var below = passes.slice(0, loc.passIndex);
    var fromBelow = K.passSource(loc.pass) === 'previous' && K.effectivePasses({ passes: below }).length > 0;
    var cut = cutPass(loc.pass, '~before', loc.tools.slice(0, loc.index), { opacity: 1, blend: 'normal', source: fromBelow ? 'previous' : 'original' });
    return this.render({ strength: 1, passes: fromBelow ? below.concat([cut]) : [cut] }, cutOpts(opts, false));
  };

  /**
   * "Solo up to here": the look as if it ended with tool `toolId` (inclusive) — the passes
   * below its pass, its pass cut after the tool (with its own opacity and blend), no Top;
   * for a Top tool, every pass and the Top tools up to it. Strength is applied inside
   * (flatten): encode the result with strength 1. An unknown id renders the whole look.
   */
  Session.prototype.renderUpTo = function (look, toolId, opts) {
    var K = LS.look, loc = locateTool(look, toolId);
    if (!loc) return this.render(look, opts);
    var passes = K.passesOf(look);
    if (loc.where === 'top') {
      return this.render({ strength: look.strength, passes: passes, top: { tools: loc.tools.slice(0, loc.index + 1) } }, cutOpts(opts, true));
    }
    var cut = cutPass(loc.pass, '~upto', loc.tools.slice(0, loc.index + 1), { enabled: loc.pass.enabled !== false });
    return this.render({ strength: look.strength, passes: passes.slice(0, loc.passIndex).concat([cut]) }, cutOpts(opts, true));
  };
  LS.Session = Session;

  /**
   * Bakes the look into a display-referred .cube LUT: { cube, skipped, strengthBaked }.
   * Spatial tools (blur, grain, vignette...) can't be represented and are listed in skipped
   * ('Tool', or 'Pass name: Tool' in a multi-pass look, 'Top: Tool' for Top tools).
   * A plain look bakes exactly as in version 1 (strength not baked: use the Color Lookup
   * layer's opacity). Passes bake with their sources, blends and opacities (SDR math; a pass
   * of spatial tools only counts as unchanged content). With active Top tools the strength is
   * baked in (strengthBaked: true): grid -> passes -> flatten by strength -> Top color tools.
   */
  LS.lookToCube = function (look, size) {
    var K = LS.look, C = LS.color, B = LS.blend;
    var ctx = LS.makeContext(1000, 1000, { quality: 'final' });
    var title = (look && look.name) || 'ChimeraFX Look';
    var eff = K.effectivePasses(look), multi = eff.length > 1, skipped = [];
    function colorFns(tools, prefix) {
      var fns = [];
      tools.forEach(function (t) {
        if (!t || t.enabled === false) return;
        var def = LS.getTool(t.type);
        if (!def) return;
        var params = LS.params.normalize(def, t.params);
        if (def.isIdentity && def.isIdentity(params)) return;
        if (def.kind === 'color') {
          var tctx = Object.create(ctx); tctx.seed = LS.noise.seedFrom(t.id || t.type);
          fns.push(def.color(params, tctx));
        } else skipped.push(prefix + def.name);
      });
      return fns;
    }
    var items = eff.map(function (p, k) {
      return {
        fns: colorFns(K.passTools(p), multi ? passLabel(look, p) + ': ' : ''),
        previous: k > 0 && K.passSource(p) === 'previous', blend: K.passBlend(p), opacity: K.passOpacity(p)
      };
    });
    var topFns = colorFns(K.topTools(look), 'Top: ');
    var topActive = K.hasActiveTop(look);
    if (!topActive && (eff.length === 0 || (eff.length === 1 && items[0].opacity >= 1 && items[0].blend === 'normal'))) {
      return { cube: LS.lut.bakeDisplayCube(items.length ? items[0].fns : [], size || 33, title), skipped: skipped, strengthBaked: false };
    }
    var s = U.clamp01(U.finite(look.strength, 1));
    var o = [0, 0, 0], acc = [0, 0, 0], t = [0, 0, 0], out = [0, 0, 0], inp = new Float64Array(3);
    function enc(x) { return U.clamp01(C.linearToSrgb(x)); }
    var composite = function (c) {
      var ch, f, r;
      for (ch = 0; ch < 3; ch++) { o[ch] = c[ch]; acc[ch] = enc(c[ch]); }
      for (var k = 0; k < items.length; k++) {
        var it = items[k];
        for (ch = 0; ch < 3; ch++) inp[ch] = it.previous ? C.srgbToLinear(acc[ch]) : o[ch];
        for (f = 0; f < it.fns.length; f++) it.fns[f](inp);
        for (ch = 0; ch < 3; ch++) t[ch] = enc(inp[ch]);
        B.pixel(it.blend, acc, t, out, false);
        for (ch = 0; ch < 3; ch++) { r = U.clamp01(out[ch]); acc[ch] = acc[ch] + it.opacity * (r - acc[ch]); }
      }
      if (topActive) for (ch = 0; ch < 3; ch++) { r = enc(o[ch]); acc[ch] = r + s * (acc[ch] - r); }
      for (ch = 0; ch < 3; ch++) c[ch] = C.srgbToLinear(acc[ch]);
      if (topActive) for (f = 0; f < topFns.length; f++) topFns[f](c);
    };
    return { cube: LS.lut.bakeDisplayCube([composite], size || 33, title), skipped: skipped, strengthBaked: topActive };
  };
})(globalThis.ChimeraFX);


/* ---- engine/src/core/95-look.js ---- */
/*
 * ChimeraFX engine — the Look document model (format version 2: stacked passes).
 *
 * {
 *   format: 'chimerafx.look', version: 2,
 *   name: 'Desert Ops', category: '', notes: '',  // category: free text
 *   author: '…',                                   // optional
 *   strength: 1,           // 0..1: opacity of the WHOLE look over the original (Photoshop layer opacity)
 *   passes: [              // bottom -> top; passes[0] is the base
 *     { id: 'p_…', name: 'Base', enabled: true,
 *       opacity: 1,        // 0..1, Photoshop layer-opacity semantics
 *       blend: 'normal',   // K.BLENDS
 *       source: 'original',// 'original' = the untouched image; 'previous' = the composite of every
 *                          // pass below it (ignored for the bottom effective pass)
 *       tools: [ { id, type, stage, enabled, params }, ... ] }   // sorted by stage, never stage 'top'
 *   ],
 *   top: { tools: [ ... ] }// the ONE global Top group (every tool has stage 'top'): runs after all
 *                          // passes are composited, at full strength (see 90-pipeline.js)
 * }
 * The key order above is fixed: normalize(stringify(look)) round-trips to the same text.
 *
 * Version 1 looks ({ ..., strength, tools: [...] }, one chain) and looks saved before the
 * rename (K.LEGACY_FORMATS, K.LEGACY_FILE_EXTS) are read forever: normalize() turns a v1
 * chain into one pass named 'Base' (100% Normal, source 'original') and stamps the current
 * format and version on everything it returns. Its output never has a top-level `tools`.
 *
 * Chain helpers (addTool, insertTool, moveTool, duplicateTool, removeTool, findTool,
 * orderedTools) take a look or a bare chain ({ tools } — a pass or a v1 look). On a look they
 * target passes[0], unless the stage is 'top' (look.top) or opts.passId names a pass; moving
 * a tool into or out of Top moves it between its pass and look.top.
 */
(function (LS) {
  'use strict';
  var U = LS.util;
  var K = LS.look = {};

  K.FORMAT = 'chimerafx.look';
  K.VERSION = 2;
  /** Formats of looks saved by earlier versions (0.1.x). Accepted on import, never written. */
  K.LEGACY_FORMATS = ['gfxr.look'];
  /** True for a format this build reads: the current one, a legacy one, or none (bare JSON with tools[] or passes[]). */
  K.isKnownFormat = function (f) { return !f || f === K.FORMAT || K.LEGACY_FORMATS.indexOf(f) >= 0; };

  /** Look files are saved as .cfxlook; files saved by earlier versions keep opening. */
  K.FILE_EXT = '.cfxlook';
  K.LEGACY_FILE_EXTS = ['.gfxrlook'];

  /** Pass blend modes, bottom-up Photoshop layer math (85-blend.js). */
  K.BLENDS = LS.blend.MODES.slice();
  K.BLEND_LABELS = LS.blend.LABELS;
  /** Pass inputs: the untouched original, or the composite of the passes below. */
  K.SOURCES = ['original', 'previous'];
  /** Most passes a look may have (normalize keeps the bottom 32, with a warning). */
  K.MAX_PASSES = 32;
  // Longest pass name: normalize cuts longer ones (the pass rename field's limit).
  var PASS_NAME_MAX = 60;

  function stageIdx(stage) { var i = LS.STAGE_INDEX[stage]; return i === undefined ? 99 : i; }
  function key64(str) { return U.hashString(str).toString(36) + U.hashString(str + '\u0001').toString(36); }
  function freshId(prefix, used) {
    var id;
    do { id = U.uid(prefix); } while (used && used[id]);
    return id;
  }
  function isLook(x) { return !!x && Array.isArray(x.passes); }
  /** Stable sort by stage index. Returns a new array. */
  function byStage(tools) {
    return (tools || []).filter(Boolean).map(function (t, i) { return { t: t, i: i }; })
      .sort(function (a, b) { return (stageIdx(a.t.stage) - stageIdx(b.t.stage)) || (a.i - b.i); })
      .map(function (x) { return x.t; });
  }
  function isActive(t) {
    if (!t || t.enabled === false) return false;
    var def = LS.getTool(t.type);
    if (!def) return false;
    return !(def.isIdentity && def.isIdentity(LS.params.normalize(def, t.params)));
  }
  /** True if the tool instance is enabled, known and not an identity (it changes the image). */
  K.isActiveTool = isActive;

  // ---------------------------------------------------------------------------
  // Creating looks and passes
  // ---------------------------------------------------------------------------
  /** Effective pass settings (with defaults, so bare chains count as 100% Normal 'original'). */
  K.passOpacity = function (p) { return U.clamp01(U.finite(p && p.opacity, 1)); };
  K.passBlend = function (p) { return p && K.BLENDS.indexOf(p.blend) >= 0 ? p.blend : 'normal'; };
  K.passSource = function (p) { return p && p.source === 'previous' ? 'previous' : 'original'; };

  /** A pass object { id, name, enabled, opacity, blend, source, tools } (key order fixed). props.tools is used as is. */
  K.createPass = function (props) {
    props = props || {};
    return {
      id: typeof props.id === 'string' && props.id ? props.id : U.uid('p'),
      name: typeof props.name === 'string' && props.name ? props.name : 'Pass',
      enabled: props.enabled !== false,
      opacity: K.passOpacity(props),
      blend: K.passBlend(props),
      source: K.passSource(props),
      tools: Array.isArray(props.tools) ? props.tools : []
    };
  };

  /** A new empty look: one 'Base' pass (100% Normal) and an empty Top group. */
  K.create = function (name) {
    return {
      format: K.FORMAT, version: K.VERSION, name: name || 'Untitled Look', category: '', notes: '', strength: 1,
      passes: [K.createPass({ name: 'Base' })],
      top: { tools: [] }
    };
  };

  // ---------------------------------------------------------------------------
  // Reading the structure
  // ---------------------------------------------------------------------------
  /** The passes of a look (bottom -> top). A bare chain ({ tools }) counts as one pass. */
  K.passesOf = function (x) {
    if (!x) return [];
    if (Array.isArray(x.passes)) return x.passes;
    return Array.isArray(x.tools) ? [x] : [];
  };
  /** The chain the helpers target by default: passes[0] of a look, or x itself for a bare chain. */
  K.chainOf = function (x) {
    if (isLook(x)) return x.passes[0] || null;
    return x || null;
  };
  function topList(look) {
    var top = look && look.top;
    if (!top) return [];
    var list = Array.isArray(top) ? top : top.tools;
    return Array.isArray(list) ? list.filter(Boolean) : [];
  }
  /**
   * The Top group's tools in run order: look.top.tools, then any tool with stage 'top' found
   * inside a pass or a bare chain (normalize moves those to look.top).
   */
  K.topTools = function (look) {
    var out = topList(look);
    K.passesOf(look).forEach(function (p) {
      (p.tools || []).forEach(function (t) { if (t && t.stage === 'top') out.push(t); });
    });
    return out;
  };
  /** A pass's (or bare chain's) tools in run order, without Top tools. */
  K.passTools = function (pass) {
    return byStage(pass && pass.tools).filter(function (t) { return t.stage !== 'top'; });
  };
  /**
   * Tools sorted by stage (stable within a stage). Returns a new array. For a look: the tools
   * of passes[0] followed by the Top group (the default chain view); for a bare chain: its tools.
   */
  K.orderedTools = function (x) {
    if (!x) return [];
    if (isLook(x)) {
      var chain = x.passes[0];
      return byStage(((chain && chain.tools) || []).concat(topList(x)));
    }
    return byStage(x.tools);
  };
  /** Every tool of the look: each pass's tools (bottom pass first), then the Top group. */
  K.allTools = function (look) {
    var out = [];
    K.passesOf(look).forEach(function (p) { byStage(p.tools).forEach(function (t) { out.push(t); }); });
    return out.concat(topList(look));
  };

  K.findPass = function (look, id) {
    var ps = K.passesOf(look);
    for (var i = 0; i < ps.length; i++) if (ps[i] && ps[i].id === id) return ps[i];
    return null;
  };
  K.passIndex = function (look, id) {
    var ps = K.passesOf(look);
    for (var i = 0; i < ps.length; i++) if (ps[i] && ps[i].id === id) return i;
    return -1;
  };

  // Where a tool lives: { container (a pass, look.top or a bare chain), pass (null in Top), index }.
  function locate(look, match) {
    if (!look) return null;
    var test = typeof match === 'string' ? function (t) { return t && t.id === match; } : function (t) { return t === match; };
    var ps = K.passesOf(look), i, k;
    for (k = 0; k < ps.length; k++) {
      var tools = ps[k] && ps[k].tools;
      if (Array.isArray(tools)) for (i = 0; i < tools.length; i++) if (test(tools[i])) return { container: ps[k], pass: ps[k], index: i };
    }
    if (isLook(look) && look.top && Array.isArray(look.top.tools)) {
      for (i = 0; i < look.top.tools.length; i++) if (test(look.top.tools[i])) return { container: look.top, pass: null, index: i };
    }
    return null;
  }
  K.findTool = function (look, id) {
    var l = id ? locate(look, id) : null;
    return l ? l.container.tools[l.index] : null;
  };
  /** The pass that holds tool `id` (null when it is in the Top group or not found). */
  K.passOfTool = function (look, id) {
    var l = id ? locate(look, id) : null;
    return l ? l.pass : null;
  };
  /** The object whose `tools` array holds tool `id`: a pass, look.top, or the bare chain itself. */
  K.containerOf = function (look, id) {
    var l = id ? locate(look, id) : null;
    return l ? l.container : null;
  };

  /** Passes that change the image: enabled, opacity > 0 and at least one active (non-Top) tool. */
  K.effectivePasses = function (look) {
    return K.passesOf(look).filter(function (p) {
      if (!p || p.enabled === false || !(K.passOpacity(p) > 0)) return false;
      return (p.tools || []).some(function (t) { return t && t.stage !== 'top' && isActive(t); });
    });
  };
  /**
   * Passes that get a layer of their own when a host applies the look as separate layers
   * (LS.renderLayersAsync): every pass with at least one active (non-Top) tool, whatever its eye
   * and opacity, so a hidden or 0% pass becomes a hidden or 0% layer. K.effectivePasses is the
   * part of them that counts in the composite.
   */
  K.layerPasses = function (look) {
    return K.passesOf(look).filter(function (p) {
      return !!p && (p.tools || []).some(function (t) { return t && t.stage !== 'top' && isActive(t); });
    });
  };
  /**
   * True when the look renders as one plain chain: at most one effective pass, at 100% Normal
   * (the fast path, bit-identical to a version 1 look). Top is handled separately.
   */
  K.isSimple = function (look) {
    var eff = K.effectivePasses(look);
    return eff.length === 0 || (eff.length === 1 && K.passOpacity(eff[0]) >= 1 && K.passBlend(eff[0]) === 'normal');
  };
  /** True if the Top group has a tool that changes the image. */
  K.hasActiveTop = function (look) { return K.topTools(look).some(isActive); };
  /**
   * The strength to encode a rendered look with (LS.image.toInterleaved / toRGBA8). With an
   * active Top group the render already blended toward the original (the flatten step), so 1;
   * otherwise the look's strength, applied at encode time like layer opacity.
   */
  K.encodeStrength = function (look) {
    return K.hasActiveTop(look) ? 1 : U.clamp01(U.finite(look && look.strength, 1));
  };

  /** Number of enabled tools that actually do something (enabled passes and the Top group). */
  K.activeCount = function (look) {
    var n = 0;
    K.passesOf(look).forEach(function (p) {
      if (p && p.enabled !== false) (p.tools || []).forEach(function (t) { if (t && t.stage !== 'top' && isActive(t)) n++; });
    });
    return n + topList(look).filter(isActive).length;
  };

  /** Summary for UI text: { passes, activePasses, tools, topTools, strength, text: '2 passes · 5 tools' }. */
  K.describe = function (look) {
    var passes = K.passesOf(look).length, tools = K.activeCount(look);
    return {
      passes: passes,
      activePasses: K.effectivePasses(look).length,
      tools: tools,
      topTools: K.topTools(look).filter(isActive).length,
      strength: U.clamp01(U.finite(look && look.strength, 1)),
      text: (passes > 1 ? passes + ' passes · ' : '') + tools + (tools === 1 ? ' tool' : ' tools')
    };
  };

  /**
   * Short hash of everything that changes how the look renders: strength, every pass's
   * enabled / opacity / blend / source / tools (with ids: they seed grain) and the Top group.
   * Names and pass ids don't count. Accepts v1 and v2 looks (normalized first), so a v1 look
   * and its v2 form give the same fingerprint. For dedupe and thumbnail cache keys.
   */
  K.fingerprint = function (look) {
    var n = K.normalize(look).look;
    return key64(U.stableStringify({
      s: n.strength,
      p: n.passes.map(function (p) { return [p.enabled, p.opacity, p.blend, p.source, p.tools]; }),
      t: n.top.tools
    }));
  };

  // ---------------------------------------------------------------------------
  // Editing tools
  // ---------------------------------------------------------------------------
  /** Creates a tool instance with normalized params (an unknown or disallowed stage falls back to the default). */
  K.createTool = function (type, stage, params) {
    var def = LS.getTool(type);
    if (!def) throw new Error('Unknown tool type: ' + type);
    var st = stage && LS.stageAllows(def, stage) ? stage : def.defaultStage;
    return { id: U.uid('t'), type: type, stage: st, enabled: true, params: LS.params.normalize(def, params || {}) };
  };

  // The container a tool placed in `stage` goes to (see the header).
  function targetOf(look, stage, opts, from) {
    var t;
    if (!isLook(look)) t = look;
    else if (opts && opts.into) t = opts.into;
    else if (stage === 'top') {
      if (!look.top || typeof look.top !== 'object' || !Array.isArray(look.top.tools)) look.top = { tools: topList(look) };
      t = look.top;
    } else if (opts && opts.passId) {
      t = K.findPass(look, opts.passId);
      if (!t) throw new Error('Unknown pass: ' + opts.passId);
    } else if (from && from !== look.top) t = from; // stays in its own pass
    else {
      if (!look.passes.length) look.passes.push(K.createPass({ name: 'Base' }));
      t = look.passes[0];
    }
    if (!Array.isArray(t.tools)) t.tools = [];
    return t;
  }

  /**
   * Adds a tool. `index` is the position within its stage (default: end of stage).
   * opts.passId: the pass to add to (default passes[0]; stage 'top' always goes to look.top).
   * Returns the new tool instance.
   */
  K.addTool = function (look, type, stage, params, index, opts) {
    var tool = K.createTool(type, stage, params);
    K.insertTool(look, tool, tool.stage, index, opts);
    return tool;
  };

  /**
   * Inserts a tool instance into `stage` at `index` (within the stage), moving it out of
   * wherever it is in the look. Container: look.top for stage 'top'; else opts.passId's pass,
   * else the pass it is already in, else passes[0].
   */
  K.insertTool = function (look, tool, stage, index, opts) {
    var def = LS.getTool(tool.type);
    tool.stage = def ? (LS.stageAllows(def, stage) ? stage : def.defaultStage) : stage;
    var from = locate(look, tool);
    var target = targetOf(look, tool.stage, opts, from && from.container);
    if (from && from.container !== target) from.container.tools = from.container.tools.filter(function (t) { return t !== tool; });
    var si = stageIdx(tool.stage), before = [], same = [], after = [];
    byStage(target.tools).forEach(function (t) {
      if (t === tool) return;
      if (t.stage === tool.stage) same.push(t);
      else (stageIdx(t.stage) < si ? before : after).push(t);
    });
    var at = index === undefined || index === null ? same.length : U.clamp(index | 0, 0, same.length);
    same.splice(at, 0, tool);
    target.tools = before.concat(same, after);
    return tool;
  };

  /** Removes tool `id` from its pass or the Top group. Returns true if it was found. */
  K.removeTool = function (look, id) {
    var l = id ? locate(look, id) : null;
    if (!l) return false;
    l.container.tools = l.container.tools.filter(function (t) { return !t || t.id !== id; });
    return true;
  };

  /**
   * Moves a tool to `stage` at position `index` within that stage. Returns false if the tool
   * may not go there. Moving to 'top' moves it into look.top; moving out of Top puts it in
   * opts.passId's pass (default passes[0]); otherwise it stays in its pass (or opts.passId's).
   */
  K.moveTool = function (look, id, stage, index, opts) {
    var tool = K.findTool(look, id);
    if (!tool) return false;
    var def = LS.getTool(tool.type);
    if (def && !LS.stageAllows(def, stage)) return false;
    K.insertTool(look, tool, stage, index, opts);
    return true;
  };

  /** Duplicates a tool right after itself, in the same pass (or the Top group). Returns the copy. */
  K.duplicateTool = function (look, id) {
    var l = id ? locate(look, id) : null;
    if (!l) return null;
    var tool = l.container.tools[l.index];
    var copy = U.deepClone(tool);
    copy.id = U.uid('t');
    var same = byStage(l.container.tools).filter(function (t) { return t.stage === tool.stage; });
    K.insertTool(look, copy, tool.stage, same.indexOf(tool) + 1, isLook(look) ? { into: l.container } : null);
    return copy;
  };

  // ---------------------------------------------------------------------------
  // Editing passes
  // ---------------------------------------------------------------------------
  function usedIds(look) {
    var used = Object.create(null);
    K.passesOf(look).forEach(function (p) {
      if (p && p.id) used[p.id] = true;
      ((p && p.tools) || []).forEach(function (t) { if (t && t.id) used[t.id] = true; });
    });
    topList(look).forEach(function (t) { if (t.id) used[t.id] = true; });
    return used;
  }
  // Gives `pass` and its tools ids not used in `look` (all new ones when `fresh`).
  function claimIds(look, pass, fresh) {
    var used = usedIds(look);
    if (fresh || !pass.id || used[pass.id]) pass.id = freshId('p', used);
    used[pass.id] = true;
    (pass.tools || []).forEach(function (t) {
      if (fresh || !t.id || used[t.id]) t.id = freshId('t', used);
      used[t.id] = true;
    });
  }

  /** 'Pass N' for a new pass: one more than the pass count or the highest 'Pass N' name. */
  K.nextPassName = function (look) {
    var ps = K.passesOf(look), max = ps.length;
    ps.forEach(function (p) { var m = /^Pass (\d+)$/.exec((p && p.name) || ''); if (m) max = Math.max(max, +m[1]); });
    return 'Pass ' + (max + 1);
  };

  /**
   * Inserts a new pass made from `props` (K.createPass) at `index` (bottom = 0; default: on top).
   * Pass and tool ids are made unique in the look. Returns the pass, or null when the look
   * already has K.MAX_PASSES passes.
   */
  K.addPass = function (look, props, index) {
    if (!isLook(look) || look.passes.length >= K.MAX_PASSES) return null;
    var pass = K.createPass(props);
    pass.tools = byStage(pass.tools);
    claimIds(look, pass, false);
    var at = index === undefined || index === null ? look.passes.length : U.clamp(index | 0, 0, look.passes.length);
    look.passes.splice(at, 0, pass);
    return pass;
  };

  /**
   * The '+' button: an empty pass named 'Pass N' at 50% Normal reading the composite below it
   * (source 'previous'), placed directly above pass `aboveId` (default: on top). Returns it.
   */
  K.addEmptyPass = function (look, aboveId) {
    var i = aboveId ? K.passIndex(look, aboveId) : -1;
    return K.addPass(look, { name: K.nextPassName(look), opacity: 0.5, blend: 'normal', source: 'previous' },
      i >= 0 ? i + 1 : K.passesOf(look).length);
  };

  /** Removes a pass; a look always keeps at least one. Returns true if removed. */
  K.removePass = function (look, id) {
    if (!isLook(look) || look.passes.length <= 1) return false;
    var i = K.passIndex(look, id);
    if (i < 0) return false;
    look.passes.splice(i, 1);
    return true;
  };

  /** Moves a pass so it ends up at `index` (bottom = 0). Returns true if it moved. */
  K.movePass = function (look, id, index) {
    var i = K.passIndex(look, id);
    if (i < 0) return false;
    var to = U.clamp(U.finite(Number(index), i) | 0, 0, look.passes.length - 1);
    if (to === i) return false;
    var p = look.passes.splice(i, 1)[0];
    look.passes.splice(to, 0, p);
    return true;
  };

  /** Copies a pass directly above itself, with fresh pass and tool ids. Returns the copy (null if full). */
  K.duplicatePass = function (look, id) {
    var i = K.passIndex(look, id);
    if (i < 0 || look.passes.length >= K.MAX_PASSES) return null;
    var copy = U.deepClone(look.passes[i]);
    copy.name = (look.passes[i].name || 'Pass') + ' copy';
    claimIds(look, copy, true);
    look.passes.splice(i + 1, 0, copy);
    return copy;
  };

  /**
   * Changes a pass's settings with validation: { name, enabled, opacity (clamped to 0..1),
   * blend (K.BLENDS), source (K.SOURCES) }; invalid values are ignored. Returns the pass or null.
   */
  K.setPass = function (look, id, patch) {
    var p = K.findPass(look, id);
    if (!p || !patch) return null;
    if (typeof patch.name === 'string' && patch.name.trim()) p.name = patch.name.trim();
    if (patch.enabled !== undefined) p.enabled = patch.enabled !== false;
    if (patch.opacity !== undefined) p.opacity = U.clamp01(U.finite(Number(patch.opacity), K.passOpacity(p)));
    if (K.BLENDS.indexOf(patch.blend) >= 0) p.blend = patch.blend;
    if (K.SOURCES.indexOf(patch.source) >= 0) p.source = patch.source;
    return p;
  };

  // Stacked pass names: '<pass> · <look>' in at most PASS_NAME_MAX characters.
  var NAME_SEP = ' · ';
  var MIN_LOOK_PART = 12; // the look part keeps this much (or all of it) before the pass part is cut
  /** The first `n` UTF-16 units of `s` at most, never half a surrogate pair, without trailing white space. */
  function cutText(s, n) {
    if (s.length <= n) return s;
    if (n <= 0) return '';
    return s.slice(0, /[\ud800-\udbff]/.test(s.charAt(n - 1)) ? n - 1 : n).replace(/\s+$/, '');
  }
  /** `s` in at most `n` characters: cut, ending with '…', when longer. */
  function fitText(s, n) { return s.length <= n ? s : cutText(s, n - 1) + '…'; }
  /**
   * part + tag + ' · ' + look in at most PASS_NAME_MAX characters: the look part is shortened
   * first, down to MIN_LOOK_PART characters (or all of a shorter look name), then the pass part.
   * `tag` (' 2', ' 3', … or '') stays whole right after the pass part.
   */
  function stackedName(part, look, tag) {
    var room = PASS_NAME_MAX - NAME_SEP.length - tag.length;
    var lookRoom = Math.max(room - part.length, Math.min(look.length, MIN_LOOK_PART));
    return fitText(part, room - lookRoom) + tag + NAME_SEP + fitText(look, lookRoom);
  }

  /**
   * A saved look (v1 or v2) as new passes to stack into another look, bottom -> top, so that
   * the block adds f = opts.opacity (default 0.5) of the saved look. A deep copy with fresh
   * pass and tool ids of its EFFECTIVE passes only (K.effectivePasses: empty, hidden and 0%
   * passes render nothing and are left out), re-weighted as a whole: with s the saved look's
   * strength and, for the effective passes 1..n (bottom -> top) with opacities a_k, pass k's
   * share in the saved look w_k = a_k * prod_{j>k} (1 - a_j), the new opacities are
   *   b_k = f*s*w_k / (1 - f*s*sum_{j>k} w_j)
   * (sum_{j>k} w_j = 1 - prod_{j>k} (1 - a_j)), so that b_k * prod_{j>k} (1 - b_j) = f*s*w_k:
   * every pass keeps f*s of its share, and one pass gets f*s*a. The products and sums run over
   * the passes above that COVER pass k, the ones that read the original with Normal blend: a
   * pass that reads the passes below ('previous') or blends in another mode works on them
   * instead of hiding them, so it doesn't shrink their share. For passes that read the original
   * with Normal blend, the block over the original renders exactly lerp(original, saved look,
   * f). Once stacked, a 'previous' source or another blend mode acts on everything below it:
   * an approximation. A pass under an opaque Normal pass that reads the original (w_k = 0)
   * shows nowhere in the saved look and is left out. The bottom new pass reads the original;
   * the others keep their blend and source.
   * Top tools: with one pass they join it at their default stages (end of stage), like a
   * Photoshop layer; with several they become a pass of their own on top, 'Top · <look>'
   * (source 'previous', Normal, opacity f), each at the last home stage it allows, so they run
   * in their Top order as far as the stages let them; a look with only Top tools becomes that
   * one pass, named after the look. Names: one pass takes the look's name, several are
   * '<pass> · <look>', each at most 60 characters (what normalize keeps, so a save or reload
   * doesn't cut them): the look part is shortened first, ending with '…', down to 12
   * characters; only then the pass part (also ending with '…'). Names that differ stay
   * different: when a cut makes two the same, the later one gets ' 2' (' 3', …) after its pass
   * part. Returns [] when the saved look changes nothing (no effective pass and no active
   * Top tool).
   */
  K.passesFromLook = function (saved, opts) {
    opts = opts || {};
    var f = U.clamp01(U.finite(opts.opacity, 0.5));
    var n = K.normalize(saved).look;
    var fs = f * n.strength;
    var lookName = n.name || 'Untitled Look';
    // above = prod_{j>k} (1 - a_j) over the passes above k that cover it.
    var eff = K.effectivePasses(n), out = [], above = 1;
    for (var k = eff.length - 1; k >= 0; k--) {
      var a = K.passOpacity(eff[k]), w = a * above;
      if (w > 0) {
        // 1 - fs * (1 - above), written so it stays > 0 whenever w > 0 (even at fs = 1).
        var b = fs * w / ((1 - fs) + fs * above);
        var q = U.deepClone(eff[k]);
        q.opacity = b > 0 && isFinite(b) ? Math.min(1, b) : 0;
        out.unshift(q);
      }
      // Only a Normal pass that reads the original covers what is below it; one at 100% that
      // reads the passes below (a finishing pass) still shows them all.
      if (K.passSource(eff[k]) === 'original' && K.passBlend(eff[k]) === 'normal') above *= 1 - a;
    }
    var tops = n.top.tools, hasTop = tops.some(isActive);
    if (!out.length && !hasTop) return [];
    if (out.length) out[0].source = 'original';
    // late: the last home stage each tool allows (a pass of Top tools keeps their order there).
    function addTops(pass, late) {
      tops.forEach(function (t) {
        var def = LS.getTool(t.type), stage = def ? def.defaultStage : t.stage;
        if (def && late) LS.HOME_STAGES.forEach(function (s) { if ((def.stages || []).indexOf(s) >= 0) stage = s; });
        K.insertTool(pass, U.deepClone(t), stage);
      });
    }
    // '<pass> · <look>' names that differ stay different after the cut (see stackedName).
    var named = Object.create(null), taken = Object.create(null);
    /** A stacked name no other pass of the block has yet (' 2', ' 3'… after the part). */
    function freshName(part) {
      var name = stackedName(part, lookName, ''), k = 1;
      while (taken[name]) name = stackedName(part, lookName, ' ' + (++k));
      taken[name] = true;
      return name;
    }
    function nameFor(part) {
      var full = part + NAME_SEP + lookName;
      if (named[full] === undefined) named[full] = freshName(part);
      return named[full];
    }
    if (out.length === 1) {
      out[0].name = fitText(lookName, PASS_NAME_MAX);
      addTops(out[0], false);
    } else {
      out.forEach(function (p) { p.name = nameFor(p.name); });
      if (hasTop) {
        // The Top group is never "the same pass" as a saved pass that happens to be named 'Top'.
        var top = K.createPass({ name: out.length ? freshName('Top') : fitText(lookName, PASS_NAME_MAX), opacity: f, blend: 'normal', source: 'previous' });
        addTops(top, true);
        out.push(top);
      }
    }
    var used = Object.create(null);
    out.forEach(function (p) {
      p.id = freshId('p', used); used[p.id] = true;
      p.tools.forEach(function (t) { t.id = freshId('t', used); used[t.id] = true; });
    });
    return out;
  };

  /**
   * Inserts pass objects at `index` (bottom = 0; default: on top), making their ids unique in
   * the look. Stops at K.MAX_PASSES. Returns the passes that were inserted.
   */
  K.addPasses = function (look, passes, index) {
    if (!isLook(look)) return [];
    var at = index === undefined || index === null ? look.passes.length : U.clamp(index | 0, 0, look.passes.length);
    var list = (passes || []).slice(0, Math.max(0, K.MAX_PASSES - look.passes.length));
    list.forEach(function (p, i) { claimIds(look, p, false); look.passes.splice(at + i, 0, p); });
    return list;
  };

  /**
   * Drops a saved look onto the stack, all or nothing (like UI.state.addLookAsPass):
   * K.passesFromLook(saved, opts) inserted at `index` with K.addPasses. Returns the new passes
   * (bottom -> top); [] when the saved look changes nothing (or `look` is not a look); null,
   * with nothing inserted, when its passes don't all fit under K.MAX_PASSES.
   */
  K.addLookAsPasses = function (look, saved, index, opts) {
    if (!isLook(look)) return [];
    var passes = K.passesFromLook(saved, opts);
    if (look.passes.length + passes.length > K.MAX_PASSES) return null;
    return K.addPasses(look, passes, index);
  };

  // ---------------------------------------------------------------------------
  // Normalization and serialization
  // ---------------------------------------------------------------------------
  /**
   * Validates / migrates any input (v1, v2, a JSON string) into a clean v2 look; returns
   * { look, warnings }. Unknown tools are dropped, params clamped, stages corrected; a tool
   * with stage 'top' found in a pass moves to look.top and tools in look.top get stage 'top';
   * unknown blend modes become 'normal' (with a warning), unknown sources 'original'; pass and
   * tool ids are unique across the look; at least 1 and at most K.MAX_PASSES passes.
   * Look and pass names are tidied (they end up in titles, toasts, file names and .cube TITLE
   * lines): control characters become a space, the ends are trimmed, look names are cut at
   * 120 characters and pass names at 60 (the rename dialogs' limits), and a blank name falls
   * back to 'Untitled Look' / 'Pass N'.
   */
  K.normalize = function (input) {
    var warnings = [];
    var src = typeof input === 'string' ? JSON.parse(input) : input;
    if (!src || typeof src !== 'object') src = {};
    // '' when blank. A run of control characters (U+0000-U+001F, U+007F) and the spaces around
    // it becomes one space; a cut never leaves half a surrogate pair. Linear in the length.
    function cleanName(v, max) {
      if (typeof v !== 'string') return '';
      var s = v.split(/[\u0000-\u001f\u007f]+/).map(function (part) { return part.trim(); }).filter(Boolean).join(' ');
      if (s.length > max) s = s.slice(0, /[\ud800-\udbff]/.test(s.charAt(max - 1)) ? max - 1 : max).trim();
      return s;
    }
    var look = {
      format: K.FORMAT,
      version: K.VERSION,
      name: cleanName(src.name, 120) || 'Untitled Look',
      category: typeof src.category === 'string' ? src.category : '',
      notes: typeof src.notes === 'string' ? src.notes : ''
    };
    if (src.author) look.author = String(src.author);
    look.strength = U.clamp01(U.finite(src.strength, 1));
    look.passes = [];
    look.top = { tools: [] };

    var used = Object.create(null);
    function claim(id, prefix) {
      var out = typeof id === 'string' && id && !used[id] ? id : freshId(prefix, used);
      used[out] = true;
      return out;
    }
    function tool(t, inTop) {
      if (!t || !t.type) return null;
      var def = LS.getTool(t.type);
      if (!def) { warnings.push('Skipped unknown tool "' + t.type + '"'); return null; }
      var stage = 'top';
      if (!inTop) {
        stage = LS.stageAllows(def, t.stage) ? t.stage : def.defaultStage;
        if (t.stage && stage !== t.stage) warnings.push(def.name + ' moved from ' + t.stage + ' to ' + stage);
      }
      return { id: claim(t.id, 't'), type: t.type, stage: stage, enabled: t.enabled !== false, params: LS.params.normalize(def, t.params || {}) };
    }

    var v2 = Array.isArray(src.passes) && src.passes.length > 0, raw;
    if (v2) raw = src.passes;
    else {
      // Version 1: the chain becomes the 'Base' pass. Its id derives from the tool ids, so
      // normalizing the same v1 look twice gives the same result.
      var v1tools = Array.isArray(src.tools) ? src.tools : [];
      var seed = v1tools.map(function (t) { return (t && t.id) || ''; }).join(',');
      raw = [{ id: 'p_' + U.hashString('base|' + seed).toString(36), name: 'Base', tools: v1tools }];
    }
    if (raw.length > K.MAX_PASSES) {
      warnings.push('Only the first ' + K.MAX_PASSES + ' of ' + raw.length + ' passes were kept');
      raw = raw.slice(0, K.MAX_PASSES);
    }
    var strays = [];
    raw.forEach(function (rp, i) {
      if (!rp || typeof rp !== 'object') return;
      var label = cleanName(rp.name, PASS_NAME_MAX) || 'Pass ' + (i + 1);
      var blend = 'normal';
      if (rp.blend !== undefined && rp.blend !== null) {
        if (K.BLENDS.indexOf(rp.blend) >= 0) blend = rp.blend;
        else warnings.push(label + ': blend mode "' + rp.blend + '" is not supported, using Normal');
      }
      var pass = {
        id: claim(rp.id, 'p'), name: label, enabled: rp.enabled !== false,
        opacity: U.clamp01(U.finite(rp.opacity, 1)), blend: blend,
        source: rp.source === 'previous' ? 'previous' : 'original',
        tools: []
      };
      (Array.isArray(rp.tools) ? rp.tools : []).forEach(function (t) {
        var nt = tool(t, false);
        if (nt) (nt.stage === 'top' ? strays : pass.tools).push(nt);
      });
      pass.tools = byStage(pass.tools);
      look.passes.push(pass);
    });
    var rawTop = src.top && (Array.isArray(src.top) ? src.top : (Array.isArray(src.top.tools) ? src.top.tools : null));
    if (rawTop) rawTop.forEach(function (t) { var nt = tool(t, true); if (nt) look.top.tools.push(nt); });
    strays.forEach(function (t) { look.top.tools.push(t); });
    if (!look.passes.length) look.passes.push(K.createPass({ id: claim(null, 'p'), name: 'Base' }));
    return { look: look, warnings: warnings };
  };

  K.parse = function (json) { return K.normalize(json).look; };
  K.stringify = function (look, pretty) { return JSON.stringify(look, null, pretty === false ? 0 : 2); };
  K.clone = function (look) { return U.deepClone(look); };

  /** Short one-line description of a tool instance (for chips / tooltips). */
  K.toolSummary = function (tool) {
    var def = LS.getTool(tool.type);
    if (!def) return tool.type;
    var p = LS.params.normalize(def, tool.params);
    if (def.summary) { try { return def.summary(p) || ''; } catch (e) { return ''; } }
    var first = def.params.filter(function (s) { return s.type === 'number'; })[0];
    return first ? first.label + ' ' + LS.params.format(first, p[first.key]) : '';
  };
})(globalThis.ChimeraFX);


/* ---- engine/src/core/96-pick.js ---- */
/*
 * ChimeraFX engine — colour picking (LS.pick).
 *
 * The maths behind the Studio's colour pickers and eyedroppers. Pure: no DOM, no
 * state, deterministic, so it runs (and is tested) in Node.
 *  - Conversions for picker fields: hex, 0..255 RGB, HSV (= HSB).
 *  - What a picked colour means for a hue param (hueOf, hueAmountOf, hueStats) and
 *    for a colour wheel (wheelFromColor: the puck lands where the colour is drawn).
 *  - neutralize(): solves a colour tool's params so a picked colour comes out
 *    neutral (white balance, three-way wheels): a coarse grid, then a pattern search
 *    on the OKLab chroma of the tool's own color() output, then a snap to the
 *    params' step lattice.
 *  - targetsOf() / resolvePick(): read the passive `pick` hints on param specs (and
 *    a tool-level `neutralize` list) and turn a picked colour into a param patch.
 *    Every 'color' param is pickable without a hint. Spec: docs/ENGINE.md, "Pick hints".
 *
 * A "sample" (the picked colour) is any of: '#rrggbb' (display), a DISPLAY triplet
 * [r, g, b] (sRGB-encoded, 0..1, may exceed 1 for HDR), or a renderer sample
 * { display: [r, g, b], linear: [r, g, b], hex }. neutralize() alone takes the LINEAR
 * colour arriving at the tool (a triplet), because that is what the solver feeds the tool.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;
  var P = LS.pick = {};

  /** HSV saturation below which a colour has no usable hue (hue picks return null). */
  P.MIN_SAT = 0.05;
  /**
   * How the Studio's colour wheel bitmap draws its disc (ui/src/50-widgets.js,
   * wheelBitmap): at radius t (0 centre .. 1 rim) the HSV colour is
   * (hue at that angle, sat·t^satExp, val + valGain·t^valExp). tests/pick.test.mjs
   * checks the widget still uses these numbers.
   */
  P.WHEEL = { sat: 0.84, satExp: 1.3, val: 0.28, valGain: 0.44, valExp: 0.85 };
  /** OKLab chroma left after a neutralize above which it counts as partial (a tenth of a JND). */
  P.PARTIAL = 2e-3;
  /** OKLab chroma gate of HSL Range (20-color.js): weight = smoothstep(lo, hi, chroma); greys weigh 0. */
  P.CHROMA_GATE = [0.004, 0.05];

  var WHEEL_ANGLE_STEP = 0.1, WHEEL_AMOUNT_STEP = 0.001;   // the wheel widget's precision (normWheel)

  // ---------------------------------------------------------------------------
  // Conversions
  // ---------------------------------------------------------------------------
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function pos(v) { return v > 0 ? v : 0; }

  /** '#rgb' / 'rrggbb' / ' #RRGGBB ' -> '#rrggbb', or null when it is not a hex colour. */
  P.parseHex = function (s) {
    if (typeof s !== 'string') return null;
    var t = s.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(t)) t = t[0] + t[0] + t[1] + t[1] + t[2] + t[2];
    return /^[0-9a-fA-F]{6}$/.test(t) ? '#' + t.toLowerCase() : null;
  };
  /** '#rrggbb' -> [r, g, b] integers 0..255, or null. */
  P.hexToRgb255 = function (hex) {
    var h = P.parseHex(hex);
    if (!h) return null;
    var n = parseInt(h.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  /** r, g, b in 0..255 (rounded, clamped) -> '#rrggbb'. */
  P.rgb255ToHex = function (r, g, b) {
    return C.rgbToHex(U.finite(r, 0) / 255, U.finite(g, 0) / 255, U.finite(b, 0) / 255);
  };
  /** '#rrggbb' -> [h 0..360, s 0..1, v 0..1] (HSV = HSB of the display colour), or null. */
  P.hexToHsv = function (hex) {
    var d = P.hexToRgb255(hex);
    return d ? C.rgbToHsv(d[0] / 255, d[1] / 255, d[2] / 255) : null;
  };
  /** HSV (h degrees, any value; s, v 0..1) -> '#rrggbb'. */
  P.hsvToHex = function (h, s, v) {
    var c = C.hsvToRgb(U.finite(h, 0), U.clamp01(U.finite(s, 0)), U.clamp01(U.finite(v, 0)));
    return C.rgbToHex(c[0], c[1], c[2]);
  };

  function triplet(a) {
    if (!a || typeof a.length !== 'number' || a.length < 3) return null;
    if (!isNum(a[0]) || !isNum(a[1]) || !isNum(a[2])) return null;
    return [pos(a[0]), pos(a[1]), pos(a[2])];
  }
  /** Display triplet (sRGB-encoded, >= 0, unclamped) of a sample, or null when it is not a colour. */
  P.displayOf = function (s) {
    if (typeof s === 'string') {
      var h = P.hexToRgb255(s);
      return h ? [h[0] / 255, h[1] / 255, h[2] / 255] : null;
    }
    if (s && typeof s === 'object' && !(typeof s.length === 'number')) {
      if (s.display) return triplet(s.display);
      var l = triplet(s.linear);
      if (l) return [C.toDisplay(l[0]), C.toDisplay(l[1]), C.toDisplay(l[2])];
      return typeof s.hex === 'string' ? P.displayOf(s.hex) : null;
    }
    return triplet(s);
  };
  /** Linear-light triplet of a sample (prefers a renderer sample's own `linear`), or null. */
  P.linearOf = function (s) {
    if (s && typeof s === 'object' && !(typeof s.length === 'number') && s.linear) return triplet(s.linear);
    var d = P.displayOf(s);
    return d ? [C.toLinear(d[0]), C.toLinear(d[1]), C.toLinear(d[2])] : null;
  };
  /** '#rrggbb' of a sample (display values clamped to 0..1), or null. */
  P.hexOf = function (s) {
    var d = P.displayOf(s);
    return d ? C.rgbToHex(d[0], d[1], d[2]) : null;
  };
  /** OKLab chroma of a linear triplet. */
  P.chroma = function (lin) {
    var lab = C.linearToOklab(pos(lin[0]), pos(lin[1]), pos(lin[2]));
    return Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2]);
  };

  // ---------------------------------------------------------------------------
  // Hue picks
  // ---------------------------------------------------------------------------
  /** HSV hue (degrees, [0, 360)) of a sample's display colour; null when HSV saturation < MIN_SAT (greys). */
  P.hueOf = function (s) {
    var d = P.displayOf(s);
    if (!d) return null;
    var hsv = C.rgbToHsv(d[0], d[1], d[2]);
    return hsv[1] < P.MIN_SAT ? null : hsv[0];
  };

  /**
   * Hue + amount for split-tone style pickers (a hue param paired with an amount):
   * { hue, amount } where amount = the HSV saturation rounded to 0.01, as Lightroom's
   * tint picker does. null for greys (HSV saturation < MIN_SAT).
   */
  P.hueAmountOf = function (s) {
    var d = P.displayOf(s);
    if (!d) return null;
    var hsv = C.rgbToHsv(d[0], d[1], d[2]);
    if (hsv[1] < P.MIN_SAT) return null;
    return { hue: hsv[0], amount: Math.round(U.clamp01(hsv[1]) * 100) / 100 };
  };

  /**
   * Circular statistics of the hues of several samples (a drag over an area), each
   * weighted like HSL Range qualifies pixels: by the OKLab-chroma gate
   * smoothstep(0.004, 0.05, chroma), times the optional weights[i].
   *  center = weighted circular mean of the HSV hues (degrees, [0, 360));
   *  spread = largest |angle from center| among the clearly coloured samples (gate > 0.25;
   *           all weighted samples when none is), so a hue window of width 2·spread
   *           holds every sample;
   *  r      = mean resultant length 0..1 (near 0: the hues are all round the circle);
   *  weight = total weight; n = samples that counted.
   * null when no sample has any weight (all grey).
   */
  P.hueStats = function (samples, weights) {
    if (!samples || typeof samples.length !== 'number' || typeof samples === 'string') return null;
    var sx = 0, sy = 0, sw = 0, list = [], hsv = [0, 0, 0], lab = [0, 0, 0];
    for (var i = 0; i < samples.length; i++) {
      var d = P.displayOf(samples[i]);
      if (!d) continue;
      var uw = weights ? U.finite(weights[i], 0) : 1;
      if (!(uw > 0)) continue;
      C.linearToOklab(C.toLinear(d[0]), C.toLinear(d[1]), C.toLinear(d[2]), lab);
      var gate = U.smoothstep(P.CHROMA_GATE[0], P.CHROMA_GATE[1], Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2]));
      var w = gate * uw;
      if (!(w > 0)) continue;
      C.rgbToHsv(d[0], d[1], d[2], hsv);
      var a = hsv[0] * Math.PI / 180;
      sx += w * Math.cos(a); sy += w * Math.sin(a); sw += w;
      list.push({ h: hsv[0], gate: gate });
    }
    if (!(sw > 0)) return null;
    var center = U.wrapDeg(Math.atan2(sy, sx) * 180 / Math.PI);
    if (center > 360 - 1e-9) center = 0;   // float noise just below a full turn
    var clear = list.some(function (x) { return x.gate > 0.25; });
    var spread = 0;
    list.forEach(function (x) {
      if (clear && !(x.gate > 0.25)) return;
      var dd = Math.abs(U.angleDiff(x.h, center));
      if (dd > spread) spread = dd;
    });
    return { center: center, spread: spread, r: Math.min(1, Math.sqrt(sx * sx + sy * sy) / sw), weight: sw, n: list.length };
  };

  /** Hue window width for HSL Range's `range` from a hueStats spread: every sample inside plus 3° each side. */
  P.rangeFromSpread = function (spread, lo, hi) {
    var v = Math.round(2 * U.finite(spread, 0) + 6);
    return U.clamp(v, isNum(lo) ? lo : 5, isNum(hi) ? hi : 180);
  };

  // ---------------------------------------------------------------------------
  // Colour wheels
  // ---------------------------------------------------------------------------
  /**
   * Wheel value { angle (HSV hue), amount 0..1 } that puts the puck where the
   * sample's colour is drawn on the Studio's wheel: the hue's direction, at the radius
   * whose drawn saturation is the colour's HSV saturation, t = (S / 0.84)^(1 / 1.3)
   * (clamped to the rim). Rounded like the wheel widget (0.1°, 0.001). When the amount
   * is 0 (a grey) the angle is `keepAngle` (default 0), as the wheel keeps it. null
   * when the sample is not a colour.
   */
  P.wheelFromColor = function (s, keepAngle) {
    var d = P.displayOf(s);
    if (!d) return null;
    var hsv = C.rgbToHsv(d[0], d[1], d[2]), W = P.WHEEL;
    var t = hsv[1] > 0 ? Math.pow(U.clamp01(hsv[1]) / W.sat, 1 / W.satExp) : 0;
    var amount = Math.round(U.clamp01(t) / WHEEL_AMOUNT_STEP) * WHEEL_AMOUNT_STEP;
    amount = +amount.toFixed(3);
    var angle = amount > 0 ? hsv[0] : U.finite(keepAngle, 0);
    angle = +(Math.round(U.wrapDeg(angle) / WHEEL_ANGLE_STEP) * WHEEL_ANGLE_STEP).toFixed(1) % 360;
    return { angle: angle, amount: amount };
  };

  /** '#rrggbb' drawn at the puck position of wheel value v ({ angle, amount }) — inverse of wheelFromColor. */
  P.wheelColor = function (v) {
    var W = P.WHEEL, t = U.clamp01(U.finite(v && v.amount, 0));
    return P.hsvToHex(U.finite(v && v.angle, 0), W.sat * Math.pow(t, W.satExp), W.val + W.valGain * Math.pow(t, W.valExp));
  };

  // ---------------------------------------------------------------------------
  // Generic bounded minimizer (deterministic)
  // ---------------------------------------------------------------------------
  // dims: [{ lo, hi, wrap, step, n }] — n grid points per dim (a wrapped dim spreads
  // them over [lo, hi), the others over [lo, hi]); step = the param's own lattice
  // (0 = continuous). Strategy: evaluate the start (current params) and the grid;
  // pattern-search (all 3^N − 1 compass and diagonal moves, best move wins, halve the
  // steps when none improves) from the start and the 3 best grid points that are not
  // grid neighbours; snap the winner to the step lattice (the best of the 2^N
  // surrounding lattice points). Ties keep the earlier point, so on a flat objective
  // the start (the current params) is kept.
  var EPS = 1e-12;
  var DIRS = {};
  function dirsFor(n) {
    if (DIRS[n]) return DIRS[n];
    var out = [], total = Math.pow(3, n);
    for (var k = 0; k < total; k++) {
      var d = [], m = k, zero = true;
      for (var i = 0; i < n; i++) { var v = (m % 3) - 1; m = (m - (m % 3)) / 3; d.push(v); if (v) zero = false; }
      if (!zero) out.push(d);
    }
    // axis moves first (cheaper to reason about; order only breaks exact ties)
    out.sort(function (a, b) { return nz(a) - nz(b); });
    return (DIRS[n] = out);
  }
  function nz(d) { var c = 0; for (var i = 0; i < d.length; i++) if (d[i]) c++; return c; }

  function boundDim(dim, v) {
    if (dim.wrap) { var span = dim.hi - dim.lo; v = dim.lo + (v - dim.lo) - Math.floor((v - dim.lo) / span) * span; return v >= dim.hi ? dim.lo : v; }
    return v < dim.lo ? dim.lo : (v > dim.hi ? dim.hi : v);
  }
  function spacingOf(dim) { return dim.wrap ? (dim.hi - dim.lo) / dim.n : (dim.hi - dim.lo) / Math.max(1, dim.n - 1); }
  function minStepOf(dim) { return dim.step > 0 ? dim.step / 4 : (dim.hi - dim.lo) * 1e-4; }
  function decimals(step) {
    if (!(step > 0)) return 12;
    var s = String(step), e = s.indexOf('e-');
    if (e >= 0) return Math.min(12, +s.slice(e + 2));
    var dot = s.indexOf('.');
    return dot < 0 ? 0 : Math.min(12, s.length - dot - 1);
  }
  /** Rounds v to the dim's lattice like the Studio's sliders (round(v / step) · step, clamped/wrapped). */
  function quantize(dim, v) {
    if (dim.step > 0) v = Math.round(v / dim.step) * dim.step;
    return +boundDim(dim, +v.toFixed(decimals(dim.step))).toFixed(decimals(dim.step));
  }
  function sameX(a, b) { for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }

  function minimize(f, dims, x0, budget) {
    var N = dims.length, evals = 0, dirs = dirsFor(N);
    budget = budget || 4000;
    function ev(x) { evals++; var v = f(x); return isFinite(v) ? v : Infinity; }
    var start = { x: dims.map(function (d, i) { return boundDim(d, U.finite(x0[i], d.lo)); }) };
    start.v = ev(start.x);

    // 1. grid
    var grid = [], idx = dims.map(function () { return 0; });
    for (;;) {
      var gx = dims.map(function (d, i) { return d.wrap ? d.lo + idx[i] * spacingOf(d) : (d.n > 1 ? d.lo + (d.hi - d.lo) * idx[i] / (d.n - 1) : d.lo); });
      grid.push({ x: gx, v: ev(gx), idx: idx.slice(), order: grid.length });
      var k = 0;
      while (k < N && ++idx[k] >= dims[k].n) { idx[k] = 0; k++; }
      if (k >= N) break;
    }
    grid.sort(function (a, b) { return (a.v - b.v) || (a.order - b.order); });
    function near(a, b) {
      for (var i = 0; i < N; i++) {
        var d = Math.abs(a.idx[i] - b.idx[i]);
        if (dims[i].wrap) d = Math.min(d, dims[i].n - d);
        if (d > 1) return false;
      }
      return true;
    }
    var starts = [start];
    var picked = [];
    for (var g = 0; g < grid.length && picked.length < 3; g++) {
      if (!isFinite(grid[g].v)) break;
      if (picked.every(function (p) { return !near(p, grid[g]); })) picked.push(grid[g]);
    }
    starts = starts.concat(picked);

    // 2. pattern search from each start
    function refine(s0) {
      var x = s0.x.slice(), v = s0.v, st = dims.map(spacingOf);
      while (evals < budget) {
        var bx = null, bv = v;
        for (var j = 0; j < dirs.length; j++) {
          var y = new Array(N);
          for (var i = 0; i < N; i++) y[i] = boundDim(dims[i], x[i] + dirs[j][i] * st[i]);
          if (sameX(x, y)) continue;
          var vy = ev(y);
          if (vy < bv - EPS) { bv = vy; bx = y; }
        }
        if (bx) { x = bx; v = bv; continue; }
        var done = true;
        for (var q = 0; q < N; q++) { st[q] /= 2; if (st[q] >= minStepOf(dims[q])) done = false; }
        if (done) break;
      }
      return { x: x, v: v };
    }
    var best = null;
    for (var s = 0; s < starts.length; s++) {
      var r = refine(starts[s]);
      if (!best || r.v < best.v - EPS) best = r;
    }

    // 3. snap to the params' lattice
    var opts = dims.map(function (d, i) {
      if (!(d.step > 0)) return [best.x[i]];
      var a = Math.floor(best.x[i] / d.step) * d.step, o = [quantize(d, a), quantize(d, a + d.step)];
      return o[0] === o[1] ? [o[0]] : o;
    });
    var snapped = null, combos = [[]];
    opts.forEach(function (o) {
      var next = [];
      combos.forEach(function (c) { o.forEach(function (v) { next.push(c.concat([v])); }); });
      combos = next;
    });
    combos.forEach(function (x) {
      var v = ev(x), dist = 0;
      for (var i = 0; i < N; i++) {
        var dd = dims[i].wrap ? U.angleDiff(x[i], best.x[i]) : x[i] - best.x[i];
        dist += dd * dd / ((dims[i].hi - dims[i].lo) * (dims[i].hi - dims[i].lo));
      }
      if (!snapped || v < snapped.v - EPS || (Math.abs(v - snapped.v) <= EPS && dist < snapped.dist)) snapped = { x: x, v: v, dist: dist };
    });
    // Never trade the current params for a worse (or merely equal) lattice point.
    if (!(snapped.v < start.v - EPS)) snapped = { x: start.x, v: start.v };
    // best: the continuous optimum, before the snap (what the params' range allows).
    return { x: snapped.x, v: snapped.v, start: start.v, best: Math.min(best.v, snapped.v), evals: evals };
  }

  // ---------------------------------------------------------------------------
  // Neutralize
  // ---------------------------------------------------------------------------
  function defOf(d) { return typeof d === 'string' ? LS.getTool(d) : (d && d.params ? d : null); }
  function specOf(def, key) {
    for (var i = 0; i < def.params.length; i++) if (def.params[i].key === key) return def.params[i];
    return null;
  }

  /** Normalized neutralize target: { keys: [...] } (number params) or { wheel: key }; null if unusable. */
  function targetOf(def, target) {
    if (target === undefined || target === null) target = def.neutralize ? { keys: def.neutralize } : null;
    if (typeof target === 'string') {
      var s0 = specOf(def, target);
      target = s0 && s0.type === 'wheel' ? { wheel: target } : { keys: [target] };
    } else if (Array.isArray(target)) target = { keys: target };
    if (!target || typeof target !== 'object') return null;
    if (typeof target.wheel === 'string') {
      var ws = specOf(def, target.wheel);
      return ws && ws.type === 'wheel' ? { wheel: target.wheel } : null;
    }
    var keys = target.keys;
    if (!Array.isArray(keys) || !keys.length || keys.length > 3) return null;
    for (var i = 0; i < keys.length; i++) {
      var s = specOf(def, keys[i]);
      if (!s || s.type !== 'number' || !isNum(s.min) || !isNum(s.max) || !(s.max > s.min)) return null;
      if (keys.indexOf(keys[i]) !== i) return null;
    }
    return { keys: keys.slice() };
  }

  /** Search space for a target: dims + get(params) -> x[] + put(x) -> patch. */
  function spaceOf(def, t) {
    if (t.wheel) {
      var key = t.wheel;
      return {
        dims: [{ lo: 0, hi: 360, wrap: true, step: WHEEL_ANGLE_STEP, n: 24 }, { lo: 0, hi: 1, wrap: false, step: WHEEL_AMOUNT_STEP, n: 21 }],
        get: function (p) { return [p[key].angle, p[key].amount]; },
        put: function (x) { var o = {}; o[key] = { angle: x[0], amount: x[1] }; return o; }
      };
    }
    var specs = t.keys.map(function (k) { return specOf(def, k); });
    var n = specs.length === 1 ? 41 : (specs.length === 2 ? 21 : 9);
    return {
      dims: specs.map(function (s) { return { lo: s.min, hi: s.max, wrap: false, step: s.step > 0 ? s.step : 0, n: n }; }),
      get: function (p) { return specs.map(function (s) { return p[s.key]; }); },
      put: function (x) { var o = {}; specs.forEach(function (s, i) { o[s.key] = x[i]; }); return o; }
    };
  }

  /**
   * Solves `target` params of colour tool `toolType` so that `rgbLinear` (the colour
   * arriving at the tool, linear light) comes out neutral: minimizes the OKLab chroma
   * of def.color(normalized params)(rgbLinear) — no maths specific to a tool.
   *  target: { keys: ['temperature', 'tint'] } (number params, 1–3) | { wheel: 'shadows' }
   *          (angle wraps in [0, 360), amount 0..1) | omitted: the tool's own `neutralize` list.
   * Returns { patch, before, after, partial, evals } or null (unknown/spatial tool, bad
   * target, sample not a colour):
   *  patch   values for the target params only, on their step lattice (wheels: 0.1°, 0.001);
   *          the current values when nothing beats them (already neutral, or the tool
   *          cannot change this colour); a wheel solved to amount 0 keeps its angle;
   *  before  OKLab chroma of the output with the current params; after: with the patch
   *          (the step lattice alone leaves well under 1e-3);
   *  partial the best the params' range allows (before the snap) is above P.PARTIAL:
   *          the cast is stronger than the range.
   */
  P.solveNeutral = function (toolType, params, target, rgbLinear) {
    var def = defOf(toolType);
    if (!def || def.kind !== 'color' || typeof def.color !== 'function') return null;
    var rgb = triplet(rgbLinear);
    if (!rgb) return null;
    var t = targetOf(def, target);
    if (!t) return null;
    var base = LS.params.normalize(def, params || {});
    var space = spaceOf(def, t);
    var ctx = Object.create(LS.makeContext(1000, 1000, { quality: 'final' }));
    ctx.seed = 0;
    var c = [0, 0, 0], lab = [0, 0, 0];
    var f = function (x) {
      var p = LS.params.normalize(def, Object.assign({}, base, space.put(x)));
      c[0] = rgb[0]; c[1] = rgb[1]; c[2] = rgb[2];
      def.color(p, ctx)(c);
      C.linearToOklab(pos(c[0]), pos(c[1]), pos(c[2]), lab);
      return Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2]);
    };
    var x0 = space.get(base);
    var r = minimize(f, space.dims, x0);
    var x = r.x.slice();
    if (t.wheel && x[1] === 0) x[0] = base[t.wheel].angle;   // no tint: keep the wheel's angle
    return { patch: space.put(x), before: r.start, after: r.v, partial: r.best > P.PARTIAL, evals: r.evals };
  };

  /** Patch that neutralizes `rgbLinear` (see solveNeutral), or null. */
  P.neutralize = function (toolType, params, target, rgbLinear) {
    var r = P.solveNeutral(toolType, params, target, rgbLinear);
    return r ? r.patch : null;
  };

  // ---------------------------------------------------------------------------
  // Pick hints
  // ---------------------------------------------------------------------------
  var KINDS = ['color', 'hue', 'hueOffset', 'wheel', 'neutralize'];
  var FROM = ['shown', 'input'];

  function fromOf(h, dflt) { return h && FROM.indexOf(h.from) >= 0 ? h.from : dflt; }

  /**
   * Everything a picked colour can set on tool `def` (a def or a type), in the order a
   * UI should offer it (the first is the tool's primary target, e.g. for an "I" key):
   * the tool-level neutralize, then each param in spec order.
   *  { id, kind, key, keys, label, from, ... }
   *   kind 'neutralize' — a picked colour is made neutral. key: the wheel, or null for
   *        the tool-level list (keys); from: 'input'.
   *   kind 'color'      — a 'color' param takes the picked hex (every one, unless pick: false).
   *   kind 'hue'        — a number param takes the picked HSV hue, clamped into range
   *        [min, max]; amount: the number param set from the saturation; spread: the number
   *        param set from a drag's hue spread.
   *   kind 'hueOffset'  — a number param takes the picked hue minus params[base].
   *   kind 'wheel'      — a wheel takes the colour's position on the wheel (every wheel).
   *  keys = the params a pick writes; from = where to sample: 'shown' (the viewer
   *  image) or 'input' (the colour arriving at the tool: Session.renderBefore).
   */
  P.targetsOf = function (d) {
    var def = defOf(d);
    if (!def) return [];
    var out = [];
    if (def.kind === 'color' && targetOf(def, def.neutralize ? { keys: def.neutralize } : null)) {
      out.push({ id: 'neutralize', kind: 'neutralize', key: null, keys: def.neutralize.slice(), label: 'Neutral', from: 'input' });
    }
    def.params.forEach(function (s) {
      var h = s.pick;
      if (h === false) return;
      h = h && typeof h === 'object' ? h : null;
      var label = s.label || s.key;
      if (s.type === 'color') {
        out.push({ id: s.key + ':color', kind: 'color', key: s.key, keys: [s.key], label: label, from: fromOf(h, 'shown') });
      } else if (s.type === 'wheel') {
        if (h && h.neutralize && def.kind === 'color') {
          out.push({ id: s.key + ':neutralize', kind: 'neutralize', key: s.key, keys: [s.key], label: label, from: 'input' });
        }
        out.push({ id: s.key + ':wheel', kind: 'wheel', key: s.key, keys: [s.key], label: label, from: fromOf(h, 'shown') });
      } else if (s.type === 'number' && h && (h.as === 'hue' || h.as === 'hueOffset')) {
        var t = { id: s.key + ':' + h.as, kind: h.as, key: s.key, keys: [s.key], label: label, from: fromOf(h, 'shown'), range: [s.min, s.max] };
        if (h.as === 'hue') {
          if (numberSpec(def, h.amount)) { t.amount = h.amount; t.keys.push(h.amount); }
          if (numberSpec(def, h.spread)) { t.spread = h.spread; t.keys.push(h.spread); }
        } else if (numberSpec(def, h.base)) t.base = h.base;
        out.push(t);
      }
    });
    return out;
  };
  function numberSpec(def, key) {
    var s = typeof key === 'string' ? specOf(def, key) : null;
    return s && s.type === 'number' ? s : null;
  }

  /** Problems with the pick hints of `def` (bad keys, wrong param types); [] when fine. */
  P.checkHints = function (d) {
    var def = defOf(d), out = [];
    if (!def) return ['unknown tool'];
    var where = def.type + ': ';
    if (def.neutralize !== undefined) {
      if (def.kind !== 'color') out.push(where + 'neutralize needs a color tool');
      if (!targetOf(def, { keys: def.neutralize })) out.push(where + 'neutralize must list 1-3 distinct number params with a min < max');
    }
    def.params.forEach(function (s) {
      var h = s.pick, at = where + s.key + '.pick ';
      if (h === undefined || h === false) return;
      if (!h || typeof h !== 'object') { out.push(at + 'must be an object or false'); return; }
      if (h.from !== undefined && FROM.indexOf(h.from) < 0) out.push(at + 'from must be ' + FROM.join(' or '));
      if (h.neutralize) {
        if (s.type !== 'wheel') out.push(at + 'neutralize is for wheel params');
        if (def.kind !== 'color') out.push(at + 'neutralize needs a color tool');
      }
      if (h.as !== undefined) {
        if (['hue', 'hueOffset', 'color', 'wheel'].indexOf(h.as) < 0) { out.push(at + 'unknown as: ' + h.as); return; }
        var need = h.as === 'color' ? 'color' : (h.as === 'wheel' ? 'wheel' : 'number');
        if (s.type !== need) out.push(at + 'as ' + h.as + ' needs a ' + need + ' param');
        if (h.as === 'hue' && s.type === 'number' && !(s.max > s.min)) out.push(at + 'needs min < max');
        if (h.as === 'hueOffset' && !numberSpec(def, h.base)) out.push(at + 'base must name a number param');
      } else if (!h.neutralize) out.push(at + 'needs as or neutralize');
      ['amount', 'spread', 'base'].forEach(function (k) {
        if (h[k] !== undefined && (!numberSpec(def, h[k]) || h[k] === s.key)) out.push(at + k + ' must name another number param');
      });
      if ((h.amount !== undefined || h.spread !== undefined) && h.as !== 'hue') out.push(at + 'amount/spread go with as: hue');
      if (h.base !== undefined && h.as !== 'hueOffset') out.push(at + 'base goes with as: hueOffset');
    });
    return out;
  };

  function findTarget(def, target) {
    var list = P.targetsOf(def);
    if (target === undefined || target === null) return list[0] || null;
    if (typeof target === 'string') {
      for (var i = 0; i < list.length; i++) if (list[i].id === target) return list[i];
      for (i = 0; i < list.length; i++) if (list[i].key === target) return list[i];
      return null;
    }
    if (typeof target === 'object' && KINDS.indexOf(target.kind) >= 0 && target.id) return findTarget(def, target.id);
    if (typeof target === 'object' && typeof target.key === 'string') return findTarget(def, target.key);   // a param spec
    return null;
  }

  function isSampleList(s) {
    return !!s && typeof s !== 'string' && typeof s.length === 'number' && s.length > 0 && typeof s[0] !== 'number';
  }
  /** One colour for a sample or a list of samples: their linear-light mean, as a renderer sample. */
  function oneSample(s) {
    if (!isSampleList(s)) {
      var l0 = P.linearOf(s);
      return l0 ? { linear: l0, display: P.displayOf(s) } : null;
    }
    var acc = [0, 0, 0], n = 0;
    for (var i = 0; i < s.length; i++) {
      var l = P.linearOf(s[i]);
      if (!l) continue;
      acc[0] += l[0]; acc[1] += l[1]; acc[2] += l[2]; n++;
    }
    if (!n) return null;
    acc = [acc[0] / n, acc[1] / n, acc[2] / n];
    return { linear: acc, display: [C.toDisplay(acc[0]), C.toDisplay(acc[1]), C.toDisplay(acc[2])] };
  }

  /** Hue h into [min, max]: unchanged when inside, else the circularly nearer bound. */
  function clampHue(h, min, max) {
    if (max - min >= 360) return { hue: U.wrapDeg(h), clamped: false };
    var w = U.wrapDeg(h);
    for (var k = -1; k <= 1; k++) { var v = w + 360 * k; if (v >= min && v <= max) return { hue: v, clamped: false }; }
    return Math.abs(U.angleDiff(w, min)) <= Math.abs(U.angleDiff(w, max)) ? { hue: min, clamped: true } : { hue: max, clamped: true };
  }
  function numDim(s) { return { lo: s.min, hi: s.max, wrap: false, step: s.step > 0 ? s.step : 0 }; }
  function fmtDeg(v) { return Math.round(v) + '°'; }

  /**
   * Turns a picked colour into a param patch for tool `def` (a def or a type).
   *  target: an entry of targetsOf(def), its id ('shadows:wheel'), a param spec or key
   *          (that param's first target), or omitted (the tool's primary target).
   *  sample: the picked colour (see the top of this file); hue targets with `spread` also
   *          take a list of samples (a drag), other targets average a list in linear light.
   *  params: the tool's current params.
   * Returns { patch, note, clamped?, partial?, residual? } or null when the colour gives
   * nothing to apply (a hue pick on a grey: HSV saturation < MIN_SAT; an unknown target;
   * not a colour). Apply with one undoable edit: S.setParams(toolId, r.patch, { final: true }).
   * note: a short remark for a toast when the result is not exactly the colour picked
   * (hue clamped into the param range, cast only partly neutralized), else null.
   */
  P.resolvePick = function (d, target, sample, params) {
    var def = defOf(d);
    if (!def) return null;
    var t = findTarget(def, target);
    if (!t) return null;
    var p = LS.params.normalize(def, params || {});
    var patch = {}, note = null, res = { patch: patch, note: null };

    if (t.kind === 'hue' && t.spread && isSampleList(sample) && sample.length > 1) {
      var st = P.hueStats(sample);
      if (!st) return null;
      var hs = specOf(def, t.key), ch = clampHue(st.center, hs.min, hs.max);
      patch[t.key] = quantize(numDim(hs), ch.hue === 360 ? 0 : ch.hue);
      var ss = specOf(def, t.spread);
      patch[t.spread] = quantize(numDim(ss), P.rangeFromSpread(st.spread, ss.min, ss.max));
      if (t.amount) {
        var one = oneSample(sample), ha = one && P.hueAmountOf(one);
        if (ha) patch[t.amount] = quantize(numDim(specOf(def, t.amount)), ha.amount);
      }
      if (ch.clamped) { res.clamped = true; note = 'Hue clamped to ' + fmtDeg(hs.min) + '–' + fmtDeg(hs.max); }
      res.note = note;
      return res;
    }

    var smp = oneSample(sample);
    if (!smp) return null;

    switch (t.kind) {
      case 'color':
        patch[t.key] = C.rgbToHex(smp.display[0], smp.display[1], smp.display[2]);
        break;
      case 'wheel':
        patch[t.key] = P.wheelFromColor(smp, p[t.key].angle);
        break;
      case 'hue': {
        var hh = t.amount ? P.hueAmountOf(smp) : null, hue = t.amount ? (hh && hh.hue) : P.hueOf(smp);
        if (hue === null || hue === undefined) return null;
        var spec = specOf(def, t.key), cl = clampHue(hue, spec.min, spec.max);
        var full = spec.max - spec.min >= 360;
        var q = quantize(numDim(spec), cl.hue);
        patch[t.key] = full && q >= spec.min + 360 ? spec.min : q;
        if (t.amount) patch[t.amount] = quantize(numDim(specOf(def, t.amount)), hh.amount);
        if (cl.clamped) { res.clamped = true; note = 'Hue clamped to ' + fmtDeg(spec.min) + '–' + fmtDeg(spec.max); }
        break;
      }
      case 'hueOffset': {
        var ho = P.hueOf(smp);
        if (ho === null) return null;
        var os = specOf(def, t.key), baseHue = t.base ? p[t.base] : 0;
        patch[t.key] = quantize(numDim(os), U.angleDiff(ho, baseHue));
        break;
      }
      case 'neutralize': {
        var sol = P.solveNeutral(def, p, t.key ? { wheel: t.key } : { keys: t.keys }, smp.linear);
        if (!sol) return null;
        Object.keys(sol.patch).forEach(function (k) { patch[k] = sol.patch[k]; });
        res.residual = sol.after;
        if (sol.partial) { res.partial = true; note = 'Partly neutralized: the cast is stronger than this control reaches'; }
        break;
      }
      default:
        return null;
    }
    res.note = note;
    return res;
  };
})(globalThis.ChimeraFX);


/* ---- engine/src/tools/10-light-tone.js ---- */
/*
 * ChimeraFX tools — Light & Tone: exposure, contrast, levels, curves, highlight
 * rolloff, fade, spot exposure.
 *
 * Reference implementation for tool authors: see docs/ENGINE.md.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;
  var ALL = LS.HOME_STAGES.slice(); // every home stage (Top takes any tool anyway)

  function signed(v, dec) { return (v > 0 ? '+' : '') + v.toFixed(dec); }

  // ---------------------------------------------------------------------------
  LS.registerTool({
    type: 'exposure',
    name: 'Exposure',
    group: 'Light & Tone',
    icon: 'sun',
    stages: ALL,
    defaultStage: 'subject',
    description: 'Brightens or darkens the whole image in photographic stops, like opening or closing the aperture.',
    params: [
      { key: 'stops', label: 'Exposure', type: 'number', min: -5, max: 5, step: 0.01, default: 0, unit: 'stops' },
      { key: 'offset', label: 'Black Offset', type: 'number', min: -0.1, max: 0.1, step: 0.001, default: 0, advanced: true,
        hint: 'Adds a small constant in linear light: lifts (+) or crushes (−) the deepest shadows.' }
    ],
    isIdentity: function (p) { return p.stops === 0 && p.offset === 0; },
    summary: function (p) { return signed(p.stops, 2) + ' stops'; },
    color: function (p) {
      var k = Math.pow(2, p.stops), o = p.offset;
      return function (c) {
        for (var i = 0; i < 3; i++) { var v = c[i] * k + o; c[i] = v > 0 ? v : 0; }
      };
    }
  });

  // ---------------------------------------------------------------------------
  // Display-space S-curve with fixed black, white and pivot points.
  // Below the pivot: y = p (x/p)^k ; above: y = 1 - (1-p) ((1-x)/(1-p))^k.
  // The slope at the pivot is k, so amount > 0 adds contrast.
  function contrastFn(amount, pivot) {
    var k = Math.pow(2, amount * 1.6), p = pivot;
    return function (x) {
      if (!(x > 0)) return 0;
      if (x < p) return p * Math.pow(x / p, k);
      if (x <= 1) return 1 - (1 - p) * Math.pow((1 - x) / (1 - p), k);
      return k >= 1 ? 1 : x; // above white: clip when adding contrast, pass through when reducing
    };
  }

  LS.registerTool({
    type: 'contrast',
    name: 'Contrast',
    group: 'Light & Tone',
    icon: 'contrast',
    stages: ['subject', 'camera', 'post'],
    defaultStage: 'subject',
    description: 'S-curve contrast around a pivot: deepens shadows and brightens highlights (or flattens them).',
    params: [
      { key: 'amount', label: 'Contrast', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent' },
      { key: 'pivot', label: 'Pivot', type: 'number', min: 0.1, max: 0.9, step: 0.01, default: 0.46,
        hint: 'Tone that stays fixed. Lower keeps more shadow detail, higher protects highlights.' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) { return signed(Math.round(p.amount * 100), 0) + '%'; },
    color: function (p) {
      var f = contrastFn(p.amount, p.pivot);
      return function (c) {
        for (var i = 0; i < 3; i++) c[i] = C.toLinear(f(C.toDisplay(c[i])));
      };
    }
  });

  // ---------------------------------------------------------------------------
  LS.registerTool({
    type: 'levels',
    name: 'Levels',
    group: 'Light & Tone',
    icon: 'levels',
    stages: ['subject', 'post'],
    defaultStage: 'post',
    description: 'Classic input/output levels with a midtone gamma, in display space.',
    params: [
      { key: 'inBlack', label: 'Input Black', type: 'number', min: 0, max: 0.5, step: 0.001, default: 0, display: 'percent' },
      { key: 'inWhite', label: 'Input White', type: 'number', min: 0.5, max: 1, step: 0.001, default: 1, display: 'percent' },
      { key: 'gamma', label: 'Midtones', type: 'number', min: 0.2, max: 5, step: 0.01, default: 1, unit: 'x',
        hint: 'Above 1 brightens midtones, below 1 darkens them.' },
      { key: 'outBlack', label: 'Output Black', type: 'number', min: 0, max: 0.5, step: 0.001, default: 0, display: 'percent' },
      { key: 'outWhite', label: 'Output White', type: 'number', min: 0.5, max: 1, step: 0.001, default: 1, display: 'percent' }
    ],
    isIdentity: function (p) {
      return p.inBlack === 0 && p.inWhite === 1 && p.gamma === 1 && p.outBlack === 0 && p.outWhite === 1;
    },
    summary: function (p) { return Math.round(p.inBlack * 255) + ' / ' + p.gamma.toFixed(2) + ' / ' + Math.round(p.inWhite * 255); },
    color: function (p) {
      var ib = p.inBlack, range = Math.max(1e-4, p.inWhite - p.inBlack), ig = 1 / p.gamma;
      var ob = p.outBlack, orange = p.outWhite - p.outBlack;
      return function (c) {
        for (var i = 0; i < 3; i++) {
          var t = (C.toDisplay(c[i]) - ib) / range;
          t = t > 0 ? Math.pow(t, ig) : 0;
          c[i] = C.toLinear(ob + t * orange);
        }
      };
    }
  });

  // ---------------------------------------------------------------------------
  LS.registerTool({
    type: 'curves',
    name: 'Curves',
    group: 'Light & Tone',
    icon: 'curve',
    stages: ['subject', 'camera', 'post'],
    defaultStage: 'post',
    description: 'Tone curves for the master (RGB) and the red, green and blue channels, in display space.',
    params: [
      { key: 'curve', label: 'Curve', type: 'curve', default: { master: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] } }
    ],
    isIdentity: function (p) {
      return LS.curves.isIdentity(p.curve.master) && LS.curves.isIdentity(p.curve.r) &&
        LS.curves.isIdentity(p.curve.g) && LS.curves.isIdentity(p.curve.b);
    },
    summary: function (p) {
      var n = ['r', 'g', 'b'].filter(function (k) { return !LS.curves.isIdentity(p.curve[k]); });
      return (LS.curves.isIdentity(p.curve.master) ? '' : 'RGB') + (n.length ? (LS.curves.isIdentity(p.curve.master) ? '' : ' + ') + n.join('').toUpperCase() : '');
    },
    color: function (p) {
      // Master curve first, then the per-channel curves.
      var m = LS.curves.fn(p.curve.master), cr = LS.curves.fn(p.curve.r), cg = LS.curves.fn(p.curve.g), cb = LS.curves.fn(p.curve.b);
      return function (c) {
        c[0] = C.toLinear(cr(m(C.toDisplay(c[0]))));
        c[1] = C.toLinear(cg(m(C.toDisplay(c[1]))));
        c[2] = C.toLinear(cb(m(C.toDisplay(c[2]))));
      };
    }
  });

  // ---------------------------------------------------------------------------
  LS.registerTool({
    type: 'highlightRolloff',
    name: 'Highlight Rolloff',
    group: 'Light & Tone',
    icon: 'rolloff',
    stages: ['camera', 'post'],
    defaultStage: 'camera',
    description: 'Film-like shoulder: highlights above the knee compress smoothly toward white instead of clipping.',
    params: [
      { key: 'knee', label: 'Knee', type: 'number', min: 0.5, max: 1, step: 0.01, default: 0.8, display: 'percent',
        hint: 'Display level where the compression starts.' },
      { key: 'strength', label: 'Strength', type: 'number', min: 0, max: 1, step: 0.01, default: 1, display: 'percent' }
    ],
    isIdentity: function (p) { return p.strength === 0; },
    summary: function (p) { return 'Knee ' + Math.round(p.knee * 100) + '%'; },
    color: function (p) {
      var k = C.toLinear(p.knee), span = Math.max(1e-4, 1 - k), s = p.strength;
      return function (c) {
        for (var i = 0; i < 3; i++) {
          var x = c[i];
          if (x > k) {
            var y = k + span * (1 - Math.exp(-(x - k) / span)); // C1-continuous at the knee, asymptote at 1
            c[i] = x + (y - x) * s;
          }
        }
      };
    }
  });

  // ---------------------------------------------------------------------------
  LS.registerTool({
    type: 'fade',
    name: 'Fade',
    group: 'Light & Tone',
    icon: 'fade',
    stages: ['post', 'camera'],
    defaultStage: 'post',
    description: 'Matte finish: lifts the blacks (optionally tinted) and pulls down the whites.',
    params: [
      { key: 'lift', label: 'Lift Blacks', type: 'number', min: 0, max: 0.4, step: 0.005, default: 0.1, display: 'percent' },
      { key: 'liftColor', label: 'Black Tint', type: 'color', default: '#808080',
        hint: 'Mid grey keeps the lifted blacks neutral; pick a color to tint them.' },
      { key: 'crush', label: 'Lower Whites', type: 'number', min: 0, max: 0.4, step: 0.005, default: 0, display: 'percent' }
    ],
    isIdentity: function (p) { return p.lift === 0 && p.crush === 0; },
    summary: function (p) { return 'Lift ' + Math.round(p.lift * 100) + '%' + (p.crush ? ', whites −' + Math.round(p.crush * 100) + '%' : ''); },
    color: function (p) {
      var col = C.hexToRgb(p.liftColor), y = C.luma(col[0], col[1], col[2]);
      var t = y > 1e-4 ? [col[0] / y, col[1] / y, col[2] / y] : [1, 1, 1];
      var w = 1 - p.crush;
      var L = [0, 0, 0];
      for (var i = 0; i < 3; i++) L[i] = U.clamp(p.lift * t[i], 0, 0.8);
      return function (c) {
        for (var j = 0; j < 3; j++) {
          var d = C.toDisplay(c[j]);
          c[j] = C.toLinear(L[j] + d * (w - L[j]));
        }
      };
    }
  });

  // ---------------------------------------------------------------------------
  LS.registerTool({
    type: 'spotExposure',
    name: 'Spot Exposure',
    group: 'Light & Tone',
    icon: 'spot',
    stages: ['subject', 'matte'],
    defaultStage: 'subject',
    description: 'Brightens or darkens a soft circular area — add light to a face or a subject.',
    params: [
      { key: 'center', label: 'Center', type: 'point', default: { x: 0.5, y: 0.45 } },
      { key: 'radius', label: 'Size', type: 'number', min: 0.02, max: 1.5, step: 0.01, default: 0.35 },
      { key: 'softness', label: 'Softness', type: 'number', min: 0.01, max: 1.5, step: 0.01, default: 0.4 },
      { key: 'roundness', label: 'Roundness', type: 'number', min: 0, max: 1, step: 0.01, default: 1, advanced: true,
        hint: '1 = circle, 0 = ellipse matching the frame.' },
      { key: 'stops', label: 'Exposure', type: 'number', min: -4, max: 4, step: 0.01, default: 0.5, unit: 'stops' },
      { key: 'outside', label: 'Affect outside instead', type: 'bool', default: false }
    ],
    isIdentity: function (p) { return p.stops === 0; },
    summary: function (p) { return signed(p.stops, 2) + ' stops' + (p.outside ? ' outside' : ''); },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height, rgb = img.rgb;
      var mask = LS.masks.radial({ cx: p.center.x, cy: p.center.y, radius: p.radius, softness: p.softness,
        roundness: p.roundness, invert: !p.outside }, w, h);
      var ln = p.stops * Math.LN2;
      for (var y = 0; y < h; y++) {
        var v = (y + 0.5) / h;
        for (var x = 0; x < w; x++) {
          var m = mask((x + 0.5) / w, v);
          if (m <= 0) continue;
          var k = Math.exp(ln * m), o = (y * w + x) * 3;
          rgb[o] *= k; rgb[o + 1] *= k; rgb[o + 2] *= k;
        }
      }
    }
  });
})(globalThis.ChimeraFX);


/* ---- engine/src/tools/20-color.js ---- */
/*
 * ChimeraFX tools — Color: saturation & vibrance, warm/cool, three-way color
 * corrector, HSL range, teal & orange, split tone, tint, photo filter,
 * duotone and black & white.
 *
 * Every tool here is a pure per-pixel "color" tool, so any run of them is
 * baked into a single 3D LUT by the pipeline. Conventions (docs/ENGINE.md):
 *  - c = [r, g, b] is LINEAR Rec.709 light, >= 0, possibly > 1 (headroom);
 *  - perceptual edits (saturation, hue, lightness, tints) are done in OKLab /
 *    OKLCh; display-referred ones (blend modes, lift/gamma/gain, gradient
 *    maps, contrast curves) on sRGB-encoded values;
 *  - hue parameters are HSV hue degrees of display colors, i.e. what the UI's
 *    hue slider shows. Hue selections and rotations work on the pixel's own
 *    HSV hue (uniform along the gamut boundary, unlike OKLCh hue, which
 *    squeezes HSV 225–240° into a fraction of a degree); tint directions are
 *    mapped onto OKLCh hue through a table, so "30°" always means that orange;
 *  - edited colors that leave the gamut are pulled back toward an in-gamut
 *    anchor (the unedited color, or the hue-rotated / lightness-matched color
 *    the edit starts from) with a soft knee — never plain per-channel clipping,
 *    which shifts hue and flattens strong pushes into patches. Display-range
 *    colors stay within [0, 1]; HDR highlights (> 1) keep their headroom.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color, M = LS.masks;
  var LR = 0.2126, LG = 0.7152, LB = 0.0722;   // Rec.709 luminance weights
  var DEG = Math.PI / 180;

  // ---------------------------------------------------------------------------
  // Shared helpers
  // ---------------------------------------------------------------------------
  function signed(v, dec) { return (v > 0 ? '+' : '') + v.toFixed(dec || 0); }
  function pct(v) { return Math.round(v * 100) + '%'; }
  function spct(v) { return signed(Math.round(v * 100)) + '%'; }
  /** Sanitizes one channel: NaN / negative -> 0, absurd values capped. */
  function pos(x) { return x > 0 ? (x < 1e6 ? x : 1e6) : 0; }

  var HUE_NAMES = ['red', 'orange', 'yellow', 'lime', 'green', 'mint', 'teal', 'azure', 'blue', 'violet', 'magenta', 'pink'];
  /** Short color name for an HSV hue (for chip summaries). */
  function hueName(h) { return HUE_NAMES[Math.round(U.wrapDeg(h) / 30) % 12]; }
  function hexName(hex) {
    var d = C.hexToRgb(hex), hsv = C.rgbToHsv(d[0], d[1], d[2]);
    if (hsv[1] < 0.08) return hsv[2] < 0.15 ? 'black' : (hsv[2] > 0.9 ? 'white' : 'grey');
    return hueName(hsv[0]);
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  // --- Gamut mapping ---------------------------------------------------------
  /** Upper channel bound for an edited color: display range, or the original's own headroom. */
  function topOf(r, g, b) {
    var m = r > g ? (r > b ? r : b) : (g > b ? g : b);
    return m > 1 ? m : 1;
  }
  function clampRGB(c, top) {
    for (var i = 0; i < 3; i++) { var v = c[i]; c[i] = v > 0 ? (v < top ? v : top) : 0; }
    return c;
  }

  // Why not reduce chroma along constant-OKLCh-hue rays until the color fits?
  // Near blue (HSV 220–240°) and pale yellow the gamut surface folds back across
  // those rays: the R = 0 face runs almost radially, so a ray can leave the
  // gamut, hover a hair outside and come back. Wherever the boundary is put
  // along such a ray, it jumps between neighbouring hues (seams in skies at
  // saturation 200%, split tone, teal & orange). The RGB cube is convex, so a
  // straight line from an inside anchor leaves it exactly once: mapping along
  // that line is continuous everywhere.
  var GM_ROLL = 0.2;      // the last 20% of the way to the boundary is a soft roll-off
  var GM_SLIP_HI = 0.05;  // slip on top faces (clipped highlights) ...
  var GM_SLIP_LO = 0.01;  // ... and on zero faces (fully saturated colors), see exitT
  var GM_EDGE = 0.05;     // min/max channel ratio below which chroma pushes turn into HSV-style pushes
  var gmE = [0, 0, 0];

  /**
   * Line parameter where a channel at `a` moving by `d` per unit leaves
   * [0, top]. `dm` = largest channel move. The bound gets a tolerance of
   * slip · (dm − |d|): a push running (nearly) parallel to a face slides along
   * it and its overshoot (≤ slip · dm) is clamped, while a push straight into
   * the face is held. For an anchor sitting on a face this turns "blocked or
   * passed whole, depending on the sign of a vanishing component" (a seam)
   * into a gradual change with the push angle, t = slip (dm/|d| − 1). On top
   * faces it also lets clipped highlights keep responding through their free
   * channels.
   */
  function exitT(a, d, top, dm, slip) {
    var ad = d > 0 ? d : -d;
    if (!(ad > 1e-12)) return Infinity;
    var tol = slip * (dm - ad);
    return d > 0 ? (top + tol - a) / d : (a + tol) / ad;
  }

  /**
   * Writes the edited OKLab color (L, a, b) to `c` as linear RGB in [0, top]^3.
   * If it does not fit, it is pulled back toward the in-gamut anchor `P`
   * (linear RGB) along the straight line between them, with a soft knee: an
   * edit keeps all of its effect while the target sits well inside and rolls
   * off smoothly near the boundary instead of flattening into clipped patches.
   * Callers pick anchors so the fallback is meaningful — the unedited color for
   * saturation (colors already at the gamut edge stay put, hue is kept within
   * ~3°), the hue-rotated color for hue shifts, a lightness-matched mix for
   * tints. `pc` = OKLab chroma of the anchor: the knee only softens moves that
   * add chroma (its width as for a chroma push from the anchor); -1 = unknown,
   * always soften. `top` = max(1, brightest channel
   * of the unedited color): HDR highlights keep their headroom.
   * `scaled`: the edit is a chroma push from the anchor (its chroma × |ab|/pc).
   * Near a zero face (fully saturated colors, min/max channel < GM_EDGE) its
   * result is blended toward that of the HSV-saturation push in linear light
   * (the other channels move away from the brightest one): in the blue fold the
   * OKLab push runs along the R = 0 face and would slide azure toward pure blue
   * or violet (HSV 220° → 240°+); the HSV-style push keeps the hue and leaves
   * the face squarely, so fully saturated colors stay exactly put. (Results are
   * blended, not pushes: blended push directions exit along a crease.)
   */
  function toGamut(L, a, b, P, pc, top, c, scaled) {
    if (!(L > 0)) { c[0] = 0; c[1] = 0; c[2] = 0; return c; }
    C.oklabToLinear(L, a, b, gmE);
    var pr = P[0], pg = P[1], pb = P[2];
    pr = pr > 0 ? (pr < top ? pr : top) : 0;
    pg = pg > 0 ? (pg < top ? pg : top) : 0;
    pb = pb > 0 ? (pb < top ? pb : top) : 0;
    // Knee shape for a chroma push from the anchor: the roll-off covers the top
    // 20% of the chroma range (m = anchor chroma / push), as a perceptual soft
    // clip would; it fades out for moves that do not add chroma (desaturation,
    // hue turns), which only stop at the boundary.
    var m = 1, on = 1, ks = 0;
    if (pc >= 0) {
      var ch = Math.sqrt(a * a + b * b), dc = ch - pc, adc = dc > 0 ? dc : -dc;
      m = adc * 4 > pc ? pc / adc : 4;
      on = dc / (0.25 * pc + 0.01); on = on > 0 ? (on < 1 ? on : 1) : 0;
      if (scaled && pc > 1e-9) ks = ch / pc;
    }
    // Chroma pushes need no slip on zero faces: near those they become HSV-style (below).
    var sl = scaled ? 0 : GM_SLIP_LO;
    chordToGamut(gmE[0], gmE[1], gmE[2], pr, pg, pb, top, sl, m, on, c);
    if (ks > 1) {             // (pushes inward never run along a face; they keep their exact OKLab target)
      var mx = pr > pg ? (pr > pb ? pr : pb) : (pg > pb ? pg : pb);
      var mn = pr < pg ? (pr < pb ? pr : pb) : (pg < pb ? pg : pb);
      // (faded in over ks 1 .. 1.25: the anchor need not be the target at ks = 1)
      var w = mx > 1e-12 ? (1 - U.smoothstep(0, GM_EDGE, mn / mx)) * (scaled === 2 && ks < 1.25 ? (ks - 1) * 4 : 1) : 0;
      if (w > 0) {
        chordToGamut(mx - ks * (mx - pr), mx - ks * (mx - pg), mx - ks * (mx - pb), pr, pg, pb, top, 0, m, on, gmE);
        c[0] += w * (gmE[0] - c[0]); c[1] += w * (gmE[1] - c[1]); c[2] += w * (gmE[2] - c[2]);
      }
    }
    return c;
  }

  /** Moves from anchor p toward target e (linear RGB) as far as the gamut allows, with the soft knee (see toGamut). */
  function chordToGamut(er, eg, eb, pr, pg, pb, top, sl, m, on, out) {
    var dr = er - pr, dg = eg - pg, db = eb - pb;
    var dm = dr > 0 ? dr : -dr;
    if (dg > dm || -dg > dm) dm = dg > 0 ? dg : -dg;
    if (db > dm || -db > dm) dm = db > 0 ? db : -db;
    var sh = GM_SLIP_HI;
    var t = exitT(pr, dr, top, dm, dr > 0 ? sh : sl);
    var t2 = exitT(pg, dg, top, dm, dg > 0 ? sh : sl), t3 = exitT(pb, db, top, dm, db > 0 ? sh : sl);
    if (t2 < t) t = t2;
    if (t3 < t) t = t3;
    var k = 1;
    if (t < Infinity) {
      var knee = t - GM_ROLL * (t + m) * on;
      if (knee < 1) {
        if (knee < 0) knee = 0;
        var span = t - knee;
        k = span > 1e-12 ? knee + span * (1 - Math.exp((knee - 1) / span)) : t;
      }
    }
    out[0] = pr + k * dr; out[1] = pg + k * dg; out[2] = pb + k * db;
    return clampRGB(out, top);
  }

  var tmpLab = [0, 0, 0], tmpP = [0, 0, 0];
  /** Scales the OKLab chroma of linear color c by k at constant lightness (gamut-mapped toward c itself). */
  function scaleChroma(c, k) {
    var r = pos(c[0]), g = pos(c[1]), b = pos(c[2]);
    C.linearToOklab(r, g, b, tmpLab);
    var A = tmpLab[1], B = tmpLab[2];
    tmpP[0] = r; tmpP[1] = g; tmpP[2] = b;
    return toGamut(tmpLab[0], A * k, B * k, tmpP, Math.sqrt(A * A + B * B), topOf(r, g, b), c, true);
  }

  // --- HSV hue -> OKLCh hue --------------------------------------------------
  // Hue params are HSV degrees (what the hue slider draws); tints and poles are
  // applied in OKLab. HSV2OK[i] is the OKLCh hue of the fully saturated display
  // color with HSV hue i * 0.5°, unwrapped so it rises monotonically from
  // ~29.2° (red) to ~389.2°. The spacing is very uneven (HSV 180 -> 195 spans
  // OKLCh 195 -> 232), which is why degrees cannot simply be reused.
  var HUE_N = 720;
  var HSV2OK = new Float64Array(HUE_N + 1);
  (function buildHueTable() {
    var d = [0, 0, 0], lch = [0, 0, 0], prev = 0;
    for (var i = 0; i < HUE_N; i++) {
      C.hsvToRgb(i * 360 / HUE_N, 1, 1, d);
      C.linearToOklch(C.toLinear(d[0]), C.toLinear(d[1]), C.toLinear(d[2]), lch);
      var h = lch[2];
      if (i > 0) { while (h < prev - 180) h += 360; while (h > prev + 180) h -= 360; }
      HSV2OK[i] = prev = h;
    }
    HSV2OK[HUE_N] = HSV2OK[0] + 360;   // HSV 360 == HSV 0
  })();

  /** HSV hue (degrees, any value) -> OKLCh hue, continuous and with the same winding. */
  function okHueFromHsv(h) {
    var turns = Math.floor(h / 360), x = (h - turns * 360) * (HUE_N / 360);
    var i = x | 0;
    if (i >= HUE_N) i = HUE_N - 1;
    return HSV2OK[i] + (HSV2OK[i + 1] - HSV2OK[i]) * (x - i) + turns * 360;
  }

  // --- Curves ----------------------------------------------------------------
  /**
   * Display-space S-curve with fixed 0, 1 and pivot p; slope k at the pivot
   * (k > 1 adds contrast). Values above 1 pass through (continuous at 1).
   */
  function sCurve(x, k, p) {
    if (!(x > 0)) return 0;
    if (x < p) return p * Math.pow(x / p, k);
    if (x < 1) return 1 - (1 - p) * Math.pow((1 - x) / (1 - p), k);
    return x;
  }

  /**
   * Contrast curve for amount in [-1, 1] around pivot p: slope 2^(1.6·amount)
   * at the pivot, 0 / p / 1 fixed, values above 1 passed through. More
   * contrast is the power S-curve (as in Light & Tone › Contrast). Less contrast
   * is NOT the power curve with k < 1: its slope is infinite at black and white,
   * so code value 1 would jump to ~24 and 254 to ~228. Instead it moves away
   * from a gentle S-curve, x + λ (x − S₂(x)): slope 1 + λ (≤ 1.67) at the ends.
   */
  function contrastCurve(amount, p) {
    if (amount >= 0) {
      var k = Math.pow(2, 1.6 * amount);
      return function (x) { return sCurve(x, k, p); };
    }
    var lam = 1 - Math.pow(2, 1.6 * amount);
    return function (x) { return x + lam * (x - sCurve(x, 2, p)); };
  }

  // ===========================================================================
  // Saturation & vibrance
  // ===========================================================================
  /**
   * Vibrance chroma gain: largest for muted colors and fading for vivid ones.
   * C * gain(C) stays monotonic in C, so color order is never inverted.
   * Positive vibrance spares skin (skin = 0..1 likelihood).
   */
  function vibranceGain(v, ch, skin) {
    var x;
    if (v > 0) { x = ch / 0.11; return 1 + v * 1.1 * (1 - 0.8 * skin) / (1 + x * x); }
    x = ch / 0.15;
    return 1 + v * 0.9 / (1 + x * x);
  }

  LS.registerTool({
    type: 'saturation',
    name: 'Saturation',
    group: 'Color',
    icon: 'saturation',
    stages: ['subject', 'camera', 'post'],
    defaultStage: 'subject',
    description: 'Perceptual saturation plus vibrance, which lifts muted colors more than vivid ones and goes easy on skin tones.',
    params: [
      { key: 'saturation', label: 'Saturation', type: 'number', min: 0, max: 2, step: 0.01, default: 1, display: 'percent',
        hint: 'Scales every color evenly at constant lightness: 0% is black & white, 200% doubles the color.' },
      { key: 'vibrance', label: 'Vibrance', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent',
        hint: 'Boosts (or mutes) the quieter colors most and leaves vivid colors and skin tones mostly alone.' }
    ],
    isIdentity: function (p) { return p.saturation === 1 && p.vibrance === 0; },
    summary: function (p) {
      var s = 'Sat ' + pct(p.saturation);
      return p.vibrance ? s + ' · Vib ' + spct(p.vibrance) : s;
    },
    color: function (p) {
      var sat = p.saturation, vib = p.vibrance, lab = [0, 0, 0], org = [0, 0, 0];
      return function (c) {
        var r = pos(c[0]), g = pos(c[1]), b = pos(c[2]);
        C.linearToOklab(r, g, b, lab);
        var A = lab[1], B = lab[2], ch = Math.sqrt(A * A + B * B), k = sat;
        if (vib !== 0) k *= vibranceGain(vib, ch, vib > 0 ? M.skinWeight(r, g, b) : 0);
        org[0] = r; org[1] = g; org[2] = b;
        toGamut(lab[0], A * k, B * k, org, ch, topOf(r, g, b), c, true);
      };
    }
  });

  // ===========================================================================
  // Warm / cool
  // ===========================================================================
  var MIRED_REF = 1e6 / 6504, WC_TINT = 0.7;
  /**
   * Slider -> temperature of the light the image is re-lit with. Linear in
   * mireds (equal steps look like equal shifts): +100 -> ~3600 K (strongly
   * warmer), -100 -> ~24000 K (strongly cooler, just inside the locus model).
   */
  function warmCoolKelvin(t) {
    return 1e6 / (MIRED_REF + (t >= 0 ? 1.24 : 1.12) * t);
  }

  LS.registerTool({
    type: 'warmCool',
    name: 'Warm / Cool',
    group: 'Color',
    icon: 'temperature',
    stages: ['subject', 'matte', 'camera', 'post'],
    defaultStage: 'subject',
    description: 'Warms or cools the light along the daylight–tungsten axis, with a green–magenta tint, while every pixel keeps its luminance.',
    params: [
      { key: 'temperature', label: 'Temperature', type: 'number', min: -100, max: 100, step: 1, default: 0,
        hint: '+ warmer (toward tungsten, +100 ≈ 3600 K light), − cooler (toward blue sky).' },
      { key: 'tint', label: 'Tint', type: 'number', min: -100, max: 100, step: 1, default: 0,
        hint: '+ magenta, − green.' }
    ],
    neutralize: ['temperature', 'tint'],   // white-balance picker: solves both so a picked colour turns neutral (LS.pick)
    isIdentity: function (p) { return p.temperature === 0 && p.tint === 0; },
    summary: function (p) {
      var parts = [];
      if (p.temperature) parts.push((p.temperature > 0 ? 'Warmer ' : 'Cooler ') + Math.abs(p.temperature));
      if (p.tint) parts.push((p.tint > 0 ? 'Magenta ' : 'Green ') + Math.abs(p.tint));
      return parts.join(' · ') || 'Neutral';
    },
    color: function (p) {
      // Core tint is + green; ours is + magenta, and scaled so ±100 matches the
      // visual strength of the temperature range.
      var gn = C.temperatureGains(warmCoolKelvin(p.temperature), -WC_TINT * p.tint / 100);
      var gr = gn[0], gg = gn[1], gb = gn[2];
      return function (c) {
        var r = pos(c[0]), g = pos(c[1]), b = pos(c[2]);
        var y0 = LR * r + LG * g + LB * b;
        r *= gr; g *= gg; b *= gb;
        var y1 = LR * r + LG * g + LB * b;
        var k = y1 > 1e-12 ? y0 / y1 : 1;     // per-pixel luminance preservation
        c[0] = r * k; c[1] = g * k; c[2] = b * k;
      };
    }
  });

  // ===========================================================================
  // Three-way color corrector (lift / gamma / gain)
  // ===========================================================================
  // Strengths at full wheel amount / full level, in display (sRGB-encoded) units.
  var TW_LIFT = 0.10, TW_GAMMA = 0.40, TW_GAIN = 0.25;          // wheels
  var TW_LIFT_LV = 0.15, TW_GAMMA_LV = 0.8, TW_GAIN_LV = 0.5;   // levels
  var WHEEL_DEFAULT = { angle: 0, amount: 0 };

  LS.registerTool({
    type: 'threeWay',
    name: 'Three-Way Color',
    group: 'Color',
    icon: 'wheels',
    stages: ['subject', 'post'],
    defaultStage: 'subject',
    description: 'Lift, gamma and gain color wheels tint the shadows, midtones and highlights; the level sliders set their brightness.',
    params: [
      { key: 'shadows', label: 'Shadows', type: 'wheel', default: WHEEL_DEFAULT,
        hint: 'Lift: tints the blacks and shadows; whites stay put.', pick: { neutralize: true } },
      { key: 'midtones', label: 'Midtones', type: 'wheel', default: WHEEL_DEFAULT,
        hint: 'Gamma: tints the midtones; black and white stay put.', pick: { neutralize: true } },
      { key: 'highlights', label: 'Highlights', type: 'wheel', default: WHEEL_DEFAULT,
        hint: 'Gain: tints the highlights and whites; black stays put.', pick: { neutralize: true } },
      { key: 'shadowsLevel', label: 'Shadows Level', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent',
        hint: 'Lift: raises (+) or crushes (−) the blacks.' },
      { key: 'midtonesLevel', label: 'Midtones Level', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent',
        hint: 'Gamma: brightens (+) or darkens (−) the midtones.' },
      { key: 'highlightsLevel', label: 'Highlights Level', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent',
        hint: 'Gain: brightens (+) or dims (−) the whites.' },
      { key: 'saturation', label: 'Saturation', type: 'number', min: 0, max: 2, step: 0.01, default: 1, display: 'percent' }
    ],
    isIdentity: function (p) {
      return p.shadows.amount === 0 && p.midtones.amount === 0 && p.highlights.amount === 0 &&
        p.shadowsLevel === 0 && p.midtonesLevel === 0 && p.highlightsLevel === 0 && p.saturation === 1;
    },
    summary: function (p) {
      // e.g. "azure / – / orange · levels · sat 120%" (shadows / midtones / highlights)
      var wheels = [p.shadows, p.midtones, p.highlights].map(function (wv) { return wv.amount > 0 ? hueName(wv.angle) : '–'; });
      var parts = wheels.join('') === '–––' ? [] : [wheels.join(' / ')];
      if (p.shadowsLevel || p.midtonesLevel || p.highlightsLevel) parts.push('levels');
      if (p.saturation !== 1) parts.push('sat ' + pct(p.saturation));
      return parts.join(' · ') || 'Neutral';
    },
    color: function (p) {
      // Wheel directions are luma-neutral (Rec.709 weights on display values), and
      // lift/gain are linear in them, so the wheels tint without brightening;
      // the gamma wheel is luma-neutral to first order.
      var ds = C.wheelDirection(p.shadows.angle), dm = C.wheelDirection(p.midtones.angle), dh = C.wheelDirection(p.highlights.angle);
      var as = p.shadows.amount, am = p.midtones.amount, ah = p.highlights.amount;
      var gainLv = Math.pow(2, TW_GAIN_LV * p.highlightsLevel);
      var lift = [0, 0, 0], span = [0, 0, 0], ig = [0, 0, 0];
      for (var i = 0; i < 3; i++) {
        var lo = TW_LIFT_LV * p.shadowsLevel + TW_LIFT * as * ds[i];
        var hi = gainLv * (1 + TW_GAIN * ah * dh[i]);
        lift[i] = lo;
        span[i] = hi - lo;                              // always > 0 for the param ranges
        ig[i] = Math.pow(2, -(TW_GAMMA_LV * p.midtonesLevel + TW_GAMMA * am * dm[i]));
      }
      var l0 = lift[0], l1 = lift[1], l2 = lift[2], s0 = span[0], s1 = span[1], s2 = span[2];
      var g0 = ig[0], g1 = ig[1], g2 = ig[2], sat = p.saturation;
      return function (c) {
        // out = (lift + x * (gain - lift)) ^ (1 / gamma), per channel, display space
        var y = l0 + C.toDisplay(c[0]) * s0;
        c[0] = y > 0 ? C.toLinear(g0 === 1 ? y : Math.pow(y, g0)) : 0;
        y = l1 + C.toDisplay(c[1]) * s1;
        c[1] = y > 0 ? C.toLinear(g1 === 1 ? y : Math.pow(y, g1)) : 0;
        y = l2 + C.toDisplay(c[2]) * s2;
        c[2] = y > 0 ? C.toLinear(g2 === 1 ? y : Math.pow(y, g2)) : 0;
        if (sat !== 1) scaleChroma(c, sat);
      };
    }
  });

  // ===========================================================================
  // HSL range (hue-qualified hue / saturation / lightness)
  // ===========================================================================
  var HSL_FOLLOW = 0.5;   // share of the HSV-rotated color's lightness/chroma a hue shift takes on

  /**
   * Lightness move on OKLab L, s in [-1, 1]. Darkening scales L (exposure-like,
   * so light and dark parts of a colored area keep their relative contrast — no
   * dark outlines around bright cores); lightening pulls toward white with white
   * fixed, so bright colors never blow out.
   */
  function lightnessMove(L, s) {
    if (!(L > 0)) return 0;
    if (s <= 0) return L * Math.pow(2, 0.75 * s);
    if (L >= 1) return L;
    return 1 - Math.pow(1 - L, Math.pow(2, 0.75 * s));
  }

  LS.registerTool({
    type: 'hslRange',
    name: 'HSL Range',
    group: 'Color',
    icon: 'hue',
    stages: ['subject', 'post'],
    defaultStage: 'subject',
    description: 'Picks a range of hues and shifts their hue, saturation and lightness — deepen a sky, tame greens. Neutral greys are never touched.',
    params: [
      { key: 'hue', label: 'Hue', type: 'number', min: 0, max: 360, step: 1, default: 30, unit: '°',
        hint: 'Center of the selected hues (0 red, 30 orange, 60 yellow, 120 green, 180 cyan, 240 blue, 300 magenta).',
        pick: { as: 'hue', from: 'input', spread: 'range' } },
      { key: 'range', label: 'Range', type: 'number', min: 5, max: 180, step: 1, default: 50, unit: '°',
        hint: 'Width of the hues that get the full effect.' },
      { key: 'softness', label: 'Softness', type: 'number', min: 0, max: 90, step: 1, default: 30, unit: '°',
        hint: 'Extra width over which the effect fades out on each side.' },
      { key: 'hueShift', label: 'Hue Shift', type: 'number', min: -180, max: 180, step: 1, default: 0, unit: '°',
        hint: 'Rotates the selected colors around the hue circle, in the same degrees as the Hue slider.',
        pick: { as: 'hueOffset', base: 'hue' } },
      { key: 'saturation', label: 'Saturation', type: 'number', min: 0, max: 3, step: 0.01, default: 1, display: 'percent' },
      { key: 'lightness', label: 'Lightness', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent' }
    ],
    isIdentity: function (p) { return p.hueShift === 0 && p.saturation === 1 && p.lightness === 0; },
    summary: function (p) {
      var parts = [];
      if (p.hueShift) parts.push('hue ' + signed(p.hueShift) + '°');
      if (p.saturation !== 1) parts.push('sat ' + pct(p.saturation));
      if (p.lightness) parts.push('light ' + spct(p.lightness));
      return cap(hueName(p.hue)) + (parts.length ? ': ' + parts.join(', ') : '');
    },
    color: function (p) {
      var center = p.hue, width = p.range, soft = p.softness;
      var shift = p.hueShift, satK = p.saturation, light = p.lightness;
      var lab = [0, 0, 0], lab2 = [0, 0, 0], hsv = [0, 0, 0], rot = [0, 0, 0], P = [0, 0, 0];
      return function (c) {
        var r = pos(c[0]), g = pos(c[1]), b = pos(c[2]);
        c[0] = r; c[1] = g; c[2] = b;
        C.linearToOklab(r, g, b, lab);
        var L = lab[0], A = lab[1], B = lab[2];
        var ch = Math.sqrt(A * A + B * B);
        var w = U.smoothstep(0.004, 0.05, ch);          // chroma weight: greys are left alone
        if (w <= 0) return;
        // Qualify on the HSV hue of the display color — exactly what the Hue slider shows.
        C.rgbToHsv(C.toDisplay(r), C.toDisplay(g), C.toDisplay(b), hsv);
        w *= M.hueWindow(hsv[0], center, width, soft);
        if (w <= 0) return;
        var ux = A / ch, uy = B / ch;                    // OKLab hue direction
        var Lt = L, ct = ch;
        // Gamut anchor: the pixel itself, or its HSV rotation (in gamut, target hue).
        var Lp = L, pc = ch;
        P[0] = r; P[1] = g; P[2] = b;
        if (shift) {
          // Target hue = the pixel's own color rotated in HSV, so it lands where the
          // slider says at any saturation. Lightness and chroma follow that rotated
          // color halfway: at constant lightness oranges turned yellow read olive,
          // while the full HSV jump (yellow far lighter than orange) is too much.
          C.hsvToRgb(hsv[0] + shift * w, hsv[1], hsv[2], rot);
          var pr = C.toLinear(rot[0]), pg = C.toLinear(rot[1]), pb = C.toLinear(rot[2]);
          C.linearToOklab(pr, pg, pb, lab2);
          var rc = Math.sqrt(lab2[1] * lab2[1] + lab2[2] * lab2[2]);
          if (rc > 1e-9) {
            ux = lab2[1] / rc; uy = lab2[2] / rc;
            Lt += HSL_FOLLOW * (lab2[0] - L); ct += HSL_FOLLOW * (rc - ch);
            P[0] = pr; P[1] = pg; P[2] = pb; Lp = lab2[0]; pc = rc;
          }
        }
        ct *= 1 + (satK - 1) * w;
        if (light) {
          var L2 = lightnessMove(Lt, light * w);
          // Darkening at constant chroma over-saturates (and turns yellows olive);
          // let chroma follow lightness part of the way.
          if (L2 < Lt) ct *= Math.sqrt(L2 / Lt);
          Lt = L2;
        }
        var top = topOf(r, g, b);
        // Bring the anchor to the target lightness, so colors that do not fit give
        // up chroma rather than lightness. Scaling linear RGB keeps hue and
        // saturation exactly (OKLab L and chroma scale by the cube root); past the
        // brightest version, mix toward white in display space, which keeps the
        // HSV hue (a linear-light mix would turn orange pink).
        if (Lt !== Lp) {
          var pm = P[0] > P[1] ? (P[0] > P[2] ? P[0] : P[2]) : (P[1] > P[2] ? P[1] : P[2]);
          var s = Lt / Lp, s3 = s * s * s;
          if (s3 * pm > top && pm > 1e-12) { s3 = top / pm; s = Math.cbrt(s3); }
          P[0] *= s3; P[1] *= s3; P[2] *= s3; pc *= s;
          var Ls = Lp * s, Lw = Math.cbrt(top);
          if (Lt > Ls + 1e-9 && Lw > Ls) {
            var mu = (Lt - Ls) / (Lw - Ls), dw = C.toDisplay(top);
            if (mu > 1) mu = 1;
            for (var j = 0; j < 3; j++) { var dj = C.toDisplay(P[j]); P[j] = C.toLinear(dj + mu * (dw - dj)); }
            pc *= 1 - mu;
          }
        }
        toGamut(Lt, ct * ux, ct * uy, P, pc, top, c, 2);
      };
    }
  });

  // ===========================================================================
  // Teal & orange
  // ===========================================================================
  // Hue field, in HSV hue (the unit of the warm/cool params, and uniform along
  // the gamut boundary — OKLCh hue squeezes HSV 225–240° into ~0.3°, which
  // makes any OKLCh-hue-driven field jump at pure blue). The hue circle is
  // warped piecewise-linearly so the warm pole, the green-side split, the cool
  // pole and the magenta-side split sit at φ = 0°, 90°, 180°, 270°; there each
  // hue moves by −A·sin 2φ: drawn to the nearer pole, untouched at poles and
  // splits. The map is monotonic (A < 0.5, hue order never inverts) and C1 at
  // the anchors, so gradients that cross a split stay seamless.
  var TO_FIELD = 0.45;        // A at full amount (radians in φ space)
  var TO_SPLIT_GREEN = 0.35;  // green-side split: fraction of the way from the warm to the cool pole
  var TO_SPLIT_MAGENTA = 0.5; // magenta-side split: fraction of the way from the cool pole on to the warm one
  var TO_SHADOW_TINT = 0.045; // OKLab chroma of the cool shadow tint at full amount
  var TO_HIGH_TINT = 0.022;   // OKLab chroma of the warm highlight tint at full amount

  LS.registerTool({
    type: 'tealOrange',
    name: 'Teal & Orange',
    group: 'Color',
    icon: 'split',
    stages: ['subject', 'post'],
    defaultStage: 'subject',
    description: 'The blockbuster complementary split: skin and warm colors lean orange, the rest of the frame — especially the shadows — leans teal.',
    params: [
      { key: 'amount', label: 'Amount', type: 'number', min: 0, max: 1, step: 0.01, default: 0.5, display: 'percent' },
      { key: 'warmHue', label: 'Warm Hue', type: 'number', min: 0, max: 90, step: 1, default: 35, unit: '°',
        hint: 'Where skin and warm colors are pulled (0 red, 30 orange, 60 yellow).', pick: { as: 'hue' } },
      { key: 'coolHue', label: 'Cool Hue', type: 'number', min: 150, max: 250, step: 1, default: 195, unit: '°',
        hint: 'Where everything else is pulled (180 cyan, 200 teal-blue, 240 blue).', pick: { as: 'hue' } },
      { key: 'skinProtect', label: 'Skin Protection', type: 'number', min: 0, max: 1, step: 0.01, default: 0.7, display: 'percent',
        hint: 'Keeps faces natural: how much of the push skin tones are spared.' },
      { key: 'saturation', label: 'Saturation', type: 'number', min: 0, max: 1, step: 0.01, default: 0.3, display: 'percent',
        hint: 'Extra richness for the pushed colors.' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) { return pct(p.amount) + ' · ' + hueName(p.coolHue) + '/' + hueName(p.warmHue); },
    color: function (p) {
      var amt = p.amount, prot = p.skinProtect, hw = p.warmHue;
      var arc1 = U.wrapDeg(p.coolHue - hw) || 360;     // warm -> cool through yellow / green
      var x1 = TO_SPLIT_GREEN * arc1, x3 = arc1 + TO_SPLIT_MAGENTA * (360 - arc1);
      var seg = [0, x1, arc1, x3, 360], QUAD = 90 * DEG;
      // Tint directions (OKLab) of the two poles.
      var wo = okHueFromHsv(hw) * DEG, co = okHueFromHsv(p.coolHue) * DEG;
      var wx = Math.cos(wo), wy = Math.sin(wo), cx = Math.cos(co), cy = Math.sin(co);
      var field = TO_FIELD * amt, boost = p.saturation * amt;
      var tintS = TO_SHADOW_TINT * amt, tintH = TO_HIGH_TINT * amt;
      var lab = [0, 0, 0], hsv = [0, 0, 0], rot = [0, 0, 0], P = [0, 0, 0];
      return function (c) {
        var r = pos(c[0]), g = pos(c[1]), b = pos(c[2]);
        C.linearToOklab(r, g, b, lab);
        var L = lab[0], A = lab[1], B = lab[2];
        var ch = Math.sqrt(A * A + B * B);
        var skin = M.skinWeight(r, g, b);
        var keep = 1 - prot * skin;                     // share of the effect this pixel gets
        var cool = 0, L2 = L, A2 = A, B2 = B, pc = ch, hsvS = 0;
        P[0] = r; P[1] = g; P[2] = b;                   // gamut anchor: the (hue-rotated) color
        if (ch > 1e-7) {
          C.rgbToHsv(C.toDisplay(r), C.toDisplay(g), C.toDisplay(b), hsv);
          hsvS = hsv[1];
          var x = hsv[0] - hw;
          x -= Math.floor(x / 360) * 360;               // HSV hue measured from the warm pole, [0, 360)
          var q = x < x1 ? 0 : (x < arc1 ? 1 : (x < x3 ? 2 : 3));
          var s0 = seg[q], s1 = seg[q + 1];
          var phi = (q + (x - s0) / (s1 - s0)) * QUAD;  // warped hue (radians)
          cool = (0.5 - 0.5 * Math.cos(phi)) * (1 - skin); // 0 at the warm pole .. 1 at the cool pole; skin is warm
          var phi2 = phi - field * keep * Math.sin(2 * phi); // stays inside the same quadrant
          var dh = s0 + (phi2 / QUAD - q) * (s1 - s0) - x;
          if (dh > 1e-6 || dh < -1e-6) {
            // Rotate the display color in HSV: it keeps its saturation and value
            // relative to the gamut, so yellow pulled toward orange turns golden
            // rather than a pale cream at yellow's lightness.
            C.hsvToRgb(hsv[0] + dh, hsv[1], hsv[2], rot);
            P[0] = C.toLinear(rot[0]); P[1] = C.toLinear(rot[1]); P[2] = C.toLinear(rot[2]);
            C.linearToOklab(P[0], P[1], P[2], lab);
            L2 = lab[0]; A2 = lab[1]; B2 = lab[2];
            pc = Math.sqrt(A2 * A2 + B2 * B2);
          }
          var xg = ch / 0.12, gain = 1 + boost * keep / (1 + xg * xg);   // vibrance-like richness
          A2 *= gain; B2 *= gain;
        }
        // Tonal split: teal into the shadows, a little warmth into the highlights.
        // Aimed at the near-neutrals and fading out for vivid colors: those are
        // already steered by the hue field, a vivid warm color in shadow should
        // not go muddy, and at the gamut's sharp blue corner even a 1° hue nudge
        // would cost a quarter of the available chroma. Dark colors have little
        // OKLab chroma even when fully saturated, so the HSV saturation spares
        // those too (as in Split Tone): a tint there could only be absorbed by
        // washing them out.
        var cw = (1 - U.smoothstep(0.03, 0.12, ch)) * (1 - U.smoothstep(0.7, 1, hsvS));
        var sh = U.smoothstep(0.02, 0.28, L) * (1 - U.smoothstep(0.35, 0.8, L));
        var hi = U.smoothstep(0.6, 1.0, L);
        var ts = tintS * sh * keep * cw * (1 - 0.5 * (1 - cool) * (1 - cw));
        var th = tintH * hi * keep * cw * (1 - 0.5 * cool * (1 - cw));
        toGamut(L2, A2 + ts * cx + th * wx, B2 + ts * cy + th * wy, P, pc, topOf(r, g, b), c, true);
      };
    }
  });

  // ===========================================================================
  // Split tone
  // ===========================================================================
  var ST_CHROMA = 0.09;  // OKLab chroma added at amount 1

  LS.registerTool({
    type: 'splitTone',
    name: 'Split Tone',
    group: 'Color',
    icon: 'split',
    stages: ['post', 'camera'],
    defaultStage: 'post',
    description: 'Classic split toning: one hue in the shadows, another in the highlights, with a balance control for the crossover.',
    params: [
      { key: 'shadowHue', label: 'Shadow Hue', type: 'number', min: 0, max: 360, step: 1, default: 200, unit: '°',
        pick: { as: 'hue', amount: 'shadowAmount' } },
      { key: 'shadowAmount', label: 'Shadow Amount', type: 'number', min: 0, max: 1, step: 0.01, default: 0.3, display: 'percent' },
      { key: 'highlightHue', label: 'Highlight Hue', type: 'number', min: 0, max: 360, step: 1, default: 40, unit: '°',
        pick: { as: 'hue', amount: 'highlightAmount' } },
      { key: 'highlightAmount', label: 'Highlight Amount', type: 'number', min: 0, max: 1, step: 0.01, default: 0.3, display: 'percent' },
      { key: 'balance', label: 'Balance', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent',
        hint: '+ lets the highlight tint reach further down, − gives more of the image to the shadow tint.' }
    ],
    isIdentity: function (p) { return p.shadowAmount === 0 && p.highlightAmount === 0; },
    summary: function (p) {
      return hueName(p.shadowHue) + ' ' + pct(p.shadowAmount) + ' / ' + hueName(p.highlightHue) + ' ' + pct(p.highlightAmount);
    },
    color: function (p) {
      var hs = okHueFromHsv(p.shadowHue) * DEG, hh = okHueFromHsv(p.highlightHue) * DEG;
      var ks = ST_CHROMA * p.shadowAmount, kh = ST_CHROMA * p.highlightAmount;
      var sx = ks * Math.cos(hs), sy = ks * Math.sin(hs), hx = kh * Math.cos(hh), hy = kh * Math.sin(hh);
      var pivot = 0.56 - 0.25 * p.balance, lo = pivot - 0.3, hi = pivot + 0.3;   // OKLab L (0.56 ≈ 18% grey)
      var lab = [0, 0, 0], org = [0, 0, 0];
      return function (c) {
        var r = pos(c[0]), g = pos(c[1]), b = pos(c[2]);
        C.linearToOklab(r, g, b, lab);
        var L = lab[0], A = lab[1], B = lab[2];
        var t = U.smoothstep(lo, hi, L);
        // Colors already at the gamut edge (display HSV saturation near 1) are
        // spared: a tint there could only be absorbed by washing them out.
        var mx = r > g ? (r > b ? r : b) : (g > b ? g : b), mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        var vivid = mx > 1e-12 ? 1 - Math.pow(mn / mx, 1 / 2.2) : 0;
        var att = 1 - U.smoothstep(0.7, 1, vivid);
        var ws = att * (1 - t) * U.smoothstep(0, 0.22, L);           // pure black stays neutral
        var wh = att * t * (1 - 0.5 * U.smoothstep(0.92, 1.0, L));   // and pure white mostly so
        org[0] = r; org[1] = g; org[2] = b;           // a tint that does not fit is absorbed partly
        toGamut(L, A + ws * sx + wh * hx, B + ws * sy + wh * hy, org, Math.sqrt(A * A + B * B), topOf(r, g, b), c);
      };
    }
  });

  // ===========================================================================
  // Tint (solid color with a blend mode)
  // ===========================================================================
  /** Photoshop-style blend of base b with tint t (display values; b above 1 keeps its headroom). */
  function blendDisplay(mode, b, t) {
    var extra = 0;
    if (b > 1) { extra = b - 1; b = 1; }
    var o;
    switch (mode) {
      case 'multiply': o = b * t; break;
      case 'screen': o = 1 - (1 - b) * (1 - t); break;
      case 'overlay': o = b <= 0.5 ? 2 * b * t : 1 - 2 * (1 - b) * (1 - t); break;
      case 'softLight':
        if (t <= 0.5) o = b - (1 - 2 * t) * b * (1 - b);
        else o = b + (2 * t - 1) * ((b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)) - b);
        break;
      default: o = b;
    }
    return o + extra;
  }
  var TINT_MODES = [
    { value: 'color', label: 'Color' }, { value: 'multiply', label: 'Multiply' }, { value: 'screen', label: 'Screen' },
    { value: 'overlay', label: 'Overlay' }, { value: 'softLight', label: 'Soft Light' }
  ];

  LS.registerTool({
    type: 'tint',
    name: 'Tint',
    group: 'Color',
    icon: 'tint',
    stages: ['subject', 'matte', 'post'],
    defaultStage: 'subject',
    description: 'Washes the image with a color through a blend mode, like a solid color layer at low opacity.',
    params: [
      { key: 'color', label: 'Color', type: 'color', default: '#3a6ea5' },
      { key: 'amount', label: 'Amount', type: 'number', min: 0, max: 1, step: 0.01, default: 0.25, display: 'percent' },
      { key: 'mode', label: 'Blend', type: 'choice', options: TINT_MODES, default: 'color',
        hint: 'Color keeps each pixel\'s lightness and takes the tint\'s hue and saturation.' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) {
      var m = TINT_MODES.filter(function (o) { return o.value === p.mode; })[0];
      return cap(hexName(p.color)) + ' ' + (m ? m.label.toLowerCase() : p.mode) + ' ' + pct(p.amount);
    },
    color: function (p) {
      var amt = p.amount, mode = p.mode, lab = [0, 0, 0];
      if (mode === 'color') {
        // Hue + saturation of the tint, lightness of the image (OKLab), mixed by amount.
        var tl = C.hexToLinear(p.color), tlab = C.linearToOklab(tl[0], tl[1], tl[2]);
        var ta = tlab[1], tb = tlab[2];
        var t0 = tl[0], t1 = tl[1], t2 = tl[2], ty = LR * t0 + LG * t1 + LB * t2;
        var tmax = t0 > t1 ? (t0 > t2 ? t0 : t2) : (t1 > t2 ? t1 : t2), P = [0, 0, 0], plab = [0, 0, 0];
        return function (c) {
          var r = pos(c[0]), g = pos(c[1]), b = pos(c[2]), top = topOf(r, g, b);
          C.linearToOklab(r, g, b, lab);
          var A = lab[1], B = lab[2];
          // Gamut anchor: the tint relit to this pixel's luminance (its brightest
          // version mixed toward white when it would not fit), blended in by amount.
          var y = LR * r + LG * g + LB * b, q0 = y, q1 = y, q2 = y;
          if (ty > 1e-9) {
            var s = y / ty;
            if (s * tmax <= top) { q0 = t0 * s; q1 = t1 * s; q2 = t2 * s; }
            else {
              var f = top / tmax, yb = ty * f, mu = top - yb > 1e-12 ? (y - yb) / (top - yb) : 1;
              q0 = t0 * f + mu * (top - t0 * f); q1 = t1 * f + mu * (top - t1 * f); q2 = t2 * f + mu * (top - t2 * f);
            }
          }
          P[0] = r + (q0 - r) * amt; P[1] = g + (q1 - g) * amt; P[2] = b + (q2 - b) * amt;
          C.linearToOklab(P[0], P[1], P[2], plab);
          toGamut(lab[0], A + (ta - A) * amt, B + (tb - B) * amt, P, Math.sqrt(plab[1] * plab[1] + plab[2] * plab[2]), top, c);
        };
      }
      var td = C.hexToRgb(p.color), t0 = td[0], t1 = td[1], t2 = td[2];
      return function (c) {
        // Blend and opacity in display space, as a Photoshop layer would.
        var d = C.toDisplay(c[0]);
        c[0] = C.toLinear(d + (blendDisplay(mode, d, t0) - d) * amt);
        d = C.toDisplay(c[1]);
        c[1] = C.toLinear(d + (blendDisplay(mode, d, t1) - d) * amt);
        d = C.toDisplay(c[2]);
        c[2] = C.toLinear(d + (blendDisplay(mode, d, t2) - d) * amt);
      };
    }
  });

  // ===========================================================================
  // Photo filter
  // ===========================================================================
  var PF_BLOCK = 0.9;   // largest fraction of a channel the glass can absorb (density 100%)

  LS.registerTool({
    type: 'photoFilter',
    name: 'Photo Filter',
    group: 'Color',
    icon: 'filter',
    stages: ['matte', 'post'],
    defaultStage: 'matte',
    description: 'Colored glass in front of the lens: filters the light itself. Preserve Luminosity opens up the exposure to make up for the light the glass absorbs.',
    params: [
      { key: 'color', label: 'Filter Color', type: 'color', default: '#ec8a00',
        hint: 'What white light looks like through the glass at full density.' },
      { key: 'density', label: 'Density', type: 'number', min: 0, max: 1, step: 0.01, default: 0.25, display: 'percent' },
      { key: 'preserveLuminosity', label: 'Preserve Luminosity', type: 'bool', default: true,
        hint: 'On: neutral tones keep their brightness. Off: the glass darkens the image like a real filter.' }
    ],
    isIdentity: function (p) { return p.density === 0; },
    summary: function (p) { return cap(hexName(p.color)) + ' ' + pct(p.density); },
    color: function (p) {
      // Transmission per channel in linear light, from clear glass (density 0)
      // toward the filter color (density 1). Like real dyed glass it never blocks
      // a channel completely (at most PF_BLOCK of it), so a deep orange filter
      // darkens blue skies dramatically instead of turning them black. With
      // luminosity preserved the gains are normalized so a neutral grey keeps its
      // luminance (exposure compensation for the filter factor).
      var f = C.hexToLinear(p.color), d = p.density * PF_BLOCK, gains = [0, 0, 0];
      for (var i = 0; i < 3; i++) gains[i] = Math.max(1e-3, 1 - d * (1 - f[i]));
      if (p.preserveLuminosity) {
        var y = LR * gains[0] + LG * gains[1] + LB * gains[2];
        for (i = 0; i < 3; i++) gains[i] /= y;
      }
      var gr = gains[0], gg = gains[1], gb = gains[2];
      return function (c) {
        c[0] = pos(c[0]) * gr; c[1] = pos(c[1]) * gg; c[2] = pos(c[2]) * gb;
      };
    }
  });

  // ===========================================================================
  // Duotone (gradient map)
  // ===========================================================================
  var DUO_N = 512;

  LS.registerTool({
    type: 'duotone',
    name: 'Duotone',
    group: 'Color',
    icon: 'duotone',
    stages: ['post'],
    defaultStage: 'post',
    description: 'Maps the brightness of the image onto a gradient between two colors, or three with a midtone color.',
    params: [
      { key: 'shadowColor', label: 'Shadows', type: 'color', default: '#1b2a49' },
      { key: 'highlightColor', label: 'Highlights', type: 'color', default: '#f2c57c' },
      { key: 'useMid', label: 'Midtone Color', type: 'bool', default: false },
      { key: 'midColor', label: 'Midtones', type: 'color', default: '#a05a5a', showIf: { key: 'useMid', equals: true } },
      { key: 'amount', label: 'Amount', type: 'number', min: 0, max: 1, step: 0.01, default: 1, display: 'percent' },
      { key: 'balance', label: 'Balance', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent',
        hint: '+ gives more of the image to the highlight color, − to the shadow color.' },
      { key: 'contrast', label: 'Contrast', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) {
      return hexName(p.shadowColor) + (p.useMid ? ' → ' + hexName(p.midColor) : '') + ' → ' + hexName(p.highlightColor) +
        (p.amount < 1 ? ' ' + pct(p.amount) : '');
    },
    color: function (p) {
      // Gradient table (linear + display values), interpolated in OKLab so the
      // ramp has even perceived steps and no muddy middle.
      var lins = [p.shadowColor].concat(p.useMid ? [p.midColor] : [], [p.highlightColor]).map(function (hex) {
        return C.hexToLinear(hex);
      });
      var cols = lins.map(function (l) { return C.linearToOklab(l[0], l[1], l[2]); });
      var nseg = cols.length - 1, lin = new Float64Array((DUO_N + 1) * 3), dsp = new Float64Array((DUO_N + 1) * 3);
      var tmp = [0, 0, 0], anc = [0, 0, 0], i, k;
      for (i = 0; i <= DUO_N; i++) {
        var x = i / DUO_N * nseg, s = Math.min(nseg - 1, Math.floor(x)), u = x - s, a = cols[s], e = cols[s + 1];
        // Where the OKLab ramp leaves the gamut it falls back toward the plain RGB ramp (always inside).
        for (k = 0; k < 3; k++) anc[k] = lins[s][k] + (lins[s + 1][k] - lins[s][k]) * u;
        var al = C.linearToOklab(anc[0], anc[1], anc[2]);
        toGamut(a[0] + (e[0] - a[0]) * u, a[1] + (e[1] - a[1]) * u, a[2] + (e[2] - a[2]) * u, anc, Math.sqrt(al[1] * al[1] + al[2] * al[2]), 1, tmp);
        for (k = 0; k < 3; k++) { lin[i * 3 + k] = tmp[k]; dsp[i * 3 + k] = C.toDisplay(tmp[k]); }
      }
      // Balance: a bias curve t / (t + (1 − t) q) with the same midpoint as the
      // gamma t^(2^−balance) but finite slopes, so noise in the deepest shadows
      // is not spread across the ramp.
      var amt = p.amount, q = Math.pow(2, Math.pow(2, -p.balance)) - 1, con = p.contrast, curve = contrastCurve(con, 0.5);
      return function (c) {
        var r = pos(c[0]), g = pos(c[1]), b = pos(c[2]);
        var t = C.toDisplay(LR * r + LG * g + LB * b);   // display luma of the pixel
        if (t > 1) t = 1;
        if (q !== 1) t = t / (t + (1 - t) * q);
        if (con !== 0) t = curve(t);
        var f = t * DUO_N, j = f | 0;
        if (j >= DUO_N) j = DUO_N - 1;
        f -= j;
        var o = j * 3;
        if (amt >= 1) {
          c[0] = lin[o] + (lin[o + 3] - lin[o]) * f;
          c[1] = lin[o + 1] + (lin[o + 4] - lin[o + 1]) * f;
          c[2] = lin[o + 2] + (lin[o + 5] - lin[o + 2]) * f;
          return;
        }
        // Partial amount: mix in display space, like layer opacity.
        var d0 = C.toDisplay(r), d1 = C.toDisplay(g), d2 = C.toDisplay(b);
        c[0] = C.toLinear(d0 + (dsp[o] + (dsp[o + 3] - dsp[o]) * f - d0) * amt);
        c[1] = C.toLinear(d1 + (dsp[o + 1] + (dsp[o + 4] - dsp[o + 1]) * f - d1) * amt);
        c[2] = C.toLinear(d2 + (dsp[o + 2] + (dsp[o + 5] - dsp[o + 2]) * f - d2) * amt);
      };
    }
  });

  // ===========================================================================
  // Black & white
  // ===========================================================================
  // Channel weights in LINEAR light, i.e. the spectral response of panchromatic
  // film behind a classic contrast filter (exposure-compensated: they sum to 1,
  // so neutral greys keep their brightness).
  var BW_FILTERS = {
    neutral: [0.30, 0.59, 0.11],
    red: [0.80, 0.25, -0.05],     // dramatic dark skies, smooth light skin
    orange: [0.60, 0.40, 0.00],   // darker skies, natural skin
    yellow: [0.42, 0.55, 0.03],   // the gentle "standard" sky filter
    green: [0.15, 0.80, 0.05],    // lighter foliage, deeper skin and lips
    blue: [0.05, 0.30, 0.65]      // pale skies, dark reds and skin (orthochromatic feel)
  };
  var BW_OPTIONS = [
    { value: 'neutral', label: 'Neutral' }, { value: 'red', label: 'Red' }, { value: 'orange', label: 'Orange' },
    { value: 'yellow', label: 'Yellow' }, { value: 'green', label: 'Green' }, { value: 'blue', label: 'Blue' },
    { value: 'custom', label: 'Custom' }
  ];
  var BW_CUSTOM = { key: 'filter', equals: 'custom' };

  LS.registerTool({
    type: 'blackWhite',
    name: 'Black & White',
    group: 'Color',
    icon: 'bw',
    stages: ['camera', 'post', 'subject'],
    defaultStage: 'camera',
    description: 'Black & white through a channel mixer, with the classic contrast filters (red, orange, yellow, green, blue) or custom weights.',
    params: [
      { key: 'filter', label: 'Filter', type: 'choice', options: BW_OPTIONS, default: 'neutral',
        hint: 'A colored filter lightens its own color and darkens its complement: red and orange darken blue skies, green lightens foliage.' },
      { key: 'red', label: 'Red', type: 'number', min: -1, max: 2, step: 0.01, default: 0.3, display: 'percent', showIf: BW_CUSTOM },
      { key: 'green', label: 'Green', type: 'number', min: -1, max: 2, step: 0.01, default: 0.59, display: 'percent', showIf: BW_CUSTOM },
      { key: 'blue', label: 'Blue', type: 'number', min: -1, max: 2, step: 0.01, default: 0.11, display: 'percent', showIf: BW_CUSTOM,
        hint: 'Weights that add up to 100% keep neutral greys at the same brightness.' },
      { key: 'amount', label: 'Amount', type: 'number', min: 0, max: 1, step: 0.01, default: 1, display: 'percent',
        hint: 'Below 100% mixes the original color back in.' },
      { key: 'contrast', label: 'Contrast', type: 'number', min: -1, max: 1, step: 0.01, default: 0, display: 'percent' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) {
      var s = p.filter === 'custom'
        ? 'Custom ' + Math.round(p.red * 100) + '/' + Math.round(p.green * 100) + '/' + Math.round(p.blue * 100)
        : (p.filter === 'neutral' ? 'Neutral' : cap(p.filter) + ' filter');
      if (p.contrast) s += ' · contrast ' + spct(p.contrast);
      return p.amount < 1 ? s + ' · ' + pct(p.amount) : s;
    },
    color: function (p) {
      var w = p.filter === 'custom' ? [p.red, p.green, p.blue] : (BW_FILTERS[p.filter] || BW_FILTERS.neutral);
      var w0 = w[0], w1 = w[1], w2 = w[2], amt = p.amount, inv = 1 - amt, con = p.contrast, curve = contrastCurve(con, 0.46);
      return function (c) {
        var r = pos(c[0]), g = pos(c[1]), b = pos(c[2]);
        var v = w0 * r + w1 * g + w2 * b;
        v = v > 0 ? v : 0;
        if (con !== 0) v = C.toLinear(curve(C.toDisplay(v)));
        // Mix in linear light: toward a luminance-matched grey this is a pure desaturation.
        c[0] = r * inv + v * amt; c[1] = g * inv + v * amt; c[2] = b * inv + v * amt;
      };
    }
  });
})(globalThis.ChimeraFX);


/* ---- engine/src/tools/30-film.js ---- */
/*
 * ChimeraFX tools — Film: film stock, print emulation, bleach bypass, .cube LUT and
 * film grain.
 *
 *   filmStock, filmPrint, bleachBypass, lut  -> color tools (baked into 3D LUTs)
 *   grain                                    -> spatial tool
 *
 * Film model (filmStock / filmPrint). Every stock or print is a small
 * parametric "characteristic curve" per channel plus a dye matrix:
 *   1. log exposure around 18% grey:   e = log2(x / 0.18) + exposure + offset[c]
 *   2. log-log response:               L = gamma*e, bending to a `toe` slope in the
 *                                      deep shadows (softplus blend below `toeAt`)
 *   3. back to light, then display:    d = sRGB(0.18 * 2^L)
 *   4. shoulder:                       above `knee` d rolls off smoothly toward 1
 *                                      (C1 soft clip, sharpness `shoulder`)
 *   5. dye black / white:              y = d + black[c]*(1 - d) - (1 - white[c])*d^2
 *                                      (lifted, tinted blacks fade out toward white;
 *                                      the white tint only colors the highlights)
 *   6. dye cross-talk + saturation:    3x3 matrix in display space (rows sum to 1,
 *                                      so neutrals stay neutral), then a hue- and
 *                                      luma-preserving gamut limit to [0, 1].
 * Per-channel gamma/offset/black/white differences produce the color crossovers
 * (e.g. teal shadows + warm highlights). Steps 1-5 are 1D per channel and are
 * tabulated once per (stock, exposure), so a 65^3 bake stays cheap.
 *
 * Grain is box-integrated cubic B-spline lattice noise anchored to normalized
 * image coordinates: each pixel receives the average of the continuous grain
 * field over its own footprint, so a downscaled final render and a small
 * preview have the same grain statistics by construction (box filters compose).
 * It is added in display space, scaled by a luminance response curve and a
 * per-channel toe, so blacks and the empty channels of saturated colours stay
 * clean and dark tones keep their level.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;

  var LR = 0.2126, LG = 0.7152, LB = 0.0722;
  var GREY = 0.18, LOG2_GREY = Math.log(GREY) / Math.LN2, INV_LN2 = 1 / Math.LN2;

  function pct(v) { return Math.round(v * 100) + '%'; }
  /** Stops for chip text: ', +0.3 st', ', -1.25 st' (at most two decimals); '' when it rounds to 0. */
  function stops(v) { var r = Math.round(v * 100) / 100; return r ? ', ' + (r > 0 ? '+' : '') + r + ' st' : ''; }
  function optionLabel(options, value) {
    for (var i = 0; i < options.length; i++) if (options[i].value === value) return options[i].label;
    return String(value);
  }
  /** Own-property lookup, so names like 'constructor' fall back instead of hitting Object.prototype. */
  function own(table, key, fallback) { return Object.prototype.hasOwnProperty.call(table, key) ? key : fallback; }

  // ---------------------------------------------------------------------------
  // Fast display <-> linear conversions. Tables cover display [0, 1.25) (grain
  // may overshoot white a little); exact formulas beyond, so headroom survives.
  // ---------------------------------------------------------------------------
  var DEC_N = 4096, DEC_MAX = 1.25, DEC_LEN = Math.round(DEC_N * DEC_MAX), DEC = null;
  function decTable() {
    DEC = new Float32Array(DEC_LEN + 2);
    for (var i = 0; i <= DEC_LEN + 1; i++) DEC[i] = C.srgbToLinear(i / DEC_N);
    return DEC;
  }
  /** display -> linear (negative/NaN -> 0). Max table error ~3e-8. */
  function toLin(v) {
    if (!(v > 0)) return 0;
    if (v >= DEC_MAX) return C.srgbToLinear(v);
    var T = DEC || decTable();
    var f = v * DEC_N, i = f | 0;
    return T[i] + (T[i + 1] - T[i]) * (f - i);
  }
  /** linear -> display, extended above 1 (negative/NaN -> 0). */
  function toDisp(x) { return x > 1 ? C.linearToSrgb(x) : C.encode01(x); }

  // ---------------------------------------------------------------------------
  // Characteristic curves
  // ---------------------------------------------------------------------------
  function softplus(z) { return z > 34 ? z : (z < -34 ? Math.exp(z) : Math.log(1 + Math.exp(z))); }
  /** C1 soft clip: slope 1 at 0, asymptote 1; larger p = longer straight line, harder shoulder. */
  function softClip(t, p) { return t / Math.pow(1 + Math.pow(t, p), 1 / p); }

  function pick(v, k, dflt) { return v === undefined ? dflt : (typeof v === 'number' ? v : v[k]); }

  /** Resolved parameters of one channel of a curve spec. */
  function channelOf(spec, k, exposure) {
    var c = {
      gamma: pick(spec.gamma, k, 1),
      off: pick(spec.offset, k, 0) + exposure,
      toe: pick(spec.toe, k, 1),
      at: spec.toeAt === undefined ? -3 : spec.toeAt,
      tw: spec.toeWidth || 1,
      black: pick(spec.black, k, 0),
      white: pick(spec.white, k, 1),
      knee: spec.knee === undefined ? 0.75 : spec.knee,
      p: spec.shoulder || 2.5
    };
    c.t0 = -c.tw * softplus(c.at / c.tw);   // keeps the toe blend at 0 for e = 0
    return c;
  }

  /** Exact curve: linear exposure x (>= 0) -> display value. */
  function evalChannel(c, x) {
    var e = Math.log(x > 1e-9 ? x : 1e-9) * INV_LN2 - LOG2_GREY + c.off;
    var T = -c.tw * softplus((c.at - e) / c.tw) - c.t0;          // slope 1 deep below toeAt, 0 above
    var L = c.gamma * e + (c.toe - c.gamma) * T;
    if (L > 40) L = 40;
    var d = C.linearToSrgb(GREY * Math.pow(2, L));
    if (d > c.knee) d = c.knee + (1 - c.knee) * softClip((d - c.knee) / (1 - c.knee), c.p);
    // Dye floor fades out linearly toward white; the dye ceiling only tints the
    // highlights (d^2 weight), so tinted whites don't act like a midtone filter.
    return d + c.black * (1 - d) - (1 - c.white) * d * d;
  }

  // Tabulated over q = sqrt(x / 16) (same spacing idea as the LUT shaper).
  var TN = 1024, XMAX = 16;
  function curveTable(c) {
    var T = new Float32Array(TN + 2);
    for (var i = 0; i <= TN + 1; i++) { var q = Math.min(1, i / TN); T[i] = evalChannel(c, q * q * XMAX); }
    return T;
  }
  function lookup(T, x) {
    if (!(x > 0)) return T[0];
    if (x >= XMAX) return T[TN];
    var f = Math.sqrt(x * (1 / XMAX)) * TN, i = f | 0;
    return T[i] + (T[i + 1] - T[i]) * (f - i);
  }

  /** Luma-preserving saturation matrix (row-major, Rec.709 weights), applied in display space. */
  function satMatrix(s) {
    var wv = [LR, LG, LB], M = [];
    for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++) M.push((1 - s) * wv[j] + (i === j ? s : 0));
    return M;
  }
  function matMul(A, B) {
    var M = [];
    for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++) M.push(A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j]);
    return M;
  }
  /** Normalizes the rows of a 3x3 cross-talk matrix to sum to 1 (neutral axis preserved). */
  function normRows(X) {
    var M = [];
    for (var i = 0; i < 3; i++) {
      var s = X[i * 3] + X[i * 3 + 1] + X[i * 3 + 2] || 1;
      M.push(X[i * 3] / s, X[i * 3 + 1] / s, X[i * 3 + 2] / s);
    }
    return M;
  }

  // Compiled curve sets, memoized per (kind, name, exposure) and built lazily
  // on the first fn call (compiles whose LUT is already cached never pay).
  var curveMemo = new Map();
  function compiledCurves(kind, name, spec, exposure) {
    var key = kind + ':' + name + ':' + exposure;
    var hit = curveMemo.get(key);
    if (hit) return hit;
    var tables = [0, 1, 2].map(function (k) { return curveTable(channelOf(spec, k, exposure)); });
    var M = satMatrix(spec.sat === undefined ? 1 : spec.sat);
    if (spec.cross) M = matMul(normRows(spec.cross), M);
    hit = { tables: tables, M: M };
    curveMemo.set(key, hit);
    if (curveMemo.size > 32) curveMemo.delete(curveMemo.keys().next().value);
    return hit;
  }

  /**
   * Color fn for a curve spec. `strength` mixes with the input in display
   * space; the film response sees x * 2^exposure.
   */
  function curveFn(kind, name, spec, exposure, strength) {
    var cv = null, T0, T1, T2, m0, m1, m2, m3, m4, m5, m6, m7, m8;
    var s = U.clamp01(strength);
    return function (c) {
      if (!cv) {
        cv = compiledCurves(kind, name, spec, exposure);
        T0 = cv.tables[0]; T1 = cv.tables[1]; T2 = cv.tables[2];
        var M = cv.M;
        m0 = M[0]; m1 = M[1]; m2 = M[2]; m3 = M[3]; m4 = M[4]; m5 = M[5]; m6 = M[6]; m7 = M[7]; m8 = M[8];
      }
      var r = c[0], g = c[1], b = c[2];
      var yr = lookup(T0, r), yg = lookup(T1, g), yb = lookup(T2, b);
      var R = m0 * yr + m1 * yg + m2 * yb;
      var G = m3 * yr + m4 * yg + m5 * yb;
      var B = m6 * yr + m7 * yg + m8 * yb;
      // Gamut limit: pull out-of-range colors toward their luma (keeps hue and luma).
      var Y = LR * R + LG * G + LB * B;
      Y = Y > 0 ? (Y < 1 ? Y : 1) : 0;
      var t = 1;
      if (R < 0) t = Math.min(t, Y / (Y - R)); else if (R > 1) t = Math.min(t, (1 - Y) / (R - Y));
      if (G < 0) t = Math.min(t, Y / (Y - G)); else if (G > 1) t = Math.min(t, (1 - Y) / (G - Y));
      if (B < 0) t = Math.min(t, Y / (Y - B)); else if (B > 1) t = Math.min(t, (1 - Y) / (B - Y));
      if (t < 1) { R = Y + (R - Y) * t; G = Y + (G - Y) * t; B = Y + (B - Y) * t; }
      if (s < 1) {
        var dr = toDisp(r), dg = toDisp(g), db = toDisp(b);
        R = dr + (R - dr) * s; G = dg + (G - dg) * s; B = db + (B - db) * s;
      }
      c[0] = toLin(R); c[1] = toLin(G); c[2] = toLin(B);
    };
  }

  // ---------------------------------------------------------------------------
  // Stocks. gamma = log-log mid contrast (1 = unchanged), offset = per-channel
  // exposure (stops), toe = deep-shadow log-log slope (> 1 crushes, < 1 lifts),
  // toeAt/toeWidth = where (stops below grey) and how gradually the toe sets in,
  // black/white = display dye floor/ceiling, knee/shoulder = highlight rolloff,
  // sat = display-space saturation, cross = dye cross-talk (rows sum to 1).
  // ---------------------------------------------------------------------------
  var STOCKS = {
    // Gentle: grey stays grey, slightly richer toe, soft highlight shoulder.
    neutral: {
      gamma: 1.03, toe: 1.12, toeAt: -3.2, toeWidth: 1.0,
      knee: 0.76, shoulder: 2.6, sat: 1.04
    },
    // Cool and soft: blue-leaning balance, low contrast, lifted cool blacks.
    tungsten500: {
      gamma: [0.93, 0.93, 0.91], offset: [-0.14, -0.02, 0.18], toe: 0.95, toeAt: -3, toeWidth: 1.2,
      black: [0.01, 0.016, 0.026], white: [0.985, 0.99, 1.0], knee: 0.78, shoulder: 2.7, sat: 0.95
    },
    // Crisp and saturated: firm contrast, clean blacks, long straight line.
    daylight50: {
      gamma: [1.13, 1.12, 1.12], offset: [0.02, 0, -0.03], toe: 1.25, toeAt: -2.8, toeWidth: 0.9,
      knee: 0.78, shoulder: 3.0, sat: 1.22
    },
    // Warm and soft: low contrast, warm balance, red/green cross-talk evens out skin.
    portrait400: {
      gamma: [0.94, 0.94, 0.95], offset: [0.025, 0.005, -0.025], toe: 0.95, toeAt: -3, toeWidth: 1.2,
      black: [0.01, 0.008, 0.006], white: [1.0, 0.985, 0.95], knee: 0.78, shoulder: 2.7, sat: 1.05,
      cross: [0.96, 0.04, 0, 0.03, 0.97, 0, 0, 0, 1]
    },
    // Reversal film: punchy contrast, deep blacks, high saturation, slightly cool.
    slide100: {
      gamma: [1.32, 1.32, 1.36], offset: [-0.04, 0, 0.04], toe: 1.5, toeAt: -2.2, toeWidth: 0.7,
      knee: 0.8, shoulder: 3.2, sat: 1.32
    },
    // Teal shadows, warm highlights via opposite red/blue contrast.
    cineTeal: {
      gamma: [1.16, 1.04, 0.88], offset: [0.03, 0, -0.03], toe: 1.15, toeAt: -3, toeWidth: 1.0,
      black: [0, 0.014, 0.032], white: [1.0, 0.985, 0.93], knee: 0.76, shoulder: 2.5, sat: 1.08
    },
    // Cyan shadows, yellow-green highlights, high contrast.
    crossProcess: {
      gamma: [1.45, 1.32, 0.78], offset: [-0.12, 0.12, -0.15], toe: 1.3, toeAt: -2.5, toeWidth: 0.8,
      black: [0, 0.025, 0.09], white: [1.0, 1.0, 0.8], knee: 0.78, shoulder: 2.8, sat: 1.25
    },
    // Faded, warm, lifted brownish blacks, creamy highlights, yellowed dyes.
    vintage70s: {
      gamma: [0.9, 0.88, 0.86], offset: [0.04, 0.01, -0.04], toe: 0.85, toeAt: -3, toeWidth: 1.2,
      black: [0.06, 0.052, 0.042], white: [0.985, 0.96, 0.89], knee: 0.76, shoulder: 2.3, sat: 1.0,
      cross: [0.94, 0.06, 0, 0.04, 0.96, 0, 0.02, 0.03, 0.95]
    }
  };
  var STOCK_OPTIONS = [
    { value: 'neutral', label: 'Neutral Negative' },
    { value: 'tungsten500', label: 'Tungsten 500T' },
    { value: 'daylight50', label: 'Fine Daylight 50D' },
    { value: 'portrait400', label: 'Warm Portrait 400' },
    { value: 'slide100', label: 'Slide Reversal 100' },
    { value: 'cineTeal', label: 'Cine Teal' },
    { value: 'crossProcess', label: 'Cross Process' },
    { value: 'vintage70s', label: 'Faded \'70s' }
  ];

  LS.registerTool({
    type: 'filmStock',
    name: 'Film Stock',
    group: 'Film',
    icon: 'film',
    stages: ['camera'],
    defaultStage: 'camera',
    description: 'Renders the image through a film stock: its tone curve (toe and shoulder), dye cross-talk and color palette.',
    params: [
      { key: 'stock', label: 'Stock', type: 'choice', options: STOCK_OPTIONS, default: 'neutral',
        hint: 'Each stock has its own contrast, latitude, black level and color character.' },
      { key: 'strength', label: 'Strength', type: 'number', min: 0, max: 1, step: 0.01, default: 1, display: 'percent',
        hint: 'Mixes the film rendering with the original in display space.' },
      { key: 'exposure', label: 'Film Exposure', type: 'number', min: -2, max: 2, step: 0.01, default: 0, unit: 'stops',
        hint: 'Exposes the film before development: + overexposes (brighter, softer highlights), − underexposes (darker, denser shadows).' }
    ],
    isIdentity: function (p) { return p.strength === 0; },
    summary: function (p) {
      return optionLabel(STOCK_OPTIONS, p.stock) + (p.strength < 1 ? ' ' + pct(p.strength) : '') +
        stops(p.exposure);
    },
    color: function (p) {
      var name = own(STOCKS, p.stock, 'neutral');
      return curveFn('stock', name, STOCKS[name], U.finite(p.exposure, 0), U.finite(p.strength, 1));
    }
  });

  // ---------------------------------------------------------------------------
  // Print stocks: S-curves for the final positive, with per-print crossovers.
  // ---------------------------------------------------------------------------
  var PRINTS = {
    standard: {
      gamma: [1.19, 1.18, 1.16], toe: 1.32, toeAt: -2.6, toeWidth: 0.8,
      black: 0, white: 0.985, knee: 0.72, shoulder: 2.3, sat: 1.04
    },
    warm: {
      gamma: [1.21, 1.18, 1.12], offset: [0.07, 0.01, -0.09], toe: 1.3, toeAt: -2.6, toeWidth: 0.8,
      black: [0.008, 0.004, 0], white: [1.0, 0.98, 0.93], knee: 0.72, shoulder: 2.3, sat: 1.05
    },
    cool: {
      gamma: [1.14, 1.18, 1.2], offset: [-0.08, 0, 0.08], toe: 1.3, toeAt: -2.6, toeWidth: 0.8,
      black: [0, 0.004, 0.012], white: [0.95, 0.98, 1.0], knee: 0.72, shoulder: 2.3, sat: 1.0
    },
    highContrast: {
      gamma: 1.42, toe: 1.55, toeAt: -2.2, toeWidth: 0.7,
      black: 0, white: 0.99, knee: 0.75, shoulder: 2.6, sat: 1.1
    },
    lowContrast: {
      gamma: 0.84, toe: 0.85, toeAt: -3, toeWidth: 1.2,
      black: 0.032, white: 0.975, knee: 0.76, shoulder: 2.3, sat: 0.94
    },
    bleach: {
      gamma: 1.35, offset: [0, 0.01, 0.03], toe: 1.5, toeAt: -2.4, toeWidth: 0.8,
      black: 0, white: 0.98, knee: 0.74, shoulder: 2.5, sat: 0.55
    }
  };
  var PRINT_OPTIONS = [
    { value: 'standard', label: 'Standard Print' },
    { value: 'warm', label: 'Warm Print' },
    { value: 'cool', label: 'Cool Print' },
    { value: 'highContrast', label: 'High Contrast' },
    { value: 'lowContrast', label: 'Low Contrast' },
    { value: 'bleach', label: 'Silver Retention' }
  ];

  LS.registerTool({
    type: 'filmPrint',
    name: 'Film Print',
    group: 'Film',
    icon: 'print',
    stages: ['post'],
    defaultStage: 'post',
    description: 'Print film emulation: a cinema print S-curve with deep blacks, soft highlight rolloff and the print’s color crossover.',
    params: [
      { key: 'print', label: 'Print', type: 'choice', options: PRINT_OPTIONS, default: 'standard',
        hint: 'Print stock / lab process: contrast, black density and color balance of the release print.' },
      { key: 'strength', label: 'Strength', type: 'number', min: 0, max: 1, step: 0.01, default: 1, display: 'percent' },
      { key: 'exposure', label: 'Print Exposure', type: 'number', min: -1, max: 1, step: 0.01, default: 0, unit: 'stops',
        hint: 'Printer lights: + prints brighter, − prints darker and denser.' }
    ],
    isIdentity: function (p) { return p.strength === 0; },
    summary: function (p) {
      return optionLabel(PRINT_OPTIONS, p.print) + (p.strength < 1 ? ' ' + pct(p.strength) : '') +
        stops(p.exposure);
    },
    color: function (p) {
      var name = own(PRINTS, p.print, 'standard');
      return curveFn('print', name, PRINTS[name], U.finite(p.exposure, 0), U.finite(p.strength, 1));
    }
  });

  // ---------------------------------------------------------------------------
  // Bleach bypass: silver left in the emulsion = a B&W image laid over the
  // color one. Desaturate toward luminance, overlay each channel with the
  // image's own luminance (pivot at mid grey so exposure holds), mix by amount.
  // ---------------------------------------------------------------------------
  var BB_PIVOT = 0.46;
  LS.registerTool({
    type: 'bleachBypass',
    name: 'Bleach Bypass',
    group: 'Film',
    icon: 'bleach',
    stages: ['camera', 'post'],
    defaultStage: 'camera',
    description: 'Silver-retention process: the black-and-white silver image stays on the film, giving harsh contrast and muted color.',
    params: [
      { key: 'amount', label: 'Amount', type: 'number', min: 0, max: 1, step: 0.01, default: 0.6, display: 'percent',
        hint: 'How much silver is retained (mix with the normally processed image).' },
      { key: 'contrast', label: 'Contrast', type: 'number', min: 0, max: 1, step: 0.01, default: 0.5, display: 'percent',
        hint: 'Strength of the silver overlay: deeper blacks and brighter highlights.' },
      { key: 'desaturation', label: 'Desaturation', type: 'number', min: 0, max: 1, step: 0.01, default: 0.5, display: 'percent',
        hint: 'How far colors are pulled toward the silver (black-and-white) image.' }
    ],
    isIdentity: function (p) { return p.amount === 0 || (p.contrast === 0 && p.desaturation === 0); },
    summary: function (p) { return pct(p.amount) + ', contrast ' + pct(p.contrast) + ', desat ' + pct(p.desaturation); },
    color: function (p) {
      var amt = p.amount, ck = p.contrast, dk = p.desaturation, piv = BB_PIVOT;
      var invP = 1 / piv, invQ = 1 / (1 - piv);
      function chan(d, Yc) {
        var base = d < 1 ? d : 1, extra = d - base;                         // keep headroom above white
        var s = base + (Yc - base) * dk;                                   // toward the silver image
        var o = s < piv ? s * Yc * invP : 1 - (1 - s) * (1 - Yc) * invQ;   // overlay with own luminance
        var v = s + (o - s) * ck + extra;
        return d + (v - d) * amt;
      }
      return function (c) {
        var r = c[0] > 0 ? c[0] : 0, g = c[1] > 0 ? c[1] : 0, b = c[2] > 0 ? c[2] : 0;
        var Y = toDisp(LR * r + LG * g + LB * b);
        var Yc = Y < 1 ? Y : 1;
        c[0] = toLin(chan(toDisp(r), Yc));
        c[1] = toLin(chan(toDisp(g), Yc));
        c[2] = toLin(chan(toDisp(b), Yc));
      };
    }
  });

  // ---------------------------------------------------------------------------
  // .cube LUT (display domain, like Photoshop's Color Lookup).
  // ---------------------------------------------------------------------------
  var last = { packed: null, b64: null, data: null, size: null, kind: null, dmin: null, dmax: null, shaper: null, range: null, cube: null };
  var cubeMemo = new Map();   // signature -> { b64, sb64, ranges, cube }

  function domainOf(v, dflt) {
    var out = [dflt, dflt, dflt];
    if (v && typeof v.length === 'number') for (var k = 0; k < 3; k++) if (typeof v[k] === 'number' && isFinite(v[k])) out[k] = v[k];
    return out;
  }
  /** Validates a (shaper) 1D table: { size, data, domainMin, domainMax } or null. */
  function validShaper(sh) {
    if (!sh || !sh.data || typeof sh.data.length !== 'number') return null;
    var n = Number(sh.size);
    if (!(n >= 2) || n !== Math.floor(n) || sh.data.length < n * 3) return null;
    var mn = domainOf(sh.domainMin, 0), mx = domainOf(sh.domainMax, 1);
    for (var k = 0; k < 3; k++) if (!(mx[k] > mn[k])) { mn[k] = 0; mx[k] = 1; }
    return { size: n, data: sh.data, domainMin: mn, domainMax: mx };
  }
  /** Validates an unpacked cube; returns a safe copy of its header (sharing data) or null. */
  function validCube(cb) {
    if (!cb || !cb.data || typeof cb.data.length !== 'number') return null;
    var n = Number(cb.size);
    if (!(n >= 2) || n !== Math.floor(n)) return null;
    var kind = cb.kind === '1d' ? '1d' : '3d';
    var need = kind === '1d' ? n * 3 : n * n * n * 3;
    if (cb.data.length < need) return null;
    var mn = domainOf(cb.domainMin, 0), mx = domainOf(cb.domainMax, 1);
    for (var k = 0; k < 3; k++) if (!(mx[k] > mn[k])) { mn[k] = 0; mx[k] = 1; }
    var out = { kind: kind, size: n, data: cb.data, domainMin: mn, domainMax: mx, title: cb.title || '' };
    if (cb.shaper) { out.shaper = validShaper(cb.shaper); if (!out.shaper) return null; }   // a broken shaper = unreadable
    return out;
  }
  function hashB64(s) {
    var step = Math.max(1, Math.floor(s.length / 2048)), h = 0x811c9dc5;
    for (var i = 0; i < s.length; i += step) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return s.length + ':' + (h >>> 0).toString(36);
  }
  function shaperB64(packed) { return packed.shaper && typeof packed.shaper.b64 === 'string' ? packed.shaper.b64 : ''; }
  function rangesOf(packed) { return JSON.stringify([packed.range || null, packed.shaper ? [packed.shaper.size, packed.shaper.range || null, packed.shaper.domainMin || null, packed.shaper.domainMax || null] : null]); }
  function signature(packed) {
    var s = typeof packed.b64 === 'string' ? packed.b64 : '';
    return [packed.kind, packed.size, hashB64(s), hashB64(shaperB64(packed)), rangesOf(packed),
      JSON.stringify(packed.domainMin || null), JSON.stringify(packed.domainMax || null)].join('|');
  }
  /** Unpacked + validated cube for a `lut` param value, cached by identity and content. */
  function cubeFor(packed) {
    if (!packed || typeof packed !== 'object') return null;
    if (packed === last.packed && packed.b64 === last.b64 && packed.data === last.data && packed.size === last.size &&
        packed.kind === last.kind && packed.domainMin === last.dmin && packed.domainMax === last.dmax &&
        packed.shaper === last.shaper && packed.range === last.range) return last.cube;
    var cube = null;
    try {
      if (packed.data && packed.data.length) {
        cube = validCube(packed);
      } else if (typeof packed.b64 === 'string') {
        var sig = signature(packed), hit = cubeMemo.get(sig), sb = shaperB64(packed), rg = rangesOf(packed);
        if (hit && hit.b64 === packed.b64 && hit.sb64 === sb && hit.ranges === rg) cube = hit.cube;
        else {
          cube = validCube(LS.lut.unpackCube(packed));
          cubeMemo.set(sig, { b64: packed.b64, sb64: sb, ranges: rg, cube: cube });
          if (cubeMemo.size > 3) cubeMemo.delete(cubeMemo.keys().next().value);
        }
      }
    } catch (e) { cube = null; }
    last = { packed: packed, b64: packed.b64, data: packed.data, size: packed.size, kind: packed.kind,
      dmin: packed.domainMin, dmax: packed.domainMax, shaper: packed.shaper, range: packed.range, cube: cube };
    return cube;
  }

  /**
   * Built-in LUT for a `lut` param value ({ builtin, v, title }): { entry, fns, exact }
   * from LS.lutLibrary, or null (custom cubes; built-ins this build lacks).
   */
  function builtinFor(v) {
    var lib = LS.lutLibrary;
    return lib && lib.isRef(v) ? lib.resolve(v) : null;
  }

  function finiteOut(v) { return v > 0 ? (v < 16 ? v : 16) : 0; }   // NaN -> 0

  /** A built-in's color fns at `s` strength (display-space mix, like the cube path). */
  function builtinFn(fns, s) {
    var n = fns.length;
    if (s >= 1) {
      return function (c) {
        for (var k = 0; k < n; k++) fns[k](c);
        c[0] = finiteOut(c[0]); c[1] = finiteOut(c[1]); c[2] = finiteOut(c[2]);
      };
    }
    return function (c) {
      var dr = toDisp(c[0]), dg = toDisp(c[1]), db = toDisp(c[2]);
      for (var k = 0; k < n; k++) fns[k](c);
      var R = finiteOut(toDisp(c[0])), G = finiteOut(toDisp(c[1])), B = finiteOut(toDisp(c[2]));
      c[0] = toLin(dr + (R - dr) * s); c[1] = toLin(dg + (G - dg) * s); c[2] = toLin(db + (B - db) * s);
    };
  }

  LS.registerTool({
    type: 'lut',
    name: 'LUT',
    group: 'Film',
    icon: 'lut',
    stages: ['post', 'camera', 'subject'],
    defaultStage: 'post',
    description: 'Applies a built-in LUT or a .cube lookup table (1D or 3D) in display space, like Photoshop’s Color Lookup, with adjustable strength.',
    params: [
      { key: 'lut', label: 'LUT File', type: 'lut', default: null,
        hint: 'Pick a built-in LUT or load a .cube file (1D or 3D, any size). A built-in is stored as a short reference; a loaded file is stored inside the look.' },
      { key: 'strength', label: 'Strength', type: 'number', min: 0, max: 1, step: 0.01, default: 1, display: 'percent' },
      { key: 'name', label: 'Name', type: 'text', default: '', hint: 'Label shown on the tool chip.' }
    ],
    // A payload that cannot be used (truncated, wrong size, a built-in this build
    // lacks...) is "off" as well, so the pipeline doesn't bake and apply a no-op LUT pass.
    isIdentity: function (p) { return !(p.strength > 0) || !(builtinFor(p.lut) || cubeFor(p.lut)); },
    summary: function (p) {
      if (!p.lut) return p.name || 'No LUT loaded';
      var st = p.strength < 1 ? ' ' + pct(p.strength) : '';
      var b = builtinFor(p.lut);
      if (b) return (p.name || b.entry.name) + (Number(p.lut.v) > b.entry.v ? ' (needs update)' : '') + st;
      if (cubeFor(p.lut)) return (p.name || p.lut.title || 'Custom LUT') + st;
      if (LS.lutLibrary && LS.lutLibrary.isRef(p.lut)) {
        return 'Missing LUT: ' + (typeof p.lut.title === 'string' && p.lut.title ? p.lut.title : p.lut.builtin);
      }
      return (p.name || 'Unreadable LUT') + st;
    },
    color: function (p) {
      var s = U.clamp01(U.finite(p.strength, 1));
      if (!(s > 0)) return function () {};
      var b = builtinFor(p.lut);
      if (b) return builtinFn(b.fns, s);
      var cube = cubeFor(p.lut);
      if (!cube) return function () {};
      var sample = LS.lut.sampleCube, out = [0, 0, 0];
      return function (c) {
        var dr = toDisp(c[0]), dg = toDisp(c[1]), db = toDisp(c[2]);
        sample(cube, dr, dg, db, out);
        var R = finiteOut(out[0]), G = finiteOut(out[1]), B = finiteOut(out[2]);
        if (s < 1) { R = dr + (R - dr) * s; G = dg + (G - dg) * s; B = db + (B - db) * s; }
        c[0] = toLin(R); c[1] = toLin(G); c[2] = toLin(B);
      };
    }
  });

  // ---------------------------------------------------------------------------
  // Grain
  // ---------------------------------------------------------------------------
  // Display-space grain std at amount = 1 (peak response, point-sampled field).
  var GRAIN_STD = 0.12;
  // Per-channel toe: a channel at display value d gets at most ~d / GRAIN_TOE of
  // noise amplitude, so only the far (> ~2 sigma) negative tail can reach 0 and
  // be clamped. Clamping the full tail lifted and speckled dark tones (+5..8
  // code values at amount 1) and left one-sided noise in the empty channels of
  // saturated colours. Above ~2.5 * GRAIN_TOE * k the full amplitude k applies;
  // the knee is a soft min (p = 8). Highlights need no such limit: values above
  // white keep their headroom in the float pipeline.
  var GRAIN_TOE = 2;
  // Weight of the clump octave; the half-size octave gets sqrt(1 - w^2).
  var GRAIN_CLUMP = 0.8;
  // B-spline lattice spacing per unit of grain size. A cubic B-spline field is
  // smoother than value noise; at 0.62 cells its half-correlation distance
  // equals that of value noise with cell = size (grainField's definition of
  // cellRel = size / 2000), so `size` keeps meaning the visible grain size.
  var GRAIN_CELL = 0.62;

  function lowbias32(x) {
    x = x | 0;
    x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
    x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
    x ^= x >>> 16;
    return x >>> 0;
  }
  // Sum of the four bytes of a 32-bit hash: Irwin-Hall(4), mean 510, std 147.8.
  var IH_INV = 1 / 147.80063;

  /** Soft min(t, 1) for t >= 0: t / (1 + t^8)^(1/8) (equals 1 within 2e-5 at t = 2.5). */
  function toeTaper(t) { var t2 = t * t, t4 = t2 * t2; return t / Math.sqrt(Math.sqrt(Math.sqrt(1 + t4 * t4))); }

  // Cubic B-spline kernel (support |d| < 2) and its integral from -2.
  function bspline(d) {
    d = d < 0 ? -d : d;
    if (d < 1) return (4 - 6 * d * d + 3 * d * d * d) / 6;
    if (d < 2) { var t = 2 - d; return t * t * t / 6; }
    return 0;
  }
  function bsplineCdf(z) {
    if (z <= -2) return 0;
    if (z >= 2) return 1;
    if (z < 0) return 1 - bsplineCdf(-z);
    if (z < 1) return 0.5 + (4 * z - 2 * z * z * z + 0.75 * z * z * z * z) / 6;
    var t = 2 - z;
    return 1 - t * t * t * t / 24;
  }
  /** Weight of lattice node i for a pixel covering [a, a + B) in lattice units. */
  function boxWeight(a, B, i) {
    return B < 1e-4 ? bspline(a + 0.5 * B - i) : (bsplineCdf(a + B - i) - bsplineCdf(a - i)) / B;
  }
  /**
   * 1D statistics of the box-integrated field, averaged over sub-cell phase:
   * v = mean sum of squared weights (variance factor), c1 = lag-1 covariance.
   */
  function fieldStats(B) {
    var P = 96, v = 0, c1 = 0;
    for (var k = 0; k < P; k++) {
      var a = (k + 0.5) / P;
      for (var i = Math.floor(a) - 3; i <= Math.floor(a + 2 * B) + 3; i++) {
        var w0 = boxWeight(a, B, i), w1 = boxWeight(a + B, B, i);
        v += w0 * w0; c1 += w0 * w1;
      }
    }
    return { v: v / P, c1: c1 / P };
  }
  var V0 = fieldStats(0).v;   // = 151/315, point variance factor per axis

  // Luminance response of the grain, tabulated over display luma.
  var RN = 256, respMemo = {};
  function responseCurve(kind, Y) {
    var S = U.smoothstep;
    switch (kind) {
      case 'flat': return S(0, 0.05, Y) * (1 - 0.3 * S(0.95, 1, Y));
      case 'shadows': return S(0, 0.07, Y) * (1 - 0.85 * S(0.15, 0.75, Y));
      case 'highlights': return (0.15 + 0.85 * S(0.3, 0.85, Y)) * (1 - 0.35 * S(0.96, 1, Y)) * S(0, 0.05, Y);
      default: return S(0, 0.15, Y) * (1 - 0.65 * S(0.35, 0.95, Y));   // film: shadows + midtones
    }
  }
  function responseTable(kind) {
    var T = respMemo[kind];
    if (!T) {
      T = new Float32Array(RN + 2);
      for (var i = 0; i <= RN + 1; i++) T[i] = responseCurve(kind, Math.min(1, i / RN));
      respMemo[kind] = T;
    }
    return T;
  }

  /**
   * Noise row generator for B <= 1 (grain cells >= 1 px): exact box-integrated
   * B-spline lattice noise. Lattice rows are hashed on demand into a ring.
   * Output rows have RMS std F(B) = v(B)/v(0) (1 for point sampling).
   */
  function LatticeNoise(w, h, cellPx, seeds) {
    var B = 1 / cellPx, nf = seeds.length;
    this.nf = nf; this.seeds = seeds;
    this.nx = Math.floor((w - 1) * B) + 6;            // nodes i = -1 .. nx - 2 (stored at i + 1)
    this.cx = new Int32Array(w); this.cw = new Float32Array(w * 5);
    this.ry = new Int32Array(h); this.rw = new Float32Array(h * 5);
    var x, y, t, i0;
    for (x = 0; x < w; x++) {
      i0 = Math.floor(x * B) - 1; this.cx[x] = i0 + 1;
      for (t = 0; t < 5; t++) this.cw[x * 5 + t] = boxWeight(x * B, B, i0 + t) / V0;
    }
    for (y = 0; y < h; y++) {
      i0 = Math.floor(y * B) - 1; this.ry[y] = i0;
      for (t = 0; t < 5; t++) this.rw[y * 5 + t] = boxWeight(y * B, B, i0 + t);
    }
    this.ring = []; this.tags = [];
    this.vrow = []; this.rows = [];
    for (var f = 0; f < nf; f++) {
      var slots = [];
      for (var s = 0; s < 8; s++) slots.push(new Float32Array(this.nx));
      this.ring.push(slots); this.tags.push(new Float64Array(8).fill(NaN));
      this.vrow.push(new Float32Array(this.nx)); this.rows.push(new Float32Array(w));
    }
    this.w = w;
  }
  LatticeNoise.prototype.node = function (f, j) {
    var slot = j & 7, tags = this.tags[f], R = this.ring[f][slot];
    if (tags[slot] === j) return R;
    var key = lowbias32(Math.imul(j, 0x85ebca77) ^ this.seeds[f]), nx = this.nx;
    for (var i = 0; i < nx; i++) {
      var hh = lowbias32(key + Math.imul(i - 1, 0x9e3779b1));
      R[i] = ((hh & 255) + ((hh >>> 8) & 255) + ((hh >>> 16) & 255) + (hh >>> 24) - 510) * IH_INV;
    }
    tags[slot] = j;
    return R;
  };
  LatticeNoise.prototype.row = function (y) {
    var nx = this.nx, w = this.w, j0 = this.ry[y], rw = this.rw, cx = this.cx, cw = this.cw;
    for (var f = 0; f < this.nf; f++) {
      var V = this.vrow[f], out = this.rows[f], i, t;
      V.fill(0);
      for (t = 0; t < 5; t++) {
        var wt = rw[y * 5 + t];
        if (wt === 0) continue;
        var R = this.node(f, j0 + t);
        for (i = 0; i < nx; i++) V[i] += wt * R[i];
      }
      for (var x = 0, q = 0; x < w; x++, q += 5) {
        var c = cx[x];
        out[x] = cw[q] * V[c] + cw[q + 1] * V[c + 1] + cw[q + 2] * V[c + 2] + cw[q + 3] * V[c + 3] + cw[q + 4] * V[c + 4];
      }
    }
  };

  /**
   * Noise row generator for B > 1 (grain finer than a pixel): white noise with
   * a separable [c, 1, c] filter whose lag-1 correlation matches the
   * box-integrated field, scaled to its RMS std F(B).
   */
  function WhiteNoise(w, h, B, seeds) {
    // Beyond 32 cells per pixel both F and rho fall off as 1/B (error < 2%).
    var Bs = Math.min(B, 32), st = fieldStats(Bs);
    var F = st.v / V0 * (Bs / B), rho = U.clamp(st.c1 / st.v * (Bs / B), 0, 0.6);
    var c = rho > 1e-6 ? (1 - Math.sqrt(1 - 2 * rho * rho)) / (2 * rho) : 0;
    this.c = c; this.scale = F / (1 + 2 * c * c);     // unit variance per axis after filtering, times F
    this.nf = seeds.length; this.seeds = seeds; this.w = w;
    this.raw = new Float32Array(w + 2);
    this.hr = []; this.tags = []; this.rows = [];
    for (var f = 0; f < this.nf; f++) {
      this.hr.push([new Float32Array(w), new Float32Array(w), new Float32Array(w), new Float32Array(w)]);
      this.tags.push(new Float64Array(4).fill(NaN));
      this.rows.push(new Float32Array(w));
    }
  }
  WhiteNoise.prototype.hrow = function (f, y) {
    var slot = y & 3, tags = this.tags[f], H = this.hr[f][slot];
    if (tags[slot] === y) return H;
    var w = this.w, raw = this.raw, c = this.c, key = lowbias32(Math.imul(y, 0x85ebca77) ^ this.seeds[f]);
    for (var x = 0; x < w + 2; x++) {
      var hh = lowbias32(key + Math.imul(x - 1, 0x9e3779b1));
      raw[x] = ((hh & 255) + ((hh >>> 8) & 255) + ((hh >>> 16) & 255) + (hh >>> 24) - 510) * IH_INV;
    }
    for (var k = 0; k < w; k++) H[k] = raw[k + 1] + c * (raw[k] + raw[k + 2]);
    tags[slot] = y;
    return H;
  };
  WhiteNoise.prototype.row = function (y) {
    var w = this.w, c = this.c, s = this.scale;
    for (var f = 0; f < this.nf; f++) {
      var A = this.hrow(f, y - 1), M = this.hrow(f, y), Z = this.hrow(f, y + 1), out = this.rows[f];
      for (var x = 0; x < w; x++) out[x] = (M[x] + c * (A[x] + Z[x])) * s;
    }
  };

  /** Row generator for grain cells of `cellPx` pixels (either regime). */
  function noiseRows(w, h, cellPx, seeds) {
    return cellPx >= 1 ? new LatticeNoise(w, h, cellPx, seeds) : new WhiteNoise(w, h, 1 / cellPx, seeds);
  }

  var GRAIN_RESPONSES = [
    { value: 'film', label: 'Film' },
    { value: 'flat', label: 'Flat' },
    { value: 'shadows', label: 'Shadows' },
    { value: 'highlights', label: 'Highlights' }
  ];

  LS.registerTool({
    type: 'grain',
    name: 'Film Grain',
    group: 'Film',
    icon: 'grain',
    stages: ['camera', 'post'],
    defaultStage: 'camera',
    description: 'Organic film grain that scales with the image, strongest in the shadows and midtones like a real negative.',
    params: [
      { key: 'amount', label: 'Amount', type: 'number', min: 0, max: 1, step: 0.01, default: 0.25, display: 'percent' },
      { key: 'size', label: 'Size', type: 'number', min: 0.5, max: 6, step: 0.05, default: 1.5, unit: 'px',
        hint: 'Grain size in pixels on an image 2000 px tall; it scales with the image so previews match the final render.' },
      { key: 'color', label: 'Color', type: 'number', min: 0, max: 1, step: 0.01, default: 0.15, display: 'percent',
        hint: 'Mixes in independent per-channel (dye) grain; 0 = monochrome grain.' },
      { key: 'response', label: 'Response', type: 'choice', options: GRAIN_RESPONSES, default: 'film',
        hint: 'Where the grain shows: Film = shadows and midtones like a negative, Flat = everywhere, or mostly in the shadows / highlights.' }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) {
      return pct(p.amount) + ', ' + Math.round(p.size * 100) / 100 + ' px' + (p.response !== 'film' ? ', ' + optionLabel(GRAIN_RESPONSES, p.response) : '');
    },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height, rgb = img.rgb;
      var amp = U.finite(p.amount, 0) * GRAIN_STD;
      if (!(w > 0 && h > 0) || !(amp > 0)) return;
      var cellPx = Math.max(1e-3, U.finite(p.size, 1.5) / 2000 * h * GRAIN_CELL);
      var colorK = U.clamp01(U.finite(p.color, 0)), nf = colorK > 0 ? 3 : 1;
      var base = lowbias32((ctx && ctx.seed) | 0);
      var seeds = [];
      for (var f = 0; f < nf; f++) seeds.push(lowbias32(base + Math.imul(f + 1, 0x632be5ab)) | 0);
      // Two octaves: grain clumps of `size` (per dye layer when colored) plus
      // individual grains at half that size (shared), so large grain stays crisp.
      var clumps = noiseRows(w, h, cellPx, seeds);
      var grains = noiseRows(w, h, cellPx * 0.5, [lowbias32(base ^ 0x2545f491) | 0]);
      var resp = responseTable(p.response);
      var n0 = clumps.rows[0], n1 = clumps.rows[nf > 1 ? 1 : 0], n2 = clumps.rows[nf > 1 ? 2 : 0], nfine = grains.rows[0];
      var wc = GRAIN_CLUMP, wf = Math.sqrt(1 - GRAIN_CLUMP * GRAIN_CLUMP);
      // Color grain: common (luma) component m with unit variance plus chroma
      // deviations scaled so that color = 1 gives chroma grain as strong as luma.
      var INV_SQRT3 = 1 / Math.sqrt(3), ck = colorK * Math.sqrt(1.5) * wc;
      var enc = C.encode01;
      for (var y = 0; y < h; y++) {
        clumps.row(y); grains.row(y);
        for (var x = 0, o = y * w * 3; x < w; x++, o += 3) {
          var nr, ng, nb;
          if (nf === 1) { nr = ng = nb = wc * n0[x] + wf * nfine[x]; }
          else {
            var a0 = n0[x], a1 = n1[x], a2 = n2[x], sum = a0 + a1 + a2, m = wc * sum * INV_SQRT3 + wf * nfine[x], mu = sum / 3;
            nr = m + ck * (a0 - mu); ng = m + ck * (a1 - mu); nb = m + ck * (a2 - mu);
          }
          var r = rgb[o], g = rgb[o + 1], b = rgb[o + 2], dr, dg, db;
          if (r <= 1 && g <= 1 && b <= 1) { dr = enc(r); dg = enc(g); db = enc(b); }
          else { dr = toDisp(r); dg = toDisp(g); db = toDisp(b); }
          var Y = LR * dr + LG * dg + LB * db;
          if (Y > 1) Y = 1;
          var fy = Y * RN, iy = fy | 0;
          var k = amp * (resp[iy] + (resp[iy + 1] - resp[iy]) * (fy - iy));
          if (!(k > 0)) continue;
          var lim = GRAIN_TOE * k;
          rgb[o] = toLin(dr + (dr < 2.5 * lim ? k * toeTaper(dr / lim) : k) * nr);
          rgb[o + 1] = toLin(dg + (dg < 2.5 * lim ? k * toeTaper(dg / lim) : k) * ng);
          rgb[o + 2] = toLin(db + (db < 2.5 * lim ? k * toeTaper(db / lim) : k) * nb);
        }
      }
    }
  });
})(globalThis.ChimeraFX);


/* ---- engine/src/tools/40-optics.js ---- */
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


/* ---- engine/src/tools/50-lens.js ---- */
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


/* ---- engine/src/tools/60-finishing.js ---- */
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


/* ---- engine/src/tools/70-extras.js ---- */
/*
 * ChimeraFX tools — extras: two-strip color, halation, light leak.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;

  // ---------------------------------------------------------------------------
  // Two-strip: emulates early two-color film processes that only recorded a
  // red-orange and a blue-green record. Blues and greens collapse into teal,
  // reds and skin stay warm.
  LS.registerTool({
    type: 'twoStrip',
    name: 'Two-Strip',
    group: 'Film',
    icon: 'film',
    stages: ['camera', 'post'],
    defaultStage: 'camera',
    description: 'Early two-color film process: only a red-orange and a blue-green record, so blues and greens fold into teal.',
    params: [
      { key: 'amount', label: 'Amount', type: 'number', min: 0, max: 1, step: 0.01, default: 1, display: 'percent' },
      { key: 'balance', label: 'Green ↔ Blue', type: 'number', min: -1, max: 1, step: 0.01, default: 0,
        hint: 'Which source channel feeds the blue-green record: −1 mostly green, +1 mostly blue.' },
      { key: 'preserveLuminance', label: 'Preserve luminance', type: 'bool', default: true }
    ],
    isIdentity: function (p) { return p.amount === 0; },
    summary: function (p) { return Math.round(p.amount * 100) + '%'; },
    color: function (p) {
      var a = p.amount, wg = 0.5 - 0.4 * p.balance, wb = 1 - wg, keep = p.preserveLuminance;
      return function (c) {
        var r = c[0], g = c[1], b = c[2];
        var rec2 = wg * g + wb * b;
        var nr = r, ng = rec2, nb = rec2;
        if (keep) {
          var y0 = C.luma(r, g, b), y1 = C.luma(nr, ng, nb);
          if (y1 > 1e-6) { var k = Math.min(8, y0 / y1); nr *= k; ng *= k; nb *= k; }
        }
        c[0] = r + (nr - r) * a; c[1] = g + (ng - g) * a; c[2] = b + (nb - b) * a;
        if (c[0] < 0) c[0] = 0; if (c[1] < 0) c[1] = 0; if (c[2] < 0) c[2] = 0;
      };
    }
  });

  // ---------------------------------------------------------------------------
  // Halation: light bouncing off the film base re-exposes the red-sensitive
  // layer, leaving a warm red-orange rim around bright highlights.
  LS.registerTool({
    type: 'halation',
    name: 'Halation',
    group: 'Optics',
    icon: 'glow',
    stages: ['camera', 'matte', 'lens'],
    defaultStage: 'camera',
    description: 'Film halation: a warm red-orange glow that bleeds around bright highlights and light sources.',
    params: [
      { key: 'threshold', label: 'Threshold', type: 'number', min: 0, max: 1, step: 0.01, default: 0.82, display: 'percent',
        hint: 'Display brightness above which highlights start to halate.' },
      { key: 'size', label: 'Size', type: 'number', min: 0.002, max: 0.08, step: 0.001, default: 0.012 },
      { key: 'intensity', label: 'Intensity', type: 'number', min: 0, max: 3, step: 0.01, default: 1 },
      { key: 'tint', label: 'Color', type: 'color', default: '#ff3c14' }
    ],
    isIdentity: function (p) { return p.intensity === 0; },
    summary: function (p) { return Math.round(p.intensity * 100) + '%'; },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height, n = w * h, rgb = img.rgb;
      var thr = C.toLinear(p.threshold), knee = Math.max(0.02, thr * 0.5);
      var src = new Float32Array(n);
      for (var i = 0, o = 0; i < n; i++, o += 3) {
        var y = C.luma(rgb[o], rgb[o + 1], rgb[o + 2]);
        var t = U.smoothstep(thr, thr + knee, y);
        src[i] = t * Math.min(y, 4);
      }
      if (img.alpha) for (var a = 0; a < n; a++) src[a] *= img.alpha[a];
      var sigma = Math.max(0.5, p.size * ctx.unit);
      var nearB = LS.blur.blur(src, w, h, 1, sigma);
      var farB = LS.blur.blur(src, w, h, 1, sigma * 3.5);
      var tint = C.hexToLinear(p.tint), ty = C.luma(tint[0], tint[1], tint[2]) || 1;
      var tr = tint[0] / ty, tg = tint[1] / ty, tb = tint[2] / ty;
      var k = p.intensity;
      for (var j = 0, q = 0; j < n; j++, q += 3) {
        // Halo = spread highlight energy minus what is already there: a rim around
        // bright sources that vanishes inside large uniformly bright areas.
        var halo = Math.max(0, 0.6 * nearB[j] + 0.4 * farB[j] - src[j]) * k;
        if (halo <= 0) continue;
        rgb[q] += halo * tr; rgb[q + 1] += halo * tg; rgb[q + 2] += halo * tb;
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Light leak: warm light spilling in from one edge of the frame.
  LS.registerTool({
    type: 'lightLeak',
    name: 'Light Leak',
    group: 'Optics',
    icon: 'gradient',
    stages: ['camera', 'post', 'matte'],
    defaultStage: 'camera',
    description: 'Colored light spilling in from the edge of the frame, like a leaky camera body or film back.',
    params: [
      { key: 'color', label: 'Inner color', type: 'color', default: '#ffd36b' },
      { key: 'color2', label: 'Outer color', type: 'color', default: '#ff4a12' },
      { key: 'angle', label: 'Edge', type: 'number', min: -180, max: 180, step: 1, default: -60, unit: '°',
        hint: 'Direction from the center to where the light enters (0 = top, 90 = right).' },
      { key: 'position', label: 'Slide', type: 'number', min: -1, max: 1, step: 0.01, default: 0 },
      { key: 'size', label: 'Size', type: 'number', min: 0.1, max: 1.5, step: 0.01, default: 0.6 },
      { key: 'intensity', label: 'Intensity', type: 'number', min: 0, max: 2, step: 0.01, default: 0.7 }
    ],
    isIdentity: function (p) { return p.intensity === 0; },
    summary: function (p) { return Math.round(p.intensity * 100) + '%'; },
    spatial: function (img, p, ctx) {
      var w = img.width, h = img.height, rgb = img.rgb;
      var hd = ctx.halfDiag;
      var ang = U.deg2rad(p.angle), dx = Math.sin(ang), dy = -Math.cos(ang);
      // Point where the ray from the center in direction (dx,dy) meets the frame.
      var tx = Math.abs(dx) > 1e-6 ? (w / 2) / Math.abs(dx) : Infinity;
      var tyy = Math.abs(dy) > 1e-6 ? (h / 2) / Math.abs(dy) : Infinity;
      var t = Math.min(tx, tyy);
      var ex = w / 2 + dx * t, ey = h / 2 + dy * t;
      // Slide along the edge (perpendicular to the ray).
      ex += -dy * p.position * hd * 0.6; ey += dx * p.position * hd * 0.6;
      var c1 = C.hexToLinear(p.color), c2 = C.hexToLinear(p.color2);
      var R = Math.max(1, p.size * hd), k = p.intensity;
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var ddx = (x + 0.5 - ex) / R, ddy = (y + 0.5 - ey) / R;
          var d2 = ddx * ddx + ddy * ddy;
          if (d2 > 9) continue;
          var f = Math.exp(-2.2 * d2) * k;
          if (f < 1e-4) continue;
          var m = U.smoothstep(0, 1.2, Math.sqrt(d2));
          var o = (y * w + x) * 3;
          for (var ch = 0; ch < 3; ch++) {
            var L = f * (c1[ch] + (c2[ch] - c1[ch]) * m);
            var v = rgb[o + ch];
            // Screen-like add in linear light: strong on darks, gentle on highlights.
            rgb[o + ch] = v + L * (1 - Math.min(1, v));
          }
        }
      }
    }
  });
})(globalThis.ChimeraFX);


/* ---- engine/src/luts/10-creative.js ---- */
/*
 * ChimeraFX built-in LUTs — creative looks.
 *
 * Each entry is a recipe of the engine's own color tools (params as in a look), so the
 * `lut` tool evaluates it exactly and it costs a few hundred bytes in the bundle; Dense
 * Print is a hand-written color fn. Names are original: no film brands, stock names,
 * movie or game titles (docs/RESEARCH-NOTES.md). A shipped id@v never changes what it
 * renders; to change one, register it again with v + 1 (see core/72-lutlib.js).
 */
(function (LS) {
  'use strict';
  function add(entry) { return LS.lutLibrary.register(entry); }

  // ---------------------------------------------------------------------------
  // Film Print
  // ---------------------------------------------------------------------------
  add({
    id: 'dense-print', v: 1, name: 'Dense Print', category: 'Film Print', kind: 'creative',
    description: 'Rich print color: saturated hues print deeper rather than brighter, with a gentle S-curve, a cool toe and a warm shoulder.',
    build: function () {
      var C = LS.color, TAU = 2 * Math.PI, CHROMA = 1.3, DENSITY = 0.4, S = 0.3, X = 1.5;
      function clamp01(x) { return x > 0 ? (x < 1 ? x : 1) : 0; }
      function sCurve(x) { x = clamp01(x); return x - S * Math.sin(TAU * x) / TAU; }
      return function (c) {
        var r = clamp01(C.toDisplay(c[0])), g = clamp01(C.toDisplay(c[1])), b = clamp01(C.toDisplay(c[2]));
        var y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        var sat = Math.max(r, g, b) - Math.min(r, g, b);
        // Richer chroma, pulled back toward luma (not clipped) where it would leave [0, 1].
        var hi = y + (Math.max(r, g, b) - y) * CHROMA, lo = y + (Math.min(r, g, b) - y) * CHROMA, t = 1;
        if (hi > 1 && hi - y > 1e-9) t = Math.min(t, (1 - y) / (hi - y));
        if (lo < 0 && y - lo > 1e-9) t = Math.min(t, y / (y - lo));
        var k = 1 + (CHROMA - 1) * t;
        // Dye density: the more saturated a color, the deeper it prints.
        var dens = 1 - DENSITY * Math.pow(sat, 1.5);
        var cr = sCurve((y + (r - y) * k) * dens), cg = sCurve((y + (g - y) * k) * dens), cb = sCurve((y + (b - y) * k) * dens);
        // Crossover: a cool toe and a warm shoulder.
        var l = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb, sh = (1 - l) * (1 - l) * (1 - l), hl = l * l * l;
        cr += X * (-0.012 * sh + 0.014 * hl); cg += X * 0.004 * sh; cb += X * (0.018 * sh - 0.022 * hl);
        c[0] = C.toLinear(clamp01(cr)); c[1] = C.toLinear(clamp01(cg)); c[2] = C.toLinear(clamp01(cb));
      };
    }
  });
  add({
    id: 'warm-print', v: 1, name: 'Warm Print', category: 'Film Print', kind: 'creative',
    description: 'A soft, warm negative printed on a warm print stock: golden skin, creamy highlights and gentle contrast.',
    recipe: [
      ['filmStock', { stock: 'portrait400', strength: 0.7 }],
      ['filmPrint', { print: 'warm', strength: 0.6 }]
    ]
  });
  add({
    id: 'cool-print', v: 1, name: 'Cool Print', category: 'Film Print', kind: 'creative',
    description: 'A neutral negative on a cool print with a faint blue cast in the shadows: clean, modern and a little steely.',
    recipe: [
      ['filmStock', { stock: 'neutral' }],
      ['filmPrint', { print: 'cool', strength: 0.7 }],
      ['splitTone', { shadowHue: 210, shadowAmount: 0.15, highlightHue: 200, highlightAmount: 0.05 }]
    ]
  });
  add({
    id: 'skip-bleach', v: 1, name: 'Skip Bleach', category: 'Film Print', kind: 'creative',
    description: 'Silver left in the print: harsh contrast, muted color and dense, gritty shadows.',
    recipe: [
      ['bleachBypass', { amount: 0.7, contrast: 0.6, desaturation: 0.55 }]
    ]
  });
  add({
    id: 'reversal-pop', v: 1, name: 'Reversal Pop', category: 'Film Print', kind: 'creative',
    description: 'Slide-film punch: deep blacks, saturated color, tight latitude and a slightly cool cast.',
    recipe: [
      ['filmStock', { stock: 'slide100' }]
    ]
  });
  add({
    id: 'cross-chem', v: 1, name: 'Cross Chem', category: 'Film Print', kind: 'creative',
    description: 'Slide film developed as a negative: cyan shadows, yellow-green highlights and hard contrast.',
    recipe: [
      ['filmStock', { stock: 'crossProcess', strength: 0.8 }]
    ]
  });

  // ---------------------------------------------------------------------------
  // Cinematic
  // ---------------------------------------------------------------------------
  add({
    id: 'teal-dusk', v: 1, name: 'Teal Dusk', category: 'Cinematic', kind: 'creative',
    description: 'Blockbuster teal and orange: warm skin against teal shadows, with a touch of extra contrast.',
    recipe: [
      ['tealOrange', { amount: 0.6, warmHue: 30, coolHue: 195 }],
      ['contrast', { amount: 0.15 }],
      ['splitTone', { shadowHue: 195, shadowAmount: 0.2, highlightHue: 35, highlightAmount: 0.15 }]
    ]
  });
  add({
    id: 'amber-noon', v: 1, name: 'Amber Noon', category: 'Cinematic', kind: 'creative',
    description: 'Hot desert sun: warm amber light, slightly muted color and firm contrast with golden highlights.',
    recipe: [
      ['warmCool', { temperature: 28, tint: 4 }],
      ['saturation', { saturation: 0.85, vibrance: 0.15 }],
      ['contrast', { amount: 0.2 }],
      ['splitTone', { shadowHue: 30, shadowAmount: 0.12, highlightHue: 45, highlightAmount: 0.25 }]
    ]
  });
  add({
    id: 'steel-blue', v: 1, name: 'Steel Blue', category: 'Cinematic', kind: 'creative',
    description: 'Cold and hard: blue-steel shadows, desaturated color and crisp contrast for night or tech scenes.',
    recipe: [
      ['warmCool', { temperature: -30 }],
      ['saturation', { saturation: 0.7 }],
      ['contrast', { amount: 0.25 }],
      ['splitTone', { shadowHue: 210, shadowAmount: 0.25, highlightHue: 190, highlightAmount: 0.1 }]
    ]
  });
  add({
    id: 'sodium-night', v: 1, name: 'Sodium Night', category: 'Cinematic', kind: 'creative',
    description: 'Night streets under sodium lamps: cool blue shadows and warm orange highlights on a soft tungsten stock.',
    recipe: [
      ['filmStock', { stock: 'tungsten500' }],
      ['filmPrint', { print: 'standard', strength: 0.5 }],
      ['splitTone', { shadowHue: 205, shadowAmount: 0.12, highlightHue: 38, highlightAmount: 0.3 }]
    ]
  });
  add({
    id: 'emerald-night', v: 1, name: 'Emerald Night', category: 'Cinematic', kind: 'creative',
    description: 'Green-tinted shadows and yellowed highlights with muted color: a moody, late-night thriller feel.',
    recipe: [
      ['threeWay', { shadows: { angle: 150, amount: 0.35 }, highlights: { angle: 60, amount: 0.15 } }],
      ['saturation', { saturation: 0.85 }],
      ['contrast', { amount: 0.2 }]
    ]
  });
  add({
    id: 'golden-hour', v: 1, name: 'Golden Hour', category: 'Cinematic', kind: 'creative',
    description: 'Late-afternoon warmth: golden highlights, a soft highlight rolloff and gently warmed shadows.',
    recipe: [
      ['warmCool', { temperature: 35, tint: 6 }],
      ['highlightRolloff', { knee: 0.78 }],
      ['splitTone', { shadowHue: 20, shadowAmount: 0.08, highlightHue: 40, highlightAmount: 0.3 }]
    ]
  });
  add({
    id: 'graphite', v: 1, name: 'Graphite', category: 'Cinematic', kind: 'creative',
    description: 'A high-contrast print with muted color: cool graphite shadows and faintly warm highlights.',
    recipe: [
      ['filmPrint', { print: 'highContrast' }],
      ['saturation', { saturation: 0.75 }],
      ['splitTone', { shadowHue: 220, shadowAmount: 0.15, highlightHue: 50, highlightAmount: 0.05 }]
    ]
  });

  // ---------------------------------------------------------------------------
  // Soft & Vintage
  // ---------------------------------------------------------------------------
  add({
    id: 'seventies-fade', v: 1, name: 'Seventies Fade', category: 'Soft & Vintage', kind: 'creative',
    description: 'Faded seventies color: lifted brownish blacks, yellowed dyes and soft, creamy highlights.',
    recipe: [
      ['filmStock', { stock: 'vintage70s' }],
      ['fade', { lift: 0.06 }]
    ]
  });
  add({
    id: 'matte-pastel', v: 1, name: 'Matte Pastel', category: 'Soft & Vintage', kind: 'creative',
    description: 'Soft editorial pastels: matte blacks with a lavender tint, gentle saturation and warm skin.',
    recipe: [
      ['saturation', { saturation: 0.8, vibrance: 0.2 }],
      ['fade', { lift: 0.08, liftColor: '#8a8a96' }],
      ['splitTone', { shadowHue: 260, shadowAmount: 0.1, highlightHue: 25, highlightAmount: 0.12 }]
    ]
  });
  add({
    id: 'rose-haze', v: 1, name: 'Rose Haze', category: 'Soft & Vintage', kind: 'creative',
    description: 'Dreamy rose tones: violet shadows, peach highlights, a soft highlight shoulder and lifted blacks.',
    recipe: [
      ['splitTone', { shadowHue: 280, shadowAmount: 0.15, highlightHue: 15, highlightAmount: 0.25 }],
      ['highlightRolloff', { knee: 0.75 }],
      ['fade', { lift: 0.04 }]
    ]
  });
  add({
    id: 'two-strip-teal', v: 1, name: 'Two-Strip Teal', category: 'Soft & Vintage', kind: 'creative',
    description: 'Early two-color film: everything rendered in red-orange and cyan-teal, with skin kept warm.',
    recipe: [
      ['twoStrip', { amount: 0.85 }]
    ]
  });

  // ---------------------------------------------------------------------------
  // Mono
  // ---------------------------------------------------------------------------
  add({
    id: 'mono-neutral', v: 1, name: 'Mono Neutral', category: 'Mono', kind: 'creative',
    description: 'Clean black and white with neutral channel mixing and a touch of extra contrast.',
    recipe: [
      ['blackWhite', { filter: 'neutral', contrast: 0.1 }]
    ]
  });
  add({
    id: 'mono-red', v: 1, name: 'Mono Red Filter', category: 'Mono', kind: 'creative',
    description: 'Black and white through a red filter: dark, dramatic skies, bright skin and strong contrast.',
    recipe: [
      ['blackWhite', { filter: 'red', contrast: 0.3 }]
    ]
  });
  add({
    id: 'warm-mono', v: 1, name: 'Warm-Tone Mono', category: 'Mono', kind: 'creative',
    description: 'Black and white printed on warm-tone paper: brown-black shadows and cream highlights.',
    recipe: [
      ['blackWhite', { filter: 'yellow', contrast: 0.15 }],
      ['duotone', { shadowColor: '#1d140c', highlightColor: '#f3e6cf', amount: 0.8 }]
    ]
  });
  add({
    id: 'cool-mono', v: 1, name: 'Cool-Tone Mono', category: 'Mono', kind: 'creative',
    description: 'Black and white with a cool, selenium-like tone: blue-black shadows and icy highlights.',
    recipe: [
      ['blackWhite', { filter: 'orange' }],
      ['duotone', { shadowColor: '#0d1b2a', highlightColor: '#e6f0f5', amount: 0.85 }]
    ]
  });
})(globalThis.ChimeraFX);


/* ---- engine/src/luts/20-camera.js ---- */
/*
 * ChimeraFX built-in LUTs — camera log to Rec.709.
 *
 * For stills grabbed from log video: each entry decodes the camera's published log curve
 * and gamut (LS.camlog) and renders Rec.709 display color like the rest of the app
 * (18% grey -> display 0.46). Only formats whose maths the vendor published are here; a
 * format without published maths is left out rather than approximated, and no vendor
 * LUT file is bundled. Format names are trademarks of their owners and are used only to
 * say which footage an entry is for.
 *
 * Frame grabs are assumed to be exported with video levels expanded to full range (what
 * players and editors do by default); LS.camlog's `legalRange` flag handles the curves
 * whose formulas are written in code values. Put a camera LUT first in Subject.
 */
(function (LS) {
  'use strict';
  function camera(id, name, curve, gamut, what) {
    LS.lutLibrary.register({
      id: id, v: 1, name: name, category: 'Camera Log', kind: 'camera',
      description: 'For frame grabs of ' + what + ' footage: converts the log image to Rec.709 display color. Use it first in Subject.',
      camera: { curve: curve, gamut: gamut }
    });
  }
  camera('slog3-sgamut3cine-709', 'S-Log3 / S-Gamut3.Cine to Rec.709', 'slog3', 'sgamut3cine', 'S-Log3 / S-Gamut3.Cine');
  camera('slog3-sgamut3-709', 'S-Log3 / S-Gamut3 to Rec.709', 'slog3', 'sgamut3', 'S-Log3 / S-Gamut3');
  camera('logc3-awg3-709', 'LogC3 (EI 800) / AWG3 to Rec.709', 'logc3', 'awg3', 'LogC3 (EI 800) / ARRI Wide Gamut 3');
  camera('logc4-awg4-709', 'LogC4 / AWG4 to Rec.709', 'logc4', 'awg4', 'LogC4 / ARRI Wide Gamut 4');
  camera('vlog-vgamut-709', 'V-Log / V-Gamut to Rec.709', 'vlog', 'vgamut', 'V-Log / V-Gamut');
  camera('clog3-cinemagamut-709', 'Canon Log 3 / Cinema Gamut to Rec.709', 'clog3', 'cinemagamut', 'Canon Log 3 / Cinema Gamut');
  camera('applelog-709', 'Apple Log to Rec.709', 'applelog', 'rec2020', 'Apple Log (Rec.2020 primaries)');
  camera('bmdfilm5-709', 'Blackmagic Film Gen 5 to Rec.709', 'bmdfilm5', 'bmdwg5', 'Blackmagic Film Gen 5 / Wide Gamut Gen 5');
  camera('dlog-dgamut-709', 'D-Log / D-Gamut to Rec.709', 'dlog', 'dgamut', 'D-Log / D-Gamut');
  camera('flog2-fgamut-709', 'F-Log2 / F-Gamut to Rec.709', 'flog2', 'fgamut', 'F-Log2 / F-Gamut');
})(globalThis.ChimeraFX);


;(function (LS) { if (LS) { LS.VERSION = "0.2.13"; } if (typeof module !== 'undefined' && module && module.exports) module.exports = LS; })(globalThis.ChimeraFX);
