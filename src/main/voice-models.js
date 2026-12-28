const hf = (repo, revision, file) => `https://huggingface.co/sakasegawa/${repo}/resolve/${revision}/${file}`;

/** 声で会話するための、speech.cpp 用のモデル。3つそろえて使う。 */
export const VOICE_FILES = {
  speak: {
    name: "Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf", size: 1759757216, sha256: "33b87bec3b9bcc7d777b7ecdaebd2b987584883098e119949f9aaf40cb3ad25d",
    url: hf("Irodori-TTS-v5-Small-PDD-4step-GGUF", "555e378bc9b97d75ea17888bfc2c03dcd256d479", "Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf"),
  },
  hear: {
    name: "Haas-616M-ja-dialogue-v1.0-Q8_0.gguf", size: 656381472, sha256: "6869ab9ecabf62709041282ddf4602531e16462f5377bb9ece1f5e01de4a0cdf",
    url: hf("Haas-ja-v1.0-dialogue-GGUF", "9bae5028027c100f1541400de0d6c5c0ed30d2e5", "Haas-616M-ja-dialogue-v1.0-Q8_0.gguf"),
  },
  detect: {
    name: "silero-vad-309K-v6.2-F32.gguf", size: 1238624, sha256: "2fc312514e5fc4fa4ffd02b25c76a4853fa4130e8fb9777d01502183b01238cb",
    url: hf("silero-vad-GGUF", "7fcb7aa2a70c312f8579fc987b3e1cdecf9321ca", "silero-vad-309K-v6.2-F32.gguf"),
  },
};

export const SEPARATE_FILE = {
  name: "mel-roformer-kim-fp16.onnx", size: 464050097, sha256: "adcbbb826f12453fbb86652b503242d565a9c81cdef1bca2fe0e54752eba91ef",
  url: "https://huggingface.co/audiojs/mel-roformer/resolve/c1aba02c00a0bee852d6754fe6ede8164f90a4b3/mel-roformer.fp16.onnx",
};

export const VOICE_MODELS = [{
  id: "voice", name: "声の会話", license: "MIT / Apache 2.0", licenseUrl: "https://huggingface.co/sakasegawa/Irodori-TTS-v5-Small-PDD-4step-GGUF",
  description: "キャラクターの返事を声で読み上げ、マイクで話した言葉を聞き取ります。日本語用です。読み上げはIrodori-TTS v5、聞き取りはHaas-ja v1.0を使います。VRAMの空きが2.5GBほどあると、返事が速くなります",
  files: Object.values(VOICE_FILES),
}, {
  id: "separate", name: "BGMの除去", license: "MIT", licenseUrl: "https://huggingface.co/audiojs/mel-roformer",
  description: "録音からキャラクターの声を作るときに、BGMや雑音を取り除いて、話し声だけにします。Mel-Band RoFormerを使います。CPUで動くので、VRAMは使いません",
  files: [SEPARATE_FILE],
}];
