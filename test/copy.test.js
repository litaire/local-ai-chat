import test from "node:test";
import assert from "node:assert/strict";
import { CHARACTER_LABELS } from "../src/main/character.js";
import { fence, formatCharacter, parseCharacter } from "../src/main/character-text.js";
import { copyRequest, registeredSheet, tidyReply, withCopyPrompt } from "../src/main/copy-request.js";

const mina = {
  name: "ミナ", personality: "喫茶店を営む24歳\n\n■ 名前\n- 名前は「ミナ」\n\n■ 性格\n- 明るい", speech: "一人称は「あたし」", style: "口調：くだけた話し方\n短く答える", appearance: "栗色の髪",
  examples: "ユーザー: コードは？\nミナ: はい\n```js\nlet a;\n```", greeting: "いらっしゃい！",
};
const values = (text) => parseCharacter(text).values;

test("まとめてコピーした文章は、そのまま元の欄に戻る", () => {
  const text = formatCharacter(mina);
  assert.deepEqual(parseCharacter(text), { values: mina, repeated: [] });
  assert.deepEqual(values(text.replaceAll("\n", "\r\n")), mina);
  assert.equal(formatCharacter({ name: "ミナ", speech: " ", greeting: "" }), "**名前**\n```\nミナ\n```");
  assert.equal(fence("a ```` b"), "`````\na ```` b\n`````");
});

test("前後に説明があっても、欄の名前と枠の組だけを読む", () => {
  assert.deepEqual(values(`登録欄に合わせてまとめました。

**名前**（必須）
\`\`\`
ミナ
\`\`\`

### 2. 口調：
\`\`\`text
一人称は「あたし」
\`\`\`

- 【見た目】（500文字まで）
栗色の髪の女性です。

~~~
栗色の髪
~~~

**会話例**（全部置き換え）
\`\`\`
ユーザー: やあ
\`\`\`

**おすすめのモデル**：Gemma 4 12B`), { name: "ミナ", speech: "一人称は「あたし」", appearance: "栗色の髪", examples: "ユーザー: やあ" });
  assert.deepEqual(values("外見\n```\n栗色の髪\n```\n```口調\nやわらかい\n```"), { appearance: "栗色の髪", speech: "やわらかい" });
});

test("一部だけの置き換えの説明や、名前のない枠は、欄として扱わない", () => {
  assert.deepEqual(values("**「性格と設定」も1か所直してください**\n最後の「■ 名前」の部分を、次に置き換えます。\n```\n■ 名前\n- 名前は「ミナ」\n```"), {});
  assert.deepEqual(values("**ミナ**\n```\n栗色の髪\n```"), {});
  assert.deepEqual(values("こんにちは。口調はやわらかめです。"), {});
  assert.deepEqual(values(""), {});
});

test("空欄は、今の内容を消さないように読み飛ばす", () => {
  assert.deepEqual(values("**見た目**\n```\n（空欄のまま）\n```\n**口調**\n```\n\n```\n**名前**\n```\nミナ\n```"), { name: "ミナ" });
});

test("同じ欄が2つあれば知らせる。同じ内容なら1つとみなす", () => {
  assert.deepEqual(parseCharacter("**名前**\n```\nミナ\n```\n**名前**\n```\nゲン\n```").repeated, ["name"]);
  assert.deepEqual(parseCharacter("**名前**\n```\nミナ\n```\n**名前**\n```\nミナ\n```").repeated, []);
});

test("枠がなくても、欄の名前ごとに分ける", () => {
  assert.deepEqual(values("名前：ミナ\n性格と設定\n喫茶店を営む\n■ 性格\n- 明るい\n\n【口調】\n一人称は「あたし」"), { name: "ミナ", personality: "喫茶店を営む\n■ 性格\n- 明るい", speech: "一人称は「あたし」" });
  assert.deepEqual(values("**名前:** ミナ\n**見た目:** 栗色の髪"), { name: "ミナ", appearance: "栗色の髪" });
  assert.deepEqual(values("```\n【名前】\nミナ\n【口調】\nやわらかい\n```"), { name: "ミナ", speech: "やわらかい" });
});

test("貼り付けて使う文を頼まれたかを見分ける", () => {
  const kind = (content, ...before) => copyRequest([...before, { role: "user", content }]);
  for (const text of ["コピペできるように出して", "コピペしやすくして", "お礼のメールを貼り付け用に書いて", "コピーできる形でまとめて", "コピペでちょうだい", "コードブロックに入れて"]) assert.equal(kind(text), "paste", text);
  for (const text of ["キャラクターの設定を出して", "ゆうのキャラ設定をコピペできるように出して", "新しいキャラクターの設定を作って"]) assert.equal(kind(text), "character", text);
  for (const text of ["Excelでコピペできない原因は？", "コピペって何の略？", "ファイルをコピーして", "キャラクターの設定を変えるにはどこを押す？", "設定を出して", "こんにちは", "枠に入れないで、コピペできるように出して"]) assert.equal(kind(text), null, text);
  const sheet = [{ role: "user", content: "キャラクターの設定を出して" }, { role: "assistant", content: formatCharacter(mina) }];
  assert.equal(kind("口調をもっと幼くして", ...sheet), "character");
  assert.equal(kind("ありがとう", ...sheet), null);
  assert.equal(kind("もっと短くして", { role: "assistant", content: "こんにちは" }), null);
});

test("依頼の前に、出力の形を書き添える", () => {
  const sheet = withCopyPrompt("character", "設定を出して");
  for (const label of Object.values(CHARACTER_LABELS)) assert.ok(sheet.includes(`**${label}**`));
  assert.match(sheet, /2,000文字まで[^]*依頼: 設定を出して$/);
  assert.match(withCopyPrompt("paste", "メールを書いて"), /貼り付け用[^]*依頼: メールを書いて$/);
  assert.equal(withCopyPrompt(null, "こんにちは"), "こんにちは");
  assert.deepEqual(values(registeredSheet(mina)), mina);
});

test("囲みを忘れた返事と、終わりの記号がずれた返事を直す", () => {
  const mail = "件名：明日の会議\n\n**お疲れ様です。**\n明日の会議を30分遅らせていただけますでしょうか。よろしくお願いいたします。";
  assert.equal(tidyReply("paste", mail), `\`\`\`\n${mail.replaceAll("**", "")}\n\`\`\``);
  assert.equal(tidyReply(null, mail), mail);
  assert.equal(tidyReply("character", mail), mail);
  assert.equal(tidyReply("paste", "どの文章を出しますか？"), "どの文章を出しますか？");
  assert.equal(tidyReply("character", "**口調**\n```\nやわらかい```"), "**口調**\n```\nやわらかい\n```");
  const good = "どうぞ。\n```\nこんにちは\n```\n```js\nlet a;\n```";
  assert.equal(tidyReply("paste", good), good);
});
