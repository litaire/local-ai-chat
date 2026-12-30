// 声の登録、読み上げ、声での会話の画面テスト。声は本物の speech とモデルで動かし、マイクには音声ファイルを流す。会話用のモデルの答えは模擬。
// 使い方: LOCALCHAT_SPEECH_DIR=speechのあるフォルダ LOCALCHAT_TURN_DIR=smart-turn.onnxのあるフォルダ xvfb-run -a node test/e2e-voice.js 声のモデルのフォルダ 話し声.wav（48kHz、16ビット、1チャンネル、5〜15秒）
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { VOICE_MODELS } from "../src/main/voice-models.js";
import { toWav } from "../src/main/voice.js";

const [modelsDir, sample] = process.argv.slice(2);
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
for (const dir of ["models", "chats", "characters", "voice-models"]) await fs.mkdir(path.join(dataDir, dir));
const write = (name, value) => fs.writeFile(path.join(dataDir, name), JSON.stringify(value));
await fs.writeFile(path.join(dataDir, "models", "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf"), ""); // 名前を見るだけで、読み込まない
await write("settings.json", { webExplained: true, browserExplained: true, theme: process.env.THEME ?? "light" });
await write("characters/c1.json", { id: "c1", name: "ミナ", personality: "喫茶店の店員", greeting: "いらっしゃいませ。ゆっくりしていってね。", createdAt: 1 });
// マイクの音：少し黙ってから話し、黙る。これを繰り返す
const RATE = 48000;
const speech = (await fs.readFile(sample)).subarray(44);
const microphone = path.join(dataDir, "microphone.wav");
const silence = (seconds) => Buffer.alloc(seconds * RATE * 2);
await fs.writeFile(microphone, toWav(Buffer.concat([silence(4), speech, silence(14)]), RATE));

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_NO_TITLES: "1" };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : []), "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${microphone}`], env });
const page = await app.firstWindow();
page.setDefaultTimeout(180000); // CPUだけのPCでは、声を作るのに1分ほどかかる
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const step = (text) => console.log(`${(performance.now() / 1000).toFixed(1)}秒 ${text}`);
const mock = () => app.evaluate(({ ipcMain, BrowserWindow }) => {
  globalThis.asked = [];
  const replace = (name, handler) => {
    ipcMain.removeHandler(`api:${name}`);
    ipcMain.handle(`api:${name}`, async (_event, arg) => ({ value: await handler(arg) }));
  };
  replace("prepare", () => {});
  replace("releaseRun", (id) => { globalThis.asked.find((run) => run.id === id).released = true; });
  replace("generate", async ({ id, messages, spoken, held }) => {
    globalThis.asked.push({ id, text: messages.findLast(({ role }) => role === "user").content, spoken, held, users: messages.filter(({ role }) => role === "user").length });
    for (const text of ["うん、いいね！", "それじゃあ、駅前で待ち合わせしようか。", "お昼ごはんは、新しくできたパン屋さんで食べるのはどうかな？", "そのあとは、川沿いの道をのんびり散歩して、夕方には図書館にも寄りたいな。"]) {
      BrowserWindow.getAllWindows()[0].webContents.send("engine-event", { id, type: "chunk", kind: "text", text });
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
    return { stopReason: "eogToken", tokensPerSecond: 60 };
  });
});
const asked = () => app.evaluate(() => globalThis.asked);
/** 画面に届いた声の量（秒）を数える。 */
const count = () => page.evaluate(() => { window.sound = 0; window.api.onEngineEvent((event) => { if (event.type === "voice-chunk") window.sound += event.pcm.length / 96000; }); });
const sound = () => page.evaluate(() => window.sound);
const text = (selector, value) => page.waitForFunction(([s, v]) => document.querySelector(s)?.textContent.includes(v), [selector, value]);
const voices = async () => (await fs.readdir(path.join(dataDir, "voices")).catch(() => [])).sort();
await mock();

// モデルがなければ、ダウンロードの画面に案内する
await page.click("#talk");
await page.locator("#voice-models", { hasText: "声の会話" }).waitFor();
await shot("models-voice");
await page.keyboard.press("Escape");
for (const { name } of VOICE_MODELS[0].files) await fs.symlink(path.resolve(modelsDir, name), path.join(dataDir, "voice-models", name));
await page.reload();
await count();

// 言葉から声を作り、試し聞きする
const choose = async (name) => {
  await page.click("#character");
  await page.locator("#item-menu button", { hasText: name }).click();
};
const edit = async () => {
  await page.click("#open-characters");
  await page.locator("#character-list .model", { hasText: "ミナ" }).getByText("編集").click();
};
await edit();
await page.locator("#voice-describe summary").click();
await page.fill("#voice-caption", "明るく元気な若い女性。少し高めの声");
step("言葉から声を作る");
await page.click("#voice-make");
await text("#voice-note", "声ができました");
await text("#voice-try", "止める");
await page.waitForFunction(() => window.sound > 1);
step(`試し聞き ${await sound()}秒`);
await shot("character-voice");
await text("#voice-try", "試し聞き");
const [described] = await voices();
assert.equal((await voices()).length, 1);
// 保存せずに閉じたら、残さない
await page.click("#character-cancel");
await page.click("#prompt-dialog button[value=ok]");
await page.waitForFunction(() => !document.getElementById("character-dialog").open);
await page.waitForTimeout(500);
assert.deepEqual(await voices(), [], described);

// 録音から作る。許可の確認に印を付けるまでは使えない
await page.locator("#character-list .model", { hasText: "ミナ" }).getByText("編集").click();
await page.locator("#voice-record summary").click();
assert.ok(await page.isDisabled("#voice-file") && await page.isDisabled("#voice-microphone"));
await page.check("#voice-consent");
await page.click("#voice-microphone");
await text("#voice-note", "録音中 7秒");
await shot("character-record");
step("マイクの録音から声を作る");
await page.click("#voice-microphone");
await text("#voice-note", "録音しました");
await page.click("#range-make");
await text("#voice-note", "素材に加えました");
await page.click("#sample-make");
await text("#voice-note", "声ができました");
await page.click("#voice-try"); // 止める
await page.setInputFiles("#voice-file-input", { name: "だめ.wav", mimeType: "audio/wav", buffer: Buffer.from("ただの文章") });
await text("#voice-note", "読めません");
step("音声ファイルから声を作る");
await page.check("#voice-consent"); // 素材を足すたびに確かめる
await page.setInputFiles("#voice-file-input", sample);
await text("#voice-note", "読み込みました");
await page.click("#range-make");
await text("#voice-note", "素材に加えました");
await page.click("#sample-make");
await text("#voice-note", "声ができました");
await text("#voice-try", "止める");
await page.fill("#voice-manner", "落ち着いて、やわらかく話す");
await page.click("#character-save");
await page.waitForFunction(() => !document.getElementById("character-dialog").open);
await page.waitForTimeout(500);
assert.equal((await voices()).length, 2); // 作り直す前の声も選べる
const saved = JSON.parse(await fs.readFile(path.join(dataDir, "characters", "c1.json"), "utf8"));
assert.deepEqual([saved.voice.caption, saved.voice.manner, saved.voice.count, saved.pastVoices.length], ["", "落ち着いて、やわらかく話す", 2, 1]);
assert.deepEqual([saved.voice, ...saved.pastVoices].map(({ file }) => file).sort(), await voices());
await page.locator("#characters-dialog [data-close]").click();

// 返事を読み上げる
await choose("ミナ");
const send = async (value) => { await page.fill("#input", value); await page.press("#input", "Enter"); };
const readButton = page.locator(".msg.assistant:last-child .read-aloud");
const before = await sound();
// 鳴らす予定（始まりと終わり、秒）を記録する
await page.evaluate(() => {
  window.planned = [];
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (at) {
    window.planned.push([at, at + this.buffer.duration]);
    return start.call(this, at);
  };
});
await send("週末はどこに行こうか？");
await page.waitForFunction((from) => window.sound > from, before);
step("返事の最初の声が届いた");
await readButton.filter({ hasText: "読み上げを止める" }).waitFor();
await shot("reading");
await page.waitForFunction(() => document.querySelector(".msg.assistant:last-child .read-aloud")?.textContent === "読み上げ");
step(`読み終わった（${(await sound() - before).toFixed(1)}秒の声）`);
assert.ok(await sound() - before > 8);
// 音が切れるのは文と文の間だけで、文の途中では途切れない
const planned = await page.evaluate(() => window.planned);
const gaps = planned.slice(1).map(([at], i) => at - planned[i][1]).filter((gap) => gap > 0.001);
console.log("音の切れ目（秒）:", gaps.map((gap) => gap.toFixed(2)).join("、"));
assert.ok(gaps.length <= 3 && gaps.every((gap) => gap > 0.29), "文の途中で途切れた");
await readButton.click();
await page.waitForFunction((from) => window.sound > from, await sound());
await page.keyboard.press("Escape");
assert.equal(await readButton.innerText(), "読み上げ");
// 止めた後は、音が届かなくなる
await page.waitForTimeout(3000);
const stopped = await sound();
await page.waitForTimeout(3000);
assert.equal(await sound(), stopped);
// 読み上げを切ると、書くだけになる
await page.click("#plus");
await page.uncheck("#read-aloud");
await page.keyboard.press("Escape");
await send("もう一度教えて");
await page.waitForFunction(() => document.querySelectorAll(".msg.assistant .read-aloud").length >= 2 && document.getElementById("send").textContent === "送信");
await page.waitForTimeout(3000);
assert.equal(await sound(), stopped);
assert.deepEqual((await asked()).map(({ spoken }) => spoken), [false, false]);

// 声で会話する。読み上げを切っていても、会話の間は声で返す
await page.fill("#input", "書きかけ");
await page.keyboard.press("Control+m");
await text("#talk-state", "聞いています");
await shot("talk-listening");
await page.waitForFunction(() => document.getElementById("talk-state").textContent.startsWith("「"));
step("話している途中の文字が出た");
await shot("talk-heard");
await page.waitForFunction(() => document.getElementById("talk-state").textContent.includes("話しています"));
step("返事を話し始めた");
await shot("talk-answer");
const said = (await asked()).at(-1);
console.log("聞き取った文章:", said.text);
assert.ok(said.spoken && said.text.length > 5);
console.log("話し終わる前に作り始めた:", said.held);
assert.ok(!said.held || said.released, "話し終わったら、検索などを始めてよいと伝える");
await page.locator(".msg.assistant:last-child .actions", { hasText: "声が出るまで" }).waitFor();
console.log(await page.locator(".msg.assistant:last-child .actions span").last().getAttribute("title"));
await shot("talk-times");
assert.equal(await page.inputValue("#input"), "書きかけ");
// 返事の途中で次に話しかけると、読み上げを止めて聞く
const count3 = (await asked()).length;
while ((await asked()).length === count3) await page.waitForTimeout(500);
step("次の話も送った");
await page.click("#talk-end");
await page.waitForFunction(() => document.getElementById("talk-bar").hidden);
assert.equal(await readButton.innerText(), "読み上げ");
const chatCount = (await asked()).length;
await page.waitForTimeout(8000);
assert.equal((await asked()).length, chatCount); // 終えた後は、聞いていない

// 会話を移っても、同じキャラクターと続ける。「画像」に移ると、終わる
await page.click("#talk");
await text("#talk-state", "聞いています");
await page.click("#new-chat");
await page.waitForFunction((n) => document.querySelectorAll(".msg.user").length === 1 && document.querySelector(".msg.assistant:last-child .read-aloud"), chatCount);
assert.ok(!await page.isHidden("#talk-bar"));
const moved = (await asked()).at(-1);
assert.deepEqual([moved.spoken, moved.users], [true, 1]);
step("新しい会話でも続けて話せた");
await page.click("#screen-image");
await page.waitForFunction(() => document.getElementById("talk-bar").hidden);
await page.click("#screen-chat");

// 設定
await page.click("#open-settings");
await page.click("#set-tab-voice");
await page.locator("#set-microphone option").nth(1).waitFor({ state: "attached" });
await page.fill("#set-volume", "50");
await page.selectOption("#set-pause", "long");
await page.check("#set-talk-start");
await shot("settings-voice");
await page.click("#save-settings");
const after = await page.evaluate(async () => (await window.api.getState()).settings);
assert.deepEqual([after.voiceVolume, after.talkPause, after.readAloud, after.microphone], [50, "long", false, ""]);
assert.deepEqual([after.talkOnStart, after.talkCharacter], [true, "c1"]);
// 起動すると、すぐに始まる
await page.reload();
await text("#talk-state", "聞いています");
await page.locator("#character", { hasText: "ミナ" }).waitFor();
step("起動してすぐに声の会話が始まった");
await page.click("#talk-end");
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("すべて成功");
