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
