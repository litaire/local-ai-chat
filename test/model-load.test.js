import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFitting } from "../src/main/model-load.js";

/** どの順に試したかを残す。fails に含めた段階は失敗する。 */
async function run(fails, signal) {
  const steps = [];
  const step = (name) => async () => {
    steps.push(name);
    if (fails.includes(name)) throw new Error(name);
    return name;
  };
  const result = await loadFitting({ full: step("full"), partial: step("partial"), fewer: step("fewer"), cpu: step("cpu"), freeVram: step("free"), signal }).catch((error) => `失敗:${error.message}`);
  return { steps, result };
}

test("全部がGPUに載れば、読み上げは止めない", async () => {
  assert.deepEqual(await run([]), { steps: ["full"], result: "full" });
});

test("載らなければ、VRAMを空けてから、載る分、減らした層、CPUの順に試す", async () => {
  assert.deepEqual(await run(["full"]), { steps: ["full", "free", "partial"], result: "partial" });
  assert.deepEqual(await run(["full", "partial"]), { steps: ["full", "free", "partial", "fewer"], result: "fewer" });
  assert.deepEqual(await run(["full", "partial", "fewer"]), { steps: ["full", "free", "partial", "fewer", "cpu"], result: "cpu" });
  assert.equal((await run(["full", "partial", "fewer", "cpu"])).result, "失敗:cpu");
});

test("止められたら、次を試さない", async () => {
  const { steps } = await run(["full"], AbortSignal.abort(new Error("停止")));
  assert.deepEqual(steps, ["full"]);
});
