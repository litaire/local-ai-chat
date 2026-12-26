// 会話の中の検索（Ctrl+F）と、キャラクターのアイコンの大きさの画面テスト。モデルは使わない。
// 使い方: xvfb-run -a -s "-screen 0 1400x900x24" node test/e2e-find.js 見本.png
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const write = (dir, value) => fs.writeFile(path.join(dataDir, dir, `${value.id}.json`), JSON.stringify(value));
for (const dir of ["models", "chats", "characters", "images"]) await fs.mkdir(path.join(dataDir, dir));
await fs.writeFile(path.join(dataDir, "models", "hf_unsloth_gemma-4-12B-it-qat-UD-Q4_K_XL.gguf"), ""); // 名前を見るだけで、読み込まない
const ask = (content, others) => ({ role: "user", content, createdAt: Date.now(), ...others });
const reply = (content, others) => ({ role: "assistant", content, createdAt: Date.now(), ...others });
const filler = "急がずに、ひとつずつ進めると失敗しにくいです。\n\n".repeat(12);
await write("chats", { id: "a", title: "コーヒーの淹れ方", createdAt: 1, updatedAt: 3, messages: [
  ask("おいしいコーヒーの淹れ方を教えて"),
  reply(`**コー**ヒーは、豆の量と湯の温度で味が決まります。\n\n- ｺｰﾋｰ豆は15g\n- 湯は90℃\n\n\`\`\`js\nconst drink = "${"-".repeat(200)}coffee";\n\`\`\`\n\n${filler}`),
  ask("COFFEEの語源は？"),
  reply(`アラビア語の「カフワ」が元で、ｃｏｆｆｅｅになりました。\n\n${filler}コーヒーの話は以上です。`),
] });
const file = `${randomUUID()}.png`;
await fs.copyFile(process.argv[2], path.join(dataDir, "images", file));
await write("chats", { id: "art", kind: "image", title: "図書館の絵", createdAt: 1, updatedAt: 2, messages: [
  ask("図書館で本を読む女性"),
  reply("", { model: "Z-Image Turbo", imageSize: "square", image: { file, width: 1024, height: 1024, seed: 1, ms: 9000, modelId: "z-image-turbo", prompt: "図書館で本を読む女性" } }),
  ask("夕方にして"),
  reply("", { model: "Z-Image Turbo", imageSize: "square", image: { file, width: 1024, height: 1024, seed: 1, ms: 9000, modelId: "z-image-turbo", prompt: "夕方の図書館で本を読む女性" } }),
] });

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_NO_TITLES: "1" };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : [])], env });
const page = await app.firstWindow();
page.setDefaultTimeout(10000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const open = async (title) => { await page.locator("#chat-list .open", { hasText: title }).click(); await page.locator(".msg").first().waitFor(); };
const count = (text) => page.waitForFunction((v) => document.querySelector("#find output").textContent === v, text);
/** 色の付いた文字と、今の場所。 */
const marked = () => page.evaluate(() => ({ all: [...CSS.highlights.get("find")].map(String), now: [...CSS.highlights.get("find-current")].map(String) }));
/** 今の場所が、会話の欄の中に見えているか。 */
const seen = () => page.evaluate(() => {
  const [range] = CSS.highlights.get("find-current");
  const rect = range.getBoundingClientRect();
  const box = document.getElementById("messages").getBoundingClientRect();
  return rect.height > 0 && rect.top >= box.top && rect.bottom <= box.bottom && rect.left >= box.left && rect.right <= box.right;
});

// 件数、色、前後の移動。太字で分かれた文字や半角も見つける
await open("コーヒーの淹れ方");
await page.evaluate(() => { document.getElementById("messages").scrollTop = 0; });
await page.keyboard.press("Control+f");
assert.equal(await page.evaluate(() => document.activeElement.closest("#find") !== null), true);
await page.keyboard.type("コーヒー");
await count("1 / 4");
assert.deepEqual(await marked(), { all: ["コーヒー", "コーヒー", "ｺｰﾋｰ", "コーヒー"], now: ["コーヒー"] });
await page.keyboard.press("Enter");
await page.keyboard.press("ArrowDown");
await count("3 / 4");
await shot("find-chat");
await page.keyboard.press("Enter");
await count("4 / 4");
assert.ok(await seen());
await page.keyboard.press("Enter");
await count("1 / 4");
assert.ok(await seen());
await page.keyboard.press("Shift+Enter");
await count("4 / 4");
await page.keyboard.press("ArrowUp");
await count("3 / 4");
assert.ok(await seen());
// 大文字と小文字、全角と半角。横に長いコードの中も見える所まで動かす
await page.fill("#find input", "Coffee");
await count("1 / 3");
for (let i = 0; i < 3; i++) {
  assert.ok(await seen(), String(i));
  await page.keyboard.press("Enter");
}
// ボタンの文字は数えない。見つからなければ0件
await page.fill("#find input", "再生成");
await count("0件");
// 閉じると色が消え、入力欄に戻る。もう一度開くと、前の言葉を選んだ状態で出る
await page.keyboard.press("Escape");
await page.locator("#find").waitFor({ state: "hidden" });
assert.deepEqual(await marked(), { all: [], now: [] });
assert.equal(await page.evaluate(() => document.activeElement.id), "input");
await page.keyboard.press("Control+f");
await page.keyboard.type("豆");
await page.waitForFunction(() => document.querySelector("#find output").textContent.endsWith("/ 2"));
await page.click("#find [aria-label='検索を閉じる']");
await page.locator("#find").waitFor({ state: "hidden" });
await page.keyboard.press("Control+Shift+F");
assert.equal(await page.evaluate(() => document.activeElement.id), "search");
// ほかの会話を開くと閉じる
await page.keyboard.press("Control+f");
await page.click("#new-chat");
await page.locator("#find").waitFor({ state: "hidden" });

// 「画像」では指示を探す。「作った条件」は、同じ文なら数えず、違う文なら開いて見せる
await page.click("#screen-image");
await open("図書館の絵");
await page.keyboard.press("Control+f");
await page.keyboard.type("図書館");
await page.waitForFunction(() => document.querySelector("#find output").textContent.endsWith("/ 2"));
await page.fill("#find input", "夕方の図書館");
await count("1 / 1");
assert.equal(await page.locator(".image-prompt[open]").count(), 1);
assert.ok(await seen());
await shot("find-image");
await page.keyboard.press("Escape");

// キャラクターのアイコン。会話の中、中央、一覧で押すと大きく出る。左の一覧では会話を開く
await page.click("#screen-chat");
const icon = await page.evaluate(async (data) => {
  const picture = await createImageBitmap(await (async () => { const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0)); return new Blob([bytes], { type: "image/png" }); })());
  const canvas = Object.assign(document.createElement("canvas"), { width: 192, height: 192 });
  const side = Math.min(picture.width, picture.height) * 0.6;
  canvas.getContext("2d").drawImage(picture, (picture.width - side) / 2, picture.height * 0.12, side, side, 0, 0, 192, 192);
  return canvas.toDataURL("image/webp", 0.9);
}, (await fs.readFile(process.argv[2])).toString("base64"));
const character = (id, name, others) => ({ id, name, personality: "本が好きで、落ち着いている", speech: "ていねいな話し方", greeting: "こんにちは。今日は何を読みましょうか？", createdAt: 1, updatedAt: 1, ...others });
await page.evaluate((list) => Promise.all(list.map((c) => window.api.saveCharacter(c))), [character("c1", "栞", { icon }), character("c2", "とても長い名前のキャラクターで、画面からはみ出しそうなもの")]);
for (const [id, name] of [["c1", "栞"], ["c2", "とても長い名前のキャラクターで、画面からはみ出しそうなもの"]]) {
  await page.evaluate((c) => window.api.saveChat(c), { id: `talk-${id}`, kind: "chat", title: `${name}との会話`, characterId: id, createdAt: 1, updatedAt: Date.now(), messages: [
    reply("こんにちは。今日は何を読みましょうか？", { speaker: name, characterId: id }), ask("短く読める本はある？"), reply("星新一の「ボッコちゃん」はいかがでしょう。1話が数ページで、寝る前にも読みやすいですよ。", { speaker: name, characterId: id }),
  ] });
}
await page.reload();
await page.locator("#chat-list .chat-item").first().waitFor();
const size = (selector) => page.locator(selector).first().evaluate((node) => { const { width, height } = node.getBoundingClientRect(); return [width, height]; });
const inside = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll("header, .speaker, #chat-list .chat-item, #messages")].every((n) => n.scrollWidth <= n.clientWidth + 1));
await page.locator("#chat-list .open", { hasText: "栞" }).locator(".avatar").click(); // 左の一覧では、拡大せずに会話を開く
await page.locator(".speaker").first().waitFor();
assert.equal(await page.locator("dialog[open]").count(), 0);
assert.deepEqual(await size(".speaker .avatar"), [56, 56]);
assert.deepEqual(await size("#chat-list .avatar"), [32, 32]);
assert.deepEqual(await size("#character .avatar"), [32, 32]);
await shot("icon-chat");
await page.locator(".speaker .avatar").first().click();
await page.locator("#icon-dialog[open]").waitFor();
assert.equal(await page.locator("#icon-name").innerText(), "栞");
await shot("icon-large");
await page.keyboard.press("Escape");
await page.locator("#icon-dialog").waitFor({ state: "hidden" });
// 名前を探しても、毎回の返事の名前の欄は数えない
await page.keyboard.press("Control+f");
await page.fill("#find input", "栞");
await count("0件");
await page.keyboard.press("Escape");
// 画像のないキャラクターは押せない。長い名前と最小のウィンドウでも、はみ出さない
await page.locator("#chat-list .open", { hasText: "とても長い" }).click();
await page.locator(".speaker", { hasText: "とても長い" }).first().waitFor();
assert.equal(await page.locator(".speaker [role=button]").count(), 0);
assert.ok(await inside());
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720, 500));
await page.waitForFunction(() => innerWidth <= 720);
assert.ok(await inside());
await page.keyboard.press("Control+f");
await page.fill("#find input", "本");
await count("1 / 1");
await shot("icon-small");
await page.keyboard.press("Escape");
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 860));
await page.waitForFunction(() => innerWidth > 1000);
await page.click("#open-characters");
assert.deepEqual(await size("#character-list .avatar"), [56, 56]);
await shot("icon-list");
await page.locator("#character-list .model", { hasText: "栞" }).locator(".avatar").click();
await page.locator("#icon-dialog[open]").waitFor();
await page.keyboard.press("Escape");
await page.locator("#character-list .model", { hasText: "栞" }).getByText("編集").click();
assert.deepEqual(await size("#character-icon .avatar"), [96, 96]);
await shot("icon-edit");
await page.keyboard.press("Escape");
await page.locator("#character-list .model", { hasText: "栞" }).getByText("話す").click();
assert.deepEqual(await size(".empty > .avatar"), [120, 120]);
await shot("icon-new");

assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
