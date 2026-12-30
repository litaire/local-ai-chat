import { NEW_IMAGE, describeChange } from "../main/image-change.js";
import { stripRecord } from "../main/echo.js";
import { chatKind, imageRequests, previousImage } from "../main/image-plan.js";
import { currentSummary } from "../main/summary.js";
import { findInCatalog, shortModelName, temperatureFor } from "../main/catalog.js";
import { CHARACTER_LABELS, CHARACTER_LIMITS, SAMPLE_SECONDS, VOICE_LIMITS, changeVoice, drawnCharacter, lookRequest, stripName } from "../main/character.js";
import { formatCharacter, parseCharacter } from "../main/character-text.js";
import { copyRequest, tidyReply } from "../main/copy-request.js";
import { asksForImage, imageIntent } from "../main/image-request.js";
import { extraItems, moveNegative } from "../main/negative.js";
import { MEMORY_FIELDS, forgetsEverything, mayHoldMemory } from "../main/memory.js";
import { MAX_ACTIONS } from "../main/browser-tools.js";
import { avatar, shrinkIcon } from "./avatar.js";
import { bindBrowser, closePageFind, isBrowserShown, onBrowserEvent, showBrowser } from "./browser-panel.js";
import { copyText, renderGrowing, renderMarkdown } from "./markdown.js";
import { groupByDay, moveChatOrder, sortChats } from "./order.js";
import { createFinder } from "./find.js";
import { SHORTCUTS, shortcutFor } from "./shortcuts.js";
import { RangePlayer, decodeSound, listMicrophones, openMicrophone, openPlayback } from "./audio.js";
import { fitRange, isAudible, soundRange, waveform } from "./sample.js";
import { Reader, Talk } from "./voice.js";
import { tuned, voiceRequest } from "../main/voice-request.js";

const $ = (id) => document.getElementById(id);
const api = window.api;
const GB = 1e9;

let settings, chats, projects, characters, models, catalog;
let hardware = null;
let memories = [];            // 覚えたこと。[{ id, text, field, projectId, characterId }]
let imageModels = [];         // 画像を作るモデル。{ id, name, size, remaining, installed, … }
let voiceModels = [];         // 声のモデル。形は imageModels と同じ
let screen = "chat";          // 表示中の画面。chat か image
const views = {};            // もう一方の画面で最後に開いていたもの。{ chat, projectId, characterId, draftId, source }
let source = null;           // 「画像」で、次に頼むときに元にする画像
let chat = null;             // 表示中のチャット。「画像」では、続けて作った画像のまとまり
let projectId = null;        // 表示中のチャット、またはプロジェクト画面のプロジェクト
let characterId = null;      // まだ送信していない新しいチャットで話すキャラクター。始めた後は chat.characterId
let carried = null;          // チャットから「画像」に引き継いだ会話の記録。{ requests, usedFiles }。最初に作るときに使う
let draftId = null;          // まだ送信していない新しいチャットのID。先にフォルダを設定できるよう決めておく
let attachments = [];
let messageNodes = [];       // 表示中のメッセージの要素。並びは chat.messages と同じ。まだ描いていないものは空き
let drawn = null;            // 表示中の会話の描き方。{ chat, summary, from }。from は、描いてあるいちばん古い発言
let activeFolder = null;     // 表示中のチャットで使う作業フォルダ。{ label, title, open }
let browserOn = false;       // 表示中のチャットで、ブラウザ操作を使うか
const hiddenBrowsers = new Set(); // ブラウザを隠したチャットのID
let running = null;          // { id, chat, message, node, total, made } 生成中の回答か画像
let finder;                  // 会話の中の検索
let renaming = null;         // 一覧で名前を書き換えている間だけ、その行の印（data-item）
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

/** 一覧の1行。「…」か右クリックで、actions（[名前, 処理] の配列）のメニューを開く。before は名前の前に置くボタン、character は話しているキャラクター。key と rename は、ダブルクリックで名前を変えるときに使う。 */
function listItem({ name, active, open, actions, before, character, key, rename }) {
  const more = el("button", { className: "more", textContent: "…", title: "メニュー", ariaLabel: `${name}のメニュー`, onclick: () => {
    const { left, bottom } = more.getBoundingClientRect();
    openMenu(actions, left, bottom);
  } });
  const item = el("div", { className: `chat-item${active ? " active" : ""}`, oncontextmenu: (event) => {
    event.preventDefault();
    openMenu(actions, event.clientX, event.clientY);
  } }, before, el("button", { className: "open", title: name, onclick: open }, character ? avatar(character) : null,
    el("span", {}, name, character ? el("small", { textContent: character.name }) : null)), more);
  item.dataset.item = key;
  item.startRename = () => editName(item, name, rename);
  return item;
}

/** 一覧の名前を、その場で書き換える。Enterかほかの場所のクリックで決め、Escでやめる。空なら元のまま。 */
function editName(item, name, rename) {
  if (renaming) return;
  renaming = item.dataset.item;
  item.draggable = false;
  const input = el("input", { className: "rename", value: name, maxLength: 60, ariaLabel: "新しい名前" });
  const close = async (save) => {
    if (!renaming) return;
    renaming = null;
    const next = input.value.trim();
    if (save && next && next !== name) await rename(next).catch((error) => setStatus(`名前を変えられませんでした: ${error.message}`));
    renderChats();
  };
  input.onblur = () => close(true);
  input.onkeydown = (event) => {
    if (event.isComposing || event.keyCode === 229 || !["Enter", "Escape"].includes(event.key)) return;
    event.preventDefault();
    close(event.key === "Enter");
  };
  item.querySelector(".open").replaceWith(input);
  input.focus();
  input.select();
}

/** 入力欄に移る。名前を書き換えている間は、じゃまをしない。 */
function focusInput() {
  if (!renaming) $("input").focus();
}

/** actions は [名前, 処理, 名前の前に置く要素] の配列。 */
function openMenu(actions, x, y) {
  const menu = $("item-menu");
  menu.hidePopover();
  menu.replaceChildren(...actions.map(([text, run, icon]) => el("button", { onclick: () => {
    menu.hidePopover();
    run();
  } }, icon, text)));
  menu.showPopover();
  // 画面の端では、はみ出さない位置にずらす
  menu.style.left = `${Math.max(0, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(0, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
}

function chatItem(c) {
  const item = listItem({
    name: c.title, active: c.id === chat?.id, open: () => openChat(c.id), character: findCharacter(c.characterId),
    actions: [...(projects.length && c.kind === "chat" ? [["プロジェクトへ移動", () => moveChat(c)]] : []), ["名前を変更", () => renameChat(c)], ["名前を自動で付ける", () => retitle(c.id)], ["削除", () => removeChat(c)]],
    key: `chat-${c.id}`, rename: (title) => setTitle(c.id, title),
  });
  item.dataset.chat = c.id;
  item.draggable = !$("search").value.trim(); // 検索中は一部しか見えないので、並べ替えない
  return item;
}

/* ---------- チャットの並べ替え ---------- */
const DOUBLE_CLICK_MS = 500; // Windowsの初期値
const CHAT_DRAG = "application/x-local-chat";
const groupOf = (id) => {
  const found = chats.find((c) => c.id === id);
  return findProject(found?.projectId)?.id ?? found?.kind ?? null;
};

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
  // 1回目のクリックで開くと一覧が描き直され、dblclick は届かないことがあるため、同じ行を続けて押したかで見分ける
  let clicked = {};
  document.addEventListener("click", (event) => {
    const item = event.target.closest("#history .open")?.closest("[data-item]");
    if (!item || !event.detail) { // ほかの場所を押したか、キーボードで押したとき
      clicked = {};
      return;
    }
    const again = clicked.item === item.dataset.item && event.timeStamp - clicked.time < DOUBLE_CLICK_MS;
    clicked = again ? {} : { item: item.dataset.item, time: event.timeStamp };
    if (!again) return;
    event.stopPropagation();
    item.startRename();
  }, true);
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
  if (renaming) return; // 書き換えが終わってから描き直す
  const query = $("search").value.trim().toLowerCase();
  const visible = chats.filter((c) => c.kind === screen).filter((c) => !query || c.title.toLowerCase().includes(query) || c.text.includes(query) || findCharacter(c.characterId)?.name.toLowerCase().includes(query));
  $("project-list").replaceChildren(...projects.flatMap((p) => {
    const inside = visible.filter((c) => c.projectId === p.id);
    if (query && !inside.length && !p.name.toLowerCase().includes(query)) return [];
    const open = settings.openProjects.includes(p.id) || (query && inside.length > 0);
    return [
      listItem({
        name: p.name, active: p.id === projectId && !chat, open: () => newChat(p.id),
        before: el("button", { className: "arrow", textContent: open ? "▼" : "▶", ariaExpanded: String(open), ariaLabel: `${p.name}のチャットを${open ? "閉じる" : "開く"}`, onclick: () => setProjectOpen(p.id, !open) }),
        actions: [["新しいチャット・設定", () => newChat(p.id)], ["名前を変更", () => renameProject(p)], ["削除", () => removeProject(p)]],
        key: `project-${p.id}`, rename: (name) => setProjectName(p.id, name),
      }),
      open ? el("div", { className: "project-chats" }, ...(inside.length ? inside.map(chatItem) : [el("p", { className: "note", textContent: "チャットはまだありません" })])) : "",
    ];
  }));
  // 削除されたプロジェクトの会話は、通常の会話として出す
  const loose = visible.filter((c) => !findProject(c.projectId));
  const moved = new Set(settings.chatOrder);
  const dated = groupByDay(loose.filter((c) => !moved.has(c.id)));
  const ordered = loose.filter((c) => moved.has(c.id));
  $("chat-list").replaceChildren(
    ...dated.flatMap(({ label, items }) => [el("p", { className: "day-head", textContent: label }), ...items.map(chatItem)]),
    ...(ordered.length ? [el("p", { className: "day-head" }, el("span", { textContent: "並べ替えた順" }), el("button", { textContent: "日付順に戻す", onclick: resetChatOrder })), ...ordered.map(chatItem)] : []),
  );
}

/** 表示中の画面の、プロジェクトの外の並べ替えをやめる。 */
async function resetChatOrder() {
  if (!await ask("自分で並べ替えた順をやめて、日付の新しい順に戻しますか？")) return;
  const group = new Set(chats.filter((c) => c.kind === screen && !findProject(c.projectId)).map((c) => c.id));
  settings = await api.saveSettings({ chatOrder: settings.chatOrder.filter((id) => !group.has(id)) });
  await refreshChats();
}

/** 一覧を読み直す処理にする。続けて呼ばれたとき、先に始めた古い結果が後から届いても、新しい結果を上書きしない。 */
function latestFirst(read, apply) {
  let started = 0;
  let applied = 0;
  return async () => {
    const turn = ++started;
    const result = await read();
    if (turn < applied) return;
    applied = turn;
    apply(result);
  };
}

const refreshChats = latestFirst(() => api.listChats(), (list) => {
  chats = sortChats(list, settings.chatOrder);
  renderChats();
});

const loadChat = (id) => (running?.chat.id === id ? running.chat : api.getChat(id));

/* ---------- 書きかけの文章 ---------- */
const drafts = new Map(); // 会話のIDか、新しい会話の印 -> { text, attachments }。添付は、アプリを開いている間だけ残す
let draftKey = null; // 入力欄に出しているものの印
let draftTimer = null;
let writtenDrafts = "{}"; // 最後に保存した内容

const currentDraftKey = () => chat?.id ?? `new-${screen}-${projectId ?? ""}`;

function writeDrafts() {
  clearTimeout(draftTimer);
  const texts = Object.fromEntries([...drafts].filter(([, { text }]) => text).map(([key, { text }]) => [key, text]));
  if (JSON.stringify(texts) === writtenDrafts) return;
  writtenDrafts = JSON.stringify(texts);
  api.saveDrafts(texts).catch(() => {}); // 残せなくても、会話には影響しない
}

/** 入力欄の内容を、今の会話の下書きとして残す。 */
function keepDraft() {
  if (draftKey === null) return;
  const { value: text } = $("input");
  if (text || attachments.length) drafts.set(draftKey, { text, attachments });
  else drafts.delete(draftKey);
  writeDrafts();
}

/** 移った先の会話の下書きを、入力欄に戻す。 */
function showDraft() {
  draftKey = currentDraftKey();
  const { text = "", attachments: files = [] } = drafts.get(draftKey) ?? {};
  if ($("input").value !== text) $("input").value = text;
  attachments = files;
  renderAttachments();
  resizeInput();
}

/** 新しい会話が始まったら、入力欄の内容をその会話のものにする。 */
function moveDraft() {
  const before = draftKey;
  drafts.delete(before);
  draftKey = currentDraftKey();
  for (const entry of reading) if (entry.key === before) entry.key = draftKey;
  keepDraft();
}

function dropDraft(id) {
  if (draftKey === id) draftKey = null;
  drafts.delete(id);
  writeDrafts();
}

/** 左上の「チャット」と「画像」のどちらかに合わせて、画面の部品を切り替える。何を開くかは、呼び出し側が決める。 */
function setScreen(name) {
  if (screen !== name) {
    if (renaming) document.activeElement.blur();
    views[screen] = { chat, projectId, characterId, draftId, source };
    screen = name;
    if (name === "image") talk.end();
  }
  const drawing = name === "image";
  document.body.dataset.screen = name;
  for (const tab of ["chat", "image"]) $(`screen-${tab}`).ariaSelected = String(tab === name);
  $("new-chat").textContent = drawing ? "＋ 新しい画像" : "＋ 新しいチャット";
  $("chat-list-title").textContent = drawing ? "画像の履歴" : "チャット";
  renderSource();
  renderNegative();
}

/** 左上のボタンで画面を切り替え、その画面で最後に開いていたものに戻る。 */
async function switchScreen(name) {
  if (screen === name) return;
  const view = views[name];
  setScreen(name);
  if (view?.chat && chats.some((c) => c.id === view.chat.id)) {
    await openChat(view.chat.id);
    if (running?.chat !== chat && view.source) setSource(view.source);
  } else newChat(findProject(view?.projectId)?.id, view?.draftId, view?.characterId);
}

async function openChat(id) {
  const next = await loadChat(id);
  if (chat !== next) leaveChat();
  keepDraft();
  setScreen(chatKind(next));
  chat = next;
  projectId = findProject(chat.projectId)?.id ?? null;
  showDraft();
  if (projectId) setProjectOpen(projectId, true);
  if (screen === "image") {
    $("image-size").value = chat.messages.findLast((m) => m.image)?.imageSize ?? "square"; // 続けて直せるよう、最後の画像の形に合わせる
    setSource(null); // 直したいときだけ、「この画像を直す」で選ぶ
  }
  renderProjectBar();
  renderChats();
  renderMessages();
  focusInput();
}

/** 新しい会話の画面を出す。プロジェクトを指定すると、その設定画面を兼ねる。 */
function newChat(inProject = null, id = crypto.randomUUID(), withCharacter = null) {
  if (talk.active) withCharacter ??= currentCharacter()?.id ?? null; // 声の会話の間は、同じキャラクターと続ける
  leaveChat();
  keepDraft();
  chat = null;
  characterId = withCharacter;
  draftId = id;
  carried = null;
  setSource(null);
  projectId = inProject;
  showDraft();
  if (projectId) setProjectOpen(projectId, true);
  renderProjectBar();
  renderChats();
  renderMessages();
  $("messages").scrollTop = 0;
  focusInput();
}

async function renameChat({ id, title }) {
  const next = await ask("チャットの名前", title);
  if (next) await setTitle(id, next);
}

/** 本人が付けた名前は、その後、自動では変えない。 */
async function setTitle(id, title) {
  const target = chat?.id === id ? chat : await loadChat(id);
  target.title = title;
  delete target.untitled;
  await api.saveChat(target);
  await refreshChats();
}

/** 最初の返答の後に、内容を要約した名前を付ける。途中で次の依頼が始まったら、その返答の後にもう一度試す。 */
async function autoTitle({ id, kind, messages }) {
  const { title, stopped } = await api.makeTitle({ kind, messages }).catch(() => ({ stopped: true }));
  if (stopped || !chats.some((c) => c.id === id)) return; // 待つ間に消された会話は、作り直さない
  const target = chat?.id === id ? chat : await loadChat(id);
  if (target.untitled) await setTitle(id, title || target.title); // まとめられなければ、最初の文のままにする
}

/** 「…」から、今の内容に合わせて名前を付け直す。 */
async function retitle(id) {
  if (running) return void ask("今の生成が終わってから、名前を付けてください。");
  if (!settings.modelFile) return openModels("chat");
  const target = chat?.id === id ? chat : await loadChat(id);
  setStatus("名前を付けています…");
  const { title, stopped } = await api.makeTitle({ kind: chatKind(target), messages: target.messages }).catch((error) => ({ error: error.message }));
  if (title && chats.some((c) => c.id === id)) await setTitle(id, title);
  if (!running) setStatus(title ? "" : stopped ? "名前を付けるのをやめました" : "名前を付けられませんでした。別のモデルで試すか、ダブルクリックで変えてください");
}

async function moveChat({ id, title, projectId: from }) {
  const to = await ask(`「${title}」の移動先`, findProject(from)?.id ?? "", [["", "プロジェクトに入れない"], ...projects.map((p) => [p.id, p.name])]);
  if (to === null) return;
  const target = chat?.id === id ? chat : await loadChat(id);
  target.kind = chatKind(target); // 移動しても、出る画面は変えない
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
  dropDraft(id);
  if (chat?.id === id) newChat(projectId);
  await refreshChats();
}

/* ---------- プロジェクト ---------- */
const refreshProjects = latestFirst(() => api.listProjects(), (list) => {
  projects = list;
  renderProjectBar();
  renderChats();
});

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
  if (next) await setProjectName(id, next);
}

async function setProjectName(id, name) {
  await api.updateProject({ id, name });
  await refreshProjects();
  renderMessages();
}

async function removeProject({ id, name }) {
  if (running?.chat.projectId === id) return setStatus("回答の生成中は削除できません");
  if (!await ask(`プロジェクト「${name}」を削除しますか？ 指示と参考ファイルは元に戻せません。中の会話は残り、「チャット」の一覧に移ります。${memories.some((item) => item.projectId === id) ? "このプロジェクトだけで覚えたことも消えます。" : ""}`)) return;
  await api.deleteProject(id);
  for (const name of ["chat", "image"]) dropDraft(`new-${name}-${id}`);
  await refreshMemories();
  await refreshProjects();
  if (projectId === id) newChat(); // ほかの会話を見ていたら、そのままにする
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
  renderBrowser();
  const project = findProject(projectId);
  const used = [project?.instructions.trim() && "指示", project?.files.length && `参考ファイル${project.files.length}件`].filter(Boolean).join("と");
  $("project-bar").replaceChildren(project ? el("button", { title: "プロジェクトの設定を開く", textContent: `プロジェクト: ${project.name}${used ? `（${used}を使用）` : ""}`, onclick: () => newChat(project.id) }) : "");
}

let keepInstructions = () => {}; // 書いている途中の、プロジェクトの指示を保存する

function projectPage(project) {
  const area = el("textarea", { id: "project-instructions", rows: 5, maxLength: 8000, value: project.instructions, placeholder: "例: 結論から先に、箇条書きで答えてください" });
  let timer = null;
  let saved = project.instructions;
  keepInstructions = async () => {
    clearTimeout(timer);
    if (area.value === saved) return;
    saved = area.value;
    try {
      await api.updateProject({ id: project.id, instructions: saved });
      await refreshProjects();
      setStatus("指示を保存しました");
    } catch (error) {
      setStatus(`保存できませんでした: ${error.message}`);
    }
  };
  const keep = keepInstructions;
  area.onchange = keep;
  area.oninput = () => { // 書いている途中で閉じたり、画面が描き直されたりしても残す
    project.instructions = area.value;
    clearTimeout(timer);
    timer = setTimeout(keep, 800);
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
    const keep = screen === "chat" ? el("button", { textContent: "覚える", title: "ほかのチャットでも使えるように、短い文にして覚えます", onclick: () => rememberMessage(message) }) : null;
    node.append(el("div", { className: "actions" }, timeLabel(message), edit, copy, keep));
    if (screen === "chat") renderMemoryCards(node, message);
  } else {
    if (message.speaker) node.append(el("div", { className: "speaker" }, largeAvatar(findCharacter(message.characterId) ?? { name: message.speaker }), el("span", { textContent: message.speaker })));
    updateAssistant(node, message, index);
  }
  return node;
}

const partlyOnCpu = (stats) => Boolean(stats?.gpu && stats.gpuLayers < stats.totalLayers);
/** VRAMが空けば、GPUだけで動くモデルか。tooBig は、もともとVRAMに収まらない大きさ。 */
const lacksVram = (stats) => partlyOnCpu(stats) && !stats.tooBig;
let slowed = false; // 読み込んでいるモデルが、VRAMの不足でCPUに回っているか

/** VRAMが足りずCPUに回ったことの知らせ。ほかのアプリを閉じた後に、読み込み直せる。 */
function slowNote({ gpuLayers }) {
  const button = el("button", { textContent: "GPUで読み込み直す", onclick: async () => {
    if (running) return setStatus("今の生成が終わってから押してください");
    button.disabled = true;
    try {
      slowed = lacksVram(await api.reloadModel());
      if (slowed) setStatus("まだVRAMが足りないため、CPUも使って動かします");
      else {
        setStatus("GPUで読み込み直しました");
        note.remove();
      }
    } catch (error) {
      setStatus(error.message);
    }
    button.disabled = false;
  } });
  const note = el("div", { className: "slow-note" },
    el("p", { className: "note", textContent: `VRAMが足りないため、${gpuLayers ? "一部を" : ""}CPUで動かしています。返答が遅くなります。ゲームなど、GPUを使うほかのアプリを閉じてから押してください。` }), button);
  return note;
}

/** 回答にかかった時間の内訳。 */
function describeStats(stats, talkTimes) {
  if (!stats && !talkTimes) return "";
  const seconds = (ms) => `${(ms / 1000).toFixed(1)}秒`;
  return [
    talkTimes && `話し終わってから声が出るまで: ${seconds(talkTimes.total)}\n　聞き取り ${seconds(talkTimes.hear)}、返事の書き始め ${seconds(talkTimes.write)}、声の用意 ${seconds(talkTimes.voice)}、話し終わりの確認 ${seconds(talkTimes.decide)}`,
    ...(stats ? [
    stats.gpu ? `GPU: ${stats.gpuLayers}/${stats.totalLayers}層（${stats.gpu}）` : "GPU: 未使用",
    `モデルの準備: ${seconds(stats.waitMs)}`,
    stats.readMs !== null && `質問の読み取り: ${seconds(stats.readMs)}`,
    stats.toolMs > 0 && `検索などの待ち: ${seconds(stats.toolMs)}`,
    `コンテキスト長: ${stats.contextSize}`,
    ] : []),
  ].filter(Boolean).join("\n");
}

const timeLabel = ({ createdAt }) => (createdAt ? el("time", { dateTime: new Date(createdAt).toISOString(), textContent: formatTime(createdAt) }) : null);

function updateAssistant(node, message, index) {
  const live = running?.message === message;
  let thought = node.querySelector("details.thought");
  if (message.thought && !thought) {
    thought = el("details", { className: "thought" }, el("summary", { textContent: "考えた内容" }), el("div"));
    node.insertBefore(thought, node.querySelector(".speaker")?.nextSibling ?? node.firstChild);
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
  if (message.merged) return updateMerged(node, body, message, live, index);
  const content = stripRecord(stripName(message.content, message.speaker));
  if (content && live) renderGrowing(body, content);
  else if (content) renderMarkdown(body, content);
  else body.textContent = live ? message.stage ?? (message.thought ? "考えています…" : "…") : "";
  if (live) return;
  const sources = webSources(message);
  if (sources.length) {
    node.querySelector(".sources")?.remove();
    node.append(el("div", { className: "sources" }, el("span", { textContent: "調べたページ" }),
      ...sources.map(({ url, title }) => el("a", { href: url, target: "_blank", title: url, textContent: title }))));
  }
  node.querySelectorAll(".error, .actions").forEach((n) => n.remove());
  if (message.error) node.append(el("p", { className: "error", textContent: message.error }));
  else if (message.content && !content) body.replaceChildren(el("p", { className: "note", textContent: "アプリの内部用の文章だけの返事だったため、表示していません" }));
  const copy = el("button", { textContent: "コピー", onclick: () => copyText(content, copy) });
  const info = [shortModelName(message.model), message.talkTimes && `声が出るまで${(message.talkTimes.total / 1000).toFixed(1)}秒`, message.tokensPerSecond && `${message.tokensPerSecond.toFixed(1)} トークン/秒`, partlyOnCpu(message.stats) && `GPU ${message.stats.gpuLayers}/${message.stats.totalLayers}層（${message.stats.gpuLayers ? "一部が" : ""}CPUで動作）`, message.cut ? "アプリが閉じたため、途中までです" : message.stopped && "停止しました"].filter(Boolean).join("・");
  node.append(el("div", { className: "actions" }, timeLabel(message),
    content ? copy : null,
    content && findCharacter(message.characterId)?.voice ? readButton(message) : null,
    index === chat.messages.length - 1 ? el("button", { textContent: "再生成", onclick: () => regenerate(index) }) : null,
    screen === "image" && index === chat.messages.length - 1 ? el("button", { className: "suggest", textContent: "この文で画像を作る", title: "文章で答えずに、画像の指示として使います", onclick: () => drawAnswered(index) }) : null,
    screen === "chat" && index === chat.messages.length - 1 && asksForImage(chat.messages[index - 1]) ? el("button", { className: "suggest", textContent: "この内容で画像を作る", onclick: () => askForImage(chat.messages[index - 1].content, chat.characterId) }) : null,
    el("span", { textContent: info, title: describeStats(message.stats, message.talkTimes) })));
  node.querySelector(".slow-note")?.remove();
  if (slowed && index === chat.messages.length - 1 && lacksVram(message.stats)) node.append(slowNote(message.stats));
  if (screen !== "chat") return;
  renderVoiceCard(node, message, index);
  renderMemoryCards(node, message);
}

/** まとめたプロンプト。その場で直して、コピーや画像の作成に使える。 */
function updateMerged(node, body, message, live, index) {
  if (live) return void (body.textContent = "今までの条件をまとめています…");
  node.querySelectorAll(".error, .actions").forEach((n) => n.remove());
  body.className = "body merged";
  body.textContent = "";
  if (message.content) {
    const area = el("textarea", { value: message.content, rows: Math.min(14, Math.ceil(message.content.length / 45) + message.content.split("\n").length), maxLength: 4000, ariaLabel: "まとめたプロンプト" });
    const target = chat;
    area.oninput = () => { message.content = area.value; };
    area.onchange = () => api.saveChat(target).catch((error) => setStatus(`保存できませんでした: ${error.message}`));
    const copy = el("button", { textContent: "コピー", onclick: () => copyText(area.value, copy) });
    const avoid = message.negative === undefined ? null : el("textarea", { value: message.negative, rows: 2, maxLength: 2000, ariaLabel: "まとめた、入れたくないもの" });
    if (avoid) {
      avoid.oninput = () => { message.negative = avoid.value; };
      avoid.onchange = area.onchange;
    }
    body.append(el("p", { textContent: "まとめたプロンプト（直せます）" }), area,
      ...(avoid ? [el("p", { textContent: "入れたくないもの（直せます）" }), avoid] : []),
      el("div", { className: "image-tools" }, el("button", { className: "primary", textContent: "この内容で作る", onclick: () => drawMerged(message) }), copy, el("button", { textContent: "お気に入りに加える", onclick: () => addFavorite(area.value, message) })),
      el("details", { className: "image-prompt" }, el("summary", { textContent: "まとめる前の内容" }), el("ol", {}, ...message.asked.map((text) => el("li", { textContent: text })))));
  }
  if (message.error) node.append(el("p", { className: "error", textContent: message.error }));
  node.append(el("div", { className: "actions" }, timeLabel(message),
    index === chat.messages.length - 1 ? el("button", { textContent: "まとめ直す", onclick: () => regenerate(index) }) : null,
    el("span", { textContent: [shortModelName(message.model), message.stopped && "停止しました"].filter(Boolean).join("・") })));
}

/** 要約した範囲の終わりに出す、要約の中身。ここで直せる。 */
function summaryNode(target) {
  const { summary } = target;
  const title = summary.upTo ? "ここまでを要約して、以降の回答に使っています" : `${summary.from ? `「${summary.from}」` : "前の会話"}から引き継いだ要約`;
  const body = el("div", { textContent: summary.text });
  const edit = el("button", { textContent: "直す", onclick: () => {
    const area = el("textarea", { value: summary.text, rows: 12, maxLength: 8000, ariaLabel: "要約" });
    const close = () => node.replaceWith(Object.assign(summaryNode(target), { open: true }));
    body.replaceWith(area);
    row.replaceChildren(el("button", { textContent: "取消", onclick: close }), el("button", { className: "primary", textContent: "保存", onclick: async () => {
      if (running?.chat === target) return setStatus("今の生成が終わってから保存してください");
      const text = area.value.trim();
      if (!text) return;
      target.summary = { ...target.summary, text, ...(!target.summary.upTo && { base: text }) };
      close();
      await api.saveChat(target).catch((error) => setStatus(`保存できませんでした: ${error.message}`));
    } }));
    area.focus();
  } });
  const row = el("div", { className: "row" }, edit);
  const node = el("details", { className: "summary-note" }, el("summary", { textContent: title }), body, row);
  return node;
}

/** 作成中の画像の、進み具合と中止ボタン。 */
function showProgress(body, message) {
  if (!body.querySelector(".making")) {
    body.replaceChildren(el("div", { className: "making" }, el("p"), el("progress", { max: 1 }),
      el("button", { textContent: "中止", onclick: stopRunning })));
  }
  const { step, steps, stage, remainingMs } = message;
  const finishing = step && step === steps;
  const text = finishing ? "仕上げています…" : step ? `画像を作っています… ${step}/${steps}`
    : { intent: "頼まれた内容を確かめています…", plan: "前の指示と合わせています…", translate: "指示を英語に直しています…", avoid: "入れたくないものを、モデルに合わせて直しています…", load: "画像のモデルを読み込んでいます…" }[stage] ?? "画像を作る準備をしています…";
  body.querySelector("p").textContent = [
    running.total > 1 && `${running.made + 1}枚目 / ${running.total}枚`, text,
    !finishing && remainingMs && `あと約${Math.max(1, Math.round(remainingMs / 1000))}秒`,
  ].filter(Boolean).join("・");
  const bar = body.querySelector("progress");
  if (step) bar.value = step / steps;
  else bar.removeAttribute("value"); // 量がわからない間は、動いていることだけを示す
}

/** 作った条件。同じ条件で作り直すときの手がかりになる。 */
function conditionsNode({ prompt, english, negative, wording, modelId, seed, base, change, width, height, character }, model) {
  const rephrased = findImageModel(modelId)?.negative === null;
  const rows = [
    ["指示", prompt], ["キャラクター", character?.name], ["英語にした指示", english],
    ["入れたくないもの", negative && rephrased && !wording ? `${negative}（言い換えられず、使っていません）` : negative], [rephrased ? "言い換えて加えた言葉" : "英語にしたもの", wording],
    ["モデル", findImageModel(modelId)?.name ?? model], ["シード値", seed],
    ["変化の大きさ", base && (change === undefined ? "記録なし（元の画像を使用）" : `${change}%・${describeChange(change)}`)], ["大きさ", `${width}×${height}`],
  ].filter(([, value]) => value !== undefined && value !== null && value !== false && value !== "");
  const words = new Set([prompt, english, negative, wording]); // 会話の中の検索で探す、文章の部分
  return el("details", { className: "image-prompt" }, el("summary", { textContent: "作った条件" }),
    el("dl", {}, ...rows.flatMap(([name, value]) => [el("dt", { textContent: name }), el("dd", { className: words.has(value) ? "words" : "", textContent: String(value) })])));
}

/** 作った画像を出す。作成中は進み具合を出す。 */
function updateImage(node, body, message, live, index) {
  if (live) return showProgress(body, message);
  const { image } = message;
  body.textContent = "";
  if (image) {
    const chatId = chat.id;
    const save = () => saveImage(image.file);
    const enlarge = () => openViewer({ ...image, createdAt: message.createdAt, chatId });
    const proceed = () => continueFrom(chatId, image.file);
    const redraw = () => openRedraw(chatId, image.file);
    const compare = () => openCompare(chatId, image.file);
    const others = [
      ["同じ条件で作る", () => openRedraw(chatId, image.file, { same: true })],
      ...(image.prompt ? [["指示をお気に入りに加える", () => addFavorite(image.prompt, image)]] : []),
      ["保存先のフォルダを開く", () => api.showImage(image.file).catch((error) => setStatus(error.message))],
      ["画像を消す", () => removeImage(chatId, image.file)],
    ];
    const picture = el("img", { className: "image", alt: "作成した画像", title: "クリックで拡大", role: "button", tabIndex: 0, onclick: enlarge, onkeydown: (event) => {
      if (event.key === "Enter") enlarge();
    }, oncontextmenu: (event) => {
      event.preventDefault();
      openMenu([["拡大", enlarge], ["画像を保存", save], ["この画像を直す", proceed], ["作り直す", redraw], ...(image.base ? [["元の画像と見比べる", compare]] : []), ...others], event.clientX, event.clientY);
    } });
    // 読み込む前から場所を確保し、縦長でも画面に収まる大きさにする
    picture.style.aspectRatio = `${image.width} / ${image.height}`;
    picture.style.width = `min(100%, ${70 * image.width / image.height}vh)`;
    api.getImage(image.file).then((src) => { picture.src = src; }, () => picture.replaceWith(el("p", { className: "error", textContent: "画像のファイルが見つかりません" })));
    const more = el("button", { className: "more", textContent: "…", title: "ほかの操作", ariaLabel: "画像のほかの操作", onclick: () => {
      const { left, bottom } = more.getBoundingClientRect();
      openMenu(others, left, bottom);
    } });
    body.append(picture, el("div", { className: "image-tools" },
      el("button", { className: "primary", textContent: "画像を保存", onclick: save }),
      el("button", { textContent: "この画像を直す", onclick: proceed }),
      el("button", { textContent: "作り直す", onclick: redraw }),
      image.base ? el("button", { textContent: "元の画像と見比べる", onclick: compare }) : null, more));
    if (image.prompt) body.append(conditionsNode(image, message.model));
  }
  if (message.removed) body.append(el("p", { className: "note", textContent: "画像を消しました" }));
  node.querySelectorAll(".error, .actions").forEach((n) => n.remove());
  if (message.error) node.append(el("p", { className: "error", textContent: message.error }));
  const info = [shortModelName(message.model), image && `${image.width}×${image.height}`, image && `${Math.round(image.ms / 1000)}秒`, message.stopped && "停止しました"].filter(Boolean).join("・");
  const again = image ? "もう1枚作る" : message.redo?.count > 1 || message.batch ? "残りを作る" : "再生成";
  node.append(el("div", { className: "actions" }, timeLabel(message),
    screen === "image" && index === chat.messages.length - 1 ? el("button", { textContent: again, onclick: () => regenerate(index) }) : null,
    el("span", { textContent: info })));
}

const findImage = (target, file) => target.messages.findIndex((m) => m.image?.file === file);

/** 画像の記録と、それがある会話。指示の記録がない以前の画像は、頼んだ文章で補う。見つからなければ null。 */
async function findRecord(chatId, file) {
  const target = chat?.id === chatId ? chat : await loadChat(chatId).catch(() => null);
  const index = target ? findImage(target, file) : -1;
  return index < 0 ? null : { target, message: target.messages[index], image: previousImage(target.messages.slice(0, index + 1)) };
}

/** 元の画像（file）の記録。同じ会話になければ、ほかの会話から探す。 */
async function findSource(target, file) {
  const chatId = findImage(target, file) >= 0 ? target.id : (await api.listImages()).find((i) => i.file === file)?.chatId;
  return chatId ? findRecord(chatId, file) : null;
}

const closeImageDialogs = () => ["redraw-dialog", "compare-dialog", "viewer-dialog", "gallery-dialog"].forEach((id) => $(id).close());

/** 画像を作る場所へ移る。文章のチャットにある画像からは、「画像」で新しく始める。 */
async function goToDrawing(target) {
  if (chat === target && screen === "image") return;
  if (chatKind(target) === "image") return openChat(target.id);
  setScreen("image");
  newChat();
}

/* ---------- 元にする画像と、変化の大きさ ---------- */
function setSource(image) {
  source = image;
  renderSource();
}

function renderSource() {
  $("image-source").hidden = !source || screen !== "image";
  const hasImage = chat?.messages.some((m) => m.image);
  $("input").placeholder = screen === "chat" ? "メッセージを入力（Enterで送信、Shift+Enterで改行）" : source ? "直したいところを入力（例: 背景を夜にして）" : hasImage ? "新しく作る画像の説明を入力（前の画像は「この画像を直す」から）" : "作りたい画像の説明を入力（例: 夕焼けの海辺を歩く柴犬）";
  const picture = $("source-image");
  if (!source || picture.dataset.file === source.file) return;
  const { file } = source;
  picture.dataset.file = file;
  picture.removeAttribute("src");
  api.getThumbnail(file).then((src) => { if (picture.dataset.file === file) picture.src = src; }, () => {});
}

const CHANGE_INPUTS = ["image-change", "redraw-change"];

function setChange(id, value) {
  $(id).value = value;
  $(`${id}-text`).textContent = `${value}%・${describeChange(Number(value))}`;
}

/* ---------- 入れたくないもの ---------- */
const standardNegative = (modelId) => findImageModel(modelId)?.negative ?? "";
/** そのモデルで今使う内容。本人が変えていなければ、標準。 */
const negativeOf = (modelId) => (typeof settings.negatives[modelId] === "string" ? settings.negatives[modelId] : standardNegative(modelId));
/** 標準に加えた項目。 */
const addedNegative = ({ negative, modelId }) => extraItems(negative, standardNegative(modelId));
/** 標準から変えてあれば、残しておく内容。 */
const changedNegative = ({ negative, modelId }) => (negative === undefined || negative === standardNegative(modelId) ? {} : { negative, modelId });

/** 作る内容を、別のモデル用に変える。「入れたくないもの」は、本人が加えた分だけを引き継ぐ。0.18.0までの画像には記録がなく、標準で作っている。 */
function withImageModel(drawing, modelId) {
  const { negative = standardNegative(drawing.modelId) } = drawing;
  if (drawing.modelId === modelId) return { ...drawing, negative };
  return { ...drawing, modelId, negative: moveNegative(negative, standardNegative(drawing.modelId), negativeOf(modelId)), english: undefined, wording: undefined };
}

/** prefix は、入力欄の下（negative）か、作り直しの画面（redraw-negative）。 */
function renderNegativeState(prefix, modelId) {
  const model = findImageModel(modelId);
  if (!model) return;
  const text = $(prefix).value;
  const rephrased = model.negative === null;
  const added = addedNegative({ negative: text, modelId });
  const changed = text.trim() !== standardNegative(modelId);
  const main = added.length ? added.join("、") : changed && !rephrased ? (text.trim() ? "標準から変更" : "なし") : model.negative ? "標準" : "なし";
  $(`${prefix}-state`).textContent = [main, rephrased && (added.length ? "言い換えて使います" : "このモデルでは直接は効きません")].filter(Boolean).join("・");
  $(`${prefix}-state`).title = main;
  $(`${prefix}-note`).textContent = rephrased
    ? `${model.name}では、ネガティブプロンプトは効きません。${settings.modelFile ? "代わりに、会話用のモデルが「眼鏡」を「裸眼」のように言い換えて、指示に加えます。必ず消えるとは限りません。" : "言い換えて指示に加えるには、会話用のモデルが必要です。今は使われません。"}`
    : `「、」で区切って書きます。日本語でも書けます。${prefix === "negative" ? `内容は${model.name}用に覚えます。` : "ここでの変更は、これから作る画像だけに使います。"}`;
  $(`${prefix}-reset`).disabled = !changed;
  $(`${prefix}-reset`).textContent = model.negative ? "標準に戻す" : "空にする";
}

function renderNegative() {
  const model = currentImageModel();
  $("negative-box").hidden = !model || screen !== "image";
  if (!model) return;
  $("negative").value = negativeOf(model.id);
  renderNegativeState("negative", model.id);
}

/** 今のモデル用の内容を変える。標準と同じなら記録を消し、標準が変わったときに合わせる。 */
function setNegative(text) {
  const { id } = currentImageModel();
  const { [id]: _before, ...others } = settings.negatives;
  settings.negatives = text.trim() === standardNegative(id) ? others : { ...others, [id]: text };
  renderNegativeState("negative", id);
}

const saveNegative = () => api.saveSettings({ negatives: settings.negatives }).catch((error) => setStatus(`保存できませんでした: ${error.message}`));

function bindNegativeEvents() {
  $("negative").oninput = (e) => setNegative(e.target.value);
  $("negative").onchange = saveNegative;
  $("negative-box").ontoggle = renderNegative; // 会話用のモデルの有無で、説明が変わる
  $("negative-reset").onclick = () => {
    $("negative").value = standardNegative(currentImageModel().id);
    setNegative($("negative").value);
    saveNegative();
  };
  $("redraw-negative").oninput = () => renderNegativeState("redraw-negative", $("redraw-model").value);
  $("redraw-negative-reset").onclick = () => {
    $("redraw-negative").value = standardNegative($("redraw-model").value);
    renderNegativeState("redraw-negative", $("redraw-model").value);
  };
}

/** 次に起動したときも同じ値から始められるよう、残しておく。 */
async function rememberChange(value) {
  if (settings.imageChange === value) return;
  setChange("image-change", value);
  settings = await api.saveSettings({ imageChange: value });
}

/** 選んだ画像を元にして、直したいところを入力できるようにする。chatId は、その画像がある会話。 */
async function continueFrom(chatId, file) {
  const record = await findRecord(chatId, file);
  if (!record) return;
  closeImageDialogs();
  await goToDrawing(record.target);
  $("image-size").value = record.message.imageSize ?? "square";
  setSource(record.image);
  $("input").focus();
}

/**
 * 画像を、同じ指示か、書き直した指示で作り直す。same なら、その画像を作ったときの条件（元の画像、モデル、シード値、変化の大きさ）を入れておく。
 * 結果は元のまとまりの最後に並べる。
 */
async function openRedraw(chatId, file, { same = false } = {}) {
  if (running) return ask("今の生成が終わってから、作り直してください。");
  if (!currentImageModel()) return openModels("image");
  const record = await findRecord(chatId, file);
  if (!record) return;
  const { target, message, image } = record;
  const base = same ? image.base && (await findSource(target, image.base))?.image : image;
  const madeWith = imageModels.find((m) => m.id === image.modelId && m.installed);
  $("redraw-title").textContent = same ? "同じ条件で作る" : "画像を作り直す";
  $("redraw-prompt").value = image.prompt;
  $("redraw-size").value = message.imageSize ?? "square";
  $("redraw-count").value = same ? "1" : $("image-count").value;
  $("redraw-model").value = (same && madeWith ? madeWith : currentImageModel()).id;
  // 選んだモデルに合わせて、「入れたくないもの」も入れ直す
  const fillNegative = () => {
    $("redraw-negative").value = withImageModel(image, $("redraw-model").value).negative;
    renderNegativeState("redraw-negative", $("redraw-model").value);
  };
  fillNegative();
  $("redraw-model").onchange = fillNegative;
  $("redraw-negative-box").open = false;
  $("redraw-seed").value = same ? image.seed ?? "" : "";
  $("redraw-change-box").hidden = !base;
  setChange("redraw-change", (same ? image.change : undefined) ?? settings.imageChange);
  $("redraw-note").textContent = [
    same && image.base && !base && "元の画像は消されているため、指示だけで新しく作ります。",
    same && image.modelId && !madeWith && "作ったときのモデルが入っていないため、別のモデルで作ります。",
    same && image.seed !== undefined && "シード値も同じなので、何も変えなければほぼ同じ絵になります。",
    "元の画像は残ります。",
  ].filter(Boolean).join("");
  $("redraw-form").onsubmit = async (event) => {
    event.preventDefault();
    const prompt = $("redraw-prompt").value.trim();
    if (!prompt || running) return;
    const modelId = $("redraw-model").value;
    const change = Number($("redraw-change").value);
    const seed = $("redraw-seed").value;
    const edited = prompt !== image.prompt.trim();
    const negative = $("redraw-negative").value.trim();
    const kept = !edited && image.modelId === modelId;
    const drawing = {
      prompt, modelId, negative, size: $("redraw-size").value, count: Number($("redraw-count").value), ...(seed && { seed: Number(seed) }),
      ...(base && { base: base.file, change }), character: image.character,
      ...(edited ? { requests: [...image.requests, prompt], whole: image.requests.length, previous: image } : { requests: image.requests, whole: image.whole, ...(kept && { english: image.english, ...(negative === image.negative && { wording: image.wording }) }) }),
    };
    closeImageDialogs();
    await goToDrawing(target);
    if (base) await rememberChange(change);
    if (running) return; // 待つ間に、別の生成が始まった
    if (!chat) startImageChat(prompt, drawing);
    await draw(drawing);
  };
  $("redraw-dialog").showModal();
}

/** 作り直した画像を、元の画像と並べる。気に入ったほうから続けられる。 */
async function openCompare(chatId, file) {
  const record = await findRecord(chatId, file);
  if (!record) return;
  const { target, image } = record;
  const before = await findSource(target, image.base);
  const side = (title, picture, owner) => {
    if (!picture) return el("figure", {}, el("figcaption", { textContent: title }), el("p", { className: "note", textContent: "元の画像は消されています" }));
    const img = el("img", { alt: title });
    api.getImage(picture.file).then((src) => { img.src = src; }, () => img.replaceWith(el("p", { className: "error", textContent: "画像のファイルが見つかりません" })));
    img.style.aspectRatio = `${picture.width} / ${picture.height}`;
    return el("figure", {}, el("figcaption", { textContent: title }), img, el("p", { className: "note", textContent: picture.prompt }),
      el("button", { textContent: "この画像を直す", onclick: () => continueFrom(owner.id, picture.file) }));
  };
  const amount = image.change === undefined ? "" : `（変化の大きさ ${image.change}%）`;
  $("compare").replaceChildren(side("元の画像", before?.image, before?.target), side(`作り直した画像${amount}`, image, target));
  $("compare-dialog").showModal();
}

/** 画像を1枚消す。消したら true を返す。 */
async function removeImage(chatId, file) {
  if (running?.chat.id === chatId) return void ask("今の生成が終わってから、消してください。");
  if (!await ask("この画像を消しますか？ 元に戻せません。") || running?.chat.id === chatId) return false;
  return dropImages(chatId, [file]);
}

/** 1つの会話から、画像をまとめて消す。 */
async function dropImages(chatId, files) {
  const target = chat?.id === chatId ? chat : await loadChat(chatId);
  const indexes = files.map((file) => findImage(target, file)).filter((index) => index >= 0);
  if (!indexes.length) return false;
  for (const file of files) dropImage(target, findImage(target, file));
  await api.saveChat(target);
  if (files.includes(source?.file)) setSource(null);
  if (target === chat) {
    const { scrollTop } = $("messages");
    renderMessages();
    $("messages").scrollTop = scrollTop;
  }
  return true;
}

function dropImage(target, index) {
  if (index < 0) return;
  // 同じ依頼への返事がほかにあれば、その分だけを除く。なければ、返事を消したことを残す
  if ([target.messages[index - 1], target.messages[index + 1]].some((m) => m?.role === "assistant")) {
    target.messages.splice(index, 1);
    if (index < target.summary?.upTo) target.summary.upTo--;
  }
  else {
    delete target.messages[index].image;
    target.messages[index].removed = true;
  }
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
    $("gallery").querySelector(`button[data-file="${file}"]`)?.remove();
  };
  $("viewer-chat").hidden = !$("gallery-dialog").open;
  $("viewer-chat").onclick = async () => {
    $("viewer-dialog").close();
    $("gallery-dialog").close();
    await openChat(chatId);
    drawAll();
    messageNodes[findImage(chat, file)]?.scrollIntoView();
  };
  $("viewer-continue").onclick = () => continueFrom(chatId, file);
  $("viewer-dialog").showModal();
  picture.dataset.file = file;
  try {
    const src = await api.getImage(file);
    if (picture.dataset.file === file) picture.src = src; // 読み込む間に別の画像を開いていたら、そのままにする
  } catch {
    report("画像のファイルが見つかりません");
  }
}

let picked = null; // 「作った画像」で、まとめて消すために選んだもの。ファイル名 -> 画像の記録。選んでいないときは null

function renderPicked() {
  const total = picked ? [...picked.values()].reduce((sum, { size }) => sum + size, 0) : 0;
  $("gallery-select").textContent = picked ? "選ぶのをやめる" : "選んで消す";
  $("gallery-count").textContent = picked ? `${picked.size}枚・${formatSize(total)}` : "";
  $("gallery-all").hidden = $("gallery-remove").hidden = !picked;
  $("gallery-remove").disabled = !picked?.size;
  for (const button of $("gallery").querySelectorAll("button")) button.ariaPressed = picked ? String(picked.has(button.dataset.file)) : null;
}

/** 選んだ画像を、会話ごとにまとめて消す。 */
async function removePicked() {
  if (running) return void ask("今の生成が終わってから、消してください。");
  if (!await ask(`選んだ${picked.size}枚の画像を消しますか？ 元に戻せません。会話の文章は残ります。`) || running || !picked) return;
  for (const [chatId, images] of Object.entries(Object.groupBy(picked.values(), (image) => image.chatId))) await dropImages(chatId, images.map(({ file }) => file));
  await openGallery();
  if ($("storage-dialog").open) refreshStorage();
}

async function openGallery({ select = false } = {}) {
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
    const button = el("button", { title: image.prompt || image.title, onclick: () => {
      if (!picked) return openViewer(image);
      if (!picked.delete(image.file)) picked.set(image.file, image);
      renderPicked();
    } }, picture, el("span", { textContent: image.title }));
    button.dataset.file = image.file;
    return button;
  }));
  picked = select ? new Map() : null;
  $("gallery-select").hidden = !images.length;
  $("gallery-select").onclick = () => { picked = picked ? null : new Map(); renderPicked(); };
  $("gallery-all").onclick = () => { picked = new Map(images.filter(({ file }) => $("gallery").querySelector(`[data-file="${file}"]`)).map((image) => [image.file, image])); renderPicked(); };
  renderPicked();
  if (!images.length) $("gallery").append(el("p", { className: "note", textContent: "まだありません。作った画像がここに並びます" }));
  if (!$("gallery-dialog").open) $("gallery-dialog").showModal();
}

/** 引き継ぎとまとめのボタンは、使える内容があるときだけ出す。 */
function renderContextBar() {
  const answered = Boolean(chat?.messages.length || chat?.summary);
  for (const id of ["carry-chat", "carry-image"]) $(id).hidden = !answered;
  for (const id of ["merge-prompt", "carry-back"]) $(id).hidden = screen !== "image" || !chat || !pastRequests().length;
}

const FIRST_DRAWN = 40; // 長い会話を開いたとき、先に描く発言の数。残りは、少しずつ上に足す

function renderMessages() {
  drawn = null;
  renderContextBar();
  renderCharacter();
  const box = $("messages");
  if (!chat && models.length && findProject(projectId)) {
    box.replaceChildren(projectPage(findProject(projectId)));
    return;
  }
  if (!chat && screen === "image") {
    const ready = Boolean(currentImageModel());
    box.replaceChildren(el("div", { className: "empty" },
      el("h1", { textContent: ready ? "どんな画像を作りましょうか？" : "画像のモデルを入れましょう" }),
      el("p", { textContent: ready ? "作りたい画像の説明を、下の欄に入力してください。できた画像は、「この画像を直す」を押すと少しずつ直せます。" : "画像用のモデルを1つダウンロードすると、画像を作れます。" }),
      ready ? null : el("button", { className: "primary", textContent: "モデルを選ぶ", onclick: () => openModels("image") })));
    return;
  }
  const character = currentCharacter();
  if (!chat && character && models.length) {
    box.replaceChildren(el("div", { className: "empty" }, largeAvatar(character), el("h1", { textContent: character.name }),
      el("p", { className: "greeting", textContent: character.greeting || "話しかけてみましょう。" }), characterPicker()));
    return;
  }
  if (!chat) {
    box.replaceChildren(el("div", { className: "empty" },
      el("h1", { textContent: models.length ? "何を手伝いましょうか？" : "はじめにモデルを入れましょう" }),
      el("p", { textContent: models.length ? "質問、文章作成、翻訳、コードなど、自由に入力してください。" : "AIの本体となるモデルを1つダウンロードすると、チャットを始められます。" }),
      models.length ? null : el("button", { className: "primary", textContent: "モデルを選ぶ", onclick: () => openModels("chat") }), models.length && characters.length ? characterPicker() : null,
      models.length && settings.memory && !memories.length ? el("button", { className: "quiet", textContent: "呼び方や答え方の好みを登録する", onclick: openMemory }) : null));
    return;
  }
  const { messages, summary } = chat;
  messageNodes = Array(messages.length);
  drawn = { chat, summary, from: isPlain() && messages.length > FIRST_DRAWN * 1.5 ? messages.length - FIRST_DRAWN : 0 };
  box.replaceChildren(...drawMessages(drawn.from, messages.length));
  if (drawn.from) drawEarlier(drawn);
  if (!messageNodes.length && summary) {
    box.append(Object.assign(summaryNode(chat), { open: true }), el("p", { className: "note", style: "text-align: center", textContent: "この内容を踏まえて答えます。続きを下の欄に入力してください。" }));
  }
  if (running?.chat === chat) running.node = messageNodes.at(-1);
  box.scrollTop = box.scrollHeight;
  updateToBottom();
}

/** 1つずつ縦に並ぶだけの会話か。画像は、まとめて並べることがある。 */
const isPlain = () => screen === "chat" && !chat.messages.some((m) => m.batch);

/** from から to の手前までの発言を描く。一度に作った画像は、見比べられるように並べる。 */
function drawMessages(from, to) {
  const { messages, summary } = chat;
  for (let index = from; index < to; index++) messageNodes[index] = messageNode(messages[index], index);
  const indexes = Array.from({ length: to - from }, (_, i) => from + i);
  return Object.values(Object.groupBy(indexes, (index) => `_${messages[index].batch ?? index}`)).flatMap((group) => {
    const nodes = group.map((index) => messageNodes[index]);
    const node = nodes.length > 1 ? el("div", { className: "batch" }, ...nodes) : nodes[0];
    return summary && group.includes(summary.upTo) ? [summaryNode(chat), node] : [node];
  });
}

/** まだ描いていない古い発言を、見ている位置を変えずに上に足す。 */
function prependEarlier(count) {
  const from = Math.max(0, drawn.from - count);
  const nodes = drawMessages(from, drawn.from);
  drawn.from = from;
  const box = $("messages");
  const { scrollHeight, scrollTop } = box;
  box.prepend(...nodes);
  box.scrollTop = scrollTop + box.scrollHeight - scrollHeight;
}

function drawEarlier(target) {
  setTimeout(() => {
    if (drawn !== target || !target.from) return;
    prependEarlier(FIRST_DRAWN);
    drawEarlier(target);
  }, 15);
}

/** 検索など、会話の全体が要るときに、残りを描き終える。 */
function drawAll() {
  if (drawn?.from) prependEarlier(Infinity);
}

/** 表示中の会話を、index の発言から後だけ描き直して、一番下に移る。それより前が変わっていれば、全部を描き直す。 */
function renderFrom(index) {
  const { messages, summary } = chat;
  if (drawn?.chat !== chat || !isPlain() || drawn.summary !== summary || index < drawn.from || summary?.upTo >= index || !messageNodes.length) return renderMessages();
  renderContextBar();
  renderCharacter();
  for (const node of messageNodes.splice(index)) node?.remove();
  const box = $("messages");
  box.append(...drawMessages(index, messages.length));
  if (running?.chat === chat) running.node = messageNodes.at(-1);
  box.scrollTop = box.scrollHeight;
  updateToBottom();
}

/** 書き終わった返事を仕上げる。途中で上を読んでいたら、その位置のままにする。 */
function renderFinished() {
  const node = messageNodes[chat.messages.length - 1];
  if (drawn?.chat !== chat || !isPlain() || drawn.summary !== chat.summary || !node?.isConnected) return renderMessages();
  renderContextBar();
  renderCharacter();
  const box = $("messages");
  const atBottom = isAtBottom();
  updateAssistant(node, chat.messages.at(-1), chat.messages.length - 1);
  if (atBottom) box.scrollTop = box.scrollHeight;
  updateToBottom();
}

function isAtBottom() {
  const { scrollHeight, scrollTop, clientHeight } = $("messages");
  return scrollHeight - scrollTop - clientHeight < 80;
}

/** 読んでいる位置が下の端から離れたら、一番下へ戻るボタンを出す。 */
function updateToBottom() {
  const { scrollHeight, scrollTop, clientHeight } = $("messages");
  $("to-bottom").hidden = !chat || scrollHeight - scrollTop - clientHeight < 160;
}

function scrollToBottom() {
  const box = $("messages");
  box.scrollTo({ top: box.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

function updateSendButton() {
  for (const id of ["carry-chat", "carry-image", "merge-prompt", "carry-back"]) $(id).disabled = Boolean(running);
  showStop($("send"), Boolean(running));
}

/** 送信ボタンを、生成中だけ赤い「停止」にする。 */
function showStop(button, stop) {
  button.textContent = stop ? "停止" : "送信";
  button.classList.toggle("danger", stop);
}

/* ---------- 送信と生成 ---------- */
/** said は、声で話した文章。省くと、入力欄の文章を送る。 */
/** said は、声で話した文章。saidTurn は、その1回分（turn）。 */
async function submit(said = null, saidTurn = null) {
  const content = said ?? $("input").value.trim();
  if (running || !content) return;
  if (said === null && reading.some(({ key }) => key === draftKey)) return setStatus("ファイルを読み終わってから、送信してください");
  if (screen === "image") return submitImage(content);
  if (!settings.modelFile) return openModels("chat");
  chat ??= { id: draftId, kind: "chat", title: toTitle(content), untitled: true, createdAt: Date.now(), messages: greetingMessages(currentCharacter()), ...(projectId && { projectId }), ...(currentCharacter() && { characterId }) };
  if (!chat.title) chat.title = toTitle(content);
  chat.messages.push({ role: "user", content, createdAt: Date.now(), ...(attachments.length && { attachments }) });
  if (saidTurn) Object.assign(saidTurn, { chat, user: chat.messages.at(-1) });
  if (draftKey !== chat.id) moveDraft();
  if (said === null) clearInput(); // 話している間に書いていた文章は残す
  attachments = [];
  renderAttachments();
  keepDraft();
  await (asksToMerge() ? mergePrompt() : respond(saidTurn));
}

/** 作った画像が残っているチャット（0.14.0まで）で、画像の条件をまとめるよう頼まれたか。 */
function asksToMerge() {
  const { content } = chat.messages.at(-1);
  return /プロンプト|画像|条件/.test(content) && imageIntent(content) === "summarize" && pastRequests().length > 0;
}

const toTitle = (content) => content.replace(/\s+/g, " ").slice(0, 30);

function clearInput() {
  $("input").value = "";
  resizeInput();
  keepDraft();
}

/** 「画像」で新しいまとまりを始める。base は元にした画像で、送信し直すときに使う。 */
function startImageChat(content, { size, base = null }) {
  chat = { id: draftId, kind: "image", title: toTitle(content), untitled: true, createdAt: Date.now(), ...(currentCharacter() && { characterId }), messages: [{ role: "user", content, createdAt: Date.now(), imageSize: size, base, ...(carried?.usedFiles && { usedFiles: true }) }] };
  moveDraft();
}

/**
 * 頼まれた文章から作る画像の内容。image があれば、その画像を元に直す。
 * キャラクターを選んでいれば、見た目も頼む。すでにその見た目で描いた画像を直すときと、お気に入りなどから入れた指示に見た目が書いてあるときは、くり返さない。
 */
function requestedDrawing(content, image, size) {
  const change = Number($("image-change").value);
  const caller = currentCharacter()?.appearance ? currentCharacter() : null;
  const called = caller && image?.character?.id !== caller.id ? caller : null;
  const asked = called && !content.includes(called.appearance) ? [lookRequest(called, content, { change: Boolean(image) }), content] : [content];
  return {
    size, count: Number($("image-count").value), modelId: currentImageModel().id, negative: negativeOf(currentImageModel().id).trim(), character: called ? drawnCharacter(called, image?.character) : image?.character,
    ...(image ? { content: asked.join("\n"), requests: [...image.requests, ...asked], whole: image.whole, previous: image, base: image.file, change } : { prompt: asked.join("\n"), requests: asked }),
  };
}

async function submitImage(content) {
  if (!currentImageModel()) return openModels("image");
  const drawing = requestedDrawing(content, source, $("image-size").value);
  // 引き継いだ会話での発言も、制限の確認に使う。条件としてまとめるのは、この指示から先だけ
  if (!chat && !source && carried) Object.assign(drawing, { requests: [...carried.requests, ...drawing.requests], whole: carried.requests.length });
  if (chat) chat.messages.push({ role: "user", content, createdAt: Date.now(), imageSize: drawing.size, base: drawing.base ?? null });
  else startImageChat(content, drawing);
  clearInput();
  await answerImageRequest(content, drawing);
}

/** 今の画像に至るまでに頼んだ内容。元にする画像を選んでいれば、その画像のもの。 */
const pastRequests = () => imageRequests(chat.messages, (screen === "image" && source) || undefined);

/** 「画像」で頼まれたことに応じて、画像を作るか、条件をまとめるか、文章で答える。最後の発言は content。 */
async function answerImageRequest(content, drawing) {
  let action = imageIntent(content);
  if (action === "unsure") {
    action = await askIntent(content, drawing);
    if (!action) return;
  }
  if (action === "draw") return draw(drawing);
  chat.messages.at(-1).ask = true;
  if (action === "summarize" && pastRequests().length) return mergePrompt();
  if (!settings.modelFile) {
    chat.messages.pop();
    if (!chat.messages.length) newChat();
    $("input").value = content;
    renderMessages();
    return openModels("chat");
  }
  await respond();
}

/** 言葉だけではわからない依頼を、会話用のモデルに確かめさせる。止めたときと、待つ間に別の会話へ移ったときは null。 */
async function askIntent(content, drawing) {
  const target = chat;
  const id = crypto.randomUUID();
  const message = { ...newImageMessage(drawing), stage: "intent" };
  Object.assign(target, { kind: "image", updatedAt: Date.now() });
  const save = () => api.saveChat(target).catch((error) => setStatus(`保存できませんでした: ${error.message}`));
  save(); // 確かめる間に閉じても、入力は残す
  target.messages.push(message);
  running = { id, chat: target, message, node: null };
  updateSendButton();
  renderMessages();
  const result = await api.readIntent({ id, content }).catch(() => ({ action: "draw" })); // 確かめられなければ、これまでどおり画像を作る
  const stopped = result.stopped || running.stopped || chat !== target;
  running = null;
  setStatus("");
  if (!stopped) {
    target.messages.pop();
    return result.action;
  }
  finish(message);
  message.stopped = true;
  updateSendButton();
  if (chat === target) renderMessages();
  await save();
  await refreshChats();
  return null;
}

/** 最初から今までに頼んだ条件を、1つの指示にまとめて出す。 */
async function mergePrompt() {
  const requests = pastRequests();
  const message = { role: "assistant", content: "", merged: true, asked: requests, ...(settings.modelFile && { model: modelLabel(settings.modelFile) }) };
  // 画像を作るときの制限の確認に、これまでの依頼をすべて使う
  const image = (screen === "image" && source) || previousImage(chat.messages);
  message.requests = [...new Set([...(image?.requests ?? []), ...requests])];
  message.character = source ? image?.character : chat.messages.findLast((m) => m.image?.character)?.image.character;
  Object.assign(message, changedNegative(image ? withImageModel(image, image.modelId) : { negative: negativeOf(currentImageModel()?.id), modelId: currentImageModel()?.id }));
  await fillAnswer(message, {}, async (id) => {
    const { stopped, prompt } = await api.mergeRequests({ id, requests });
    if (stopped) message.stopped = true;
    else message.content = prompt;
  });
}

async function askMerge() {
  if (running) return;
  chat.messages.push({ role: "user", content: "今までの条件を、1つのプロンプトにまとめて", createdAt: Date.now(), imageSize: $("image-size").value, base: source?.file ?? null, ask: true });
  await mergePrompt();
}

/** まとめたプロンプトで、新しい画像を作る。 */
async function drawMerged({ content, requests, character, negative, modelId }) {
  const prompt = content.trim();
  if (running || !prompt) return;
  if (!currentImageModel()) return openModels("image");
  await goToDrawing(chat);
  if (running) return;
  const drawing = { ...requestedDrawing(prompt, null, $("image-size").value), prompt, requests: [...requests, prompt], whole: requests.length, character }; // 見た目は、まとめた内容に入っている
  if (negative !== undefined) drawing.negative = withImageModel({ negative, modelId }, drawing.modelId).negative.trim();
  if (!chat) startImageChat(prompt, drawing);
  await draw(drawing);
}

/** 文章で答えた依頼を、画像の指示として使い直す。 */
async function drawAnswered(index) {
  if (running) return;
  if (!currentImageModel()) return openModels("image");
  const message = chat.messages[index - 1];
  chat.messages.length = index;
  chat.summary = currentSummary(chat);
  delete message.ask;
  await draw(requestedDrawing(message.content, source, message.imageSize ?? "square"));
}

/* ---------- 引き継ぎ ---------- */
/** 今の会話を要約し、直せるように出してから、to（chat か image）で新しく始める。 */
async function carryOver(to) {
  if (running) return void ask("今の生成が終わってから、引き継いでください。");
  if (!settings.modelFile) return openModels("chat");
  const from = chat;
  const fromImage = screen === "image";
  const requests = fromImage ? pastRequests() : from.messages.filter((m) => m.role === "user").map((m) => m.content);
  const image = fromImage && (source ?? previousImage(from.messages));
  const avoided = image ? addedNegative(withImageModel(image, image.modelId)) : [];
  const id = crypto.randomUUID();
  const dialog = $("carry-dialog");
  const area = $("carry-text");
  const show = (status, ready) => {
    $("carry-status").textContent = status;
    $("carry-progress").hidden = !working;
    area.hidden = $("carry-start").hidden = !ready;
  };
  $("carry-title").textContent = to === "image" ? "画像に引き継ぐ" : "新しいチャットに引き継ぐ";
  $("carry-note").textContent = to === "image"
    ? "内容は直せます。次の画面で、形や枚数を選んでから作れます。"
    : "内容は直せます。元の会話はそのまま残ります。添付ファイルと、このチャットだけの作業フォルダは引き継ぎません。";
  $("carry-start").textContent = to === "image" ? "「画像」の入力欄に入れる" : "新しいチャットを始める";
  let working = true;
  show(fromImage || to === "image" ? "条件をまとめています…" : "会話を要約しています…", false);
  dialog.onclose = () => { if (working) api.stop(id); };
  dialog.showModal();
  let result;
  try {
    result = fromImage ? await api.mergeRequests({ id, requests })
      : await api.summarizeChat({ id, messages: from.messages, summary: from.summary, forImage: to === "image" });
  } catch (error) {
    result = { error: error.message };
  }
  working = false;
  prepared = settings.modelFile;
  if (!dialog.open || result.stopped) return;
  const text = fromImage && result.prompt ? carriedImageText(result.prompt, requests, avoided) : to === "image" ? result.prompt : result.text;
  if (!text) return show(result.error ?? "引き継ぐ内容をまとめられませんでした。別のモデルに切り替えると、うまくいくことがあります。", false);
  area.value = text;
  show("", true);
  area.focus();
  $("carry-start").onclick = async () => {
    const edited = area.value.trim();
    if (!edited) return;
    dialog.close();
    if (to === "image") {
      askForImage(edited, from.characterId);
      carried = { requests, usedFiles: result.usedFiles };
    } else await startCarriedChat(from, edited, result.usedFiles ?? from.messages.some((m) => m.usedFiles));
  };
}

const carriedImageText = (prompt, requests, avoided) => `画像の条件をまとめたもの\n${prompt}\n\n${avoided.length ? `画像に入れないもの\n${avoided.join("、")}\n\n` : ""}画像に頼んだ内容（古い順）\n${requests.map((text) => `- ${text}`).join("\n")}`;

/** 要約を引き継いだ、新しいチャットを始める。 */
async function startCarriedChat(from, text, usedFiles) {
  const project = findProject(from.projectId)?.id;
  const next = {
    id: crypto.randomUUID(), kind: "chat", title: toTitle(`続き: ${from.title.replace(/^続き: /, "")}`), createdAt: Date.now(), updatedAt: Date.now(), messages: [],
    ...(project && { projectId: project }), ...(findCharacter(from.characterId) && { characterId: from.characterId }), summary: { text, base: text, upTo: 0, from: from.title, ...(usedFiles && { usedFiles: true }) },
  };
  await api.saveChat(next);
  await refreshChats();
  await openChat(next.id);
}

/** チャットで頼まれた画像を、「画像」の入力欄に移す。話していたキャラクターに見た目があれば、そのまま選んでおく。 */
function askForImage(content, withCharacter = null) {
  setScreen("image");
  newChat(null, undefined, findCharacter(withCharacter)?.appearance ? withCharacter : null);
  $("input").value = content;
  resizeInput();
  if (!currentImageModel()) openModels("image");
}

function stopRunning() {
  if (!running) return;
  running.stopped = true;
  if (reader.owner === running.message) reader.stop();
  if (running.message.voice) api.stopSpeaking().catch(() => {}); // 作りかけの声をやめる
  return api.stop(running.id);
}

/** 覚えたことを、本人に確かめてからすべて忘れる。 */
async function forgetEverything() {
  const character = findCharacter(chat.characterId);
  const message = { role: "assistant", content: "", ...(character && speakerOf(character)) };
  await fillAnswer(message, {}, async () => {
    const count = (await api.listMemories()).length;
    const agreed = count > 0 && await ask(`覚えたこと${count}件を、すべて消しますか？「あなたについて」の内容も消え、元に戻せません。`);
    if (agreed) await api.clearMemories();
    message.tools = [{ name: "memory_clear", params: {}, result: count && !agreed ? { error: "取り消し" } : { deleted: count } }];
    message.content = !count ? "覚えていることは、まだありません。" : agreed ? "覚えたことを、すべて忘れました。" : "取り消したので、覚えたことはそのまま残っています。";
  });
}

/** 最後のユーザーのメッセージに、文章で答える。saidTurn は、声で話したときの1回分。 */
async function respond(saidTurn = null) {
  if (chat.kind !== "image" && forgetsEverything(chat.messages.at(-1).content)) return forgetEverything();
  const asked = chat.kind !== "image" && requestedVoice();
  if (asked) return answerVoice(asked);
  const project = findProject(chat.projectId);
  const character = chat.kind === "image" ? null : findCharacter(chat.characterId); // 「画像」では、見た目だけを使う
  const message = { role: "assistant", content: "", thought: "", model: modelLabel(settings.modelFile), ...(character && speakerOf(character)), ...(project?.files.length && { usedFiles: true }) };
  const { id: chatId } = chat;
  prepared = settings.modelFile;
  if (character?.voice && voiceReady() && (settings.readAloud || talk.active)) reader.begin(message, character.voice);
  if (saidTurn) saidTurn.reply = message;
  if (saidTurn?.held) reader.hold();
  await fillAnswer(message, { turn: saidTurn }, (id, history) => generate(id, history, message, { chatId, projectId: project?.id, characterId: character?.id }));
}

/**
 * 画像を作る。drawing は { prompt, requests, modelId, size, count, seed, english, negative, wording, previous, base, change, character }。
 * negative は「入れたくないもの」、wording は、それを前に英語に直したり言い換えたりしたもの。
 * content があれば、前の画像（previous）の指示に反映してから作る。base は元にする画像、change は変化の大きさ（%）。
 */
async function draw(drawing) {
  prepared = null; // 画像を作る間に、会話用のモデルは降ろされる
  if (!imageModels.some((m) => m.id === drawing.modelId && m.installed)) drawing = withImageModel(drawing, currentImageModel().id);
  const target = chat;
  target.kind = "image";
  await fillAnswer(newImageMessage(drawing), { total: drawing.count, made: 0 }, (id) => makeImages(id, drawing, target));
  if (chat !== target) return;
  // 直している間は、できた画像を続けて直せるようにする。途中で「新しく作る」にしたら、そのままにする
  if (source && source.file === drawing.base && target.messages.at(-1).image) setSource(previousImage(target.messages));
  else renderSource();
}

const KEEP_MS = 3000;
let keepPartial = () => {}; // 書いている途中の返事を保存する。生成中だけ中身がある

/** 書いている途中でアプリが終わっても、そこまでの返事が残るように、ときどき保存する。書き終わったら、完成した返事で上書きする。 */
function startKeeping(target) {
  let length = 0;
  keepPartial = () => {
    const message = running?.message;
    if (!message?.content || message.imageSize || message.merged || message.content.length === length) return;
    length = message.content.length;
    const { stage: _stage, ...partial } = message;
    api.saveChat({ ...target, messages: [...target.messages.slice(0, -1), { ...partial, createdAt: Date.now(), stopped: true, cut: true }] }).catch(() => {}); // 書き終わったときの保存で、失敗を知らせる
  };
  const timer = setInterval(() => keepPartial(), KEEP_MS);
  return () => {
    clearInterval(timer);
    keepPartial = () => {};
  };
}

/** 表示中の会話に message を加え、task で中身を作って保存する。progress は、画像の枚数か、声で話したときの1回分（turn）。 */
async function fillAnswer(message, progress, task) {
  const target = chat;
  const history = structuredClone(target.messages);
  target.messages.push(message);
  target.updatedAt = Date.now();
  const id = crypto.randomUUID();
  running = { id, chat: target, message, node: null, ...progress };
  updateSendButton();
  renderFrom(Math.max(0, history.length - 2)); // 前の返事の「再生成」などを消すため、1つ前から描き直す
  const stopKeeping = startKeeping(target);
  try {
    // 生成中に閉じても入力は残るよう、先に入力までを保存する
    await api.saveChat({ ...target, messages: history });
    await refreshChats();
    await task(id, history);
  } catch (error) {
    running.message.error = error.message; // 何枚か作る途中なら、失敗した1枚
  }
  stopKeeping();
  finish(running.message);
  const last = running.message;
  const stopped = running.stopped || last.stopped;
  running = null;
  if (!stopped) reader.feed(last, spokenText(last), true);
  updateSendButton();
  setStatus("");
  renderTalk();
  if (last.tools?.some(({ name }) => name.startsWith("memory_"))) await refreshMemories();
  if (!stopped && !progress.turn) notifyDone(target, last, Date.now() - target.updatedAt);
  if (chat === target) renderFinished();
  await api.saveChat(target).catch((error) => setStatus(`保存できませんでした: ${error.message}`));
  await refreshChats();
  if (progress.turn && !await progress.turn.settled) return; // 続きを話し始めたので、この返事は使わない
  if (stopped || last.error || running) return;
  if (target.untitled) await autoTitle(target).catch(() => {});
  await suggestMemory(target).catch(() => {}); // 聞けなくても、会話には影響しない
}

const LONG_ANSWER_MS = 10000;
/** 画像か、時間のかかった返答が終わったことを知らせる。会話の中身は、通知には出さない。 */
function notifyDone({ id, title }, { imageSize, error }, ms) {
  if (!imageSize && ms < LONG_ANSWER_MS) return;
  const text = imageSize ? (error ? "画像を作れませんでした" : "画像ができました") : error ? "回答できませんでした" : "回答ができました";
  api.notifyDone({ title: text, body: title, chatId: id }).catch(() => {});
}

/** 生成中だけの記録を除く。返信の時刻は、答え終わった時刻とする。 */
function finish(message) {
  message.createdAt = Date.now();
  for (const key of ["stage", "step", "steps", "remainingMs"]) delete message[key];
  if (!message.thought) delete message.thought;
}

/** place は { chatId, projectId, characterId }。 */
async function generate(id, messages, message, place) {
  const { summary, kind } = running.chat;
  const textOnly = kind === "image";
  if (!textOnly && (await api.getFolders(place)).paths.length) message.usedFiles = true;
  const result = await api.generate({ id, messages, summary, textOnly, ...(textOnly ? {} : { ...place, spoken: talk.active, held: Boolean(running.turn?.held) }) });
  recordResult(message, result);
  if (textOnly || message.stopped || message.error) return;
  reader.feed(message, spokenText(message), true); // 形を直すと、読み上げた位置がずれるため、先に渡し終える
  message.content = tidyReply(copyRequest(messages), message.content);
}

function recordResult(message, result) {
  message.content = stripName(message.content, message.speaker);
  message.tokensPerSecond = result.tokensPerSecond;
  if (result.stats) {
    message.stats = result.stats;
    slowed = lacksVram(result.stats);
  }
  if (result.stopReason === "abort") message.stopped = true;
  else if (!stripRecord(message.content)) {
    message.error = message.tools?.length
      ? "操作の後の説明がありませんでした。実際に行った操作は上の一覧で確認してください。"
      : "回答が空でした。「再生成」を試すか、大きめのモデルに切り替えてください。";
  }
}

const newImageMessage = ({ size, modelId }, batch) => ({ role: "assistant", content: "", imageSize: size, model: findImageModel(modelId).name, ...(batch && { batch }) });

/** 画像を count 枚、1枚ずつ別の返事として作る。 */
async function makeImages(id, drawing, target) {
  const { count, seed } = drawing;
  const batch = count > 1 ? id : null;
  if (batch) running.message.batch = batch;
  for (let made = 0; ; made++) {
    const { message } = running;
    // 失敗や停止の後に「再生成」したら、残りの枚数を作る。英語の指示は、モデルを変えていることがあるので作り直す
    message.redo = { ...drawing, english: undefined, wording: undefined, count: count - made, ...(seed !== undefined && { seed: seed + made }) };
    if (drawing.content) {
      message.stage = "plan";
      queueRender();
      const { stopped, prompt } = await api.planImage({ id, previous: drawing.previous.prompt, content: drawing.content });
      if (stopped || running.stopped) return void (message.stopped = true);
      drawing = { ...drawing, content: undefined, prompt };
      message.redo = { ...message.redo, content: undefined, prompt };
      delete message.stage;
    }
    await makeImage(id, { ...drawing, seed: message.redo.seed }, message);
    if (!message.image) return;
    delete message.redo;
    if (made + 1 >= count) return;
    Object.assign(drawing, { english: message.image.english, wording: message.image.wording }); // 2枚目からは、同じ英語の指示を使う
    finish(message);
    await api.saveChat(target);
    if (running.stopped) return;
    running.message = newImageMessage(drawing, batch);
    running.made = made + 1;
    target.messages.push(running.message);
    if (chat === target) renderMessages();
  }
}

async function makeImage(id, { prompt, requests, whole, english, negative, wording, previous, base, change, modelId, size, seed, character }, message) {
  const { stopped, ...image } = await api.makeImage({
    id, modelId, prompt, size, requests, seed, english, negative, wording, about: character?.about,
    ...(base && change < NEW_IMAGE && { base: { file: base, change } }),
    // 英語の指示も変わるところだけを直して、絵が変わりすぎないようにする
    ...(previous?.modelId === modelId && previous.english && { previous: { prompt: previous.prompt, english: previous.english } }),
  });
  if (stopped) message.stopped = true;
  else message.image = { ...image, ...(whole && { whole }), ...(base && { base, change }), ...(character && { character }) };
}

/** 最後の返事を作り直す。できあがった画像は残し、次の画像を下に並べる。 */
async function regenerate(index) {
  if (running) return;
  if (chat.messages[index].merged) {
    chat.messages.length = index;
    chat.summary = currentSummary(chat);
    return mergePrompt();
  }
  if (screen === "image") return regenerateImage(index);
  if (!settings.modelFile) return openModels("chat");
  chat.messages.length = index;
  chat.summary = currentSummary(chat);
  await respond();
}

async function regenerateImage(index) {
  const { image, redo, imageSize, stopped } = chat.messages[index];
  const asked = chat.messages[index - 1];
  if (!imageSize) {
    if (!settings.modelFile) return openModels("chat");
    chat.messages.length = index;
    chat.summary = currentSummary(chat);
    return respond();
  }
  const model = currentImageModel();
  if (!model) return openModels("image");
  if (image?.prompt) {
    const { prompt, requests, whole, base, change = settings.imageChange, character } = image;
    const { english, negative, wording } = withImageModel(image, model.id);
    return draw({ prompt, whole, character, requests: requests ?? [prompt], size: imageSize, count: 1, modelId: model.id, english, negative, wording, ...(base && { base, change }) });
  }
  // 以前の版の記録には modelId がなく、作り直す内容の形も違うため、頼んだ文章から作る
  const drawing = redo?.modelId ? withImageModel(redo, model.id) : requestedDrawing(chat.messages.findLast((m) => m.role === "user").content, null, imageSize);
  if (!image) chat.messages.length = index;
  if (stopped && !redo) return answerImageRequest(asked.content, requestedDrawing(asked.content, source, imageSize)); // 何を頼まれたか確かめる途中で止めた
  await draw(drawing);
}

function editMessage(index) {
  if (running) return;
  const message = chat.messages[index];
  const node = messageNodes[index];
  const area = el("textarea", { value: message.content, rows: Math.min(10, message.content.split("\n").length + 1) });
  area.style.width = "100%";
  const cancel = () => {
    const before = messageNode(message, index);
    messageNodes[index] = before;
    node.replaceWith(before);
    focusInput();
  };
  area.onkeydown = (event) => {
    if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault(); // 生成を止める操作としては使わない
    cancel();
  };
  node.replaceChildren(area, el("div", { className: "actions" },
    el("button", { textContent: "キャンセル", title: "Esc", onclick: cancel }),
    el("button", { textContent: "送信し直す", onclick: async () => {
      const content = area.value.trim();
      if (!content || running) return;
      const drawing = screen === "image";
      if (!(drawing ? currentImageModel() : settings.modelFile)) return openModels();
      // 以前の版の記録には base がないため、直前の画像を元にする
      const before = previousImage(chat.messages.slice(0, index));
      const image = !drawing || message.base === null ? null : message.base ? (await findSource(chat, message.base))?.image ?? before : before;
      if (running) return; // 元の画像を探す間に、もう一度押された
      message.content = content;
      message.createdAt = Date.now();
      chat.messages.length = index + 1;
      chat.summary = currentSummary(chat);
      if (!drawing) return asksToMerge() ? mergePrompt() : respond();
      delete message.ask;
      setSource(image);
      await answerImageRequest(content, requestedDrawing(content, image, message.imageSize ?? "square"));
    } })));
  area.focus();
}

let prepared = null; // 先に読み込みを頼んだモデル
/** 入力が始まったら、送信を待たずにモデルを読み込む。 */
function prepareModel() {
  if (running || screen === "image" || !settings.modelFile || prepared === settings.modelFile) return;
  prepared = settings.modelFile;
  api.prepare().catch(() => { prepared = null; });
}

let renderQueued = false;
let renderMs = 0; // 前に描くのにかかった時間。長い返事で重くなったら、間を空ける
function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => {
    renderQueued = false;
    if (running?.chat === trial) return renderTrial();
    if (!running || running.chat !== chat || !running.node) return;
    const startedAt = performance.now();
    const box = $("messages");
    const atBottom = isAtBottom();
    updateAssistant(running.node, running.message, chat.messages.length - 1);
    if (atBottom) box.scrollTop = box.scrollHeight;
    updateToBottom();
    renderMs = performance.now() - startedAt;
  }, Math.min(500, Math.max(60, renderMs * 3)));
}

api.onEngineEvent((event) => {
  if (event.type === "download") {
    downloading.set(event.id, event);
    updateProgress(event);
  } else if (event.type === "reading") {
    setStatus("ファイルを読み取っています…");
  } else if (event.type === "update") {
    $("update-progress").value = event.progress;
  } else if (event.type.startsWith("browser-")) {
    onBrowserEvent(event);
  } else if (event.type === "backup") {
    $("backup-progress").value = event.progress;
  } else if (event.type === "separate") {
    if (removing) {
      removing.progress = event.progress;
      renderMusic();
    }
  } else if (event.type === "voice-chunk") {
    reader.receive(event);
  } else if (event.type === "voice-heard") {
    talk.receive(event);
  } else if (event.type === "voice-speed") {
    reader.speed = event.speed;
  } else if (event.type === "voice-slow") {
    setStatus("GPUで読み上げられなかったため、CPUに切り替えました。声が出るまで少し時間がかかります");
  } else if (event.type === "open-chat") {
    openFromNotice(event.chatId);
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
  } else if (event.type === "image-translate" || event.type === "image-avoid" || event.type === "image-load") {
    running.message.stage = event.type.slice("image-".length);
    queueRender();
  } else if (event.type === "image-step") {
    updateStep(running, event);
    queueRender();
  } else if (event.type === "status") {
    setStatus(event.status === "summarizing" ? "長くなった会話を要約しています…" : "回答を生成中");
  } else if (event.type === "summary") {
    running.chat.summary = { ...running.chat.summary, text: event.text, upTo: event.upTo };
  } else if (event.type === "stage" || event.type === "tool-start") {
    running.message.stage = describeStage(event);
    queueRender();
  } else if (event.type === "retry") {
    reader.restart(running.message);
    running.message.content = ""; // 「調べます」だけの返事を、検索した答えに置き換える
    queueRender();
  } else if (event.type === "tool") {
    delete running.message.stage;
    if (event.remembered) (running.message.remembered ??= []).push(event.remembered);
    (running.message.tools ??= []).push({ name: event.name, params: event.params, result: event.result });
    if (running.message.content.trim()) running.message.content = `${running.message.content.trimEnd()}\n\n`;
    queueRender();
  } else if (event.type === "chunk") {
    running.message[event.kind === "thought" ? "thought" : "content"] += event.text;
    if (event.kind !== "thought" && running.turn) running.turn.writtenAt ??= performance.now();
    if (event.kind !== "thought") reader.feed(running.message, spokenText(running.message));
    queueRender();
  }
});

/** 1回あたりにかかった時間から、この画像の残り時間を見積もる。 */
function updateStep(run, { step, steps }) {
  const { message } = run;
  if (message.step === step && message.steps === steps) return;
  if (run.timed !== message || step < message.step) Object.assign(run, { timed: message, firstStep: step, firstAt: Date.now() });
  Object.assign(message, { step, steps, remainingMs: step > run.firstStep ? ((Date.now() - run.firstAt) / (step - run.firstStep)) * (steps - step) : null });
}

/* ---------- ファイル操作 ---------- */
/** 検索中や読み取り中であることを、返事が出るまで示す。 */
const describeStage = ({ stage, name, params }) => (name?.startsWith("browser_") ? { browser_open: "ページを開いています…", browser_handoff: "あなたの操作を待っています…" }[name] ?? "ブラウザを操作しています…" : { web_search: `「${params?.query}」をWebで検索しています…`, web_read: "見つかったページを読んでいます…" }[name]
  ?? (stage === "search-plan" ? "検索する言葉を決めています…" : undefined));

function describeTool({ name, params: given, result }) {
  const params = given ?? {}; // モデルが、内容なしで呼び出すことがある
  const target = params.path || "作業フォルダ";
  const label = {
    list_files: `一覧を確認: ${target}`, search_files: `検索: ${params.query}`, read_file: `読み取り: ${target}`,
    create_file: `作成: ${target}`, create_folder: `フォルダを作成: ${target}`, edit_file: `編集: ${target}`,
    move_file: `移動: ${params.from} → ${params.to}`, delete_file: `ごみ箱へ移動: ${target}`,
    project_search: `参考ファイルを検索: ${params.query}`, project_read: `参考ファイルを読む: ${params.name}`,
    memory_save: `覚えた: ${result?.saved ?? params.text}`, memory_delete: `忘れた: ${result?.deleted ?? params.number}`, memory_clear: `覚えたことをすべて忘れる${result?.deleted ? `: ${result.deleted}件` : ""}`,
    browser_open: `ページを開く: ${params.url}`, browser_read: `ページを読む: ${result?.title ?? ""}${params.part > 1 ? `（${params.part}番目の部分）` : ""}`,
    browser_click: `押す: ${result?.target ?? `[${params.number}]`}`, browser_type: `入力: ${result?.target ? `${result.target}に` : ""}「${params.text}」${params.enter ? "（Enterで送信）" : ""}`,
    browser_back: "前のページに戻る", browser_tab: `タブを切り替え: ${params.number}`, browser_handoff: `操作を代わってもらう: ${params.reason}`,
    web_search: `Web検索: ${params.query}`, web_read: `ページを読む: ${params.url}`,
  }[name] ?? name;
  return result?.error ? `${label}（未実行: ${result.error}）` : label;
}

/** 答えに使ったページ。本文を読んだものを先に出す。 */
function webSources({ tools = [] }) {
  const hits = tools.filter((t) => t.name === "web_search").flatMap((t) => t.result?.results ?? []);
  const titles = new Map(hits.map((h) => [h.url, h.title]));
  const read = tools.filter((t) => t.name === "web_read" && t.result?.url).map((t) => t.result.url);
  return [...new Set([...read, ...titles.keys()])].filter((url) => /^https?:\/\//.test(url)).slice(0, 5)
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
function answerConfirm(allow) {
  if (confirmId) api.answerConfirm({ requestId: confirmId, allow });
  confirmId = null;
  if ($("confirm-dialog").open) $("confirm-dialog").close();
}

/** ブラウザの操作の確認。ページを見ながら決められるよう、チャットの側に出す。 */
function browserConfirm({ action, site, url, label, button, fields = [], text, enter, name, size }, row) {
  const mine = "PC内のファイルを扱う会話なので、外に出したくない内容が含まれていないか確認してください。";
  return {
    "browser-site": ["このサイトをAIに使わせますか？", ...row("サイト", site), ...row("開くページ", url), el("p", { textContent: "許可すると、このチャットでは、AIがこのサイトを読んで操作できます。ログイン中なら、本人の画面が見えます。" })],
    "browser-url": ["このURLを開きますか？", ...row("URL", url), el("p", { textContent: "AIが作ったURLです。会話の内容など、サイトに送りたくないものが含まれていないか確認してください。" })],
    "browser-type": ["この文字をサイトに入力しますか？", ...row("サイト", site), ...row("入力欄", label), ...row("入力する文字", text), el("p", { textContent: mine })],
    "browser-send": [enter ? "Enterを押して送信しますか？" : "このボタンを押しますか？", ...row("サイト", site), ...row(enter ? "入力欄" : "押す場所", label), ...(enter && button ? row("送信のボタン", button) : []),
      ...fields.flatMap((field) => row(`入力されている内容: ${field.label || "名前なし"}`, field.value)), el("p", { textContent: "送信、投稿、登録などが行われることがあります。" })],
    "browser-download": ["ファイルをダウンロードしますか？", ...row("ファイル", `${name}${size ? `（${(size / 1e6).toFixed(1)}MB）` : ""}`), ...row("サイト", site), ...row("URL", url),
      el("p", { textContent: `「ダウンロード」フォルダに保存します。${/\.(?:exe|msi|bat|cmd|ps1|vbs|js|scr|lnk|jar|com|reg|hta|iso|img)$/i.test(name) ? "プログラムとして動く種類のファイルです。信用できる配布元か確認してください。" : ""}` })],
  }[action];
}

function showConfirm({ requestId, request }) {
  const { action, path, to, content, before, after, isFolder, count, query, folder } = request;
  confirmId = requestId;
  $("confirm-title").textContent = {
    create: "ファイルを作成しますか？", folder: "フォルダを作成しますか？", edit: "ファイルを書き換えますか？",
    move: "移動または名前を変更しますか？", web: "この言葉でWeb検索しますか？", delete: isFolder ? "フォルダをごみ箱に移しますか？" : "ファイルをごみ箱に移しますか？",
  }[action];
  const row = (label, value, className = "") => [el("p", { className: "label", textContent: label }), el("pre", { className, textContent: value || "（空）" })];
  const browsing = browserConfirm(request, row);
  $("confirm-dialog").classList.toggle("beside", Boolean(browsing) && isBrowserShown());
  if (browsing) {
    $("confirm-title").textContent = browsing[0];
    $("confirm-body").replaceChildren(...browsing.slice(1));
  } else $("confirm-body").replaceChildren(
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
  const open = paths.length || projectPaths.length ? () => { $("folder-error").textContent = ""; $("folder-dialog").showModal(); } : add;
  const fromMenu = () => {
    $("plus-menu").hidePopover();
    open();
  };
  $("folder").replaceChildren(el("button", { title: paths.join("\n"), onclick: fromMenu }, icon("folder"), el("span", {}, label, el("small", { textContent: "このチャットで、AIが読み書きできる場所を選びます" }))));
  activeFolder = paths.length ? { label, title: paths.join("\n"), open } : null;
  renderActiveTools();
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

/* ---------- 入力欄の「＋」と、使っている機能 ---------- */
function icon(name) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  node.setAttribute("class", "icon");
  node.setAttribute("aria-hidden", "true");
  node.append(document.createElementNS("http://www.w3.org/2000/svg", "use"));
  node.firstChild.setAttribute("href", `#i-${name}`);
  return node;
}

/** オンにした機能だけを、入力欄の上に並べる。 */
function renderActiveTools() {
  const tools = [["thinking", "think", "じっくり考える"], ["web", "web", "Web検索"], ["browser", "browser", "ブラウザ操作"]].filter(([id]) => $(id).checked);
  $("active-tools").replaceChildren(
    ...(activeFolder ? [el("button", { className: "chip", title: activeFolder.title, onclick: activeFolder.open }, icon("folder"), el("span", { textContent: activeFolder.label }))] : []),
    ...tools.map(([id, image, name]) => el("span", { className: "chip" }, icon(image), el("span", { textContent: name }),
      el("button", { textContent: "✕", title: "オフにする", ariaLabel: `${name}をオフにする`, onclick: () => $(id).click() }))));
}

function bindPlusMenu() {
  const menu = $("plus-menu");
  const button = $("plus");
  button.popoverTargetElement = menu; // 開いているときに押すと閉じる
  menu.addEventListener("toggle", ({ newState }) => { button.ariaExpanded = String(newState === "open"); });
  menu.addEventListener("beforetoggle", ({ newState }) => {
    if (newState !== "open") return;
    const { left, top } = button.getBoundingClientRect();
    menu.style.left = `${left}px`;
    menu.style.bottom = `${innerHeight - top + 10}px`;
    menu.style.maxHeight = `${top - 20}px`;
  });
}

/* ---------- ブラウザ操作 ---------- */
/** 表示中のチャットで、ブラウザ操作を使うかを確かめて画面に出す。 */
async function renderBrowser() {
  const { chatId } = folderTarget();
  const { on, state } = await api.getBrowser(chatId);
  if (folderTarget().chatId !== chatId) return; // 待つ間に別のチャットへ移った
  browserOn = on;
  $("browser").checked = on;
  renderActiveTools();
  onBrowserEvent({ type: "browser-state", state });
  arrangeBrowser();
}

function arrangeBrowser() {
  const hidden = hiddenBrowsers.has(folderTarget().chatId);
  showBrowser(browserOn && !hidden && screen === "chat");
  $("browser-show").hidden = !browserOn || !hidden;
  renderAdvice();
}

function hideBrowser(hidden) {
  const { chatId } = folderTarget();
  if (hidden) hiddenBrowsers.add(chatId);
  else hiddenBrowsers.delete(chatId);
  arrangeBrowser();
}

async function toggleBrowser(event) {
  const box = event.target;
  const { chatId } = folderTarget();
  if (box.checked && !settings.browserExplained) {
    const agreed = await ask("ブラウザ操作を使うと、AIがアプリの中のブラウザでサイトを開き、読んだり操作したりします。\n\n・初めてのサイトを開くとき、送信や投稿、ダウンロードの前には、毎回確認が出ます\n・パスワードやカード情報の入力と、購入の確定は、ご自身で行います\n・いつでも中止したり、自分で操作を代わったりできます\n・AIは間違えることがあるので、確認の内容をよく見てください\n\n普段お使いのChromeなどとは別のブラウザで、ログイン情報も共有しません。");
    if (!agreed) {
      box.checked = false;
      return;
    }
    settings = await api.saveSettings({ browserExplained: true });
  }
  await api.setBrowser({ chatId, on: box.checked });
  hiddenBrowsers.delete(chatId);
  await renderBrowser();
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

const reading = []; // 読み取り中のファイルを添付する会話。[{ key }] key は、下書きの印

/** read で読んだファイルを、頼んだときの会話に添付する。待つ間に別の会話へ移っても、そちらには付けない。 */
async function attach(read) {
  const entry = { key: draftKey };
  reading.push(entry);
  const files = await read().catch((error) => [{ name: "ファイル", error: error.message }]);
  reading.splice(reading.indexOf(entry), 1);
  const added = files.filter((f) => !f.error);
  setStatus(files.filter((f) => f.error).map((f) => `${f.name}: ${f.error}`).join(" / "));
  if (entry.key === draftKey) {
    attachments.push(...added);
    renderAttachments();
  } else if (added.length) {
    const { text = "", attachments: before = [] } = drafts.get(entry.key) ?? {};
    drafts.set(entry.key, { text, attachments: [...before, ...added] });
  }
}

async function readDropped(file) {
  if (file.size > 30 * 1024 * 1024) return { name: file.name, error: "30MBを超えるファイルは読めません" };
  try {
    return await api.decodeAttachment({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  } catch {
    return { name: file.name, error: "読み込めませんでした。フォルダは、「＋」の「フォルダを使う」から選んでください" };
  }
}

/* ---------- モデル ---------- */
/** 画面に出すモデル名。同じモデルの別の量子化が並ぶときは、区別できるようファイル名を使う。 */
function modelLabel(file) {
  const name = shortModelName(file);
  return models.filter((m) => shortModelName(m.file) === name).length > 1 ? file.replace(/\.gguf$/i, "") : name;
}
const formatGB = (bytes) => `${(bytes / GB).toFixed(1)}GB`;
const formatSize = (bytes) => (bytes >= GB / 10 ? formatGB(bytes) : bytes >= 1e5 ? `${(bytes / 1e6).toFixed(1)}MB` : `${Math.ceil(bytes / 1e3)}KB`);

/* ---------- 声のモデル ---------- */
const voiceModelReady = (id) => Boolean(voiceModels.find((m) => m.id === id)?.installed);
const voiceReady = () => voiceModelReady("voice");

function renderVoiceModels() {
  $("voice-models").replaceChildren(...voiceModels.map((model) => modelFilesNode(model, {
    cancel: () => api.cancelVoiceDownload(),
    download: () => changeVoiceModel(model.id, () => api.downloadVoiceModel(model.id), { downloads: true }),
    remove: async () => {
      if (await ask(`「${model.name}」のモデルを削除しますか？ キャラクターに登録した声は残ります。`)) await changeVoiceModel(model.id, () => api.deleteVoiceModel(model.id));
    },
  })));
  for (const event of downloading.values()) updateProgress(event);
  renderCharacterVoice();
  renderAllVoiceCards();
}

async function changeVoiceModel(id, change, { downloads = false } = {}) {
  reader.stop();
  talk.end();
  if (downloads) {
    downloading.set(id, { id });
    renderVoiceModels();
  }
  const failure = await change().then(() => "", (error) => error.message);
  downloading.delete(id);
  voiceModels = await api.listVoiceModels();
  if (failure) voiceModels.find((m) => m.id === id).error = failure;
  renderVoiceModels();
}

function renderModelSelect() {
  const select = $("model-select");
  select.replaceChildren(...(models.length
    ? models.map((m) => el("option", { value: m.file, textContent: modelLabel(m.file), title: m.file }))
    : [el("option", { value: "", textContent: "モデルがありません" })]));
  select.value = settings.modelFile ?? "";
  select.disabled = !models.length;
  renderAdvice();
}

/** 注意書きのあるモデルは、初めて使う前に確かめてもらう。使わないなら false。 */
async function acceptWarning(model) {
  if (!model?.warning || settings.acceptedModels.includes(model.id)) return true;
  if (!await ask(`${model.name}\n\n${model.warning}`)) return false;
  settings = await api.saveSettings({ acceptedModels: [...settings.acceptedModels, model.id] });
  return true;
}

async function selectModel(modelFile) {
  if (!await acceptWarning(findInCatalog(modelFile))) return renderModelSelect();
  settings = await api.saveSettings({ modelFile });
  renderModelSelect();
  if ($("models-dialog").open) renderCatalog();
}

async function refreshModels(selectFile) {
  models = await api.listModels();
  const exists = (file) => models.some((m) => m.file === file);
  const wanted = exists(selectFile) ? selectFile : exists(settings.modelFile) ? settings.modelFile : models[0]?.file ?? null;
  if (wanted !== settings.modelFile) settings = await api.saveSettings({ modelFile: wanted });
  renderModelSelect();
  renderInstalled();
  if ($("models-dialog").open) renderCatalog();
  if (!chat && !(models.length && $("project-instructions"))) renderMessages(); // 指示を書いている途中なら、描き直さない
}

function renderCatalog() {
  const isRecommended = (m) => m.id === hardware?.recommended;
  const sorted = [...catalog].sort((a, b) => isRecommended(b) - isRecommended(a)); // おすすめを先頭に出す
  $("catalog").replaceChildren(...sorted.map((m) => {
    const active = downloading.has(m.id);
    const files = models.filter(({ file }) => findInCatalog(file)?.id === m.id).map(({ file }) => file);
    const using = files.includes(settings.modelFile);
    const info = el("div", { className: "info" }, el("b", { textContent: m.name }),
      files.length ? el("span", { className: "badge quiet", textContent: "ダウンロード済み" }) : null,
      hardware?.recommended === m.id ? el("span", { className: "badge", textContent: "このPCにおすすめ" }) : null,
      el("small", {}, `${m.tier}・約${m.sizeGB}GB・`, m.licenseUrl ? el("a", { href: m.licenseUrl, target: "_blank", textContent: m.license }) : m.license), el("small", { textContent: m.description }));
    if (active) info.append(el("progress", { id: `progress-${m.id}`, max: 1 }), el("small", { id: `progress-text-${m.id}`, textContent: "準備中…" }));
    if (m.error) info.append(el("small", { className: "error", textContent: m.error }));
    return el("div", { className: "model" }, info, active
      ? el("button", { textContent: "中断", onclick: () => api.cancelDownload(m.id) })
      : files.length ? el("button", { textContent: using ? "使用中" : "使う", disabled: using, onclick: () => selectModel(files[0]) })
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
  for (const id of ["image-model-select", "redraw-model"]) $(id).replaceChildren(...installed.map((m) => el("option", { value: m.id, textContent: m.name })));
  $("image-model-select").value = currentImageModel()?.id ?? "";
  $("image-model-select").parentElement.hidden = !installed.length;
  $("get-image-model").hidden = installed.length > 0;
  renderNegative();
  if (!chat && screen === "image") renderMessages();
}

const imageModelNode = (model) => modelFilesNode(model, { cancel: () => api.cancelImageDownload(), download: () => downloadImageModel(model), remove: () => removeImageModel(model) });

/** いくつかのファイルでできたモデルの、一覧の1行。 */
function modelFilesNode(model, { cancel, download, remove }) {
  const { id, name, description, license, licenseUrl, size, remaining, installed, error } = model;
  const active = downloading.has(id);
  const partial = !installed && remaining < size;
  const info = el("div", { className: "info" }, el("b", { textContent: name }),
    el("small", {}, `約${formatGB(size)}${partial ? `（あと約${formatGB(remaining)}）` : ""}・`, el("a", { href: licenseUrl, target: "_blank", textContent: license })),
    el("small", { textContent: description }));
  if (active) info.append(el("progress", { id: `progress-${id}`, max: 1 }), el("small", { id: `progress-text-${id}`, textContent: "準備中…" }));
  if (error) info.append(el("small", { className: "error", textContent: error }));
  const node = el("div", { className: "model" }, info, active
    ? el("button", { textContent: "中断", onclick: cancel })
    : installed ? el("button", { className: "danger", textContent: "削除", onclick: remove })
      : el("button", { className: "primary", textContent: "ダウンロード", onclick: download }));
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
  renderNegative();
}

function updateProgress({ id, totalSize, downloadedSize }) {
  if (id === "separate") renderMusic();
  const bar = $(`progress-${id}`);
  if (!bar || !totalSize) return;
  bar.value = downloadedSize / totalSize;
  $(`progress-text-${id}`).textContent = `${formatGB(downloadedSize)} / ${formatGB(totalSize)}`;
}

async function startDownload(item) {
  if (!await acceptWarning(item)) return;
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
    $($("storage-dialog").open ? "storage-status" : "hardware").textContent = `削除できませんでした: ${error.message}`;
  }
}

function showModelTab(name) {
  for (const tab of ["chat", "image", "voice"]) {
    $(`tab-${tab}`).ariaSelected = String(tab === name);
    $(`panel-${tab}`).hidden = tab !== name;
  }
}

/** モデルの画面を開く。画像を作るときは画像のタブ、それ以外はチャットのタブを出す。 */
async function openModels(tab = screen) {
  showModelTab(tab);
  renderCatalog();
  renderImageModels();
  renderVoiceModels();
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
      partlyOnCpu(loaded) && `VRAMが足りず、モデル${loaded.gpuLayers ? "の一部" : ""}がCPUで動いているため遅くなっています。「${catalog.find((m) => m.id === hardware.recommended)?.name}」など、小さめのモデルを使うか、GPUを使うほかのアプリを閉じてから開き直してください。`,
    ].filter(Boolean).join("\n");
    renderCatalog();
  } catch (error) {
    $("hardware").textContent = `PCの性能を確認できませんでした: ${error.message}`;
  }
}

/* ---------- 設定 ---------- */
const SETTINGS_TABS = ["basic", "ai", "voice", "web", "data", "update"];

function showSettingsTab(name) {
  for (const tab of SETTINGS_TABS) {
    $(`set-tab-${tab}`).ariaSelected = String(tab === name);
    $(`set-panel-${tab}`).hidden = tab !== name;
  }
  // 保存するものがない画面では、変更が残っているときだけ出す
  $("save-settings").hidden = ["data", "update"].includes(name) && settingsInputs() === openedSettings;
  if (name === "update" && update.state === "idle" && !update.latest) checkUpdate();
}

const isUpdateShown = () => $("settings-dialog").open && !$("set-panel-update").hidden;

function applyFontSize() { document.documentElement.dataset.fontSize = settings.fontSize; }

function openSettings(tab = "basic") {
  $("set-system").value = settings.systemPrompt;
  const temperature = temperatureFor(settings);
  const special = findInCatalog(settings.modelFile);
  $("set-temp").value = temperature;
  $("temp-out").textContent = temperature;
  $("temp-note").hidden = special?.temperature === undefined;
  $("temp-note").textContent = `${special?.name}だけで使う値です（おすすめは${special?.temperature}）。ほかのモデルの値は変わりません。`;
  $("set-context").value = Math.max(16384, settings.contextSize);
  $("set-gpu").value = settings.gpu;
  $("set-theme").value = settings.theme;
  $("set-font").value = settings.fontSize;
  $("settings-error").textContent = "";
  $("set-notify").checked = settings.notify;
  $("set-key").value = "";
  $("set-key").placeholder = settings.hasSearchKey ? "登録済み（変更する場合だけ入力）" : "tvly-…";
  $("remove-key").checked = false;
  $("remove-key-row").hidden = !settings.hasSearchKey;
  $("set-volume").value = settings.voiceVolume;
  $("set-speed").value = settings.voiceSpeed;
  $("set-interrupt").checked = settings.interrupt;
  $("set-pause").value = settings.talkPause;
  $("set-talk-start").checked = settings.talkOnStart;
  $("set-voice-device").value = settings.voiceDevice;
  const saved = settings.microphone ? [el("option", { value: settings.microphone, textContent: "選んだマイク" })] : [];
  $("set-microphone").replaceChildren(el("option", { value: "", textContent: "Windowsの設定に従う" }), ...saved);
  $("set-microphone").value = settings.microphone;
  renderVoiceNumbers();
  renderMicrophones();
  openedSettings = settingsInputs();
  showSettingsTab(tab);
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
  const temperature = Number($("set-temp").value);
  const special = findInCatalog(settings.modelFile);
  $("settings-error").textContent = "";
  const saved = await api.saveSettings({
    systemPrompt: $("set-system").value,
    ...(special?.temperature === undefined ? { temperature } : { modelTemperatures: { ...settings.modelTemperatures, [special.id]: temperature } }),
    contextSize: Number($("set-context").value), gpu: $("set-gpu").value, theme: $("set-theme").value, fontSize: $("set-font").value, notify: $("set-notify").checked,
    voiceVolume: Number($("set-volume").value), voiceSpeed: Number($("set-speed").value), interrupt: $("set-interrupt").checked,
    talkPause: $("set-pause").value, talkOnStart: $("set-talk-start").checked, voiceDevice: $("set-voice-device").value, microphone: $("set-microphone").value,
  }).catch((error) => { $("settings-error").textContent = `保存できませんでした: ${error.message}`; });
  if (!saved) return;
  settings = saved;
  applyFontSize();
  reader.volume = settings.voiceVolume;
  try {
    if ($("remove-key").checked) settings = await api.setSearchKey("");
    else if ($("set-key").value.trim()) settings = await api.setSearchKey($("set-key").value);
    $("settings-dialog").close();
  } catch (error) {
    showSettingsTab("web");
    $("settings-error").textContent = error.message;
  }
}

/* ---------- キャラクター ---------- */
const findCharacter = (id) => characters.find((c) => c.id === id);
/** 表示中のチャットで話しているキャラクター。「なし」か、消されていれば undefined。 */
const currentCharacter = () => findCharacter(chat ? chat.characterId : characterId);
/** キャラクターを消しても、誰の返事だったかがわかるように、名前も残す。 */
const speakerOf = ({ id, name }) => ({ speaker: name, ...(id && { characterId: id }) });
const greetingMessages = (character) => (character?.greeting ? [{ role: "assistant", content: character.greeting, greeting: true, createdAt: Date.now(), ...speakerOf(character) }] : []);

function renderCharacter() {
  const character = currentCharacter();
  $("character").title = screen === "image" ? "選んだキャラクターの見た目で描きます" : "このチャットで話すキャラクターを選びます";
  $("character").replaceChildren(...(character ? [avatar(character), el("span", { textContent: character.name })] : ["キャラクター: なし"]));
  renderAdvice();
  renderTalk();
}

/** 口調が安定しているモデル。すすめる順。 */
const STEADY_MODELS = ["gemma4-12b", "qwen35-9b", "nemo-aurora", "gemma4-e4b", "qwen35-4b", "gemma4-e2b"];

/** 今のモデルが苦手なことと、キャラクターにおすすめのモデルを、1つにまとめて知らせる。使っている機能のすべてに向くモデルをすすめる。 */
function renderAdvice() {
  const box = $("advice");
  const character = currentCharacter();
  const model = findInCatalog(settings.modelFile);
  const recommended = models.find((m) => m.file === character?.modelFile && m.file !== settings.modelFile)?.file;
  // [当てはまるか, 続くときの言い方, 終わりの言い方]
  const weak = settings.modelFile ? [
    [settings.webSearch && model?.weakAtSearch, "Web検索が苦手で", "Web検索が苦手な"],
    [browserOn && !model?.browser, "ブラウザ操作に対応せず", "ブラウザ操作に対応していない"],
    [character && model?.weakAtCharacter, "キャラクターの口調が崩れやすく", "キャラクターの口調が崩れやすい"],
  ].filter(([applies]) => applies) : [];
  box.hidden = !weak.length && !recommended;
  if (box.hidden) return;
  if (!weak.length) {
    return box.replaceChildren(el("span", { textContent: `${character.name}のおすすめのモデルは${modelLabel(recommended)}です。` }),
      el("button", { textContent: "切り替える", onclick: () => selectModel(recommended) }));
  }
  const suits = (file) => {
    const other = findInCatalog(file);
    return !(settings.webSearch && other?.weakAtSearch) && !(browserOn && !other?.browser) && !(character && other?.weakAtCharacter);
  };
  const steady = STEADY_MODELS.map((id) => models.find((m) => findInCatalog(m.file)?.id === id)?.file);
  const better = [recommended, ...steady].find((file) => file && suits(file));
  const name = better ? modelLabel(better) : "Gemma 4 12B";
  const reasons = weak.map(([, middle, end], index) => (index < weak.length - 1 ? middle : end)).join("、");
  box.replaceChildren(el("span", { textContent: `${shortModelName(settings.modelFile)}は、${reasons}モデルです。` }),
    el("button", { textContent: better ? `${name}に切り替える` : `${name}を入れる`, onclick: () => (better ? selectModel(better) : openModels("chat")) }));
}

/** 新しいチャットの画面で、話す相手を選ぶ。 */
function characterPicker() {
  const choice = (character) => el("button", {
    ariaPressed: String(currentCharacter() === character), onclick: () => chooseCharacter(character?.id ?? null),
  }, character ? avatar(character) : null, character?.name ?? "なし");
  return el("div", { id: "character-picker", role: "group", ariaLabel: "キャラクターを選ぶ" }, choice(undefined), ...characters.map(choice));
}

function openCharacterMenu() {
  const { left, bottom } = $("character").getBoundingClientRect();
  const current = currentCharacter();
  const mark = (character) => (current === character ? "（今の設定）" : "");
  openMenu([[`なし${mark(undefined)}`, () => chooseCharacter(null)], ...characters.map((c) => (screen === "image" && !c.appearance
    ? [`${c.name}（見た目を登録する…）`, () => editCharacter(c, "appearance"), avatar(c)] : [`${c.name}${mark(c)}`, () => chooseCharacter(c.id), avatar(c)])),
    ["キャラクターを作る・直す…", openCharacters]], left, bottom + 4);
}

/** 表示中のチャットで話すキャラクターを変える。会話の途中なら、次の返答から変わる。 */
async function chooseCharacter(id) {
  if (!chat) {
    characterId = id;
    renderMessages();
    return $("input").focus();
  }
  const target = chat;
  if (id) target.characterId = id;
  else delete target.characterId;
  renderCharacter();
  if (running?.chat === target) return; // 答え終わったときに、一緒に保存する
  await api.saveChat(target);
  await refreshChats();
}

async function refreshCharacters() {
  characters = await api.listCharacters();
  renderCharacterList();
  renderChats();
  renderMessages();
}

/** 押すと大きく出るアイコン。画像を登録していなければ、押せない。 */
function largeAvatar(character) {
  const node = avatar(character);
  if (!character.icon) return node;
  const open = () => {
    $("icon-name").textContent = character.name;
    $("icon-image").src = character.icon;
    $("icon-image").alt = `${character.name}のアイコン`;
    $("icon-dialog").showModal();
  };
  return Object.assign(node, { ariaHidden: null, alt: `${character.name}のアイコン`, title: "クリックで拡大", role: "button", tabIndex: 0, onclick: open, onkeydown: (event) => { if (event.key === "Enter") open(); } });
}

function openCharacters() {
  renderCharacterList();
  $("characters-dialog").showModal();
}

function renderCharacterList() {
  $("character-list").replaceChildren(...(characters.length ? characters.map((character) => {
    const { id, name, personality, speech } = character;
    return el("div", { className: "model" }, largeAvatar(character), el("div", { className: "info" }, el("b", { textContent: name }), el("small", { textContent: speech || personality })),
      el("button", { textContent: "話す", title: "このキャラクターで新しいチャットを始めます", onclick: () => {
        $("characters-dialog").close();
        setScreen("chat");
        newChat(null, undefined, id);
      } }),
      el("button", { textContent: "編集", onclick: () => editCharacter(character) }),
      el("button", { textContent: "複製", onclick: () => copyCharacter(character) }),
      el("button", { textContent: "削除", onclick: () => removeCharacter(character) }));
  }) : [el("p", { textContent: "まだ登録していません。" })]));
}

async function copyCharacter(character) {
  await api.saveCharacter({ ...character, id: crypto.randomUUID(), name: `${character.name.slice(0, CHARACTER_LIMITS.name - 4)}のコピー` });
  await refreshCharacters();
}

async function removeCharacter({ id, name }) {
  if (!await ask(`「${name}」を削除しますか？ 元に戻せません。このキャラクターとの会話は残り、キャラクターは「なし」に戻ります。${memories.some((item) => item.characterId === id) ? "このキャラクターだけで覚えたことも消えます。" : ""}`)) return;
  await api.deleteCharacter(id);
  await refreshMemories();
  await refreshCharacters();
}

/* ---------- キャラクターの編集と、試しの会話 ---------- */
let editing = null;           // 編集中のキャラクター。{ id, icon, voice, saved, voices, samples, choose, opened, beforePaste } voice は選んでいる声、saved は保存してある声、voices は選べる声（新しい順）、samples は声の素材。opened は、開いたときの内容。beforePaste は、まとめて貼り付ける前の内容
let trial = { messages: [] }; // 試しの会話。保存しない

function editedCharacter() {
  const values = Object.fromEntries(Object.keys(CHARACTER_LIMITS).map((key) => [key, $(`character-${key}`).value]));
  return { ...values, icon: editing.icon, modelFile: $("character-model").value || null, samples: editing.samples,
    ...changeVoice({ voice: editing.saved, pastVoices: editing.voices }, editing.voice && { ...editing.voice, manner: $("voice-manner").value }) };
}

function setIcon(icon) {
  editing.icon = icon;
  renderIcon();
}

function renderIcon() {
  $("character-icon").replaceChildren(avatar({ name: $("character-name").value.trim(), icon: editing.icon }));
  $("character-icon-clear").hidden = !editing.icon;
}

/** character を省くと、新しく作る。focus は、初めに入力する項目。 */
function editCharacter(character, focus = "name") {
  editing = { id: character?.id ?? crypto.randomUUID(), icon: character?.icon ?? null, voice: character?.voice ?? null, saved: character?.voice ?? null, voices: [character?.voice, ...character?.pastVoices ?? []].filter(Boolean),
    samples: structuredClone(character?.samples ?? []), choose: focus === "appearance" }; // 「画像」で選ぼうとして開いたら、保存した後に選ぶ
  $("character-title").textContent = character ? "キャラクターの編集" : "新しいキャラクター";
  $("character-error").textContent = "";
  for (const key of Object.keys(CHARACTER_LIMITS)) $(`character-${key}`).value = character?.[key] ?? "";
  const { modelFile } = character ?? {};
  const missing = modelFile && !models.some((m) => m.file === modelFile);
  $("character-model").replaceChildren(el("option", { value: "", textContent: "決めない" }), ...models.map((m) => el("option", { value: m.file, textContent: modelLabel(m.file) })),
    ...(missing ? [el("option", { value: modelFile, textContent: `${shortModelName(modelFile)}（今は入っていません）` })] : []));
  $("character-model").value = modelFile ?? "";
  $("sheet-undo").hidden = true;
  setSheetNote("");
  renderIcon();
  $("voice-caption").value = character?.voice?.caption ?? "";
  $("voice-manner").value = character?.voice?.manner ?? "";
  $("voice-consent").checked = false;
  for (const id of ["voice-describe", "voice-record"]) $(id).open = false;
  setVoiceNote("");
  renderCharacterVoice();
  editing.opened = JSON.stringify(editedCharacter());
  $("trial-input").value = "";
  resetTrial();
  $("character-dialog").showModal();
  $(`character-${focus}`).focus();
}

async function saveCharacter() {
  if (isPending() && !await ask("範囲を選んでいる途中の音を、まだ素材に加えていません。その変更を捨てて保存しますか？")) return;
  try {
    await api.saveCharacter({ ...editedCharacter(), id: editing.id });
  } catch (error) {
    $("character-error").textContent = error.message;
    return;
  }
  $("character-dialog").close();
  await refreshCharacters();
  if (editing.choose && findCharacter(editing.id)?.appearance) await chooseCharacter(editing.id);
}

/** 保存していない変更があれば、確かめてから閉じる。 */
async function cancelCharacter(event) {
  if (JSON.stringify(editedCharacter()) === editing.opened && !isPending()) return;
  event.preventDefault();
  if (await ask("変更を保存せずに閉じますか？")) $("character-dialog").close();
}

/* 設定のまとめてコピーと貼り付け。貼り付けは入力欄を変えるだけで、保存はしない。 */
const labelsOf = (keys) => keys.map((key) => `「${CHARACTER_LABELS[key]}」`).join("");

function setSheetNote(text, failed = false) {
  $("sheet-note").textContent = text;
  $("sheet-note").classList.toggle("error", failed);
}

function setFields(values) {
  for (const [key, value] of Object.entries(values)) $(`character-${key}`).value = value;
  renderIcon();
  if (!trial.messages.length) renderTrial();
}

async function copySheet() {
  const text = formatCharacter(editedCharacter());
  if (!text) return setSheetNote("まだ何も書かれていません。", true);
  await copyText(text, $("sheet-copy"));
  setSheetNote("");
}

/** 見つかった欄だけを入れ替える。どの欄かを決められないときは、何も変えない。 */
async function pasteSheet() {
  const { values, repeated } = parseCharacter(await navigator.clipboard.readText());
  const keys = Object.keys(values);
  if (repeated.length) return setSheetNote(`${labelsOf(repeated)}が2つ以上あるため、入れていません。1人分だけをコピーしてください。`, true);
  if (!keys.length) return setSheetNote(`コピーした文章に、欄の名前が見つかりません。「${CHARACTER_LABELS.speech}」のような名前と、その内容を一緒にコピーしてください。`, true);
  editing.beforePaste = Object.fromEntries(keys.map((key) => [key, $(`character-${key}`).value]));
  setFields(values);
  $("sheet-undo").hidden = false;
  const long = keys.filter((key) => values[key].length > CHARACTER_LIMITS[key]);
  setSheetNote(`${labelsOf(keys)}に入れました。${long.length ? `${labelsOf(long)}は文字数の上限（${long.map((key) => `${CHARACTER_LIMITS[key].toLocaleString()}文字`).join("、")}）を超えているので、保存の前に短くしてください。` : "まだ保存していません。"}`, long.length > 0);
}

function undoPaste() {
  setFields(editing.beforePaste);
  $("sheet-undo").hidden = true;
  setSheetNote("貼り付ける前に戻しました。");
}

function resetTrial() {
  if (running?.chat === trial) stopRunning();
  trial = { messages: [] };
  renderTrial();
}

function renderTrial() {
  const busy = running?.chat === trial;
  const shown = trial.messages.length ? trial.messages : greetingMessages(editedCharacter());
  const box = $("trial-messages");
  box.replaceChildren(...shown.map((message) => {
    const node = el("div", { className: `msg ${message.role}` }, el("div", { className: "body" }));
    const content = stripRecord(stripName(message.content, message.speaker));
    if (message.role === "user") node.firstChild.textContent = message.content;
    else if (content) renderMarkdown(node.firstChild, content, { highlight: false });
    else if (busy && message === running.message) node.firstChild.textContent = message.thought ? "考えています…" : "…";
    if (message.error) node.append(el("p", { className: "error", textContent: message.error }));
    return node;
  }));
  box.scrollTop = box.scrollHeight;
  showStop($("trial-send"), busy);
}

/** 入力中の内容のまま、キャラクターに答えさせる。 */
async function sendTrial() {
  const content = $("trial-input").value.trim();
  const character = editedCharacter();
  const problem = running ? "今の生成が終わってから、試してください" : !settings.modelFile ? "試すには、会話用のモデルが必要です" : !character.name.trim() ? "名前を入力すると、試せます" : "";
  $("character-error").textContent = problem;
  if (problem || !content) return;
  const target = trial;
  const id = crypto.randomUUID();
  if (!target.messages.length) target.messages.push(...greetingMessages(character));
  target.messages.push({ role: "user", content });
  const messages = structuredClone(target.messages);
  const message = { role: "assistant", content: "", thought: "", ...speakerOf(character) };
  target.messages.push(message);
  $("trial-input").value = "";
  running = { id, chat: target, message, node: null };
  if (character.voice && voiceReady() && settings.readAloud && !recording) reader.begin(message, character.voice);
  prepared = null; // おすすめのモデルに切り替わっていることがある
  updateSendButton();
  renderTrial();
  try {
    recordResult(message, await api.generate({ id, messages, trial: character }));
  } catch (error) {
    message.error = error.message;
  }
  running = null;
  if (!message.stopped) reader.feed(message, spokenText(message), true);
  updateSendButton();
  setStatus("");
  renderTrial();
}

function bindCharacterEvents() {
  $("character").onclick = openCharacterMenu;
  $("open-characters").onclick = openCharacters;
  $("new-character").onclick = () => editCharacter();
  for (const [key, limit] of Object.entries(CHARACTER_LIMITS)) $(`character-${key}`).maxLength = limit;
  $("character-name").oninput = renderIcon;
  $("sheet-copy").onclick = copySheet;
  $("sheet-paste").onclick = pasteSheet;
  $("sheet-undo").onclick = undoPaste;
  $("character-greeting").oninput = () => { if (!trial.messages.length) renderTrial(); };
  $("character-icon").onclick = () => $("character-icon-file").click();
  $("character-icon-clear").onclick = () => setIcon(null);
  $("character-icon-file").onchange = async (event) => {
    const [file] = event.target.files;
    event.target.value = ""; // 同じ画像を選び直せるようにする
    $("character-error").textContent = "";
    try {
      if (file) setIcon(await shrinkIcon(file));
    } catch (error) {
      $("character-error").textContent = error.message;
    }
  };
  $("character-form").onsubmit = (event) => {
    event.preventDefault();
    saveCharacter();
  };
  $("character-save").onclick = saveCharacter;
  $("character-cancel").onclick = $("character-close").onclick = () => $("character-dialog").requestClose();
  $("character-dialog").oncancel = cancelCharacter;
  $("character-dialog").onclose = () => {
    if (running?.chat === trial) stopRunning();
    reader.stop();
    recording?.cancel();
    discardCapture();
    if (makingVoice) api.stopSpeaking().catch(() => {}); // 作りかけの声をやめる
    api.removeUnusedVoices().catch(() => {});
  };
  $("trial-send").onclick = () => (running?.chat === trial ? stopRunning() : sendTrial());
  $("trial-reset").onclick = resetTrial;
  $("trial-input").onkeydown = (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    sendTrial();
  };
}

/* ---------- キャラクターの声の登録 ---------- */
let recording = null;    // { source, cancel, finish } 録音している間だけ。source は "microphone" か "playback"
let opening = false;     // 録音の準備をしている間
let capture = null;      // 範囲を選んでいる音。{ name, pcm, seconds, from, to, heights, clean, useClean, sample } clean は、BGMを取り除いた音 { pcm, from, to, heights, file }。sample は、編集中の素材。新しい音なら null で、素材に加えるまではメモリの中だけに置く
let removing = null;     // { startedAt, progress } BGMを取り除いている間だけ
const rangePlayer = new RangePlayer();
const SAMPLE_RATE = 48000;
const { min: MIN_SAMPLE_SECONDS, max: MAX_SAMPLE_SECONDS } = SAMPLE_SECONDS;
let makingVoice = false; // 声を作っている間

function setVoiceNote(text, failed = false) {
  $("voice-note").textContent = text;
  $("voice-note").classList.toggle("error", failed);
}

/** 小さい窓でも、進み具合が見えるようにする。 */
const showVoiceNote = () => $("voice-note").scrollIntoView({ block: "nearest" });

/** 中身を描き直す。同じ順番のボタンや入力欄に、フォーカスを残す。 */
function redraw(container, ...nodes) {
  const controls = () => [...container.querySelectorAll("button, input")];
  const index = controls().indexOf(document.activeElement);
  container.replaceChildren(...nodes);
  if (index >= 0) controls()[index]?.focus({ preventScroll: true });
}

const isVoiceBusy = () => makingVoice || opening || Boolean(recording) || Boolean(removing);

function voiceLabel({ caption, count, seconds }) {
  return caption ? `「${caption}」から作った声` : count ? `素材${count}つ（${seconds}秒）から作った声` : "録音から作った声";
}

/** 今の声と、作った声、前の声を並べる。選ぶと、同じ文で試し聞きする。 */
function renderVoiceChoices() {
  const { voices, voice, saved } = editing;
  $("voice-choices").hidden = !voices.length || (voices.length === 1 && Boolean(voice));
  redraw($("voice-choices"), el("p", { className: "note", textContent: "使う声を選びます。選ぶと、同じ文で聞き比べられます。" }), ...voices.map((item) => {
    const input = el("input", { type: "radio", name: "voice-choice", checked: item.file === voice?.file, disabled: isVoiceBusy(), onchange: () => {
      editing.voice = item;
      setVoiceNote("");
      renderCharacterVoice();
      tryVoice();
    } });
    return el("label", { className: "switch" }, input, el("span", {}, voiceLabel(item), el("small", { textContent: [item.file === saved?.file ? "今の声" : "", formatTime(item.madeAt)].filter(Boolean).join("・") })));
  }));
}

function renderCharacterVoice() {
  const ready = voiceReady();
  $("voice-missing").hidden = ready;
  $("voice-tools").hidden = !ready;
  if (!editing) return;
  const { voice } = editing;
  $("voice-state").textContent = !voice ? "声は未登録です。登録すると、返事を声で読み上げます。" : `登録する声: ${voiceLabel(voice)}`;
  $("voice-try").hidden = $("voice-clear").hidden = $("voice-manner-box").hidden = !voice;
  $("voice-try").textContent = reader.owner === VOICE_TRIAL ? "止める" : "試し聞き";
  $("voice-make").textContent = voice?.caption && voice.caption === $("voice-caption").value.trim() ? "同じ説明で別の声にする" : "この説明で声を作る";
  renderVoiceChoices();
  const busy = isVoiceBusy();
  const consent = $("voice-consent").checked;
  for (const [source, label] of [["microphone", "マイクで録音する"], ["playback", "PCで再生中の音を録音する"]]) {
    const active = recording?.source === source;
    const button = $(`voice-${source}`);
    button.textContent = active ? "録音を終える" : label;
    button.classList.toggle("danger", active);
    button.disabled = !active && (busy || !consent);
  }
  for (const id of ["voice-make", "voice-try", "voice-clear", "character-save"]) $(id).disabled = busy;
  $("voice-file").disabled = busy || !consent;
  $("voice-range").hidden = !capture;
  for (const id of ["range-from", "range-to", "range-play", "range-discard", "music-remove"]) $(id).disabled = busy;
  $("range-make").disabled = busy || !(consent || capture?.sample);
  renderSamples();
  renderRange();
}

/** make で声を作り、編集中のキャラクターに付ける。 */
async function makeVoice(make) {
  const target = editing;
  reader.stop();
  stopSounds();
  makingVoice = true;
  setVoiceNote("声を作っています…（素材が長いと、1〜2分かかることがあります）");
  renderCharacterVoice();
  showVoiceNote();
  try {
    const voice = await make();
    if (editing !== target || !$("character-dialog").open) return;
    editing.voice = { ...voice, madeAt: Date.now() };
    editing.voices = [editing.voice, ...editing.voices];
    setVoiceNote(`声ができました。${editing.voices.length > 1 ? "前の声とも聞き比べて、" : ""}気に入ったら「保存」を押してください。`);
    tryVoice();
  } catch (error) {
    if (editing === target) setVoiceNote(error.message, true);
  } finally {
    makingVoice = false;
    renderCharacterVoice();
  }
}

const VOICE_TRIAL = {}; // 試し聞きの間、reader.owner になる
/** 最初のあいさつがあればそれを、なければ決まった文を読む。 */
function tryVoice() {
  stopSounds();
  readSample(VOICE_TRIAL, editedCharacter());
}

/** owner として、声の見本を読む。 */
function readSample(owner, { greeting, voice }) {
  reader.begin(owner, voice);
  reader.feed(owner, greeting.trim() || "こんにちは。今日はどんなお話をしましょうか？", true);
}

async function startRecording(source) {
  const playback = source === "playback";
  const chunks = [];
  let length = 0;
  let heardAt = 0; // 最後に音が聞こえたとき（秒）
  const target = editing;
  let input;
  const options = {
    rate: SAMPLE_RATE, onLost: () => recording?.cancel(playback ? "PCの音を録音できなくなりました" : "マイクが外れました"),
    onSound: (pcm, level) => {
      if (!recording) return;
      chunks.push(pcm);
      length += pcm.length;
      const seconds = length / 2 / SAMPLE_RATE;
      if (isAudible(new Int16Array(pcm.buffer))) heardAt = seconds;
      $("voice-level").value = level;
      const silent = playback && seconds - heardAt >= 3;
      setVoiceNote(`録音中 ${Math.floor(seconds)}秒（${silent ? "音が聞こえません。動画などを再生してください" : `30秒ほどがおすすめ、${MAX_SAMPLE_SECONDS}秒で自動で止まります`}）`);
      if (seconds >= MAX_SAMPLE_SECONDS) recording.finish();
    },
  };
  opening = true;
  discardCapture();
  renderCharacterVoice();
  try {
    if (playback) {
      // アプリ自身の声が入らないようにする
      talk.end();
      reader.stop();
      await api.allowPlaybackCapture({ consent: $("voice-consent").checked });
    }
    input = await (playback ? openPlayback(options) : openMicrophone({ ...options, deviceId: settings.microphone, clean: false }));
  } catch (error) {
    if (editing === target) setVoiceNote(error.message, true);
    return;
  } finally {
    opening = false;
    renderCharacterVoice();
  }
  if (editing !== target || !$("character-dialog").open) return input.stop();
  const close = () => {
    input.stop();
    recording = null;
    $("voice-level").hidden = $("voice-script").hidden = true;
    renderCharacterVoice();
  };
  recording = {
    source,
    cancel: (reason = "") => {
      close();
      setVoiceNote(reason, true);
    },
    finish: async () => {
      close();
      const pcm = new Uint8Array(await new Blob(chunks).arrayBuffer());
      if (editing !== target || !$("character-dialog").open) return;
      pickRange(new Int16Array(pcm.buffer), `${playback ? "再生中の音" : "マイク"}（${formatTime(Date.now())}）`, playback ? "Windowsの音の出力先と音量" : "マイクの音量");
    },
  };
  $("voice-level").hidden = false;
  $("voice-script").hidden = playback;
  renderCharacterVoice();
  setVoiceNote("録音しています");
  showVoiceNote();
}

/* ---------- 録音や音声ファイルから、声に使う範囲を選ぶ ---------- */
/** name は、素材の名前。toCheck は、音が入っていなかったときに確認してもらうこと。音声ファイルなら空。 */
function pickRange(pcm, name, toCheck = "") {
  const seconds = Math.min(MAX_SAMPLE_SECONDS, pcm.length / SAMPLE_RATE);
  const found = soundRange(pcm, SAMPLE_RATE);
  if (!found) return setVoiceNote(toCheck ? `音が入っていませんでした。${toCheck}を確認して、もう一度録音してください。` : "この音声ファイルには、音が入っていません。", true);
  if (seconds < MIN_SAMPLE_SECONDS) return setVoiceNote(`${MIN_SAMPLE_SECONDS}秒以上の音声を使ってください（30秒ほどがおすすめです）`, true);
  openCapture({ sample: null, name, pcm, seconds, ...found, clean: null, useClean: false });
  setVoiceNote(`${toCheck ? "録音しました" : "読み込みました"}。再生しながら、1人の声だけが入っている範囲を選んでください。`);
}

function openCapture(value) {
  capture = { ...value, heights: waveform(value.pcm, 240) };
  for (const id of ["range-from", "range-to"]) $(id).max = capture.seconds;
  moveRange("to", capture.to);
  $("range-make").scrollIntoView({ block: "nearest" });
}

/** edge（"from" か "to"）を seconds の位置に動かす。 */
function moveRange(edge, seconds) {
  rangePlayer.stop();
  Object.assign(capture, fitRange({ ...capture, [edge]: seconds }, edge, { seconds: capture.seconds, min: MIN_SAMPLE_SECONDS }));
  renderCharacterVoice();
}

/** BGMを取り除いた範囲の中だけを使っているか。 */
const isCleaned = () => Boolean(capture?.clean) && capture.from >= capture.clean.from && capture.to <= capture.clean.to;
/** 再生と声作りに使う音。 */
const usedSound = () => (capture.useClean && isCleaned() ? capture.clean : capture);

function renderMusic() {
  if (!capture) return;
  const download = downloading.get("separate");
  const active = Boolean(removing || download);
  const cleaned = isCleaned();
  $("music-remove").hidden = $("music-hint").hidden = active || cleaned;
  $("music-hint").textContent = !voiceModelReady("separate") ? "BGMが入っている録音向けです。初めて使うときに、専用のモデル（約464MB）をダウンロードします。"
    : capture.clean ? "取り除いた範囲の外が入っています。もう一度取り除くか、範囲を狭めてください。" : "BGMが入っている録音向けです。先に、使う範囲を選んでください。";
  $("music-busy").hidden = !active;
  $("music-compare").hidden = active || !cleaned;
  for (const input of document.getElementsByName("music")) {
    input.checked = (input.value === "after") === capture.useClean;
    input.disabled = makingVoice;
  }
  if (removing) {
    const { startedAt, progress } = removing;
    $("music-progress").value = progress;
    const left = Math.ceil((Date.now() - startedAt) / 1000 * (1 / progress - 1));
    $("music-state").textContent = progress ? `取り除いています（あと約${left}秒）` : "取り除いています…";
  } else if (download) {
    $("music-progress").value = download.totalSize ? download.downloadedSize / download.totalSize : 0;
    $("music-state").textContent = download.totalSize ? `モデルをダウンロード中 ${formatSize(download.downloadedSize)} / ${formatSize(download.totalSize)}` : "モデルをダウンロードする準備をしています…";
  }
}

/** 選んだ範囲からBGMを取り除く。初めてなら、先にモデルをダウンロードする。 */
async function removeMusic() {
  const source = capture;
  setVoiceNote("");
  if (!voiceModelReady("separate")) {
    await changeVoiceModel("separate", () => api.downloadVoiceModel("separate"), { downloads: true });
    if (capture !== source) return;
    if (!voiceModelReady("separate")) return setVoiceNote(voiceModels.find((m) => m.id === "separate").error ?? "", true);
    if (removing || makingVoice) return;
  }
  rangePlayer.stop();
  const { from, to } = source;
  const [first, last] = [from, to].map((seconds) => Math.round(seconds * SAMPLE_RATE));
  const part = source.pcm.slice(first, last);
  const run = removing = { startedAt: Date.now(), progress: 0 };
  renderCharacterVoice();
  try {
    const voice = await api.removeMusic({ pcm: new Uint8Array(part.buffer), rate: SAMPLE_RATE });
    if (capture !== source || !voice) return;
    const cleaned = new Int16Array(voice.slice().buffer);
    if (!soundRange(cleaned, SAMPLE_RATE)) return setVoiceNote("この範囲には、人の声が見つかりませんでした。", true);
    const pcm = source.pcm.slice();
    pcm.set(cleaned, first);
    source.clean = { pcm, from, to, heights: waveform(pcm, 240) };
    source.useClean = true;
    setVoiceNote("BGMを取り除きました。前と後を切り替えて再生し、聞き比べてください。");
  } catch (error) {
    if (capture === source) setVoiceNote(error.message, true);
  } finally {
    if (removing === run) removing = null;
    renderCharacterVoice();
  }
}

/** 取り除く前と後を切り替える。再生中なら、同じ位置から続ける。 */
function compareMusic(useClean) {
  capture.useClean = useClean;
  if (rangePlayer.playing) playFrom(rangePlayer.position);
  else renderRange();
}

function renderRange() {
  if (!capture) return;
  renderMusic();
  const { from, to, seconds } = capture;
  const { heights } = usedSound();
  for (const [id, value] of [["range-from", from], ["range-to", to]]) {
    $(id).value = value;
    $(`${id}-out`).textContent = `${value.toFixed(1)}秒`;
  }
  const { playing } = rangePlayer;
  $("range-play").textContent = playing ? "止める" : "この範囲を再生";
  $("range-set-from").disabled = $("range-set-to").disabled = !playing;
  $("range-make").textContent = capture.sample ? `この${Math.round(to - from)}秒に変える` : `この${Math.round(to - from)}秒を素材に加える`;
  $("range-discard").textContent = capture.sample ? "編集をやめる" : "この音を捨てる";
  const canvas = $("range-wave");
  const scale = devicePixelRatio;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  const { color, accentColor } = getComputedStyle(canvas);
  const bar = width / heights.length;
  heights.forEach((value, i) => {
    const at = (i + 0.5) / heights.length * seconds;
    const used = at >= from && at <= to;
    context.fillStyle = used ? accentColor : color;
    context.globalAlpha = used ? 1 : 0.35;
    const size = Math.max(1, value * height);
    context.fillRect(i * bar, (height - size) / 2, Math.max(1, bar * 0.7), size);
  });
  if (!playing) return;
  context.globalAlpha = 1;
  context.fillStyle = color;
  context.fillRect(rangePlayer.position / seconds * width - 1, 0, 2, height);
}

function playRange() {
  if (rangePlayer.playing) {
    rangePlayer.stop();
    return renderRange();
  }
  playFrom(capture.from);
}

function playFrom(from) {
  stopSounds();
  reader.stop();
  rangePlayer.play(usedSound().pcm, SAMPLE_RATE, { from, to: capture.to, onEnd: renderRange });
  const follow = () => {
    if (!rangePlayer.playing) return;
    renderRange();
    requestAnimationFrame(follow);
  };
  follow();
}

/** 素材の編集をまだ反映していないか。 */
function isPending() {
  if (!capture?.sample) return Boolean(capture);
  const { sample, from, to, useClean, clean } = capture;
  return from !== sample.from || to !== sample.to || (useClean && isCleaned()) !== sample.useClean || Boolean(clean && !clean.file);
}

/** 選んだ範囲を、声の素材に加える。素材の編集中なら、その素材を変える。 */
async function keepSample() {
  const { sample, name, pcm, seconds, from, to, clean } = capture;
  const target = editing;
  const useClean = capture.useClean && isCleaned();
  const save = (sound) => api.saveSample({ pcm: new Uint8Array(sound.buffer, sound.byteOffset, sound.byteLength), rate: SAMPLE_RATE, consent: Boolean(sample) || $("voice-consent").checked });
  stopSounds();
  opening = true;
  renderCharacterVoice();
  try {
    const file = sample?.file ?? await save(pcm);
    const kept = { file, name, seconds, from, to, use: sample?.use ?? true, clean: clean && { file: clean.file ?? await save(clean.pcm), from: clean.from, to: clean.to }, useClean };
    if (editing !== target || !$("character-dialog").open) return;
    editing.samples = sample ? editing.samples.map((item) => (item === sample ? kept : item)) : [...editing.samples, kept];
    discardCapture();
    $("voice-consent").checked = false; // 素材を足すたびに確かめる
    setVoiceNote(sample ? "素材を変えました。声に反映するには、もう一度声を作ってください。" : "素材に加えました。続けて足すことも、このまま声を作ることもできます。");
  } catch (error) {
    if (editing === target) setVoiceNote(error.message, true);
  } finally {
    opening = false;
    renderCharacterVoice();
  }
  $("sample-box").scrollIntoView({ block: "nearest" });
}

/* ---------- 声の素材 ---------- */
const samplePlayer = new RangePlayer();
let playingSample = null;

function stopSounds() {
  rangePlayer.stop();
  samplePlayer.stop();
  playingSample = null;
}

async function loadSound(file) {
  const { pcm } = await api.readSample(file);
  return new Int16Array(pcm.slice().buffer);
}

const usedSamples = () => editing.samples.filter(({ use }) => use);
const totalSeconds = (samples) => samples.reduce((sum, { from, to }) => sum + to - from, 0);

function renderSamples() {
  const busy = isVoiceBusy();
  $("sample-box").hidden = !editing.samples.length;
  redraw($("sample-list"), ...editing.samples.map((sample) => {
    const { name, from, to, use, useClean } = sample;
    const box = el("input", { type: "checkbox", checked: use, disabled: busy, ariaLabel: `${name}を使う`, onchange: () => {
      sample.use = box.checked;
      renderCharacterVoice();
    } });
    const button = (label, action) => el("button", { type: "button", textContent: label, disabled: busy, onclick: action });
    return el("div", { className: "sample" }, el("label", { className: "switch" }, box, el("span", {}, name, el("small", { textContent: `${Math.round(to - from)}秒${useClean ? "・BGMを除去" : ""}` }))),
      el("div", { className: "row" }, button(playingSample === sample ? "止める" : "再生", () => playSample(sample)), button("編集", () => editSample(sample)), button("削除", () => removeSample(sample))));
  }));
  const used = usedSamples();
  const total = totalSeconds(used);
  const over = total > MAX_SAMPLE_SECONDS + 0.05;
  $("sample-total").textContent = !used.length ? "使う素材に印を付けてください。" : over ? `合計${Math.ceil(total)}秒です。${MAX_SAMPLE_SECONDS}秒までなので、使う素材を減らすか、範囲を短くしてください。` : `使う素材: ${used.length}つ、合計${Math.round(total)}秒（${MAX_SAMPLE_SECONDS}秒まで）`;
  $("sample-total").classList.toggle("error", over);
  $("sample-make").disabled = busy || !used.length || over || Boolean(capture);
}

async function playSample(sample) {
  const playing = playingSample === sample;
  stopSounds();
  if (playing) return renderCharacterVoice();
  reader.stop();
  playingSample = sample;
  renderCharacterVoice();
  try {
    const pcm = await loadSound(sample.useClean ? sample.clean.file : sample.file);
    if (playingSample !== sample) return;
    samplePlayer.play(pcm, SAMPLE_RATE, { from: sample.from, to: sample.to, onEnd: () => {
      playingSample = null;
      renderCharacterVoice();
    } });
  } catch (error) {
    playingSample = null;
    renderCharacterVoice();
    setVoiceNote(error.message, true);
  }
}

/** 範囲とBGMの除去を、選び直せるようにする。 */
async function editSample(sample) {
  if (isPending() && !await ask("範囲を選んでいる途中の音があります。その変更を捨てますか？")) return;
  const target = editing;
  discardCapture();
  opening = true;
  renderCharacterVoice();
  try {
    const pcm = await loadSound(sample.file);
    const cleaned = sample.clean && await loadSound(sample.clean.file);
    if (editing !== target || !$("character-dialog").open) return;
    const { name, seconds, from, to, clean, useClean } = sample;
    openCapture({ sample, name, pcm, seconds, from, to, clean: clean && { ...clean, pcm: cleaned, heights: waveform(cleaned, 240) }, useClean });
    setVoiceNote(`「${name}」の範囲を選び直せます。`);
  } catch (error) {
    if (editing === target) setVoiceNote(error.message, true);
  } finally {
    opening = false;
    renderCharacterVoice();
  }
}

async function removeSample(sample) {
  if (!await ask(`素材「${sample.name}」を削除しますか？ 作った声は残ります。`)) return;
  if (capture?.sample === sample) discardCapture();
  if (playingSample === sample) stopSounds();
  editing.samples = editing.samples.filter((item) => item !== sample);
  renderCharacterVoice();
}

function makeFromSamples() {
  const samples = usedSamples();
  return makeVoice(async () => ({ ...await api.makeVoice({ samples }), count: samples.length, seconds: Math.round(totalSeconds(samples)) }));
}

async function openSoundFile(file) {
  const target = editing;
  opening = true;
  discardCapture();
  setVoiceNote("読み込んでいます…");
  renderCharacterVoice();
  try {
    const { pcm } = await decodeSound(file, { rate: SAMPLE_RATE, maxSeconds: MAX_SAMPLE_SECONDS });
    if (editing === target && $("character-dialog").open) pickRange(new Int16Array(pcm.buffer), file.name);
  } catch (error) {
    if (editing === target) setVoiceNote(error.message, true);
  } finally {
    opening = false;
    renderCharacterVoice();
  }
}

function discardCapture() {
  stopSounds();
  capture = null;
  if (removing) api.cancelRemoveMusic().catch(() => {});
}

/* ---------- 読み上げと、声での会話 ---------- */
const spokenText = (message) => stripRecord(stripName(message.content, message.speaker));

const reader = new Reader({
  api,
  onChange: () => {
    for (const button of document.querySelectorAll(".read-aloud")) button.textContent = reader.owner === button.message ? "読み上げを止める" : "読み上げ";
    for (const button of document.querySelectorAll(".voice-trial")) button.textContent = reader.owner === button.voice ? "止める" : "試し聞き";
    renderCharacterVoice();
    renderTalk();
  },
  onError: (text) => {
    setStatus(text);
    if ($("character-dialog").open) setVoiceNote(text, true);
  },
  onSound: recordTalkTimes,
});

/** 返事を読み上げるボタン。 */
function readButton(message) {
  return Object.assign(el("button", { className: "read-aloud", textContent: reader.owner === message ? "読み上げを止める" : "読み上げ" }), {
    message,
    onclick: () => {
      if (reader.owner === message) return reader.stop();
      if (!voiceReady()) return openModels("voice");
      reader.begin(message, findCharacter(message.characterId).voice);
      reader.feed(message, spokenText(message), true);
    },
  });
}

const isDrawing = () => Boolean(running && running.chat.kind === "image"); // 画像を作っている間は、話しかけられても止めない

const talk = new Talk({
  api, settings: () => settings,
  isBusy: () => Boolean((running && !isDrawing()) || reader.owner),
  onDuck: (ducked) => reader.duck(ducked),
  onInterrupt: () => {
    if (reader.owner && !reader.sounding) unheard = reader.owner;
    reader.stop();
    if (!isDrawing()) stopRunning();
  },
  onDraft: (text) => { beginTurn(text); },
  onCommit: ({ endedAt }) => commitTurn(endedAt),
  onDrop: () => dropTurn(),
  onChange: () => renderTalk(),
  onEnd: (reason) => { if (reason) setStatus(reason); },
});

/**
 * 声で話した1回分。話し終わったとわかる前（held）から返事を作り始め、わかったら（settle(true)）声を出す。
 * 続きを話し始めたら（settle(false)）、作りかけの返事は捨てて、続きまで含めて作り直す。
 * waits は、話し終わるまで何も始めないもの。settled は、どちらかに決まると解決する。
 */
let turn = null; // { text, held, waits, settled, settle, chat, user, reply, heardAt }
let unheard = null; // 声が出る前に話しかけられて、やめた返事
let dropped = null; // 捨てる返事の turn

/** 画面で確かめたり、別の処理に回したりするものは、話し終わるまで始めない。 */
const mustWait = (text) => forgetsEverything(text) || Boolean(chat ? requestedVoice({ content: text }) : voiceRequest(text, { open: false, hasVoice: Boolean(currentCharacter()?.voice), aloud: true })) || /プロンプト|画像|条件/.test(text);

function beginTurn(text) {
  let settle;
  const settled = new Promise((resolve) => { settle = resolve; });
  turn = { text, held: true, waits: mustWait(text), settled, settle, heardAt: performance.now() };
  if (!turn.waits) sendTurn(turn).catch((error) => setStatus(error.message));
}

function commitTurn(endedAt) {
  const current = turn;
  if (!current) return;
  Object.assign(current, { held: false, endedAt });
  current.settle(true);
  if (current.waits) return void sendTurn(current).catch((error) => setStatus(error.message));
  if (running && running.message === current.reply) api.releaseRun(running.id).catch(() => {});
  if (reader.owner === current.reply) reader.release();
}

function dropTurn() {
  const current = turn;
  turn = null;
  if (!current) return;
  current.settle(false);
  if (!current.user) return;
  dropped = current;
  if (reader.owner === current.reply) reader.stop();
  if (running && running.message === current.reply) stopRunning();
}

/** 話した文章を送る。前の返事の声が出る前に話し足したときは、前の発言とつなげる。 */
async function sendTurn(current) {
  if (isDrawing()) return setStatus("画像を作り終わってから、話しかけてください");
  reader.stop();
  stopRunning();
  while (running) await new Promise((resolve) => { setTimeout(resolve, 20); });
  if (turn !== current) return;
  if (dropped) takeBack(dropped);
  dropped = null;
  let { text } = current;
  const last = chat?.messages.at(-1);
  if (last?.role === "assistant" && (last === unheard || (last.stopped && !last.content)) && !last.tools?.length) {
    const before = chat.messages.at(-2);
    if (before?.role === "user" && !before.attachments?.length) {
      text = `${before.content}\n${text}`;
      chat.messages.length -= 2;
    }
  }
  unheard = null;
  await submit(text, current);
}

/** 続きを話し始める前の発言と、作りかけの返事を、会話から除く。 */
function takeBack({ chat: from, user, reply }) {
  if (chat !== from) return;
  const at = from.messages.indexOf(user);
  if (at < 0 || from.messages.slice(at + 1).some((message) => message !== reply)) return;
  from.messages.length = at;
  if (user.attachments) attachments = user.attachments;
  if (from.untitled && !from.messages.some(({ role }) => role === "user")) from.title = "";
}

/** 返事の声が出た。話し終わってからの時間の内訳を残す。 */
function recordTalkTimes(message, { readyAt, startedAt }) {
  if (turn?.reply !== message || !turn.endedAt) return;
  const { endedAt, heardAt, writtenAt = heardAt } = turn;
  message.talkTimes = { total: startedAt - endedAt, hear: heardAt - endedAt, write: writtenAt - heardAt, voice: readyAt - writtenAt, decide: Math.max(0, startedAt - readyAt) };
  if (running || !chat?.messages.includes(message)) return; // 書いている途中なら、書き終わったときに残る
  if (chat.messages.at(-1) === message) renderFinished();
  api.saveChat(chat).catch(() => {}); // 残せなくても、会話には影響しない
}

function renderTalk() {
  document.body.classList.toggle("talking", talk.active);
  $("talk").title = talk.active ? "声の会話を終える（Ctrl+M）" : "声で会話する（Ctrl+M）";
  $("talk").ariaPressed = String(talk.active);
  $("talk-bar").hidden = !talk.active;
  if (!talk.active) return;
  $("talk-level").value = talk.level;
  const text = talk.heard ? `「${talk.heard}」` : reader.sounding ? `${currentCharacter()?.name ?? ""}が話しています` : running ? "考えています…" : reader.owner ? "声を用意しています…" : "聞いています。話しかけてください";
  if ($("talk-state").textContent !== text) $("talk-state").textContent = text;
  $("talk-note").hidden = Boolean(currentCharacter()?.voice);
}

async function toggleTalk() {
  if (talk.active) {
    reader.stop();
    return talk.end();
  }
  if (screen !== "chat") return;
  if (!settings.modelFile) return openModels("chat");
  if (!voiceReady()) return openModels("voice");
  prepareModel();
  const { id = null, voice } = currentCharacter() ?? {};
  if (voice && settings.talkCharacter !== id) api.saveSettings({ talkCharacter: id }).then((saved) => { settings = saved; }, () => {});
  await talk.start(voice?.file);
}

/** 起動したら、最後に声で話したキャラクターと、すぐに声の会話を始める。 */
async function talkOnStart() {
  if (!settings.talkOnStart || !settings.modelFile || !voiceReady() || document.querySelector("dialog[open]")) return;
  if (findCharacter(settings.talkCharacter)?.voice) newChat(null, undefined, settings.talkCharacter);
  await toggleTalk();
}

/** 別の会話に移るとき、読み上げを終える。声の会話は、移った先で続ける。 */
function leaveChat() {
  finder.close();
  talk.flush();
  reader.stop();
}

function renderVoiceNumbers() {
  $("volume-out").textContent = `${$("set-volume").value}%`;
  $("speed-out").textContent = `${Number($("set-speed").value).toFixed(2)}倍`;
}

/** マイクの名前は、一度使うまでわからない。その間は「マイク1」のように出す。 */
async function renderMicrophones() {
  const select = $("set-microphone");
  const devices = await listMicrophones();
  const { value } = select;
  const known = devices.some(({ deviceId }) => deviceId === value);
  select.replaceChildren(el("option", { value: "", textContent: "Windowsの設定に従う" }), ...devices.map(({ deviceId, label }, i) => el("option", { value: deviceId, textContent: label || `マイク${i + 1}` })),
    ...(value && !known ? [el("option", { value, textContent: "選んだマイク（今はつながっていません）" })] : []));
  select.value = value;
}

function bindVoiceEvents() {
  reader.volume = settings.voiceVolume;
  $("talk").onclick = toggleTalk;
  $("talk-end").onclick = toggleTalk;
  $("read-aloud").onchange = async (event) => {
    settings = await api.saveSettings({ readAloud: event.target.checked });
    if (!settings.readAloud && !talk.active) reader.stop();
  };
  $("set-volume").oninput = $("set-speed").oninput = renderVoiceNumbers;
  $("get-voice-model").onclick = () => openModels("voice");
  for (const [id, limit] of [["voice-caption", VOICE_LIMITS.caption], ["voice-manner", VOICE_LIMITS.manner]]) $(id).maxLength = limit;
  $("voice-caption").oninput = renderCharacterVoice;
  $("voice-consent").onchange = renderCharacterVoice;
  $("voice-make").onclick = () => makeVoice(() => api.describeVoice({ caption: $("voice-caption").value }));
  $("voice-try").onclick = () => (reader.owner === VOICE_TRIAL ? reader.stop() : tryVoice());
  $("voice-clear").onclick = () => {
    reader.stop();
    editing.voice = null;
    setVoiceNote("");
    renderCharacterVoice();
  };
  $("voice-file").onclick = () => $("voice-file-input").click();
  $("voice-file-input").onchange = async (event) => {
    const [file] = event.target.files;
    event.target.value = ""; // 同じファイルを選び直せるようにする
    if (file) await openSoundFile(file);
  };
  for (const source of ["microphone", "playback"]) $(`voice-${source}`).onclick = () => (recording ? recording.finish() : startRecording(source));
  for (const edge of ["from", "to"]) {
    $(`range-${edge}`).oninput = () => moveRange(edge, Number($(`range-${edge}`).value));
    $(`range-set-${edge}`).onclick = () => moveRange(edge, rangePlayer.position);
  }
  $("range-play").onclick = playRange;
  $("range-make").onclick = keepSample;
  $("sample-make").onclick = makeFromSamples;
  $("music-remove").onclick = removeMusic;
  $("music-cancel").onclick = () => (removing ? api.cancelRemoveMusic() : api.cancelVoiceDownload());
  for (const input of document.getElementsByName("music")) input.onchange = () => compareMusic(input.value === "after");
  $("range-discard").onclick = () => {
    discardCapture();
    setVoiceNote("");
    renderCharacterVoice();
  };
}

/* ---------- 覚えたこと ---------- */
const ALL_CHATS = "すべてのチャット";
const scopeKey = ({ projectId: project, characterId: character }) => (character ? `character:${character}` : project ? `project:${project}` : "");
const toScope = (key) => (key ? { [`${key.split(":")[0]}Id`]: key.slice(key.indexOf(":") + 1) } : {});

function scopeName(scope) {
  if (scope.characterId) return `キャラクター「${findCharacter(scope.characterId)?.name ?? "消したキャラクター"}」`;
  if (scope.projectId) return `プロジェクト「${findProject(scope.projectId)?.name ?? "消したプロジェクト"}」`;
  return ALL_CHATS;
}

/** 使う範囲の選択肢。here なら、表示中のチャットに関係するものだけにする。current は今の範囲。 */
function fillScopes(select, current = {}, here = null) {
  const scopes = [{}, ...(here ? [here.projectId && { projectId: here.projectId }, here.characterId && { characterId: here.characterId }].filter(Boolean)
    : [...projects.map(({ id }) => ({ projectId: id })), ...characters.map(({ id }) => ({ characterId: id }))])];
  if (!scopes.some((scope) => scopeKey(scope) === scopeKey(current))) scopes.push(current);
  select.replaceChildren(...scopes.map((scope) => el("option", { value: scopeKey(scope), textContent: scopeName(scope) })));
  select.value = scopeKey(current);
  return select;
}

const refreshMemories = latestFirst(() => api.listMemories(), (list) => {
  memories = list;
  renderMemories();
});

async function openMemory() {
  await refreshMemories();
  $("use-memory").checked = settings.memory;
  $("suggest-memory").checked = settings.memorySuggest;
  $("memory-input").value = "";
  $("memory-error").textContent = "";
  $("memory-status").textContent = "書いて別の場所を押すと、保存されます。";
  for (const field of Object.keys(MEMORY_FIELDS)) $(`memory-${field}`).value = fieldText(field);
  fillScopes($("memory-scope"));
  $("memory-dialog").showModal();
}

/** 変更してから一覧を描き直す。失敗したら理由を出し、false を返す。 */
async function changeMemory(change) {
  $("memory-error").textContent = "";
  try {
    await change?.();
    await refreshMemories();
    return true;
  } catch (error) {
    $("memory-error").textContent = error.message;
    return false;
  }
}

const fieldText = (field) => memories.find((item) => item.field === field)?.text ?? "";

/** 書き換えた記入欄を保存する。 */
async function saveMemoryFields() {
  const changed = Object.keys(MEMORY_FIELDS).filter((field) => $(`memory-${field}`).value.trim() !== fieldText(field));
  for (const field of changed) {
    if (await changeMemory(() => api.setMemoryField({ field, text: $(`memory-${field}`).value }))) $("memory-status").textContent = `「${MEMORY_FIELDS[field]}」を保存しました`;
  }
}

function renderMemories() {
  const others = memories.filter(({ field }) => !field);
  $("clear-memory").hidden = !memories.length;
  $("memory-list").replaceChildren(...(others.length ? others.map(memoryNode) : [el("p", { className: "note", textContent: "まだありません。" })]));
}

/** 一覧の中で書き換えている間のEscは、画面を閉じずに、書き換えだけをやめる。 */
function cancelOnEscape(node, cancel) {
  node.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || !node.querySelector("input, textarea")) return;
    event.preventDefault();
    cancel();
  });
}

function memoryNode(item) {
  const { id, text } = item;
  const node = el("div", { className: "model" });
  const edit = () => {
    const input = el("input", { value: text, maxLength: 300, ariaLabel: "覚えた内容" });
    const scope = fillScopes(el("select", { ariaLabel: "使う範囲" }), item);
    const save = () => changeMemory(() => api.updateMemory({ id, text: input.value, ...toScope(scope.value) }));
    input.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) save(); };
    node.replaceChildren(input, scope, el("button", { textContent: "保存", onclick: save }), el("button", { textContent: "取消", onclick: cancel }));
    input.focus();
  };
  const cancel = () => node.replaceWith(memoryNode(item));
  cancelOnEscape(node, cancel);
  node.append(el("div", { className: "info" }, text, el("small", { textContent: scopeName(item) })),
    el("button", { textContent: "直す", onclick: edit }),
    el("button", { textContent: "消す", onclick: () => changeMemory(() => api.deleteMemory(id)) }));
  return node;
}

async function addMemory(event) {
  event.preventDefault();
  const text = $("memory-input").value.trim();
  if (text && await changeMemory(() => api.addMemory({ text, ...toScope($("memory-scope").value) }))) $("memory-input").value = "";
}

function bindMemoryEvents() {
  $("open-memory").onclick = openMemory;
  $("memory-form").onsubmit = addMemory;
  for (const field of Object.keys(MEMORY_FIELDS)) {
    $(`memory-${field}`).onchange = saveMemoryFields;
    $(`memory-${field}`).onkeydown = (event) => { if (event.key === "Enter" && !event.isComposing) saveMemoryFields(); };
  }
  $("memory-dialog").onclose = async () => {
    await saveMemoryFields(); // 書いている途中で閉じても、残す
    renderAllMemoryCards();
    if (!chat) renderMessages();
  };
  $("use-memory").onchange = async (e) => { settings = await api.saveSettings({ memory: e.target.checked }); };
  $("suggest-memory").onchange = async (e) => { settings = await api.saveSettings({ memorySuggest: e.target.checked }); };
  $("clear-memory").onclick = async () => {
    if (!await ask("覚えたことをすべて消しますか？「あなたについて」の内容も消え、元に戻せません。") || !await changeMemory(() => api.clearMemories())) return;
    for (const field of Object.keys(MEMORY_FIELDS)) $(`memory-${field}`).value = "";
  };
}

/* ---------- 会話の中で覚える ---------- */
let remembering = null; // 会話の中で書いている、覚える内容。{ message, id, text, scope, drafting, error, focus } id は、覚えたものを直すときだけ

/** 発言（message）の下で、覚える内容を書き始める。 */
function startRemembering(message, patch) {
  remembering = { message, text: "", scope: {}, focus: true, ...patch };
  renderAllMemoryCards();
}

/** 自分の発言から案を作る。できるまでは、発言をそのまま入れておく。先に直し始めていたら、上書きしない。 */
async function rememberMessage(message) {
  const text = message.content.replace(/\s+/g, " ").trim().slice(0, 300);
  const drafting = Boolean(settings.modelFile) && !running;
  startRemembering(message, { text, drafting });
  if (!drafting) return;
  const current = remembering;
  const draft = await api.draftMemory({ content: message.content }).catch(() => ({}));
  if (remembering !== current) return;
  current.drafting = false;
  if (draft.text && current.text === text) current.text = draft.text;
  renderAllMemoryCards();
}

/** 発言の記録を残す。生成中の会話なら、答え終わったときに一緒に保存する。 */
async function saveMemoryRecord(target) {
  if (running?.chat !== target) await api.saveChat(target).catch((error) => setStatus(`保存できませんでした: ${error.message}`));
}

/** 覚えて、発言の下に「覚えました」と出す。 */
async function remember(target, message, { text, scope = {} }) {
  if (!settings.memory) settings = await api.saveSettings({ memory: true });
  const { item, added } = await api.addMemory({ text, ...scope });
  message.remembered = [...(message.remembered ?? []).filter(({ id }) => id !== item.id), { id: item.id, text: item.text, ...(!added && { known: true }) }];
  delete message.suggestion;
  await refreshMemories();
  await saveMemoryRecord(target);
}

function rememberingNode(target) {
  const current = remembering;
  const { message, id, drafting, error } = current;
  const area = el("textarea", { value: current.text, rows: 2, maxLength: 300, ariaLabel: "覚える内容", oninput: () => { current.text = area.value; } });
  const scope = fillScopes(el("select", { ariaLabel: "使う範囲", onchange: () => { current.scope = toScope(scope.value); } }), current.scope, { projectId: findProject(target.projectId)?.id, characterId: findCharacter(target.characterId)?.id });
  const close = () => {
    remembering = null;
    renderAllMemoryCards();
  };
  const save = async () => {
    if (!current.text.trim() || current.saving) return;
    current.saving = true;
    try {
      if (id) {
        await api.updateMemory({ id, text: current.text, ...current.scope });
        await refreshMemories();
      } else await remember(target, message, current);
      if (remembering === current) remembering = null;
    } catch (failure) {
      current.error = failure.message;
    }
    current.saving = false;
    renderAllMemoryCards();
  };
  area.onkeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation(); // 生成は止めない
      close();
    } else if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      save();
    }
  };
  area.onfocus = () => { current.focus = true; };
  if (current.focus) queueMicrotask(() => {
    if (!area.isConnected) return;
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
    area.closest(".memory-card").scrollIntoView({ block: "nearest" });
  });
  // 描き直しで消えるときにも届くため、残っている欄から本当に離れたかを後で確かめる
  area.onblur = () => setTimeout(() => { if (area.isConnected && document.activeElement !== area) current.focus = false; });
  return el("div", { className: "memory-card editing" }, el("p", {}, el("b", { textContent: id ? "覚えた内容を直す" : "覚える内容" }), drafting ? el("small", { role: "status", textContent: "短い文の案を作っています…" }) : null), area,
    error ? el("p", { className: "error", textContent: error }) : null,
    el("div", { className: "memory-row" }, el("label", {}, "使う範囲", scope), el("button", { textContent: "やめる", onclick: close }),
      el("button", { className: "primary", textContent: id ? "保存" : settings.memory ? "覚える" : "「覚えたこと」をオンにして覚える", onclick: save })));
}

/** 覚えたことの知らせ。後で画面から消したり直したりした分も、今の状態を出す。 */
function rememberedNode(target, message, { id, text, known }) {
  const item = memories.find((other) => other.id === id);
  if (!item) return el("div", { className: "memory-card gone" }, el("p", { textContent: `取り消しました: ${text}` }));
  const undo = async () => {
    await api.deleteMemory(id).catch((error) => setStatus(error.message));
    await refreshMemories();
    renderAllMemoryCards();
  };
  return el("div", { className: "memory-card" }, el("p", {}, el("b", { textContent: known ? "すでに覚えています" : "覚えました" }), item.text, el("small", { textContent: scopeName(item) })),
    el("div", { className: "memory-row" }, el("button", { textContent: "直す", onclick: () => startRemembering(message, { id, text: item.text, scope: toScope(scopeKey(item)) }) }),
      el("button", { textContent: known ? "忘れる" : "取り消す", onclick: undo })));
}

function suggestionNode(target, message) {
  const text = message.suggestion;
  const drop = async () => {
    delete message.suggestion;
    renderAllMemoryCards();
    await saveMemoryRecord(target);
  };
  return el("div", { className: "memory-card suggestion" }, el("p", {}, el("b", { textContent: "これを覚えますか？" }), text),
    el("div", { className: "memory-row" },
      el("button", { className: "primary", textContent: "覚える", onclick: async () => {
        try {
          await remember(target, message, { text });
          renderAllMemoryCards();
        } catch (error) {
          startRemembering(message, { text, error: error.message });
        }
      } }),
      el("button", { textContent: "直して覚える", onclick: () => startRemembering(message, { text }) }), el("button", { textContent: "覚えない", onclick: drop }),
      el("button", { className: "quiet", textContent: "今後は聞かない", title: "「覚えたこと」の画面で、またオンにできます", onclick: async () => {
        settings = await api.saveSettings({ memorySuggest: false });
        await drop();
      } })));
}

/** 発言の下に、覚えたこと、提案、書きかけの内容を出す。 */
function renderMemoryCards(node, message) {
  node.querySelector(".memory-cards:not(.voice-cards)")?.remove();
  if (running?.message === message) return;
  const target = chat;
  const editing = remembering?.message === message ? remembering : null;
  const cards = [
    ...(message.remembered ?? []).filter(({ id }) => id !== editing?.id).map((entry) => rememberedNode(target, message, entry)),
    editing ? rememberingNode(target) : message.suggestion && settings.memory && settings.memorySuggest && message === target.messages.at(-1) ? suggestionNode(target, message) : null,
  ].filter(Boolean);
  if (cards.length) node.append(el("div", { className: "memory-cards" }, ...cards));
}

function renderAllMemoryCards() {
  if (!chat || screen !== "chat") return;
  const box = $("messages");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  chat.messages.forEach((message, index) => { if (messageNodes[index]) renderMemoryCards(messageNodes[index], message); });
  if (atBottom) box.scrollTop = box.scrollHeight;
}

/** 返答の後に、本人の発言に好みや決まりごとがあれば、覚えるかを聞く。押すまでは覚えない。 */
async function suggestMemory({ id, kind, messages, projectId: project, characterId: character }) {
  const [asked, reply] = messages.slice(-2);
  if (kind !== "chat" || running || !settings.memory || !settings.memorySuggest || !settings.modelFile || asked?.role !== "user" || asked.remembered || reply.voice || !mayHoldMemory(asked.content, reply)) return;
  const { text } = await api.draftMemory({ content: asked.content, suggest: true, projectId: project, characterId: character });
  if (!text || !chats.some((c) => c.id === id)) return;
  const target = chat?.id === id ? chat : await loadChat(id);
  const last = target.messages.at(-1);
  if (last?.createdAt !== reply.createdAt || running?.chat === target || target.messages.at(-2).remembered || remembering?.message === target.messages.at(-2)) return; // 待つ間に、続きを話したか、自分で覚えた
  last.suggestion = text;
  await saveMemoryRecord(target);
  if (chat === target) renderAllMemoryCards();
}

/* ---------- 会話の中で、声を作る・調整する ---------- */
// 返事（message）の voice に記録する。{ request, missing, caption, file, state } state は、決めた（accepted）か、やめた（cancelled）か。
// missing は、声のモデルがなくて作れなかったとき。tuned は、速さか音量だけを変えたとき
const draftVoices = new Set(); // 案として作った声のファイル。アプリを閉じると消えるため、前に作った分は作り直してもらう
let makingCard = null;         // 声を作り直しているカードの message.voice

/** 直前に出した案。速さや音量を変えた返事は飛ばす。 */
function openVoice() {
  const voice = chat.messages.findLast((m) => m.role === "assistant" && !m.voice?.tuned)?.voice;
  return voice?.caption && voice.state !== "cancelled" ? voice : null;
}

/** 最後の発言が、キャラクターの声についての頼みか。 */
function requestedVoice({ content, attachments: files } = chat.messages.at(-1)) {
  const character = findCharacter(chat.characterId);
  if (!character) return null;
  return files?.length ? null : voiceRequest(content, { open: Boolean(openVoice()), hasVoice: Boolean(character.voice), aloud: settings.readAloud || talk.active });
}

async function answerVoice(asked) {
  const character = findCharacter(chat.characterId);
  const request = chat.messages.at(-1).content;
  const open = openVoice();
  const message = { role: "assistant", content: "", ...speakerOf(character), voice: { request } };
  const { voice } = message;
  if (asked.kind === "tune") {
    voice.tuned = true;
    if (character.voice && voiceReady() && (settings.readAloud || talk.active)) reader.begin(message, character.voice); // 変えた後の声で答える
    return fillAnswer(message, {}, async () => { message.content = await tuneVoice(asked); });
  }
  if (asked.kind === "accept") {
    voice.tuned = true;
    return fillAnswer(message, {}, async () => { message.content = "この声に決めるときは、上のカードの「この声にする」を押してください。"; });
  }
  await fillAnswer(message, {}, async (id) => {
    if (!voiceReady()) {
      voice.missing = true;
      message.content = "声を作るには、先に「声のモデル」のダウンロードが必要です。";
      return;
    }
    const { voice: registered } = character;
    if (asked.kind === "change" && !open && registered && !registered.caption) {
      message.content = "今の声は録音から作ったので、会話で変えられるのは速さと音量だけです。「もっとゆっくり話して」「声を小さくして」のように頼んでください。新しい声を作るときは、「新しい声を作って」と頼んでください。";
      return;
    }
    const current = asked.kind === "change" ? open?.caption ?? registered?.caption : undefined;
    const job = running;
    message.stage = "どんな声にするか考えています…";
    renderRunning();
    const { caption, stopped } = await api.draftVoice({ id, characterId: character.id, request, current });
    if (stopped || job.stopped) return void (message.stopped = true);
    message.stage = `「${caption}」の声を作っています…（GPUを使えないPCでは、1分ほどかかることがあります）`;
    renderRunning();
    try {
      const { file } = await api.describeVoice({ caption, keep: true });
      draftVoices.add(file);
      Object.assign(voice, { caption, file });
    } catch (error) {
      if (!job.stopped) throw error;
    }
    if (job.stopped) return void (message.stopped = true);
    message.content = `${current ? "声を作り直しました。" : "声の案を作りました。"}試し聞きして、気に入ったら「この声にする」を押してください。「もう少し低く」のように、続けて頼むこともできます。`;
    if (chat === job.chat && screen === "chat") tryCard(voice, character);
  });
}

/** 速さか音量を変えて、結果を伝える文を返す。 */
async function tuneVoice(asked) {
  const { key } = asked;
  const before = settings[key];
  const value = tuned(before, asked);
  const [name, show] = key === "voiceSpeed" ? ["読み上げの速さ", (n) => `${n.toFixed(2)}倍`] : ["読み上げの音量", (n) => `${n}%`];
  if (value === before) return `${name}は、もう${asked.sign > 0 ? "一番上" : "一番下"}の${show(before)}です。`;
  settings = await api.saveSettings({ [key]: value });
  reader.volume = settings.voiceVolume;
  return `${name}を、${show(before)}から${show(value)}に変えました。どのキャラクターでも同じ設定です。`;
}

function renderRunning() {
  const index = running.chat.messages.indexOf(running.message);
  if (chat === running.chat && messageNodes[index]) updateAssistant(messageNodes[index], running.message, index);
}

const tryCard = (voice, { greeting, voice: registered }) => readSample(voice, { greeting, voice: { file: voice.file, manner: registered?.manner ?? "" } });

/** カードの説明で、声を作り直す。できるまでは、前の案を残す。 */
async function remakeCard(target, voice, caption) {
  if (makingCard || running || !caption.trim()) return;
  makingCard = voice;
  delete voice.error;
  reader.stop();
  renderAllVoiceCards();
  try {
    const made = await api.describeVoice({ caption, keep: true });
    draftVoices.add(made.file);
    const old = voice.file;
    delete voice.draft;
    if (voice.state === "cancelled") return void await dropVoice(made.file); // 作っている間にやめた
    Object.assign(voice, made);
    if (old && draftVoices.has(old)) await dropVoice(old);
    const character = findCharacter(target.characterId);
    if (chat === target && screen === "chat" && character) tryCard(voice, character);
  } catch (error) {
    voice.error = error.message;
  } finally {
    makingCard = null;
    renderAllVoiceCards();
  }
  await saveMemoryRecord(target);
}

async function dropVoice(file) {
  draftVoices.delete(file);
  await api.dropVoice(file).catch(() => {});
}

/** 案の声を、キャラクターの声にする。 */
async function acceptCard(target, voice) {
  const character = findCharacter(target.characterId);
  delete voice.error;
  try {
    if (!character) throw new Error("キャラクターが見つかりません");
    const { file, caption } = voice;
    await api.saveCharacter({ ...character, ...changeVoice(character, { file, caption, manner: character.voice?.manner ?? "", madeAt: Date.now() }) });
    await dropVoice(file); // 登録したので、消えない
    voice.state = "accepted";
    await refreshCharacters();
  } catch (error) {
    voice.error = error.message;
  }
  renderAllVoiceCards();
  await saveMemoryRecord(target);
}

async function cancelCard(target, voice) {
  if (reader.owner === voice) reader.stop();
  if (makingCard === voice) api.stopSpeaking().catch(() => {});
  voice.state = "cancelled";
  delete voice.error;
  if (voice.file) await dropVoice(voice.file);
  renderAllVoiceCards();
  await saveMemoryRecord(target);
}

function voiceCard(target, voice, index) {
  const { missing, state, error } = voice;
  const row = (...buttons) => el("div", { className: "memory-row" }, ...buttons);
  if (missing) {
    if (!voiceReady()) return el("div", { className: "memory-card" }, row(el("button", { className: "primary", textContent: "声のモデルを入れる", onclick: () => openModels("voice") })));
    if (index !== target.messages.length - 1) return null;
    return el("div", { className: "memory-card" }, el("p", { textContent: "声のモデルの準備ができました。" }), row(el("button", { className: "primary", textContent: "声を作る", onclick: () => regenerate(index) })));
  }
  if (!voice.caption) return null;
  if (state === "cancelled") return el("div", { className: "memory-card gone" }, el("p", { textContent: `やめました: ${voice.caption}` }));
  const character = findCharacter(target.characterId);
  const registered = Boolean(voice.file) && character?.voice?.file === voice.file;
  const making = makingCard === voice;
  const alive = registered || draftVoices.has(voice.file);
  const trial = Object.assign(el("button", { className: "voice-trial", textContent: reader.owner === voice ? "止める" : "試し聞き", disabled: making, onclick: () => (reader.owner === voice ? reader.stop() : tryCard(voice, character)) }), { voice });
  if (state === "accepted") {
    return el("div", { className: "memory-card" }, el("p", {}, el("b", { textContent: registered ? "この声にしました" : "前に選んだ声" }), voice.caption),
      registered && !settings.readAloud ? el("p", {}, el("small", { textContent: "返事を声で聞くには、入力欄の「＋」で「返事を読み上げる」をオンにしてください" })) : null, registered ? row(trial) : null);
  }
  const again = el("button", { disabled: making || !voiceReady(), onclick: () => remakeCard(target, voice, area.value) });
  const area = el("textarea", { value: voice.draft ?? voice.caption, rows: 2, maxLength: VOICE_LIMITS.caption, ariaLabel: "声の説明", disabled: making });
  const label = () => { again.textContent = alive && area.value.trim() === voice.caption ? "別の声にする" : "この説明で作り直す"; };
  area.oninput = () => {
    voice.draft = area.value;
    label();
  };
  label();
  return el("div", { className: "memory-card" }, el("p", {}, el("b", { textContent: "声の案" }), el("small", { textContent: "説明は直せます" })), area,
    making ? el("p", { role: "status", textContent: "声を作っています…（GPUを使えないPCでは、1分ほどかかることがあります）" }) : null,
    !making && !alive ? el("p", {}, el("small", { textContent: "アプリを閉じたため、この案の声は残っていません" })) : null,
    error ? el("p", { className: "error", textContent: error }) : null,
    row(alive ? trial : null, alive ? el("button", { className: "primary", textContent: "この声にする", disabled: making || !character, onclick: () => acceptCard(target, voice) }) : null, again,
      el("button", { textContent: "やめる", onclick: () => cancelCard(target, voice) })));
}

function renderVoiceCard(node, message, index) {
  node.querySelector(".voice-cards")?.remove();
  if (!message.voice || running?.message === message) return;
  const card = voiceCard(chat, message.voice, index);
  if (card) node.append(el("div", { className: "memory-cards voice-cards" }, card));
}

function renderAllVoiceCards() {
  if (!chat || screen !== "chat") return;
  chat.messages.forEach((message, index) => { if (message.voice && messageNodes[index]) renderVoiceCard(messageNodes[index], message, index); });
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
    // 画面を閉じて別の作業をしているときや、書きかけの文章や設定があるときは、勝手に再起動しない
    if (!isUpdateShown() || settingsInputs() !== openedSettings || running || $("input").value.trim()) return;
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
  renderActiveTools();
  renderAdvice();
}

/* ---------- 指示のお気に入り ---------- */
async function openFavorites() {
  $("favorite-error").textContent = "";
  $("add-favorite").disabled = !$("input").value.trim();
  renderFavorites(await api.listFavorites());
  if (!$("favorites-dialog").open) $("favorites-dialog").showModal();
}

function renderFavorites(items) {
  $("favorite-list").replaceChildren(...(items.length ? items.map(favoriteNode) : [el("p", { textContent: "まだありません。" })]));
}

/** 変更してから一覧を描き直す。失敗したら理由を出す。 */
async function changeFavorites(change) {
  $("favorite-error").textContent = "";
  try {
    await change();
    renderFavorites(await api.listFavorites());
  } catch (error) {
    $("favorite-error").textContent = error.message;
  }
}

function favoriteNode(favorite) {
  const { id, name, text, negative, modelId } = favorite;
  const node = el("div", { className: "model favorite" });
  const edit = () => {
    const title = el("input", { value: name, maxLength: 60, ariaLabel: "名前" });
    const area = el("textarea", { value: text, rows: 5, maxLength: 4000, ariaLabel: "指示" });
    const avoid = negative === undefined ? null : el("textarea", { value: negative, rows: 2, maxLength: 2000, ariaLabel: "入れたくないもの", placeholder: "入れたくないもの" });
    node.replaceChildren(el("div", { className: "info" }, title, area, ...(avoid ? [avoid] : [])),
      el("button", { textContent: "保存", onclick: () => changeFavorites(() => api.saveFavorite({ id, name: title.value, text: area.value, ...(avoid && { negative: avoid.value, modelId }) })) }),
      el("button", { textContent: "取消", onclick: cancel }));
    title.focus();
  };
  const cancel = () => node.replaceWith(favoriteNode(favorite));
  cancelOnEscape(node, cancel);
  node.append(el("div", { className: "info" }, el("b", { textContent: name }), el("small", { textContent: text, title: text }),
    ...(negative === undefined ? [] : [el("small", { textContent: `入れたくないもの: ${addedNegative(favorite).join("、") || negative || "なし"}`, title: negative })])),
    el("button", { className: "primary", textContent: "使う", onclick: () => useFavorite(favorite) }), el("button", { textContent: "直す", onclick: edit }),
    el("button", { textContent: "消す", onclick: () => changeFavorites(() => api.deleteFavorite(id)) }));
  return node;
}

/** 書きかけの文章があれば、その後に続ける。「入れたくないもの」も残してあれば、今のモデルの欄に入れる。 */
function useFavorite({ text, negative, modelId }) {
  const input = $("input");
  input.value = [input.value.trimEnd(), text].filter(Boolean).join("\n");
  $("favorites-dialog").close();
  if (negative !== undefined && currentImageModel()) {
    setNegative(withImageModel({ negative, modelId }, currentImageModel().id).negative);
    renderNegative();
    saveNegative();
    setStatus("「入れたくないもの」も入れました");
  }
  resizeInput();
  input.focus();
}

/** from は、「入れたくないもの」（negative）と、それを使ったモデル（modelId）を持つ記録。 */
async function addFavorite(text, from) {
  try {
    await api.saveFavorite({ text, ...changedNegative(from) });
    setStatus("お気に入りに加えました");
  } catch (error) {
    setStatus(error.message);
  }
}

function bindFavoriteEvents() {
  $("favorites").onclick = openFavorites;
  $("add-favorite").onclick = () => changeFavorites(() => api.saveFavorite({ text: $("input").value, ...(currentImageModel() && changedNegative({ negative: negativeOf(currentImageModel().id).trim(), modelId: currentImageModel().id })) }));
}

/* ---------- バックアップと復元 ---------- */
let backingUp = false;

const describeCounts = ({ chats: talks, projects: groups, characters: people, images }) => `会話${talks}件、画像${images}枚、プロジェクト${groups}件、キャラクター${people}件`;

function describeRestored({ mode, added, missingFolders, left }) {
  if (mode === "undo") return "入れ替える前のデータに戻しました。";
  return [
    mode === "replace" ? "バックアップのデータに入れ替えました。" : `バックアップから、${describeCounts(added)}を加えました。`,
    missingFolders && `このPCにない作業フォルダ${missingFolders}件は、設定から外しました。`,
    left && `上限を超えるため、覚えたことやお気に入りの${left}件は加えていません。`,
  ].filter(Boolean).join("\n");
}

async function openBackup(status = "") {
  showBackupHome(status);
  const { previousTime } = await api.inspectStorage();
  $("backup-undo").hidden = !previousTime;
  $("backup-undo").title = previousTime ? `${formatTime(previousTime)}に入れ替える前のデータ` : "";
  if (!$("backup-dialog").open) $("backup-dialog").showModal();
}

function showBackupHome(status) {
  $("backup-status").textContent = status;
  $("backup-home").hidden = false;
  $("backup-choice").hidden = $("backup-show").hidden = true;
}

/** 時間のかかる処理の間は、進み具合と中止ボタンだけを出す。失敗したら理由を出し、null を返す。 */
async function whileBackingUp(status, task, { cancellable = true } = {}) {
  if (running) return void ($("backup-status").textContent = "今の生成が終わってから試してください");
  backingUp = true;
  showBackupHome(status);
  $("backup-home").hidden = true;
  $("backup-progress").hidden = false;
  $("backup-progress").removeAttribute("value");
  $("backup-cancel").hidden = !cancellable;
  try {
    const result = await task();
    showBackupHome(result?.cancelled ? "" : status);
    return result?.cancelled ? null : result;
  } catch (error) {
    showBackupHome(error.message);
    return null;
  } finally {
    backingUp = false;
    $("backup-progress").hidden = $("backup-cancel").hidden = true;
  }
}

async function createBackup() {
  const result = await whileBackingUp("バックアップを作っています…", () => api.createBackup());
  if (!result) return;
  $("backup-status").textContent = `バックアップを保存しました（${describeCounts(result.counts)}、${formatSize(result.size)}）。${result.skipped ? `\n壊れているファイルなど${result.skipped}件は入れていません。` : ""}`;
  $("backup-show").hidden = false;
}

async function pickBackup() {
  const result = await whileBackingUp("中身を確かめています…", () => api.openBackup());
  if (!result) return;
  $("backup-status").textContent = `${formatTime(result.createdAt)}のバックアップです（${describeCounts(result.counts)}）。`;
  $("backup-home").hidden = true;
  $("backup-choice").hidden = false;
  document.querySelector('[name="backup-mode"][value="merge"]').checked = true;
}

async function applyBackup() {
  const { value } = document.querySelector('[name="backup-mode"]:checked');
  if (value === "replace" && !await ask("今のデータと入れ替えますか？ 今のデータは、次に入れ替えるまで残り、この画面から戻せます。")) return;
  await whileBackingUp("復元しています…", () => api.applyBackup(value), { cancellable: false }); // 終わると、画面が開き直される
}

async function closeBackup() {
  if (backingUp) return;
  $("backup-dialog").close();
  await api.closeBackup();
}

function bindBackupEvents() {
  $("open-backup").onclick = () => openBackup();
  $("backup-create").onclick = createBackup;
  $("backup-show").onclick = () => api.showBackup();
  $("backup-open").onclick = pickBackup;
  $("backup-cancel").onclick = () => api.cancelBackup();
  $("backup-apply").onclick = applyBackup;
  $("backup-back").onclick = async () => { showBackupHome(""); await api.closeBackup(); };
  $("backup-undo").onclick = async () => {
    if (await ask("入れ替える前のデータに戻しますか？ 今のデータは、代わりに残ります。")) await whileBackingUp("戻しています…", () => api.undoRestore(), { cancellable: false });
  };
  $("backup-close").onclick = closeBackup;
  $("backup-dialog").oncancel = (event) => {
    event.preventDefault();
    closeBackup();
  };
}

/* ---------- 容量の管理 ---------- */
async function openStorage() {
  $("storage-status").textContent = "";
  await refreshStorage();
  $("storage-dialog").showModal();
}

/** 消してから、容量を調べ直す。confirmText への返事が「OK」でなければ、何もしない。 */
async function cleanStorage(confirmText, action) {
  if (!await ask(confirmText)) return;
  $("storage-status").textContent = "";
  try {
    await action();
  } catch (error) {
    $("storage-status").textContent = error.message;
  }
  await refreshStorage();
}

async function refreshStorage() {
  const usage = await api.inspectStorage();
  const used = usage.models + usage.imageModels + usage.voiceModels + usage.images + usage.samples + usage.chats + usage.previous;
  $("storage-total").textContent = `アプリのデータ: ${formatSize(used)}${usage.free === null ? "" : ` ／ ドライブの空き: ${formatSize(usage.free)}`}`;
  const row = (name, note, size, ...buttons) => el("div", { className: "model" }, el("div", { className: "info" }, name, note ? el("small", { textContent: note }) : null), el("span", { className: "size", textContent: formatSize(size) }), ...buttons);
  const remove = (label, action) => el("button", { className: "danger", textContent: "削除", ariaLabel: `${label}を削除`, onclick: action });
  const after = async (action) => { await action(); await refreshStorage(); };
  const installed = imageModels.filter((m) => m.installed);
  $("storage-list").replaceChildren(
    el("h3", { textContent: `会話用のモデル（${formatSize(usage.models)}）` }),
    ...(models.length ? models.map((m) => row(modelLabel(m.file), m.file === settings.modelFile ? "使用中" : "", m.size, remove(modelLabel(m.file), () => after(() => removeModel(m))))) : [el("p", { className: "note", textContent: "まだありません" })]),
    el("h3", { textContent: `画像のモデル（${formatSize(usage.imageModels)}）` }),
    ...(installed.length ? installed.map((m) => row(m.name, [m.id === currentImageModel()?.id && "使用中", usage.freed[m.id] < m.size && `ほかのモデルとの共用分を除くと、${formatSize(usage.freed[m.id])}空きます`].filter(Boolean).join("・"), m.size, remove(m.name, () => after(() => removeImageModel(m)))))
      : [el("p", { className: "note", textContent: "まだありません" })]),
    ...(usage.voiceModels ? [el("h3", { textContent: `声のモデル（${formatSize(usage.voiceModels)}）` }), ...voiceModels.filter((m) => m.installed).map((m) => row(m.name, "", m.size, remove(m.name, () => after(async () => {
      if (await ask(`「${m.name}」のモデルを削除しますか？ キャラクターに登録した声は残ります。`)) await changeVoiceModel(m.id, () => api.deleteVoiceModel(m.id));
    }))))] : []),
    el("h3", { textContent: "画像と会話" }),
    row("作った画像", `${usage.imageCount}枚`, usage.images, usage.imageCount > usage.stray.count ? el("button", { textContent: "選んで消す", onclick: () => openGallery({ select: true }) }) : null),
    usage.samples ? row("声の素材", "キャラクターの編集画面の「声」から消せます", usage.samples) : "",
    row("会話、プロジェクト、設定など", "会話は、左の一覧の「…」から消せます", usage.chats),
    ...(usage.stray.count || usage.leftovers.count || usage.previous ? [el("h3", { textContent: "消してもよいもの" })] : []),
    usage.stray.count ? row("会話に残っていない画像", `${usage.stray.count}枚。途中で終わった作成などで残ったものです`, usage.stray.size, remove("会話に残っていない画像", () => cleanStorage("会話に残っていない画像を消しますか？ 元に戻せません。", () => api.removeStrayImages()))) : "",
    usage.leftovers.count ? row("途中のダウンロード", "消すと、次は最初から受け取ります", usage.leftovers.size, remove("途中のダウンロード", () => cleanStorage("途中のダウンロードを消しますか？", async () => {
      await api.removeLeftovers();
      imageModels = await api.listImageModels();
      renderImageModels();
      voiceModels = await api.listVoiceModels();
      renderVoiceModels();
    }))) : "",
    usage.previous ? row("復元で入れ替える前のデータ", `${formatTime(usage.previousTime)}に入れ替えたもの`, usage.previous, remove("入れ替える前のデータ", () => cleanStorage("入れ替える前のデータを消しますか？ 消すと、元には戻せません。", () => api.removePrevious()))) : "",
  );
}

/* ---------- ショートカットキー ---------- */
const actions = {
  new: () => newChat(),
  find: () => {
    drawAll();
    finder.open();
  },
  sidebar: () => hideSidebar(!settings.sidebarHidden),
  search: () => { hideSidebar(false); $("search").focus(); $("search").select(); },
  stop: () => {
    reader.stop();
    stopRunning();
  },
  chat: () => switchScreen("chat"),
  image: () => switchScreen("image"),
  input: () => $("input").focus(),
  talk: () => toggleTalk(),
  bottom: () => scrollToBottom(),
  settings: () => openSettings(),
  help: () => $("shortcuts-dialog").showModal(),
};

function bindShortcuts() {
  $("open-shortcuts").onclick = actions.help;
  $("shortcut-list").replaceChildren(...SHORTCUTS.flatMap(({ keys, label }) => [el("dt", {}, ...keys.split("+").flatMap((key, i) => [i ? "+" : "", el("kbd", { textContent: key })])), el("dd", { textContent: label })]));
  document.addEventListener("keydown", (event) => {
    const action = shortcutFor(event);
    if (!action || event.defaultPrevented || document.querySelector("dialog[open], :popover-open")) return;
    if (action === "stop" && ($("browser-panel").contains(event.target) ? closePageFind() || finder.dismiss() : finder.dismiss() || closePageFind())) return event.preventDefault(); // 検索を閉じるEscでは、生成を止めない
    if (action === "stop" && !running && !reader.owner) return;
    if (action === "bottom" && event.target.value) return; // 文章の終わりへ移るキーとして使う
    event.preventDefault();
    actions[action]();
  });
}

/** 左の一覧をたたむか、出す。次に起動したときも残す。 */
async function hideSidebar(hidden) {
  document.body.classList.toggle("no-sidebar", hidden);
  const text = `左の一覧を${hidden ? "出す" : "たたむ"}（Ctrl+B）`;
  Object.assign($("toggle-sidebar"), { title: text, ariaLabel: text, ariaExpanded: String(!hidden) });
  if (settings.sidebarHidden === hidden) return;
  settings.sidebarHidden = hidden;
  await api.saveSettings({ sidebarHidden: hidden });
}

/** 通知を押したら、その会話を開く。 */
async function openFromNotice(id) {
  if (chat?.id === id || document.querySelector("dialog[open]") || !chats.some((c) => c.id === id)) return;
  await openChat(id);
}

/* ---------- 起動 ---------- */
function resizeInput() {
  const input = $("input");
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

function bindEvents() {
  addEventListener("unhandledrejection", ({ reason }) => setStatus(`うまくいきませんでした: ${reason?.message ?? reason}`)); // 押しても何も起きないように見えるのを防ぐ
  $("new-chat").onclick = $("new-chat-small").onclick = () => newChat();
  $("toggle-sidebar").onclick = actions.sidebar;
  addEventListener("pagehide", () => { // 閉じる直前の内容も残す
    keepDraft();
    keepPartial();
    keepInstructions();
  });
  for (const name of ["chat", "image"]) $(`screen-${name}`).onclick = () => switchScreen(name);
  for (const id of CHANGE_INPUTS) $(id).oninput = (e) => setChange(id, Number(e.target.value));
  $("image-change").onchange = async (e) => { settings = await api.saveSettings({ imageChange: Number(e.target.value) }); };
  $("source-clear").onclick = () => { setSource(null); $("input").focus(); };
  $("carry-chat").onclick = () => carryOver("chat");
  $("carry-image").onclick = () => carryOver("image");
  $("carry-back").onclick = () => carryOver("chat");
  $("merge-prompt").onclick = askMerge;
  $("new-project").onclick = createProject;
  $("search").oninput = renderChats;
  $("open-models").onclick = () => openModels();
  $("open-gallery").onclick = () => openGallery();
  $("get-image-model").onclick = () => openModels("image");
  $("open-settings").onclick = () => openSettings();
  for (const tab of SETTINGS_TABS) $(`set-tab-${tab}`).onclick = () => showSettingsTab(tab);
  bindChatDrag();
  bindCharacterEvents();
  bindNegativeEvents();
  bindFavoriteEvents();
  bindBackupEvents();
  finder = createFinder($("messages"), $("find"), focusInput);
  bindShortcuts();
  $("messages").addEventListener("scroll", updateToBottom);
  new ResizeObserver(updateToBottom).observe($("messages"));
  $("to-bottom").onclick = scrollToBottom;
  $("open-storage").onclick = openStorage;
  $("gallery-remove").onclick = removePicked;
  bindMemoryEvents();
  bindPlusMenu();
  $("save-settings").onclick = saveSettings;
  $("settings-dialog").oncancel = cancelSettings;
  $("update-notice").onclick = () => openSettings("update");
  $("check-update").onclick = checkUpdate;
  $("cancel-update").onclick = () => api.cancelUpdate();
  $("run-update").onclick = runUpdate;
  $("set-temp").oninput = (e) => { $("temp-out").textContent = e.target.value; };
  $("model-select").onchange = (e) => selectModel(e.target.value);
  $("thinking").onchange = async (e) => {
    renderActiveTools();
    settings = await api.saveSettings({ thinking: e.target.checked });
  };
  $("web").onchange = toggleWeb;
  $("browser").onchange = toggleBrowser;
  $("browser-show").onclick = () => hideBrowser(false);
  bindBrowser({ maxActions: MAX_ACTIONS, onStop: stopRunning, onEscape: () => { if (!finder.dismiss()) stopRunning(); }, onHide: () => hideBrowser(true), onControl: () => { if (chat === running?.chat && !isBrowserShown()) hideBrowser(false); } });
  $("clear-browser").onclick = async () => {
    const report = (text) => { $("clear-browser-result").textContent = text; };
    await api.clearBrowser().then(() => report("消しました"), (error) => report(error.message));
  };
  $("image-model-select").onchange = (e) => selectImageModel(e.target.value);
  $("messages").addEventListener("click", guardLink);
  $("messages").addEventListener("auxclick", guardLink);
  $("send").onclick = () => (running ? stopRunning() : submit());
  $("attach").onclick = async () => {
    $("plus-menu").hidePopover();
    await attach(() => api.pickAttachments());
  };
  $("import-model").onclick = async () => {
    const before = $("hardware").textContent;
    $("hardware").textContent = "モデルを取り込んでいます…";
    try {
      const file = await api.importModel();
      if (file) await refreshModels(file);
      $("hardware").textContent = file ? "モデルを追加しました" : before;
    } catch (error) {
      $("hardware").textContent = `追加できませんでした: ${error.message}`;
    }
  };
  $("confirm-allow").onclick = () => answerConfirm(true);
  $("confirm-deny").onclick = () => answerConfirm(false);
  $("confirm-dialog").onclose = () => answerConfirm(false); // Escで閉じたときは許可しない
  $("tab-chat").onclick = () => showModelTab("chat");
  $("tab-image").onclick = () => showModelTab("image");
  $("tab-voice").onclick = () => showModelTab("voice");
  bindVoiceEvents();
  $("models-folder").onclick = () => api.openModelsFolder();
  document.querySelectorAll("[data-close]").forEach((b) => { b.onclick = () => b.closest("dialog").requestClose(); }); // 保存していない変更があれば、確かめる
  $("input").oninput = () => {
    resizeInput();
    prepareModel();
    clearTimeout(draftTimer);
    draftTimer = setTimeout(keepDraft, 500);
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
    if (!e.dataTransfer.types.includes("Files")) { // 選んだ文章は、文字を書ける欄にだけ入れられる
      if (e.target.closest?.("input, textarea")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
      return;
    }
    e.preventDefault();
    document.body.classList.add("dragging");
  };
  document.ondragleave = (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); };
  document.ondrop = async (e) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    document.body.classList.remove("dragging");
    if (screen === "image") return setStatus("ファイルは「チャット」で使えます");
    const files = [...e.dataTransfer.files];
    await attach(() => Promise.all(files.map(readDropped)));
  };
}

async function start() {
  const state = await api.getState();
  imageModels = await api.listImageModels();
  voiceModels = await api.listVoiceModels();
  memories = await api.listMemories().catch(() => []);
  ({ settings, chats, projects, characters, models, catalog } = state);
  chats = sortChats(chats, settings.chatOrder);
  $("version").textContent = `バージョン ${state.version}`;
  applyFontSize();
  $("thinking").checked = settings.thinking;
  $("web").checked = settings.webSearch;
  $("read-aloud").checked = settings.readAloud;
  bindEvents();
  hideSidebar(settings.sidebarHidden);
  writtenDrafts = JSON.stringify(state.drafts);
  for (const [key, text] of Object.entries(state.drafts)) if (key.startsWith("new-") || chats.some((c) => c.id === key)) drafts.set(key, { text, attachments: [] }); // 消えた会話の分は、次の保存で除く
  setChange("image-change", settings.imageChange);
  setScreen("chat");
  await refreshModels();
  renderImageModels();
  newChat();
  const restored = await api.takeRestored();
  if (restored) openBackup(describeRestored(restored));
  else if (!models.length) openModels();
  checkUpdate();
  await talkOnStart();
}

start();
