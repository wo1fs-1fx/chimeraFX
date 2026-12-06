# ChimeraFX native: the render core, the cfx-render command-line tool and the After Effects
# effect. Builds with Apple's Command Line Tools (no Xcode) and CMake (Ninja optional), after
# the engine bundle, which the After Effects effect carries (dist/chimerafx-engine.js):
#
#   node scripts/build.mjs --engine && cmake -S native -B native/build && cmake --build native/build
#
# npm run native:build runs these three.
#
# The After Effects effect is built only when the After Effects SDK is found
# (-DAE_SDK_ROOT=..., default ~/Developer/AfterEffectsSDK). See native/README.md.
cmake_minimum_required(VERSION 3.20)
project(ChimeraFXNative LANGUAGES C CXX OBJCXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_OBJCXX_STANDARD 17)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()
# After Effects 2026 runs only as arm64.
set(CMAKE_OSX_ARCHITECTURES arm64)
set(CMAKE_OSX_DEPLOYMENT_TARGET 13.0)

get_filename_component(CFX_REPO "${CMAKE_CURRENT_SOURCE_DIR}/.." ABSOLUTE)

# The JavaScript engine never fuses multiply-adds; neither may we, or results drift from the
# reference by an ulp here and there (tests compare bit for bit where they can).
add_compile_options(-ffp-contract=off -Wall -Wextra -Wno-unused-parameter)

add_library(cfxcore STATIC
  core/cfx_json.cpp
  core/cfx_color.cpp
  core/cfx_parallel.cpp
  core/cfx_pixels.cpp
  core/cfx_lut.cpp
  core/cfx_blend.cpp
  core/cfx_blur.cpp
  core/cfx_tools.cpp
  core/cfx_tool_grain.cpp
  core/cfx_tool_vignette.cpp
  core/cfx_tool_optics.cpp
  core/cfx_tool_halation.cpp
  core/cfx_tool_finishing.cpp
  core/cfx_tool_lens.cpp
  core/cfx_plan.cpp
  core/cfx_engine_jsc.cpp
)
target_include_directories(cfxcore PUBLIC core)
target_link_libraries(cfxcore PUBLIC "-framework JavaScriptCore")
# Hidden symbols: inside a plugin bundle the core must not clash with other plugins' code.
set_target_properties(cfxcore PROPERTIES POSITION_INDEPENDENT_CODE ON CXX_VISIBILITY_PRESET hidden
  VISIBILITY_INLINES_HIDDEN ON)

# cfx-render: renders a look on a raw frame (tests, benchmarks).
add_executable(cfx-render cli/cfx_render.cpp)
target_link_libraries(cfx-render PRIVATE cfxcore)
# It finds chimerafx-engine.js and bridge.js from where it is (cli/cfx_render.cpp): no path of
# this machine goes into the binary, so the Blender add-on's copy can be published.
# JavaScriptCore only compiles to machine code (JIT) in a process that has the allow-jit
# entitlement; without it the engine runs about 10x slower. After Effects has it.
add_custom_command(TARGET cfx-render POST_BUILD
  COMMAND codesign -f -s - -o runtime
          --entitlements "${CMAKE_CURRENT_SOURCE_DIR}/cli/jit.entitlements" "$<TARGET_FILE:cfx-render>"
  COMMENT "Signing cfx-render (ad hoc, allow-jit)")

# The After Effects effect.
set(AE_SDK_ROOT "$ENV{HOME}/Developer/AfterEffectsSDK" CACHE PATH "After Effects SDK folder")
include(ae/FindAESDK.cmake)
if(CFX_AE_SDK_HEADERS)
  add_subdirectory(ae)
else()
  message(STATUS "After Effects SDK not found under ${AE_SDK_ROOT}: skipping the After Effects effect")
endif()
