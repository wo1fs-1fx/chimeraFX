# chimeraFX

<p align="center">
  <img src="docs/images/icon.png" width="160" alt="ChimeraFX icon">
</p>

<p align="center"><strong>A cinematic look builder for Photoshop, Photopea, After Effects, Blender and ArtCraft's apps.</strong></p>

ChimeraFX is part of the [Chimera](https://chimera.engineering) family of apps.

![ChimeraFX Studio in Split view, its divider sweeping across a header for Excision: left of it the header as made, right of it the same image through the look whose passes and tools fill the bottom of the window. My Looks is on the left and the Diffusion tool's controls on the right](docs/images/studio-before-after.svg)

ChimeraFX brings back the CS6-era way of grading with some new features: you can now stack
tools and looks as if they were layers, and adjust each pass's opacity right in the editor. The
same editor, ChimeraFX Studio, works in all of these apps:

| App | What you get | Start here |
|---|---|---|
| **Photoshop** 2025 or newer, Mac or Windows | The look on a new layer above yours, which you can re-edit any time | [Photoshop](#photoshop) |
| **Photopea**, free in your browser | The Studio as a Photopea plugin | [Photopea](#photopea) |
| **After Effects** 2026, Mac | A ChimeraFX effect for your layers | [After Effects](#after-effects) |
| **Blender** 5.2 or newer, Mac | A ChimeraFX node for your renders | [Blender](#blender) |
| **ArtCraft**'s apps, Mac (EffectCraft also on Linux) | PhotoCraft, LightCraft, VectorCraft and EffectCraft | [ArtCraft](#artcraft) |
| **Your browser** | Nothing to install: open an image, grade it, save it | [Try it now](#try-it-in-your-browser) |

ChimeraFX is an independent homage, written from scratch. It contains no code, presets, names
or artwork from any commercial product, and it isn't affiliated with any of them.

## Contents

- [Try it in your browser](#try-it-in-your-browser)
- [Download](#download)
- [Using the Studio](#using-the-studio)
- [Photoshop](#photoshop) · [Photopea](#photopea) · [After Effects](#after-effects) · [Blender](#blender) · [ArtCraft](#artcraft) · [Other apps](#other-apps)
- [Good to know](#good-to-know)
- [For developers](#for-developers)
- [License](#license)

## Try it in your browser

Open <https://wo1fs-1fx.github.io/chimeraFX/>. ChimeraFX Studio runs right in your browser,
with nothing to install. Click **Open** to load your own image, build a look, then **Export**
to save the result as a PNG or JPEG at full size.

It starts on a sample photo, “Golden Eagle Hunters of Mongolia” by
[David Baxendale](https://www.flickr.com/photos/david_baxendale/15887819356)
([CC BY-ND 2.0](https://creativecommons.org/licenses/by-nd/2.0/)). That photo may only be shared
as it is, so keep what you make with it to yourself, and use your own images for anything you
share.

## Download

Get the files from the [Releases page](https://github.com/wo1fs-1fx/chimeraFX/releases) (the
newest is at the top). Pick the one for your app:

| File | For |
|---|---|
| `ChimeraFX-<version>.ccx` | Photoshop 2025 or newer, on a Mac or Windows |
| `ChimeraFX-AfterEffects-<version>-macOS.zip` | After Effects 2026 on a Mac with Apple silicon (M1 or newer) |
| `ChimeraFX-Blender-<version>.zip` | Blender 5.2 or newer on a Mac with Apple silicon, macOS 13 or newer |
| `ChimeraFX-Craft-<version>-macOS.zip` | ArtCraft's PhotoCraft, LightCraft and VectorCraft, macOS 11 or newer |
| `ChimeraFX-EffectCraft-<version>.zip` | ArtCraft's EffectCraft, on a Mac or Linux |

Photopea needs no download. Each release also has `SHA256SUMS.txt`, to check your download
(in Terminal, in the download folder: `shasum -a 256 -c SHA256SUMS.txt --ignore-missing`), and
`THIRD_PARTY_NOTICES.md`, the licenses of the font and the other pieces made by others.

**Expect a warning the first time.** ChimeraFX isn't signed by Apple or sold through Adobe's
Marketplace, so:

- Creative Cloud asks before installing the Photoshop plugin: confirm.
- macOS blocks ChimeraFX Studio.app the first time you open it, and again after each update:
  open **System Settings › Privacy & Security** and click **Open Anyway** (on macOS 11 and 12:
  **System Preferences › Security & Privacy › General**).
- The After Effects install steps below take care of its warning.

## Using the Studio

ChimeraFX Studio is the editor in every version.

1. **Add tools.** Click one in **Tools** on the right, or drag it onto the chain at the bottom.
2. **Adjust them.** Click a tool in the chain to change it in **Controls**.
3. **Stack passes.** In **Passes**, at the bottom left, add passes like layers, each with its own
   opacity and blend mode. **Strength** fades the whole look.
4. **Compare.** Switch between **Before**, **Split** and **After** at the top.
5. **Save it.** **Save look** (⌘S on a Mac, Ctrl+S on Windows) keeps it in **My Looks**, ready for
   any image, in any app.

The chain follows the light, from the scene to the print: **Subject → Matte** (filters in front
of the lens) **→ Lens → Camera** (film and sensor) **→ Post** (lab and finishing). **Top**, at
its end, holds tools that go over everything, such as a letterbox or grain.

**What's in it**

- **40 tools:** exposure, contrast, curves and levels; color wheels, teal & orange, split tone,
  black & white and more; film stock, film print, film grain and LUTs; glow, diffusion, fog,
  halation, light leaks and star filters; vignette, swing-tilt, lens distortion and chromatic
  aberration; clarity, skin smoothing, sharpening and letterbox.
- **31 built-in LUTs**, previewed on your own image (21 creative looks and 10 camera log
  conversions), or load your own `.cube` files.
- **My Looks**, your own library: folders, search, and looks you can stack on each other.
  ChimeraFX ships no presets, so the library is all yours.
- **Scopes** (waveform, RGB parade, vectorscope, histogram), a color picker with an eyedropper,
  and undo and redo.

**Handy keys** (⌘ on a Mac, Ctrl on Windows):

| Key | What it does |
|---|---|
| ⌘/Ctrl+S | Save the look to My Looks |
| ⌘/Ctrl+Z, Shift+⌘/Ctrl+Z | Undo, redo |
| `\` (hold) | Show the original |
| `F`, `1` | Fit the image, show it at 100% |
| ⌘/Ctrl+O, Shift+⌘/Ctrl+E | Open an image, export a PNG (in your browser) |

Every action and key is in [ui/README.md](ui/README.md#using-it).

## Photoshop

For **Photoshop 2025 or newer**, on a Mac or Windows.

**Install**

1. Download `ChimeraFX-<version>.ccx` from the [Releases page](https://github.com/wo1fs-1fx/chimeraFX/releases).
2. Double-click it and confirm in Creative Cloud. If it says "Error code -2", move the file to a
   folder whose path doesn't contain the letters "BL" (Downloads, for example) and try again.
3. Restart Photoshop if it was open. ChimeraFX is in **Plugins › ChimeraFX**.

To update, install the new `.ccx` the same way: your looks carry over, also from GFXr,
ChimeraFX's old name ([if the menu still says GFXr](docs/PHOTOSHOP.md#upgrading-from-gfxr)). To
remove it, use **Creative Cloud › Plugins › Manage plugins**.

**Use**

1. Open an RGB document and select a layer.
2. Choose **Plugins › ChimeraFX › Open ChimeraFX Studio…**
3. Build a look, or load one from My Looks, and click **Apply**.

The look lands on a new layer, "ChimeraFX · *your look*", right above your layer and clipped to
it, at full quality (8, 16 or 32 bit). One Undo takes it away.

- **Strength** becomes the layer's opacity, so you can still fade the look afterwards.
- **Re-edit Look**, in the ChimeraFX panel or the Plugins menu, reopens the Studio on a ChimeraFX
  layer, even after you close and reopen the file.
- **Apply Last Look** applies your last look in one click.
- **Pass layers**, next to Apply, puts each pass on a layer of its own, to fine-tune in the
  Layers panel.
- With a text, adjustment or empty layer selected, ChimeraFX works from everything visible.

More in [docs/PHOTOSHOP.md](docs/PHOTOSHOP.md).

## Photopea

1. Open <https://wo1fs-1fx.github.io/chimeraFX/photopea.html> and bookmark **Open Photopea with
   ChimeraFX**.
2. Open Photopea from that bookmark, open your image, and click **ChimeraFX** in Photopea's
   plugin bar.
3. Build a look and click **Apply to Photopea**. The look is added as a new layer above yours;
   apply again to add another.

If ChimeraFX shows an empty panel, add it again from the bookmark page: the old address stopped
working on 2026-12-05. More in [docs/PHOTOPEA.md](docs/PHOTOPEA.md).

## After Effects

For **After Effects 2026** on a Mac with Apple silicon.

**Install** (once)

1. Unzip `ChimeraFX-AfterEffects-<version>-macOS.zip`.
2. Open **Terminal**, type `cd ` (with a space), drag the folder that holds `ChimeraFX.plugin`
   (usually Downloads) onto the Terminal window, and press Return.
3. Paste these lines and press Return. The first time, it asks for your Mac password.

   ```bash
   D="/Library/Application Support/Adobe/Common/Plug-ins/7.0/MediaCore/ChimeraFX"
   [ -w "$D" ] || { sudo mkdir -p "$D" && sudo chown "$(id -un)" "$D"; }
   rm -rf "$D/ChimeraFX.plugin" && cp -R ChimeraFX.plugin "$D/" && xattr -dr com.apple.quarantine "$D/ChimeraFX.plugin"
   ```

4. Restart After Effects.

**Use**

1. Make your look in ChimeraFX Studio (the [browser version](#try-it-in-your-browser) works) and
   save it as a file: **Look › Export look…**
2. In After Effects, apply **Effect › ChimeraFX › ChimeraFX** to a layer.
3. Click **Load Look…** and pick that file. The look is saved in your project and renders at 8,
   16 or 32 bits per channel.

More in [docs/HOSTS.md](docs/HOSTS.md#after-effects-native-effect).

## Blender

For still renders in **Blender 5.2 or newer**, on a Mac with Apple silicon and macOS 13 or newer.

**Install**

1. Download `ChimeraFX-Blender-<version>.zip` from the [Releases page](https://github.com/wo1fs-1fx/chimeraFX/releases).
2. In Blender, choose **Edit › Preferences › Get Extensions**, click **⌄** at the top right,
   choose **Install from Disk…** and pick the zip. Or just drop the zip onto a Blender window.

**Use**

1. In the **Compositor**, turn on **Use Nodes** and add **Add › Filter › ChimeraFX** between
   your image and the output, where you would put Glare.
2. Click **Edit Look…** on the node. Blender renders a quick preview and opens ChimeraFX Studio
   on it.
3. Build a look and click **Apply to Blender**. The look is kept in the node and saved with your
   .blend file.
4. Render (F12). The Render window shows your frame with the look; save it with
   **Image › Save As**.

- ChimeraFX does the tone mapping itself, so the scene's **View Transform** must be
  **Standard**. **Edit Look…** sets it for you.
- **Strength** on the node fades the look, and its eye button shows the frame without it.
- Animation renders (Ctrl+F12) don't get the look yet: it's for stills for now.

More in [docs/BLENDER.md](docs/BLENDER.md).

## ArtCraft

ChimeraFX works with ArtCraft's PhotoCraft, LightCraft and VectorCraft on a Mac, and with
EffectCraft on a Mac or Linux. They need **Node.js 20 or newer**, free from
[nodejs.org](https://nodejs.org) (on macOS 11 to 13.4, install Node.js 22).

**PhotoCraft, LightCraft and VectorCraft:** unzip `ChimeraFX-Craft-<version>-macOS.zip` and move
**ChimeraFX Studio.app** to your Applications folder.

- **PhotoCraft:** double-click ChimeraFX Studio.app and choose **PhotoCraft Layer**. ChimeraFX
  opens PhotoCraft for you (quit PhotoCraft first if it's open). Open your image there, select a
  layer, and click **Reload** in the Studio. Build a look and click **Apply to PhotoCraft**: it is
  added as a layer clipped to yours.
- **LightCraft:** in **LightCraft › Settings… › General**, type `ChimeraFX Studio` as the **Other
  editor** and choose **sRGB** below it. Then choose **Photo › Edit In › Edit in Other Editor**,
  build a look and click **Apply to File**.
- **VectorCraft and other apps:** right-click an image and choose **Open With › ChimeraFX
  Studio**, or set ChimeraFX Studio as the app's external editor. **Apply to File** writes the
  look into the image.

**EffectCraft:** quit EffectCraft, unzip `ChimeraFX-EffectCraft-<version>.zip`, and move its
`chimerafx` folder into EffectCraft's `helpers` folder (on a Mac, in the Finder, choose **Go ›
Go to Folder…** and paste `~/Library/Application Support/EffectCraft/helpers/`; on Linux it's
`~/.config/effectcraft/helpers/`). Start EffectCraft and choose **Effect › Scan for Effect
Helpers**: the effects are under **ChimeraFX**.

More in [docs/CRAFT.md](docs/CRAFT.md) and [docs/EFFECTCRAFT.md](docs/EFFECTCRAFT.md).

## Other apps

For Final Cut Pro and ArtCraft's FilmCraft, ChimeraFX can export the color part of a look: in the
Studio, choose **Look › Export .cube (33)…** and load the file in the app's LUT effect (not yet
tried in those two apps). What works where, and what's planned: [docs/HOSTS.md](docs/HOSTS.md).

## Good to know

- **RGB images only.** CMYK, Lab and grayscale images aren't supported. Colors assume sRGB; other
  RGB color profiles work, with slightly shifted hues.
- **In Photoshop, the look is a layer, not a Smart Filter.** Use **Re-edit Look** to change it.
- **Big images take longer.** A 36-megapixel photo with a heavy look takes about 10 seconds in
  Photoshop; above about 50 megapixels, Photoshop may run short of memory.
- **The preview in wide-color documents** (Display P3, Adobe RGB) looks a little less saturated
  than the applied result, which is correct.
- **Closing the Studio without Apply** throws your changes away. In Photoshop it asks first.
- **My Looks in a browser or in Photopea** is kept by the browser, which has room for about 5 MB:
  plenty for normal looks, but a look with your own `.cube` LUT is big, so keep those as files
  (**Look › Export look…**). In a private window, saved looks last only until you close it.

## For developers

ChimeraFX has no dependencies to install; it needs Node.js 20 or newer. The engine works in
32-bit float, in linear light, and renders full-size results that match the preview.

```bash
npm run build
```

```bash
npm run serve
```

Then open http://127.0.0.1:4317/ui/index.html for the Studio on its own (add `?host=photoshop`
to try the Photoshop flow with a stand-in for the plugin). `npm test` builds and runs every test.

| Command | What it builds |
|---|---|
| `npm run package` | The Photoshop plugin, `dist/ChimeraFX-<version>.ccx` |
| `npm run photopea -- https://<you>.github.io/<repo>/` | A copy of the Studio to host for Photopea |
| `npm run native:build`, `npm run native:install` | The After Effects effect and `cfx-render` (needs Adobe's After Effects SDK in `~/Developer/AfterEffectsSDK`, Apple's Command Line Tools and CMake) |
| `npm run blender` | The Blender add-on (after `npm run native:build`) |
| `npm run craft`, `npm run effectcraft` | ChimeraFX for ArtCraft's apps |
| `npm run release` | Every release file, checked for paths of your Mac and for the macOS versions their programs are built for |

| Folder | What's in it |
|---|---|
| `engine/src/` | The look engine: color math, the pipeline, LUTs, tools ([docs/ENGINE.md](docs/ENGINE.md)) |
| `ui/` | ChimeraFX Studio, plain HTML, CSS and JavaScript ([docs/UI.md](docs/UI.md), [ui/README.md](ui/README.md)) |
| `photoshop/` | The Photoshop plugin ([docs/PHOTOSHOP.md](docs/PHOTOSHOP.md)) |
| `photopea/` | The Photopea plugin page and the hosted Studio's sample photo ([docs/PHOTOPEA.md](docs/PHOTOPEA.md)) |
| `native/` | The native renderer, `cfx-render`, and the After Effects effect ([native/README.md](native/README.md)) |
| `blender/` | The Blender add-on and its tests ([docs/BLENDER.md](docs/BLENDER.md)) |
| `craft/`, `effectcraft/` | ChimeraFX for ArtCraft's apps ([docs/CRAFT.md](docs/CRAFT.md), [docs/EFFECTCRAFT.md](docs/EFFECTCRAFT.md)) |
| `scripts/` | The builds, the dev server, the icons, the release, and `before-after` (the animated picture at the top of this page) |
| `tests/` | `node:test` suites for the engine, every tool, the Studio and each app |
| `docs/` | The guides above, plus [HOSTS](docs/HOSTS.md) (other apps) and [RESEARCH-NOTES](docs/RESEARCH-NOTES.md) (the history ChimeraFX pays homage to, and the naming rules that keep it original) |

Build output goes to `dist/`, which isn't in the repository.

## License

ChimeraFX is released under the [MIT License](LICENSE).

The MIT License covers ChimeraFX's code and documentation. It grants no rights to the Chimera and
ChimeraFX names, the mark, the icons or other branding, and a fork uses its own name and icon. The
header for Excision in the pictures (`docs/images/`) isn't covered either: the logos in it belong to
their owners.

These parts keep their own licenses:

- **The Blender add-on's Python code** (`blender/`): [GPL 3.0 or later](blender/LICENSE), because
  Blender asks add-ons to be GPL-compatible.
- **The Archivo font:** SIL Open Font License 1.1.
- **The undo and redo icons**, from Lucide: ISC License.
- **One small function in the blur**, by Ivan Kutskir: MIT License.
- **The sample photo** the Studio opens with in your browser: CC BY-ND 2.0.

All but the first are described in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
