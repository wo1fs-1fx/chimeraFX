// ChimeraFX native — the JavaScript engine in macOS JavaScriptCore (see cfx_engine.h).
#include <JavaScriptCore/JavaScriptCore.h>

#include <cstring>
#include <fstream>
#include <sstream>
#include <vector>

#include "cfx_engine.h"
#include "cfx_lut.h"

namespace cfx {

namespace {

struct JSString {
  JSStringRef s;
  explicit JSString(const char* utf8) : s(JSStringCreateWithUTF8CString(utf8)) {}
  explicit JSString(const std::string& utf8) : s(JSStringCreateWithUTF8CString(utf8.c_str())) {}
  ~JSString() { JSStringRelease(s); }
  operator JSStringRef() const { return s; }
};

std::string toStdString(JSContextRef ctx, JSValueRef v) {
  if (!v) return std::string();
  JSStringRef s = JSValueToStringCopy(ctx, v, nullptr);
  if (!s) return std::string();
  size_t max = JSStringGetMaximumUTF8CStringSize(s);
  std::vector<char> buf(max);
  size_t n = JSStringGetUTF8CString(s, buf.data(), max);
  JSStringRelease(s);
  return std::string(buf.data(), n > 0 ? n - 1 : 0);
}

std::string exceptionText(JSContextRef ctx, JSValueRef exc) {
  std::string msg = toStdString(ctx, exc);
  if (JSValueIsObject(ctx, exc)) {
    JSObjectRef o = JSValueToObject(ctx, exc, nullptr);
    JSValueRef line = JSObjectGetProperty(ctx, o, JSString("line"), nullptr);
    if (line && JSValueIsNumber(ctx, line)) msg += " (line " + std::to_string(int(JSValueToNumber(ctx, line, nullptr))) + ")";
  }
  return msg.empty() ? "JavaScript error" : msg;
}

void noDealloc(void*, void*) {}

// Arguments for a call into the engine. Values kept only in heap memory are invisible to
// JavaScriptCore's garbage collector, so each one is protected until the call is done.
struct Args {
  JSContextRef ctx;
  std::vector<JSValueRef> v;
  explicit Args(JSContextRef c) : ctx(c) {}
  ~Args() { for (JSValueRef x : v) JSValueUnprotect(ctx, x); }
  Args& add(JSValueRef x) { JSValueProtect(ctx, x); v.push_back(x); return *this; }
  Args& num(double d) { return add(JSValueMakeNumber(ctx, d)); }
  Args& str(const std::string& s) { JSString js(s); return add(JSValueMakeString(ctx, js)); }
  Args(const Args&) = delete;
  Args& operator=(const Args&) = delete;
};

}  // namespace

struct Engine::Impl {
  JSGlobalContextRef ctx = nullptr;
  ~Impl() {
    if (ctx) JSGlobalContextRelease(ctx);
  }

  bool eval(const std::string& source, const char* url, std::string& error) {
    JSValueRef exc = nullptr;
    JSString src(source), name(url);
    JSEvaluateScript(ctx, src, nullptr, name, 1, &exc);
    if (exc) { error = std::string(url) + ": " + exceptionText(ctx, exc); return false; }
    return true;
  }

  JSObjectRef bridge(std::string& error) {
    JSObjectRef global = JSContextGetGlobalObject(ctx);
    JSValueRef nb = JSObjectGetProperty(ctx, global, JSString("ChimeraFXNative"), nullptr);
    if (!nb || !JSValueIsObject(ctx, nb)) { error = "ChimeraFXNative is missing (bridge.js not loaded)"; return nullptr; }
    return JSValueToObject(ctx, nb, nullptr);
  }

  // Calls ChimeraFXNative[fn](...args); null (and `error`) on an exception.
  JSValueRef call(const char* fn, const Args& a, std::string& error) {
    const std::vector<JSValueRef>& args = a.v;
    JSObjectRef nb = bridge(error);
    if (!nb) return nullptr;
    JSValueRef f = JSObjectGetProperty(ctx, nb, JSString(fn), nullptr);
    if (!f || !JSValueIsObject(ctx, f) || !JSObjectIsFunction(ctx, JSValueToObject(ctx, f, nullptr))) {
      error = std::string("ChimeraFXNative.") + fn + " is not a function";
      return nullptr;
    }
    JSValueRef exc = nullptr;
    JSValueRef r = JSObjectCallAsFunction(ctx, JSValueToObject(ctx, f, nullptr), nb, args.size(),
                                          args.empty() ? nullptr : args.data(), &exc);
    if (exc) { error = exceptionText(ctx, exc); return nullptr; }
    return r;
  }
};

Engine::Engine() : impl_(new Impl) {}
Engine::~Engine() = default;

bool readFile(const std::string& path, std::string& out) {
  std::ifstream f(path, std::ios::binary);
  if (!f) return false;
  std::ostringstream ss;
  ss << f.rdbuf();
  out = ss.str();
  return true;
}

std::shared_ptr<Engine> Engine::load(const std::string& enginePath, const std::string& bridgePath, std::string& error) {
  std::string engine, bridge;
  if (!readFile(enginePath, engine)) { error = "Can't read the engine bundle: " + enginePath; return nullptr; }
  if (!readFile(bridgePath, bridge)) { error = "Can't read the bridge script: " + bridgePath; return nullptr; }
  return fromSource(engine, bridge, error);
}

std::shared_ptr<Engine> Engine::fromSource(const std::string& engineJs, const std::string& bridgeJs, std::string& error) {
  std::shared_ptr<Engine> e(new Engine);
  e->impl_->ctx = JSGlobalContextCreate(nullptr);
  if (!e->impl_->ctx) { error = "JavaScriptCore could not create a context"; return nullptr; }
  if (!e->impl_->eval(engineJs, "chimerafx-engine.js", error)) return nullptr;
  if (!e->impl_->eval(bridgeJs, "bridge.js", error)) return nullptr;
  return e;
}

std::string Engine::version() {
  std::lock_guard<std::mutex> lk(mu_);
  std::string err;
  JSObjectRef nb = impl_->bridge(err);
  if (!nb) return std::string();
  return toStdString(impl_->ctx, JSObjectGetProperty(impl_->ctx, nb, JSString("version"), nullptr));
}

std::string Engine::inspect(const std::string& lookText) {
  std::lock_guard<std::mutex> lk(mu_);
  std::string err;
  Args a(impl_->ctx);
  a.str(lookText);
  JSValueRef r = impl_->call("inspect", a, err);
  if (!r) return std::string("{\"ok\":false,\"error\":\"") + err + "\"}";
  return toStdString(impl_->ctx, r);
}

bool Engine::compile(const std::string& lookText, const CompileOptions& o, std::string& planJson, std::string& error) {
  std::lock_guard<std::mutex> lk(mu_);
  JSContextRef c = impl_->ctx;
  Args a(c);
  a.str(lookText).num(o.width).num(o.height).num(o.sourceWidth > 0 ? o.sourceWidth : o.width)
      .num(o.sourceHeight > 0 ? o.sourceHeight : o.height).add(JSValueMakeBoolean(c, o.hdr)).num(o.lutSize);
  JSValueRef r = impl_->call("compile", a, error);
  if (!r) return false;
  planJson = toStdString(c, r);
  return true;
}

bool Engine::lut(int handle, int id, Lut3D& out, std::string& error) {
  std::lock_guard<std::mutex> lk(mu_);
  JSContextRef c = impl_->ctx;
  Args a(c);
  a.num(handle).num(id);
  JSValueRef r = impl_->call("lut", a, error);
  if (!r) return false;
  JSValueRef exc = nullptr;
  if (JSValueGetTypedArrayType(c, r, &exc) != kJSTypedArrayTypeFloat32Array || exc) {
    error = "The engine returned a LUT that is not a Float32Array";
    return false;
  }
  JSObjectRef arr = JSValueToObject(c, r, nullptr);
  size_t bytes = JSObjectGetTypedArrayByteLength(c, arr, nullptr);
  const float* data = static_cast<const float*>(JSObjectGetTypedArrayBytesPtr(c, arr, nullptr));
  size_t n = bytes / sizeof(float);
  int size = 0;
  while (size_t(size + 1) * (size + 1) * (size + 1) * 3 <= n) size++;
  if (!data || size < 2 || size_t(size) * size * size * 3 != n) { error = "The engine returned a LUT of an unexpected size"; return false; }
  out.size = size;
  out.data.assign(data, data + n);
  return true;
}

bool Engine::runSpatial(int handle, int ref, Image& img, std::string& error) {
  std::lock_guard<std::mutex> lk(mu_);
  JSContextRef c = impl_->ctx;
  JSValueRef exc = nullptr;
  Args a(c);
  a.num(handle).num(ref).num(img.width).num(img.height);
  JSObjectRef rgb = JSObjectMakeTypedArrayWithBytesNoCopy(c, kJSTypedArrayTypeFloat32Array, img.rgb.data(),
                                                          img.rgb.size() * sizeof(float), noDealloc, nullptr, &exc);
  if (exc || !rgb) { error = "Could not share the image with the engine"; return false; }
  a.add(rgb);
  if (img.hasAlpha()) {
    JSObjectRef al = JSObjectMakeTypedArrayWithBytesNoCopy(c, kJSTypedArrayTypeFloat32Array, img.alpha.data(),
                                                           img.alpha.size() * sizeof(float), noDealloc, nullptr, &exc);
    if (exc || !al) { error = "Could not share the alpha with the engine"; return false; }
    a.add(al);
  } else {
    a.add(JSValueMakeNull(c));
  }
  JSValueRef r = impl_->call("runSpatial", a, error);
  if (!r) return false;
  std::string msg = toStdString(c, r);
  if (!msg.empty()) { error = msg; return false; }
  return true;
}

void Engine::release(int handle) {
  std::lock_guard<std::mutex> lk(mu_);
  std::string err;
  Args a(impl_->ctx);
  a.num(handle);
  impl_->call("release", a, err);
}

}  // namespace cfx
