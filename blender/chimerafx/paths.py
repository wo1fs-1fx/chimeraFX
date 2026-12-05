"""Where ChimeraFX's files are, and the folders the add-on writes.

Programs and pages (resolve()):
  studio   ChimeraFX Studio (index.html + the two bundles)
  cli      cfx-render, the native renderer
  engine   chimerafx-engine.js, which cfx-render runs to read and compile looks
  bridge   bridge.js, cfx-render's glue to the engine

They come from a ChimeraFX project folder when one is set (the add-on's preferences, or
$CHIMERAFX_ROOT), else from the copies `npm run blender` bundles with the add-on.

Folders the add-on writes:
  store_dir()   My Looks and the Studio's settings. Outside Blender's own folders, so they
                survive Blender updates ($CHIMERAFX_BLENDER_STORE overrides it).
  cache_dir()   the frames each ChimeraFX node captures and the files cfx-render works on
                ($CHIMERAFX_BLENDER_CACHE overrides it).
"""
import os
import sys
import tempfile

ADDON_DIR = os.path.dirname(os.path.abspath(__file__))

# Inside a ChimeraFX project folder.
_IN_PROJECT = {
    "studio": os.path.join("dist", "builder"),
    "cli": os.path.join("native", "build", "cfx-render"),
    "engine": os.path.join("dist", "chimerafx-engine.js"),
    "bridge": os.path.join("native", "core", "bridge.js"),
}
# Bundled with the add-on by `npm run blender`.
_BUNDLED = {
    "studio": "studio",
    "cli": os.path.join("bin", "cfx-render"),
    "engine": os.path.join("bin", "chimerafx-engine.js"),
    "bridge": os.path.join("bin", "bridge.js"),
}


def _exists(kind, path):
    if kind == "studio":
        return os.path.isfile(os.path.join(path, "index.html"))
    return os.path.isfile(path)


def project_roots(pref_root=""):
    roots = []
    for r in (pref_root, os.environ.get("CHIMERAFX_ROOT", "")):
        r = os.path.abspath(os.path.expanduser(r)) if r else ""
        if r and os.path.isdir(r) and r not in roots:
            roots.append(r)
    return roots


def resolve(pref_root=""):
    """{ kind: path or None } for studio, cli, engine, bridge, plus 'from': { kind: 'project' | 'bundled' }."""
    out, origin = {}, {}
    for kind in _BUNDLED:
        found = None
        for root in project_roots(pref_root):
            p = os.path.join(root, _IN_PROJECT[kind])
            if _exists(kind, p):
                found, origin[kind] = p, "project"
                break
        if not found:
            p = os.path.join(ADDON_DIR, _BUNDLED[kind])
            if _exists(kind, p):
                found, origin[kind] = p, "bundled"
        out[kind] = found
    out["from"] = origin
    return out


def _app_data():
    if sys.platform == "darwin":
        return os.path.join(os.path.expanduser("~"), "Library", "Application Support")
    if sys.platform.startswith("win"):
        return os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming")
    return os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")


def store_dir(create=True):
    d = os.environ.get("CHIMERAFX_BLENDER_STORE") or os.path.join(_app_data(), "ChimeraFX", "Blender")
    if create:
        os.makedirs(d, exist_ok=True)
    return d


def cache_dir(*parts, create=True):
    base = os.environ.get("CHIMERAFX_BLENDER_CACHE") or os.path.join(tempfile.gettempdir(), "ChimeraFX-Blender")
    d = os.path.join(base, *parts)
    if create:
        os.makedirs(d, exist_ok=True)
    return d
