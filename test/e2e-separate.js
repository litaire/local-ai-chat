// 音声ファイルからBGMを取り除いて声を作る画面テスト。取り除く処理と声作りは、実物のモデルで行う。モデルのダウンロードだけは模擬。
// 使い方: LOCALCHAT_SPEECH_DIR=speechのあるフォルダ xvfb-run -a node test/e2e-separate.js 声のモデルのフォルダ mel-roformer.fp16.onnx BGM入りの声.wav
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { SEPARATE_FILE, VOICE_MODELS } from "../src/main/voice-models.js";

const [modelsDir, separateModel, sample] = process.argv.slice(2);
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
for (const dir of ["models", "chats", "characters", "voice-models"]) await fs.mkdir(path.join(dataDir, dir));
const write = (name, value) => fs.writeFile(path.join(dataDir, name), JSON.stringify(value));
await fs.writeFile(path.join(dataDir, "models", "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf"), ""); // 名前を見るだけで、読み込まない
await write("settings.json", { webExplained: true, browserExplained: true, theme: process.env.THEME ?? "light" });
await write("characters/c1.json", { id: "c1", name: "ミナ", personality: "喫茶店の店員", greeting: "いらっしゃいませ。", createdAt: 1 });
const link = (file, name) => fs.symlink(path.resolve(file), path.join(dataDir, "voice-models", name));
for (const { name } of VOICE_MODELS[0].files) await link(path.join(modelsDir, name), name);

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_NO_TITLES: "1" };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : [])], env });
const page = await app.firstWindow();
page.setDefaultTimeout(180000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = async (name) => {
  if (!process.env.SHOTS_DIR) return;
  await page.locator("#music").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};
const text = (selector, value) => page.waitForFunction(([s, v]) => document.querySelector(s)?.textContent.includes(v), [selector, value]);
const slide = (id, value) => page.$eval(`#${id}`, (input, to) => { input.value = to; input.dispatchEvent(new Event("input", { bubbles: true })); }, value);
const voices = () => fs.readdir(path.join(dataDir, "voices")).catch(() => []);
// 最後に再生を始めた音の、静かな所の大きさ
await page.addInitScript(() => {
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    const data = this.buffer.getChannelData(0);
    const levels = Array.from({ length: Math.floor(data.length / 2400) }, (_, i) => Math.hypot(...data.subarray(i * 2400, (i + 1) * 2400)) / Math.sqrt(2400));
    window.played = { seconds: this.buffer.duration, quiet: levels.sort((a, b) => a - b)[Math.floor(levels.length / 20)] };
    return start.apply(this, args);
  };
});
await page.reload();

// ダウンロードの代わりに、手元のファイルを置く。1回目は失敗する
await app.evaluate(({ ipcMain, BrowserWindow }) => {
  let count = 0;
  ipcMain.removeHandler("api:downloadVoiceModel");
  ipcMain.handle("api:downloadVoiceModel", async (_event, id) => {
    if (!count++) return { error: "通信が止まったため中断しました。もう一度試してください。" };
    BrowserWindow.getAllWindows()[0].webContents.send("engine-event", { type: "download", id, totalSize: 464050097, downloadedSize: 212000000 });
    await new Promise((resolve) => { globalThis.finishDownload = resolve; });
    return { value: true };
  });
});

await page.click("#open-characters");
await page.locator("#character-list .model", { hasText: "ミナ" }).getByText("編集").click();
await page.locator("#voice-record summary").click();
await page.check("#voice-consent");
await page.setInputFiles("#voice-file-input", sample);
await text("#voice-note", "読み込みました");
assert.match(await page.innerText("#music-hint"), /約464MB/);
assert.ok(await page.isHidden("#music-compare") && await page.isHidden("#music-busy"));
await shot("1-取り除く前");

await page.click("#music-remove");
await text("#voice-note", "通信が止まった");
await page.click("#music-remove");
await text("#music-state", "ダウンロード中 0.2GB / 0.5GB");
await shot("2-モデルのダウンロード");
await link(separateModel, SEPARATE_FILE.name);
await app.evaluate(() => globalThis.finishDownload());

// 始まったら、途中でやめられる
await text("#music-state", "取り除いています");
assert.ok(await page.isDisabled("#range-make") && await page.isDisabled("#character-save") && await page.isDisabled("#range-from"));
await page.click("#music-cancel");
await page.locator("#music-remove").waitFor();
assert.equal(await page.innerText("#voice-note"), "");
assert.doesNotMatch(await page.innerText("#music-hint"), /MB/);

const started = Date.now();
await page.click("#music-remove");
await text("#music-state", "あと約");
await shot("3-取り除いている間");
await text("#voice-note", "BGMを取り除きました");
console.log("取り除くのにかかった時間:", Math.round((Date.now() - started) / 1000), "秒");

// 前と後を聞き比べる。再生中に切り替えると、続きから鳴る
assert.ok(await page.isChecked("#music-compare input[value=after]"));
await page.click("#range-play");
const after = await page.evaluate(() => window.played);
await page.waitForTimeout(4000); // 初めての再生は、音の出力先の準備に2秒ほどかかることがある
await shot("4-聞き比べ");
await page.check("#music-compare input[value=before]");
const before = await page.evaluate(() => window.played);
assert.equal(await page.innerText("#range-play"), "止める");
console.log("再生した音（後、前）:", after, before);
assert.ok(before.seconds < after.seconds - 1);
assert.ok(after.quiet < before.quiet / 5);
await page.click("#range-play");
await page.check("#music-compare input[value=after]");

// 取り除いた範囲より広げたら、取り除き直すよう伝える。戻せば、そのまま使える
const max = await page.evaluate(() => Number(document.getElementById("range-to").max));
await slide("range-from", 2);
assert.ok(await page.isVisible("#music-compare"));
await slide("range-from", 0);
const [from, to] = await page.evaluate(() => ["range-from", "range-to"].map((id) => Number(document.getElementById(id).value)));
console.log("範囲:", from, to, max);

await page.click("#range-make");
await text("#voice-note", "素材に加えました");
assert.match(await page.innerText("#sample-list"), /BGMを除去/);
await page.click("#sample-make");
await text("#voice-note", "声ができました");
await page.click("#voice-try"); // 止める
assert.equal((await voices()).length, 1);
await page.click("#character-save");
await page.waitForFunction(() => !document.getElementById("character-dialog").open);
// 素材として、取り除く前と後の音だけが残る
const { samples: [kept] } = JSON.parse(await fs.readFile(path.join(dataDir, "characters", "c1.json"), "utf8"));
const files = await fs.readdir(dataDir, { recursive: true });
assert.deepEqual(files.filter((name) => /\.(wav|pcm|webm)$/.test(name)).map((name) => path.basename(name)).sort(), [kept.file, kept.clean.file].sort());
assert.ok(kept.useClean);

// 取り除いている間に編集画面を閉じたら、やめる
await page.locator("#character-list .model", { hasText: "ミナ" }).getByText("編集").click();
await page.locator("#voice-record summary").click();
await page.check("#voice-consent");
await page.setInputFiles("#voice-file-input", sample);
await text("#voice-note", "読み込みました");
await page.click("#music-remove");
await text("#music-state", "取り除いています");
await page.click("#character-cancel");
await page.click("#prompt-dialog button[value=ok]");
await page.waitForFunction(() => !document.getElementById("character-dialog").open);
await page.waitForTimeout(1000);
assert.equal(await app.evaluate(({ app: main }) => main.getAppMetrics().filter(({ name }) => name === "voice-separator").length), 0);

// 声の会話のモデルがなく、BGMの除去だけが入っているときは、声の会話は使えない
for (const { name } of VOICE_MODELS[0].files) await fs.rm(path.join(dataDir, "voice-models", name));
await page.reload();
await page.click("#open-characters");
await page.locator("#character-list .model", { hasText: "ミナ" }).getByText("編集").click();
assert.ok(await page.isVisible("#voice-missing") && await page.isHidden("#voice-tools"));
await page.keyboard.press("Escape");
await page.locator("#characters-dialog [data-close]").click();
await page.click("#talk");
await page.locator("#voice-models .model", { hasText: "BGMの除去" }).getByText("削除").waitFor();
if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, "5-モデルの画面.png") });

assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("すべて成功");
