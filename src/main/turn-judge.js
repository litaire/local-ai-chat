// 話し終わったかを見分けるプロセスの管理。fork は新しいプロセスを作る関数、model はモデルのファイル。
const TIMEOUT_MS = 1000;

export class TurnJudge {
  #fork;
  #model;
  #child = null;
  #waiting = new Map(); // id -> resolve
  #id = 0;

  constructor({ fork, model }) {
    this.#fork = fork;
    this.#model = model;
  }

  /** 先にモデルを読み込んでおく。 */
  start() {
    if (this.#child) return;
    const child = this.#fork();
    this.#child = child;
    child.on("message", ({ id, done }) => {
      this.#waiting.get(id)?.(done ?? null);
      this.#waiting.delete(id);
    });
    child.on("exit", () => { if (this.#child === child) this.stop(); });
    child.postMessage({ model: this.#model });
  }

  /** 話し終わっている見込み（0〜1）。見分けられなければ null。 */
  judge(pcm) {
    if (!this.#child) return Promise.resolve(null);
    const id = ++this.#id;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        resolve(null);
      }, TIMEOUT_MS);
      this.#waiting.set(id, (done) => {
        clearTimeout(timer);
        resolve(done);
      });
      this.#child.postMessage({ id, model: this.#model, pcm });
    });
  }

  stop() {
    const child = this.#child;
    this.#child = null;
    for (const resolve of this.#waiting.values()) resolve(null);
    this.#waiting.clear();
    child?.kill();
  }
}
