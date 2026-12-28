import test from "node:test";
import assert from "node:assert/strict";
import { fitRange, isAudible, soundRange, waveform } from "../src/renderer/sample.js";

const RATE = 1000;
/** [秒, 大きさ] の並びから音を作る。 */
const sound = (...parts) => Int16Array.from(parts.flatMap(([seconds, level]) => Array.from({ length: seconds * RATE }, (_, i) => (i % 2 ? level : -level))));

test("前後の無音を除いた範囲を選ぶ", () => {
  assert.deepEqual(soundRange(sound([3, 0], [4, 8000], [1, 0], [2, 5000], [5, 20]), RATE), { from: 2.8, to: 10.2 });
  assert.deepEqual(soundRange(sound([6, 8000]), RATE), { from: 0, to: 6 });
  assert.equal(soundRange(sound([6, 20]), RATE), null);
  assert.equal(soundRange(new Int16Array(0), RATE), null);
  assert.deepEqual([isAudible(sound([1, 20])), isAudible(sound([1, 0], [1, 8000]))], [false, true]);
});

test("波形は、一番大きい音に合わせる", () => {
  assert.deepEqual(waveform(sound([1, 0], [1, 1000], [2, 2000]), 4), [0, 0.5, 1, 1]);
  assert.deepEqual(waveform(sound([1, 0]), 2), [0, 0]);
});

test("範囲は、短くなりすぎず、録音からはみ出さない", () => {
  const limits = { seconds: 30, min: 5 };
  assert.deepEqual(fitRange({ from: 10, to: 20 }, "from", limits), { from: 10, to: 20 });
  assert.deepEqual(fitRange({ from: 18, to: 20 }, "from", limits), { from: 18, to: 23 });
  assert.deepEqual(fitRange({ from: 29, to: 30 }, "from", limits), { from: 25, to: 30 });
  assert.deepEqual(fitRange({ from: 10, to: 12 }, "to", limits), { from: 7, to: 12 });
  assert.deepEqual(fitRange({ from: 3, to: 1 }, "to", limits), { from: 0, to: 5 });
  assert.deepEqual(fitRange({ from: 3, to: 40 }, "to", limits), { from: 3, to: 30 });
});
