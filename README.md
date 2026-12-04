# ChimeraFX for Photopea

The hosted build of ChimeraFX Studio, a cinematic look builder, set up as a
[Photopea](https://www.photopea.com) plugin.

**Add it to Photopea:** open <https://wo1fs-1fx.github.io/chimerafx/photopea.html> and
bookmark **Open Photopea with ChimeraFX**, or drop [`chimerafx.json`](chimerafx.json) onto
Photopea.

Then open an image, click **ChimeraFX** in Photopea's plugin bar, build a look and click
**Apply to Photopea**. The look is added as a new layer, "ChimeraFX · <look>", clipped to
the layer it was made from, with the look's strength as the layer opacity.

The files here are written by `npm run photopea` in the ChimeraFX project; update them
from there rather than by hand. The Archivo font in `fonts/` is under the SIL Open Font
License (`fonts/OFL.txt`).
