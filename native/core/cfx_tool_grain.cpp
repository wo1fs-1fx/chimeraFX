// ChimeraFX native — Film Grain (engine/src/tools/30-film.js).
//
// Grain is added in display space, scaled by a luminance response curve and a per-channel
// toe. The noise is hashed per lattice node from the tool's seed, so it is identical to the
// engine's: the same look gives the same grain pattern here and in the Studio.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <memory>
#include <string>
#include <vector>

#include "cfx_color.h"
#include "cfx_parallel.h"
#include "cfx_tools.h"

namespace cfx {

namespace {

using util::lowbias32;

constexpr double GRAIN_STD = 0.12;   // display-space std at amount 1
constexpr double GRAIN_TOE = 2;      // per-channel toe
constexpr double GRAIN_CLUMP = 0.8;  // weight of the clump octave
constexpr double GRAIN_CELL = 0.62;  // B-spline lattice spacing per unit of grain size
const double IH_INV = 1 / 147.80063; // Irwin-Hall(4) of bytes: std 147.8
constexpr int RN = 256;

// display -> linear through the film tools' table (toLin in 30-film.js).
constexpr int DEC_N = 4096;
constexpr double DEC_MAX = 1.25;
const float* decTable() {
  static const std::vector<float> T = [] {
    const int len = int(color::jsRound(DEC_N * DEC_MAX));
    std::vector<float> t(len + 2);
    for (int i = 0; i <= len + 1; i++) t[i] = float(color::srgbToLinear(double(i) / DEC_N));
    return t;
  }();
  return T.data();
}
inline double toLin(double v) {
  if (!(v > 0)) return 0;
  if (v >= DEC_MAX) return color::srgbToLinear(v);
  const float* T = decTable();
  double f = v * DEC_N;
  int i = int(f);
  return double(T[i]) + (double(T[i + 1]) - double(T[i])) * (f - i);
}
inline double toDisp(double x) { return x > 1 ? color::linearToSrgb(x) : color::encode01(x); }

/** Soft min(t, 1): t / (1 + t^8)^(1/8). */
inline double toeTaper(double t) {
  double t2 = t * t, t4 = t2 * t2;
  return t / std::sqrt(std::sqrt(std::sqrt(1 + t4 * t4)));
}

double bspline(double d) {
  d = d < 0 ? -d : d;
  if (d < 1) return (4 - 6 * d * d + 3 * d * d * d) / 6;
  if (d < 2) { double t = 2 - d; return t * t * t / 6; }
  return 0;
}
double bsplineCdf(double z) {
  if (z <= -2) return 0;
  if (z >= 2) return 1;
  if (z < 0) return 1 - bsplineCdf(-z);
  if (z < 1) return 0.5 + (4 * z - 2 * z * z * z + 0.75 * z * z * z * z) / 6;
  double t = 2 - z;
  return 1 - t * t * t * t / 24;
}
/** Weight of lattice node i for a pixel covering [a, a + B) in lattice units. */
double boxWeight(double a, double B, double i) {
  return B < 1e-4 ? bspline(a + 0.5 * B - i) : (bsplineCdf(a + B - i) - bsplineCdf(a - i)) / B;
}
struct FieldStats { double v, c1; };
FieldStats fieldStats(double B) {
  const int P = 96;
  double v = 0, c1 = 0;
  for (int k = 0; k < P; k++) {
    double a = (k + 0.5) / P;
    for (double i = std::floor(a) - 3; i <= std::floor(a + 2 * B) + 3; i++) {
      double w0 = boxWeight(a, B, i), w1 = boxWeight(a + B, B, i);
      v += w0 * w0;
      c1 += w0 * w1;
    }
  }
  return {v / P, c1 / P};
}
double V0() {
  static const double v = fieldStats(0).v;
  return v;
}

double responseCurve(const std::string& kind, double Y) {
  using util::smoothstep;
  if (kind == "flat") return smoothstep(0, 0.05, Y) * (1 - 0.3 * smoothstep(0.95, 1, Y));
  if (kind == "shadows") return smoothstep(0, 0.07, Y) * (1 - 0.85 * smoothstep(0.15, 0.75, Y));
  if (kind == "highlights")
    return (0.15 + 0.85 * smoothstep(0.3, 0.85, Y)) * (1 - 0.35 * smoothstep(0.96, 1, Y)) * smoothstep(0, 0.05, Y);
  return smoothstep(0, 0.15, Y) * (1 - 0.65 * smoothstep(0.35, 0.95, Y));  // film
}
std::vector<float> responseTable(const std::string& kind) {
  std::vector<float> T(RN + 2);
  for (int i = 0; i <= RN + 1; i++) T[i] = float(responseCurve(kind, std::min(1.0, double(i) / RN)));
  return T;
}

inline float latticeValue(uint32_t key, int i) {
  uint32_t hh = lowbias32(key + uint32_t(i - 1) * 0x9e3779b1u);
  int sum = int(hh & 255) + int((hh >> 8) & 255) + int((hh >> 16) & 255) + int(hh >> 24) - 510;
  return float(double(sum) * IH_INV);
}

constexpr int64_t NO_TAG = std::numeric_limits<int64_t>::min();

/** A generator of noise rows: rows(f)[x] after row(y). One per band of rows (not shared). */
class NoiseRows {
 public:
  virtual ~NoiseRows() = default;
  virtual void row(int y) = 0;
  const float* rows(int f) const { return rows_[f].data(); }

 protected:
  std::vector<std::vector<float>> rows_;
};

/** Pixel -> lattice weights of LatticeNoise, shared by every band. */
struct LatticeGeom {
  double B;
  int w, h, nx;
  std::vector<int32_t> cx, ry;
  std::vector<float> cw, rw;
  LatticeGeom(int w_, int h_, double cellPx) : B(1 / cellPx), w(w_), h(h_) {
    nx = int(std::floor((w - 1) * B)) + 6;
    cx.resize(w); cw.resize(size_t(w) * 5);
    ry.resize(h); rw.resize(size_t(h) * 5);
    const double v0 = V0();
    for (int x = 0; x < w; x++) {
      double i0 = std::floor(x * B) - 1;
      cx[x] = int32_t(i0 + 1);
      for (int t = 0; t < 5; t++) cw[size_t(x) * 5 + t] = float(boxWeight(x * B, B, i0 + t) / v0);
    }
    for (int y = 0; y < h; y++) {
      double i0 = std::floor(y * B) - 1;
      ry[y] = int32_t(i0);
      for (int t = 0; t < 5; t++) rw[size_t(y) * 5 + t] = float(boxWeight(y * B, B, i0 + t));
    }
  }
};

/** Grain cells >= 1 px: box-integrated B-spline lattice noise (LatticeNoise). */
class LatticeNoise : public NoiseRows {
 public:
  LatticeNoise(const LatticeGeom& g, const std::vector<int32_t>& seeds) : g_(g), seeds_(seeds) {
    const int nf = int(seeds.size());
    ring_.assign(size_t(nf) * 8, std::vector<float>(g.nx));
    tags_.assign(size_t(nf) * 8, NO_TAG);
    vrow_.assign(nf, std::vector<float>(g.nx));
    rows_.assign(nf, std::vector<float>(g.w));
  }
  void row(int y) override {
    const int nx = g_.nx, w = g_.w, j0 = g_.ry[y];
    for (size_t f = 0; f < seeds_.size(); f++) {
      float* V = vrow_[f].data();
      float* out = rows_[f].data();
      std::fill(V, V + nx, 0.f);
      for (int t = 0; t < 5; t++) {
        double wt = g_.rw[size_t(y) * 5 + t];
        if (wt == 0) continue;
        const float* R = node(f, j0 + t);
        for (int i = 0; i < nx; i++) V[i] = float(double(V[i]) + wt * double(R[i]));
      }
      const int32_t* cx = g_.cx.data();
      const float* cw = g_.cw.data();
      for (int x = 0, q = 0; x < w; x++, q += 5) {
        const int c = cx[x];
        out[x] = float(double(cw[q]) * V[c] + double(cw[q + 1]) * V[c + 1] + double(cw[q + 2]) * V[c + 2] +
                       double(cw[q + 3]) * V[c + 3] + double(cw[q + 4]) * V[c + 4]);
      }
    }
  }

 private:
  const float* node(size_t f, int32_t j) {
    const size_t slot = f * 8 + (uint32_t(j) & 7);
    std::vector<float>& R = ring_[slot];
    if (tags_[slot] == j) return R.data();
    const uint32_t key = lowbias32((uint32_t(j) * 0x85ebca77u) ^ uint32_t(seeds_[f]));
    for (int i = 0; i < g_.nx; i++) R[i] = latticeValue(key, i);
    tags_[slot] = j;
    return R.data();
  }
  const LatticeGeom& g_;
  std::vector<int32_t> seeds_;
  std::vector<std::vector<float>> ring_, vrow_;
  std::vector<int64_t> tags_;
};

/** Grain finer than a pixel: white noise with a separable [c, 1, c] filter (WhiteNoise). */
class WhiteNoise : public NoiseRows {
 public:
  WhiteNoise(int w, double B, const std::vector<int32_t>& seeds) : w_(w), seeds_(seeds) {
    double Bs = std::min(B, 32.0);
    FieldStats st = fieldStats(Bs);
    double F = st.v / V0() * (Bs / B);
    double rho = util::clamp(st.c1 / st.v * (Bs / B), 0, 0.6);
    c_ = rho > 1e-6 ? (1 - std::sqrt(1 - 2 * rho * rho)) / (2 * rho) : 0;
    scale_ = F / (1 + 2 * c_ * c_);
    raw_.resize(size_t(w) + 2);
    const size_t nf = seeds.size();
    hr_.assign(nf * 4, std::vector<float>(w));
    tags_.assign(nf * 4, NO_TAG);
    rows_.assign(nf, std::vector<float>(w));
  }
  void row(int y) override {
    for (size_t f = 0; f < seeds_.size(); f++) {
      const float* A = hrow(f, y - 1);
      const float* M = hrow(f, y);
      const float* Z = hrow(f, y + 1);
      float* out = rows_[f].data();
      for (int x = 0; x < w_; x++) out[x] = float((double(M[x]) + c_ * (double(A[x]) + double(Z[x]))) * scale_);
    }
  }

 private:
  const float* hrow(size_t f, int32_t y) {
    const size_t slot = f * 4 + (uint32_t(y) & 3);
    std::vector<float>& H = hr_[slot];
    if (tags_[slot] == y) return H.data();
    const uint32_t key = lowbias32((uint32_t(y) * 0x85ebca77u) ^ uint32_t(seeds_[f]));
    for (int x = 0; x < w_ + 2; x++) raw_[x] = latticeValue(key, x);
    for (int k = 0; k < w_; k++) H[k] = float(double(raw_[k + 1]) + c_ * (double(raw_[k]) + double(raw_[k + 2])));
    tags_[slot] = y;
    return H.data();
  }
  int w_;
  std::vector<int32_t> seeds_;
  double c_ = 0, scale_ = 1;
  std::vector<float> raw_;
  std::vector<std::vector<float>> hr_;
  std::vector<int64_t> tags_;
};

/** noiseRows(w, h, cellPx, seeds) of the engine, as a factory for one band. */
struct NoiseSpec {
  int w, h;
  double cellPx;
  std::vector<int32_t> seeds;
  std::unique_ptr<LatticeGeom> geom;
  NoiseSpec(int w_, int h_, double cell, std::vector<int32_t> s) : w(w_), h(h_), cellPx(cell), seeds(std::move(s)) {
    if (cellPx >= 1) geom.reset(new LatticeGeom(w, h, cellPx));
  }
  std::unique_ptr<NoiseRows> make() const {
    if (geom) return std::unique_ptr<NoiseRows>(new LatticeNoise(*geom, seeds));
    return std::unique_ptr<NoiseRows>(new WhiteNoise(w, 1 / cellPx, seeds));
  }
};

}  // namespace

void toolGrain(Image& img, const Json& p, const ToolContext& ctx) {
  const int w = img.width, h = img.height;
  const double amp = p["amount"].num(0) * GRAIN_STD;
  if (!(w > 0 && h > 0) || !(amp > 0)) return;
  const double cellPx = std::max(1e-3, p["size"].num(1.5) / 2000 * h * GRAIN_CELL);
  const double colorK = util::clamp01(p["color"].num(0));
  const int nf = colorK > 0 ? 3 : 1;
  const uint32_t base = lowbias32(uint32_t(ctx.seed));
  std::vector<int32_t> seeds;
  for (int f = 0; f < nf; f++) seeds.push_back(int32_t(lowbias32(base + uint32_t(f + 1) * 0x632be5abu)));
  // Two octaves: grain clumps of `size` (per dye layer when colored) plus individual grains
  // at half that size (shared), so large grain stays crisp.
  NoiseSpec clumpSpec(w, h, cellPx, seeds);
  NoiseSpec grainSpec(w, h, cellPx * 0.5, {int32_t(lowbias32(base ^ 0x2545f491u))});
  const std::vector<float> resp = responseTable(p["response"].str("film"));
  const double wc = GRAIN_CLUMP, wf = std::sqrt(1 - GRAIN_CLUMP * GRAIN_CLUMP);
  // Color grain: a common (luma) component with unit variance plus chroma deviations scaled
  // so that color = 1 gives chroma grain as strong as luma.
  const double INV_SQRT3 = 1 / std::sqrt(3.0), ck = colorK * std::sqrt(1.5) * wc;
  float* rgb = img.rgb.data();
  parallelRows(h, 32, [&](int y0, int y1) {
    std::unique_ptr<NoiseRows> clumps = clumpSpec.make(), grains = grainSpec.make();
    for (int y = y0; y < y1; y++) {
      clumps->row(y);
      grains->row(y);
      const float* n0 = clumps->rows(0);
      const float* n1 = clumps->rows(nf > 1 ? 1 : 0);
      const float* n2 = clumps->rows(nf > 1 ? 2 : 0);
      const float* nfine = grains->rows(0);
      float* o = rgb + size_t(y) * w * 3;
      for (int x = 0; x < w; x++, o += 3) {
        double nr, ng, nb;
        if (nf == 1) {
          nr = ng = nb = wc * n0[x] + wf * nfine[x];
        } else {
          double a0 = n0[x], a1 = n1[x], a2 = n2[x], sum = a0 + a1 + a2;
          double m = wc * sum * INV_SQRT3 + wf * nfine[x], mu = sum / 3;
          nr = m + ck * (a0 - mu);
          ng = m + ck * (a1 - mu);
          nb = m + ck * (a2 - mu);
        }
        double r = o[0], g = o[1], b = o[2], dr, dg, db;
        if (r <= 1 && g <= 1 && b <= 1) { dr = color::encode01(r); dg = color::encode01(g); db = color::encode01(b); }
        else { dr = toDisp(r); dg = toDisp(g); db = toDisp(b); }
        double Y = color::LR * dr + color::LG * dg + color::LB * db;
        if (Y > 1) Y = 1;
        double fy = Y * RN;
        int iy = int(fy);
        double k = amp * (double(resp[iy]) + (double(resp[iy + 1]) - double(resp[iy])) * (fy - iy));
        if (!(k > 0)) continue;
        double lim = GRAIN_TOE * k;
        o[0] = float(toLin(dr + (dr < 2.5 * lim ? k * toeTaper(dr / lim) : k) * nr));
        o[1] = float(toLin(dg + (dg < 2.5 * lim ? k * toeTaper(dg / lim) : k) * ng));
        o[2] = float(toLin(db + (db < 2.5 * lim ? k * toeTaper(db / lim) : k) * nb));
      }
    }
  });
}

}  // namespace cfx
