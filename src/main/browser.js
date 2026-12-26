import { WebContentsView, app, session, shell } from "electron";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pageCall } from "./browser-page.js";
import { siteOf } from "./browser-tools.js";

const PARTITION = "persist:browser"; // アプリの画面とは別の保存場所
const WORLD = 1001; // ページのプログラムから見えない実行場所
const MAX_TABS = 8;
const CALL_TIMEOUT = 15000;
const LOAD_TIMEOUT = 20000;
const ABORTED = -3;
const LAYOUT_WIDTH = 800; // 横幅がこれより狭いときは、縮めて表示する

const isWeb = (url) => /^https?:\/\//i.test(url);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer));
}

const contents = (tab) => tab?.view.webContents;

/** 送信される内容。確認画面に出す。 */
function sentFields(uploadData = []) {
  const body = uploadData.map(({ bytes }) => bytes?.toString("utf8") ?? "（ファイル）").join("").slice(0, 2000);
  return [...new URLSearchParams(body)].slice(0, 20).map(([label, value]) => ({ label, value: /pass|pw|card|cvv|cvc/i.test(label) ? "（本人が入力した内容）" : value })).filter(({ value }) => value);
}

/**
 * チャットの横に出すブラウザ。タブの管理と、ページの中の処理の呼び出しを行う。
 * AIが操作している間（run がある間）だけ、許可のないサイトへの移動、確認していない送信、本人のクリックや入力を止める。
 */
export class BrowserPane {
  constructor({ window, notify }) {
    Object.assign(this, { getWindow: window, notify });
    this.tabs = []; // { view, blocked, failed, refused }
    this.active = null;
    this.bounds = null;
    this.finding = null; // 中を検索しているページ
    this.signal = null; // 最後に始めたAIの操作の、停止の合図
    this.run = null; // { allows, confirm, signal, postAllowed, asking, notice }
  }

  /* ---------- 準備 ---------- */
  #session() {
    if (this.session) return this.session;
    const target = session.fromPartition(PARTITION);
    // カメラ、位置情報、通知、外部アプリの起動などは使わせない
    target.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === "clipboard-sanitized-write" || permission === "fullscreen"));
    target.setPermissionCheckHandler((_contents, permission) => permission === "clipboard-sanitized-write" || permission === "fullscreen");
    // アプリ名とElectronの名前が入っていると、表示を断るサイトがある
    target.setUserAgent(target.getUserAgent().replace(/ (?:Electron|LocalAIChat|local-ai-chat)\/\S+/gi, ""), "ja,en-US;q=0.8,en;q=0.6");
    target.webRequest.onBeforeRequest((details, callback) => {
      const { run } = this;
      if (!run || details.resourceType !== "mainFrame" || /^(?:GET|HEAD)$/i.test(details.method) || run.postAllowed) return callback({});
      // 確認していない操作から送信が始まったら、止めておいて確認する
      const tab = this.tabs.find(({ view }) => view.webContents.id === details.webContentsId);
      run.asking = run.confirm({ action: "browser-send", site: siteOf(details.url), label: "ページが送信を始めました", fields: sentFields(details.uploadData) })
        .catch(() => false).then((allowed) => {
          if (!allowed && tab) tab.refused = details.referrer || contents(tab)?.getURL();
          callback({ cancel: !allowed });
        });
    });
    target.on("will-download", (_event, item) => { if (this.run) this.#download(item); });
    this.session = target;
    return target;
  }

  /** AIの操作で始まったダウンロードは、止めておいて確認する。本人の操作なら、保存先を選ぶ画面が出る。 */
  async #download(item) {
    const { run } = this;
    const { signal, confirm } = run;
    const name = path.basename(item.getFilename());
    const temp = path.join(app.getPath("temp"), `localchat-${randomUUID()}`);
    item.setSavePath(temp);
    item.pause();
    const finished = new Promise((resolve) => { item.once("done", (_e, state) => resolve(state)); });
    try {
      const url = item.getURL();
      const answered = confirm({ action: "browser-download", site: isWeb(url) ? siteOf(url) : "", url: url.slice(0, 500), name, size: item.getTotalBytes() });
      // 答えが出る前にAIの回答が終わると、確認画面が閉じてしまうため、操作の側でも待つ
      run.asking = answered.then((yes) => { run.notice = yes ? `「${name}」のダウンロードを始めました` : `ユーザーが許可しなかったため、「${name}」はダウンロードしていません`; }, () => {});
      const allowed = await answered;
      if (!allowed || signal.aborted) return item.cancel();
      item.resume();
      if (await finished !== "completed") return this.notify({ type: "browser-message", text: `「${name}」をダウンロードできませんでした` });
      const saved = await this.#keep(temp, name);
      this.notify({ type: "browser-message", text: `ダウンロードしました: ${path.basename(saved)}`, saved: true });
      this.lastDownload = saved;
    } catch (error) {
      item.cancel();
      this.notify({ type: "browser-message", text: `ダウンロードできませんでした（${error.message}）` });
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
  }

  /** 「ダウンロード」フォルダに、同じ名前のファイルを上書きせずに置く。 */
  async #keep(temp, name) {
    const { name: base, ext } = path.parse(name);
    for (let i = 0; i < 100; i++) {
      const target = path.join(app.getPath("downloads"), i ? `${base} (${i})${ext}` : name);
      try {
        await fs.copyFile(temp, target, fs.constants.COPYFILE_EXCL);
        return target;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
    throw new Error("同じ名前のファイルが多すぎます");
  }

  showDownload() {
    if (this.lastDownload) shell.showItemInFolder(this.lastDownload);
  }

  /* ---------- タブ ---------- */
  addTab(url) {
    if (this.tabs.length >= MAX_TABS) throw new Error(`タブは${MAX_TABS}個までです。使わないタブを閉じてください`);
    const view = new WebContentsView({
      webPreferences: {
        session: this.#session(), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, navigateOnDragDrop: false, spellcheck: false,
        disableDialogs: true, // alert などで止まると、操作も中止もできなくなる
        autoplayPolicy: "document-user-activation-required",
      },
    });
    view.setBackgroundColor("#ffffff");
    const tab = { view, blocked: null, failed: null, refused: null };
    const { webContents: page } = view;
    const guard = (event, target) => {
      if (!isWeb(target)) return event.preventDefault();
      if (!this.run || this.run.allows(target)) return;
      event.preventDefault();
      tab.blocked = target;
    };
    page.on("will-navigate", (event) => guard(event, event.url));
    page.on("will-redirect", (event) => { if (event.isMainFrame) guard(event, event.url); });
    page.setWindowOpenHandler(({ url: target }) => {
      if (isWeb(target)) setImmediate(() => this.#openWindow(tab, target));
      return { action: "deny" };
    });
    // AIの操作中は、画面のスクロールだけを受け付ける。操作するには「自分で操作する」を押してもらう
    page.on("before-mouse-event", (event, mouse) => { if (this.run && !/^mouse(?:Wheel|Move|Enter|Leave)$/.test(mouse.type)) event.preventDefault(); });
    page.on("before-input-event", (event, input) => {
      if (!this.run) return this.#findKey(event, input);
      event.preventDefault();
      if (input.type === "keyDown" && input.key === "Escape") this.notify({ type: "browser-stop" }); // アプリの画面と同じく、Escで止める
    });
    page.on("found-in-page", (_event, { activeMatchOrdinal, matches }) => {
      if (this.finding && tab === this.active) this.notify({ type: "browser-found", current: activeMatchOrdinal, total: matches });
    });
    page.on("will-prevent-unload", (event) => event.preventDefault());
    page.on("select-client-certificate", (event, _url, _list, callback) => { event.preventDefault(); callback(); });
    page.on("did-fail-load", (_event, code, description, _url, isMainFrame) => { if (isMainFrame && code !== ABORTED) tab.failed = description || String(code); });
    page.on("did-start-navigation", (event) => { if (event.isMainFrame && !event.isSameDocument) tab.failed = null; });
    page.on("render-process-gone", () => { tab.failed = "ページが異常終了しました"; this.#changed(); });
    for (const name of ["did-navigate", "did-navigate-in-page", "page-title-updated", "did-start-loading", "did-stop-loading"]) page.on(name, () => this.#changed());
    this.tabs.push(tab);
    this.activate(tab);
    if (url) this.#load(tab, url);
    return tab;
  }

  /** ページを使っている間の、検索のキー。検索欄はアプリの画面にあるので、そちらに移る。 */
  #findKey(event, { type, key, control, shift, alt, meta, isComposing }) {
    if (type !== "keyDown" || isComposing || shift || alt || meta) return;
    if (control && key.toLowerCase() === "f") {
      event.preventDefault();
      this.getWindow()?.webContents.focus();
      this.notify({ type: "browser-find-open" });
    } else if (key === "Escape" && !control && this.finding) {
      event.preventDefault();
      this.notify({ type: "browser-find-close" });
    }
  }

  /** ページの中を探す。first は、新しい言葉で探し始めるとき。step は、次なら1、前なら-1。 */
  find({ text, first, step }) {
    const page = contents(this.active);
    if (!page || !text) {
      this.endFind();
      return this.notify({ type: "browser-found", current: 0, total: 0 });
    }
    this.finding = page;
    page.findInPage(text, { forward: step > 0, findNext: Boolean(first) });
  }

  endFind() {
    if (this.finding && !this.finding.isDestroyed()) this.finding.stopFindInPage("clearSelection");
    this.finding = null;
  }

  /** 新しい窓で開くリンクは、タブで開く。AIの操作中に許可のないサイトへ移るときは、開く前に確認できるよう止めておく。 */
  #openWindow(opener, url) {
    if (this.run && !this.run.allows(url)) opener.blocked = url;
    else if (this.tabs.length < MAX_TABS) this.addTab(url);
    else this.#load(opener, url);
  }

  activate(tab) {
    const parent = this.getWindow()?.contentView;
    if (this.active && this.active !== tab) parent?.removeChildView(this.active.view);
    this.active = tab;
    if (tab) parent?.addChildView(tab.view);
    this.#layout();
    this.#changed();
  }

  closeTab(tab) {
    const index = this.tabs.indexOf(tab);
    if (index < 0) return;
    this.tabs.splice(index, 1);
    if (this.active === tab) {
      this.getWindow()?.contentView.removeChildView(tab.view);
      this.active = null;
      this.activate(this.tabs[Math.min(index, this.tabs.length - 1)] ?? null);
    }
    tab.view.webContents.close();
    this.#changed();
  }

  /** 画面の中の、ページを出す場所。null なら隠す。 */
  setBounds(bounds) {
    this.bounds = bounds && { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.max(1, Math.round(bounds.width)), height: Math.max(1, Math.round(bounds.height)) };
    this.#layout();
  }

  #layout() {
    if (!this.active) return;
    const { view } = this.active;
    view.setVisible(Boolean(this.bounds));
    if (!this.bounds) return;
    view.setBounds(this.bounds);
    view.webContents.setZoomFactor(Math.min(1, Math.max(0.6, this.bounds.width / LAYOUT_WIDTH)));
  }

  state() {
    const page = contents(this.active);
    return {
      tabs: this.tabs.map((tab) => ({ title: tab.view.webContents.getTitle(), url: tab.view.webContents.getURL(), active: tab === this.active })),
      url: page?.getURL() ?? "", loading: Boolean(page?.isLoading()), failed: this.active?.failed ?? null,
      canGoBack: Boolean(page?.navigationHistory.canGoBack()), canGoForward: Boolean(page?.navigationHistory.canGoForward()),
    };
  }

  #changed() {
    this.notify({ type: "browser-state", state: this.state() });
  }

  #load(tab, url) {
    tab.blocked = tab.failed = null;
    if (isWeb(url)) tab.view.webContents.loadURL(url).catch(() => {}); // 失敗は did-fail-load で受け取る
  }

  /* ---------- 本人の操作 ---------- */
  /** AIの操作中は、本人の操作を受け付けない。 */
  command({ name, url, index, text, first, step }) {
    if (this.run) throw new Error("AIが操作しています。「自分で操作する」を押してから使ってください");
    const page = contents(this.active);
    if (name === "go") {
      if (!isWeb(url)) throw new Error("https:// から始まるURLを入力してください");
      if (this.active) this.#load(this.active, url);
      else this.addTab(url);
    } else if (name === "new-tab") this.addTab();
    else if (name === "close-tab") this.closeTab(this.tabs[index]);
    else if (name === "select-tab") this.select(index);
    else if (name === "back") page?.navigationHistory.goBack();
    else if (name === "forward") page?.navigationHistory.goForward();
    else if (name === "reload") page?.reload();
    else if (name === "stop") page?.stop();
    else if (name === "find") this.find({ text, first, step });
    else if (name === "find-end") this.endFind();
  }

  /** ログイン情報や閲覧の記録を消す。 */
  async clear() {
    if (this.run) throw new Error("AIの操作が終わってから消してください");
    for (const tab of [...this.tabs]) this.closeTab(tab);
    await this.#session().clearData();
    await this.#session().clearAuthCache();
  }

  /** ダイアログを重ねる間、ページの代わりに出しておく絵。 */
  async picture() {
    if (!this.active || !this.bounds) return null;
    const image = await withTimeout(this.active.view.webContents.capturePage(), 1000, "").catch(() => null);
    return !image || image.isEmpty() ? null : `data:image/jpeg;base64,${image.toJPEG(80).toString("base64")}`;
  }

  /* ---------- AIの操作（browser-tools.js から使う） ---------- */
  /** allows は、移動してよいURLかを答える関数。confirm は、本人に確認する関数。 */
  begin({ allows, confirm, signal }) {
    this.endFind();
    this.signal = signal;
    this.run = { allows, confirm, signal, postAllowed: false, asking: null, notice: null };
    signal.addEventListener("abort", () => contents(this.active)?.stop(), { once: true });
  }

  end() { this.run = null; }

  stopped() { return Boolean(this.signal?.aborted); }

  current() {
    const { url, tabs } = this.state();
    return { url: isWeb(url) ? url : null, tabs };
  }

  load(url) {
    if (this.active) this.#load(this.active, url);
    else this.addTab(url);
  }

  back() {
    const history = contents(this.active)?.navigationHistory;
    if (!history?.canGoBack()) return false;
    history.goBack();
    return true;
  }

  select(index) {
    const tab = this.tabs[index];
    if (tab) this.activate(tab);
    return Boolean(tab);
  }

  allowPost(allowed) {
    if (this.run) this.run.postAllowed = allowed;
  }

  call(method, args) {
    const page = contents(this.active);
    if (!page || !isWeb(page.getURL())) return Promise.reject(new Error("ページを開いていません"));
    return withTimeout(page.executeJavaScriptInIsolatedWorld(WORLD, [{ code: pageCall(method, args) }], true), CALL_TIMEOUT, "ページの応答がありません");
  }

  /** 読み込みと書き換わりが落ち着くのを待つ。止めた移動先（blocked）、断られた送信（refused）、開けなかった理由（failed）があれば返す。 */
  async settle() {
    const { signal } = this.run ?? {};
    await sleep(300);
    await this.run?.asking;
    const until = Date.now() + LOAD_TIMEOUT;
    while (contents(this.active)?.isLoadingMainFrame() && Date.now() < until && !signal?.aborted) await sleep(100);
    signal?.throwIfAborted();
    const { active: tab } = this;
    if (!tab) return {};
    if (!tab.blocked && !tab.failed) await this.call("quiet").catch(() => {}); // 移動が始まって途切れたときは、次の確認で待つ
    if (tab.view.webContents.isLoadingMainFrame() && Date.now() < until) return this.settle();
    const { blocked, failed, refused } = tab;
    const notice = this.run?.notice;
    if (this.run) this.run.notice = null;
    tab.blocked = tab.failed = tab.refused = null;
    if (refused) {
      // 送信を取り消すとエラーの画面になるため、元のページを開き直す
      this.#load(tab, refused);
      await this.settle();
      return { refused: true };
    }
    return { blocked, failed, notice };
  }

  dispose() {
    for (const { view } of this.tabs) view.webContents.close();
    this.tabs = [];
    this.active = null;
  }
}
