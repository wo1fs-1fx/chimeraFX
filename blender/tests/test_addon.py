"""Headless tests of the ChimeraFX add-on, run inside Blender by tests/blender-addon.test.mjs:

  blender -b --factory-startup --python-exit-code 1 --python blender/tests/test_addon.py -- \
      --repo <project> --look <A.cfxlook> --look2 <B.cfxlook> --out <empty folder>

They render real frames (Workbench, small) through the ChimeraFX node, run cfx-render, and
drive the add-on's server over HTTP. Results go to <out>/results.json and the exit code.
"""
import argparse
import http.client
import json
import os
import sys
import threading
import time
import traceback

import bpy
import numpy as np

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--repo", required=True)
ap.add_argument("--look", required=True)
ap.add_argument("--look2", required=True)
ap.add_argument("--out", required=True)
A = ap.parse_args(argv)

os.environ["CHIMERAFX_ROOT"] = A.repo
os.environ["CHIMERAFX_BLENDER_STORE"] = os.path.join(A.out, "store")
os.environ["CHIMERAFX_BLENDER_CACHE"] = os.path.join(A.out, "cache")
sys.path.insert(0, os.path.join(A.repo, "blender"))

import chimerafx                                        # noqa: E402
from chimerafx import bridge, engine, frames, ops, studio  # noqa: E402
from chimerafx import node as cfx                       # noqa: E402

chimerafx.register()
LOOK = open(A.look, encoding="utf-8").read()
LOOK2 = open(A.look2, encoding="utf-8").read()
W, H = 160, 90
TESTS, RESULTS = [], []


def test(fn):
    TESTS.append(fn)
    return fn


def read_png(path):
    import OpenImageIO as oiio
    inp = oiio.ImageInput.open(path)
    spec = inp.spec()
    px = np.asarray(inp.read_image(oiio.FLOAT), np.float32).reshape(spec.height, spec.width, spec.nchannels)
    inp.close()
    return px


def setup_scene():
    sc = bpy.context.scene
    r = sc.render
    r.engine = "BLENDER_WORKBENCH"
    r.resolution_x, r.resolution_y, r.resolution_percentage = W, H, 100
    r.image_settings.file_format = "PNG"
    r.image_settings.color_depth = "16"
    r.image_settings.color_mode = "RGBA"
    r.use_compositing = True
    sc.display.shading.light = "STUDIO"
    sc.display.shading.color_type = "RANDOM"
    sc.display.shading.background_type = "WORLD"
    sc.world.color = (2.0, 1.1, 0.5)          # above white: the tone mapping has work to do
    sc.view_settings.view_transform = "AgX"
    tree = bpy.data.node_groups.new("Compositor Nodes", "CompositorNodeTree")
    tree.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    sc.compositing_node_group = tree
    tree.nodes.new("CompositorNodeRLayers")
    tree.nodes.new("NodeGroupOutput")
    return sc, tree


def comp(sc):
    tree = sc.compositing_node_group
    rl = next(n for n in tree.nodes if n.bl_idname == "CompositorNodeRLayers")
    go = next(n for n in tree.nodes if n.bl_idname == "NodeGroupOutput")
    fx = next((n for n in tree.nodes if n.bl_idname == cfx.NODE_IDNAME), None)
    return tree, rl, go, fx


def wire(sc, through_node):
    tree, rl, go, fx = comp(sc)
    for l in list(tree.links):
        tree.links.remove(l)
    if through_node:
        tree.links.new(rl.outputs["Image"], fx.inputs[0])
        tree.links.new(fx.outputs[0], go.inputs[0])
    else:
        tree.links.new(rl.outputs["Image"], go.inputs[0])


def render(sc, name):
    path = os.path.join(A.out, name + ".png")
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
    return read_png(path)


def diff8(a, b):
    return float(np.abs(a[..., :3] - b[..., :3]).max() * 255.0)


def mean8(a, b):
    return float(np.abs(a[..., :3] - b[..., :3]).mean() * 255.0)


SC, TREE = setup_scene()


@test
def node_is_added_with_its_group():
    fx = TREE.nodes.new(cfx.NODE_IDNAME)
    assert [s.name for s in fx.inputs] == ["Image"] and [s.name for s in fx.outputs] == ["Image"]
    assert fx.uid and fx.node_tree and fx.node_tree.name.startswith(cfx.GROUP_PREFIX)
    for p in cfx.PARTS:
        assert fx.node_tree.nodes.get(p) is not None, p
    assert fx.tone == "AGX", fx.tone
    assert cfx.bake_image(fx.uid, create=False) is not None
    cap = fx.node_tree.nodes[cfx.N_CAPTURE]
    assert cap.directory.startswith(os.environ["CHIMERAFX_BLENDER_CACHE"]), cap.directory
    assert fx.draw_label() == "ChimeraFX"


@test
def tone_mapping_in_the_node_matches_the_agx_view():
    wire(SC, False)
    ref = render(SC, "ref_agx_view")
    wire(SC, True)
    _, _, _, fx = comp(SC)
    changed = ops.use_standard(SC, fx)
    assert changed and SC.view_settings.view_transform == "Standard" and SC[cfx.SCENE_VIEW_KEY] == "AgX"
    out = render(SC, "node_no_look")
    d = diff8(ref, out)
    assert d <= 1.0, "the node's AgX + Standard differs from the AgX view by %.3f code values" % d
    assert fx.has_capture, "the render left no capture (the after-render handler bakes and records it)"
    assert not cfx.is_showing_bake(fx)
    RESULTS.append(("  agx max diff (8-bit)", round(d, 3)))


@test
def a_look_renders_on_the_frame_exactly_as_cfx_render_does():
    _, _, _, fx = comp(SC)
    cfx.set_look(fx, LOOK, "Look A")
    res = cfx.bake(fx, SC, force=True)
    assert res["ok"] and res["baked"] and not res["preview"], res
    assert cfx.is_showing_bake(fx)
    assert (res["width"], res["height"]) == (W, H)
    before = read_png(os.path.join(A.out, "node_no_look.png"))
    out = render(SC, "node_look_a")
    cap, _t = frames.latest_capture(cfx.capture_folder(fx.uid))
    expected, report = engine.render(LOOK, frames.read_exr(cap), paths=cfx.resolved_paths(),
                                     workdir=os.path.join(A.out, "expected"), source_size=(W, H))
    d = diff8(expected, out)
    assert d <= 1.0, "the compositor's output differs from cfx-render by %.3f code values" % d
    m = mean8(before, out)
    assert m > 2.0, "the look barely changes the frame (%.2f)" % m
    assert fx.draw_label() == "ChimeraFX · Look A"
    RESULTS.append(("  look max diff vs cfx-render (8-bit)", round(d, 3)))
    RESULTS.append(("  cfx-render seconds", report.get("seconds")))


@test
def strength_zero_gives_the_frame_back():
    _, _, _, fx = comp(SC)
    fx.strength = 0.0
    res = cfx.bake(fx, SC)
    assert res["ok"] and res["baked"], res
    img = cfx.bake_image(fx.uid)
    px = np.empty(img.size[0] * img.size[1] * 4, np.float32)
    img.pixels.foreach_get(px)
    baked = px.reshape(img.size[1], img.size[0], 4)[::-1]
    cap, _t = frames.latest_capture(cfx.capture_folder(fx.uid))
    d = diff8(baked, frames.read_exr(cap))
    fx.strength = 1.0
    cfx.bake(fx, SC)
    assert d <= 0.6, "strength 0 still changes the frame by %.3f code values" % d


@test
def a_preview_capture_is_rendered_at_its_size_and_marked():
    _, _, _, fx = comp(SC)
    SC.render.resolution_percentage = 50
    ops._preview["running"] = True            # what Edit Look… does around its render
    try:
        render(SC, "preview_capture")
    finally:
        ops._preview["running"] = False
        SC.render.resolution_percentage = 100
    res = cfx.bake(fx, SC)
    assert res["ok"] and res["baked"] and res["preview"] and (res["width"], res["height"]) == (W // 2, H // 2), res
    assert "preview" in fx.bake_info
    token = bridge.BRIDGE.new_session(SC.name, TREE.name, fx.name, fx.uid)
    payload = studio.init_payload(bridge.BRIDGE.session(token))
    assert payload["info"]["width"] == W and payload["info"]["preview"] == "preview 50%", payload["info"]
    assert payload["image"]["width"] == W // 2 and payload["look"]["name"]
    out = render(SC, "full_after_preview")      # a full render bakes at full size again
    assert "preview" not in fx.bake_info, fx.bake_info
    assert out.shape[:2] == (H, W)


def _http(method, path, token=None, body=None, host=None):
    c = http.client.HTTPConnection("127.0.0.1", bridge.BRIDGE.port, timeout=30)
    headers = {"Host": host or "127.0.0.1:%d" % bridge.BRIDGE.port}
    if token:
        headers[bridge.HEADER] = token
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    c.request(method, path, body=data, headers=headers)
    r = c.getresponse()
    raw = r.read()
    c.close()
    return r.status, r.getheader("Content-Type") or "", raw


def _run_while_pumping(fn):
    """Runs fn in a thread while this (main) thread runs the bridge's queue, as Blender's timer would."""
    box = {}

    def target():
        try:
            box["value"] = fn()
        except BaseException as e:
            box["error"] = e
            box["trace"] = traceback.format_exc()

    t = threading.Thread(target=target)
    t.start()
    t0 = time.time()
    while t.is_alive() and time.time() - t0 < 120:
        bridge.BRIDGE.pump()
        time.sleep(0.01)
    t.join(1)
    if "error" in box:
        raise AssertionError("request thread failed: %s\n%s" % (box["error"], box["trace"]))
    return box.get("value")


@test
def the_studio_server_answers_only_its_window():
    _, _, _, fx = comp(SC)
    studio_dir = cfx.resolved_paths()["studio"]
    assert studio_dir and os.path.isfile(os.path.join(studio_dir, "index.html")), studio_dir
    bridge.BRIDGE.start(studio_dir)
    bridge.BRIDGE.callbacks.update(init=studio.init_payload, apply=studio.apply, render=studio.render)
    token = bridge.BRIDGE.new_session(SC.name, TREE.name, fx.name, fx.uid)
    look2 = json.loads(LOOK2)

    def requests():
        out = {}
        out["index"] = _http("GET", "/studio/index.html")
        out["escape"] = _http("GET", "/studio/../package.json")
        out["no_token"] = _http("GET", "/api/init")
        out["bad_host"] = _http("GET", "/api/init", token, host="evil.example:%d" % bridge.BRIDGE.port)
        out["options"] = _http("OPTIONS", "/api/init", token)
        out["init"] = _http("GET", "/api/init", token)
        init = json.loads(out["init"][2])
        out["image"] = _http("GET", init["image"]["url"], token)
        out["put"] = _http("PUT", "/api/storage?key=gfxr.settings", token, {"value": {"scopes": True, "n": 3}})
        out["get"] = _http("GET", "/api/storage?key=gfxr.settings", token)
        out["get_absent"] = _http("GET", "/api/storage?key=gfxr.userLooks", token)
        out["bad_key"] = _http("PUT", "/api/storage?key=..%2Fevil", token, {"value": 1})
        out["apply"] = _http("POST", "/api/apply", token, {"look": look2, "options": {}})
        out["apply_nothing"] = _http("POST", "/api/apply", token, {"options": {}})
        return out

    out = _run_while_pumping(requests)
    assert out["index"][0] == 200 and out["index"][1].startswith("text/html"), out["index"][:2]
    assert out["escape"][0] == 404
    assert out["no_token"][0] == 403 and b"no longer connected" in out["no_token"][2]
    assert out["bad_host"][0] == 403
    assert out["options"][0] == 403
    assert out["init"][0] == 200, out["init"]
    init = json.loads(out["init"][2])
    assert init["info"]["width"] == W and init["info"]["height"] == H and init["info"]["reedit"] is True
    assert init["look"]["name"] == "Look A"
    w, h = init["image"]["width"], init["image"]["height"]
    assert out["image"][0] == 200 and len(out["image"][2]) == w * h * 4
    assert out["put"][0] == 200 and json.loads(out["get"][2]) == {"value": {"scopes": True, "n": 3}}
    assert json.loads(out["get_absent"][2]) == {"value": None}
    assert os.path.isfile(os.path.join(os.environ["CHIMERAFX_BLENDER_STORE"], "gfxr.settings.json"))
    assert out["bad_key"][0] == 400
    assert out["apply"][0] == 200, out["apply"]
    msg = json.loads(out["apply"][2])["message"]
    assert msg.startswith("Applied “%s”" % look2["name"]), msg
    assert fx.look_name == look2["name"] and json.loads(fx.look_json)["name"] == look2["name"]
    assert cfx.is_showing_bake(fx)
    assert out["apply_nothing"][0] == 400
    last = bridge.BRIDGE.storage_get(studio.LAST_LOOK_KEY)
    assert last and last["name"] == look2["name"]
    # A newer Edit Look… on the same node replaces this window.
    newer = bridge.BRIDGE.new_session(SC.name, TREE.name, fx.name, fx.uid)
    old = _run_while_pumping(lambda: _http("GET", "/api/init", token))
    assert old[0] == 403 and b"no longer connected" in old[2]
    assert _run_while_pumping(lambda: _http("GET", "/api/init", newer))[0] == 200
    RESULTS.append(("  apply message", msg))


@test
def a_removed_node_takes_its_group_and_image_along():
    extra = TREE.nodes.new(cfx.NODE_IDNAME)
    gname, iname = extra.node_tree.name, cfx.BAKE_PREFIX + extra.uid
    assert gname in bpy.data.node_groups and iname in bpy.data.images
    TREE.nodes.remove(extra)
    assert gname not in bpy.data.node_groups, "group left behind"
    assert iname not in bpy.data.images, "bake image left behind"


@test
def a_missing_engine_is_reported_and_the_frame_shown_without_the_look():
    _, _, _, fx = comp(SC)
    empty = os.path.join(A.out, "empty-root")
    os.makedirs(empty, exist_ok=True)
    os.environ["CHIMERAFX_ROOT"] = empty
    try:
        res = cfx.bake(fx, SC, force=True)
    finally:
        os.environ["CHIMERAFX_ROOT"] = A.repo
    assert not res["ok"] and "Missing cfx-render" in res["error"], res
    assert not cfx.is_showing_bake(fx) and fx.status_icon == "ERROR"
    assert cfx.bake(fx, SC, force=True)["ok"]


@test
def a_saved_file_keeps_the_look_and_renders_it_again():
    global SC, TREE
    path = os.path.join(A.out, "saved.blend")
    bpy.ops.wm.save_as_mainfile(filepath=path, check_existing=False)
    bpy.ops.wm.open_mainfile(filepath=path)
    SC = bpy.context.scene
    TREE = SC.compositing_node_group
    _, _, _, fx = comp(SC)
    assert fx is not None and fx.look_json and fx.look_name, "the look was not saved with the file"
    assert not cfx.is_showing_bake(fx), "a reopened file must not show the (blank) bake"
    for p in cfx.PARTS:
        assert fx.node_tree.nodes.get(p) is not None, p
    render(SC, "after_reopen")
    assert cfx.is_showing_bake(fx), "the render after reopening did not bake again"


failed = 0
for fn in TESTS:
    t0 = time.time()
    try:
        fn()
        RESULTS.append(("ok   " + fn.__name__, round(time.time() - t0, 2)))
    except Exception as e:
        failed += 1
        RESULTS.append(("FAIL " + fn.__name__, "%s: %s" % (type(e).__name__, e)))
        RESULTS.append(("     trace", traceback.format_exc().splitlines()[-3:]))
bridge.BRIDGE.stop()
with open(os.path.join(A.out, "results.json"), "w") as f:
    json.dump({"failed": failed, "total": len(TESTS), "results": RESULTS}, f, indent=1, default=str)
for name, v in RESULTS:
    print("%s  %s" % (name, v))
print("ChimeraFX add-on tests: %d of %d failed" % (failed, len(TESTS)))
sys.exit(1 if failed else 0)
