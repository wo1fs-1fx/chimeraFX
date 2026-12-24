# ChimeraFX in EffectCraft

[EffectCraft](https://github.com/storytold/effectcraft) is ArtCraft's open-source, After
Effects-like motion graphics app. It can't run Photoshop or After Effects plug-ins and has no
web panels, but since v0.26.0 it runs **external effect helpers**: separate programs that
offer effects over a small JSON-lines protocol. ChimeraFX ships one. It runs the same engine
as the Studio and the Photoshop plugin, unchanged, in Node.js, and adds ChimeraFX effects to
EffectCraft's Effects & Presets. (For the other apps ChimeraFX works with, see
[HOSTS.md](HOSTS.md).)

| Needs | |
|---|---|
| EffectCraft | Desktop app, v0.26.0 or newer (helpers don't run in its web build) |
| Node.js | 20 or newer, installed on the same computer (on macOS 11 to 13.4: Node.js 22 from nodejs.org; Node.js 24 and newer need macOS 13.5) |
| System | macOS or Linux. Windows isn't supported yet (see [Limits](#limits)). |

## What you get

39 effects, all in Effects & Presets under **ChimeraFX**: ChimeraFX Look, plus one effect for
every tool except Curves and LUT (38). Every parameter can be keyframed and driven by
expressions, like any EffectCraft effect.

### ChimeraFX Look

A whole look from ChimeraFX Studio.

| Parameter | |
|---|---|
| Look File | Full path to a look file exported from the Studio (`.cfxlook`; `.gfxrlook` files from before the rename work too). `~/` is your home folder. A look pack (`.cfxlooks`, from My Looks › … › Export all looks…) holds several looks and isn't read: export the one you want with its card's Export look… or with Look › Export look…. |
| Look JSON | The look itself: paste the contents of a look file. When set, it wins over Look File. A path pasted here is read as a file. |
| Strength (%) | Blends the finished look over the effect's input like layer opacity, on top of the look's own strength: a look saved at 80 % with Strength 50 % gives 40 %. As in the Studio and Photoshop, tools in the look's Top group stay at full strength whatever the look's strength (a letterbox in Top stays black even at 0 %); Strength fades them with the rest of the look, and 0 % turns the effect off. |
| Animate Grain, Grain Seed | See [Grain](#grain-on-video-and-stills). |
| Working Space | See [Settings every effect has](#settings-every-effect-has). |

Looks with several passes (look format version 2) work too: the helper hands the look to the
engine's own `LS.look.normalize` and `LS.render`, whatever its version. A look saved by a newer
ChimeraFX (a later format) renders with what this helper can read, and EffectCraft's log says
that some settings may be missing; update the helper to render it in full (a newer look with
nothing this helper can read fails with "… was made with a newer ChimeraFX (format N): update
the ChimeraFX helper").

The 31 built-in LUTs reach EffectCraft inside looks exported from the Studio: each LUT tool
holds a reference to its built-in plus a baked 33³ copy, so the look renders even in a helper
built before that LUT existed. A built-in that this helper lacks and that has no baked copy
(only possible in a hand-made file) renders as no LUT; when the helper reads such a look it
writes "look: LUT “<title>” is not in this ChimeraFX build" to stderr, which EffectCraft logs.

### ChimeraFX · \<Tool\>

One effect for every ChimeraFX tool except Curves and LUT, 38 in all: **ChimeraFX · Glow**,
**ChimeraFX · Film Grain**, **ChimeraFX · Vignette**, **ChimeraFX · Three-Way Color** and so
on. Its parameters are the tool's, as in the Studio:

| Studio control | In Effect Controls |
|---|---|
| Number | Slider. Percent values (0–1 in the engine) show as 0–100. The unit, if any, is in the name: "Exposure (stops)". |
| Switch | Checkbox |
| Choice | Popup |
| Color | Color (8 bits per channel, like the Studio's hex colors) |
| Point (center of a vignette, spot...) | Point, dragged on the composition |
| Color wheel (Three-Way Color) | A hue dial ("Shadows Hue", HSV degrees: 0 red, 120 green, 240 blue) and an amount slider |

Each also has **Opacity (%)**, which blends the effect over its input like a layer's opacity.
ChimeraFX · Film Grain also has Animate Grain and Grain Seed.

**ChimeraFX · Chromatic Aberration** keeps the **Balance** slider it was published with: the
Studio's tool replaced Balance with Red, Green and Blue in 0.2.8, but EffectCraft projects save
Balance (see [Identifiers](#identifiers)), so the effect turns it into the same red and blue shifts as before.
To set red, green and blue apart, make the look in the Studio and apply it with ChimeraFX Look.

Curves and LUT are not offered as single effects: their curve and `.cube` controls have no
EffectCraft equivalent. Use them inside a look (ChimeraFX Look), or use EffectCraft's own
Curves and Apply Color LUT effects.

### Settings every effect has

| Parameter | |
|---|---|
| Working Space | How EffectCraft encodes the pixels it hands to effects. EffectCraft doesn't tell effects, so set it to match **File › Project Settings**: **sRGB** (the default) for projects without a working space and Working Gamma 2.2, or with an sRGB or Display P3 working space; **Gamma 2.4** with Working Gamma 2.4, Rec. 709 or Rec. 2020; **Linear** with Linearize Working Space on, or an ACES working space. The wrong setting makes the look too dark or too light. |
| Spill Past Layer Edges | Glow, Diffusion, Halation, Star Filter and Shutter Streak only; off by default. On: EffectCraft adds room around the layer (as much as the effect's size needs, at most 4096 px a side) and the light may fall on transparent pixels, so a glow around a title or a logo reaches past its edges. Off: the effect stays inside the layer's visible pixels, exactly like the Studio and the Photoshop layer. Leave it off for full-frame footage. |

### Grain on video and stills

| Parameter | |
|---|---|
| Animate Grain | On (default): film grain gets a new pattern on every frame, so it moves on video, and two grain passes on one layer don't repeat each other. Off: the same grain on every frame, matching the Studio. |
| Grain Seed | 0 by default. Any other number picks another grain pattern. |

EffectCraft renders a layer whose pixels and parameters don't change **once** and reuses it on
every frame (its layer cache is keyed on parameter values, not on time). Footage changes every
frame, so grain moves on video; on a still image or a solid it would hold still. To animate it
there, give Grain Seed an expression that changes every frame, such as `time * 1000`.

## Install

1. In the ChimeraFX project, run:

   ```bash
   npm run effectcraft
   ```

   This builds `dist/effectcraft/` and checks that it starts. It finds Node now and writes its
   absolute path into the launcher, because apps opened from the Finder don't see your
   shell's PATH (Homebrew's `/opt/homebrew/bin` included). Use `--node /path/to/node` to pick
   another Node, and `--portable` for a copy that goes to another computer (it doesn't fall back
   to this build folder).

   Or download `ChimeraFX-EffectCraft-<version>.zip` from the
   [Releases page](https://github.com/wo1fs-1fx/chimeraFX/releases) and unzip it: its
   `chimerafx` folder is what step 3 copies. Its launcher looks for Node in `/opt/homebrew/bin`,
   `/usr/local/bin` and `/usr/bin`, then on the PATH.
2. Quit EffectCraft.
3. Copy the folder to `helpers/` in EffectCraft's settings folder. The command prints the
   exact lines; on macOS:

   ```bash
   mkdir -p ~/Library/Application\ Support/EffectCraft/helpers/chimerafx
   cp -R dist/effectcraft/. ~/Library/Application\ Support/EffectCraft/helpers/chimerafx/
   ```

   On Linux the settings folder is `~/.config/effectcraft` (or `$XDG_CONFIG_HOME/effectcraft`).
   EffectCraft also looks next to the app (on macOS inside it: `EffectCraft.app/Contents/MacOS/helpers`
   or `Contents/Helpers`) and in the entries of `EFFECTCRAFT_HELPER_PATH`, which can be folders
   or the launcher file itself; one level of subfolders is searched. **Nightly builds** keep their
   own profile folder, with its own `helpers/`, and ignore `EFFECTCRAFT_HELPERS`.
4. Start EffectCraft and choose **Effect › Scan for Effect Helpers**. EffectCraft starts
   helpers only when asked; to start them at every launch, set `EFFECTCRAFT_HELPERS=1` in
   EffectCraft's environment.

To update, rebuild, copy again and restart EffectCraft. To uninstall, delete the
`helpers/chimerafx` folder. Rebuild after moving or removing the Node that the launcher uses.
Projects made with an earlier build of the helper: a ChimeraFX Look whose look has tools in Top
and a strength below 100% now renders like the Studio (the look's strength applied once, Top at
full strength), so after the update it can look different from before.

## Use

### Apply a look you made in the Studio

1. In ChimeraFX Studio, open the look and choose **Look › Export look…** (`.cfxlook`).
2. In EffectCraft, select the layer and apply **ChimeraFX › ChimeraFX Look**.
3. Set **Look File** to the exported file's path (in the Finder, Option-right-click the file ›
   Copy as Pathname), or paste the file's contents into **Look JSON**.
4. Dial in **Strength**.

Look JSON is saved inside the EffectCraft project, so the project still renders on another
computer. A Look File must stay where it is. After you export over the same file, change any
parameter (or retype the path) so EffectCraft renders the frame again: it keeps rendered frames
and doesn't watch the file.

Looks with LUTs are large: every built-in LUT in an exported look carries its baked copy
(about 0.3 MB of JSON each), and a custom `.cube` LUT its whole cube (about 0.3 MB at 33
points, 2.2 MB at 65). For those, prefer Look File over Look JSON, which is saved inside the
project.

### Stack passes at different strengths

Apply several ChimeraFX effects to one layer: looks, single tools, or both. Each effect's
Strength or Opacity blends it over the result of the effects above it, the way you'd stack
pass layers at 50 % opacity in Photoshop: a subtle look builds up from several light passes.
To reuse a stack, save the effects as an EffectCraft animation preset (`.ecpreset`).

For passes that each start from the original image instead of from the passes above, duplicate
the layer, put one pass on each copy and set each copy's layer Opacity. Or build the stack in
the Studio's Passes panel (each pass with its own opacity, blend mode and source: the original
image or the passes below) and apply it as one ChimeraFX Look.

## How it works

The helper is `effectcraft/chimerafx-helper.mjs`; `scripts/build-effectcraft.mjs` writes
`dist/effectcraft/`: the launcher `effectcraft-helper-chimerafx` (a POSIX shell script that
runs Node by absolute path), the helper, an unchanged copy of `dist/chimerafx-engine.js`, a
README and the licenses. EffectCraft only starts programs named `effectcraft-helper-<name>` with no dot in the
name; the other files are ignored by its scan.

### Protocol (version 1)

Checked against EffectCraft's own sources (`crates/helper-host`, `crates/effects/src/plugin.rs`,
`crates/render/src/color.rs`), identical at the v0.26.0 tag and on `main` (re-checked on
2026-12-05, 70 commits later: no change to the protocol, the parameter kinds, plug-in API 2,
discovery, timeouts or the exchange file):

| Request (one JSON line on stdin) | Reply (one stdout line starting with `@ec-helper `) |
|---|---|
| `hello {version: 1, frames}` | `{op: "hello", version: 1, name: "ChimeraFX", helper_version, loads: []}` after opening `frames` read/write. EffectCraft unlinks the file right after this reply (Unix), so the helper keeps its file descriptor for the session. Another version → `error`. |
| `describe` | `{op: "effects", effects: [{manifest, padding}], errors: []}`: plug-in API 2 manifests |
| `padding {effect, instance, time, scale, layer_size, flat, texts}` | `{op: "padding", pixels}`: buffer pixels per side, at most 4096 |
| `render {effect, instance, time, frame, layer_size, flat, texts, frame_rate, frame_range}` | `{op: "done"}` after writing the result over `frame`, or `{op: "error", message}` (EffectCraft then leaves the frame as it was and shows ⚠ on the effect) |
| `destroy {instance}` | none (the helper keeps nothing per instance) |
| `ping` | `{op: "pong"}` (EffectCraft pings a helper idle for 30 s) |
| `shutdown`, or stdin closing | none: the helper exits |
| `load`, `image`, `params`, anything else | `error` (the helper loads no files and asks no callbacks) |

Anything else the helper or the engine prints goes to stderr, which EffectCraft logs. A
failed request is answered with `error` and the helper carries on; a helper that crashes, hangs
past `EFFECTCRAFT_HELPER_TIMEOUT` (120 s per render by default) or breaks the protocol is
restarted for the next render, and an effect that takes it down 3 times is turned off until a
scan with retry. More limits from `crates/helper-host/src/client.rs`: a helper has
`EFFECTCRAFT_HELPER_LOAD_TIMEOUT` (600 s) to start and describe itself, 10 s to answer a ping,
and after 5 restarts in a minute it stays off until the next scan. EffectCraft gives the helper
a private folder in `EFFECTCRAFT_HELPER_STATE_DIR` (this helper keeps nothing there).

### Pixels

A frame in the exchange file is `width × height` pixels of **premultiplied RGBA float32 in
native byte order**, rows top to bottom, at byte `offset`. Values are in the project's
working-space **encoding**, not linear light, unless Linearize Working Space or an ACES space is
on (`Pipe::of` in `crates/render/src/color.rs`; EffectCraft's default project is 8 bpc, no
working space, Working Gamma 2.2, which means the sRGB curve). 8 and 16 bpc projects clamp to
0..1 after every effect; 32 bpc frames can go above 1.

The engine's `LS.Image` is linear-light RGB with straight alpha, so for each render the helper:

1. reads the frame, unpremultiplies it (alpha clamped to 0..1; transparent pixels have no
   color), and decodes it to linear with the Working Space curve (exact sRGB formula, the
   2.4 power, or none), in float, keeping values above 1 (negative and non-finite values
   become 0);
2. renders with `LS.render` (`quality: 'final'`, a LUT cache shared across frames);
3. encodes, premultiplies with the engine's alpha (only Lens Distortion changes alpha) and
   leaves pixels alone that were transparent before and after;
4. mixes with the input by Strength / Opacity in the working space:
   `out = in + (result − in) × strength`, all four premultiplied channels. In the default sRGB
   working space this is the Studio's and Photoshop's 8/16-bit layer opacity; in a linear
   working space it is Photoshop's 32-bit opacity. For the ChimeraFX Look effect the strength
   is the effect's Strength × `LS.look.encodeStrength(look)`, the rule the Studio and the
   Photoshop plugin encode with: that is the look's own strength, except for a look with
   active Top tools, where it is 1, because `LS.render` already blended the passes toward
   the original by the look's strength (the flatten step) and ran Top at 100%.

### Geometry

- `scale` is buffer pixels per layer pixel (EffectCraft's Half and Quarter preview
  resolutions). The engine is told the full size (`sourceWidth = width / scale`), so grain,
  sharpening and every size look the same at any preview resolution.
- Points arrive in buffer pixels and are turned into the engine's 0–1 frame coordinates.
- The engine renders the **layer's frame**: `layer_size × scale` at `origin`. Normally that is
  the whole buffer. If effects above have grown the buffer, the frame is rendered on its own
  (so a vignette or letterbox sits where it would on the layer alone) and visible pixels
  outside it are rendered with the whole buffer.
- With Spill Past Layer Edges, the padding is how far the tool's light reaches: 3 σ for Glow
  and Diffusion (σ = Size × half the layer diagonal), 3 × 3.5 σ for Halation, 1.6 × Length ×
  half diagonal for Star Filter and Shutter Streak. The whole padded buffer is rendered with
  sizes measured on the layer, and the light the tool added also lands on the transparent part
  of each pixel, with coverage equal to its brightest channel: over what's behind it, it acts
  like a Screen.

### Grain

Grain is seeded from each tool's id. With Animate Grain on, the helper gives every grain tool
an id of its own for each frame (`round(time × frame_rate)`) and each applied effect
(`instance`), plus the Grain Seed when it isn't 0, so grain moves on video and two grain passes
don't repeat each other. Renders stay deterministic: the same frame always gets the same grain.
Helper effects can't tell EffectCraft that they depend on time (only built-in effects listed in
its `effects::TIME_DEPENDENT` can), hence Grain Seed for stills.

### Identifiers

Effect ids (`chimerafx.look`, `chimerafx.tool.<tool type>`) and parameter ids (the tool's
param keys, `<key>_hue` / `<key>_amount` for wheels, and `cfx_file`, `cfx_look`,
`cfx_strength`, `cfx_opacity`, `cfx_grain`, `cfx_seed`, `cfx_spill`, `cfx_space`) are saved in EffectCraft
projects. Never rename them; add new ones instead. EffectCraft sends a helper only the values of
the ids its manifest lists, so when a tool replaces a param, its effect keeps the old one
(`KEPT_PARAMS` in `effectcraft/chimerafx-helper.mjs`) and the tool's `upgrade(raw)` turns it into
the new ones. A project saved before an id existed doesn't hold it: opened after the helpers
started, the effect gets the id's default; opened before (by default only **Effect › Scan for
Effect Helpers** starts them, see [Install](#install)), EffectCraft sends 0 for it (a checkbox
off, a popup's first option, a color white, a point at the top-left corner of the layer's
effect bounds). So a param added to an effect must leave the image as it was both at its default
and at those values. EffectCraft saves a popup as the **index** of the chosen option, so the
options of a tool's choice params (and of Working Space) must keep their order: add new options
at the end, or saved projects silently switch to another option.
`tests/fixtures/effectcraft-published.json` holds every effect's parameter ids, types and popup
options as 0.2.7 published them, and a test checks that none is dropped, renamed, retyped or
reordered.

### Developing

- `npm test` runs `tests/effectcraft-helper.test.mjs`: a mock EffectCraft starts the helper
  and speaks the protocol with a temporary exchange file (hello, describe, padding, render,
  destroy, ping, shutdown, errors), checks every manifest the way EffectCraft validates it,
  and compares rendered frames with `LS.render` of the same look, including looks with Top
  tools at a look strength of 50% and 0%, look packs, looks from a newer format, and built-in
  LUT references, baked copies and missing built-ins. It also builds the helper folder and
  runs it through its launcher. `tests/host-builds.test.mjs` checks that a rebuild replaces
  only the helper's own files and that `--out` refuses a folder holding other files.
- `node effectcraft/chimerafx-helper.mjs --list` prints the effects and their parameters.
- **Inside EffectCraft from a script.** The check above drove the desktop app over its control
  channel (`EffectCraft --control 9877`, no token in 0.26.0): `effect.helpers.scan`, `file.import
  {paths, newComp: true}`, `effect.apply {effect: "chimerafx.look"}`, `prop.set` and `render.frame
  {max_side: 0, path}`. Without the window (not run: the CLI is a separate download for 0.26.0):
  `effectcraft-cli render` never loads helpers, but `effectcraft-cli run` can scan for them and
  save a frame (the CLI is `effectcraft-cli-0.26.0-macos-universal.zip` on the release page; on
  `main` it is also inside the app, `EffectCraft.app/Contents/MacOS/effectcraft-cli`). Scan first:
  an effect that isn't registered is silently skipped when rendering.

  ```sh
  EFFECTCRAFT_HELPER_PATH="$PWD/dist/effectcraft" EFFECTCRAFT_CONFIG_DIR="$(mktemp -d)" \
  effectcraft-cli run --empty effect.helpers.scan '{}' \
   comp.new '{"name":"T","width":320,"height":180,"duration":1}' \
   layer.newSolid '{"name":"Grey","color":"#808080"}' \
   effect.apply '{"layer":"#1","effect":"chimerafx.look"}' \
   prop.set '{"layer":"#1","path":"effects/#1/cfx_file","value":"/abs/look.cfxlook"}' \
   prop.set '{"layer":"#1","path":"effects/#1/cfx_strength","value":50}' \
   comp.saveFrameAs '{"path":"/tmp/cfx.png","time":0}' --json
  ```
- **From outside the window:** EffectCraft's control channel (`effectcraft --control <port>`,
  with a token since v0.26.0, or the ArtCraft Launcher's agents switch) can read the selection
  (`editor.state`) and set a parameter (`prop.set {"layer", "path": "effects/#n/cfx_look",
  "value"}`), which an "Edit in Studio" route could use (docs/CRAFT.md, Next steps). A helper
  effect itself can't show a button or open a window.
- Environment: `CHIMERAFX_ENGINE` (another engine bundle), `CHIMERAFX_HELPER_DEBUG=1` (render
  times on stderr), `CHIMERAFX_NODE` (the Node the build writes into the launcher).
- Without the helper: a look's color tools also work in EffectCraft's **Apply Color LUT**
  effect, from a `.cube` exported by the Studio (grain, glow, blur, vignette and the other
  spatial tools are lost that way).

## Limits

- **Checked in EffectCraft 0.26.0** (2026-12-05, macOS, over its control channel): Scan for Effect
  Helpers found the helper through `EFFECTCRAFT_HELPER_PATH` and listed its 39 effects; a ChimeraFX
  Look (Look File) on an imported 8-bit image rendered exactly the frame the helper's own math gives
  but for 9 of 819,840 values one step off (rounding); ChimeraFX · Vignette rendered and followed its
  settings; the helper quit by itself when EffectCraft quit. Not checked yet: the helpers folder in
  the settings folder (the same scan), 16 and 32 bpc projects, and long timelines.
- **macOS and Linux only.** On Windows EffectCraft starts only helpers named `*.exe`; a small
  `.exe` launcher (for example a Node single executable application) isn't built yet.
- **Speed.** The engine runs on the CPU in JavaScript. On an Apple Silicon Mac a 1080p frame
  takes about 0.15 s with a single color tool (mostly converting the frame) and 0.35–0.7 s
  with a heavy look; a 4K frame about 0.55 s and 1.1–1.8 s. EffectCraft renders one frame at a
  time through a helper.
- **Working Space is set by hand** on every effect when the project isn't sRGB-encoded.
- Color math assumes sRGB / Rec. 709 primaries, as everywhere in ChimeraFX: with a Rec. 2020,
  Display P3 or ACES working space, hues shift slightly. Negative values (32 bpc) become 0.
- No Studio inside EffectCraft: no wheels, curves, scopes or look browser, only Effect
  Controls. Curves and LUT have no single-tool effect.
- A Look File that changes on disk is picked up only when EffectCraft renders the frame again.
- On still images grain moves only with a time expression on Grain Seed (see
  [Grain](#grain-on-video-and-stills)).
- With Spill Past Layer Edges on, the light near the frame's border on full-frame footage is a
  little dimmer than in the Studio (it spreads into the added margin instead of being clamped
  at the edge).
