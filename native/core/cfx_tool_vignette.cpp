// ChimeraFX native — Vignette (engine/src/tools/50-lens.js, LS.masks.radial in 50-masks.js).
#include <algorithm>
#include <cmath>
#include <string>

#include "cfx_color.h"
#include "cfx_masks.h"
#include "cfx_parallel.h"
#include "cfx_tools.h"

namespace cfx {

namespace {

// Positive amounts with a color add a glow of that color (VIGNETTE_GLOW in the engine).
constexpr double VIGNETTE_GLOW = 0.18;

}  // namespace

void toolVignette(Image& img, const Json& p, const ToolContext& ctx) {
  const int w = img.width, h = img.height;
  if (!(w > 0 && h > 0)) return;
  const Json& center = p["center"];
  RadialMask mask(center["x"].num(0.5), center["y"].num(0.5), p["size"].num(0.8), p["softness"].num(0.7),
                  p["roundness"].num(0.5), w, h);
  const double ln = p["amount"].num(0) * M_LN2;
  if (ln == 0) return;
  std::string hex = p["color"].str("#000000");
  if (hex.empty()) hex = "#000000";
  double col[3];
  color::hexToLinear(hex, col);
  const double cr = col[0], cg = col[1], cb = col[2];
  const bool tinted = cr + cg + cb > 0;
  float* rgb = img.rgb.data();
  parallelRows(h, 8, [&](int y0, int y1) {
    for (int y = y0; y < y1; y++) {
      const double v = (y + 0.5) / h;
      float* o = rgb + size_t(y) * w * 3;
      for (int x = 0; x < w; x++, o += 3) {
        double m = mask((x + 0.5) / w, v);
        if (!(m > 0)) continue;
        double k = std::exp(ln * m);
        if (!tinted) {
          o[0] = float(o[0] * k);
          o[1] = float(o[1] * k);
          o[2] = float(o[2] * k);
          continue;
        }
        // Darkening fades toward the color; brightening adds a glow of it.
        double q = k < 1 ? 1 - k : (k - 1) * VIGNETTE_GLOW;
        o[0] = float(o[0] * k + cr * q);
        o[1] = float(o[1] * k + cg * q);
        o[2] = float(o[2] * k + cb * q);
      }
    }
  });
}

}  // namespace cfx
