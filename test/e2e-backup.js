// キャラクターの見た目、お気に入り、ショートカットキー、通知、一番下へ戻るボタン、容量、バックアップの画面テスト。sd-cli とモデルは模擬。
// 使い方: xvfb-run -a node test/e2e-backup.js 見本.png [ほかの見本.png …]
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { IMAGE_MODELS } from "../src/main/image-models.js";

const samples = process.argv.slice(2);
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const file = (...names) => path.join(dataDir, ...names);
for (const dir of ["models", "chats", "images", "sd", "image-models"]) await fs.mkdir(file(dir));
await fs.writeFile(file("sd", "sd-cli"), `#!/bin/sh
echo "$@" >> "${file("calls.txt")}"
echo "| 2/8 - 1.20s/it"
case "$*" in *長い*) exec sleep 60;; esac
sleep 1
while [ "$1" != "-o" ]; do shift; done
cp "${path.resolve(samples[0])}" "$2"
`, { mode: 0o755 });
const sparse = async (name, size) => { await fs.writeFile(name, ""); await fs.truncate(name, size); };
for (const { name, size } of IMAGE_MODELS.find((m) => m.id === "z-image").files) await sparse(file("image-models", name), size);
await sparse(file("image-models", `${IMAGE_MODELS.find((m) => m.id === "sdxl").files[0].name}.part`), 2.5e9);
const text = Array.from({ length: 40 }, (_, i) => `${i + 1}日目は、海沿いの町を歩きます。`).join("\n\n");
await fs.writeFile(file("chats", "trip.json"), JSON.stringify({ id: "trip", kind: "chat", title: "旅行の計画", createdAt: 1, updatedAt: 5, messages: [{ role: "user", content: "予定を考えて", createdAt: 1 }, { role: "assistant", content: text, createdAt: 1 }] }));
const drawn = [];
for (let i = 0; i < 9; i++) {
  const name = `${randomUUID()}.png`;
  await fs.copyFile(samples[i % samples.length], file("images", name));
  drawn.push({ role: "user", content: `風景${i}`, createdAt: 1000 + i }, { role: "assistant", content: "", createdAt: 1000 + i, model: "Z-Image Turbo", imageSize: "square", image: { file: name, width: 1024, height: 1024, seed: 1, ms: 9000, prompt: `風景${i}`, requests: [`風景${i}`] } });
}
await fs.writeFile(file("chats", "art.json"), JSON.stringify({ id: "art", kind: "image", title: "風景の絵", createdAt: 1, updatedAt: 1, messages: drawn }));
await fs.copyFile(samples[0], file("images", `${randomUUID()}.png`)); // どの会話にも残っていない画像

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_SD_DIR: file("sd") };
env.LOCALCHAT_NO_TITLES = "1"; // 題は最初の文のままにする（e2e-titles.js で試す）
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : [])], env });
const page = await app.firstWindow();
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name) => process.env.SHOTS_DIR && page.waitForTimeout(400).then(() => page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) }));
const idle = () => page.waitForFunction(() => document.getElementById("send").textContent === "送信");
process.on("uncaughtException", async (error) => { console.error(error); await shot("failed"); process.exit(1); });
const isOpen = (id) => page.evaluate((name) => document.getElementById(name).open, id);
const calls = () => fs.readFile(file("calls.txt"), "utf8").then((all) => all.trim().split(/\n(?=--)/));
const pictures = (count) => page.waitForFunction((n) => document.querySelectorAll(".msg img.image").length === n, count);
const send = async (content) => { await page.fill("#input", content); await page.press("#input", "Enter"); };
/** 直す画像を選んでいれば、新しく作る状態に戻す。 */
const fresh = async () => { if (await page.locator("#source-clear").isVisible()) await page.click("#source-clear"); };
/** いちばん新しい画像を直す。 */
const edit = () => page.locator(".image-tools").getByText("この画像を直す").last().click();
const pick = async (name) => { await page.click("#character"); await page.locator("#item-menu button", { hasText: name }).click(); };
const agree = () => page.click("#prompt-dialog button.primary");
/** 画面が開き直されるのを待つ。 */
const reloaded = async (action) => {
  await page.evaluate(() => { window.before = true; });
  await action();
  await page.waitForFunction(() => !window.before && document.getElementById("backup-dialog")?.open);
};
await page.locator("#models-dialog [data-close]").click(); // 会話用のモデルはない

// 一番下へ戻るボタン
await page.locator("#chat-list .open", { hasText: "旅行の計画" }).click();
assert.equal(await page.locator("#to-bottom").isVisible(), false);
await page.evaluate(() => { document.getElementById("messages").scrollTop = 300; });
await page.locator("#to-bottom").waitFor();
await shot("bottom");
await page.click("#to-bottom");
await page.locator("#to-bottom").waitFor({ state: "hidden" });
await page.evaluate(() => { document.getElementById("messages").scrollTop = 0; });
await page.locator("#to-bottom").waitFor();
await page.keyboard.press("Control+End");
await page.locator("#to-bottom").waitFor({ state: "hidden" });

// ショートカットキー
await page.keyboard.press("Control+/");
assert.ok(await isOpen("shortcuts-dialog"));
await shot("shortcuts");
await page.keyboard.press("Control+n"); // ダイアログの後ろでは動かない
assert.equal(await page.locator("#messages .msg").count(), 2);
await page.keyboard.press("Escape");
await page.keyboard.press("Control+Shift+F");
assert.equal(await page.evaluate(() => document.activeElement.id), "search");
await page.keyboard.press("Control+n");
assert.equal(await page.locator("#messages .msg").count(), 0);
await page.keyboard.press("Control+2");
await page.waitForFunction(() => document.body.dataset.screen === "image");

// 見た目が未登録なら、登録してからそのまま選べる
await page.evaluate(() => window.api.saveCharacter({ id: "mina", name: "ミナ", personality: "港町の喫茶店で働く", speech: "語尾は「だよ」" }));
await page.reload();
await page.locator("#models-dialog [data-close]").click(); // 会話用のモデルはない
await page.click("#screen-image");
await pick("見た目を登録する");
await page.waitForFunction(() => document.activeElement.id === "character-appearance");
await page.fill("#character-appearance", "24歳の女性。肩までの栗色の髪、緑の瞳。白いシャツに紺のエプロン");
await shot("appearance");
await page.click("#character-save");
await page.waitForFunction(() => /ミナ/.test(document.getElementById("character").textContent));
await send("ミナが朝の港を歩く");
await pictures(1);
await idle();
await page.locator(".image-prompt summary").click();
await shot("look");
assert.match((await calls()).at(-1), /--prompt 主役はミナ。主役の見た目: 24歳の女性。肩までの栗色の髪.*\nミナが朝の港を歩く/);
// 続けて直すときは、見た目をくり返さない
await edit();
await send("夕方にして");
await pictures(2);
await idle();
assert.equal((await calls()).at(-1).match(/肩までの栗色の髪/g).length, 1);
assert.match((await calls()).at(-1), /夕方にして/);
let last = await page.evaluate(async () => (await window.api.getChat((await window.api.listChats())[0].id)));
assert.deepEqual([last.characterId, last.messages.at(-1).image.character.name, last.messages.at(-1).image.requests.length, last.messages.at(-1).speaker], ["mina", "ミナ", 3, undefined]);
// 作り直しでも、記録が残る
await page.locator(".image-tools").getByText("作り直す").last().click();
await page.click("#redraw-form button.primary");
await pictures(3);
await idle();
last = await page.evaluate(async () => (await window.api.getChat((await window.api.listChats())[0].id)));
assert.equal(last.messages.at(-1).image.character.id, "mina");

// お気に入り。画像と入力欄から加え、書きかけの後に続けて入れる
await page.locator(".image-tools .more").last().click();
await page.locator("#item-menu button", { hasText: "お気に入り" }).click();
await page.getByText("お気に入りに加えました").waitFor();
await page.fill("#input", "水彩画風、やわらかい光");
await page.click("#favorites");
await page.click("#add-favorite");
await page.waitForFunction(() => document.querySelectorAll(".favorite").length === 2);
await page.locator(".favorite").first().getByText("直す").click();
await page.fill(".favorite input", "水彩");
await page.locator(".favorite").first().getByText("保存").click();
await page.locator(".favorite b", { hasText: /^水彩$/ }).waitFor();
await shot("favorites");
await page.keyboard.press("Escape");
await page.fill("#input", "灯台");
await page.click("#favorites");
await page.locator(".favorite").first().getByText("使う").click();
assert.equal(await page.inputValue("#input"), "灯台\n水彩画風、やわらかい光");
await page.fill("#input", "");

// 別のアプリを使っている間に終わると、会話の題だけを知らせる。Escで止めたときは知らせない
await app.evaluate(({ BrowserWindow, Notification }) => {
  globalThis.focused = false;
  globalThis.shown = [];
  BrowserWindow.getAllWindows()[0].isFocused = () => globalThis.focused;
  Notification.isSupported = () => true;
  Notification.prototype.show = function show() { globalThis.shown.push([this.title, this.body]); globalThis.notice = this; };
});
const shown = () => app.evaluate(() => globalThis.shown);
await fresh();
await send("長い処理");
await page.getByText("画像を作っています… 2/8").waitFor();
await page.keyboard.press("Escape");
await idle();
await send("砂浜");
await pictures(4);
await idle();
await page.waitForTimeout(300);
assert.deepEqual(await shown(), [["画像ができました", "ミナが朝の港を歩く"]]);
await page.click("#new-chat");
await app.evaluate(() => { globalThis.notice.emit("click"); globalThis.focused = true; });
await pictures(4); // 押すと、その会話が開く
assert.equal(await page.locator("#image-source").isVisible(), false); // 開き直すと、新しく作る状態になる
await send("岩場");
await pictures(5);
await idle();
assert.doesNotMatch((await calls()).at(-1), /--init-img|港/); // 前の画像も条件も使わない
assert.equal((await calls()).at(-1).match(/肩までの栗色の髪/g).length, 1); // 選んでいるキャラクターの見た目は、新しい画像にも入る
await page.waitForTimeout(300);
assert.equal((await shown()).length, 1);

// 容量の管理
await sparse(file("models", "hf_unsloth_gemma-4-12B-it-qat-UD-Q4_K_XL.gguf"), 7.2e9);
await page.reload();
await page.waitForFunction(() => document.getElementById("model-select").value);
await page.keyboard.press("Control+,");
await page.locator("#open-update").scrollIntoViewIfNeeded();
await shot("settings");
await page.click("#open-storage");
await page.locator("#storage-list").getByText("途中のダウンロード").waitFor();
await shot("storage");
assert.match(await page.locator("#storage-total").innerText(), /アプリのデータ: 16\.\dGB ／ ドライブの空き/);
await page.getByLabel("会話に残っていない画像を削除").click();
await agree();
await page.getByLabel("途中のダウンロードを削除").click();
await agree();
await page.getByText("消してもよいもの").waitFor({ state: "detached" });
assert.equal((await fs.readdir(file("image-models"))).length, 3);
// 画像をまとめて消す
await page.locator("#storage-list").getByText("選んで消す").click();
for (const index of [6, 7, 9]) await page.locator("#gallery > button").nth(index).click();
await page.locator("#gallery > button").nth(9).click();
assert.match(await page.locator("#gallery-count").innerText(), /^2枚・/);
await shot("gallery");
await page.click("#gallery-remove");
await agree();
await page.waitForFunction(() => document.querySelectorAll("#gallery > button").length === 12);
assert.equal((await fs.readdir(file("images"))).length, 12);
await page.locator("#gallery-dialog [data-close]").click();
await page.locator("#storage-list").getByText("12枚").waitFor();
await page.locator("#storage-dialog [data-close]").click();

// バックアップを作り、データを変えてから、入れ替えて戻す
await page.click("#open-backup");
await shot("backup");
const target = path.join(dataDir, "控え.tar");
await app.evaluate(({ dialog }, name) => {
  dialog.showSaveDialog = async () => ({ filePath: name });
  dialog.showOpenDialog = async () => ({ filePaths: [name] });
}, target);
await page.click("#backup-create");
await page.getByText("バックアップを保存しました").waitFor();
await shot("backup-made");
await page.evaluate(async () => {
  await window.api.deleteChat("trip");
  await window.api.deleteCharacter("mina");
  await window.api.saveChat({ id: "later", kind: "chat", title: "後の話", createdAt: 1, updatedAt: 9, messages: [{ role: "user", content: "後" }] });
});
await page.click("#backup-open");
await page.getByText("今のデータと入れ替える").waitFor();
await page.locator('[name="backup-mode"][value="replace"]').check();
await shot("restore");
await page.click("#backup-apply");
await reloaded(agree);
assert.match(await page.locator("#backup-status").innerText(), /入れ替えました/);
await shot("restored");
const titles = () => page.evaluate(async () => (await window.api.listChats()).map((c) => c.title).sort());
assert.deepEqual(await titles(), ["ミナが朝の港を歩く", "旅行の計画", "風景の絵"].sort());
assert.equal(await page.evaluate(async () => (await window.api.listCharacters()).length), 1);
// 入れ替える前に戻し、今度は加える
await page.click("#backup-undo");
await reloaded(agree);
assert.deepEqual(await titles(), ["ミナが朝の港を歩く", "後の話", "風景の絵"].sort());
await page.click("#backup-open");
await page.locator("#backup-choice").waitFor();
await reloaded(() => page.click("#backup-apply"));
assert.match(await page.locator("#backup-status").innerText(), /会話1件、画像0枚、プロジェクト0件、キャラクター1件を加えました/);
assert.deepEqual(await titles(), ["ミナが朝の港を歩く", "後の話", "旅行の計画", "風景の絵"].sort());
await fs.writeFile(target, "壊れたもの");
await page.click("#backup-open");
await page.locator("#backup-status", { hasText: "壊れているか" }).waitFor();
await page.keyboard.press("Escape");
await page.waitForFunction(() => !document.getElementById("backup-dialog").open);

// 小さいウィンドウでも、入力欄のボタンが画面の中にある
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720, 500));
await page.waitForFunction(() => innerWidth <= 720);
await page.click("#screen-image");
for (const id of ["favorites", "send", "image-size", "character"]) {
  assert.ok(await page.evaluate((name) => { const { left, right, bottom, width } = document.getElementById(name).getBoundingClientRect(); return width > 0 && left >= 0 && right <= innerWidth && bottom <= innerHeight; }, id), id);
}
await shot("small");
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
