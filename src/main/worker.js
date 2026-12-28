// 推論とダウンロードを担当する別プロセス。ここが落ちてもアプリ本体は落ちない。
import os from "node:os";
import { getLlama, createModelDownloader, readGgufFileInfo, resolveChatWrapper, GgufInsights, InsufficientMemoryError, LlamaChatSession, LlamaLogLevel } from "node-llama-cpp";
import { shrinkPages } from "./browser-tools.js";
import { characterPrompt, exampleTurns, leftCharacterPrompt, looksBack } from "./character.js";
import { registeredSheet, withCopyPrompt } from "./copy-request.js";
import { voicePrompt } from "./voice-request.js";
import { DolphinToolChatWrapper } from "./dolphin.js";
import { Gemma4ToolChatWrapper, cleanQuery } from "./gemma4.js";
import { attachedFiles, toPrompt } from "./history.js";
import { CHAT_IMAGE_PROMPT, PLAN_SCHEMA, imageRecord, isEcho } from "./image-plan.js";
import { NO_MEMORY, loadFitting } from "./model-load.js";
import { projectFilesPrompt, projectInstructions } from "./project.js";
import { SPOKEN_PROMPT } from "./speech-text.js";
import { IMAGE_ANSWER_PROMPT, IMAGE_GUIDE_PROMPT } from "./image-request.js";
import { MEMORY_EDIT_PROMPT, MEMORY_OFF_PROMPT, memoryPrompt } from "./memory.js";
import { COMPACT_AT, COMPACT_TO, SUMMARY_PROMPT, SUMMARY_SCHEMA, compactUntil, formatSummary, listRequests, splitTranscript, summaryPrompt, summaryQuestion, transcript } from "./summary.js";
import { BROWSER_TOOLS, FILE_TOOLS, MEMORY_TOOLS, PROJECT_TOOLS, WEB_TOOLS, browserPrompt, filePrompt, webPrompt } from "./tool-defs.js";
import { ASK_PLACE, NOTHING_FOUND, SEARCH_PLAN_SCHEMA, chooseQuery, onlyAnnounces, searchFailed, searchPlanPrompt, searchPlanQuestion, withResults } from "./web-request.js";

const port = process.parentPort;
const send = (message) => port.postMessage(message);

let llama = null;
let llamaGpu = null;
let cpuLlama = null; // VRAMが足りないときに使う、CPUだけのエンジン
let loaded = null; // { key, model, context, sequence, info }
let loading = null; // 読み込み中の Promise
let generating = null; // { id, controller }
const LLAMA_OPTIONS = { build: "never", skipDownload: true, progressLogs: false, logLevel: LlamaLogLevel.error };
const MIN_CONTEXT = 1024;
const GOOD_CONTEXT = 8192; // 全部をGPUに載せたとき、これより短くなるなら、一部をCPUに回して長さを保つ
const MAX_TOOL_CALLS = 25;
const MAX_BROWSER_CALLS = 45; // ブラウザの操作そのものの上限は、browser-tools.js で数える
const THOUGHT_END = "<channel|>";
const LARGE_MODEL_BYTES = 6e9;
const MAX_SEARCH_TEMPERATURE = 0.3; // 検索結果の数字や名前、ブラウザの操作を取り違えないようにする
const toolCalls = new Map(); // toolId -> 結果を受け取る関数
let nextToolId = 1;
const downloads = new Map(); // id -> AbortController

async function ensureLlama(gpu) {
  if (llama && llamaGpu === gpu) return llama;
  await unload();
  await llama?.dispose();
  llama = null;
  llama = await getLlama({ ...LLAMA_OPTIONS, gpu: gpu === "cpu" ? false : "auto" });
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
  const hasGpu = (await engine.getGpuDeviceNames()).length > 0;
  let tried = 0; // 読み込めたのに、コンテキストを作れなかったときの、GPUに載せた層の数
  const load = async (on, gpuLayers, minContext = MIN_CONTEXT) => {
    const model = await on.loadModel({
      modelPath,
      loadSignal: signal,
      gpuLayers,
      onLoadProgress: (progress) => send({ type: "status", status: "loading", progress }),
    });
    try {
      const max = Math.min(contextSize, model.trainContextSize);
      return { model, context: await model.createContext({ contextSize: { min: Math.min(minContext, max), max }, createSignal: signal }) };
    } catch (error) {
      tried = model.gpuLayers;
      await model.dispose();
      throw error;
    }
  };
  const fitContext = { contextSize };
  // GPU用のエンジンは、層を1つも載せなくてもVRAMを使うため、CPUで動かすときは別のエンジンにする
  const onCpu = async () => load(cpuLlama ??= await getLlama({ ...LLAMA_OPTIONS, gpu: false }), 0);
  try {
    let size = null;
    const { model, context } = hasGpu
      ? await loadFitting({
        full: async () => {
          size = await sizeOnGpu(engine, modelPath, contextSize);
          return load(engine, { min: size.layers, fitContext }, GOOD_CONTEXT);
        },
        partial: () => load(engine, { fitContext }),
        fewer: async () => {
          if (tried < 2) throw new Error("これ以上、層を減らせません");
          return load(engine, { max: Math.floor(tried / 2), fitContext });
        },
        cpu: onCpu, freeVram: () => untilAborted(freeVram(), signal), signal,
      })
      : await load(engine, { fitContext });
    const info = {
      gpu: hasGpu ? engine.gpu : null, gpuLayers: model.gpuLayers, totalLayers: model.fileInsights.totalLayers,
      tooBig: Boolean(size?.tooBig), contextSize: context.contextSize, loadMs: performance.now() - startedAt,
    };
    loaded = { key: modelKey({ modelPath, contextSize, gpu }), model, context, sequence: context.getSequence(), info };
    send({ type: "status", status: "ready" });
    return loaded;
  } catch (error) {
    throw error instanceof InsufficientMemoryError ? new Error(NO_MEMORY) : error;
  }
}

/** モデルの層の数と、ほかのアプリを閉じても、全部はGPUに載らない大きさか（tooBig）。 */
async function sizeOnGpu(engine, modelPath, contextSize) {
  const insights = await GgufInsights.from(await readGgufFileInfo(modelPath), engine);
  const layers = insights.totalLayers;
  const model = await insights.estimateModelResourceRequirementsV2({ gpuLayers: layers });
  const context = await insights.estimateContextResourceRequirementsV2({ contextSize: Math.min(contextSize, insights.trainContextSize ?? contextSize), modelGpuLayers: layers, sequences: 1 });
  const { total, unifiedSize } = await engine.getVramState();
  return { layers, tooBig: model.gpuVram + context.gpuVram + engine.vramPaddingSize > (total > unifiedSize ? total - unifiedSize : total) };
}

/** 読み上げが使っているVRAMを空けるよう、本体側に頼む。 */
function freeVram() {
  return new Promise((resolve) => {
    const toolId = nextToolId++;
    toolCalls.set(toolId, () => {
      toolCalls.delete(toolId);
      resolve();
    });
    send({ type: "free-vram", toolId });
  });
}

/** ファイル操作とWeb検索を本体側に依頼し、結果だけを受け取る関数を作る。 */
function toolRequester(id, signal, readLimit, maxCalls, onTool) {
  let count = 0;
  return (name, params) => new Promise((resolve) => {
    if (++count > maxCalls) return resolve({ error: "1回の回答で使える操作の上限に達しました。ここまでの結果をまとめてください" });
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
}

const buildFunctions = (defs, request) => Object.fromEntries(Object.entries(defs).map(([name, def]) => [name, { ...def, handler: (params) => request(name, cleanQuery(params)) }]));

/** 決まった形のJSONを1つ書かせる。 */
async function askJson({ model, sequence }, { system, question, schema, signal, maxTokens = 800 }) {
  const chatWrapper = resolveChatWrapper(model, {
    warningLogs: false,
    customWrapperSettings: { qwen: { thoughts: "discourage" }, gemma4: { reasoning: false }, harmony: { reasoningEffort: "low" } },
  });
  const grammar = await model.llama.createGrammarForJsonSchema(schema);
  const session = new LlamaChatSession({ contextSequence: sequence, chatWrapper, systemPrompt: system });
  try {
    return grammar.parse(await session.prompt(question, { signal, grammar, temperature: 0, maxTokens, budgets: { thoughtTokens: 0 } }));
  } finally {
    session.dispose({ disposeSequence: false });
  }
}

/**
 * モデルに任せず、アプリが検索する。検索を呼び出さずに「調べます」とだけ答えるモデルがあるため。
 * 結果を使って答えられるなら { results, page }、決まった文章で答えるなら { reply }、許可されなければ { denied } を返す。
 */
async function searchFirst({ id, search, messages, web, facts, request, signal }) {
  send({ type: "stage", id, stage: "search-plan" });
  const plan = await askJson(loaded, {
    system: searchPlanPrompt(web.today), question: searchPlanQuestion(messages, facts), schema: SEARCH_PLAN_SCHEMA, signal, maxTokens: 150,
  }).catch((error) => {
    if (signal.aborted) throw error;
    return null; // 言葉を決められなくても、質問の文章で検索する
  });
  const query = chooseQuery(search, plan, messages, facts);
  if (!query) return { reply: ASK_PLACE };
  const { results, error, denied } = await request("web_search", { query, kind: search.kind });
  signal.throwIfAborted();
  if (denied) return { denied };
  if (error) return { reply: searchFailed(error) };
  if (!results.length) return { reply: NOTHING_FOUND };
  // 自分でページを開けないモデルのために、いちばん関係のありそうなページを読んでおく
  const page = web.weak ? await request("web_read", { url: results[0].url }) : null;
  signal.throwIfAborted();
  return { results, page: page?.content ? page : null };
}

/** 発言をAIに渡すときの、おおよそのトークン数。 */
const messageCounter = (countTokens, options) => (message) => {
  const { history } = toPrompt([message, { role: "user", content: "" }], "", options);
  return history.reduce((sum, item) => sum + countTokens(item.text ?? JSON.stringify(item.response)), 0);
};

/** 会話を、前の要約に足しながら要約する。 */
async function summarizeMessages({ model, context, sequence }, { messages, previous = "", signal }) {
  const parts = splitTranscript(transcript(messages), context.contextSize * 0.5, (text) => model.tokenize(text).length);
  let summary = previous;
  for (const part of parts) {
    const result = await askJson({ model, sequence }, { system: SUMMARY_PROMPT, question: summaryQuestion(summary, part), schema: SUMMARY_SCHEMA, maxTokens: 2000, signal }).catch((error) => {
      if (signal.aborted) throw error;
      return {}; // 途中で切れて、JSONとして読めない
    });
    summary = formatSummary(result);
    if (!summary) return listRequests(previous, messages);
  }
  return summary;
}

async function generate({ id, messages, settings, modelPath, textTools, withExamples, folders, project, character, web, browser, memory, imageTopic, summary, spoken, copy }) {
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
    const { prompt: question } = toPrompt(messages, "", { namesOnly });
    const questionTokens = countTokens(question);
    let summaryText = summary?.text ?? "";
    let upTo = summary?.upTo ?? 0; // ここまでの発言は、要約だけを渡す
    // 履歴が長くなったら、古い部分を捨てずに要約する
    const countMessage = messageCounter(countTokens, { namesOnly });
    const past = messages.slice(upTo, -1).reduce((sum, message) => sum + countMessage(message), 0);
    if (past + questionTokens + countTokens(summaryText) > context.contextSize * COMPACT_AT) {
      const until = compactUntil(messages, upTo, context.contextSize * COMPACT_TO - questionTokens, countMessage);
      if (until > upTo) {
        send({ type: "status", id, status: "summarizing" });
        summaryText = await summarizeMessages(loaded, { messages: messages.slice(upTo, until), previous: summaryText, signal: controller.signal });
        upTo = until;
        send({ type: "summary", id, text: summaryText, upTo });
      }
    }
    // 要約した部分の添付ファイルは、参考ファイルと同じように渡す
    const projectFiles = [...(namesOnly ? attached : attachedFiles(messages.slice(0, upTo))), ...(project?.files ?? [])];
    // 参考ファイルは、収まるなら全文を渡し、長ければツールで必要な部分だけを読ませる
    const fullFiles = projectFiles.length ? projectFilesPrompt(projectFiles, { full: true }) : "";
    const projectTools = projectFiles.length > 0 && (namesOnly || fullFiles.length > context.contextSize * 8 || countTokens(fullFiles) + questionTokens > context.contextSize * 0.5);

    let toolMs = 0;
    let lastTokenAt = 0;
    let webUsed = false;
    const ask = toolRequester(id, controller.signal, Math.floor(context.contextSize * 0.25), browser ? MAX_BROWSER_CALLS : MAX_TOOL_CALLS, (ms) => {
      lastTokenAt = 0;
      toolMs += ms;
    });
    const request = (name, params) => {
      if (/^(?:web|browser)_/.test(name)) webUsed = true;
      return ask(name, params);
    };

    const speaking = copy === "character" ? null : character;
    /** found は、アプリが先に検索した結果。なければ、検索するかどうかをモデルに任せる。 */
    const answer = async (found) => {
      // 貼り付け用の形は、指示の側に書くと小さいモデルが守らないため、質問に添える
      const prompt = withCopyPrompt(copy, found?.results ? withResults(question, found) : question);
      // 検索を任せられないモデルには、結果だけを渡して答えさせる
      const webTools = web && !(found?.results && web.weak);
      const useTools = Boolean(folders || webTools || browser || memory?.canEdit || projectTools);
      // 考える過程がないと、モデルがツールを呼び出さずに済ませてしまうことが多い
      const thinking = settings.thinking || useTools;
      const system = [
        settings.systemPrompt,
        memory?.texts.length && memoryPrompt(memory.texts),
        project && projectInstructions(project),
        projectFiles.length && (projectTools ? projectFilesPrompt(projectFiles, { full: false }) : fullFiles),
        folders && filePrompt(folders.names, folders.files),
        web && (webTools ? webPrompt(web.today) : `今日は${web.today}です。`),
        browser && browserPrompt({ url: browser.url, canSearch: Boolean(webTools) }),
        memory?.canEdit && MEMORY_EDIT_PROMPT,
        memory?.off && MEMORY_OFF_PROMPT,
        summaryText && summaryPrompt(summaryText),
        speaking ? characterPrompt(speaking, messages) : leftCharacterPrompt(messages),
        character && !speaking && registeredSheet(character),
        speaking && voicePrompt(speaking, messages.at(-1).content),
        spoken && SPOKEN_PROMPT,
        { guide: IMAGE_GUIDE_PROMPT, answer: IMAGE_ANSWER_PROMPT }[imageTopic],
        imageRecord(messages),
      ].filter(Boolean).join("\n\n");
      const { history } = toPrompt(messages.slice(upTo), system, { namesOnly });
      if (speaking && withExamples && !looksBack(messages.at(-1).content)) history.splice(1, 0, ...exampleTurns(speaking));
      if (countTokens(prompt) + countTokens(system) > context.contextSize * 0.75) {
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
      if (useTools && textTools) chatWrapper = new DolphinToolChatWrapper();
      // Web検索だけなら、回答を早く始められるよう短くする。Gemma 4の12B以上は、考えなくても正しく検索できる
      const webOnly = !folders && !projectTools;
      // ブラウザ操作では、考えないと、していない操作を「した」と答えることがある
      const toolThoughtTokens = !webOnly ? 1024 : !browser && chatWrapper.wrapperName === "Gemma 4" && model.size > LARGE_MODEL_BYTES ? 0 : 512;
      session?.dispose({ disposeSequence: false });
      session = new LlamaChatSession({ contextSequence: sequence, chatWrapper, ...(browser && { contextShift: { strategy: shrinkPages } }) });
      session.setChatHistory(history);
      send({ type: "status", id, status: "generating" });
      const promptedAt = performance.now();
      let tokens = 0;
      let firstTokenAt = 0;
      let writingMs = 0; // 検索や確認の待ち時間を除いた、文章を書いていた時間
      let text = "";
      lastTokenAt = 0;
      const result = await session.promptWithMeta(prompt, {
        signal: controller.signal,
        stopOnAbortSignal: true,
        temperature: found?.results || browser ? Math.min(settings.temperature, MAX_SEARCH_TEMPERATURE) : settings.temperature,
        maxTokens: settings.maxTokens,
        ...(useTools && {
          functions: buildFunctions({ ...(folders && FILE_TOOLS), ...(projectTools && PROJECT_TOOLS), ...(webTools && WEB_TOOLS), ...(browser && BROWSER_TOOLS), ...(memory?.canEdit && MEMORY_TOOLS) }, request),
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
          if (!chunk.text) return;
          if (chunk.type !== "segment") {
            text += chunk.text;
            // Gemma 4は、操作の後に、考えた内容を返事として書き始めることがある。終わりの記号が出たら、それまでの分を取り消す
            const leaked = text.lastIndexOf(THOUGHT_END);
            if (leaked >= 0) {
              text = text.slice(leaked + THOUGHT_END.length);
              send({ type: "retry", id });
              if (text) send({ type: "chunk", id, kind: "text", text });
              return;
            }
          }
          send({ type: "chunk", id, kind: chunk.type === "segment" ? "thought" : "text", text: chunk.text });
        },
      });
      return {
        text,
        stopReason: result.stopReason,
        tokensPerSecond: tokens && writingMs ? tokens / (writingMs / 1000) : null,
        stats: { ...info, waitMs: readyAt - startedAt, readMs: firstTokenAt ? firstTokenAt - promptedAt : null, toolMs, tokens },
      };
    };

    const searchAndAnswer = async (search) => {
      const facts = [...(memory?.texts ?? []), summaryText, project?.instructions, settings.systemPrompt].filter(Boolean);
      const found = await searchFirst({ id, search, messages, web, facts, request, signal: controller.signal });
      if (!found.reply) return answer(found);
      send({ type: "chunk", id, kind: "text", text: found.reply });
      return { stopReason: "eogToken", tokensPerSecond: null };
    };

    if (web?.search) {
      const { text: _text, ...result } = await searchAndAnswer(web.search);
      return result;
    }
    const { text, ...result } = await answer(null);
    if (!web || webUsed || result.stopReason === "abort" || !onlyAnnounces(text)) return result;
    // 「調べます」とだけ言って終わったら、その返事を取り消し、検索して答え直す
    send({ type: "retry", id });
    const { text: _text, ...retried } = await searchAndAnswer(web.fallback);
    return retried;
  } catch (error) {
    if (controller.signal.aborted) return { stopReason: "abort", tokensPerSecond: null };
    throw error;
  } finally {
    session?.dispose({ disposeSequence: false });
    generating = null;
  }
}

/** 読み込んだモデルで task を行う。止められたら null を返す。 */
async function withModel({ id, modelPath, settings }, task) {
  if (generating) throw new Error("別の回答を生成中です");
  const controller = new AbortController();
  generating = { id, controller };
  try {
    return await task(await ensureModel({ modelPath, contextSize: settings.contextSize, gpu: settings.gpu }, controller.signal), controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return null;
    throw error;
  } finally {
    generating = null;
  }
}

const decide = (request) => withModel(request, (engine, signal) => askJson(engine, { ...request, signal }));

/** 会話全体の要約（text）と、forImage なら、会話の内容から作った画像の指示（prompt）を返す。 */
const summarize = ({ messages, summary, forImage, ...request }) => withModel(request, async (engine, signal) => {
  const { model, context } = engine;
  const recent = messages.slice(summary?.upTo ?? 0);
  const previous = summary?.text ?? "";
  if (!forImage) return { text: await summarizeMessages(engine, { messages: recent, previous, signal }) };
  const whole = [previous && `これまでの要約:\n${previous}`, ...transcript(recent)].filter(Boolean).join("\n\n");
  const source = model.tokenize(whole).length > context.contextSize * 0.6 ? await summarizeMessages(engine, { messages: recent, previous, signal }) : whole;
  const { prompt } = await askJson(engine, { system: CHAT_IMAGE_PROMPT, question: `【会話】\n${source}\n\nこの会話で決まった内容を、1枚の画像の説明にしてください。`, schema: PLAN_SCHEMA, signal });
  return { prompt: isEcho(prompt) ? "" : prompt.trim() };
});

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
  return { gpu: names.length ? engine.gpu : null, gpuNames: names, vramBytes: vram.total, vramFreeBytes: vram.free, sharedBytes: vram.unifiedSize, ramBytes: os.totalmem(), cpu: os.cpus()[0]?.model ?? "", loaded: loaded?.info ?? null, loading: Boolean(loading) };
}

const handlers = {
  hardware,
  generate,
  decide,
  summarize,
  prepare: async (options) => (await ensureModel(options)).info,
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
