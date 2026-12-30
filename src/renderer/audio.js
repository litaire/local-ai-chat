// 音の再生、マイク、音声ファイルの読み取り。
import { Pace } from "./pace.js";

const PLAY_RATE = 48000;
const SENTENCE_GAP = 0.3; // 文と文の間（秒）。文の前後の無音は、届く前に除いてある

const CLAUSE_GAP = 0.12; // 読点で区切ったところの間（秒）
const DUCKED = 0.25;

const toFloat = (bytes) => {
  const view = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  return Float32Array.from(view, (value) => value / 32768);
};

/** 届いた文を順に鳴らす。文の途中で切れないよう、届くのが遅い文は、ためてから鳴らす。 */
export class Player {
  #context = null;
  #gain = null;
  #nodes = new Set();
  #next = 0;
  #volume = 1;
  #waiting = [];
  #held = []; // 鳴らし始める前の、今の文の音
  #pace = new Pace();
  #blocked = null; // 鳴らすのを待つ間の、音と間。待っていなければ null
  #ducked = false;

  /** 鳴らし始めた音があるか。 */
  get started() { return Boolean(this.#next); }

  set volume(value) {
    this.#volume = value;
    this.#applyVolume();
  }

  /** 話しかけられたかもしれない間、音を小さくする。 */
  set ducked(value) {
    this.#ducked = value;
    this.#applyVolume();
  }

  #applyVolume() {
    this.#gain?.gain.setTargetAtTime(this.#volume * (this.#ducked ? DUCKED : 1), this.#context.currentTime, 0.03); // 急に変えると、雑音が入る
  }

  /** release するまで、音をためるだけにする。 */
  hold() { this.#blocked ??= []; }

  /** ためた音を鳴らし始める。 */
  release() {
    const blocked = this.#blocked;
    if (!blocked) return;
    this.#blocked = null;
    for (const item of blocked) {
      if (typeof item === "number") this.#leaveGap(item);
      else this.#schedule(item);
    }
    if (!this.#nodes.size) this.#release();
  }

  /** 音を鳴らせる状態になったか。hold の間も調べられる。 */
  get ready() { return this.started || Boolean(this.#blocked?.length); }

  /** 今の文の音を、届いた分だけ渡す。 */
  push(bytes) {
    const samples = toFloat(bytes);
    if (!samples.length) return;
    this.#held.push(samples);
    if (this.#pace.add(samples.length / PLAY_RATE, performance.now() / 1000)) this.#play();
  }

  #play() {
    for (const samples of this.#held.splice(0)) {
      if (this.#blocked) this.#blocked.push(samples);
      else this.#schedule(samples);
    }
  }

  #schedule(samples) {
    if (!this.#context) {
      this.#context = new AudioContext({ sampleRate: PLAY_RATE });
      this.#gain = this.#context.createGain();
      this.#gain.gain.value = this.#volume * (this.#ducked ? DUCKED : 1);
      this.#gain.connect(this.#context.destination);
    }
    const context = this.#context;
    const buffer = context.createBuffer(1, samples.length, PLAY_RATE);
    buffer.copyToChannel(samples, 0);
    const node = new AudioBufferSourceNode(context, { buffer });
    node.connect(this.#gain);
    const at = Math.max(context.currentTime + 0.06, this.#next);
    this.#next = at + buffer.duration;
    this.#nodes.add(node);
    node.onended = () => {
      this.#nodes.delete(node);
      if (!this.#nodes.size) this.#release();
    };
    node.start(at);
  }

  /** 今の文が、最後まで届いた。残りを鳴らして、次の文との間をあける。clause は、文の途中の読点で区切ったものか。 */
  endSentence({ clause = false } = {}) {
    this.#play();
    this.#pace = new Pace();
    const gap = clause ? CLAUSE_GAP : SENTENCE_GAP;
    if (this.#blocked) this.#blocked.push(gap);
    else this.#leaveGap(gap);
  }

  #leaveGap(seconds) {
    if (this.#next) this.#next += seconds;
  }

  #release() {
    for (const resolve of this.#waiting.splice(0)) resolve();
  }

  /** 渡した音をすべて鳴らし終わるまで待つ。 */
  finished() {
    return this.#nodes.size || this.#blocked ? new Promise((resolve) => { this.#waiting.push(resolve); }) : Promise.resolve();
  }

  stop() {
    for (const node of this.#nodes) {
      node.onended = null;
      node.stop();
    }
    this.#nodes.clear();
    this.#held = [];
    this.#blocked = null;
    this.#pace = new Pace();
    this.#next = 0;
    this.#release();
  }
}

/** マイクを開く。onSound には、16ビットの音と、大きさ（0〜1）を渡す。戻り値の stop() で閉じる。onLost は、途中でマイクが外れたとき。 */
export async function openMicrophone({ deviceId, rate, onSound, onLost = () => {}, clean = true }) {
  const options = { channelCount: 1, echoCancellation: clean, noiseSuppression: clean, autoGainControl: true };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { ...options, ...(deviceId && { deviceId: { ideal: deviceId } }) } });
  } catch (error) {
    throw new Error(error.name === "NotFoundError" ? "マイクが見つかりません。つないでから、もう一度試してください。"
      : error.name === "NotAllowedError" ? "マイクを使えません。Windowsの「設定」→「プライバシーとセキュリティ」→「マイク」で、デスクトップ アプリの使用を許可してください。"
        : "マイクを開けませんでした。ほかのアプリが使っていないか確認してください。");
  }
  return listenTo(stream, { rate, onSound, onLost });
}

/** PCで鳴っている音を録る（Windowsのみ）。既定の出力先の音が、すべて入る。先に api.allowPlaybackCapture が必要。引数と戻り値は openMicrophone と同じ。 */
export async function openPlayback({ rate, onSound, onLost = () => {} }) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch {
    throw new Error("PCの音を録音できませんでした。スピーカーかイヤホンがつながっているか確認して、もう一度試してください。");
  }
  // 映像を求めないと開けないため、開いたらすぐに止める
  for (const track of stream.getVideoTracks()) {
    track.stop();
    stream.removeTrack(track);
  }
  if (!stream.getAudioTracks().length) throw new Error("このPCでは、再生中の音を録音できません。");
  return listenTo(stream, { rate, onSound, onLost });
}

async function listenTo(stream, { rate, onSound, onLost }) {
  const context = new AudioContext({ sampleRate: rate });
  const stop = () => {
    for (const track of stream.getTracks()) track.stop();
    if (context.state !== "closed") context.close();
  };
  try {
    await context.audioWorklet.addModule("mic-worklet.js");
    const node = new AudioWorkletNode(context, "mic", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
    node.port.onmessage = ({ data }) => {
      const power = data.reduce((sum, value) => sum + value * value, 0) / data.length;
      onSound(new Uint8Array(data.buffer), Math.min(1, Math.sqrt(power) / 6000));
    };
    context.createMediaStreamSource(stream).connect(node);
    stream.getAudioTracks()[0].addEventListener("ended", onLost); // 自分で止めたときは届かない
  } catch (error) {
    stop();
    throw error;
  }
  return { stop };
}

/** 使えるマイクの一覧。名前は、一度マイクを使うまで空のことがある。 */
export async function listMicrophones() {
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  return devices.filter(({ kind, deviceId }) => kind === "audioinput" && !["default", "communications", ""].includes(deviceId));
}

/** 音声ファイルを、1チャンネルの16ビットにする。maxSeconds より後は使わない。 */
export async function decodeSound(file, { rate = PLAY_RATE, maxSeconds }) {
  const context = new OfflineAudioContext(1, 1, rate);
  let sound;
  try {
    sound = await context.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error("この音声ファイルは読めません。WAV、MP3、M4A、OGG、FLACを使ってください。");
  }
  const length = Math.min(sound.length, maxSeconds * rate);
  const pcm = new Int16Array(length);
  const channels = Array.from({ length: sound.numberOfChannels }, (_, i) => sound.getChannelData(i));
  for (let i = 0; i < length; i++) {
    const value = channels.reduce((sum, data) => sum + data[i], 0) / channels.length;
    pcm[i] = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
  }
  return { pcm: new Uint8Array(pcm.buffer), rate, seconds: length / rate };
}

/** 録音した音の一部を鳴らす。 */
export class RangePlayer {
  #context = null;
  #node = null;
  #from = 0;
  #startedAt = 0;

  get playing() { return Boolean(this.#node); }

  /** 鳴らしている位置（秒）。 */
  get position() { return this.#from + Math.max(0, this.#context.currentTime - this.#startedAt); }

  /** from から to まで（秒）を鳴らす。onEnd は、最後まで鳴らし終わったとき。 */
  play(pcm, rate, { from, to, onEnd }) {
    this.stop();
    this.#context = new AudioContext();
    const samples = Float32Array.from(pcm.subarray(Math.round(from * rate), Math.round(to * rate)), (value) => value / 32768);
    const buffer = this.#context.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    this.#node = new AudioBufferSourceNode(this.#context, { buffer });
    this.#node.connect(this.#context.destination);
    this.#node.onended = () => {
      this.stop();
      onEnd();
    };
    this.#from = from;
    this.#startedAt = this.#context.currentTime;
    this.#node.start();
  }

  stop() {
    if (!this.#node) return;
    this.#node.onended = null;
    this.#node = null;
    this.#context.close();
  }
}
