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
# BGMの除去はCPUで動かすので、GPU用の部品と、ほかのOSの分は除く
rm -rf node_modules/onnxruntime-node/bin/napi-v6/{darwin,linux,win32/arm64,win32/x64/DirectML.dll,win32/x64/dxcompiler.dll}
# 画像を作る stable-diffusion.cpp の公式ビルド（Vulkan版）。使わないサーバーなどは除く
sd_url=https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1307-0a45f1e/sd-master-0a45f1e-bin-win-vulkan-x64.zip
sd_sha256=c5243240d92027d2b59e835e8e863d83bfad5494b2ba551707189767ef56b8f8
curl -sfL -o sd.zip "$sd_url"
echo "$sd_sha256  sd.zip" | sha256sum -c -
unzip -q sd.zip -d sd
rm sd.zip sd/sd-server.exe sd/start-server.*
# 声の読み上げと聞き取りをする speech.cpp の公式ビルド（Vulkan版）。開発用のファイルは除き、ライセンスを添える
speech_version=0.20.1
curl -sfL -o speech.zip "https://github.com/nyosegawa/speech.cpp/releases/download/v$speech_version/speech-$speech_version-windows-x64-vulkan.zip"
echo "a90f76ba7594bdb220557a745602df0082bc1742bcba5fee61fd108233b4ffc9  speech.zip" | sha256sum -c -
unzip -q speech.zip -d speech
rm speech.zip speech/speech.h speech/speech.lib
curl -sfL -o speech/LICENSE "https://raw.githubusercontent.com/nyosegawa/speech.cpp/v$speech_version/LICENSE"
echo "688f8aca0abe167966d277ed00bd594a5a51b028a4fbc1516ff9de7ef05c521a  speech/LICENSE" | sha256sum -c -
# 話し終わったかを見分ける Smart Turn v3.2（BSD-2-Clause）
mkdir turn
curl -sfL -o turn/smart-turn.onnx https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx
echo "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f  turn/smart-turn.onnx" | sha256sum -c -
curl -sfL -o turn/LICENSE https://raw.githubusercontent.com/pipecat-ai/smart-turn/main/LICENSE
echo "0d66364067f678c08586ebb60a16a2aed4fa081ec11057df35585759ce0e774f  turn/LICENSE" | sha256sum -c -
electron_version=$(node -p "require('../node_modules/electron/package.json').version")
# アンインストーラー生成にWineを使う。Ubuntu版WineはTMPDIRが設定されていると落ちるため外す
unset TMPDIR
export WINEDEBUG=-all WINEDLLOVERRIDES="mscoree,mshtml="
xvfb-run -a ../node_modules/.bin/electron-builder --win --x64 --publish never -c.electronVersion="$electron_version"
