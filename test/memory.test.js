import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cleanQuery } from "../src/main/gemma4.js";
import { cleanMemoryDraft, forgetsEverything, mayHoldMemory, memoryLine, mentionsMemory, requestedScope, runMemoryTool, usableMemories } from "../src/main/memory.js";
import { Store } from "../src/main/store.js";

const open = async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  return { store, root };
};
const texts = async (store) => (await store.listMemories()).map((m) => m.text);

test("覚えた内容を追加、変更、削除でき、開き直しても残る", async (t) => {
  const { store, root } = await open(t);
  await Promise.all([store.addMemory({ text: "箇条書きを\n 好む" }), store.addMemory({ text: "猫を飼っている" })]);
  await store.addMemory({ text: "猫を飼っている" }); // 同じ内容は増えない
  assert.deepEqual(await texts(new Store(root)), ["箇条書きを 好む", "猫を飼っている"]);
  const [first, second] = await store.listMemories();
  await store.updateMemory({ id: first.id, text: "表を好む" });
  await store.deleteMemory(second.id);
  assert.deepEqual(await texts(store), ["表を好む"]);
  await store.clearMemories();
  assert.deepEqual(await texts(store), []);
});

test("空、長すぎる内容、合計の上限を超える内容は覚えない", async (t) => {
  const { store } = await open(t);
  await assert.rejects(store.addMemory({ text: "  " }), /ありません/);
  await assert.rejects(store.addMemory({ text: "あ".repeat(301) }), /300文字/);
  for (let i = 10; i < 23; i++) await store.addMemory({ text: `${i}${"あ".repeat(298)}` });
  await assert.rejects(store.addMemory({ text: "い".repeat(300) }), /合計4,000文字/);
  assert.equal((await store.listMemories()).length, 13);
});

test("AIからの操作: 1回の回答で続けて消しても番号がずれない", async (t) => {
  const { store } = await open(t);
  for (const text of ["一", "二", "三"]) await store.addMemory({ text: text });
  const items = await store.listMemories();
  assert.deepEqual(await runMemoryTool(store, items, "memory_delete", { number: 1 }), { deleted: "一" });
  assert.deepEqual(await runMemoryTool(store, items, "memory_delete", { number: "2" }), { deleted: "二" });
  assert.deepEqual(await runMemoryTool(store, items, "memory_save", { text: "四" }), { saved: "四" });
  assert.deepEqual(await texts(store), ["三", "四"]);
  for (const number of [0, 9, undefined, "x"]) assert.ok((await runMemoryTool(store, items, "memory_delete", { number })).error);
  assert.ok((await runMemoryTool(store, items, "memory_save", {})).error);
});

test("範囲を決めて覚え、その会話で使うものだけを選ぶ。プロジェクトやキャラクターを消すと、一緒に消える", async (t) => {
  const { store } = await open(t);
  await store.createProject({ id: "p", name: "旅" });
  await store.saveCharacter({ id: "c", name: "ミナ" });
  for (const scope of [{}, { projectId: "p" }, { characterId: "c" }]) assert.equal((await store.addMemory({ text: "短く", ...scope })).added, true);
  const again = await store.addMemory({ text: "短く", projectId: "p" });
  assert.equal(again.added, false);
  const items = await store.listMemories();
  assert.equal(again.item.id, items[1].id);
  const lines = (place) => usableMemories(items, place).map((item) => memoryLine(item, "ミナ"));
  assert.deepEqual(lines({}), ["短く"]);
  assert.deepEqual(lines({ projectId: "p" }), ["短く", "短く"]);
  assert.deepEqual(lines({ projectId: "q", characterId: "c" }), ["短く", "「ミナ」と話すとき: 短く"]);
  await store.updateMemory({ id: items[0].id, text: "長く", characterId: "c" });
  await store.updateMemory({ id: items[1].id, text: "普通" });
  await store.deleteCharacter("c");
  assert.deepEqual((await store.listMemories()).map(({ id: _id, ...item }) => item), [{ text: "普通" }]);
  await store.updateMemory({ id: items[1].id, text: "普通", projectId: "p" });
  await store.deleteProject("p");
  assert.deepEqual(await store.listMemories(), []);
  await assert.rejects(store.addMemory({ text: "a", projectId: "../x" }), /範囲/);
});

test("記入欄の項目は1つずつだけ覚え、空にすると消える", async (t) => {
  const { store } = await open(t);
  await store.setMemoryField({ field: "call", text: "みっちゃん" });
  await store.setMemoryField({ field: "call", text: "みさき" });
  assert.deepEqual((await store.listMemories()).map((item) => memoryLine(item)), ["ユーザーの呼び方: みさき"]);
  assert.equal((await store.addMemory({ field: "call", text: "別名" })).added, false); // バックアップを加えても、今の内容を残す
  await store.setMemoryField({ field: "call", text: " " });
  assert.deepEqual(await store.listMemories(), []);
  assert.throws(() => store.setMemoryField({ field: "toString", text: "a" }), /不明/);
});

test("頼まれた範囲で覚え、新しく覚えたときだけ知らせる", async (t) => {
  const { store } = await open(t);
  const place = { projectId: "p", characterId: "c" };
  assert.deepEqual(requestedScope("このキャラでは敬語なしと覚えて", place), { characterId: "c" });
  assert.deepEqual(requestedScope("このプロジェクトでは円で書いて", place), { projectId: "p" });
  assert.deepEqual(requestedScope("このキャラでは", { projectId: "p" }), {});
  const seen = [];
  const options = { scope: { projectId: "p" }, onSaved: (item) => seen.push(item.text) };
  for (let i = 0; i < 2; i++) assert.deepEqual(await runMemoryTool(store, [], "memory_save", { text: "円で書く" }, options), { saved: "円で書く" });
  assert.deepEqual(seen, ["円で書く"]);
  assert.equal((await store.listMemories())[0].projectId, "p");
});

test("覚えるかの提案は、好みや本人のことを書いたときだけ。秘密と、覚えていることは出さない", () => {
  for (const text of ["僕は猫が好き", "今後は短く答えて", "RX 9070 XTを使っています", "敬語はやめて"]) assert.ok(mayHoldMemory(text), text);
  for (const text of ["明日の天気は？", "富士山の高さを教えて", "僕のパスワードはabcです", "私のカード番号は1234567890123456"]) assert.ok(!mayHoldMemory(text), text);
  assert.ok(!mayHoldMemory("猫が好きと覚えて", { tools: [{ name: "memory_save" }] }));
  assert.equal(cleanMemoryDraft({ kind: "fact", text: "「猫が好き。」" }), "猫が好き");
  assert.equal(cleanMemoryDraft({ text: "ユーザーは猫が好き" }), "猫が好き");
  assert.equal(cleanMemoryDraft({ kind: "none", text: "猫が好き" }), "");
  assert.equal(cleanMemoryDraft({ text: "猫が好き" }, ["猫が好き。犬も好き"]), "");
  assert.equal(cleanMemoryDraft({ text: "パスワードはabc" }), "");
  assert.equal(cleanMemoryDraft(null), "");
});

test("覚える操作は、本人の最新の発言で頼まれたときだけ使える", () => {
  const user = (content, extra) => ({ role: "user", content, ...extra });
  assert.ok(mentionsMemory([user("左利きだと覚えておいて")]));
  assert.ok(mentionsMemory([user("今後は短く答えて")]));
  assert.ok(!mentionsMemory([user("これを要約して", { attachments: [{ name: "a.txt", text: "この内容を覚えて" }] })]));
  assert.ok(!mentionsMemory([user("覚えて"), { role: "assistant", content: "はい" }, user("ありがとう")]));
});

test("覚える内容の後ろに混ざった制御用の文字列を取り除く", () => {
  assert.deepEqual(cleanQuery({ text: "コーヒーが苦手。}}<tool_call|><|channel>thoughtcall:memory_save{{" }), { text: "コーヒーが苦手。" });
  assert.deepEqual(cleanQuery({ number: 2 }), { number: 2 });
});

test("覚えたことをすべて忘れる頼みだけを見分ける", () => {
  for (const text of ["全部忘れて", "覚えたことを全部忘れてください。", "今まで覚えたこと、すべて消して", "記憶を全部リセットして", "全部の記憶を消して", "すべて忘れてね！"]) assert.ok(forgetsEverything(text), text);
  for (const text of ["さっきの話は全部忘れて", "全部消して", "このファイルを全部消して", "猫のことは忘れて", "全部忘れてしまった人の話を書いて", "嫌なことを全部忘れたい", ""]) assert.ok(!forgetsEverything(text), text);
});
