// 「覚えたこと」の画面テスト。使い方: xvfb-run -a node test/e2e-memory.js モデル.gguf
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
await fs.mkdir(path.join(dataDir, "models"));
await fs.symlink(path.resolve(process.argv[2]), path.join(dataDir, "models", "model.gguf"));
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
env.LOCALCHAT_NO_TITLES = "1"; // 題は最初の文のままにする（e2e-titles.js で試す）
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const list = () => page.evaluate(async () => (await window.api.listMemories()).map((m) => m.text));
const rows = (count) => page.waitForFunction((n) => document.querySelectorAll("#memory-list .model").length === n, count);
const send = async (text) => {
  await page.fill("#input", text);
  await page.press("#input", "Enter");
  await page.waitForFunction(() => document.getElementById("send").textContent === "停止");
  const finished = (timeout) => page.waitForFunction(() => document.getElementById("send").textContent === "送信", null, { timeout });
  // 小さいモデルは同じことを繰り返すことがあるので、長ければ止める
  await finished(60000).catch(async () => {
    await page.click("#send");
    await finished(15000);
  });
  return page.locator(".msg.assistant").last().innerText();
};
await page.evaluate(() => window.api.saveSettings({ temperature: 0, contextSize: 4096 }));

// 画面から追加、変更、削除する
await page.click("#open-memory");
assert.match(await page.locator("#memory-list").innerText(), /まだありません/);
for (const text of ["飼っている猫の名前はモモ", "消す予定の内容"]) {
  await page.fill("#memory-input", text);
  await page.press("#memory-input", "Enter");
  await page.waitForFunction(() => document.getElementById("memory-input").value === "");
}
await rows(2);
await page.locator("#memory-list").getByText("直す").first().click();
await page.fill("#memory-list input", "飼っている猫の名前はコムギ");
await shot("memory-edit");
await page.press("#memory-list input", "Enter");
await page.locator("#memory-list .info", { hasText: "コムギ" }).waitFor();
await page.getByText("消す", { exact: true }).last().click();
await rows(1);
assert.deepEqual(await list(), ["飼っている猫の名前はコムギ"]);
await page.click("#memory-dialog [data-close]");

// 新しいチャットで最初から使われる
const answer = await send("私が飼っている猫の名前は？");
console.log("回答:", answer);
assert.match(answer, /コムギ/);

// チャットで頼むと覚える
await page.click("#new-chat");
console.log("回答:", await send("私は左利きです。覚えておいて"));
assert.ok((await list()).some((text) => text.includes("左利き")));
assert.match(await page.locator(".tools").innerText(), /覚えた: .*左利き/);
await page.click("#open-memory");
await rows(2);
await shot("memory");

// すべて消す。オフにした設定は残る
await page.click("#clear-memory");
await page.click("#prompt-dialog button.primary");
await rows(0);
await page.uncheck("#use-memory");
await page.waitForFunction(async () => (await window.api.getState()).settings.memory === false);
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
