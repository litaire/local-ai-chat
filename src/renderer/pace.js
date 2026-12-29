const ENOUGH = 1.5; // 音の長さの何倍の速さで届けば、鳴らし始めてよいか

/**
 * 1文の音を、いつ鳴らし始めるかを決める。届くのが遅いときに鳴らし始めると、文の途中で途切れる。
 * 届く速さが十分ならすぐに、足りなければ、文の最後まで届いてから鳴らす。
 */
export class Pace {
  #first = null; // 最初の音が届いた時刻
  #arrived = 0;  // その後に届いた音の長さ（秒）
  ready = false;

  /** seconds は、届いた音の長さ。now は、今の時刻（秒）。 */
  add(seconds, now) {
    if (this.#first === null) this.#first = now;
    else {
      this.#arrived += seconds;
      this.ready ||= this.#arrived >= (now - this.#first) * ENOUGH;
    }
    return this.ready;
  }
}
