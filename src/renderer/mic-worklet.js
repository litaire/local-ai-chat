// マイクの音を、16ビットにして0.1秒ごとに渡す。
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(Math.round(sampleRate / 10));
    this.length = 0;
  }

  process([[channel]]) {
    if (!channel) return true;
    for (const value of channel) {
      this.buffer[this.length++] = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
      if (this.length < this.buffer.length) continue;
      this.port.postMessage(this.buffer.slice());
      this.length = 0;
    }
    return true;
  }
}
registerProcessor("mic", MicProcessor);
