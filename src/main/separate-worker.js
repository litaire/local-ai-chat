// 話し声だけを取り出す別プロセス。メモリを多く使うため、1回ごとに終わらせる。
import os from "node:os";
import { separate, SHAPE } from "./separate.js";

const port = process.parentPort;
port.on("message", async ({ data: { model, pcm, rate } }) => {
  try {
    os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); // ほかの操作を重くしない
    const { InferenceSession, Tensor } = (await import("onnxruntime-node")).default;
    // 使い回し用のメモリを確保させると、2GBほど余分に使う
    const session = await InferenceSession.create(model, { executionProviders: ["cpu"], enableCpuMemArena: false, enableMemPattern: false });
    const run = async (spectrum) => (await session.run({ mix_spec: new Tensor("float32", spectrum, SHAPE) })).stems_spec.data;
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2);
    const voice = await separate(samples, rate, run, (progress) => port.postMessage({ progress }));
    port.postMessage({ pcm: new Uint8Array(voice.buffer) });
  } catch (error) {
    port.postMessage({ error: error?.message || String(error) });
  }
});
