import fs from "node:fs/promises";
import path from "node:path";

const ID_PATTERN = /^[a-zA-Z0-9-]{1,64}$/;

export const DEFAULT_SETTINGS = {
  modelFile: null,
  systemPrompt: "あなたは親切で優秀なAIアシスタントです。ユーザーの言語に合わせて、正確でわかりやすく回答してください。",
  temperature: 0.7,
  contextSize: 8192,
  gpu: "auto",
  thinking: false,
  workFolder: null,
  webSearch: false,
  webExplained: false,
  searchKey: null, // 暗号化したAPIキー
  theme: "system",
};

async function writeAtomic(file, data) {
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, data, "utf8");
  await fs.rename(tmp, file);
}

export class Store {
  #queue = Promise.resolve();

  constructor(root) {
    this.chatsDir = path.join(root, "chats");
    this.modelsDir = path.join(root, "models");
    this.settingsFile = path.join(root, "settings.json");
  }

  async init() {
    await fs.mkdir(this.chatsDir, { recursive: true });
    await fs.mkdir(this.modelsDir, { recursive: true });
  }

  // 同じファイルへの書き込みが重ならないよう直列化する
  #enqueue(task) {
    const run = this.#queue.then(task);
    this.#queue = run.catch(() => {});
    return run;
  }

  #chatPath(id) {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) throw new Error("不正なチャットIDです");
    return path.join(this.chatsDir, `${id}.json`);
  }

  async getSettings() {
    try {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(await fs.readFile(this.settingsFile, "utf8")) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  saveSettings(patch) {
    return this.#enqueue(async () => {
      const next = await this.getSettings();
      for (const key of Object.keys(DEFAULT_SETTINGS)) if (key in patch) next[key] = patch[key];
      await writeAtomic(this.settingsFile, JSON.stringify(next, null, 2));
      return next;
    });
  }

  async listChats() {
    const names = (await fs.readdir(this.chatsDir)).filter((n) => n.endsWith(".json"));
    const chats = await Promise.all(names.map(async (name) => {
      try {
        const chat = JSON.parse(await fs.readFile(path.join(this.chatsDir, name), "utf8"));
        return {
          id: chat.id, title: chat.title, updatedAt: chat.updatedAt,
          text: chat.messages.map((m) => m.content).join("\n").toLowerCase(),
        };
      } catch {
        return null; // 壊れたファイルは一覧に出さない（削除もしない）
      }
    }));
    return chats.filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async getChat(id) {
    return JSON.parse(await fs.readFile(this.#chatPath(id), "utf8"));
  }

  saveChat(chat) {
    const file = this.#chatPath(chat?.id);
    return this.#enqueue(() => writeAtomic(file, JSON.stringify(chat)));
  }

  deleteChat(id) {
    const file = this.#chatPath(id);
    return this.#enqueue(() => fs.rm(file, { force: true }));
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
