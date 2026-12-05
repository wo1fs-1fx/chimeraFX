// ChimeraFX native — Clarity, Skin Smoothing and Sharpen (engine/src/tools/60-finishing.js).
//
// Clarity and Skin Smoothing share a fast guided filter on log luminance whose statistics are
// gathered on a power-of-two block grid; Sharpen is an unsharp mask of sqrt-luminance. All
// three scale RGB by a per-pixel ratio (luminance only), and with transparency their
// neighbourhood statistics are alpha weighted.
//
// Threading: block sums are gathered per band of grid rows (each cell from its own image
// rows, in the engine's order); vertical passes run per column band, top to bottom.
#include <algorithm>
#include <cmath>
#include <cstring>
#include <string>
#include <vector>

#include "cfx_blur.h"
#include "cfx_color.h"
#include "cfx_js.h"
#include "cfx_parallel.h"
#include "cfx_tools.h"

namespace cfx {

namespace {

constexpr double LR = 0.2126, LG = 0.7152, LB = 0.0722;

// Tuning constants (CLARITY, SKIN, SHARPEN in the engine).
constexpr double CLARITY_TOE = 0.01, CLARITY_EPS = 0.25, CLARITY_EPS_NEG = 0.06, CLARITY_GAIN = 2,
                 CLARITY_GAIN_NEG = 1, CLARITY_LIMIT = 0.4, CLARITY_GLOW = 0.5;
constexpr double SKIN_TOE = 0.01, SKIN_EPS = 0.06;
constexpr double SHARPEN_MIN_SIGMA = 0.3, SHARPEN_KNEE = 0.6, SHARPEN_FLOOR = 0.3, SHARPEN_CEIL = 4;
const double SHARPEN_MATCH_FREQ = 0.75 * M_PI;

double unitOf(const ToolContext& ctx, int w, int h) {
  return ctx.unit > 0 ? ctx.unit : 0.5 * std::sqrt(double(w) * w + double(h) * h);
}

// ---------------------------------------------------------------------------------------------
// Small Gaussian blurs (pixel-area integrated kernels).
// ---------------------------------------------------------------------------------------------

/** erf, Abramowitz & Stegun 7.1.26. */
double erfAS(double x) {
  const double s = x < 0 ? -1 : 1;
  x = x < 0 ? -x : x;
  const double t = 1 / (1 + 0.3275911 * x);
  const double y =
      1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t *
              std::exp(-x * x);
  return s * y;
}

/** Half kernel (k[0] = center) of a Gaussian integrated over each pixel's area (float, as in JS). */
std::vector<float> gaussKernel(double sigma) {
  sigma = js::max(1e-3, sigma);
  const int rad = int(js::max(1, std::ceil(3 * sigma + 0.5)));
  std::vector<float> k(size_t(rad) + 1);
  double sum = 0;
  const double inv = 1 / (M_SQRT2 * sigma);
  for (int i = 0; i <= rad; i++) {
    k[i] = float(0.5 * (erfAS((i + 0.5) * inv) - erfAS((i - 0.5) * inv)));
    sum += i ? 2 * double(k[i]) : double(k[i]);
  }
  for (int i = 0; i <= rad; i++) k[i] = float(k[i] / sum);
  return k;
}

/** High-pass response 1 - K(omega) of a symmetric half kernel at frequency omega (rad/px). */
double highPass(const std::vector<float>& k, double omega) {
  double g = k[0];
  for (size_t j = 1; j < k.size(); j++) g += 2 * double(k[j]) * std::cos(double(j) * omega);
  return 1 - g;
}

/**
 * Separable Gaussian of an interleaved float buffer into dst (may equal src) (blurInto).
 * Horizontal: the interior columns accumulate tap by tap in float, the edge columns in double
 * (as the engine's spans do); vertical: in float, in place, per column band.
 */
void blurInto(const float* src, float* dst, int w, int h, int ch, double sigma) {
  const size_t n = size_t(w) * h * ch;
  if (!(sigma > 0.05) || !w || !h) {
    if (dst != src) std::memcpy(dst, src, n * sizeof(float));
    return;
  }
  if (sigma > 6) {
    if (dst != src) std::memcpy(dst, src, n * sizeof(float));
    blur::gaussianInPlace(dst, w, h, ch, sigma);
    return;
  }
  const std::vector<float> k = gaussKernel(sigma);
  const int rad = int(k.size()) - 1, rowLen = w * ch, R = rad + 1;
  const int lo = rad < w ? rad : w, hi = w - rad > lo ? w - rad : lo, mid = (hi - lo) * ch;
  const double k0 = k[0];
  parallelRows(h, rowsPerBand(size_t(rowLen) * R), [&](int y0, int y1) {
    std::vector<float> copy(dst == src ? size_t(rowLen) : 0);
    for (int y = y0; y < y1; y++) {
      const size_t base = size_t(y) * rowLen;
      const float* s = src + base;
      if (dst == src) {
        std::memcpy(copy.data(), s, size_t(rowLen) * sizeof(float));
        s = copy.data();
      }
      float* d = dst + base;
      for (int i = 0; i < rowLen; i++) d[i] = float(s[i] * k0);
      for (int j = 1; j <= rad; j++) {
        const double kj = k[j];
        const int sh = j * ch, o = lo * ch;
        for (int i = 0; i < mid; i++) d[o + i] = float(d[o + i] + (double(s[o + i - sh]) + double(s[o + i + sh])) * kj);
      }
      // Clamped taps for the first / last columns (edgeColumns).
      const int last = w - 1;
      auto edge = [&](int x0, int x1) {
        for (int x = x0; x < x1; x++) {
          for (int c = 0; c < ch; c++) {
            double acc = s[x * ch + c] * k0;
            for (int j = 1; j <= rad; j++) {
              const int xl = x - j, xr = x + j;
              acc += (double(s[(xl < 0 ? 0 : xl) * ch + c]) + double(s[(xr > last ? last : xr) * ch + c])) * double(k[j]);
            }
            d[x * ch + c] = float(acc);
          }
        }
      };
      edge(0, lo);
      edge(hi, w);
    }
  });
  // Vertical, in place on dst: a ring keeps the input rows y - rad .. y of the band's columns.
  parallelColumns(rowLen, h * R, [&](int i0, int i1) {
    const int cw = i1 - i0;
    std::vector<float> ring(size_t(R) * cw);
    for (int y = 0; y < h; y++) {
      float* o = dst + size_t(y) * rowLen + i0;
      float* slot = ring.data() + size_t(y % R) * cw;
      std::memcpy(slot, o, size_t(cw) * sizeof(float));
      for (int i = 0; i < cw; i++) o[i] = float(slot[i] * k0);
      for (int j = 1; j <= rad; j++) {
        const int yu = y - j < 0 ? 0 : y - j, yd = y + j < h ? y + j : h - 1;
        const float* a = ring.data() + size_t(yu % R) * cw;
        const float* b = yd > y ? dst + size_t(yd) * rowLen + i0 : slot;
        const double kj = k[j];
        for (int i = 0; i < cw; i++) o[i] = float(o[i] + (double(a[i]) + double(b[i])) * kj);
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Fast guided filter on log luminance (clarity and skinSmooth).
// ---------------------------------------------------------------------------------------------

constexpr double MAX_FULLRES_GRID = 1 << 22;

struct Grid {
  int s, shift, lw, lh;
  double sigma;
};
/** Block grid: s is a power of two with sigma / s in [1.25, 2.5) px where the image allows. */
Grid gridFor(double sigma, int w, int h) {
  int s = 1, shift = 0;
  while (sigma >= 2.5 * s && w >= 16 * s && h >= 16 * s) {
    s *= 2;
    shift++;
  }
  if (s == 1 && double(w) * h > MAX_FULLRES_GRID && w >= 32 && h >= 32) {
    s = 2;
    shift = 1;
  }
  return {s, shift, int(std::ceil(double(w) / s)), int(std::ceil(double(h) / s)), sigma / s};
}

/** The alpha plane when the image has (partly) transparent pixels, else nullptr. */
const float* transparency(const Image& img) {
  if (!img.hasAlpha()) return nullptr;
  const float* al = img.alpha.data();
  for (size_t i = 0, n = img.pixels(); i < n; i++) if (!(al[i] >= 0.99999)) return al;
  return nullptr;
}

inline double clampAlpha(double a) { return a > 0 ? (a < 1 ? a : 1) : 0; }

inline double lumaAt(const float* rgb, size_t i) {
  const float* o = rgb + i * 3;
  return LR * o[0] + LG * o[1] + LB * o[2];
}

/** Plane of ln(Y + toe) (NaN / negative luminance treated as 0). */
std::vector<float> logLuma(const float* rgb, int w, int h, double toe) {
  std::vector<float> out(size_t(w) * h);
  parallelRows(h, rowsPerBand(size_t(w) * 8), [&](int y0, int y1) {
    for (size_t i = size_t(y0) * w, e = size_t(y1) * w; i < e; i++) {
      const double y = lumaAt(rgb, i);
      out[i] = float(std::log((y > 0 ? y : 0) + toe));
    }
  });
  return out;
}

/** In-place separable 3-tap smoothing [a, 1 - 2a, a], clamp-to-edge (smooth3). */
void smooth3(float* P, int w, int h, double a) {
  if (!(a > 0)) return;
  const double c = 1 - 2 * a;
  if (w > 1) {
    parallelRows(h, rowsPerBand(size_t(w)), [&](int y0, int y1) {
      for (int y = y0; y < y1; y++) {
        float* row = P + size_t(y) * w;
        double prev = row[0];
        int i = 0;
        for (; i < w - 1; i++) {
          const double cur = row[i];
          row[i] = float(a * (prev + double(row[i + 1])) + c * cur);
          prev = cur;
        }
        row[i] = float(a * prev + (1 - a) * double(row[i]));
      }
    });
  }
  if (h > 1) {
    parallelColumns(w, h, [&](int x0, int x1) {
      std::vector<float> up(P + x0, P + x1);
      for (int y = 0; y < h; y++) {
        float* row = P + size_t(y) * w;
        const float* dn = P + size_t(y < h - 1 ? y + 1 : y) * w;
        for (int x = x0; x < x1; x++) {
          const float cur = row[x];
          row[x] = float(a * (double(up[x - x0]) + double(dn[x])) + c * double(cur));
          up[x - x0] = cur;
        }
      }
    });
  }
}

/** Weight of the pixel-scale pre-smoothing: fades out on reduced-resolution renders. */
double presmoothWeight(const ToolContext& ctx) {
  const double sc = ctx.scale > 0 ? js::min(1, ctx.scale) : 1;
  return 0.25 * sc * sc;
}

/** smooth3 of the log-luminance plane, alpha weighted when al is given (in place). */
void presmooth(std::vector<float>& L, const float* al, const float* rgb, int w, int h, double toe, double a) {
  if (!(a > 0)) return;
  if (!al) {
    smooth3(L.data(), w, h, a);
    return;
  }
  std::vector<float> A(size_t(w) * h);
  parallelRows(h, rowsPerBand(size_t(w)), [&](int y0, int y1) {
    for (size_t i = size_t(y0) * w, e = size_t(y1) * w; i < e; i++) {
      const double av = clampAlpha(al[i]);
      A[i] = float(av);
      L[i] = float(av * L[i]);
    }
  });
  smooth3(L.data(), w, h, a);
  smooth3(A.data(), w, h, a);
  parallelRows(h, rowsPerBand(size_t(w) * 4), [&](int y0, int y1) {
    for (size_t i = size_t(y0) * w, e = size_t(y1) * w; i < e; i++) {
      const double av = A[i];
      if (av > 1e-6) {
        L[i] = float(L[i] / av);
        continue;
      }
      const double y = lumaAt(rgb, i);
      L[i] = float(std::log((y > 0 ? y : 0) + toe));
    }
  });
}

/**
 * Block means of a L, a L^2 and a on grid g (blockMoments): stride 3, or 4 with alpha al
 * (a = the pixel's alpha instead of 1; the 4th channel is filled in by coeffSpan).
 */
std::vector<float> blockMoments(const float* L, const float* al, int w, int h, const Grid& g) {
  const int sh = g.shift, lw = g.lw, lh = g.lh, ch = al ? 4 : 3;
  std::vector<float> out(size_t(lw) * lh * ch);
  if (g.s == 1) {
    parallelRows(h, rowsPerBand(size_t(w) * ch), [&](int y0, int y1) {
      for (size_t i = size_t(y0) * w, e = size_t(y1) * w; i < e; i++) {
        const double v = L[i];
        float* o = out.data() + i * ch;
        if (al) {
          const double a = clampAlpha(al[i]);
          o[0] = float(a * v);
          o[1] = float(a * v * v);
          o[2] = float(a);
        } else {
          o[0] = float(v);
          o[1] = float(v * v);
          o[2] = 1;
        }
      }
    });
    return out;
  }
  // Sums in double per grid row band (each band reads the image rows of its own grid rows).
  parallelRows(lh, std::max(1, rowsPerBand(size_t(w)) >> sh), [&](int ly0, int ly1) {
    std::vector<double> acc(size_t(lw) * ch);
    for (int ly = ly0; ly < ly1; ly++) {
      std::fill(acc.begin(), acc.end(), 0.0);
      const int ys = ly << sh, ye = std::min(h, (ly + 1) << sh);
      for (int y = ys; y < ye; y++) {
        const float* Lr = L + size_t(y) * w;
        if (al) {
          const float* ar = al + size_t(y) * w;
          for (int x = 0; x < w; x++) {
            const double v = Lr[x];
            const double a = clampAlpha(ar[x]);
            double* o = acc.data() + (x >> sh) * 4;
            o[0] += a * v;
            o[1] += a * v * v;
            o[2] += a;
          }
        } else {
          for (int x = 0; x < w; x++) {
            const double v = Lr[x];
            double* o = acc.data() + (x >> sh) * 3;
            o[0] += v;
            o[1] += v * v;
          }
        }
      }
      // Sums -> means (normalizeRow): cells are s x s except at the right / bottom edge.
      const int s = g.s, bh = std::min(s, h - ly * s);
      float* q = out.data() + size_t(ly) * lw * ch;
      for (int lx = 0; lx < lw; lx++) {
        const double inv = 1.0 / (double(bh) * std::min(s, w - lx * s));
        for (int c = 0; c < ch; c++) q[lx * ch + c] = float(acc[size_t(lx) * ch + c] * inv);
        if (!al) q[lx * ch + 2] = 1;
      }
    }
  });
  return out;
}

/**
 * Self-guided filter coefficients on the block grid, smoothed, in place: [A, B, E] per cell
 * (guidedCoeffs); E is `extra` or the Gaussian mean of L. With alpha (stride 4) each window's
 * coefficients are weighted by its visible weight.
 */
void guidedCoeffs(std::vector<float>& mom, const Grid& g, double eps, const float* extra, bool alpha) {
  const int lw = g.lw, lh = g.lh, ch = alpha ? 4 : 3;
  float* co = mom.data();
  blurInto(co, co, lw, lh, ch, g.sigma);
  parallelRows(lh, rowsPerBand(size_t(lw) * 8), [&](int y0, int y1) {
    for (size_t i = size_t(y0) * lw, e = size_t(y1) * lw; i < e; i++) {
      float* q = co + i * ch;
      double s0 = q[2], m = 0, v = 0;
      if (s0 > 1e-9) {
        m = q[0] / s0;
        v = q[1] / s0 - m * m;
        if (!(v > 0)) v = 0;
      } else {
        s0 = 0;
      }
      const double a = v / (v + eps), b = m - a * m, E = extra ? double(extra[i]) : m;
      if (ch == 3) {
        q[0] = float(a);
        q[1] = float(b);
        q[2] = float(E);
      } else {
        q[0] = float(s0 * a);
        q[1] = float(s0 * b);
        q[2] = float(s0 * E);
        q[3] = float(s0);
      }
    }
  });
  blurInto(co, co, lw, lh, ch, g.sigma);
  if (alpha) {
    parallelRows(lh, rowsPerBand(size_t(lw) * 4), [&](int y0, int y1) {
      for (size_t i = size_t(y0) * lw, e = size_t(y1) * lw; i < e; i++) {
        float* q = co + i * 4;
        double s = q[3];
        if (s > 1e-9) {
          s = 1 / s;
          q[0] = float(q[0] * s);
          q[1] = float(q[1] * s);
          q[2] = float(q[2] * s);
        } else {
          q[0] = 1;  // nothing visible nearby: pass through
          q[1] = 0;
          q[2] = 0;
        }
      }
    });
  }
}

/** Bilinear lookup of full-res columns into grid cells, offsets premultiplied by the stride (axisTable). */
struct AxisTable {
  std::vector<int> i0, i1;
  std::vector<float> t;
};
AxisTable axisTable(int n, int ln, int s, int stride) {
  AxisTable T;
  T.i0.resize(size_t(n));
  T.i1.resize(size_t(n));
  T.t.resize(size_t(n));
  const double inv = 1.0 / s;
  for (int x = 0; x < n; x++) {
    const double f = (x + 0.5) * inv - 0.5, fix = std::floor(f);
    const int ix = int(fix);
    int a = ix, b = ix + 1;
    a = a < 0 ? 0 : (a > ln - 1 ? ln - 1 : a);
    b = b < 0 ? 0 : (b > ln - 1 ? ln - 1 : b);
    T.i0[x] = a * stride;
    T.i1[x] = b * stride;
    T.t[x] = float(f - fix);
  }
  return T;
}

/** Row setup for the bilinear lookup (rowTable): offsets of the two grid rows, and ty. */
struct RowTaps {
  size_t r0, r1;
  double ty;
};
RowTaps rowTable(int y, int lh, int lw, int s, int stride) {
  const double f = (y + 0.5) / s - 0.5, fiy = std::floor(f);
  const int iy = int(fiy);
  int a = iy, b = iy + 1;
  a = a < 0 ? 0 : (a > lh - 1 ? lh - 1 : a);
  b = b < 0 ? 0 : (b > lh - 1 ? lh - 1 : b);
  return {size_t(a) * lw * stride, size_t(b) * lw * stride, f - fiy};
}

/** Midtone weight as a function of local log luminance (toneTable). */
struct ToneTable {
  std::vector<float> t;
  double lo, k;
  int n;
};
ToneTable toneTable(double midtones, double toe) {
  const int N = 1024;
  ToneTable T;
  T.lo = std::log(toe);
  const double hi = std::log(16 + toe);
  T.t.resize(size_t(N) + 1);
  for (int i = 0; i <= N; i++) {
    const double d = color::linearToSrgb(std::exp(T.lo + (hi - T.lo) * i / N) - toe);
    const double bell = util::smoothstep(0, 0.35, d) * (1 - util::smoothstep(0.65, 1.05, d));
    T.t[i] = float(1 + (bell - 1) * midtones);
  }
  T.k = N / (hi - T.lo);
  T.n = N;
  return T;
}

// ---------------------------------------------------------------------------------------------
// Skin likelihood (LS.masks.skinWeight on OKLCh).
// ---------------------------------------------------------------------------------------------

double angleDiff(double a, double b) {
  double d = std::fmod(a - b, 360.0);
  if (d > 180) d -= 360;
  else if (d <= -180) d += 360;
  return d;
}

double skinWeight(double r, double g, double b, double width) {
  const double l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const double m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const double s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const double l_ = std::cbrt(l), m_ = std::cbrt(m), s_ = std::cbrt(s);
  const double L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const double A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const double B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  const double ch = std::sqrt(A * A + B * B);
  double hue = std::atan2(B, A) * 180 / M_PI;
  hue = hue < 0 ? hue + 360 : hue;
  const double wk = js::max(0.2, width);
  const double dh = std::fabs(angleDiff(hue, 55));
  const double wh = 1 - util::smoothstep(22 * wk, 45 * wk, dh);
  const double wc = util::smoothstep(0.015, 0.04, ch) * (1 - util::smoothstep(0.16, 0.24, ch));
  const double wl = util::smoothstep(0.18, 0.3, L) * (1 - util::smoothstep(0.92, 0.99, L));
  return wh * wc * wl;
}

/** Skin likelihood per grid cell from block-mean colors (skinGrid); with alpha, of the visible pixels. */
std::vector<float> skinGrid(const float* rgb, const float* al, int w, int h, const Grid& g, double range) {
  const int lw = g.lw, lh = g.lh, sh = g.shift;
  std::vector<float> out(size_t(lw) * lh);
  if (g.s == 1) {
    parallelRows(h, rowsPerBand(size_t(w) * 16), [&](int y0, int y1) {
      for (size_t i = size_t(y0) * w, e = size_t(y1) * w; i < e; i++) {
        const float* q = rgb + i * 3;
        out[i] = al && !(al[i] > 0) ? 0.f : float(skinWeight(q[0], q[1], q[2], range));
      }
    });
    return out;
  }
  // Block sums in float (as in the engine), per band of grid rows.
  const int ch = al ? 4 : 3;
  parallelRows(lh, std::max(1, rowsPerBand(size_t(w)) >> sh), [&](int ly0, int ly1) {
    std::vector<float> acc(size_t(lw) * ch);
    for (int ly = ly0; ly < ly1; ly++) {
      std::fill(acc.begin(), acc.end(), 0.f);
      const int ys = ly << sh, ye = std::min(h, (ly + 1) << sh);
      for (int y = ys; y < ye; y++) {
        const float* p = rgb + size_t(y) * w * 3;
        if (al) {
          const float* ar = al + size_t(y) * w;
          for (int x = 0; x < w; x++, p += 3) {
            const double a = clampAlpha(ar[x]);
            float* o = acc.data() + (x >> sh) * 4;
            o[0] = float(o[0] + a * p[0]);
            o[1] = float(o[1] + a * p[1]);
            o[2] = float(o[2] + a * p[2]);
            o[3] = float(o[3] + a);
          }
        } else {
          for (int x = 0; x < w; x++, p += 3) {
            float* o = acc.data() + (x >> sh) * 3;
            o[0] = float(double(o[0]) + double(p[0]));
            o[1] = float(double(o[1]) + double(p[1]));
            o[2] = float(double(o[2]) + double(p[2]));
          }
        }
      }
      float* dst = out.data() + size_t(ly) * lw;
      if (al) {
        for (int lx = 0; lx < lw; lx++) {
          const float* q = acc.data() + lx * 4;
          const double a = q[3];
          dst[lx] = a > 1e-9 ? float(skinWeight(q[0] / a, q[1] / a, q[2] / a, range)) : 0.f;
        }
      } else {
        const int s = g.s, bh = std::min(s, h - ly * s);
        for (int lx = 0; lx < lw; lx++) {
          float* q = acc.data() + lx * 3;
          const double inv = 1.0 / (double(bh) * std::min(s, w - lx * s));
          for (int c = 0; c < 3; c++) q[c] = float(q[c] * inv);
          dst[lx] = float(skinWeight(q[0], q[1], q[2], range));
        }
      }
    }
  });
  return out;
}

/** Bilinear interpolation of channel c of the coefficient grid (the engine's inlined t0/t1 form). */
inline double lerp2(const float* co, size_t a, size_t b, size_t c, size_t d, double tx, double ty) {
  const double t0 = double(co[a]) + (double(co[b]) - double(co[a])) * tx;
  const double t1 = double(co[c]) + (double(co[d]) - double(co[c])) * tx;
  return t0 + (t1 - t0) * ty;
}

}  // namespace

void toolClarity(Image& img, const Json& p, const ToolContext& ctx) {
  const int w = img.width, h = img.height;
  const double amount = p["amount"].num(0.3);
  if (!(w > 0 && h > 0) || !amount) return;
  const double toe = CLARITY_TOE;
  const bool pos = amount > 0;
  const float* al = transparency(img);
  float* rgb = img.rgb.data();
  const Grid g = gridFor(p["radius"].num(0.02) * unitOf(ctx, w, h), w, h);
  // The gain field is computed from a pixel-scale smoothed luminance, so it is smooth itself.
  std::vector<float> L = logLuma(rgb, w, h, toe);
  presmooth(L, al, rgb, w, h, toe, presmoothWeight(ctx));
  std::vector<float> co = blockMoments(L.data(), al, w, h, g);
  guidedCoeffs(co, g, pos ? CLARITY_EPS : CLARITY_EPS_NEG, nullptr, al != nullptr);
  const ToneTable tw = toneTable(p["midtones"].num(0.7), toe);
  const float* TT = tw.t.data();
  const double tlo = tw.lo, tk = tw.k, tn = tw.n;
  const double m = amount * (pos ? CLARITY_GAIN : CLARITY_GAIN_NEG);
  const double glow = pos ? 0 : -amount * CLARITY_GLOW;
  const double invL2 = 1 / (CLARITY_LIMIT * CLARITY_LIMIT);
  const int stride = al ? 4 : 3;
  const AxisTable ax = axisTable(w, g.lw, g.s, stride);
  const float* C = co.data();
  parallelRows(h, rowsPerBand(size_t(w) * 8), [&](int y0, int y1) {
    for (int y = y0; y < y1; y++) {
      const RowTaps rt = rowTable(y, g.lh, g.lw, g.s, stride);
      const double ty = rt.ty;
      size_t i = size_t(y) * w;
      float* o = rgb + i * 3;
      for (int x = 0; x < w; x++, i++, o += 3) {
        const size_t a = rt.r0 + ax.i0[x], b = rt.r0 + ax.i1[x], c = rt.r1 + ax.i0[x], d = rt.r1 + ax.i1[x];
        const double tx = ax.t[x];
        const double A = lerp2(C, a, b, c, d, tx, ty);
        const double B = lerp2(C, a + 1, b + 1, c + 1, d + 1, tx, ty);
        const double l = L[i], base = A * l + B;
        double ti = (base - tlo) * tk;
        ti = ti < 0 ? 0 : (ti > tn ? tn : ti);
        const double D = l - base;
        double lr = m * D / std::sqrt(1 + D * D * invL2);  // soft-limited detail
        if (glow > 0) {
          // Negative clarity: brighter surroundings bleed into darker areas across edges.
          const double G = lerp2(C, a + 2, b + 2, c + 2, d + 2, tx, ty) - base;
          if (G > 0) lr += glow * G / std::sqrt(1 + G * G * invL2);
        } else {
          lr *= (1 - A) * (1 - A);  // fade out next to strong edges (halos)
        }
        const double r = std::exp(TT[js::toInt32(ti + 0.5)] * lr);
        o[0] = float(o[0] * r);
        o[1] = float(o[1] * r);
        o[2] = float(o[2] * r);
      }
    }
  });
}

void toolSkinSmooth(Image& img, const Json& p, const ToolContext& ctx) {
  const int w = img.width, h = img.height;
  const double amount = p["amount"].num(0.5);
  if (!(w > 0 && h > 0) || !(amount > 0)) return;
  const float* al = transparency(img);
  float* rgb = img.rgb.data();
  const Grid g = gridFor(p["detail"].num(0.004) * unitOf(ctx, w, h), w, h);
  const std::vector<float> L = logLuma(rgb, w, h, SKIN_TOE);
  std::vector<float> co = blockMoments(L.data(), al, w, h, g);
  const std::vector<float> skin = skinGrid(rgb, al, w, h, g, p["range"].num(1));
  guidedCoeffs(co, g, SKIN_EPS, skin.data(), al != nullptr);
  const int stride = al ? 4 : 3;
  const AxisTable ax = axisTable(w, g.lw, g.s, stride);
  const float* C = co.data();
  parallelRows(h, rowsPerBand(size_t(w) * 8), [&](int y0, int y1) {
    for (int y = y0; y < y1; y++) {
      const RowTaps rt = rowTable(y, g.lh, g.lw, g.s, stride);
      const double ty = rt.ty;
      size_t i = size_t(y) * w;
      float* o = rgb + i * 3;
      for (int x = 0; x < w; x++, i++, o += 3) {
        const size_t a = rt.r0 + ax.i0[x], b = rt.r0 + ax.i1[x], c = rt.r1 + ax.i0[x], d = rt.r1 + ax.i1[x];
        const double tx = ax.t[x];
        const double k = amount * lerp2(C, a + 2, b + 2, c + 2, d + 2, tx, ty);  // amount x skin mask
        if (!(k > 1e-4)) continue;
        const double A = lerp2(C, a, b, c, d, tx, ty);
        const double t0 = double(C[a + 1]) + (double(C[b + 1]) - double(C[a + 1])) * tx;
        const double t1 = double(C[c + 1]) + (double(C[d + 1]) - double(C[c + 1])) * tx;
        const double l = L[i];
        const double r = std::exp(k * (A * l + t0 + (t1 - t0) * ty - l));  // toward the edge-preserving base
        o[0] = float(o[0] * r);
        o[1] = float(o[1] * r);
        o[2] = float(o[2] * r);
      }
    }
  });
}

void toolSharpen(Image& img, const Json& p, const ToolContext& ctx) {
  const int w = img.width, h = img.height;
  const double amount = p["amount"].num(0.5);
  if (!(w > 0 && h > 0) || !(amount > 0)) return;
  const size_t n = img.pixels();
  float* rgb = img.rgb.data();
  // Radius is in source pixels, so on a reduced-resolution render it shrinks with ctx.scale;
  // the amount and threshold are matched to the full render's response (see the engine).
  const double scale = ctx.scale > 0 ? ctx.scale : 1;
  const double radius = p["radius"].num(1);
  double sigma = radius * scale, gain = 1, ts = 1;
  if (scale < 0.999) {
    sigma = js::max(sigma, SHARPEN_MIN_SIGMA);
    const std::vector<float> kp = gaussKernel(sigma), kf = gaussKernel(radius);
    gain = highPass(kf, SHARPEN_MATCH_FREQ * scale) / highPass(kp, SHARPEN_MATCH_FREQ);
    ts = (1 - double(kf[0])) / (1 - double(kp[0]));
  }
  std::vector<float> S(n), Bl(n);
  const float* al = transparency(img);
  parallelRows(h, rowsPerBand(size_t(w) * 4), [&](int y0, int y1) {
    for (size_t i = size_t(y0) * w, e = size_t(y1) * w; i < e; i++) {
      const double y = lumaAt(rgb, i);
      S[i] = float(y > 0 ? std::sqrt(y) : 0);
    }
  });
  if (al) {
    // Alpha-weighted blur: hidden colours do not create edges.
    std::vector<float> A(n);
    parallelRows(h, rowsPerBand(size_t(w)), [&](int y0, int y1) {
      for (size_t i = size_t(y0) * w, e = size_t(y1) * w; i < e; i++) {
        const double a = clampAlpha(al[i]);
        A[i] = float(a);
        Bl[i] = float(a * S[i]);
      }
    });
    blurInto(Bl.data(), Bl.data(), w, h, 1, sigma);
    blurInto(A.data(), A.data(), w, h, 1, sigma);
    parallelRows(h, rowsPerBand(size_t(w)), [&](int y0, int y1) {
      for (size_t i = size_t(y0) * w, e = size_t(y1) * w; i < e; i++) {
        const double a = A[i];
        Bl[i] = a > 1e-6 ? float(Bl[i] / a) : S[i];
      }
    });
  } else {
    blurInto(S.data(), Bl.data(), w, h, 1, sigma);
  }
  const double threshold = p["threshold"].num(0.01);
  const double amt = amount * gain / ts, thr2 = threshold * threshold;
  const double knee = SHARPEN_KNEE, fl = SHARPEN_FLOOR, ceil = SHARPEN_CEIL;
  const double span = knee - fl, invSpan = 1 / span;
  parallelRows(h, rowsPerBand(size_t(w) * 4), [&](int y0, int y1) {
    for (size_t i = size_t(y0) * w, e = size_t(y1) * w; i < e; i++) {
      const double l = S[i];
      if (!(l > 0)) continue;
      double dd = (l - double(Bl[i])) * ts;
      if (thr2 > 0) dd = dd * dd * dd / (dd * dd + thr2);  // soft threshold: small detail (noise) left alone
      double g = 1 + amt * dd / l;                         // new / old sqrt-luminance
      if (g < knee) g = fl + span * std::exp((g - knee) * invSpan);  // C1 roll-off toward the floor
      else if (g > ceil) g = ceil;
      const double r = g * g;
      float* o = rgb + i * 3;
      o[0] = float(o[0] * r);
      o[1] = float(o[1] * r);
      o[2] = float(o[2] * r);
    }
  });
}

}  // namespace cfx
