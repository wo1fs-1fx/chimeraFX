// ChimeraFX native — Gaussian blurs and image pyramids (LS.blur, engine/src/core/30-blur.js).
//
// Buffers are interleaved floats, w x h x ch. Every function reproduces its JS counterpart
// operation by operation (float buffers, double arithmetic, the same loop and rounding
// order); the passes run on the shared thread pool where the result can't depend on it.
#pragma once

#include <vector>

#include "cfx_image.h"

namespace cfx {
namespace blur {

/** A float buffer of width x height x ch: one pyramid level, or a blur at its working level. */
struct Level {
  std::vector<float> data;
  int width = 0, height = 0;
  int scale = 1;  // full-resolution pixels per pixel of this level (powers of two)
};

/** Box widths (odd) whose n-fold convolution approximates a Gaussian of sigma. */
std::vector<int> boxesForGauss(double sigma, int n);

/** In-place Gaussian blur at the buffer's own resolution (direct kernel below 2.5 px, 3 boxes above). */
void gaussianInPlace(float* buf, int w, int h, int ch, double sigma);

/** Separable per-axis Gaussian (3 boxes per axis; sigmaX may differ from sigmaY; either may be 0). */
void gaussianXYInPlace(float* buf, int w, int h, int ch, double sigmaX, double sigmaY);

/** 2x2 box downsample (odd edges are clamped). */
Level downsample2(const float* src, int w, int h, int ch);

/** Bilinear upsample of a small buffer to W x H (pixel-center aligned); a copy when the size matches. */
std::vector<float> upsample(const float* src, int w, int h, int ch, int W, int H);

/**
 * Gaussian blur of any size: for sigma > 8 px the buffer is halved until sigma <= 8 at that
 * level, blurred there and upsampled back. Returns a new buffer at the original resolution.
 */
std::vector<float> blur(const float* src, int w, int h, int ch, double sigma);

/** blur(..., { returnSmall: true }): the blurred buffer at its working level. */
Level blurSmall(const float* src, int w, int h, int ch, double sigma);

/** Blur of an image's RGB, alpha-weighted when it has alpha (transparent pixels don't contribute). */
Image blurImage(const Image& img, double sigma);

/** Single-channel blur(): a new blurred plane. */
std::vector<float> blurPlane(const float* plane, int w, int h, double sigma);

/**
 * Gaussian pyramid: level 0 is a copy of src, each next level a blurred 2x downsample (while
 * the level is larger than 2 x 2).
 */
std::vector<Level> pyramid(const float* src, int w, int h, int ch, int levels);

}  // namespace blur
}  // namespace cfx
