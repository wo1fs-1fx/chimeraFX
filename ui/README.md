# ChimeraFX Studio

ChimeraFX Studio is the single-page UI of ChimeraFX: stack tools along the light path
(Subject → Matte → Lens → Camera → Post), tweak them on a live preview, save the looks you
like to My Looks and export the result — or, inside Photoshop, apply it to the active
layer.

Plain HTML/CSS/JS: no framework, no npm packages, no network requests. Every file in
`ui/src/` is a classic script sharing the `window.ChimeraFXUI` namespace; the engine is the
global `ChimeraFX` from `dist/chimerafx-engine.js`.

## Run it

```sh
node scripts/build.mjs      # builds dist/chimerafx-engine.js (+ dist/builder/, dist/plugin/)
node scripts/serve.mjs      # static server on port 4317
```

Open **http://127.0.0.1:4317/ui/index.html**.

`ui/index.html` loads `../dist/chimerafx-engine.js` and every `ui/src/*.js` file between the
`<!-- DEV-SCRIPTS -->` markers, so UI edits only need a reload. Engine edits
(`engine/src/**`) need `node scripts/build.mjs` again. The build also writes a
self-contained copy to `dist/builder/` (two bundles instead of the individual files).

### Photoshop mode without Photoshop

`http://127.0.0.1:4317/ui/index.html?host=photoshop` runs the Photoshop code path. With
no `window.uxpHost` and no parent frame, a built-in mock plugin answers the protocol
(docs/PHOTOSHOP.md) the way the real one does: it sends a 1600×900 proxy as one base64
string cut into 1 MB `cfx:image-chunk` slices after `cfx:init`, answers `storage.*` /
`file.*` requests (an answer over 1 M characters of JSON as `cfx:response-chunk` slices,
like the plugin; `storage.set` answers false when the browser keeps the value only in
memory) and simulates `cfx:apply` progress via `cfx:status`, saying what the plugin would
make (one layer, or with **Pass layers** on a stack of pass layers). When the page
is framed, messages go to `window.parent` instead, so a test harness can play the
plugin's part (if the parent stays silent for two hellos, the mock takes over). Add
`&mock=1` to use the mock right away inside a frame.

Protocol details the Studio follows: messages are sent as objects (the UXP bridge
JSON-stringifies them) and each carries a unique `mid`; incoming messages may be objects
or (double-)encoded JSON strings; image slices are concatenated in index order and then
decoded; `cfx:response-chunk { id, index, count, data }` slices are joined in index order and
parsed as one `cfx:response`; `storage.*` requests wait for the `cfx:hello`/`cfx:init`
handshake; Apply uses `strengthMode` from the plugin's settings (default `'opacity'`) and
sends `passLayers` (the **Pass layers** toggle, which starts from the plugin's
`settings.passLayers`). In Photoshop the page is a `file:` document without localStorage,
so My Looks and UI settings go through the plugin's storage RPC.

### Photopea mode

`ui/index.html?host=photopea` (or the page framed by photopea.com) runs the Studio as a
Photopea plugin: it posts scripts to `window.parent` and reads Photopea's replies, one
request at a time, each tagged with a nonce ([docs/PHOTOPEA.md](../docs/PHOTOPEA.md)).
Opened on its own it has no Photopea to talk to and says so. To try it against the real
Photopea, open http://127.0.0.1:4317/photopea/harness.html?studio=1: the harness frames
photopea.com and the Studio side by side and relays their messages. `npm run photopea`
writes a copy to host on HTTPS.

## Using it

| Action | How |
|---|---|
| Open an image (browser) | **Open**, ⌘/Ctrl+O, drag & drop, or paste. Starts on a procedural sample scene. |
| Save / load a look | **Save look** in *My Looks* (or ⌘/Ctrl+S) keeps the current look, every pass and Top (in the folder being shown; a look with no tools isn't saved: “Add a tool first”). Click a thumbnail (rendered on your image), press Enter, or drop the card on the image to load it; a double-click loads it once. Right-click, “…” or Shift+F10: Load, Stack on current look (adds it on top of your passes at half its strength; passes that read the passes below or use another blend mode come out close, not exact), Rename (F2), Update with current look (off for an empty look), Duplicate, Move to folder, Export, Delete (Delete/Backspace on a focused look). Arrow keys move between looks. Drag a card onto the passes to stack it. |
| Find and file looks | Search *My Looks* by name, folder, notes, the pass names you gave or the tools a look uses (“grain”); in the field Esc clears, ↓ goes to the first look and Enter loads it. Folders appear once a look is moved into one (Move to folder… › New folder…); the folder menu then shows All looks (in sections), one folder, or Unfiled. |
| Back up / move looks | *My Looks* “…” › **Export all looks…** saves every look as one `ChimeraFX Looks.cfxlooks` pack (built-in LUTs travel with a baked copy); **Import looks…** (or dropping a `.cfxlooks` file on the window) adds a pack or a look file to My Looks without loading it, renaming clashes “Name (2)”. |
| Add a tool | Click it in **Tools** (goes to its default stage in the active pass, or next to the selected tool), drag it onto a stage in any pass’s row, or use a cell’s **+** (an empty cell is a “+” box). In the Tools search, Esc clears, ↓ goes to the first tool and Enter adds it. **Top**, the column at the right of every row, takes any tool and applies it on the finished look, after every pass, at full strength. |
| Reorder / move | Drag chips within or across stages, or into another pass’s row: the tool moves to that pass (stages that can’t take the tool are dimmed; Top takes every tool). On a focused chip, Alt+←/→ moves it across stages and Alt+↑/↓ to the pass above / below. |
| Duplicate by dragging | Hold **Option** (Alt on Windows) while you drag a chip or a pass card, as in Photoshop: a copy lands where you drop it (the cursor shows a +) and the original stays. One undo step; the copy is selected (a copied pass becomes active, named “… copy”). Let go of Option before the drop to move instead. |
| Adjust | Select a chip → **Controls**. Double-click a slider label to reset it, Shift for fine control. Point params have crosshair handles on the image. |
| Pick colors | A color swatch opens the color popover: square + hue strip, hex, R G B and H S B fields, a default swatch, your last 12 colors, an eyedropper (and "Sample screen" where the browser has one). The eyedropper button beside a swatch, a hue slider (Split Tone, Teal & Orange, HSL Range) or in a three-way wheel's head picks from the image: click a spot (or drag; HSL Range selects the hues you drag across), Esc or right-click cancels, Alt-click keeps it. Hue chips open the popover in hue mode. Three-way wheels: pick something neutral, pick a tint, or choose one. Warm / Cool: **White balance › Pick**, then click something white or gray. While the popover's own eyedropper runs, a click on the popover just stops the pick (image pixels under the popover can't be picked: move it or pick elsewhere). |
| LUTs | In a **LUT** tool, **Browse…** shows the 31 built-in LUTs (21 creative looks and 10 camera log to Rec.709 conversions) on your image: click through as many as you like (one undo step); a click outside (or Esc, in the browser) keeps the last one. Typing in its search looks through every category, name matches first, and Enter applies the first result; clearing the search goes back to the category you had, and clicking a category clears the search. Or click / drag one from the **LUTs** group in **Tools**. Camera log conversions belong first in Subject (the field offers to move them). **Load .cube…** takes your own; **Export…** saves the LUT as a `.cube` (built-ins at 33 or 65 points) for other apps. Exported looks carry a baked copy of each built-in, so they open anywhere. |
| Compare | Before · Split · After in the toolbar; hold `\` to peek at the original; drag the split divider (or anywhere on the image in Split). |
| Zoom / pan | Wheel or pinch zooms around the cursor; `F` fit, `1` 100% (preview pixels 1:1), `+`/`-`; pan with Space-drag, middle-drag, or a plain drag when zoomed in. Double-click toggles Fit/100%. |
| Strength | Slider in the head of the **Passes** panel (bottom left): fades every pass together, like layer opacity. Tools in Top stay at 100%. In Photoshop and Photopea an amber **Baked** tag says when Apply bakes it into the pixels (tools in Top above a strength below 100%; never with **Pass layers** on, where an Original layer above the passes holds it); its sentence is also the slider's screen-reader description. |
| Passes | Stack several layers of effects, each at its own opacity — e.g. five saved looks at about 50% each. The footer shows every pass at once, top pass first (like Photoshop's Layers panel): a card per pass in the **Passes** column, its tools in a row beside it under the stage headings (Subject › Matte › Lens › Camera › Post), and Top once, at the right. Click a card or its row to make that pass active (new tools go there; its card is raised, its row tinted). **+** adds an empty pass, or stacks a saved look on top (grouped by folder once you use folders); drag a saved look from *My Looks* between the passes (over the cards or their rows; a line shows where) or onto Top (on top). A toast says what was stacked, or why nothing was (a look holds at most 32 passes). Each card: eye, name (drag to reorder, double-click to rename), source (the original image or the passes below) and **…** (duplicate, rename, move, delete), then **Opacity** and blend mode. The footer grows with your passes up to about a third of the window, then scrolls; drag its top edge to set your own height (double-click it for automatic again; the Studio remembers it). In a taller footer the pass rows share the height: one pass fills it, two take half each, and so on, down to the normal row size, then it scrolls. The effect chips grow with their row, up to one and a half times their size, as long as every row still fits across without scrolling sideways (more chips in a row keep them smaller). **Save look** keeps the whole stack as one look; stacking a saved stack brings it in at half its strength, its lower passes at small opacities that add up to its share. |
| Scopes | **Scopes** button: waveform, RGB parade, vectorscope (skin-tone line), histogram of what the viewer shows. |
| Panel sizes | Drag an edge to resize: between **My Looks** and the image, between the image and **Tools / Controls**, the right edge of the **Passes** column, the footer's top edge, or the top edge of **Scopes**. The edge lights up orange under the pointer. Double-click it for its usual size again. The Studio starts with the usual sizes and remembers yours. A window too narrow for your widths narrows the panels for the time being, keeping the image at least 360 px wide, and they come back when there is room again. |
| Chromatic Aberration | **Amount** scales the whole effect. **Red**, **Green** and **Blue** set how much each channel's image grows (+) or shrinks (−) toward the corners. Each track shows the fringe colors you get: cyan to red, magenta to green, yellow to blue. The usual setting, red +50% and blue −50%, is the one-slider effect of before. Looks made with the older Balance slider open with the same fringes. |
| Look menu | New look, Rename, Save to My Looks (⌘/Ctrl+S), Import/Export `.cfxlook` (older look files and plain `.json` open too; a look pack or a list of looks goes to My Looks, as when you drop or paste one), Export `.cube` 33/65 (warns about spatial tools a LUT cannot hold; the toast says whether to set the LUT's amount to the strength in the other app or keep it at 100%). Export look… and the `.cube` exports refuse an empty look, as Save does (“Add a tool first”). In a browser it also has Open image… (⌘/Ctrl+O), Use sample image, Export PNG… (Shift+⌘/Ctrl+E) and Export JPEG…. Pasting outside a text field takes an image, a look, a look pack or `.cube` text (anything else gets a hint). |
| Export image (browser) | **Export** → PNG or JPEG at full resolution, with progress and cancel (Shift+⌘/Ctrl+E exports a PNG). |
| Photoshop | **Apply** sends the look (the plugin closes the window and renders it as a new layer), **Cancel** closes without changes. **Pass layers** (the toggle before Cancel) makes Apply create one layer per pass instead, each with its pass's opacity and blend mode and clipped to the layer, with the strength as the original on a layer above them and Top on a layer on top, so you can keep tweaking the passes in the Layers panel (not in 32-bit documents: the toggle says why). Re-editing such a look starts from what the Layers panel shows. The Look menu also offers the last applied look. |
| Photopea | **Apply to Photopea** renders the look and adds it as a new layer (strength = opacity, unless tools in Top bake it); the Studio stays open, so each further Apply adds another pass. **Reload** reads the image again; Look menu › **Use all visible layers**. |

Keyboard: ⌘/Ctrl+Z undo · Shift+⌘/Ctrl+Z (or Ctrl+Y) redo (also while a select such as a
blend mode has focus) · ⌘/Ctrl+S save to My Looks · Delete/Backspace remove the selected tool
· ⌘/Ctrl+D duplicate · `E` enable/disable · `I` eyedropper · `\` hold for Before · `F` fit ·
`1` 100% · `+`/`-` zoom · ⌥/Alt+`]` / ⌥/Alt+`[` the pass above / below · in a browser ⌘/Ctrl+O
open an image and Shift+⌘/Ctrl+E export a PNG. On a focused pass card: Enter make it active ·
↑/↓ the card above/below · ⌥/Alt+↑/↓ move the pass · F2 rename · `E` show/hide · Delete remove ·
Shift+F10 its menu (F2, `E`, Delete and Shift+F10 also from the card's eye, source and “…”
buttons). On a focused chip (or a cell's “+”): Enter select · ←/→ along its row (then Top) ·
↑/↓ the same stage in the row above/below · ⌥/Alt+←/→ move the tool across stages ·
⌥/Alt+↑/↓ move it to the pass above/below; only one row is in the Tab order (the one you are
in, else the active pass's). On the footer's top edge (its resize handle): ↑/↓ a row taller or
shorter · Home one row · End as tall as it goes · Enter automatic. On a focused panel edge
(My Looks, Tools / Controls, Passes, Scopes): arrows move it 16 px · Home / End the smallest
and largest size · Enter the usual size. On a
focused look card: Enter load · F2 rename · Delete delete (after a confirm) · Shift+F10 menu ·
arrows move. In the My Looks and Tools search fields: Esc clears · ↓ the first item · Enter
loads or adds it. One-key shortcuts are ignored while typing in a field. Slider drags (pass
opacity included), handle drags and strength changes each make one undo step; steps that end
where they began are dropped.

Eyedropper: `I` picks the selected tool's main color from the image (again, Esc or a
right-click cancels; Alt-click keeps it for another pick); a click, or a whole drag, is one
undo step. In the color popover, arrow keys move the square and strips (Shift = 10×), Enter
commits a field, Esc closes it and focus goes back to the swatch. In Photoshop, an Esc with
nothing open closes the Studio window, asking first when there are unapplied changes: see
[Notes](#notes).

## Files

| File | Role |
|---|---|
| `index.html` | Markup skeleton (toolbar, panels, viewer, chain) + DEV-SCRIPTS block |
| `styles.css` | App styles: the Chimera tokens, then one bannered section per part of the Studio (docs/UI.md, "Style guide"). Widgets and scopes inject their own `gx-` styles on first use (`widgets.css` is the readable copy; the build ships only `styles.css` and `fonts/`) |
| `fonts/` | The Archivo variable font and its licence, `OFL.txt` (SIL Open Font License 1.1). The plugin's Studio page carries the font inline as a `data:` URL |
| `src/00-dom.js` | `UI.dom`: `h()`, `$`, `$$`, `on`, `debounce`, `rafThrottle`, icons, menus, toasts, modals |
| `src/10-host.js` | `UI.host`: browser (localStorage, file input, downloads), Photoshop message protocol (+ mock) and the Photopea plugin bridge (scripts, PNG codec) |
| `src/20-state.js` | `UI.state`: look (passes + Top), active pass, selection, view state, undo/redo with coalescing, pass commands, events, keyboard shortcuts (API: docs/UI.md) |
| `src/30-renderer.js` | `UI.renderer`: preview / interactive / thumbnail proxies, `ChimeraFX.Session` per proxy, rAF-coalesced renders, strength blend, full-res export, `renderBefore` and `sample` for eyedroppers |
| `src/40-viewer.js` | `UI.viewer`: HiDPI canvas, fit/100%/zoom/pan, Before/Split/After, point handles, HUD, the eyedropper (`startEyedropper`) |
| `src/50-widgets.js` | `UI.widgets`: slider, toggle, choice, color swatch, the color popover (square and hue strip, hex, RGB/HSB fields, recent colors, eyedropper, "Sample screen"), the eyedropper button, the color chip, color wheel, curve editor, point, LUT, text |
| `src/55-luts.js` | `UI.luts`: the built-in LUT browser (categories, search, thumbnails on your image, one undo step per session), LUT thumbnails for the field and the library, the camera-log "move to start of Subject" hint, look-file LUT mapping |
| `src/60-controls.js` | `UI.controls`: controls panel generated from the selected tool's param specs, and the color-picking glue (hue chips, wheel eyedroppers, White balance, the `I` key) |
| `src/70-chain.js` | `UI.chain`: the chain footer, a table with a row of stage cells per pass (top pass first) and the Top column beside them; chips, drag & drop between stages and passes, keyboard, the footer's height (automatic or the user's, its resize handle), Strength |
| `src/72-passes.js` | `UI.passes`: the pass panel, the chain's first column: a two-line card per pass beside its row (opacity, blend, source, reorder, rename), the "+" menu, saved looks and passes dropped between the passes (over the cards or their rows), the Strength slot |
| `src/75-library.js` | `UI.library`: tools grouped by `def.group`, search, click/drag to add, and the built-in LUTs group |
| `src/80-presets.js` | `UI.presets`: My Looks, the saved-looks sidebar: search (pass and tool names too), folders, lazy idle-time thumbnails, card menu (stack, rename, update, duplicate, move, export, delete), look packs, safe storage (backup, session-only mode, rolled-back writes), the card drag payload and `getLook` / `list` / `load` for the passes and the viewer (API: docs/UI.md) |
| `src/85-scopes.js` | `UI.scopes`: waveform, parade, vectorscope, histogram |
| `src/90-app.js` | `UI.app`: boot, sample scene, toolbar, Look menu, app shortcuts, file I/O, drops and paste, scopes dock, panels |
| `widgets.css` | Same CSS as embedded in `50-widgets.js` / `85-scopes.js` (kept in sync; checked by the tests) |
| `dev/widgets.html` | Widget + scope gallery (`?css=link` loads `widgets.css` instead of the injected styles) |

Everything that lists tools, stages or params is generated from the engine at runtime
(`ChimeraFX.listTools()`, `ChimeraFX.STAGES`, param specs), so new tools appear without UI
changes. The product ships no preset looks: the left panel lists only the user's own.

## Notes

- Rendering runs on the main thread (no Worker: the engine bundle can't always be imported
  into one from the Photoshop WebView's local page). The preview proxy (long
  edge ≤ 1400 px, 1600 on large screens) renders on release; while a control is dragged
  a half-size proxy is rendered instead and the full one follows ~170 ms after the last
  change. A tool that throws while rendering is reported (toast + red chip) and the last
  good frame stays on screen.
- Storage keys (`UI.host.KEYS`; frozen since 0.1.0, see docs/PHOTOSHOP.md): `gfxr.userLooks`
  (My Looks), `gfxr.session` (current look, restored on reload), `gfxr.settings` (scopes
  state). In the browser they live in localStorage; in Photoshop they go through the
  plugin's `storage.get/set` RPC.
- My Looks never writes over saved looks it couldn't read: a `gfxr.userLooks` value that is
  not a list of looks is first copied to `chimerafx.userLooksBackup` (to
  `chimerafx.userLooksBackup.<ms>` when that one already holds a different backup) and My
  Looks starts empty; saved looks this build can't fully read (a newer format, an unknown
  tool) are kept as they are and never shown. When the browser refuses storage on the page
  (blocked third-party data in Photopea's frame, all cookies blocked), My Looks keeps looks
  for the session only and says so; export them with “…” › Export all looks….
- `chimerafx.recentColors` (the color popover's recent colors, newest first, 12 at most) is
  stored the same way, read the first time a popover opens. `chimerafx.photopea` (Photopea
  only: Look menu › Use all visible layers) lives in the plugin page's localStorage. New keys
  use the `chimerafx.` prefix and, once shipped, are as frozen as the old ones.
- Photoshop's macOS WebView has no `window.EyeDropper`, so "Sample screen" only shows where the
  browser offers it; the eyedropper on the image works everywhere.
- In Photoshop, an Esc that the Studio doesn't use closes the whole Studio window like Cancel.
  When the look has changes that aren't applied, it asks "Close without applying?" first
  (Keep editing is the default, and Esc keeps editing). Esc during an eyedropper pick cancels
  the pick, and menus, dialogs, the color popover, the LUT browser, searches and renames
  handle Esc the same way, so the window stays open.
- Images larger than 40 MP are scaled down to 40 MP when opened in the browser.
- Photoshop mode is chosen from `window.uxpHost` (or `?host=photoshop`). On a local (`file:`)
  page the boot waits up to 0.6 s for the bridge before settling on browser mode. Photopea
  mode is chosen from `?host=photopea` or a photopea.com parent frame.
- Loading a saved look or importing one first shows the half-size draft, then the full preview
  (the same as while dragging a control). Undo/redo renders the full preview directly.
- Nothing in `ui/src` touches the DOM while the scripts load: modules only define APIs, and
  `90-app.js` boots on `DOMContentLoaded`. `tests/ui-static.test.mjs` (run by `npm test`)
  checks this by loading `dist/builder/chimerafx-ui.js` against a document stub that throws on
  access. It also checks the page's references, the DEV-SCRIPTS block, that `dist/builder`
  matches the sources, the CSS copy in `widgets.css`, the module APIs, the undo history and
  the Photoshop message protocol (with no DOM).
- The other UI suites run the real modules headless: `tests/ui-looks` (My Looks),
  `ui-passes` (the pass panel and stacking), `ui-pass-layers` (Photoshop's Pass layers toggle and
what Apply sends), `ui-luts` (the LUT browser and look-file LUTs),
  `ui-picker` (the color popover and eyedroppers), `ui-render-errors` (which tool a render
  error blames) and `host-chunks` (large Photoshop answers). `tests/_fake-dom.mjs` is a small
  dependency-free DOM (elements, attributes, events, focus, simple selectors; no layout) that
  runs the Studio scripts in `node:vm` for `ui-luts`, `ui-picker` and `ui-render-errors`;
  `ui-looks` and `ui-passes` carry smaller stubs of their own. Layout is checked in a browser.
