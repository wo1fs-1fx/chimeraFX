// ChimeraFX native — render plans and the renderer (engine/src/core/90-pipeline.js).
#include "cfx_plan.h"

#include <chrono>
#include <cmath>
#include <list>
#include <mutex>
#include <utility>

namespace cfx {

namespace {

double nowMs() {
  using namespace std::chrono;
  return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

// Baked LUTs by key ('C[tools…]@size'), shared by plans: the same look at another frame size,
// or after a parameter change elsewhere in the look, reuses them.
class LutCache {
 public:
  std::shared_ptr<const Lut3D> get(const std::string& key) {
    std::lock_guard<std::mutex> lk(m_);
    for (auto it = items_.begin(); it != items_.end(); ++it) {
      if (it->first == key) {
        items_.splice(items_.begin(), items_, it);
        return it->second;
      }
    }
    return nullptr;
  }
  void put(const std::string& key, std::shared_ptr<const Lut3D> lut) {
    std::lock_guard<std::mutex> lk(m_);
    items_.emplace_front(key, std::move(lut));
    while (items_.size() > 24) items_.pop_back();
  }

 private:
  std::mutex m_;
  std::list<std::pair<std::string, std::shared_ptr<const Lut3D>>> items_;
};
LutCache& lutCache() {
  static LutCache c;
  return c;
}

bool parseSteps(const Json& arr, const std::vector<std::shared_ptr<const Lut3D>>& luts, std::vector<PlanStep>& out,
                std::string& error) {
  for (const Json& s : arr.items()) {
    PlanStep st;
    const std::string kind = s["kind"].str();
    if (kind == "color") {
      st.kind = PlanStep::Color;
      size_t id = size_t(s["lut"].num(-1));
      if (id >= luts.size()) { error = "The plan names a LUT it doesn't have"; return false; }
      st.lut = luts[id];
      for (const Json& t : s["tools"].items()) st.tools.push_back(t.str());
    } else if (kind == "flatten") {
      st.kind = PlanStep::Flatten;
      st.strength = s["strength"].num(1);
      st.linear = s["linear"].boolean(false);
    } else if (kind == "spatial") {
      st.kind = PlanStep::Spatial;
      st.type = s["type"].str();
      st.name = s["name"].str(st.type);
      st.params = s["params"];
      st.seed = int32_t(int64_t(s["seed"].num(0)));
      st.ref = int(s["ref"].num(-1));
      st.native = nativeSpatialTool(st.type);
    } else {
      error = "Unknown step kind in the plan: " + kind;
      return false;
    }
    out.push_back(std::move(st));
  }
  return true;
}

ToolContext contextOf(const Plan& plan, int w, int h) {
  return toolContext(w, h, plan.sourceWidth, plan.sourceHeight, plan.hdr);
}

bool runSteps(const Plan& plan, const std::vector<PlanStep>& steps, Image& work, const OriginalPixels& orig,
              const ToolContext& base, const RenderOptions& o, const std::string& prefix, std::string& error) {
  for (const PlanStep& st : steps) {
    double t0 = o.stats ? nowMs() : 0;
    bool native = true;
    switch (st.kind) {
      case PlanStep::Color:
        applyLut(*st.lut, work);
        break;
      case PlanStep::Flatten:
        flattenToward(work, orig, st.strength, st.linear);
        break;
      case PlanStep::Spatial:
        if (st.native && !o.jsOnly) {
          ToolContext c = base;
          c.seed = st.seed;
          st.native(work, st.params, c);
        } else {
          native = false;
          if (!plan.engine || !plan.engine->runSpatial(plan.handle, st.ref, work, error)) {
            error = st.name + ": " + (error.empty() ? "the engine is not available" : error);
            return false;
          }
        }
        break;
    }
    if (o.stats) o.stats->steps.push_back({prefix + st.label(), nowMs() - t0, native});
  }
  return true;
}

}  // namespace

std::string PlanStep::label() const {
  switch (kind) {
    case Color: {
      std::string s = "Color (";
      for (size_t i = 0; i < tools.size(); i++) s += (i ? ", " : "") + tools[i];
      return s + ")";
    }
    case Flatten: return "Strength";
    default: return name;
  }
}

Plan::~Plan() {
  if (engine && handle) engine->release(handle);
}

std::vector<std::string> Plan::jsSteps() const {
  std::vector<std::string> out;
  auto scan = [&](const std::vector<PlanStep>& steps) {
    for (const PlanStep& s : steps) if (s.kind == PlanStep::Spatial && !s.native) out.push_back(s.name);
  };
  scan(steps);
  for (const PlanPass& p : passes) scan(p.steps);
  scan(tail);
  return out;
}

std::shared_ptr<Plan> buildPlan(const std::shared_ptr<Engine>& engine, const std::string& lookText,
                                const CompileOptions& opts, std::string& error) {
  if (!engine) { error = "The ChimeraFX engine is not loaded"; return nullptr; }
  std::string text;
  if (!engine->compile(lookText, opts, text, error)) return nullptr;
  std::string perr;
  Json j = Json::parse(text, &perr);
  if (!j.isObject()) { error = "The engine returned an unreadable plan: " + perr; return nullptr; }

  auto plan = std::make_shared<Plan>();
  plan->engine = engine;
  plan->handle = int(j["handle"].num(0));
  plan->name = j["name"].str();
  plan->multiPass = j["kind"].str() == "passes";
  plan->strength = j["strength"].num(1);
  plan->encodeStrength = j["encodeStrength"].num(1);
  plan->hdr = j["hdr"].boolean(false);
  plan->lutSize = int(j["lutSize"].num(0));
  plan->width = int(j["width"].num(opts.width));
  plan->height = int(j["height"].num(opts.height));
  plan->sourceWidth = int(j["sourceWidth"].num(opts.width));
  plan->sourceHeight = int(j["sourceHeight"].num(opts.height));
  for (const Json& w : j["warnings"].items()) plan->warnings.push_back(w.str());

  std::vector<std::shared_ptr<const Lut3D>> luts;
  for (size_t i = 0; i < j["luts"].size(); i++) {
    const std::string key = j["luts"][i]["key"].str();
    std::shared_ptr<const Lut3D> lut = lutCache().get(key);
    if (!lut) {
      auto fresh = std::make_shared<Lut3D>();
      if (!engine->lut(plan->handle, int(i), *fresh, error)) return nullptr;
      lut = fresh;
      lutCache().put(key, lut);
    }
    luts.push_back(lut);
  }

  if (!plan->multiPass) {
    if (!parseSteps(j["steps"], luts, plan->steps, error)) return nullptr;
  } else {
    for (const Json& p : j["passes"].items()) {
      PlanPass pass;
      pass.name = p["name"].str();
      pass.previous = p["input"].str() == "previous";
      pass.blend = blendModeFrom(p["blend"].str("normal"));
      pass.opacity = p["opacity"].num(1);
      if (!parseSteps(p["steps"], luts, pass.steps, error)) return nullptr;
      plan->passes.push_back(std::move(pass));
    }
    if (!parseSteps(j["tail"], luts, plan->tail, error)) return nullptr;
  }
  return plan;
}

bool renderPlan(const Plan& plan, const PixelBuffer& src, PixelBuffer& dst, const RenderOptions& o,
                std::string& error) {
  const double t0 = nowMs();
  const int w = src.width, h = src.height;
  if (dst.width != w || dst.height != h) { error = "Source and destination sizes differ"; return false; }
  if (plan.width != w || plan.height != h) { error = "The plan was compiled for another frame size"; return false; }
  OriginalPixels orig(src);
  Image work;
  decodePixels(orig, work);
  const ToolContext base = contextOf(plan, w, h);
  if (o.stats) o.stats->decodeMs = nowMs() - t0;

  if (!plan.multiPass) {
    if (!runSteps(plan, plan.steps, work, orig, base, o, "", error)) return false;
  } else {
    // Passes are composited bottom to top in display space (runPasses in 90-pipeline.js).
    DisplayBuffer acc;
    encodeDisplay(work, plan.hdr, acc);
    for (size_t k = 0; k < plan.passes.size(); k++) {
      const PlanPass& p = plan.passes[k];
      double tl = o.stats ? nowMs() : 0;
      if (k > 0) {
        if (p.previous) decodeDisplay(acc, w, h, work);
        else decodePixels(orig, work);
      }
      std::string prefix = "Pass " + std::to_string(k + 1) + "/" + std::to_string(plan.passes.size()) + " · ";
      if (o.stats && k > 0) o.stats->steps.push_back({prefix + "Input", nowMs() - tl, true});
      if (!runSteps(plan, p.steps, work, orig, base, o, prefix, error)) return false;
      tl = o.stats ? nowMs() : 0;
      layerOver(acc, work, p.blend, p.opacity);
      if (o.stats) o.stats->steps.push_back({prefix + "Blending", nowMs() - tl, true});
    }
    decodeDisplay(acc, w, h, work);
    if (!runSteps(plan, plan.tail, work, orig, base, o, "Top · ", error)) return false;
  }

  const double te = nowMs();
  EncodeOptions eo;
  eo.strength = o.strength * plan.encodeStrength;
  eo.dither = o.dither;
  eo.keepOverRange = o.keepOverRange;
  encodePixels(work, &orig, eo, dst);
  if (o.stats) {
    o.stats->encodeMs = nowMs() - te;
    o.stats->totalMs = nowMs() - t0;
  }
  return true;
}

}  // namespace cfx
