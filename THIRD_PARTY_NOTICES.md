# Third-party notices

ChimeraFX is written from scratch and has no runtime dependencies: no npm packages, no
CDN, nothing loaded from the network. This file lists what it contains that it did not
write itself, and the branding it shares with the Chimera family of apps.

ChimeraFX's own code and documentation are under the MIT License (`LICENSE` in
<https://github.com/wo1fs-1fx/chimeraFX>); the Blender add-on's Python code is under the
GPL 3.0 or later (`blender/LICENSE`, which is the `LICENSE` at the top of the add-on's zip).
Neither covers what is listed here. ChimeraFX's license and this file are part of every
download and of the hosted Studio.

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

Where the font goes, and its license with it:

- `ui/fonts/` holds the font and `OFL.txt`; `ui/styles.css` loads the font from there.
- `npm run build` copies both to `dist/builder/fonts/`.
- The Photoshop plugin's Studio page (`dist/plugin/builder/index.html`) carries the font
  inside its stylesheet as a `data:` URL, and the build puts `OFL.txt` in
  `dist/plugin/fonts/`, so the `.ccx` that `npm run package` makes contains the license too.
- `npm run photopea` copies `archivo-var.woff` and `OFL.txt` to `dist/web/fonts/`, the
  folder you host for Photopea, so the license is published with the font.

The license declares no Reserved Font Name. The font is bundled with ChimeraFX but stays
under the Open Font License: it may be used, embedded and redistributed with the plugin,
it may not be sold by itself, and any modified version of the font stays under the OFL.
The OFL does not cover the images or the looks made with ChimeraFX.

The Photoshop panel (`photoshop/index.html`) uses Photoshop's own interface font.

## Icons: undo and redo

The undo and redo arrows in ChimeraFX Studio are Lucide's `undo-2` and `redo-2`.

| | |
| --- | --- |
| Where | `undo` and `redo` in `ui/src/00-dom.js`, and so in every copy of the Studio |
| From | Lucide: <https://github.com/lucide-icons/lucide> |
| License | ISC License |

> Copyright (c) 2026 Lucide Icons and Contributors
>
> Permission to use, copy, modify, and/or distribute this software for any
> purpose with or without fee is hereby granted, provided that the above
> copyright notice and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
> WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
> MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
> ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
> WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
> ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
> OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## Code: the box sizes of a blur

ChimeraFX makes its wider blurs from three box blurs in a row. The small function that picks
their sizes, `boxesForGauss`, follows Ivan Kutskir's.

| | |
| --- | --- |
| Where | `engine/src/core/30-blur.js` and `native/core/cfx_blur.cpp`, and so in every build |
| From | “Fastest Gaussian Blur (in linear time)” by Ivan Kutskir: <http://blog.ivank.net/fastest-gaussian-blur.html> |
| License | MIT License, as the page says |

> Copyright (c) Ivan Kutskir
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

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

## Pictures in the README: a header for Excision

The pictures of the Studio in `docs/images/` show a header for Excision. The logos in it belong
to their owners, and the MIT License doesn't cover them. The pictures are only in the
repository, not in the release files, the plugins or the hosted Studio.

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
