import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Backup, recoverReplace } from "../src/main/backup.js";
import { Store } from "../src/main/store.js";
import { TAR_END, tarEntry } from "../src/main/tar.js";

const PNG = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(700, 7)]);
const open = async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  await fs.mkdir(store.imagesDir);
  const backup = new Backup(store, { version: "0.18.0", checkFolder: async (folder) => folder.startsWith("/ある") });
  return { root, store, backup, file: path.join(root, "backup.tar") };
};
const addImage = async (store) => {
  const file = `${randomUUID()}.png`;
  await fs.writeFile(store.imagePath(file), PNG);
  return file;
};
const chat = (id, updatedAt, text, image) => ({ id, title: text, kind: "chat", createdAt: 1, updatedAt, messages: [{ role: "user", content: text }, ...(image ? [{ role: "assistant", content: "", image: { file: image, width: 1, height: 1 } }] : [])] });
const titles = async (store) => (await store.listChats()).map(({ title }) => title);

/** いろいろなデータの入ったPC。 */
async function filled(t) {
  const pc = await open(t);
  const { store } = pc;
  const image = await addImage(store);
  await store.saveChat(chat("c-1", 10, "古い話", image));
  await store.saveChat(chat("c-2", 20, "犬の話"));
  await store.createProject({ id: "p-1", name: "旅行" });
  await store.setProjectFolders("p-1", ["/ある/旅", "/ない/旅"]);
  await store.setChatFolders("c-1", ["/ない/x"]);
  await store.setChatFolders("c-2", []);
  await store.saveCharacter({ id: "m-1", name: "ミナ", appearance: "栗色の髪" });
  await store.addMemory({ text: "短く答える" });
  await store.saveFavorite({ text: "夕焼けの海" });
  await store.saveSettings({ theme: "dark", searchKey: "ひみつ", chatOrder: ["c-1"] });
  await fs.writeFile(path.join(pc.root, "browser.json"), "{}");
  return { ...pc, image };
}

test("バックアップを、別のPCで入れ替えて復元し、元にも戻せる", async (t) => {
  const from = await filled(t);
  await fs.writeFile(path.join(from.root, "chats", "broken.json"), "{");
  const progress = [];
  const made = await from.backup.create(from.file, { onProgress: (value) => progress.push(value) });
  assert.deepEqual(made.counts, { chats: 2, projects: 1, characters: 1, images: 1, voices: 0, samples: 0 });
  assert.equal(made.skipped, 1);
  assert.equal(progress.at(-1), 1);
  // 標準のtarで読め、モデルやほかの機能のデータ、APIキーは入っていない
  const names = execFileSync("tar", ["-tf", from.file]).toString().trim().split("\n");
  assert.ok(names.includes("chats/c-1.json") && !names.some((name) => /browser|broken|models/.test(name)));
  assert.doesNotMatch((await fs.readFile(from.file)).toString("utf8"), /ひみつ/);

  const to = await open(t);
  await to.store.saveChat(chat("c-9", 1, "このPCの話"));
  await to.store.saveSettings({ searchKey: "このPCのキー" });
  const opened = await to.backup.open(from.file);
  assert.deepEqual([opened.version, opened.counts.chats], ["0.18.0", 2]);
  assert.deepEqual(await titles(to.store), ["このPCの話"]); // 選んだだけでは変わらない
  assert.deepEqual(await to.backup.replace(), { missingFolders: 2 });
  assert.deepEqual(await titles(to.store), ["犬の話", "古い話"]);
  assert.deepEqual(await fs.readFile(to.store.imagePath(from.image)), PNG);
  const settings = await to.store.getSettings();
  assert.deepEqual([settings.theme, settings.searchKey, settings.chatOrder], ["dark", "このPCのキー", ["c-1"]]);
  assert.deepEqual((await to.store.getFolders({ chatId: "x", projectId: "p-1" })).paths, ["/ある/旅"]);
  assert.equal((await to.store.getFolders({ chatId: "c-1" })).own, false);
  assert.equal((await to.store.getFolders({ chatId: "c-2" })).own, true); // 「使わない」という設定は残る
  assert.equal((await to.store.listCharacters())[0].appearance, "栗色の髪");
  assert.equal((await to.store.listFavorites()).length, 1);
  assert.ok(await to.backup.previousTime());

  await to.backup.undo();
  assert.deepEqual(await titles(to.store), ["このPCの話"]);
  assert.deepEqual(await to.store.listFavorites(), []);
  await to.backup.undo();
  assert.deepEqual(await titles(to.store), ["犬の話", "古い話"]);
  await to.backup.removePrevious();
  await assert.rejects(to.backup.undo(), /ありません/);
  assert.deepEqual((await fs.readdir(to.root)).filter((name) => /incoming|outgoing|previous/.test(name)), []);
});

test("今のデータに加えるときは、同じ会話の新しいほうを残し、設定は変えない", async (t) => {
  const from = await filled(t);
  await from.backup.create(from.file);
  const to = await open(t);
  const [old, kept] = [await addImage(to.store), await addImage(to.store)];
  await to.store.saveChat(chat("c-1", 5, "もっと古い話", old));
  await to.store.saveChat(chat("c-2", 99, "新しい犬の話", kept));
  await to.store.saveCharacter({ id: "m-1", name: "ミナ改" });
  await to.store.addMemory({ text: "短く答える" });
  await to.backup.open(from.file);
  const { added, missingFolders, left } = await to.backup.merge();
  assert.deepEqual([added, missingFolders, left], [{ chats: 1, projects: 1, characters: 0, images: 1 }, 2, 0]);
  assert.deepEqual(await titles(to.store), ["新しい犬の話", "古い話"]);
  assert.deepEqual((await fs.readdir(to.store.imagesDir)).sort(), [from.image, kept].sort());
  assert.equal((await to.store.listCharacters())[0].name, "ミナ改");
  assert.deepEqual([(await to.store.listMemories()).length, (await to.store.listFavorites()).length, (await to.store.getSettings()).theme], [1, 1, "system"]);
  await assert.rejects(to.backup.merge(), /選び直し/);
});

test("壊れたファイル、途中で切れたファイル、ほかのファイルは受け付けず、今のデータを変えない", async (t) => {
  const { store, backup, file, root } = await filled(t);
  await backup.create(file);
  const good = await fs.readFile(file);
  const bad = path.join(root, "bad.tar");
  const attempt = async (data) => { await fs.writeFile(bad, data); await backup.open(bad); };
  const flipped = Buffer.from(good);
  flipped[good.indexOf("犬の話")] ^= 1;
  await assert.rejects(attempt(good.subarray(0, good.length / 2)), /壊れ|切れ/);
  await assert.rejects(attempt(flipped), /壊れ|使えないデータ/);
  await assert.rejects(attempt(Buffer.from("ただの文章")), /壊れ|切れ/);
  await assert.rejects(attempt(Buffer.concat([tarEntry("a.txt", Buffer.from("a")), TAR_END])), /このアプリのバックアップではありません/);
  const pack = (entries, head = {}) => {
    const sums = Object.fromEntries(entries.map(([name, data]) => [name, createHash("sha256").update(data).digest("hex")]));
    return Buffer.concat([tarEntry("backup.json", Buffer.from(JSON.stringify({ app: "LocalAIChat", format: 1, ...head }))), ...entries.map(([name, data]) => tarEntry(name, Buffer.from(data))), tarEntry("checksums.json", Buffer.from(JSON.stringify(sums))), TAR_END]);
  };
  await assert.rejects(attempt(pack([], { format: 4 })), /更新して/);
  for (const [name, data] of [["../evil.json", "{}"], ["chats/../../x.json", "{}"], ["models/a.gguf", "x"], ["chats/a.json", '{"id":"b","title":"","messages":[]}'], ["images/a.png", "x"], ["browser.json", "{}"], [`voices/${randomUUID()}.gguf`, "x"], ["voices/a.gguf", "GGUF"], [`samples/${randomUUID()}.wav`, "x"], ["samples/a.wav", "RIFF"], ["constructor", "{}"], ["settings.json", "[]"]]) {
    await assert.rejects(attempt(pack([[name, data]])), /使えないデータ/, name);
  }
  assert.deepEqual(await titles(store), ["犬の話", "古い話"]);
  assert.ok(!(await fs.readdir(root)).includes("incoming"));
});

test("途中でやめたら、前のバックアップを残す", async (t) => {
  const { backup, file, root } = await filled(t);
  await fs.writeFile(file, "前のもの");
  const controller = new AbortController();
  assert.deepEqual(await backup.create(file, { signal: controller.signal, onProgress: () => controller.abort() }), { cancelled: true });
  assert.equal(await fs.readFile(file, "utf8"), "前のもの");
  assert.ok(!(await fs.readdir(root)).includes("backup.tar.part"));
  await assert.rejects(backup.create(path.join(root, "ない", "a.tar")));
});

test("種類の違う設定は使わない", async (t) => {
  const { backup, store, root, file } = await filled(t);
  await fs.writeFile(path.join(root, "settings.json"), JSON.stringify({ theme: 5, contextSize: "x", chatOrder: {}, modelFile: 3, thinking: true, extra: 1 }));
  await backup.create(file);
  await backup.open(file);
  await backup.replace();
  const settings = await store.getSettings();
  assert.deepEqual([settings.theme, settings.contextSize, settings.chatOrder, settings.modelFile, settings.thinking], ["system", 16384, [], null, true]);
  assert.ok(!("extra" in settings));
});

test("入れ替えの途中で終わったら、次の起動で元に戻す", async (t) => {
  const { store, root } = await filled(t);
  await fs.mkdir(path.join(root, "outgoing"));
  await fs.rename(path.join(root, "chats"), path.join(root, "outgoing", "chats"));
  await fs.mkdir(path.join(root, "chats"));
  await fs.mkdir(path.join(root, "incoming"));
  await recoverReplace(root);
  await store.init();
  assert.deepEqual(await titles(store), ["犬の話", "古い話"]);
  await recoverReplace(root);
  assert.deepEqual((await fs.readdir(root)).filter((name) => /incoming|outgoing/.test(name)), []);
});

test("キャラクターの声もバックアップに入れ、声がなければ前の版でも読める形にする", async (t) => {
  const { store, backup, file } = await filled(t);
  const formatOf = async () => JSON.parse((await fs.readFile(file)).subarray(512).toString("utf8").split("\0")[0]).format;
  await backup.create(file);
  assert.equal(await formatOf(), 1);
  const voice = `${randomUUID()}.gguf`;
  await fs.mkdir(store.voicesDir, { recursive: true });
  await fs.writeFile(store.voicePath(voice), "GGUF声");
  await store.saveCharacter({ id: "m-2", name: "声の人", voice: { file: voice, caption: "", manner: "" } });
  await backup.create(file);
  assert.equal(await formatOf(), 2);
  for (const way of ["replace", "merge"]) {
    const to = await open(t);
    await to.backup.open(file);
    await to.backup[way]();
    assert.equal(await fs.readFile(to.store.voicePath(voice), "utf8"), "GGUF声", way);
    assert.equal((await to.store.getCharacter("m-2")).voice.file, voice, way);
  }
  // 声の素材も入る
  const sample = `${randomUUID()}.wav`;
  await fs.mkdir(store.samplesDir, { recursive: true });
  await fs.writeFile(store.samplePath(sample), "RIFF音");
  await store.saveCharacter({ id: "m-2", name: "声の人", voice: { file: voice }, samples: [{ file: sample, name: "a", seconds: 9, from: 0, to: 9, use: true }] });
  await backup.create(file);
  assert.equal(await formatOf(), 3);
  for (const way of ["replace", "merge"]) {
    const to = await open(t);
    await to.backup.open(file);
    await to.backup[way]();
    assert.equal(await fs.readFile(to.store.samplePath(sample), "utf8"), "RIFF音", way);
    assert.equal((await to.store.getCharacter("m-2")).samples[0].file, sample, way);
  }
});
