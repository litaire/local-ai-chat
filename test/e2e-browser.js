// ブラウザ操作の画面テスト。サイトとモデルは模擬で、モデルの代わりに決めた順でツールを呼び出す。使い方: xvfb-run -a -s "-screen 0 1400x900x24" node test/e2e-browser.js
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { _electron as electron } from "playwright-core";
import { LIBRARY, SHOP, answer } from "./browser-sites.js";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
await fs.mkdir(path.join(dataDir, "models"));
await fs.mkdir(path.join(dataDir, "downloads"));
for (const name of ["gemma-4-12b-it-qat-UD-Q4_K_XL.gguf", "Mistral-Nemo-12B-ArliAI-RPMax-v1.2-Q4_K_M.gguf", "unused.gguf"]) await fs.writeFile(path.join(dataDir, "models", name), "");
// SHOTS_DIR を指定すると、画面全体を2倍の細かさで撮る（xvfbの画面は 2800x1800x24 にする）
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir };
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox", ...(process.env.SHOTS_DIR ? ["--force-device-scale-factor=2"] : [])], env });
const page = await app.firstWindow();
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

// 模擬のサイトとモデル。モデルは、globalThis.steps に入れたツールを順に呼び出し、最後に「終わりました」と答える
await app.evaluate(({ app: electronApp, session, utilityProcess }, { downloads }) => {
  electronApp.setPath("downloads", downloads);
  globalThis.requests = [];
  session.fromPartition("persist:browser").protocol.handle("https", async (request) => {
    globalThis.requests.push({ method: request.method, url: request.url, body: await request.text() });
    const { status, headers, body } = await globalThis.answerFor(request.url);
    return new Response(body, { status, headers });
  });
  globalThis.waiting = new Map();
  globalThis.answerFor = (url) => new Promise((resolve) => {
    const id = Math.random();
    globalThis.waiting.set(id, resolve);
    (globalThis.queue ??= []).push({ id, url });
  });
  const fork = utilityProcess.fork.bind(utilityProcess);
  utilityProcess.fork = (file, ...rest) => {
    if (!String(file).endsWith("worker.js") || String(file).endsWith("document-worker.js")) return fork(file, ...rest);
    const listeners = { message: [], exit: [] };
    const send = (message) => listeners.message.forEach((f) => f(message));
    const results = new Map();
    let stopped = false;
    return {
      on: (name, f) => listeners[name]?.push(f), once: (name, f) => listeners[name]?.push(f), kill: () => listeners.exit.forEach((f) => f()),
      postMessage: async ({ callId, method, params }) => {
        let value;
        if (method === "hardware") value = { gpu: null, gpuNames: [], vramBytes: 0, vramFreeBytes: 0, sharedBytes: 0, ramBytes: 16e9, cpu: "test", loaded: null };
        if (method === "toolResult") results.get(params.toolId)?.(params.result);
        if (method === "stop") stopped = true;
        if (method === "generate") {
          stopped = false;
          globalThis.lastRequest = params;
          globalThis.results = [];
          for (const { name, params: args } of globalThis.steps) {
            if (stopped) break;
            const toolId = Math.random();
            const wait = new Promise((resolve) => { results.set(toolId, resolve); });
            // 番号の代わりに名前（find）を書いておき、最後に読んだページから番号を探す
            const last = globalThis.results.findLast((r) => r.text)?.text ?? "";
            const { find, ...others } = args;
            const number = find && Number(last.match(new RegExp(`\\[(\\d+)[^\\]]*\\]${find}`))?.[1]);
            send({ type: "tool-call", id: params.id, toolId, name, params: { ...others, ...(find && { number }) }, readLimit: 4000 });
            globalThis.results.push(await wait);
          }
          if (!stopped) send({ type: "chunk", id: params.id, kind: "text", text: "終わりました" });
          await new Promise((resolve) => { setTimeout(resolve, 50); }); // 本物と同じように、書き終えてから少し後に終える
          value = { stopReason: stopped ? "abort" : "eogToken", tokensPerSecond: null };
        }
        send({ type: "result", callId, value });
      },
    };
  };
}, { downloads: path.join(dataDir, "downloads") });
let serving = true;
const server = (async () => {
  while (serving) {
    const asked = await app.evaluate(() => (globalThis.queue ?? []).splice(0)).catch(() => []);
    for (const { id, url } of asked) await app.evaluate((_, { id: key, reply }) => { globalThis.waiting.get(key)(reply); }, { id, reply: answer(url) }).catch(() => {});
    await new Promise((resolve) => { setTimeout(resolve, 40); });
  }
})();

const run = promisify(execFile);
const shot = async (name) => {
  if (!process.env.SHOTS_DIR) return;
  await page.waitForTimeout(400);
  await run("import", ["-window", "root", path.join(process.env.SHOTS_DIR, `${name}.png`)]);
};
const steps = (list) => app.evaluate((_, value) => { globalThis.steps = value; }, list.map(([name, params = {}]) => ({ name: `browser_${name}`, params })));
const ask = async (text, list) => {
  await steps(list);
  await page.fill("#input", text);
  await page.press("#input", "Enter");
  await page.waitForFunction(() => document.getElementById("send").textContent === "停止");
};
const done = () => page.waitForFunction(() => document.getElementById("send").textContent === "送信", null, { timeout: 60000 });
const results = () => app.evaluate(() => globalThis.results);
const requests = (method) => app.evaluate((_, m) => globalThis.requests.filter((r) => r.method === m), method);
/** 確認画面が出るのを待ち、文章を確かめて答える。 */
const confirm = async (pattern, allow = true, name = null) => {
  await page.waitForTimeout(100);
  await page.waitForSelector("#confirm-dialog[open]", { timeout: 12000 }).catch(async (error) => {
    console.log(await page.locator("#messages").innerText(), JSON.stringify(await results()).slice(0, 1500));
    throw error;
  });
  const text = await page.locator("#confirm-dialog").innerText();
  assert.match(text, pattern);
  if (name) await shot(name);
  if (/ダウンロード/.test(text)) await page.waitForTimeout(1500); // 迷っている間に、確認画面が閉じない
  await page.click(allow ? "#confirm-allow" : "#confirm-deny");
  await page.waitForFunction((before) => !document.getElementById("confirm-dialog").open || document.getElementById("confirm-dialog").innerText !== before, text);
};

await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1400, height: 900 }));
await page.waitForFunction(() => document.getElementById("model-select").value); // 起動の途中では、選んだモデルが上書きされる
await page.evaluate(() => window.api.deleteModel("unused.gguf")); // 起動時に動き始めた本物の推論プロセスを終わらせる
await page.evaluate(() => window.api.saveSettings({ modelFile: "gemma-4-12b-it-qat-UD-Q4_K_XL.gguf" }));
await page.reload();
await page.waitForFunction(() => document.getElementById("model-select").value);

// 初めは使わない設定で、説明に同意するとオンになる。別のチャットには引き継がない
assert.equal(await page.isChecked("#browser"), false);
await page.click("#plus");
await page.click("#browser");
await page.click("#prompt-cancel");
await page.waitForFunction(() => !document.getElementById("browser").checked);
await page.click("#plus");
await page.click("#browser");
await shot("explain");
await page.click("#prompt-dialog button.primary");
await page.waitForSelector("#browser-panel", { state: "visible" });

// 初めてのサイトの確認、リンク、検索の送信
await ask("みなと市立図書館のサイトで「海」の本を探して", [["open", { url: LIBRARY }], ["type", { find: "蔵書を探す", text: "海", enter: true }], ["click", { find: "利用案内" }], ["read", { part: 2 }], ["back"]]);
await confirm(/minato-library\.jp/, true, "site");
await confirm(/蔵書を探す[\s\S]*海/, true, "send");
await done();
let got = await results();
assert.match(got[0].text, /年末年始の休館/);
assert.match(got[1].text, /海の生きもの図鑑/);
assert.match(got[2].text, /9:30〜20:00/);
assert.match(got[3].part, /^2 \/ [2-9]/);
assert.equal(got[4].title, "蔵書検索");
await shot("done");
assert.match(await page.locator(".msg.assistant .tools").last().innerText(), /入力: 蔵書を探すに「海」（Enterで送信）[\s\S]*押す: 利用案内/);

// ページの文章は、会話の記録に残さない
const { sites } = JSON.parse(await fs.readFile(path.join(dataDir, "browser.json"), "utf8"))[(await page.evaluate(() => window.api.listChats()))[0].id];
assert.deepEqual(sites, ["minato-library.jp"]);
const saved = await page.evaluate(async () => window.api.getChat((await window.api.listChats())[0].id));
assert.ok(!JSON.stringify(saved).includes("9:30〜20:00"));

// 別のサイトへのリンクは、移る前に確認する。断れば移らない
await ask("提携書店を見て", [["open", { url: LIBRARY }], ["click", { find: "提携書店" }]]);
await confirm(/umineko-books/, false);
await done();
assert.match((await results())[1].error, /許可しなかった/);
assert.ok(!(await requests("GET")).some((r) => r.url.startsWith(SHOP)));

// 送信は確認する。断れば送らず、許可すれば送る
const form = [["open", { url: `${LIBRARY}/` }], ["click", { find: "お問い合わせ" }], ["type", { find: "お名前", text: "みなと太郎" }], ["type", { find: "種類", text: "本の予約" }], ["type", { find: "内容", text: "「深海の光」を予約したいです。" }], ["click", { find: "送信する" }]];
await ask("予約の問い合わせを送って", form);
await confirm(/みなと太郎[\s\S]*本の予約[\s\S]*深海の光/, false, "post");
await done();
assert.equal((await requests("POST")).length, 0);
await ask("もう一度", form);
await confirm(/みなと太郎/);
await done();
const [post] = await requests("POST");
assert.match(decodeURIComponent(post.body), /name=みなと太郎/);
assert.equal((await results()).at(-1).title, "受け付けました");

// パスワードは本人が入力する。代わっている間は、自分でページを操作できる
await ask("マイページを見て", [["open", { url: `${LIBRARY}/` }], ["click", { find: "ログイン" }], ["type", { find: "パスワード", text: "himitsu" }]]);
await page.waitForSelector("#browser-panel[data-control=user]");
assert.match(await page.locator("#browser-status").innerText(), /ご自身で入力/);
await shot("handoff");
await app.evaluate(async ({ webContents }, url) => {
  const target = webContents.getAllWebContents().find((c) => c.getURL().startsWith(url));
  await target.executeJavaScript(`document.querySelector("[name=pw]").value = "real"; document.querySelector("form").submit()`, true);
}, LIBRARY);
await page.waitForFunction(() => document.getElementById("browser-address").value.endsWith("/mypage"));
await page.click("#browser-resume");
await done();
got = await results();
assert.match(got[2].text, /借りている本: 2冊/);

// 購入の確定は本人に代わる。alertが出るページでも止まらない。確認していない送信は、始まっても止めて聞く
await ask("書店で図鑑を買って", [["open", { url: SHOP }], ["click", { find: "カートに入れる" }], ["click", { find: "次へ" }], ["read"], ["click", { find: "購入を確定する" }]]);
await confirm(/umineko-books/);
await confirm(/カートに入れる/);
await confirm(/ページが送信を始めました/, false);
await page.waitForSelector("#browser-panel[data-control=user]");
assert.match(await page.locator("#browser-status").innerText(), /購入や支払い/);
await page.click("#browser-stop");
await done();
assert.equal((await requests("POST")).filter((r) => r.url.startsWith(SHOP)).length, 0);
assert.match((await results())[1].text, /カート: 1冊/);
assert.equal(await page.locator("#browser-control").isVisible(), false);

// ダウンロードは確認し、断れば残さない
for (const allow of [false, true]) {
  await ask("カタログをダウンロードして", [["open", { url: SHOP }], ["click", { find: "カタログ" }]]);
  await confirm(/catalog\.pdf/, allow, allow ? null : "download");
  await done();
  assert.match((await results())[1].note, allow ? /ダウンロードを始めました/ : /許可しなかった/);
  await page.waitForTimeout(500);
  assert.deepEqual(await fs.readdir(path.join(dataDir, "downloads")), allow ? ["catalog.pdf"] : []);
}

// 新しい窓で開くリンクはタブになる
await ask("おはなし会を新しい窓で", [["open", { url: LIBRARY }], ["click", { find: "おはなし会を新しい窓" }], ["tab", { number: 1 }]]);
await done();
got = await results();
assert.equal(got[1].title, "冬のおはなし会");
assert.match(got[1].tabs, /1: みなと市立図書館 \/ 2: 冬のおはなし会（表示中）/);
assert.equal(got[2].title, "みなと市立図書館");

// ダイアログを開く間は、ページを絵に置き換える
const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.some((v) => v.getVisible()));
assert.equal(await visible(), true);
await page.click("#open-settings");
await page.waitForSelector("#browser-picture:not([hidden])");
assert.equal(await visible(), false);
await shot("covered");
await page.click("#settings-dialog [data-close]");
await page.waitForSelector("#browser-picture", { state: "hidden" });
assert.equal(await visible(), true);

// ページの中の検索。ページを押した後の Ctrl+F と、アドレス欄での Ctrl+F はページを、チャットの側では会話を探す
const pageKey = (keyCode, modifiers = []) => app.evaluate(({ webContents }, event) => {
  const target = webContents.getAllWebContents().find((c) => c.getURL().startsWith(event.url));
  target.focus();
  for (const type of ["keyDown", "keyUp"]) target.sendInputEvent({ type, keyCode: event.keyCode, modifiers: event.modifiers });
}, { url: LIBRARY, keyCode, modifiers });
const found = (pattern) => page.waitForFunction((source) => new RegExp(source).test(document.querySelector("#browser-find output").textContent), pattern);
await page.fill("#browser-address", LIBRARY);
await page.press("#browser-address", "Enter");
await page.waitForFunction((url) => document.getElementById("browser-address").value.startsWith(url), LIBRARY);
await page.waitForTimeout(500);
await pageKey("F", ["control"]);
await page.waitForSelector("#browser-find:not([hidden])");
assert.ok(await page.evaluate(() => document.activeElement.closest("#browser-find") !== null));
assert.ok(await page.evaluate(() => document.getElementById("find").hidden));
await page.fill("#browser-find input", "図書");
await found("^1 / [2-9]");
await page.press("#browser-find input", "Enter");
await found("^2 / ");
await shot("find-page");
await page.press("#browser-find input", "Shift+Enter");
await found("^1 / ");
await page.fill("#browser-find input", "どこにもない言葉");
await found("^0件$");
await pageKey("Escape");
await page.waitForSelector("#browser-find", { state: "hidden" });
await page.focus("#browser-address");
await page.keyboard.press("Control+f");
await page.waitForSelector("#browser-find:not([hidden])");
await page.keyboard.press("Escape");
await page.waitForSelector("#browser-find", { state: "hidden" });
await page.focus("#input");
await page.keyboard.press("Control+f");
await page.waitForSelector("#find:not([hidden])");
await page.keyboard.press("Escape");
// ほかのページへ移ると、検索は終わる
await pageKey("F", ["control"]);
await page.waitForSelector("#browser-find:not([hidden])");
await page.fill("#browser-address", SHOP);
await page.press("#browser-address", "Enter");
await page.waitForSelector("#browser-find", { state: "hidden" });

// 「画像」や、オンにしていないチャットでは出さない。対応していないモデルでは、ツールを渡さずに案内する
await page.click("#screen-image");
await page.waitForFunction(() => !document.body.classList.contains("browsing"));
assert.equal(await visible(), false);
await page.click("#screen-chat");
await page.waitForFunction(() => document.body.classList.contains("browsing"));
await page.click("#browser-hide");
assert.equal(await visible(), false);
await page.click("#browser-show");
await page.selectOption("#model-select", { label: "Mistral Nemo 12B RPMax v1.2" });
await page.waitForSelector("#browser-advice:not([hidden])");
await ask("こんにちは", []);
await done();
assert.equal(await app.evaluate(() => globalThis.lastRequest.browser), false);
await page.click("#browser-advice button");
await page.waitForSelector("#browser-advice", { state: "hidden" });
await page.click("#new-chat");
await page.waitForFunction(() => !document.body.classList.contains("browsing"));
assert.equal(await page.isChecked("#browser"), false);

// ログイン情報と閲覧の記録を消せる
await page.click("#open-settings");
await page.click("#set-tab-web");
await page.click("#clear-browser");
await page.waitForFunction(() => document.getElementById("clear-browser-result").textContent === "消しました");
assert.deepEqual(errors, []);
serving = false;
await server;
await app.close();
await fs.rm(dataDir, { recursive: true });
console.log("OK");
