# ChimeraFX in other apps

ChimeraFX was built as a Photoshop plugin. This page explains what works in other image
and video apps today, how to set it up, and what would be needed for full support where it
doesn't exist yet. Last checked: December 2026.

## At a glance

| App | Status | How | What carries over |
|---|---|---|---|
| **Photoshop** 2025 (26.0)+ | Full support | The UXP plugin ([PHOTOSHOP.md](PHOTOSHOP.md)), checked in Photoshop 2026 with 0.1.x and 0.2.0 (passes, Top, the built-in LUTs, Apply at 8 and 16 bit, Re-edit) | Everything, at 8, 16 or 32 bit, with Re-edit Look |
| **Photopea** | Works; checked in Photopea's own plugin panel | The Studio runs as a Photopea plugin, hosted at <https://wo1fs-1fx.github.io/chimeraFX/> ([PHOTOPEA.md](PHOTOPEA.md)) | Every tool, every pass and Top; 8-bit round trip; no Re-edit |
| **Blender** 5.2+ (macOS) | Works for stills; checked in Blender 5.2.2 on 2026-12-05 | A **ChimeraFX** compositor node, installed from `npm run blender`'s zip ([BLENDER.md](BLENDER.md)) | Everything (every tool, passes, Top, Strength), rendered by `cfx-render` on the frame after each render; Edit Look… opens the Studio on a preview render, Apply stores the look in the node. Not yet for animation or command-line renders |
| **EffectCraft** (ArtCraft) | Works; checked in EffectCraft 0.26.0 on 2026-12-05 | An effect helper with 39 effects: "ChimeraFX Look", plus one for every tool except Curves and LUT (38) ([EFFECTCRAFT.md](EFFECTCRAFT.md)) | Whole looks, every tool included (passes, Top and built-in LUTs too), as "ChimeraFX Look"; every tool except Curves and LUT also as a single effect |
| **After Effects** 2026 (26.0) | Full support, built from source (first version) | A native effect, **Effect › ChimeraFX › ChimeraFX** ([native/README.md](../native/README.md)); checked in After Effects 2026 on 2026-12-04. Or export the look as a `.cube` LUT | Everything (every tool, passes, Top, Strength) at 8, 16 and 32 bpc; the look is saved in the project |
| **Final Cut Pro** | Color only, today | Export the look as a `.cube` LUT | Color tools only |
| **PhotoCraft** (ArtCraft) | Full support; checked in PhotoCraft 0.23.1 on 2026-12-05 | The ChimeraFX bridge (`npm run craft`, then `chimerafx-craft photocraft` or ChimeraFX Studio.app) drives the open PhotoCraft over its control channel ([CRAFT.md](CRAFT.md#photocraft)). Or export the look as a `.cube` LUT | Everything (every tool, passes, Top, Strength) at 8 and 16 bit, as a layer clipped to the source with the strength as opacity, one undo step, Re-edit |
| **LightCraft**, **VectorCraft**, **FigCraft**, **DesignCraft** (ArtCraft) | Full support on image files; checked in LightCraft 0.22.0 on 2026-12-05 (the others follow their sources) | ChimeraFX Studio.app as the external editor (LightCraft's Edit in Other Editor, VectorCraft's Edit Original) or on linked images ([CRAFT.md](CRAFT.md)) | Everything, written into the image file (PNG, TIFF, JPEG on macOS) at its own depth, with the strength mixed in |
| **FilmCraft** (ArtCraft) | Color only | Export the look as a `.cube` LUT: Lumetri Color › Creative › Look, Intensity as the strength ([CRAFT.md](CRAFT.md#colour-only-cube-luts)) | Color tools only (FilmCraft has no plug-ins) |

"Color tools" are the tools that only change colors (exposure, contrast, curves, levels,
saturation, warm/cool, color wheels, HSL range, split tone, fog, film stock and print,
two-strip, LUTs…). Tools that look at neighboring pixels or at the position in the frame
can't live in a LUT: grain, glow, diffusion, halation, star filter, shutter streak, light
leak, vignette, letterbox, lens distortion, chromatic aberration, edge softness, swing-tilt,
graduated filter, spot exposure, sharpen, clarity and skin smoothing.

## Exporting a look as a LUT (After Effects, Final Cut Pro, PhotoCraft)

In ChimeraFX Studio choose **Look › Export .cube (33)…**. The Studio lists the tools a
LUT can't hold before it saves. Every pass, with its opacity and blend mode, and the color
tools in Top are baked into the one LUT. Stacked passes bake as closely as a single pass:
within a few code values of the Studio for everyday colors. Fully saturated colors at the
edge of the gamut can differ by more, as in any LUT, and most with a camera log conversion
(see [ENGINE.md](ENGINE.md), "Camera log to Rec.709").

**Strength.** The look's Strength is baked into the `.cube` only when the look has tools in
Top, because Top sits above the faded look and can't be faded afterwards. Otherwise the LUT
is the look at 100%: set the app's own amount (Lumetri's Intensity in After Effects, Mix in
Final Cut Pro, the Color Lookup layer's opacity in PhotoCraft) to the look's Strength. For
a look below 100%, the Studio's export message says which case it is: "Exported Grade_33.cube.
It’s the look at 100%: set the LUT’s amount to 80% (Color Lookup opacity, Lumetri Intensity
or Mix)." or "Exported Grade_33.cube. Strength 80% is included (the look has tools in Top):
keep the LUT at 100%." An empty look isn't exported ("Add a tool first: the current look is
empty.").

- The LUT expects sRGB / Rec.709 display values in and gives the same out. Values above
  white are clipped.
- Use the **33-point** file: After Effects' Apply Color LUT reads at most 64 points per side,
  so the 65-point file doesn't load there.
- A built-in LUT on its own can also be exported: select the LUT tool, then in **Controls**
  choose **Export… › Export .cube (33)…** (or **Export .cube (65)…**). A camera log
  conversion's cube expects log footage as its input and gives Rec.709 out.
- The files are standard 3D `.cube` LUTs (`TITLE`, `LUT_3D_SIZE`, `DOMAIN_MIN` /
  `DOMAIN_MAX`, then the table), but loading them in After Effects, Final Cut Pro and
  PhotoCraft has not been tried yet: the steps below follow each app's own instructions.

### After Effects

1. Select the layer (or an adjustment layer above your footage).
2. **Effect › Utility › Apply Color LUT** and choose the `.cube` file. Alternatively use
   **Lumetri Color › Creative › Look › Browse…**, whose Intensity slider works as a
   strength control: set it to the look's Strength unless the export message said the
   Strength is included (see [Strength](#exporting-a-look-as-a-lut-after-effects-final-cut-pro-photocraft) above).
3. In a linear or wide-gamut project, set the working space to sRGB / Rec.709 for this effect
   (or convert around it), because the LUT expects display values.

### Final Cut Pro

1. Add the **Custom LUT** effect (Effects › Color) to the clip or an adjustment layer.
2. In the inspector choose **LUT › Choose Custom LUT…** and pick the `.cube` file. Leave
   Input and Output on Rec. 709 for standard footage.
3. **Mix** works as a strength slider: set it to the look's Strength unless the export
   message said the Strength is included (see Strength above).

### PhotoCraft

Add a **Color Lookup** adjustment layer and load the `.cube` file. Its opacity works as
the strength: set it to the look's Strength unless the export message said the Strength
is included (see Strength above). For whole looks, use the ChimeraFX bridge instead
([CRAFT.md](CRAFT.md#photocraft)).

The other Craft apps (FilmCraft, LightCraft's LUT profiles, EffectCraft) are in
[CRAFT.md](CRAFT.md#colour-only-cube-luts).

## After Effects (native effect)

The **ChimeraFX** effect renders whole looks in After Effects: every tool, every pass with its
opacity and blend mode, Top and Strength. Under the hood, the ChimeraFX engine (the same
JavaScript the Studio runs, inside macOS's built-in JavaScriptCore) reads the look and bakes its
color tools once, and native code renders every frame. Ten of the 18 spatial tools are native
code: Film Grain, Vignette, Glow, Diffusion, Halation, Clarity, Skin Smoothing, Sharpen, Edge
Softness and Swing-Tilt. The other eight run in the engine, on the same frame. Native tools render
exactly what the Studio renders: the tests compare them bit for bit. Building, testing and the
design are in [native/README.md](../native/README.md).

```bash
npm run native:build
npm run native:install
```

The build needs Adobe's After Effects SDK (Adobe ID download, unpacked to
`~/Developer/AfterEffectsSDK`), Apple's Command Line Tools and CMake; Xcode isn't needed. The first
install asks you to run one `sudo` command that creates a `ChimeraFX` folder you own in After
Effects' plug-in folder; restart After Effects after every install.

**Use.** Apply **Effect › ChimeraFX › ChimeraFX** to a layer or an adjustment layer and click
**Load Look…** to choose a look exported from the Studio (**Look › Export look…**). The button
then shows the look's name. The look is stored in the project (the file isn't needed again),
loading one can be undone, and the effect travels with copy/paste and presets. **Strength**
multiplies the look's own Strength. **Pixels** says how the frames are encoded: Display (sRGB)
for the usual project, Linear light for a 32 bpc project with *Linearize Working Space* on.
Several instances can be stacked on one layer.

**Checked in After Effects 2026 (26.0) on 2026-12-04** on a 1920 × 1080 test frame:

- Frames dumped from After Effects match the JavaScript engine exactly (0.00 code values) at
  8, 16 and 32 bpc, at half resolution, with a 5-pass stack, and with tools that run in the
  engine (glow, chromatic aberration, letterbox in Top).
- About 20–25 ms per 1080p frame for color tools, grain and vignette (about 49 ms for five
  passes, 13 ms at half resolution). The tools that still ran in the engine cost what they cost
  in the Studio (168 ms for glow, chromatic aberration and letterbox). A look compiles once in
  about 0.3 s, or in milliseconds when its LUTs are already baked.
- After Effects hands effects straight (not premultiplied) alpha; the effect checks it on the
  first frame of each look and logs it in `~/Library/Logs/ChimeraFX/AfterEffects.log`.

**The blur family is native (milestone 2, 2026-12-04).** Glow, Diffusion, Halation, Clarity, Skin
Smoothing, Sharpen, Edge Softness and Swing-Tilt now take 2–7 ms each per 1080p frame, against
21–92 ms in the engine (`cfx-render` on an M4 Max). They were checked in After Effects 2026 the
same day, in its window and with its command-line renderer (`aerender`):
- Frames match the JavaScript engine bit for bit at 8, 16 and 32 bpc, at full and half
  resolution, and in the Project panel's thumbnail.
- A look with all eight tools renders a 1080p frame in about 45 ms in the viewer.
- "Glow and Bars" takes 107 ms instead of 168 ms.

Not done yet:
- native ports of the remaining spatial tools: Spot Exposure, Graduated Filter, Star Filter,
  Shutter Streak, Lens Distortion, Chromatic Aberration, Light Leak and Letterbox. They run in the
  engine: correct, but slower (for example, 78 ms for Chromatic Aberration per 1080p frame);
- an "Edit in Studio" button;
- Premiere Pro;
- Windows;
- Developer ID signing for sharing the plugin with other Macs (the build is signed for this Mac
  only).

## Photopea

The whole Studio runs inside Photopea as a plugin: open it from Photopea, build or load a
look, and **Apply to Photopea** adds a new layer named "ChimeraFX · <look>", clipped to the
source layer with the strength as its opacity. A look with tools in Top and a Strength below
100% is applied with its strength baked in, at 100% layer opacity, because the layer opacity
would fade Top too (as in Photoshop). Stacking several applies is supported, and so is a
look whose passes are stacked in the Studio.

This project's Studio is hosted at <https://wo1fs-1fx.github.io/chimeraFX/> (the `gh-pages`
branch of the public repository `wo1fs-1fx/chimeraFX`, GitHub Pages). To use it, open
<https://wo1fs-1fx.github.io/chimeraFX/photopea.html> and bookmark **Open Photopea with
ChimeraFX**: Photopea opens with a ChimeraFX button in its plugin bar. To host another copy
(or to publish an update), build the folder with its address:

```bash
npm run photopea -- https://<you>.github.io/<repo>/
```

This writes `dist/web/`. Publish that folder, then open the Photopea link the command prints
(or drop `chimerafx.json` onto Photopea). Details, the message protocol and the limits are in
[PHOTOPEA.md](PHOTOPEA.md).

Checked in Photopea's own plugin panel on 2026-12-04 (Chromium): the bookmark link adds the
ChimeraFX button, the hosted Studio opens in the panel and reads the document, and Apply adds
"ChimeraFX · <look>" clipped to the layer at the look's Strength as opacity (50% → 50%); a
second Apply stacks above the first. Photopea places the panel left of its plugin bar without
keeping it inside the window, so the panel is 1080 × 760 by default and the Studio fits
itself into the part that shows in smaller windows. Also tested through a relay page against
the live photopea.com (pixel-exact reads and applies). Pixels travel as 8-bit PNG, so 16-bit
Photopea documents come back as 8-bit layers.

## Blender

Blender's compositor only runs its own nodes, so the **ChimeraFX** node can't run the engine on
the pixels live. It is a group of Blender nodes that tone-maps its input (AgX, Filmic…), captures
that frame whenever Blender renders, and shows it with the look, which `cfx-render` renders from
the capture once the render is done; the compositor then runs again, so the Render window shows
the look. **Edit Look…** renders the frame at preview quality and opens the Studio on it (a page
served by the add-on on 127.0.0.1); **Apply to Blender** stores the look in the node. Because the
node does the tone mapping, the scene's view transform is set to Standard.

```bash
npm run native:build
npm run blender
```

Install `dist/ChimeraFX-Blender-<version>.zip` with **Edit › Preferences › Get Extensions › ⌄ ›
Install from Disk…**. Details, the server's protocol and the limits: [BLENDER.md](BLENDER.md).

Checked in Blender 5.2.2 on 2026-12-05 (Apple Silicon): the node's AgX with the scene on
Standard matches Blender's AgX view within 0.15 of an 8-bit code value; a look comes out of the
compositor within 0.3 code values of `cfx-render`, in background renders and after F12 in a
Blender window; Edit Look… rendered a half-size preview at the viewport's samples and put the
render settings back; Apply and Re-render worked from the Studio in a browser. Animation and
command-line renders don't get the look yet: the next step is to apply it to each frame file as
Blender writes it.

## EffectCraft

EffectCraft has no web panels, so the Studio itself can't run inside it. Instead, an
**effect helper** (a small Node program EffectCraft starts in the background) runs the
ChimeraFX engine on each frame and offers 39 effects in the **ChimeraFX** category:

- **ChimeraFX Look**: point it at a look file exported from the Studio (or paste the look
  JSON). Passes, Top and Strength all work, and the built-in LUTs travel inside the file.
- **ChimeraFX · <Tool>**: one effect for every tool except Curves and LUT (38), each with an
  Opacity slider, so you can stack passes at different strengths right in the timeline.
  Curves and LUT work inside a ChimeraFX Look.

Setup (macOS or Linux; needs Node.js 20+, on macOS 11 to 13.4 Node.js 22 from nodejs.org):

```bash
npm run effectcraft
```

Copy `dist/effectcraft/` into `~/Library/Application Support/EffectCraft/helpers/chimerafx/`
and choose **Effect › Scan for Effect Helpers**. Details are in [EFFECTCRAFT.md](EFFECTCRAFT.md).

The helper follows EffectCraft's published helper protocol (v0.26.0, unchanged on `main` as of
2026-12-05) and passes a test suite that drives it the way EffectCraft does. Checked in EffectCraft
0.26.0 on 2026-12-05: Scan for Effect Helpers found it and listed its 39 effects, and a ChimeraFX
Look on an imported image rendered what the helper's own math gives (9 of 819,840 values one step
off, from rounding) ([CRAFT.md](CRAFT.md#tested-in-the-apps)). Rendering runs on the CPU: about 0.15–0.7 s per 1080p frame depending on the look, so it suits stills and
short clips better than long timelines.

## ArtCraft's other Craft apps

PhotoCraft, LightCraft, FilmCraft, VectorCraft, FigCraft, DesignCraft and the rest of ArtCraft's
suite are covered in [CRAFT.md](CRAFT.md): a small local bridge (`npm run craft`) opens the
Studio on PhotoCraft's active layer and applies the look as a layer, and ChimeraFX Studio.app
edits image files for LightCraft's Edit in Other Editor, VectorCraft's Edit Original and linked
images.

## Full support in After Effects, Final Cut Pro and PhotoCraft

PhotoCraft now has it through the ChimeraFX bridge ([CRAFT.md](CRAFT.md#photocraft)); the table
keeps the native-plugin route for the record.


None of these apps can run a web page on their frames, so full support (grain, glow, lens
effects and so on, live in the timeline) needs a native plugin:

| App | What it takes | Notes |
|---|---|---|
| After Effects | Started: the native effect above ([native/README.md](../native/README.md)), with 10 of the 18 spatial tools native. Still to do: native ports of the other 8, an "Edit look…" button that opens the Studio, a check in Premiere Pro (which loads After Effects effects). | After Effects' new UXP plugins are still in beta and can only add panels, not effects. Distribution needs Apple Developer ID signing. |
| Final Cut Pro | An FxPlug 4 plugin (Swift/Metal), wrapped in a Motion template. | Needs Xcode, Final Cut Pro and Motion to build and test, plus Developer ID signing or the Mac App Store. |
| PhotoCraft | **Done another way (2026-12-05):** the ChimeraFX bridge drives the open PhotoCraft through its control channel, with the Studio in a browser window ([CRAFT.md](CRAFT.md#photocraft)). A WebAssembly filter plug-in would need the engine ported (to Rust, for example). | Its plug-ins take only number, checkbox and choice settings (no text, so no look) and process the image in bands with at most 256 px of overlap, so big glows and lens distortion could only be approximated. |

The plan, now under way in `native/`: one native core in C++ (LUT application, compositing and
the spatial tools) shared by the After Effects and Final Cut Pro plugins, with the JavaScript
engine compiling looks inside it (macOS JavaScriptCore) and kept as the reference, and the
Studio as the editor.
