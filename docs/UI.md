# ChimeraFX Studio — UI spec

ChimeraFX Studio is a single-page web UI (plain HTML/CSS/JS, no framework, no
build step beyond concatenation) that runs:

1. **Standalone** in any modern browser (`ui/index.html` served over http) —
   open an image, build a look, export PNG/JPEG, `.cube` or the look file.
2. **Inside Photoshop**, hosted by the ChimeraFX UXP plugin (see `docs/PHOTOSHOP.md`),
   where it receives a preview proxy of the active layer and returns the look.
3. **Inside Photopea**, as a plugin panel (see `docs/PHOTOPEA.md`), where it reads the
   document at full resolution and adds each applied look as a new layer.

The UI never touches Photoshop directly — all host interaction goes through
`UI.host` (`ui/src/10-host.js`).

## Files

```
ui/index.html            markup skeleton; between <!-- DEV-SCRIPTS --> markers it loads
                         ../dist/chimerafx-engine.js and every ui/src/*.js in order (the build
                         replaces that block with the two bundles)
ui/styles.css            app styles: tokens first, then one bannered section per part (see "Style guide")
ui/widgets.css           readable copy of the gx- widget + scope CSS that 50-widgets.js / 85-scopes.js inject
ui/fonts/                Archivo variable font + OFL.txt (SIL Open Font License 1.1, see THIRD_PARTY_NOTICES.md)
ui/src/00-dom.js         tiny DOM helpers (h(), $, $$, on, debounce, rafThrottle, slug), icons, the brand mark,
                         menus, toasts, dialogs
ui/src/10-host.js        UI.host: the browser, Photoshop, Photopea and Blender bridges (+ the built-in mock plugin)
ui/src/20-state.js       app state (look, active pass, selection), undo/redo, events, keyboard shortcuts
ui/src/30-renderer.js    preview rendering (LS.Session, proxies, throttling; main thread only, no Worker),
                         R.sample for eyedroppers
ui/src/40-viewer.js      canvas viewer: fit/zoom/pan, before/after/split, point handles, the eyedropper
ui/src/50-widgets.js     slider, toggle, choice, color swatch, the color popover (colorPopover), eyedropper button
                         (dropper), color chip (colorChip), recent colors (recentColors), color wheel, curve
                         editor, point field (pointField), LUT field (lutField), text field (textField)
ui/src/55-luts.js        UI.luts: the built-in LUT browser (thumbnails on the current image), look-file LUT mapping
ui/src/60-controls.js    controls panel generated from tool param specs, and the color-picking glue (pickPlan,
                         applyPick, startPick: hue chips, wheel eyedroppers, White balance, the I key)
ui/src/70-chain.js       the chain footer: a row of Subject/Matte/Lens/Camera/Post per pass, Top beside them
                         (chips, drag & drop, the footer's height and its handle)
ui/src/72-passes.js      pass panel, the chain's first column: the passes top first as cards beside their rows
                         (opacity, blend, source), Strength in its head
ui/src/75-library.js     tool library (grouped, searchable, click or drag to add) and the built-in LUTs group
ui/src/80-presets.js     My Looks: the user's saved looks (folders, search, look packs, drag to stack), with live
                         thumbnails rendered on the current image
ui/src/85-scopes.js      waveform, RGB parade, vectorscope, histogram
ui/src/90-app.js         UI.app: boot, layout, toolbar, Look menu, app shortcuts, file open/export, drops and paste
ui/dev/widgets.html      widget + scope gallery (?css=link loads ui/widgets.css instead of the injected styles)
```

There is no `ui/assets/`: icons are inline SVG, the app's in 00-dom.js (`UI.dom.icon`) and the
widgets' own (eyedropper, screen, …) in the icon map of 50-widgets.js.

All UI scripts are classic scripts sharing a global `ChimeraFXUI` namespace (like the
engine's `ChimeraFX`). No ES modules (the Photoshop WebView may load from a custom
scheme where module CORS rules bite), no network requests: the one web font (Archivo) ships in
`ui/fonts/`.

## Layout

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ ChimeraFX  │ Look: Desert Ops ✎ │ ↶ ↷ │ Before · Split · After │ Fit 100% │ Scopes │ Cancel │ APPLY │
├────────────┬───────────────────────────────────────────────────────┬─────────────────┤
│ MY LOOKS   │                                                       │ [Tools][Controls]│
│ ⌕ search   │                       VIEWER                          │ grouped library │
│ Save look  │      (canvas, split divider, on-canvas point handles)  │  or the params  │
│ ▢ ▢        │                                                       │  of the selected│
│ ▢ ▢        │                                                       │  tool           │
│ ▢ ▢        │                                                       │ ── Scopes ──    │
├────────────┴──────────────┬────────────────────────────────────────┴───┬─────────────┤
│ Passes 3 + Strength ▬●80% │ SUBJECT › MATTE › LENS › CAMERA › POST     ┊ TOP 100%    │
│ ◉ ⠿ Grain            ↥ ⋯  │ +         +       +      [Grain]  [Fade]   ┊ [Letterbox] │
│     ▬●── 50%  Normal ▾    │                                            ┊ [Vignette]  │
│ ◉ ⠿ Teal             ↥ ⋯  │ [Teal/Or] +       +      +        +        ┊             │
│     ▬●── 40%  Screen ▾    │                                            ┊             │
│ ◉ ⠿ Base               ⋯  │ [3-Way]   +       [Glow] +        +        ┊             │
│     ▬▬▬ 100%  Normal ▾    │ one row of tools per pass, by its card     ┊             │
└───────────────────────────┴────────────────────────────────────────────┴─────────────┘
```

- Minimum usable size 1100×680. Below 1280 px the side panels get narrower and My Looks
  folds away; the toolbar's panel buttons show and hide either panel. At the minimum, with a
  stack and tools in Top, about one chip per stage fits and the chain's table scrolls
  sideways. The Studio opens in its first layout at once (`.app.is-booting`, ended by 90-app's
  `endBoot` once that layout is computed): My Looks folding doesn't slide at launch.
- The Chimera look (see "Style guide"): graphite surfaces, silver text, one orange accent
  `#ff964f`, a silver primary button; Archivo, tabular numbers for values.
- The chain footer (`UI.chain`) is a table of the look's passes, **one row per pass**, top
  pass first like Photoshop's Layers panel. Its first column is the **pass panel**
  (`UI.passes`): each pass as a two-line card beside its row (eye, name, source and "…",
  then Opacity and blend mode), with the global Strength in its head. Then one column per
  home stage of `LS.STAGES`, left→right (the light path), each named once in the column
  heads with its icon, chevrons between them: a cell holds one pass's chips of one stage.
  The **active pass** (new tools go there) is the raised card with an orange edge, its row
  tinted; a hidden pass dims its row's chips. **Top**, the look's one global group (applied
  after every pass, at 100%: a "100%" tag in its head, Strength doesn't fade it), is one
  column at the right end of the footer, beside every row, behind a `.zone-sep` hairline:
  its chips run down the column, then on in another (one row in a one-pass footer), at
  most about a third of the footer wide (34%), and scroll inside beyond that. An empty cell
  is a "+" (a dashed "+ drop a tool" box in the active row; "+ drop any tool" in Top); on
  windows 1279 px wide or less every hint is only "+", and a stage no pass uses shows only
  its icon in the heads (its name in the tooltip). Chips show the tool icon, name and a
  one-line summary (`LS.look.toolSummary`), an enable toggle (eye) and a remove (×) on
  hover. Selected chip is outlined in accent. The table scrolls both ways inside the
  footer: the column heads stick to its top and the pass column to its left (shaded while
  something is scrolled under them). The footer grows with the passes up to 30% of the
  window below the toolbar, in whole rows, then scrolls: two rows at 680 px, three at 900,
  four at 1080, five at 1200 (one pass: 93 px, about the one-pass footer of before). The
  handle on its top edge sets a height of your own (see Behaviour, Chain); when that height is
  more than the rows need, they share the spare height equally (one pass fills the footer, two
  take half each, and so on), down to 52 px a row, below which the table scrolls. The chips in
  the table grow with their rows (`--chip-s` on the table, see Chain); Top's keep their size.
- **Panel sizes**: every area's edge is a handle (a separator, `UI.dom.resizer`): My Looks and
  Tools / Controls on their inner edges (`--left-w`, `--right-w`), the Passes column on its
  right edge (`--passes-w`), the footer on its top edge (`--chain-h`) and the scopes dock on
  its top edge (`--scopes-h`). Drag it, or arrows (16 px; the footer: a row), Home / End;
  double-click or Enter for the usual size. The Studio starts at the stylesheet's sizes (264 /
  332 px side panels, 244 / 308 at 1279 px and below; a 280 px pass column, 264 below; 168 px
  scopes, 124 on windows 760 px tall or less) and keeps the user's own in its settings
  (`leftWidth`, `rightWidth`, `passesWidth`, `scopesHeight`, `chainHeight`: px, null = the
  usual one). A side panel stays between 208–560 px (My Looks) or 280–640 px (Tools /
  Controls) and leaves the viewer at least 360 px: a narrower window, or the other panel
  opening, narrows it for the time being, and the width asked for comes back with the room.
  The pass column takes 224–480 px; the scope 96–560 px, leaving 300 px of the right panel to
  the tabs above it. While a side panel's edge is dragged (or kept widths come back at start)
  the columns follow without the panels' slide.

## Behaviour

- **My Looks** (the left panel, `UI.presets`): only the user's saved looks (the product
  ships none), newest first, as cards: a thumbnail rendered on a ~180 px proxy of the
  current image (lazy, in idle time, cached per image + look), the name (up to two lines)
  and, for a stacked look, "3 passes". The tooltip adds the tool count ("Name · 3 passes ·
  7 tools", `LS.look.describe(look).text`), the notes and "Click (or drop on the image) to
  load · drag onto the passes to stack it · right-click for more".
  - Top bar: search with a "…" menu (Import looks…, Export all looks…); then a folder
    select, shown once a folder exists ("All looks (N)", folders A–Z, "Unfiled (n)"), and
    **Save look**. Footer: "N saved looks" ("3 of N saved looks" while filtered). The
    search looks through the name, folder, notes, the pass names the user gave (not the
    default "Base" or "Pass N", which every look has), the name of every tool in every
    pass and Top (so "grain" finds looks that use Film Grain) and LUT names; every word
    must match. In the field, Esc clears it, ↓ goes to the first card and Enter loads it.
  - Folders are `look.category` ('' = Unfiled; the 'My Looks' category older builds
    wrote reads as Unfiled). "All looks" with folders shows sticky folder sections,
    Unfiled last; a folder or no folders shows a flat grid. A folder exists while a look
    is in it; showing a folder that empties goes back to All looks.
  - Card: click / Enter = load (one undo step; a double-click loads once), and so does
    dropping the card on the image. Right-click, "…", Shift+F10 or the context-menu key =
    menu: Load · Stack on current look (`UI.passes.stackLook(id)`: on top of the passes,
    all or nothing, with the pass panel's toast, see Passes) · Rename… (F2; a name another
    saved look has is refused, case-insensitively) · Update with current look (replaces
    passes, Top and strength after a confirm; keeps name, folder and place; the current
    look takes its name; off, titled "Add a tool first", while the current look has no
    tool, and the update refuses an empty look with the toast "Add a tool first: the
    current look is empty.", also when the look became empty while its confirm was open)
    · Duplicate ("Name copy", "Name copy 2"…, at the top; like "Name (2)" below, a long name
    is shortened so the whole name fits the 120 characters a look name keeps) ·
    Move to folder… (the folders as radio items, the look's own checked; New folder…;
    Remove from folder) · Export look… (.cfxlook) · Delete… (Delete / Backspace on a
    focused card, after a confirm; the chain's Delete shortcut is not triggered). Arrow
    keys, Home and End move between cards (up from the top row goes to the search field).
    Cards are draggable (`S.drag.kind === 'look'`, see `UI.presets`) so the passes can
    stack a look and the viewer can load it. A card is a `role="button"` with its "…"
    button inside it, which screen readers handle poorly (left as is for now): Shift+F10,
    the context-menu key and right-click reach the same menu.
  - **Save look** (Cmd/Ctrl+S, Look menu › Save to My Looks…) asks for a name; a name
    that exists asks to replace that look (its place, folder and id stay). A new look
    goes into the folder being shown, else Unfiled. The saved card scrolls into view
    with a short glow. An empty look (no tool in any pass or in Top) is never saved: the
    Save look button and the first-run card's Save current look are off ("Add a tool
    first"; also off while the list loads, "Your saved looks are still loading…", and
    after a failed read), and Cmd/Ctrl+S or the Look menu answer with the toast "Add a
    tool first: the current look is empty."
  - States: loading ("Loading your saved looks…"; in Photoshop the read waits for the
    image handshake), couldn't load ("Your saved looks couldn’t be loaded. Saving is
    off so nothing gets overwritten." + Try again; Save look is off), no saved looks (a
    card with three steps, a tip, Save current look and Import looks…), no search hits
    ("No saved looks match “q”." + Clear search). Session only: when the browser refuses
    storage on the page (Photopea's frame in a private window or with third-party data
    blocked, all cookies blocked), a notice under the top bar says "This browser doesn’t
    let ChimeraFX keep data here, so saved looks last until you close it. Use … › Export
    all looks… to keep them.", saving, updating, duplicating and importing say "for this
    session" ("Saved “X” for this session"), and nothing is written.
  - Nothing saved is lost by a write: a stored value that isn't a list of looks is copied
    to `chimerafx.userLooksBackup` first (`.<ms>` added when that key holds a different
    backup) and My Looks starts empty, with a sticky toast naming the key; saved looks
    this build can't fully read (a newer format, an unknown tool, more than 32 passes)
    are kept as they are and never shown, with one toast a session ("1 saved look was
    made with a newer ChimeraFX. It’s kept, but this version can’t show it."); a write
    that fails is undone ("Couldn’t save “X”: browser storage is full. Looks with a
    loaded .cube LUT are large — keep them as files with Export look…."). Another window
    of the same origin that changes My Looks makes this one read the list again (the
    folder, search and scroll position stay); two saves at the same instant can still
    collide.
  - Look packs: Export all looks… writes "ChimeraFX Looks.cfxlooks"; Import looks…
    (.cfxlooks, .cfxlook, older look files, .json) adds a pack, one look (version 1 or
    2) or a list of looks without loading any: new ids, "Name (2)" for a taken name,
    folders kept; a toast says how many came in, were renamed or skipped (and why), and
    counts looks made with a newer ChimeraFX ("some settings may be missing"). A
    .cfxlooks file dropped on the window, a pack or list opened with Look › Import
    look…, and one pasted outside a text field are imported the same way.
- **Library**: tools grouped by `def.group`, each with icon, name, description
  tooltip ("Stages: Subject, Post, or Top") and badges for its five home stages.
  Click = add to its default stage (or the stage of the selected chip if
  `LS.stageAllows` it — a selected Top chip makes clicks add into Top) in the active
  pass, select it and show Controls. Drag onto a cell of the chain = add there, to that
  cell's pass (cells that don't allow the tool show a "not allowed" state while dragging;
  Top takes every tool).
  After Film, a **LUTs** group (folded by default) lists the built-in LUTs by category,
  each with a thumbnail on the current image; click (or Enter) adds a LUT tool holding
  it — camera log conversions at the start of Subject, creative LUTs at the end of Post —
  and a drag puts it where it is dropped (the drag payload carries `params: { lut }`).
  The search matches LUT names too. In the search field, Esc clears it, ↓ goes to the
  first item and Enter adds it. Adding a tool hides the Tools pane, so a keyboard focus in it
  moves to the Controls tab (`UI.app.setTab`; the same the other way round).
- **Chain**: click chip = select + show Controls tab (a tool of another pass makes
  that pass active); a click elsewhere in a row makes its pass active. Drag chips to
  reorder within a cell, to another stage that allows the tool, or into another pass's
  row: the tool moves to that pass, which becomes active (one undo step, "Move X"); into
  Top moves it to the Top group, out of Top into the row it lands in. With Option (Alt on
  Windows) held at the drop, as in Photoshop, a copy goes there instead and the original stays
  (one undo step, "Duplicate X", the copy selected; the cursor shows a copy while Option is down). A library tool
  dropped on a cell joins that cell's pass, and a cell's "+" (an empty cell's hint) adds to
  its own pass. Keys on a chip, a cell's "+" or hint: ←/→ walk the row (past its end:
  Top, and back to the row), ↑/↓ the same stage of the row above / below (in Top: its
  chips); Alt+←/→ move the tool step by step through the stages of its pass (Top
  included); Alt+↑/↓ move it to the same stage of the pass above / below (in Top: earlier
  / later; a selected tool stays selected and its new pass becomes active). Only one row's
  chips and "+" are in the Tab order: the row holding the keyboard, else the active
  pass's (Top's always). Delete/Backspace removes the selected tool; Cmd/Ctrl+D
  duplicates; E toggles enabled. A saved look being dragged (`S.drag.kind === 'look'`)
  or a pass card (`'pass'`) dims no cell and doesn't drop on one: let go anywhere over
  the cards or their rows and it goes between the passes, by height (an orange line across
  the table shows where); a saved look dropped on Top is stacked on top of the passes
  (the line shows above the top row, scrolled into view). A chip, "+" or hint that takes
  the keyboard focus, and a selected chip, is scrolled into view clear of the sticky heads
  and pass column (`UI.chain.revealChip`); a pointer's focus doesn't scroll, so a click
  lands on the chip it aimed at. Making a pass active (a click, Alt+] / Alt+[, a new or
  stacked pass) scrolls its row into view and keeps the sideways place, and so does a
  footer that gets shorter; a loaded look starts at the top left; undo and redo keep the
  place.
  - **Height**: automatic (see Layout), or your own: drag the handle on the footer's top
    edge (a separator: also ↑/↓ a row at a time, Home one row, End as tall as the window
    allows; double-click or Enter goes back to automatic). Your height stays between one
    row and the window less the toolbar and 220 px of viewer, and is kept with the
    Studio's settings (`settings.chainHeight`, px; null = automatic).
- **Passes** (the pass panel, `UI.passes`): cards top pass first, each beside its row of
  tools and as tall as it. A card has an eye (show / hide), a grip and the name (drag to
  reorder; Option/Alt-drag duplicates the pass at the slot it lands on, even its own, as one
  step "Duplicate pass “X”", made active; a full look says it holds at most 32 passes;
  double-click or F2 renames), the source switch (reads the original image or the
  passes below; not on the bottom pass, where both mean the original) and a "…" menu
  (Duplicate, Rename…, Move up, Move down, Delete — off for the only pass); on its second
  line an **Opacity** slider and the blend mode (`LS.look.BLENDS`). Clicking a card (or its
  row of tools) makes that pass active (its controls don't: you can balance opacities while
  editing another pass); a card is marked brick when its pass holds the tool that made the
  preview fail. "+" adds an
  "Empty pass" (50%, reading the passes below, above the active pass) or stacks a
  saved look from My Looks on top (`UI.presets.list()` / `getLook()`; "No saved looks
  yet" without them). Saved looks dragged from My Looks drop between the passes, over the
  cards or their rows of tools (an orange insertion line across the table), or on Top (on top). A stacked look comes in at half
  its strength: the passes of it that change the image (empty, hidden and 0% passes
  are left out), re-weighted as a block so that each keeps half of its share in the
  saved look, its strength included (`LS.look.passesFromLook`) — for passes that read
  the original with Normal blend, exactly the saved look at 50% over the original;
  once stacked, a pass reading the passes below or blending in another mode acts on
  everything below it, so those come out close rather than exact. The lower passes of a
  stacked stack show small opacities, their exact shares: five looks stacked at 50% and
  saved, then stacked again, come in at 2.9%, 5.6%, 10%, 16.7% and 25%. Its Top tools join
  a one-pass look's pass, or get a "Top · <look>" pass (50%, reading the passes below)
  above several; several passes are named "<pass> · <look>" and one takes the look's
  name, each name at most 60 characters (a long look name is shortened, ending in "…",
  and the names stay distinct). All or nothing, as one undo step ("Stack “X”"): the top
  new pass becomes active and one toast says what happened, the same from the "+" menu,
  a drop or My Looks' Stack on current look: "Stacked “X” as a pass at 50%", "Stacked
  “X” as 3 passes, at half its strength" (its passes show their own, smaller opacities),
  "“X” needs 4 free passes — a look holds at most 32." or
  "“X” has no tools to stack.". A loaded look (My Looks, import, a restored session,
  Photoshop's Re-edit, Load last applied look) opens on its topmost pass that holds a
  tool. New look starts with one empty "Base" pass; stacking looks on it keeps that pass in
  the saved stack, which is harmless (it renders nothing and is left out when the stack is
  stacked again). A look of one pass at 100% Normal shows one "Base" card whose second line
  is a dashed "+ stack a pass" (a saved look dropped there goes on top). The cards scroll
  with their rows (the footer's height: see Layout and Chain). Keyboard on a focused card:
  Enter/Space make it active, ↑/↓ focus the card above/below, Home/End the top/bottom
  card, Alt+↑/↓ move the pass, F2
  rename, E show/hide, Delete remove, Shift+F10 (or the context-menu key) its menu; F2,
  E, Delete and Shift+F10 work from the card's eye, source and "…" buttons too, and the
  "…" menu gives the focus back to the card. The rename field returns to the card on Enter
  or Esc; a click elsewhere commits and keeps that click's focus; Cmd/Ctrl shortcuts
  (Cmd/Ctrl+S, say) work while renaming. Anywhere: Alt+] / Alt+[ make the pass above /
  below active (Photoshop's layer keys).
- **Controls**: generated from param specs:
  - `number` → slider + editable numeric field; double-click the label resets to
    default; Shift = fine adjust; shows unit.
  - `bool` → toggle; `choice` → segmented control (≤4 options) or select.
  - `color` → swatch (+ an eyedropper button beside it) that opens the color popover
    (`UI.widgets.colorPopover`): saturation/brightness square, hue strip, old/new chip, hex,
    R G B (0–255) and H S B fields, a default swatch (double-click the label also resets),
    the last 12 colors used (`chimerafx.recentColors` in host storage), an eyedropper and,
    where `window.EyeDropper` exists, "Sample screen". Native `<input type=color>` only as
    the fallback when the factory is missing.
  - Colour picking is spec-driven (`LS.pick.targetsOf(def)`, docs/ENGINE.md "Pick hints"):
    a hue param (`pick: { as: 'hue' }` / `'hueOffset'`) gets a chip in its color beside the
    slider (it opens the popover in hue mode: a strip over the param's range, an amount strip
    when the hint pairs an amount, e.g. Split Tone) and an eyedropper; HSL Range's hue takes a
    drag (hue + range from the spread; it samples the colour arriving at the tool). Each
    three-way wheel has an eyedropper menu in its head: pick something neutral, pick a color
    to tint toward, choose a tint color. Warm / Cool has a "White balance" row (a tool-level
    `neutralize` target). Every pick goes through `LS.pick.resolvePick` and is one undo step;
    a gray on a hue pick says "Pick a more colorful spot", a clamped hue or a cast beyond the
    range says so too. The Hue Shift track is drawn around the hue it shifts from.
  - `wheel` → color wheel laid out like a vectorscope (`LS.color.vectorscopeAngle`),
    drag the puck (distance = amount, angle = hue), double-click resets; companion
    "level" number params render as a slim slider under each wheel when the tool
    has `<wheel>Level` params (threeWay).
  - `curve` → curve editor with Master/R/G/B tabs, click to add, drag to move,
    drag out / double-click to delete points, identity diagonal and histogram
    backdrop.
  - `point` → shown as a draggable crosshair on the viewer while the tool is
    selected (also numeric x/y fields).
  - `lut` → the LUT field: the current LUT (a thumbnail on the image, its name and
    category for a built-in, title and size for a loaded `.cube`, "(needs update)" when
    a newer version saved it, "Missing LUT: …" in brick when this build lacks it), then
    **Browse…** (the LUT browser, see `UI.luts`), **Load .cube…**, **Export…** (a `.cube`
    for other apps: built-ins at 33 or 65 points, loaded cubes as they are) and clear. A
    camera log conversion that is not first in Subject shows a hint with **Move to start
    of Subject**. Loading a `.cube` or clearing also replaces a chip name that is still
    the previous LUT's title. Clear, Load .cube… and a `.cube` dropped on the field are
    each an undo step of their own (never merged into a LUT browser session just before);
    loading the LUT the tool already holds changes nothing.
  - params with `showIf` are hidden unless the condition holds; `advanced` params
    sit in a collapsed "More" section.
  - Header: tool name, stage (a select over `LS.allowedStages(def)`: the home
    stages, then Top), description, enable toggle, reset-all, delete. The name shares its
    row with those buttons (a long name takes a second line); the stage and the tool's
    group run under both, so neither is cut short in a narrow panel. With no tool
    selected it describes what the chain shows (the active pass and Top).
- **Viewer**: Fit / 100% / mouse-wheel zoom around cursor, drag to pan (space or
  middle button), Before / Split / After modes; in Split the divider is draggable;
  holding `\` temporarily shows Before; a double-click toggles Fit and 100%. Shows a small
  render-time badge. A My Looks card dropped on the image loads that look (`UI.app.dropLook`,
  like a click on the card).
- **Eyedropper** (`UI.viewer.startEyedropper`): a crosshair over the image, a ring in the
  color under the pointer (its hex below it) and a hint pill ("Tool · Target", what to
  click, "Esc to cancel", or "Right-click to cancel" in Photoshop, where an Esc with nothing open closes the
  Studio window, asking first when there are unapplied changes). A click samples a 5×5 patch of preview pixels (image space: the
  same area at any zoom) of what the viewer shows there — Before, After or the Split side
  under the pointer — or, for neutralize and HSL Range's hue, the colour arriving at the tool.
  Dragging previews live (one undo step); release commits. Esc, a right-click, selecting
  another tool or replacing the look cancels; Space-drag still pans, the wheel still zooms;
  Alt-click keeps it for another pick. `I` starts the selected tool's primary target (again:
  cancels).
- **Strength** slider (0–100%, in the pass panel's head; tooltip "Fades every pass
  together, like layer opacity in Photoshop. Top stays at 100%.") blends the whole
  look (every pass) with the original exactly like Photoshop layer opacity (blend in
  display space; see `LS.image.toInterleaved`). Tools in Top are not faded by it:
  they apply after the blend, at full strength. In Photoshop and Photopea, where the
  strength becomes the layer opacity, an amber "Baked" tag beside it warns when
  Apply will bake it into the pixels instead (active Top tools below 100%; never with
  Photoshop's Pass layers on, where an Original layer above the passes holds the strength); its sentence
  ("Apply bakes the strength into the pixels, because tools in Top sit above it: the new
  layer stays at 100% opacity.") is the tag's tooltip and, while it shows, the Strength
  slider's screen-reader description. The tag never squeezes the slider.
- **Scopes** (collapsible): Waveform (luma), RGB Parade, Vectorscope (with skin
  tone line), Histogram. Computed from the displayed preview, subsampled.
- **Undo/Redo**: Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z or Ctrl+Y (also while a select, such as a
  pass's blend mode, has focus; inside text fields the field's own undo); slider drags
  (and pass opacity drags) coalesce into one undo step; undo/redo also return to the pass
  that was active. Steps that change nothing are dropped and the redo stack is kept: a
  gesture that ends where it began (a slider dragged back, an eyedropper drag cancelled
  half-way), a pass's source or blend mode changed and changed back within 0.7 s, a LUT
  browser session that ends on its first LUT, an edit that sets the value already there.
- **I** (not while typing): eyedropper for the selected tool's primary pick target
  (`LS.pick.targetsOf(def)[0]`: White balance, a wheel's neutral, a hue, a color); Esc cancels.
- **Keyboard** (the full table is in ui/README.md, "Using it"): Cmd/Ctrl+Z · Shift+Cmd/Ctrl+Z
  or Ctrl+Y · Cmd/Ctrl+S save to My Looks · Cmd/Ctrl+D duplicate the selected tool ·
  Delete/Backspace remove it · E turn it off/on · I its eyedropper · `\` hold for Before ·
  F fit · 1 100% · `+` / `-` zoom · Alt+] / Alt+[ the pass above / below · in a browser,
  Cmd/Ctrl+O open an image and Shift+Cmd/Ctrl+E export a PNG. While typing in a text field
  only Cmd/Ctrl+S, Cmd/Ctrl+O and Shift+Cmd/Ctrl+E fire (undo and redo are the field's own;
  in a `<select>` they stay the Studio's), and no shortcut fires while a dialog is open; keys
  on a focused chip, pass row, card or search field are listed in their bullets above. The
  core keys live in `UI.state.installKeyboard`, Cmd/Ctrl+O, S and Shift+E in 90-app.
- **Look menu** (90-app `lookMenuItems`): New look · Rename… · Save to My Looks… (Cmd/Ctrl+S) ·
  Load last applied look (“Name”), when the host sent the look it applied last (only the
  Photoshop plugin does) · Import look… (its hint lists `.cfxlook
  .cfxlooks .json`; old .gfxrlook files open too, version 1 `tools[]` or version 2
  `passes[]`; a look pack or a plain list of looks goes to My Looks, like a dropped or
  pasted one; a look from a newer format version imports what this build reads with the
  warning "made with a newer ChimeraFX (format N): some settings may be missing", or says
  "“X” was made with a newer ChimeraFX (format N): this version can’t read it.") · Export
  look… (.cfxlook) · Export .cube (33)… / Export .cube (65)… (warns which spatial tools are
  not included, as `LS.lookToCube` reports them — 'Pass name: Tool', 'Top: Tool'; with
  tools in Top the strength is baked into the LUT. The toast says what to do with it in any
  app: "Exported X_33.cube" at 100%; below, "Exported X_33.cube. It’s the look at 100%: set
  the LUT’s amount to 80% (Color Lookup opacity, Lumetri Intensity or Mix)." or, with tools
  in Top, "Exported X_33.cube. Strength 80% is included (the look has tools in Top): keep the
  LUT at 100%."). Export look… and both .cube exports refuse an empty look as Save does
  ("Add a tool first: the current look is empty.", nothing written); exporting the image of
  one is fine. Photopea adds Reload from Photopea and Use all visible
  layers (checked when on); the browser adds Open image… (Cmd/Ctrl+O), Use sample image,
  Export PNG… (Shift+Cmd/Ctrl+E) and Export JPEG….
- **My Looks** keeps whole looks: saving copies every pass and Top; "Update with
  current look" replaces the saved look's passes, Top and strength; thumbnails are
  keyed on all of them. Built-in LUTs are kept as bare references
  (`LS.lutLibrary.compact`) and leave in files with a baked 33³ copy
  (`LS.lutLibrary.portable`).
- **Drops and paste** (90-app, every host): a dropped image opens it (browser), a look
  file is imported, a `.cfxlooks` pack goes to My Looks, a `.cube` becomes a LUT tool (in
  the selected tool's stage when it allows one, else Post). Pasted outside a text field:
  an image (browser), a look (a known format, or format-less JSON with `passes` or
  `tools`), a look pack or a plain list of looks (to My Looks), or `.cube` text
  (`LUT_3D_SIZE` or `LUT_1D_SIZE`: a LUT tool); anything else toasts "The clipboard
  doesn’t hold an image, a look, a look pack or a .cube LUT."
- **Standalone extras**: Open image (button + drag & drop + paste), sample image
  (procedural) on first run, Export PNG/JPEG at full resolution with progress.
- **Photoshop extras**: Apply (sends the look), Cancel, shows the source
  document/layer name and full size (short of room the name gives way first, then the size;
  the re-edit and mock chips keep their width, and the host info never runs under Scopes),
  and **Pass layers** (`#btn-pass-layers`, a ghost toggle with the `layers` icon right before
  Cancel; its label folds away below 1680 px, so in a Studio window on a 1728 px screen,
  1590 px wide, it is the icon alone):
  "Passes as separate layers", one Photoshop layer per pass (its opacity, blend mode and eye),
  clipped to the source like one look layer, with the strength as the original on a layer
  above them and Top on a layer on top, instead of one layer (docs/PHOTOSHOP.md "Passes as
  separate layers"). `aria-pressed`, orange when on; its tooltip says what Apply will make
  ("Passes as separate layers: on. Apply makes one layer per pass, with its opacity and blend
  mode; below 100%, Strength is the original on a layer above them, and tools in Top get a
  layer on top." / "…: off. Apply renders the whole look as one layer. …"), and Apply's
  tooltip follows. It starts from the plugin's settings
  (`settings.passLayers`: the panel option for a new look, how the look was applied for a
  re-edit). In a 32-bit document it is dimmed (`aria-disabled`, still hoverable) and its
  tooltip, and a toast on a click, say why ("Passes can’t be separate layers in a 32-bit
  document: Photoshop blends 32-bit layers in linear light, so Apply makes one layer."). Not
  in Photopea or the browser. When re-editing a look applied as separate layers, a blend mode
  the Layers panel uses that passes don't have is explained once in a toast (`info.notice`).
- **Photopea extras**: Apply to Photopea (renders here and adds a layer; the Studio stays
  open, so each Apply adds a pass), Reload where Cancel was (reads the image again), and
  the two Look menu items above.

## Rendering

- Keep the original full image (standalone) and build a preview proxy whose long
  edge is ≤ 1400 px (≤ 1600 on large screens) and a thumbnail proxy (≤ 180 px).
- `new ChimeraFX.Session(proxy, { sourceWidth, sourceHeight })`; call
  `session.render(look, { focusPassId: UI.state.activePassId, original: { data:
  proxyRGBA, components: 4, bitDepth: 8 } })` — every pass and Top in one render; the
  active pass keeps its intermediate steps cached, and `original` (the proxy's own
  encoded pixels) is what the strength blend before Top restores from — and draw
  the result with `LS.image.toRGBA8(result, { original: proxyRGBA, strength:
  LS.look.encodeStrength(look) })` into an `ImageData`. `encodeStrength` is 1 when
  the look has active Top tools (the render already blended toward the original
  before Top), otherwise the strength.
- A Strength change only re-encodes the last render, unless the look has active Top
  tools: then it re-renders (the session re-runs only the flatten step and the Top
  tools). Pass opacity/blend changes re-composite without running tools; a pass
  rename renders nothing.
- Coalesce renders with requestAnimationFrame; while the user drags a slider (or a
  pass opacity), render a half-size "interactive" proxy (separate Session) and
  re-render the full proxy ~170 ms after the drag settles. Loading a look and
  stacking a saved look as passes also show the half-size draft first.
- Thumbnails (`R.renderThumb`) and the full-resolution export (`R.exportFull`, with
  `original` = the source pixels) render the whole look the same way.
- Everything renders on the main thread; there is no Worker. The Photoshop plugin's
  WebView can't always `importScripts` the engine bundle from its local page, and the
  half-size proxy keeps drags responsive (see 30-renderer.js).
- A tool that throws while rendering is reported (`'renderError'`, a toast, a brick chip
  and pass row) and the last good frame stays on screen.

## Style guide (the Chimera look)

ChimeraFX is a member of the Chimera family of apps and borrows its look from ChimeraLink:
machined graphite and brushed silver, one accent, the Archivo variable font, the 8-bit LED
dot mark. Each app of the family has its own accent: ChimeraLink's is ice, ChimeraFX's is
orange (since 0.2.7; it was ice before). The UI stays neutral so the image is the only
colourful thing on screen. Dark only (`color-scheme: dark`).

### Tokens (`ui/styles.css` `:root`)

| token | value | use |
|---|---|---|
| `--graphite` | `#1b1e21` | page and side-panel background (`--bg`, `--panel`) |
| `--header` | `#1d2024` | toolbar, chain footer (its sticky heads and pass column), scopes dock |
| `--raised` / `--raised-2` | `#22262a` / `#262a2f` | dialogs / the "on" pill in a track, popovers |
| `--well` | `#15181a` | recesses: fields, tracks, the chain's cells and pass cards, thumbnails (`--field`) |
| `--edge` / `--edge-soft` | `#30353a` / `#292d32` | hairlines on fields and dialogs / card and region borders |
| `--bevel` | `rgba(255,255,255,.05)` | `inset 0 1px 0` top light on every raised surface |
| `--silver` / `--pewter` / `--lead` | `#dadde0` / `#8f969d` / `#636a71` | primary text / secondary text (meta, counts, hints), idle controls / only placeholders, off and disabled states and non-text (icons, dots, separators), never text people read (`--text`, `--muted`, `--faint`) |
| `--text-2` | `#b5babf` | labels (between silver and pewter) |
| `--orange` (`--orange-rgb`, `--orange-dim`) | `#ff964f` | **the only accent**: selected, focus, live, modified, done (`--accent`, `--ok`) |
| `--amber` (`--amber-rgb`) | `#e2b062` | attention, waiting, held, disabled-but-kept (`--warn`) |
| `--brick` (`--brick-rgb`) | `#e36b67` | failed, invalid, destructive (`--danger`); redder than ChimeraLink's `#dc7462`, so it stays apart from the orange |
| `--ctl` / `--ctl-hover` / `--ctl-edge` | `#2a2f34` / `#31373d` / `#383e45` | secondary button; button, menu and popover rims |
| `--pop`, `--toast` / `--toast-edge` | `#262a2f`, `#2b3035` / `#3c434a` | menus and popovers, toasts and the drop card |
| `--hover-edge`, `--dash`, `--focus-edge` | `#3a4249`, `#343a40`, `#a5806b` | card under the pointer, empty boxes, a focused field's border (a greyed orange) |
| `--card`, `--sheet` | gradients | cards and chips (`#23272b → #1f2226`), dialogs over `--raised` (`#25292e → #1f2226`) |
| `--silver-btn` (`-hover`), `--silver-fill` | gradients | the primary button, progress fills |
| `--lift`, `--sunk`, `--ring` | shadows | the on pill, a field's recess, focus inside clipping containers |
| `--st-subject` … `--st-post`, `--st-top` | `#f0c45e #9ccf7f #62b7ff #b897ff #35c2c1`, rose `#e58fb5` | stage hues: they name stages (icons, dots), never states. Subject is gold, away from the orange accent |

Translucent accents are `rgba(var(--orange-rgb), a)` (no `color-mix()`). The orange ladder:
`.035` drop fill, `.07` selected card, `.16` dim (counters, focus halo), `.22` switch track,
`.28` selection and glow, `.5` drop label, `.55` selected edge, `.7` inset focus ring, `.75`
selected chip edge. The old names (`--bg`, `--accent`, `--teal`, …) stay as aliases so older
rules keep working; new rules use the palette names. The gx- widgets have their own
`--gx-*` copies of the same values (`ui/widgets.css`).

**Meaning.** Orange = on, selected, focused, live, done (Chimera has no green). Amber = needs
the user, waiting, held, a disabled tool that is still in the look. Brick = failed or
destructive (brick text on a brick-tinted surface, never a red fill). Lead = off. The one
primary action per view is the silver button.

**Meta text is pewter.** Informational text that people need to read — counts, hints, sub
lines, menu hints, folder heads, the "100%" tag, "3 passes", a LUT's size — is `--pewter`
(4.75:1 or better on every surface it sits on), or `--text-2` on toasts and on tinted,
selected surfaces (the current card, the selected LUT tile), where pewter drops below
4.5:1. `--lead` (about 2.4–3.3:1) is only for placeholders, off and disabled states (a disabled
menu item, a hidden pass) and non-text: icons, dots, separators. The gx widgets follow the
same rule with `--gx-muted` and `--gx-faint`. One kind of text is still faint on purpose: the
one-letter axis labels beside the widgets' number fields (R G B, H S B, X Y: `.gx-axis`). This keeps the
hierarchy a little flatter than chimeraLink's, where counts and hints are lead.

**Functional colours stay as they are**: the scopes (background, graticules, RGB traces,
skin-tone line), the curve channel colours, the hue/temperature/tint slider gradients, the
colour wheel and picker canvases, the white split line, knob and point handles over the
image, the checkerboard, and the viewer's surround, which stays darker and neutral (no tint
around the image).

### Type

Archivo (variable: weight 100–900, width 62–125 %) for everything; `--mono` (system mono)
only for hex codes, `.cube` sizes and paths. Body 12px/1.4, `font-variant-numeric:
tabular-nums` everywhere. Hierarchy comes from width and weight, **never from uppercase
labels** (letter-spacing at most .02em).

| use | size / weight / width |
|---|---|
| wordmark | 16 / 600 / 125 %, .01em |
| dialog title | 18 / 560 / 118 % |
| panel and section titles (My Looks, Scopes) | 14 / 560 / 115 % |
| the selected tool's name (Controls) | 15 / 560 / 108 % |
| look name (toolbar) | 13.5 / 560 / 104 % |
| card, chip and pass names | 12.5 / 560 |
| small heads (library groups, More, the chain's column heads) | 12 / 560–600 / 106–112 %, pewter |
| labels, menu items, buttons | 12–13 / 400 (buttons 520, the primary 600) |
| meta, counts, sub lines | 11–11.5 / 400, pewter (text-2 on toasts and tinted, selected surfaces); never lead: it is below 4.5:1 on every surface, so lead is only for placeholders, off and disabled states and non-text |
| tags, stage letters | 9.5–11 / 560–600 (nothing at 400 below 10 px) |

### Shape and depth

Radii: 18 dialogs, notices, loading and busy cards (`--r-panel`) · 12 wells and empty boxes
(`--r-unit`) · 11 cards and the toolbar tracks · 10 menus, popovers, toasts · 9 chips · 8
buttons, fields, tabs (`--r-ctl`) · 6–7 small buttons, segmented buttons, menu items
(`--r-chip`). Raised surfaces get the bevel; recesses get `--sunk`; elevation: popovers
`0 12px 32px rgba(0,0,0,.5)`, toasts `0 10px 30px`, dialogs `0 30px 80px rgba(0,0,0,.6)` over a
`rgba(10,12,14,.72)` scrim. Motion .12–.2 s; buttons press with `translateY(1px)`; everything
stops under `prefers-reduced-motion`.

**Focus**: `:focus-visible { outline: 2px solid var(--orange); outline-offset: 2px }`. Fields:
`--focus-edge` border plus a `0 0 0 3px var(--orange-dim)` halo (2px in gx widgets). Inside
containers that clip (tracks, lists, the library): `box-shadow: var(--ring)`.

### Components (what exists, where)

- **Buttons** `.btn` (28 px, `--ctl` with a bevel), `.btn-primary` (silver gradient, dark
  text), `.btn-ghost` (quiet, pewter), `.btn-danger`, `.btn-amber`, `.btn-sm` (24 px),
  `.icon-btn` (28 px, `.icon-btn-sm` 22 px). One primary per view.
- **Fields** `.field` (28 px well, recess, focus halo), `select.field`, `.search` + `.search-field`.
- **Tracks** `.seg` / `.seg-btn` (UI.dom.segmented), `.seg-view` (toolbar, 28 px buttons),
  `.seg-sm`; `.tabs` / `.tab` (the right panel's pill bar). The on pill is `--raised-2` +
  `--lift`.
- **Cards** `.preset` (saved look), `.chip` (a tool in the chain, `.is-selected` = orange edge
  and glow, `.is-disabled` dashed with an amber eye, `.is-error` brick).
- **Wells** `.zone` (a cell of the chain: one stage of one pass; Top's well is its `.zone-list`),
  `.pass-row` (a pass card; raised with an orange edge while active), `.zone-hint` / `.panel-empty`
  (dashed empty boxes).
- **Overlays** `.menu` (no accent fill; hover `rgba(255,255,255,.07)`), `.toast` (`-ok` orange,
  `-warn` amber, `-error` brick), `.modal`, `.busy-card`, `.loading-card`, `.drop-card`.
- **Attention block** `.ctl-disabled-note` (amber-tinted gradient, `#3d3529` rim): reuse it
  for any "this needs you" notice.
- **Widgets** (gx-): the slider is a recessed 4 px rail with a flat silver fill (it can grow
  either way from 0) and a silver knob; the switch is Chimera's (recessed track, orange when on);
  `.gx-pop` is the colour popover (`.gx-pop-head`, `.gx-pop-fields`, `.gx-swatches` of recent
  colours, `.gx-default`; `.is-hue` in hue mode, `.is-dropping` while its eyedropper runs: still
  opaque, its content dimmed with `filter: saturate(.4) brightness(.7)` and the lit `.gx-pop-drop`
  left out; a press anywhere else on it only stops the pick and is swallowed, so nothing under
  the popover ever gets the click); `.gx-dropper` is the eyedropper
  button (20 px; `.has-text` labelled, orange `.is-active` while its pick runs), `.gx-chipbtn` a
  color chip button (20 × 20, radius 5), `.gx-acc` a slider's accessory slot (a hue chip and its
  eyedropper, 6 px apart), `.gx-wheel-actions` the left of a wheel's head.
- **LUT browser** (`ui/styles.css` "LUT browser"): `.lut-pop`, the 24 px category pills
  `.lut-pill`, `.lut-tile`, the LUT field's `.lut-field-*` rows, `.lut-hint`, the library's
  `.lib-lut` rows (see the recipe below).
- **Eyedropper** (`ui/styles.css` "Eyedropper", after the viewer): `.eyedrop-layer` (crosshair),
  `.eyedrop-ring` (white hairlines on the image, the picked color as its band), `.eyedrop-hint`
  (the pill at the bottom of the viewer), `.ctl-pick` (the White balance row).

### Recipes for the next features

Each goes in its own bannered section of `ui/styles.css`, placed right after the section it
belongs with, with its `@media` rules inside it. Copy the values, not chimeraLink's class
names (its `.chip`, `.panel`, `.menu` mean other things here).

**Saved-looks cards** (the left panel; `.preset` already looks like this):

```css
.look-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 10px 0 8px; }
.look-card { position: relative; display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 5px 5px 7px;
  border: 1px solid var(--edge-soft); border-radius: 11px; background: var(--card); box-shadow: inset 0 1px 0 var(--bevel); cursor: pointer; }
.look-card:hover { border-color: var(--hover-edge); }
.look-card:focus-visible { outline: 2px solid var(--orange); outline-offset: 2px; }
.look-card.is-current { border-color: rgba(var(--orange-rgb), 0.55); background: rgba(var(--orange-rgb), 0.07); }
.look-card.is-drop { background: var(--orange-dim); box-shadow: inset 0 0 0 1px rgba(var(--orange-rgb), 0.5); }
.look-thumb { position: relative; overflow: hidden; border-radius: 7px; background: var(--well); }
.look-name { display: -webkit-box; margin: 0 2px; overflow: hidden; color: var(--silver); font-size: 12.5px; font-weight: 560;
  line-height: 1.3; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }   /* up to two lines */
.look-meta { margin: -4px 2px 0; overflow: hidden; color: var(--pewter); font-size: 11.5px; text-overflow: ellipsis; white-space: nowrap; }  /* "3 passes" */
.look-card.is-current .look-meta { color: var(--text-2); }                         /* pewter is below 4.5:1 on the orange tint */
.look-more { position: absolute; top: 9px; right: 9px; width: 24px; height: 24px; border: 0; border-radius: var(--r-chip);
  background: rgba(21, 24, 26, 0.8); color: var(--pewter); opacity: 0; }            /* hover: rgba(38,42,47,.95) + silver */
.look-card:hover .look-more, .look-card:focus-within .look-more { opacity: 1; }
.looks-head { display: flex; align-items: center; gap: 10px; }                     /* title + count in pewter 12px + a .btn-sm .btn-ghost "Save" */
```

Built with the `.preset*` classes (`.preset-meta` is the meta line, `.is-drag-source`, `.is-new` the
"just saved" glow): folder heads are `.preset-section-head` (sticky, the library's group-head type,
the count in pewter; the first row of a section keeps 4 px under the head so a focus ring shows
whole), states `.presets-state` (loading, `.is-failed`), `.presets-notice` (session only, under the
top bar) and `.presets-empty` (first run), no hits `.panel-empty`; the footer count is pewter.

**Passes** (stacked layers of effects, each blended with an opacity). A switcher in a track
and a list of rows in a well, top-down like Photoshop's layers:

```css
.pass-tabs { display: flex; gap: 2px; padding: 3px; overflow-x: auto; border: 1px solid var(--edge-soft); border-radius: 11px; background: var(--well); }
.pass-tab { display: inline-flex; align-items: center; gap: 7px; height: 26px; padding: 0 8px 0 12px; border: 0; border-radius: 8px;
  background: none; color: var(--pewter); font-size: 12.5px; white-space: nowrap; }
.pass-tab.is-on { background: var(--raised-2); color: var(--silver); box-shadow: var(--lift); }
.pass-count { min-width: 34px; height: 18px; padding: 0 5px; border-radius: 9px; background: var(--orange-dim); color: var(--orange);
  font-size: 11px; font-weight: 600; line-height: 18px; text-align: center; }        /* the pass opacity, "50%" */
.pass-tab.is-muted { color: var(--lead); }
.pass-tab.is-muted .pass-count { background: rgba(255, 255, 255, 0.05); color: var(--lead); }

.pass-list { display: grid; gap: 2px; margin: 0; padding: 4px; list-style: none; border: 1px solid var(--edge-soft);
  border-radius: var(--r-unit); background: var(--well); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.35); }
.pass-row { display: grid; grid-template-columns: 20px minmax(0, 1fr) minmax(96px, 120px) 22px; align-items: center; gap: 0 10px;
  min-height: 38px; padding: 4px 6px 4px 8px; border-radius: 8px; }
.pass-row:hover { background: rgba(255, 255, 255, 0.03); }
.pass-row.is-on { background: var(--raised-2); box-shadow: var(--lift); }           /* the pass being edited */
.pass-name { overflow: hidden; color: var(--silver); font-size: 12.5px; font-weight: 560; text-overflow: ellipsis; white-space: nowrap; }
.pass-sub { color: var(--pewter); font-size: 11px; }                                 /* "4 tools" */
.pass-row.is-muted .pass-name, .pass-row.is-muted .gx-slider { opacity: 0.45; }
.pass-row.is-dragging { opacity: 0.3; }
.pass-drop { height: 2px; border-radius: 1px; background: var(--orange); box-shadow: 0 0 8px rgba(var(--orange-rgb), 0.65); }
```

The opacity control is the widget slider, compact and unlabelled:
`UI.widgets.slider({ label: '', compact: true, display: 'percent', min: 0, max: 1, step: 0.01 })`
in the third column; the first column holds the eye (`.icon-btn-sm`), the last a `more` menu.

Built (72-passes.js, the "Passes" section of `ui/styles.css`): the list is the first column of
the chain's table, sticky at its left edge (`--header`, a hairline, a shade while the table is
scrolled sideways), its head sticky at the top like the column heads. Each pass is a card as
tall as its row of chips (at least 52 px, a share of a taller footer: `flex: 1 1 0` in a
`.pass-list` that fills the column), 4 px apart, a well with the `--r-unit` radius; a grid of two
22 px lines, eye · name · source · "…" (`.pass-eye`, `.pass-grab`, `.pass-src`, `.pass-more`),
then `.pass-ctl`: the Opacity slider and the blend mode (a quiet `UI.widgets.choice` select).
The active card (`.is-on`) is raised (`--raised-2`, `--lift`) with a 2 px orange edge. The column
is 280 px (264 at 1279 px and below), 44 px more with the "Baked" tag (`.has-bake`, so it
never squeezes Strength), the same for one pass and a stack: nothing slides. `.pass-hint` is
the dashed "+ stack a pass" on the simple card's second line, `.pass-bake` the amber "Baked"
tag, `.pass-drop` the insertion line (it lies across the whole table), `.pass-tabs` is not
used. The pass count, the sub line and "+ stack a pass" are pewter.

**LUT browser tiles** (exists: the "LUT browser" section holds `.lut-pop`, `.lut-pill`,
`.lut-tile`, the LUT field's `.lut-field-*` rows, `.lut-hint` and the library's `.lib-lut`
rows):

```css
.lut-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(92px, 1fr)); gap: 8px; }
.lut-tile { position: relative; display: flex; flex-direction: column; gap: 5px; min-width: 0; padding: 4px 4px 6px;
  border: 1px solid var(--edge-soft); border-radius: 10px; background: var(--card); box-shadow: inset 0 1px 0 var(--bevel); cursor: pointer; }
.lut-tile:hover { border-color: var(--hover-edge); }
.lut-tile.is-on { border-color: rgba(var(--orange-rgb), 0.55); background: rgba(var(--orange-rgb), 0.07); }
.lut-preview { height: 52px; overflow: hidden; border-radius: 6px; background: var(--well); }   /* a thumbnail canvas or a ramp; 46px in short windows */
.lut-name { overflow: hidden; color: var(--silver); font-size: 12px; font-weight: 560; font-stretch: 84%;   /* every built-in name fits */
  text-overflow: ellipsis; white-space: nowrap; }                                            /* a camera tile's name: 100%, two lines */
.lut-meta { padding: 0 2px; color: var(--pewter); font-family: var(--mono); font-size: 10.5px; } /* "33³" */
.lut-tile.is-on .lut-meta { color: var(--text-2); }                                          /* pewter is below 4.5:1 on the tint */
.lut-tag { padding: 1px 6px; border-radius: var(--r-chip); background: var(--orange-dim); color: var(--orange);
  font-size: 10.5px; font-weight: 560; }                                                     /* "Built-in" */
```

As a list instead of a grid: rows like `.lib-item` (icon tile, name over meta, the tag on
the right).

**Colour popover** (exists; these rules are in the gx CSS, all three copies, see Rules): the
popover is Chimera's (`--gx-raised`, `--gx-border-hi`, radius 10, bevel); its swatch row:

```css
.gx-pop .gx-swatches { display: grid; grid-template-columns: repeat(8, 18px); gap: 6px; margin-top: 10px; }
.gx-pop .gx-swatch { width: 18px; height: 18px; padding: 0; border: 0; border-radius: 4px; cursor: pointer;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-pop .gx-swatch.is-on { box-shadow: 0 0 0 2px var(--gx-raised), 0 0 0 3.5px var(--gx-accent); }
.gx-pop .gx-swatch:focus-visible { outline: 2px solid var(--gx-accent); outline-offset: 2px; }
.gx-pop .gx-pop-label { margin-top: 10px; color: var(--gx-muted); font-size: 11px; }     /* "Recent" */
```

Keep the white SV/hue cursors; a hex field is `.gx-hexin` (mono, well, focus halo).

**Top zone** (exists): `.zone[data-stage="top"]` (rose `--st-top`), `.zone-sep` (a 1 px
hairline between the table and Top: Top is outside the light path), `.zone-any` (one column
at the right end of the footer, outside the scrolling table, beside every row: its head lines
up with the column heads, its well, `.zone-list`, with the rows; the well is a grid flowing
by column, `--top-rows` rows of 44 px and `--top-cols` columns of 168 px (156 at 1279 px and
below) that 70-chain sets from the footer's height and the chip count; at most 34% of the
footer wide, scrolling inside beyond that; the rose tint over the well), `.zone-tag` (a pewter
tag in its head, "100%", with ", applied at full strength, after Strength" in a `.chain-vh`
span for screen readers), `.stage-dot.stage-top`.

**Chain** (exists: the "Chain" and "Chain: chips" sections): `.chain-table` is a grid, the pass
column (`max-content`), an 8 px gap, then the five stages (`auto`) with 14 px chevron columns;
rows of at least 52 px (`minmax(52px, 1fr)`: a share of a taller footer; the table is at least
the footer's height minus the 6 px scrollbar room) under a 22 px heads' row, 4 px apart
(`--rows`, set by 70-chain), the table
`fit-content` wide but at least the footer's width, so chips shrink toward their minimum
before it scrolls. `.chain-headband` and the `.col-head`s stick to the top, opaque. The
scroller, `.chain-scroll`, is a stacking context (`isolation: isolate`): WebKit then composites
the table and its sticky heads as one layer; without it each head had a layer of its own, and
after a re-layout (the first chip in a row) WebKit could leave one with none, unpainted (the
Post head and its chevron, in Photoshop's Studio, until the next change). A cell
(`.zone`) is a well, 3 px padding around 44 px chips; `.lane` behind a row is tinted with an
orange hairline for the active pass (`.is-on`); `.zone.is-muted` dims a hidden pass's chips.
Counts and the "+ drop a tool" hints are pewter; an empty cell's hint is at least 72 px wide
(40 px on windows 1279 px wide or less, where hints show only their "+" and a stage no pass
uses shows only its icon in the heads); outside the active row a hint has no dashes until
hovered. Chips are at least 118 px wide (112 px at 1279 px and below), the name at
`font-stretch: 88%`, and `.chip-text` has `width: 0` so a long summary never holds the other
chips of its column wider. In the table every chip size (card, icon, name and summary, the
eye and × buttons, the cell's "+") is multiplied by `--chip-s` (`.chain-table .chip …`, 1 when
unset); Top's chips keep theirs. `.chain-resize` is the handle on the footer's top edge (an
orange line on hover, while resizing and when focused); `.passes-resize` (the pass column's
right edge), `.panel-resize-left` / `-right` (on `.workspace`, at the side panels' inner edges,
hidden while a panel is folded) and `.scopes-resize` (the scopes dock's top edge) look the
same. `.chain-vh` (visually hidden, still read aloud)
lives in the Chain section.

### Brand

- Wordmark `Chimera<span class="brand-fx">FX</span>`: "Chimera" silver, "FX" orange, Archivo
  16/600/125 %, then the version (`#brand-ver`, 11px pewter, filled from `ChimeraFX.VERSION`).
- The mark: the Chimera family's 18 × 14 dot grid (Chimera's 8-bit block icon of three
  triangles, on an LED panel) with the ChimeraFX node lit between their tips: 2 × 2 dots of
  orange `#fc8c45` with a glow, where ChimeraLink lights its node ice. (Before 0.2.7 the node
  was split-tone, ice over amber.) `UI.dom.MARK_ROWS` holds the rows
  (`#` triangle, `o` node, `.` empty); `UI.dom.markSvg({ className, width, height,
  dim })` returns the SVG markup (36 × 28 by default: 2 px a block, whole pixels at 1× and 2×;
  `dim: true` gives the unlit look for empty states). It paints with `#cfx-lit` (the light
  from the top left) and `#cfx-glow`, defined once in the `<svg class="sprite">` at the top
  of `ui/index.html` (rendered but invisible: gradients and filters in `display: none`
  paint nothing). 90-app fills `#brand-mark` at boot.
- Narrow windows: below 1440 px the version goes, at 1180 px and below the word goes and the
  mark stays, so the look name keeps its room.
- Icons: `node scripts/icons.mjs` draws `photoshop/icons/*.png` and the README's app icon
  (`docs/images/icon.png`, the tile on Apple's icon grid with its shadow) from the same rows
  (`MARK_ROWS` there must equal `UI.dom.MARK_ROWS`; tests check both copies and the PNGs).
  The Photopea bookmark page (`photopea/bookmark.html`) holds the mark inline, as
  `markSvg({ className: 'mark', width: 54, height: 42 })` writes it (a test compares them).
- The Photoshop panel (`photoshop/index.html`) uses Photoshop's font and theme colours
  (`--uxp-host-*`); its brand is two flex siblings, "FX" orange on the dark themes and a deep
  orange on the light ones (`prefers-color-scheme`). `photoshop/lib/studio.js` `STUDIO_BG` and
  the panel's `.cfx-studio-*` backgrounds equal the page's `--bg`, so the Studio window never
  flashes another colour.

### Font delivery

`ui/styles.css` loads `url("fonts/archivo-var.woff")`: the dev server and `dist/builder/`
(the build copies `ui/fonts/`) serve it as a file. The plugin's single-file Studio page runs
as a `file:` document, where WebView2 refuses font files, so `scripts/build.mjs`
(`inlineCssUrls`) replaces the url with a `data:font/woff;base64` URL and fails the build if
any other `url()` or an `@import` remains. `OFL.txt` goes to `dist/plugin/fonts/` and so into
the `.ccx`. Glyphs Archivo lacks (⌘ ⇧ in menu hints) fall back to the system font.

### Rules

- Plain CSS for Chromium and WKWebView (Safari 16): no nesting, no `:has()`, no
  `color-mix()`; top/left/right/bottom instead of `inset`.
- New colours come from the tokens; no new accent hues (the pre-Chimera orange and teal, and
  the ice ChimeraFX had from ChimeraLink until 0.2.7, are gone, and a test keeps them out).
  Text people read is pewter or brighter, never lead (see "Meta text is pewter" above).
- A side panel's children are 1 px narrower than its column (`calc(var(--left-w) - 1px)`,
  `calc(var(--right-w) - 1px)`): the panel's border sits inside the column, so nothing in it
  scrolls sideways or gets clipped.
- Widget and scope CSS lives three times, byte for byte: `ui/widgets.css` and the blocks
  between `/*gx-css:begin*/` and `/*gx-css:end*/` in `ui/src/50-widgets.js` and
  `ui/src/85-scopes.js` (tests compare them). Override `--gx-*` tokens, never
  `--gx-widgets-css` / `--gx-scopes-css` (they only mark the file as applied).
- Dense sizes: 24–28 px controls, 12 px body; don't take chimeraLink's 36 px buttons or
  14 px body wholesale.

## Module contracts (so files can be written in parallel)

Global namespace: `window.ChimeraFXUI` (create with `window.ChimeraFXUI = window.ChimeraFXUI || {}` in
00-dom.js; every file is `(function (UI, LS) { 'use strict'; ... })(window.ChimeraFXUI, window.ChimeraFX);`).

### `UI.dom` (00-dom.js)
`h(tag, attrs, ...children)` (attrs: `class`, `style` object, `on<Event>` handlers,
`dataset`, other attributes; children: nodes/strings/arrays/null) · `$(sel, root)` ·
`$$(sel, root)` · `on(el, ev, fn, opts) -> off()` · `debounce(fn, ms)` (with `cancel()`,
`flush()`, `pending()`) · `rafThrottle(fn)` · `clamp` · `isTyping(el)` (text entry, or a
`<select>`) · `icon(name, size) -> SVG element` (icon keys from docs/ENGINE.md plus UI icons:
`undo redo eye eyeOff close plus search folder save download upload settings scopes split
before after fit zoom chevronDown chevronRight drag reset trash duplicate menu check warn
info subject matte lens camera post top`) · `toolIcon(key, size)` / `toolIconKey(key)` /
`hasIcon(name)` · `markSvg(opts)` and `MARK_ROWS` (see "Brand").
- `resizer(el, { axis: 'x' | 'y', sign, get(), range(), set(px | null, final), step, onStart,
  onEnd })` → `{ sync() }`: makes `el` (role separator) a resize handle. A drag (after 2 px;
  `.is-dragging` on the handle meanwhile) sets `get()` at its start plus `sign` × the
  pointer's travel; arrows ±`step` (16; along the axis they move the handle, across it Up /
  Right grows), Home / End the ends of `range()`, double-click or Enter `set(null, true)` (the
  usual size). Sizes are rounded and kept in `range()` before `set` sees them; `final` is
  true at the end of a drag and for keys. `sync()` updates `aria-valuemin` / `-max` / `-now`.
  The side panels, the pass column and the scopes dock use it (the footer's own handle steps
  by rows).
- `menu(anchor | { x, y }, items, opts) -> { close() } | null`: items `{ label, icon, hint,
  title, disabled, danger, checked, radio, onSelect }` | `{ separator: true }` | `{ header:
  'Text' }`; `checked` makes an item a `menuitemcheckbox`, with `radio: true` a
  `menuitemradio` (one choice of several, e.g. a folder), both with `aria-checked`. A press on
  the anchor of the open menu closes it. `closeMenus()`.
- `toast(text, { kind: 'info' | 'ok' | 'warn' | 'error', timeout, sticky, once }) -> { close,
  update }` (the same text and kind within 1.5 s shows once) · `modal({ title, body, buttons:
  [{ label, value, primary, danger }], dismissable, className, onOpen }) -> { el, close(value),
  promise }` (Esc or a press on the scrim cancels a dismissable one; a scrim press in its first
  0.5 s, the second click of a double-click, does not; no press on the scrim or on the dialog's
  plain content (its title, its text, a label) takes the focus out of the dialog, so Esc, Enter
  and Tab keep working; presses on fields and buttons act as usual: focus, caret, selecting
  text) · `prompt({ title, label, value, okLabel, text, allowEmpty }) -> Promise<string |
  null>` (120 characters at most) · `confirm({ title, text, okLabel, cancelLabel, danger }) ->
  Promise<bool>` · `modalOpen()` · `segmented(items, value, onChange, opts) -> { el, set }`.
- `slug(name, fallback)`: a file name for `name`, without the characters file systems refuse
  (`\ / : * ? " < > |`) and half surrogate pairs; each run of white space and control
  characters (U+0000–U+001F, U+007F) becomes one space; at most 200 bytes of UTF-8, cut
  between characters (never inside a surrogate pair), so a name plus any extension the Studio
  adds stays within the file-name limits of macOS (255 bytes of UTF-8) and Windows (255
  characters); no dots or spaces at the end. `fallback` ('untitled' by default) when nothing
  is left.

### `UI.state` (20-state.js)
The look is always a normalized **version 2** look (`S.look`: `passes[]` bottom → top
plus one global `top: { tools }` group; see docs/ENGINE.md "Look model"). The chain
highlights the **active pass** (`S.activePassId`; `S.pass()` falls back to the bottom
pass); new tools go there unless their stage is `'top'` or they are dropped into another
pass's row. The selected tool
(`S.selectedId`) is always in the active pass or in Top: selecting a tool of another
pass activates that pass, and activating another pass deselects a tool of the old one.

- Reading: `pass()` · `getPass(id)` · `getTool(id)` (any pass or Top) · `selectedTool()` ·
  `passOfTool(id)` (null in Top) · `stageTools(stage, passId?)` (Top's tools for `'top'`,
  else that stage of the pass, default the active one) · `indexInStage(tool)` (in its own
  pass or Top) · `def(toolOrType)` · `toolName` · `stageLabel` · `historyInfo()`.
- Tool commands (one undo step each): `addTool(type, stage, index, params, passId?)` (stage
  `'top'` → the Top group, any other → pass `passId`, default the active pass; a stage the
  tool can't take → its default stage; selects it, which makes its pass active) ·
  `removeTool(id)` · `moveTool(id, stage, index, passId?)` (`index` = position among the
  stage's other tools; into `'top'` → the Top group; to a home stage → pass `passId` when
  given (the chain's rows: another pass, undo label "Move X"), else it stays in its pass
  (out of Top: the active pass); false if not allowed or a no-op) ·
  `duplicateTool(id)` (same pass or Top) · `duplicateToolTo(id, stage, index?, passId?)` →
  copy or null (Option/Alt-drag: the copy at `index` among the tools already at the target, the
  original included; default the end; pass `passId`, default the tool's own; `'top'` → Top;
  null when the stage can't take the tool; one step "Duplicate X"; selects the copy) ·
  `toggleTool(id, on?)` · `resetTool(id)` ·
  `setParam(id, key, value, { final, source })` / `setParams(id, values, opts)` (non-final
  edits coalesce; `opts.newStep` starts a new undo step even right after an edit of the
  same params, as the LUT browser does) · `setStrength(v, { final })` · `renameLook(name)`.
- Pass commands (every one but `selectPass` is one undo step):
  - `selectPass(id)` → bool: makes it active (no undo step).
  - `addPass(props?, index?)` → pass | null: no arguments = the '+' button (an empty
    'Pass N', 50%, Normal, source `'previous'`, directly above the active pass); `props`
    `{ name, enabled, opacity, blend, source, tools }` override, `index` = position
    (bottom = 0). Made active. null when the look has `LS.look.MAX_PASSES` passes.
  - `addLookAsPass(savedLook, index?)` → passes[] | null: a saved look (v1 or v2) stacked
    as new passes (`LS.look.passesFromLook`: fresh ids; its effective passes re-weighted
    so the block adds half of the saved look, strength included; its Top tools join a
    single pass or get a 'Top · <look>' pass); default on top of the stack; the top new
    pass becomes active. All or nothing: null, with nothing changed and no undo step,
    when it has nothing to stack or its passes don't all fit under `LS.look.MAX_PASSES`.
  - `removePass(id)` → bool (a look keeps one; the pass below takes over if it was active) ·
    `duplicatePass(id)` → copy (directly above, fresh ids, '… copy', made active) ·
    `duplicatePassTo(id, index)` → copy or null (Option/Alt-drag: inserted at `index` among the
    passes, bottom = 0 … passes.length = on top, made active; null at `LS.look.MAX_PASSES`) ·
    `movePass(id, index)` → bool (`index` = final position, bottom = 0).
  - `setPass(id, patch, { final, source })` → bool: `{ name, enabled, opacity, blend,
    source }` validated by `LS.look.setPass`; non-final edits (an opacity drag) coalesce
    into one undo step like `setParam` (merge key `'pass:' + id + ':' + keys`).
  - `togglePass(id, enabled?)` → bool.
- `setLook(look, { record, label, source, select, passId })` replaces the whole look (v1 or
  v2; returns normalization warnings); the active pass becomes `passId`, else the selected
  tool's pass, else the topmost pass that holds a tool, else the topmost pass — for every
  load: My Looks, import, a restored session, Photoshop's Re-edit and "Load last applied look".
  `init(look)` starts over without history. Undo/redo snapshots keep the look, the
  selection and the active pass.
- Drag payload: `setDrag({ kind: 'new' | 'move', type, stages: LS.allowedStages(def), name,
  id?, params? })` for tools (`params`: values the new tool starts with, e.g. a library
  LUT's `{ lut: ref }`); a saved look is `{ kind: 'look', lookId, name, stages: [] }` and a
  pass card `{ kind: 'pass', id, name, stages: [] }` (cells neither dim nor take them; the
  chain's table takes both, between the passes; Top takes a saved look, on top; the viewer
  loads a saved look).
- Keyboard (`installKeyboard`): Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z and Ctrl+Y undo / redo (also
  while a `<select>` has focus; text fields keep their own undo); Cmd/Ctrl+D duplicates the
  selected tool; Delete / Backspace and E act on it, except from inside the pass panel
  (`.chain-passes`: its Delete and E act on passes), a slider, a widget, a menu or a dialog;
  I, `\`, F, 1, `+` and `-` as in "Keyboard" above; Alt+] / Alt+[ make the pass above / below
  active. Apart from undo / redo in a `<select>`, none of these work while typing
  (`UI.dom.isTyping`: a text field or a `<select>`), and none at all with a dialog open.
- History: slider drags, pass opacity drags and a LUT browser session each make one undo step;
  a step whose edit leaves the look as it was (compared structurally) is dropped and the redo
  stack comes back (see "Undo/Redo" above).
- Events (`on(ev, fn) -> off()`):
  - `'look'` `{ kind, toolId, passId, key, keys, final, source, op }`. Kinds: `params`,
    `toggle`, `strength`, `meta`, `replace` (load, import, undo/redo: `source: 'history'`),
    `structure` (ops `add` `remove` `move` `duplicate` — `passId` = the tool's pass, null
    in Top — and `addPass`, `addLook` (+ `passIds`), `removePass`, `movePass` (+ `from`,
    `to`), `duplicatePass` (+ `sourceId`)), and `pass` (a pass setting: `keys` from
    `name enabled opacity blend source`, `final` false during a drag).
  - `'pass'` `{ id }`: the active pass changed (after the `'look'` event of the command).
  - `'select'` `{ id }` · `'history'` · `'view'` · `'zoom'` · `'zoomRequest'` · `'image'` ·
    `'frame'` · `'renderError'` `{ toolId, toolName, message, error, repeat }` (`toolId`:
    the first tool that fails when rendered on its own, checking only what renders — the
    active tools of `LS.look.effectivePasses`, bottom pass first, then the active Top tools —
    so a tool in a hidden or 0% pass is never blamed; `repeat`: the same tool and message as
    the last error, so the app doesn't toast it again) · `'drag'` · `'showControls'` ·
    `'showTools'` · `'chainHeight'` `{ height }`: the user set the chain footer's height
    with its handle (px, null = automatic again); 90-app keeps it as `settings.chainHeight` ·
    `'passesWidth'` `{ width }`: the user set the pass column's width with its handle (px,
    null = the usual one again); 90-app keeps it as `settings.passesWidth`.
  - `'pickRequest'` `{ toolId }`: the I key, with a selected tool that has pick targets
    (60-controls starts or cancels the eyedropper) · `'eyedropper'` `{ active, toolId,
    cancelled }`: an eyedropper started or ended (40-viewer).

### `UI.passes` (72-passes.js)
The pass panel, the first column of the chain footer's table (70-chain.js creates the column
and calls `init`): a card per pass, top first, each beside its row of tools. DOM only after
`init`; the rest is plain functions of `UI.state` (tested headless in
`tests/ui-passes.test.mjs`).

- `init(container, opts?)` → the element of its head that holds the Strength slider (70-chain.js
  builds the slider into it). `opts`: `area`, the element whose drags of saved looks and passes
  the panel takes, slot by height, and where its insertion line goes (the chain's table:
  cards and rows alike; default the panel itself) · `scroller`, the box that scrolls the cards
  (the chain's `.chain-scroll`; default the panel's own list) · `reveal(el)`, scrolls a card
  into view (the chain's `revealRow`). `strengthSlot()` (null before init) · `render()` (it
  follows `'look'`, `'pass'`, `'drag'`, `'renderError'` and `'frame'` itself).
- Rows and slots: `rowModel(look, activePassId)` → `[{ id, name, index, row, active, enabled,
  opacity, blend, blendLabel, source, sourceShown, tools, top, bottom }]`, TOP ROW FIRST (`index`
  is the position in `look.passes`, bottom = 0) · `indexOfRow(row, n)` / `rowOfIndex(index, n)` ·
  drop slots run top-down (0 = above the top row … n = below the bottom row):
  `insertIndex(slot, n)` → the `look.passes` index a dropped pass gets, `moveIndex(from, slot, n)`
  → the final index of the pass at `from` dragged there (`from` again for the slots beside its
  own row) · `slotAboveActive(look, activePassId)` · `isSimple(look)` (one pass at 100% Normal:
  the compact panel) · `simpleMode(look, built, recheck)`: the mode the rows are built in; it
  follows `isSimple`, but while the passes stay the same only a replaced look (`recheck`) changes
  it, so dragging the only pass's opacity to 100% doesn't rebuild the row under the pointer.
- Menus (`UI.dom.menu` items): `addMenuItems()` — "Empty pass" (`S.addPass()`), then a "Saved
  look" group from `UI.presets.list()` (feature-detected, with `UI.presets.getLook`; once looks are
  filed, one group per folder as in My Looks: A-Z, Unfiled last) or a disabled "No saved looks
  yet" · `passMenuItems(passId)` — Duplicate, Rename…, Move up, Move down, Delete.
- Saved looks: `savedLooks()` · `stackSaved(lookId, index?)` → `{ passes, name }` or `{ error:
  'unavailable' | 'missing' | 'empty' | 'full', name?, needed? }`: `S.addLookAsPass(
  UI.presets.getLook(lookId), index)` (default on top), all or nothing, one undo step, the top new
  pass active (`'full'`: it needs `needed` passes, more than are free) · `stackLook(lookId,
  index?)`: `stackSaved` plus one toast saying what happened — every way of stacking a saved look
  (the "+" menu, drops, My Looks' "Stack on current look") goes through it ·
  `isLookDrag(event)` (`S.drag.kind === 'look'`, else the drag data types) ·
  `lookDropEffect(event)` → `'copy'`, or what the card's `effectAllowed` permits ·
  `dropLook(event, index | null)`: the look id from `S.drag`, else the drag data
  (`application/x-chimerafx-look`, then `text/plain` `chimerafx-look:<id>`); null = on top of
  the stack (the simple panel always stacks on top) · `previewDrop(on)` shows the insertion line
  on top (a saved look over Top), the scroller scrolled to it; `previewDrop(false)` scrolls it
  back.
- `strengthBaked()` → true in Photoshop / Photopea with "strength as opacity" when active Top
  tools sit above a strength below 100% (Apply bakes it; the head shows "Baked"); false in
  Photoshop with Pass layers on (`UI.host.passLayers()`). The tag re-checks on the state event
  `'applyOptions'`, which 90-app emits when the toggle changes and after init.
- Drag payload of a card (its grip and name): `S.setDrag({ kind: 'pass', id, name, stages: [] })` plus
  `application/x-chimerafx-pass` / `text/plain` `chimerafx-pass:<id>`, `effectAllowed` `copyMove`.
  With Option (Alt on Windows) held the drop duplicates the pass (`S.duplicatePassTo(id,
  insertIndex(slot, n))`): the drop effect is `copy`, the line shows every slot (its own too) and
  the panel gets `.is-copy-drag`, so the card stays undimmed, until the drag ends. A full look
  takes no copy: no line, and the drop effect stays `move` unless the drag allows only `copy`
  (macOS while Option is down: anything else would make the browser refuse the drop), so the
  drop comes and its toast says why.

### `UI.chain` (70-chain.js)
The chain footer: a table with one row per pass (top first) and one column per home stage of
`LS.STAGES` (`.chain-table`, in a scroller, `.chain-scroll`), then Top as one column beside it
(`.zone-any`). Row elements: `.lane[data-pass]` behind the row (a click makes the pass active)
and a cell per stage, `.zone[data-stage][data-pass]` (role group, labelled "Stage · pass");
column heads `.col-head[data-stage]` (`.is-empty` when no pass uses the stage). It creates the
table's first column and calls `UI.passes.init(passesEl, { area: tableEl, scroller: scrollEl,
reveal: CH.revealRow })`, then builds the Strength slider into the slot that returns (without
the pass panel, Strength gets a column of its own at the right).
- `init(container)` · `render(scroll)` builds the rows (kept per pass: a row's chips are rebuilt
  only when its tools change) and Top: `'reset'` (a loaded look) starts the table at its top
  left, `'keep'` (undo / redo) keeps its place, and by default the active pass's row is
  scrolled into view when the active pass changed; after a reset or keep the selected chip is
  revealed. It follows `'look'`, `'pass'`, `'select'`, `'drag'`, `'renderError'` and
  `'frame'` itself.
- `revealChip(el)`: scrolls a chip (or a cell's "+" or hint) and its focus ring fully into view,
  8 px clear of the sticky pass column and 4 px under the sticky column heads (a chip in Top
  scrolls Top's own list). It runs for a chip, "+" or hint that takes the keyboard focus and
  for the selected chip, not on a pointer's focus (the scroll would move the chip from under
  the click); an element that isn't laid out is left alone. `revealRow(el)`: the same,
  vertically only (a pass card; the pass panel's `reveal`).
- `endDrag(event)`: the dragend of a chip.
- Drops: a tool (`S.drag.kind` `'new'` or `'move'`) on a cell that `LS.stageAllows` it goes to
  that cell's pass (`S.addTool(d.type, sid, slot.index, d.params, passId)` /
  `S.moveTool(d.id, sid, slot.index, passId)`, the moved tool selected); on Top, into the Top
  group. With Option (Alt on Windows) held, a chip is duplicated instead
  (`isCopyDrag(event)`, read on every dragover and at the drop: the drop effect is `copy`, the
  slot counts the original, which stays undimmed under `.is-copy-drag`, and the drop calls
  `S.duplicateToolTo(d.id, sid, slot.index, passId)`, the copy selected). Chips start their drag
  with `effectAllowed` `copyMove`.
  Saved looks and pass cards over the table are `UI.passes`' (between the passes); a
  saved look on Top goes through `UI.passes.dropLook(event, null)` (on top of the stack). Chip
  drag data: `application/x-chimerafx-tool` and `text/plain` `chimerafx-tool:<id>`.
- Height: `SIZE` `{ head: 22, row: 52, gap: 4, top: 6, bottom: 2, bar: 6, border: 1 }` (px, the
  Chain CSS in numbers: heads' row, pass row, gap, the table's padding, the scrollbar's room,
  the footer's border) · `heightFor(rows)` → the footer height that shows `rows` rows (37 + 56
  per row) · `autoHeight(n, windowHeight)` → every row up to 30% of the window below the
  toolbar, whole rows, at least one · `heightRange(windowHeight)` → `{ min, max }` for the
  user's own (one row … the window less the toolbar and 220 px) · `setHeight(px | null)` gives
  back a saved height (90-app, from `settings.chainHeight`; null = automatic; no event) ·
  `height()` → `{ height, user }` (now, and the user's own or null). The footer's height is
  `--chain-h` on the root element (the app grid's last row; toasts sit above it). The handle,
  `.chain-resize` (role separator, `aria-valuenow` in px, `aria-valuetext` "Automatic: 3 rows
  of passes"), emits the state event `'chainHeight'` `{ height }` when the user changes it.
- Chip scale: `chipScale(footerHeight, rows)` → the scale the rows' height gives the table's
  chips: a chip fills its row less the cell's 8 px (44 px in a 52 px row), 1 while rows are at
  their minimum, at most 1.5, rounded down to 1/1000 · `chipScaleNow()` → the scale applied.
  70-chain sets it as `--chip-s` on the table (every chip size in the "Chain: chips" CSS is
  multiplied by it), taken down to what still fits across: it measures the table at its
  narrowest at scale 1 and at the rows' scale, with the table's column flexing from 0 so Top
  keeps its own width, and interpolates (a table that scrolls sideways at 1 keeps 1). The
  narrowest width is measured on a hidden copy of the table (`.chain-table.is-probe`, which
  skips laying out the pass cards and the chips' contents: neither can change it), never on the
  table itself. It follows the footer's height, the chips there are, the pass column's width
  (also when its "Baked" tag comes or goes) and the footer's width (a `ResizeObserver` on the
  footer and the pass column), and measures again only when one of those changed (a param's
  new value keeps the scale) or the fonts arrived.
- Pass column width: `PASSES_W` `{ min: 224, max: 480 }` · `setPassesWidth(px | null)` gives
  back a saved width (90-app, from `settings.passesWidth`; no event) · `passesWidth()` →
  `{ width, user }` (without the 44 px of the "Baked" tag). The width is `--passes-w` on the
  footer; the handle, `.passes-resize` (`UI.dom.resizer`, in the column, which 72-passes never
  empties), emits `'passesWidth'` `{ width }` when the user is done.

### `UI.renderer` (30-renderer.js)
`setImage(src)` · `request(opts)` · `displayed()` · `beforeImageData()` ·
`renderThumb(look) -> { width, height, data }` · `exportFull(look, opts) -> { promise, cancel }` ·
`thumbSize()` · `thumbOriginal()` · `hasImage()` · `canExportFull()` (the full-resolution source
is kept: browser, Photopea) · `isBusy()` · `makeImageData(w, h)` · `previewEdge()` (1400 or
1600) · the fields `source`, `imageId` (changes with every new image) and `clipAlpha` · and,
for tools that sample the picture (eyedroppers):
`sessionFor(which)` (the `ChimeraFX.Session` of `'preview'` (default), `'interactive'` or
`'thumb'`) · `renderOptions(which)` (`{ focusPassId, original }` to pass to that session) ·
`renderBefore(toolId, which?)` → the read-only linear image the tool receives as input
(`Session.renderBefore`: its pass's input through the pass's earlier tools, or for a Top
tool the finished passes blended by the strength and the earlier Top tools; encode with
strength 1).
- `sample({ source: 'shown' | 'toolInput', u, v, radius, toolId, side, snapshot })` →
  `{ display: [r, g, b], linear: [r, g, b], hex, source, side, x, y, count }` or null (no
  image, `u`/`v` outside 0..1, only transparent pixels, unknown tool). `u`, `v`: 0..1 across
  the image; `radius` (default 2): preview pixels around the point, a (2r+1)² mean in linear
  light, the same image area on the half-size draft and at any zoom. `'shown'` (default):
  what the viewer displays there — the original in Before, the last frame in After, the
  side of the Split divider (`UI.viewer.sideAt(u)`; `side: 'before' | 'after'` forces one);
  `snapshot` (from `snapshot()`) reads a frozen frame instead, so a drag that edits the look
  doesn't feed back. `'toolInput'`: `renderBefore(toolId)` at that point, memoized while what
  the tool's input depends on (the look before the tool, the image) stays the same — the
  tool's own params don't count, so live edits of a pick keep it.
- `snapshot()` → `{ data, width, height }` (a copy of the frame on screen) or null ·
  `releaseSamples()` drops the memoized tool input (the viewer calls it when an eyedropper ends).

### `UI.viewer` (40-viewer.js)
`init(container)` · `fit()` · `zoomTo(z, ax, ay)` · `imageRect()` · `redraw()` ·
`setLoading(text, progress)` · `element()`, and the eyedropper:
- `startEyedropper({ title, label, from: 'shown' | 'input', toolId, multi, radius,
  onSample(sample | samples, { final }), onCancel(), onEnd() })` → `{ cancel(), active() }`
  (null before `init`). One at a time (starting one cancels the last). A crosshair layer over
  the image, a ring showing the colour under the pointer (sampled the way the pick will be:
  `UI.renderer.sample`, `from: 'input'` = `'toolInput'` of `toolId`) and a hint pill (`title`,
  `label`, "Esc to cancel", or "Right-click to cancel" when `UI.host.kind` is `'photoshop'`;
  a right-click on the image cancels everywhere). A click samples (`radius` preview pixels, default 2) and calls
  `onSample(sample, { final: true })`; dragging calls it with `final: false` as the pointer
  moves (`multi`: the growing list of samples, every 3 px) and `final: true` on release, with
  'shown' samples read from the frame on screen when the button went down. One-shot (Alt keeps
  it; a spot with nothing to sample keeps it). Esc (window capture, ahead of popovers), a
  right-click, deselecting `toolId`, removing it, a `'replace'` look event or a new image
  cancel it (`onCancel`); `onEnd` runs once however it ends. Space-drag / middle-drag pan.
- `cancelEyedropper()` · `eyedropperActive()` → bool · `sideAt(u)` → `'before' | 'after'`:
  which image the viewer shows at `u` (Split: the divider's side).

### `UI.widgets` (50-widgets.js) — every factory returns `{ el, setValue(v), destroy() }`, except colorPopover (`{ el, sync, getValue, close, isOpen }`)
- `slider({ label, min, max, step, value, defaultValue, unit, display, hint, gradient, accessory, onInput(v, { final }) })`
  — drag track, Shift = 10× finer, editable number (Enter/blur commits), double-click label
  resets to `defaultValue`. `display: 'percent'` shows `value*100` with `%`. `gradient` is an
  optional CSS background for the track (hue sliders; `setGradient(css)` changes it).
  `accessory`: element(s) between the label and the value (a hue chip + an eyedropper).
  `final` is true on release/commit.
- `toggle({ label, value, hint, onChange(bool) })`
- `choice({ label, options: [{ value, label }], value, hint, onChange(v) })` — segmented control when
  ≤ 4 short options, otherwise a styled `<select>`.
- `colorSwatch({ label, value: '#rrggbb', hint, defaultValue, recentKey, eyedropper, onInput(hex, { final }) })`
  — swatch that opens `colorPopover`; `defaultValue`: double-click the label resets (and the
  popover's default swatch); `eyedropper` (as below) also puts an eyedropper button beside the
  swatch (hidden without `UI.viewer`); `setDropActive(on)` lights it while the app runs a pick
  for this color.
- `colorPopover({ anchor, value, title, mode: 'color' | 'hue', hueRange: [min, max], amount,
  defaultValue, eyedropper, recentKey, onInput(v, { final }), onClose })` → `{ el, sync(v),
  getValue(), close(returnFocus), isOpen() }`. Fixed in `document.body`, right-aligned to
  `anchor`, flips above / clamps to the viewport, scrolls when the window is short; one open
  at a time; closes on an outside pointer-down (not while an eyedropper runs), Esc (focus
  returns to the anchor), Enter in the hex field, or focus leaving it. Color mode (`'#rrggbb'`):
  saturation/brightness square, hue strip, old/new chip, hex, R G B (0–255) and H S B fields
  (Enter / blur commits), a default swatch. Hue mode (hue° or `{ hue, amount }`; `onInput`
  gets `{ hue, amount }`, amount null without one): a strip over `hueRange` only, an amount
  strip when there is an amount, H (and A) fields. Both: recent colors (the last 12 committed,
  `recentKey` default `'chimerafx.recentColors'`, `false`: none; in hue mode they set the hue
  and amount of the color, greys are disabled), an eyedropper button calling
  `UI.viewer.startEyedropper` (looked up at click time; hidden without a viewer, or with
  `eyedropper: false`) — `eyedropper` is passed to it (`{ title, label, from, toolId, multi,
  onSample, onCancel }`); with `onSample` the caller applies picks and syncs the popover,
  without it a picked color becomes the value — and "Sample screen" where `window.EyeDropper`
  exists. Arrow keys move the square and strips (Shift = 10×), final on key release. While its
  eyedropper runs the popover is inert to the pointer: it stays opaque with its content dimmed
  and the eyedropper button lit; a press anywhere else on it only stops the pick and is
  swallowed, so nothing under the popover gets the click, and image pixels under it can't be
  picked (move it, or pick elsewhere). The keyboard still edits it.
- `dropper({ title, text, onClick })` → `{ el, setValue(on), setActive(on), isActive(),
  setDisabled(d), destroy() }` — an eyedropper button (a 20 px icon, or labelled with `text`);
  orange while active. Put it inside a `.gx-w`.
- `colorChip({ value, title, onClick(el) })` → `{ el, setValue(hex), getValue(), setExpanded(on),
  setDisabled(d), destroy() }` — a small (20 px) swatch button that opens a popover.
  `hueChipColor(hue, amount)` → the color a hue chip shows.
- `recentColors`: `{ KEY, MAX: 12, load(key?) → Promise<list>, list(key?), push(hex, key?) }` —
  newest first, once each, stored with `UI.host.storage` (read on first use with
  `storage.get`; when that request fails, as a Photoshop RPC can, the list is never written
  over; a stored value that can't be read, or blocked storage, reads as an empty list).
- `colorWheel({ label, value: { angle, amount }, size, actions, onInput(v, { final }) })` — vectorscope-style
  wheel (hue placement from `ChimeraFX.color.vectorscopeAngle`, inverse via
  `ChimeraFX.color.hueFromVectorscopeAngle`), draggable puck (amount = distance/radius ≤ 1), Shift = fine,
  double-click resets to `{ angle: 0, amount: 0 }`. `actions`: element(s) at the left of its
  head, opposite the reset button.
- `curveEditor({ value: { master, r, g, b }, onInput(v, { final }) })` + `setHistogram(lumaHist256)` —
  square editor (≥ 220 px), channel tabs (RGB/R/G/B), click to add point, drag to move (x clamped
  between neighbours, endpoints keep x), drag far outside / double-click to delete (keep ≥ 2 points),
  draws the curve with `ChimeraFX.curves.build/evaluate`.
- `pointField({ label, value: { x, y }, onInput(v, { final }) })` — two compact numeric fields (the
  viewer provides on-canvas dragging separately).
- `lutField({ label, value, hint, toolId, onInput(valueOrNull, { final, name?, title? }) })` — shows
  the value by `ChimeraFX.lutLibrary.describe` (states `none` `builtin` `newer` `fallback` `missing`
  `custom`; a built-in gets its thumbnail through `UI.luts.thumbInto`). **Browse…** (only when
  `UI.luts` is loaded) calls `UI.luts.open({ anchor, value, toolId, onPick })`: with `toolId` the
  browser edits that tool itself (one undo step per session) and the field only repaints;
  without, picks arrive through `onInput(ref, { final })`. **Load .cube…** via
  `UI.host.openFile({ accept: ['.cube'] })` (or a dropped file), parsed with
  `ChimeraFX.lut.parseCube`, checked (finite, 3D ≤ 129) and stored as
  `ChimeraFX.lut.packCube(cube, { range: 'auto' })` (values outside 0…1 survive), then
  `onInput(packed, { final: true, name, title })`. **Export…** saves through `UI.host.saveFile`
  (a menu of 33 / 65 points for built-ins). With `toolId` it also shows `UI.luts.cameraHint`.
  Pure helpers, no DOM: `lutField.describe(value)` → `{ state, entry, title, name, tag, meta,
  danger, exportable, sizes }` (the field's text), `lutField.cubeFile(value, size)` → `{ name,
  text, size } | null`, `lutField.fromText(text, fileName)` → `{ value, title }` (throws a
  readable message; 90-app's dropped `.cube` uses it too).
- `textField({ label, value, onInput(str, { final }) })`

### `UI.controls` (60-controls.js)
`init(container)` · `render()` · `relayout()`, and the colour-picking glue (pure, no DOM, except
`startPick`):
- `pickPlan(def)` → `{ primary, neutralize, swatches: { key: target }, hues: { key: target },
  wheels: { key: { neutralize, wheel } }, count }` — where each `LS.pick.targetsOf(def)` target
  goes in the panel (`primary` = the I key's).
- `applyPick(toolId, target, sample | samples, { final, force })` → `{ ok, patch, changed, note,
  message }`: `LS.pick.resolvePick`, then one `S.setParams` over the target's own keys (source
  `'pick'`; nothing written when nothing changes; `force`: write anyway, closing a drag's open
  undo step). `message`: what to tell the user ("Pick a more colorful spot", "Hue clamped to
  …", "Partly neutralized: …", "Already neutral" — not with `force`: the drag changed it).
- `pickHandlers(toolId, target)` → `{ onSample(sample, { final }), onCancel() }`: a drag's live
  edits merge into one undo step, the final one commits it (and toasts the message; a drag that
  ends on a grey keeps what it shows, quietly), a cancelled drag restores the params (unless an
  undo already did).
- `startPick(toolId, target?)` (default: the primary; again on the same target cancels) ·
  `cancelPick()` · `pickInstruction(target)` (the hint text) · `huePatch(def, target, { hue,
  amount }, params)` (a hue popover value as params; an offset target measures from its base).

### `UI.scopes` (85-scopes.js)
`create({ mode }) -> { el, setMode(mode), update(rgba8, width, height), destroy() }` with modes
`'waveform' | 'parade' | 'vectorscope' | 'histogram'`; renders into its own canvas (HiDPI aware),
subsamples large inputs (≤ ~250k samples), graticule lines, skin-tone line on the vectorscope.
`UI.scopes.histogram(rgba8, w, h) -> Uint32Array(256)` luma histogram helper (used by the curve editor).

### `UI.presets` (80-presets.js) — My Looks
- `init(container)` builds the panel inside `#presets` and reads the list (resolves when read).
- `getLook(id)` → the saved look **by value**: a normalized version 2 look (a fresh copy without
  `userLookId` / `savedAt` / `createdAt`), or null. Changing it never changes the saved look; the
  passes stack it with `S.addLookAsPass(UI.presets.getLook(id), index)`.
- `list()` → `[{ id, name, category, savedAt, text }]` in display order (newest first; Update keeps a
  look's place); `text` = `LS.look.describe(look).text` ("2 passes · 5 tools").
- Drag payload of a card: `S.setDrag({ kind: 'look', lookId, name, stages: [] })` plus the
  dataTransfer types `'application/x-chimerafx-look'` (the id) and `'text/plain'`
  (`'chimerafx-look:' + id`), `effectAllowed` `'copy'`; dragend → `S.setDrag(null)`. Zones neither dim
  nor take it; the chain root gets `.is-look-drag`; text fields refuse it (a capture-phase guard), so
  the text payload is never typed into one.
- `load(id)` → bool: loads saved look `id` into the editor like a click on its card (one undo
  step); 90-app's image drop uses it · `isPack(data)` → true for parsed JSON that holds several
  looks (a look pack, or a bare array of looks, which is what the storage key holds): those go
  to `importText` · `saveCurrent()` → Promise<record | null> (the Save look dialog; an empty
  look is refused with a toast, whoever calls it) · `refuseEmpty()` → true, after the toast "Add
  a tool first: the current look is empty.", when the current look has no tool in any pass or
  in Top (Save, Update and 90-app's Export look… and Export .cube use it), else false ·
  `importText(text, fileName)` →
  Promise<result | null> (adds a pack, a look or a list of looks; toasts) · `reload()` (Try again) ·
  `render()`.
- Storage: one list under `UI.host.KEYS.userLooks` (frozen `gfxr.userLooks`) via `UI.host.storage`,
  in display order. A record is a normalized version 2 look + `{ userLookId: 'u_l_…', savedAt,
  createdAt }` (ms); its folder is `category` ('' = Unfiled). Built-in LUT params are bare references.
  The list is read with `UI.host.storage.read` and written only after it was read (`loadState`
  `'ok'`), so a failed read (or a save before the Photoshop handshake) never overwrites what is
  stored. Records are replaced, never edited in place, and nothing saved is lost by a write:
  - Entries this build can't fully read are kept verbatim, never shown, and written back unchanged
    after the records: anything that isn't an object, an unknown format, a version above
    `LS.look.VERSION`, an unknown tool type (in a pass, a version 1 `tools` chain or Top), more
    than `LS.look.MAX_PASSES` passes. Unknown extra fields on looks it reads are still normalized
    away when the list is saved.
  - A stored value that isn't a list of looks (`read` says `'unreadable'`, or JSON that isn't an
    array; a stored `null` counts as nothing saved) is first copied, as its text, to
    `chimerafx.userLooksBackup`, or to `chimerafx.userLooksBackup.<ms>` when that key holds a
    different backup (a key already holding the same text is used again); then My Looks starts
    empty. If the copy fails, saving stays off.
  - A write that fails (`storage.set` rejects, `err.quota` when storage is full) puts the list
    back to what is stored and toasts why; when `set` resolves false (the browser refuses
    storage on the page) or `read` says `'blocked'`, My Looks switches to session-only mode: the
    list lives in memory and nothing is written or read again.
  - A `'storage'` event for the key (another window of the same origin; browser and Photopea)
    reads the list again, quietly.
- Look pack (`.cfxlooks`): `{ format: 'chimerafx.lookpack', version: 1, exportedAt: ISO time, looks:
  [looks without userLookId / savedAt / createdAt, category kept, every 'lut' param through
  LS.lutLibrary.portable(value, 33)] }`. On import each 'lut' param goes through
  `LS.lutLibrary.compact`.
- `UI.presets.internal` is the DOM-free data layer (`save`, `rename`, `update`, `duplicate`, `move`,
  `remove`, `importText`, `packText`, `readImport`, `matches`, `foldersOf`, `groupsOf`, `startDrag`,
  `endDrag`, `state`, `records`, `sessionOnly`, `keptWhy`, `onStorage`, `takeNotes`, `saveState`,
  `cardClick`, `cardMeta`, `cardTitle`, `folderMenuItems`, `failText`, `newerFormat`, `BACKUP_KEY`,
  `SESSION_NOTICE`, …), exposed for `tests/ui-looks.test.mjs`. Internal: not a contract for other
  modules.

### `UI.luts` (55-luts.js)
The built-in LUTs in the Studio. DOM-free until `open()`.
- `open({ anchor, value, toolId, onPick(refOrNull, { final, applied }), onClose({ picked, value }) })`
  → `{ el, close(returnFocus) } | null` — the LUT browser, a popover (`.lut-pop`, 340 × up to 460,
  below the anchor, above it, or over it in short windows) with search, category pills
  (`All` + `ChimeraFX.lutLibrary.categories()`; it opens on the category picked last unless
  that hides the current LUT) and tiles (`.lut-tile`; camera log conversions
  span the row with a "Camera" tag), each previewed on the current image; the current LUT is
  highlighted and its description shown below. A typed search looks through every category
  and lists the results in one grid, name matches first (`rank`); no pill is selected while it
  runs, clearing it goes back to the pill, and a pill clicked meanwhile clears it ("No LUTs
  match “…”." when nothing does). Click, Space or Enter applies (Enter in the search applies
  the first result); arrows move
  (↑ from the first row goes to the search, ↓ in the search to the tiles); Esc clears the
  search, then closes keeping the last pick; so does a click outside (in Photoshop the copy
  doesn't mention Esc: its dialog may take Esc and close the Studio). A second `open()` with
  the same anchor closes it. With `toolId` each pick is `UI.state.setParams(toolId, { lut:
  ref, name: '' }, { final: false })` (`name` only when it is empty or the old LUT's title: a
  name the user typed stays), finalized on close: ONE undo step per session. On close
  `onPick(value, { final: true })` reports what the tool holds then (an undo while browsing
  may have taken the last pick back). `close()` · `isOpen()`.
- `pickSession(toolId)` → `{ pick(idOrEntryOrRefOrNull), finish(), picked(), value() } | null` —
  the undo logic the browser uses: picks merge into one undo step of their own (the first
  pick passes `newStep`, so it never merges into a Clear or a previous session just before);
  `finish()` makes it final unless another edit or undo/redo came in between (that already
  closed the step).
- `thumbInto(canvas, entry)` — paints a built-in's thumbnail (cached, or the original with
  `is-pending` on the canvas's parent until it renders in idle time; a canvas follows the
  entry it was given last). `thumbLook(entry)` (the one-tool look: the lut tool in Subject
  for camera entries, Post for creative ones) · `thumbKey(entry, imageId?)` →
  `'<imageId>|<id>@<v>'` · `thumb(entry)` (cached or null) · `renderThumb(entry)` (render now
  and cache). Thumbnails render through `UI.renderer.renderThumb`, never while the renderer
  is busy, and are dropped when the image changes. Canvases that leave the page are
  forgotten after the current task (`trackedCanvases()` counts the rest).
- `needsMove(toolId)` (a camera log conversion that is not first in Subject) ·
  `moveToStart(toolId)` (`UI.state.moveTool(toolId, 'subject', 0)`) · `cameraHint({ toolId,
  onMoved })` → `{ el, update(), destroy() }` (the `.lut-hint` block with **Move to start of
  Subject**; follows the look by itself).
- `list({ category, query })` (with a query: name matches first, then the rest, each in library
  order) · `categories()` · `matches(entry, query)` (every word in the name, category or
  description) · `rank(entry, query)` (2: also a name match, every word typed starting a word
  of the name; 1: a match elsewhere, and every entry for an empty query; 0: none) ·
  `entryOf(value)` · `stageFor(entry)`.
- Look files: `mapLuts(look, fn)` (a copy with `fn` applied to every `lut`-type param in every
  pass, Top and v1 `tools`) · `portableLook(look, size = 33)` (`ChimeraFX.lutLibrary.portable`)
  · `compactLook(look)` (`ChimeraFX.lutLibrary.compact`). Look menu › Export look writes
  `portableLook(look, 33)`: each built-in LUT carries a baked 33³ copy, so the `.cfxlook`
  renders in builds without it. Import look (open, paste or drop) runs `compactLook` before
  `setLook`, so My Looks, the session, the undo history and the document keep ~50-byte
  references. Use the same pair for any other look file the Studio writes or reads.
- The library's LUTs group is `UI.library` (75-library.js, below).

### `UI.library` (75-library.js)
The Tools tab: every registered tool (`ChimeraFX.listTools()`) grouped by `def.group` in
`GROUP_ORDER` ('Light & Tone', 'Color', 'Film', 'Optics', 'Lens', 'Texture', 'Finishing'), then
any other group; after Film the folded "LUTs" group of built-ins.
- `init(container)` · `render()` · `focusSearch()` (the `'showTools'` event calls it). The search
  matches each tool's name, type, group, description and home stages (every word) and the
  built-in LUTs (`UI.luts.matches`);
  in the field Esc clears, ↓ focuses the first item and Enter activates it. Beside the search
  field a count says "N tools" (" · N LUTs" while searching).
- `addTool(type)` → the new tool or null: to its default stage, or right after the selected tool
  in that tool's stage when `LS.stageAllows` it (a selected Top tool makes clicks add into Top),
  in the active pass; selects it and shows Controls. Items drag as `S.setDrag({ kind: 'new', type,
  stages, name })` plus `application/x-chimerafx-new` / `text/plain` `chimerafx-new:<type>`.
- `lutGroups(query)` → `[{ category, entries }]` (the built-ins that match, by category) ·
  `lutTarget(entry)` → `{ stage: 'subject', index: 0 }` for camera entries, `{ stage: 'post' }`
  otherwise · `addLut(id)` → the new LUT tool holding `ChimeraFX.lutLibrary.ref(id)` (selected,
  Controls shown). A LUT row drags as a new `'lut'` tool with `params: { lut: ref }` (plus
  `application/x-chimerafx-lut` / `text/plain` `chimerafx-lut:<id>`), so a drop puts it where it
  lands.

### `UI.host` (10-host.js)
`kind` ('browser' | 'photoshop' | 'photopea' | 'blender' | 'craft') · `init() -> Promise<{ info, look, settings, image | null }>` where
`image` is `{ width, height, data: Uint8ClampedArray RGBA, full? }` (`full: true`: the full-resolution
source, kept for Apply/export; Photopea) · `apply(look, options)` · `cancel()` ·
`openFile({ accept, binary }) -> Promise<{ name, text | bytes } | null>` ·
`saveFile({ name, text | bytes | blob, mime }) -> Promise<boolean>` · `readFile(file, binary)` (a
dropped `File` → `{ name, text | bytes }`) · `detect()` · `ready()` (the Photoshop handshake has
settled) · `settings` (the host's own settings from init: Photoshop's `strengthMode`, `passLayers`,
`lastLook`…) · `isMock` (the built-in mock plugin answers) · `onStatus(fn)` · `KEYS` (the storage
keys for My Looks, settings and the browser session; frozen, see docs/PHOTOSHOP.md "Frozen
identifiers"). Photoshop mode follows the protocol in docs/PHOTOSHOP.md exactly.

Photoshop's "Passes as separate layers": `passLayers()` → true when Apply makes one layer per pass
(`settings.passLayers`, never in another host or a 32-bit document) · `setPassLayers(on)` changes
it for this window (returns the new state) · `passLayersBlocked()` → '' or why it can't be on here
(`info.bitDepth` 32: "Passes can’t be separate layers in a 32-bit document: …").

Storage (browser and Photopea: the page's localStorage; Photoshop: the plugin's store through the
`storage.get` / `storage.set` RPC):
- `storage.get(key) -> Promise<value | null>`: null for anything missing or unreadable (in the
  browser a value kept only in memory counts); Photoshop rejects when the request fails.
- `storage.read(key) -> Promise<{ state: 'ok' | 'absent' | 'blocked' | 'unreadable', value, raw }>`:
  for data that must never be overwritten by mistake (My Looks). `'blocked'`: the browser refuses
  storage on the page (the localStorage getter or `getItem` throws, as in a third-party frame with
  blocked site data); `'unreadable'`: the stored text isn't JSON (`raw` holds it). Photoshop wraps
  the get RPC (`'ok'` or `'absent'`, `raw` null) and rejects when it fails.
- `storage.set(key, value) -> Promise<boolean>`: true when stored; false when the browser refuses
  storage and the value is only kept in memory until the page closes (in Photoshop mode: when
  the RPC answers false, which only the built-in mock does); rejects with `err.quota = true`
  when storage is full, or when Photoshop could not store it.
- The built-in mock plugin (`?host=photoshop` without a plugin) sends `settings.passLayers: false`
  and answers a separate-layers Apply like the plugin ("Mock host: applied “X” as 2 pass
  layers, the original at 20% above them for the 80% strength and a Top layer. …").
- The built-in mock plugin (`?host=photoshop` without a plugin) keeps its store in localStorage
  under `gfxr.mock.` and answers like the plugin, except that `storage.set` answers false when
  the value only reached memory (a full storage fails the request); RPC answers over 1 M
  characters of JSON come as `cfx:response-chunk` slices, as from the plugin.

Photopea mode (docs/PHOTOPEA.md): `apply()` renders, inserts the layer and resolves `true` when it
is in the document, reporting progress and the final "Added …" text through `onStatus` with
`phase: 'host'`; `cancel()` stops an Apply until its layer is sent; `reload() -> Promise<{ info,
image }>` reads the image again; `photopea.allLayers()` / `photopea.setAllLayers(bool)` ("Use all
visible layers", saved under `chimerafx.photopea`); `photopea.state()`; `photopea.timing` (timeouts);
`png.encode(rgba, w, h)` / `png.decode(bytes)` (straight-alpha PNG codec, no DOM). Storage and files
behave as in the browser. `info` holds `{ host: 'photopea', docName, layerName, width, height, mode:
'layer' | 'composite', clipToSource, noDocument? }`.

Blender mode (`?host=blender&session=<token>`, docs/BLENDER.md): the add-on serves the Studio from
127.0.0.1 and every request is a same-origin `fetch` to `/api/…` with the token in the
`X-ChimeraFX-Session` header. `init()` reads the ChimeraFX node: its look (null for a new node; no
browser session is restored), `settings.lastLook`, and the frame Blender rendered for it as raw
RGBA8 (`image.full` false: Blender renders the full frame itself). `info` holds `{ host: 'blender',
docName (the .blend), layerName ('Scene › ChimeraFX'), width, height (the render's size), reedit,
preview ('preview 50%' when the frame is a preview render), scene, node, tone, frame }`. Storage is
Blender's (`/api/storage`, a folder that survives Blender updates), never localStorage; `read`
answers `'ok'` or `'absent'` like Photoshop. `apply(look, options)` posts the look; Blender stores
it in the node, renders it there with `cfx-render` and answers with a message, which ends the Apply
as a `phase: 'host'` status. `reload()` asks Blender to render the preview again (Re-render) and
reads it like init. `cancel()` does nothing (the window stays open). Errors read as what happened:
no session in the URL, a window replaced by a newer Edit Look…, Blender gone ("Blender is not
reachable…"), no answer in time (`blender.timing`), a frame of the wrong size. `blender.state()`
for tests. In the app, Apply reads **Apply to Blender** and Cancel becomes **Re-render**.

Craft mode (`?host=craft&app=<photocraft|file>&session=<token>`, docs/CRAFT.md): the ChimeraFX
bridge (`craft/bridge.mjs`) serves the Studio with the Blender add-on's protocol, and the host
runs the same code (`isServerHost()`), with messages naming the app (`appName()`: PhotoCraft, or
the file's name in file mode). `init()` reads the active layer (PhotoCraft) or the file; `info`
adds `{ app, appName, bitDepth, clipToSource, reedit }` (file mode: `{ file, format }`); `look` is
the layer's own for a Re-edit, else the last session's (the bridge keeps the Studio's session
key). `apply()` posts the look; the bridge renders it at full size and adds the layer (or writes
the file) and answers with a message, which ends the Apply. `reload()` reads the layer or the file
again. `craft.isFile()` tells file mode; on `pagehide` a beacon to `/api/bye?session=…` lets the
bridge quit. In the app, Apply reads **Apply to PhotoCraft** (file mode: **Apply to File**) and
Cancel becomes **Reload**, as in Photopea.

### `UI.app` (90-app.js)
The application shell: boot (on `DOMContentLoaded`: every module's `init`, then `UI.host.init()`),
the toolbar, side panels and tabs, the scopes dock, the Look menu, the app shortcuts (Cmd/Ctrl+O,
Cmd/Ctrl+S, Shift+Cmd/Ctrl+E), file import and export, drops and paste, busy overlays and session
persistence. What other modules and the tests use:
- Files: `handleFile(file)` (a dropped or pasted file: a `.cfxlooks` pack → `UI.presets.importText`;
  a look file (`.cfxlook`, `.gfxrlook`, `.json`) → `importLookText`; a `.cube` → `addLutFromText`;
  an image → `openImageFile`; anything else toasts what it takes: "“X” is not an image, a look
  (.cfxlook, .json), a look pack (.cfxlooks) or a .cube LUT." Like the drop overlay ("Images ·
  looks (.cfxlook, .json) · look packs (.cfxlooks) · .cube LUTs"), it never lists `.gfxrlook`,
  which still opens) · `importLookText(text, name)` →
  bool (a look is loaded as one undo step, after `UI.luts.compactLook`; a look pack or a plain list
  of looks goes to My Looks; a newer format imports with a warning, or says it can't be read) ·
  `pasteText(text)` → `'lut' | 'pack' | 'look' | null` · `lookAccept()` (what Import look… opens:
  `.cfxlook`, `.gfxrlook`, `.json`, `.cfxlooks`) · `importLook()` · `exportLook()` (the current look
  as `.cfxlook`, through `UI.luts.portableLook(look, 33)`) · `exportCube(size)` (33 or 65; both
  exports refuse an empty look, `UI.presets.refuseEmpty`) ·
  `addLutFromText(text, fileName)` · `openImage()` / `openImageFile(file)` (browser; images over
  40 MP are scaled down) · `exportImage('png' | 'jpeg')` (browser, full resolution) ·
  `loadSample()` · `newLook()` · `renameLook()`. File names come from `UI.dom.slug`.
- Saved looks dropped on the image: `lookDropTarget(event)` → true while a My Looks card is
  dragged over the viewer; `dropLook(event)` → true when it took the drop and loaded the look
  (`UI.presets.load`).
- Host actions: `apply()` (browser: Export PNG; Photoshop: sends `cfx:apply` with the plugin's
  strength mode and `passLayers: UI.host.passLayers()`; Photopea: renders and adds a layer) ·
  `cancel()` (Photoshop) · `reloadFromHost()` (Photopea) · `setPassLayers(on)` (Photoshop: the
  Pass layers toggle; refused with a toast in a 32-bit document; emits `'applyOptions'`).
- Esc in Photoshop: `onEscapeKey(event)` (window keydown, after every other handler) passes an
  Esc nothing in the page used to `onEscape(event)`. With unapplied changes
  (`hasUnappliedChanges()`: the look's `LS.look.fingerprint` differs from the one
  `markCloseBaseline()` stored at init; names don't count) it prevents the key's default,
  which keeps Photoshop's dialog open, and asks "Close without applying?" (Keep editing has
  the focus; Close without applying → `cancel()`). During an Apply it holds the key. Otherwise
  it leaves it, and the dialog closes like Cancel.
- `persistSession()` → Promise<bool>: stores the current look under `UI.host.KEYS.session`
  (browser and Photopea; Photoshop keeps its own), 0.7 s after the last look change. When that
  fails it warns once a session ("Your work in progress can’t be kept for next time: browser
  storage is full." when storage is full).
- Panels: `setTab('tools' | 'controls')` · `toggleScopes(on?)` · `applyScopesSettings()` (also
  gives back `settings.scopesHeight`) · `PANEL_W` (each side panel's `{ prop, key, min, max,
  label }`) · `setPanelWidth('left' | 'right', px | null)` (as a drag ending there would: kept
  in the settings) · `panelWidths()` → `{ left, right, user: { left, right } }` ·
  `showBusy({ title, text, cancellable })` → `{ update(text, progress), onCancel(fn), close() }`.
- `UI.sample` = `{ generate(width, height), name }`: the procedural sample scene (the mock plugin
  sends it too).
