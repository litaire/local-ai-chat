const hf = (repo, revision, file) => `https://huggingface.co/${repo}/resolve/${revision}/${file}`;

/** MOSS-ImageのSFTとBaseで共用するファイル。 */
const MOSS_SHARED = [
  {
    flag: "--llm", name: "Qwen3.5-9B-Q4_K_M.gguf", size: 5680522464, sha256: "03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8",
    url: hf("unsloth/Qwen3.5-9B-GGUF", "3885219b6810b007914f3a7950a8d1b469d598a5", "Qwen3.5-9B-Q4_K_M.gguf"),
  },
  {
    flag: "--tokenizer", name: "moss-image-tokenizer.json", size: 19989325, sha256: "06b9509352d2af50381ab2247e083b80d32d5c0aba91c272ca9ff729b6a0e523",
    url: hf("OpenMOSS-Team/MOSS-Image-Base", "85975793d8b3d432f1b6e27f352abaa4c2a4c0d3", "tokenizer/tokenizer.json"),
  },
  {
    flag: "--vae", name: "flux2-vae_small.safetensors", size: 249521340, sha256: "d8d52ba036475f5fb07c8b435e176d3d97ebfa82f0d1a1c317f9cc1e25bd013b",
    url: hf("Comfy-Org/MOSS-Image", "2929efe3cdd506c0a430bcfca70a9a8d805cc095", "vae/flux2-vae_small.safetensors"),
  },
];

/**
 * 画像を作るモデル。files の flag は、sd-cli に渡すときの引数。同じ name のファイルは、モデルの間で共用する。
 * english は英語の指示だけに対応するもの。terms は、ダウンロードの前に同意を求める使用条件。filter は、性的な画像の指示を受け付けないもの。
 */
export const IMAGE_MODELS = [
  {
    id: "z-image", name: "Z-Image Turbo", license: "Apache 2.0", licenseUrl: "https://huggingface.co/Tongyi-MAI/Z-Image-Turbo", steps: 8,
    description: "速く、軽いモデル。画像の中の日本語の文字が得意です。VRAM 8GB以上がおすすめです",
    options: ["--cfg-scale", "1.0"],
    files: [
      {
        flag: "--diffusion-model", name: "z_image_turbo-Q4_K.gguf", size: 3864250304, sha256: "14b375ab4f226bc5378f68f37e899ef3c2242b8541e61e2bc1aff40976086fbd",
        url: hf("leejet/Z-Image-Turbo-GGUF", "c61c0e422dc8b541b7548cf33a4ef8302b0f8085", "z_image_turbo-Q4_K.gguf"),
      },
      {
        flag: "--llm", name: "Qwen3-4B-Q4_K_M.gguf", size: 2497281312, sha256: "f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a",
        url: hf("unsloth/Qwen3-4B-GGUF", "22c9fc8a8c7700b76a1789366280a6a5a1ad1120", "Qwen3-4B-Q4_K_M.gguf"),
      },
      {
        flag: "--vae", name: "ae.safetensors", size: 335304388, sha256: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
        url: hf("Comfy-Org/z_image_turbo", "6fc90a3b1b653e935a0d175e260736de25b84df5", "split_files/vae/ae.safetensors"),
      },
    ],
  },
  {
    id: "krea-2", name: "Krea 2 Turbo", license: "Krea 2 Community License", licenseUrl: "https://huggingface.co/Comfy-Org/Krea-2/blob/main/LICENSE.pdf", steps: 8,
    description: "表現の幅が広い、大きめのモデル。日本語の指示も、画像の中の日本語の文字も使えます。VRAM 12GB以上がおすすめで、8GBでは遅くなります",
    terms: "Krea 2は、Krea社の使用条件に同意すると使えます。主な内容は次のとおりです。\n・仕事での利用は、年間の売上が100万ドル未満の場合だけ無料\n・違法な内容や、Kreaの利用規約で禁止された内容を作らない\n・不適切な内容を防ぐ仕組みを使う（このアプリでは、性的な画像の指示を受け付けません）\n\n全文は、モデル画面の「Krea 2 Community License」から読めます。同意してダウンロードしますか？",
    filter: true,
    options: ["--cfg-scale", "1.0"],
    files: [
      {
        flag: "--diffusion-model", name: "krea2_turbo-Q4_K_M.gguf", size: 7486289184, sha256: "bc12f539de7a7a6ddf9bac17ec6e5bfecd42c3517190f491131d8464a1034b40",
        url: hf("vantagewithai/Krea-2-Turbo-GGUF", "390847e2835c16bdf82303731e3d35b874760d89", "krea2_turbo-Q4_K_M.gguf"),
      },
      {
        flag: "--llm", name: "Qwen3VL-4B-Instruct-Q4_K_M.gguf", size: 2497281664, sha256: "66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a",
        url: hf("Qwen/Qwen3-VL-4B-Instruct-GGUF", "1cd86afb9a95c410a6038ab3b40d8b578c892266", "Qwen3VL-4B-Instruct-Q4_K_M.gguf"),
      },
      {
        flag: "--vae", name: "qwen_image_vae.safetensors", size: 253806246, sha256: "a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f",
        url: hf("Comfy-Org/Krea-2", "588feaf955b08b9ac4723eeb751752ab045dba71", "vae/qwen_image_vae.safetensors"),
      },
    ],
  },
  {
    id: "moss-image", name: "MOSS-Image SFT", license: "Apache 2.0", licenseUrl: "https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT", steps: 20,
    description: "指示に沿うよう仕上げた標準版。日本語の指示も、画像の中の日本語の文字も使えます。1枚に、Z-Image Turboの数倍の時間がかかります。VRAM 8GB以上がおすすめです",
    options: ["--cfg-scale", "3.0"],
    files: [
      {
        flag: "--diffusion-model", name: "MOSS-Image-SFT-Q4_K.gguf", size: 3327400800, sha256: "902dbb0364d8b313cd91792b3cfe7c87b987386f0c5414986f3f1027b82b2225",
        url: hf("leejet/MOSS-Image-SFT-GGUF", "2df0cb525ccf55467c6f8a9ee52fa8310db23b34", "MOSS-Image-SFT-Q4_K.gguf"),
      },
      ...MOSS_SHARED,
    ],
  },
  {
    id: "moss-image-base", name: "MOSS-Image Base", license: "Apache 2.0", licenseUrl: "https://huggingface.co/OpenMOSS-Team/MOSS-Image-Base", steps: 20,
    description: "仕上げの学習をする前の版で、作り込みの少ない画風。SFTと一部のファイルを共用します。VRAM 8GB以上がおすすめです",
    options: ["--cfg-scale", "3.0"],
    files: [
      {
        flag: "--diffusion-model", name: "MOSS-Image-Base-Q4_K.gguf", size: 3327400800, sha256: "bf696d92122756ddcc6518d8ef9ffd648fa1de0931571432e0c43837d7f1371b",
        url: hf("leejet/MOSS-Image-Base-GGUF", "1180b9fbb288fa0fed80d43521f48e93ffdfd99a", "MOSS-Image-Base-Q4_K.gguf"),
      },
      ...MOSS_SHARED,
    ],
  },
  {
    id: "sdxl", name: "Stable Diffusion XL", license: "CreativeML Open RAIL++-M", licenseUrl: "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/blob/main/LICENSE.md", steps: 25,
    description: "2023年からの定番モデル。英語の指示だけに対応するため、日本語は会話用のモデルで英語に直してから描きます。文字は苦手です。VRAM 8GB以上がおすすめです",
    english: true,
    options: ["--cfg-scale", "7.0", "--sampling-method", "euler_a", "--negative-prompt", "blurry, low quality, deformed, watermark"],
    files: [
      {
        flag: "--model", name: "sd_xl_base_1.0.safetensors", size: 6938078334, sha256: "31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b",
        url: hf("stabilityai/stable-diffusion-xl-base-1.0", "462165984030d82259a11f4367a4eed129e94a7b", "sd_xl_base_1.0.safetensors"),
      },
      {
        flag: "--vae", name: "sdxl.vae.safetensors", size: 334641162, sha256: "235745af8d86bf4a4c1b5b4f529868b37019a10f7c0b2e79ad0abca3a22bc6e1",
        url: hf("madebyollin/sdxl-vae-fp16-fix", "207b116dae70ace3637169f1ddd2434b91b3a8cd", "sdxl.vae.safetensors"),
      },
    ],
  },
];
