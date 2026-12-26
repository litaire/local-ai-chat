// まとめと引き継ぎの画面テスト。sd-cli は模擬。使い方: xvfb-run -a node test/e2e-carry.js 見本.png 会話用のモデル.gguf
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { IMAGE_MODELS } from "../src/main/image-models.js";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ローカルAI-"));
const sdDir = path.join(dataDir, "sd");
await fs.mkdir(sdDir);
await fs.mkdir(path.join(dataDir, "models"));
await fs.mkdir(path.join(dataDir, "image-models"));
await fs.symlink(path.resolve(process.argv[3]), path.join(dataDir, "models", "model.gguf"));
await fs.writeFile(path.join(sdDir, "sd-cli"), `#!/bin/sh
echo "$@" >> "${dataDir}/calls.txt"
while [ "$1" != "-o" ]; do shift; done
cp "${path.resolve(process.argv[2])}" "$2"
`, { mode: 0o755 });
for (const { name, size } of IMAGE_MODELS.find((m) => m.id === "z-image").files) {
  await fs.writeFile(path.join(dataDir, "image-models", name), "");
  await fs.truncate(path.join(dataDir, "image-models", name), size);
}
const env = { ...process.env, LOCALCHAT_DATA_DIR: dataDir, LOCALCHAT_SD_DIR: sdDir };
env.LOCALCHAT_NO_TITLES = "1"; // 題は最初の文のままにする（e2e-titles.js で試す）
delete env.NODE_OPTIONS;
const app = await electron.launch({ args: [".", "--no-sandbox"], env });
const page = await app.firstWindow();
page.setDefaultTimeout(90000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name) => process.env.SHOTS_DIR && page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
const idle = () => page.waitForFunction(() => document.getElementById("send").textContent === "送信");
const send = async (text) => {
  await page.fill("#input", text);
  await page.press("#input", "Enter");
  await idle();
};
/** 小さいモデルは答えを終えられないことがあるため、文章の返事は書き始めたら止める。 */
const say = async (text) => {
  await page.fill("#input", text);
  await page.press("#input", "Enter");
  await stopReply();
};
const stopReply = async () => {
  await page.waitForFunction(() => document.getElementById("send").textContent === "送信" || document.querySelector(".msg.assistant:last-of-type .body")?.textContent.length > 8);
  if (await page.locator("#send").textContent() === "停止") await page.click("#send");
  await idle();
};
const calls = () => fs.readFile(path.join(dataDir, "calls.txt"), "utf8").then((text) => text.trim().split("\n").length, () => 0);
const saved = (title) => page.evaluate(async (text) => window.api.getChat((await window.api.listChats()).find((c) => c.title.includes(text)).id), title);
const open = (title) => page.locator("#chat-list .open", { hasText: title }).first().click();
const user = (content, more) => ({ role: "user", content, createdAt: 1, ...more });

// 画像の条件をまとめる。画像は作らない
await page.waitForFunction(async () => (await window.api.getState()).settings.modelFile === "model.gguf");
await page.click("#screen-image");
assert.equal(await page.locator("#merge-prompt, #carry-back, #carry-chat").filter({ visible: true }).count(), 0);
await send("夕焼けの海辺を歩く柴犬");
await send("水彩画風にして"); // 新しく作った画像の条件も、まとめるときは合わせる
assert.equal(await calls(), 2);
await send("画像の生成をしないで、一度今までの条件のプロンプトをまとめて");
assert.equal(await calls(), 2);
const area = page.locator(".merged textarea");
assert.ok(await area.inputValue());
assert.deepEqual(await page.locator(".merged li").allTextContents(), ["夕焼けの海辺を歩く柴犬", "水彩画風にして"]);
await area.fill("夕焼けの海辺を歩く柴犬、水彩画風");
await shot("merged");
await page.locator(".merged").getByText("この内容で作る").click();
await page.waitForFunction(() => document.querySelectorAll(".msg img.image").length === 3);
await idle();
const image = (await saved("夕焼け")).messages.at(-1).image;
assert.equal(image.prompt, "夕焼けの海辺を歩く柴犬、水彩画風");
assert.deepEqual([image.requests.length, image.whole, image.base], [3, 2, undefined]);
// ボタンでも、書き直した指示から先だけをまとめる
await page.click("#merge-prompt");
await idle();
assert.deepEqual(await page.locator(".merged").last().locator("li").allTextContents(), ["夕焼けの海辺を歩く柴犬、水彩画風"]);
// 質問には文章で答え、その文で画像を作ることもできる
await say("画像を作らないで、似合う小物を考えて");
assert.equal(await calls(), 3);
await page.locator(".msg").last().getByText("この文で画像を作る").waitFor();
await shot("image-answer");

// 言葉だけではわからない依頼は、モデルが確かめてから、作るか答えるかに進む。確かめている間の表示は残らない
const count = (await saved("夕焼け")).messages.length;
await page.fill("#input", "髪を後ろでまとめて");
await page.press("#input", "Enter");
await page.getByText("頼まれた内容を確かめています…").waitFor();
await idle().catch(() => page.click("#send"));
await idle();
const after = await saved("夕焼け");
assert.equal(after.messages.length, count + 2);
assert.equal(after.messages.some((m) => m.stage), false);

// 「画像」から「チャット」へ
await page.click("#carry-back");
await page.waitForFunction(() => document.getElementById("carry-text").value && !document.getElementById("carry-text").hidden);
await shot("carry-back");
await page.fill("#carry-text", "条件: 柴犬、水彩画風");
await page.click("#carry-start");
await page.locator(".summary-note[open]").waitFor();
assert.equal(await page.locator("#screen-chat").getAttribute("aria-selected"), "true");
await shot("carried-chat");
await page.locator(".summary-note").getByText("直す").click();
await page.locator(".summary-note textarea").fill("条件: 柴犬を2匹、水彩画風");
await page.locator(".summary-note").getByText("保存").click();
await page.waitForFunction(async () => (await window.api.getChat((await window.api.listChats())[0].id)).summary.text.includes("2匹"));
await say("条件は？");
assert.match(await page.locator(".summary-note").textContent(), /2匹/);

// 「チャット」から「画像」と、新しいチャットへ
await page.click("#carry-image");
await page.waitForFunction(() => !document.getElementById("carry-progress").checkVisibility());
if (await page.locator("#carry-start").isVisible()) {
  await page.fill("#carry-text", "柴犬が2匹");
  await page.click("#carry-start");
  assert.equal(await page.inputValue("#input"), "柴犬が2匹");
  await page.press("#input", "Enter");
  await page.waitForFunction(() => document.querySelectorAll(".msg img.image").length === 1);
  await idle();
  const { requests, whole } = (await saved("柴犬が2匹")).messages.at(-1).image;
  assert.deepEqual([requests, whole], [["条件は？", "柴犬が2匹"], 1]);
} else {
  console.log("引き継ぐ内容をまとめられなかった:", await page.locator("#carry-status").textContent());
  await page.locator("#carry-dialog [data-close]").first().click();
}

// 長い会話は、古い部分を要約して続ける。元の発言は残る
const filler = "駅から歩いて行ける場所を中心に、混む時間を外して回ります。".repeat(200); // 要約するときは、長い返事を短くして読ませる
await page.evaluate((messages) => window.api.saveChat({ id: "long-1", kind: "chat", title: "長い会話", createdAt: 1, updatedAt: Date.now(), messages }),
  Array.from({ length: 6 }, (_, i) => [user(`質問${i + 1}。予算は${i + 1}万円`), { role: "assistant", content: filler, createdAt: 1, ...(i === 0 && { usedFiles: true }) }]).flat());
await page.reload();
await open("長い会話");
await page.fill("#input", "予算は？");
await page.press("#input", "Enter");
await page.getByText("長くなった会話を要約しています…").waitFor();
await page.getByText("回答を生成中").waitFor({ timeout: 180000 });
await page.click("#send"); // 要約した後の回答は、時間がかかるので待たない
await idle();
const long = await saved("長い会話");
assert.equal(long.messages.length, 14);
assert.ok(long.summary?.text && long.summary.upTo > 0 && long.messages[long.summary.upTo].role === "user");
await page.locator(".summary-note").scrollIntoViewIfNeeded();
await page.locator(".summary-note summary").click();
await shot("summarized");
// 要約した発言まで戻って送り直すと、その要約は使わない
await page.locator(".msg.user").first().getByText("編集").click();
await page.getByText("送信し直す").click();
await stopReply();
assert.equal((await saved("長い会話")).summary, undefined);
// 引き継いだチャットでも、ファイルを扱った会話だったことが残る
await page.evaluate(async () => {
  const chat = await window.api.getChat("long-1");
  chat.messages = [{ role: "user", content: "旅行の予算は3万円" }, { role: "assistant", content: "わかりました", usedFiles: true }];
  await window.api.saveChat(chat);
});
await page.reload();
await open("長い会話");
await page.click("#carry-chat");
await page.waitForFunction(() => !document.getElementById("carry-text").hidden);
await shot("carry-chat");
await page.click("#carry-start");
await page.locator(".summary-note[open]").waitFor();
const next = await saved("続き: 長い会話");
assert.deepEqual([next.summary.usedFiles, next.summary.from, next.messages.length], [true, "長い会話", 0]);
// 途中で閉じると止まり、すぐ次を頼める
await say("こんにちは");
await page.click("#carry-chat");
await page.locator("#carry-dialog [data-close]").first().click();
await page.waitForTimeout(1500);
await say("ありがとう");
assert.equal(await page.locator(".msg.assistant .error").count(), 0);

// 0.14.0までのチャットに残る、記録を書き写した返事は出さず、まとめを頼むと条件をまとめる
await page.evaluate(() => window.api.saveChat({ id: "old-1", kind: "chat", title: "以前の会話", createdAt: 1, updatedAt: Date.now(), messages: [
  { role: "user", content: "海辺の柴犬の絵を描いて" }, { role: "assistant", content: "", imageSize: "square", image: { file: "00000000-0000-0000-0000-000000000000.png", width: 1, height: 1, ms: 1, prompt: "海辺の柴犬", requests: ["海辺の柴犬の絵を描いて"] } },
  { role: "user", content: "まとめて" }, { role: "assistant", content: "（画像を作成しました。指示: 前の画像の説明のうち、変えないものは残す）", model: "m" },
] }));
await page.reload();
await open("以前の会話");
assert.doesNotMatch(await page.locator("#messages").innerText(), /画像を作成しました/);
await send("最初の段階からプロンプトをまとめて");
assert.deepEqual(await page.locator(".merged li").allTextContents(), ["海辺の柴犬の絵を描いて"]);
await shot("old-merged");
assert.deepEqual(errors, []);
await app.close();
console.log("OK");
