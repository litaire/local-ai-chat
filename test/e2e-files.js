// ファイル操作の画面テスト。使い方: xvfb-run -a node test/e2e-files.js モデル.gguf
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const base = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const dataDir = path.join(base, "data");
const work = path.join(base, "仕事");
await fs.mkdir(path.join(dataDir, "models"), { recursive: true });
await fs.mkdir(work);
await fs.writeFile(path.join(work, "old.txt"), "こんにちは");
await fs.symlink(path.resolve(process.argv[2]), path.join(dataDir, "models", "model.gguf"));
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
env.LOCALCHAT_NO_TITLES = "1"; // 題は最初の文のままにする（e2e-titles.js で試す）
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
// OSのフォルダ選択画面だけは自動操作できないため、選んだ結果を差し替える
const choose = (folder) => app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ filePaths: [p] }); }, folder);
const status = () => page.locator("#engine-status").innerText();

await choose("/");
await page.click("#plus");
await page.getByText("フォルダを使う").click();
await page.waitForFunction(() => document.getElementById("engine-status").textContent.includes("指定できません"));
await choose(base); // アプリのデータを含む場所
await page.click("#plus");
await page.getByText("フォルダを使う").click();
assert.match(await status(), /指定できません/);
await choose(work);
await page.click("#plus");
await page.getByText("フォルダを使う").click();
await page.locator("#active-tools").getByText("フォルダ: 仕事").waitFor();

await page.evaluate(() => window.api.saveSettings({ temperature: 0.1 }));
const ask = async (allow) => {
  for (let i = 0; i < 6; i++) {
    await page.click("#new-chat");
    await page.click("#plus");
    await page.getByText("フォルダを使う").click(); // フォルダはチャットごとに選ぶ
    await page.locator("#active-tools").getByText("フォルダ: 仕事").waitFor();
    await page.fill("#input", "move_file で old.txt を new.txt に名前変更して");
    await page.press("#input", "Enter");
    await page.waitForFunction(() => document.getElementById("confirm-dialog").open || document.getElementById("send").textContent === "送信", null, { timeout: 45000 }).catch(() => page.click("#send"));
    await page.waitForTimeout(500);
    console.log("試行", allow, i, await page.locator(".msg.assistant").last().innerText().catch(() => ""));
    if (!await page.locator("#confirm-dialog").isVisible()) continue; // 小さいモデルは操作を呼ばないことがある
    assert.ok((await fs.readdir(work)).includes("old.txt"), "確認前に実行されている");
    if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, "confirm.png") });
    console.log("確認:", (await page.locator("#confirm-dialog").innerText()).replace(/\s+/g, " "));
    if (allow === "stop") await page.evaluate(() => document.getElementById("send").click());
    else await page.click(allow ? "#confirm-allow" : "#confirm-deny");
    const deadline = Date.now() + 20000; // 小さいモデルは操作の後も延々と考えることがある
    while (await page.locator("#send").innerText() !== "送信") {
      if (allow !== true && await page.locator("#confirm-dialog").isVisible()) await page.click("#confirm-deny").catch(() => {});
      if (Date.now() > deadline) await page.evaluate(() => document.getElementById("send").textContent === "停止" && document.getElementById("send").click());
      await page.waitForTimeout(200);
    }
    return;
  }
  throw new Error("モデルがファイル操作を呼び出しませんでした");
};
await ask(false);
assert.deepEqual(await fs.readdir(work), ["old.txt"]);
assert.ok(await page.locator(".tools li.failed").count() > 0);
await ask("stop");
assert.equal(await page.locator("#confirm-dialog").isVisible(), false);
assert.deepEqual(await fs.readdir(work), ["old.txt"]);
await ask(true);
// 小さいモデルは頼みと違う操作を選ぶこともあるため、種類は問わず「許可した変更が実際に行われたこと」を確かめる
const snapshot = JSON.stringify(await Promise.all((await fs.readdir(work)).map(async (n) => [n, await fs.readFile(path.join(work, n), "utf8").catch(() => "フォルダ")])));
console.log("許可後:", snapshot, await page.locator(".tools").last().innerText());
assert.notEqual(snapshot, JSON.stringify([["old.txt", "こんにちは"]]));
if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, "files.png") });
await page.click("#plus");
await page.click("#folder button");
await page.locator("#folder-list button", { hasText: "外す" }).click();
await page.locator("#folder-dialog [data-close]").click();
await page.getByText("フォルダを使う").waitFor({ state: "attached" });
assert.deepEqual(errors, []);
await app.close();
await fs.rm(base, { recursive: true });
console.log("OK");
