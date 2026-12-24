import { utilityProcess } from "electron";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

/** 推論プロセスの起動・再起動と、呼び出しの対応付けを行う。 */
export class Engine extends EventEmitter {
  #child = null;
  #calls = new Map();
  #nextId = 1;

  #ensureChild() {
    if (this.#child) return this.#child;
    const child = utilityProcess.fork(fileURLToPath(new URL("./worker.js", import.meta.url)), [], { serviceName: "llm-engine" });
    this.#child = child;
    child.on("message", (message) => {
      if (message.type !== "result") return this.emit("event", message);
      const call = this.#calls.get(message.callId);
      this.#calls.delete(message.callId);
      if (message.error) call?.reject(new Error(message.error));
      else call?.resolve(message.value);
    });
    child.on("exit", () => {
      if (this.#child === child) this.#child = null;
      this.emit("stopped");
      const error = new Error("AIエンジンが停止しました。メモリ不足の可能性があります。小さいモデルを選ぶか、設定でコンテキスト長を減らしてください。");
      for (const call of this.#calls.values()) call.reject(error);
      this.#calls.clear();
    });
    return child;
  }

  call(method, params) {
    const child = this.#ensureChild();
    const callId = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#calls.set(callId, { resolve, reject });
      child.postMessage({ callId, method, params });
    });
  }

  dispose() {
    this.#child?.kill();
  }
}
