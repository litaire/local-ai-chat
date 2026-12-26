// 画像作成の画面テスト。sd-cli とモデルは模擬。使い方: xvfb-run -a node test/e2e-image.js 見本.png [会話用のモデル.gguf]
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { changeOptions } from "../src/main/image-change.js";
import { IMAGE_MODELS } from "../src/main/image-models.js";

// モデルを読み込んだままの推論プロセス（メモリを300MB以上使うもの）の数
const LOADED_ENGINES = "ps -eo rss,args | grep 'type=utility.*NodeService' | grep -v grep | awk '$1 > 300000' | wc -l";
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const sdDir = path.join(dataDir, "sd");
await fs.mkdir(sdDir);
// 説明に「失敗」とあれば失敗し、「長い」とあれば止めるまで終わらない
await fs.writeFile(path.join(sdDir, "sd-cli"), `#!/bin/sh
echo "$@" >> "${dataDir}/calls.txt"
${LOADED_ENGINES} >> "${dataDir}/engine.txt"
echo "| 2/8 - 1.20s/it"
case "$*" in *失敗*) echo "[E] test failure"; exit 1;; *長い*) exec sleep 60;; esac
sleep 1
while [ "$1" != "-o" ]; do shift; done
cp "${path.resolve(process.argv[2])}" "$2"
`, { mode: 0o755 });
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_SD_DIR: sdDir };
env.LOCALCHAT_NO_TITLES = "1"; // 題は最初の文のままにする（e2e-titles.js で試す）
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
/** 直す画像を選んでいれば、新しく作る状態に戻す。 */
const fresh = async () => { if (await page.locator("#source-clear").isVisible()) await page.click("#source-clear"); };
/** いちばん新しい画像を直す。 */
const edit = () => page.locator(".image-tools").getByText("この画像を直す").last().click();
/** 「変化の大きさ」のバーを動かす。 */
const slide = (id, value) => page.locator(id).evaluate((node, next) => {
  node.value = next;
  node.dispatchEvent(new Event("input"));
  node.dispatchEvent(new Event("change"));
}, value);
/** 画像の「…」のメニューを開いて選ぶ。 */
const more = async (locator, name) => {
  await locator.click();
  await page.locator("#item-menu button", { hasText: name }).click();
};
const idle = () => page.waitForFunction(() => document.getElementById("send").textContent === "送信");

// モデルがなければ、モデル画面を開く
await page.locator("#models-dialog [data-close]").click();
await page.click("#screen-image");
assert.equal(await page.locator("#model-select, #web, #attach, #project-list").filter({ visible: true }).count(), 0);
await shot("image-first");
await page.click("#get-image-model");
await page.locator("#models-dialog[open]").waitFor();
assert.equal(await page.locator("#panel-chat").isVisible(), false);
await page.click("#tab-chat");
assert.equal(await page.locator("#catalog").isVisible(), true);
await shot("models-chat");
await page.click("#tab-image");
const card = (id) => page.locator(`#panel-image [data-id="${id}"]`);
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
await page.click("#screen-image");
assert.equal(await page.locator("#models-dialog").isVisible(), false);
assert.equal(await page.locator("#image-source").isVisible(), false);
await shot("image-empty");

await page.selectOption("#image-size", "wide");
assert.equal(await page.inputValue("#image-model-select"), "z-image");
assert.equal(await page.locator("#image-model-select option").count(), 3);
await send("居酒屋の入口、イラスト風");
await page.getByText("画像を作っています… 2/8").waitFor();
await shot("image-progress");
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
await page.locator(".image-tools button", { hasText: "画像を保存" }).first().click();
await page.getByText("画像を保存しました").waitFor();
assert.deepEqual(await fs.readFile(target), await fs.readFile(process.argv[2]));
// 画像の右クリックでも保存でき、保存先も開ける
await fs.rm(target);
await page.locator(".msg img.image").last().click({ button: "right" });
await shot("image-menu");
await page.locator("#item-menu button", { hasText: "画像を保存" }).click();
await assert.doesNotReject(async () => { for (let i = 0; ; i++) try { return await fs.access(target); } catch (error) { if (i > 20) throw error; await page.waitForTimeout(100); } });
await app.evaluate(({ shell }) => { shell.showItemInFolder = (file) => { globalThis.shown = file; }; });
assert.equal(await page.locator("#image-source").isVisible(), false); // 作った画像を、自動では元にしない
await more(page.locator(".image-tools .more").last(), "保存先のフォルダを開く");
await page.waitForTimeout(300);
assert.equal(path.dirname(await app.evaluate(() => globalThis.shown)), path.join(dataDir, "images"));

// 同じ指示で3枚作り、並べて見比べて、いらない画像を消す
const calls = () => fs.readFile(path.join(dataDir, "calls.txt"), "utf8").then((text) => text.trim().split("\n"));
const pictures = (count) => page.waitForFunction((n) => document.querySelectorAll(".msg img.image").length === n, count);
await page.locator(".image-tools").getByText("作り直す").first().click();
assert.equal(await page.inputValue("#redraw-prompt"), "居酒屋の入口、イラスト風");
assert.equal(await page.inputValue("#redraw-size"), "wide");
assert.equal(await page.inputValue("#redraw-change"), "50"); // 指示を変えなくても、変化の大きさを選べる
await slide("#redraw-change", 30);
assert.equal(await page.locator("#redraw-change-text").innerText(), "30%・小さい（色や細部）");
await page.selectOption("#redraw-count", "3");
await shot("redraw");
await page.click("#redraw-form button.primary");
await pictures(5);
await idle();
const three = (await calls()).slice(-3);
const model = IMAGE_MODELS.find((m) => m.id === "z-image");
const strength = (change) => String(changeOptions(change, model).strength);
for (const line of three) {
  assert.match(line, /--prompt 居酒屋の入口、イラスト風 .*-W 1344 -H 768/);
  assert.equal(line.match(/--init-img \S+\.png --strength (\S+)/)[1], strength(30)); // どの枚数でも、同じ画像と同じ値を使う
}
assert.equal(new Set(three.map((line) => line.match(/--init-img (\S+)/)[1])).size, 1);
await page.waitForFunction(async () => (await window.api.getState()).settings.imageChange === 30); // 次も同じ値から始める
assert.equal(await page.inputValue("#image-change"), "30");
assert.equal(new Set(three.map((line) => line.match(/--seed (\d+)/)[1])).size, 3);
assert.equal(await page.locator(".batch .msg img.image").count(), 3);
const [left, right] = await Promise.all([0, 1].map((n) => page.locator(".batch .msg").nth(n).boundingBox()));
assert.ok(left.y === right.y && left.x + left.width <= right.x);
await page.locator(".batch").scrollIntoViewIfNeeded();
await shot("redraw-batch");
// 元の画像と見比べ、気に入ったほうから続ける
await page.locator(".batch .image-tools").getByText("元の画像と見比べる").first().click();
await page.waitForFunction(() => [...document.querySelectorAll("#compare img")].filter((i) => i.naturalWidth > 0).length === 2);
assert.match(await page.locator("#compare").innerText(), /元の画像[\s\S]*変化の大きさ 30%/);
await shot("compare");
const original = await page.evaluate(async () => (await window.api.getChat((await window.api.listChats())[0].id)).messages.find((m) => m.image).image);
await page.locator("#compare").getByText("この画像を直す").first().click();
assert.equal(await page.locator("#compare-dialog").isVisible(), false);
assert.equal(await page.locator("#source-image").getAttribute("data-file"), original.file);
await page.waitForTimeout(300);
await shot("source");
// 同じ条件で作る。元の画像、シード値、変化の大きさがそろう
const again = await page.evaluate(async () => (await window.api.getChat((await window.api.listChats())[0].id)).messages.at(-1).image);
await more(page.locator(".batch .image-tools .more").last(), "同じ条件で作る");
assert.equal(await page.inputValue("#redraw-seed"), String(again.seed));
assert.equal(await page.inputValue("#redraw-change"), "30");
assert.equal(await page.inputValue("#redraw-model"), "z-image");
await shot("redraw-same");
await page.click("#redraw-form button.primary");
await pictures(6);
await idle();
const seedOf = (text) => text.match(/--seed (\d+)/)[1];
const withoutOutput = (line) => line.replace(/ -o \S+/, "");
assert.equal(withoutOutput((await calls()).at(-1)), withoutOutput(three[2]));
await more(page.locator(".image-tools .more").last(), "画像を消す");
await page.click("#prompt-dialog button.primary");
await pictures(5);
await more(page.locator(".batch .image-tools .more").nth(1), "画像を消す");
await page.click("#prompt-dialog button.primary");
await pictures(4);
assert.equal(await page.locator(".batch .msg").count(), 2);
await page.waitForFunction(async () => (await window.api.listImages()).length === 4);
assert.equal((await images()).length, 4);

// 書き直した指示にも、それまでの依頼と合わせて、同じ制限が効く
await page.locator(".image-tools").getByText("作り直す").last().click();
await page.fill("#redraw-prompt", "女子高生のヌード");
const refusedAt = (await calls()).length;
await page.click("#redraw-form button.primary");
await page.getByText("この内容の画像は作れません").waitFor();
await idle();
assert.equal((await calls()).length, refusedAt);
// 作り直しても同じ理由で断る
await page.getByText("再生成", { exact: true }).last().click();
await page.waitForTimeout(500);
await idle();
await page.getByText("この内容の画像は作れません").waitFor();
assert.equal((await calls()).length, refusedAt);

// 「作った画像」から、指示を書き直して作り直し、消す
await page.click("#new-chat");
await page.click("#open-gallery");
await page.locator("#gallery button").first().click();
await page.click("#viewer-redraw");
await page.fill("#redraw-prompt", "居酒屋の入口、水彩画");
await page.selectOption("#redraw-size", "tall");
await slide("#redraw-change", 85);
await shot("redraw-gallery");
await page.click("#redraw-form button.primary");
await pictures(5);
await idle();
assert.match((await calls()).at(-1), /居酒屋の入口、水彩画 .*-W 768 -H 1344 .*--init-img \S+\.png --strength 0\.\d+/);
assert.ok((await calls()).at(-1).includes(` --strength ${strength(85)} `));
await page.click("#open-gallery");
await page.locator("#gallery button").first().click();
await shot("redraw-viewer");
await page.click("#viewer-remove");
await page.click("#prompt-dialog button.primary");
await page.locator("#viewer-dialog").waitFor({ state: "hidden" });
assert.equal(await page.locator("#gallery button").count(), 4);
await page.locator("#gallery-dialog [data-close]").click();
await pictures(4);

// 2枚目で止めたら、できた1枚は残り、「再生成」で残りだけを作る
await page.selectOption("#image-count", "2");
await fresh();
await send("a small harbor");
await pictures(5);
await page.locator("#messages").getByText("2枚目 / 2枚・画像を作っています… 2/8").waitFor();
assert.doesNotMatch((await calls()).at(-1), /--init-img/); // 「新しく作る」なら、新しく作る
await page.locator(".making").getByText("中止").click();
await idle();
await page.locator(".msg .actions", { hasText: "停止しました" }).waitFor();
await page.getByText("残りを作る").last().click();
await pictures(6);
await idle();
await page.waitForTimeout(300);
assert.equal(await page.locator(".msg img.image").count(), 6);
await page.selectOption("#image-count", "1");

// 「この画像を直す」を押すと元に直し、できた画像を続けて直せる。100%では、元の画像を使わない
await slide("#image-change", 70);
await edit();
await send("make it night");
await pictures(7);
await idle();
assert.match((await calls()).at(-1), /--init-img/);
assert.ok((await fs.readFile(path.join(dataDir, "calls.txt"), "utf8")).endsWith("png\n"));
assert.ok((await calls()).slice(-2).join("\n").includes("a small harbor\nmake it night")); // 会話用のモデルがなければ、前の指示に続ける
await slide("#image-change", 100);
await send("make it snowy");
await pictures(8);
await idle();
assert.doesNotMatch((await calls()).at(-1), /--init-img/);
await page.locator(".image-tools").getByText("元の画像と見比べる").last().waitFor();
await slide("#image-change", 50);

// 停止と失敗
await fresh();
await send("長い処理");
await page.getByText("画像を作っています… 2/8").waitFor();
await page.click("#send");
await idle();
await page.locator(".msg .actions", { hasText: "停止しました" }).waitFor();
await send("失敗する説明");
await page.getByText("画像を作れませんでした").waitFor();
await idle();
assert.equal((await images()).length, 8);

// モデルを切り替える。選んだものは覚えておく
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
await fresh();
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

// ダウンロード済みは下の一覧に分かれ、削除は赤、ダウンロードは送信と同じ色
await page.click("#open-models");
await page.locator('#installed-images [data-id="z-image"]').waitFor();
assert.equal(await page.locator('#image-models [data-id="z-image"]').count(), 0);
const color = (locator) => locator.evaluate((node) => getComputedStyle(node).backgroundColor);
assert.equal(await color(card("krea-2").locator("button")), await color(page.locator("#send")));
assert.notEqual(await color(card("z-image").locator("button")), await color(page.locator("#send")));
await card("z-image").scrollIntoViewIfNeeded();
await shot("image-installed");
await page.locator("#models-dialog [data-close]").click();

// チャットでは画像を作らず、「画像」の入力欄に移せる。画面ごとに、書きかけと開いていたものが残る
await page.fill("#input", "書きかけの指示");
await page.evaluate(() => window.api.saveChat({ id: "text-1", kind: "chat", title: "絵の依頼", createdAt: 1, updatedAt: Date.now(), messages: [{ role: "user", content: "a dog のイラストを生成して" }, { role: "assistant", content: "「画像」で作れます", model: "model" }] }));
// 画面を分ける前の会話。文章と画像が混ざったものは「チャット」に残り、画像もそのまま見られる
await page.evaluate(async () => {
  const { file, ...rest } = (await window.api.listImages())[0];
  const image = { file, width: rest.width, height: rest.height, seed: 1, ms: 1000, prompt: "古い絵", requests: ["古い絵"] };
  await window.api.saveChat({ id: "old-1", title: "以前の会話", createdAt: 1, updatedAt: 1, messages: [{ role: "user", content: "絵を描いて" }, { role: "assistant", content: "", imageSize: "wide", image }, { role: "user", content: "ありがとう" }, { role: "assistant", content: "どういたしまして" }] });
});
await page.click("#screen-chat");
assert.equal(await page.inputValue("#input"), "");
assert.equal(await page.locator("#image-source, #image-size, #image-model-select, #open-gallery").filter({ visible: true }).count(), 0);
await page.click("#screen-image");
assert.equal(await page.inputValue("#input"), "書きかけの指示");
assert.equal(await page.locator(".msg img.image").count(), 9);
await page.fill("#input", "");
await page.reload();
await page.locator("#models-dialog [data-close]").click();
assert.deepEqual(await page.locator("#chat-list .open").allInnerTexts(), ["絵の依頼", "以前の会話"]);
await page.locator("#chat-list .open", { hasText: "以前の会話" }).click();
await page.waitForFunction(() => document.querySelector(".msg img.image").naturalWidth > 0);
await shot("old-mixed");
await page.locator(".image-tools").getByText("この画像を直す").click(); // 続きは「画像」の新しいまとまりになる
assert.equal(await page.locator("#screen-image").getAttribute("aria-selected"), "true");
await page.locator("#image-source").waitFor();
await send("red roof");
await pictures(1);
await idle();
assert.match((await calls()).at(-1), /--init-img/);
await page.locator(".image-tools").getByText("元の画像と見比べる").click();
await page.waitForFunction(() => [...document.querySelectorAll("#compare img")].filter((i) => i.naturalWidth > 0).length === 2);
await page.locator("#compare-dialog [data-close]").click();
await page.click("#screen-chat");
await page.locator("#chat-list .open", { hasText: "絵の依頼" }).click();
await shot("image-suggest");
await page.getByText("この内容で画像を作る").click();
assert.equal(await page.inputValue("#input"), "a dog のイラストを生成して");
await page.press("#input", "Enter");
await pictures(1);
await idle();
assert.equal(await page.locator("#chat-list .open").count(), 3);

// 会話用のモデルがあれば、日本語の指示を英語に直し、続けて頼んだことを前の指示に合わせる。描く間は、会話用のモデルを降ろしておく
if (process.argv[3]) {
  await fs.symlink(path.resolve(process.argv[3]), path.join(dataDir, "models", "model.gguf"));
  await page.evaluate(() => window.api.saveSettings({ modelFile: "model.gguf", imageModel: "sdxl" }));
  await page.reload();
  await page.fill("#input", "1+1は？"); // 入力を始めると、会話用のモデルが読み込まれる
  await page.waitForFunction(async () => (await window.api.getHardware()).loaded, null, { timeout: 90000 });
  await page.press("#input", "Enter");
  await page.locator(".msg.assistant .actions", { hasText: "トークン/秒" }).waitFor({ timeout: 90000 });
  assert.equal(execSync(LOADED_ENGINES).toString().trim(), "1");
  const engineAtDraw = () => fs.readFile(path.join(dataDir, "engine.txt"), "utf8").then((text) => text.trim().split("\n").at(-1));
  await page.click("#screen-image");
  await send("かわいい猫のロゴ、シンプル、白い背景");
  await page.locator(".msg img.image").waitFor({ timeout: 90000 }).catch(async (e) => { console.log(await page.locator("#messages").innerText()); throw e; });
  await idle();
  assert.match((await calls()).at(-1), /--prompt [\x20-\x7e]+ --cfg-scale 7.0/);
  assert.equal(await engineAtDraw(), "0");
  await page.locator(".image-prompt summary").last().click();
  console.log(await page.locator(".image-prompt dl").last().innerText());
  await shot("image-english");
  await page.selectOption("#image-model-select", "z-image");
  await edit();
  await send("屋根を青に変えて");
  await pictures(2);
  await idle();
  assert.match((await calls()).at(-1), /--init-img/);
  assert.equal(await engineAtDraw(), "0");
  const made = await page.evaluate(async () => (await window.api.getChat((await window.api.listChats())[0].id)).messages.at(-1).image);
  console.log("合わせた指示:", made.prompt);
  assert.equal(made.requests.length, 2);
  await shot("image-adjusted");
  await page.evaluate(() => window.api.saveSettings({ modelFile: null }));
  await page.reload();
  await fs.rm(path.join(dataDir, "models", "model.gguf"));
}

// 開き直しても画像が出て、会話を消すと画像も消える
await page.reload();
await page.locator("#models-dialog[open] [data-close]").click({ timeout: 2000 }).catch(() => {});
await page.click("#screen-image");
await page.locator("#chat-list .open", { hasText: "居酒屋の入口" }).click();
await page.waitForFunction(() => document.querySelectorAll(".msg img.image")[1]?.naturalWidth > 0);
await page.evaluate(async () => { for (const { id } of await window.api.listChats()) await window.api.deleteChat(id); });
assert.deepEqual(await images(), []);
assert.match(await fs.readFile(path.join(dataDir, "calls.txt"), "utf8"), /-W 1344 -H 768/);
assert.deepEqual(errors, []);
await app.close();
console.log("OK");
