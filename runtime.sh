#!/usr/bin/env bash
# Print the path of a working runtime for the helper, downloading Electron once if there is none.
set -euo pipefail
target="$1"
version=45.7.0
healthy() { [[ -x "$1/electron" && -s "$1/version" && "$(<"$1/version")" == "$version" && -s "$1/libffmpeg.so" && -s "$1/icudtl.dat" ]]; }
for folder in "$target/electron-$version" "$HOME/Applications/DeckBrowser/electron-$version" "$HOME/Applications/DeckBrowser/electron"; do
  if healthy "$folder"; then printf '%s\n' "$folder/electron"; exit 0; fi
done
# Checksums are from Electron's published SHASUMS256.txt for this version.
case "$(uname -m)" in
  aarch64|arm64) arch=arm64; sum=34f0aa414768e9703a00dc64fcd9e318ed4a65fa182e4ccac5e6b2e86c1121a8 ;;
  x86_64) arch=x64; sum=12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d ;;
  *) printf 'Unsupported processor: %s\n' "$(uname -m)" >&2; exit 1 ;;
esac
mkdir -p "$target"
stage="$(mktemp -d "$target/.runtime.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' --max-time 900 --output "$stage/electron.zip" \
  "https://github.com/electron/electron/releases/download/v$version/electron-v$version-linux-$arch.zip"
if ! printf '%s  %s\n' "$sum" "$stage/electron.zip" | sha256sum --check --status; then
  printf '%s\n' 'The runtime download failed its checksum.' >&2; exit 1
fi
unzip -q "$stage/electron.zip" -d "$stage/runtime"
healthy "$stage/runtime"
rm -rf -- "$target/electron-$version"
mv -T -- "$stage/runtime" "$target/electron-$version"
printf '%s\n' "$target/electron-$version/electron"
