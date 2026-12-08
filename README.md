# chimeraFX

<p align="center">
  <img src="docs/images/icon.png" width="160" alt="ChimeraFX icon">
</p>

<p align="center"><strong>A cinematic look builder for Photoshop, Photopea, After Effects, Blender and ArtCraft's apps.</strong></p>

ChimeraFX is part of the Chimera family of apps, by the author of
[Chimera](https://chimera.engineering).

![ChimeraFX Studio: saved looks in My Looks on the left, the live preview of a three-pass look in the middle, the controls of the selected Teal & Orange tool on the right, and the passes and the chain of tools along the bottom](docs/images/studio.jpg)

<sub>The screenshot shows the Studio's built-in sample scene.</sub>

**Before and after.** A header for Excision that ChimeraFX's author made in 2020: left of
the divider as it was made, right of it through a ChimeraFX look.

![Before and after: a divider sweeps across an Excision header, a cracked metal X held by chains with magenta shards and green lightning. Left of it the header as made, on a muted purple vortex; right of it the same image through a ChimeraFX look, with deeper blues and violets, richer magenta and green and a brighter glow](docs/images/excision-before-after.svg)

ChimeraFX (formerly GFXr) brings back the CS6-era way of grading: you stack tools along a
virtual camera, from the scene to the print, and see the result on a big live preview.
Then you apply the look to your layer, clip or render. One engine and one editor,
ChimeraFX Studio, run in every app:

| App | What you get | More |
|---|---|---|
| **Photoshop** 2025+ | A UXP plugin: the look on a new layer clipped to yours, at 8, 16 or 32 bit, with Re-edit Look | [Install](#install-in-photoshop), [use](#use-it-in-photoshop) |
| **Photopea** | The Studio as a Photopea plugin, hosted at <https://wo1fs-1fx.github.io/chimeraFX/> | [Photopea](#use-it-in-photopea) |
| **After Effects** 2026 (macOS) | A native effect that renders whole looks at 8, 16 and 32 bpc | [After Effects](#use-it-in-after-effects) |
| **Blender** 5.2+ (macOS) | A ChimeraFX node in the compositor, its look edited in the Studio | [docs/BLENDER.md](docs/BLENDER.md) |
| **ArtCraft**'s apps | PhotoCraft layers with Re-edit, an external editor for LightCraft and VectorCraft, an effect helper for EffectCraft | [docs/CRAFT.md](docs/CRAFT.md), [docs/EFFECTCRAFT.md](docs/EFFECTCRAFT.md) |
| **A browser** | The Studio on its own: open an image, grade it, export it | [Try it](#try-it-in-a-browser-no-photoshop-needed) |

It is an independent homage, written from scratch. It contains no code, presets,
names or artwork from any commercial product, and it is not affiliated with any of
them.

## Contents

- [Download](#download)
- [What's inside](#whats-inside)
- [Try it in a browser](#try-it-in-a-browser-no-photoshop-needed)
- [Using the Studio](#using-the-studio)
- [Install in Photoshop](#install-in-photoshop) and [use it in Photoshop](#use-it-in-photoshop)
- [Use it in Photopea](#use-it-in-photopea)
- [Use it in After Effects](#use-it-in-after-effects)
- [Use it in other apps](#use-it-in-other-apps): Blender, ArtCraft's apps, Final Cut Pro
- [Limits](#limits)
- [Project layout](#project-layout)

## Download

Ready-made builds are on the [Releases page](https://github.com/wo1fs-1fx/chimeraFX/releases),
from 0.2.7 on. Each release has these files:

| File | What it is |
|---|---|
| `ChimeraFX-<version>.ccx` | The Photoshop plugin, for Photoshop 2025 (26.0) or newer on macOS or Windows ([install](#install-in-photoshop)) |
| `ChimeraFX-AfterEffects-<version>-macOS.zip` | The After Effects effect, `ChimeraFX.plugin`, for After Effects 2026 on a Mac with Apple silicon ([install](#use-it-in-after-effects)) |
| `ChimeraFX-Blender-<version>.zip` | The Blender add-on, for Blender 5.2 or newer on a Mac with Apple silicon and macOS 13 or newer ([install](docs/BLENDER.md#install)) |
| `ChimeraFX-Craft-<version>-macOS.zip` | ChimeraFX Studio.app and the `chimerafx-craft` command, for ArtCraft's PhotoCraft, LightCraft, VectorCraft and linked images, on macOS 11 or newer; needs Node.js 20 or newer (on macOS 11 to 13.4: Node.js 22 from nodejs.org) ([install](docs/CRAFT.md#install)) |
| `ChimeraFX-EffectCraft-<version>.zip` | The EffectCraft effect helper: a `chimerafx` folder for EffectCraft's `helpers` folder; needs Node.js 20 or newer (on macOS 11 to 13.4: Node.js 22 from nodejs.org) ([install](docs/EFFECTCRAFT.md#install)) |
| `SHA256SUMS.txt` | The SHA-256 checksums of the files |
| `THIRD_PARTY_NOTICES.md` | What the builds hold that ChimeraFX didn't write: the Archivo font, under the SIL Open Font License |

Photopea needs no download: open <https://wo1fs-1fx.github.io/chimeraFX/photopea.html>.

**The builds aren't signed by a known developer.** Creative Cloud asks before installing the
`.ccx` (it isn't from the Adobe Marketplace). The Mac builds are signed ad hoc only (no Apple
Developer ID, not notarized), so macOS blocks ChimeraFX Studio.app the first time: open
**System Settings › Privacy & Security** (macOS 11 and 12: **System Preferences › Security &
Privacy › General**) and click **Open Anyway**. The After Effects plug-in
needs its quarantine flag removed (the install steps below do it). What you can check is that a
download is exactly the file the release lists: in the folder you downloaded to, run
`shasum -a 256 -c SHA256SUMS.txt --ignore-missing`.

**Build them yourself:** `npm run release` (on a Mac with Apple silicon, the After Effects SDK,
Apple's Command Line Tools and CMake) builds the same files into `dist/release/v<version>/` and
checks that none of them holds a path of your Mac, and that none of their programs is built for a
newer macOS than ChimeraFX supports (11 for ChimeraFX Studio.app, 13 for the After Effects plug-in
and the Blender add-on's renderer).

```
Subject  →  Matte  →  Lens  →  Camera  →  Post
(scene)     (filters    (optics)  (film,      (lab, grading,
             in front)            sensor)      finishing)
```

## What's inside

- **40 tools in 6 groups**:
  - **Light & Tone**: exposure, contrast, levels, curves, highlight rolloff, fade, spot exposure.
  - **Color**: saturation, warm/cool, three-way color wheels, HSL range, teal & orange, split tone, tint, photo filter, duotone, black & white.
  - **Film**: film stock, film print, bleach bypass, LUTs (21 built-in creative LUTs and 10 camera log to Rec.709 conversions, previewed on your image, or your own `.cube` files), film grain, two-strip.
  - **Optics**: diffusion, glow, fog, graduated filter, star filter, shutter streak, halation, light leak.
  - **Lens**: vignette, edge softness, swing-tilt, lens distortion, chromatic aberration.
  - **Finishing**: clarity, skin smoothing, sharpen, letterbox.
- **My Looks**, the left panel, holds only your own saved looks: ChimeraFX ships no
  ready-made presets, so the library is yours. Each look is previewed on your own image.
  - **Save look** (or ⌘/Ctrl+S) keeps the current look, every pass and Top included.
  - Folders (a card's **Move to folder…** › **New folder…**), and a search over names,
    folders, notes, the pass names you gave and the tools a look uses ("grain").
  - Click a card, or drop it on the image, to load it. Drag it onto the passes to stack it.
  - A card's menu (right-click, "…" or Shift+F10): Load, Stack on current look, Rename…,
    Update with current look, Duplicate, Move to folder…, Export look…, Delete….
  - "…" › **Export all looks…** / **Import looks…** move the whole library, folders
    included, as one `.cfxlooks` pack.
- **Passes**: stack layers of effects over your image, each with its own **opacity**,
  **blend mode** and **source** (the original image or the passes below), like layers in
  Photoshop. For five looks at 50% each over the original, pick five saved looks from the
  **+** menu of the **Passes** panel: each comes in on top at half its strength (50% for a
  look saved at 100%), and its Opacity slider sets its share. **Save look** keeps the whole
  stack as one look. Stacking that saved stack into another look brings it in as itself at
  half strength: exactly for passes that read the original with Normal blend, closely for
  the others.
- **Top**: the zone at the right end of the chain, above everything else. It takes any
  tool, whatever its group, and applies it to the finished look at full strength (Strength
  doesn't fade it), so a letterbox stays black and grain sits over every pass.
- **31 built-in LUTs**: 21 creative looks and 10 camera log to Rec.709 conversions. A LUT
  tool's **Browse…** shows them all on your own image (search, categories, click through
  them); the **LUTs** group in Tools adds one in a click. **Load .cube…** takes your own,
  and **Export…** saves any LUT as a `.cube` for other apps.
- **Color picker and eyedroppers**: every color control opens a picker (saturation and
  brightness square, hue strip, hex, RGB and HSB fields, your last 12 colors, an
  eyedropper). Hue sliders, the three-way wheels and Warm / Cool's **White balance** pick
  from the image; `I` starts the selected tool's main pick.
- **ChimeraFX Studio**, the full-screen editor, in the Chimera look it shares with
  ChimeraLink (graphite and silver, the 8-bit LED dot mark, and one accent: orange):
  - My Looks, the tool library, the pass panel and the chain of the active pass, with Top
    at its end;
  - color wheels, a curve editor and on-image handles;
  - Before / Split / After views;
  - waveform, RGB parade, vectorscope and histogram;
  - undo/redo, look import/export (`.cfxlook`) and `.cube` LUT export.
- **Engine**: 32-bit float, linear light. Color tools are baked into 3D LUTs. Spatial
  tools are resolution independent, so the full-size render looks like the preview.

## Try it in a browser (no Photoshop needed)

Requires Node.js 20 or newer. There are no dependencies to install.

```bash
npm run build
```

```bash
npm run serve
```

Then open http://127.0.0.1:4317/ui/index.html. The Studio starts on a built-in sample
scene. You can open, drop or paste your own image, and export the result as PNG or JPEG
at full resolution. To try the Photoshop flow against a built-in stand-in for the
plugin, add `?host=photoshop` to the URL.

Or skip the build: the hosted copy, <https://wo1fs-1fx.github.io/chimeraFX/>, runs the
same Studio in your browser and opens on a photo, “Golden Eagle Hunters of Mongolia” by
[David Baxendale](https://www.flickr.com/photos/david_baxendale/15887819356)
([CC BY-ND 2.0](https://creativecommons.org/licenses/by-nd/2.0/)). The photo may be shared
only as it is, so keep what you build on it to yourself; open your own image to share
the result.

## Using the Studio

Add tools from **Tools** (click one, or drag it onto a stage of the chain at the bottom),
select a chip to tune it in **Controls**, and stack passes in the **Passes** panel at the
bottom left. The main keys (⌘ on a Mac, Ctrl elsewhere; the one-letter keys don't fire
while you type in a field):

| Key | What it does |
|---|---|
| ⌘/Ctrl+S | Save the current look to My Looks |
| ⌘/Ctrl+Z, Shift+⌘/Ctrl+Z (or Ctrl+Y) | Undo, redo |
| Delete, ⌘/Ctrl+D, `E` | Remove, duplicate, turn off or on the selected tool |
| `I` | Pick the selected tool's main color from the image (Esc cancels) |
| `\` (hold) | Show the original |
| `F`, `1`, `+` / `-` | Fit, 100%, zoom in / out |
| ⌥/Alt+`]`, ⌥/Alt+`[` | Edit the pass above / below |
| ⌘/Ctrl+O, Shift+⌘/Ctrl+E | Open an image, export a PNG (in a browser) |

In the My Looks and Tools search fields, Esc clears, ↓ moves to the first result and Enter
loads or adds it. Every action, with the keys of pass rows, cards and chips, is in
[ui/README.md](ui/README.md#using-it).

## Install in Photoshop

ChimeraFX is a UXP plugin for **Photoshop 2025 (26.0) or newer**, on macOS or Windows.

1. Download `ChimeraFX-<version>.ccx` from the [Releases page](https://github.com/wo1fs-1fx/chimeraFX/releases),
   or build it: `npm run package` creates `dist/ChimeraFX-<version>.ccx` (the version comes
   from `package.json`).
2. Double-click the `.ccx`. Creative Cloud warns that the plugin doesn't come from the
   Adobe Marketplace; confirm to install it. You can also use Adobe's installer agent
   (see [docs/PHOTOSHOP.md](docs/PHOTOSHOP.md#installing)).
   If Creative Cloud says "Couldn't install plugin… Error code -2", copy the `.ccx` to a
   folder whose path doesn't contain the letters "BL" (Creative Cloud garbles them),
   such as Downloads, and open it from there.
3. Restart Photoshop if it was open (not needed when updating from GFXr or an earlier
   ChimeraFX: the update loads live). ChimeraFX appears under **Plugins › ChimeraFX**.

To remove it, use Creative Cloud › Plugins › Manage plugins.

**Upgrading from the GFXr name:** install the new `.ccx` over it; your looks, settings,
documents and look files carry over. If the Plugins menu still says GFXr afterwards (what
Adobe's command-line installer leaves: it adds the new version beside the old one), keep a
copy of the plugin's data, remove GFXr, put the copy back and install again
([how](docs/PHOTOSHOP.md#upgrading-from-gfxr)).

**Going back to GFXr 0.1.5:** the build keeps older installers such as
`dist/GFXr-0.1.5.ccx`, but 0.1.5 can't read the looks 0.2 has saved and overwrites them.
First keep a copy: My Looks › … › Export all looks… (only 0.2 can import it back)
([how](docs/PHOTOSHOP.md#going-back-to-gfxr-015)).

## Use it in Photoshop

1. Open an RGB document and select a pixel layer. With a text, adjustment or empty
   layer selected, ChimeraFX works on all visible layers instead.
2. Choose **Plugins › ChimeraFX › Open ChimeraFX Studio…** (or the button in the ChimeraFX panel).
3. Build a look (or load one of your saved looks), then click **Apply**.

ChimeraFX renders the look at full resolution (8, 16 or 32 bit) onto a new layer named
**ChimeraFX · <look name>**, directly above your layer. The whole apply is one Undo step.

- **Clipped to your layer.** Unless your layer is the Background, the ChimeraFX layer is a
  clipping mask on it. Your layer's soft edges, blend mode (a Screen flare stays
  Screen), opacity and mask still apply, exactly once. If your layer is itself
  clipped to another layer, the look joins that clipping group instead, and your
  layer's own blend mode, opacity and mask don't carry over (the panel says so).
- **Framed to the canvas**, like a Photoshop filter: a vignette or letterbox on a
  cut-out sits where it would on the whole picture, and grain and glow have the same
  size on every layer.
- **Strength** becomes the layer's opacity, so you can still dial it in afterwards.
  Turn off "Strength as layer opacity" in the panel to bake it into the pixels instead.
  A look with tools in **Top** (applied above everything else, at full strength) bakes a
  strength below 100% into the pixels, since a layer's opacity would fade Top too.
- **Passes in one layer.** By default a stacked look's passes are baked into the one
  ChimeraFX layer, each at its own opacity and blend mode. Change them with Re-edit Look.
- **Passes as separate layers.** Turn on **Pass layers** beside Apply in the Studio (or
  "Passes as separate layers" in the panel, which Apply Last Look and the recent looks use)
  to get one layer per pass instead, like a stack of looks built by hand: each pass layer
  has its pass's opacity and blend mode and is clipped to your layer. Below 100%, the
  strength is **Original · <look name>** above the passes: your layer's own pixels at the
  rest of the opacity (Strength 80% → 20%), which fades every pass together. Tools in Top
  get a layer of their own, **Top · <look name>**, on top at 100%; it shows the passes as
  they were applied, so after changing them in the Layers panel, Re-edit Look redraws it.
  Tweak the pass layers' opacities, blend modes, order and eyes in the Layers panel:
  Re-edit Look starts from what the Layers panel shows, and Apply replaces only the layers
  ChimeraFX made (layers you add between them, and masks you add to them, stay). There is
  no group, because Photoshop can't clip one to your layer. 32-bit documents always get one
  layer, since Photoshop blends 32-bit layers in linear light
  ([details](docs/PHOTOSHOP.md#passes-as-separate-layers)).
- **Re-edit Look**: select a ChimeraFX layer (for separate layers: any of its layers) and
  click Re-edit Look in the panel, or choose
  **Plugins › ChimeraFX › Re-edit ChimeraFX Look…** (works with the panel closed). The Studio
  reopens with that look, starting from the layer's current opacity, and Apply
  re-renders it from the original layer into the same layer (a name you gave the layer
  is kept). The look is saved inside the document, so this still works after closing
  and reopening the PSD.
- **Apply Last Look** (panel button or Plugins menu) applies your last look in one
  click. The panel also lists recent looks. With a ChimeraFX layer selected, a new look
  starts from that layer's original pixels and lands just above it (above the whole look,
  for separate layers), so you can stack alternatives without grading a grade.
- **Use all visible layers** renders from a merged copy of everything visible instead of
  only the selected layer. Re-editing such a look uses only what is under it.

## Use it in Photopea

ChimeraFX Studio also runs as a plugin in [Photopea](https://www.photopea.com), the free
browser-based editor. It is hosted at <https://wo1fs-1fx.github.io/chimeraFX/>: open
<https://wo1fs-1fx.github.io/chimeraFX/photopea.html>, bookmark **Open Photopea with
ChimeraFX**, open Photopea through that link, and click **ChimeraFX** in its plugin bar.
(To host your own copy or publish an update, `npm run photopea -- https://<you>.github.io/<repo>/`
writes a ready folder and prints the link.) **Apply to Photopea** renders the look at full
resolution as a new layer **ChimeraFX · <look>** (clipped to the selected layer, strength
as opacity); the panel stays open, so each further Apply adds another pass. As in
Photoshop, a look with tools in Top and a strength below 100% is applied with its strength
baked in, at 100% layer opacity, because the layer opacity would fade Top too. Setup,
details and limits: [docs/PHOTOPEA.md](docs/PHOTOPEA.md).

The repository was called `chimerafx` until 2026-12-05. GitHub Pages addresses follow the
repository's name, so the old address (`…github.io/chimerafx/`) no longer works: if Photopea
shows an empty ChimeraFX panel, add ChimeraFX again from the bookmark page above.

## Use it in After Effects

The **ChimeraFX** effect renders whole looks in After Effects 2026 on macOS: every tool, every
pass with its opacity and blend mode, Top and Strength, at 8, 16 and 32 bpc. The engine the
Studio runs (inside macOS's JavaScriptCore) reads the look and bakes its color tools; native
C++ renders the frames. Ten of the 18 spatial tools are native and match the engine bit for
bit; the other eight run in the engine, on the same frame.

```bash
npm run native:build
```

```bash
npm run native:install
```

The build needs Adobe's After Effects SDK (unpacked to `~/Developer/AfterEffectsSDK`),
Apple's Command Line Tools and CMake; Xcode isn't needed.

**From a release:** unzip `ChimeraFX-AfterEffects-<version>-macOS.zip`, then run this in
Terminal in the folder that holds `ChimeraFX.plugin` (`sudo` asks for your password once, to
make a ChimeraFX folder you own in After Effects' plug-in folder; later updates need no sudo):

```bash
D="/Library/Application Support/Adobe/Common/Plug-ins/7.0/MediaCore/ChimeraFX"
[ -w "$D" ] || { sudo mkdir -p "$D" && sudo chown "$(id -un)" "$D"; }
rm -rf "$D/ChimeraFX.plugin" && cp -R ChimeraFX.plugin "$D/" && xattr -dr com.apple.quarantine "$D/ChimeraFX.plugin"
```

Restart After Effects. Then apply **Effect › ChimeraFX › ChimeraFX**
to a layer, click **Load Look…** and choose a look exported from the Studio (**Look › Export
look…**). The look is saved in the project. Details:
[docs/HOSTS.md](docs/HOSTS.md#after-effects-native-effect) and [native/README.md](native/README.md).

## Use it in other apps

ChimeraFX was built as a Photoshop plugin. [docs/HOSTS.md](docs/HOSTS.md) explains what
works in other apps today, how to set it up, and what full support would take.

| App | Status | How |
|---|---|---|
| **Photoshop** 2025 (26.0)+ | Full support | The plugin (above), at 8, 16 or 32 bit, with Re-edit Look. Checked in Photoshop 2026 with 0.1.x and with 0.2.0 (passes, Top, built-in LUTs, drag and drop, Apply at 8 and 16 bit, Re-edit, a 2.2 MB look import), and passes as separate layers with 0.2.4 (8 and 16 bit, Re-edit from the Layers panel, back to one layer) ([details](docs/PHOTOSHOP.md#tested-in-photoshop-2026-272-macos-apple-silicon)) |
| **Photopea** | Works | The Studio as a Photopea plugin (above), hosted at <https://wo1fs-1fx.github.io/chimeraFX/>: every tool, pass and Top, as 8-bit layers, without Re-edit. Checked in Photopea's own plugin panel (2026-12-04) |
| **Blender** 5.2+ (macOS) | Works for stills | A **ChimeraFX** node in the compositor (`npm run blender`): **Edit Look…** renders a preview and opens the Studio on it, Apply stores the look in the node, and every render (F12) shows it, rendered by `cfx-render`. Not yet for animation renders ([docs/BLENDER.md](docs/BLENDER.md)) |
| **EffectCraft** (ArtCraft) | Works; checked in EffectCraft 0.26.0 (2026-12-05) | An effect helper with 39 effects: **ChimeraFX Look** applies a look exported from the Studio (passes, Top and built-in LUTs included), and every tool except Curves and LUT is an effect of its own ([docs/EFFECTCRAFT.md](docs/EFFECTCRAFT.md)) |
| **PhotoCraft** (ArtCraft) | Full looks; checked in PhotoCraft 0.23.1 (2026-12-05) | `npm run craft`, then `chimerafx-craft photocraft` (or **ChimeraFX Studio.app**; with PhotoCraft 0.23.1 ChimeraFX starts PhotoCraft itself so that it can connect): the Studio opens on the active layer and **Apply to PhotoCraft** adds "ChimeraFX · <look>" clipped to it, Strength as its opacity, one undo step, with Re-edit ([docs/CRAFT.md](docs/CRAFT.md#photocraft)) |
| **LightCraft**, **VectorCraft**, **FigCraft**, **DesignCraft** (ArtCraft) | Full looks on image files; checked in LightCraft 0.22.0 (the others follow their sources) | **ChimeraFX Studio.app** as the external editor: LightCraft's Edit in Other Editor (16-bit TIFF), VectorCraft's Edit Original, linked images. Apply writes the look into the file ([docs/CRAFT.md](docs/CRAFT.md)) |
| **After Effects** 2026 (macOS) | Full looks, built from source (first version); checked in After Effects 2026 (2026-12-04) | The native effect ([above](#use-it-in-after-effects)): every tool, pass, Top and Strength at 8, 16 and 32 bpc, bit-identical to the engine; 10 of the 18 spatial tools native so far ([native/README.md](native/README.md)) |
| **Final Cut Pro**, **FilmCraft** (ArtCraft) | Color only, today | **Look › Export .cube (33)…** in the Studio, loaded into the app's LUT effect (FilmCraft: Lumetri Color › Creative › Look, Intensity as Strength), its amount set as the export message says: color tools only (standard `.cube` files, not yet tried in these apps) ([docs/HOSTS.md](docs/HOSTS.md#full-support-in-after-effects-final-cut-pro-and-photocraft), [docs/CRAFT.md](docs/CRAFT.md#colour-only-cube-luts)) |

## Limits

- **Not a Smart Filter.** Photoshop's modern plugin system (UXP) can't add entries to
  the Filter menu, so the look lives on its own layer and Re-edit Look stands in for
  double-clicking a Smart Filter. A native C++ filter could add real Smart Filter
  support. That needs Adobe's Photoshop SDK and code signing, and is a possible next
  phase.
- **RGB documents only.** CMYK, Lab, grayscale and indexed documents are refused with a
  message. Color math assumes sRGB primaries; other RGB profiles work, but hues can
  shift slightly.
- **Large files.** The final render runs on the CPU. In Photoshop 2026 on an Apple
  Silicon Mac, a 9 MP photo took 2–3 seconds and a 36 MP photo about 10 seconds with
  heavy looks; Photoshop's memory rose by about 0.5 GB during the 36 MP render. Above
  about 50 MP, memory gets tight. A stacked look takes about the sum of its passes' render
  times and roughly 0.4–0.5 GB more memory at 36 MP in 8 or 16 bit, about 1 GB more in
  32 bit (from the engine's own measurements, not yet checked in Photoshop).
- **Studio preview colors.** The preview treats pixels as sRGB, so on Display P3,
  Adobe RGB or ProPhoto documents it looks a little less saturated than Photoshop does
  (the applied layer is correct). On 32-bit documents the preview is clipped at white,
  while the final render keeps values above it.
- **Closing the Studio without Apply** (Cancel or the close button) discards the unsaved
  look. In Photoshop, Esc first cancels what is open (an eyedropper pick, a popup, a
  search); with nothing open it closes the Studio, but if the look has changes you haven't
  applied it asks first ("Close without applying?", with Keep editing as the default).
- **Lens Distortion on a cut-out** distorts what is inside the cut-out but not its
  outline, because the ChimeraFX layer is clipped to the original layer.
- **My Looks in a browser or Photopea** lives in the page's storage, which browsers cap at
  about 5 MB. A look that uses your own `.cube` LUT carries the whole cube (about 2.2 MB
  for a 65-point one), so a few of those fill it; a save that doesn't fit is undone and
  explained. Keep such looks as files (Look › Export look…). Where the browser refuses
  that storage (Photopea in a private window, or with site data blocked), My Looks keeps
  looks for the session only and says so. In Photoshop, My Looks lives in the plugin's own
  file store.

## Project layout

| Path | What |
|---|---|
| `engine/src/` | Look engine: color math, pipeline, LUTs, tools ([docs/ENGINE.md](docs/ENGINE.md)) |
| `ui/` | ChimeraFX Studio, plain HTML/CSS/JS ([docs/UI.md](docs/UI.md), [ui/README.md](ui/README.md)) |
| `native/` | The native render core (C++), `cfx-render` and the After Effects effect (`npm run native:build`, [native/README.md](native/README.md)) |
| `photoshop/` | UXP plugin: manifest, panel, Photoshop I/O, Studio bridge ([docs/PHOTOSHOP.md](docs/PHOTOSHOP.md)) |
| `photopea/` | Photopea plugin descriptor, bookmark builder and test harness; `npm run photopea` ([docs/PHOTOPEA.md](docs/PHOTOPEA.md)) |
| `effectcraft/` | ChimeraFX effects for EffectCraft, an external effect helper (`npm run effectcraft`, [docs/EFFECTCRAFT.md](docs/EFFECTCRAFT.md)) |
| `blender/` | The Blender add-on: the ChimeraFX compositor node, the server the Studio talks to, and its tests (`npm run blender`, [docs/BLENDER.md](docs/BLENDER.md)) |
| `craft/` | ChimeraFX for ArtCraft's Craft apps: the bridge the Studio talks to, PhotoCraft over its control channel, image files for LightCraft and linked images, PNG/TIFF (`npm run craft`, [docs/CRAFT.md](docs/CRAFT.md)) |
| `docs/` | Specs and guides: [ENGINE](docs/ENGINE.md), [UI](docs/UI.md), [PHOTOSHOP](docs/PHOTOSHOP.md), [PHOTOPEA](docs/PHOTOPEA.md), [EFFECTCRAFT](docs/EFFECTCRAFT.md), [CRAFT](docs/CRAFT.md) (ArtCraft's apps), [HOSTS](docs/HOSTS.md) (other apps) and [RESEARCH-NOTES](docs/RESEARCH-NOTES.md) |
| `scripts/` | `build`, `serve`, `package`, `icons`, `photopea` (the folder to host for Photopea), `build-effectcraft` (the EffectCraft helper), `build-blender` (the Blender add-on), `build-craft` (the Craft bridge and ChimeraFX Studio.app) and `before-after` (the README's animated before and after) |
| `tests/` | `node:test` suites: engine, every tool, the built-in LUTs, 48 reference looks (`tests/fixtures/`), passes and Top, the UI (headless, with a small fake DOM), the plugin against a simulated Photoshop, the Photopea host against a fake Photopea, the Blender host against a fake add-on server and the add-on inside Blender (skipped without Blender 5.2+), the EffectCraft helper against a mock EffectCraft, the Craft bridge and PhotoCraft route against a stand-in PhotoCraft, PNG/TIFF and the file editor, and the rename guard and frozen identifiers |
| `dist/` | Build output, not in the repository: `chimerafx-engine.js`, `builder/` (Studio), `plugin/` (unpacked plugin), `.ccx`; `web/` (`npm run photopea`; this project's copy is a checkout of the `gh-pages` branch, which GitHub Pages serves), `effectcraft/` (`npm run effectcraft`), `craft/` with `ChimeraFX Studio.app` (`npm run craft`), and `blender/` with `ChimeraFX-Blender-<version>.zip` (`npm run blender`) |

Run all tests with `npm test`. It builds first, then runs every suite in `tests/`.

[docs/RESEARCH-NOTES.md](docs/RESEARCH-NOTES.md) covers the history ChimeraFX pays homage
to, and the naming rules that keep it original.
