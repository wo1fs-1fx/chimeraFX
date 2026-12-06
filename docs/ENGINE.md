# ChimeraFX engine — architecture and tool authoring spec

ChimeraFX is a cinematic "look builder": you stack tools in a chain that follows light
from the scene to the print — **Subject → Matte → Lens → Camera → Post** — save the
looks you like, and apply the result to a Photoshop layer. A look can stack several such
chains as **passes** (each with its own opacity and blend mode, like Photoshop layers),
and its **Top** group takes any tool and applies it last, on the finished look, at full
strength (see "Look model" and "Passes and Top" below). This document is the contract for
everyone writing engine code, tools or UI.

## Source layout

```
engine/src/core/*.js      namespace, color math, image I/O, blur, noise, masks,
                          curves, 3D LUTs, registry, pipeline, look model
engine/src/tools/*.js     tool definitions (one file per tool group; 70-extras.js holds two-strip,
                          halation and light leak)
engine/src/luts/*.js      built-in LUTs (recipes registered with LS.lutLibrary)
dist/chimerafx-engine.js  built bundle (node scripts/build.mjs) — never edit
```

Every source file is a **classic script** (no `import`/`export`, no `require`)
wrapped in an IIFE that receives the shared namespace:

```js
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;          // pull in helpers you need
  LS.registerTool({ ... });
})(globalThis.ChimeraFX);
```

The bundle must run unchanged in browsers, the Photoshop UXP runtime (V8, no DOM
assumptions in the engine!), a UXP WebView and Node. So in engine code:
- ES2017-level syntax is fine (`const/let`, arrow functions, classes). Avoid
  syntax newer than ES2020 (no `??=`, no top-level await, no private `#fields`).
- No DOM, no `window`, no `document`, no `require`, no timers except through the
  pipeline helpers. Only `Math`, typed arrays, `JSON`, `Map`.
- Never use `Math.random()` in rendering code — use `LS.noise` (deterministic,
  seeded with `ctx.seed`).

## Pixel conventions

- `LS.Image` = `{ width, height, rgb: Float32Array(w*h*3), alpha: Float32Array|null }`.
- `rgb` holds **linear-light** RGB with sRGB/Rec.709 primaries, interleaved.
  Values are ≥ 0 and may exceed 1 (highlight headroom up to ~16).
- `alpha` is straight (non-premultiplied); most tools leave it alone.
- "Display" values = sRGB-encoded (`LS.color.toDisplay(x)` / `LS.color.toLinear(v)`).
  Ops that are naturally defined on encoded values (curves, levels, contrast,
  duotone mapping) convert to display space inside the tool.
- Hue parameters exposed to users are **HSV hue degrees** (0 red, 60 yellow,
  120 green, 180 cyan, 240 blue, 300 magenta) everywhere, so the UI can draw one
  kind of hue slider. Convert internally if you work in OKLCh.
- Colors exposed to users are `'#rrggbb'` hex strings in display space.

## Resolution independence (critical)

The builder previews on a proxy (~1000–1600 px) and Photoshop renders the full
image (up to 50+ MP) with the *same* look. Every spatial size must therefore be a
fraction of the image, never raw pixels:

- `ctx.unit` = half the image diagonal in pixels. A blur "size" of `0.03` means
  `sigma = 0.03 * ctx.unit` pixels.
- Positions use normalized coordinates `u = (x + 0.5) / width`, `v = (y + 0.5) / height`.
- `ctx.scale` = `width / sourceWidth` (< 1 on the preview). Use it only for things
  that are inherently per-source-pixel (sharpening radius, grain cell size) and
  make sure the preview looks like a downscaled version of the final.
- Large blurs: use `LS.blur.blur(...)` / `LS.blur.blurImage(...)`, which
  downsample automatically so cost and appearance stay consistent.
- Grain/noise: anchor to normalized coordinates (`LS.noise.grainField`).

## Tool definition

```js
LS.registerTool({
  type: 'exposure',              // unique, lowerCamelCase (stored in look files — never rename)
  name: 'Exposure',              // UI label
  group: 'Light & Tone',         // tool library group: 'Light & Tone' | 'Color' | 'Film' | 'Optics' | 'Lens' | 'Texture' | 'Finishing'
  stages: ['subject', 'camera', 'post'],   // HOME stages (never 'top': Top takes every tool anyway)
  defaultStage: 'subject',                 // one of stages; a tool never defaults to Top
  description: 'Brightens or darkens the image in photographic stops.',
  icon: 'sun',                   // optional icon key, see "Icons" below
  params: [
    { key: 'stops', label: 'Exposure', type: 'number', min: -5, max: 5, step: 0.01, default: 0, unit: 'stops' },
  ],
  isIdentity: (p) => p.stops === 0,              // optional: lets the pipeline skip no-ops
  summary: (p) => (p.stops > 0 ? '+' : '') + p.stops.toFixed(2) + ' stops',   // optional chip text
  // upgrade: (raw) => raw,                      // optional: see "Changing a tool's params" below
  // EXACTLY ONE of the two:
  color: (p, ctx) => { const k = Math.pow(2, p.stops); return (c) => { c[0] *= k; c[1] *= k; c[2] *= k; }; },
  // spatial: (img, p, ctx) => { ...mutate img.rgb (and img.alpha) in place... },
});
```

### `color(params, ctx) -> fn(c)`
- Pure per-pixel function of the input color only (no position, no neighbours).
  `c` is a 3-element array of **linear** RGB; mutate it in place.
- Called once per LUT grid point (~70k–275k times), never per image pixel, so it
  may use `Math.pow`, OKLab conversions etc. freely. Do the parameter-dependent
  setup in the outer function, not in `fn`.
- Must not produce NaN for any input in [0, 16]. Clamp negatives where a formula
  needs it (`LS.color.toDisplay` already maps ≤0 to 0).
- Must not depend on `ctx.width/height/scale` (preview and final must match).

### `spatial(img, params, ctx)`
- For anything position- or neighbourhood-dependent. Mutates `img` in place; you
  may replace `img.rgb` with a new `Float32Array` of the same length.
- `ctx` provides: `width, height, aspect, unit, scale, sourceWidth, sourceHeight,
  quality ('preview'|'final'), seed (stable per tool instance), stage, hdr`.
  `stage` may be `'top'` (any tool can sit in Top); tools must not behave differently there.
- Keep memory reasonable: at most ~2 extra full-size buffers; use pyramids for
  large blurs.
- Position-dependent color edits (vignette, gradients, spot exposure) are spatial
  tools that evaluate a mask from `LS.masks` per pixel.

### Param specs

| type | value | extra fields |
|---|---|---|
| `number` | number | `min, max, step, default, unit` (`'stops' '%' '°' 'x'` …). Use `display: 'percent'` to show 0..1 as 0..100%. |
| `bool` | boolean | `default` |
| `choice` | string | `options: [{ value, label }]`, `default` |
| `color` | `'#rrggbb'` | `default` |
| `wheel` | `{ angle (HSV hue deg), amount 0..1 }` | `default` |
| `curve` | `{ master, r, g, b }` each a list of `[x, y]` (display 0..1) | `default` |
| `point` | `{ x, y }` normalized image coords | `default` (UI lets users drag it on the viewer) |
| `lut` | `null`, a packed cube from `LS.lut.packCube()`, or a built-in reference `{ builtin, v, title }` (see "Built-in LUT library") | |
| `text` | string | |

Optional on any param: `label`, `hint` (tooltip), `advanced: true` (collapsed in
UI), `showIf: { key, equals | notEquals | in }`. A `number` param may also give
`gradient: ['#hex', …]`: the slider's track, the colors spread evenly from `min`
to `max` (UI only; Chromatic Aberration's Red, Green and Blue use it).

#### Changing a tool's params

Look files keep a tool's params by key, so a key is never renamed or given a new
meaning in place. To replace keys, give the tool `upgrade(raw) -> raw`: it gets the
params exactly as a look file had them, before `LS.params.normalize` (which every
look goes through on the way in), and returns them with the old keys turned into the
new ones, values that render the same way. It must return its input unchanged when
there is nothing to upgrade (for example when the new keys are already there). Chromatic
Aberration's `balance`, replaced in 0.2.8 by `red`, `green` and `blue`, is the
example: `red = 0.5 · (1 − balance)`, `green = 0`, `blue = −0.5 · (1 + balance)`.
EffectCraft projects also save a tool effect's controls by param key (a wheel as `<key>_hue`
and `<key>_amount`): there the old key must stay a control, and a key added later can arrive
as 0. See "Identifiers" in docs/EFFECTCRAFT.md.

#### Pick hints (colour pickers and eyedroppers)

Pickers are driven by the specs, so a new tool gets them without UI code. **Every
`color` param is pickable by default**: a picked colour becomes its hex. Other params
opt in with a passive `pick` hint: plain data, ignored by rendering, read by `LS.pick`
(`engine/src/core/96-pick.js`) and the Studio.

| hint | on | a picked colour sets |
|---|---|---|
| `pick: { as: 'hue' }` | number (HSV°) | the param to the colour's HSV hue, clamped into `[min, max]` (to the circularly nearer end). Greys (HSV saturation < 0.05) give nothing. |
| `+ amount: '<key>'` | | also that number param: the HSV saturation rounded to 0.01 (Lightroom-style) |
| `+ spread: '<key>'` | | on a drag (several samples), the hue becomes their circular mean and that param `round(2·spread + 6)`; samples weigh by HSL Range's chroma gate |
| `pick: { as: 'hueOffset', base: '<key>' }` | number | the param to the picked hue minus `params[base]` (−180..180) |
| `pick: { neutralize: true }` | wheel | the wheel, so that the picked colour comes out neutral |
| `from: 'input'` | any hint | sample the colour *arriving at the tool* (`Session.renderBefore`) instead of the default `'shown'` (the viewer image). Neutralize always uses `'input'`. |
| `pick: false` | color | opts a colour param out |

A tool may also declare `neutralize: ['keyA', 'keyB']` (1–3 number params, color tools
only): a picked colour is made neutral by solving them together. Every `wheel` also
takes a colour directly: the puck lands where the Studio's wheel draws that colour.
In use: splitTone `shadowHue`/`highlightHue` (`as: 'hue'` + `amount`), tealOrange
`warmHue`/`coolHue` (`as: 'hue'`), hslRange `hue` (`as: 'hue', from: 'input', spread:
'range'`) and `hueShift` (`as: 'hueOffset', base: 'hue'`), threeWay
`shadows`/`midtones`/`highlights` (`neutralize: true`), warmCool `neutralize:
['temperature', 'tint']` (white balance). `LS.pick.checkHints(def)` lists mistakes
(tests/pick.test.mjs runs it on every tool).

`LS.pick` API (pure, deterministic, Node-testable). A *sample* is `'#rrggbb'`, a
display triplet `[r, g, b]` (0..1) or a renderer sample `{ display, linear, hex }`;
a list of samples is a drag.
- `targetsOf(def)` → `[{ id, kind, key, keys, label, from, range?, amount?, spread?, base? }]`,
  `kind` ∈ `neutralize` (key = wheel, or null for the tool-level list) · `color` · `hue` ·
  `hueOffset` · `wheel`; `keys` = the params a pick writes; the primary target first.
- `resolvePick(def, target, sample, params)` → `{ patch, note, clamped?, partial?, residual? }`,
  or `null` when there is nothing to apply (a hue pick on a grey). `target` = a
  `targetsOf` entry, its id (`'shadows:wheel'`), a param spec or key, or omitted
  (primary). Apply `patch` as one undoable edit; show `note` (clamped / partly
  neutralized) when it is not null.
- `neutralize(toolType, params, target, rgbLinear)` → patch | null and
  `solveNeutral(…)` → `{ patch, before, after, partial, evals }`: `target` =
  `{ keys: [...] }` or `{ wheel: key }` (default: the tool's `neutralize`); `rgbLinear`
  = the LINEAR colour arriving at the tool. Minimizes the OKLab chroma of the tool's
  own `color()` output: a grid, a pattern search, then the params' step lattice
  (wheels: 0.1°, 0.001). About 1 ms; params that are already right, or cannot change
  the colour, stay as they are; `partial` when the range is not enough.
- `hueOf(s)` (null below 5% saturation), `hueAmountOf(s)` → `{ hue, amount }`,
  `hueStats(samples, weights?)` → `{ center, spread, r, weight, n }`,
  `rangeFromSpread(spread, min, max)`, `wheelFromColor(s, keepAngle?)` → `{ angle, amount }`
  and its inverse `wheelColor(v)` (`LS.pick.WHEEL` mirrors the widget's wheel bitmap).
- Conversions for picker fields: `parseHex`, `hexToRgb255`, `rgb255ToHex`, `hexToHsv`,
  `hsvToHex`, `displayOf`, `linearOf`, `hexOf`, `chroma`.

**Param keys are part of the saved file format. Never rename them.**

## Helpers available (see engine/src/core)

- `LS.util`: `clamp, clamp01, mix, smoothstep, fract, wrapDeg, angleDiff, finite, stableStringify, hashString`
- `LS.color`: `luma, toDisplay/linearToSrgb, toLinear/srgbToLinear, encode01, hexToRgb, hexToLinear, rgbToHex,
  rgbToHsv/hsvToRgb, rgbToHsl/hslToRgb, linearToOklab/oklabToLinear, linearToOklch/oklchToLinear,
  wheelDirection(hueDeg) (luma-neutral RGB direction), vectorscopeAngle, kelvinToLinear, temperatureGains(T, tint)`
- `LS.image`: `create, fromInterleaved (opts.out: decode into an existing image), toInterleaved, resize, fitWithin,
  sample(img,x,y), sampleBuffer, meanLuma, decode01(d)` (fast display → linear), `flatten(img, original, s, opts)`
  (the in-render strength blend, see "Passes and Top")
- `LS.blend`: pass compositing (see "Passes and Top")
- `LS.blur`: `blur(buf,w,h,ch,sigma)` (any size, returns new buffer), `blurImage(img, sigma)` (alpha aware),
  `gaussianInPlace`, `gaussianXYInPlace`, `downsample2`, `upsample`, `pyramid`
- `LS.noise`: `hash2, rand2, gauss2, value2, grainField(w,h,cellRel,seed)`
- `LS.masks`: `radialDistance, radial({cx,cy,radius,softness,roundness,angle,stretch,invert}, w, h)`,
  `linear({angle,position,softness,invert}, w, h)`, `toneWeights(y)`, `skinWeight(r,g,b,width)`, `hueWindow`
- `LS.curves`: `sanitize, isIdentity, build, evaluate, fn(points), table`
- `LS.lut`: `bake, apply, parseCube, sampleCube, bakeDisplayCube, serializeCube, packCube, unpackCube`

## Tool catalog (v1)

All tools below are required. `C` = color tool, `S` = spatial tool. Stages list the
tool's home stages (`def.stages`); the first is its default stage. Every tool may also
be placed in Top (`LS.stageAllows(def, 'top')` is always true). Ranges are
`[min, max] default`. Two-strip (Film), halation and light leak (Optics) live in
`engine/src/tools/70-extras.js` and are listed with their groups.

### Light & Tone (`engine/src/tools/10-light-tone.js`)
| type | kind | stages | params |
|---|---|---|---|
| `exposure` | C | subject, matte, lens, camera, post | `stops` [-5,5] 0 (stops); `offset` [-0.1,0.1] 0 (linear black offset) |
| `contrast` | C | subject, camera, post | `amount` [-1,1] 0; `pivot` [0.1,0.9] 0.46 (display) |
| `levels` | C | subject, post | `inBlack` [0,0.5] 0; `inWhite` [0.5,1] 1; `gamma` [0.2,5] 1; `outBlack` [0,0.5] 0; `outWhite` [0.5,1] 1 |
| `curves` | C | subject, camera, post | `curve` (curve) identity |
| `highlightRolloff` | C | camera, post | `knee` [0.5,1] 0.8 (display); `strength` [0,1] 1 |
| `fade` | C | post, camera | `lift` [0,0.4] 0.1; `liftColor` color '#808080'; `crush` [0,0.4] 0 |
| `spotExposure` | S | subject, matte | `center` point {0.5,0.45}; `radius` [0.02,1.5] 0.35; `softness` [0.01,1.5] 0.4; `roundness` [0,1] 1; `stops` [-4,4] 0.5; `outside` bool false |

### Color (`engine/src/tools/20-color.js`)
| type | kind | stages | params |
|---|---|---|---|
| `saturation` | C | subject, camera, post | `saturation` [0,2] 1; `vibrance` [-1,1] 0 |
| `warmCool` | C | subject, matte, camera, post | `temperature` [-100,100] 0 (+ warmer); `tint` [-100,100] 0 (+ magenta) |
| `threeWay` | C | subject, post | `shadows` wheel; `midtones` wheel; `highlights` wheel; `shadowsLevel` [-1,1] 0; `midtonesLevel` [-1,1] 0; `highlightsLevel` [-1,1] 0; `saturation` [0,2] 1 |
| `hslRange` | C | subject, post | `hue` [0,360] 30; `range` [5,180] 50; `softness` [0,90] 30; `hueShift` [-180,180] 0; `saturation` [0,3] 1; `lightness` [-1,1] 0 |
| `tealOrange` | C | subject, post | `amount` [0,1] 0.5; `warmHue` [0,90] 35; `coolHue` [150,250] 195; `skinProtect` [0,1] 0.7; `saturation` [0,1] 0.3 |
| `splitTone` | C | post, camera | `shadowHue` [0,360] 200; `shadowAmount` [0,1] 0.3; `highlightHue` [0,360] 40; `highlightAmount` [0,1] 0.3; `balance` [-1,1] 0 |
| `tint` | C | subject, matte, post | `color` color '#3a6ea5'; `amount` [0,1] 0.25; `mode` choice color/multiply/screen/overlay/softLight 'color' |
| `photoFilter` | C | matte, post | `color` color '#ec8a00'; `density` [0,1] 0.25; `preserveLuminosity` bool true |
| `duotone` | C | post | `shadowColor` '#1b2a49'; `highlightColor` '#f2c57c'; `useMid` bool false; `midColor` '#a05a5a'; `amount` [0,1] 1; `balance` [-1,1] 0; `contrast` [-1,1] 0 |
| `blackWhite` | C | camera, post, subject | `filter` choice neutral/red/orange/yellow/green/blue/custom 'neutral'; `red` [-1,2] 0.3; `green` [-1,2] 0.59; `blue` [-1,2] 0.11; `amount` [0,1] 1; `contrast` [-1,1] 0 |

### Film (`engine/src/tools/30-film.js`; two-strip: `70-extras.js`)
| type | kind | stages | params |
|---|---|---|---|
| `filmStock` | C | camera | `stock` choice (see below) 'neutral'; `strength` [0,1] 1; `exposure` [-2,2] 0 |
| `filmPrint` | C | post | `print` choice standard/warm/cool/highContrast/lowContrast/bleach 'standard'; `strength` [0,1] 1; `exposure` [-1,1] 0 |
| `bleachBypass` | C | camera, post | `amount` [0,1] 0.6; `contrast` [0,1] 0.5; `desaturation` [0,1] 0.5 |
| `lut` | C | post, camera, subject | `lut` (lut) null; `strength` [0,1] 1; `name` text '' |
| `grain` | S | camera, post | `amount` [0,1] 0.25; `size` [0.5,6] 1.5 (grain size in px at 2000 px image height); `color` [0,1] 0.15; `response` choice film/flat/shadows/highlights 'film' |
| `twoStrip` | C | camera, post | `amount` [0,1] 1; `balance` [-1,1] 0 (which channel feeds the blue-green record: −1 mostly green, +1 mostly blue); `preserveLuminance` bool true |

`filmStock.stock` options (original, generic names only — no manufacturer trademarks):
`neutral` "Neutral Negative", `tungsten500` "Tungsten 500T", `daylight50` "Fine Daylight 50D",
`portrait400` "Warm Portrait 400", `slide100` "Slide Reversal 100", `cineTeal` "Cine Teal",
`crossProcess` "Cross Process", `vintage70s` "Faded '70s".

The `lut` tool also applies the built-in LUTs (see "Built-in LUT library" below).

### Optics (`engine/src/tools/40-optics.js`; halation and light leak: `70-extras.js`)
| type | kind | stages | params |
|---|---|---|---|
| `diffusion` | S | matte | `strength` [0,1] 0.35; `size` [0.002,0.2] 0.03; `highlights` [0,1] 0.5; `mode` choice mist/black/soft 'mist'; `tint` color '#ffffff' |
| `glow` | S | matte, lens, post | `threshold` [0,1] 0.7; `intensity` [0,3] 0.6; `size` [0.005,0.25] 0.05; `tint` color '#ffd9a0'; `knee` [0,0.5] 0.15 |
| `fog` | C | matte, subject | `amount` [0,1] 0.2; `color` color '#b8c4d0'; `shadows` [0,1] 0.7 |
| `gradient` | S | matte, post | `mode` choice tint/nd/screen 'tint'; `color` color '#ff9a3c'; `amount` [0,1] 0.5; `stops` [-4,0] -1; `angle` [-180,180] 0 (0 = top); `position` [-1,1] 0; `softness` [0.02,2] 0.8 |
| `starFilter` | S | matte, lens | `threshold` [0.5,1] 0.85; `length` [0.01,0.5] 0.12; `points` choice '4'/'6'/'8' '4'; `angle` [-90,90] 20; `intensity` [0,2] 0.6; `tint` color '#ffffff' |
| `shutterStreak` | S | lens, camera | `threshold` [0.5,1] 0.8; `length` [0.02,1] 0.3; `intensity` [0,2] 0.6; `angle` [-90,90] 0; `tint` color '#7fb2ff' |
| `halation` | S | camera, matte, lens | `threshold` [0,1] 0.82 (display); `size` [0.002,0.08] 0.012; `intensity` [0,3] 1; `tint` color '#ff3c14' |
| `lightLeak` | S | camera, post, matte | `color` color '#ffd36b' (inner); `color2` color '#ff4a12' (outer); `angle` [-180,180] -60 (°, the edge it enters from: 0 = top, 90 = right); `position` [-1,1] 0 (slide along the edge); `size` [0.1,1.5] 0.6; `intensity` [0,2] 0.7 |

### Lens (`engine/src/tools/50-lens.js`)
| type | kind | stages | params |
|---|---|---|---|
| `vignette` | S | lens, post | `amount` [-4,2] -1 (stops at the edge); `size` [0.1,1.6] 0.8; `softness` [0.05,2] 0.7; `roundness` [0,1] 0.5; `center` point {0.5,0.5}; `color` color '#000000' |
| `edgeSoftness` | S | lens | `amount` [0,0.05] 0.01; `size` [0.1,1.5] 0.6; `softness` [0.05,1.5] 0.6; `roundness` [0,1] 0.5; `center` point |
| `swingTilt` | S | lens | `center` point {0.5,0.5}; `angle` [-90,90] 0; `focus` [0,1] 0.15; `falloff` [0.02,1] 0.35; `blur` [0,0.05] 0.015 |
| `lensDistortion` | S | lens | `amount` [-1,1] 0 (+ barrel); `zoom` [0.5,2] 1; `autoScale` bool true |
| `chromaticAberration` | S | lens | `amount` [0,1] 0.3; `red` [-1,1] 0.5, `green` [-1,1] 0, `blue` [-1,1] -0.5 (each channel's image larger (+) or smaller (−) toward the corners; `amount` scales them all); `falloff` [0.5,3] 1.5; `center` point. Looks saved before 0.2.8 have `balance` instead, which `upgrade` turns into the same shifts |

### Finishing (`engine/src/tools/60-finishing.js`)
| type | kind | stages | params |
|---|---|---|---|
| `clarity` | S | subject, post | `amount` [-1,1] 0.3; `radius` [0.002,0.1] 0.02; `midtones` [0,1] 0.7 |
| `skinSmooth` | S | subject | `amount` [0,1] 0.5; `detail` [0.001,0.02] 0.004; `range` [0.2,2] 1 |
| `sharpen` | S | post | `amount` [0,2] 0.5; `radius` [0.3,3] 1 (px at full resolution); `threshold` [0,0.1] 0.01 |
| `letterbox` | S | post | `aspect` choice 2.76/2.39/2.35/2.0/1.85/1.78/custom '2.39'; `custom` [1,4] 2.39; `color` color '#000000'; `opacity` [0,1] 1; `offset` [-0.5,0.5] 0 |

## Built-in LUT library

ChimeraFX ships its LUTs as small recipes in the engine bundle (`engine/src/luts/*.js`), not
as baked tables. A look stores only a reference in the `lut` tool's `lut` param, and the tool
evaluates the recipe exactly, at any precision:

```js
{ builtin: 'teal-dusk', v: 1, title: 'Teal Dusk' }   // ~50 bytes in XMP, My Looks, undo, recent looks
```

`lut` param values: `null` (no LUT) · a loaded `.cube` (packed by `LS.lut.packCube`, stored in
the look) · a built-in reference, optionally carrying a portable copy of its cube (the same
object plus `kind, size, domainMin, domainMax, b64`, made by `portable()`; put that only in
look files meant for other ChimeraFX builds, and `compact()` it again before a look goes to
XMP, My Looks or the undo history).

What a reference renders — `LS.lutLibrary.resolve(value)` → `{ entry, fns, exact }` or `null`:

1. The exact `id@v` → that recipe (`exact: true`). A known `id@v` ignores any embedded copy.
2. Not in this build but carrying an embedded copy → `null`; the `lut` tool renders the copy.
3. A newer `v` than this build has (or no usable `v`) → this build's latest version, `exact: false`.
4. Anything else (unknown id, a recipe tool that is not loaded) → `null`: the `lut` tool is
   identity and its chip reads `Missing LUT: <title>`.

The chip shows the user's `name` or the entry name, `(needs update)` when the look was made
with a newer version than this build has, then the strength. Builds before 0.2 see a
reference as an unreadable LUT and render without it.

| `LS.lutLibrary` | |
|---|---|
| `CATEGORIES` | `['Film Print', 'Cinematic', 'Soft & Vintage', 'Mono', 'Camera Log']` (also `KINDS`, `MAX_NAME` 40, `DEFAULT_CUBE_SIZE` 33) |
| `list({ category?, kind? })` | latest version of every built-in, grouped in `CATEGORIES` order |
| `categories()` | the categories that have entries |
| `get(id, v?)` · `latest(id)` · `versions(id)` | entries (frozen objects) |
| `ref(idOrEntry, v?)` | `{ builtin, v, title }` to store in a look (latest version by default) |
| `isRef(value)` | true for `{ builtin: '<id>', … }` |
| `resolve(value)` | rules above; a plain id string resolves like `ref(id)` |
| `describe(value)` | `{ state, entry, title }` for the LUT field; state is `none`, `builtin`, `newer`, `fallback`, `missing` or `custom` |
| `toCube(idOrRef, size = 33)` | display-domain 3D cube `{ kind: '3d', size, data, domainMin, domainMax, title }` |
| `toCubeText(idOrRef, size = 33)` | the `.cube` file text (`LS.lut.serializeCube`) |
| `portable(value, size = 33)` | the reference plus a baked copy (for exported look files); other values unchanged |
| `compact(value)` | the bare reference when this build has the exact `id@v`; other values unchanged |
| `register(entry)` | adds a built-in; throws on an invalid entry or a duplicate `id@v` |

Entry: `{ id, v, name, category, kind: 'creative' | 'camera', description }` plus the read-only
`recipe` (`[[toolType, params], …]`) or `camera` (`{ curve, gamut }`). Exported cubes are
sRGB-encoded in and out and clamped to [0, 1], like `LS.lookToCube`: Photoshop and PhotoCraft
(Color Lookup), After Effects (Apply Color LUT, Lumetri; at most 64 points per axis), Final
Cut Pro (Custom LUT), EffectCraft (Apply Color LUT) and Photopea (Color Lookup) read them.
Every built-in bakes at 33³ in about 3–25 ms.

### Adding or changing a built-in

```js
LS.lutLibrary.register({
  id: 'teal-dusk', v: 1, name: 'Teal Dusk', category: 'Cinematic', kind: 'creative',
  description: 'One sentence (30+ characters) for the browser and tooltips.',
  recipe: [['tealOrange', { amount: 0.6 }], ['contrast', { amount: 0.15 }]]   // color tools only
  // or build: function () { return function (c) { /* linear RGB, in place */ }; }
  // or camera: { curve: 'slog3', gamut: 'sgamut3cine' }   (kind 'camera', category 'Camera Log')
});
```

- `id`: lowercase words joined by `-`, never the brand (ids are stored in looks). Names follow
  the naming rules in docs/RESEARCH-NOTES.md (no film brands or stock names, movie or game
  titles); camera entries are named for the format they convert, e.g.
  `S-Log3 / S-Gamut3.Cine to Rec.709`.
- **An `id@v` never changes what it renders once shipped.** Recipes follow the maths of the
  tools they use, so `tests/lut-library.test.mjs` pins every `id@v` with golden values. If a
  tool change moves one, either freeze that `id@v` first (replace its recipe with a `build`
  that samples the old output baked to a cube) or accept the new output knowingly. A changed
  look is a new registration with `v + 1`; the registry is append-only, so saved looks keep
  their version. Print golden values for new entries with
  `CFX_PRINT_LUT_GOLDENS=1 node --test tests/lut-library.test.mjs`.

Creative set — Film Print: Dense Print, Warm Print, Cool Print, Skip Bleach, Reversal Pop,
Cross Chem. Cinematic: Teal Dusk, Amber Noon, Steel Blue, Sodium Night, Emerald Night, Golden
Hour, Graphite. Soft & Vintage: Seventies Fade, Matte Pastel, Rose Haze, Two-Strip Teal.
Mono: Mono Neutral, Mono Red Filter, Warm-Tone Mono, Cool-Tone Mono.

### Camera log to Rec.709 (`LS.camlog`)

For stills grabbed from log video. A conversion decodes the vendor's **published** curve,
converts the gamut to Rec.709 (normalized primary matrices from the published primaries, rows
scaled so white stays white), pulls negative channels toward luma (keeping hue and luma) and
renders with the Film Stock tool's Neutral Negative curve: an 18% grey card lands at display
0.46 and 90% white near 0.93, with a soft shoulder above. Put it first in Subject.

| entry id | curve | gamut | published 18% grey |
|---|---|---|---|
| `slog3-sgamut3cine-709`, `slog3-sgamut3-709` | S-Log3 | S-Gamut3.Cine / S-Gamut3 | code 420 (of 1023) |
| `logc3-awg3-709` | LogC3, EI 800 | ARRI Wide Gamut 3 | 0.391 |
| `logc4-awg4-709` | LogC4 | ARRI Wide Gamut 4 | 0.278 |
| `vlog-vgamut-709` | V-Log | V-Gamut | code 433 |
| `clog3-cinemagamut-709` | Canon Log 3 | Cinema Gamut | 32.8 IRE (code 351) |
| `applelog-709` | Apple Log | Rec.2020 | 0.488 |
| `bmdfilm5-709` | Blackmagic Film Gen 5 | Blackmagic Wide Gamut Gen 5 | 0.384 |
| `dlog-dgamut-709` | D-Log | D-Gamut | 0.399 |
| `flog2-fgamut-709` | F-Log2 | F-Gamut (= Rec.2020) | code 400 (F-Log2 Data Sheet Ver.1.1) |

- Levels: frame grabs are assumed to have video levels expanded to full range (what players
  and editors export). Curves published in 10-bit code values (S-Log3, V-Log, F-Log2:
  `curve.legalRange`) read a grab value `v` as code `(v · 876 + 64) / 1023`; the others use
  `v` directly. Fixing a wrong flag is a one-word change plus `v + 1`.
- Formats without published maths (e.g. D-Log M) are left out rather than approximated, and
  no vendor LUT file is bundled. Format names are trademarks of their owners, used only to
  say which footage an entry is for.
- API: `curves[id]` → `{ id, name, legalRange, encode(reflectance), decode(signal) }`;
  `gamuts[id]` → `{ id, name, primaries, white }`; `matrixTo709(gamutId)` (a row-major copy);
  `grabToLinear(curveId, v)` / `linearToGrab(curveId, x)`; `toDisplayFn(curveId, gamutId)`
  → color fn.
- Like any display LUT, a baked cube follows the exact conversion closely for everyday colors
  (about 1 code value on average at 33³) but can differ by tens of code values on fully
  saturated colors at the Rec.709 gamut edge; a 65³ export reduces both.

### .cube files (`LS.lut`)

- `parseCube` reads Adobe/IRIDAS and Resolve files, including Resolve's **1D shaper + 3D
  cube** (`LUT_1D_SIZE` + `LUT_3D_SIZE`, shaper rows first, separate `LUT_1D_INPUT_RANGE` /
  `LUT_3D_INPUT_RANGE`): the cube gets `shaper: { size, data, domainMin, domainMax }`, which
  `sampleCube` applies first.
- `packCube(cube, { range })`: without options, the classic payload (`b64` of uint16 of
  clamp01(v)) that every version reads. `range: 'auto' | [lo, hi]` stores `range: [lo, hi]`
  and keeps outputs outside [0, 1] (log-to-log or HDR cubes). A shaper is packed as
  `shaper: { size, domainMin, domainMax, b64, range? }`; `unpackCube` reverses both.
- `serializeCube` writes 3D cubes (unchanged format), 1D tables and shaper + 3D cubes (in
  Resolve's layout). Its `TITLE` is always one quoted line: control characters become
  spaces, double quotes become apostrophes, and a blank title becomes `ChimeraFX Look`.

## Icons

Tools may set `icon` to one of these keys (the UI draws them): `sun contrast
levels curve rolloff fade spot saturation temperature wheels hue split tint
filter duotone bw film print bleach lut grain diffusion glow fog gradient star
streak vignette edge tilt distortion aberration clarity skin sharpen letterbox`.

## Stages

`LS.STAGES` has six entries: the five home stages `subject matte lens camera post`
(`LS.HOME_STAGES`) and **`top`** `{ id: 'top', label: 'Top', any: true, description }`.
An `any` stage takes every tool. Never test `def.stages` directly to decide where a tool
may go; use:

- `LS.stageAllows(def, stage)` — a home stage of the tool, or an `any` stage (Top).
- `LS.allowedStages(def)` — `def.stages` (default first), then `'top'`.
- `LS.toolsForStage(stage)` — every tool for `'top'`.

`def.stages` keeps meaning "home stages" (library badges, the catalog above); `registerTool`
filters it to home stages and never makes Top a tool's default.

## Look model (format version 2)

`LS.look` (`engine/src/core/95-look.js`) creates, edits, normalizes and serializes looks:

```js
{ format: 'chimerafx.look', version: 2, name, category, notes, author?,   // key order fixed
  strength: 1,              // 0..1: opacity of the WHOLE look over the original (Photoshop layer opacity)
  passes: [                 // bottom -> top; passes[0] is the base
    { id: 'p_…', name: 'Base', enabled: true,
      opacity: 1,           // 0..1, Photoshop layer-opacity semantics
      blend: 'normal',      // normal | multiply | screen | overlay | softLight | luminosity | color
      source: 'original',   // 'original' = the untouched image, 'previous' = the composite of every
                            // pass below it (ignored for the bottom effective pass)
      tools: [ { id, type, stage, enabled, params }, ... ] } ],   // sorted by stage; never stage 'top'
  top: { tools: [ ... ] } } // the ONE global Top group; every tool in it has stage 'top'
```

`stringify(normalize(stringify(look)))` gives back the same text. `normalize(input)`
returns `{ look, warnings }` and accepts anything:

- **Version 1** (`{ …, strength, tools }`, one chain) becomes one pass named `Base` (100%
  Normal, source `original`) whose id derives from the tool ids (normalizing the same v1
  look twice gives the same result); the Top group is empty.
- Unknown tools are dropped and params clamped (warnings); a tool on a stage it doesn't
  allow moves to its default stage (warning). A tool with stage `'top'` found in a pass
  moves to `look.top`; tools in `look.top` are forced to stage `'top'` (no warnings).
- Pass fields: opacity clamped to 0..1 (default 1); an unknown blend mode becomes
  `'normal'` with a warning ("Pass 2: blend mode "x" is not supported, using Normal");
  an unknown source becomes `'original'`.
- Names are tidied (they end up in titles, toasts, file names and `.cube` TITLE lines): each
  run of control characters (U+0000–U+001F, U+007F) and the spaces around it becomes one
  space, the ends are trimmed, look names are cut at 120 characters and pass names at 60
  (the limits of the Studio's name dialogs and pass rename field; never inside a surrogate
  pair), and a blank name becomes `Untitled Look` / `Pass N` (an empty-string name doesn't
  survive).
- Pass and tool ids are unique across the whole look (missing or repeated ids get new ones).
- At least one pass, at most `LS.look.MAX_PASSES` (32: the bottom 32 are kept, with a warning).
- The output never has a top-level `tools` key, and always has the current `format` and
  `version`. Looks and files from before the rename keep loading: `isKnownFormat(f)` is
  true for the current format, a legacy one (`LEGACY_FORMATS`, `gfxr.look`) or none, and
  `LEGACY_FILE_EXTS` lists `.gfxrlook`. Look files are saved as `.cfxlook`.

### Look API (`LS.look`)

| | |
|---|---|
| constants | `FORMAT`, `VERSION` (2), `BLENDS`, `BLEND_LABELS` (`softLight` → 'Soft Light' …), `SOURCES`, `MAX_PASSES` |
| create | `create(name)` (one empty `Base` pass, empty Top), `createPass(props)`, `createTool(type, stage, params)` |
| read | `passesOf(x)` (a bare `{ tools }` chain counts as one pass), `chainOf(x)` (passes[0], or x), `topTools(look)`, `passTools(pass)` (run order, no Top tools), `orderedTools(x)` (a look: passes[0] + Top; a chain: its tools), `allTools(look)`, `findPass(look, id)`, `passIndex(look, id)`, `findTool(look, id)`, `passOfTool(look, id)` (null in Top), `containerOf(look, id)` (a pass or `look.top`) |
| pass settings | `passOpacity(p)`, `passBlend(p)`, `passSource(p)` (with defaults), `setPass(look, id, { name, enabled, opacity, blend, source })` (validated) |
| state | `isActiveTool(t)`, `effectivePasses(look)` (enabled, opacity > 0, ≥ 1 active tool), `layerPasses(look)` (≥ 1 active tool, any eye and opacity: the passes that get a layer of their own, see "Layers"), `isSimple(look)`, `hasActiveTop(look)`, `encodeStrength(look)`, `activeCount(look)` (enabled passes + Top), `describe(look)` → `{ passes, activePasses, tools, topTools, strength, text: '2 passes · 5 tools' }`, `fingerprint(look)` (hash of what renders — strength, passes, tools, Top; not names or pass ids — for dedupe and thumbnail keys) |
| tools | `addTool(look, type, stage, params, index, { passId })`, `insertTool(look, tool, stage, index, { passId })`, `moveTool(look, id, stage, index, { passId })` → false if not allowed, `duplicateTool(look, id)` (same pass or Top), `removeTool(look, id)` → bool |
| passes | `addPass(look, props, index)` (null when full), `addEmptyPass(look, aboveId)` (the '+' button: `Pass N`, 50% Normal, source `previous`, above `aboveId`), `nextPassName(look)`, `removePass(look, id)` (keeps ≥ 1), `movePass(look, id, index)`, `duplicatePass(look, id)` (fresh ids, directly above, name + ' copy') |
| saved looks as passes | `passesFromLook(saved, { opacity = 0.5 })`, `addPasses(look, passes, index)`, `addLookAsPasses(look, saved, index, opts)` |
| text | `normalize`, `parse`, `stringify`, `clone`, `toolSummary` |

Chain helpers take a look or a bare chain (a pass, or a v1 `{ tools }` object). On a look
they target `passes[0]`, unless the stage is `'top'` (then `look.top`) or `opts.passId`
names a pass. `moveTool` into Top moves the tool out of its pass; out of Top it goes to
`opts.passId`'s pass (default passes[0]); a move between home stages keeps it in its pass.
On a bare chain, Top tools stay inline with stage `'top'` (the engine still treats them
as Top; `normalize` moves them to `look.top`).

**A saved look dropped onto the stack** (`passesFromLook(saved, { opacity: f = 0.5 })`):
a deep copy with fresh pass and tool ids of its effective passes only (empty, hidden and
0% passes are left out), re-weighted as a block so that it adds f of the saved look. With
s the saved strength and, for the effective passes 1..n (bottom → top) with opacities
a_k, pass k's share w_k = a_k · ∏_{j>k} (1 − a_j), the new opacities are
b_k = f·s·w_k / (1 − f·s·Σ_{j>k} w_j), so each pass keeps f·s of its share (one pass:
f·s·a). The product and the sum run over the passes above that cover pass k: the Normal
passes that read the original. A pass that reads the passes below (`'previous'`) or blends
in another mode works on them rather than hiding them, so a 100% finishing pass doesn't
wipe out the passes under it. For passes that read the original with Normal blend, the
block over the original renders exactly lerp(original, saved look, f); once stacked, a
`'previous'` source or another blend mode acts on everything below it (an approximation).
A pass under an opaque Normal pass that reads the original (w_k = 0) shows nowhere and is
left out. The bottom new pass reads the original; the others keep their blend and
source. Top tools: with one pass they move into it at their default stages (end of
stage), like a Photoshop layer; with several they become a pass of their
own on top, `Top · <look>` (source `'previous'`, Normal, opacity f), each at the last home
stage it allows so they keep their Top order where the stages allow; a look with only Top
tools becomes that pass, named after the look. Names: one pass takes the look's name,
several are `<pass> · <look>` (and `Top · <look>`), each at most 60 characters, what
`normalize` keeps, so a save or reload never cuts them: the look part is shortened first,
ending with `…`, down to 12 characters (or all of a shorter look name), and only then the
pass part. Names that differ stay different: when a cut makes two the same, the later one
gets ` 2` (` 3`, …) after its pass part. `[]` when nothing changes the image. Grain in the
copies is decorrelated from the original (tool ids seed grain).

`addLookAsPasses(look, saved, index, opts)` stacks all or nothing, like the Studio's
`UI.state.addLookAsPass`: it returns the new passes (bottom → top), `[]` when the saved look
changes nothing, and `null`, with nothing inserted, when its passes don't all fit under
`MAX_PASSES`. `addPasses(look, passes, index)` on its own still inserts what fits and returns
the passes it inserted.

The engine ships no preset looks; users keep their own in My Looks (ui/src/80-presets.js).

## Passes and Top

### Compositing (`LS.blend`, `engine/src/core/85-blend.js`)

Passes are composited bottom to top in **display space** (sRGB-encoded values) with
Photoshop's layer formulas. With O the original (linear), `enc`/`dec` the sRGB curve:

```
C0 = enc(O)
for each effective pass k (bottom to top):
  input_k = O                    if it is the bottom effective pass or source == 'original'
          = dec(C(k-1))          if source == 'previous'
  t  = enc(pass k's chain run on input_k)
  Ck = b + a (B(b, t) − b)       b = C(k-1), a = the pass opacity, B = its blend mode (per channel)
  alpha_k = alpha(k-1) + a (alpha_t − alpha(k-1))   (only when the source has alpha)
composite = dec(Cn)
```

| blend | B(b, t) |
|---|---|
| normal | t |
| multiply | b·t |
| screen | b + t − b·t |
| overlay | b ≤ ½ ? 2bt : 1 − 2(1 − b)(1 − t) |
| softLight | **Photoshop's** formula: t ≤ ½ ? 2bt + b²(1 − 2t) : 2b(1 − t) + √b·(2t − 1). (The `tint` tool keeps its own W3C/PDF soft light; the two differ by up to ~17 code values.) |
| luminosity | SetLum(b, Lum(t)) |
| color | SetLum(t, Lum(b)) — Lum = 0.30 R + 0.59 G + 0.11 B; SetLum / ClipColor as in the PDF compositing spec |

- **SDR** (Studio previews, browser export, Photoshop 8/16-bit): `enc` clamps to [0, 1]
  and so does every Ck — Photoshop's 8/16-bit layer math with "Blend RGB Colors Using
  Gamma" off (its default). A Normal pass at opacity a equals strength a within 1 code value.
- **HDR** (`opts.hdr`, Photoshop 32-bit documents): `enc`/`dec` follow the sRGB curve past 1
  and values above 1 survive. No upper clamp for normal, multiply, luminosity and color
  (ClipColor only lifts negatives); screen, overlay and soft light carry the base's
  headroom (b > 1 → B(1, t) + (b − 1)). Below 1 the result equals SDR, so the preview
  matches the final render wherever values are ≤ 1.
- Disabled, empty, identity-only and 0% passes are skipped entirely (unlike an empty
  Photoshop layer at 50%, which would pull the picture back toward the original).
- `LS.blend`: `MODES`, `LABELS`, `LUM`, `isSeparable(mode)`, `separable(mode, b, t, hdr)`,
  `pixel(mode, b3, t3, out3, hdr)`, `enc(x, hdr)`, `dec(d, hdr)`,
  `encodeImage(img, out, hdr, start, end)` → display buffer (SDR: `Uint16Array`,
  value/65535; HDR: `Float32Array`), `decodeImage(acc, accA, w, h, hdr, outImg, start, end)`,
  `layer(acc, accA, top, topA, mode, opacity, start, end, hdr)` (top: a display buffer
  or a linear `LS.Image`, quantized identically, so cached and fresh renders are bit-identical).

### Top and strength

Strength is the opacity of the whole look over the original. Without active Top tools it
stays an **encode-time** blend exactly as in version 1 (`LS.image.toInterleaved` /
`toRGBA8` with `original` + `strength`; Photoshop: the layer opacity).

The Top group is applied **once, after all passes are composited, and is not faded by
Strength**. When it has active tools, the render inserts a **flatten** step before them:
the composite is blended toward the original by the strength and clipped
(`LS.image.flatten`; display space like `toInterleaved`; linear light and no clipping with
`opts.hdr`), then the Top tools run on it at 100%, and the encoder must use strength 1:
always encode with **`LS.look.encodeStrength(look)`** (1 with active Top, else the
strength). The flatten step also runs at 100% strength (it then only clips), so Strength
100% → 99% stays continuous. Consequences: a letterbox in Top stays black at 50%
strength; Top tools see clipped 0..1 values in SDR, like a Photoshop layer above an
8/16-bit stack; a strength change re-renders the flatten step and the Top tools (the
Session keeps everything below). Without active Top tools nothing changes (same steps,
keys and pixels as before).

### Rendering API (`engine/src/core/90-pipeline.js`)

- `LS.makeContext(w, h, { quality, lutSize, sourceWidth, sourceHeight, hdr })`.
- `LS.compileLook(look, ctx)` compiles a whole look (v1 or v2):
  - `{ kind: 'chain', steps, ctx, flattened, strength, outKey, passId }` when at most one
    pass is effective and it is at 100% Normal (`isSimple`): its steps, then (Top active)
    `{ kind: 'flatten', strength, linear }` and the Top steps. Without Top the steps and
    cache keys are identical to version 1 — single-pass looks render bit-identically.
  - otherwise `{ kind: 'passes', ctx, passes: [{ id, pass, name, index, input:
    'original'|'previous', blend, opacity, program, contentKey, compKey }], compositeKey,
    tail: { steps: [flatten, …Top] or [] }, flattened, strength, outKey }`. A pass's
    `contentKey` identifies its rendered content (a 'previous' pass's keys include the
    composite below it); `compKey` the composite up to it.
- `LS.compile(chain, ctx)` compiles ONE chain (a pass or a v1 look; a v2 look → its
  passes[0]); `LS.runProgram` / `runProgramAsync` run either kind of program.
- `LS.runLook(program, src, opts)` / `LS.runLookAsync(program, src, opts)` and
  `LS.render(src, look, opts)` / `LS.renderAsync(src, look, opts)`. Options:
  `quality, lutSize, sourceWidth, sourceHeight, hdr`, `inPlace` (render into `src`),
  **`original`** (see below), `lutCache`, `onProgress(fraction, label)` (labels like
  `Pass 2/4 · Glow`, `Pass 2/4 · Blending`, `Strength`, `Top · Letterbox`); async adds
  `yieldFn`, `bandPixels`, `isCancelled()` (checked between steps, bands and passes; the
  promise rejects with `error.cancelled === true`, never throws synchronously).
- `opts.original` = what the flatten step and 'original' passes restore from when `src` is
  rendered in place: the host's interleaved source pixels `{ data, components, bitDepth,
  maxValue (16-bit full scale, default 32768), linear }` (or a bare typed array plus
  `opts.originalFormat`), or an `LS.Image`. It must describe the same pixels `src` was
  decoded from. With it, an in-place render never copies the image (pass inputs are
  re-decoded into the work image); without it, an in-place render clones the source when
  it needs the original again. Results are equal either way (8-bit, 16-bit, 32-bit linear;
  within 1e-6 where the flatten step reads display codes instead of decoded floats).
- `new LS.Session(previewImage, { sourceWidth, sourceHeight, maxImages = 12, maxLuts = 48,
  maxOutputs = 3, lutSize, hdr })`:
  - `render(look, { focusPassId, original, lutSize, hdr, onProgress })` returns a cached,
    read-only image; encode it with `encodeStrength(look)`. Plain chains use the step LRU as
    before. Multi-pass looks keep one display-encoded **slot** per pass (Uint16, valid while
    its `contentKey` is unchanged): an identical look returns the cached image; an
    opacity/blend change runs no tool; editing a pass re-runs only that pass and the
    'previous' passes above it; only the **focus pass** keeps its intermediate steps in the
    LRU (so a late edit there resumes); composites and outputs live in a small separate
    LRU, so a strength change with Top re-runs only flatten + Top. The cached result equals
    a fresh `LS.render(..., { quality: 'preview', lutSize })` bit for bit. Pass the Studio's
    encoded proxy as `original: { data: rgba, components: 4, bitDepth: 8 }` so the in-render
    strength (Top active) equals the encode-time blend exactly.
  - `renderBefore(look, toolId, opts)`: the image a tool receives as its input (exclusive
    cut, e.g. for an eyedropper). A tool in a pass: that pass's input (the original, or for a
    'previous' pass above the bottom effective pass the composite below it) through the
    pass's tools before it — the pass's own opacity, blend and enabled state don't apply. A
    tool in Top: every pass composited, flattened by the strength (always), then the Top
    tools before it. Encode with strength 1. An unknown id renders the whole look.
  - `renderUpTo(look, toolId, opts)`: "solo up to here" (inclusive): the passes below the
    tool's pass, its pass cut after the tool (own opacity/blend), no Top — or for a Top tool
    every pass plus Top up to it; strength applied inside: encode with strength 1.
  - `pruneSlots(look)`, `setSource(img, w, h)` (clears everything), `context(opts)`.
  - Both cuts reuse the real passes' slots and keep them.
- `LS.lookToCube(look, size)` → `{ cube, skipped, strengthBaked }`. A plain look bakes
  exactly as in version 1 (strength not baked: set the LUT's amount in the app to the strength).
  Passes bake with their sources, blends and opacities (SDR; a pass of only spatial tools
  counts as unchanged content); any stack of color tools stays LUT-able (a 3-pass soft
  light / luminosity stack at 33³: max 2.2, mean 0.1 code values from the render). With
  active Top tools the strength is baked
  (`strengthBaked: true`: passes → flatten → Top color tools). `skipped` lists the spatial
  tools: `'Tool'`, `'Pass name: Tool'` in a multi-pass look, `'Top: Tool'`.

### Layers (`LS.renderLayersAsync`)

For hosts that composite layers themselves (Photoshop's "Passes as separate layers",
docs/PHOTOSHOP.md), a look renders as separate layers instead of one image:

```
LS.renderLayersAsync(src, look, { quality, hdr, inPlace, original, lutCache, yieldFn, bandPixels,
                                   onProgress, isCancelled, onLayer }) -> Promise<{ passes, top, strength }>
onLayer({ kind: 'pass' | 'top', index, count, id, name, pass, blend, opacity, visible, effective, input, image })
```

- **One layer per pass with an active tool** (`LS.look.layerPasses`: whatever its eye and
  opacity), bottom to top. Its image is the pass's chain run on its input: the original, or,
  for source `'previous'` above an effective pass, the composite of the effective passes below
  it (`input`) — the inputs `compileLook` gives them. `visible` is the pass's eye, `effective`
  whether it counts in the composite (enabled and above 0%). Layered over the original in order,
  the visible ones with their `opacity` and `blend` (`LS.blend.layer`), they give the passes'
  composite bit for bit; a turned-off or 0% pass is a hidden or 0% layer that changes nothing,
  and the passes above it start from the composite without it.
- **A Top layer** last, when Top has active tools: the composite blended toward the original
  by the strength (the flatten step), then the Top tools — exactly `LS.render(look)`. Lay it
  over the faded passes at 100%: it covers them.
- **Strength is in no pass layer**: it fades the passes as a whole (in Photoshop, the original
  on a layer above them at 1 − strength). Encode every layer at strength 1. The pass layers are
  the same at any strength; only the Top layer depends on it.
- `onLayer` is called once per layer and awaited (it may return a promise) before the next
  layer renders. `image` is the work image (with `inPlace`, `src` itself): read it, don't keep
  it. Cancellation, progress (labels like `Layer 2/4 · Glow`, `Name · Writing`) and
  `opts.original` work as in `renderAsync`; the original is kept only when a later pass starts
  from it or the flatten step needs it below 100%, the composite (6 bytes a pixel, +4 with
  alpha) only when a pass reads the passes below or Top is active.

### Hosts

Every host applies a look's strength by the rule of **`LS.look.encodeStrength(look)`**: 1 when
the look has active Top tools (the render already blended the passes toward the original by
the strength), otherwise the look's strength, blended in at encode time like layer opacity.
That holds for the Studio (preview, thumbnails, browser export), the Photoshop plugin,
Photopea (through the Studio's export path) and the EffectCraft helper. Where a layer's
opacity carries the strength (Photoshop and Photopea by default), the pixels are encoded at 1
instead.

- **Studio preview**: `session.render(look, { focusPassId: activePassId, original: { data:
  proxy.rgba, components: 4, bitDepth: 8 } })`, then `toRGBA8(img, { original: proxy.rgba,
  strength: LS.look.encodeStrength(look) })`. A strength change is encode-only unless
  `LS.look.hasActiveTop(look)` (then re-render: only flatten + Top run). Thumbnails and the
  browser export do the same with their own originals.
- **Photoshop** (one baked layer per Apply): `renderAsync(src, look, { quality: 'final',
  inPlace: true, hdr: depth === 32, original: { data: px.data, components, bitDepth: depth,
  linear: depth === 32 } })` (keep `px.data` alive), then encode at strength 1 with the
  strength as the layer's opacity, or in bake mode with `encodeStrength(look)` (blended
  against `original`; 1 with active Top tools). A look with active Top tools and
  strength < 1 cannot use "strength = layer opacity" (Top sits above the faded part inside
  one layer): apply it in bake mode (layer at 100%, record strengthMode `'bake'`). Store
  records as `v: 2`; v1 records keep re-editing (the look is normalized). With "Passes as
  separate layers" (8/16-bit only): `renderLayersAsync`, each layer encoded at strength 1 and
  clipped to the source, the source's own pixels above them at 1 − strength (none at 100%), the
  Top layer on top at 100%.
- **Photopea** (one layer per Apply, `ui/src/10-host.js`): the Studio's full-resolution
  export (`UI.renderer.exportFull`) of the look with its strength set to 1, so the layer
  opacity carries the strength; a look with active Top tools below 100% strength is rendered
  with its strength instead (the flatten step applies it before Top; `encodeStrength` is 1)
  and the layer stays at 100%, as in Photoshop.
- **EffectCraft helper** (`effectcraft/chimerafx-helper.mjs`): `LS.render(src, look, {
  quality: 'final' })`, then mixes the result with the effect's input by the effect's
  Strength × `encodeStrength(look)`, the same rule as the Studio and Photoshop: with active
  Top tools that is the effect's Strength alone (the render already applied the look's
  strength, Top at 100%), otherwise the look's strength scales it.

### Memory and time

Measured with Node on an M-series Mac (preview 1600×900 = 1.44 MP; full resolution 24 MP):

- Plain (single-pass) looks: unchanged — the work image (12 bytes/pixel, +4 with alpha) plus
  each spatial tool's temporaries.
- Multi-pass full-resolution render, on top of that: the display accumulator (6 B/px SDR as
  Uint16, 12 B/px HDR; +4 B/px alpha with a cut-out) and the original the host keeps for
  `opts.original` (4 / 8 / 16 B/px for 8 / 16 / 32-bit RGBA). That is ≈ +10–14 B/px for
  8/16-bit (≈ +0.25–0.35 GB at 24 MP, +0.36–0.5 GB at 36 MP) and ≈ +28 B/px for 32-bit.
  Without `opts.original`, an in-place render keeps a float copy instead (12–16 B/px).
  Baked LUTs are shared across passes (≤ 16 × 3.3 MB at 65³).
- Time ≈ the sum of the passes' own render times plus, per pass at 24 MP: ≈ 0.4 s to blend
  (Normal; 0.5–0.6 s soft light / luminosity) and ≈ 0.13 s to re-decode the original for an
  'original' pass above the bottom; once per render ≈ 0.25 s to encode the original and
  ≈ 0.05 s to decode the result; ≈ 0.5 s for the flatten step when Top is active.
- Session (1.44 MP, 5 heavy passes): cold ≈ 2.2 s; identical look ≈ 0.4 ms; opacity change
  ≈ 50 ms and blend change ≈ 30 ms (no tool runs; ≈ 9 ms per Normal pass, 12–23 ms per
  other mode); strength change with Top ≈ 90 ms; editing an 'original' pass re-runs only
  that pass (its own render time). Slots: 8.6 MB per pass (+5.8 MB with alpha), plus the
  encoded source (8.6 MB) and up to `maxOutputs` composites (17 MB each).

### Compatibility

- Version 1 looks, `.cfxlook` / `.gfxrlook` files and v1 XMP records load everywhere
  (normalized to one pass); single-pass looks render exactly as before.
- **Older builds** reading a version 2 look (a My Look, a `.cfxlook` file, a document
  record re-edited by an older plugin) see an **empty look**: their `normalize` reads
  only `tools`, so they keep the name and strength, drop every pass and the Top group,
  and give no warning. Their import dialogs reject v2 files (no `tools` array; 0.1.x also
  rejects the `chimerafx.look` format). Re-editing a v2 layer with an older plugin opens an
  empty look; applying it would replace the layer with an unchanged copy of its source.

## Testing

`npm test` builds the engine and runs `tests/*.test.mjs` (`node:test`, no
dependencies). `tests/_load.mjs` loads the bundle and provides `makeScene()`;
`CFX_ONLY=20-color.js` loads only that tool file (plus the core) from source.
`tests/fixtures/reference-looks.js` holds 48 realistic multi-tool chains (the former
built-in presets: `{ name, category, notes, strength?, tools: [{ type, stage?,
params? }] }`, only non-default params listed, original names). Together they use
every tool, and `tests/reference-looks.test.mjs` renders them all: no NaN at any step,
preview ≈ final, no two alike. A new tool needs a use in a reference look.
`tests/passes.test.mjs` covers look format v2 and compositing (normalization and round
trips, pass and chain helpers, 'original' vs 'previous', every blend mode against known
values, HDR, alpha, the version 1 fast path, Session slots, async progress / cancel /
`opts.original`, .cube, and stacking a saved look with `passesFromLook` /
`addLookAsPasses`); `tests/top.test.mjs` covers the Top stage and the flatten step.
`tests/lut-library.test.mjs` pins every built-in LUT (`id@v` golden values, names, cubes),
`tests/pick.test.mjs` the pick hints and `LS.pick`, and `tests/core.test.mjs` the core
(color math, LUTs and `.cube` files, blur, sessions, normalize and names).
