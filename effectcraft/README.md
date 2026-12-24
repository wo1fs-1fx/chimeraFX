# ChimeraFX for EffectCraft

This folder is an **external effect helper** for [EffectCraft](https://github.com/storytold/effectcraft)
(ArtCraft's After Effects-like app, v0.26.0 or newer, desktop). It runs the ChimeraFX engine
in Node.js and adds 39 effects to EffectCraft's Effects & Presets, under **ChimeraFX**:

- **ChimeraFX Look**: a whole look from ChimeraFX Studio. Set **Look File** to an exported
  `.cfxlook` (look files saved before the rename work too), or paste the look's JSON into
  **Look JSON**. **Strength** works like layer opacity.
- **ChimeraFX · <Tool>**: one effect for every ChimeraFX tool except Curves and LUT (38: Glow,
  Film Grain, Vignette, Three-Way Color...), each with an **Opacity** slider. Stack several on
  a layer, each at its own opacity, like passes on separate Photoshop layers. Curves and LUT
  work inside a ChimeraFX Look.

| File | What |
|---|---|
| `effectcraft-helper-chimerafx` | The program EffectCraft starts. It calls Node by an absolute path found at build time. |
| `chimerafx-helper.mjs` | The helper: the EffectCraft protocol and the effects. Source: `effectcraft/` in the ChimeraFX project. |
| `chimerafx-engine.js` | The ChimeraFX engine, unchanged. |
| `LICENSE`, `THIRD_PARTY_NOTICES.md` | ChimeraFX's license (MIT), and the notices for what others made. |

## Install

1. Quit EffectCraft.
2. Copy this whole folder to the `helpers` folder in EffectCraft's settings folder, for example
   `~/Library/Application Support/EffectCraft/helpers/chimerafx` on macOS or
   `~/.config/effectcraft/helpers/chimerafx` on Linux.
3. Start EffectCraft and choose **Effect › Scan for Effect Helpers**.

Build the folder with `npm run effectcraft` in the ChimeraFX project; it prints these steps
with the right paths. Full guide, settings and limits: `docs/EFFECTCRAFT.md` in the project.
