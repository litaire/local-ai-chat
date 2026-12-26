import assert from "node:assert/strict";
import { test } from "node:test";
import { stripRecord } from "../src/main/echo.js";
import { compactUntil, currentSummary, formatSummary, listRequests, splitTranscript, transcript } from "../src/main/summary.js";

const user = (content, more) => ({ role: "user", content, ...more });
const reply = (content, more) => ({ role: "assistant", content, ...more });

test("アプリの記録を書き写した部分を除く", () => {
  assert.equal(stripRecord("（画像を作成しました。指示: 前の画像（青）の説明を書く）"), "");
  assert.equal(stripRecord("（画像を作成しました）\nできました"), "できました");
  assert.equal(stripRecord("（画像を作成しました。指示: 途中"), ""); // 書いている途中でも出さない
  assert.equal(stripRecord("画像を作成しましたか？（確認）"), "画像を作成しましたか？（確認）");
});

test("要約を文章にする。繰り返しと、指示の書き写しは除く", () => {
  assert.equal(formatSummary({ conditions: `予算は5万円。\n- 予算は5万円。後から変わったものは、新しいほうだけを書く`, progress: "宿を決めた", pending: "なし" }), "決まったこと・条件\n- 予算は5万円\n\nこれまでの内容\n- 宿を決めた");
  assert.equal(formatSummary({ conditions: "{'予算': '5万円', '人数': '2人'}", pending: "{'なし'}" }), "決まったこと・条件\n- 予算: 5万円\n- 人数: 2人");
  assert.equal(formatSummary({}), "");
  assert.equal(listRequests("前", [user("予算は\n5万円"), reply("はい")]), "前\n\nユーザーの発言（古い順）\n- 予算は 5万円");
});

test("会話の記録を作り、読める量に分ける", () => {
  const lines = transcript([user("質問", { attachments: [{ name: "a.txt", text: "秘密の中身" }] }), reply("答え"), reply("", { image: { prompt: "猫" } }), reply("（画像を作成しました）"), user("あ".repeat(9000))]);
  assert.deepEqual(lines.slice(0, 3), ["ユーザー: （添付: a.txt）質問", "AI: 答え", "作った画像: 猫"]);
  assert.equal(lines.length, 4);
  assert.ok(lines[3].length < 4100 && lines[3].includes("中略"));
  assert.deepEqual(splitTranscript(["aa", "bb", "ccccc"], 4, (t) => t.length), ["aa\n\nbb", "ccccc"]);
  assert.deepEqual(splitTranscript([], 4, (t) => t.length), []);
});

test("新しい発言を残して、ユーザーの発言の前までを要約する", () => {
  const messages = [user("1"), reply("2"), user("3"), reply("4"), user("5"), reply("6"), user("7")];
  assert.equal(compactUntil(messages, 0, 4, () => 1), 2);
  assert.equal(compactUntil(messages, 0, 3, () => 1), 4);
  assert.equal(compactUntil(messages, 0, 1, () => 1), 6); // 今回の入力は必ず残す
  assert.equal(compactUntil(messages, 4, 99, () => 1), 4);
});

test("要約した発言を消したら、引き継いだ分だけに戻す", () => {
  const messages = [user("1"), reply("2"), user("3")];
  const summary = { text: "新", base: "元", upTo: 2 };
  assert.equal(currentSummary({ summary, messages }), summary);
  assert.deepEqual(currentSummary({ summary, messages: messages.slice(0, 1) }), { text: "元", base: "元", upTo: 0 });
  assert.equal(currentSummary({ summary: { text: "新", upTo: 2 }, messages: messages.slice(0, 2) }), undefined);
  assert.equal(currentSummary({ messages }), undefined);
});
