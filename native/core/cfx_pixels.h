// ChimeraFX native — host pixels in and out (LS.image.fromInterleaved / toInterleaved /
// flatten, engine/src/core/20-image.js), for RGBA (Photoshop, tests) and premultiplied ARGB
// (After Effects) buffers of 8, 16 or 32 bits per channel.
#pragma once

#include <cstddef>

#include "cfx_image.h"

namespace cfx {

struct PixelFormat {
  int depth = 8;               // 8, 16 or 32 (float)
  bool argb = false;           // memory order: false = R G B A, true = A R G B (After Effects)
  bool premultiplied = false;  // colors premultiplied by alpha (After Effects)
  bool linear = false;         // values are linear light (Photoshop 32-bit, linearized AE 32 bpc)
  double maxValue = 255;       // full scale: 255, 32768 (16-bit) or 1 (float)
};

struct PixelBuffer {
  void* data = nullptr;
  int width = 0, height = 0;
  ptrdiff_t rowBytes = 0;
  PixelFormat fmt;
};

/**
 * Read-only view of the source pixels. Renders read the original again (passes that start
 * from the original, the flatten step, the final strength blend) straight from here, decoded
 * exactly like the first time, instead of keeping a float copy.
 */
class OriginalPixels {
 public:
  explicit OriginalPixels(const PixelBuffer& b) : b_(b) {}
  const PixelBuffer& buffer() const { return b_; }
  const PixelFormat& fmt() const { return b_.fmt; }
  int width() const { return b_.width; }
  int height() const { return b_.height; }

  /** Row y as straight (unpremultiplied) R, G, B, A values in the buffer's own scale. */
  void rowStraight(int y, double* rgba) const;
  /** One straight color value -> linear, exactly as fromInterleaved decodes it. */
  double linearOf(double raw) const;
  /** One alpha value -> 0..1. */
  double alphaOf(double raw) const;

 private:
  PixelBuffer b_;
};

/** Decodes the source into `out` (linear RGB + straight alpha), resizing it to fit. */
void decodePixels(const OriginalPixels& src, Image& out);

/**
 * LS.image.flatten with the interleaved source as the original: blends `img` toward it by
 * `s`, in display space clipped to [0, 1] (linear = false) or in linear light (linear = true).
 */
void flattenToward(Image& img, const OriginalPixels& orig, double s, bool linear);

struct EncodeOptions {
  /** Strength blend with the original pixels, like layer opacity (needs `original`). */
  double strength = 1;
  /** 8-bit output gets deterministic TPDF dither (as the Studio and Photoshop exports). */
  bool dither = true;
  /** Display-encoded float output keeps values above white (After Effects 32 bpc). */
  bool keepOverRange = false;
};

/**
 * Encodes `img` into `dst` (same size; any format), blending with `original` by
 * opts.strength in display space (linear for linear float buffers), as
 * LS.image.toInterleaved does. Premultiplies when dst is premultiplied.
 */
void encodePixels(const Image& img, const OriginalPixels* original, const EncodeOptions& opts, PixelBuffer& dst);

}  // namespace cfx
