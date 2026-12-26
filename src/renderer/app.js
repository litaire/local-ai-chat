import { previousImage } from "../main/image-plan.js";
import { shortModelName } from "../main/catalog.js";
import { asksForImage, canMakeImage } from "../main/image-request.js";
import { renderMarkdown, copyText } from "./markdown.js";
import { moveChatOrder, sortChats } from "./order.js";

const $ = (id) => document.getElementById(id);
const api = window.api;
const GB = 1e9;
const TEXT_PLACEHOLDER = $("input").placeholder;

let settings, chats, projects, models, catalog;
let hardware = null;
let imageModels = [];         // 画像を作るモデル。{ id, name, size, remaining, installed, … }
let chat = null;             // 表示中のチャット
let projectId = null;        // 表示中のチャット、またはプロジェクト画面のプロジェクト
let draftId = null;          // まだ送信していない新しいチャットのID。先にフォルダを設定できるよう決めておく
let attachments = [];
let messageNodes = [];       // 表示中のメッセージの要素。並びは chat.messages と同じ
let running = null;          // { id, chat, message, node } 生成中の回答
let draggedChat = null;      // 並べ替えのためにドラッグしているチャットのID
const downloading = new Map(); // モデルID -> { totalSize, downloadedSize }

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

/* ---------- ダイアログ ---------- */
/** 確認、文字の入力（initial に文字列）、選択（options に選択肢）のいずれかを求める。キャンセルなら null。 */
function ask(text, initial = null, options = null) {
  return new Promise((resolve) => {
    const dialog = $("prompt-dialog");
    const input = $(options ? "prompt-select" : "prompt-input");
    $("prompt-text").textContent = text;
    $("prompt-input").hidden = $("prompt-select").hidden = true;
    input.hidden = initial === null;
    if (options) input.replaceChildren(...options.map(([value, textContent]) => el("option", { value, textContent })));
    input.value = initial ?? "";
    $("prompt-cancel").onclick = () => dialog.close("cancel");
    dialog.returnValue = "cancel";
    dialog.onclose = () => {
      if (dialog.open) return; // 前の問いを閉じた知らせが、次の問いを開いた後に届いた
      resolve(dialog.returnValue === "ok" ? (initial === null ? true : input.value.trim()) : null);
    };
    dialog.showModal();
  });
}

function setStatus(text) { $("engine-status").textContent = text; }

/* ---------- 履歴 ---------- */
const findProject = (id) => projects.find((p) => p.id === id);

/** 「2026/12/25 9:05」の形式。時刻の記録がない以前のメッセージでは空になる。 */
function formatTime(time) {
  return time ? new Date(time).toLocaleString("ja-JP", { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
}

/** 一覧の1行。「…」か右クリックで、actions（[名前, 処理] の配列）のメニューを開く。before は名前の前に置くボタン。 */
function listItem({ name, active, open, actions, before }) {
  const more = el("button", { className: "more", textContent: "…", title: "メニュー", ariaLabel: `${name}のメニュー`, onclick: () => {
    const { left, bottom } = more.getBoundingClientRect();
    openMenu(actions, left, bottom);
  } });
  return el("div", { className: `chat-item${active ? " active" : ""}`, oncontextmenu: (event) => {
    event.preventDefault();
    openMenu(actions, event.clientX, event.clientY);
  } }, before, el("button", { className: "open", textContent: name, title: name, onclick: open }), more);
}

function openMenu(actions, x, y) {
  const menu = $("item-menu");
  menu.hidePopover();
  menu.replaceChildren(...actions.map(([textContent, run]) => el("button", { textContent, onclick: () => {
    menu.hidePopover();
    run();
  } })));
  menu.showPopover();
  // 画面の端では、はみ出さない位置にずらす
  menu.style.left = `${Math.max(0, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(0, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
}

function chatItem(c) {
  const item = listItem({
    name: c.title, active: c.id === chat?.id, open: () => openChat(c.id),
    actions: [...(projects.length ? [["プロジェクトへ移動", () => moveChat(c)]] : []), ["名前を変更", () => renameChat(c)], ["削除", () => removeChat(c)]],
  });
  item.dataset.chat = c.id;
  item.draggable = !$("search").value.trim(); // 検索中は一部しか見えないので、並べ替えない
  return item;
}

/* ---------- チャットの並べ替え ---------- */
const CHAT_DRAG = "application/x-local-chat";
const groupOf = (id) => findProject(chats.find((c) => c.id === id)?.projectId)?.id ?? null;

function clearDropMark() {
  document.querySelectorAll(".drop-before, .drop-after").forEach((n) => n.classList.remove("drop-before", "drop-after"));
}

/** ドラッグ中の位置にある、同じまとまりのチャットと、その前後どちらに入るか。置けない場所では null。 */
function dropPlace(event) {
  const item = event.target.closest?.("[data-chat]");
  if (!item || !event.dataTransfer.types.includes(CHAT_DRAG) || groupOf(item.dataset.chat) !== groupOf(draggedChat)) return null;
  const { top, height } = item.getBoundingClientRect();
  return { item, after: event.clientY > top + height / 2 };
}

function bindChatDrag() {
  const list = $("history");
  list.ondragstart = (event) => {
    draggedChat = event.target.closest?.("[data-chat]")?.dataset.chat ?? null;
    if (!draggedChat) return;
    event.dataTransfer.setData(CHAT_DRAG, draggedChat);
    event.dataTransfer.effectAllowed = "move";
  };
  list.ondragover = (event) => {
    clearDropMark();
    const place = dropPlace(event);
    if (!place) return;
    event.preventDefault();
    if (place.item.dataset.chat !== draggedChat) place.item.classList.add(place.after ? "drop-after" : "drop-before");
  };
  list.ondragleave = clearDropMark;
  list.ondrop = async (event) => {
    clearDropMark();
    const place = dropPlace(event);
    if (!place) return;
    const group = chats.map((c) => c.id).filter((id) => groupOf(id) === groupOf(draggedChat));
    const chatOrder = moveChatOrder({ chats, order: settings.chatOrder, group, id: draggedChat, target: place.item.dataset.chat, after: place.after });
    settings.chatOrder = chatOrder;
    chats = sortChats(chats, chatOrder);
    renderChats();
    settings = await api.saveSettings({ chatOrder });
  };
}

/** 左の一覧で、プロジェクトの中のチャットを出すかどうか。次に起動したときも残す。 */
async function setProjectOpen(id, open) {
  if (settings.openProjects.includes(id) === open) return;
  const openProjects = projects.map((p) => p.id).filter((other) => (other === id ? open : settings.openProjects.includes(other)));
  settings.openProjects = openProjects;
  renderChats();
  settings = await api.saveSettings({ openProjects });
}

function renderChats() {
  const query = $("search").value.trim().toLowerCase();
  const visible = chats.filter((c) => !query || c.title.toLowerCase().includes(query) || c.text.includes(query));
  $("project-list").replaceChildren(...projects.flatMap((p) => {
    const inside = visible.filter((c) => c.projectId === p.id);
    if (query && !inside.length && !p.name.toLowerCase().includes(query)) return [];
    const open = settings.openProjects.includes(p.id) || (query && inside.length > 0);
    return [
      listItem({
        name: p.name, active: p.id === projectId && !chat, open: () => newChat(p.id),
        before: el("button", { className: "arrow", textContent: open ? "▼" : "▶", ariaExpanded: String(open), ariaLabel: `${p.name}のチャットを${open ? "閉じる" : "開く"}`, onclick: () => setProjectOpen(p.id, !open) }),
        actions: [["新しいチャット・設定", () => newChat(p.id)], ["名前を変更", () => renameProject(p)], ["削除", () => removeProject(p)]],
      }),
      open ? el("div", { className: "project-chats" }, ...(inside.length ? inside.map(chatItem) : [el("p", { className: "note", textContent: "チャットはまだありません" })])) : "",
    ];
  }));
  // 削除されたプロジェクトの会話は、通常の会話として出す
  $("chat-list").replaceChildren(...visible.filter((c) => !findProject(c.projectId)).map(chatItem));
}

async function refreshChats() {
  chats = sortChats(await api.listChats(), settings.chatOrder);
  renderChats();
}

const loadChat = (id) => (running?.chat.id === id ? running.chat : api.getChat(id));

async function openChat(id) {
  chat = await loadChat(id);
  projectId = findProject(chat.projectId)?.id ?? null;
  if (projectId) setProjectOpen(projectId, true);
  $("image-size").value = chat.messages.findLast((m) => m.image)?.imageSize ?? "square"; // 続けて直せるよう、最後の画像の形に合わせる
  renderProjectBar();
  renderChats();
  renderMessages();
  $("input").focus();
}

/** 新しい会話の画面を出す。プロジェクトを指定すると、その設定画面を兼ねる。 */
function newChat(inProject = null) {
  chat = null;
  draftId = crypto.randomUUID();
  projectId = inProject;
  if (projectId) setProjectOpen(projectId, true);
  renderProjectBar();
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

async function moveChat({ id, title, projectId: from }) {
  const to = await ask(`「${title}」の移動先`, findProject(from)?.id ?? "", [["", "プロジェクトに入れない"], ...projects.map((p) => [p.id, p.name])]);
  if (to === null) return;
  const target = chat?.id === id ? chat : await loadChat(id);
  if (to) target.projectId = to;
  else delete target.projectId;
  await api.saveChat(target);
  if (settings.chatOrder.includes(id)) settings = await api.saveSettings({ chatOrder: settings.chatOrder.filter((other) => other !== id) }); // 移動先では上に出す
  if (chat === target) projectId = to || null;
  renderProjectBar();
  await refreshChats();
}

async function removeChat({ id, title }) {
  if (running?.chat.id === id) return setStatus("回答の生成中は削除できません");
  if (!await ask(`「${title}」を削除しますか？ 元に戻せません。`)) return;
  await api.deleteChat(id);
  if (chat?.id === id) newChat(projectId);
  await refreshChats();
}

/* ---------- プロジェクト ---------- */
async function refreshProjects() {
  projects = await api.listProjects();
  renderProjectBar();
  renderChats();
}

async function createProject() {
  const name = await ask("新しいプロジェクトの名前", "");
  if (!name) return;
  const id = crypto.randomUUID();
  await api.createProject({ id, name });
  await refreshProjects();
  newChat(id);
}

async function renameProject({ id, name }) {
  const next = await ask("プロジェクトの名前", name);
  if (!next) return;
  await api.updateProject({ id, name: next });
  await refreshProjects();
  renderMessages();
}

async function removeProject({ id, name }) {
  if (running?.chat.projectId === id) return setStatus("回答の生成中は削除できません");
  if (!await ask(`プロジェクト「${name}」を削除しますか？ 指示と参考ファイルは元に戻せません。中の会話は残り、「チャット」の一覧に移ります。`)) return;
  await api.deleteProject(id);
  await refreshProjects();
  newChat();
}

async function changeProjectFiles(action) {
  try {
    const { failed = [] } = await action() ?? {};
    setStatus(failed.map((f) => `${f.name}: ${f.error}`).join(" / "));
  } catch (error) {
    setStatus(error.message);
  }
  await refreshProjects();
  if (!chat) renderMessages();
}

function renderProjectBar() {
  renderFolder();
  const project = findProject(projectId);
  const used = [project?.instructions.trim() && "指示", project?.files.length && `参考ファイル${project.files.length}件`].filter(Boolean).join("と");
  $("project-bar").replaceChildren(project ? el("button", { title: "プロジェクトの設定を開く", textContent: `プロジェクト: ${project.name}${used ? `（${used}を使用）` : ""}`, onclick: () => newChat(project.id) }) : "");
}

function projectPage(project) {
  const area = el("textarea", { id: "project-instructions", rows: 5, maxLength: 8000, value: project.instructions, placeholder: "例: 結論から先に、箇条書きで答えてください" });
  area.onchange = async () => {
    try {
      await api.updateProject({ id: project.id, instructions: area.value });
      await refreshProjects();
      setStatus("指示を保存しました");
    } catch (error) {
      setStatus(`保存できませんでした: ${error.message}`);
    }
  };
  return el("div", { className: "project" },
    el("div", { className: "title" }, el("h1", { textContent: project.name }),
      el("button", { textContent: "名前を変更", onclick: () => renameProject(project) }), el("button", { textContent: "削除", onclick: () => removeProject(project) })),
    el("p", { className: "note", textContent: "下の欄から送信すると、このプロジェクトの新しい会話が始まります。指示と参考ファイルは、中のすべての会話で使われます。" }),
    el("h2", { textContent: "共通の指示" }), area,
    el("h2", { textContent: "参考ファイル" }),
    el("p", { className: "note", textContent: "追加した時点の内容を保存します。元のファイルを直したら、もう一度追加すると置き換わります。テキスト形式（2MBまで）と、PDF、Word、Excel（30MBまで）を使えます。" }),
    ...project.files.map((f) => el("div", { className: "model" },
      el("div", { className: "info" }, f.name, el("small", { textContent: `${f.length.toLocaleString("ja-JP")}文字` })),
      el("button", { textContent: "外す", ariaLabel: `${f.name}を外す`, onclick: () => changeProjectFiles(() => api.removeProjectFile({ id: project.id, name: f.name })) }))),
    el("div", { className: "row" }, el("button", { id: "add-project-files", textContent: "ファイルを追加", onclick: () => changeProjectFiles(() => api.addProjectFiles(project.id)) })),
    el("h2", { textContent: "作業フォルダ" }),
    el("p", { className: "note", textContent: "AIが中のファイルを読み、作成・変更・移動・削除できるフォルダです。変更の前には毎回確認が出ます。複数を同時に使えます。中のチャットすべてで使われ、チャットごとに画面上部で変えることもできます。" }),
    ...project.folders.map((path) => folderRow(path, () => changeProjectFiles(() => api.removeFolder({ projectId: project.id, path })))),
    el("div", { className: "row" }, el("button", { id: "add-project-folder", textContent: "フォルダを追加", onclick: () => changeProjectFiles(() => api.addFolder({ projectId: project.id })) })));
}

/* ---------- メッセージ ---------- */
function messageNode(message, index) {
  const node = el("div", { className: `msg ${message.role}` });
  if (message.role === "user") {
    if (message.attachments?.length) node.append(el("div", { className: "chips" }, ...message.attachments.map((a) => el("span", { className: "chip", textContent: a.name }))));
    node.append(el("div", { className: "body", textContent: message.content }));
    const edit = el("button", { textContent: "編集", onclick: () => editMessage(index) });
    const copy = el("button", { textContent: "コピー", onclick: () => copyText(message.content, copy) });
    node.append(el("div", { className: "actions" }, timeLabel(message), edit, copy));
  } else {
    updateAssistant(node, message, index);
  }
  return node;
}

const partlyOnCpu = (stats) => Boolean(stats?.gpu && stats.gpuLayers < stats.totalLayers);

/** 回答にかかった時間の内訳。 */
function describeStats(stats) {
  if (!stats) return "";
  const seconds = (ms) => `${(ms / 1000).toFixed(1)}秒`;
  return [
    stats.gpu ? `GPU: ${stats.gpuLayers}/${stats.totalLayers}層（${stats.gpu}）` : "GPU: 未使用",
    `モデルの準備: ${seconds(stats.waitMs)}`,
    stats.readMs !== null && `質問の読み取り: ${seconds(stats.readMs)}`,
    stats.toolMs > 0 && `検索などの待ち: ${seconds(stats.toolMs)}`,
    `コンテキスト長: ${stats.contextSize}`,
  ].filter(Boolean).join("\n");
}

const timeLabel = ({ createdAt }) => (createdAt ? el("time", { dateTime: new Date(createdAt).toISOString(), textContent: formatTime(createdAt) }) : null);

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
  if (message.imageSize) return updateImage(node, body, message, live, index);
  if (message.content) renderMarkdown(body, message.content, { highlight: !live });
  else body.textContent = live ? (message.planning ? "依頼の内容を確認しています…" : message.thought ? "考えています…" : "…") : "";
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
  const info = [shortModelName(message.model), message.tokensPerSecond && `${message.tokensPerSecond.toFixed(1)} トークン/秒`, partlyOnCpu(message.stats) && `GPU ${message.stats.gpuLayers}/${message.stats.totalLayers}層（一部がCPUで動作）`, message.stopped && "停止しました"].filter(Boolean).join("・");
  node.append(el("div", { className: "actions" }, timeLabel(message),
    message.content ? copy : null,
    index === chat.messages.length - 1 ? el("button", { textContent: "再生成", onclick: () => regenerate(index) }) : null,
    index === chat.messages.length - 1 && asksForImage(chat.messages[index - 1]) ? el("button", { className: "suggest", textContent: "この内容で画像を作る", onclick: () => answerWithImage(index) }) : null,
    el("span", { textContent: info, title: describeStats(message.stats) })));
}

/** 作った画像を出す。作成中は進み具合を出す。 */
function updateImage(node, body, message, live, index) {
  if (live) {
    body.textContent = message.step ? `画像を作っています… ${message.step}/${message.steps}` : message.translating ? "指示を英語に直して、画像を作る準備をしています…" : "画像を作る準備をしています…";
    return;
  }
  const { image } = message;
  body.textContent = "";
  if (image) {
    const save = () => saveImage(image.file);
    const reveal = () => api.showImage(image.file).catch((error) => setStatus(error.message));
    const chatId = chat.id;
    const enlarge = () => openViewer({ ...image, createdAt: message.createdAt, chatId });
    const redraw = () => openRedraw(chatId, image.file);
    const remove = () => removeImage(chatId, image.file);
    const picture = el("img", { className: "image", alt: "作成した画像", title: "クリックで拡大", role: "button", tabIndex: 0, onclick: enlarge, onkeydown: (event) => {
      if (event.key === "Enter") enlarge();
    }, oncontextmenu: (event) => {
      event.preventDefault();
      openMenu([["拡大", enlarge], ["画像を保存", save], ["作り直す", redraw], ["保存先のフォルダを開く", reveal], ["画像を消す", remove]], event.clientX, event.clientY);
    } });
    // 読み込む前から場所を確保し、縦長でも画面に収まる大きさにする
    picture.style.aspectRatio = `${image.width} / ${image.height}`;
    picture.style.width = `min(100%, ${70 * image.width / image.height}vh)`;
    api.getImage(image.file).then((src) => { picture.src = src; }, () => picture.replaceWith(el("p", { className: "error", textContent: "画像のファイルが見つかりません" })));
    body.append(picture, el("div", { className: "image-tools" },
      el("button", { className: "primary", textContent: "画像を保存", onclick: save }),
      el("button", { textContent: "作り直す", onclick: redraw }),
      el("button", { textContent: "保存先のフォルダを開く", onclick: reveal }),
      el("button", { textContent: "画像を消す", onclick: remove })));
    if (image.prompt) {
      body.append(el("details", { className: "image-prompt" }, el("summary", { textContent: "画像の指示" }), el("p", { textContent: image.prompt }),
        image.english ? el("p", { textContent: `英語にした指示: ${image.english}` }) : null));
    }
  }
  if (message.removed) body.append(el("p", { className: "note", textContent: "画像を消しました" }));
  node.querySelectorAll(".error, .actions").forEach((n) => n.remove());
  if (message.error) node.append(el("p", { className: "error", textContent: message.error }));
  const info = [shortModelName(message.model), image && `${image.width}×${image.height}`, image && `${Math.round(image.ms / 1000)}秒`, message.stopped && "停止しました"].filter(Boolean).join("・");
  node.append(el("div", { className: "actions" }, timeLabel(message),
    ...(index === chat.messages.length - 1 ? [
      el("button", { textContent: image ? "もう1枚作る" : "再生成", onclick: () => regenerate(index) }),
      // 「必ず画像にする」がオフのまま、画像の依頼と見分けられたとき
      message.planned ? el("button", { textContent: "文章で答える", onclick: () => answerWithText(index) }) : null,
    ].filter(Boolean) : []),
    el("span", { textContent: info })));
}

/** 同じ指示と同じ元の画像で、別の絵を作るときの内容。モデルを変えたら、英語の指示は作り直す。 */
const sameDrawing = ({ prompt, requests, base, english, modelId }) => ({
  plan: { action: "new", prompt }, requests, base, ...(modelId === currentImageModel().id && { english }),
});

const findImage = (target, file) => target.messages.findIndex((m) => m.image?.file === file);

/** 会話か「作った画像」の画像を、同じ指示か、書き直した指示で作り直す。結果は元の会話の最後に並べる。 */
async function openRedraw(chatId, file) {
  if (running) return ask("今の生成が終わってから、作り直してください。");
  if (!currentImageModel()) return openModels("image");
  const target = chat?.id === chatId ? chat : await loadChat(chatId);
  const index = findImage(target, file);
  if (index < 0) return;
  const image = previousImage(target.messages.slice(0, index + 1));
  const area = $("redraw-prompt");
  const edited = () => area.value.trim() !== image.prompt.trim();
  const showStrength = () => { $("redraw-strength").parentElement.hidden = !edited(); };
  area.value = image.prompt;
  area.oninput = showStrength;
  showStrength();
  $("redraw-size").value = target.messages[index].imageSize ?? "square";
  $("redraw-count").value = $("image-count").value;
  $("redraw-strength").value = $("image-strength").value;
  $("redraw-model").textContent = `${currentImageModel().name} で作り、元の会話の最後に並べます。元の画像は残ります。`;
  $("redraw-form").onsubmit = async (event) => {
    event.preventDefault();
    const prompt = area.value.trim();
    if (!prompt || running) return;
    const drawing = edited() ? { plan: { action: "adjust", prompt }, requests: [prompt], previous: image } : sameDrawing(image);
    for (const id of ["redraw-dialog", "viewer-dialog", "gallery-dialog"]) $(id).close();
    if (chat !== target) await openChat(chatId);
    await respond({ ...drawing, size: $("redraw-size").value, strength: $("redraw-strength").value, count: Number($("redraw-count").value) });
  };
  $("redraw-dialog").showModal();
}

/** 画像を1枚消す。消したら true を返す。 */
async function removeImage(chatId, file) {
  if (running?.chat.id === chatId) return void ask("今の生成が終わってから、消してください。");
  if (!await ask("この画像を消しますか？ 元に戻せません。") || running?.chat.id === chatId) return false;
  const target = chat?.id === chatId ? chat : await loadChat(chatId);
  const index = findImage(target, file);
  if (index < 0) return false;
  // 同じ依頼への返事がほかにあれば、その分だけを除く。なければ、返事を消したことを残す
  if ([target.messages[index - 1], target.messages[index + 1]].some((m) => m?.role === "assistant")) target.messages.splice(index, 1);
  else {
    delete target.messages[index].image;
    target.messages[index].removed = true;
  }
  await api.saveChat(target);
  if (target === chat) {
    const { scrollTop } = $("messages");
    renderMessages();
    $("messages").scrollTop = scrollTop;
  }
  return true;
}

async function saveImage(file, report = setStatus) {
  try {
    if (await api.saveImage(file)) report("画像を保存しました");
  } catch (error) {
    report(`保存できませんでした: ${error.message}`);
  }
}

/* ---------- 画像の拡大と一覧 ---------- */
/** 画像を大きく見せる。「作った画像」から開いたときは、元の会話（chatId）へ移れるようにする。 */
async function openViewer({ file, width, height, createdAt, title, chatId }) {
  const picture = $("viewer-image");
  picture.removeAttribute("src");
  picture.style.aspectRatio = `${width} / ${height}`;
  picture.style.width = `min(calc(96vw - 40px), calc((96vh - 140px) * ${width / height}))`;
  const report = (text) => { $("viewer-info").textContent = text; };
  report([title, formatTime(createdAt), `${width}×${height}`].filter(Boolean).join("・"));
  $("viewer-save").onclick = () => saveImage(file, report);
  $("viewer-reveal").onclick = () => api.showImage(file).catch((error) => report(error.message));
  $("viewer-redraw").onclick = () => openRedraw(chatId, file);
  $("viewer-remove").onclick = async () => {
    if (!await removeImage(chatId, file)) return;
    $("viewer-dialog").close();
    $("gallery").querySelector(`[data-file="${file}"]`)?.closest("button").remove();
  };
  $("viewer-chat").hidden = !$("gallery-dialog").open;
  $("viewer-chat").onclick = async () => {
    $("viewer-dialog").close();
    $("gallery-dialog").close();
    await openChat(chatId);
    messageNodes[findImage(chat, file)]?.scrollIntoView();
  };
  $("viewer-dialog").showModal();
  picture.dataset.file = file;
  try {
    const src = await api.getImage(file);
    if (picture.dataset.file === file) picture.src = src; // 読み込む間に別の画像を開いていたら、そのままにする
  } catch {
    report("画像のファイルが見つかりません");
  }
}

async function openGallery() {
  const images = await api.listImages();
  // 枚数が多くても重くならないよう、見える位置に来たものから読み込む
  const observer = new IntersectionObserver((entries) => entries.filter((e) => e.isIntersecting).forEach(({ target }) => {
    observer.unobserve(target);
    api.getThumbnail(target.dataset.file).then((src) => { target.src = src; }, () => { target.alt = "ファイルが見つかりません"; });
  }), { root: $("gallery-dialog"), rootMargin: "300px" });
  $("gallery").replaceChildren(...images.map((image) => {
    const picture = el("img", { alt: "" });
    picture.dataset.file = image.file;
    observer.observe(picture);
    return el("button", { title: image.prompt || image.title, onclick: () => openViewer(image) }, picture, el("span", { textContent: image.title }));
  }));
  if (!images.length) $("gallery").append(el("p", { className: "note", textContent: "まだありません。チャットで「○○の絵を描いて」と頼むと、ここに並びます" }));
  if (!$("gallery-dialog").open) $("gallery-dialog").showModal();
}

function renderMessages() {
  const box = $("messages");
  if (!chat && models.length && findProject(projectId)) {
    box.replaceChildren(projectPage(findProject(projectId)));
    return;
  }
  if (!chat) {
    box.replaceChildren(el("div", { className: "empty" },
      el("h1", { textContent: models.length ? "何を手伝いましょうか？" : "はじめにモデルを入れましょう" }),
      el("p", { textContent: models.length ? "質問、文章作成、翻訳、コードなど、自由に入力してください。" : "AIの本体となるモデルを1つダウンロードすると、チャットを始められます。" }),
      models.length ? null : el("button", { className: "primary", textContent: "モデルを選ぶ", onclick: () => openModels("chat") })));
    return;
  }
  messageNodes = chat.messages.map(messageNode);
  // 一度に作った画像は、見比べられるように並べる
  const groups = Object.values(Object.groupBy(messageNodes.keys(), (index) => `_${chat.messages[index].batch ?? index}`));
  box.replaceChildren(...groups.map((indexes) => {
    const nodes = indexes.map((index) => messageNodes[index]);
    return nodes.length > 1 ? el("div", { className: "batch" }, ...nodes) : nodes[0];
  }));
  if (running?.chat === chat) running.node = messageNodes.at(-1);
  box.scrollTop = box.scrollHeight;
}

function updateSendButton() {
  $("send").textContent = running ? "停止" : "送信";
}

/* ---------- 送信と生成 ---------- */
async function submit() {
  const input = $("input");
  const content = input.value.trim();
  // 会話用のモデルがなければ見分けられないので、画像の言葉があれば画像にする
  const force = $("image-mode").checked || (!settings.modelFile && currentImageModel() && !attachments.length && canMakeImage({ content }));
  const imageSize = force ? $("image-size").value : null;
  if (running || !content) return;
  if (!canRespond({ imageSize })) return openModels();
  chat ??= { id: draftId, title: content.replace(/\s+/g, " ").slice(0, 30), createdAt: Date.now(), messages: [], ...(projectId && { projectId }) };
  chat.messages.push({ role: "user", content, createdAt: Date.now(), ...(imageSize ? { imageSize } : attachments.length && { attachments }) });
  input.value = "";
  if (!imageSize) attachments = [];
  renderAttachments();
  resizeInput();
  await respond();
}

/** 「必ず画像にする」がオンの間に送り直した指示は、元が文章での質問でも画像にする。 */
function followImageMode(message) {
  if (!$("image-mode").checked) return;
  message.imageSize = $("image-size").value;
  delete message.attachments;
}

/** 文章での返事を、画像に作り直す。 */
async function answerWithImage(index) {
  if (running) return;
  if (!currentImageModel()) return openModels("image");
  const request = chat.messages.findLast((m) => m.role === "user");
  request.imageSize = $("image-size").value;
  delete request.textOnly;
  await regenerate(index);
}

/** 画像にした依頼に、文章で答え直す。できあがった画像は残す。 */
async function answerWithText(index) {
  if (running) return;
  if (!settings.modelFile) return openModels("chat");
  chat.messages.findLast((m) => m.role === "user").textOnly = true;
  if (!chat.messages[index].image) chat.messages.length = index;
  await respond();
}

const canRespond = ({ imageSize }) => (imageSize ? Boolean(currentImageModel()) : Boolean(settings.modelFile));

/**
 * 最後のユーザーのメッセージに、文章または画像で答える。
 * redraw は、作る内容が決まっている画像の { plan, requests, english, base, previous, size, strength, count }。省くと、必要に応じて会話用のモデルに見分けさせる。
 */
async function respond(redraw = null) {
  const target = chat;
  const request = target.messages.findLast((m) => m.role === "user");
  const project = findProject(target.projectId);
  const forced = Boolean(redraw || request.imageSize);
  let message = forced
    ? { role: "assistant", content: "", imageSize: redraw?.size ?? $("image-size").value, model: currentImageModel().name }
    : { role: "assistant", content: "", thought: "", model: modelLabel(settings.modelFile), ...(project?.files.length && { usedFiles: true }) };
  const history = structuredClone(target.messages);
  const talk = history.slice(0, history.findLastIndex((m) => m.role === "user") + 1);
  if (request.imageSize && !redraw) request.imageSize = message.imageSize;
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
    let plan = redraw?.plan;
    if (!plan && currentImageModel() && !request.textOnly) {
      message.planning = true;
      plan = await api.planImage({ id, messages: talk, forced });
      delete message.planning;
    }
    if (plan?.stopped) message.stopped = true;
    else if (plan && plan.action !== "answer") {
      if (!forced) Object.assign(message, { imageSize: $("image-size").value, model: currentImageModel().name, planned: true });
      // 作り直しでは、直前の画像を元にする。送った依頼では、その依頼より前の画像を元にする
      message = await makeImages(id, {
        plan, requests: [request.content], previous: previousImage(redraw ? history : talk),
        size: message.imageSize, strength: $("image-strength").value, count: Number($("image-count").value), ...redraw, fixed: Boolean(redraw),
      }, target, message);
    } else await generate(id, talk, message, { chatId: target.id, projectId: project?.id });
  } catch (error) {
    message = running.message; // 何枚か作る途中なら、失敗した1枚
    message.error = error.message;
  }
  finish(message);
  running = null;
  updateSendButton();
  setStatus("");
  if (chat === target) renderMessages();
  await api.saveChat(target).catch((error) => setStatus(`保存できませんでした: ${error.message}`));
  await refreshChats();
}

/** 生成中だけの記録を除く。返信の時刻は、答え終わった時刻とする。 */
function finish(message) {
  message.createdAt = Date.now();
  for (const key of ["planning", "translating", "step", "steps"]) delete message[key];
  if (!message.thought) delete message.thought;
}

async function generate(id, messages, message, folderOf) {
  if ((await api.getFolders(folderOf)).paths.length) message.usedFiles = true;
  const result = await api.generate({ id, messages, canDraw: Boolean(currentImageModel()), ...folderOf });
  message.tokensPerSecond = result.tokensPerSecond;
  if (result.stats) message.stats = result.stats;
  if (result.stopReason === "abort") message.stopped = true;
  else if (!message.content.trim()) {
    message.error = message.tools?.length
      ? "操作の後の説明がありませんでした。実際に行った操作は上の一覧で確認してください。"
      : "回答が空でした。「再生成」を試すか、大きめのモデルに切り替えてください。";
  }
}

/** 画像を count 枚、1枚ずつ別の返事として作る。最後に作っていた返事を返す。 */
async function makeImages(id, drawing, target, message) {
  prepared = null; // 画像を作る間に、会話用のモデルは降ろされる
  const model = currentImageModel();
  const batch = drawing.count > 1 ? { batch: id } : {};
  Object.assign(message, batch);
  for (let made = 0; ; made++) {
    const { planned } = message;
    // 失敗や停止の後に「再生成」したら、残りの枚数を作る。元の依頼への返事なら、依頼から作り直せばよい
    if (drawing.fixed || made > 0) message.redo = { ...drawing, count: drawing.count - made, newSeed: made > 0 || drawing.newSeed };
    await makeImage(id, drawing, message, { model, keepSeed: !made && !drawing.newSeed });
    if (!message.image) return message;
    delete message.redo;
    if (made + 1 >= drawing.count) return message;
    if (message.image.english) drawing.english = message.image.english; // 2枚目からは、同じ英語の指示を使う
    finish(message);
    await api.saveChat(target);
    if (running.stopped) return message;
    message = { role: "assistant", content: "", imageSize: drawing.size, model: model.name, ...batch, ...(planned && { planned }) };
    target.messages.push(message);
    running.message = message;
    if (chat === target) renderMessages();
  }
}

async function makeImage(id, { plan, requests, english, base, previous, size, strength }, message, { model, keepSeed }) {
  const adjust = plan.action === "adjust" && previous;
  if (adjust) base = previous.file;
  if (strength === "none") base = undefined;
  const { stopped, ...image } = await api.makeImage({
    id, modelId: model.id, prompt: plan.prompt, size, english,
    requests: adjust ? [...previous.requests, ...requests] : requests,
    // 前の画像を元に描き直し、英語の指示も変わるところだけを直して、絵が変わりすぎないようにする
    ...(base && { base: { file: base, strength } }),
    ...(adjust && !base && keepSeed && { seed: previous.seed }), // 2枚目からは、違う絵にする
    ...(adjust && { previous: previous.modelId === model.id && previous.english ? { prompt: previous.prompt, english: previous.english } : null }),
  });
  if (stopped) message.stopped = true;
  else message.image = { ...image, ...(base && { base }) };
}

async function regenerate(index) {
  if (running) return;
  const { image, redo } = chat.messages[index];
  if (image?.prompt && currentImageModel()) return respond({ ...sameDrawing(image), count: 1 });
  if (redo) {
    if (!currentImageModel()) return openModels("image");
    chat.messages.length = index;
    return respond({ ...redo, english: undefined }); // モデルを変えていることがあるので、英語の指示は作り直す
  }
  followImageMode(chat.messages.findLast((m) => m.role === "user"));
  if (!canRespond(chat.messages.findLast((m) => m.role === "user"))) return openModels();
  if (!chat.messages[index].image) chat.messages.length = index; // できあがった画像は残し、次の画像を下に並べる
  await respond();
}

function editMessage(index) {
  if (running) return;
  const message = chat.messages[index];
  const node = messageNodes[index];
  const area = el("textarea", { value: message.content, rows: Math.min(10, message.content.split("\n").length + 1) });
  area.style.width = "100%";
  node.replaceChildren(area, el("div", { className: "actions" },
    el("button", { textContent: "キャンセル", onclick: renderMessages }),
    el("button", { textContent: "送信し直す", onclick: async () => {
      const content = area.value.trim();
      if (!content || running) return;
      followImageMode(message);
      if (!canRespond(message)) return openModels();
      message.content = content;
      delete message.textOnly;
      message.createdAt = Date.now();
      chat.messages.length = index + 1;
      await respond();
    } })));
  area.focus();
}

let prepared = null; // 先に読み込みを頼んだモデル
/** 入力が始まったら、送信を待たずにモデルを読み込む。 */
function prepareModel() {
  if (running || $("image-mode").checked || !settings.modelFile || prepared === settings.modelFile) return;
  prepared = settings.modelFile;
  api.prepare().catch(() => { prepared = null; });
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
  } else if (event.type === "reading") {
    setStatus("ファイルを読み取っています…");
  } else if (event.type === "update") {
    $("update-progress").value = event.progress;
  } else if (event.type === "confirm") {
    showConfirm(event);
  } else if (event.type === "confirm-closed") {
    confirmId = null;
    $("confirm-dialog").close();
  } else if (event.status === "loading") {
    setStatus(`モデルを読み込み中 ${Math.round(event.progress * 100)}%`);
  } else if (event.status === "ready") {
    setStatus("");
  } else if (event.id !== running?.id) {
    return;
  } else if (event.type === "image-translate") {
    running.message.translating = true;
    queueRender();
  } else if (event.type === "image-step") {
    Object.assign(running.message, { step: event.step, steps: event.steps });
    queueRender();
  } else if (event.type === "status") {
    setStatus("回答を生成中");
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
    project_search: `参考ファイルを検索: ${params.query}`, project_read: `参考ファイルを読む: ${params.name}`,
    memory_save: `覚えた: ${result?.saved ?? params.text}`, memory_delete: `忘れた: ${result?.deleted ?? params.number}`,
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
  const { action, path, to, content, before, after, isFolder, count, query, folder } = request;
  confirmId = requestId;
  $("confirm-title").textContent = {
    create: "ファイルを作成しますか？", folder: "フォルダを作成しますか？", edit: "ファイルを書き換えますか？",
    move: "移動または名前を変更しますか？", web: "この言葉でWeb検索しますか？", delete: isFolder ? "フォルダをごみ箱に移しますか？" : "ファイルをごみ箱に移しますか？",
  }[action];
  const row = (label, value, className = "") => [el("p", { className: "label", textContent: label }), el("pre", { className, textContent: value || "（空）" })];
  $("confirm-body").replaceChildren(
    ...(action === "web"
      ? [...row("検索サービスに送る言葉", query), el("p", { textContent: "PC内のファイルを扱う会話なので、外に出したくない内容が含まれていないか確認してください。" })]
      : [...row("作業フォルダ", folder), ...row(action === "move" ? "今の場所" : "対象", path)]),
    ...(action === "move" ? row("新しい場所", to) : []),
    ...(action === "create" ? row("中身", content) : []),
    ...(action === "edit" ? [...row("元の文章", before, "removed"), ...row("書き換え後", after, "added")] : []),
    ...(isFolder ? [el("p", { textContent: `中のファイル ${count}件も一緒に移動します。` })] : []),
  );
  $("confirm-dialog").showModal();
  $("confirm-deny").focus();
}

const folderName = (folder) => folder.split(/[\\/]/).filter(Boolean).at(-1);
const folderTarget = () => ({ chatId: chat?.id ?? draftId, projectId: findProject(projectId)?.id });

const folderRow = (path, remove) => el("div", { className: "model" },
  el("div", { className: "info" }, folderName(path), el("small", { textContent: path })),
  el("button", { textContent: "外す", ariaLabel: `${path}を外す`, onclick: remove }));

/** 表示中のチャットで使う作業フォルダを、ヘッダーと設定画面に出す。 */
async function renderFolder() {
  const target = folderTarget();
  const { paths, own, projectPaths } = await api.getFolders(target).catch(() => ({ paths: [], own: false, projectPaths: [] }));
  if (folderTarget().chatId !== target.chatId || folderTarget().projectId !== target.projectId) return; // 待つ間に別のチャットへ移った
  const add = () => changeFolder(() => api.addFolder(target));
  const label = paths.length
    ? `フォルダ${paths.length > 1 ? `${paths.length}件` : ""}: ${paths.map(folderName).join("、")}${own || !projectPaths.length ? "" : "（プロジェクト）"}`
    : projectPaths.length ? "フォルダ: 使わない" : "フォルダを使う";
  $("folder").replaceChildren(el("button", {
    textContent: label, title: paths.join("\n") || "このチャットで、AIが読み書きできるフォルダを選びます",
    onclick: paths.length || projectPaths.length ? () => { $("folder-error").textContent = ""; $("folder-dialog").showModal(); } : add,
  }));
  $("folder-note").textContent = projectPaths.length
    ? own ? "このチャットだけの設定を使っています。" : "プロジェクトの設定を使っています。ここで変えると、このチャットだけの設定になります。"
    : "AIが中のファイルを読み、確認の上で変更できるフォルダです。複数を同時に使えます。";
  $("folder-list").replaceChildren(...(paths.length
    ? paths.map((path) => folderRow(path, () => changeFolder(() => api.removeFolder({ ...target, path }))))
    : [el("p", { className: "note", textContent: "このチャットでは使いません" })]));
  $("add-folder").onclick = add;
  $("inherit-folders").hidden = !own || !projectPaths.length;
  $("inherit-folders").onclick = () => changeFolder(() => api.inheritFolders(target));
}

async function changeFolder(action) {
  try {
    await action();
    setStatus("");
    $("folder-error").textContent = "";
  } catch (error) {
    if ($("folder-dialog").open) $("folder-error").textContent = error.message;
    else setStatus(error.message);
  }
  await renderFolder();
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
/** 画面に出すモデル名。同じモデルの別の量子化が並ぶときは、区別できるようファイル名を使う。 */
function modelLabel(file) {
  const name = shortModelName(file);
  return models.filter((m) => shortModelName(m.file) === name).length > 1 ? file.replace(/\.gguf$/i, "") : name;
}
const formatGB = (bytes) => `${(bytes / GB).toFixed(1)}GB`;

function renderModelSelect() {
  const select = $("model-select");
  select.replaceChildren(...(models.length
    ? models.map((m) => el("option", { value: m.file, textContent: modelLabel(m.file), title: m.file }))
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
      el("small", {}, `${m.tier}・約${m.sizeGB}GB・`, m.licenseUrl ? el("a", { href: m.licenseUrl, target: "_blank", textContent: m.license }) : m.license), el("small", { textContent: m.description }));
    if (active) info.append(el("progress", { id: `progress-${m.id}`, max: 1 }), el("small", { id: `progress-text-${m.id}`, textContent: "準備中…" }));
    if (m.error) info.append(el("small", { className: "error", textContent: m.error }));
    return el("div", { className: "model" }, info, active
      ? el("button", { textContent: "中断", onclick: () => api.cancelDownload(m.id) })
      : el("button", { className: "primary", textContent: "ダウンロード", onclick: () => startDownload(m) }));
  }));
  for (const event of downloading.values()) updateProgress(event);
}

/** 画像を作るときに使うモデル。選んだものがなければ、ダウンロード済みの先頭を使う。 */
function currentImageModel() {
  const installed = imageModels.filter((m) => m.installed);
  return installed.find((m) => m.id === settings.imageModel) ?? installed[0] ?? null;
}

function renderImageModels() {
  const installed = imageModels.filter((m) => m.installed);
  $("image-models").replaceChildren(...imageModels.filter((m) => !m.installed).map(imageModelNode));
  $("installed-images").replaceChildren(...(installed.length ? installed.map(imageModelNode) : [el("p", { className: "note", textContent: "まだありません" })]));
  for (const event of downloading.values()) updateProgress(event);
  $("image-model-select").replaceChildren(...installed.map((m) => el("option", { value: m.id, textContent: m.name })));
  $("image-model-select").value = currentImageModel()?.id ?? "";
  toggleImageControls();
}

function imageModelNode(model) {
  const { id, name, description, license, licenseUrl, size, remaining, installed, error } = model;
  const active = downloading.has(id);
  const partial = !installed && remaining < size;
  const info = el("div", { className: "info" }, el("b", { textContent: name }),
    el("small", {}, `約${formatGB(size)}${partial ? `（あと約${formatGB(remaining)}）` : ""}・`, el("a", { href: licenseUrl, target: "_blank", textContent: license })),
    el("small", { textContent: description }));
  if (active) info.append(el("progress", { id: `progress-${id}`, max: 1 }), el("small", { id: `progress-text-${id}`, textContent: "準備中…" }));
  if (error) info.append(el("small", { className: "error", textContent: error }));
  const node = el("div", { className: "model" }, info, active
    ? el("button", { textContent: "中断", onclick: () => api.cancelImageDownload() })
    : installed ? el("button", { className: "danger", textContent: "削除", onclick: () => removeImageModel(model) })
      : el("button", { className: "primary", textContent: "ダウンロード", onclick: () => downloadImageModel(model) }));
  node.dataset.id = id;
  return node;
}

/** change を行ってから一覧を取り直す。失敗したら、そのモデルの欄に理由を出す。 */
async function changeImageModel(id, change) {
  let failure = "";
  try {
    await change();
  } catch (error) {
    failure = error.message;
  }
  downloading.delete(id);
  imageModels = await api.listImageModels();
  if (failure) findImageModel(id).error = failure;
  renderImageModels();
}

const findImageModel = (id) => imageModels.find((m) => m.id === id);

async function downloadImageModel({ id, terms }) {
  if (terms && !await ask(terms)) return;
  if (imageModels.some((m) => downloading.has(m.id))) {
    findImageModel(id).error = "ほかの画像モデルをダウンロード中です。終わってから試してください";
    return renderImageModels();
  }
  downloading.set(id, { id });
  renderImageModels();
  await changeImageModel(id, async () => {
    const { cancelled } = await api.downloadImageModel(id);
    if (!cancelled) await selectImageModel(id); // 受け取ったばかりのモデルを、すぐ使えるようにする
  });
}

async function removeImageModel({ id, name }) {
  if (await ask(`「${name}」を削除しますか？ 作った画像は残ります。`)) await changeImageModel(id, () => api.deleteImageModel(id));
}

async function selectImageModel(id) {
  settings = await api.saveSettings({ imageModel: id });
}

function toggleImageControls() {
  const none = !currentImageModel();
  for (const id of ["image-size", "image-model-select", "image-count", "image-strength"]) $(id).parentElement.hidden = none;
  $("get-image-model").hidden = !none;
  if (!$("image-mode").checked) $("input").placeholder = none ? TEXT_PLACEHOLDER : "メッセージを入力。「○○の絵を描いて」のように画像も頼めます";
}

/** ふだんと違う設定は、閉じていてもわかるようにボタンに出す。 */
function showImageButton() {
  const on = $("image-mode").checked;
  const count = $("image-count").value;
  $("image-button").textContent = `${on ? "必ず画像" : "画像の設定"}${count > 1 ? `・${count}枚` : ""}`;
  $("image-button").classList.toggle("on", on);
}

function toggleImageMode() {
  const on = $("image-mode").checked;
  showImageButton();
  $("attach").disabled = on;
  $("input").placeholder = "作りたい画像か、前の画像の直したいところを入力";
  toggleImageControls();
  if (on && !currentImageModel()) openModels();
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
    el("div", { className: "info" }, modelLabel(m.file), el("small", { textContent: `${formatGB(m.size)}・${m.file}` })),
    el("button", { className: "danger", textContent: "削除", onclick: () => removeModel(m) }))) : [el("p", { className: "note", textContent: "まだありません" })]));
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

function showModelTab(name) {
  for (const tab of ["chat", "image"]) {
    $(`tab-${tab}`).ariaSelected = String(tab === name);
    $(`panel-${tab}`).hidden = tab !== name;
  }
}

/** モデルの画面を開く。画像を作るときは画像のタブ、それ以外はチャットのタブを出す。 */
async function openModels(tab = $("image-mode").checked ? "image" : "chat") {
  showModelTab(tab);
  renderCatalog();
  renderImageModels();
  renderInstalled();
  if (!$("models-dialog").open) $("models-dialog").showModal();
  try {
    hardware = await api.getHardware();
    const vram = hardware.vramBytes - hardware.sharedBytes; // 内蔵GPUの共有メモリは数えない
    const gpu = hardware.gpu ? `${hardware.gpuNames.join(", ")}（${vram > 0 ? `VRAM ${Math.round(vram / 1024 ** 3)}GB` : "内蔵GPU"}）` : "なし（CPUで動作します）";
    const { loaded } = hardware;
    $("hardware").textContent = [
      `GPU: ${gpu} ／ メモリ: ${Math.round(hardware.ramBytes / 1024 ** 3)}GB`,
      hardware.gpu && `VRAMの空き: ${(hardware.vramFreeBytes / 1024 ** 3).toFixed(1)}GB`,
      loaded && `読み込み中のモデル: ${modelLabel(settings.modelFile)}（GPU ${loaded.gpu ? loaded.gpuLayers : 0}/${loaded.totalLayers}層、読み込み${(loaded.loadMs / 1000).toFixed(1)}秒）`,
      partlyOnCpu(loaded) && `VRAMが足りず、モデルの一部がCPUで動いているため遅くなっています。「${catalog.find((m) => m.id === hardware.recommended)?.name}」など、小さめのモデルを使うか、GPUを使うほかのアプリを閉じてから開き直してください。`,
    ].filter(Boolean).join("\n");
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
  $("set-context").value = Math.max(16384, settings.contextSize);
  $("set-gpu").value = settings.gpu;
  $("set-theme").value = settings.theme;
  $("set-key").value = "";
  $("set-key").placeholder = settings.hasSearchKey ? "登録済み（変更する場合だけ入力）" : "tvly-…";
  $("remove-key").checked = false;
  $("remove-key-row").hidden = !settings.hasSearchKey;
  openedSettings = settingsInputs();
  $("settings-dialog").showModal();
}

const settingsInputs = () => JSON.stringify([...$("settings-dialog").querySelectorAll("input, select, textarea")].map((i) => (i.type === "checkbox" ? i.checked : i.value)));
let openedSettings = "";

/** 外側のクリックやEscで閉じるとき、保存していない変更があれば確かめる。 */
async function cancelSettings(event) {
  if (settingsInputs() === openedSettings) return;
  event.preventDefault();
  if (await ask("変更を保存せずに閉じますか？")) $("settings-dialog").close();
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

/* ---------- 覚えたこと ---------- */
async function openMemory() {
  $("use-memory").checked = settings.memory;
  $("memory-input").value = "";
  await changeMemory();
  $("memory-dialog").showModal();
}

/** 変更してから一覧を描き直す。失敗したら理由を出し、false を返す。 */
async function changeMemory(change) {
  $("memory-error").textContent = "";
  try {
    await change?.();
    renderMemories(await api.listMemories());
    return true;
  } catch (error) {
    $("memory-error").textContent = error.message;
    return false;
  }
}

function renderMemories(items) {
  $("clear-memory").hidden = !items.length;
  $("memory-list").replaceChildren(...(items.length ? items.map(memoryNode) : [el("p", { textContent: "まだ何も覚えていません。" })]));
}

function memoryNode({ id, text }) {
  const node = el("div", { className: "model" });
  const edit = () => {
    const input = el("input", { value: text, maxLength: 300, ariaLabel: "覚えた内容" });
    const save = () => changeMemory(() => api.updateMemory({ id, text: input.value }));
    input.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) save(); };
    node.replaceChildren(input, el("button", { textContent: "保存", onclick: save }), el("button", { textContent: "取消", onclick: () => changeMemory() }));
    input.focus();
  };
  node.append(el("div", { className: "info", textContent: text }),
    el("button", { textContent: "直す", onclick: edit }),
    el("button", { textContent: "消す", onclick: () => changeMemory(() => api.deleteMemory(id)) }));
  return node;
}

async function addMemory(event) {
  event.preventDefault();
  const text = $("memory-input").value.trim();
  if (text && await changeMemory(() => api.addMemory(text))) $("memory-input").value = "";
}

/* ---------- アプリの更新 ---------- */
// state: idle、checking、downloading、ready、applying
const update = { state: "idle", latest: null, message: "" };

function renderUpdate(patch) {
  Object.assign(update, patch);
  const { state, latest, message } = update;
  const busy = ["checking", "downloading", "applying"].includes(state);
  $("update-status").textContent = message;
  $("update-notes").replaceChildren(...(latest?.notes ?? []).map((note) => el("li", { textContent: note })));
  $("update-progress").hidden = state !== "downloading";
  $("check-update").hidden = state !== "idle";
  $("cancel-update").hidden = state !== "downloading";
  $("run-update").hidden = !latest || busy;
  $("run-update").textContent = state === "ready" ? "再起動して更新" : "更新して再起動";
  $("update-notice").hidden = !latest;
  $("update-notice").textContent = state === "downloading" ? "更新をダウンロード中" : state === "ready" ? "再起動して更新" : `${latest?.version}に更新できます`;
}

const foundMessage = (latest) => (latest ? `バージョン${latest.version}があります（約${Math.round(latest.size / 1e6)}MB）。会話やモデルはそのまま残ります。` : "最新版を使っています。");

async function checkUpdate() {
  renderUpdate({ state: "checking", latest: null, message: "新しい版があるか確認しています…" });
  try {
    const latest = await api.checkUpdate();
    renderUpdate({ state: "idle", latest, message: foundMessage(latest) });
  } catch (error) {
    renderUpdate({ state: "idle", message: error.message });
  }
}

function openUpdate() {
  $("settings-dialog").close();
  $("update-dialog").showModal();
  if (update.state === "idle" && !update.latest) checkUpdate();
}

async function runUpdate() {
  if (update.state !== "ready") {
    $("update-progress").value = 0;
    renderUpdate({ state: "downloading", message: "ダウンロードしています…" });
    try {
      const { cancelled } = await api.downloadUpdate();
      if (cancelled) return renderUpdate({ state: "idle", message: "中止しました。" });
    } catch (error) {
      return renderUpdate({ state: "idle", message: error.message });
    }
    renderUpdate({ state: "ready", message: "準備ができました。再起動すると新しい版になります。" });
    // 画面を閉じて別の作業をしているときや、書きかけの文章があるときは、勝手に再起動しない
    if (!$("update-dialog").open || running || $("input").value.trim()) return;
  }
  renderUpdate({ state: "applying", message: "更新しています。アプリが閉じ、しばらくすると新しい版が開きます。" });
  try {
    await api.applyUpdate();
  } catch (error) {
    renderUpdate({ state: "ready", message: error.message });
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
  $("new-chat").onclick = () => newChat();
  $("new-project").onclick = createProject;
  $("search").oninput = renderChats;
  $("open-models").onclick = () => openModels();
  $("open-gallery").onclick = openGallery;
  $("get-image-model").onclick = () => openModels("image");
  $("open-settings").onclick = openSettings;
  bindChatDrag();
  $("open-memory").onclick = openMemory;
  $("memory-form").onsubmit = addMemory;
  $("use-memory").onchange = async (e) => { settings = await api.saveSettings({ memory: e.target.checked }); };
  $("clear-memory").onclick = async () => { if (await ask("覚えたことをすべて消しますか？元に戻せません。")) changeMemory(() => api.clearMemories()); };
  $("save-settings").onclick = saveSettings;
  $("settings-dialog").oncancel = cancelSettings;
  $("open-update").onclick = openUpdate;
  $("update-notice").onclick = openUpdate;
  $("check-update").onclick = checkUpdate;
  $("cancel-update").onclick = () => api.cancelUpdate();
  $("run-update").onclick = runUpdate;
  $("set-temp").oninput = (e) => { $("temp-out").textContent = e.target.value; };
  $("model-select").onchange = async (e) => { settings = await api.saveSettings({ modelFile: e.target.value }); };
  $("thinking").onchange = async (e) => { settings = await api.saveSettings({ thinking: e.target.checked }); };
  $("web").onchange = toggleWeb;
  $("image-mode").onchange = toggleImageMode;
  $("image-model-select").onchange = (e) => selectImageModel(e.target.value);
  $("messages").addEventListener("click", guardLink);
  $("messages").addEventListener("auxclick", guardLink);
  $("send").onclick = () => {
    if (!running) return submit();
    running.stopped = true;
    return api.stop(running.id);
  };
  $("image-count").onchange = showImageButton;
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
  $("tab-chat").onclick = () => showModelTab("chat");
  $("tab-image").onclick = () => showModelTab("image");
  $("models-folder").onclick = () => api.openModelsFolder();
  document.querySelectorAll("[data-close]").forEach((b) => { b.onclick = () => b.closest("dialog").close(); });
  $("input").oninput = () => {
    resizeInput();
    prepareModel();
  };
  $("input").onkeydown = (e) => {
    // 日本語変換を確定するEnterでは送信しない
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      submit();
    }
  };
  document.ondragover = (e) => {
    if (e.dataTransfer.types.includes(CHAT_DRAG)) return;
    e.preventDefault();
    document.body.classList.add("dragging");
  };
  document.ondragleave = (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); };
  document.ondrop = async (e) => {
    if (e.dataTransfer.types.includes(CHAT_DRAG)) return;
    e.preventDefault();
    document.body.classList.remove("dragging");
    addAttachments(await Promise.all([...e.dataTransfer.files].map(async (f) => (f.size > 30 * 1024 * 1024
      ? { name: f.name, error: "30MBを超えるファイルは読めません" }
      : api.decodeAttachment({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })))));
  };
}

async function start() {
  const state = await api.getState();
  imageModels = await api.listImageModels();
  ({ settings, chats, projects, models, catalog } = state);
  chats = sortChats(chats, settings.chatOrder);
  $("version").textContent = `バージョン ${state.version}`;
  $("thinking").checked = settings.thinking;
  $("web").checked = settings.webSearch;
  bindEvents();
  await refreshModels();
  renderImageModels();
  newChat();
  if (!models.length) openModels();
  checkUpdate();
}

start();
