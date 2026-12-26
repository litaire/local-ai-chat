import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ImageMaker } from "../src/main/image.js";
import { Storage, freedSizes } from "../src/main/storage.js";
import { Store } from "../src/main/store.js";

const models = [
  { id: "a", files: [{ name: "a.gguf", size: 10 }, { name: "shared.gguf", size: 5 }] },
  { id: "b", files: [{ name: "b.gguf", size: 20 }, { name: "shared.gguf", size: 5 }] },
];

test("共用のファイルは、ほかに使うモデルが入っていなければ、空く容量に数える", () => {
  assert.deepEqual(freedSizes(models, ["a", "b"]), { a: 10, b: 20 });
  assert.deepEqual(freedSizes(models, ["a"]), { a: 15 });
});

test("容量を調べ、使っていないものだけを消す", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  const imageMaker = new ImageMaker({ modelsDir: path.join(root, "image-models"), imagesDir: store.imagesDir, models });
  const storage = new Storage({ store, imageMaker, previousDir: path.join(root, "previous") });
  const put = async (name, size) => { await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true }); await fs.writeFile(path.join(root, name), Buffer.alloc(size)); };
  const [used, stray] = [`${randomUUID()}.png`, `${randomUUID()}.png`];
  await put(`images/${used}`, 3);
  await put(`images/${stray}`, 4);
  await store.saveChat({ id: "c", title: "絵", updatedAt: 1, messages: [{ role: "assistant", content: "", image: { file: used } }] });
  await put("models/chat.gguf", 100);
  await put("models/other.gguf.ipull", 7);
  await put("models/メモ.txt", 1);
  await put("image-models/a.gguf", 10);
  await put("image-models/shared.gguf", 5);
  await put("image-models/b.gguf.part", 6);
  await put("image-models/本人のファイル.bin", 2);
  await put("previous/chats/x.json", 9);
  const usage = await storage.inspect();
  assert.deepEqual([usage.models, usage.imageModels, usage.images, usage.imageCount, usage.previous], [108, 23, 7, 2, 9]);
  assert.deepEqual([usage.stray, usage.leftovers, usage.freed], [{ count: 1, size: 4 }, { count: 2, size: 13 }, { a: 15 }]);
  assert.ok(usage.free > 0);
  assert.equal((await store.listImages())[0].size, 3);
  await storage.removeStrayImages();
  await storage.removeLeftovers();
  assert.deepEqual(await fs.readdir(store.imagesDir), [used]);
  assert.deepEqual((await fs.readdir(store.modelsDir)).sort(), ["chat.gguf", "メモ.txt"].sort()); // 本人が置いたファイルには触らない
  assert.deepEqual((await fs.readdir(imageMaker.modelsDir)).sort(), ["a.gguf", "shared.gguf", "本人のファイル.bin"].sort());
});

test("読めない会話に出てくる画像は、いらない画像として消さない", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  await fs.mkdir(store.imagesDir);
  const [kept, stray] = ["aaaaaaaa", "bbbbbbbb"].map((id) => `${id}-0000-4000-8000-000000000001.png`);
  for (const file of [kept, stray]) await fs.writeFile(store.imagePath(file), "x");
  await fs.writeFile(path.join(store.chatsDir, "broken.json"), `{"id":"broken","messages":[{"image":{"file":"${kept}"`);
  assert.deepEqual([...await store.usedImages()], [kept]);
  await new Storage({ store }).removeStrayImages();
  assert.deepEqual(await fs.readdir(store.imagesDir), [kept]);
});
