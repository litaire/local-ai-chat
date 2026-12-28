import test from "node:test";
import assert from "node:assert/strict";
import { tuned, voiceCaptionQuestion, voicePrompt, voiceRequest } from "../src/main/voice-request.js";

const kinds = (texts, options) => texts.map((text) => [text, voiceRequest(text, options)?.kind ?? null]);
const all = (texts, kind) => texts.map((text) => [text, kind]);

test("声を作る頼みを見分ける", () => {
  const texts = ["まずは君の声を登録したいな", "声を作って", "声を作ってほしい！", "ゆうの声を生成して", "声をつけてあげたい", "きみに合う声を作れる？", "音声を登録したいです", "声が欲しいな", "新しい声を作ってください", "声の登録をお願いします", "落ち着いた声を付けて"];
  assert.deepEqual(kinds(texts), all(texts, "make"));
});

test("声とは関係のない話や、断りは含めない", () => {
  const texts = ["声をかけてくれてありがとう", "きみの声が好き", "声が低いね", "きみの声、落ち着いてて好きだな", "声優になりたい", "猫の鳴き声を文字にして", "声を出して笑った", "音声ファイルを作るコードを書いて", "声に出して読んで", "声は作らないで", "声の登録はいらない",
    "声の作り方を教えて", "みんなの声を集めた文章を作って", "今日は何かあった？", "もう少し低く", "別の感じで", "部屋を明るくして", "この声でいい", "友だちの声が聞けてうれしかった"];
  assert.deepEqual(kinds(texts), all(texts, null));
});

test("声を変える頼みを見分ける。案を出した直後は、「声」と言わなくてもよい", () => {
  const direct = ["声をもう少し低くして", "もっと落ち着いた声にして", "声を変えたい", "もう少し大人っぽい声がいいな", "別の声にして", "声のトーンを上げて", "声をもうちょっと明るく"];
  assert.deepEqual(kinds(direct, { hasVoice: true }), all(direct, "change"));
  const follow = ["もう少し低く", "もうちょっと高くして", "落ち着いた感じで", "もっと元気に", "別のがいい", "違う感じで", "もう少し優しい感じにしてほしいな", "作り直して"];
  assert.deepEqual(kinds(follow, { open: true }), all(follow, "change"));
  const talk = ["ありがとう", "今日は暗くなるのが早いね", "低気圧で頭が痛い", "明日の予定を教えて", "元気？", "男の人と話したよ"];
  assert.deepEqual(kinds(talk, { open: true }), all(talk, null));
  assert.deepEqual(kinds(["この声にして", "この声でいいよ", "これでお願いします", "うん、それがいい", "これでいい？"], { open: true }).map(([, kind]) => kind), Array(5).fill("accept"));
});

test("速さと音量は、作り直さずに変える", () => {
  const read = (text, options) => { const { kind, key, sign } = voiceRequest(text, options) ?? {}; return kind && `${kind} ${key} ${sign}`; };
  const voice = { hasVoice: true };
  for (const text of ["もっとゆっくり話して", "ゆっくりしゃべってほしいな", "早口すぎるよ", "話すスピードを落として"]) assert.equal(read(text, voice), "tune voiceSpeed -1", text);
  for (const text of ["もう少し速く話して", "読むのが遅すぎる"]) assert.equal(read(text, voice), "tune voiceSpeed 1", text);
  for (const text of ["声を小さくして", "もう少し小さめに話して", "音量を下げて", "声が大きすぎる"]) assert.equal(read(text, voice), "tune voiceVolume -1", text);
  for (const text of ["声をもっと大きくして", "音量を上げて", "声が聞こえにくい"]) assert.equal(read(text, voice), "tune voiceVolume 1", text);
  // 声で話している間は、短い言い方でもよい
  assert.equal(read("もっとゆっくり", { ...voice, aloud: true }), "tune voiceSpeed -1");
  assert.equal(read("小さめに", { open: true }), "tune voiceVolume -1");
  for (const text of ["もっとゆっくり", "今日はゆっくり話せるね", "ゆっくり話したいな", "早く教えて", "文字を大きくして", "ゆっくりお風呂に入ってくる", "その話、もう少し詳しく話して"]) assert.equal(read(text, voice), undefined, text);
  assert.equal(read("もっとゆっくり話して"), undefined); // 声がなければ、ふつうの会話
  for (const text of ["早く教えて", "ゆっくり休んで", "画像を大きくして"]) assert.equal(read(text, { ...voice, aloud: true }), undefined, text);
});

test("速さと音量は、決まった範囲の中で変える", () => {
  assert.equal(tuned(1, { key: "voiceSpeed", sign: -1 }), 0.9);
  assert.equal(tuned(1, { key: "voiceSpeed", sign: 1, strong: true }), 1.2);
  assert.equal(tuned(0.7, { key: "voiceSpeed", sign: -1 }), 0.7);
  assert.equal(tuned(80, { key: "voiceVolume", sign: 1, strong: true }), 100);
});

test("声の説明を考えるときの材料と、キャラクターへの伝え方", () => {
  const character = { name: "ゆう", personality: "幼馴染", speech: "ため口", appearance: "" };
  assert.equal(voiceCaptionQuestion(character, { request: "もう少し低く", current: "若い女性" }), "【キャラクターの設定】\n名前: ゆう\n性格と設定: 幼馴染\n口調: ため口\n\n【今の声の説明】\n若い女性\n\n【頼み】\nもう少し低く");
  assert.ok(!voiceCaptionQuestion(character, { request: "声を作って" }).includes("今の声"));
  assert.equal(voicePrompt(character, "今日は何してた？"), "");
  assert.match(voicePrompt(character, "きみに声はあるの？"), /「声を作って」と頼めば/);
  assert.match(voicePrompt({ ...character, voice: {} }, "きみに声はあるの？"), /「ゆう」には声がある/);
});
