# ChimeraFX native: the render core and the After Effects effect

This folder holds the native renderer, written in C++ for hosts that can't run the Studio's JavaScript on their frames.

- `core/`: the native render core.
- `cli/cfx-render`: a command-line renderer for tests and benchmarks.
- `ae/`: the After Effects effect.

A later Final Cut Pro FxPlug can share the same core. See [docs/HOSTS.md](../docs/HOSTS.md) for what each app supports.

## How it works

The JavaScript engine (`dist/chimerafx-engine.js`) is the only implementation of the look format and the color tools. Native code renders the frames.

1. **Compile, once per look and frame size.** The engine runs inside macOS's built-in JavaScriptCore (`core/cfx_engine_jsc.cpp`, `core/bridge.js`). It:
   - reads and normalizes the `.cfxlook` file;
   - resolves built-in LUTs;
   - compiles the look exactly as the Studio does;
   - bakes every run of color tools into a 65³ 3D LUT.

   The result is a render plan: passes, blend modes, opacities, Top, Strength, and steps.
2. **Render, every frame** (`core/cfx_plan.cpp`), in native code:
   - decodes 8, 16 and 32-bit pixels, RGBA or ARGB, straight or premultiplied, sRGB or linear;
   - applies the LUTs with the engine's shaper and tetrahedral interpolation;
   - composites the passes in display space with Photoshop's formulas;
   - runs the flatten/Strength step and Top;
   - runs the spatial tools that have native ports;
   - encodes with the strength blend and the engine's dither.

   Spatial tools without a port run in the engine, on the same buffers, so every look renders completely.

Every port reproduces its JavaScript counterpart operation by operation. The aim is identical results, not results that are merely close, and the tests check them bit for bit. The rules (see `core/cfx_js.h`):
- Data the engine keeps in a `Float32Array` is `float` here, and is rounded to float exactly where the engine stores it.
- Arithmetic is `double`, as in JavaScript. In C++, `float + float` is computed in float, so every float that takes part in arithmetic is converted to double first.
- The engine's evaluation order: `a + b + c` is `(a + b) + c`.
- No fused multiply-adds (`-ffp-contract=off`).
- The same loop order wherever values are accumulated.
- Math functions come from macOS's libm. `exp`, `log`, `cbrt`, `atan2`, `sin` and `cos` differ from V8's in the last bit of a double for a few percent of arguments, but every port stores those results as floats, where none of 200,000 test arguments differed.

Threads (`core/cfx_parallel.h`) never change a result:
- Horizontal passes split the rows, and vertical passes split the columns, which each run top to bottom.
- Sums into a grid cell (bright-pass splats, block moments) are gathered by the band that owns the cell's row, in the engine's order.
- Renders with 1 thread and with all threads are bit-identical.

| | Native | In the JS engine (for now) |
|---|---|---|
| Color tools, built-in LUTs, camera log, `.cube` | LUT application (baked by the engine) | Baking (once per look) |
| Passes, blend modes, Strength, Top | Yes | |
| Spatial tools | Film Grain, Vignette, Glow, Diffusion, Halation, Clarity, Skin Smoothing, Sharpen, Edge Softness, Swing-Tilt | Spot Exposure, Graduated Filter, Star Filter, Shutter Streak, Lens Distortion, Chromatic Aberration, Light Leak, Letterbox |
| Blurs (`LS.blur`) | All of `engine/src/core/30-blur.js` (`core/cfx_blur.cpp`) | |

**The ports:**
- `cfx_tool_grain.cpp`: Film Grain.
- `cfx_tool_vignette.cpp`: Vignette.
- `cfx_tool_optics.cpp`: Glow and Diffusion, with the bright-pass extraction, pyramid halo blur and row upsampler of `40-optics.js`.
- `cfx_tool_halation.cpp`: Halation.
- `cfx_tool_finishing.cpp`: Clarity, Skin Smoothing and Sharpen, with the guided filter of `60-finishing.js`.
- `cfx_tool_lens.cpp`: Edge Softness and Swing-Tilt, with the variable blur of `50-lens.js`.

**Speed** on an Apple M4 Max (14 cores), per tool on a 1920 × 1080 frame, default settings. The native times are `cfx-render`'s per-step times. "In the engine" is the same tool run in JavaScriptCore inside `cfx-render` (`--js-only`), which is what After Effects ran before the port.

| Tool | Native | Native, 1 thread | In the engine | Node |
|---|---|---|---|---|
| Glow | 4 ms | 20 ms | 31 ms | 47 ms |
| Diffusion | 7 ms | 42 ms | 66 ms | 96 ms |
| Halation | 2.4 ms | 13 ms | 27 ms | 40 ms |
| Clarity | 4 ms | 25 ms | 35 ms | 53 ms |
| Skin Smoothing | 7 ms | 48 ms | 91 ms | 141 ms |
| Sharpen | 2.1 ms | 10 ms | 22 ms | 32 ms |
| Edge Softness | 4.3 ms | 30 ms | 60 ms | 100 ms |
| Swing-Tilt | 4.8 ms | 29 ms | 66 ms | 97 ms |

Native code is 8–14 times faster than the engine in JavaScriptCore with all threads, and 1.4–2.3 times faster on one thread. With multi-frame rendering, After Effects renders several frames at once, so a frame gets fewer threads.

**Whole frames.** A 1080p look with exposure, contrast, Clarity, Halation, Diffusion, teal/orange, Sharpen and grain renders in 34 ms per frame. With those spatial tools in the engine it took 226 ms, and the Node engine takes 740 ms. A 2-pass look with color tools, grain and vignette renders in 40 ms at 1080p (Node: 850 ms) and 165 ms at 4K (Node: 3.2 s).

Baking the LUTs takes about 140 ms once per look. A tool that still runs in the engine costs what it costs in JavaScriptCore, for example Chromatic Aberration at 78 ms and Lens Distortion at 54 ms per 1080p frame.

## Build

You need Apple's Command Line Tools (clang, Rez, codesign) and CMake. Xcode isn't needed, and Ninja is optional.

```bash
npm run native:build
```

This builds the engine bundle, then `native/build/libcfxcore.a`, `native/build/cfx-render` and, when the After Effects SDK is found, `native/build/ae/ChimeraFX.plugin`. The SDK is looked for in `~/Developer/AfterEffectsSDK`; to use another folder, pass `-DAE_SDK_ROOT=/path` to the first `cmake` command. The SDK is Adobe's download (developer.adobe.com/after-effects; it needs an Adobe ID) and stays outside this project.

`cfx-render` is signed ad hoc with the `allow-jit` entitlement. Without it, JavaScriptCore runs with no JIT and compiling a look is about 10× slower. After Effects has that entitlement itself.

## Test

```bash
npm run native:test
```

[native/test/compare.test.mjs](test/compare.test.mjs) renders the same frames through the engine in Node (the reference, rendered as the Photoshop plugin renders) and through `cfx-render`, then compares them code value by code value. The test passes at 2 code values on the 8-bit scale.

**Looks:**
- the 48 reference looks from `tests/fixtures`;
- grain and vignette variants, including both grain noise regimes;
- the blur family: 20 looks with variants of every ported tool. The variants reach every pyramid level, the splatting grids, the full-resolution and block guided-filter grids, and the level ladders of the variable blurs;
- the blur family in passes and Top, and with color tools and grain;
- multi-pass stacks using every blend mode and both pass sources;
- Top with Strength;
- built-in and camera-log LUTs;
- spatial tools that run in the engine.

**Frames:**
- 8-bit and 16-bit RGBA;
- 32-bit linear with alpha and values above white;
- After Effects' straight ARGB at 8, 16 and 32 bits;
- premultiplied ARGB;
- an odd-sized frame;
- reduced-resolution renders: a third and half size, for each tool of the blur family;
- a Strength multiplier.

**Current result:**
- 406 renders, worst difference 0.00 code values, 363 bit-identical.
- 186 of the 209 blur-family renders are bit-identical.
- The other 23 differ by 0.00 code values:
  - 22 are on the premultiplied 32-bit frame. Every look differs there, even one with no steps: un- and re-premultiplying rounds 1 float ulp differently from the test's own conversion, in partly transparent pixels. Spatial tools spread that to the pixels next to them.
  - One is on the 32-bit linear frame. Its color tools differ by 1 float ulp near zero, because their LUT is baked in JavaScriptCore, not in Node.
- Neither cause is in the ports: on raw images the ports are bit-identical (below).

**Two more tests compare float bits:**
- Every `LS.blur` function on raw buffers: 380 jobs (`cfx-render --blur`). Sizes run from 1 × 1 up, with 1, 3 and 4 channels, and sigmas on both sides of every switch.
- Every native tool on raw linear images: 324 jobs (`cfx-render --tool`). The images come with and without an alpha plane (frames always bring one), include noise with negative values, values far above 1 and NaNs, and run at full and reduced resolution.

Both are bit-identical. Separately, renders at 3840 × 2160 and 1920 × 1080 (32-bit linear with alpha) were checked bit-identical by hand.

**Checks on the test itself:**
- Every look must visibly change its frame.
- Ported tools must run natively, not fall back to the engine.
- A render with a different grain seed must be caught as a mismatch.
- Unreadable looks must be reported, not crash the renderer.

## cfx-render

```bash
native/build/cfx-render --look Look.cfxlook --in frame.cfxraw --out out.cfxraw [--strength 0.8] [--js-only]
native/build/cfx-render --batch jobs.json
native/build/cfx-render --inspect Look.cfxlook
native/build/cfx-render --blur jobs.json      # LS.blur functions on raw float buffers (tests)
native/build/cfx-render --tool jobs.json      # native spatial tools on raw linear images (tests)
```

**`.cfxraw` frames:**
- A 32-byte header: `CFXRAW1\0`, width, height, depth (8, 16 or 32), flags, full scale.
- Flags: 1 = ARGB, 2 = premultiplied, 4 = linear.
- Then the pixels, 4 channels each.

[test/lib.mjs](test/lib.mjs) reads and writes them. Every frame prints one JSON line with per-step timings, and steps that ran in the engine are marked `"native": false`. `--threads 1` runs everything on one thread. The `--blur` and `--tool` job formats are described at the top of [cli/cfx_render.cpp](cli/cfx_render.cpp).

**The JavaScript files** come from `--engine PATH` and `--bridge PATH`. Without them, `cfx-render` looks next to itself (`chimerafx-engine.js`, `bridge.js`, as in the Blender add-on's `bin/`), then where this checkout keeps them as seen from `native/build/` (`../../dist/chimerafx-engine.js`, `../core/bridge.js`). No path of the build machine is compiled in, so a built `cfx-render` can be shared.

## After Effects

**Install.** Run this after `npm run native:build`:

```bash
npm run native:install
```

It copies the plugin into a `ChimeraFX` folder inside After Effects' MediaCore plug-in folder (`/Library/Application Support/Adobe/Common/Plug-ins/7.0/MediaCore`). Only an administrator can write to that folder, so the first run prints a one-line `sudo mkdir … && sudo chown …` command instead: run it yourself to create a `ChimeraFX` folder there that your account owns. Every later build then installs without `sudo`. After any install, restart After Effects.

The plugin carries its own copy of the engine (`Contents/Resources/chimerafx-engine.js`), so engine changes reach After Effects only after `npm run native:build`, `npm run native:install` and a restart. Until then a look that uses new tools or params renders with the installed engine's defaults for them. For example, an engine from before 0.2.8 renders Chromatic Aberration's red/green/blue sliders at the default split.

**Use.**
1. Apply **Effect › ChimeraFX › ChimeraFX** to a layer or an adjustment layer.
2. Click **Load Look…** and choose a look exported from the Studio (**Look › Export look…**, `.cfxlook`). The button then shows the look's name.

The look is stored inside the effect, so the project doesn't need the file afterwards. Loading a look can be undone, and the look travels with copy/paste and effect presets.

**Controls.**
- **Strength**: multiplies the look's own Strength, like the Studio's.
- **Pixels**: how your frames are encoded.
  - **Display (sRGB)** is right for the usual project.
  - Choose **Linear light** in a 32 bpc project with *Linearize Working Space* on.

**Rendering.**
- SmartFX at 8, 16 and 32 bpc, with multi-frame rendering.
- 32 bpc keeps values above white through passes and Top.
- The effect renders the whole layer and places vignettes, grain and letterbox relative to it.
- Previews at half, third or quarter resolution look like the full render, scaled down.

**Log.** `~/Library/Logs/ChimeraFX/AfterEffects.log` records engine loading, loaded looks (with any warnings), compile times and the tools that ran in the engine, render times, and errors. On the first frame of each look it also checks whether After Effects handed it straight or premultiplied alpha. When a frame can't render, the layer passes through unchanged and the reason is logged.

**Checking After Effects' own frames.** `touch ~/Library/Logs/ChimeraFX/dump`, then make After Effects render a frame (change a value, or the time). The effect writes that frame's input, output, look and settings to a `dump-…` folder next to the log and removes the flag. Then:

```bash
node native/test/compare-ae-dump.mjs
```

This renders the same input through the engine in Node and compares it with the output, in code values. [test/make-samples.mjs](test/make-samples.mjs) writes sample looks and a test image to `native/test/samples`.

**Without the After Effects window.** `aerender`, After Effects' command-line renderer, renders a saved project in a separate After Effects process. That process quits when it's done, doesn't write preferences, and doesn't touch a running After Effects, which keeps the build it started with. With the dump flag set, the effect dumps the first frame it renders. Then compare it as above. To try another look without opening the project, [test/ae-swap-look.mjs](test/ae-swap-look.mjs) writes a copy of the project with the look replaced.

```bash
node native/test/ae-swap-look.mjs test.aep "native/test/samples/Bloom and Focus.cfxlook" swapped.aep
touch ~/Library/Logs/ChimeraFX/dump
"/Applications/Adobe After Effects 2026/aerender" -project "$PWD/swapped.aep" -comp "Comp name" -s 0 -e 0 \
  -renderSettings "Color Depth: 8 bits per channel; Resolution: Half" \
  -OMtemplate "TIFF Sequence with Alpha" -output "/tmp/cfx/frame_[#####].tif"
```

- The new look must fit in the space of the look saved in the project, so save the test project with a look at least as large.
- `-renderSettings` picks the bit depth (8, 16 or 32 bits per channel) and the resolution (Full, Half, Third, Quarter).
- In a comp that doesn't change over time, After Effects renders the effect only for the first frame and reuses it.

**Checked in After Effects 2026 (26.0) on 2026-12-04**, on the 1920 × 1080 test image:
- The effect loads, Load Look… works, and the look survives saving and reopening the project.
- Undo works, and the button label follows it.
- Stacked instances work.
- Dumped frames match the engine exactly (0.00 code values) in all of these cases:
  - 8, 16 and 32 bpc;
  - half resolution;
  - Strength at 70–80%;
  - "Five Soft Passes" (5 passes);
  - "Glow and Bars" (glow, chromatic aberration and letterbox running in the engine).
- Render times per 1080p frame:
  - 20–25 ms for color tools, grain and vignette;
  - 49 ms for five passes;
  - 168 ms with glow, chromatic aberration and letterbox in the engine;
  - 13 ms at half resolution.
- After Effects hands effects straight alpha: 36,800 half-transparent test pixels had color above alpha.

**The blur family, checked in After Effects 2026 (26.0) on 2026-12-04** on the same test image. The checks ran headless with `aerender` (above) and in the After Effects window after a restart, with the sample looks "Bloom and Focus" (all eight ported tools) and "Glow and Bars":
- The new build loads, the effect panel shows the look's name, and every tool of "Bloom and Focus" runs natively.
- Every dumped frame is bit-identical to the engine (no value differs) in all of these cases:
  - 8, 16 and 32 bpc;
  - half resolution at 8 and 32 bpc, and full resolution, in the viewer too;
  - the Project panel's 113 × 64 thumbnail, a render at 1/17 of the source size;
  - Strength at 70% and 85%;
  - "Glow and Bars", with native glow next to chromatic aberration and letterbox in the engine.
- Render times per frame for "Bloom and Focus":
  - 45 ms for 1920 × 1080 at 32 bpc in the viewer;
  - 48 ms at 8 and 16 bpc, and 65 ms at 32 bpc, for the first frame of a headless render;
  - 21–26 ms at half resolution.
- "Glow and Bars" takes 107 ms at 32 bpc, against 168 ms before, when glow ran in the engine.

## Milestones

1. **First light (done, 2026-12-04):**
   - the effect with the color pipeline, passes, Top, Strength, grain and vignette native;
   - everything else through the engine;
   - the comparison test;
   - loading in After Effects.
2. **Blur family native (done, 2026-12-04):**
   - `LS.blur` (`core/cfx_blur.cpp`);
   - glow, diffusion, halation, clarity, skin smoothing, sharpen, edge softness and swing-tilt;
   - all bit-identical to the engine in the tests;
   - checked in After Effects, headless and in its window: bit-identical at 8, 16 and 32 bpc and at reduced resolutions.
3. **The rest native:** lens distortion, chromatic aberration, star filter, shutter streak, light leak, gradient, spot exposure and letterbox.
   - Chromatic aberration has had per-channel `red`/`green`/`blue` params since 0.2.8; port the per-channel loop in `engine/src/tools/50-lens.js`.
   - Old looks' `balance` needs no native code: native tools get their params after the engine's `normalize`, which already runs the tool's `upgrade` hook.
4. **After Effects polish:**
   - an "Edit in Studio" round trip;
   - speed;
   - Premiere Pro;
   - an installer;
   - Developer ID signing and notarization, only for sharing the plugin with others.
5. **Final Cut Pro:** an FxPlug on the same core.

Using JavaScriptCore makes the core Mac-only. A Windows build would need an embedded JavaScript engine or ports of the color tools.
