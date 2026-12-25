// 文章から画像を作る。計算は stable-diffusion.cpp の sd-cli を別プロセスで動かし、終わればVRAMはすべて空く。
import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fetchFile } from "./fetch-file.js";

const hf = (repo, revision, file) => `https://huggingface.co/${repo}/resolve/${revision}/${file}`;

export const IMAGE_MODEL = {
  name: "Z-Image Turbo", license: "Apache 2.0", steps: 8,
  files: {
    diffusion: {
      name: "z_image_turbo-Q4_K.gguf", size: 3864250304, sha256: "14b375ab4f226bc5378f68f37e899ef3c2242b8541e61e2bc1aff40976086fbd",
      url: hf("leejet/Z-Image-Turbo-GGUF", "c61c0e422dc8b541b7548cf33a4ef8302b0f8085", "z_image_turbo-Q4_K.gguf"),
    },
    text: {
      name: "Qwen3-4B-Q4_K_M.gguf", size: 2497281312, sha256: "f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a",
      url: hf("unsloth/Qwen3-4B-GGUF", "22c9fc8a8c7700b76a1789366280a6a5a1ad1120", "Qwen3-4B-Q4_K_M.gguf"),
    },
    vae: {
      name: "ae.safetensors", size: 335304388, sha256: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
      url: hf("Comfy-Org/z_image_turbo", "6fc90a3b1b653e935a0d175e260736de25b84df5", "split_files/vae/ae.safetensors"),
    },
  },
};
export const IMAGE_SIZES = { square: [1024, 1024], wide: [1344, 768], tall: [768, 1344] };
const MAX_PROMPT = 4000;

/** sd-cli の出力から、進み具合を読み取る。「| 3/8 - 1.20s/it」の形で、読み込みの進捗（MB/s、GB/s）とは単位で見分ける。 */
export function parseStep(text) {
  const last = [...text.matchAll(/\|\s*(\d+)\/(\d+) - +[\d.]+(?:s\/it|it\/s)/g)].at(-1);
  return last ? { step: Number(last[1]), steps: Number(last[2]) } : null;
}

export class ImageMaker {
  #downloading = null;

  constructor({ fetch, exe, modelsDir, imagesDir, model = IMAGE_MODEL }) {
    Object.assign(this, { fetch, exe, modelsDir, imagesDir, model });
  }

  #path(file) { return path.join(this.modelsDir, file.name); }

  get totalSize() { return Object.values(this.model.files).reduce((sum, file) => sum + file.size, 0); }

  #has(file) {
    return fs.stat(this.#path(file)).then((stat) => stat.size === file.size, () => false);
  }

  async isInstalled() {
    return (await Promise.all(Object.values(this.model.files).map((file) => this.#has(file)))).every(Boolean);
  }

  /** 3つのファイルを順に受け取る。中止しても、次は続きから受け取る。 */
  async download(onProgress) {
    if (this.#downloading) throw new Error("すでにダウンロード中です");
    const controller = new AbortController();
    this.#downloading = controller;
    let done = 0;
    try {
      for (const file of Object.values(this.model.files)) {
        if (!await this.#has(file)) {
          await fetchFile({ ...file, fetch: this.fetch, file: this.#path(file), signal: controller.signal, onProgress: (received) => onProgress(done + received) });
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

  async remove() {
    if (this.#downloading) throw new Error("ダウンロード中は削除できません");
    await fs.rm(this.modelsDir, { recursive: true, force: true });
  }

  /** 画像を1枚作り、保存したファイル名などを返す。device は使うGPUの番号で、null なら sd-cli が専用GPUを優先して選ぶ。 */
  async make({ prompt, size, gpu, device, signal, onStep }) {
    const text = String(prompt ?? "").trim();
    if (!text) throw new Error("作りたい画像の説明を入力してください");
    if (text.length > MAX_PROMPT) throw new Error(`説明は${MAX_PROMPT}文字までです`);
    if (!Object.hasOwn(IMAGE_SIZES, size)) throw new Error("不正な画像の大きさです");
    if (!await this.isInstalled()) throw new Error("画像を作るモデルがありません。「モデル」からダウンロードしてください。");
    const [width, height] = IMAGE_SIZES[size];
    const seed = randomInt(2 ** 31);
    const file = `${randomUUID()}.png`;
    const output = path.join(this.imagesDir, file);
    const { diffusion, text: encoder, vae } = this.model.files;
    await fs.mkdir(this.imagesDir, { recursive: true });
    const args = [
      "--diffusion-model", this.#path(diffusion), "--llm", this.#path(encoder), "--vae", this.#path(vae),
      "--prompt", text, "--cfg-scale", "1.0", "--steps", String(this.model.steps),
      "-W", String(width), "-H", String(height), "--seed", String(seed),
      "--disable-image-metadata", "-o", output, ...(gpu === "cpu" ? ["--backend", "cpu"] : []),
    ];
    const startedAt = performance.now();
    try {
      await this.#run(args, { device, signal, onStep });
      await fs.access(output).catch(() => { throw new Error("画像が保存されませんでした"); });
    } catch (error) {
      await fs.rm(output, { force: true });
      throw error;
    }
    return { file, width, height, seed, ms: performance.now() - startedAt };
  }

  #run(args, { device, signal, onStep }) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.exe, args, {
        cwd: path.dirname(this.exe), windowsHide: true, signal, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ...(device !== null && { GGML_VK_VISIBLE_DEVICES: String(device) }) },
      });
      let tail = "";
      const read = (chunk) => {
        tail = (tail + chunk).slice(-4000);
        const step = parseStep(tail);
        if (step) onStep(step);
      };
      child.stdout.setEncoding("utf8").on("data", read);
      child.stderr.setEncoding("utf8").on("data", read);
      child.on("error", (error) => reject(signal.aborted ? error : new Error("画像を作るプログラムを起動できませんでした。セキュリティソフトに止められていないか確認してください。")));
      child.on("close", (code) => {
        if (code === 0) return resolve();
        const reason = tail.split(/[\r\n]+/).filter((line) => /^\[E\]/.test(line)).at(-1)?.slice(4, 200);
        reject(new Error(`画像を作れませんでした。GPUのメモリが足りない場合は、ほかのアプリを閉じて試してください。${reason ? `（${reason}）` : `（終了コード ${code}）`}`));
      });
    });
  }
}
