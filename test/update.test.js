import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Updater, isNewer, parseManifest } from "../src/main/update.js";

const body = Buffer.from("installer".repeat(1000));
const sha256 = createHash("sha256").update(body).digest("hex");
const manifest = { version: "0.6.1", sha256, size: body.length, notes: ["直した"] };

async function setup(responses) {
  const dir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "更新-")), "updates");
  const fetch = async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { dir, updater: new Updater({ fetch, dir }) };
}
const batch = () => new Response(JSON.stringify({ objects: [{ actions: { download: { href: "https://files.example/x" } } }] }));
const options = () => ({ signal: new AbortController().signal, onProgress: () => {} });

test("版の新しさを数として比べる", () => {
  assert.ok(isNewer("0.10.0", "0.9.9"));
  assert.ok(isNewer("1.0.0", "0.9.9"));
  assert.ok(!isNewer("0.6.0", "0.6.0"));
  assert.ok(!isNewer("0.5.9", "0.6.0"));
});

test("形の合わない更新情報は受け付けない", () => {
  assert.equal(parseManifest(manifest).version, "0.6.1");
  for (const bad of [null, { ...manifest, version: "../x" }, { ...manifest, sha256: "abc" }, { ...manifest, size: -1 }]) {
    assert.throws(() => parseManifest(bad), /読み取れません/);
  }
});

test("配布場所の問題と接続の問題を区別して伝える", async () => {
  const { updater } = await setup([new Response("", { status: 404 }), new Response("", { status: 503 }), new Error("offline")]);
  await assert.rejects(updater.latest(), /公開/);
  await assert.rejects(updater.latest(), /503/);
  await assert.rejects(updater.latest(), /接続/);
});

test("内容が一致したインストーラーだけを残す", async () => {
  const { updater, dir } = await setup([batch(), new Response(body)]);
  const file = await updater.download(manifest, options());
  assert.deepEqual(await fs.readFile(file), body);
  assert.deepEqual(await fs.readdir(dir), ["LocalAIChat-Setup-0.6.1.exe"]);
});

test("改変や途中で切れたファイルは消してエラーにする", async () => {
  const changed = Buffer.from(body);
  changed[0] ^= 1;
  for (const wrong of [changed, body.subarray(1), Buffer.concat([body, body])]) {
    const { updater, dir } = await setup([batch(), new Response(wrong)]);
    await assert.rejects(updater.download(manifest, options()), /壊れ|大きさ/);
    assert.deepEqual(await fs.readdir(dir), []);
  }
});

test("途中で中止できる", async () => {
  const controller = new AbortController();
  const stream = new ReadableStream({ start: (c) => c.enqueue(body.subarray(0, 100)) });
  const { updater, dir } = await setup([batch(), new Response(stream)]);
  await assert.rejects(updater.download(manifest, { signal: controller.signal, onProgress: () => controller.abort() }));
  assert.deepEqual(await fs.readdir(dir), []);
});
