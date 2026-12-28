// おすすめモデル。sizeGB は配布ページ記載のおおよそのサイズ。weakAtSearch は、検索の機能を自分では呼び出せないモデル。
// textTools は、ツールを文章の形で呼び出させるモデル（dolphin.js）。browser は、ブラウザ操作がうまく動くことを確かめたモデル。
// weakAtCharacter は、キャラクターの口調が崩れやすいモデル。exampleTurns は、会話例をやりとりの形でも渡すと、口調が出やすくなるモデル。
// temperature は、そのモデルだけのおすすめの値。warning は、使う前に確認してもらう注意書き。
export const CATALOG = [
  {
    id: "gemma4-e2b", name: "Gemma 4 E2B", tier: "軽量", sizeGB: 2.6, license: "Apache 2.0",
    uri: "hf:unsloth/gemma-4-E2B-it-qat-GGUF:UD-Q4_K_XL",
    description: "メモリ8GBのPCやGPUなしのPC向け。動作が軽い",
  },
  {
    id: "qwen35-4b", name: "Qwen3.5 4B", tier: "標準", sizeGB: 3.0, license: "Apache 2.0",
    uri: "hf:bartowski/Qwen_Qwen3.5-4B-GGUF:Q4_K_M",
    description: "VRAM 6GB前後のPC向け。小さめでも賢い",
  },
  {
    id: "gemma4-e4b", browser: true, name: "Gemma 4 E4B", tier: "標準", sizeGB: 4.2, license: "Apache 2.0",
    uri: "hf:unsloth/gemma-4-E4B-it-qat-GGUF:UD-Q4_K_XL",
    description: "VRAM 8GB、またはメモリ16GBのPC向け。日本語が自然",
  },
  {
    id: "qwen35-9b", browser: true, name: "Qwen3.5 9B", tier: "高性能", sizeGB: 6.2, license: "Apache 2.0",
    uri: "hf:bartowski/Qwen_Qwen3.5-9B-GGUF:Q4_K_M",
    description: "VRAM 10GB以上のPC向け。文章もコードも得意",
  },
  {
    id: "gemma4-12b", browser: true, name: "Gemma 4 12B", tier: "高性能", sizeGB: 6.7, license: "Apache 2.0",
    uri: "hf:unsloth/gemma-4-12b-it-qat-GGUF:UD-Q4_K_XL",
    description: "VRAM 12GB以上のPC向け。日本語の品質と速度のバランスがよい",
  },
  {
    id: "gpt-oss-20b", weakAtCharacter: true, exampleTurns: true, name: "gpt-oss 20B", tier: "最上位", sizeGB: 11.6, license: "Apache 2.0",
    uri: "hf:unsloth/gpt-oss-20b-GGUF:Q4_K_M",
    description: "VRAM 16GB向け。OpenAIの公開モデル。推論や計算が得意",
  },
  {
    id: "gemma4-26b", name: "Gemma 4 26B A4B", tier: "最上位", sizeGB: 14.2, license: "Apache 2.0",
    uri: "hf:unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL",
    description: "VRAM 16GB＋メモリ32GB向け。最も高品質だが、VRAMに収まらない分は遅くなる",
  },
  {
    id: "nemo-aurora", weakAtSearch: true, name: "NemoAurora RP 12B", tier: "創作・ロールプレイ", sizeGB: 7.5, license: "CC BY-NC 4.0（商用利用は不可）",
    licenseUrl: "https://huggingface.co/Aratako/NemoAurora-RP-12B",
    uri: "hf:Aratako/NemoAurora-RP-12B-GGUF:Q4_K_M",
    description: "日本語の物語や、役になりきる会話が得意。VRAM 12GB以上のPC向けで、8GBでは一部がCPUで動いて遅くなる。設定の「回答のランダムさ」は低め（0.3前後）がおすすめ",
  },
  {
    // v1.3は、元のモデルが壊れていて文章にならない（2026-12-25に2つの配布元で確認）
    id: "nemo-rpmax", weakAtSearch: true, weakAtCharacter: true, name: "Mistral Nemo 12B RPMax v1.2", tier: "創作・ロールプレイ", sizeGB: 7.5, license: "Apache 2.0",
    licenseUrl: "https://huggingface.co/ArliAI/Mistral-Nemo-12B-ArliAI-RPMax-v1.2",
    uri: "hf:ArliAI/Mistral-Nemo-12B-ArliAI-RPMax-v1.2-GGUF:Q4_K_M",
    description: "言い回しの繰り返しを減らした、物語や役になりきる会話向け。英語が中心で、日本語も使える。VRAM 12GB以上のPC向けで、8GBでは遅くなる",
  },
  {
    // 個人が変換したファイルなので、中身を確かめた版に固定する
    id: "venice", weakAtSearch: true, name: "Dolphin Mistral 24B Venice Edition", tier: "制限が弱い", sizeGB: 12.8, license: "Apache 2.0",
    licenseUrl: "https://huggingface.co/dphn/Dolphin-Mistral-24B-Venice-Edition",
    uri: "hf:douganger/Dolphin-Mistral-24B-Venice-Edition-1.2-GGUF/Dolphin-Mistral-24B-Venice-Edition-IQ4_XS.gguf#7e247c4f18b38efa0af65983ae7d65cc8a39e371",
    temperature: 0.15, textTools: true,
    warning: "このモデルは制限が弱く、不正確な内容や有害な内容も、断らずに答えることがあります。答えをそのまま信じず、使い方には注意してください。",
    description: "Venice AIで使われてきたモデルのバージョン1.2。断ることが少なく、性格や口調の指示に従いやすい。VRAM 16GBのPC向け。Intel ArcのノートPCなど、VRAMがそれより少ないPCには重く、とても遅いか、動かないことがある",
  },
  {
    // 個人が改造したファイルなので、中身を確かめた版に固定する。同じ作者のheretic-ja-v2は、ツールを呼ばずに「しました」と答えたため入れない
    id: "gemma4-12b-heretic", browser: true, name: "Gemma 4 12B heretic v3", tier: "制限が弱い", sizeGB: 6.7, license: "Apache 2.0",
    licenseUrl: "https://huggingface.co/OS-Software/gemma-4-12B-it-qat-q4_0-uncensored-heretic-v3-GGUF",
    uri: "hf:OS-Software/gemma-4-12B-it-qat-q4_0-uncensored-heretic-v3-GGUF/gemma-4-12B-it-qat-q4_0-uncensored-heretic-v3-Q4_0.gguf#7e1f9bc1a2056f68a3307d88e76e87ee7588bee6",
    warning: "このモデルは、断る反応を弱めた改造版です。不正確な内容や有害な内容も、断らずに答えることがあります。答えをそのまま信じず、使い方には注意してください。",
    description: "Gemma 4 12Bの検閲解除版。断ることが少なく、キャラクターの口調も保ちやすい。ファイル操作とWeb検索も使える。長い説明に外国語が混ざることがある。VRAM 12GB以上のPC向け",
  },
];

const bareName = (file) => file?.replace(/\.gguf$/i, "").replace(/^hf_[^_]+_/, "") ?? "";

const repoName = ({ uri }) => uri.split(/[/:]/)[2].replace(/-GGUF$/, "").toLowerCase();

/** ファイル名に合う、一覧のモデル。改造版の名前は元のモデルの名前で始まるため、いちばん長く合うものを選ぶ。 */
export const findInCatalog = (file) => CATALOG.filter((model) => bareName(file).toLowerCase().startsWith(repoName(model)))
  .sort((a, b) => repoName(b).length - repoName(a).length)[0];

/** 画面に出す、短いモデル名。一覧にあるモデルならその名前、ほかはファイル名から配布者と量子化の種類を除く。 */
export function shortModelName(file) {
  const name = bareName(file);
  return findInCatalog(file)?.name ?? name.replace(/[-._](UD-)?(I?Q\d\w*|BF16|F16)$/i, "");
}

/** 使うモデルでの、回答のランダムさ。おすすめの値を持つモデルでは、ほかのモデルとは別に覚える。 */
export function temperatureFor({ temperature, modelTemperatures, modelFile }) {
  const model = findInCatalog(modelFile);
  return model?.temperature === undefined ? temperature : modelTemperatures[model.id] ?? model.temperature;
}

const GB = 1024 ** 3;

/** PCの性能から、快適に動く見込みのモデルを1つ選ぶ。内蔵GPUの共有メモリ（sharedBytes）はVRAMに数えない。 */
export function recommendModel({ vramBytes = 0, sharedBytes = 0, ramBytes = 0 }) {
  const vram = (vramBytes - sharedBytes) / GB;
  const ram = ramBytes / GB;
  if (vram >= 11) return "gemma4-12b";
  if (vram >= 9.5) return "qwen35-9b";
  if (vram >= 7) return "gemma4-e4b";
  if (vram >= 5) return "qwen35-4b";
  return ram >= 15 ? "gemma4-e4b" : "gemma4-e2b";
}
