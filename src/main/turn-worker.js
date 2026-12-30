// 話し終わったかを見分ける別プロセス。声の会話の間だけ動かす。
import { SHAPE, toFeatures } from "./turn.js";

const port = process.parentPort;
let session = null;
port.on("message", async ({ data: { id, model, pcm } }) => {
  try {
    const { InferenceSession, Tensor } = (await import("onnxruntime-node")).default;
    session ??= InferenceSession.create(model, { executionProviders: ["cpu"], intraOpNumThreads: 2, interOpNumThreads: 1 });
    const engine = await session;
    if (!pcm) return; // 準備だけ
    const samples = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
    const result = await engine.run({ input_features: new Tensor("float32", toFeatures(samples), SHAPE) });
    port.postMessage({ id, done: result[engine.outputNames[0]].data[0] });
  } catch {
    port.postMessage({ id }); // 見分けられなければ、決まった時間を待つ
  }
});
