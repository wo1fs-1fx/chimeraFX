# Third-party notices

ChimeraFX is written from scratch and has no runtime dependencies: no npm packages, no
CDN, nothing loaded from the network. This file lists what it contains that it did not
write itself, and the branding it shares with the Chimera family of apps.

ChimeraFX's own code and documentation are under the MIT License (`LICENSE` in
<https://github.com/wo1fs-1fx/chimeraFX>); the Blender add-on's Python code is under the
GPL 3.0 or later, as its manifest says. Neither covers what is listed here.

## Font: Archivo

ChimeraFX Studio (the browser Studio, the Studio window of the Photoshop plugin and the
Photopea plugin) is set in the Archivo variable font.

| | |
| --- | --- |
| File | `ui/fonts/archivo-var.woff` (Archivo 2.001, variable: weight 100–900, width 62–125 %; a Latin subset) |
| Font | Archivo by Omnibus-Type, designed by Hector Gatti: <https://github.com/Omnibus-Type/Archivo> |
| Copyright | Copyright 2020 The Archivo Project Authors (https://github.com/Omnibus-Type/Archivo) |
| License | SIL Open Font License, Version 1.1. The full text is in `ui/fonts/OFL.txt`, next to the font. |
| Trademark | Archivo is a trademark of Omnibus-Type (as the font's own metadata states). |

Where the font goes, and its licence with it:

- `ui/fonts/` holds the font and `OFL.txt`; `ui/styles.css` loads the font from there.
- `npm run build` copies both to `dist/builder/fonts/`.
- The Photoshop plugin's Studio page (`dist/plugin/builder/index.html`) carries the font
  inside its stylesheet as a `data:` URL, and the build puts `OFL.txt` in
  `dist/plugin/fonts/`, so the `.ccx` that `npm run package` makes contains the licence too.
- `npm run photopea` copies `archivo-var.woff` and `OFL.txt` to `dist/web/fonts/`, the
  folder you host for Photopea, so the licence is published with the font.

The licence declares no Reserved Font Name. The font is bundled with ChimeraFX but stays
under the Open Font License: it may be used, embedded and redistributed with the plugin,
it may not be sold by itself, and any modified version of the font stays under the OFL.
The OFL does not cover the images or the looks made with ChimeraFX.

The Photoshop panel (`photoshop/index.html`) uses Photoshop's own interface font.

## Sample photo: Golden Eagle Hunters of Mongolia

The hosted Studio (`npm run photopea`, served at <https://wo1fs-1fx.github.io/chimeraFX/>)
opens on a photo when it is visited in a browser. The photo isn't in the release files or
the plugins, which open on the sample scene they draw themselves.

| | |
| --- | --- |
| File | `photopea/sample/golden-eagle-hunters.jpg`: Flickr's 2048 px file of the photo, unmodified |
| Photo | “Golden Eagle Hunters of Mongolia” by David Baxendale (www.davidbaxendale.co.uk), <https://www.flickr.com/photos/david_baxendale/15887819356> |
| License | Creative Commons Attribution-NoDerivs 2.0 Generic (CC BY-ND 2.0), <https://creativecommons.org/licenses/by-nd/2.0/> |

The license allows sharing the photo as it is, credited, and not sharing it altered:
ChimeraFX only ever publishes the photo unmodified, with its copyright mark. A look you
build on it in the Studio stays on your screen; publishing the result needs the
photographer's permission. `photopea/sample/sample.json` holds the credit, which the
Studio shows in the corner of the image while the photo is open; `npm run photopea` copies
both to `dist/web/sample/`.

## Camera format names

The built-in camera log conversions are named for the footage they are made for: S-Log3 /
S-Gamut3 / S-Gamut3.Cine, LogC3 / LogC4 / AWG, V-Log / V-Gamut, Canon Log 3 / Cinema Gamut,
Apple Log, Blackmagic Film Gen 5, D-Log / D-Gamut and F-Log2 / F-Gamut. These names are
trademarks of their owners, used only to say which footage a conversion is for. The
conversions follow the vendors' published formulas (curves and gamut primaries), and no
vendor LUT files are included.

## Chimera family branding (not third-party)

ChimeraFX belongs to the Chimera family of apps, by the same author as ChimeraLink
(<https://github.com/wo1fs-1fx/chimeraLink>), and shares the family's look: the name
"Chimera", the 8-bit dot-grid mark of three triangles on an LED panel (ChimeraFX's own node
is 2 × 2 dots lit orange, where ChimeraLink's is ice), and the graphite and silver palette
with one accent (ChimeraFX's is orange). These are the author's own work, not third-party
material, and they are reserved for the Chimera family: a fork of ChimeraFX takes its own
name, mark and icons. The mark is drawn from the same rows of dots in `ui/src/00-dom.js`
(`UI.dom.MARK_ROWS`, the Studio's toolbar) and `scripts/icons.mjs` (the plugin and panel
icons in `photoshop/icons/` and the README's `docs/images/icon.png`), and inline in
`photopea/bookmark.html` (the Photopea bookmark page).
