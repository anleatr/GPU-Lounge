#!/bin/bash
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
node_bin=${NODE_BINARY:-$(command -v node || true)}
[[ -x "$node_bin" ]] || { echo "需要 macOS 版 Node.js 22.12+，或设置 NODE_BINARY。" >&2; exit 1; }
node_bin=$("$node_bin" -p 'process.execPath')
"$node_bin" -e "const [major,minor]=process.versions.node.split('.').map(Number); if(process.platform!=='darwin'||process.arch!=='arm64'||major<22||(major===22&&minor<12)) process.exit(1)"
node_license=${NODE_LICENSE:-$(dirname "$(dirname "$node_bin")")/LICENSE}
[[ -f "$node_license" ]] || { echo "请将 NODE_LICENSE 设为该 Node 发行版的 LICENSE 文件。" >&2; exit 1; }
"$node_bin" -e "require('playwright'); require('playwright-core')"
version=$("$node_bin" -p "require('./package.json').version")
output=${1:-"$root/desktop/out/mac-arm64"}
mkdir -p "$output"
stage=$(mktemp -d "$output/.build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
app="$stage/GPU-Lounge.app"
resources="$app/Contents/Resources"
payload="$resources/app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Helpers" "$payload/desktop/macos" "$payload/node_modules"

xcrun swiftc -O -target arm64-apple-macos14.0 -module-cache-path "${TMPDIR:-/tmp}/gpu-lounge-swift-modules-$(id -u)" \
    desktop/macos/main.swift desktop/macos/Keychain.swift desktop/macos/ServiceExit.swift \
    desktop/macos/TaskStatusDot.swift -o "$app/Contents/MacOS/GPU-Lounge"
cp "$node_bin" "$app/Contents/Helpers/node"
cp "$node_license" "$resources/Node-LICENSE.txt"
cp -R public src package.json LICENSE "$payload/"
cp desktop/data-directory.mjs desktop/task-indicator.mjs "$payload/desktop/"
cp desktop/macos/service.mjs "$payload/desktop/macos/"
cp -R node_modules/playwright node_modules/playwright-core "$payload/node_modules/"
find "$payload" -type f -exec chmod 644 {} +
find "$payload" -name '*.sh' -exec chmod 755 {} +
find "$payload" -type d -exec chmod 755 {} +

iconset="$stage/AppIcon.iconset"
mkdir "$iconset"
for size in 16 32 128 256 512; do
    sips -z "$size" "$size" desktop/icon.png --out "$iconset/icon_${size}x${size}.png" >/dev/null
    twice=$((size * 2))
    sips -z "$twice" "$twice" desktop/icon.png --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
/usr/bin/python3 - "$iconset" "$resources/AppIcon.icns" <<'ICON'
import pathlib, struct, sys
source, target = map(pathlib.Path, sys.argv[1:])
sizes = {"icp4":"16x16", "icp5":"32x32", "ic07":"128x128", "ic08":"256x256", "ic09":"512x512",
         "ic10":"512x512@2x", "ic11":"16x16@2x", "ic12":"32x32@2x", "ic13":"128x128@2x", "ic14":"256x256@2x"}
def chunk(kind, data):
    return kind.encode("ascii") + struct.pack(">I", len(data) + 8) + data
target.write_bytes(chunk("icns", b"".join(chunk(kind, (source / ("icon_" + size + ".png")).read_bytes())
                                          for kind, size in sizes.items())))
ICON

/usr/bin/python3 - "$app/Contents/Info.plist" "$version" <<'PY'
import plistlib, sys
with open(sys.argv[1], "wb") as out:
    plistlib.dump({
        "CFBundleName": "GPU Lounge", "CFBundleDisplayName": "GPU 候机室",
        "CFBundleIdentifier": "local.autodl.gpuwatch", "CFBundleVersion": sys.argv[2],
        "CFBundleShortVersionString": sys.argv[2], "CFBundleExecutable": "GPU-Lounge",
        "CFBundlePackageType": "APPL", "CFBundleIconFile": "AppIcon.icns",
        "CFBundleDevelopmentRegion": "zh_CN", "CFBundleLocalizations": ["zh_CN"],
        "LSMinimumSystemVersion": "14.0", "LSMultipleInstancesProhibited": True,
        "NSHighResolutionCapable": True, "NSPrincipalClass": "NSApplication",
        "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True}
    }, out)
PY
chmod 755 "$app/Contents/Helpers/node"
codesign --force --sign - --identifier local.autodl.gpuwatch.node "$app/Contents/Helpers/node"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
archive="GPU-Lounge-$version-macOS-arm64.zip"
ditto -c -k --keepParent --norsrc "$app" "$stage/$archive"
if [[ -e "$output/GPU-Lounge.app" ]]; then mv "$output/GPU-Lounge.app" "$stage/previous.app"; fi
if ! mv "$app" "$output/"; then
    [[ ! -e "$stage/previous.app" ]] || mv "$stage/previous.app" "$output/GPU-Lounge.app"
    exit 1
fi
mv -f "$stage/$archive" "$output/"
echo "$output/GPU-Lounge.app"
echo "$output/$archive"
