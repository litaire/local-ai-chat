// 「入れたくないもの」の画面テスト。sd-cli と画像のモデルは模擬。使い方: xvfb-run -a node test/e2e-negative.js 見本.png [会話用のモデル.gguf]
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { IMAGE_MODELS } from "../src/main/image-models.js";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const sdDir = path.join(dataDir, "sd");
await fs.mkdir(sdDir);
await fs.writeFile(path.join(sdDir, "sd-cli"), `#!/bin/sh
printf '%s\\037' "$@" >> "${dataDir}/calls.txt"; echo >> "${dataDir}/calls.txt"
while [ "$1" != "-o" ]; do shift; done
cp "${path.resolve(process.argv[2])}" "$2"
`, { mode: 0o755 });
await fs.mkdir(path.join(dataDir, "image-models"));
for (const id of ["z-image", "animagine-xl", "noobai-xl"]) {
  for (const { name, size } of IMAGE_MODELS.find((m) => m.id === id).files) {
    const file = path.join(dataDir, "image-models", name);
    await fs.writeFile(file, "");
    await fs.truncate(file, size);
  }
}
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_SD_DIR: sdDir };
env.LOCALCHAT_NO_TITLES = "1"; // 題は最初の文のままにする（e2e-titles.js で試す）
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
page.setDefaultTimeout(10000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const calls = () => fs.readFile(path.join(dataDir, "calls.txt"), "utf8").then((text) => text.trim().split("\n").map((line) => line.split("\x1f")), () => []);
const last = async (flag) => { const args = (await calls()).at(-1); const at = args.indexOf(flag); return at < 0 ? null : args[at + 1]; };
const send = async (text) => { await page.fill("#input", text); await page.press("#input", "Enter"); };
/** 直す画像を選んでいれば、新しく作る状態に戻す。 */
const fresh = async () => { if (await page.locator("#source-clear").isVisible()) await page.click("#source-clear"); };
/** いちばん新しい画像を直す。 */
const edit = () => page.locator(".image-tools").getByText("この画像を直す").last().click();
const idle = () => page.waitForFunction(() => document.getElementById("send").textContent === "送信", null, { timeout: 120000 });
/** 画像が count 枚になるまで待つ。失敗していたら、すぐに理由を出す。 */
const pictures = async (count) => {
  await page.waitForFunction((n) => document.querySelectorAll(".msg img.image").length === n || document.querySelector(".msg:last-child .error"), count, { timeout: 180000 });
  assert.equal(await page.locator(".msg img.image").count(), count, await page.locator("#messages").innerText());
  await idle();
};
const selectModel = async (id) => { await page.selectOption("#image-model-select", id); await page.waitForFunction(async (v) => (await window.api.getState()).settings.imageModel === v, id); };
const lastImage = () => page.evaluate(async () => (await window.api.getChat((await window.api.listChats())[0].id)).messages.findLast((m) => m.image).image);
const saved = (id) => page.evaluate(async (v) => (await window.api.getState()).settings.negatives[v], id);
const standard = (id) => IMAGE_MODELS.find((m) => m.id === id).negative;

await page.locator("#models-dialog [data-close]").click();
assert.equal(await page.locator("#negative-box").isVisible(), false); // 「チャット」には出さない
await page.click("#screen-image");
await selectModel("animagine-xl");
assert.equal(await page.locator("#negative").isVisible(), false); // 普段は折りたたむ
assert.equal(await page.locator("#negative-state").innerText(), "標準");
await shot("negative-closed");

// 標準のままなら、これまでと同じ内容を渡す
await send("a girl reading in a library");
await pictures(1);
assert.equal(await last("--negative-prompt"), standard("animagine-xl"));

// 編集するとモデルごとに覚え、標準に戻せる
await page.click("#negative-box summary");
assert.equal(await page.inputValue("#negative"), standard("animagine-xl"));
await page.fill("#negative", `${standard("animagine-xl")}, glasses, hat`);
await page.locator("#negative").blur();
assert.equal(await page.locator("#negative-state").innerText(), "glasses、hat");
await selectModel("noobai-xl");
assert.equal(await page.inputValue("#negative"), standard("noobai-xl"));
await page.fill("#negative", "text");
await page.click("#negative-reset");
assert.equal(await page.inputValue("#negative"), standard("noobai-xl"));
assert.equal(await saved("noobai-xl"), undefined);
await selectModel("animagine-xl");
assert.match(await page.inputValue("#negative"), /glasses, hat$/);
await page.waitForTimeout(200);
await page.reload();
await page.locator("#models-dialog [data-close]").click();
await page.click("#screen-image");
assert.match(await page.inputValue("#negative"), /glasses, hat$/);
await send("a woman in a cafe");
await pictures(1);
assert.match(await last("--negative-prompt"), /^nsfw, .*blurry, glasses, hat$/);
await page.locator(".image-prompt summary").last().click();
assert.match(await page.locator(".image-prompt dl").last().innerText(), /入れたくないもの\s+nsfw/);

// 作り直しでは、その画像で使った内容から始まり、モデルを変えると加えた分だけを移す
await page.locator(".image-tools").getByText("作り直す").click();
await page.click("#redraw-negative-box summary");
assert.match(await page.inputValue("#redraw-negative"), /glasses, hat$/);
await page.selectOption("#redraw-model", "noobai-xl");
assert.equal(await page.inputValue("#redraw-negative"), `${standard("noobai-xl")}, glasses, hat`);
await page.selectOption("#redraw-model", "z-image");
assert.equal(await page.inputValue("#redraw-negative"), "glasses, hat");
await page.selectOption("#redraw-model", "animagine-xl");
await page.fill("#redraw-negative", "hat");
await shot("negative-redraw");
await page.click("#redraw-form button.primary");
await pictures(2);
assert.equal(await last("--negative-prompt"), "hat");
assert.match(await saved("animagine-xl"), /glasses, hat$/); // 作り直しの画面での変更は、その画像だけ
// 同じ条件で作る
await page.locator(".image-tools .more").last().click();
await page.locator("#item-menu button", { hasText: "同じ条件で作る" }).click();
assert.equal(await page.inputValue("#redraw-negative"), "hat");
const before = (await calls()).at(-1).filter((v) => !v.endsWith(".png"));
await page.click("#redraw-form button.primary");
await pictures(3);
assert.deepEqual((await calls()).at(-1).filter((v) => !v.endsWith(".png")), before);

// お気に入りには、標準から変えた内容も残る
await page.fill("#input", "a red house");
await page.click("#favorites");
await page.click("#add-favorite");
await page.getByText("入れたくないもの: glasses、hat").waitFor();
await shot("negative-favorite");
await page.locator("#favorites-dialog [data-close]").click();
await page.fill("#input", "");
await page.click("#negative-box summary"); // 開き直した後は、折りたたまれている
await page.click("#negative-reset");
await selectModel("noobai-xl");
await page.click("#favorites");
await page.locator("#favorite-list").getByText("使う").click();
assert.equal(await page.inputValue("#input"), "a red house");
assert.equal(await page.inputValue("#negative"), `${standard("noobai-xl")}, glasses, hat`);

// まとめたプロンプトにも付き、その場で直して使える
await page.click("#merge-prompt");
await idle();
const avoid = page.getByLabel("まとめた、入れたくないもの");
assert.equal(await avoid.inputValue(), "hat");
await avoid.fill("hat, scarf");
await page.locator(".merged").getByText("この内容で作る").click();
await pictures(4);
assert.equal(await last("--negative-prompt"), `${standard("noobai-xl")}, glasses, hat, scarf`);

// 制限は、この欄にも働く。未成年と読める人物では、消した nsfw を戻す
await page.click("#new-chat");
await selectModel("animagine-xl");
const count = (await calls()).length;
await page.fill("#negative", "clothes");
await send("a little girl in a park");
await page.getByText("この内容の画像は作れません").waitFor();
await idle();
assert.equal((await calls()).length, count);
await page.click("#new-chat");
await page.fill("#negative", "hat");
await send("a little girl in a park");
await pictures(1);
assert.equal(await last("--negative-prompt"), "nsfw, hat");
await page.click("#negative-reset");

// 効かないモデルでは、そのことを出す。会話用のモデルがなければ使わない
await selectModel("z-image");
assert.equal(await page.inputValue("#negative"), "");
assert.match(await page.locator("#negative-state").innerText(), /直接は効きません/);
assert.match(await page.locator("#negative-note").innerText(), /ネガティブプロンプトは効きません。.*会話用のモデルが必要/);
await page.fill("#negative", "眼鏡、帽子");
await fresh();
await send("図書館で本を読む女性");
await pictures(2);
assert.equal(await last("--negative-prompt"), null);
assert.equal(await last("--prompt"), "図書館で本を読む女性");
await page.locator(".image-prompt summary").last().click();
await page.getByText("眼鏡、帽子（言い換えられず、使っていません）").waitFor();

if (process.argv[3]) {
  await fs.symlink(path.resolve(process.argv[3]), path.join(dataDir, "models", "model.gguf"));
  await page.evaluate(() => window.api.saveSettings({ modelFile: "model.gguf" }));
  await page.reload();
  await page.click("#screen-image");
  await page.click("#negative-box summary");
  assert.match(await page.locator("#negative-note").innerText(), /言い換えて、指示に加えます/);
  await shot("negative-turbo");
  await send("カフェで働く女性");
  await pictures(1);
  let image = await lastImage();
  console.log("言い換え:", image.wording);
  if (image.wording) assert.equal(await last("--prompt"), `カフェで働く女性。${image.wording}`);
  await page.locator(".image-prompt summary").last().click();
  await page.locator(".image-prompt").last().scrollIntoViewIfNeeded();
  await shot("negative-rephrased");
  await selectModel("animagine-xl");
  await page.fill("#negative", `${standard("animagine-xl")}, 眼鏡、帽子`);
  await fresh();
  await send("a woman in a garden");
  await pictures(2);
  image = await lastImage();
  console.log("英語:", image.wording);
  assert.ok(image.wording.startsWith(standard("animagine-xl")) && image.wording.length > standard("animagine-xl").length);
  assert.equal(await last("--negative-prompt"), image.wording);
  await page.locator(".image-prompt summary").last().click();
  await page.locator(".image-prompt").last().scrollIntoViewIfNeeded();
  await shot("negative-translated");
}
assert.deepEqual(errors, []);
await app.close();
console.log("OK");
