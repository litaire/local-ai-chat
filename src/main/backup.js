// 会話、画像、キャラクター、設定などを1つのファイルにまとめ、このPCや別のPCで元に戻す。
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { SAMPLE_PATTERN, VOICE_PATTERN, cleanCharacter } from "./character.js";
import { checkFavoriteCount, cleanFavorite } from "./favorites.js";
import { MEMORY_FIELDS, checkMemorySize, cleanMemory, cleanScope } from "./memory.js";
import { DEFAULT_SETTINGS, ID_PATTERN, IMAGE_PATTERN, imagesOf, move, usableSettings, writeAtomic } from "./store.js";
import { TAR_END, readTar, tarEntry } from "./tar.js";

const FORMAT = 3; // 2 は声のファイル、3 は声の素材も含むもの。含まなければ、前の版でも読めるように小さい数にする
const HEAD = "backup.json";  // 先頭に置く、作った版や件数
const TAIL = "checksums.json"; // 最後に置く、中身を確かめるための値
const FOLDERS = ["chats", "projects", "characters", "images", "voices", "samples"];
const FILES = ["settings.json", "folders.json", "memory.json", "favorites.json"];
/** 入れ替えるもの。ここにないもの（モデル、ブラウザのログイン情報など）は、バックアップに入れず、戻すときも触らない。 */
const ITEMS = [...FOLDERS, ...FILES];
const GGUF = Buffer.from("GGUF");
const MAX_VOICE_BYTES = 5e6;
const MAX_SAMPLE_BYTES = 13e6;
const PNG = Buffer.from("\x89PNG\r\n\x1a\n", "latin1");

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const readJson = (file, fallback) => fs.readFile(file, "utf8").then(JSON.parse).catch(() => fallback);
const exists = (file) => fs.access(file).then(() => true, () => false);

function explain(error) {
  if (error.code === "ENOSPC") return new Error("保存先の空き容量が足りません");
  if (["EPERM", "EACCES", "EROFS", "EBUSY"].includes(error.code)) return new Error("ファイルを書き込めませんでした。別の場所を選ぶか、ほかのアプリで開いていないか確認してください。");
  return error;
}

/** 種類が元の設定と同じ項目だけを使う。APIキーは暗号化した本人のPCでしか読めないので、今のものを残す。 */
function cleanSettings(saved, current) {
  return { ...DEFAULT_SETTINGS, ...usableSettings(saved), searchKey: current.searchKey };
}

const CHECKS = {
  chats: (chat) => typeof chat.title === "string" && Array.isArray(chat.messages) && chat.messages.every((m) => isObject(m) && typeof m.content === "string"),
  projects: (project) => typeof project.name === "string" && Array.isArray(project.files) && project.files.every((f) => typeof f?.name === "string" && typeof f.text === "string"),
  characters: (character) => Boolean(cleanCharacter(character)),
  "settings.json": isObject,
  "folders.json": isObject,
  "memory.json": (items) => items.every(({ id, text, field, ...scope }) => typeof id === "string" && cleanMemory(text) && cleanScope(scope) && (field === undefined || Object.hasOwn(MEMORY_FIELDS, field))) && (checkMemorySize(items), true),
  "favorites.json": (items) => items.every((item) => typeof item.id === "string" && cleanFavorite(item)) && (checkFavoriteCount(items), true),
};

/** アプリが使える中身か。使えないものは、バックアップに入れず、受け取りもしない。 */
function isUsable(name, data) {
  const [folder, file, ...rest] = name.split("/");
  if (rest.length) return false;
  if (folder === "images") return IMAGE_PATTERN.test(file) && data.subarray(0, PNG.length).equals(PNG);
  if (folder === "voices") return VOICE_PATTERN.test(file) && data.length <= MAX_VOICE_BYTES && data.subarray(0, GGUF.length).equals(GGUF);
  if (folder === "samples") return SAMPLE_PATTERN.test(file) && data.length <= MAX_SAMPLE_BYTES && data.toString("latin1", 0, 4) === "RIFF";
  const check = Object.hasOwn(CHECKS, folder) ? CHECKS[folder] : null;
  if (!check || FOLDERS.includes(folder) !== (file !== undefined)) return false;
  try {
    const value = JSON.parse(data.toString("utf8"));
    if (file !== undefined && !(file.endsWith(".json") && ID_PATTERN.test(value.id) && file === `${value.id}.json`)) return false;
    return check(value);
  } catch {
    return false;
  }
}

/** 入れ替えの途中でアプリが終わっていたら、入れ替える前に戻す。 */
export async function recoverReplace(root) {
  const outgoing = path.join(root, "outgoing");
  if (!await exists(outgoing)) return fs.rm(path.join(root, "incoming"), { recursive: true, force: true });
  for (const item of await fs.readdir(outgoing)) {
    await fs.rm(path.join(root, item), { recursive: true, force: true });
    await move(path.join(outgoing, item), path.join(root, item));
  }
  await fs.rm(outgoing, { recursive: true, force: true });
}

export class Backup {
  #opened = null; // 受け取って中身を確かめ、まだ戻していないバックアップ

  /** checkFolder(path, others) は、作業フォルダとしてこのPCで使えるかを返す。 */
  constructor(store, { version, checkFolder }) {
    Object.assign(this, { store, version, checkFolder });
    for (const name of ["incoming", "outgoing", "previous"]) this[name] = path.join(store.root, name);
  }

  /** target に書き出す。途中でやめたり失敗したりしたら、前からあったファイルをそのまま残す。 */
  create(target, { signal, onProgress = () => {} } = {}) {
    return this.store.exclusively(async () => {
      const { root } = this.store;
      const names = FILES.slice();
      for (const folder of FOLDERS) names.push(...(await fs.readdir(path.join(root, folder)).catch(() => [])).map((file) => `${folder}/${file}`));
      const sizes = await Promise.all(names.map((name) => fs.stat(path.join(root, name)).then((stat) => (stat.isFile() ? stat.size : null), () => null)));
      const found = names.map((name, i) => ({ name, size: sizes[i] })).filter(({ size }) => size !== null);
      const has = (folder) => found.some(({ name }) => name.startsWith(folder));
      const total = found.reduce((sum, { size }) => sum + size, 0);
      const part = `${target}.part`;
      const checksums = {};
      const counts = Object.fromEntries(FOLDERS.map((folder) => [folder, 0]));
      let done = 0;
      let skipped = 0;
      let handle;
      try {
        handle = await fs.open(part, "w");
        await handle.writeFile(tarEntry(HEAD, Buffer.from(JSON.stringify({ app: "LocalAIChat", format: has("samples/") ? FORMAT : has("voices/") ? 2 : 1, version: this.version, createdAt: Date.now() }))));
        for (const { name, size } of found) {
          signal?.throwIfAborted();
          let data = await fs.readFile(path.join(root, name));
          if (name === "settings.json") {
            const { searchKey: _key, ...settings } = await this.store.getSettings();
            data = Buffer.from(JSON.stringify(settings));
          }
          if (isUsable(name, data)) {
            await handle.writeFile(tarEntry(name, data));
            checksums[name] = sha256(data);
            const [folder] = name.split("/");
            if (folder in counts) counts[folder]++;
          } else skipped++;
          done += size;
          onProgress(total ? done / total : 1);
        }
        await handle.writeFile(Buffer.concat([tarEntry(TAIL, Buffer.from(JSON.stringify(checksums))), TAR_END]));
        await handle.sync();
        const { size } = await handle.stat();
        await handle.close();
        handle = null;
        await move(part, target);
        return { counts, skipped, size };
      } catch (error) {
        await handle?.close();
        await fs.rm(part, { force: true });
        if (signal?.aborted) return { cancelled: true };
        throw explain(error);
      }
    });
  }

  /** ファイルを受け取り、すべての中身を確かめる。この時点では、今のデータは変わらない。 */
  async open(source, { signal, onProgress = () => {} } = {}) {
    await this.close();
    const handle = await fs.open(source, "r");
    try {
      const { size } = await handle.stat();
      const received = {};
      const counts = Object.fromEntries(FOLDERS.map((folder) => [folder, 0]));
      let head = null;
      let checksums = null;
      for (const folder of FOLDERS) await fs.mkdir(path.join(this.incoming, folder), { recursive: true });
      for await (const { name, data, position } of readTar(handle, size)) {
        signal?.throwIfAborted();
        if (!head) {
          head = name === HEAD ? JSON.parse(data) : null;
          if (head?.app !== "LocalAIChat") throw new Error("このアプリのバックアップではありません");
          if (!(head.format <= FORMAT)) throw new Error("新しい版のアプリで作られたバックアップです。アプリを更新してから、もう一度試してください。");
        } else if (name === TAIL) checksums = JSON.parse(data);
        else {
          if (!isUsable(name, data)) throw new Error("バックアップの中に、使えないデータがあります");
          await fs.writeFile(path.join(this.incoming, name), data);
          received[name] = sha256(data);
          const [folder] = name.split("/");
          if (folder in counts) counts[folder]++;
        }
        onProgress(Math.min(1, position / size));
      }
      const names = Object.keys(received);
      if (!checksums || names.length !== Object.keys(checksums).length || names.some((name) => checksums[name] !== received[name])) throw new Error("バックアップのファイルが壊れています");
      this.#opened = { createdAt: Number(head.createdAt) || 0, version: String(head.version), counts };
      return this.#opened;
    } catch (error) {
      await this.close();
      if (signal?.aborted) return { cancelled: true };
      throw error.code === "ERR_INVALID_ARG_TYPE" || error instanceof SyntaxError ? new Error("バックアップのファイルが壊れています") : explain(error);
    } finally {
      await handle.close();
    }
  }

  async close() {
    this.#opened = null;
    await fs.rm(this.incoming, { recursive: true, force: true });
  }

  /** このPCで使える作業フォルダだけを残す。使えないものの数は missing に足す。 */
  async #usableFolders(paths, missing) {
    const kept = [];
    for (const folder of [paths ?? []].flat()) {
      if (typeof folder === "string" && await this.checkFolder(folder, kept)) kept.push(folder);
      else missing.count++;
    }
    return kept;
  }

  /** 受け取ったデータの作業フォルダを、このPCに合わせる。 */
  async #adaptFolders() {
    const missing = { count: 0 };
    const file = path.join(this.incoming, "folders.json");
    const folders = await readJson(file, {});
    for (const [id, paths] of Object.entries(folders)) {
      const kept = await this.#usableFolders(paths, missing);
      if (kept.length || ![paths ?? []].flat().length) folders[id] = kept; // 空は「使わない」という設定
      else delete folders[id];
    }
    await writeAtomic(file, JSON.stringify(folders));
    const dir = path.join(this.incoming, "projects");
    for (const name of await fs.readdir(dir)) {
      const { folder, folders: paths = folder, ...project } = await readJson(path.join(dir, name));
      await writeAtomic(path.join(dir, name), JSON.stringify({ ...project, folders: await this.#usableFolders(paths, missing) }));
    }
    return { folders, missingFolders: missing.count };
  }

  /** 今のデータを、受け取ったデータと丸ごと入れ替える。今のデータは previous に残す。 */
  async replace() {
    this.#requireOpened();
    const { missingFolders } = await this.#adaptFolders();
    await this.store.exclusively(async () => {
      const saved = await readJson(path.join(this.incoming, "settings.json"), {});
      await writeAtomic(path.join(this.incoming, "settings.json"), JSON.stringify(cleanSettings(saved, await this.store.getSettings()), null, 2));
      await this.#swap();
    });
    this.#opened = null;
    return { missingFolders };
  }

  /** incoming を使い始め、それまでのデータを previous に移す。途中で失敗したら元に戻す。 */
  async #swap() {
    const { root } = this.store;
    await fs.mkdir(this.outgoing);
    try {
      for (const item of ITEMS) if (await exists(path.join(root, item))) await move(path.join(root, item), path.join(this.outgoing, item));
      for (const item of ITEMS) if (await exists(path.join(this.incoming, item))) await move(path.join(this.incoming, item), path.join(root, item));
    } catch (error) {
      await recoverReplace(root);
      throw explain(error);
    }
    await fs.rm(this.previous, { recursive: true, force: true });
    await move(this.outgoing, this.previous);
    await fs.rm(this.incoming, { recursive: true, force: true });
    for (const folder of FOLDERS) await fs.mkdir(path.join(root, folder), { recursive: true });
  }

  /** 入れ替える前のデータに戻す。今のデータが、代わりに previous に残る。 */
  async undo() {
    if (!await this.previousTime()) throw new Error("入れ替える前のデータがありません");
    await this.close();
    await this.store.exclusively(async () => {
      await move(this.previous, this.incoming);
      await this.#swap();
    });
  }

  /** データを入れ替えた時刻。前のデータがなければ null。 */
  previousTime() { return fs.stat(this.previous).then((stat) => stat.mtimeMs, () => null); }

  removePrevious() { return fs.rm(this.previous, { recursive: true, force: true }); }

  /** 今のデータを残したまま、受け取ったデータを加える。同じ会話は新しいほうを使い、設定は変えない。 */
  async merge() {
    this.#requireOpened();
    const { store, incoming } = this;
    const { folders, missingFolders } = await this.#adaptFolders();
    const added = { chats: 0, projects: 0, characters: 0, images: 0 };
    let left = 0; // 上限に達して加えられなかったもの
    await fs.mkdir(store.imagesDir, { recursive: true });
    for (const folder of ["voices", "samples"]) {
      await fs.mkdir(path.join(store.root, folder), { recursive: true });
      for (const name of await fs.readdir(path.join(incoming, folder))) {
        const target = path.join(store.root, folder, name);
        if (!await exists(target)) await move(path.join(incoming, folder, name), target);
      }
    }
    for (const kind of ["projects", "characters"]) {
      for (const name of await fs.readdir(path.join(incoming, kind))) {
        const target = path.join(store.root, kind, name);
        if (await exists(target)) continue;
        await move(path.join(incoming, kind, name), target);
        added[kind]++;
      }
    }
    for (const name of await fs.readdir(path.join(incoming, "chats"))) {
      const chat = await readJson(path.join(incoming, "chats", name));
      const current = await store.getChat(chat.id).catch(() => null);
      if (current && (current.updatedAt ?? 0) >= (chat.updatedAt ?? 0)) continue;
      for (const file of new Set(imagesOf(chat))) {
        const from = path.join(incoming, "images", file);
        if (await exists(store.imagePath(file)) || !await exists(from)) continue;
        await move(from, store.imagePath(file));
        added.images++;
      }
      await store.saveChat(chat);
      if (Object.hasOwn(folders, chat.id)) await store.setChatFolders(chat.id, folders[chat.id]);
      added.chats++;
    }
    for (const { id: _id, ...item } of await readJson(path.join(incoming, "memory.json"), [])) await store.addMemory(item).catch(() => { left++; });
    for (const { id: _id, ...favorite } of (await readJson(path.join(incoming, "favorites.json"), [])).reverse()) await store.saveFavorite(favorite).catch(() => { left++; });
    await this.close();
    return { added, missingFolders, left };
  }

  #requireOpened() {
    if (!this.#opened) throw new Error("バックアップのファイルを選び直してください");
  }
}
