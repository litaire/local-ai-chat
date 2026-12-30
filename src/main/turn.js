// 声の調子から、話し終わったかを見分ける。Smart Turn v3 が使う形（Whisper と同じログメルスペクトログラム）への変換。
const RATE = 16000;
const SECONDS = 8; // モデルが見る長さ。話の終わりから数える
const LENGTH = RATE * SECONDS;
const FFT = 400;
const HOP = 160;
const BINS = FFT / 2 + 1;
const MELS = 80;
const FRAMES = LENGTH / HOP;
export const SHAPE = [1, MELS, FRAMES];

const HANN = Float64Array.from({ length: FFT }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / FFT));
const COS = Float64Array.from({ length: FFT }, (_, i) => Math.cos(2 * Math.PI * i / FFT));
const SIN = Float64Array.from({ length: FFT }, (_, i) => Math.sin(2 * Math.PI * i / FFT));

/** 音の高さの目盛り（Slaney）。1000Hzまでは等間隔、その上は対数。 */
const toHz = (mel) => (mel < 15 ? mel * 200 / 3 : 1000 * Math.exp((mel - 15) * Math.log(6.4) / 27));
const TOP_MEL = 15 + Math.log(RATE / 2 / 1000) * 27 / Math.log(6.4);

/** 高さごとに、足し合わせる周波数と重み。 */
const FILTERS = Array.from({ length: MELS }, (_, i) => {
  const [low, center, high] = [i, i + 1, i + 2].map((at) => toHz(TOP_MEL * at / (MELS + 1)));
  return Array.from({ length: BINS }, (_unused, bin) => {
    const hz = bin * RATE / FFT;
    return [bin, Math.max(0, Math.min((hz - low) / (center - low), (high - hz) / (high - center))) * 2 / (high - low)];
  }).filter(([, weight]) => weight > 0);
});

/** 終わりの8秒を取り出し、足りなければ前に無音を足して、大きさをそろえる。 */
function normalize(pcm) {
  const sound = new Float64Array(LENGTH);
  const used = pcm.subarray(Math.max(0, pcm.length - LENGTH));
  used.forEach((value, i) => { sound[LENGTH - used.length + i] = value / 32768; });
  const mean = sound.reduce((sum, value) => sum + value, 0) / LENGTH;
  const variance = sound.reduce((sum, value) => sum + (value - mean) ** 2, 0) / LENGTH;
  return { sound: sound.map((value) => (value - mean) / Math.sqrt(variance + 1e-7)), silent: LENGTH - used.length };
}

/** pcm（16kHz、16ビット、1チャンネル）を、モデルに渡す形にする。 */
export function toFeatures(pcm) {
  const { sound, silent } = normalize(pcm);
  const at = (i) => sound[i < 0 ? -i : i >= LENGTH ? 2 * (LENGTH - 1) - i : i];
  const features = new Float32Array(MELS * FRAMES);
  const half = FFT / 2;
  const even = new Float64Array(half + 1);
  const odd = new Float64Array(half + 1);
  const power = new Float64Array(BINS);
  let top = -Infinity;
  for (let frame = 0; frame < FRAMES; frame++) {
    const start = frame * HOP - half;
    if (frame && start + FFT <= silent) { // 前に足した無音は、どこも同じ値になる
      for (let mel = 0; mel < MELS; mel++) features[mel * FRAMES + frame] = features[mel * FRAMES];
      continue;
    }
    const value = (i) => at(start + i) * HANN[i];
    // 前後の対称な組をまとめて、計算を半分にする
    for (let i = 1; i < half; i++) {
      const [a, b] = [value(i), value(FFT - i)];
      even[i] = a + b;
      odd[i] = a - b;
    }
    even[0] = value(0);
    even[half] = value(half);
    for (let bin = 0; bin < BINS; bin++) {
      let re = even[0] + even[half] * (bin % 2 ? -1 : 1);
      let im = 0;
      for (let i = 1, turn = bin; i < half; i++, turn = (turn + bin) % FFT) {
        re += even[i] * COS[turn];
        im += odd[i] * SIN[turn];
      }
      power[bin] = re * re + im * im;
    }
    for (let mel = 0; mel < MELS; mel++) {
      let sum = 0;
      for (const [bin, weight] of FILTERS[mel]) sum += power[bin] * weight;
      const level = Math.log10(Math.max(sum, 1e-10));
      features[mel * FRAMES + frame] = level;
      top = Math.max(top, level);
    }
  }
  return features.map((level) => (Math.max(level, top - 8) + 4) / 4);
}
