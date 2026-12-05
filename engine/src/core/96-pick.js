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
