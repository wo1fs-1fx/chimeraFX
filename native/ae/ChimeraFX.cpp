// ChimeraFX for After Effects — the effect.
//
// One effect, "ChimeraFX Look": Load Look… stores a look exported from ChimeraFX Studio
// inside the effect (an arbitrary-data parameter, so it is saved with the project, undoable,
// and travels with copy/paste and presets). Rendering is SmartFX at 8, 16 and 32 bpc, thread
// safe for multi-frame rendering: the native core (native/core) renders every frame; the
// JavaScript engine inside it compiles the look once per frame size.
#include "AEConfig.h"
#include "entry.h"
#include "AE_Effect.h"
#include "AE_EffectCB.h"
#include "AE_EffectCBSuites.h"
#include "AE_EffectSuites.h"
#include "AE_Macros.h"
#include "Param_Utils.h"
#include "SPBasic.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <list>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <sys/stat.h>

#include "ChimeraFX.h"
#include "ChimeraFX_Mac.h"
#include "cfx_engine.h"
#include "cfx_json.h"
#include "cfx_plan.h"

namespace {

// --- suites ---------------------------------------------------------------------------------

template <typename S>
struct Suite {
  const SPBasicSuite* sp;
  const char* name;
  int32_t version;
  const S* p = nullptr;
  Suite(PF_InData* in_data, const char* n, int32_t v) : sp(in_data->pica_basicP), name(n), version(v) {
    if (!sp || sp->AcquireSuite(name, version, reinterpret_cast<const void**>(&p)) != kSPNoError) p = nullptr;
  }
  ~Suite() {
    if (p) sp->ReleaseSuite(name, version);
  }
  Suite(const Suite&) = delete;
  Suite& operator=(const Suite&) = delete;
};

void message(PF_OutData* out_data, const std::string& text) {
  std::snprintf(out_data->return_msg, sizeof out_data->return_msg, "%s", text.c_str());
  out_data->out_flags |= PF_OutFlag_DISPLAY_ERROR_MESSAGE;
}

// Strings shown in the UI: After Effects reads them in the system encoding, so keep ASCII.
std::string asciiLabel(const std::string& s, size_t max) {
  std::string out;
  for (size_t i = 0; i < s.size() && out.size() < max; i++) {
    unsigned char c = static_cast<unsigned char>(s[i]);
    if (c >= 0x20 && c < 0x7f) out += char(c);
    else if (c >= 0xc0) out += '?';  // one mark per non-ASCII character (skip continuation bytes)
  }
  return out;
}

// Button labels must outlive the call that sets them.
const char* internString(const std::string& s) {
  static std::mutex m;
  static std::set<std::string> strings;
  std::lock_guard<std::mutex> lk(m);
  return strings.insert(s).first->c_str();
}

// --- the engine and compiled plans -----------------------------------------------------------

std::shared_ptr<cfx::Engine> engine(std::string* errorOut = nullptr) {
  static std::once_flag once;
  static std::shared_ptr<cfx::Engine> eng;
  static std::string error;
  std::call_once(once, [] {
    std::string js = cfxae::resourcePath("chimerafx-engine", "js");
    std::string bridge = cfxae::resourcePath("bridge", "js");
    if (js.empty() || bridge.empty()) error = "The engine files are missing from ChimeraFX.plugin";
    else eng = cfx::Engine::load(js, bridge, error);
    cfxae::logLine(eng ? "Engine " + eng->version() + " loaded from " + js : "Engine failed to load: " + error);
  });
  if (errorOut) *errorOut = error;
  return eng;
}

uint64_t hashText(const std::string& s) {
  uint64_t h = 1469598103934665603ull;
  for (unsigned char c : s) { h ^= c; h *= 1099511628211ull; }
  return h;
}

struct PlanKey {
  uint64_t hash = 0;
  size_t length = 0;
  int w = 0, h = 0, sw = 0, sh = 0;
  bool hdr = false;
  bool operator==(const PlanKey& o) const {
    return hash == o.hash && length == o.length && w == o.w && h == o.h && sw == o.sw && sh == o.sh && hdr == o.hdr;
  }
};

struct CachedPlan {
  PlanKey key;
  std::shared_ptr<cfx::Plan> plan;
  int renders = 0;
};

// Compiled looks by look text and frame size. Frames of one layer share one plan; LUTs are
// shared across sizes (cfx_plan.cpp).
class PlanCache {
 public:
  std::shared_ptr<cfx::Plan> get(const PlanKey& k, int* rendersOut) {
    std::lock_guard<std::mutex> lk(m_);
    for (auto it = items_.begin(); it != items_.end(); ++it) {
      if (it->key == k) {
        items_.splice(items_.begin(), items_, it);
        *rendersOut = ++it->renders;
        return it->plan;
      }
    }
    return nullptr;
  }
  void put(const PlanKey& k, std::shared_ptr<cfx::Plan> plan) {
    std::lock_guard<std::mutex> lk(m_);
    items_.push_front({k, std::move(plan), 1});
    while (items_.size() > 8) items_.pop_back();
  }

 private:
  std::mutex m_;
  std::list<CachedPlan> items_;
};
PlanCache& planCache() {
  static PlanCache c;
  return c;
}

// --- the look parameter (arbitrary data) -------------------------------------------------------
// Layout, little-endian: "CFXL", u32 version (1), u32 name bytes, u32 text bytes, name, text.

constexpr uint32_t BLOB_VERSION = 1;
constexpr size_t BLOB_HEADER = 16;

void put32(unsigned char* p, uint32_t v) { p[0] = v & 255; p[1] = (v >> 8) & 255; p[2] = (v >> 16) & 255; p[3] = v >> 24; }
uint32_t get32(const unsigned char* p) { return uint32_t(p[0]) | uint32_t(p[1]) << 8 | uint32_t(p[2]) << 16 | uint32_t(p[3]) << 24; }

size_t blobSize(const std::string& name, const std::string& text) { return BLOB_HEADER + name.size() + text.size(); }

void writeBlob(void* dst, const std::string& name, const std::string& text) {
  unsigned char* p = static_cast<unsigned char*>(dst);
  std::memcpy(p, "CFXL", 4);
  put32(p + 4, BLOB_VERSION);
  put32(p + 8, uint32_t(name.size()));
  put32(p + 12, uint32_t(text.size()));
  std::memcpy(p + BLOB_HEADER, name.data(), name.size());
  std::memcpy(p + BLOB_HEADER + name.size(), text.data(), text.size());
}

bool readBlob(const void* src, size_t size, std::string& name, std::string& text) {
  const unsigned char* p = static_cast<const unsigned char*>(src);
  if (!p || size < BLOB_HEADER || std::memcmp(p, "CFXL", 4) != 0) return false;
  size_t n = get32(p + 8), t = get32(p + 12);
  if (BLOB_HEADER + n + t > size) return false;
  name.assign(reinterpret_cast<const char*>(p + BLOB_HEADER), n);
  text.assign(reinterpret_cast<const char*>(p + BLOB_HEADER + n), t);
  return true;
}

bool readLookParam(PF_InData* in_data, PF_Handle h, std::string& name, std::string& text) {
  name.clear();
  text.clear();
  if (!h) return false;
  const void* p = PF_LOCK_HANDLE(h);
  bool ok = readBlob(p, size_t(PF_GET_HANDLE_SIZE(h)), name, text);
  PF_UNLOCK_HANDLE(h);
  return ok;
}

PF_Err newLookHandle(PF_InData* in_data, const std::string& name, const std::string& text, PF_Handle* out) {
  PF_Handle h = PF_NEW_HANDLE(blobSize(name, text));
  if (!h) return PF_Err_OUT_OF_MEMORY;
  writeBlob(PF_LOCK_HANDLE(h), name, text);
  PF_UNLOCK_HANDLE(h);
  *out = h;
  return PF_Err_NONE;
}

PF_Err copyHandle(PF_InData* in_data, PF_Handle src, PF_Handle* dst) {
  *dst = nullptr;
  if (!src) return PF_Err_NONE;
  size_t n = size_t(PF_GET_HANDLE_SIZE(src));
  PF_Handle h = PF_NEW_HANDLE(n);
  if (!h) return PF_Err_OUT_OF_MEMORY;
  std::memcpy(PF_LOCK_HANDLE(h), PF_LOCK_HANDLE(src), n);
  PF_UNLOCK_HANDLE(src);
  PF_UNLOCK_HANDLE(h);
  *dst = h;
  return PF_Err_NONE;
}

PF_Err HandleArbitrary(PF_InData* in_data, PF_OutData* out_data, PF_ArbParamsExtra* extra) {
  if (extra->id != CFX_ID_LOOK) return PF_Err_NONE;
  switch (extra->which_function) {
    case PF_Arbitrary_NEW_FUNC:
      return newLookHandle(in_data, "", "", extra->u.new_func_params.arbPH);
    case PF_Arbitrary_DISPOSE_FUNC:
      if (extra->u.dispose_func_params.arbH) PF_DISPOSE_HANDLE(extra->u.dispose_func_params.arbH);
      return PF_Err_NONE;
    case PF_Arbitrary_COPY_FUNC:
      return copyHandle(in_data, extra->u.copy_func_params.src_arbH, extra->u.copy_func_params.dst_arbPH);
    case PF_Arbitrary_FLAT_SIZE_FUNC:
      *extra->u.flat_size_func_params.flat_data_sizePLu =
          extra->u.flat_size_func_params.arbH ? A_u_long(PF_GET_HANDLE_SIZE(extra->u.flat_size_func_params.arbH)) : 0;
      return PF_Err_NONE;
    case PF_Arbitrary_FLATTEN_FUNC: {
      PF_Handle h = extra->u.flatten_func_params.arbH;
      size_t n = h ? size_t(PF_GET_HANDLE_SIZE(h)) : 0;
      if (n > extra->u.flatten_func_params.buf_sizeLu) return PF_Err_INTERNAL_STRUCT_DAMAGED;
      if (n) {
        std::memcpy(extra->u.flatten_func_params.flat_dataPV, PF_LOCK_HANDLE(h), n);
        PF_UNLOCK_HANDLE(h);
      }
      return PF_Err_NONE;
    }
    case PF_Arbitrary_UNFLATTEN_FUNC: {
      std::string name, text;
      const size_t n = extra->u.unflatten_func_params.buf_sizeLu;
      // A blob we can't read (a newer version, damage) becomes an empty look, not an error.
      if (!readBlob(extra->u.unflatten_func_params.flat_dataPV, n, name, text)) { name.clear(); text.clear(); }
      return newLookHandle(in_data, name, text, extra->u.unflatten_func_params.arbPH);
    }
    case PF_Arbitrary_INTERP_FUNC:
      // Looks don't interpolate: hold the earlier one.
      return copyHandle(in_data, extra->u.interp_func_params.left_arbH, extra->u.interp_func_params.interpPH);
    case PF_Arbitrary_COMPARE_FUNC: {
      PF_Handle a = extra->u.compare_func_params.a_arbH, b = extra->u.compare_func_params.b_arbH;
      bool equal = a == b;
      if (!equal && a && b) {
        size_t na = size_t(PF_GET_HANDLE_SIZE(a)), nb = size_t(PF_GET_HANDLE_SIZE(b));
        if (na == nb) {
          equal = std::memcmp(PF_LOCK_HANDLE(a), PF_LOCK_HANDLE(b), na) == 0;
          PF_UNLOCK_HANDLE(a);
          PF_UNLOCK_HANDLE(b);
        }
      }
      *extra->u.compare_func_params.compareP = equal ? PF_ArbCompare_EQUAL : PF_ArbCompare_NOT_EQUAL;
      return PF_Err_NONE;
    }
    case PF_Arbitrary_PRINT_SIZE_FUNC: {
      std::string name, text;
      readLookParam(in_data, extra->u.print_size_func_params.arbH, name, text);
      *extra->u.print_size_func_params.print_sizePLu = A_u_long(text.size() + 1);
      return PF_Err_NONE;
    }
    case PF_Arbitrary_PRINT_FUNC: {
      // Copy as text: the look file itself.
      std::string name, text;
      readLookParam(in_data, extra->u.print_func_params.arbH, name, text);
      if (extra->u.print_func_params.print_sizeLu < text.size() + 1) return PF_Err_INTERNAL_STRUCT_DAMAGED;
      std::memcpy(extra->u.print_func_params.print_bufferPC, text.c_str(), text.size() + 1);
      return PF_Err_NONE;
    }
    case PF_Arbitrary_SCAN_FUNC: {
      // Paste as text: a look file's JSON.
      std::string text(extra->u.scan_func_params.bufPC, extra->u.scan_func_params.bytes_to_scanLu);
      cfx::Json j = cfx::Json::parse(text);
      std::string name = j["name"].str();
      if (!j.isObject()) text.clear();
      return newLookHandle(in_data, name, text, extra->u.scan_func_params.arbPH);
    }
    default:
      return PF_Err_NONE;
  }
}

// --- commands ---------------------------------------------------------------------------------

// ChimeraFX's version (package.json), which About shows: native/ae/CMakeLists.txt passes it.
#ifndef CFX_VERSION_STRING
#error "CFX_VERSION_STRING is ChimeraFX's version from package.json: build with native/ae/CMakeLists.txt"
#endif

PF_Err About(PF_InData* in_data, PF_OutData* out_data) {
  std::string err;
  auto eng = engine(&err);
  std::snprintf(out_data->return_msg, sizeof out_data->return_msg,
                "%s %s\rRenders looks made in ChimeraFX Studio (Look > Export look...).\rEngine: %s",
                CFX_NAME, CFX_VERSION_STRING,
                eng ? eng->version().c_str() : ("not loaded: " + err).c_str());
  return PF_Err_NONE;
}

PF_Err GlobalSetup(PF_InData* in_data, PF_OutData* out_data) {
  out_data->my_version = PF_VERSION(CFX_MAJOR_VERSION, CFX_MINOR_VERSION, CFX_BUG_VERSION, CFX_STAGE_VERSION, CFX_BUILD_VERSION);
  out_data->out_flags = CFX_OUT_FLAGS;
  out_data->out_flags2 = CFX_OUT_FLAGS2;
  return PF_Err_NONE;
}

PF_Err ParamsSetup(PF_InData* in_data, PF_OutData* out_data) {
  PF_Err err = PF_Err_NONE;
  PF_ParamDef def;

  AEFX_CLR_STRUCT(def);
  PF_ADD_BUTTON("Look", "Load Look...", 0, PF_ParamFlag_SUPERVISE, CFX_ID_LOAD);

  AEFX_CLR_STRUCT(def);
  PF_ADD_FLOAT_SLIDERX("Strength", 0, 100, 0, 100, 100, PF_Precision_TENTHS, PF_ValueDisplayFlag_PERCENT, 0, CFX_ID_STRENGTH);

  AEFX_CLR_STRUCT(def);
  PF_ADD_POPUP("Pixels", 2, CFX_SPACE_DISPLAY, "Display (sRGB)|Linear light", CFX_ID_SPACE);

  AEFX_CLR_STRUCT(def);
  ERR(newLookHandle(in_data, "", "", &def.u.arb_d.dephault));
  if (!err) {
    // No custom UI: width and height must be 0 (After Effects refuses a size without PF_OutFlag_CUSTOM_UI).
    // Supervised so that After Effects refreshes the button's label when the look changes by
    // undo or redo too, not only when the panel next redraws.
    PF_ADD_ARBITRARY2("Look data", 0, 0, PF_ParamFlag_CANNOT_TIME_VARY | PF_ParamFlag_SUPERVISE, PF_PUI_NO_ECW_UI,
                      def.u.arb_d.dephault, CFX_ID_LOOK, nullptr);
  }
  out_data->num_params = CFX_NUM_PARAMS;
  return err;
}

// Shows the loaded look's name on the Load Look… button.
void UpdateLookLabel(PF_InData* in_data, PF_ParamDef* params[], const std::string& lookName) {
  Suite<PF_ParamUtilsSuite3> pu(in_data, kPFParamUtilsSuite, kPFParamUtilsSuiteVersion3);
  if (!pu.p) return;
  PF_ParamDef copy = *params[CFX_LOAD];
  std::string label = lookName.empty() ? "Load Look..." : asciiLabel(lookName, 40);
  copy.u.button_d.u.namesptr = internString(label);
  pu.p->PF_UpdateParamUI(in_data->effect_ref, CFX_LOAD, &copy);
}

PF_Err UpdateParamsUI(PF_InData* in_data, PF_OutData* out_data, PF_ParamDef* params[]) {
  std::string name, text;
  readLookParam(in_data, params[CFX_LOOK]->u.arb_d.value, name, text);
  if (!text.empty() && name.empty()) name = "Untitled Look";
  UpdateLookLabel(in_data, params, name);
  return PF_Err_NONE;
}

PF_Err UserChangedParam(PF_InData* in_data, PF_OutData* out_data, PF_ParamDef* params[],
                        const PF_UserChangedParamExtra* which) {
  if (which->param_index != CFX_LOAD) return PF_Err_NONE;
  std::string path;
  if (!cfxae::chooseLookFile(path)) return PF_Err_NONE;
  std::string text, err;
  if (!cfx::readFile(path, text)) { message(out_data, "ChimeraFX: can't read " + path); return PF_Err_NONE; }
  auto eng = engine(&err);
  if (!eng) { message(out_data, "ChimeraFX: the engine didn't load: " + err); return PF_Err_NONE; }
  cfx::Json info = cfx::Json::parse(eng->inspect(text));
  if (!info["ok"].boolean(false)) {
    message(out_data, "ChimeraFX: " + info["error"].str("this file is not a ChimeraFX look"));
    return PF_Err_NONE;
  }
  std::string name = info["name"].str("Untitled Look");
  PF_Handle h = params[CFX_LOOK]->u.arb_d.value;
  const size_t need = blobSize(name, text);
  if (!h) {
    PF_Err e = newLookHandle(in_data, name, text, &h);
    if (e) return e;
    params[CFX_LOOK]->u.arb_d.value = h;
  } else {
    if (PF_RESIZE_HANDLE(need, &h) != PF_Err_NONE) return PF_Err_OUT_OF_MEMORY;
    params[CFX_LOOK]->u.arb_d.value = h;
    writeBlob(PF_LOCK_HANDLE(h), name, text);
    PF_UNLOCK_HANDLE(h);
  }
  params[CFX_LOOK]->uu.change_flags = PF_ChangeFlag_CHANGED_VALUE;
  UpdateLookLabel(in_data, params, name);
  const cfx::Json& d = info["describe"];
  cfxae::logLine("Loaded \"" + name + "\" (" + d["text"].str("") + ") from " + path);
  for (const cfx::Json& w : info["warnings"].items()) cfxae::logLine("  warning: " + w.str());
  return PF_Err_NONE;
}

// --- rendering --------------------------------------------------------------------------------

int depthOf(PF_InData* in_data, PF_EffectWorld* world) {
  Suite<PF_WorldSuite2> ws(in_data, kPFWorldSuite, kPFWorldSuiteVersion2);
  PF_PixelFormat fmt = PF_PixelFormat_INVALID;
  if (ws.p) ws.p->PF_GetPixelFormat(world, &fmt);
  if (fmt == PF_PixelFormat_ARGB128) return 32;
  if (fmt == PF_PixelFormat_ARGB64) return 16;
  if (fmt == PF_PixelFormat_ARGB32) return 8;
  return PF_WORLD_IS_DEEP(world) ? 16 : 8;
}

void copyWorld(const PF_EffectWorld* src, PF_EffectWorld* dst, int depth) {
  const int w = std::min(src->width, dst->width), h = std::min(src->height, dst->height);
  const size_t bytes = size_t(w) * 4 * (depth / 8);
  for (int y = 0; y < h; y++) {
    std::memcpy(reinterpret_cast<char*>(dst->data) + ptrdiff_t(y) * dst->rowbytes,
                reinterpret_cast<const char*>(src->data) + ptrdiff_t(y) * src->rowbytes, bytes);
  }
}

cfx::PixelBuffer bufferOf(PF_EffectWorld* world, int depth, bool linear) {
  cfx::PixelBuffer b;
  b.data = world->data;
  b.width = world->width;
  b.height = world->height;
  b.rowBytes = world->rowbytes;
  b.fmt.depth = depth;
  b.fmt.argb = true;            // After Effects: A R G B
  b.fmt.premultiplied = false;  // straight alpha
  b.fmt.linear = linear;
  b.fmt.maxValue = depth == 8 ? 255 : (depth == 16 ? 32768 : 1);  // PF_MAX_CHAN16 = 32768
  return b;
}

// Debugging aid: when ~/Library/Logs/ChimeraFX/dump exists, the next rendered frame is written
// next to it (input, output, look, settings: native/test/compare-ae-dump.mjs checks it against
// the JavaScript engine) and the flag file is removed.
void writeRaw(const std::string& path, const cfx::PixelBuffer& b) {
  std::FILE* f = std::fopen(path.c_str(), "wb");
  if (!f) return;
  unsigned char h[32] = {0};
  std::memcpy(h, "CFXRAW1", 8);
  put32(h + 8, uint32_t(b.width));
  put32(h + 12, uint32_t(b.height));
  put32(h + 16, uint32_t(b.fmt.depth));
  put32(h + 20, (b.fmt.argb ? 1u : 0u) | (b.fmt.premultiplied ? 2u : 0u) | (b.fmt.linear ? 4u : 0u));
  put32(h + 24, uint32_t(b.fmt.maxValue));
  std::fwrite(h, 1, 32, f);
  const size_t rowBytes = size_t(b.width) * 4 * (b.fmt.depth / 8);
  for (int y = 0; y < b.height; y++) std::fwrite(static_cast<const char*>(b.data) + ptrdiff_t(y) * b.rowBytes, 1, rowBytes, f);
  std::fclose(f);
}

void dumpIfAsked(const cfx::PixelBuffer& in, const cfx::PixelBuffer& out, const std::string& lookText, double strength,
                 int sw, int sh) {
  const char* home = std::getenv("HOME");
  if (!home) return;
  const std::string dir = std::string(home) + "/Library/Logs/ChimeraFX/";
  static std::mutex m;
  std::lock_guard<std::mutex> lk(m);
  if (std::remove((dir + "dump").c_str()) != 0) return;  // no flag: nothing to do
  char stamp[64];
  std::snprintf(stamp, sizeof stamp, "dump-%dx%d-%d-bit-%ld", in.width, in.height, in.fmt.depth, long(std::time(nullptr)));
  const std::string d = dir + stamp + "/";
  mkdir(d.c_str(), 0755);
  writeRaw(d + "in.cfxraw", in);
  writeRaw(d + "out.cfxraw", out);
  if (std::FILE* f = std::fopen((d + "look.cfxlook").c_str(), "wb")) {
    std::fwrite(lookText.data(), 1, lookText.size(), f);
    std::fclose(f);
  }
  if (std::FILE* f = std::fopen((d + "settings.json").c_str(), "wb")) {
    std::fprintf(f, "{\"strength\":%.6f,\"sourceWidth\":%d,\"sourceHeight\":%d}\n", strength, sw, sh);
    std::fclose(f);
  }
  cfxae::logLine("Dumped the frame to " + d);
}

PF_Err RenderFrame(PF_InData* in_data, PF_EffectWorld* input, PF_EffectWorld* output, PF_Handle lookH,
                   double strength, int space) {
  const int depth = depthOf(in_data, input);
  std::string name, text;
  readLookParam(in_data, lookH, name, text);
  if (text.empty() || input->width != output->width || input->height != output->height) {
    copyWorld(input, output, depth);
    if (!text.empty()) cfxae::logLine("Input and output sizes differ: frame passed through");
    return PF_Err_NONE;
  }
  std::string err;
  auto eng = engine(&err);
  if (!eng) { copyWorld(input, output, depth); return PF_Err_NONE; }

  const int w = input->width, h = input->height;
  // The full-resolution size (previews at half, third or quarter resolution, and thumbnails,
  // are downsampled): the layer's own size when the frame is the layer at this downsampling,
  // else the frame size scaled back up.
  auto full = [](int n, A_long layer, const PF_RationalScale& r) {
    if (!(r.num > 0 && r.den > 0)) return n;
    const double ds = double(r.num) / r.den;
    if (layer > 0 && std::fabs(std::ceil(layer * ds) - n) <= 1) return int(layer);
    return ds < 1 ? int(std::lround(n / ds)) : n;
  };
  PlanKey key;
  key.hash = hashText(text);
  key.length = text.size();
  key.w = w;
  key.h = h;
  key.sw = full(w, in_data->width, in_data->downsample_x);
  key.sh = full(h, in_data->height, in_data->downsample_y);
  key.hdr = depth == 32;
  int renders = 0;
  std::shared_ptr<cfx::Plan> plan = planCache().get(key, &renders);
  if (!plan) {
    cfx::CompileOptions co;
    co.width = w;
    co.height = h;
    co.sourceWidth = key.sw;
    co.sourceHeight = key.sh;
    co.hdr = key.hdr;
    const auto t0 = std::chrono::steady_clock::now();
    plan = cfx::buildPlan(eng, text, co, err);
    const double compileMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (!plan) {
      cfxae::logLine("Couldn't compile \"" + name + "\": " + err);
      copyWorld(input, output, depth);
      return PF_Err_NONE;
    }
    char line[256];
    std::snprintf(line, sizeof line, "Compiled \"%s\" for %dx%d (full %dx%d, %d-bit) in %.0f ms", name.c_str(), w, h, key.sw,
                  key.sh, depth, compileMs);
    std::string js;
    for (const std::string& s : plan->jsSteps()) js += (js.empty() ? "" : ", ") + s;
    cfxae::logLine(std::string(line) + (js.empty() ? "" : "; in the JS engine: " + js));
    planCache().put(key, plan);
    renders = 1;
  }

  const bool linear = space == CFX_SPACE_LINEAR;
  cfx::PixelBuffer src = bufferOf(input, depth, linear), dst = bufferOf(output, depth, linear);
  if (renders == 1) {
    // Diagnostics for the log: premultiplied colors can never exceed their alpha, straight ones
    // can. A semi-transparent pixel whose color is above its alpha proves the input is straight.
    long semi = 0, above = 0;
    const double max = src.fmt.maxValue, tol = depth == 32 ? 1e-3 : (depth == 16 ? 64 : 1);
    for (int y = 0; y < h; y += 2) {
      const unsigned char* row = static_cast<const unsigned char*>(src.data) + ptrdiff_t(y) * src.rowBytes;
      for (int x = 0; x < w; x += 2) {
        double px[4];
        for (int c = 0; c < 4; c++) {
          px[c] = depth == 8 ? row[x * 4 + c]
                  : depth == 16 ? reinterpret_cast<const uint16_t*>(row)[x * 4 + c]
                                : reinterpret_cast<const float*>(row)[x * 4 + c];
        }
        if (px[0] > 0 && px[0] < max) {
          semi++;
          if (px[1] > px[0] + tol || px[2] > px[0] + tol || px[3] > px[0] + tol) above++;
        }
      }
    }
    char line[200];
    std::snprintf(line, sizeof line, "Alpha check (every 4th pixel): %ld semi-transparent, %ld with a color above alpha (%s)",
                  semi, above, above > 0 ? "straight alpha" : (semi ? "consistent with premultiplied" : "opaque frame"));
    cfxae::logLine(line);
  }
  cfx::RenderOptions ro;
  ro.strength = strength;
  ro.dither = depth == 8;
  ro.keepOverRange = depth == 32 && !linear;
  cfx::RenderStats stats;
  ro.stats = &stats;
  if (!cfx::renderPlan(*plan, src, dst, ro, err)) {
    cfxae::logLine("Render failed for \"" + name + "\": " + err);
    copyWorld(input, output, depth);
    return PF_Err_NONE;
  }
  if (renders <= 3 || renders % 100 == 0) {
    char line[256];
    std::snprintf(line, sizeof line, "Rendered \"%s\" %dx%d %d-bit in %.1f ms (frame %d of this plan)", name.c_str(), w, h,
                  depth, stats.totalMs, renders);
    cfxae::logLine(line);
  }
  dumpIfAsked(src, dst, text, ro.strength, key.sw, key.sh);
  return PF_Err_NONE;
}

PF_Err PreRender(PF_InData* in_data, PF_OutData* out_data, PF_PreRenderExtra* extra) {
  PF_Err err = PF_Err_NONE;
  PF_RenderRequest req = extra->input->output_request;
  // The whole layer, whatever part of it was asked for: the look's vignette, grain, glows and
  // letterbox are placed relative to the full frame.
  PF_RenderRequest probe = req;
  probe.rect.left = probe.rect.top = probe.rect.right = probe.rect.bottom = 0;
  PF_CheckoutResult extent;
  AEFX_CLR_STRUCT(extent);
  ERR(extra->cb->checkout_layer(in_data->effect_ref, CFX_INPUT, CFX_CHECKOUT_PROBE, &probe, in_data->current_time,
                                in_data->time_step, in_data->time_scale, &extent));
  if (err) return err;
  req.rect = extent.max_result_rect;
  if (req.rect.right <= req.rect.left || req.rect.bottom <= req.rect.top) {
    // Fallback: the layer's own size at the current downsampling.
    auto scaled = [](A_long n, const PF_RationalScale& r) {
      return r.den ? A_long(std::ceil(double(n) * r.num / r.den)) : n;
    };
    req.rect.left = 0;
    req.rect.top = 0;
    req.rect.right = scaled(in_data->width, in_data->downsample_x);
    req.rect.bottom = scaled(in_data->height, in_data->downsample_y);
  }
  PF_CheckoutResult in_result;
  AEFX_CLR_STRUCT(in_result);
  ERR(extra->cb->checkout_layer(in_data->effect_ref, CFX_INPUT, CFX_CHECKOUT_INPUT, &req, in_data->current_time,
                                in_data->time_step, in_data->time_scale, &in_result));
  if (!err) {
    extra->output->result_rect = in_result.result_rect;
    extra->output->max_result_rect = in_result.max_result_rect;
    extra->output->flags |= PF_RenderOutputFlag_RETURNS_EXTRA_PIXELS;
  }
  return err;
}

PF_Err SmartRender(PF_InData* in_data, PF_OutData* out_data, PF_SmartRenderExtra* extra) {
  PF_Err err = PF_Err_NONE, err2 = PF_Err_NONE;
  PF_EffectWorld *input = nullptr, *output = nullptr;
  PF_ParamDef look, strength, space;
  AEFX_CLR_STRUCT(look);
  AEFX_CLR_STRUCT(strength);
  AEFX_CLR_STRUCT(space);
  ERR(extra->cb->checkout_layer_pixels(in_data->effect_ref, CFX_CHECKOUT_INPUT, &input));
  ERR(extra->cb->checkout_output(in_data->effect_ref, &output));
  ERR(PF_CHECKOUT_PARAM(in_data, CFX_LOOK, in_data->current_time, in_data->time_step, in_data->time_scale, &look));
  ERR(PF_CHECKOUT_PARAM(in_data, CFX_STRENGTH, in_data->current_time, in_data->time_step, in_data->time_scale, &strength));
  ERR(PF_CHECKOUT_PARAM(in_data, CFX_SPACE, in_data->current_time, in_data->time_step, in_data->time_scale, &space));
  if (!err && input && output) {
    err = RenderFrame(in_data, input, output, look.u.arb_d.value, strength.u.fs_d.value / 100.0, space.u.pd.value);
  }
  ERR2(PF_CHECKIN_PARAM(in_data, &look));
  ERR2(PF_CHECKIN_PARAM(in_data, &strength));
  ERR2(PF_CHECKIN_PARAM(in_data, &space));
  return err;
}

// Hosts without SmartFX (8 and 16 bpc only).
PF_Err Render(PF_InData* in_data, PF_OutData* out_data, PF_ParamDef* params[], PF_LayerDef* output) {
  return RenderFrame(in_data, &params[CFX_INPUT]->u.ld, output, params[CFX_LOOK]->u.arb_d.value,
                     params[CFX_STRENGTH]->u.fs_d.value / 100.0, params[CFX_SPACE]->u.pd.value);
}

}  // namespace

extern "C" DllExport PF_Err PluginDataEntryFunction2(PF_PluginDataPtr inPtr, PF_PluginDataCB2 inPluginDataCallBackPtr,
                                                     SPBasicSuite* inSPBasicSuitePtr, const char* inHostName,
                                                     const char* inHostVersion) {
  PF_Err result = PF_Err_INVALID_CALLBACK;
  // The SDK's macro assigns `result` itself.
  PF_REGISTER_EFFECT_EXT2(inPtr, inPluginDataCallBackPtr, CFX_NAME, CFX_MATCH_NAME, CFX_CATEGORY, AE_RESERVED_INFO,
                          "EffectMain", "https://github.com/wo1fs-1fx/chimeraFX");
  return result;
}

extern "C" DllExport PF_Err EffectMain(PF_Cmd cmd, PF_InData* in_data, PF_OutData* out_data, PF_ParamDef* params[],
                                       PF_LayerDef* output, void* extra) {
  PF_Err err = PF_Err_NONE;
  try {
    switch (cmd) {
      case PF_Cmd_ABOUT: err = About(in_data, out_data); break;
      case PF_Cmd_GLOBAL_SETUP: err = GlobalSetup(in_data, out_data); break;
      case PF_Cmd_PARAMS_SETUP: err = ParamsSetup(in_data, out_data); break;
      case PF_Cmd_UPDATE_PARAMS_UI: err = UpdateParamsUI(in_data, out_data, params); break;
      case PF_Cmd_USER_CHANGED_PARAM:
        err = UserChangedParam(in_data, out_data, params, static_cast<const PF_UserChangedParamExtra*>(extra));
        break;
      case PF_Cmd_ARBITRARY_CALLBACK: err = HandleArbitrary(in_data, out_data, static_cast<PF_ArbParamsExtra*>(extra)); break;
      case PF_Cmd_SMART_PRE_RENDER: err = PreRender(in_data, out_data, static_cast<PF_PreRenderExtra*>(extra)); break;
      case PF_Cmd_SMART_RENDER: err = SmartRender(in_data, out_data, static_cast<PF_SmartRenderExtra*>(extra)); break;
      case PF_Cmd_RENDER: err = Render(in_data, out_data, params, output); break;
      default: break;
    }
  } catch (const std::bad_alloc&) {
    err = PF_Err_OUT_OF_MEMORY;
  } catch (...) {
    err = PF_Err_INTERNAL_STRUCT_DAMAGED;
  }
  return err;
}
