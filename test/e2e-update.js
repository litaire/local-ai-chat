// アプリの更新の画面テスト。GitHubの応答とインストーラーは模擬。使い方: xvfb-run -a node test/e2e-update.js
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const status = (text) => page.locator("#update-status", { hasText: text }).waitFor();

const argsFile = path.join(dataDir, "args.txt");
const installer = `#!/bin/sh\necho "$@" > "${argsFile}"\n`;
const sha256 = createHash("sha256").update(installer).digest("hex");
await app.evaluate(({ net }, { installer, sha256, size }) => {
  globalThis.version = "99.0.0";
  net.fetch = async (url) => {
    if (url.startsWith("https://raw.githubusercontent.com/")) {
      return new Response(JSON.stringify({ version: globalThis.version, sha256, size, notes: ["新しい機能の説明"] }));
    }
    if (url.startsWith("https://github.com/")) return new Response(JSON.stringify({ objects: [{ actions: { download: { href: "https://files.example/x" } } }] }));
    await globalThis.gate;
    return new Response(globalThis.broken ? "x".repeat(size) : installer);
  };
}, { installer, sha256, size: Buffer.byteLength(installer) });

await page.locator("#models-dialog [data-close]").click();
const openUpdate = async () => {
  await page.click("#open-settings");
  await page.click("#set-tab-update");
};

// 新しい版の内容を出す
await openUpdate();
await page.click("#check-update");
await status("バージョン99.0.0があります");
await page.getByText("新しい機能の説明").waitFor();
await shot("update-found");

// 閉じても通知が残り、最新版なら出ない
await page.locator("#settings-dialog [data-close]").click();
assert.equal(await page.locator("#update-notice").innerText(), "99.0.0に更新できます");
await shot("update-notice");
await page.click("#update-notice");
await app.evaluate(() => { globalThis.version = "0.0.1"; });
await page.click("#check-update");
await status("最新版を使っています");
assert.equal(await page.locator("#update-notice").isVisible(), false);
await app.evaluate(() => { globalThis.version = "99.0.0"; });
await page.click("#check-update");
await status("バージョン99.0.0があります");

// 中止と、壊れたファイル
await app.evaluate(() => { globalThis.gate = new Promise((resolve) => { globalThis.open = resolve; }); });
await page.click("#run-update");
await status("ダウンロードしています");
await page.click("#cancel-update");
await app.evaluate(() => globalThis.open());
await status("中止しました");
await app.evaluate(() => { globalThis.broken = true; });
await page.click("#run-update");
await status("壊れています");
await app.evaluate(() => { globalThis.broken = false; });

// 書きかけの文章があれば、ダウンロードだけして再起動を待つ
await page.evaluate(() => { document.getElementById("input").value = "書きかけ"; });
await page.click("#run-update");
await status("準備ができました");
assert.equal(await page.locator("#run-update").innerText(), "再起動して更新");
await page.click("#run-update"); // 実行権限がないので起動に失敗する
await status("起動できませんでした");
await fs.chmod(path.join(dataDir, "updates", "LocalAIChat-Setup-99.0.0.exe"), 0o755);
assert.deepEqual(errors, []);
const closed = app.waitForEvent("close");
await page.click("#run-update");
await closed;
await new Promise((resolve) => { setTimeout(resolve, 500); });
assert.equal((await fs.readFile(argsFile, "utf8")).trim(), "--updated /S --force-run");
console.log("OK");
