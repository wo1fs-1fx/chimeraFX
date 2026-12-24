// ChimeraFX native — Gaussian blurs and image pyramids (engine/src/core/30-blur.js).
//
// Threading never changes a result: rows are independent in horizontal passes, columns in
// vertical ones, and every element is summed in the engine's order. Where the engine runs
// several passes over the whole buffer (three box blurs in a row), each row or column band
// runs all of them in turn, which gives the same values and stays in cache.
#include "cfx_blur.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "cfx_js.h"
#include "cfx_parallel.h"

namespace cfx {
namespace blur {

namespace {

// One row of the horizontal running-sum box blur (boxH), radius r, clamp-to-edge.
void boxRowH(const float* src, float* dst, int w, int ch, int r) {
  if (r <= 0) {
    std::memcpy(dst, src, sizeof(float) * size_t(w) * ch);
    return;
  }
  const double inv = 1.0 / (2 * r + 1);
  for (int c = 0; c < ch; c++) {
    double sum = 0;
    for (int k = -r; k <= r; k++) {
      const int xi = k < 0 ? 0 : (k >= w ? w - 1 : k);
      sum += src[xi * ch + c];
    }
    dst[c] = float(sum * inv);
    for (int x = 1; x < w; x++) {
      int ai = x + r;
      if (ai >= w) ai = w - 1;
      int si = x - r - 1;
      if (si < 0) si = 0;
      sum += double(src[ai * ch + c]) - double(src[si * ch + c]);
      dst[x * ch + c] = float(sum * inv);
    }
  }
}

// The vertical running-sum box blur (boxV), radius r, clamp-to-edge, on the elements
// [i0, i1) of every row. sums: rowLen doubles of scratch (only [i0, i1) is used).
void boxColsV(const float* src, float* dst, int rowLen, int h, int r, int i0, int i1, double* sums) {
  if (r <= 0) {
    for (int y = 0; y < h; y++) {
      const size_t o = size_t(y) * rowLen + i0;
      std::memcpy(dst + o, src + o, sizeof(float) * size_t(i1 - i0));
    }
    return;
  }
  const double inv = 1.0 / (2 * r + 1);
  for (int i = i0; i < i1; i++) sums[i] = 0;
  for (int k = -r; k <= r; k++) {
    const int yi = k < 0 ? 0 : (k >= h ? h - 1 : k);
    const float* s = src + size_t(yi) * rowLen;
    for (int i = i0; i < i1; i++) sums[i] += s[i];
  }
  for (int i = i0; i < i1; i++) dst[i] = float(sums[i] * inv);
  for (int y = 1; y < h; y++) {
    int ay = y + r;
    if (ay >= h) ay = h - 1;
    int sy = y - r - 1;
    if (sy < 0) sy = 0;
    const float* a = src + size_t(ay) * rowLen;
    const float* s = src + size_t(sy) * rowLen;
    float* d = dst + size_t(y) * rowLen;
    for (int i = i0; i < i1; i++) {
      sums[i] += double(a[i]) - double(s[i]);
      d[i] = float(sums[i] * inv);
    }
  }
}

// Box radii of a 3-box Gaussian.
void boxRadii(double sigma, int r[3]) {
  std::vector<int> s = boxesForGauss(sigma, 3);
  for (int i = 0; i < 3; i++) r[i] = (s[i] - 1) / 2;
}

// Direct separable Gaussian for small sigmas (gaussSmall). Each output element is the sum
// over k = -rad..rad in order, kept in a row of doubles.
void gaussSmall(float* buf, int w, int h, int ch, double sigma) {
  const int rad = int(js::max(1, std::ceil(sigma * 3)));
  std::vector<float> kern(size_t(2 * rad + 1));
  double sum = 0;
  for (int k = -rad; k <= rad; k++) {
    kern[k + rad] = float(std::exp(-(double(k) * k) / (2 * sigma * sigma)));
    sum += kern[k + rad];
  }
  for (float& kv : kern) kv = float(kv / sum);
  const int rowLen = w * ch;
  std::vector<float> tmp(size_t(rowLen) * h);
  parallelRows(h, rowsPerBand(size_t(rowLen) * (2 * rad + 1)), [&](int y0, int y1) {
    std::vector<double> acc(static_cast<size_t>(rowLen));
    for (int y = y0; y < y1; y++) {
      const float* row = buf + size_t(y) * rowLen;
      std::fill(acc.begin(), acc.end(), 0.0);
      for (int k = -rad; k <= rad; k++) {
        const double kk = kern[k + rad];
        for (int x = 0; x < w; x++) {
          int xi = x + k;
          xi = xi < 0 ? 0 : (xi >= w ? w - 1 : xi);
          const float* s = row + xi * ch;
          double* a = acc.data() + x * ch;
          for (int c = 0; c < ch; c++) a[c] += s[c] * kk;
        }
      }
      float* t = tmp.data() + size_t(y) * rowLen;
      for (int i = 0; i < rowLen; i++) t[i] = float(acc[i]);
    }
  });
  parallelRows(h, rowsPerBand(size_t(rowLen) * (2 * rad + 1)), [&](int y0, int y1) {
    std::vector<double> acc(static_cast<size_t>(rowLen));
    for (int y = y0; y < y1; y++) {
      std::fill(acc.begin(), acc.end(), 0.0);
      for (int k = -rad; k <= rad; k++) {
        int yi = y + k;
        yi = yi < 0 ? 0 : (yi >= h ? h - 1 : yi);
        const float* t = tmp.data() + size_t(yi) * rowLen;
        const double kk = kern[k + rad];
        for (int i = 0; i < rowLen; i++) acc[i] += t[i] * kk;
      }
      float* o = buf + size_t(y) * rowLen;
      for (int i = 0; i < rowLen; i++) o[i] = float(acc[i]);
    }
  });
}

}  // namespace

// After Ivan Kutskir's boxesForGauss (MIT License: THIRD_PARTY_NOTICES.md).
std::vector<int> boxesForGauss(double sigma, int n) {
  const double wIdeal = std::sqrt((12 * sigma * sigma / n) + 1);
  double wl = std::floor(wIdeal);
  if (std::fmod(wl, 2) == 0) wl--;
  const double wu = wl + 2;
  const double mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const double m = js::round(mIdeal);
  std::vector<int> sizes;
  for (int i = 0; i < n; i++) sizes.push_back(int(i < m ? wl : wu));
  return sizes;
}

void gaussianInPlace(float* buf, int w, int h, int ch, double sigma) {
  if (!(sigma > 0.3) || w < 1 || h < 1) return;
  if (sigma < 2.5) {
    gaussSmall(buf, w, h, ch, sigma);
    return;
  }
  int r[3];
  boxRadii(sigma, r);
  const int rowLen = w * ch;
  std::vector<float> tmp(size_t(rowLen) * h);
  // 3 horizontal passes (buf -> tmp -> buf -> tmp), then 3 vertical (tmp -> buf -> tmp -> buf).
  parallelRows(h, rowsPerBand(size_t(rowLen) * 3), [&](int y0, int y1) {
    for (int y = y0; y < y1; y++) {
      float* b = buf + size_t(y) * rowLen;
      float* t = tmp.data() + size_t(y) * rowLen;
      boxRowH(b, t, w, ch, r[0]);
      boxRowH(t, b, w, ch, r[1]);
      boxRowH(b, t, w, ch, r[2]);
    }
  });
  std::vector<double> sums(static_cast<size_t>(rowLen));
  parallelColumns(rowLen, h * 3, [&](int i0, int i1) {
    boxColsV(tmp.data(), buf, rowLen, h, r[0], i0, i1, sums.data());
    boxColsV(buf, tmp.data(), rowLen, h, r[1], i0, i1, sums.data());
    boxColsV(tmp.data(), buf, rowLen, h, r[2], i0, i1, sums.data());
  });
}

void gaussianXYInPlace(float* buf, int w, int h, int ch, double sigmaX, double sigmaY) {
  const int rowLen = w * ch;
  if (w < 1 || h < 1) return;
  std::vector<float> tmp(size_t(rowLen) * h);
  int r[3];
  if (sigmaX > 0.3) {
    boxRadii(js::max(sigmaX, 0.8), r);
    // buf -> tmp -> buf -> tmp, then buf.set(tmp).
    parallelRows(h, rowsPerBand(size_t(rowLen) * 3), [&](int y0, int y1) {
      for (int y = y0; y < y1; y++) {
        float* b = buf + size_t(y) * rowLen;
        float* t = tmp.data() + size_t(y) * rowLen;
        boxRowH(b, t, w, ch, r[0]);
        boxRowH(t, b, w, ch, r[1]);
        boxRowH(b, t, w, ch, r[2]);
        std::memcpy(b, t, sizeof(float) * size_t(rowLen));
      }
    });
  }
  if (sigmaY > 0.3) {
    boxRadii(js::max(sigmaY, 0.8), r);
    std::vector<double> sums(static_cast<size_t>(rowLen));
    parallelColumns(rowLen, h * 3, [&](int i0, int i1) {
      boxColsV(buf, tmp.data(), rowLen, h, r[0], i0, i1, sums.data());
      boxColsV(tmp.data(), buf, rowLen, h, r[1], i0, i1, sums.data());
      boxColsV(buf, tmp.data(), rowLen, h, r[2], i0, i1, sums.data());
      for (int y = 0; y < h; y++) {
        const size_t o = size_t(y) * rowLen + i0;
        std::memcpy(buf + o, tmp.data() + o, sizeof(float) * size_t(i1 - i0));
      }
    });
  }
}

Level downsample2(const float* src, int w, int h, int ch) {
  Level L;
  const int dw = std::max(1, (w + 1) >> 1), dh = std::max(1, (h + 1) >> 1);
  L.width = dw;
  L.height = dh;
  L.data.resize(size_t(dw) * dh * ch);
  float* out = L.data.data();
  parallelRows(dh, rowsPerBand(size_t(dw) * ch * 4), [&](int ya, int yb) {
    for (int y = ya; y < yb; y++) {
      const int y0 = std::min(h - 1, y * 2), y1 = std::min(h - 1, y * 2 + 1);
      for (int x = 0; x < dw; x++) {
        const int x0 = std::min(w - 1, x * 2), x1 = std::min(w - 1, x * 2 + 1);
        const float* a = src + (size_t(y0) * w + x0) * ch;
        const float* b = src + (size_t(y0) * w + x1) * ch;
        const float* c = src + (size_t(y1) * w + x0) * ch;
        const float* d = src + (size_t(y1) * w + x1) * ch;
        float* o = out + (size_t(y) * dw + x) * ch;
        for (int k = 0; k < ch; k++) o[k] = float(0.25 * (double(a[k]) + double(b[k]) + double(c[k]) + double(d[k])));
      }
    }
  });
  return L;
}

std::vector<float> upsample(const float* src, int w, int h, int ch, int W, int H) {
  if (w == W && h == H) return std::vector<float>(src, src + size_t(w) * h * ch);
  std::vector<float> out(size_t(W) * H * ch);
  const double sx = double(w) / W, sy = double(h) / H;
  std::vector<int> xi0(static_cast<size_t>(W)), xi1(static_cast<size_t>(W));
  std::vector<float> xt(static_cast<size_t>(W));
  for (int x = 0; x < W; x++) {
    const double fx = (x + 0.5) * sx - 0.5, fix = std::floor(fx);
    const int ix = int(fix);
    xt[x] = float(fx - fix);
    xi0[x] = ix < 0 ? 0 : (ix >= w ? w - 1 : ix);
    xi1[x] = ix + 1 < 0 ? 0 : (ix + 1 >= w ? w - 1 : ix + 1);
  }
  parallelRows(H, rowsPerBand(size_t(W) * ch * 2), [&](int ya, int yb) {
    for (int y = ya; y < yb; y++) {
      const double fy = (y + 0.5) * sy - 0.5, fiy = std::floor(fy), ty = fy - fiy;
      const int iy = int(fiy);
      const float* r0 = src + size_t(iy < 0 ? 0 : (iy >= h ? h - 1 : iy)) * w * ch;
      const float* r1 = src + size_t(iy + 1 < 0 ? 0 : (iy + 1 >= h ? h - 1 : iy + 1)) * w * ch;
      float* o = out.data() + size_t(y) * W * ch;
      for (int x = 0; x < W; x++) {
        const float* a0 = r0 + xi0[x] * ch;
        const float* a1 = r0 + xi1[x] * ch;
        const float* b0 = r1 + xi0[x] * ch;
        const float* b1 = r1 + xi1[x] * ch;
        const double t = xt[x];
        for (int k = 0; k < ch; k++) {
          const double top = double(a0[k]) + (double(a1[k]) - double(a0[k])) * t;
          const double bot = double(b0[k]) + (double(b1[k]) - double(b0[k])) * t;
          o[x * ch + k] = float(top + (bot - top) * ty);
        }
      }
    }
  });
  return out;
}

Level blurSmall(const float* src, int w, int h, int ch, double sigma) {
  Level cur;
  const float* data = src;
  int cw = w, chh = h, scale = 1;
  double s = sigma;
  bool owned = false;
  while (s > 8 && cw > 8 && chh > 8) {
    Level d = downsample2(data, cw, chh, ch);
    cur = std::move(d);
    data = cur.data.data();
    cw = cur.width;
    chh = cur.height;
    owned = true;
    s = s / 2;
    scale *= 2;
    // The 2x2 box adds ~0.5 px (at the finer level) of blur; compensate slightly.
    s = std::sqrt(js::max(0, s * s - 0.25 * 0.25));
  }
  if (!owned) cur.data.assign(src, src + size_t(w) * h * ch);
  cur.width = cw;
  cur.height = chh;
  cur.scale = scale;
  gaussianInPlace(cur.data.data(), cw, chh, ch, s);
  return cur;
}

std::vector<float> blur(const float* src, int w, int h, int ch, double sigma) {
  Level small = blurSmall(src, w, h, ch, sigma);
  if (small.width == w && small.height == h) return std::move(small.data);
  return upsample(small.data.data(), small.width, small.height, ch, w, h);
}

std::vector<float> blurPlane(const float* plane, int w, int h, double sigma) { return blur(plane, w, h, 1, sigma); }

Image blurImage(const Image& img, double sigma) {
  const int w = img.width, h = img.height;
  const size_t n = img.pixels();
  Image out;
  out.width = w;
  out.height = h;
  if (!img.hasAlpha()) {
    out.rgb = blur(img.rgb.data(), w, h, 3, sigma);
    return out;
  }
  const float* rgb = img.rgb.data();
  const float* al = img.alpha.data();
  std::vector<float> pm(n * 4);
  parallelRows(h, rowsPerBand(size_t(w) * 4), [&](int y0, int y1) {
    for (size_t i = size_t(y0) * w; i < size_t(y1) * w; i++) {
      const double a = al[i];
      pm[i * 4] = float(rgb[i * 3] * a);
      pm[i * 4 + 1] = float(rgb[i * 3 + 1] * a);
      pm[i * 4 + 2] = float(rgb[i * 3 + 2] * a);
      pm[i * 4 + 3] = float(a);
    }
  });
  std::vector<float> r = blur(pm.data(), w, h, 4, sigma);
  out.alpha = img.alpha;
  out.rgb.resize(n * 3);
  parallelRows(h, rowsPerBand(size_t(w) * 4), [&](int y0, int y1) {
    for (size_t j = size_t(y0) * w; j < size_t(y1) * w; j++) {
      const double aa = r[j * 4 + 3], inv = aa > 1e-6 ? 1 / aa : 0;
      out.rgb[j * 3] = float(r[j * 4] * inv);
      out.rgb[j * 3 + 1] = float(r[j * 4 + 1] * inv);
      out.rgb[j * 3 + 2] = float(r[j * 4 + 2] * inv);
    }
  });
  return out;
}

std::vector<Level> pyramid(const float* src, int w, int h, int ch, int levels) {
  std::vector<Level> out(1);
  out[0].data.assign(src, src + size_t(w) * h * ch);
  out[0].width = w;
  out[0].height = h;
  for (int l = 1; l < levels && out.back().width > 2 && out.back().height > 2; l++) {
    const Level& cur = out.back();
    std::vector<float> blurred(cur.data);
    gaussianInPlace(blurred.data(), cur.width, cur.height, ch, 1.0);
    Level d = downsample2(blurred.data(), cur.width, cur.height, ch);
    d.scale = cur.scale * 2;
    out.push_back(std::move(d));
  }
  return out;
}

}  // namespace blur
}  // namespace cfx
