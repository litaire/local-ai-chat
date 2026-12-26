// Web検索の画面テスト。検索サービスの応答は模擬データに差し替える。使い方: xvfb-run -a node test/e2e-web.js モデル.gguf
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
await fs.mkdir(path.join(dataDir, "models"));
// ロールプレイ向けのモデルの名前にして、「検索が苦手なモデル」としての動きも確かめる
const weakModel = "Mistral-Nemo-12B-ArliAI-RPMax-v1.2-Q4_K_M.gguf";
const goodModel = "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf";
for (const name of [weakModel, goodModel]) await fs.symlink(path.resolve(process.argv[2]), path.join(dataDir, "models", name));
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
env.LOCALCHAT_NO_TITLES = "1"; // 題は最初の文のままにする（e2e-titles.js で試す）
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await app.evaluate(({ net }) => {
  globalThis.sent = [];
  net.fetch = async (url, init) => {
    globalThis.sent.push({ url, body: JSON.parse(init.body) });
    await new Promise((resolve) => { setTimeout(resolve, 700); }); // 検索中の表示を確かめられるようにする
    const { query, urls } = JSON.parse(init.body);
    const page = /天気|tenki/.test(query ?? urls[0])
      ? { title: "名古屋市の天気", url: "https://tenki.jp/forecast/5/26/5110/23100/", content: "名古屋市 明日の天気は曇りのち雨。最高9℃、最低4℃。降水確率は午前20%、午後70%。" }
      : { title: "今日のニュース", url: "https://www.tetsudo-joho.jp/news", content: "新しい路線が開業した。" };
    return new Response(JSON.stringify({ results: [url.endsWith("/search") ? page : { raw_content: page.content }] }));
  };
});
const sent = () => app.evaluate(() => globalThis.sent);

// 初回は説明を出し、断ればオフのまま
await page.click("#plus");
await page.click("#web");
await page.click("#prompt-cancel");
await page.waitForFunction(() => !document.getElementById("web").checked);
await page.click("#plus");
await page.click("#web");
await page.click("#prompt-dialog button.primary");
await page.waitForFunction(() => window.api.getState().then((s) => s.settings.webSearch));
assert.equal(await page.isChecked("#web"), true);

// 画面からは、暗号化したキーを読むことも直接書くこともできない
const saved = await page.evaluate(() => window.api.saveSettings({ searchKey: "x" }));
assert.ok(!("searchKey" in saved));
assert.equal(saved.hasSearchKey, false);

await page.evaluate((modelFile) => window.api.saveSettings({ temperature: 0.1, maxTokens: 300, modelFile }), weakModel);
await page.reload();
const shot = async (name) => { if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) }); };
const send = async (text) => {
  await page.fill("#input", text);
  await page.press("#input", "Enter");
};
const done = () => page.waitForFunction(() => document.getElementById("send").textContent === "送信", null, { timeout: 90000 });

// 地域がわからない天気は、検索せずに聞き返す。答えると、検索して答える
await page.waitForSelector("#web-advice:not([hidden])");
await send("明日の天気を調べて");
await done();
assert.match(await page.locator(".msg.assistant .body").last().innerText(), /どの地域/);
assert.equal((await sent()).length, 0);
await shot("web-place");
await send("名古屋");
await page.waitForFunction(() => /検索しています/.test([...document.querySelectorAll(".msg.assistant .body")].at(-1)?.textContent), null, { timeout: 60000 });
await shot("web-searching");
await done();
const requests = await sent();
console.log("送信:", JSON.stringify(requests.map((r) => r.body.query ?? r.body.urls)));
assert.equal(requests[0].body.query, "名古屋 天気 明日");
assert.equal(requests.length, 2); // 苦手なモデルの代わりに、アプリがページも開く
assert.ok((await page.locator(".msg.assistant .body").last().innerText()).trim());
assert.ok(await page.locator(".sources a").count() > 0);
await shot("web");

// 得意なモデルをすすめ、押すと切り替わる
await page.click("#web-advice button");
await page.waitForSelector("#web-advice", { state: "hidden" });
assert.equal(await page.locator("#model-select").inputValue(), goodModel);

// ファイルを添付した会話では、送る前に確認が出る。断れば何も送らない
await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ filePaths: [file] }); }, path.resolve("README.md"));
await page.click("#new-chat");
await page.click("#plus");
await page.click("#attach");
await page.waitForSelector("#attachments .chip");
const before = (await sent()).length;
await send("鉄道のニュースを検索して");
await page.waitForSelector("#confirm-dialog[open]", { timeout: 60000 });
const confirm = await page.locator("#confirm-dialog").innerText();
console.log("確認:", confirm.replace(/\s+/g, " "));
await shot("web-confirm");
assert.match(confirm, /検索サービスに送る言葉/);
await page.click("#confirm-deny");
await page.evaluate(() => document.getElementById("send").textContent === "停止" && document.getElementById("send").click());
await page.waitForFunction(() => document.getElementById("send").textContent === "送信");
assert.equal((await sent()).length, before);
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
