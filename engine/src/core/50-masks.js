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
