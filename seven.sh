#!/usr/bin/env bash
# Print the path of 7-Zip, downloading the official build once if there is none. It opens archives with a password.
set -euo pipefail
target="$1"
version=26.06
program="$target/7zip-$version/7zz"
if [[ -x "$program" ]]; then printf '%s\n' "$program"; exit 0; fi
# Checksums of the files in the 26.06 release on github.com/ip7z/7zip
case "$(uname -m)" in
  aarch64|arm64) arch=arm64; sum=edcc408aacce77da5223728f2eceb5e9f6dc713b8a9df934ad21e2a7f7560627 ;;
  x86_64) arch=x64; sum=2b539cf067b2ad48e1baa5093dbaa8818b73542d1222a0ffde9dc5f2922ea62e ;;
  *) printf 'Unsupported processor: %s\n' "$(uname -m)" >&2; exit 1 ;;
esac
mkdir -p "$target"
stage="$(mktemp -d "$target/.7zip.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' --max-time 300 --output "$stage/7zip.tar.xz" \
  "https://github.com/ip7z/7zip/releases/download/$version/7z${version//./}-linux-$arch.tar.xz"
if ! printf '%s  %s\n' "$sum" "$stage/7zip.tar.xz" | sha256sum --check --status; then
  printf '%s\n' 'The 7-Zip download failed its checksum.' >&2; exit 1
fi
mkdir "$stage/7zip"
tar -xJf "$stage/7zip.tar.xz" -C "$stage/7zip" 7zz License.txt
chmod 755 "$stage/7zip/7zz"
rm -rf -- "$target/7zip-$version"
mv -T -- "$stage/7zip" "$target/7zip-$version"
printf '%s\n' "$program"
