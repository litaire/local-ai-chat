// 文章から画像を作る。計算は stable-diffusion.cpp の sd-cli を別プロセスで動かし、終わればVRAMはすべて空く。
import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { NEW_IMAGE, changeOptions, isChange } from "./image-change.js";
import { IMAGE_MODELS } from "./image-models.js";
import { rejectPrompt } from "./image-prompt.js";
import { ModelFiles } from "./model-files.js";
import { MAX_NEGATIVE } from "./negative.js";

export const IMAGE_SIZES = { square: [1024, 1024], wide: [1344, 768], tall: [768, 1344] };
const MAX_PROMPT = 4000;

/** sd-cli の出力から、進み具合を読み取る。「| 3/8 - 1.20s/it」の形で、読み込みの進捗（MB/s、GB/s）とは単位で見分ける。 */
export function parseStep(text) {
  const last = [...text.matchAll(/\|\s*(\d+)\/(\d+) - +[\d.]+(?:s\/it|it\/s)/g)].at(-1);
  return last ? { step: Number(last[1]), steps: Number(last[2]) } : null;
}

export class ImageMaker extends ModelFiles {
  constructor({ exe, imagesDir, models = IMAGE_MODELS, ...files }) {
    super({ ...files, models });
    Object.assign(this, { exe, imagesDir });
  }

  /** 画像を1枚作り、保存したファイル名などを返す。base（{ file, change }）があれば、その画像を元に描き直す。change は変化の大きさ（%）。device は使うGPUの番号で、null なら sd-cli が専用GPUを優先して選ぶ。negative は、英語などに直した「入れたくないもの」。 */
  async make({ modelId, prompt, negative = "", size, seed = randomInt(2 ** 31), base, gpu, device, signal, onStep }) {
    const text = String(prompt ?? "").trim();
    if (!text) throw new Error("作りたい画像の説明を入力してください");
    if (text.length > MAX_PROMPT) throw new Error(`説明は${MAX_PROMPT}文字までです`);
    if (negative.length > MAX_NEGATIVE * 2) throw new Error("「入れたくないもの」が長すぎます");
    if (!Number.isInteger(seed) || seed < 0) throw new Error("不正なシードです");
    if (base && (!isChange(base.change) || base.change === NEW_IMAGE)) throw new Error("変化の大きさが正しくありません");
    if (!Object.hasOwn(IMAGE_SIZES, size)) throw new Error("不正な画像の大きさです");
    const model = this.find(modelId);
    const { files, options, filter, quality } = model;
    const refused = rejectPrompt(text, filter, "", negative);
    if (refused) throw new Error(refused);
    if (!await this.isInstalled(modelId)) throw new Error("画像を作るモデルがありません。「モデル」からダウンロードしてください。");
    const [width, height] = IMAGE_SIZES[size];
    const file = `${randomUUID()}.png`;
    const output = path.join(this.imagesDir, file);
    await fs.mkdir(this.imagesDir, { recursive: true });
    const { steps, strength } = base ? changeOptions(base.change, model) : model;
    const args = [
      ...files.flatMap((item) => [item.flag, this.path(item)]),
      "--prompt", quality ? `${text}, ${quality}` : text, ...options, ...(model.negative !== null && negative ? ["--negative-prompt", negative] : []), "--steps", String(steps),
      "-W", String(width), "-H", String(height), "--seed", String(seed),
      ...(base ? ["--init-img", base.file, "--strength", String(strength)] : []),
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
