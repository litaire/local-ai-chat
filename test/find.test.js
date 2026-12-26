import test from "node:test";
import assert from "node:assert/strict";
import { findRanges } from "../src/renderer/find.js";

const words = (text, query) => findRanges(text, query).map(([start, end]) => text.slice(start, end));

test("大文字と小文字、全角と半角を区別せずに、元の文の場所を返す", () => {
  assert.deepEqual(words("Tokyo、ＴＯＫＹＯ、tokyo", "tokyo"), ["Tokyo", "ＴＯＫＹＯ", "tokyo"]);
  assert.deepEqual(words("ガイドとｶﾞｲﾄﾞ", "ガイド"), ["ガイド", "ｶﾞｲﾄﾞ"]);
  assert.deepEqual(words("１２３円と123円", "123円"), ["１２３円", "123円"]);
  assert.deepEqual(words("😀犬と😀犬", "犬"), ["犬", "犬"]);
  assert.deepEqual(findRanges("ああああ", "ああ"), [[0, 2], [2, 4]]);
});

test("濁点のある文字や、ひらがなとカタカナは、別の文字として扱う", () => {
  assert.deepEqual(findRanges("がぎぱ", "か"), []);
  assert.deepEqual(findRanges("ねこ", "ネコ"), []);
  assert.deepEqual(words("がか", "か"), ["か"]);
});

test("探す言葉がないとき、記号、1文字が複数に分かれる文字", () => {
  assert.deepEqual(findRanges("文章", ""), []);
  assert.deepEqual(words("a.b*c a.b", "a.b"), ["a.b", "a.b"]);
  assert.deepEqual(words("10㌔走る", "㌔"), ["㌔"]);
  assert.deepEqual(findRanges("10㌔走る", "ロ"), []);
});
