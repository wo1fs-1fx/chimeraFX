// ChimeraFX native — applying baked 3D LUTs (engine/src/core/70-lut3d.js).
#include "cfx_lut.h"

#include <cmath>

#include "cfx_color.h"
#include "cfx_parallel.h"

namespace cfx {

namespace {

constexpr double XMAX = 16, LOG2_XMAX = 4;
constexpr int SH_N = 16384;

double shape(double x) {
  if (!(x > 0)) return 0;
  if (x <= 1) return 0.8 * color::linearToSrgb(x);
  if (x >= XMAX) return 1;
  return 0.8 + 0.2 * (std::log(x) / M_LN2) / LOG2_XMAX;
}

// The engine's fast shaper: a table over q = sqrt(x / XMAX), linearly interpolated.
const float* shaperTable() {
  static const std::vector<float> T = [] {
    std::vector<float> t(SH_N + 2);
    for (int i = 0; i <= SH_N + 1; i++) {
      double q = double(i) / SH_N;
      if (q > 1) q = 1;
      t[i] = float(shape(q * q * XMAX));
    }
    return t;
  }();
  return T.data();
}

inline double shapeFast(double v, const float* T) {
  if (!(v > 0)) return 0;
  if (v >= XMAX) return 1;
  double f = std::sqrt(v / XMAX) * SH_N;
  int i = int(f);
  return double(T[i]) + (double(T[i + 1]) - double(T[i])) * (f - i);
}

}  // namespace

void applyLutRange(const Lut3D& lut, float* buf, size_t start, size_t end) {
  const int N = lut.size, N1 = N - 1;
  const float* D = lut.data.data();
  const int dR = 3, dG = 3 * N, dB = 3 * N * N;
  const float* T = shaperTable();
  for (size_t px = start; px < end; px++) {
    float* o = buf + px * 3;
    double r = shapeFast(o[0], T), g = shapeFast(o[1], T), b = shapeFast(o[2], T);
    double fr = r * N1, fg = g * N1, fb = b * N1;
    int ir = int(fr), ig = int(fg), ib = int(fb);
    if (ir >= N1) ir = N1 - 1;
    if (ig >= N1) ig = N1 - 1;
    if (ib >= N1) ib = N1 - 1;
    fr -= ir; fg -= ig; fb -= ib;
    const int base = (ib * N + ig) * N * 3 + ir * 3;
    const int c000 = base, c111 = base + dR + dG + dB;
    int a1, a2;
    double w0, w1, w2, w3;
    if (fr > fg) {
      if (fg > fb) { a1 = base + dR; a2 = base + dR + dG; w0 = 1 - fr; w1 = fr - fg; w2 = fg - fb; w3 = fb; }
      else if (fr > fb) { a1 = base + dR; a2 = base + dR + dB; w0 = 1 - fr; w1 = fr - fb; w2 = fb - fg; w3 = fg; }
      else { a1 = base + dB; a2 = base + dR + dB; w0 = 1 - fb; w1 = fb - fr; w2 = fr - fg; w3 = fg; }
    } else {
      if (fb > fg) { a1 = base + dB; a2 = base + dG + dB; w0 = 1 - fb; w1 = fb - fg; w2 = fg - fr; w3 = fr; }
      else if (fb > fr) { a1 = base + dG; a2 = base + dG + dB; w0 = 1 - fg; w1 = fg - fb; w2 = fb - fr; w3 = fr; }
      else { a1 = base + dG; a2 = base + dR + dG; w0 = 1 - fg; w1 = fg - fr; w2 = fr - fb; w3 = fb; }
    }
    for (int c = 0; c < 3; c++)
      o[c] = float(w0 * D[c000 + c] + w1 * D[a1 + c] + w2 * D[a2 + c] + w3 * D[c111 + c]);
  }
}

void applyLut(const Lut3D& lut, Image& img) {
  if (lut.size < 2 || lut.data.size() != size_t(lut.size) * lut.size * lut.size * 3) return;
  const int w = img.width;
  float* rgb = img.rgb.data();
  parallelRows(img.height, 8, [&](int y0, int y1) {
    applyLutRange(lut, rgb, size_t(y0) * w, size_t(y1) * w);
  });
}

}  // namespace cfx
