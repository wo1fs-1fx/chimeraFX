// ChimeraFX native — pass compositing (engine/src/core/85-blend.js).
#include "cfx_blend.h"

#include <algorithm>
#include <cmath>

#include "cfx_color.h"
#include "cfx_parallel.h"

namespace cfx {

namespace {

inline double sep(BlendMode mode, double b, double t) {
  switch (mode) {
    case BlendMode::Multiply: return b * t;
    case BlendMode::Screen: return b + t - b * t;
    case BlendMode::Overlay: return b <= 0.5 ? 2 * b * t : 1 - 2 * (1 - b) * (1 - t);
    case BlendMode::SoftLight:
      return t <= 0.5 ? 2 * b * t + b * b * (1 - 2 * t) : 2 * b * (1 - t) + std::sqrt(b) * (2 * t - 1);
    default: return t;
  }
}
inline bool carriesHeadroom(BlendMode m) {
  return m == BlendMode::Screen || m == BlendMode::Overlay || m == BlendMode::SoftLight;
}
inline double separable(BlendMode mode, double b, double t, bool hdr) {
  if (hdr && b > 1 && carriesHeadroom(mode)) return sep(mode, 1, t) + (b - 1);
  return sep(mode, b, t);
}
inline double lum(double r, double g, double b) { return 0.3 * r + 0.59 * g + 0.11 * b; }
inline void clipColor(double c[3], bool hdr) {
  double L = lum(c[0], c[1], c[2]);
  double n = std::min(c[0], std::min(c[1], c[2])), x = std::max(c[0], std::max(c[1], c[2])), k;
  if (n < 0) { k = L / (L - n); c[0] = L + (c[0] - L) * k; c[1] = L + (c[1] - L) * k; c[2] = L + (c[2] - L) * k; }
  if (!hdr && x > 1) { k = (1 - L) / (x - L); c[0] = L + (c[0] - L) * k; c[1] = L + (c[1] - L) * k; c[2] = L + (c[2] - L) * k; }
}
// B.pixel for luminosity / color: out = SetLum(from, Lum(lumOf)), clipped.
inline void nonSeparable(BlendMode mode, const double b3[3], const double t3[3], double out[3], bool hdr) {
  const double* lumOf = mode == BlendMode::Luminosity ? t3 : b3;
  const double* from = mode == BlendMode::Luminosity ? b3 : t3;
  double d = lum(lumOf[0], lumOf[1], lumOf[2]) - lum(from[0], from[1], from[2]);
  out[0] = from[0] + d; out[1] = from[1] + d; out[2] = from[2] + d;
  clipColor(out, hdr);
}

}  // namespace

BlendMode blendModeFrom(const std::string& n) {
  if (n == "multiply") return BlendMode::Multiply;
  if (n == "screen") return BlendMode::Screen;
  if (n == "overlay") return BlendMode::Overlay;
  if (n == "softLight") return BlendMode::SoftLight;
  if (n == "luminosity") return BlendMode::Luminosity;
  if (n == "color") return BlendMode::Color;
  return BlendMode::Normal;
}

void encodeDisplay(const Image& img, bool hdr, DisplayBuffer& out) {
  const size_t n = img.rgb.size();
  out.hdr = hdr;
  const float* rgb = img.rgb.data();
  if (hdr) { out.f32.resize(n); out.u16.clear(); } else { out.u16.resize(n); out.f32.clear(); }
  const int w = img.width;
  parallelRows(img.height, 16, [&](int y0, int y1) {
    for (size_t i = size_t(y0) * w * 3, e = size_t(y1) * w * 3; i < e; i++) {
      double v = rgb[i];
      if (hdr) out.f32[i] = float(v > 1 ? color::linearToSrgb(v) : color::encode01(v));
      else out.u16[i] = uint16_t(color::jsRound(color::encode01(v) * 65535));
    }
  });
  out.alpha = img.alpha;
}

void decodeDisplay(const DisplayBuffer& acc, int w, int h, Image& out) {
  const size_t n = size_t(w) * h;
  out.width = w;
  out.height = h;
  out.rgb.resize(n * 3);
  float* rgb = out.rgb.data();
  const bool hdr = acc.hdr;
  const float* TU = color::decodeTableU16();
  parallelRows(h, 16, [&](int y0, int y1) {
    for (size_t i = size_t(y0) * w * 3, e = size_t(y1) * w * 3; i < e; i++) {
      if (!hdr) { rgb[i] = TU[acc.u16[i]]; continue; }
      double d = acc.f32[i];
      rgb[i] = float(d > 1 ? color::srgbToLinear(d) : color::decode01(d));
    }
  });
  out.alpha = acc.alpha;
}

void layerOver(DisplayBuffer& acc, const Image& top, BlendMode mode, double opacity) {
  const double a = opacity > 0 ? (opacity < 1 ? opacity : 1) : 0;
  if (!(a > 0)) return;
  const bool hdr = acc.hdr, sdr = !hdr;
  const bool nonSep = mode == BlendMode::Luminosity || mode == BlendMode::Color;
  const bool normal = mode == BlendMode::Normal;
  const int w = top.width;
  const float* src = top.rgb.data();
  const bool withAlpha = !acc.alpha.empty() && top.hasAlpha();
  parallelRows(top.height, 16, [&](int y0, int y1) {
    for (size_t p = size_t(y0) * w, pe = size_t(y1) * w; p < pe; p++) {
      const size_t j = p * 3;
      double t3[3], b3[3], o3[3];
      for (int c = 0; c < 3; c++) {
        // The pass content as display values, quantized like a cached slot would be.
        double v = src[j + c];
        if (hdr) t3[c] = double(float(v > 1 ? color::linearToSrgb(v) : color::encode01(v)));
        else t3[c] = color::jsRound(color::encode01(v) * 65535) / 65535;
        b3[c] = sdr ? acc.u16[j + c] / 65535.0 : double(acc.f32[j + c]);
      }
      if (!nonSep) {
        for (int c = 0; c < 3; c++) {
          double b = b3[c];
          double r = b + a * ((normal ? t3[c] : separable(mode, b, t3[c], hdr)) - b);
          if (sdr) acc.u16[j + c] = uint16_t(color::jsRound((r > 0 ? (r < 1 ? r : 1) : 0) * 65535));
          else acc.f32[j + c] = float(r > 0 ? r : 0);
        }
      } else {
        nonSeparable(mode, b3, t3, o3, hdr);
        for (int c = 0; c < 3; c++) {
          double r = b3[c] + a * (o3[c] - b3[c]);
          if (sdr) acc.u16[j + c] = uint16_t(color::jsRound((r > 0 ? (r < 1 ? r : 1) : 0) * 65535));
          else acc.f32[j + c] = float(r > 0 ? r : 0);
        }
      }
      if (withAlpha) acc.alpha[p] = float(double(acc.alpha[p]) + a * (double(top.alpha[p]) - double(acc.alpha[p])));
    }
  });
}

}  // namespace cfx
