import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { SAMPLE_PATTERN, VOICE_PATTERN, cleanCharacter } from "./character.js";
import { checkFavoriteCount, cleanFavorite } from "./favorites.js";
import { DEFAULT_CHANGE } from "./image-change.js";
import { chatKind } from "./image-plan.js";
import { MEMORY_FIELDS, checkMemorySize, cleanMemory, cleanScope, sameScope } from "./memory.js";

const MAX_PROJECT_FILES = 50;
export const ID_PATTERN = /^[a-zA-Z0-9-]{1,64}$/;
export const IMAGE_PATTERN = /^[0-9a-f-]{36}\.png$/;
const toPaths = (value) => (Array.isArray(value) ? value : value ? [value] : []);
/** 0.11.0までのプロジェクトは、作業フォルダを folder に1つだけ持つ。 */
const withFolders = ({ folder, folders = toPaths(folder), instructions = "", ...project }) => ({ ...project, instructions, folders });
export const imagesOf = (chat) => (chat?.messages ?? []).map((m) => m.image?.file).filter((file) => IMAGE_PATTERN.test(file));

export const DEFAULT_SETTINGS = {
  modelFile: null,
  systemPrompt: "あなたは親切で優秀なAIアシスタントです。ユーザーの言語に合わせて、正確でわかりやすく回答してください。",
  temperature: 0.7,
  modelTemperatures: {}, // おすすめの値を持つモデルで、本人が変えた値。{ モデルのID: 値 }
  acceptedModels: [], // 注意書きを確認したモデルのID
  contextSize: 16384,
  gpu: "auto",
  thinking: false,
  memory: true,
  memorySuggest: true, // 好みなどを書いたとき、返答の下で覚えるかを聞く
  imageModel: "z-image",
  imageChange: DEFAULT_CHANGE, // 前回の「変化の大きさ」（%）
  negatives: {}, // 本人が変えた「入れたくないもの」。{ 画像モデルのID: 内容 }。ないモデルでは標準を使う
  webSearch: false,
  webExplained: false,
  browserExplained: false,
  searchKey: null, // 暗号化したAPIキー
  notify: true, // 画像や長い返答ができたら、Windowsの通知で知らせる
  theme: "system",
  fontSize: "medium", // small、medium、large
  chatOrder: [], // 並べ替えたチャットのID。上から順
  readAloud: true, // 声を登録したキャラクターの返事を読み上げる
  voiceVolume: 80, // 読み上げの音量（%）
  voiceSpeed: 1,
  voiceDevice: "auto",
  interrupt: true, // 読み上げの途中で話しかけたら、読み上げを止めて聞く
  talkPause: "medium", // 話し終わったとみなすまでの間。short、medium、long
  talkOnStart: false, // 起動したら、すぐに声の会話を始める
  talkCharacter: null, // 最後に声で話したキャラクター。起動してすぐ始めるときに使う
  microphone: "", // マイクのID。空ならWindowsの設定に従う
  sidebarHidden: false, // 左の一覧をたたんでいるか
  openProjects: [], // 左の一覧で開いておくプロジェクトのID
};

const BUSY = ["EPERM", "EBUSY", "EACCES"];

/** Windowsでは、ウイルス対策ソフトなどが一時的にファイルをつかんでいることがあるため、少し待ってやり直す。 */
async function patiently(task) {
  for (let i = 0; ; i++) {
    try {
      return await task();
    } catch (error) {
      if (i >= 10 || !BUSY.includes(error.code)) throw error;
      await new Promise((resolve) => { setTimeout(resolve, 200); });
    }
  }
}

export const move = (from, to) => patiently(() => fs.rename(from, to));

/** 途中で失敗しても、元のファイルを残す。flush は、直後に電源が切れても中身が空にならないようにするため。 */
export async function writeAtomic(file, data) {
  const tmp = `${file}.tmp`;
  try {
    await fs.writeFile(tmp, data, { encoding: "utf8", flush: true });
    await move(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error.code === "ENOSPC" ? new Error("ドライブの空き容量が足りません") : error;
  }
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * JSONのファイルを読む。なければ fallback。中身が壊れていたら、.broken に移して fallback にする。次に保存したとき、壊れた中身を上書きして消さないため。
 * 読めない理由がほかにあるときは失敗させる。空とみなして保存すると、元の内容が消えるため。
 */
async function readData(file, fallback, isValid) {
  const text = await patiently(() => fs.readFile(file, "utf8")).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (text === null) return fallback;
  try {
    const value = JSON.parse(text);
    if (isValid(value)) return value;
  } catch { /* 下で移す */ }
  await move(file, `${file}.broken`).catch(() => {});
  return fallback;
}

const CHOICES = { theme: ["system", "light", "dark"], gpu: ["auto", "cpu"], fontSize: ["small", "medium", "large"], voiceDevice: ["auto", "cpu"], talkPause: ["short", "medium", "long"] };

/** 保存された設定のうち、使える項目だけを返す。種類が元の設定と違うものは除く。 */
export function usableSettings(saved) {
  return Object.fromEntries(Object.entries(DEFAULT_SETTINGS).filter(([key, initial]) => {
    const value = saved[key];
    if (CHOICES[key]) return CHOICES[key].includes(value);
    if (initial === null) return value === null || typeof value === "string";
    return typeof value === typeof initial && value !== null && Array.isArray(value) === Array.isArray(initial);
  }).map(([key]) => [key, saved[key]]));
}

/** 読み込んだ会話を、画面が扱える形にそろえる。会話として読めなければ失敗する。 */
function cleanChat(chat) {
  if (!isObject(chat) || !ID_PATTERN.test(chat.id) || !Array.isArray(chat.messages)) throw new Error("会話を読み込めませんでした");
  if (typeof chat.title !== "string" || !chat.title.trim()) chat.title = "無題";
  if (typeof chat.updatedAt !== "number") chat.updatedAt = 0;
  chat.messages = chat.messages.filter(isObject);
  for (const message of chat.messages) {
    if (typeof message.content !== "string") message.content = message.content == null ? "" : String(message.content);
    for (const key of ["tools", "attachments", "remembered"]) if (key in message && !(Array.isArray(message[key]) && message[key].every(isObject))) delete message[key];
    if ("voice" in message && !(isObject(message.voice) && typeof message.voice.request === "string")) delete message.voice;
    if ("talkTimes" in message && !(isObject(message.talkTimes) && ["total", "hear", "write", "voice", "decide"].every((key) => Number.isFinite(message.talkTimes[key])))) delete message.talkTimes;
    if ("createdAt" in message && !Number.isFinite(message.createdAt)) delete message.createdAt;
  }
  return chat;
}

export class Store {
  #queue = Promise.resolve();

  constructor(root) {
    this.root = root;
    this.chatsDir = path.join(root, "chats");
    this.projectsDir = path.join(root, "projects");
    this.charactersDir = path.join(root, "characters");
    this.modelsDir = path.join(root, "models");
    this.imagesDir = path.join(root, "images");
    this.voicesDir = path.join(root, "voices");
    this.samplesDir = path.join(root, "samples");
    this.keptVoices = new Set(); // 会話の中で案として出し、まだ決めていない声。アプリを閉じるまで残す
    this.settingsFile = path.join(root, "settings.json");
    this.foldersFile = path.join(root, "folders.json");
    this.memoryFile = path.join(root, "memory.json");
    this.browserFile = path.join(root, "browser.json");
    this.windowFile = path.join(root, "window.json");
    this.draftsFile = path.join(root, "drafts.json");
    this.favoritesFile = path.join(root, "favorites.json");
  }

  async init() {
    await fs.mkdir(this.chatsDir, { recursive: true });
    await fs.mkdir(this.projectsDir, { recursive: true });
    await fs.mkdir(this.charactersDir, { recursive: true });
    await fs.mkdir(this.modelsDir, { recursive: true });
    await this.#migrateFolder();
  }

  /** 0.4以前は、全チャット共通の作業フォルダを設定に持っていた。それまでのチャットに引き継ぐ。 */
  async #migrateFolder() {
    const raw = await readData(this.settingsFile, {}, isObject).catch(() => ({}));
    if (!raw.workFolder) return;
    const folders = await this.chatFolders();
    for (const { id } of await this.listChats()) folders[id] ??= raw.workFolder;
    await writeAtomic(this.foldersFile, JSON.stringify(folders));
    await this.saveSettings({}); // 使わなくなった項目は保存し直すと消える
  }

  // 同じファイルへの書き込みが重ならないよう直列化する
  #enqueue(task) {
    const run = this.#queue.then(task);
    this.#queue = run.catch(() => {});
    return run;
  }

  /** ほかの読み書きが終わってから task を行い、その間はほかの書き込みを待たせる。 */
  exclusively(task) { return this.#enqueue(task); }

  #idPath(dir, id) {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) throw new Error("不正なIDです");
    return path.join(dir, `${id}.json`);
  }

  #chatPath(id) { return this.#idPath(this.chatsDir, id); }

  #projectPath(id) { return this.#idPath(this.projectsDir, id); }

  async #readSettings() {
    return { ...DEFAULT_SETTINGS, ...usableSettings(await readData(this.settingsFile, {}, isObject)) };
  }

  getSettings() {
    return this.#readSettings().catch(() => ({ ...DEFAULT_SETTINGS }));
  }

  saveSettings(patch) {
    return this.#enqueue(async () => {
      const current = await this.#readSettings();
      const next = Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((key) => [key, key in patch ? patch[key] : current[key]]));
      await writeAtomic(this.settingsFile, JSON.stringify(next, null, 2));
      return next;
    });
  }

  /** すべてのチャットを読み、convert の結果を並べる。 */
  async #mapChats(convert) {
    const names = (await fs.readdir(this.chatsDir)).filter((n) => n.endsWith(".json"));
    const results = await Promise.all(names.map(async (name) => {
      try {
        return convert(await this.getChat(name.slice(0, -".json".length)));
      } catch {
        return null; // 壊れたファイルは一覧に出さない（削除もしない）
      }
    }));
    return results.filter(Boolean);
  }

  async listChats() {
    const chats = await this.#mapChats((chat) => ({
      id: chat.id, title: chat.title, updatedAt: chat.updatedAt, projectId: chat.projectId ?? null, characterId: chat.characterId ?? null, kind: chatKind(chat),
      text: chat.messages.map((m) => m.content).join("\n").toLowerCase(),
    }));
    return chats.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** 作った画像を、新しい順に並べる。index は、チャットの中で何番目のメッセージか。 */
  async listImages() {
    const sizes = new Map(await Promise.all((await fs.readdir(this.imagesDir).catch(() => [])).map(async (name) => [name, await fs.stat(path.join(this.imagesDir, name)).then((stat) => stat.size, () => 0)])));
    const images = await this.#mapChats((chat) => chat.messages.flatMap(({ image, createdAt }, index) => (IMAGE_PATTERN.test(image?.file)
      ? [{ file: image.file, width: image.width, height: image.height, prompt: image.prompt ?? "", createdAt: createdAt ?? 0, chatId: chat.id, title: chat.title, index, size: sizes.get(image.file) ?? 0 }]
      : [])));
    return images.flat().sort((a, b) => b.createdAt - a.createdAt);
  }

  async getChat(id) {
    const chat = cleanChat(JSON.parse(await fs.readFile(this.#chatPath(id), "utf8")));
    if (chat.id !== id) throw new Error("会話を読み込めませんでした");
    return chat;
  }

  /** どれかの会話に出てくる画像の名前。読めない会話の分も、文字のまま拾う。 */
  async usedImages() {
    const names = (await fs.readdir(this.chatsDir)).filter((n) => n.endsWith(".json"));
    const texts = await Promise.all(names.map((name) => fs.readFile(path.join(this.chatsDir, name), "utf8")));
    return new Set(texts.flatMap((text) => text.match(/[0-9a-f-]{36}\.png/g) ?? []));
  }

  saveChat(chat) {
    const file = this.#chatPath(chat?.id);
    return this.#enqueue(async () => {
      const before = await this.getChat(chat.id).catch(() => null);
      await writeAtomic(file, JSON.stringify(chat));
      const kept = new Set(imagesOf(chat));
      await this.#removeImages(imagesOf(before).filter((image) => !kept.has(image)));
    });
  }

  /** 会話ごとの、書きかけの文章。{ 会話のIDか、新しい会話の印: 文章 } */
  async getDrafts() {
    const drafts = await readData(this.draftsFile, {}, isObject).catch(() => ({}));
    return Object.fromEntries(Object.entries(drafts).filter(([, text]) => typeof text === "string"));
  }

  saveDrafts(drafts) {
    return this.#enqueue(() => writeAtomic(this.draftsFile, JSON.stringify(drafts)));
  }

  /** 最後に使ったウィンドウの大きさと位置。{ x, y, width, height, maximized }。まだなければ null */
  getWindow() {
    return readData(this.windowFile, null, (saved) => isObject(saved) && ["x", "y", "width", "height"].every((key) => Number.isInteger(saved[key]))).catch(() => null);
  }

  saveWindow(place) {
    return this.#enqueue(() => writeAtomic(this.windowFile, JSON.stringify(place)));
  }

  async #removeImages(files) {
    for (const file of files) await fs.rm(this.imagePath(file), { force: true });
  }

  /** 会話の中で作った画像の場所。 */
  imagePath(file) {
    if (!IMAGE_PATTERN.test(file)) throw new Error("不正な画像の名前です");
    return path.join(this.imagesDir, file);
  }

  deleteChat(id) {
    const file = this.#chatPath(id);
    return this.#enqueue(async () => {
      const images = imagesOf(await this.getChat(id).catch(() => null));
      await fs.rm(file, { force: true });
      await this.#removeImages(images);
      const browser = await this.#browserChats();
      if (id in browser) {
        delete browser[id];
        await writeAtomic(this.browserFile, JSON.stringify(browser));
      }
      const folders = await this.chatFolders();
      if (!(id in folders)) return;
      delete folders[id];
      await writeAtomic(this.foldersFile, JSON.stringify(folders));
    });
  }

  /**
   * チャットごとの作業フォルダ。{ チャットID: パスの配列 }。空なら使わず、項目がなければプロジェクトの設定に従う。
   * 0.11.0までは、配列ではなく、パス1つか null だった。
   * チャットの本文は画面側が丸ごと保存するため、画面側から書き換えられないよう別のファイルに分ける。
   */
  async chatFolders() {
    return readData(this.foldersFile, {}, isObject);
  }

  /** paths が undefined なら、プロジェクトの設定に従う状態に戻す。 */
  setChatFolders(id, paths) {
    this.#chatPath(id); // IDの検証
    return this.#enqueue(async () => {
      const folders = await this.chatFolders();
      if (paths === undefined) delete folders[id];
      else folders[id] = paths;
      await writeAtomic(this.foldersFile, JSON.stringify(folders));
    });
  }

  setProjectFolders(id, paths) {
    return this.#changeProject(id, (project) => { project.folders = paths; });
  }

  /** 実際に使う作業フォルダと、それがどこで設定されたか。 */
  async getFolders({ chatId, projectId }) {
    const projectPaths = projectId ? (await this.getProject(projectId)).folders : [];
    const folders = await this.chatFolders();
    const own = Boolean(chatId && Object.hasOwn(folders, chatId));
    return { paths: own ? toPaths(folders[chatId]) : projectPaths, own, projectPaths };
  }

  /** チャットごとの、ブラウザ操作を使うか（on）と、AIに使うことを許可したサイト（sites）。作業フォルダと同じ理由で、会話とは別のファイルに分ける。 */
  async #browserChats() {
    return readData(this.browserFile, {}, isObject);
  }

  async getBrowser(id) {
    const { on = false, sites = [] } = (await this.#browserChats())[id] ?? {};
    return { on, sites };
  }

  #changeBrowser(id, change) {
    this.#chatPath(id); // IDの検証
    return this.#enqueue(async () => {
      const chats = await this.#browserChats();
      const { on = false, sites = [] } = chats[id] ?? {};
      chats[id] = change({ on, sites });
      await writeAtomic(this.browserFile, JSON.stringify(chats));
    });
  }

  setBrowser(id, on) {
    return this.#changeBrowser(id, ({ sites }) => ({ on, sites }));
  }

  allowSite(id, site) {
    return this.#changeBrowser(id, ({ on, sites }) => ({ on, sites: [...new Set([...sites, site])] }));
  }

  /** 一覧には参考ファイルの本文を含めない。 */
  async listProjects() {
    const names = (await fs.readdir(this.projectsDir)).filter((n) => n.endsWith(".json"));
    const projects = await Promise.all(names.map(async (name) => {
      try {
        const { files, ...rest } = JSON.parse(await fs.readFile(path.join(this.projectsDir, name), "utf8"));
        return { ...withFolders(rest), files: files.map((f) => ({ name: f.name, length: f.text.length })) };
      } catch {
        return null;
      }
    }));
    return projects.filter(Boolean).sort((a, b) => b.createdAt - a.createdAt);
  }

  async getProject(id) {
    const file = this.#projectPath(id);
    try {
      return withFolders(JSON.parse(await fs.readFile(file, "utf8")));
    } catch {
      throw new Error("プロジェクトを読み込めませんでした");
    }
  }

  createProject({ id, name }) {
    const file = this.#projectPath(id);
    const project = { id, name: String(name), instructions: "", files: [], createdAt: Date.now() };
    return this.#enqueue(() => writeAtomic(file, JSON.stringify(project)));
  }

  /** change は読み込んだプロジェクトを直接書き換える。 */
  #changeProject(id, change) {
    const file = this.#projectPath(id);
    return this.#enqueue(async () => {
      const project = await this.getProject(id);
      change(project);
      await writeAtomic(file, JSON.stringify(project));
    });
  }

  updateProject({ id, name, instructions }) {
    return this.#changeProject(id, (project) => {
      if (name !== undefined) project.name = String(name);
      if (instructions !== undefined) project.instructions = String(instructions);
    });
  }

  /** 同じ名前のファイルは新しい内容に置き換える。 */
  addProjectFiles(id, files) {
    return this.#changeProject(id, (project) => {
      const names = new Set(files.map((f) => f.name));
      project.files = [...project.files.filter((f) => !names.has(f.name)), ...files];
      if (project.files.length > MAX_PROJECT_FILES) throw new Error(`参考ファイルは${MAX_PROJECT_FILES}件までです`);
    });
  }

  removeProjectFile(id, name) {
    return this.#changeProject(id, (project) => { project.files = project.files.filter((f) => f.name !== name); });
  }

  /** 会話は消さない。所属先のなくなった会話は、画面側で通常の会話として扱う。 */
  deleteProject(id) {
    const file = this.#projectPath(id);
    return this.#enqueue(() => fs.rm(file, { force: true })).then(() => this.#dropMemories((item) => item.projectId === id));
  }

  /** 作った順に並べる。 */
  async listCharacters() {
    const names = (await fs.readdir(this.charactersDir)).filter((n) => n.endsWith(".json"));
    const characters = await Promise.all(names.map((name) => this.getCharacter(name.slice(0, -5)).catch(() => null))); // 壊れたファイルは一覧に出さない
    return characters.filter(Boolean).sort((a, b) => a.createdAt - b.createdAt);
  }

  async getCharacter(id) {
    const character = JSON.parse(await fs.readFile(this.#idPath(this.charactersDir, id), "utf8"));
    if (typeof character?.name !== "string") throw new Error("キャラクターを読み込めませんでした");
    return { ...character, id };
  }

  /** 新しく作るときと、書き換えるときの両方で使う。 */
  saveCharacter({ id, ...value }) {
    const file = this.#idPath(this.charactersDir, id);
    const character = { id, ...cleanCharacter(value) };
    return this.#enqueue(async () => {
      const before = await this.getCharacter(id).catch(() => null);
      await writeAtomic(file, JSON.stringify({ ...character, createdAt: before?.createdAt ?? Date.now() }));
      await this.#removeUnusedVoices();
    });
  }

  /** 声のファイルの場所。 */
  voicePath(file) {
    if (!VOICE_PATTERN.test(file)) throw new Error("不正な声の名前です");
    return path.join(this.voicesDir, file);
  }

  /** 声の素材のファイルの場所。 */
  samplePath(file) {
    if (!SAMPLE_PATTERN.test(file)) throw new Error("不正な素材の名前です");
    return path.join(this.samplesDir, file);
  }

  /** どのキャラクターも使っていない声と素材を消す。読めないキャラクターの分も、文字のまま拾って残す。 */
  async #removeUnusedVoices() {
    const names = (await fs.readdir(this.charactersDir)).filter((n) => /\.json(?:\.broken)?$/.test(n));
    const texts = await Promise.all(names.map((name) => fs.readFile(path.join(this.charactersDir, name), "utf8")));
    const used = new Set([...this.keptVoices, ...texts.flatMap((text) => text.match(/[0-9a-f-]{36}\.(?:gguf|wav)/g) ?? [])]);
    for (const dir of [this.voicesDir, this.samplesDir]) {
      for (const name of await fs.readdir(dir).catch(() => [])) if (!used.has(name)) await fs.rm(path.join(dir, name), { force: true });
    }
  }

  /** 試しただけで、保存しなかった声と素材を消す。 */
  removeUnusedVoices() { return this.#enqueue(() => this.#removeUnusedVoices()); }

  /** 会話は消さない。キャラクターのなくなった会話は、「なし」として扱う。 */
  deleteCharacter(id) {
    const file = this.#idPath(this.charactersDir, id);
    return this.#enqueue(async () => {
      await fs.rm(file, { force: true });
      await this.#removeUnusedVoices();
    }).then(() => this.#dropMemories((item) => item.characterId === id));
  }

  /**
   * 好みや決まりごと。[{ id, text, field, projectId, characterId }]
   * field は、記入欄の項目（MEMORY_FIELDS）。projectId か characterId があれば、その中だけで使う。
   */
  async listMemories() {
    return readData(this.memoryFile, [], (items) => Array.isArray(items) && items.every((item) => typeof item?.id === "string" && typeof item.text === "string"));
  }

  /** change は今の一覧を受け取り、新しい一覧を返す。 */
  #changeMemories(change) {
    return this.#enqueue(async () => {
      const items = change(await this.listMemories());
      await writeAtomic(this.memoryFile, JSON.stringify(items, null, 2));
    });
  }

  /** 同じ範囲に同じ内容か、同じ記入欄の項目がすでにあれば、増やさずにそれを返す（added が false）。 */
  async addMemory({ text, field, ...scope }) {
    if (field && !Object.hasOwn(MEMORY_FIELDS, field)) throw new Error("不明な項目です");
    const item = { id: randomUUID(), text: cleanMemory(text), ...(field ? { field } : cleanScope(scope)) };
    let existing;
    await this.#changeMemories((items) => {
      existing = items.find((other) => (field ? other.field === field : !other.field && other.text === item.text && sameScope(other, item)));
      if (existing) return items;
      const next = [...items, item];
      checkMemorySize(next);
      return next;
    });
    return { item: existing ?? item, added: !existing };
  }

  /** 記入欄の項目を書き換える。空なら消す。 */
  setMemoryField({ field, text }) {
    if (!Object.hasOwn(MEMORY_FIELDS, field)) throw new Error("不明な項目です");
    const value = String(text ?? "").trim() && cleanMemory(text);
    return this.#changeMemories((items) => {
      const before = items.find((item) => item.field === field);
      const next = !value ? items.filter((item) => item !== before) : before ? items.map((item) => (item === before ? { ...item, text: value } : item)) : [...items, { id: randomUUID(), field, text: value }];
      checkMemorySize(next);
      return next;
    });
  }

  async #dropMemories(matches) {
    if ((await this.listMemories()).some(matches)) await this.#changeMemories((items) => items.filter((item) => !matches(item)));
  }

  /** 内容と、使う範囲を書き換える。 */
  async updateMemory({ id, text: value, ...scope }) {
    const text = cleanMemory(value);
    const place = cleanScope(scope);
    await this.#changeMemories((items) => {
      const next = items.map((item) => (item.id === id ? { id, text, ...(item.field ? { field: item.field } : place) } : item));
      checkMemorySize(next);
      return next;
    });
  }

  deleteMemory(id) {
    return this.#changeMemories((items) => items.filter((item) => item.id !== id));
  }

  clearMemories() {
    return this.#changeMemories(() => []);
  }

  /** よく使う画像の指示。新しい順。[{ id, name, text, negative, modelId }]。negative（入れたくないもの）と modelId は、標準から変えたときだけ */
  async listFavorites() {
    return readData(this.favoritesFile, [], (items) => Array.isArray(items) && items.every((item) => typeof item?.id === "string" && typeof item.text === "string"));
  }

  #changeFavorites(change) {
    return this.#enqueue(async () => {
      const items = change(await this.listFavorites());
      checkFavoriteCount(items);
      await writeAtomic(this.favoritesFile, JSON.stringify(items, null, 2));
    });
  }

  /** id を省くと新しく加える。同じ指示と「入れたくないもの」がすでにあれば、増やさない。 */
  saveFavorite({ id, ...value }) {
    const favorite = cleanFavorite(value);
    return this.#changeFavorites((items) => {
      if (id) return items.map((item) => (item.id === id ? { id, ...favorite } : item));
      return items.some(({ text, negative }) => text === favorite.text && negative === favorite.negative) ? items : [{ id: randomUUID(), ...favorite }, ...items];
    });
  }

  deleteFavorite(id) {
    return this.#changeFavorites((items) => items.filter((item) => item.id !== id));
  }

  modelPath(file) {
    if (typeof file !== "string" || path.basename(file) !== file || file.includes("\\") || !/\.gguf$/i.test(file)) {
      throw new Error("不正なモデル名です");
    }
    return path.join(this.modelsDir, file);
  }

  async listModels() {
    const names = (await fs.readdir(this.modelsDir)).filter((n) => /\.gguf$/i.test(n));
    // 分割モデルは先頭のファイルだけを表示する
    const heads = names.filter((n) => !/-\d{5}-of-\d{5}\.gguf$/i.test(n) || /-00001-of-\d{5}\.gguf$/i.test(n));
    return Promise.all(heads.map(async (file) => ({
      file, size: (await fs.stat(path.join(this.modelsDir, file))).size,
    })));
  }
}
