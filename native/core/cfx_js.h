// ChimeraFX native — JavaScript number semantics the ports rely on.
//
// The engine is JavaScript: every value is a double and Math.* has its own rules for NaN,
// signed zeros and rounding. These helpers reproduce the cases the ports meet, so a port can
// be read line by line against its JS source.
//
// Porting rules (see native/README.md):
//  - Float32Array data is float here; arithmetic is double, as in JS. In C++ float + float is
//    computed in float, so every float read that takes part in arithmetic is converted to
//    double first (load it into a double, or cast).
//  - Keep the JS evaluation order: a + b + c is (a + b) + c, a * b / c is (a * b) / c.
//  - Results stored into a Float32Array are rounded to float at that point, and only there.
#pragma once

#include <cmath>
#include <cstdint>
#include <limits>

namespace cfx {
namespace js {

/** Math.round: the nearest integer, halves toward +infinity (exact for every double). */
inline double round(double x) {
  double r = std::floor(x);
  return x - r >= 0.5 ? r + 1 : r;
}

/** Math.max of two numbers: NaN if either is NaN, and max(+0, -0) is +0. */
inline double max(double a, double b) {
  if (a != a || b != b) return std::numeric_limits<double>::quiet_NaN();
  if (a == b) return std::signbit(a) ? b : a;
  return a > b ? a : b;
}
/** Math.min of two numbers: NaN if either is NaN, and min(+0, -0) is -0. */
inline double min(double a, double b) {
  if (a != a || b != b) return std::numeric_limits<double>::quiet_NaN();
  if (a == b) return std::signbit(a) ? a : b;
  return a < b ? a : b;
}
inline double max(double a, double b, double c) { return max(max(a, b), c); }

/** x | 0 for |x| < 2^31 (NaN gives 0, as in JS); the ports only use it on small indices. */
inline int32_t toInt32(double x) { return x == x ? int32_t(x) : 0; }

}  // namespace js
}  // namespace cfx
