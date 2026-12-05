"""Renders a look on a frame with cfx-render, ChimeraFX's native renderer (native/README.md).

The JavaScript engine inside cfx-render reads and compiles the look exactly as the Studio
does; native code renders the frame. Frames go in and out as 16-bit .cfxraw files holding
display-referred values, the way a 16-bit Photoshop document goes through the plugin.
No bpy here: it runs in any thread.
"""
import json
import os
import stat
import subprocess
import time

from . import frames


class EngineError(Exception):
    pass


def _ensure_executable(path):
    """Blender unpacks add-ons with Python's zipfile, which drops the executable bit."""
    try:
        mode = os.stat(path).st_mode
        if not mode & stat.S_IXUSR:
            os.chmod(path, mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    except OSError as e:
        raise EngineError("cfx-render can't be started (%s)." % e)


def check(paths):
    """'' when cfx-render, the engine and its bridge are all there, else what is missing."""
    missing = [label for kind, label in (("cli", "cfx-render"), ("engine", "chimerafx-engine.js"), ("bridge", "bridge.js"))
               if not paths.get(kind)]
    if missing:
        return ("Missing " + ", ".join(missing) + ". Install the add-on built by `npm run blender`, "
                "or set the ChimeraFX project folder in the add-on's preferences.")
    return ""


def render(look_text, rgba, *, paths, workdir, strength=1.0, source_size=None, timeout=600):
    """Renders the look (its JSON text) on rgba. Returns (rgba out, report): report is cfx-render's
    JSON line ({ ok, look, width, height, compileMs, renderMs, steps, warnings, … }) plus 'seconds'."""
    why = check(paths)
    if why:
        raise EngineError(why)
    os.makedirs(workdir, exist_ok=True)
    look_path = os.path.join(workdir, "look.cfxlook")
    in_path = os.path.join(workdir, "in.cfxraw")
    out_path = os.path.join(workdir, "out.cfxraw")
    with open(look_path, "w", encoding="utf-8") as f:
        f.write(look_text)
    frames.write_cfxraw(in_path, rgba, depth=16, premultiplied=True)
    if os.path.exists(out_path):
        os.remove(out_path)
    _ensure_executable(paths["cli"])
    args = [paths["cli"], "--look", look_path, "--in", in_path, "--out", out_path,
            "--engine", paths["engine"], "--bridge", paths["bridge"]]
    if abs(strength - 1.0) > 1e-9:
        args += ["--strength", "%.6f" % max(0.0, strength)]
    h, w = rgba.shape[:2]
    if source_size and tuple(source_size) != (w, h):
        args += ["--source-size", "%dx%d" % (int(source_size[0]), int(source_size[1]))]
    t0 = time.time()
    try:
        proc = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise EngineError("cfx-render took longer than %d s." % timeout)
    except OSError as e:
        raise EngineError("cfx-render can't be started (%s)." % e)
    report = {}
    for line in (proc.stdout or "").splitlines():
        line = line.strip()
        if line.startswith("{"):
            try:
                report = json.loads(line)
            except ValueError:
                pass
    if proc.returncode != 0 or not report.get("ok"):
        why = report.get("error") or (proc.stderr or "").strip().splitlines()[-1:] or ["exit code %d" % proc.returncode]
        raise EngineError("cfx-render: " + (why if isinstance(why, str) else why[0]))
    out, _info = frames.read_cfxraw(out_path)
    report["seconds"] = round(time.time() - t0, 3)
    return out, report
