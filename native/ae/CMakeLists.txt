# ChimeraFX for After Effects: native/build/ae/ChimeraFX.plugin
#
# Needs the After Effects SDK (found by FindAESDK.cmake). Built with the Command Line Tools:
# clang for the code, Rez for the plug-in property list (PiPL), codesign (ad hoc) for the bundle.
# The plug-in says ChimeraFX's version, from package.json, in Info.plist and in its About box
# (CFX_VERSION_STRING below); a new version there configures again, which writes Info.plist and
# compiles About again, and the plug-in is linked again (LINK_DEPENDS below). The effect's own
# version for After Effects (the PiPL's) is in ChimeraFX.h.
file(READ "${CFX_REPO}/package.json" CFX_PACKAGE_JSON)
string(JSON CFX_AE_VERSION GET "${CFX_PACKAGE_JSON}" version)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${CFX_REPO}/package.json")
set(CFX_AE_INCLUDES "${CFX_AE_SDK_HEADERS}" "${CFX_AE_SDK_SP}" "${CFX_AE_SDK_UTIL}" "${CMAKE_CURRENT_SOURCE_DIR}")

# 1. The PiPL's flag and version numbers, computed from the SDK's enums.
add_executable(cfx_pipl_flags pipl_flags.cpp)
target_include_directories(cfx_pipl_flags PRIVATE ${CFX_AE_INCLUDES})
set(CFX_PIPL_FLAGS_H "${CMAKE_CURRENT_BINARY_DIR}/ChimeraFX_PiPLFlags.h")
add_custom_command(OUTPUT "${CFX_PIPL_FLAGS_H}"
  COMMAND cfx_pipl_flags > "${CFX_PIPL_FLAGS_H}"
  DEPENDS cfx_pipl_flags
  COMMENT "Computing the PiPL flags")

# 2. The PiPL resource.
set(CFX_RSRC "${CMAKE_CURRENT_BINARY_DIR}/ChimeraFX.rsrc")
add_custom_command(OUTPUT "${CFX_RSRC}"
  COMMAND Rez -o "${CFX_RSRC}" -useDF -script Roman -d __MACH__
          -i "${CFX_AE_SDK_HEADERS}" -i "${CFX_AE_SDK_SP}" -i "${CFX_AE_SDK_RESOURCES}"
          -i "${CMAKE_CURRENT_BINARY_DIR}" -i "${CMAKE_CURRENT_SOURCE_DIR}"
          "${CMAKE_CURRENT_SOURCE_DIR}/ChimeraFX_PiPL.r"
  DEPENDS ChimeraFX_PiPL.r "${CFX_PIPL_FLAGS_H}" ChimeraFX.h
  COMMENT "Compiling the PiPL with Rez")
add_custom_target(cfx_pipl DEPENDS "${CFX_RSRC}")

# 3. The plugin bundle.
configure_file(Info.plist.in "${CMAKE_CURRENT_BINARY_DIR}/Info.plist" @ONLY)
file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/PkgInfo" "eFKTFXTC")
add_library(ChimeraFX MODULE ChimeraFX.cpp ChimeraFX_Mac.mm)
target_compile_definitions(ChimeraFX PRIVATE CFX_VERSION_STRING="${CFX_AE_VERSION}")
set_target_properties(ChimeraFX PROPERTIES
  BUNDLE TRUE
  BUNDLE_EXTENSION plugin
  MACOSX_BUNDLE_INFO_PLIST "${CMAKE_CURRENT_BINARY_DIR}/Info.plist"
  CXX_VISIBILITY_PRESET hidden
  OBJCXX_VISIBILITY_PRESET hidden
  VISIBILITY_INLINES_HIDDEN ON)
target_include_directories(ChimeraFX PRIVATE ${CFX_AE_INCLUDES})
target_compile_options(ChimeraFX PRIVATE -Wno-deprecated-declarations -Wno-unused-variable -Wno-missing-field-initializers)
target_link_libraries(ChimeraFX PRIVATE cfxcore "-framework Cocoa" "-framework UniformTypeIdentifiers")
add_dependencies(ChimeraFX cfx_pipl)

# The bundle is assembled and signed after each link, so the link depends on what goes into it:
# a new engine (npm run native:build writes dist/chimerafx-engine.js first), bridge.js, PiPL,
# Info.plist or license file relinks the plug-in, and the bundle gets it, signed again. (Without this, an
# engine-only change left the previous engine in ChimeraFX.plugin: "ninja: no work to do".)
set(CFX_ENGINE_JS "${CFX_REPO}/dist/chimerafx-engine.js")
set(CFX_BRIDGE_JS "${CMAKE_SOURCE_DIR}/core/bridge.js")
set(CFX_LICENSES "${CFX_REPO}/LICENSE" "${CFX_REPO}/THIRD_PARTY_NOTICES.md")
set_property(TARGET ChimeraFX APPEND PROPERTY LINK_DEPENDS
  "${CFX_ENGINE_JS}" "${CFX_BRIDGE_JS}" "${CFX_RSRC}" "${CMAKE_CURRENT_BINARY_DIR}/Info.plist" ${CFX_LICENSES})

set(CFX_BUNDLE_RES "$<TARGET_BUNDLE_CONTENT_DIR:ChimeraFX>/Resources")
add_custom_command(TARGET ChimeraFX POST_BUILD
  COMMAND ${CMAKE_COMMAND} -E make_directory "${CFX_BUNDLE_RES}"
  COMMAND ${CMAKE_COMMAND} -E copy "${CFX_RSRC}" "${CFX_BUNDLE_RES}/ChimeraFX.rsrc"
  COMMAND ${CMAKE_COMMAND} -E copy "${CFX_ENGINE_JS}" "${CFX_BUNDLE_RES}/chimerafx-engine.js"
  COMMAND ${CMAKE_COMMAND} -E copy "${CFX_BRIDGE_JS}" "${CFX_BUNDLE_RES}/bridge.js"
  COMMAND ${CMAKE_COMMAND} -E copy ${CFX_LICENSES} "${CFX_BUNDLE_RES}"
  COMMAND ${CMAKE_COMMAND} -E copy "${CMAKE_CURRENT_BINARY_DIR}/PkgInfo" "$<TARGET_BUNDLE_CONTENT_DIR:ChimeraFX>/PkgInfo"
  COMMAND codesign -f -s - "$<TARGET_BUNDLE_DIR:ChimeraFX>"
  COMMENT "Assembling and signing ChimeraFX.plugin (ad hoc)")
