// ChimeraFX native — resolution-independent masks (engine/src/core/50-masks.js).
#pragma once

#include <algorithm>
#include <cmath>

#include "cfx_color.h"

namespace cfx {

/**
 * LS.masks.radial with no angle, stretch 1 and no inversion (LS.masks.radialDistance +
 * smoothstep): 0 inside `radius`, rising to 1 across `softness`, both in half-diagonals.
 * Called with u = (x + 0.5) / width, v = (y + 0.5) / height.
 */
struct RadialMask {
  double cx, cy, round, stretch, ca, sa, ex, ey, px, py, e0, e1;
  RadialMask(double cx_, double cy_, double radius, double softness, double roundness, int width, int height) {
    cx = util::finite(cx_, 0.5);
    cy = util::finite(cy_, 0.5);
    round = util::clamp01(util::finite(roundness, 1));
    stretch = 1;
    double ang = 0 * M_PI / 180;
    ca = std::cos(ang);
    sa = std::sin(ang);
    double halfDiag = 0.5 * std::sqrt(double(width) * width + double(height) * height);
    ex = 2 / M_SQRT2;
    ey = 2 / M_SQRT2;
    px = width / halfDiag;
    py = height / halfDiag;
    double r = std::max(0.0, util::finite(radius, 0.5));
    double s = std::max(1e-4, util::finite(softness, 0.3));
    e0 = r - s * 0.5;
    e1 = r + s * 0.5;
  }
  double operator()(double u, double v) const {
    double du = u - cx, dv = v - cy;
    double ax = du * ex, ay = dv * ey;
    double bx = du * px, by = dv * py;
    double x = ax + (bx - ax) * round, y = ay + (by - ay) * round;
    double rx = x * ca + y * sa, ry = -x * sa + y * ca;
    rx /= stretch;
    return util::smoothstep(e0, e1, std::sqrt(rx * rx + ry * ry));
  }
};

}  // namespace cfx
