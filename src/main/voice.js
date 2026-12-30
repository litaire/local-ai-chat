// 声の読み上げと聞き取り。計算は speech.cpp の speech を別プロセスで動かし、標準入出力でやり取りする。
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { SAMPLE_SECONDS } from "./character.js";
import { shortenSilence, trimEdges } from "./silence.js";
import { VOICE_FILES } from "./voice-models.js";

export const SPEAK_RATE = 48000;
export const HEAR_RATE = 16000;
export const VOICE_BYTES = 2.6e9; // 読み上げに要る、VRAMの空き
const GPU_TIMEOUT_MS = 120000; // 初回はGPUの準備に時間がかかる
const TURN_BYTES = HEAR_RATE * 2 * 8; // 話し終わったかを見分けるのに使う、音の長さ
const BLOCKED = "声のプログラムを起動できませんでした。セキュリティソフトに止められていないか確認してください。";
/** 説明から声を作るときに話させる文。いろいろな音と調子を含め、これを見本にして以後の声をそろえる。 */
const SAMPLE_TEXT = "おはよう、今日はとてもいい天気ですね。せっかくだから、駅前の新しいパン屋さんまで、いっしょに散歩に行きませんか？ふふっ、楽しみです。そうそう、昨日読んだ本がすごくおもしろくて、つい夜ふかしをしてしまいました。今度、ぜひ貸してあげますね。";

/** toWav で作ったWAVファイルから、音を取り出す。 */
export function fromWav(wav) {
  if (wav.length < 44 || wav.toString("latin1", 0, 4) !== "RIFF") throw new Error("素材のファイルが壊れています");
  return { pcm: wav.subarray(44), rate: wav.readUInt32LE(24) };
}

/** 16ビット、1チャンネルの音を、WAVファイルの形にする。 */
export function toWav(pcm, rate) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/** 読み上げをGPUで動かせるか。loaded は、会話用のモデルを読み込んだ後か。その前なら、モデルの大きさ（modelBytes）から見積もる。読み込んでいる途中（loading）の空きは、どこまで進んだかで変わるので使わない。 */
export function fitsGpu({ gpu, vramBytes = 0, sharedBytes = 0, vramFreeBytes = 0, loaded, loading }, modelBytes) {
  if (!gpu) return false;
  const total = vramBytes - sharedBytes;
  const now = Math.min(vramFreeBytes, total);
  const model = modelBytes * 1.15;
  const free = loaded ? now : Math.min(total - 2e9, loading ? total : now) - model;
  return free >= VOICE_BYTES;
}

/** 1行に1つのJSONが届く出力を読む。 */
function readLines(stream, onMessage) {
  let rest = "";
  stream.setEncoding("utf8").on("data", (text) => {
    const lines = (rest + text).split("\n");
    rest = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      onMessage(message);
    }
  });
}

/** 読み上げのプロセス。使う間はモデルを読み込んだままにする。 */
class Speaker {
  #requests = new Map(); // id -> { onChunk, resolve, reject }
  #voices = new Map();   // 声のファイル -> 読み込みの Promise
  #timer = null;

  constructor({ spawnSpeech, model, device }) {
    this.device = device;
    this.child = spawnSpeech(["worker", model, "--device", device === "cpu" ? "cpu" : "auto", "--codec-decoder", device === "cpu" ? "w384-48k" : "w768-48k", ...(device === "cpu" ? ["--no-warmup"] : [])]);
    this.ready = new Promise((resolve, reject) => { Object.assign(this, { onReady: resolve, onFail: reject }); });
    this.ready.catch(() => {});
    this.child.stdin.on("error", () => {}); // 終わった後の書き込み
    this.child.on("error", () => this.#end(new Error(BLOCKED)));
    this.child.on("close", () => this.#end(new Error("声のプログラムが止まりました。メモリが足りない可能性があります。")));
    readLines(this.child.stdout, (message) => this.#receive(message));
    this.#watch();
  }

  /** 応答が止まったら、終わらせる。 */
  #watch() {
    clearTimeout(this.#timer);
    if (this.ended || (this.isReady && !this.#requests.size)) return;
    this.#timer = setTimeout(() => this.kill(), GPU_TIMEOUT_MS);
  }

  #receive(message) {
    this.#watch();
    if (message.type === "ready") {
      this.isReady = true;
      this.#watch();
      return this.onReady();
    }
    if (message.type === "fatal") return this.kill();
    const request = this.#requests.get(message.id);
    if (!request || message.type === "progress") return;
    if (message.type === "chunk") return request.onChunk(Buffer.from(message.pcm, "base64"));
    this.#requests.delete(message.id);
    this.#watch();
    if (message.type === "error") request.reject(Object.assign(new Error("声を作れませんでした"), { reason: message.error?.message }));
    else request.resolve({ ...message, cancelled: message.type === "cancelled" });
  }

  #end(error) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.#timer);
    error.stopped = true; // 頼んだ内容ではなく、プログラムの側の問題
    this.onFail(error);
    for (const { reject } of this.#requests.values()) reject(error);
    this.#requests.clear();
  }

  async #ask(message, { onChunk = () => {}, signal } = {}) {
    await this.ready;
    if (signal?.aborted) return { cancelled: true };
    if (this.ended) throw Object.assign(new Error("声のプログラムが止まりました"), { stopped: true });
    const id = randomUUID();
    const cancel = () => this.child.stdin.write(`${JSON.stringify({ type: "cancel", id })}\n`);
    try {
      return await new Promise((resolve, reject) => {
        this.#requests.set(id, { onChunk, resolve, reject });
        this.#watch();
        signal?.addEventListener("abort", cancel, { once: true });
        this.child.stdin.write(`${JSON.stringify({ ...message, id })}\n`);
      });
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  addVoice(file) {
    if (!this.#voices.has(file)) {
      const added = this.#ask({ type: "add_voice", name: path.basename(file, ".gguf"), path: file });
      added.catch(() => this.#voices.delete(file));
      this.#voices.set(file, added);
    }
    return this.#voices.get(file);
  }

  async synthesize({ voiceFile, ...options }, handlers) {
    if (voiceFile) await this.addVoice(voiceFile);
    return this.#ask({ type: "synthesize", voice: voiceFile ? path.basename(voiceFile, ".gguf") : "none", ...options }, handlers);
  }

  kill() { this.child.kill(); }
}

/**
 * chooseDevice() は、読み上げに使う装置（"gpu" か "cpu"）を返す。gpuDevice() は、使うGPUの番号か null。
 * 知らせるもの：heard（聞き取り）、slow（GPUで動かず、CPUに切り替えた）。
 */
export class Voice extends EventEmitter {
  #speaker = null;
  #starting = null;
  #speech = null;        // 読み上げの中止に使う AbortController
  #queue = Promise.resolve();
  #listener = null;
  #gpuFailed = false;
  #recent = [];          // 今の話の音。{ at, pcm }。at は、聞き取りを始めてからの位置（バイト）
  #heardBytes = 0;
  #newTurn = true;       // 次の話し始めから、新しい話として扱う

  /** turnJudge は、話し終わったかを見分けるもの（TurnJudge）。なければ、決まった時間で判断する。 */
  constructor({ exe, modelsDir, voicesDir, chooseDevice, gpuDevice = () => null, turnJudge = null }) {
    super();
    Object.assign(this, { exe, voicesDir, chooseDevice, gpuDevice, turnJudge });
    this.models = Object.fromEntries(Object.entries(VOICE_FILES).map(([key, { name }]) => [key, path.join(modelsDir, name)]));
  }

  #spawn = (args) => {
    const device = this.gpuDevice();
    const child = spawn(this.exe, args, {
      cwd: path.dirname(this.exe), windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, SPEECH_NO_UPDATE_CHECK: "1", ...(device !== null && { GGML_VK_VISIBLE_DEVICES: String(device) }) },
    });
    return child;
  };

  /** 読み上げの準備。先に呼んでおくと、最初の声が早く出る。 */
  async #ensureSpeaker() {
    if (this.#speaker && !this.#speaker.ended) return this.#speaker;
    this.#starting ??= (async () => {
      const device = this.#gpuFailed ? "cpu" : await this.chooseDevice();
      this.#speaker = new Speaker({ spawnSpeech: this.#spawn, model: this.models.speak, device });
      return this.#speaker;
    })().finally(() => { this.#starting = null; });
    return this.#starting;
  }

  /** 声を作る。GPUで動かなければ、CPUでやり直す。途中まで音を渡した後なら、やり直さない。 */
  async #synthesize(options, { onChunk = () => {}, signal } = {}) {
    let sent = false;
    const handlers = { signal, onChunk: (pcm) => { sent = true; onChunk(pcm); } };
    for (;;) {
      if (signal?.aborted) return { cancelled: true };
      const speaker = await this.#ensureSpeaker();
      try {
        return await speaker.synthesize(options, handlers);
      } catch (error) {
        if (signal?.aborted) return { cancelled: true };
        if (!error.stopped || speaker.unloaded || speaker.device === "cpu") throw error;
        this.#gpuFailed = true;
        this.emit("slow");
        if (sent) return { cancelled: false };
      }
    }
  }

  /** 読み上げの準備をする。GPUで動くなら短い文を作ってみて、作る速さ（speak の speed）を返す。CPUなら null。 */
  async warmUp(voiceFile) {
    const speaker = await this.#ensureSpeaker();
    if (voiceFile) await speaker.addVoice(voiceFile);
    if (speaker.device === "cpu") return null;
    return (await this.speak({ voiceFile, text: "はい、聞こえています。" }, () => {})).speed ?? null;
  }

  /** 前に頼んだ文の後に続けて読む。読み終わるか、止められたら終わる。speed は、音の長さの何倍の速さで作れたか。 */
  speak(options, onChunk) {
    this.#speech ??= new AbortController();
    const { signal } = this.#speech;
    const run = this.#queue.then(async () => {
      const sound = trimEdges(SPEAK_RATE, onChunk);
      let bytes = 0;
      const startedAt = performance.now();
      const result = await this.#synthesize(options, { onChunk: (pcm) => { bytes += pcm.length; sound.push(pcm); }, signal });
      if (result.cancelled) return result;
      sound.end();
      return { ...result, speed: bytes / 2 / SPEAK_RATE / ((performance.now() - startedAt) / 1000) };
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  stopSpeaking() {
    this.#speech?.abort();
    this.#speech = null;
  }

  /** 見本の音 [{ pcm, rate }] から、声のファイルを作る。2つ以上なら、順につなぐ。長い無音は詰める。大きさは speech がそろえる。 */
  async #encode(sounds, signal) {
    await fs.mkdir(this.voicesDir, { recursive: true });
    const file = `${randomUUID()}.gguf`;
    const target = path.join(this.voicesDir, file);
    const samples = sounds.map((_, i) => path.join(this.voicesDir, `${file}.${i}.wav`));
    try {
      for (const [i, { pcm, rate }] of sounds.entries()) await fs.writeFile(samples[i], toWav(shortenSilence(pcm, rate), rate));
      const child = this.#spawn(["voice", this.models.speak, ...samples, target]);
      const stop = () => child.kill();
      signal?.addEventListener("abort", stop, { once: true });
      const code = await new Promise((resolve, reject) => {
        child.on("error", () => reject(new Error(BLOCKED)));
        child.on("close", resolve);
      }).finally(() => signal?.removeEventListener("abort", stop));
      if (code !== 0) throw new Error("この音声からは、声を作れませんでした。別の音声で試してください。");
      return file;
    } catch (error) {
      await fs.rm(target, { force: true });
      throw error;
    } finally {
      for (const sample of samples) await fs.rm(sample, { force: true });
    }
  }

  /** 素材 [{ pcm, rate }] から声を作る。pcm は、16ビット、1チャンネル。 */
  async voiceFromSamples(sounds) {
    const seconds = sounds.reduce((sum, { pcm, rate }) => sum + pcm.length / 2 / rate, 0);
    if (!(seconds >= SAMPLE_SECONDS.min)) throw new Error(`${SAMPLE_SECONDS.min}秒以上の音声を使ってください`);
    if (seconds > SAMPLE_SECONDS.max + 0.1) throw new Error(`使う素材は、合計${SAMPLE_SECONDS.max}秒までにしてください`);
    return this.#encode(sounds);
  }

  /** 言葉での説明から声を作る。毎回違う声になる。 */
  async voiceFromCaption(caption) {
    this.stopSpeaking();
    const chunks = [];
    await this.speak({ text: SAMPLE_TEXT, voice_caption: caption }, (pcm) => chunks.push(pcm)).then(({ cancelled }) => { if (cancelled) throw new Error("声を作るのを中止しました"); });
    return this.#encode([{ pcm: Buffer.concat(chunks), rate: SPEAK_RATE }]);
  }

  /**
   * 聞き取りを始める。heard で、話し始め（start）、途切れたところ（stop）、話し終わっている見込み（turn）、途中の文字（partial）、1区切りの文章（text）、終了（end）を知らせる。
   * 前の区切りの文章が届く前に、次を話し始めることがあるため、どの区切りかを item で示す。
   */
  startListening({ silenceMs = 500 } = {}) {
    this.stopListening();
    const child = this.#spawn(["asr", this.models.hear, "--device", "cpu", "--vad", this.models.detect, "--format", "json", "--rate", String(HEAR_RATE), "--min-silence-duration-ms", String(silenceMs), "--max-speech-duration-s", "20", "-"]);
    this.#listener = child;
    this.#recent = [];
    this.#heardBytes = 0;
    this.#newTurn = true;
    this.turnJudge?.start();
    const report = (event) => { if (this.#listener === child) this.emit("heard", event); };
    child.stdin.on("error", () => {});
    readLines(child.stdout, ({ type, delta, transcript, item_id: item, audio_start_ms: startMs = 0 }) => {
      if (type === "input_audio_buffer.speech_started") {
        if (this.#newTurn) this.#dropBefore(startMs * HEAR_RATE * 2 / 1000);
        this.#newTurn = false;
        report({ kind: "start", item });
      } else if (type === "input_audio_buffer.speech_stopped") {
        report({ kind: "stop", item });
        this.turnJudge?.judge(Buffer.concat(this.#recent.map(({ pcm }) => pcm)).subarray(-TURN_BYTES)).then((done) => { if (done !== null) report({ kind: "turn", item, done }); });
      } else if (type?.endsWith("transcription.delta")) report({ kind: "partial", item, text: delta });
      else if (type?.endsWith("transcription.completed")) report({ kind: "text", item, text: transcript });
      else if (type?.endsWith("transcription.failed")) report({ kind: "text", item, text: "" });
    });
    const end = (error) => {
      report({ kind: "end", error });
      if (this.#listener === child) this.#listener = null;
    };
    child.on("error", () => end(BLOCKED));
    child.on("close", () => end("聞き取りのプログラムが止まりました。メモリが足りない可能性があります。"));
  }

  hear(pcm) {
    const child = this.#listener;
    if (!child || child.stdin.writableLength >= HEAR_RATE * 2 * 60) return; // 1分以上たまるほど遅れているときは、捨てる
    child.stdin.write(pcm);
    this.#recent.push({ at: this.#heardBytes, pcm });
    this.#heardBytes += pcm.length;
    this.#dropBefore(this.#heardBytes - TURN_BYTES);
  }

  /** 覚えておく音から、position（バイト）より前の分を除く。 */
  #dropBefore(position) {
    while (this.#recent.length && this.#recent[0].at + this.#recent[0].pcm.length <= position) this.#recent.shift();
  }

  /** 話を受け取った。次に話し始めたら、新しい話として扱う。 */
  endTurn() { this.#newTurn = true; }

  stopListening() {
    const child = this.#listener;
    this.#listener = null;
    child?.kill();
    this.#recent = [];
    this.turnJudge?.stop();
  }

  /** 読み上げのプロセスを終わらせて、GPUのメモリを空ける。 */
  async unload() {
    this.stopSpeaking();
    await this.#starting?.catch(() => {});
    const speaker = this.#speaker;
    this.#speaker = null;
    if (!speaker || speaker.ended) return;
    speaker.unloaded = true;
    const closed = new Promise((resolve) => { speaker.child.once("close", resolve); });
    speaker.kill();
    await closed;
  }

  dispose() {
    this.stopListening();
    this.stopSpeaking();
    if (this.#speaker) this.#speaker.unloaded = true;
    this.#speaker?.kill();
  }
}
