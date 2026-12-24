import { renderMarkdown, copyText } from "./markdown.js";

const $ = (id) => document.getElementById(id);
const api = window.api;
const GB = 1e9;

let settings, chats, models, catalog;
let hardware = null;
let chat = null;             // 表示中のチャット
let attachments = [];
let running = null;          // { id, chat, message, node } 生成中の回答
const downloading = new Map(); // モデルID -> { totalSize, downloadedSize }

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

/* ---------- ダイアログ ---------- */
function ask(text, initial = null) {
  return new Promise((resolve) => {
    const dialog = $("prompt-dialog");
    const input = $("prompt-input");
    $("prompt-text").textContent = text;
    input.hidden = initial === null;
    input.value = initial ?? "";
    $("prompt-cancel").onclick = () => dialog.close("cancel");
    dialog.returnValue = "cancel";
    dialog.onclose = () => resolve(dialog.returnValue === "ok" ? (initial === null ? true : input.value.trim()) : null);
    dialog.showModal();
  });
}

function setStatus(text) { $("engine-status").textContent = text; }

/* ---------- 履歴 ---------- */
function renderChats() {
  const query = $("search").value.trim().toLowerCase();
  const visible = chats.filter((c) => !query || c.title.toLowerCase().includes(query) || c.text.includes(query));
  $("chat-list").replaceChildren(...visible.map((c) => el("div", { className: `chat-item${c.id === chat?.id ? " active" : ""}` },
    el("button", { className: "open", textContent: c.title, title: c.title, onclick: () => openChat(c.id) }),
    el("button", { className: "tool", textContent: "変更", ariaLabel: "名前を変更", onclick: () => renameChat(c) }),
    el("button", { className: "tool", textContent: "削除", onclick: () => removeChat(c) }),
  )));
}

async function refreshChats() {
  chats = await api.listChats();
  renderChats();
}

const loadChat = (id) => (running?.chat.id === id ? running.chat : api.getChat(id));

async function openChat(id) {
  chat = await loadChat(id);
  renderChats();
  renderMessages();
  $("input").focus();
}

function newChat() {
  chat = null;
  renderChats();
  renderMessages();
  $("input").focus();
}

async function renameChat({ id, title }) {
  const next = await ask("チャットの名前", title);
  if (!next) return;
  const target = chat?.id === id ? chat : await loadChat(id);
  target.title = next;
  await api.saveChat(target);
  await refreshChats();
}

async function removeChat({ id, title }) {
  if (running?.chat.id === id) return setStatus("回答の生成中は削除できません");
  if (!await ask(`「${title}」を削除しますか？ 元に戻せません。`)) return;
  await api.deleteChat(id);
  if (chat?.id === id) newChat();
  await refreshChats();
}

/* ---------- メッセージ ---------- */
function messageNode(message, index) {
  const node = el("div", { className: `msg ${message.role}` });
  if (message.role === "user") {
    if (message.attachments?.length) node.append(el("div", { className: "chips" }, ...message.attachments.map((a) => el("span", { className: "chip", textContent: a.name }))));
    node.append(el("div", { className: "body", textContent: message.content }));
    const edit = el("button", { textContent: "編集", onclick: () => editMessage(index) });
    const copy = el("button", { textContent: "コピー", onclick: () => copyText(message.content, copy) });
    node.append(el("div", { className: "actions" }, edit, copy));
  } else {
    updateAssistant(node, message, index);
  }
  return node;
}

function updateAssistant(node, message, index) {
  const live = running?.message === message;
  let thought = node.querySelector("details.thought");
  if (message.thought && !thought) {
    thought = el("details", { className: "thought" }, el("summary", { textContent: "考えた内容" }), el("div"));
    node.prepend(thought);
  }
  if (thought) thought.lastElementChild.textContent = message.thought;
  if (message.tools?.length) {
    let list = node.querySelector(".tools");
    if (!list) node.insertBefore(list = el("ul", { className: "tools" }), node.querySelector(".body"));
    list.replaceChildren(...message.tools.map((t) => el("li", { className: t.result?.error ? "failed" : "", textContent: describeTool(t) })));
  }
  let body = node.querySelector(".body");
  if (!body) node.append(body = el("div", { className: "body" }));
  if (message.content) renderMarkdown(body, message.content, { highlight: !live });
  else body.textContent = live ? (message.thought ? "考えています…" : "…") : "";
  if (live) return;
  const sources = webSources(message);
  if (sources.length) {
    node.querySelector(".sources")?.remove();
    node.append(el("div", { className: "sources" }, el("span", { textContent: "調べたページ" }),
      ...sources.map(({ url, title }) => el("a", { href: url, target: "_blank", title: url, textContent: title }))));
  }
  node.querySelectorAll(".error, .actions").forEach((n) => n.remove());
  if (message.error) node.append(el("p", { className: "error", textContent: message.error }));
  const copy = el("button", { textContent: "コピー", onclick: () => copyText(message.content, copy) });
  const info = [message.model, message.tokensPerSecond && `${message.tokensPerSecond.toFixed(1)} トークン/秒`, message.stopped && "停止しました"].filter(Boolean).join("・");
  node.append(el("div", { className: "actions" },
    message.content ? copy : null,
    index === chat.messages.length - 1 ? el("button", { textContent: "再生成", onclick: () => regenerate(index) }) : null,
    el("span", { textContent: info })));
}

function renderMessages() {
  const box = $("messages");
  if (!chat) {
    box.replaceChildren(el("div", { className: "empty" },
      el("h1", { textContent: models.length ? "何を手伝いましょうか？" : "はじめにモデルを入れましょう" }),
      el("p", { textContent: models.length ? "質問、文章作成、翻訳、コードなど、自由に入力してください。" : "AIの本体となるモデルを1つダウンロードすると、チャットを始められます。" }),
      models.length ? null : el("button", { className: "primary", textContent: "モデルを選ぶ", onclick: openModels })));
    return;
  }
  const nodes = chat.messages.map(messageNode);
  box.replaceChildren(...nodes);
  if (running?.chat === chat) running.node = nodes.at(-1);
  box.scrollTop = box.scrollHeight;
}

function updateSendButton() {
  $("send").textContent = running ? "停止" : "送信";
}

/* ---------- 送信と生成 ---------- */
async function submit() {
  const input = $("input");
  const content = input.value.trim();
  if (running || !content) return;
  if (!settings.modelFile) return openModels();
  chat ??= { id: crypto.randomUUID(), title: content.replace(/\s+/g, " ").slice(0, 30), createdAt: Date.now(), messages: [] };
  chat.messages.push({ role: "user", content, ...(attachments.length && { attachments }) });
  input.value = "";
  attachments = [];
  renderAttachments();
  resizeInput();
  await generate();
}

async function generate() {
  const target = chat;
  const message = { role: "assistant", content: "", thought: "", model: modelLabel(settings.modelFile) };
  const history = structuredClone(target.messages);
  target.messages.push(message);
  target.updatedAt = Date.now();
  const id = crypto.randomUUID();
  running = { id, chat: target, message, node: null };
  updateSendButton();
  renderMessages();
  try {
    // 生成中に閉じても入力は残るよう、先に入力までを保存する
    await api.saveChat({ ...target, messages: history });
    await refreshChats();
    const result = await api.generate({ id, messages: history });
    message.tokensPerSecond = result.tokensPerSecond;
    if (result.stopReason === "abort") message.stopped = true;
    else if (!message.content.trim()) {
      message.error = message.tools?.length
        ? "ファイル操作の後の説明がありませんでした。実際に行った操作は上の一覧で確認してください。"
        : "回答が空でした。「再生成」を試すか、大きめのモデルに切り替えてください。";
    }
  } catch (error) {
    message.error = error.message;
  }
  if (!message.thought) delete message.thought;
  running = null;
  updateSendButton();
  setStatus("");
  if (chat === target) renderMessages();
  await api.saveChat(target).catch((error) => setStatus(`保存できませんでした: ${error.message}`));
  await refreshChats();
}

async function regenerate(index) {
  if (running) return;
  if (!settings.modelFile) return openModels();
  chat.messages.length = index;
  await generate();
}

function editMessage(index) {
  if (running) return;
  const message = chat.messages[index];
  const node = $("messages").children[index];
  const area = el("textarea", { value: message.content, rows: Math.min(10, message.content.split("\n").length + 1) });
  area.style.width = "100%";
  node.replaceChildren(area, el("div", { className: "actions" },
    el("button", { textContent: "キャンセル", onclick: renderMessages }),
    el("button", { textContent: "送信し直す", onclick: async () => {
      const content = area.value.trim();
      if (!content || running) return;
      if (!settings.modelFile) return openModels();
      message.content = content;
      chat.messages.length = index + 1;
      await generate();
    } })));
  area.focus();
}

let renderQueued = false;
function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => {
    renderQueued = false;
    if (!running || running.chat !== chat || !running.node) return;
    const box = $("messages");
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    updateAssistant(running.node, running.message, chat.messages.length - 1);
    if (atBottom) box.scrollTop = box.scrollHeight;
  }, 60);
}

api.onEngineEvent((event) => {
  if (event.type === "download") {
    downloading.set(event.id, event);
    updateProgress(event);
  } else if (event.type === "confirm") {
    showConfirm(event);
  } else if (event.type === "confirm-closed") {
    confirmId = null;
    $("confirm-dialog").close();
  } else if (event.id !== running?.id) {
    return;
  } else if (event.type === "status") {
    setStatus(event.status === "loading" ? `モデルを読み込み中 ${Math.round(event.progress * 100)}%` : "回答を生成中");
  } else if (event.type === "tool") {
    (running.message.tools ??= []).push({ name: event.name, params: event.params, result: event.result });
    if (running.message.content.trim()) running.message.content = `${running.message.content.trimEnd()}\n\n`;
    queueRender();
  } else if (event.type === "chunk") {
    running.message[event.kind === "thought" ? "thought" : "content"] += event.text;
    queueRender();
  }
});

/* ---------- ファイル操作 ---------- */
function describeTool({ name, params = {}, result }) {
  const target = params.path || "作業フォルダ";
  const label = {
    list_files: `一覧を確認: ${target}`, search_files: `検索: ${params.query}`, read_file: `読み取り: ${target}`,
    create_file: `作成: ${target}`, create_folder: `フォルダを作成: ${target}`, edit_file: `編集: ${target}`,
    move_file: `移動: ${params.from} → ${params.to}`, delete_file: `ごみ箱へ移動: ${target}`,
    web_search: `Web検索: ${params.query}`, web_read: `ページを読む: ${params.url}`,
  }[name] ?? name;
  return result?.error ? `${label}（未実行: ${result.error}）` : label;
}

/** 本文を読んだページ。なければ検索結果のページを出す。 */
function webSources({ tools = [] }) {
  const hits = tools.filter((t) => t.name === "web_search").flatMap((t) => t.result?.results ?? []);
  const titles = new Map(hits.map((h) => [h.url, h.title]));
  const read = tools.filter((t) => t.name === "web_read" && t.result?.url).map((t) => t.result.url);
  return [...new Set(read.length ? read : titles.keys())].filter((url) => /^https?:\/\//.test(url)).slice(0, 8)
    .map((url) => ({ url, title: titles.get(url) || new URL(url).hostname }));
}

/** 検索で見つかったページ以外へのリンクは、行き先を見せてから開く（URLに情報を埋め込まれる場合があるため）。 */
async function guardLink(event) {
  const link = event.target.closest(".msg .body a");
  if (!link) return;
  const known = chat?.messages.some((m) => m.tools?.some((t) => t.result?.results?.some((r) => r.url === link.href)));
  if (known) return;
  event.preventDefault();
  if (await ask(`このリンクを開きますか？\n${link.href}`)) window.open(link.href, "_blank");
}

let confirmId = null;
function answer(allow) {
  if (confirmId) api.answerConfirm({ requestId: confirmId, allow });
  confirmId = null;
  if ($("confirm-dialog").open) $("confirm-dialog").close();
}

function showConfirm({ requestId, request }) {
  const { action, path, to, content, before, after, isFolder, count, query } = request;
  confirmId = requestId;
  $("confirm-title").textContent = {
    create: "ファイルを作成しますか？", folder: "フォルダを作成しますか？", edit: "ファイルを書き換えますか？",
    move: "移動または名前を変更しますか？", web: "この言葉でWeb検索しますか？", delete: isFolder ? "フォルダをごみ箱に移しますか？" : "ファイルをごみ箱に移しますか？",
  }[action];
  const row = (label, value, className = "") => [el("p", { className: "label", textContent: label }), el("pre", { className, textContent: value || "（空）" })];
  $("confirm-body").replaceChildren(
    ...(action === "web"
      ? [...row("検索サービスに送る言葉", query), el("p", { textContent: "PC内のファイルを扱う会話なので、外に出したくない内容が含まれていないか確認してください。" })]
      : row(action === "move" ? "今の場所" : "対象", path)),
    ...(action === "move" ? row("新しい場所", to) : []),
    ...(action === "create" ? row("中身", content) : []),
    ...(action === "edit" ? [...row("元の文章", before, "removed"), ...row("書き換え後", after, "added")] : []),
    ...(isFolder ? [el("p", { textContent: `中のファイル ${count}件も一緒に移動します。` })] : []),
  );
  $("confirm-dialog").showModal();
  $("confirm-deny").focus();
}

function renderFolder() {
  const name = settings.workFolder?.split(/[\\/]/).filter(Boolean).at(-1);
  const pick = el("button", { textContent: name ? `フォルダ: ${name}` : "フォルダを使う", title: settings.workFolder ?? "AIが読み書きできるフォルダを選びます", onclick: () => changeFolder(api.pickFolder) });
  $("folder").replaceChildren(pick, name ? el("button", { textContent: "✕", ariaLabel: "フォルダの使用をやめる", title: "フォルダの使用をやめる", onclick: () => changeFolder(api.clearFolder) }) : "");
}

async function changeFolder(action) {
  try {
    settings = await action();
    setStatus("");
  } catch (error) {
    setStatus(error.message);
  }
  renderFolder();
}

/* ---------- 添付 ---------- */
function renderAttachments() {
  $("attachments").replaceChildren(...attachments.map((a) => el("span", { className: "chip" }, a.name,
    el("button", { textContent: "✕", ariaLabel: `${a.name}を外す`, onclick: () => { attachments = attachments.filter((x) => x !== a); renderAttachments(); } }))));
}

function addAttachments(files) {
  const failed = files.filter((f) => f.error);
  attachments.push(...files.filter((f) => !f.error));
  setStatus(failed.map((f) => `${f.name}: ${f.error}`).join(" / "));
  renderAttachments();
}

/* ---------- モデル ---------- */
const modelLabel = (file) => file?.replace(/\.gguf$/i, "").replace(/^hf_[^_]+_/, "") ?? "";
const formatGB = (bytes) => `${(bytes / GB).toFixed(1)}GB`;

function renderModelSelect() {
  const select = $("model-select");
  select.replaceChildren(...(models.length
    ? models.map((m) => el("option", { value: m.file, textContent: modelLabel(m.file) }))
    : [el("option", { value: "", textContent: "モデルがありません" })]));
  select.value = settings.modelFile ?? "";
  select.disabled = !models.length;
}

async function refreshModels(selectFile) {
  models = await api.listModels();
  const exists = (file) => models.some((m) => m.file === file);
  const wanted = exists(selectFile) ? selectFile : exists(settings.modelFile) ? settings.modelFile : models[0]?.file ?? null;
  if (wanted !== settings.modelFile) settings = await api.saveSettings({ modelFile: wanted });
  renderModelSelect();
  renderInstalled();
  if (!chat) renderMessages();
}

function renderCatalog() {
  const isRecommended = (m) => m.id === hardware?.recommended;
  const sorted = [...catalog].sort((a, b) => isRecommended(b) - isRecommended(a)); // おすすめを先頭に出す
  $("catalog").replaceChildren(...sorted.map((m) => {
    const active = downloading.has(m.id);
    const info = el("div", { className: "info" }, el("b", { textContent: m.name }),
      hardware?.recommended === m.id ? el("span", { className: "badge", textContent: "このPCにおすすめ" }) : null,
      el("small", { textContent: `${m.tier}・約${m.sizeGB}GB・${m.license}` }), el("small", { textContent: m.description }));
    if (active) info.append(el("progress", { id: `progress-${m.id}`, max: 1 }), el("small", { id: `progress-text-${m.id}`, textContent: "準備中…" }));
    if (m.error) info.append(el("small", { className: "error", textContent: m.error }));
    return el("div", { className: "model" }, info, active
      ? el("button", { textContent: "中断", onclick: () => api.cancelDownload(m.id) })
      : el("button", { textContent: "ダウンロード", onclick: () => startDownload(m) }));
  }));
  for (const event of downloading.values()) updateProgress(event);
}

function updateProgress({ id, totalSize, downloadedSize }) {
  const bar = $(`progress-${id}`);
  if (!bar || !totalSize) return;
  bar.value = downloadedSize / totalSize;
  $(`progress-text-${id}`).textContent = `${formatGB(downloadedSize)} / ${formatGB(totalSize)}`;
}

async function startDownload(item) {
  item.error = "";
  downloading.set(item.id, { id: item.id });
  renderCatalog();
  try {
    const result = await api.downloadModel(item.id);
    if (!result.cancelled) await refreshModels(result.file);
  } catch (error) {
    item.error = `ダウンロードできませんでした: ${error.message}`;
  }
  downloading.delete(item.id);
  renderCatalog();
}

function renderInstalled() {
  $("installed").replaceChildren(...(models.length ? models.map((m) => el("div", { className: "model" },
    el("div", { className: "info" }, modelLabel(m.file), el("small", { textContent: formatGB(m.size) })),
    el("button", { textContent: "削除", onclick: () => removeModel(m) }))) : [el("p", { className: "note", textContent: "まだありません" })]));
}

async function removeModel(model) {
  if (!await ask(`「${modelLabel(model.file)}」を削除しますか？`)) return;
  try {
    await api.deleteModel(model.file);
    if (settings.modelFile === model.file) settings.modelFile = null;
    await refreshModels();
  } catch (error) {
    setStatus(error.message);
  }
}

async function openModels() {
  renderCatalog();
  renderInstalled();
  if (!$("models-dialog").open) $("models-dialog").showModal();
  try {
    hardware = await api.getHardware();
    const gpu = hardware.gpu ? `${hardware.gpuNames.join(", ")}（VRAM ${Math.round(hardware.vramBytes / 1024 ** 3)}GB）` : "なし（CPUで動作します）";
    $("hardware").textContent = `GPU: ${gpu} ／ メモリ: ${Math.round(hardware.ramBytes / 1024 ** 3)}GB`;
    renderCatalog();
  } catch (error) {
    $("hardware").textContent = `PCの性能を確認できませんでした: ${error.message}`;
  }
}

/* ---------- 設定 ---------- */
function openSettings() {
  $("set-system").value = settings.systemPrompt;
  $("set-temp").value = settings.temperature;
  $("temp-out").textContent = settings.temperature;
  $("set-context").value = settings.contextSize;
  $("set-gpu").value = settings.gpu;
  $("set-theme").value = settings.theme;
  $("set-key").value = "";
  $("set-key").placeholder = settings.hasSearchKey ? "登録済み（変更する場合だけ入力）" : "tvly-…";
  $("remove-key").checked = false;
  $("remove-key-row").hidden = !settings.hasSearchKey;
  $("settings-dialog").showModal();
}

async function saveSettings() {
  settings = await api.saveSettings({
    systemPrompt: $("set-system").value, temperature: Number($("set-temp").value),
    contextSize: Number($("set-context").value), gpu: $("set-gpu").value, theme: $("set-theme").value,
  });
  try {
    if ($("remove-key").checked) settings = await api.setSearchKey("");
    else if ($("set-key").value.trim()) settings = await api.setSearchKey($("set-key").value);
    $("settings-dialog").close();
  } catch (error) {
    $("version").textContent = error.message;
  }
}

async function toggleWeb(event) {
  const box = event.target;
  if (box.checked && !settings.webExplained) {
    const agreed = await ask("Web検索を使うと、AIが決めた検索語と、開くページのURLが、検索サービスのTavilyに送られます。Tavilyの規約では、送った内容がAIの学習に使われることがあります。会話の全文やファイルが自動で送られることはありませんが、秘密の内容を扱う会話ではオフにしてください。");
    if (!agreed) {
      box.checked = false;
      return;
    }
  }
  settings = await api.saveSettings({ webSearch: box.checked, webExplained: true });
}

/* ---------- 起動 ---------- */
function resizeInput() {
  const input = $("input");
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

function bindEvents() {
  $("new-chat").onclick = newChat;
  $("search").oninput = renderChats;
  $("open-models").onclick = openModels;
  $("open-settings").onclick = openSettings;
  $("save-settings").onclick = saveSettings;
  $("set-temp").oninput = (e) => { $("temp-out").textContent = e.target.value; };
  $("model-select").onchange = async (e) => { settings = await api.saveSettings({ modelFile: e.target.value }); };
  $("thinking").onchange = async (e) => { settings = await api.saveSettings({ thinking: e.target.checked }); };
  $("web").onchange = toggleWeb;
  $("messages").addEventListener("click", guardLink);
  $("messages").addEventListener("auxclick", guardLink);
  $("send").onclick = () => (running ? api.stop(running.id) : submit());
  $("attach").onclick = async () => addAttachments(await api.pickAttachments());
  $("import-model").onclick = async () => {
    $("hardware").textContent = "モデルを取り込んでいます…";
    try {
      const file = await api.importModel();
      if (file) await refreshModels(file);
      $("hardware").textContent = file ? "モデルを追加しました" : "";
    } catch (error) {
      $("hardware").textContent = `追加できませんでした: ${error.message}`;
    }
  };
  $("confirm-allow").onclick = () => answer(true);
  $("confirm-deny").onclick = () => answer(false);
  $("confirm-dialog").onclose = () => answer(false); // Escで閉じたときは許可しない
  $("models-folder").onclick = () => api.openModelsFolder();
  document.querySelectorAll("[data-close]").forEach((b) => { b.onclick = () => b.closest("dialog").close(); });
  $("input").oninput = resizeInput;
  $("input").onkeydown = (e) => {
    // 日本語変換を確定するEnterでは送信しない
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      submit();
    }
  };
  document.ondragover = (e) => { e.preventDefault(); document.body.classList.add("dragging"); };
  document.ondragleave = (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); };
  document.ondrop = async (e) => {
    e.preventDefault();
    document.body.classList.remove("dragging");
    addAttachments(await Promise.all([...e.dataTransfer.files].map(async (f) => (f.size > 2 * 1024 * 1024
      ? { name: f.name, error: "2MBを超えるファイルは添付できません" }
      : api.decodeAttachment({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })))));
  };
}

async function start() {
  const state = await api.getState();
  ({ settings, chats, models, catalog } = state);
  $("version").textContent = `バージョン ${state.version}`;
  $("thinking").checked = settings.thinking;
  $("web").checked = settings.webSearch;
  bindEvents();
  renderFolder();
  await refreshModels();
  newChat();
  if (!models.length) openModels();
}

start();
