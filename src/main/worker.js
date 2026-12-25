// 推論とダウンロードを担当する別プロセス。ここが落ちてもアプリ本体は落ちない。
import os from "node:os";
import { getLlama, createModelDownloader, resolveChatWrapper, LlamaChatSession, LlamaLogLevel } from "node-llama-cpp";
import { Gemma4ToolChatWrapper, cleanQuery } from "./gemma4.js";
import { toPrompt } from "./history.js";
import { projectFilesPrompt, projectInstructions } from "./project.js";
import { FILE_TOOLS, PROJECT_TOOLS, WEB_TOOLS, filePrompt, webPrompt } from "./tool-defs.js";

const port = process.parentPort;
const send = (message) => port.postMessage(message);

let llama = null;
let llamaGpu = null;
let loaded = null; // { key, model, context, sequence }
let generating = null; // { id, controller }
const MAX_TOOL_CALLS = 25;
const toolCalls = new Map(); // toolId -> 結果を受け取る関数
let nextToolId = 1;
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

/** ファイル操作とWeb検索は本体側に依頼し、結果だけを受け取る。 */
function buildFunctions(defs, id, signal, readLimit) {
  let count = 0;
  const request = (name, params) => new Promise((resolve) => {
    if (++count > MAX_TOOL_CALLS) return resolve({ error: "1回の回答で使える操作の上限に達しました。ここまでの結果をまとめてください" });
    const toolId = nextToolId++;
    const finish = (result) => {
      toolCalls.delete(toolId);
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => finish({ error: "停止されました" });
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort);
    toolCalls.set(toolId, finish);
    send({ type: "tool-call", id, toolId, name, params, readLimit });
  });
  return Object.fromEntries(Object.entries(defs).map(([name, def]) => [name, { ...def, handler: (params) => request(name, cleanQuery(params)) }]));
}

async function generate({ id, messages, settings, modelPath, folder, project, web }) {
  if (generating) throw new Error("別の回答を生成中です");
  const controller = new AbortController();
  generating = { id, controller };
  let session;
  const projectFiles = project?.files ?? [];
  // ファイルやWebページの中身を読み込む余裕を持たせる
  const contextSize = folder || web || projectFiles.length ? Math.max(settings.contextSize, 16384) : settings.contextSize;
  try {
    const { model, sequence, context } = await ensureModel({ modelPath, contextSize, gpu: settings.gpu }, id, controller.signal);
    const countTokens = (text) => model.tokenize(text).length;
    const { prompt } = toPrompt(messages, "");
    const promptTokens = countTokens(prompt);
    // 参考ファイルは、収まるなら全文を渡し、長ければツールで必要な部分だけを読ませる
    const fullFiles = projectFiles.length ? projectFilesPrompt(projectFiles, { full: true }) : "";
    const projectTools = fullFiles.length > context.contextSize * 8 || countTokens(fullFiles) + promptTokens > context.contextSize * 0.5;
    const useTools = Boolean(folder || web || (projectFiles.length && projectTools));
    // 考える過程がないと、モデルがツールを呼び出さずに済ませてしまうことが多い
    const thinking = settings.thinking || useTools;
    const system = [
      settings.systemPrompt,
      project && projectInstructions(project),
      projectFiles.length && (projectTools ? projectFilesPrompt(projectFiles, { full: false }) : fullFiles),
      folder && filePrompt(folder.name, folder.files),
      web && webPrompt(web.today),
    ].filter(Boolean).join("\n\n");
    const { history } = toPrompt(messages, system);
    if (promptTokens + countTokens(system) > context.contextSize * 0.75) {
      throw new Error("入力が長すぎます。添付、文章、指示を減らすか、設定でコンテキスト長を増やしてください。");
    }
    let chatWrapper = resolveChatWrapper(model, {
      warningLogs: false,
      customWrapperSettings: {
        qwen: { thoughts: thinking ? "auto" : "discourage" },
        gemma4: { reasoning: thinking },
        harmony: { reasoningEffort: thinking ? "high" : "low" },
      },
    });
    if (useTools && chatWrapper.wrapperName === "Gemma 4") chatWrapper = new Gemma4ToolChatWrapper({ reasoning: thinking });
    session = new LlamaChatSession({ contextSequence: sequence, chatWrapper });
    session.setChatHistory(history);
    send({ type: "status", id, status: "generating" });
    let tokens = 0;
    let firstTokenAt = 0;
    const result = await session.promptWithMeta(prompt, {
      signal: controller.signal,
      stopOnAbortSignal: true,
      temperature: settings.temperature,
      ...(useTools && {
        functions: buildFunctions({ ...(folder && FILE_TOOLS), ...(projectFiles.length && projectTools && PROJECT_TOOLS), ...(web && WEB_TOOLS) }, id, controller.signal, Math.floor(context.contextSize * 0.25)),
        documentFunctionParams: true,
        maxParallelFunctionCalls: 1,
      }),
      topP: 0.95,
      topK: 64,
      // gpt-oss は思考を完全には切れないため、上限は設けず reasoningEffort で抑える
      budgets: settings.thinking || chatWrapper.wrapperName === "Harmony" ? undefined : { thoughtTokens: useTools ? 1024 : 0 },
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
  toolResult: ({ toolId, result }) => { toolCalls.get(toolId)?.(result); },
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
