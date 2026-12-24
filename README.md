# ローカルAIチャット

PCの中だけで動くChatGPT風アプリ（Electron + node-llama-cpp / llama.cpp）。GPUはVulkanで使用し、使えない場合はCPUで動く。

## 開発

1. `npm install`
2. `npm start` … 起動
3. `npm test` … 単体テスト
4. `xvfb-run -a npm run test:e2e -- モデル.gguf` … 画面テスト（モデル省略時は画面表示のみ）
5. `xvfb-run -a node test/download.js` … ダウンロードのテスト（約2.6GB通信）
6. `npm run dist` … Windowsインストーラーを `dist-win/dist/` に作成（Linux上。Wineの64/32bit版とxvfbが必要）

## 注意

- Linux版Electronはメモリ確保の上限で1GB超のモデルが落ちるため、画面テストは1GB未満のモデルで行う。Windows版では2.6GBのモデルで動作確認済み
- Wineでインストーラーを試すときは、Wine付属のPowerShellスタブが「アプリ起動中」と誤判定するため、`WindowsPowerShell` フォルダを外す
- Electronの画面はWine 9では起動できない（空のElectronアプリでも同じ）
- AMX対応CPU上のWineでは `ggml-cpu-sapphirerapids.dll` を外さないと推論が落ちる
- Visual C++ランタイムは同梱せず、未導入時にMicrosoftの公式ダウンロードを案内する
- おすすめモデルの一覧は `src/main/catalog.js`
