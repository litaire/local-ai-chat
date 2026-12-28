// 返事の枠ごとのコピーと、キャラクターの設定のまとめてコピー・貼り付けの画面テスト。会話用のモデルの答えは模擬。
// 使い方: xvfb-run -a -s "-screen 0 1400x900x24" node test/e2e-copy.js
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
for (const dir of ["models", "characters"]) await fs.mkdir(path.join(dataDir, dir));
const write = (name, value) => fs.writeFile(path.join(dataDir, name), JSON.stringify(value));
await fs.writeFile(path.join(dataDir, "models", "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf"), ""); // 名前を見るだけで、読み込まない
await write("settings.json", { webExplained: true, browserExplained: true, theme: process.env.THEME ?? "light" });
await write("characters/c1.json", { id: "c1", name: "ミナ", personality: "喫茶店の店員", speech: "一人称は「あたし」", style: "短く答える", createdAt: 1 });

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_NO_TITLES: "1" };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : [])], env, colorScheme: null });
const page = await app.firstWindow();
page.setDefaultTimeout(10000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
await app.evaluate(({ ipcMain, BrowserWindow }) => {
  const replace = (name, handler) => {
    ipcMain.removeHandler(`api:${name}`);
    ipcMain.handle(`api:${name}`, async (_event, arg) => ({ value: await handler(arg) }));
  };
  replace("prepare", () => {});
  replace("draftMemory", () => ({ text: "" }));
  replace("generate", async ({ id }) => {
    BrowserWindow.getAllWindows()[0].webContents.send("engine-event", { id, type: "chunk", kind: "text", text: globalThis.reply });
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    return { stopReason: "eogToken", tokensPerSecond: 60 };
  });
});
const readClipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());
/** コピーが終わるのを待ってから、中身を確かめる。 */
const copied = async (expected) => {
  for (let i = 0; i < 40 && await readClipboard() !== expected; i++) await page.waitForTimeout(50);
  assert.equal(await readClipboard(), expected);
};
const setClipboard = (text) => app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text);
const say = async (text, reply) => {
  await app.evaluate((_electron, value) => { globalThis.reply = value; }, reply);
  const before = await page.locator("#messages .msg.assistant .actions").count();
  await page.fill("#input", text);
  await page.press("#input", "Enter");
  await page.waitForFunction((count) => document.querySelectorAll("#messages .msg.assistant .actions").length > count, before);
};
const frames = page.locator("#messages .msg.assistant").last().locator("pre");
const field = (key) => page.inputValue(`#character-${key}`);
const note = () => page.locator("#sheet-note").innerText();
await page.waitForFunction(() => document.getElementById("model-select").value);

// 枠ごとに、中の文だけをコピーする。文章の枠は折り返し、コードの枠はそのまま
const long = "お疲れ様です。明日の会議の開始を、30分遅らせていただけないでしょうか。".repeat(6);
await say("お願いのメールをコピペできるように出して", `どうぞ。\n\n**件名**\n\`\`\`\n会議の時間変更のお願い\n\`\`\`\n\n**本文**\n\`\`\`\n${long}\n\nよろしくお願いいたします。\n\`\`\`\n\n\`\`\`js\nconst a = 1; // 数\n\`\`\``);
assert.equal(await frames.count(), 3);
assert.deepEqual(await frames.evaluateAll((nodes) => nodes.map((n) => n.classList.contains("prose"))), [true, true, false]);
assert.ok(await frames.nth(1).evaluate((n) => n.scrollWidth <= n.clientWidth));
await frames.nth(1).locator(".copy").click();
await copied(`${long}\n\nよろしくお願いいたします。`);
await frames.nth(2).locator(".copy").click();
await copied("const a = 1; // 数");
await shot("1-frames");

// 小さいモデルが囲みを忘れても、枠に入れる。頼んでいなければ、そのまま出す
const mail = "件名：会議の時間変更\n\nお疲れ様です。明日の会議を30分遅らせていただけますと助かります。よろしくお願いいたします。";
await say("これもコピペできるように出して", mail);
assert.equal(await frames.count(), 1);
await frames.locator(".copy").click();
await copied(mail);
await say("ありがとう", mail);
assert.equal(await frames.count(), 0);

// キャラクターの設定を欄ごとに出し、返事の「コピー」から、編集画面へまとめて貼り付ける
const sheet = "設定をまとめました。\n\n**名前**\n```\nリン\n```\n\n**性格と設定**\n```\n17歳の元気な剣士\n\n■ 名前\n- 名前は「リン」\n```\n\n**口調**\n```\n一人称は「ボク」。語尾は「〜だぞ」\n```\n\n**見た目**\n```\n赤い髪のポニーテール\n```\n\n**最初のあいさつ**\n```\nやあ！ボクはリンだぞ！\n```";
await say("キャラクターの設定を出して", sheet);
assert.equal(await frames.count(), 5);
await shot("2-sheet");
await page.locator("#messages .msg.assistant").last().locator(".actions").getByText("コピー", { exact: true }).click();
await copied(sheet);
await page.click("#open-characters");
await page.locator("#character-list .model").getByText("編集").click();
await page.click("#sheet-paste");
await page.waitForFunction(() => document.getElementById("character-name").value === "リン");
assert.equal(await field("personality"), "17歳の元気な剣士\n\n■ 名前\n- 名前は「リン」");
assert.equal(await field("appearance"), "赤い髪のポニーテール");
assert.equal(await field("style"), "短く答える"); // 書かれていない欄は変えない
assert.match(await note(), /「名前」「性格と設定」「口調」「見た目」「最初のあいさつ」に入れました。まだ保存していません/);
assert.equal(await page.locator("#trial-messages .msg").innerText(), "やあ！ボクはリンだぞ！");
await shot("3-paste");
const saved = () => page.evaluate(async () => (await window.api.listCharacters()).map(({ name, speech }) => [name, speech]));
assert.deepEqual(await saved(), [["ミナ", "一人称は「あたし」"]]); // 保存を押すまで変わらない
await page.click("#sheet-undo");
assert.deepEqual([await field("name"), await field("appearance")], ["ミナ", ""]);
assert.equal(await page.locator("#sheet-undo").isVisible(), false);

// まとめてコピーすると、そのまま貼り付けて戻せる形になる
await page.click("#sheet-copy");
await page.waitForFunction(() => document.getElementById("sheet-copy").textContent === "コピーしました");
await copied("**名前**\n```\nミナ\n```\n\n**性格と設定**\n```\n喫茶店の店員\n```\n\n**口調**\n```\n一人称は「あたし」\n```\n\n**返答の仕方**\n```\n短く答える\n```");

// どの欄かを決められない文章では、何も変えない
await setClipboard("**名前**\n```\nゆう\n```\n**名前**\n```\nアリシア\n```");
await page.click("#sheet-paste");
await page.waitForFunction(() => document.getElementById("sheet-note").textContent.includes("2つ以上"));
await setClipboard("今日はいい天気です");
await page.click("#sheet-paste");
await page.waitForFunction(() => document.getElementById("sheet-note").textContent.includes("見つかりません"));
assert.equal(await field("name"), "ミナ");

// 上限を超えた分は切らずに入れて、知らせる
await setClipboard(`【最初のあいさつ】\n${"あ".repeat(501)}`);
await page.click("#sheet-paste");
await page.waitForFunction(() => document.getElementById("sheet-note").textContent.includes("上限（500文字）"));
await page.click("#character-save");
await page.waitForFunction(() => document.getElementById("character-error").textContent.includes("500文字まで"));
await setClipboard(sheet);
await page.click("#sheet-paste");
await page.waitForFunction(() => document.getElementById("character-name").value === "リン");
await page.click("#character-save");
await page.waitForFunction(() => !document.getElementById("character-dialog").open);
assert.deepEqual(await saved(), [["リン", "一人称は「ボク」。語尾は「〜だぞ」"]]);
// 開き直すと、前の知らせは残らない
await page.locator("#character-list .model").getByText("編集").click();
assert.equal(await note(), "");
assert.equal(await page.locator("#sheet-undo").isVisible(), false);

assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
