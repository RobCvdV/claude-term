#!/bin/bash
# Builds the Steam Frame (Linux arm64) version into dist/. Runs on Linux: arm64, or x64 with
# g++-aarch64-linux-gnu. On an Apple silicon Mac, in Docker:
#   docker run --rm -v "$PWD":/src:ro -v "$PWD/dist":/out node:24-bookworm bash -c \
#     'git clone /src /build && cd /build && scripts/build-frame.sh && cp dist/*.tar.gz /out/'
set -euo pipefail
cd "$(dirname "$0")/.."
name=claude-term title=claude-term
[ "$(uname -s)" = Linux ] || { sed -n '2,6p' "$0"; exit 1; }

[ -d node_modules ] || npm ci
if [ "$(uname -m)" != aarch64 ]; then
  export CC=aarch64-linux-gnu-gcc CXX=aarch64-linux-gnu-g++
fi
# node-pty is a plain Node-API addon: Node's own headers do for Electron too
(cd node_modules/node-pty && ../.bin/node-gyp rebuild --arch=arm64 ${NODE_GYP_NODEDIR:+--nodedir="$NODE_GYP_NODEDIR"})

npx electron-vite build
npx electron-builder --linux dir --arm64 --publish never
out=dist/$name-frame
rm -rf "$out"
mv dist/linux-arm64-unpacked "$out"
cp build/icon.png "$out/icon.png"
sed -e "s/@NAME@/$name/; s/@TITLE@/$title/" build/install-linux.sh > "$out/install.sh"
chmod +x "$out/install.sh"
version=$(node -p "require('./package.json').version")
tar -czf "dist/$name-$version-steam-frame.tar.gz" -C dist "$name-frame"
echo "dist/$name-$version-steam-frame.tar.gz"
