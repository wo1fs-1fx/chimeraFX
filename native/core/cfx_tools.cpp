// ChimeraFX native — registry of the native spatial tools.
#include "cfx_tools.h"

#include <cmath>

namespace cfx {

ToolContext toolContext(int width, int height, int sourceWidth, int sourceHeight, bool hdr) {
  ToolContext c;
  c.width = width;
  c.height = height;
  c.unit = 0.5 * std::sqrt(double(width) * width + double(height) * height);
  c.sourceWidth = sourceWidth > 0 ? sourceWidth : width;
  c.sourceHeight = sourceHeight > 0 ? sourceHeight : height;
  c.scale = double(width) / c.sourceWidth;
  c.hdr = hdr;
  return c;
}

SpatialFn nativeSpatialTool(const std::string& type) {
  if (type == "grain") return toolGrain;
  if (type == "vignette") return toolVignette;
  if (type == "glow") return toolGlow;
  if (type == "diffusion") return toolDiffusion;
  if (type == "halation") return toolHalation;
  if (type == "clarity") return toolClarity;
  if (type == "skinSmooth") return toolSkinSmooth;
  if (type == "sharpen") return toolSharpen;
  if (type == "edgeSoftness") return toolEdgeSoftness;
  if (type == "swingTilt") return toolSwingTilt;
  return nullptr;
}

}  // namespace cfx
