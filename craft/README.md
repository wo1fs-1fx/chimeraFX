# ChimeraFX for ArtCraft's Craft apps

ChimeraFX Studio next to the Craft apps (github.com/storytold): a small local bridge opens the
Studio in a browser window, reads the image from the app, renders the look at full size and gives
it back. Full guide: `docs/CRAFT.md` in the ChimeraFX project.

| Command | What it opens the Studio on | What Apply does |
|---|---|---|
| `chimerafx-craft photocraft` | the active layer of the document open in **PhotoCraft** | adds the look as a layer "ChimeraFX · <look>", clipped to the layer, Strength as its opacity (one undo step; select that layer later to re-edit it) |
| `chimerafx-craft edit <image>` | an image file: PNG, TIFF (JPEG on macOS) | writes the look into the file, in its own format, depth and colour profile |

`edit` is what **LightCraft**'s Photo › Edit In › Edit in Other Editor, **VectorCraft**'s Edit
Original and linked images in **FigCraft**, **DesignCraft** and **TextureCraft** use. On macOS,
`ChimeraFX Studio.app` does both: set it as the app's external editor, open images with it, or
double-click it for PhotoCraft's active layer.

| File | What |
|---|---|
| `chimerafx-craft` | the command (calls Node by the absolute path found at build time) |
| `craft/` | the bridge and the ChimeraFX engine, unchanged |
| `studio/` | ChimeraFX Studio |
| `ChimeraFX Studio.app` | macOS 11 or newer: the same as an app; copy it to Applications |
| `LICENSE`, `THIRD_PARTY_NOTICES.md` | ChimeraFX's license (MIT), and the notices for what others made |

**PhotoCraft 0.23.1** has no setting that lets other programs connect, so ChimeraFX starts
PhotoCraft itself when it is closed (then open your image there and click Reload). In newer
PhotoCraft builds you can instead turn on Edit › Preferences › AI Integrations (or ArtCraft
Launcher › Settings › AI agents) and use the PhotoCraft you opened yourself.

Needs Node.js 20 or newer (on macOS 11 to 13.4: Node.js 22 from nodejs.org; Node.js 24 and newer
need macOS 13.5). Build with `npm run craft` in the ChimeraFX project (the app needs Apple's
Command Line Tools to build).
