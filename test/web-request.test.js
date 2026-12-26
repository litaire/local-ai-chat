import test from "node:test";
import assert from "node:assert/strict";
import { ASK_PLACE, chooseQuery, onlyAnnounces, searchRequest, withResults } from "../src/main/web-request.js";

const user = (content) => ({ role: "user", content });
const ai = (content, extra) => ({ role: "assistant", content, ...extra });
const kind = (text, options) => searchRequest([user(text)], options)?.kind ?? null;

test("調べものの依頼では必ず検索し、ほかでは検索しない", () => {
  for (const text of ["明日の天気を調べて", "東京の天気は？", "名古屋の気温を教えて"]) assert.equal(kind(text), "now", text);
  for (const text of ["鉄道のニュースを教えて", "AIの最新ニュース"]) assert.equal(kind(text), "news", text);
  for (const text of ["RX 9070 XTの価格を検索して", "この言葉を調べてほしい", "最新のiPhoneはどれ？"]) assert.equal(kind(text), "general", text);
  for (const text of ["こんにちは", "検索しないで答えて", "雨の日の天気の描写がある小説を書いて", "天気の話を英語に翻訳して", "何か話そう"]) assert.equal(kind(text), null, text);
  assert.equal(kind("フォルダの中のファイルを調べて", { hasFiles: true }), null);
  assert.equal(kind("明日の天気を調べて", { hasFiles: true }), "now");
});

test("聞き返しへの返事や、続きの質問でも検索する", () => {
  const asked = [user("明日の天気を調べて"), ai(ASK_PLACE), user("名古屋")];
  assert.deepEqual(searchRequest(asked), { kind: "now", local: "天気", day: "明日", askedPlace: true });
  assert.equal(searchRequest([user("明日の天気を調べて"), ai("天気を調べますか？"), user("はい")])?.local, "天気");
  const answered = [user("東京の天気は？"), ai("晴れです", { tools: [{ name: "web_search" }] })];
  assert.deepEqual(searchRequest([...answered, user("明後日は？")]), { kind: "now", local: "天気", day: "明後日", askedPlace: false });
  assert.equal(searchRequest([...answered, user("ありがとう")]), null);
  assert.equal(searchRequest([user("こんにちは"), ai("何か話しますか？"), user("はい")]), null);
});

test("予告だけの返事を見分ける", () => {
  for (const text of ["はい。調べます。", "分かりました。検索してみますね。", "少々お待ちください。", "調べてきます！"]) assert.equal(onlyAnnounces(text), true, text);
  for (const text of ["", "どこの天気を調べますか？", "明日の東京は晴れです。", `調べます。${"あ".repeat(130)}`]) assert.equal(onlyAnnounces(text), false, text);
});

test("地域は書かれているものだけを使い、わからなければ聞き返す", () => {
  const request = { kind: "now", local: "天気", day: "明日", askedPlace: false };
  const messages = [user("明日の天気を調べて")];
  assert.equal(chooseQuery(request, { place: "", query: "天気" }, messages, []), null);
  assert.equal(chooseQuery(request, { place: "東京", query: "東京 天気" }, messages, []), null); // モデルが作った地域
  assert.equal(chooseQuery(request, { place: "名古屋", query: "" }, messages, ["名古屋に住んでいる"]), "名古屋 天気 明日");
  assert.equal(chooseQuery({ ...request, askedPlace: true }, null, [...messages, ai(ASK_PLACE), user("福岡市です。")], []), "福岡市 天気 明日");
  const general = { kind: "general", local: null, day: "", askedPlace: false };
  assert.equal(chooseQuery(general, { place: "", query: "RX 9070 XT 価格" }, [user("x")], []), "RX 9070 XT 価格");
  assert.equal(chooseQuery(general, null, [user("RX 9070 XTの価格を調べて")], []), "RX 9070 XTの価格");
});

test("検索結果を質問に添える", () => {
  const text = withResults("明日は？", { results: [{ title: "題", url: "https://a.example/", text: "晴れ" }], page: { url: "https://a.example/", content: "本文" } });
  assert.match(text, /晴れ[\s\S]*本文[\s\S]*質問: 明日は？$/);
});
