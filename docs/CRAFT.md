# ChimeraFX in ArtCraft's Craft apps

[ArtCraft](https://github.com/storytold) makes a suite of about twenty open-source "Craft" apps:
a photo editor, a raw developer, a video editor, a motion-graphics app, design and office apps.
This page says which of them ChimeraFX works with, how, and why the others don't fit. For the
other apps ChimeraFX works with (Photoshop, Photopea, Blender, After Effects…), see
[HOSTS.md](HOSTS.md).

Checked against each app's `main` branch on 2026-12-05, and **run in the released apps the same
day** (macOS 26, Apple Silicon): PhotoCraft 0.23.1, LightCraft 0.22.0 and EffectCraft 0.26.0
([Tested](#tested-in-the-apps)). The other apps' routes follow their sources and haven't been run
in them.

## At a glance

| App | What it is | ChimeraFX | How |
|---|---|---|---|
| **PhotoCraft** | Photo editor (Photoshop-like) | **Full looks**, as a layer; checked in PhotoCraft 0.23.1 | `chimerafx-craft photocraft` or ChimeraFX Studio.app: the Studio opens on the active layer; Apply adds "ChimeraFX · <look>" clipped to it, Strength as its opacity, one undo step, Re-edit later ([below](#photocraft)). Colour only: a Color Lookup layer with an exported `.cube` |
| **LightCraft** | Raw photo developer (Lightroom-like) | **Full looks**, on an edit copy; checked in LightCraft 0.22.0 | Photo › Edit In › Edit in Other Editor, with ChimeraFX Studio.app as the other editor: a 16-bit TIFF round trip ([below](#lightcraft-edit-in-other-editor)). Colour only: `.cube` files imported as LUT profiles |
| **EffectCraft** | Motion graphics (After Effects-like) | Full looks and single tools as effects; checked in EffectCraft 0.26.0 | The ChimeraFX effect helper, 39 effects ([EFFECTCRAFT.md](EFFECTCRAFT.md)). Its protocol is unchanged on `main` |
| **VectorCraft** | Vector art (Illustrator-like) | Full looks on linked images (new) | Edit Original on a linked raster image, with ChimeraFX Studio.app as the raster editor; the link updates by itself ([below](#linked-images-vectorcraft-figcraft-designcraft-texturecraft)) |
| **FigCraft** | Interface design (Figma-like) | Full looks on linked images (new) | An image linked to a file (FigCraft's Edit in PhotoCraft links it): grade it with ChimeraFX in PhotoCraft, or open the file with ChimeraFX Studio.app |
| **DesignCraft** | Page layout (InDesign-like) | Full looks on linked graphics (new) | Open the linked file with ChimeraFX Studio.app, then update the link |
| **FilmCraft** | Video editor (Premiere-like) | Colour tools only | An exported `.cube` in Lumetri Color › Creative › Look, Intensity as the Strength ([below](#colour-only-cube-luts)) |
| **TextureCraft** | 3D texture painting | Linked image resources (weak fit) | Edit the resource's source file with ChimeraFX Studio.app, then update the resource |
| AniCraft, DeckCraft, MaterialCraft, ArtCraft Studio | 2D animation, slides, materials, AI studio | No practical route today | [Why](#apps-without-a-route) |
| WordCraft, GridCraft, PdfCraft, CADCraft, SolidCraft, StencilCraft, SoundCraft, LoopCraft, MailCraft | Office, CAD, audio, mail | No fit | They don't grade raster images |

"Full looks" means every tool (grain, glow, halation, lens tools…), passes, Top and Strength, at
the image's full resolution. "Colour tools only" means what a `.cube` LUT can hold
([HOSTS.md](HOSTS.md#exporting-a-look-as-a-lut-after-effects-final-cut-pro-photocraft)).

**Why a bridge.** No Craft app can show a web page inside itself (the suite allows no webviews),
and their plug-in systems run small sandboxed WebAssembly modules without text parameters or a
user interface (PhotoCraft, FigCraft, AniCraft, VectorCraft, EffectCraft's Plug-in Library).
ChimeraFX Studio therefore runs next to the app, in a browser window served by a small local
program, the **bridge** (`craft/`), which reads the image from the app, renders the look at full
size with the ChimeraFX engine and gives the result back: over the app's control channel
(PhotoCraft), or through the image file the app hands to an external editor (LightCraft,
VectorCraft, linked images).

## Install

Needs Node.js 20 or newer; ChimeraFX Studio.app is built for macOS 11 or newer, on Apple silicon
and Intel, as ArtCraft's apps are. On macOS 11 to 13.4, install Node.js 22 (nodejs.org's earlier
releases): Node.js 24 and newer need macOS 13.5. Download `ChimeraFX-Craft-<version>-macOS.zip` from the
[Releases page](https://github.com/wo1fs-1fx/chimeraFX/releases) and unzip it (it holds the
folder this build makes), or build it:

```bash
npm run craft
```

Building the app needs Apple's Command Line Tools (`xcode-select --install`; Xcode isn't
needed): without them `npm run craft` says so and leaves the app out, and the command works as
before. This builds `dist/craft/`:

| | |
|---|---|
| `chimerafx-craft` | the command: `chimerafx-craft photocraft`, `chimerafx-craft edit <image>` |
| `ChimeraFX Studio.app` | macOS 11 or newer: the same as an app. Copy it to Applications. Open image files with it (or drop them on it), set it as an app's external editor, or double-click it to open the Studio on PhotoCraft's active layer |
| `craft/`, `studio/` | the bridge with the engine, and ChimeraFX Studio |
| `LICENSE`, `THIRD_PARTY_NOTICES.md` | ChimeraFX's license, and the notices for what others made |

The command and the app call Node by the absolute path found at build time (apps opened from the
Finder don't see your shell's PATH). When that Node is gone, as on another Mac, they look in
`/opt/homebrew/bin`, `/usr/local/bin` and `/usr/bin`; the app then asks a login shell. The app
takes only a Node that runs on the Mac and is 20 or newer, and says so in a dialog when it finds
none. The app is ad-hoc signed, not by a known developer: on a Mac that downloaded it (a release),
macOS blocks it the first time, until you allow it in **System Settings › Privacy & Security ›
Open Anyway** (macOS 11 and 12: **System Preferences › Security & Privacy › General**). Its log is `~/Library/Logs/ChimeraFX/Craft.log`. The first time it edits a photo in your
Desktop, Documents or Downloads folder, or on an external or network drive, macOS asks whether
**ChimeraFX Studio** may access files there: allow it, or it can't read the photo. A new version
asks again: macOS can't tell that an app signed ad hoc is the same app.

The Studio opens as its own window in Chrome, Edge, Brave or Chromium when one is installed, else
in the default browser. My Looks and the Studio's settings for the Craft apps are kept in
`~/Library/Application Support/ChimeraFX/Craft` (Windows: `%APPDATA%\ChimeraFX\Craft`, Linux:
`~/.config/chimerafx/craft`); move looks between hosts with My Looks › … › Export all looks… and
Import looks…. The bridge quits a little after its Studio window closes: right away when the
window says so, else 5 minutes after the window's pings (one a minute) stop.

## PhotoCraft

### Setup

ChimeraFX talks to PhotoCraft through PhotoCraft's own channel for outside programs, which
PhotoCraft opens only when asked to. How depends on the version:

- **PhotoCraft 0.23.1** (the stable release in December 2026) has no setting for it: it lets a
  program connect only when it was started with a control port. So **let ChimeraFX start it**:
  with PhotoCraft closed, run ChimeraFX (`chimerafx-craft photocraft`, or ChimeraFX Studio.app ›
  PhotoCraft Layer). ChimeraFX finds PhotoCraft in Applications, starts it with a control port, a
  token file only your account can read and an exchange folder of its own
  (`~/Library/Application Support/ChimeraFX/Craft/PhotoCraft`), and remembers them, so running
  ChimeraFX again while that PhotoCraft is open connects at once. Open your image there and click
  **Reload** in the Studio. If you started PhotoCraft yourself, ChimeraFX says so: quit it and run
  ChimeraFX again.
- **Newer PhotoCraft builds** (nightlies from late November 2026 on) can let outside programs into
  the window you opened yourself: in PhotoCraft, **Edit › Preferences › AI Integrations…**, allow
  agents to connect, or in ArtCraft Launcher, **Settings › AI agents › Let AI agents use Craft
  apps**. PhotoCraft then publishes where it listens (`agent-connection.json` in its settings
  folder); ChimeraFX finds it there and uses PhotoCraft's agent folder
  (Documents/ArtCraft/Agents/PhotoCraft unless you chose other folders) for the images.

Either way ChimeraFX proves it holds PhotoCraft's token without ever sending it (PhotoCraft's
challenge handshake), and deletes its image files right after use.

Started from a script with `--control <port> --control-token-file <file>` and the automation
folders instead: run `chimerafx-craft photocraft --port <port> --token-file <file> --folder <the
folder given to --automation-read-root and --automation-write-root>`.

### Use

1. Open an RGB image (8 or 16 bits per channel) and select a layer.
2. Run `chimerafx-craft photocraft`, or double-click ChimeraFX Studio.app and choose **PhotoCraft
   Layer**. ChimeraFX Studio opens on the layer.
3. Build a look (or load one of My Looks) and click **Apply to PhotoCraft**.

Apply renders the look at full resolution and adds it as a new layer **ChimeraFX · <look>**:

- **directly above your layer, clipped to it**, like the Photoshop plugin's layer: your layer's
  soft edges, opacity, blend mode and mask apply once, through the clip. The bottom layer that
  covers the whole canvas (the Background) isn't clipped: clipping changes nothing there.
- **Strength is the layer's opacity**, so you can still dial it in. A look with tools in Top and a
  strength below 100% has its strength in the pixels and the layer at 100%, as in Photoshop.
- **One step in PhotoCraft's History** (shown as "Duplicate Layer"): Undo removes it.
- **Framed to the canvas**, like a filter: a vignette or a letterbox sits where it would on the
  whole picture.

The Studio stays open: tune the look and click Apply again to add another pass above the first
(like Photopea). **Reload** reads the active layer again, after you switch documents or layers.

**Re-edit.** The look is stored in the ChimeraFX layer itself (its layer metadata, which PSD,
layered TIFF and `.pcraft` files keep). Select a ChimeraFX layer and run ChimeraFX again: the
Studio opens with its look, on the layer it is clipped to, and Apply replaces it.

### Limits

- RGB documents at 8 or 16 bits per channel. Grayscale, CMYK and Lab documents, and 32-bit
  documents, are refused with a message (convert the mode in Image › Mode).
- Adjustment layers have no pixels of their own: select a pixel, type, shape or smart-object layer.
- A layer inside a group is read without the group's opacity and mask.
- "Use all visible layers" (Photoshop and Photopea) isn't available yet.
- While you click Apply, PhotoCraft briefly opens the rendered image as a document and closes it;
  it lands in File › Open Recent (PhotoCraft lists every file an automation opens).
- A dialog open in PhotoCraft (or Free Transform, a crop, type editing) makes it refuse commands:
  finish it, then Apply again.
- Colour math assumes sRGB primaries, as everywhere in ChimeraFX: in a Display P3 or Adobe RGB
  document hues shift slightly. The pixels never go through a colour conversion: the image comes
  back with the document's own profile.

### How it works

`craft/photocraft.mjs`, over `craft/craft-control.mjs` (PhotoCraft's `docs/control-protocol.md`;
JSON lines on `127.0.0.1`):

- **Read:** `session.inspect` and `document.inspect` (the active document and layer, its mode and
  depth; the layer's XMP for Re-edit) → `layer.duplicate {document: "new"}` (a document with the
  same size, depth and exact ICC profile) → the copy's opacity, blend mode, mask and effects
  reset → `app.save` to a PNG in the agent folder → `file.close` and `document.activate`. The
  original document's history doesn't change.
- **Apply:** the engine renders in the bridge (`craft/render.mjs`, as the Photoshop plugin's
  one-layer Apply); the PNG (opaque when clipped, with the document's profile only if it has one)
  goes into the agent folder → `app.open` → `layer.select` the source → `layer.copyToDocument`
  (exact position, no colour conversion) → `layer.moveTo` if it landed elsewhere → `layer.setProps
  {opacity, clipped}` → `layer.xmpMetadata` (the look) → `file.close`. Every edit carries the same
  `coalesce` key, which makes them one History step.

## LightCraft: Edit in Other Editor

LightCraft hands a photo to another editor as a copy, stacks the copy on the original, and reads
it again when you come back. ChimeraFX Studio.app can be that editor.

**Setup (once).** In LightCraft choose **Settings…** (⌘,), **General**:

- **Other editor**: `ChimeraFX Studio` (the app's name). This is macOS only for now: see
  [Limits](#limits-1).
- Below it, choose **TIFF**, **16-bit** and **sRGB**. PSD copies can't be read by ChimeraFX. Adobe
  RGB, ProPhoto and P3 work, with slightly shifted hues (ChimeraFX assumes sRGB primaries).

**Use.** Select a photo and choose **Photo › Edit In › Edit in Other Editor** (⌥⌘E). LightCraft
writes `<name>-Edit.tif` next to the original, stacks it on top and opens it in ChimeraFX Studio.
Build the look and click **Apply to File**: the look is written into the TIFF (16-bit, same
profile and metadata, Strength mixed in). Switch back to LightCraft: it reloads the copy when its
window becomes active. Apply as often as you like: each Apply renders from the copy as it was
opened, so a new look replaces the last one instead of stacking on it.

Without Edit In, any TIFF, PNG or JPEG can be opened with ChimeraFX Studio.app (Finder › Open
With) or `chimerafx-craft edit <file>`.

### Limits

- LightCraft remembers its edit copies only until it quits: a copy you finish after restarting
  LightCraft needs **Reload from Disk** there.
- A LightCraft bug (issue #3617, fix pending): choosing Edit in Other Editor again on a photo whose
  previous copy is unchanged fails with "the edit copy could not be added".
- On macOS LightCraft starts the other editor with `open -a <name>`, which is why ChimeraFX needs
  its app there. On Windows and Linux it runs the program you give with the file as its only
  argument: a one-line script that runs `chimerafx-craft edit "$1"` works (not built yet).

## Linked images: VectorCraft, FigCraft, DesignCraft, TextureCraft

These apps keep placed images linked to files and update them when the file changes. Grade the
file with ChimeraFX Studio.app (or `chimerafx-craft edit <file>`), click **Apply to File**, and
the app shows the new pixels:

- **VectorCraft**: select a linked image and choose **Edit Original**, with ChimeraFX Studio.app as
  the raster editor it asks for. VectorCraft checks linked files every 2 seconds and updates them
  as its Preferences say. An embedded image must be unembedded to a file first (Links panel).
- **FigCraft**: **Edit in PhotoCraft** links the image to a file, and "a save from any editor
  updates the layer": grade it in PhotoCraft with ChimeraFX ([above](#photocraft)) and save, or open
  that file with ChimeraFX Studio.app.
- **DesignCraft**: open the linked graphic's file with ChimeraFX Studio.app, then update the link
  in the Links panel.
- **TextureCraft**: image resources remember their source file: grade it, then update the
  resource. (Grading base-colour textures rarely makes sense; renders do.)

Formats: PNG and TIFF at 8 or 16 bits (RGB or grayscale, with or without alpha), and JPEG on
macOS (converted by macOS and written back at quality 95). The file keeps its format, bit depth,
channels and colour profile; TIFF files also keep their XMP, description and resolution. The
strength is mixed into the pixels (a file has no layer opacity). If another app changed the file
since ChimeraFX read it, Apply refuses until you click Reload.

## Colour only: `.cube` LUTs

In ChimeraFX Studio choose **Look › Export .cube (33)…**: every colour tool, pass and blend mode of
the look in one standard LUT (grain, glow, blur, lens and the other spatial tools can't be in a
LUT). If the look's strength is below 100%, the export message says whether to set the LUT's
amount to it.

| App | Where | Strength |
|---|---|---|
| **FilmCraft** | Lumetri Color › Creative › Look › Browse… (or Basic › Input LUT). The LUT is stored in the project (8 MiB at most: use the 33-point file) | **Intensity** (0–200%) |
| **LightCraft** | File › Import Profiles & Presets… with the `.cube` (or a folder or zip of them): each becomes a LUT profile, named by the file's `TITLE` | the profile's **Amount** (0–200%) |
| **PhotoCraft** | Layer › New Adjustment Layer › Color Lookup, then load the `.cube` | the layer's opacity |
| **EffectCraft** | Effect › Utility › Apply Color LUT | (or the effect helper, for full looks) |

FilmCraft applies the LUT to Rec. 709 values encoded with the sRGB curve, which is what ChimeraFX
LUTs expect. LightCraft applies it at the end, on sRGB-curve values in the export's colour space:
exact for sRGB exports, slightly different hues in wider ones.

## EffectCraft

The effect helper is described in [EFFECTCRAFT.md](EFFECTCRAFT.md). Re-checked on 2026-12-05:
EffectCraft's `main` is 70 commits past v0.26.0 and nothing in its helper protocol changed, so the
helper needs no update. The only addition near it is a token on EffectCraft's control channel
(`--control`), which the helper doesn't use. Run in EffectCraft 0.26.0 the same day
([Tested](#tested-in-the-apps)).

## Tested in the apps

On 2026-12-05, with the released apps downloaded from their GitHub release pages (checksums and
Developer ID signatures checked) on macOS 26, Apple Silicon. Each app was started with its own
test settings folder and driven over its control channel; the Studio ran in a real browser and
its buttons were clicked like a person would.

**PhotoCraft 0.23.1.** A 16-bit document with a soft-edged layer over its Background:

- the layer ChimeraFX read matched it exactly (alpha included);
- Apply added "ChimeraFX · <look>" directly above it, clipped, at the look's strength as opacity,
  with the look in its metadata, as **one** History step, and closed its temporary documents; the
  new layer's pixels equal the engine's own render bit for bit (16-bit);
- Re-edit opened the stored look on the layer below and Apply replaced the ChimeraFX layer;
- from the Studio window itself: Re-edit, adding a tool and **Apply to PhotoCraft**; then, with
  PhotoCraft closed, ChimeraFX started it, connected, and Apply worked on an image opened there.

**LightCraft 0.22.0.** Photo › Edit In › Edit in Other Editor (run through LightCraft's own
command) wrote the 16-bit TIFF copy, stacked it and opened it in the editor app; the Studio's
**Apply to File** wrote the look into it (16-bit, LightCraft's profile kept); after LightCraft's
reload its own render of the copy matched the file within 1 of 255.

**EffectCraft 0.26.0.** Effect › Scan for Effect Helpers (its command) found the helper and listed
its 39 effects; a ChimeraFX Look on an imported image rendered the frame the helper's own math
gives (9 of 819,840 values one step off, from rounding); a single-tool effect rendered and answered
its settings; the helper quit when EffectCraft quit.

Found and fixed along the way: macOS named the app by its AppleScript program ("droplet") in its
privacy prompts (now "ChimeraFX Studio"); PhotoCraft 0.23.1 has no setting that lets outside
programs connect (now ChimeraFX starts it); a browser that doesn't say when its window closes left
the bridge running (now it also stops when the window's pings stop).

## Apps without a route

| App | Why not today |
|---|---|
| **AniCraft** | Its WebAssembly plug-ins can't change bitmap pixels ("not in v1"), and its control channel can swap a bitmap but has no command that reads one |
| **DeckCraft** | No add-ins (by policy). A picture can be replaced from a file, but no command gives its pixels |
| **MaterialCraft** | No plug-ins yet. A LUT could be rebuilt inside a node graph (a HALD image and a Pixel Processor), untested |
| **ArtCraft Studio** | The AI studio (web technologies) has no plug-ins; a LUT effect would need a change in ArtCraft itself |
| WordCraft, GridCraft, PdfCraft, CADCraft, SolidCraft, StencilCraft, SoundCraft, LoopCraft, MailCraft | No raster images to grade (text, tables, PDF, CAD, audio, email) |

**Later:** ArtCraft plans one shared store for themes, plug-ins and resources across the suite
(`craft-extensions`), with LUT packs for every app and out-of-process native plug-ins. It isn't
shipped yet (no app reads it); when it is, ChimeraFX looks can be published there.

## Next steps

- Run the FilmCraft `.cube` route and the linked-image routes (VectorCraft, FigCraft, DesignCraft)
  in those apps.
- FigCraft: replace an image's bytes over its control channel (`image.data` → render →
  `image.replace`), so the Studio can grade an image fill without a linked file.
- EffectCraft: an "Edit in Studio" route that sets a ChimeraFX Look effect's Look JSON over its
  control channel (`editor.state`, `prop.set`).
- PhotoCraft: 32-bit documents (through float TIFF) and "Use all visible layers".
- Windows and Linux launchers for LightCraft's Other editor.

## Developing

| Path | What |
|---|---|
| `craft/chimerafx-craft.mjs` | the command: picks the adapter, starts the bridge, opens the Studio, quits after the window closes |
| `craft/bridge.mjs` | the server the Studio talks to: the Blender add-on's protocol (`/api/init`, `/api/apply`, `/api/render`, `/api/storage`, plus `/api/bye`) |
| `craft/craft-control.mjs` | the Craft apps' control channel: the connection file, the token, the handshakes |
| `craft/photocraft.mjs` | PhotoCraft: read the layer, apply as a layer, Re-edit |
| `craft/photocraft-launch.mjs` | PhotoCraft: find one ChimeraFX can connect to, or start it with a control port (0.23.1) |
| `craft/file-editor.mjs` | image files: read, apply into the file |
| `craft/png.mjs`, `craft/tiff.mjs` | PNG and TIFF, 8/16-bit, with profiles |
| `craft/render.mjs` | the engine in Node, rendering as the Photoshop plugin does |
| `ui/src/10-host.js` | the Studio's `craft` host (it shares the Blender host's code) |
| `craft/app/launcher.m` | ChimeraFX Studio.app's program: asks what to open when double-clicked, opens the files it is given, runs `Contents/Resources/chimerafx/start` (which finds Node and starts the bridge) and quits; says why, once, when nothing can start |
| `scripts/build-craft.mjs` | `npm run craft`: the folder, and the app (its program compiled for Apple silicon and Intel, macOS 11 or newer; Info.plist, with PNG, TIFF and JPEG for the Finder's Open With; the icon from `scripts/icons.mjs`; the start script) |

Tests (`npm test`): `tests/craft-photocraft.test.mjs` (the control channel and PhotoCraft against
the stand-in), `tests/craft-bridge.test.mjs` (the server's checks, then the built Studio in a vm
against a real bridge, end to end with the stand-in PhotoCraft), `tests/craft-files.test.mjs`
(PNG and TIFF from hand-made and macOS-written files, the file editor), `tests/craft-build.test.mjs`.

Until 0.2.9, ChimeraFX Studio.app was an AppleScript applet made by `osacompile`. An applet's
program is copied from the Mac that makes it, so 0.2.7's and 0.2.9's were built for macOS 26.5 on
Apple silicon, the build Mac's. macOS doesn't refuse a program built for a newer version, so they
probably opened on older ones too, but nothing made sure of it. Since 0.2.10 the app has its own
program, compiled for macOS 11 (`APP_MIN_MACOS`, ArtCraft's apps' minimum). The build fails if
the program uses anything newer without an `@available` check, except in messages to a receiver
of type `id` or `__kindof`, which the compiler doesn't always check: the program calls the
application `App()`, never `NSApp` or `sharedApplication`. `npm run release` checks every
program in the release against the macOS it is meant for (`RELEASE_MIN_MACOS` in
`scripts/release.mjs`).
