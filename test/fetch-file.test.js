import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fetchFile } from "../src/main/fetch-file.js";

const body = Buffer.from("0123456789".repeat(500));
const sha256 = createHash("sha256").update(body).digest("hex");

async function setup(fetch) {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "取得-")), "model.bin");
  const progress = [];
  const run = () => fetchFile({ fetch, url: "https://x/", file, size: body.length, sha256, signal: new AbortController().signal, onProgress: (n) => progress.push(n) });
  return { file, progress, run };
}

test("途中で切れたら、次は続きから受け取る", async () => {
  const ranges = [];
  const { file, run } = await setup(async (_url, { headers }) => {
    ranges.push(headers.Range);
    return headers.Range ? new Response(body.subarray(2000), { status: 206 }) : new Response(body.subarray(0, 2000));
  });
  await assert.rejects(run(), /途中で切れ/);
  await run();
  assert.deepEqual(ranges, [undefined, "bytes=2000-"]);
  assert.deepEqual(await fs.readFile(file), body);
});

test("続きからに対応していないサーバーなら、最初から受け取る", async () => {
  const { file, run, progress } = await setup(async () => new Response(body));
  await fs.writeFile(`${file}.part`, "xxxx");
  await run();
  assert.deepEqual(await fs.readFile(file), body);
  assert.equal(progress.at(-1), body.length);
});

test("全部受け取った後に止まっていたら、通信せずに仕上げる", async () => {
  const { file, run } = await setup(async () => { throw new Error("通信しないはず"); });
  await fs.writeFile(`${file}.part`, body);
  await run();
  assert.deepEqual(await fs.readFile(file), body);
});

test("壊れた続きは残さない", async () => {
  const { file, run } = await setup(async () => new Response(body.subarray(4), { status: 206 }));
  await fs.writeFile(`${file}.part`, "xxxx");
  await assert.rejects(run(), /壊れ/);
  await assert.rejects(fs.access(`${file}.part`));
});
