// ChimeraFX native — spatial tools ported from the JavaScript engine.
//
// A tool here must render exactly what its JS `spatial(img, params, ctx)` renders
// (engine/src/tools/*.js); native/test/compare.test.mjs checks every one against the engine.
// Tools without a native port run in the engine itself (see cfx_engine.h).
#pragma once

#include <cstdint>
#include <string>

#include "cfx_image.h"
#include "cfx_json.h"

namespace cfx {

/** The parts of the engine's render context (LS.makeContext + per-tool seed) tools read. */
struct ToolContext {
  int width = 0, height = 0;
  double unit = 0;              // half the image diagonal in pixels
  double scale = 1;             // width / sourceWidth (< 1 on a reduced-resolution render)
  int sourceWidth = 0, sourceHeight = 0;
  int32_t seed = 0;             // LS.noise.seedFrom(tool id)
  bool hdr = false;
};

/** The context of a frame (LS.makeContext): sourceWidth/Height 0 = the frame's own size. */
ToolContext toolContext(int width, int height, int sourceWidth, int sourceHeight, bool hdr);

using SpatialFn = void (*)(Image& img, const Json& params, const ToolContext& ctx);

/** The native implementation of a spatial tool type, or nullptr. */
SpatialFn nativeSpatialTool(const std::string& type);

// The ports.
void toolGrain(Image& img, const Json& params, const ToolContext& ctx);        // cfx_tool_grain.cpp
void toolVignette(Image& img, const Json& params, const ToolContext& ctx);     // cfx_tool_vignette.cpp
void toolGlow(Image& img, const Json& params, const ToolContext& ctx);         // cfx_tool_optics.cpp
void toolDiffusion(Image& img, const Json& params, const ToolContext& ctx);    // cfx_tool_optics.cpp
void toolHalation(Image& img, const Json& params, const ToolContext& ctx);     // cfx_tool_halation.cpp
void toolClarity(Image& img, const Json& params, const ToolContext& ctx);      // cfx_tool_finishing.cpp
void toolSkinSmooth(Image& img, const Json& params, const ToolContext& ctx);   // cfx_tool_finishing.cpp
void toolSharpen(Image& img, const Json& params, const ToolContext& ctx);      // cfx_tool_finishing.cpp
void toolEdgeSoftness(Image& img, const Json& params, const ToolContext& ctx); // cfx_tool_lens.cpp
void toolSwingTilt(Image& img, const Json& params, const ToolContext& ctx);    // cfx_tool_lens.cpp

}  // namespace cfx
