// 名前の変更、自動の題、停止ボタン、「この画像を直す」の画面テスト。画像を作る処理は模擬。使い方: xvfb-run -a node test/e2e-titles.js 見本.png モデル.gguf（1GB未満）
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { IMAGE_MODELS } from "../src/main/image-models.js";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const sdDir = path.join(dataDir, "sd");
for (const dir of ["sd", "models", "image-models", "chats", "projects"]) await fs.mkdir(path.join(dataDir, dir));
await fs.writeFile(path.join(sdDir, "sd-cli"), `#!/bin/sh
echo "$@" >> "${dataDir}/calls.txt"
echo "| 2/8 - 1.20s/it"
sleep 1
while [ "$1" != "-o" ]; do shift; done
cp "${path.resolve(process.argv[2])}" "$2"
`, { mode: 0o755 });
for (const { name, size } of IMAGE_MODELS[0].files) {
  await fs.writeFile(path.join(dataDir, "image-models", name), "");
  await fs.truncate(path.join(dataDir, "image-models", name), size);
}
await fs.symlink(path.resolve(process.argv[3]), path.join(dataDir, "models", "model.gguf"));
await fs.writeFile(path.join(dataDir, "settings.json"), JSON.stringify({ modelFile: "model.gguf", openProjects: ["p1"] }));
const old = (id, title, more) => fs.writeFile(path.join(dataDir, "chats", `${id}.json`), JSON.stringify({ id, title, kind: "chat", createdAt: 1, updatedAt: 1, messages: [{ role: "user", content: "京都を2日で回る旅行の計画を立てて" }, { role: "assistant", content: "1日目は清水寺、2日目は嵐山です。" }], ...more }));
await old("a", "京都を2日で回る旅行の計画を立てて");
await old("b", "ほかの会話", { updatedAt: 2 });
await fs.writeFile(path.join(dataDir, "projects", "p1.json"), JSON.stringify({ id: "p1", name: "旅", instructions: "", files: [], folders: [], createdAt: 1 }));

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_SD_DIR: sdDir };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const send = async (text) => { await page.fill("#input", text); await page.press("#input", "Enter"); };
const idle = () => page.waitForFunction(() => document.getElementById("send").textContent === "送信", null, { timeout: 180000 });
const pictures = async (count) => { await page.waitForFunction((n) => document.querySelectorAll(".msg img.image").length === n, count, { timeout: 180000 }); await idle(); };
const titles = () => page.locator("#chat-list .open").allInnerTexts();
const row = (text) => page.locator(".chat-item .open", { hasText: text });
const read = (id) => page.evaluate((v) => window.api.getChat(v), id);
const newest = () => page.evaluate(async () => window.api.getChat((await window.api.listChats())[0].id));
/** check が true を返すまで待つ。waitForFunction は、非同期の関数の結果を待たない。 */
const until = async (check) => {
  for (let i = 0; !await check(); i++) {
    assert.ok(i < 300, `待っても変わりません: ${check}`);
    await page.waitForTimeout(200);
  }
};
const settled = () => until(async () => !(await newest()).untitled);
const calls = () => fs.readFile(path.join(dataDir, "calls.txt"), "utf8").then((text) => text.trim().split("\n"));

// ダブルクリックで、その場で名前を変える
await row("ほかの会話").click();
await page.waitForTimeout(250); // 開いて一覧が描き直された後に、2回目を押す
await row("ほかの会話").click();
await page.locator(".rename").waitFor();
await page.waitForTimeout(500); // 1回目のクリックで会話が開いても、書き換えは続く
assert.ok(await page.locator(".rename").evaluate((node) => node === document.activeElement));
await shot("rename");
await page.keyboard.type("買い物メモ");
await page.keyboard.press("Enter");
await row("買い物メモ").waitFor();
assert.equal((await read("b")).title, "買い物メモ");
// Escと空では、元の名前のまま。ほかの場所を押すと決まる
await row("買い物メモ").dblclick();
await page.keyboard.type("やめる");
await page.keyboard.press("Escape");
await row("買い物メモ").dblclick();
await page.fill(".rename", " ");
await page.keyboard.press("Enter");
assert.deepEqual(await titles(), ["買い物メモ", "京都を2日で回る旅行の計画を立てて"]);
await row("買い物メモ").dblclick();
await page.fill(".rename", "買い物");
await page.click("#messages");
await until(async () => (await read("b")).title === "買い物");
await row("旅").first().dblclick();
await page.fill(".rename", "旅行");
await page.keyboard.press("Enter");
await page.locator("#project-list .open", { hasText: "旅行" }).waitFor();
assert.equal(await page.locator(".project h1").innerText(), "旅行");

// 今あるチャットは、「…」から付け直す。ほかは変えない
await page.locator("#chat-list .chat-item", { hasText: "京都" }).locator(".more").click();
await shot("title-menu");
await page.locator("#item-menu button", { hasText: "名前を自動で付ける" }).click();
await page.waitForFunction(() => document.getElementById("engine-status").textContent !== "名前を付けています…" && !/読み込み/.test(document.getElementById("engine-status").textContent), null, { timeout: 60000 });
await page.waitForTimeout(300);
console.log("付け直した題:", (await read("a")).title, "/", await page.locator("#engine-status").innerText());
assert.equal((await read("b")).title, "買い物");

// 生成中は赤い「停止」になり、終わると緑の「送信」に戻る。最初の返答の後に題が付く
await page.click("#new-chat");
const color = () => page.locator("#send").evaluate((node) => getComputedStyle(node).backgroundColor);
const green = await color();
await send("カレーの作り方を短く教えて");
await page.waitForFunction(() => document.getElementById("send").textContent === "停止");
await page.mouse.move(0, 0);
const red = await color();
assert.notEqual(red, green);
await shot("stop-red");
await page.keyboard.press("Control+f"); // 検索を閉じるEscでは、生成を止めない
await page.fill("#find input", "カレー");
await page.keyboard.press("Escape");
await page.locator("#find").waitFor({ state: "hidden" });
assert.equal(await page.locator("#send").textContent(), "停止");
await idle();
assert.equal(await color(), green);
// 題を作っている間も、次のメッセージを送れる
await send("辛くするには？");
await idle();
assert.equal((await newest()).messages.length, 4);
assert.ok(!(await newest()).messages.some((m) => m.error), JSON.stringify((await newest()).messages));
await settled();
console.log("自動の題:", (await newest()).title);
assert.ok((await newest()).title);
// 自分で付けた名前は、その後も変わらない
await page.locator("#chat-list .open").first().dblclick();
await page.fill(".rename", "自分の名前");
await page.keyboard.press("Enter");
await send("ありがとう");
await idle();
await page.waitForTimeout(1500);
assert.equal((await newest()).title, "自分の名前");

// 「画像」では、作った画像を自動で元にしない。直すときだけ選ぶ
await page.click("#screen-image");
await send("公園のベンチで笑う女性");
await pictures(1);
assert.equal(await page.locator("#image-source").isVisible(), false);
await send("a red car");
await pictures(2);
assert.doesNotMatch((await calls()).at(-1), /--init-img|公園/);
await settled();
console.log("画像の題:", (await newest()).title);
await shot("image-fresh");
await page.locator(".image-tools").getByText("この画像を直す").first().click();
await page.locator("#image-source").waitFor();
await page.waitForTimeout(300);
await shot("image-edit");
await send("夜にして");
await pictures(3);
assert.match((await calls()).at(-1), /--init-img/);
const image = (await newest()).messages.at(-1).image;
assert.deepEqual(image.requests, ["公園のベンチで笑う女性", "夜にして"]);
assert.equal(await page.locator("#source-image").getAttribute("data-file"), image.file); // 続けて直せる
await page.click("#source-clear");
assert.equal(await page.locator("#image-source").isVisible(), false);
await page.locator(".image-tools").getByText("この画像を直す").last().click();
await page.click("#new-chat");
await page.locator("#chat-list .open").first().click();
await page.waitForFunction(() => document.querySelectorAll(".msg img.image").length === 3);
assert.equal(await page.locator("#image-source").isVisible(), false); // 履歴を開くと「新しく作る」に戻る
assert.deepEqual(errors, []);
await app.close();
console.log("OK");
