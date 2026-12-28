// 録音した音から、声に使う範囲を決める。音は16ビット、1チャンネル（Int16Array）。
const STEP = 0.1; // 秒
const AUDIBLE = 330; // これより大きければ、音があるとみなす（最大の約1%）
const MARGIN = 0.2; // 音の前後に残す長さ（秒）

const peak = (pcm, from, to) => {
  let max = 0;
  for (let i = from; i < to; i++) max = Math.max(max, Math.abs(pcm[i]));
  return max;
};

export const isAudible = (pcm) => peak(pcm, 0, pcm.length) >= AUDIBLE;

/** 前後の無音を除いた範囲（秒）。音がなければ null。 */
export function soundRange(pcm, rate) {
  const step = Math.round(rate * STEP);
  let first = -1;
  let last = -1;
  for (let i = 0; i < pcm.length; i += step) {
    const end = Math.min(pcm.length, i + step);
    if (peak(pcm, i, end) < AUDIBLE) continue;
    if (first < 0) first = i;
    last = end;
  }
  if (first < 0) return null;
  return { from: Math.max(0, first / rate - MARGIN), to: Math.min(pcm.length / rate, last / rate + MARGIN) };
}

/** 波形の、縦棒ごとの高さ（0〜1）。小さい音の録音でも見えるよう、一番大きい音に合わせる。 */
export function waveform(pcm, bars) {
  const heights = Array.from({ length: bars }, (_, i) => peak(pcm, Math.floor(i * pcm.length / bars), Math.floor((i + 1) * pcm.length / bars)));
  const top = Math.max(1, ...heights);
  return heights.map((height) => height / top);
}

/** 動かした端に合わせて、短くなりすぎない範囲にする。moved は、動かした端（"from" か "to"）。 */
export function fitRange({ from, to }, moved, { seconds, min }) {
  if (moved === "from") {
    from = Math.min(Math.max(0, from), seconds - min);
    return { from, to: Math.max(to, from + min) };
  }
  to = Math.max(Math.min(seconds, to), min);
  return { from: Math.min(from, to - min), to };
}
