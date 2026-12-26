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
env.LOCALCHAT_NO_TITLES = "1"; // 題は最初の文のままにする（e2e-titles.js で試す）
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
  const finished = (timeout) => page.waitForFunction(() => document.getElementById("send").textContent === "送信", null, { timeout });
  // 小さいモデルは考え続けることがあるので、長ければ止める
  await finished(25000).catch(async () => {
    await page.evaluate(() => document.getElementById("send").click());
    await finished(15000);
  });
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

// 作業フォルダ: プロジェクトの設定がチャットの初期値になり、チャット側で変えたり戻したりできる
const folder = () => page.evaluate(() => document.querySelector("#folder button > span").firstChild.textContent);
const folderIs = (text) => page.waitForFunction((t) => document.querySelector("#folder button > span")?.firstChild.textContent === t, text);
const chooseFolder = async (name) => {
  const dir = path.join(dataDir, "..", `${path.basename(dataDir)}-${name}`, name);
  await fs.mkdir(dir, { recursive: true });
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ filePaths: [p] }); }, dir);
};
const openFolders = async () => { await page.click("#plus"); await page.click("#folder button"); };
const closeFolders = () => page.locator("#folder-dialog [data-close]").click();
assert.equal(await folder(), "フォルダを使う");
await page.click("#project-bar button");
await chooseFolder("共通資料");
await page.click("#add-project-folder");
await page.locator(".project .model", { hasText: "共通資料" }).waitFor();
await shot("project-folder");
await folderIs("フォルダ: 共通資料（プロジェクト）");
await item("#project-list", "出張").locator(".open").click();
await folderIs("フォルダ: 共通資料（プロジェクト）");
// チャットで加えると、プロジェクトの分に足した、このチャットだけの設定になる
await openFolders();
await chooseFolder("個別");
await page.click("#add-folder");
await folderIs("フォルダ2件: 共通資料、個別");
await page.click("#add-folder"); // 同じフォルダは加えられない
await page.locator("#folder-error", { hasText: "個別" }).waitFor();
await shot("chat-folder");
await closeFolders();
// ほかのチャットには影響しない
await page.click("#project-list .chat-item .open");
await folderIs("フォルダ: 共通資料（プロジェクト）");
await item("#chat-list", "以前の会話").locator(".open").click();
await folderIs("フォルダを使う");
await item("#project-list", "社内規程").locator(".open").first().click();
await item("#project-list", "出張").locator(".open").click();
await folderIs("フォルダ2件: 共通資料、個別");
await openFolders();
await page.locator("#folder-list .model", { hasText: "共通資料" }).getByText("外す").click();
await folderIs("フォルダ: 個別");
await page.locator("#folder-list button").click();
await folderIs("フォルダ: 使わない");
await page.click("#inherit-folders");
await folderIs("フォルダ: 共通資料（プロジェクト）");
await closeFolders();
// 送信前の新しいチャットで選んだフォルダも、そのチャットに残る
await page.click("#new-chat");
await folderIs("フォルダを使う");
await chooseFolder("新規用");
await openFolders();
await folderIs("フォルダ: 新規用");
await send("こんにちは");
await page.click("#new-chat");
await folderIs("フォルダを使う");
await item("#chat-list", "こんにちは").locator(".open").click();
await folderIs("フォルダ: 新規用");
// 画面側から会話やプロジェクトを保存しても、フォルダは書き換えられない
await page.evaluate(async () => {
  const { chats, projects } = await window.api.getState();
  const chat = await window.api.getChat(chats.find((c) => c.title === "こんにちは").id);
  await window.api.saveChat({ ...chat, folders: ["/etc"] });
  await window.api.updateProject({ id: projects[0].id, folders: ["/etc"] });
});
assert.ok(!(await page.evaluate(async () => {
  const { chats, projects } = await window.api.getState();
  return Promise.all(chats.map((c) => window.api.getFolders({ chatId: c.id, projectId: projects[0].id })));
})).some((f) => [...f.paths, ...f.projectPaths].includes("/etc")));
await page.evaluate(async () => { const { chats } = await window.api.getState(); await window.api.deleteChat(chats.find((c) => c.title === "こんにちは").id); });
await page.fill("#search", "x"); // 一覧を描き直す
await page.fill("#search", "");
await item("#project-list", "社内規程").locator(".open").first().click();
await item("#project-list", "出張").locator(".open").click();

// 以前の会話をプロジェクトへ移す
assert.equal(await item("#chat-list", "以前の会話").locator("button").count(), 2); // 「移動」や「削除」を直接は出さない
await item("#chat-list", "以前の会話").locator(".more").click();
await shot("menu");
await page.mouse.click(600, 300); // 外側をクリックすると、何もせず閉じる
await page.locator("#item-menu").waitFor({ state: "hidden" });
await item("#chat-list", "以前の会話").locator(".open").click({ button: "right" });
await page.locator("#item-menu").getByText("プロジェクトへ移動").click();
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
await page.waitForFunction(() => document.querySelectorAll(".msg").length === 2);
assert.deepEqual(errors, []);
await app.close();
for (const suffix of ["", "-共通資料", "-個別", "-新規用"]) await fs.rm(dataDir + suffix, { recursive: true });
console.log("OK");
