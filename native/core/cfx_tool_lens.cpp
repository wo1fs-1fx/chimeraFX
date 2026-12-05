// ChimeraFX native — Edge Softness and Swing-Tilt (engine/src/tools/50-lens.js).
//
// Both are variable blurs: the sharp image is blended with a few pre-blurred levels whose
// sigmas halve from the maximum blur down to a few source pixels. Each level is computed on a
// [1 3 3 1]-decimated pyramid at the coarsest resolution that keeps enough blur, with mirrored
// margins taken from the full image (variableBlur and its helpers, ported as they are).
//
// Threading: horizontal passes per row; vertical passes per column band (each band runs the
// engine's in-place ring algorithm on its own columns); level building and blending per row.
#include <algorithm>
#include <climits>
#include <cmath>
#include <cstring>
#include <vector>

#include "cfx_blur.h"
#include "cfx_color.h"
#include "cfx_js.h"
#include "cfx_masks.h"
#include "cfx_parallel.h"
#include "cfx_tools.h"

namespace cfx {

namespace {

// A level is stored downsampled while its blur stays >= this many level px; the top
// (maximum-blur) level is coarse and cheap, so it gets more.
constexpr double LEVEL_MIN_SIGMA = 1.25, TOP_LEVEL_MIN_SIGMA = 2;
constexpr double FINEST_SIGMA_PX = 3;  // finest pre-blurred level, in SOURCE px
constexpr size_t MAX_LEVELS = 6;
constexpr double MIN_VISIBLE_SIGMA = 0.3;  // SOURCE px; a smaller maximum blur does nothing
// 2x decimation filter [1 3 3 1] / 8.
constexpr double TAP_A = 0.125, TAP_B = 0.375;

/** Half-diagonal in pixels (ctx.unit). */
double unitOf(const Image& img, const ToolContext& ctx) {
  const double u = ctx.unit;
  return (u > 0 && std::isfinite(u)) ? u
                                     : 0.5 * std::sqrt(double(img.width) * img.width + double(img.height) * img.height);
}
/** Half-diagonal of the full-resolution source in its own pixels (the same for every render size). */
double sourceUnitOf(const Image& img, const ToolContext& ctx) {
  const double sw = ctx.sourceWidth, sh = ctx.sourceHeight;
  if (sw > 0 && sh > 0 && std::isfinite(sw * sh)) return 0.5 * std::sqrt(sw * sw + sh * sh);
  const double s = ctx.scale;
  return unitOf(img, ctx) / (s > 0 && s < 1 ? s : 1);
}

/** Sigmas (px, ascending, last = sigmaMax) of the pre-blurred levels, each half the next. */
std::vector<double> blurSigmas(double sigmaMax, double sigmaSrc) {
  double src = sigmaSrc;
  std::vector<double> s{sigmaMax};
  while (s.size() < MAX_LEVELS && (src *= 0.5) >= FINEST_SIGMA_PX) s.insert(s.begin(), s[0] * 0.5);
  return s;
}

/** Pyramid level (power of two) at which a blur of `sigma` px is computed and stored. */
int levelExp(double sigma, int w, int h, double minSigma) {
  int j = 0;
  while (sigma / (1 << (j + 1)) >= minSigma && (w >> (j + 1)) >= 4 && (h >> (j + 1)) >= 4 && j < 20) j++;
  return j;
}

/** Normalized half kernel of a sampled Gaussian of width s (k[0] = center weight). */
std::vector<double> sampledHalfKernel(double s, int R) {
  std::vector<double> k(size_t(R) + 1);
  double sum = 0;
  for (int i = 0; i <= R; i++) {
    k[i] = std::exp(-(double(i) * i) / (2 * s * s));
    sum += i ? 2 * k[i] : k[i];
  }
  for (int i = 0; i <= R; i++) k[i] /= sum;
  return k;
}
double halfKernelVariance(const std::vector<double>& k) {
  double v = 0;
  for (size_t i = 1; i < k.size(); i++) v += 2 * double(i) * double(i) * k[i];
  return v;
}

/** Half kernel of a Gaussian whose variance is sigma^2 on the pixel grid (widened below 0.8 px). */
std::vector<double> gaussHalfKernel(double sigma) {
  if (sigma >= 0.8) return sampledHalfKernel(sigma, int(js::max(1, std::ceil(sigma * 3))));
  double lo = 0.05, hi = 1.2;
  const double want = sigma * sigma;
  for (int it = 0; it < 40; it++) {
    const double mid = 0.5 * (lo + hi);
    if (halfKernelVariance(sampledHalfKernel(mid, 3)) < want) lo = mid;
    else hi = mid;
  }
  return sampledHalfKernel(0.5 * (lo + hi), 3);
}

/** Mirror index into [0, n), periodic (period 2n) beyond one image: an infinite mirror. */
inline int reflectIndex(int i, int n) {
  if (i >= 0 && i < n) return i;
  const int p = 2 * n;
  i %= p;
  if (i < 0) i += p;
  return i < n ? i : p - 1 - i;
}

/** Exact separable Gaussian (radius 3 sigma) with mirrored borders, in place (smallGaussInPlace). */
void smallGaussInPlace(float* buf, int w, int h, int ch, double sigma) {
  const std::vector<double> k = gaussHalfKernel(sigma);
  const int R = int(k.size()) - 1, rowLen = w * ch, P = R * ch;
  const double k0 = k[0];
  // Horizontal: each row through a padded copy with mirrored margins.
  parallelRows(h, rowsPerBand(size_t(rowLen) * (R + 1)), [&](int y0, int y1) {
    std::vector<float> row(size_t(rowLen) + 2 * size_t(P));
    for (int y = y0; y < y1; y++) {
      float* b = buf + size_t(y) * rowLen;
      std::memcpy(row.data() + P, b, size_t(rowLen) * sizeof(float));
      for (int j = 1; j <= R; j++) {
        const int xl = reflectIndex(-j, w) * ch, xr = reflectIndex(w - 1 + j, w) * ch;
        for (int c = 0; c < ch; c++) {
          row[P - j * ch + c] = b[xl + c];
          row[P + rowLen + (j - 1) * ch + c] = b[xr + c];
        }
      }
      const float* r = row.data() + P;
      for (int i = 0; i < rowLen; i++) b[i] = float(k0 * r[i]);
      for (int j = 1; j <= R; j++) {
        const double kj = k[j];
        const int off = j * ch;
        for (int i = 0; i < rowLen; i++) b[i] = float(b[i] + kj * (double(r[i - off]) + double(r[i + off])));
      }
    }
  });
  // Vertical, in place: a ring keeps the original values of rows y - R .. y; rows below y are
  // still untouched in buf.
  const int S = R + 1;
  parallelColumns(rowLen, h * S, [&](int i0, int i1) {
    const int cw = i1 - i0;
    std::vector<float> ring(size_t(S) * cw);
    for (int y = 0; y < h; y++) {
      float* o = buf + size_t(y) * rowLen + i0;
      float* slot = ring.data() + size_t(y % S) * cw;
      std::memcpy(slot, o, size_t(cw) * sizeof(float));
      for (int i = 0; i < cw; i++) o[i] = float(k0 * slot[i]);
      for (int j = 1; j <= R; j++) {
        const double kj = k[j];
        const int ra = reflectIndex(y - j, h), rb = reflectIndex(y + j, h);
        const float* A = ra <= y ? ring.data() + size_t(ra % S) * cw : buf + size_t(ra) * rowLen + i0;
        const float* B = rb <= y ? ring.data() + size_t(rb % S) * cw : buf + size_t(rb) * rowLen + i0;
        for (int i = 0; i < cw; i++) o[i] = float(o[i] + kj * (double(A[i]) + double(B[i])));
      }
    }
  });
}

void blurInPlace(float* buf, int w, int h, int ch, double sigma) {
  if (!(sigma > 0.05)) return;  // variance < 0.0025 px^2: nothing to see
  // Exact kernel for small blurs, and for buffers too small for the box approximation.
  if (sigma < 4.5 || js::min(w, h) < 8 * sigma) {
    smallGaussInPlace(buf, w, h, ch, sigma);
    return;
  }
  blur::gaussianInPlace(buf, w, h, ch, sigma);
}

/** Full-resolution copy with mirrored margins; premultiplied RGBA when the image has alpha. */
std::vector<float> paddedFull(const Image& img, int mx, int my) {
  const int w = img.width, h = img.height;
  const float* rgb = img.rgb.data();
  const float* al = img.hasAlpha() ? img.alpha.data() : nullptr;
  const int ch = al ? 4 : 3, bw = w + 2 * mx, bh = h + 2 * my;
  std::vector<float> out(size_t(bw) * bh * ch);
  std::vector<int> cx(static_cast<size_t>(bw));
  for (int x = 0; x < bw; x++) cx[x] = reflectIndex(x - mx, w);
  parallelRows(bh, rowsPerBand(size_t(bw) * ch), [&](int y0, int y1) {
    for (int y = y0; y < y1; y++) {
      const size_t r = size_t(reflectIndex(y - my, h)) * w;
      float* o = out.data() + size_t(y) * bw * ch;
      for (int x = 0; x < bw; x++, o += ch) {
        const size_t i = r + cx[x];
        const float* q = rgb + i * 3;
        if (al) {
          const double a = al[i];
          o[0] = float(q[0] * a);
          o[1] = float(q[1] * a);
          o[2] = float(q[2] * a);
          o[3] = al[i];
        } else {
          o[0] = q[0];
          o[1] = q[1];
          o[2] = q[2];
        }
      }
    }
  });
  return out;
}

/**
 * Pyramid level 1 of the image extended by Mx / My mirrored source pixels (both even)
 * (paddedHalf): premultiplied RGBA with alpha. Each band caches 4 decimated source rows.
 */
blur::Level paddedHalf(const Image& img, int Mx, int My) {
  const int w = img.width, h = img.height;
  const float* rgb = img.rgb.data();
  const float* al = img.hasAlpha() ? img.alpha.data() : nullptr;
  const int ch = al ? 4 : 3;
  const int dw = int(std::ceil((w + 2.0 * Mx) / 2)), dh = int(std::ceil((h + 2.0 * My) / 2)), rowLen = dw * ch;
  blur::Level out;
  out.width = dw;
  out.height = dh;
  out.scale = 2;
  out.data.resize(size_t(dw) * dh * ch);
  std::vector<int> c0(static_cast<size_t>(dw)), c1(static_cast<size_t>(dw)), c2(static_cast<size_t>(dw)), c3(static_cast<size_t>(dw));
  for (int x = 0; x < dw; x++) {
    const int s0 = 2 * x - Mx;
    c0[x] = reflectIndex(s0 - 1, w);
    c1[x] = reflectIndex(s0, w);
    c2[x] = reflectIndex(s0 + 1, w);
    c3[x] = reflectIndex(s0 + 2, w);
  }
  parallelRows(dh, rowsPerBand(size_t(rowLen) * 4), [&](int y0, int y1) {
    std::vector<float> ring(size_t(4) * rowLen);
    int held[4] = {INT_MIN, INT_MIN, INT_MIN, INT_MIN};
    // Horizontally decimated source row s (unreflected index).
    auto hrow = [&](int s) -> const float* {
      const int slot = ((s % 4) + 4) % 4;
      float* o = ring.data() + size_t(slot) * rowLen;
      if (held[slot] == s) return o;
      held[slot] = s;
      const size_t r = size_t(reflectIndex(s, h)) * w;
      if (al) {
        for (int xx = 0; xx < dw; xx++) {
          const size_t i0 = r + c0[xx], i1 = r + c1[xx], i2 = r + c2[xx], i3 = r + c3[xx];
          const double a0 = al[i0] * TAP_A, a1 = al[i1] * TAP_B, a2 = al[i2] * TAP_B, a3 = al[i3] * TAP_A;
          const float* p0 = rgb + i0 * 3;
          const float* p1 = rgb + i1 * 3;
          const float* p2 = rgb + i2 * 3;
          const float* p3 = rgb + i3 * 3;
          float* q = o + size_t(xx) * 4;
          q[0] = float(p0[0] * a0 + p1[0] * a1 + p2[0] * a2 + p3[0] * a3);
          q[1] = float(p0[1] * a0 + p1[1] * a1 + p2[1] * a2 + p3[1] * a3);
          q[2] = float(p0[2] * a0 + p1[2] * a1 + p2[2] * a2 + p3[2] * a3);
          q[3] = float(a0 + a1 + a2 + a3);
        }
      } else {
        for (int xx = 0; xx < dw; xx++) {
          const float* p0 = rgb + (r + c0[xx]) * 3;
          const float* p1 = rgb + (r + c1[xx]) * 3;
          const float* p2 = rgb + (r + c2[xx]) * 3;
          const float* p3 = rgb + (r + c3[xx]) * 3;
          float* q = o + size_t(xx) * 3;
          for (int c = 0; c < 3; c++)
            q[c] = float((double(p0[c]) + double(p3[c])) * TAP_A + (double(p1[c]) + double(p2[c])) * TAP_B);
        }
      }
      return o;
    };
    for (int y = y0; y < y1; y++) {
      const int sy = 2 * y - My;
      const float* oa = hrow(sy - 1);
      const float* ob = hrow(sy);
      const float* oc = hrow(sy + 1);
      const float* od = hrow(sy + 2);
      float* o2 = out.data.data() + size_t(y) * rowLen;
      for (int i = 0; i < rowLen; i++)
        o2[i] = float((double(oa[i]) + double(od[i])) * TAP_A + (double(ob[i]) + double(oc[i])) * TAP_B);
    }
  });
  return out;
}

/** 2x decimation of a level buffer with the [1 3 3 1] / 8 filter, clamped at its edges (down2). */
blur::Level down2(const blur::Level& P, int ch) {
  const int w = P.width, h = P.height, dw = (w + 1) / 2, dh = (h + 1) / 2;
  const float* d = P.data.data();
  std::vector<float> tmp(size_t(h) * dw * ch);
  parallelRows(h, rowsPerBand(size_t(dw) * ch * 2), [&](int y0, int y1) {
    for (int y = y0; y < y1; y++) {
      const float* r = d + size_t(y) * w * ch;
      float* o = tmp.data() + size_t(y) * dw * ch;
      for (int x = 0; x < dw; x++, o += ch) {
        int xa = 2 * x - 1, xb = 2 * x, xc = 2 * x + 1, xd = 2 * x + 2;
        xa = xa < 0 ? 0 : xa;
        xc = xc >= w ? w - 1 : xc;
        xd = xd >= w ? w - 1 : xd;
        const float* A = r + xa * ch;
        const float* B = r + xb * ch;
        const float* C = r + xc * ch;
        const float* D = r + xd * ch;
        for (int c = 0; c < ch; c++)
          o[c] = float((double(A[c]) + double(D[c])) * TAP_A + (double(B[c]) + double(C[c])) * TAP_B);
      }
    }
  });
  blur::Level out;
  out.width = dw;
  out.height = dh;
  out.scale = P.scale * 2;
  out.data.resize(size_t(dw) * dh * ch);
  const int rowLen = dw * ch;
  parallelRows(dh, rowsPerBand(size_t(rowLen) * 2), [&](int y0, int y1) {
    for (int y = y0; y < y1; y++) {
      const int ya = 2 * y - 1 < 0 ? 0 : 2 * y - 1, yb = 2 * y, yc = 2 * y + 1 >= h ? h - 1 : 2 * y + 1,
                yd = 2 * y + 2 >= h ? h - 1 : 2 * y + 2;
      const float* A = tmp.data() + size_t(ya) * rowLen;
      const float* B = tmp.data() + size_t(yb) * rowLen;
      const float* C = tmp.data() + size_t(yc) * rowLen;
      const float* D = tmp.data() + size_t(yd) * rowLen;
      float* o = out.data.data() + size_t(y) * rowLen;
      for (int i = 0; i < rowLen; i++)
        o[i] = float((double(A[i]) + double(D[i])) * TAP_A + (double(B[i]) + double(C[i])) * TAP_B);
    }
  });
  return out;
}

/** Copies the sub-rectangle [x0, x0 + bw) x [y0, y0 + bh) of a level, clamped to its extent. */
std::vector<float> cropLevel(const blur::Level& P, int x0, int y0, int bw, int bh, int ch) {
  std::vector<float> out(size_t(bw) * bh * ch);
  const int pw = P.width, ph = P.height;
  const float* d = P.data.data();
  parallelRows(bh, rowsPerBand(size_t(bw) * ch), [&](int ya, int yb) {
    for (int y = ya; y < yb; y++) {
      int sy = y0 + y;
      sy = sy < 0 ? 0 : (sy >= ph ? ph - 1 : sy);
      float* o = out.data() + size_t(y) * bw * ch;
      const int xs = std::max(0, x0), xe = std::min(pw, x0 + bw);
      if (xs == x0 && xe == x0 + bw) {
        std::memcpy(o, d + (size_t(sy) * pw + xs) * ch, sizeof(float) * size_t(xe - xs) * ch);
        continue;
      }
      for (int x = 0; x < bw; x++) {
        int sx = x0 + x;
        sx = sx < 0 ? 0 : (sx >= pw ? pw - 1 : sx);
        for (int c = 0; c < ch; c++) o[x * ch + c] = d[(size_t(sy) * pw + sx) * ch + c];
      }
    }
  });
  return out;
}

/** One pre-blurred level and its per-column sampling taps at full-res pixel centers. */
struct BlurLevel {
  std::vector<float> data;
  int width = 0, height = 0, scale = 1, offX = 0, offY = 0;
  double rel = 1;
  std::vector<int> x0, x1;
  std::vector<float> tx;
};

/**
 * One blurred copy of the image per sigma (buildLevels): level k is computed at pyramid level
 * 2^j with the blur reduced by what the decimation filters already added, and stored with
 * mirrored margins taken from the full-resolution image.
 */
std::vector<BlurLevel> buildLevels(const Image& img, const std::vector<double>& sigmas) {
  const int w = img.width, h = img.height, ch = img.hasAlpha() ? 4 : 3, K = int(sigmas.size());
  std::vector<int> js(static_cast<size_t>(K)), ms(static_cast<size_t>(K));
  std::vector<double> sls(static_cast<size_t>(K));
  int J = 0;
  double M = 0;
  for (int k = 0; k < K; k++) {
    int j = levelExp(sigmas[k], w, h, LEVEL_MIN_SIGMA);
    if (k == K - 1 && j > 0) j = std::max(1, levelExp(sigmas[k], w, h, TOP_LEVEL_MIN_SIGMA));
    const int sc = 1 << j;
    const double sl = sigmas[k] / sc;
    js[k] = j;
    // Remove the variance already added by the decimation filters and, on downsampled levels,
    // the average variance of bilinear upsampling (1/6 level px^2).
    sls[k] = std::sqrt(js::max(0, sl * sl - 0.25 * (1 - 1 / (double(sc) * sc)) - (j > 0 ? 1.0 / 6 : 0)));
    ms[k] = int(std::ceil(3 * sls[k])) + 2;  // kernel support + bilinear tap, in level px
    if (j > J) J = j;
    if (j > 0) M = js::max(M, double(ms[k] + 3) * sc);  // pyramid margin in source px
  }
  const double A = double(1 << J);
  auto up = [&](double v) { return std::ceil(v / A) * A; };  // keep blocks aligned to the image origin
  const int Mx = int(js::min(up(M), up(w) + 3 * A)), My = int(js::min(up(M), up(h) + 3 * A));
  std::vector<BlurLevel> levels(static_cast<size_t>(K));
  blur::Level cur;
  for (int j = 0; j <= J; j++) {
    if (j == 1) cur = paddedHalf(img, Mx, My);
    else if (j > 1) cur = down2(cur, ch);
    for (int k = 0; k < K; k++) {
      if (js[k] != j) continue;
      const int m = ms[k], lw = int(std::ceil(double(w) / (1 << j))), lh = int(std::ceil(double(h) / (1 << j)));
      const int mx = m > lw ? lw : m, my = m > lh ? lh : m, bw = lw + 2 * mx, bh = lh + 2 * my;
      BlurLevel& L = levels[k];
      L.data = j == 0 ? paddedFull(img, mx, my) : cropLevel(cur, (Mx >> j) - mx, (My >> j) - my, bw, bh, ch);
      blurInPlace(L.data.data(), bw, bh, ch, sls[k]);
      L.width = bw;
      L.height = bh;
      L.scale = 1 << j;
      L.offX = mx;
      L.offY = my;
      L.rel = sigmas[k] / sigmas[K - 1];
    }
  }
  return levels;
}

/** Per-column bilinear lookup tables for sampling a level at full-res pixel centers. */
void prepareLevel(BlurLevel& L, int w, int ch) {
  const double inv = 1.0 / L.scale;
  const int lw = L.width;
  L.x0.resize(size_t(w));
  L.x1.resize(size_t(w));
  L.tx.resize(size_t(w));
  for (int x = 0; x < w; x++) {
    const double fx = (x + 0.5) * inv - 0.5 + L.offX, fix = std::floor(fx), t = fx - fix;
    const int ix = int(fix);
    const int a = ix < 0 ? 0 : (ix >= lw ? lw - 1 : ix), b = ix + 1 < 0 ? 0 : (ix + 1 >= lw ? lw - 1 : ix + 1);
    L.x0[x] = a * ch;
    L.x1[x] = b * ch;
    L.tx[x] = float(t);
  }
}

/** Taps of level k for the current row. */
struct RowTap {
  size_t r0, r1;
  double ty;
};

/**
 * Blends one row (blendRow3 / blendRow4): pixel x gets the sharp value mixed with the finest
 * level, or two adjacent levels mixed, according to t = tRow[x]. With alpha the levels are
 * premultiplied RGBA and colors are un-premultiplied before mixing.
 */
template <bool ALPHA>
void blendRow(float* rgb, int w, const float* tRow, const std::vector<BlurLevel>& L, const double* rel,
              const RowTap* taps) {
  constexpr int CH = ALPHA ? 4 : 3;
  const int K = int(L.size());
  for (int x = 0; x < w; x++, rgb += 3) {
    double t = tRow[x];
    if (!(t > 0)) continue;
    if (t > 1) t = 1;
    int b = 0;
    while (b < K - 1 && rel[b] < t) b++;
    // Bilinear sample of level k at column x: c[0..2] = color, (ALPHA) c[3] = coverage.
    auto sample = [&](int k, double out[4]) {
      const BlurLevel& Lk = L[k];
      const float* d = Lk.data.data();
      const size_t xa = size_t(Lk.x0[x]), xb = size_t(Lk.x1[x]);
      const double tx = Lk.tx[x], ty = taps[k].ty;
      const float* i00 = d + taps[k].r0 + xa;
      const float* i01 = d + taps[k].r0 + xb;
      const float* i10 = d + taps[k].r1 + xa;
      const float* i11 = d + taps[k].r1 + xb;
      const double w11 = tx * ty, w01 = tx - w11, w10 = ty - w11, w00 = 1 - tx - w10;
      for (int c = 0; c < CH; c++) out[c] = i00[c] * w00 + i01[c] * w01 + i10[c] * w10 + i11[c] * w11;
    };
    const double sr = rgb[0], sg = rgb[1], sb = rgb[2];
    double cB[4], rB, gB, bB;
    sample(b, cB);
    if (!ALPHA) {
      rB = cB[0];
      gB = cB[1];
      bB = cB[2];
    } else {
      rB = sr;
      gB = sg;
      bB = sb;
      if (cB[3] > 1e-6) {
        const double iB = 1 / cB[3];
        rB = cB[0] * iB;
        gB = cB[1] * iB;
        bB = cB[2] * iB;
      }
    }
    double rA = sr, gA = sg, bA = sb, wt;
    if (b == 0) {
      wt = t / rel[0];
    } else {
      const int a = b - 1;
      wt = (t - rel[a]) / (rel[b] - rel[a]);
      double cA[4];
      sample(a, cA);
      if (!ALPHA) {
        rA = cA[0];
        gA = cA[1];
        bA = cA[2];
      } else if (cA[3] > 1e-6) {
        const double iA = 1 / cA[3];
        rA = cA[0] * iA;
        gA = cA[1] * iA;
        bA = cA[2] * iA;
      }
    }
    const double r = rA + (rB - rA) * wt, g = gA + (gB - gA) * wt, bl = bA + (bB - bA) * wt;
    rgb[0] = float(r > 0 ? r : 0);
    rgb[1] = float(g > 0 ? g : 0);
    rgb[2] = float(bl > 0 ? bl : 0);
  }
}

/**
 * Variable blur in place: pixel (x, y) gets a Gaussian blur of sigma t * sigmaMax px, where
 * rowAmount(y, tRow) fills tRow[x] = t in [0, 1] and returns the row maximum (rows whose
 * maximum is 0 are skipped). rowAmount is called from several threads at once.
 */
template <class RowAmount>
void variableBlur(Image& img, double sigmaMax, double sigmaSrc, const RowAmount& rowAmount) {
  const int w = img.width, h = img.height;
  if (!(w > 0 && h > 0) || !(sigmaMax > 0) || !(sigmaSrc >= MIN_VISIBLE_SIGMA)) return;
  {
    std::vector<float> tRow(static_cast<size_t>(w));
    if (!(rowAmount(0, tRow.data()) > 0) && !(rowAmount(h - 1, tRow.data()) > 0)) return;
  }
  const bool alpha = img.hasAlpha();
  const int ch = alpha ? 4 : 3;
  std::vector<BlurLevel> levels = buildLevels(img, blurSigmas(sigmaMax, sigmaSrc));
  const int K = int(levels.size());
  std::vector<double> rel(static_cast<size_t>(K));
  for (int k = 0; k < K; k++) {
    prepareLevel(levels[k], w, ch);
    rel[k] = levels[k].rel;
  }
  float* rgb = img.rgb.data();
  parallelRows(h, rowsPerBand(size_t(w) * 8), [&](int y0, int y1) {
    std::vector<float> tRow(static_cast<size_t>(w));
    std::vector<RowTap> taps(static_cast<size_t>(K));
    for (int y = y0; y < y1; y++) {
      if (!(rowAmount(y, tRow.data()) > 0)) continue;
      for (int k = 0; k < K; k++) {
        const BlurLevel& Lk = levels[k];
        const double fy = (y + 0.5) / Lk.scale - 0.5 + Lk.offY, fiy = std::floor(fy);
        const int iy = int(fiy), lh = Lk.height;
        const size_t stride = size_t(Lk.width) * ch;
        taps[k].ty = fy - fiy;
        taps[k].r0 = size_t(iy < 0 ? 0 : (iy >= lh ? lh - 1 : iy)) * stride;
        taps[k].r1 = size_t(iy + 1 < 0 ? 0 : (iy + 1 >= lh ? lh - 1 : iy + 1)) * stride;
      }
      if (alpha) blendRow<true>(rgb + size_t(y) * w * 3, w, tRow.data(), levels, rel.data(), taps.data());
      else blendRow<false>(rgb + size_t(y) * w * 3, w, tRow.data(), levels, rel.data(), taps.data());
    }
  });
}

}  // namespace

void toolEdgeSoftness(Image& img, const Json& p, const ToolContext& ctx) {
  const int w = img.width, h = img.height;
  if (!(w > 0 && h > 0)) return;
  const Json& center = p["center"];
  const RadialMask mask(center["x"].num(0.5), center["y"].num(0.5), p["size"].num(0.6), p["softness"].num(0.6),
                        p["roundness"].num(0.5), w, h);
  const double amount = p["amount"].num(0);
  variableBlur(img, amount * unitOf(img, ctx), amount * sourceUnitOf(img, ctx), [&](int y, float* out) {
    const double v = (y + 0.5) / h;
    double mx = 0;
    for (int x = 0; x < w; x++) {
      const double m = mask((x + 0.5) / w, v);
      out[x] = float(m);
      if (m > mx) mx = m;
    }
    return mx;
  });
}

void toolSwingTilt(Image& img, const Json& p, const ToolContext& ctx) {
  const int w = img.width, h = img.height;
  if (!(w > 0 && h > 0)) return;
  const double unit = unitOf(img, ctx);
  const Json& center = p["center"];
  const double cx = center["x"].num(0.5), cy = center["y"].num(0.5);
  const double a = p["angle"].num(0) * M_PI / 180, nx = std::sin(a), ny = std::cos(a);  // band normal (y down)
  const double cxp = cx * w, cyp = cy * h, inv = 1 / unit;
  const double f0 = js::max(0, p["focus"].num(0.15)), f1 = f0 + js::max(1e-4, p["falloff"].num(0.35));
  const double span = 1 / (f1 - f0);
  const double blurAmount = p["blur"].num(0);
  variableBlur(img, blurAmount * unit, blurAmount * sourceUnitOf(img, ctx), [&](int y, float* out) {
    const double dyn = (y + 0.5 - cyp) * ny;
    double mx = 0;
    for (int x = 0; x < w; x++) {
      const double d = std::fabs((x + 0.5 - cxp) * nx + dyn) * inv;
      double t = 0;
      if (d > f0) {
        t = (d - f0) * span;
        t = t >= 1 ? 1 : t * t * (3 - 2 * t);
      }
      out[x] = float(t);
      if (t > mx) mx = t;
    }
    return mx;
  });
}

}  // namespace cfx
