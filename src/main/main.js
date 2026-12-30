import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, net, Notification, safeStorage, screen, shell, utilityProcess, Menu } from "electron";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Backup, recoverReplace } from "./backup.js";
import { CATALOG, findInCatalog, recommendModel, temperatureFor } from "./catalog.js";
import { decodeText } from "./decode.js";
import { DocumentReader } from "./document-reader.js";
import { isDocument } from "./documents.js";
import { Engine } from "./engine.js";
import { FileTools, MAX_DOCUMENT_BYTES, rejectOverlap, rejectRoot } from "./files.js";
import { BrowserPane } from "./browser.js";
import { BrowserTools, siteOf, toRecord } from "./browser-tools.js";
import { SAMPLE_SECONDS, VOICE_LIMITS, cleanCharacter } from "./character.js";
import { copyRequest } from "./copy-request.js";
import { chooseGpu } from "./gpu.js";
import { attachedFiles } from "./history.js";
import { ImageMaker } from "./image.js";
import { MERGE_PROMPT, PLAN_PROMPT, PLAN_SCHEMA, isEcho, joinPrompts, mergeQuestion, planQuestion, previousImage } from "./image-plan.js";
import {
  NEGATIVE_PROMPT, PHRASE_SCHEMA, REPHRASE_PROMPT, TAG_PROMPT, TRANSLATE_PROMPT, cleanNegative, cleanRephrase, cleanTranslation, guardNegative, needsEnglish, negativeQuestion, rejectPrompt,
  rephraseQuestion, translateQuestion,
} from "./image-prompt.js";
import { INTENT_PROMPT, INTENT_SCHEMA, asksForImage } from "./image-request.js";
import {
  MEMORY_DRAFT_PROMPT, MEMORY_DRAFT_SCHEMA, MEMORY_SUGGEST_PROMPT, MEMORY_SUGGEST_SCHEMA, cleanMemoryDraft, memoryLine, memoryQuestion, mentionsMemory, requestedScope, runMemoryTool, usableMemories,
} from "./memory.js";
import { MAX_NEGATIVE, splitItems } from "./negative.js";
import { runProjectTool } from "./project.js";
import { Separator } from "./separator.js";
import { Storage } from "./storage.js";
import { Store } from "./store.js";
import { TITLE_PROMPT, TITLE_SCHEMA, cleanTitle, titleQuestion } from "./title.js";
import { TurnJudge } from "./turn-judge.js";
import { Updater, isNewer } from "./update.js";
import { ModelFiles } from "./model-files.js";
import { SEPARATE_FILE, VOICE_MODELS } from "./voice-models.js";
import { VOICE_CAPTION_PROMPT, VOICE_CAPTION_SCHEMA, voiceCaptionQuestion } from "./voice-request.js";
import { Voice, fitsGpu, fromWav, toWav } from "./voice.js";
import { fallbackRequest, searchRequest } from "./web-request.js";
import { WebTools, hasLocalData, knownUrls } from "./web.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const MIN_CONTEXT = 16384;

if (process.env.LOCALCHAT_DATA_DIR) app.setPath("userData", process.env.LOCALCHAT_DATA_DIR);
if (!app.requestSingleInstanceLock()) app.quit();

let window = null;
const store = new Store(app.getPath("userData"));
const engine = new Engine();
const documents = new DocumentReader(() => utilityProcess.fork(path.join(here, "document-worker.js"), [], { serviceName: "document-reader" }));
const separator = new Separator(() => utilityProcess.fork(path.join(here, "separate-worker.js"), [], { serviceName: "voice-separator" }));
const downloader = new Engine(); // モデルの切り替えで engine を再起動しても、ダウンロードは続ける
const updater = new Updater({ fetch: (url, options) => net.fetch(url, options), dir: path.join(app.getPath("userData"), "updates") });
const imageMaker = new ImageMaker({
  fetch: (url, options) => net.fetch(url, options), modelsDir: path.join(app.getPath("userData"), "image-models"), imagesDir: store.imagesDir,
  exe: path.join(process.env.LOCALCHAT_SD_DIR ?? path.join(process.resourcesPath, "sd"), process.platform === "win32" ? "sd-cli.exe" : "sd-cli"),
});
const voiceModels = new ModelFiles({ fetch: (url, options) => net.fetch(url, options), modelsDir: path.join(app.getPath("userData"), "voice-models"), models: VOICE_MODELS });
const voice = new Voice({
  exe: path.join(process.env.LOCALCHAT_SPEECH_DIR ?? path.join(process.resourcesPath, "speech"), process.platform === "win32" ? "speech.exe" : "speech"),
  modelsDir: voiceModels.modelsDir, voicesDir: store.voicesDir, gpuDevice: () => engine.gpuDevice, chooseDevice: chooseVoiceDevice,
  turnJudge: new TurnJudge({
    fork: () => utilityProcess.fork(path.join(here, "turn-worker.js"), [], { serviceName: "turn-judge" }),
    model: path.join(process.env.LOCALCHAT_TURN_DIR ?? path.join(process.resourcesPath, "turn"), "smart-turn.onnx"),
  }),
});
const browser = new BrowserPane({ window: () => window, notify: (event) => notify(event) });
const backup = new Backup(store, { version: app.getVersion(), checkFolder: async (folder, others) => folder === await fs.realpath(folder).catch(() => null) && (await fs.stat(folder)).isDirectory() && !folderProblem(folder, others) });
const storage = new Storage({ store, imageMaker, voiceModels, previousDir: backup.previous });
let backupRun = null; // バックアップの作成か読み込みを止めるための AbortController
let backupFile = null; // 最後に作ったバックアップの場所
let restored = null; // 復元の結果。画面を作り直した後に知らせる
let modelDownloads = 0; // 受け取っている途中の、会話用のモデルの数
let notification = null; // 表示中のWindowsの通知。押したことを受け取れるよう残しておく
const stoppedIds = new Set(); // 本人が止めた依頼のID。エンジンに渡す前に止められた分も、始めないようにする
let imageRun = null; // { id, controller } 画像の作成中だけ存在する
const MIN_WINDOW = { minWidth: 720, minHeight: 500 };
const notify = (event) => window?.webContents.send("engine-event", event);

/* ---------- AIによるファイル操作、参考ファイルの参照、Web検索 ---------- */
// { id, root, web, projectFiles, denied, controller }。root と web は、使わないとき null。回答の生成中だけ存在し、その間だけ操作を受け付ける
let activeRun = null;
let generating = null; // 作っている間だけ { id, done }。done は、終わると解決する
let background = null; // { stop, done } 会話の題や、覚える内容の案を作っている間だけ存在する
let gpuReady = null; // 使うGPUを決める処理。起動時に1回だけ行う
let updateDownload = null; // 更新のダウンロードを止めるための AbortController
let readyUpdate = null; // ダウンロード済みのインストーラーの場所
let confirming = null; // { requestId, resolve } 確認画面の回答待ち

function askUser(request) {
  return new Promise((resolve) => {
    const requestId = randomUUID();
    confirming = { requestId, resolve };
    confirming.answered = new Promise((done) => { confirming.done = done; });
    notify({ type: "confirm", requestId, request });
  });
}

/** 作業フォルダとして使えない理由。使えるなら null。others は、一緒に使うほかの作業フォルダ。 */
function folderProblem(root, others) {
  const { SystemRoot, ProgramFiles, ProgramData } = process.env;
  return rejectRoot(root, [SystemRoot, ProgramFiles, process.env["ProgramFiles(x86)"], ProgramData, app.getPath("userData"), path.dirname(app.getPath("exe"))]) ?? rejectOverlap(root, others);
}

const setFolders = ({ chatId, projectId }, paths) => (chatId ? store.setChatFolders(chatId, paths) : store.setProjectFolders(projectId, paths));

function answerConfirm({ requestId, allow }) {
  if (confirming?.requestId !== requestId) return;
  const { resolve, done } = confirming;
  confirming = null;
  resolve(allow === true);
  done();
}

function endRun() {
  activeRun?.controller.abort();
  if (activeRun?.browser) {
    activeRun.browser.resume();
    browser.end();
    notify({ type: "browser-control", control: null });
  }
  activeRun = null;
  if (!confirming) return;
  notify({ type: "confirm-closed", requestId: confirming.requestId });
  answerConfirm({ requestId: confirming.requestId, allow: false });
}

/** 本人に確認する。断られた後もモデルが頼み続けることがあるため、2回断られたらその回答では確認を出さない。 */
const confirmer = (run) => async (request) => {
  if (activeRun !== run || run.denied >= 2) return false;
  while (confirming) await confirming.answered; // ダウンロードなど、別の確認が出ている
  if (activeRun !== run) return false;
  const allowed = await askUser(request);
  if (!allowed) run.denied++;
  return allowed && activeRun === run; // 停止した後に許可が届いても実行しない
};

/** 1回の回答での、AIによるブラウザの操作。browser_ のツールが初めて呼ばれるまでは、本人が自由に使える。 */
function browserRun(run, { chatId, sites, urls, checkText }) {
  const allowed = new Set(sites);
  let started = false;
  let release = null; // 本人の操作の終わりを知らせる
  const begin = () => {
    started = true;
    browser.begin({ signal: run.controller.signal, confirm: run.confirm, allows: (url) => allowed.has(siteOf(url)) });
    notify({ type: "browser-control", control: "ai", count: tools.count });
  };
  const tools = new BrowserTools({
    pane: browser, urls, sites: allowed, confirm: run.confirm, checkText,
    allowSite: (site) => store.allowSite(chatId, site),
    handoff: async (reason) => takeOver(reason),
    onAction: (count) => notify({ type: "browser-control", control: "ai", count }),
  });
  function takeOver(reason) {
    if (tools.takeover) return;
    tools.takeover = new Promise((resolve) => { release = resolve; });
    browser.end();
    notify({ type: "browser-control", control: "user", reason: reason ?? null });
  }
  function resume() {
    tools.takeover = null;
    if (activeRun === run && !run.controller.signal.aborted) begin();
    release?.();
  }
  return {
    takeOver, resume, label: () => tools.label,
    run: (name, params, readLimit) => {
      if (!started) begin();
      return tools.run(name, params, readLimit);
    },
  };
}

const readDocument = (name, buffer) => documents.read(name, buffer);

const holds = new Map(); // 依頼のID -> { held, release }。話し終わるのを待つ間は、held が解決しない

function holdOf(id) {
  if (!holds.has(id)) {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    holds.set(id, { held, release });
  }
  return holds.get(id);
}

/** 話し終わる前に作り始めた返事では、話し終わるまで、検索やファイルの操作を始めない。止められたら待つのをやめる。 */
async function untilReleased(run) {
  const { signal } = run.controller;
  if (!run.held || signal.aborted) return;
  await Promise.race([holdOf(run.id).held, once(signal, "abort")]);
}

async function handleToolCall({ id, toolId, name, params, readLimit }) {
  const run = activeRun;
  let result = { error: "停止されました" };
  if (run?.id === id) await untilReleased(run);
  if (run?.id === id && activeRun === run) {
    notify({ type: "tool-start", id, name, params });
    const { confirm } = run;
    let remembered; // 新しく覚えたもの。画面で、直したり取り消したりできるようにする
    if (name.startsWith("browser_")) {
      result = run.browser ? await run.browser.run(name, params, readLimit) : { error: "ブラウザ操作は無効です" };
    } else if (name.startsWith("web_")) {
      result = run.web
        ? await (run.web.tools ??= new WebTools({
          fetch: (url, options) => net.fetch(url, options), signal: run.controller.signal,
          urls: run.web.urls, apiKey: run.web.apiKey, confirm: run.web.askBeforeSearch ? confirm : null,
        })).run(name, params, readLimit)
        : { error: "Web検索は無効です" };
    } else if (name.startsWith("memory_")) {
      result = run.canEditMemory ? await runMemoryTool(store, run.memories, name, params, { scope: run.memoryScope, onSaved: (item) => { remembered = item; } }) : { error: "覚える機能は使えません" };
    } else if (name.startsWith("project_")) {
      result = runProjectTool(run.projectFiles, name, params, readLimit);
    } else {
      result = run.roots.length
        ? await new FileTools({ roots: run.roots, readLimit, trash: (target) => shell.trashItem(target), readDocument, confirm }).run(name, params)
        : { error: "作業フォルダが選ばれていません" };
    }
    notify({ type: "tool", id, name, params, result: name.startsWith("browser_") ? toRecord(result, run?.browser?.label()) : result, remembered });
  }
  await engine.call("toolResult", { toolId, result });
}

class Stopped extends Error {}

/** エンジンに頼む。モデルの準備などを待つ間に止められていたら、始めない。 */
function callEngine(method, params) {
  if (stoppedIds.has(params.id)) throw new Stopped();
  return engine.call(method, params);
}

/** 止められたときに result を返す処理にする。 */
const stoppable = (task, result = { stopped: true }) => (request) => exclusively(() => task(request), request?.id).catch((error) => {
  if (error instanceof Stopped) return result;
  throw error;
});

let selecting = Promise.resolve();
/** 先読みと回答が同時にエンジンを再起動しないよう、1つずつ行う。 */
function whenSelected(task) {
  const run = selecting.then(task);
  selecting = run.catch(() => {});
  return run;
}

/** 使うモデルと設定を決める。前と違うものを読み込むときは、先にエンジンを再起動する。whenSelected の中で呼ぶ。 */
async function selectModel(settings) {
  await gpuReady;
  if (!settings.modelFile) throw new Error("モデルが選択されていません");
  const modelPath = store.modelPath(settings.modelFile);
  await fs.access(modelPath).catch(() => { throw new Error("モデルファイルが見つかりません。モデル画面で選び直してください。"); });
  // 途中でWeb検索やファイルを使い始めても読み込み直さずに済むよう、常に余裕のある長さにする
  const options = { modelPath, contextSize: Math.max(settings.contextSize, MIN_CONTEXT), gpu: settings.gpu };
  const key = JSON.stringify(options);
  if (engine.modelKey && engine.modelKey !== key) {
    await engine.restart();
    await voice.unload(); // 新しいモデルの大きさに合わせて、次に読むときに装置を選び直す
  }
  engine.modelKey = key;
  return options;
}

function decryptKey(settings) {
  if (!settings.searchKey) return null;
  try {
    return safeStorage.decryptString(Buffer.from(settings.searchKey, "base64"));
  } catch {
    return null; // 別のPCやユーザーの設定ファイルなど、復号できない場合はキーなしで動かす
  }
}

/** 画面に渡す設定。APIキーそのものは渡さない。 */
const visible = ({ searchKey, ...settings }) => ({ ...settings, hasSearchKey: Boolean(searchKey) });

/* ---------- 声 ---------- */
/** 読み上げを動かす装置。会話用のモデルを押し出さないよう、VRAMに余裕があるときだけGPUを使う。 */
async function chooseVoiceDevice() {
  const { voiceDevice, gpu, modelFile } = await store.getSettings();
  if (voiceDevice === "cpu" || gpu === "cpu") return "cpu";
  await gpuReady;
  const info = await engine.call("hardware", { gpu });
  const modelBytes = modelFile ? await fs.stat(store.modelPath(modelFile)).then(({ size }) => size, () => 0) : 0;
  return fitsGpu(info, modelBytes) ? "gpu" : "cpu";
}

async function requireVoice() {
  if (!await voiceModels.isInstalled("voice")) throw new Error("声のモデルがありません。「モデル」の「声」からダウンロードしてください。");
}

function checkSound({ pcm, rate }) {
  if (!Number.isInteger(rate) || rate < 8000 || rate > 96000 || !pcm.length || pcm.length % 2 || pcm.length / 2 / rate > SAMPLE_SECONDS.max + 1) throw new Error("この音声は使えません");
}

async function readSample(file) {
  return fromWav(await fs.readFile(store.samplePath(file)).catch(() => { throw new Error("素材のファイルが見つかりません。素材を入れ直してください"); }));
}

/** 文を1つ読み上げる。音は voice-chunk で届ける。speech は、どの読み上げの分かを画面側で見分けるための番号。 */
async function speak({ speech, text, file, manner }) {
  await requireVoice();
  const voiceFile = store.voicePath(file);
  await fs.access(voiceFile).catch(() => { throw new Error("声のファイルが見つかりません。キャラクターの編集で、声を作り直してください。"); });
  const { voiceSpeed } = await store.getSettings();
  const { speed = null } = await voice.speak({ voiceFile, text: String(text).slice(0, 400), speed: Math.min(1.5, Math.max(0.7, voiceSpeed)), ...(manner && { instructions: String(manner).slice(0, 200) }) }, (pcm) => notify({ type: "voice-chunk", speech, pcm }));
  return { speed };
}

const LISTEN_SILENCE_MS = 300; // 短く途切れたところで、先に返事を作り始める。話し終わったかは、画面の側（Talk）で決める
voice.on("heard", (event) => notify({ type: "voice-heard", ...event }));
voice.on("slow", () => notify({ type: "voice-slow" }));

/* ---------- アプリの更新 ---------- */
async function findUpdate() {
  const latest = await updater.latest();
  return isNewer(latest.version, app.getVersion()) ? latest : null;
}

async function downloadUpdate() {
  if (updateDownload) throw new Error("すでにダウンロード中です");
  const controller = new AbortController();
  updateDownload = controller;
  readyUpdate = null;
  let lastSent = 0;
  try {
    const latest = await findUpdate();
    if (!latest) throw new Error("すでに最新版です");
    readyUpdate = await updater.download(latest, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (Date.now() - lastSent < 250) return;
        lastSent = Date.now();
        notify({ type: "update", progress });
      },
    });
    return { ready: true };
  } catch (error) {
    if (controller.signal.aborted) return { cancelled: true };
    throw error;
  } finally {
    updateDownload = null;
  }
}

/** インストーラーを画面なしで動かし、このアプリを終える。上書きが終わると、インストーラーが新しい版を起動する。 */
async function applyUpdate() {
  if (!readyUpdate) throw new Error("更新がまだダウンロードされていません");
  if (generating) throw new Error("回答の生成が終わってから更新してください");
  // 作業場所がインストール先のままだと、インストーラーがフォルダを置き換えられない
  const child = spawn(readyUpdate, ["--updated", "/S", "--force-run"], { detached: true, stdio: "ignore", cwd: path.dirname(readyUpdate) });
  await once(child, "spawn").catch(() => { throw new Error("インストーラーを起動できませんでした。セキュリティソフトに止められていないか確認してください。"); });
  child.unref();
  app.quit();
}

engine.on("event", (event) => {
  if (event.type === "tool-call") handleToolCall(event).catch(() => {});
  else if (event.type === "free-vram") voice.unload().catch(() => {}).then(() => engine.call("toolResult", { toolId: event.toolId })).catch(() => {});
  else notify(event);
});
engine.on("stopped", endRun);
downloader.on("event", notify);

function openExternal(url) {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

async function pickTextFiles(title) {
  const { filePaths } = await dialog.showOpenDialog(window, { title, properties: ["openFile", "multiSelections"] });
  return Promise.all(filePaths.map(async (file) => {
    const { size } = await fs.stat(file);
    const name = path.basename(file);
    return sizeError(name, size) ?? readAttachment(name, await fs.readFile(file));
  }));
}

let captureAllowedUntil = 0; // PCで鳴っている音の録音を許す期限

/** 前に使っていた大きさと位置。画面の外に出ないように収める。 */
function windowPlace(saved) {
  if (!saved) return { width: 1200, height: 800 };
  const { workArea } = screen.getDisplayMatching(saved); // 外したモニターにあったときは、いちばん近い画面になる
  const width = Math.min(Math.max(saved.width, MIN_WINDOW.minWidth), workArea.width);
  const height = Math.min(Math.max(saved.height, MIN_WINDOW.minHeight), workArea.height);
  const within = (value, start, room) => Math.min(Math.max(value, start), start + Math.max(room, 0));
  return { x: within(saved.x, workArea.x, workArea.width - width), y: within(saved.y, workArea.y, workArea.height - height), width, height };
}

/** 大きさや位置が変わるたびに残す。最大化していたら、その前の大きさも残す。 */
function rememberPlace() {
  const target = window;
  let timer = null;
  const save = () => {
    clearTimeout(timer);
    store.saveWindow({ ...target.getNormalBounds(), maximized: target.isMaximized() }).catch(() => {}); // 残せなくても、使うのに困らない
  };
  for (const name of ["resize", "move", "maximize", "unmaximize"]) target.on(name, () => { clearTimeout(timer); timer = setTimeout(save, 500); });
  target.on("close", save);
}

async function createWindow() {
  const saved = await store.getWindow();
  const place = windowPlace(saved);
  window = new BrowserWindow({
    ...place, ...MIN_WINDOW,
    title: "ローカルAIチャット",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1c1c1e" : "#ffffff",
    webPreferences: { preload: path.join(here, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, autoplayPolicy: "no-user-gesture-required" }, // 起動してすぐ声の会話を始めても、音が出るように
  });
  if (saved) window.setBounds(place); // 拡大率の違うモニターでは、作ったときの大きさがずれることがある
  if (saved?.maximized) window.maximize();
  rememberPlace();
  window.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: "deny" }; });
  window.webContents.on("will-navigate", (event, url) => { event.preventDefault(); openExternal(url); });
  // PCで鳴っている音の録音。allowPlaybackCapture の直後の1回だけ許す。映像は使わないので、ほかの画面ではなく、このウィンドウ自身を渡す
  window.webContents.session.setDisplayMediaRequestHandler(({ frame, audioRequested }, callback) => {
    const allowed = Date.now() < captureAllowedUntil && audioRequested && frame && frame === window?.webContents.mainFrame;
    captureAllowedUntil = 0;
    callback(allowed ? { video: frame, audio: "loopback" } : null);
  });
  window.on("closed", () => {
    browser.dispose();
    window = null;
  });
  window.loadFile(path.join(here, "../renderer/index.html"));
}

function sizeError(name, size) {
  if (size <= (isDocument(name) ? MAX_DOCUMENT_BYTES : MAX_ATTACHMENT_BYTES)) return null;
  return { name, error: isDocument(name) ? "30MBを超えるPDF・Word・Excelは読めません" : "2MBを超えるテキストファイルは読めません" };
}

async function readAttachment(name, buffer) {
  const failed = sizeError(name, buffer.length);
  if (failed) return failed;
  if (isDocument(name)) {
    notify({ type: "reading" });
    return readDocument(name, buffer).then((text) => ({ name, text }), (error) => ({ name, error: error.message }));
  }
  const text = decodeText(buffer);
  return text == null ? { name, error: "読めるのは、テキスト形式、PDF、Word（.docx）、Excel（.xlsx）だけです" } : { name, text };
}

/**
 * summary は、前の会話の要約。textOnly なら、ファイルやWeb検索を使わずに答える（「画像」での質問）。
 * spoken は、声で話しているか。held なら、releaseRun が呼ばれるまで、検索やファイルの操作を始めない。
 * trial は、保存する前に試しに話すキャラクターの内容。会話だけを試し、おすすめのモデルがあればそれを使う。
 */
async function generate({ id, messages, chatId, projectId, characterId, summary, textOnly, trial, spoken, held }) {
  const saved = await store.getSettings();
  const character = trial ? cleanCharacter(trial) : characterId ? await store.getCharacter(characterId).catch(() => null) : null;
  if (trial) textOnly = true;
  const settings = { ...saved, ...(textOnly && { webSearch: false }), ...(trial && await hasModel(character.modelFile) && { modelFile: character.modelFile }) };
  settings.temperature = temperatureFor(settings);
  const { modelPath, contextSize } = await whenSelected(() => selectModel(settings));
  const { paths: roots } = textOnly ? { paths: [] } : await store.getFolders({ chatId, projectId });
  for (const root of roots) await fs.access(root).catch(() => { throw new Error(`作業フォルダが見つかりません。画面上部の「フォルダ」から外すか、元の場所に戻してください。（${root}）`); });
  const project = projectId ? await store.getProject(projectId) : null;
  const projectFiles = [...attachedFiles(messages), ...(project?.files ?? [])]; // 同じ名前なら添付を優先する
  const web = settings.webSearch
    ? {
      urls: knownUrls([...messages, { role: "user", content: project?.instructions ?? "" }]),
      apiKey: decryptKey(settings), askBeforeSearch: hasLocalData(messages, roots.length || projectFiles.length || summary?.usedFiles),
    }
    : null;
  const guideToImage = asksForImage(messages.at(-1));
  const { on: browserOn, sites } = !textOnly && chatId ? await store.getBrowser(chatId) : {};
  const useBrowser = Boolean(browserOn && findInCatalog(settings.modelFile)?.browser);
  const memories = settings.memory ? usableMemories(await store.listMemories(), { projectId, characterId: character?.id }) : [];
  const memoryAsked = mentionsMemory(messages);
  const canEditMemory = settings.memory && memoryAsked && !textOnly;
  if (roots.length || web || projectFiles.length || canEditMemory || useBrowser) {
    activeRun = { id, held: held === true, roots, web, projectFiles, memories, canEditMemory, memoryScope: requestedScope(messages.at(-1).content, { projectId, characterId: character?.id }), denied: 0, controller: new AbortController() };
    activeRun.confirm = confirmer(activeRun);
    if (useBrowser) {
      activeRun.browser = browserRun(activeRun, {
        chatId, sites, urls: web?.urls ?? knownUrls([...messages, { role: "user", content: project?.instructions ?? "" }]),
        checkText: hasLocalData(messages, roots.length || projectFiles.length || summary?.usedFiles),
      });
    }
  }
  try {
    const tools = roots.length ? new FileTools({ roots }) : null;
    const folders = tools && { names: tools.folders.map(({ name }) => name), files: await tools.overview() };
    return await callEngine("generate", {
      id, messages, settings: { ...visible(settings), contextSize }, modelPath, textTools: Boolean(findInCatalog(settings.modelFile)?.textTools),
      withExamples: Boolean(findInCatalog(settings.modelFile)?.exampleTurns), folders, project, character, summary, spoken: spoken === true, copy: textOnly && !trial ? null : copyRequest(messages),
      imageTopic: trial ? null : textOnly ? "answer" : guideToImage ? "guide" : previousImage(messages) && "answer",
      memory: { texts: memories.map((item) => memoryLine(item, character?.name)), canEdit: canEditMemory, off: memoryAsked && !settings.memory },
      browser: useBrowser && { url: browser.current().url?.split(/[?#]/)[0] ?? null },
      web: web && { today: new Date().toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric", weekday: "long" }),
        weak: Boolean(findInCatalog(settings.modelFile)?.weakAtSearch), fallback: fallbackRequest(messages),
        // 頼まれた検索は、モデルに任せずアプリが必ず行う
        search: guideToImage || useBrowser ? null : searchRequest(messages, { hasFiles: roots.length > 0 || projectFiles.length > 0 }) },
    });
  } finally {
    endRun();
  }
}

const hasModel = async (file) => (await store.listModels()).some((m) => m.file === file);

/** 前の画像の指示（previous）に、頼まれた直し（content）を反映した、新しい指示を作る。 */
async function planImage({ id, previous, content }) {
  const engineSettings = await chatEngine();
  if (!engineSettings) return { prompt: joinPrompts(previous, content) };
  const plan = await callEngine("decide", { id, ...engineSettings, system: PLAN_PROMPT, question: planQuestion(previous, content), schema: PLAN_SCHEMA });
  return plan ? { prompt: cleanPlan(plan) || joinPrompts(previous, content) } : { stopped: true };
}

const cleanPlan = ({ prompt }) => (isEcho(prompt) ? "" : prompt.trim());

/** 会話用のモデルを使うための設定。モデルがなければ null。 */
async function chatEngine() {
  const settings = await store.getSettings();
  if (!settings.modelFile) return null;
  const { modelPath, contextSize } = await whenSelected(() => selectModel(settings));
  return { modelPath, settings: { ...visible(settings), contextSize } };
}

/** これまでに頼んだ内容（requests、古い順）を、1つの指示にまとめる。 */
async function mergeRequests({ id, requests }) {
  const joined = requests.join("\n");
  const engineSettings = await chatEngine();
  if (!engineSettings) return { prompt: joined };
  const plan = await callEngine("decide", { id, ...engineSettings, system: MERGE_PROMPT, question: mergeQuestion(requests), schema: PLAN_SCHEMA });
  if (!plan) return { stopped: true };
  const prompt = cleanPlan(plan);
  // 小さいモデルは、日本語で頼んでも英語で書くことがある
  return { prompt: prompt && needsEnglish(prompt) === needsEnglish(joined) ? prompt : joined };
}

/** 「画像」で頼まれたことが、画像を作ることか、文章で答えることかを確かめる。 */
async function readIntent({ id, content }) {
  const engineSettings = await chatEngine();
  if (!engineSettings) return { action: "draw" };
  return await callEngine("decide", { id, ...engineSettings, system: INTENT_PROMPT, question: content, schema: INTENT_SCHEMA }) ?? { stopped: true };
}

/** 会話の題を作る。ほかの生成が始まったら、すぐにやめる（stopped）。使える題にならなければ、title が空になる。 */
async function makeTitle(chat) {
  const question = titleQuestion(chat);
  if (generating || background || process.env.LOCALCHAT_NO_TITLES) return { stopped: true };
  if (!question) return { title: "" };
  const answer = await askInBackground({ system: TITLE_PROMPT, question, schema: TITLE_SCHEMA });
  return answer ? { title: cleanTitle(answer.title) } : { stopped: true };
}

/** 発言（content）から、覚える内容の案を作る。suggest なら、覚える価値があるかも確かめる。案がなければ空、止められたら stopped。 */
async function draftMemory({ content, suggest = false, projectId, characterId }) {
  const known = usableMemories(await store.listMemories(), { projectId, characterId }).map(({ text }) => text);
  while (background) await background.done;
  if (generating) return { stopped: true };
  const answer = await askInBackground({ ...(suggest ? { system: MEMORY_SUGGEST_PROMPT, schema: MEMORY_SUGGEST_SCHEMA } : { system: MEMORY_DRAFT_PROMPT, schema: MEMORY_DRAFT_SCHEMA }), question: memoryQuestion(content, suggest ? known : []) });
  return answer ? { text: cleanMemoryDraft(answer, suggest ? known : []) } : { stopped: true };
}

/** 本人が待っていないことを、会話用のモデルに答えさせる。ほかの生成が始まったら、すぐにやめて null を返す。 */
async function askInBackground(request) {
  const id = randomUUID();
  let stopped = false;
  let asked = false;
  const task = (async () => {
    const engineSettings = await chatEngine();
    if (!engineSettings || stopped) return null;
    asked = true;
    return engine.call("decide", { id, ...engineSettings, ...request });
  })();
  const current = {
    stop: () => {
      stopped = true;
      if (asked) engine.call("stop", { id }).catch(() => {});
    },
  };
  // done を待つ側が動き出すときには、background が空いている
  current.done = task.catch(() => {}).finally(() => { background = null; });
  background = current;
  await current.done;
  return task;
}

/** 別のチャットや「画像」に引き継ぐための要約。usedFiles は、PC内のファイルを扱った会話か。 */
async function summarizeChat({ id, messages, summary, forImage }) {
  const engineSettings = await chatEngine();
  if (!engineSettings) throw new Error("要約には、会話用のモデルが必要です。「モデル」からダウンロードしてください。");
  const result = await callEngine("summarize", { id, ...engineSettings, messages, summary, forImage });
  return result ? { ...result, usedFiles: hasLocalData(messages, summary?.usedFiles) } : { stopped: true };
}

/** 会話用のモデルで、画像の指示を英語に直す。previous は、直す前の指示とその英語。直せなければ空になる。 */
async function translate(prompt, { tags, previous, settings, signal }) {
  if (!settings.modelFile) throw new Error("このモデルは英語の指示だけに対応しています。日本語で頼むには、会話用のモデルもダウンロードしてください。英語で書けば、このまま使えます。");
  const id = randomUUID();
  let text = "";
  const collect = (event) => { if (event.type === "chunk" && event.id === id && event.kind === "text") text += event.text; };
  const stop = () => engine.call("stop", { id }).catch(() => {});
  engine.on("event", collect);
  signal.addEventListener("abort", stop);
  try {
    const { modelPath, contextSize } = await whenSelected(() => selectModel(settings));
    signal.throwIfAborted();
    await engine.call("generate", {
      id, messages: [{ role: "user", content: translateQuestion(prompt, previous) }], modelPath,
      settings: { ...visible(settings), contextSize, systemPrompt: tags ? TAG_PROMPT : TRANSLATE_PROMPT, temperature: 0.2, thinking: false, maxTokens: 300 },
    });
  } finally {
    signal.removeEventListener("abort", stop);
    engine.off("event", collect);
  }
  signal.throwIfAborted();
  return cleanTranslation(text, { tags });
}

/** 会話用のモデルに、画像の指示の一部を書かせる。 */
async function askPhrase({ system, question, settings, signal }) {
  const id = randomUUID();
  const stop = () => engine.call("stop", { id }).catch(() => {});
  signal.addEventListener("abort", stop);
  try {
    const { modelPath, contextSize } = await whenSelected(() => selectModel(settings));
    signal.throwIfAborted();
    const answer = await engine.call("decide", { id, modelPath, settings: { ...visible(settings), contextSize }, system, question, schema: PHRASE_SCHEMA });
    signal.throwIfAborted();
    return answer?.result ?? "";
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** 「入れたくないもの」のうち、英語でない項目を英語に直し、残りとつなげる。 */
async function translateNegative(negative, { settings, signal }) {
  const items = splitItems(negative);
  const foreign = items.filter(needsEnglish);
  if (!foreign.length) return items.join(", "); // 区切りだけが日本語
  if (!settings.modelFile) throw new Error("このモデルでは、「入れたくないもの」を英語に直す必要があります。会話用のモデルをダウンロードするか、英語で書いてください。");
  // 小さいモデルは失敗することがあるため、画像の指示と同じ方法でも試す
  const translated = cleanNegative(await askPhrase({ system: NEGATIVE_PROMPT, question: negativeQuestion(foreign), settings, signal }), foreign.length)
    || cleanNegative(await translate(foreign.join("、"), { settings, signal }), foreign.length);
  if (!translated) throw new Error("「入れたくないもの」を英語に直せませんでした。もう一度試すか、英語で書いてください。");
  return [...items.filter((item) => !needsEnglish(item)), translated].join(", ");
}

/** ネガティブプロンプトが効かないモデルのために、「入れたくないもの」を、それがない様子の言葉に言い換える。できなければ空になる。 */
async function rephraseNegative(negative, prompt, { settings, signal }) {
  if (!settings.modelFile) return "";
  const items = splitItems(negative);
  let failed = "";
  for (let i = 0; i < 2; i++) {
    const answer = await askPhrase({ system: REPHRASE_PROMPT, question: rephraseQuestion(prompt, items, failed), settings, signal });
    const phrases = cleanRephrase(answer, items, prompt);
    if (phrases) return phrases;
    failed = answer.slice(0, 200);
  }
  return "";
}

/**
 * requests は、この画像に至るまでにユーザーが頼んだ文章。少しずつ頼まれても見落とさないよう、まとめて確かめる。
 * previous は、直す前の画像の { prompt, english }。seed を省くと、毎回違う絵になる。
 * base（{ file, change }）があれば、その画像を元に描き直す。about は、描くキャラクターの設定で、制限の確認だけに使う。
 * negative は「入れたくないもの」で、省くとモデルの標準を使う。wording は、それを前に英語に直したものか、指示の文に加える言葉に言い換えたもの。
 */
async function makeImage({ id, modelId, prompt, size, requests = [], previous, english = null, seed, base, about, negative, wording = null }) {
  if (stoppedIds.has(id)) throw new Stopped();
  const controller = new AbortController();
  imageRun = { id, controller };
  try {
    const settings = await store.getSettings();
    const { gpu } = settings;
    const model = imageMaker.find(modelId);
    if (!await imageMaker.isInstalled(modelId)) throw new Error("画像を作るモデルがありません。「モデル」からダウンロードしてください。");
    const rephrased = model.negative === null; // ネガティブプロンプトが効かないので、指示の文に加える
    negative = String(negative ?? model.negative ?? "").trim();
    if (negative.length > MAX_NEGATIVE) throw new Error(`「入れたくないもの」は${MAX_NEGATIVE.toLocaleString("ja-JP")}文字までです`);
    const needsWording = splitItems(negative).length > 0 && (rephrased || (model.english && needsEnglish(negative)));
    if (!needsWording) wording = null;
    const asked = () => [...requests, prompt, english ?? "", rephrased ? wording ?? "" : ""].join("\n");
    const check = () => {
      const refused = rejectPrompt(asked(), model.filter, about, rephrased ? negative : `${negative}\n${wording ?? ""}`);
      if (refused) throw new Error(refused);
    };
    check();
    if (!model.english || !needsEnglish(prompt)) english = null;
    else if (!english) {
      notify({ type: "image-translate", id });
      const options = { tags: model.tags, settings, signal: controller.signal };
      // 小さいモデルは失敗することがあるため、前の指示なしで、または頼まれた文章のままで、もう一度試す
      english = await translate(prompt, { ...options, previous }) || await translate(requests.length === 1 ? requests[0] : prompt, options);
      if (!english) throw new Error("指示を英語に直せませんでした。もう一度試すか、英語で書いてください。");
      check();
    }
    if (needsWording && !wording) {
      notify({ type: "image-avoid", id });
      const options = { settings, signal: controller.signal };
      wording = rephrased ? await rephraseNegative(negative, prompt, options) : await translateNegative(negative, options);
      check();
    }
    // 会話用のモデルを降ろして、VRAMを空ける。次に入力を始めたときに読み込み直す
    await whenSelected(async () => {
      await gpuReady;
      await engine.restart();
      await voice.unload();
    });
    controller.signal.throwIfAborted();
    const source = base && { file: store.imagePath(base.file), change: base.change };
    if (source) await fs.access(source.file).catch(() => { throw new Error("元の画像が見つかりません。変化の大きさを100%にすると、同じ指示で新しく作れます。"); });
    notify({ type: "image-load", id });
    const text = english ?? prompt;
    const image = await imageMaker.make({
      modelId, size,
      prompt: rephrased && wording ? `${text.replace(/[。、,.\s]+$/, "")}${needsEnglish(text) ? "。" : ", "}${wording}` : text,
      negative: rephrased ? "" : guardNegative(wording ?? negative, model.negative, `${asked()}\n${about ?? ""}`),
      seed, gpu, base: source, device: engine.gpuDevice, signal: controller.signal,
      onStep: (step) => notify({ type: "image-step", id, ...step }),
    });
    return { ...image, modelId, prompt, requests, negative, ...(english && { english }), ...(wording && { wording }) };
  } catch (error) {
    if (controller.signal.aborted) return { stopped: true };
    throw error;
  } finally {
    imageRun = null;
  }
}

/** 時間のかかるバックアップの処理。進み具合を画面に出し、途中で止められるようにする。 */
function runBackup(task) {
  return exclusively(async () => {
    backupRun = new AbortController();
    let lastSent = 0;
    try {
      return await task({ signal: backupRun.signal, onProgress: (progress) => {
        if (Date.now() - lastSent < 100) return;
        lastSent = Date.now();
        notify({ type: "backup", progress });
      } });
    } finally {
      backupRun = null;
    }
  });
}

/** 入れ替えたデータで画面を作り直す。 */
async function reloadAll() {
  nativeTheme.themeSource = (await store.getSettings()).theme;
  setImmediate(() => window?.webContents.reload()); // 先に、画面へ結果を返す
}

function focusWindow() {
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
}

/** 別のアプリを使っている間に終わったことを、Windowsの通知で知らせる。押すと、その会話を開く。 */
async function notifyDone({ title, body, chatId }) {
  if (!window || window.isFocused() || !Notification.isSupported() || !(await store.getSettings()).notify) return;
  notification?.close();
  notification = new Notification({ title: String(title), body: String(body) });
  notification.on("click", () => {
    focusWindow();
    notify({ type: "open-chat", chatId });
  });
  notification.show();
}

/** 回答と画像は、GPUを取り合わないよう1つずつ作る。前のものを本人が止めた直後なら、止まるのを待ってから始める。 */
async function exclusively(task, id = null) {
  while (generating) {
    if (!stoppedIds.has(generating.id)) throw new Error("別の回答を生成中です");
    await generating.done;
  }
  let finished;
  generating = { id, done: new Promise((resolve) => { finished = resolve; }) };
  try {
    while (background) { // 題や案は後からでも作れるので、本人の依頼を先にする
      background.stop();
      await background.done;
    }
    return await task();
  } finally {
    generating = null;
    finished();
  }
}

/** 画像か声のモデルを受け取り、進み具合を画面に出す。 */
function downloadFiles(files, id) {
  let lastSent = 0;
  return files.download(id, (downloadedSize, totalSize) => {
    if (Date.now() - lastSent < 250) return;
    lastSent = Date.now();
    notify({ type: "download", id, totalSize, downloadedSize });
  });
}

const api = {
  getState: async () => ({
    settings: visible(await store.getSettings()), chats: await store.listChats(), projects: await store.listProjects(), characters: await store.listCharacters(), drafts: await store.getDrafts(),
    models: await store.listModels(), catalog: CATALOG, version: app.getVersion(),
  }),
  getHardware: async () => {
    await gpuReady;
    const info = await engine.call("hardware", { gpu: (await store.getSettings()).gpu });
    return { ...info, recommended: recommendModel(info) };
  },
  // APIキーは専用の操作からだけ変更できる
  saveSettings: async ({ searchKey: _key, ...patch }) => {
    const settings = await store.saveSettings(patch);
    nativeTheme.themeSource = settings.theme;
    return visible(settings);
  },
  setSearchKey: async (key) => {
    const text = String(key ?? "").trim();
    if (!text) return visible(await store.saveSettings({ searchKey: null }));
    if (!/^[\x21-\x7e]{8,200}$/.test(text)) throw new Error("APIキーの形式が正しくありません");
    if (!safeStorage.isEncryptionAvailable()) throw new Error("このPCではAPIキーを安全に保存できません");
    return visible(await store.saveSettings({ searchKey: safeStorage.encryptString(text).toString("base64") }));
  },
  checkUpdate: findUpdate,
  downloadUpdate,
  cancelUpdate: () => { updateDownload?.abort(); },
  applyUpdate,
  listChats: () => store.listChats(),
  getChat: (id) => store.getChat(id),
  saveChat: (chat) => store.saveChat(chat),
  deleteChat: (id) => store.deleteChat(id),
  saveDrafts: (drafts) => store.saveDrafts(drafts),
  listProjects: () => store.listProjects(),
  createProject: (project) => store.createProject(project),
  updateProject: (patch) => store.updateProject(patch),
  deleteProject: (id) => store.deleteProject(id),
  addProjectFiles: async (id) => {
    const picked = await pickTextFiles("参考ファイルを追加");
    const files = picked.filter((f) => !f.error);
    if (files.length) await store.addProjectFiles(id, files);
    return { failed: picked.filter((f) => f.error) };
  },
  removeProjectFile: ({ id, name }) => store.removeProjectFile(id, name),
  listCharacters: () => store.listCharacters(),
  saveCharacter: (character) => store.saveCharacter(character),
  deleteCharacter: (id) => store.deleteCharacter(id),
  listMemories: () => store.listMemories(),
  addMemory: (item) => store.addMemory(item),
  setMemoryField: (item) => store.setMemoryField(item),
  draftMemory,
  updateMemory: (item) => store.updateMemory(item),
  deleteMemory: (id) => store.deleteMemory(id),
  clearMemories: () => store.clearMemories(),
  listFavorites: () => store.listFavorites(),
  saveFavorite: (favorite) => store.saveFavorite(favorite),
  deleteFavorite: (id) => store.deleteFavorite(id),
  notifyDone,
  createBackup: () => runBackup(async (options) => {
    const { filePath } = await dialog.showSaveDialog(window, {
      title: "バックアップを保存", defaultPath: path.join(app.getPath("documents"), `ローカルAIチャット バックアップ ${new Date().toLocaleDateString("sv-SE")}.tar`), filters: [{ name: "バックアップ", extensions: ["tar"] }],
    });
    if (!filePath) return { cancelled: true };
    const result = await backup.create(filePath, options);
    if (!result.cancelled) backupFile = filePath;
    return result;
  }),
  openBackup: () => runBackup(async (options) => {
    const { filePaths } = await dialog.showOpenDialog(window, { title: "バックアップを選ぶ", filters: [{ name: "バックアップ", extensions: ["tar"] }], properties: ["openFile"] });
    return filePaths.length ? backup.open(filePaths[0], options) : { cancelled: true };
  }),
  applyBackup: (mode) => exclusively(async () => {
    restored = { mode, ...await (mode === "replace" ? backup.replace() : backup.merge()) };
    await reloadAll();
  }),
  closeBackup: () => backup.close(),
  cancelBackup: () => { backupRun?.abort(); },
  undoRestore: () => exclusively(async () => {
    await backup.undo();
    restored = { mode: "undo" };
    await reloadAll();
  }),
  showBackup: () => { if (backupFile) shell.showItemInFolder(backupFile); },
  /** 復元の結果を、1回だけ返す。 */
  takeRestored: () => {
    const result = restored;
    restored = null;
    return result;
  },
  inspectStorage: async () => ({ ...await storage.inspect(), previousTime: await backup.previousTime() }),
  removeStrayImages: () => exclusively(() => storage.removeStrayImages()),
  removeLeftovers: () => exclusively(() => {
    if (modelDownloads || imageMaker.downloading || voiceModels.downloading) throw new Error("ダウンロードが終わってから消してください");
    return storage.removeLeftovers();
  }),
  removePrevious: () => exclusively(() => backup.removePrevious()),
  listModels: () => store.listModels(),
  /** 入力が始まった時点でモデルを読み込んでおき、送信後の待ち時間を減らす。 */
  prepare: () => whenSelected(async () => {
    const settings = await store.getSettings();
    if (!settings.modelFile || generating) return;
    const options = await selectModel(settings);
    if (!generating) engine.call("prepare", options).catch(() => {}); // 失敗は、送信したときに改めて表示する
  }),
  /** VRAMが足りずCPUで動いているモデルを、読み込み直す。読み上げは、空きに合わせて次に読むときに装置を選び直す。 */
  reloadModel: () => whenSelected(async () => {
    if (generating) throw new Error("今の生成が終わってから試してください");
    await engine.restart();
    await voice.unload();
    return engine.call("prepare", await selectModel(await store.getSettings()));
  }),
  generate: stoppable(generate, { stopReason: "abort", tokensPerSecond: null }),
  planImage: stoppable(planImage),
  mergeRequests: stoppable(mergeRequests),
  makeTitle,
  readIntent: stoppable(readIntent),
  summarizeChat: stoppable(summarizeChat),
  makeImage: stoppable(makeImage),
  getImage: async (file) => `data:image/png;base64,${await fs.readFile(store.imagePath(file), "base64")}`,
  listImages: () => store.listImages(),
  getThumbnail: async (file) => {
    const picture = nativeImage.createFromPath(store.imagePath(file));
    if (picture.isEmpty()) throw new Error("画像のファイルが見つかりません");
    return `data:image/jpeg;base64,${picture.resize({ width: 360, quality: "good" }).toJPEG(85).toString("base64")}`;
  },
  saveImage: async (file) => {
    const source = store.imagePath(file);
    const time = new Date().toLocaleString("sv-SE").replaceAll(":", ""); // 続けて保存しても、名前が重ならないようにする
    const { filePath } = await dialog.showSaveDialog(window, {
      title: "画像を保存", defaultPath: path.join(app.getPath("pictures"), `画像 ${time}.png`), filters: [{ name: "PNG画像", extensions: ["png"] }],
    });
    if (!filePath) return false;
    await fs.copyFile(source, filePath);
    return true;
  },
  showImage: async (file) => {
    const source = store.imagePath(file);
    await fs.access(source).catch(() => { throw new Error("画像のファイルが見つかりません"); });
    shell.showItemInFolder(source);
  },
  listVoiceModels: () => voiceModels.list(),
  downloadVoiceModel: (id) => downloadFiles(voiceModels, id),
  cancelVoiceDownload: () => voiceModels.cancelDownload(),
  deleteVoiceModel: async (id) => {
    separator.cancel();
    voice.stopListening();
    await voice.unload();
    await voiceModels.remove(id);
  },
  /** 言葉での説明から、キャラクターの声を作る。 */
  describeVoice: async ({ caption, keep = false }) => {
    await requireVoice();
    const text = String(caption ?? "").replace(/\s+/g, " ").trim().slice(0, VOICE_LIMITS.caption);
    if (!text) throw new Error("どんな声にするか、説明を書いてください");
    const file = await voice.voiceFromCaption(text);
    if (keep) store.keptVoices.add(file);
    return { file, caption: text };
  },
  /** 会話で頼まれた内容から、声の説明を考える。current は、直す前の説明。 */
  draftVoice: stoppable(async ({ id, characterId, request, current }) => {
    await requireVoice();
    const character = (await store.listCharacters()).find((c) => c.id === characterId);
    if (!character) throw new Error("キャラクターが見つかりません");
    const engineSettings = await chatEngine();
    if (!engineSettings) throw new Error("会話用のモデルを選んでください");
    const question = voiceCaptionQuestion(character, { request: String(request).slice(0, 500), current });
    const answer = await callEngine("decide", { id, ...engineSettings, system: VOICE_CAPTION_PROMPT, question, schema: VOICE_CAPTION_SCHEMA });
    if (!answer) return { stopped: true };
    const caption = answer.caption.replace(/\s+/g, " ").trim();
    if (!caption) throw new Error("声の説明を作れませんでした。もう一度頼んでください。");
    return { caption };
  }),
  /** 会話の中で出した案をやめたとき、または登録し終えたとき。どのキャラクターも使っていなければ消す。 */
  dropVoice: (file) => {
    store.keptVoices.delete(file);
    return store.removeUnusedVoices();
  },
  /** 音（16ビット、1チャンネル）を、声の素材として保存する。キャラクターを保存するまでは仮で、使わなければ removeUnusedVoices で消える。 */
  saveSample: async ({ pcm, rate, consent }) => {
    if (consent !== true) throw new Error("使ってよい声かを確かめて、印を付けてください");
    checkSound({ pcm, rate });
    await fs.mkdir(store.samplesDir, { recursive: true });
    const file = `${randomUUID()}.wav`;
    await fs.writeFile(store.samplePath(file), toWav(Buffer.from(pcm), rate));
    return file;
  },
  readSample: (file) => readSample(file),
  /** 選んだ素材をつないで、キャラクターの声を作る。samples は、キャラクターの samples と同じ形。 */
  makeVoice: async ({ samples }) => {
    await requireVoice();
    const sounds = [];
    for (const { file, clean, useClean, from, to } of samples) {
      const { pcm, rate } = await readSample(useClean ? clean.file : file);
      sounds.push({ pcm: pcm.subarray(Math.round(from * rate) * 2, Math.round(to * rate) * 2), rate });
    }
    return { file: await voice.voiceFromSamples(sounds), caption: "" };
  },
  /** 録音（16ビット、1チャンネル）からBGMを取り除き、話し声だけを返す。やめたときは null。ここでは、どちらの音もファイルに残さない。 */
  removeMusic: async ({ pcm, rate }) => {
    if (!await voiceModels.isInstalled("separate")) throw new Error("「BGMの除去」のモデルをダウンロードしてください");
    checkSound({ pcm, rate });
    return separator.run({ model: voiceModels.path(SEPARATE_FILE), pcm, rate, onProgress: (progress) => notify({ type: "separate", progress }) });
  },
  cancelRemoveMusic: () => separator.cancel(),
  /** 使ってよい声だと確かめた後に呼ぶ。続けて1回だけ、PCで鳴っている音を録音できる。 */
  allowPlaybackCapture: async ({ consent }) => {
    await requireVoice();
    if (consent !== true) throw new Error("使ってよい声かを確かめて、印を付けてください");
    captureAllowedUntil = Date.now() + 5000;
  },
  removeUnusedVoices: () => store.removeUnusedVoices(),
  speak,
  stopSpeaking: () => voice.stopSpeaking(),
  /** 声の会話を始める。返事を待たせないよう、読み上げの準備もしておく。 */
  startListening: async ({ voiceFile }) => {
    await requireVoice();
    voice.startListening({ silenceMs: LISTEN_SILENCE_MS });
    window?.webContents.setBackgroundThrottling(false); // ほかのウィンドウの後ろにあっても、遅れずに答える
    if (voiceFile) voice.warmUp(store.voicePath(voiceFile)).then((speed) => notify({ type: "voice-speed", speed }), () => {}); // 失敗は、読み上げるときに改めて表示する
  },
  hear: (pcm) => voice.hear(Buffer.from(pcm)),
  stopListening: () => {
    voice.stopListening();
    window?.webContents.setBackgroundThrottling(true);
  },
  endTurn: () => voice.endTurn(),
  /** 話し終わったので、検索やファイルの操作も始めてよい。 */
  releaseRun: (id) => { holdOf(id).release(); },
  listImageModels: () => imageMaker.list(),
  downloadImageModel: (id) => downloadFiles(imageMaker, id),
  cancelImageDownload: () => imageMaker.cancelDownload(),
  deleteImageModel: async (id) => {
    if (generating) throw new Error("生成中は操作できません");
    await imageMaker.remove(id);
  },
  stop: (id) => {
    stoppedIds.add(id);
    if (imageRun) {
      if (imageRun.id === id) imageRun.controller.abort();
      return;
    }
    endRun();
    return engine.call("stop", { id });
  },
  answerConfirm,
  getBrowser: async (chatId) => ({ on: (await store.getBrowser(chatId)).on, state: browser.state() }),
  setBrowser: ({ chatId, on }) => store.setBrowser(chatId, on === true),
  setBrowserBounds: (bounds) => browser.setBounds(bounds),
  browserCommand: (command) => browser.command(command),
  browserTakeOver: () => activeRun?.browser?.takeOver(),
  browserResume: () => activeRun?.browser?.resume(),
  browserPicture: () => browser.picture(),
  clearBrowser: () => browser.clear(),
  showBrowserDownload: () => browser.showDownload(),
  getFolders: (target) => store.getFolders(target),
  /** chatId があればそのチャットに、なければプロジェクトに、選んだフォルダを加える。チャットは、プロジェクトの分を引き継いだ上に加える。 */
  addFolder: async ({ chatId, projectId }) => {
    const { paths } = await store.getFolders({ chatId, projectId });
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: chatId ? "このチャットでAIに使わせるフォルダを選ぶ" : "プロジェクトでAIに使わせるフォルダを選ぶ",
      defaultPath: paths.at(-1), properties: ["openDirectory", "createDirectory"],
    });
    if (!filePaths.length) return;
    const root = await fs.realpath(filePaths[0]);
    const reason = folderProblem(root, paths);
    if (reason) throw new Error(reason);
    await setFolders({ chatId, projectId }, [...paths, root]);
  },
  removeFolder: async ({ chatId, projectId, path: removed }) => {
    const { paths } = await store.getFolders({ chatId, projectId });
    await setFolders({ chatId, projectId }, paths.filter((folder) => folder !== removed));
  },
  /** チャットを、プロジェクトの設定に従う状態に戻す。 */
  inheritFolders: ({ chatId }) => store.setChatFolders(chatId, undefined),
  downloadModel: async (id) => {
    const item = CATALOG.find((m) => m.id === id);
    if (!item) throw new Error("不明なモデルです");
    modelDownloads++;
    const result = await downloader.call("download", { id, uri: item.uri, dirPath: store.modelsDir }).finally(() => { modelDownloads--; });
    return result.cancelled ? result : { file: path.basename(result.file) };
  },
  cancelDownload: (id) => downloader.call("cancelDownload", { id }),
  deleteModel: async (file) => {
    const target = store.modelPath(file);
    if (generating) throw new Error("回答の生成中は操作できません");
    await engine.restart();
    const split = file.match(/^(.*)-00001-(of-\d{5}\.gguf)$/i);
    const names = split
      ? (await fs.readdir(store.modelsDir)).filter((n) => n.startsWith(`${split[1]}-`) && n.endsWith(split[2]))
      : [path.basename(target)];
    for (const name of names) await fs.rm(path.join(store.modelsDir, name), { force: true });
    if ((await store.getSettings()).modelFile === file) await store.saveSettings({ modelFile: null });
  },
  importModel: async () => {
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: "GGUFモデルを追加", filters: [{ name: "GGUFモデル", extensions: ["gguf"] }], properties: ["openFile"],
    });
    if (!filePaths.length) return null;
    const file = path.basename(filePaths[0]);
    const target = store.modelPath(file);
    if (path.resolve(filePaths[0]) === path.resolve(target)) return file;
    const temp = `${target}.importing`;
    try {
      await fs.copyFile(filePaths[0], temp);
      await fs.rename(temp, target);
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }
    return file;
  },
  openModelsFolder: () => shell.openPath(store.modelsDir),
  pickAttachments: () => pickTextFiles("ファイルを添付"),
  decodeAttachment: ({ name, bytes }) => readAttachment(String(name), Buffer.from(bytes)),
};

for (const [name, handler] of Object.entries(api)) {
  ipcMain.handle(`api:${name}`, async (event, arg) => {
    if (event.sender !== window?.webContents) throw new Error("forbidden");
    // Electronが付ける英語の接頭辞を避けるため、エラーは値として返す
    try {
      return { value: await handler(arg) };
    } catch (error) {
      return { error: error.message };
    }
  });
}

app.on("second-instance", focusWindow);
app.on("window-all-closed", () => app.quit());
// 閉じる直前に画面から届いた保存が、書き終わるのを待つ
app.on("will-quit", (event) => {
  event.preventDefault();
  Promise.race([store.exclusively(() => {}), new Promise((resolve) => { setTimeout(resolve, 5000); })]).finally(() => app.exit()); // 一度止めた後の app.quit() では、終わらないことがある
});
app.on("before-quit", () => {
  imageRun?.controller.abort();
  documents.dispose();
  separator.cancel();
  voice.dispose();
  engine.dispose();
  downloader.dispose();
});

// 推論エンジンはVisual C++ランタイムを使う。未導入なら公式の配布ページを案内する。
async function checkVcRuntime() {
  if (process.platform !== "win32") return;
  const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  try {
    await Promise.all(["msvcp140.dll", "msvcp140_codecvt_ids.dll", "vcomp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"].map((name) => fs.access(path.join(system32, name))));
  } catch {
    const { response } = await dialog.showMessageBox(window, {
      type: "warning", buttons: ["ダウンロードする", "あとで"], defaultId: 0, cancelId: 1,
      message: "Visual C++ ランタイムが必要です",
      detail: "AIを動かすために必要なMicrosoftの無料ソフトが見つかりません。ダウンロードしてインストールした後、このアプリを再起動してください。",
    });
    if (response === 0) openExternal("https://aka.ms/vc14/vc_redist.x64.exe");
  }
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  app.setAppUserModelId("jp.localaichat.app"); // インストーラーが作るショートカットと同じ値。Windowsの通知に必要
  await recoverReplace(app.getPath("userData")).catch(() => {});
  await store.init();
  await store.removeUnusedVoices().catch(() => {}); // 作ったまま保存しなかった声
  nativeTheme.themeSource = (await store.getSettings()).theme;
  await createWindow();
  updater.clean();
  await checkVcRuntime();
  gpuReady = chooseGpu(engine, () => new Engine()).catch(() => {});
});
