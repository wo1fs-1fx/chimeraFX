/*
 * ChimeraFX reference looks — test fixture (not shipped; formerly the built-in presets).
 *
 * 48 realistic chains that together use every tool, rendered by
 * tests/reference-looks.test.mjs. The file runs against a spy namespace whose
 * registerPresets() only records the list (the engine has no preset registry).
 *
 * Every look is an original chain that follows the light from the scene to the
 * print (Subject -> Matte -> Lens -> Camera -> Post). Only non-default params
 * are listed (docs/ENGINE.md has the tool catalog); tools run in stage order
 * and, inside a stage, in the order given here.
 */
(function (LS) {
  'use strict';

  // --- chain helpers -----------------------------------------------------------
  function at(stage) { return function (type, params) { return { type: type, stage: stage, params: params || {} }; }; }
  var subject = at('subject'), matte = at('matte'), lens = at('lens'), camera = at('camera'), post = at('post');
  /** Three-way color wheel: HSV hue angle (degrees) and amount 0..1. */
  function wheel(angle, amount) { return { angle: angle, amount: amount }; }
  function point(x, y) { return { x: x, y: y }; }
  var LINE = [[0, 0], [1, 1]];
  /** Curves value from display-space point lists; omitted channels stay straight. */
  function curve(master, r, g, b) { return { master: master || LINE, r: r || LINE, g: g || LINE, b: b || LINE }; }

  // --- built-in LUT for the LUT tool --------------------------------------------
  /** Reference to a built-in LUT (engine/src/luts): looks store only this, never a baked cube. */
  function builtinLut(id, v, title) { return { builtin: id, v: v, title: title }; }

  LS.registerPresets([
    // =========================================================================
    // Blockbuster — glossy, high-budget action grades
    // =========================================================================
    {
      name: 'Summer Blockbuster', category: 'Blockbuster',
      notes: 'Glossy teal & orange: warm skin and creamy highlights against teal shadows, punchy contrast, warm bloom and scope bars.',
      tools: [
        subject('tealOrange', { amount: 0.55, warmHue: 32, coolHue: 200, skinProtect: 0.6, saturation: 0.3 }),
        subject('contrast', { amount: 0.25, pivot: 0.45 }),
        matte('glow', { threshold: 0.75, intensity: 0.4, size: 0.06, tint: '#ffc890' }),
        lens('vignette', { amount: -0.7, size: 0.85, softness: 0.8 }),
        camera('filmStock', { stock: 'cineTeal', strength: 0.5 }),
        camera('grain', { amount: 0.1, size: 1.4 }),
        post('splitTone', { shadowHue: 190, shadowAmount: 0.25, highlightHue: 35, highlightAmount: 0.3, balance: 0.1 }),
        post('filmPrint', { print: 'standard', strength: 0.5 }),
        post('letterbox', { aspect: '2.39' })
      ]
    },
    {
      name: 'Golden Hero', category: 'Blockbuster',
      notes: 'Heroic magic hour: amber highlights over deep blue-teal shadows, a warm glow and blue anamorphic streaks off the brightest lights.',
      tools: [
        subject('warmCool', { temperature: 25 }),
        subject('threeWay', { shadows: wheel(205, 0.4), highlights: wheel(35, 0.4), saturation: 1.15 }),
        matte('glow', { threshold: 0.7, intensity: 0.6, size: 0.08, tint: '#ffb870' }),
        lens('shutterStreak', { threshold: 0.86, length: 0.45, intensity: 0.6, tint: '#6fa8ff' }),
        lens('vignette', { amount: -0.8 }),
        camera('highlightRolloff', { knee: 0.75 }),
        post('contrast', { amount: 0.25 })
      ]
    },
    {
      name: 'Midnight Pursuit', category: 'Blockbuster',
      notes: 'Night-time chase: printed down, sodium-orange highlights over steel-blue shadows, black-mist halos, long anamorphic streaks and scope bars.',
      tools: [
        subject('exposure', { stops: -0.4 }),
        subject('tealOrange', { amount: 0.9, warmHue: 30, coolHue: 210, skinProtect: 0.5, saturation: 0.2 }),
        subject('saturation', { saturation: 0.85 }),
        subject('contrast', { amount: 0.3, pivot: 0.4 }),
        matte('diffusion', { strength: 0.4, size: 0.03, highlights: 0.7, mode: 'black' }),
        lens('shutterStreak', { threshold: 0.8, length: 0.6, intensity: 0.9, tint: '#5aa0ff' }),
        lens('vignette', { amount: -1.1, size: 0.75 }),
        camera('grain', { amount: 0.18, size: 1.6 }),
        post('threeWay', { shadows: wheel(215, 0.3) }),
        post('letterbox', { aspect: '2.39' })
      ]
    },
    {
      name: 'Muzzle Flash', category: 'Blockbuster',
      notes: 'Hot, hard and loud: crushed blacks, fiery orange highlights blooming over a dirty teal base, lens fringing and scope bars.',
      tools: [
        subject('warmCool', { temperature: 30 }),
        subject('tealOrange', { amount: 0.5, warmHue: 30, coolHue: 185, saturation: 0.2 }),
        subject('contrast', { amount: 0.45 }),
        matte('glow', { threshold: 0.7, intensity: 0.8, size: 0.05, tint: '#ff9030' }),
        lens('chromaticAberration', { amount: 0.35 }),
        lens('vignette', { amount: -1.4, size: 0.7 }),
        camera('bleachBypass', { amount: 0.35, contrast: 0.5, desaturation: 0.4 }),
        camera('grain', { amount: 0.3, size: 1.6, color: 0.2 }),
        post('splitTone', { shadowHue: 190, shadowAmount: 0.15, highlightHue: 32, highlightAmount: 0.5 }),
        post('levels', { inBlack: 0.06 }),
        post('letterbox', { aspect: '2.39' })
      ]
    },

    // =========================================================================
    // Combat — gritty military grades for game captures and signatures
    // =========================================================================
    {
      name: 'Desert Ops', category: 'Combat',
      notes: 'Sun-baked sand and dust: warm bleached color, gritty texture and a heavy vignette — the classic desert-war finish.',
      tools: [
        subject('warmCool', { temperature: 45, tint: -4 }),
        subject('saturation', { saturation: 0.75 }),
        subject('clarity', { amount: 0.4, radius: 0.015 }),
        matte('fog', { amount: 0.1, color: '#d6b98c', shadows: 0.5 }),
        matte('photoFilter', { color: '#e0a040', density: 0.15 }),
        lens('vignette', { amount: -1.1, size: 0.75, softness: 0.8 }),
        camera('bleachBypass', { amount: 0.4, contrast: 0.55, desaturation: 0.3 }),
        camera('grain', { amount: 0.25, size: 1.8, color: 0.1 }),
        post('splitTone', { shadowHue: 28, shadowAmount: 0.3, highlightHue: 45, highlightAmount: 0.4 }),
        post('contrast', { amount: 0.2 }),
        post('sharpen', { amount: 0.4 })
      ]
    },
    {
      name: 'Night Vision', category: 'Combat',
      notes: 'Image-intensifier goggles: green phosphor monochrome, blooming lights, a round tube vignette and sensor noise. Bold on purpose.',
      tools: [
        matte('glow', { threshold: 0.6, intensity: 0.6, size: 0.04, tint: '#ffffff' }),
        lens('edgeSoftness', { amount: 0.008, size: 0.55, softness: 0.5, roundness: 1 }),
        lens('vignette', { amount: -3.5, size: 0.64, softness: 0.2, roundness: 1 }),
        camera('blackWhite', { filter: 'red', contrast: 0.2 }),
        camera('grain', { amount: 0.5, size: 1.2, color: 0, response: 'flat' }),
        post('duotone', { shadowColor: '#020c03', highlightColor: '#c8ffb0', useMid: true, midColor: '#2f9a3a', contrast: 0.15 })
      ]
    },
    {
      name: 'Arctic Steel', category: 'Combat',
      notes: 'Frozen front: icy cyan shadows, bleached snow-white light, drained color and crisp, cold air.',
      tools: [
        subject('warmCool', { temperature: -30, tint: -5 }),
        subject('saturation', { saturation: 0.45 }),
        subject('clarity', { amount: 0.35 }),
        matte('fog', { amount: 0.12, color: '#e4eef5', shadows: 0.3 }),
        lens('vignette', { amount: -0.8, color: '#0a1520' }),
        camera('highlightRolloff', { knee: 0.8 }),
        camera('grain', { amount: 0.15 }),
        post('splitTone', { shadowHue: 190, shadowAmount: 0.35, highlightHue: 200, highlightAmount: 0.05 }),
        post('filmPrint', { print: 'cool', strength: 0.6 }),
        post('contrast', { amount: 0.15 })
      ]
    },
    {
      name: 'Gunmetal', category: 'Combat',
      notes: 'Cold metallic grit: silver-retained contrast, steel-blue shadows, almost no color left and hard, sharpened texture.',
      tools: [
        subject('clarity', { amount: 0.55, radius: 0.02 }),
        subject('threeWay', { shadows: wheel(210, 0.35), highlights: wheel(45, 0.1), saturation: 0.7 }),
        lens('vignette', { amount: -1.2, size: 0.7 }),
        camera('bleachBypass', { amount: 0.8, contrast: 0.7, desaturation: 0.6 }),
        camera('grain', { amount: 0.25, size: 1.6 }),
        post('contrast', { amount: 0.15 }),
        post('sharpen', { amount: 0.6, radius: 0.8 })
      ]
    },
    {
      name: 'Smoke & Ash', category: 'Combat',
      notes: 'Haze over the front line: drifting grey-brown smoke, lifted shadows, ember-warm highlights and soft, gritty air.',
      tools: [
        subject('saturation', { saturation: 0.35 }),
        matte('fog', { amount: 0.35, color: '#8a8278', shadows: 0.45 }),
        matte('diffusion', { strength: 0.3, size: 0.04, mode: 'soft' }),
        lens('vignette', { amount: -1.2, color: '#1a1410' }),
        camera('grain', { amount: 0.3, size: 2.2 }),
        post('splitTone', { shadowHue: 210, shadowAmount: 0.12, highlightHue: 30, highlightAmount: 0.35 }),
        post('contrast', { amount: 0.3, pivot: 0.5 })
      ]
    },
    {
      name: 'Olive Drab', category: 'Combat',
      notes: 'Field-uniform palette: greens and blues pulled toward olive and khaki, warm muddy shadows and a matte finish.',
      tools: [
        subject('hslRange', { hue: 110, range: 70, softness: 40, hueShift: -25, saturation: 0.6, lightness: -0.1 }),
        subject('hslRange', { hue: 215, range: 70, softness: 40, hueShift: -25, saturation: 0.35 }),
        subject('warmCool', { temperature: 20, tint: -15 }),
        lens('vignette', { amount: -0.9 }),
        camera('filmStock', { stock: 'neutral', strength: 0.6 }),
        camera('grain', { amount: 0.25 }),
        post('splitTone', { shadowHue: 75, shadowAmount: 0.25, highlightHue: 50, highlightAmount: 0.2 }),
        post('fade', { lift: 0.06, liftColor: '#6b6a4a' }),
        post('contrast', { amount: 0.15 })
      ]
    },

    // =========================================================================
    // Film Stocks — camera negatives, reversal film and prints
    // =========================================================================
    {
      name: 'Tungsten Night', category: 'Film Stocks',
      notes: 'Tungsten-balanced high-speed stock: a blue daylight cast, lifted blue-black shadows, red halation around lights and visible grain.',
      tools: [
        camera('filmStock', { stock: 'tungsten500', exposure: -0.3 }),
        camera('halation', { threshold: 0.75, size: 0.012, intensity: 1.2 }),
        camera('grain', { amount: 0.3, size: 2.0, color: 0.25 }),
        post('splitTone', { shadowHue: 205, shadowAmount: 0.3, highlightHue: 35, highlightAmount: 0.15 }),
        post('filmPrint', { print: 'standard', strength: 0.6 }),
        post('fade', { lift: 0.03, liftColor: '#405a80' })
      ]
    },
    {
      name: 'Reversal Chrome', category: 'Film Stocks',
      notes: 'Slide film on the light table: dense blacks, punchy saturation, tight latitude and a slightly cool cast.',
      tools: [
        lens('vignette', { amount: -0.6 }),
        camera('filmStock', { stock: 'slide100' }),
        camera('grain', { amount: 0.1, size: 1.0 })
      ]
    },
    {
      name: 'Push Processed', category: 'Film Stocks',
      notes: 'Underexposed and pushed in the lab: harsh contrast, dense shadows and big, gritty grain.',
      tools: [
        camera('filmStock', { stock: 'neutral', exposure: -0.5 }),
        camera('contrast', { amount: 0.35 }),
        camera('grain', { amount: 0.38, size: 2.4, color: 0.15 }),
        post('filmPrint', { print: 'highContrast', strength: 0.6 })
      ]
    },
    {
      name: 'Dense Print LUT', category: 'Film Stocks',
      notes: 'Rich, dense print color from the built-in Dense Print LUT in the LUT tool — pick another built-in or load your own .cube there to make it yours.',
      tools: [
        camera('grain', { amount: 0.12, size: 1.2 }),
        post('lut', { lut: builtinLut('dense-print', 1, 'Dense Print') })
      ]
    },

    // =========================================================================
    // Noir & Mono
    // =========================================================================
    {
      name: 'Hard Noir', category: 'Noir & Mono',
      notes: 'Hard-boiled black & white: orange-filtered dark skies, crushed blacks, hot highlights and a heavy iris vignette.',
      tools: [
        matte('glow', { threshold: 0.85, intensity: 0.25, tint: '#ffffff' }),
        lens('vignette', { amount: -1.5, size: 0.7, softness: 0.8 }),
        camera('blackWhite', { filter: 'orange', contrast: 0.35 }),
        camera('grain', { amount: 0.25, size: 1.5, color: 0 }),
        post('curves', { curve: curve([[0, 0], [0.15, 0.05], [0.5, 0.5], [0.85, 0.93], [1, 1]]) })
      ]
    },
    {
      name: 'Silver Gelatin', category: 'Noir & Mono',
      notes: 'A fine darkroom print: yellow-filtered panchromatic tones, a long smooth grey scale and a faint warm paper tone.',
      tools: [
        camera('blackWhite', { filter: 'yellow', contrast: 0.15 }),
        camera('grain', { amount: 0.15, size: 1.0, color: 0 }),
        post('splitTone', { shadowHue: 30, shadowAmount: 0.08, highlightHue: 45, highlightAmount: 0.1 }),
        post('highlightRolloff', { knee: 0.8 })
      ]
    },
    {
      name: 'Sepia Archive', category: 'Noir & Mono',
      notes: 'An old albumen print: warm brown sepia, slightly faded blacks, soft edges and a darkened rim.',
      tools: [
        lens('edgeSoftness', { amount: 0.006, size: 0.75, softness: 0.6 }),
        lens('vignette', { amount: -1.1, color: '#2a1a0e' }),
        camera('blackWhite', { filter: 'neutral', contrast: 0.25 }),
        camera('grain', { amount: 0.2 }),
        post('duotone', { shadowColor: '#24160c', highlightColor: '#f4e4c4', useMid: true, midColor: '#8c6440' }),
        post('fade', { lift: 0.04, crush: 0.04 })
      ]
    },
    {
      name: 'Cyanotype', category: 'Noir & Mono',
      notes: 'Sun-print blueprint: Prussian-blue shadows washing out to paper-white highlights.',
      tools: [
        lens('vignette', { amount: -0.5 }),
        camera('blackWhite', { filter: 'neutral' }),
        camera('grain', { amount: 0.12 }),
        post('duotone', { shadowColor: '#0b2a4a', highlightColor: '#e8f0f2', useMid: true, midColor: '#2f6a9a', contrast: 0.15 }),
        post('fade', { lift: 0.04 })
      ]
    },
    {
      name: 'Infrared Bloom', category: 'Noir & Mono',
      notes: 'Black & white infrared: near-black skies, glowing foliage, skin and clouds, wrapped in a soft halation bloom.',
      tools: [
        matte('diffusion', { strength: 0.35, size: 0.04, highlights: 0.6 }),
        matte('glow', { threshold: 0.75, intensity: 0.3, tint: '#ffffff' }),
        camera('blackWhite', { filter: 'custom', red: 0.45, green: 1.1, blue: -0.55, contrast: 0.1 }),
        camera('grain', { amount: 0.2, color: 0 })
      ]
    },

    // =========================================================================
    // Vintage
    // =========================================================================
    {
      name: 'Shoebox Prints', category: 'Vintage',
      notes: 'Drugstore prints found decades later: dyes faded toward magenta and amber, milky blacks and soft contrast.',
      tools: [
        lens('vignette', { amount: -0.6 }),
        camera('filmStock', { stock: 'vintage70s', strength: 0.8 }),
        camera('grain', { amount: 0.2 }),
        post('curves', { curve: curve(null, [[0, 0.07], [0.5, 0.57], [1, 0.98]], [[0, 0.04], [0.5, 0.47], [1, 0.93]], [[0, 0.08], [0.5, 0.43], [1, 0.84]]) }),
        post('fade', { lift: 0.05 }),
        post('saturation', { saturation: 0.75 })
      ]
    },
    {
      name: 'Sun-Leaked Roll', category: 'Vintage',
      notes: 'The end of a roll in a leaky camera: ’70s warmth, orange light spilling in from a corner, halation and creamy grain.',
      tools: [
        lens('edgeSoftness', { amount: 0.008 }),
        lens('vignette', { amount: -0.7 }),
        camera('filmStock', { stock: 'vintage70s' }),
        camera('lightLeak', { color: '#ffc04a', color2: '#ff3a0a', angle: -55, size: 0.75, intensity: 0.75 }),
        camera('halation', { intensity: 0.6 }),
        camera('grain', { amount: 0.25 })
      ]
    },
    {
      name: 'Two-Strip Revival', category: 'Vintage',
      notes: 'Early two-color film: coral reds and skin against teal-cyan skies and foliage — no true blues anywhere.',
      tools: [
        matte('diffusion', { strength: 0.2, mode: 'soft' }),
        lens('vignette', { amount: -0.8 }),
        camera('twoStrip', { balance: 0.2 }),
        camera('grain', { amount: 0.2, size: 1.8 }),
        post('filmPrint', { print: 'warm', strength: 0.5 }),
        post('fade', { lift: 0.04, liftColor: '#806a5a' })
      ]
    },
    {
      name: 'Instant Snapshot', category: 'Vintage',
      notes: 'Instant-camera print: soft focus, cyan-green shadows, warm creamy highlights and dark corners.',
      tools: [
        subject('exposure', { stops: 0.2 }),
        lens('edgeSoftness', { amount: 0.01 }),
        lens('vignette', { amount: -1.0, size: 0.7, softness: 1.0, roundness: 0.3 }),
        camera('grain', { amount: 0.15 }),
        post('threeWay', { shadows: wheel(165, 0.45), highlights: wheel(45, 0.35), shadowsLevel: 0.25, saturation: 0.85 }),
        post('curves', { curve: curve([[0, 0], [0.25, 0.22], [0.75, 0.8], [1, 1]]) })
      ]
    },

    // =========================================================================
    // Music Video — bold, glowy, cross-processed
    // =========================================================================
    {
      name: 'Chemical Swap', category: 'Music Video',
      notes: 'Slide film developed as a negative: acid yellow-green highlights, cyan-blue shadows, blown contrast and saturation.',
      tools: [
        lens('vignette', { amount: -0.8 }),
        camera('filmStock', { stock: 'crossProcess' }),
        camera('grain', { amount: 0.15 })
      ]
    },
    {
      name: 'Stage Haze', category: 'Music Video',
      notes: 'Concert lights through a smoke machine: violet haze, magenta bloom and six-point star bursts.',
      tools: [
        matte('fog', { amount: 0.25, color: '#7a4ad0', shadows: 0.8 }),
        matte('starFilter', { threshold: 0.95, points: '6', length: 0.1, intensity: 0.8 }),
        matte('glow', { threshold: 0.7, intensity: 0.9, size: 0.08, tint: '#ff80d0' }),
        lens('vignette', { amount: -1.0 }),
        post('splitTone', { shadowHue: 260, shadowAmount: 0.6, highlightHue: 320, highlightAmount: 0.4 }),
        post('contrast', { amount: 0.25 })
      ]
    },
    {
      name: 'Poster Pop', category: 'Music Video',
      notes: 'Graphic gradient map in indigo, hot pink and pale gold — a bold album-cover finish.',
      tools: [
        subject('clarity', { amount: 0.3 }),
        lens('vignette', { amount: -0.5 }),
        camera('grain', { amount: 0.1, response: 'flat' }),
        post('duotone', { shadowColor: '#14105a', highlightColor: '#ffe4a0', useMid: true, midColor: '#e0307a', contrast: 0.2 })
      ]
    },
    {
      name: 'Glitter Glam', category: 'Music Video',
      notes: 'High-glam glow: luminous skin, pink-gold highlights, sparkling eight-point stars and a satin black mist.',
      tools: [
        subject('exposure', { stops: 0.15 }),
        subject('skinSmooth', { amount: 0.4 }),
        subject('saturation', { vibrance: 0.3 }),
        matte('diffusion', { strength: 0.5, size: 0.04, mode: 'black' }),
        matte('glow', { threshold: 0.8, intensity: 0.4, size: 0.06, tint: '#ffc8e0' }),
        matte('starFilter', { points: '8', threshold: 0.96, length: 0.1, intensity: 0.8, tint: '#ffe0f0' }),
        lens('vignette', { amount: -0.6 }),
        post('splitTone', { shadowHue: 300, shadowAmount: 0.3, highlightHue: 25, highlightAmount: 0.45 })
      ]
    },

    // =========================================================================
    // Horror & Thriller
    // =========================================================================
    {
      name: 'Fluorescent Dread', category: 'Horror & Thriller',
      notes: 'Buzzing tube lights in a basement: sickly green cast, crushed shadows, drained skin and a closing vignette.',
      tools: [
        subject('warmCool', { temperature: 10, tint: -45 }),
        subject('saturation', { saturation: 0.65 }),
        lens('vignette', { amount: -1.5, size: 0.65 }),
        camera('bleachBypass', { amount: 0.4 }),
        camera('grain', { amount: 0.3 }),
        post('curves', { curve: curve([[0, 0], [0.2, 0.12], [0.6, 0.6], [1, 1]], null, [[0, 0], [0.5, 0.53], [1, 1]]) })
      ]
    },
    {
      name: 'Fake Moonlight', category: 'Horror & Thriller',
      notes: 'The day-for-night trick: shot in the sun, printed down into cold moonlit blue with muted color and a darkened sky.',
      tools: [
        subject('exposure', { stops: -1.5 }),
        subject('warmCool', { temperature: -60 }),
        subject('saturation', { saturation: 0.5 }),
        matte('gradient', { mode: 'nd', stops: -1.2, softness: 1.0 }),
        lens('vignette', { amount: -1.0 }),
        camera('grain', { amount: 0.25 }),
        post('threeWay', { shadows: wheel(220, 0.3) })
      ]
    },
    {
      name: 'Crimson Dread', category: 'Horror & Thriller',
      notes: 'A blood-red key light: everything mapped to black, deep crimson and pale flesh highlights, with a heavy iris. Bold on purpose.',
      tools: [
        matte('glow', { threshold: 0.7, intensity: 0.5, tint: '#ff2020' }),
        lens('vignette', { amount: -1.6, size: 0.7 }),
        camera('grain', { amount: 0.3 }),
        post('contrast', { amount: 0.25 }),
        post('duotone', { shadowColor: '#0a0000', highlightColor: '#ffc2a8', useMid: true, midColor: '#7a0c0c', amount: 0.85 })
      ]
    },
    {
      name: 'Found Footage', category: 'Horror & Thriller',
      notes: 'A cheap camcorder recovered from the woods: drained greenish color, harsh sharpening, noisy image, soft fringed corners.',
      tools: [
        subject('saturation', { saturation: 0.55 }),
        subject('warmCool', { temperature: -8, tint: -28 }),
        lens('lensDistortion', { amount: 0.3 }),
        lens('edgeSoftness', { amount: 0.01 }),
        lens('chromaticAberration', { amount: 0.55 }),
        camera('grain', { amount: 0.45, size: 1.0, response: 'flat', color: 0.5 }),
        post('fade', { lift: 0.05 }),
        post('sharpen', { amount: 1.2, radius: 1.5 })
      ]
    },

    // =========================================================================
    // Sci-Fi
    // =========================================================================
    {
      name: 'Neon Alley', category: 'Sci-Fi',
      notes: 'Rain-slick future city: cyan shadows, magenta highlights, inky blacks, black-mist glow and anamorphic streaks. Bold on purpose.',
      tools: [
        subject('contrast', { amount: 0.35 }),
        matte('diffusion', { strength: 0.4, mode: 'black' }),
        matte('glow', { threshold: 0.7, intensity: 0.45, tint: '#ff4fd8' }),
        lens('shutterStreak', { threshold: 0.8, length: 0.5, intensity: 0.8, tint: '#59c8ff' }),
        lens('vignette', { amount: -1.2 }),
        camera('grain', { amount: 0.15 }),
        post('splitTone', { shadowHue: 185, shadowAmount: 0.7, highlightHue: 310, highlightAmount: 0.6, balance: -0.1 })
      ]
    },
    {
      name: 'Clean Room', category: 'Sci-Fi',
      notes: 'Sterile lab future: cool white light, a near-colorless cyan wash, bright low-contrast air and crisp detail.',
      tools: [
        subject('exposure', { stops: 0.3 }),
        subject('warmCool', { temperature: -35 }),
        subject('saturation', { saturation: 0.45 }),
        matte('glow', { threshold: 0.8, intensity: 0.3, tint: '#e0f4ff' }),
        post('tint', { color: '#7fe0e0', amount: 0.12 }),
        post('levels', { outBlack: 0.06, gamma: 1.1 }),
        post('sharpen', { amount: 0.4 })
      ]
    },
    {
      name: 'Ochre Colony', category: 'Sci-Fi',
      notes: 'Terraformed desert world: blues and greens folded into rust and ochre under dusty air and a hot alien sky.',
      tools: [
        subject('contrast', { amount: 0.25 }),
        matte('fog', { amount: 0.18, color: '#c49064' }),
        lens('vignette', { amount: -1.0, color: '#2a0e04' }),
        camera('grain', { amount: 0.2 }),
        post('tint', { color: '#c25a1c', amount: 0.55 })
      ]
    },
    {
      name: 'Terminal Green', category: 'Sci-Fi',
      notes: 'The world as code: a green cast through shadows and midtones, hard contrast, a slight lens fringe and a crisp digital edge.',
      tools: [
        subject('saturation', { saturation: 0.5 }),
        subject('threeWay', { shadows: wheel(140, 0.45), midtones: wheel(125, 0.4), highlights: wheel(95, 0.25), saturation: 0.8 }),
        subject('contrast', { amount: 0.4 }),
        matte('glow', { threshold: 0.75, intensity: 0.3, tint: '#7dff9a' }),
        lens('chromaticAberration', { amount: 0.25 }),
        post('sharpen', { amount: 0.5 })
      ]
    },

    // =========================================================================
    // Dreamy & Soft
    // =========================================================================
    {
      name: 'Pastel Morning', category: 'Dreamy & Soft',
      notes: 'Airy and light: milky lifted blacks, pastel pink and mint, soft mist and gentle contrast.',
      tools: [
        subject('exposure', { stops: 0.25 }),
        subject('saturation', { saturation: 0.75, vibrance: 0.2 }),
        matte('diffusion', { strength: 0.35, size: 0.05, highlights: 0.3 }),
        post('contrast', { amount: -0.15 }),
        post('splitTone', { shadowHue: 165, shadowAmount: 0.3, highlightHue: 345, highlightAmount: 0.3 }),
        post('fade', { lift: 0.1, liftColor: '#a08aa0', crush: 0.03 })
      ]
    },
    {
      name: 'Golden Haze', category: 'Dreamy & Soft',
      notes: 'Late-summer backlight: warm amber haze, glowing highlights and soft light pouring in from the top corner.',
      tools: [
        subject('warmCool', { temperature: 35 }),
        subject('saturation', { saturation: 0.9 }),
        matte('gradient', { mode: 'screen', color: '#ffa050', amount: 0.35, angle: -35, softness: 1.4 }),
        matte('diffusion', { strength: 0.45, size: 0.07, highlights: 0.4, tint: '#ffd8a0' }),
        matte('glow', { threshold: 0.65, intensity: 0.4, tint: '#ffc070' }),
        post('splitTone', { shadowHue: 25, shadowAmount: 0.25, highlightHue: 42, highlightAmount: 0.4 }),
        post('contrast', { amount: -0.1 })
      ]
    },
    {
      name: 'Silk Mist', category: 'Dreamy & Soft',
      notes: 'Classic soft-focus diffusion: highlights blossom into wide halos, skin turns to silk and the frame edges glow white.',
      tools: [
        subject('skinSmooth', { amount: 0.35 }),
        matte('diffusion', { strength: 0.7, size: 0.08, highlights: 0.35 }),
        lens('vignette', { amount: 0.25, size: 0.85, softness: 0.9, color: '#fff4ea' }),
        post('contrast', { amount: -0.05 })
      ]
    },
    {
      name: 'Toy Town', category: 'Dreamy & Soft',
      notes: 'Tilt-shift miniature: a thin band of focus, blurred foreground and sky, toy-bright color and crisp contrast.',
      tools: [
        subject('exposure', { stops: 0.15 }),
        subject('saturation', { saturation: 1.25, vibrance: 0.2 }),
        subject('contrast', { amount: 0.2 }),
        lens('swingTilt', { center: point(0.5, 0.6), focus: 0.08, falloff: 0.3, blur: 0.02 }),
        camera('filmStock', { stock: 'daylight50', strength: 0.6 })
      ]
    },

    // =========================================================================
    // Portrait
    // =========================================================================
    {
      name: 'Beauty Dish', category: 'Portrait',
      notes: 'Polished beauty light: smoothed skin, extra light on the face, a satin black-mist glow and clean, soft whites.',
      tools: [
        subject('skinSmooth', { amount: 0.5 }),
        subject('spotExposure', { center: point(0.5, 0.42), radius: 0.35, softness: 0.6, stops: 0.35 }),
        subject('saturation', { vibrance: 0.15 }),
        matte('diffusion', { strength: 0.3, size: 0.025, mode: 'black' }),
        lens('vignette', { amount: -0.5 }),
        post('splitTone', { shadowHue: 220, shadowAmount: 0.08, highlightHue: 30, highlightAmount: 0.12 }),
        post('highlightRolloff', { knee: 0.85 })
      ]
    },
    {
      name: 'Honey Portrait', category: 'Portrait',
      notes: 'Warm portrait film: honeyed skin, gently smoothed texture, soft contrast, creamy highlights and fine grain.',
      tools: [
        subject('warmCool', { temperature: 12, tint: 3 }),
        subject('skinSmooth', { amount: 0.25 }),
        matte('diffusion', { strength: 0.2, mode: 'soft' }),
        lens('vignette', { amount: -0.4 }),
        camera('filmStock', { stock: 'portrait400' }),
        camera('grain', { amount: 0.12, size: 1.2 }),
        post('splitTone', { shadowHue: 25, shadowAmount: 0.1, highlightHue: 40, highlightAmount: 0.25 }),
        post('filmPrint', { print: 'warm', strength: 0.7 }),
        post('fade', { lift: 0.04, liftColor: '#8a6a50' })
      ]
    },
    {
      name: 'Editorial Matte', category: 'Portrait',
      notes: 'Magazine-cover matte: flattened blacks, muted cool backgrounds, protected skin and crisp mid-detail.',
      tools: [
        subject('tealOrange', { amount: 0.5, skinProtect: 0.9, saturation: 0.1 }),
        subject('saturation', { saturation: 0.7 }),
        subject('clarity', { amount: 0.25 }),
        post('contrast', { amount: 0.15 }),
        post('fade', { lift: 0.1, liftColor: '#5a6a78', crush: 0.04 })
      ]
    },
    {
      name: 'Low Key Mood', category: 'Portrait',
      notes: 'Dramatic low key: a pool of warm light on the subject, deep cool surroundings and rich shadows.',
      tools: [
        subject('spotExposure', { center: point(0.5, 0.45), radius: 0.3, softness: 0.7, stops: -1.3, outside: true }),
        subject('threeWay', { shadows: wheel(215, 0.35), highlights: wheel(35, 0.3), saturation: 0.9 }),
        subject('contrast', { amount: 0.3, pivot: 0.4 }),
        camera('grain', { amount: 0.15 }),
        post('highlightRolloff', { knee: 0.8 })
      ]
    },

    // =========================================================================
    // Utility — subtle building blocks and fixes
    // =========================================================================
    {
      name: 'Clean Contrast', category: 'Utility',
      notes: 'A gentle all-round lift: a little contrast and vibrance, local clarity and a final sharpen. Nothing else.',
      tools: [
        subject('contrast', { amount: 0.18 }),
        subject('saturation', { vibrance: 0.2 }),
        subject('clarity', { amount: 0.15 }),
        post('sharpen', { amount: 0.35 })
      ]
    },
    {
      name: 'Warm Up', category: 'Utility',
      notes: 'Warms the light a touch with an amber filter on the lens; neutral tones keep their brightness.',
      tools: [matte('photoFilter', { color: '#ec8a00', density: 0.2 })]
    },
    {
      name: 'Cool Down', category: 'Utility',
      notes: 'Cools the light a touch with a pale blue filter on the lens; neutral tones keep their brightness.',
      tools: [matte('photoFilter', { color: '#2f7dff', density: 0.2 })]
    },
    {
      name: 'Lifted Matte', category: 'Utility',
      notes: 'Matte-finish blacks and softened whites for a modern editorial feel; color untouched.',
      tools: [post('fade', { lift: 0.08, crush: 0.03 })]
    },
    {
      name: 'Letterbox 2.39', category: 'Utility',
      notes: 'Scope bars only: crops the frame to 2.39:1 with black bars, nothing else.',
      tools: [post('letterbox', { aspect: '2.39' })]
    }
  ]);
})(globalThis.ChimeraFX);
