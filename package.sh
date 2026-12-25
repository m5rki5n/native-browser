#!/bin/bash
# Builds the plugin and writes the zip that Decky installs.
set -euo pipefail
cd "$(dirname "$0")"
version=$(node -p "require('./package.json').version")
pnpm run build
stage=$(mktemp -d)
target="$stage/Native Browser"
mkdir "$target"
tar -c --exclude='*.map' --exclude='*.umd*' --exclude='host/node_modules/*.d.ts' --exclude='host/node_modules/@ghostery/*/dist/esm' --exclude='assets/screenshots' --exclude='__pycache__' \
    dist src host pages assets ./*.py runtime.sh seven.sh package.sh plugin.json package.json pnpm-lock.yaml rollup.config.js tsconfig.json README.md LICENSE LICENSE-master-browser | tar -x -C "$target"
output="$(cd "${1:-.}" && pwd)/Native-Browser-Decky-$version.zip"
[ ! -e "$output" ] || mv "$output" "$output.old"
(cd "$stage" && zip -qr "$output" "Native Browser")
echo "$output"
