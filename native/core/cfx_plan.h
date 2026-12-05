// ChimeraFX native — render plans: a look compiled by the JS engine for one frame size, and
// the renderer that runs it (LS.runLook in engine/src/core/90-pipeline.js).
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "cfx_blend.h"
#include "cfx_engine.h"
#include "cfx_json.h"
#include "cfx_lut.h"
#include "cfx_pixels.h"
#include "cfx_tools.h"

namespace cfx {

struct PlanStep {
  enum Kind { Color, Flatten, Spatial };
  Kind kind = Color;
  // Color: a run of color tools baked into one LUT.
  std::shared_ptr<const Lut3D> lut;
  std::vector<std::string> tools;
  // Flatten: blend toward the original by the look's strength before Top.
  double strength = 1;
  bool linear = false;
  // Spatial: a tool that looks at neighbors or positions.
  std::string type, name;
  Json params;
  int32_t seed = 0;
  int ref = -1;                // index of the step in the engine's program (JS fallback)
  SpatialFn native = nullptr;  // the native port, if there is one

  std::string label() const;
};

struct PlanPass {
  std::string name;
  bool previous = false;  // reads the composite below it instead of the original
  BlendMode blend = BlendMode::Normal;
  double opacity = 1;
  std::vector<PlanStep> steps;
};

struct Plan {
  std::shared_ptr<Engine> engine;  // compiled it; runs the spatial tools without a native port
  int handle = 0;
  std::string name;
  bool multiPass = false;
  double strength = 1, encodeStrength = 1;
  bool hdr = false;
  int lutSize = 0, width = 0, height = 0, sourceWidth = 0, sourceHeight = 0;
  std::vector<PlanStep> steps;   // a plain chain (multiPass false)
  std::vector<PlanPass> passes;  // multiPass: the passes, bottom to top...
  std::vector<PlanStep> tail;    // ...then flatten + Top
  std::vector<std::string> warnings;

  ~Plan();
  /** Spatial steps without a native port (they run in the JS engine). */
  std::vector<std::string> jsSteps() const;
};

/**
 * Compiles `lookText` for one frame size with the engine and fetches its LUTs (shared with
 * other plans through a small cache). nullptr and `error` on failure.
 */
std::shared_ptr<Plan> buildPlan(const std::shared_ptr<Engine>& engine, const std::string& lookText,
                                const CompileOptions& opts, std::string& error);

struct RenderStats {
  struct Step {
    std::string label;
    double ms = 0;
    bool native = true;
  };
  std::vector<Step> steps;
  double decodeMs = 0, encodeMs = 0, totalMs = 0;
};

struct RenderOptions {
  /** Multiplies the look's own strength (an effect's Strength or Mix slider). */
  double strength = 1;
  bool dither = true;
  bool keepOverRange = false;  // display-encoded float output keeps values above 1
  bool jsOnly = false;         // run every spatial tool in the engine (tests)
  RenderStats* stats = nullptr;
};

/**
 * Renders `plan` on `src` into `dst` (same size, any formats): decodes, runs the passes,
 * Strength and Top, and encodes with the strength blend, as the Photoshop plugin does.
 */
bool renderPlan(const Plan& plan, const PixelBuffer& src, PixelBuffer& dst, const RenderOptions& opts,
                std::string& error);

}  // namespace cfx
