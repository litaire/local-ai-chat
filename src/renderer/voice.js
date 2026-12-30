// 返事の読み上げと、声での会話の流れ。画面の部品には直接触れず、onChange で状態を知らせる。
import { takeSentences } from "../main/speech-text.js";
import { Player, openMicrophone } from "./audio.js";

const HEAR_RATE = 16000;
/** 途切れたところに句読点がなければ、読点でつなぐ。 */
const join = (parts) => parts.filter(Boolean).reduce((all, part) => (!all || /[、。，．！？!?…]$/.test(all) ? all + part : `${all}、${part}`), "");
const LISTEN_SILENCE_MS = 300; // 聞き取りの側が、途切れたとみなすまでの時間（main.js と同じ）
/**
 * 途切れたとわかってから、話し終わったとみなすまで（ミリ秒）。
 * done は、声の調子が話し終わりらしいとき、more は続きがありそうなとき、unknown は見分けられないとき。
 */
export const TALK_PAUSES = { short: { done: 0, more: 900, unknown: 350 }, medium: { done: 200, more: 1500, unknown: 700 }, long: { done: 700, more: 2500, unknown: 1400 } };
const DONE = 0.5; // 話し終わりらしいとみなす見込み
/** 読点で区切って早く話し始めても、続きが間に合う速さ（音の長さの何倍の速さで作れるか）。 */
const FAST = 2.5;
/** 話し終わる前に声まで作り始めてよい速さ。これより遅いPCでは、聞き取りの計算を遅らせてしまう。 */
const QUICK = 1.5;

/** 返事の読み上げ。書いている途中の返事を、文ごとに読む。 */
export class Reader {
  #player = new Player();
  #current = null; // { speech, voice, from, pending, done, owner }
  #speed = null;   // 前に作った声の速さ（音の長さの何倍か）

  /** onSound(owner, { readyAt, startedAt }) は、返事を鳴らし始めたとき。readyAt は、鳴らせる状態になった時刻。 */
  constructor({ api, onChange, onError, onSound = () => {} }) {
    Object.assign(this, { api, onChange, onError, onSound });
  }

  set speed(value) { if (value) this.#speed = value; }

  /**
   * 話しかけられたかもしれない間、音を小さくする。声を作るのが遅いPCで、まだ声が出ていなければ、聞き取りを遅らせないよう、作るのをやめる。
   * 物音だったとわかったら、元に戻して、作り直す。
   */
  duck(value) {
    this.#player.ducked = value;
    const current = this.#current;
    if (!current) return;
    if (value && !current.sounding && !(this.#speed >= QUICK)) {
      current.suspended = true;
      this.api.stopSpeaking().catch(() => {});
    } else if (!value && current.suspended) {
      this.begin(current.owner, current.voice);
      if (current.text) this.feed(current.owner, current.text, current.final);
    }
  }

  set volume(percent) { this.#player.volume = percent / 100; }

  /** 読んでいる返事。なければ null。 */
  get owner() { return this.#current?.owner ?? null; }

  /** owner は、読む返事。voice は { file, manner }。 */
  begin(owner, voice) {
    this.stop();
    this.#current = { speech: crypto.randomUUID(), owner, voice, from: 0, pending: Promise.resolve(), failed: false };
    this.#player.ducked = false;
    this.onChange();
  }

  /** release するまで、声を作るだけで、鳴らさない。 */
  hold() {
    const current = this.#current;
    if (!current) return;
    this.#player.hold();
    if (!(this.#speed >= QUICK)) current.gate = new Promise((resolve) => { current.open = resolve; });
  }

  release() {
    this.#player.release();
    this.#current?.open?.();
    if (this.#current) this.#checkSounding();
  }

  /** ここまでに書かれた文章を渡す。final なら、これで終わり。 */
  feed(owner, text, final = false) {
    const current = this.#current;
    if (current?.owner !== owner || current.closed) return;
    Object.assign(current, { text, final });
    if (current.suspended) return;
    const { sentences, next, clause } = takeSentences(text, current.from, { final, eager: !current.fed && this.#speed >= FAST });
    current.from = next;
    current.fed ||= sentences.length > 0;
    for (const [i, sentence] of sentences.entries()) {
      const { speech, voice } = current;
      const ask = () => (this.#current === current && !current.suspended ? this.api.speak({ speech, text: sentence, file: voice.file, manner: voice.manner }) : null);
      const request = current.gate ? current.gate.then(ask) : ask();
      current.pending = Promise.all([current.pending, request]).then(([, result]) => {
        this.speed = result?.speed;
        if (this.#current !== current || current.suspended) return;
        this.#player.endSentence({ clause: clause && i === 0 });
        this.#checkSounding();
      });
      current.pending.catch((error) => this.#fail(current, error));
    }
    if (!final) return;
    current.closed = true;
    current.pending.then(() => this.#current === current && this.#player.finished()).then(() => {
      if (this.#current !== current || current.suspended) return;
      this.#current = null;
      this.#player.stop(); // 次の返事を、鳴らし始める前の状態から数える
      this.onChange();
    }, () => {});
  }

  /** 書き直しになったら、ここまでの分を取り消して、初めから読む。 */
  restart(owner) {
    if (this.#current?.owner === owner) this.begin(owner, this.#current.voice);
  }

  receive({ speech, pcm }) {
    if (this.#current?.speech !== speech || this.#current.suspended) return;
    this.#player.push(pcm);
    this.#checkSounding();
  }

  #checkSounding() {
    const current = this.#current;
    if (this.#player.ready) current.readyAt ??= performance.now();
    if (current.sounding || !this.#player.started) return;
    current.sounding = true;
    this.onSound(current.owner, { readyAt: current.readyAt, startedAt: performance.now() });
    this.onChange();
  }

  get sounding() { return Boolean(this.#current?.sounding); }

  #fail(current, error) {
    if (this.#current !== current) return;
    this.stop();
    this.onError(error.message);
  }

  stop() {
    if (!this.#current) return;
    this.#current = null;
    this.#player.stop();
    this.api.stopSpeaking().catch(() => {});
    this.onChange();
  }
}

/**
 * マイクでの会話。言葉が途切れたら、話し終わったかを待たずに onDraft に文章を渡し、返事を作り始めてもらう。
 * 話し終わったら onCommit、続きを話し始めたら onDrop を呼ぶ。onDrop の後は、続きまで含めた文章で、もう一度 onDraft を呼ぶ。
 * isBusy() は、返事を作っているか読み上げている間か。その間に話しかけられたら、まず onDuck(true) で音を小さくし、言葉とわかったら onInterrupt を呼ぶ。
 */
export class Talk {
  #mic = null;
  #timer = null;
  #parts = [];
  #utterances = new Map(); // まだ文章が確定していない区切り。item -> 途中の文字
  #speaking = null;        // 話している途中の区切り
  #stopped = null;         // 最後に途切れた区切り { item, at, done }
  #drafted = false;        // 先に返事を作り始めているか
  active = false;
  level = 0;

  constructor({ api, settings, isBusy, onInterrupt, onDuck, onDraft, onCommit, onDrop, onChange, onEnd }) {
    Object.assign(this, { api, settings, isBusy, onInterrupt, onDuck, onDraft, onCommit, onDrop, onChange, onEnd });
  }

  /** ここまでに聞き取った文章。 */
  get heard() { return join([...this.#parts, ...[...this.#utterances.values()].map((text) => text.trim())]); }

  async start(voiceFile) {
    this.active = true;
    this.onChange();
    try {
      await this.api.startListening({ voiceFile });
      const { microphone: deviceId } = this.settings();
      const mic = await openMicrophone({
        deviceId, rate: HEAR_RATE, onLost: () => this.end("マイクが外れました"),
        onSound: (pcm, level) => {
          const muted = !this.#drafted && this.isBusy() && !this.settings().interrupt;
          this.level = muted ? 0 : level;
          this.onChange();
          if (!muted) this.api.hear(pcm).catch(() => {});
        },
      });
      if (this.active) this.#mic = mic;
      else mic.stop(); // 開いている間に、終わらせていた
    } catch (error) {
      this.end(error.message);
    }
  }

  receive({ kind, item, text = "", done, error }) {
    if (!this.active) return;
    if (kind === "end") return this.end(error);
    if (kind === "start") {
      this.#speaking = item;
      this.#utterances.set(item, "");
      if (!this.#drafted && this.isBusy()) this.onDuck(true);
    } else if (kind === "stop") {
      if (this.#speaking === item) this.#speaking = null;
      this.#stopped = { item, at: performance.now(), done: null };
    } else if (kind === "turn") {
      if (this.#stopped?.item === item) this.#stopped.done = done;
    } else {
      if (text.trim()) this.#hearWords();
      if (kind === "partial") this.#utterances.set(item, (this.#utterances.get(item) ?? "") + text);
      else {
        this.#utterances.delete(item);
        if (this.#speaking === item) this.#speaking = null;
        if (text.trim()) this.#parts.push(text.trim());
        if (!this.heard) this.onDuck(false); // 物音だった
      }
    }
    this.#consider();
    this.onChange();
  }

  /** 物音ではなく、言葉が聞こえた。 */
  #hearWords() {
    if (this.#drafted) {
      this.#drafted = false;
      this.onDrop();
    } else if (this.isBusy()) this.onInterrupt();
  }

  /** 途切れていれば、返事を作り始めてもらい、続きを話し始めなければ、話し終わったとみなす。 */
  #consider() {
    clearTimeout(this.#timer);
    if (this.#speaking !== null || this.#utterances.size || !this.#parts.length) return;
    if (!this.#drafted) {
      this.#drafted = true;
      this.onDraft(join(this.#parts));
    }
    const { at, done } = this.#stopped ?? { at: performance.now(), done: null };
    const pause = TALK_PAUSES[this.settings().talkPause][done === null ? "unknown" : done > DONE ? "done" : "more"];
    this.#timer = setTimeout(() => this.#commit(), Math.max(0, at + pause - performance.now()));
  }

  /** 話し終わった。endedAt は、声が途切れた時刻。 */
  #commit() {
    clearTimeout(this.#timer);
    if (!this.#drafted) return;
    this.#drafted = false;
    this.#parts = [];
    this.api.endTurn().catch(() => {});
    this.onCommit({ endedAt: (this.#stopped?.at ?? performance.now()) - LISTEN_SILENCE_MS });
    this.onChange();
  }

  /** 作り始めた返事があれば、話し終わったことにする。別の会話に移るときに使う。 */
  flush() { this.#commit(); }

  end(reason = "") {
    if (!this.active) return;
    this.#commit();
    this.active = false;
    clearTimeout(this.#timer);
    this.#mic?.stop();
    this.#mic = null;
    this.#parts = [];
    this.#utterances.clear();
    this.#speaking = null;
    this.#stopped = null;
    this.level = 0;
    this.onDuck(false);
    this.api.stopListening().catch(() => {});
    this.onEnd(reason);
    this.onChange();
  }
}
