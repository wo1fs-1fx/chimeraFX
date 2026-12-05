// ChimeraFX native — host pixels in and out (engine/src/core/20-image.js).
#include "cfx_pixels.h"

#include <cmath>
#include <cstdint>
#include <vector>

#include "cfx_color.h"
#include "cfx_parallel.h"

namespace cfx {

namespace {

// Channel slots in memory for R, G, B, A.
inline void slots(const PixelFormat& f, int s[4]) {
  if (f.argb) { s[0] = 1; s[1] = 2; s[2] = 3; s[3] = 0; }
  else { s[0] = 0; s[1] = 1; s[2] = 2; s[3] = 3; }
}

inline const unsigned char* rowPtr(const PixelBuffer& b, int y) {
  return static_cast<const unsigned char*>(b.data) + ptrdiff_t(y) * b.rowBytes;
}
inline unsigned char* rowPtr(PixelBuffer& b, int y) {
  return static_cast<unsigned char*>(b.data) + ptrdiff_t(y) * b.rowBytes;
}

inline double readRaw(const unsigned char* row, int depth, int index) {
  switch (depth) {
    case 8: return row[index];
    case 16: return reinterpret_cast<const uint16_t*>(row)[index];
    default: return reinterpret_cast<const float*>(row)[index];
  }
}

// Deterministic TPDF dither in [-1, 1) LSB (20-image.js).
inline double dither(int x, int y, int c) {
  double h1 = util::hash2(x, y, 7919 + c), h2 = util::hash2(x, y, 104729 + c);
  return (h1 - h2) / 4294967296.0;
}

}  // namespace

void OriginalPixels::rowStraight(int y, double* out) const {
  const PixelFormat& f = b_.fmt;
  int s[4];
  slots(f, s);
  const unsigned char* row = rowPtr(b_, y);
  const double max = f.depth == 32 ? 1.0 : f.maxValue;
  for (int x = 0; x < b_.width; x++) {
    const int base = x * 4;
    double r = readRaw(row, f.depth, base + s[0]);
    double g = readRaw(row, f.depth, base + s[1]);
    double b = readRaw(row, f.depth, base + s[2]);
    double a = readRaw(row, f.depth, base + s[3]);
    if (f.premultiplied) {
      double an = a / max;
      if (!(an > 0)) r = g = b = 0;
      else if (an < 1) {
        r /= an; g /= an; b /= an;
        if (f.depth != 32) {  // integer formats: keep the straight values in range
          if (r > max) r = max;
          if (g > max) g = max;
          if (b > max) b = max;
        }
      }
    }
    double* o = out + base;
    o[0] = r; o[1] = g; o[2] = b; o[3] = a;
  }
}

double OriginalPixels::linearOf(double raw) const {
  const PixelFormat& f = b_.fmt;
  if (f.depth == 8) {
    if (f.linear) return raw / 255;
    if (raw >= 0 && raw <= 255 && raw == std::floor(raw)) return color::decodeTable8()[int(raw)];
    return color::srgbToLinear(raw / 255);
  }
  if (f.depth == 16) {
    const double max = f.maxValue > 0 ? f.maxValue : 32768;
    if (max == 32768 && !f.linear) {
      double v = raw < 32768 ? raw : 32768;
      if (v >= 0 && v == std::floor(v)) return color::decodeTable16()[int(v)];
      return color::srgbToLinear(v / 32768);
    }
    double v = raw / max;
    return f.linear ? v : color::srgbToLinear(v);
  }
  double v = (raw > 0 && std::isfinite(raw)) ? raw : 0;
  return f.linear ? v : color::srgbToLinear(v);
}

double OriginalPixels::alphaOf(double raw) const {
  const PixelFormat& f = b_.fmt;
  if (f.depth == 8) return raw / 255;
  if (f.depth == 16) {
    double v = raw / (f.maxValue > 0 ? f.maxValue : 32768);
    return v < 1 ? v : 1;
  }
  return util::clamp01(raw);
}

void decodePixels(const OriginalPixels& src, Image& out) {
  const int w = src.width(), h = src.height();
  if (out.width != w || out.height != h || out.rgb.size() != size_t(w) * h * 3) {
    out.width = w;
    out.height = h;
    out.rgb.resize(size_t(w) * h * 3);
  }
  out.alpha.resize(size_t(w) * h);
  parallelRows(h, 16, [&](int y0, int y1) {
    std::vector<double> row(size_t(w) * 4);
    for (int y = y0; y < y1; y++) {
      src.rowStraight(y, row.data());
      float* rgb = out.rgb.data() + size_t(y) * w * 3;
      float* a = out.alpha.data() + size_t(y) * w;
      for (int x = 0; x < w; x++) {
        const double* p = row.data() + x * 4;
        rgb[x * 3] = float(src.linearOf(p[0]));
        rgb[x * 3 + 1] = float(src.linearOf(p[1]));
        rgb[x * 3 + 2] = float(src.linearOf(p[2]));
        a[x] = float(src.alphaOf(p[3]));
      }
    }
  });
}

void flattenToward(Image& img, const OriginalPixels& orig, double s, bool linear) {
  const int w = img.width, h = img.height;
  s = util::clamp01(util::finite(s, 1));
  float* rgb = img.rgb.data();
  if (s >= 1) {
    // Display mode only clips; linear mode leaves the image unchanged.
    if (!linear) {
      parallelRows(h, 16, [&](int y0, int y1) {
        for (size_t i = size_t(y0) * w * 3, e = size_t(y1) * w * 3; i < e; i++)
          rgb[i] = float(color::decode01(color::encode01(rgb[i])));
      });
    }
    return;
  }
  const PixelFormat& f = orig.fmt();
  const double max = f.depth == 32 ? 1.0 : (f.depth == 16 ? (f.maxValue > 0 ? f.maxValue : 32768) : 255);
  const bool srcLinear = f.linear;
  parallelRows(h, 16, [&](int y0, int y1) {
    std::vector<double> row(size_t(w) * 4);
    for (int y = y0; y < y1; y++) {
      orig.rowStraight(y, row.data());
      float* px = rgb + size_t(y) * w * 3;
      for (int x = 0; x < w; x++) {
        for (int c = 0; c < 3; c++) {
          double raw = row[x * 4 + c], v = px[x * 3 + c];
          if (linear) {
            double ol = orig.linearOf(raw);  // decoded exactly like the source (0 for raw <= 0)
            px[x * 3 + c] = float(ol + (v - ol) * s);
          } else {
            double d0 = srcLinear ? color::encode01(raw / max) : (raw > 0 ? (raw < max ? raw / max : 1) : 0);
            px[x * 3 + c] = float(color::decode01(d0 + (color::encode01(v) - d0) * s));
          }
        }
      }
    }
  });
}

void encodePixels(const Image& img, const OriginalPixels* original, const EncodeOptions& opts, PixelBuffer& dst) {
  const int w = img.width, h = img.height;
  const PixelFormat& f = dst.fmt;
  const int depth = f.depth;
  const double max = depth == 16 ? (f.maxValue > 0 ? f.maxValue : 32768) : (depth == 8 ? 255 : 1);
  double s = opts.strength;
  s = s < 0 ? 0 : (s > 1 ? 1 : s);
  const OriginalPixels* orig = s >= 1 ? nullptr : original;
  const bool doDither = depth == 8 && opts.dither;
  const bool alphaPlane = img.hasAlpha();
  int sl[4];
  slots(f, sl);
  parallelRows(h, 16, [&](int y0, int y1) {
    std::vector<double> o(orig ? size_t(w) * 4 : 0);
    for (int y = y0; y < y1; y++) {
      if (orig) orig->rowStraight(y, o.data());
      unsigned char* row = rowPtr(dst, y);
      const float* rgb = img.rgb.data() + size_t(y) * w * 3;
      for (int x = 0; x < w; x++) {
        const size_t i = size_t(y) * w + x;
        // Alpha first: premultiplied output needs it.
        double a = alphaPlane ? double(img.alpha[i]) * max : max;
        if (orig && !alphaPlane) a = o[x * 4 + 3];
        double aOut = depth == 32 ? a : color::jsRound(a);
        double an = aOut / max;
        double e[3];
        for (int c = 0; c < 3; c++) {
          double v = rgb[x * 3 + c];
          if (depth == 32) {
            double ev;
            if (f.linear) ev = v > 0 ? v : 0;
            else if (opts.keepOverRange && v > 1) ev = color::linearToSrgb(v);
            else ev = color::encode01(v);
            if (orig) { double oc = o[x * 4 + c]; ev = oc + (ev - oc) * s; }
            if (f.premultiplied) ev *= an;
            e[c] = ev;
            continue;
          }
          double ev = color::encode01(v) * max;
          if (orig) { double oc = o[x * 4 + c]; ev = oc + (ev - oc) * s; }
          if (doDither) ev += dither(x, y, c) * 0.5;
          if (f.premultiplied) ev *= an;
          ev = color::jsRound(ev);
          e[c] = ev < 0 ? 0 : (ev > max ? max : ev);
        }
        const int base = x * 4;
        switch (depth) {
          case 8: {
            unsigned char* p = row;
            p[base + sl[0]] = (unsigned char)e[0];
            p[base + sl[1]] = (unsigned char)e[1];
            p[base + sl[2]] = (unsigned char)e[2];
            p[base + sl[3]] = (unsigned char)(aOut < 0 ? 0 : (aOut > 255 ? 255 : aOut));
            break;
          }
          case 16: {
            uint16_t* p = reinterpret_cast<uint16_t*>(row);
            p[base + sl[0]] = (uint16_t)e[0];
            p[base + sl[1]] = (uint16_t)e[1];
            p[base + sl[2]] = (uint16_t)e[2];
            p[base + sl[3]] = (uint16_t)(aOut < 0 ? 0 : (aOut > max ? max : aOut));
            break;
          }
          default: {
            float* p = reinterpret_cast<float*>(row);
            p[base + sl[0]] = float(e[0]);
            p[base + sl[1]] = float(e[1]);
            p[base + sl[2]] = float(e[2]);
            p[base + sl[3]] = float(aOut);
          }
        }
      }
    }
  });
}

}  // namespace cfx
