# ChimeraFX in Photopea — plugin setup and host protocol

[Photopea](https://www.photopea.com) is a free, browser-based editor modelled on
Photoshop. ChimeraFX Studio runs inside it as a **Photopea plugin**: Photopea shows the
Studio in a panel next to the document, the Studio reads the image, and **Apply to
Photopea** renders the look at full resolution and adds it to the document as a new
layer named **ChimeraFX · <look>**, with the look's strength as the layer opacity (a look
with tools in Top below 100% strength is applied with its strength baked in, at 100% layer
opacity, see below). Every tool works, since the whole engine runs in the panel. For the
other apps ChimeraFX works with, see [HOSTS.md](HOSTS.md).

This is the same Studio as the standalone app and the Photoshop plugin. Only the host
bridge differs: `UI.host.kind === 'photopea'` in `ui/src/10-host.js`.

## Set it up

### 1. Host the Studio on HTTPS

Photopea shows a plugin as an iframe of a web page, so the Studio has to be online.
Any static HTTPS hosting works; GitHub Pages is free:

```bash
npm run photopea -- https://<you>.github.io/<repo>/
```

This builds the Studio and writes `dist/web/`:

| File | What |
|---|---|
| `index.html`, `chimerafx-engine.js`, `chimerafx-ui.js`, `styles.css` | the Studio |
| `fonts/` | the Archivo font (`archivo-var.woff`, which `styles.css` loads) and its license, `OFL.txt` |
| `sample/` | the photo the Studio opens on in a browser, and `sample.json`, its credit |
| `icon.png` | the plugin icon (a dark glyph; Photopea recolours it for its theme) |
| `chimerafx.json` | the plugin descriptor, with your address in it |
| `photopea.html` | a page with the ready "Open Photopea with ChimeraFX" link |
| `LICENSE`, `THIRD_PARTY_NOTICES.md` | ChimeraFX's license, and the notices for what others made |
| `.nojekyll` | makes GitHub Pages serve the files unchanged |

Publish the folder, for example as its own repository. On GitHub, create an empty public
repository named `<repo>` (no README, license or .gitignore), then:

```bash
cd dist/web
git init && git add . && git commit -m "ChimeraFX for Photopea"
git branch -M main
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```

Then on GitHub: **Settings › Pages › Build and deployment › Deploy from a branch ›
main / (root)**. After a minute the Studio is at `https://<you>.github.io/<repo>/`.

**Updating.** Run `npm run photopea` again with the same address (and the same `--out`, if
you used one), then commit and push from that folder:

```bash
npm run photopea -- https://<you>.github.io/<repo>/
cd dist/web
git add -A && git commit -m "Update ChimeraFX" && git push
```

A re-run replaces only the files in the table above, so the folder's `.git` is kept, and so
is anything else you added there (a `CNAME`, a README). The address doesn't change, so the
bookmark, the descriptor and a gallery entry stay as they are. GitHub Pages lets browsers
keep its files for 10 minutes (`Cache-Control: max-age=600`), so an open Photopea may run
the previous version until then: reload Photopea after that.

`npm run photopea` options: `--out <dir>` (default `dist/web`; a new or empty folder, or one an
earlier run wrote: a folder that holds other files and no `photopea.html` is refused, and
nothing in it is touched), `--name <name>`, `--size <w>x<h>` (panel size, default 1080x760),
`--no-build`. Without an address it still writes the folder; `photopea.html` then works the
address out from where it is served.

**The published copy.** This project's Studio is hosted at
<https://wo1fs-1fx.github.io/chimeraFX/> from the `gh-pages` branch of this project's public
repository, `wo1fs-1fx/chimeraFX` (GitHub Pages, branch `gh-pages`, root; the source is on
`main`). `dist/web` is a clone of the repository with `gh-pages` checked out; its commits use
the account's GitHub noreply address. The bookmark page is
<https://wo1fs-1fx.github.io/chimeraFX/photopea.html>. To update it:
`npm run photopea -- https://wo1fs-1fx.github.io/chimeraFX/`, then commit and push from
`dist/web` as above. The repository was called `chimerafx` until 2026-12-05, and a GitHub
Pages address follows the repository's name, letter case included: the old address,
`https://wo1fs-1fx.github.io/chimerafx/`, stopped working with the rename, so a Photopea set
up from it needs ChimeraFX added again from the new bookmark page.

### 2. Add ChimeraFX to Photopea

Any of these works; none needs a Photopea account except the gallery.

1. **Bookmark link.** Open `https://<you>.github.io/<repo>/photopea.html` and bookmark
   **Open Photopea with ChimeraFX**, or use the link `npm run photopea` prints. It is
   `https://www.photopea.com#` followed by the URL-encoded environment config:

   ```json
   {"environment":{"plugins":[{"name":"ChimeraFX","url":"https://<you>.github.io/<repo>/index.html?host=photopea","icon":"===https://<you>.github.io/<repo>/icon.png","w":1080,"h":760}]}}
   ```

   Photopea opens with a ChimeraFX button in the plugin bar on the right. The config
   applies to that page load, so open Photopea through the bookmark.
2. **Drop the descriptor.** Drag `chimerafx.json` onto Photopea (or open it with File ›
   Open). The template is [`photopea/chimerafx.json`](../photopea/chimerafx.json).
3. **Plugin gallery.** In Photopea: Window › Plugins › **Add Plugin**, then choose
   `chimerafx.json` (needs a Photopea login). Once published, users install it from the
   gallery like any other plugin, and updates to the hosted files need no resubmission.

### Panel size

The descriptor sets `w`/`h` (1080 × 760). Photopea's docs advise leaving the size out,
but its default panel is about 415 × 640 px, too small for the Studio. Where the panel goes
(measured in Photopea, 2026-12-04): Photopea opens it to the **left of its plugin bar**,
right edge 7 px from the bar, top 104 px from the top of the window, and caps its size to
the window (width − 40, height − 50) but does **not keep it inside the window**. The panel
can't be dragged (its tab doesn't move it). With Photopea's ad column the plugin bar sits
about 627 px from the window's right edge, so a panel `w` wide shows completely only in a
window at least `w` + 634 px wide and `h` + 104 px tall: 1080 × 760 needs 1714 × 864 (a
full-width window on a 1728-px-wide screen); the earlier 1240 × 800 needed 1874 × 904 and
lost 146 px on the left at 1728 and 434 px at 1440. Without ads (Photopea Premium) there is
about 320 px more room.

In a smaller window the Studio **lays itself out in the part that shows**
(`ppWatchVisible` in `ui/src/10-host.js`): two invisible 1-px probes along the panel's top
and right edges, watched by an `IntersectionObserver` (which measures a cross-origin frame
against the top-level window), report how much is outside the window on the left and at the
bottom, and the Studio pads itself (and centres its dialogs, the Apply progress and the
toasts) into the rest, down to 860 × 600 (`UI.host.photopea.FIT_MIN`). Below that the rest
stays hidden on the left and at the bottom. On a large screen a bigger panel suits the
Studio better: set the size on `photopea.html`, or with `--size`.

### Local development

Photopea runs on HTTPS, so a plugin served from `http://127.0.0.1` only loads where the
browser allows it: Chrome 142 and later asks for local-network access, Safari blocks it,
and a browser built into a desktop app may refuse it (`net::ERR_BLOCKED_BY_CLIENT`). Use the
harness instead:

```bash
npm run serve
```

Open `http://127.0.0.1:4317/photopea/harness.html?studio=1`. The harness frames
www.photopea.com in its documented Live Messaging mode (the harness is the "outer
environment") and frames the Studio (`ui/index.html?host=photopea`) next to it. It relays
every message between the two exactly as Photopea relays a plugin's, so the Studio's real
code talks to the real Photopea. Options: `studioUrl=` (another Studio address, such as
`../dist/web/index.html?host=photopea`), `studioWidth=1250px`, `layout=rows`, `log=0`.
In the console, `PPH.run(script)` runs a script and collects its replies, `PPH.post(buffer)`
sends a file, and `PPH.testPng(w, h)` makes a test image.

## Using it

1. Open an image in Photopea and select the layer to grade.
2. Click **ChimeraFX** in the plugin bar. The Studio reads the image:
   - **the active layer alone**, when it is a pixel layer or a smart object with pixels.
     It is read framed to the canvas (transparent around it), at 100% opacity in Normal
     mode, through a temporary document that is closed again right away. Your document
     and its history stay as they were.
   - **everything visible**, when a group, text, adjustment or empty layer is active, or
     when **Use all visible layers** is ticked in the Look menu (remembered).
3. Build a look, then click **Apply to Photopea**. ChimeraFX renders the look on the
   full-resolution image, adds it to the document it came from as a new layer
   **ChimeraFX · <look>** and selects it:
   - from a layer: directly above it and **clipped** to it (a clipping mask), opaque
     wherever the layer has pixels, so the layer's own soft edges, opacity, blend mode
     and mask apply once. (A layer flagged as the Background is not clipped.)
   - from everything visible: at the very top of the document, not clipped.
   - **Strength becomes the layer opacity** (50% strength → 50% opacity), so you can
     still dial it in afterwards. A look with tools in Top and a strength below 100% is
     applied with its strength baked in, at 100% layer opacity, because the layer opacity
     would fade Top too (as in Photoshop). The Studio's "Baked" tag beside Strength says so
     before you apply, and the message after it adds "Its strength (N%) is baked into the
     pixels because tools in Top sit above it."
4. **Apply again for more passes.** The Studio stays open and keeps the image it read,
   so every pass is computed from the same original and stacks on top of the previous
   one (from a layer: above the last ChimeraFX layer made from it, in the same clipping
   group). Five looks at 50% each, as in a classic multi-pass workflow, are five clicks,
   or stack the passes inside one look with the Passes panel and apply once (one layer,
   which you can also save in My Looks as one look).
5. Switched documents or layers, or edited the pixels? Click **Reload** (where Photoshop
   shows Cancel: a plugin cannot close its own panel). Apply always goes to the document
   the image came from, even when another one is active; if that document was closed,
   renamed or resized, Apply says so and asks for a Reload.

Cancel in the progress window stops an Apply until its layer has been sent to
Photopea. To undo an applied layer, use Photopea's Undo or delete the layer.

My Looks, the Studio settings and the last session look are kept in the browser storage
of the plugin page, under the same keys as the standalone app (`UI.host.KEYS`, frozen).
Browsers keep that storage per site in which the page is embedded, so the looks saved in
Photopea are separate from those of the standalone Studio: move them with My Looks › … ›
**Export all looks…** on one side and **Import looks…** on the other (one `.cfxlooks`
pack, folders included). Look import/export and `.cube` export work as in the browser.

Some browsers refuse that storage to the plugin page altogether: Chrome does in private
(Incognito) windows and whenever third-party cookies and site data are blocked, and every
browser does when all cookies are blocked. My Looks then works for the session only: a
notice in the panel says so, saving says “Saved … for this session”, and the looks last
until the panel or the tab closes. Nothing is written in that mode, so looks stored earlier
are never replaced. Keep them with My Looks › … › Export all looks…, or allow site data for
the plugin's site.

## How it works

```
┌───────────── photopea.com ─────────────┐        ┌──── plugin iframe (the Studio) ────┐
│ runs each script string it receives,   │ ◀────── │ UI.host (kind 'photopea'):         │
│ then posts 'done'; app.echoToOE(s) and │ scripts │  one request at a time, every      │
│ doc.saveToOE('png') post strings and   │         │  reply tagged with a nonce         │
│ files: to its parent and to EVERY      │ ──────▶ │ init:  info → read (PNG) → decode  │
│ plugin iframe                          │ replies │ apply: render → PNG → app.open →   │
└────────────────────────────────────────┘         │        wait → name/opacity/clip    │
                                                    └────────────────────────────────────┘
```

**Init** (and **Reload**): an info script reports the documents and the active one (name,
size, source, layer count, highest layer id, the active layer's kind and bounds). A read
script exports what Apply will work on with `saveToOE("png")`; the Studio decodes the PNG
itself (straight alpha stays exact; a canvas would premultiply it) and keeps the
full-resolution RGBA as its source image (`image.full`), from which it builds the preview
proxies. `init()` resolves `{ info, look, settings, image }` like the other hosts; `look`
is the last session look and `settings` the Studio settings, as in the browser.

**Apply**: `UI.renderer.exportFull` renders the look at full resolution on the page (the
browser export path), at strength 1 when strength goes to the opacity. When the layer
will be clipped, every pixel with alpha > 0 is made opaque (the clip supplies the edge).
The Studio encodes a PNG (8-bit RGB, or RGBA with any transparency), and one script places
it with `app.open("data:image/png;base64,…", null, true)` above the anchor layer. Photopea
loads it asynchronously as a smart object, so the Studio checks every 200 ms for a layer
with an id above the highest one seen before. A last script rasterizes it, moves it to the
top for everything visible, names it, sets its opacity and clips it.

Progress is reported through `UI.host.onStatus` (`phase: 'host'`), ending with
`{ busy: false, text: 'Added “ChimeraFX · <look>” to Photopea at 50% opacity.' }`, which the
Studio shows as a toast.

## Message protocol

### Photopea's rules

Verified on 2026-12-04 against Photopea's docs (`/api/plugins`, `/api/live`,
`/api/environment`, `/learn/scripts`), its code (bundle `pp1796310559.js`, built
2026-12-03) and the live app:

- A plugin is a page in an iframe that Photopea creates with only a `src`. The plugin
  talks with `window.parent.postMessage(data, '*')`.
- A **string** is run as a script, then Photopea posts `'done'`. Strings starting with
  `{` (and a few internal prefixes) and **any object**, typed arrays included, are
  ignored. An **ArrayBuffer** is opened as a new document.
- `app.echoToOE(string)` posts the string; `document.saveToOE('png')` posts the file as an
  ArrayBuffer. Every reply, `'done'` included, goes to Photopea's parent window **and to
  every plugin iframe**, in order, so other plugins see ours and we see theirs.
- `'done'` comes when the script has been run. It does not wait for asynchronous work such
  as `app.open` loading a file.
- A script that hits a native error (reading a property of nothing, say) stops there.
  Nothing after it is posted, not even `'done'`, and its own `try`/`catch` does not see the
  error (that catches only errors Photopea's API raises itself). Photopea keeps working.
- Photopea sends no `'done'` when a plugin opens, so the plugin speaks first.

### ChimeraFX's requests

- Requests are queued and **run one at a time**: the next is sent only when the current
  one has ended.
- Each request has a nonce `<session><n>`; its script is wrapped as

  ```
  app.echoToOE("cfx:<nonce>:b");try{<body>}catch(cE){app.echoToOE("cfx:<nonce>:e:"+…);}app.echoToOE("cfx:<nonce>:z");
  ```

  and the body reports data with `app.echoToOE("cfx:<nonce>:d:"+JSON.stringify(…))` and
  known failures with `cfx:<nonce>:e:<code>` (`docgone`, `layergone`, `placedgone`).
- Files that arrive between `b` and `z` belong to the request: Photopea runs a script in
  one go, so nothing else can come in between.
- Right behind the script goes a **sentinel**, `app.echoToOE("cfx:<nonce>:s");`. Photopea
  runs scripts in order, so when the sentinel arrives before `z` the script died on a native
  error, and the request fails at once instead of waiting for a timeout.
- Only messages from `window.parent` count. `'done'`, untagged strings, other nonces and
  files outside a request are ignored.
- Every value put into a script is a JSON string literal with all non-ASCII characters
  as `\uXXXX` escapes, or a number. A layer name can't break out of its quotes, and every
  script is one line of ASCII. The data URL is checked to be base64 only.
- Timeouts (`UI.host.photopea.timing`): Photopea must start a script within 20 s (60 s
  for the read and place scripts) and finish it within 300 s, and a placed image must
  appear within 120 s. The first request (info) is tried up to five times, waiting 2.5,
  4, 6, 8 and 12 s, in case a framing page is still starting Photopea.

### Scripts

| Step | Script (in `PPS`, `ui/src/10-host.js`) |
|---|---|
| info | number of documents; for the active one: name, size, resolution, `source`, index, layer count, highest layer id, active layer (name, id, kind, type, background flag, visibility, clipping, bounds) |
| read, everything visible | find the document, make it active, `saveToOE("png")` |
| read, one layer | find the document and the layer (by id); `app.documents.add(w, h, res, "ChimeraFX")` (transparent); `layer.duplicate(temp)`; in the copy: visible, 100% opacity and fill, Normal, not clipped; `saveToOE("png")`; close the temporary document; make the source active again |
| place | find the document, select the anchor (the source layer, the last ChimeraFX layer made from it, or the top layer), note the highest layer id, `app.open(dataURL, null, true)` |
| landed | the highest layer id above the noted one (0 while loading) |
| finish | select the new layer; rasterize it; for everything visible, `move(doc.layers[0], ElementPlacement.PLACEBEFORE)`; set the name, the opacity and, from a layer, `grouped = true` |

Documents are found by name, size and `source`; with several matches, the one at the
index noted at init wins. Layers are found by id.

### Script rules

Photopea runs scripts in its own interpreter of a JavaScript subset (an AST walker over
acorn). What the scripts avoid, and why (all verified in its code):

- `throw` and `switch` are silently skipped; `new` works only for `Array` and Photopea's
  own classes; functions have scope quirks: the scripts are straight-line code.
- `||` does not short-circuit (`&&` does): the scripts use `&&` and `if`.
- Every access to a document or layer returns a new wrapper object, so objects are never
  compared; ids are.
- Assigning to a variable that holds `null` writes a global instead (reading it back still
  works); variables start at `0`.
- `a.b++` treats `b` as a variable, and `a[i] = v` assigns `a["i"]`: members are assigned by
  name (`q.count=q.count+1`).
- Property setters act on the **active document**: the scripts make the right document
  active first.
- `document`, `parent`, `top`, `eval`, `postMessage`, `setTimeout`, `setInterval` and `fetch`
  are blocked; `JSON`, `Math` and `String` work.
- Lines starting with `#` are dropped (every script is one line).
- Names start with `c` so they never clash with Photopea's globals (`app`, `documents`,
  `activeDocument`, the enum objects such as `ElementPlacement`, …).

The test's fake Photopea rejects scripts that break these rules.

## Verified against the live app

On 2026-12-04, with Photopea's build of 2026-12-03, through `photopea/harness.html`
(Live Messaging; the Studio's own code relayed to the real Photopea):

| Check | Result |
|---|---|
| Handshake without a document | `{"docs":0}` in about 0.25 s; the Studio shows the sample and asks to open an image |
| Read, one-layer document (1200 × 800) | RGBA identical to the image Photopea was given (max difference 0) |
| Read, a soft-edged cut-out layer through a temporary document | identical, straight alpha included (52,704 semi-transparent pixels); document count and history unchanged afterwards |
| Read, everything visible | identical to Photopea's own composite export |
| Apply from a layer, 3 tools at 50% | layer "ChimeraFX · Teal "Night" \ test" directly above the source, clipped, rasterized, opacity 50.2% (Photopea stores 128/255), selected; its pixels identical to the Studio's full-resolution render; about 0.6 s in all |
| Two more passes | stacked upwards (30% above 50%), both clipped; pixels identical to the render with coverage |
| Everything visible with a group on top | the new layer lands at the top level above the group, not clipped, at 75% |
| Apply after switching to another document | went to the document it read; the other one untouched |
| Apply after closing the document | "“file” is no longer open in Photopea, or it was renamed or resized. Click Reload…" |
| Name with quotes, backslash, newline, U+2028 and `");app.echoToOE("PWNED` | stored exactly; nothing ran |
| 12 MP noisy image | 31.6 MB data-URL script run in 0.14 s, layer placed after 0.8 s; `saveToOE("png")` 1.9 s |
| Plugin route (`environment.plugins`) | Photopea shows the ChimeraFX button and opens the panel; `w`/`h` are honoured. Loading `http://127.0.0.1` in it was refused by the browser pane the test ran in (`net::ERR_BLOCKED_BY_CLIENT`); the hosted Studio was run in the real panel later (next section) |

### In Photopea's own plugin panel

On 2026-12-04, with the Studio hosted at `https://wo1fs-1fx.github.io/chimerafx/` (the address before the rename) and
Photopea opened through the bookmark link (Chromium, a desktop app's built-in browser pane; the test
image was a generated 800 × 512 sunset with colour patches and a grey ramp, opened with the
link's `files` and resized by its `script`):

| Check | Result |
|---|---|
| The link | Photopea opens with a **ChimeraFX** button in its plugin bar (tooltip "ChimeraFX", the icon recoloured); the panel is an iframe of `index.html?host=photopea`, framing allowed (Pages sends no `X-Frame-Options`) |
| Init | the info script 66 ms after the panel opened, the read 0.2 s later; the Studio showed the document |
| Apply from the single layer, Warm / Cool +60 at Strength 50% | a new layer **ChimeraFX · Untitled Look** directly above Background, clipped (indented in the Layers panel, "Enable Clipping Mask" in the history), selected, **opacity 50%**; the history reads Placing Smart Object, Free Transform, Rasterize, Name Change, Layer Opacity Change, Enable Clipping Mask |
| Apply again | a second clipped layer on top of the first, at 50% |
| Panel placement (1240 × 800 then) | left of the plugin bar, not kept on screen: 594 px hidden at 1024 × 768 (and 54 px at the bottom), 434 px at 1440, 146 px at 1728, none at 1920. Dragging the panel's tab doesn't move it. Fixed with the 1080 × 760 default and the Studio's fit (see Panel size) |
| The fix, published | in the same 1024 × 768 window the Studio padded itself 54 px up, so its chain footer shows in full (the left part stays hidden: 390 px show, less than the 860 px minimum). Apply with Exposure +1 at Strength 50%: **ChimeraFX · Untitled Look**, clipped, 50%, the same six history steps. The fit's measurement in Chromium, with the Studio framed 200 px past the left edge and 60 px past the bottom: exactly 200 and 60 px, the app laid out in the 880 × 700 px that showed |

In that browser pane the plugin frame stayed blank, and the Studio sent nothing,
until the plugin's own site had been opened once in a tab of its own; after that the panel
loaded at once. That is a restriction of the pane, not of Photopea.

Also seen live: an image sent as an ArrayBuffer opens as a document named "file" whose
"Background" layer is not flagged as a background layer; `saveToOE("png")` writes 8-bit RGB
for opaque images and a palette PNG (with `tRNS`) when there are 256 colours or fewer;
with a group active, a placed image goes inside the group.

`tests/photopea-host.test.mjs` covers the same sequence headlessly against a fake Photopea
(`tests/_photopea-fake.mjs`) that runs the Studio's scripts as JavaScript on a small
document model: detection, init, apply (exact pixels, names, opacity, clipping, stacking,
bake mode, a look with Top tools below 100% baking its strength, built-in LUTs as references
and baked copies), everything visible, one request at a time with concurrent callers, other
plugins' traffic and forged messages, quoting, failures (not framed, no document, a silent
parent, a script that dies, a closed document, cancel), the PNG codec (every colour type,
bit depth and row filter), the panel fit (a stand-in IntersectionObserver reports hidden
edges; padding, the 860 × 600 minimum, a resized frame, a panel out of view, nothing outside
Photopea) and `scripts/photopea.mjs` (the 1080 × 760 default). `tests/host-builds.test.mjs` checks
that a re-run keeps the folder's other files (`.git`, `CNAME`) and that `--out` refuses
someone else's folder.

## Limits

- **8-bit sRGB round trip.** Pixels travel as 8-bit PNG, treated as sRGB. 16-bit
  documents come back as 8-bit layers.
- **Up to 40 megapixels.** Larger documents are refused with a message (the page holds the
  image, the float render and the PNG at once).
- **Several history steps per Apply** (Placing Smart Object, Free Transform, Rasterize,
  Name Change, Layer Opacity Change, Enable Clipping Mask): Photopea's scripts can't group
  them into one.
- **Not a live filter, no Re-edit.** The look is baked into its layer. Save looks you may
  want again in My Looks.
- **Separate storage.** Looks saved in Photopea are kept apart from the standalone app's
  (see above); clearing site data removes them, and in a private window or with blocked
  third-party data they last only until the panel closes (export them).
- **Panel size.** The Studio needs a large panel. Photopea doesn't keep the panel inside its
  window; in a window smaller than about 1714 × 864 px the Studio fits itself into the part
  that shows, down to 860 × 600 (see Panel size). Below about 970 px wide its toolbar's
  right group (Scopes, Reload, Apply) overlaps the zoom buttons; Fit and 100% are also on
  the keys F and 1.
- **Browsers.** Chrome, Edge and Firefox. Photopea's plugin iframe gets no clipboard or
  fullscreen permission. Safari may evict the plugin's storage after a week without visits.
- The Studio needs `CompressionStream` (all current browsers). Without it, PNG coding falls
  back to a canvas, which rounds the colour of semi-transparent pixels.

## Files

| Path | What |
|---|---|
| `ui/src/10-host.js` | `UI.host` kind `'photopea'`: detection, PNG codec, transport, scripts, init/reload/apply/cancel, the panel fit |
| `ui/src/90-app.js` | Photopea wiring: Apply / Reload buttons, Look menu items, keeps the full-resolution image |
| `scripts/photopea.mjs` | `npm run photopea`: the hostable `dist/web/` folder and the links |
| `photopea/chimerafx.json` | plugin descriptor template |
| `photopea/bookmark.html` | the bookmark builder (deployed as `photopea.html`) |
| `photopea/harness.html` | development harness: real Photopea + the Studio, relayed |
| `photopea/README.md` | short setup guide |
| `tests/photopea-host.test.mjs`, `tests/_photopea-fake.mjs` | headless tests and the fake Photopea |
| `tests/host-builds.test.mjs` | what `npm run photopea` (and `npm run effectcraft`) may replace in the output folder |
