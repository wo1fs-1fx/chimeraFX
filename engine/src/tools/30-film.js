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
