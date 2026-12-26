// PDFなどの読み取りの画面テスト（モデル不要）。使い方: xvfb-run -a node test/e2e-documents.js
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const fixture = (name) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
await fs.mkdir(path.join(dataDir, "models"));
await fs.writeFile(path.join(dataDir, "models", "model.gguf"), "");
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
env.LOCALCHAT_NO_TITLES = "1"; // 題は最初の文のままにする（e2e-titles.js で試す）
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [process.env.APP_DIR ?? ".", "--no-sandbox"], env });
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const choose = (...files) => app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ filePaths }); }, files);

// 添付。読めないものは理由を出す
await choose(fixture("請求書.pdf"), fixture("scan.pdf"));
await page.click("#plus");
await page.click("#attach");
await page.locator("#attachments .chip", { hasText: "請求書.pdf" }).waitFor();
assert.equal(await page.locator("#attachments .chip").count(), 1);
await page.locator("#engine-status", { hasText: "スキャンした画像" }).waitFor();
const bytes = [...await fs.readFile(fixture("請求書.pdf"))];
const { text } = await page.evaluate((b) => window.api.decodeAttachment({ name: "請求書.pdf", bytes: new Uint8Array(b) }), bytes);
assert.match(text, /48,600円/);

// プロジェクトの参考ファイル
await page.click("#new-project");
await page.fill("#prompt-input", "経理");
await page.click("#prompt-dialog button.primary");
await choose(fixture("請求書.pdf"));
await page.click("#add-project-files");
await page.locator(".project .model", { hasText: "請求書.pdf" }).waitFor();
if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, "documents.png") });
const [name] = await fs.readdir(path.join(dataDir, "projects"));
assert.match(await fs.readFile(path.join(dataDir, "projects", name), "utf8"), /青空銀行/);
assert.deepEqual(errors, []);
await app.close();
console.log("OK");
