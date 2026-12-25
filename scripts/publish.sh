#!/usr/bin/env bash
# できあがったインストーラーを、installer ブランチの作業フォルダに置く。コミットとプッシュは別に行う。
# 使い方: bash scripts/publish.sh installerブランチのフォルダ "変更点1" "変更点2" …
set -euo pipefail
target=$(realpath "$1"); shift
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
exe="LocalAIChat-Setup-$version.exe"
test "$(git -C "$target" branch --show-current)" = installer
rm -f "$target"/LocalAIChat-Setup-*.exe
cp "dist-win/dist/$exe" "$target/"
sha256=$(sha256sum "$target/$exe" | cut -d' ' -f1)
size=$(stat -c %s "$target/$exe")
node -e '
const [version, sha256, size, ...notes] = process.argv.slice(1);
console.log(JSON.stringify({ version, sha256, size: Number(size), notes }, null, 2));
' "$version" "$sha256" "$size" "$@" > "$target/update.json"
cat > "$target/README.md" <<END
# ローカルAIチャット インストーラー

\`$exe\` を開き、「Download raw file」（下向き矢印のボタン）でダウンロードして実行してください。0.6.0以降は、アプリの「設定」→「アプリの更新」からも更新できます。

SHA-256: \`$sha256\`

\`update.json\` は、アプリが新しい版を探すときに読むファイルです。ソースコードは \`main\` ブランチにあります。
END
