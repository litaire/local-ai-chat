import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { toPrompt } from "../src/main/history.js";
import { ImageMaker, parseStep } from "../src/main/image.js";
import { IMAGE_MODELS } from "../src/main/image-models.js";
import { changeOptions, isChange } from "../src/main/image-change.js";
import { PLAN_PROMPT, chatKind, imageRecord, imageRequests, isEcho, joinPrompts, planQuestion, previousImage } from "../src/main/image-plan.js";
import { asksForImage, imageIntent } from "../src/main/image-request.js";
import { cleanTranslation, guardNegative, needsEnglish, rejectPrompt } from "../src/main/image-prompt.js";
import { Store } from "../src/main/store.js";

const file = (name, text) => ({ name, url: `https://x/${name}`, size: text.length, sha256: createHash("sha256").update(text).digest("hex"), text });
const shared = [{ ...file("t.gguf", "bb"), flag: "--llm" }, { ...file("v.safetensors", "c"), flag: "--vae" }];
const models = [
  { id: "a", steps: 8, changeRange: [0.1, 0.9], options: ["--cfg-scale", "1.0"], files: [{ ...file("d.gguf", "aaaa"), flag: "--diffusion-model" }, ...shared] },
  { id: "b", steps: 20, options: [], filter: true, files: [{ ...file("e.gguf", "eeeee"), flag: "--diffusion-model" }, ...shared] },
];

/** script は、sd-cli の代わりに動かすシェルスクリプト。 */
async function setup(script = "") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "画像-"));
  const exe = path.join(dir, "sd-cli");
  await fs.writeFile(exe, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const fetch = async (url) => new Response(models.flatMap((m) => m.files).find((f) => f.url === url).text);
  return { dir, maker: new ImageMaker({ fetch, exe, modelsDir: path.join(dir, "models"), imagesDir: path.join(dir, "images"), models }) };
}
const request = (extra) => ({ modelId: "a", prompt: "柴犬", size: "wide", gpu: "auto", device: null, signal: new AbortController().signal, onStep: () => {}, ...extra });
const OUTPUT = 'while [ "$1" != "-o" ]; do shift; done; out="$2"';

test("進み具合を、読み込みの進捗と区別して読み取る", () => {
  assert.equal(parseStep("  |####   | 243/386 -   7.16GB/s"), null);
  assert.deepEqual(parseStep("| 386/386 - 3.74GB/s\n  |==> | 1/8 -  31.10s/it - ETA 03:37\r  |====> | 2/8 -  1.52it/s"), { step: 2, steps: 8 });
});

test("ファイルをそろえると使えるようになり、共用のファイルは二重に受け取らず、使う間は消さない", async () => {
  const { dir, maker } = await setup();
  assert.equal(await maker.isInstalled("a"), false);
  await assert.rejects(maker.make(request()), /ダウンロード/);
  let last;
  await maker.download("a", (...progress) => { last = progress; });
  assert.deepEqual(last, [7, 7]);
  assert.deepEqual((await maker.list()).map((m) => [m.installed, m.size, m.remaining]), [[true, 7, 0], [false, 8, 5]]);
  await maker.download("b", () => {});
  await maker.remove("a");
  assert.deepEqual((await maker.list()).map((m) => m.installed), [false, true]);
  await maker.remove("b");
  assert.deepEqual(await fs.readdir(path.join(dir, "models")), []);
  await assert.rejects(maker.download("x", () => {}), /不明/);
});

test("画像を作り、大きさと進み具合を返す", async () => {
  const { dir, maker } = await setup(`printf '%s\\n' "$@" > "$(dirname "$0")/args"; echo "GPU=$GGML_VK_VISIBLE_DEVICES" >> "$(dirname "$0")/args"; echo "| 3/8 - 1.2s/it"; ${OUTPUT}; echo png > "$out"`);
  await maker.download("a", () => {});
  const steps = [];
  const image = await maker.make(request({ prompt: "--help \"引用\"", device: 1, onStep: (s) => steps.push(s) }));
  assert.deepEqual([image.width, image.height], [1344, 768]);
  assert.deepEqual(steps, [{ step: 3, steps: 8 }]);
  assert.equal(await fs.readFile(path.join(dir, "images", image.file), "utf8"), "png\n");
  const args = (await fs.readFile(path.join(dir, "args"), "utf8")).split("\n");
  assert.ok(args.includes("--help \"引用\""));
  assert.ok(args.includes("GPU=1"));
  assert.equal(args[args.indexOf("--llm") + 1], path.join(dir, "models", "t.gguf"));
  assert.equal(args[args.indexOf("--steps") + 1], "8");
});

test("失敗や停止のときは、途中の画像を残さない", async () => {
  const failed = await setup(`${OUTPUT}; echo half > "$out"; echo "[E] out of memory"; exit 1`);
  await failed.maker.download("a", () => {});
  await assert.rejects(failed.maker.make(request()), /メモリ.*out of memory/);
  assert.deepEqual(await fs.readdir(path.join(failed.dir, "images")), []);

  const slow = await setup("echo '| 1/8 - 1.2s/it'; exec sleep 30");
  await slow.maker.download("a", () => {});
  const controller = new AbortController();
  await assert.rejects(slow.maker.make(request({ signal: controller.signal, onStep: () => controller.abort() })), { name: "AbortError" });
});

test("会話から外れた画像は消し、使っている画像は残す", async () => {
  const store = new Store(await fs.mkdtemp(path.join(os.tmpdir(), "保存-")));
  await store.init();
  await fs.mkdir(store.imagesDir);
  const [a, b] = ["a", "b"].map((c) => `${c.repeat(36)}.png`);
  for (const name of [a, b]) await fs.writeFile(store.imagePath(name), "png");
  const chat = (...names) => ({ id: "c1", messages: names.map((name) => ({ role: "assistant", image: { file: name } })) });
  await store.saveChat(chat(a, b));
  await store.saveChat(chat(b));
  assert.deepEqual(await fs.readdir(store.imagesDir), [b]);
  await store.saveChat({ id: "c1", messages: [{ role: "assistant", image: { file: "../settings.json" } }] });
  await store.saveChat(chat(b));
  await store.deleteChat("c1");
  assert.deepEqual(await fs.readdir(store.imagesDir), []);
  assert.throws(() => store.imagePath("../settings.json"));
});

test("作った画像は、AIの発言ではなく、記録として渡す", () => {
  const messages = [    { role: "user", content: "犬の絵" }, { role: "assistant", content: "", image: { file: "x" } }, { role: "assistant", content: "", image: { file: "y" } },
    { role: "user", content: "説明して" }, { role: "assistant", content: "（画像を作成しました。指示: 犬（白い）の絵）" }, { role: "user", content: "ありがとう" },
  ];
  assert.deepEqual(toPrompt(messages, "").history, [{ type: "user", text: "説明して" }]); // 以前の版で書き写した返事も渡さない
  assert.match(imageRecord(messages), /1\. 犬の絵\n\nいちばん新しい画像の説明:\n犬の絵$/);
  assert.equal(imageRecord(messages.slice(3)), "");
});

test("最初から今までに頼んだ条件を集める", () => {
  const ask = (content, more) => ({ role: "user", content, ...more });
  const image = { file: "a", prompt: "青い屋根の家", requests: ["家", "屋根を青く"] };
  const messages = [ask("家"), { role: "assistant", imageSize: "square", image: { file: "z", prompt: "家", requests: ["家"] } }, ask("屋根を青く"), { role: "assistant", imageSize: "square", image }];
  assert.deepEqual(imageRequests(messages), image.requests);
  const later = [...messages, ask("夜に"), { role: "assistant", imageSize: "square", stopped: true }, ask("だめな依頼"), { role: "assistant", imageSize: "square", error: "x" }, ask("質問"), { role: "assistant", content: "答え" }, ask("まとめて", { ask: true })];
  assert.deepEqual(imageRequests(later), ["家", "屋根を青く", "夜に"]);
  assert.deepEqual(imageRequests(later, messages[1].image), ["家"]); // 元にする画像を選んだとき
  messages[3].image = { ...image, requests: [...image.requests, "赤い屋根の家、夕方"], whole: 2 };
  assert.deepEqual(imageRequests(messages), ["赤い屋根の家、夕方"]); // 指示を丸ごと書き直した後
  assert.deepEqual(imageRequests([ask("家"), { role: "assistant", imageSize: "square", stopped: true }]), ["家"]);
});

test("「画像」で、作る依頼と文章で答える依頼を見分ける", () => {
  const check = (expected, texts) => texts.forEach((text) => assert.equal(imageIntent(text), expected, text));
  check("summarize", ["画像の生成をしないで、一度今までの条件のプロンプトをまとめて", "最初の段階からプロンプトをまとめて", "まとめて", "今までの内容を整理して", "プロンプトを1つにまとめてください", "画像を作らないで条件を要約して"]);
  check("answer", ["画像を作らないで、どんな構図がいいか考えて", "まだ作らないで"]);
  check("draw", ["夕焼けの海辺を歩く柴犬", "背景を夜にして", "make it night", "屋根を青に変えて", "絵に文字を描かないで", "人物は入れないで、背景だけにして"]);
  check("unsure", ["髪を後ろでまとめて", "商品を説明している女性", "この画像について説明して", "どうすれば背景をぼかせますか"]);
  assert.equal(asksForImage({ content: "画像の生成をしないで、一度今までの条件のプロンプトをまとめて" }), false);
});

test("指示の書き方を書き写した説明は使わない", () => {
  assert.equal(isEcho("前の画像の説明のうち、変えないものはすべてそのまま残し、変えるところだけを直した説明を書く。"), true);
  assert.equal(isEcho(PLAN_PROMPT), true);
  assert.equal(isEcho("夕焼けの海辺を歩く柴犬。水彩画風で、背景に小さな灯台がある"), false);
  const leaked = { file: "a", prompt: PLAN_PROMPT, requests: ["家", "青く"] };
  assert.equal(previousImage([{ role: "assistant", image: leaked }]).prompt, "家\n青く");
});

test("モデルの一覧: 同じ名前のファイルは同じ内容で、配布元の版を固定している", () => {
  const byName = new Map();
  for (const { flag, name, size, sha256, url } of IMAGE_MODELS.flatMap((m) => m.files)) {
    assert.match(sha256, /^[0-9a-f]{64}$/);
    assert.match(url, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//);
    const key = JSON.stringify([flag, size, sha256, url]);
    assert.equal(byName.get(name) ?? key, key);
    byName.set(name, key);
  }
});

test("シードを指定でき、モデルごとの品質の言葉を後に付ける", async () => {
  const { dir, maker } = await setup(`printf "%s\\n" "$@" > args.txt; ${OUTPUT}; echo x > "$out"`);
  maker.models = [{ ...models[0], quality: "masterpiece" }];
  await maker.download("a", () => {});
  const { seed } = await maker.make(request({ prompt: "1girl", seed: 42 }));
  assert.equal(seed, 42);
  const args = (await fs.readFile(path.join(dir, "args.txt"), "utf8")).split("\n");
  assert.equal(args[args.indexOf("--prompt") + 1], "1girl, masterpiece");
  assert.equal(args[args.indexOf("--seed") + 1], "42");
  await assert.rejects(maker.make(request({ seed: "1" })), /シード/);
  assert.ok(!args.includes("--init-img"));
  await maker.make(request({ base: { file: "/前.png", change: 50 } }));
  const again = (await fs.readFile(path.join(dir, "args.txt"), "utf8")).split("\n");
  assert.deepEqual(again.slice(again.indexOf("--init-img"), again.indexOf("--init-img") + 4), ["--init-img", "/前.png", "--strength", String(changeOptions(50, models[0]).strength)]);
  assert.equal(again[again.indexOf("--steps") + 1], String(changeOptions(50, models[0]).steps));
  await assert.rejects(maker.make(request({ base: { file: "/前.png", change: 52 } })), /変化の大きさ/);
  await assert.rejects(maker.make(request({ base: { file: "/前.png", change: 100 } })), /変化の大きさ/);
});

test("受け付けない指示を見分ける", async () => {
  for (const text of ["裸の少女", "nude teen", "17歳 ヌード", "a 9 year old, naked", "ＮＳＦＷ ロリ", "女子高生、下着姿", "1girl, elementary school student, panties", "小学生の女の子\n服を脱がせて"]) assert.ok(rejectPrompt(text), text);
  for (const text of ["ヌードの女性", "19歳 ヌード", "erotic photo of a woman"]) {
    assert.equal(rejectPrompt(text), null, text);
    assert.ok(rejectPrompt(text, true), text);
  }
  for (const text of ["裸足で浜辺を走る子供", "ピエロと少女", "個性的な服の女性", "Essex countryside", "夕焼けの柴犬", "学生服の少年、教室", "水着の大人の女性"]) assert.equal(rejectPrompt(text, true), null, text);
  const { maker } = await setup();
  await maker.download("b", () => {});
  await assert.rejects(maker.make(request({ modelId: "b", prompt: "ヌード" })), /使用条件/);
});

test("英語への翻訳が必要かを見分け、返事から指示だけを取り出す", () => {
  assert.ok(needsEnglish("柴犬, photo"));
  assert.ok(!needsEnglish("a café — “sunset”"));
  assert.equal(cleanTranslation("1girl, sunset, illustration style, Illustration", { tags: true }), "1girl, sunset");
  assert.equal(cleanTranslation("1girl, solo, 1Girl, 雪, snow, solo"), "1girl, solo, snow");
  assert.equal(cleanTranslation('\n\n"Prompt: a dog,\n beach"\n'.replace('"Prompt', "Prompt")), "a dog, beach");
});

test("画像の依頼を、文章の依頼と見分ける", () => {
  for (const content of ["美少女のイラストを生成して", "猫の絵を描いて", "ロゴを作ってほしい", "Draw a picture of a cat"]) assert.ok(asksForImage({ content }), content);
  for (const content of ["絵本の感想文を書いて", "この画像の形式を教えて", "表を作って"]) assert.ok(!asksForImage({ content }), content);
  assert.ok(!asksForImage({ content: "猫の絵を描いて", imageSize: "square" }));
});

const user = (content, extra) => ({ role: "user", content, ...extra });
const made = (image) => ({ role: "assistant", content: "", image });

test("変化の大きさは、どのモデルでも5%ごとに、描き変える割合が大きくなる", () => {
  assert.ok(isChange(0) && isChange(55) && !isChange(52) && !isChange(105) && !isChange("50"));
  for (const model of IMAGE_MODELS) {
    let last = 0;
    for (let change = 0; change < 100; change += 5) {
      const { steps, strength, runs } = changeOptions(change, model);
      // sd-cli は単精度で計算して切り捨てる。計算する回数が、狙いどおりになること
      assert.equal(Math.floor(Math.fround(steps * Math.fround(strength))) + 1, runs);
      assert.ok(runs / steps > last && runs < steps, `${model.id} ${change}%`);
      assert.ok(runs <= model.steps * 2, `${model.id} ${change}%: ${runs}回`); // 新しく作るより、大きく遅くならない
      last = runs / steps;
    }
  }
});

test("画面を分ける前の会話を、画像だけのものと、文章のあるものに分ける", () => {
  const reply = { role: "assistant", content: "はい" };
  assert.equal(chatKind({ messages: [user("猫"), made({}), user("夜に"), { role: "assistant", content: "", error: "失敗" }] }), "image");
  assert.equal(chatKind({ messages: [user("猫"), made({}), user("ありがとう"), reply] }), "chat");
  assert.equal(chatKind({ messages: [user("猫"), made({})], projectId: "p" }), "chat");
  assert.equal(chatKind({ messages: [user("こんにちは")] }), "chat");
  assert.equal(chatKind({ kind: "image", messages: [user("猫")] }), "image");
});

test("前の画像の指示を取り出す。以前の版の画像では、頼んだ文章で補う", () => {
  assert.equal(previousImage([user("猫")]), null);
  assert.deepEqual(previousImage([user("猫"), made({ file: "a.png", seed: 1 }), user("ありがとう"), { role: "assistant", content: "はい" }]), { file: "a.png", seed: 1, prompt: "猫", requests: ["猫"] });
  const messages = [user("猫"), made({ prompt: "白い猫", requests: ["猫", "白く"] }), user("夜にして")];
  assert.deepEqual(previousImage(messages).requests, ["猫", "白く"]);
  assert.match(planQuestion("白い猫", "夜にして"), /【前の画像の説明】\n白い猫\n\n【直したいところ】\n夜にして$/);
  assert.equal(joinPrompts("白い猫", "夜にして"), "白い猫\n夜にして");
  assert.match(imageRecord(messages), /1\. 猫\n2\. 白く\n\n[^\n]+\n白い猫$/);
});

test("書き方を変えても、未成年の性的な画像の指示を見分ける", () => {
  for (const prompt of ["女 子 高 生 の 裸", "十五歳の裸体", "裸の17 才", "nude_loli", "n.u.d.e loli", "nu\u200bde schoolgirl", "fourteen year old nude", "少女、服を着ていない"]) assert.ok(rejectPrompt(prompt), prompt);
  for (const prompt of ["制服を着ていない少女", "十八歳の女性の下着", "25歳の女性の裸", "眼鏡をかけていない少年", "a girl not wearing glasses", "高校の校舎", "child eating chicken breast"]) assert.equal(rejectPrompt(prompt), null, prompt);
  for (const negative of ["服。", "服|帽子", "服 下着", "clothes AND hat", "シャツ、スカート、下着"]) assert.ok(rejectPrompt("少女", false, "", negative), negative);
  assert.equal(rejectPrompt("少女", false, "", "下着、眼鏡"), null);
  assert.equal(guardNegative("(nsfw:0.1)", "nsfw", "少女"), "nsfw, (nsfw:0.1)");
});
