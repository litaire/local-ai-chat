// 推論とダウンロードを担当する別プロセス。ここが落ちてもアプリ本体は落ちない。
import os from "node:os";
import { getLlama, createModelDownloader, resolveChatWrapper, LlamaChatSession, LlamaLogLevel } from "node-llama-cpp";
import { toPrompt } from "./history.js";

const port = process.parentPort;
const send = (message) => port.postMessage(message);

let llama = null;
let llamaGpu = null;
let loaded = null; // { key, model, context, sequence }
let generating = null; // { id, controller }
const downloads = new Map(); // id -> AbortController

async function ensureLlama(gpu) {
  if (llama && llamaGpu === gpu) return llama;
  await unload();
  await llama?.dispose();
  llama = null;
  const options = { build: "never", skipDownload: true, progressLogs: false, logLevel: LlamaLogLevel.error };
  llama = await getLlama({ ...options, gpu: gpu === "cpu" ? false : "auto" });
  llamaGpu = gpu;
  return llama;
}

async function unload() {
  const current = loaded;
  loaded = null;
  await current?.context.dispose();
  await current?.model.dispose();
}

async function ensureModel({ modelPath, contextSize, gpu }, id, signal) {
  const key = JSON.stringify([modelPath, contextSize, gpu]);
  if (loaded?.key === key) return loaded;
  send({ type: "status", id, status: "loading", progress: 0 });
  const engine = await ensureLlama(gpu);
  await unload();
  const model = await engine.loadModel({
    modelPath,
    loadSignal: signal,
    gpuLayers: { fitContext: { contextSize } },
    onLoadProgress: (progress) => send({ type: "status", id, status: "loading", progress }),
  });
  try {
    const max = Math.min(contextSize, model.trainContextSize);
    const context = await model.createContext({ contextSize: { min: Math.min(1024, max), max }, createSignal: signal });
    loaded = { key, model, context, sequence: context.getSequence() };
    return loaded;
  } catch (error) {
    await model.dispose();
    throw error;
  }
}

async function generate({ id, messages, settings, modelPath }) {
  if (generating) throw new Error("別の回答を生成中です");
  const controller = new AbortController();
  generating = { id, controller };
  let session;
  try {
    const { model, sequence, context } = await ensureModel({ modelPath, contextSize: settings.contextSize, gpu: settings.gpu }, id, controller.signal);
    const { history, prompt } = toPrompt(messages, settings.systemPrompt);
    if (model.tokenize(prompt).length > context.contextSize * 0.75) {
      throw new Error("入力が長すぎます。添付や文章を減らすか、設定でコンテキスト長を増やしてください。");
    }
    const chatWrapper = resolveChatWrapper(model, {
      warningLogs: false,
      customWrapperSettings: {
        qwen: { thoughts: settings.thinking ? "auto" : "discourage" },
        gemma4: { reasoning: settings.thinking },
        harmony: { reasoningEffort: settings.thinking ? "high" : "low" },
      },
    });
    session = new LlamaChatSession({ contextSequence: sequence, chatWrapper });
    session.setChatHistory(history);
    send({ type: "status", id, status: "generating" });
    let tokens = 0;
    let firstTokenAt = 0;
    const result = await session.promptWithMeta(prompt, {
      signal: controller.signal,
      stopOnAbortSignal: true,
      temperature: settings.temperature,
      topP: 0.95,
      topK: 64,
      // gpt-oss は思考を完全には切れないため、上限は設けず reasoningEffort で抑える
      budgets: settings.thinking || chatWrapper.wrapperName === "Harmony" ? undefined : { thoughtTokens: 0 },
      onResponseChunk: (chunk) => {
        firstTokenAt ||= performance.now();
        tokens += chunk.tokens.length;
        if (chunk.text) send({ type: "chunk", id, kind: chunk.type === "segment" ? "thought" : "text", text: chunk.text });
      },
    });
    const seconds = (performance.now() - firstTokenAt) / 1000;
    return {
      stopReason: result.stopReason,
      tokensPerSecond: tokens > 1 && seconds > 0 ? (tokens - 1) / seconds : null,
    };
  } catch (error) {
    if (controller.signal.aborted) return { stopReason: "abort", tokensPerSecond: null };
    throw error;
  } finally {
    session?.dispose({ disposeSequence: false });
    generating = null;
  }
}

async function download({ id, uri, dirPath }) {
  if (downloads.has(id)) throw new Error("すでにダウンロード中です");
  const controller = new AbortController();
  downloads.set(id, controller);
  let lastSent = 0;
  try {
    const downloader = await createModelDownloader({
      modelUri: uri,
      dirPath,
      deleteTempFileOnCancel: false, // 中断しても続きから再開できるようにする
      onProgress: ({ totalSize, downloadedSize }) => {
        if (Date.now() - lastSent < 250) return;
        lastSent = Date.now();
        send({ type: "download", id, totalSize, downloadedSize });
      },
    });
    controller.signal.throwIfAborted();
    const file = await downloader.download({ signal: controller.signal });
    return { file };
  } catch (error) {
    if (controller.signal.aborted) return { cancelled: true };
    throw error;
  } finally {
    downloads.delete(id);
  }
}

async function hardware({ gpu }) {
  const engine = await ensureLlama(gpu);
  const names = engine.gpu ? await engine.getGpuDeviceNames() : [];
  const vram = engine.gpu ? await engine.getVramState() : { total: 0 };
  return { gpu: engine.gpu || null, gpuNames: names, vramBytes: vram.total, ramBytes: os.totalmem(), cpu: os.cpus()[0]?.model ?? "" };
}

const handlers = {
  hardware,
  generate,
  download,
  stop: ({ id }) => { if (generating?.id === id) generating.controller.abort(); },
  cancelDownload: ({ id }) => { downloads.get(id)?.abort(); },
  unload: async () => {
    if (generating) throw new Error("回答の生成中は操作できません");
    await unload();
  },
};

port.on("message", async ({ data: { callId, method, params } }) => {
  try {
    send({ type: "result", callId, value: await handlers[method](params ?? {}) });
  } catch (error) {
    send({ type: "result", callId, error: error?.message || String(error) });
  }
});
