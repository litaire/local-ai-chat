// 画像や声のモデルの、ファイルの管理。
import fs from "node:fs/promises";
import path from "node:path";
import { fetchFile } from "./fetch-file.js";

/** いくつかのファイルでできたモデルの、一覧、ダウンロード、削除。同じ名前のファイルは、モデルの間で共用する。 */
export class ModelFiles {
  #downloading = null;

  constructor({ fetch, modelsDir, models }) {
    Object.assign(this, { fetch, modelsDir, models });
  }

  get downloading() { return this.#downloading !== null; }

  path(file) { return path.join(this.modelsDir, file.name); }

  find(id) {
    const model = this.models.find((m) => m.id === id);
    if (!model) throw new Error("不明なモデルです");
    return model;
  }

  /** 画面に出す一覧。remaining は、共用のファイルなど、すでにある分を除いてこれから受け取る大きさ。 */
  async list() {
    return Promise.all(this.models.map(async ({ id, name, description, license, licenseUrl, terms, files, negative }) => {
      const has = await Promise.all(files.map((file) => this.#has(file)));
      return {
        id, name, description, license, licenseUrl, terms, negative, installed: has.every(Boolean),
        size: files.reduce((sum, file) => sum + file.size, 0), remaining: files.reduce((sum, file, i) => sum + (has[i] ? 0 : file.size), 0),
      };
    }));
  }

  #has(file) {
    return fs.stat(this.path(file)).then((stat) => stat.size === file.size, () => false);
  }

  async isInstalled(id) {
    return (await Promise.all(this.find(id).files.map((file) => this.#has(file)))).every(Boolean);
  }

  /** 足りないファイルを順に受け取る。中止しても、次は続きから受け取る。onProgress には、受け取った量と全体の量を渡す。 */
  async download(id, onProgress) {
    const { files } = this.find(id);
    if (this.#downloading) throw new Error("ほかのモデルをダウンロード中です。終わってから試してください");
    const controller = new AbortController();
    this.#downloading = controller;
    const total = files.reduce((sum, file) => sum + file.size, 0);
    let done = 0;
    try {
      for (const file of files) {
        if (!await this.#has(file)) {
          await fetchFile({ ...file, fetch: this.fetch, file: this.path(file), signal: controller.signal, onProgress: (received) => onProgress(done + received, total) });
        }
        done += file.size;
      }
      return {};
    } catch (error) {
      if (controller.signal.aborted) return { cancelled: true };
      throw error;
    } finally {
      this.#downloading = null;
    }
  }

  cancelDownload() { this.#downloading?.abort(); }

  /** ほかのダウンロード済みのモデルが使うファイルは残す。 */
  async remove(id) {
    if (this.#downloading) throw new Error("ダウンロード中は削除できません");
    const { files } = this.find(id);
    const kept = new Set();
    for (const other of this.models) if (other.id !== id && await this.isInstalled(other.id)) other.files.forEach(({ name }) => kept.add(name));
    for (const file of files.filter(({ name }) => !kept.has(name))) {
      await fs.rm(this.path(file), { force: true });
      await fs.rm(`${this.path(file)}.part`, { force: true });
    }
  }
}
