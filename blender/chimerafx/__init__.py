"""ChimeraFX for Blender: ChimeraFX looks as a compositor node (docs/BLENDER.md).

Add › Filter › ChimeraFX puts the node in the compositor. Edit Look… renders the frame at
preview quality and opens ChimeraFX Studio on what enters the node; Apply in the Studio
stores the look in the node and cfx-render renders it on the frame. After every render
(F12) the node renders its look again on the new frame.
"""
import bpy
from bpy.app.handlers import persistent
from bpy.props import EnumProperty, IntProperty, StringProperty

from . import bridge, engine, ops, paths
from . import node as cfx


class ChimeraFXPreferences(bpy.types.AddonPreferences):
    bl_idname = __package__

    preview_percentage: IntProperty(
        name="Preview Size", description="Edit Look… renders at this share of the render's size",
        default=50, min=5, max=100, subtype="PERCENTAGE")
    preview_samples: EnumProperty(
        name="Preview Samples", description="Samples for the render Edit Look… starts",
        items=[("VIEWPORT", "Viewport Samples", "The scene's viewport samples (and Cycles' viewport noise threshold)"),
               ("RENDER", "Render Samples", "The scene's full render samples")],
        default="VIEWPORT")
    studio_window: EnumProperty(
        name="Open Studio In", description="Where ChimeraFX Studio opens",
        items=[("APP", "App Window", "Its own window, without tabs or address bar (Chrome, Edge or Brave; else the default browser)"),
               ("BROWSER", "Browser Tab", "A tab of the default browser")],
        default="APP")
    project_root: StringProperty(
        name="ChimeraFX Project Folder", subtype="DIR_PATH",
        description="Use cfx-render, the engine and the Studio from a ChimeraFX checkout (built with npm run build "
                    "and npm run native:build) instead of the copies bundled with the add-on")

    def draw(self, context):
        layout = self.layout
        layout.use_property_split = True
        col = layout.column()
        col.prop(self, "preview_percentage")
        col.prop(self, "preview_samples")
        col.prop(self, "studio_window")
        col.prop(self, "project_root")
        p = paths.resolve(self.project_root)
        box = layout.box()
        col = box.column(align=True)
        for kind, label in (("studio", "Studio"), ("cli", "cfx-render"), ("engine", "Engine"), ("bridge", "Bridge")):
            where = p.get(kind)
            col.label(text="%s: %s" % (label, (where + "  (" + p["from"].get(kind, "") + ")") if where else "missing"),
                      icon="CHECKMARK" if where else "ERROR")
        why = engine.check(p)
        if why:
            box.label(text=why, icon="ERROR")
        col = box.column(align=True)
        col.label(text="My Looks: " + paths.store_dir(create=False), icon="FILE_FOLDER")
        col.label(text="Frame cache: " + paths.cache_dir(create=False), icon="FILE_FOLDER")
        if bridge.BRIDGE.running():
            col.label(text="Studio server: http://127.0.0.1:%d" % bridge.BRIDGE.port, icon="URL")


# --- handlers -----------------------------------------------------------------------------

_after = {"scenes": set()}


def _after_render():
    names = list(_after["scenes"])
    _after["scenes"].clear()
    for n in list(cfx.iter_nodes()):
        sc = cfx.scene_for_node(n)
        if sc is not None and sc.name in names:
            cfx.bake(n, sc)
    return None


@persistent
def _on_render_complete(scene, *args):
    # The preview render of Edit Look… bakes its node itself, after restoring the settings.
    if ops.preview_running():
        return
    _after["scenes"].add(scene.name)
    if bpy.app.background:
        _after_render()
    elif not bpy.app.timers.is_registered(_after_render):
        bpy.app.timers.register(_after_render, first_interval=0.0)


@persistent
def _on_load(*args):
    # A loaded file's bake images are blank (their pixels aren't saved): show the frame without
    # the look until the next render, and point every capture at this machine's cache folder.
    cfx.forget_bakes()
    for n in list(cfx.iter_nodes()):
        try:
            cfx.ensure_group(n)
            cfx.set_switch(n, False)
            n.has_capture = False
            if n.look_json:
                n.status = "Render (F12) to see the look."
                n.status_icon = "INFO"
        except Exception as e:   # never let one damaged node stop a file from opening
            print("ChimeraFX: could not prepare node %s: %s" % (n.name, e))


CLASSES = (ChimeraFXPreferences,) + cfx.CLASSES + ops.CLASSES


def register():
    for c in CLASSES:
        bpy.utils.register_class(c)
    bpy.types.NODE_MT_category_compositor_filter.append(ops.draw_add_menu)
    bpy.app.handlers.render_complete.append(_on_render_complete)
    bpy.app.handlers.load_post.append(_on_load)


def unregister():
    bridge.BRIDGE.stop()
    for lst, fn in ((bpy.app.handlers.render_complete, _on_render_complete), (bpy.app.handlers.load_post, _on_load)):
        if fn in lst:
            lst.remove(fn)
    try:
        bpy.types.NODE_MT_category_compositor_filter.remove(ops.draw_add_menu)
    except (AttributeError, ValueError):
        pass
    for c in reversed(CLASSES):
        bpy.utils.unregister_class(c)
