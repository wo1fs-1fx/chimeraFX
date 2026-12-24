# ChimeraFX in Blender

ChimeraFX looks as a node in Blender's compositor. Add **ChimeraFX** where you would add Glare,
click **Edit Look…**, and ChimeraFX Studio opens on the frame Blender just rendered for that
node. **Apply** sends the look back to the node, and every render (F12) shows it.

```
Render Layers ─── ChimeraFX ─── Group Output
                 [Edit Look…]   └─ Viewer
```

Tested with Blender 5.2.2 on an Apple Silicon Mac. The add-on needs Blender 5.2 or newer and macOS 13
or newer on Apple silicon, because it renders with `cfx-render`, built for those (see
[native/README.md](../native/README.md)).

## Install

1. Download `ChimeraFX-Blender-<version>.zip` from the
   [Releases page](https://github.com/wo1fs-1fx/chimeraFX/releases) (Macs with Apple silicon), or
   build the add-on: `npm run native:build` (once, for `cfx-render`), then `npm run blender`.
   This writes `dist/ChimeraFX-Blender-<version>.zip`.
2. In Blender: **Edit › Preferences › Get Extensions › ⌄ (top right) › Install from Disk…** and pick
   the zip, or drop the zip onto a Blender window.

The zip holds the add-on, ChimeraFX Studio, `cfx-render` and the engine. It is built for the
processor of the Mac that built it, and its manifest says so (`macos-arm64` on Apple Silicon).
The add-on's Python code is under the GPL 3.0 or later (`LICENSE` in the zip,
[blender/LICENSE](../blender/LICENSE) here), the rest under the MIT License.

**Developing:** in the add-on's preferences, set **ChimeraFX Project Folder** to this checkout.
The add-on then uses `native/build/cfx-render`, `dist/chimerafx-engine.js` and the Studio in
`dist/builder` (after `npm run build`), so a rebuild is picked up without reinstalling.

## Use

1. Open the **Compositor** with **Use Nodes** on, and add **Add › Filter › ChimeraFX** between your
   image and the Group Output (where Glare or Bloom would go).
2. Click **Edit Look…** on the node. Blender renders the current frame at preview quality
   (half size and the viewport's samples by default), puts your render settings back, and opens
   ChimeraFX Studio on what enters the node. The small picture button next to it opens the Studio
   on the last frame instead, without rendering.
3. Build the look, or load one of your saved looks, and click **Apply to Blender**. The look is
   stored in the node (it is saved with the .blend), and the node shows it on the preview frame.
   The Studio window stays open: tune the look and apply again, or click **Re-render** after
   changing the scene to see the new frame.
4. Render (F12). After the render, the node renders its look on the full-size frame with
   `cfx-render` and the compositor runs again, so the Render window shows the frame with the look.
   Save it from there (Image › Save As).

**Strength** on the node multiplies the look's own Strength; changing it renders the look again
on the last frame (about a tenth of a second at 1080p). The eye button shows the frame without the
look. The **⌄** menu next to the look's name has Load Look… (a `.cfxlook` exported from the Studio,
Photoshop or After Effects), Export Look… and Clear Look.

### Color: the node does the tone mapping

Blender applies its view transform (AgX by default) *after* the compositor. ChimeraFX looks are
built on the tone-mapped picture, which is what you see in Blender and what you take into
Photoshop. So the node tone-maps its input itself (its **Tone** setting: AgX, Filmic, Khronos PBR
Neutral or Standard), and the scene's **View Transform** must be **Standard**, or the picture would
be tone-mapped twice. Edit Look… sets Standard when needed (the node also offers **Use Standard**),
and moves the scene's Exposure into the node, which applies it before its tone mapping. The
scene's AgX looks (Punchy and the others) aren't available inside the node: build that in the
Studio.

Checked in Blender 5.2.2: the node's AgX with the scene on Standard matches Blender's own AgX view
within 0.15 of an 8-bit code value, and a look comes out of the compositor within 0.3 code values of
what `cfx-render` renders.

## How it works

Blender's compositor only runs its own nodes: a Python add-on can't run code on the pixels the way
Glare does. So the ChimeraFX node is a group of Blender's own nodes (a `CompositorNodeCustomGroup`):

```
Group Input ─ Exposure ─ To Display ─┬─ Capture (File Output, EXR)
                                     └─ Switch: Off
Bake (Image) ─ Fit (to render size) ─── Switch: On
Switch ─ To Linear ─ Group Output
```

- **To Display** converts the frame to display values with the node's Tone (Convert Colorspace to
  "AgX Base sRGB" and so on).
- **Capture** writes that frame to an EXR in the cache folder whenever Blender renders.
- After a render, the add-on reads the capture, runs `cfx-render` on it (16-bit, display values,
  the way a 16-bit Photoshop document goes through the plugin), writes the result into **Bake** and
  turns the **Switch** on. Changing the image makes the compositor run again. The image is also
  tagged as changed: Blender's GPU compositor keeps its own copy of an image until then, so until
  0.2.11 every render after a session's first (and every Strength change) showed the first
  render's look in the Render window.
- **To Linear** turns the display values back into scene-linear values, which the scene's Standard
  view transform shows unchanged.

The look is stored in the node as the Studio's look JSON (the `.cfxlook` format). The bake's pixels
are not saved with the .blend: a reopened file shows the frame without the look until the next
render.

### The Studio window

Edit Look… starts a small HTTP server inside Blender, on `127.0.0.1` and a port the system picks,
and opens `http://127.0.0.1:<port>/studio/index.html?host=blender&session=<token>`: as its own
window when Chrome, Edge or Brave is installed (preference **Open Studio In**), else in the default
browser. The Studio's Blender host is in [ui/src/10-host.js](../ui/src/10-host.js) (kind `blender`);
the server is [blender/chimerafx/bridge.py](../blender/chimerafx/bridge.py).

| Request | What it does |
|---|---|
| `GET /api/init` | the node's look, the render size and the frame's description |
| `GET /api/image` | the frame as raw RGBA8 (straight alpha, top row first, at most 1600 px on a side) |
| `GET` / `PUT /api/storage?key=…` | My Looks and the Studio's settings |
| `POST /api/apply` | `{ look, options }`: stores the look in the node and renders it there |
| `POST /api/render` | renders the preview again (Re-render), then answers like `/api/init` |

Every `/api/` request must carry the session token in the `X-ChimeraFX-Session` header. Another web
page can't read the token, and a cross-site request can't send the header without a CORS preflight,
which the server refuses. Requests whose `Host` isn't the server itself are refused too. A newer
Edit Look… on the same node replaces the older window's session; that window then says so.

Blender's data is only touched on its main thread: a request queues the work, a timer runs it, and
the request waits for the answer.

### Where things are kept

| What | Where |
|---|---|
| My Looks and the Studio's settings | `~/Library/Application Support/ChimeraFX/Blender/` (survives Blender updates). The Studio in a browser, in Photopea and in Photoshop keep their own My Looks: move looks between them with **Export all looks… / Import looks…** (a `.cfxlooks` pack) |
| The last look applied in Blender | the same folder (`chimerafx.blender.lastLook.json`): **Load last applied look** in the Studio's Look menu |
| Each node's captured frame and `cfx-render`'s files | `$TMPDIR/ChimeraFX-Blender/<node id>/` |

## Limits

- **Stills only, for now.** Animation renders (Ctrl+F12) and command-line renders (`blender -b`)
  don't get the look: the node renders its look after a render finishes, which an animation or a
  render without a window doesn't wait for. Next step: apply the look to each frame file as Blender
  writes it (a `render_write` handler), which needs ChimeraFX to be the last node before the Group
  Output and an image-sequence output.
- **After changing nodes before ChimeraFX**, render again: the compositor doesn't capture frames
  outside a render, so the node keeps showing the look on the last rendered frame.
- **One ChimeraFX node per picture.** Each node tone-maps its input, so two in a row would tone-map
  twice. Stack looks in the Studio's Passes instead.
- **Muting the node** (M) passes the untone-mapped frame through, which the Standard view shows
  flat. Use the node's eye button to compare with and without the look.
- **macOS only**, like `cfx-render`.
- The node must feed the Group Output or a Viewer: the compositor skips nodes whose result isn't
  used, and then nothing is captured.

## Testing

- `node --test tests/blender-host.test.mjs`: the Studio's Blender host against a fake add-on server
  (init, token, storage, Apply, Re-render, failures).
- `node --test tests/blender-addon.test.mjs`: the add-on inside a real Blender in background mode
  (`blender/tests/test_addon.py`): the node's tone mapping against Blender's AgX view, a look through
  the compositor against `cfx-render`, preview captures, Strength, the server (token, host check,
  storage, Apply), removing a node, a missing engine, saving and reopening. Needs Blender 5.2 or newer
  (`$BLENDER`, or `/Applications/Blender*.app`) and `cfx-render`; skipped without them.
- `node --test tests/blender-build.test.mjs`: `npm run blender`'s folder and zip.
- `blender/tests/ui_smoke.py` checks, in a real Blender window, what background mode can't: the
  Render Result after F12, after a second F12 on a changed scene and after a Strength change, Edit
  Look…'s preview render and the Studio in a browser (instructions at the top of the file). Run it
  with `--device GPU` and `--device CPU`: the GPU compositor is the one that kept old bakes.
