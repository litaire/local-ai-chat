// 画面の動作テスト。使い方: xvfb-run -a npm run test:e2e -- [モデル.gguf]
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const modelFile = process.argv[2];
const shots = process.env.SHOTS_DIR;
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
if (modelFile) {
  await fs.mkdir(path.join(dataDir, "models"), { recursive: true });
  await fs.symlink(path.resolve(modelFile), path.join(dataDir, "models", path.basename(modelFile)));
}
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
delete env.NODE_OPTIONS;
const launch = () => electron.launch({ args: [".", "--no-sandbox"], env });
let app = await launch();
let page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = (name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });

if (!modelFile) {
  await page.waitForSelector("#models-dialog[open]");
  await page.waitForFunction(() => document.getElementById("hardware").textContent.includes("メモリ"), null, { timeout: 30000 });
  assert.equal(await page.locator("#catalog .badge").count(), 1);
  await shot("models");
  await page.click("#models-dialog [data-close]");
  await page.click("#open-settings");
  await page.selectOption("#set-theme", "dark");
  await page.fill("#set-system", "短く答えて");
  await shot("settings");
  await page.click("#save-settings");
  await page.click("#open-settings");
  assert.equal(await page.inputValue("#set-system"), "短く答えて");
} else {
  const finished = (timeout) => page.waitForFunction(() => document.getElementById("send").textContent === "送信", null, { timeout });
  // 小さいモデルは延々と書き続けることがある。その場合は停止し、実際に止まることを確かめる
  const idle = () => finished(60000).catch(async () => {
    console.log("長いので停止:", (await page.locator(".msg.assistant").last().innerText()).slice(-80).replace(/\s+/g, " "));
    await page.click("#send");
    await finished(15000);
  });
  const say = async (text) => {
    await page.fill("#input", text);
    await page.press("#input", "Enter");
    await page.waitForFunction(() => document.getElementById("send").textContent === "停止");
  };
  await say("私の名前はタロウです。覚えて、一言だけ返事してください。");
  await idle();
  await say("私の名前は何ですか？");
  await idle();
  const answer = await page.locator(".msg.assistant .body").last().innerText();
  console.log("回答:", answer);
  assert.equal(await page.locator(".msg .error").count(), 0, await page.locator("#messages").innerText());
  assert.match(answer, /タロウ|太郎|Taro/i);
  await say("Pythonでフィボナッチ数列を出力するコードを書いてください。");
  await idle();
  assert.ok(await page.locator(".msg pre code").count() > 0, await page.locator(".msg.assistant .body").last().innerText());
  await shot("chat");
  console.log("情報:", await page.locator(".msg.assistant .actions").last().innerText());
  await say("日本の歴史をできるだけ長く説明してください。");
  await page.waitForFunction(() => document.querySelector(".msg.assistant:last-child .body").textContent.length > 20, null, { timeout: 60000 });
  await page.click("#send");
  await idle();
  assert.match(await page.locator(".msg.assistant .actions").last().innerText(), /停止しました/);
  await page.setChecked("#thinking", true);
  await page.click("#new-chat");
  await say("17×23は？");
  await idle();
  // 小さいモデルは考えただけで終わることがある。その場合は空回答の案内が出ること
  const empty = !(await page.locator(".msg.assistant .body").last().innerText()).trim();
  const stopped = (await page.locator(".msg.assistant .actions").last().innerText()).includes("停止しました");
  assert.equal(await page.locator(".msg .error").count(), empty && !stopped ? 1 : 0);
  console.log("思考:", await page.locator("details.thought").count(), "回答:", await page.locator(".msg.assistant .body").last().innerText());
  // 再起動しても履歴が残る
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await page.waitForSelector(".chat-item");
  assert.equal(await page.locator(".chat-item").count(), 2);
  await page.fill("#search", "フィボナッチ");
  assert.equal(await page.locator(".chat-item").count(), 1);
  await page.click(".chat-item .open");
  assert.equal(await page.locator(".msg").count(), 8);
}
assert.deepEqual(errors, []);
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
