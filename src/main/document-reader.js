import { createHash } from "node:crypto";
import path from "node:path";

const TIMEOUT_MS = 60000;
const IDLE_MS = 60000;
const MAX_CACHE_CHARS = 20_000_000;

/** 文書を読むプロセスの管理。1つずつ処理し、同じ内容は読み直さない。fork は新しいプロセスを作る関数。 */
export class DocumentReader {
  #fork;
  #child = null;
  #queue = Promise.resolve();
  #idle = null;
  #cache = new Map(); // 内容のハッシュ -> 文章。古い順
  #cacheChars = 0;
  #nextId = 1;

  constructor(fork, { timeout = TIMEOUT_MS } = {}) {
    this.#fork = fork;
    this.timeout = timeout;
  }

  async read(name, buffer) {
    const key = `${path.extname(name).toLowerCase()} ${createHash("sha256").update(buffer).digest("hex")}`;
    if (this.#cache.has(key)) return this.#cache.get(key);
    const run = this.#queue.then(() => this.#cache.get(key) ?? this.#extract(name, buffer));
    this.#queue = run.catch(() => {});
    const text = await run;
    this.#remember(key, text);
    return text;
  }

  #remember(key, text) {
    if (this.#cache.has(key)) return;
    this.#cache.set(key, text);
    this.#cacheChars += text.length;
    for (const [oldKey, old] of this.#cache) {
      if (this.#cacheChars <= MAX_CACHE_CHARS) break;
      this.#cache.delete(oldKey);
      this.#cacheChars -= old.length;
    }
  }

  #extract(name, buffer) {
    clearTimeout(this.#idle);
    const child = this.#child ??= this.#fork();
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const finish = (settle, value) => {
        clearTimeout(timer);
        child.off("message", onMessage);
        child.off("exit", onExit);
        this.#idle = setTimeout(() => this.dispose(), IDLE_MS);
        this.#idle.unref();
        settle(value);
      };
      const onMessage = (message) => {
        if (message.id !== id) return;
        if (message.error) finish(reject, new Error(message.error));
        else finish(resolve, message.text);
      };
      const onExit = () => {
        if (this.#child === child) this.#child = null;
        finish(reject, new Error("ファイルを読み取れませんでした。壊れているか、大きすぎる可能性があります"));
      };
      const timer = setTimeout(() => {
        this.dispose();
        finish(reject, new Error("読み取りに時間がかかりすぎるため中止しました"));
      }, this.timeout);
      child.on("message", onMessage);
      child.on("exit", onExit);
      child.postMessage({ id, name, bytes: buffer });
    });
  }

  dispose() {
    clearTimeout(this.#idle);
    this.#child?.kill();
    this.#child = null;
  }
}
