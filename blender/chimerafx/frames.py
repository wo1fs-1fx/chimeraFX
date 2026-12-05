"""Pixels: the frames a ChimeraFX node captures, the .cfxraw files cfx-render reads and
writes, and the RGBA8 preview the Studio shows.

Every array here is float32 (height, width, 4), top row first, premultiplied alpha, holding
display-referred values (0..1): what the node's tone mapping (AgX…) makes of the render.
Nothing here touches bpy, so it runs in any thread.
"""
import glob
import os
import struct

import numpy as np

CAPTURE_PREFIX = "capture_"
CFXRAW_MAGIC = b"CFXRAW1\0"
FLAG_ARGB, FLAG_PREMULTIPLIED, FLAG_LINEAR = 1, 2, 4
STUDIO_MAX_EDGE = 1600   # like the Photoshop plugin's preview proxy


class FrameError(Exception):
    pass


# --- captures ---------------------------------------------------------------------------

def latest_capture(folder):
    """(path, mtime) of the newest capture in `folder`, or (None, 0)."""
    best, best_t = None, 0.0
    for p in glob.glob(os.path.join(folder, CAPTURE_PREFIX + "*.exr")):
        try:
            t = os.path.getmtime(p)
        except OSError:
            continue
        if t > best_t:
            best, best_t = p, t
    return best, best_t


def read_exr(path):
    """An EXR (as the node's File Output writes it) -> float32 (h, w, 4), top row first."""
    import OpenImageIO as oiio   # bundled with Blender

    inp = oiio.ImageInput.open(path)
    if inp is None:
        raise FrameError("Can't read %s: %s" % (path, oiio.geterror()))
    try:
        spec = inp.spec()
        data = inp.read_image(oiio.FLOAT)
    finally:
        inp.close()
    if data is None:
        raise FrameError("Can't read the pixels of %s" % path)
    arr = np.asarray(data, dtype=np.float32).reshape(spec.height, spec.width, spec.nchannels)
    names = [str(n).split(".")[-1].upper() for n in spec.channelnames]
    out = np.zeros((spec.height, spec.width, 4), np.float32)
    out[..., 3] = 1.0
    for i, ch in enumerate("RGBA"):
        if ch in names:
            out[..., i] = arr[..., names.index(ch)]
        elif ch != "A" and i < spec.nchannels:
            out[..., i] = arr[..., i]
    return np.nan_to_num(out, nan=0.0, posinf=1.0, neginf=0.0)


# --- .cfxraw (native/README.md) -----------------------------------------------------------

def write_cfxraw(path, rgba, depth=16, premultiplied=True, linear=False):
    """Writes rgba (float32 (h, w, 4), top row first) as a .cfxraw frame (16-bit: full scale 32768)."""
    h, w = rgba.shape[:2]
    if depth == 16:
        full = 32768
        data = np.clip(np.rint(rgba * full), 0, full).astype("<u2")
    elif depth == 8:
        full = 255
        data = np.clip(np.rint(rgba * full), 0, full).astype(np.uint8)
    elif depth == 32:
        full = 1
        data = rgba.astype("<f4")
    else:
        raise ValueError("depth must be 8, 16 or 32")
    flags = (FLAG_PREMULTIPLIED if premultiplied else 0) | (FLAG_LINEAR if linear else 0)
    with open(path, "wb") as f:
        f.write(CFXRAW_MAGIC + struct.pack("<6I", w, h, depth, flags, full, 0))
        f.write(np.ascontiguousarray(data).tobytes())


def read_cfxraw(path):
    """A .cfxraw frame -> (float32 (h, w, 4) top row first, { depth, premultiplied, linear, argb })."""
    with open(path, "rb") as f:
        b = f.read()
    if len(b) < 32 or b[:7] != CFXRAW_MAGIC[:7]:
        raise FrameError("%s is not a .cfxraw file" % path)
    w, h, depth, flags, full, _ = struct.unpack_from("<6I", b, 8)
    n = w * h * 4
    if depth == 16:
        arr = np.frombuffer(b, dtype="<u2", count=n, offset=32).astype(np.float32) / float(full or 32768)
    elif depth == 8:
        arr = np.frombuffer(b, dtype=np.uint8, count=n, offset=32).astype(np.float32) / float(full or 255)
    elif depth == 32:
        arr = np.frombuffer(b, dtype="<f4", count=n, offset=32).astype(np.float32)
    else:
        raise FrameError("%s: unsupported depth %d" % (path, depth))
    arr = arr.reshape(h, w, 4)
    if flags & FLAG_ARGB:
        arr = arr[..., [1, 2, 3, 0]]
    info = {"depth": depth, "premultiplied": bool(flags & FLAG_PREMULTIPLIED), "linear": bool(flags & FLAG_LINEAR)}
    return np.ascontiguousarray(arr), info


# --- the Studio's preview ---------------------------------------------------------------

def area_resize(rgba, tw, th):
    """Box-filter downscale to (th, tw) (premultiplied in, premultiplied out). Downscaling only:
    each output pixel averages the whole input pixels whose index floors into it."""
    h, w = rgba.shape[:2]
    if (tw, th) == (w, h):
        return rgba
    if tw > w or th > h:
        raise ValueError("area_resize only shrinks")
    # Bin edges step by at least one pixel, so floor never gives an empty bin.
    ys = np.floor(np.linspace(0, h, th + 1)).astype(np.int64)
    xs = np.floor(np.linspace(0, w, tw + 1)).astype(np.int64)
    ys[-1], xs[-1] = h, w
    rows = np.add.reduceat(rgba.astype(np.float64), ys[:-1], axis=0) / np.diff(ys)[:, None, None]
    out = np.add.reduceat(rows, xs[:-1], axis=1) / np.diff(xs)[None, :, None]
    return out.astype(np.float32)


def studio_preview(rgba, max_edge=STUDIO_MAX_EDGE):
    """rgba -> (bytes RGBA8 with straight alpha, top row first, width, height), at most max_edge on a side."""
    h, w = rgba.shape[:2]
    k = min(1.0, float(max_edge) / max(w, h))
    if k < 1.0:
        rgba = area_resize(rgba, max(1, int(round(w * k))), max(1, int(round(h * k))))
    h, w = rgba.shape[:2]
    a = np.clip(rgba[..., 3:4], 0.0, 1.0)
    rgb = np.where(a > 1e-6, rgba[..., :3] / np.maximum(a, 1e-6), 0.0)
    out = np.concatenate([np.clip(rgb, 0.0, 1.0), a], axis=2)
    return np.rint(out * 255.0).astype(np.uint8).tobytes(), w, h
