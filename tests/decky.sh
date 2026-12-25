#!/usr/bin/env bash
# Runs a packaged plugin inside the real Decky Loader, whose own Python lacks parts of the usual one, and calls its functions.
# Usage: decky.sh plugin.zip   (as root; needs python3 with aiohttp)
set -euo pipefail
zip="$(realpath "$1")"
here="$(cd "$(dirname "$0")" && pwd)"
version=v4.0.0
user=nbtest
id "$user" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$user"
place="$(mktemp -d /tmp/decky.XXXXXX)"
trap '[[ -z "${decky:-}" ]] || kill "$decky" 2>/dev/null || true' EXIT
mkdir -p "$place"/homebrew/{plugins,services} "$place/log"
curl -fsSL -o "$place/homebrew/services/PluginLoader" "https://github.com/SteamDeckHomebrew/decky-loader/releases/download/$version/PluginLoader"
chmod +x "$place/homebrew/services/PluginLoader"
unzip -q "$zip" -d "$place/homebrew/plugins"
chown -R "$user" "$place"
chmod 755 "$place"
cd "$place/homebrew/services"
UNPRIVILEGED_USER="$user" UNPRIVILEGED_PATH="$place/homebrew" PRIVILEGED_PATH="$place/homebrew" PLUGIN_PATH="$place/homebrew/plugins" HOME="$place" \
  ./PluginLoader > "$place/decky.log" 2>&1 &
decky=$!
cp "$here/decky_test.py" "$place/"
if runuser -u "$user" -- env HOME="/home/$user" "$(command -v python3)" "$place/decky_test.py"; then echo "Works in Decky $version"; else
  find "$place/homebrew/logs" -type f -exec tail -n 40 {} +; tail -n 40 "$place/decky.log"; exit 1
fi
