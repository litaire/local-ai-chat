import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { speakable, takeSentences } from "../src/main/speech-text.js";
import { shortenSilence, trimEdges } from "../src/main/silence.js";
import { Pace } from "../src/renderer/pace.js";
import { Voice, fitsGpu, fromWav, toWav } from "../src/main/voice.js";

test("記号や、読んでも伝わらないものを除いて読む", () => {
  assert.equal(speakable("# 見出し\n- **大事**な`点`です😊"), "見出し\n大事な点です");
  assert.equal(speakable("[公式](https://example.com/a_(b))を見てね。https://example.com/x"), "公式を見てね。");
  assert.equal(speakable("前\n```js\nconst a = 1;\n```\n後"), "前\n後");
  assert.equal(speakable("| 名前 | 値 |\n|---|---|\n| 犬 | 3 |"), "名前、値\n犬、3");
  assert.equal(speakable("うれしい（笑）[whisper]ひみつ<laugh>"), "うれしいwhisperひみつ");
  assert.equal(speakable("I like Node.js です"), "I like Node.jsです");
});

test("書いている途中の返事から、書き終わった文だけを取り出す", () => {
  const reply = "「こんにちは！」今日は晴れですね。散歩に行き";
  const first = takeSentences(reply, 0);
  assert.deepEqual(first.sentences, ["「こんにちは！」", "今日は晴れですね。"]);
  assert.deepEqual(takeSentences(reply, first.next).sentences, []);
  assert.deepEqual(takeSentences(`${reply}ませんか`, first.next, { final: true }).sentences, ["散歩に行きませんか"]);
  assert.deepEqual(takeSentences("そうですね。", 0).sentences, []); // 続きの記号を待つ
  // 1文字ずつ届いても、まとめて渡しても、同じ文になる
  const text = "はい。\n```\na。b。\n```\n次です！！（笑）\n- 一つ目\n- 二つ目。終わり";
  const spoken = [];
  let from = 0;
  for (let end = 1; end <= text.length; end++) {
    const { sentences, next } = takeSentences(text.slice(0, end), from, { final: end === text.length });
    spoken.push(...sentences);
    from = next;
  }
  assert.deepEqual(spoken, ["はい。", "次です！！", "一つ目", "二つ目。", "終わり"]);
  const long = takeSentences(`${"とても長い文、".repeat(40)}です。`, 0, { final: true }).sentences;
  assert.ok(long.length > 2 && long.every((part) => part.length <= 120));
});

test("VRAMに余裕があるときだけ、読み上げをGPUで動かす", () => {
  const gpu = { gpu: "vulkan", vramBytes: 16e9, vramFreeBytes: 6e9, loaded: true };
  assert.equal(fitsGpu(gpu, 7e9), true);
  assert.equal(fitsGpu({ ...gpu, vramFreeBytes: 2e9 }, 7e9), false);
  assert.equal(fitsGpu({ ...gpu, vramFreeBytes: 15e9, loaded: false }, 7e9), true);
  assert.equal(fitsGpu({ ...gpu, vramFreeBytes: 15e9, loaded: false }, 12e9), false);
  assert.equal(fitsGpu({ ...gpu, vramFreeBytes: 9e9, loaded: false }, 7e9), false); // ほかのアプリが使っている
  assert.equal(fitsGpu({ ...gpu, vramFreeBytes: 9e9, loaded: false, loading: true }, 7e9), true);
  assert.equal(fitsGpu({ gpu: null }, 0), false);
});

test("WAVの形にする", () => {
  const wav = toWav(Buffer.alloc(8), 48000);
  assert.deepEqual(fromWav(toWav(Buffer.from([1, 2]), 44100)), { pcm: Buffer.from([1, 2]), rate: 44100 });
  assert.throws(() => fromWav(Buffer.from("x")), /壊れて/);
  assert.deepEqual([wav.length, wav.readUInt32LE(4), wav.readUInt32LE(24), wav.readUInt32LE(40)], [52, 44, 48000, 8]);
});

/** 大きさと秒数の並びから、音を作る。 */
const tone = (...parts) => Buffer.concat(parts.map(([level, seconds]) => Buffer.from(new Int16Array(Math.round(seconds * 48000)).fill(level).buffer)));
const seconds = (pcm) => pcm.length / 96000;

test("素材の長い無音だけを詰める", () => {
  const sound = tone([0, 1], [5000, 1], [0, 0.2], [5000, 1], [20, 2], [5000, 1], [0, 1]);
  assert.equal(seconds(shortenSilence(sound, 48000)).toFixed(2), "3.80"); // 声3秒、短い間0.2秒、詰めた間0.3秒、両端0.15秒ずつ
  const loud = tone([5000, 1], [1000, 2], [5000, 1]); // 後ろで音が鳴り続けている
  assert.deepEqual(shortenSilence(loud, 48000), loud);
  assert.equal(seconds(shortenSilence(tone([0, 2]), 48000)), 2);
});

test("読み上げの前後の無音を除き、途中の間は残す", () => {
  const sound = tone([0, 0.3], [5000, 0.5], [0, 0.6], [5000, 0.5], [0, 0.4]);
  for (const size of [sound.length, 48000, 9602]) { // 区切り方が違っても、同じ音になる
    const heard = [];
    const edges = trimEdges(48000, (pcm) => heard.push(pcm));
    for (let at = 0; at < sound.length; at += size) edges.push(sound.subarray(at, at + size));
    edges.end();
    assert.ok(Math.abs(seconds(Buffer.concat(heard)) - 1.7) < 0.021, `${size}: ${seconds(Buffer.concat(heard))}`);
  }
});

test("音が届くのが遅い文は、最後まで届くのを待つ", () => {
  const pace = (...sounds) => { const p = new Pace(); return sounds.map(([length, at]) => p.add(length, at)); };
  assert.deepEqual(pace([0.5, 1], [1, 1.1], [1, 5]), [false, true, true]);
  assert.deepEqual(pace([0.5, 1], [1, 3], [1, 5]), [false, false, false]);
  assert.deepEqual(pace([0.5, 1], [1, 2], [2, 2.5]), [false, false, true]);
});

/** speech の代わり。どう起動されたかを log に残す。 */
const FAKE = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(__dirname + "/log", JSON.stringify(args) + "\\n");
const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
if (args[0] === "voice") {
  if (fs.readFileSync(args[2]).length < 1000) process.exit(1);
  fs.writeFileSync(args.at(-1), "GGUF");
} else if (args[0] === "worker") {
  if (args.includes("auto") && fs.existsSync(__dirname + "/no-gpu")) process.exit(1);
  say({ type: "ready" });
  let waiting = null;
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { type, id, text, voice } = JSON.parse(line);
    fs.appendFileSync(__dirname + "/log", JSON.stringify([type, text ?? "", voice ?? ""]) + "\\n");
    if (type === "cancel") { if (waiting === id) say({ type: "cancelled", id }); return; }
    if (type === "add_voice") return say({ type: "voice", id });
    if (text === "だめ") return say({ type: "error", id, error: { message: "x" } });
    say({ type: "chunk", id, pcm: Buffer.alloc(48000, text).toString("base64") });
    if (text === "待つ") waiting = id;
    else say({ type: "done", id });
  });
} else {
  process.stdin.once("data", () => {
    say({ type: "input_audio_buffer.speech_started" });
    say({ type: "conversation.item.input_audio_transcription.delta", delta: "こん" });
    say({ type: "conversation.item.input_audio_transcription.completed", transcript: "こんにちは" });
  }).on("data", (data) => { if (data.toString() === "終") process.exit(1); });
}
`;

async function open(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  const exe = path.join(root, "speech.cjs");
  await fs.writeFile(exe, FAKE, { mode: 0o755 });
  const voice = new Voice({ exe, modelsDir: root, voicesDir: path.join(root, "voices"), chooseDevice: async () => "gpu", ...options });
  t.after(async () => {
    voice.dispose();
    await fs.rm(root, { recursive: true });
  });
  return { root, voice, log: async () => (await fs.readFile(path.join(root, "log"), "utf8")).trim().split("\n").map((line) => JSON.parse(line)) };
}
const skip = process.platform === "win32" && "実行できる形の模擬を作れない";

test("頼んだ順に読み、止めたら残りは読まない。失敗しても次を読める", { skip }, async (t) => {
  const { voice, log, root } = await open(t);
  const file = path.join(root, "a.gguf");
  const heard = [];
  await Promise.all(["一", "二"].map((text) => voice.speak({ voiceFile: file, text }, (pcm) => heard.push(pcm.subarray(0, 3).toString()))));
  assert.deepEqual(heard, ["一", "二"]);
  await assert.rejects(voice.speak({ voiceFile: file, text: "だめ" }, () => {}), /作れませんでした/);
  let started;
  const sounding = new Promise((resolve) => { started = resolve; });
  const stopped = [voice.speak({ voiceFile: file, text: "待つ" }, started), voice.speak({ voiceFile: file, text: "読まない" }, () => {})];
  await sounding;
  voice.stopSpeaking();
  assert.deepEqual((await Promise.all(stopped)).map(({ cancelled }) => cancelled), [true, true]);
  await voice.speak({ voiceFile: file, text: "三" }, () => {});
  const lines = await log();
  assert.equal(lines.filter(([type]) => type === "worker").length, 1); // モデルは読み込んだまま
  assert.equal(lines.filter(([type]) => type === "add_voice").length, 1);
  assert.deepEqual(lines.filter(([type]) => type === "synthesize").map(([, text]) => text), ["一", "二", "だめ", "待つ", "三"]);
  await voice.unload();
  await voice.speak({ voiceFile: file, text: "四" }, () => {});
  assert.equal((await log()).filter(([type]) => type === "worker").length, 2);
});

test("GPUで動かなければ、CPUに切り替えて読む", { skip }, async (t) => {
  const { voice, log, root } = await open(t);
  await fs.writeFile(path.join(root, "no-gpu"), "");
  let slow = 0;
  voice.on("slow", () => { slow++; });
  let chunks = 0;
  await voice.speak({ text: "一" }, () => { chunks++; });
  await voice.unload();
  await voice.speak({ text: "二" }, () => { chunks++; });
  assert.deepEqual([slow, chunks], [1, 2]);
  assert.deepEqual((await log()).filter(([type]) => type === "worker").map((args) => args[3]), ["auto", "cpu", "cpu"]);
});

test("プログラムを起動できなければ、理由を伝える", async (t) => {
  const { voice } = await open(t, { exe: path.join(os.tmpdir(), "ない", "speech"), chooseDevice: async () => "cpu" });
  await assert.rejects(voice.speak({ text: "一" }, () => {}), /起動できません/);
});

test("素材をつないで声を作り、渡した音のファイルは残さない", { skip }, async (t) => {
  const { voice, root, log } = await open(t);
  const sound = (seconds) => ({ pcm: Buffer.alloc(16000 * 2 * seconds), rate: 16000 });
  await assert.rejects(voice.voiceFromSamples([sound(4)]), /5秒以上/);
  await assert.rejects(voice.voiceFromSamples([sound(100), sound(21)]), /120秒まで/);
  const files = [await voice.voiceFromSamples([sound(6), sound(4), sound(20)]), await voice.voiceFromCaption("明るい声")];
  assert.deepEqual((await fs.readdir(path.join(root, "voices"))).sort(), files.sort());
  const [args] = (await log()).filter(([type]) => type === "voice");
  assert.deepEqual(args.slice(2).map((name) => path.basename(name)), [...[0, 1, 2].map((i) => `${path.basename(args.at(-1))}.${i}.wav`), path.basename(args.at(-1))]);
});

test("聞き取った内容を知らせ、途中で落ちたら終わりを知らせる", { skip }, async (t) => {
  const { voice } = await open(t);
  const events = [];
  const until = (kind) => new Promise((resolve) => { voice.on("heard", (event) => { if (event.kind === kind) resolve(); }); });
  voice.on("heard", (event) => events.push(event));
  voice.startListening();
  voice.hear(Buffer.from("音"));
  await until("text");
  assert.deepEqual(events, [{ kind: "start" }, { kind: "partial", text: "こん" }, { kind: "text", text: "こんにちは" }]);
  voice.hear(Buffer.from("終"));
  await until("end");
  assert.match(events.at(-1).error, /止まりました/);
  // 自分で終えたときは、知らせない
  voice.startListening();
  voice.stopListening();
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.equal(events.length, 4);
});
