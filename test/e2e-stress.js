// いじわるな操作とデータの画面テスト。モデルは模擬。使い方: xvfb-run -a node test/e2e-stress.js
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const MODEL = "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf"; // 名前だけを使う

/** hardwareMs は、GPUの確認にかかる時間。files は、起動の前に置くファイル。 */
async function start({ files = {}, hardwareMs = 0 } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
  for (const [name, value] of Object.entries({ [`models/${MODEL}`]: "", "models/unused.gguf": "", ...files })) {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await fs.writeFile(path.join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
  }
  const env = { ...process.env, LOCALCHAT_DATA_DIR: dir, LOCALCHAT_NO_TITLES: "1" };
  delete env.NODE_OPTIONS;
  const app = await electron.launch({ args: [".", "--no-sandbox"], env });
  await app.evaluate(({ utilityProcess }, delay) => {
    globalThis.reply = { chunks: 20, text: "あ" };
    globalThis.generated = 0;
    const fork = utilityProcess.fork.bind(utilityProcess);
    utilityProcess.fork = (file, ...rest) => {
      if (!String(file).endsWith("/worker.js")) return fork(file, ...rest);
      const listeners = { message: [], exit: [] };
      const send = (message) => listeners.message.forEach((f) => f(message));
      const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
      let current = null;
      return {
        on: (name, f) => listeners[name]?.push(f), once: (name, f) => listeners[name]?.push(f), kill: () => setTimeout(() => listeners.exit.splice(0).forEach((f) => f()), 5),
        postMessage: async ({ callId, method, params }) => {
          let value;
          if (method === "hardware") {
            await wait(delay);
            value = { gpu: null, gpuNames: [], vramBytes: 0, vramFreeBytes: 0, sharedBytes: 0, ramBytes: 16e9, cpu: "test", loaded: null };
          } else if (method === "stop" && current === params.id) current = null;
          else if (method === "generate") {
            globalThis.generated++;
            current = params.id;
            for (let i = 0; i < globalThis.reply.chunks && current === params.id; i++) {
              send({ type: "chunk", id: params.id, kind: "text", text: globalThis.reply.text });
              await wait(20);
            }
            value = { stopReason: current === params.id ? "eogToken" : "abort", tokensPerSecond: 10 };
          }
          send({ type: "result", callId, value });
        },
      };
    };
  }, hardwareMs);
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.waitForFunction(() => document.getElementById("model-select").value);
  // 起動したときの本物のエンジンを止め、次から模擬を使わせる
  if (!hardwareMs) await page.evaluate(() => window.api.deleteModel("unused.gguf"));
  return {
    app, page, errors,
    send: async (text) => { await page.fill("#input", text); await page.press("#input", "Enter"); },
    idle: () => page.waitForFunction(() => document.getElementById("send").textContent === "送信"),
    last: () => page.locator(".msg.assistant .body").last().innerText(),
    close: async () => { await app.close(); await fs.rm(dir, { recursive: true }); },
  };
}

// GPUを確かめている間に止めたら、その後も答え始めない
{
  const { app, page, errors, send, idle, close } = await start({ hardwareMs: 2000 });
  await send("こんにちは");
  await page.click("#send");
  await idle();
  assert.match(await page.locator(".msg.assistant .actions").last().innerText(), /停止しました/);
  assert.equal(await page.locator(".msg .error").count(), 0);
  assert.equal(await app.evaluate(() => globalThis.generated), 0);
  assert.deepEqual(errors, []);
  await close();
}

const chat = (id, content, others = {}) => ({ id, kind: "chat", title: id, createdAt: 1, updatedAt: 1, messages: [{ role: "user", content: "質問", createdAt: 1 }, { role: "assistant", content, createdAt: 1, ...others }] });
const { app, page, errors, send, idle, last, close } = await start({ files: {
  "settings.json": "{", "folders.json": "null", "memory.json": "{}", "favorites.json": "null", "browser.json": "[1]", "projects/broken.json": "{", "characters/unnamed.json": { id: "unnamed" },
  "chats/broken.json": "{", "chats/empty.json": "", "chats/null.json": "null",
  "chats/nested.json": chat("nested", `${">".repeat(6000)}x`), "chats/tools.json": chat("tools", "はい", { tools: [{ name: "read_file", params: null, result: null }] }), "chats/good.json": chat("good", "はい"),
} });

// 壊れたファイルがあっても、残りの会話を開き、答えられる
assert.deepEqual((await page.locator("#chat-list .open").allInnerTexts()).sort(), ["good", "nested", "tools"]);
for (const id of ["nested", "tools", "good"]) {
  await page.locator("#chat-list .open", { hasText: id }).click();
  await page.waitForFunction(() => document.querySelectorAll(".msg").length === 2);
}
await send("続き");
await idle();
assert.equal(await last(), "あ".repeat(20));

// 連打しても1回だけ送り、止めた後も使える
await page.click("#new-chat");
await page.fill("#input", "連打");
await page.evaluate(() => { for (let i = 0; i < 10; i++) document.getElementById("input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
await idle();
assert.equal(await page.locator(".msg.user").count(), 1);
for (let i = 0; i < 5; i++) {
  await page.fill("#input", `連打${i}`);
  for (let k = 0; k < 4; k++) await page.click("#send");
}
await idle();
await send("最後");
await idle();
assert.equal(await last(), "あ".repeat(20));

// 返事に書かれたプログラムは動かず、画像を通じて外に通信もしない
const hits = [];
const server = http.createServer((request, response) => { hits.push(request.url); response.end(); }).listen(0);
await app.evaluate((_electron, url) => { globalThis.reply = { chunks: 1, text: `![a](${url}/a) <img src="${url}/b" onerror="window.hacked=1"><script>window.hacked=1</script><iframe src="${url}/c"></iframe>` }; }, `http://127.0.0.1:${server.address().port}`);
await send("画像");
await idle();
await page.waitForTimeout(500);
assert.deepEqual(hits, []);
assert.equal(await page.evaluate(() => window.hacked), undefined);
assert.equal(await page.locator(".msg iframe, .msg script").count(), 0);
server.close();
assert.deepEqual(errors, []);
await close();
console.log("OK");
