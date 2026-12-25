// 大きいファイルをダウンロードし、内容を確かめてから保存する。途中で切れたら .part に残し、次は続きから受け取る。
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const STALL_TIMEOUT_MS = 60000;

export async function fetchFile({ fetch, url, headers = {}, file, size, sha256, signal, onProgress }) {
  const part = `${file}.part`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  let hash = createHash("sha256");
  let received = await fs.stat(part).then((stat) => stat.size, () => 0);
  if (received > size) received = 0;
  if (received) for await (const chunk of createReadStream(part, { signal })) hash.update(chunk);

  const stalled = new AbortController();
  let timer;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(), STALL_TIMEOUT_MS);
  };
  try {
    if (received < size) {
      alive();
      const both = AbortSignal.any([signal, stalled.signal]);
      const response = await fetch(url, { headers: { ...headers, ...(received && { Range: `bytes=${received}-` }) }, signal: both });
      if (!response.ok) throw new Error(`ダウンロード先から応答を受け取れませんでした（${response.status}）`);
      if (received && response.status !== 206) { // 続きからに対応していなければ、最初から受け取る
        received = 0;
        hash = createHash("sha256");
      }
      const verify = new Transform({
        transform(chunk, _encoding, done) {
          alive();
          received += chunk.length;
          if (received > size) return done(new Error("ファイルの大きさが違います"));
          hash.update(chunk);
          onProgress(received);
          done(null, chunk);
        },
      });
      const flags = response.status === 206 ? "a" : "w";
      await pipeline(response.body, verify, createWriteStream(part, { flags }), { signal: both });
    }
  } catch (error) {
    if (received > size) await fs.rm(part, { force: true });
    if (stalled.signal.aborted) throw new Error("通信が止まったため中断しました。もう一度試してください。");
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (received < size) throw new Error("通信が途中で切れました。もう一度試すと、続きから受け取ります。");
  if (hash.digest("hex") !== sha256) {
    await fs.rm(part, { force: true });
    throw new Error("ファイルが壊れています。もう一度試してください。");
  }
  await fs.rename(part, file);
  return file;
}
