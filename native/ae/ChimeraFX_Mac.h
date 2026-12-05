// ChimeraFX for After Effects — the macOS pieces (file dialog, bundle resources, logging).
#pragma once

#include <string>

namespace cfxae {

/** Asks for a look file (.cfxlook, .gfxrlook or .json); false when cancelled. Main thread only. */
bool chooseLookFile(std::string& path);

/** Full path of a file in this plugin's Contents/Resources folder ("" if missing). */
std::string resourcePath(const char* name, const char* ext);

/** Appends a timestamped line to ~/Library/Logs/ChimeraFX/AfterEffects.log. Thread-safe. */
void logLine(const std::string& line);

}  // namespace cfxae
