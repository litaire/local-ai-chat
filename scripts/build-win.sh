#!/usr/bin/env bash
# Linux上でWindows用インストーラーを作る。結果は dist-win/dist/ に出る。
set -euo pipefail
cd "$(dirname "$0")/.."
npm run bundle
work=dist-win
rm -rf "$work"
mkdir -p "$work"
cp -r package.json package-lock.json src build "$work/"
cd "$work"
# Windows用のネイティブバイナリだけを入れる
npm ci --omit=dev --os=win32 --cpu=x64 --ignore-scripts --no-audit --no-fund
# Radeon / GeForce / Intel は Vulkan で動くため、大きいCUDA版は同梱しない
rm -rf node_modules/@node-llama-cpp/{win-x64-cuda,win-x64-cuda-ext,win-arm64}
electron_version=$(node -p "require('../node_modules/electron/package.json').version")
# アンインストーラー生成にWineを使う。Ubuntu版WineはTMPDIRが設定されていると落ちるため外す
unset TMPDIR
export WINEDEBUG=-all WINEDLLOVERRIDES="mscoree,mshtml="
xvfb-run -a ../node_modules/.bin/electron-builder --win --x64 --publish never -c.electronVersion="$electron_version"
