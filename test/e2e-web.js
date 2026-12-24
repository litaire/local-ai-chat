// Web検索の画面テスト。検索サービスの応答は模擬データに差し替える。使い方: xvfb-run -a node test/e2e-web.js モデル.gguf
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
await fs.mkdir(path.join(dataDir, "models"));
await fs.symlink(path.resolve(process.argv[2]), path.join(dataDir, "models", "model.gguf"));
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await app.evaluate(({ net }) => {
  globalThis.sent = [];
  net.fetch = async (url, init) => {
    globalThis.sent.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(url.endsWith("/search")
      ? { results: [{ title: "今日のニュース", url: "https://www.tetsudo-joho.jp/news", content: "新しい路線が開業した。" }] }
      : { results: [{ raw_content: "新しい路線が12月24日に開業した。" }] }));
  };
});
const sent = () => app.evaluate(() => globalThis.sent);

// 初回は説明を出し、断ればオフのまま
await page.click("#web");
await page.click("#prompt-cancel");
await page.waitForFunction(() => !document.getElementById("web").checked);
await page.click("#web");
await page.click("#prompt-dialog button.primary");
await page.waitForFunction(() => window.api.getState().then((s) => s.settings.webSearch));
assert.equal(await page.isChecked("#web"), true);

// 画面からは、暗号化したキーを読むことも直接書くこともできない
const saved = await page.evaluate(() => window.api.saveSettings({ searchKey: "x" }));
assert.ok(!("searchKey" in saved));
assert.equal(saved.hasSearchKey, false);

const search = async (setup) => {
  for (let i = 0; i < 5; i++) {
    await page.click("#new-chat");
    await setup?.();
    const before = (await sent()).length;
    await page.fill("#input", "web_search で「鉄道 ニュース」を検索して、結果を教えて");
    await page.press("#input", "Enter");
    const deadline = Date.now() + 40000;
    let stopped = false;
    for (;;) {
      if (await page.locator("#confirm-dialog").isVisible()) return { before, confirm: await page.locator("#confirm-dialog").innerText() };
      if (await page.locator("#send").innerText() === "送信") break;
      if (!stopped && Date.now() > deadline) {
        stopped = true;
        await page.evaluate(() => document.getElementById("send").click());
      }
      await page.waitForTimeout(200);
    }
    if ((await sent()).length > before) return { before };
  }
  throw new Error("モデルが検索を呼び出しませんでした");
};
await page.evaluate(() => window.api.saveSettings({ temperature: 0.1 }));
assert.equal((await search()).confirm, undefined);
assert.ok(await page.locator(".sources a").count() > 0);
console.log("送信:", JSON.stringify((await sent())[0]));
if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, "web.png") });

// ファイルを添付した会話では、送る前に確認が出る。断れば何も送らない
await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ filePaths: [file] }); }, path.resolve("README.md"));
const { before, confirm } = await search(() => page.click("#attach"));
console.log("確認:", confirm.replace(/\s+/g, " "));
if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, "web-confirm.png") });
assert.match(confirm, /検索サービスに送る言葉/);
await page.click("#confirm-deny");
await page.evaluate(() => document.getElementById("send").textContent === "停止" && document.getElementById("send").click());
await page.waitForFunction(() => document.getElementById("send").textContent === "送信");
assert.equal((await sent()).length, before);
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
