// キャラクターの画面テスト。使い方: xvfb-run -a node test/e2e-characters.js 見本.png 会話用のモデル.gguf
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const models = path.join(dataDir, "models");
const VENICE = "hf_douganger_Dolphin-Mistral-24B-Venice-Edition-1.2-GGUF_x_Dolphin-Mistral-24B-Venice-Edition-IQ4_XS.gguf";
await fs.mkdir(models);
await fs.symlink(path.resolve(process.argv[3]), path.join(models, "model.gguf"));
await fs.symlink(path.resolve(process.argv[3]), path.join(models, "other.gguf"));
const OSS = "hf_unsloth_gpt-oss-20b-GGUF_gpt-oss-20b-Q4_K_M.gguf";
const RPMAX = "hf_ArliAI_Mistral-Nemo-12B-ArliAI-RPMax-v1.2-GGUF_Mistral-Nemo-12B-ArliAI-RPMax-v1.2-Q4_K_M.gguf";
const GEMMA = "hf_unsloth_gemma-4-12B-it-qat-GGUF_gemma-4-12B-it-qat-UD-Q4_K_XL.gguf";
await fs.writeFile(path.join(models, VENICE), ""); // 注意書きと設定だけを確かめる
await fs.writeFile(path.join(dataDir, "settings.json"), JSON.stringify({ modelFile: "model.gguf" }));
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
env.LOCALCHAT_NO_TITLES = "1"; // 題は最初の文のままにする（e2e-titles.js で試す）
delete env.NODE_OPTIONS;
const launch = () => electron.launch({ args: [".", "--no-sandbox"], env });
let app = await launch();
let page = await app.firstWindow();
page.setDefaultTimeout(60000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const isOpen = (id) => page.evaluate((name) => document.getElementById(name).open, id);
const idle = () => page.waitForFunction(() => document.getElementById("send").textContent === "送信");
/** 小さいモデルは答えを終えられないことがあるため、書き始めたら止める。 */
const stopReply = async (box, button) => {
  await page.waitForFunction(([area, send]) => document.querySelector(send).textContent === "送信" || [...document.querySelectorAll(`${area} .msg.assistant .body`)].at(-1)?.textContent.length > 8, [box, button]);
  if (await page.locator(button).textContent() === "停止") await page.click(button);
  await idle();
};
const say = async (text) => {
  await page.fill("#input", text);
  await page.press("#input", "Enter");
  await stopReply("#messages", "#send");
};
const latest = () => page.evaluate(async () => window.api.getChat((await window.api.listChats())[0].id));
const pick = async (name) => {
  await page.click("#character");
  await page.locator("#item-menu button", { hasText: name }).click();
};
const row = (name) => page.locator("#character-list .model", { hasText: name }).first();

// 名前だけでは試せないことも、名前がないと保存できないことも伝える
await page.waitForFunction(() => document.getElementById("model-select").value === "model.gguf");
assert.equal(await page.locator("#character").innerText(), "キャラクター: なし");
assert.equal(await page.locator("#character-picker").count(), 0);
await page.click("#open-characters");
await page.click("#new-character");
await page.click("#character-save");
assert.match(await page.locator("#character-error").innerText(), /名前/);
await page.fill("#character-name", "ミナ");
await page.fill("#character-personality", "港町で小さな喫茶店を営む24歳。明るくて世話好き。猫のクロを飼っている");
await page.fill("#character-speech", "一人称は「あたし」。相手を「きみ」と呼ぶ。語尾は「〜だよ」「〜かな」。敬語は使わない");
await page.fill("#character-style", "2〜4文で短く答える。相手を気づかう一言を入れる");
await page.fill("#character-greeting", "いらっしゃい！今日はどんな一日だった？");
assert.equal(await page.locator("#trial-messages .msg").innerText(), "いらっしゃい！今日はどんな一日だった？");
await page.setInputFiles("#character-icon-file", { name: "x.png", mimeType: "image/png", buffer: Buffer.from("画像ではない") });
await page.waitForFunction(() => document.getElementById("character-error").textContent.includes("読み込めません"));
await page.setInputFiles("#character-icon-file", process.argv[2]);
await page.locator("#character-icon img").waitFor();
await page.selectOption("#character-model", "other.gguf");

// 保存する前に試せる。会話は残らない
await page.fill("#trial-input", "こんにちは");
await page.press("#trial-input", "Enter");
await stopReply("#trial-messages", "#trial-send");
assert.equal(await page.locator("#trial-messages .error").count(), 0);
assert.equal(await page.locator("#trial-messages .msg").count(), 3);
await shot("editor");
assert.equal((await page.evaluate(() => window.api.listChats())).length, 0);
assert.equal((await page.evaluate(() => window.api.listCharacters())).length, 0);
// 保存していない変更があれば、閉じる前に確かめる
await page.click("#character-close");
await page.waitForSelector("#prompt-dialog[open]");
await page.click("#prompt-cancel");
assert.ok(await isOpen("character-dialog"));
await page.click("#character-save");
await row("ミナ").waitFor();
assert.equal(await isOpen("character-dialog"), false);

// 複製して直す。変更がなければ、確かめずに閉じる
await row("ミナ").getByText("複製").click();
await row("ミナのコピー").getByText("編集").click();
await page.fill("#character-name", "ゲンさん");
await page.fill("#character-speech", "一人称は「わし」。語尾は「〜じゃ」");
await page.fill("#character-greeting", "");
await page.click("#character-icon-clear");
await page.selectOption("#character-model", "");
await page.click("#character-save");
await row("ゲンさん").getByText("編集").click();
await page.click("#character-cancel");
await page.waitForFunction(() => !document.getElementById("character-dialog").open);
await shot("list");
await page.locator("#characters-dialog [data-close]").click();

// 新しいチャットで選ぶ。初めは「なし」で、選ぶとあいさつが出る
await page.click("#new-chat");
assert.equal(await page.locator("#character-picker [aria-pressed='true']").innerText(), "なし");
await shot("picker");
await page.locator("#character-picker button", { hasText: "ミナ" }).click();
await page.locator(".empty .greeting", { hasText: "いらっしゃい" }).waitFor();
assert.match(await page.locator("#character-advice").innerText(), /other/);
await shot("picked");
await page.locator("#character-advice button").click();
await page.waitForFunction(() => document.getElementById("model-select").value === "other.gguf");
assert.equal(await page.locator("#character-advice").isVisible(), false);
await say("こんにちは");
let chat = await latest();
assert.deepEqual(chat.messages.map((m) => [m.role, m.greeting, m.speaker]), [["assistant", true, "ミナ"], ["user", undefined, undefined], ["assistant", undefined, "ミナ"]]);
assert.equal(await page.locator("#messages .speaker").count(), 2);
assert.match(await page.locator("#chat-list .chat-item").innerText(), /こんにちは\s*ミナ/);

// 途中で変えると、次の返答から変わる。前の返答の名前は残る
await pick("ゲンさん");
assert.match(await page.locator("#character").innerText(), /ゲンさん/);
await say("元気？");
assert.deepEqual(await page.locator("#messages .speaker").evaluateAll((nodes) => nodes.map((n) => n.lastChild.textContent)), ["ミナ", "ミナ", "ゲンさん"]);
await shot("switched");
await pick("なし");
await say("ありがとう");
chat = await latest();
assert.deepEqual([chat.characterId, chat.messages.at(-1).speaker], [undefined, undefined]);
await pick("ミナ");
// キャラクターの名前でも探せる
await page.waitForFunction(() => document.querySelector("#chat-list small")?.textContent === "ミナ");
await page.fill("#search", "ミナ");
assert.equal(await page.locator("#chat-list .chat-item").count(), 1);
await page.fill("#search", "");

// 画面を切り替えても、始める前に選んだキャラクターは残る。次の新しいチャットは「なし」から始まる
await page.click("#new-chat");
await pick("ゲンさん");
await page.click("#screen-image");
assert.equal(await page.locator("#character").innerText(), "キャラクター: なし"); // 「画像」で選ぶキャラクターは別
await page.click("#screen-chat");
assert.match(await page.locator("#character").innerText(), /ゲンさん/);
await page.click("#new-chat");
assert.equal(await page.locator("#character").innerText(), "キャラクター: なし");

// 開き直しても残る。消しても会話は残り、「なし」に戻る
await app.close();
app = await launch();
page = await app.firstWindow();
page.setDefaultTimeout(60000);
page.on("pageerror", (e) => errors.push(e.message));
await page.locator("#chat-list .open", { hasText: "こんにちは" }).click();
assert.match(await page.locator("#character").innerText(), /ミナ/);
await page.click("#open-characters");
await row("ミナ").getByText("削除").click();
await page.click("#prompt-dialog button.primary");
await page.waitForFunction(() => document.querySelectorAll("#character-list .model").length === 1);
await page.locator("#characters-dialog [data-close]").click();
assert.equal(await page.locator("#character").innerText(), "キャラクター: なし");
assert.equal(await page.locator("#messages .msg").count(), 7);
assert.equal(await page.locator("#messages .speaker").first().innerText().then((t) => t.replace(/\s+/g, "")), "ミミナ"); // 名前の1文字目のアイコンと、名前
await say("まだ話せる？");
assert.equal(await page.locator("#messages .error").count(), 0);

// 口調が崩れやすいモデルでは、キャラクターを選んだときだけ知らせ、入れてあるモデルをすすめる
await fs.writeFile(path.join(models, OSS), "");
await fs.writeFile(path.join(models, RPMAX), "");
await page.reload();
await page.waitForFunction((file) => [...document.getElementById("model-select").options].some((o) => o.value === file), OSS);
const advice = page.locator("#character-advice");
const useModel = async (file) => {
  await page.selectOption("#model-select", file);
  await page.waitForFunction(async (name) => (await window.api.getState()).settings.modelFile === name, file);
};
await useModel(OSS);
await page.click("#new-chat");
assert.equal(await advice.isVisible(), false);
await pick("ゲンさん");
assert.match((await advice.innerText()).replace(/\s+/g, ""), /^gpt-oss20Bは、キャラクターの口調が崩れやすいモデルです。Gemma412Bを入れる$/);
await fs.writeFile(path.join(models, GEMMA), "");
await page.reload();
await page.waitForFunction((file) => [...document.getElementById("model-select").options].some((o) => o.value === file), GEMMA);
await useModel(RPMAX);
await page.click("#new-chat");
await pick("ゲンさん");
assert.match(await advice.innerText(), /RPMax v1\.2は、キャラクターの口調が崩れやすい/);
await shot("weak-model");
await advice.getByText("Gemma 4 12Bに切り替える").click();
await page.waitForFunction(async (file) => (await window.api.getState()).settings.modelFile === file, GEMMA);
assert.equal(await advice.isVisible(), false);
await useModel("other.gguf");

// 注意書きのあるモデルは、確かめてから使う。回答のランダムさは、ほかのモデルと別に覚える
await page.selectOption("#model-select", VENICE);
await page.waitForSelector("#prompt-dialog[open]");
await shot("warning");
await page.click("#prompt-cancel");
await page.waitForFunction(() => document.getElementById("model-select").value === "other.gguf");
await page.selectOption("#model-select", VENICE);
await page.click("#prompt-dialog button.primary");
await page.waitForFunction(async (file) => (await window.api.getState()).settings.modelFile === file, VENICE);
await page.click("#open-settings");
await page.click("#set-tab-ai");
assert.equal(await page.inputValue("#set-temp"), "0.15");
await shot("temperature");
await page.locator("#set-temp").fill("0.3");
await page.click("#save-settings");
await page.waitForFunction(() => !document.getElementById("settings-dialog").open);
await page.selectOption("#model-select", "model.gguf");
await page.selectOption("#model-select", VENICE); // 2回目は確かめない
await page.waitForFunction(async (file) => (await window.api.getState()).settings.modelFile === file, VENICE);
const { settings } = await page.evaluate(() => window.api.getState());
assert.deepEqual([settings.temperature, settings.modelTemperatures], [0.7, { venice: 0.3 }]);
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
