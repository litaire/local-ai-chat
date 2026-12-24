import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, Menu } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG, recommendModel } from "./catalog.js";
import { decodeText } from "./decode.js";
import { Engine } from "./engine.js";
import { Store } from "./store.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;

if (process.env.LOCALCHAT_DATA_DIR) app.setPath("userData", process.env.LOCALCHAT_DATA_DIR);
if (!app.requestSingleInstanceLock()) app.quit();

let window = null;
const store = new Store(app.getPath("userData"));
const engine = new Engine();
engine.on("event", (event) => window?.webContents.send("engine-event", event));

function openExternal(url) {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

function createWindow() {
  window = new BrowserWindow({
    width: 1200, height: 800, minWidth: 720, minHeight: 500,
    title: "ローカルAIチャット",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1c1c1e" : "#ffffff",
    webPreferences: { preload: path.join(here, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: "deny" }; });
  window.webContents.on("will-navigate", (event, url) => { event.preventDefault(); openExternal(url); });
  window.on("closed", () => { window = null; });
  window.loadFile(path.join(here, "../renderer/index.html"));
}

async function readAttachment(name, buffer) {
  if (buffer.length > MAX_ATTACHMENT_BYTES) return { name, error: "2MBを超えるファイルは添付できません" };
  const text = decodeText(buffer);
  return text == null ? { name, error: "テキスト形式のファイルだけ添付できます" } : { name, text };
}

const api = {
  getState: async () => ({
    settings: await store.getSettings(), chats: await store.listChats(),
    models: await store.listModels(), catalog: CATALOG, version: app.getVersion(),
  }),
  getHardware: async () => {
    const info = await engine.call("hardware", { gpu: (await store.getSettings()).gpu });
    return { ...info, recommended: recommendModel(info) };
  },
  saveSettings: async (patch) => {
    const settings = await store.saveSettings(patch);
    nativeTheme.themeSource = settings.theme;
    return settings;
  },
  listChats: () => store.listChats(),
  getChat: (id) => store.getChat(id),
  saveChat: (chat) => store.saveChat(chat),
  deleteChat: (id) => store.deleteChat(id),
  listModels: () => store.listModels(),
  generate: async ({ id, messages }) => {
    const settings = await store.getSettings();
    if (!settings.modelFile) throw new Error("モデルが選択されていません");
    const modelPath = store.modelPath(settings.modelFile);
    await fs.access(modelPath).catch(() => { throw new Error("モデルファイルが見つかりません。モデル画面で選び直してください。"); });
    return engine.call("generate", { id, messages, settings, modelPath });
  },
  stop: (id) => engine.call("stop", { id }),
  downloadModel: async (id) => {
    const item = CATALOG.find((m) => m.id === id);
    if (!item) throw new Error("不明なモデルです");
    const result = await engine.call("download", { id, uri: item.uri, dirPath: store.modelsDir });
    return result.cancelled ? result : { file: path.basename(result.file) };
  },
  cancelDownload: (id) => engine.call("cancelDownload", { id }),
  deleteModel: async (file) => {
    const target = store.modelPath(file);
    await engine.call("unload");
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
  pickAttachments: async () => {
    const { filePaths } = await dialog.showOpenDialog(window, { title: "ファイルを添付", properties: ["openFile", "multiSelections"] });
    return Promise.all(filePaths.map(async (file) => {
      const { size } = await fs.stat(file);
      if (size > MAX_ATTACHMENT_BYTES) return { name: path.basename(file), error: "2MBを超えるファイルは添付できません" };
      return readAttachment(path.basename(file), await fs.readFile(file));
    }));
  },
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

app.on("second-instance", () => {
  if (window?.isMinimized()) window.restore();
  window?.focus();
});
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => engine.dispose());

// 推論エンジンはVisual C++ランタイムを使う。未導入なら公式の配布ページを案内する。
async function checkVcRuntime() {
  if (process.platform !== "win32") return;
  const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  try {
    await Promise.all(["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"].map((name) => fs.access(path.join(system32, name))));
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
  await store.init();
  nativeTheme.themeSource = (await store.getSettings()).theme;
  createWindow();
  await checkVcRuntime();
});
