const MAX_DEVICES = 4;
const PROBE_TIMEOUT_MS = 15000;

/** 専用GPUと内蔵GPUが混ざっているか。sharedBytes は、内蔵GPUがメインメモリから借りている分。 */
export const isMixed = ({ vramBytes, sharedBytes }) => sharedBytes > 0 && vramBytes > sharedBytes;

/** 調べた結果から、VRAMが最も大きい専用GPUの番号を選ぶ。なければ null。names は自動選択で見えたGPUで、ソフトウェアで動く仮想GPUを除くために使う。 */
export function pickDevice(probes, names) {
  let best = null;
  probes.forEach((info, index) => {
    if (info?.vramBytes > 0 && !info.sharedBytes && info.gpuNames.every((name) => names.includes(name)) && info.vramBytes > (best?.vramBytes ?? 0)) best = { index, vramBytes: info.vramBytes };
  });
  return best?.index ?? null;
}

/** 指定した番号のGPUだけが見えるプロセスを作って調べる。番号が存在しなければ null。 */
async function probe(engine, index) {
  engine.gpuDevice = index;
  let timer;
  try {
    return await Promise.race([
      engine.call("hardware", { gpu: "auto" }),
      new Promise((resolve) => { timer = setTimeout(resolve, PROBE_TIMEOUT_MS, null); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    engine.dispose();
  }
}

/** 専用GPUと内蔵GPUの両方があるPCでは、専用GPUだけを使うようにする。 */
export async function chooseGpu(engine, createEngine) {
  const info = await engine.call("hardware", { gpu: "auto" });
  if (!isMixed(info)) return;
  const device = pickDevice(await Promise.all(Array.from({ length: MAX_DEVICES }, (_, i) => probe(createEngine(), i))), info.gpuNames);
  if (device === null) return; // 調べられなくても、VRAMの上限は worker.js で専用GPUの分に抑えている
  await engine.restart();
  engine.gpuDevice = device;
}
