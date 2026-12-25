# ローカルAIチャット

PCの中だけで動くChatGPT風アプリ（Electron + node-llama-cpp / llama.cpp）。GPUはVulkanで使用し、使えない場合はCPUで動く。

## 開発

1. `npm install`
2. `npm start` … 起動
3. `npm test` … 単体テスト
4. `xvfb-run -a npm run test:e2e -- モデル.gguf` … 画面テスト（モデル省略時は画面表示のみ）
5. `xvfb-run -a node test/e2e-files.js モデル.gguf` … ファイル操作の画面テスト
6. `xvfb-run -a node test/e2e-project.js モデル.gguf` … 日時とプロジェクトの画面テスト
7. `xvfb-run -a node test/download.js` … ダウンロードのテスト（約2.6GB通信）
8. `npm run dist` … Windowsインストーラーを `dist-win/dist/` に作成（Linux上。Wineの64/32bit版とxvfbが必要）

## ファイル操作

- 処理は `src/main/files.js`、モデルへの説明は `src/main/tool-defs.js`。推論プロセスはファイルに触れず、本体側に依頼する
- 対象は選んだ作業フォルダの中だけ。リンクは経由しない。読み取りはテキストのみ（2MBまで）
- 作成・編集・移動・削除は毎回確認画面を出す。上書きはしない。削除はごみ箱へ移す
- 作業フォルダの使用中は「考える」を有効にする（無効だとモデルが操作を呼び出さないことが多い）

## プロジェクト

- 会話をまとめ、共通の指示と参考ファイルを中の全会話で使う。`projects/<id>.json` に保存し、会話側は `projectId` で所属を示す（ない会話は通常の会話）
- 参考ファイルは追加時の内容をコピーする。コンテキスト長の半分に収まれば全文をシステムプロンプトに入れ、収まらなければ `src/main/project.js` のツールでAIに検索・読み取りをさせる
- プロジェクトを消しても会話は残る
- 作業フォルダや参考ファイルを使った回答には `usedFiles` を付け、後でファイルを外してもWeb検索の前に確認する

## Web検索

- 処理は `src/main/web.js`。検索もページ取得もTavilyのAPIだけに通信する。APIキーなし（回数制限あり）と、無料登録のキー（月1,000クレジット）の両方に対応。キーは `safeStorage` で暗号化して保存する
- AIが開けるのは、検索結果にあるURLとユーザーが書いたURLだけ（URLに情報を埋め込んだ送信を防ぐため）
- 作業フォルダ、添付ファイル、プロジェクトの参考ファイルを使う会話では、検索語を送る前に毎回確認する
- `src/main/gemma4.js` は、Gemma 4にツールを公式の形式で渡すためのもの。node-llama-cpp側の対応が直れば不要
- `xvfb-run -a node test/e2e-web.js モデル.gguf` … 画面テスト（検索結果は模擬）
- 模擬データのURLに `.example` を使うと、Gemma 4がダミーと見抜いて検索をやり直すので使わない

## 注意

- Linux版Electronはメモリ確保の上限で1GB超のモデルが落ちるため、画面テストは1GB未満のモデルで行う。Windows版では2.6GBのモデルで動作確認済み
- Wineでインストーラーを試すときは、Wine付属のPowerShellスタブが「アプリ起動中」と誤判定するため、`WindowsPowerShell` フォルダを外す
- Electronの画面はWine 9では起動できない（空のElectronアプリでも同じ）
- AMX対応CPU上のWineでは `ggml-cpu-sapphirerapids.dll` を外さないと推論が落ちる
- Visual C++ランタイムは同梱せず、未導入時にMicrosoftの公式ダウンロードを案内する
- おすすめモデルの一覧は `src/main/catalog.js`
- Wineのインストール先の中に、外部ファイルへのリンクを置かない（上書きインストール時にリンク先が消える）
