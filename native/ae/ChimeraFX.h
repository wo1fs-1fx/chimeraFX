// ChimeraFX for After Effects — shared definitions of the effect.
#pragma once

#define CFX_NAME "ChimeraFX"
#define CFX_MATCH_NAME "ChimeraFX Look"
#define CFX_CATEGORY "ChimeraFX"
#define CFX_BUNDLE_ID "com.chimerafx.aftereffects"

// The effect's version for After Effects: the PiPL's AE_Effect_Version (pipl_flags.cpp) and
// GlobalSetup's my_version, which must be the same. After Effects keeps it with the effect in saved
// projects, so it stays 0.1.0 while the effect's parameters and saved data don't change.
// ChimeraFX's own version, which About and Info.plist show, is package.json's (CFX_VERSION_STRING,
// passed by native/ae/CMakeLists.txt).
#define CFX_MAJOR_VERSION 0
#define CFX_MINOR_VERSION 1
#define CFX_BUG_VERSION 0
#define CFX_STAGE_VERSION PF_Stage_DEVELOP
#define CFX_BUILD_VERSION 1

// Parameters, in Effect Controls order (0 is the input layer).
enum {
  CFX_INPUT = 0,
  CFX_LOAD,      // button: Load Look… (its label shows the loaded look)
  CFX_STRENGTH,  // 0..100 %, multiplies the look's own strength
  CFX_SPACE,     // popup: how the pixels are encoded (display sRGB or linear light)
  CFX_LOOK,      // arbitrary data: the look file's text (hidden; saved with the project)
  CFX_NUM_PARAMS
};

// Stable parameter ids (never change: projects store them).
enum {
  CFX_ID_LOAD = 1,
  CFX_ID_STRENGTH,
  CFX_ID_SPACE,
  CFX_ID_LOOK,
};

enum { CFX_SPACE_DISPLAY = 1, CFX_SPACE_LINEAR = 2 };

// Checkout ids for the input layer (SmartFX).
enum { CFX_CHECKOUT_PROBE = 1, CFX_CHECKOUT_INPUT = 2 };

// The effect's flags (SDK enums; the PiPL gets the same numbers from pipl_flags.cpp, because
// After Effects refuses a PiPL whose flags differ from what GLOBAL_SETUP reports).
#define CFX_OUT_FLAGS (PF_OutFlag_DEEP_COLOR_AWARE | PF_OutFlag_SEND_UPDATE_PARAMS_UI)
#define CFX_OUT_FLAGS2 \
  (PF_OutFlag2_FLOAT_COLOR_AWARE | PF_OutFlag2_SUPPORTS_SMART_RENDER | PF_OutFlag2_SUPPORTS_THREADED_RENDERING)
