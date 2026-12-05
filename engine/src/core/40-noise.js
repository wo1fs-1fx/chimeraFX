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
