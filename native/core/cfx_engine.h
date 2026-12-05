// ChimeraFX native — the JavaScript engine, hosted in macOS JavaScriptCore.
//
// Loads dist/chimerafx-engine.js and core/bridge.js into one JavaScriptCore context. The
// engine reads and compiles looks and bakes the color LUTs (once per look), and runs the
// spatial tools that have no native port yet. Calls are serialized by a mutex; rendering
// itself happens natively and in parallel.
#pragma once

#include <memory>
#include <mutex>
#include <string>

#include "cfx_image.h"

namespace cfx {

struct Lut3D;

struct CompileOptions {
  int width = 0, height = 0;              // the frame being rendered
  int sourceWidth = 0, sourceHeight = 0;  // full-resolution size (0 = the frame's)
  bool hdr = false;                       // 32-bit: values above 1 survive compositing
  int lutSize = 0;                        // 0 = the engine's final quality (65)
};

class Engine {
 public:
  /** Loads the engine bundle and the bridge from files; nullptr (and `error`) on failure. */
  static std::shared_ptr<Engine> load(const std::string& engineJsPath, const std::string& bridgeJsPath,
                                      std::string& error);
  /** Same from source text. */
  static std::shared_ptr<Engine> fromSource(const std::string& engineJs, const std::string& bridgeJs,
                                            std::string& error);
  ~Engine();
  Engine(const Engine&) = delete;
  Engine& operator=(const Engine&) = delete;

  /** The engine's version (LS.VERSION). */
  std::string version();
  /** Look summary as JSON: { ok, name, describe: { passes, tools, text, ... }, warnings, error }. */
  std::string inspect(const std::string& lookText);
  /** Compiles a look for one frame size into a plan (JSON text, see bridge.js). */
  bool compile(const std::string& lookText, const CompileOptions& opts, std::string& planJson, std::string& error);
  /** Copies baked LUT `id` of program `handle`. */
  bool lut(int handle, int id, Lut3D& out, std::string& error);
  /** Runs spatial step `ref` of program `handle` on `img` in place. */
  bool runSpatial(int handle, int ref, Image& img, std::string& error);
  /** Forgets program `handle`. */
  void release(int handle);

 private:
  Engine();
  struct Impl;
  std::unique_ptr<Impl> impl_;
  std::mutex mu_;
};

/** Reads a whole file; false when it can't be read. */
bool readFile(const std::string& path, std::string& out);

}  // namespace cfx
