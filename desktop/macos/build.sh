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
# Keep the only loose app inside the temporary directory so Finder sees only the installed copy.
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
cp desktop/data-directory.mjs desktop/task-indicator.mjs desktop/updates.mjs "$payload/desktop/"
cp desktop/macos/service.mjs "$payload/desktop/macos/"
cp -R node_modules/playwright node_modules/playwright-core "$payload/node_modules/"
find "$payload" -type f -exec chmod 644 {} +
find "$payload" -name '*.sh' -exec chmod 755 {} +
find "$payload" -type d -exec chmod 755 {} +

iconset="$stage/AppIcon.iconset"
mkdir "$iconset"
for size in 16 32 128 256 512; do
    base="$iconset/icon_${size}x${size}"
    if (( size <= 32 )); then
        # Finder decodes small 1x icons reliably with native RGB and mask records.
        sips -z "$size" "$size" -s format tiff desktop/icon.png --out "$base.tiff" >/dev/null
        tiff2icns -noLarge "$base.tiff" "$base.icns"
    else
        sips -z "$size" "$size" desktop/icon.png --out "$base.png" >/dev/null
    fi
    twice=$((size * 2))
    sips -z "$twice" "$twice" desktop/icon.png --out "$base@2x.png" >/dev/null
done
/usr/bin/python3 - "$iconset" "$resources/AppIcon.icns" <<'ICON'
import pathlib, struct, sys
source, target = map(pathlib.Path, sys.argv[1:])
sizes = {"ic07":"128x128", "ic08":"256x256", "ic09":"512x512",
         "ic10":"512x512@2x", "ic11":"16x16@2x", "ic12":"32x32@2x", "ic13":"128x128@2x", "ic14":"256x256@2x"}
def chunk(kind, data):
    return kind.encode("ascii") + struct.pack(">I", len(data) + 8) + data

def small_records(size):
    data = (source / f"icon_{size}x{size}.icns").read_bytes()
    # The standalone file's table of contents only covers its own records.
    offset = 8
    if data[8:12] == b"TOC ":
        offset += struct.unpack_from(">I", data, 12)[0]
    if data[:4] != b"icns" or offset >= len(data):
        raise ValueError(f"Invalid {size}px icon from tiff2icns")
    return data[offset:]

records = [small_records(16), small_records(32)]
for kind, size in sizes.items():
    records.append(chunk(kind, (source / f"icon_{size}.png").read_bytes()))
target.write_bytes(chunk("icns", b"".join(records)))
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
dmg=$(bash desktop/macos/package-dmg.sh "$app" "$stage")
mv -f "$stage/$archive" "$output/"
mv -f "$dmg" "$output/"
echo "$output/$archive"
echo "$output/${dmg##*/}"
