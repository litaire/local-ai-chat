// 日時の表示とプロジェクトの画面テスト。使い方: xvfb-run -a node test/e2e-project.js モデル.gguf
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
await fs.mkdir(path.join(dataDir, "models"));
await fs.mkdir(path.join(dataDir, "chats"));
await fs.symlink(path.resolve(process.argv[2]), path.join(dataDir, "models", "model.gguf"));
// 0.3.0以前の形式の会話（メッセージに時刻がない）
await fs.writeFile(path.join(dataDir, "chats", "old-1.json"), JSON.stringify({ id: "old-1", title: "以前の会話", createdAt: 1, updatedAt: 1, messages: [{ role: "user", content: "昔の質問" }, { role: "assistant", content: "昔の答え", model: "model" }] }));
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const item = (list, text) => page.locator(`${list} .chat-item`, { hasText: text });
const TIME = /20\d\d\/\d{1,2}\/\d{1,2} \d{1,2}:\d\d/;
const send = async (text) => {
  await page.fill("#input", text);
  await page.press("#input", "Enter");
  await page.waitForFunction(() => document.getElementById("send").textContent === "停止");
  await page.waitForFunction(() => document.getElementById("send").textContent === "送信", null, { timeout: 60000 });
  return page.locator(".msg.assistant .body").last().innerText();
};

// 以前の会話も開ける。時刻は記録がないので出さない
await item("#chat-list", "以前の会話").locator(".open").click();
assert.equal(await page.locator(".msg").count(), 2);
assert.equal(await page.locator(".msg time").count(), 0);

// 指示と参考ファイルを登録する
await page.click("#new-project");
await page.fill("#prompt-input", "社内規程");
await page.click("#prompt-dialog button.primary");
await page.fill("#project-instructions", "回答の最後に必ず「以上です」と書いてください。");
const file = path.join(dataDir, "規程.txt");
await fs.writeFile(file, "出張の日当は2,350円とする。");
await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ filePaths: [p] }); }, file);
await page.click("#add-project-files");
await page.locator(".project .model", { hasText: "規程.txt" }).waitFor();
assert.match(await page.locator("#project-bar").innerText(), /指示と参考ファイル1件/);
assert.match(await page.inputValue("#project-instructions"), /以上です/);
await shot("project");

await page.evaluate(() => window.api.saveSettings({ temperature: 0 }));
const answer = await send("出張の日当はいくらですか？");
console.log("回答:", answer);
assert.match(answer, /2,?350/);
assert.equal(await page.locator(".msg time").count(), 2);
for (const text of await page.locator(".msg time").allInnerTexts()) assert.match(text, TIME);
assert.equal(await page.locator("#project-list .project-chats .chat-item").count(), 1);
assert.equal(await page.locator("#chat-list .chat-item").count(), 1);
await shot("project-chat");
const saved = () => page.evaluate(async () => { const { chats } = await window.api.getState(); return window.api.getChat(chats.find((c) => c.title.startsWith("出張")).id); });
assert.equal((await saved()).messages[1].usedFiles, true);

// 以前の会話をプロジェクトへ移す
await item("#chat-list", "以前の会話").hover();
await item("#chat-list", "以前の会話").getByText("移動").click();
await page.selectOption("#prompt-select", { label: "社内規程" });
await shot("project-move");
await page.click("#prompt-dialog button.primary");
await page.waitForFunction(() => document.querySelectorAll(".project-chats .chat-item").length === 2);

// プロジェクトを消しても会話は残る
await page.click("#project-bar button");
await page.locator(".project .title").getByText("削除").click();
await page.click("#prompt-dialog button.primary");
await page.waitForFunction(() => document.querySelectorAll("#chat-list .chat-item").length === 2);
assert.equal(await page.locator("#project-list .chat-item").count(), 0);
await item("#chat-list", "出張").locator(".open").click();
assert.equal(await page.locator(".msg").count(), 2);
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
