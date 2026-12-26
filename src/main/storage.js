// アプリが使っている容量を調べ、いらないファイルを消す。
import fs from "node:fs/promises";
import path from "node:path";

/** フォルダの中（下の階層も含む）の合計。なければ 0。 */
export async function sizeOf(target) {
  const stat = await fs.lstat(target).catch(() => null);
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.size;
  const names = await fs.readdir(target).catch(() => []);
  return (await Promise.all(names.map((name) => sizeOf(path.join(target, name))))).reduce((sum, size) => sum + size, 0);
}

const list = async (dir) => Promise.all((await fs.readdir(dir).catch(() => [])).map(async (name) => ({ name, size: await sizeOf(path.join(dir, name)) })));
const total = (items) => items.reduce((sum, { size }) => sum + size, 0);

/** 画像のモデルごとの、消したときに空く容量。ほかの入っているモデルと共用するファイルは数えない。 */
export function freedSizes(models, installedIds) {
  const installed = models.filter(({ id }) => installedIds.includes(id));
  return Object.fromEntries(installed.map(({ id, files }) => {
    const shared = new Set(installed.filter((other) => other.id !== id).flatMap((other) => other.files.map(({ name }) => name)));
    return [id, total(files.filter(({ name }) => !shared.has(name)))];
  }));
}

export class Storage {
  constructor({ store, imageMaker, previousDir }) {
    Object.assign(this, { store, imageMaker, previousDir });
  }

  /** どの会話にも残っていない画像。 */
  async #strayImages() {
    const used = new Set((await this.store.listImages()).map(({ file }) => file));
    return (await list(this.store.imagesDir)).filter(({ name }) => !used.has(name));
  }

  /** ダウンロードや取り込みの途中で残ったファイルと、今は使っていないモデルのファイル。 */
  async #leftovers() {
    const { store, imageMaker } = this;
    const known = new Set(imageMaker.models.flatMap(({ files }) => files.map(({ name }) => name)));
    const installed = new Set((await imageMaker.list()).filter((m) => m.installed).map(({ id }) => id));
    const used = new Set(imageMaker.models.filter(({ id }) => installed.has(id)).flatMap(({ files }) => files.map(({ name }) => name)));
    return [
      ...(await list(store.modelsDir)).filter(({ name }) => /\.(?:ipull|importing)$/i.test(name)).map((item) => ({ ...item, dir: store.modelsDir })),
      ...(await list(imageMaker.modelsDir)).filter(({ name }) => !used.has(name) && (known.has(name) || known.has(name.replace(/\.part$/, "")))).map((item) => ({ ...item, dir: imageMaker.modelsDir })),
    ];
  }

  async inspect() {
    const { store, imageMaker } = this;
    const { root } = store;
    const [models, imageModels, images, chats, previous, stray, leftovers, disk] = await Promise.all([
      list(store.modelsDir), list(imageMaker.modelsDir), list(store.imagesDir),
      Promise.all(["chats", "projects", "characters", "memory.json", "favorites.json", "settings.json", "folders.json"].map((name) => sizeOf(path.join(root, name)))),
      sizeOf(this.previousDir), this.#strayImages(), this.#leftovers(), fs.statfs(root).catch(() => null),
    ]);
    const installedIds = (await imageMaker.list()).filter((m) => m.installed).map(({ id }) => id);
    return {
      root, models: total(models), imageModels: total(imageModels), images: total(images), imageCount: images.length,
      chats: chats.reduce((sum, size) => sum + size, 0), previous,
      stray: { count: stray.length, size: total(stray) }, leftovers: { count: leftovers.length, size: total(leftovers) },
      freed: freedSizes(imageMaker.models, installedIds), free: disk && disk.bavail * disk.bsize,
    };
  }

  async removeStrayImages() {
    for (const { name } of await this.#strayImages()) await fs.rm(path.join(this.store.imagesDir, name), { force: true, recursive: true });
  }

  async removeLeftovers() {
    for (const { name, dir } of await this.#leftovers()) await fs.rm(path.join(dir, name), { force: true, recursive: true });
  }
}
