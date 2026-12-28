/** メモリが足りず、CPUでも読み込めなかったときの案内。 */
export const NO_MEMORY = "VRAMとメモリが足りないため、モデルを読み込めませんでした。ゲームなど、ほかのアプリを閉じて、もう一度試してください。続くときは、「モデル」から小さめのモデルを選んでください。";

/**
 * 会話用のモデルを、VRAMの空きに合わせて読み込む。
 * 1. 全部をGPUに載せる　2. 読み上げなどのVRAMを空けて（freeVram）、載る分だけをGPUに載せる　3. 層を減らして載せる（fewer）　4. 全部をCPUで動かす
 * GPUのドライバーが返すエラーは種類が決まっていないため、止められたとき（signal）以外は、理由を問わず次を試す。
 */
export async function loadFitting({ full, partial, fewer, cpu, freeVram, signal }) {
  const attempt = async (load) => {
    try {
      return { value: await load() };
    } catch (error) {
      signal?.throwIfAborted();
      return { error };
    }
  };
  const first = await attempt(full);
  if (!first.error) return first.value;
  await freeVram();
  signal?.throwIfAborted();
  for (const load of [partial, fewer]) {
    const { value, error } = await attempt(load);
    if (!error) return value;
  }
  return cpu();
}
