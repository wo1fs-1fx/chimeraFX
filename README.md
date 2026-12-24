# ChimeraFX for Photopea

The hosted build of ChimeraFX Studio, a cinematic look builder, set up as a
[Photopea](https://www.photopea.com) plugin. This is the `gh-pages` branch, which GitHub
Pages serves at <https://wo1fs-1fx.github.io/chimeraFX/>. The source, and ChimeraFX for
Photoshop, After Effects, Blender and ArtCraft's apps, are on the
[`main` branch](https://github.com/wo1fs-1fx/chimeraFX).

**Add it to Photopea:** open <https://wo1fs-1fx.github.io/chimeraFX/photopea.html> and
bookmark **Open Photopea with ChimeraFX**, or drop [`chimerafx.json`](chimerafx.json) onto
Photopea.

Then open an image, click **ChimeraFX** in Photopea's plugin bar, build a look and click
**Apply to Photopea**. The look is added as a new layer, "ChimeraFX · <look>", clipped to
the layer it was made from, with the look's strength as the layer opacity.

The repository was called `chimerafx` until 2026-12-05, and a GitHub Pages address follows
the repository's name: the old address, `https://wo1fs-1fx.github.io/chimerafx/`, no longer
works. If Photopea shows an empty ChimeraFX panel, add ChimeraFX again from the page above.

The files here are written by `npm run photopea` in the ChimeraFX project; update them
from there rather than by hand.

ChimeraFX is under the MIT License (`LICENSE`), which covers its code, not the Chimera and
ChimeraFX names, the mark and the icons. The Archivo font in `fonts/` is under the SIL Open
Font License (`fonts/OFL.txt`), and `THIRD_PARTY_NOTICES.md` names what else others made.

Opened directly, not from Photopea, the Studio starts on a sample photo: “Golden Eagle
Hunters of Mongolia” by David Baxendale
(<https://www.flickr.com/photos/david_baxendale/15887819356>), published here unmodified in
`sample/` under the Creative Commons Attribution-NoDerivs 2.0 license
(<https://creativecommons.org/licenses/by-nd/2.0/>). The license allows sharing the photo
only as it is, so a version of it with a look on it needs the photographer's permission:
open your own image to share what you make.
