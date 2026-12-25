// 画像作成の画面テスト。sd-cli とモデルは模擬。使い方: xvfb-run -a node test/e2e-image.js 見本.png [会話用のモデル.gguf]
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { IMAGE_MODELS } from "../src/main/image-models.js";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const sdDir = path.join(dataDir, "sd");
await fs.mkdir(sdDir);
// 説明に「失敗」とあれば失敗し、「長い」とあれば止めるまで終わらない
await fs.writeFile(path.join(sdDir, "sd-cli"), `#!/bin/sh
echo "$@" >> "${dataDir}/calls.txt"
echo "| 2/8 - 1.20s/it"
case "$*" in *失敗*) echo "[E] test failure"; exit 1;; *長い*) exec sleep 60;; esac
sleep 1
while [ "$1" != "-o" ]; do shift; done
cp "${path.resolve(process.argv[2])}" "$2"
`, { mode: 0o755 });
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_SD_DIR: sdDir };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const images = () => fs.readdir(path.join(dataDir, "images")).catch(() => []);
const send = async (text) => {
  await page.fill("#input", text);
  await page.press("#input", "Enter");
};
const idle = () => page.waitForFunction(() => document.getElementById("send").textContent === "送信");

// モデルがなければ、モデル画面を開く
await page.locator("#models-dialog [data-close]").click();
await page.check("#image-mode");
const card = (id) => page.locator(`#image-models [data-id="${id}"]`);
await card("sdxl").scrollIntoViewIfNeeded();
await shot("image-models");
assert.equal(await page.locator("#image-models .model").count(), IMAGE_MODELS.length);
// 使用条件への同意が必要なモデルは、断るとダウンロードしない
await card("krea-2").getByText("ダウンロード").click();
await page.locator("#prompt-dialog[open]").waitFor();
await shot("image-terms");
await page.click("#prompt-cancel");
assert.equal(await card("krea-2").locator("progress").count(), 0);
await fs.mkdir(path.join(dataDir, "image-models"));
const install = async (id) => {
  for (const { name, size } of IMAGE_MODELS.find((m) => m.id === id).files) {
    const file = path.join(dataDir, "image-models", name);
    await fs.writeFile(file, "");
    await fs.truncate(file, size);
  }
};
for (const id of ["z-image", "krea-2", "sdxl"]) await install(id);
await page.reload();
await page.locator("#models-dialog [data-close]").click(); // 会話用のモデルはないまま
await page.check("#image-mode");
assert.equal(await page.locator("#models-dialog").isVisible(), false);

await page.selectOption("#image-size", "wide");
assert.equal(await page.inputValue("#image-model-select"), "z-image");
assert.equal(await page.locator("#image-model-select option").count(), 3);
await send("居酒屋の入口、イラスト風");
await page.getByText("画像を作っています… 2/8").waitFor();
await page.locator(".msg img.image").waitFor();
await idle();
await page.waitForFunction(() => document.querySelector(".msg img.image").naturalWidth > 0);
await shot("image-made");

// もう1枚作っても、前の画像は残る
await page.getByText("もう1枚作る").click();
await page.waitForFunction(() => document.querySelectorAll(".msg img.image").length === 2);
await idle();
assert.equal((await images()).length, 2);
const target = path.join(dataDir, "保存.png");
await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ filePath }); }, target);
await page.locator(".msg .actions button", { hasText: "保存" }).first().click();
await page.getByText("画像を保存しました").waitFor();
assert.deepEqual(await fs.readFile(target), await fs.readFile(process.argv[2]));

// 停止と失敗
await send("長い処理");
await page.getByText("画像を作っています… 2/8").waitFor();
await page.click("#send");
await idle();
await page.locator(".msg .actions", { hasText: "停止しました" }).waitFor();
await send("失敗する説明");
await page.getByText("画像を作れませんでした").waitFor();
await idle();
assert.equal((await images()).length, 2);

// モデルを切り替える。選んだものは覚えておく
const calls = () => fs.readFile(path.join(dataDir, "calls.txt"), "utf8").then((text) => text.trim().split("\n"));
await page.selectOption("#image-model-select", "sdxl");
await page.waitForFunction(async () => (await window.api.getState()).settings.imageModel === "sdxl");
const before = (await calls()).length;
await send("夕焼けの柴犬"); // 会話用のモデルがないので、英語に直せない
await page.getByText("日本語で頼むには").waitFor();
await idle();
assert.equal((await calls()).length, before);
await send("a dog at sunset");
await idle();
await page.locator(".msg .actions", { hasText: "Stable Diffusion XL" }).last().waitFor();
assert.match((await calls()).at(-1), /--model .*sd_xl_base.*a dog at sunset.*--steps 25/);
await page.selectOption("#image-model-select", "krea-2");
await page.waitForFunction(async () => (await window.api.getState()).settings.imageModel === "krea-2");
await send("ヌード");
await page.getByText("性的な画像の指示を受け付けません").last().waitFor();
await idle();
assert.equal((await calls()).length, before + 1);
await shot("image-select");
// 使っているモデルを消すと、残りのモデルに切り替わる
await page.click("#open-models");
await card("krea-2").getByText("削除").click();
await page.click("#prompt-dialog button.primary");
await card("krea-2").getByText("ダウンロード").waitFor();
await page.locator("#models-dialog [data-close]").click();
assert.equal(await page.inputValue("#image-model-select"), "z-image");

// 会話用のモデルがあれば、日本語の指示を英語に直してから描く
if (process.argv[3]) {
  await fs.symlink(path.resolve(process.argv[3]), path.join(dataDir, "models", "model.gguf"));
  await page.evaluate(() => window.api.saveSettings({ modelFile: "model.gguf", imageModel: "sdxl" }));
  await page.reload();
  await page.check("#image-mode");
  await page.locator("#chat-list .open").first().click();
  await send("かわいい猫のロゴ、シンプル、白い背景");
  await page.getByText("英語にした指示").waitFor({ timeout: 90000 });
  await idle();
  const line = (await calls()).at(-1);
  console.log(await page.getByText("英語にした指示").innerText());
  assert.match(line, /--prompt [\x20-\x7e]+ --cfg-scale 7.0/);
  await shot("image-english");
}

// 開き直しても画像が出て、会話を消すと画像も消える
await page.click("#new-chat");
await page.locator("#chat-list .open").first().click();
await page.waitForFunction(() => document.querySelectorAll(".msg img.image")[1]?.naturalWidth > 0);
const id = await page.evaluate(() => window.api.listChats().then((chats) => chats[0].id));
await page.evaluate((chatId) => window.api.deleteChat(chatId), id);
assert.deepEqual(await images(), []);
assert.match(await fs.readFile(path.join(dataDir, "calls.txt"), "utf8"), /-W 1344 -H 768/);
assert.deepEqual(errors, []);
await app.close();
console.log("OK");
