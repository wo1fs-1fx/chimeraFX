// cfx-render — renders a ChimeraFX look on a raw frame with the native core.
//
//   cfx-render --look LOOK.cfxlook --in IN.cfxraw --out OUT.cfxraw [options]
//   cfx-render --batch JOBS.json      jobs: [{ "look", "in", "out", "strength"?, "jsOnly"?,
//                                              "dither"?, "lutSize"? }, ...]
//   cfx-render --inspect LOOK.cfxlook
//   cfx-render --blur JOBS.json      runs LS.blur functions on raw float32 buffers (tests):
//       [{ "fn", "in", "out", "w", "h", "ch", "sigma"?, "sigmaX"?, "sigmaY"?, "W"?, "H"?,
//          "levels"?, "alpha"? }, ...]; fn: gaussianInPlace, gaussianXYInPlace, downsample2,
//       upsample, blur, blurSmall, blurPlane, blurImage (in = rgb, alpha = plane or ""; out =
//       rgb then alpha), pyramid (out = the levels one after another). One JSON line per job.
//   cfx-render --tool JOBS.json      runs native spatial tools on raw linear images (tests):
//       [{ "type", "params" (normalized), "w", "h", "rgb", "alpha" (plane or ""), "out" (rgb then
//          alpha), "seed"?, "sourceWidth"?, "sourceHeight"?, "hdr"? }, ...]
//
// Options: --strength S (multiplies the look's strength), --js-only (every spatial tool in
// the JS engine), --no-dither, --threads N, --lut-size N, --source-size WxH,
// --engine PATH / --bridge PATH (default: chimerafx-engine.js and bridge.js next to cfx-render,
// as in the Blender add-on's bin/, else this checkout's dist/chimerafx-engine.js and
// native/core/bridge.js, found from native/build/). No path of the build machine is compiled
// in. Prints one JSON line per frame with timings.
//
// .cfxraw: a 32-byte little-endian header — "CFXRAW1\0", u32 width, u32 height, u32 depth
// (8, 16 or 32), u32 flags (1 = ARGB order, 2 = premultiplied, 4 = linear), u32 full scale
// (255, 32768 or 1), u32 reserved — then the pixels, 4 channels each, rows tightly packed.
// 32-bit frames render with headroom above 1 (hdr), like Photoshop 32-bit documents.
#include <mach-o/dyld.h>
#include <sys/stat.h>

#include <chrono>
#include <climits>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <initializer_list>
#include <string>
#include <vector>

#include "cfx_blur.h"
#include "cfx_engine.h"
#include "cfx_json.h"
#include "cfx_parallel.h"
#include "cfx_plan.h"
#include "cfx_tools.h"

using namespace cfx;

namespace {

struct RawFrame {
  PixelBuffer buf;
  std::vector<unsigned char> data;
};

/** The folder that holds this program, symlinks resolved. */
std::string programDir(const char* argv0) {
  char path[PATH_MAX];
  uint32_t size = sizeof path;
  std::string p = _NSGetExecutablePath(path, &size) == 0 ? path : argv0;
  char real[PATH_MAX];
  if (realpath(p.c_str(), real)) p = real;
  size_t slash = p.rfind('/');
  return slash == std::string::npos ? "." : p.substr(0, slash);
}

bool fileExists(const std::string& p) {
  struct stat st;
  return stat(p.c_str(), &st) == 0 && S_ISREG(st.st_mode);
}

/** The first candidate that exists, else the first one (so that the error names it). */
std::string firstExisting(std::initializer_list<std::string> candidates) {
  for (const std::string& c : candidates)
    if (fileExists(c)) return c;
  return *candidates.begin();
}

uint32_t rd32(const unsigned char* p) { return uint32_t(p[0]) | uint32_t(p[1]) << 8 | uint32_t(p[2]) << 16 | uint32_t(p[3]) << 24; }
void wr32(unsigned char* p, uint32_t v) { p[0] = v & 255; p[1] = (v >> 8) & 255; p[2] = (v >> 16) & 255; p[3] = v >> 24; }

bool readRaw(const std::string& path, RawFrame& f, std::string& error) {
  std::string bytes;
  if (!readFile(path, bytes)) { error = "Can't read " + path; return false; }
  if (bytes.size() < 32 || std::memcmp(bytes.data(), "CFXRAW1", 8) != 0) { error = path + " is not a .cfxraw file"; return false; }
  const unsigned char* h = reinterpret_cast<const unsigned char*>(bytes.data());
  int w = int(rd32(h + 8)), ht = int(rd32(h + 12)), depth = int(rd32(h + 16));
  uint32_t flags = rd32(h + 20), max = rd32(h + 24);
  if (w <= 0 || ht <= 0 || (depth != 8 && depth != 16 && depth != 32)) { error = path + ": bad header"; return false; }
  size_t bpc = depth / 8, rowBytes = size_t(w) * 4 * bpc;
  if (bytes.size() < 32 + rowBytes * ht) { error = path + " is truncated"; return false; }
  f.data.assign(bytes.begin() + 32, bytes.begin() + 32 + rowBytes * ht);
  f.buf.data = f.data.data();
  f.buf.width = w;
  f.buf.height = ht;
  f.buf.rowBytes = ptrdiff_t(rowBytes);
  f.buf.fmt.depth = depth;
  f.buf.fmt.argb = flags & 1;
  f.buf.fmt.premultiplied = flags & 2;
  f.buf.fmt.linear = flags & 4;
  f.buf.fmt.maxValue = depth == 32 ? 1 : (max ? max : (depth == 16 ? 32768 : 255));
  return true;
}

bool writeRaw(const std::string& path, const RawFrame& f, std::string& error) {
  unsigned char h[32] = {0};
  std::memcpy(h, "CFXRAW1", 8);
  wr32(h + 8, uint32_t(f.buf.width));
  wr32(h + 12, uint32_t(f.buf.height));
  wr32(h + 16, uint32_t(f.buf.fmt.depth));
  wr32(h + 20, (f.buf.fmt.argb ? 1u : 0u) | (f.buf.fmt.premultiplied ? 2u : 0u) | (f.buf.fmt.linear ? 4u : 0u));
  wr32(h + 24, uint32_t(f.buf.fmt.maxValue));
  std::ofstream o(path, std::ios::binary);
  if (!o) { error = "Can't write " + path; return false; }
  o.write(reinterpret_cast<const char*>(h), 32);
  o.write(reinterpret_cast<const char*>(f.data.data()), std::streamsize(f.data.size()));
  if (!o) { error = "Can't write " + path; return false; }
  return true;
}

struct Job {
  std::string look, in, out;
  double strength = 1;
  bool jsOnly = false, dither = true;
  int lutSize = 0, sourceWidth = 0, sourceHeight = 0;
};

std::string num(double v) {
  char b[32];
  snprintf(b, sizeof b, "%.3f", v);
  return b;
}

bool runJob(const std::shared_ptr<Engine>& engine, const Job& job, std::string& report, std::string& error) {
  std::string lookText;
  if (!readFile(job.look, lookText)) { error = "Can't read " + job.look; return false; }
  RawFrame in;
  if (!readRaw(job.in, in, error)) return false;
  CompileOptions co;
  co.width = in.buf.width;
  co.height = in.buf.height;
  co.sourceWidth = job.sourceWidth;
  co.sourceHeight = job.sourceHeight;
  co.hdr = in.buf.fmt.depth == 32;
  co.lutSize = job.lutSize;
  auto t0 = std::chrono::steady_clock::now();
  std::shared_ptr<Plan> plan = buildPlan(engine, lookText, co, error);
  if (!plan) return false;
  double compileMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  RawFrame out = in;
  out.buf.data = out.data.data();
  RenderStats stats;
  RenderOptions ro;
  ro.strength = job.strength;
  ro.dither = job.dither;
  ro.jsOnly = job.jsOnly;
  ro.stats = &stats;
  if (!renderPlan(*plan, in.buf, out.buf, ro, error)) return false;
  if (!writeRaw(job.out, out, error)) return false;
  report = "{\"ok\":true,\"look\":" + jsonQuote(plan->name) + ",\"width\":" + std::to_string(in.buf.width) +
           ",\"height\":" + std::to_string(in.buf.height) + ",\"depth\":" + std::to_string(in.buf.fmt.depth) +
           ",\"compileMs\":" + num(compileMs) + ",\"decodeMs\":" + num(stats.decodeMs) + ",\"encodeMs\":" +
           num(stats.encodeMs) + ",\"renderMs\":" + num(stats.totalMs) + ",\"steps\":[";
  for (size_t i = 0; i < stats.steps.size(); i++) {
    const auto& s = stats.steps[i];
    report += (i ? "," : "") + std::string("{\"label\":") + jsonQuote(s.label) + ",\"ms\":" + num(s.ms) +
              ",\"native\":" + (s.native ? "true" : "false") + "}";
  }
  report += "],\"warnings\":[";
  for (size_t i = 0; i < plan->warnings.size(); i++) report += (i ? "," : "") + jsonQuote(plan->warnings[i]);
  report += "]}";
  return true;
}

bool readFloats(const std::string& path, size_t n, std::vector<float>& out, std::string& error) {
  std::string bytes;
  if (!readFile(path, bytes)) { error = "Can't read " + path; return false; }
  if (bytes.size() != n * sizeof(float)) { error = path + ": expected " + std::to_string(n) + " floats"; return false; }
  out.resize(n);
  std::memcpy(out.data(), bytes.data(), bytes.size());
  return true;
}

// One --blur job: an LS.blur function on raw float32 buffers.
bool runBlurJob(const Json& j, std::string& report, std::string& error) {
  const std::string fn = j["fn"].str();
  const int w = int(j["w"].num(0)), h = int(j["h"].num(0)), ch = int(j["ch"].num(1));
  if (w <= 0 || h <= 0 || ch <= 0) { error = "bad size"; return false; }
  const size_t n = size_t(w) * h * ch;
  std::vector<float> in, out;
  int ow = w, oh = h;
  std::string extra;
  if (fn == "blurImage") {
    Image img;
    img.width = w;
    img.height = h;
    if (!readFloats(j["in"].str(), size_t(w) * h * 3, img.rgb, error)) return false;
    if (!j["alpha"].str().empty() && !readFloats(j["alpha"].str(), size_t(w) * h, img.alpha, error)) return false;
    Image r = blur::blurImage(img, j["sigma"].num(0));
    out = r.rgb;
    out.insert(out.end(), r.alpha.begin(), r.alpha.end());
  } else {
    if (!readFloats(j["in"].str(), n, in, error)) return false;
    if (fn == "gaussianInPlace") {
      blur::gaussianInPlace(in.data(), w, h, ch, j["sigma"].num(0));
      out = std::move(in);
    } else if (fn == "gaussianXYInPlace") {
      blur::gaussianXYInPlace(in.data(), w, h, ch, j["sigmaX"].num(0), j["sigmaY"].num(0));
      out = std::move(in);
    } else if (fn == "downsample2") {
      blur::Level l = blur::downsample2(in.data(), w, h, ch);
      out = std::move(l.data);
      ow = l.width;
      oh = l.height;
    } else if (fn == "upsample") {
      ow = int(j["W"].num(w));
      oh = int(j["H"].num(h));
      out = blur::upsample(in.data(), w, h, ch, ow, oh);
    } else if (fn == "blur") {
      out = blur::blur(in.data(), w, h, ch, j["sigma"].num(0));
    } else if (fn == "blurSmall") {
      blur::Level l = blur::blurSmall(in.data(), w, h, ch, j["sigma"].num(0));
      out = std::move(l.data);
      ow = l.width;
      oh = l.height;
      extra = ",\"scale\":" + std::to_string(l.scale);
    } else if (fn == "blurPlane") {
      out = blur::blurPlane(in.data(), w, h, j["sigma"].num(0));
    } else if (fn == "pyramid") {
      std::vector<blur::Level> ls = blur::pyramid(in.data(), w, h, ch, int(j["levels"].num(1)));
      extra = ",\"levels\":[";
      for (size_t i = 0; i < ls.size(); i++) {
        out.insert(out.end(), ls[i].data.begin(), ls[i].data.end());
        extra += (i ? "," : "") + std::string("[") + std::to_string(ls[i].width) + "," + std::to_string(ls[i].height) +
                 "," + std::to_string(ls[i].scale) + "]";
      }
      extra += "]";
    } else {
      error = "unknown blur function " + fn;
      return false;
    }
  }
  std::ofstream o(j["out"].str(), std::ios::binary);
  o.write(reinterpret_cast<const char*>(out.data()), std::streamsize(out.size() * sizeof(float)));
  if (!o) { error = "Can't write " + j["out"].str(); return false; }
  report = "{\"ok\":true,\"width\":" + std::to_string(ow) + ",\"height\":" + std::to_string(oh) + extra + "}";
  return true;
}

// One --tool job: a native spatial tool on a raw linear image (rgb, optional alpha plane).
bool runToolJob(const Json& j, std::string& report, std::string& error) {
  const std::string type = j["type"].str();
  SpatialFn fn = nativeSpatialTool(type);
  if (!fn) { error = "no native port of " + type; return false; }
  const int w = int(j["w"].num(0)), h = int(j["h"].num(0));
  if (w <= 0 || h <= 0) { error = "bad size"; return false; }
  Image img;
  img.width = w;
  img.height = h;
  if (!readFloats(j["rgb"].str(), size_t(w) * h * 3, img.rgb, error)) return false;
  if (!j["alpha"].str().empty() && !readFloats(j["alpha"].str(), size_t(w) * h, img.alpha, error)) return false;
  ToolContext c = toolContext(w, h, int(j["sourceWidth"].num(0)), int(j["sourceHeight"].num(0)), j["hdr"].boolean(false));
  c.seed = int32_t(int64_t(j["seed"].num(0)));
  auto t0 = std::chrono::steady_clock::now();
  fn(img, j["params"], c);
  double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  std::ofstream o(j["out"].str(), std::ios::binary);
  o.write(reinterpret_cast<const char*>(img.rgb.data()), std::streamsize(img.rgb.size() * sizeof(float)));
  o.write(reinterpret_cast<const char*>(img.alpha.data()), std::streamsize(img.alpha.size() * sizeof(float)));
  if (!o) { error = "Can't write " + j["out"].str(); return false; }
  report = "{\"ok\":true,\"ms\":" + num(ms) + "}";
  return true;
}

void usage() {
  std::fprintf(stderr,
               "usage: cfx-render --look LOOK.cfxlook --in IN.cfxraw --out OUT.cfxraw [--strength S] [--js-only]\n"
               "                  [--no-dither] [--threads N] [--lut-size N] [--source-size WxH]\n"
               "       cfx-render --batch JOBS.json\n"
               "       cfx-render --inspect LOOK.cfxlook\n"
               "       cfx-render --blur JOBS.json | --tool JOBS.json\n"
               "       (--engine PATH and --bridge PATH choose the JavaScript files)\n");
}

}  // namespace

int main(int argc, char** argv) {
  // The JavaScript files: next to this program (a packaged cfx-render), else where this
  // checkout keeps them, seen from native/build/.
  const std::string dir = programDir(argv[0]);
  std::string enginePath = firstExisting({dir + "/chimerafx-engine.js", dir + "/../../dist/chimerafx-engine.js"});
  std::string bridgePath = firstExisting({dir + "/bridge.js", dir + "/../core/bridge.js"});
  std::string batch, inspect, blurJobs, toolJobs;
  Job job;
  for (int i = 1; i < argc; i++) {
    std::string a = argv[i];
    auto next = [&]() -> std::string {
      if (i + 1 >= argc) { usage(); std::exit(2); }
      return argv[++i];
    };
    if (a == "--engine") enginePath = next();
    else if (a == "--bridge") bridgePath = next();
    else if (a == "--look") job.look = next();
    else if (a == "--in") job.in = next();
    else if (a == "--out") job.out = next();
    else if (a == "--strength") job.strength = std::atof(next().c_str());
    else if (a == "--js-only") job.jsOnly = true;
    else if (a == "--no-dither") job.dither = false;
    else if (a == "--threads") setParallelThreads(std::atoi(next().c_str()));
    else if (a == "--lut-size") job.lutSize = std::atoi(next().c_str());
    else if (a == "--source-size") {
      std::string s = next();
      if (std::sscanf(s.c_str(), "%dx%d", &job.sourceWidth, &job.sourceHeight) != 2) { usage(); return 2; }
    } else if (a == "--batch") batch = next();
    else if (a == "--inspect") inspect = next();
    else if (a == "--blur") blurJobs = next();
    else if (a == "--tool") toolJobs = next();
    else if (a == "--help" || a == "-h") { usage(); return 0; }
    else { std::fprintf(stderr, "unknown option %s\n", a.c_str()); usage(); return 2; }
  }

  if (!blurJobs.empty() || !toolJobs.empty()) {
    // Test modes on raw buffers: no look, no engine.
    const std::string& path = blurJobs.empty() ? toolJobs : blurJobs;
    std::string text, perr;
    if (!readFile(path, text)) { std::fprintf(stderr, "cfx-render: can't read %s\n", path.c_str()); return 1; }
    Json list = Json::parse(text, &perr);
    if (!list.isArray()) { std::fprintf(stderr, "cfx-render: %s: %s\n", path.c_str(), perr.c_str()); return 1; }
    int failed = 0;
    for (const Json& j : list.items()) {
      std::string report, err;
      if (blurJobs.empty() ? runToolJob(j, report, err) : runBlurJob(j, report, err)) std::printf("%s\n", report.c_str());
      else {
        failed++;
        std::printf("{\"ok\":false,\"error\":%s}\n", jsonQuote(err).c_str());
      }
    }
    return failed ? 1 : 0;
  }

  std::string error;
  std::shared_ptr<Engine> engine = Engine::load(enginePath, bridgePath, error);
  if (!engine) { std::fprintf(stderr, "cfx-render: %s\n", error.c_str()); return 1; }

  if (!inspect.empty()) {
    std::string text;
    if (!readFile(inspect, text)) { std::fprintf(stderr, "cfx-render: can't read %s\n", inspect.c_str()); return 1; }
    std::printf("%s\n", engine->inspect(text).c_str());
    return 0;
  }

  std::vector<Job> jobs;
  if (!batch.empty()) {
    std::string text, perr;
    if (!readFile(batch, text)) { std::fprintf(stderr, "cfx-render: can't read %s\n", batch.c_str()); return 1; }
    Json list = Json::parse(text, &perr);
    if (!list.isArray()) { std::fprintf(stderr, "cfx-render: %s: %s\n", batch.c_str(), perr.c_str()); return 1; }
    for (const Json& j : list.items()) {
      Job b;
      b.look = j["look"].str();
      b.in = j["in"].str();
      b.out = j["out"].str();
      b.strength = j["strength"].num(1);
      b.jsOnly = j["jsOnly"].boolean(false);
      b.dither = j["dither"].boolean(true);
      b.lutSize = int(j["lutSize"].num(0));
      b.sourceWidth = int(j["sourceWidth"].num(0));
      b.sourceHeight = int(j["sourceHeight"].num(0));
      jobs.push_back(b);
    }
  } else {
    if (job.look.empty() || job.in.empty() || job.out.empty()) { usage(); return 2; }
    jobs.push_back(job);
  }

  int failed = 0;
  for (const Job& j : jobs) {
    std::string report, err;
    if (runJob(engine, j, report, err)) std::printf("%s\n", report.c_str());
    else {
      failed++;
      std::printf("{\"ok\":false,\"in\":%s,\"look\":%s,\"error\":%s}\n", jsonQuote(j.in).c_str(), jsonQuote(j.look).c_str(),
                  jsonQuote(err).c_str());
    }
    std::fflush(stdout);
  }
  return failed ? 1 : 0;
}
