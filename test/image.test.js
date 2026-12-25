import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { toPrompt } from "../src/main/history.js";
import { ImageMaker, parseStep } from "../src/main/image.js";
import { Store } from "../src/main/store.js";

const file = (name, text) => ({ name, url: `https://x/${name}`, size: text.length, sha256: createHash("sha256").update(text).digest("hex"), text });
const files = { diffusion: file("d.gguf", "aaaa"), text: file("t.gguf", "bb"), vae: file("v.safetensors", "c") };

/** script は、sd-cli の代わりに動かすシェルスクリプト。 */
async function setup(script = "") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "画像-"));
  const exe = path.join(dir, "sd-cli");
  await fs.writeFile(exe, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const fetch = async (url) => new Response(Object.values(files).find((f) => f.url === url).text);
  return { dir, maker: new ImageMaker({ fetch, exe, modelsDir: path.join(dir, "models"), imagesDir: path.join(dir, "images"), model: { steps: 8, files } }) };
}
const request = (extra) => ({ prompt: "柴犬", size: "wide", gpu: "auto", device: null, signal: new AbortController().signal, onStep: () => {}, ...extra });
const OUTPUT = 'while [ "$1" != "-o" ]; do shift; done; out="$2"';

test("進み具合を、読み込みの進捗と区別して読み取る", () => {
  assert.equal(parseStep("  |####   | 243/386 -   7.16GB/s"), null);
  assert.deepEqual(parseStep("| 386/386 - 3.74GB/s\n  |==> | 1/8 -  31.10s/it - ETA 03:37\r  |====> | 2/8 -  1.52it/s"), { step: 2, steps: 8 });
});

test("3つのファイルをそろえると使えるようになる", async () => {
  const { maker } = await setup();
  assert.equal(await maker.isInstalled(), false);
  await assert.rejects(maker.make(request()), /ダウンロード/);
  let last = 0;
  await maker.download((n) => { last = n; });
  assert.equal(last, maker.totalSize);
  assert.equal(await maker.isInstalled(), true);
  await maker.remove();
  assert.equal(await maker.isInstalled(), false);
});

test("画像を作り、大きさと進み具合を返す", async () => {
  const { dir, maker } = await setup(`printf '%s\\n' "$@" > "$(dirname "$0")/args"; echo "GPU=$GGML_VK_VISIBLE_DEVICES" >> "$(dirname "$0")/args"; echo "| 3/8 - 1.2s/it"; ${OUTPUT}; echo png > "$out"`);
  await maker.download(() => {});
  const steps = [];
  const image = await maker.make(request({ prompt: "--help \"引用\"", device: 1, onStep: (s) => steps.push(s) }));
  assert.deepEqual([image.width, image.height], [1344, 768]);
  assert.deepEqual(steps, [{ step: 3, steps: 8 }]);
  assert.equal(await fs.readFile(path.join(dir, "images", image.file), "utf8"), "png\n");
  const args = (await fs.readFile(path.join(dir, "args"), "utf8")).split("\n");
  assert.ok(args.includes("--help \"引用\""));
  assert.ok(args.includes("GPU=1"));
});

test("失敗や停止のときは、途中の画像を残さない", async () => {
  const failed = await setup(`${OUTPUT}; echo half > "$out"; echo "[E] out of memory"; exit 1`);
  await failed.maker.download(() => {});
  await assert.rejects(failed.maker.make(request()), /メモリ.*out of memory/);
  assert.deepEqual(await fs.readdir(path.join(failed.dir, "images")), []);

  const slow = await setup("echo '| 1/8 - 1.2s/it'; exec sleep 30");
  await slow.maker.download(() => {});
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

test("画像を作ったことを、会話の履歴に残す", () => {
  const { history } = toPrompt([
    { role: "user", content: "犬の絵" }, { role: "assistant", content: "", image: { file: "x" } }, { role: "assistant", content: "", image: { file: "y" } },
    { role: "user", content: "ありがとう" },
  ], "");
  assert.deepEqual(history.map((h) => h.type), ["user", "model"]);
});
