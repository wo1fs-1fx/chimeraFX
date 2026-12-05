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
