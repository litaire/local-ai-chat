/** 話し声だけを取り出すプロセスの管理。一度に1つだけ動かす。fork は新しいプロセスを作る関数。 */
export class Separator {
  #fork;
  #cancel = null;

  constructor(fork) {
    this.#fork = fork;
  }

  /** pcm（16ビット、1チャンネルのバイト列）を渡すと、同じ長さの話し声を返す。やめたときは null。 */
  run({ model, pcm, rate, onProgress }) {
    if (this.#cancel) throw new Error("BGMを取り除いている途中です");
    const child = this.#fork();
    return new Promise((resolve, reject) => {
      const finish = (settle, value) => {
        this.#cancel = null;
        child.off("message", onMessage);
        child.off("exit", onExit);
        child.kill();
        settle(value);
      };
      const onMessage = (message) => {
        if (message.error) finish(reject, new Error(`BGMを取り除けませんでした: ${message.error}`));
        else if (message.pcm) finish(resolve, message.pcm);
        else onProgress(message.progress);
      };
      const onExit = () => finish(reject, new Error("BGMを取り除けませんでした。メモリが足りない可能性があります。ほかのアプリを閉じるか、範囲を短くしてお試しください"));
      this.#cancel = () => finish(resolve, null);
      child.on("message", onMessage);
      child.on("exit", onExit);
      child.postMessage({ model, pcm, rate });
    });
  }

  cancel() {
    this.#cancel?.();
  }
}
