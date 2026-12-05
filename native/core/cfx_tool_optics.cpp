// ChimeraFX native — Glow and Diffusion (engine/src/tools/40-optics.js).
//
// The shared machinery of 40-optics.js, ported as it is there:
//  - extract(): a bright-pass of every full-resolution pixel, splatted bilinearly into a grid
//    of cells 2^lev px wide (centroid-keeping), with the rolling 3x3 brightness maximum.
//  - multiBlur(): a weighted sum of isotropic Gaussians computed on a pyramid of
//    centroid-keeping 2x downsamples ([1 3 3 1] / 8 tents).
//  - RowUp: bilinear upsampling of the working grid fused into the final full-resolution pass.
//
// Threading keeps every value as the engine computes it: a grid cell receives its splats in
// the engine's order (image rows, then columns) from the one band that owns its row; the
// passes down the columns run per column band, top to bottom.
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "cfx_color.h"
#include "cfx_js.h"
#include "cfx_parallel.h"
#include "cfx_tools.h"

namespace cfx {

namespace {

constexpr double LR = 0.2126, LG = 0.7152, LB = 0.0722;
// Brightness used to find highlights: luminance, but saturated lights still count.
constexpr double SAT = 0.6;
// Lookup tables over brightness b in [0, 16], sqrt-spaced: q = sqrt(b) * QS.
constexpr int QN = 2048;
constexpr double QS = QN / 4;
constexpr double BIG = 4e6;  // frames above this never get full-resolution scratch buffers
constexpr double CLIP_LO = 0.96;

using Table = std::vector<float>;  // QN + 2 entries

template <class F>
Table bTable(F fn) {
  Table t(QN + 2);
  for (int i = 0; i <= QN + 1; i++) {
    const double q = js::min(1, double(i) / QN);
    t[i] = float(fn(q * q * 16));
  }
  return t;
}

/** Table value at brightness b >= 0 (linear interpolation, clamped at b = 16). */
inline double look(const float* T, double b) {
  const double q = std::sqrt(b) * QS;
  if (q < QN) {
    const int k = int(q);
    return double(T[k]) + (double(T[k + 1]) - double(T[k])) * (q - k);
  }
  return T[QN];
}

struct BrightPass {
  double floor;
  Table t;
};
/** Soft-knee bright-pass: the fraction of a pixel's light above the threshold, and its floor. */
BrightPass brightPass(double thr, double knee) {
  const double lo = color::srgbToLinear(js::max(0, thr - knee)), hi = color::srgbToLinear(thr + knee);
  const double mid = 0.5 * (lo + hi), span = hi - lo;
  return {lo, bTable([&](double b) -> double {
            if (!(b > lo)) return 0;
            const double e = b < hi ? (b - lo) * (b - lo) / (2 * span) : b - mid;
            return e > 0 ? e / b : 0;
          })};
}

/** Clipped-ness of a brightness: 0 below display CLIP_LO, 1 at white and above. */
const Table& clipTable() {
  static const Table T =
      bTable([](double b) { return util::smoothstep(CLIP_LO, 1, color::linearToSrgb(js::min(b, 1))); });
  return T;
}

/** Linear tint gains normalized to luminance 1, saturated colors capped at maxGain. */
std::array<double, 3> tintGains(const std::string& hex, double maxGain) {
  double c[3];
  color::hexToLinear(hex, c);
  const double y = LR * c[0] + LG * c[1] + LB * c[2];
  const double d = js::max(y, js::max(c[0], c[1], c[2]) / (maxGain != 0 ? maxGain : 4));
  if (!(d > 1e-6)) return {1, 1, 1};
  return {c[0] / d, c[1] / d, c[2] / d};
}

/** Pyramid blurs: the finest octave (sigma, full-res px) still spans >= 2.5 px at the working level. */
int blurLevel(int W, int H, double sigmaMin) {
  int lev = 0;
  while (sigmaMin / (2 << lev) >= 2.5 && (W >> (lev + 1)) >= 8 && (H >> (lev + 1)) >= 8) lev++;
  if (lev == 0 && double(W) * H > BIG) lev = 1;
  return lev;
}

// ---------------------------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------------------------

/**
 * Tables for shrinking n samples to m cells of s samples: each sample is shared bilinearly
 * between the two nearest cell centres (splatAxis). norm[k] = 1 / total weight of cell k.
 */
struct SplatAxis {
  std::vector<int> i0, i1;
  std::vector<float> t;
  std::vector<double> norm;
};
SplatAxis splatAxis(int n, int m, int s) {
  SplatAxis A;
  A.i0.resize(size_t(n));
  A.i1.resize(size_t(n));
  A.t.resize(size_t(n));
  A.norm.assign(size_t(m), 0.0);
  for (int x = 0; x < n; x++) {
    const double u = (x + 0.5) / s - 0.5;
    double a = std::floor(u), f = u - a;
    if (a < 0) {
      a = 0;
      f = 0;
    } else if (a >= m - 1) {
      a = m - 1;
      f = 0;
    }
    const int ai = int(a);
    A.i0[x] = ai;
    A.i1[x] = ai + 1 < m ? ai + 1 : ai;
    A.t[x] = float(f);
    A.norm[ai] += 1 - f;
    A.norm[A.i1[x]] += f;
  }
  for (int k = 0; k < m; k++) A.norm[k] = A.norm[k] > 0 ? 1 / A.norm[k] : 0;
  return A;
}

struct Buf {
  std::vector<float> d;
  int w = 0, h = 0;
};

/** Halves a w x h x ch buffer with the splat above (s = 2): a [1 3 3 1] / 8 tent (down2). */
Buf down2(const float* src, int w, int h, int ch) {
  const int dw = (w + 1) >> 1, dh = (h + 1) >> 1;
  const SplatAxis ax = splatAxis(w, dw, 2), ay = splatAxis(h, dh, 2);
  std::vector<float> tmp(size_t(dw) * h * ch, 0.f);
  Buf out;
  out.w = dw;
  out.h = dh;
  out.d.assign(size_t(dw) * dh * ch, 0.f);
  parallelRows(h, rowsPerBand(size_t(w) * ch * 2), [&](int y0, int y1) {
    for (int y = y0; y < y1; y++) {
      const float* s = src + size_t(y) * w * ch;
      float* t = tmp.data() + size_t(y) * dw * ch;
      for (int x = 0; x < w; x++) {
        float* a = t + ax.i0[x] * ch;
        float* b = t + ax.i1[x] * ch;
        const double tx = ax.t[x];
        for (int c = 0; c < ch; c++) {
          const double v = s[x * ch + c];
          a[c] = float(a[c] + v * (1 - tx));
          b[c] = float(b[c] + v * tx);
        }
      }
      for (int x = 0; x < dw; x++) {
        const double nx = ax.norm[x];
        for (int c = 0; c < ch; c++) t[x * ch + c] = float(t[x * ch + c] * nx);
      }
    }
  });
  const int rowLen = dw * ch;
  parallelColumns(rowLen, h * 2, [&](int k0, int k1) {
    for (int y = 0; y < h; y++) {
      float* A = out.d.data() + size_t(ay.i0[y]) * rowLen;
      float* B = out.d.data() + size_t(ay.i1[y]) * rowLen;
      const float* r = tmp.data() + size_t(y) * rowLen;
      const double ty = ay.t[y];
      for (int k = k0; k < k1; k++) {
        const double v = r[k];
        A[k] = float(A[k] + v * (1 - ty));
        B[k] = float(B[k] + v * ty);
      }
    }
  });
  parallelRows(dh, rowsPerBand(size_t(rowLen)), [&](int y0, int y1) {
    for (int y = y0; y < y1; y++) {
      const double ny = ay.norm[y];
      float* o = out.d.data() + size_t(y) * rowLen;
      for (int k = 0; k < rowLen; k++) o[k] = float(o[k] * ny);
    }
  });
  return out;
}

/** Brightness b = max(Y, SAT * maxRGB) of one image row (brightRow). */
void brightRow(const float* rgb, int W, int y, float* out) {
  const float* p = rgb + size_t(y) * W * 3;
  for (int x = 0; x < W; x++, p += 3) {
    const double r = p[0], g = p[1], bl = p[2];
    const double b = LR * r + LG * g + LB * bl;
    double m = r > g ? r : g;
    if (bl > m) m = bl;
    m *= SAT;
    out[x] = float(m > b ? m : b);
  }
}
void hmax3(const float* src, int W, float* out) {
  for (int x = 0; x < W; x++) {
    float v = src[x];
    if (x > 0 && src[x - 1] > v) v = src[x - 1];
    if (x + 1 < W && src[x + 1] > v) v = src[x + 1];
    out[x] = v;
  }
}

/**
 * The 3x3 maximum of brightness of any row (MaxRows.row): the engine rolls it down the image;
 * here a band asks for its own rows, and the three horizontal maxima a row needs are cached.
 */
class MaxRows {
 public:
  MaxRows(const float* rgb, int W, int H) : rgb_(rgb), W_(W), H_(H), b_(size_t(W)), out_(size_t(W)) {
    for (int i = 0; i < 3; i++) {
      tag_[i] = -1;
      h_[i].resize(size_t(W));
    }
  }
  const float* row(int y) {
    const float* h0 = hrow(y > 0 ? y - 1 : 0);
    const float* h1 = hrow(y);
    const float* h2 = hrow(y + 1 < H_ ? y + 1 : y);
    float* out = out_.data();
    for (int x = 0; x < W_; x++) {
      float v = h0[x];
      if (h1[x] > v) v = h1[x];
      if (h2[x] > v) v = h2[x];
      out[x] = v;
    }
    return out;
  }

 private:
  const float* hrow(int y) {
    const int slot = y % 3;
    if (tag_[slot] != y) {
      brightRow(rgb_, W_, y, b_.data());
      hmax3(b_.data(), W_, h_[slot].data());
      tag_[slot] = y;
    }
    return h_[slot].data();
  }
  const float* rgb_;
  int W_, H_;
  std::vector<float> b_, out_, h_[3];
  int tag_[3];
};

struct Extracted {
  std::vector<float> d;
  int w = 0, h = 0, s = 1, lev = 0;
  bool any = false;
};

/**
 * Color light (frac * rgb * alpha) on a grid of cells 2^lev px wide (extract with ch = 3).
 * The fraction comes from table T at the 3x3 brightness maximum (local) or the pixel's own
 * brightness, blended by the clip table when one is given.
 */
Extracted extract(const Image& img, int lev, const Table& T, double floor, bool local, const Table* clip) {
  const int W = img.width, H = img.height, s = 1 << lev;
  Extracted S;
  S.w = std::max(1, int(std::ceil(double(W) / s)));
  S.h = std::max(1, int(std::ceil(double(H) / s)));
  S.s = s;
  S.lev = lev;
  const int w = S.w, h = S.h;
  S.d.assign(size_t(w) * h * 3, 0.f);
  float* d = S.d.data();
  const float* rgb = img.rgb.data();
  const float* A = img.hasAlpha() ? img.alpha.data() : nullptr;
  std::unique_ptr<SplatAxis> AX, AY;
  if (lev > 0) {
    AX.reset(new SplatAxis(splatAxis(W, w, s)));
    AY.reset(new SplatAxis(splatAxis(H, h, s)));
  }
  const float* TT = T.data();
  const float* CT = clip ? clip->data() : nullptr;
  std::atomic<bool> anyFlag{false};

  // A band owns the grid rows [c0, c1) and visits every image row that splats into them.
  auto band = [&](int c0, int c1) {
    int ys = 0, ye = H;
    if (lev > 0) {
      ys = std::max(0, (c0 - 1) * s);
      ye = std::min(H, (c1 + 1) * s);
    } else {
      ys = c0;
      ye = c1;
    }
    std::unique_ptr<MaxRows> mx(local ? new MaxRows(rgb, W, H) : nullptr);
    bool any = false;
    for (int y = ys; y < ye; y++) {
      int r0 = y, r1 = y;
      double ty = 0;
      if (AY) {
        r0 = AY->i0[y];
        r1 = AY->i1[y];
        ty = AY->t[y];
      }
      const bool in0 = r0 >= c0 && r0 < c1, in1 = r1 >= c0 && r1 < c1;
      if (!in0 && !in1) continue;
      const float* bmRow = mx ? mx->row(y) : nullptr;
      const float* px = rgb + size_t(y) * W * 3;
      const float* al = A ? A + size_t(y) * W : nullptr;
      float* row0 = d + size_t(r0) * w * 3;
      float* row1 = d + size_t(r1) * w * 3;
      for (int x = 0; x < W; x++, px += 3) {
        double r = px[0], g = px[1], bl = px[2];
        double b = LR * r + LG * g + LB * bl, m = r > g ? r : g;
        if (bl > m) m = bl;
        m *= SAT;
        if (m > b) b = m;
        const double bq = bmRow ? double(bmRow[x]) : b;
        // (NaN / absurd values never pass, so one bad pixel cannot poison a blur)
        if (!(bq > floor) || !(bq < 1e6) || !(b < 1e6)) continue;
        if (!(r > 0)) r = 0;
        if (!(g > 0)) g = 0;
        if (!(bl > 0)) bl = 0;
        if (!(b > 0)) b = 0;
        double f;
        if (CT) {
          const double fb = b > floor ? look(TT, b) : 0;
          f = fb + (look(TT, bq) - fb) * look(CT, bq);
        } else {
          f = look(TT, bq);
        }
        if (al) f *= al[x];
        if (!(f > 0)) continue;
        any = true;
        if (!AX) {
          float* p = row0 + x * 3;
          p[0] = float(p[0] + f * r);
          p[1] = float(p[1] + f * g);
          p[2] = float(p[2] + f * bl);
          continue;
        }
        const int x0 = AX->i0[x], x1 = AX->i1[x];
        const double tx = AX->t[x];
        const double w11 = f * tx * ty, w10 = f * tx - w11, w01 = f * ty - w11, w00 = f - w10 - w01 - w11;
        if (in0) {
          float* p00 = row0 + x0 * 3;
          float* p10 = row0 + x1 * 3;
          p00[0] = float(p00[0] + w00 * r);
          p00[1] = float(p00[1] + w00 * g);
          p00[2] = float(p00[2] + w00 * bl);
          p10[0] = float(p10[0] + w10 * r);
          p10[1] = float(p10[1] + w10 * g);
          p10[2] = float(p10[2] + w10 * bl);
        }
        if (in1) {
          float* p01 = row1 + x0 * 3;
          float* p11 = row1 + x1 * 3;
          p01[0] = float(p01[0] + w01 * r);
          p01[1] = float(p01[1] + w01 * g);
          p01[2] = float(p01[2] + w01 * bl);
          p11[0] = float(p11[0] + w11 * r);
          p11[1] = float(p11[1] + w11 * g);
          p11[2] = float(p11[2] + w11 * bl);
        }
      }
    }
    if (any) anyFlag.store(true);
  };
  // Grid rows per band: about 32K image pixels each.
  const int rowsPer = lev > 0 ? std::max(1, rowsPerBand(size_t(W)) / s) : rowsPerBand(size_t(W));
  parallelRows(lev > 0 ? h : H, rowsPer, band);
  S.any = anyFlag.load();
  if (AX && S.any) {
    parallelRows(h, rowsPerBand(size_t(w) * 3), [&](int y0, int y1) {
      for (int Y = y0; Y < y1; Y++) {
        const double ny = AY->norm[Y];
        float* q = d + size_t(Y) * w * 3;
        for (int Xc = 0; Xc < w; Xc++) {
          const double inv = AX->norm[Xc] * ny;
          for (int c = 0; c < 3; c++) q[Xc * 3 + c] = float(q[Xc * 3 + c] * inv);
        }
      }
    });
  }
  return S;
}

// ---------------------------------------------------------------------------------------------
// Blurs and resampling
// ---------------------------------------------------------------------------------------------

/**
 * True (isotropic) Gaussian, clamp-to-edge, kernel truncated at 4 sigma; returns a new
 * buffer (gaussIso). The horizontal pass sums in double; the vertical pass accumulates in
 * the float output, as the engine does.
 */
std::vector<float> gaussIso(const float* src, int w, int h, int ch, double sigma) {
  const size_t n = size_t(w) * h * ch;
  if (!(sigma > 0.35) || w < 1 || h < 1) return std::vector<float>(src, src + n);
  std::vector<float> out(n);
  const int R = int(js::max(1, std::ceil(sigma * 4)));
  std::vector<float> K(size_t(R) + 1);
  double sum = 0;
  for (int k = 0; k <= R; k++) {
    K[k] = float(std::exp(-(double(k) * k) / (2 * sigma * sigma)));
    sum += k ? 2 * double(K[k]) : double(K[k]);
  }
  for (int k = 0; k <= R; k++) K[k] = float(K[k] / sum);
  const int rowLen = w * ch;
  const double k0 = K[0];
  std::vector<float> tmp(n);
  parallelRows(h, rowsPerBand(size_t(rowLen) * (R + 1)), [&](int y0, int y1) {
    std::vector<float> pad(size_t(w + 2 * R) * ch);
    std::vector<double> acc(static_cast<size_t>(rowLen));
    for (int y = y0; y < y1; y++) {
      const float* s = src + size_t(y) * rowLen;
      for (int x = -R; x < w + R; x++) {
        const int xi = x < 0 ? 0 : (x >= w ? w - 1 : x);
        for (int c = 0; c < ch; c++) pad[size_t(x + R) * ch + c] = s[xi * ch + c];
      }
      const float* p = pad.data() + size_t(R) * ch;
      for (int i = 0; i < rowLen; i++) acc[i] = k0 * p[i];
      for (int k = 1; k <= R; k++) {
        const int dk = k * ch;
        const double kk = K[k];
        for (int i = 0; i < rowLen; i++) acc[i] += kk * (double(p[i - dk]) + double(p[i + dk]));
      }
      float* t = tmp.data() + size_t(y) * rowLen;
      for (int i = 0; i < rowLen; i++) t[i] = float(acc[i]);
    }
  });
  parallelRows(h, rowsPerBand(size_t(rowLen) * (R + 1)), [&](int y0, int y1) {
    for (int y = y0; y < y1; y++) {
      float* o = out.data() + size_t(y) * rowLen;
      const float* t = tmp.data() + size_t(y) * rowLen;
      for (int i = 0; i < rowLen; i++) o[i] = float(k0 * t[i]);
      for (int k = 1; k <= R; k++) {
        const float* a = tmp.data() + size_t(y - k < 0 ? 0 : y - k) * rowLen;
        const float* b = tmp.data() + size_t(y + k >= h ? h - 1 : y + k) * rowLen;
        const double kk = K[k];
        for (int i = 0; i < rowLen; i++) o[i] = float(o[i] + kk * (double(a[i]) + double(b[i])));
      }
    }
  });
  return out;
}

/** Bilinear upsample by an exact factor s (pixel-centre aligned with splatAxis / down2). */
std::vector<float> upsampleBy(const float* src, int w, int h, int ch, int W, int H, int s) {
  std::vector<float> out(size_t(W) * H * ch);
  std::vector<int> x0(static_cast<size_t>(W)), x1(static_cast<size_t>(W));
  std::vector<float> tx(static_cast<size_t>(W));
  for (int x = 0; x < W; x++) {
    const double fx = (x + 0.5) / s - 0.5, fix = std::floor(fx);
    const int ix = int(fix);
    tx[x] = float(fx - fix);
    x0[x] = (ix < 0 ? 0 : ix >= w ? w - 1 : ix) * ch;
    x1[x] = (ix + 1 < 0 ? 0 : ix + 1 >= w ? w - 1 : ix + 1) * ch;
  }
  parallelRows(H, rowsPerBand(size_t(W) * ch * 2), [&](int ya, int yb) {
    for (int y = ya; y < yb; y++) {
      const double fy = (y + 0.5) / s - 0.5, fiy = std::floor(fy), ty = fy - fiy;
      const int iy = int(fiy);
      const float* r0 = src + size_t(iy < 0 ? 0 : iy >= h ? h - 1 : iy) * w * ch;
      const float* r1 = src + size_t(iy + 1 < 0 ? 0 : iy + 1 >= h ? h - 1 : iy + 1) * w * ch;
      float* o = out.data() + size_t(y) * W * ch;
      for (int x = 0; x < W; x++) {
        const float* a0 = r0 + x0[x];
        const float* a1 = r0 + x1[x];
        const float* b0 = r1 + x0[x];
        const float* b1 = r1 + x1[x];
        const double t = tx[x];
        for (int c = 0; c < ch; c++) {
          const double top = double(a0[c]) + (double(a1[c]) - double(a0[c])) * t;
          const double bot = double(b0[c]) + (double(b1[c]) - double(b0[c])) * t;
          *o++ = float(top + (bot - top) * ty);
        }
      }
    }
  });
  return out;
}

/**
 * Weighted sum of Gaussian blurs of src (w x h x ch): sig[k] in px of this buffer, wts[k] its
 * weight. Large sigmas run on pyramid levels (multiBlur). baseLev > 0: src was splatted from a
 * finer image and goes back through RowUp. Returns a new buffer the size of src, clamped >= 0.
 */
std::vector<float> multiBlur(const float* src, int w, int h, int ch, const std::vector<double>& sig,
                             const std::vector<double>& wts, int baseLev) {
  struct PlanK {
    int L;
    double s, wt;
  };
  const int n = int(sig.size());
  std::vector<PlanK> plan;
  int maxL = 0;
  for (int k = 0; k < n; k++) {
    double s = sig[k];
    int lw = w, lh = h, L = 0;
    while (s > 3 && lw > 8 && lh > 8) {
      s *= 0.5;
      lw = (lw + 1) >> 1;
      lh = (lh + 1) >> 1;
      L++;
    }
    // Blur (variance, px^2 of level L) the resampling already adds.
    double extra = baseLev > 0 ? 1.0 / 3 : 0;
    for (int j = 1; j <= L; j++) extra = extra / 4 + 0.1875 + 1.0 / 6;
    plan.push_back({L, std::sqrt(js::max(0, s * s - extra)), wts[k]});
    if (L > maxL && wts[k] > 0) maxL = L;
  }
  std::vector<Buf> lv(1);
  lv[0].w = w;
  lv[0].h = h;
  for (int L = 1; L <= maxL; L++) {
    const float* pd = L == 1 ? src : lv[L - 1].d.data();
    Buf dn = down2(pd, lv[L - 1].w, lv[L - 1].h, ch);
    lv.push_back(std::move(dn));
  }
  std::vector<float> acc;
  bool haveAcc = false;
  for (int L = maxL; L >= 0; L--) {
    const float* cd = L == 0 ? src : lv[L].d.data();
    const int cw = lv[L].w, chh = lv[L].h;
    if (haveAcc) acc = upsampleBy(acc.data(), lv[L + 1].w, lv[L + 1].h, ch, cw, chh, 2);
    for (int k = 0; k < n; k++) {
      if (plan[k].L != L || !(plan[k].wt > 0)) continue;
      // (an octave the resampling alone already blurs enough needs no copy)
      std::vector<float> blurred;
      const float* t = cd;
      if (plan[k].s > 0.35) {
        blurred = gaussIso(cd, cw, chh, ch, plan[k].s);
        t = blurred.data();
      }
      const double wt = plan[k].wt;
      const size_t len = size_t(cw) * chh * ch;
      if (!haveAcc) {
        acc.assign(len, 0.f);
        haveAcc = true;
      }
      float* a = acc.data();
      parallelRows(chh, rowsPerBand(size_t(cw) * ch), [&](int y0, int y1) {
        for (size_t i = size_t(y0) * cw * ch, e = size_t(y1) * cw * ch; i < e; i++) a[i] = float(a[i] + wt * t[i]);
      });
    }
  }
  if (!haveAcc) acc.assign(size_t(w) * h * ch, 0.f);
  for (float& v : acc) if (!(v > 0)) v = 0;
  return acc;
}

/** Column tables of RowUp: bilinear upsampling from a working grid (block size s) to W columns. */
struct RowUpTables {
  const float* src;
  int w, h, ch, s, W;
  std::vector<int> x0, x1;
  std::vector<float> tx;
  RowUpTables(const float* src_, int w_, int h_, int ch_, int s_, int W_)
      : src(src_), w(w_), h(h_), ch(ch_), s(s_), W(W_), x0(size_t(W_)), x1(size_t(W_)), tx(size_t(W_)) {
    for (int x = 0; x < W; x++) {
      const double fx = (x + 0.5) / s - 0.5, fix = std::floor(fx);
      const int ix = int(fix);
      tx[x] = float(fx - fix);
      x0[x] = (ix < 0 ? 0 : ix >= w ? w - 1 : ix) * ch;
      x1[x] = (ix + 1 < 0 ? 0 : ix + 1 >= w ? w - 1 : ix + 1) * ch;
    }
  }
};
/** RowUp.get for one band: full-resolution rows, one at a time (the row buffer is reused). */
class RowUp {
 public:
  explicit RowUp(const RowUpTables& t) : t_(t), row_(size_t(t.W) * t.ch), mid_(size_t(t.w) * t.ch) {}
  const float* get(int y) {
    const int s = t_.s, ch = t_.ch, w = t_.w, h = t_.h, n = w * ch;
    const float* src = t_.src;
    if (s == 1) return src + size_t(y) * n;
    const double fy = (y + 0.5) / s - 0.5, fiy = std::floor(fy), ty = fy - fiy;
    const int iy = int(fiy);
    const float* r0 = src + size_t(iy < 0 ? 0 : iy >= h ? h - 1 : iy) * n;
    const float* r1 = src + size_t(iy + 1 < 0 ? 0 : iy + 1 >= h ? h - 1 : iy + 1) * n;
    float* mid = mid_.data();
    float* row = row_.data();
    for (int i = 0; i < n; i++) mid[i] = float(r0[i] + (double(r1[i]) - double(r0[i])) * ty);
    const int* x0 = t_.x0.data();
    const int* x1 = t_.x1.data();
    const float* tx = t_.tx.data();
    if (ch == 3) {
      for (int x = 0, o = 0; x < t_.W; x++, o += 3) {
        const int a = x0[x], b = x1[x];
        const double t = tx[x];
        row[o] = float(mid[a] + (double(mid[b]) - double(mid[a])) * t);
        row[o + 1] = float(mid[a + 1] + (double(mid[b + 1]) - double(mid[a + 1])) * t);
        row[o + 2] = float(mid[a + 2] + (double(mid[b + 2]) - double(mid[a + 2])) * t);
      }
    } else {
      for (int x = 0; x < t_.W; x++) row[x] = float(mid[x0[x]] + (double(mid[x1[x]]) - double(mid[x0[x]])) * tx[x]);
    }
    return row;
  }

 private:
  const RowUpTables& t_;
  std::vector<float> row_, mid_;
};

// ---------------------------------------------------------------------------------------------
// Diffusion
// ---------------------------------------------------------------------------------------------

struct DiffusionMode {
  double base, span;
  double w[3];
  double boost, loss;
};
const DiffusionMode MIST = {0, 6, {0.25, 0.3, 0.45}, 1.5, 0.6};
const DiffusionMode BLACK_MIST = {2, 6, {0.45, 0.35, 0.2}, 1.5, 0.8};
const DiffusionMode SOFT = {0, 2, {0.55, 0.3, 0.15}, 0, 1};

/** Share of a pixel's light left in the sharp image, as a monotonic table (keepTable). */
template <class F>
Table keepTable(F wtf, double sl) {
  Table t(QN + 2);
  double env = 0;
  for (int i = 0; i <= QN + 1; i++) {
    const double q = js::min(1, double(i) / QN), b = q * q * 16, v = b * (1 - sl * wtf(b));
    if (v > env) env = v;
    t[i] = float(b > 0 ? env / b : 1);
  }
  return t;
}

}  // namespace

void toolDiffusion(Image& img, const Json& p, const ToolContext& ctx) {
  const int W = img.width, H = img.height;
  if (!(W > 0 && H > 0)) return;
  const std::string modeName = p["mode"].str("mist");
  const DiffusionMode& mode = modeName == "black" ? BLACK_MIST : modeName == "soft" ? SOFT : MIST;
  const double s = p["strength"].num(0.35);
  const double expo = mode.base + mode.span * p["highlights"].num(0.5), boost = mode.boost;
  // Weight of a pixel's light that scatters (wtf) and the scattered source (ws, with the highlight boost).
  auto wtf = [&](double b) -> double {
    return b >= 1 ? 1 : (expo > 0 ? std::pow(color::linearToSrgb(b), expo) : 1);
  };
  const Table ws = bTable([&](double b) {
    return wtf(b) * (1 + boost * util::smoothstep(CLIP_LO, 1, color::linearToSrgb(js::min(b, 1))));
  });
  const Table& CL = clipTable();
  const double sigma = p["size"].num(0.03) * ctx.unit;
  const int lev = blurLevel(W, H, sigma / 4);
  Extracted S = extract(img, lev, ws, 0, true, &CL);
  const double sc = 1.0 / S.s;
  std::vector<float> halo = S.any ? multiBlur(S.d.data(), S.w, S.h, 3, {sigma / 4 * sc, sigma / 2 * sc, sigma * sc},
                                              {mode.w[0], mode.w[1], mode.w[2]}, lev)
                                  : std::move(S.d);
  const auto T = tintGains(p["tint"].str("#ffffff"), 4);
  const double k0 = s * T[0], k1 = s * T[1], k2 = s * T[2], sl = s * mode.loss;
  const Table KP = keepTable(wtf, sl);
  const RowUpTables up(halo.data(), S.w, S.h, 3, S.s, W);
  float* rgb = img.rgb.data();
  const float* A = img.hasAlpha() ? img.alpha.data() : nullptr;
  parallelRows(H, rowsPerBand(size_t(W) * 3), [&](int y0, int y1) {
    RowUp rows(up);
    for (int y = y0; y < y1; y++) {
      const float* row = rows.get(y);
      size_t i = size_t(y) * W;
      float* o = rgb + i * 3;
      for (int x = 0, j = 0; x < W; x++, i++, o += 3, j += 3) {
        const double r = o[0], g = o[1], bl = o[2];
        double b = LR * r + LG * g + LB * bl, m = r > g ? r : g;
        if (bl > m) m = bl;
        m *= SAT;
        if (m > b) b = m;
        // keep = light that is not scattered and stays in the sharp image (the pixel's own weight).
        double keep = 1, cw = 0;
        if (b > 0 && b < 1e6) {
          keep = look(KP.data(), b);
          if (A) keep = 1 - A[i] * (1 - keep);
          cw = look(CL.data(), b);
        }
        double nr = r * keep + k0 * row[j], ng = g * keep + k1 * row[j + 1], nb = bl * keep + k2 * row[j + 2];
        if (cw > 0) {
          // A (nearly) clipped pixel never ends below its recorded level.
          const double fr = r * cw, fg = g * cw, fb = bl * cw;
          if (nr < fr) nr = fr;
          if (ng < fg) ng = fg;
          if (nb < fb) nb = fb;
        }
        o[0] = float(nr > 0 ? nr : 0);
        o[1] = float(ng > 0 ? ng : 0);
        o[2] = float(nb > 0 ? nb : 0);
      }
    }
  });
}

void toolGlow(Image& img, const Json& p, const ToolContext& ctx) {
  const int W = img.width, H = img.height;
  if (!(W > 0 && H > 0)) return;
  const BrightPass bp = brightPass(p["threshold"].num(0.7), p["knee"].num(0.15));
  const double sigma = p["size"].num(0.05) * ctx.unit;
  const int lev = blurLevel(W, H, sigma / 4);
  Extracted S = extract(img, lev, bp.t, bp.floor, true, &clipTable());
  if (!S.any) return;
  const double sc = 1.0 / S.s;
  const std::vector<float> halo =
      multiBlur(S.d.data(), S.w, S.h, 3, {sigma / 4 * sc, sigma / 2 * sc, sigma * sc}, {0.3, 0.3, 0.4}, lev);
  const auto T = tintGains(p["tint"].str("#ffd9a0"), 4);
  const double intensity = p["intensity"].num(0.6);
  const double k0 = intensity * T[0], k1 = intensity * T[1], k2 = intensity * T[2];
  const RowUpTables up(halo.data(), S.w, S.h, 3, S.s, W);
  float* rgb = img.rgb.data();
  parallelRows(H, rowsPerBand(size_t(W) * 3), [&](int y0, int y1) {
    RowUp rows(up);
    for (int y = y0; y < y1; y++) {
      const float* row = rows.get(y);
      float* o = rgb + size_t(y) * W * 3;
      for (int x = 0, j = 0; x < W; x++, o += 3, j += 3) {
        o[0] = float(o[0] + k0 * row[j]);
        o[1] = float(o[1] + k1 * row[j + 1]);
        o[2] = float(o[2] + k2 * row[j + 2]);
      }
    }
  });
}

}  // namespace cfx
