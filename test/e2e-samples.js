// 声の素材を足して、声を作り直し、前の声と聞き比べる画面テスト。声作りは模擬なので、モデルは要らない。
// 使い方: xvfb-run -a node test/e2e-samples.js 話し声1.wav 話し声2.wav（どちらも5秒以上60秒未満）
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { VOICE_MODELS } from "../src/main/voice-models.js";

const sounds = process.argv.slice(2, 4);
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
for (const dir of ["models", "chats", "characters", "voice-models", "voices", "bin"]) await fs.mkdir(path.join(dataDir, dir));
const write = (name, value) => fs.writeFile(path.join(dataDir, name), JSON.stringify(value));
await fs.writeFile(path.join(dataDir, "models", "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf"), ""); // 名前を見るだけで、読み込まない
await write("settings.json", { webExplained: true, browserExplained: true, theme: process.env.THEME ?? "light" });
const old = "aaaaaaaa-0000-4000-8000-000000000001.gguf";
await fs.writeFile(path.join(dataDir, "voices", old), "GGUF");
await write("characters/c1.json", { id: "c1", name: "ミナ", personality: "喫茶店の店員", greeting: "いらっしゃいませ。", createdAt: 1, voice: { file: old, caption: "", manner: "" } });
for (const { name, size } of VOICE_MODELS[0].files) {
  await fs.writeFile(path.join(dataDir, "voice-models", name), "");
  await fs.truncate(path.join(dataDir, "voice-models", name), size); // 大きさだけ同じ、空のファイル
}
// speech の代わり。声を作るときに渡された音の長さを残し、読み上げでは短い音を返す
await fs.writeFile(path.join(dataDir, "bin", "speech"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
if (args[0] === "voice") {
  const seconds = args.slice(2, -1).map((file) => { const wav = fs.readFileSync(file); return (wav.length - 44) / 2 / wav.readUInt32LE(24); });
  fs.appendFileSync(__dirname + "/made", JSON.stringify(seconds) + "\\n");
  fs.writeFileSync(args.at(-1), "GGUF");
} else if (args[0] === "worker") {
  say({ type: "ready" });
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { type, id } = JSON.parse(line);
    if (type === "add_voice") return say({ type: "voice", id });
    if (type === "cancel") return;
    say({ type: "chunk", id, pcm: Buffer.alloc(9600).toString("base64") });
    say({ type: "done", id });
  });
}
`, { mode: 0o755 });

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_NO_TITLES: "1", LOCALCHAT_SPEECH_DIR: path.join(dataDir, "bin") };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : [])], env });
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = async (name, at) => {
  if (!process.env.SHOTS_DIR) return;
  await page.locator(at).evaluate((node) => node.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};
const text = (selector, value) => page.waitForFunction(([s, v]) => document.querySelector(s)?.textContent.includes(v), [selector, value]);
const slide = (id, value) => page.$eval(`#${id}`, (input, to) => { input.value = to; input.dispatchEvent(new Event("input", { bubbles: true })); }, value);
const files = async (dir) => (await fs.readdir(path.join(dataDir, dir)).catch(() => [])).sort();
const made = async () => (await fs.readFile(path.join(dataDir, "bin", "made"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
const saved = async () => JSON.parse(await fs.readFile(path.join(dataDir, "characters", "c1.json"), "utf8"));
const rows = page.locator("#sample-list .sample");
const choices = page.locator("#voice-choices label");
const add = async (sound) => {
  assert.ok(await page.isDisabled("#voice-file")); // 素材を足すたびに確かめる
  await page.check("#voice-consent");
  await page.setInputFiles("#voice-file-input", sound);
  await text("#voice-note", "読み込みました");
  await page.click("#range-make");
  await text("#voice-note", "素材に加えました");
};
const close = async (button) => {
  await page.click(button);
  await page.waitForFunction(() => !document.getElementById("character-dialog").open);
  await page.waitForTimeout(500);
};
const edit = async () => {
  await page.locator("#character-list .model", { hasText: "ミナ" }).getByText("編集").click();
  await page.locator("#voice-record summary").click();
};

await page.click("#open-characters");
await edit();
assert.ok(await page.isHidden("#voice-choices") && await page.isHidden("#sample-box"));
assert.match(await page.evaluate(() => window.api.saveSample({ pcm: new Uint8Array(96000), rate: 48000 }).catch((e) => e.message)), /印を付けて/);

// 素材を足す。範囲を選ばずに捨てたものは残らない
await add(sounds[0]);
await add(sounds[1]);
assert.equal(await rows.count(), 2);
await page.check("#voice-consent");
await page.setInputFiles("#voice-file-input", sounds[0]);
await text("#range-make", "素材に加える");
assert.ok(await page.isDisabled("#sample-make"));
await page.click("#range-discard");
await page.uncheck("#voice-consent");
assert.equal((await files("samples")).length, 2);
await text("#sample-total", "2つ");

// 再生、範囲の変更、使わない印
await rows.nth(0).getByText("再生").click();
await rows.nth(0).getByText("止める").click();
await rows.nth(0).getByText("再生").waitFor();
await rows.nth(1).getByText("編集").click();
await text("#voice-note", "範囲を選び直せます");
await slide("range-to", 5);
await text("#range-make", "この5秒に変える");
await shot("2-素材の範囲を変える", "#voice-range");
await page.click("#range-make");
await text("#voice-note", "素材を変えました");
assert.match(await rows.nth(1).innerText(), /5秒/);
assert.equal((await files("samples")).length, 2); // 同じ音は、もう一度保存しない
await shot("1-素材の一覧", "#sample-box");
await page.click("#sample-make");
await text("#voice-note", "声ができました");
const [[first, second]] = await made();
console.log("つないだ素材の長さ:", first, second);
assert.ok(first > 5 && second > 2.5 && second < 5.01); // 5秒の範囲から、長い無音を詰めた長さ
await rows.nth(1).locator("input").uncheck();
await text("#sample-total", "1つ");
await page.click("#sample-make");
await page.waitForFunction(() => document.querySelectorAll("#voice-choices label").length === 3);
assert.deepEqual((await made())[1], [first]);

// 今の声、作った声を選んで聞き比べる
assert.match(await choices.nth(0).innerText(), /素材1つ/);
assert.match(await choices.nth(1).innerText(), /素材2つ/);
assert.match(await choices.nth(2).innerText(), /録音から作った声\s*今の声/);
await choices.nth(1).locator("input").check();
await text("#voice-state", "素材2つ");
await shot("3-声を聞き比べる", "#voice-choices");
await close("#character-save");
let character = await saved();
assert.deepEqual([character.voice.count, character.pastVoices.map(({ count }) => count ?? 0), character.samples.map(({ use }) => use)], [2, [0, 1], [true, false]]);
assert.equal((await files("voices")).length, 3);

// 前の声に戻す
await edit();
await choices.filter({ hasText: /^(?!.*素材)/ }).locator("input").check();
await close("#character-save");
character = await saved();
assert.equal(character.voice.file, old);
assert.equal(character.pastVoices[0].count, 2);

// 保存せずに閉じたら、足した素材も、削除も、なかったことになる
await edit();
await add(sounds[0]);
await rows.nth(0).getByText("削除").click();
await page.click("#prompt-dialog button[value=ok]");
await page.waitForFunction(() => document.querySelectorAll("#sample-list .sample").length === 2);
assert.equal((await files("samples")).length, 3);
await page.click("#character-cancel");
await close("#prompt-dialog button[value=ok]");
assert.deepEqual(await files("samples"), character.samples.map(({ file }) => file).sort());

// 合計が120秒を超えたら、減らすまで作れない
const wav = await fs.readFile(path.join(dataDir, "samples", character.samples[0].file));
const pcm = Buffer.concat(Array(Math.ceil(100 * 96000 / (wav.length - 44))).fill(wav.subarray(44)));
wav.writeUInt32LE(36 + pcm.length, 4);
wav.writeUInt32LE(pcm.length, 40);
const long = { name: "長い.wav", mimeType: "audio/wav", buffer: Buffer.concat([wav.subarray(0, 44), pcm]) };
await edit();
await add(long);
await add(long);
await text("#sample-total", "120秒までなので");
assert.ok(await page.isDisabled("#sample-make"));
await rows.nth(3).locator("input").uncheck();
assert.ok(await page.isEnabled("#sample-make"));

// 削除して保存すると、ファイルも消える
for (let count = 4; count; count--) {
  await rows.nth(0).getByText("削除").click();
  await page.click("#prompt-dialog button[value=ok]");
  await page.waitForFunction((left) => document.querySelectorAll("#sample-list .sample").length === left, count - 1);
}
await close("#character-save");
assert.deepEqual(await files("samples"), []);
assert.deepEqual((await saved()).samples, []);
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("すべて成功");
