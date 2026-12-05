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
