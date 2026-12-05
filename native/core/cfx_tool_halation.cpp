// ChimeraFX native — Halation (engine/src/tools/70-extras.js).
//
// Highlight energy above a threshold is blurred at two sizes (LS.blur.blur) and the part that
// spreads beyond the highlights is added back as a warm rim.
#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "cfx_blur.h"
#include "cfx_color.h"
#include "cfx_js.h"
#include "cfx_parallel.h"
#include "cfx_tools.h"

namespace cfx {

void toolHalation(Image& img, const Json& p, const ToolContext& ctx) {
  const int w = img.width, h = img.height;
  if (!(w > 0 && h > 0)) return;
  const size_t n = img.pixels();
  float* rgb = img.rgb.data();
  const float* al = img.hasAlpha() ? img.alpha.data() : nullptr;
  const double thr = color::srgbToLinear(p["threshold"].num(0.82)), knee = js::max(0.02, thr * 0.5);
  std::vector<float> src(n);
  parallelRows(h, rowsPerBand(size_t(w) * 3), [&](int y0, int y1) {
    for (size_t i = size_t(y0) * w, e = size_t(y1) * w; i < e; i++) {
      const float* o = rgb + i * 3;
      const double y = color::LR * o[0] + color::LG * o[1] + color::LB * o[2];
      const double t = util::smoothstep(thr, thr + knee, y);
      src[i] = float(t * js::min(y, 4));
      if (al) src[i] = float(src[i] * double(al[i]));
    }
  });
  const double sigma = js::max(0.5, p["size"].num(0.012) * ctx.unit);
  const std::vector<float> nearB = blur::blur(src.data(), w, h, 1, sigma);
  const std::vector<float> farB = blur::blur(src.data(), w, h, 1, sigma * 3.5);
  double tint[3];
  color::hexToLinear(p["tint"].str("#ff3c14"), tint);
  double ty = color::LR * tint[0] + color::LG * tint[1] + color::LB * tint[2];
  if (!(ty != 0) || ty != ty) ty = 1;  // (luma || 1)
  const double tr = tint[0] / ty, tg = tint[1] / ty, tb = tint[2] / ty;
  const double k = p["intensity"].num(1);
  parallelRows(h, rowsPerBand(size_t(w) * 3), [&](int y0, int y1) {
    for (size_t j = size_t(y0) * w, e = size_t(y1) * w; j < e; j++) {
      // Halo = spread highlight energy minus what is already there: a rim around bright
      // sources that vanishes inside large uniformly bright areas.
      const double halo = js::max(0, 0.6 * nearB[j] + 0.4 * farB[j] - src[j]) * k;
      if (halo <= 0) continue;
      float* q = rgb + j * 3;
      q[0] = float(q[0] + halo * tr);
      q[1] = float(q[1] + halo * tg);
      q[2] = float(q[2] + halo * tb);
    }
  });
}

}  // namespace cfx
