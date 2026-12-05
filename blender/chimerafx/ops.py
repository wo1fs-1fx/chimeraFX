"""The ChimeraFX node's buttons: Edit Look…, Use Standard, and the look menu."""
import json
import os
import time

import bpy
from bpy.props import BoolProperty, StringProperty
from bpy_extras.io_utils import ExportHelper, ImportHelper

from . import frames, studio
from . import node as cfx

_preview = {"running": False}   # a preview render is on: the after-render handler leaves its nodes alone


def preview_running():
    return _preview["running"]


def _context_node(context, tree="", name="", uid=""):
    n = getattr(context, "node", None)
    if n is not None and getattr(n, "bl_idname", "") == cfx.NODE_IDNAME:
        return n
    if tree and name:
        n = cfx.find_node(tree, name, uid)
        if n is not None:
            return n
    space = getattr(context, "space_data", None)
    t = getattr(space, "edit_tree", None)
    n = t.nodes.active if t is not None else None
    return n if n is not None and n.bl_idname == cfx.NODE_IDNAME else None


def use_standard(scene, n=None):
    """Sets the scene's view transform to Standard (ChimeraFX tone-maps itself). The scene's
    Exposure moves into the node, which applies it before its tone mapping. Returns what changed."""
    v = scene.view_settings
    changed = cfx.scene_view_problems(scene)
    if not changed:
        return []
    if v.view_transform != "Standard" and cfx.SCENE_VIEW_KEY not in scene:
        scene[cfx.SCENE_VIEW_KEY] = v.view_transform
    if n is not None and abs(v.exposure) > 1e-6:
        n.exposure = n.exposure + v.exposure
    v.view_transform = "Standard"
    v.look = "None"
    v.exposure = 0.0
    v.gamma = 1.0
    v.use_curve_mapping = False
    return changed


def _apply_preview_settings(scene, prefs):
    """Preview quality for the render Edit Look… starts. Returns what to restore."""
    saved = []

    def put(owner, attr, value):
        old = getattr(owner, attr)
        if old != value:
            saved.append((owner, attr, old))
            setattr(owner, attr, value)

    r = scene.render
    pct = prefs.preview_percentage if prefs else 50
    put(r, "resolution_percentage", max(1, int(round(r.resolution_percentage * pct / 100.0))))
    if prefs is None or prefs.preview_samples == "VIEWPORT":
        if r.engine == "CYCLES" and hasattr(scene, "cycles"):
            c = scene.cycles
            put(c, "samples", c.preview_samples if c.preview_samples > 0 else min(c.samples, 128))
            put(c, "use_adaptive_sampling", c.use_preview_adaptive_sampling)
            if c.use_preview_adaptive_sampling:
                put(c, "adaptive_threshold", c.preview_adaptive_threshold)
        elif r.engine.startswith("BLENDER_EEVEE") and hasattr(scene, "eevee"):
            e = scene.eevee
            put(e, "taa_render_samples", e.taa_samples if e.taa_samples > 0 else min(e.taa_render_samples, 16))
    if not r.use_compositing:
        put(r, "use_compositing", True)
    return saved


def _restore(saved):
    for owner, attr, old in reversed(saved):
        try:
            setattr(owner, attr, old)
        except (AttributeError, ReferenceError, TypeError):
            pass


class CHIMERAFX_OT_edit_look(bpy.types.Operator):
    bl_idname = "chimerafx.edit_look"
    bl_label = "Edit Look"
    bl_options = {"INTERNAL"}

    render: BoolProperty(name="Render First", default=True, options={"SKIP_SAVE"})
    open_studio: BoolProperty(default=True, options={"SKIP_SAVE", "HIDDEN"})
    tree: StringProperty(options={"SKIP_SAVE", "HIDDEN"})
    node: StringProperty(options={"SKIP_SAVE", "HIDDEN"})
    uid: StringProperty(options={"SKIP_SAVE", "HIDDEN"})
    job: StringProperty(options={"SKIP_SAVE", "HIDDEN"})

    @classmethod
    def description(cls, context, props):
        if props.render:
            return ("Render the frame at preview quality (the add-on's preview size and samples), "
                    "then open ChimeraFX Studio on what enters this node")
        return "Open ChimeraFX Studio on the frame this node captured last, without rendering again"

    def _fail(self, message, level="ERROR"):
        self.report({level}, message)
        if self.job:
            studio.finish_render_job(self.job, error=message)
        return {"CANCELLED"}

    def invoke(self, context, event):
        n = _context_node(context, self.tree, self.node, self.uid)
        if n is None:
            return self._fail("No ChimeraFX node to edit.")
        self.tree, self.node, self.uid = n.id_data.name, n.name, n.uid
        scene = cfx.scene_for_node(n)
        cfx.ensure_group(n)
        changed = use_standard(scene, n)
        if changed:
            self.report({"INFO"}, "%s: set to Standard, because ChimeraFX tone-maps the frame itself (Tone: %s)."
                        % (changed[0], n.tone.title()))
        if not self.render:
            if not frames.latest_capture(cfx.capture_folder(n.uid))[0]:
                return self._fail("This node has no frame yet: use Edit Look… to render one.")
            return self._open(context, n, scene)
        if bpy.app.is_job_running("RENDER"):
            return self._fail("Blender is already rendering. Try again when it has finished.")
        if not scene.render.use_compositing:
            self.report({"INFO"}, "Compositing is off in Output Properties › Post Processing: on for this preview only.")
        prefs = cfx.addon_prefs()
        self._scene = scene
        self._saved = _apply_preview_settings(scene, prefs)
        self._t0 = time.time()
        self._state = {"done": False, "cancelled": False}
        self._handlers = (self._on_complete, self._on_cancel)
        bpy.app.handlers.render_complete.append(self._on_complete)
        bpy.app.handlers.render_cancel.append(self._on_cancel)
        _preview["running"] = True
        try:
            result = bpy.ops.render.render("INVOKE_DEFAULT")
        except RuntimeError as e:
            self._cleanup()
            return self._fail("The preview render could not start: %s" % e)
        if "RUNNING_MODAL" not in result and "FINISHED" not in result:
            self._cleanup()
            return self._fail("The preview render could not start.")
        wm = context.window_manager
        self._timer = wm.event_timer_add(0.2, window=context.window)
        wm.modal_handler_add(self)
        return {"RUNNING_MODAL"}

    # Render handlers: they only set flags (they may run outside the main thread).
    def _on_complete(self, *args):
        self._state["done"] = True

    def _on_cancel(self, *args):
        self._state["cancelled"] = True

    def _cleanup(self):
        _preview["running"] = False
        for lst, fn in ((bpy.app.handlers.render_complete, self._on_complete), (bpy.app.handlers.render_cancel, self._on_cancel)):
            if fn in lst:
                lst.remove(fn)
        _restore(getattr(self, "_saved", []))
        self._saved = []

    def modal(self, context, event):
        if event.type != "TIMER":
            return {"PASS_THROUGH"}
        st = self._state
        if not (st["done"] or st["cancelled"]):
            # Fallback when no handler fired: the render job is gone.
            if time.time() - self._t0 < 1.0 or bpy.app.is_job_running("RENDER"):
                return {"PASS_THROUGH"}
            cap = frames.latest_capture(cfx.capture_folder(self.uid))
            st["done" if cap[0] and cap[1] >= self._t0 - 1 else "cancelled"] = True
        context.window_manager.event_timer_remove(self._timer)
        self._cleanup()
        n = cfx.find_node(self.tree, self.node, self.uid)
        if st["cancelled"]:
            return self._fail("Preview render cancelled.", "WARNING")
        if n is None:
            return self._fail("The ChimeraFX node is gone.")
        cap, mtime = frames.latest_capture(cfx.capture_folder(n.uid))
        if not cap or mtime < self._t0 - 1:
            return self._fail("The render didn't reach the ChimeraFX node. Connect its output to the "
                              "Group Output (or a Viewer) and keep Compositing on.")
        cfx.bake(n, self._scene)   # the look, if any, on the new preview frame
        studio.redraw()
        if self.job:
            studio.finish_render_job(self.job)
            return {"FINISHED"}
        if self.open_studio:
            return self._open(context, n, self._scene)
        return {"FINISHED"}

    def _open(self, context, n, scene):
        try:
            url, how = studio.open_studio(n, scene)
        except Exception as e:
            return self._fail(str(e))
        self.report({"INFO"}, "ChimeraFX Studio is open (%s). Apply sends the look back to “%s”." % (how, n.label or n.name))
        return {"FINISHED"}


class CHIMERAFX_OT_use_standard_view(bpy.types.Operator):
    bl_idname = "chimerafx.use_standard_view"
    bl_label = "Use Standard View Transform"
    bl_description = ("Set the scene's view transform to Standard, with no look, exposure, gamma or curves: "
                      "the ChimeraFX node tone-maps the frame itself (its Tone setting)")
    bl_options = {"REGISTER", "UNDO", "INTERNAL"}

    def execute(self, context):
        n = _context_node(context)
        changed = use_standard(context.scene, n)
        if changed:
            self.report({"INFO"}, "Scene view transform set to Standard (was: %s)." % "; ".join(changed))
        return {"FINISHED"}


class CHIMERAFX_OT_clear_look(bpy.types.Operator):
    bl_idname = "chimerafx.clear_look"
    bl_label = "Clear Look"
    bl_description = "Remove the look from this node: it shows the tone-mapped frame only"
    bl_options = {"REGISTER", "UNDO", "INTERNAL"}

    def execute(self, context):
        n = _context_node(context)
        if n is None:
            return {"CANCELLED"}
        cfx.set_look(n, "", "")
        cfx.bake(n)
        return {"FINISHED"}


class CHIMERAFX_OT_load_look(bpy.types.Operator, ImportHelper):
    bl_idname = "chimerafx.load_look"
    bl_label = "Load Look"
    bl_description = "Load a look exported from ChimeraFX Studio (.cfxlook) into this node"
    bl_options = {"REGISTER", "UNDO", "INTERNAL"}

    filename_ext = ".cfxlook"
    filter_glob: StringProperty(default="*.cfxlook;*.gfxrlook;*.json", options={"HIDDEN"})

    def invoke(self, context, event):
        n = _context_node(context)
        if n is None:
            self.report({"ERROR"}, "No ChimeraFX node.")
            return {"CANCELLED"}
        self._ref = (n.id_data.name, n.name, n.uid)
        return ImportHelper.invoke(self, context, event)

    def execute(self, context):
        ref = getattr(self, "_ref", None)
        n = cfx.find_node(*ref) if ref else _context_node(context)
        if n is None:
            self.report({"ERROR"}, "No ChimeraFX node.")
            return {"CANCELLED"}
        try:
            with open(self.filepath, "r", encoding="utf-8") as f:
                text = f.read()
            data = json.loads(text)
        except (OSError, ValueError) as e:
            self.report({"ERROR"}, "Can't read %s: %s" % (os.path.basename(self.filepath), e))
            return {"CANCELLED"}
        if not isinstance(data, dict) or not ("passes" in data or "tools" in data or "format" in data):
            self.report({"ERROR"}, "%s is not a ChimeraFX look." % os.path.basename(self.filepath))
            return {"CANCELLED"}
        name = str(data.get("name") or os.path.splitext(os.path.basename(self.filepath))[0])
        cfx.set_look(n, text, name)
        res = cfx.bake(n, force=True)
        self.report({"INFO"} if res.get("ok") else {"ERROR"}, "“%s”: %s" % (name, res.get("message")))
        return {"FINISHED"}


class CHIMERAFX_OT_export_look(bpy.types.Operator, ExportHelper):
    bl_idname = "chimerafx.export_look"
    bl_label = "Export Look"
    bl_description = "Save this node's look as a .cfxlook file (for Photoshop, After Effects or another node)"
    bl_options = {"REGISTER", "INTERNAL"}

    filename_ext = ".cfxlook"
    filter_glob: StringProperty(default="*.cfxlook", options={"HIDDEN"})

    @classmethod
    def poll(cls, context):
        n = _context_node(context)
        return n is not None and bool(n.look_json)

    def invoke(self, context, event):
        n = _context_node(context)
        self._text = n.look_json if n else ""
        self.filepath = bpy.path.clean_name(n.look_name or "Look") + self.filename_ext if n else "Look.cfxlook"
        return ExportHelper.invoke(self, context, event)

    def execute(self, context):
        text = getattr(self, "_text", "") or (_context_node(context).look_json if _context_node(context) else "")
        if not text:
            return {"CANCELLED"}
        with open(self.filepath, "w", encoding="utf-8") as f:
            f.write(text)
        self.report({"INFO"}, "Saved %s" % os.path.basename(self.filepath))
        return {"FINISHED"}


class CHIMERAFX_MT_node_look(bpy.types.Menu):
    bl_idname = "CHIMERAFX_MT_node_look"
    bl_label = "Look"

    def draw(self, context):
        layout = self.layout
        layout.operator("chimerafx.edit_look", text="Edit Look… (render first)", icon="SHADING_RENDERED").render = True
        layout.operator("chimerafx.edit_look", text="Edit Look on the Last Frame…", icon="IMAGE_DATA").render = False
        layout.separator()
        layout.operator("chimerafx.load_look", text="Load Look…", icon="FILEBROWSER")
        layout.operator("chimerafx.export_look", text="Export Look…", icon="EXPORT")
        layout.separator()
        layout.operator("chimerafx.clear_look", text="Clear Look", icon="X")


def draw_add_menu(self, context):
    space = getattr(context, "space_data", None)
    if getattr(space, "tree_type", "") != "CompositorNodeTree":
        return
    self.layout.separator()
    op = self.layout.operator("node.add_node", text="ChimeraFX", icon="COLOR")
    op.type = cfx.NODE_IDNAME
    op.use_transform = True


CLASSES = (
    CHIMERAFX_OT_edit_look,
    CHIMERAFX_OT_use_standard_view,
    CHIMERAFX_OT_clear_look,
    CHIMERAFX_OT_load_look,
    CHIMERAFX_OT_export_look,
    CHIMERAFX_MT_node_look,
)
