# ChimeraFX for Photopea

Run ChimeraFX Studio as a plugin in [Photopea](https://www.photopea.com), the free
browser-based editor. Build a look next to your document, then **Apply to Photopea** adds
it as a new layer, **ChimeraFX · <look>**, with the look's strength as the layer opacity
(a look with tools in Top below 100% strength bakes its strength in, at 100% opacity, as in
Photoshop). Apply again for more passes, or stack them in one look with the Passes panel.
Details, protocol and limits: [docs/PHOTOPEA.md](../docs/PHOTOPEA.md).

This project's copy is hosted at <https://wo1fs-1fx.github.io/chimeraFX/>: open
<https://wo1fs-1fx.github.io/chimeraFX/photopea.html> and bookmark **Open Photopea with
ChimeraFX** (checked in Photopea's own plugin panel, 2026-12-04).

## Setup

1. **Build a hostable copy** with the address it will have (any HTTPS host; GitHub Pages
   is free):

   ```bash
   npm run photopea -- https://<you>.github.io/<repo>/
   ```

   This writes `dist/web/`: the Studio, its `fonts/` (the Archivo font and its license,
   `OFL.txt`), `icon.png`, `chimerafx.json` (with your address), `photopea.html`,
   `sample/` (the photo the Studio opens on in a browser, with its credit and license in
   `sample.json`), `LICENSE` and [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md), and
   prints the links below. Publish the whole folder.

2. **Put `dist/web/` online.** For GitHub Pages: on GitHub, create an empty public
   repository named `<repo>` (no README, license or .gitignore), push `dist/web/` to it as
   its own repository (the commands are in
   [docs/PHOTOPEA.md](../docs/PHOTOPEA.md#1-host-the-studio-on-https)), then Settings › Pages ›
   Deploy from a branch › main / (root).

   To update, run step 1 again with the same address, then commit and push from `dist/web`
   (`git add -A && git commit -m "Update ChimeraFX" && git push`). A re-run replaces only
   the files it writes, so the folder's `.git` is kept.

3. **Add ChimeraFX to Photopea**, any of three ways:
   - **Bookmark** the link printed by step 1 (also on
     `https://<you>.github.io/<repo>/photopea.html`). It is
     `https://www.photopea.com#` + the URL-encoded config
     `{"environment":{"plugins":[{"name":"ChimeraFX","url":"https://<you>.github.io/<repo>/index.html?host=photopea","icon":"===https://<you>.github.io/<repo>/icon.png","w":1080,"h":760}]}}`.
     Photopea opens with a ChimeraFX button in the plugin bar.
   - **Drop `chimerafx.json`** onto Photopea (the template here is
     [`chimerafx.json`](chimerafx.json); `npm run photopea` fills in your address).
   - **Publish it in the plugin gallery**: Window › Plugins › Add Plugin, choose
     `chimerafx.json` (needs a Photopea login).

## Use

1. Open an image in Photopea and select the layer to grade (with a group, text or
   adjustment layer selected, ChimeraFX reads everything visible; the Look menu has
   **Use all visible layers**).
2. Click **ChimeraFX** in the plugin bar.
3. Build a look and click **Apply to Photopea**. From a layer, the new layer sits right
   above it, clipped to it; from everything visible, at the top.
4. Click **Reload** after switching documents or layers.

## Files here

| File | What |
|---|---|
| `chimerafx.json` | plugin descriptor template (`name`, `url`, `icon`, `w`, `h`) |
| `bookmark.html` | builds the Photopea link and the descriptor from the Studio's address (deployed as `photopea.html`) |
| `harness.html` | development harness: frames the real Photopea (Live Messaging) and the Studio side by side and relays their messages. With `npm run serve`: http://127.0.0.1:4317/photopea/harness.html?studio=1 |
| `sample/` | the photo the hosted Studio opens on in a browser, Flickr's file unmodified, and `sample.json`: its file, title, author, source and license (CC BY-ND 2.0: shared only as it is), which the Studio shows in the corner of the image |

The panel is 1080 × 760 by default: Photopea opens it to the left of its plugin bar and
doesn't keep it inside the window, so it fits windows of about 1714 × 864 px and up; in a
smaller window the Studio lays itself out in the part that shows (down to 860 × 600).

Local testing with the plugin URL `http://127.0.0.1:4317/ui/index.html?host=photopea`
works only where the browser lets an HTTPS page frame a local address (Chrome asks for
local-network access; Safari refuses). The harness avoids that.
