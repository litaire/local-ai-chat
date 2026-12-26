// チャットの横に出すブラウザの、タブ、アドレス欄、操作の状態。ページそのものは本体側（browser.js）が、場所を合わせて重ねる。
import { bindFindBar } from "./find.js";
import { shortcutFor } from "./shortcuts.js";

const $ = (id) => document.getElementById(id);
const api = window.api;

let state = { tabs: [], url: "", loading: false, failed: null, canGoBack: false, canGoForward: false };
let control = null; // AIの依頼の間だけ { control: "ai" か "user", count, reason }
let shown = false;
let covered = false;
let options;
let messageTimer;
let finder;
let findingIn = null; // 検索しているページ（タブとURL）

const button = (props) => Object.assign(document.createElement("button"), props);

function command(name, args = {}) {
  return api.browserCommand({ name, ...args }).catch((error) => showMessage(error.message));
}

export function showMessage(text, saved = false) {
  clearTimeout(messageTimer);
  $("browser-message").replaceChildren(text, ...(saved ? [button({ textContent: "フォルダを開く", onclick: () => api.showBrowserDownload() })] : []));
  $("browser-message").hidden = !text;
  if (text) messageTimer = setTimeout(() => showMessage(""), 12000);
}

/* ---------- ページの中の検索 ---------- */
const pageKey = () => JSON.stringify([state.tabs.findIndex((tab) => tab.active), state.url]);

function openPageFind() {
  if (!shown || !state.url || state.failed) return;
  findingIn = pageKey();
  finder.open();
  finder.show(0, 0);
  if (finder.input.value) command("find", { text: finder.input.value, first: true, step: 1 });
}

/** 閉じていたら false。 */
export function closePageFind() {
  if (findingIn === null) return false;
  findingIn = null;
  $("browser-find").hidden = true;
  api.browserCommand({ name: "find-end" }).catch(() => {}); // AIの操作が始まるときは、本体側で終わらせている
  return true;
}

/** ページを出す場所を本体に伝える。ダイアログはページの下に隠れてしまうため、開いている間はページを絵に置き換える。 */
let place = "";
async function placePage() {
  const { left, top, width, height } = $("browser-view").getBoundingClientRect();
  const visible = shown && !covered && state.url && width > 0 && height > 0;
  const next = JSON.stringify(visible ? { x: left, y: top, width, height } : null);
  if (next === place) return;
  place = next;
  await api.setBrowserBounds(JSON.parse(next));
}

/** 重なるダイアログやメニューがあるか。操作の確認は、チャットの側に出すので重ならない。 */
const isCovered = () => [...document.querySelectorAll("dialog[open]")].some((d) => !d.classList.contains("beside")) || $("item-menu").matches(":popover-open");

async function coverChanged() {
  const next = isCovered();
  if (next === covered) return;
  covered = next;
  const picture = $("browser-picture");
  if (covered && shown && state.url) {
    const src = await api.browserPicture();
    if (!covered) return;
    picture.src = src ?? "";
    picture.hidden = !src;
  }
  await placePage();
  if (!covered) picture.hidden = true;
}

function render() {
  const busy = control?.control === "ai";
  if (findingIn !== null && (busy || !shown || findingIn !== pageKey())) closePageFind(); // ほかのページに移ったら終わる
  $("browser-tabs").replaceChildren(...state.tabs.map((tab, index) => {
    const item = document.createElement("span");
    item.className = `browser-tab${tab.active ? " active" : ""}`;
    item.append(button({ textContent: tab.title || tab.url || "新しいタブ", title: tab.url, disabled: busy, onclick: () => command("select-tab", { index }) }),
      button({ textContent: "✕", ariaLabel: `${tab.title || "タブ"}を閉じる`, disabled: busy, onclick: () => command("close-tab", { index }) }));
    return item;
  }), button({ id: "browser-new-tab", textContent: "＋", title: "新しいタブ", ariaLabel: "新しいタブ", disabled: busy, onclick: () => command("new-tab").then(() => $("browser-address").focus()) }));
  const address = $("browser-address");
  if (document.activeElement !== address) address.value = state.url;
  address.disabled = busy;
  $("browser-back").disabled = busy || !state.canGoBack;
  $("browser-forward").disabled = busy || !state.canGoForward;
  $("browser-reload").disabled = busy || !state.url;
  $("browser-reload").textContent = state.loading ? "✕" : "⟳";
  $("browser-reload").title = $("browser-reload").ariaLabel = state.loading ? "読み込みを止める" : "読み込み直す";
  $("browser-empty").hidden = Boolean(state.url) && !state.failed;
  $("browser-empty").textContent = state.failed ? `ページを開けませんでした（${state.failed}）`
    : "チャットで「〇〇のサイトを開いて、△△を調べて」のように頼むと、ここで操作します。上の欄にURLを入れて、自分で開くこともできます。";
  $("browser-panel").dataset.control = control?.control ?? "";
  $("browser-status").textContent = busy ? `AIが操作しています${control.count ? `（${control.count}/${options.maxActions}回）` : ""}`
    : control ? control.reason || "あなたが操作しています。終わったら「AIに戻す」を押してください。" : "";
  $("browser-control").hidden = !control;
  $("browser-take").hidden = !busy;
  $("browser-resume").hidden = busy;
  placePage();
}

export function onBrowserEvent(event) {
  if (event.type === "browser-state") state = event.state;
  else if (event.type === "browser-control") control = event.control ? { ...control, ...event, reason: event.reason ?? null } : null;
  else if (event.type === "browser-stop") return options.onEscape();
  else if (event.type === "browser-find-open") return openPageFind();
  else if (event.type === "browser-find-close") return void closePageFind();
  else if (event.type === "browser-found") return findingIn === null ? undefined : finder.show(event.current, event.total);
  else if (event.type === "browser-message") return showMessage(event.text, event.saved);
  render();
  if (control) options.onControl();
}

export function showBrowser(visible) {
  shown = visible;
  document.body.classList.toggle("browsing", visible);
  render();
}

export const isBrowserShown = () => shown;

/** 入力された文字を、開けるURLにする。 */
const toUrl = (text) => (/^https?:\/\//i.test(text) ? text : `https://${text}`);

function bindDivider() {
  const divider = $("browser-divider");
  divider.onpointerdown = (event) => {
    divider.setPointerCapture(event.pointerId);
    divider.onpointermove = ({ clientX }) => {
      const width = Math.round(Math.min(innerWidth - 360, Math.max(320, innerWidth - clientX)));
      document.body.style.setProperty("--browser-width", `${width}px`);
    };
  };
  divider.onpointerup = divider.onpointercancel = () => { divider.onpointermove = null; };
}

/** maxActions は操作回数の上限、onStop は中止、onEscape はAIの操作中にページでEscを押したとき、onControl はAIが操作を始めたとき、onHide は閉じるボタン。 */
export function bindBrowser(given) {
  options = given;
  finder = bindFindBar($("browser-find"), {
    search: (text) => command("find", { text, first: true, step: 1 }),
    move: (step) => command("find", { text: finder.input.value, first: false, step }),
    close: closePageFind,
  });
  // アドレス欄などを使っているときも、ページの中を探す
  $("browser-panel").addEventListener("keydown", (event) => {
    if (shortcutFor(event) !== "find") return;
    event.preventDefault();
    openPageFind();
  });
  $("browser-form").onsubmit = (event) => {
    event.preventDefault();
    const text = $("browser-address").value.trim();
    if (!text) return;
    $("browser-address").blur();
    command("go", { url: toUrl(text) });
  };
  $("browser-back").onclick = () => command("back");
  $("browser-forward").onclick = () => command("forward");
  $("browser-reload").onclick = () => command(state.loading ? "stop" : "reload");
  $("browser-hide").onclick = options.onHide;
  $("browser-stop").onclick = options.onStop;
  $("browser-take").onclick = () => api.browserTakeOver();
  $("browser-resume").onclick = () => api.browserResume();
  bindDivider();
  new ResizeObserver(placePage).observe($("browser-view"));
  addEventListener("resize", placePage);
  const observer = new MutationObserver(coverChanged);
  for (const dialog of document.querySelectorAll("dialog")) observer.observe(dialog, { attributes: true, attributeFilter: ["open", "class"] });
  $("item-menu").addEventListener("toggle", coverChanged);
  render();
}
