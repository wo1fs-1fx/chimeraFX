// ChimeraFX native — applying a baked 3D LUT (LS.lut.apply, engine/src/core/70-lut3d.js).
//
// Runs of color tools are baked by the JavaScript engine (the same code the Studio runs)
// into size^3 RGB entries over a linear shaper:
//   S(x) = 0.8 * sRGB(x) for x <= 1,  0.8 + 0.2 * log2(x) / 4 up to x = 16,
// red varying fastest. This applies them with the engine's tetrahedral interpolation.
#pragma once

#include <vector>

#include "cfx_image.h"

namespace cfx {

struct Lut3D {
  int size = 0;
  std::vector<float> data;  // size^3 * 3 linear outputs
};

/** Applies `lut` in place to the image's RGB (alpha untouched). */
void applyLut(const Lut3D& lut, Image& img);

/** Applies `lut` to pixels [start, end) of an interleaved linear RGB buffer. */
void applyLutRange(const Lut3D& lut, float* rgb, size_t start, size_t end);

}  // namespace cfx
