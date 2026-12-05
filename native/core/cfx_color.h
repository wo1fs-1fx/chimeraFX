// ChimeraFX native — color math, mirroring engine/src/core/10-color.js.
//
// Every function here reproduces its JavaScript counterpart operation by operation:
// tables are stored as float (Float32Array in JS) and all arithmetic runs in double, as JS
// numbers do. Keep it that way: the comparison tests expect agreement to ~1e-7.
#pragma once

#include <cmath>
#include <cstdint>
#include <string>

namespace cfx {
namespace color {

constexpr double LR = 0.2126, LG = 0.7152, LB = 0.0722;

/** sRGB EOTF: display [0..1+] -> linear. Negative/NaN -> 0. */
inline double srgbToLinear(double v) {
  if (!(v > 0)) return 0;
  return v <= 0.04045 ? v / 12.92 : std::pow((v + 0.055) / 1.055, 2.4);
}
/** sRGB inverse EOTF: linear [0..1+] -> display. Negative/NaN -> 0. Extends above 1. */
inline double linearToSrgb(double x) {
  if (!(x > 0)) return 0;
  return x <= 0.0031308 ? x * 12.92 : 1.055 * std::pow(x, 1 / 2.4) - 0.055;
}

const float* decodeTable8();    // 256 entries: srgbToLinear(i / 255)
const float* decodeTable16();   // 32769 entries: srgbToLinear(i / 32768)
const float* decodeTableU16();  // 65536 entries: srgbToLinear(i / 65535) (blend accumulators)
const float* encodeTable();     // ENC_N + 2 sqrt-spaced samples of the encode curve

constexpr int ENC_N = 8192;

/** Fast linear -> display, clamped to [0, 1] (C.encode01). */
inline double encode01(double x) {
  if (!(x > 0)) return 0;
  if (x >= 1) return 1;
  const float* T = encodeTable();
  double f = std::sqrt(x) * ENC_N;
  int i = int(f);
  double t = f - i;
  return double(T[i]) + (double(T[i + 1]) - double(T[i])) * t;
}

/** Fast display -> linear for d in [0, 1] (LS.image.decode01). */
inline double decode01(double d) {
  const float* T = decodeTable16();
  if (!(d > 0)) return 0;
  if (d >= 1) return T[32768];
  double f = d * 32768;
  int i = int(f);
  return double(T[i]) + (double(T[i + 1]) - double(T[i])) * (f - i);
}

/** '#rrggbb' (or '#rgb') display color -> linear RGB; anything else gives white (C.hexToRgb). */
void hexToLinear(const std::string& hex, double out[3]);

/** JS Math.round: halves round toward +infinity. */
inline double jsRound(double x) { return std::floor(x + 0.5); }

}  // namespace color

namespace util {

inline double clamp01(double x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }
inline double clamp(double x, double lo, double hi) { return x < lo ? lo : (x > hi ? hi : x); }
inline double smoothstep(double e0, double e1, double x) {
  if (e0 == e1) return x < e0 ? 0 : 1;
  double t = (x - e0) / (e1 - e0);
  t = t < 0 ? 0 : (t > 1 ? 1 : t);
  return t * t * (3 - 2 * t);
}
/** U.finite for values read from JSON (which never holds NaN or Infinity). */
inline double finite(double x, double fallback) { return std::isfinite(x) ? x : fallback; }

/** "lowbias32" integer hash (Chris Wellons), as LS.noise.hash1. */
inline uint32_t lowbias32(uint32_t x) {
  x ^= x >> 16;
  x *= 0x7feb352du;
  x ^= x >> 15;
  x *= 0x846ca68bu;
  x ^= x >> 16;
  return x;
}
/** LS.noise.hash2: hash of two integer coordinates and a seed. */
inline uint32_t hash2(int32_t x, int32_t y, int32_t seed) {
  return lowbias32(uint32_t(x) + lowbias32(uint32_t(y) + lowbias32(uint32_t(seed) + 0x9e3779b9u)));
}

}  // namespace util
}  // namespace cfx
