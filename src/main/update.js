// GitHubの installer ブランチから新しい版を探し、ダウンロードして確かめる。
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const REPO = "litaire/local-ai-chat";
const MANIFEST_URL = `https://raw.githubusercontent.com/${REPO}/installer/update.json`;
const LFS_URL = `https://github.com/${REPO}.git/info/lfs/objects/batch`;
const CHECK_TIMEOUT_MS = 20000;
const STALL_TIMEOUT_MS = 60000;
const MAX_BYTES = 1024 ** 3;
const VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** a が b より新しい版か。 */
export function isNewer(a, b) {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  const index = left.findIndex((n, i) => n !== right[i]);
  return index >= 0 && left[index] > right[index];
}

export function parseManifest(data) {
  const { version, sha256, size, notes } = data ?? {};
  if (!VERSION_PATTERN.test(version) || !/^[0-9a-f]{64}$/.test(sha256) || !Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES) {
    throw new Error("更新の情報を読み取れませんでした");
  }
  return { version, sha256, size, notes: Array.isArray(notes) ? notes.map(String).slice(0, 20) : [] };
}

function assertOk(response) {
  if (response.ok) return;
  if (response.status === 404) throw new Error("更新の配布場所が見つかりません。リポジトリが公開されているか確認してください。");
  throw new Error(`GitHubから応答を受け取れませんでした（${response.status}）。時間をおいて試してください。`);
}

export class Updater {
  constructor({ fetch, dir }) {
    this.fetch = fetch;
    this.dir = dir;
  }

  async #request(url, options) {
    const response = await this.fetch(url, options).catch((error) => {
      if (options.signal?.aborted) throw error;
      throw new Error("GitHubに接続できませんでした。インターネット接続を確認してください。");
    });
    assertOk(response);
    return response;
  }

  /** 公開されている最新版の情報を返す。 */
  async latest() {
    const response = await this.#request(MANIFEST_URL, {
      cache: "no-store",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    return parseManifest(await response.json().catch(() => null));
  }

  /** インストーラーを保存し、内容が配布したものと一致したときだけ、その場所を返す。 */
  async download({ version, sha256, size }, { signal, onProgress }) {
    await this.clean();
    await fs.mkdir(this.dir, { recursive: true });
    const batch = await this.#request(LFS_URL, {
      method: "POST",
      headers: { Accept: "application/vnd.git-lfs+json", "Content-Type": "application/vnd.git-lfs+json" },
      body: JSON.stringify({ operation: "download", transfers: ["basic"], objects: [{ oid: sha256, size }] }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
    });
    const { href, header } = (await batch.json().catch(() => null))?.objects?.[0]?.actions?.download ?? {};
    if (!href?.startsWith("https://")) throw new Error("更新ファイルが見つかりませんでした。GitHubの通信量の上限に達している可能性があります。");

    const file = path.join(this.dir, `LocalAIChat-Setup-${version}.exe`);
    const part = `${file}.part`;
    const stalled = new AbortController();
    let timer;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stalled.abort(), STALL_TIMEOUT_MS);
    };
    try {
      alive();
      const both = AbortSignal.any([signal, stalled.signal]);
      const response = await this.#request(href, { headers: header ?? {}, signal: both });
      const hash = createHash("sha256");
      let received = 0;
      const verify = new Transform({
        transform(chunk, _encoding, done) {
          alive();
          received += chunk.length;
          if (received > size) return done(new Error("更新ファイルの大きさが違います"));
          hash.update(chunk);
          onProgress(received / size);
          done(null, chunk);
        },
      });
      await pipeline(response.body, verify, createWriteStream(part), { signal: both });
      if (received !== size || hash.digest("hex") !== sha256) throw new Error("更新ファイルが壊れています。もう一度試してください。");
      await fs.rename(part, file);
      return file;
    } catch (error) {
      await fs.rm(part, { force: true }).catch(() => {});
      if (stalled.signal.aborted) throw new Error("通信が止まったため中断しました。もう一度試してください。");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 前回の更新で使ったインストーラーを消す。 */
  clean() {
    return fs.rm(this.dir, { recursive: true, force: true }).catch(() => {});
  }
}
