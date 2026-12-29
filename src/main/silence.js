// 声の音の、余分な無音を減らす。音はどれも、16ビット、1チャンネル。
const FRAMES_PER_SECOND = 100;
const KEEP_SECONDS = 0.3;       // 素材の中で、残す無音の長さ
const SILENT_RATIO = 0.03;      // 声の大きいところの3%より小さければ、無音とみなす
const SILENT_LEVEL = 100;       // 読み上げの音は、これより小さければ無音とみなす（最大は32768）
const EDGE_SECONDS = 0.05;      // 文の前後に残す無音。小さく始まる音を欠けさせないため

/** 0.01秒ごとの大きさ。最後の端数は、1つに数える。 */
function levels(pcm, rate) {
  const frame = Math.round(rate / FRAMES_PER_SECOND) * 2;
  return Array.from({ length: Math.ceil(pcm.length / frame) }, (_, i) => {
    const part = pcm.subarray(i * frame, (i + 1) * frame);
    let sum = 0;
    for (let at = 0; at + 1 < part.length; at += 2) sum += part.readInt16LE(at) ** 2;
    return Math.sqrt(sum / (part.length / 2));
  });
}

/**
 * 素材の長い無音を詰める。読み上げのモデルは、素材の間の取り方もまねるため、BGMを抜いた後の長い間が残っていると、間延びした声になる。
 * つないだときも間が長くならないよう、初めと終わりは半分だけ残す。
 */
export function shortenSilence(pcm, rate) {
  const bytes = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length);
  const level = levels(bytes, rate);
  const limit = level.toSorted((a, b) => a - b)[Math.floor(level.length * 0.95)] * SILENT_RATIO;
  if (!limit) return bytes;
  const frame = Math.round(rate / FRAMES_PER_SECOND) * 2;
  const half = Math.round(KEEP_SECONDS / 2 * FRAMES_PER_SECOND);
  const parts = [];
  for (let from = 0, to; from < level.length; from = to) {
    const silent = level[from] < limit;
    for (to = from + 1; to < level.length && level[to] < limit === silent; to++);
    const before = from === 0 ? 0 : half;             // 前の声に続けて残す分
    const after = to === level.length ? 0 : half;     // 次の声の前に残す分
    if (!silent || to - from <= before + after) parts.push(bytes.subarray(from * frame, to * frame));
    else parts.push(bytes.subarray(from * frame, (from + before) * frame), bytes.subarray((to - after) * frame, to * frame));
  }
  return Buffer.concat(parts);
}

/** 1文の読み上げの、初めと終わりの無音を除く。push に届いた順に渡し、最後に end を呼ぶ。途中の間は残す。 */
export function trimEdges(rate, onChunk) {
  const edge = Math.round(rate * EDGE_SECONDS) * 2;
  const frame = Math.round(rate / FRAMES_PER_SECOND) * 2;
  let quiet = Buffer.alloc(0); // まだ渡していない無音
  let started = false;
  return {
    push(pcm) {
      const level = levels(pcm, rate);
      const first = level.findIndex((value) => value >= SILENT_LEVEL);
      if (first < 0) {
        quiet = Buffer.concat([quiet, pcm]);
        return;
      }
      const end = Math.min(pcm.length, (level.findLastIndex((value) => value >= SILENT_LEVEL) + 1) * frame);
      const before = Buffer.concat([quiet, pcm.subarray(0, first * frame)]);
      onChunk(Buffer.concat([started ? before : before.subarray(Math.max(0, before.length - edge)), pcm.subarray(first * frame, end)]));
      started = true;
      quiet = pcm.subarray(end);
    },
    end() {
      if (started && quiet.length) onChunk(quiet.subarray(0, edge));
    },
  };
}
