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
