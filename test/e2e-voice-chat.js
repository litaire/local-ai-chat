// 会話の中で声を作る・調整する画面テスト。声は本物の speech とモデルで作り、会話用のモデルの答えは模擬。
// 使い方: LOCALCHAT_SPEECH_DIR=speechのあるフォルダ xvfb-run -a node test/e2e-voice-chat.js 声のモデルのフォルダ
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { VOICE_MODELS } from "../src/main/voice-models.js";

const [modelsDir] = process.argv.slice(2);
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
for (const dir of ["models", "chats", "characters", "voice-models", "voices"]) await fs.mkdir(path.join(dataDir, dir));
const write = (name, value) => fs.writeFile(path.join(dataDir, name), JSON.stringify(value));
await fs.writeFile(path.join(dataDir, "models", "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf"), ""); // 名前を見るだけで、読み込まない
await write("settings.json", { webExplained: true, browserExplained: true, memorySuggest: false, theme: process.env.THEME ?? "light" });
await write("characters/c1.json", { id: "c1", name: "ゆう", personality: "幼馴染", greeting: "おかえり、待ってたよ。", createdAt: 1 });

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_NO_TITLES: "1" };
delete env.NODE_OPTIONS;
const errors = [];
let app;
let page;
async function launch() {
  app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : [])], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(120000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    globalThis.drafts = [];
    const replace = (name, handler) => {
      ipcMain.removeHandler(`api:${name}`);
      ipcMain.handle(`api:${name}`, async (_event, arg) => ({ value: await handler(arg) }));
    };
    replace("prepare", () => {});
    replace("generate", async ({ id }) => {
      BrowserWindow.getAllWindows()[0].webContents.send("engine-event", { id, type: "chunk", kind: "text", text: "うん、いいよ。" });
      await new Promise((resolve) => { setTimeout(resolve, 100); }); // 文章が届く前に終わらないようにする
      return { stopReason: "eogToken", tokensPerSecond: 60 };
    });
    replace("draftVoice", async ({ request, current }) => {
      globalThis.drafts.push({ request, current });
      return { caption: /低く/.test(request) ? "10代後半の女性。やや低めの、柔らかい声で話す。" : "10代後半の女性。やや高めの、柔らかい声で話す。" };
    });
  });
}
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const step = (text) => console.log(`${(performance.now() / 1000).toFixed(1)}秒 ${text}`);
const send = async (text) => {
  await page.fill("#input", text);
  await page.press("#input", "Enter");
  await page.waitForFunction((said) => document.getElementById("send").textContent === "送信" && [...document.querySelectorAll(".msg.user .body")].at(-1)?.textContent === said && document.querySelector(".msg.assistant:last-child .actions"), text);
};
const last = () => page.locator(".msg.assistant:last-child");
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const voices = async () => (await fs.readdir(path.join(dataDir, "voices"))).sort();
const character = async () => JSON.parse(await fs.readFile(path.join(dataDir, "characters", "c1.json"), "utf8"));
const drafts = () => app.evaluate(() => globalThis.drafts);
const settings = () => page.evaluate(async () => (await window.api.getState()).settings);

await launch();
await page.click("#character");
await page.locator("#item-menu button", { hasText: "ゆう" }).click();

// 声のモデルがなければ、入れる画面を案内する
await send("まずは君の声を登録したいな");
await button(last(), "声のモデルを入れる").click();
await page.locator("#voice-models", { hasText: "声の会話" }).waitFor();
await page.keyboard.press("Escape");
await shot("5-モデルの案内");
for (const { name } of VOICE_MODELS[0].files) await fs.symlink(path.resolve(modelsDir, name), path.join(dataDir, "voice-models", name));
await page.reload();
await page.locator(".chat-item").first().click();

// 声の案を出す。押すまで、キャラクターの声は変わらない
await button(last(), "声を作る").click();
await page.waitForFunction(() => document.querySelector(".msg.assistant:last-child .body")?.textContent.includes("の声を作っています"));
await shot("6-作っている間");
await button(last(), "この声にする").waitFor();
await button(last(), "止める").waitFor(); // できたら、試し聞きが始まる
step("声の案ができた");
await shot("7-声の案");
assert.equal((await character()).voice, undefined);
const [first] = await voices();
await button(last(), "止める").click();
await button(last(), "試し聞き").waitFor();

// 続けて頼むと、前の説明を直して作り直す
await send("もう少し低く");
assert.deepEqual((await drafts()).at(-1), { request: "もう少し低く", current: "10代後半の女性。やや高めの、柔らかい声で話す。" });
assert.equal(await last().getByLabel("声の説明").inputValue(), "10代後半の女性。やや低めの、柔らかい声で話す。");
assert.equal((await voices()).length, 2); // 前の案も選べる
step("作り直した");

// 言葉で頼まれても、決めるのはボタン
await send("この声でいいよ");
assert.match(await last().locator(".body").innerText(), /「この声にする」を押して/);
assert.equal((await character()).voice, undefined);

// 説明を直して、作り直す
const card = page.locator(".voice-cards").nth(1);
await card.getByLabel("声の説明").fill("10代後半の女性。落ち着いた声");
await button(card, "この説明で作り直す").click();
await card.getByText("声を作っています").waitFor();
await button(card, "別の声にする").waitFor();
await button(card, "止める").click();
assert.equal((await voices()).length, 2); // 直す前の案は消える
step("説明を直して作り直した");

// キャラクターを保存しても、決めていない案は残る。やめると消える
await page.evaluate(() => window.api.removeUnusedVoices());
assert.equal((await voices()).length, 2);
await button(card, "この声にする").click();
await card.getByText("この声にしました").waitFor();
const saved = (await character()).voice;
assert.equal(saved.caption, "10代後半の女性。落ち着いた声");
const old = page.locator(".voice-cards").first();
await button(old, "やめる").click();
await old.getByText("やめました").waitFor();
await page.waitForTimeout(300);
assert.deepEqual(await voices(), [saved.file]);
assert.notEqual(saved.file, first);
await shot("8-この声にした");

// 速さと音量は、作り直さない
await send("もっとゆっくり話して");
assert.match(await last().locator(".body").innerText(), /1\.00倍から0\.90倍/);
await send("声を小さくして");
assert.match(await last().locator(".body").innerText(), /80%から65%/);
const tuned = await settings();
assert.deepEqual([tuned.voiceSpeed, tuned.voiceVolume], [0.9, 65]);
await shot("9-速さと音量");

// 声と関係のない話は、ふつうに答える
await send("きみの声、好きだな");
assert.equal(await last().locator(".body").innerText(), "うん、いいよ。");
assert.equal(await page.locator(".voice-cards").count(), 2);

// 作っている途中で止めたら、残さない
await page.fill("#input", "別の声を作って");
await page.press("#input", "Enter");
await page.waitForFunction(() => document.querySelector(".msg.assistant:last-child .body")?.textContent.includes("の声を作っています"));
await page.waitForTimeout(1500);
await page.click("#send");
await last().getByText("停止しました").waitFor();
await page.waitForTimeout(300);
assert.deepEqual(await voices(), [saved.file]);
assert.equal(await last().locator(".voice-cards").count(), 0);
step("途中で止めた");

// 案を残して閉じると、声は消え、説明から作り直せる
await send("別の声を作って");
await button(last(), "止める").click();
assert.equal((await voices()).length, 2);
await app.close();
await launch();
await page.locator(".chat-item").first().click();
await last().getByText("この案の声は残っていません").waitFor();
assert.deepEqual(await voices(), [saved.file]);
assert.equal(await button(last(), "この声にする").count(), 0);
assert.equal(await page.getByText("この声にしました").count(), 1);

// 録音から作った声は、速さと音量だけ
await app.close();
await write("characters/c1.json", { ...await character(), voice: { ...saved, caption: "" } });
await launch();
await page.click("#new-chat");
await page.click("#character");
await page.locator("#item-menu button", { hasText: "ゆう" }).click();
await send("声をもう少し低くして");
assert.match(await last().locator(".body").innerText(), /速さと音量だけ/);
assert.equal((await drafts()).length, 0);

assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("すべて成功");
