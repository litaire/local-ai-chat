// 返事の読み上げと、声での会話の流れ。画面の部品には直接触れず、onChange で状態を知らせる。
import { takeSentences } from "../main/speech-text.js";
import { Player, openMicrophone } from "./audio.js";

const HEAR_RATE = 16000;
/** 途切れたところに句読点がなければ、読点でつなぐ。 */
const join = (parts) => parts.filter(Boolean).reduce((all, part) => (!all || /[、。，．！？!?…]$/.test(all) ? all + part : `${all}、${part}`), "");
/** 言葉が途切れてから、話し終わったとみなすまで（聞き取りの側で待つ0.5秒に加える分）。 */
export const TALK_PAUSES = { short: 150, medium: 500, long: 1200 };

/** 返事の読み上げ。書いている途中の返事を、文ごとに読む。 */
export class Reader {
  #player = new Player();
  #current = null; // { speech, voice, from, pending, done, owner }

  constructor({ api, onChange, onError }) {
    Object.assign(this, { api, onChange, onError });
  }

  set volume(percent) { this.#player.volume = percent / 100; }

  /** 読んでいる返事。なければ null。 */
  get owner() { return this.#current?.owner ?? null; }

  /** owner は、読む返事。voice は { file, manner }。 */
  begin(owner, voice) {
    this.stop();
    this.#current = { speech: crypto.randomUUID(), owner, voice, from: 0, pending: Promise.resolve(), failed: false };
    this.onChange();
  }

  /** ここまでに書かれた文章を渡す。final なら、これで終わり。 */
  feed(owner, text, final = false) {
    const current = this.#current;
    if (current?.owner !== owner || current.closed) return;
    const { sentences, next } = takeSentences(text, current.from, { final });
    current.from = next;
    for (const sentence of sentences) {
      const { speech, voice } = current;
      const request = this.api.speak({ speech, text: sentence, file: voice.file, manner: voice.manner });
      current.pending = Promise.all([current.pending, request]).then(() => {
        if (this.#current !== current) return;
        this.#player.endSentence();
        this.#checkSounding();
      });
      current.pending.catch((error) => this.#fail(current, error));
    }
    if (!final) return;
    current.closed = true;
    current.pending.then(() => this.#current === current && this.#player.finished()).then(() => {
      if (this.#current !== current) return;
      this.#current = null;
      this.onChange();
    }, () => {});
  }

  /** 書き直しになったら、ここまでの分を取り消して、初めから読む。 */
  restart(owner) {
    if (this.#current?.owner === owner) this.begin(owner, this.#current.voice);
  }

  receive({ speech, pcm }) {
    if (this.#current?.speech !== speech) return;
    this.#player.push(pcm);
    this.#checkSounding();
  }

  #checkSounding() {
    if (this.#current.sounding || !this.#player.started) return;
    this.#current.sounding = true;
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
 * マイクでの会話。話し終わったら onSaid に文章を渡す。
 * isBusy() は、返事を作っているか読み上げている間か。その間に話しかけられたら onInterrupt を呼ぶ。
 */
export class Talk {
  #mic = null;
  #timer = null;
  #parts = [];
  #partial = "";
  #speaking = false;
  active = false;
  level = 0;

  constructor({ api, settings, isBusy, onInterrupt, onSaid, onChange, onEnd }) {
    Object.assign(this, { api, settings, isBusy, onInterrupt, onSaid, onChange, onEnd });
  }

  /** ここまでに聞き取った文章。 */
  get heard() { return join([...this.#parts, this.#partial.trim()]); }

  async start(voiceFile) {
    this.active = true;
    this.onChange();
    try {
      await this.api.startListening({ voiceFile });
      const { microphone: deviceId } = this.settings();
      const mic = await openMicrophone({
        deviceId, rate: HEAR_RATE, onLost: () => this.end("マイクが外れました"),
        onSound: (pcm, level) => {
          const muted = this.isBusy() && !this.settings().interrupt;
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

  receive({ kind, text = "", error }) {
    if (!this.active) return;
    if (kind === "end") return this.end(error);
    if (kind === "start") {
      this.#speaking = true;
      clearTimeout(this.#timer);
    } else if (kind === "partial") {
      this.#partial += text;
    } else {
      this.#speaking = false;
      this.#partial = "";
      if (text.trim()) this.#parts.push(text.trim());
      this.#wait();
    }
    // せきや物音では止めず、言葉として聞き取れてから止める
    if (kind !== "start" && this.heard && this.isBusy()) this.onInterrupt();
    this.onChange();
  }

  /** 続きを話し始めなければ、話し終わったとみなす。 */
  #wait() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      if (this.#speaking || !this.#parts.length) return;
      const said = join(this.#parts);
      this.#parts = [];
      this.onSaid(said);
      this.onChange();
    }, TALK_PAUSES[this.settings().talkPause]);
  }

  end(reason = "") {
    if (!this.active) return;
    this.active = false;
    clearTimeout(this.#timer);
    this.#mic?.stop();
    this.#mic = null;
    this.#parts = [];
    this.#partial = "";
    this.#speaking = false;
    this.level = 0;
    this.api.stopListening().catch(() => {});
    this.onEnd(reason);
    this.onChange();
  }
}
