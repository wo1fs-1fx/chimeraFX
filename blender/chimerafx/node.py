"""The ChimeraFX compositor node.

Blender's compositor only runs its own nodes, so ChimeraFX can't work on the pixels live the
way Glare does. The node is a group of Blender nodes (a CompositorNodeCustomGroup) that:

1. tone-maps its input to display values (AgX, Filmic…), as the view transform would;
2. captures that frame to an EXR whenever Blender renders (a File Output inside the group);
3. shows the frame with the look, which cfx-render rendered from the last capture (an Image
   node), or the frame without the look until then (a Switch);
4. hands the result back as scene-linear sRGB, for the scene's Standard view transform: the
   scene must not tone-map a second time (the node offers to set Standard).

    Group Input ─ Exposure ─ To Display ─┬─ Capture (File Output, EXR)
                                         └─ Switch: Off
    Bake (Image) ─ Fit (to render size) ─── Switch: On
    Switch ─ To Linear ─ Group Output

The look is stored in the node (saved with the .blend). The pixels of the bake are not: after
opening a file, a node shows its frame without the look until the next render (or until the
capture left in the cache folder is rendered again on load).
"""
import hashlib
import os
import uuid

import bpy
import numpy as np
from bpy.props import BoolProperty, EnumProperty, FloatProperty, StringProperty

from . import engine, frames, paths

NODE_IDNAME = "CompositorNodeChimeraFX"
GROUP_PREFIX = ".ChimeraFX "
BAKE_PREFIX = ".ChimeraFX bake "

N_INPUT, N_OUTPUT = "Group Input", "Group Output"
N_EXPOSURE, N_TO_DISPLAY, N_CAPTURE = "CFX Exposure", "CFX To Display", "CFX Capture"
N_BAKE, N_FIT, N_SWITCH, N_TO_LINEAR = "CFX Bake", "CFX Fit", "CFX Switch", "CFX To Linear"
PARTS = (N_INPUT, N_OUTPUT, N_EXPOSURE, N_TO_DISPLAY, N_CAPTURE, N_BAKE, N_FIT, N_SWITCH, N_TO_LINEAR)

# identifier, label, description, colour space of the display values, the view transform it replaces
TONES = (
    ("AGX", "AgX", "Tone-map like Blender's AgX view transform (AgX Base, sRGB display)", "AgX Base sRGB", "AgX"),
    ("FILMIC", "Filmic", "Tone-map like the Filmic view transform", "Filmic sRGB", "Filmic"),
    ("KHRONOS", "Khronos PBR Neutral", "Tone-map like the Khronos PBR Neutral view transform", "Khronos PBR Neutral sRGB", "Khronos PBR Neutral"),
    ("STANDARD", "Standard", "No tone mapping: the render's values as sRGB, clipped at white", "sRGB", "Standard"),
)
TONE_SPACE = {t[0]: t[3] for t in TONES}
VIEW_TO_TONE = {t[4]: t[0] for t in TONES}
SCENE_VIEW_KEY = "chimerafx_view_transform"   # the view transform the scene had before "Use Standard"

# uid -> what the bake image holds now (capture, look, strength, size). Session memory only:
# the image's pixels aren't saved with the .blend.
_baked = {}


# --- helpers --------------------------------------------------------------------------

def addon_prefs():
    try:
        return bpy.context.preferences.addons[__package__].preferences
    except (KeyError, AttributeError):
        return None


def resolved_paths():
    prefs = addon_prefs()
    return paths.resolve(prefs.project_root if prefs else "")


def capture_folder(uid, create=True):
    return paths.cache_dir(uid, "capture", create=create)


def work_folder(uid):
    return paths.cache_dir(uid, "work")


def look_hash(text):
    return hashlib.sha1((text or "").encode("utf-8")).hexdigest()[:16]


def final_size(scene):
    """The render's size in pixels, as Blender computes it."""
    r = scene.render
    return (r.resolution_x * r.resolution_percentage // 100, r.resolution_y * r.resolution_percentage // 100)


def default_tone(scene):
    """The tone mapping the scene used before "Use Standard" set it to Standard, else the one it
    uses now (AgX for a view transform the node doesn't offer)."""
    if scene is None:
        return "AGX"
    view = scene.get(SCENE_VIEW_KEY) or scene.view_settings.view_transform
    return VIEW_TO_TONE.get(str(view), "AGX")


def iter_nodes():
    """Every ChimeraFX node in every compositor node tree."""
    for ng in bpy.data.node_groups:
        if ng.bl_idname != "CompositorNodeTree" or ng.name.startswith(GROUP_PREFIX):
            continue
        for n in ng.nodes:
            if n.bl_idname == NODE_IDNAME:
                yield n


def _tree_uses(tree, target, seen=None):
    if tree is None:
        return False
    if tree == target:
        return True
    seen = seen or set()
    if tree.name in seen:
        return False
    seen.add(tree.name)
    for n in tree.nodes:
        sub = getattr(n, "node_tree", None)
        if sub is not None and n.bl_idname != NODE_IDNAME and _tree_uses(sub, target, seen):
            return True
    return False


def scene_for_node(node):
    tree = node.id_data
    for sc in bpy.data.scenes:
        if getattr(sc, "compositing_node_group", None) == tree:
            return sc
    for sc in bpy.data.scenes:
        if _tree_uses(getattr(sc, "compositing_node_group", None), tree):
            return sc
    return bpy.context.scene


def find_node(tree_name, node_name, uid=""):
    ng = bpy.data.node_groups.get(tree_name)
    n = ng.nodes.get(node_name) if ng else None
    if n is not None and n.bl_idname == NODE_IDNAME and (not uid or n.uid == uid):
        return n
    if uid:   # renamed, or moved into another tree
        for n in iter_nodes():
            if n.uid == uid:
                return n
    return None


# --- the group --------------------------------------------------------------------------

def bake_image(uid, create=True):
    name = BAKE_PREFIX + uid
    img = bpy.data.images.get(name)
    if img is None and create:
        img = bpy.data.images.new(name, 1, 1, alpha=True, float_buffer=True)
        img.pixels.foreach_set(np.zeros(4, np.float32))
    if img is not None:
        if img.colorspace_settings.name != "Non-Color":
            img.colorspace_settings.name = "Non-Color"   # display values pass through untouched
        if img.alpha_mode != "PREMUL":
            img.alpha_mode = "PREMUL"
    return img


def _menu(node, socket, value):
    s = node.inputs.get(socket)
    if s is not None and s.default_value != value:
        s.default_value = value


def build_group(node):
    """A fresh internal group for `node` (its own capture folder and bake image)."""
    ng = bpy.data.node_groups.new(GROUP_PREFIX + node.uid[:8], "CompositorNodeTree")
    ng.interface.new_socket("Image", in_out="INPUT", socket_type="NodeSocketColor")
    ng.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    N, L = ng.nodes, ng.links

    def add(idname, name, x, y):
        n = N.new(idname)
        n.name = n.label = name
        n.location = (x, y)
        return n

    gi = add("NodeGroupInput", N_INPUT, -900, 0)
    exp = add("CompositorNodeExposure", N_EXPOSURE, -700, 0)
    to_disp = add("CompositorNodeConvertColorSpace", N_TO_DISPLAY, -500, 0)
    to_disp.from_color_space = "scene_linear"
    to_disp.to_color_space = TONE_SPACE.get(node.tone, "AgX Base sRGB")
    cap = add("CompositorNodeOutputFile", N_CAPTURE, -250, 250)
    cap.format.media_type = "IMAGE"
    cap.format.file_format = "OPEN_EXR"
    cap.format.color_depth = "32"
    cap.format.exr_codec = "ZIP"
    cap.directory = capture_folder(node.uid) + os.sep
    cap.file_name = frames.CAPTURE_PREFIX
    cap.file_output_items.new("RGBA", "Image")
    bake = add("CompositorNodeImage", N_BAKE, -500, -300)
    bake.image = bake_image(node.uid)
    fit = add("CompositorNodeScale", N_FIT, -250, -300)
    _menu(fit, "Type", "Render Size")
    _menu(fit, "Frame Type", "Stretch")
    sw = add("CompositorNodeSwitch", N_SWITCH, 0, 0)
    sw.inputs["Switch"].default_value = False
    to_lin = add("CompositorNodeConvertColorSpace", N_TO_LINEAR, 200, 0)
    to_lin.from_color_space = "sRGB"
    to_lin.to_color_space = "scene_linear"
    go = add("NodeGroupOutput", N_OUTPUT, 420, 0)

    L.new(gi.outputs[0], exp.inputs["Image"])
    L.new(exp.outputs[0], to_disp.inputs[0])
    L.new(to_disp.outputs[0], cap.inputs["Image"])
    L.new(to_disp.outputs[0], sw.inputs["Off"])
    L.new(bake.outputs["Image"], fit.inputs["Image"])
    L.new(fit.outputs[0], sw.inputs["On"])
    L.new(sw.outputs[0], to_lin.inputs[0])
    L.new(to_lin.outputs[0], go.inputs[0])
    exp.inputs["Exposure"].default_value = node.exposure
    return ng


def ensure_group(node):
    """Rebuilds a missing or damaged group and points the capture at this machine's cache folder."""
    if not node.uid:
        node.uid = uuid.uuid4().hex
    ng = node.node_tree
    if ng is None or any(ng.nodes.get(p) is None for p in PARTS):
        old = ng
        node.node_tree = build_group(node)
        if old is not None and old.users == 0:
            bpy.data.node_groups.remove(old)
        return node.node_tree
    want = capture_folder(node.uid) + os.sep
    cap = ng.nodes[N_CAPTURE]
    if cap.directory != want:
        cap.directory = want
    bake = ng.nodes[N_BAKE]
    if bake.image is None or bake.image.name != BAKE_PREFIX + node.uid:
        bake.image = bake_image(node.uid)
    return ng


def part(node, name):
    ng = node.node_tree
    return ng.nodes.get(name) if ng else None


def set_switch(node, on):
    sw = part(node, N_SWITCH)
    if sw is not None and sw.inputs["Switch"].default_value != bool(on):
        sw.inputs["Switch"].default_value = bool(on)


def is_showing_bake(node):
    sw = part(node, N_SWITCH)
    return bool(sw and sw.inputs["Switch"].default_value)


def _refresh(node):
    """Makes the compositor run again after the bake image's pixels changed. The image is tagged
    as changed too: the GPU compositor keeps its own copy of an image until then, so without it
    every render after a session's first showed the first render's look (Blender 5.2, until 0.2.11)."""
    bake = part(node, N_BAKE)
    if bake is not None and bake.image is not None:
        bake.image.update_tag()
        bake.image = bake.image
    if node.node_tree:
        node.node_tree.update_tag()
    node.id_data.update_tag()


# --- baking ---------------------------------------------------------------------------

def forget_bakes():
    _baked.clear()


def baked_key(node):
    return _baked.get(node.uid)


def bake(node, scene=None, force=False):
    """Renders the node's look on its last capture with cfx-render and shows it. Main thread.
    Returns { ok, baked, message, width, height, preview, seconds, error }."""
    scene = scene or scene_for_node(node)
    ensure_group(node)
    cap, mtime = frames.latest_capture(capture_folder(node.uid))
    node.has_capture = bool(cap)
    if not node.look_json:
        set_switch(node, False)
        return _status(node, "No look yet. Edit Look… opens ChimeraFX Studio.", "INFO", ok=True)
    if not cap:
        set_switch(node, False)
        return _status(node, "Render (F12) to see the look.", "INFO", ok=True)
    full = final_size(scene)
    key = "%s|%r|%s|%.5f|%dx%d" % (os.path.basename(cap), mtime, look_hash(node.look_json), node.strength, full[0], full[1])
    img = bake_image(node.uid)
    if not force and _baked.get(node.uid) == key and img is not None and img.size[0] > 1:
        set_switch(node, node.show_look)
        return {"ok": True, "baked": False, "message": node.status}
    try:
        rgba = frames.read_exr(cap)
        out, report = engine.render(node.look_json, rgba, paths=resolved_paths(), workdir=work_folder(node.uid),
                                    strength=node.strength, source_size=full)
    except (engine.EngineError, frames.FrameError, OSError) as e:
        _baked.pop(node.uid, None)
        set_switch(node, False)
        return _status(node, str(e), "ERROR", ok=False)
    h, w = out.shape[:2]
    if tuple(img.size) != (w, h):
        img.scale(w, h)
    img.pixels.foreach_set(np.ascontiguousarray(out[::-1]).ravel())
    img.update()
    _baked[node.uid] = key
    set_switch(node, node.show_look)
    _refresh(node)
    preview = (w, h) != tuple(full)
    node.bake_info = "%d × %d%s" % (w, h, " preview" if preview else "")
    secs = report.get("seconds", 0)
    if preview:
        msg = "Look shown on the %d × %d preview. Render (F12) for full size." % (w, h)
    else:
        msg = "Look rendered on the %d × %d frame in %.1f s." % (w, h, secs)
    res = _status(node, msg, "CHECKMARK", ok=True)
    res.update({"baked": True, "width": w, "height": h, "preview": preview, "seconds": secs,
                "warnings": [str(x) for x in report.get("warnings", [])]})
    return res


def _status(node, text, icon, ok):
    if node.status != text:
        node.status = text
    if node.status_icon != icon:
        node.status_icon = icon
    return {"ok": ok, "baked": False, "message": text, "error": "" if ok else text}


def set_look(node, look_text, name):
    node.look_json = look_text or ""
    node.look_name = name or ("Look" if look_text else "")
    _baked.pop(node.uid, None)


def mark_capture_stale(node, why):
    """The capture no longer matches the node's settings (tone, exposure): show the frame
    without the look until the next render."""
    _baked.pop(node.uid, None)
    set_switch(node, False)
    if node.look_json:
        _status(node, why + ": render again (F12) to update the look.", "INFO", ok=True)


# --- scheduled re-bakes (Strength) ----------------------------------------------------

_pending = set()


def _run_pending():
    todo = list(_pending)
    _pending.clear()
    for tree_name, node_name, uid in todo:
        n = find_node(tree_name, node_name, uid)
        if n is not None:
            bake(n)
    return None


def schedule_bake(node, delay=0.3):
    _pending.add((node.id_data.name, node.name, node.uid))
    if not bpy.app.timers.is_registered(_run_pending):
        bpy.app.timers.register(_run_pending, first_interval=delay)


# --- property updates -----------------------------------------------------------------

def _on_strength(self, context):
    if self.look_json and self.has_capture:
        schedule_bake(self)


def _on_tone(self, context):
    n = part(self, N_TO_DISPLAY)
    if n is not None:
        n.to_color_space = TONE_SPACE.get(self.tone, "AgX Base sRGB")
    mark_capture_stale(self, "Tone changed")


def _on_exposure(self, context):
    n = part(self, N_EXPOSURE)
    if n is not None:
        n.inputs["Exposure"].default_value = self.exposure
    mark_capture_stale(self, "Exposure changed")


def _on_show(self, context):
    set_switch(self, self.show_look and _baked.get(self.uid) is not None)


# --- the node -------------------------------------------------------------------------

class ChimeraFXNode(bpy.types.CompositorNodeCustomGroup):
    """A ChimeraFX look, edited in ChimeraFX Studio and rendered on the frame by ChimeraFX's engine"""
    bl_idname = NODE_IDNAME
    bl_label = "ChimeraFX"
    bl_icon = "COLOR"
    bl_width_default = 230
    bl_width_min = 190

    uid: StringProperty(options={"HIDDEN"})
    look_json: StringProperty(options={"HIDDEN"})
    look_name: StringProperty(name="Look", description="The look stored in this node")
    strength: FloatProperty(
        name="Strength", description="Multiplies the look's own Strength (re-renders the look on the last frame)",
        default=1.0, min=0.0, max=1.0, subtype="FACTOR", update=_on_strength)
    tone: EnumProperty(
        name="Tone", description="How the render is tone-mapped before the look (the scene's view transform must be Standard)",
        items=[t[:3] for t in TONES], default="AGX", update=_on_tone)
    exposure: FloatProperty(
        name="Exposure", description="Exposure before the tone mapping, in stops (like the view transform's Exposure)",
        default=0.0, soft_min=-10.0, soft_max=10.0, update=_on_exposure)
    show_look: BoolProperty(
        name="Show Look", description="Show the frame with the look (off: tone-mapped only)", default=True, update=_on_show)
    status: StringProperty(options={"HIDDEN"})
    status_icon: StringProperty(options={"HIDDEN"}, default="INFO")
    bake_info: StringProperty(options={"HIDDEN"})
    has_capture: BoolProperty(options={"HIDDEN"})

    @classmethod
    def poll(cls, ntree):
        return ntree.bl_idname == "CompositorNodeTree"

    def init(self, context):
        self.uid = uuid.uuid4().hex
        self.tone = default_tone(getattr(context, "scene", None))
        self.node_tree = build_group(self)
        self.status = "No look yet. Edit Look… opens ChimeraFX Studio."

    def copy(self, node):
        # A duplicate gets its own group, capture folder and bake image; the look comes along.
        self.uid = uuid.uuid4().hex
        self.node_tree = build_group(self)
        self.has_capture = False
        self.bake_info = ""
        self.status = "Render (F12) to see the look." if self.look_json else "No look yet. Edit Look… opens ChimeraFX Studio."
        self.status_icon = "INFO"

    def free(self):
        # The group and the bake image are this node's own (a group made from Python also
        # carries an extra user until the file is reloaded, so user counts can't tell). Keep
        # them only if another ChimeraFX node still uses them.
        ng = self.node_tree
        img = bpy.data.images.get(BAKE_PREFIX + self.uid) if self.uid else None
        _baked.pop(self.uid, None)
        me = self.as_pointer()
        others = [n for n in iter_nodes() if n.as_pointer() != me]
        if ng is not None and not any(o.node_tree == ng for o in others):
            try:
                bpy.data.node_groups.remove(ng)
            except (ReferenceError, RuntimeError):
                pass
        if img is not None and not any(o.uid == self.uid for o in others):
            try:
                bpy.data.images.remove(img)
            except (ReferenceError, RuntimeError):
                pass

    def draw_label(self):
        return "ChimeraFX · " + self.look_name if self.look_name else "ChimeraFX"

    def draw_buttons(self, context, layout):
        layout.context_pointer_set("node", self)
        col = layout.column(align=True)
        row = col.row(align=True)
        row.scale_y = 1.35
        op = row.operator("chimerafx.edit_look", text="Edit Look…", icon="SHADING_RENDERED")
        op.render = True
        if self.has_capture:
            sub = row.row(align=True)
            op = sub.operator("chimerafx.edit_look", text="", icon="IMAGE_DATA")
            op.render = False
        row = col.row(align=True)
        row.label(text=self.look_name or "No look", icon="COLOR" if self.look_name else "DOT")
        row.menu("CHIMERAFX_MT_node_look", text="", icon="DOWNARROW_HLT")
        col = layout.column(align=True)
        col.prop(self, "strength")
        row = layout.row(align=True)
        row.prop(self, "tone", text="")
        row.prop(self, "show_look", text="", icon="HIDE_OFF" if self.show_look else "HIDE_ON")
        _draw_view_warning(context, layout)
        if self.status:
            box = layout.box()
            box.scale_y = 0.8
            _wrap(box, self.status, self.status_icon if self.status_icon in ("INFO", "ERROR", "CHECKMARK") else "INFO", WRAP)

    def draw_buttons_ext(self, context, layout):
        self.draw_buttons(context, layout)
        layout.prop(self, "exposure")
        col = layout.column(align=True)
        col.label(text="Frame: " + (self.bake_info or "not rendered yet"))
        if self.uid:
            col.label(text="Cache: " + capture_folder(self.uid, create=False))


def scene_view_problems(scene):
    """What in the scene's colour management would tone-map or grade the frame a second time."""
    v = scene.view_settings
    out = []
    if v.view_transform != "Standard":
        out.append("View Transform is %s" % v.view_transform)
    if v.look not in ("None", ""):
        out.append("Look is %s" % v.look)
    if abs(v.exposure) > 1e-6:
        out.append("Exposure is %.2f" % v.exposure)
    if abs(v.gamma - 1.0) > 1e-6:
        out.append("Gamma is %.2f" % v.gamma)
    if v.use_curve_mapping:
        out.append("Curves are on")
    return out


def _draw_view_warning(context, layout):
    scene = context.scene
    probs = scene_view_problems(scene) if scene else []
    if not probs:
        return
    box = layout.box()
    box.alert = True
    _wrap(box, probs[0] + ". ChimeraFX tone-maps the frame itself: use Standard.", "ERROR", WRAP)
    box.operator("chimerafx.use_standard_view", text="Use Standard", icon="CHECKMARK")


# Characters per line in the node's message boxes: Blender's text gets relatively wider when the
# editor is zoomed out, so this leaves room at every zoom (checked in Blender 5.2.2).
WRAP = 27


def _wrap(layout, text, icon, width):
    words, line, first = text.split(), "", True
    col = layout.column(align=True)
    for w in words:
        if line and len(line) + 1 + len(w) > width:
            col.label(text=line, icon=icon if first else "BLANK1")
            line, first = w, False
        else:
            line = (line + " " + w).strip()
    if line:
        col.label(text=line, icon=icon if first else "BLANK1")


CLASSES = (ChimeraFXNode,)
