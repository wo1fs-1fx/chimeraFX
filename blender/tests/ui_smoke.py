"""Checks in a real Blender window what background mode can't show (docs/BLENDER.md, Testing):

1. F12: after the render, the node renders its look and the compositor runs again, so the
   Render Result holds the frame with the look (compared with cfx-render).
2. Edit Look… renders a preview (preview size and samples) and puts the render settings back.
3. The Studio's server stays up for a while so ChimeraFX Studio can be opened in a browser at
   the URL written to <out>/studio-url.txt; an Apply from there lands in the node.

Run it with throwaway user and temporary folders, so nothing of yours is read or written
(TMPDIR too: Blender saves its "Recover Last Session" file, quit.blend, there when it quits):

  mkdir -p /tmp/cfx-ui/tmp && TMPDIR=/tmp/cfx-ui/tmp \\
  BLENDER_USER_CONFIG=/tmp/cfx-ui/config BLENDER_USER_SCRIPTS=/tmp/cfx-ui/scripts \\
  "/Applications/Blender.app/Contents/MacOS/Blender" --factory-startup \\
      --python blender/tests/ui_smoke.py -- --repo . --look A.cfxlook --out /tmp/cfx-ui [--wait 120]

Results: <out>/ui-results.json. Blender quits by itself.
"""
import argparse
import json
import os
import sys
import time
import traceback

import bpy
import numpy as np

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--repo", required=True)
ap.add_argument("--look", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--wait", type=float, default=0.0, help="seconds to keep the Studio server up for a browser")
A = ap.parse_args(argv)
os.makedirs(A.out, exist_ok=True)
os.environ["CHIMERAFX_ROOT"] = A.repo
os.environ["CHIMERAFX_BLENDER_STORE"] = os.path.join(A.out, "store")
os.environ["CHIMERAFX_BLENDER_CACHE"] = os.path.join(A.out, "cache")
sys.path.insert(0, os.path.join(A.repo, "blender"))

import chimerafx                                     # noqa: E402
from chimerafx import bridge, engine, frames, studio  # noqa: E402
from chimerafx import node as cfx                    # noqa: E402

chimerafx.register()
R = {"steps": []}
W, H = 640, 360


def log(name, **kw):
    kw["step"] = name
    kw["t"] = round(time.time() - T0, 2)
    R["steps"].append(kw)
    print("UI-SMOKE", json.dumps(kw, default=str))


def write():
    with open(os.path.join(A.out, "ui-results.json"), "w") as f:
        json.dump(R, f, indent=1, default=str)


def read_png(path):
    import OpenImageIO as oiio
    inp = oiio.ImageInput.open(path)
    spec = inp.spec()
    px = np.asarray(inp.read_image(oiio.FLOAT), np.float32).reshape(spec.height, spec.width, spec.nchannels)
    inp.close()
    return px


def ctx():
    win = bpy.context.window_manager.windows[0]
    area = max(win.screen.areas, key=lambda a: a.width * a.height)
    return {"window": win, "screen": win.screen, "area": area}


sc = bpy.context.scene
r = sc.render
r.engine = "CYCLES"
sc.cycles.device = "CPU"
sc.cycles.samples = 16
sc.cycles.preview_samples = 4
sc.cycles.use_denoising = False
r.resolution_x, r.resolution_y, r.resolution_percentage = W, H, 100
r.image_settings.file_format = "PNG"
r.image_settings.color_depth = "16"
r.use_compositing = True
sc.world.color = (1.6, 0.9, 0.4)
tree = bpy.data.node_groups.new("Compositor Nodes", "CompositorNodeTree")
tree.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
sc.compositing_node_group = tree
rl = tree.nodes.new("CompositorNodeRLayers")
go = tree.nodes.new("NodeGroupOutput")
fx = tree.nodes.new(cfx.NODE_IDNAME)
tree.links.new(rl.outputs["Image"], fx.inputs[0])
tree.links.new(fx.outputs[0], go.inputs[0])
from chimerafx import ops  # noqa: E402
ops.use_standard(sc, fx)
with open(A.look, encoding="utf-8") as f:
    LOOK = f.read()
cfx.set_look(fx, LOOK, json.loads(LOOK).get("name", "Look"))
TREE, NODE, UID = tree.name, fx.name, fx.uid

T0 = time.time()
STATE = {"phase": "f12", "since": time.time()}


def compositing():
    return bpy.app.is_job_running("COMPOSITE") or bpy.app.is_job_running("RENDER")


def step():
    try:
        return _step()
    except Exception as e:
        log("error", error="%s: %s" % (type(e).__name__, e), trace=traceback.format_exc().splitlines()[-4:])
        STATE["phase"] = "quit"
        return 0.2


def _step():
    ph = STATE["phase"]
    n = cfx.find_node(TREE, NODE, UID)
    if ph == "f12":
        with bpy.context.temp_override(**ctx()):
            res = bpy.ops.render.render("INVOKE_DEFAULT")
        log("f12_started", result=list(res))
        STATE.update(phase="f12_wait", since=time.time())
        return 0.5
    if ph == "f12_wait":
        if bpy.app.is_job_running("RENDER"):
            return 0.25
        # The after-render timer bakes, then the compositor runs again: give both a moment.
        if time.time() - STATE["since"] < 2.0 or compositing() or bpy.app.timers.is_registered(chimerafx._after_render):
            return 0.25
        path = os.path.join(A.out, "render_result_after_f12.png")
        bpy.data.images["Render Result"].save_render(path)
        got = read_png(path)
        cap, _t = frames.latest_capture(cfx.capture_folder(UID))
        rgba = frames.read_exr(cap)
        expected, _rep = engine.render(LOOK, rgba, paths=cfx.resolved_paths(), workdir=os.path.join(A.out, "expected"), source_size=(W, H))
        d_look = float(np.abs(got[..., :3] - expected[..., :3]).max() * 255)
        d_plain = float(np.abs(got[..., :3] - rgba[..., :3]).mean() * 255)
        log("f12_render_result", showing_bake=cfx.is_showing_bake(n), status=n.status, bake_info=n.bake_info,
            max_diff_vs_cfx_render=round(d_look, 3), mean_diff_vs_plain_frame=round(d_plain, 3), size=list(got.shape[:2]))
        R["f12_ok"] = d_look <= 1.0 and cfx.is_showing_bake(n)
        STATE.update(phase="edit_look", since=time.time())
        return 0.3
    if ph == "edit_look":
        STATE["before"] = (r.resolution_percentage, sc.cycles.samples)
        STATE["cap_before"] = frames.latest_capture(cfx.capture_folder(UID))[1]
        with bpy.context.temp_override(**ctx()):
            res = bpy.ops.chimerafx.edit_look("INVOKE_DEFAULT", render=True, open_studio=False, tree=TREE, node=NODE, uid=UID)
        log("edit_look_started", result=list(res), during=(r.resolution_percentage, sc.cycles.samples))
        STATE.update(phase="edit_look_wait", since=time.time())
        return 0.5
    if ph == "edit_look_wait":
        if ops.preview_running() or bpy.app.is_job_running("RENDER") or time.time() - STATE["since"] < 1.5:
            return 0.25
        cap, mt = frames.latest_capture(cfx.capture_folder(UID))
        rgba = frames.read_exr(cap)
        after = (r.resolution_percentage, sc.cycles.samples)
        log("edit_look_done", capture_size=list(rgba.shape[:2]), new_capture=mt > STATE["cap_before"],
            settings_before=STATE["before"], settings_after=after, bake_info=n.bake_info, status=n.status)
        R["edit_look_ok"] = rgba.shape[:2] == (H // 2, W // 2) and after == STATE["before"] and "preview" in n.bake_info
        STATE.update(phase="studio", since=time.time())
        return 0.2
    if ph == "studio":
        p = cfx.resolved_paths()
        bridge.BRIDGE.start(p["studio"])
        bridge.BRIDGE.callbacks.update(init=studio.init_payload, apply=studio.apply, render=studio.render)
        token = bridge.BRIDGE.new_session(sc.name, TREE, NODE, UID)
        url = bridge.BRIDGE.url(token)
        with open(os.path.join(A.out, "studio-url.txt"), "w") as f:
            f.write(url)
        log("studio_url", url=url, look_before=n.look_name)
        STATE.update(phase="studio_wait", since=time.time(), look_before=n.look_json)
        write()
        return 0.5
    if ph == "studio_wait":
        changed = n.look_json != STATE["look_before"]
        if changed or time.time() - STATE["since"] > A.wait:
            log("studio_done", look_changed=changed, look_name=n.look_name, status=n.status, showing_bake=cfx.is_showing_bake(n))
            R["studio_apply_ok"] = changed
            STATE.update(phase="linger", since=time.time())
        return 0.5
    if ph == "linger":   # let a Re-render or a second Apply from the browser finish
        if time.time() - STATE["since"] < (8 if A.wait else 0):
            return 0.5
        STATE["phase"] = "quit"
        return 0.1
    if ph == "quit":
        write()
        bridge.BRIDGE.stop()
        bpy.ops.wm.quit_blender()
        return None
    return None


bpy.app.timers.register(step, first_interval=1.5)
