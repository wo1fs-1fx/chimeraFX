#!/bin/sh
# Installs the built ChimeraFX.plugin for After Effects (npm run native:install).
#
# After Effects loads third-party effects from /Library/Application Support/Adobe/Common/
# Plug-ins/7.0/MediaCore, which only an administrator can write to. A one-time step (run by
# you, with sudo) creates a ChimeraFX folder there that your account owns; every later build
# installs into it without sudo.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/../build/ae/ChimeraFX.plugin"
DEST="/Library/Application Support/Adobe/Common/Plug-ins/7.0/MediaCore/ChimeraFX"

if [ ! -d "$SRC" ]; then
  echo "ChimeraFX.plugin isn't built yet: run npm run native:build (it needs the After Effects SDK)." >&2
  exit 1
fi
if [ ! -d "$DEST" ] || [ ! -w "$DEST" ]; then
  echo "One-time setup: After Effects' plug-in folder needs a ChimeraFX folder that you own."
  echo "Run this in Terminal (it asks for your password), then run npm run native:install again:"
  echo
  echo "  sudo mkdir -p \"$DEST\" && sudo chown \"$(id -un)\" \"$DEST\""
  echo
  exit 2
fi
rm -rf "$DEST/ChimeraFX.plugin"
cp -R "$SRC" "$DEST/"
echo "Installed $DEST/ChimeraFX.plugin"
echo "Restart After Effects to load this build: Effect > ChimeraFX > ChimeraFX."
