// GitHubの installer ブランチから新しい版を探し、ダウンロードして確かめる。
import fs from "node:fs/promises";
import path from "node:path";
import { fetchFile } from "./fetch-file.js";

const REPO = "litaire/local-ai-chat";
const MANIFEST_URL = `https://raw.githubusercontent.com/${REPO}/installer/update.json`;
const LFS_URL = `https://github.com/${REPO}.git/info/lfs/objects/batch`;
const CHECK_TIMEOUT_MS = 20000;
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
    const batch = await this.#request(LFS_URL, {
      method: "POST",
      headers: { Accept: "application/vnd.git-lfs+json", "Content-Type": "application/vnd.git-lfs+json" },
      body: JSON.stringify({ operation: "download", transfers: ["basic"], objects: [{ oid: sha256, size }] }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
    });
    const { href, header } = (await batch.json().catch(() => null))?.objects?.[0]?.actions?.download ?? {};
    if (!href?.startsWith("https://")) throw new Error("更新ファイルが見つかりませんでした。GitHubの通信量の上限に達している可能性があります。");

    const file = path.join(this.dir, `LocalAIChat-Setup-${version}.exe`);
    try {
      return await fetchFile({ fetch: this.fetch, url: href, headers: header, file, size, sha256, signal, onProgress: (received) => onProgress(received / size) });
    } catch (error) {
      await this.clean();
      throw error;
    }
  }

  /** 前回の更新で使ったインストーラーを消す。 */
  clean() {
    return fs.rm(this.dir, { recursive: true, force: true }).catch(() => {});
  }
}
