// 声の会話の流れと、待ち時間の画面テスト。声は本物の speech とモデルで動かし、マイクには音声ファイルを流す。
// 使い方: LOCALCHAT_SPEECH_DIR=speechのあるフォルダ LOCALCHAT_TURN_DIR=smart-turn.onnxのあるフォルダ xvfb-run -a node test/e2e-talk.js 声のモデルのフォルダ 言い終えた声.wav 言いかけの声.wav [会話用のモデル.gguf]
// 声は48kHz、16ビット、1チャンネル。会話用のモデルを渡さなければ、返事は模擬。FAST_SPEAK=1 なら、読み上げを、GPUで動かしたときのような速さの模擬にする
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { VOICE_MODELS } from "../src/main/voice-models.js";
import { Voice, fromWav, toWav } from "../src/main/voice.js";

const fast = Boolean(process.env.FAST_SPEAK);
const [modelsDir, whole, partial, model] = process.argv.slice(2);
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
for (const dir of ["models", "characters", "voice-models", "voices"]) await fs.mkdir(path.join(dataDir, dir));
const write = (name, value) => fs.writeFile(path.join(dataDir, name), JSON.stringify(value));
const modelFile = model ? path.basename(model) : "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf";
if (model) await fs.symlink(path.resolve(model), path.join(dataDir, "models", modelFile));
else await fs.writeFile(path.join(dataDir, "models", modelFile), "");
for (const { name } of VOICE_MODELS[0].files) await fs.symlink(path.resolve(modelsDir, name), path.join(dataDir, "voice-models", name));
const sounds = await Promise.all([whole, partial].map(async (file) => fromWav(await fs.readFile(file)).pcm));
const maker = new Voice({ exe: path.join(process.env.LOCALCHAT_SPEECH_DIR, "speech"), modelsDir, voicesDir: path.join(dataDir, "voices"), chooseDevice: async () => "cpu" });
const file = await maker.voiceFromSamples([{ pcm: Buffer.concat([sounds[0], sounds[1], sounds[0]]), rate: 48000 }]);
await write("characters/c1.json", { id: "c1", name: "ミナ", personality: "喫茶店の店員。短く答える", createdAt: 1, voice: { file, caption: "", manner: "" } });
await write("settings.json", { webExplained: true, browserExplained: true, modelFile, talkOnStart: true, talkCharacter: "c1" });
// 言い終えた文、長い間、言いかけ、1秒の間、続きの文、長い間、言いかけたまま
const silence = (seconds) => Buffer.alloc(seconds * 96000);
const microphone = path.join(dataDir, "microphone.wav");
await fs.writeFile(microphone, toWav(Buffer.concat([silence(12), sounds[0], silence(30), sounds[1], silence(1), sounds[0], silence(20), sounds[1], silence(40)]), 48000));

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_NO_TITLES: "1" };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${microphone}`], env });
const page = await app.firstWindow();
page.setDefaultTimeout(90000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.evaluate(() => {
  window.events = [];
  window.api.onEngineEvent(({ type, kind, text, done }) => { if (["voice-heard", "tool-start"].includes(type)) window.events.push([Math.round(performance.now()), type, kind, text ?? done]); });
});
await app.evaluate(({ ipcMain, BrowserWindow }, real) => {
  globalThis.asked = [];
  const wrap = (name, handler) => {
    const original = ipcMain._invokeHandlers.get(`api:${name}`);
    ipcMain.removeHandler(`api:${name}`);
    ipcMain.handle(`api:${name}`, (event, arg) => handler(arg, () => original(event, arg)));
  };
  wrap("releaseRun", (id, next) => { (globalThis.asked.find((run) => run.id === id) ?? {}).released = true; return next(); });
  wrap("stop", (id, next) => { (globalThis.asked.find((run) => run.id === id) ?? {}).stopped = true; return next(); });
  if (!real) wrap("prepare", () => ({}));
  wrap("generate", async (arg, next) => {
    const run = { id: arg.id, held: arg.held, text: arg.messages.at(-1).content, count: arg.messages.length };
    globalThis.asked.push(run);
    if (real) return next();
    for (const text of ["お散歩ですか、", "いいですね。"]) {
      BrowserWindow.getAllWindows()[0].webContents.send("engine-event", { id: arg.id, type: "chunk", kind: "text", text });
      await new Promise((resolve) => { setTimeout(resolve, 200); });
      if (run.stopped) return { value: { stopReason: "abort", tokensPerSecond: null } };
    }
    return { value: { stopReason: "eogToken", tokensPerSecond: 60 } };
  });
}, Boolean(model));
if (fast) {
  await page.evaluate(() => {
    window.sounded = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at) {
      window.sounded.push([Math.round(performance.now()), Math.round((at - this.context.currentTime) * 1000), Math.round(this.buffer.duration * 1000)]);
      return start.call(this, at);
    };
  });
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    let queue = Promise.resolve();
    ipcMain.removeHandler("api:speak");
    ipcMain.handle("api:speak", (_event, { speech, text }) => {
      globalThis.asked.at(-1).spoke = [...globalThis.asked.at(-1).spoke ?? [], text];
      queue = queue.then(async () => {
        const chunk = Buffer.from(new Int16Array(24000).map((_, i) => 3000 * Math.sin(i / 20)).buffer);
        for (let made = 0; made < Math.max(2, text.length / 4); made++) {
          await new Promise((resolve) => { setTimeout(resolve, made ? 100 : 250); });
          BrowserWindow.getAllWindows()[0].webContents.send("engine-event", { type: "voice-chunk", speech, pcm: chunk });
        }
        return { value: { speed: 4 } };
      });
      return queue;
    });
    BrowserWindow.getAllWindows()[0].webContents.send("engine-event", { type: "voice-speed", speed: 4 });
  });
}
const asked = () => app.evaluate(() => globalThis.asked);
const events = () => page.evaluate(() => window.events.splice(0).map((event) => event.join(" ")).join("\n"));
const times = page.locator(".msg.assistant .actions span", { hasText: "声が出るまで" });

await page.waitForFunction(() => document.getElementById("talk-state").textContent.includes("聞いています"));
await times.nth(0).waitFor();
console.log("言い終えた文：", JSON.stringify(await asked()), "\n", await times.nth(0).getAttribute("title"), "\n", await events());
const before = (await asked()).length;
await times.nth(1).waitFor();
const later = (await asked()).slice(before);
console.log("言いかけた文：", JSON.stringify(later), "\n", await times.nth(1).getAttribute("title"), "\n", await events());
// 途中まで聞いて作り始めた返事は残らず、1つの発言になる
assert.equal(await page.locator(".msg.user").count(), 2);
assert.equal(later.at(-1).count, 3);
assert.ok(later.slice(0, -1).every((run) => run.held && !run.released), "捨てた返事では、検索などを始めない");
assert.ok(!later.at(-1).held || later.at(-1).released);
if (fast) {
  console.log("鳴らした時刻、予定までの時間、長さ（ミリ秒）：", (await page.evaluate(() => window.sounded)).map((plan) => plan.join("/")).join(" "));
  assert.deepEqual(later.at(-1).spoke, ["お散歩ですか、", "いいですね。"]);
}
// 続きを話さなければ、待ってから答える。返事は待つ間に用意してある
await times.nth(2).waitFor();
const last = (await asked()).at(-1);
console.log("言いかけたまま：", JSON.stringify(last), "\n", await times.nth(2).getAttribute("title"));
assert.ok(last.held);
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("すべて成功");
process.exit();
