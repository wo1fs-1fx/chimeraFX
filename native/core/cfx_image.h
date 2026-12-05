// ChimeraFX native — the working image (LS.Image): linear-light RGB floats, interleaved,
// plus an optional straight (non-premultiplied) alpha plane.
#pragma once

#include <vector>

namespace cfx {

struct Image {
  int width = 0, height = 0;
  std::vector<float> rgb;    // width * height * 3, linear, sRGB/Rec.709 primaries
  std::vector<float> alpha;  // width * height, straight; empty = no alpha plane

  bool hasAlpha() const { return !alpha.empty(); }
  size_t pixels() const { return size_t(width) * size_t(height); }
  void allocate(int w, int h, bool withAlpha) {
    width = w;
    height = h;
    rgb.assign(pixels() * 3, 0.f);
    if (withAlpha) alpha.assign(pixels(), 1.f); else alpha.clear();
  }
};

}  // namespace cfx
