# Research notes — the original look-builder era (for context only)

Summarised from public sources (archived vendor pages, release notes, reviews,
tutorials) gathered for ChimeraFX. ChimeraFX is an independent homage: none of the original
code, presets, names or artwork are used.

## What ran in Photoshop

- The Photoshop edition was a separate product line (2010–2015): a native filter
  plug-in plus a standalone full-screen "builder" app, ~36 tools and ~100 presets.
  1.x ran in Photoshop CS3–CS5 (CS6 added in a 2012 update), 2.0 (June 2012) ran in
  CS4–CS6 and Lightroom/Aperture. From mid-2013 it was bundled with the video product
  ("for Photoshop") and the last build ran in Photoshop CC 2014.
- It ended in 2015 when the vendor moved the engine to GPU-only rendering that did
  not scale to still-photo sizes; no newer build was made. ("An Adobe update broke
  it" is a simplification — it simply was never updated for CC 2015+, and old Intel
  plug-ins can't load in today's Apple-silicon Photoshop.)
- It processed in 32-bit float linear light, previewed a GPU proxy, rendered full
  resolution on the CPU on OK, accepted 8/16/32-bit and worked as a re-editable
  Smart Filter.

## The model ChimeraFX follows (generic, functional)

A virtual camera chain processed left→right in five stages:
**Subject** (the scene/light) → **Matte** (filters in front of the lens) → **Lens**
(optics) → **Camera** (film/sensor/shutter) → **Post** (lab, telecine, grading).
Each tool snaps to a default stage; some can live in several.

Tool *kinds* in that era's chain (by stage): exposure, spot/graduated exposure,
contrast, warm/cool, hue/saturation, 3-way lift/gamma/gain wheels, curves, fill
light, local-contrast "pop", skin smoothing (Subject); color filter, gradient,
diffusion, star filter (Matte); vignette, distortion, edge softness, swing-tilt,
haze/flare, anamorphic flare, chromatic aberration (Lens); film grain, negative
bleach bypass, film negative, black & white, two-strip color, shutter streak,
highlight shoulder (Camera); print bleach bypass, film print, telecine texture,
duotone, teal/orange split, ranged HSL, S-curve (Post). Scopes: RGB parade,
slice graph, vectorscope, hue/lightness, memory colors, skin overlay.

UI: big central preview; left preset drawer with thumbnails rendered on the
user's own image (plus a slideshow mode); right tool drawer + controls with
color wheels, curves and on-image handles; bottom tool chain with per-tool bypass
and a global before/after; a global strength.

## Why it mattered to 2008–2013 Call of Duty GFX

Signature/banner/wallpaper artists used it as the "finishing" pass on renders and
game captures: blockbuster teal & orange, bleach-bypass grit, heavy vignettes,
diffusion glow on highlights, strong contrast curves, cross-processed color,
grain, warm desert or cold steel grades, green night-vision, smoky haze, and
letterbox bars. Its role is mostly documented through YouTube speed-arts and forum
tutorials (community lore).

## Naming rules for ChimeraFX (keep it original)

Do NOT use: Magic Bullet, Red Giant, Maxon, Looks/PhotoLooks/LooksBuilder,
Look Theater, Colorista, Mojo, Cosmo, any original preset names, Tiffen filter
names (Pro-Mist, Black Pro-Mist, Glimmerglass), film brands/stock names (Kodak,
Fuji, Vision3, Portra, Ektachrome, Velvia, Technicolor), movie titles, or game
titles/franchise names (Call of Duty, Modern Warfare, Black Ops, …). Generic
descriptions ("bleach bypass", "two-strip", "teal & orange", "cross process",
"night vision", "black mist") are fine.
