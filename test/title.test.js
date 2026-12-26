import assert from "node:assert/strict";
import { test } from "node:test";
import { imageRequests } from "../src/main/image-plan.js";
import { cleanTitle, titleQuestion } from "../src/main/title.js";

const user = (content, more) => ({ role: "user", content, ...more });

test("題を付けるための内容を、チャットと画像で作り分ける", () => {
  assert.equal(titleQuestion({ kind: "chat", messages: [{ role: "assistant", content: "いらっしゃい", greeting: true }, user("明日の天気は？"), { role: "assistant", content: "晴れです" }] }), "ユーザー: 明日の天気は？\nAIの返答: 晴れです");
  assert.equal(titleQuestion({ kind: "image", messages: [user("猫"), { role: "assistant", content: "", image: {} }, user("まとめて", { ask: true })] }), "画像の指示: 猫");
  const long = titleQuestion({ kind: "chat", messages: Array.from({ length: 9 }, (_, i) => user(`${i}${"あ".repeat(500)}`)) });
  assert.deepEqual(long.split("\n").map((line) => line.slice(0, 7)), [0, 1, 2, 7, 8].map((i) => `ユーザー: ${i}`));
  assert.ok(long.length < 2200);
  assert.equal(titleQuestion({ kind: "chat", messages: [] }), "");
});

test("モデルの答えから、題だけを取り出す", () => {
  assert.equal(cleanTitle("題: 「明日の天気」。\n説明"), "明日の天気");
  assert.equal(cleanTitle("Trip plan for Kyoto"), "Trip plan for Kyoto");
  assert.equal(cleanTitle("あ".repeat(31)), "");
  assert.equal(cleanTitle(undefined), "");
});

test("新しく作った画像が前の依頼を引き継がなくても、まとめるときは、この会話のすべてを使う", () => {
  const made = (file, requests, more) => ({ role: "assistant", content: "", imageSize: "square", image: { file, prompt: requests.at(-1), requests, ...more } });
  const messages = [user("猫"), made("a", ["猫"]), user("赤い帽子"), made("b", ["赤い帽子"]), user("夜に"), made("c", ["赤い帽子", "夜に"])];
  assert.deepEqual(imageRequests(messages), ["猫", "赤い帽子", "夜に"]);
  assert.deepEqual(imageRequests(messages, messages[5].image), ["赤い帽子", "夜に"]); // 直す画像を選んでいるとき
  assert.deepEqual(imageRequests([...messages, made("d", ["猫", "犬の絵"], { whole: 1 })]), ["犬の絵"]);
});
