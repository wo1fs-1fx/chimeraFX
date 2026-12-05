"""The local server ChimeraFX Studio talks to (ui/src/10-host.js, kind 'blender').

It serves the Studio's files and a small JSON API on 127.0.0.1, on a port the system picks.
Edit Look… opens the Studio at /studio/index.html?host=blender&session=<token>, and every
/api/ request must carry that token in the X-ChimeraFX-Session header: another web page
can't read it, and a cross-site request can't send the header without a CORS preflight this
server never approves. Requests whose Host isn't this server are refused (DNS rebinding).

bpy is only touched on Blender's main thread: a request queues a function, a timer runs it
there, and the request waits for its result.

  GET  /api/init            -> { info, look, settings, image: { width, height, url } | null }
  GET  /api/image?v=N       -> the frame: raw RGBA8, straight alpha, top row first
  GET  /api/storage?key=K   -> { value }       (My Looks, the Studio's settings)
  PUT  /api/storage?key=K   <- { value }  -> { ok: true }
  POST /api/apply           <- { look, options }  -> { ok, message }
  POST /api/render          -> renders the preview again, then answers like /api/init
"""
import json
import os
import queue
import re
import secrets
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from . import paths

HEADER = "X-ChimeraFX-Session"
MAX_BODY = 256 * 1024 * 1024          # a look pack with several 65-point LUTs is tens of MB
KEY_RE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")
TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".json": "application/json", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
    ".png": "image/png", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8",
}
REPLACED = ("This ChimeraFX Studio window is no longer connected to Blender: Edit Look… opened a newer one "
            "(or Blender restarted). Close this window and use the newer one.")


class BridgeError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class Session:
    """One Studio window, editing one ChimeraFX node."""

    def __init__(self, token, tree, node, uid, scene):
        self.token, self.tree, self.node, self.uid, self.scene = token, tree, node, uid, scene
        self.image = None          # (bytes, width, height) of the frame the Studio shows
        self.serial = 0
        self.created = time.time()


class Job:
    """Work for the main thread, and the request thread waiting for it."""

    def __init__(self, fn=None):
        self.fn = fn
        self.event = threading.Event()
        self.result = None
        self.error = None

    def finish(self, result=None, error=None):
        self.result, self.error = result, error
        self.event.set()

    def wait(self, timeout):
        if not self.event.wait(timeout):
            raise BridgeError("Blender did not finish in time (it may be busy rendering).", 504)
        if self.error is not None:
            if isinstance(self.error, BridgeError):
                raise self.error
            raise BridgeError(str(self.error), 500)
        return self.result


class Bridge:
    def __init__(self):
        self.server = None
        self.thread = None
        self.port = 0
        self.sessions = {}
        self.lock = threading.Lock()
        self.store_lock = threading.Lock()
        self.jobs = queue.Queue()
        self.studio_dir = None
        # Main-thread callbacks, set by the add-on (studio.py):
        #   init(session) -> payload · apply(session, look, options) -> { ok, message }
        #   render(session, job) starts a preview render that later calls job.finish(payload)
        self.callbacks = {}
        self.timer_registered = False

    # --- lifecycle --------------------------------------------------------------------

    def running(self):
        return self.server is not None

    def start(self, studio_dir):
        self.studio_dir = studio_dir
        if self.server is not None:
            return self.port
        server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        server.daemon_threads = True
        server.bridge = self
        self.server = server
        self.port = server.server_address[1]
        self.thread = threading.Thread(target=server.serve_forever, name="ChimeraFX bridge", daemon=True)
        self.thread.start()
        self._register_timer()
        return self.port

    def stop(self):
        server, self.server = self.server, None
        if server is not None:
            server.shutdown()
            server.server_close()
        with self.lock:
            self.sessions.clear()
        while True:   # nobody will run these any more
            try:
                self.jobs.get_nowait().finish(error=BridgeError("Blender closed the ChimeraFX bridge.", 503))
            except queue.Empty:
                break
        self.port = 0

    def _register_timer(self):
        import bpy
        if not bpy.app.timers.is_registered(self.pump):
            bpy.app.timers.register(self.pump, first_interval=0.05, persistent=True)

    def pump(self):
        """Runs queued main-thread work (a bpy timer; tests call it directly)."""
        for _ in range(8):
            try:
                job = self.jobs.get_nowait()
            except queue.Empty:
                break
            try:
                job.finish(job.fn())
            except Exception as e:   # reported to the Studio, never left hanging
                job.finish(error=e)
        return 0.05 if self.server is not None else None

    def call(self, fn, timeout=120):
        """From a request thread: runs fn() on the main thread and returns its result."""
        job = Job(fn)
        self.jobs.put(job)
        return job.wait(timeout)

    # --- sessions ---------------------------------------------------------------------

    def new_session(self, scene_name, tree_name, node_name, uid):
        token = secrets.token_urlsafe(24)
        with self.lock:
            for t in [t for t, s in self.sessions.items() if s.uid == uid]:
                del self.sessions[t]      # one Studio window per node: the newest
            self.sessions[token] = Session(token, tree_name, node_name, uid, scene_name)
        return token

    def session(self, token):
        with self.lock:
            return self.sessions.get(token or "")

    def url(self, token):
        return "http://127.0.0.1:%d/studio/index.html?host=blender&session=%s" % (self.port, token)

    # --- storage (any thread) -----------------------------------------------------------

    def storage_path(self, key):
        if not KEY_RE.match(key or ""):
            raise BridgeError("Not a storage key: %r" % key)
        return os.path.join(paths.store_dir(), key + ".json")

    def storage_get(self, key):
        p = self.storage_path(key)
        with self.store_lock:
            if not os.path.isfile(p):
                return None
            with open(p, "r", encoding="utf-8") as f:
                return json.load(f)

    def storage_set(self, key, value):
        p = self.storage_path(key)
        tmp = p + ".tmp%d" % threading.get_ident()
        with self.store_lock:
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(value, f, ensure_ascii=False, separators=(",", ":"))
            os.replace(tmp, p)


class _Handler(BaseHTTPRequestHandler):
    server_version = "ChimeraFX-Blender"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):   # quiet: Blender's console is the user's
        pass

    @property
    def bridge(self):
        return self.server.bridge

    def _send(self, status, body, ctype="application/json", extra=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status, obj):
        self._send(status, json.dumps(obj, ensure_ascii=False, separators=(",", ":")))

    def _error(self, status, message):
        self._json(status, {"ok": False, "error": message})

    def _host_ok(self):
        host = (self.headers.get("Host") or "").strip().lower()
        port = self.bridge.port
        return host in ("127.0.0.1:%d" % port, "localhost:%d" % port)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise BridgeError("That is too large to send to Blender (%d MB)." % (n // (1 << 20)), 413)
        raw = self.rfile.read(n) if n else b""
        try:
            return json.loads(raw.decode("utf-8")) if raw else {}
        except ValueError:
            raise BridgeError("The request isn't JSON.")

    def _route(self, method):
        if not self._host_ok():
            self._error(403, "Wrong host.")
            return
        url = urlsplit(self.path)
        path, q = url.path, parse_qs(url.query)
        if path == "/" or path == "/studio" or path == "/studio/":
            self._send(302, b"", "text/plain", {"Location": "/studio/index.html"})
            return
        if path.startswith("/studio/") and method in ("GET", "HEAD"):
            self._static(path[len("/studio/"):])
            return
        if not path.startswith("/api/"):
            self._error(404, "Not found.")
            return
        b = self.bridge
        session = b.session(self.headers.get(HEADER))
        if session is None:
            self._error(403, REPLACED)
            return
        try:
            name = path[len("/api/"):]
            if name == "init" and method == "GET":
                self._json(200, b.call(lambda: b.callbacks["init"](session)))
            elif name == "image" and method == "GET":
                img = session.image
                if img is None:
                    raise BridgeError("Blender has no frame for this node yet.", 404)
                self._send(200, img[0], "application/octet-stream")
            elif name == "storage" and method == "GET":
                self._json(200, {"value": b.storage_get((q.get("key") or [""])[0])})
            elif name == "storage" and method == "PUT":
                body = self._body()
                b.storage_set((q.get("key") or [""])[0], body.get("value"))
                self._json(200, {"ok": True})
            elif name == "apply" and method == "POST":
                body = self._body()
                look = body.get("look")
                if not isinstance(look, dict):
                    raise BridgeError("No look was sent.")
                self._json(200, b.call(lambda: b.callbacks["apply"](session, look, body.get("options") or {}), timeout=600))
            elif name == "render" and method == "POST":
                self._body()
                job = Job()
                b.call(lambda: b.callbacks["render"](session, job))
                self._json(200, job.wait(3600))
            else:
                self._error(404, "Not found.")
        except BridgeError as e:
            self._error(e.status, str(e))
        except Exception as e:   # anything else still gets an answer the Studio can show
            self._error(500, "Blender: %s" % e)

    def _static(self, rel):
        root = self.bridge.studio_dir
        if not root:
            self._error(404, "ChimeraFX Studio isn't installed with the add-on.")
            return
        rel = rel or "index.html"
        full = os.path.realpath(os.path.join(root, rel))
        base = os.path.realpath(root)
        if not (full == base or full.startswith(base + os.sep)) or not os.path.isfile(full):
            self._error(404, "Not found.")
            return
        with open(full, "rb") as f:
            data = f.read()
        self._send(200, data, TYPES.get(os.path.splitext(full)[1].lower(), "application/octet-stream"))

    def do_GET(self):
        self._route("GET")

    def do_HEAD(self):
        self._route("HEAD")

    def do_POST(self):
        self._route("POST")

    def do_PUT(self):
        self._route("PUT")

    def do_OPTIONS(self):   # no CORS: a cross-site page gets nothing it can use
        self._error(403, "Cross-origin requests aren't allowed.")


# --- opening the Studio -----------------------------------------------------------------

_APP_BROWSERS = (
    "/Applications/Google Chrome.app",
    "/Applications/Microsoft Edge.app",
    "/Applications/Brave Browser.app",
    "/Applications/Chromium.app",
)


def app_browser():
    """A Chromium browser that can open a page as its own window (--app), or None."""
    if sys.platform != "darwin":
        return None
    for p in _APP_BROWSERS:
        if os.path.isdir(p):
            return p
    return None


def open_window(url, mode="APP"):
    """Opens the Studio: as an app window (no tabs, no address bar) when a Chromium browser is
    installed and mode is APP, else in the default browser. Returns how it was opened."""
    app = app_browser() if mode == "APP" else None
    if app:
        try:
            subprocess.Popen(["open", "-na", app, "--args", "--app=" + url, "--window-size=1500,940"],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return os.path.splitext(os.path.basename(app))[0]
        except OSError:
            pass
    webbrowser.open(url, new=1)
    return "browser"


BRIDGE = Bridge()
