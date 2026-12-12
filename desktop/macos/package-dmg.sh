#!/bin/bash
# Package an existing signed bundle without rebuilding or signing it again.
set -euo pipefail

app=${1:?Usage: package-dmg.sh path/to/GPU-Lounge.app [output-directory]}
output=${2:-$(dirname "$app")}
scripts=$(cd "$(dirname "$0")" && pwd)
codesign --verify --deep --strict "$app"
version=$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")
[[ "$version" =~ ^[0-9][a-zA-Z0-9.+-]*$ ]] || { echo "应用版本号无效" >&2; exit 1; }
filename="GPU-Lounge-$version-macOS-arm64.dmg"
mkdir -p "$output"
stage=$(mktemp -d "$output/.dmg.XXXXXX")
trap 'rm -rf "$stage"' EXIT
volume="$stage/volume"
mkdir "$volume"
ditto --norsrc --noextattr --noacl "$app" "$volume/GPU-Lounge.app"
codesign --verify --deep --strict "$volume/GPU-Lounge.app"
ln -s /Applications "$volume/Applications"
/usr/bin/python3 "$scripts/finder-layout.py" "$volume/.DS_Store"

# Build the HFS+ volume offline, without mounting it or scripting Finder.
hdiutil makehybrid -quiet -hfs -hfs-volume-name "GPU Lounge" -hfs-openfolder "$volume" \
    -o "$stage/volume.dmg" "$volume"
/usr/bin/python3 "$scripts/clean-dmg-metadata.py" "$stage/volume.dmg" "$volume/GPU-Lounge.app"
hdiutil convert -quiet "$stage/volume.dmg" -format UDZO -imagekey zlib-level=9 -o "$stage/$filename"
hdiutil verify -quiet "$stage/$filename"
mv -f "$stage/$filename" "$output/$filename"
echo "$output/$filename"
