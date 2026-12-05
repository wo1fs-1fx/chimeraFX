// ChimeraFX native — compositing passes like Photoshop layers (LS.blend,
// engine/src/core/85-blend.js): bottom to top in display space, SDR accumulators as
// 16-bit codes (value / 65535) clamped to [0, 1], HDR accumulators as floats.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "cfx_image.h"

namespace cfx {

enum class BlendMode { Normal, Multiply, Screen, Overlay, SoftLight, Luminosity, Color };

/** The mode for a look file's blend name; unknown names are Normal (like the engine). */
BlendMode blendModeFrom(const std::string& name);

struct DisplayBuffer {
  bool hdr = false;
  std::vector<uint16_t> u16;  // SDR: round(enc * 65535)
  std::vector<float> f32;     // HDR: display values, may exceed 1
  std::vector<float> alpha;   // composite alpha (empty when the image has none)
};

/** B.encodeImage: the image's RGB as display values (and its alpha plane, copied). */
void encodeDisplay(const Image& img, bool hdr, DisplayBuffer& out);

/** B.decodeImage: display buffer -> linear image (alpha from the buffer, or none). */
void decodeDisplay(const DisplayBuffer& acc, int w, int h, Image& out);

/** B.layer: composites `top` (a linear image) over the accumulator with mode and opacity. */
void layerOver(DisplayBuffer& acc, const Image& top, BlendMode mode, double opacity);

}  // namespace cfx
