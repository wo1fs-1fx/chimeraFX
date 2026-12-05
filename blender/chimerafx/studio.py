"""What ChimeraFX Studio sees of a node, and what its Apply and Re-render do.

These run on Blender's main thread (the bridge queues them there).
"""
import json

import bpy

from . import bridge, frames
from . import node as cfx

LAST_LOOK_KEY = "chimerafx.blender.lastLook"
_render_jobs = {}   # job id -> (Job, Session): Re-render requests waiting for their preview render


def _node(session):
    n = cfx.find_node(session.tree, session.node, session.uid)
    if n is None:
        raise bridge.BridgeError("The ChimeraFX node this window edits is gone (deleted, or its .blend was closed). "
                                 "Close this window and click Edit Look… on a ChimeraFX node.", 410)
    session.tree, session.node = n.id_data.name, n.name   # follow renames
    return n


def init_payload(session):
    n = _node(session)
    scene = cfx.scene_for_node(n)
    full = cfx.final_size(scene)
    cap, _mtime = frames.latest_capture(cfx.capture_folder(n.uid))
    image, preview = None, None
    if cap:
        rgba = frames.read_exr(cap)
        data, w, h = frames.studio_preview(rgba)
        session.image = (data, w, h)
        session.serial += 1
        image = {"width": w, "height": h, "url": "/api/image?v=%d" % session.serial}
        ch, cw = rgba.shape[:2]
        if (cw, ch) != tuple(full):
            preview = "preview %d%%" % max(1, round(100.0 * cw / max(1, full[0])))
    else:
        session.image = None
    look = None
    if n.look_json:
        try:
            look = json.loads(n.look_json)
        except ValueError:
            look = None
    info = {
        "docName": bpy.path.basename(bpy.data.filepath) or "Untitled.blend",
        "layerName": "%s › %s" % (scene.name, n.label or n.name),
        "width": full[0], "height": full[1],
        "reedit": bool(look),
        "scene": scene.name, "node": n.name, "tone": dict((t[0], t[1]) for t in cfx.TONES).get(n.tone, n.tone),
        "frame": scene.frame_current,
    }
    if preview:
        info["preview"] = preview
    settings = {"lastLook": _last_look()}
    return {"info": info, "look": look, "settings": settings, "image": image}


def _last_look():
    try:
        return bridge.BRIDGE.storage_get(LAST_LOOK_KEY)
    except (OSError, ValueError, bridge.BridgeError):
        return None


def apply(session, look, options):
    n = _node(session)
    name = str(look.get("name") or "Look")
    cfx.set_look(n, json.dumps(look, ensure_ascii=False, separators=(",", ":")), name)
    try:
        bridge.BRIDGE.storage_set(LAST_LOOK_KEY, look)
    except (OSError, bridge.BridgeError):
        pass
    res = cfx.bake(n, force=True)
    undo_push("ChimeraFX: Apply “%s”" % name)
    redraw()
    label = n.label or n.name
    if not res.get("ok"):
        raise bridge.BridgeError("“%s” is stored in %s, but it could not be rendered: %s" % (name, label, res.get("error")), 500)
    if res.get("baked"):
        where = "the %d × %d preview" % (res["width"], res["height"]) if res.get("preview") else "the %d × %d frame" % (res["width"], res["height"])
        msg = "Applied “%s” to %s in Blender: rendered on %s in %.1f s." % (name, label, where, res.get("seconds", 0))
        if res.get("preview"):
            msg += " Render (F12) for full size."
    else:
        msg = "Stored “%s” in %s. %s" % (name, label, res.get("message") or "")
    return {"ok": True, "message": msg.strip(), "baked": bool(res.get("baked"))}


def render(session, job):
    """Re-render from the Studio: a preview render, then the init payload again (job.finish)."""
    n = _node(session)
    win, area = _window_and_area()
    if win is None:
        raise bridge.BridgeError("Blender has no window to render in.", 500)
    job_id = "job%d" % id(job)
    _render_jobs[job_id] = (job, session)
    try:
        with bpy.context.temp_override(window=win, area=area, screen=win.screen):
            r = bpy.ops.chimerafx.edit_look("INVOKE_DEFAULT", render=True, open_studio=False,
                                            tree=n.id_data.name, node=n.name, uid=n.uid, job=job_id)
    except Exception:
        _render_jobs.pop(job_id, None)
        raise
    if "RUNNING_MODAL" not in r and job_id in _render_jobs:
        _render_jobs.pop(job_id, None)
        raise bridge.BridgeError("Blender could not start the preview render (is it already rendering?).", 409)


def finish_render_job(job_id, error=None):
    entry = _render_jobs.pop(job_id, None)
    if entry is None:
        return
    job, session = entry
    if error:
        job.finish(error=bridge.BridgeError(error, 409))
        return
    try:
        job.finish(init_payload(session))
    except Exception as e:
        job.finish(error=e)


def open_studio(n, scene):
    """Starts the bridge (once), opens a Studio window on node `n`. Returns (url, how)."""
    p = cfx.resolved_paths()
    if not p.get("studio"):
        raise RuntimeError("ChimeraFX Studio isn't installed with the add-on. Install the add-on built by "
                           "`npm run blender`, or set the ChimeraFX project folder in its preferences.")
    bridge.BRIDGE.start(p["studio"])
    bridge.BRIDGE.callbacks.update(init=init_payload, apply=apply, render=render)
    token = bridge.BRIDGE.new_session(scene.name, n.id_data.name, n.name, n.uid)
    url = bridge.BRIDGE.url(token)
    prefs = cfx.addon_prefs()
    how = bridge.open_window(url, prefs.studio_window if prefs else "APP")
    return url, how


# --- Blender UI helpers ---------------------------------------------------------------

def _window_and_area():
    wm = bpy.context.window_manager
    for win in wm.windows:
        for area in win.screen.areas:
            if area.type == "NODE_EDITOR":
                return win, area
    if wm.windows:
        win = wm.windows[0]
        return win, (win.screen.areas[0] if win.screen.areas else None)
    return None, None


def undo_push(message):
    win, area = _window_and_area()
    if win is None:
        return
    try:
        with bpy.context.temp_override(window=win, area=area, screen=win.screen):
            bpy.ops.ed.undo_push(message=message)
    except Exception:
        pass


def redraw():
    for win in bpy.context.window_manager.windows:
        for area in win.screen.areas:
            if area.type in ("NODE_EDITOR", "IMAGE_EDITOR"):
                area.tag_redraw()
