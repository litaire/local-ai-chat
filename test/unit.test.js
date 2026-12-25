import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CATALOG, recommendModel } from "../src/main/catalog.js";
import { decodeText } from "../src/main/decode.js";
import { toPrompt } from "../src/main/history.js";
import { Store } from "../src/main/store.js";

const GB = 1024 ** 3;

test("PCの性能に合うモデルを推奨する", () => {
  assert.equal(recommendModel({ vramBytes: 16 * GB, ramBytes: 32 * GB }), "gemma4-12b");
  assert.equal(recommendModel({ vramBytes: 8 * GB, ramBytes: 16 * GB }), "gemma4-e4b");
  assert.equal(recommendModel({ vramBytes: 0, ramBytes: 8 * GB }), "gemma4-e2b");
  for (const vram of [0, 5, 7, 10, 16, 24]) {
    assert.ok(CATALOG.some((m) => m.id === recommendModel({ vramBytes: vram * GB, ramBytes: 16 * GB })));
  }
});

test("UTF-8とShift_JISを読み、バイナリは拒否する", () => {
  assert.equal(decodeText(Buffer.from("日本語")), "日本語");
  assert.equal(decodeText(Buffer.from([0x93, 0xfa, 0x96, 0x7b])), "日本");
  assert.equal(decodeText(Buffer.from([0x50, 0x4b, 0, 0])), null);
});

test("会話履歴を変換する", () => {
  const { history, prompt } = toPrompt([
    { role: "user", content: "A" }, { role: "assistant", content: "B" }, { role: "assistant", content: "" },
    { role: "user", content: "C", attachments: [{ name: "x.txt", text: "中身" }] },
  ], "指示");
  assert.deepEqual(history, [{ type: "system", text: "指示" }, { type: "user", text: "A" }, { type: "model", response: ["B"] }]);
  assert.match(prompt, /x\.txt[\s\S]*中身[\s\S]*C$/);
  assert.throws(() => toPrompt([{ role: "assistant", content: "B" }], ""));
});

test("チャットと設定を保存し、不正なパスを拒否する", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "store-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  await store.saveChat({ id: "a-1", title: "題", updatedAt: 1, messages: [{ role: "user", content: "Hello" }] });
  await fs.writeFile(path.join(store.chatsDir, "broken.json"), "{");
  assert.deepEqual(await store.listChats(), [{ id: "a-1", title: "題", updatedAt: 1, projectId: null, text: "hello" }]);
  await Promise.all([store.saveSettings({ temperature: 1 }), store.saveSettings({ theme: "dark", unknown: 1 })]);
  const settings = await store.getSettings();
  assert.equal(settings.temperature, 1);
  assert.equal(settings.theme, "dark");
  assert.ok(!("unknown" in settings));
  assert.throws(() => store.deleteChat("../settings"));
  assert.throws(() => store.modelPath("../x.gguf"));
  assert.throws(() => store.modelPath("..\\x.gguf"));
  await store.deleteChat("a-1");
  assert.equal((await store.listChats()).length, 0);
});
