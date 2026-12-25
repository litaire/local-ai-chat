// おすすめモデル。sizeGB は配布ページ記載のおおよそのサイズ。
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
    id: "gemma4-e4b", name: "Gemma 4 E4B", tier: "標準", sizeGB: 4.2, license: "Apache 2.0",
    uri: "hf:unsloth/gemma-4-E4B-it-qat-GGUF:UD-Q4_K_XL",
    description: "VRAM 8GB、またはメモリ16GBのPC向け。日本語が自然",
  },
  {
    id: "qwen35-9b", name: "Qwen3.5 9B", tier: "高性能", sizeGB: 6.2, license: "Apache 2.0",
    uri: "hf:bartowski/Qwen_Qwen3.5-9B-GGUF:Q4_K_M",
    description: "VRAM 10GB以上のPC向け。文章もコードも得意",
  },
  {
    id: "gemma4-12b", name: "Gemma 4 12B", tier: "高性能", sizeGB: 6.7, license: "Apache 2.0",
    uri: "hf:unsloth/gemma-4-12b-it-qat-GGUF:UD-Q4_K_XL",
    description: "VRAM 12GB以上のPC向け。日本語の品質と速度のバランスがよい",
  },
  {
    id: "gpt-oss-20b", name: "gpt-oss 20B", tier: "最上位", sizeGB: 11.6, license: "Apache 2.0",
    uri: "hf:unsloth/gpt-oss-20b-GGUF:Q4_K_M",
    description: "VRAM 16GB向け。OpenAIの公開モデル。推論や計算が得意",
  },
  {
    id: "gemma4-26b", name: "Gemma 4 26B A4B", tier: "最上位", sizeGB: 14.2, license: "Apache 2.0",
    uri: "hf:unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL",
    description: "VRAM 16GB＋メモリ32GB向け。最も高品質だが、VRAMに収まらない分は遅くなる",
  },
];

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
