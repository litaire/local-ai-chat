// 0.22.0の画面テスト（停止の直後の送信、途中の保存、下書き、長い会話、一覧、案内など）。モデルは模擬。使い方: xvfb-run -a -s "-screen 0 1400x900x24" node test/e2e-polish.js
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const GEMMA = "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf"; // 名前だけを使う
const RPMAX = "Mistral-Nemo-12B-ArliAI-RPMax-v1.2-Q4_K_M.gguf";
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const DAY = 864e5;
const now = Date.now();
const talk = (id, title, updatedAt, count = 2, others = {}) => ({ id, kind: "chat", title, createdAt: 1, updatedAt, messages: Array.from({ length: count }, (_, i) => (i % 2 ? { role: "assistant", content: `**答え${i}**です。\n\n- 1つ目\n- 2つ目`, createdAt: 1 } : { role: "user", content: `質問${i}`, createdAt: 1 })), ...others });
const files = {
  [`models/${GEMMA}`]: "", [`models/${RPMAX}`]: "", "models/unused.gguf": "",
  "settings.json": { modelFile: GEMMA, webExplained: true, theme: process.env.THEME ?? "light" },
  "characters/c1.json": { id: "c1", name: "ゆう", personality: "幼馴染", createdAt: 1 },
  "memory.json": [{ id: "m1", text: "金額は円で書く" }, { id: "m2", field: "call", text: "みさき" }],
  "chats/a.json": talk("a", "今日の会話", now), "chats/b.json": talk("b", "きのうの会話", now - DAY), "chats/old.json": talk("old", "昔の会話", now - 30 * DAY),
  "chats/long.json": talk("long", "長い会話", now - 40 * DAY, 400),
};
for (const [name, value] of Object.entries(files)) {
  await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
  await fs.writeFile(path.join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
}
const env = { ...process.env, LOCALCHAT_DATA_DIR: dir, LOCALCHAT_NO_TITLES: "1" };
delete env.NODE_OPTIONS;
const errors = [];
let app, page;
const shot = async (name) => {
  if (!process.env.SHOTS_DIR) return;
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};

async function launch() {
  app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : [])], env, colorScheme: null });
  await app.evaluate(({ utilityProcess }) => {
    globalThis.reply = { chunks: 10, text: "あ" };
    globalThis.asked = [];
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
          if (method === "hardware") value = { gpu: null, gpuNames: [], vramBytes: 0, vramFreeBytes: 0, sharedBytes: 0, ramBytes: 16e9, cpu: "test", loaded: null };
          else if (method === "stop" && current === params.id) current = null;
          else if (method === "summarize") {
            current = params.id;
            while (current === params.id) await wait(20);
            await wait(800); // 止めるよう頼んでも、すぐには終わらない
            value = null;
          } else if (method === "generate") {
            globalThis.asked.push(params.messages.at(-1).content);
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
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.waitForFunction(() => document.getElementById("model-select").value);
}
const open = async (title) => {
  await page.locator("#history .open", { hasText: title }).first().click();
  await page.waitForFunction((name) => document.querySelector(".chat-item.active .open")?.title === name, title);
};
const idle = () => page.waitForFunction(() => document.getElementById("send").textContent === "送信");
const busy = () => page.waitForFunction(() => document.getElementById("send").textContent === "停止");
const send = async (text) => { await page.fill("#input", text); await page.press("#input", "Enter"); };
const last = () => page.locator(".msg.assistant .body").last().innerText();
const reply = (value) => app.evaluate((_electron, next) => { globalThis.reply = next; }, value);
const input = () => page.inputValue("#input");

await launch();
await page.evaluate(() => window.api.deleteModel("unused.gguf")); // 起動したときの本物のエンジンを止め、次から模擬を使わせる

// 一覧を日付で分ける
const heads = () => page.locator("#chat-list .day-head").allInnerTexts();
assert.equal((await heads())[0], "今日");
assert.equal((await heads()).at(-1), "それ以前");
await shot("list");

// 引き継ぎの要約を閉じた直後に送っても、止まるのを待って答える
await open("今日の会話");
await page.click("#carry-chat");
await page.waitForTimeout(200);
await page.locator("#carry-dialog [data-close]").first().click();
await send("ありがとう");
await idle();
assert.equal(await page.locator(".msg .error").count(), 0);
assert.equal(await last(), "あ".repeat(10));

// 下書きは会話ごとに残る
await page.fill("#input", "今日の下書き");
await open("きのうの会話");
assert.equal(await input(), "");
await page.fill("#input", "きのうの下書き");
await open("今日の会話");
assert.equal(await input(), "今日の下書き");
await page.click("#new-chat");
assert.equal(await input(), "");
await page.fill("#input", "新しい下書き");
await page.click("#screen-image");
assert.equal(await input(), "");
await page.click("#screen-chat");
assert.equal(await input(), "新しい下書き");
// 新しい会話を始めたら、下書きは消える
await page.press("#input", "Enter");
await busy();
await idle();
await page.click("#new-chat");
assert.equal(await input(), "");

// 書き終わった段落は描き直さず、選んだ文字が残る。書き終わっても残る
await reply({ chunks: 150, text: "- 項目の**説明**と `code`\n" });
await send("長く");
await page.waitForFunction(() => document.querySelectorAll(".msg:last-child li").length > 10);
await page.evaluate(() => getSelection().selectAllChildren(document.querySelectorAll(".msg:last-child li")[2]));
const picked = () => page.evaluate(() => getSelection().toString());
assert.equal(await picked(), "項目の説明と code");
await page.waitForFunction(() => document.querySelectorAll(".msg:last-child li").length > 60);
assert.equal(await picked(), "項目の説明と code");
// 上を読んでいる間に書き終わっても、位置を変えない
await page.evaluate(() => { document.getElementById("messages").scrollTop = 0; });
await idle();
assert.equal(await page.locator(".msg:last-child li").count(), 150);
assert.equal(await picked(), "項目の説明と code");
assert.equal(await page.evaluate(() => document.getElementById("messages").scrollTop), 0);
// 途中の書き方が変わっても、最後はふつうに組み立てたものと同じになる
const mixed = "# 題\n\n文章 **強調\nの続き** です。\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nconst a = 1;\n\nconst b = `x`;\n```\n\n1. 一\n   - 中\n2. 二\n\n[印]: https://example.com\n\n[印] を見る\n";
await app.evaluate((_electron, text) => {
  let at = 0;
  globalThis.reply = { chunks: text.length, get text() { return text[at++ % text.length]; } };
}, mixed);
await send("混ぜて");
await busy();
await page.locator(".msg:last-child pre .copy").waitFor();
await idle();
const live = await page.locator(".msg:last-child .body").innerHTML();
await open("きのうの会話");
await page.locator("#chat-list .open").first().click();
await page.waitForFunction(() => document.querySelector(".msg:last-child pre"));
assert.equal(live, await page.locator(".msg:last-child .body").innerHTML());
assert.equal(await page.locator(".msg:last-child td").count(), 2);
await app.evaluate(({ clipboard }) => clipboard.clear());
await page.locator(".msg:last-child pre .copy").click();
await page.getByText("コピーしました").waitFor();
await reply({ chunks: 10, text: "あ" });

// 長い会話は、終わりから描く。残りも描き終わり、位置は一番下のまま。続きを送っても、前の要素を作り直さない
await open("長い会話");
assert.match(await last(), /答え399/);
await page.waitForFunction(() => document.querySelectorAll(".msg").length === 400);
assert.deepEqual(await page.locator(".msg.user .body").allInnerTexts(), Array.from({ length: 200 }, (_, i) => `質問${i * 2}`));
assert.ok(await page.evaluate(() => { const box = document.getElementById("messages"); return box.scrollHeight - box.scrollTop - box.clientHeight < 5; }));
await page.evaluate(() => { document.querySelector(".msg").mark = document.querySelectorAll(".msg")[390].mark = true; });
await send("続き");
await busy();
await idle();
assert.equal(await page.locator(".msg").count(), 402);
assert.equal(await page.evaluate(() => document.querySelector(".msg").mark && document.querySelectorAll(".msg")[390].mark), true);
assert.equal(await page.getByText("再生成", { exact: true }).count(), 1);
await page.getByText("再生成", { exact: true }).click();
await busy();
await idle();
assert.equal(await page.locator(".msg").count(), 402);
// 開いた直後に検索しても、古い発言まで探す
await open("昔の会話");
await page.locator("#history .open", { hasText: "長い会話" }).click();
await page.waitForFunction(() => document.querySelectorAll(".msg").length > 20);
await page.keyboard.press("Control+f");
await page.fill("#find input", "質問0");
await page.waitForFunction(() => document.querySelector("#find output").textContent === "1 / 1");
await page.keyboard.press("Escape");

// 編集はEscでやめられる。生成は止めない
await page.locator(".msg.user").last().getByText("編集").click();
await page.locator(".msg textarea").fill("書き換え");
await page.keyboard.press("Escape");
assert.equal(await page.locator(".msg textarea").count(), 0);
assert.equal(await page.locator(".msg.user .body").last().innerText(), "続き");
await page.locator(".msg.user").last().getByText("編集").click();
await page.locator(".msg textarea").fill("書き換え");
await page.getByText("送信し直す").click();
await busy();
await idle();
assert.equal(await page.locator(".msg.user .body").last().innerText(), "書き換え");
assert.equal(await page.locator(".msg").count(), 402);

// 案内は1つにまとめ、すべてに向くモデルをすすめる
await page.click("#new-chat");
await page.selectOption("#model-select", RPMAX);
await page.click("#plus");
await page.setChecked("#web", true);
await page.keyboard.press("Escape");
await page.locator("#character-picker button", { hasText: "ゆう" }).click();
assert.match(await page.locator("#advice").innerText(), /RPMax v1\.2は、Web検索が苦手で、キャラクターの口調が崩れやすいモデルです。/);
assert.equal(await page.locator("#advice button").count(), 1);
await shot("advice");
await page.click("#advice button");
await page.waitForSelector("#advice", { state: "hidden" });
assert.equal(await page.inputValue("#model-select"), GEMMA);

// ダウンロード済みのモデルは、一覧から使える
await page.click("#open-models");
const row = (name) => page.locator("#catalog .model", { hasText: name });
assert.equal(await row(/^Gemma 4 12B(?! heretic)/).locator("button").innerText(), "使用中");
assert.equal(await row("Gemma 4 E2B").locator("button").innerText(), "ダウンロード");
await row("RPMax").locator("button").scrollIntoViewIfNeeded();
await shot("models");
await row("RPMax").locator("button").click();
await page.waitForFunction((file) => document.getElementById("model-select").value === file, RPMAX);
assert.equal(await row("RPMax").locator("button").innerText(), "使用中");
await row(/^Gemma 4 12B(?! heretic)/).locator("button").click();
await page.keyboard.press("Escape");

// 設定のタブを変えても、画面の大きさと位置が変わらない
await page.click("#open-settings");
const boxes = new Set();
for (const tab of ["basic", "ai", "voice", "web", "data", "update"]) {
  await page.click(`#set-tab-${tab}`);
  boxes.add(JSON.stringify(await page.locator("#settings-dialog").boundingBox()));
}
assert.equal(boxes.size, 1);
await page.click("#set-tab-voice");
await shot("settings");
await page.keyboard.press("Escape");

// 本文と入力欄の左右の端がそろう
await open("長い会話");
const edges = await page.evaluate(() => [document.querySelector(".msg.assistant"), document.getElementById("composer")].map((node) => { const { left, right } = node.getBoundingClientRect(); return [Math.round(left), Math.round(right)]; }));
assert.deepEqual(edges[0], edges[1]);
await shot("chat");

// 一覧をたたむと、次に起動したときも残る。検索のキーで出てくる
await page.click("#toggle-sidebar");
assert.equal(await page.locator("#sidebar").isVisible(), false);
await shot("no-sidebar");

// 「全部忘れて」は、確認してからアプリが消す。モデルには頼まない
const asked = () => app.evaluate(() => globalThis.asked.length);
const before = await asked();
await send("覚えたことを全部忘れて");
await page.waitForSelector("#prompt-dialog[open]");
await shot("forget");
await page.click("#prompt-cancel");
await idle();
assert.match(await last(), /そのまま残っています/);
assert.equal((await page.evaluate(() => window.api.listMemories())).length, 2);
await send("全部忘れて");
await page.click("#prompt-dialog button.primary");
await idle();
assert.match(await last(), /すべて忘れました/);
assert.equal((await page.evaluate(() => window.api.listMemories())).length, 0);
assert.equal(await asked(), before);

// 書いている途中でアプリが落ちても、そこまでの返事と下書きが残る
await reply({ chunks: 1000, text: "途中の返事。" });
await send("落ちる前");
await busy();
await page.fill("#input", "落ちる前の下書き");
while (!(await page.evaluate(() => window.api.getChat("long"))).messages.at(-1).cut) await page.waitForTimeout(100);
assert.equal(await page.locator("#send").textContent(), "停止");
const exited = new Promise((resolve) => { app.process().once("exit", resolve); });
app.process().kill("SIGKILL");
await exited;
await launch();
assert.equal(await page.locator("#sidebar").isVisible(), false);
await page.keyboard.press("Control+Shift+F");
assert.equal(await page.locator("#sidebar").isVisible(), true);
await open("長い会話");
assert.match(await last(), /^途中の返事。/);
assert.match(await page.locator(".msg.assistant .actions").last().innerText(), /途中までです/);

// ふつうに閉じたときは、閉じる直前の返事と下書きまで残る
await page.evaluate(() => window.api.deleteModel("unused.gguf"));
await reply({ chunks: 1000, text: "閉じる前。" });
await page.fill("#input", "");
await send("閉じる");
await page.waitForFunction(() => document.querySelector(".msg:last-child .body").textContent.length > 100);
await page.fill("#input", "閉じる前の下書き");
const shown = (await last()).length;
await app.close();
const saved = JSON.parse(await fs.readFile(path.join(dir, "chats/long.json"), "utf8")).messages.at(-1);
assert.ok(saved.cut && saved.content.length >= shown, `${saved.content.length} / ${shown}`);
await launch();
await open("長い会話");
assert.equal(await input(), "閉じる前の下書き");

// 並べ替えた分は日付で分けず、日付順に戻せる
await page.locator("#chat-list .open", { hasText: "昔の会話" }).dragTo(page.locator("#chat-list .chat-item").first(), { targetPosition: { x: 40, y: 2 } });
await page.getByText("日付順に戻す").waitFor();
assert.equal((await page.locator("#chat-list .open").allInnerTexts())[0], "昔の会話");
await page.getByText("日付順に戻す").click();
await page.click("#prompt-dialog button.primary");
await page.getByText("日付順に戻す").waitFor({ state: "detached" });
assert.equal((await page.locator("#chat-list .open").allInnerTexts()).at(-1), "昔の会話");

// ファイルを読んでいる間に別の会話へ移っても、頼んだ会話に添付する。読み終わるまでは送信しない
await app.evaluate(({ ipcMain }) => {
  ipcMain.removeHandler("api:decodeAttachment");
  ipcMain.handle("api:decodeAttachment", async (_event, { name }) => {
    await new Promise((resolve) => { setTimeout(resolve, 700); });
    return { value: { name, text: "中身" } };
  });
});
const drop = (type) => page.evaluate((kind) => {
  const data = new DataTransfer();
  if (kind === "file") data.items.add(new File(["中身"], "資料.txt"));
  else data.setData("text/plain", "選んだ文章");
  const event = new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true });
  document.getElementById("input").dispatchEvent(event);
  return event.defaultPrevented;
}, type);
assert.equal(await drop("text"), false); // 文章は、ふつうに入力欄へ入る
await open("今日の会話");
await page.fill("#input", "資料を読んで");
const count = await page.locator(".msg").count();
assert.equal(await drop("file"), true);
await page.press("#input", "Enter");
await page.getByText("読み終わってから").waitFor();
assert.equal(await page.locator(".msg").count(), count);
await open("昔の会話");
await page.waitForTimeout(1000);
assert.equal(await page.locator("#attachments .chip").count(), 0);
await open("今日の会話");
assert.match(await page.locator("#attachments").innerText(), /資料\.txt/);
await page.locator("#attachments button").click();
await page.fill("#input", "");

// 設定の✕でも、保存していない変更があれば確かめる
await page.click("#open-settings");
await page.click("#set-tab-ai");
await page.fill("#set-system", "敬語で答える");
await page.click("#settings-dialog [data-close]");
await page.getByText("変更を保存せずに閉じますか").waitFor();
await page.click("#prompt-cancel");
assert.ok(await page.locator("#settings-dialog").isVisible());
await page.click("#settings-dialog [data-close]");
await page.click("#prompt-dialog button.primary");
await page.locator("#settings-dialog").waitFor({ state: "hidden" });

// 覚えたことを直している間のEscは、書き換えだけをやめる
await page.evaluate(() => window.api.addMemory({ text: "左利き" }));
await page.click("#open-memory");
await page.locator("#memory-list").getByText("直す").first().click();
await page.fill("#memory-list input", "右利き");
await page.press("#memory-list input", "Escape");
await page.locator("#memory-list input").waitFor({ state: "detached" });
assert.ok(await page.locator("#memory-dialog").isVisible());
assert.match(await page.locator("#memory-list").innerText(), /左利き/);
await page.click("#memory-dialog [data-close]");

// 書いている途中のプロジェクトの指示は、アプリを閉じても残る。プロジェクトを消しても、見ている会話は変わらない
await page.evaluate(() => window.api.createProject({ id: "p1", name: "仕事" }));
const bounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
const resize = (place) => app.evaluate(({ BrowserWindow }, next) => BrowserWindow.getAllWindows()[0].setBounds(next), place);
await app.close();
await launch();
await page.locator("#project-list .open", { hasText: "仕事" }).click();
await page.locator("#project-instructions").pressSequentially("短く答える");
await resize({ x: 40, y: 30, width: 900, height: 640 });
await page.waitForTimeout(100);
await app.close();
assert.equal(JSON.parse(await fs.readFile(path.join(dir, "projects/p1.json"), "utf8")).instructions, "短く答える");

// 閉じたときの大きさと位置で開く。画面の外や、壊れた記録では、見える大きさに直す
await launch();
assert.deepEqual(await bounds(), { x: 40, y: 30, width: 900, height: 640 });
await open("今日の会話");
await page.locator("#project-list .chat-item .more").click();
await page.locator("#item-menu").getByText("削除").click();
await page.click("#prompt-dialog button.primary");
await page.locator("#project-list .open").waitFor({ state: "detached" });
assert.equal(await page.locator("#chat-list .active .open").innerText(), "今日の会話");
await app.close();
const windowFile = path.join(dir, "window.json");
await fs.writeFile(windowFile, JSON.stringify({ x: 9000, y: -9000, width: 99999, height: 10 }));
await launch();
const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
assert.deepEqual(await bounds(), { x: area.x, y: area.y, width: area.width, height: 500 });
await app.close();
await fs.writeFile(windowFile, "{");
await launch();
assert.deepEqual([(await bounds()).width, (await bounds()).height], [1200, 800]);

assert.deepEqual(errors, []);
await app.close();
await fs.rm(dir, { recursive: true });
console.log("OK");
