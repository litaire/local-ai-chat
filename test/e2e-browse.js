// 左の一覧（並べ替え、開いたままのプロジェクト）、画像の拡大と一覧、小さいウィンドウの画面テスト。
// 使い方: xvfb-run -a node test/e2e-browse.js 見本.png
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const write = (dir, value) => fs.writeFile(path.join(dataDir, dir, `${value.id}.json`), JSON.stringify(value));
for (const dir of ["models", "chats", "projects", "images"]) await fs.mkdir(path.join(dataDir, dir));
const modelFile = "hf_unsloth_gemma-4-12B-it-qat-UD-Q4_K_XL.gguf"; // 名前を見るだけで、読み込まない
await fs.writeFile(path.join(dataDir, "models", modelFile), "");
await write("projects", { id: "p1", name: "旅行", instructions: "", files: [], folders: [], createdAt: 1, updatedAt: 1 });
const say = (content) => [{ role: "user", content, createdAt: 1 }, { role: "assistant", content: "はい", createdAt: 1 }];
for (const [index, id] of ["a", "b", "c", "d"].entries()) await write("chats", { id, title: `会話${id}`, createdAt: 1, updatedAt: 100 - index, messages: say(id) });
for (const id of ["x", "y"]) await write("chats", { id, title: `旅${id}`, projectId: "p1", createdAt: 1, updatedAt: id === "x" ? 9 : 8, messages: say(id) });
const drawn = [];
for (let i = 0; i < 12; i++) {
  const file = `${randomUUID()}.png`;
  await fs.copyFile(process.argv[2], path.join(dataDir, "images", file));
  drawn.push({ role: "user", content: `絵${i}`, createdAt: 1000 + i }, { role: "assistant", content: "", createdAt: 1000 + i, model: "Z-Image Turbo", imageSize: "square", image: { file, width: 1024, height: 1024, seed: 1, ms: 9000, prompt: `居酒屋${i}` } });
}
await write("chats", { id: "art", title: "居酒屋の絵", createdAt: 1, updatedAt: 1, messages: drawn });

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
delete env.NODE_OPTIONS;
const errors = [];
let app, page;
const launch = async () => {
  app = await electron.launch({ args: [".", "--no-sandbox"], env });
  page = await app.firstWindow();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.locator("#chat-list .chat-item").first().waitFor();
};
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const titles = (list) => page.locator(`${list} [data-chat] .open`).allInnerTexts();
const chatRow = (text) => page.locator("[data-chat]", { hasText: text });
const drag = async (from, to, y) => {
  await from.dragTo(to, { targetPosition: { x: 40, y } });
  await page.waitForTimeout(150);
};

await launch();
assert.equal(await page.locator("#model-select option").innerText(), "Gemma 4 12B");

// 並べ替え。別のまとまりには入らない
assert.deepEqual(await titles("#chat-list"), ["会話a", "会話b", "会話c", "会話d"]);
await drag(chatRow("会話d"), chatRow("会話a"), 3);
assert.deepEqual(await titles("#chat-list"), ["会話d", "会話a", "会話b", "会話c"]);
await drag(chatRow("会話a"), chatRow("会話c"), 30);
const order = ["会話d", "会話b", "会話c", "会話a"];
assert.deepEqual(await titles("#chat-list"), order);

// プロジェクトは矢印で開き、ほかの会話に移っても開いたまま
assert.deepEqual(await titles("#project-list"), []);
await page.click("#project-list .arrow");
assert.deepEqual(await titles("#project-list"), ["旅x", "旅y"]);
await drag(chatRow("旅y"), chatRow("旅x"), 3);
await drag(chatRow("会話d"), chatRow("旅x"), 3);
assert.deepEqual(await titles("#project-list"), ["旅y", "旅x"]);
await chatRow("会話b").locator(".open").click();
assert.deepEqual(await titles("#project-list"), ["旅y", "旅x"]);
assert.equal(await page.locator("body.dragging").count(), 0);
await shot("browse-sidebar");

// 起動し直しても、順番と開閉が残る。閉じた状態も残る
await app.close();
await launch();
assert.deepEqual(await titles("#chat-list"), order);
assert.deepEqual(await titles("#project-list"), ["旅y", "旅x"]);
await page.click("#project-list .arrow");
assert.deepEqual(await titles("#project-list"), []);
await page.waitForFunction(async () => !(await window.api.getState()).settings.openProjects.length);
await page.fill("#search", "旅");
assert.deepEqual(await titles("#project-list"), ["旅y", "旅x"]); // 検索中は、見つかったものを出す
assert.equal(await chatRow("旅x").getAttribute("draggable"), "false");
await page.fill("#search", "");

// 画像だけの会話は「画像」に出る。画像の拡大は、外側のクリックで閉じる
await page.click("#screen-image");
assert.deepEqual(await titles("#chat-list"), ["居酒屋の絵"]);
assert.equal(await page.locator("#project-list").isVisible(), false);
await chatRow("居酒屋の絵").locator(".open").click();
await page.locator(".msg img.image").last().click();
await page.waitForFunction(() => document.getElementById("viewer-image").naturalWidth > 0);
assert.equal(await page.locator("#viewer-chat").isVisible(), false);
const box = await page.locator("#viewer-dialog").boundingBox();
const size = await page.evaluate(() => [innerWidth, innerHeight]);
assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= size[0] && box.y + box.height <= size[1]);
assert.ok(await page.evaluate(() => { const d = document.getElementById("viewer-dialog"); return d.scrollHeight <= d.clientHeight; }));
await shot("browse-viewer");
await page.mouse.click(4, 4);
await page.locator("#viewer-dialog").waitFor({ state: "hidden" });

// 画像の一覧から、保存と、元の会話への移動
await page.click("#new-chat");
await page.click("#open-gallery");
await page.waitForFunction(() => document.querySelector("#gallery img").naturalWidth > 0);
assert.equal(await page.locator("#gallery button").count(), 12);
assert.equal(await page.locator("#gallery button").first().getAttribute("title"), "居酒屋11"); // 新しい順
await page.waitForTimeout(500);
await shot("browse-gallery");
await page.locator("#gallery button").nth(7).click();
const target = path.join(dataDir, "保存.png");
await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ filePath }); }, target);
await page.click("#viewer-save");
await page.locator("#viewer-info", { hasText: "画像を保存しました" }).waitFor();
assert.deepEqual(await fs.readFile(target), await fs.readFile(process.argv[2]));
await page.click("#viewer-chat");
await page.locator("#gallery-dialog").waitFor({ state: "hidden" });
await page.waitForTimeout(300);
assert.ok(await page.evaluate(() => { // 選んだ画像のメッセージが見えている
  const node = document.getElementById("messages").children[9].getBoundingClientRect();
  return node.top >= 0 && node.top < innerHeight / 2;
}));

// 最小の大きさでも、送信ボタンと上の設定が画面の中にある
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720, 500));
await page.waitForFunction(() => innerWidth <= 720);
const visibleInside = async (ids) => {
  for (const id of ids) {
    assert.ok(await page.evaluate((name) => {
      const { left, right, top, bottom, width } = document.getElementById(name).getBoundingClientRect();
      return width > 0 && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
    }, id), id);
  }
  assert.ok(await page.evaluate(() => { const i = document.getElementById("input"); return i.offsetHeight === i.clientHeight && i.offsetWidth === i.clientWidth; })); // スクロールバーが出ない
};
await page.locator(".image-tools").getByText("この画像を直す").last().click(); // 直す画像の欄が出ても収まる
await visibleInside(["send", "input", "image-size", "image-count", "image-change", "source-clear", "get-image-model"]);
await shot("browse-small-image");
await page.click("#screen-chat");
await visibleInside(["send", "input", "plus", "model-select"]);
await page.click("#plus");
await visibleInside(["attach", "web", "browser", "folder"]);
await shot("browse-small");

assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
