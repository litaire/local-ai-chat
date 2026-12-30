import test from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { speakable, takeSentences } from "../src/main/speech-text.js";
import { shortenSilence, trimEdges } from "../src/main/silence.js";
import { SHAPE, toFeatures } from "../src/main/turn.js";
import { TurnJudge } from "../src/main/turn-judge.js";
import { Pace } from "../src/renderer/pace.js";
import { Reader, Talk } from "../src/renderer/voice.js";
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
    say({ type: "input_audio_buffer.speech_started", item_id: "a", audio_start_ms: 0 });
    say({ type: "conversation.item.input_audio_transcription.delta", item_id: "a", delta: "こん" });
    say({ type: "input_audio_buffer.speech_stopped", item_id: "a" });
    say({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "こんにちは" });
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
  assert.deepEqual(events, [{ kind: "start", item: "a" }, { kind: "partial", item: "a", text: "こん" }, { kind: "stop", item: "a" }, { kind: "text", item: "a", text: "こんにちは" }]);
  voice.hear(Buffer.from("終"));
  await until("end");
  assert.match(events.at(-1).error, /止まりました/);
  // 自分で終えたときは、知らせない
  voice.startListening();
  voice.stopListening();
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.equal(events.length, 5);
});

test("最初の文だけは、読点で区切って早く取り出す", () => {
  const eager = (text, options) => takeSentences(text, 0, { eager: true, ...options });
  assert.deepEqual(eager("お昼ごはんは、新"), { sentences: ["お昼ごはんは、"], next: 7, clause: true });
  assert.deepEqual(eager("お昼ごはんは、").sentences, []); // 続きがあるとわかるまで待つ
  assert.deepEqual(eager("うん、いいね").sentences, []); // 短すぎる
  assert.deepEqual(eager("うん、いいね、行こう").sentences, ["うん、いいね、"]);
  assert.deepEqual(eager("お昼ごはんは、パンにしよう。それで").sentences, ["お昼ごはんは、", "パンにしよう。"]);
  assert.deepEqual(eager("[お昼ごはんは、パン").sentences, []);
  assert.deepEqual(takeSentences("お昼ごはんは、新", 0).sentences, []);
});

test("音を、話し終わりを見分けるモデルの形にする", () => {
  const sound = Int16Array.from({ length: 16000 }, (_, i) => 8000 * Math.sin(2 * Math.PI * 1000 * i / 16000));
  const features = toFeatures(sound);
  assert.equal(features.length, SHAPE[1] * SHAPE[2]);
  const column = (frame) => Array.from({ length: SHAPE[1] }, (_, mel) => features[mel * SHAPE[2] + frame]);
  const loud = column(750);
  assert.equal(loud.indexOf(Math.max(...loud)), 26); // 1000Hz は、下から27番目
  assert.ok(Math.max(...column(300)) < Math.max(...loud) - 1); // 足りない分は、前に無音を足す
  assert.ok(toFeatures(new Int16Array(0)).every(Number.isFinite));
});

test("話し終わりを見分けられなければ、null を返す", async () => {
  const child = Object.assign(new EventEmitter(), { sent: [], postMessage(message) { this.sent.push(message); }, kill() {} });
  const judge = new TurnJudge({ fork: () => child, model: "m" });
  assert.equal(await judge.judge(Buffer.alloc(2)), null); // 動かしていない
  judge.start();
  const first = judge.judge(Buffer.alloc(2));
  child.emit("message", { id: child.sent.at(-1).id, done: 0.9 });
  assert.equal(await first, 0.9);
  const second = judge.judge(Buffer.alloc(2));
  child.emit("message", { id: child.sent.at(-1).id });
  assert.equal(await second, null);
  const third = judge.judge(Buffer.alloc(2));
  child.emit("exit");
  assert.equal(await third, null);
});

/** 会話の流れだけを試す。log に、呼ばれた順に残る。 */
function converse({ busy = () => false, talkPause = "medium" } = {}) {
  const log = [];
  const note = (name) => (value) => log.push(value === undefined || name === "commit" ? name : `${name}:${value}`);
  const talk = new Talk({
    api: { endTurn: async () => {}, stopListening: async () => {} }, settings: () => ({ talkPause, interrupt: true }), isBusy: busy,
    onInterrupt: note("interrupt"), onDuck: note("duck"), onDraft: note("draft"), onCommit: note("commit"), onDrop: note("drop"), onChange: () => {}, onEnd: () => {},
  });
  talk.active = true;
  const say = (item, kind, value) => talk.receive({ item, kind, ...(kind === "turn" ? { done: value } : { text: value }) });
  return { log, talk, say };
}

test("途切れたら返事を作り始め、話し終わりらしければすぐに、続きがありそうなら待ってから決める", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { log, say } = converse();
  const finish = (item, text, done) => { say(item, "start"); say(item, "partial", text); say(item, "stop"); if (done !== undefined) say(item, "turn", done); say(item, "text", text); };
  finish("a", "ねえ。", 0.95);
  assert.deepEqual(log, ["draft:ねえ。"]);
  t.mock.timers.tick(200);
  assert.deepEqual(log.splice(0), ["draft:ねえ。", "commit"]);
  finish("b", "明日なんだけど", 0.02);
  t.mock.timers.tick(1000);
  assert.deepEqual(log, ["draft:明日なんだけど"]);
  finish("c", "散歩に行こう。", 0.9); // 続きを話したら、作り直す
  t.mock.timers.tick(200);
  assert.deepEqual(log.splice(0), ["draft:明日なんだけど", "drop", "draft:明日なんだけど、散歩に行こう。", "commit"]);
  finish("d", "いいね。"); // 見分けられない
  t.mock.timers.tick(600);
  assert.equal(log.length, 1);
  t.mock.timers.tick(100);
  assert.deepEqual(log.splice(0), ["draft:いいね。", "commit"]);
});

test("前の文章が届く前に話し始めたら、続きを待つ。物音なら、作り始めた返事を使う", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { log, say } = converse();
  say("a", "start"); say("a", "stop"); say("a", "turn", 0.9);
  say("b", "start");
  say("a", "text", "あのね。");
  t.mock.timers.tick(5000);
  assert.deepEqual(log, []);
  say("b", "partial", "明日"); say("b", "stop"); say("b", "turn", 0.9); say("b", "text", "明日ひま？");
  assert.deepEqual(log.splice(0), ["draft:あのね。明日ひま？"]);
  say("c", "start");
  t.mock.timers.tick(5000);
  assert.deepEqual(log, []); // 音がしている間は、決めない
  say("c", "stop"); say("c", "text", "");
  t.mock.timers.tick(700);
  assert.deepEqual(log, ["commit"]);
});

test("返事の途中の音では音量を下げ、言葉とわかったら止める", () => {
  const { log, talk, say } = converse({ busy: () => true });
  say("a", "start"); say("a", "stop"); say("a", "text", "");
  assert.deepEqual(log.splice(0), ["duck:true", "duck:false"]);
  say("b", "start"); say("b", "partial", "待");
  assert.deepEqual(log.splice(0), ["duck:true", "interrupt"]);
  say("b", "stop"); say("b", "text", "待って");
  talk.end(); // 話した分は、送ってから終える
  assert.deepEqual(log.slice(-3), ["draft:待って", "commit", "duck:false"]);
});

test("遅いPCでは、話し終わるまで声を作らず、声が出る前に話しかけられたら作るのをやめる", async () => {
  const asked = [];
  const api = { speak: ({ text }) => { asked.push(text); return new Promise(() => {}); }, stopSpeaking: async () => { asked.push("止める"); } };
  const make = (speed) => Object.assign(new Reader({ api, onChange: () => {}, onError: assert.fail }), { speed });
  const settle = () => new Promise((resolve) => { setImmediate(resolve); });
  const slow = make(0.5);
  slow.begin("返事", { file: "a" });
  slow.hold();
  slow.feed("返事", "お昼ごはんは、パンにしよう。それで");
  await settle();
  assert.deepEqual(asked, []);
  slow.release();
  await settle();
  assert.deepEqual(asked.splice(0), ["お昼ごはんは、パンにしよう。"]);
  slow.duck(true);
  slow.feed("返事", "お昼ごはんは、パンにしよう。それでいい？", true);
  assert.deepEqual(asked.splice(0), ["止める"]);
  slow.duck(false); // 物音だった
  assert.deepEqual(asked.splice(0), ["止める", "お昼ごはんは、パンにしよう。", "それでいい？"]);
  const quick = make(4);
  quick.begin("返事", { file: "a" });
  quick.hold();
  quick.feed("返事", "お昼ごはんは、パンに");
  quick.duck(true);
  assert.deepEqual(asked, ["お昼ごはんは、"]);
});
