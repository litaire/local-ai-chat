// PCで再生中の音から声を作る画面テスト。PulseAudioの仮の出力先に音声ファイルを流し、本物の speech とモデルで声を作る。
// 使い方: LOCALCHAT_SPEECH_DIR=speechのあるフォルダ xvfb-run -a node test/e2e-capture.js 声のモデルのフォルダ 話し声.wav [limit]
// limit を付けると、120秒で自動で止まることだけを確かめる。先に pulseaudio を起動し、module-null-sink を既定の出力先にしておく
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { VOICE_MODELS } from "../src/main/voice-models.js";

const [modelsDir, sample, mode] = process.argv.slice(2);
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
for (const dir of ["models", "chats", "characters", "voice-models"]) await fs.mkdir(path.join(dataDir, dir));
const write = (name, value) => fs.writeFile(path.join(dataDir, name), JSON.stringify(value));
await fs.writeFile(path.join(dataDir, "models", "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf"), ""); // 名前を見るだけで、読み込まない
await write("settings.json", { webExplained: true, browserExplained: true, theme: process.env.THEME ?? "light" });
await write("characters/c1.json", { id: "c1", name: "ミナ", personality: "喫茶店の店員", greeting: "いらっしゃいませ。", createdAt: 1 });
for (const { name } of VOICE_MODELS[0].files) await fs.symlink(path.resolve(modelsDir, name), path.join(dataDir, "voice-models", name));

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_NO_TITLES: "1" };
delete env.NODE_OPTIONS;
// Linuxでは、PCの音の録音は試験用の機能なので、有効にする
const app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : []), "--enable-features=PulseaudioLoopbackForScreenShare"], env });
const page = await app.firstWindow();
page.setDefaultTimeout(180000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const text = (selector, value) => page.waitForFunction(([s, v]) => document.querySelector(s)?.textContent.includes(v), [selector, value]);
const voices = () => fs.readdir(path.join(dataDir, "voices")).catch(() => []);
const play = () => new Promise((resolve) => { spawn("paplay", [sample]).on("exit", resolve); });
const range = () => page.evaluate(() => ["range-from", "range-to"].map((id) => Number(document.getElementById(id).value)));
const slide = (id, value) => page.$eval(`#${id}`, (input, to) => { input.value = to; input.dispatchEvent(new Event("input", { bubbles: true })); }, value);
const closed = () => page.waitForFunction(() => !document.getElementById("character-dialog").open);
const edit = async () => {
  await page.locator("#character-list .model", { hasText: "ミナ" }).getByText("編集").click();
  await page.locator("#voice-record summary").click();
};
const capture = () => page.evaluate(() => navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }).then(() => "録れた", () => "断られた"));

await page.click("#open-characters");
await edit();
if (mode === "limit") {
  await page.check("#voice-consent");
  const started = Date.now();
  await page.click("#voice-playback");
  while (await page.isHidden("#voice-range")) {
    assert.ok(Date.now() - started < 150000);
    await play();
  }
  const seconds = await page.evaluate(() => Number(document.getElementById("range-to").max));
  console.log("自動で止まった録音の長さ:", seconds);
  assert.equal(seconds, 120);
  assert.equal(await page.innerText("#voice-playback"), "PCで再生中の音を録音する");
} else {
  // 印を付けるまでは使えず、アプリが許すまでは録れない
  assert.ok(await page.isDisabled("#voice-playback"));
  await page.locator("#voice-record summary").focus();
  assert.equal(await capture(), "断られた");
  assert.match(await page.evaluate(() => window.api.allowPlaybackCapture({ consent: false }).catch((e) => e.message)), /印を付けて/);
  await page.check("#voice-consent");
  await shot("1-録音の前");

  // 音がなければ知らせ、短すぎる録音や無音は使わない
  await page.click("#voice-playback");
  await text("#voice-note", "音が聞こえません");
  assert.ok(await page.isDisabled("#character-save") && await page.isDisabled("#voice-microphone"));
  await page.click("#voice-playback");
  await text("#voice-note", "音が入っていませんでした");
  assert.ok(await page.isHidden("#voice-range"));

  // 無音の後に音を流して録る。前の無音は、初めから外れている
  await page.click("#voice-playback");
  await text("#voice-note", "録音中 2秒");
  const playing = play();
  await page.waitForTimeout(2500);
  assert.ok(await page.$eval("#voice-level", (meter) => meter.value) > 0);
  await shot("2-録音中");
  await playing;
  await page.waitForTimeout(1500);
  await page.click("#voice-playback");
  await text("#voice-note", "録音しました");
  const [from, to] = await range();
  const max = await page.evaluate(() => Number(document.getElementById("range-to").max));
  console.log("録音:", max, "秒、初めの範囲:", from, to);
  assert.ok(from > 1.5 && to < max - 0.5 && to - from >= 5);
  assert.equal(await capture(), "断られた"); // 1回の許可で録れるのは1回だけ

  // 再生しながら範囲を選ぶ
  await page.click("#range-play");
  await page.waitForTimeout(1200);
  await shot("3-範囲を選ぶ");
  await page.click("#range-set-from");
  const [moved] = await range();
  assert.ok(moved > from + 0.8 && moved < from + 3, `${from} → ${moved}`);
  assert.equal(await page.innerText("#range-play"), "この範囲を再生");
  await slide("range-to", 0);
  assert.deepEqual(await range(), [0, 5]);
  await slide("range-to", to);
  await slide("range-from", from);

  // 声を作らずに閉じようとしたら、確かめる
  await page.click("#character-save");
  await page.locator("#prompt-dialog", { hasText: "まだ素材に加えていません" }).waitFor();
  await page.click("#prompt-dialog button[value=cancel]");
  await page.uncheck("#voice-consent");
  assert.ok(await page.isDisabled("#range-make"));
  await page.check("#voice-consent");

  await page.click("#range-make");
  await text("#voice-note", "素材に加えました");
  await page.click("#sample-make");
  await text("#voice-note", "声ができました");
  await shot("4-声ができた");
  await page.click("#voice-try"); // 止める
  assert.equal((await voices()).length, 1);
  await page.click("#character-save");
  await closed();
  await page.waitForTimeout(500);
  const saved = JSON.parse(await fs.readFile(path.join(dataDir, "characters", "c1.json"), "utf8"));
  assert.deepEqual([saved.voice.file], await voices());
  // 録音は、素材としてだけ残る
  const files = await fs.readdir(dataDir, { recursive: true });
  assert.deepEqual(files.filter((name) => /\.(wav|pcm|webm)$/.test(name)).map((name) => path.basename(name)), [saved.samples[0].file]);
  await edit();
  assert.ok(await page.isHidden("#voice-range") && !await page.isChecked("#voice-consent"));
}
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("すべて成功");
