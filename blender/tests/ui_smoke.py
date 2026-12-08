"""Checks in a real Blender window what background mode can't show (docs/BLENDER.md, Testing):

1. F12: after the render, the node renders its look and the compositor runs again, so the
   Render Result holds the frame with the look (compared with cfx-render).
   Then F12 again after changing the scene (the world turns from orange to blue): the Render
   Result holds the new frame with the look. Until 0.2.11 it held the first frame's: the node
   changed its bake image's pixels without tagging the image, so the GPU compositor kept its copy
   of the first bake, and nothing made the compositor run again once the Switch was already on.
   Run it with --device GPU and --device CPU (the compositor's device).
2. Edit Look… renders a preview (preview size and samples) and puts the render settings back.
3. The Studio's server stays up for a while so ChimeraFX Studio can be opened in a browser at
   the URL written to <out>/studio-url.txt; an Apply from there lands in the node.

Run it with throwaway user and temporary folders, so nothing of yours is read or written
(TMPDIR too: Blender saves its "Recover Last Session" file, quit.blend, there when it quits):

  mkdir -p /tmp/cfx-ui/tmp && TMPDIR=/tmp/cfx-ui/tmp \\
  BLENDER_USER_CONFIG=/tmp/cfx-ui/config BLENDER_USER_SCRIPTS=/tmp/cfx-ui/scripts \\
  "/Applications/Blender.app/Contents/MacOS/Blender" --factory-startup \\
      --python blender/tests/ui_smoke.py -- --repo . --look A.cfxlook --out /tmp/cfx-ui [--device CPU] [--wait 120]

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
ap.add_argument("--device", choices=["GPU", "CPU"], default="GPU", help="the compositor's device (Render Properties › Performance › Compositor)")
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
r.compositor_device = A.device


def set_world(rgb):
    """The world's color: its Background node's (the startup world uses nodes), else world.color."""
    sc.world.color = rgb
    bg = sc.world.node_tree.nodes.get("Background") if sc.world.node_tree else None
    if bg is not None:
        bg.inputs["Color"].default_value = tuple(rgb) + (1.0,)


set_world((1.6, 0.9, 0.4))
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


def start_f12(name):
    with bpy.context.temp_override(**ctx()):
        res = bpy.ops.render.render("INVOKE_DEFAULT")
    log(name, result=list(res), device=r.compositor_device)


def render_settled():
    """The render is done, and so are the after-render bake and the compositor's run after it."""
    if bpy.app.is_job_running("RENDER"):
        return False
    return not (time.time() - STATE["since"] < 2.0 or compositing() or bpy.app.timers.is_registered(chimerafx._after_render))


def check_render_result(name):
    """The Render Result against cfx-render's look on the node's newest capture."""
    path = os.path.join(A.out, "render_result_%s.png" % name)
    bpy.data.images["Render Result"].save_render(path)
    got = read_png(path)
    cap, t = frames.latest_capture(cfx.capture_folder(UID))
    rgba = frames.read_exr(cap)
    expected, _rep = engine.render(LOOK, rgba, paths=cfx.resolved_paths(), workdir=os.path.join(A.out, "expected-" + name), source_size=(W, H))
    d_look = float(np.abs(got[..., :3] - expected[..., :3]).max() * 255)
    d_plain = float(np.abs(got[..., :3] - rgba[..., :3]).mean() * 255)
    return {"max_diff_vs_cfx_render": round(d_look, 3), "mean_diff_vs_plain_frame": round(d_plain, 3), "size": list(got.shape[:2]),
            "capture_time": t, "capture_mean_rgb": [round(float(x), 4) for x in rgba[..., :3].mean(axis=(0, 1))]}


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
        start_f12("f12_started")
        STATE.update(phase="f12_wait", since=time.time())
        return 0.5
    if ph == "f12_wait":
        # The after-render timer bakes, then the compositor runs again: give both a moment.
        if not render_settled():
            return 0.25
        c = check_render_result("after_f12")
        log("f12_render_result", showing_bake=cfx.is_showing_bake(n), status=n.status, bake_info=n.bake_info, **c)
        R["f12_ok"] = c["max_diff_vs_cfx_render"] <= 1.0 and cfx.is_showing_bake(n)
        STATE["first"] = c
        # Another frame: the second render must show it with the look, not the first frame's bake.
        set_world((0.25, 0.5, 1.6))
        start_f12("f12_again_started")
        STATE.update(phase="f12_again_wait", since=time.time())
        return 0.5
    if ph == "f12_again_wait":
        if not render_settled():
            return 0.25
        c = check_render_result("after_f12_again")
        first = STATE["first"]
        new_frame = c["capture_time"] > first["capture_time"] and c["capture_mean_rgb"][2] > c["capture_mean_rgb"][0] and first["capture_mean_rgb"][0] > first["capture_mean_rgb"][2]
        log("f12_again_render_result", showing_bake=cfx.is_showing_bake(n), status=n.status, new_frame=new_frame, **c)
        R["f12_again_ok"] = new_frame and c["max_diff_vs_cfx_render"] <= 1.0 and cfx.is_showing_bake(n)
        # Strength renders the look again on that frame, and the Render Result follows.
        n.strength = 0.5
        STATE.update(phase="strength_wait", since=time.time())
        return 0.3
    if ph == "strength_wait":
        if time.time() - STATE["since"] < 1.5 or compositing() or bpy.app.timers.is_registered(cfx._run_pending):
            return 0.25
        path = os.path.join(A.out, "render_result_strength.png")
        bpy.data.images["Render Result"].save_render(path)
        got = read_png(path)
        rgba = frames.read_exr(frames.latest_capture(cfx.capture_folder(UID))[0])
        expected, _rep = engine.render(LOOK, rgba, paths=cfx.resolved_paths(), workdir=os.path.join(A.out, "expected-strength"),
                                       strength=0.5, source_size=(W, H))
        d = round(float(np.abs(got[..., :3] - expected[..., :3]).max() * 255), 3)
        log("strength_render_result", strength=n.strength, status=n.status, max_diff_vs_cfx_render=d)
        R["strength_ok"] = d <= 1.0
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
