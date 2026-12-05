# ChimeraFX for Photoshop — plugin architecture and host protocol

## How it fits together

```
┌──────────────── Photoshop (UXP plugin "ChimeraFX", photoshop/) ────────────────┐
│  Panel: Open ChimeraFX Studio · Re-edit Look · Apply Last Look · recent looks  │
│  Plugins menu: "Open ChimeraFX Studio…", "Re-edit ChimeraFX Look…",            │
│                "Apply Last ChimeraFX Look"                                     │
│                                                                                │
│  1. reads a ≤1600 px 8-bit proxy of the active pixel layer (or all visible     │
│     layers) with imaging.getPixels inside executeAsModal                       │
│  2. opens a resizable modal <dialog> with a <webview> showing                  │
│     plugin:/builder/index.html — the same ChimeraFX Studio UI as the           │
│     standalone app, built as one self-contained page — and streams the         │
│     proxy to it                                                                │
│  3. on Apply: closes the dialog, then inside executeAsModal (one History step) │
│     reads full-res pixels (8/16/32-bit) framed to the canvas, renders every    │
│     pass of the look (then its Top group) with dist/chimerafx-engine.js,       │
│     writes ONE new layer "ChimeraFX · <look>" above the source (putPixels),    │
│     clips it to the source, sets its opacity to the look strength, and stores  │
│     the look in the document XMP (see "Passes, Top and Strength") — or, with   │
│     "Passes as separate layers", one clipped layer per pass, the original      │
│     above them for a strength below 100%, and Top on a layer on top            │
│  4. Re-edit Look: selecting a ChimeraFX layer reopens the Studio with its      │
│     look and re-renders from the original source layer into the same layer     │
└────────────────────────────────────────────────────────────────────────────────┘
```

Source files: `photoshop/manifest.json`, `index.html` (panel), `main.js` (flows),
`lib/psio.js` (pixels, layers, metadata), `lib/studio.js` (dialog + WebView bridge),
`lib/store.js` (data-folder storage, file pickers). The build copies
`dist/chimerafx-engine.js` into `dist/plugin/` and writes the Studio there as a single
`builder/index.html` with the stylesheet and both bundles inlined (no sub-resources
for the WebView to resolve). `scripts/package.mjs` zips it into
`dist/ChimeraFX-<version>.ccx`.

The WebView first loads `plugin:/builder/index.html` (Adobe's documented scheme for
local content, UXP 8.0+). If that raises `loaderror`, or the page has not sent
`cfx:hello` within 7 s, the plugin switches once to the relative
`builder/index.html`, which Adobe's own first-party plugins use. Explicit `file:` URLs
are not used: UXP 9.5 rejects them.

## Verified runtime facts (Photoshop 27.2 / UXP 9.0.2 on this Mac)

From inspecting the installed app bundle and Adobe's docs (see the research notes):

- UXP 9.0.2 on V8 11.8. No Workers, no OffscreenCanvas, no structuredClone in the
  plugin context; UXP `<canvas>` draws vector shapes only (no pixels) — so the
  Studio runs in a WebView (WKWebView on macOS, WebView2 on Windows), exactly like
  Adobe's own capture extension does for its canvas/WebGL work.
- Manifest v5; `requiredPermissions.webview` must contain `"allow": "yes"` on 9.0.2
  plus `"allowLocalRendering": "yes"` and `"enableMessageBridge": "localAndRemote"`.
- Local WebView pages are `file:` documents: **localStorage is disabled**, so the
  Studio persists user looks through the plugin (`storage.get/set` RPC).
- The bridge is JSON-only in both directions: `window.uxpHost.postMessage(obj)` and
  `webview.postMessage(obj, '*')` JSON-stringify their argument; typed arrays turn
  into `{}` and a transfer list throws. Pixels therefore travel as base64 strings,
  in ~1 MB chunks (plugin→page messages are injected as script). RPC answers over ~1 M
  characters of JSON (`file.open` of a look file with baked LUTs, a look pack) are sliced
  the same way (`cfx:response-chunk`). Page→plugin messages, `file.save` of a large export
  included, still go as one message each; no limit has been seen in that direction, but
  multi-MB transfers haven't been tried in real Photoshop yet.
- Page→plugin messages arrive as a `message` event on the plugin's `window`
  (`e.data` parsed); the element may also fire `message` with the raw string in
  `e.message`. The plugin listens to both and de-duplicates (by `mid`).
- `imaging` (not beta): `getPixels({documentID, layerID, sourceBounds, targetSize,
  colorSpace, colorProfile, componentSize: -1|8|16|32, applyAlpha})` →
  `{imageData, sourceBounds, level}`; `putPixels({documentID, layerID, imageData,
  targetBounds:{left,top}, replace, commandName})`; `createImageDataFromBuffer(typed,
  {width, height, components, colorSpace, colorProfile, chunky})`. 16-bit = 0..32768.
- Known bug: reads whose source/target ratio is exactly 2× or 4× return shifted
  pixels — the proxy size is nudged to avoid power-of-two ratios.
- Imaging supports RGB/Gray/Lab; `getData()` on CMYK crashes Photoshop — ChimeraFX only
  runs on RGB documents (and says so).
- All document changes run inside `core.executeAsModal`; we never call it while the
  Studio dialog is open (PS 2026 can reject modal calls from inside `showModal`).
- Document XMP is read/written via batchPlay `XMPMetadataAsUTF8`; ChimeraFX stores
  `{ "<layerId>": { v, look, mode, sourceLayerId, strengthMode, layers?, updated } }` under the
  `http://ns.gfxr.app/1.0/` namespace (with a fallback packet comment if a build
  drops custom namespaces). Records are written as `v: 2` (a version 2 look);
  version 1 records keep re-editing. Records, like the looks the Studio sends with
  `cfx:apply` and keeps in My Looks, hold built-in LUTs as short references `{ builtin, v,
  title }` (about 50 bytes each; the engine evaluates the recipe); only exported look files
  and packs carry a baked 33³ copy as well. A look file's baked copy of a built-in that this
  build lacks is kept and rendered from its cube.
- `core.getDisplayConfiguration()` is **async** (Adobe's own plugins await it and
  read `globalWorkingBounds`). Called synchronously it returns a Promise.
- Untagged documents (no embedded color profile, common for web images) report an
  empty `colorProfile`, and `createImageDataFromBuffer` rejects any `colorProfile`
  key that isn't a string ("Incorrect type for key: colorProfile. Expected:
  string"), so ChimeraFX leaves the key out for them.
- A `<webview>` in a `<dialog>` only fills the dialog when both are
  `display: block; width: 100%; height: 100%` (the pattern in Adobe's own WebView
  dialogs). Without it the WebView collapses to a ~20 px strip at the top.

## Layer structure

One layer per look by default; with "Passes as separate layers" a stack of pass layers, an
Original and a Top layer (see [Passes as separate layers](#passes-as-separate-layers)), which
follow the same rules.

- **Clipped to the source.** A look made from a non-Background layer goes directly
  above it as a clipping mask, written opaque wherever the source has any pixels
  (alpha > 0) and transparent elsewhere. The source's alpha, blend mode, opacity,
  fill and mask then apply exactly once. A plain layer on top would double soft
  edges (a 50% edge becomes 75%) and turn a Screen flare layer into a black box.
  If the source is itself clipped, the ChimeraFX layer joins that group and keeps the
  source's alpha. The Background can't be a clipping base and needs none.
- **Framed to the canvas.** Layer reads ask for exactly the layer's on-canvas area
  (`sourceBounds`), are padded into a transparent canvas-sized buffer and written back
  at 0,0, so vignette, letterbox, light leaks and grain or glow sizes follow the
  document, as a Photoshop filter would. The Studio gets the same framing, and when
  the layer will be clipped and opaque it previews the source's transparency too
  (`clipToSource`, from the same plan the apply uses).
- **A selected ChimeraFX layer stands for its source.** Open ChimeraFX Studio, Apply Last Look
  and the recent looks start from the ChimeraFX layer's original pixels (its source layer,
  or what is under it for "all visible layers" looks) and place the new layer
  directly above it, in the same clipping group. Tick "Use all visible layers" to
  grade the composite including ChimeraFX layers.
- **Re-edit** reads the same source; for "all visible layers" looks it hides the ChimeraFX
  layer and everything above it while reading (inside a rolled-back history
  suspension for the preview). A look stacked on another such layer records that
  layer (`underLayerId`) and re-edits from under it. Re-edit starts from the layer's
  current opacity (switching to bake mode resets that opacity to 100%, so the
  strength applies once) and keeps a name the user gave the layer: only a name the
  plugin gave it ("ChimeraFX · …", or "GFXr · …" from 0.1.x; `psio.isAutoLayerName`)
  follows the look's name. If a layer-mode source is gone, empty or off the canvas, it
  says so by name instead of switching to the composite.
- **Records** are keyed by layer id (ids are never reused). Records of deleted layers
  are kept, since Undo can bring the layer back, until a document has more than 64;
  then the oldest missing ones go. If the metadata can't be read, nothing is written
  over it.
- **The plugin's own store** (`gfxr-store.json` in its data folder) holds the panel's
  settings, recent looks and last look, and what the Studio stores through the
  `storage.*` RPC: My Looks (`gfxr.userLooks`), the Studio's settings (`gfxr.settings`),
  the recent colors (`chimerafx.recentColors`) and, if one was ever needed, the My Looks
  backup (`chimerafx.userLooksBackup`). It is written to a temporary file and renamed into
  place. A write that fails is rejected and leaves the key as the file has it (its
  previous value, or none), so the next write of any key never stores the value that
  failed. A store that can't be read is moved aside as `gfxr-store.damaged-<time>.json`,
  and the panel says so, instead of being overwritten. These names are frozen (see
  [Frozen identifiers](#frozen-identifiers)).

## Passes, Top and Strength

A look (format version 2, docs/ENGINE.md "Look model") can stack several **passes**,
each with its own opacity, blend mode and source, plus one global **Top** group that
applies last, at full strength. By default Apply writes **one baked layer** (with "Passes as
separate layers", one layer per pass instead: see the next section):

- **Passes are composited inside the render** (`LS.renderAsync(src, look, { quality:
  'final', inPlace: true, hdr: depth === 32, original })`), with Photoshop's layer math
  in display space; 8/16-bit clamps like Photoshop's 8/16-bit layers, 32-bit keeps
  values above 1. Per-pass opacities and blends are in the pixels: change them with
  Re-edit, not in the Layers panel.
- **`original`**: when the render needs the source again after its bottom pass (a pass
  above it that starts from the original, or the strength blend before Top), the plugin
  keeps the pixels it read (`px.data`, 4/8/16 bytes per pixel) and passes `{ data,
  components, bitDepth, linear: depth === 32 }`; the engine re-decodes from it instead of
  keeping a float copy (12–16 bytes per pixel). Otherwise the buffer is released before
  rendering, as before. A multi-pass render needs ≈ +10–14 bytes per pixel at 8/16-bit
  (about +0.4–0.5 GB at 36 MP) and takes about the sum of its passes' times.
- **Strength** fades the whole stack: it becomes the layer opacity ("Strength as layer
  opacity", the default) or is baked into the pixels at encode time (bake mode).
- **Top**: tools in Top sit above the faded look at 100%, which one layer's opacity can't
  express. A look with active Top tools and a strength below 100% is therefore applied
  in **bake mode** whatever the setting: the render blends the passes toward the
  original by the strength (the flatten step) before running Top, the layer stays at
  100% opacity, the record says `strengthMode: 'bake'`, and the panel status adds "Its
  strength (N%) is baked into the pixels because tools in Top sit above it." At 100%
  strength nothing changes (opacity mode). In bake mode the encoder uses
  `LS.look.encodeStrength(look)` (1 with active Top tools); in opacity mode it encodes at 1
  and the layer's opacity carries the strength.
- **Records** are `{ v: 2, look, mode, sourceLayerId, sourceLayerName, underLayerId,
  strengthMode, updated, engine }`, with the normalized version 2 look (a look applied as
  separate layers adds `layers`, see the next section). Re-edit sends the
  stored look back to the Studio as it is (version 1 or 2; the Studio normalizes it) and
  starts from the layer's opacity unless the record says `'bake'` — so a Top look baked at
  50% re-edits at 50%, not at the layer's 100%. Re-applying writes `v: 2`.
- **Recent looks** are deduplicated by name and `LS.look.fingerprint` (strength, every
  pass's settings and tools, Top), so looks that differ only in their passes are listed
  separately. Their tooltip reads "2 passes · 5 tools · strength 80%" (the pass count
  only when there are several).

## Passes as separate layers

An apply option for the stacked-looks workflow (a handful of looks at about 50% each over the
original): **Pass layers** beside Apply in the Studio (Photoshop only), or **Passes as
separate layers** in the panel's Options, which Apply Last Look and the recent looks use. The
Studio starts from the panel option for a new look and from how the look was applied for a
re-edit, and sends it as `cfx:apply` `options.passLayers`; a new look's Apply sets the panel
option to it (a re-edit's doesn't). It is kept in the plugin settings (`gfxr.pluginSettings`,
field `passLayers`, off by default). With it, Apply builds the look the way such stacks are
built by hand:

```
Top · Night Ops        Normal 100%, clipped        only when Top has active tools
Original · Night Ops   Normal 20%, clipped         only below 100% strength: 100% − Strength
Grade                  Multiply 35%, clipped
Wash                   Soft Light 50%, clipped
Base                   Normal 100%, clipped
Soldier                the source
```

- **One layer per pass** with an active tool (`LS.look.layerPasses`), bottom to top, named
  after the pass, with the pass's opacity, blend mode (Photoshop's modes of the same names)
  and eye: a turned-off pass is a hidden layer, a 0% pass a 0% layer; an empty pass gets none.
  Each layer holds what its pass lays down (`LS.renderLayersAsync`, docs/ENGINE.md "Layers"):
  its tools run on the original, or for source "passes below" on the composite of the visible
  passes below it. Photoshop composites the layers onto the source with the Studio's math
  (display space, 8/16-bit clamping), so they match the one-layer result: within 1 code value
  of 32768 in the tests, which composite the written layers the way Photoshop does.
- **Clipped like one layer.** Every layer of the stack is a clipping mask on the source and
  written opaque wherever the source has pixels, so the source's alpha, blend mode, opacity
  and mask apply once; on the Background and for "all visible layers" (the stack then goes to
  the top) nothing is clipped. There is no group: Photoshop can't make a layer group a clipping
  mask (Layer › Create Clipping Mask is greyed out for one, Pass Through or Normal, empty or
  not; checked in Photoshop 27.2), and an unclipped group would double a cut-out's soft edges
  and drop its blend mode.
- **Strength is an Original layer.** At 100% there is nothing more. Below it, "Original ·
  <look>" sits above the passes: the source's own pixels at 100% − Strength (Strength 80% →
  20%), which fades every pass together toward the original exactly as the Studio's Strength
  does. Raise its opacity for a weaker look, lower it (or hide it) for a stronger one. No layer
  bakes the strength, in either strength mode ("Strength as layer opacity" only concerns
  one-layer applies), so the Studio's "Baked" tag doesn't show.
- **Top** gets a layer of its own, "Top · <look>", on top at 100% Normal: the Top tools on the
  passes faded by the strength (the flatten step), as one layer would hold the look. It covers
  what is below it, so it shows the passes as they were applied: after changing pass layers or
  the Original layer in the Layers panel, Re-edit Look redraws it (hide it to see the passes
  alone). The panel says so after such an Apply.
- **A look without a pass that has a tool** (only Top tools) is one layer, as is any look in a
  **32-bit document**: Photoshop blends 32-bit layers in linear light (and lacks Screen, Overlay
  and Soft Light there), so separate layers wouldn't match the Studio. The Studio dims the
  toggle in a 32-bit document and its tooltip says why; the panel status says so in both cases.
- **One History step**, "ChimeraFX: <look>", as for one layer; the top layer of the stack ends
  up selected.
- **The record** is keyed by the bottom pass layer's id and adds `layers: { passes: [{ id, layer
  }] (pass id and layer id, bottom to top), original, top (layer ids or null) }`, with
  `strengthMode: 'opacity'`. Any layer of the look finds it (`psio.findLookEntry`): each stands
  for the look in Re-edit Look, Apply Last Look, the recent looks and the panel's target line.

### Re-editing separate layers

- **The Studio starts from the Layers panel**: the strength is 100% minus the Original layer's
  opacity (100% without it, or with it hidden); each pass layer's name, opacity, blend mode and
  eye are its pass's, and the pass layers' order is the passes' order. A pass whose layer was
  deleted (or turned into anything but a pixel layer) comes back turned off. A blend mode
  passes don't have (Hard Light …) keeps the stored one, and the Studio says so once
  (`cfx:init` `info.notice`). The Top layer keeps the opacity, blend mode and eye you give it;
  only its pixels are rewritten.
- **Apply replaces only what it made**: every pass keeps its layer (masks and styles you added
  stay), new passes get new layers, the layers of passes that are gone or empty are deleted,
  the Original layer comes and goes with a strength below 100%, and the Top layer is rewritten,
  created, or deleted when Top is empty. The layers are put back in order, but one is moved
  only when it is out of order, so a layer of your own between them stays where it is. Names
  the plugin gave the Original and Top layers follow the look's name; names you gave them stay.
- **Switching** on re-edit: a one-layer look applied with the option on becomes a stack where
  its layer was (the layer is deleted, the record moves to the bottom pass layer). A look with
  separate layers applied with the option off becomes one layer where its top layer was; its
  pass, Original and Top layers are deleted, layers of your own between them stay.
- A new look stacked on a look with separate layers (any of its layers selected) starts from
  the source and lands above the whole stack, in the same clipping group; for "all visible
  layers" looks Re-edit reads what is under the stack, with it and everything above hidden.

Checked in Photoshop 2026 (27.2) on 2026-12-04, with 0.2.4: see "Tested in Photoshop 2026"
below. The layers blend like the Studio only with "Blend RGB Colors Using Gamma" (Color
Settings › Advanced) off, Photoshop's default.

## Tested in Photoshop 2026 (27.2, macOS, Apple Silicon)

Installed from the `.ccx` through Creative Cloud and driven end to end:

| Check | Result |
|---|---|
| Install, then update 0.1.0 → 0.1.1 | Creative Cloud installs; an update loads live, no restart needed |
| Panel, Plugins menu | Panel shows the target layer, size and bit depth; all three commands work |
| Studio WebView | `plugin:/builder/index.html` loads first time; hello → init → 1600 px proxy in 14 chunks |
| Apply, 8-bit, 3000×3000 | New layer above the source in 2.9 s; one History step "ChimeraFX: <look>"; undo/redo |
| Re-edit | Reads the original source layer, renders into the same layer, renames it, opacity = strength |
| Apply Last Look | New layer directly above the selected layer |
| Save as PSD, close, reopen | The look record is in the file's XMP; Re-edit works after reopening |
| 16-bit and 32-bit | Both render correctly; the 32-bit render matches the 16-bit one |
| Layer smaller than the canvas | Output has the source's exact bounds (1866×1410 at 446, 578) |
| Feathered transparency | Soft alpha kept, no dark or bright fringes |
| Use all visible layers | Renders the composite into a layer at the top; Re-edit hides that layer while reading |
| 6016×6016 (36 MP), heavy look | 9.6 s; Photoshop's memory peaked about 0.5 GB above idle |
| CMYK document | Panel explains and disables its buttons; nothing is read |
| 0.1.2: look on a feathered cut-out | ChimeraFX layer clipped to it; no ungraded fringe at the soft edge |
| 0.1.2: Apply Last Look with a ChimeraFX layer selected | Reads the original source; new layer stacks above, same clipping group |
| 0.1.2: letterbox look on an offset layer | Bar falls where the canvas bar is, clipped to the layer |
| 0.1.2: re-edit after setting the layer to 55% | Studio strength starts at 55% |
| 0.1.2: empty layer selected | Works on all visible layers |
| 0.1.3: Studio preview of a clipped layer | Letterbox bars and thumbnails stop at the layer's edges, as in Photoshop |
| 0.1.4: look on a layer with a hole (sky removed) | Read by its on-canvas bounds; clipped; the hole shows the layer below |
| 0.1.5: untagged PNG (no color profile) | Applies (0.1.4 failed with "Incorrect type for key: colorProfile"); matches the preview |
| 0.2.0 and 0.2.1: updating with the installer agent (`--install`) | The new version was added beside the installed one and Photoshop kept running the old one ("Failed to add plugin app.gfxr.photoshop as it already exists"): from GFXr 0.1.5 to 0.2.0 and again from 0.2.0 to 0.2.1. `--remove` of the old one (which deletes the plugin's data folder) and installing again fixed it; the update then loaded live ([Installing](#installing)) |
| 0.2.0: Studio | Opens with My Looks, Passes, Top and 40 tools; hello → init → 1600×1000 proxy in 9 chunks |
| 0.2.0: My Looks | Save look stores looks in the plugin's data folder (`gfxr.userLooks`); Delete works |
| 0.2.0: drag and drop in the Studio window | A look card dropped on Passes stacks it as a pass at 50%; a tool dragged from Tools lands in Top |
| 0.2.0: built-in LUT, color picker | LUT › Browse… previews every LUT on the image and applies the one clicked; color swatches and eyedroppers show in Controls |
| 0.2.0: Apply a 2-pass look with Top tools, 8-bit 1600×1000 | One layer "ChimeraFX · <look>" in 0.8 s; Re-edit reopens both passes, Top and the LUT, on the top pass that has tools |
| 0.2.0: Apply Last Look, 16-bit | Same layer and result as in 8-bit |
| 0.2.0: Import look… of a 2.2 MB look (65-point custom LUT) | Arrives as 3 `cfx:response-chunk` slices; the look loads |
| 0.2.0: Esc | During an eyedropper pick it cancels the pick and the Studio stays open; with nothing to cancel it closes the Studio like Cancel |
| 0.2.1: Esc with unapplied changes | Asks "Close without applying?" and the Studio stays open; Esc or Keep editing keeps editing; Close without applying closes; without changes Esc closes as before |
| 0.2.2 and 0.2.3: the passes in a layer group | Can't work: Photoshop 27.2 can't make a layer group a clipping mask (Layer › Create Clipping Mask is greyed out for a group, empty or not, Pass Through or Normal; the plugin got "The command “Create Clipping Mask” is not currently available"). 0.2.4 makes a clipped stack without a group |
| 0.2.4: passes as separate layers, a 3-pass look with a letterbox in Top on a feathered cut-out, 8-bit 1200×800 | Five layers in 0.9 s, all clipped to the source: Base 100%, Pass 2 Soft Light 50%, Pass 3 Multiply 35%, "Original · <look>" at 20% for the 80% strength, "Top · <look>" at 100%; one History step "ChimeraFX: <look>"; undo and redo |
| 0.2.4: Photoshop's blending of the pass layers | With Top hidden, Photoshop's composite of the passes and the Original matches the Top layer (the Studio's render) between the letterbox bars: 0.9 levels mean, 99% of pixels within 4 levels (8-bit), no colour cast. Same for Overlay after a re-edit |
| 0.2.4: Re-edit after changing the stack in the Layers panel (Pass 2 to Overlay 70%, Pass 3 to Hard Light and hidden, Original to 30%) | The Studio opens with Strength 70%, Pass 2 Overlay 70%, Pass 3 off, and a notice that passes have no Hard Light (Pass 3 keeps Multiply); Apply reuses the six layers, sets Pass 3 back to Multiply and redraws Top |
| 0.2.4: Re-edit with Pass layers off | The stack becomes one layer "ChimeraFX · <look>", clipped, strength baked (tools in Top); one History step; on screen it is pixel-identical to the stack |
| 0.2.4: Apply Last Look with separate layers, 16-bit on a Background layer | The stack goes above the Background, unclipped, in 16 bit; Photoshop's composite matches the Top layer to 0.1 levels mean |

The 0.1.x rows were checked with 0.1.0–0.1.5, the 0.2.0 rows on 2026-12-04 in Photoshop 2026
(27.2.0) with real mouse and keyboard input, the 0.2.2–0.2.4 rows the same day with the
Layers panel and the menus. Not yet checked in Photoshop itself: with passes as separate
layers, 32-bit documents (they get one layer), Use all visible layers, a look stacked on a
stack and large images (tested against the simulated Photoshop of `tests/plugin.test.mjs`);
Export look… and Export all looks… of multi-MB files (Studio → plugin `file.save` is still one
message), 32-bit documents with 0.2, and Windows.

## Debugging

- The plugin's `console.log` lines go to Photoshop's UXP log:
  `~/Library/Logs/Adobe/Adobe Photoshop 2026/UXPLogs_<date>.log` (look for `[ChimeraFX]`).
  ChimeraFX logs each step: Studio size and layout, the URL it loaded, init, render
  times and errors. Error lines `[DP] SELECT called with no target name` come from
  Photoshop itself, once per layer the plugin selects or deletes by id: they're harmless.
- Creative Cloud › Plugins › ChimeraFX › Disable, then Enable, reloads the plugin's code
  in a running Photoshop. Changes to `manifest.json` (such as menu commands) need a
  reinstall; installing a newer version also loads live.

## Studio ⇄ plugin message protocol

Every message is a plain object with a `type`. Send objects (the bridge stringifies);
receivers accept either an object or a JSON string. UI→plugin messages carry a
unique `mid` so duplicate deliveries can be dropped.

UI → plugin

| type | fields | meaning |
|---|---|---|
| `cfx:hello` | `mid`, `version` | UI loaded and listening; plugin replies with `cfx:init` |
| `cfx:apply` | `mid`, `look` (a version 2 look: `passes[]` + `top`), `options: { strengthMode: 'opacity' \| 'bake', passLayers: boolean }` | render and apply, then close (one layer: a look with active Top tools below 100% strength is applied in bake mode, see "Passes, Top and Strength"; `passLayers`: one layer per pass, see "Passes as separate layers"; without it a re-edit keeps how the look was applied) |
| `cfx:cancel` | `mid` | close without changes |
| `cfx:request` | `mid`, `id`, `method`, `params` | RPC, answered by `cfx:response` |

RPC methods: `storage.get {key}` → value · `storage.set {key, value}` → true ·
`file.open {accept: ['.cube'], binary: false}` → `{ name, text }` / `{ name, base64 }` or `null` ·
`file.save {name, text | base64, mime}` → `{ saved: true }` or `null`.

Plugin → UI

| type | fields | meaning |
|---|---|---|
| `cfx:init` | `info: { docName, layerName, width, height, bitDepth, mode, profile, reedit, clipToSource, notice }` (`notice`: re-edit of separate layers, what the Layers panel holds that the look can't, shown once; else ''), `look` (when re-editing, else null: the stored look, version 1 or 2; for separate layers as the Layers panel shows it), `settings: { strengthMode, passLayers, lastLook (version 1 or 2), engineVersion }`, `image: { width, height, chunks, format: 'rgba8' }` | session start; followed by `chunks` image messages |
| `cfx:image-chunk` | `index`, `data` (base64 slice) | concatenate the `data` strings in index order, then base64-decode → RGBA8 |
| `cfx:response` | `id`, `result` or `error` | RPC answer (one whose JSON is over 1 M characters comes as `cfx:response-chunk` messages instead) |
| `cfx:response-chunk` | `id`, `index`, `count`, `data` (a slice of the JSON text of one `cfx:response`, at most 1 M characters, never between the halves of a surrogate pair) | a large RPC answer, such as `file.open` of a look file with baked LUTs: `count` slices sent in index order, a yield between them; join the `data` strings in index order, `JSON.parse` the text and handle it as that `cfx:response` |
| `cfx:status` | `text`, `busy` | optional progress text |

Before 0.2.0 the types were prefixed `gfxr:`. Both ends ship in the same `.ccx`, so
the rename needs no fallback; nothing stores message types.

In the standalone browser build (no `window.uxpHost`), `UI.host` (`ui/src/10-host.js`)
implements the same API with `localStorage`, `<input type=file>` and downloads, and
"Apply" becomes "Export".

## Installing

- Package: `npm run package` → `dist/ChimeraFX-<version>.ccx`.
- Install: double-click the `.ccx` (Creative Cloud asks you to confirm a plugin from
  outside the Marketplace), or run Adobe's installer agent:
  `"/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent" --install dist/ChimeraFX-<version>.ccx`
- Update: double-click the newer `.ccx`. Creative Cloud replaces the installed version and
  the update loads live (0.1.0 → 0.1.5 were updated this way). The installer agent's
  `--install` doesn't replace it: it adds the new version beside the old one and Photoshop
  keeps running the old one (seen from 0.1.5 to 0.2.0 and from 0.2.0 to 0.2.1). If that
  happened: keep a copy of `gfxr-store.json` (its folder is under
  [Going back](#going-back-to-gfxr-015)), run the agent with `--remove "<old name>"`
  (GFXr or ChimeraFX; it removes the older entry and deletes the plugin's data folder), put
  the copy back into `…/app.gfxr.photoshop/PluginData/`, and run `--install` again.
- "Couldn't install plugin… Error code -2": Creative Cloud 6.11 changes "BL" in the
  path of a double-clicked `.ccx` to "UI" before reading it (in its log a folder
  named like `TABLE` arrives as `TAUIE`), so it looks for a path that doesn't exist.
  Copy the `.ccx` to a folder without "BL" in its path and open it from there.
  `npm run package` prints a reminder when the output path has "BL" in it.
- Remove: same agent with `--remove "ChimeraFX"`, or Creative Cloud › Plugins › Manage.
- Development alternative: Adobe's UXP Developer Tool can load `dist/plugin/`
  unpacked (needs Developer Mode in Photoshop › Settings › Plugins).

## Upgrading from GFXr

ChimeraFX is the new name of GFXr (0.1.x). From 0.2.0 on it is the same plugin under a
new name:

- **Install over it, then check the Plugins menu.** Double-click `ChimeraFX-<version>.ccx`
  as above: the plugin id is unchanged and the version is higher, so Creative Cloud should
  replace GFXr and load ChimeraFX live, as it did for the 0.1.x updates (this upgrade itself
  was only tried with the installer agent, which adds the new version beside the old one:
  see [Installing](#installing)). If **Plugins** still shows GFXr after installing:
  1. keep a copy of `gfxr-store.json` from the plugin's data folder (where it is:
     [Going back](#going-back-to-gfxr-015)), because removing a plugin deletes that folder;
  2. remove GFXr with the installer agent, `--remove "GFXr"` (or Creative Cloud › Plugins ›
     Manage plugins);
  3. put the copy back into `…/app.gfxr.photoshop/PluginData/` (create the folder);
  4. install ChimeraFX again. It loads live, and the Plugins menu, the panel and the Studio
     now say ChimeraFX.
- **Your data carries over.** Recent looks, the last look (Apply Last Look), the
  panel's options and My Looks live in the plugin's data folder under the same file
  and keys, so there is nothing to migrate. In a browser, the Studio reads the same
  localStorage keys as before.
- **Documents re-edit as before.** Look records stay in each document's XMP under the
  same namespace (or the same fallback comment). Layers that GFXr named
  "GFXr · <look>" are recognised: re-editing one renders into the same layer and
  renames it "ChimeraFX · <look>". A name you typed yourself is kept, as before.
- **Look files.** Looks are exported as `.cfxlook` (format `chimerafx.look`).
  `.gfxrlook` files (format `gfxr.look`) and plain `.json` keep opening, dropping and
  pasting. GFXr 0.1.x itself can't import `.cfxlook` files.
- **No built-in presets.** ChimeraFX ships no preset library; My Looks holds your own
  looks. Layers and saved looks that started from a GFXr preset are unaffected: a look
  is always stored whole, never as a reference to a preset.

## Going back to GFXr 0.1.5

`npm run package` never deletes older installers, so `dist/GFXr-0.1.5.ccx` is kept. Going
back is not a clean undo, though:

- **Installing.** Creative Cloud may ask you to uninstall ChimeraFX first (Creative Cloud ›
  Plugins › Manage plugins), then open `GFXr-0.1.5.ccx`. Removing a plugin deletes its data
  folder (checked with the installer agent's `--remove`), so keep the copy described below
  first.
- **My Looks.** 0.1.5 only reads version 1 looks. Once 0.2 has saved My Looks (any change
  there saves the whole list), every look in it is a version 2 look, so 0.1.5 shows those
  looks as empty and overwrites them the next time it saves.
- **Layers and last looks.** 0.1.5 can't re-edit layers made with 0.2 (it opens their look
  empty), and Apply Last Look and the recent looks 0.2 applied add a layer without the look.
- **Before going back,** choose My Looks › … › **Export all looks…** in the Studio: 0.1.5
  can't open the `.cfxlooks` pack, but 0.2 can import it again later. To restore exactly,
  quit Photoshop and keep a copy of the plugin's store file, `gfxr-store.json`, from the
  plugin's data folder. On macOS that is
  `~/Library/Application Support/Adobe/UXP/PluginsStorage/PHSP/<version>/External/app.gfxr.photoshop/PluginData/`,
  where `<version>` is Photoshop's major version (27 for Photoshop 2026, 26 for 2025; each
  has its own folder); on Windows, the matching folder under
  `%APPDATA%\Adobe\UXP\PluginsStorage\` (not checked here). A copy put back with Photoshop
  closed restores exactly what it held: one made before installing 0.2 brings back 0.1.5's
  own looks, recent looks and settings; one made with 0.2 brings back 0.2's when you return
  to it.

## Frozen identifiers

These names date from GFXr and are persisted in users' installs and documents.
**They must never change**: a renamed one fails silently (an empty store, empty My
Looks, or "Select a layer created by ChimeraFX…" on an old document). Each definition
carries a `FROZEN — persisted since 0.1.0, do not rename` comment, and
`tests/brand.test.mjs` fails on any other use of the old name (its allowlist, with the
reason for each entry, is `tests/_brand.mjs`).

| What | Value | Defined in | Holds |
|---|---|---|---|
| Plugin id | `app.gfxr.photoshop` | `photoshop/manifest.json` | Creative Cloud identity (in-place updates) and the plugin's data folder |
| Panel id | `gfxrPanel` | manifest entrypoint; `main.js` `panels` | the panel's place in the workspace |
| Command ids | `openStudio`, `reeditLook`, `reapplyLast` | manifest; `main.js` `commands` | menu commands (and any shortcuts set for them) |
| Store files | `gfxr-store.json`, `gfxr-store.tmp.json`, `gfxr-store.damaged-<ms>.json` | `lib/store.js` | settings, recent looks, last look, My Looks |
| Plugin store keys | `gfxr.pluginSettings`, `gfxr.recentLooks`, `gfxr.lastLook` | `main.js` `KEYS` | panel options, recent looks, Apply Last Look |
| Studio storage keys | `gfxr.userLooks`, `gfxr.settings`, `gfxr.session` | `ui/src/10-host.js` `UI.host.KEYS` | My Looks, Studio settings, the browser session |
| Mock store prefix | `gfxr.mock.` | `ui/src/10-host.js` | the built-in mock plugin's localStorage (`?host=photoshop`) |
| XMP namespace, prefix, property | `http://ns.gfxr.app/1.0/`, `gfxr`, `looks` | `lib/psio.js` | the look records of every saved document |
| XMP fallback marker | `<!--GFXR:…-->` | `lib/psio.js` | the same records where custom namespaces are dropped |

Read but never written (legacy forms): the layer prefix `GFXr · `
(`psio.LEGACY_LAYER_PREFIXES`), the look format `gfxr.look` (`LS.look.LEGACY_FORMATS`)
and the look file extension `.gfxrlook` (`LS.look.LEGACY_FILE_EXTS`).

New identifiers use the new name: `chimerafx.look`, `.cfxlook`, the `cfx:*` message
types (`cfx:response-chunk` included: both ends ship in the same `.ccx`, so nothing
persists it), the `ChimeraFX` / `ChimeraFXUI` globals, `chimerafx-engine.js` /
`chimerafx-ui.js`, drag types `application/x-chimerafx-*` and the `[ChimeraFX]` log
prefix. New persisted keys use the `chimerafx.` prefix:

| Key or format | Kept in | Holds |
|---|---|---|
| `chimerafx.recentColors` | `UI.host.storage` (in Photoshop the plugin store) | the color popover's last 12 colors |
| `chimerafx.userLooksBackup`, `chimerafx.userLooksBackup.<ms>` | `UI.host.storage` | a `gfxr.userLooks` value My Looks couldn't read, copied before anything is written (`.<ms>` when the first key holds a different backup) |
| `chimerafx.photopea` | the plugin page's localStorage (Photopea only) | `{ allLayers }`: Look menu › Use all visible layers |
| `chimerafx.lookpack` (version 1), `.cfxlooks` | look pack files | My Looks › Export all looks… / Import looks… |
| field `passLayers` of `gfxr.pluginSettings` | the plugin store | the panel option "Passes as separate layers" |
| field `layers` of a look record (`{ passes: [{ id, layer }], original, top }`) | each document's XMP | the layers of a look applied as separate layers |

Treat these as frozen too: they are in users' storage and files now, so renaming one loses
data the same way.

## Limits (v1)

- Not a Smart Filter: UXP plugins can't register Filter-menu filters. The look
  lives on its own layer (re-editable via Re-edit Look; strength = layer opacity).
  A native C++ filter with real Smart Filter support is a possible phase 2.
- One layer per look by default: the passes are baked into it (change their opacities with
  Re-edit). A look with tools in Top and a strength below 100% bakes its strength, so
  the layer opacity can't dial it back afterwards (Re-edit can). With "Passes as separate
  layers" each pass is a layer and the strength an Original layer above them, but the Top layer
  shows the passes as they were applied until Re-edit redraws it, and 32-bit documents still
  get one layer.
- RGB documents only. Colors are treated as sRGB-encoded (other RGB profiles work,
  but hue math assumes sRGB primaries).
- Very large images (≳ 50 MP) render on the plugin thread and use ~16 bytes/pixel.
- The Studio shows the document-profile proxy as sRGB, so Display P3 / Adobe RGB /
  ProPhoto previews look less saturated than in Photoshop; 32-bit previews come from
  an 8-bit proxy capped at 1.0 while the final render keeps HDR values.
- Closing the Studio without Apply discards the session (no draft is kept). In Photoshop,
  an Esc that nothing in the Studio uses closes the window like Cancel; since 0.2.1 it asks
  "Close without applying?" first when the look renders differently from how the session
  started (Keep editing is the default; checked in Photoshop 2026). The Studio is a UXP modal
  dialog (`uxpShowModal` in `lib/studio.js`, no handler for its cancel event): an Esc the page
  handles (it calls `preventDefault`: menus, dialogs, the color popover, the LUT browser, a
  search with text, a rename, a pick) doesn't close it, and that is how the question keeps it
  open (`UI.app.onEscapeKey`). The window's own close button closes without asking.
- A clipped ChimeraFX layer can't change its source's outline (Lens Distortion on a cut-out
  warps the inside only).
