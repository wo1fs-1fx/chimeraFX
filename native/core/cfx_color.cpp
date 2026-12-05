// ChimeraFX native — color tables (engine/src/core/10-color.js, 85-blend.js).
#include "cfx_color.h"

#include <cctype>
#include <vector>

namespace cfx {
namespace color {

const float* decodeTable8() {
  static const std::vector<float> T = [] {
    std::vector<float> t(256);
    for (int i = 0; i < 256; i++) t[i] = float(srgbToLinear(i / 255.0));
    return t;
  }();
  return T.data();
}

const float* decodeTable16() {
  static const std::vector<float> T = [] {
    std::vector<float> t(32769);
    for (int i = 0; i <= 32768; i++) t[i] = float(srgbToLinear(i / 32768.0));
    return t;
  }();
  return T.data();
}

const float* decodeTableU16() {
  static const std::vector<float> T = [] {
    std::vector<float> t(65536);
    for (int i = 0; i < 65536; i++) t[i] = float(srgbToLinear(i / 65535.0));
    return t;
  }();
  return T.data();
}

const float* encodeTable() {
  static const std::vector<float> T = [] {
    std::vector<float> t(ENC_N + 2);
    for (int i = 0; i <= ENC_N + 1; i++) {
      double s = double(i) / ENC_N;
      double x = s * s;
      t[i] = float(linearToSrgb(x < 1 ? x : 1));
    }
    return t;
  }();
  return T.data();
}

void hexToLinear(const std::string& hex, double out[3]) {
  std::string s;
  for (char c : hex) if (c != '#' && !std::isspace(static_cast<unsigned char>(c))) s += c;
  if (s.size() == 3) s = std::string{s[0], s[0], s[1], s[1], s[2], s[2]};
  bool ok = s.size() == 6;
  unsigned v = 0;
  for (size_t i = 0; ok && i < 6; i++) {
    char c = s[i];
    v <<= 4;
    if (c >= '0' && c <= '9') v |= unsigned(c - '0');
    else if (c >= 'a' && c <= 'f') v |= unsigned(c - 'a' + 10);
    else if (c >= 'A' && c <= 'F') v |= unsigned(c - 'A' + 10);
    else ok = false;
  }
  if (!ok) { out[0] = out[1] = out[2] = 1; return; }
  out[0] = srgbToLinear(((v >> 16) & 255) / 255.0);
  out[1] = srgbToLinear(((v >> 8) & 255) / 255.0);
  out[2] = srgbToLinear((v & 255) / 255.0);
}

}  // namespace color
}  // namespace cfx
