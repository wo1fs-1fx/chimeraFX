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
