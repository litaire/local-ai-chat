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
# PDFは文字を取り出すだけなので、描画用の部品とデータは除く
rm -rf node_modules/@napi-rs node_modules/pdfjs-dist/{build,web,types,image_decoders,wasm,iccs,standard_fonts} node_modules/pdfjs-dist/legacy/build/{*.map,*.min.mjs,*.d.mts,pdf.sandbox.mjs,pdf.renderer.mjs}
# 画像を作る stable-diffusion.cpp の公式ビルド（Vulkan版）。使わないサーバーなどは除く
sd_url=https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1307-0a45f1e/sd-master-0a45f1e-bin-win-vulkan-x64.zip
sd_sha256=c5243240d92027d2b59e835e8e863d83bfad5494b2ba551707189767ef56b8f8
curl -sfL -o sd.zip "$sd_url"
echo "$sd_sha256  sd.zip" | sha256sum -c -
unzip -q sd.zip -d sd
rm sd.zip sd/sd-server.exe sd/start-server.*
electron_version=$(node -p "require('../node_modules/electron/package.json').version")
# アンインストーラー生成にWineを使う。Ubuntu版WineはTMPDIRが設定されていると落ちるため外す
unset TMPDIR
export WINEDEBUG=-all WINEDLLOVERRIDES="mscoree,mshtml="
xvfb-run -a ../node_modules/.bin/electron-builder --win --x64 --publish never -c.electronVersion="$electron_version"
