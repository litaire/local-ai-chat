// 会話の中で覚える操作、覚える範囲、入力欄の「＋」、設定のタブ、文字の大きさの画面テスト。会話用のモデルの答えは模擬。
// 使い方: xvfb-run -a node test/e2e-remember.js 見本.png
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { IMAGE_MODELS } from "../src/main/image-models.js";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
for (const dir of ["models", "image-models", "images", "chats", "projects", "characters"]) await fs.mkdir(path.join(dataDir, dir));
const write = (name, value) => fs.writeFile(path.join(dataDir, name), JSON.stringify(value));
await fs.writeFile(path.join(dataDir, "models", "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf"), ""); // 名前を見るだけで、読み込まない
for (const { name, size } of IMAGE_MODELS[0].files) {
  await fs.writeFile(path.join(dataDir, "image-models", name), "");
  await fs.truncate(path.join(dataDir, "image-models", name), size);
}
await write("settings.json", { webExplained: true, browserExplained: true, theme: process.env.THEME ?? "light" });
await write("projects/p1.json", { id: "p1", name: "旅行の計画", instructions: "", files: [], folders: [], createdAt: 1 });
await write("characters/c1.json", { id: "c1", name: "ミナ", personality: "喫茶店の店員", createdAt: 1 });
const file = `${randomUUID()}.png`;
await fs.copyFile(process.argv[2], path.join(dataDir, "images", file));
await write("chats/art.json", { id: "art", title: "海辺の柴犬", kind: "image", createdAt: 1, updatedAt: 1, messages: [
  { role: "user", content: "夕焼けの海辺を歩く柴犬", createdAt: 1000, imageSize: "square" },
  { role: "assistant", content: "", createdAt: 1000, model: "Z-Image Turbo", imageSize: "square", image: { file, width: 1024, height: 1024, seed: 1, ms: 9000, modelId: "z-image", prompt: "夕焼けの海辺を歩く柴犬", requests: ["夕焼けの海辺を歩く柴犬"] } }] });

const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_NO_TITLES: "1" };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
page.setDefaultTimeout(10000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
// 返事と、覚える内容の案を差し替える
await app.evaluate(({ ipcMain, BrowserWindow }) => {
  globalThis.drafts = [];
  globalThis.draft = "";
  const replace = (name, handler) => {
    ipcMain.removeHandler(`api:${name}`);
    ipcMain.handle(`api:${name}`, async (_event, arg) => ({ value: await handler(arg) }));
  };
  replace("prepare", () => {});
  replace("generate", async ({ id }) => {
    const send = (event) => BrowserWindow.getAllWindows()[0].webContents.send("engine-event", { id, ...event });
    if (globalThis.tool) send(globalThis.tool);
    globalThis.tool = null;
    send({ type: "chunk", kind: "text", text: "わかりました。次のようにまとめます。\n\n- 費用の目安は**3万円**です\n- 移動は電車が便利です" });
    await new Promise((resolve) => { setTimeout(resolve, globalThis.wait ?? 100); });
    return { stopReason: "eogToken", tokensPerSecond: 60 };
  });
  replace("draftMemory", async (request) => {
    globalThis.drafts.push(request);
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    return { text: globalThis.draft };
  });
});
const setMain = (values) => app.evaluate((_electron, given) => { Object.assign(globalThis, given); }, values);
const send = async (text) => { await page.fill("#input", text); await page.press("#input", "Enter"); await page.waitForFunction(() => document.getElementById("send").textContent === "送信" && document.querySelector(".msg.assistant:last-child .actions, .msg.assistant:last-child .memory-cards")); };
const memories = () => page.evaluate(() => window.api.listMemories());
const card = (text) => page.locator(".memory-card", { hasText: text });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const settings = () => page.evaluate(async () => (await window.api.getState()).settings);

// 何も覚えていない間だけ、新しいチャットの画面から登録できる
await page.locator(".empty button", { hasText: "呼び方や答え方" }).click();
await page.fill("#memory-call", "みさきさん");
await page.press("#memory-call", "Enter");
await page.locator("#memory-status", { hasText: "「呼び方」を保存しました" }).waitFor();
await page.fill("#memory-pc", "Windows 11");
await page.fill("#memory-input", "旅行は電車で行く");
await page.selectOption("#memory-scope", { label: "プロジェクト「旅行の計画」" });
await page.press("#memory-input", "Enter");
await page.locator("#memory-list .model", { hasText: "旅行の計画" }).waitFor();
await shot("memory-dialog");
await page.fill("#memory-style", "結論から短く"); // 欄を離れずに閉じても残る
await page.keyboard.press("Escape");
await page.waitForFunction(async () => !document.getElementById("memory-dialog").open);
await page.waitForTimeout(200);
assert.deepEqual((await memories()).map(({ id: _id, ...item }) => item), [
  { field: "call", text: "みさきさん" }, { field: "pc", text: "Windows 11" }, { text: "旅行は電車で行く", projectId: "p1" }, { field: "style", text: "結論から短く" }]);
assert.equal(await page.locator(".empty button", { hasText: "呼び方や答え方" }).count(), 0);

// 好みを書くと、返答の下で聞く。押すまでは覚えない
await setMain({ draft: "金額は円で書く" });
await send("旅行の費用を教えて。金額は円で書いてほしい");
await card("これを覚えますか？").waitFor();
assert.equal((await memories()).length, 4);
await shot("suggestion");
await button(card("これを覚えますか？"), "覚える").click();
await card("覚えました").waitFor();
assert.equal((await memories()).at(-1).text, "金額は円で書く");
await shot("remembered");
// その場で直す、取り消す
await button(card("覚えました"), "直す").click();
await page.fill(".memory-card textarea", "金額は日本円で書く");
await page.press(".memory-card textarea", "Enter");
await card("覚えました金額は日本円で書く").waitFor();
await button(card("覚えました"), "取り消す").click();
await card("取り消しました").waitFor();
assert.equal((await memories()).length, 4);

// 案は1回だけ頼む。好みを書いていない発言では、頼まない
await send("明日の天気は？");
assert.equal(await app.evaluate(() => globalThis.drafts.length), 1);

// 自分の発言から覚える。案ができる前に直し始めたら、上書きしない
await setMain({ draft: "旅行の予算は3万円まで" });
const own = page.locator(".msg.user").last();
await button(own, "覚える").click();
await page.waitForFunction(() => document.querySelector(".memory-card textarea").value === "旅行の予算は3万円まで");
assert.ok(await page.evaluate(() => document.activeElement.closest(".memory-card") !== null));
await shot("remember-editor");
await button(own, "やめる").click();
assert.equal(await page.locator(".memory-card textarea").count(), 0);
await button(own, "覚える").click();
await page.fill(".memory-card textarea", "書きかけ");
await page.waitForTimeout(400);
assert.equal(await page.inputValue(".memory-card textarea"), "書きかけ");
// 返答ができて画面が描き直されても、書きかけは残る
await setMain({ wait: 300, draft: "" });
await send("続けて");
assert.equal(await page.inputValue(".memory-card textarea"), "書きかけ");
await page.locator(".memory-card textarea").focus();
await page.keyboard.press("Escape");
assert.equal(await page.locator(".memory-card").filter({ hasText: "覚える内容" }).count(), 0);

// 「覚えておいて」でAIが覚えたものも、その場で取り消せる。開き直しても出る
await page.evaluate(() => window.api.addMemory({ text: "左利き" }));
const saved = (await memories()).at(-1);
await setMain({ tool: { type: "tool", name: "memory_save", params: { text: "左利き" }, result: { saved: "左利き" }, remembered: { id: saved.id, text: saved.text } } });
await send("私は左利き。覚えておいて");
await card("覚えました左利き").waitFor();
await page.click("#new-chat");
await page.locator("#chat-list .open").first().click();
await button(card("覚えました左利き"), "取り消す").click();
await card("取り消しました: 左利き").waitFor();

// 提案をやめる
await setMain({ draft: "猫が好き" });
await send("僕は猫が好き");
await button(card("これを覚えますか？"), "今後は聞かない").click();
await card("これを覚えますか？").waitFor({ state: "detached" });
assert.equal((await settings()).memorySuggest, false);
const asked = await app.evaluate(() => globalThis.drafts.length);
await send("僕は犬も好き");
await page.waitForTimeout(300);
assert.equal(await app.evaluate(() => globalThis.drafts.length), asked);

// キャラクターとの会話では、そのキャラクターだけで覚えられる。消すと、一緒に消える
await page.click("#new-chat");
await page.locator("#character-picker button", { hasText: "ミナ" }).click();
await send("こんにちは");
await button(page.locator(".msg.user"), "覚える").click();
await page.fill(".memory-card textarea", "敬語を使わない");
assert.deepEqual(await page.locator(".memory-card select option").allInnerTexts(), ["すべてのチャット", "キャラクター「ミナ」"]);
await page.selectOption(".memory-card select", { label: "キャラクター「ミナ」" });
await page.locator(".memory-card button.primary").click();
await card("敬語を使わない").waitFor();
assert.equal((await memories()).at(-1).characterId, "c1");
await page.click("#open-characters");
await page.locator("#character-list").getByText("削除").click();
assert.match(await page.locator("#prompt-text").innerText(), /このキャラクターだけで覚えたことも消えます/);
await page.click("#prompt-dialog button.primary");
await page.waitForFunction(() => !document.querySelector("#character-list .model"));
await page.click("#characters-dialog [data-close]");
assert.ok(!(await memories()).some((item) => item.characterId));

// 入力欄の「＋」。オンのものだけが上に並び、✕でオフにできる
assert.equal(await page.locator("#active-tools").isVisible(), false);
await page.click("#plus");
await page.locator("#plus-menu").waitFor();
await page.check("#thinking");
await page.check("#web");
await shot("plus-menu");
await page.keyboard.press("Escape");
await page.locator("#plus-menu").waitFor({ state: "hidden" });
assert.deepEqual(await page.locator("#active-tools .chip > span").allInnerTexts(), ["じっくり考える", "Web検索"]);
await page.getByRole("button", { name: "Web検索をオフにする" }).click();
assert.deepEqual(await page.locator("#active-tools .chip > span").allInnerTexts(), ["じっくり考える"]);
await page.waitForFunction(() => window.api.getState().then((s) => !s.settings.webSearch));
await page.click("#plus");
await page.click("#plus"); // もう一度押すと閉じる
await page.locator("#plus-menu").waitFor({ state: "hidden" });

// 設定のタブと、文字の大きさ
await page.click("#open-settings");
for (const tab of ["ai", "web", "data", "update", "basic"]) {
  await page.click(`#set-tab-${tab}`);
  assert.equal(await page.locator(".set-panel:visible").count(), 1);
  assert.equal(await page.locator("#save-settings").isVisible(), !["data", "update"].includes(tab));
  await shot(`settings-${tab}`);
}
const size = () => page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
assert.equal(await size(), 15);
await page.selectOption("#set-font", "large");
await page.click("#set-tab-update");
assert.ok(await page.locator("#save-settings").isVisible()); // 変更が残っていれば、保存できる
await page.click("#save-settings");
await page.waitForFunction(() => !document.getElementById("settings-dialog").open);
assert.equal(await size(), 18);
await shot("large");
const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector("footer").getBoundingClientRect().bottom <= innerHeight + 1 && document.querySelector(".side-foot").getBoundingClientRect().bottom <= innerHeight);
assert.ok(await fits());
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720, 500));
await page.waitForFunction(() => innerWidth < 730);
assert.ok(await fits());
await shot("small-window");
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800));
await page.click("#open-settings");
await page.selectOption("#set-font", "medium");
await page.click("#save-settings");

// 画像の入力欄。3つが1行に並び、「入れたくないもの」を開くと下に広がる
await page.click("#screen-image");
await page.locator("#chat-list .open", { hasText: "海辺の柴犬" }).click();
await page.locator(".msg img.image").waitFor();
await page.waitForTimeout(300);
const tops = await page.evaluate(() => ["negative-box", "merge-prompt", "carry-back"].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().top)));
assert.ok(Math.max(...tops) - Math.min(...tops) <= 3, String(tops));
await shot("image");
await page.click("#negative-box summary");
await page.locator("#negative").waitFor();
await shot("image-negative");

assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
