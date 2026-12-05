// ChimeraFX for After Effects — the macOS pieces (file dialog, bundle resources, logging).
#import <Cocoa/Cocoa.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

#include <cstdio>
#include <ctime>
#include <mutex>
#include <sys/stat.h>

#include "ChimeraFX.h"
#include "ChimeraFX_Mac.h"

namespace cfxae {

bool chooseLookFile(std::string& path) {
  @autoreleasepool {
    NSOpenPanel* panel = [NSOpenPanel openPanel];
    panel.title = @"Load a ChimeraFX look";
    panel.message = @"Choose a look exported from ChimeraFX Studio (Look › Export look…).";
    panel.prompt = @"Load Look";
    panel.allowsMultipleSelection = NO;
    panel.canChooseDirectories = NO;
    NSMutableArray<UTType*>* types = [NSMutableArray array];
    // .gfxrlook: look files saved before the rename, still read (LEGACY_FILE_EXTS in the engine).
    for (NSString* ext in @[ @"cfxlook", @"gfxrlook" ]) {
      UTType* t = [UTType typeWithFilenameExtension:ext];
      if (t) [types addObject:t];
    }
    [types addObject:UTTypeJSON];
    panel.allowedContentTypes = types;
    if ([panel runModal] != NSModalResponseOK || !panel.URL) return false;
    path = panel.URL.fileSystemRepresentation;
    return true;
  }
}

std::string resourcePath(const char* name, const char* ext) {
  @autoreleasepool {
    NSBundle* bundle = [NSBundle bundleWithIdentifier:@CFX_BUNDLE_ID];
    NSString* p = [bundle pathForResource:[NSString stringWithUTF8String:name] ofType:[NSString stringWithUTF8String:ext]];
    return p ? std::string(p.fileSystemRepresentation) : std::string();
  }
}

void logLine(const std::string& line) {
  static std::mutex m;
  std::lock_guard<std::mutex> lk(m);
  @autoreleasepool {
    NSString* dir = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Logs/ChimeraFX"];
    [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    std::string file = std::string(dir.fileSystemRepresentation) + "/AfterEffects.log";
    struct stat st;
    // Keep it small: start over past 2 MB.
    const char* mode = (stat(file.c_str(), &st) == 0 && st.st_size > (2 << 20)) ? "w" : "a";
    if (FILE* f = std::fopen(file.c_str(), mode)) {
      char stamp[32];
      std::time_t now = std::time(nullptr);
      std::strftime(stamp, sizeof stamp, "%Y-%m-%d %H:%M:%S", std::localtime(&now));
      std::fprintf(f, "%s  %s\n", stamp, line.c_str());
      std::fclose(f);
    }
  }
}

}  // namespace cfxae
