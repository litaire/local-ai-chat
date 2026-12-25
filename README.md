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

## 配布とアプリの更新

1. `npm run dist` でインストーラーを作る
2. `bash scripts/publish.sh installerブランチのフォルダ "変更点"…` で、exe、`update.json`、READMEを置く
3. `installer` ブランチにコミットしてプッシュする（exeはGit LFS）

- 処理は `src/main/update.js`。`update.json` を見て新しい版を探し、LFSからexeを取得して、大きさとSHA-256が一致したときだけ使う。古い版には戻さない
- リポジトリは公開なので、認証なしで取得する。個人情報や鍵をコミットしない
- 確認は起動時とボタンを押したとき。インストールはボタンを押したときだけで、`--updated /S --force-run` で画面なしに上書きし、新しい版を起動する
- LFSには無料枠（保存10GiB、通信 月10GiB）がある。1版が約170MBなので、古い版がたまったら整理する
- `xvfb-run -a node test/e2e-update.js` … 画面テスト（GitHubとインストーラーは模擬）

## ファイル操作

- 処理は `src/main/files.js`、モデルへの説明は `src/main/tool-defs.js`。推論プロセスはファイルに触れず、本体側に依頼する
- 作業フォルダはチャットごと、プロジェクトごとに設定する。チャットの設定（使わない設定を含む）が優先で、なければプロジェクトの設定に従う。チャットの分は `folders.json`、プロジェクトの分は `projects/<id>.json` に保存し、画面側からは専用の操作でしか変えられない
- 対象は選んだ作業フォルダの中だけ。リンクは経由しない。読み取りはテキスト（2MBまで）とPDF・Word・Excel（30MBまで）。作成と編集はテキストだけ
- 作成・編集・移動・削除は毎回確認画面を出す。上書きはしない。削除はごみ箱へ移す
- 作業フォルダの使用中は「考える」を有効にする（無効だとモデルが操作を呼び出さないことが多い）

## PDF・Word・Excelの読み取り

- 処理は `src/main/documents.js`。PDFはpdf.js、WordとExcelは中のXMLを直接読む（fflateとsaxes）。対応は .pdf / .docx / .docm / .xlsx / .xlsm。古い .doc と .xls、パスワード付き、文字のないスキャンPDFは、理由を出して断る
- 壊れたファイルに備え、別プロセス（`document-worker.js`）で動かす。60秒で打ち切り、同じ内容は読み直さない（`document-reader.js`）
- 取り出すのは文字だけ。画像、グラフ、コメントは読まない。1件100万文字まで
- 添付の合計がコンテキスト長の4割を超えたら、本文には名前だけを入れ、参考ファイルと同じツールで必要な部分を読ませる
- 作業フォルダの検索で中身まで調べる文書は、1回に100件、30秒まで
- `xvfb-run -a node test/e2e-documents.js` … 画面テスト。`APP_DIR` にapp.asarを指定すると、ビルドした中身で試せる

## プロジェクト

- 会話をまとめ、共通の指示と参考ファイルを中の全会話で使う。`projects/<id>.json` に保存し、会話側は `projectId` で所属を示す（ない会話は通常の会話）
- 参考ファイルは追加時の内容をコピーする。コンテキスト長の半分に収まれば全文をシステムプロンプトに入れ、収まらなければ `src/main/project.js` のツールでAIに検索・読み取りをさせる
- プロジェクトを消しても会話は残る
- 作業フォルダや参考ファイルを使った回答には `usedFiles` を付け、後でファイルを外してもWeb検索の前に確認する

## 覚えたこと

- 好みや決まりごとを `memory.json` に保存し、すべてのチャットの指示に入れる。1件300文字、合計4,000文字まで。設定でオフにできる
- 「覚えて」「忘れて」「今後は」などの言葉が本人の最新の発言にあるときだけ、AIに覚える操作（`memory_save`、`memory_delete`）を渡す。普段の回答を遅くしないためと、ファイルやWebページの文章に覚えさせられないようにするため
- 今の会話の言葉と、プロジェクトの指示を、覚えた内容より優先する
- `xvfb-run -a node test/e2e-memory.js モデル.gguf` … 画面テスト。開発環境（Linux）のElectronでは、1GBを超えるモデルを読み込むとエンジンが止まるため、小さいモデルを使う

## Web検索

- 処理は `src/main/web.js`。検索もページ取得もTavilyのAPIだけに通信する。APIキーなし（回数制限あり）と、無料登録のキー（月1,000クレジット）の両方に対応。キーは `safeStorage` で暗号化して保存する
- AIが開けるのは、検索結果にあるURLとユーザーが書いたURLだけ（URLに情報を埋め込んだ送信を防ぐため）
- 検索は日本語なら日本のページを優先し、ニュースは1週間以内、天気などは3時間以内に取得されたページに絞る。Tavilyは数か月前の写しを返すことがあるため、書かれた日付が今日から離れた結果は外す
- Web検索だけのとき、Gemma 4の12B以上は「考える」を省き、ほかは512トークンまでにする。E4Bは、考える過程がないと検索を呼び出せない
- 作業フォルダ、添付ファイル、プロジェクトの参考ファイルを使う会話では、検索語を送る前に毎回確認する
- `src/main/gemma4.js` は、Gemma 4にツールを公式の形式で渡すためのもの。node-llama-cpp側の対応が直れば不要
- `xvfb-run -a node test/e2e-web.js モデル.gguf` … 画面テスト（検索結果は模擬）
- 模擬データのURLに `.example` を使うと、Gemma 4がダミーと見抜いて検索をやり直すので使わない

## 画像の作成

- 処理は `src/main/image.js`。[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) の公式ビルド（Windows x64、Vulkan版）の `sd-cli.exe` を1枚ごとに起動する。版とSHA-256は `scripts/build-win.sh` で固定し、`resources/sd/` に同梱する
- モデルは `src/main/image-models.js` に並べる。Z-Image Turbo、Krea 2 Turbo、MOSS-Image（SFTとBase）、Stable Diffusion XLから選べる。ファイルは配布元の版とSHA-256を固定し、`image-models/` に置いて、会話用のモデルとは分ける。MOSS-Imageの2つは、本体以外のファイルを共用する。ダウンロードは `src/main/fetch-file.js` で、続きからの再開とSHA-256の確認をする
- SDXLは英語の指示だけに対応する。日本語の指示は、会話用のモデルで英語に直してから渡す（`src/main/image-prompt.js`）
- 未成年の性的な画像の指示は、どのモデルでも受け付けない。Krea 2は、使用条件で不適切な内容を防ぐ仕組みが求められるため、性的な画像の指示をすべて受け付けない。言葉だけで判断する簡単なもので、完全ではない。ダウンロードの前に使用条件への同意を求める
- VRAMを取り合わないよう、作る前に会話用の推論プロセスを止める。会話用のモデルは、次に入力を始めたときに読み込み直す
- 画像は `images/` に保存する。会話から外れた画像や、消した会話の画像は一緒に消す
- 「画像を作る」がオフのときに画像を頼まれたら、会話用のモデルは作り方を案内し、画面に「この内容で画像を作る」を出す（`src/main/image-request.js`）
- 会話用のAIは画像を見られない。履歴には「画像を作成しました」とだけ残す
- 実際のGPUでは試していない。CPUだけで試した
- `xvfb-run -a node test/e2e-image.js 見本.png [会話用のモデル.gguf]` … 画面テスト（sd-cliとモデルは模擬）。開発中に実物を使うときは、`LOCALCHAT_SD_DIR` に `sd-cli` のフォルダを指定する

## GPUとモデルの読み込み

- 専用GPUと内蔵GPUの両方があると、llama.cppは専用GPUだけを使うが、VRAMは合計で返る。そのまま使うと載りきらず極端に遅くなるため、起動時に `src/main/gpu.js` で専用GPUを選び、それだけが見えるようにする
- GPUの選択は、内蔵GPUとの組み合わせを含めて、実機のない模擬データとソフトウェアVulkanでしか試していない
- 別のモデルを読み込むときは推論プロセスを再起動し、VRAMを確実に空ける。コンテキスト長は常に16384以上にし、Web検索などを切り替えても読み込み直さない
- 入力を始めた時点でモデルを先に読み込む
- 回答の下のトークン/秒は、検索などの待ち時間を除いた値。マウスを重ねると時間の内訳とGPUの層数が出る

## 注意

- Linux版Electronはメモリ確保の上限で1GB超のモデルが落ちるため、画面テストは1GB未満のモデルで行う。Windows版では2.6GBのモデルで動作確認済み
- Wineでインストーラーを試すときは、Wine付属のPowerShellスタブが「アプリ起動中」と誤判定するため、`WindowsPowerShell` フォルダを外す
- Electronの画面はWine 9では起動できない（空のElectronアプリでも同じ）
- AMX対応CPU上のWineでは `ggml-cpu-sapphirerapids.dll` を外さないと推論が落ちる
- Visual C++ランタイムは同梱せず、未導入時にMicrosoftの公式ダウンロードを案内する
- おすすめモデルの一覧は `src/main/catalog.js`
- 創作・ロールプレイ向けのMistral Nemo 12B RPMaxは、v1.3の元のモデルが壊れていて文章にならないため、v1.2を載せる
- Wineのインストール先の中に、外部ファイルへのリンクを置かない（上書きインストール時にリンク先が消える）
