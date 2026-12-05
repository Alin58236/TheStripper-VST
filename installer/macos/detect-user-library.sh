#!/bin/sh
# Prints the folder where The Stripper.amxd belongs inside Ableton's User Library.
#
# Usage: detect-user-library.sh [prefs-root]
#   prefs-root  Folder that holds the "Live <version>" preference folders.
#               Default: $HOME/Library/Preferences/Ableton
#
# Live records the User Library location in Library.cfg:
#   <ProjectName Value="User Library" /> and <ProjectPath Value="/some/folder" />
# The library is <ProjectPath>/<ProjectName>. The most recently modified Library.cfg wins
# (version folder names do not sort correctly as text). Without one, falls back to
# $HOME/Music/Ableton/User Library.
#
# Works with BSD (macOS) and GNU userlands: only POSIX sed/ls/tr/head are used.

PREFS_ROOT=${1:-"$HOME/Library/Preferences/Ableton"}
DEVICE_SUBDIR="Presets/Audio Effects/Max Audio Effect"

newest_cfg=$(ls -t "$PREFS_ROOT"/Live*/Library.cfg "$PREFS_ROOT"/Live*/Preferences/Library.cfg 2>/dev/null | head -n 1)

# Prints the Value attribute of the first <$1 Value="..."/> element, XML entities decoded.
read_value() {
  tr -d '\r' < "$newest_cfg" \
    | sed -n "s/.*<$1 Value=\"\\([^\"]*\\)\".*/\\1/p" \
    | head -n 1 \
    | sed -e 's/&quot;/"/g' -e "s/&apos;/'/g" -e 's/&lt;/</g' -e 's/&gt;/>/g' -e 's/&amp;/\&/g'
}

library=""
if [ -n "$newest_cfg" ] && [ -f "$newest_cfg" ]; then
  project_path=$(read_value ProjectPath)
  project_name=$(read_value ProjectName)
  # Drop trailing slashes so the join below never doubles them.
  project_path=$(printf '%s' "$project_path" | sed 's:/*$::')
  if [ -n "$project_path" ] && [ -n "$project_name" ]; then
    library="$project_path/$project_name"
  fi
fi

if [ -z "$library" ]; then
  library="$HOME/Music/Ableton/User Library"
fi

printf '%s\n' "$library/$DEVICE_SUBDIR"
