// 推論とダウンロードを担当する別プロセス。ここが落ちてもアプリ本体は落ちない。
import os from "node:os";
import { getLlama, createModelDownloader, resolveChatWrapper, InsufficientMemoryError, LlamaChatSession, LlamaLogLevel } from "node-llama-cpp";
import { Gemma4ToolChatWrapper, cleanQuery } from "./gemma4.js";
import { attachedFiles, toPrompt } from "./history.js";
import { projectFilesPrompt, projectInstructions } from "./project.js";
import { IMAGE_ANSWER_PROMPT, IMAGE_GUIDE_PROMPT } from "./image-request.js";
import { MEMORY_EDIT_PROMPT, MEMORY_OFF_PROMPT, memoryPrompt } from "./memory.js";
import { FILE_TOOLS, MEMORY_TOOLS, PROJECT_TOOLS, WEB_TOOLS, filePrompt, webPrompt } from "./tool-defs.js";

const port = process.parentPort;
const send = (message) => port.postMessage(message);

let llama = null;
let llamaGpu = null;
let loaded = null; // { key, model, context, sequence, info }
let loading = null; // 読み込み中の Promise
let generating = null; // { id, controller }
const MAX_TOOL_CALLS = 25;
const LARGE_MODEL_BYTES = 6e9;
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
  const { total, free, unifiedSize } = await llama.getVramState();
  // 専用GPUと内蔵GPUの両方が見えるとき、llama.cppは専用GPUだけを使うのに、VRAMは合計で返ってくる。
  // そのまま使うと載りきらない量を割り当てて極端に遅くなるため、専用GPUの分だけに制限する
  if (unifiedSize > 0 && total > unifiedSize) await llama.setVramCap(Math.max(0, total - unifiedSize - (total - free)));
  return llama;
}

async function unload() {
  const current = loaded;
  loaded = null;
  await current?.context.dispose();
  await current?.model.dispose();
}

/** 先読みと回答が重なっても、読み込みは1つずつ行う。 */
async function ensureModel(options, signal) {
  while (loading) await untilAborted(loading.catch(() => {}), signal);
  if (loaded?.key === modelKey(options)) return loaded;
  loading = loadModel(options, signal);
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

function untilAborted(promise, signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return Promise.race([promise, new Promise((_, reject) => { signal.addEventListener("abort", () => reject(signal.reason), { once: true }); })]);
}

const modelKey = ({ modelPath, contextSize, gpu }) => JSON.stringify([modelPath, contextSize, gpu]);

async function loadModel({ modelPath, contextSize, gpu }, signal) {
  const startedAt = performance.now();
  send({ type: "status", status: "loading", progress: 0 });
  const engine = await ensureLlama(gpu);
  await unload();
  const load = (gpuLayers) => engine.loadModel({
    modelPath,
    loadSignal: signal,
    gpuLayers,
    onLoadProgress: (progress) => send({ type: "status", status: "loading", progress }),
  });
  const model = await load({ fitContext: { contextSize } }).catch((error) => {
    // ほかのアプリがVRAMを使い切っているときは、遅くてもCPUで動かす
    if (error instanceof InsufficientMemoryError) return load(0);
    throw error;
  });
  try {
    const max = Math.min(contextSize, model.trainContextSize);
    const context = await model.createContext({ contextSize: { min: Math.min(1024, max), max }, createSignal: signal });
    const info = {
      gpu: (await engine.getGpuDeviceNames()).length ? engine.gpu : null, gpuLayers: model.gpuLayers, totalLayers: model.fileInsights.totalLayers,
      contextSize: context.contextSize, loadMs: performance.now() - startedAt,
    };
    loaded = { key: modelKey({ modelPath, contextSize, gpu }), model, context, sequence: context.getSequence(), info };
    send({ type: "status", status: "ready" });
    return loaded;
  } catch (error) {
    await model.dispose();
    throw error;
  }
}

/** ファイル操作とWeb検索は本体側に依頼し、結果だけを受け取る。 */
function buildFunctions(defs, id, signal, readLimit, onTool) {
  let count = 0;
  const request = (name, params) => new Promise((resolve) => {
    if (++count > MAX_TOOL_CALLS) return resolve({ error: "1回の回答で使える操作の上限に達しました。ここまでの結果をまとめてください" });
    const toolId = nextToolId++;
    const startedAt = performance.now();
    const finish = (result) => {
      onTool(performance.now() - startedAt);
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

async function generate({ id, messages, settings, modelPath, folders, project, web, memory, imageTopic }) {
  if (generating) throw new Error("別の回答を生成中です");
  const controller = new AbortController();
  generating = { id, controller };
  let session;
  const startedAt = performance.now();
  try {
    const { model, sequence, context, info } = await ensureModel({ modelPath, contextSize: settings.contextSize, gpu: settings.gpu }, controller.signal);
    const readyAt = performance.now();
    const countTokens = (text) => model.tokenize(text).length;
    // 長い添付は、そのまま渡すと入りきらない。参考ファイルと同じように、ツールで必要な部分だけを読ませる
    const attached = attachedFiles(messages);
    const attachedLength = attached.reduce((sum, file) => sum + file.text.length, 0);
    const namesOnly = attachedLength > context.contextSize * 8 || attached.reduce((sum, file) => sum + countTokens(file.text), 0) > context.contextSize * 0.4;
    const { prompt } = toPrompt(messages, "", { namesOnly });
    const promptTokens = countTokens(prompt);
    const projectFiles = [...(namesOnly ? attached : []), ...(project?.files ?? [])];
    // 参考ファイルは、収まるなら全文を渡し、長ければツールで必要な部分だけを読ませる
    const fullFiles = projectFiles.length ? projectFilesPrompt(projectFiles, { full: true }) : "";
    const projectTools = namesOnly || fullFiles.length > context.contextSize * 8 || countTokens(fullFiles) + promptTokens > context.contextSize * 0.5;
    const useTools = Boolean(folders || web || memory?.canEdit || (projectFiles.length && projectTools));
    // 考える過程がないと、モデルがツールを呼び出さずに済ませてしまうことが多い
    const thinking = settings.thinking || useTools;
    const system = [
      settings.systemPrompt,
      memory?.texts.length && memoryPrompt(memory.texts),
      project && projectInstructions(project),
      projectFiles.length && (projectTools ? projectFilesPrompt(projectFiles, { full: false }) : fullFiles),
      folders && filePrompt(folders.names, folders.files),
      web && webPrompt(web.today),
      memory?.canEdit && MEMORY_EDIT_PROMPT,
      memory?.off && MEMORY_OFF_PROMPT,
      { guide: IMAGE_GUIDE_PROMPT, answer: IMAGE_ANSWER_PROMPT }[imageTopic],
    ].filter(Boolean).join("\n\n");
    const { history } = toPrompt(messages, system, { namesOnly });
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
    // Web検索だけなら、回答を早く始められるよう短くする。Gemma 4の12B以上は、考えなくても正しく検索できる
    const webOnly = !folders && !(projectFiles.length && projectTools);
    const toolThoughtTokens = !webOnly ? 1024 : chatWrapper.wrapperName === "Gemma 4" && model.size > LARGE_MODEL_BYTES ? 0 : 512;
    session = new LlamaChatSession({ contextSequence: sequence, chatWrapper });
    session.setChatHistory(history);
    send({ type: "status", id, status: "generating" });
    let tokens = 0;
    let firstTokenAt = 0;
    let lastTokenAt = 0;
    let writingMs = 0; // 検索や確認の待ち時間を除いた、文章を書いていた時間
    let toolMs = 0;
    const onTool = (ms) => {
      lastTokenAt = 0;
      toolMs += ms;
    };
    const result = await session.promptWithMeta(prompt, {
      signal: controller.signal,
      stopOnAbortSignal: true,
      temperature: settings.temperature,
      maxTokens: settings.maxTokens,
      ...(useTools && {
        functions: buildFunctions({ ...(folders && FILE_TOOLS), ...(projectFiles.length && projectTools && PROJECT_TOOLS), ...(web && WEB_TOOLS), ...(memory?.canEdit && MEMORY_TOOLS) }, id, controller.signal, Math.floor(context.contextSize * 0.25), onTool),
        documentFunctionParams: true,
        maxParallelFunctionCalls: 1,
      }),
      topP: 0.95,
      topK: 64,
      // gpt-oss は思考を完全には切れないため、上限は設けず reasoningEffort で抑える
      budgets: settings.thinking || chatWrapper.wrapperName === "Harmony" ? undefined : { thoughtTokens: useTools ? toolThoughtTokens : 0 },
      onResponseChunk: (chunk) => {
        const now = performance.now();
        firstTokenAt ||= now;
        if (lastTokenAt) {
          writingMs += now - lastTokenAt;
          tokens += chunk.tokens.length;
        }
        lastTokenAt = now;
        if (chunk.text) send({ type: "chunk", id, kind: chunk.type === "segment" ? "thought" : "text", text: chunk.text });
      },
    });
    return {
      stopReason: result.stopReason,
      tokensPerSecond: tokens && writingMs ? tokens / (writingMs / 1000) : null,
      stats: { ...info, waitMs: readyAt - startedAt, readMs: firstTokenAt ? firstTokenAt - readyAt : null, toolMs, tokens },
    };
  } catch (error) {
    if (controller.signal.aborted) return { stopReason: "abort", tokensPerSecond: null };
    throw error;
  } finally {
    session?.dispose({ disposeSequence: false });
    generating = null;
  }
}

/** 決まった形のJSONだけを返させる。画像の依頼の振り分けに使う。止められたら null を返す。 */
async function decide({ id, modelPath, settings, system, question, schema }) {
  if (generating) throw new Error("別の回答を生成中です");
  const controller = new AbortController();
  generating = { id, controller };
  let session;
  try {
    const { model, sequence } = await ensureModel({ modelPath, contextSize: settings.contextSize, gpu: settings.gpu }, controller.signal);
    const chatWrapper = resolveChatWrapper(model, {
      warningLogs: false,
      customWrapperSettings: { qwen: { thoughts: "discourage" }, gemma4: { reasoning: false }, harmony: { reasoningEffort: "low" } },
    });
    const grammar = await llama.createGrammarForJsonSchema(schema);
    session = new LlamaChatSession({ contextSequence: sequence, chatWrapper, systemPrompt: system });
    const text = await session.prompt(question, { signal: controller.signal, grammar, temperature: 0, maxTokens: 800, budgets: { thoughtTokens: 0 } });
    return grammar.parse(text);
  } catch (error) {
    if (controller.signal.aborted) return null;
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
  const vram = engine.gpu ? await engine.getVramState() : { total: 0, free: 0, unifiedSize: 0 };
  return { gpu: names.length ? engine.gpu : null, gpuNames: names, vramBytes: vram.total, vramFreeBytes: vram.free, sharedBytes: vram.unifiedSize, ramBytes: os.totalmem(), cpu: os.cpus()[0]?.model ?? "", loaded: loaded?.info ?? null };
}

const handlers = {
  hardware,
  generate,
  decide,
  prepare: async (options) => { await ensureModel(options); },
  download,
  toolResult: ({ toolId, result }) => { toolCalls.get(toolId)?.(result); },
  stop: ({ id }) => { if (generating?.id === id) generating.controller.abort(); },
  cancelDownload: ({ id }) => { downloads.get(id)?.abort(); },
};

port.on("message", async ({ data: { callId, method, params } }) => {
  try {
    send({ type: "result", callId, value: await handlers[method](params ?? {}) });
  } catch (error) {
    send({ type: "result", callId, error: error?.message || String(error) });
  }
});
