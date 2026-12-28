// 音から、話し声だけを取り出す。Mel-Band RoFormer が使う形（スペクトログラム）への変換と、区切った結果のつなぎ合わせ。
const RATE = 44100; // モデルが扱う音の細かさ
const FFT = 2048;
const HOP = 441;
const BINS = FFT / 2 + 1;
const SEGMENT = 8 * RATE; // モデルに一度に渡す長さ
const FRAMES = SEGMENT / HOP + 1;
const FADE = 0.8 * RATE; // 前後の区切りと重ねる長さ
export const SHAPE = [1, 4, BINS, FRAMES]; // 左の実部、左の虚部、右の実部、右の虚部

const TAPS = 64; // 音の細かさを変えるときに、1つの値を求めるのに使う前後の数の合計

const HANN = Float64Array.from({ length: FFT }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / FFT));
const COS = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos(2 * Math.PI * i / FFT));
const SIN = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.sin(2 * Math.PI * i / FFT));
const REVERSED = Uint16Array.from({ length: FFT }, (_, i) => {
  let result = 0;
  for (let bit = 1; bit < FFT; bit <<= 1) result = (result << 1) | (i & bit ? 1 : 0);
  return result;
});

/** 長さ FFT の高速フーリエ変換。re と im を書き換える。 */
function transform(re, im) {
  for (let i = 0; i < FFT; i++) {
    const j = REVERSED[i];
    if (j <= i) continue;
    [re[i], re[j]] = [re[j], re[i]];
    [im[i], im[j]] = [im[j], im[i]];
  }
  for (let half = 1; half < FFT; half *= 2) {
    const stride = FFT / 2 / half;
    for (let start = 0; start < FFT; start += half * 2) {
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const c = COS[k * stride];
        const s = SIN[k * stride];
        const x = re[b] * c + im[b] * s;
        const y = im[b] * c - re[b] * s;
        re[b] = re[a] - x;
        im[b] = im[a] - y;
        re[a] += x;
        im[a] += y;
      }
    }
  }
}

/** 端をはみ出した位置を、折り返す。 */
const mirror = (i) => (i < 0 ? -i : i >= SEGMENT ? 2 * (SEGMENT - 1) - i : i);

/** 1区切りの音を、モデルに渡す形にする。左右には同じ音を入れる。 */
export function toSpectrum(samples) {
  const size = BINS * FRAMES;
  const spectrum = new Float32Array(4 * size);
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);
  for (let frame = 0; frame < FRAMES; frame++) {
    const start = frame * HOP - FFT / 2;
    for (let i = 0; i < FFT; i++) re[i] = samples[mirror(start + i)] * HANN[i];
    im.fill(0);
    transform(re, im);
    for (let bin = 0; bin < BINS; bin++) {
      const at = bin * FRAMES + frame;
      spectrum[at] = spectrum[2 * size + at] = re[bin];
      spectrum[size + at] = spectrum[3 * size + at] = im[bin];
    }
  }
  return spectrum;
}

/** モデルが返した形を、1チャンネルの音に戻す。 */
export function fromSpectrum(spectrum) {
  const size = BINS * FRAMES;
  const sum = new Float64Array(SEGMENT + FFT);
  const weight = new Float64Array(SEGMENT + FFT);
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);
  for (let frame = 0; frame < FRAMES; frame++) {
    // 共役をとって変換すると、逆変換になる
    for (let bin = 0; bin < BINS; bin++) {
      const at = bin * FRAMES + frame;
      re[bin] = (spectrum[at] + spectrum[2 * size + at]) / 2;
      im[bin] = bin % (FFT / 2) ? -(spectrum[size + at] + spectrum[3 * size + at]) / 2 : 0;
      if (bin % (FFT / 2)) {
        re[FFT - bin] = re[bin];
        im[FFT - bin] = -im[bin];
      }
    }
    transform(re, im);
    for (let i = 0; i < FFT; i++) {
      sum[frame * HOP + i] += re[i] / FFT * HANN[i];
      weight[frame * HOP + i] += HANN[i] ** 2;
    }
  }
  return Float32Array.from({ length: SEGMENT }, (_, i) => sum[i + FFT / 2] / Math.max(weight[i + FFT / 2], 1e-8));
}

/** 音の細かさを from から to に変える。結果の長さは length。 */
export function resample(samples, from, to, length = Math.round(samples.length * to / from)) {
  let divisor = from;
  for (let rest = to; rest;) [divisor, rest] = [rest, divisor % rest];
  const up = to / divisor;
  const down = from / divisor;
  const cutoff = Math.min(1, to / from) * 0.97; // 新しい細かさで表せない高い音を除く
  const filters = Array.from({ length: up }, (_, phase) => {
    const filter = Float64Array.from({ length: TAPS }, (_, i) => {
      const x = i - TAPS / 2 + 1 - phase / up;
      const window = 0.5 + 0.5 * Math.cos(2 * Math.PI * x / TAPS);
      return (x ? Math.sin(Math.PI * cutoff * x) / (Math.PI * x) : cutoff) * window;
    });
    const total = filter.reduce((sum, value) => sum + value, 0);
    return filter.map((value) => value / total);
  });
  return Float32Array.from({ length }, (_, i) => {
    const first = Math.floor(i * down / up) - TAPS / 2 + 1;
    return filters[i * down % up].reduce((sum, value, at) => sum + value * (samples[first + at] ?? 0), 0);
  });
}

/** 区切りの始まりの位置。最後の区切りは、音の終わりにそろえる。 */
export function segmentStarts(length) {
  const starts = [0];
  while (starts.at(-1) + SEGMENT < length) starts.push(Math.min(starts.at(-1) + SEGMENT - FADE, length - SEGMENT));
  return starts;
}

/** pcm（16ビット、1チャンネル）から話し声だけを取り出す。長さと細かさ（rate）は変わらない。run はモデルを1回動かす関数。 */
export async function separate(pcm, rate, run, onProgress = () => {}) {
  const sound = resample(Float32Array.from(pcm, (value) => value / 32768), rate, RATE);
  const voice = resample(await extract(sound, run, onProgress), RATE, rate, pcm.length);
  return Int16Array.from(voice, (value) => Math.max(-32768, Math.min(32767, Math.round(value * 32768))));
}

async function extract(sound, run, onProgress) {
  const sum = new Float64Array(sound.length);
  const weight = new Float64Array(sound.length);
  const starts = segmentStarts(sound.length);
  for (const [i, start] of starts.entries()) {
    const samples = Float32Array.from({ length: SEGMENT }, (_, at) => sound[start + at] ?? 0);
    const voice = fromSpectrum(await run(toSpectrum(samples)));
    const end = Math.min(SEGMENT, sound.length - start);
    for (let at = 0; at < end; at++) {
      const share = Math.min(1, (at + 1) / FADE, (SEGMENT - at) / FADE);
      sum[start + at] += voice[at] * share;
      weight[start + at] += share;
    }
    onProgress((i + 1) / starts.length);
  }
  return sum.map((value, i) => value / weight[i]);
}
