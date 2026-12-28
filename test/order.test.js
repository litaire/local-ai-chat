import test from "node:test";
import assert from "node:assert/strict";
import { groupByDay } from "../src/renderer/order.js";

const at = (day, hour = 12) => new Date(2026, 11, day, hour).getTime();
const labels = (days, now) => groupByDay(days.map((day) => ({ updatedAt: at(day) })), now).map(({ label, items }) => [label, items.length]);

test("チャットを、最後に話した日で分ける。週は月曜から", () => {
  assert.deepEqual(labels([31, 30, 29, 28, 27], at(31)), [["今日", 1], ["昨日", 1], ["今週", 2], ["それ以前", 1]]); // 2026年12月31日は木曜
  assert.deepEqual(labels([28, 27, 26], at(28)), [["今日", 1], ["昨日", 1], ["それ以前", 1]]); // 月曜
  assert.deepEqual(labels([27, 21, 20], at(27)), [["今日", 1], ["今週", 1], ["それ以前", 1]]); // 日曜
  assert.deepEqual(groupByDay([{ updatedAt: at(28, 0) }, { updatedAt: at(28, 0) - 1 }], at(28)).map(({ label }) => label), ["今日", "昨日"]);
  assert.deepEqual(groupByDay([]), []);
});
