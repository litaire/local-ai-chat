import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { SHAPE, resample, segmentStarts, separate } from "../src/main/separate.js";
import { Separator } from "../src/main/separator.js";
import { SEPARATE_FILE, VOICE_MODELS } from "../src/main/voice-models.js";

const tone = (hz, rate, seconds, level = 0.5) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => level * Math.sin(2 * Math.PI * hz * i / rate));
const toPcm = (samples) => Int16Array.from(samples, (value) => Math.round(value * 32768));
const largest = (samples) => samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);

test("音の細かさを変えても、音は変わらない", () => {
  const changed = resample(tone(1000, 48000, 0.5), 48000, 44100);
  const expected = tone(1000, 44100, 0.5);
  assert.equal(changed.length, expected.length);
  assert.ok(largest(changed.map((value, i) => value - expected[i]).slice(100, -100)) < 0.002);
  // 新しい細かさで表せない高い音は、別の音にならずに消える
  assert.ok(largest(resample(tone(23500, 48000, 0.5), 48000, 44100).slice(100, -100)) < 0.01);
});

test("区切りは重なり合い、音の終わりまで届く", () => {
  const seconds = (length) => segmentStarts(length * 44100).map((start) => start / 44100);
  assert.deepEqual(seconds(5), [0]);
  assert.deepEqual(seconds(8), [0]);
  assert.deepEqual(seconds(20).map((start) => Math.round(start * 10) / 10), [0, 7.2, 12]);
  assert.deepEqual(seconds(8.1).map((start) => Math.round(start * 10) / 10), [0, 0.1]);
});

test("モデルが何も変えなければ、元の音に戻る", async () => {
  const pcm = toPcm(tone(440, 48000, 9.3).map((value, i) => value + 0.2 * Math.sin(i / 3)));
  const progress = [];
  const same = await separate(pcm, 48000, async (spectrum) => {
    assert.equal(spectrum.length, SHAPE.reduce((a, b) => a * b));
    return spectrum;
  }, (value) => progress.push(value));
  assert.equal(same.length, pcm.length);
  assert.deepEqual(progress, [0.5, 1]);
  assert.ok(largest(same.map((value, i) => value - pcm[i]).slice(200, -200)) < 60);
  assert.equal(largest(await separate(pcm, 48000, async (spectrum) => spectrum.fill(0))), 0);
});

class FakeProcess extends EventEmitter {
  sent = [];
  killed = false;
  postMessage(message) { this.sent.push(message); }
  kill() { this.killed = true; }
}

test("取り除く処理は1つずつ動かし、終わるたびにプロセスを片付ける", async () => {
  const children = [];
  const separator = new Separator(() => children[children.push(new FakeProcess()) - 1]);
  const progress = [];
  const start = () => separator.run({ model: "m.onnx", pcm: new Uint8Array(2), rate: 48000, onProgress: (value) => progress.push(value) });

  const done = start();
  assert.throws(start, /途中です/);
  children[0].emit("message", { progress: 0.5 });
  children[0].emit("message", { pcm: new Uint8Array([1, 2]) });
  assert.deepEqual(await done, new Uint8Array([1, 2]));
  assert.deepEqual(progress, [0.5]);

  const cancelled = start();
  separator.cancel();
  assert.equal(await cancelled, null);

  const failed = start();
  children[2].emit("message", { error: "読めない" });
  await assert.rejects(failed, /読めない/);
  const crashed = start();
  children[3].emit("exit", 1);
  await assert.rejects(crashed, /メモリが足りない/);
  assert.ok(children.every((child) => child.killed));
  separator.cancel(); // 動いていなければ、何もしない
});

test("BGMの除去のモデルは、声の会話とは別に入れる", () => {
  assert.deepEqual(VOICE_MODELS.map(({ id }) => id), ["voice", "separate"]);
  assert.deepEqual(VOICE_MODELS[1].files, [SEPARATE_FILE]);
  assert.match(SEPARATE_FILE.url, /\/resolve\/[0-9a-f]{40}\//);
});
