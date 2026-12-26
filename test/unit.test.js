import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CATALOG, recommendModel, shortModelName } from "../src/main/catalog.js";
import { decodeText } from "../src/main/decode.js";
import { chooseGpu, isMixed } from "../src/main/gpu.js";
import { toPrompt } from "../src/main/history.js";
import { DEFAULT_SETTINGS, Store, usableSettings } from "../src/main/store.js";
import { moveChatOrder, sortChats } from "../src/renderer/order.js";

const GB = 1024 ** 3;

test("PCの性能に合うモデルを推奨する", () => {
  assert.equal(recommendModel({ vramBytes: 16 * GB, ramBytes: 32 * GB }), "gemma4-12b");
  assert.equal(recommendModel({ vramBytes: 8 * GB, ramBytes: 16 * GB }), "gemma4-e4b");
  assert.equal(recommendModel({ vramBytes: 0, ramBytes: 8 * GB }), "gemma4-e2b");
  for (const vram of [0, 5, 7, 10, 16, 24]) {
    assert.ok(CATALOG.some((m) => m.id === recommendModel({ vramBytes: vram * GB, ramBytes: 16 * GB })));
  }
});

test("内蔵GPUの共有メモリをVRAMに数えない", () => {
  const laptop = { vramBytes: 16 * GB, sharedBytes: 8 * GB, ramBytes: 16 * GB }; // Iris Xe + Arc A550M
  assert.equal(recommendModel(laptop), "gemma4-e4b");
  assert.equal(recommendModel({ vramBytes: 16 * GB, sharedBytes: 16 * GB, ramBytes: 32 * GB }), "gemma4-e4b");
  assert.equal(isMixed(laptop), true);
  assert.equal(isMixed({ vramBytes: 16 * GB, sharedBytes: 0 }), false);
  assert.equal(isMixed({ vramBytes: 8 * GB, sharedBytes: 8 * GB }), false);
});

test("内蔵GPUと専用GPUがあれば、専用GPUだけを使う", async () => {
  const device = (name, vram, shared = 0) => ({ gpuNames: [name], vramBytes: vram * GB, sharedBytes: shared * GB });
  const none = { gpuNames: [], vramBytes: 0, sharedBytes: 0 };
  const run = async (auto, devices) => {
    const calls = [];
    const main = { gpuDevice: null, call: async () => auto, restart: async () => { calls.push("restart"); } };
    await chooseGpu(main, () => ({
      dispose: () => { calls.push("dispose"); },
      async call() {
        const info = devices[this.gpuDevice];
        if (!info) throw new Error("停止");
        return info;
      },
    }));
    return [main.gpuDevice, calls.at(-1)];
  };
  const mixed = { gpuNames: ["Iris Xe", "Arc A550M"], vramBytes: 16 * GB, sharedBytes: 8 * GB };
  assert.deepEqual(await run(mixed, [device("Iris Xe", 8, 8), device("Arc A550M", 8), none]), [1, "restart"]);
  assert.deepEqual(await run(mixed, [device("Basic Render", 16), device("Iris Xe", 8, 8), device("Arc A550M", 8)]), [2, "restart"]);
  assert.deepEqual(await run(mixed, [none]), [null, "dispose"]);
  assert.deepEqual(await run(device("RX 9070 XT", 16), []), [null, undefined]);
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
  assert.deepEqual(await store.listChats(), [{ id: "a-1", title: "題", updatedAt: 1, projectId: null, characterId: null, kind: "chat", text: "hello" }]);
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

test("モデルのファイル名を、短い名前にする", () => {
  assert.equal(shortModelName("hf_unsloth_gemma-4-12B-it-qat-UD-Q4_K_XL.gguf"), "Gemma 4 12B");
  assert.equal(shortModelName("hf_unsloth_gemma-4-E4B-it-qat.UD-Q4_K_XL.gguf"), "Gemma 4 E4B");
  assert.equal(shortModelName("hf_bartowski_Qwen_Qwen3.5-9B-Q4_K_M.gguf"), "Qwen3.5 9B");
  assert.equal(shortModelName("my-model-7B-Q5_K_M.gguf"), "my-model-7B");
  assert.equal(shortModelName("Z-Image Turbo"), "Z-Image Turbo"); // 以前のメッセージに残る名前も渡される
  assert.equal(shortModelName(null), "");
  for (const { uri, name } of CATALOG) {
    const [, user, repo, quant] = uri.split(/[/:]/);
    assert.equal(shortModelName(`hf_${user}_${repo.replace(/-GGUF$/, "")}.${quant}.gguf`), name);
  }
});

test("並べ替えた順を保ち、新しいチャットは上に出す", () => {
  const chats = ["n", "a", "b", "c", "p"].map((id) => ({ id }));
  const ids = (order) => sortChats(chats, order).map((c) => c.id).join("");
  assert.equal(ids([]), "nabcp");
  const order = moveChatOrder({ chats, order: ["p", "gone"], group: ["a", "b", "c"], id: "c", target: "a", after: false });
  assert.deepEqual(order, ["p", "c", "a", "b"]);
  assert.equal(ids(order), "npcab");
  assert.deepEqual(moveChatOrder({ chats, order, group: ["c", "a", "b"], id: "c", target: "b", after: true }), ["p", "a", "b", "c"]);
  assert.equal(moveChatOrder({ chats, order, group: ["c", "a", "b"], id: "c", target: "c", after: true }), order);
});

test("作った画像を、新しい順に並べる", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "store-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  const image = (n) => ({ file: `00000000-0000-0000-0000-00000000000${n}.png`, width: 10, height: 20, prompt: `絵${n}` });
  await store.saveChat({ id: "a", title: "甲", updatedAt: 1, messages: [{ role: "user", content: "絵" }, { role: "assistant", content: "", image: image(1), createdAt: 5 }] });
  await store.saveChat({ id: "b", title: "乙", updatedAt: 2, messages: [{ role: "assistant", content: "", image: image(2), createdAt: 9 }, { role: "assistant", content: "", image: { file: "../x.png" } }] });
  const images = await store.listImages();
  assert.deepEqual(images.map((i) => [i.prompt, i.chatId, i.index]), [["絵2", "b", 0], ["絵1", "a", 1]]);
});

test("壊れたファイルは、取っておいてから初めの状態で続ける", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  for (const [name, text] of [["settings.json", '{"temperature": 0.3'], ["folders.json", "null"], ["memory.json", "{}"], ["favorites.json", "[null]"], ["browser.json", "\0\0"]]) await fs.writeFile(path.join(root, name), text);
  const store = new Store(root);
  await store.init();
  assert.equal((await store.getSettings()).temperature, DEFAULT_SETTINGS.temperature);
  assert.deepEqual([await store.chatFolders(), await store.listMemories(), await store.listFavorites(), await store.getBrowser("a")], [{}, [], [], { on: false, sites: [] }]);
  await store.saveSettings({ theme: "dark" });
  await store.addMemory({ text: "左利き" });
  assert.equal(await fs.readFile(path.join(root, "settings.json.broken"), "utf8"), '{"temperature": 0.3');
  assert.equal((await fs.readdir(root)).filter((name) => name.endsWith(".broken")).length, 5);
});

test("読めない理由がほかにあるときは、空とみなして上書きしない", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  await fs.mkdir(store.memoryFile); // 読もうとすると EISDIR になる
  await assert.rejects(store.addMemory({ text: "左利き" }));
  assert.ok((await fs.stat(store.memoryFile)).isDirectory());
});

test("使えない値の設定は、初めの値に戻す", () => {
  assert.deepEqual(usableSettings({ theme: "bogus", gpu: 5, temperature: null, contextSize: "x", negatives: [], chatOrder: "x", modelFile: 1, thinking: true, unknown: 1 }), { thinking: true });
});

test("形の崩れた会話は、開ける形にそろえる", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  const write = (name, value) => fs.writeFile(path.join(store.chatsDir, `${name}.json`), JSON.stringify(value));
  await write("odd", { id: "odd", updatedAt: "x", messages: [null, { role: "user" }, { role: "assistant", content: 5, tools: "x", createdAt: "x" }] });
  await write("other", { id: "different", title: "x", messages: [] });
  await write("none", { id: "none", title: "x" });
  assert.deepEqual((await store.listChats()).map(({ id, title, updatedAt }) => ({ id, title, updatedAt })), [{ id: "odd", title: "無題", updatedAt: 0 }]);
  assert.deepEqual((await store.getChat("odd")).messages, [{ role: "user", content: "" }, { role: "assistant", content: "5" }]);
});
