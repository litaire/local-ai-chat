import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CATALOG, findInCatalog, temperatureFor } from "../src/main/catalog.js";
import { changeVoice, characterPrompt, cleanCharacter, drawnCharacter, exampleTurns, leftCharacterPrompt, lookRequest, looksBack, stripName } from "../src/main/character.js";
import { rejectPrompt } from "../src/main/image-prompt.js";
import { imageRequests } from "../src/main/image-plan.js";
import { DolphinToolChatWrapper } from "../src/main/dolphin.js";
import { toPrompt } from "../src/main/history.js";
import { Store } from "../src/main/store.js";

const open = async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  return { store, root };
};
const icon = "data:image/webp;base64,AAAA";

test("キャラクターの内容を確かめ、知らない項目は除く", () => {
  const character = cleanCharacter({ name: " ミ\nナ ", speech: "一行目\r\n二行目 ", icon, extra: 1, id: "x" });
  assert.deepEqual(character, { name: "ミ ナ", personality: "", speech: "一行目\n二行目", style: "", appearance: "", examples: "", greeting: "", icon, modelFile: null, voice: null, pastVoices: [], samples: [] });
  assert.throws(() => cleanCharacter({ name: " " }), /名前/);
  assert.throws(() => cleanCharacter({ name: "あ", greeting: "あ".repeat(501) }), /最初のあいさつ.*500/);
  for (const bad of ["https://example.com/a.png", "data:image/svg+xml;base64,AAAA", "data:image/png;base64,AA\"onerror=", `data:image/png;base64,${"A".repeat(300_000)}`]) {
    assert.throws(() => cleanCharacter({ name: "あ", icon: bad }), /アイコン/);
  }
});

test("キャラクターを保存し、書き換え、削除できる。壊れたファイルは出さない", async (t) => {
  const { store, root } = await open(t);
  await store.saveCharacter({ id: "a-1", name: "ミナ", icon });
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  await store.saveCharacter({ id: "b-1", name: "ゲンさん" });
  const { createdAt } = await store.getCharacter("a-1");
  await store.saveCharacter({ id: "a-1", name: "ミナ2", createdAt: 1 });
  await fs.writeFile(path.join(root, "characters", "broken.json"), "{");
  const list = await new Store(root).listCharacters();
  assert.deepEqual(list.map((c) => [c.id, c.name, c.icon]), [["a-1", "ミナ2", null], ["b-1", "ゲンさん", null]]);
  assert.equal(list[0].createdAt, createdAt);
  assert.throws(() => store.saveCharacter({ id: "../x", name: "あ" }), /ID/);
  assert.throws(() => store.saveCharacter({ id: "c-1", name: "" }), /名前/);
  await store.saveChat({ id: "chat-1", title: "題", updatedAt: 1, characterId: "a-1", messages: [] });
  await store.deleteCharacter("a-1");
  assert.deepEqual((await store.listCharacters()).map((c) => c.id), ["b-1"]);
  assert.equal((await store.listChats())[0].characterId, "a-1"); // 会話は残る
});

test("書いた項目だけを指示に入れ、最初のあいさつは履歴ではなく指示で伝える", () => {
  const messages = [{ role: "assistant", content: "いらっしゃい", greeting: true, speaker: "ミナ" }, { role: "user", content: "やあ" }];
  const text = characterPrompt(cleanCharacter({ name: "ミナ", speech: "語尾は「だよ」" }), messages);
  assert.match(text, /「ミナ」として話します[\s\S]*【口調】\n語尾は「だよ」[\s\S]*【最初のあいさつ】[\s\S]*いらっしゃい/);
  assert.doesNotMatch(text, /【性格と設定】|【会話例】|【返答の仕方】/);
  assert.doesNotMatch(characterPrompt(cleanCharacter({ name: "ゲンさん" }), messages), /いらっしゃい/);
  assert.deepEqual(toPrompt(messages, "指示"), { history: [{ type: "system", text: "指示" }], prompt: "やあ" });
  // 「なし」に戻したときだけ、前の口調をやめさせる
  assert.match(leftCharacterPrompt(messages), /役は終わりました/);
  assert.equal(leftCharacterPrompt([{ role: "assistant", content: "はい" }]), "");
});

test("会話例を、やりとりの形にする。読み取れなければ使わない", () => {
  const turns = (examples) => exampleTurns(cleanCharacter({ name: "ゆう", examples })).filter((item) => item.type !== "system");
  assert.deepEqual(turns("みつき君：手順は？\nゆう：こうだよ。\n1. 選ぶ\n注意：忘れない\n\nみつき君: ありがとう\nゆう: うん\n\nみつき君：またね"), [
    { type: "user", text: "手順は？" }, { type: "model", response: ["こうだよ。\n1. 選ぶ\n注意：忘れない"] },
    { type: "user", text: "ありがとう" }, { type: "model", response: ["うん"] },
  ]);
  for (const bad of ["", "元気に話す", "ゆう：やあ", "ゆう：やあ\nみつき君：おう", "みつき君：やあ", "みつき君：\nゆう：やあ", "場面：朝の台所\nみつき君：おはよう"]) assert.deepEqual(turns(bad), []);
  // 本当の会話と取り違えないよう、前後に例文だと書く
  const framed = exampleTurns(cleanCharacter({ name: "ゆう", examples: "みつき君：やあ\nゆう：うん" }));
  assert.deepEqual(framed.map((item) => item.type), ["system", "user", "model", "system"]);
  assert.match(framed[0].text, /実際の会話ではありません/);
  assert.match(framed.at(-1).text, /例文はここまで/);
  assert.deepEqual(exampleTurns(cleanCharacter({ name: "ゆう", examples: "" })), []);
  for (const text of ["さっき何の話をしてたっけ？", "ここまで、どんな話をした？", "最初に聞いたこと、覚えてる？", "今までの話をまとめて"]) assert.ok(looksBack(text), text);
  for (const text of ["SSDとHDDの違いを教えて", "ただいま。今日は寒かったよ", "じゃあ、どっちを選べばいい？"]) assert.ok(!looksBack(text), text);
  assert.deepEqual(CATALOG.filter((m) => m.weakAtCharacter).map((m) => m.id), ["gpt-oss-20b", "nemo-rpmax"]);
  assert.deepEqual(CATALOG.filter((m) => m.exampleTurns).map((m) => m.id), ["gpt-oss-20b"]);
});

test("返事の初めに付いた、名前の見出しを除く", () => {
  for (const text of ["ミナ: やあ", "「ミナ」：やあ", " 【ミナ】: やあ", "**ミナ**: やあ", "**ミナ:** やあ", "やあ"]) assert.equal(stripName(text, "ミナ"), "やあ");
  for (const text of ["ミナだよ: よろしく", "ミナだよ", "", "明日: 晴れ"]) assert.equal(stripName(text, "ミナ"), text);
  assert.equal(stripName("ミナ: やあ", undefined), "ミナ: やあ");
});

test("改造版のモデルを、元のモデルと取り違えない", () => {
  const id = (file) => findInCatalog(file)?.id;
  assert.equal(id("hf_OS-Software_gemma-4-12B-it-qat-q4_0-uncensored-heretic-v3_0123abcd_gemma-4-12B-it-qat-q4_0-uncensored-heretic-v3-Q4_0.gguf"), "gemma4-12b-heretic");
  assert.equal(id("gemma-4-12B-it-qat-q4_0-uncensored-heretic-v3-Q4_0.gguf"), "gemma4-12b-heretic");
  assert.equal(id("hf_unsloth_gemma-4-12B-it-qat-UD-Q4_K_XL.gguf"), "gemma4-12b");
  assert.ok(CATALOG.find((m) => m.id === "gemma4-12b-heretic").warning);
});

test("おすすめの値を持つモデルは、回答のランダムさを別に覚える", () => {
  const venice = CATALOG.find((m) => m.id === "venice");
  const [, , repo, file] = venice.uri.split(/[/:#]/);
  const modelFile = `hf_douganger_${repo}_7e247c4f_${file}`;
  assert.equal(findInCatalog(modelFile), venice);
  assert.ok(venice.warning && venice.textTools);
  const settings = { temperature: 0.7, modelTemperatures: {}, modelFile };
  assert.equal(temperatureFor(settings), 0.15);
  assert.equal(temperatureFor({ ...settings, modelTemperatures: { venice: 0 } }), 0);
  assert.equal(temperatureFor({ ...settings, modelFile: "my-model.gguf" }), 0.7);
  assert.equal(temperatureFor({ ...settings, modelFile: null }), 0.7);
});

test("Venice系モデルには、ツールを指示の中で説明し、結果をユーザー側の発言として渡す", () => {
  const wrapper = new DolphinToolChatWrapper();
  const chatHistory = [
    { type: "system", text: "指示" }, { type: "user", text: "読んで" },
    { type: "model", response: [{ type: "functionCall", name: "read_file", params: { path: "a.txt" }, result: { content: "中身" } }, "中身です"] },
  ];
  const text = (options) => wrapper.generateContextState({ chatHistory, ...options }).contextText.toString();
  const withTools = text({ availableFunctions: { read_file: { description: "読む", params: { type: "object", properties: {} } } } });
  assert.match(withTools, /^BOS\[SYSTEM_PROMPT\]指示[\s\S]*"name":"read_file"[\s\S]*\[\/SYSTEM_PROMPT\]\[INST\]読んで\[\/INST\]/);
  assert.match(withTools, /<tool_call>\{"name": "read_file", "arguments": \{"path": "a\.txt"\}\}<\/tool_call>EOS\[INST\]<tool_response>\{"content": "中身"\}<\/tool_response>\[\/INST\]中身です$/);
  assert.doesNotMatch(text({}), /使えるツール/);
});

test("「画像」では見た目を1つの依頼として頼み、名前は出てくるときだけ伝える", () => {
  const mina = { id: "a", name: "ミナ", appearance: "栗色の髪を後ろでまとめている", personality: "17歳" };
  assert.equal(lookRequest(mina, "海辺を歩く"), "主役の見た目: 栗色の髪を後ろでまとめている");
  assert.match(lookRequest(mina, "ミナが海辺を歩く"), /^主役はミナ。/);
  const look = lookRequest(mina, "海辺", { change: true });
  assert.match(look, /次の見た目に変える/);
  const image = { file: "x", prompt: `${look}\n海辺`, requests: [look, "海辺"] };
  assert.deepEqual(imageRequests([{ role: "user", content: "海辺" }, { role: "assistant", content: "", imageSize: "square", image }]), [look, "海辺"]);
});

test("見た目に書いていない年齢も、画像の指示の確認に使う。別のキャラクターに変えても残る", () => {
  const { about } = drawnCharacter({ id: "b", name: "ゲン", personality: "漁師" }, drawnCharacter({ id: "a", name: "ミナ", personality: "17歳の学生" }));
  assert.equal(about, "17歳の学生\n漁師");
  assert.match(rejectPrompt("下着で立つ", false, about), /作れません/);
  assert.equal(rejectPrompt("海辺に立つ", false, about), null);
  assert.equal(rejectPrompt("海辺に立つ", true, "性的な話も平気な30歳"), null);
});

test("声を保存し、使わなくなった声のファイルは消す", async (t) => {
  const { store } = await open(t);
  const [one, two, unsaved] = [1, 2, 3].map((n) => `aaaaaaaa-0000-4000-8000-00000000000${n}.gguf`);
  await fs.mkdir(store.voicesDir, { recursive: true });
  for (const file of [one, two, unsaved]) await fs.writeFile(store.voicePath(file), "GGUF");
  const files = async () => (await fs.readdir(store.voicesDir)).sort();
  await store.saveCharacter({ id: "a-1", name: "ミナ", voice: { file: one, caption: " 明るい\n声 ", extra: 1 } });
  assert.deepEqual((await store.getCharacter("a-1")).voice, { file: one, caption: "明るい 声", manner: "" });
  await fs.writeFile(store.voicePath(two), "GGUF"); // 保存すると、使っていない声は消える
  await fs.writeFile(store.voicePath(unsaved), "GGUF");
  await store.saveCharacter({ id: "b-1", name: "ゲン", voice: { file: two } });
  assert.deepEqual(await files(), [one, two]);
  await store.saveCharacter({ id: "a-1", name: "ミナ" });
  assert.deepEqual(await files(), [two]);
  await store.deleteCharacter("b-1");
  assert.deepEqual(await files(), []);
  assert.throws(() => cleanCharacter({ name: "あ", voice: { file: "../a.gguf" } }), /声/);
  assert.throws(() => store.voicePath("../a.gguf"));
});

test("声を替えると、前の声を3つまで残す", () => {
  const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((file) => ({ file }));
  assert.deepEqual(changeVoice({}, a), { voice: a, pastVoices: [] });
  assert.deepEqual(changeVoice({ voice: a, pastVoices: [b] }, c), { voice: c, pastVoices: [a, b] });
  assert.deepEqual(changeVoice({ voice: a, pastVoices: [b, c] }, b), { voice: b, pastVoices: [a, c] }); // 前の声に戻す
  assert.deepEqual(changeVoice({ voice: a, pastVoices: [e, a, b, c, d] }, null), { voice: null, pastVoices: [a, e, b] });
});

test("声の素材を確かめて保存し、使わなくなったファイルは消す", async (t) => {
  const { store } = await open(t);
  const [raw, clean, other, past] = [1, 2, 3, 4].map((n) => `aaaaaaaa-0000-4000-8000-00000000000${n}.${n === 4 ? "gguf" : "wav"}`);
  const sample = { file: raw, name: " 声\n1 ", seconds: 20, from: 1, to: 9.5, use: true, clean: { file: clean, from: 0, to: 10 }, useClean: true };
  await fs.mkdir(store.samplesDir, { recursive: true });
  await fs.mkdir(store.voicesDir, { recursive: true });
  for (const file of [raw, clean, other]) await fs.writeFile(store.samplePath(file), "RIFF");
  await fs.writeFile(store.voicePath(past), "GGUF");
  await store.saveCharacter({ id: "a-1", name: "ミナ", samples: [{ ...sample, extra: 1 }], pastVoices: [{ file: past, madeAt: 5, count: 2, seconds: 30 }] });
  const saved = await store.getCharacter("a-1");
  assert.deepEqual(saved.samples, [{ ...sample, name: "声 1" }]);
  assert.deepEqual(saved.pastVoices, [{ file: past, caption: "", manner: "", madeAt: 5, count: 2, seconds: 30 }]);
  assert.deepEqual((await fs.readdir(store.samplesDir)).sort(), [raw, clean]);
  assert.deepEqual(await fs.readdir(store.voicesDir), [past]);
  await store.saveCharacter({ id: "a-1", name: "ミナ", samples: [{ ...sample, clean: null }] });
  assert.equal((await store.getCharacter("a-1")).samples[0].useClean, false);
  assert.deepEqual(await fs.readdir(store.samplesDir), [raw]);
  await store.deleteCharacter("a-1");
  assert.deepEqual(await fs.readdir(store.samplesDir), []);
  for (const bad of [{ file: "../a.wav" }, { clean: { ...sample.clean, file: "x" } }, { from: 10 }, { to: 21 }, { from: undefined }, { clean: { ...sample.clean, to: 30 } }]) {
    assert.throws(() => cleanCharacter({ name: "あ", samples: [{ ...sample, ...bad }] }), /声の素材/, JSON.stringify(bad));
  }
  assert.throws(() => cleanCharacter({ name: "あ", samples: Array(101).fill(sample) }), /100個/);
  assert.throws(() => store.samplePath("../a.wav"));
});
