const { contextBridge, ipcRenderer } = require("electron");

const methods = [
  "getState", "getHardware", "saveSettings", "listChats", "getChat", "saveChat", "deleteChat", "saveDrafts", "listModels",
  "generate", "prepare", "reloadModel", "stop", "downloadModel", "cancelDownload", "deleteModel", "importModel", "openModelsFolder",
  "pickAttachments", "decodeAttachment", "answerConfirm", "getFolders", "addFolder", "removeFolder", "inheritFolders", "setSearchKey",
  "listProjects", "createProject", "updateProject", "deleteProject", "addProjectFiles", "removeProjectFile",
  "listCharacters", "saveCharacter", "deleteCharacter",
  "listMemories", "addMemory", "setMemoryField", "draftMemory", "updateMemory", "deleteMemory", "clearMemories",
  "getBrowser", "setBrowser", "setBrowserBounds", "browserCommand", "browserTakeOver", "browserResume", "browserPicture", "clearBrowser", "showBrowserDownload",
  "listFavorites", "saveFavorite", "deleteFavorite",
  "createBackup", "openBackup", "applyBackup", "closeBackup", "cancelBackup", "undoRestore", "showBackup", "takeRestored",
  "inspectStorage", "removeStrayImages", "removeLeftovers", "removePrevious", "notifyDone",
  "checkUpdate", "downloadUpdate", "cancelUpdate", "applyUpdate",
  "planImage", "mergeRequests", "readIntent", "makeTitle", "summarizeChat", "makeImage", "getImage", "listImages", "getThumbnail", "saveImage", "showImage", "listImageModels", "downloadImageModel", "cancelImageDownload", "deleteImageModel",
  "listVoiceModels", "downloadVoiceModel", "cancelVoiceDownload", "deleteVoiceModel", "describeVoice", "saveSample", "readSample", "makeVoice", "draftVoice", "dropVoice", "allowPlaybackCapture", "removeMusic", "cancelRemoveMusic", "removeUnusedVoices",
  "speak", "stopSpeaking", "startListening", "hear", "stopListening", "endTurn", "releaseRun",
];

const api = Object.fromEntries(methods.map((name) => [name, async (arg) => {
  const { value, error } = await ipcRenderer.invoke(`api:${name}`, arg);
  if (error) throw new Error(error);
  return value;
}]));
api.onEngineEvent = (callback) => { ipcRenderer.on("engine-event", (_event, data) => callback(data)); };

contextBridge.exposeInMainWorld("api", api);
