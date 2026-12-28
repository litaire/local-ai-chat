// VRAMが足りないときの知らせと、GPUでの読み込み直しの画面テスト。モデルは模擬。使い方: xvfb-run -a -s "-screen 0 1400x900x24" node test/e2e-vram.js
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const GEMMA = "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf"; // 名前だけを使う
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const files = {
  [`models/${GEMMA}`]: "", "models/unused.gguf": "",
  "settings.json": { modelFile: GEMMA, webExplained: true, theme: process.env.THEME ?? "dark" },
  "characters/c1.json": { id: "c1", name: "ゆう", personality: "幼馴染", createdAt: 1 },
  "chats/a.json": { id: "a", kind: "chat", title: "ゆうと会話", characterId: "c1", createdAt: 1, updatedAt: Date.now(), messages: [{ role: "user", content: "おはよう", createdAt: 1 }, { role: "assistant", content: "おはよう！", speaker: "ゆう", characterId: "c1", createdAt: 1 }] },
};
for (const [name, value] of Object.entries(files)) {
  await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
  await fs.writeFile(path.join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
}
const env = { ...process.env, LOCALCHAT_DATA_DIR: dir, LOCALCHAT_NO_TITLES: "1" };
delete env.NODE_OPTIONS;
const errors = [];
const app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : [])], env, colorScheme: null });
await app.evaluate(({ utilityProcess }) => {
  globalThis.vram = { gpuLayers: 0, tooBig: false }; // 今の空きで、GPUに載る層
  globalThis.freed = 0;
  globalThis.started = 0;
  const fork = utilityProcess.fork.bind(utilityProcess);
  utilityProcess.fork = (file, ...rest) => {
    if (!String(file).endsWith("/worker.js")) return fork(file, ...rest);
    globalThis.started++;
    const listeners = { message: [], exit: [] };
    const send = (message) => listeners.message.forEach((f) => f(message));
    const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
    let info = null;
    let answered;
    const load = async () => {
      if (info) return;
      if (globalThis.vram.gpuLayers < 49) {
        const done = new Promise((resolve) => { answered = resolve; });
        send({ type: "free-vram", toolId: 1 });
        await done;
        globalThis.freed++;
      }
      info = { gpu: "vulkan", totalLayers: 49, contextSize: 16384, loadMs: 1000, ...globalThis.vram };
    };
    return {
      on: (name, f) => listeners[name]?.push(f), once: (name, f) => listeners[name]?.push(f), kill: () => setTimeout(() => listeners.exit.splice(0).forEach((f) => f()), 5),
      postMessage: async ({ callId, method, params }) => {
        let value;
        if (method === "hardware") value = { gpu: "vulkan", gpuNames: ["GPU"], vramBytes: 16e9, vramFreeBytes: 1e9, sharedBytes: 0, ramBytes: 32e9, cpu: "test", loaded: info };
        else if (method === "toolResult") answered();
        else if (method === "prepare") {
          await load();
          value = info;
        } else if (method === "generate") {
          await load();
          if (globalThis.failure) return send({ type: "result", callId, error: globalThis.failure });
          send({ type: "chunk", id: params.id, kind: "text", text: "やっほー、みつき君。今日は何の話をする？" });
          await wait(100);
          value = { stopReason: "eogToken", tokensPerSecond: 6.2, stats: { ...info, waitMs: 1000, readMs: 500, toolMs: 0, tokens: 20 } };
        }
        send({ type: "result", callId, value });
      },
    };
  };
});
const page = await app.firstWindow();
page.setDefaultTimeout(10000);
page.on("pageerror", (e) => errors.push(e.message));
await page.waitForFunction(() => document.getElementById("model-select").value);
await page.evaluate(() => window.api.deleteModel("unused.gguf")); // 起動したときの本物のエンジンを止め、次から模擬を使わせる

const shot = async (name) => {
  if (!process.env.SHOTS_DIR) return;
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};
const setVram = (value) => app.evaluate((_electron, next) => { globalThis.vram = next; }, value);
const send = async (text) => {
  await page.fill("#input", text);
  await page.press("#input", "Enter");
  await page.waitForFunction(() => document.getElementById("send").textContent === "停止").catch(() => {});
  await page.waitForFunction(() => document.getElementById("send").textContent === "送信");
};
const note = page.locator(".slow-note");
const status = (text) => page.waitForFunction((part) => document.getElementById("engine-status").textContent.includes(part), text);

await page.locator("#history .open", { hasText: "ゆうと会話" }).first().click();
await send("ゆうと会話したい");
assert.equal(await note.count(), 1);
assert.match(await note.innerText(), /VRAMが足りないため、CPUで動かしています/);
assert.match(await page.locator(".msg.assistant").last().innerText(), /GPU 0\/49層（CPUで動作）/);
assert.equal(await app.evaluate(() => globalThis.freed), 1); // 読み上げのVRAMを空けるよう頼まれ、答えた
await shot("1-CPUで動いた知らせ");

// まだ空いていなければ、知らせは残る
await setVram({ gpuLayers: 20, tooBig: false });
await note.locator("button").click();
await status("まだVRAMが足りない");
assert.equal(await note.count(), 1);
await send("続けて");
assert.equal(await note.count(), 1); // 最後の返答だけに出す
assert.match(await note.innerText(), /一部をCPUで/);

// 空いた後なら、GPUに戻って知らせが消える
const before = await app.evaluate(() => globalThis.started);
await setVram({ gpuLayers: 49, tooBig: false });
await note.locator("button").click();
await status("GPUで読み込み直しました");
assert.equal(await note.count(), 0);
assert.equal(await app.evaluate(() => globalThis.started), before + 1);
await shot("2-読み込み直した後");
await send("ありがとう");
assert.equal(await note.count(), 0);

// もともとVRAMに収まらないモデルでは、押しても変わらないので出さない
await setVram({ gpuLayers: 20, tooBig: true });
await page.evaluate(() => window.api.reloadModel());
await send("大きいモデル");
assert.equal(await note.count(), 0);
assert.match(await page.locator(".msg.assistant").last().innerText(), /GPU 20\/49層（一部がCPUで動作）/);

// 読み込めなかったときの案内
const { NO_MEMORY } = await import("../src/main/model-load.js");
await app.evaluate((_electron, text) => { globalThis.failure = text; }, NO_MEMORY);
await send("もう一度");
assert.equal(await page.locator(".msg .error").innerText(), NO_MEMORY);
await shot("3-読み込めないとき");

assert.deepEqual(errors, []);
await app.close();
await fs.rm(dir, { recursive: true });
console.log("OK");
