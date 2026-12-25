# Native Browser

An unofficial browser for Steam's Gaming Mode that runs inside Steam's own interface and web engine.

## Built by AI

This plugin was built by AI. All changes to the projects below and all new code were written by Claude, an AI model by
Anthropic, from the requests of [m5rki5n](https://github.com/m5rki5n), who tests it on a real device. No person has
reviewed all of the code, so use it at your own risk. The original projects are the work of their own authors.

## Install

1. Download `Native-Browser-Decky-….zip` from the [latest release](https://github.com/m5rki5n/native-browser/releases/latest).
2. In Decky Loader, turn on developer mode, then choose Developer > Install Plugin from ZIP File.

Later versions are offered inside the plugin. Decky installs them and asks first.

It is made on an AYN Odin 2 Mini with Armada OS. Other devices are untested.

## Release a new version

Change `version` in `package.json` and push to `main`. GitHub builds the zip and publishes the release by itself.

## Credits

This is an unofficial, modified version (a fork) of Web Browser, changed since December 2026. It combines two projects:

- [Web Browser](https://github.com/jessebofill/DeckWebBrowser) by Jesse Bofill (GPL-3.0), with the fixes for newer
  Steam clients from pull request 41. This provides the tabs, favorites, Steam menu entry and Steam integration.
- [Master Browser](https://github.com/soullegacyvn-ux/Master-Browser) by Vincent (MIT, see `LICENSE-master-browser`).
  This provides the controller pointer, YouTube filter and the basis of the ad blocker.

The app store reads the catalog of [Flathub](https://flathub.org) that Flatpak keeps on the device, and installs through Flatpak.

Opening links in desktop apps follows the method of [Desktop Apps](https://github.com/allmazz/decky-desktop-apps) by
Kirill Nikiforov (GPL-3.0).

Archives with a password are opened by [7-Zip](https://github.com/ip7z/7zip) (LGPL with the unRAR restriction), which is
downloaded from its official release when first needed.

The terminal uses [xterm.js](https://github.com/xtermjs/xterm.js) (MIT, see `pages/LICENSE-xterm`).

Ad blocking uses uBlock Origin's filter lists, see `host/filter-lists/NOTICE.md`. This is not the uBlock Origin
extension, and none of these projects made or endorse this plugin.

The combined plugin is licensed under GPL-3.0. Its full source is in `src`, `host`, the `.py` files and `runtime.sh`.
Build it with `pnpm install` and `./package.sh`, which writes the plugin's zip.

Steam's web engine has known security flaws. Avoid untrusted sites and important accounts.
